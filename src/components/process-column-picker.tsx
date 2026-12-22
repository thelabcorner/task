import { useState, type MouseEvent } from "react";
import { Columns3, Cpu, FileCode2, HardDrive, MemoryStick, RotateCcw, ShieldCheck } from "lucide-react";
import { WbButton } from "./ui/workbench";
import { DesktopContextMenu, type DesktopMenuEntry } from "./desktop-context-menu";
import {
  moveProcessColumn, PROCESS_COLUMN_DEFINITIONS, PROCESS_COLUMN_PRESETS, toggleProcessColumn,
} from "../lib/process-columns";
import type { SortKey } from "../lib/processes";

export type ColumnMenuAnchor = { x: number; y: number; column?: SortKey };

const GROUP_ICONS = {
  "Process image": FileCode2,
  "Process performance": Cpu,
  "Process I/O": HardDrive,
  "Process memory": MemoryStick,
  "Security & reputation": ShieldCheck,
} as const;

/** The toolbar and every table header share one checked, keyboard-accessible menu grammar.
 * The top level is O(groups), rather than every supported field in a giant flat list. */
export function ProcessColumnMenu({ anchor, columns, order, onChange, onClose }: {
  anchor: ColumnMenuAnchor;
  columns: readonly SortKey[];
  order: readonly SortKey[];
  onChange: (columns: SortKey[]) => void;
  onClose: () => void;
}) {
  const index = anchor.column ? columns.indexOf(anchor.column) : -1;
  const entries: DesktopMenuEntry[] = [];
  if (index >= 0 && anchor.column !== "name") {
    entries.push({ id: "column-hide", label: "Hide this column",
      run: () => onChange(toggleProcessColumn(columns, anchor.column!, order)) });
    entries.push({ type: "separator", id: "column-hide-separator" });
  }
  const groups = new Map<string, DesktopMenuEntry[]>();
  for (const definition of PROCESS_COLUMN_DEFINITIONS) {
    const { key, label } = definition;
    const items = groups.get(definition.group) ?? [];
    items.push({ id: "column-" + key, label, checked: columns.includes(key),
      keepOpen: true,
      disabled: key === "name", disabledReason: key === "name" ? "Name must remain visible" : undefined,
      run: () => onChange(toggleProcessColumn(columns, key, order)) });
    groups.set(definition.group, items);
  }
  for (const [group, items] of groups) {
    const count = PROCESS_COLUMN_DEFINITIONS.filter(definition =>
      definition.group === group && columns.includes(definition.key)).length;
    entries.push({
      id: "column-group-" + group, label: group,
      icon: GROUP_ICONS[group as keyof typeof GROUP_ICONS],
      secondary: count + " of " + items.length + " visible",
      submenu: items,
    });
  }
  if (index >= 0) entries.push(
    { type: "separator", id: "reorder-divider" },
    { id: "column-left", label: "Move column left", shortcut: "Alt+Shift+←",
      disabled: index === 0,
      run: () => onChange(moveProcessColumn(columns, anchor.column!, index - 1)) },
    { id: "column-right", label: "Move column right", shortcut: "Alt+Shift+→",
      disabled: index === columns.length - 1,
      run: () => onChange(moveProcessColumn(columns, anchor.column!, index + 1)) },
  );
  // Task has one Processes view. Reveal Task Manager's advanced counters
  // as a column layout, preserving native sampler and selection behavior.
  entries.push({ type: "separator", id: "column-presets-divider" },
    { id: "column-advanced", label: "Show advanced process columns", icon: Columns3,
      secondary: "Threads · Handles · Session · I/O · Memory",
      run: () => onChange([...PROCESS_COLUMN_PRESETS.advanced]) },
    { id: "column-default", label: "Reset to essential columns", icon: RotateCcw,
      run: () => onChange([...PROCESS_COLUMN_PRESETS.essential]) });
  return <DesktopContextMenu x={anchor.x} y={anchor.y} label="Process columns"
    items={entries} onClose={onClose}/>;
}

/** Secondary entry point for discoverability; right-clicking a header opens the same menu. */
export function ProcessColumnPicker({ columns, order, onChange }: {
  columns: readonly SortKey[];
  order: readonly SortKey[];
  onChange: (columns: SortKey[]) => void;
}) {
  const [anchor, setAnchor] = useState<ColumnMenuAnchor | null>(null);
  const open = (event: MouseEvent<HTMLButtonElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    setAnchor({ x: rect.left, y: rect.bottom + 4 });
  };
  return <>
    <WbButton className="process-column-picker" aria-haspopup="menu"
      aria-expanded={anchor !== null} title="Choose process columns (also available by right-clicking a header)"
      onClick={open}
      onKeyDown={event => {
        // APG menu-button contract: ArrowDown opens the menu and moves focus
        // into it. Enter/Space remain native button activation.
        if (event.key !== "ArrowDown") return;
        event.preventDefault();
        const rect = event.currentTarget.getBoundingClientRect();
        setAnchor({ x: rect.left, y: rect.bottom + 4 });
      }}><Columns3 aria-hidden="true"/><span className="column-picker-label">Columns</span><span className="column-picker-count">{columns.length}</span></WbButton>
    {anchor && <ProcessColumnMenu anchor={anchor} columns={columns} order={order} onChange={onChange}
      onClose={() => setAnchor(null)}/>}
  </>;
}
