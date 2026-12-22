import {test} from "node:test";
import assert from "node:assert/strict";
import {
  parseExactProcessBirth,
  rosterTreeKey,
  createRosterTreeCache,
  projectRosterTreeComposition,
  rosterTreeForProcessAt,
} from "../src/lib/resource-composition-tree.ts";
import {createCompositionProjectionCache,projectComposition} from "../src/lib/resource-composition.ts";

const MiB=1024*1024;
const when=1796148000000;
const birth=(n)=>String(134000000000000000n+BigInt(n)*10000n);
const identity=(id,pid,ppid=null,born=1000+id,name="task-"+id+".exe")=>({
  id,pid,parentPid:ppid,
  creationTicks:typeof born==="string"||born===null?born:birth(born),
  startedAt:1700000000+id,name,
});
const frame=(sequence,processes,extra={})=>({
  sequence,capturedAt:when+sequence*900,capturedMonoMs:sequence*900,
  sampleIntervalMs:900,totalCpu:80,
  usedMemory:512*MiB,totalMemory:16*1024**3,
  cpuSource:"nt-kernel",systemCpuSource:"nt-processor-time",
  memoryKind:"private",processes,...extra,
});
const H=(frames,identities)=>({
  frames,identities:Object.fromEntries(identities.map(v=>[v.id,v])),
  latestSequence:frames.at(-1)?.sequence??0,
  truncated:false,droppedHistory:0,
});
const run=(history,metric="cpu",options={})=>projectRosterTreeComposition(
  history,metric,options.span??60000,options.endAt??null,options.limit??9,
  options.pinned??[],options.order??[],options.rank??"average",
  options.projectionCache??createCompositionProjectionCache(),
  options.treeCache??createRosterTreeCache(),
);
const findGroup=(projection,key)=>projection.contributors.find(v=>v.id===key);
const eq=(a,b)=>assert(Math.abs(a-b)<1e-8,String(a)+" != "+String(b));
const ids=[
  identity(1,500,null,1000,"Root.exe"),
  identity(2,501,500,1100,"Child.exe"),
  identity(3,502,501,1200,"Grandchild.exe"),
  identity(4,503,null,1150,"Other.exe"),
];

test("exact FILETIME is lossless and strict; rejects zero, decimals, overflow and noncanonical strings",()=>{
  assert.equal(parseExactProcessBirth(birth(1000)),BigInt(birth(1000)));
  assert.equal(parseExactProcessBirth("18446744073709551615"),(1n<<64n)-1n);
  for(const bad of [null,"","0","01","12.3","18446744073709551616",
    "-1","1e17","not-a-time"," 123 ","+123","9999999999999999999999"]){
    assert.equal(parseExactProcessBirth(bad),null,String(bad));
  }
  assert.equal(rosterTreeKey(123),"tree:123");
});

test("a nested in-roster parent chain becomes one additive root at each original observation",()=>{
  const history=H([
    frame(1,[[1,5,50*MiB,1],[2,9,20*MiB,1],[3,7,10*MiB,1],[4,10,40*MiB,1]]),
    frame(2,[[1,12,55*MiB,1],[2,1,30*MiB,1],[3,3,20*MiB,1],[4,1,43*MiB,1]]),
  ],ids);
  const cache=createRosterTreeCache();
  const cpu=run(history,"cpu",{treeCache:cache});
  const memory=run(history,"memory",{treeCache:cache});
  assert(findGroup(cpu,"tree:1"));
  assert(findGroup(cpu,"tree:4"));
  assert.equal(findGroup(cpu,"tree:1").peak,21,"sum same-sample rates, not 12+9+7 independent peaks");
  assert.equal(findGroup(cpu,"tree:1").current,16);
  assert.deepEqual(findGroup(cpu,"tree:1").memberIds,[1,2,3]);
  assert.equal(findGroup(cpu,"tree:1").memberCount,3);
  assert.equal(findGroup(cpu,"tree:1").pid,undefined);
  assert.equal(findGroup(cpu,"tree:1").name,"Root.exe · PID 500");
  eq(cpu.points[0].attributed,31);
  eq(cpu.points[1].attributed,17);
  eq(cpu.points[0].total,80);
  const rootIndex=cpu.contributors.findIndex(c=>c.id==="tree:1");
  eq(cpu.points[0].values[rootIndex],21);
  eq(cpu.points[1].values[rootIndex],16);
  eq(memory.points[0].attributed,120/1024);
  eq(memory.points[1].attributed,148/1024);
  eq(findGroup(memory,"tree:1").peak,105/1024);
  const info=cache.frames.get(history.frames[0]);
  assert.equal(info.verifiedLinks,2);
  assert.equal(info.rejectedLinks,0);
  assert.deepEqual(cpu.parentRosterEvidence,{
    verifiedLinks:2,separatedReferences:0,observedProcesses:4,sequence:2,
  });
  assert.equal(history.frames[0].processes.length,4,"native source remains unchanged");
});

