import test from "node:test";
import assert from "node:assert/strict";
import {cpuHardwareSensors} from "../src/lib/cpu-hardware-sensors.ts";
test("CPU WMI sensors reject GPU, motherboard and unknown/nonfinite measurements",()=>{
  const list=[
    {id:"/amdcpu/0/temperature/0",parent:"/amdcpu/0",name:"CPU Package",kind:"Temperature",unit:"°C",value:60},
    {id:"/gpu/0/temperature/0",parent:"/gpu/0",name:"GPU",kind:"Temperature",unit:"°C",value:70},
    {id:"/lpc/nct/temperature/1",parent:"/lpc/nct",name:"CPU",kind:"Temperature",unit:"°C",value:59},
    {id:"/amdcpu/0/clock/0",parent:"/amdcpu/0",name:"Core Clock",kind:"Clock",unit:"MHz",value:4420},
    {id:"/amdcpu/0/power/0",parent:"/amdcpu/0",name:"Package Power",kind:"Power",unit:"W",value:74},
    {id:"/amdcpu/0/fan/0",parent:"/amdcpu/0",name:"CPU Fan",kind:"Fan",unit:"RPM",value:NaN},
    {id:"/amdcpu/0/temperature/0",parent:"/amdcpu/0",name:"Duplicate",kind:"Temperature",unit:"°C",value:62},
  ];
  const result=cpuHardwareSensors(list);
  assert.deepEqual(result.map(x=>x.kind),["Temperature","Power","Clock"]);
  assert.deepEqual(result.map(x=>x.value),[60,74,4420]);
  assert.equal(cpuHardwareSensors(list,0).length,0);
  assert.equal(cpuHardwareSensors(list,Infinity).length,0);
});
test("dozens of CPU thermometers cannot crowd out power and clocks",()=>{
  const many=Array.from({length:40},(_,i)=>({
    id:"/intelcpu/0/temperature/"+i,parent:"/intelcpu/0",
    name:"Core "+i,kind:"Temperature",unit:"°C",value:38+i,
  }));
  many.push(
    {id:"/intelcpu/0/power/0",parent:"/intelcpu/0",name:"Package",kind:"Power",unit:"W",value:64},
    {id:"/intelcpu/0/clock/0",parent:"/intelcpu/0",name:"Clock",kind:"Clock",unit:"MHz",value:4800},
  );
  const result=cpuHardwareSensors(many,12);
  assert.equal(result.filter(s=>s.kind==="Temperature").length,4);
  assert.equal(result.some(s=>s.kind==="Power"),true);
  assert.equal(result.some(s=>s.kind==="Clock"),true);
});
