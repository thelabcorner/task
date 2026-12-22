import { useLayoutEffect, type RefObject } from "react";

/** Independent session-only scroll cursors for Hardware's virtual rail and
 * detail viewport. No React state, persistent storage, or hidden DOM needed.
 */
const offsets:{rail:number;detail:number}={rail:0,detail:0};
export function getHardwareScrollOffset(kind:"rail"|"detail"):number{
  return offsets[kind];
}
export function useHardwareScroll(
  kind:"rail"|"detail",ref:RefObject<HTMLDivElement|null>,
):void{
  useLayoutEffect(()=>{
    const viewport=ref.current;
    if(!viewport)return;
    if(offsets[kind]>0)viewport.scrollTop=offsets[kind];
    const save=()=>{offsets[kind]=viewport.scrollTop;};
    viewport.addEventListener("scroll",save,{passive:true});
    return()=>{save();viewport.removeEventListener("scroll",save);};
  },[kind,ref]);
}