test("a missing parent is never resurrected from prior history; children become separate in-roster roots",()=>{
  const history=H([
    frame(1,[[1,11,10*MiB,1],[2,4,20*MiB,1],[3,3,30*MiB,1]]),
    frame(2,[[2,5,23*MiB,1],[3,6,36*MiB,1]]),
  ],ids.slice(0,3));
  const p=run(history);
  assert(findGroup(p,"tree:1"));
  assert(findGroup(p,"tree:2"));
  assert.equal(findGroup(p,"tree:1").current,null);
  assert.equal(findGroup(p,"tree:1").peak,18);
  assert.equal(findGroup(p,"tree:1").memberCount,0);
  assert.deepEqual(findGroup(p,"tree:2").memberIds,[2,3]);
  assert.equal(findGroup(p,"tree:2").current,11);
  assert.deepEqual(p.parentRosterEvidence,{
    verifiedLinks:1,separatedReferences:1,observedProcesses:2,sequence:2,
  });
  eq(p.points[0].attributed,18);
  eq(p.points[1].attributed,11);
  assert.equal(rosterTreeForProcessAt(history,3,1),"tree:1");
  assert.equal(rosterTreeForProcessAt(history,3,2),"tree:2");
  assert.equal(rosterTreeForProcessAt(history,1,2),null);
  assert.equal(rosterTreeForProcessAt(history,3,99),null);
});

test("recycled parent PID cannot capture an existing child after its original parent exited",()=>{
  const original=identity(1,500,null,1000,"Original.exe");
  const child=identity(2,501,500,1100,"Child.exe");
  const recycled=identity(3,500,null,1300,"Unrelated.exe");
  const history=H([
    frame(1,[[1,6,10*MiB,1],[2,4,10*MiB,1]]),
    frame(2,[[2,5,10*MiB,1],[3,11,15*MiB,1]]),
  ],[original,child,recycled]);
  const cache=createRosterTreeCache();
  const p=run(history,"cpu",{treeCache:cache});
  assert.deepEqual(findGroup(p,"tree:2").memberIds,[2]);
  assert.deepEqual(findGroup(p,"tree:3").memberIds,[3]);
  assert.equal(cache.frames.get(history.frames[1]).verifiedLinks,0);
  assert.equal(cache.frames.get(history.frames[1]).rejectedLinks,1);
  eq(p.points[1].attributed,16);
});

test("parent candidate with missing, invalid or equal creation FILETIME is never accepted",()=>{
  const cases=[
    [null,birth(1100)],
    ["0",birth(1100)],
    ["18446744073709551616",birth(1100)],
    [birth(1100),birth(1100)],
    [birth(1200),birth(1100)],
    [birth(1000),null],
  ];
  for(const [parentBirth,childBirth] of cases){
    const history=H([frame(1,[[1,5,10*MiB,1],[2,7,20*MiB,1]])],[
      identity(1,500,null,parentBirth,"parent"),
      identity(2,501,500,childBirth,"child"),
    ]);
    const cache=createRosterTreeCache();
    const p=run(history,"cpu",{treeCache:cache});
    assert(findGroup(p,"tree:1"),"parent remains its own group");
    assert(findGroup(p,"tree:2"),"child remains its own group");
    assert.equal(cache.frames.get(history.frames[0]).verifiedLinks,0);
    eq(p.points[0].attributed,12);
  }
});

test("duplicated native PID in a corrupt frame disables ambiguous parent selection",()=>{
  const history=H([frame(1,[
    [1,2,10*MiB,1],[2,3,20*MiB,1],[3,7,30*MiB,1],
  ])],[
    identity(1,500,null,1000),identity(2,500,null,1050),
    identity(3,501,500,1100),
  ]);
  const cache=createRosterTreeCache(),p=run(history,"cpu",{treeCache:cache});
  assert.deepEqual(findGroup(p,"tree:3").memberIds,[3]);
  assert.equal(cache.frames.get(history.frames[0]).verifiedLinks,0);
  assert.equal(cache.frames.get(history.frames[0]).rejectedLinks,1);
  eq(p.points[0].attributed,12);
});

test("creation tokens later than frame observation cannot establish a parent link",()=>{
  const future="184000000000000000";
  const history=H([frame(1,[[1,1,1*MiB,1],[2,5,5*MiB,1]])],[
    identity(1,500,null,future),identity(2,501,500,future),
  ]);
  const cache=createRosterTreeCache();
  const p=run(history,"cpu",{treeCache:cache});
  assert(findGroup(p,"tree:2"));
  assert.equal(cache.frames.get(history.frames[0]).verifiedLinks,0);
});

