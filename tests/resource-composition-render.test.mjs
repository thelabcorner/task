import { test } from "node:test";
import assert from "node:assert/strict";
import { coverLowerPaintSeam, prepareCompositionPaint } from "../src/lib/resource-composition-render.ts";

const origin=1_796_148_000_000;
const point=(index,values=[2,3,1,4],coverage=1,attributed=6)=>({
  time:origin+index*1000,sequence:index+1,values,
  total:10,attributed,coverage,mismatch:false,
});
const approx=(a,b)=>assert(Math.abs(a-b)<1e-8, String(a)+" != "+String(b));

test("raster seam overlap expands the lower screen edge without collapsing thin bands",()=>{
  assert.equal(coverLowerPaintSeam(400,300,1),399,
    "the lower edge must move upward by one pixel to cover the seam");
  assert.equal(coverLowerPaintSeam(400,300,0),400,
    "zero overlap preserves the exact lower boundary");
  assert.equal(coverLowerPaintSeam(300.2,300,1),300,
    "a thin band clamps at its upper edge instead of inverting");
  assert.equal(coverLowerPaintSeam(400,300,-1),400,
    "negative overlap cannot collapse or expand the band");
});

test("absolute paint computes native per-layer stack boundaries without reaggregating samples",()=>{
  const points=[point(0),point(1,[4,2,2,2]),point(2,[1,2,3,4])];
  const g=prepareCompositionPaint(points,[origin,origin+4000],4,3000,false);
  assert.deepEqual(g.runs,[{first:0,last:2}]);
  assert.deepEqual([...g.times],[origin,origin+1000,origin+2000]);
  assert.deepEqual(g.lowers.map(a=>[...a]),[
    [0,0,0],[2,4,1],[5,6,3],[6,8,6],
  ]);
  assert.deepEqual(g.uppers.map(a=>[...a]),[
    [2,4,1],[5,6,3],[6,8,6],[10,10,10],
  ]);
  assert.equal(g.uppers.at(-1)[2],10,"physical residual remains a distinct series");
});

test("relative paint never normalizes an unknown system residual into process percentages",()=>{
  const points=[point(0),point(1,[3,1,2,4]),point(2,[1,3,2,4])];
  const g=prepareCompositionPaint(points,[origin,origin+2000],4,3000,true);
  approx(g.uppers[0][0],100*2/6);
  approx(g.uppers[1][0],100*5/6);
  approx(g.uppers[2][0],100);
  approx(g.uppers[3][0],100);
  approx(g.lowers[3][2],100);
  assert.deepEqual(g.runs,[{first:0,last:2}]);
  assert.equal(g.lowers[0][1],0);
});

test("incomplete CPU provenance retains measured samples; only real 8s gaps break the whole stack",()=>{
  const points=[point(0),point(1),point(2,[2,3,1,4],.5),point(3),
    point(4),point(13),point(14),point(15,[2,3,1,4],0),point(16)];
  const g=prepareCompositionPaint(points,[origin,origin+20000],4,6000,false);
  assert.deepEqual(g.runs,[{first:0,last:4},{first:5,last:8}],
    "one unready process must not blank measurements from every other process");
  assert.equal(g.times[5],origin+13000);
});

test("a missing native generation breaks every layer even when timestamps are close",()=>{
  const points=[point(0),point(1),point(3),point(4)];
  const g=prepareCompositionPaint(points,[origin,origin+5000],4,6000,false);
  const expected=[{first:0,last:1},{first:2,last:3}];
  assert.deepEqual(g.runs,expected);
  for(const runs of g.runsByLayer)assert.deepEqual(runs,expected);
});

test("one selected CPU process without a baseline blanks only its layer, not known peers or system residual",()=>{
  const points=[point(0),point(1,[2,0,1,7],.75,3),point(2),point(3)];
  points[0].knownLayers=[true,true,true,true];
  points[1].knownLayers=[true,false,true,true];
  points[2].knownLayers=[true,true,true,true];
  points[3].knownLayers=[true,true,true,true];
  const g=prepareCompositionPaint(points,[origin,origin+3000],4,6000,false);
  assert.deepEqual(g.runs,[{first:0,last:3}]);
  assert.deepEqual(g.runsByLayer[0],[{first:0,last:3}]);
  assert.deepEqual(g.runsByLayer[1],[{first:2,last:3}],
    "never draw an unmeasured contributor as a legitimate 0% slice");
  assert.deepEqual(g.runsByLayer[2],[{first:0,last:3}]);
  assert.deepEqual(g.runsByLayer[3],[{first:0,last:3}]);
  assert.deepEqual(g.qualityEdgesByLayer[1],[{first:0,last:1},{first:1,last:2}],
    "the unknown process slice must be visibly marked on both adjacent observed intervals");
  assert.deepEqual(g.qualityEdgesByLayer[0],[],
    "a known lower contributor must not inherit another process's uncertainty hatch");
  assert.deepEqual(g.qualityEdgesByLayer[2],[],
    "a known upper contributor must not inherit another process's uncertainty hatch");
  assert.deepEqual(g.qualityEdgesByLayer[3],[{first:0,last:1},{first:1,last:2}],
    "the unassigned residual must identify partial roster coverage");
});

