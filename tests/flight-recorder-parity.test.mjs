import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {recorderHeaderHistory} from "../src/lib/recorder-header-history.ts";
import {runningRecordedIdentities} from "../src/lib/recorder-process-status.ts";

const frame=(sequence,options={})=>({
  sequence,recordingSession:"capture-A",capturedAt:1_790_000_000_000+sequence*1000,
  cpu:sequence,usedMemory:sequence*1_000,totalMemory:10_000,
  totalIoBytesPerSec:sequence*100,
  readBytesPerSec:sequence*30,writtenBytesPerSec:sequence*70,
  topCpu:[],topIo:[],...options,
});
const historical=(pid,ticks)=>({
  pid,creationTicks:ticks,startedAt:1_720_000_000,
  name:"editor.exe",cpu:10,memory:2_000,ioBytesPerSec:100,
});
const live=(pid,ticks)=>({
  pid,creationTicks:ticks,startedAt:1_720_000_000,
  name:"editor.exe",executable:null,parentPid:0,
  cpu:10,memory:2_000,virtualMemory:3_000,readBytesPerSec:0,writtenBytesPerSec:0,
});

test("recorder header trends show actual frames through the selected frame, never future frames",()=>{
  const frames=Array.from({length:10},(_,i)=>frame(i+1));
  const observed=recorderHeaderHistory(frames,frames[4]);
  assert.deepEqual(observed.cpu,[1,2,3,4,5]);
  assert.deepEqual(observed.memory,[10,20,30,40,50]);
  assert.deepEqual(observed.ioBytesPerSec,[100,200,300,400,500]);
  assert.deepEqual(observed.readBytesPerSec,[30,60,90,120,150]);
  assert.equal(observed.capturedAt.at(-1),frames[4].capturedAt);
});
test("historical header series is bounded to 90 observations and does not merge different archive sessions",()=>{
  const frames=Array.from({length:135},(_,i)=>frame(i+1));
  assert.deepEqual(recorderHeaderHistory(frames,frames.at(-1)).cpu,
    Array.from({length:90},(_,i)=>i+46));
  frames[133]={...frames[133],recordingSession:"capture-B"};
  frames[134]={...frames[134],recordingSession:"capture-B"};
  assert.deepEqual(recorderHeaderHistory(frames,frames.at(-1)).cpu,[134,135]);
  assert.deepEqual(recorderHeaderHistory(frames,{...frames[134],sequence:999}).cpu,[]);
});
test("missing older read/write attribution stays unavailable; combined I/O remains observed",()=>{
  const old=frame(1,{readBytesPerSec:undefined,writtenBytesPerSec:undefined});
  const observed=recorderHeaderHistory([old],old);
  assert(Number.isNaN(observed.readBytesPerSec[0]));
  assert(Number.isNaN(observed.writtenBytesPerSec[0]));
  assert.deepEqual(observed.ioBytesPerSec,[100]);
});
test("native identity distinguishes running, ended, recycled, and unknown recorded processes",()=>{
  const recorded=[historical(25,"133700000000010001"),historical(26,"133700000000010002")];
  assert.equal(runningRecordedIdentities(recorded,null),null,
    "Missing live snapshot must not render all historical processes as ended");
  const matches=runningRecordedIdentities(recorded,[
    live(25,"133700000000010001"),live(26,"133700000000010003"),
  ]);
  assert(matches.has("25:133700000000010001"));
  assert(!matches.has("26:133700000000010002"),
    "A recycled PID must not inherit the prior process's running status");
  assert.deepEqual([...runningRecordedIdentities(recorded,[])],[]);
  const withoutTicks=historical(30,null);
  assert(runningRecordedIdentities([withoutTicks],[live(30,null)])
    .has("30:1720000000"),"Legacy records match only when both lack creation ticks");
  assert(!runningRecordedIdentities([withoutTicks],[live(30,"133700000000010007")])
    .has("30:1720000000"));
});
test("live historical context uses the original App mutation/confirmation route",()=>{
  const app=readFileSync(new URL("../src/app.tsx",import.meta.url),"utf8");
  const recorded=readFileSync(new URL("../src/components/recorded-process-table.tsx",import.meta.url),"utf8");
  const menu=readFileSync(new URL("../src/components/process-context-menu.tsx",import.meta.url),"utf8");
  assert.match(app,/openContext\(x,y,processKey\(current\),undefined,\{row,selection:selected\}\)/);
  assert.match(app,/findCurrentIdentity\(source,snapshot\.rows\)/);
  assert.match(app,/onTerminate=\{\(\) => requestTerminate\(contextMenu\.key\)\}/);
  assert.match(recorded,/runningKeys\?\.has\(key\)&&onOpenLiveContext/);
  assert.match(menu,/historicalStatus==="ended"/);
  assert.match(menu,/onCopyRecorded/);
});
test("the shared tooltip wraps at constrained viewport width instead of overflowing",()=>{
  const css=readFileSync(new URL("../src/process-grid-polish.css",import.meta.url),"utf8");
  assert.match(css,/width: min\(272px, calc\(100vw - 16px\)\)/);
  assert.match(css,/\.task-header-trend-peek-foot\s*\{[^}]*flex-wrap: wrap/s);
  const graph=readFileSync(new URL("../src/components/header-metric-trend.tsx",import.meta.url),"utf8");
  assert.match(graph,/Math\.min\(272,Math\.max\(0,innerWidth-16\)\)/);
});

test("recorder and live Processes share column visibility and complete ordering, not widths",()=>{
  const app=readFileSync(new URL("../src/app.tsx",import.meta.url),"utf8");
  const recorded=readFileSync(new URL("../src/components/recorded-process-table.tsx",import.meta.url),"utf8");
  assert.match(app,/useWorkspacePreference\("visibleColumns"\)/);
  assert.match(app,/useWorkspacePreference\("processColumnOrder"\)/);
  assert.match(recorded,/useWorkspacePreference\("visibleColumns"\)/);
  assert.match(recorded,/useWorkspacePreference\("processColumnOrder"\)/);
  assert.match(recorded,/ProcessColumnPicker columns=\{columns\} order=\{columnOrder\}/);
  assert.match(recorded,/visibleColumns=\{columns\} columnOrder=\{columnOrder\}/);
  assert.match(recorded,/onChangeColumns=\{onChangeColumns\}/);
  assert.doesNotMatch(recorded,/task\.recorder\.columns\.v2|readColumns\(\)/,
    "Independent recorder column preferences would drift from live Processes");
  assert.match(recorded,/columnStorageKey="task\.recorder\.column-widths\.v1"/,
    "The narrower recorder pane retains its own width layout");
  assert.match(recorded,/columns\.includes\(sortKey\)/,
    "Hiding the current recorder sort column chooses a visible sort instead");
});
