import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  DEFAULT_PROCESS_COLUMN_ORDER, PROCESS_COLUMN_PRESETS, PROCESS_COLUMN_DEFINITIONS, columnInsertionIndex,
  moveProcessColumn, normalizeProcessColumns, processColumnGrid,
  processColumnPreset, readProcessColumns, toggleProcessColumn,
} from "../src/lib/process-columns.ts";
import {reorderVisibleColumnSlots} from "../src/lib/table-columns.ts";
import {compareRows} from "../src/lib/processes.ts";

test("migrates the previous Power view preference without imposing that mode", () => {
  assert.deepEqual(readProcessColumns(null, false), PROCESS_COLUMN_PRESETS.essential);
  assert.deepEqual(readProcessColumns(null, true), PROCESS_COLUMN_PRESETS.diagnostics);
  assert.deepEqual(readProcessColumns('["name","pid"]', true), ["name", "pid"]);
});
test("cycle CPU column sorts observed zero separately from unavailable metrics", () => {
  const process = (pid, cycleCpu) => ({
    pid, startedAt:1000, name:"probe.exe", executable:null, cpu:0, cycleCpu,
  });
  const missing = process(1, undefined);
  const zero = process(2, 0);
  const busy = process(3, 4.16);
  assert(compareRows(missing,zero,"cycleCpu",true) > 0);
  assert(compareRows(missing,zero,"cycleCpu",false) > 0);
  assert(compareRows(zero,busy,"cycleCpu",false) < 0);
  assert(compareRows(zero,busy,"cycleCpu",true) > 0);
  assert(compareRows(process(4,Number.NaN),busy,"cycleCpu",true) > 0);
});
test("Process Explorer taxonomy has only backed numeric columns and an opt-in VT score", () => {
  const keys=PROCESS_COLUMN_DEFINITIONS.map(column=>column.key);
  assert.equal(keys.length,29);
  assert(keys.includes("cpuTimeMs"),"Cumulative process CPU time belongs in the main table");
  assert(keys.includes("cpu") && keys.includes("cycleCpu"),
    "Time-normalized and legacy cycle-normalized CPU must have distinct selectable columns");
  assert(keys.includes("memory") && keys.includes("workingSet"), "Task Manager private memory and total working set must be distinct");
  assert(keys.includes("treeCpu") && keys.includes("treeMemory"), "Live subtree attribution must be separately selectable from individual process metrics");
  assert.deepEqual([...new Set(PROCESS_COLUMN_DEFINITIONS.map(column=>column.group))],
    ["Process image","Process performance","Process I/O","Process memory","Security & reputation"]);
  for(const column of PROCESS_COLUMN_DEFINITIONS) {
    assert(column.width>=60, "Column default widths must stay usable");
  }
  assert.deepEqual(normalizeProcessColumns(["name","threadCount","handleCount","pageFaults","virusTotal"]),
    ["name","threadCount","handleCount","pageFaults","virusTotal"]);
});
test("persisted process columns preserve intentional order and validate strictly", () => {
  assert.deepEqual(normalizeProcessColumns(["writtenBytesPerSec", "pid", "pid", "bogus"]),
    ["name", "writtenBytesPerSec", "pid"]);
  assert.deepEqual(normalizeProcessColumns(["memory", "name", "cpu"]), ["memory", "name", "cpu"]);
  assert.deepEqual(readProcessColumns('["uptime","name","cpu"]'), ["uptime", "name", "cpu"]);
  assert.deepEqual(normalizeProcessColumns([]), ["name"]);
  assert.deepEqual(normalizeProcessColumns({name:"cpu"}), PROCESS_COLUMN_PRESETS.essential);
  assert.deepEqual(readProcessColumns("{broken"), PROCESS_COLUMN_PRESETS.essential);
  assert.deepEqual(readProcessColumns("x".repeat(1100)), PROCESS_COLUMN_PRESETS.essential);
  assert.deepEqual(normalizeProcessColumns(new Array(65).fill("pid")), PROCESS_COLUMN_PRESETS.essential);
  assert.equal(new Set(PROCESS_COLUMN_DEFINITIONS.map(column => column.key)).size,
    PROCESS_COLUMN_DEFINITIONS.length, "column IDs must be unique");
});
test("individual column toggles do not reset an intentionally reordered layout", () => {
  const initial = ["memory", "name", "pid", "cpu"];
  assert.deepEqual(toggleProcessColumn(initial, "name"), initial);
  assert.deepEqual(toggleProcessColumn(initial, "cpu"), ["memory", "name", "pid"]);
  assert.deepEqual(toggleProcessColumn(initial, "uptime"), [...initial, "uptime"]);
  assert.deepEqual(toggleProcessColumn(["name", "pid", "cpu"], "pid"), ["name", "cpu"]);
});
test("a hidden process column returns to its custom position after reorder and hide", () => {
  const initial = ["name", "pid", "cpu", "memory"];
  const firstVisible = toggleProcessColumn(initial, "uptime", DEFAULT_PROCESS_COLUMN_ORDER);
  const reordered = moveProcessColumn(firstVisible, "uptime", 1);
  const rememberedOrder = reorderVisibleColumnSlots(
    DEFAULT_PROCESS_COLUMN_ORDER, firstVisible, reordered,
  );
  const hidden = toggleProcessColumn(reordered, "uptime", rememberedOrder);
  assert.deepEqual(toggleProcessColumn(hidden, "uptime", rememberedOrder), reordered);
});
test("header drag and keyboard reorder are pure, bounded and non-mutating", () => {
  const initial = ["name", "pid", "cpu", "memory"];
  assert.deepEqual(moveProcessColumn(initial, "memory", 1), ["name", "memory", "pid", "cpu"]);
  assert.deepEqual(moveProcessColumn(initial, "name", 3), ["pid", "cpu", "memory", "name"]);
  assert.deepEqual(moveProcessColumn(initial, "pid", -99), ["pid", "name", "cpu", "memory"]);
  assert.deepEqual(moveProcessColumn(initial, "cpu", 9000), ["name", "pid", "memory", "cpu"]);
  assert.deepEqual(moveProcessColumn(initial, "unknown", 1), initial);
  assert.deepEqual(moveProcessColumn(initial, "cpu", NaN), initial);
  assert.deepEqual(initial, ["name", "pid", "cpu", "memory"]);
  const centers = [50, 150, 250, 350];
  assert.equal(columnInsertionIndex(3, centers, 120), 1);
  assert.equal(columnInsertionIndex(0, centers, 285), 2);
  assert.equal(columnInsertionIndex(1, centers, -200), 0);
  assert.equal(columnInsertionIndex(0, centers, 10000), 3);
});
test("default layouts are a reset target, not the only legal arrangements", () => {
  for (const [name, columns] of Object.entries(PROCESS_COLUMN_PRESETS)) {
    assert.equal(processColumnPreset(columns), name);
  }
  assert.equal(processColumnPreset(["memory", "name"]), "custom");
  assert.equal(processColumnPreset(["name", "memory"]), "custom");
  const essential = processColumnGrid(PROCESS_COLUMN_PRESETS.essential, {});
  const diagnostics = processColumnGrid(PROCESS_COLUMN_PRESETS.diagnostics, {});
  assert.equal(essential.tracks.match(/var\(/g).length, 4);
  assert.equal(diagnostics.tracks.match(/var\(/g).length, 8);
  assert(diagnostics.minWidth > essential.minWidth);
  assert.equal(processColumnGrid(["name", "pid"], {name:350}).minWidth, 443);
});
test("one unified Processes workspace exposes advanced metrics without a Details route", () => {
  const app = readFileSync(new URL("../src/app.tsx", import.meta.url), "utf8");
  const commands = readFileSync(new URL("../src/lib/command-registry.ts", import.meta.url), "utf8");
  const table = readFileSync(new URL("../src/components/process-table.tsx", import.meta.url), "utf8");
  const menu = readFileSync(new URL("../src/components/workspace-context-menu.tsx", import.meta.url), "utf8");
  assert(!app.includes('view === "details"'));
  assert(!app.includes('navigate("details")'));
  assert(!commands.includes('id: "details"'));
  assert(!menu.includes('goto-details'));
  assert(!app.includes('DetailsWorkspace') &&
    !app.includes('useDetailsMonitor('),
    "No separate process table or alternate collector");
  const columns=readFileSync(new URL("../src/components/process-column-picker.tsx",import.meta.url),"utf8");
  assert(columns.includes('label: "Show advanced process columns"'),
    "Advanced data is discoverable inside Processes");
  assert(PROCESS_COLUMN_PRESETS.advanced.includes("threadCount") &&
    PROCESS_COLUMN_PRESETS.advanced.includes("handleCount") &&
    PROCESS_COLUMN_PRESETS.advanced.includes("sessionId") &&
    PROCESS_COLUMN_PRESETS.advanced.includes("basePriority"));
  assert(!menu.includes("Full diagnostic columns"));
  assert(app.includes("visibleColumns={visibleColumns}"));
  assert(app.includes("onChangeColumns={changeVisibleColumns}"));
  assert(table.includes("<ProcessColumnMenu"));
  assert(table.includes("onContextMenu={handleTableContextMenu}"),
    "Header hit testing must be attached to the full scroll surface");
  const shared=readFileSync(new URL("../src/hooks/use-table-column-interactions.ts",import.meta.url),"utf8");
  assert(shared.includes("event.clientY < strip.top") && shared.includes("event.clientX < viewport.left"),
    "Shared context hit testing must use the visible header strip");
  assert(!table.includes("onContextMenu={event => { event.preventDefault();"),
    "Per-cell context events cannot own the empty header gutters");
  assert(readFileSync(new URL("../src/components/scroll-view.tsx",import.meta.url),"utf8")
    .includes("onContextMenu={onContextMenu}"),"ScrollView must pass its delegated event through");
  assert(shared.includes("columnInsertionIndex("));
  assert(table.includes("visibleColumns.map((column, columnIndex) =>"),
    "Processes renders one cell per visible column with an explicit column position");
  assert(table.includes('role="gridcell" aria-colindex={columnIndex + 1}'));
  assert(shared.includes('window.addEventListener("pointermove", move'));
  assert(table.includes("useTableColumnInteractions"));
  assert(table.includes("useTableVirtualRows"));
  assert(table.includes("<VirtualTableRows"));
});
