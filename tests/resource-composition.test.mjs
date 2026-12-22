import { test } from "node:test";
import assert from "node:assert/strict";
import {
  EMPTY_ATTRIBUTION, isAttributionPacket, mergeAttributionHistory, projectComposition,
  compareCompositionInterval, reconcileCpuComposition,
} from "../src/lib/resource-composition.ts";

const MiB = 1024 ** 2;
const identity = (id, pid = 1000 + id, startedAt = id) => ({
  id, pid, startedAt, creationTicks: String(134000000000000000 + id),
  name: "process-" + id + ".exe", parentPid: null,
});
const at = 1796148000000;
const sample = (sequence, rows, overrides = {}) => ({
  sequence, capturedAt: at + sequence * 1000, capturedMonoMs: sequence * 1000,
  sampleIntervalMs: 1000, totalCpu: 60, usedMemory: 500 * MiB,
  totalMemory: 2048 * MiB, cpuSource: "nt-kernel",
  systemCpuSource:"nt-processor-time", memoryKind: "private",
  processes: rows, ...overrides,
});
const packet = (frames, identities, more = {}) => ({
  frames, identities, droppedHistory: 0, truncated: false, ...more,
});
function historyOf(frames, ids) {
  return mergeAttributionHistory(EMPTY_ATTRIBUTION, packet(frames, ids));
}

test("attribution packet enforces numeric identities and observed metrics", () => {
  const okay = packet([sample(1, [[1, 1.5, 100 * MiB, 1]])], [identity(1)]);
  assert.equal(isAttributionPacket(okay), true);
  assert.equal(isAttributionPacket({...okay, frames: [{...okay.frames[0], processes: [[1,NaN,0,1]]}]}), false);
  assert.equal(isAttributionPacket({...okay, identities: [{id:1,name:"P",creationTicks:12,pid:1}]}), false);
  assert.equal(isAttributionPacket({...okay, frames: [{...okay.frames[0], capturedAt: NaN}]}), false);
});

test("malformed IPC packets fail closed before they enter the projection history",()=>{
  const known=sample(1,[[1,2,10*MiB,1]]);
  const okay=packet([known],[identity(1)]);
  assert(isAttributionPacket(okay));
  const invalid=[
    packet([known],[]),
    packet([known,known],[identity(1)]),
    packet([{...known,usedMemory:Infinity}],[identity(1)]),
    packet([{...known,totalCpu:NaN}],[identity(1)]),
    packet([{...known,sampleIntervalMs:-3}],[identity(1)]),
    packet([{...known,processes:[[1,2,MiB,1],[1,3,MiB,1]]}],[identity(1)]),
    packet([{...known,processes:[[1,2,MiB,2]]}],[identity(1)]),
    packet([{...known,processes:[[1,2,1.5,1]]}],[identity(1)]),
    packet([known],[identity(1),identity(1)]),
    packet([known],[{...identity(1),creationTicks:"x".repeat(70)}]),
    packet([known],[{...identity(1),creationTicks:"0"}]),
    packet([known],[{...identity(1),creationTicks:"01"}]),
    packet([known],[{...identity(1),creationTicks:"not-a-filetime"}]),
    packet([known],[{...identity(1),creationTicks:"18446744073709551616"}]),
    {...okay,droppedHistory:-1},
    {...okay,truncated:"false"},
  ];
  for(const input of invalid)assert.equal(isAttributionPacket(input),false);
  assert(isAttributionPacket(packet([],[])),"an empty incremental reply is permitted");
  assert(isAttributionPacket(packet([known],[{...identity(1),creationTicks:null}])),
    "a missing exact process birth is allowed, but cannot prove continuity");
});

test("a process with unknown exact creation time is visibly unverified",()=>{
  const p=projectComposition(historyOf([
    sample(1,[[1,2,10*MiB,1]]),
  ],[{...identity(1),creationTicks:null}]),"cpu",60_000);
  assert.match(p.contributors[0].name,/identity unverified/);
});
test("empty incremental packets preserve the existing large immutable history and caches",()=>{
  const frames=Array.from({length:360},(_,i)=>sample(i+1,[[1,2,MiB,1]]));
  const original=mergeAttributionHistory(EMPTY_ATTRIBUTION,
    packet(frames,[identity(1)],{truncated:true}));
  assert.strictEqual(mergeAttributionHistory(original,packet([],[])),original);
  const dropped=mergeAttributionHistory(original,packet([],[],{droppedHistory:3}));
  assert.notStrictEqual(dropped,original);
  assert.strictEqual(dropped.frames,original.frames);
  assert.strictEqual(dropped.identities,original.identities);
  assert.equal(dropped.droppedHistory,3);
  assert.equal(dropped.truncated,true);
  assert.equal(mergeAttributionHistory(original,packet([],[]),2).frames.length,2,
    "capacity reductions still evict samples, even when no new data arrives");
  const renamed=mergeAttributionHistory(original,packet([],[{...identity(1),name:"renamed.exe"}]));
  assert.equal(renamed.identities[1].name,"renamed.exe",
    "metadata-only corrections are not mistaken for an empty no-op");
  assert.equal(mergeAttributionHistory(EMPTY_ATTRIBUTION,packet([],[],{truncated:true})).truncated,true);
});

