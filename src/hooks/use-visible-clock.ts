import { useCallback, useSyncExternalStore } from "react";
import { isTaskSuspended, subscribeTaskActivity } from "../lib/window-activity";

/** One time source and timer shared by every mounted freshness display.
 * Minimize stops all clock wakes; restore publishes actual wall time once. */
let current = Date.now();
let timer: number | undefined;
let activityUnsubscribe: (() => void) | null = null;
const listeners = new Map<() => void, number>();

function publish() {
  current = Date.now();
  for (const notify of listeners.keys()) notify();
}
function stopTimer() {
  if (timer !== undefined) window.clearInterval(timer);
  timer = undefined;
}
function reconcileTimer() {
  stopTimer();
  if (!listeners.size || isTaskSuspended()) return;
  publish();
  const cadence = Math.min(...listeners.values());
  timer = window.setInterval(publish, cadence);
}
function subscribeClock(notify: () => void, intervalMs: number) {
  const wasEmpty = listeners.size === 0;
  listeners.set(notify, Number.isFinite(intervalMs) ? Math.max(250, intervalMs) : 1000);
  if (wasEmpty) activityUnsubscribe = subscribeTaskActivity(reconcileTimer);
  reconcileTimer();
  return () => {
    listeners.delete(notify);
    if (!listeners.size) {
      stopTimer();
      activityUnsubscribe?.();
      activityUnsubscribe = null;
    } else reconcileTimer();
  };
}
const getClock = () => current;

export function useVisibleClock(periodMs = 1000): number {
  const subscribe = useCallback(
    (notify: () => void) => subscribeClock(notify, periodMs), [periodMs],
  );
  return useSyncExternalStore(subscribe, getClock, getClock);
}
