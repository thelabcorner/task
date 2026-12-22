import {test} from "node:test";
import assert from "node:assert/strict";
import {resolveProcessSubtree,visibleProcessBranch,treeTerminationOrder,subtreeParentKeys} from "../src/lib/process-tree-context.ts";
import {processKey} from "../src/lib/processes.ts";

const row=(pid,parentPid,created)=>({pid,parentPid,startedAt:created,creationTicks:String(created*10000000),name:"proc-"+pid});
const a=row(100,null,100),b=row(101,100,101),c=row(102,100,102);
const d=row(103,101,103),e=row(104,null,105),f=row(105,103,106);
const roster=[a,b,c,d,e,f];
const keys=rows=>rows.map(item=>processKey(item.row??item));

test("full native roster subtree resolves grandchildren hidden by search and collapse",()=>{
  const members=resolveProcessSubtree(roster,processKey(a));
  assert.deepEqual(keys(members),keys([a,b,d,f,c]));
  assert.deepEqual(members.map(x=>x.depth),[0,1,2,3,1]);
  assert.equal(keys(members).includes(processKey(e)),false);
  assert.deepEqual(subtreeParentKeys(members),keys([a,b,d]));
  assert.deepEqual(keys(treeTerminationOrder(members)),keys([c,f,d,b,a]));
});

test("visible-only branch is strictly bounded by preorder depth",()=>{
  const outline=[{row:e,depth:0},{row:a,depth:0},
    {row:b,depth:1},{row:d,depth:2},{row:f,depth:3},
    {row:c,depth:1},{row:row(106,null,106),depth:0}];
  assert.deepEqual(visibleProcessBranch(outline,processKey(a)),keys([a,b,d,f,c]));
  // A collapsed root hides its descendants from selection, but not from full-roster action.
  assert.deepEqual(visibleProcessBranch([{row:a,depth:0},{row:e,depth:0}],processKey(a)),
    [processKey(a)]);
  assert.deepEqual(visibleProcessBranch(outline,processKey(b)),keys([b,d,f]));
  assert.deepEqual(visibleProcessBranch(outline,"missing"),[]);
});

test("a younger reused parent PID cannot adopt older descendant",()=>{
  const younger=row(100,null,200);
  const olderChild=row(201,100,120);
  const members=resolveProcessSubtree([younger,olderChild],processKey(younger));
  assert.deepEqual(keys(members),keys([younger]));
  assert.deepEqual(resolveProcessSubtree([younger,olderChild],processKey(a)),[]);
});

test("native FILETIME creation mismatch and self-parent never create invalid descendants",()=>{
  const ancestor={...a,creationTicks:"9999999999999999"};
  const child={...b,creationTicks:"1000000000000000"};
  assert.deepEqual(keys(resolveProcessSubtree([ancestor,child],processKey(ancestor))),keys([ancestor]));
  const self={...row(777,777,777)};
  assert.deepEqual(keys(resolveProcessSubtree([self],processKey(self))),keys([self]));
});

test("20k-long chain remains iterative, yields each identity once, and ends root last",()=>{
  const n=20_000;
  const chain=Array.from({length:n},(_,i)=>row(i+1000,i?i+999:null,i+1));
  const start=performance.now();
  const members=resolveProcessSubtree(chain,processKey(chain[0]));
  assert.equal(members.length,n);
  assert.equal(members.at(-1).depth,n-1);
  const reversed=treeTerminationOrder(members);
  assert.equal(reversed[0],chain[n-1]);
  assert.equal(reversed.at(-1),chain[0]);
  assert.equal(new Set(keys(members)).size,n);
  assert(performance.now()-start<2500,"subtree resolution should remain linear");
});

test("native bulk termination consumes full tree child-first and does not follow restarted PID",async()=>{
  const {runBulkProcessAction}=await import("../src/lib/process-bulk-actions.ts");
  const members=resolveProcessSubtree(roster,processKey(a));
  const sent=[];
  const invokeNative=async(command,args)=>{
    sent.push([command,args.pid,args.creationTicks]);
    if(command==="get_process_identity"){
      if(args.pid===103)throw Error("original child PID has been reused");
      return args.creationTicks;
    }
    if(command==="terminate_process_exact")return undefined;
    throw Error("Unexpected "+command);
  };
  const report=await runBulkProcessAction(invokeNative,"terminate",treeTerminationOrder(members),undefined);
  assert.deepEqual([report.success,report.failed],[4,1]);
  const killed=sent.filter(row=>row[0]==="terminate_process_exact").map(row=>row[1]);
  assert.deepEqual(killed,[102,105,101,100],"root must terminate last despite child failure");
  assert.equal(killed.includes(103),false,"reused child PID is never targeted");
});
