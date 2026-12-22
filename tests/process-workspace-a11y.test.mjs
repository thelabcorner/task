import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const root = new URL("../", import.meta.url);
const read = path => readFileSync(new URL(path, root), "utf8");
const table = read("src/components/process-table.tsx");
const header = read("src/components/table-column-header.tsx");
const picker = read("src/components/process-column-picker.tsx");
const tabs = read("src/components/process-inspector-tabs.tsx");
const app = read("src/app.tsx");

test("one Processes grid keeps the keyboard model and adds page movement", () => {
  // Existing desktop keys must survive; this is a regression guard, not a new table.
  assert.match(table, /event\.key\.toLowerCase\(\) === "a" && onSelectAll/);
  assert.match(table, /event\.key === "Enter" && selectedKey/);
  assert.match(table, /event\.key === "ContextMenu" \|\| \(event\.shiftKey && event\.key === "F10"\)/);
  assert.match(table, /"ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "Home", "End", "PageDown", "PageUp"/);
  // Page size is derived from the actual viewport pitch; no hard-coded row count
  // and no second row model.
  assert.match(table, /Math\.floor\(\(parentRef\.current\?\.clientHeight \?\? 0\) \/ rowPitch\) - 1/);
  assert.match(table, /event\.key === "PageDown"\) next = current < 0 \? 0 : Math\.min\(outline\.length - 1, current \+ page\)/);
  assert.match(table, /event\.key === "PageUp"\) next = current < 0 \? 0 : Math\.max\(0, current - page\)/);
  assert.match(table, /virtual\.scrollToIndex\(next, \{ align: "auto" \}\)/);
});

test("virtualized grid exposes explicit row and column positions plus a polite selection status", () => {
  assert.match(table, /role=\{treeMode \? "treegrid" : "grid"\}/);
  assert.match(table, /aria-colcount=\{visibleColumns\.length\}/);
  assert.match(table, /aria-rowcount=\{outline\.length \+ 1\}/);
  assert.match(table, /aria-rowindex=\{index \+ 2\}/);
  assert.match(table, /role="gridcell" aria-colindex=\{columnIndex \+ 1\}/);
  assert.match(table, /colIndex=\{columnIndex \+ 1\}/);
  assert.match(header, /colIndex\?:number/);
  assert.match(header, /aria-colindex=\{colIndex\}/);
  assert.match(table, /aria-activedescendant=\{activeRow \?/);
  assert.match(table, /data-process-announcement/);
  assert.match(table, /role="status" aria-live="polite" aria-atomic="true"/);
  assert.match(table, /"Row " \+ \(selectedOutlineIndex \+ 1\) \+ " of " \+ outline\.length/);
  assert.match(table, /selectedCount > 1 \? "; " \+ selectedCount \+ " processes selected"/);
});

test("column menu and inspector tabs keep menu-button and tablist keyboard contracts", () => {
  assert.match(picker, /aria-haspopup="menu"/);
  assert.match(picker, /aria-expanded=\{anchor !== null\}/);
  assert.match(picker, /event\.key !== "ArrowDown"\) return/);
  assert.match(picker, /setAnchor\(\{ x: rect\.left, y: rect\.bottom \+ 4 \}\)/);
  assert.match(tabs, /role="tablist" aria-orientation="horizontal"/);
  assert.match(tabs, /aria-selected=\{tab === key\}/);
  assert.match(tabs, /tabIndex=\{tab === key \? 0 : -1\}/);
  assert.match(tabs, /event\.key === "ArrowRight"/);
  assert.match(tabs, /event\.key === "ArrowLeft"/);
  assert.match(tabs, /role="tabpanel"/);
  assert.match(tabs, /aria-labelledby=\{"process-inspector-tab-" \+ tab\}/);
});

test("Processes still has no Details route, second roster, or duplicate sampler", () => {
  assert.equal(app.includes('view === "details"'), false);
  assert.equal(app.includes('navigate("details")'), false);
  assert.equal(app.includes("DetailsWorkspace"), false);
  assert.equal(app.includes("useDetailsMonitor("), false);
  assert.equal(table.includes("<ProcessTable"), false, "process-table must not embed another process table");
  assert.equal((app.match(/<ProcessTable\b/g) ?? []).length, 1, "exactly one Processes table is rendered");
  assert.equal((app.match(/<ProcessInspector\b/g) ?? []).length, 1, "exactly one inspector instance is rendered");
});
