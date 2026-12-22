import {canonicalProcessParentIndices,precedesChild} from "./process-tree.ts";
import {processKey,type ProcessRow} from "./processes.ts";

export type ProcessTreeMember={readonly row:ProcessRow;readonly depth:number};

/**
 * Resolve one exact root in the COMPLETE captured process roster, not the
 * filtered/flattened/virtualized viewport. Run only on explicit tree-menu open.
 *
 * The canonical parent resolver validates native creation time and breaks
 * corrupt parent cycles. This iterative traversal tolerates a 20k-deep chain.
 * A frozen member list prevents newly spawned children from silently joining
 * an operation after the menu was opened.
 */
export function resolveProcessSubtree(
  roster:readonly ProcessRow[],rootKey:string,
):ProcessTreeMember[] {
  const rootIndex=roster.findIndex(row=>processKey(row)===rootKey);
  if(rootIndex<0)return [];
  const root=roster[rootIndex];
  // The common case is a leaf. Avoid building a native-roster parent graph
  // (and all associated typed arrays) when no valid direct child exists.
  if(!roster.some(row=>row.parentPid===root.pid&&precedesChild(root,row)))
    return [{row:root,depth:0}];
  const parent=canonicalProcessParentIndices(roster);
  const lastChild=new Int32Array(roster.length);
  const previousSibling=new Int32Array(roster.length);
  lastChild.fill(-1);
  previousSibling.fill(-1);
  // Append source-order siblings while retaining a reverse-linked list.
  // Pushing last -> first onto LIFO reconstructs the original preorder.
  for(let i=0;i<roster.length;i++){
    const owner=parent[i];
    if(owner<0)continue;
    previousSibling[i]=lastChild[owner];
    lastChild[owner]=i;
  }
  const result:ProcessTreeMember[]=[];
  // Primitive stack values: avoid allocating one array/tuple per process.
  const pending:number[]=[rootIndex,0];
  while(pending.length){
    const depth=pending.pop()!;
    const index=pending.pop()!;
    result.push({row:roster[index],depth});
    for(let child=lastChild[index];child!==-1;child=previousSibling[child])
      pending.push(child,depth+1);
  }
  return result;
}

/** Virtual-row selection never crosses a collapsed or filtered branch edge. */
export function visibleProcessBranch(
  outline:readonly {row:ProcessRow;depth:number}[],rootKey:string,
):string[] {
  const start=outline.findIndex(item=>processKey(item.row)===rootKey);
  if(start<0)return [];
  const depth=outline[start].depth;
  const result:string[]=[];
  for(let i=start;i<outline.length&&(i===start||outline[i].depth>depth);i++)
    result.push(processKey(outline[i].row));
  return result;
}

/** Native termination order: children before parent. */
export function treeTerminationOrder(members:readonly ProcessTreeMember[]):ProcessRow[] {
  return members.map(member=>member.row).reverse();
}

/** Only parent nodes need persistent collapsed-state keys; leaves need none. */
export function subtreeParentKeys(members:readonly ProcessTreeMember[]):string[] {
  const keys:string[]=[];
  for(let i=0;i<members.length-1;i++)
    if(members[i+1].depth>members[i].depth)keys.push(processKey(members[i].row));
  return keys;
}
