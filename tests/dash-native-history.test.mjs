import assert from "node:assert/strict";
import { test } from "node:test";
import { emptyDashNative, reconcileDashNative, nativeDashGpu, DASH_NATIVE_CAPACITY } from "../src/lib/dash-native-history.ts";
import { dashSparkSeries, seriesGapAt, windowOf, DASH_RETENTION_MS } from "../src/lib/dash-model.ts";
import { performanceSparklinePoints } from "../src/lib/performance-sparkline-geometry.ts";

const epoch=1_800_000_000_000;
const batch=(patch={},session="run-a")=>({recordingSession:session,system:[],disk:[],network:[],wddm:[],nvml:[],ohm:[],...patch});
const source=(kind,n,ms,fields,interval=1500)=>({sequence:n,capturedAt:epoch+ms,capturedMonoMs:ms+1,expectedIntervalMs:interval,data:{kind,...fields}});
const system=(n,ms,patch={})=>({sequence:n,capturedAt:epoch+ms,capturedMonoMs:ms+1,cpu:n%100,
  usedMemory:1024+n,totalMemory:8192,committedBytes:2048+n,commitLimitBytes:16384,
  readBytesPerSec:0,writtenBytesPerSec:0,logicalCpuUsage:[n%100,(n+15)%100],...patch});
const temp=(slot,value,source="Package")=>({slot,value,label:slot==="cpu"?"CPU":slot==="gpu"?"GPU":slot,source});
const values=s=>s.values;
const gpu=(name,value)=>({name,value});
const vendor=(name,value,index=0)=>({name,value,index,uuid:"uuid-"+index});

test("minimize and restore replay every missed source observation without new sampling",()=>{
  const initial=reconcileDashNative(emptyDashNative(),batch({
    system:[system(1,900)],
    disk:[source("disk",1,2000,{active:0,throughput:0},2000)],
    network:[source("network",1,1500,{value:4})],
    wddm:[source("wddm",1,1500,{adapters:[gpu("RTX",7)]})],
    nvml:[source("nvml",1,1550,{adapters:[vendor("RTX",44)],temperature:temp("gpu",45,"NVML")})],
    ohm:[source("ohm",1,3000,{readings:[temp("cpu",60)]},3000)],
  }));
  // No renderer observations during this interval. Native history returns
  // independent complete source batches on resume, in one response.
  const missed=batch({
    system:[system(2,1800),system(3,2700),system(4,3600)],
    disk:[source("disk",2,4000,{active:35,throughput:220},2000),source("disk",3,6000,{active:4,throughput:90},2000)],
    network:[source("network",2,3000,{value:50}),source("network",3,4500,{value:20})],
    wddm:[source("wddm",2,3000,{adapters:[gpu("RTX",8)]}),source("wddm",3,4500,{adapters:[gpu("RTX",12)]})],
    nvml:[source("nvml",2,3050,{adapters:[vendor("RTX",70)],temperature:temp("gpu",46,"NVML")}),
      source("nvml",3,4550,{adapters:[vendor("RTX",90)],temperature:temp("gpu",47,"NVML")})],
    ohm:[source("ohm",2,6000,{readings:[temp("cpu",64)]},3000),source("ohm",3,9000,{readings:[temp("cpu",62)]},3000)]
  });
  const restored=reconcileDashNative(initial,missed);
  const p=restored.projection;
  assert.deepEqual(values(p.cpu),[1,2,3,4]);
  assert.deepEqual(values(p.memory),[1025,1026,1027,1028]);
  assert.deepEqual(p.logical.frames,[[1,16],[2,17],[3,18],[4,19]]);
  assert.deepEqual(values(p.disk),[0,35,4]);
  assert.deepEqual(values(p.diskThroughput),[0,220,90]);
  assert.deepEqual(values(p.network),[4,50,20]);
  assert.deepEqual(values(p.gpu),[7,8,12],"matched vendor reads must not duplicate WDDM values");
  assert.deepEqual(values(p.temps.cpu),[60,64,62]);
  assert.deepEqual(values(p.temps.gpu),[45,46,47]);
  assert.deepEqual(restored.cursor,{recordingSession:"run-a",system:4,disk:3,network:3,wddm:3,nvml:3,ohm:3});
  assert.equal(reconcileDashNative(restored,missed),restored,"duplicate reply cannot change series identities");
});

