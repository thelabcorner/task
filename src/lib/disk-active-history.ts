/** Windows Task Manager "Active time" measures 100 - PDH % Idle Time.
 * It is a bounded percentage, NEVER a throughput rate or PDH % Disk Time. */
export function observedDiskActivePercent(
  value:number|null|undefined,
):number {
  return typeof value==="number"&&Number.isFinite(value)&&value>=0&&value<=100
    ? value : Number.NaN;
}
/** Append exactly one native disk generation, retaining unknown as a graph gap. */
export function appendPhysicalDiskActiveHistory(
  previous:readonly number[]|undefined,
  observedPercent:number|null|undefined,
  capacity=90,
):number[]{
  if(!Number.isSafeInteger(capacity)||capacity<1||capacity>360)
    throw new Error("Invalid disk history capacity");
  return [...(previous??[]).slice(-(capacity-1)),observedDiskActivePercent(observedPercent)];
}
