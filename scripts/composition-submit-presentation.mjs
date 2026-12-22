// Real Chromium CompositorFrameReporter submit -> presentation-feedback stage
// measured in a test-owned Windows WebView2 renderer. The reporter emits
// nestable asynchronous trace b/e records keyed by id2.local / id2.global.
// Do not pair adjacent timestamps without matching asynchronous identity.
import assert from "node:assert/strict";

const EVENT_NAME="SubmitCompositorFrameToPresentationCompositorFrame";
export const SUBMIT_PRESENT_SOURCE=
  "Chromium CompositorFrameReporter SubmitCompositorFrameToPresentationCompositorFrame trace stage";
export const SUBMIT_PRESENT_LIMITS=
  "Reported renderer submission-to-presentation-feedback latency, including " +
  "compositor, swap and feedback delay. Does not measure full input-to-display " +
  "latency, CPU callback time, GPU execution duration, physical scanout " +
  "or render frames that never received presentation feedback. Chromium " +
  "may estimate platform feedback timestamps. A traced renderer can emit " +
  "frames for non-chart updates; matched Total controls are observational.";
const MIN_COMPLETE=60;
const MAX_SELECTED=12000;
const ROLE_TYPES=new Set(["renderer","browser"]);
const uniqueMap=processInfo=>{
  assert(Array.isArray(processInfo)&&processInfo.length>0&&processInfo.length<=256,
    "Missing bounded CDP process information");
  const roles=new Map();
  for(const p of processInfo){
    assert(Number.isInteger(p.id)&&p.id>0&&p.id<=0xffffffff,
      "CDP process ID must be a positive Win32 PID");
    assert(typeof p.type==="string"&&p.type.length>0&&p.type.length<=64,
      "CDP process type missing");
    assert(!roles.has(p.id),"CDP process roster has duplicated PID");
    roles.set(p.id,p.type);
  }
  return roles;
};
function asyncKey(e){
  if(e.id2!==undefined){
    const keys=Object.keys(e.id2??{});
    assert(keys.length===1&&(keys[0]==="local"||keys[0]==="global"),
      "Trace span has ambiguous id2");
    const value=e.id2[keys[0]];
    assert(typeof value==="string"&&/^0x[0-9a-f]+$/i.test(value),
      "Trace span id2 is not a canonical hex value");
    return keys[0]+":"+value.toLowerCase();
  }
  if(typeof e.id==="string"&&/^0x[0-9a-f]+$/i.test(e.id))
    return "id:"+e.id.toLowerCase();
  throw Error("Compositor submission/presentation trace span missing async identity");
}
export function extractSubmitPresentationEvents(trace,processInfo,stage){
  const roles=uniqueMap(processInfo);
  assert(Array.isArray(trace?.traceEvents)&&trace.traceEvents.length<=1500000,
    "Missing or unbounded Chrome trace events");
  assert(typeof stage==="string"&&stage.length>0&&stage.length<=64);
  let raw=0,malformed=0,otherRole=0;
  const unknownProcessIds=new Set(),events=[];
  for(const e of trace.traceEvents){
    if(e?.name!==EVENT_NAME)continue;
    raw++;
    if(!Number.isSafeInteger(e.pid)||e.pid<=0||e.pid>0xffffffff||
       !Number.isSafeInteger(e.tid)||e.tid<=0||
       !Number.isSafeInteger(e.ts)||e.ts<=0||
       !["b","e"].includes(e.ph)||
       typeof e.cat!=="string"||
       !e.cat.split(",").includes("benchmark")){
      malformed++;continue;
    }
    const role=roles.get(e.pid);
    if(!role){unknownProcessIds.add(e.pid);continue;}
    if(!ROLE_TYPES.has(role)){otherRole++;continue;}
    let id;
    try{id=asyncKey(e)}catch{malformed++;continue}
    events.push({stage,pid:e.pid,tid:e.tid,role,tsUs:e.ts,
      phase:e.ph,asyncId:id});
    assert(events.length<=MAX_SELECTED,
      "Compositor presentation trace exceeded bounded selected-event budget");
  }
  return {
    stage,source:SUBMIT_PRESENT_SOURCE,
    traceEventCount:trace.traceEvents.length,
    sourceSpanEvents:raw,selectedCount:events.length,
    malformed,otherRole,unknownProcessIds:[...unknownProcessIds].sort((a,b)=>a-b),
    events,
  };
}
const quantiles=values=>{
  const s=[...values].sort((a,b)=>a-b);
  if(!s.length)return {count:0};
  const q=p=>+s[Math.ceil(p*s.length)-1].toFixed(3);
  return {count:s.length,p50Ms:q(.5),p95Ms:q(.95),
    p99Ms:q(.99),maxMs:q(1)};
};
export function pairSubmitPresentationEvents(events){
  assert(Array.isArray(events),"Missing compositor source events");
  const byStream=new Map();
  for(const e of events){
    assert(ROLE_TYPES.has(e.role)&&Number.isSafeInteger(e.pid)&&e.pid>0&&
      Number.isSafeInteger(e.tid)&&e.tid>0&&
      Number.isSafeInteger(e.tsUs)&&e.tsUs>0&&
      ["b","e"].includes(e.phase)&&
      typeof e.asyncId==="string"&&e.asyncId.length>2,
      "Unqualified compositor submission/presentation span event");
    const streamId=e.role+"/"+e.pid+"/"+e.tid;
    if(!byStream.has(streamId))byStream.set(streamId,[]);
    byStream.get(streamId).push(e);
  }
  const results=[];
  for(const [streamId,entries] of byStream){
    const ordered=entries.map((e,i)=>({...e,order:i})).sort((a,b)=>
      a.tsUs-b.tsUs||a.order-b.order);
    const pending=new Map(),latenciesMs=[];
    let orphanEnds=0,invalidPairs=0;
    for(const e of ordered){
      if(e.phase==="b"){
        // Never invent a pairing for overlapping same-key submissions.
        assert(!pending.has(e.asyncId),
          "Overlapping compositor frame submissions reused an async identity");
        pending.set(e.asyncId,e.tsUs);
      }else{
        if(!pending.has(e.asyncId)){orphanEnds++;continue;}
        const started=pending.get(e.asyncId);
        pending.delete(e.asyncId);
        if(!(e.tsUs>started)){invalidPairs++;continue;}
        latenciesMs.push((e.tsUs-started)/1000);
      }
    }
    const [role,pid,tid]=streamId.split("/");
    results.push({
      streamId,role,pid:Number(pid),threadId:Number(tid),
      sourceEventCount:ordered.length,
      completedSubmissions:latenciesMs.length,
      orphanEnds,orphanBegins:pending.size,invalidPairs,
      latencyMs:quantiles(latenciesMs),
      latenciesMs,
    });
  }
  return results.sort((a,b)=>b.completedSubmissions-a.completedSubmissions||
    a.streamId.localeCompare(b.streamId));
}
export function qualifySubmitPresentationStages(stages){
  assert(Array.isArray(stages)&&stages.length>=2&&stages.length<=8,
    "Need multiple matched compositor submission/presentation test phases");
  const seen=new Set();
  const maps=stages.map(stage=>{
    assert(typeof stage?.stage==="string"&&!seen.has(stage.stage),
      "Missing or duplicated stage name");
    seen.add(stage.stage);
    assert(stage.malformed===0&&stage.unknownProcessIds?.length===0,
      "Unqualified compositor feedback source");
    assert(stage.selectedCount===stage.events?.length,
      "Compositor source counts do not reconcile");
    const streams=pairSubmitPresentationEvents(stage.events);
    assert(streams.every(x=>x.invalidPairs===0),
      "Source contains nonpositive compositor submission-to-present latency");
    return new Map(streams.map(stream=>[stream.streamId,stream]));
  });
  const common=[...maps[0].keys()].filter(key=>maps.every(map=>
    (map.get(key)?.completedSubmissions??0)>=MIN_COMPLETE));
  assert(common.length>0,
    "No one exact compositor PID/thread had >=60 matched presentation-feedback spans in every phase");
  const minCount=key=>Math.min(...maps.map(m=>m.get(key).completedSubmissions));
  common.sort((a,b)=>minCount(b)-minCount(a)||a.localeCompare(b));
  const selectedStream=common[0];
  const phases=stages.map((stage,i)=>{
    const source=maps[i].get(selectedStream);
    assert(source.orphanBegins+source.orphanEnds<=
      Math.ceil(source.sourceEventCount*.1)+2,
      "Compositor trace lost more than 10% of begin/end events");
    return {
      stage:stage.stage,streamId:source.streamId,
      role:source.role,pid:source.pid,threadId:source.threadId,
      sourceEventCount:source.sourceEventCount,
      pairedPresentations:source.completedSubmissions,
      orphanBegins:source.orphanBegins,orphanEnds:source.orphanEnds,
      submitToPresentationMs:source.latencyMs,
      // Keep the actual selected latencies for independently repeatable
      // quantile calculations, without frame content or external metadata.
      latenciesMs:source.latenciesMs,
    };
  });
  return {
    passed:true,
    source:SUBMIT_PRESENT_SOURCE,
    limits:SUBMIT_PRESENT_LIMITS,
    selectedStream,minimumMatchedPerStage:MIN_COMPLETE,phases,
  };
}