test("first visit and long hidden interval preserve the entire 15-minute native window",()=>{
  const frames=Array.from({length:1400},(_,i)=>system(i+1,(i+1)*900));
  const state=reconcileDashNative(emptyDashNative(),batch({system:frames}));
  const p=state.projection;
  assert(p.cpu.at.length>=1000 && p.cpu.at.length<=DASH_NATIVE_CAPACITY);
  assert(p.cpu.at.at(-1)-p.cpu.at[0]<=DASH_RETENTION_MS);
  assert(p.cpu.at.at(-1)-p.cpu.at[0]>=DASH_RETENTION_MS-900);
  assert.equal(p.cpu.at.length,p.logical.frames.length);
  assert.equal(p.cpu.at.length,p.memoryPercent.at.length);
  assert.equal(state.cursor.system,1400);
  const next=reconcileDashNative(state,batch({system:[system(1401,1401*900)]}));
  assert.equal(next.projection.disk,p.disk,"unrelated graph must keep object identity");
  assert.equal(next.cursor.system,1401);
});

test("system projection shares immutable timestamps and preserves duplicate and missing readings",()=>{
  const frames=[system(1,900),system(2,900,{systemCpuReady:false,reducedCadence:true,logicalCpuUsage:[9,8,7]}),system(3,1800)];
  const p=reconcileDashNative(emptyDashNative(),batch({system:frames})).projection;
  assert.deepEqual(p.cpu.values,[NaN,3]);
  assert.deepEqual(p.memory.values,[1026,1027]);
  assert.deepEqual(p.cpu.cadenceMs,[8000,900]);
  assert.deepEqual(p.logical.frames,[[NaN,NaN,NaN],[3,18,NaN]]);
  for(const series of [p.memory,p.memoryPercent,p.commitPercent]) {
    assert.equal(series.at,p.cpu.at);
    assert.equal(series.cadenceMs,p.cpu.cadenceMs);
  }
  assert.equal(p.logical.at,p.cpu.at);
});

test("incremental scalar replay agrees with fresh projection across duplicate, trim, topology and rollback seams",()=>{
  let live=emptyDashNative();
  const rebuild=()=>reconcileDashNative(emptyDashNative(),batch(live.sources,live.cursor.recordingSession));
  const frames=Array.from({length:1200},(_,i)=>system(i+1,i*800+100,{logicalCpuUsage:[i%100,NaN,101],systemCpuReady:i%11!==0}));
  const disk=Array.from({length:1200},(_,i)=>source("disk",i+1,i*800+100,{active:i%100,throughput:i%7?i*10:null}));
  const network=Array.from({length:1200},(_,i)=>source("network",i+1,i*800+100,{value:i%7?i*3:null}));
  live=reconcileDashNative(live,batch({system:frames,disk,network}));
  for(const [n,ms,cores] of [[1201,959300,3],[1202,960100,3],[1203,961000,4],[1204,961000,4],[1205,10,2],[1206,900,2],[1207,2000000,1]]) {
    const before=live;
    live=reconcileDashNative(live,batch({system:[system(n,ms,{logicalCpuUsage:Array.from({length:cores},(_,i)=>i===1?NaN:n%100)})],disk:[source("disk",n,ms,{active:n%100,throughput:n*12})],network:[source("network",n,ms,{value:n*3})]}));
    const reference=rebuild();
    assert.deepEqual(live.projection,reference.projection,`projection parity for ${n}`);
    assert.deepEqual(live.cursor,reference.cursor);
    if(n===1201) assert.equal(live.projection.logical.frames[0],before.projection.logical.frames[0],"unchanged sanitized core row must be reused");
  }
});

test("NVML-only replay retains independent thermal slots, including source labels",()=>{
  const ohm=[source("ohm",1,1000,{readings:[temp("cpu",65),temp("drive",45)]})];
  const nvml=[source("nvml",1,1500,{adapters:[vendor("RTX",9)],temperature:temp("gpu",50,"NVML")})];
  const first=reconcileDashNative(emptyDashNative(),batch({ohm}));
  const next=reconcileDashNative(first,batch({nvml}));
  assert.equal(next.projection.temps.cpu,first.projection.temps.cpu);
  assert.equal(next.projection.temps.drive,first.projection.temps.drive);
  assert.equal(next.projection.thermalLabels.cpu,first.projection.thermalLabels.cpu);
  const full=reconcileDashNative(emptyDashNative(),batch({ohm,nvml}));
  assert.deepEqual(next.projection,full.projection);
});

test("reduced native cadence is real measured history, not an artificial outage",()=>{
  const frames=[system(1,900),system(2,1800),system(3,9800,{reducedCadence:true}),
    system(4,17800,{reducedCadence:true}),system(5,18700),system(6,90000)];
  const p=reconcileDashNative(emptyDashNative(),batch({system:frames})).projection.cpu;
  assert.deepEqual(p.cadenceMs,[900,900,8000,8000,900,900]);
  assert(seriesGapAt(p,2,4000)>=8000);
  assert(seriesGapAt(p,4,4000)>=8000);
  assert(seriesGapAt(p,5,4000)<71300,"actual outage remains a gap");
  const plot=performanceSparklinePoints(p.values,200,24,"relative",p.at,p.values,4000,p.cadenceMs);
  assert.deepEqual(plot.map(p=>p.sourceIndex),[0,1,2,3,4,6]);
  const clipped=windowOf(p,epoch+90000,80000);
  assert.equal(clipped.at.length,clipped.cadenceMs.length);
});

