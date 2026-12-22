import type {StartupOutline} from "./startup-tree.ts";
import type {StartupRow} from "./startup-inventory.ts";
import {emptySelection,reduceNodeSelection,type WorkspaceSelectionState} from "./workspace-selection-model.ts";

export type StartupBulkAction = "enable" | "disable" | "delete";
export type StartupSelection = WorkspaceSelectionState;
export const emptyStartupSelection = emptySelection;
export const startupNodeIds = (node: StartupOutline): readonly string[] =>
  node.kind==="entry" ? [node.row.id] : node.group.entries.map(row=>row.id);
export function startupSelectionState(node:StartupOutline, ids:ReadonlySet<string>): "none"|"partial"|"all" {
  const members=startupNodeIds(node);
  const count=members.reduce((n,id)=>n+Number(ids.has(id)),0);
  return count===0?"none":count===members.length?"all":"partial";
}
/** Selection stores native IDs, not synthetic group keys. A group only covers
 * registrations currently in the filtered outline. Range overlap deduplicates. */
export function selectStartupNode(previous:StartupSelection, rows:readonly StartupOutline[],
  key:string, mode:"replace"|"toggle"|"range"|"addRange"|"context"|"focus"):StartupSelection {
  return reduceNodeSelection(previous,rows,key,mode,startupNodeIds);
}
export function startupBulkTargets(rows:readonly StartupRow[],action:StartupBulkAction):StartupRow[]{
  return rows.filter(row=>action==="delete"?row.canDelete&&row.statusKnown!==false&&typeof row.enabled==="boolean":
    row.canToggle&&row.statusKnown!==false&&row.enabled===(action==="disable"));
}
export function startupBulkRequests(rows:readonly StartupRow[],action:StartupBulkAction){
  return startupBulkTargets(rows,action).map(row=>({
    action:action==="delete"?"delete" as const:"toggle" as const,
    id:row.id,expectedCommand:row.command,expectedEnabled:row.enabled,
  }));
}
