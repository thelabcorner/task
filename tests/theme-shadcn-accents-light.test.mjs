import assert from "node:assert/strict";
import {test} from "node:test";
import {BUILTIN_THEMES,auditThemeAccessibility,contrastRatio,themeFamily} from "../src/lib/theme-system.ts";
import {SHADCN_ACCENT_LIGHT_SEEDS} from "../src/lib/theme-seeds-shadcn-accents-light.ts";

const IDS=["shadcn-zinc-blue-light","shadcn-zinc-violet-light","shadcn-zinc-green-light","shadcn-zinc-rose-light","shadcn-zinc-orange-light"];

function builtFor(seed){
  const theme=BUILTIN_THEMES.find(t=>t.id===seed.id);
  assert.ok(theme,seed.id+" missing from BUILTIN_THEMES");
  return theme;
}

test("zinc light accent seeds are exactly five, in order, all light with hex accents",()=>{
  assert.deepEqual(SHADCN_ACCENT_LIGHT_SEEDS.map(seed=>seed.id),IDS);
  for(const seed of SHADCN_ACCENT_LIGHT_SEEDS){
    assert.equal(seed.mode,"light",seed.id);
    assert.match(seed.accent,/^#[0-9a-f]{6}$/,seed.id);
  }
});

test("every zinc light seed is a built-in shadcn theme",()=>{
  for(const seed of SHADCN_ACCENT_LIGHT_SEEDS){
    const theme=builtFor(seed);
    assert.equal(themeFamily(theme),"shadcn",seed.id);
  }
});

test("zinc light themes share the Zinc surfaces and borders",()=>{
  for(const seed of SHADCN_ACCENT_LIGHT_SEEDS){
    const {colors}=builtFor(seed);
    assert.equal(colors.background,"#fafafa",seed.id);
    assert.equal(colors.card,"#ffffff",seed.id);
    assert.equal(colors.border,"#e4e4e7",seed.id);
  }
});

test("primary matches the accent and primary-foreground is readable on it",()=>{
  for(const seed of SHADCN_ACCENT_LIGHT_SEEDS){
    const {colors}=builtFor(seed);
    assert.equal(colors.primary,seed.accent,seed.id);
    const ratio=contrastRatio(colors["primary-foreground"],colors.primary);
    assert.ok(ratio>=4.5,seed.id+" primary-foreground/primary ratio "+ratio.toFixed(2));
  }
});

test("task-accent has at least 3:1 contrast against background and card",()=>{
  for(const seed of SHADCN_ACCENT_LIGHT_SEEDS){
    const {colors}=builtFor(seed);
    for(const surface of ["background","card"]){
      const ratio=contrastRatio(colors["task-accent"],colors[surface]);
      assert.ok(ratio>=3,seed.id+" task-accent/"+surface+" ratio "+ratio.toFixed(2));
    }
  }
});

test("the five resource chart tokens are pairwise distinct",()=>{
  const tokens=["chart-cpu","chart-memory","theme-perf-disk","theme-perf-network","theme-perf-gpu"];
  for(const seed of SHADCN_ACCENT_LIGHT_SEEDS){
    const {colors}=builtFor(seed);
    const values=tokens.map(token=>colors[token]);
    assert.equal(new Set(values).size,tokens.length,seed.id+": "+values.join(", "));
  }
});

test("zinc light themes pass the accessibility audit",()=>{
  for(const seed of SHADCN_ACCENT_LIGHT_SEEDS){
    assert.deepEqual(auditThemeAccessibility(builtFor(seed)),[],seed.id);
  }
});
