import assert from "node:assert/strict";
import {test} from "node:test";
import {
  BUILTIN_THEMES,auditThemeAccessibility,contrastRatio,themeFamily,
} from "../src/lib/theme-system.ts";
import {SHADCN_ACCENT_DARK_SEEDS} from "../src/lib/theme-seeds-shadcn-accents-dark.ts";

const IDS=["shadcn-zinc-blue","shadcn-zinc-violet","shadcn-zinc-green","shadcn-zinc-rose","shadcn-zinc-orange"];
const CHART_TOKENS=["chart-cpu","chart-memory","theme-perf-disk","theme-perf-network","theme-perf-gpu"];

function builtFor(seed){
  const theme=BUILTIN_THEMES.find(t=>t.id===seed.id);
  assert.ok(theme,"missing built theme "+seed.id);
  return theme;
}

test("zinc accent seeds are exactly five, in order, all dark with valid accents",()=>{
  assert.deepEqual(SHADCN_ACCENT_DARK_SEEDS.map(seed=>seed.id),IDS);
  for(const seed of SHADCN_ACCENT_DARK_SEEDS){
    assert.equal(seed.mode,"dark",seed.id);
    assert.match(seed.accent,/^#[0-9a-f]{6}$/,seed.id);
  }
});

test("every zinc accent seed is a built-in shadcn theme",()=>{
  for(const seed of SHADCN_ACCENT_DARK_SEEDS){
    const theme=builtFor(seed);
    assert.equal(themeFamily(theme),"shadcn",seed.id);
  }
});

test("zinc accent themes share the zinc base surfaces",()=>{
  for(const seed of SHADCN_ACCENT_DARK_SEEDS){
    const {colors}=builtFor(seed);
    assert.equal(colors.background,"#09090b",seed.id);
    assert.equal(colors.card,"#18181b",seed.id);
    assert.equal(colors.border,"#27272a",seed.id);
  }
});

test("primary matches the accent and its foreground is readable",()=>{
  for(const seed of SHADCN_ACCENT_DARK_SEEDS){
    const {colors}=builtFor(seed);
    assert.equal(colors.primary,seed.accent,seed.id);
    assert(contrastRatio(colors["primary-foreground"],colors.primary)>=4.5,
      seed.id+" primary-foreground/primary "+contrastRatio(colors["primary-foreground"],colors.primary).toFixed(2));
  }
});

test("task accent is at least 3:1 against background and card",()=>{
  for(const seed of SHADCN_ACCENT_DARK_SEEDS){
    const {colors}=builtFor(seed);
    for(const surface of ["background","card"]){
      const ratio=contrastRatio(colors["task-accent"],colors[surface]);
      assert(ratio>=3,seed.id+" task-accent/"+surface+" "+ratio.toFixed(2));
    }
  }
});

test("chart tokens are pairwise distinct in every zinc accent theme",()=>{
  for(const seed of SHADCN_ACCENT_DARK_SEEDS){
    const {colors}=builtFor(seed);
    const values=CHART_TOKENS.map(token=>colors[token]);
    assert.equal(new Set(values).size,CHART_TOKENS.length,seed.id+" "+values.join(","));
  }
});

test("zinc accent themes pass the accessibility audit",()=>{
  for(const seed of SHADCN_ACCENT_DARK_SEEDS){
    assert.deepEqual(auditThemeAccessibility(builtFor(seed)),[],seed.id);
  }
});
