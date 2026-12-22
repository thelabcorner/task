import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {test} from "node:test";

const source=(name)=>readFileSync(new URL("../"+name,import.meta.url),"utf8");
const config=JSON.parse(source("src-tauri/tauri.conf.json"));
const capabilities=JSON.parse(source("src-tauri/capabilities/default.json"));

test("Task uses a frameless normal desktop window, never fullscreen or non-resizable",()=>{
  const windows=config.app.windows;
  assert.equal(windows.length,1,"One authoritative native main window");
  const main=windows[0];
  assert.equal(main.decorations,false);
  assert.equal(main.resizable,true);
  assert.equal(main.fullscreen??false,false);
  assert.equal(main.transparent??false,false);
  assert(main.minWidth>=600&&main.minHeight>=450);
  assert(main.height>main.minHeight);
});

test("window commands are narrowly permitted on the native main window only",()=>{
  assert.deepEqual(capabilities.windows,["main"]);
  for(const permission of [
    "core:window:allow-minimize",
    "core:window:allow-close",
    "core:window:allow-toggle-maximize",
    "core:window:allow-is-maximized",
    "core:window:allow-start-dragging",
  ])assert(capabilities.permissions.includes(permission),permission);
  assert(capabilities.permissions.includes("core:window:allow-set-always-on-top"),
    "Task Manager parity requires scoped always-on-top permission");
  for(const permission of ["core:window:allow-set-position",
    "core:window:allow-set-size","core:window:allow-set-fullscreen"])
    assert(!capabilities.permissions.includes(permission),
      "No unrelated window positioning or fullscreen privileges: "+permission);
});

test("only the noninteractive command-bar surface is draggable",()=>{
  const app=source("src/app.tsx");
  const buttons=source("src/components/desktop-window-controls.tsx");
  assert.match(app,/toolbar-window-drag" data-tauri-drag-region=/);
  assert.match(app,/DesktopWindowControls\/>/);
  assert.match(app,/nativeRuntime && "has-native-caption"/);
  assert(!/data-tauri-drag-region/.test(buttons),
    "Window caption buttons must remain clickable rather than start window dragging");
  for(const text of ["Minimize window","Restore window","Maximize window","Close window"])
    assert(buttons.includes(text),"Accessible control missing: "+text);
  assert.match(buttons,/\.onResized\(schedule\)/);
  assert.match(buttons,/\.isMaximized\(\)/);
});

test("frameless chrome honors compact Task spacing and reduced motion",()=>{
  const css=source("src/window-chrome.css");
  assert.match(css,/height:100%/);
  assert.match(css,/\.toolbar-window-drag\s*\{/);
  assert.match(css,/min-width:36px/);
  assert.match(css,/prefers-reduced-motion:reduce/);
  assert.match(css,/\.window-caption-close:hover/);
});
