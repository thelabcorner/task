import {test} from "node:test";
import assert from "node:assert/strict";
import {
  extractEventToPresentation,qualifyEventToPresentationStages,
  qualifyCompositionInputPresentationStages,INPUT_PRESENT_LIMITS,
} from "../scripts/composition-event-to-presentation.mjs";

const pid=777,tid=456;
const processInfo=[{id:pid,type:"renderer"},{id:888,type:"browser"}];
const marker=(name,phase,ts,{pid:process=pid,tid:thread=tid,
  id="0x5",type="MOUSE_MOVED_EVENT",cat="cc,benchmark,input,input.scrolling"}={})=>({
  name,ph:phase,ts,pid:process,tid:thread,cat,id2:{local:id},
  args:name==="EventLatency"&&phase==="b"?
    {event_latency:{event_type:type,event_latency_id:123}}:{},
});
const PRESENT="SubmitCompositorFrameToPresentationCompositorFrame";
const TERMINATED="RendererMainFinishedToTermination";
const input=(ts,presented,{id="0x5",eventType="MOUSE_MOVED_EVENT",
  lag=12000,process=pid}={})=>[
  marker("EventLatency","b",ts,{id,type:eventType,pid:process}),
  ...(
    presented?[
      marker(PRESENT,"b",ts+2000,{id,pid:process}),
      marker(PRESENT,"e",ts+lag,{id,pid:process}),
    ]:[
      marker(TERMINATED,"b",ts+1000,{id,pid:process}),
      marker(TERMINATED,"e",ts+lag,{id,pid:process}),
    ]
  ),
  marker("EventLatency","e",ts+lag,{id,pid:process}),
];
const traces=(n,presentCount=n)=>{
  const events=[];
  for(let i=0;i<n;i++)
    events.push(...input(1e9+i*60000,i<presentCount));
  return {traceEvents:events};
};
const summary=(name,n=100,presentCount=n)=>
  extractEventToPresentation(traces(n,presentCount),processInfo,name);

