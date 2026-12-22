import {type ReactNode} from "react";
import {ChevronDown} from "lucide-react";
import {cn} from "../lib/utils";
import {DesktopMenuButton} from "./desktop-menu-button";

export type SelectOption<T extends string | number> = {
  value:T; label:string; description?:string; disabled?:boolean;
};
export type CompactSelectProps<T extends string | number> = {
  value:T; options:readonly SelectOption<T>[]; onChange:(value:T)=>void;
  ariaLabel:string; className?:string; title?:string; triggerIcon?:ReactNode;
  disabled?:boolean; id?:string; triggerClassName?:string; triggerContent?:ReactNode;
};

/** All discrete choice menus use Task's desktop context-menu renderer. */
export function CompactSelect<T extends string | number>({value,options,onChange,ariaLabel,className,title,triggerIcon,disabled,id,triggerClassName,triggerContent}:CompactSelectProps<T>){
  const selected=options.find(option=>option.value===value);
  return <div className={cn("compact-select",className)}>
    <DesktopMenuButton id={id} label={ariaLabel} title={title??selected?.description}
      description={selected?.label??"No selected option"}
      className={triggerClassName??"compact-select-trigger"} disabled={disabled||!options.some(option=>!option.disabled)}
      initialActionId={"choice-"+options.findIndex(option=>option.value===value&&!option.disabled)}
      items={()=>options.map((option,index)=>({
        id:"choice-"+index,label:option.label,radio:true,checked:option.value===value,
        disabled:option.disabled,secondary:option.description,disabledReason:option.disabled?option.description:undefined,
        run:()=>{if(!option.disabled&&option.value!==value)onChange(option.value);},
      }))}>
      {triggerContent??triggerIcon??<><span>{selected?.label??"Unavailable"}</span><ChevronDown size={12} aria-hidden="true"/></>}
    </DesktopMenuButton>
  </div>;
}
