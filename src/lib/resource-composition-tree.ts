/**
 * Read-only, source-qualified grouping of WINDOWS-REPORTED PARENT LINKS in
 * EACH native history frame. A group is a set of processes with a shared
 * observed in-roster root, NOT a guaranteed complete lifetime tree,
 * Windows Application, executable image or process-creator relationship.
 *
 * Safety invariant: a child joins a parent only when both identities are
 * present in this very snapshot, their exact native FILETIME tokens are
 * independently valid, the child's observed parent PID matches, and the
 * parent's FILETIME is strictly earlier than the child's. Missing parent,
 * same-tick births, PID reuse and malformed tokens NEVER create a link.
 *
 * No new native sampler, live enumeration, process handles or persistence.
 */
import {
  projectComposition,
  type AttributionFrame,
  type AttributionHistory,
  type AttributionIdentity,
  type AttributionRow,
  type CompositionMetric,
  type CompositionProjection,
  type CompositionProjectionCache,
  type CompositionRank,
} from "./resource-composition.ts";
import {attributionRowAt,type AttributionRows} from "./resource-attribution-wire.ts";

export type RosterTreeKey = string;
export const rosterTreeKey = (rootId:number):RosterTreeKey=>"tree:"+rootId;
const MAX_FILETIME=(1n<<64n)-1n;
const UNIX_FILETIME_EPOCH=116444736000000000n;

/** Windows FILETIME is unsigned 64-bit decimal; never convert it to JS
 * Number, where adjacent creation timestamps may collapse. */
export function parseExactProcessBirth(token:string|null):bigint|null {
  if(typeof token!=="string" || !/^[1-9][0-9]{0,19}$/.test(token))return null;
  const value=BigInt(token);
  return value<=MAX_FILETIME?value:null;
}
export interface RosterTreeFrame {
  derived:AttributionFrame;
  /** Existing source IDs (NOT synthetic group IDs) in the current frame. */
  membersByRoot:Map<number,number[]>;
  cpuCoverage:number;
  verifiedLinks:number;
  rejectedLinks:number;
  /** A native sample without dictionary metadata must not silently move
   * measured bytes into system residual under a claimed parent-tree chart. */
  unresolvedRows:number;
}
type RosterTopology={
  /** One retained source array; no entire history retained by this cache. */
  rows:AttributionRows;
  roots:Int32Array;
  membersByRoot:Map<number,number[]>;
  verifiedLinks:number;
  rejectedLinks:number;
  /** Parent links cannot gain validity after this capture until all exact
   * process birth times were already in the past at the source timestamp. */
  safeToReuse:boolean;
  capturedAt:number;
};
export interface RosterTreeCache {
  identities:Map<number,string>;
  births:Map<number,bigint|null>;
  aliases:Map<string,number>;
  rootsByAlias:Map<number,number>;
  frames:WeakMap<AttributionFrame,RosterTreeFrame>;
  topology:RosterTopology|null;
  rebuilds:number;
  frameBuilds:number;
  topologyReuses:number;
}
export const createRosterTreeCache=():RosterTreeCache=>({
  identities:new Map(),births:new Map(),
  aliases:new Map(),rootsByAlias:new Map(),
  frames:new WeakMap(),topology:null,rebuilds:0,frameBuilds:0,topologyReuses:0,
});

