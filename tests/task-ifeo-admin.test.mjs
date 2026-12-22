import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const app = read("../src/app.tsx");
const lib = read("../src-tauri/src/lib.rs");
const admin = read("../src-tauri/src/task_ifeo_admin.rs");
const bridgeReady = read("../src-tauri/src/task_manager_bridge_ready.rs");
const readyMarker = read("../src-tauri/src/task_window_ready_marker.rs");
const registry = read("../src-tauri/src/task_manager_replacement.rs");
const oem = read("../src-tauri/src/taskmgr_oem_research.rs");

test("readiness requires a successful native snapshot, post-paint frames, and fresh heartbeats", () => {
  assert.ok(app.includes('invoke("notify_task_ready")'), "React must invoke the readiness command");
  assert.ok(app.includes('invoke("notify_task_not_ready")'), "sampler failure must withdraw readiness");
  const readinessStart = app.indexOf("const { snapshot, error, history, refresh } = useMonitor(intervalMs);");
  const readinessEnd = app.indexOf("const startWindowTarget", readinessStart);
  const readinessBlock = app.slice(readinessStart, readinessEnd);
  assert.ok(readinessStart >= 0 && readinessEnd > readinessStart, "readiness must follow native monitor state");
  assert.match(readinessBlock, /if\s*\(!snapshot\s*\|\|\s*error\)/,
    "empty or failed native sampling must not count as usable UI");
  const frames = readinessBlock.match(/requestAnimationFrame\(/g) ?? [];
  const cancels = readinessBlock.match(/cancelAnimationFrame\(/g) ?? [];
  assert.equal(frames.length, 2, "a second nested frame is required after the first paint");
  assert.equal(cancels.length, 2, "both frame ids must be cancelled on cleanup");
  assert.ok(readinessBlock.indexOf("notify_task_ready") > readinessBlock.indexOf("requestAnimationFrame"),
    "the acknowledgement must happen inside the frame callbacks");
  const heartbeatMs = Number(/setInterval\([\s\S]*?\},\s*(\d+)\)/.exec(readinessBlock)?.[1]);
  const markerMaxAge = /WINDOW_READY_MAX_AGE_MS: u64 = ([\d_]+);/.exec(bridgeReady)?.[1] ?? "";
  const markerMaxAgeMs = Number(markerMaxAge.replaceAll("_", ""));
  assert.ok(heartbeatMs > 0 && heartbeatMs < markerMaxAgeMs,
    "renderer heartbeat must refresh the marker before the native expiry");
  assert.ok(readinessBlock.includes("if (!nativeRuntime) return;"), "preview/non-native sessions stay silent");
});

test("replacement status is busy-aware, focus-refreshed and race-guarded", () => {
  assert.ok(app.includes("replacementBusy"), "toggle must expose a pending state");
  assert.ok(app.includes("disabled={!nativeRuntime || replacementBusy || oemBusy || !replacementStatus.canToggle}"),
    "the switch must be disabled while the verified change is running");
  assert.ok(app.includes("onFocusChanged"), "status must refresh when Task regains focus");
  assert.ok(app.includes("replacementStatusRequest.current"),
    "older status replies must not overwrite newer ones");
  assert.ok(app.includes("effective: !!res.effective"), "effective/broken state must reach the UI");
  assert.ok(app.includes("broken: !!res.broken"), "broken state must reach the UI");
});

test("UI never asserts OEM or administrator availability it cannot verify", () => {
  assert.equal(app.includes("OEM always available"), false);
  assert.equal(app.includes("Safe when replacement active"), false);
  assert.ok(app.includes("replacementStatus.oemRoute"), "OEM text must reflect native launch eligibility");
  assert.ok(app.includes("replacementFeedback"), "native outcomes are shown inline");
  assert.ok(!app.includes("alert('Failed to launch original Windows Task Manager"));
  assert.ok(!app.includes("alert('Failed to change Task Manager replacement"));
  assert.ok(app.includes("replacementOperation.current"), "synchronous operation guard prevents repeated launches");
});

test("native enable path uses the shared gate, verified helper wait and re-read", () => {
  assert.ok(lib.includes("task_ifeo_admin::apply_replacement_toggle"),
    "the enable command must run through the verified helper abstraction");
  assert.ok(admin.includes("SEE_MASK_NOCLOSEPROCESS"), "elevated helper must be awaitable");
  assert.ok(admin.includes("WaitForSingleObject"), "the helper completion must be observed");
  assert.ok(admin.includes("verify_toggle_state"), "actual IFEO state must be re-read before success");
  assert.equal(lib.includes("taskmgr_oem_research::launch_original_task_manager"), false,
    "Task must not create the OEM debug process from the long-lived Tauri runtime");
  assert.ok(lib.includes("task_ifeo_admin::launch_oem_task_manager"), "OEM must choose its native route");
  assert.ok(admin.includes("OemRoute::Bridge => launch_oem_via_bridge(install)"), "active replacement delegates to the standalone bridge");
  assert.ok(lib.includes("TASK_MANAGER_OPERATION.lock()"), "local launches and registry changes share a native guard");
});

test("ordinary launch verifies the system executable before running it and never uses debug bypass", () => {
  const start = oem.indexOf("fn launch_system_task_manager()");
  const end = oem.indexOf("/// Launch Microsoft's original", start);
  assert.ok(start >= 0 && end > start);
  const direct = oem.slice(start, end);
  assert.match(direct, /CREATE_SUSPENDED/);
  assert.match(direct, /original_taskmgr_path\(\)/);
  assert.ok(direct.indexOf("verify_oem_process_image(info.hProcess") < direct.indexOf("ResumeThread(info.hThread)"));
  assert.match(direct, /TerminateProcess\(info.hProcess/);
  assert.doesNotMatch(direct, /DEBUG_PROCESS|DEBUG_ONLY_THIS_PROCESS|ShellExecute|TaskManagerBridge/);
  assert.match(registry, /combine_registry_views\(read_view\(KEY_WOW64_64KEY\), read_view\(KEY_WOW64_32KEY\)\)/);
  assert.match(registry, /filtered_configuration\(key\)/);
  assert.match(registry, /wide\("UseFilter"\)/);
  assert.match(lib, /"canToggle": can_toggle/);
});

test("notification command is declared and registered exactly once", () => {
  const declarations = lib.match(/#\[tauri::command\]\s*\n\s*fn notify_task_ready/g) ?? [];
  assert.equal(declarations.length, 1);
  assert.ok(lib.includes("notify_task_ready,"), "command must be in generate_handler!");
  assert.ok(admin.includes('TASK_BRIDGE_READY_EVENT_ENV: &str = "TASK_BRIDGE_READY_EVENT"'));
  assert.ok(admin.includes("OpenEventW(EVENT_MODIFY_STATE"), "ack must open the event for modify");
  assert.ok(admin.includes("SetEvent"), "ack must signal the event");
  assert.ok(admin.includes("CloseHandle"), "ack must close the event handle");
});

test("not-ready command removes the reusable HWND marker", () => {
  assert.match(lib, /#\[tauri::command\]\s*\n\s*fn notify_task_not_ready/);
  assert.ok(lib.includes("notify_task_not_ready,"), "withdraw command must be in generate_handler!");
  assert.ok(admin.includes("RemovePropW"), "sampler failure must remove the HWND marker");
  assert.ok(admin.includes("encode_ready_timestamp"), "ready must publish a monotonic heartbeat timestamp");
  assert.ok(readyMarker.includes('WINDOW_READY_PROPERTY: &str = "Task.NativeFrontendReady.V2"'));
});
