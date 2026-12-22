import {isAttributionPacket, type AttributionFrame, type AttributionIdentity,
  type AttributionPacket, type AttributionRow} from "./resource-composition.ts";

const MAX_WIRE_BYTES=64*1024*1024;
const ROW_BYTES=16;
type FrameHeader=Omit<AttributionFrame,"processes"> & {rowCount:number};

/** A frame owns only its 16-byte-per-process native sample block. Unlike
 * eagerly decoding hundreds of thousands of four-element JS arrays, this
 * retains a bounded immutable backing buffer and yields tuples on demand.
 * Each frame copies its own slice so evicting the old front of a rolling
 * history cannot accidentally pin an entire old multi-frame IPC buffer. */
export class PackedAttributionRows implements Iterable<AttributionRow> {
  readonly length:number;
  private readonly view:DataView;
  private readonly ids:readonly number[]|null;
  constructor(block:Uint8Array,ids:readonly number[]|null){
    if(block.byteLength%ROW_BYTES)throw new Error("Invalid packed row block size");
    this.length=block.byteLength/ROW_BYTES;
    this.ids=ids;
    this.view=new DataView(block.buffer,block.byteOffset,block.byteLength);
  }
  at(index:number):AttributionRow|undefined{
    const i=index<0?this.length+index:index;
    if(!Number.isSafeInteger(i)||i<0||i>=this.length)return undefined;
    const offset=i*ROW_BYTES;
    const flags=this.view.getUint32(offset,true);
    const nativeId=flags&0x7fffffff;
    const id=this.ids===null?nativeId:this.ids[nativeId];
    if(id===undefined)throw new Error("Corrupt packed process identity");
    return [id,this.view.getFloat32(offset+4,true),
      this.view.getUint32(offset+8,true)+this.view.getUint32(offset+12,true)*0x100000000,
      flags>>>31];
  }
  *[Symbol.iterator]():IterableIterator<AttributionRow>{
    for(let i=0;i<this.length;i++)yield this.at(i)!;
  }
}

export type AttributionRows=readonly AttributionRow[]|PackedAttributionRows;
export const attributionRowAt=(rows:AttributionRows,index:number):AttributionRow|undefined=>
  rows instanceof PackedAttributionRows?rows.at(index):rows[index];

/** Decode TAC1 without inferring identities or quantizing measurements.
 * Validate envelope/length before any row allocation. The native f32
 * payload becomes an exact JS number; FILETIME remains a decimal string.
 * Never accept a corrupt packed reply as a reason to retry as JSON. */
export function decodeAttributionWire(input:unknown):AttributionPacket {
  const bytes=input instanceof ArrayBuffer?new Uint8Array(input):
    input instanceof Uint8Array?input:null;
  const fail=():never=>{throw new Error("Invalid native packed attribution packet")};
  if(!bytes||bytes.byteLength<8||bytes.byteLength>MAX_WIRE_BYTES)return fail();
  if(bytes[0]!==84||bytes[1]!==65||bytes[2]!==67||bytes[3]!==49)return fail();
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const headerLength=view.getUint32(4,true);
  let offset=8+headerLength;
  if(headerLength===0||offset>bytes.byteLength)return fail();
  let header:unknown;
  try{header=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes.subarray(8,offset)))}
  catch{return fail();}
  if(!header||typeof header!=="object")return fail();
  const h=header as {frames?:FrameHeader[];identities?:AttributionIdentity[];
    droppedHistory?:number;truncated?:boolean};
  if(!Array.isArray(h.frames)||h.frames.length>360||
    !Array.isArray(h.identities)||h.identities.length>250_000)return fail();
  let rowCount=0;
  for(const frame of h.frames){
    if(!frame||typeof frame!=="object"||!Number.isSafeInteger(frame.rowCount)||
      frame.rowCount<0||frame.rowCount>40_000)return fail();
    rowCount+=frame.rowCount;
  }
  if(rowCount*ROW_BYTES!==bytes.byteLength-offset)return fail();
  const identities=h.identities;
  // Validate the dictionary and all frame fields before allocating rows.
  // Reuse the existing JSON trust boundary so both transports agree.
  const frames:AttributionFrame[]=h.frames.map(({rowCount:_,...frame})=>
    ({...frame,processes:[]}));
  const result={frames,identities,droppedHistory:h.droppedHistory,truncated:h.truncated};
  if(!isAttributionPacket(result))return fail();
  const ids=identities.map(identity=>identity.id);
  for(let f=0;f<frames.length;f++){
    const frameRows=h.frames[f].rowCount;
    const frameStart=offset;
    const seen=new Set<number>();
    for(let i=0;i<frameRows;i++){
      const flags=view.getUint32(offset,true);
      const index=flags&0x7fffffff;
      const cpu=view.getFloat32(offset+4,true);
      const high=view.getUint32(offset+12,true);
      offset+=ROW_BYTES;
      if(index>=identities.length||seen.has(index)||!Number.isFinite(cpu)||
        cpu<0||high>0x1fffff)return fail();
      seen.add(index);
    }
    frames[f].processes=new PackedAttributionRows(bytes.slice(frameStart,offset),ids);
  }
  return result;
}

