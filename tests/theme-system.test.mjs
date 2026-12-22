import assert from "node:assert/strict";
import {test} from "node:test";
import {
  BUILTIN_THEMES,SHADCN_SEEDS,THEME_TOKENS,THEME_CONTRAST_PAIR_COUNT,allThemes,applyTheme,auditThemeAccessibility,contrastRatio,improveThemeContrast,
  deleteCustomTheme,duplicateTheme,exportCustomTheme,getTheme,importCustomTheme,
  listCustomThemes,mix,parseThemeImport,saveCustomTheme,
} from "../src/lib/theme-system.ts";
import {sanitizeWorkspace} from "../src/lib/workspace-preferences.ts";

test("theme gallery has 43 curated presets plus the shadcn family, all distinct, and the original two theme IDs",()=>{
  const expected=43+SHADCN_SEEDS.length;
  assert.equal(BUILTIN_THEMES.length,expected);
  assert.equal(new Set(BUILTIN_THEMES.map(x=>x.id)).size,expected);
  assert.equal(getTheme("dark").name,"Task Dark");
  assert.equal(getTheme("light").name,"Task Light");
  assert(BUILTIN_THEMES.some(t=>t.id==="catppuccin"));
  assert(BUILTIN_THEMES.some(t=>t.id==="tokyonight"));
  for(const preset of BUILTIN_THEMES){
    assert.equal(Object.keys(preset.colors).length,THEME_TOKENS.length,preset.id);
    assert.match(preset.colors.background,/^#[0-9a-f]{6}$/i);
    assert.match(preset.colors["task-menu-text"],/^#[0-9a-f]{6}$/i);
  }
});
test("RGB mixing and WCAG contrast calculations are stable",()=>{
  assert.equal(mix("#000000","#ffffff",.5),"#808080");
  assert.equal(contrastRatio("#000000","#ffffff"),21);
  assert.equal(contrastRatio("#111111","#111111"),1);
});
test("curated built-in text and muted copy maintain readable contrast on dense app surfaces",()=>{
  for(const theme of BUILTIN_THEMES.filter(theme=>theme.id!=="dark"&&theme.id!=="light")){
    for(const surface of ["background","card","popover","inset","row-hover","row-selected"]){
      for(const ink of ["foreground","muted-foreground"]){
        assert(contrastRatio(theme.colors[ink],theme.colors[surface])>=4.5,
          theme.name+" "+ink+" against "+surface);
      }
    }
  }
});
test("all alternative built-ins meet audited WCAG AA color-pair thresholds",()=>{
  assert.equal(THEME_CONTRAST_PAIR_COUNT,57);
  for(const theme of BUILTIN_THEMES.filter(theme=>theme.id!=="dark"&&theme.id!=="light")){
    const issues=auditThemeAccessibility(theme);
    assert.deepEqual(issues,[],theme.name+": "+issues.map(issue=>issue.token+"/"+issue.against+" "+issue.ratio.toFixed(2)).join(", "));
  }
});
test("contrast improvement fixes essential UI ink without changing a user theme's surfaces",()=>{
  const base=getTheme("nightowl");
  const user={...base,id:"custom-contrast",custom:true,colors:{...base.colors,
    foreground:base.colors.background,"muted-foreground":base.colors.background,
    ring:base.colors.background,"chart-memory":base.colors.card,warning:base.colors.card,
    "task-menu-muted":base.colors["task-menu-surface"],
  }};
  assert(auditThemeAccessibility(user).length>=5);
  const fixed=improveThemeContrast(user);
  assert.deepEqual(auditThemeAccessibility(fixed),[]);
  assert.equal(fixed.colors.background,user.colors.background);
  assert.equal(fixed.colors.card,user.colors.card);
  assert.equal(user.colors.ring,user.colors.background,"the input must not be silently mutated");
  assert(contrastRatio(fixed.colors.ring,fixed.colors.background)>=3);
  const inverted={...user,colors:{...user.colors,primary:"#ffffff","primary-foreground":"#ffffff"}};
  const readable=improveThemeContrast(inverted);
  assert(contrastRatio(readable.colors["primary-foreground"],"#ffffff")>=4.5,
    "light primary buttons in a dark custom theme need dark foreground ink");
});
test("version 1 imports are bounded and strictly reject untrusted CSS declarations",()=>{
  const source=exportCustomTheme(getTheme("nord"));
  const parsed=parseThemeImport(source);
  assert.equal(parsed?.mode,"dark");
  assert.equal(parsed?.colors.background,getTheme("nord").colors.background);
  assert.equal(parseThemeImport(source.replace("#2e3440","url(javascript:alert(1))")),null);
  assert.equal(parseThemeImport(source.replace('"version": 1','"version": 999')),null);
  assert.equal(parseThemeImport("x".repeat(32769)),null);
  const object=JSON.parse(source);
  object.theme.colors["--fake"]="red";
  assert.equal(parseThemeImport(JSON.stringify(object)),null);
  delete object.theme.colors.background;
  assert.equal(parseThemeImport(JSON.stringify(object)),null);
});
test("clone, edit, export, import, delete preserve built-in themes",()=>{
  const orig=getTheme("dracula");
  const cloned=duplicateTheme(orig.id);
  try{
    assert(cloned.custom);
    assert.match(cloned.id,/^custom-/);
    assert.equal(cloned.colors.background,orig.colors.background);
    const changed=saveCustomTheme({...cloned,name:"Studio workspace",colors:{...cloned.colors,background:"#101010"}});
    assert.equal(getTheme(changed.id).colors.background,"#101010");
    const imported=importCustomTheme(exportCustomTheme(changed));
    try{
      assert.notEqual(imported.id,changed.id);
      assert.equal(imported.name,"Studio workspace");
      assert.equal(imported.colors.background,"#101010");
    }finally{deleteCustomTheme(imported.id);}
  }finally{deleteCustomTheme(cloned.id);}
  assert.equal(getTheme("dracula").colors.background,orig.colors.background);
  assert(!listCustomThemes().some(t=>t.name==="Studio workspace"));
  assert(allThemes().length>=43);
});
test("workspace restoration accepts safe palette IDs and rejects arbitrary theme payloads",()=>{
  assert.equal(sanitizeWorkspace({theme:"tokyonight"}).theme,"tokyonight");
  assert.equal(sanitizeWorkspace({theme:"custom-abcdef"}).theme,"custom-abcdef");
  assert.equal(sanitizeWorkspace({theme:"x; color:red"}).theme,"dark");
  assert.equal(sanitizeWorkspace({theme:"x".repeat(65)}).theme,"dark");
  assert.equal(sanitizeWorkspace({theme:"light"}).theme,"light");
});
test("applying presets uses only inline CSS tokens; switching to Task defaults restores CSS cascade",()=>{
  const oldDocument=globalThis.document;
  const values=new Map();
  const root={dataset:{},style:{
    setProperty:(name,value)=>values.set(name,value),
    removeProperty:(name)=>values.delete(name),
    colorScheme:"",
  }};
  globalThis.document={documentElement:root};
  try{
    applyTheme("tokyonight");
    assert.equal(root.dataset.theme,"dark");
    assert.equal(root.dataset.themeId,"tokyonight");
    assert.equal(values.get("--background"),getTheme("tokyonight").colors.background);
    assert.equal(values.get("--task-menu-surface"),getTheme("tokyonight").colors["task-menu-surface"]);
    assert.equal(values.get("--theme-perf-gpu"),getTheme("tokyonight").colors["theme-perf-gpu"]);
    applyTheme("light");
    assert.equal(root.dataset.theme,"light");
    assert.equal(values.has("--background"),false);
    assert.equal(values.has("--chart-cpu-fill"),false);
    assert.equal(values.has("--task-menu-surface"),false);
  }finally{if(oldDocument===undefined)delete globalThis.document;else globalThis.document=oldDocument;}
});
test("drag previews perform no redundant inline CSS writes",()=>{
  const original=globalThis.document;
  const values=new Map(),writes=[];
  const root={dataset:{},style:{
    setProperty:(name,value)=>{writes.push(name);values.set(name,value);},
    removeProperty:(name)=>values.delete(name),colorScheme:"",
  }};
  globalThis.document={documentElement:root};
  try{
    applyTheme("nord");
    const first=writes.length;
    applyTheme("nord");
    assert.equal(writes.length,first);
    const selected=getTheme("nord");
    applyTheme("nord",{...selected,colors:{...selected.colors,foreground:"#ffffff"}});
    assert.deepEqual(writes.slice(first),["--foreground"]);
    applyTheme("dark");
    assert.equal(values.size,0,"all overridden tokens and calculated fills are restored");
  }finally{if(original===undefined)delete globalThis.document;else globalThis.document=original;}
});
