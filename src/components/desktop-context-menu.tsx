import {
  useCallback, useEffect, useLayoutEffect, useRef, useState,
  type ReactNode, type ComponentType, type SVGProps,
} from "react";
import { createPortal } from "react-dom";
import { Check, ChevronRight } from "lucide-react";
import { ScrollView } from "./scroll-view";
import {offerFocusReturn} from "../lib/interaction-focus";
import { matchMenuTypeahead, menuOrigin, nextMenuIndex, positionDropdown, positionMenu, positionSubmenu, type Position, type Rect } from "../lib/desktop-menu";

type Icon = ComponentType<SVGProps<SVGSVGElement> & {size?:number;strokeWidth?:number}>;
export type DesktopMenuAction = {
  type?: "action";
  id: string;
  label: string;
  icon?: Icon;
  shortcut?: string;
  secondary?: string;
  disabled?: boolean;
  disabledReason?: string;
  danger?: boolean;
  checked?: boolean;
  /** Single-choice selectors use radio semantics, not column-toggle checkboxes. */
  radio?: boolean;
  /** Column checkboxes can update a live layout without dismissing the menu. */
  keepOpen?: boolean;
  run?: () => void;
  submenu?: readonly DesktopMenuEntry[];
};
export type DesktopMenuEntry =
  | DesktopMenuAction
  | {type:"separator";id:string}
  | {type:"label";id:string;text:string};
export type DesktopMenuContext = {x:number;y:number;label:string;items:readonly DesktopMenuEntry[];
  onClose:()=>void;header?:ReactNode;className?:string;
  anchor?: {element:HTMLElement;rect:Rect}; initialActionId?:string; menuId?:string};

type ItemRow = {entry:DesktopMenuAction; index:number};
function actions(items:readonly DesktopMenuEntry[]): ItemRow[] {
  const result:ItemRow[]=[];
  for(const entry of items) if(entry.type!=="separator"&&entry.type!=="label")
    result.push({entry,index:result.length});
  return result;
}
function focusFirst(element:HTMLElement|null, last=false) {
  const buttons=element?.querySelectorAll<HTMLButtonElement>('button[data-desktop-menu-action]:not(:disabled)');
  if (!buttons?.length) return;
  buttons[last?buttons.length-1:0]?.focus({preventScroll:true});
}

/**
 * Shared process, socket, device and system inventory context menu.
 * Opening costs O(menu items). No observers, collectors or event handlers are
 * installed per table row. Escape restores invoking focus; outside clicks do not.
 */
