import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useSyncExternalStore } from "react";
import { nativeRuntime } from "../hooks/use-monitor";

/**
 * Icon IPC is deliberately viewport-driven: virtualized rows request icons
 * only when mounted. A single bounded flush serializes shell work without
 * forcing the process sampler or the main app tree to wait.
 */
type IconResponse = { path: string; dataUrl: string | null };
// Count limits alone do not bound the heap: PNG data URLs vary considerably.
// Base64 is ASCII, but account for worst-case two-byte JS string storage.
const CACHE_LIMIT = 384;
const CACHE_BYTES_LIMIT = 3 * 1024 * 1024;
const BATCH_SIZE = 32;
const QUEUE_LIMIT = 256;
const PREFETCH_QUEUE_LIMIT = 48;
const cache = new Map<string, string | null>();
const foreground = new Map<string, string>();
const prefetch = new Map<string, string>();
const subscribers = new Map<string, Set<() => void>>();
let cacheBytes = 0;
let scheduled = false;
let flushing = false;

export function iconKey(executable: string | null | undefined): string | null {
  if (!executable || executable.length > 2048 || executable.includes("\0")) return null;
  const value = executable.trim().replace(/\//g, "\\");
  // Never hand Shell untrusted network, device, relative or browser-preview paths.
  if (!/^[a-zA-Z]:\\[^\\]/.test(value)) return null;
  return value.toLowerCase();
}

function publish(key: string, value: string | null): void {
  const old = cache.get(key);
  if (cache.has(key)) cacheBytes -= entryBytes(key, old ?? null);
  cache.delete(key);
  cache.set(key, value);
  cacheBytes += entryBytes(key, value);
  while (cache.size > CACHE_LIMIT || cacheBytes > CACHE_BYTES_LIMIT) {
    // A visible ProcessIcon should outlive a speculative recorder prefetch.
    // Scan only the bounded cache, prioritizing entries with no subscribers.
    let oldest: string | undefined;
    for (const candidate of cache.keys()) {
      if (oldest === undefined) oldest = candidate;
      if (!subscribers.has(candidate)) { oldest = candidate; break; }
    }
    if (oldest === undefined) break;
    const removed = cache.get(oldest) ?? null;
    cache.delete(oldest);
    cacheBytes -= entryBytes(oldest, removed);
    // The extreme case of more mounted icons than the heap budget permits
    // degrades to a placeholder rather than allowing unlimited memory growth.
    if (oldest !== key) subscribers.get(oldest)?.forEach(notify => notify());
  }
  subscribers.get(key)?.forEach(notify => notify());
}

function entryBytes(key: string, value: string | null): number {
  return 64 + (key.length + (value?.length ?? 0)) * 2;
}

function queueFlush(): void {
  if (scheduled || flushing || !nativeRuntime) return;
  scheduled = true;
  window.setTimeout(() => { scheduled = false; void flush(); }, 18);
}

async function flush(): Promise<void> {
  if (flushing || (foreground.size === 0 && prefetch.size === 0)) return;
  flushing = true;
  const batch: [string, string][] = [];
  for (const queue of [foreground, prefetch]) {
    for (const [key, path] of queue) {
      batch.push([key, path]);
      queue.delete(key);
      if (batch.length === BATCH_SIZE) break;
    }
    if (batch.length === BATCH_SIZE) break;
  }
  try {
    const icons = await invoke<IconResponse[]>("get_process_icons", { paths: batch.map(([, path]) => path) });
    const requested = new Set(batch.map(([key]) => key));
    const matched = new Map<string, string | null>();
    for (const result of icons) {
      const key = iconKey(result.path);
      if (key && requested.has(key)) matched.set(key, result.dataUrl);
    }
    for (const [key] of batch) publish(key, matched.get(key) ?? null);
  } catch {
    // Negative caching avoids repeatedly hammering the native shell on failure.
    for (const [key] of batch) publish(key, null);
  } finally {
    flushing = false;
    if (foreground.size || prefetch.size) queueFlush();
  }
}

function requestIcon(path: string | null | undefined, speculative = false): void {
  const key = iconKey(path);
  if (!nativeRuntime || !key || cache.has(key) || foreground.has(key)) return;
  if (speculative) {
    if (prefetch.has(key) || prefetch.size >= PREFETCH_QUEUE_LIMIT) return;
    prefetch.set(key, path!.trim());
  } else {
    // Promote an already-queued speculative icon rather than issuing two calls.
    prefetch.delete(key);
    if (foreground.size >= QUEUE_LIMIT) return;
    foreground.set(key, path!.trim());
  }
  queueFlush();
}

/** Warm the shared bounded native/disk icon cache with recorded leaders.
 * Recording frames store paths, never repeated base64 image payloads. */
export function prefetchRecordedProcessIcons(frames: readonly {
  topCpu: readonly {executable?: string | null}[];
  topIo: readonly {executable?: string | null}[];
  topMemory?: readonly {executable?: string | null}[];
}[]): void {
  // Only warm the newest two frames. Historical grids fetch their mounted
  // rows at foreground priority; warming eight frames caused avoidable churn.
  for (let i = frames.length - 1; i >= Math.max(0, frames.length - 2); i--) {
    const frame = frames[i];
    for (const group of [frame.topCpu, frame.topIo, frame.topMemory ?? []]) {
      for (const leader of group) requestIcon(leader.executable, true);
    }
  }
}

export function useProcessIcon(path: string | null | undefined): string | null {
  const key = iconKey(path);
  const subscribe = useCallback((notify: () => void) => {
    if (!key) return () => {};
    let listeners = subscribers.get(key);
    if (!listeners) subscribers.set(key, listeners = new Set());
    listeners.add(notify);
    return () => {
      listeners!.delete(notify);
      if (listeners!.size === 0) subscribers.delete(key);
    };
  }, [key]);
  const getSnapshot = useCallback(() => key ? cache.get(key) ?? null : null, [key]);
  const dataUrl = useSyncExternalStore(subscribe, getSnapshot, () => null);
  useEffect(() => { requestIcon(path); }, [path]);
  return dataUrl;
}
