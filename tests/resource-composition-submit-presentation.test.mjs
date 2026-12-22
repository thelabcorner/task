import {test} from "node:test";
import assert from "node:assert/strict";
import {
  extractSubmitPresentationEvents,pairSubmitPresentationEvents,
  qualifySubmitPresentationStages,qualifyPresentationRendererBirth,
  SUBMIT_PRESENT_LIMITS,
} from "../scripts/composition-submit-presentation.mjs";

const MARK="SubmitCompositorFrameToPresentationCompositorFrame";
const pid=1123,tid=772;
const roles=[{id:1123,type:"renderer"},{id:2323,type:"browser"},
  {id:4444,type:"GPU"}];
const mark=(ph,ts,id="0x1",process=pid,thread=tid)=>({
  name:MARK,cat:"cc,benchmark,disabled-by-default-devtools.timeline.frame",
  pid:process,tid:thread,ph,ts,id2:{local:id},
  args:{},
});
const gen=(stageName,n=100,{process=pid,thread=tid,
  latencyUs=16666,spaceUs=20000}={})=>{
  const events=[];
  for(let i=0;i<n;i++){
    const ts=1e11+i*spaceUs;
    events.push(mark("b",ts,i%2?"0x1":"0x11",process,thread));
    events.push(mark("e",ts+latencyUs,i%2?"0x1":"0x11",process,thread));
  }
  return extractSubmitPresentationEvents({traceEvents:events},roles,stageName);
};

test("extracts only qualified renderer trace async b/e and correct source",()=>{
  const source=extractSubmitPresentationEvents({traceEvents:[
    mark("b",100000),mark("e",110000),mark("b",120000,"0x4",4444),
    {name:"FramePresented",cat:"cc,benchmark",pid,tid,ph:"I",ts:130000},
  ]},roles,"total");
  assert.equal(source.sourceSpanEvents,3);
  assert.equal(source.selectedCount,2);
  assert.equal(source.otherRole,1);
  assert.equal(source.malformed,0);
  assert.equal(source.events[0].asyncId,"local:0x1");
});

test("pairs nested async frame stages by unique id2 not adjacent timestamps",()=>{
  const source=extractSubmitPresentationEvents({traceEvents:[
    mark("b",100000,"0x1"),
    mark("b",101000,"0x11"),
    mark("e",105000,"0x11"),
    mark("e",120000,"0x1"),
  ]},roles,"comp");
  const stream=pairSubmitPresentationEvents(source.events)[0];
  assert.equal(stream.completedSubmissions,2);
  assert.equal(stream.latencyMs.p50Ms,4);
  assert.equal(stream.latencyMs.p95Ms,20);
  assert.deepEqual(stream.latenciesMs,[4,20]);
  assert.equal(stream.orphanBegins+stream.orphanEnds,0);
});

test("repeated completed async frame identities can be reused serially",()=>{
  const source=gen("total",200,{latencyUs:5500});
  const stream=pairSubmitPresentationEvents(source.events)[0];
  assert.equal(stream.completedSubmissions,200);
  assert.equal(stream.latencyMs.p50Ms,5.5);
  assert.equal(stream.latencyMs.p99Ms,5.5);
  assert.equal(stream.invalidPairs,0);
});

test("same-key overlapping submissions are not guessed into artificial pairs",()=>{
  const source=extractSubmitPresentationEvents({traceEvents:[
    mark("b",100000,"0x1"),mark("b",110000,"0x1"),
    mark("e",120000,"0x1"),mark("e",130000,"0x1"),
  ]},roles,"active");
  assert.throws(()=>pairSubmitPresentationEvents(source.events),
    /Overlapping compositor frame submissions/);
});

test("orphan trace-boundary begin/end are reported, not zero-valued samples",()=>{
  const source=extractSubmitPresentationEvents({traceEvents:[
    mark("e",90000,"0x9"),mark("b",100000,"0x1"),
    mark("e",110000,"0x1"),mark("b",120000,"0x7"),
  ]},roles,"active");
  const stream=pairSubmitPresentationEvents(source.events)[0];
  assert.equal(stream.completedSubmissions,1);
  assert.equal(stream.orphanBegins,1);
  assert.equal(stream.orphanEnds,1);
  assert.deepEqual(stream.latenciesMs,[10]);
});

