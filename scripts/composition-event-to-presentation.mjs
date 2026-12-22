// Isolated Chromium EventLatency input -> compositor feedback qualification.
// EventLatency is an input-to-*termination* trace. It is not automatically
// input-to-visible frame: many mouse events terminate without a presented
// frame. Only nested, same-identity compositor presentation-feedback stages
// can provide the input-to-reported-presentation latency distribution.
import assert from "node:assert/strict";
import {
  isQualifiedInputStageName,attributeEventInputStages,
  summarizeAttributedInputStages,
} from "./composition-input-stage-attribution.mjs";

export const INPUT_PRESENT_SOURCE =
  "Chromium cc/benchmark/input EventLatency with nested same-async-ID compositor presentation-feedback stage";
export const INPUT_PRESENT_LIMITS =
  "Browser-generated MOUSE_MOVED_EVENT to Chromium's reported compositor " +
  "presentation-feedback termination. Not hardware interrupt to photon, " +
  "physical scanout, a direct TASK tooltip repaint marker, nor all scheduled " +
  "input events; unpresented/coalesced events are explicitly not assigned " +
  "zero latency. Tracing and CDP input injection add overhead.";

const PRESENT_STAGES=new Set([
  "SubmitCompositorFrameToPresentationCompositorFrame",
  "SubmitUpdateDisplayTreeToPresentationCompositorFrame",
]);
const MAX_TRACE_EVENTS=1500000;
const MAX_INPUT_EVENTS=2500;
const MAX_INPUT_STAGES=60000; // bounded selected b/e stage markers, not all trace events
const MIN_FRAMES_PER_PHASE=60;
function canonicalAsyncId(e){
  const id2=e?.id2;
  if(id2!==undefined){
    const keys=Object.keys(id2??{});
    if(keys.length!==1||!["local","global"].includes(keys[0])||
       typeof id2[keys[0]]!=="string"||
       !/^0x[0-9a-f]+$/i.test(id2[keys[0]]))
      throw Error("Unqualified Chromium EventLatency async id2");
    return keys[0]+":"+id2[keys[0]].toLowerCase();
  }
  if(typeof e?.id==="string"&&/^0x[0-9a-f]+$/i.test(e.id))
    return "legacy:"+e.id.toLowerCase();
  throw Error("Missing Chromium EventLatency async identity");
}
function validEvent(e){
  return Number.isSafeInteger(e?.pid)&&e.pid>0&&e.pid<=0xffffffff&&
    Number.isSafeInteger(e.tid)&&e.tid>0&&
    Number.isSafeInteger(e.ts)&&e.ts>0&&
    (e.ph==="b"||e.ph==="e")&&
    typeof e.cat==="string"&&
    e.cat.split(",").includes("benchmark")&&
    e.cat.split(",").includes("input");
}
function stats(values){
  const sorted=values.filter(Number.isFinite).sort((a,b)=>a-b);
  if(!sorted.length)return {count:0};
  const q=p=>+sorted[Math.ceil(p*sorted.length)-1].toFixed(3);
  return {count:sorted.length,p50Ms:q(.5),p95Ms:q(.95),
    p99Ms:q(.99),maxMs:q(1)};
}

