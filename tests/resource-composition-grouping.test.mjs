import {test} from "node:test";
import assert from "node:assert/strict";
import {
  imageNameKey,groupingCompatibleSelection,
  createImageNameGroupingCache,projectImageNameComposition,
} from "../src/lib/resource-composition-grouping.ts";
import {createCompositionProjectionCache,projectComposition} from "../src/lib/resource-composition.ts";

const start=1796148000000;
const MiB=1024*1024;
const identity=(id,name,pid=500+id,creationTicks=null)=>({
  id,pid,name,creationTicks:creationTicks??String(134000000000000000n+BigInt(id)),
  startedAt:1700000000+id,parentPid:null,
});
const frame=(sequence,processes,extra={})=>({
  sequence,capturedAt:start+sequence*900,capturedMonoMs:sequence*900,
  sampleIntervalMs:900,totalCpu:55,usedMemory:4*1024**3,
  totalMemory:16*1024**3,cpuSource:"nt-kernel",
  systemCpuSource:"nt-processor-time",memoryKind:"private",
  processes,...extra,
});
const historyOf=(frames,identities)=>({
  frames,identities:Object.fromEntries(identities.map(v=>[v.id,v])),
  latestSequence:frames.at(-1)?.sequence??0,truncated:false,droppedHistory:0,
});
const readGroup=(history,metric="cpu",spanMs=60000,
  cache=createCompositionProjectionCache(),groupCache=createImageNameGroupingCache(),
  options={})=>projectImageNameComposition(history,metric,spanMs,
    options.endAt??null,options.limit??9,options.pinned??[],options.order??[],
    options.rank??"average",cache,groupCache);
const nameGroup=(projection,key)=>projection.contributors.find(v=>v.id===key);
const almost=(a,b)=>assert(Math.abs(a-b)<1e-9, String(a)+" != "+String(b));

test("reported image names group at each real sample, not via combined independent peaks",()=>{
  const ids=[identity(1,"Alpha.EXE"),identity(2,"alpha.exe"),identity(3,"beta.exe")];
  const h=historyOf([
    frame(1,[[1,12,100*MiB,1],[2,0,30*MiB,1],[3,10,20*MiB,1]]),
    frame(2,[[1,1,120*MiB,1],[2,14,35*MiB,1],[3,4,60*MiB,1]]),
  ],ids);
  const p=readGroup(h);
  const a=nameGroup(p,"name:alpha.exe");
  const b=nameGroup(p,"name:beta.exe");
  assert(a&&b);
  assert.equal(a.peak,15);
  assert.equal(a.current,15);
  assert.equal(a.memberCount,2);
  assert.deepEqual(a.memberIds,[1,2]);
  assert.equal(b.current,4);
  const index=p.contributors.findIndex(x=>x.id==="name:alpha.exe");
  assert.equal(p.points[0].values[index],12);
  assert.equal(p.points[1].values[index],15);
  almost(p.points[0].attributed,22);
  almost(p.points[1].attributed,19);
  assert.equal(p.points[0].total,55);
  assert.equal(p.points[1].total,55);
  assert.equal(p.points[0].mismatch,false);
  assert.equal(h.frames[0].processes.length,3,"native source must stay unchanged");
});

test("same reported name does not imply same executable file, application, ancestry or certified owner",()=>{
  const ids=[identity(1,"worker.exe",950,"134000000000000010"),
    identity(2,"worker.EXE",951,"134000000000000011")];
  const h=historyOf([frame(1,[[1,3,1*MiB,1],[2,8,2*MiB,1]])],ids);
  const p=readGroup(h);
  assert.equal(p.contributors.filter(x=>typeof x.id==="string" && x.id.startsWith("name:")).length,1);
  assert.equal(nameGroup(p,"name:worker.exe").memberCount,2);
  assert.deepEqual(nameGroup(p,"name:worker.exe").memberIds,[1,2]);
  assert.equal(nameGroup(p,"name:worker.exe").pid,undefined,
    "aggregate must never masquerade as one exact process identity");
});

