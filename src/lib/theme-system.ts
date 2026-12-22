/**
 * Task's offline theme registry. Only literal hex colors cross the theme boundary.
 * Task Light/Dark preserve the legacy stylesheet exactly (no inline overrides).
 */
import { SHADCN_NEUTRAL_SEEDS } from "./theme-seeds-shadcn-neutrals.ts";
import { SHADCN_ACCENT_DARK_SEEDS } from "./theme-seeds-shadcn-accents-dark.ts";
import { scheduleTaskWindowIcon } from "./task-window-icon.ts";
import { SHADCN_ACCENT_LIGHT_SEEDS } from "./theme-seeds-shadcn-accents-light.ts";export type ThemeMode = "dark" | "light";
export type ThemeToken =
  | "background" | "foreground" | "card" | "popover" | "sidebar-surface"
  | "header-surface" | "inset" | "row-hover" | "row-selected" | "surface-raised"
  | "primary" | "primary-foreground" | "secondary" | "secondary-foreground"
  | "muted" | "muted-foreground" | "accent" | "accent-foreground"
  | "border" | "input" | "ring" | "success" | "warning" | "destructive"
  | "task-accent" | "task-tree-line" | "task-grid"
  | "chart-cpu" | "chart-memory" | "task-menu-surface"
  | "task-menu-border" | "task-menu-text" | "task-menu-muted"
  | "task-menu-hover" | "task-menu-divider" | "task-menu-check"
  | "theme-perf-disk" | "theme-perf-network" | "theme-perf-gpu";
export const THEME_TOKENS: readonly ThemeToken[] = [
  "background","foreground","card","popover","sidebar-surface","header-surface",
  "inset","row-hover","row-selected","surface-raised","primary","primary-foreground",
  "secondary","secondary-foreground","muted","muted-foreground","accent",
  "accent-foreground","border","input","ring","success","warning","destructive",
  "task-accent","task-tree-line","task-grid","chart-cpu","chart-memory",
  "task-menu-surface","task-menu-border","task-menu-text","task-menu-muted",
  "task-menu-hover","task-menu-divider","task-menu-check",
  "theme-perf-disk","theme-perf-network","theme-perf-gpu",
] as const;
export type ThemeColors = Record<ThemeToken, string>;
export type TaskTheme = {id:string;name:string;mode:ThemeMode;colors:ThemeColors;custom:boolean};
export type ThemeSeed = {id:string;name:string;mode:ThemeMode;background:string;surface:string;text:string;accent:string;secondary:string};
export const CUSTOM_THEMES_KEY = "task.custom-themes.v1";
const MAX_THEMES=48;
const MAX_STORAGE=131072;
const HEX=/^#[0-9a-fA-F]{6}$/;
const ID=/^custom-[a-z0-9-]{1,50}$/;
const names=new Set(THEME_TOKENS);
function rgb(color:string):[number,number,number]{return [1,3,5].map(i=>parseInt(color.slice(i,i+2),16)) as [number,number,number];}
function hex([r,g,b]:number[]):string{return "#"+[r,g,b].map(x=>Math.max(0,Math.min(255,Math.round(x))).toString(16).padStart(2,"0")).join("");}
export function mix(a:string,b:string,ratio:number):string{
  const x=rgb(a),y=rgb(b);return hex(x.map((v,i)=>v+(y[i]-v)*ratio));
}
/**
 * Built-in theme authors often choose dimmer text for editors than is suitable
 * for Task's 10–12px process metadata. Preserve their hue and raise only the
 * required luminance, using an 11-iteration bounded binary search at module
 * initialization (never in the process-table hot path).
 */
