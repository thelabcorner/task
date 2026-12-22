import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { DesktopContextMenu, type DesktopMenuEntry } from "./desktop-context-menu";

/** Adapter for the shared context-menu action contract used by the Ports,
 * Startup, Services, Devices and Hardware panels. There is intentionally only
 * ONE menu renderer, keyboard model, viewport solver and styling surface. */
export type MenuAction = {
  type?: "action";
  id:string;
  label:string;
  description?:string;
  icon?:LucideIcon;
  shortcut?:string;
  disabled?:boolean;
  dangerous?:boolean;
  checked?:boolean;
  onSelect?:()=>void;
  submenu?:readonly MenuEntry[];
};
export type MenuEntry = MenuAction | {type:"separator";id:string;label?:string};
export type MenuPosition = {x:number;y:number};
export type ContextMenuProps = {
  position:MenuPosition;
  label:string;
  entries:readonly MenuEntry[];
  heading?:ReactNode;
  onClose:()=>void;
  initialFocus?:boolean;
};
export function isAction(entry:MenuEntry):entry is MenuAction {
  return entry.type!=="separator";
}
/** Re-exported for existing consumers; intrinsic size is measured by the
 * renderer rather than the old hardcoded 272px estimate. */
export { positionMenu as menuPosition } from "../lib/desktop-menu";
function normalize(entries:readonly MenuEntry[],level=0):DesktopMenuEntry[]{
  const result:DesktopMenuEntry[]=[];
  for(const entry of entries){
    if(!isAction(entry)){
      if(result.length)result.push({type:"separator",id:"separator-"+level+"-"+entry.id});
      if(entry.label)result.push({type:"label",id:"label-"+level+"-"+entry.id,text:entry.label});
      continue;
    }
    result.push({
      id:entry.id,label:entry.label,icon:entry.icon,shortcut:entry.shortcut,
      secondary:entry.description,disabled:entry.disabled,
      disabledReason:entry.disabled&&entry.description?entry.description:undefined,
      danger:entry.dangerous,checked:entry.checked,run:entry.onSelect,
      submenu:entry.submenu?normalize(entry.submenu,level+1):undefined,
    });
  }
  return result;
}
export function ContextMenu({position,label,entries,heading,onClose}:ContextMenuProps){
  return <DesktopContextMenu x={position.x} y={position.y} label={label}
    items={normalize(entries)} header={heading} onClose={onClose}/>;
}
