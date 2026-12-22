import assert from "node:assert/strict";
import {test} from "node:test";
import {
  historicalDeviceEvidence as hydrate,
  mergeHistoricalDeviceEvidence as merge,
} from "../src/lib/native-evidence-hydration.ts";

const at = (sequence)=>1_790_000_000_000+sequence*1000;
const evidence = (id,group,unit,value,sequence,source)=>({
  id,group,unit,value,at:at(sequence),sourceSequence:sequence,source,
});
const frame=(sequence,entries)=>({sequence,capturedAt:at(sequence),evidence:entries});
const disk=(sequence,value,id="disk:0")=>
  evidence(id,"Disk","%",value,sequence,"Windows PDH");
const net=(sequence,value,id="net:Ethernet")=>
  evidence(id,"Network","B/s",value,sequence,"Windows network counters");

test("historical disk/network graphs hydrate before view starts without a second sampler",()=>{
  const frames=[
    frame(1,[disk(1,42),net(1,500)]),
    frame(2,[disk(1,42),net(1,500)]),
    frame(3,[disk(2,67),net(2,1600)]),
  ];
  const history=hydrate(frames);
  assert.deepEqual(history["disk:0"],[42,67]);
  assert.deepEqual(history["time:disk:0"],[at(1),at(2)]);
  assert.deepEqual(history["net:Ethernet"],[500,1600]);
  assert.deepEqual(history["time:net:Ethernet"],[at(1),at(2)]);
});

test("independent source generation deduplicates across many primary process ticks",()=>{
  const frames=Array.from({length:100},(_,i)=>frame(i+1,[disk(Math.floor(i/5)+1,i)]));
  const history=hydrate(frames);
  assert.equal(history["disk:0"].length,20);
  assert.equal(history["time:disk:0"].length,20);
  assert.deepEqual(history["disk:0"].slice(0,3),[0,5,10]);
});

test("source units never silently collide, 0% is valid but missing is not zero",()=>{
  const restarted=[
    frame(1,[disk(1,28)]),
    frame(2,[disk(2,40)]),
    frame(3,[disk(1,28)]),
    frame(4,[{...disk(1,82),at:at(4)}]),
  ];
  assert.deepEqual(hydrate(restarted)["disk:0"],[28,40,82],
    "A source clock reset must not erase a genuinely new acquisition");
  const records=[
    frame(1,[evidence("disk:1","Disk","B/s",5000,1,"Windows PDH")]),
    frame(2,[disk(2,0,"disk:1")]),
    frame(3,[]),
    frame(4,[disk(4,37,"disk:1")]),
    frame(5,[evidence("disk:1","Disk","B/s",20,5,"Windows PDH")]),
  ];
  const result=hydrate(records);
  assert.deepEqual(result["disk:1"],[0,37]);
  assert.deepEqual(result["time:disk:1"],[at(2),at(4)]);
});

test("WDDM proxy and Nvidia vendor load retain distinct provenance and indexing",()=>{
  const records=[
    frame(1,[
      evidence("gpu:wddm:adapter-guid","GPU","%",55,1,"Windows WDDM"),
      evidence("gpu:gpu-uuid-xyz","GPU","%",74,1,"NVIDIA NVML"),
      evidence("gpu:gpu-uuid-xyz","GPU","°C",86,1,"NVIDIA NVML"),
    ]),
    frame(2,[
      evidence("gpu:wddm:adapter-guid","GPU","%",63,2,"Windows WDDM"),
      evidence("gpu:gpu-uuid-xyz","GPU","%",80,2,"NVIDIA NVML"),
    ]),
  ];
  const mapped=hydrate(records,[{index:2,uuid:"gpu-uuid-xyz"}]);
  assert.deepEqual(mapped["wddm:overall-proxy:adapter-guid"],[55,63]);
  assert.deepEqual(mapped["time:wddm:adapter-guid"],[at(1),at(2)]);
  assert.deepEqual(mapped["gpu:2"],[74,80]);
  assert.deepEqual(mapped["time:gpu:2"],[at(1),at(2)]);
  const unmapped=hydrate(records);
  assert.equal(unmapped["gpu:2"],undefined,"Unknown GPU identity must not be guessed");
});

test("malformed/nonfinite/untrusted evidence never reaches a performance graph",()=>{
  const entries=[
    evidence("disk:0","Disk","%",Number.NaN,1,"Windows PDH"),
    evidence("disk:0","Disk","%",-12,2,"Windows PDH"),
    evidence("net:test","Network","B/s",Infinity,3,"Windows network counters"),
    evidence("disk:0","Disk","percent",18,4,"Windows PDH"),
    evidence("gpu:uuid","Hardware","%",25,5,"NVIDIA NVML"),
    evidence("disk:\u0000unsafe","Disk","%",5,6,"Windows PDH"),
    evidence("disk:0","Disk","%",27,7,"Windows PDH"),
  ];
  const result=hydrate([frame(1,entries)]);
  assert.deepEqual(result["disk:0"],[27]);
  assert.equal(result["net:test"],undefined);
  assert.equal(result["gpu:uuid"],undefined);
});

