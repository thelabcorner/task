import { useEffect, useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { nativeRuntime } from "../hooks/use-monitor";
import {isTaskSuspended,subscribeTaskActivity} from "./window-activity";
import {mergeRecorderFrames,type RecorderFrame} from "./flight-recorder-model";
import {prefetchRecordedProcessIcons} from "./process-icons";
export interface RecorderHealth{
  retainedFrames:number;totalRecorded:number;overwrittenFrames:number;
  droppedForBackpressure:number;workerDisconnected:boolean;
  oldestSequence:number|null;newestSequence:number|null;newestAt:number|null;
}
type State={frames:readonly RecorderFrame[];error:string|null;pending:boolean;
  health:RecorderHealth|null};
let state:State={frames:[],error:null,pending:false,health:null};
const listeners=new Set<()=>void>();
const publish=(patch:Partial<State>)=>{
  if((patch.frames===undefined||patch.frames===state.frames) &&
    (patch.error===undefined||patch.error===state.error) &&
    (patch.pending===undefined||patch.pending===state.pending) &&
    (patch.health===undefined||patch.health===state.health))return;
  state={...state,...patch};for(const l of listeners)l();
};
let cursor=0;
let inFlight=false;
let activeReaders=0;
let timer:number|undefined;
let unsubscribe:(()=>void)|null=null;
function schedule(delay:number){
  window.clearTimeout(timer);
  if(activeReaders&&!isTaskSuspended())timer=window.setTimeout(()=>void refreshRecorder(),delay);
}
export async function refreshRecorder(showPending=false):Promise<void>{
  if(!nativeRuntime||!activeReaders||isTaskSuspended()||inFlight)return;
  inFlight=true;
  if(showPending)publish({pending:true});
  try{
    const fresh=await invoke<RecorderFrame[]>("get_history_since",{sequence:cursor,limit:360});
    if(activeReaders&&!isTaskSuspended()){
      const merged=fresh.length?mergeRecorderFrames(state.frames,fresh):state.frames;
       if(fresh.length)cursor=Math.max(cursor,fresh.at(-1)!.sequence);
       // Renderer-side prewarm; never block the process sampler/archive writer.
       if(fresh.length)prefetchRecordedProcessIcons(fresh.slice(-8));
      publish({frames:merged,error:null});
    }
    // Read-only tiny status snapshot; failure never discards valid frames.
    try {
      const health=await invoke<RecorderHealth|null>("get_recorder_health");
       if(health&&activeReaders&&!isTaskSuspended()&&
         typeof health.droppedForBackpressure==="number"&&(!state.health||
           (Object.keys(health) as (keyof RecorderHealth)[]).some(key=>!Object.is(health[key],state.health![key]))))publish({health});
    }catch{/* Older Task native bridge lacks the optional diagnostics command. */}
  }catch(e){
    if(activeReaders&&!isTaskSuspended())publish({error:String(e)});
  }finally{
    inFlight=false;
    if(activeReaders&&!isTaskSuspended()){
      if(showPending)publish({pending:false});
      schedule(1800);
    }else if(showPending)publish({pending:false});
  }
}
function subscribe(l:()=>void){listeners.add(l);return ()=>{listeners.delete(l);};}
function get(){return state;}
/** Native collection never stops. This reader only transfers deltas while
 * Flight Recorder is visible; saved JS frames survive complete page unmounts.
 */
export function useFlightRecorder(enabled=true){
  const value=useSyncExternalStore(subscribe,get,get);
  useEffect(()=>{
    // Historical archive inspection has its own bounded range reader. Do
    // not poll native live deltas or trigger React work every 1.8 seconds
    // while the user is examining a fixed older interval.
    if(!enabled)return;
    activeReaders++;
    if(activeReaders===1){
      unsubscribe=subscribeTaskActivity(()=>{
        if(isTaskSuspended())window.clearTimeout(timer);
        else void refreshRecorder();
      });
      void refreshRecorder();
    }
    return()=>{
      activeReaders--;
      if(activeReaders===0){
        window.clearTimeout(timer);unsubscribe?.();unsubscribe=null;
      }
    };
  },[enabled]);
  return {...value,refresh:refreshRecorder};
}
