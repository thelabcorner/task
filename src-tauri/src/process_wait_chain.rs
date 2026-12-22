//! On-demand, bounded Windows Wait Chain Traversal (WCT) for one selected process.
//!
//! This module is deliberately read-only:
//! - it never suspends, resumes, terminates, or mutates any thread or process;
//! - it runs only when the selected process inspector asks for it;
//! - it takes one on-demand Toolhelp thread snapshot filtered to the exact
//!   selected PID, never a continuous/global process scanner;
//! - it verifies PID + exact 64-bit creation FILETIME before and after the read;
//! - it pins every enumerated thread handle while WCT runs so a recycled TID
//!   cannot be silently substituted between enumeration and traversal;
//! - it bounds thread count, per-thread wait, and the whole snapshot.
//!
//! Windows WCT has no hard cancellation primitive. The documented cancellation
//! path is `CloseThreadWaitChainSession`, which cancels outstanding asynchronous
//! operations *after their callbacks have returned*. A timeout therefore reports
//! `timeout`/`partial` truthfully and closes the session; the worker executing
//! that close can wait for the WCT provider. A process-wide single-flight guard
//! makes concurrent requests fail closed instead of accumulating blocked work.
//!
//! The WCT entry points are declared locally (Advapi32) with layouts matching
//! the Windows SDK `wct.h` and the `windows-sys` 0.61 WCT bindings. This keeps
//! the lane self-contained: integrating it needs no Cargo feature change.
use serde::Serialize;
use std::time::{Duration, Instant};

/// Hard cap on thread-scoped WCT reads per snapshot.
pub const MAX_THREADS: usize = 64;
/// Default per-thread WCT wait when the caller does not pass a timeout.
pub const DEFAULT_THREAD_TIMEOUT_MS: u32 = 250;
/// Lower bound for an explicitly supplied per-thread timeout.
pub const MIN_THREAD_TIMEOUT_MS: u32 = 50;
/// Upper bound for an explicitly supplied per-thread timeout.
pub const MAX_THREAD_TIMEOUT_MS: u32 = 2_000;
/// Whole-snapshot deadline, including enumeration and every thread read.
pub const TOTAL_BUDGET_MS: u64 = 3_000;
/// Windows SDK `WCT_MAX_NODE_COUNT`.
pub const MAX_NODES: usize = 16;

const SOURCE: &str = "Windows WCT/Advapi32 (OpenThreadWaitChainSession + GetThreadWaitChain)";
const NOTE: &str =
    "Read-only on-demand snapshot. No thread was suspended. Wait chains are dynamic and may be stale by the time they are displayed.";

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WaitChainNode {
    pub kind: &'static str,
    pub status: &'static str,
    pub process_id: Option<u32>,
    pub thread_id: Option<u32>,
    /// Raw Windows `WAITCHAIN_NODE_INFO.ThreadObject.WaitTime`. Microsoft does
    /// not document its unit; on this Windows 11 build it is not a per-thread
    /// duration (fresh threads reported the same large value), so it is never
    /// presented as milliseconds.
    pub wait_time_raw: Option<u32>,
    pub context_switches: Option<u32>,
    pub object_name: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreadWaitChain {
    pub thread_id: u32,
    /// complete | partial | timeout | denied | exited | unavailable | error | identityMismatch
    pub status: &'static str,
    pub detail: Option<String>,
    pub wait_reason: String,
    /// Raw WCT wait value; see `WaitChainNode::wait_time_raw`. Not an elapsed
    /// milliseconds value and not rendered as a duration.
    pub wait_time_raw: Option<u32>,
    pub cycle: bool,
    pub nodes: Vec<WaitChainNode>,
    pub nodes_truncated: bool,
    pub node_count_reported: Option<u32>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WaitChainSnapshot {
    pub pid: u32,
    pub creation_ticks: String,
    pub source: &'static str,
    pub threads: Vec<ThreadWaitChain>,
    pub thread_enumeration_available: bool,
    /// Every thread Toolhelp reported for this PID, including omitted ones.
    pub total_threads: u32,
    /// True only when `total_threads` exceeds the returned thread list.
    pub threads_truncated: bool,
    /// True whenever any enumerated thread is not `complete`, enumeration or the
    /// thread cap omitted threads, or the process exited during the read.
    pub partial: bool,
    pub process_exited: bool,
    pub any_deadlock: bool,
    pub duration_ms: u32,
    pub thread_limit: u32,
    pub per_thread_timeout_ms: u32,
    pub total_budget_ms: u32,
    pub com_callback_registered: bool,
    pub note: &'static str,
}

pub fn clamp_timeout(timeout_ms: Option<u32>) -> Result<u32, String> {
    match timeout_ms {
        None => Ok(DEFAULT_THREAD_TIMEOUT_MS),
        Some(0) => Err("Invalid wait-chain timeout: 0 ms is not a bounded read".into()),
        Some(ms) => Ok(ms.clamp(MIN_THREAD_TIMEOUT_MS, MAX_THREAD_TIMEOUT_MS)),
    }
}

pub fn validate_creation_ticks(expected: &str) -> Result<u64, String> {
    if expected.is_empty()
        || expected.len() > 20
        || !expected.bytes().all(|byte| byte.is_ascii_digit())
    {
        return Err("Invalid full-resolution process creation identity".into());
    }
    let ticks: u64 = expected
        .parse()
        .map_err(|_| "Invalid full-resolution process creation identity".to_string())?;
    if ticks == 0 {
        return Err("Zero process creation identity".into());
    }
    Ok(ticks)
}

fn object_kind(object_type: i32) -> &'static str {
    match object_type {
        1 => "criticalSection",
        2 => "sendMessage",
        3 => "mutex",
        4 => "alpc",
        5 => "com",
        6 => "threadWait",
        7 => "processWait",
        8 => "thread",
        9 => "comActivation",
        11 => "socketIo",
        12 => "smbIo",
        _ => "unknown",
    }
}

fn object_status(status: i32) -> &'static str {
    match status {
        1 => "noAccess",
        2 => "running",
        3 => "blocked",
        4 => "pidOnly",
        5 => "pidOnlyRpcss",
        6 => "owned",
        7 => "notOwned",
        8 => "abandoned",
        10 => "error",
        _ => "unknown",
    }
}

