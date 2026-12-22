import { useSyncExternalStore } from "react";
import type { NvidiaSnapshot } from "../hooks/use-nvidia-monitor";

type NvidiaTelemetry = {
  snapshot:NvidiaSnapshot|null;
  observations:readonly NvidiaSnapshot[];
  error:string|null;
  refresh:()=>Promise<void>;
};
const noop=async()=>{};
let state:NvidiaTelemetry={snapshot:null,observations:[],error:null,refresh:noop};
const subscribers=new Set<()=>void>();
export function getNvidiaTelemetry():NvidiaTelemetry{return state;}
export function subscribeNvidiaTelemetry(notify:()=>void):()=>void{
  subscribers.add(notify);return()=>{subscribers.delete(notify);};
}
export function publishNvidiaTelemetry(next:NvidiaTelemetry):void {
  if(state.snapshot===next.snapshot&&state.observations===next.observations
    &&state.error===next.error&&state.refresh===next.refresh)return;
  state=next;
  for(const listener of subscribers)listener();
}
export function useNvidiaTelemetry():NvidiaTelemetry {
  return useSyncExternalStore(subscribeNvidiaTelemetry,getNvidiaTelemetry,getNvidiaTelemetry);
}
