import {useCallback,useLayoutEffect,useMemo,useState} from "react";
import {emptySelection,reconcileSelection,reduceWorkspaceSelection} from "../lib/workspace-selection-model";
export {emptySelection,reduceWorkspaceSelection,type WorkspaceSelectionState} from "../lib/workspace-selection-model";

export type SelectionModifiers = {ctrlKey?:boolean;metaKey?:boolean;shiftKey?:boolean};
export function useWorkspaceSelection<T>(rows:readonly T[],keyOf:(row:T)=>string){
  const [state,setState]=useState(emptySelection);
  const keys=useMemo(()=>rows.map(keyOf),[rows,keyOf]);
  const available=useMemo(()=>new Set(keys),[keys]);
  const selected=useMemo(()=>rows.filter(row=>state.ids.has(keyOf(row))),[rows,keyOf,state.ids]);
  useLayoutEffect(()=>{
    setState(previous=>reconcileSelection(previous,available));
  },[available]);
  const select=useCallback((key:string,modifiers:SelectionModifiers={},toggle=false)=>{
    const additive=modifiers.ctrlKey||modifiers.metaKey;
    setState(previous=>reduceWorkspaceSelection(previous,keys,key,modifiers.shiftKey?(additive?"addRange":"range"):additive||toggle?"toggle":"replace"));
  },[keys]);
  const context=useCallback((key:string)=>setState(previous=>reduceWorkspaceSelection(previous,keys,key,"context")),[keys]);
  const focus=useCallback((key:string)=>setState(previous=>reduceWorkspaceSelection(previous,keys,key,"focus")),[keys]);
  const clear=useCallback(()=>setState(emptySelection()),[]);
  const all=useCallback(()=>setState({ids:new Set(keys),focus:keys[0]??null,anchor:keys[0]??null}),[keys]);
  const keyboard=useCallback((event:React.KeyboardEvent,scroll?:(index:number)=>void)=>{
    if(event.target instanceof Element&&event.target.closest("input,textarea,select,[contenteditable=true]"))return false;
    if(event.defaultPrevented||event.nativeEvent.isComposing||event.altKey)return false;
    const ctrl=event.ctrlKey||event.metaKey;
    const consume=()=>{event.preventDefault();event.stopPropagation();};
    if(ctrl&&event.key.toLowerCase()==="a"){consume();all();return true;}
    if(event.key==="Escape"){if(state.ids.size){consume();clear();return true;}return false;}
    if(event.key===" "&&state.focus!==null){consume();select(state.focus,{},true);return true;}
    if(!keys.length||!["ArrowUp","ArrowDown","Home","End"].includes(event.key))return false;
    const i=state.focus===null?-1:keys.indexOf(state.focus);
    const next=event.key==="Home"?0:event.key==="End"?keys.length-1:event.key==="ArrowUp"?Math.max(0,i-1):Math.min(keys.length-1,i+1);
    consume();
    if(ctrl&&!event.shiftKey)focus(keys[next]);else select(keys[next],event);
    scroll?.(next);
    return true;
  },[keys,state.focus,state.ids.size,all,clear,select,focus]);
  return {ids:state.ids,focused:state.focus,selected,keys,select,context,focus,clear,all,keyboard};
}
