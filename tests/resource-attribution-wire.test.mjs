import {test} from "node:test";
import assert from "node:assert/strict";
import {attributionCommandMissing,decodeAttributionWire,PackedAttributionRows,attributionRowAt} from "../src/lib/resource-attribution-wire.ts";
import {EMPTY_ATTRIBUTION,mergeAttributionHistory,projectComposition} from "../src/lib/resource-composition.ts";
import {projectImageNameComposition} from "../src/lib/resource-composition-grouping.ts";
import {projectRosterTreeComposition} from "../src/lib/resource-composition-tree.ts";

const ids=[
  {id:9007199254740990,pid:31,creationTicks:"18446744073709551615",startedAt:5,name:"worker-α.exe",parentPid:null},
  {id:7,pid:31,creationTicks:null,startedAt:5,name:"unverified.exe",parentPid:4},
];
const frame={sequence:8,capturedAt:1700000000000,capturedMonoMs:1234,
  sampleIntervalMs:900,totalCpu:65,usedMemory:2**42,totalMemory:2**43,
  cpuSource:"nt-kernel",systemCpuSource:"nt-processor-time",memoryKind:"private",
  reducedCadence:true,rowCount:2};
const header={frames:[frame],identities:ids,droppedHistory:2,truncated:true};
const samples=[[0,Math.fround(1.23456789),2**40+7,1],[1,0,Number.MAX_SAFE_INTEGER,0]];
function wire(meta=header,rows=samples){
  const json=new TextEncoder().encode(JSON.stringify(meta));
  const bytes=new Uint8Array(8+json.length+rows.length*16);
  bytes.set([84,65,67,49]);bytes.set(json,8);
  const d=new DataView(bytes.buffer);d.setUint32(4,json.length,true);
  rows.forEach(([index,cpu,memory,ready],i)=>{
    const offset=8+json.length+i*16;
    d.setUint32(offset,index+(ready?2**31:0),true);
    d.setFloat32(offset+4,cpu,true);
    d.setBigUint64(offset+8,BigInt(memory),true);
  });
  return bytes;
}

test("TAC1 preserves exact identity, f32 CPU, large byte counters, missing CPU and source metadata",()=>{
  const bytes=wire();
  const packet=decodeAttributionWire(bytes.buffer);
  assert.deepEqual(packet.identities,ids);
  const {rowCount,...expectedFrame}=frame;
  assert(packet.frames[0].processes instanceof PackedAttributionRows);
  assert.equal(packet.frames[0].processes.length,2);
  assert.deepEqual(packet.frames.map(f=>({...f,processes:[...f.processes]})),[{...expectedFrame,processes:[
    [ids[0].id,samples[0][1],samples[0][2],1],
    [ids[1].id,0,Number.MAX_SAFE_INTEGER,0],
  ]}]);
  assert.equal(packet.droppedHistory,2);
  assert.equal(packet.truncated,true);
  const wrapped=new Uint8Array(bytes.length+7);wrapped.set(bytes,7);
  assert.deepEqual([...decodeAttributionWire(wrapped.subarray(7)).frames[0].processes],
    [...packet.frames[0].processes]);
  // A retained frame must own its row slice: a one-frame survivor must not
  // pin the entire original multi-frame IPC ArrayBuffer across ring eviction.
  const originalRow=packet.frames[0].processes.at(0);
  bytes.fill(0);
  assert.deepEqual(packet.frames[0].processes.at(0),originalRow);
  const h=mergeAttributionHistory(EMPTY_ATTRIBUTION,packet);
  const cpu=projectComposition(h,"cpu",60_000);
  assert.equal(cpu.points[0].coverage,.5);
  assert.equal(cpu.points[0].attributed,samples[0][1]);
  assert.equal(cpu.points[0].total,65);
  assert.deepEqual(attributionRowAt(packet.frames[0].processes,0),packet.frames[0].processes.at(0));
  assert.deepEqual(attributionRowAt(packet.frames[0].processes,1),packet.frames[0].processes.at(-1));
  assert.equal(attributionRowAt(packet.frames[0].processes,2),undefined);
  assert.equal(attributionRowAt(packet.frames[0].processes,-3),undefined);
});

test("compressed row storage agrees with ordinary rows in process, reported-name and parent-tree projections",()=>{
  const packed=decodeAttributionWire(wire());
  const eager={...packed,frames:packed.frames.map(f=>({...f,processes:[...f.processes]}))};
  const h1=mergeAttributionHistory(EMPTY_ATTRIBUTION,packed);
  const h2=mergeAttributionHistory(EMPTY_ATTRIBUTION,eager);
  for(const metric of ["cpu","memory"]){
    const options=[projectComposition,projectImageNameComposition,projectRosterTreeComposition];
    for(const projection of options){
      const a=projection(h1,metric,60_000),b=projection(h2,metric,60_000);
      assert.deepEqual(a.points,b.points,metric+":"+projection.name);
      assert.deepEqual(a.contributors,b.contributors,metric+":"+projection.name);
      assert.equal(a.issue,b.issue);
    }
  }
});

test("TAC1 rejects malformed envelope, bounds, dictionary and rows",()=>{
  const bytes=wire();
  const wrong=bytes.slice();wrong[3]=50;
  const invalidUtf8=bytes.slice();invalidUtf8[8]=255;
  const longHeader=bytes.slice();new DataView(longHeader.buffer).setUint32(4,0xffffffff,true);
  const extra=new Uint8Array(bytes.length+1);extra.set(bytes);
  const duplicateMeta={...header,identities:[ids[0],ids[0]]};
  const malformed=[null,{},[1,2,3],wrong,invalidUtf8,longHeader,extra,bytes.slice(0,-1),
    wire({...header,frames:[{...frame,rowCount:3}]}),
    wire({...header,frames:[{...frame,rowCount:40001}]}),
    wire({...header,frames:[{...frame,totalCpu:-1}]}),
    wire({...header,frames:[frame,frame]}),
    wire(duplicateMeta),
    wire({...header,identities:[{...ids[0],creationTicks:"18446744073709551616"},ids[1]]}),
    wire(header,[[0,1,4096,1],[0,2,8192,1]]),
    wire(header,[[2,1,4096,1],samples[1]]),
    wire(header,[[0,NaN,4096,1],samples[1]]),
    wire(header,[[0,Infinity,4096,1],samples[1]]),
    wire(header,[[0,-1,4096,1],samples[1]]),
    wire(header,[[0,1,2n**53n,1],samples[1]]),
  ];
  for(const input of malformed)assert.throws(()=>decodeAttributionWire(input),/Invalid native packed attribution packet/);
});

test("empty packed packets and exact missing-command negotiation",()=>{
  assert.deepEqual(decodeAttributionWire(wire({frames:[],identities:[],droppedHistory:0,truncated:false},[])),
    {frames:[],identities:[],droppedHistory:0,truncated:false});
  for(const message of ["Command get_process_attribution_packed_since not found","unknown IPC command"])
    assert(attributionCommandMissing(message));
  for(const message of ["Invalid native packed attribution packet","Access denied","native sampler unavailable"])
    assert(!attributionCommandMissing(message));
});