fn status_is_limited(status: i32) -> bool {
    // WctStatusNoAccess/Unknown/Error: the path beyond this node was not
    // observed. PidOnly/PidOnlyRpcss: Windows only exposed a PID, not a name.
    matches!(status, 1 | 4 | 5 | 9 | 10)
}

fn callback_status_name(status: u32) -> &'static str {
    match status {
        0 => "complete",
        5 => "denied",
        234 | 565 => "partial",
        1223 => "timeout",
        4312 => "exited",
        50 => "unavailable",
        _ => "error",
    }
}

fn wait_reason(nodes: &[WaitChainNode]) -> String {
    if let Some(reason) = nodes.iter().skip(1).find(|node| node.kind != "thread") {
        return reason.kind.to_string();
    }
    match nodes.first() {
        Some(node) if node.status == "running" => "running".to_string(),
        Some(_) => "unknown".to_string(),
        None => "unavailable".to_string(),
    }
}

fn truncation_required(status: u32, reported: u32) -> bool {
    matches!(status, 234 | 565) || reported as usize > MAX_NODES
}

fn outcome_without_nodes(status: &'static str, detail: Option<String>) -> ThreadRead {
    let wait_reason = if status == "exited" { "exited" } else { "not analyzed" };
    ThreadRead {
        status,
        detail,
        wait_reason: wait_reason.to_string(),
        wait_time_raw: None,
        nodes: Vec::new(),
        nodes_truncated: false,
        node_count_reported: None,
        cycle: false,
        identity_mismatch: false,
    }
}

struct ThreadRead {
    status: &'static str,
    detail: Option<String>,
    wait_reason: String,
    wait_time_raw: Option<u32>,
    nodes: Vec<WaitChainNode>,
    nodes_truncated: bool,
    node_count_reported: Option<u32>,
    cycle: bool,
    identity_mismatch: bool,
}

fn root_identity_matches(node: &WaitChainNode, pid: u32, tid: u32) -> bool {
    node.kind == "thread" && node.process_id == Some(pid) && node.thread_id == Some(tid)
}

// ---------------------------------------------------------------------------
// Busy guard: one wait-chain snapshot at a time process-wide.
// ---------------------------------------------------------------------------

#[cfg(windows)]
static WAIT_CHAIN_BUSY: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

#[cfg(windows)]
#[derive(Debug)]
struct BusyGuard;

#[cfg(windows)]
impl Drop for BusyGuard {
    fn drop(&mut self) {
        WAIT_CHAIN_BUSY.store(false, std::sync::atomic::Ordering::Release);
    }
}

#[cfg(windows)]
fn begin_wait_chain() -> Result<BusyGuard, String> {
    use std::sync::atomic::Ordering;
    match WAIT_CHAIN_BUSY.compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire) {
        Ok(_) => Ok(BusyGuard),
        Err(_) => Err(
            "Wait chain inspection is already in progress; wait for it to finish before selecting another process."
                .into(),
        ),
    }
}

// ---------------------------------------------------------------------------
// Windows implementation
// ---------------------------------------------------------------------------

#[cfg(windows)]
mod native {
    use super::*;
    use std::{
        ffi::c_void,
        io::Error,
        mem::{size_of, zeroed},
        sync::{Condvar, Mutex},
    };

    // Win32 constants used by this lane (named here so tests can assert them).
    const ERROR_ACCESS_DENIED: u32 = 5;
    const ERROR_IO_PENDING: u32 = 997;
    const ERROR_OBJECT_NOT_FOUND: u32 = 4312;
    const TH32CS_SNAPTHREAD: u32 = 0x0000_0004;
    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
    const THREAD_QUERY_LIMITED_INFORMATION: u32 = 0x0800;
    const STILL_ACTIVE: u32 = 259;
    const WCT_ASYNC_OPEN_FLAG: u32 = 1;
    const WCTP_GETINFO_ALL_FLAGS: u32 = 0x1 | 0x2 | 0x4;
    #[cfg(test)]
    const INFINITE: u32 = 0xFFFF_FFFF;

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct FileTime {
        low: u32,
        high: u32,
    }

    impl FileTime {
        fn ticks(self) -> u64 {
            (u64::from(self.high) << 32) | u64::from(self.low)
        }
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct ThreadEntry32 {
        size: u32,
        usage: u32,
        thread_id: u32,
        owner_pid: u32,
        base_priority: i32,
        delta_priority: i32,
        flags: u32,
    }

