import {processKey,type ProcessRow} from "./processes.ts";
import {flattenProcessTree,type OutlineRow} from "./process-tree.ts";

export type ProcessOutline={source:readonly ProcessRow[];collapsed:ReadonlySet<string>;treeMode:boolean;
  rows:OutlineRow[];sourceIndices:Int32Array;keys:readonly string[];indexByKey:ReadonlyMap<string,number>};

function sameTopology(a:ProcessRow,b:ProcessRow,treeMode:boolean):boolean {
  return a===b || (a.pid===b.pid&&a.startedAt===b.startedAt&&a.creationTicks===b.creationTicks&&(!treeMode||a.parentPid===b.parentPid));
}

/** Separate immutable process layout from changing measurements. In stable
 * order, refreshing metrics requires no ancestry rebuild, guide allocation,
 * or virtualizer key invalidation. A roster or parent change rebuilds safely. */
export function reconcileProcessOutline(source:readonly ProcessRow[],collapsed:ReadonlySet<string>,treeMode:boolean,previous?:ProcessOutline):ProcessOutline {
  if(previous&&previous.treeMode===treeMode&&(!treeMode||previous.collapsed===collapsed)&&
    (source===previous.source||(source.length===previous.source.length&&source.every((row,i)=>sameTopology(row,previous.source[i],treeMode))))) {
    if(source===previous.source)return previous;
    let rows=previous.rows;
    for(let i=0;i<rows.length;i++){
      const row=source[previous.sourceIndices[i]],old=previous.rows[i];
      if(row!==old.row){if(rows===previous.rows)rows=rows.slice();rows[i]={...old,row};}
    }
    return {...previous,source,collapsed,rows};
  }
  const rows=treeMode?flattenProcessTree(source,collapsed):source.map(row=>({row,depth:0,hasChildren:false,expanded:true}));
  const sourceIndices=new Int32Array(rows.length);
  if(treeMode){
    const byRow=new Map<ProcessRow,number>();
    for(let i=0;i<source.length;i++)byRow.set(source[i],i);
    for(let i=0;i<rows.length;i++)sourceIndices[i]=byRow.get(rows[i].row)!;
  }else for(let i=0;i<rows.length;i++)sourceIndices[i]=i;
  let keys:readonly string[]=rows.map(item=>processKey(item.row));
  if(previous&&keys.length===previous.keys.length&&keys.every((key,i)=>key===previous.keys[i]))keys=previous.keys;
  let indexByKey:ReadonlyMap<string,number>;
  if(previous&&keys===previous.keys)indexByKey=previous.indexByKey;
  else {const index=new Map<string,number>();for(let i=0;i<keys.length;i++)index.set(keys[i],i);indexByKey=index;}
  return {source,collapsed,treeMode,rows,sourceIndices,keys,indexByKey};
}