import type { ProcessRow } from "./processes.ts";
import { processKey } from "./processes.ts";

/** Deliberately small, declarative action descriptors. The view/controller
 * decides what to do; fuzzy search has no access to native process actions. */
export type CommandCategory = "Navigate" | "Inspect" | "Filter" | "View" | "System";
export type CommandId =
  | "dash" | "processes" | "performance" | "recorder" | "ports" | "hardware" | "devices" | "startup" | "services" | "settings"
  | "search" | "inspector" | "drawer" | "tree" | "density"
  | "theme" | "refresh" | "stable" | "interval" | "live"
  | "sort-cpu" | "sort-memory" | "sort-io"
  | "filter-cpu" | "filter-memory" | "clear-filter"
  | "select-process" | "copy-pid" | "find-window-process";

export interface TaskCommand {
  id: CommandId;
  label: string;
  description: string;
  category: CommandCategory;
  keywords?: string;
  shortcut?: string;
  enabled?: boolean;
}
export const TASK_COMMANDS: readonly TaskCommand[] = [
  { id: "dash", label: "Show Dash", description: "Ambient overview: CPU, memory, thermals, top processes and activity", category: "Navigate", shortcut: "Ctrl 0", keywords: "dashboard overview summary home glance" },
  { id: "processes", label: "Show Processes", description: "Return to the running process tree", category: "Navigate", shortcut: "Ctrl 1", keywords: "task manager home" },
  { id: "performance", label: "Show Performance", description: "Inspect CPU, memory and telemetry", category: "Navigate", shortcut: "Ctrl 2" },
  { id: "recorder", label: "Show Flight Recorder", description: "Correlate recorded CPU, process, memory, disk, network and hardware events", category: "Navigate", shortcut: "Ctrl 9", keywords: "history replay diagnostics incident timeline root cause" },
  { id: "ports", label: "Show Listening Ports", description: "Discover TCP owners and local HTML services with Port Garden", category: "Navigate", shortcut: "Ctrl 3", keywords: "network localhost http html vite portgarden" },
  { id: "hardware", label: "Show Hardware Sensors", description: "Temperatures, fan RPM, clocks and power from OHM", category: "Navigate", shortcut: "Ctrl 4", keywords: "thermal temperature gpu fan" },
  { id: "devices", label: "Show Disks, Networks and GPU", description: "Native capacity, network throughput, and OHM graphics readings", category: "Navigate", shortcut: "Ctrl 5", keywords: "drives storage wifi adapters graphics" },
  { id: "startup", label: "Show Startup Apps", description: "Inspect Windows Run and Startup folder entries", category: "Navigate", shortcut: "Ctrl 6", keywords: "login boot autorun autostart" },
  { id: "services", label: "Show Windows Services", description: "Inspect running services, boot mode and service processes", category: "Navigate", shortcut: "Ctrl 7", keywords: "service manager automatic disabled stopped" },
  { id: "settings", label: "Open Settings", description: "Configure Task and keyboard shortcuts", category: "Navigate", shortcut: "Ctrl 8" },
  { id: "search", label: "Focus Process Search", description: "Filter by name, PID or resource expression", category: "Inspect", shortcut: "Ctrl K", keywords: "find" },
  { id: "inspector", label: "Toggle Process Inspector", description: "Show or hide the right-hand properties pane", category: "Inspect", shortcut: "Ctrl B", keywords: "sidebar properties" },
  { id: "drawer", label: "Toggle Diagnostic Drawer", description: "Open the activity log and shortcuts", category: "Inspect", shortcut: "Esc", keywords: "bottom pane devtools events" },
  { id: "copy-pid", label: "Copy Selected Process ID", description: "Copy the currently selected PID", category: "Inspect", keywords: "clipboard" },
  { id: "find-window-process", label: "Target Window Mode", description: "Hover to preview the owning process, then click to select · Esc cancels", category: "Inspect", shortcut: "Ctrl Shift W", keywords: "target crosshair sysinternals process explorer pick window" },
  { id: "tree", label: "Toggle Process Tree", description: "Group processes by parent and child", category: "View", keywords: "hierarchy ancestry" },
  { id: "density", label: "Toggle Row Density", description: "Switch compact and comfortable layouts", category: "View", keywords: "compact spacing" },
  { id: "theme", label: "Switch Color Theme", description: "Change between zinc dark and light", category: "View", keywords: "appearance" },
  { id: "stable", label: "Hold Process Positions", description: "Freeze ordering without freezing live metrics", category: "View", keywords: "stable sort stop jumping" },
  { id: "interval", label: "Reorder Every 5 Seconds", description: "Periodically sort without constant row movement", category: "View", keywords: "sort interval" },
  { id: "live", label: "Enable Live Sorting", description: "Continuously sort with incoming metrics", category: "View", keywords: "realtime" },
  { id: "sort-cpu", label: "Sort by CPU", description: "Highest utilization first", category: "Filter" },
  { id: "sort-memory", label: "Sort by Memory", description: "Largest working set first", category: "Filter", keywords: "ram" },
  { id: "sort-io", label: "Sort by Disk Write", description: "Find the processes writing most data", category: "Filter", keywords: "io disk write" },
  { id: "filter-cpu", label: "Filter CPU Above 10%", description: "Only processes using significant CPU", category: "Filter", keywords: "busy expensive" },
  { id: "filter-memory", label: "Filter Memory Above 1 GiB", description: "Only large memory consumers", category: "Filter", keywords: "ram large" },
  { id: "clear-filter", label: "Clear Process Filters", description: "Show all processes again", category: "Filter" },
  { id: "refresh", label: "Refresh Now", description: "Request the newest available process snapshot", category: "System", shortcut: "F5", keywords: "update resample" },
];