test("range backfill merges earlier generations without losing the live tail or duplicating frames", () => {
  const newest = packet([sample(4, [[1, 1, MiB, 1]]), sample(5, [[1, 2, MiB, 1]])], [identity(1)]);
  const old = packet([sample(2, [[2, 3, MiB, 1]]), sample(3, [[2, 4, MiB, 1]])], [identity(2)]);
  let history = mergeAttributionHistory(EMPTY_ATTRIBUTION, newest);
  history = mergeAttributionHistory(history, old);
  assert.deepEqual(history.frames.map(f=>f.sequence), [2,3,4,5]);
  assert.deepEqual(Object.keys(history.identities).sort(), ["1","2"]);
  history = mergeAttributionHistory(history, newest, 3);
  assert.deepEqual(history.frames.map(f=>f.sequence), [3,4,5]);
  assert.deepEqual(Object.keys(history.identities).sort(), ["1","2"]);
  history = mergeAttributionHistory(history, packet([sample(6, [[1, 5, MiB, 1]])], [identity(1)]), 3);
  assert.deepEqual(history.frames.map(f=>f.sequence), [4,5,6]);
  assert.deepEqual(Object.keys(history.identities), ["1"], "unreferenced process metadata must expire");
});

test("a process never entering a top-eight leaderboard remains visible in full-roster history", () => {
  const ids = Array.from({length:11},(_,i)=>identity(i+1));
  const rows = (delta) => ids.map(({id})=>[id, id===11 ? .1 : 10-id*.4,
    (id===11 ? 4 : 10*id) * MiB + delta, 1]);
  const history = historyOf([sample(1,rows(0)),sample(2,rows(MiB))],ids);
  const pinned = projectComposition(history,"memory",90_000,null,8,[11]);
  assert(pinned.contributors.some(c=>c.id===11));
  const index=pinned.contributors.findIndex(c=>c.id===11);
  assert.equal(pinned.points[0].values[index], 4/1024);
  assert(pinned.points[1].values[pinned.contributors.length-2] > 0,
    "known omitted process memory belongs to Other, not Unattributed");
});

test("CPU start-baseline unavailable is not ranked as a measured zero", () => {
  const hist = historyOf([
    sample(1,[[1, 0,50*MiB,0]],{totalCpu:20}),
    sample(2,[[1, 12,50*MiB,1]],{totalCpu:20}),
  ],[identity(1)]);
  const cpu = projectComposition(hist,"cpu",60_000);
  assert.equal(cpu.contributors[0].average,12);
  assert(cpu.points[0].coverage<1);
  assert.match(cpu.issue,/lack a measured baseline/);
  assert.equal(cpu.points[0].values.at(-1),20,
    "unmeasured CPU share belongs to residual, not imaginary process zero");
});

test("73% historical unassigned peak does not claim 73% current when current total CPU is 20%",()=>{
  const h=historyOf([
    sample(1,[[1,7,10*MiB,1]],{totalCpu:80}),
    sample(2,[[1,5,10*MiB,1]],{totalCpu:20}),
  ],[identity(1)]);
  const projection=projectComposition(h,"cpu",60_000);
  const unassigned=projection.contributors.find(c=>c.id==="unattributed");
  assert(unassigned);
  assert.equal(unassigned.peak,73,
    "historical peak can be 73% without implying current usage of 73%");
  assert.equal(unassigned.current,15);
  assert.equal(unassigned.peakAt,at+1000,
    "the source timestamp of the historical peak must remain inspectable");
  assert.match(unassigned.name,/not System process/);
  const point=projection.points.at(-1);
  const accounting=reconcileCpuComposition(point,{
    cpu:20,capturedAt:point.time,
  });
  assert.equal(accounting.total,20);
  assert.equal(accounting.assigned,5);
  assert.equal(accounting.unassigned,15);
  assert.equal(accounting.status,"same-sample");
  assert(accounting.unassigned<=accounting.total);
});