test("native variable-rate downsampling keeps sparse real samples and explicit unavailable values",()=>{
  const at=Array.from({length:95},(_,i)=>epoch+i*900);
  const series={at:[...at,epoch+95000,epoch+103000,epoch+111000,epoch+119000],
    values:[...at.map(()=>4),10,NaN,12,13],cadenceMs:[...at.map(()=>900),8000,8000,8000,8000]};
  const spark=dashSparkSeries(series,90,120000);
  assert(spark.at.length<=90);
  assert.equal(spark.at.length,spark.cadenceMs.length);
  assert.equal(spark.values.filter(Number.isNaN).length,1,"only observed missing bucket is marked unavailable");
  const points=performanceSparklinePoints(spark.values,200,24,"relative",spark.at,spark.values,4000,spark.cadenceMs);
  assert(points.some((p,i)=>i>0&&p.sourceIndex>points[i-1].sourceIndex+1));
});

test("unavailable readings are not zero, GPU matching is source-qualified, temperatures fall back",()=>{
  assert.deepEqual(nativeDashGpu([gpu("RTX",5)],[vendor(" rtx ",99)]),{value:5,owner:"wddm"});
  assert.deepEqual(nativeDashGpu([gpu("RTX",null)],[vendor("RTX",99)]),{value:99,owner:"nvml"});
  assert.deepEqual(nativeDashGpu([gpu("AMD",22)],[vendor("RTX",80)]),{value:80,owner:"nvml"});
  const state=reconcileDashNative(emptyDashNative(),batch({
    system:[system(1,900,{cpu:0,systemCpuReady:false,logicalCpuUsage:[0,0]}),system(2,1800,{cpu:0,systemCpuReady:true,logicalCpuUsage:[0,NaN]})],
    disk:[source("disk",1,2000,{active:null,throughput:null}),source("disk",2,4000,{active:0,throughput:0})],
    network:[source("network",1,1500,{value:null}),source("network",2,3000,{value:0})],
    nvml:[source("nvml",1,1500,{adapters:[vendor("RTX",3)],temperature:temp("gpu",40,"NVML")}),
      source("nvml",2,4500,{adapters:[],temperature:null})],
    ohm:[source("ohm",1,3000,{readings:[temp("cpu",60),temp("gpu",55)]}),
      source("ohm",2,6000,{readings:[temp("gpu",56)]})],
  }));
  const p=state.projection;
  assert.deepEqual(values(p.cpu),[NaN,0]);
  assert.deepEqual(p.logical.frames,[[NaN,NaN],[0,NaN]]);
  assert.deepEqual(values(p.disk),[NaN,0]);
  assert.deepEqual(values(p.network),[NaN,0]);
  assert.deepEqual(values(p.temps.gpu),[40,NaN,56]);
  assert.deepEqual(values(p.temps.cpu),[60,NaN]);
});

test("split delivery across providers is equivalent to one chronological batch",()=>{
  const wddm=[source("wddm",1,1000,{adapters:[gpu("RTX",10)]}),
    source("wddm",2,3000,{adapters:[gpu("RTX",20)]})];
  const nvml=[source("nvml",1,500,{adapters:[vendor("RTX",50)],temperature:temp("gpu",45)}),
    source("nvml",2,2000,{adapters:[vendor("RTX",60)],temperature:temp("gpu",46)})];
  const once=reconcileDashNative(emptyDashNative(),batch({wddm,nvml}));
  const split=reconcileDashNative(reconcileDashNative(emptyDashNative(),batch({wddm})),batch({nvml}));
  assert.deepEqual(split.projection.gpu,once.projection.gpu);
  assert.deepEqual(split.projection.temps,once.projection.temps);
});

test("recording epoch change resets cursors and incompatible histories",()=>{
  const old=reconcileDashNative(emptyDashNative(),batch({system:[system(10,9000)],disk:[source("disk",5,9000,{active:9,throughput:10})]}));
  const next=reconcileDashNative(old,batch({system:[system(1,900)]},"run-b"));
  assert.equal(next.cursor.recordingSession,"run-b");
  assert.equal(next.cursor.system,1);
  assert.equal(next.cursor.disk,0);
  assert.deepEqual(next.projection.cpu.values,[1]);
  assert.deepEqual(next.projection.disk.values,[]);
});
