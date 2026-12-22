import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {test} from "node:test";

const source=(name)=>readFileSync(new URL("../src/components/"+name,import.meta.url),"utf8");

test("physical disk active-time series always renders as a percent, even when current counter disappears",()=>{
  const workspace=source("performance-workspace.tsx");
  assert.match(workspace,/values:histories\["disk:" \+ disk\.instance\]/);
  assert.match(workspace,/percent:true,available:active/);
  assert.match(workspace,/tone=\{graph\.tone\} percent=\{graph\.percent\}/);
  assert.doesNotMatch(workspace,/percent:active,available/);
  assert.match(workspace,/Active time unavailable/);
});

test("chart scale, upper axis and tooltip all use the same explicit percent flag",()=>{
  const chart=source("performance-chart.tsx");
  assert.match(chart,/percent:\s*boolean;/);
  assert.match(chart,/if\(!p\.percent\)/);
  assert.match(chart,/const reading=p\.percent \?/);
  // Percent graphs keep the familiar 100% ceiling unless a measured source
  // (PDH Processor Utility) legitimately exceeds it; then the axis states the
  // expanded ceiling instead of silently clamping the trace at 100%.
  assert.match(chart,/const percentMax=percentScaleMax\(props\)/);
  assert.match(chart,/percentMax>100\?"Peak "\+percentMax\+"%":"100%"/);
  assert.match(chart,/data-percent-max=/);
  assert.match(chart,/let max=p\.percent \? percentScaleMax\(p\) : 1/);
  assert.doesNotMatch(chart,/let max=100;\s*if\(!p\.percent\)/,
    "percent mode must not hard-code the plot maximum to 100");
  assert.doesNotMatch(chart,/p\.tone==="network"\|\|p\.tone==="disk"\)/);
});

test("physical disk Active time and throughput remain distinct in the device table",()=>{
  const panel=source("physical-disk-panel.tsx");
  assert.match(panel,/\["active", "Active time"\]/);
  assert.match(panel,/formatRate\(disk\.readBytesPerSec/);
  assert.match(panel,/formatRate\(disk\.writeBytesPerSec/);
  assert.match(panel,/number\(disk\.activePercent, "%"\)/);
});
