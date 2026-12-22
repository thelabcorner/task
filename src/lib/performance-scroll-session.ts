import { useLayoutEffect, type RefObject } from "react";

/** Session-only scroll position: no DOM retained, no writes to localStorage,
 * and no React state updates on smooth scrolling or trackpad input.
 * A recycled layout clamps its old position to the actual scroll extent.
 */
const offsets:{rail:number;detail:number}={rail:0,detail:0};
export function getPerformanceScrollOffset(kind:"rail"|"detail"):number {
  return offsets[kind];
}
export function usePerformanceScroll(
  kind:"rail"|"detail",ref:RefObject<HTMLDivElement|null>,
):void{
  useLayoutEffect(()=>{
    const viewport=ref.current;
    if(!viewport)return;
    if(offsets[kind]>0)viewport.scrollTop=offsets[kind];
    const save=()=>{offsets[kind]=viewport.scrollTop;};
    viewport.addEventListener("scroll",save,{passive:true});
    return ()=>{save();viewport.removeEventListener("scroll",save);};
  },[kind,ref]);
}
