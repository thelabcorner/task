import {useLayoutEffect,useRef} from "react";
import {takeFocusReturn} from "../lib/interaction-focus";

const CONTROL='button:not(:disabled),input:not(:disabled):not([type=hidden]),select:not(:disabled),textarea:not(:disabled),a[href],[tabindex],[contenteditable=true]';
const stack:HTMLElement[]=[];
function usable(element:HTMLElement){
  return element.tabIndex>=0&&!element.matches(":disabled")&&!element.closest("[inert],[aria-hidden=true]")&&
    element.getClientRects().length>0&&getComputedStyle(element).visibility!=="hidden";
}
function controls(node:HTMLElement){return Array.from(node.querySelectorAll<HTMLElement>(CONTROL)).filter(usable);}
function ownsMenu(node:HTMLElement,target:Element){
  if(!target.closest(".task-desktop-menu"))return false;
  return Array.from(node.querySelectorAll<HTMLElement>('[aria-haspopup=menu][aria-expanded=true][aria-controls]'))
    .some(trigger=>!!document.getElementById(trigger.getAttribute("aria-controls")??""));
}

/** A mounted dialog owns keyboard and focus until it closes. Keep the
 * listeners scoped to open dialogs; telemetry never runs modal work. */
export function useModalInteraction<T extends HTMLElement=HTMLElement>(open:boolean,onClose:()=>void,busy=false,initialSelector?:string){
  const ref=useRef<T|null>(null);
  // A StrictMode effect replay must not replace the original opener with
  // the button we just focused inside the dialog. Keep that origin stable
  // until the dialog actually closes.
  const originRef=useRef<HTMLElement|null>(null);
  const latest=useRef({onClose,busy,initialSelector});
  latest.current={onClose,busy,initialSelector};
  useLayoutEffect(()=>{
    const node=ref.current;
    if(!open||!node)return;
    if(!originRef.current?.isConnected){
      const offered=takeFocusReturn();
      const current=document.activeElement instanceof HTMLElement?document.activeElement:null;
      originRef.current=offered&&!node.contains(offered)?offered:current&&!node.contains(current)?current:null;
    }
    stack.push(node);
    const isTop=()=>stack.at(-1)===node;
    const focus=(last=false,initial=false)=>{
      const items=controls(node);
      const preferred=initial&&latest.current.initialSelector?node.querySelector<HTMLElement>(latest.current.initialSelector):null;
      (preferred&&usable(preferred)?preferred:items[last?items.length-1:0]??node).focus({preventScroll:true});
    };
    // Initial focus is deliberately chosen rather than relying on autofocus
    // before the opening control has been captured.
    if(!node.contains(document.activeElement))focus(false,true);
    const key=(event:KeyboardEvent)=>{
      if(!isTop()||event.isComposing||event.keyCode===229)return;
      const target=event.target instanceof Element?event.target:null;
      if(target&&ownsMenu(node,target))return;
      if(event.key==="Escape"){
        event.preventDefault();event.stopPropagation();
        if(!latest.current.busy)latest.current.onClose();
        return;
      }
      if(event.key!=="Tab")return;
      const items=controls(node),active=document.activeElement;
      if(!items.length||!items.includes(active as HTMLElement)||event.shiftKey&&active===items[0]||!event.shiftKey&&active===items.at(-1)){
        event.preventDefault();event.stopPropagation();focus(event.shiftKey);
      }
    };
    const onFocus=(event:FocusEvent)=>{
      if(!isTop())return;
      const target=event.target;
      if(target instanceof Element&&(node.contains(target)||ownsMenu(node,target)))return;
      focus(false,true);
    };
    document.addEventListener("keydown",key,true);
    document.addEventListener("focusin",onFocus);
    return ()=>{
      document.removeEventListener("keydown",key,true);
      document.removeEventListener("focusin",onFocus);
      const index=stack.lastIndexOf(node);if(index>=0)stack.splice(index,1);
      // A command may open another dialog or intentionally navigate. Never
      // override new focus, and never restore into an unmounted workspace.
      requestAnimationFrame(()=>{
        // React StrictMode can run the cleanup and setup again while the
        // same dialog is still open. Never restore during that replay.
        if(stack.includes(node))return;
        const origin=originRef.current;
        originRef.current=null;
        const active=document.activeElement;
        const top=stack.at(-1);
        if(origin?.isConnected&&(!top||top.contains(origin))&&
          (active===document.body||active===node||node.contains(active)))origin.focus({preventScroll:true});
      });
    };
  },[open]);
  useLayoutEffect(()=>{
    const node=ref.current;
    if(!open||!node||stack.at(-1)!==node)return;
    const active=document.activeElement;
    if(active instanceof HTMLElement&&(node.contains(active)&&!active.matches(":disabled")||ownsMenu(node,active)))return;
    const preferred=initialSelector?node.querySelector<HTMLElement>(initialSelector):null;
    (preferred&&usable(preferred)?preferred:controls(node)[0]??node).focus({preventScroll:true});
  },[open,busy,initialSelector]);
  return ref;
}
