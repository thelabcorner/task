import {test} from "node:test";
import assert from "node:assert/strict";
import {
  EMPTY_ATTRIBUTION, mergeAttributionHistory, projectComposition,
  createCompositionProjectionCache,
} from "../src/lib/resource-composition.ts";

const t0=1796148000000;
const MiB=1024**2;
const identity=id=>({
  id,pid:1000+id,startedAt:1700000000+id,
  creationTicks:String(134000000000000000n+BigInt(id)),
  name:"worker-"+id+".exe",parentPid:null,
});
const frame=(sequence,ids,overrides={})=>({
  sequence,capturedAt:t0+sequence*900,capturedMonoMs:sequence*900,
  sampleIntervalMs:sequence%5===0?1200:900,totalCpu:75,
  usedMemory:25*1024**3,totalMemory:32*1024**3,
  cpuSource:"nt-kernel",systemCpuSource:"nt-processor-time",
  memoryKind:"private",
  processes:ids.filter(id=>(id+sequence)%19!==0).map(id=>[
    id,((id*23+sequence*7)%61)/9,((id*17+sequence*5)%90+id)*MiB,
    (id+sequence)%17===0?0:1,
  ]),
  ...overrides,
});
const push=(history,frame,ids,capacity=360)=>mergeAttributionHistory(history,{
  frames:[frame],identities:ids.map(identity),truncated:false,droppedHistory:0,
},capacity);
const validateApprox=(a,b,where)=>{
  if(a===null||b===null){assert.equal(a,b,where);return;}
  assert(Number.isFinite(a)&&Number.isFinite(b),where);
  assert(Math.abs(a-b)<=Math.max(1e-8,1e-10*Math.abs(b)),
    where+" "+a+" != "+b);
};
function sameProjection(cached,cold,where){
  assert.equal(cached.metric,cold.metric,where+".metric");
  assert.deepEqual(cached.range,cold.range,where+".range");
  assert.equal(cached.issue,cold.issue,where+".issue");
  assert.equal(cached.measuredCount,cold.measuredCount,where+".measuredCount");
  assert.equal(cached.droppedHistory,cold.droppedHistory,where+".dropped");
  assert.equal(cached.latest,cold.latest,where+".latest");
  validateApprox(cached.totalScale,cold.totalScale,where+".totalScale");
  assert.deepEqual(cached.contributors.map(v=>v.id),cold.contributors.map(v=>v.id),where+".ordering");
  for(let i=0;i<cached.contributors.length;i++){
    const a=cached.contributors[i],b=cold.contributors[i];
    assert.equal(a.name,b.name,where+".name");
    assert.equal(a.captured,b.captured,where+".count");
    assert.equal(a.colorIndex,b.colorIndex,where+".color");
    for(const prop of ["current","average","peak","change"])
      validateApprox(a[prop],b[prop],where+"."+i+"."+prop);
  }
  assert.equal(cached.points.length,cold.points.length,where+".length");
  for(let i=0;i<cached.points.length;i++){
    const a=cached.points[i],b=cold.points[i];
    assert.equal(a.time,b.time,where+".time");
    assert.equal(a.sequence,b.sequence,where+".seq");
    assert.equal(a.coverage,b.coverage,where+".coverage");
    assert.equal(a.mismatch,b.mismatch,where+".mismatch");
    assert.equal(a.values.length,b.values.length,where+".layers");
    for(let l=0;l<a.values.length;l++)
      validateApprox(a.values[l],b.values[l],where+".point"+i+".layer"+l);
    validateApprox(a.total,b.total,where+".total");
    validateApprox(a.attributed,b.attributed,where+".attributed");
  }
}
const withCache=(history,metric,span,cache,options={})=>{
  const {endAt=null,limit=9,pinned=[],order=[],rank="average"}=options;
  const cached=projectComposition(history,metric,span,endAt,limit,pinned,order,rank,cache);
  const cold=projectComposition(history,metric,span,endAt,limit,pinned,order,rank);
  sameProjection(cached,cold,metric+":"+history.latestSequence+":"+rank);
  assert(cache.frames.length<=history.frames.length);
  assert(cache.frameTotals.size<=history.frames.length);
  assert(cache.pointCache.size<=history.frames.length);
  assert(cache.aggregates.size<=Object.keys(history.identities).length);
  return cached;
};