export function extractEventToPresentation(trace,processInfo,stage){
  assert(Array.isArray(trace?.traceEvents)&&
    trace.traceEvents.length<=MAX_TRACE_EVENTS,
  "Chromium input/compositor trace missing or unbounded");
  assert(typeof stage==="string"&&stage.length>0&&stage.length<=64);
  assert(Array.isArray(processInfo)&&
    processInfo.length>0&&processInfo.length<=256);
  const byPid=new Map();
  for(const p of processInfo){
    assert(Number.isSafeInteger(p.id)&&p.id>0&&p.id<=0xffffffff&&
      typeof p.type==="string"&&p.type.length>0&&p.type.length<=64,
    "Unqualified CDP process role");
    assert(!byPid.has(p.id),"Duplicate CDP PID in roster");
    byPid.set(p.id,p.type);
  }
  const group=new Map(),unknownPids=new Set();
  let inputMarkers=0,malformed=0,otherRole=0,stageMarkers=0,order=0;
  for(const e of trace.traceEvents){
    if(e?.name!=="EventLatency"&&
       !isQualifiedInputStageName(e?.name)&&
       !(typeof e?.name==="string"&&e.name.endsWith("ToTermination")))
      continue;
    if(!validEvent(e)){
      if(e?.name==="EventLatency")malformed++;
      continue;
    }
    const role=byPid.get(e.pid);
    if(!role){
      if(e.name==="EventLatency")unknownPids.add(e.pid);
      continue;
    }
    if(role!=="renderer"&&role!=="browser"){
      if(e.name==="EventLatency")otherRole++;
      continue;
    }
    let id;
    try{id=canonicalAsyncId(e)}
    catch{if(e.name==="EventLatency")malformed++;continue;}
    if(e.name==="EventLatency")inputMarkers++;
    else stageMarkers++;
    assert(inputMarkers<=MAX_INPUT_EVENTS*2&&stageMarkers<=MAX_INPUT_STAGES,
      "Unbounded input/compositor evidence selection");
    const key=role+"/"+e.pid+"/"+e.tid+"/"+id;
    if(!group.has(key))group.set(key,[]);
    const eventType=e.ph==="b"&&e.name==="EventLatency"?
      e.args?.event_latency?.event_type:null;
    const isInput=e.name==="EventLatency";
    if(isInput&&e.ph==="b"&&eventType!=="MOUSE_MOVED_EVENT"){
      // Do not conflate click, scroll or keyboard source pipelines with
      // the experiment's CDP-injected mouse movement.
      if(typeof eventType!=="string"||!/^[A-Z0-9_]{1,64}$/.test(eventType))
        malformed++;
    }
    group.get(key).push({
      name:e.name,phase:e.ph,atUs:e.ts,order:order++,
      pid:e.pid,tid:e.tid,role,
      eventType,
    });
  }
  const inputEvents=[];
  for(const [key,raw] of group){
    raw.sort((a,b)=>a.atUs-b.atUs||a.order-b.order);
    let current=null;
    for(const e of raw){
      if(e.name==="EventLatency"){
        if(e.phase==="b"){
          assert(current===null,
            "Overlapping EventLatency roots reuse the same async identity");
          current={
            startUs:e.atUs,pid:e.pid,tid:e.tid,role:e.role,
            streamId:e.role+"/"+e.pid+"/"+e.tid,
            eventType:e.eventType,openStages:new Map(),pairedStages:[],
            presentedStages:[],terminationStages:[],badStages:0,
          };
        }else if(current){
          assert(e.atUs>current.startUs,
            "Nonpositive Chromium EventLatency root duration");
          const incompleteStages=[...current.openStages.values()]
            .reduce((n,items)=>n+items.length,0);
          const presented=current.presentedStages;
          const terminated=current.terminationStages;
          assert(!(presented.length&&terminated.length),
            "EventLatency cannot both be presented and terminated");
          assert(presented.length<=1,
            "Multiple presentation feedback stages for one input root");
          if(presented.length){
            assert(presented[0].startUs>=current.startUs&&
              presented[0].endUs<=e.atUs&&
              e.atUs-presented[0].endUs<=100,
            "Presented stage cannot fall outside the input root");
          }
          const pipeline=presented.length?
            attributeEventInputStages({
              generatedUs:current.startUs,terminatedUs:e.atUs,
              submitStartUs:presented[0].startUs,
              submitEndUs:presented[0].endUs,
              spans:current.pairedStages.filter(s=>isQualifiedInputStageName(s.name)),
            }):null;
          const breakdown=presented.length?{
            inputToSubmitMs:+((presented[0].startUs-current.startUs)/1000).toFixed(3),
            submitToFeedbackMs:+((presented[0].endUs-presented[0].startUs)/1000).toFixed(3),
            feedbackToEventTerminationMs:+((e.atUs-presented[0].endUs)/1000).toFixed(3),
          }:null;
          inputEvents.push({
            stage,pid:current.pid,tid:current.tid,
            role:current.role,streamId:current.streamId,
            inputType:current.eventType,
            generatedUs:current.startUs,terminatedUs:e.atUs,
            durationMs:+((e.atUs-current.startUs)/1000).toFixed(3),
            disposition:presented.length?"presented":
              terminated.length?"terminated":"no-feedback-evidence",
            presentedStage:presented[0]?.name??null,
            ...(breakdown??{}),
            ...(pipeline?{pipeline}:{}),
            incompleteStages,badStages:current.badStages,
          });
          assert(inputEvents.length<=MAX_INPUT_EVENTS,
            "Too many qualified input timing roots");
          current=null;
        }
        continue;
      }
      // Child stages cannot prove anything without their own parent
      // EventLatency root and exact PID, TID, async ID.
      if(!current)continue;
      if(e.phase==="b"){
        if(!current.openStages.has(e.name))current.openStages.set(e.name,[]);
        current.openStages.get(e.name).push(e.atUs);
      }else{
        const starts=current.openStages.get(e.name);
        if(!starts?.length){current.badStages++;continue;}
        const begin=starts.pop();
        if(e.atUs<=begin){current.badStages++;continue;}
        const span={name:e.name,startUs:begin,endUs:e.atUs};
        if(isQualifiedInputStageName(e.name))current.pairedStages.push(span);
        if(PRESENT_STAGES.has(e.name))current.presentedStages.push(span);
        else if(e.name.endsWith("ToTermination"))
          current.terminationStages.push(span);
      }
    }
  }
  assert(inputEvents.length>0,"No complete EventLatency inputs");
  const mouse=inputEvents.filter(e=>e.inputType==="MOUSE_MOVED_EVENT");
  const grouped=new Map();
  for(const e of mouse){
    if(!grouped.has(e.streamId))grouped.set(e.streamId,[]);
    grouped.get(e.streamId).push(e);
  }
  const streamStats=[...grouped].map(([streamId,items])=>{
      const presented=items.filter(e=>e.disposition==="presented");
      for(const event of presented){
        assert(event.inputToSubmitMs>=0&&event.submitToFeedbackMs>0&&
          event.feedbackToEventTerminationMs>=0&&
          Math.abs(event.durationMs-event.inputToSubmitMs-
            event.submitToFeedbackMs-event.feedbackToEventTerminationMs)<=.003,
        "EventLatency input->submit->feedback boundaries do not reconcile");
      }
    const terminated=items.filter(e=>e.disposition==="terminated");
    const unknown=items.filter(e=>e.disposition==="no-feedback-evidence");
    return {
      streamId,matchedMouseInputs:items.length,
      presentedCount:presented.length,
      terminatedWithoutPresentation:terminated.length,
      unknownDisposition:unknown.length,
      incompleteStages:items.reduce((a,e)=>a+e.incompleteStages,0),
      badStages:items.reduce((a,e)=>a+e.badStages,0),
      presentedInputToFeedbackMs:stats(presented.map(e=>e.durationMs)),
      pipelineStages:summarizeAttributedInputStages(presented),
      inputToSubmitMs:stats(presented.map(e=>e.inputToSubmitMs)),
      submitToFeedbackMs:stats(presented.map(e=>e.submitToFeedbackMs)),
      // These stages are mutually exclusive time partitions of each
      // validated event. Their p95 values must NOT be added: percentile
      // ranks can occur on different input events.
      // For source audits the actual timestamps are retained, never
      // raw Chromium trace args, page content, input coordinates or URLs.
      presentedInputs:presented.map(({generatedUs,terminatedUs,
        durationMs,presentedStage,inputToSubmitMs,submitToFeedbackMs,
        feedbackToEventTerminationMs,pipeline})=>({
          generatedUs,terminatedUs,durationMs,presentedStage,
          inputToSubmitMs,submitToFeedbackMs,feedbackToEventTerminationMs,
          ...(pipeline?{pipeline}:{}),
        })),
    };
  }).sort((a,b)=>b.presentedCount-a.presentedCount||
    a.streamId.localeCompare(b.streamId));
  return {
    stage,source:INPUT_PRESENT_SOURCE,
    inputMarkers,stageMarkers,
    traceEventCount:trace.traceEvents.length,
    malformed,otherRole,unknownPids:[...unknownPids].sort((a,b)=>a-b),
    completeInputEvents:inputEvents.length,
    mouseEvents:mouse.length,
    mousePresented:mouse.filter(x=>x.disposition==="presented").length,
    mouseTerminatedWithoutPresentation:mouse.filter(x=>x.disposition==="terminated").length,
    mouseUnknownDisposition:mouse.filter(x=>x.disposition==="no-feedback-evidence").length,
    streams:streamStats,
  };
}