function identityStamp(i:AttributionIdentity):string {
  // Include every field that affects displayed name, parent link, membership,
  // and source-ID semantics. No object-reference equality across IPC packets.
  return JSON.stringify([i.id,i.pid,i.creationTicks,i.startedAt,i.name,i.parentPid]);
}
function reconcileRoster(cache:RosterTreeCache,history:AttributionHistory):void {
  const next=new Map<number,string>();
  for(const identity of Object.values(history.identities))
    next.set(identity.id,identityStamp(identity));
  let changed=next.size!==cache.identities.size;
  if(!changed)for(const [id,signature] of next){
    if(cache.identities.get(id)!==signature){changed=true;break;}
  }
  if(!changed)return;
  const births=new Map<number,bigint|null>();
  const aliases=new Map<string,number>();
  const byAlias=new Map<number,number>();
  for(const identity of Object.values(history.identities)){
    births.set(identity.id,parseExactProcessBirth(identity.creationTicks));
    const key=rosterTreeKey(identity.id);
    // Distinct exact native process generations have positive safe-integer
    // IDs. Their negatives are collision-free, finite derived IDs, and can
    // never be fed back as a real PID, creation token, or native packet.
    if(!Number.isSafeInteger(identity.id)||identity.id<=0)continue;
    const alias=-identity.id;
    aliases.set(key,alias);
    byAlias.set(alias,identity.id);
  }
  cache.identities=next;
  cache.births=births;
  cache.aliases=aliases;
  cache.rootsByAlias=byAlias;
  cache.frames=new WeakMap();
  cache.topology=null;
  cache.rebuilds++;
}
function groupFrame(
  frame:AttributionFrame,history:AttributionHistory,cache:RosterTreeCache,
):RosterTreeFrame {
  const previous=cache.frames.get(frame);
  if(previous)return previous;
  const rows=frame.processes;
  const length=rows.length;
  // Most 900ms samples contain the same full process roster. Its exact
  // birth-ordered parent topology is therefore immutable until a source ID
  // joins/leaves, a dictionary entry changes, or the timestamp crosses a
  // birth-time validity boundary. Reusing topology avoids 360 redundant
  // PID maps, BigInt checks and ancestry traversals on a five-minute zoom.
  const oldTopology=cache.topology;
  let reusable=oldTopology!==null&&oldTopology.safeToReuse&&
    oldTopology.rows.length===length&&frame.capturedAt>=oldTopology.capturedAt;
  if(reusable)for(let i=0;i<length;i++){
    if(attributionRowAt(oldTopology!.rows,i)?.[0]!==attributionRowAt(rows,i)?.[0]){reusable=false;break;}
  }
  let roots:Int32Array;
  let membersByRoot:Map<number,number[]>;
  let verifiedLinks=0,rejectedLinks=0;
  if(reusable&&oldTopology){
    roots=oldTopology.roots;
    membersByRoot=oldTopology.membersByRoot;
    verifiedLinks=oldTopology.verifiedLinks;
    rejectedLinks=oldTopology.rejectedLinks;
    cache.topologyReuses++;
  }else{
    const byPid=new Map<number,number|null>();
    const identities=new Array<AttributionIdentity|undefined>(length);
    const births=new Array<bigint|null>(length);
    const capturedFiletime=Number.isSafeInteger(frame.capturedAt)&&frame.capturedAt>=0
      ?UNIX_FILETIME_EPOCH+BigInt(frame.capturedAt)*10000n:null;
    let allBirthsAlreadyObserved=capturedFiletime!==null;
    // Mark a PID ambiguous even if one of its rows has malformed metadata.
    for(let index=0;index<length;index++){
      const row=attributionRowAt(rows,index)!,identity=history.identities[row[0]];
      identities[index]=identity;
      const birth=identity?(cache.births.get(identity.id)??null):null;
      if(birth!==null&&(capturedFiletime===null||birth>capturedFiletime))
        allBirthsAlreadyObserved=false;
      births[index]=birth!==null&&capturedFiletime!==null&&birth<=capturedFiletime?birth:null;
      if(!identity||!Number.isSafeInteger(identity.pid)||identity.pid<=0)continue;
      if(byPid.has(identity.pid))byPid.set(identity.pid,null);
      else byPid.set(identity.pid,index);
    }
    const parent=new Int32Array(length);
    parent.fill(-1);
    for(let index=0;index<length;index++){
      const identity=identities[index],birth=births[index];
      if(!identity||identity.parentPid===null)continue;
      const candidate=byPid.get(identity.parentPid);
      const parentBirth=typeof candidate==="number"?births[candidate]:null;
      if(candidate===undefined||candidate===null||candidate===index ||
        birth===null||parentBirth===null||parentBirth>=birth){
        rejectedLinks++;
        continue;
      }
      parent[index]=candidate;
      verifiedLinks++;
    }
    // Exact parent birth is always strictly earlier than child birth:
    // the graph is acyclic. Compress its roots without recursion.
    roots=new Int32Array(length);
    roots.fill(-1);
    for(let origin=0;origin<length;origin++){
      if(roots[origin]>=0)continue;
      const walked:number[]=[];
      let cursor=origin;
      while(cursor>=0&&roots[cursor]<0){
        walked.push(cursor);
        cursor=parent[cursor];
        if(walked.length>length){cursor=-1;rejectedLinks++;break;}
      }
      const root=cursor>=0?roots[cursor]:walked[walked.length-1];
      for(const position of walked)roots[position]=root;
    }
    membersByRoot=new Map();
    cache.topology={
      rows,roots,membersByRoot,verifiedLinks,rejectedLinks,
      safeToReuse:allBirthsAlreadyObserved,capturedAt:frame.capturedAt,
    };
  }
  const grouped=new Map<number,{cpu:number;memory:number;ready:0|1}>();
  let ready=0,unresolvedRows=0;
  for(let index=0;index<length;index++){
    const row=attributionRowAt(rows,index)!;
    if(row[3]===1)ready++;
    const rootIndex=roots[index];
    const rootId=attributionRowAt(rows,rootIndex)?.[0]??row[0];
    const alias=cache.aliases.get(rosterTreeKey(rootId));
    if(alias===undefined){unresolvedRows++;continue;}
    let acc=grouped.get(alias);
    if(!acc){acc={cpu:0,memory:0,ready:0};grouped.set(alias,acc);}
    if(row[3]===1){acc.cpu+=row[1];acc.ready=1;}
    acc.memory+=row[2];
    if(!reusable){
      const members=membersByRoot.get(rootId)??[];
      members.push(row[0]);membersByRoot.set(rootId,members);
    }
  }
  const processes:AttributionRow[]=[];
  for(const [alias,acc] of grouped)
    processes.push([alias,acc.cpu,acc.memory,acc.ready]);
  const result:RosterTreeFrame={
    derived:{...frame,processes},membersByRoot,
    cpuCoverage:length?ready/length:1,verifiedLinks,rejectedLinks,unresolvedRows,
  };
  cache.frames.set(frame,result);
  cache.frameBuilds++;
  return result;
}

