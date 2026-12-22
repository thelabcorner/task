import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium } from "playwright-core";

export const PORT = 1499;
export const ORIGIN = `http://127.0.0.1:${PORT}/`;
const VITE = fileURLToPath(new URL("../node_modules/vite/bin/vite.js", import.meta.url));
const MIB = 1024 * 1024;
const GIB = 1024 * MIB;

export function rowFixture(pid, name, overrides = {}) {
  return {
    pid,
    parentPid: null,
    startedAt: 1_760_000_000 + pid,
    creationTicks: `1343797000000${pid}`,
    name,
    executable: `C:\\fixture\\${name}`,
    cpu: 5.5,
    cpuReady: true,
    memory: 32 * MIB,
    workingSet: 36 * MIB,
    virtualMemory: 64 * MIB,
    readBytesPerSec: 1024,
    writtenBytesPerSec: 512,
    readBytesTotal: 4096,
    writtenBytesTotal: 2048,
    threadCount: 4,
    handleCount: 80,
    basePriority: 8,
    sessionId: 1,
    pageFaults: 10,
    peakWorkingSet: 40 * MIB,
    peakVirtualMemory: 70 * MIB,
    ...overrides,
  };
}

export function snapshotFixture(sequence, rows, overrides = {}) {
  return {
    sequence,
    capturedAt: Date.now() + sequence,
    durationMs: 3,
    totalMemory: 64 * GIB,
    usedMemory: 24 * GIB,
    cpu: 12.5,
    logicalCpus: 4,
    logicalCpuUsage: [10, 12, 14, 16],
    cpuSampleSource: "nt-kernel",
    cpuSampleIntervalMs: 900,
    processCount: rows.length,
    readBytesPerSec: 5000,
    writtenBytesPerSec: 900,
    rows,
    ...overrides,
  };
}

export function identityOf(row) {
  return `${row.pid}:${row.creationTicks ?? row.startedAt}`;
}

export function makeDeltaEnvelope(base, next, {
  schemaVersion = 3, updated = [], added = [], removed = [], order,
} = {}) {
  const data = {
    schemaVersion,
    baseSequence: base.sequence,
    snapshot: { ...next, rows: [] },
    updated,
    added,
    removed,
  };
  if (order) data.order = order;
  return { kind: "delta", data };
}

export function invalidDeltaEnvelope(base) {
  return {
    kind: "delta",
    data: {
      schemaVersion: 3,
      baseSequence: base.sequence,
      snapshot: { ...base, sequence: base.sequence + 1, rows: [] },
      updated: [[base.rows[0].pid, 1 << 18, 9]],
      added: [],
      removed: [],
    },
  };
}

export function invalidFullEnvelope() {
  return {
    kind: "full",
    data: {
      sequence: 901,
      capturedAt: Date.now(),
      durationMs: 1,
      totalMemory: 1,
      usedMemory: 1,
      cpu: 1,
      logicalCpus: 1,
      processCount: 0,
      readBytesPerSec: 0,
      writtenBytesPerSec: 0,
      rows: null,
    },
  };
}

export function malformedDeltaEnvelope() {
  return { kind: "delta" };
}

export function typedRecoveryPlan() {
  const initial = snapshotFixture(100, [
    rowFixture(6100, "delta-alpha.exe"),
    rowFixture(6200, "delta-beta.exe"),
  ]);
  const resynced = snapshotFixture(200, [
    rowFixture(6100, "delta-alpha.exe"),
    rowFixture(6200, "delta-beta.exe"),
    rowFixture(6250, "delta-full-proof.exe"),
  ]);
  const patched = snapshotFixture(300, [
    rowFixture(6100, "delta-alpha.exe"),
    rowFixture(6200, "delta-beta.exe"),
    rowFixture(6250, "delta-full-proof.exe"),
    rowFixture(6300, "delta-gamma.exe"),
  ]);
  const delta = makeDeltaEnvelope(resynced, patched, {
    added: [patched.rows[3]],
    order: patched.rows.map(row => row.pid),
  });
  return {
    name: "typed-desync-recovery",
    fixtures: { initial, resynced, patched, delta },
    rows: {
      initial: initial.rows[0],
      fullProof: resynced.rows[2],
      deltaProof: patched.rows[3],
    },
    deltaSteps: [
      { kind: "full", snapshot: initial, expectSequence: 0 },
      { kind: "envelope", envelope: invalidDeltaEnvelope(initial), expectSequence: 100 },
      { kind: "full", snapshot: resynced, expectSequence: 0 },
      { kind: "envelope", envelope: delta, expectSequence: 200 },
    ],
    fullSteps: [],
    expected: { deltaSequences: [0, 100, 0, 200], fullSequences: [] },
  };
}

