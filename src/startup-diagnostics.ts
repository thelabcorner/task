import { STARTUP_TIMEOUT_MS, createStartupJournal, type RecoveryKind } from "./lib/recovery-report";
import { dismissStartupRecovery, presentRecovery } from "./recovery-surface";

let appReady = false;
const journal = createStartupJournal(() => performance.now());
journal.mark("Recovery watchdog initialized");
window.addEventListener("task-main-entry", () => journal.mark("Application entry evaluated"));
window.addEventListener("task-render-requested", () => journal.mark("Initial render requested"));
function showStartupFailure(kind: RecoveryKind, detail: string): void {
  if (!appReady) presentRecovery({ kind, detail, elapsedMs: journal.elapsed(), events: journal.snapshot() });
}

window.addEventListener("task-app-ready", () => {
  appReady = true;
  window.clearTimeout(watchdog);
  document.getElementById("task-boot-status")?.remove();
  dismissStartupRecovery();
});
window.addEventListener("error", event => {
  const failure = event as ErrorEvent;
  if (failure.message) {
    const location = failure.filename
      ? "\n" + failure.filename + ":" + failure.lineno + ":" + failure.colno
      : "";
    showStartupFailure("script", failure.message + location +
      (failure.error instanceof Error && failure.error.stack ? "\n\n" + failure.error.stack : ""));
    return;
  }
  const target = event.target;
  if (target instanceof HTMLScriptElement) showStartupFailure("resource", target.src);
  else if (target instanceof HTMLLinkElement && (target.rel === "stylesheet" || target.rel === "modulepreload"))
    showStartupFailure("resource", target.href);
}, true);
window.addEventListener("securitypolicyviolation", event => {
  if (appReady || !event.effectiveDirective.startsWith("script-src")) return;
  showStartupFailure("policy",
    event.effectiveDirective + "\n" + (event.blockedURI || "inline script"));
});
window.addEventListener("unhandledrejection", event => {
  const reason = event.reason;
  showStartupFailure("rejection",
    reason instanceof Error ? reason.stack || reason.message : String(reason));
});
const watchdog = window.setTimeout(() => {
  if (!appReady) {
    showStartupFailure("timeout",
      "The UI did not complete its first React render within 10 seconds.");
  }
}, STARTUP_TIMEOUT_MS);

// Register the recovery watchdog before evaluating any React/application code.
// Separate HTML module tags are merged by Vite in production, so the main
// application must be a dynamic import, not a second static entry script.
journal.mark("Application import requested");
void import("./main").then(() => {
  journal.mark("Application module resolved");
}).catch((reason: unknown) => {
  showStartupFailure("script", reason instanceof Error ? reason.stack || reason.message : String(reason));
});
