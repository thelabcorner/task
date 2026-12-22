import assert from "node:assert/strict";
import {test} from "node:test";
import {
  BUILTIN_THEMES,auditThemeAccessibility,contrastRatio,themeFamily,
} from "../src/lib/theme-system.ts";
import {SHADCN_NEUTRAL_SEEDS} from "../src/lib/theme-seeds-shadcn-neutrals.ts";

const EXPECTED_IDS=[
  "shadcn-zinc","shadcn-zinc-light",
  "shadcn-slate","shadcn-slate-light",
  "shadcn-stone","shadcn-stone-light",
  "shadcn-gray","shadcn-gray-light",
  "shadcn-neutral","shadcn-neutral-light",
];

test("shadcn neutral seeds are exactly the ten expected ids, in order, unique and well-formed",()=>{
  assert.equal(SHADCN_NEUTRAL_SEEDS.length,10);
  assert.deepEqual(SHADCN_NEUTRAL_SEEDS.map(seed=>seed.id),EXPECTED_IDS);
  assert.equal(new Set(SHADCN_NEUTRAL_SEEDS.map(seed=>seed.id)).size,10);
  for(const seed of SHADCN_NEUTRAL_SEEDS)assert.match(seed.id,/^shadcn-[a-z-]+$/);
});

test("every shadcn neutral seed is a built-in theme in the shadcn family",()=>{
  for(const id of EXPECTED_IDS){
    const theme=BUILTIN_THEMES.find(t=>t.id===id);
    assert(theme,id+" missing from BUILTIN_THEMES");
    assert.equal(themeFamily(theme),"shadcn",id);
  }
});

test("shadcn neutral themes map the Tailwind ramp onto surfaces and hairlines as specified",()=>{
  for(const seed of SHADCN_NEUTRAL_SEEDS){
    const theme=BUILTIN_THEMES.find(t=>t.id===seed.id);
    const s=seed.scale;
    if(seed.mode==="dark"){
      assert.equal(theme.colors.background,s[10],seed.id+" background");
      assert.equal(theme.colors.card,s[9],seed.id+" card");
      assert.equal(theme.colors.border,s[8],seed.id+" border");
    }else{
      assert.equal(theme.colors.background,s[0],seed.id+" background");
      assert.equal(theme.colors.card,"#ffffff",seed.id+" card");
      assert.equal(theme.colors.border,s[2],seed.id+" border");
    }
  }
});

test("shadcn neutral built-in themes pass the accessibility audit",()=>{
  for(const id of EXPECTED_IDS){
    const theme=BUILTIN_THEMES.find(t=>t.id===id);
    assert.deepEqual(auditThemeAccessibility(theme),[],id);
  }
});

test("shadcn neutral seeds are monochrome (no accent)",()=>{
  for(const seed of SHADCN_NEUTRAL_SEEDS)assert.equal("accent" in seed,false,seed.id);
});

test("each neutral scale is strictly monotonic in luminance from 50 (lightest) to 950 (darkest)",()=>{
  for(const seed of SHADCN_NEUTRAL_SEEDS){
    const ratios=seed.scale.map(hex=>contrastRatio(hex,"#000000"));
    for(let i=1;i<ratios.length;i++){
      assert(ratios[i]<ratios[i-1],seed.id+" scale step "+i+" is not darker than step "+(i-1));
    }
  }
});