test("incremental rolling CPU and memory match cold full-roster projections through 220 process-churn updates",()=>{
  let history=EMPTY_ATTRIBUTION;
  const all=Array.from({length:45},(_,i)=>i+1);
  const cpu=createCompositionProjectionCache();
  const memory=createCompositionProjectionCache();
  let lastCpu=[],lastMemory=[];
  for(let step=1;step<=220;step++){
    const active=all.filter(id=>(id+Math.floor(step/9))%11!==0);
    history=push(history,frame(step,active),active,100);
    const orderCpu=lastCpu;
    const orderMemory=lastMemory;
    const c=withCache(history,"cpu",60_000,cpu,{
      limit:7,order:orderCpu,rank:step%3===0?"peak":step%3===1?"average":"cumulative",
      pinned:step>80&&step<140?[37]:[],
    });
    const m=withCache(history,"memory",60_000,memory,{
      limit:7,order:orderMemory,rank:step%2?"growth":"current",
      pinned:step>80&&step<140?[37]:[],
    });
    lastCpu=c.contributors.filter(x=>typeof x.id==="number").map(x=>x.id);
    lastMemory=m.contributors.filter(x=>typeof x.id==="number").map(x=>x.id);
  }
  assert(cpu.incrementalUpdates>160,"CPU should update incrementally across normal live captures");
  assert(memory.incrementalUpdates>160,"memory should update incrementally across normal live captures");
  assert(cpu.fullRebuilds<10,"incremental cache must not keep rescanning entire history");
});

test("history-window expiration recalculates a disappearing largest peak",()=>{
  let history=EMPTY_ATTRIBUTION;
  const cache=createCompositionProjectionCache();
  const ids=[1,2,3];
  for(let seq=1;seq<=6;seq++){
    const f=frame(seq,ids,{processes:ids.map(id=>[id,
      id===1?(seq===1?80:2):10+id,
      (id===2?(seq===1?800:20):id*10)*MiB,1,
    ])});
    history=push(history,f,ids,5);
    withCache(history,"cpu",30_000,cache,{rank:"peak",limit:2});
  }
  const latest=withCache(history,"cpu",30_000,cache,{rank:"peak",limit:2});
  assert.equal(latest.contributors[0].id,3,
    "expired 80% CPU peak cannot remain ranked as a live-window peak");
  assert(cache.incrementalUpdates>=5);
});

test("zoom changes, backfills, rank/pin changes and metadata replacement invalidate only necessary derived data",()=>{
  let history=EMPTY_ATTRIBUTION;
  const ids=[1,2,3,4,5];
  for(let seq=1;seq<=90;seq++)history=push(history,frame(seq,ids),ids,110);
  const cache=createCompositionProjectionCache();
  const initial=withCache(history,"memory",60_000,cache,{rank:"average"});
  const rebuilds=cache.fullRebuilds;
  withCache(history,"memory",90_000,cache,{rank:"peak",pinned:[5]});
  assert(cache.fullRebuilds>rebuilds,"changing visible range to older source frames rebuilds");
  const afterRange=cache.fullRebuilds;
  const ranked=withCache(history,"memory",90_000,cache,{rank:"current",pinned:[5],order:[5,4,3]});
  assert.equal(cache.fullRebuilds,afterRange,
    "ranking and layer selection changes reuse unchanged measured statistics");
  assert(ranked.contributors.some(v=>v.id===5));
  withCache(history,"memory",30_000,cache,{rank:"growth"});
  const earlier=t0+45*900;
  withCache(history,"memory",30_000,cache,{endAt:earlier,rank:"average"});
  const previous=cache.fullRebuilds;
  const replace=frame(44,ids,{processes:ids.map(id=>[id,4,1000*MiB,1])});
  history=mergeAttributionHistory(history,{
    frames:[replace],identities:ids.map(identity),truncated:false,droppedHistory:0,
  },110);
  withCache(history,"memory",30_000,cache,{endAt:earlier,rank:"average"});
  assert(cache.fullRebuilds>previous,
    "retroactive correction of the exact same native sequence is a full rebuild");
  const withNewMeta=mergeAttributionHistory(history,{
    frames:[],identities:[{...identity(1),name:"renamed.exe"}],
    truncated:false,droppedHistory:0,
  },110);
  const n=cache.fullRebuilds;
  withCache(withNewMeta,"memory",30_000,cache,{endAt:earlier});
  assert(cache.fullRebuilds>n,
    "changing an identity without changing sample timestamps must invalidate display metadata");
});

