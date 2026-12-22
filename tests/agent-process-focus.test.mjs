import { test } from "node:test";
import { strict as assert } from "node:assert";
import { createRequire } from "node:module";

// Frontend TypeScript source is compiled by the project's native TS test loader.
// Keep fixture data minimal: the resolver only reads PID and exact creationTicks.
const require = createRequire(import.meta.url);
const { resolveAgentProcessFocus } = require("../src/lib/agent-process-focus.ts");

const focus = {
  requestId: 42, view: "processes",
  minimumSequence: 100, focus: { pid: 950, creationTicks: "133777788899900001" },
};
const row = { pid: 950, creationTicks: "133777788899900001", name: "genuine.exe" };

test("agent focus waits for a native generation at least as fresh as its authorization", () => {
  assert.equal(resolveAgentProcessFocus(focus, null).state, "waiting");
  assert.equal(resolveAgentProcessFocus(focus, { sequence: 99, rows: [row] }).state, "waiting");
  assert.deepEqual(resolveAgentProcessFocus(focus, { sequence: 100, rows: [row] }),
    { state: "found", row });
});

test("agent focus never resolves a recycled PID or an imprecise FILETIME identity", () => {
  assert.equal(resolveAgentProcessFocus(focus, {
    sequence: 101, rows: [{ ...row, creationTicks: "133777788899900002" }],
  }).state, "not_found");
  assert.equal(resolveAgentProcessFocus({ ...focus, focus: { ...focus.focus, creationTicks: "133777788899900000" } }, {
    sequence: 101, rows: [row],
  }).state, "not_found");
  assert.equal(resolveAgentProcessFocus({
    ...focus, focus: { ...focus.focus, creationTicks: "1.337777888999e17" },
  }, { sequence: 101, rows: [row] }).state, "invalid");
});

test("a missing generation floor is not treated as a malformed request", () => {
  // Regression: absence of `minimumSequence` used to make the resolver return
  // "invalid", and the app's listener dropped the event outright. An agent focus
  // then never produced a selection or an acknowledgment, and the bridge saw a
  // request that simply stayed pending with no rejection to report.
  const { minimumSequence: _floor, ...withoutFloor } = focus;
  assert.deepEqual(resolveAgentProcessFocus(withoutFloor, { sequence: 1, rows: [row] }),
    { state: "found", row });
  // A present but malformed epoch is still rejected.
  assert.equal(resolveAgentProcessFocus({ ...focus, minimumSequence: 1.5 },
    { sequence: 101, rows: [row] }).state, "invalid");
  assert.equal(resolveAgentProcessFocus({ ...focus, minimumSequence: Number.MAX_SAFE_INTEGER + 1 },
    { sequence: 101, rows: [row] }).state, "invalid");
});

test("agent focus rejects system identities and malformed request epochs", () => {
  assert.equal(resolveAgentProcessFocus({
    ...focus, focus: { pid: 4, creationTicks: "123" },
  }, { sequence: 101, rows: [row] }).state, "invalid");
  assert.equal(resolveAgentProcessFocus({
    ...focus, minimumSequence: Number.MAX_SAFE_INTEGER + 1,
  }, { sequence: 101, rows: [row] }).state, "invalid");
});