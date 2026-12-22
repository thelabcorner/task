import assert from "node:assert/strict";
import {test} from "node:test";
import {diskTitle,diskLetters,matchingMountedVolumes} from "../src/lib/disk-display.ts";
import {volumeSeriesKey,volumeTransfer,extractVolumeMetric} from "../src/lib/disk-volume-history.ts";
import {busiestGpuEngine,appendWddmHistory} from "../src/lib/wddm-gpu-history.ts";
import {sanitizeWorkspace,DEFAULT_WORKSPACE} from "../src/lib/workspace-preferences.ts";

const disk={instance:"0 E: G: H:",diskIndex:0,model:"Samsung SSD 860 EVO 2TB",
  volumeLetters:["E:","G:","H:"],volumeMappingSource:"windows-ioctl"};
test("one physical disk exposes all three drive letters without splitting device activity",()=>{
  assert.equal(diskTitle(disk),"Disk 0 (E: G: H:)");
  assert.deepEqual(diskLetters(disk),["E:","G:","H:"]);
  assert.equal(diskTitle({...disk,volumeLetters:[],volumeMappingSource:"windows-ioctl"}),"Disk 0");
  const volumes=[
    {mountPoint:"E:\\",name:"Data",totalBytes:2e9,usedBytes:1e9},
    {mountPoint:"H:\\",name:"Backups",totalBytes:2e9,usedBytes:1e9},
    {mountPoint:"C:\\",name:"System",totalBytes:2e9,usedBytes:1e9},
  ];
  assert.deepEqual(matchingMountedVolumes(disk,volumes).map(x=>x.mountPoint),["E:\\","H:\\"]);
});
test("volume usage is measured, percentages are never summed and partial rates remain unavailable",()=>{
  const a={letter:"E:",readBytesPerSec:12,writeBytesPerSec:20,activePercent:7.3};
  const b={letter:"G:",readBytesPerSec:null,writeBytesPerSec:5,activePercent:null};
  assert.equal(extractVolumeMetric(a,"active"),7.3);
  assert.equal(extractVolumeMetric(a,"transfer"),32);
  assert.equal(volumeTransfer(b),null);
  assert.equal(extractVolumeMetric(b,"active"),null);
  assert.equal(extractVolumeMetric(b,"write"),5);
  assert.notEqual(volumeSeriesKey("0 E: G: H:","E:","active"),volumeSeriesKey("0 E: G: H:","H:","active"));
});
test("GPU overall fallback is busiest node, never sum or average of distinct engines",()=>{
  const adapter={id:"adapter0",engines:[
    {index:0,kind:"3D",utilizationPercent:60},
    {index:1,kind:"Copy",utilizationPercent:45},
    {index:2,kind:"VideoDecode",utilizationPercent:10},
  ], dedicatedUsedBytes:0,sharedUsedBytes:0,committedBytes:0};
  assert.equal(busiestGpuEngine(adapter),60);
  assert.equal(busiestGpuEngine({...adapter,engines:[]}),null);
  const snapshot={capturedAt:1_500_000,adapters:[adapter]};
  const recorded=appendWddmHistory({},snapshot);
  assert.deepEqual(recorded["wddm:overall-proxy:adapter0"],[60]);
  assert.deepEqual(recorded["time:wddm:adapter0"],[1_500_000]);
  const missing=appendWddmHistory(recorded,{capturedAt:1_501_000,adapters:[{...adapter,engines:[]}]});
  assert(Number.isNaN(missing["wddm:overall-proxy:adapter0"][1]));
});
test("disk and GPU graph layouts persist with enum validation",()=>{
  const restored=sanitizeWorkspace({...DEFAULT_WORKSPACE,
    diskLayout:"volumes",diskVolumeMetric:"transfer",gpuNvmlLayout:"engines",
    gpuWddmLayout:"overall"});
  assert.equal(restored.diskLayout,"volumes");
  assert.equal(restored.diskVolumeMetric,"transfer");
  assert.equal(restored.gpuNvmlLayout,"engines");
  assert.equal(restored.gpuWddmLayout,"overall");
  const invalid=sanitizeWorkspace({...restored,diskLayout:"not-real",gpuNvmlLayout:"bogus"});
  assert.equal(invalid.diskLayout,"overall");
  assert.equal(invalid.gpuNvmlLayout,"overall");
});
