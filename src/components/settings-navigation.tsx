import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { Activity, Braces, ChevronDown, Keyboard, LayoutGrid, Link2, Palette, Plug, Ruler, Settings2, ShieldCheck, SquareActivity } from "lucide-react";
import { ScrollView } from "./scroll-view";
import { SearchField, IconButton } from "./ui/workbench";
import { matchesSettingsPage } from "../lib/settings-search";

export const GENERAL_SECTIONS = [
  {id:"workspace", label:"Workspace", icon:LayoutGrid, keywords:"process row density compact medium wide always on top ancestry tree"},
  {id:"replacement", label:"Task Manager replacement", icon:SquareActivity, keywords:"default taskmgr administrator install"},
  {id:"reputation", label:"VirusTotal", icon:ShieldCheck, keywords:"automatic reputation security API key signature"},
  {id:"monitoring", label:"Monitoring", icon:Activity, keywords:"sampler refresh interval telemetry performance"},
  {id:"units", label:"Measurement units", icon:Ruler, keywords:"temperature Celsius Fahrenheit bytes capacity rate"},
  {id:"shortcuts", label:"Keyboard shortcuts", icon:Keyboard, keywords:"hotkeys commands navigation Ctrl"},
] as const;
export const INTEGRATION_SECTIONS = [
  {id:"connections", label:"Connection", icon:Plug, keywords:"MCP agent access server pairing VectorIPC named pipe configuration OpenFork OpenCode Claude"},
  {id:"permissions", label:"Permissions", icon:ShieldCheck, keywords:"MCP read write process management terminate"},
  {id:"capabilities", label:"Tools", icon:Braces, keywords:"MCP tool reference priority affinity efficiency hardware ports startup services"},
  {id:"activity", label:"Activity", icon:Activity, keywords:"MCP logs operation history results errors"},
] as const;
export type GeneralSection = typeof GENERAL_SECTIONS[number]["id"];
export type IntegrationSection = typeof INTEGRATION_SECTIONS[number]["id"];
export type SettingsTab = "general" | "customize" | "integrations";
type Group = "general" | "integrations";
type Props = {
  tab: SettingsTab;
  general: GeneralSection;
  integration: IntegrationSection;
  onGeneral: (section:GeneralSection)=>void;
  onCustomize: ()=>void;
  onIntegration: (section:IntegrationSection)=>void;
};

