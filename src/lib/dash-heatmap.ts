import {dashWindowBounds} from "./dash-model.ts";

export type HeatmapHistory={readonly at:readonly number[];readonly frames:readonly (readonly number[])[]};
export type HeatmapGrid={columns:number;cores:number;sums:Float32Array;counts:Uint16Array;ends:Float64Array;
  /** Packed observed columns; empty columns have no allocated core cells. */
  occupied:readonly number[];slots:Int32Array};

/** Exact original Float32 aggregation in acquisition order. Compact sparse
 * windows before allocating the per-core grid, not after scanning it. */
export function buildHeatmapGrid(history:HeatmapHistory,now:number,windowMs:number,columns:number,cores:number):HeatmapGrid {
  const [first,last]=dashWindowBounds(history.at,now,windowMs);
  const capacity=Math.min(columns,last-first)*cores;
  const sums=new Float32Array(capacity),counts=new Uint16Array(capacity),ends=new Float64Array(capacity);
  const occupied:number[]=[];
  const slots=new Int32Array(columns).fill(-1);
  const start=now-windowMs,bucket=windowMs/columns;
  let previousColumn=-1,offset=0;
  for(let i=first;i<last;i++){
    const at=history.at[i],column=Math.min(columns-1,Math.floor((at-start)/bucket));
    if(column!==previousColumn){
      slots[column]=occupied.length;offset=occupied.length*cores;occupied.push(column);previousColumn=column;
    }
    const row=history.frames[i];
    for(let core=0;core<cores;core++){
      const value=row[core];if(!Number.isFinite(value))continue;
      const cell=offset+core;
      counts[cell]++;ends[cell]=at;sums[cell]+=Math.max(0,Math.min(100,value));
    }
  }
  return {columns,cores,sums,counts,ends,occupied,slots};
}