export interface RankedCommand { command: TaskCommand; score: number }
export interface ProcessMatch { row: ProcessRow; key: string; score: number }

/** Token-aware, deterministic, accent-insensitive scoring. No expensive fuzzy
 * edit-distance matrix and no sorting thousands of rows for quick-open. */
function normalize(value: string) {
  return value.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
}
function scoreText(input: string, candidate: string): number {
  const needle = normalize(input);
  const text = normalize(candidate);
  if (!needle) return 1;
  if (needle === text) return 200;
  if (text.startsWith(needle)) return 125 - Math.min(needle.length / 100, 1);
  const at = text.indexOf(needle);
  if (at >= 0) return 90 - Math.min(at, 40);
  const words = needle.split(/\s+/).filter(Boolean);
  if (words.length > 1) {
    const located = words.map(word => text.indexOf(word));
    if (located.every(at => at >= 0)) return 40 - Math.min(located.reduce((a, b) => a + b, 0) / 10, 30);
  }
  // Initials/subsequence for Ctrl+Shift+P shorthand, e.g. "sperf".
  let j = 0;
  for (let i = 0; i < text.length && j < needle.length; i++) {
    if (text[i] === needle[j]) j++;
  }
  return j === needle.length ? 12 - Math.min(text.length / 100, 9) : 0;
}
export function matchCommands(query: string, list = TASK_COMMANDS, limit = 10): RankedCommand[] {
  const q = query.replace(/^>\s*/, "").trim();
  const scored: RankedCommand[] = [];
  for (const command of list) {
    if (command.enabled === false) continue;
    const label = scoreText(q, command.label);
    const keywords = q ? scoreText(q, command.keywords ?? "") : 0;
    const description = q ? scoreText(q, command.description) : 0;
    const score = Math.max(label, keywords * 0.85, description * 0.65);
    if (score > 0) scored.push({ command, score });
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, Math.max(0, limit));
}
/** Bounded top-k insertion avoids an N log N sort on every Quick Open input. */
export function matchProcesses(query: string, rows: readonly ProcessRow[], limit = 15): ProcessMatch[] {
  const q = query.replace(/^@\s*/, "").trim();
  if (!q || q.length > 120) return [];
  const found: ProcessMatch[] = [];
  for (const row of rows) {
    const nameScore = scoreText(q, row.name);
    const pidScore = String(row.pid) === q ? 260 : String(row.pid).startsWith(q) ? 175 : 0;
    const pathScore = q.length >= 3 ? scoreText(q, row.executable ?? "") * 0.6 : 0;
    const score = Math.max(nameScore, pidScore, pathScore);
    if (!score) continue;
    const item: ProcessMatch = { row, key: processKey(row), score };
    let index = found.findIndex(other => other.score < score);
    if (index < 0) index = found.length;
    if (index >= limit) continue;
    found.splice(index, 0, item);
    if (found.length > limit) found.pop();
  }
  return found;
}