export function repeatedFallbackPlan() {
  const initial = snapshotFixture(100, [
    rowFixture(6100, "delta-alpha.exe"),
    rowFixture(6200, "delta-beta.exe"),
  ]);
  const second = snapshotFixture(200, [
    rowFixture(6100, "delta-alpha.exe"),
    rowFixture(6200, "delta-beta.exe"),
  ]);
  const third = snapshotFixture(300, [
    rowFixture(6100, "delta-alpha.exe"),
    rowFixture(6200, "delta-beta.exe"),
  ]);
  const fallback = snapshotFixture(400, [
    rowFixture(6100, "delta-alpha.exe"),
    rowFixture(6200, "delta-beta.exe"),
    rowFixture(6400, "delta-fallback-proof.exe"),
  ]);
  const final = snapshotFixture(500, [
    rowFixture(6100, "delta-alpha.exe"),
    rowFixture(6200, "delta-beta.exe"),
    rowFixture(6400, "delta-fallback-proof.exe"),
  ]);
  return {
    name: "repeated-desync-fallback",
    fixtures: { initial, second, third, fallback, final },
    rows: { initial: initial.rows[0], fallbackProof: fallback.rows[2] },
    deltaSteps: [
      { kind: "full", snapshot: initial, expectSequence: 0 },
      { kind: "envelope", envelope: invalidDeltaEnvelope(initial), expectSequence: 100 },
      { kind: "full", snapshot: second, expectSequence: 0 },
      { kind: "envelope", envelope: invalidDeltaEnvelope(second), expectSequence: 200 },
      { kind: "full", snapshot: third, expectSequence: 0 },
      { kind: "envelope", envelope: invalidDeltaEnvelope(third), expectSequence: 300 },
    ],
    fullSteps: [
      { kind: "snapshot", snapshot: fallback, expectSequence: 0 },
      { kind: "snapshot", snapshot: final, expectSequence: 400 },
    ],
    expected: {
      deltaSequences: [0, 100, 0, 200, 0, 300],
      fullSequences: [0, 400],
    },
  };
}

export function invokeErrorPlan() {
  const initial = snapshotFixture(100, [
    rowFixture(6100, "delta-alpha.exe"),
    rowFixture(6200, "delta-beta.exe"),
  ]);
  const recovered = snapshotFixture(200, [
    rowFixture(6100, "delta-alpha.exe"),
    rowFixture(6200, "delta-beta.exe"),
    rowFixture(6500, "invoke-recovery-proof.exe"),
  ]);
  return {
    name: "non-desync-invoke-error",
    fixtures: { initial, recovered },
    rows: { initial: initial.rows[0], recovery: recovered.rows[2] },
    deltaSteps: [
      { kind: "full", snapshot: initial, expectSequence: 0 },
      { kind: "throw", message: "native sampler IPC failed", expectSequence: 100 },
      { kind: "full", snapshot: recovered, expectSequence: 100 },
    ],
    fullSteps: [],
    expected: { deltaSequences: [0, 100, 100], fullSequences: [] },
  };
}

export function invalidFullPlan() {
  return {
    name: "invalid-full",
    fixtures: {},
    rows: {},
    deltaSteps: [
      { kind: "envelope", envelope: invalidFullEnvelope(), expectSequence: 0 },
      { kind: "envelope", envelope: invalidFullEnvelope(), expectSequence: 0 },
    ],
    fullSteps: [],
    expected: { deltaSequences: [0, 0], fullSequences: [] },
  };
}

