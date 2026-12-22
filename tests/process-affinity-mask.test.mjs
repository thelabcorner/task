import assert from "node:assert/strict";
import {test} from "node:test";
import {parseAffinityMask,formatAffinityMask,availableAffinityCpus,
  toggleAffinityCpu} from "../src/lib/process-affinity-mask.ts";
test("exact 64-bit Windows affinity survives JS without Number loss",()=>{
  assert.equal(parseAffinityMask("0x8000000000000001"),0x8000000000000001n);
  assert.equal(formatAffinityMask(0x8000000000000001n),"0x8000000000000001");
  assert.deepEqual(availableAffinityCpus("0x8000000000000001"),[0,63]);
});
test("unavailable CPUs cannot be selected, and at least one remains",()=>{
  assert.throws(()=>toggleAffinityCpu("0x1","0x1",0),/at least one/i);
  assert.throws(()=>toggleAffinityCpu("0x1","0x1",23),/not available/i);
  assert.throws(()=>toggleAffinityCpu("0x1","0x3",64),/Invalid/);
  assert.throws(()=>parseAffinityMask("134379700000000000"),/Invalid/);
});
test("toggling CPU 63 does not truncate via JS 32-bit bitwise arithmetic",()=>{
  const both=toggleAffinityCpu("0x1","0x8000000000000001",63);
  assert.equal(both,"0x8000000000000001");
  assert.equal(toggleAffinityCpu(both,"0x8000000000000001",63),"0x1");
  assert.throws(()=>formatAffinityMask(1n<<64n),/outside/);
});
