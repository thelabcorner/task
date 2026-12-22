import type { StartupRow } from "./startup-inventory.ts";

/** A conservative parser for the executable portion of a Windows startup
 * command. Only absolute local .exe paths reach Task's existing shared icon
 * cache. Neither expansions nor child processes are launched here. */
export function startupExecutable(command: string): string | null {
  if (!command || command.length > 4096 || command.includes("\0")) return null;
  const quoted = /^\s*"([^"]+?\.exe)"(?=\s|$)/i.exec(command);
  const plain = quoted ? null : /^\s*(.+?\.exe)(?=\s|$)/i.exec(command);
  const executable = (quoted?.[1] ?? plain?.[1])?.trim().replaceAll("/", "\\");
  return executable && /^[a-zA-Z]:\\[^\\]/.test(executable) ? executable : null;
}

/** The parent group is a display abstraction, not an executable. Choose an
 * icon path from real children even when the startup commands differ. Prefer
 * a basename matching the displayed app, then the dominant registered binary.
 * All icons are resolved through the already bounded ProcessIcon cache. */
export function startupGroupIconExecutable(rows: readonly StartupRow[]): string | null {
  const candidates = new Map<string, {path:string;count:number;score:number}>();
  const name = rows[0]?.name.trim().toLocaleLowerCase() ?? "";
  for(const row of rows) {
    const path = startupExecutable(row.command);
    if (!path) continue;
    const key = path.toLowerCase();
    const basename = key.slice(key.lastIndexOf("\\")+1).replace(/\.exe$/,"");
    // Native source registration is preferable to a WMI-only guess; a
    // basename match is stronger evidence than the particular source type.
    const score = (basename===name ? 8 : 0) +
      (row.source.kind==="registry" ? 3 : row.source.kind==="scheduled" ? 2 : 1);
    const candidate=candidates.get(key);
    if(candidate){candidate.count++;candidate.score=Math.max(candidate.score,score);}
    else candidates.set(key,{path,count:1,score});
  }
  let selected: {path:string;count:number;score:number}|null=null;
  for(const candidate of candidates.values()) {
    if(!selected || candidate.score>selected.score ||
      (candidate.score===selected.score && candidate.count>selected.count) ||
      (candidate.count===selected.count && candidate.score===selected.score &&
       candidate.path.toLowerCase()<selected.path.toLowerCase())) selected=candidate;
  }
  return selected?.path ?? null;
}