import type {ListeningPort} from "../hooks/use-port-monitor";
import type {ProcessRow} from "./processes";

export const EMPTY_PORTS:ListeningPort[]=[];
export const portKey=(entry:ListeningPort)=>`${entry.pid}:${entry.port}:${entry.startedAt??"unknown"}`;
const sameArray=<T>(a:readonly T[],b:readonly T[])=>a===b||(a.length===b.length&&a.every((v,i)=>v===b[i]));
function samePort(a:ListeningPort,b:ListeningPort):boolean{
  if(a===b)return true;
  const x=a.http,y=b.http;
  return a.pid===b.pid&&a.port===b.port&&a.startedAt===b.startedAt&&sameArray(a.bindings,b.bindings)&&
    (x===y||!!x&&!!y&&x.state===y.state&&x.url===y.url&&x.status===y.status&&x.title===y.title&&x.contentType===y.contentType);
}
/** Native snapshots are immutable and already ordered. Only changed endpoints
 * get fresh references; a metadata-only census keeps the entire row slice. */
export function reconcilePorts(previous:ListeningPort[],incoming:ListeningPort[]):ListeningPort[]{
  if(previous===incoming)return previous;
  if(previous.length===incoming.length&&previous.every((p,i)=>samePort(p,incoming[i])))return previous;
  const old=new Map(previous.map(p=>[portKey(p),p]));
  return incoming.map(p=>{const prior=old.get(portKey(p));return prior&&samePort(prior,p)?prior:p;});
}
export function indexPorts(entries:readonly ListeningPort[],previous?:Map<number,ListeningPort[]>):Map<number,ListeningPort[]>{
  const next=new Map<number,ListeningPort[]>();
  for(const p of entries){let group=next.get(p.pid);if(!group)next.set(p.pid,group=[]);group.push(p);}
  if(!previous)return next;
  let changed=next.size!==previous.size;
  for(const [pid,group] of next){const prior=previous.get(pid);if(prior&&sameArray(prior,group))next.set(pid,prior);else changed=true;}
  return changed?next:previous;
}
export type PortOwner=Pick<ProcessRow,"pid"|"startedAt"|"creationTicks"|"name"|"executable">;
export type PortItem={key:string;entry:ListeningPort;process:PortOwner|null;address:string;terms:readonly string[]};
export type PortView={entries:readonly ListeningPort[];ownerPids:ReadonlySet<number>;owners:ReadonlyMap<number,PortOwner>;items:PortItem[];byKey:Map<string,PortItem>;htmlCount:number;httpCount:number};
function sameOwner(a:PortOwner|null,b:PortOwner|null):boolean{
  return a===b||!!a&&!!b&&a.pid===b.pid&&a.startedAt===b.startedAt&&a.creationTicks===b.creationTicks&&a.name===b.name&&a.executable===b.executable;
}
/** Metric-only process updates cannot invalidate listener search/row models. */
export function reconcilePortView(entries:readonly ListeningPort[],processes:readonly ProcessRow[],previous?:PortView):PortView{
  const sameEntries=previous?.entries===entries;
  const wanted=sameEntries?previous.ownerPids:new Set(entries.map(p=>p.pid));
  const owners=new Map<number,PortOwner>();
  if(wanted.size)for(const p of processes)if(wanted.has(p.pid)){
    const old=previous?.owners.get(p.pid);
    owners.set(p.pid,old&&sameOwner(old,p)?old:{pid:p.pid,startedAt:p.startedAt,creationTicks:p.creationTicks,name:p.name,executable:p.executable});
  }
  // Compare only distinct owners, not every listener, on process-only ticks.
  if(sameEntries&&owners.size===previous.owners.size&&[...owners].every(([pid,owner])=>previous.owners.get(pid)===owner))return previous;
  let htmlCount=0,httpCount=0;
  const items=entries.map(entry=>{
    if(entry.http?.state==="html")htmlCount++;else if(entry.http?.state==="http")httpCount++;
    const candidate=owners.get(entry.pid);
    const owner=candidate&&entry.startedAt!==null&&entry.startedAt===candidate.startedAt?candidate:null;
    const key=portKey(entry),old=previous?.byKey.get(key);
    if(old&&old.entry===entry&&sameOwner(old.process,owner))return old;
    const process=owner;
    return {key,entry,process,address:entry.bindings.join(", "),terms:[String(entry.port),String(entry.pid),process?.name??"",process?.executable??"",entry.http?.title??"",entry.http?.contentType??"",...entry.bindings].map(s=>s.toLowerCase())};
  });
  if(previous&&sameArray(previous.items,items))return {...previous,entries,ownerPids:wanted,owners};
  return {entries,ownerPids:wanted,owners,items,byKey:new Map(items.map(item=>[item.key,item])),htmlCount,httpCount};
}
export function filterPortItems(items:PortItem[],query:string,filter:string,focusPid:number|null):PortItem[]{
  const needle=query.trim().toLowerCase();
  if(!needle&&filter==="all"&&focusPid===null)return items;
  return items.filter(({entry,terms})=>{
    if(focusPid!==null&&entry.pid!==focusPid)return false;
    const state=entry.http?.state;
    if(filter==="html"&&state!=="html")return false;
    if(filter==="http"&&state!=="http"&&state!=="html")return false;
    if(filter==="other"&&(state==="html"||state==="http"))return false;
    return !needle||terms.some(term=>term.includes(needle));
  });
}
/** Resolve an action against the latest full process row, never a cached
 * display projection. Reject a changed exact creation token if available. */
export function currentPortOwner(item:PortItem,processes:readonly ProcessRow[]):ProcessRow|null{
  const owner=item.process;
  if(!owner)return null;
  const p=processes.find(row=>row.pid===owner.pid);
  return p&&p.startedAt===owner.startedAt&&p.creationTicks===owner.creationTicks?p:null;
}