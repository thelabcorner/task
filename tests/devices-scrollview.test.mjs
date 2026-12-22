import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
const load=path=>readFileSync(new URL("../src/"+path,import.meta.url),"utf8");
const scroll=load("scroll-view.css"),desktop=load("desktop.css"),css=load("devices.css");
const panel=load("components/devices-panel.tsx"),manager=load("components/device-manager-panel.tsx"),wireless=load("components/wireless-device-panel.tsx");
const bluetooth=load("components/bluetooth-manager-panel.tsx");
const rule=(source,selector)=>source.split(selector+"{")[1]?.split("}")[0]??"";
test("ScrollView enables native scrolling on its declared axis without consumer-specific CSS",()=>{
 assert.match(scroll,/:where\(\.task-scroll-view\[data-axis="vertical"\] > \.task-scroll-viewport\)\s*\{\s*overflow-x: hidden;\s*overflow-y: auto;/);
 assert.match(scroll,/:where\(\.task-scroll-view\[data-axis="horizontal"\] > \.task-scroll-viewport\)\s*\{\s*overflow-x: auto;\s*overflow-y: hidden;/);
 assert.match(scroll,/scrollbar-width: none !important/);
});
test("Devices shell and all scroll owners are bounded; chrome does not shrink",()=>{
 assert.match(desktop,/\.app-main\.main-devices\s*\{[^}]*overflow:hidden;[^}]*min-height:0/);
 for(const selector of [".devices-workspace",".devices-list",".pnp-workspace",".pnp-split",".pnp-scroll,.pnp-inspector-scroll",".wireless-workspace",".wireless-scroll",".bt-workspace",".bt-split",".bt-scroll"]){
  const body=rule(css,selector);
  assert.match(body,/flex:1 1 0/,selector);
  assert.match(body,/min-height:0/,selector);
  assert.match(body,/min-width:0/,selector);
 }
 assert.match(rule(css,".pnp-split"),/grid-template-rows:minmax\(0,1fr\)/);
 assert.match(rule(css,".devices-workspace > :is(.hardware-toolbar,.devices-tabs,.hardware-controls,.hardware-footer,.pnp-message)"),/flex:none/);
 assert.match(rule(css,".devices-list"),/overflow:hidden/);
 assert.doesNotMatch(css,/\.devices-list\s*\{[^}]*overflow:auto/);
});
test("Every device category and both manager panes use shared ScrollView",()=>{
 for(const label of ["Disk volumes","Network interfaces","GPU sensor readings"])assert.ok(panel.includes('<ScrollView className="devices-list" label="'+label+'"'));
 assert.match(wireless,/<ScrollView label=\{wifi\?"Wi-Fi inventory":"Bluetooth inventory"\} className="wireless-scroll"/);
 assert.match(manager,/<ScrollView label="Device inventory" className="pnp-scroll" viewportRef=\{viewport\}/);
 assert.match(manager,/<ScrollView label="Device properties" className="pnp-inspector-scroll"/);
 assert.match(manager,/contentSizeKey=\{virtual.getTotalSize\(\)\}/);
 assert.match(panel,/<BluetoothManagerPanel/);
 assert.match(bluetooth,/<ScrollView label="Bluetooth device list" className="bt-scroll"/);
 assert.match(bluetooth,/<ScrollView label="Bluetooth details" className="bt-scroll"/);
});