test("older native packets containing PID 0 idle cannot inflate busy CPU in any frontend grouping",()=>{
  const idle={...identity(1,0),pid:0,name:"<system>",creationTicks:"0"};
  const realSystem={...identity(2,4),pid:4,name:"System"};
  const worker=identity(3,1234);
  const f=sample(1,[[1,73,0,1],[2,2,10*MiB,1],[3,5,20*MiB,1]],{totalCpu:20});
  const legacy=packet([f],[idle,realSystem,worker]);
  assert(isAttributionPacket(legacy),
    "legacy NT packets remain accepted but PID 0 must be removed during merge");
  const h=mergeAttributionHistory(EMPTY_ATTRIBUTION,legacy);
  assert(h.frames[0].processes.every(row=>row[0]!==1),
    "idle time must not be treated as positive process CPU");
  assert(!h.identities[1]);
  assert.equal(h.identities[2].pid,4,
    "the actual System process must still be available for attribution");
  const cpu=projectComposition(h,"cpu",60_000);
  const p=cpu.points[0];
  assert.equal(p.total,20);
  assert.equal(p.attributed,7);
  assert.equal(p.values.at(-1),13);
  assert(!p.mismatch);
});

test("CPU composition and CPU tile measurements are only comparable at exact capture time",()=>{
  const p={
    time:at+2000,sequence:2,values:[5,15],total:20,attributed:5,
    mismatch:false,coverage:.5,
  };
  assert.equal(reconcileCpuComposition(p,{cpu:73,capturedAt:at+1000}).status,
    "different-sample","old 73% CPU reading is not a conflict with 20% composition");
  assert.equal(reconcileCpuComposition(p,{cpu:73,capturedAt:at+2000}).status,
    "inconsistent","the exact same native sample cannot have two system CPU totals");
  assert.equal(reconcileCpuComposition(p,{cpu:20,capturedAt:at+2000},true).status,
    "historical","a frozen view cannot claim to match live CPU");
  assert.equal(reconcileCpuComposition({...p,attributed:25,mismatch:true},null).status,
    "inconsistent");
  assert.equal(reconcileCpuComposition(null,null),null);
});

test("CPU average weights measured intervals, memory does not infer occupancy across a gap", () => {
  const f1 = sample(1,[[1,10,10*MiB,1]],{sampleIntervalMs:1000,usedMemory:100*MiB});
  const f2 = sample(2,[[1,40,30*MiB,1]],{sampleIntervalMs:4000,usedMemory:100*MiB});
  const h = historyOf([f1,f2],[identity(1)]);
  const c = projectComposition(h,"cpu",60_000);
  const m = projectComposition(h,"memory",60_000);
  assert.equal(c.contributors[0].average,34);
  assert.equal(m.contributors[0].average,20/1024);
});

test("rank by average, peak, current and cumulative CPU time use distinct measured semantics",()=>{
  const ids=[identity(1),identity(2),identity(3)];
  const h=historyOf([
    sample(1,[[1,0,50*MiB,0],[2,10,10*MiB,1],[3,0,0,1]],{totalCpu:65}),
    sample(2,[[1,0,40*MiB,0],[2,10,10*MiB,1],[3,0,0,1]],{totalCpu:65}),
    sample(3,[[1,15,1*MiB,1],[2,10,10*MiB,1],[3,20,20*MiB,1]],{totalCpu:65}),
  ],ids);
  const lead=(metric,rank)=>projectComposition(h,metric,60_000,null,1,[],[],rank)
    .contributors[0].id;
  assert.equal(lead("cpu","average"),1);
  assert.equal(lead("cpu","peak"),3);
  assert.equal(lead("cpu","current"),3);
  assert.equal(lead("cpu","cumulative"),2,
    "cumulative CPU time integrates intervals and must not rank by average");
  assert.equal(lead("memory","average"),1);
  assert.equal(lead("memory","peak"),1);
  assert.equal(lead("memory","current"),3);
  assert.equal(lead("memory","growth"),3,
    "only same-process measured memory endpoint deltas count toward growth");
  assert.equal(lead("memory","cumulative"),1,
    "unsupported cumulative RAM ranking falls back to average, not byte-seconds");
  assert.equal(lead("cpu","growth"),1,
    "unsupported CPU growth ranking falls back to measured average");
});
test("pinning overrides rank transitions without folding the pinned process into Other",()=>{
  const h=historyOf([
    sample(1,[[1,3,3*MiB,1],[2,9,9*MiB,1]]),
    sample(2,[[1,4,4*MiB,1],[2,10,10*MiB,1]]),
  ],[identity(1),identity(2)]);
  for (const rank of ["average","peak","current","growth"]) {
    const projection=projectComposition(h,"memory",60_000,null,1,[1],[],rank);
    assert.equal(projection.contributors[0].id,1);
    assert.equal(projection.points.at(-1).values[1],10/1024);
  }
});
test("a process system-total overrun is flagged, never normalized or assigned negative residual", () => {
  const hist = historyOf([
    sample(1,[[1,30,600*MiB,1]],{usedMemory:500*MiB,totalCpu:20}),
  ],[identity(1)]);
  const memory = projectComposition(hist,"memory",90_000);
  const cpu = projectComposition(hist,"cpu",90_000);
  assert.equal(memory.points[0].values[0],600/1024);
  assert.equal(memory.points[0].values.at(-1),0);
  assert.equal(memory.points[0].mismatch,true);
  assert.match(memory.issue,/not reconciled/);
  assert.equal(cpu.points[0].mismatch,true);
});