export function SettingsNavigation({tab,general,integration,onGeneral,onCustomize,onIntegration}:Props) {
  const [query,setQuery]=useState("");
  const [expanded,setExpanded]=useState<Record<Group,boolean>>({general:true,integrations:true});
  const navRef=useRef<HTMLElement>(null);
  const searchRef=useRef<HTMLInputElement>(null);
  const uid=useId();
  const searching=Boolean(query.trim());
  const generalItems=GENERAL_SECTIONS.filter(item=>matchesSettingsPage(query,"General",item.label,item.keywords));
  const integrationItems=INTEGRATION_SECTIONS.filter(item=>matchesSettingsPage(query,"Integrations",item.label,item.keywords));
  const customizeVisible=matchesSettingsPage(query,"Customize","appearance themes palette color dark light contrast import export");
  const count=generalItems.length+integrationItems.length+Number(customizeVisible);

  useEffect(()=>{
    if(tab!=="customize") setExpanded(previous=>previous[tab]?previous:{...previous,[tab]:true});
  },[tab,general,integration]);

  function open(group:Group) {
    setExpanded(previous=>previous[group]?previous:{...previous,[group]:true});
  }
  function selectGeneral(section:GeneralSection) {
    open("general");onGeneral(section);
  }
  function selectIntegration(section:IntegrationSection) {
    open("integrations");onIntegration(section);
  }
  function rows() {
    return Array.from(navRef.current?.querySelectorAll<HTMLButtonElement>("[data-settings-route]")??[])
      .filter(node=>!node.closest("[hidden]"));
  }
  function moveFocus(event:KeyboardEvent<HTMLElement>) {
    if(event.altKey||event.ctrlKey||event.metaKey||event.shiftKey) return;
    const target=event.target;
    if(!(target instanceof HTMLButtonElement)||!target.hasAttribute("data-settings-route")) return;
    const items=rows();
    const index=items.indexOf(target);
    if(index<0)return;
    const next=event.key==="ArrowDown"?Math.min(index+1,items.length-1)
      :event.key==="ArrowUp"?index-1:event.key==="Home"?0:event.key==="End"?items.length-1:null;
    if(next===null)return;
    event.preventDefault();event.stopPropagation();
    if(next<0)searchRef.current?.focus();else items[next]?.focus();
  }
  function searchKeys(event:KeyboardEvent<HTMLInputElement>) {
    if(event.key!=="ArrowDown"&&event.key!=="Enter")return;
    const item=rows().find(node=>node.hasAttribute("data-settings-leaf"));
    if(!item)return;
    event.preventDefault();event.stopPropagation();
    if(event.key==="Enter")item.click();
    item.focus();
  }
  function disclosure(group:Group,label:string) {
    const isOpen=searching||expanded[group];
    return <IconButton size="sm" className="task-settings-disclosure" label={(isOpen?"Collapse ":"Expand ")+label}
      aria-expanded={isOpen} aria-controls={uid+"-"+group} disabled={searching}
      onClick={()=>setExpanded(previous=>({...previous,[group]:!previous[group]}))}>
      <ChevronDown size={12} aria-hidden="true"/>
    </IconButton>;
  }
  return <aside className="task-settings-rail">
    <div className="task-settings-rail-head"><Settings2 size={14} aria-hidden="true"/><span>Preferences</span></div>
    <div className="task-settings-search-wrap">
      <SearchField className="task-settings-search" value={query} onChange={setQuery} inputRef={searchRef}
        label="Find settings page" placeholder="Find settings page" clearLabel="Clear settings search" onKeyDown={searchKeys}/>
      <span className="task-settings-search-summary" role="status">{searching?count+" matching "+(count===1?"page":"pages"):""}</span>
    </div>
    <ScrollView label="Settings navigation" className="task-settings-nav-scroll" viewportClassName="task-settings-viewport">
      <nav className="task-settings-nav" aria-label="Settings sections" ref={navRef} onKeyDown={moveFocus}>
        {generalItems.length>0&&<div className="task-settings-nav-group" role="group" aria-label="General settings sections">
          <div className="task-settings-category" data-active={tab==="general"}>
            <button type="button" data-settings-route className="task-settings-nav-parent" aria-current={tab==="general"&&!searching&&!expanded.general?"page":undefined} onClick={()=>selectGeneral(searching?generalItems[0].id:general)} title="General" aria-label="General"><Settings2 size={14}/><span>General</span></button>
            {disclosure("general","General")}
          </div>
          <div className="task-settings-children" id={uid+"-general"} hidden={!searching&&!expanded.general}>
            {generalItems.map(item=><button type="button" data-settings-route data-settings-leaf key={item.id} className="task-settings-nav-child" aria-current={tab==="general"&&general===item.id&&(searching||expanded.general)?"page":undefined} aria-label={item.label} title={item.label} onClick={()=>selectGeneral(item.id)}><item.icon size={14}/><span>{item.label}</span></button>)}
          </div>
        </div>}
        {customizeVisible&&<button type="button" data-settings-route data-settings-leaf className="task-settings-nav-parent task-settings-nav-standalone" aria-current={tab==="customize"?"page":undefined} title="Customize" aria-label="Customize" onClick={onCustomize}><Palette size={14}/><span>Customize</span></button>}
        {integrationItems.length>0&&<div className="task-settings-nav-group" role="group" aria-label="Agent integration sections">
          <div className="task-settings-category" data-active={tab==="integrations"}>
            <button type="button" data-settings-route className="task-settings-nav-parent" aria-current={tab==="integrations"&&!searching&&!expanded.integrations?"page":undefined} onClick={()=>selectIntegration(searching?integrationItems[0].id:integration)} title="Integrations" aria-label="Integrations"><Link2 size={14}/><span>Integrations</span></button>
            {disclosure("integrations","Integrations")}
          </div>
          <div className="task-settings-children" id={uid+"-integrations"} hidden={!searching&&!expanded.integrations}>
            {integrationItems.map(item=><button type="button" data-settings-route data-settings-leaf key={item.id} className="task-settings-nav-child" aria-current={tab==="integrations"&&integration===item.id&&(searching||expanded.integrations)?"page":undefined} aria-label={item.label} title={item.label} onClick={()=>selectIntegration(item.id)}><item.icon size={14}/><span>{item.label}</span></button>)}
          </div>
        </div>}
        {count===0&&<div className="task-settings-nav-empty">No matching settings pages.<button type="button" onClick={()=>{setQuery("");searchRef.current?.focus();}}>Clear search</button></div>}
      </nav>
    </ScrollView>
  </aside>;
}
