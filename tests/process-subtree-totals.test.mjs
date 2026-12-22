import test from "node:test";
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { buildProcessSubtreeTotals, withProcessSubtreeMetrics } from "../src/lib/process-subtree-totals.ts";
import { flattenProcessTree, includeAncestors } from "../src/lib/process-tree.ts";

const row = (pid, parentPid = null, startedAt = pid, cpu = 1, memory = 4096, cpuReady = true) =>
  ({ pid, parentPid, startedAt, cpu, memory, cpuReady, name: "p" + pid });

test("subtree includes entire parent-PID ancestry; collapsed/search have no influence", () => {
  const input = [row(1, null, 1, 1, 100), row(2, 1, 2, 2, 200),
    row(3, 2, 3, 3, 300), row(4, 1, 4, 4, 400), row(5, null, 5, 5, 500)];
  const totals = buildProcessSubtreeTotals(input);
  assert.deepEqual(totals.get(1), { cpu: 10, memory: 1000, processes: 4, unmeasuredCpu: 0 });
  assert.deepEqual(totals.get(2), { cpu: 5, memory: 500, processes: 2, unmeasuredCpu: 0 });
  assert.deepEqual(totals.get(5), { cpu: 5, memory: 500, processes: 1, unmeasuredCpu: 0 });
  const decorated = withProcessSubtreeMetrics(input);
  assert.equal(decorated[0].treeCpu, 10);
  assert.equal(decorated[0].treeMemory, 1000);
  assert.equal(input[0].treeCpu, undefined); // native row is never mutated.
});

test("does not fold reused/younger parent into a child's accounting", () => {
  const totals = buildProcessSubtreeTotals([
    row(10, null, 300, 9), row(11, 10, 200, 2),
  ]);
  assert.equal(totals.get(10).cpu, 9);
  assert.equal(totals.get(11).cpu, 2);
});

test("subsecond FILETIME prevents same-second recycled-parent false attribution", () => {
  const newer = { ...row(100, null, 200, 8), creationTicks: "133900000009000000" };
  const olderChild = { ...row(101, 100, 200, 2), creationTicks: "133900000001000000" };
  const laterChild = { ...row(102, 100, 200, 4), creationTicks: "133900000009000001" };
  const totals = buildProcessSubtreeTotals([newer, olderChild, laterChild]);
  assert.equal(totals.get(100).cpu, 12);
  assert.equal(totals.get(100).processes, 2);
  assert.equal(totals.get(101).cpu, 2);
});
test("broken and cyclic ancestry is bounded and sums each process at most once", () => {
  const totals = buildProcessSubtreeTotals([
    row(40, 50, 10, 4), row(50, 60, 10, 5), row(60, 40, 10, 6),
    row(80, 50, 11, 8), row(90, 99, 9, 9),
  ]);
  assert.equal(totals.get(40).cpu, 23); // deterministic smallest-PID cycle break
  assert.equal(totals.get(40).processes, 4);
  assert.equal(totals.get(90).cpu, 9);
  assert.deepEqual(flattenProcessTree([
    row(60, 40, 10, 6), row(50, 60, 10, 5), row(40, 50, 10, 4), row(80, 50, 11, 8),
  ], new Set()).map(node => [node.row.pid, node.depth]), [[40,0],[60,1],[50,2],[80,3]]);
  assert.deepEqual(includeAncestors([
    row(60, 40, 10, 6), row(50, 60, 10, 5), row(40, 50, 10, 4),
  ], [row(40, 50, 10, 4)]).map(node => node.pid), [40]);
  const reversed = buildProcessSubtreeTotals([
    row(90, 99, 9, 9), row(80, 50, 11, 8),
    row(60, 40, 10, 6), row(50, 60, 10, 5), row(40, 50, 10, 4),
  ]);
  assert.deepEqual([...totals], [...reversed].reverse()); // deterministic regardless of input order
});

test("unmeasured descendant rejects a misleading measured-zero aggregate", () => {
  const totals = buildProcessSubtreeTotals([
    row(1, null, 1, 0), row(2, 1, 2, 0, 4096, false), row(3, 1, 3, 5),
  ]);
  assert.equal(totals.get(1).cpu, null);
  assert.equal(totals.get(1).unmeasuredCpu, 1);
  assert.equal(totals.get(1).memory, 3 * 4096);
  assert.equal(totals.get(3).cpu, 5);
});

test("degraded resident-working-set fallback never invents additive private RAM", () => {
  const source = [row(1, null, 1, 10), row(2, 1, 2, 5)];
  const totals = buildProcessSubtreeTotals(source, false);
  assert.equal(totals.get(1).cpu, 15);
  assert.equal(totals.get(1).memory, null);
  assert.equal(withProcessSubtreeMetrics(source, false)[0].treeMemory, null);
});
test("invalid private memory makes its ancestor totals unavailable rather than silently adding zero", () => {
  const input = [
    row(1,null,1,2,500), row(2,1,2,3,100),
    row(3,2,3,4,NaN), row(4,1,4,5,200), row(5,null,5,6,700),
  ];
  const totals = buildProcessSubtreeTotals(input);
  assert.equal(totals.get(1).memory,null);
  assert.equal(totals.get(2).memory,null);
  assert.equal(totals.get(3).memory,null);
  assert.equal(totals.get(4).memory,200);
  assert.equal(totals.get(5).memory,700);
  assert.equal(totals.get(1).cpu,14);
  assert.equal(withProcessSubtreeMetrics(input)[0].treeMemory,null);
  for (const invalid of [-10,1.5,Infinity,Number.MAX_SAFE_INTEGER + 1,null]) {
    assert.equal(buildProcessSubtreeTotals([
      row(100,null,100,1,10),row(101,100,101,1,invalid),
    ]).get(100).memory,null,`invalid bytes: ${invalid}`);
  }
});

