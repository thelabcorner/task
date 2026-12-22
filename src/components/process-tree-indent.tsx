import { memo } from "react";
import { ChevronRight } from "lucide-react";
import type { TreeGuide } from "../lib/process-tree";
import { treeRailGeometry } from "../lib/process-tree-geometry";
import { Button } from "./ui/button";

/** Shared, SVG-based process hierarchy rail. One bounded path per visible
 * virtual row. Neither Unicode box drawing nor CSS pseudo-element connectors
 * are allowed here. */
export const ProcessTreeIndent = memo(function ProcessTreeIndent({
  depth, guides, lastSibling, hasChildren, expanded, rowHeight, name, childCount,
  onToggle,
}:{
  depth:number; guides:TreeGuide|null; lastSibling:boolean;
  hasChildren:boolean; expanded:boolean; rowHeight:number;
  name:string; childCount:number; onToggle:()=>void;
}){
  const rail=treeRailGeometry(depth,guides,lastSibling,hasChildren,expanded,rowHeight);
  return <span className="process-tree-indent" style={{width:rail.width}}
    title={rail.clipped?"Ancestry depth "+depth+" · indentation limited for readability":undefined}>
    <svg className="process-tree-svg" width={rail.width} height={rowHeight}
      viewBox={`0 0 ${rail.width} ${rowHeight}`} aria-hidden="true"
      focusable="false" shapeRendering="crispEdges">
      {rail.path&&<path d={rail.path} fill="none" vectorEffect="non-scaling-stroke"/>}
    </svg>
    {hasChildren?<Button type="button" variant="ghost" size="icon-sm"
         className="process-tree-toggle" data-state={expanded?"open":"closed"}
         style={{left:rail.disclosureX}}
         aria-label={(expanded?"Collapse ":"Expand ")+name+" ("+childCount+" direct children)"}
         aria-expanded={expanded}
         title={(expanded?"Collapse":"Expand")+" "+name+" · "+childCount+" direct children"}
         onClick={event=>{event.stopPropagation();onToggle();}}
         onDoubleClick={event=>event.stopPropagation()}
         onKeyDown={event=>{
           // Do not let the treegrid's Enter-to-inspect handler fire when the
           // disclosure button has focus. Native button handles Enter/Space.
           if(event.key==="Enter"||event.key===" "){
             event.stopPropagation();
           }else if(event.key==="ArrowRight"||event.key==="ArrowLeft"){
             event.stopPropagation();
             event.preventDefault();
             if((event.key==="ArrowRight"&&!expanded)||
                (event.key==="ArrowLeft"&&expanded))onToggle();
           }
         }}>
         <ChevronRight aria-hidden="true" strokeWidth={1.9}/>
       </Button>:null}
    {rail.clipped&&<span className="process-tree-deep" aria-hidden="true">···</span>}
  </span>;
});
