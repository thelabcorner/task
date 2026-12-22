import {test} from "node:test";
import assert from "node:assert/strict";
import {readdirSync,readFileSync} from "node:fs";
import {join} from "node:path";
import {fileURLToPath} from "node:url";

const src=fileURLToPath(new URL("../src/",import.meta.url));
const read=path=>readFileSync(join(src,path),"utf8");
function* sources(dir){
  for(const item of readdirSync(dir,{withFileTypes:true})){
    const path=join(dir,item.name);
    if(item.isDirectory())yield* sources(path);
    else if(/\.(?:tsx|css)$/.test(item.name))yield path;
  }
}
test("all application action and discrete-choice menus share the desktop renderer",()=>{
  for(const path of sources(src)){
    const source=readFileSync(path,"utf8");
    assert.doesNotMatch(source,/<select\b|\bcompact-select-menu\b|\bfr-popup-menu\b/,path);
    if(!path.endsWith("desktop-context-menu.tsx"))
      assert.doesNotMatch(source,/role=["']menu(?:item(?:radio|checkbox)?)?["']/,path);
  }
  assert.match(read("components/compact-select.tsx"),/<DesktopMenuButton/);
  assert.match(read("components/settings-select.tsx"),/<CompactSelect/);
  assert.match(read("components/desktop-menu-button.tsx"),/<DesktopContextMenu/);
  assert.match(read("components/desktop-context-menu.tsx"),/<ScrollView/);
});
test("native policy selectors remain draft-only and dialog Escape does not close through an open menu",()=>{
  const policy=read("components/process-eco-qos-fields.tsx");
  assert.match(policy,/onChange=\{setChoice\}/);
  assert.match(policy,/onClick=\{\(\)=>setPending\(choice\)\}/);
  assert.match(read("components/startup-mutation-dialog.tsx"),/useModalInteraction\(true,onClose,busy/);
  const modal=read("hooks/use-modal-interaction.ts");
  assert.match(modal,/target.closest\("\.task-desktop-menu"\)/);
  assert.match(modal,/if\(target&&ownsMenu\(node,target\)\)return;/);
  assert.match(modal,/if\(!latest.current.busy\)latest.current.onClose\(\)/);
  assert.match(read("app.tsx"),/event.target.closest\("\.task-desktop-menu"\)\)return/);
});
