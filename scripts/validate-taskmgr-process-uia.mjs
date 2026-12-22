#!/usr/bin/env node
/**
 * Qualify a real Microsoft Task Manager UIA Processes-tab observation.
 * Strictly a diagnostic; its undocumented AutomationId PID encoding is not
 * Task's production API and cannot certify application grouping.
 */
import {readFile} from "node:fs/promises";
import {pathToFileURL} from "node:url";
const uint32=n=>Number.isSafeInteger(n)&&n>=0&&n<=0xffffffff;
const pid=n=>uint32(n)&&n>4;
const count=n=>Number.isSafeInteger(n)&&n>=0;
const birth=s=>typeof s==="string"&&/^[1-9]\d{0,19}$/.test(s)&&
  BigInt(s)<=18446744073709551615n;
const orderedUnique=numbers=>numbers.length===new Set(numbers).size &&
  numbers.every((id,i)=>i===0||numbers[i-1]<id);

export function qualifyTaskmgrUia(data) {
  const errors=[];
  const fail=reason=>errors.push(reason);
  if(!data||typeof data!=="object"||Array.isArray(data))
    return {passed:false,errors:["Missing UIA evidence object"]};
  if(data.type!=="microsoftTaskManagerProcessUiaAudit")fail("Unexpected source");
  if(!data.inspectedProcesses)fail("Processes tab was not actually inspected");
  if(!data.originalTabRestored||!data.minimizationRestored)
    fail("Original Task Manager desktop state not confirmed restored");
  if(data.concurrentUserNavigationDetected!==false)
    fail("Concurrent user navigation detected or unavailable");
  if(typeof data.initialMinimized!=="boolean")fail("Missing original minimized state");
  if(!pid(data.taskManagerPid)||!birth(data.taskManagerCreationTicks))
    fail("Unverified Task Manager process identity");
  if(!count(data.observedUnixMs)||data.observedUnixMs===0)fail("Invalid observation time");
  if(!count(data.rawUiTreeItems)||!data.rawUiTreeItems||
    !count(data.processRowsWithPid)||!data.processRowsWithPid||
    !count(data.uniqueCandidateProcessPids)||
    !count(data.unparseableProcessRows)||
    !count(data.stableWin32RosterSize)||
    !count(data.matchedStableRowCount))
      fail("Malformed UIA/Win32 observation counters");
  if(typeof data.durationMs!=="number"||!Number.isFinite(data.durationMs)||
    data.durationMs<=0)fail("Invalid acquisition duration");
  if(typeof data.uiPidSource!=="string"||!data.uiPidSource.includes("Undocumented"))
    fail("Undocumented UIA PID interpretation lacks qualification");
  if(!Array.isArray(data.processRows)||!Array.isArray(data.stableWin32Processes))
    return {passed:false,errors:[...errors,"Missing UIA or Win32 roster arrays"]};
  if(data.processRows.length!==data.processRowsWithPid||
      data.stableWin32Processes.length!==data.stableWin32RosterSize)
    fail("Roster lengths do not reconcile");
  if(data.processRowsWithPid+data.unparseableProcessRows>data.rawUiTreeItems)
    fail("Row candidates exceed discovered UIA TreeItems");
  const rows=new Set(),stable=new Map();
  for(const item of data.processRows) {
    if(!item||!pid(item.pid)||typeof item.offscreen!=="boolean") {
      fail("Malformed UIA PID row");continue;
    }
    if(rows.has(item.pid))fail("Duplicate UIA PID row");
    rows.add(item.pid);
  }
  for(const item of data.stableWin32Processes) {
    if(!item||!uint32(item.pid)||!birth(item.creationTicks)) {
      fail("Malformed stable Win32 process identity");continue;
    }
    if(stable.has(item.pid))fail("Duplicate stable Win32 PID");
    stable.set(item.pid,item.creationTicks);
  }
  if(rows.size!==data.uniqueCandidateProcessPids)
    fail("Unique UIA PID count inconsistent");
  let matched=0;
  for(const id of rows)if(stable.has(id))matched++;
  if(matched!==data.matchedStableRowCount)
    fail("Stable PID intersection does not reconcile");
  const missing=[...stable.keys()].filter(id=>id>4&&!rows.has(id))
    .sort((a,b)=>a-b);
  const extra=[...rows].filter(id=>!stable.has(id))
    .sort((a,b)=>a-b);
  for(const [field,expected] of [
    ["missingEligibleStablePids",missing],["uiOnlyCandidatePids",extra]
  ]) {
    const actual=data[field];
    if(!Array.isArray(actual)||!actual.every(pid)||
        !orderedUnique(actual)||JSON.stringify(actual)!==JSON.stringify(expected))
      fail(field+" does not reconcile");
  }
  const eligible=[...stable.keys()].filter(id=>id>4).length;
  return {passed:errors.length===0,errors,summary:{
    uiProcessRows:rows.size,stableWin32Pids:stable.size,eligibleStableWin32Pids:eligible,
    matchedStablePids:matched,missingStablePids:missing.length,uiOnlyPids:extra.length,
    coverageOfEligibleStable:eligible?matched/eligible:null,
    currentViewRestored:true,rawUiTreeItems:data.rawUiTreeItems,
  }};
}

async function main(){
  const file=process.argv[2];
  if(!file||process.argv.length!==3)throw Error("Usage: node validate-taskmgr-process-uia.mjs <file.json>");
  const result=qualifyTaskmgrUia(JSON.parse(await readFile(file,"utf8")));
  process.stdout.write(JSON.stringify(result,null,2)+"\n");
  if(!result.passed)process.exitCode=1;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)
  main().catch(e=>{console.error(e.message);process.exitCode=1;});
