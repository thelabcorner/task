import {test} from "node:test";
import assert from "node:assert/strict";
import {
  AttributionDictionaryMismatch,createAttributionDictionarySync,
  attributionSyncNeedsRefresh,decodeSyncedAttributionWire,
} from "../src/lib/resource-attribution-wire.ts";
import {EMPTY_ATTRIBUTION,mergeAttributionHistory} from "../src/lib/resource-composition.ts";

const epochA="aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const epochB="11111111-2222-3333-4444-555555555555";
const identities=[
  {id:1,pid:31,creationTicks:"133700000000000001",startedAt:5,name:"worker-α.exe",parentPid:null},
  {id:2,pid:41,creationTicks:"133700000000000002",startedAt:5,name:"older.exe",parentPid:4},
  {id:3,pid:65,creationTicks:"133700000000000003",startedAt:5,name:"new-worker.exe",parentPid:null},
  {id:4,pid:71,creationTicks:"133700000000000004",startedAt:5,name:"brief-worker.exe",parentPid:null},
];
const frame={sequence:9,capturedAt:1700000000000,capturedMonoMs:1234,
  sampleIntervalMs:900,totalCpu:65,usedMemory:2**42,totalMemory:2**43,
  cpuSource:"nt-kernel",systemCpuSource:"nt-processor-time",
  memoryKind:"private",reducedCadence:true,rowCount:2};
const initialRows=[[1,Math.fround(1.25),2**40+9,1],[2,0,8192,0]];
const header=(overrides={})=>({
  frames:[frame],identities:identities.slice(0,2),
  droppedHistory:0,truncated:false,epoch:epochA,
  knownThrough:2,reset:true,...overrides,
});
function v2(meta,rows){
  const json=new TextEncoder().encode(JSON.stringify(meta));
  const bytes=new Uint8Array(8+json.length+rows.length*16);
  bytes.set([84,65,67,50]);
  const view=new DataView(bytes.buffer);
  view.setUint32(4,json.length,true);
  bytes.set(json,8);
  rows.forEach(([id,cpu,memory,ready],i)=>{
    const offset=8+json.length+i*16;
    view.setUint32(offset,id+(ready?2**31:0),true);
    view.setFloat32(offset+4,cpu,true);
    view.setBigUint64(offset+8,BigInt(memory),true);
  });
  return bytes;
}

test("TAC2 initial dictionary, no-repeat updates, loss recovery and historical backfill",()=>{
  const sync=createAttributionDictionarySync();
  const first=decodeSyncedAttributionWire(v2(header(),initialRows),sync);
  assert.equal(first.version,"TAC2");
  assert.equal(first.changedEpoch,false);
  assert.deepEqual(first.packet.frames[0].processes.at(0),[1,1.25,2**40+9,1]);
  assert.deepEqual(first.packet.frames[0].processes.at(-1),[2,0,8192,0]);
  assert.equal(sync.identities.size,2);
  assert.equal(sync.epoch,epochA);
  assert.equal(sync.knownThrough,2);
  const delta=decodeSyncedAttributionWire(v2(header({
    frames:[{...frame,sequence:10,rowCount:2}],
    identities:[identities[2],identities[3]],knownThrough:4,reset:false,
  }),[[1,3.5,4096,1],[3,0,2**40,0]]),sync);
  assert.equal(delta.changedEpoch,false);
  assert.deepEqual(delta.packet.identities.map(i=>i.id),[1,3]);
  assert.equal(sync.identities.size,4,
    "unobserved process is known for a future wider backfill");
  assert.equal(sync.knownThrough,4);
  const older=decodeSyncedAttributionWire(v2(header({
    frames:[{...frame,sequence:8,rowCount:2}],
    identities:[],knownThrough:4,reset:false,
  }),initialRows),sync);
  assert.deepEqual(older.packet.identities.map(i=>i.id),[1,2]);
  const history=mergeAttributionHistory(
    mergeAttributionHistory(EMPTY_ATTRIBUTION,delta.packet),older.packet);
  assert.equal(history.identities[2].pid,identities[1].pid);
  assert.equal(history.frames.length,2);
  assert.equal(sync.incrementalResponses,2);
  assert.equal(attributionSyncNeedsRefresh(sync),false);
  sync.incrementalResponses=64;
  assert.equal(attributionSyncNeedsRefresh(sync),true);
  const reset=decodeSyncedAttributionWire(v2(header({
    frames:[],identities:identities.slice(0,3),knownThrough:4,reset:true,
  }),[]),sync);
  assert.equal(reset.changedEpoch,false);
  assert.equal(sync.identities.size,3,"expired metadata is pruned on refresh");
  assert.equal(sync.incrementalResponses,0);
  const after=decodeSyncedAttributionWire(v2(header({
    frames:[{...frame,sequence:11,rowCount:1}],
    identities:[],knownThrough:4,reset:false,
  }),[[3,5,42,1]]),sync);
  assert.equal(after.packet.frames[0].processes.at(0)?.[0],3);
});

