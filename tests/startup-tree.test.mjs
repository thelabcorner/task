import {test} from "node:test";
import assert from "node:assert/strict";
import {decorateStartupEntries,selectStartupEntries} from "../src/lib/startup-inventory.ts";
import {buildStartupOutline,startupGroupId,startupGroupState,visibleStartupGroups}
  from "../src/lib/startup-tree.ts";
import {startupExecutable,startupGroupIconExecutable} from "../src/lib/startup-icons.ts";

const make=(name,id,user,command,enabled,statusKnown=true)=>({
  name,id,user,command,location:"HKU\\S-1-5-20\\Software\\Microsoft\\Windows\\CurrentVersion\\Run",
  sourceKind:"registry",enabled,statusKnown,
});
const original=decorateStartupEntries([
  make("OneDriveSetup","wmi|local-service","NT AUTHORITY\\LOCAL SERVICE",
    "C:\\Windows\\System32\\OneDriveSetup.exe /thfirstsetup",false,false),
  make("OneDriveSetup","wmi|network-service","NT AUTHORITY\\NETWORK SERVICE",
    "C:\\Windows\\System32\\OneDriveSetup.exe /thfirstsetup",false,false),
  make("Signal","registry|signal","Current user","C:\\Signal.exe",true),
  make("Parsec","registry|parsec","Current user","C:\\parsec.exe",false),
  make("Parsec","scheduled|parsec","Task Scheduler","C:\\parsec.exe --silent",true),
]);
const sorted=selectStartupEntries(original,"","all","name",false);

test("collapsed tree groups matching names without erasing either native registration",()=>{
  const tree=buildStartupOutline(sorted,true,new Set());
  assert.equal(tree.length,3);
  const group=tree.find(node=>node.kind==="group"&&node.group.name==="OneDriveSetup");
  assert(group);
  assert.equal(group.count,2);
  assert.equal(group.group.accountCount,2);
  assert.equal(group.group.state,"unknown");
  assert.equal(group.expanded,false);
  assert.deepEqual(group.group.entries.map(entry=>entry.id),["wmi|local-service","wmi|network-service"]);
  assert.equal(tree.filter(node=>node.kind==="entry").length,1);
  assert.deepEqual(visibleStartupGroups(sorted).length,2);
});
test("expansion yields real child IDs, fixed-depth SVG-ready connector semantics",()=>{
  const expanded=new Set(visibleStartupGroups(sorted));
  const tree=buildStartupOutline(sorted,true,expanded);
  assert.equal(tree.length,7);
  const index=tree.findIndex(node=>node.kind==="group"&&node.group.name==="OneDriveSetup");
  assert(index>=0);
  assert.equal(tree[index+1].key,"wmi|local-service");
  assert.equal(tree[index+1].depth,1);
  assert.equal(tree[index+1].lastSibling,false);
  assert.equal(tree[index+2].key,"wmi|network-service");
  assert.equal(tree[index+2].lastSibling,true);
  assert.equal(tree[index+2].parentKey,tree[index].key);
});
test("flat view preserves every registration without synthetic rows",()=>{
  const flat=buildStartupOutline(sorted,false,new Set());
  assert.equal(flat.length,original.length);
  assert(flat.every(node=>node.kind==="entry"&&node.depth===0));
  assert.deepEqual(new Set(flat.map(node=>node.key)),new Set(original.map(entry=>entry.id)));
});
test("mixed status is truthful; filtering automatically reveals matching children",()=>{
  const mixed=original.filter(row=>row.name==="Parsec");
  assert.equal(startupGroupState(mixed),"mixed");
  const result=buildStartupOutline(mixed,true,new Set(),true);
  assert.equal(result.length,3);
  assert.equal(result[0].group.state,"mixed");
  const collapsed=buildStartupOutline(mixed,true,new Set(),true,new Set([startupGroupId("Parsec")]));
  assert.equal(collapsed.length,1);
  const enabled=selectStartupEntries(original,"","all","name",false,"enabled");
  const enabledTree=buildStartupOutline(enabled,true,new Set(),true);
  assert(enabledTree.every(node=>node.kind==="entry"));
});
test("case-only naming differences group; changed command and source stay distinct",()=>{
  const rows=decorateStartupEntries([
    make("Parser","a","Current user","C:\\Old\\app.exe",true),
    make("PARSER","b","Task Scheduler","C:\\New\\app.exe",false),
  ]);
  const tree=buildStartupOutline(rows,true,new Set([startupGroupId("parser")]));
  assert.equal(tree.length,3);
  assert.deepEqual(tree.slice(1).map(node=>node.key),["a","b"]);
  assert.equal(tree[0].group.command,"");
});
test("20k duplicates collapse to one group without materializing 20k virtual rows",()=>{
  const rows=decorateStartupEntries(Array.from({length:20_000},(_,i)=>
    make("Repeated",`registration-${i}`,`account-${i%10}`,"C:\\Program.exe",true)));
  const start=performance.now();
  const collapsed=buildStartupOutline(rows,true,new Set());
  assert.equal(collapsed.length,1);
  assert.equal(collapsed[0].count,20_000);
  assert(performance.now()-start<2000,"Tree grouping cost exceeded 2 seconds for 20k registrations");
});
test("group header extracts a real child icon even if multiple startup commands differ",()=>{
  const rows=decorateStartupEntries([
    make("Example","registry|example","Current user",
      '"C:\\Apps\\Example\\Example.exe" --autostart',true),
    make("Example","scheduled|example","Task Scheduler",
      '"C:\\Apps\\Example\\Helper.exe" /startup',true),
  ]);
  const tree=buildStartupOutline(rows,true,new Set());
  assert.equal(tree[0].group.command,"","Differing commands must not be fabricated");
  assert.equal(tree[0].group.iconExecutable,"C:\\Apps\\Example\\Example.exe");
  assert.equal(startupGroupIconExecutable(rows),tree[0].group.iconExecutable);
});
test("icon path validation excludes relative/remote or arbitrary scripts",()=>{
  assert.equal(startupExecutable('"C:\\Program Files\\My App\\app.exe" --silent'),
    "C:\\Program Files\\My App\\app.exe");
  assert.equal(startupExecutable("C:\\Windows\\System32\\OneDriveSetup.exe /thfirstsetup"),
    "C:\\Windows\\System32\\OneDriveSetup.exe");
  for(const command of ["powershell.exe -Command bad", "\\\\server\\share\\app.exe",
    "C:\\Start\\script.bat","", "C:\\Apps\\app.exe:stream", "https://domain.tld/x.exe",
    "C:\\bad\0.exe"]) {
    assert.equal(startupExecutable(command),null,command);
  }
});
test("group without a real executable retains neutral icon fallback",()=>{
  const rows=decorateStartupEntries([
    make("Sample","folder|one","Current user","C:\\Startup\\Sample.lnk",true),
    make("Sample","folder|two","All users","C:\\Startup\\Sample.bat",true),
  ]);
  assert.equal(buildStartupOutline(rows,true,new Set())[0].group.iconExecutable,null);
});
test("app logo outranks a more frequently registered helper binary",()=>{
  const rows=decorateStartupEntries([
    make("ActualApp","one","Task Scheduler","C:\\Apps\\helper.exe --task",true),
    make("ActualApp","two","Task Scheduler","C:\\Apps\\helper.exe --service",true),
    make("ActualApp","three","Current user","C:\\Apps\\ActualApp.exe --tray",true),
  ]);
  assert.equal(startupGroupIconExecutable(rows),"C:\\Apps\\ActualApp.exe");
});