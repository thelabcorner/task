import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { TREE_DISCLOSURE, TREE_INDENT, TREE_MAX_VISIBLE_DEPTH,
  treeRailGeometry } from "../src/lib/process-tree-geometry.ts";

const style = readFileSync(new URL("../src/process-tree.css", import.meta.url), "utf8");
const component = readFileSync(new URL("../src/components/process-tree-indent.tsx", import.meta.url), "utf8");

test("New York dense disclosure geometry stays synchronized with SVG connector coordinates", () => {
  assert.equal(TREE_DISCLOSURE, 14);
  assert.equal(TREE_INDENT, 12);
  for (const height of [30,36]) {
    for (let depth=0;depth<=TREE_MAX_VISIBLE_DEPTH;depth++){
      const rail=treeRailGeometry(depth,null,false,true,true,height);
      assert.equal(rail.width,depth*TREE_INDENT+TREE_DISCLOSURE);
      assert.equal(rail.disclosureX,depth*TREE_INDENT);
      assert(rail.disclosureX>=0);
      assert(rail.disclosureX+TREE_DISCLOSURE<=rail.width);
      // The child-connector starts where the parent branch terminates.
      const midpoint=depth*TREE_INDENT+TREE_DISCLOSURE/2+0.5;
      assert.equal(rail.path.includes(`M${midpoint} ${height/2}V${height}`),
        depth<TREE_MAX_VISIBLE_DEPTH,
        `only an uncapped expanded parent continues into its first child at depth ${depth}`);
      if(depth>0){
        const branchEnd=depth*TREE_INDENT+TREE_DISCLOSURE/2;
        assert(rail.path.includes(`H${branchEnd}`),
          `branch must meet the disclosure center at depth ${depth}`);
      }
    }
  }
});
test("collapsed, leaf and deep trees never fabricate an open parent-to-child stem",()=>{
  for(const height of [30,36]){
    const expanded=treeRailGeometry(2,null,true,true,true,height);
    const closed=treeRailGeometry(2,null,true,true,false,height);
    const leaf=treeRailGeometry(2,null,true,false,true,height);
    const expected=`M${2*TREE_INDENT+TREE_DISCLOSURE/2+.5} ${height/2}V${height}`;
    assert(expanded.path.includes(expected));
    assert(!closed.path.includes(expected));
    assert(!leaf.path.includes(expected));
    const capped=treeRailGeometry(500,null,true,true,true,height);
    assert(capped.clipped);
    assert.equal(capped.width,TREE_MAX_VISIBLE_DEPTH*TREE_INDENT+TREE_DISCLOSURE);
    assert(!capped.path.includes(`M${TREE_MAX_VISIBLE_DEPTH*TREE_INDENT+TREE_DISCLOSURE/2+.5} ${height/2}V${height}`));
  }
});
test("process disclosure reuses shadcn ghost Button with icon, state and keyboard semantics",()=>{
  assert.match(component,/variant="ghost" size="icon-sm"/);
  assert.match(component,/data-state=\{expanded\?"open":"closed"\}/);
  assert.match(component,/aria-expanded=\{expanded\}/);
  assert.match(component,/aria-label=.*direct children/);
  assert.match(component,/event\.stopPropagation\(\);onToggle\(\)/);
  assert.match(component,/event\.key==="Enter"\|\|event\.key===" "/);
  assert.match(component,/event\.key==="ArrowRight"/);
  assert.match(style,/\.process-tree-toggle \{[\s\S]*?width:14px;[\s\S]*?height:14px;/);
  assert.match(style,/\.process-tree-toggle svg \{[\s\S]*?width:10px;[\s\S]*?height:10px;/);
  assert.match(style,/\.process-cell-name > \.process-tree-indent \+ \.process-app-icon \{[^}]*margin-left:5px;/);
  assert.match(style,/\.process-tree-toggle:focus-visible \{/);
  assert.match(style,/prefers-reduced-motion/);
});
test("tree rail and chevrons use small solid-zinc boxes without opacity",()=>{
  const rail=style.match(/\.process-tree-svg \{([^}]+)\}/)?.[1]??"";
  const toggle=style.match(/\.process-tree-toggle \{([^}]+)\}/)?.[1]??"";
  const open=style.match(/\.process-tree-toggle\[data-state="open"\] \{([^}]+)\}/)?.[1]??"";
  assert.match(rail,/color:var\(--task-tree-line\)/);
  assert.doesNotMatch(rail,/opacity/);
  assert.match(toggle,/background:var\(--inset\)/);
  assert.match(toggle,/border:1px solid var\(--border\)/);
  assert.match(toggle,/color:var\(--muted-foreground\)/);
  const visualDeclarations=toggle.replace(/\/\*[\s\S]*?\*\//g,"");
  assert.doesNotMatch(visualDeclarations,/^\s*opacity\s*:/m);
  assert.doesNotMatch(visualDeclarations,/^\s*(?:background|border|color)\s*:[^;]*(?:color-mix|transparent)/m);
  assert.match(open,/color:var\(--foreground\)/);
  assert.match(style,/\.process-tree-toggle:hover \{[^}]*background:var\(--accent\)/);
  assert.match(style,/\.process-tree-toggle:focus-visible \{[^}]*border-color:var\(--ring\)/);
});