/** Only a missing command negotiates the legacy transport. Malformed
 * packets, access errors and transient native failures remain errors. */
export function attributionCommandMissing(cause:unknown):boolean{
  return /(?:unknown|unrecognized|not found|not registered).*command|command.*(?:unknown|unrecognized|not found|not registered)|unknown ipc command/i.test(String(cause));
}

/** Only the mounted Composition reader owns this bounded dictionary.
 * The native recorder holds no per-client subscriptions or acknowledgement
 * state. Refresh with all retained metadata periodically to discard expired
 * identity records after process churn without losing zoom-out provenance. */
export interface AttributionDictionarySync {
  epoch:string|null;
  knownThrough:number;
  identities:Map<number,AttributionIdentity>;
  incrementalResponses:number;
}
export const createAttributionDictionarySync=():AttributionDictionarySync=>({
  epoch:null,knownThrough:0,identities:new Map(),incrementalResponses:0,
});
export const attributionSyncNeedsRefresh=(sync:AttributionDictionarySync):boolean=>
  sync.incrementalResponses>=64||sync.identities.size>40_000;

export class AttributionDictionaryMismatch extends Error {
  constructor(){
    super("Native attribution identity dictionary requires resynchronization");
    this.name="AttributionDictionaryMismatch";
  }
}

export interface SyncedAttributionResult {
  packet:AttributionPacket;
  changedEpoch:boolean;
  version:"TAC1"|"TAC2";
}

/** TAC2 row headers carry the immutable native 31-bit identity ID directly,
 * with the upper bit reserved for readiness. First contact, server restart
 * and periodic refresh provide a full retained identity snapshot; later
 * requests carry only IDs minted since the ACK. Commit the new dictionary
 * only after *all* metadata and rows validate. Never reassign a reused
 * numeric ID across a changed recorder epoch. */
