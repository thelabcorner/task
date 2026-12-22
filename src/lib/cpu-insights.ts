import type { ProcessRow } from "./processes.ts";

/** Every logical CPU has an independent measured % Processor Time counter.
 * Do not manufacture zero load when the sampler returns NaN or no data.
 */
export type CoreLoad={index:number;utilization:number};
export type CoreDistribution={
  cores:CoreLoad[];
  average:number|null;
  hottest:CoreLoad|null;
  coolest:CoreLoad|null;
  spread:number|null;
  above80:number;
  measured:number;
  unavailable:number;
};
export function coreDistribution(
  values:readonly number[]|null|undefined,
):CoreDistribution{
  const cores:CoreLoad[]=[];
  let sum=0,hottest:CoreLoad|null=null,coolest:CoreLoad|null=null,above80=0;
  for(let index=0;index<(values?.length??0);index++){
    const value=values![index];
    if(!Number.isFinite(value)||value<0||value>100)continue;
    const item={index,utilization:value};
    cores.push(item);
    sum+=value;
    if(!hottest||value>hottest.utilization)hottest=item;
    if(!coolest||value<coolest.utilization)coolest=item;
    if(value>=80)above80++;
  }
  return {
    cores,average:cores.length?sum/cores.length:null,
    hottest,coolest,spread:hottest&&coolest?hottest.utilization-coolest.utilization:null,
    above80,measured:cores.length,unavailable:(values?.length??0)-cores.length,
  };
}
/** Bounded top-K selection, O(rows*K) with at most six winners; avoid sorting
 * every row in 20,000+ process snapshots just to display five entries.
 * Process.cpu is already a system-normalized percentage in the native API.
 * A missing initial CPU delta is NOT a zero measurement.
 */
export function busiestProcesses(rows:readonly ProcessRow[],limit=5):ProcessRow[]{
  if(!Number.isFinite(limit))return [];
  const capacity=Math.max(0,Math.min(12,Math.floor(limit)));
  const best:ProcessRow[]=[];
  for(const row of rows){
    if(row.cpuReady===false||!Number.isFinite(row.cpu)||row.cpu<0)continue;
    let position=0;
    while(position<best.length &&
      (best[position].cpu>row.cpu ||
       (best[position].cpu===row.cpu&&best[position].pid<row.pid)))position++;
    if(position>=capacity)continue;
    best.splice(position,0,row);
    if(best.length>capacity)best.pop();
  }
  return best;
}
