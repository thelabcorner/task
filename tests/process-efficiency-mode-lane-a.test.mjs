import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {test} from "node:test";

const root=new URL("../",import.meta.url);
const read=path=>readFileSync(new URL(path,root),"utf8");

test("lane-A component uses exactly its two composite commands and no receipt API",()=>{
  const fields=read("src/components/process-efficiency-mode-fields.tsx");
  assert.match(fields,/invoke<EfficiencyModeSnapshot>\("get_process_efficiency_mode"/);
  assert.match(fields,/invoke<EfficiencyModeSnapshot>\("set_process_efficiency_mode_exact"/);
  assert.equal((fields.match(/"get_process_efficiency_mode"/g)??[]).length,1,
    "one explicit reader command, no duplicate sampler");
  assert.equal((fields.match(/"set_process_efficiency_mode_exact"/g)??[]).length,1);
  assert.doesNotMatch(fields,/apply_process_efficiency_mode|restore_process_efficiency_mode/,
    "the rejected receipt API must not be targeted by the lane-A component");
  // The identity-reset effect must not invoke Windows.
  const effect=fields.slice(fields.indexOf("useEffect("),fields.indexOf("const state="));
  assert.equal(effect.includes("invoke("),false,
    "selection/mount must not query a process");
  // The reviewed enable target preserves every unrelated power-policy bit.
  assert.match(fields,/controlMask:\(snapshot\.controlMask\|1\)>>>0/);
  assert.match(fields,/ecoStateMask:\(snapshot\.ecoStateMask\|1\)>>>0/);
  assert.match(fields,/expectedPriorityClass:observed\.priorityClass/);
  assert.match(fields,/expectedControlMask:observed\.controlMask/);
  assert.match(fields,/expectedStateMask:observed\.ecoStateMask/);
  assert.match(fields,/targetPriorityClass:target\.priorityClass/);
  assert.match(fields,/targetControlMask:target\.controlMask/);
  assert.match(fields,/targetStateMask:target\.ecoStateMask/);
});

test("no premature composite mount and no separate Details workspace",()=>{
  const eco=read("src/components/process-eco-qos-fields.tsx");
  const tabs=read("src/components/process-inspector-tabs.tsx");
  assert.equal((eco.match(/<ProcessEfficiencyModeFields\b/g)??[]).length,0,
    "the EcoQoS-only section must not own a second composite control");
  const mounts=(eco.match(/<ProcessEfficiencyModeFields\b/g)??[]).length+
    (tabs.match(/<ProcessEfficiencyModeFields\b/g)??[]).length;
  assert.ok(mounts<=1,
    "at most one integration mount; F mounts it once after native gates");
  assert.equal(read("src/app.tsx").includes('view === "details"'),false);
});

test("copy states the composite action is non-atomic and not Taskmgr-internal equivalence",()=>{
  const fields=read("src/components/process-efficiency-mode-fields.tsx");
  assert.match(fields,/not proof of Task Manager's exact internal implementation/);
  assert.match(fields,/not an atomic transaction/);
  assert.match(fields,/Windows applies the two legs separately/);
  assert.match(fields,/does not expose its pre-Efficiency priority/);
});
