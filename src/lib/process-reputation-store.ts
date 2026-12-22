/**
 * Ephemeral opt-in results and per-process queue states. The 900ms sampler
 * never touches the network; no keys or scan data are persisted.
 */
export type ProcessReputationScore = {
  sha256: string;
  found: boolean;
  detections: number;
  engines: number;
  provider: "api" | "sigcheck";
};
const MAX_ENTRIES=1024;
const scores=new Map<string,ProcessReputationScore>();
const listeners=new Set<()=>void>();
export type ReputationWorkState = { status:"queued"|"checking"|"failed"; message?:string };
const work=new Map<string,ReputationWorkState>();
const identityListeners=new Map<string,Set<()=>void>>();
const notifyIdentity=(identity:string)=>{
  for(const notify of identityListeners.get(identity)??[])notify();
  for(const notify of listeners)notify();
};
export function subscribeReputationIdentity(identity:string,listener:()=>void){
  let group=identityListeners.get(identity);
  if(!group){group=new Set();identityListeners.set(identity,group);}
  group.add(listener);
  return ()=>{group!.delete(listener);if(!group!.size)identityListeners.delete(identity);};
}
export const getReputationWorkState=(identity:string)=>work.get(identity);
export function setReputationWorkState(identity:string,next:ReputationWorkState|null){
  if(!/^\d+:\d+$/.test(identity))return;
  if(!next){if(work.delete(identity))notifyIdentity(identity);return;}
  if(work.get(identity)?.status===next.status&&work.get(identity)?.message===next.message)return;
  work.delete(identity);work.set(identity,next);
  if(work.size>MAX_ENTRIES){const oldest=work.keys().next().value!;work.delete(oldest);notifyIdentity(oldest);}
  notifyIdentity(identity);
}
export const subscribeProcessReputation=(listener:()=>void)=>{
  listeners.add(listener);
  return ()=>{listeners.delete(listener);};
};
export const getProcessReputation=(identity:string)=>scores.get(identity);
export function setProcessReputation(identity:string,score:ProcessReputationScore){
  if(!/^\d+:\d+$/.test(identity)||!Number.isSafeInteger(score.detections)
    ||!Number.isSafeInteger(score.engines)||score.detections<0
    ||score.engines<0||score.detections>score.engines
    ||!/^[a-fA-F0-9]{64}$/.test(score.sha256))return;
  scores.delete(identity);
  scores.set(identity,score);
  if(scores.size>MAX_ENTRIES)scores.delete(scores.keys().next().value!);
  if(work.delete(identity)) { /* a completed lookup is never still loading */ }
  notifyIdentity(identity);
}
