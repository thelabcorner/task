import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {recordedProcessRows,recordedProcessIdentity,compareRecordedRows}
  from "../src/lib/flight-recorder-presenters.ts";

const item=(pid,creationTicks,cpu=10,memory=1024,ioBytesPerSec=200)=>({
  pid,creationTicks,startedAt:1700000000,name:"editor.exe",
  cpu,memory,ioBytesPerSec,
});
const capture=(sets={},memoryKind="private")=>({
  sequence:42,capturedAt:1792000000000,processCount:800,
  memoryKind,topCpu:sets.topCpu??[],topMemory:sets.topMemory??[],
  topIo:sets.topIo??[],
});
test("historical Processes adapter deduplicates top-N leader sets by native identity",()=>{
  const a=item(7,"133800000000000000",35,2048,200);
  const b=item(9,"133810000000000000",14,4096,400);
  const rows=recordedProcessRows(capture({
    topCpu:[a],topMemory:[b,a],topIo:[a],
  }));
  assert.equal(rows.length,2);
  assert.deepEqual(rows.map(row=>row.pid),[7,9]);
  assert.equal(rows[0].cpu,35);
  assert.equal(rows[0].memory,2048);
  assert.equal(rows[0].recordedIoBytesPerSec,200);
  assert.equal(rows[0].executable,null);
  assert.equal(rows[0].parentPid,null);
  assert.ok(Number.isNaN(rows[0].readBytesPerSec));
  assert.ok(Number.isNaN(rows[0].writtenBytesPerSec));
});
test("historical process rows retain executable references for shared cached icons",()=>{
  const historical=capture({topCpu:[{...item(7,"133800000000000000"),
    executable:"C:\\Program Files\\Example\\editor.exe"}]});
  assert.equal(recordedProcessRows(historical)[0].executable,
    "C:\\Program Files\\Example\\editor.exe");
  assert.equal(recordedProcessRows(capture({topCpu:[item(7,"1")]}))[0].executable,null,
    "Legacy archived samples without executable references remain supported");
  const page=readFileSync(new URL("../src/components/flight-recorder-workspace.tsx",import.meta.url),"utf8");
  assert.match(page,/ProcessIcon executable=\{selectedProcess\.executable\}/);
});
test("recorded identity never joins recycled PID across creation generations",()=>{
  const old=item(125,"133800000000000100");
  const next=item(125,"133800000000000200");
  const rows=recordedProcessRows(capture({topCpu:[old],topIo:[next]}));
  assert.equal(rows.length,2);
  assert.notEqual(recordedProcessIdentity(old),recordedProcessIdentity(next));
  assert.notEqual(rows[0].creationTicks,rows[1].creationTicks);
});
test("memory absent in a captured frame is unavailable instead of observed zero",()=>{
  const rows=recordedProcessRows(capture({topCpu:[item(1,"12",22,555,333)]},"unavailable"));
  assert.ok(Number.isNaN(rows[0].memory));
  assert.equal(rows[0].recordedIoBytesPerSec,333);
});
test("sort historical aggregate I/O, never unrecorded read/write channels",()=>{
  const low=item(5,"51",7,200,100);
  const high=item(6,"61",12,300,900);
  const rows=recordedProcessRows(capture({topIo:[low,high]}));
  rows.sort((a,b)=>compareRecordedRows(a,b,"ioBytesPerSec",true));
  assert.deepEqual(rows.map(row=>row.pid),[6,5]);
  rows.sort((a,b)=>compareRecordedRows(a,b,"ioBytesPerSec",false));
  assert.deepEqual(rows.map(row=>row.pid),[5,6]);
});
test("missing historical readings sort after actual measurements in either direction",()=>{
  const rows=recordedProcessRows(capture({topCpu:[
    item(5,"5",NaN,300,1),item(4,"4",0,100,2),
  ]}));
  const ascending=[...rows].sort((a,b)=>compareRecordedRows(a,b,"cpu",false));
  const descending=[...rows].sort((a,b)=>compareRecordedRows(a,b,"cpu",true));
  assert.equal(ascending.at(-1).pid,5);
  assert.equal(descending.at(-1).pid,5);
  assert.equal(ascending[0].cpu,0);
});
test("processes mode retains a separate recording ScrollView above the real Processes table",()=>{
  const page=readFileSync(new URL("../src/components/flight-recorder-workspace.tsx",import.meta.url),"utf8");
  assert.match(page,/className=\{cn\("fr-workbench-body",showProcesses&&"fr-workbench-stacked"\)\}/);
  assert.doesNotMatch(page,/\{key:"processes" as const,label:"Processes"\}/);
  assert.match(page,/const \[showProcesses,setShowProcesses\]=useState\(true\)/);
  const timeline=page.indexOf('<ScrollView label="Recording timeline"');
  const splitter=page.indexOf('className="fr-horizontal-splitter"');
  const processes=page.indexOf("<RecordedProcessTable frame=");
  assert.ok(timeline>=0&&splitter>timeline&&processes>splitter,
    "Timeline, separator, and process table must be siblings in that order");
  assert.match(page,/onPointerMove=\{event=>\{/);
  assert.match(page,/onKeyDown=\{splitKeyboard\}/);
  const table=readFileSync(new URL("../src/components/recorded-process-table.tsx",import.meta.url),"utf8");
  assert.match(table,/<ProcessTable historical columnStorageKey="task.recorder.column-widths.v1"/);
  assert.match(table,/onSelect=\{onSelection\} onSelectAll=\{onAll\}/,
    "Recorded table uses the same modifier/range selection reducer as Processes");
  assert.match(table,/onOpenLiveContext\(source,x,y,selected\)/,
    "Running historical identities route native actions through the original controller");
  const style=readFileSync(new URL("../src/flight-recorder-workbench.css",import.meta.url),"utf8");
  assert.match(style,/grid-template-rows:minmax\(0,var\(--fr-trace-share,60%\)\) 6px minmax\(0,1fr\)/);
});
