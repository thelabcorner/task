import assert from "node:assert/strict";
import { test } from "node:test";
import { heatAlpha } from "../src/lib/resource-heat.ts";

test("resource heat maps activity monotonically without replacing numerical data", () => {
  assert.equal(heatAlpha(0, 100), 0);
  assert.equal(heatAlpha(-1, 100), 0);
  assert.equal(heatAlpha(50, 0), 0);
  assert.equal(heatAlpha(NaN, 30), 0);
  assert.equal(heatAlpha(Infinity, 30), 0);
  assert.equal(heatAlpha(1, Infinity), 0);
  assert(heatAlpha(1, 100) < heatAlpha(10, 100));
  assert(heatAlpha(10, 100) < heatAlpha(100, 100));
  assert.equal(heatAlpha(100, 100), 0.315);
  assert(heatAlpha(1000000, 1) <= 0.36);
});