test("requires same pid+thread and 60 complete feedback spans in all windows",()=>{
  const stages=[gen("total-a"),gen("comp-a"),gen("comp-b"),gen("total-b")];
  const r=qualifySubmitPresentationStages(stages);
  assert.equal(r.passed,true);
  assert.equal(r.selectedStream,"renderer/1123/772");
  assert(r.phases.every(p=>p.pairedPresentations===100));
  assert.equal(r.phases[1].submitToPresentationMs.p95Ms,16.666);
  assert.match(SUBMIT_PRESENT_LIMITS,/not measure full input-to-display/);
  assert.throws(()=>qualifySubmitPresentationStages([
    gen("total-a"),gen("comp-b",100,{thread:999}),
  ]),/one exact compositor PID\/thread/);
  assert.throws(()=>qualifySubmitPresentationStages([
    gen("total-a"),gen("comp-b",59),
  ]),/>=60 matched/);
});

test("unknown/recycled CDP PIDs cannot contribute to renderer timing",()=>{
  const s=extractSubmitPresentationEvents(
    {traceEvents:[mark("b",100000,"0x1",9999)]},roles,"x");
  assert.deepEqual(s.unknownProcessIds,[9999]);
  assert.throws(()=>qualifySubmitPresentationStages([s,gen("y")]),
    /Unqualified compositor feedback source/);
  assert.throws(()=>extractSubmitPresentationEvents(
    {traceEvents:[]},[{id:222,type:"renderer"},{id:222,type:"browser"}],"x"),
    /duplicated PID/);
});

test("missing async key, bad phase/category/timestamp refuse fabricated feedback",()=>{
  const originals=[
    {...mark("b",100000),id2:null},
    {...mark("b",100000),ph:"X",dur:999},
    {...mark("b",100000),ts:NaN},
    {...mark("b",100000),cat:"not-benchmark"},
  ];
  const source=extractSubmitPresentationEvents({traceEvents:originals},roles,"x");
  assert.equal(source.selectedCount,0);
  assert.equal(source.malformed,4);
  assert.throws(()=>qualifySubmitPresentationStages([source,gen("y")]),
    /Unqualified compositor feedback source/);
});

test("confirmed submission-to-presentation upper tail contributes correctly to p99",()=>{
  const a=gen("total-a",200,{latencyUs:10000});
  const b=gen("comp-b",200,{latencyUs:10000});
  for(let i=0;i<b.events.length;i+=2)
    if((i/2)%25===0)b.events[i+1].tsUs=b.events[i].tsUs+40000;
  const r=qualifySubmitPresentationStages([a,b]);
  assert.equal(r.phases[0].submitToPresentationMs.p99Ms,10);
  assert.equal(r.phases[1].submitToPresentationMs.p95Ms,10);
  assert.equal(r.phases[1].submitToPresentationMs.p99Ms,40);
});

test("cannot silently accept >10% incomplete trace b/e pairs",()=>{
  const good=gen("total-a",100);
  const truncated=gen("comp-b",120);
  // Remove every fourth begin, leaving orphan ends without introducing
  // overlapping same-ID beginnings that rightly fail an earlier guard.
  truncated.events=truncated.events.filter((e,i)=>i%8!==0);
  truncated.selectedCount=truncated.events.length;
  assert.throws(()=>qualifySubmitPresentationStages([good,truncated]),
    /lost more than 10%/);
});

test("trace without matched presentation feedback cannot imply observed zero latency",()=>{
  const empty=extractSubmitPresentationEvents({traceEvents:[]},roles,"comp-b");
  assert.equal(empty.selectedCount,0);
  assert.throws(()=>qualifySubmitPresentationStages([gen("total-a"),empty]),
    /one exact compositor PID\/thread/);
});

test("selected compositor PID and thread require one exact FILETIME generation across phases",()=>{
  const q=qualifySubmitPresentationStages([gen("total-a"),gen("comp-b")]);
  const identity=stage=>({
    stage,
    beforeBirth:[{pid:1123,birthFiletime:"134406473900522433"}],
    afterBirth:[{pid:1123,birthFiletime:"134406473900522433"}],
  });
  const good=[identity("total-a"),identity("comp-b")];
  const verified=qualifyPresentationRendererBirth(q,good);
  assert.equal(verified.rendererPid,1123);
  assert.equal(verified.rendererBirthFiletime,"134406473900522433");
  assert.throws(()=>qualifyPresentationRendererBirth(q,[
    good[0],{...good[1],
      afterBirth:[{pid:1123,birthFiletime:"134406473900522434"}]},
  ]),/recycled during/);
  assert.throws(()=>qualifyPresentationRendererBirth(q,[
    good[0],{...good[1],
      beforeBirth:[{pid:1123,birthFiletime:"134406473900522434"}],
      afterBirth:[{pid:1123,birthFiletime:"134406473900522434"}]},
  ]),/recycled between/);
  assert.throws(()=>qualifyPresentationRendererBirth(q,[
    good[0],{...good[1],beforeBirth:[]},
  ]),/No unique exact-birth/);
});
