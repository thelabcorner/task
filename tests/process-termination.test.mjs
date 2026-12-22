import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {exactTerminationToken,quickTerminationIdentity,quickTerminationTarget,terminationGesture} from "../src/lib/process-termination.ts";
const row={pid:12912,creationTicks:"134419008001234567",startedAt:1797427200,name:"node.exe"};
const key=row.pid+":"+row.creationTicks;
const keyEvent={key:"Delete",shiftKey:false,ctrlKey:false,metaKey:false,altKey:false,repeat:false};

test("normal Delete confirms; only deliberate Shift+Delete invokes quick end",()=>{
 assert.equal(terminationGesture(keyEvent),"confirm");
 assert.equal(terminationGesture({...keyEvent,shiftKey:true}),"quick");
 for(const modifier of ["ctrlKey","metaKey","altKey","repeat","isComposing"]){
  assert.equal(terminationGesture({...keyEvent,shiftKey:true,[modifier]:true}),null);
  assert.equal(terminationGesture({...keyEvent,[modifier]:true}),null);
 }
 assert.equal(terminationGesture({...keyEvent,key:"Backspace",shiftKey:true}),null);
});
test("quick end preserves exact unsigned 64-bit string identity",()=>{
 assert.deepEqual(quickTerminationIdentity(row),{pid:row.pid,creationTicks:row.creationTicks});
 assert.equal(exactTerminationToken("18446744073709551615"),"18446744073709551615");
 assert.equal(exactTerminationToken("00042"),"42");
 for(const invalid of ["18446744073709551616","0","000","-1","1e16","1.0"," 42","42 ","",null,undefined,Number(row.creationTicks)]){
  assert.equal(exactTerminationToken(invalid),null);
  assert.equal(quickTerminationIdentity({...row,creationTicks:invalid}),null);
 }
 for(const pid of [0,4,-1,4.5,0x100000000,NaN,Infinity])assert.equal(quickTerminationIdentity({...row,pid}),null);
});
test("quick end refuses multiple, hidden, stale and unverified selection identities",()=>{
 assert.equal(quickTerminationTarget([row],1,key,key),row);
 for(const [rows,count,active,visible] of [
  [[row],2,key,key],[[row,{...row,pid:12913}],2,key,key],
  [[row],1,key,null],[[row],1,"old",key],[[row],1,null,key],
  [[{...row,creationTicks:"134419008001234568"}],1,key,key],
  [[{...row,creationTicks:null}],1,row.pid+":"+row.startedAt,row.pid+":"+row.startedAt],
  [[],1,key,key],
 ])assert.equal(quickTerminationTarget(rows,count,active,visible),null);
});
test("quick end stays on existing native exact-handle path, not an unverified PID command",()=>{
 const app=readFileSync(new URL("../src/app.tsx",import.meta.url),"utf8");
 assert.match(app,/quickTerminationTarget\(selectedRows,selection.keys.size,selectedKey,visibleKey\)/);
 assert.match(app,/performTermination\(row,identity.creationTicks,true\)/);
 assert.match(app,/invoke\("terminate_process_exact", \{ pid: row.pid, creationTicks: token \}\)/);
 assert.match(app,/terminationLock.current=true;/);
 const native=readFileSync(new URL("../src-tauri/src/process_control.rs",import.meta.url),"utf8");
 assert.match(native,/require_unprotected_process\(handle.0\)/);
 assert.match(native,/terminate_if\(pid, \|ticks\| ticks == creation_ticks\)/);
});