export function qualifyEventToPresentationStages(stages){
  assert(Array.isArray(stages)&&stages.length===4,
    "Need all four matched input-to-presentation control windows");
  const names=[
    "total-control-a","composition-a","composition-b","total-control-b"];
  const maps=stages.map((stage,i)=>{
    assert(stage?.stage===names[i]&&stage?.source===INPUT_PRESENT_SOURCE,
      "Input-to-feedback source/stage mismatch");
    assert(stage.malformed===0&&stage.unknownPids?.length===0&&
      stage.otherRole===0,"Malformed or external input source");
    assert(stage.mouseEvents>=60&&stage.streams?.length>0,
      "Not enough observed real browser mouse input events");
    return new Map(stage.streams.map(stream=>[stream.streamId,stream]));
  });
  const eligible=[...maps[0].keys()].filter(key=>maps.every(m=>
    (m.get(key)?.presentedCount??0)>=MIN_FRAMES_PER_PHASE&&
    m.get(key).incompleteStages===0&&m.get(key).badStages===0));
  assert(eligible.length,
    "Unqualified: no same mouse input PID/thread has >=60 input-caused presentation feedback spans in every window");
  eligible.sort((a,b)=>Math.min(...maps.map(m=>m.get(b).presentedCount))-
    Math.min(...maps.map(m=>m.get(a).presentedCount))||a.localeCompare(b));
  const selectedStream=eligible[0];
  return {
    passed:true,source:INPUT_PRESENT_SOURCE,limits:INPUT_PRESENT_LIMITS,
    selectedStream,minimumPresentationsPerPhase:MIN_FRAMES_PER_PHASE,
    phases:stages.map((stage,i)=>{
      const s=maps[i].get(selectedStream);
      const [role,pid,tid]=selectedStream.split("/");
      return {
        stage:stage.stage,streamId:selectedStream,
        role,pid:Number(pid),threadId:Number(tid),
        inputMouseEvents:s.matchedMouseInputs,presented:s.presentedCount,
        terminatedWithoutPresentation:s.terminatedWithoutPresentation,
        unknownDisposition:s.unknownDisposition,
        p50Ms:s.presentedInputToFeedbackMs.p50Ms,
        p95Ms:s.presentedInputToFeedbackMs.p95Ms,
        p99Ms:s.presentedInputToFeedbackMs.p99Ms,
        maxMs:s.presentedInputToFeedbackMs.maxMs,
      };
    }),
  };
}

