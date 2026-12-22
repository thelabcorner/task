import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {test} from "node:test";

const rust = readFileSync(new URL("../src-tauri/src/process_wait_chain.rs", import.meta.url), "utf8");
const ui = readFileSync(new URL("../src/components/process-wait-chain.tsx", import.meta.url), "utf8");

function has(source, pattern, label) {
  assert.ok(pattern.test(source), label);
}
function lacks(source, pattern, label) {
  assert.ok(!pattern.test(source), label);
}

test("wait-chain lane uses the real Windows WCT lifecycle and closes its session", () => {
  has(rust, /OpenThreadWaitChainSession/, "must open a WCT session");
  has(rust, /GetThreadWaitChain/, "must call GetThreadWaitChain");
  has(rust, /CloseThreadWaitChainSession/, "must close the WCT session");
  has(rust, /WCT_ASYNC_OPEN_FLAG/, "must use the asynchronous session for bounded waiting");
  has(rust, /WCTP_GETINFO_ALL_FLAGS/, "must request out-of-process COM/CS traversal like the SDK sample");
  has(rust, /MAX_NODES: usize = 16/, "must cap WCT nodes at WCT_MAX_NODE_COUNT");
  has(rust, /impl Drop for WctSession/, "session RAII cleanup");
  has(rust, /fn cancel\(&mut self\)/, "documented WCT cancellation path");
  has(rust, /RegisterWaitChainCOMCallback/, "must register COM helper callbacks");
  has(rust, /CoGetCallState/, "COM helper 1");
  has(rust, /CoGetActivationState/, "COM helper 2");
});

test("wait-chain lane is bounded, on-demand, and never suspends threads", () => {
  has(rust, /MAX_THREADS: usize = 64/, "thread cap");
  has(rust, /DEFAULT_THREAD_TIMEOUT_MS: u32 = 250/, "default per-thread wait");
  has(rust, /MIN_THREAD_TIMEOUT_MS: u32 = 50/, "minimum timeout");
  has(rust, /MAX_THREAD_TIMEOUT_MS: u32 = 2_000/, "maximum timeout");
  has(rust, /TOTAL_BUDGET_MS: u64 = 3_000/, "aggregate budget");
  has(rust, /fn clamp_timeout/, "server-side timeout clamp");
  has(rust, /Some\(0\) => Err/, "zero timeout rejected");
  has(rust, /aggregate wait-chain budget/, "aggregate deadline enforcement");
  lacks(rust, /SuspendThread|ResumeThread|NtSuspendThread|TerminateThread/, "no arbitrary thread/process suspension");
  lacks(rust, /EnumProcesses|TH32CS_SNAPPROCESS/, "no global process scan");
  has(rust, /CreateToolhelp32Snapshot\(TH32CS_SNAPTHREAD, 0\)/, "one on-demand thread snapshot");
  has(rust, /entry\.owner_pid == pid/, "snapshot filtered to selected PID");
});

test("wait-chain lane pins exact process and thread identity on every path", () => {
  has(rust, /GetProcessTimes/, "exact FILETIME identity");
  has(rust, /Process identity changed during wait-chain inspection/, "post-read identity refusal");
  has(rust, /GetProcessIdOfThread/, "thread-owner guard");
  has(rust, /fn thread_owner_matches/, "thread owner helper");
  has(rust, /THREAD_QUERY_LIMITED_INFORMATION/, "minimal thread access rights");
  has(rust, /root_identity_matches/, "WCT root PID/TID guard");
  has(rust, /identityMismatch/, "identity mismatch state");
  has(rust, /fn process_exited/, "exit detection");
  has(rust, /process_exited: bool/, "exit surfaced in snapshot");
});

test("wait-chain lane distinguishes denied, partial, timeout, and deadlock states", () => {
  has(rust, /ERROR_ACCESS_DENIED/, "access-denied handling");
  has(rust, /outcome_without_nodes\(\s*"denied"/, "denied has no fabricated nodes");
  has(rust, /no wait information is invented/, "denied is not turned into no-wait");
  has(rust, /outcome_without_nodes\(\s*"timeout"/, "timeout state");
  has(rust, /No WCT callback within/, "timeout is explicit");
  has(rust, /any_deadlock/, "cycle/deadlock distinguished");
  has(rust, /threads_truncated: bool/, "truncation evidence");
  has(rust, /partial: bool/, "partial evidence");
});

test("wait-chain module is self-contained so F needs no Cargo feature change", () => {
  lacks(rust, /crate::/, "no crate-internal coupling");
  lacks(rust, /windows_sys::/, "no extra windows-sys feature");
  has(rust, /#\[link\(name = "advapi32"\)\]/, "Advapi32 linkage");
  has(rust, /#\[link\(name = "kernel32"\)\]/, "Kernel32 linkage");
});

test("wait-chain UI is user-initiated only, with no timer, sampler, or new tab", () => {
  has(ui, /export function ProcessWaitChainFields\(\{row\}:\{row:ProcessRow\}\)/, "exported inspector component");
  has(ui, /invoke<WaitChainSnapshot>\("get_process_wait_chain"/, "exact command");
  has(ui, /nativeRuntime/, "native runtime guard");
  has(ui, /Analyze wait chain/, "explicit user trigger");
  lacks(ui, /setInterval|setTimeout|requestAnimationFrame/, "no timer/polling");
  lacks(ui, /role="tab"|INSPECTOR_TABS/, "no new tab");
  has(ui, /never scans processes in the background/, "no ambient scan copy");
  has(ui, /never suspends a thread/, "no suspension copy");
  has(ui, /Access denied/, "denied state rendered");
  has(ui, /Timed out/, "timeout state rendered");
  has(ui, /Partial result/, "partial state rendered");
  has(ui, /Deadlock cycle/, "deadlock distinguished in UI");
  has(ui, /result\.creationTicks!==row\.creationTicks/, "result identity re-check");
});