/** Pure, history-bounded grouping. A surviving child becomes its own in-roster
 * root when its earlier root is no longer in the captured roster. We do NOT
 * assign the child to an absent historical parent by memory/guessing.
 *
 * Every member remains attached to exactly one group per native frame; sums
 * are computed before per-group maxima. Original system totals and native
 * timestamps are never synthesized or rewritten.
 */
export function projectRosterTreeComposition(
  history:AttributionHistory,
  metric:CompositionMetric,
  spanMs:number,
  endAt:number|null=null,
  layerLimit=9,
  pinned:readonly string[]=[],
  previousOrder:readonly string[]=[],
  rank:CompositionRank="average",
  projectionCache?:CompositionProjectionCache,
  treeCache:RosterTreeCache=createRosterTreeCache(),
):CompositionProjection {
  reconcileRoster(treeCache,history);
  const observed=history.frames.map(frame=>groupFrame(frame,history,treeCache));
  if(observed.some(item=>item.unresolvedRows>0)){
    const latest=history.frames.at(-1)?.capturedAt??null;
    const right=endAt===null?(latest??0):Math.min(endAt,latest??endAt);
    return {
      metric,range:[right-Math.max(1000,spanMs),right],
      contributors:[],points:[],totalScale:metric==="cpu"?100:1,
      issue:"Native process identity metadata is incomplete; parent-tree attribution is unavailable",
      measuredCount:0,droppedHistory:history.droppedHistory,latest,
    };
  }
  const grouped:AttributionHistory={
    frames:observed.map(item=>item.derived),
    identities:{},
    latestSequence:history.latestSequence,
    truncated:history.truncated,
    droppedHistory:history.droppedHistory,
  };
  for(const [alias,rootId] of treeCache.rootsByAlias){
    const i=history.identities[rootId];
    if(!i)continue;
    grouped.identities[alias]={
      id:alias,pid:0,startedAt:0,creationTicks:null,parentPid:null,
      name:i.name+" · PID "+i.pid,
    };
  }
  const mapKeys=(keys:readonly string[])=>keys.flatMap(key=>{
    const alias=treeCache.aliases.get(key);
    return alias===undefined?[]:[alias];
  });
  const result=projectComposition(grouped,metric,spanMs,endAt,
    layerLimit,mapKeys(pinned),mapKeys(previousOrder),rank,projectionCache);
  const bySequence=new Map(observed.map(item=>[item.derived.sequence,item]));
  const latestInfo=result.points.length?
    bySequence.get(result.points[result.points.length-1].sequence):undefined;
  let incomplete=false;
  const points=metric==="cpu"?result.points.map(point=>{
    const info=bySequence.get(point.sequence);
    if(!info)return point;
    const coverage=Math.min(point.coverage,info.cpuCoverage);
    if(coverage<1)incomplete=true;
    return coverage===point.coverage?point:{...point,coverage};
  }):result.points;
  const contributors=result.contributors.map(contributor=>{
    if(typeof contributor.id!=="number")return contributor;
    const rootId=treeCache.rootsByAlias.get(contributor.id);
    if(rootId===undefined)return contributor;
    const native=history.identities[rootId];
    if(!native)return contributor;
    const members=latestInfo?.membersByRoot.get(rootId)??[];
    return {
      ...contributor,id:rosterTreeKey(rootId),
      name:native.name+" · PID "+native.pid,pid:undefined,
      current:members.length?contributor.current:null,
      memberIds:members,memberCount:members.length,
      colorIndex:(rootId*7)%12,
    };
  });
  return {...result,points,contributors,
    parentRosterEvidence:latestInfo?{
      verifiedLinks:latestInfo.verifiedLinks,
      separatedReferences:latestInfo.rejectedLinks,
       observedProcesses:[...latestInfo.derived.processes].reduce(
        (sum,entry)=>sum+(latestInfo.membersByRoot.get(treeCache.rootsByAlias.get(entry[0])??-1)?.length??0),0),
      sequence:latestInfo.derived.sequence,
    }:undefined,
    issue:result.issue??(incomplete
      ?"Some in-roster tree members lack a measured CPU baseline; hatched bands mark the unassigned share, and only ready members contribute"
      :null),
  };
}

/** The only defensible process->tree selection is the root in the *specified*
 * recorded frame. If a process is not observed in that frame, do not infer a
 * tree from its parent PID or another timestamp. */
export function rosterTreeForProcessAt(
  history:AttributionHistory,
  processId:number,
  sequence:number,
  treeCache:RosterTreeCache=createRosterTreeCache(),
):RosterTreeKey|null {
  if(!history.identities[processId])return null;
  const frame=history.frames.find(sample=>sample.sequence===sequence);
  if(!frame||![...frame.processes].some(row=>row[0]===processId))return null;
  reconcileRoster(treeCache,history);
  const groups=groupFrame(frame,history,treeCache).membersByRoot;
  for(const [root,members] of groups)
    if(members.includes(processId))return rosterTreeKey(root);
  return null;
}
