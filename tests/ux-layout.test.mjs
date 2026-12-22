import assert from "node:assert/strict";
import { test } from "node:test";
import {
  clampInspectorWidth, readInspectorWidth, shouldOverlayInspector,
  DEFAULT_INSPECTOR_WIDTH, MIN_INSPECTOR_WIDTH, MAX_INSPECTOR_WIDTH,
} from "../src/lib/layout-preferences.ts";

test("inspector sizing clamps user/pointer inputs to sensible desktop bounds", () => {
  assert.equal(clampInspectorWidth(120), MIN_INSPECTOR_WIDTH);
  assert.equal(clampInspectorWidth(999), MAX_INSPECTOR_WIDTH);
  assert.equal(clampInspectorWidth(300.51), 301);
  assert.equal(clampInspectorWidth(300.49), 300);
  assert.equal(clampInspectorWidth(NaN), DEFAULT_INSPECTOR_WIDTH);
  assert.equal(clampInspectorWidth(Infinity), DEFAULT_INSPECTOR_WIDTH);
  assert.equal(clampInspectorWidth(-Infinity), DEFAULT_INSPECTOR_WIDTH);
});

test("inspector overlay preserves the Processes table at narrow widths", () => {
  assert.equal(shouldOverlayInspector(1000, 266), true);
  assert.equal(shouldOverlayInspector(1160, 266), false);
  assert.equal(shouldOverlayInspector(1160, 460), true);
  assert.equal(shouldOverlayInspector(1300, 460), false);
  assert.equal(shouldOverlayInspector(800, 218), true);
  assert.equal(shouldOverlayInspector(1440, 266), false);
  assert.equal(shouldOverlayInspector(NaN, 266), false);
});
test("inspector sizing restores valid preferences and handles corrupted storage", () => {
  const storage = value => ({ getItem: () => value });
  assert.equal(readInspectorWidth(storage("352")), 352);
  assert.equal(readInspectorWidth(storage("99999")), MAX_INSPECTOR_WIDTH);
  assert.equal(readInspectorWidth(storage("-1")), MIN_INSPECTOR_WIDTH);
  assert.equal(readInspectorWidth(storage("not-a-number")), DEFAULT_INSPECTOR_WIDTH);
  assert.equal(readInspectorWidth(storage(null)), DEFAULT_INSPECTOR_WIDTH);
  assert.equal(readInspectorWidth({ getItem: () => { throw Error("Denied"); } }), DEFAULT_INSPECTOR_WIDTH);
});
