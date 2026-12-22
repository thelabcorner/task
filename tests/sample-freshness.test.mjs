import { test } from "node:test";
import assert from "node:assert/strict";
import { isSampleDelayed } from "../src/lib/sample-freshness.ts";

test("freshness respects the normal 1-second polling cadence", () => {
  assert.equal(isSampleDelayed(10000, 8000, 1000), false);
  assert.equal(isSampleDelayed(12000, 8000, 1000), true);
});
test("an intentional 5-second refresh interval does not cause false-stale warnings", () => {
  assert.equal(isSampleDelayed(15500, 10500, 5000), false);
  assert.equal(isSampleDelayed(21501, 10500, 5000), true);
});
test("no sample and clock reset are not reported as stale", () => {
  assert.equal(isSampleDelayed(1000, undefined, 1000), false);
  assert.equal(isSampleDelayed(1000, 2000, 1000), false);
  assert.equal(isSampleDelayed(5000, 1, Number.NaN), true);
});