test("private memory subtotal overflows safe integer precision without fabricating an exact byte count", () => {
  const totals = buildProcessSubtreeTotals([
    row(10,null,1,1,Number.MAX_SAFE_INTEGER),row(11,10,2,1,1),
  ]);
  assert.equal(totals.get(10).memory,null);
  assert.equal(totals.get(11).memory,1);
  assert.equal(totals.get(10).processes,2);
  assert.equal(totals.get(10).cpu,2);
});
test("invalid memory propagates through deterministic cycle breaking without contaminating unrelated roots", () => {
  const cyclic=[
    row(40,50,10,4,100),
    row(50,60,10,5,NaN),
    row(60,40,10,6,300),
    row(80,50,11,8,400),
    row(90,null,11,9,900),
  ];
  for (const layout of [cyclic,[...cyclic].reverse()]) {
    const totals=buildProcessSubtreeTotals(layout);
    assert.equal(totals.get(40).memory,null);
    assert.equal(totals.get(60).memory,null);
    assert.equal(totals.get(50).memory,null);
    assert.equal(totals.get(80).memory,400);
    assert.equal(totals.get(90).memory,900);
    assert.equal(totals.get(40).cpu,23);
  }
});
test("finite child CPU values cannot overflow into an infinite displayed subtree percentage", () => {
  const totals = buildProcessSubtreeTotals([
    row(10,null,1,Number.MAX_VALUE,1),
    row(11,10,2,Number.MAX_VALUE,1),
  ]);
  assert.equal(totals.get(10).cpu,null);
  assert.equal(totals.get(11).cpu,Number.MAX_VALUE);
  assert.equal(totals.get(10).memory,2);
});
test("deterministic mixed-roster oracle preserves exact subtree counts and unavailable measurements", () => {
  let seed=0x91efca73;
  const next=() => {
    seed^=seed<<13;
    seed^=seed>>>17;
    seed^=seed<<5;
    return seed>>>0;
  };
  const input=Array.from({length:500},(_,i)=>{
    const parent=i>0 && next()%4!==0 ? 5000+(next()%i) : null;
    const cpu=i%23===0?NaN:i%19===0?0:(next()%400)/100;
    const memory=i%29===0?NaN:i%31===0?-1:next()%50_000;
    return row(5000+i,parent,i+1,cpu,memory,i%17!==0);
  });
  const children=new Map();
  for(const item of input) {
    if(item.parentPid===null)continue;
    const peers=children.get(item.parentPid)||[];
    peers.push(item);
    children.set(item.parentPid,peers);
  }
  const expected=new Map();
  for(const item of input){
    const stack=[item];
    let cpu=0,memory=0,unmeasuredCpu=0,unmeasuredMemory=false,processes=0;
    while(stack.length){
      const current=stack.pop();
      processes++;
      if(current.cpuReady===false||!Number.isFinite(current.cpu)||current.cpu<0)unmeasuredCpu++;
      else cpu+=current.cpu;
      if(!Number.isSafeInteger(current.memory)||current.memory<0)unmeasuredMemory=true;
      else memory+=current.memory;
      stack.push(...(children.get(current.pid)||[]));
    }
    expected.set(item.pid,{cpu:unmeasuredCpu?null:cpu,
      memory:unmeasuredMemory?null:memory,processes,unmeasuredCpu});
  }
  const reordered=[input,[...input].reverse(),
    [...input].sort((a,b)=>((a.pid*1709)%8191)-((b.pid*1709)%8191))];
  for(const version of reordered){
    const totals=buildProcessSubtreeTotals(version);
    for(const [pid,reference] of expected){
      const actual=totals.get(pid);
      assert.equal(actual.processes,reference.processes);
      assert.equal(actual.unmeasuredCpu,reference.unmeasuredCpu);
      assert.equal(actual.memory,reference.memory);
      if(reference.cpu===null)assert.equal(actual.cpu,null);
      else assert(Math.abs(actual.cpu-reference.cpu)<1e-9,`pid ${pid}`);
    }
  }
});
test("20,000-node chain is iterative, O(n), and preserves totals", () => {
  const n = 20_000;
  const rows = Array.from({ length: n }, (_, i) =>
    row(i + 10, i === 0 ? null : i + 9, i + 1, 0.001, 1024));
  const started = performance.now();
  const totals = buildProcessSubtreeTotals(rows);
  const elapsed = performance.now() - started;
  assert.equal(totals.get(10).processes, n);
  assert.equal(totals.get(10).memory, n * 1024);
  assert(Math.abs(totals.get(10).cpu - n * 0.001) < 1e-9);
  assert(elapsed < 2500, "20k subtree aggregation exceeded 2.5s: " + elapsed.toFixed(1));
  console.log("20k PID subtree aggregation " + elapsed.toFixed(2) + " ms");
});
