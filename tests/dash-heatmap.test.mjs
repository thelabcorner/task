import assert from "node:assert/strict";
import {test} from "node:test";
import {buildHeatmapGrid} from "../src/lib/dash-heatmap.ts";

function reference(history,now,windowMs,columns,cores){
  const sums=new Float32Array(columns*cores),counts=new Uint16Array(columns*cores),ends=new Float64Array(columns*cores);
  const start=now-windowMs,bucket=windowMs/columns;
  for(let i=0;i<history.at.length;i++){
    const at=history.at[i];if(at<start||at>now)continue;
    const offset=Math.min(columns-1,Math.floor((at-start)/bucket))*cores;
    for(let core=0;core<cores;core++){
      const value=history.frames[i][core];if(!Number.isFinite(value))continue;
      const cell=offset+core;counts[cell]++;ends[cell]=at;sums[cell]+=Math.max(0,Math.min(100,value));
    }
  }
  return {sums,counts,ends};
}
function expand(grid,key){
  const values=new grid[key].constructor(grid.columns*grid.cores);
  for(let i=0;i<grid.occupied.length;i++)values.set(grid[key].subarray(i*grid.cores,(i+1)*grid.cores),grid.occupied[i]*grid.cores);
  return values;
}
test("packed columns equal the original aggregation across resize, gaps, replacement and topology",()=>{
  let history={at:[],frames:[]};
  for(let i=0;i<1000;i++){
    history.at.push(i*900);history.frames.push(Array.from({length:24},(_,k)=>(i+k)%17===0?NaN:(i*k)%113/1.1));
  }
  for(let n=0;n<80;n++){
    const now=899100+n*1000,columns=n%7===0?77:317,cores=n%9===0?16:24,windowMs=n%3===0?60000:900000;
    if(n%4===0){history={at:[...history.at.slice(1),now],frames:[...history.frames.slice(1),Array(24).fill(n)]};}
    if(n===35){const frames=history.frames.slice();frames[500]=Array(24).fill(99);history={...history,frames};}
    const actual=buildHeatmapGrid(history,now,windowMs,columns,cores),expected=reference(history,now,windowMs,columns,cores);
    for(const key of ["sums","counts","ends"])assert.deepEqual(expand(actual,key),expected[key],`${key} frame ${n}`);
  }
});
test("future timestamps and missing samples remain empty; an old grid is never mutated",()=>{
  const history={at:[100,200,300,400],frames:[[1,NaN],[3,5],[NaN,8],[99,99]]};
  const prior=buildHeatmapGrid(history,300,200,2,2);
  const saved=prior.sums.slice();
  const next=buildHeatmapGrid(history,400,200,2,2);
  assert.deepEqual(prior.sums,saved);assert.deepEqual(expand(next,"sums"),reference(history,400,200,2,2).sums);
  assert.equal(prior.ends[2],200);assert.equal(prior.ends[3],300);
});
test("sparse startup allocates only observed cells and maps empty columns to -1",()=>{
  const grid=buildHeatmapGrid({at:[100,200],frames:[[1,2],[3,4]]},200,60000,317,2);
  assert.equal(grid.sums.length,4);assert.equal(grid.slots[0],-1);assert.equal(grid.occupied.length,1);
  assert.deepEqual(expand(grid,"sums"),reference({at:[100,200],frames:[[1,2],[3,4]]},200,60000,317,2).sums);
});