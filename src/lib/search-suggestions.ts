import type { ProcessRow } from "./processes";

type Process = Pick<ProcessRow, "name" | "pid" | "executable" | "cpu" | "cpuReady" | "memory">;
export type ProcessSummary = {
  name: string; pid: number; count: number; cpu: number; memory: number;
  executable: string | null; mixed: boolean;
};
export type Offer = (text: string | number | null | undefined, kind: string, detail?: string, executable?: string | null) => void;
export type Source = (offer: Offer) => void;
export type PickItem = {
  text: string; kind: string; detail?: string; start: number; length: number;
  summary?: ProcessSummary; executable?: string | null;
  value: string; caret: number; rank: number;
};

const filters = [
  ["cpu>10%", "CPU above 10%"], ["cpu>50%", "CPU above 50%"],
  ["memory>1GiB", "Memory above 1 GiB"], ["mem>512MiB", "Memory above 512 MiB"],
  ["read>5MB", "Read above 5 MB/s"], ["write>5MB", "Write above 5 MB/s"],
  ["virtual>2GiB", "Virtual memory above 2 GiB"],
];

// Resolve only the final six options. The snapshot owns its totals, never the live rows.
function summarize(items: PickItem[], rows: readonly Process[]) {
  const names = new Map<string, PickItem>(), paths = new Map<string, PickItem>();
  const ids = new Map<number, PickItem>();
  for (const item of items) {
    if (item.kind === "Process") names.set(item.text.toLocaleLowerCase(), item);
    if (item.kind === "Path") paths.set(item.text.toLocaleLowerCase(), item);
    if (item.kind === "PID") ids.set(Number(item.text), item);
  }
  if (!names.size && !paths.size && !ids.size) return;
  function add(item: PickItem | undefined, row: Process) {
    if (!item) return;
    const info = item.summary ??= {
      name: row.name, pid: row.pid, count: 0, cpu: 0, memory: 0,
      executable: row.executable, mixed: false,
    };
    info.count++;
    // Unknown samples must not silently turn into a zero or a partial total.
    info.cpu += row.cpuReady === false || row.cpu < 0 ? NaN : row.cpu;
    info.memory += row.memory < 0 ? NaN : row.memory;
    if (info.executable !== row.executable &&
        info.executable?.toLowerCase() !== row.executable?.toLowerCase()) {
      info.mixed = true;
      info.executable = null;
    }
  }
  for (const row of rows) {
    if (names.size) add(names.get(row.name.toLocaleLowerCase()), row);
    if (paths.size && row.executable) add(paths.get(row.executable.toLocaleLowerCase()), row);
    if (ids.size) add(ids.get(row.pid), row);
  }
}

export function suggest(value: string, caret: number, source?: Source, processes?: readonly Process[]) {
  let left = 0, right = value.length;
  if (processes) {
    let quoted = false;
    for (let i = 0; i < value.length; i++) {
      if (value[i] === '"') quoted = !quoted;
      if (!quoted && /\s/.test(value[i])) {
        if (i < caret) left = i + 1;
        else { right = i; break; }
      }
    }
  }
  const term = processes ? value.slice(left, caret) : value.trim();
  const prefix = processes ? /^-?(?:(?:name|exe|path|pid):)?/i.exec(term)![0] : "";
  const field = prefix.replace(/^-/, "").toLowerCase();
  const needle = term.slice(prefix.length).replace(processes ? /"/g : /$^/, "").toLocaleLowerCase();
  const best: PickItem[] = [];
  if (!needle && !field) return best;
  const offer: Offer = (raw, kind, detail, executable) => {
    if (raw == null) return;
    const text = String(raw).trim();
    if (!text || text.length > 512 || /[\r\n]/.test(text)) return;
    const key = text.toLocaleLowerCase();
    const start = key.indexOf(needle);
    if (start < 0) return;
    const rank = (start === 0 ? 0 : /\W/.test(key[start - 1]) ? 1000 : 2000)
      + (kind === "Filter" ? -100 : 0) + Math.min(start, 100) + text.length / 1000;
    if (best.length === 6 && rank >= best[5].rank) return;
    if (best.some(item => item.text.toLocaleLowerCase() === key)) return;
    let insert = text;
    if (processes && kind !== "Filter") {
      if (text.includes('"')) return;
      insert = /\s/.test(text) ? '"' + text + '"' : text;
      if (!field && kind === "Path") insert = "path:" + insert;
      if (!field && kind === "PID") insert = "pid:" + insert;
      if (!field && kind === "Process" && /^(or$|-|[a-z]+:)/i.test(text)) insert = "name:" + insert;
    }
    const head = value.slice(0, left) + prefix + insert;
    const next = head + value.slice(right);
    if (next === value) return;
    const index = best.findIndex(item => item.rank > rank);
    best.splice(index < 0 ? best.length : index, 0,
      { text, kind, detail, executable, rank, start, length: needle.length, value: next, caret: head.length });
    if (best.length > 6) best.pop();
  };
  if (processes) {
    if (!field) for (const [sample, detail] of filters) {
      if (sample.startsWith(needle)) offer(sample, "Filter", detail);
    }
    for (const row of processes) {
      if (!field || field === "name:") offer(row.name, "Process");
      if (field === "pid:" || (!field && /^\d+$/.test(needle))) offer(row.pid, "PID", row.name);
      if (field === "path:" || field === "exe:" || (!field && /[\\/:]/.test(needle))) offer(row.executable, "Path");
    }
    summarize(best, processes);
  } else source?.(offer);
  return best;
}
