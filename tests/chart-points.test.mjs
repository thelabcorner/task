import assert from "node:assert/strict";
import { test } from "node:test";
import { historyX } from "../src/lib/chart-points.ts";

test("partial resource histories anchor latest sample on the right", () => {
  assert.equal(historyX(0, 0, 90), 0);
  assert.equal(historyX(0, 1, 90), 90);
  assert.equal(historyX(0, 2, 89), 88);
  assert.equal(historyX(1, 2, 89), 89);
  assert.equal(historyX(0, 90, 89), 0);
  assert.equal(historyX(89, 90, 89), 89);
  assert.equal(historyX(89, 100, 89), 79);
  assert.equal(historyX(99, 100, 89), 89);
  assert.equal(historyX(-1, 50, 89), 0);
  assert.equal(historyX(100, 50, 89), 0);
});