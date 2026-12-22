import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const css = readFileSync(new URL("../src/process-inspector.css", import.meta.url), "utf8");
const tabs = readFileSync(new URL("../src/components/process-inspector-tabs.tsx", import.meta.url), "utf8");
const fields = readFileSync(new URL("../src/components/process-detail-field.tsx", import.meta.url), "utf8");
const app = readFileSync(new URL("../src/app.tsx", import.meta.url), "utf8");
const inspector = readFileSync(new URL("../src/components/process-inspector.tsx", import.meta.url), "utf8");
const overview = readFileSync(new URL("../src/components/process-inspector-overview.tsx", import.meta.url), "utf8");
const main = readFileSync(new URL("../src/main.tsx", import.meta.url), "utf8");

test("process inspector keeps its tab rail and selected identity outside its shared scroll viewport", () => {
  const rail = tabs.indexOf('className="inspector-tabs"');
  const scroll = tabs.indexOf('className="inspector-detail-scroll"');
  const content = tabs.indexOf('className="inspector-tab-content"');
  assert(rail >= 0 && scroll > rail && content > scroll);
  assert.match(tabs, /viewportRef=\{detailViewport\}/);
  assert.match(tabs, /aria-labelledby=\{"process-inspector-tab-" \+ tab\}/);
  assert.match(tabs, /aria-controls="process-inspector-panel"/);
  assert.match(tabs, /tabIndex=\{tab === key \? 0 : -1\}/);
  assert.match(tabs, /event\.key === "ArrowRight"/);
  assert.match(tabs, /event\.key === "ArrowLeft"/);
});

test("inspector is layout-contained with width-relative tabs and no horizontal content scrolling", () => {
  assert.match(main, /import "\.\/process-inspector\.css";/);
  assert.match(css, /container-type:\s*inline-size/);
  assert.match(css, /@container \(max-width:390px\)/);
  assert.match(css, /@container \(max-width:235px\)/);
  assert.match(css, /\.inspector-tab:not\(\.active\) \.inspector-tab-text \{display:none;\}/);
  assert.match(css, /\.inspector-detail-viewport[\s\S]*?overflow-x:hidden/);
  assert.match(css, /\.inspector-rail \.detail-field-multiline/);
  assert.match(css, /\.app-shell\.has-inspector\.inspector-overlay/);
  assert.match(app, /shouldOverlayInspector\(shell\.getBoundingClientRect\(\)\.width, inspectorWidth\)/);
});

test("process detail values allow distinct multiline and copy lanes without truncating executable paths", () => {
  assert.match(fields, /detail-field-multiline/);
  assert.match(fields, /detail-reading-secondary/);
  assert.match(fields, /aria-label=\{"Copy " \+ label\}/);
  // Overview v2: the executable is a stacked PropertyRow (label above value, full
  // width) holding a PathValue that breaks after separators, with copy + reveal lanes.
  assert.match(overview, /<PropertyRow label="Executable" stacked/);
  assert.match(overview, /<PathValue path=\{row\.executable\}\/>/);
  assert.match(overview, /label="Copy executable path"/);
  assert.match(overview, /label="Open file location"/);
  assert.match(css, /overflow-wrap:anywhere/);
  assert.match(tabs, /details\?\.identity === identity/);
  assert.match(tabs, /const ThreadRows = memo/);
  assert.match(tabs, /const ModuleRows = memo/);
});
