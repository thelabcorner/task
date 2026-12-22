import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_WORKSPACE, WORKSPACE_STORAGE_KEY, sanitizeWorkspace, restoreWorkspace,
  changeWorkspace, flushWorkspace,
} from "../src/lib/workspace-preferences.ts";
import {toggleProcessColumn} from "../src/lib/process-columns.ts";
import {toggleServiceColumn} from "../src/lib/services-columns.ts";

function storage(seed = {}) {
  const entries = new Map(Object.entries(seed));
  return {
    getItem(key) { return entries.get(key) ?? null; },
    setItem(key, value) { entries.set(key, value); },
    snapshot() { return Object.fromEntries(entries); },
  };
}

test("cold start applies known defaults and migrates legacy display, sampler, and graph preferences", () => {
  const old = storage({
    "task.theme": "light", "task.dense": "false",
    "task.visibleColumns": '["name","pid","memory"]',
    "task.interval": "5000", "task.tree": "false", "task.reorder": "live",
    "task.drawer": "true", "task.inspector": "false", "task.inspectorWidth": "355",
    "task.perf.resource": "gpu:0", "task.perf.span": "90", "task.perf.cpu.layout": "logical",
  });
  const state = restoreWorkspace(old);
  assert.equal(state.theme, "light");
  assert.equal(state.dense, false);
  assert.deepEqual(state.visibleColumns, ["name","pid","memory"]);
  assert.equal(state.intervalMs, 5000);
  assert.equal(state.treeMode, false);
  assert.equal(state.reorderMode, "live");
  assert.equal(state.drawerOpen, true);
  assert.equal(state.inspectorOpen, false);
  assert.equal(state.inspectorWidth, 355);
  assert.equal(state.performanceResource, "gpu:0");
  assert.equal(state.performanceSpan, 90);
  assert.equal(state.performanceMode, "logical");
  assert.equal(state.performanceCpuMetric, "time", "legacy installs default to CPU Time");
  assert.equal(state.view, "processes");
});

test("restart restores a versioned, bounded preference snapshot without transient process state", () => {
  const saved = storage({
    [WORKSPACE_STORAGE_KEY]: JSON.stringify({
      version: 1, preferences: {
        view: "performance", sortKey: "memory", descending: false,
        processQuery: "cpu>20%", inspectorTab: "modules",
        performanceGrid: false, performanceResource: "disk:PhysicalDrive1",
        performanceCpuMetric: "utility",
        devicesTab: "gpu", hardwareKind: "Fan", portsFilter: "http",
        startupReverse: true, servicesFilter: "running", servicesReverse: true,
        processIdentity: "pid:724:123", terminationConfirmed: true, accessToken: "private",
      },
    }),
  });
  const restarted = restoreWorkspace(saved);
  assert.equal(restarted.view, "performance");
  assert.equal(restarted.sortKey, "memory");
  assert.equal(restarted.descending, false);
  assert.equal(restarted.processQuery, "cpu>20%");
  assert.equal(restarted.inspectorTab, "modules");
  assert.equal(restarted.performanceGrid, false);
  assert.equal(restarted.performanceResource, "disk:PhysicalDrive1");
  assert.equal(restarted.performanceCpuMetric, "utility");
  assert.equal(restarted.devicesTab, "gpu");
  assert.equal(restarted.portsFilter, "http");
  assert.equal(restarted.servicesFilter, "running");
  assert.equal(restarted.servicesReverse, true);
  assert(!("processIdentity" in restarted));
  assert(!("terminationConfirmed" in restarted));
  assert(!("accessToken" in restarted));
});