export function nonTypedDeltaPlan() {
  const initial = snapshotFixture(100, [
    rowFixture(6100, "delta-alpha.exe"),
    rowFixture(6200, "delta-beta.exe"),
  ]);
  const recovered = snapshotFixture(200, [
    rowFixture(6100, "delta-alpha.exe"),
    rowFixture(6200, "delta-beta.exe"),
    rowFixture(6600, "non-typed-recovery-proof.exe"),
  ]);
  return {
    name: "non-typed-delta-rejection",
    fixtures: { initial, recovered },
    rows: { initial: initial.rows[0], recovery: recovered.rows[2] },
    deltaSteps: [
      { kind: "full", snapshot: initial, expectSequence: 0 },
      { kind: "envelope", envelope: malformedDeltaEnvelope(), expectSequence: 100 },
      { kind: "full", snapshot: recovered, expectSequence: 0 },
    ],
    fullSteps: [],
    expected: { deltaSequences: [0, 100, 0], fullSequences: [] },
  };
}

function installMockTauri(config) {
  let callback = 0;
  const clone = value => JSON.parse(JSON.stringify(value));
  const state = { delta: 0, full: 0 };
  const qa = window.__deltaQA = { calls: [], mismatches: [] };
  const record = (route, step, index, command, args) => {
    const sequence = args && Object.prototype.hasOwnProperty.call(args, "sequence")
      ? args.sequence : null;
    qa.calls.push({
      route,
      command,
      sequence,
      kind: step ? step.kind : "none",
      index: step ? index : null,
    });
    if (step && Object.prototype.hasOwnProperty.call(step, "expectSequence") &&
        sequence !== step.expectSequence) {
      qa.mismatches.push({
        route, command, expected: step.expectSequence, actual: sequence, index,
      });
    }
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
  window.__TAURI_INTERNALS__ = {
    transformCallback: () => ++callback,
    unregisterCallback: () => {},
    convertFileSrc: path => path,
    invoke: async (command, args = {}) => {
      if (command === "get_process_snapshot_delta") {
        const index = state.delta++;
        const step = config.deltaSteps[index] ?? null;
        record("delta", step, index, command, args);
        if (!step) return null;
        if (step.kind === "throw") throw new Error(step.message);
        if (step.kind === "full") return clone({ kind: "full", data: step.snapshot });
        if (step.kind === "envelope") return clone(step.envelope);
        throw new Error(`unknown delta step ${step.kind}`);
      }
      if (command === "get_snapshot_since") {
        const index = state.full++;
        const step = config.fullSteps[index] ?? null;
        record("full", step, index, command, args);
        if (!step) return null;
        if (step.kind === "throw") throw new Error(step.message);
        if (step.kind === "snapshot") return clone(step.snapshot);
        if (step.kind === "envelope") return clone(step.envelope);
        throw new Error(`unknown full step ${step.kind}`);
      }
      if (command === "get_graph_history_since" || command === "get_history_since") return [];
      if (command === "get_process_icons") return [];
      if (command === "get_port_snapshot_since") return null;
      if (command === "set_minimized_efficiency") return null;
      if (command.startsWith("plugin:")) return 0;
      return null;
    },
  };
}

async function portInUse() {
  try {
    await fetch(ORIGIN, { signal: AbortSignal.timeout(750) });
    return true;
  } catch {
    return false;
  }
}

async function openScenario(browser, plan) {
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  const pageErrors = [];
  const consoleErrors = [];
  page.on("pageerror", error => pageErrors.push(error.message));
  page.on("console", message => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  await page.addInitScript(installMockTauri, plan);
  await page.goto(ORIGIN, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(
    () => (window.__deltaQA?.calls?.length ?? 0) >= 1,
    null,
    { timeout: 20_000 },
  );
  return { page, pageErrors, consoleErrors };
}

async function waitCalls(page, route, count) {
  await page.waitForFunction(({ route, count }) => {
    const calls = window.__deltaQA?.calls ?? [];
    return calls.filter(call => call.route === route).length >= count;
  }, { route, count }, { timeout: 20_000 });
}

async function readQA(page) {
  return page.evaluate(() => ({
    calls: window.__deltaQA.calls.map(call => ({ ...call })),
    mismatches: window.__deltaQA.mismatches.map(item => ({ ...item })),
  }));
}

const routeCalls = (qa, route) => qa.calls.filter(call => call.route === route);

function assertNoMismatches(qa, label) {
  assert.deepEqual(qa.mismatches, [],
    `${label}: invoke sequences did not match the resync contract`);
}

async function assertHealthy(page, label) {
  assert.equal(await page.locator(".inline-error").count(), 0,
    `${label}: native sampler error must not render after a recoverable delta failure`);
  const status = await page.locator(".app-statusbar .health-dot").getAttribute("title");
  assert.notEqual(status, "Disconnected", `${label}: status dot must not be Disconnected`);
  const body = await page.locator("body").innerText();
  assert.doesNotMatch(body, /Native sampler unavailable/,
    `${label}: native sampler error text must not render`);
  assert.doesNotMatch(body, /\bDisconnected\b/,
    `${label}: Disconnected text must not render`);
}

async function assertError(page, label, pattern) {
  const banner = page.locator(".inline-error");
  await banner.waitFor({ state: "visible", timeout: 10_000 });
  const text = await banner.innerText();
  assert.match(text, /Native sampler unavailable/, `${label}: expected native error banner`);
  if (pattern) assert.match(text, pattern, `${label}: unexpected error detail`);
  assert.equal(
    await page.locator(".app-statusbar .health-dot").getAttribute("title"),
    "Disconnected",
    `${label}: expected Disconnected status`,
  );
  return text;
}

async function assertRow(page, row, label) {
  const locator = page.locator(`[data-process="${identityOf(row)}"]`);
  await locator.waitFor({ state: "visible", timeout: 10_000 });
  const namePattern = new RegExp(row.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  assert.match(await locator.innerText(), namePattern,
    `${label}: expected ${row.name} to render`);
}

async function runTypedRecovery(browser) {
  const plan = typedRecoveryPlan();
  const { page, pageErrors, consoleErrors } = await openScenario(browser, plan);
  try {
    await waitCalls(page, "delta", 1);
    await assertRow(page, plan.rows.initial, "typed recovery initial");
    await assertHealthy(page, "typed recovery after first full");

    await waitCalls(page, "delta", 2);
    await assertHealthy(page, "typed recovery after rejected delta");
    await assertRow(page, plan.rows.initial, "typed recovery retained snapshot");

    await waitCalls(page, "delta", 3);
    await assertRow(page, plan.rows.fullProof, "typed recovery full resync");
    await assertHealthy(page, "typed recovery after cursor reset");

    await waitCalls(page, "delta", 4);
    await assertRow(page, plan.rows.deltaProof, "typed recovery resumed delta");
    await assertHealthy(page, "typed recovery after resumed delta");

    await waitCalls(page, "delta", 5);
    const qa = await readQA(page);
    const deltas = routeCalls(qa, "delta");
    const fulls = routeCalls(qa, "full");
    assert.deepEqual(deltas.slice(0, 4).map(call => call.sequence),
      plan.expected.deltaSequences);
    assert.ok(deltas.length >= 5);
    assert.equal(deltas[4].sequence, 300);
    assert.equal(fulls.length, 0,
      "a single recoverable desync must not switch to get_snapshot_since");
    assertNoMismatches(qa, "typed recovery");
    await assertHealthy(page, "typed recovery after next delta poll");
    assert.deepEqual(pageErrors, [], "typed recovery page errors");
    return {
      deltaSequences: deltas.slice(0, 4).map(call => call.sequence),
      resumedDelta: true,
      errorFree: true,
      pageErrors: pageErrors.length,
      consoleErrors: consoleErrors.length,
      // Record the text, not just the count: this scenario has carried one
      // unexplained console error for several campaigns and a bare number made
      // it impossible to attribute.
      consoleErrorTexts: consoleErrors.slice(0, 5),
    };
  } finally {
    await page.close();
  }
}

async function runRepeatedFallback(browser) {
  const plan = repeatedFallbackPlan();
  const { page, pageErrors, consoleErrors } = await openScenario(browser, plan);
  try {
    await waitCalls(page, "delta", 1);
    await assertRow(page, plan.rows.initial, "fallback initial");
    await assertHealthy(page, "fallback after initial full");

    await waitCalls(page, "delta", 6);
    await assertHealthy(page, "fallback after three rejected deltas");

    await waitCalls(page, "full", 1);
    await assertRow(page, plan.rows.fallbackProof, "fallback full resync");
    await assertHealthy(page, "fallback after full-route resync");

    await waitCalls(page, "full", 3);
    await page.waitForTimeout(250);
    const qa = await readQA(page);
    const deltas = routeCalls(qa, "delta");
    const fulls = routeCalls(qa, "full");
    assert.equal(deltas.length, 6,
      "no delta invoke may follow the third typed failure");
    assert.deepEqual(deltas.map(call => call.sequence), plan.expected.deltaSequences,
      "interleaved full snapshots must not reset the delta failure count");
    assert.deepEqual(fulls.slice(0, 3).map(call => call.sequence), [0, 400, 500],
      "fallback must stay on get_snapshot_since with the advanced cursor");
    assert.equal(fulls.length, 3);
    assertNoMismatches(qa, "repeated fallback");
    await assertHealthy(page, "fallback after continued full-route polls");
    assert.deepEqual(pageErrors, [], "fallback page errors");
    return {
      deltaSequences: deltas.map(call => call.sequence),
      fullSequences: fulls.map(call => call.sequence),
      fallbackAfterFailures: 3,
      successfulDelta: false,
      pageErrors: pageErrors.length,
      consoleErrors: consoleErrors.length,
    };
  } finally {
    await page.close();
  }
}

async function runInvokeError(browser) {
  const plan = invokeErrorPlan();
  const { page, pageErrors, consoleErrors } = await openScenario(browser, plan);
  try {
    await waitCalls(page, "delta", 1);
    await assertRow(page, plan.rows.initial, "invoke error initial");
    await assertHealthy(page, "invoke error after first full");

    await waitCalls(page, "delta", 2);
    const errorText = await assertError(page, "non-desync invoke error",
      /native sampler IPC failed/);
    await assertRow(page, plan.rows.initial, "invoke error retained snapshot");

    await waitCalls(page, "delta", 3);
    await assertRow(page, plan.rows.recovery, "invoke error recovery full");
    await assertHealthy(page, "invoke error after recovery");

    await waitCalls(page, "delta", 4);
    const qa = await readQA(page);
    const deltas = routeCalls(qa, "delta");
    const fulls = routeCalls(qa, "full");
    assert.deepEqual(deltas.slice(0, 3).map(call => call.sequence),
      plan.expected.deltaSequences,
      "a non-desync invoke error must not reset the process cursor");
    assert.ok(deltas.length >= 4);
    assert.equal(deltas[3].sequence, 200);
    assert.equal(fulls.length, 0);
    assertNoMismatches(qa, "invoke error");
    assert.deepEqual(pageErrors, [], "invoke error page errors");
    return {
      errorText,
      deltaSequences: deltas.slice(0, 3).map(call => call.sequence),
      cursorPreserved: true,
      recovered: true,
      pageErrors: pageErrors.length,
      consoleErrors: consoleErrors.length,
    };
  } finally {
    await page.close();
  }
}

async function runInvalidFull(browser) {
  const plan = invalidFullPlan();
  const { page, pageErrors, consoleErrors } = await openScenario(browser, plan);
  try {
    await waitCalls(page, "delta", 1);
    const firstError = await assertError(page, "invalid full",
      /ProcessDeltaDesync|Process generation changed/);

    await waitCalls(page, "delta", 2);
    const secondError = await assertError(page, "invalid full repeated",
      /ProcessDeltaDesync|Process generation changed/);

    const qa = await readQA(page);
    const deltas = routeCalls(qa, "delta");
    const fulls = routeCalls(qa, "full");
    assert.deepEqual(deltas.map(call => call.sequence), plan.expected.deltaSequences);
    assert.equal(fulls.length, 0,
      "an invalid full snapshot must not fall back to get_snapshot_since");
    assertNoMismatches(qa, "invalid full");
    assert.deepEqual(pageErrors, [], "invalid full page errors");
    return {
      errorText: firstError,
      repeatedErrorText: secondError,
      deltaSequences: deltas.map(call => call.sequence),
      pageErrors: pageErrors.length,
      consoleErrors: consoleErrors.length,
    };
  } finally {
    await page.close();
  }
}

async function runNonTypedDelta(browser) {
  const plan = nonTypedDeltaPlan();
  const { page, pageErrors, consoleErrors } = await openScenario(browser, plan);
  try {
    await waitCalls(page, "delta", 1);
    await assertRow(page, plan.rows.initial, "non-typed delta initial");
    await assertHealthy(page, "non-typed delta after first full");

    await waitCalls(page, "delta", 2);
    const errorText = await assertError(page, "non-typed delta rejection");
    assert.doesNotMatch(errorText, /ProcessDeltaDesync/,
      "only a typed ProcessDeltaDesync may be treated as recoverable");

    await waitCalls(page, "delta", 3);
    await assertRow(page, plan.rows.recovery, "non-typed delta recovery full");
    await assertHealthy(page, "non-typed delta after recovery");

    const qa = await readQA(page);
    const deltas = routeCalls(qa, "delta");
    const fulls = routeCalls(qa, "full");
    assert.deepEqual(deltas.map(call => call.sequence), plan.expected.deltaSequences);
    assert.equal(fulls.length, 0);
    assertNoMismatches(qa, "non-typed delta");
    assert.deepEqual(pageErrors, [], "non-typed delta page errors");
    return {
      errorText,
      deltaSequences: deltas.map(call => call.sequence),
      recovered: true,
      pageErrors: pageErrors.length,
      consoleErrors: consoleErrors.length,
    };
  } finally {
    await page.close();
  }
}

export async function main() {
  assert.equal(await portInUse(), false, `port ${PORT} is already in use`);
  const server = spawn(process.execPath, [
    VITE, "--host", "127.0.0.1", "--port", String(PORT), "--strictPort",
  ], { stdio: "ignore", windowsHide: true });
  let browser;
  try {
    let available = false;
    for (let attempt = 0; attempt < 100; attempt++) {
      try {
        if ((await fetch(ORIGIN)).ok) {
          available = true;
          break;
        }
      } catch {}
      await new Promise(resolvePromise => setTimeout(resolvePromise, 100));
    }
    assert(available, "delta resync fixture Vite failed to boot");

    const chrome = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
    const edge = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
    const executablePath = existsSync(chrome) ? chrome : existsSync(edge) ? edge : null;
    assert(executablePath, "Chrome or Edge executable not found");
    browser = await chromium.launch({
      executablePath,
      headless: true,
      args: ["--disable-extensions", "--no-first-run"],
    });

    const typedRecovery = await runTypedRecovery(browser);
    const repeatedFallback = await runRepeatedFallback(browser);
    const invokeError = await runInvokeError(browser);
    const invalidFull = await runInvalidFull(browser);
    const nonTypedDelta = await runNonTypedDelta(browser);
    const report = {
      result: "PASS",
      port: PORT,
      origin: ORIGIN,
      scenarios: {
        typedRecovery,
        repeatedFallback,
        invokeError,
        invalidFull,
        nonTypedDelta,
      },
    };
    console.log(JSON.stringify(report, null, 2));
    return report;
  } finally {
    await browser?.close();
    server.kill();
  }
}

const invokedDirectly = process.argv[1] &&
  resolve(process.argv[1]).toLowerCase() ===
    resolve(fileURLToPath(import.meta.url)).toLowerCase();
if (invokedDirectly) {
  main().catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
}
