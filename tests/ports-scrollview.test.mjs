import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const panel = readFileSync(new URL("../src/components/ports-panel.tsx", import.meta.url), "utf8");
const styles = readFileSync(new URL("../src/devtools.css", import.meta.url), "utf8");

test("Ports scrolls through the shared overlay ScrollViews, not native scrollbar chrome", () => {
  assert.match(panel, /<ScrollView axis="horizontal" className="task-ports-grid"/);
  assert.match(panel, /<ScrollView axis="vertical" className="task-ports-vertical-scroll"/);
  assert.match(panel, /viewportClassName="task-ports-scroll" viewportRole="rowgroup"/);
  assert.match(styles, /\.task-ports-horizontal\s*\{[^}]*overflow-x:auto;overflow-y:hidden;/);
  assert.match(styles, /\.task-ports-scroll\s*\{[^}]*overflow-x:hidden;overflow-y:auto;/);
  assert.doesNotMatch(panel, /<div className="task-ports-scroll"/);
});

test("Ports keeps the header outside the vertical scroller and the footer outside the table", () => {
  const header = panel.indexOf('className="task-ports-table-head"');
  const vertical = panel.indexOf('<PortRows rows=');
  const footer = panel.indexOf('className="task-ports-foot"');
  assert.ok(header >= 0 && header < vertical && vertical < footer);
  assert.match(panel,/const PortRows=memo\(function PortRows[\s\S]*?<ScrollView axis="vertical"/);
  assert.match(panel, /className="task-ports-rows" role="presentation"/);
  assert.match(styles, /\.task-ports-table\s*\{[^}]*flex-direction:column;min-width:100%;min-height:0;/);
  assert.match(styles, /@media\(max-width:1120px\)[\s\S]*?\.task-ports-table\s*\{min-width:760px;\}/);
});
test("large port lists use measured viewport rows and keep focused rows mounted",()=>{
  assert.match(panel,/useVirtualizer\(/);assert.match(panel,/ref={virtual.measureElement}/);
  assert.match(panel,/rangeExtractor/);assert.match(panel,/viewportOnKeyDown={navigate}/);
  assert.match(panel,/aria-rowindex={index\+2}/);assert.match(panel,/aria-rowcount={filtered.length\+1}/);
});