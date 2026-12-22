import type { TimedPoint } from "./performance-timeline";

/** A pair of SVG stroke paths. Solid segments contain only consecutive
 * observed readings. Dashed connectors explicitly denote unmeasured clock
 * gaps, and missing/non-finite values NEVER get bridged.
 */
export function dualRatePaths(
  points: readonly TimedPoint[], height: number, ceiling: number,
): {observed:string;unobserved:string}{
  if(!(height>6)||!(ceiling>0)||!Number.isFinite(ceiling))
    return {observed:"",unobserved:""};
  let observed="",unobserved="";
  let prev:TimedPoint|undefined;
  const xy=(p:TimedPoint)=>{
    const x=p.x.toFixed(2);
    const value=Math.max(0,Math.min(1,p.value/ceiling));
    const y=(height-3-value*(height-6)).toFixed(2);
    return x+" "+y;
  };
  for(const point of points){
    if(!Number.isFinite(point.x)||!Number.isFinite(point.value))continue;
    const current=xy(point);
    if(prev && !point.startsSegment) {
      observed+=" L"+current;
    } else {
      observed+=" M"+current;
      if(prev && point.gapBefore==="time"){
        unobserved+=" M"+xy(prev)+" L"+current;
      }
    }
    prev=point;
  }
  return {observed:observed.trim(),unobserved:unobserved.trim()};
}