function readable(color:string,surfaces:readonly string[],mode:ThemeMode,minRatio=4.5):string{
  if(surfaces.every(surface=>contrastRatio(color,surface)>=minRatio))return color;
  // Most built-ins have consistently dark/light surfaces. For a custom
  // theme a token such as `primary` may be light even in dark mode:
  // choose the endpoint that can actually produce readable ink.
  const preferred=mode==="dark"?"#ffffff":"#000000";
  const alternate=mode==="dark"?"#000000":"#ffffff";
  const extreme=surfaces.every(surface=>contrastRatio(preferred,surface)>=minRatio)
    ?preferred:surfaces.every(surface=>contrastRatio(alternate,surface)>=minRatio)
      ?alternate:preferred;
  let low=0,high=1;
  for(let step=0;step<11;step++){
    const middle=(low+high)/2;
    const candidate=mix(color,extreme,middle);
    if(surfaces.every(surface=>contrastRatio(candidate,surface)>=minRatio))high=middle;
    else low=middle;
  }
  return mix(color,extreme,Math.min(1,high+.006));
}
export type ThemeAccessibilityIssue={token:ThemeToken;against:ThemeToken;ratio:number;minimum:number};
// Only compare colors that actually touch in Task. Decorative grid lines
// are not equivalent to text or an essential chart stroke.
const REQUIRED_CONTRAST:readonly {token:ThemeToken;surfaces:readonly ThemeToken[];minimum:number}[]=[
  {token:"foreground",surfaces:["background","card","popover","inset","row-hover","row-selected","sidebar-surface","header-surface","surface-raised"],minimum:4.5},
  {token:"muted-foreground",surfaces:["background","card","popover","inset","row-hover","row-selected","sidebar-surface","header-surface","surface-raised"],minimum:4.5},
  {token:"primary-foreground",surfaces:["primary"],minimum:4.5},
  {token:"secondary-foreground",surfaces:["secondary"],minimum:4.5},
  {token:"accent-foreground",surfaces:["accent"],minimum:4.5},
  {token:"task-menu-text",surfaces:["task-menu-surface","task-menu-hover"],minimum:4.5},
  {token:"task-menu-muted",surfaces:["task-menu-surface","task-menu-hover"],minimum:4.5},
  {token:"task-menu-check",surfaces:["task-menu-surface","task-menu-hover"],minimum:3},
  {token:"ring",surfaces:["background","card","header-surface"],minimum:3},
  {token:"task-accent",surfaces:["background","card","sidebar-surface"],minimum:3},
  {token:"chart-cpu",surfaces:["background","card","inset"],minimum:3},
  {token:"chart-memory",surfaces:["background","card","inset"],minimum:3},
  {token:"theme-perf-disk",surfaces:["background","card","inset"],minimum:3},
  {token:"theme-perf-network",surfaces:["background","card","inset"],minimum:3},
  {token:"theme-perf-gpu",surfaces:["background","card","inset"],minimum:3},
  {token:"success",surfaces:["background","card","inset"],minimum:4.5},
  {token:"warning",surfaces:["background","card","inset"],minimum:4.5},
  {token:"destructive",surfaces:["background","card","inset"],minimum:4.5},
];
export const THEME_CONTRAST_PAIR_COUNT=REQUIRED_CONTRAST.reduce((n,rule)=>n+rule.surfaces.length,0);
/** Scope: the adjacent token pairs above, not a blanket WCAG conformance claim. */
export function auditThemeAccessibility(theme:Pick<TaskTheme,"colors">):ThemeAccessibilityIssue[]{
  const issues:ThemeAccessibilityIssue[]=[];
  for(const rule of REQUIRED_CONTRAST){
    for(const against of rule.surfaces){
      const ratio=contrastRatio(theme.colors[rule.token],theme.colors[against]);
      if(ratio+1e-9<rule.minimum)issues.push({token:rule.token,against,ratio,minimum:rule.minimum});
    }
  }
  return issues;
}
/** Adjust ink only, leaving users' backgrounds and custom files untouched. */
export function improveThemeContrast(theme:TaskTheme):TaskTheme{
  const updated={...theme,colors:{...theme.colors}};
  for(const rule of REQUIRED_CONTRAST){
    updated.colors[rule.token]=readable(
      updated.colors[rule.token],rule.surfaces.map(token=>updated.colors[token]),
      theme.mode,rule.minimum
    );
  }
  return updated;
}
function colors(seed:ThemeSeed):ThemeColors{
  const {mode,background:bg,surface,text,accent:a,secondary:b}=seed;
  const dark=mode==="dark";
  const lift=dark?"#ffffff":"#000000";
  const hover=mix(surface,a,dark?.13:.075);
  const muted=mix(surface,lift,dark?.075:.035);
  const border=mix(surface,lift,dark?.19:.15);
  const raised=mix(surface,lift,dark?.045:.015);
  const inset=mix(bg,surface,.52);
  const selected=mix(surface,a,dark?.28:.15);
  const surfaces=[bg,surface,raised,inset,hover,selected];
  const foreground=readable(text,surfaces,mode);
  const faint=readable(mix(foreground,bg,.4),surfaces,mode);
  const palette:ThemeColors={
    background:bg,foreground,card:surface,popover:raised,
    "sidebar-surface":mix(bg,surface,.65),"header-surface":mix(bg,surface,.8),
    inset,"row-hover":hover,
    "row-selected":selected,"surface-raised":raised,
    primary:foreground,"primary-foreground":bg,secondary:muted,
    "secondary-foreground":foreground,muted,"muted-foreground":faint,accent:hover,
    "accent-foreground":foreground,border,input:border,ring:a,
    success:dark?"#8ac9a2":"#27744c",warning:dark?"#e9bf76":"#95641b",
    destructive:dark?"#e79a9d":"#b83642",
    "task-accent":a,"task-tree-line":mix(border,foreground,.12),"task-grid":border,
    "chart-cpu":a,"chart-memory":b,
    "task-menu-surface":raised,"task-menu-border":border,
    "task-menu-text":foreground,"task-menu-muted":faint,
    "task-menu-hover":hover,"task-menu-divider":border,
    "task-menu-check":a,
    "theme-perf-disk":dark?"#69b8a9":"#288477",
    "theme-perf-network":dark?"#d7a2b8":"#a85578",
    "theme-perf-gpu":b,
  };
  return improveThemeContrast({id:seed.id,name:seed.name,mode,colors:palette,custom:false}).colors;
}
/**
 * shadcn/ui family. Unlike ThemeSeed (five colours, derived ramp), these map a
 * full Tailwind neutral ramp straight onto Task's tokens the way shadcn's New
 * York registry does: solid 800/200 hairlines, 900/white panes, 400/500 muted
 * ink. Ink is still lifted by improveThemeContrast, surfaces are never touched.
 */
