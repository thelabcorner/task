import {memo,useMemo} from "react";
import type {PerformanceTone} from "./performance-sparkline";
import {performanceSparklinePoints} from "../lib/performance-sparkline-geometry";

function sameSeries(a:readonly number[],b:readonly number[]){
  return a===b||(a.length===b.length&&a.every((value,index)=>Object.is(value,b[index])));
}

/** Fixed geometry, no backing canvas, animation, resize or theme observers. */
export const RecordedDeviceSparkline=memo(function RecordedDeviceSparkline({
  values,timestamps,tone,
}:{values:readonly number[];timestamps:readonly number[];tone:PerformanceTone}){
  const {path,last}=useMemo(()=>{
    const points=performanceSparklinePoints(values,56,26,"relative",timestamps);
    const path=points.map((p,i)=>
      (i&&p.sourceIndex===points[i-1].sourceIndex+1?"L":"M")+
      p.x.toFixed(2)+","+p.y.toFixed(2)).join(" ");
    return {path,last:points.at(-1)};
  },[values,timestamps]);
  return <svg className="performance-sparkline fr-device-sparkline" data-tone={tone}
    data-samples={values.length} viewBox="0 0 56 26" width="56" height="26"
    aria-hidden="true" focusable="false" role="presentation">
    {last&&<><path d="M0 13H56" stroke="currentColor" opacity=".12"/>
      <path d={path} fill="none" stroke="currentColor" strokeWidth="1.3"
        strokeLinecap="round" strokeLinejoin="round"/>
      <circle cx={last.x} cy={last.y} r="1.7" fill="currentColor"/></>}
  </svg>;
},(a,b)=>a.tone===b.tone&&sameSeries(a.values,b.values)&&sameSeries(a.timestamps,b.timestamps));