import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {existsSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {chromium} from "playwright-core";

const origin = "http://127.0.0.1:1488/";
const server = spawn(process.execPath, [
  fileURLToPath(new URL("../node_modules/vite/bin/vite.js", import.meta.url)),
  "--host", "127.0.0.1", "--port", "1488", "--strictPort",
], {stdio: "ignore", windowsHide: true});
let browser;
try {
  let ready = false;
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(origin)).ok) { ready = true; break; } } catch {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert(ready, "integration browser fixture server unavailable");
  const chrome = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
  const edge = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
  browser = await chromium.launch({
    executablePath: existsSync(chrome) ? chrome : edge,
    headless: true, args: ["--disable-extensions", "--no-first-run"],
  });
  const page = await browser.newPage({viewport: {width: 1440, height: 900}});
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(() => {
    let callback = 0;
    const rows = [
      {pid: 6181, name: "cpu-set-test.exe", creationTicks: "134379700000000281"},
      {pid: 6182, name: "wait-chain-test.exe", creationTicks: "134379700000000282"},
    ].map(row => ({
      ...row, parentPid: null, startedAt: 1760000000,
      executable: "C:\\Tests\\" + row.name, cpu: 1, cpuReady: true, cpuTimeMs: 2500,
      cycleCpu: null, memory: 8192, workingSet: 16384, virtualMemory: 1048576,
      readBytesPerSec: 0, writtenBytesPerSec: 0, readBytesTotal: 0, writtenBytesTotal: 0,
    }));
    const snapshot = {
      sequence: 40, capturedAt: Date.now(), durationMs: 1, totalMemory: 64e9,
      usedMemory: 20e9, cpu: 10, logicalCpus: 24, processCount: rows.length,
      readBytesPerSec: 0, writtenBytesPerSec: 0, cpuSampleSource: "nt-kernel", rows,
    };
    const cpuSets = Array.from({length: 24}, (_, index) => ({
      id: 256 + index, group: 0, logicalProcessorIndex: index, coreIndex: index,
      lastLevelCacheIndex: index, numaNodeIndex: 0, efficiencyClass: 0,
      parked: false, allocated: false, allocatedToTargetProcess: false, realTime: false,
    }));
    const cpuSnapshot = (ids) => ({
      creationTicks: "134379700000000281", processorGroupCount: 1,
      cpuSetCount: cpuSets.length, mutable: true, defaultCpuSetIds: ids,
      cpuSets, processAffinityMask: "0xFFFFFF", systemAffinityMask: "0xFFFFFF",
      affinityRestrictsCpuSets: false, note: null,
    });
    const waitSnapshot = {
      pid: 6182, creationTicks: "134379700000000282",
      source: "Windows WCT/Advapi32 (OpenThreadWaitChainSession + GetThreadWaitChain)",
      threads: [
        {
          threadId: 7001, status: "complete", detail: null, waitReason: "mutex",
          waitTimeRaw: 56857962, cycle: false,
          nodes: [
            {kind: "thread", status: "blocked", processId: 6182, threadId: 7001,
              waitTimeRaw: 56857962, contextSwitches: 2, objectName: null},
            {kind: "mutex", status: "owned", processId: null, threadId: null,
              waitTimeRaw: null, contextSwitches: null, objectName: "\\BaseNamedObjects\\demo"},
          ],
          nodesTruncated: false, nodeCountReported: 2,
        },
        {
          threadId: 7002, status: "denied", detail: "Access denied", waitReason: "not analyzed",
          waitTimeRaw: null, cycle: false, nodes: [], nodesTruncated: false,
          nodeCountReported: null,
        },
      ],
      threadEnumerationAvailable: true, totalThreads: 2, threadsTruncated: false,
      partial: true, processExited: false, anyDeadlock: false, durationMs: 12,
      threadLimit: 64, perThreadTimeoutMs: 250, totalBudgetMs: 3000,
      comCallbackRegistered: true,
      note: "Read-only on-demand snapshot. No thread was suspended.",
    };
    window.__integrationCalls = {cpuReads: [], cpuSets: [], waitReads: [], dumps: []};
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {unregisterListener: () => {}};
    window.__TAURI_INTERNALS__ = {
      transformCallback: () => ++callback,
      unregisterCallback: () => {},
      convertFileSrc: path => path,
      invoke: async (command, args) => {
        if (command === "get_process_snapshot_delta")
          return (args?.sequence ?? 0) < 40 ? {kind: "full", data: snapshot} : null;
        if (command === "get_process_diagnostics")
          return {
            pid: args.pid,
            creationTicks: rows.find(row => row.pid === args.pid)?.creationTicks,
            handleCount: 4, priorityClass: 32, threads: [], modules: [],
            threadEnumerationAvailable: true, moduleEnumerationAvailable: true,
            threadsTruncated: false, modulesTruncated: false,
          };
        if (command === "get_process_cpu_sets") {
          window.__integrationCalls.cpuReads.push({...args});
          return cpuSnapshot([]);
        }
        if (command === "set_process_cpu_sets_exact") {
          window.__integrationCalls.cpuSets.push({...args});
          if (args.pid !== 6181 || args.creationTicks !== rows[0].creationTicks)
            throw new Error("Wrong process identity rejected");
          if (args.expectedCpuSetIds.length !== 0)
            throw new Error("Stale expected CPU Set list rejected");
          return cpuSnapshot(args.nextCpuSetIds);
        }
        if (command === "get_process_wait_chain") {
          window.__integrationCalls.waitReads.push({...args});
          if (args.pid !== 6182 || args.creationTicks !== rows[1].creationTicks)
            throw new Error("Wrong process identity rejected");
          return waitSnapshot;
        }
        if (command === "create_process_dump") {
          window.__integrationCalls.dumps.push({...args});
          if (args.pid !== 6181 || args.creationTicks !== rows[0].creationTicks)
            throw new Error("Wrong process identity rejected");
          if (args.consent !== true) throw new Error("Consent missing");
          return {
            pid: args.pid, creationTicks: args.creationTicks,
            imageName: "cpu-set-test.exe", path: "C:\\Temp\\ProcessDumps\\test.dmp",
            bytes: 25240, dumpType: "MiniDumpNormal", createdAtUnixMs: Date.now(),
            cleanup: "none", targetExitedDuringDump: false, writeChunks: 91,
            largestWriteBytes: 3144, hardCapEnforced: true,
            limitBytes: 268435456, directoryQuotaBytes: 1073741824,
            targetThreads: 6, targetModules: 80,
          };
        }
        if (command === "get_process_icons" || command === "get_graph_history_since") return [];
        if (command.startsWith("plugin:")) return 0;
        return null;
      },
    };
  });
  await page.goto(origin, {waitUntil: "domcontentloaded"});
  await page.getByRole("heading", {name: "Processes", exact: true}).waitFor();
  await page.waitForFunction(() => document.querySelectorAll(".process-row").length === 2);
  await page.locator(".process-row").filter({hasText: "cpu-set-test.exe"}).click();

  const cpuRead = page.getByRole("button", {name: "Inspect selected process CPU Sets"});
  await cpuRead.waitFor();
  let calls = await page.evaluate(() => window.__integrationCalls);
  assert.deepEqual(calls.cpuReads, [], "CPU Set read must be user-initiated");
  assert.deepEqual(calls.cpuSets, [], "CPU Set mutation must not run at mount");

  await cpuRead.click();
  await page.getByText("Windows-managed (no explicit process default)", {exact: true}).first().waitFor();
  calls = await page.evaluate(() => window.__integrationCalls);
  assert.deepEqual(calls.cpuReads, [{pid: 6181, creationTicks: "134379700000000281"}]);

  await page.getByRole("checkbox", {name: "CPU 0, CPU Set 256"}).check();
  await page.getByRole("button", {name: "Review CPU Set change"}).click();
  assert.equal(await page.getByRole("button", {name: "Apply CPU Set default"}).count(), 1);
  assert.equal((await page.evaluate(() => window.__integrationCalls.cpuSets.length)), 0,
    "Review must not mutate");
  await page.getByRole("button", {name: "Cancel", exact: true}).last().click({force:true});
  assert.equal((await page.evaluate(() => window.__integrationCalls.cpuSets.length)), 0,
    "Cancel must not mutate");
  await page.getByRole("button", {name: "Review CPU Set change"}).click();
  await page.getByRole("button", {name: "Apply CPU Set default"}).click();
  await page.getByText("Set 256", {exact: true}).first().waitFor();
  calls = await page.evaluate(() => window.__integrationCalls);
  assert.deepEqual(calls.cpuSets, [{
    pid: 6181, creationTicks: "134379700000000281",
    expectedCpuSetIds: [], nextCpuSetIds: [256],
  }]);

  await page.locator(".process-row").filter({hasText: "wait-chain-test.exe"}).click();
  const waitRead = page.getByRole("button", {name: "Analyze selected process wait chain"});
  await waitRead.waitFor();
  calls = await page.evaluate(() => window.__integrationCalls);
  assert.deepEqual(calls.waitReads, [], "WCT read must be user-initiated");
  assert.equal(await page.getByText("Set 256", {exact: true}).count(), 0,
    "CPU Set state must reset on process selection");
  await waitRead.click();
  await page.getByText("Partial result", {exact: false}).first().waitFor();
  await page.getByText("Deadlock cycle", {exact: false}).count();
  calls = await page.evaluate(() => window.__integrationCalls);
  assert.deepEqual(calls.waitReads, [{pid: 6182, creationTicks: "134379700000000282"}]);

  await page.locator(".process-row").filter({hasText: "cpu-set-test.exe"}).click();
  await page.getByRole("button", {name: "Inspect selected process CPU Sets"}).waitFor();
  assert.equal(await page.getByText("Partial result", {exact: false}).count(), 0,
    "WCT state must reset on process selection");

  // Diagnostic dump: two-step review + explicit acknowledgement, exact identity.
  await page.getByRole("button", {name: "Review minidump creation"}).click({force:true});
  await page.getByRole("checkbox", {name:/I understand this dump/}).evaluate(el => el.click());
  await page.getByRole("button", {name: "Cancel", exact: true}).last().click({force:true});
  assert.equal((await page.evaluate(() => window.__integrationCalls.dumps.length)), 0,
    "Cancel must not create a dump");
  await page.getByRole("button", {name: "Review minidump creation"}).click({force:true});
  await page.getByRole("checkbox", {name:/I understand this dump/}).evaluate(el => el.click());
  await page.getByRole("button", {name: "Create minidump"}).click({force:true});
  await page.getByText("MiniDumpNormal", {exact: true}).first().waitFor();
  calls = await page.evaluate(() => window.__integrationCalls);
  assert.deepEqual(calls.dumps, [{
    pid: 6181, creationTicks: "134379700000000281", consent: true,
  }]);

  assert.deepEqual(errors, []);
  console.log(JSON.stringify({
    passed: true, view: "Processes",
    cpuSetReads: 1, cpuSetMutations: 1, cpuSetCancelMutations: 0,
    waitChainReads: 1, waitChainWrites: 0,
    dumpCreates: 1, dumpCancelCreates: 0,
    creationIdentityVerified: true, selectionStateReset: true,
    noAmbientReads: true, errors: 0,
  }, null, 2));
} finally {
  await browser?.close();
  server.kill();
}