export function decodeSyncedAttributionWire(
  input:unknown,sync:AttributionDictionarySync,
):SyncedAttributionResult {
  const bytes=input instanceof ArrayBuffer?new Uint8Array(input):
    input instanceof Uint8Array?input:null;
  const fail=():never=>{throw new Error("Invalid native synchronized attribution packet")};
  if(!bytes||bytes.byteLength<8||bytes.byteLength>MAX_WIRE_BYTES)return fail();
  if(bytes[0]===84&&bytes[1]===65&&bytes[2]===67&&bytes[3]===49){
    const packet=decodeAttributionWire(bytes);
    // TAC1 is independently self-contained when the lifetime exceeds the
    // direct-ID range. Never retain an unrelated TAC2 acknowledgement or
    // merge identities from an unqualified prior synchronized history.
    const changedEpoch=sync.epoch!==null;
    sync.epoch=null;sync.knownThrough=0;sync.identities.clear();sync.incrementalResponses=0;
    return {packet,changedEpoch,version:"TAC1"};
  }
  if(bytes[0]!==84||bytes[1]!==65||bytes[2]!==67||bytes[3]!==50)return fail();
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const headerLength=view.getUint32(4,true);
  let offset=8+headerLength;
  if(headerLength===0||offset>bytes.byteLength)return fail();
  let header:unknown;
  try{header=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes.subarray(8,offset)))}
  catch{return fail();}
  if(!header||typeof header!=="object")return fail();
  const h=header as {frames?:FrameHeader[];identities?:AttributionIdentity[];
    droppedHistory?:number;truncated?:boolean;epoch?:string;
    knownThrough?:number;reset?:boolean};
  if(typeof h.epoch!=="string"||!(/^[a-z0-9-]{16,100}$/.test(h.epoch))||
    !Number.isSafeInteger(h.knownThrough)||h.knownThrough!<0||
    h.knownThrough!>0x7fffffff||typeof h.reset!=="boolean"||
    !Array.isArray(h.frames)||h.frames.length>360||
    !Array.isArray(h.identities)||h.identities.length>250_000)return fail();
  let rowCount=0;
  for(const frame of h.frames){
    if(!frame||typeof frame!=="object"||!Number.isSafeInteger(frame.rowCount)||
      frame.rowCount<0||frame.rowCount>40_000)return fail();
    rowCount+=frame.rowCount;
  }
  if(rowCount*ROW_BYTES!==bytes.byteLength-offset)return fail();
  // Validate all metadata with the same trust boundary as TAC1/legacy JSON.
  const frames:AttributionFrame[]=h.frames.map(({rowCount:_,...frame})=>
    ({...frame,processes:[]}));
  if(!isAttributionPacket({frames,identities:h.identities,
    droppedHistory:h.droppedHistory,truncated:h.truncated}))return fail();
  if(!h.reset&&(sync.epoch!==h.epoch||h.knownThrough!<sync.knownThrough))
    throw new AttributionDictionaryMismatch();
  const next=new Map(h.reset?[]:sync.identities);
  for(const identity of h.identities){
    if(identity.id>h.knownThrough!||!h.reset&&identity.id<=sync.knownThrough||
      next.has(identity.id))return fail();
    next.set(identity.id,identity);
  }
  const referenced=new Set<number>();
  for(let f=0;f<frames.length;f++){
    const start=offset;
    const seen=new Set<number>();
    for(let i=0;i<h.frames[f].rowCount;i++){
      const flags=view.getUint32(offset,true);
      const id=flags&0x7fffffff;
      const cpu=view.getFloat32(offset+4,true);
      const high=view.getUint32(offset+12,true);
      offset+=ROW_BYTES;
      if(id===0||id>h.knownThrough!||!Number.isFinite(cpu)||cpu<0||
        high>0x1fffff||seen.has(id))return fail();
      if(!next.has(id))throw new AttributionDictionaryMismatch();
      seen.add(id);referenced.add(id);
    }
    frames[f].processes=new PackedAttributionRows(bytes.slice(start,offset),null);
  }
  const identities=[...referenced].sort((a,b)=>a-b).map(id=>next.get(id)!);
  const packet={frames,identities,
    droppedHistory:h.droppedHistory!,truncated:h.truncated!};
  const changedEpoch=sync.epoch!==null&&sync.epoch!==h.epoch;
  // Complete validation precedes this atomic (single-threaded) commit.
  sync.epoch=h.epoch;
  sync.knownThrough=h.knownThrough!;
  sync.identities=next;
  sync.incrementalResponses=h.reset?0:sync.incrementalResponses+1;
  return {packet,changedEpoch,version:"TAC2"};
}