test("unready numeric payloads cannot move stack boundaries or break measured peers",()=>{
  const points=[point(0),point(1,[2,Number.NaN,1,7],.75,3),point(2)];
  for(const p of points)p.knownLayers=[true,true,true,true];
  points[1].knownLayers[1]=false;
  const g=prepareCompositionPaint(points,[origin,origin+2000],4,6000,false);
  assert.deepEqual(g.runs,[{first:0,last:2}]);
  assert.deepEqual(g.runsByLayer[1],[],
    "an unknown cell never becomes a measured zero-width process polygon");
  assert.equal(g.lowers[2][1],2,"the NaN payload is excluded from following-layer boundaries");
  assert.equal(g.uppers[3][1],10,"the measured residual still reaches the native total");
});

test("partial-coverage hatching never bridges a missing native generation",()=>{
  const points=[point(0),point(2,[2,0,1,7],.75,3),point(3)];
  points[1].knownLayers=[true,false,true,true];
  const g=prepareCompositionPaint(points,[origin,origin+3000],4,6000,false);
  assert.deepEqual(g.qualityEdgesByLayer[1],[{first:1,last:2}],
    "the sequence 1→3 loss must remain a true gap");
  assert.deepEqual(g.qualityEdgesByLayer[3],[{first:1,last:2}]);
});

test("permanently incomplete rosters still show observed CPU contributions",()=>{
  const points=[point(0,[3,0,1,6],.66,4),point(1,[4,0,2,4],.66,6),point(2,[5,0,1,4],.66,6)];
  for(const p of points)p.knownLayers=[true,false,true,true];
  const g=prepareCompositionPaint(points,[origin,origin+3000],4,6000,true);
  assert.deepEqual(g.runs,[{first:0,last:2}]);
  assert.deepEqual(g.runsByLayer[0],[{first:0,last:2}]);
  assert.deepEqual(g.runsByLayer[1],[]);
  assert.deepEqual(g.runsByLayer[2],[{first:0,last:2}]);
  assert.deepEqual(g.runsByLayer[3],[{first:0,last:2}]);
  approx(g.uppers[2][0],100);
  assert.equal(g.uppers[3][0],100,
    "relative share is only known CPU, never the unassigned system residual");
});

test("reused, backward, nonfinite timestamps and missing metric values cannot create bad polygons",()=>{
  const points=[
    point(0),point(1),
    {...point(2),time:origin+1000}, // duplicated clock
    point(3),{...point(4),time:NaN},point(5),point(6),
    point(7,[NaN,3,1,4]),point(8),point(9),
  ];
  const g=prepareCompositionPaint(points,[origin,origin+10000],4,6000,false);
  assert.deepEqual(g.runs,[
    {first:0,last:1},{first:2,last:3},{first:5,last:6},{first:8,last:9},
  ]);
  for(const layer of [...g.lowers,...g.uppers])for(const run of g.runs)
    for(let i=run.first;i<=run.last;i++)assert(Number.isFinite(layer[i]));
});

test("zero measured process total cannot create a fabricated 100% composition",()=>{
  const points=[point(0,[0,0,0,10],1,0),point(1,[0,0,0,10],1,0),
    point(2),point(3)];
  const g=prepareCompositionPaint(points,[origin,origin+4000],4,6000,true);
  assert.deepEqual(g.runs,[{first:2,last:3}]);
  const abs=prepareCompositionPaint(points,[origin,origin+4000],4,6000,false);
  assert.deepEqual(abs.runs,[{first:0,last:3}]);
  assert.equal(abs.uppers[3][0],10);
});

test("one sample is never silently stretched into a measured interval",()=>{
  const g=prepareCompositionPaint([point(0),point(9)], [origin,origin+10000],4,6000,false);
  assert.equal(g.runs.length,0);
  assert.equal(g.times.length,2);
  assert.deepEqual(prepareCompositionPaint([], [origin,origin+10000],4,6000,false).runs,[]);
});

test("all layers reuse the same true observation timeline instead of fabricating staggered peaks",()=>{
  const points=[point(0,[9,1,0,0],1,10),point(1,[0,10,0,0],1,10),
    point(2,[9,1,0,0],1,10)];
  const g=prepareCompositionPaint(points,[origin,origin+3000],4,6000,false);
  assert.deepEqual([...g.uppers[1]],[10,10,10]);
  assert.deepEqual([...g.uppers[0]],[9,0,9]);
  assert.deepEqual(g.runs,[{first:0,last:2}]);
  // Independently taking peak of each process would fabricate a 19-unit peak.
  assert(g.uppers[1].every(v=>v<=10));
});