test("bounded 90-point history is chronological by source timestamps",()=>{
  const frames=Array.from({length:360},(_,i)=>frame(360-i,[disk(360-i,(360-i)%100)]));
  const result=hydrate(frames);
  assert.equal(result["disk:0"].length,90);
  assert.equal(result["time:disk:0"][0],at(271));
  assert.equal(result["time:disk:0"].at(-1),at(360));
});

test("delayed historical replay merges with live samples without dropping real points",()=>{
  const replay=hydrate([
    frame(1,[disk(1,0),net(1,50)]),
    frame(2,[disk(2,10),net(2,100)]),
    frame(3,[disk(3,20),net(3,200)]),
  ]);
  const live={
    "disk:0":[99,35], "time:disk:0":[at(3),at(4)],
    "net:Ethernet":[250], "time:net:Ethernet":[at(4)],
    "disk:write:0":[100,500],
  };
  const result=merge(replay,live);
  assert.deepEqual(result["disk:0"],[0,10,99,35]);
  assert.deepEqual(result["time:disk:0"],[at(1),at(2),at(3),at(4)]);
  assert.deepEqual(result["net:Ethernet"],[50,100,200,250]);
  assert.equal(result["disk:write:0"].length,4);
  assert(Number.isNaN(result["disk:write:0"][0]));
  assert(Number.isNaN(result["disk:write:0"][1]));
  assert.deepEqual(result["disk:write:0"].slice(2),[100,500],
    "Live transfer values align to their actual source clock, not pre-visit history");
  assert.deepEqual(result["time:disk:0"],result["time:disk:0"].slice());
  assert.equal(Object.values(result).some(x=>x.length>90),false);
});

test("duplicate native replay and live same timestamp never doubles points",()=>{
  const replay=hydrate([frame(1,[disk(1,44)])]);
  const live={"disk:0":[77],"time:disk:0":[at(1)]};
  for(let i=0;i<10;i++){
    const result=merge(replay,live);
    assert.deepEqual(result["disk:0"],[77]);
    assert.deepEqual(result["time:disk:0"],[at(1)]);
  }
});

test("disk read/write rates use the union clock with honest unavailable gaps before first view",()=>{
  const recorded=hydrate([frame(1,[disk(1,20)]),frame(2,[disk(2,40)]),frame(3,[disk(3,60)])]);
  const live={
    "disk:0":[60,70], "time:disk:0":[at(3),at(4)],
    "disk:read:0":[2_000,4_000], "disk:write:0":[300,500],
  };
  const result=merge(recorded,live);
  assert.deepEqual(result["time:disk:0"],[at(1),at(2),at(3),at(4)]);
  assert.deepEqual(result["disk:0"],[20,40,60,70]);
  assert.equal(result["disk:read:0"].length,4);
  assert(Number.isNaN(result["disk:read:0"][0]));
  assert(Number.isNaN(result["disk:read:0"][1]));
  assert.deepEqual(result["disk:read:0"].slice(2),[2_000,4_000]);
  assert.deepEqual(result["disk:write:0"].slice(2),[300,500]);
  for(const key of ["disk:0","disk:read:0","disk:write:0"])
    assert.equal(result[key].length,result["time:disk:0"].length);
});

test("network directional rates keep actual receive/send source clocks, not recorded aggregate positions",()=>{
  const recorded=hydrate([frame(1,[net(1,100)]),frame(2,[net(2,200)])]);
  const live={
    "net:Ethernet":[350,450],"time:net:Ethernet":[at(3),at(4)],
    "net:receive:Ethernet":[150,200],"net:send:Ethernet":[200,250],
  };
  const result=merge(recorded,live);
  assert.deepEqual(result["time:net:Ethernet"],[at(1),at(2),at(3),at(4)]);
  assert.deepEqual(result["net:Ethernet"],[100,200,350,450]);
  assert(Number.isNaN(result["net:receive:Ethernet"][0]));
  assert(Number.isNaN(result["net:receive:Ethernet"][1]));
  assert.deepEqual(result["net:receive:Ethernet"].slice(2),[150,200]);
  assert.deepEqual(result["net:send:Ethernet"].slice(2),[200,250]);
});