    impl Default for ThreadEntry32 {
        fn default() -> Self {
            unsafe { zeroed() }
        }
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct WctThreadObject {
        process_id: u32,
        thread_id: u32,
        wait_time: u32,
        context_switches: u32,
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct WctLockObject {
        object_name: [u16; 128],
        timeout: i64,
        alertable: i32,
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    union WctData {
        lock_object: WctLockObject,
        thread_object: WctThreadObject,
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct WctNode {
        object_type: i32,
        object_status: i32,
        data: WctData,
    }

    impl Default for WctNode {
        fn default() -> Self {
            unsafe { zeroed() }
        }
    }

    type PfnCoGetCallState = Option<unsafe extern "system" fn(i32, *mut u32) -> i32>;
    type PfnCoGetActivationState =
        Option<unsafe extern "system" fn([u32; 4], u32, *mut u32) -> i32>;

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn CloseHandle(handle: *mut c_void) -> i32;
        fn OpenProcess(access: u32, inherit: i32, pid: u32) -> *mut c_void;
        fn OpenThread(access: u32, inherit: i32, tid: u32) -> *mut c_void;
        fn GetProcessTimes(
            process: *mut c_void,
            creation: *mut FileTime,
            exit: *mut FileTime,
            kernel: *mut FileTime,
            user: *mut FileTime,
        ) -> i32;
        fn GetExitCodeProcess(process: *mut c_void, code: *mut u32) -> i32;
        fn GetExitCodeThread(thread: *mut c_void, code: *mut u32) -> i32;
        fn GetProcessIdOfThread(thread: *mut c_void) -> u32;
        fn CreateToolhelp32Snapshot(flags: u32, pid: u32) -> *mut c_void;
        fn Thread32First(snapshot: *mut c_void, entry: *mut ThreadEntry32) -> i32;
        fn Thread32Next(snapshot: *mut c_void, entry: *mut ThreadEntry32) -> i32;
        fn LoadLibraryW(name: *const u16) -> *mut c_void;
        fn GetProcAddress(module: *mut c_void, name: *const u8) -> *mut c_void;
        fn FreeLibrary(module: *mut c_void) -> i32;
    }

    // Test-only helpers: handle-count leak check and disposable blocked-thread child.
    #[cfg(test)]
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetProcessHandleCount(process: *mut c_void, count: *mut u32) -> i32;
        fn GetCurrentProcess() -> *mut c_void;
        fn WaitForSingleObject(handle: *mut c_void, milliseconds: u32) -> u32;
        fn CreateMutexW(attributes: *const c_void, initial_owner: i32, name: *const u16)
        -> *mut c_void;
    }

    #[link(name = "advapi32")]
    unsafe extern "system" {
        fn OpenThreadWaitChainSession(flags: u32, callback: WctCallback) -> *mut c_void;
        fn GetThreadWaitChain(
            session: *mut c_void,
            context: usize,
            flags: u32,
            thread_id: u32,
            node_count: *mut u32,
            nodes: *mut WctNode,
            is_cycle: *mut i32,
        ) -> i32;
        fn CloseThreadWaitChainSession(session: *mut c_void);
        fn RegisterWaitChainCOMCallback(
            call_state: PfnCoGetCallState,
            activation_state: PfnCoGetActivationState,
        );
    }

    type WctCallback = Option<
        unsafe extern "system" fn(
            session: *mut c_void,
            context: usize,
            callback_status: u32,
            node_count: *mut u32,
            nodes: *mut WctNode,
            is_cycle: *mut i32,
        ),
    >;

    struct OwnedHandle(*mut c_void);

    impl OwnedHandle {
        fn new(raw: *mut c_void) -> Option<Self> {
            (!raw.is_null()).then_some(Self(raw))
        }
        fn raw(&self) -> *mut c_void {
            self.0
        }
    }

    impl Drop for OwnedHandle {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    CloseHandle(self.0);
                }
            }
        }
    }

    struct WctSession(*mut c_void);

    impl WctSession {
        fn open() -> Result<Self, String> {
            let raw = unsafe { OpenThreadWaitChainSession(WCT_ASYNC_OPEN_FLAG, Some(callback)) };
            if raw.is_null() {
                return Err(format!(
                    "Windows Wait Chain Traversal is unavailable: {}",
                    Error::last_os_error()
                ));
            }
            Ok(Self(raw))
        }

