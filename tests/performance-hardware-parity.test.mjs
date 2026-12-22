import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const load = path => readFileSync(new URL(path, import.meta.url), "utf8");
const workspace = load("../src/components/performance-workspace.tsx");
const rail = load("../src/components/performance-resource-rail.tsx");
const chart = load("../src/components/performance-chart.tsx");
const nvml = load("../src/components/gpu-performance-dashboard.tsx");
const wddm = load("../src/components/wddm-gpu-dashboard.tsx");
const chrome = load("../src/components/performance-chrome.tsx");
const performanceStyles = load("../src/performance.css");
const hardware = load("../src/components/hardware-panel.tsx");
const hardwareStyles = load("../src/hardware.css");

test("Hardware device navigation mirrors the dense Performance rail", () => {
  assert.match(hardware,/const DEVICE_ROW_PITCH = 40;/);
  assert.match(hardware,/estimateRail = useCallback\(\(\) => DEVICE_ROW_PITCH/);
  assert.match(hardwareStyles,/\.hardware-workspace \.hardware-device-row \{[^}]*height:40px;/);
  assert.match(hardwareStyles,/grid-template-columns:clamp\(240px,21vw,304px\) minmax\(0,1fr\)/);
  assert.match(hardwareStyles,/\.hardware-workspace \.hardware-device-preview \{[^}]*height:28px;[^}]*border:1px solid var\(--wb-line\);[^}]*border-radius:var\(--wb-radius-row\);[^}]*overflow:hidden;/);
  assert.match(hardwareStyles,/\.hardware-workspace \.hardware-device-rail > \.wb-pane-header,[^{}]*\.hardware-workspace \.hardware-device-viewport \{background:transparent;\}/);
  assert.match(hardwareStyles,/\.hardware-workspace \.hardware-rail-header \{[^}]*height:28px;/);
  assert.match(hardwareStyles,/\.hardware-workspace \.hardware-rail-controls \{[^}]*height:32px;/);
  assert.match(hardware,/\{reading\} · \{item.featured.name\}/);
  assert.match(hardware,/data-empty=\{!hasMeasurements\}/);
  assert.match(hardware,/rowHeight=\{DEVICE_ROW_PITCH\}/);
  assert.doesNotMatch(hardwareStyles,/\.hardware-device \.performance-sparkline \{display:none;/);
});

test("Hardware search and sensor filter belong to the virtualized rail", () => {
  const railSource=hardware.slice(hardware.indexOf('<aside className="hardware-device-rail"'),hardware.indexOf('<div className="hardware-detail">'));
  assert.match(railSource,/label="Filter hardware sensors"/);
  assert.match(railSource,/ariaLabel="Sensor category"/);
  assert.match(railSource,/<ScrollView/);
  assert.match(railSource,/Clear filters/);
  assert.match(hardware,/railVirtual.scrollToOffset\(0\)/);
  assert.match(hardware,/setQuery\(""\);setKind\("all"\);searchInput.current\?\.focus\(\)/);
});

test("Resource filters stay with the rail and the detail opens at the selected resource", () => {
  assert.match(workspace, /<div className="performance-detail">/);
  assert.match(workspace, /className="performance-resource-search"/);
  assert.match(workspace, /ariaLabel="Resource category"/);
  assert(rail.indexOf('className="performance-rail-controls"') <
    rail.indexOf('className="performance-rail-scroll"'));
  assert.match(workspace, /<PerformanceHeading name=\{target\.name\}/);
  assert.doesNotMatch(workspace, /Performance metrics|Refresh performance/);
  assert.match(workspace, /aria-label="History summary"/);
  assert.doesNotMatch(workspace, /<Metric name="(?:Current|Samples)"/);
});

