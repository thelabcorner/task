/**
 * Bounded most-recently-used history for the Run new task dialog.
 *
 * Only the program text (the "Open:" value) is remembered, the way Windows Run
 * does. Arguments, working directory and elevation are never persisted, and an
 * entry is recorded only after the native launcher reports success.
 */
export const RUN_TASK_HISTORY_KEY = "task.runTask.history";
export const RUN_TASK_ADVANCED_KEY = "task.runTask.advancedOpen";
export const RUN_TASK_HISTORY_LIMIT = 16;
const MAX_ENTRY_LENGTH = 4096;

function clean(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  return text && text.length <= MAX_ENTRY_LENGTH ? text : null;
}

/** Case-insensitive de-duplication matches Windows path and program-name semantics. */
const keyOf = (value: string) => value.toLowerCase();

export function normalizeRunHistory(raw: unknown, limit = RUN_TASK_HISTORY_LIMIT): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const text = clean(item);
    if (!text || seen.has(keyOf(text))) continue;
    seen.add(keyOf(text));
    out.push(text);
    if (out.length >= limit) break;
  }
  return out;
}

export function pushRunHistory(
  history: readonly string[],
  entry: string,
  limit = RUN_TASK_HISTORY_LIMIT,
): string[] {
  const text = clean(entry);
  if (!text) return normalizeRunHistory(history, limit);
  return normalizeRunHistory([text, ...history], limit);
}

export function removeRunHistory(history: readonly string[], entry: string): string[] {
  const key = keyOf(entry.trim());
  return history.filter(item => keyOf(item) !== key);
}

/** Entries containing the typed text (prefix matches first); all entries when empty. */
export function filterRunHistory(history: readonly string[], query: string): string[] {
  const needle = keyOf(query.trim());
  if (!needle) return [...history];
  const prefix: string[] = [];
  const inner: string[] = [];
  for (const item of history) {
    const key = keyOf(item);
    if (key === needle) continue;
    if (key.startsWith(needle)) prefix.push(item);
    else if (key.includes(needle)) inner.push(item);
  }
  return [...prefix, ...inner];
}

function storage(): Storage | undefined {
  try {
    return typeof localStorage !== "undefined" ? localStorage : undefined;
  } catch {
    return undefined;
  }
}

export function loadRunHistory(store: Storage | undefined = storage()): string[] {
  try {
    const raw = store?.getItem(RUN_TASK_HISTORY_KEY);
    return raw ? normalizeRunHistory(JSON.parse(raw)) : [];
  } catch {
    return [];
  }
}

export function saveRunHistory(history: readonly string[], store: Storage | undefined = storage()) {
  try {
    store?.setItem(RUN_TASK_HISTORY_KEY, JSON.stringify(normalizeRunHistory(history)));
  } catch {
    /* Storage can be full or blocked; history is a convenience only. */
  }
}

export function loadAdvancedOpen(store: Storage | undefined = storage()): boolean {
  try {
    return store?.getItem(RUN_TASK_ADVANCED_KEY) === "1";
  } catch {
    return false;
  }
}

export function saveAdvancedOpen(open: boolean, store: Storage | undefined = storage()) {
  try {
    store?.setItem(RUN_TASK_ADVANCED_KEY, open ? "1" : "0");
  } catch {
    /* ignore */
  }
}
