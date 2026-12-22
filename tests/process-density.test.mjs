import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {
 PROCESS_DENSITIES,PROCESS_DENSITY_OPTIONS,processRowHeight,nextProcessDensity,legacyProcessDensity
} from "../src/lib/process-density.ts";
import {sanitizeWorkspace,restoreWorkspace,WORKSPACE_STORAGE_KEY} from "../src/lib/workspace-preferences.ts";
import {treeRailGeometry} from "../src/lib/process-tree-geometry.ts";

const load=(path)=>readFileSync(new URL(path,import.meta.url),"utf8");
const session=(preferences)=>({
 getItem(key){return key===WORKSPACE_STORAGE_KEY?JSON.stringify({version:1,preferences}):null;}
});
test("compact 18px / medium 30px / wide 36px retain exact prior two heights",()=>{
 assert.deepEqual([...PROCESS_DENSITIES],["compact","medium","wide"]);
 assert.deepEqual(PROCESS_DENSITY_OPTIONS.map(x=>[x.value,x.label]),
  [["compact","Compact"],["medium","Medium"],["wide","Wide"]]);
 assert.deepEqual(PROCESS_DENSITIES.map(processRowHeight),[18,30,36]);
 assert.deepEqual(PROCESS_DENSITIES.map(nextProcessDensity),["medium","wide","compact"]);
 assert.equal(legacyProcessDensity(true),"medium");
 assert.equal(legacyProcessDensity(false),"wide");
});
test("existing dense boolean maps to medium and wide without overriding explicit compact",()=>{
 assert.equal(restoreWorkspace(session({dense:true})).processDensity,"medium");
 assert.equal(restoreWorkspace(session({dense:false})).processDensity,"wide");
 assert.equal(restoreWorkspace({getItem(k){return k==="task.dense"?"false":null;}}).processDensity,"wide");
 assert.equal(sanitizeWorkspace({processDensity:"compact",dense:false}).processDensity,"compact");
 assert.equal(sanitizeWorkspace({processDensity:"compact",dense:false}).dense,true);
 assert.equal(sanitizeWorkspace({processDensity:"prototype"}).processDensity,"medium");
 assert.equal(restoreWorkspace(session({processDensity:"compact"})).processDensity,"compact");
});
test("virtual height, process glyphs and ancestor connector use one pixel pitch",()=>{
 const grid=load("../src/components/process-table.tsx");
 assert.match(grid,/const rowPitch = processRowHeight\(rowDensity\)/);
 assert.match(grid,/height: rowHeight/);
 assert.match(grid,/rowHeight={rowHeight}/);
 assert.match(grid,/rowHeight={rowPitch}/);
 assert.match(grid,/viewport.scrollTop = viewport.scrollTop \/ previous \* rowPitch/);
 assert.match(grid,/data-process-density={rowDensity}/);
 for(const size of [18,30,36]){
  const geometry=treeRailGeometry(2,null,false,true,true,size);
  assert.match(geometry.path,new RegExp("V"+size+"(?:\\b|$)"));
 }
});
test("ultra compact styles retain the solid boxed 14px tree control",()=>{
 const css=load("../src/process-density.css");
 assert.match(css,/data-process-density="compact"/);
 assert.match(css,/font-size:10\.75px/);
 assert.match(css,/height:14px;width:14px;min-height:14px;min-width:14px/);
 assert.match(css,/height:14px;\s*width:14px;/);
});
test("the Processes toolbar and Settings expose one 3-option shared accessible control",()=>{
 const app=load("../src/app.tsx");
 assert.match(app,/useWorkspacePreference\("processDensity"\)/);
 assert.match(app,/ariaLabel="Process row density"/);
 assert.match(app,/ariaLabel="Process row density in settings"/);
 assert.match(app,/options={PROCESS_DENSITY_OPTIONS} onChange={changeDensity}/);
 assert.match(app,/density={processDensity}/);
 const picker=load("../src/components/compact-select.tsx");
  assert.match(picker,/radio:true,checked:option.value===value/);
  assert.match(picker,/<DesktopMenuButton/);
});
