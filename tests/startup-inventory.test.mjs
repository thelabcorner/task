import { test } from "node:test";
import assert from "node:assert/strict";
import {
  classifyStartupSource,decorateStartupEntries,selectStartupEntries,startupKey,
} from "../src/lib/startup-inventory.ts";

const registry="HKU\\S-1-5-21-5000\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run";
const machine="HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run";
const folder="C:\\Users\\test\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Startup";
const rows=[
  {name:"Chrome",command:"\"C:\\Program Files\\Chrome\\chrome.exe\" --startup",location:machine,user:"Everyone"},
  {name:"Discord",command:"C:\\Users\\test\\AppData\\Local\\Discord\\Update.exe --processStart Discord.exe",location:registry,user:"TEST\\owner"},
  {name:"Figma Agent",command:"C:\\Figma\\agent.exe",location:folder,user:"TEST\\owner"},
  {name:"app",command:"C:\\App\\app.exe",location:"",user:""},
];
test("WMI source taxonomy identifies registry users, machines, folders and unknown without guessing status",()=>{
  assert.deepEqual(classifyStartupSource(machine),{kind:"registry",label:"Run registry",detail:"Machine",scope:"machine"});
  assert.deepEqual(classifyStartupSource(registry),{kind:"registry",label:"Run registry",detail:"User",scope:"user"});
  assert.equal(classifyStartupSource(folder).kind,"folder");
  assert.equal(classifyStartupSource("HKLM\\Software\\RunOnce").label,"RunOnce registry");
  assert.equal(classifyStartupSource("").kind,"other");
});
test("startup search matches command, source, user and name with stable non-mutating sort",()=>{
  const data=decorateStartupEntries(rows), input=[...data];
  assert.deepEqual(selectStartupEntries(data,"figma","all","name",false).map(r=>r.name),["Figma Agent"]);
  assert.deepEqual(selectStartupEntries(data,"processstart","all","name",false).map(r=>r.name),["Discord"]);
  assert.deepEqual(selectStartupEntries(data,"TEST\\owner","all","name",false).map(r=>r.name),["Discord","Figma Agent"]);
  assert.deepEqual(selectStartupEntries(data,"","folder","name",false).map(r=>r.name),["Figma Agent"]);
  assert.deepEqual(selectStartupEntries(data,"","registry","name",false).map(r=>r.name),["Chrome","Discord"]);
  assert.deepEqual(selectStartupEntries(data,"","all","name",true).map(r=>r.name),["Figma Agent","Discord","Chrome","app"]);
  assert.deepEqual(data,input);
});
test("row identities include all four WMI fields",()=>{
    const a=rows[0],b={...a,command:a.command+" --silent"};
    assert.notEqual(startupKey(a),startupKey(b));
    assert.equal(decorateStartupEntries([a,b])[0].id,startupKey(a));
});
test("same source identity renders once, while different registrations remain independently controllable",()=>{
  const a={...rows[0],id:"registry|HKCU|64|Run|App",sourceKind:"registry",enabled:true};
  const b={...a,enabled:false,detail:"Accidental WOW64 duplicate"};
  const c={...a,id:"registry|HKLM|32|Run|App",location:machine};
  const displayed=decorateStartupEntries([a,b,c]);
  assert.deepEqual(displayed.map(row=>row.id),[a.id,c.id]);
  assert.equal(displayed[0].enabled,true);
});
test("source column retains native registry view to disambiguate genuine machine registrations",()=>{
  const a={...rows[0],id:"machine64",sourceKind:"registry",detail:"Run · 64-bit"};
  const b={...rows[0],id:"machine32",sourceKind:"registry",detail:"Run · 32-bit"};
  const displayed=decorateStartupEntries([a,b]);
  assert.equal(displayed.length,2);
  assert.match(displayed[0].source.detail,/Machine · Run · 64-bit/);
  assert.match(displayed[1].source.detail,/Machine · Run · 32-bit/);
});
test("20,000-entry decoration/filter/sort remains bounded and deterministic",()=>{
  const large=Array.from({length:20_000},(_,i)=>({...rows[i%4],name:"app"+i}));
  const start=performance.now();
  const rendered=selectStartupEntries(decorateStartupEntries(large),"app","all","name",false);
  assert.equal(rendered.length,20_000);
  assert.equal(new Set(rendered.map(r=>r.id)).size,20_000);
  assert(performance.now()-start<2000,"20k rows exceeded generous CPU budget");
});
