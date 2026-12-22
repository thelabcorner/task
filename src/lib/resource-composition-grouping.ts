/**
 * A source-truthful convenience grouping for native Resource Composition
 * history. This groups ONLY processes with the same reported image name.
 *
 * It does NOT prove a shared executable path, Windows application, package,
 * AppUserModelID, HWND owner or parent/child relationship. In particular,
 * candidate window/package ancestry evidence must not be promoted into a
 * historical, verified "Application" resource total.
 *
 * No collection, process enumeration or manufactured observations.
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

export type CompositionGrouping = "process" | "name" | "tree";
export type CompositionContributorKey = number | string;
export type NameContributorKey = string;

export interface ImageNameGroupingCache {
  namesById: Map<number, string>;
  /** Stable original native process generation -> derived reported-name id.
   * Name normalization runs once per retained identity, never 360x per frame. */
  aliasByProcessId: Map<number, number>;
  aliases: Map<NameContributorKey, number>;
  groupsByAlias: Map<number, {key: NameContributorKey; label: string}>;
  groupedFrames: WeakMap<AttributionFrame, AttributionFrame>;
  /** Captured per-source-frame CPU readiness; do not rescan all historical
   * native process rows on every live composition repaint. */
  cpuCoverage: WeakMap<AttributionFrame, number>;
  rebuilds: number;
  frameBuilds: number;
}
export function createImageNameGroupingCache(): ImageNameGroupingCache {
  return {
    namesById: new Map(),
    aliasByProcessId: new Map(),
    aliases: new Map(),
    groupsByAlias: new Map(),
    groupedFrames: new WeakMap(),
    cpuCoverage: new WeakMap(),
    rebuilds: 0, frameBuilds: 0,
  };
}
const isUnknownName = (name: string): boolean => {
  const normalized = name.trim().toLowerCase();
  return !normalized || normalized === "unknown" ||
    normalized === "<unknown>" || normalized === "unavailable" ||
    normalized === "?" || normalized === "n/a";
};
export function imageNameKey(identity: Pick<AttributionIdentity,"id"|"name">): NameContributorKey {
  return isUnknownName(identity.name)
    ? "unidentified:" + identity.id
    : "name:" + identity.name.trim().toLowerCase();
}
/** Changing representation can retain a selected source process's reported
 * name, but must never guess one exact PID from a multi-process name group. */
export function groupingCompatibleSelection(
  selected:CompositionContributorKey|null,
  destination:CompositionGrouping,
  history:AttributionHistory,
):CompositionContributorKey|null {
  if(destination!=="name" || typeof selected!=="number")return null;
  const identity=history.identities[selected];
  return identity?imageNameKey(identity):null;
}

/** Two 32-bit mixes reduce alias collisions. Every retained identity is
 * explicitly checked for alias collisions; aliases never become process IDs. */
function aliasHash(key: string, salt = 0): number {
  let h1 = (2166136261 ^ salt) >>> 0;
  let h2 = (0x9e3779b9 ^ salt) >>> 0;
  for (let i=0;i<key.length;i++) {
    const code=key.charCodeAt(i);
    h1=Math.imul(h1^code,16777619)>>>0;
    h2=Math.imul(h2^code,2246822519)>>>0;
  }
  return -3 - (h1 * 1048576 + (h2 & 0xfffff));
}
function reconcileGrouping(cache: ImageNameGroupingCache, history: AttributionHistory): void {
  const names=new Map<number,string>();
  const definitions=new Map<NameContributorKey,string>();
  for(const i of Object.values(history.identities)){
    names.set(i.id,i.name);
    const key=imageNameKey(i);
    if(!definitions.has(key))
      definitions.set(key,isUnknownName(i.name)
        ? "Unidentified process · PID " + i.pid : i.name.trim());
  }
  let changed=names.size!==cache.namesById.size;
  for(const [id,name] of names)
    if(cache.namesById.get(id)!==name){changed=true;break;}
  if(!changed)return;
  const aliases=new Map<NameContributorKey,number>();
  const byAlias=new Map<number,{key:NameContributorKey;label:string}>();
  for(const key of [...definitions.keys()].sort()){
    let alias=aliasHash(key),salt=0;
    while(byAlias.has(alias)){
      alias=aliasHash(key,++salt);
      if(salt>256)throw new Error("Unresolvable reported-name group collision");
    }
    aliases.set(key,alias);
    byAlias.set(alias,{key,label:definitions.get(key)!});
  }
  cache.namesById=names;
  cache.aliases=aliases;
  cache.aliasByProcessId=new Map(
    Object.values(history.identities).map(identity=>[
      identity.id,aliases.get(imageNameKey(identity))!,
    ]),
  );
  cache.groupsByAlias=byAlias;
  cache.groupedFrames=new WeakMap();
  cache.cpuCoverage=new WeakMap();
  cache.rebuilds++;
}