test("missing CPU readiness never becomes a measured zero under a rolling cache",()=>{
  const cache=createCompositionProjectionCache();
  let history=EMPTY_ATTRIBUTION;
  const ids=[1];
  history=push(history,frame(1,ids,{processes:[[1,0,50*MiB,0]],totalCpu:20}),ids);
  withCache(history,"cpu",60_000,cache);
  history=push(history,frame(2,ids,{processes:[[1,20,50*MiB,1]],totalCpu:20}),ids);
  const p=withCache(history,"cpu",60_000,cache);
  assert.equal(p.contributors[0].average,20);
  assert(p.points[0].coverage<1);
  assert.match(p.issue,/lack a measured baseline/);
});

test("source changes and zero compatible frames do not reuse stale cached CPU shares",()=>{
  const cache=createCompositionProjectionCache();
  let history=EMPTY_ATTRIBUTION;
  const ids=[1,2];
  history=push(history,frame(1,ids),ids);
  withCache(history,"cpu",60_000,cache);
  const older=cache.fullRebuilds;
  history=push(history,frame(2,ids,{cpuSource:"sysinfo"}),ids);
  withCache(history,"cpu",60_000,cache);
  history=push(history,frame(3,ids,{cpuSource:"sysinfo"}),ids);
  withCache(history,"cpu",60_000,cache);
  assert(cache.incrementalUpdates>=1);
  const onlyFallback=withCache(history,"cpu",1000,cache);
  assert.equal(onlyFallback.measuredCount,0);
  assert(cache.fullRebuilds>older);
});

test("2,000-process five-minute cache survives 270 live updates, periodic rebasing and close ranking ties",()=>{
  const ids=Array.from({length:2000},(_,i)=>i+1);
  const templates=Array.from({length:360},(_,i)=>frame(i+1,ids));
  let history={
    frames:templates,identities:Object.fromEntries(ids.map(id=>[id,identity(id)])),
    latestSequence:360,droppedHistory:0,truncated:false,
  };
  const cache=createCompositionProjectionCache();
  let last=withCache(history,"cpu",360*900,cache,{limit:9,rank:"average"});
  const checkpoints=new Set([1,2,31,62,128,192,254,255,256,257,258,269,270]);
  for(let step=1;step<=270;step++){
    const source=templates[step%360],seq=360+step;
    const next={...source,sequence:seq,
      capturedAt:t0+seq*900,capturedMonoMs:seq*900};
    history={...history,frames:[...history.frames.slice(1),next],latestSequence:seq};
    const order=last.contributors.filter(c=>typeof c.id==="number").map(c=>c.id);
    last=checkpoints.has(step)
      ?withCache(history,"cpu",360*900,cache,{limit:9,rank:"average",order})
      :projectComposition(history,"cpu",360*900,null,9,[],order,"average",cache);
    assert.equal(cache.frames.length,360);
    assert(cache.pointCache.size<=360);
    assert(cache.frameTotals.size<=360);
    assert(cache.aggregates.size<=2000);
  }
  assert(cache.incrementalUpdates>=260,"normal live sampling should not need a full scan");
  assert.equal(cache.fullRebuilds,2,
    "the periodic numerical-drift rebase should occur once after 256 incremental updates");
});