/**
 * The same numeric renderer PID/thread across multiple windows is not
 * sufficient for identity continuity: a browser process could have exited
 * and a PID been recycled between traces. Require exact Windows creation
 * FILETIME captured independently immediately before and after each
 * window, and require one identical generation across all windows.
 */
export function qualifyPresentationRendererBirth(qualified,windows){
  assert(qualified?.passed&&Array.isArray(qualified.phases)&&
    Array.isArray(windows)&&qualified.phases.length===windows.length,
  "Missing aligned presentation windows for generation qualification");
  let verifiedBirth=null;
  for(let i=0;i<windows.length;i++){
    const phase=qualified.phases[i];
    const window=windows[i];
    assert(phase.stage===window.stage,
      "Exact process birth windows are not stage aligned");
    const matches=(items,pid)=>{
      assert(Array.isArray(items));
      const qualified=items.filter(item=>item.pid===pid);
      assert(qualified.length===1,
        "No unique exact-birth record for selected compositor PID");
      const birth=qualified[0].birthFiletime;
      assert(typeof birth==="string"&&/^[1-9][0-9]*$/.test(birth),
        "Missing exact canonical renderer FILETIME generation");
      return birth;
    };
    const before=matches(window.beforeBirth,phase.pid);
    const after=matches(window.afterBirth,phase.pid);
    assert.equal(before,after,
      "Renderer PID was recycled during a presentation window");
    if(verifiedBirth!==null)assert.equal(before,verifiedBirth,
      "Renderer PID was recycled between matched windows");
    verifiedBirth=before;
  }
  return {rendererPid:qualified.phases[0].pid,
    rendererBirthFiletime:verifiedBirth};
}