test("incompatible CPU Utility and fallback resident memory never masquerade as measured composition", () => {
  const hist = historyOf([sample(1,[[1,10,MiB,1]],{
    cpuSource:"pdh-utility",memoryKind:"resident",
  })],[identity(1)]);
  assert.equal(projectComposition(hist,"cpu",60_000).measuredCount,0);
  assert.equal(projectComposition(hist,"memory",60_000).measuredCount,0);
  const mixed=historyOf([sample(1,[[1,10,MiB,1]],{
    cpuSource:"nt-kernel",systemCpuSource:"sysinfo",
  })],[identity(1)]);
  assert.equal(projectComposition(mixed,"cpu",60_000).measuredCount,0,
    "NT process CPU time cannot be reconciled with an independently sourced sysinfo system total");
});

test("process creation identity is never collapsed when Windows reuses a PID", () => {
  const before=identity(1, 1234, 20), after=identity(2, 1234, 21);
  const h=historyOf([
    sample(1,[[1,20,40*MiB,1]]),
    sample(2,[[2,25,50*MiB,1]]),
  ],[before,after]);
  const projection=projectComposition(h,"memory",60_000);
  assert.deepEqual(projection.contributors.filter(c=>typeof c.id==="number").map(c=>c.id),[2,1]);
  assert.equal(projection.points[0].values[0],0);
  assert.equal(projection.points[1].values[1],0);
});