test("field-by-field restoration rejects invalid enums, strings, widths and unknown schema", () => {
  const bad = restoreWorkspace(storage({
    [WORKSPACE_STORAGE_KEY]: JSON.stringify({ version: 1, preferences: {
      view: "deleted-tab", inspectorWidth: 1e99, intervalMs: -1000,
      sortKey: "constructor", performanceResource: "net:".repeat(200),
       servicesFilter: "__proto__", performanceSpan: 300, performanceGrid: "false",
       performanceCpuMetric: "fabricated",
      portsQuery: "x".repeat(5000), theme: "purple", visibleColumns: ["name", "cpu", "__proto__"],
    } }),
  }));
  assert.equal(bad.view, "processes");
  assert.equal(bad.inspectorWidth, 266);
  assert.equal(bad.intervalMs, 1000);
  assert.equal(bad.sortKey, "cpu");
  assert.equal(bad.performanceResource, "cpu");
  assert.equal(bad.servicesFilter, "all");
  assert.equal(bad.performanceSpan, 60);
  assert.equal(bad.performanceGrid, true);
  assert.equal(bad.performanceCpuMetric, "time");
  assert.equal(bad.portsQuery.length, 512);
  assert.deepEqual(bad.visibleColumns, ["name", "cpu"]);
  assert.deepEqual(restoreWorkspace(storage({[WORKSPACE_STORAGE_KEY]: '{"version":999,"preferences":{"view":"settings"}}'})), DEFAULT_WORKSPACE);
  assert.deepEqual(restoreWorkspace(storage({[WORKSPACE_STORAGE_KEY]: "{"})), DEFAULT_WORKSPACE);
  assert.deepEqual(restoreWorkspace(storage({[WORKSPACE_STORAGE_KEY]: "x".repeat(20000)})), DEFAULT_WORKSPACE);
  assert.deepEqual(sanitizeWorkspace(null), DEFAULT_WORKSPACE);
});

test("composition contributor ranks persist per metric and reject unsupported choices",()=>{
  const defaults=restoreWorkspace(storage());
  assert.equal(defaults.performanceVisualization,"total");
  assert.equal(defaults.performanceCompositionGroup,"process");
  assert.equal(defaults.performanceCompositionRankCpu,"average");
  assert.equal(defaults.performanceCompositionRankMemory,"average");
  const saved=storage({[WORKSPACE_STORAGE_KEY]:JSON.stringify({version:1,preferences:{
    performanceVisualization:"composition",
    performanceCompositionGroup:"name",
    performanceCompositionRankCpu:"cumulative",
    performanceCompositionRankMemory:"growth",
  }})});
  assert.equal(restoreWorkspace(saved).performanceCompositionRankCpu,"cumulative");
  assert.equal(restoreWorkspace(saved).performanceCompositionGroup,"name");
  assert.equal(restoreWorkspace(saved).performanceCompositionRankMemory,"growth");
  const treeSaved=storage({[WORKSPACE_STORAGE_KEY]:JSON.stringify({version:1,preferences:{
    performanceCompositionGroup:"tree",
  }})});
  assert.equal(restoreWorkspace(treeSaved).performanceCompositionGroup,"tree",
    "source-qualified captured-roster tree grouping survives a restart");
  const bad=sanitizeWorkspace({
    performanceVisualization:"constructor",
    performanceCompositionGroup:"application",
    performanceCompositionRankCpu:"growth",
    performanceCompositionRankMemory:"cumulative",
  });
  assert.equal(bad.performanceVisualization,"total");
  assert.equal(bad.performanceCompositionGroup,"process",
    "unverified Windows Application grouping must not be restored");
  assert.equal(bad.performanceCompositionRankCpu,"average");
  assert.equal(bad.performanceCompositionRankMemory,"average");
});
test("old saved Details view migrates safely to the sole Processes workspace",()=>{
  const saved=storage({[WORKSPACE_STORAGE_KEY]:JSON.stringify({version:1,preferences:{
    view:"details",detailsQuery:"pid:123",detailsColumns:["name","pid","cpu"],
    detailsSort:"threadCount",detailsDescending:true,
    processQuery:"name:editor",visibleColumns:["name","pid","cpu","memory","threadCount"]
  }})});
  const restored=restoreWorkspace(saved);
  assert.equal(restored.view,"processes");
  assert.equal(restored.processQuery,"name:editor");
  assert(restored.visibleColumns.includes("threadCount"));
  for(const key of ["detailsQuery","detailsColumns","detailsSort","detailsDescending"])
    assert(!(key in restored),"No resurrected redundant Details state: "+key);
});
test("restart retains full custom process and service column order including hidden columns",()=>{
  const customized=new Set(["name","uptime","pid","cpu","memory"]);
  const processColumnOrder=["name","uptime","pid","cpu","memory",
    ...DEFAULT_WORKSPACE.processColumnOrder.filter(key=>!customized.has(key))];
  const serviceColumnOrder=["name","description","state","startMode","processId","executable","canStop"];
  const saved=storage({[WORKSPACE_STORAGE_KEY]:JSON.stringify({version:1,preferences:{
    visibleColumns:["name","pid","cpu","memory"],processColumnOrder,
    servicesColumns:["name","state","startMode","processId","executable"],serviceColumnOrder,
  }})});
  const restarted=restoreWorkspace(saved);
  assert.deepEqual(toggleProcessColumn(
    restarted.visibleColumns,"uptime",restarted.processColumnOrder,
  ),["name","uptime","pid","cpu","memory"]);
  assert.deepEqual(toggleServiceColumn(
    restarted.servicesColumns,"description",restarted.serviceColumnOrder,
  ),["name","description","state","startMode","processId","executable"]);
});

