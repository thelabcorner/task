import assert from "node:assert/strict";
import {test} from "node:test";
import {cpuTileCornerRadius,cpuTileLayout,cpuTileRect,hitCpuTile} from "../src/lib/cpu-tile-layout.ts";
import {elapsedSampleLabel} from "../src/lib/performance-elapsed.ts";
import {paintTrendInk,trendArrivalProgress,TREND_ARRIVAL_MS} from "../src/lib/trend-ink.ts";

test("24 CPUs fill the full 900×520 chart area as a 5×5 matrix",()=>{
  const layout=cpuTileLayout(24,900,520);
  assert.equal(layout.columns,5);
  assert.equal(layout.rows,5);
  assert(Math.abs(layout.width-900)<1e-7);
  assert(Math.abs(layout.height-520)<1e-7);
  assert(layout.cellWidth>170&&layout.cellWidth<180);
  assert(layout.cellHeight>95&&layout.cellHeight<105);
  for(let i=0;i<24;i++){
    const rect=cpuTileRect(layout,i);
    assert.equal(rect.width,layout.cellWidth);
    assert.equal(rect.height,layout.cellHeight);
    assert(rect.x>=0&&rect.x+rect.width<=900);
    assert(rect.y>=0&&rect.y+rect.height<=layout.height);
    assert.equal(hitCpuTile(layout,rect.x+5,rect.y+5,24)?.index,i);
    assert.equal(hitCpuTile(layout,rect.x+rect.width+2,rect.y+5,24),null,
      "Gutters are noninteractive and clearly separate CPUs");
  }
  assert.equal(hitCpuTile(layout,cpuTileRect(layout,24).x+5,
    cpuTileRect(layout,24).y+5,24),null,
    "A 25th matrix slot must not invent another logical processor");
});
test("grid is fluid in BOTH axes, preserving NxN topology at every viewport size",()=>{
  for(const count of [1,2,3,4,6,8,12,16,24,25,32,48,64,128,256]){
    for(const width of [320,480,680,900,1200]){
      for(const height of [350,520,800]){
        const grid=cpuTileLayout(count,width,height);
        assert.equal(grid.columns,Math.ceil(Math.sqrt(count)));
        assert.equal(grid.rows,grid.columns);
        assert(grid.cellWidth>0&&grid.cellHeight>=62);
        assert(Math.abs(grid.width-width)<1e-6,
          "No unused horizontal space, max-width cap or horizontal overflow");
        assert(grid.height>=height-1e-6);
        const usableHeight=(height-2*grid.inset-(grid.rows-1)*grid.gap)/grid.rows;
        if(usableHeight>=62)
          assert(Math.abs(grid.height-height)<1e-6,
            "Matrix must fill the exact available vertical area");
        for(let i of [0,Math.floor(count/2),count-1]){
          const cell=cpuTileRect(grid,i);
          assert.equal(cell.width,grid.cellWidth);
          assert.equal(cell.height,grid.cellHeight);
          assert(cell.x+cell.width<=width+1e-6);
        }
        assert.equal(hitCpuTile(grid,-1,10,count),null);
        assert.equal(hitCpuTile(grid,10,grid.height+1,count),null);
      }
    }
  }
});
test("resizing the chart reflows the same 5×5 matrix in width and height",()=>{
  const short=cpuTileLayout(24,780,390);
  const wide=cpuTileLayout(24,1260,390);
  const tall=cpuTileLayout(24,780,650);
  assert(wide.cellWidth>short.cellWidth*1.5,
    "Wider viewport must give each CPU proportionally more width");
  assert.equal(wide.cellHeight,short.cellHeight,
    "Changing width must not arbitrarily force a fixed card aspect ratio");
  assert(tall.cellHeight>short.cellHeight*1.5,
    "Taller viewport must give each CPU proportionally more height");
  assert.equal(tall.cellWidth,short.cellWidth);
  assert.deepEqual([short.rows,wide.rows,tall.rows],[5,5,5]);
});
test("narrow container never creates horizontal overflow, even with many CPUs",()=>{
  for(const count of [24,256,1024]){
    for(const width of [1,16,80,220]){
      const grid=cpuTileLayout(count,width,400);
      assert(grid.cellWidth>0);
      assert(grid.width<=width+1e-7);
      const final=cpuTileRect(grid,count-1);
      assert(final.x+final.width<=width+1e-7);
    }
  }
});
test("frameless processor/GPU matrix consumes available width and height without an inset frame",()=>{
  for(const count of [1,4,14,24,25,128]){
    for(const [width,height] of [[480,420],[1060,560],[1500,750]]){
      const layout=cpuTileLayout(count,width,height,4,0);
      assert.equal(layout.inset,0);
      assert.equal(layout.offsetX,0);
      assert(Math.abs(layout.width-width)<1e-6);
      assert(layout.height>=height-1e-6);
      const first=cpuTileRect(layout,0);
      const last=cpuTileRect(layout,count-1);
      assert.equal(first.x,0);
      assert.equal(first.y,0);
      assert(last.x+last.width<=width+1e-6);
      assert(last.y+last.height<=layout.height+1e-6);
      assert.equal(hitCpuTile(layout,first.x+1,first.y+1,count)?.index,0);
    }
  }
  assert.equal(cpuTileLayout(24,900,520).inset,4,
    "existing API retains its legacy inset unless explicitly switched to frameless");
});
test("CPU Canvas instruments use restrained corners that remain valid at dense scales",()=>{
  assert.equal(cpuTileCornerRadius(180,100),6);
  assert.equal(cpuTileCornerRadius(70,62),6);
  assert.equal(cpuTileCornerRadius(12,10),2.5);
  assert.equal(cpuTileCornerRadius(2,1),.25);
  assert.equal(cpuTileCornerRadius(0,100),0);
  assert.equal(cpuTileCornerRadius(-8,100),0);
  assert.equal(cpuTileCornerRadius(NaN,100),0);
  assert.equal(cpuTileCornerRadius(10,Infinity),0);
  const dense=cpuTileLayout(256,320,350);
  assert(cpuTileCornerRadius(dense.cellWidth-1,dense.cellHeight-1)<=6);
  assert(cpuTileCornerRadius(dense.cellWidth-1,dense.cellHeight-1)>0);
});
test("elapsed timestamps reflect actual time, never samples times guessed cadence",()=>{
  const now=10_000_000;
  assert.equal(elapsedSampleLabel(now-5_000,now),"5s ago");
  assert.equal(elapsedSampleLabel(now-5_250,now),"5.3s ago");
  assert.equal(elapsedSampleLabel(now-53_000,now),"53s ago");
  assert.equal(elapsedSampleLabel(now-65_000,now),"1m 5s ago");
  assert.equal(elapsedSampleLabel(now-3_665_000,now),"1h 1m ago");
  assert.equal(elapsedSampleLabel(now,now),"just now");
  assert.equal(elapsedSampleLabel(undefined,now),"Time unavailable");
  assert.equal(elapsedSampleLabel(NaN,now),"Time unavailable");
});
function mockCanvas(){
  const events=[];
  const ctx={strokeStyle:"",fillStyle:"",globalAlpha:1,lineWidth:1,
    lineJoin:"",lineCap:"",
    save:()=>events.push(["save"]),restore:()=>events.push(["restore"]),
    clearRect:(...args)=>events.push(["clearRect",...args]),
    beginPath:()=>events.push(["beginPath"]),moveTo:(...args)=>events.push(["moveTo",...args]),
    lineTo:(...args)=>events.push(["lineTo",...args]),
    closePath:()=>events.push(["closePath"]),
    stroke:()=>events.push(["stroke",ctx.globalAlpha,ctx.lineWidth]),
    fill:()=>events.push(["fill",ctx.globalAlpha]),
    arc:(...args)=>events.push(["arc",...args])};
  return {ctx,events};
}
test("the shared header and rail painter has identical baseline, stroke, endpoint and ripple",()=>{
  const measurements=[
    {x:70,y:10,sourceIndex:3},{x:46,y:15,sourceIndex:2},
    {x:24,y:30,sourceIndex:1},{x:2,y:27,sourceIndex:0},
  ];
  const a=mockCanvas(),b=mockCanvas();
  paintTrendInk(a.ctx,measurements,72,48,"#5588aa",.37);
  paintTrendInk(b.ctx,measurements,72,48,"#5588aa",.37);
  assert.deepEqual(a.events,b.events);
  assert(a.events.some(event=>event[0]==="arc"&&event[3]===1.7));
  assert(a.events.some(event=>event[0]==="arc"&&event[3]>2.5));
  assert(a.events.some(event=>event[0]==="stroke"&&event[1]===.09));
  assert(a.events.some(event=>event[0]==="fill"&&event[1]===.15));
  assert.equal(a.events.at(-1)[0],"restore");
});
test("arrival easing is bounded and respects reduced-motion bypass",()=>{
  assert.equal(trendArrivalProgress(-1),0);
  assert.equal(trendArrivalProgress(0),0);
  assert.equal(trendArrivalProgress(TREND_ARRIVAL_MS),1);
  assert.equal(trendArrivalProgress(TREND_ARRIVAL_MS*2),1);
  assert.equal(trendArrivalProgress(NaN),1);
  assert(trendArrivalProgress(250)>.5);
});