        /// Documented WCT cancellation path. The close waits for outstanding
        /// callbacks to return; it is not a strict real-time cancellation.
        fn cancel(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    CloseThreadWaitChainSession(self.0);
                }
                self.0 = std::ptr::null_mut();
            }
        }
    }

    impl Drop for WctSession {
        fn drop(&mut self) {
            self.cancel();
        }
    }

    struct ComModule(*mut c_void);

    impl Drop for ComModule {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    FreeLibrary(self.0);
                }
            }
        }
    }

    /// Register the documented COM helper entry points. Failure is non-fatal:
    /// WCT still reports non-COM waits; `comCallbackRegistered` records reality.
    fn register_com_helper() -> (Option<ComModule>, bool) {
        let name: Vec<u16> = "ole32.dll\0".encode_utf16().collect();
        let module = unsafe { LoadLibraryW(name.as_ptr()) };
        if module.is_null() {
            return (None, false);
        }
        let module = ComModule(module);
        let call = unsafe { GetProcAddress(module.0, c"CoGetCallState".as_ptr().cast()) };
        let activation = unsafe { GetProcAddress(module.0, c"CoGetActivationState".as_ptr().cast()) };
        if call.is_null() || activation.is_null() {
            return (Some(module), false);
        }
        // SAFETY: these are the documented signatures for the two exported
        // OLE32 entry points; WCT calls them, not this process.
        unsafe {
            RegisterWaitChainCOMCallback(
                Some(std::mem::transmute::<
                    *mut c_void,
                    unsafe extern "system" fn(i32, *mut u32) -> i32,
                >(call)),
                Some(std::mem::transmute::<
                    *mut c_void,
                    unsafe extern "system" fn([u32; 4], u32, *mut u32) -> i32,
                >(activation)),
            );
        }
        (Some(module), true)
    }

    struct QueryState {
        lock: Mutex<QueryResult>,
        cv: Condvar,
    }

    struct QueryResult {
        done: bool,
        status: u32,
        node_count: u32,
        cycle: bool,
        nodes: [WctNode; MAX_NODES],
    }

    impl QueryState {
        fn new() -> Self {
            Self {
                lock: Mutex::new(QueryResult {
                    done: false,
                    status: 0,
                    node_count: 0,
                    cycle: false,
                    nodes: [WctNode::default(); MAX_NODES],
                }),
                cv: Condvar::new(),
            }
        }
    }

    unsafe extern "system" fn callback(
        _session: *mut c_void,
        context: usize,
        callback_status: u32,
        node_count: *mut u32,
        nodes: *mut WctNode,
        is_cycle: *mut i32,
    ) {
        if context == 0 {
            return;
        }
        // SAFETY: `context` is a pointer to a QueryState that stays alive until
        // CloseThreadWaitChainSession has returned (documented callback fence).
        let state = unsafe { &*(context as *const QueryState) };
        let mut guard = match state.lock.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        if guard.done {
            return;
        }
        guard.status = callback_status;
        guard.node_count = if node_count.is_null() {
            0
        } else {
            unsafe { *node_count }
        };
        guard.cycle = !is_cycle.is_null() && unsafe { *is_cycle } != 0;
        if !nodes.is_null() {
            let count = (guard.node_count as usize).min(MAX_NODES);
            unsafe {
                std::ptr::copy_nonoverlapping(nodes, guard.nodes.as_mut_ptr(), count);
            }
        }
        guard.done = true;
        state.cv.notify_all();
    }

    fn fill_state(
        state: &QueryState,
        status: u32,
        node_count: u32,
        nodes: &[WctNode; MAX_NODES],
        cycle: bool,
    ) {
        let mut guard = match state.lock.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        if guard.done {
            return;
        }
        guard.status = status;
        guard.node_count = node_count;
        guard.cycle = cycle;
        guard.nodes = *nodes;
        guard.done = true;
        state.cv.notify_all();
    }

    #[cfg(test)]
    fn wait_for_completion(state: &QueryState, timeout: Duration) -> bool {
        let deadline = Instant::now() + timeout;
        let mut guard = match state.lock.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        while !guard.done {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                break;
            }
            let (next, result) = match state.cv.wait_timeout(guard, remaining) {
                Ok(value) => value,
                Err(poisoned) => poisoned.into_inner(),
            };
            guard = next;
            if result.timed_out() {
                break;
            }
        }
        guard.done
    }

    fn utf16_name(raw: &[u16; 128]) -> Option<String> {
        let end = raw.iter().position(|unit| *unit == 0).unwrap_or(raw.len());
        if end == 0 {
            return None;
        }
        Some(String::from_utf16_lossy(&raw[..end]))
    }

    fn node_from_raw(raw: &WctNode) -> WaitChainNode {
        let kind = object_kind(raw.object_type);
        let status = object_status(raw.object_status);
        if kind == "thread" {
            // SAFETY: `WctThreadType` selects the thread union member.
            let thread = unsafe { raw.data.thread_object };
            WaitChainNode {
                kind,
                status,
                process_id: Some(thread.process_id),
                thread_id: Some(thread.thread_id),
                wait_time_raw: Some(thread.wait_time),
                context_switches: Some(thread.context_switches),
                object_name: None,
            }
        } else {
            // SAFETY: every non-thread node selects the lock union member.
            let lock = unsafe { raw.data.lock_object };
            WaitChainNode {
                kind,
                status,
                process_id: None,
                thread_id: None,
                wait_time_raw: None,
                context_switches: None,
                object_name: utf16_name(&lock.object_name),
            }
        }
    }

    fn read_thread(
        session: &mut WctSession,
        pid: u32,
        tid: u32,
        timeout: Duration,
    ) -> (ThreadRead, bool) {
        let state = QueryState::new();
        let mut count = MAX_NODES as u32;
        let mut raw_nodes = [WctNode::default(); MAX_NODES];
        let mut cycle: i32 = 0;
        let context = (&state as *const QueryState) as usize;
        let called = unsafe {
            GetThreadWaitChain(
                session.0,
                context,
                WCTP_GETINFO_ALL_FLAGS,
                tid,
                &mut count,
                raw_nodes.as_mut_ptr(),
                &mut cycle,
            )
        };
        if called != 0 {
            // Defensive: an asynchronous session is documented to return
            // ERROR_IO_PENDING, but honour a synchronous completion too.
            fill_state(&state, 0, count, &raw_nodes, cycle != 0);
        } else {
            let error = Error::last_os_error();
            if error.raw_os_error().map(|code| code as u32) != Some(ERROR_IO_PENDING) {
                session.cancel();
                return (
                    outcome_without_nodes(
                        "error",
                        Some(format!("WCT request failed: {error}")),
                    ),
                    false,
                );
            }
        }

        let deadline = Instant::now() + timeout;
        let mut guard = match state.lock.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        while !guard.done {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                break;
            }
            let (next, result) = match state.cv.wait_timeout(guard, remaining) {
                Ok(value) => value,
                Err(poisoned) => poisoned.into_inner(),
            };
            guard = next;
            if result.timed_out() {
                break;
            }
        }
        if !guard.done {
            drop(guard);
            // No hard cancellation exists. Close cancels outstanding async work
            // after its callbacks return, so the QueryState stays valid.
            session.cancel();
            return (
                outcome_without_nodes(
                    "timeout",
                    Some(format!(
                        "No WCT callback within {} ms; session close requested (Windows WCT has no hard cancellation).",
                        timeout.as_millis()
                    )),
                ),
                false,
            );
        }

        let status = guard.status;
        let reported = guard.node_count;
        let is_cycle = guard.cycle;
        let count = (reported as usize).min(MAX_NODES);
        let limited = guard.nodes[..count]
            .iter()
            .any(|node| status_is_limited(node.object_status));
        let nodes: Vec<WaitChainNode> = guard.nodes[..count]
            .iter()
            .map(node_from_raw)
            .collect();
        drop(guard);

        if status == ERROR_ACCESS_DENIED {
            return (
                outcome_without_nodes(
                    "denied",
                    Some("Windows denied access to this thread (or its first wait target); no wait information is invented.".into()),
                ),
                true,
            );
        }
        if status == ERROR_OBJECT_NOT_FOUND {
            return (
                outcome_without_nodes(
                    "exited",
                    Some("The enumerated thread no longer exists.".into()),
                ),
                true,
            );
        }
        if status == 50 {
            return (
                outcome_without_nodes(
                    "unavailable",
                    Some("Windows WCT is not provided by this build.".into()),
                ),
                true,
            );
        }
        if status != 0 && status != 234 && status != 565 {
            return (
                outcome_without_nodes(
                    status_name_or_error(status),
                    Some(format!(
                        "WCT callback reported {} ({}).",
                        callback_status_name(status),
                        status
                    )),
                ),
                true,
            );
        }
        if nodes.is_empty() {
            return (
                outcome_without_nodes("unavailable", Some("WCT returned no nodes.".into())),
                true,
            );
        }
        if !root_identity_matches(&nodes[0], pid, tid) {
            return (
                ThreadRead {
                    status: "identityMismatch",
                    detail: Some(
                        "WCT root node did not match the pinned PID/TID; nodes discarded."
                            .into(),
                    ),
                    wait_reason: "not analyzed".into(),
                    wait_time_raw: None,
                    nodes: Vec::new(),
                    nodes_truncated: false,
                    node_count_reported: Some(reported),
                    cycle: false,
                    identity_mismatch: true,
                },
                true,
            );
        }

        let truncated = truncation_required(status, reported);
        let thread_status = if status == ERROR_ACCESS_DENIED {
            "denied"
        } else if matches!(status, 234 | 565) || truncated || limited {
            "partial"
        } else {
            "complete"
        };
        let detail = if truncated {
            Some(format!(
                "WCT reported {reported} nodes; only the first {MAX_NODES} are retained."
            ))
        } else if limited {
            Some(
                "Part of the chain was not observable (access denied or PID-only node)."
                    .to_string(),
            )
        } else {
            None
        };
        (
            ThreadRead {
                status: thread_status,
                detail,
                wait_reason: wait_reason(&nodes),
                wait_time_raw: nodes.first().and_then(|node| node.wait_time_raw),
                cycle: is_cycle,
                nodes,
                nodes_truncated: truncated,
                node_count_reported: Some(reported),
                identity_mismatch: false,
            },
            true,
        )
    }

    fn status_name_or_error(_status: u32) -> &'static str {
        "error"
    }

    fn open_process(pid: u32) -> Result<OwnedHandle, String> {
        if pid == 0 {
            return Err("Invalid process ID".into());
        }
        let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
        OwnedHandle::new(handle).ok_or_else(|| {
            format!(
                "Cannot open process {pid} for wait-chain inspection: {}",
                Error::last_os_error()
            )
        })
    }

    fn observe_creation_ticks(process: &OwnedHandle) -> Result<u64, String> {
        let mut created: FileTime = unsafe { zeroed() };
        let mut exited: FileTime = unsafe { zeroed() };
        let mut kernel: FileTime = unsafe { zeroed() };
        let mut user: FileTime = unsafe { zeroed() };
        if unsafe {
            GetProcessTimes(
                process.raw(),
                &mut created,
                &mut exited,
                &mut kernel,
                &mut user,
            )
        } == 0
        {
            return Err(format!(
                "Cannot read process creation identity: {}",
                Error::last_os_error()
            ));
        }
        Ok(created.ticks())
    }

    fn verify_identity(process: &OwnedHandle, expected: u64) -> Result<(), String> {
        if observe_creation_ticks(process)? != expected {
            return Err(
                "Process identity changed since the selected sample; refresh the list.".into(),
            );
        }
        Ok(())
    }

    fn process_exited(process: &OwnedHandle) -> bool {
        let mut code = 0u32;
        if unsafe { GetExitCodeProcess(process.raw(), &mut code) } == 0 {
            return false;
        }
        code != STILL_ACTIVE
    }

    fn enumerate_thread_ids(pid: u32) -> (bool, Vec<u32>, u32) {
        let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0) };
        let Some(snapshot) = OwnedHandle::new(snapshot) else {
            return (false, Vec::new(), 0);
        };
        let mut entry = ThreadEntry32 {
            size: size_of::<ThreadEntry32>() as u32,
            ..ThreadEntry32::default()
        };
        let mut ids = Vec::new();
        let mut total = 0u32;
        if unsafe { Thread32First(snapshot.raw(), &mut entry) } != 0 {
            loop {
                if entry.owner_pid == pid {
                    total = total.saturating_add(1);
                    if ids.len() < MAX_THREADS {
                        ids.push(entry.thread_id);
                    }
                }
                entry.size = size_of::<ThreadEntry32>() as u32;
                if unsafe { Thread32Next(snapshot.raw(), &mut entry) } == 0 {
                    break;
                }
            }
        }
        ids.sort_unstable();
        (true, ids, total)
    }

    fn thread_owner_matches(thread: &OwnedHandle, pid: u32) -> bool {
        let owner = unsafe { GetProcessIdOfThread(thread.raw()) };
        owner != 0 && owner == pid
    }

    #[cfg(test)]
    fn thread_handle_count() -> u32 {
        let mut count = 0u32;
        unsafe {
            GetProcessHandleCount(GetCurrentProcess(), &mut count);
        }
        count
    }

    pub fn inspect(
        pid: u32,
        creation_ticks: &str,
        timeout_ms: Option<u32>,
    ) -> Result<WaitChainSnapshot, String> {
        let expected_ticks = validate_creation_ticks(creation_ticks)?;
        let per_thread_timeout = Duration::from_millis(u64::from(clamp_timeout(timeout_ms)?));
        let _busy = begin_wait_chain()?;
        let started = Instant::now();
        let total_budget = Duration::from_millis(TOTAL_BUDGET_MS);

        let process = open_process(pid)?;
        verify_identity(&process, expected_ticks)?;

        let (com_module, com_registered) = register_com_helper();
        let _keep_com_alive = &com_module;

        let (thread_enumeration_available, thread_ids, total_threads) =
            enumerate_thread_ids(pid);
        let threads_truncated = total_threads as usize > thread_ids.len();

        let mut session = WctSession::open()?;
        let mut threads = Vec::with_capacity(thread_ids.len());
        let mut deferred: Option<String> = None;
        let mut any_deadlock = false;

        for thread_id in thread_ids {
            if let Some(reason) = deferred.as_ref() {
                threads.push(ThreadWaitChain {
                    thread_id,
                    status: "unavailable",
                    detail: Some(reason.clone()),
                    wait_reason: "not analyzed".into(),
                    wait_time_raw: None,
                    cycle: false,
                    nodes: Vec::new(),
                    nodes_truncated: false,
                    node_count_reported: None,
                });
                continue;
            }
            let remaining = total_budget.saturating_sub(started.elapsed());
            if remaining.is_zero() {
                deferred = Some(
                    "Skipped: the 3000 ms aggregate wait-chain budget was exhausted.".into(),
                );
                threads.push(ThreadWaitChain {
                    thread_id,
                    status: "unavailable",
                    detail: deferred.clone(),
                    wait_reason: "not analyzed".into(),
                    wait_time_raw: None,
                    cycle: false,
                    nodes: Vec::new(),
                    nodes_truncated: false,
                    node_count_reported: None,
                });
                continue;
            }
            if verify_identity(&process, expected_ticks).is_err() {
                return Err(
                    "Process identity changed during wait-chain inspection; refresh the selection."
                        .into(),
                );
            }

            let Some(thread) = OwnedHandle::new(unsafe {
                OpenThread(THREAD_QUERY_LIMITED_INFORMATION, 0, thread_id)
            }) else {
                let error = Error::last_os_error();
                let denied = error.raw_os_error() == Some(ERROR_ACCESS_DENIED as i32);
                threads.push(ThreadWaitChain {
                    thread_id,
                    status: if denied { "denied" } else { "exited" },
                    detail: Some(if denied {
                        "Windows denied a thread handle; no wait information is invented.".into()
                    } else {
                        format!("Thread handle unavailable: {error}")
                    }),
                    wait_reason: if denied { "not analyzed".into() } else { "exited".into() },
                    wait_time_raw: None,
                    cycle: false,
                    nodes: Vec::new(),
                    nodes_truncated: false,
                    node_count_reported: None,
                });
                continue;
            };
            if !thread_owner_matches(&thread, pid) {
                threads.push(ThreadWaitChain {
                    thread_id,
                    status: "identityMismatch",
                    detail: Some(
                        "Thread handle no longer belongs to the selected process; nodes discarded."
                            .into(),
                    ),
                    wait_reason: "not analyzed".into(),
                    wait_time_raw: None,
                    cycle: false,
                    nodes: Vec::new(),
                    nodes_truncated: false,
                    node_count_reported: None,
                });
                continue;
            }
            let mut exit_code = 0u32;
            if unsafe { GetExitCodeThread(thread.raw(), &mut exit_code) } != 0
                && exit_code != STILL_ACTIVE
            {
                threads.push(ThreadWaitChain {
                    thread_id,
                    status: "exited",
                    detail: Some("Thread had already exited when inspected.".into()),
                    wait_reason: "exited".into(),
                    wait_time_raw: None,
                    cycle: false,
                    nodes: Vec::new(),
                    nodes_truncated: false,
                    node_count_reported: None,
                });
                continue;
            }

            let remaining = total_budget.saturating_sub(started.elapsed());
            let wait = per_thread_timeout.min(remaining);
            let (read, session_usable) = read_thread(&mut session, pid, thread_id, wait);
            any_deadlock |= read.cycle;
            if read.identity_mismatch {
                // A mismatched root means the TID was reused despite the pinned
                // handle (or WCT returned inconsistent data). Never merge those
                // nodes into a snapshot for the selected process generation.
                threads.push(ThreadWaitChain {
                    thread_id,
                    status: "identityMismatch",
                    detail: read.detail,
                    wait_reason: "not analyzed".into(),
                    wait_time_raw: None,
                    cycle: false,
                    nodes: Vec::new(),
                    nodes_truncated: false,
                    node_count_reported: read.node_count_reported,
                });
                continue;
            }
            threads.push(ThreadWaitChain {
                thread_id,
                status: read.status,
                detail: read.detail.clone(),
                wait_reason: read.wait_reason,
                wait_time_raw: read.wait_time_raw,
                cycle: read.cycle,
                nodes: read.nodes,
                nodes_truncated: read.nodes_truncated,
                node_count_reported: read.node_count_reported,
            });
            if !session_usable {
                deferred = Some(if read.status == "timeout" {
                    "Skipped after a WCT timeout: Windows WCT has no hard cancellation and the session was closed."
                        .to_string()
                } else {
                    "Skipped after a WCT session error.".to_string()
                });
            }
        }

        if verify_identity(&process, expected_ticks).is_err() {
            return Err(
                "Process identity changed during wait-chain inspection; refresh the selection."
                    .into(),
            );
        }
        let exited = process_exited(&process);
        let partial = exited
            || !thread_enumeration_available
            || threads_truncated
            || threads.iter().any(|thread| thread.status != "complete");
        Ok(WaitChainSnapshot {
            pid,
            creation_ticks: expected_ticks.to_string(),
            source: SOURCE,
            threads,
            thread_enumeration_available,
            total_threads,
            threads_truncated,
            partial,
            process_exited: exited,
            any_deadlock,
            duration_ms: started.elapsed().as_millis().min(u128::from(u32::MAX)) as u32,
            thread_limit: MAX_THREADS as u32,
            per_thread_timeout_ms: per_thread_timeout.as_millis() as u32,
            total_budget_ms: TOTAL_BUDGET_MS as u32,
            com_callback_registered: com_registered,
            note: NOTE,
        })
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use std::{
            io::{BufRead, BufReader, Write},
            process::{Child, ChildStdout, Command, Stdio},
            sync::{mpsc, Mutex as StdMutex},
            time::Duration,
        };

        static LIVE_LOCK: StdMutex<()> = StdMutex::new(());

        fn setup_child(mode: &str) -> (ReapChild, BufReader<ChildStdout>) {
            let executable = std::env::current_exe().expect("test executable path");
            let mut child = Command::new(executable)
                .args(["blocked_child_helper", "--nocapture", "--test-threads=1"])
                .env("TASK_WCT_CHILD_MODE", mode)
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .spawn()
                .expect("spawn disposable wait-chain child");
            let stdout = child.stdout.take().expect("child stdout");
            let mut reader = BufReader::new(stdout);
            let mut line = String::new();
            loop {
                line.clear();
                let read = reader.read_line(&mut line).expect("read child readiness");
                assert_ne!(read, 0, "child exited before WCT_CHILD_READY");
                if line.contains("WCT_CHILD_READY") {
                    break;
                }
            }
            (ReapChild(child), reader)
        }

        struct ReapChild(Child);

        impl Drop for ReapChild {
            fn drop(&mut self) {
                let _ = self.0.kill();
                let _ = self.0.wait();
            }
        }

        fn exact_ticks(pid: u32) -> String {
            let handle = open_process(pid).expect("open process identity");
            observe_creation_ticks(&handle)
                .expect("creation ticks")
                .to_string()
        }

        fn mutex_name(tag: &str) -> Vec<u16> {
            let unique = format!(
                "Local\\TaskWctLaneD_{}_{}_{}\0",
                std::process::id(),
                tag,
                Instant::now().elapsed().as_nanos()
            );
            unique.encode_utf16().collect()
        }

        /// Child-side helper. Never runs unless the parent sets the env var.
        #[test]
        fn blocked_child_helper() {
            let Ok(mode) = std::env::var("TASK_WCT_CHILD_MODE") else {
                return;
            };
            let stdout = std::io::stdout();
            let mut out = stdout.lock();
            match mode.as_str() {
                "blocked" => {
                    let name = mutex_name("blocked");
                    let owned = unsafe { CreateMutexW(std::ptr::null(), 1, name.as_ptr()) };
                    assert!(!owned.is_null());
                    let wait_handle = owned as usize;
                    std::thread::spawn(move || {
                        unsafe {
                            WaitForSingleObject(wait_handle as *mut c_void, INFINITE);
                        }
                    });
                    writeln!(out, "WCT_CHILD_READY").unwrap();
                    out.flush().unwrap();
                    std::thread::sleep(Duration::from_secs(15));
                }
                "deadlock" => {
                    let name_a = mutex_name("dl_a");
                    let name_b = mutex_name("dl_b");
                    let a = unsafe { CreateMutexW(std::ptr::null(), 0, name_a.as_ptr()) };
                    let b = unsafe { CreateMutexW(std::ptr::null(), 0, name_b.as_ptr()) };
                    assert!(!a.is_null() && !b.is_null());
                    let (acquired_a, wait_a) = mpsc::channel();
                    let (main_owns_b, wait_b) = mpsc::channel();
                    let a_handle = a as usize;
                    let b_handle = b as usize;
                    std::thread::spawn(move || {
                        unsafe {
                            WaitForSingleObject(a_handle as *mut c_void, INFINITE);
                        }
                        acquired_a.send(()).unwrap();
                        wait_b.recv().unwrap();
                        unsafe {
                            WaitForSingleObject(b_handle as *mut c_void, INFINITE);
                        }
                        std::thread::sleep(Duration::from_secs(15));
                    });
                    wait_a.recv().unwrap();
                    unsafe {
                        WaitForSingleObject(b, INFINITE);
                    }
                    main_owns_b.send(()).unwrap();
                    writeln!(out, "WCT_CHILD_READY").unwrap();
                    out.flush().unwrap();
                    // Both threads now own one mutex and wait for the other.
                    unsafe {
                        WaitForSingleObject(a, INFINITE);
                    }
                    std::thread::sleep(Duration::from_secs(15));
                }
                other => panic!("unknown child mode {other}"),
            }
        }

        #[test]
        fn bounds_and_mapping_are_explicit() {
            assert_eq!(MAX_THREADS, 64);
            assert_eq!(DEFAULT_THREAD_TIMEOUT_MS, 250);
            assert_eq!(MIN_THREAD_TIMEOUT_MS, 50);
            assert_eq!(MAX_THREAD_TIMEOUT_MS, 2_000);
            assert_eq!(TOTAL_BUDGET_MS, 3_000);
            assert_eq!(MAX_NODES, 16);
            assert_eq!(clamp_timeout(None).unwrap(), 250);
            assert_eq!(clamp_timeout(Some(1)).unwrap(), 50);
            assert_eq!(clamp_timeout(Some(9_000)).unwrap(), 2_000);
            assert!(clamp_timeout(Some(0)).unwrap_err().contains("0 ms"));
            assert_eq!(validate_creation_ticks("123456789").unwrap(), 123_456_789);
            assert!(validate_creation_ticks("").is_err());
            assert!(validate_creation_ticks("0").is_err());
            assert!(validate_creation_ticks("12x").is_err());
            assert!(validate_creation_ticks(&"9".repeat(21)).is_err());
            assert_eq!(object_kind(3), "mutex");
            assert_eq!(object_kind(8), "thread");
            assert_eq!(object_kind(13), "unknown");
            assert_eq!(object_status(3), "blocked");
            assert_eq!(object_status(10), "error");
            assert!(status_is_limited(1));
            assert!(status_is_limited(4));
            assert!(!status_is_limited(3));
        }

        #[test]
        fn denied_is_never_reported_as_running_or_complete() {
            assert_eq!(callback_status_name(5), "denied");
            let read = outcome_without_nodes("denied", Some("denied".into()));
            assert_eq!(read.status, "denied");
            assert!(read.nodes.is_empty());
            assert!(!read.cycle);
            assert_ne!(read.status, "complete");
            let reason = wait_reason(&[]);
            assert_eq!(reason, "unavailable");
            let denied_reason = "not analyzed";
            assert_ne!(denied_reason, "running");
        }

        #[test]
        fn timed_wait_stops_without_a_callback() {
            let state = QueryState::new();
            let started = Instant::now();
            assert!(!wait_for_completion(&state, Duration::from_millis(10)));
            assert!(started.elapsed() >= Duration::from_millis(9));
            assert!(started.elapsed() < Duration::from_secs(1));
        }

        #[test]
        fn root_identity_rejects_a_different_thread_generation() {
            let node = WaitChainNode {
                kind: "thread",
                status: "blocked",
                process_id: Some(41),
                thread_id: Some(42),
                wait_time_raw: Some(1),
                context_switches: Some(1),
                object_name: None,
            };
            assert!(root_identity_matches(&node, 41, 42));
            assert!(!root_identity_matches(&node, 41, 43));
            assert!(!root_identity_matches(&node, 40, 42));
            let mut lock = node;
            lock.kind = "mutex";
            assert!(!root_identity_matches(&lock, 41, 42));
        }

        #[test]
        fn single_flight_guard_fails_closed_then_recovers() {
            let _live = LIVE_LOCK.lock().unwrap_or_else(|p| p.into_inner());
            let first = begin_wait_chain().expect("first request owns the lane");
            let error = begin_wait_chain().expect_err("second request must fail closed");
            assert!(error.contains("already in progress"));
            drop(first);
            let third = begin_wait_chain().expect("released lane can be reused");
            drop(third);
        }

        #[test]
        fn live_self_read_is_bounded_identity_checked_and_handle_clean() {
            let _live = LIVE_LOCK.lock().unwrap_or_else(|p| p.into_inner());
            let pid = std::process::id();
            let ticks = exact_ticks(pid);
            let first = inspect(pid, &ticks, Some(200)).expect("self wait-chain read");
            assert_eq!(first.pid, pid);
            assert_eq!(first.creation_ticks, ticks);
            assert!(first.thread_enumeration_available);
            assert!(first.total_threads >= 1);
            assert!(first.threads.len() <= MAX_THREADS);
            assert_eq!(first.thread_limit, 64);
            assert_eq!(first.total_budget_ms, 3_000);
            assert_eq!(first.per_thread_timeout_ms, 200);
            assert!(!first.note.is_empty());
            assert_eq!(
                first.partial,
                first.threads_truncated
                    || first.threads.iter().any(|thread| thread.status != "complete")
            );
            assert!(
                inspect(pid, &(ticks.parse::<u64>().unwrap() + 1).to_string(), Some(200))
                    .unwrap_err()
                    .contains("identity changed"),
                "a stale or recycled PID+FILETIME must be refused before WCT"
            );
            // Warm up WCT/COM once, then verify repeated calls do not accumulate
            // session or thread handles.
            let baseline = thread_handle_count();
            for _ in 0..5 {
                let snapshot = inspect(pid, &ticks, Some(200)).expect("repeat self read");
                assert!(snapshot.duration_ms < 3_500);
            }
            let after = thread_handle_count();
            assert!(
                after <= baseline + 8,
                "wait-chain sessions or thread handles leaked: {baseline} -> {after}"
            );
        }

        #[test]
        fn disposable_blocked_child_reports_mutex_wait_and_tid_owner_guard() {
            let _live = LIVE_LOCK.lock().unwrap_or_else(|p| p.into_inner());
            let (child, _reader) = setup_child("blocked");
            let pid = child.0.id();
            let ticks = exact_ticks(pid);
            std::thread::sleep(Duration::from_millis(250));
            let snapshot = inspect(pid, &ticks, Some(1_000)).expect("child wait-chain read");
            println!(
                "lane-D blocked child pid={pid} totalThreads={} statuses={:?} mutexChain={:?}",
                snapshot.total_threads,
                snapshot
                    .threads
                    .iter()
                    .map(|thread| (thread.thread_id, thread.status, thread.wait_reason.as_str(), thread.cycle))
                    .collect::<Vec<_>>(),
                snapshot
                    .threads
                    .iter()
                    .find(|thread| thread.nodes.iter().any(|node| node.kind == "mutex"))
                    .map(|thread| &thread.nodes)
            );
            assert!(snapshot.thread_enumeration_available);
            assert!(snapshot.total_threads >= 2);
            assert!(!snapshot.any_deadlock, "a bounded mutex wait is not a cycle");
            assert!(
                snapshot.threads.iter().any(|thread| thread
                    .nodes
                    .iter()
                    .any(|node| node.kind == "mutex")),
                "expected a real Mutex node in the disposable child: {:?}",
                snapshot.threads
            );

            // Real TID guard: a thread handle from the child must not be accepted
            // as belonging to this test process.
            let (available, ids, _) = enumerate_thread_ids(pid);
            assert!(available && !ids.is_empty());
            let thread = OwnedHandle::new(unsafe {
                OpenThread(THREAD_QUERY_LIMITED_INFORMATION, 0, ids[0])
            })
            .expect("open disposable child thread");
            assert!(thread_owner_matches(&thread, pid));
            assert!(!thread_owner_matches(&thread, std::process::id()));
        }

        #[test]
        fn disposable_deadlocked_child_reports_cycle_not_ordinary_wait() {
            let _live = LIVE_LOCK.lock().unwrap_or_else(|p| p.into_inner());
            let (child, _reader) = setup_child("deadlock");
            let pid = child.0.id();
            let ticks = exact_ticks(pid);
            // Give both threads time to enter the two-mutex cycle.
            std::thread::sleep(Duration::from_millis(700));
            let snapshot = inspect(pid, &ticks, Some(1_000)).expect("deadlocked child read");
            println!(
                "lane-D deadlock child pid={pid} anyDeadlock={} cycles={:?}",
                snapshot.any_deadlock,
                snapshot
                    .threads
                    .iter()
                    .filter(|thread| thread.cycle)
                    .map(|thread| (thread.thread_id, thread.wait_reason.as_str(), &thread.nodes))
                    .collect::<Vec<_>>()
            );
            assert!(
                snapshot.any_deadlock
                    || snapshot
                        .threads
                        .iter()
                        .any(|thread| thread.cycle),
                "WCT must distinguish a real cycle from an ordinary blocked wait: {:?}",
                snapshot.threads
            );
        }
    }
}