test("storage rejection never prevents in-memory changes or app boot", () => {
  const throws = { getItem() { throw Error("access denied"); } };
  assert.deepEqual(restoreWorkspace(throws), DEFAULT_WORKSPACE);
});

test("committed preference updates can be rehydrated after close/restart", () => {
  const local = storage();
  globalThis.localStorage = local;
  changeWorkspace("view", "settings");
  changeWorkspace("sortKey", "pid");
  changeWorkspace("performanceResource", "net:Ethernet");
  changeWorkspace("performanceCpuMetric", "utility");
  changeWorkspace("processQuery", "name:WebStorm");
  const processFirstVisible=[...DEFAULT_WORKSPACE.visibleColumns,"uptime"];
  changeWorkspace("visibleColumns",processFirstVisible);
  const processReordered=["name","uptime","pid","cpu","memory"];
  changeWorkspace("visibleColumns",processReordered);
  changeWorkspace("visibleColumns",processReordered.filter(key=>key!=="uptime"));
  const processHidden=restoreWorkspace(local);
  const processRestored=toggleProcessColumn(
    processHidden.visibleColumns,"uptime",processHidden.processColumnOrder,
  );
  assert.deepEqual(processRestored,processReordered);
  changeWorkspace("visibleColumns",processRestored);

  const serviceFirstVisible=[...DEFAULT_WORKSPACE.servicesColumns,"description"];
  changeWorkspace("servicesColumns",serviceFirstVisible);
  const serviceReordered=["name","description","state","startMode","processId","executable"];
  changeWorkspace("servicesColumns",serviceReordered);
  changeWorkspace("servicesColumns",serviceReordered.filter(key=>key!=="description"));
  const serviceHidden=restoreWorkspace(local);
  const serviceRestored=toggleServiceColumn(
    serviceHidden.servicesColumns,"description",serviceHidden.serviceColumnOrder,
  );
  assert.deepEqual(serviceRestored,serviceReordered);
  changeWorkspace("servicesColumns",serviceRestored);
  flushWorkspace();
  const raw = local.getItem(WORKSPACE_STORAGE_KEY);
  const serialized = JSON.parse(raw);
  assert.equal(serialized.version, 1);
  assert.equal(serialized.preferences.view, "settings");
  const reopened = restoreWorkspace(local);
  assert.equal(reopened.view, "settings");
  assert.equal(reopened.sortKey, "pid");
  assert.equal(reopened.performanceResource, "net:Ethernet");
  assert.equal(reopened.performanceCpuMetric, "utility");
  assert.equal(reopened.processQuery, "name:WebStorm");
  delete globalThis.localStorage;
});
