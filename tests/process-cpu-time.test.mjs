import assert from "node:assert/strict";
import {test} from "node:test";
import {formatProcessCpuTime} from "../src/lib/process-cpu-time.ts";
import {compareRows} from "../src/lib/processes.ts";
test("CPU Time is total CPU execution, may exceed uptime and never wraps after 24h",()=>{
  assert.equal(formatProcessCpuTime(0),"00:00:00");
  assert.equal(formatProcessCpuTime(999),"00:00:00");
  assert.equal(formatProcessCpuTime(3600010),"01:00:00");
  assert.equal(formatProcessCpuTime(27*3600000+2*60000+34125),"27:02:34");
  assert.equal(formatProcessCpuTime(1000*3600000),"1000:00:00");
});
test("unavailable accumulated CPU time is not zero",()=>{
  for(const input of [null,undefined,-1,NaN,Infinity]) assert.equal(formatProcessCpuTime(input),"—");
});
test("accumulated CPU time sorting keeps missing measurements last in both directions",()=>{
  const row=(pid,cpuTimeMs)=>({pid,startedAt:1000,cpuTimeMs,
    name:"app.exe",executable:null,cpu:0,memory:0});
  const a=row(1,null),b=row(2,0),c=row(3,4000),d=row(4,NaN);
  assert(compareRows(a,b,"cpuTimeMs",false)>0);
  assert(compareRows(a,b,"cpuTimeMs",true)>0);
  assert(compareRows(b,c,"cpuTimeMs",false)<0);
  assert(compareRows(b,c,"cpuTimeMs",true)>0);
  assert(compareRows(d,c,"cpuTimeMs",true)>0);
});