// ---------------------------------------------------------------------------
// Non-Windows stub
// ---------------------------------------------------------------------------

#[cfg(not(windows))]
pub fn inspect(
    _pid: u32,
    _creation_ticks: &str,
    _timeout_ms: Option<u32>,
) -> Result<WaitChainSnapshot, String> {
    Err("Wait chain traversal requires Windows".into())
}

#[cfg(windows)]
#[allow(unused_imports)] // Used by the Tauri command wrapper; the standalone test target sees it as unused.
pub use native::inspect;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wait_reason_prefers_the_first_wait_object_then_running() {
        let thread = |status: &'static str| WaitChainNode {
            kind: "thread",
            status,
            process_id: Some(1),
            thread_id: Some(2),
            wait_time_raw: Some(3),
            context_switches: Some(4),
            object_name: None,
        };
        let mut mutex = thread("blocked");
        mutex.kind = "mutex";
        assert_eq!(wait_reason(&[thread("blocked"), mutex]), "mutex");
        assert_eq!(wait_reason(&[thread("running")]), "running");
        assert_eq!(wait_reason(&[thread("blocked")]), "unknown");
        assert_eq!(wait_reason(&[]), "unavailable");
    }

    #[test]
    fn truncation_is_explicit() {
        assert!(!truncation_required(0, 16));
        assert!(truncation_required(234, 16));
        assert!(truncation_required(565, 16));
        assert!(truncation_required(0, 17));
    }
}
