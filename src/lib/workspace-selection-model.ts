export type SelectionMode="replace"|"toggle"|"range"|"addRange"|"context"|"focus";
export type WorkspaceSelectionState={ids:ReadonlySet<string>;focus:string|null;anchor:string|null;rangeBase?:ReadonlySet<string>};
export const emptySelection=():WorkspaceSelectionState=>({ids:new Set(),focus:null,anchor:null});
export type SelectionNode={key:string;members:readonly string[]};

/** Ranges are anchored at the last explicit selection. Additive ranges use
 * the original selection as their baseline, so reversing direction retracts
 * the preview instead of permanently accumulating every intermediate row. */
export function reduceNodeSelection<T extends {key:string}>(state:WorkspaceSelectionState,nodes:readonly T[],key:string,mode:SelectionMode,members:(node:T)=>readonly string[]):WorkspaceSelectionState{
  const index=nodes.findIndex(n=>n.key===key);
  if(index<0)return state;
  const node=nodes[index];
  const nodeIds=members(node);
  const any=nodeIds.some(id=>state.ids.has(id));
  if(mode==="focus"||mode==="context"&&any)return state.focus===key?state:{...state,focus:key};
  const anchor=nodes.findIndex(n=>n.key===state.anchor);
  const range=(mode==="range"||mode==="addRange")&&anchor>=0;
  const base=mode==="addRange"?(state.rangeBase??state.ids):undefined;
  const ids=new Set(mode==="toggle"?state.ids:base??[]);
  const remove=mode==="toggle"&&nodeIds.every(id=>state.ids.has(id));
  const first=range?Math.min(index,anchor):index,last=range?Math.max(index,anchor):index;
  for(let i=first;i<=last;i++)for(const id of members(nodes[i])){
    if(remove)ids.delete(id);else ids.add(id);
  }
  return {ids,focus:key,anchor:range?state.anchor:key,...(base?{rangeBase:base}:{})};
}
export function reduceWorkspaceSelection(state:WorkspaceSelectionState,keys:readonly string[],key:string,mode:SelectionMode){
  // Avoid allocating a node object per row on frequent keyboard operations.
  const index=keys.indexOf(key);
  if(index<0)return state;
  if(mode==="focus"||mode==="context"&&state.ids.has(key))return state.focus===key?state:{...state,focus:key};
  const anchor=state.anchor===null?-1:keys.indexOf(state.anchor);
  const range=(mode==="range"||mode==="addRange")&&anchor>=0;
  const base=mode==="addRange"?(state.rangeBase??state.ids):undefined;
  const ids=new Set(mode==="toggle"?state.ids:base??[]);
  if(mode==="toggle"&&ids.has(key))ids.delete(key);
  else for(let i=range?Math.min(anchor,index):index;i<=(range?Math.max(anchor,index):index);i++)ids.add(keys[i]);
  return {ids,focus:key,anchor:range?state.anchor:key,...(base?{rangeBase:base}:{})};
}
export function reconcileSelection(state:WorkspaceSelectionState,available:ReadonlySet<string>):WorkspaceSelectionState{
  const ids=[...state.ids].filter(id=>available.has(id));
  const focus=state.focus!==null&&available.has(state.focus)?state.focus:ids[0]??null;
  const anchor=state.anchor!==null&&available.has(state.anchor)?state.anchor:focus;
  const base=state.rangeBase?[...state.rangeBase].filter(id=>available.has(id)):undefined;
  if(ids.length===state.ids.size&&focus===state.focus&&anchor===state.anchor&&base?.length===state.rangeBase?.size)return state;
  return {ids:new Set(ids),focus,anchor,...(base&&anchor===state.anchor?{rangeBase:new Set(base)}:{})};
}
