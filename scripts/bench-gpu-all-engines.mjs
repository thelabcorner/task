/**
 * Node-side model budget only. This is NOT WebView2 frame-time certification.
 * Measures per-observation history alignment + inventory enumeration + chart
 * point extraction for every observed GPU engine (14 / stressed 128).
 * node scripts/bench-gpu-all-engines.mjs
 */
import {performance} from "node:perf_hooks";
import {appendWddmHistory,engineNodeInventory,engineNodeHistoryKey} from "../src/lib/wddm-gpu-history.ts";
import {timeWindowPoints} from "../src/lib/performance-timeline.ts";
import {cpuTileLayout,cpuTileRect} from "../src/lib/cpu-tile-layout.ts";
const quantile=(values,q)=>values[Math.min(values.length-1,Math.floor(values.length*q))];
function bench(count,iterations=600){
  const engines=Array.from({length:count},(_,index)=>({
    index,kind:index===0?"3D":index===1?"VideoDecode":
      index===2?"VideoEncode":index%2===0?"Copy":"Compute",
    utilizationPercent:index===0?23:(index*17)%31,
  }));
  const adapter={
    id:"luid_0x00000000_0x000130CB_phys_0",
    luid:"0x00000000_0x000130CB",physicalIndex:0,
    name:"NVIDIA GeForce RTX 2060",engines,
    dedicatedUsedBytes:4000000000,sharedUsedBytes:800000000,
    committedBytes:5200000000,dedicatedCapacityBytes:6000000000,sharedCapacityBytes:64000000000,
  };
  let history={};
  for(let i=0;i<90;i++)
    history=appendWddmHistory(history,{capturedAt:100000+i*1500,adapters:[adapter]});
  const timings=[];
  let checksum=0;
  for(let i=0;i<iterations+40;i++){
    const now=250000+i*1500,started=performance.now();
    history=appendWddmHistory(history,{capturedAt:now,adapters:[adapter]});
    const inventory=engineNodeInventory(adapter,history);
    const layout=cpuTileLayout(inventory.length,1060,560);
    const times=history["time:wddm:"+adapter.id];
    for(let j=0;j<inventory.length;j++){
      const slot=cpuTileRect(layout,j);
      const points=timeWindowPoints(
        history[engineNodeHistoryKey(adapter.id,inventory[j])],
        times,Math.max(1,slot.width-16),90000);
      checksum+=points.length;
    }
    const elapsed=performance.now()-started;
    if(i>=40)timings.push(elapsed);
  }
  timings.sort((a,b)=>a-b);
  return {engines:count,iterations,p50Ms:+quantile(timings,.5).toFixed(3),
    p95Ms:+quantile(timings,.95).toFixed(3),
    p99Ms:+quantile(timings,.99).toFixed(3),
    maxMs:+timings.at(-1).toFixed(3),
    checksum,method:"Node history + inventory + trace generation; excludes DOM/Canvas/WebView2"};
}
console.log(JSON.stringify([bench(14),bench(128)],null,2));