test("real EventLatency mouse inputs with completed nested submit-to-presentation are measured",()=>{
  const s=summary("total-control-a",100);
  assert.equal(s.completeInputEvents,100);
  assert.equal(s.mouseEvents,100);
  assert.equal(s.mousePresented,100);
  assert.equal(s.mouseTerminatedWithoutPresentation,0);
  assert.equal(s.streams[0].presentedInputToFeedbackMs.p50Ms,12);
  assert.equal(s.streams[0].presentedInputToFeedbackMs.p99Ms,12);
  assert.equal(s.streams[0].inputToSubmitMs.p95Ms,2);
  assert.equal(s.streams[0].submitToFeedbackMs.p95Ms,10);
  assert.equal(s.streams[0].presentedInputs.length,100);
  assert.deepEqual(s.streams[0].presentedInputs[0]&&{
    inputToSubmitMs:s.streams[0].presentedInputs[0].inputToSubmitMs,
    submitToFeedbackMs:s.streams[0].presentedInputs[0].submitToFeedbackMs,
    feedbackToEventTerminationMs:s.streams[0].presentedInputs[0].feedbackToEventTerminationMs,
  },{inputToSubmitMs:2,submitToFeedbackMs:10,feedbackToEventTerminationMs:0});
});
test("terminated mouse input does NOT get a fabricated 0-ms visual latency",()=>{
  const s=summary("composition-a",100,5);
  assert.equal(s.mouseEvents,100);
  assert.equal(s.mousePresented,5);
  assert.equal(s.mouseTerminatedWithoutPresentation,95);
  assert.equal(s.streams[0].presentedInputToFeedbackMs.count,5);
  assert.equal(s.streams[0].presentedInputToFeedbackMs.p50Ms,12);
  assert.throws(()=>qualifyEventToPresentationStages([
    summary("total-control-a"),s,
    summary("composition-b"),summary("total-control-b"),
  ]),/no same mouse input PID\/thread/);
  assert.match(INPUT_PRESENT_LIMITS,/not assigned zero latency/);
});
test("four measured phases must share one event-latency process and thread",()=>{
  const phases=["total-control-a","composition-a",
    "composition-b","total-control-b"].map(name=>summary(name,110));
  const r=qualifyEventToPresentationStages(phases);
  assert.equal(r.passed,true);
  assert.equal(r.selectedStream,"renderer/777/456");
  assert(r.phases.every(p=>p.presented===110&&p.p95Ms===12));
  const newPid=processInfo.concat({id:999,type:"renderer"});
  const moved=extractEventToPresentation({
    traceEvents:traces(100).traceEvents.map(e=>({...e,pid:999})),
  },newPid,"composition-b");
  assert.throws(()=>qualifyEventToPresentationStages(
    [phases[0],phases[1],moved,phases[3]]),
    /no same mouse input PID\/thread/);
});
test("distinct async IDs are never paired across overlapping input events",()=>{
  const events=[
    marker("EventLatency","b",1e9,{id:"0x5"}),
    marker("EventLatency","b",1e9+1000,{id:"0x6"}),
    marker(PRESENT,"b",1e9+2000,{id:"0x6"}),
    marker(PRESENT,"e",1e9+3000,{id:"0x6"}),
    marker("EventLatency","e",1e9+3000,{id:"0x6"}),
    marker(TERMINATED,"b",1e9+4000,{id:"0x5"}),
    marker(TERMINATED,"e",1e9+7000,{id:"0x5"}),
    marker("EventLatency","e",1e9+7000,{id:"0x5"}),
  ];
  const s=extractEventToPresentation({traceEvents:events},processInfo,"composition-a");
  assert.equal(s.mousePresented,1);
  assert.equal(s.mouseTerminatedWithoutPresentation,1);
  assert.deepEqual(s.streams[0].presentedInputs.map(x=>x.durationMs),[2]);
});
test("overlapping same-key root reused before closure is rejected",()=>{
  const events=[
    marker("EventLatency","b",1e9),
    marker("EventLatency","b",1e9+1000),
    marker("EventLatency","e",1e9+3000),
  ];
  assert.throws(()=>extractEventToPresentation(
    {traceEvents:events},processInfo,"composition-a"),
    /Overlapping EventLatency/);
});
test("unrecognized PID and malformed input source make phase unqualified",()=>{
  const external=extractEventToPresentation({
    traceEvents:[...input(1e9,true),...input(1e9+30000,true,{process:999})],
  },processInfo,"total-control-a");
  assert.deepEqual(external.unknownPids,[999]);
  const phases=["total-control-a","composition-a",
    "composition-b","total-control-b"].map(name=>summary(name,100));
  assert.throws(()=>qualifyEventToPresentationStages([
    external,...phases.slice(1)]),/Malformed or external input source/);
  const malformed=extractEventToPresentation({traceEvents:[
    ...input(1e9,true),marker("EventLatency","b",1e9+20000,{id:"bad"}),
  ]},processInfo,"test");
  assert.equal(malformed.malformed,1);
});
test("input root with presentation stage and termination stage is invalid",()=>{
  const events=[
    marker("EventLatency","b",1e9),
    marker(PRESENT,"b",1e9+1000),
    marker(PRESENT,"e",1e9+5000),
    marker(TERMINATED,"b",1e9+5000),
    marker(TERMINATED,"e",1e9+6000),
    marker("EventLatency","e",1e9+6000),
  ];
  assert.throws(()=>extractEventToPresentation(
    {traceEvents:events},processInfo,"test"),
    /cannot both be presented and terminated/);
});
test("no feedback stage is unknown disposition, not a successful presentation",()=>{
  const s=extractEventToPresentation({traceEvents:[
    marker("EventLatency","b",1e9),
    marker("EventLatency","e",1e9+9000),
  ]},processInfo,"composition-b");
  assert.equal(s.mousePresented,0);
  assert.equal(s.mouseUnknownDisposition,1);
  assert.equal(s.streams[0].presentedInputToFeedbackMs.count,0);
});
test("events with unqualified user-input type cannot become mouse-to-presentation",()=>{
  const s=extractEventToPresentation({traceEvents:[
    ...input(1e9,true,{eventType:"KEY_PRESSED"}),
    ...input(1e9+30000,true,{eventType:"MOUSE_MOVED_EVENT"}),
  ]},processInfo,"composition-a");
  assert.equal(s.completeInputEvents,2);
  assert.equal(s.mouseEvents,1);
  assert.equal(s.mousePresented,1);
});
test("duration percentile p95/p99 reflects true slow input-to-present tail",()=>{
  const e=traces(200,200).traceEvents;
  for(let i=0;i<200;i++){
    if(i%25!==0)continue;
    const rootBegin=e[i*4].ts;
    e[i*4+2].ts=rootBegin+40000;
    e[i*4+3].ts=rootBegin+40000;
  }
  const s=extractEventToPresentation({traceEvents:e},processInfo,"composition-a");
  assert.equal(s.streams[0].presentedInputToFeedbackMs.p95Ms,12);
  assert.equal(s.streams[0].presentedInputToFeedbackMs.p99Ms,40);
});