test("one unready child preserves global CPU coverage and correct measured-memory sum",()=>{
  const history=H([frame(1,[
    [1,8,10*MiB,1],[2,0,20*MiB,0],[3,3,15*MiB,1],
  ])],ids.slice(0,3));
  const cpu=run(history),mem=run(history,"memory");
  assert.equal(findGroup(cpu,"tree:1").current,11);
  eq(cpu.points[0].coverage,2/3);
  assert.match(cpu.issue,/lack a measured CPU baseline/);
  eq(mem.points[0].coverage,1);
  eq(mem.points[0].attributed,45/1024);
  eq(findGroup(mem,"tree:1").current,45/1024);
});

test("provenance mismatch disables tree CPU while preserving compatible private memory",()=>{
  const history=H([frame(1,[[1,4,10*MiB,1],[2,7,20*MiB,1]],{
    systemCpuSource:"sysinfo",
  })],ids.slice(0,2));
  assert.equal(run(history,"cpu").measuredCount,0);
  assert.equal(run(history,"memory").measuredCount,1);
});

test("exactly one selected root ID is safe across PID recycle, same name and group reorder",()=>{
  const history=H([
    frame(1,[[1,5,10*MiB,1],[2,9,30*MiB,1],[4,4,20*MiB,1]]),
    frame(2,[[1,5,10*MiB,1],[2,3,20*MiB,1],[4,8,21*MiB,1]]),
  ],ids);
  const p=run(history,"cpu",{limit:1,pinned:["tree:1"],order:["tree:4"],rank:"peak"});
  assert.equal(p.contributors[0].id,"tree:1");
  assert.equal(rosterTreeForProcessAt(history,2,2),"tree:1");
  assert.equal(rosterTreeForProcessAt(history,4,2),"tree:4");
  const historic=run(history,"cpu",{endAt:when+900,span:1000});
  assert.equal(historic.points.at(-1).sequence,1);
});

test("retained cache and projection reuse identical frame objects, then invalidate metadata corrections",()=>{
  const history=H([
    frame(1,[[1,5,10*MiB,1],[2,9,20*MiB,1]]),
    frame(2,[[1,8,12*MiB,1],[2,2,22*MiB,1]]),
  ],ids.slice(0,2));
  const treeCache=createRosterTreeCache(),projCache=createCompositionProjectionCache();
  const a=run(history,"cpu",{treeCache,projectionCache:projCache});
  assert.equal(treeCache.frameBuilds,2);
  const b=run(history,"cpu",{treeCache,projectionCache:projCache});
  assert.equal(treeCache.frameBuilds,2);
  assert.deepEqual(a.points,b.points);
  const continued=H([...history.frames,frame(3,[[1,7,11*MiB,1],[2,6,24*MiB,1]])],ids.slice(0,2));
  run(continued,"cpu",{treeCache,projectionCache:projCache});
  assert.equal(treeCache.frameBuilds,3);
  assert(projCache.incrementalUpdates>=2);
  const changed=H(continued.frames,[ids[0],{...ids[1],parentPid:null}]);
  const c=run(changed,"cpu",{treeCache,projectionCache:projCache});
  assert(treeCache.frameBuilds>=6);
  assert(findGroup(c,"tree:2"),
    "metadata correction requires re-evaluating every affected parent link");
  assert.equal(treeCache.frames.get(changed.frames[0]).verifiedLinks,0);
});

test("unchanged full rosters reuse source-qualified parent topology without changing measured totals",()=>{
  const cache=createRosterTreeCache(),projection=createCompositionProjectionCache();
  const history=H([
    frame(1,[[1,1,10*MiB,1],[2,2,20*MiB,1],[3,3,30*MiB,1]]),
    frame(2,[[1,5,11*MiB,1],[2,7,22*MiB,1],[3,8,33*MiB,1]]),
    frame(3,[[1,2,13*MiB,1],[2,4,26*MiB,1],[3,7,36*MiB,1]]),
  ],ids.slice(0,3));
  const cached=run(history,"cpu",{treeCache:cache,projectionCache:projection});
  const cold=run(history,"cpu");
  assert.deepEqual(cached.points,cold.points);
  assert.equal(cache.topologyReuses,2,"same exact identities, order and birth ordering are reusable");
  const info1=cache.frames.get(history.frames[0]);
  const info3=cache.frames.get(history.frames[2]);
  assert.strictEqual(info1.membersByRoot,info3.membersByRoot,
    "one exact root membership map can be reused without copying retained history");
  assert.equal(info3.verifiedLinks,2);
  eq(cached.points[0].attributed,6);
  eq(cached.points[1].attributed,20);
  eq(cached.points[2].attributed,13);
});

