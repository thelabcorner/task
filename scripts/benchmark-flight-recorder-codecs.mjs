/**
 * Synthetic, deterministic Flight Recorder codec comparison.
 * RESEARCH ONLY: these records are not user telemetry and numbers are not
 * projected production retention. No disk writes, native API calls, or uploads.
 * Usage: node scripts/benchmark-flight-recorder-codecs.mjs [frames=1200]
 */
import assert from "node:assert/strict";
import {performance} from "node:perf_hooks";
import {gzipSync,gunzipSync,brotliCompressSync,brotliDecompressSync,
  constants} from "node:zlib";
import {spawnSync} from "node:child_process";

const count=Math.max(100,Math.min(5000,Number(process.argv[2]??1200)||1200));
const beforeMem=process.memoryUsage().rss;
let state=0x3ade1234;
const random=()=>((state=Math.imul(1664525,state)+1013904223>>>0)/2**32);
const procDict=Array.from({length:128},(_,i)=>({
  pid:1000+i,startedAt:123400000+i*137,creationTicks:String(13370000000000+i*337),
  name:["chrome.exe","Code.exe","Teams.exe","explorer.exe","node.exe","task.exe","svchost.exe",
    "System","python.exe","Discord.exe","SearchHost.exe","NVIDIA Container.exe"][i%12],
}));
const sensors=Array.from({length:24},(_,i)=>({
 id:(i<6?"disk:"+i:i<10?"net:"+i:i<16?"ohm:/amdcpu/0/sensor/"+i:
  i<20?"gpu:"+i:"gpu:wddm:"+i),
 name:i<6?"Disk "+i+" · Active":i<10?"Interface "+i:
  i<16?"CPU Package / Core "+i+" · Temperature": "GPU "+i+" · Load",
 group:i<6?"Disk":i<10?"Network":i<16?"Hardware":"GPU",
 unit:i<6||i>=16?"%":i<10?"B/s":"°C",
 source:i<6?"Windows PDH":i<10?"Windows network counters":
  i<16?"OpenHardwareMonitor WMI":"NVIDIA NVML",
}));
const baseAt=1792010000000;
const frames=Array.from({length:count},(_,i)=>{
 const spikes=i%347>=330;
 const cpu=+(15+Math.sin(i/41)*8+(spikes?65:0)+random()*1.2).toFixed(4);
 const memory=12_000_000_000+Math.round(i*5000+Math.sin(i/21)*13000000);
 const leader=(idx)=>Array.from({length:8},(_,j)=>{
  const p=procDict[(j*7+Math.floor(i/40)+idx*13)%procDict.length];
  return {...p,cpu:+(1+(8-j)*2.3+random()*3).toFixed(2),
    memory:Math.round((800-j*70+Math.sin(i/35+j)*50)*1024*1024),
    ioBytesPerSec:Math.round((8-j)*10000+random()*20000)};
 });
 return {
  sequence:i+1,capturedAt:baseAt+i*900,capturedMonoMs:100000+i*900,
  cpu,memoryKind:"private",cpuUtilityPercent:cpu+2,
  usedMemory:memory,totalMemory:34359738368,processCount:192,
  durationMs:2,readBytesPerSec:spikes?30000000:100000,
  writtenBytesPerSec:spikes?13000000:80000,
  topCpu:leader(0),topMemory:leader(1),topIo:leader(2),
  evidence:sensors.map((s,j)=>({
    ...s,value:j<6?Math.round(10+spikes*75+random()*10):
    j<10?Math.round(10000+random()*50000):
    j<16?+(52+Math.sin(i/27+j)*5+random()).toFixed(1):
    Math.round(5+random()*15+(spikes?70:0)),
    sourceSequence:Math.floor(i/3),at:baseAt+Math.floor(i/3)*2700,
    monoAtMs:100000+Math.floor(i/3)*2700,
  })),
 };
});
const raw=Buffer.from(JSON.stringify(frames));
// Deliberately simple prototype normalization: dictionary process identities,
// sensor name+identity+unit+provider, arrays rather than verbose JSON objects.
const procIds=new Map(procDict.map((p,i)=>[p.pid,i]));
const packed={
 version:1,processes:procDict, sensors,
 frames:frames.map(f=>[
  f.sequence,f.capturedAt,f.capturedMonoMs,f.cpu,f.cpuUtilityPercent,
  f.usedMemory,f.totalMemory,f.processCount,f.durationMs,
  f.readBytesPerSec,f.writtenBytesPerSec,
  ...[f.topCpu,f.topMemory,f.topIo].map(list=>list.map(p=>[
    procIds.get(p.pid),p.cpu,p.memory,p.ioBytesPerSec])),
  f.evidence.map((s,j)=>[j,s.value,s.sourceSequence,s.monoAtMs]),
 ]),
};
const structured=Buffer.from(JSON.stringify(packed));
const MiB=1024*1024;
const rows=[];
function run(name,input,encode,decode){
 const start=performance.now();
 const zipped=encode(input);
 const encodeMs=performance.now()-start;
 const t=performance.now();
 const unzipped=decode(zipped);
 const decodeMs=performance.now()-t;
 assert(input.equals(unzipped),name+" must roundtrip exactly");
 rows.push({
  representation:input===raw?"Full frame JSON":"Dictionary + packed arrays",
  codec:name,
  inputMiB:+(input.length/MiB).toFixed(2),
  outputMiB:+(zipped.length/MiB).toFixed(3),
  ratio:+(input.length/zipped.length).toFixed(2),
  encodeMs:+encodeMs.toFixed(1),decodeMs:+decodeMs.toFixed(1),
 });
}
for(const input of [raw,structured]){
 run("gzip-1",input,b=>gzipSync(b,{level:1}),gunzipSync);
 run("gzip-6",input,b=>gzipSync(b,{level:6}),gunzipSync);
 run("brotli-4",input,b=>brotliCompressSync(b,{params:{
  [constants.BROTLI_PARAM_QUALITY]:4}}),brotliDecompressSync);
 // external zstd is optional; never download/install a binary for this test.
 const probe=spawnSync("zstd",["--version"],{encoding:"utf8",timeout:2000,windowsHide:true});
 if(probe.status===0){
  run("zstd-3",input,
   b=>{const out=spawnSync("zstd",["-3","-q","-c"],{
     input:b,maxBuffer:100*MiB,windowsHide:true});if(out.status!==0)throw new Error("zstd failed");return out.stdout;},
   b=>{const out=spawnSync("zstd",["-d","-q","-c"],{
     input:b,maxBuffer:100*MiB,windowsHide:true});if(out.status!==0)throw new Error("zstd decompress failed");return out.stdout;});
 }
}
// Seekability is the real archive constraint: a user will open a 30-second
// incident, not decompress the entire 20-minute or seven-day recording.
// This uses independently decodable 60-frame (~54-second) chunks and records
// total compressed bytes plus aggregate codec work, NOT filesystem latency.
const chunkResults=[];
function chunkBenchmark(label,chunks,encode,decode){
 const start=performance.now();
 const zipped=chunks.map(encode);
 const compressMs=performance.now()-start;
 const begun=performance.now();
 zipped.forEach((buf,i)=>assert(buf.length&&decode(buf).equals(chunks[i])));
 const decompressMs=performance.now()-begun;
 const outputBytes=zipped.reduce((total,b)=>total+b.length,0);
 const rawBytes=chunks.reduce((total,b)=>total+b.length,0);
 chunkResults.push({format:label,chunks:chunks.length,
   inputMiB:+(rawBytes/MiB).toFixed(2),
   outputMiB:+(outputBytes/MiB).toFixed(3),
   ratio:+(rawBytes/outputBytes).toFixed(2),
   compressionMs:+compressMs.toFixed(1),
   decompressMs:+decompressMs.toFixed(1),
   largestCompressedChunkKiB:+(Math.max(...zipped.map(b=>b.length))/1024).toFixed(2)});
}
const rawChunks=[],structuredChunks=[];
for(let i=0;i<count;i+=60){
 rawChunks.push(Buffer.from(JSON.stringify(frames.slice(i,i+60))));
 structuredChunks.push(Buffer.from(JSON.stringify({
  version:1,processes:procDict,sensors,frames:packed.frames.slice(i,i+60)})));
}
for(const [name,chunks] of [["Frame JSON",rawChunks],["Dictionary arrays",structuredChunks]]){
 chunkBenchmark(name+" / gzip-1",chunks,b=>gzipSync(b,{level:1}),gunzipSync);
 chunkBenchmark(name+" / brotli-4",chunks,
  b=>brotliCompressSync(b,{params:{[constants.BROTLI_PARAM_QUALITY]:4}}),
  brotliDecompressSync);
}
console.log(JSON.stringify({dataset:"deterministic synthetic; NOT observed Task production data",
 frames:count,processLeaderboards:3,leadersPerBoard:8,evidencePerFrame:24,
 rawBytes:raw.length,structuredBytes:structured.length,
 rssChangeMiB:+((process.memoryUsage().rss-beforeMem)/MiB).toFixed(1),
 zstdAvailable:rows.some(r=>r.codec==="zstd-3"),results:rows,
 independentlySeekable60FrameBlocks:chunkResults},null,2));