test("Composition-only qualification measures active frames without inventing Total-control latency",()=>{
  const result=qualifyCompositionInputPresentationStages([
    summary("total-control-a",100,3),
    summary("composition-a",100,100),
    summary("composition-b",100,100),
    summary("total-control-b",100,2),
  ]);
  assert.equal(result.passed,true);
  assert.equal(result.matchedControlPresentationSourceQualified,false);
  assert.equal(result.matchedControlEffectQualified,false);
  assert.equal(result.phases[0].sourceState,"insufficient-feedback-not-zero");
  assert.equal(result.phases[0].p95Ms,null);
  assert.equal(result.phases[0].totalPresented,3);
  assert.equal(result.phases[0].totalTerminatedWithoutPresentation,97);
  assert.equal(result.phases[1].p95Ms,12);
  assert.equal(result.phases[1].inputToSubmitP95Ms,2);
  assert.equal(result.phases[1].submitToFeedbackP95Ms,10);
  assert.equal(result.phases[2].p99Ms,12);
  assert.equal(result.phases[3].p99Ms,null);
  assert.equal(result.phases[3].inputToSubmitP95Ms,null);
  assert.equal(result.phases[3].submitToFeedbackP95Ms,null);
  assert.match(result.limits,/no p95\/p99 comparison/);
});
test("Composition-only source still requires 60 presented inputs on same exact thread in BOTH active windows",()=>{
  const stages=[
    summary("total-control-a",100,3),
    summary("composition-a",100,100),
    summary("composition-b",100,59),
    summary("total-control-b",100,2),
  ];
  assert.throws(()=>qualifyCompositionInputPresentationStages(stages),
    />=60 reported presentations/);
  stages[2]=summary("composition-b",100,100);
  stages[2].streams[0].badStages=1;
  assert.throws(()=>qualifyCompositionInputPresentationStages(stages),
    />=60 reported presentations/);
});
test("different active input process/thread generations cannot be pooled as a single source",()=>{
  const phases=[
    summary("total-control-a",100,3),
    summary("composition-a",100,100),
    summary("composition-b",100,100),
    summary("total-control-b",100,2),
  ];
  phases[2].streams[0].streamId="renderer/777/9999";
  assert.throws(()=>qualifyCompositionInputPresentationStages(phases),
    /one exact input PID\/thread/);
});
test("Control presented frames remain observational, not causal proof of a matching visual update",()=>{
  const stages=["total-control-a","composition-a","composition-b","total-control-b"]
    .map(name=>summary(name,100,100));
  const q=qualifyCompositionInputPresentationStages(stages);
  assert.equal(q.matchedControlPresentationSourceQualified,true);
  assert.equal(q.matchedControlEffectQualified,false);
  assert(q.phases.every(p=>p.p95Ms===12));
});
