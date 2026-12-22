import {test} from "node:test";
import assert from "node:assert/strict";
import {coreDistribution,busiestProcesses} from "../src/lib/cpu-insights.ts";

test("per-logical CPU diagnostic excludes missing/invalid readings instead of zero-filling",()=>{
  const x=coreDistribution([10,90,NaN,45,Infinity,-8,150,80]);
  assert.deepEqual(x.cores.map(c=>c.index),[0,1,3,7]);
  assert.equal(x.hottest?.index,1);
  assert.equal(x.coolest?.index,0);
  assert.equal(x.spread,80);
  assert.equal(x.above80,2);
  assert.equal(x.measured,4);
  assert.equal(x.unavailable,4);
  assert.equal(x.average,(10+90+45+80)/4);
  assert.equal(coreDistribution([]).average,null);
  assert.equal(coreDistribution(null).spread,null);
});

test("bounded rank does not sort or mutate snapshot rows and skips unmeasured CPU",()=>{
  const rows=Array.from({length:20000},(_,i)=>({
    pid:1000+i,cpu:i%103===0?NaN:i%97,mem:1,cpuReady:i%71?true:false,
  }));
  const previous=[...rows];
  const best=busiestProcesses(rows,5);
  assert.equal(best.length,5);
  assert(best.every(row=>Number.isFinite(row.cpu)&&row.cpuReady===true));
  assert(best.every((row,i)=>i===0||row.cpu<=best[i-1].cpu));
  assert.deepEqual(rows,previous);
  assert.equal(busiestProcesses(rows,-1).length,0);
  assert.equal(busiestProcesses(rows,Infinity).length,0);
});
