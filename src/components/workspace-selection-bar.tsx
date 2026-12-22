import {Check, Clipboard, Layers3, X} from "lucide-react";
import {Button} from "./ui/button";
import type {ReactNode} from "react";
import "./workspace-selection.css";

export function WorkspaceSelectionBar({count,label,summary,children,onCopy,onClear}:{
 count:number;label:string;summary?:string;children?:ReactNode;onCopy:()=>void;onClear:()=>void;
}){
 if(count<2)return null;
 return <div className="workspace-selection-bar" role="region" aria-label={"Selected "+label}>
   <div className="workspace-selection-identity"><span className="workspace-selection-mark"><Layers3 size={16}/></span><div>
     <strong>{count.toLocaleString()} {label} selected</strong>
     <small>{summary??"Ctrl+click to toggle · Shift+click for a range"}</small>
   </div></div>
   <div className="workspace-selection-actions">{children}
     <Button size="sm" variant="ghost" onClick={onCopy}><Clipboard size={13}/> Copy details</Button>
     <Button size="icon-sm" variant="ghost" title="Clear selection (Esc)" aria-label="Clear selection" onClick={onClear}><X size={14}/></Button>
   </div>
 </div>;
}
export function WorkspaceSelectionCheck({checked,label,onClick}:{checked:boolean;label:string;onClick:(e:React.MouseEvent)=>void}){
 return <button type="button" role="checkbox" aria-checked={checked} aria-label={"Select "+label} tabIndex={-1}
   className="workspace-selection-check" onClick={e=>{e.stopPropagation();onClick(e);}} onDoubleClick={e=>e.stopPropagation()}>
   {checked&&<Check size={11}/>}
 </button>;
}
