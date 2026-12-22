import type { StartupEntry } from "../hooks/use-system-inventory.ts";

export type StartupScope = "all" | "registry" | "folder" | "scheduled" | "packaged" | "other";
export type StartupOrder = "name" | "status" | "source" | "command" | "account";
export type StartupStateFilter = "all" | "enabled" | "disabled" | "unknown";
export type StartupSource = {
  kind: "registry" | "folder" | "scheduled" | "packaged" | "other";
  label: string;
  detail: string;
  scope: "user" | "machine" | "unknown";
};
export type StartupRow = StartupEntry & { id: string; source: StartupSource };

const compare = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const clean = (text: string | null | undefined) => (text ?? "").trim();

export function classifyStartupSource(raw: string): StartupSource {
  const original = clean(raw);
  const location = original.replaceAll("/", "\\").toLowerCase();
  const machine = /^(?:hklm|hkey_local_machine)\\/.test(location);
  const user = /^(?:hku|hkey_users|hkcu|hkey_current_user)\\/.test(location);
  const scope = machine ? "machine" : user ? "user" : "unknown";
  const folder = /startup(?:\\|$)|start menu.*startup|startup folder/.test(location)
    && !/\\(?:run|runonce)(?:\\|$)/.test(location);
  if (folder) return {
    kind: "folder", label: "Startup folder",
    detail: scope === "machine" ? "All users" : scope === "user" ? "User" : "Folder",
    scope,
  };
  if (machine || user || /(?:registry|\\runonce|\\run\b)/.test(location)) {
    const once = /\\runonce(?:\\|$)/.test(location);
    return {
      kind: "registry", label: once ? "RunOnce registry" : "Run registry",
      detail: machine ? "Machine" : user ? "User" : "Registry", scope,
    };
  }
  return { kind: "other", label: original ? "Other location" : "Unknown source", detail: "WMI", scope };
}

export function startupKey(entry: StartupEntry): string {
  if (entry.id) return entry.id;
  // Include command and account; the same name may exist at multiple startup roots.
  return [entry.name, entry.location, entry.user, entry.command].join("\u0000");
}

export function decorateStartupEntries(entries: readonly StartupEntry[]): StartupRow[] {
  // Different Windows registrations of the same app remain independently
  // visible. Identical native IDs must never mount duplicate actionable rows.
  const seen = new Set<string>();
  return entries.filter(entry => {
    const id = startupKey(entry);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  }).map(entry => {
    const location = classifyStartupSource(entry.location);
    return {
      ...entry, id: startupKey(entry), source: entry.sourceKind === "scheduled"
        ? {kind: "scheduled",label:"Scheduled task",detail:entry.detail??"Logon / boot",scope:"machine"}
        : entry.sourceKind === "packaged"
        ? {kind:"packaged",label:"Packaged app",detail:entry.detail??"Windows package",scope:"user"}
        : entry.sourceKind === "other"
        ? {kind:"other",label:"Other discovery",detail:entry.detail??"Windows WMI",scope:"unknown"}
        : entry.sourceKind === "registry" && entry.detail
        ? {...location, detail:`${location.detail} · ${entry.detail}`}
        : location,
    };
  });
}

export function selectStartupEntries(
  entries: readonly StartupRow[], search: string, scope: StartupScope,
  order: StartupOrder, descending: boolean, state: StartupStateFilter = "all",
): StartupRow[] {
  const needle = search.trim().toLocaleLowerCase();
  const filtered = entries.filter(row => {
    if (scope !== "all" && row.source.kind !== scope) return false;
    const status=row.statusKnown===false||row.enabled===undefined?"unknown":row.enabled?"enabled":"disabled";
    if (state!=="all" && state!==status)return false;
    return !needle || [row.name, row.command, row.location, row.user,
      row.source.label, row.source.detail].some(value => value.toLocaleLowerCase().includes(needle));
  });
  const value = (row: StartupRow): string => order === "status"
    ? row.statusKnown===false||row.enabled===undefined?"2 Unknown":row.enabled?"0 Enabled":"1 Disabled"
    : order === "source"
    ? row.source.label + " " + row.source.detail + " " + row.location
    : order === "command" ? row.command : order === "account" ? row.user : row.name;
  // Decorate with the original position so duplicate names are deterministic,
  // even if the source engine is not stable. Sort only when user preferences change.
  const indexed = filtered.map((row, index) => ({row,index}));
  indexed.sort((a,b) => {
    const difference = compare.compare(value(a.row), value(b.row));
    return (descending ? -difference : difference) ||
      compare.compare(a.row.name,b.row.name) || a.index-b.index;
  });
  return indexed.map(item => item.row);
}