test("unknown and unavailable names remain isolated by exact native process generation",()=>{
  const ids=[identity(1,"Unknown",200),identity(2,"unknown",201),
    identity(3,"",202),identity(4,"?",203),identity(5,"Useful.exe",204)];
  const h=historyOf([frame(1,ids.map(i=>[i.id,2,10*MiB,1]))],ids);
  const p=readGroup(h);
  for(const id of [1,2,3,4]){
    assert(nameGroup(p,"unidentified:"+id),
      "unknown source names never produce a false common-image attribution");
    assert.equal(nameGroup(p,"unidentified:"+id).memberCount,1);
  }
  assert(nameGroup(p,"name:useful.exe"));
  assert.equal(p.points[0].attributed,10);
});

test("PID reuse retains two exact process generations and never picks one as group owner",()=>{
  const ids=[identity(1,"App.exe",100,"134000000000000001"),
    identity(2,"App.exe",100,"134000000000000002")];
  const h=historyOf([
    frame(1,[[1,9,10*MiB,1]]),
    frame(2,[[2,3,20*MiB,1]]),
  ],ids);
  const p=readGroup(h);
  const group=nameGroup(p,"name:app.exe");
  assert(group);
  assert.equal(group.memberCount,1);
  assert.deepEqual(group.memberIds,[2],"member list belongs to latest measured frame only");
  assert.equal(group.current,3);
  assert.equal(group.peak,9);
  assert.deepEqual(p.points.map(x=>x.attributed),[9,3]);
});

test("a reported-name group that has exited has no fabricated live process reading",()=>{
  const ids=[identity(1,"short.exe"),identity(2,"long.exe")];
  const h=historyOf([
    frame(1,[[1,11,8*MiB,1],[2,2,9*MiB,1]]),
    frame(2,[[2,3,10*MiB,1]]),
  ],ids);
  const p=readGroup(h,"cpu",60000,undefined,undefined,{limit:3});
  const short=nameGroup(p,"name:short.exe");
  assert(short);
  assert.equal(short.current,null,"no process at latest measured time is not a measured zero");
  assert.equal(short.peak,11);
  assert.equal(short.memberCount,0);
  assert.deepEqual(short.memberIds,[]);
  assert.equal(nameGroup(p,"name:long.exe").current,3);
});

test("incompatible system CPU Utility provenance never becomes grouped CPU time",()=>{
  const ids=[identity(1,"a.exe"),identity(2,"a.exe")];
  const h=historyOf([
    frame(1,[[1,4,10*MiB,1],[2,6,20*MiB,1]],{
      systemCpuSource:"sysinfo",cpuSource:"nt-kernel",
    }),
  ],ids);
  assert.equal(readGroup(h).measuredCount,0);
  assert.equal(readGroup(h,"memory").measuredCount,1);
});

test("unknown CPU member is omitted, but grouped coverage and warning preserve the unmeasured gap",()=>{
  const ids=[identity(1,"agent.exe"),identity(2,"agent.exe"),identity(3,"helper.exe")];
  const h=historyOf([
    frame(1,[[1,12,30*MiB,1],[2,0,40*MiB,0],[3,7,50*MiB,1]]),
    frame(2,[[1,13,32*MiB,1],[2,9,43*MiB,1],[3,7,52*MiB,1]]),
  ],ids);
  const cpu=readGroup(h);
  const memory=readGroup(h,"memory");
  almost(cpu.points[0].attributed,19);
  almost(cpu.points[1].attributed,29);
  almost(cpu.points[0].coverage,2/3);
  assert.match(cpu.issue,/lack a measured baseline/);
  almost(memory.points[0].coverage,1);
  const g=nameGroup(memory,"name:agent.exe");
  almost(g.peak,75*MiB/1024**3);
  almost(g.current,75*MiB/1024**3);
});

test("grouped memory sum, known Other, and real system residual preserve attribution",()=>{
  const ids=[identity(1,"a.exe"),identity(2,"a.exe"),identity(3,"b.exe"),
    identity(4,"c.exe")];
  const h=historyOf([frame(1,[
    [1,2,10*MiB,1],[2,3,20*MiB,1],[3,4,30*MiB,1],[4,5,40*MiB,1],
  ],{usedMemory:200*MiB})],ids);
  const p=readGroup(h,"memory",60000,undefined,undefined,{limit:1});
  assert.equal(p.points.length,1);
  const total=p.points[0].values.reduce((a,b)=>a+b,0);
  almost(total,200/1024);
  almost(p.points[0].attributed,100/1024);
  const other=p.contributors.findIndex(v=>v.id==="other");
  const residual=p.contributors.findIndex(v=>v.id==="unattributed");
  assert(other>=0&&residual>=0);
  assert(p.points[0].values[other]>=30/1024);
  almost(p.points[0].values[residual],100/1024);
});