test("TAC2 recorder restart changes the epoch and cannot reuse old identity metadata",()=>{
  const sync=createAttributionDictionarySync();
  decodeSyncedAttributionWire(v2(header(),initialRows),sync);
  const old=sync.identities.get(1);
  const replacement={...identities[0],pid:9999,name:"restarted.exe"};
  const restarted=decodeSyncedAttributionWire(v2(header({
    epoch:epochB,identities:[replacement],knownThrough:1,reset:true,
    frames:[{...frame,sequence:1,rowCount:1}],
  }),[[1,10,2048,1]]),sync);
  assert.equal(restarted.changedEpoch,true);
  assert.equal(sync.epoch,epochB);
  assert.equal(sync.identities.size,1);
  assert.notDeepEqual(sync.identities.get(1),old);
  assert.equal(restarted.packet.identities[0].pid,9999);
  assert.equal(restarted.packet.frames[0].sequence,1);
});

test("TAC2 validates all metadata and samples before committing a cursor",()=>{
  const sync=createAttributionDictionarySync();
  decodeSyncedAttributionWire(v2(header(),initialRows),sync);
  const original=()=>({epoch:sync.epoch,knownThrough:sync.knownThrough,
    identities:[...sync.identities],updates:sync.incrementalResponses});
  const before=original();
  const missing=[
    v2(header({reset:false,epoch:epochB,identities:[]}),initialRows),
    v2(header({reset:false,identities:[],knownThrough:3}),[[1,1,100,1],[3,2,200,1]]),
  ];
  for(const bytes of missing){
    assert.throws(()=>decodeSyncedAttributionWire(bytes,sync),AttributionDictionaryMismatch);
    assert.deepEqual(original(),before);
  }
  const malformed=[
    v2(header({reset:false,identities:[],knownThrough:1}),initialRows),
    v2(header({reset:false,identities:[identities[0]]}),initialRows),
    v2(header({reset:false,identities:[],epoch:"garbage"}),initialRows),
    v2(header({reset:false,identities:[]}),[[1,1,100,1],[1,2,200,1]]),
    v2(header({reset:false,identities:[]}),[[1,-1,100,1],initialRows[1]]),
    v2(header({reset:false,identities:[]}),[[1,1,2n**53n,1],initialRows[1]]),
  ];
  for(const bytes of malformed){
    assert.throws(()=>decodeSyncedAttributionWire(bytes,sync),
      "invalid or mismatched input must never advance an ACK");
    assert.deepEqual(original(),before);
  }
});

test("TAC2 rejects a corrupt handshake rather than upgrading guessed identities",()=>{
  const sync=createAttributionDictionarySync();
  const invalid=[
    v2(header({identities:[],reset:true}),initialRows),
    v2(header({identities:[identities[0]],reset:true}),initialRows),
    v2(header({frames:[{...frame,rowCount:3}]}),initialRows),
    v2(header({knownThrough:0}),initialRows),
  ];
  for(const bytes of invalid){
    assert.throws(()=>decodeSyncedAttributionWire(bytes,sync));
    assert.equal(sync.epoch,null);
    assert.equal(sync.identities.size,0);
  }
});

test("TAC1 overflow fallback clears any prior synchronized generation before reusing numeric IDs",()=>{
  const sync=createAttributionDictionarySync();
  decodeSyncedAttributionWire(v2(header(),initialRows),sync);
  const source={
    frames:[{...frame,processes:[[9007199254740990,1.5,4096,1]]}],
    identities:[{...identities[0],id:9007199254740990}],
    droppedHistory:0,truncated:false,
  };
  const metadata=new TextEncoder().encode(JSON.stringify({
    ...source,frames:source.frames.map(({processes,...f})=>({...f,rowCount:1})),
  }));
  const bytes=new Uint8Array(8+metadata.length+16);
  bytes.set([84,65,67,49]);bytes.set(metadata,8);
  const view=new DataView(bytes.buffer);
  view.setUint32(4,metadata.length,true);
  view.setUint32(8+metadata.length,0x80000000,true);
  view.setFloat32(12+metadata.length,1.5,true);
  view.setBigUint64(16+metadata.length,4096n,true);
  const result=decodeSyncedAttributionWire(bytes,sync);
  assert.equal(result.version,"TAC1");
  assert.equal(result.changedEpoch,true);
  assert.equal(result.packet.frames[0].processes.at(0)?.[0],9007199254740990);
  assert.equal(sync.epoch,null);
  assert.equal(sync.knownThrough,0);
  assert.equal(sync.identities.size,0);
});