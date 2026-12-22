import { useEffect } from "react";
import { isTaskSuspended, subscribeTaskActivity } from "../lib/window-activity";

/**
 * Timer-free while minimized, one immediate refresh when restored.
 * One owner per mounted view; stale asynchronous completions cannot resurrect
 * a cancelled polling loop. A short second read catches the native wake tick.
 */
export function useActivityPolling(enabled:boolean,refresh:()=>Promise<void>,intervalMs:number,nextDelay?:()=>number){
  useEffect(()=>{
    if(!enabled)return;
    let active=true, generation=0;
    let timer:number|undefined, wakeTimer:number|undefined;
    const clear=()=>{
      if(timer!==undefined)window.clearTimeout(timer);
      if(wakeTimer!==undefined)window.clearTimeout(wakeTimer);
      timer=undefined;wakeTimer=undefined;
    };
    const tick=async()=>{
      const observed=generation;
      if(!active||isTaskSuspended())return;
      await refresh();
      if(active&&observed===generation&&!isTaskSuspended())
        timer=window.setTimeout(tick,nextDelay?.() ?? intervalMs);
    };
    const activity=()=>{
      generation++;
      clear();
      if(!isTaskSuspended()){
        void tick();
        const observed=generation;
        wakeTimer=window.setTimeout(()=>{
          if(active&&observed===generation&&!isTaskSuspended())void refresh();
        },180);
      }
    };
    const unsubscribe=subscribeTaskActivity(activity);
    void tick();
    return ()=>{active=false;generation++;clear();unsubscribe();};
  },[enabled,refresh,intervalMs,nextDelay]);
}
