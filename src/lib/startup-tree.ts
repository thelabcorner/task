import type { StartupRow } from "./startup-inventory.ts";
import {startupGroupIconExecutable} from "./startup-icons.ts";

/** Grouping is exclusively a UI projection. A matching display name is not
 * evidence of the same binary or Windows registration; children keep native IDs.
 * In particular, never manufacture an actionable parent registration.
 */
export type StartupGroup = {
  id: string;
  name: string;
  entries: readonly StartupRow[];
  state: "enabled" | "disabled" | "mixed" | "unknown";
  sourceCount: number;
  accountCount: number;
  command: string;
  account: string;
  /** Representative icon path, never a synthesized startup command. */
  iconExecutable: string | null;
};
export type StartupOutline =
  | { kind: "group"; key: string; depth: 0; group: StartupGroup; expanded: boolean; count: number }
  | { kind: "entry"; key: string; depth: 0 | 1; row: StartupRow; lastSibling: boolean; parentKey: string | null };

const normalizedName = (name: string) => name.trim().toLocaleLowerCase();
export const startupGroupId = (name: string): string => "startup-group:" + normalizedName(name);

export function startupGroupState(entries: readonly StartupRow[]): StartupGroup["state"] {
  let enabled = 0, disabled = 0, unknown = 0;
  for (const entry of entries) {
    if (entry.statusKnown === false || entry.enabled === undefined) unknown++;
    else if (entry.enabled) enabled++;
    else disabled++;
  }
  if (unknown && !enabled && !disabled) return "unknown";
  if (unknown || (enabled && disabled)) return "mixed";
  return enabled ? "enabled" : "disabled";
}

export function buildStartupOutline(
  sorted: readonly StartupRow[],
  grouped: boolean,
  expandedGroups: ReadonlySet<string>,
  revealMatches = false,
  filteredCollapsed: ReadonlySet<string> = new Set(),
): StartupOutline[] {
  if (!grouped) return sorted.map(row => ({
    kind: "entry" as const, key: row.id, depth: 0 as const,
    row, lastSibling: true, parentKey: null,
  }));

  // Singletons dominate real Windows startup inventories. Do not allocate
  // a per-name array until the *second* registration of that name appears.
  const byName = new Map<string, StartupRow | StartupRow[]>();
  for (const row of sorted) {
    const id = startupGroupId(row.name);
    const previous = byName.get(id);
    if (!previous) byName.set(id, row);
    else if (Array.isArray(previous)) previous.push(row);
    else byName.set(id,[previous,row]);
  }

  const visited = new Set<string>();
  const outline: StartupOutline[] = [];
  for (const row of sorted) {
    const id = startupGroupId(row.name);
    const siblings = byName.get(id)!;
    if (!Array.isArray(siblings)) {
      outline.push({kind:"entry",key:row.id,depth:0,row,lastSibling:true,parentKey:null});
      continue;
    }
    if (visited.has(id)) continue;
    visited.add(id);
    const accounts = new Set(siblings.map(item=>item.user));
    const sources = new Set(siblings.map(item=>item.source.kind));
    const command = siblings.every(item=>item.command === siblings[0].command)
      ? siblings[0].command : "";
    const account = accounts.size === 1 ? row.user : "";
    const group: StartupGroup = {
      id,name:row.name,entries:siblings,
      state:startupGroupState(siblings),sourceCount:sources.size,
      accountCount:accounts.size,command,account,
      iconExecutable:startupGroupIconExecutable(siblings),
    };
    const expanded = revealMatches ? !filteredCollapsed.has(id) : expandedGroups.has(id);
    outline.push({kind:"group",key:id,depth:0,group,expanded,count:siblings.length});
    if (expanded) {
      for (let i=0;i<siblings.length;i++) {
        outline.push({kind:"entry",key:siblings[i].id,depth:1,row:siblings[i],
          parentKey:id,lastSibling:i===siblings.length-1});
      }
    }
  }
  return outline;
}

export function visibleStartupGroups(sorted: readonly StartupRow[]): string[] {
  const seen=new Set<string>();
  const groups=new Set<string>();
  for(const row of sorted){
    const id=startupGroupId(row.name);
    if(seen.has(id)) groups.add(id);
    else seen.add(id);
  }
  return [...groups];
}