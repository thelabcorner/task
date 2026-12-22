import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { NetworkAdapter } from "./use-device-monitor";
import { nativeRuntime } from "./use-monitor";
import { useActivityPolling } from "./use-activity-polling";
import { isTaskSuspended } from "../lib/window-activity";

type Counters = NonNullable<NetworkAdapter["counters"]>;
const cache = new Map<string,Counters>();
const MAX_CACHED_INTERFACES=32;
function save(key:string,counters:Counters):void{
  cache.delete(key);cache.set(key,counters);
  if(cache.size>MAX_CACHED_INTERFACES){
    const first=cache.keys().next().value;
    if(first!==undefined)cache.delete(first);
  }
}
/** Exactly one selected network inspector owns a native GetIfEntry2 polling
 * cursor. No NDIS work on Processes, Hardware, GPU, or when minimized.
 * A bounded cache preserves counts across short tab switches. The Windows
 * command checks BOTH index and adapter GUID against the actual row.
 */
export function useNetworkInterfaceCounters(adapter:NetworkAdapter):{
  snapshot:Counters|null;error:string|null;
}{
  const index=adapter.details?.ifIndex??0;
  const adapterId=adapter.details?.adapterId??"";
  const key=index>0&&adapterId ? index+":"+adapterId.toLowerCase() : "";
  const [state,setState]=useState<{key:string;snapshot:Counters|null;error:string|null}>(
    ()=>({key,snapshot:key?cache.get(key)??null:null,error:null}),
  );
  const busy=useRef(false);
  const mounted=useRef(false);
  useEffect(()=>{
    mounted.current=true;
    return ()=>{mounted.current=false;};
  },[]);
  const refresh=useCallback(async()=>{
    if(!nativeRuntime||!key||busy.current||isTaskSuspended())return;
    busy.current=true;
    try{
      const value=await invoke<Counters|null>("get_network_interface_counters",
        {index,adapterId});
      if(!mounted.current||isTaskSuspended())return;
      if(value)save(key,value);
      setState(previous=>previous.key===key&&previous.snapshot?.capturedAt===value?.capturedAt
        &&previous.error===null?previous:{key,snapshot:value,error:null});
    }catch(error){
      if(mounted.current&&!isTaskSuspended())
        setState(previous=>({key,snapshot:previous.key===key?previous.snapshot:null,
          error:String(error)}));
    }finally{busy.current=false;}
  },[index,adapterId,key]);
  useActivityPolling(nativeRuntime&&!!key,refresh,5000);
  return {
    snapshot:state.key===key?state.snapshot:(key?cache.get(key)??null:null),
    error:state.key===key?state.error:null,
  };
}