test("same roster length with reordered IDs or changed members invalidates topology reuse",()=>{
  const members=[identity(1,500,null,1000),identity(2,501,500,1100),
    identity(3,502,500,1200),identity(4,600,null,1000)];
  const f1=frame(1,[[1,1,10*MiB,1],[2,2,20*MiB,1],[3,3,30*MiB,1]]);
  const f2=frame(2,[[3,4,32*MiB,1],[1,5,11*MiB,1],[2,6,21*MiB,1]]);
  const f3=frame(3,[[4,7,15*MiB,1],[1,5,12*MiB,1],[2,6,23*MiB,1]]);
  const history=H([f1,f2,f3],members);
  const cache=createRosterTreeCache();
  const p=run(history,"cpu",{treeCache:cache});
  assert.equal(cache.topologyReuses,0);
  assert.equal(cache.frames.get(f1).verifiedLinks,2);
  assert.equal(cache.frames.get(f2).verifiedLinks,2);
  assert.equal(cache.frames.get(f3).verifiedLinks,1);
  assert.deepEqual(findGroup(p,"tree:4").memberIds,[4]);
  assert.deepEqual(findGroup(p,"tree:1").memberIds,[1,2]);
  eq(p.points[2].attributed,18);
});

test("a wall-clock regression cannot reuse newer birth-validated tree ownership",()=>{
  const parent=identity(1,500,null,1000);
  const child=identity(2,501,500,1100);
  const recent=frame(1,[[1,4,10*MiB,1],[2,6,11*MiB,1]]);
  const older=frame(2,[[1,3,10*MiB,1],[2,7,11*MiB,1]],
    {capturedAt:0}); // birth is in the future relative to this malformed clock.
  const cache=createRosterTreeCache();
  run(H([recent,older],[parent,child]),"cpu",{treeCache:cache});
  assert.equal(cache.topologyReuses,0);
  assert.equal(cache.frames.get(recent).verifiedLinks,1);
  assert.equal(cache.frames.get(older).verifiedLinks,0);
});

test("same in-roster PIDs cannot be linked before their birth-time evidence becomes valid",()=>{
  const parent=identity(1,500,null,134000000000000000n.toString());
  const future=BigInt(134406216000000000n)+BigInt(3)*10000n;
  const child=identity(2,501,500,future.toString());
  const first=frame(1,[[1,4,5*MiB,1],[2,7,6*MiB,1]],
    {capturedAt:when});
  const second=frame(2,[[1,3,6*MiB,1],[2,8,7*MiB,1]],
    {capturedAt:when+5000});
  const cache=createRosterTreeCache();
  run(H([first,second],[parent,child]),"memory",{treeCache:cache});
  assert.equal(cache.frames.get(first).verifiedLinks,0);
  assert.equal(cache.frames.get(second).verifiedLinks,1);
  assert.equal(cache.topologyReuses,0,
    "a later frame must not inherit earlier invalid future-birth classification");
});

test("20,000-deep valid parent chain resolves without recursion or stack overflow",()=>{
  const count=20_000;
  const people=Array.from({length:count},(_,i)=>
    identity(i+1,i+1000,i?i+999:null,i+1000,"worker.exe"));
  const data=people.map(p=>[p.id,0.0001,1*MiB,1]);
  const f=frame(1,data,{totalCpu:80,usedMemory:30*1024**3});
  const history=H([f],people);
  const cache=createRosterTreeCache();
  const p=run(history,"cpu",{treeCache:cache});
  assert.equal(cache.frames.get(f).verifiedLinks,count-1);
  assert.equal(findGroup(p,"tree:1").memberCount,count);
  eq(findGroup(p,"tree:1").current,2);
  assert.equal(rosterTreeForProcessAt(history,count,1,cache),"tree:1");
});

test("source snapshot is unchanged and process-mode grouping remains unaffected",()=>{
  const history=H([frame(1,[[1,2,10*MiB,1],[2,3,20*MiB,1]])],ids.slice(0,2));
  const cold=projectComposition(history,"cpu",60000);
  run(history,"cpu");
  const after=projectComposition(history,"cpu",60000);
  assert.deepEqual(cold,after);
  assert.deepEqual(history.frames[0].processes,[[1,2,10*MiB,1],[2,3,20*MiB,1]]);
});

test("missing per-process native dictionary metadata fails closed instead of hiding measured usage",()=>{
  const incomplete=H([frame(1,[
    [1,3,10*MiB,1],[2,5,20*MiB,1],
  ])],[ids[0]]);
  const p=run(incomplete,"cpu");
  assert.equal(p.measuredCount,0);
  assert.equal(p.points.length,0);
  assert.equal(p.contributors.length,0);
  assert.match(p.issue,/identity metadata is incomplete/);
  // A separate native protocol validator rejects this malformed response.
  // The projection's defensive fallback must not manufacture its own split.
  assert.equal(incomplete.frames[0].processes.length,2);
});