test("native recorded disk transfer direction fills graphs on the FIRST Performance visit",()=>{
  const recorded=[
    frame(1,[
      disk(1,10),
      evidence("disk:read:0","Disk","B/s",120_000,1,"Windows PDH read"),
      evidence("disk:write:0","Disk","B/s",25_000,1,"Windows PDH write"),
    ]),
    frame(2,[
      disk(2,30),
      evidence("disk:read:0","Disk","B/s",240_000,2,"Windows PDH read"),
      evidence("disk:write:0","Disk","B/s",50_000,2,"Windows PDH write"),
    ]),
  ];
  const replay=hydrate(recorded);
  assert.deepEqual(replay["time:disk:0"],[at(1),at(2)]);
  assert.deepEqual(replay["disk:0"],[10,30]);
  assert.deepEqual(replay["disk:read:0"],[120_000,240_000]);
  assert.deepEqual(replay["disk:write:0"],[25_000,50_000]);
  const merged=merge(replay,{});
  assert.deepEqual(merged["disk:read:0"],[120_000,240_000]);
  assert.deepEqual(merged["disk:write:0"],[25_000,50_000]);
  assert.equal(merged["time:disk:0"].length,merged["disk:read:0"].length);
});

test("recorded network receive/send measurements and combined traffic share source timestamps",()=>{
  const recorded=[
    frame(1,[
      net(1,300),
      evidence("net:receive:Ethernet","Network","B/s",200,1,"Windows network receive counters"),
      evidence("net:send:Ethernet","Network","B/s",100,1,"Windows network send counters"),
    ]),
    frame(2,[
      net(2,500),
      evidence("net:receive:Ethernet","Network","B/s",350,2,"Windows network receive counters"),
      evidence("net:send:Ethernet","Network","B/s",150,2,"Windows network send counters"),
    ]),
  ];
  const replay=hydrate(recorded);
  assert.deepEqual(replay["net:Ethernet"],[300,500]);
  assert.deepEqual(replay["net:receive:Ethernet"],[200,350]);
  assert.deepEqual(replay["net:send:Ethernet"],[100,150]);
  assert.deepEqual(replay["time:net:Ethernet"],[at(1),at(2)]);
  assert.deepEqual(merge(replay,{})["net:send:Ethernet"],[100,150]);
});

test("adapter names that look like directional keys cannot silently claim another adapter's history",()=>{
  const namedReceive=net(1,1_000,"net:receive:Ethernet");
  const actualReceive=evidence("net:receive:Ethernet","Network","B/s",220,2,
    "Windows network receive counters");
  const realEthernet=net(2,330,"net:Ethernet");
  const normal=hydrate([frame(1,[namedReceive])]);
  assert.deepEqual(normal["time:net:receive:Ethernet"],[at(1)],
    "User-assigned adapter name is preserved when not ambiguous");
  const collisions=hydrate([frame(1,[namedReceive]),frame(2,[actualReceive,realEthernet])]);
  assert.equal(collisions["net:receive:Ethernet"],undefined,
    "Conflicting resource clocks must fail closed rather than merge unrelated adapters");
  assert.deepEqual(collisions["net:Ethernet"],[330],
    "Unambiguous independent native network evidence remains available");
});

test("a physical disk instance name resembling read channel never receives a different disk's throughput",()=>{
  const strange=disk(1,80,"disk:read:0");
  const trueRead=evidence("disk:read:0","Disk","B/s",900,2,"Windows PDH read");
  const history=hydrate([frame(1,[strange]),frame(2,[trueRead,disk(2,20)])]);
  assert.equal(history["disk:read:0"],undefined);
  assert.deepEqual(history["disk:0"],[20]);
});

test("partial directional source captures form honest gaps without changing active% units",()=>{
  const recorded=[
    frame(1,[disk(1,45),
      evidence("disk:read:0","Disk","B/s",100,1,"Windows PDH read")]),
    frame(2,[disk(2,65),
      evidence("disk:write:0","Disk","B/s",200,2,"Windows PDH write")]),
  ];
  const hydrated=hydrate(recorded);
  assert.deepEqual(hydrated["disk:0"],[45,65]);
  assert.equal(hydrated["disk:read:0"][0],100);
  assert(Number.isNaN(hydrated["disk:read:0"][1]));
  assert(Number.isNaN(hydrated["disk:write:0"][0]));
  assert.equal(hydrated["disk:write:0"][1],200);
  const merged=merge(hydrated,{
    "disk:0":[Number.NaN,70],"time:disk:0":[at(1),at(3)],
    "disk:read:0":[Number.NaN,300],"disk:write:0":[Number.NaN,400],
  });
  assert.deepEqual(merged["disk:0"],[45,65,70]);
  assert.deepEqual(merged["disk:read:0"].filter(Number.isFinite),[100,300]);
  assert.deepEqual(merged["disk:write:0"].filter(Number.isFinite),[200,400]);
});