export function DesktopContextMenu({x,y,label,items,onClose,header,className,anchor,initialActionId,menuId}:DesktopMenuContext){
  const root=useRef<HTMLDivElement>(null);
  const child=useRef<HTMLDivElement>(null);
  // Live command handlers may be refreshed by new process snapshots while a
  // menu is open. Keep the DOM listeners stable and dispatch current actions.
  const closeHandler=useRef(onClose);
  closeHandler.current=onClose;
  const focusOrigin=useRef<HTMLElement|null>(null);
  const initialFocusDone=useRef(false);
  const repositionFrame=useRef(0);
  const hoverTimer=useRef(0);
  const typeTimer=useRef(0);
  const typed=useRef("");
  const pendingChildFocus=useRef(false);
  const [rootPos,setRootPos]=useState<Position|null>(null);
  const [childPos,setChildPos]=useState<Position|null>(null);
  const [openId,setOpenId]=useState<string|null>(null);
  const rows=actions(items);
  const selected=rows.find(row=>row.entry.id===openId)?.entry;
  const submenu=selected?.submenu??null;

  const cancelHover=useCallback(()=>{window.clearTimeout(hoverTimer.current);},[]);
  const dismiss=useCallback((restore=false)=>{
    cancelHover();
    window.clearTimeout(typeTimer.current);
    closeHandler.current();
    if(restore) {
      // Focus back in the same task, not to an unrelated row or pane.
      requestAnimationFrame(()=>{
        const origin=focusOrigin.current;
        const active=document.activeElement;
        if(origin?.isConnected&&(!active||active===document.body||active===origin||root.current?.contains(active)||child.current?.contains(active)))
          origin.focus({preventScroll:true});
      });
    }
  },[cancelHover]);
  const showChild=useCallback((id:string,focus=false)=>{
    cancelHover();
    pendingChildFocus.current=focus;
    setOpenId(id);
  },[cancelHover]);
  const hideChild=useCallback((restoreFocus=false)=>{
    cancelHover();
    pendingChildFocus.current=false;
    if(restoreFocus&&openId){
      const parent=root.current?.querySelector<HTMLButtonElement>('[data-desktop-menu-action="'+openId+'"]');
      parent?.focus({preventScroll:true});
    }
    setOpenId(null);setChildPos(null);
  },[cancelHover,openId]);

  const positionRoot=useCallback(()=>{
    const node=root.current;
    if(!node)return;
    if(anchor&&!anchor.element.isConnected){dismiss(false);return;}
    const bounds=node.getBoundingClientRect();
    const active=focusOrigin.current?.getBoundingClientRect();
    const origin=menuOrigin(x,y,active?{left:active.left,top:active.top,
      width:active.width,height:active.height}:null);
    const actual=anchor?.element.getBoundingClientRect();
    const next=actual
      ?positionDropdown({left:actual.left,top:actual.top,width:actual.width,height:actual.height},bounds.width,bounds.height,innerWidth,innerHeight)
      :positionMenu(origin.x,origin.y,bounds.width,bounds.height,innerWidth,innerHeight);
    setRootPos(previous=>previous?.left===next.left&&previous.top===next.top?previous:next);
  },[x,y,anchor,dismiss]);
  useLayoutEffect(()=>{
    focusOrigin.current=anchor?.element??(document.activeElement instanceof HTMLElement?document.activeElement:null);
    initialFocusDone.current=false;
    positionRoot();
  },[positionRoot,anchor]);
  // The first render keeps the menu visibility:hidden until collision
  // positioning is calculated. Browsers refuse to focus hidden controls;
  // waiting for rootPos ensures Escape and arrow keys work for mouse-opened
  // menus, not only those whose trigger happened to retain keyboard focus.
  useLayoutEffect(()=>{
    if(!rootPos||initialFocusDone.current)return;
    initialFocusDone.current=true;
    const target=initialActionId===undefined?null:Array.from(root.current?.querySelectorAll<HTMLButtonElement>("button[data-desktop-menu-action]:not(:disabled)")??[])
      .find(button=>button.dataset.desktopMenuAction===initialActionId);
    if(target){target.focus({preventScroll:true});target.scrollIntoView({block:"nearest"});}
    else if(root.current?.querySelector("button:not(:disabled)"))focusFirst(root.current);
    else root.current?.focus({preventScroll:true});
  },[rootPos,initialActionId]);

  useLayoutEffect(()=>{
    if(!submenu||!openId||!child.current||!root.current)return;
    const trigger=Array.from(root.current.querySelectorAll<HTMLButtonElement>('button[data-desktop-menu-action]'))
      .find(node=>node.dataset.desktopMenuAction===openId);
    if(!trigger)return;
    const r=trigger.getBoundingClientRect();
    const c=child.current.getBoundingClientRect();
    const next=positionSubmenu({left:r.left,top:r.top,width:r.width,height:r.height},
      c.width,c.height,innerWidth,innerHeight);
    setChildPos(previous=>previous?.left===next.left&&previous.top===next.top?previous:next);
  },[submenu,openId,rootPos]);
  useLayoutEffect(()=>{
    if(!submenu||!childPos||!pendingChildFocus.current)return;
    pendingChildFocus.current=false;
    focusFirst(child.current);
  },[submenu,childPos]);

  useEffect(()=>{
    const within=(target:EventTarget|null)=>target instanceof Node&&
      (root.current?.contains(target)||child.current?.contains(target));
    const outside=(event:PointerEvent)=>{
      if(anchor?.element.contains(event.target as Node))return;
      if(!root.current?.contains(event.target as Node)&&!child.current?.contains(event.target as Node))
        dismiss(false);
    };
    const focusOutside=(event:FocusEvent)=>{
      if(!anchor)return;
      if(!anchor.element.contains(event.target as Node)&&!root.current?.contains(event.target as Node)&&!child.current?.contains(event.target as Node))dismiss(false);
    };
    const schedulePosition=()=>{
      if(repositionFrame.current)return;
      repositionFrame.current=requestAnimationFrame(()=>{
        repositionFrame.current=0;positionRoot();
      });
    };
    const scroll=(event:Event)=>{
      // Layout reconciliation is not dismissal intent.
      if(!within(event.target)&&anchor)schedulePosition();
    };
    const userScroll=(event:Event)=>{if(!within(event.target))dismiss(false);};
    document.addEventListener("pointerdown",outside,true);
    if(anchor)document.addEventListener("focusin",focusOutside);
    window.addEventListener("scroll",scroll,true);
    window.addEventListener("wheel",userScroll,{capture:true,passive:true});
    window.addEventListener("touchmove",userScroll,{capture:true,passive:true});
    window.addEventListener("resize",schedulePosition);
    return ()=>{
      cancelHover();
      window.clearTimeout(typeTimer.current);
      document.removeEventListener("pointerdown",outside,true);
      if(anchor)document.removeEventListener("focusin",focusOutside);
      window.removeEventListener("scroll",scroll,true);
      window.removeEventListener("wheel",userScroll,true);
      window.removeEventListener("touchmove",userScroll,true);
      window.removeEventListener("resize",schedulePosition);
      cancelAnimationFrame(repositionFrame.current);repositionFrame.current=0;
    };
  },[dismiss,cancelHover,anchor,positionRoot]);

  const choose=(entry:DesktopMenuAction)=>{
    if(entry.disabled)return;
    if(entry.submenu){showChild(entry.id,true);return;}
    // Close before running commands that navigate, mutate selection or ask for
    // a verified termination token; never dispatch synthetic destructive actions.
    if(!entry.keepOpen){offerFocusReturn(focusOrigin.current);dismiss(true);}
    entry.run?.();
  };
  const scheduleChild=(entry:DesktopMenuAction)=>{
    cancelHover();
    if(entry.disabled){hideChild();return;}
    if(entry.submenu){
      if(entry.id!==openId)hoverTimer.current=window.setTimeout(()=>showChild(entry.id,false),90);
    }else if(openId){
      hoverTimer.current=window.setTimeout(()=>{setOpenId(null);setChildPos(null);},180);
    }
  };

  const keydown=(event:React.KeyboardEvent<HTMLDivElement>,level:0|1)=>{
    const node=level===0?root.current:child.current;
    const menuItems=level===0?rows:actions(submenu??[]);
    const enabled=menuItems.map(row=>!row.entry.disabled);
    const buttons=node?.querySelectorAll<HTMLButtonElement>("button[data-desktop-menu-action]");
    const current=Array.from(buttons??[]).findIndex(button=>button===document.activeElement);
    const focusAt=(index:number)=>{
      const button=buttons?.[index];
      button?.focus({preventScroll:true});
      if(anchor)button?.scrollIntoView({block:"nearest"});
    };
    if(event.key==="Escape"){
      event.preventDefault();event.stopPropagation();
      if(level===1){hideChild(true);}else dismiss(true);
      return;
    }
    if(event.key==="Tab"){
      // Desktop menus dismiss rather than trapping global focus.
      // A portaled selector restores its DOM-order origin before native Tab.
      const origin=anchor?.element??focusOrigin.current;
      if(origin?.isConnected)origin.focus({preventScroll:true});
      dismiss(false);return;
    }
    if(level===1&&event.key==="ArrowLeft"){
      event.preventDefault();event.stopPropagation();hideChild(true);return;
    }
    if(event.key==="ArrowRight"){
      const active=menuItems[current]?.entry;
      if(active?.submenu&&!active.disabled){
        event.preventDefault();event.stopPropagation();showChild(active.id,true);
      }
      return;
    }
    if(["ArrowUp","ArrowDown","Home","End"].includes(event.key)){
      event.preventDefault();event.stopPropagation();
      const direction=event.key==="ArrowUp"?-1:1;
      const at=event.key==="Home"?nextMenuIndex(-1,enabled,1)
        :event.key==="End"?nextMenuIndex(0,enabled,-1)
        :nextMenuIndex(current,enabled,direction);
      focusAt(at);
      if(level===0&&openId)hideChild();
      return;
    }
    if(event.key==="Enter"||event.key===" "){
      const entry=menuItems[current]?.entry;
      if(entry){event.preventDefault();event.stopPropagation();choose(entry);}
      return;
    }
    if(event.key.length===1&&!event.ctrlKey&&!event.metaKey&&!event.altKey){
      typed.current+=event.key.toLocaleLowerCase();
      window.clearTimeout(typeTimer.current);
      typeTimer.current=window.setTimeout(()=>{typed.current="";},540);
      const at=matchMenuTypeahead(menuItems.map(r=>r.entry.label),enabled,typed.current,current);
      if(at>=0){event.preventDefault();event.stopPropagation();focusAt(at);}
    }
  };

  const layer=(entries:readonly DesktopMenuEntry[],level:0|1)=>(
    <div ref={level===0?root:child} className={"task-desktop-menu "+(level===1?"task-desktop-submenu ":"")+(level===0?className??"":"")}
      data-menu-level={level} role="menu" aria-label={level===0?label:selected?.label}
      id={level===0?menuId:undefined} tabIndex={-1}
      style={level===0
        ? {left:rootPos?.left??x,top:rootPos?.top??y,visibility:rootPos?"visible":"hidden",
          ...(anchor?{minWidth:Math.max(0,Math.min(340,innerWidth-16,Math.max(144,anchor.rect.width)))}:{})}
        : {left:childPos?.left??0,top:childPos?.top??0,visibility:childPos?"visible":"hidden"}}
      onClick={e=>e.stopPropagation()}
      onContextMenu={e=>e.preventDefault()}
      onKeyDown={event=>keydown(event,level)}
      onPointerEnter={cancelHover}
      onPointerLeave={()=>{
        if(level===1&&openId){
          cancelHover();
          hoverTimer.current=window.setTimeout(()=>{setOpenId(null);setChildPos(null);},180);
        }
      }}>
      {level===0&&header&&<div className="task-desktop-menu-header" aria-hidden="true">{header}</div>}
       <ScrollView label={(level===0?label:selected?.label??label)+" menu"} className="task-desktop-menu-scroll" viewportClassName="task-desktop-menu-viewport">
       <div className="task-desktop-menu-entries">
       {entries.map(entry=>{
        if(entry.type==="separator")return <div key={entry.id} className="task-desktop-menu-divider" role="separator"/>;
        if(entry.type==="label")return <div key={entry.id} className="task-desktop-menu-section" role="presentation">{entry.text}</div>;
        const Icon=entry.icon;
        const expanded=level===0&&entry.id===openId&&!!entry.submenu;
        return <button type="button" key={entry.id}
          data-desktop-menu-action={entry.id} aria-haspopup={entry.submenu?"menu":undefined}
          aria-expanded={entry.submenu?expanded:undefined}
            role={entry.radio?"menuitemradio":entry.checked===undefined?"menuitem":"menuitemcheckbox"}
           aria-checked={entry.checked===undefined?undefined:entry.checked}
           aria-disabled={entry.disabled||undefined} disabled={entry.disabled}
           aria-description={entry.disabledReason||entry.secondary||undefined}
           title={entry.disabledReason||entry.secondary||undefined}
           className={"task-desktop-menu-item "+(entry.danger?"danger ":"")+(expanded?"expanded ":"")}
          tabIndex={-1}
          onPointerEnter={()=>{if(level===0)scheduleChild(entry);}}
          onFocus={()=>{if(level===0&&openId&&openId!==entry.id)scheduleChild(entry);}}
          onClick={()=>choose(entry)}>
           <span className="task-desktop-menu-icon" aria-hidden="true">
             {entry.checked?<Check size={13} strokeWidth={2}/>:Icon?<Icon size={14} strokeWidth={1.75}/>:null}
           </span>
           <span className="task-desktop-menu-copy"><span>{entry.label}</span></span>
           {entry.shortcut&&<kbd aria-hidden="true" className="task-desktop-menu-shortcut">{entry.shortcut}</kbd>}
          {entry.submenu&&<ChevronRight size={12} className="task-desktop-menu-chevron"/>}
        </button>;
       })}
       </div>
       </ScrollView>
    </div>
  );
  return createPortal(<>
    {layer(items,0)}
    {submenu&&layer(submenu,1)}
  </>,document.body);
}