/**
 * Source acceptance for the *active Composition* input-to-presentation path.
 * Total canvases may process mouse moves on a separate renderer thread and
 * terminate input without an associated presentation. Never turn these
 * absent control observations into 0 ms or calculate an invalid delta.
 * The stricter 4-way comparison function above remains available, and
 * still rejects a cross-mode comparison without four qualifying streams.
 */
export function qualifyCompositionInputPresentationStages(stages){
  const expected=[
    "total-control-a","composition-a","composition-b","total-control-b"];
  assert(Array.isArray(stages)&&stages.length===4,
    "Composition input qualification requires four control windows");
  for(let i=0;i<4;i++){
    const stage=stages[i];
    assert(stage?.stage===expected[i]&&stage.source===INPUT_PRESENT_SOURCE,
      "Mixed or misordered EventLatency stage evidence");
    assert(stage.malformed===0&&stage.unknownPids?.length===0&&
      stage.otherRole===0,"Unqualified browser input identity or syntax");
    assert(stage.mouseEvents>=60&&stage.streams?.length>0,
      "Missing real browser mouse movement evidence");
    const n=stage.streams.reduce((a,s)=>a+s.matchedMouseInputs,0);
    assert(n===stage.mouseEvents,
      "Mouse input event count cannot reconcile to role-qualified streams");
    assert(stage.streams.every(s=>
      s.matchedMouseInputs===s.presentedCount+
        s.terminatedWithoutPresentation+s.unknownDisposition),
    "Input presentation states cannot reconcile");
  }
  const compA=new Map(stages[1].streams.map(s=>[s.streamId,s]));
  const compB=new Map(stages[2].streams.map(s=>[s.streamId,s]));
  const activeCandidate=[...compA.keys()].filter(key=>{
    const a=compA.get(key),b=compB.get(key);
    return b&&a.presentedCount>=MIN_FRAMES_PER_PHASE&&
      b.presentedCount>=MIN_FRAMES_PER_PHASE&&
      a.incompleteStages===0&&b.incompleteStages===0&&
      a.badStages===0&&b.badStages===0;
  });
  assert(activeCandidate.length>0,
    "No one exact input PID/thread generated >=60 reported presentations in both Composition windows");
  const minObserved=key=>Math.min(compA.get(key).presentedCount,
    compB.get(key).presentedCount);
  activeCandidate.sort((a,b)=>minObserved(b)-minObserved(a)||
    a.localeCompare(b));
  const selectedStream=activeCandidate[0];
  const [role,pid,tid]=selectedStream.split("/");
  const controlsQualified=[0,3].every(index=>{
    const stream=stages[index].streams.find(s=>
      s.streamId===selectedStream);
    return stream&&stream.presentedCount>=MIN_FRAMES_PER_PHASE&&
      stream.incompleteStages===0&&stream.badStages===0;
  });
  const result=stages.map((stage,index)=>{
    const active=index===1||index===2;
    const stream=stage.streams.find(s=>s.streamId===selectedStream);
    const sourceQualified=stream&&stream.presentedCount>=
      MIN_FRAMES_PER_PHASE&&stream.incompleteStages===0&&
      stream.badStages===0;
    assert(!active||sourceQualified,
      "Missing qualified Composition input presentation");
    return {
      stage:stage.stage,active,streamId:selectedStream,
      pid:Number(pid),threadId:Number(tid),role,
      totalMouseEvents:stage.mouseEvents,
      totalPresented:stage.mousePresented,
      totalTerminatedWithoutPresentation:
        stage.mouseTerminatedWithoutPresentation,
      totalUnknownDisposition:stage.mouseUnknownDisposition,
      exactStreamMouseEvents:stream?.matchedMouseInputs??0,
      exactStreamPresented:stream?.presentedCount??0,
      sourceState:sourceQualified?
        "qualified-input-to-reported-presentation":
        "insufficient-feedback-not-zero",
      // Unknown controls remain NULL. Their 0-5 observed presentations
      // are preserved as counts but are not a percentile distribution.
      p50Ms:sourceQualified?
        stream.presentedInputToFeedbackMs.p50Ms:null,
      p95Ms:sourceQualified?
        stream.presentedInputToFeedbackMs.p95Ms:null,
      p99Ms:sourceQualified?
        stream.presentedInputToFeedbackMs.p99Ms:null,
      inputToSubmitP95Ms:sourceQualified?
        stream.inputToSubmitMs.p95Ms:null,
      inputToSubmitP99Ms:sourceQualified?
        stream.inputToSubmitMs.p99Ms:null,
      submitToFeedbackP95Ms:sourceQualified?
        stream.submitToFeedbackMs.p95Ms:null,
      submitToFeedbackP99Ms:sourceQualified?
        stream.submitToFeedbackMs.p99Ms:null,
      pipelineStages:sourceQualified?stream.pipelineStages:null,
      maxMs:sourceQualified?
        stream.presentedInputToFeedbackMs.maxMs:null,
    };
  });
  return {
    passed:true,
    scope:"Composition-only measured input-to-reported-compositor-presentation source",
    matchedControlPresentationSourceQualified:Boolean(controlsQualified),
    matchedControlEffectQualified:false,
    limits:INPUT_PRESENT_LIMITS+
      " Total-mode control pointer events often terminate without frame " +
      "feedback on another renderer thread: no p95/p99 comparison or " +
      "Composition incremental effect is certified. An event-associated " +
      "compositor feedback is not independently proven TASK tooltip paint.",
    source:INPUT_PRESENT_SOURCE,selectedStream,
    minimumPresentedPerCompositionPhase:MIN_FRAMES_PER_PHASE,
    phases:result,
  };
}
