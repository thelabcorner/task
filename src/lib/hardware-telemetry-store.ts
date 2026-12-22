import { useSyncExternalStore } from "react";
import type { HardwareSnapshot } from "../hooks/use-hardware-monitor";
import type { HardwareHistory } from "./hardware-history";

type HardwareTelemetry={
  snapshot:HardwareSnapshot|null;
  error:string|null;
  history:HardwareHistory;
  refresh:()=>Promise<void>;
  lastOhmAt:number;
  lastNvmlAt:number;
  lastOhmSequence:number;
  lastNvmlSequence:number;
};
const noop=async()=>{};
let state:HardwareTelemetry={
  snapshot:null,error:null,history:{},refresh:noop,lastOhmAt:0,lastNvmlAt:0,
  lastOhmSequence:0,lastNvmlSequence:0,
};
const listeners=new Set<()=>void>();
export function getHardwareTelemetry():HardwareTelemetry{return state;}
export function subscribeHardwareTelemetry(listener:()=>void):()=>void{
  listeners.add(listener);
  return()=>{listeners.delete(listener);};
}
export function publishHardwareTelemetry(next:HardwareTelemetry):void{
  if(state.snapshot===next.snapshot && state.error===next.error &&
    state.history===next.history&&state.refresh===next.refresh &&
    state.lastOhmAt===next.lastOhmAt&&state.lastNvmlAt===next.lastNvmlAt&&
    state.lastOhmSequence===next.lastOhmSequence&&state.lastNvmlSequence===next.lastNvmlSequence)return;
  state=next;
  for(const listener of listeners)listener();
}
export function useHardwareTelemetry():HardwareTelemetry{
  return useSyncExternalStore(subscribeHardwareTelemetry,getHardwareTelemetry,getHardwareTelemetry);
}
