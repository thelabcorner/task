import {ArrowDown,ArrowUp,ArrowUpDown} from "lucide-react";
import type {KeyboardEvent,PointerEvent,ReactNode} from "react";
import {cn} from "../lib/utils";

/**
 * Shared Processes/Services header cell. One sortable button and one accessible
 * resize separator, wired through useTableColumnInteractions. Rendering the
 * domain-specific summary/metric trend stays the caller's responsibility.
 */
export function TableColumnHeader<K extends string>({
  id,label,sorted,descending,width,minWidth,maxWidth,colIndex,
  buttonClassName,buttonTitle,trend,children,
  onSort,onDrag,onColumnKey,onResize,onResizeKey,onReset,
}:{
  id:K;label:string;sorted:boolean;descending:boolean;
  width:number;minWidth:number;maxWidth:number;colIndex?:number;
  buttonClassName?:string;buttonTitle?:string;trend?:ReactNode;children:ReactNode;
  onSort:(key:K)=>void;
  onDrag:(event:PointerEvent<HTMLElement>,key:K)=>void;
  onColumnKey:(event:KeyboardEvent<HTMLElement>,key:K)=>void;
  onResize:(event:PointerEvent<HTMLElement>,key:K)=>void;
  onResizeKey:(event:KeyboardEvent<HTMLElement>,key:K)=>void;
  onReset:(key:K)=>void;
}) {
  return <div role="columnheader" data-column-key={id} aria-colindex={colIndex}
    aria-sort={sorted?(descending?"descending":"ascending"):"none"}>
    {trend}
    <button type="button"
      className={cn("column-button",buttonClassName,sorted&&"sort-active")}
      aria-label={"Sort by "+label}
      title={buttonTitle??label+" · Drag to reorder · Right-click to select columns"}
      onClick={()=>onSort(id)}
      onPointerDown={event=>onDrag(event,id)}
      onKeyDown={event=>onColumnKey(event,id)}>
      <span className="column-title">{children}</span>
      {sorted?(descending?<ArrowDown className="column-sort-glyph"/>:
        <ArrowUp className="column-sort-glyph"/>):
        <ArrowUpDown className="column-sort-glyph sort-inactive"/>}
    </button>
    <span role="separator" tabIndex={0} className="process-column-resizer"
      aria-orientation="vertical" aria-label={"Resize "+label+" column"}
      aria-valuemin={minWidth} aria-valuemax={maxWidth} aria-valuenow={width}
      title={"Resize "+label+" column · double-click to reset"}
      onPointerDown={event=>onResize(event,id)}
      onKeyDown={event=>onResizeKey(event,id)}
      onDoubleClick={event=>{event.stopPropagation();onReset(id);}}/>
  </div>;
}
