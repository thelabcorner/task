import { SearchField } from "./ui/workbench";
import {memo,useEffect,useLayoutEffect,useMemo,useRef,useState,useSyncExternalStore,type CSSProperties,type PointerEvent} from "react";
import {createPortal} from "react-dom";
import {Check,ChevronDown,Download,FileJson,Import,Palette,GitFork,Trash2,Undo2, X,AlertTriangle,SlidersHorizontal,Sun,Moon,ShieldCheck} from "lucide-react";
import {Button} from "./ui/button";
import {ScrollView} from "./scroll-view";
import {
  allThemes,applyTheme,auditThemeAccessibility,contrastRatio,deleteCustomTheme,duplicateTheme,improveThemeContrast,
  exportCustomTheme,getTheme,importCustomTheme,listCustomThemes,saveCustomTheme,
  subscribeThemes,themeFamily,THEME_TOKENS,THEME_CONTRAST_PAIR_COUNT,type TaskTheme,type ThemeToken
} from "../lib/theme-system";
import {cn} from "../lib/utils";
import "../theme-customizer.css";

type Props={themeId:string;onSelect:(id:string)=>void};
type Filter="all"|"dark"|"light"|"shadcn"|"custom";
const GROUPS:readonly {name:string;description:string;tokens:readonly ThemeToken[]}[]=[
 {name:"Core surfaces",description:"Window chrome, pages, and layers",tokens:["background","card","popover","sidebar-surface","header-surface","inset","surface-raised"]},
 {name:"Typography and controls",description:"Foreground, interactive states and focus",tokens:["foreground","muted-foreground","primary","primary-foreground","secondary","secondary-foreground","muted","accent","accent-foreground","border","input","ring"]},
 {name:"Processes and data",description:"Rows, connection lines, chart accents",tokens:["row-hover","row-selected","task-accent","task-tree-line","task-grid","chart-cpu","chart-memory","theme-perf-disk","theme-perf-network","theme-perf-gpu"]},
 {name:"Context menus",description:"Shared desktop menu system",tokens:["task-menu-surface","task-menu-border","task-menu-text","task-menu-muted","task-menu-hover","task-menu-divider","task-menu-check"]},
 {name:"Semantic statuses",description:"Warning, success and destructive state",tokens:["success","warning","destructive"]},
];
function label(key:string){return key.replace(/^task-|^theme-/,"").replace(/-/g," ").replace(/\b\w/g,ch=>ch.toUpperCase());}
function previewStyle(theme:TaskTheme):CSSProperties{
 const c=theme.colors;
 return {"--preview-bg":c.background,"--preview-fg":c.foreground,
 "--preview-panel":c.card,"--preview-sidebar":c["sidebar-surface"],
 "--preview-muted":c["muted-foreground"],"--preview-border":c.border,
 "--preview-accent":c["task-accent"],"--preview-selected":c["row-selected"],
 "--preview-graph":c["chart-cpu"],"--preview-memory":c["chart-memory"]} as CSSProperties;
}
const ThemePreview=memo(function ThemePreview({theme,large=false}:{theme:TaskTheme;large?:boolean}){
 return <div className={cn("task-theme-mock",large&&"large")} style={previewStyle(theme)} aria-hidden="true">
   <div className="task-theme-mock-sidebar"><i/><i/><i/><i/></div>
   <div className="task-theme-mock-body">
     <div className="task-theme-mock-toolbar"><span className="mock-dot"/><b/><i/></div>
     <div className="task-theme-mock-content">
       <div className="task-theme-mock-list">
         <span className="mock-heading"/><span/><span className="mock-selected"/><span/><span/>
       </div>
       <div className="task-theme-mock-chart">
         <svg viewBox="0 0 90 38" preserveAspectRatio="none">
           <polyline points="0,32 10,27 18,31 27,18 35,24 42,8 49,15 56,11 64,21 72,10 80,13 90,4" fill="none" stroke="var(--preview-graph)" strokeWidth="2" strokeLinejoin="round"/>
           <polyline points="0,35 10,31 18,27 27,29 35,24 42,27 49,18 56,23 64,16 72,19 80,10 90,13" fill="none" stroke="var(--preview-memory)" strokeWidth="1.3"/>
         </svg>
         <div><i/><i/><i/></div>
       </div>
     </div>
   </div>
  </div>;
});
const HEX=/^#[\da-fA-F]{6}$/;
function hexToHSV(value:string):[number,number,number]{
 const r=parseInt(value.slice(1,3),16)/255,g=parseInt(value.slice(3,5),16)/255,b=parseInt(value.slice(5,7),16)/255;
 const max=Math.max(r,g,b),min=Math.min(r,g,b),d=max-min;let h=0;
 if(d){if(max===r)h=((g-b)/d)%6;else if(max===g)h=(b-r)/d+2;else h=(r-g)/d+4;}
 return [((h*60)%360+360)%360,max?d/max:0,max];
}
function hsvToHex(h:number,s:number,v:number){
 const f=(n:number)=>{const k=(n+h/60)%6;return Math.round((v-v*s*Math.max(Math.min(k,4-k,1),0))*255).toString(16).padStart(2,"0");};
 return "#"+f(5)+f(3)+f(1);
}
function ColorPicker({value,onChange,onClose}:{value:string;onChange:(color:string)=>void;onClose:()=>void}){
 const [typed,setTyped]=useState(value);
 const [hue,setHue]=useState(()=>hexToHSV(value)[0]);
 const [,s,v]=hexToHSV(value);
 const sat=useRef<HTMLDivElement>(null),hueRef=useRef<HTMLDivElement>(null);
 const changed=useRef(onChange);changed.current=onChange;
  useEffect(()=>{setTyped(value);setHue(hexToHSV(value)[0]);},[value]);
 const update=(event:PointerEvent<HTMLDivElement>,kind:"h"|"sv")=>{
   if(event.type==="pointermove"&&event.buttons===0)return;
   const node=kind==="h"?hueRef.current:sat.current;
   if(!node)return;
   const box=node.getBoundingClientRect();
   const x=Math.max(0,Math.min(1,(event.clientX-box.left)/box.width));
   if(kind==="h"){const nextH=x*360;setHue(nextH);changed.current(hsvToHex(nextH,s,v));}
   else{const [oldHue]=hexToHSV(value);changed.current(hsvToHex(s<.0001?hue:oldHue,x,1-Math.max(0,Math.min(1,(event.clientY-box.top)/box.height))));}
 };
 return <div className="task-color-popup" onKeyDown={e=>{if(e.key==="Escape"){e.stopPropagation();onClose();}}}>
   <div className="task-color-title"><strong>Choose color</strong><button type="button" aria-label="Close color picker" onClick={onClose}><X size={13}/></button></div>
    <div className="task-color-sv" ref={sat} style={{backgroundColor:"hsl("+hue+" 100% 50%)"}}
      tabIndex={0} role="group" aria-label="Saturation and brightness; left and right adjust saturation, up and down adjust brightness"
      onKeyDown={e=>{
        const step=e.shiftKey ? 0.1 : 0.025;
        const nextS=Math.max(0,Math.min(1,s+(e.key==="ArrowRight"?step:e.key==="ArrowLeft"?-step:0)));
        const nextV=Math.max(0,Math.min(1,v+(e.key==="ArrowUp"?step:e.key==="ArrowDown"?-step:0)));
        if(e.key.startsWith("Arrow")){e.preventDefault();onChange(hsvToHex(hue,nextS,nextV));}
      }}
     onPointerDown={e=>{e.currentTarget.setPointerCapture(e.pointerId);update(e,"sv");}}
     onPointerMove={e=>{if(e.currentTarget.hasPointerCapture(e.pointerId))update(e,"sv");}}>
     <div className="task-color-sv-white"/><div className="task-color-sv-black"/>
     <i style={{left:s*100+"%",top:(1-v)*100+"%"}}/>
   </div>
    <div className="task-color-hue" ref={hueRef} tabIndex={0} role="slider"
      aria-label="Hue" aria-valuemin={0} aria-valuemax={360} aria-valuenow={Math.round(hue)}
      onKeyDown={e=>{
        const step=e.shiftKey?10:1;
        const next=e.key==="Home"?0:e.key==="End"?359:e.key==="ArrowLeft"||e.key==="ArrowDown"?(hue-step+360)%360:e.key==="ArrowRight"||e.key==="ArrowUp"?(hue+step)%360:null;
        if(next!==null){e.preventDefault();setHue(next);onChange(hsvToHex(next,s,v));}
      }}
     onPointerDown={e=>{e.currentTarget.setPointerCapture(e.pointerId);update(e,"h");}}
     onPointerMove={e=>{if(e.currentTarget.hasPointerCapture(e.pointerId))update(e,"h");}}>
     <i style={{left:hue/360*100+"%"}}/>
   </div>
   <div className="task-color-hex"><span className="task-color-current" style={{background:value}}/>
     <label htmlFor="task-hex-input">HEX</label>
     <input id="task-hex-input" className="task-theme-input" value={typed} spellCheck={false} maxLength={7}
       onChange={e=>{setTyped(e.target.value);if(HEX.test(e.target.value))onChange(e.target.value.toLowerCase());}}
       onBlur={()=>setTyped(value)}/></div>
 </div>;
}
function TokenRow({name,color,editable,onChange}:{name:ThemeToken;color:string;editable:boolean;onChange:(value:string)=>void}){
 const [open,setOpen]=useState(false);
 const ref=useRef<HTMLDivElement>(null);
 const popupRef=useRef<HTMLDivElement>(null);
 const [position,setPosition]=useState({left:0,top:0});
  useLayoutEffect(()=>{if(!open)return;
    const bounds=ref.current?.getBoundingClientRect();if(!bounds)return;
    const left=Math.max(8,Math.min(window.innerWidth-228,bounds.right-220));
    const top=bounds.bottom+275>window.innerHeight&&bounds.top>280?bounds.top-275:bounds.bottom+4;
    setPosition({left,top:Math.max(8,top)});
    const frame=requestAnimationFrame(()=>popupRef.current?.querySelector<HTMLElement>('[tabindex="0"]')?.focus({preventScroll:true}));
    return ()=>cancelAnimationFrame(frame);
  },[open]);
 useEffect(()=>{if(!open)return;
   const outside=(event:Event)=>{if(event.target instanceof Node &&
     !ref.current?.contains(event.target)&&!popupRef.current?.contains(event.target))setOpen(false);};
   const scroll=()=>setOpen(false);
   document.addEventListener("pointerdown",outside,true);
   window.addEventListener("resize",scroll);
   document.addEventListener("scroll",scroll,true);
   return()=>{document.removeEventListener("pointerdown",outside,true);window.removeEventListener("resize",scroll);document.removeEventListener("scroll",scroll,true);};
 },[open]);
  const closeColor=()=>{
    setOpen(false);
    requestAnimationFrame(()=>ref.current?.querySelector<HTMLButtonElement>("button.task-theme-token-value")?.focus({preventScroll:true}));
  };
  return <div className="task-theme-token" ref={ref}>
   <span className="task-theme-token-name">{label(name)}</span>
   <button type="button" className="task-theme-token-value" disabled={!editable}
     aria-label={"Change "+label(name)+" color"} aria-expanded={open}
     onClick={()=>setOpen(!open)}>
     <span className="task-theme-swatch" style={{backgroundColor:color}}/>
     <code>{color.toUpperCase()}</code>{editable&&<ChevronDown size={12}/>}
   </button>
   {open&&editable&&createPortal(<div ref={popupRef} className="task-theme-color-portal" style={{left:position.left,top:position.top}}>
      <ColorPicker value={color} onChange={onChange} onClose={closeColor}/>
   </div>,document.body)}
 </div>;
}
function useCustomThemes(){return useSyncExternalStore(subscribeThemes,listCustomThemes,listCustomThemes);}
export function ThemeCustomizer({themeId,onSelect}:Props){
 const custom=useCustomThemes();
 const themes=useMemo(()=>[...allThemes()],[custom]);
 const [filter,setFilter]=useState<Filter>("all");
 const [query,setQuery]=useState("");
 const [inspected,setInspected]=useState(themeId);
 const selected=themes.find(t=>t.id===inspected)??getTheme(themeId);
 const [draft,setDraft]=useState<TaskTheme|null>(null);
 const [previewApp,setPreviewApp]=useState(false);
  const [importOpen,setImportOpen]=useState(false);
  const [importValue,setImportValue]=useState("");
  const [dropActive,setDropActive]=useState(false);
  const [deleting,setDeleting]=useState(false);
 const dialogRef=useRef<HTMLDivElement>(null);
 const [message,setMessage]=useState("");
 const [pending,setPending]=useState<string|null>(null);
 const [openGroups,setOpenGroups]=useState<string[]>(["Core surfaces","Typography and controls"]);
 const filtered=themes.filter(t=>(filter==="all"||filter==="custom"&&t.custom||filter==="shadcn"&&themeFamily(t)==="shadcn"||filter===t.mode)
   &&(t.name+" "+t.mode+" "+themeFamily(t)).toLowerCase().includes(query.toLowerCase().trim()));
 const dirty=!!draft&&JSON.stringify(draft)!==JSON.stringify(selected);
 const working=draft??selected;
 useEffect(()=>{
   if(!pending&&!importOpen&&!deleting)return;
   const origin=document.activeElement instanceof HTMLElement?document.activeElement:null;
   const focus=()=>dialogRef.current?.querySelector<HTMLElement>('button:not(:disabled),textarea')?.focus({preventScroll:true});
   const frame=requestAnimationFrame(focus);
   const onKey=(event:KeyboardEvent)=>{
     if(event.key==="Escape"){
       event.preventDefault();event.stopPropagation();
       if(deleting)setDeleting(false);
       else if(importOpen)setImportOpen(false);
       else setPending(null);
       return;
     }
     if(event.key!=="Tab")return;
     const items=Array.from(dialogRef.current?.querySelectorAll<HTMLElement>('button:not(:disabled),textarea:not(:disabled),input:not(:disabled)')??[]);
     if(!items.length)return;
     const first=items[0],last=items[items.length-1];
     if(event.shiftKey&&(document.activeElement===first||!dialogRef.current?.contains(document.activeElement))){
       event.preventDefault();last.focus();
     } else if(!event.shiftKey&&(document.activeElement===last||!dialogRef.current?.contains(document.activeElement))){
       event.preventDefault();first.focus();
     }
   };
   document.addEventListener("keydown",onKey,true);
   return()=>{cancelAnimationFrame(frame);document.removeEventListener("keydown",onKey,true);origin?.isConnected&&origin.focus({preventScroll:true});};
 },[pending,importOpen,deleting]);
 useEffect(()=>{if(previewApp&&draft)applyTheme(themeId,draft);else applyTheme(themeId);return ()=>{if(previewApp)applyTheme(themeId);};},[previewApp,draft,themeId]);
 const select=(id:string)=>{
   if(dirty&&id!==inspected){setPending(id);return;}
   setInspected(id);setDraft(null);setMessage("");onSelect(id);
 };
 const discard=(nextId?:string)=>{
   setDraft(null);setPreviewApp(false);applyTheme(nextId??themeId);
   if(nextId){setInspected(nextId);onSelect(nextId);}
   setPending(null);
 };
  const copy=()=>{
   if(dirty){setMessage("Save or discard your edits before creating another theme.");return;}
    try{const next=duplicateTheme(inspected);setInspected(next.id);setDraft(null);setFilter("custom");setQuery("");setOpenGroups(["Core surfaces","Typography and controls"]);onSelect(next.id);setMessage("Custom copy created. Edit its colors below; the original is unchanged.");}
   catch(err){setMessage(String(err instanceof Error?err.message:err));}
 };
 const save=()=>{
   if(!draft)return;
   try{saveCustomTheme(draft);onSelect(draft.id);setInspected(draft.id);setDraft(null);setMessage("Custom theme saved.");}
   catch(err){setMessage(String(err instanceof Error?err.message:err));}
 };
 const exportTheme=()=>{
   const payload=exportCustomTheme(working);
   const url=URL.createObjectURL(new Blob([payload],{type:"application/json"}));
   const anchor=document.createElement("a");anchor.href=url;
   anchor.download=working.name.toLowerCase().replace(/[^a-z0-9]+/g,"-")+".task-theme.json";
   anchor.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
 };
  const importTheme=()=>{
    try{const next=importCustomTheme(importValue);setInspected(next.id);setDraft(null);onSelect(next.id);setImportValue("");setImportOpen(false);setMessage("Theme imported.");}
    catch(err){setMessage(String(err instanceof Error?err.message:err));}
  };
  const dropThemeFile=async(event:React.DragEvent<HTMLDivElement>)=>{
    event.preventDefault();event.stopPropagation();setDropActive(false);
    const file=event.dataTransfer.files.item(0);
    if(!file)return;
    if(file.size>32768){setMessage("Theme files must be smaller than 32 KiB.");return;}
    try{setImportValue((await file.text()).slice(0,32769));setMessage("");}
    catch{setMessage("Unable to read the theme file.");}
  };
 const update=(key:ThemeToken,value:string)=>setDraft(previous=>({...previous??selected,colors:{...(previous??selected).colors,[key]:value}}));
  const contrast=contrastRatio(working.colors.foreground,working.colors.background);
  const issues=useMemo(()=>auditThemeAccessibility(working),[working]);
  const legacy=working.id==="dark"||working.id==="light";
 return <div className="task-customize" aria-label="Customize Task appearance">
   <header className="task-customize-header">
      <div className="task-customize-title"><Palette size={14}/><h2>Customize Task</h2></div>
     <div className="task-theme-header-actions">
        <Button variant="secondary" size="sm" onClick={()=>{if(dirty)setMessage("Save or discard your edits before importing.");else {setMessage("");setImportOpen(true);}}}><Import size={13}/> Import</Button>
        <Button variant="default" size="sm" onClick={copy}><GitFork size={13}/> Fork selected theme</Button>
     </div>
   </header>
   <div className="task-customize-columns">
     <div className="task-theme-library">
         <div className="task-theme-library-heading"><strong>Theme library</strong><span>Select a preset or fork a custom palette.</span></div>
         <div className="task-theme-library-controls">
        <div className="task-theme-library-top">
         <SearchField className="task-theme-search" label="Search themes"
        suggestions={offer => filtered.forEach(t => offer(t.name, "Theme", t.mode))}
           placeholder="Search themes…" clearLabel="Clear search" value={query} onChange={setQuery}/>
         <span>{filtered.length} themes</span>
       </div>
        <div className="task-theme-filters" role="group" aria-label="Filter themes">
         {(["all","dark","light","shadcn","custom"] as const).map(item=><button key={item} type="button" className={filter===item?"selected":""} aria-pressed={filter===item}
           title={item==="shadcn"?"shadcn/ui New York palettes: Zinc, Slate, Stone, Gray and Neutral, plus Zinc colour themes":undefined}
           onClick={()=>setFilter(item)}>{item==="shadcn"?"shadcn":label(item)}</button>)}
        </div>
        </div>
        <ScrollView label="Theme library" className="task-theme-library-scroll" viewportClassName="task-settings-viewport">
        <div className="task-theme-library-content">
        <div className="task-theme-grid">
          {filtered.map(theme=><div className={cn("task-theme-card",theme.id===inspected&&"inspected",theme.id===themeId&&"applied")} key={theme.id}>
            <button type="button" className="task-theme-card-select"
              aria-label={theme.name+(theme.id===themeId?", active theme":"")+(theme.id===inspected?", shown in editor":"")}
              aria-pressed={theme.id===inspected}
              onClick={()=>select(theme.id)}>
              <ThemePreview theme={theme}/>
              <span className="task-theme-card-footer"><span className="task-theme-card-name">{theme.name}</span>
                <span className="task-theme-card-icons">{theme.id===themeId&&<span className="task-theme-active-label"><Check size={11}/> Active</span>}
                  {theme.custom?<Palette size={13}/>:theme.mode==="dark"?<Moon size={13}/>:<Sun size={13}/>}</span></span>
            </button>
            <button className="task-theme-card-fork" type="button" title={"Fork "+theme.name+" as a custom theme"}
              aria-label={"Fork "+theme.name+" as a custom theme"} onClick={()=>{if(dirty){setMessage("Save or discard your changes before forking.");return;}setInspected(theme.id);try{const next=duplicateTheme(theme.id);setInspected(next.id);setDraft(null);setFilter("custom");setQuery("");setOpenGroups(["Core surfaces","Typography and controls"]);onSelect(next.id);setMessage("Custom copy created. The original is unchanged.");}catch(error){setMessage(error instanceof Error?error.message:"Unable to fork theme.");}}}>
              <GitFork size={12}/> Fork
            </button>
          </div>)}
       </div>
        {!filtered.length&&<div className="task-theme-empty">No matching themes. Try another search or filter.</div>}
        </div>
        </ScrollView>
     </div>
     <aside className="task-theme-inspector" aria-label="Theme inspector">
       <div className="task-theme-inspector-title"><div><span className="task-customize-kicker">THEME INSPECTOR</span>
         <h3>{selected.name}</h3><p>{selected.custom?"Custom theme":"Built-in theme"} · {selected.mode==="dark"?"Dark":"Light"}</p></div>
          {selected.custom&&<button className="task-theme-icon-button" aria-label="Delete custom theme" title="Delete theme"
            onClick={()=>{if(dirty){setMessage("Save or discard your edits before deleting.");return;}setDeleting(true);}}><Trash2 size={14}/></button>}
       </div>
        <ScrollView label="Theme inspector" className="task-theme-inspector-scroll" viewportClassName="task-settings-viewport">
        <div className="task-theme-inspector-content">
         <ThemePreview theme={working} large/>
          {!selected.custom&&<div className="task-theme-fork-callout">
            <div><GitFork size={15}/><strong>Make this theme your own</strong></div>
            <p>Fork a private, editable copy of {selected.name}. Change any color without altering the built-in original.</p>
            <Button size="sm" onClick={copy}><GitFork size={13}/> Fork {selected.name}</Button>
          </div>}
          {selected.custom&&<p className="task-theme-hint">Your editable theme. Change any color below, or fork this copy to experiment safely.</p>}
         {selected.custom&&<div className="task-theme-name-field">
           <label htmlFor="task-theme-name">Theme name</label>
           <input id="task-theme-name" className="task-theme-input" maxLength={48} value={working.name}
             onChange={e=>setDraft(prev=>({...prev??selected,name:e.target.value}))}/>
         </div>}
          <div className="task-theme-contrast">
             <div><span>Accessibility · {THEME_CONTRAST_PAIR_COUNT} checked pairs</span><strong>{issues.length} issues</strong></div>
            <div className="task-theme-contrast-meta">Main text {contrast.toFixed(2)}:1 · Text ≥ 4.5:1 · Indicators ≥ 3:1</div>
            {issues.length?<><span className="task-theme-contrast-warn"><AlertTriangle size={12}/> Some roles lack contrast</span>
              <ul className="task-theme-issues">{issues.slice(0,4).map(issue=><li key={issue.token+issue.against}>
                <span>{label(issue.token)} / {label(issue.against)}</span><b>{issue.ratio.toFixed(2)}:1</b><small>needs {issue.minimum}:1</small>
              </li>)}</ul>
              {issues.length>4&&<small className="task-theme-more-issues">+{issues.length-4} more pairs</small>}
              {selected.custom&&<Button variant="secondary" size="sm" onClick={()=>setDraft(improveThemeContrast(working))}><ShieldCheck size={13}/> Improve contrast automatically</Button>}
             </>:<span className="task-theme-contrast-pass"><ShieldCheck size={12}/> All {THEME_CONTRAST_PAIR_COUNT} pairs meet their contrast targets</span>}
            {legacy&&<small className="task-theme-contrast-note">Original Task styling is preserved; checks use its palette preview, not every legacy CSS override.</small>}
            {!legacy&&<small className="task-theme-contrast-note">Color-pair checks do not replace a full WCAG or screen-reader audit.</small>}
          </div>
         <div className="task-theme-roles-head"><SlidersHorizontal size={13}/> Semantic colors <span>{THEME_TOKENS.length}</span></div>
         {GROUPS.map(group=><section className="task-theme-role-group" key={group.name}>
           <button className="task-theme-role-toggle" type="button" aria-expanded={openGroups.includes(group.name)}
             onClick={()=>setOpenGroups(previous=>previous.includes(group.name)?previous.filter(x=>x!==group.name):[...previous,group.name])}>
             <span><strong>{group.name}</strong><small>{group.description}</small></span><ChevronDown size={14}/>
           </button>
           {openGroups.includes(group.name)&&<div className="task-theme-role-list">
             {group.tokens.map(key=><TokenRow key={key} name={key} color={working.colors[key]} editable={selected.custom} onChange={value=>update(key,value)}/>)}
           </div>}
         </section>)}
       </div>
        </ScrollView>
        <footer className="task-theme-inspector-footer">
          {selected.custom&&<button type="button" role="switch" aria-checked={previewApp} className="task-theme-preview-toggle" onClick={()=>setPreviewApp(value=>!value)}>
            <span className="task-theme-checkbox">{previewApp&&<Check size={11}/>}</span> Preview changes in app
          </button>}
         <div className="task-theme-footer-actions">
           {selected.custom?<><Button size="sm" variant="secondary" disabled={!dirty} onClick={()=>discard()}><Undo2 size={13}/> Discard</Button>
             <Button size="sm" disabled={!dirty||working.name.trim().length<1} onClick={save}><Check size={13}/> Save theme</Button></>:
              <><Button size="sm" onClick={copy}><GitFork size={13}/> Fork to customize</Button></>}
           <Button size="sm" variant="ghost" onClick={exportTheme} title="Export as Task theme JSON"><Download size={13}/></Button>
         </div>
         {message&&<div className="task-theme-feedback" role="status">{message}</div>}
       </footer>
     </aside>
   </div>
    {pending&&<div className="task-theme-dialog-backdrop" role="presentation"><div className="task-theme-dialog" ref={dialogRef} role="alertdialog" aria-modal="true" aria-label="Unsaved theme changes">
     <h3>Unsaved theme changes</h3><p>Save or discard your color changes before switching themes.</p>
     <div><Button variant="secondary" size="sm" onClick={()=>setPending(null)}>Keep editing</Button>
       <Button size="sm" onClick={()=>discard(pending)}>Discard &amp; switch</Button></div>
   </div></div>}
    {deleting&&<div className="task-theme-dialog-backdrop" role="presentation"><div className="task-theme-dialog" ref={dialogRef} role="alertdialog" aria-modal="true" aria-label="Delete custom theme">
      <h3>Delete “{selected.name}”?</h3><p>This deletes the saved custom palette from this device. Built-in themes and other settings are unaffected.</p>
      <div><Button size="sm" variant="secondary" onClick={()=>setDeleting(false)}>Cancel</Button>
        <Button size="sm" variant="destructive" onClick={()=>{
          try {
            deleteCustomTheme(selected.id);
            if(themeId===selected.id)onSelect("dark");
            setInspected("dark");setDraft(null);setDeleting(false);setMessage("Custom theme deleted.");
          } catch(error) {
            setDeleting(false);
            setMessage(error instanceof Error?error.message:"Unable to delete theme.");
          }
        }}><Trash2 size={13}/> Delete theme</Button></div>
    </div></div>}
    {importOpen&&<div className="task-theme-dialog-backdrop" role="presentation"><div className="task-theme-dialog import" ref={dialogRef} role="dialog" aria-modal="true" aria-label="Import theme">
     <div className="task-theme-dialog-head"><h3><FileJson size={16}/> Import a Task theme</h3><button onClick={()=>setImportOpen(false)} aria-label="Close"><X size={15}/></button></div>
      <p>Drop a theme JSON file here, or paste its contents. Tokens are validated before saving; no CSS or scripts are executed.</p>
      <div className={cn("task-theme-dropzone",dropActive&&"active")}
        onDragOver={event=>{event.preventDefault();event.dataTransfer.dropEffect="copy";setDropActive(true);}}
        onDragLeave={event=>{if(!event.currentTarget.contains(event.relatedTarget as Node))setDropActive(false);}}
        onDrop={event=>{void dropThemeFile(event);}}>
        <textarea className="task-theme-json-input" spellCheck={false} placeholder='Drop .task-theme.json or paste {"version":1,"theme":{...}}'
          value={importValue} onChange={e=>setImportValue(e.target.value.slice(0,32769))}/>
        {dropActive&&<div className="task-theme-drop-hint">Drop JSON to import</div>}
      </div>
     <div><Button variant="secondary" size="sm" onClick={()=>setImportOpen(false)}>Cancel</Button>
       <Button size="sm" disabled={!importValue.trim()} onClick={importTheme}>Import theme</Button></div>
     {message&&<p className="task-theme-feedback" role="alert">{message}</p>}
   </div></div>}
 </div>;
}
