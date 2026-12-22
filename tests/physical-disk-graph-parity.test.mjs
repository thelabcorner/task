import assert from "node:assert/strict";
import {test} from "node:test";
import {appendPhysicalDiskGraphSample as append} from "../src/lib/physical-disk-graph-parity.ts";

const disk=(activePercent,readBytesPerSec,writeBytesPerSec,instance="0")=>
  ({instance,activePercent,readBytesPerSec,writeBytesPerSec});
const stamp=i=>1_790_000_000_000+i*1_000;

test("missing disk active time never becomes transfer bandwidth disguised as percent",()=>{
  const measured=append({},disk(null,50_000_000,30_000_000),stamp(1));
  assert(Number.isNaN(measured["disk:0"][0]));
  assert.deepEqual(measured["disk:read:0"],[50_000_000]);
  assert.deepEqual(measured["disk:write:0"],[30_000_000]);
  assert.deepEqual(measured["time:disk:0"],[stamp(1)]);
  assert.equal(measured["disk:0"].includes(80_000_000),false);
});
test("0% disk active is a genuine measurement, distinct from missing values",()=>{
  const first=append({},disk(0,0,0),stamp(1));
  const later=append(first,disk(null,0,1),stamp(2));
  assert.deepEqual(first["disk:0"],[0]);
  assert.equal(later["disk:0"][0],0);
  assert(Number.isNaN(later["disk:0"][1]));
});
test("partially unavailable rates remain gaps even when disk activity is valid",()=>{
  const result=append({},disk(42,null,200_000),stamp(1));
  assert.deepEqual(result["disk:0"],[42]);
  assert(Number.isNaN(result["disk:read:0"][0]));
  assert.deepEqual(result["disk:write:0"],[200_000]);
});
test("missing initial disk evidence is not fabricated; later counter outages are explicit gaps",()=>{
  const initial=append({},disk(null,null,null),stamp(1));
  assert.deepEqual(initial,{});
  const observed=append(initial,disk(25,null,null),stamp(2));
  const missing=append(observed,disk(null,null,null),stamp(3));
  assert.deepEqual(missing["time:disk:0"],[stamp(2),stamp(3)]);
  assert.equal(missing["disk:0"][0],25);
  assert(Number.isNaN(missing["disk:0"][1]));
  assert(Number.isNaN(missing["disk:read:0"][1]));
  assert(Number.isNaN(missing["disk:write:0"][1]));
});
test("duplicate or backward native source times do not duplicate live graph samples",()=>{
  const first=append({},disk(20,100,200),stamp(2));
  assert.deepEqual(append(first,disk(99,999,999),stamp(2)),first);
  assert.deepEqual(append(first,disk(99,999,999),stamp(1)),first);
  const later=append(first,disk(35,400,500),stamp(3));
  assert.deepEqual(later["disk:0"],[20,35]);
  assert.deepEqual(later["time:disk:0"],[stamp(2),stamp(3)]);
});
test("physical disks retain independent timestamps and identities",()=>{
  const first=append({},disk(20,1,2,"0"),stamp(1));
  const second=append(first,disk(35,3,4,"1"),stamp(2));
  assert.deepEqual(second["disk:0"],[20]);
  assert.deepEqual(second["disk:1"],[35]);
  assert.deepEqual(second["time:disk:0"],[stamp(1)]);
  assert.deepEqual(second["time:disk:1"],[stamp(2)]);
});
test("capacity and sample validation are bounded, preserving a 90-point native ring",()=>{
  let prior={};
  for (let i=1;i<=100;i++) prior=append(prior,disk(i%100,i,2*i),stamp(i));
  assert.equal(prior["disk:0"].length,90);
  assert.equal(prior["time:disk:0"][0],stamp(11));
  for(const bad of [0,-1,1.5,999]) assert.throws(()=>append({},disk(1,1,1),stamp(1),bad),RangeError);
  assert.deepEqual(append({},disk(1,1,1),NaN),{});
  assert.deepEqual(append({},disk(1,1,1),"invalid"),{});
  assert.deepEqual(append({},disk(1,1,1,"\u0000evil"),stamp(1)),{});
});
test("malformed numeric counters cannot silently fabricate zero measurements",()=>{
  const result=append({},disk(-2,Infinity,100),stamp(1));
  assert(Number.isNaN(result["disk:0"][0]));
  assert(Number.isNaN(result["disk:read:0"][0]));
  assert.deepEqual(result["disk:write:0"],[100]);
});