/** Tailwind neutral ramp in order: 50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950. */
export type NeutralScale = readonly [string,string,string,string,string,string,string,string,string,string,string];
/** Chart ink in Task order: CPU, Memory, Disk, Network, GPU. Five distinct hues. */
export type ResourceInk = readonly [string,string,string,string,string];
export type ShadcnSeed = {
  id:string; name:string; mode:ThemeMode;
  scale:NeutralScale;
  /** Brand colour (shadcn colour theme). Omit for the monochrome base themes. */
  accent?:string;
  charts:ResourceInk;
  /** Status ink; defaults are Tailwind green/amber/red at 400 (dark) or 700/700/600 (light). */
  status?:{success?:string;warning?:string;destructive?:string};
};
function shadcnColors(seed:ShadcnSeed):ThemeColors{
  const {mode,scale,accent,charts}=seed;
  const [s50,s100,s200,s300,s400,s500,,s700,s800,s900,s950]=scale;
  const dark=mode==="dark";
  const white="#ffffff";
  const background=dark?s950:s50;
  const card=dark?s900:white;
  const raised=dark?mix(s900,s800,.35):white;
  const hover=dark?mix(s900,s800,.6):mix(white,s100,.9);
  const selected=accent?mix(card,accent,dark?.2:.11):dark?mix(s900,s700,.62):mix(s100,s200,.7);
  const quiet=dark?s800:s100;
  const line=dark?s800:s200;
  const foreground=dark?s50:s950;
  const muted=dark?s400:s500;
  const primary=accent??(dark?s50:s900);
  const onPrimary=contrastRatio(s950,primary)>=contrastRatio(s50,primary)?s950:s50;
  const ink=accent??(dark?s300:s700);
  const palette:ThemeColors={
    background,foreground,card,popover:raised,
    "sidebar-surface":dark?s950:s50,"header-surface":dark?mix(s950,s900,.5):white,
    inset:dark?mix(s950,s900,.35):mix(s50,s100,.5),
    "row-hover":hover,"row-selected":selected,"surface-raised":raised,
    primary,"primary-foreground":onPrimary,
    secondary:quiet,"secondary-foreground":foreground,muted:quiet,"muted-foreground":muted,
    accent:quiet,"accent-foreground":foreground,
    border:line,input:line,ring:accent??s400,
    success:seed.status?.success??(dark?"#4ade80":"#15803d"),
    warning:seed.status?.warning??(dark?"#fbbf24":"#b45309"),
    destructive:seed.status?.destructive??(dark?"#f87171":"#dc2626"),
    "task-accent":ink,"task-tree-line":dark?s700:s300,"task-grid":line,
    "chart-cpu":charts[0],"chart-memory":charts[1],
    "task-menu-surface":raised,"task-menu-border":dark?s700:s200,
    "task-menu-text":foreground,"task-menu-muted":muted,
    "task-menu-hover":quiet,"task-menu-divider":line,
    "task-menu-check":accent??foreground,
    "theme-perf-disk":charts[2],"theme-perf-network":charts[3],"theme-perf-gpu":charts[4],
  };
  return improveThemeContrast({id:seed.id,name:seed.name,mode,colors:palette,custom:false}).colors;
}
/** Order in the gallery: monochrome bases first, then zinc colour themes. */
export const SHADCN_SEEDS:readonly ShadcnSeed[]=[
  ...SHADCN_NEUTRAL_SEEDS,...SHADCN_ACCENT_DARK_SEEDS,...SHADCN_ACCENT_LIGHT_SEEDS,
];
const shadcnIds=new Set(SHADCN_SEEDS.map(seed=>seed.id));
export type ThemeFamily="task"|"shadcn"|"community"|"custom";
export function themeFamily(theme:Pick<TaskTheme,"id"|"custom">):ThemeFamily{
  return theme.custom?"custom":theme.id==="dark"||theme.id==="light"?"task":shadcnIds.has(theme.id)?"shadcn":"community";
}const SEEDS:readonly ThemeSeed[]=[
  {id:"amoled",name:"AMOLED",mode:"dark",background:"#050505",surface:"#0c0c0c",text:"#f6f6f6",accent:"#87b9e7",secondary:"#9d97d7"},
  {id:"aura",name:"Aura",mode:"dark",background:"#15141b",surface:"#211d2b",text:"#edeaf3",accent:"#a277ff",secondary:"#6dcebc"},
  {id:"ayu",name:"Ayu",mode:"dark",background:"#0b0e14",surface:"#161b22",text:"#e6e1cf",accent:"#ffb454",secondary:"#73d0ff"},
  {id:"carbonfox",name:"Carbonfox",mode:"dark",background:"#161616",surface:"#252525",text:"#f2f4f8",accent:"#78a9ff",secondary:"#be95ff"},
  {id:"catppuccin",name:"Catppuccin Mocha",mode:"dark",background:"#1e1e2e",surface:"#313244",text:"#cdd6f4",accent:"#cba6f7",secondary:"#89b4fa"},
  {id:"catppuccin-frappe",name:"Catppuccin Frappé",mode:"dark",background:"#303446",surface:"#414559",text:"#c6d0f5",accent:"#ca9ee6",secondary:"#8caaee"},
  {id:"catppuccin-macchiato",name:"Catppuccin Macchiato",mode:"dark",background:"#24273a",surface:"#363a4f",text:"#cad3f5",accent:"#c6a0f6",secondary:"#8aadf4"},
  {id:"catppuccin-latte",name:"Catppuccin Latte",mode:"light",background:"#eff1f5",surface:"#ffffff",text:"#4c4f69",accent:"#8839ef",secondary:"#1e66f5"},
  {id:"cobalt2",name:"Cobalt2",mode:"dark",background:"#101e2b",surface:"#1b3041",text:"#e8eff8",accent:"#f0c75e",secondary:"#79bee8"},
  {id:"cursor",name:"Cursor",mode:"dark",background:"#181818",surface:"#242424",text:"#eeeeee",accent:"#a6a6a6",secondary:"#b2a4e3"},
  {id:"dracula",name:"Dracula",mode:"dark",background:"#282a36",surface:"#343746",text:"#f8f8f2",accent:"#bd93f9",secondary:"#8be9fd"},
  {id:"everforest",name:"Everforest",mode:"dark",background:"#272e33",surface:"#374145",text:"#d3c6aa",accent:"#a7c080",secondary:"#7fbbb3"},
  {id:"flexoki",name:"Flexoki",mode:"light",background:"#fffcf0",surface:"#f2f0e5",text:"#100f0f",accent:"#205ea6",secondary:"#66800b"},
  {id:"github",name:"GitHub",mode:"light",background:"#ffffff",surface:"#f6f8fa",text:"#1f2328",accent:"#0969da",secondary:"#8250df"},
  {id:"github-dark",name:"GitHub Dark",mode:"dark",background:"#0d1117",surface:"#161b22",text:"#e6edf3",accent:"#58a6ff",secondary:"#bc8cff"},
  {id:"gruvbox",name:"Gruvbox",mode:"dark",background:"#282828",surface:"#3c3836",text:"#ebdbb2",accent:"#fabd2f",secondary:"#83a598"},
  {id:"kanagawa",name:"Kanagawa",mode:"dark",background:"#1f1f28",surface:"#2a2a37",text:"#dcd7ba",accent:"#7e9cd8",secondary:"#957fb8"},
  {id:"lucent-orng",name:"Lucent Orng",mode:"dark",background:"#1c1b19",surface:"#292622",text:"#f1e9df",accent:"#dea06b",secondary:"#baa894"},
  {id:"material",name:"Material",mode:"dark",background:"#263238",surface:"#314549",text:"#eeffff",accent:"#80cbc4",secondary:"#82aaff"},
  {id:"matrix",name:"Matrix",mode:"dark",background:"#101613",surface:"#1c2420",text:"#dce8df",accent:"#87bc95",secondary:"#b2c6a0"},
  {id:"mercury",name:"Mercury",mode:"light",background:"#f7f7f7",surface:"#ffffff",text:"#262626",accent:"#616ea5",secondary:"#b48986"},
  {id:"monokai",name:"Monokai",mode:"dark",background:"#252620",surface:"#33352e",text:"#ebede5",accent:"#b6c978",secondary:"#b9a0d3"},
  {id:"nightowl",name:"Night Owl",mode:"dark",background:"#101b29",surface:"#1a2b3c",text:"#dce5ef",accent:"#89b6ed",secondary:"#bca3d6"},
  {id:"nord",name:"Nord",mode:"dark",background:"#2e3440",surface:"#3b4252",text:"#eceff4",accent:"#88c0d0",secondary:"#81a1c1"},
  {id:"oc-2",name:"OC-2",mode:"light",background:"#f2f0ea",surface:"#fffefa",text:"#2c2c31",accent:"#456c83",secondary:"#b88e6d"},
  {id:"one-dark",name:"One Dark",mode:"dark",background:"#282c34",surface:"#303640",text:"#abb2bf",accent:"#61afef",secondary:"#c678dd"},
  {id:"onedarkpro",name:"One Dark Pro",mode:"dark",background:"#21252b",surface:"#2c313a",text:"#abb2bf",accent:"#61afef",secondary:"#e5c07b"},
  {id:"openfork",name:"OpenFork",mode:"dark",background:"#171719",surface:"#28292e",text:"#edf0f6",accent:"#80b5ee",secondary:"#c1b0f0"},
  {id:"orng",name:"Orng",mode:"dark",background:"#211d1a",surface:"#302923",text:"#eee5da",accent:"#dda06a",secondary:"#baa894"},
  {id:"osaka-jade",name:"Osaka Jade",mode:"dark",background:"#14201d",surface:"#22302a",text:"#dce5da",accent:"#82bda0",secondary:"#a7c6b6"},
  {id:"palenight",name:"Palenight",mode:"dark",background:"#292d3e",surface:"#33374a",text:"#d0d0e0",accent:"#c792ea",secondary:"#82aaff"},
  {id:"rosepine",name:"Rosé Pine",mode:"dark",background:"#191724",surface:"#26233a",text:"#e0def4",accent:"#c4a7e7",secondary:"#9ccfd8"},
  {id:"rosepine-dawn",name:"Rosé Pine Dawn",mode:"light",background:"#faf4ed",surface:"#fffaf3",text:"#575279",accent:"#907aa9",secondary:"#56949f"},
  {id:"shadesofpurple",name:"Shades of Purple",mode:"dark",background:"#242037",surface:"#302944",text:"#f0ecf7",accent:"#dfc985",secondary:"#b8a4e7"},
  {id:"solarized",name:"Solarized",mode:"light",background:"#f8f4e9",surface:"#eee8d9",text:"#455b61",accent:"#2779ab",secondary:"#247c74"},
  {id:"solarized-dark",name:"Solarized Dark",mode:"dark",background:"#002b36",surface:"#073642",text:"#eee8d5",accent:"#268bd2",secondary:"#2aa198"},
  {id:"synthwave84",name:"Synthwave '84",mode:"dark",background:"#231e30",surface:"#30293c",text:"#e9e4f1",accent:"#e8b17c",secondary:"#c69cdd"},
  {id:"tokyonight",name:"Tokyo Night",mode:"dark",background:"#1a1b26",surface:"#24283b",text:"#c0caf5",accent:"#7aa2f7",secondary:"#bb9af7"},
  {id:"vercel",name:"Vercel",mode:"dark",background:"#0a0a0a",surface:"#171717",text:"#ededed",accent:"#ededed",secondary:"#a1a1aa"},
  {id:"vesper",name:"Vesper",mode:"dark",background:"#101010",surface:"#1c1c1c",text:"#f0f0f0",accent:"#ffc799",secondary:"#a0a0a0"},
  {id:"zenburn",name:"Zenburn",mode:"dark",background:"#3f3f3f",surface:"#4f4f4f",text:"#dcdccc",accent:"#dfaf8f",secondary:"#93e0e3"},
];
export const BUILTIN_THEMES:readonly TaskTheme[]=[
  {id:"dark",name:"Task Dark",mode:"dark",colors:colors({id:"dark",name:"Task Dark",mode:"dark",background:"#18181b",surface:"#1b1b1f",text:"#fafafa",accent:"#80b5ee",secondary:"#9597f1"}),custom:false},
  {id:"light",name:"Task Light",mode:"light",colors:colors({id:"light",name:"Task Light",mode:"light",background:"#ffffff",surface:"#ffffff",text:"#24262b",accent:"#3578bd",secondary:"#7678c9"}),custom:false},
  ...SHADCN_SEEDS.map(seed=>({id:seed.id,name:seed.name,mode:seed.mode,colors:shadcnColors(seed),custom:false})),
  ...SEEDS.map(seed=>({id:seed.id,name:seed.name,mode:seed.mode,colors:colors(seed),custom:false})),
];
const builtin=new Map(BUILTIN_THEMES.map(theme=>[theme.id,theme]));
type CustomStore={version:1;themes:TaskTheme[]};
const listeners=new Set<()=>void>();
let custom:TaskTheme[]|null=null;
function safeStorage():Storage|undefined{try{return typeof localStorage!=="undefined"?localStorage:undefined;}catch{return undefined;}}
function validateTheme(value:unknown):TaskTheme|null{
  if(!value || typeof value!=="object" || Array.isArray(value))return null;
  const v=value as Record<string,unknown>;
  if(typeof v.id!=="string"||!ID.test(v.id) || typeof v.name!=="string" || v.name.trim().length<1 || v.name.length>48 || !/^[^\u0000-\u001f\u007f]+$/.test(v.name) || (v.mode!=="light"&&v.mode!=="dark") || !v.colors || typeof v.colors!=="object" || Array.isArray(v.colors))return null;
  const supplied=v.colors as Record<string,unknown>;
  if(Object.keys(supplied).some(key=>!names.has(key as ThemeToken)))return null;
  const normalized={} as ThemeColors;
  for(const key of THEME_TOKENS){
    const color=supplied[key];
    if(typeof color!=="string"||!HEX.test(color))return null;
    normalized[key]=color.toLowerCase();
  }
  return {id:v.id,name:v.name.trim(),mode:v.mode,colors:normalized,custom:true};
}
export function parseThemeImport(text:string):TaskTheme|null{
  if(text.length>32768)return null;
  try{
    const raw:unknown=JSON.parse(text);
    if(!raw || typeof raw!=="object" || Array.isArray(raw))return null;
    const object=raw as Record<string,unknown>;
    if(object.version!==1)return null;
    return validateTheme(object.theme);
  }catch{return null;}
}
function ensure():TaskTheme[]{
  if(custom)return custom;
  custom=[];
  try{
    const raw=safeStorage()?.getItem(CUSTOM_THEMES_KEY);
    if(!raw||raw.length>MAX_STORAGE)return custom;
    const data:unknown=JSON.parse(raw);
    if(!data||typeof data!=="object"||(data as CustomStore).version!==1||!Array.isArray((data as CustomStore).themes))return custom;
    const seen=new Set<string>();
    for(const entry of (data as CustomStore).themes.slice(0,MAX_THEMES)){
      const valid=validateTheme(entry);
      if(valid&&!seen.has(valid.id)){custom.push(valid);seen.add(valid.id);}
    }
  }catch{ /* custom themes are optional */ }
  return custom;
}
function commit(next:TaskTheme[]):void{
  const serialized=JSON.stringify({version:1,themes:next});
  if(serialized.length>MAX_STORAGE)throw Error("Theme library storage limit reached.");
  try{safeStorage()?.setItem(CUSTOM_THEMES_KEY,serialized);}
  catch{throw Error("Couldn't save themes. Storage may be full or unavailable.");}
  custom=next;
  listeners.forEach(fn=>fn());
}
export function subscribeThemes(fn:()=>void):()=>void{listeners.add(fn);return ()=>{listeners.delete(fn);};}
export function listCustomThemes():readonly TaskTheme[]{return ensure();}
export function allThemes():readonly TaskTheme[]{return [...BUILTIN_THEMES,...ensure()];}
export function getTheme(id:string):TaskTheme{return builtin.get(id)??ensure().find(t=>t.id===id)??builtin.get("dark")!;}
function nextID():string{
  const suffix=typeof crypto!=="undefined"&&"randomUUID" in crypto?crypto.randomUUID().slice(0,24):Math.random().toString(36).slice(2)+Date.now().toString(36);
  return "custom-"+suffix.toLowerCase();
}
export function duplicateTheme(id:string,name?:string):TaskTheme{
  if(ensure().length>=MAX_THEMES)throw Error("Maximum of 48 custom themes reached.");
  const base=getTheme(id);
  const next:TaskTheme={id:nextID(),name:(name??base.name+" Copy").trim().slice(0,48),mode:base.mode,colors:{...base.colors},custom:true};
  commit([...ensure(),next]);return next;
}
export function saveCustomTheme(theme:TaskTheme):TaskTheme{
  const checked=validateTheme(theme);
  if(!checked)throw Error("Theme contains invalid names or color values.");
  const prev=ensure(),index=prev.findIndex(t=>t.id===checked.id);
  if(index<0&&prev.length>=MAX_THEMES)throw Error("Maximum of 48 custom themes reached.");
  const next=[...prev];
  if(index>=0)next[index]=checked;else next.push(checked);
  commit(next);return checked;
}
export function deleteCustomTheme(id:string):void{
  if(!ID.test(id))throw Error("Built-in themes cannot be deleted.");
  commit(ensure().filter(theme=>theme.id!==id));
}
export function importCustomTheme(text:string):TaskTheme{
  const parsed=parseThemeImport(text);
  if(!parsed)throw Error("Invalid Task theme file (expected version 1 with complete hex tokens).");
  return saveCustomTheme({...parsed,id:nextID()});
}
export function exportCustomTheme(theme:TaskTheme):string{
  const exported={...theme,id:theme.custom?theme.id:nextID(),custom:true};
  return JSON.stringify({version:1,theme:exported},null,2);
}
// A color drag can update the editor dozens of times per second. Track the
// tokens owned by this module and touch only changed inline properties.
// Process rows never subscribe to theme state.
let applied=new Map<ThemeToken,string>();
let themeRoot:HTMLElement|undefined;
let paintApplied=false;
let appliedHeat:string|undefined;
export function applyTheme(id:string,preview?:TaskTheme):TaskTheme{
  const theme=preview??getTheme(id);
  if(typeof document==="undefined")return theme;
  const root=document.documentElement;
  if(themeRoot!==root){themeRoot=root;applied=new Map();paintApplied=false;appliedHeat=undefined;}
  if(root.dataset.theme!==theme.mode)root.dataset.theme=theme.mode;
  if(root.dataset.themeId!==theme.id)root.dataset.themeId=theme.id;
  if(root.style.colorScheme!==theme.mode)root.style.colorScheme=theme.mode;
  // Legacy Task Dark/Light must use exactly the old CSS cascade.
  if((theme.id==="dark"||theme.id==="light")&&!preview){
    for(const token of applied.keys())root.style.removeProperty("--"+token);
    applied.clear();
    if(paintApplied){
      root.style.removeProperty("--chart-cpu-fill");
      root.style.removeProperty("--chart-memory-fill");
      paintApplied=false;
    }
    if(appliedHeat!==undefined){root.style.removeProperty("--task-heat");appliedHeat=undefined;}
    scheduleTaskWindowIcon(Boolean(preview));
    return theme;
  }
  for(const token of THEME_TOKENS){
    const value=theme.colors[token];
    if(applied.get(token)!==value){root.style.setProperty("--"+token,value);applied.set(token,value);}
  }
  if(!paintApplied){
    root.style.setProperty("--chart-cpu-fill","color-mix(in srgb, var(--chart-cpu) 20%, transparent)");
    root.style.setProperty("--chart-memory-fill","color-mix(in srgb, var(--chart-memory) 20%, transparent)");
    paintApplied=true;
  }
  if(appliedHeat!==theme.colors["task-accent"]){
    const [r,g,b]=rgb(theme.colors["task-accent"]);
    root.style.setProperty("--task-heat",r+" "+g+" "+b);
    appliedHeat=theme.colors["task-accent"];
  }
  scheduleTaskWindowIcon(Boolean(preview));
  return theme;
}
export function contrastRatio(a:string,b:string):number{
  function luminance(value:string){
    const s=rgb(value).map(n=>n/255).map(n=>n<=.04045?n/12.92:((n+.055)/1.055)**2.4);
    return .2126*s[0]+.7152*s[1]+.0722*s[2];
  }
  const l1=luminance(a),l2=luminance(b);
  return (Math.max(l1,l2)+.05)/(Math.min(l1,l2)+.05);
}
