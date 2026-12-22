import test from "node:test";
import assert from "node:assert/strict";
import {summarizeNormalPhase,makeCompositionObserverCommands} from "../scripts/composition-normal-sampling.mjs";

const stamp=second=>new Date(Date.UTC(2026,11,1,18,0,second)).toISOString();
const member=(pid,birth,roleTicks,privateBytes=4096)=>({
  pid,birthFiletime:String(birth),cpu100ns:String(roleTicks),
  privateBytes,workingSetBytes:privateBytes,
});
function row(second,members,normalizedCpuPct){
  return {timestampUtc:stamp(second),elapsedSeconds:second,
    normalizedCpuPct,totalPrivateBytes:members.reduce((s,m)=>s+m.privateBytes,0),
    members};
}
const stage={measuredStart:stamp(0),measuredEnd:stamp(3)};
const processors=4;
test("per-role machine-normalized CPU reconciles exact birth-qualified host and renderer",()=>{
  const roles=new Map([["101/300","diagnostic-host"],["102/400","renderer"]]);
  const samples=[
    row(0,[member(101,300,0),member(102,400,0)],null),
    row(1,[member(101,300,1000000),member(102,400,2000000)],7.5),
    row(2,[member(101,300,2000000),member(102,400,4000000)],7.5),
  ];
  const summary=summarizeNormalPhase(samples,roles,stage,processors);
  assert.equal(summary.qualifiedIntervals,2);
  assert.equal(summary.cpuMachinePercent.diagnosticHost.p50,2.5);
  assert.equal(summary.cpuMachinePercent.renderer.p50,5);
  assert.equal(summary.cpuMachinePercent.wholeFamily.p50,7.5);
  assert.equal(summary.cpuMachinePercent.reconciliationAbsPct.max,0);
  assert.equal(summary.privateMiB.gpuProcess.count,0,
    "Unknown/absent GPU process must not become measured zero");
});
test("new PID generation never receives the recycled PID's old CPU baseline",()=>{
  const roles=new Map([["101/300","diagnostic-host"],["101/999","diagnostic-host"]]);
  const samples=[
    row(0,[member(101,300,50000000)],null),
    row(1,[member(101,999,90000000)],0),
    row(2,[member(101,999,91000000)],2.5),
  ];
  const summary=summarizeNormalPhase(samples,roles,stage,processors);
  assert.equal(summary.missingProcessGenerations,1);
  assert.equal(summary.cpuMachinePercent.diagnosticHost.count,1);
  assert.equal(summary.cpuMachinePercent.diagnosticHost.p50,2.5);
  assert.equal(summary.cpuMachinePercent.wholeFamily.p95,2.5);
});
test("unclassified exact-generation CPU remains explicitly qualified as unknown",()=>{
  const roles=new Map([["101/300","diagnostic-host"]]);
  const samples=[
    row(0,[member(101,300,0),member(900,700,0)],null),
    row(1,[member(101,300,1000000),member(900,700,2000000)],7.5),
    row(2,[member(101,300,2000000),member(900,700,4000000)],7.5),
  ];
  const summary=summarizeNormalPhase(samples,roles,stage,processors);
  assert.equal(summary.unknownRoleCpuIntervals,2);
  assert.equal(summary.cpuMachinePercent.unclassifiedWebViewOrDescendant.p50,5);
  assert.equal(summary.cpuMachinePercent.renderer.count,0);
});
test("source observer mismatch fails rather than fabricating CPU accounting",()=>{
  const roles=new Map([["101/300","diagnostic-host"]]);
  const samples=[
    row(0,[member(101,300,0)],null),
    row(1,[member(101,300,1000000)],99),
  ];
  assert.throws(()=>summarizeNormalPhase(samples,roles,stage,processors),
    /Family CPU disagrees/);
});

test("sub-500ms observer catch-up is invalid coverage, not a reconciled 1Hz CPU interval",()=>{
  const roles=new Map([["101/300","diagnostic-host"]]);
  const samples=[
    row(0,[member(101,300,0)],null),
    {...row(0,[member(101,300,1000000)],99),
      timestampUtc:"2026-12-01T18:00:00.080Z",elapsedSeconds:0.080},
    {...row(1,[member(101,300,2000000)],2.5),
      timestampUtc:"2026-12-01T18:00:01.080Z",elapsedSeconds:1.080},
  ];
  const summary=summarizeNormalPhase(samples,roles,stage,processors);
  assert.equal(summary.invalidIntervals,1);
  assert.equal(summary.qualifiedIntervals,1);
  assert.equal(summary.cpuMachinePercent.diagnosticHost.p50,2.5);
  assert.equal(summary.cpuMachinePercent.reconciliationAbsPct.max,0);
});

test("optional GPU Engine collection never blocks the primary one-second CPU observer",()=>{
  const cmds=makeCompositionObserverCommands({
    pid:123,executable:"C:/test/task-composition-probe.exe",
    launchedAfterUtc:"2026-12-01T12:00:00.000Z",out:"artifacts/test",
    gpuEngine:true,
  });
  assert(cmds.primary.includes("-Samples"));
  assert.equal(cmds.primary[cmds.primary.indexOf("-IntervalMs")+1],"1000");
  assert(!cmds.primary.includes("-GpuEngineCounters"));
  assert(!cmds.primary.includes("-GpuMemoryCounters"));
  assert(cmds.engine.includes("-GpuEngineCounters"));
  assert.equal(cmds.engine[cmds.engine.indexOf("-IntervalMs")+1],"2000");
  assert(cmds.primary[cmds.primary.indexOf("-OutputPath")+1]
    .endsWith("process-family.json"));
  assert(cmds.engine[cmds.engine.indexOf("-OutputPath")+1]
    .endsWith("gpu-engine-process-family.json"));
  const base=makeCompositionObserverCommands({
    pid:123,executable:"test.exe",launchedAfterUtc:"2026-12-01",out:"test",
  });
  assert.equal(base.engine,null);
  assert(!base.primary.includes("-GpuEngineCounters"));
  const memoryOnly=makeCompositionObserverCommands({
    pid:123,executable:"test.exe",launchedAfterUtc:"2026-12-01",out:"test",
    gpuMemory:true,
  });
  assert.equal(memoryOnly.engine,null);
  assert(memoryOnly.primary.includes("-GpuMemoryCounters"),
    "Existing opt-in WDDM memory experiment must retain its reader");
  assert(!memoryOnly.primary.includes("-GpuEngineCounters"));
  assert.throws(()=>makeCompositionObserverCommands({
    pid:123,executable:"test.exe",launchedAfterUtc:"2026-12-01",out:"test",
    gpuEngine:true,gpuMemory:true,
  }),/must not mix/);
});