type GroupAccumulator = {cpu:number;memory:number;ready:number};
function regroupFrame(
  frame: AttributionFrame,
  cache: ImageNameGroupingCache,
): AttributionFrame {
  const previous=cache.groupedFrames.get(frame);
  if(previous)return previous;
  const grouped=new Map<number,GroupAccumulator>();
  let readyCount=0;
  for(const row of frame.processes){
    if(row[3]===1)readyCount++;
    const alias=cache.aliasByProcessId.get(row[0]);
    if(alias===undefined)continue;
    let entry=grouped.get(alias);
    if(!entry){entry={cpu:0,memory:0,ready:0};grouped.set(alias,entry);}
    // CPU groups include ONLY ready members; unready siblings are not zero.
    // Native per-process coverage is restored after projection.
    if(row[3]===1){entry.cpu+=row[1];entry.ready=1;}
    entry.memory+=row[2];
  }
  const processes:AttributionRow[] = [];
  for(const [id,value] of grouped)
    processes.push([id,value.cpu,value.memory,value.ready]);
  const derived={...frame,processes};
  cache.groupedFrames.set(frame,derived);
  cache.cpuCoverage.set(frame,frame.processes.length
    ? readyCount/frame.processes.length : 1);
  cache.frameBuilds++;
  return derived;
}

/** Group at each original observation. Never sum independent process peaks or
 * pretend the same reported image name proves shared application ownership.
 * Group IDs are strings and therefore cannot be submitted as a process PID.
 */
export function projectImageNameComposition(
  history: AttributionHistory,
  metric: CompositionMetric,
  spanMs: number,
  endAt: number|null = null,
  layerLimit=9,
  pinned:readonly string[]=[],
  previousOrder:readonly string[]=[],
  rank:CompositionRank="average",
  projectionCache?:CompositionProjectionCache,
  groupingCache:ImageNameGroupingCache=createImageNameGroupingCache(),
): CompositionProjection {
  reconcileGrouping(groupingCache,history);
  const transformed:AttributionHistory={
    frames:history.frames.map(frame=>regroupFrame(frame,groupingCache)),
    identities:{},
    latestSequence:history.latestSequence,
    truncated:history.truncated,
    droppedHistory:history.droppedHistory,
  };
  for(const [alias,definition] of groupingCache.groupsByAlias){
    transformed.identities[alias]={
      id:alias,pid:0,creationTicks:null,startedAt:0,parentPid:null,
      name:definition.label,
    };
  }
  const mapKeys=(keys:readonly string[])=>keys.flatMap(key=>{
    const alias=groupingCache.aliases.get(key);
    return alias===undefined?[]:[alias];
  });
  const result=projectComposition(
    transformed,metric,spanMs,endAt,layerLimit,
    mapKeys(pinned),mapKeys(previousOrder),rank,projectionCache,
  );
  const latestSequence=result.points.at(-1)?.sequence;
  const lastMeasured=history.frames.find(f=>f.sequence===latestSequence);
  const membership=new Map<NameContributorKey,number[]>();
  for(const row of lastMeasured?.processes??[]){
    const alias=groupingCache.aliasByProcessId.get(row[0]);
    if(alias===undefined)continue;
    const key=groupingCache.groupsByAlias.get(alias)?.key;
    if(key===undefined)continue;
    const existing=membership.get(key)??[];
    existing.push(row[0]);
    membership.set(key,existing);
  }
  let anyPartial=false;
  const framesBySequence=new Map(history.frames.map(frame=>[frame.sequence,frame]));
  const points=result.points.map(p=>{
    if(metric!=="cpu")return p;
    const native=framesBySequence.get(p.sequence);
    if(!native)return p;
    const coverage=Math.min(p.coverage,groupingCache.cpuCoverage.get(native)??1);
    if(coverage<1)anyPartial=true;
    return coverage!==p.coverage?{...p,coverage}:p;
  });
  const contributors=result.contributors.map(c=>{
    if(typeof c.id!=="number")return c;
    const definition=groupingCache.groupsByAlias.get(c.id);
    if(!definition)return c;
    const members=membership.get(definition.key)??[];
    return {...c,id:definition.key,name:definition.label,pid:undefined,
      // A contributor absent from the newest measured native frame has no
      // observed current reading. Never advertise a fabricated live zero.
      current:members.length?c.current:null,
      memberIds:members,memberCount:members.length,
      colorIndex:Math.abs(aliasHash(definition.key))%12};
  });
  return {...result,points,contributors,
    issue:result.issue??(anyPartial
      ? "Some grouped process CPU intervals lack a measured baseline; hatched bands mark the unassigned share, and values include only ready members"
      : null),
  };
}
