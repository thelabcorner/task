import {useEffect,useId,useState,type ReactNode} from "react";
import {cn} from "../lib/utils";
import {DesktopContextMenu,type DesktopMenuContext,type DesktopMenuEntry} from "./desktop-context-menu";

type Props={
  label:string; menuLabel?:string; title?:string; description?:string; id?:string;
  className?:string; disabled?:boolean; pressed?:boolean; children:ReactNode;
  items:()=>readonly DesktopMenuEntry[]; initialActionId?:string;
};

/** Shared anchored menu trigger. The renderer owns all menu lifecycle behavior. */
export function DesktopMenuButton({label,menuLabel,title,description,id,className,disabled,pressed,children,items,initialActionId}:Props){
  const [anchor,setAnchor]=useState<DesktopMenuContext["anchor"]>();
  const menuId=useId();
  const open=Boolean(anchor)&&!disabled;
  useEffect(()=>{if(disabled)setAnchor(undefined);},[disabled]);
  function show(element:HTMLButtonElement){
    if(disabled)return;
    const {left,top,width,height}=element.getBoundingClientRect();
    setAnchor({element,rect:{left,top,width,height}});
  }
  return <>
    <button id={id} type="button" className={cn(className,open&&"active")}
      title={title??label} aria-label={label} aria-description={description}
      aria-haspopup="menu" aria-expanded={open} aria-controls={open?menuId:undefined}
      aria-pressed={pressed} disabled={disabled}
      onClick={event=>open?setAnchor(undefined):show(event.currentTarget)}
      onKeyDown={event=>{
        if(!open&&["ArrowDown","ArrowUp"].includes(event.key)){
          event.preventDefault();event.stopPropagation();show(event.currentTarget);
        }
      }}>{children}</button>
    {open&&anchor&&<DesktopContextMenu x={anchor.rect.left} y={anchor.rect.top+anchor.rect.height}
      anchor={anchor} label={menuLabel??label} menuId={menuId} items={items()}
      initialActionId={initialActionId} onClose={()=>setAnchor(undefined)}/>}
  </>;
}
