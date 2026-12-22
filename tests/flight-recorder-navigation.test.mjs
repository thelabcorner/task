import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {
  recorderTimeWindow,recorderCenterWindow,recorderFrameAtFraction,
  recorderWindowFraction,recorderUsesMonotonic,
} from "../src/lib/flight-recorder-navigation.ts";

const frames=Array.from({length:120},(_,index)=>({
  sequence:index+1,capturedAt:1000+(index*1000),
  capturedMonoMs:100000+index*1000,
}));
test("historical zoom keeps the selected capture in a bounded, centered window",()=>{
  const end=recorderCenterWindow(frames,21,60);
  const visible=recorderTimeWindow(frames,60,end);
  assert(visible.some(frame=>frame.sequence===21));
  assert.equal(visible.at(0).sequence,1);
  assert.equal(visible.at(-1).sequence,51);
  const lateEnd=recorderCenterWindow(frames,115,60);
  assert.equal(lateEnd,frames.at(-1).capturedMonoMs);
  assert.equal(recorderTimeWindow(frames,60,lateEnd).at(-1).sequence,120);
});
test("full-buffer navigator selects actual observations through nonuniform gaps",()=>{
  const irregular=[
    {...frames[0],capturedMonoMs:10},
    {...frames[1],capturedMonoMs:20},
    {...frames[2],capturedMonoMs:900},
  ];
  assert.equal(recorderFrameAtFraction(irregular,0.51).sequence,3);
  assert.equal(recorderFrameAtFraction(irregular,0).sequence,1);
  assert.equal(recorderFrameAtFraction(irregular,1).sequence,3);
  assert.equal(recorderFrameAtFraction(irregular,-500).sequence,1);
  assert.equal(recorderFrameAtFraction(irregular,500).sequence,3);
  assert.equal(recorderFrameAtFraction([],0.5),null);
});
test("retained overview marks only the measured viewport, not invented frames",()=>{
  const visible=recorderTimeWindow(frames,60,recorderCenterWindow(frames,21,60));
  const bounds=recorderWindowFraction(frames,visible);
  assert.equal(bounds.start,0);
  assert.equal(bounds.end,50/119);
  assert.deepEqual(recorderWindowFraction([],[]),{start:0,end:1});
});
test("sample eviction never silently resolves the missing identity to live",()=>{
  assert.equal(recorderCenterWindow(frames,999,60),null);
  assert.equal(recorderTimeWindow([],60,null).length,0);
  assert.deepEqual(recorderTimeWindow(frames,0,frames[4].capturedMonoMs).map(f=>f.sequence),[4,5]);
});
test("manual clock correction does not replace the authoritative monotonic axis",()=>{
  const shifted=frames.map((f,i)=>({...f,capturedAt:i>40?f.capturedAt-90000:f.capturedAt}));
  assert.equal(recorderUsesMonotonic(shifted),true);
  const end=recorderCenterWindow(shifted,80,60);
  assert(recorderTimeWindow(shifted,60,end).some(f=>f.sequence===80));
});
test("a pinned viewport retains identity until its observations actually change",()=>{
  const end=frames[60].capturedMonoMs;
  const previous=recorderTimeWindow(frames,60,end);
  const next=[...frames,{...frames.at(-1),sequence:121,capturedAt:121000,capturedMonoMs:220000}];
  assert.equal(recorderTimeWindow(next,60,end,previous),previous);
  const replaced=next.map(f=>f.sequence===40?{...f}:f);
  assert.notEqual(recorderTimeWindow(replaced,60,end,previous),previous);
});
test("Flight Recorder uses the shared ScrollView for each independently scrolling pane",()=>{
  const workspace=readFileSync(new URL("../src/components/flight-recorder-workspace.tsx",import.meta.url),"utf8");
  const comparison=readFileSync(new URL("../src/components/flight-recorder-comparison.tsx",import.meta.url),"utf8");
  const signals=readFileSync(new URL("../src/components/recorded-signal-list.tsx",import.meta.url),"utf8");
  assert.match(signals,/className="fr-events-scroller"/);
  assert.match(signals,/useVirtualizer/);
  assert.match(signals,/overscan:8/);
  assert.match(workspace,/className="fr-workbench-scroller"/);
  assert.match(workspace,/className="fr-inspector-scroller"/);
  assert.match(comparison,/axis="horizontal" label="Historical device comparison columns"/);
  assert.doesNotMatch(workspace,/<input type="range"/);
  const chart=readFileSync(new URL("../src/components/recorder-timeline.tsx",import.meta.url),"utf8");
  assert.match(chart,/onPointerDown={onDown}/);
  assert.match(chart,/onPointerMove={onMove}/);
  assert.doesNotMatch(chart,/fr-navigator/);
  assert.match(chart,/fr-header-measurements/);
  assert.match(chart,/onToggleProcesses/);
  assert.match(chart,/6 synchronized channels/);
  assert.match(workspace,/const \[showEvents,setShowEvents\]=useState\(false\)/);
  assert.match(workspace,/const \[showProcesses,setShowProcesses\]=useState\(true\)/);
});
