import { invoke } from "@tauri-apps/api/core";
import { nativeRuntime } from "../hooks/use-monitor";
import { isTaskSuspended, subscribeTaskActivity } from "./window-activity";

/**
 * A single-IPC, single-timer, sequence-aware snapshot cursor shared by all
 * mounted views using a native provider. Fastest owner selects the cadence.
 * External stores hold one immutable snapshot, never duplicate histories.
 */
export function createSharedSnapshotPoller<T extends {sequence: number}>(command: string) {
  type State = { snapshot: T | null; error: string | null };
  let state: State = { snapshot: null, error: null };
  const listeners = new Set<() => void>();
  const owners = new Map<number, number>();
  let ownerId = 0;
  let timer: number | undefined;
  let flight: Promise<void> | null = null;
  let unsubscribeActivity: (() => void) | null = null;

  const get = () => state;
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  };
  const publish = (next: State) => {
    if (state.snapshot === next.snapshot && state.error === next.error) return;
    state = next;
    for (const listener of listeners) listener();
  };
  const clearTimer = () => {
    if (timer !== undefined) window.clearTimeout(timer);
    timer = undefined;
  };
  const schedule = (ms: number) => {
    clearTimer();
    if (!owners.size || isTaskSuspended()) return;
    timer = window.setTimeout(() => {
      timer = undefined;
      void tick();
    }, ms);
  };
  const refresh = (): Promise<void> => {
    if (!nativeRuntime || isTaskSuspended()) return Promise.resolve();
    if (flight) return flight;
    const sequence = state.snapshot?.sequence ?? 0;
    flight = invoke<T | null>(command, { sequence }).then(next => {
      if (!isTaskSuspended()) publish({
        snapshot: next && next.sequence > sequence ? next : state.snapshot,
        error: null,
      });
    }).catch(error => {
      if (!isTaskSuspended()) publish({ snapshot: state.snapshot, error: String(error) });
    }).finally(() => { flight = null; });
    return flight;
  };
  const tick = async () => {
    if (!owners.size || isTaskSuspended()) return;
    await refresh();
    if (owners.size) schedule(Math.min(...owners.values()));
  };
  const activity = () => {
    clearTimer();
    if (!isTaskSuspended() && owners.size) void tick();
  };
  const acquire = (intervalMs: number) => {
    if (!nativeRuntime) return () => {};
    const first = owners.size === 0;
    const id = ++ownerId;
    owners.set(id, Number.isFinite(intervalMs) ? Math.max(250, intervalMs) : 1500);
    if (first) {
      unsubscribeActivity = subscribeTaskActivity(activity);
      void tick();
    } else if (!flight) {
      // The shared latest snapshot is immediately available to the new view.
      // Recompute cadence without an extra redundant IPC burst on tab entry.
      schedule(Math.min(...owners.values()));
    }
    return () => {
      owners.delete(id);
      if (!owners.size) {
        clearTimer();
        unsubscribeActivity?.();
        unsubscribeActivity = null;
      } else if (!flight) schedule(Math.min(...owners.values()));
    };
  };
  return {get, subscribe, refresh, acquire};
}
