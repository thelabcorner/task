import assert from "node:assert/strict";
import { test } from "node:test";
import { clampColumnWidth, columnStyle, readColumnWidths } from "../src/lib/column-layout.ts";

test("process columns clamp dangerous or nonsensical widths", () => {
  assert.equal(clampColumnWidth("name", -1), 160);
  assert.equal(clampColumnWidth("name", 5000), 720);
  assert.equal(clampColumnWidth("pid", 5), 52);
  assert.equal(clampColumnWidth("cpu", 1000), 260);
  assert.equal(clampColumnWidth("cpu", 117.8), 118);
  assert.equal(clampColumnWidth("pid", NaN), 52);
});

test("column preferences reject malformed values and unknown fields", () => {
  assert.deepEqual(readColumnWidths("invalid"), {});
  assert.deepEqual(readColumnWidths("[]"), {});
  assert.deepEqual(readColumnWidths('{"name":205,"cpu":92,"memory":"12","pid":900,"fake":16}'), {
    name: 205, cpu: 92,
  });
  assert.deepEqual(readColumnWidths("x".repeat(4000)), {});
});

test("column CSS is restricted to known numerical pixel dimensions", () => {
  assert.deepEqual(columnStyle({ name: 360, pid: 82 }), {
    "--task-column-name": "360px",
    "--task-column-pid": "82px",
  });
});
