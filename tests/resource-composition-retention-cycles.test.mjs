import {test} from "node:test";
import assert from "node:assert/strict";
import {groupExactMembers,stats,summarize} from "../scripts/composition-retention-cycles.mjs";

const MiB=1024*1024;
const sample={
  totalPrivateBytes:26*MiB,totalWorkingSetBytes:15*MiB,
  members:[
    {pid:40,birthFiletime:"134400000000000010",privateBytes:8*MiB,workingSetBytes:5*MiB},
    {pid:40,birthFiletime:"134400000000000020",privateBytes:6*MiB,workingSetBytes:4*MiB},
    {pid:99,birthFiletime:"134400000000000100",privateBytes:12*MiB,workingSetBytes:6*MiB},
  ],
};

test("role attribution preserves exact PID+FILETIME; recycled PID cannot inherit GPU ownership",()=>{
  const roles=new Map([
    ["40/134400000000000010","gpu-process"],
    ["99/134400000000000100","renderer"],
  ]);
  const grouped=groupExactMembers(sample,roles);
  assert.equal(grouped["gpu-process"].privateMiB,8);
  assert.equal(grouped.renderer.privateMiB,12);
  assert.equal(grouped.unknown.privateMiB,6);
  assert.equal(grouped["gpu-process"].count,1);
  assert.equal(grouped.unknown.count,1);
});

test("native member byte totals must reconcile before reporting any role medians",()=>{
  const roles=new Map();
  assert.throws(()=>groupExactMembers({...sample,totalPrivateBytes:25*MiB},roles),
    /Process-private total/);
  assert.throws(()=>groupExactMembers({...sample,totalWorkingSetBytes:14*MiB},roles),
    /Working-set total/);
});

test("unclassified GPU and missing roles never silently become measured zero",()=>{
  const rows=[
    {privateMiB:100,workingSetMiB:90,cpuPct:null,handles:2,threads:3,
      rejected:0,roles:{renderer:{privateMiB:30},unknown: {privateMiB:9}}},
    {privateMiB:105,workingSetMiB:95,cpuPct:0.2,handles:3,threads:3,
      rejected:1,roles:{"gpu-process":{privateMiB:15,workingSetMiB:5},
        "unknown-webview2":{privateMiB:12}}},
  ];
  const s=summarize(rows);
  assert.deepEqual(s.rendererPrivateMiB,{count:1,p50:30,p95:30,max:30});
  assert.deepEqual(s.gpuProcessPrivateMiB,{count:1,p50:15,p95:15,max:15});
  assert.deepEqual(s.unknownWebViewPrivateMiB,{count:2,p50:0,p95:0,max:12});
  assert.deepEqual(s.unclassifiedPrivateMiB,{count:2,p50:0,p95:0,max:9});
  assert.equal(s.rejected,1);
  assert.deepEqual(stats([undefined,NaN,null,0,1,100]),
    {count:3,p50:1,p95:1,max:100});
});