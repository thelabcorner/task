import test from "node:test";
import assert from "node:assert/strict";
import {pruneMissingDiskHistories} from "../src/lib/performance-history-pruning.ts";
import {volumeSeriesKey} from "../src/lib/disk-volume-history.ts";

test("disk histories drop departed devices without touching other providers",()=>{
  const live=volumeSeriesKey("disk 0","C:","read");
  const dead=volumeSeriesKey("disk 1","F:","write");
  const history={
    [live]:[10],
    [dead]:[20],
    "disk:disk 0":[14],
    "disk:read:disk 1":[12],
    "time:disk:disk 1":[1000],
    "wddm:3D:GPU0":[92],
    "net:Ethernet":[1024],
  };
  pruneMissingDiskHistories(history,[{
    instance:"disk 0",volumeLetters:["C:"],volumes:[],
  }]);
  assert.equal(history[live]?.[0],10);
  assert.equal(history[dead],undefined);
  assert.equal(history["disk:read:disk 1"],undefined);
  assert.equal(history["time:disk:disk 1"],undefined);
  assert.deepEqual(history["wddm:3D:GPU0"],[92]);
  assert.deepEqual(history["net:Ethernet"],[1024]);
});

test("native volume details are authoritative even if volumeLetters is incomplete",()=>{
  const key=volumeSeriesKey("0 C:","D:","transfer");
  const history={[key]:[123]};
  pruneMissingDiskHistories(history,[{
    instance:"0 C:",volumeLetters:[],volumes:[{letter:"D:"}],
  }]);
  assert.deepEqual(history[key],[123]);
});

test("large collections prune without scanning every device for each series",()=>{
  const disks=Array.from({length:64},(_,n)=>({
    instance:"disk "+n,volumeLetters:["C:","D:","E:"],
  }));
  const history={};
  for(const disk of disks)for(const letter of disk.volumeLetters)
    for(const kind of ["read","write","transfer","active"])
      history[volumeSeriesKey(disk.instance,letter,kind)]=[1,2,3];
  history[volumeSeriesKey("departed","J:","active")]=[10];
  pruneMissingDiskHistories(history,disks);
  assert.equal(Object.keys(history).length,64*3*4);
});