test("exited processes report measured absence rather than a stale current usage",()=>{
  const h=historyOf([
    sample(1,[[1,10,100*MiB,1],[2,2,20*MiB,1]]),
    sample(2,[[1,0,80*MiB,1],[2,4,30*MiB,1]]),
    sample(3,[[2,3,40*MiB,1]]),
  ],[identity(1),identity(2)]);
  const memory=projectComposition(h,"memory",60_000);
  const exited=memory.contributors.find(c=>c.id===1);
  assert.equal(exited?.current,0);
  assert.equal(exited?.change,-100/1024);
  assert.equal(exited?.average,60/1024,
    "mean over the full selected interval includes observed process absence");
});
test("dominant newly active contributor displaces a stale incumbent despite rank hysteresis",()=>{
  const ids=[identity(1),identity(2),identity(3)];
  const rows=(third)=>[[1,12,12*MiB,1],[2,9,9*MiB,1],[3,third,third*MiB,1]];
  const h=historyOf([
    sample(1,rows(1),{totalCpu:90}),
    sample(2,rows(60),{totalCpu:90}),
  ],ids);
  const earlier=projectComposition(h,"cpu",1000,at+1000,2);
  assert.deepEqual(earlier.contributors.slice(0,2).map(c=>c.id),[1,2]);
  const next=projectComposition(h,"cpu",1000,at+2000,2,[],[1,2]);
  assert(next.contributors.some(c=>c.id===3),"new dominant process must become visible");
  assert(next.contributors.some(c=>c.id===1),"preserve the stronger incumbent");
  const pinned=projectComposition(h,"cpu",1000,at+2000,2,[2],[1,2]);
  assert(pinned.contributors.some(c=>c.id===2),"pin overrides automatic selection");
  assert(pinned.contributors.some(c=>c.id===3),"dominant challenger still appears");
});
test("a history truncation indicator clears after the affected old sample is evicted",()=>{
  let h=mergeAttributionHistory(EMPTY_ATTRIBUTION,
    packet([sample(1,[[1,1,MiB,1]])],[identity(1)],{truncated:true}),2);
  assert.equal(h.truncated,true);
  h=mergeAttributionHistory(h,packet([sample(2,[[1,1,MiB,1]])],[identity(1)]),2);
  assert.equal(h.truncated,true);
  h=mergeAttributionHistory(h,packet([sample(3,[[1,1,MiB,1]])],[identity(1)]),2);
  assert.equal(h.truncated,false);
});
test("a contributor retains the same semantic color when its ranking changes",()=>{
  const h=historyOf([
    sample(1,[[1,20,40*MiB,1],[2,5,60*MiB,1]]),
    sample(2,[[1,25,70*MiB,1],[2,8,10*MiB,1]]),
  ],[identity(1),identity(2)]);
  const before=projectComposition(h,"memory",1000,at+1000,2);
  const after=projectComposition(h,"memory",1000,at+2000,2);
  assert.notDeepEqual(before.contributors.slice(0,2).map(c=>c.id),
    after.contributors.slice(0,2).map(c=>c.id));
  for(const id of [1,2]){
    assert.equal(before.contributors.find(c=>c.id===id)?.colorIndex,
      after.contributors.find(c=>c.id===id)?.colorIndex);
  }
});
test("duplicate/backward native timestamps cannot create reversed chart polygons",()=>{
  const h=historyOf([
    sample(1,[[1,2,MiB,1]],{capturedAt:at+1000}),
    sample(2,[[1,3,MiB,1]],{capturedAt:at+1000}),
    sample(3,[[1,4,MiB,1]],{capturedAt:at+900}),
    sample(4,[[1,5,MiB,1]],{capturedAt:at+4000}),
  ],[identity(1)]);
  const plot=projectComposition(h,"cpu",60_000);
  assert.deepEqual(plot.points.map(p=>p.sequence),[1,4]);
  assert.match(plot.issue,/timestamps moved backward/);
});
test("query boundaries use actual timestamps rather than index-spaced fake observations", () => {
  const frames=[
    sample(1,[[1,1,MiB,1]]),
    sample(2,[[1,2,MiB,1]],{capturedAt:at+9000}),
    sample(3,[[1,3,MiB,1]],{capturedAt:at+30000}),
  ];
  const h=historyOf(frames,[identity(1)]);
  assert.deepEqual(projectComposition(h,"cpu",25000).points.map(f=>f.sequence),[2,3]);
  assert.deepEqual(projectComposition(h,"cpu",10000,at+9500).points.map(f=>f.sequence),[1,2]);
});

test("resource history and projection remain bounded at 2,000 processes",()=>{
  const ids=Array.from({length:2000},(_,i)=>identity(i+1));
  const entries=ids.map(x=>[x.id,1,1*MiB,1]);
  const h=historyOf([sample(1,entries),sample(2,entries)],[...ids]);
  const projected=projectComposition(h,"memory",60_000,null,9);
  assert.equal(projected.contributors.length,11);
  assert.equal(projected.points.length,2);
  assert(projected.points.every(p=>Math.abs(p.values.reduce((a,b)=>a+b,0)-p.total/1024**0)<1e-6)===false,
    "unreconciled resource totals must not be forcibly fit");
  assert.equal(projected.points[0].mismatch,true,
    "large summed process memory legitimately exceeds smaller system sample");
});

test("selected time interval comparison uses real endpoints and rejects mismatched coverage",()=>{
  const h=historyOf([
    sample(1,[[1,8,90*MiB,1]],{usedMemory:300*MiB}),
    sample(2,[[1,13,100*MiB,1]],{usedMemory:320*MiB}),
    sample(3,[[1,5,120*MiB,1]],{usedMemory:350*MiB}),
  ],[identity(1)]);
  const projection=projectComposition(h,"memory",60_000);
  assert.equal(compareCompositionInterval(projection,[at+1000,at+3000])?.totalChange,50/1024);
  assert.equal(compareCompositionInterval(projection,[at+1000,at+3000])?.byContributor[0],30/1024);
  assert.equal(compareCompositionInterval(projection,[at+1800,at+2300]),null,
    "a range with fewer than 2 observed snapshots has no fabricated delta");
  const broken=historyOf([
    sample(1,[[1,0,MiB,0]]),sample(2,[[1,10,MiB,1]]),
  ],[identity(1)]);
  assert.equal(compareCompositionInterval(projectComposition(broken,"cpu",60_000),
    [at+1000,at+2000]),null,"CPU baseline absence cannot produce a valid endpoint delta");
});
