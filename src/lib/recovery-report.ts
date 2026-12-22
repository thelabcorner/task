/** Recovery data and actions must not import React or workspace runtime. */
export const WORKSPACE_STORAGE_KEY = "task.workspace.v1";
export const RECOVERY_VIEW_KEY = "task.recovery.view.v1";
export const STARTUP_TIMEOUT_MS = 10_000;
export type RecoveryKind = "timeout" | "script" | "resource" | "policy" | "rejection" | "render";
export type StartupEvent = { label: string; elapsedMs: number };
export type RecoveryReport = { kind: RecoveryKind; detail: string; elapsedMs?: number; events?: readonly StartupEvent[] };
/** Only observed milestones. A missing event is not evidence of a failed subsystem. */
export function createStartupJournal(now: () => number) {
  const origin = now();
  const events: StartupEvent[] = [];
  return {
    elapsed: () => Math.max(0, now() - origin),
    mark(label: string) {
      if (events.some(event => event.label === label)) return;
      if (events.length < 16) events.push({ label, elapsedMs: Math.max(0, now() - origin) });
    },
    snapshot: () => events.map(event => ({ ...event })),
  };
}
export const recoveryKinds = {
  timeout: { title: "Task startup timed out", code: "STARTUP_TIMEOUT", stage: "First application render", summary: "The interface did not become ready before the startup deadline." },
  script: { title: "Task failed to start", code: "STARTUP_SCRIPT", stage: "Script execution", summary: "An error interrupted the application during startup." },
  resource: { title: "Task could not load a startup resource", code: "STARTUP_RESOURCE", stage: "Resource loading", summary: "A required script or stylesheet could not be loaded." },
  policy: { title: "Task startup script was blocked", code: "STARTUP_POLICY", stage: "Content security policy", summary: "A startup script was blocked by the application's security policy." },
  rejection: { title: "Task failed during startup", code: "STARTUP_REJECTION", stage: "Asynchronous initialization", summary: "An unhandled asynchronous error interrupted startup." },
  render: { title: "Task could not render this view", code: "RENDER_FAILURE", stage: "Application rendering", summary: "The interface encountered an error while rendering a view." },
} as const;
export function recoveryText(report: RecoveryReport): string {
  const info = recoveryKinds[report.kind];
  return [info.title, "Code: " + info.code, "Stage: " + info.stage,
    ...(report.elapsedMs === undefined ? [] : ["Elapsed: " + Math.round(report.elapsedMs) + " ms"]),
    ...(report.events?.length ? ["", "Observed startup events:",
      ...report.events.map(event => Math.round(event.elapsedMs) + " ms — " + event.label)] : []),
    "", report.detail || "No additional error details were reported."].join("\n");
}
/** Session-local intent survives reload and cannot be overwritten by the old
 * application's pagehide/beforeunload workspace flush. */
export function requestProcessesRecovery(storage: Pick<Storage, "setItem">): void {
  storage.setItem(RECOVERY_VIEW_KEY, "processes");
}
export function consumeProcessesRecovery(storage: Pick<Storage, "getItem" | "removeItem">): boolean {
  if (storage.getItem(RECOVERY_VIEW_KEY) !== "processes") return false;
  storage.removeItem(RECOVERY_VIEW_KEY);
  return true;
}
