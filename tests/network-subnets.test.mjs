import test from "node:test";
import assert from "node:assert/strict";
import { cidrSubnetMask,formatSubnetMasks } from "../src/lib/network-subnets.ts";
test("CIDR subnet masks respect network byte ordering",()=>{
  assert.equal(cidrSubnetMask("10.0.0.1/0"),"0.0.0.0");
  assert.equal(cidrSubnetMask("192.168.50.20/24"),"255.255.255.0");
  assert.equal(cidrSubnetMask("10.0.0.1/31"),"255.255.255.254");
  assert.equal(cidrSubnetMask("10.0.0.1/32"),"255.255.255.255");
  assert.equal(cidrSubnetMask("10.0.0.1/33"),null);
  assert.equal(cidrSubnetMask("10.0.0.1/"),null);
  assert.equal(cidrSubnetMask("10.0.0.1/abc"),null);
});
test("multiple local IPv4 interfaces retain IP-mask association",()=>{
  assert.equal(formatSubnetMasks(["10.0.0.4/24","172.16.0.20/16"]),
    "10.0.0.4 → 255.255.255.0 · 172.16.0.20 → 255.255.0.0");
  assert.equal(formatSubnetMasks([]),null);
});
