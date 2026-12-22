import { Clipboard, Cpu, FolderOpen, Gauge, GitBranch, HardDrive,
  LayoutDashboard, LayoutList, MemoryStick, PanelBottom, PanelRight, RefreshCw,
  Rocket, ServerCog, Settings2, TerminalSquare, Thermometer, History } from "lucide-react";
import { DesktopContextMenu, type DesktopMenuEntry } from "./desktop-context-menu";

export type WorkspaceDestination = "dash"|"processes"|"performance"|"recorder"|"ports"|"hardware"|
  "devices"|"startup"|"services"|"settings";
export type WorkspaceAction = "commands"|"refresh"|"tree"|"density"|"inspector"|"drawer";
type Props = {
  x:number; y:number;
  active:WorkspaceDestination;
  tree:boolean; dense:boolean; inspector:boolean; drawer:boolean;
  onClose:()=>void;
  onNavigate:(view:WorkspaceDestination)=>void;
  onAction:(action:WorkspaceAction)=>void;
};

export function WorkspaceContextMenu({x,y,active,tree,dense,inspector,drawer,
  onClose,onNavigate,onAction}:Props) {
  const navigation:DesktopMenuEntry[]=[
    {id:"goto-dash",label:"Dash",icon:LayoutDashboard,checked:active==="dash",run:()=>onNavigate("dash")},
    {id:"goto-processes",label:"Processes",icon:LayoutList,checked:active==="processes",run:()=>onNavigate("processes")},
    {id:"goto-performance",label:"Performance",icon:Gauge,checked:active==="performance",run:()=>onNavigate("performance")},
    {id:"goto-recorder",label:"Flight Recorder",icon:History,checked:active==="recorder",run:()=>onNavigate("recorder")},
    {id:"goto-ports",label:"Listening ports",icon:Clipboard,checked:active==="ports",run:()=>onNavigate("ports")},
    {id:"goto-hardware",label:"Hardware sensors",icon:Thermometer,checked:active==="hardware",run:()=>onNavigate("hardware")},
    {id:"goto-devices",label:"Devices",icon:HardDrive,checked:active==="devices",run:()=>onNavigate("devices")},
    {id:"goto-startup",label:"Startup apps",icon:Rocket,checked:active==="startup",run:()=>onNavigate("startup")},
    {id:"goto-services",label:"Services",icon:ServerCog,checked:active==="services",run:()=>onNavigate("services")},
  ];
  // Process-tree and inspector choices should never appear on unrelated
  // workspaces such as Services, Startup apps, or Hardware.
  const view:DesktopMenuEntry[]=[
    ...(active==="processes"?[
      {id:"tree",label:"Group by process tree",icon:GitBranch,checked:tree,run:()=>onAction("tree")},
      {id:"density",label:"Dense rows",icon:MemoryStick,checked:dense,run:()=>onAction("density")},
      {id:"inspector",label:"Process inspector",icon:PanelRight,checked:inspector,run:()=>onAction("inspector")},
    ] as DesktopMenuEntry[]:[]),
    {id:"drawer",label:"Diagnostic drawer",icon:PanelBottom,checked:drawer,run:()=>onAction("drawer")},
  ];
  const items:DesktopMenuEntry[]=[
    {id:"refresh",label:"Refresh Task",icon:RefreshCw,shortcut:"F5",run:()=>onAction("refresh")},
     {id:"commands",label:"Command menu",icon:TerminalSquare,shortcut:"Ctrl+Shift+P",
      run:()=>onAction("commands")},
    {type:"separator",id:"sep-navigation"},
    {id:"navigate",label:"Navigate",icon:FolderOpen,submenu:navigation},
    {id:"view",label:"Layout and display",icon:Cpu,submenu:view},
    {type:"separator",id:"sep-settings"},
    {id:"settings",label:"Settings",icon:Settings2,run:()=>onNavigate("settings")},
  ];
  return <DesktopContextMenu x={x} y={y} label="Task workspace actions"
     items={items} onClose={onClose}/>;
}