test("session cache reuses historical grouped frames and invalidates source-name corrections",()=>{
  const ids=[identity(1,"ALPHA.exe"),identity(2,"beta.exe")];
  const history=historyOf([frame(1,[[1,5,5*MiB,1],[2,9,10*MiB,1]]),
    frame(2,[[1,5,5*MiB,1],[2,10,11*MiB,1]])],ids);
  const source=createImageNameGroupingCache();
  const projection=createCompositionProjectionCache();
  const first=readGroup(history,"cpu",60000,projection,source);
  assert.equal(source.frameBuilds,2);
  const twice=readGroup(history,"cpu",60000,projection,source);
  assert.equal(source.frameBuilds,2);
  assert.deepEqual(first.points,twice.points);
  const more=historyOf([...history.frames,frame(3,[[1,5,5*MiB,1],[2,8,11*MiB,1]])],ids);
  readGroup(more,"cpu",60000,projection,source);
  assert.equal(source.frameBuilds,3);
  const renamed=historyOf(more.frames,[ids[0],{...ids[1],name:"new.exe"}]);
  const changed=readGroup(renamed,"cpu",60000,projection,source);
  assert(source.frameBuilds>=6,"retroactive source metadata corrections invalidate derived frames");
  assert(nameGroup(changed,"name:new.exe"));
  assert(!nameGroup(changed,"name:beta.exe"));
  assert.equal(source.namesById.get(2),"new.exe");
});

test("reported-name grouped comparison retains selected historical time and stable pinned identity",()=>{
  const ids=[identity(1,"worker.exe"),identity(2,"Worker.exe"),identity(3,"other.exe")];
  const source=createImageNameGroupingCache(),cache=createCompositionProjectionCache();
  const h=historyOf([
    frame(1,[[1,2,10*MiB,1],[2,4,10*MiB,1],[3,9,30*MiB,1]]),
    frame(2,[[1,2,10*MiB,1],[2,8,20*MiB,1],[3,1,30*MiB,1]]),
    frame(3,[[2,12,35*MiB,1],[3,9,30*MiB,1]]),
  ],ids);
  const p=readGroup(h,"cpu",60000,cache,source,{
    limit:1,pinned:["name:worker.exe"],order:["name:other.exe"],rank:"peak",
  });
  assert.equal(p.contributors[0].id,"name:worker.exe");
  assert.deepEqual(nameGroup(p,"name:worker.exe").memberIds,[2]);
  assert.equal(nameGroup(p,"name:worker.exe").current,12);
  const historic=readGroup(h,"cpu",1000,cache,source,{
    endAt:start+1800,limit:1,pinned:["name:worker.exe"],
  });
  assert.equal(historic.points.at(-1).sequence,2);
  assert.deepEqual(nameGroup(historic,"name:worker.exe").memberIds,[1,2]);
});

test("grouping source never changes real process mode or native process identity",()=>{
  const ids=[identity(1,"A.exe"),identity(2,"a.exe")];
  const h=historyOf([frame(1,[[1,4,10*MiB,1],[2,5,20*MiB,1]])],ids);
  const process=projectComposition(h,"cpu",60000);
  readGroup(h,"cpu");
  const again=projectComposition(h,"cpu",60000);
  assert.deepEqual(process,again);
  assert.equal(imageNameKey(ids[0]),imageNameKey(ids[1]));
});

test("switching group mode preserves only compatible selection, never invents an owner PID",()=>{
  const ids=[identity(1,"app.exe"),identity(2,"App.exe")];
  const h=historyOf([frame(1,[[1,5,1*MiB,1],[2,4,1*MiB,1]])],ids);
  assert.equal(groupingCompatibleSelection(1,"name",h),"name:app.exe");
  assert.equal(groupingCompatibleSelection(2,"name",h),"name:app.exe");
  assert.equal(groupingCompatibleSelection("name:app.exe","process",h),null,
    "one reported name may cover multiple exact process generations");
  assert.equal(groupingCompatibleSelection(999,"name",h),null);
  assert.equal(groupingCompatibleSelection(null,"process",h),null);
});