test("Performance rail chrome inherits one surface without a contrasting header", () => {
  assert.match(performanceStyles, /\.performance-workspace \.performance-rail > \.wb-pane-header,\s*\.performance-workspace \.performance-rail > \.wb-pane-footer,\s*\.performance-workspace \.performance-rail \.performance-rail-scroll,\s*\.performance-workspace \.performance-rail \.performance-rail-viewport\s*\{\s*background: transparent;/);
  assert.match(performanceStyles, /\.performance-rail-controls\s*\{[^}]*border-bottom: 1px solid var\(--wb-line\);/);
});

test("Virtual resource navigation shares its row pitch with CSS and keeps keys local", () => {
  const pitch = rail.match(/const ROW_PITCH = (\d+);/)?.[1];
  assert.ok(pitch);
  assert.equal(Number(pitch),40,"Dense two-line resource rows should retain their fixed 40px pitch");
  assert.match(performanceStyles, new RegExp(`\\.performance-resource-row\\s*\\{[^}]*height: ${pitch}px;`));
  assert.match(rail, /viewportOnKeyDown=\{handleKeyDown\}/);
  assert.match(rail, /Clear filters/);
  assert.match(rail, /previousFilter\.current === filterKey/);
  assert.match(rail, /virtual\.scrollToOffset\(0\)/);
});

test("Performance rail gives resource names a stable column beside their sparkline", () => {
  assert.match(rail, /<span className="resource-item-copy">[\s\S]*?<PerformanceSparkline/,
    "resource labels should precede the trailing sparkline in source order");
  assert.match(performanceStyles, /grid-template-columns: clamp\(240px, 21vw, 304px\) minmax\(0, 1fr\)/);
  assert.match(performanceStyles, /grid-template-columns: minmax\(0, 1fr\) 80px/);
  assert.match(performanceStyles, /\.performance-rail \.resource-item-copy strong \{[\s\S]*?text-overflow: ellipsis;[\s\S]*?white-space: nowrap;/);
  assert.match(performanceStyles, /\.performance-rail \.resource-item-preview \{[^}]*grid-column:2;[^}]*height:28px;[^}]*border:1px solid var\(--wb-line\);[^}]*border-radius:var\(--wb-radius-row\);[^}]*overflow:hidden;/);
  assert.doesNotMatch(rail,/performance-rail-caption/);
  assert.match(performanceStyles,/\.performance-rail \.resource-item-copy small \{[^}]*white-space:nowrap;[^}]*line-height:13px;/);
  assert.match(workspace,/detail:\(active \? percent\(disk.activePercent!\)/);
  assert.match(performanceStyles, /\.performance-rail \.performance-sparkline \{[^}]*width:100%; height:100%;/);
  assert.match(rail, /data-empty=\{measured===0\}/);
  assert.match(rail, /measured===0 && <span className="resource-item-preview-empty">—<\/span>/);
  assert.match(rail, /title="Resources"/);
  assert.match(rail, /resources.length===totalCount \? totalCount : resources.length\+" \/ "\+totalCount/);
  assert.match(performanceStyles, /\.performance-rail \.resource-item\.active \{[\s\S]*?var\(--wb-selected\)/);
  assert.match(performanceStyles, /\.performance-rail \.resource-item\.active::before \{[\s\S]*?width: 3px;[\s\S]*?height: 16px;[\s\S]*?var\(--wb-accent\)/,
    "selected rail rows carry the 3x16 accent pill");
});

test("History has a single reading and a shared set of graph controls", () => {
  assert.match(chart, /<h3>\{props\.label\}<\/h3>/);
  assert.equal([...chart.matchAll(/className="performance-chart-reading"/g)].length,1);
  assert.match(chart, /<PerformanceGraphActions/);
  assert.equal([...chrome.matchAll(/aria-label="History window"/g)].length,1);
  assert.equal([...chrome.matchAll(/className="performance-graph-icon"/g)].length,2);
  assert.match(chrome, /aria-pressed=\{grid\}/);
  assert.match(chrome, /paused \? "Resume history" : "Pause history"/);
  assert.match(performanceStyles, /\.performance-graph\[data-mode="logical"\]\s*\{\s*--performance-plot-height: clamp\(350px,60vh,700px\)/);
});

test("NVIDIA and Windows GPU inspectors use the same measurement header and graph controls", () => {
  for (const source of [nvml, wddm]) {
    assert.match(source, /<PerformanceHeading name=/);
    assert.match(source, /<PerformanceGraphActions grid=\{grid\} onGrid=\{onGrid\} anchorAt=\{anchorAt\}\/>/);
    assert.match(source, /\.\.\.timelineMenuEntries\(anchorAt\)/,
      "every GPU inspector offers the shared Pause/Live and span menu");
    assert.doesNotMatch(source, /Pause graphs|Resume graphs|60 seconds|90 seconds/,
      "no private pause or 60/90 s history remains on GPU inspectors");
    assert.match(source, /<details className="performance-counter-note">/);
  }
});