test("missing directional readings are gaps, not invented zero or swapped clock data",()=>{
  const replay=hydrate([frame(1,[disk(1,22)])]);
  const live={
    "disk:0":[80,90],"time:disk:0":[at(2),at(3)],
    "disk:read:0":[25,Number.NaN],
    "disk:write:0":[Number.NaN,75],
  };
  const result=merge(replay,live);
  assert.deepEqual(result["time:disk:0"],[at(1),at(2),at(3)]);
  assert(Number.isNaN(result["disk:read:0"][0]));
  assert.equal(result["disk:read:0"][1],25);
  assert(Number.isNaN(result["disk:read:0"][2]));
  assert(Number.isNaN(result["disk:write:0"][1]));
  assert.equal(result["disk:write:0"][2],75);
});

test("shorter live channel is tail-aligned; unrelated series are never rewritten",()=>{
  const replay=hydrate([frame(1,[disk(1,22)])]);
  const live={
    "disk:0":[40,50,60],"time:disk:0":[at(2),at(3),at(4)],
    "disk:read:0":[2_000],
    "logical-disk:0:C:read":[8,9],
  };
  const result=merge(replay,live);
  assert.deepEqual(result["time:disk:0"],[at(1),at(2),at(3),at(4)]);
  assert(Number.isNaN(result["disk:read:0"][0]));
  assert(Number.isNaN(result["disk:read:0"][1]));
  assert(Number.isNaN(result["disk:read:0"][2]));
  assert.equal(result["disk:read:0"][3],2_000);
  assert.deepEqual(result["logical-disk:0:C:read"],[8,9],
    "Mounted-volume metrics retain their own independent clock and cadence");
});

test("capacity evicts oldest timestamps and every multi-channel disk series remains aligned",()=>{
  const historical=hydrate(Array.from({length:90},(_,i)=>frame(i+1,[disk(i+1,i)])));
  const live=Object.fromEntries([
    ["disk:0",Array.from({length:30},(_,i)=>i+90)],
    ["disk:read:0",Array.from({length:30},(_,i)=>i+1_000)],
    ["disk:write:0",Array.from({length:30},(_,i)=>i+2_000)],
    ["time:disk:0",Array.from({length:30},(_,i)=>at(i+91))],
  ]);
  const result=merge(historical,live);
  assert.equal(result["time:disk:0"].length,90);
  assert.equal(result["time:disk:0"][0],at(31));
  assert.equal(result["time:disk:0"].at(-1),at(120));
  for(const key of ["disk:0","disk:read:0","disk:write:0"])
    assert.equal(result[key].length,90);
  assert(Number.isNaN(result["disk:read:0"][0]));
  assert.equal(result["disk:read:0"].at(-1),1_029);
});

test("bounds and no synthetic empty series",()=>{
  const measured=hydrate([frame(1,[disk(1,62)])]);
  const missing={"disk:0":[Number.NaN,Number.NaN],
    "time:disk:0":[at(1),at(2)]};
  const retained=merge(measured,missing);
  assert.equal(retained["disk:0"][0],62,
    "Missing live point must not erase actual recorded evidence");
  assert(Number.isNaN(retained["disk:0"][1]),
    "No invented zero for a new unavailable timestamp");
  assert.deepEqual(hydrate([]),{});
  assert.throws(()=>hydrate([],[],0),RangeError);
  assert.throws(()=>merge({}, {}, 999),RangeError);
  const result=hydrate([frame(1,[])]);
  assert.deepEqual(result,{});
});

test("read-only native replay will not confuse foreign data providers with Windows disk or network counters",()=>{
  const records=[
    frame(1,[
      {...disk(1,25),source:"NVIDIA NVML"},
      {...net(1,32),source:"Windows PDH"},
    ]),
    frame(2,[disk(2,50),net(2,100)]),
  ];
  const output=hydrate(records);
  assert.deepEqual(output["disk:0"],[50]);
  assert.deepEqual(output["net:Ethernet"],[100]);
});

test("two collector generations with the same capture time never double-count a physical observation",()=>{
  const first=disk(1,42);
  const repeated={...disk(2,99),at:first.at};
  const record=hydrate([frame(1,[first]),frame(2,[repeated]),frame(3,[disk(3,60)])]);
  assert.deepEqual(record["disk:0"],[42,60]);
  assert.deepEqual(record["time:disk:0"],[at(1),at(3)]);
});

test("old NVML index-only history cannot be attributed to a different GPU after device reorder",()=>{
  const records=[frame(1,[evidence("gpu:0","GPU","%",84,1,"NVIDIA NVML")])];
  const result=hydrate(records,[{index:0,uuid:null}]);
  assert.equal(result["gpu:0"],undefined,
    "An NVML index alone cannot prove the same physical GPU across a history replay");
  const withUuid=hydrate([frame(2,[
    evidence("gpu:uuid-stable","GPU","%",51,2,"NVIDIA NVML")])],
    [{index:3,uuid:"uuid-stable"}]);
  assert.deepEqual(withUuid["gpu:3"],[51],
    "A stable GPU UUID must survive enumeration reordering");
});
