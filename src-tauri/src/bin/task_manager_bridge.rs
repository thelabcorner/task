#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
//! TaskManagerBridge: the short-lived IFEO entry point for Task.
//!
//! Invocation modes
//! - `--task-ifeo-bridge <original-taskmgr-path>`: launched by IFEO. Spawns the
//!   adjacent `Task.exe` and treats it as ready only after a positive frontend
//!   acknowledgement plus a live visible/responsive Task window check.
//! - `--open-oem`: independent OEM escape. Does not touch the Task frontend.
//!   Succeeds only when the OEM debug-bypass process was launched and detached.
//! - `--remove-owned-ifeo`: installer cleanup. Exits 0 for absent or foreign
//!   values without mutation; exits nonzero only when owned cleanup fails.
//! - `--set-ifeo-enabled=0|1`: elevated helper for the opt-in UI toggle.
//!
//! Readiness replaces the old H0 "process is still alive" success test. See
//! `task_manager_bridge_ready.rs` for the accepted H1 policy and its falsifier
//! test. No event is never ready. The bridge is bounded to 10 seconds, then it
//! terminates the contained unready child process tree and performs a
//! non-recursive OEM fallback.

use std::env;
use std::path::PathBuf;

// Keep this as a module outside src/bin: Tauri's NSIS bundler discovers every
// .rs in src/bin as a potential executable even with Cargo autobins=false.
// A helper accidentally placed there causes a nonexistent .exe bundle failure.
#[path = "../task_manager_bridge_ready.rs"]
mod ready;
#[path = "../task_window_ready_marker.rs"]
mod ready_marker;

#[cfg(windows)]
#[path = "../task_manager_replacement.rs"]
mod replacement;

#[cfg(windows)]
#[path = "../taskmgr_oem_research.rs"]
mod oem;

fn install_dir() -> PathBuf {
    env::current_exe()
        .ok()
        .and_then(|path| path.parent().map(|dir| dir.to_path_buf()))
        .unwrap_or_else(|| PathBuf::from("."))
}

fn read_oem_depth() -> u32 {
    let raw = env::var(ready::OEM_DEPTH_ENV_VAR).ok();
    ready::parse_oem_depth(raw.as_deref())
}

fn main() {
    let args: Vec<String> = env::args().collect();

    if args.len() >= 2 {
        match args[1].as_str() {
            "--remove-owned-ifeo" => run_remove_owned_ifeo(),
            "--open-oem" => run_open_oem(),
            value if value.starts_with("--set-ifeo-enabled=") => {
                let enable = value.split('=').nth(1).unwrap_or("0");
                run_set_ifeo_enabled(enable)
            }
            _ => {}
        }
    }

    if args.len() < 3 || args[1] != "--task-ifeo-bridge" {
        eprintln!("TaskManagerBridge: invalid invocation. This binary is only for IFEO.");
        std::process::exit(1);
    }

    run_task_ifeo_bridge(&args[2]);
}

fn run_remove_owned_ifeo() -> ! {
    let install = install_dir();

    #[cfg(windows)]
    {
        use replacement::ReplacementStatus;

        match replacement::get_replacement_status(&install) {
            // Absent: nothing to remove, no mutation.
            ReplacementStatus::Disabled => std::process::exit(0),
            // Foreign: leave it alone and report success to the installer hook.
            ReplacementStatus::Foreign { current } => {
                eprintln!(
                    "TaskManagerBridge cleanup: leaving foreign IFEO value untouched ({})",
                    current
                );
                std::process::exit(0);
            }
            // Owned: remove exactly our registration. This is the only path
            // that mutates, and a failure here is a real cleanup error.
            ReplacementStatus::Enabled { .. } => {
                match replacement::set_replacement_enabled(&install, false) {
                    Ok(()) => std::process::exit(0),
                    Err(error) => {
                        eprintln!("TaskManagerBridge cleanup: {}", error);
                        std::process::exit(1);
                    }
                }
            }
            // Cannot prove ownership: fail closed without mutating.
            ReplacementStatus::Error(error) => {
                eprintln!(
                    "TaskManagerBridge cleanup: cannot verify IFEO ownership; refusing mutation: {}",
                    error
                );
                std::process::exit(1);
            }
        }
    }

    #[cfg(not(windows))]
    {
        let _ = install;
        std::process::exit(0);
    }
}

fn run_set_ifeo_enabled(value: &str) -> ! {
    let enable = value == "1" || value.eq_ignore_ascii_case("true");
    let install = install_dir();

    #[cfg(windows)]
    {
        match replacement::set_replacement_enabled(&install, enable) {
            Ok(()) => std::process::exit(0),
            Err(error) => {
                eprintln!("TaskManagerBridge set-ifeo: {}", error);
                std::process::exit(1);
            }
        }
    }

    #[cfg(not(windows))]
    {
        let _ = (install, enable);
        std::process::exit(0);
    }
}

/// Independent OEM escape used by the native UI lane. This deliberately does
/// not depend on the Task frontend or the readiness protocol.
fn run_open_oem() -> ! {
    let depth = read_oem_depth();
    if !ready::oem_depth_allows_launch(depth) {
        eprintln!(
            "TaskManagerBridge --open-oem: refusing recursive OEM launch (depth {})",
            depth
        );
        std::process::exit(1);
    }

    #[cfg(windows)]
    {
        // SAFETY: the bridge is single-threaded here and owns its environment.
        // This marks descendants so a re-intercepted OEM CreateProcess cannot
        // recurse without bound.
        unsafe {
            env::set_var(
                ready::OEM_DEPTH_ENV_VAR,
                ready::next_oem_depth(depth).to_string(),
            );
        }

        // `launch_original_task_manager` returns Ok only after the debugger has
        // actually detached. A bare CreateProcess success is not reported as
        // success here.
        match oem::launch_original_task_manager() {
            Ok(pid) => {
                eprintln!(
                    "TaskManagerBridge --open-oem: launched OEM task manager (pid {})",
                    pid
                );
                std::process::exit(0);
            }
            Err(error) => {
                eprintln!("TaskManagerBridge --open-oem: {}", error);
                std::process::exit(1);
            }
        }
    }

    #[cfg(not(windows))]
    {
        eprintln!("TaskManagerBridge --open-oem: unsupported on this platform");
        std::process::exit(1);
    }
}

fn run_task_ifeo_bridge(original: &str) -> ! {
    // IFEO forwards the original image path after our fixed arguments. It is
    // never used as an execution target, but it must still look like the
    // Windows Task Manager before we act on this invocation.
    if !ready::is_plausible_ifeo_original(original) {
        eprintln!(
            "TaskManagerBridge: unexpected IFEO original path {:?}",
            original
        );
        std::process::exit(1);
    }

    let depth = read_oem_depth();

    // A re-entered IFEO bridge means an OEM CreateProcess was intercepted.
    // Refuse immediately instead of spawning another Task.exe and only
    // refusing the next OEM fallback.
    if !ready::oem_depth_allows_launch(depth) {
        eprintln!(
            "TaskManagerBridge: refusing re-entrant IFEO bridge after OEM interception (depth {})",
            depth
        );
        std::process::exit(1);
    }

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        use std::process::Command;
        use std::time::Instant;
        use windows_sys::Win32::System::Threading::CREATE_SUSPENDED;

        let bridge_exe = match env::current_exe() {
            Ok(path) => path,
            Err(error) => {
                eprintln!(
                    "TaskManagerBridge: cannot locate bridge executable: {}; OEM fallback",
                    error
                );
                oem_fallback(depth);
            }
        };

        let Some(dir) = bridge_exe.parent() else {
            eprintln!("TaskManagerBridge: bridge executable has no parent; OEM fallback");
            oem_fallback(depth);
        };

        let task_exe = dir.join("Task.exe");
        if !task_exe.is_file() {
            eprintln!("TaskManagerBridge: Task.exe not found; attempting non-recursive OEM fallback");
            oem_fallback(depth);
        }
        let task_exe_full = std::fs::canonicalize(&task_exe).unwrap_or_else(|_| task_exe.clone());

        // A check-then-spawn alone races: two simultaneous IFEO launches can
        // both observe no responsive window and spawn two Task samplers.
        // Serialize ONLY this same-install launch decision across processes.
        // The mutex is bounded; a hung/squatted mutex falls back to OEM.
        let mut launch_mutex = match platform::acquire_task_launch_mutex(&task_exe_full) {
            Ok(lock) => lock,
            Err(error) => {
                eprintln!("TaskManagerBridge: cannot coordinate Task launch: {error}; OEM fallback");
                oem_fallback(depth);
            }
        };

        // A responsive HWND or an old one-shot marker alone is NOT enough.
        // Require a fresh renderer heartbeat. If a standalone Task instance is
        // still starting, focus it and wait a bounded interval for usable UI;
        // never spawn a duplicate sampler or report a stale window as ready.
        if let Some(hwnd) = platform::find_responsive_window_for_exe(&task_exe_full) {
            if !platform::wait_for_frontend_ready_marker(
                hwnd,
                &task_exe_full,
                ready::EXISTING_WINDOW_READY_DEADLINE,
            ) {
                eprintln!(
                    "TaskManagerBridge: existing Task window did not publish a fresh usable-UI heartbeat before the bounded deadline; using OEM fallback"
                );
                oem_fallback(depth);
            }
            platform::focus_window(hwnd);
            eprintln!(
                "TaskManagerBridge: focused existing responsive Task instance; no duplicate spawn"
            );
            launch_mutex.release();
            std::process::exit(0);
        }

        // Every launch gets its own cryptographically random event name so a
        // stale or squatted event can never acknowledge this child.
        let event_name = match platform::secure_random_16() {
            Ok(bytes) => ready::encode_event_name(&bytes),
            Err(error) => {
                eprintln!(
                    "TaskManagerBridge: cannot generate readiness event name: {}; OEM fallback",
                    error
                );
                oem_fallback(depth);
            }
        };
        let event = match platform::create_ready_event(&event_name) {
            Ok(event) => event,
            Err(error) => {
                eprintln!(
                    "TaskManagerBridge: cannot create readiness event: {}; OEM fallback",
                    error
                );
                oem_fallback(depth);
            }
        };

        // Establish kill-on-close containment before the child can run. Task's
        // WebView2 renderer processes inherit job membership, so a timeout can
        // retire the entire unready process tree rather than orphaning webviews.
        let mut child_job = match platform::TaskChildJob::create() {
            Ok(job) => job,
            Err(error) => {
                eprintln!(
                    "TaskManagerBridge: cannot create child process containment: {error}; OEM fallback"
                );
                drop(event);
                oem_fallback(depth);
            }
        };

        // Do NOT forward untrusted IFEO arguments to Task.exe. Only the
        // per-launch event name crosses the process boundary. CREATE_SUSPENDED
        // closes the race between process creation and job assignment.
        let mut child = match Command::new(&task_exe)
            .env(ready::READY_ENV_VAR, &event_name)
            .creation_flags(CREATE_SUSPENDED)
            .spawn()
        {
            Ok(child) => child,
            Err(error) => {
                eprintln!(
                    "TaskManagerBridge: failed to launch Task.exe: {}; OEM fallback",
                    error
                );
                drop(event);
                oem_fallback(depth);
            }
        };

        let child_pid = child.id();
        if let Err(error) = child_job.assign(&child) {
            let _ = child.kill();
            let _ = child.wait();
            drop(child_job);
            drop(event);
            eprintln!(
                "TaskManagerBridge: cannot assign Task.exe to child process containment: {error}; OEM fallback"
            );
            oem_fallback(depth);
        }
        if let Err(error) = child_job.resume_suspended_process(child_pid) {
            // The process may have begun running if another actor changed its
            // initial suspend count. Terminate the job before considering OEM.
            let containment = child_job.terminate_and_wait();
            let _ = child.kill();
            let _ = child.wait();
            drop(child_job);
            drop(event);
            if let Err(cleanup_error) = containment {
                eprintln!(
                    "TaskManagerBridge: failed to resume Task.exe ({error}) and could not confirm process-tree cleanup ({cleanup_error}); refusing OEM fallback"
                );
                std::process::exit(1);
            }
            eprintln!(
                "TaskManagerBridge: cannot resume contained Task.exe: {error}; OEM fallback"
            );
            oem_fallback(depth);
        }

        let start = Instant::now();

        loop {
            let child_alive = match child.try_wait() {
                Ok(Some(status)) => {
                    eprintln!(
                        "TaskManagerBridge: Task.exe exited before readiness (code {:?})",
                        status.code()
                    );
                    false
                }
                Ok(None) => true,
                Err(error) => {
                    eprintln!("TaskManagerBridge: cannot monitor Task.exe: {}", error);
                    false
                }
            };

            let elapsed = start.elapsed();
            if child_alive && elapsed < ready::READY_DEADLINE && platform::event_is_signaled(&event)
            {
                // Spend at most the remaining deadline budget on the window
                // probe so the overall wait stays bounded.
                let remaining = ready::READY_DEADLINE.saturating_sub(elapsed);
                let probe_ms = remaining
                    .as_millis()
                    .min(u128::from(ready::RESPONSIVE_TIMEOUT_MS))
                    as u32;
                let window_ready = platform::find_responsive_window_for_pid_exe_bounded(
                    child_pid,
                    &task_exe_full,
                    probe_ms.max(1),
                )
                .is_some();

                match ready::evaluate_readiness(
                    elapsed,
                    ready::READY_DEADLINE,
                    child_alive,
                    true,
                    window_ready,
                ) {
                    ready::Readiness::Ready => {
                        eprintln!(
                            "TaskManagerBridge: Task.exe acknowledged readiness and is responsive (pid {})",
                            child_pid
                        );
                        if let Err(error) = child_job.disarm_kill_on_close() {
                            eprintln!(
                                "TaskManagerBridge: Task.exe is responsive but its process containment could not be safely released: {error}"
                            );
                            fail_and_fallback(
                                &mut child,
                                child_job,
                                ready::Failure::ProcessIsolationFailed,
                                depth,
                            );
                        }
                        // Disarm before dropping the job handle; otherwise the
                        // bridge's normal exit would terminate the ready app.
                        drop(child_job);
                        drop(event);
                        drop(child);
                        launch_mutex.release();
                        std::process::exit(0);
                    }
                    ready::Readiness::Failed(failure) => {
                        fail_and_fallback(&mut child, child_job, failure, depth);
                    }
                    ready::Readiness::Pending => {}
                }
            } else {
                match ready::evaluate_readiness(
                    elapsed,
                    ready::READY_DEADLINE,
                    child_alive,
                    false,
                    false,
                ) {
                    ready::Readiness::Failed(failure) => {
                        fail_and_fallback(&mut child, child_job, failure, depth);
                    }
                    ready::Readiness::Ready | ready::Readiness::Pending => {}
                }
            }

            let remaining = ready::READY_DEADLINE.saturating_sub(start.elapsed());
            std::thread::sleep(ready::READY_POLL_INTERVAL.min(remaining));
        }
    }

    #[cfg(not(windows))]
    {
        let _ = depth;
        eprintln!("TaskManagerBridge: Task replacement is unsupported on this platform");
        std::process::exit(1);
    }
}

#[cfg(windows)]
fn fail_and_fallback(
    child: &mut std::process::Child,
    job: platform::TaskChildJob,
    failure: ready::Failure,
    depth: u32,
) -> ! {
    let label = match failure {
        ready::Failure::ChildExited => "child exited",
        ready::Failure::TimedOut => "readiness deadline elapsed",
        ready::Failure::ProcessIsolationFailed => "child process isolation could not be released",
    };
    eprintln!(
        "TaskManagerBridge: Task.exe not ready ({}); terminating its contained process tree before OEM fallback",
        label
    );

    // The job contains only this suspended-before-resume child and descendants
    // created by it. Wait for the kernel to report an empty job before starting
    // OEM Task Manager, preventing an unready WebView2 tree from being orphaned.
    let cleanup = job.terminate_and_wait();
    if cleanup.is_err() {
        let _ = child.kill();
    }
    let child_wait = child.wait();
    drop(job);
    if let Err(error) = cleanup {
        eprintln!(
            "TaskManagerBridge: could not confirm unready Task process-tree cleanup ({error}); refusing OEM fallback"
        );
        std::process::exit(1);
    }
    if let Err(error) = child_wait {
        eprintln!(
            "TaskManagerBridge: process tree ended but Task.exe could not be reaped ({error}); refusing OEM fallback"
        );
        std::process::exit(1);
    }

    oem_fallback(depth);
}

fn oem_fallback(depth: u32) -> ! {
    if !ready::oem_depth_allows_launch(depth) {
        eprintln!(
            "TaskManagerBridge: refusing recursive OEM fallback (depth {})",
            depth
        );
        std::process::exit(1);
    }

    #[cfg(windows)]
    {
        // SAFETY: single-threaded bridge process; only the inherited depth
        // marker is changed so a re-intercepted CreateProcess cannot recurse.
        unsafe {
            env::set_var(
                ready::OEM_DEPTH_ENV_VAR,
                ready::next_oem_depth(depth).to_string(),
            );
        }

        match oem::launch_original_task_manager() {
            Ok(pid) => {
                eprintln!("TaskManagerBridge: OEM fallback launched (pid {})", pid);
                std::process::exit(0);
            }
            Err(error) => {
                eprintln!("TaskManagerBridge: OEM fallback failed: {}", error);
                std::process::exit(1);
            }
        }
    }

    #[cfg(not(windows))]
    {
        eprintln!("TaskManagerBridge: OEM fallback is unsupported on this platform");
        std::process::exit(1);
    }
}

#[cfg(windows)]
mod platform {
    use super::{ready, ready_marker};
    use std::ffi::OsString;
    use std::os::windows::io::AsRawHandle;
    use std::os::windows::ffi::OsStringExt;
    use std::path::Path;
    use std::time::Instant;
    use windows_sys::Win32::Foundation::{
        CloseHandle, ERROR_ALREADY_EXISTS, GetLastError, HANDLE, HWND, LPARAM, SetLastError,
        WAIT_ABANDONED, WAIT_OBJECT_0, WAIT_TIMEOUT,
    };
    use windows_sys::Win32::Security::Cryptography::{
        BCRYPT_USE_SYSTEM_PREFERRED_RNG, BCryptGenRandom,
    };
    use windows_sys::Win32::System::SystemInformation::GetTickCount64;
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Thread32First, Thread32Next, THREADENTRY32, TH32CS_SNAPTHREAD,
    };
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectBasicAccountingInformation,
        JobObjectExtendedLimitInformation, QueryInformationJobObject, SetInformationJobObject,
        TerminateJobObject, JOBOBJECT_BASIC_ACCOUNTING_INFORMATION,
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    #[cfg(test)]
    use windows_sys::Win32::System::JobObjects::IsProcessInJob;
    use windows_sys::Win32::System::Threading::{
        CreateEventW, CreateMutexW, OpenProcess, OpenThread, PROCESS_NAME_WIN32,
        PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW, ReleaseMutex, ResumeThread,
        THREAD_SUSPEND_RESUME, WaitForSingleObject,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetPropW, GetWindowThreadProcessId, IsWindow, IsWindowVisible,
        SMTO_ABORTIFHUNG, SMTO_BLOCK, SW_RESTORE, SendMessageTimeoutW, SetForegroundWindow,
        ShowWindowAsync, WM_NULL,
    };

    fn wide_null(value: &str) -> Vec<u16> {
        value.encode_utf16().chain(std::iter::once(0)).collect()
    }

    /// Kill-on-close containment for one newly launched Task process tree.
    /// The bridge assigns the child while its initial thread is suspended, so
    /// no WebView2 descendants can escape before job membership is established.
    pub struct TaskChildJob {
        handle: HANDLE,
    }

    impl TaskChildJob {
        pub fn create() -> Result<Self, String> {
            let handle = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
            if handle.is_null() {
                return Err(format!(
                    "CreateJobObjectW failed: {}",
                    std::io::Error::last_os_error()
                ));
            }

            let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION =
                unsafe { std::mem::zeroed() };
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            let configured = unsafe {
                SetInformationJobObject(
                    handle,
                    JobObjectExtendedLimitInformation,
                    &limits as *const _ as *const _,
                    std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
                )
            };
            if configured == 0 {
                let error = std::io::Error::last_os_error();
                unsafe { CloseHandle(handle) };
                return Err(format!("SetInformationJobObject failed: {error}"));
            }

            Ok(Self { handle })
        }

        pub fn assign(&self, child: &std::process::Child) -> Result<(), String> {
            let process = child.as_raw_handle() as HANDLE;
            if unsafe { AssignProcessToJobObject(self.handle, process) } == 0 {
                Err(format!(
                    "AssignProcessToJobObject failed: {}",
                    std::io::Error::last_os_error()
                ))
            } else {
                Ok(())
            }
        }

        #[cfg(test)]
        pub fn contains_process(&self, process: HANDLE) -> Result<bool, String> {
            let mut contained = 0;
            if unsafe { IsProcessInJob(process, self.handle, &mut contained) } == 0 {
                Err(format!(
                    "IsProcessInJob failed: {}",
                    std::io::Error::last_os_error()
                ))
            } else {
                Ok(contained != 0)
            }
        }

        /// Resume the only thread in a just-created, still-suspended process.
        /// A newly created suspended process cannot have created worker threads
        /// or descendants yet, so the first owned thread is its primary thread.
        pub fn resume_suspended_process(&self, pid: u32) -> Result<(), String> {
            let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0) };
            if snapshot as isize == -1 {
                return Err(format!(
                    "CreateToolhelp32Snapshot(threads) failed: {}",
                    std::io::Error::last_os_error()
                ));
            }

            let mut entry: THREADENTRY32 = unsafe { std::mem::zeroed() };
            entry.dwSize = std::mem::size_of::<THREADENTRY32>() as u32;
            let mut has_entry = unsafe { Thread32First(snapshot, &mut entry) };
            while has_entry != 0 {
                if entry.th32OwnerProcessID == pid {
                    let thread = unsafe {
                        OpenThread(THREAD_SUSPEND_RESUME, 0, entry.th32ThreadID)
                    };
                    if thread.is_null() {
                        let error = std::io::Error::last_os_error();
                        unsafe { CloseHandle(snapshot) };
                        return Err(format!("OpenThread for suspended Task.exe failed: {error}"));
                    }
                    let previous_suspend_count = unsafe { ResumeThread(thread) };
                    let resume_error = if previous_suspend_count == u32::MAX {
                        Some(format!(
                            "ResumeThread failed: {}",
                            std::io::Error::last_os_error()
                        ))
                    } else if previous_suspend_count != 1 {
                        Some(format!(
                            "unexpected initial thread suspend count {previous_suspend_count}"
                        ))
                    } else {
                        None
                    };
                    unsafe {
                        CloseHandle(thread);
                        CloseHandle(snapshot);
                    }
                    return resume_error.map_or(Ok(()), Err);
                }

                entry.dwSize = std::mem::size_of::<THREADENTRY32>() as u32;
                has_entry = unsafe { Thread32Next(snapshot, &mut entry) };
            }

            unsafe { CloseHandle(snapshot) };
            Err(format!("no initial thread found for suspended Task.exe pid {pid}"))
        }

        /// Keep a positively ready Task instance alive after the bridge exits.
        pub fn disarm_kill_on_close(&mut self) -> Result<(), String> {
            let limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION =
                unsafe { std::mem::zeroed() };
            if unsafe {
                SetInformationJobObject(
                    self.handle,
                    JobObjectExtendedLimitInformation,
                    &limits as *const _ as *const _,
                    std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
                )
            } == 0
            {
                Err(format!(
                    "cannot clear JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: {}",
                    std::io::Error::last_os_error()
                ))
            } else {
                Ok(())
            }
        }

        /// Terminate the contained tree and wait until Windows reports no
        /// active job processes. The bounded wait prevents fallback from
        /// racing a still-live unready renderer tree.
        pub fn terminate_and_wait(&self) -> Result<(), String> {
            if unsafe { TerminateJobObject(self.handle, 1) } == 0 {
                return Err(format!(
                    "TerminateJobObject failed: {}",
                    std::io::Error::last_os_error()
                ));
            }

            let deadline = Instant::now() + std::time::Duration::from_secs(5);
            loop {
                let mut accounting: JOBOBJECT_BASIC_ACCOUNTING_INFORMATION =
                    unsafe { std::mem::zeroed() };
                let queried = unsafe {
                    QueryInformationJobObject(
                        self.handle,
                        JobObjectBasicAccountingInformation,
                        &mut accounting as *mut _ as *mut _,
                        std::mem::size_of::<JOBOBJECT_BASIC_ACCOUNTING_INFORMATION>() as u32,
                        std::ptr::null_mut(),
                    )
                };
                if queried == 0 {
                    return Err(format!(
                        "QueryInformationJobObject failed while awaiting process-tree exit: {}",
                        std::io::Error::last_os_error()
                    ));
                }
                if accounting.ActiveProcesses == 0 {
                    return Ok(());
                }
                if Instant::now() >= deadline {
                    return Err(format!(
                        "{} process(es) remained active after termination",
                        accounting.ActiveProcesses
                    ));
                }
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
        }
    }

    impl Drop for TaskChildJob {
        fn drop(&mut self) {
            if !self.handle.is_null() {
                // KILL_ON_JOB_CLOSE remains armed on every unready/error path.
                unsafe { CloseHandle(self.handle) };
            }
        }
    }

    /// Owns a kernel mutex across all same-install bridge processes, including
    /// the readiness window. If the bridge crashes, Windows abandons its
    /// mutex and the next bridge can recover instead of waiting indefinitely.
    pub struct LaunchMutex {
        handle: HANDLE,
        acquired: bool,
    }

    impl LaunchMutex {
        pub fn release(&mut self) {
            if self.acquired {
                unsafe { ReleaseMutex(self.handle) };
                self.acquired = false;
            }
        }
    }

    impl Drop for LaunchMutex {
        fn drop(&mut self) {
            self.release();
            if !self.handle.is_null() {
                unsafe { CloseHandle(self.handle) };
            }
        }
    }

    pub fn acquire_task_launch_mutex(exe_path: &Path) -> Result<LaunchMutex, String> {
        let name = ready::launch_mutex_name(&exe_path.to_string_lossy())
            .ok_or("cannot form same-install Task launch mutex identity")?;
        let name_wide = wide_null(&name);
        // initialOwner=FALSE: wait explicitly so existing mutexes are handled
        // in exactly the same way as a freshly created one.
        let handle = unsafe { CreateMutexW(std::ptr::null(), 0, name_wide.as_ptr()) };
        if handle.is_null() {
            return Err(format!("CreateMutexW failed: {}", std::io::Error::last_os_error()));
        }
        let state = unsafe { WaitForSingleObject(handle, ready::LAUNCH_LOCK_TIMEOUT_MS) };
        if state != WAIT_OBJECT_0 && state != WAIT_ABANDONED {
            unsafe { CloseHandle(handle) };
            return Err(if state == WAIT_TIMEOUT {
                "same-install launch mutex timed out; refusing duplicate spawn".into()
            } else {
                format!("Task launch mutex wait failed (code {state})")
            });
        }
        Ok(LaunchMutex { handle, acquired: true })
    }

    pub fn secure_random_16() -> Result<[u8; 16], String> {
        let mut bytes = [0u8; 16];
        let status = unsafe {
            BCryptGenRandom(
                std::ptr::null_mut(),
                bytes.as_mut_ptr(),
                bytes.len() as u32,
                BCRYPT_USE_SYSTEM_PREFERRED_RNG,
            )
        };
        if status != 0 {
            Err(format!("BCryptGenRandom failed (NTSTATUS {})", status))
        } else {
            Ok(bytes)
        }
    }

    pub struct EventHandle(HANDLE);

    impl Drop for EventHandle {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    CloseHandle(self.0);
                }
            }
        }
    }

    /// Create a manual-reset event that starts unsignaled. A collision with an
    /// already-existing name is refused rather than trusted.
    pub fn create_ready_event(name: &str) -> Result<EventHandle, String> {
        if !ready::is_valid_ready_event_name(name) {
            return Err("refusing malformed readiness event name".into());
        }
        let wide = wide_null(name);
        unsafe {
            SetLastError(0);
        }
        let handle = unsafe { CreateEventW(std::ptr::null(), 1, 0, wide.as_ptr()) };
        if handle.is_null() {
            return Err(format!(
                "CreateEventW failed (Windows error {})",
                unsafe { GetLastError() }
            ));
        }
        if unsafe { GetLastError() } == ERROR_ALREADY_EXISTS {
            unsafe {
                CloseHandle(handle);
            }
            return Err("readiness event name already exists; refusing a pre-existing event".into());
        }
        Ok(EventHandle(handle))
    }

    pub fn event_is_signaled(event: &EventHandle) -> bool {
        unsafe { WaitForSingleObject(event.0, 0) == WAIT_OBJECT_0 }
    }

    struct WindowSearch {
        expected_pid: Option<u32>,
        expected_path: String,
        timeout_ms: u32,
        found: Option<HWND>,
    }

    pub fn find_responsive_window_for_exe(exe_path: &Path) -> Option<HWND> {
        find_responsive_window(exe_path, None, ready::RESPONSIVE_TIMEOUT_MS)
    }

    pub fn window_has_frontend_ready_marker(hwnd: HWND) -> bool {
        let name = wide_null(ready_marker::WINDOW_READY_PROPERTY);
        let value = unsafe { GetPropW(hwnd, name.as_ptr()) };
        !value.is_null()
            && ready::is_fresh_window_ready_timestamp(value as usize, unsafe { GetTickCount64() })
    }

    /// Focus and wait for a responsive, same-install HWND to publish a fresh
    /// frontend heartbeat. No process is terminated on timeout; the caller
    /// opens the OEM Task Manager instead.
    pub fn wait_for_frontend_ready_marker(
        hwnd: HWND,
        exe_path: &Path,
        timeout: std::time::Duration,
    ) -> bool {
        let expected_path = ready::normalize_windows_path(&exe_path.to_string_lossy());
        let mut expected_pid = 0u32;
        unsafe {
            GetWindowThreadProcessId(hwnd, &mut expected_pid);
        }
        if expected_pid == 0
            || expected_path.is_empty()
            || unsafe { IsWindow(hwnd) == 0 || IsWindowVisible(hwnd) == 0 }
            || !process_image_matches(expected_pid, &expected_path)
        {
            return false;
        }
        if !window_has_frontend_ready_marker(hwnd) {
            focus_window(hwnd);
        }

        let started = Instant::now();
        loop {
            let elapsed = started.elapsed();
            let remaining = timeout.saturating_sub(elapsed);
            let visible = unsafe { IsWindow(hwnd) != 0 && IsWindowVisible(hwnd) != 0 };
            let mut current_pid = 0u32;
            if visible {
                unsafe {
                    GetWindowThreadProcessId(hwnd, &mut current_pid);
                }
            }
            let window_matches = visible && current_pid == expected_pid;
            let probe_ms = remaining
                .as_millis()
                .min(u128::from(ready::RESPONSIVE_TIMEOUT_MS)) as u32;
            let responsive = window_matches && window_is_responsive(hwnd, probe_ms.max(1));
            let fresh_marker = window_matches && window_has_frontend_ready_marker(hwnd);

            match ready::evaluate_existing_window_readiness(
                started.elapsed(),
                timeout,
                window_matches,
                responsive,
                fresh_marker,
            ) {
                ready::Readiness::Ready => return true,
                ready::Readiness::Failed(_) => return false,
                ready::Readiness::Pending => {}
            }

            let remaining = timeout.saturating_sub(started.elapsed());
            if remaining.is_zero() {
                return false;
            }
            std::thread::sleep(ready::READY_POLL_INTERVAL.min(remaining));
        }
    }

    pub fn find_responsive_window_for_pid_exe_bounded(
        pid: u32,
        exe_path: &Path,
        timeout_ms: u32,
    ) -> Option<HWND> {
        find_responsive_window(exe_path, Some(pid), timeout_ms.max(1))
    }

    fn find_responsive_window(
        exe_path: &Path,
        expected_pid: Option<u32>,
        timeout_ms: u32,
    ) -> Option<HWND> {
        let expected_path = ready::normalize_windows_path(&exe_path.to_string_lossy());
        if expected_path.is_empty() {
            return None;
        }
        let mut search = WindowSearch {
            expected_pid,
            expected_path,
            timeout_ms: timeout_ms.max(1),
            found: None,
        };
        unsafe {
            EnumWindows(
                Some(enum_windows_cb),
                &mut search as *mut WindowSearch as LPARAM,
            );
        }
        search.found
    }

    unsafe extern "system" fn enum_windows_cb(hwnd: HWND, lparam: LPARAM) -> i32 {
        let search = unsafe { &mut *(lparam as *mut WindowSearch) };

        if unsafe { IsWindowVisible(hwnd) } == 0 {
            return 1;
        }

        let mut pid = 0u32;
        unsafe {
            GetWindowThreadProcessId(hwnd, &mut pid);
        }
        if pid == 0 {
            return 1;
        }
        if let Some(expected_pid) = search.expected_pid {
            if pid != expected_pid {
                return 1;
            }
        }

        if !process_image_matches(pid, &search.expected_path) {
            return 1;
        }
        if !window_is_responsive(hwnd, search.timeout_ms) {
            return 1;
        }

        search.found = Some(hwnd);
        0
    }

    fn process_image_matches(pid: u32, expected_path: &str) -> bool {
        let Some(image_path) = query_process_image_path(pid) else {
            return false;
        };

        if ready::same_windows_path(&image_path, expected_path) {
            return true;
        }

        // Resolve short (8.3) or differently-cased forms only when the final
        // component already looks like our executable. This avoids a
        // filesystem round-trip for every unrelated visible window.
        let file_name = image_path
            .rsplit(['\\', '/'])
            .next()
            .unwrap_or_default();
        if !file_name.eq_ignore_ascii_case("task.exe") {
            return false;
        }
        match std::fs::canonicalize(&image_path) {
            Ok(resolved) => ready::same_windows_path(&resolved.to_string_lossy(), expected_path),
            Err(_) => false,
        }
    }

    fn query_process_image_path(pid: u32) -> Option<String> {
        let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
        if handle.is_null() {
            return None;
        }

        let mut buffer = vec![0u16; 32_768];
        let mut size = buffer.len() as u32;
        let ok = unsafe {
            QueryFullProcessImageNameW(handle, PROCESS_NAME_WIN32, buffer.as_mut_ptr(), &mut size)
        };
        unsafe {
            CloseHandle(handle);
        }

        if ok == 0 || size == 0 {
            return None;
        }
        let length = (size as usize).min(buffer.len());
        Some(
            OsString::from_wide(&buffer[..length])
                .to_string_lossy()
                .into_owned(),
        )
    }

    fn window_is_responsive(hwnd: HWND, timeout_ms: u32) -> bool {
        let mut result: usize = 0;
        let answered = unsafe {
            SendMessageTimeoutW(
                hwnd,
                WM_NULL,
                0,
                0,
                SMTO_ABORTIFHUNG | SMTO_BLOCK,
                timeout_ms.max(1),
                &mut result,
            )
        };
        answered != 0
    }

    pub fn focus_window(hwnd: HWND) {
        unsafe {
            let _ = ShowWindowAsync(hwnd, SW_RESTORE);
            let _ = SetForegroundWindow(hwnd);
        }
    }
}

#[cfg(all(test, windows))]
mod lifecycle_tests {
    use super::platform::TaskChildJob;
    use std::os::windows::process::CommandExt;
    use std::path::PathBuf;
    use std::process::{Child, Command, Stdio};
    use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE, WAIT_OBJECT_0, WAIT_TIMEOUT};
    use windows_sys::Win32::System::Threading::{
        OpenProcess, TerminateProcess, CREATE_NO_WINDOW, CREATE_SUSPENDED, PROCESS_TERMINATE,
        PROCESS_QUERY_INFORMATION, PROCESS_SYNCHRONIZE, WaitForSingleObject,
    };

    const PID_FILE_ENV: &str = "TASK_BRIDGE_JOB_TEST_PID_FILE";
    const CLEANUP_FILE_ENV: &str = "TASK_BRIDGE_JOB_TEST_CLEANUP_FILE";

    /// Child-only test entry point: the contained root owns a second test
    /// process, which reproduces the WebView2-descendant cleanup requirement.
    #[test]
    #[ignore = "spawned as a child by the process-tree lifecycle tests"]
    fn job_containment_worker() {
        let Some(pid_file) = std::env::var_os(PID_FILE_ENV).map(PathBuf::from) else {
            return;
        };
        let cleanup_file = PathBuf::from(
            std::env::var_os(CLEANUP_FILE_ENV).expect("parent supplies cleanup marker"),
        );
        let executable = std::env::current_exe().expect("test harness executable");
        let mut descendant = Command::new(executable)
            .arg("job_descendant_worker")
            .arg("--ignored")
            .arg("--nocapture")
            .env(CLEANUP_FILE_ENV, &cleanup_file)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .expect("spawn contained descendant test process");
        std::fs::write(&pid_file, descendant.id().to_string())
            .expect("publish descendant process id");

        while !cleanup_file.exists() {
            std::thread::sleep(Duration::from_millis(10));
        }
        let _ = descendant.wait();
    }

    #[test]
    #[ignore = "spawned as a descendant by the process-tree lifecycle tests"]
    fn job_descendant_worker() {
        let Some(cleanup_file) = std::env::var_os(CLEANUP_FILE_ENV).map(PathBuf::from) else {
            return;
        };
        while !cleanup_file.exists() {
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    struct TestWorker {
        child: Child,
        job: Option<TaskChildJob>,
        descendant: HANDLE,
        pid_file: PathBuf,
        cleanup_file: PathBuf,
    }

    impl Drop for TestWorker {
        fn drop(&mut self) {
            let _ = std::fs::write(&self.cleanup_file, b"cleanup");
            if let Some(job) = self.job.take() {
                let _ = job.terminate_and_wait();
                drop(job);
            }

            let deadline = Instant::now() + Duration::from_secs(2);
            while Instant::now() < deadline {
                if matches!(self.child.try_wait(), Ok(Some(_))) {
                    break;
                }
                std::thread::sleep(Duration::from_millis(10));
            }
            if matches!(self.child.try_wait(), Ok(None)) {
                let _ = self.child.kill();
            }
            let _ = self.child.wait();

            if !self.descendant.is_null() {
                if unsafe { WaitForSingleObject(self.descendant, 0) } != WAIT_OBJECT_0 {
                    unsafe { TerminateProcess(self.descendant, 1) };
                    let _ = unsafe { WaitForSingleObject(self.descendant, 2_000) };
                }
                unsafe { CloseHandle(self.descendant) };
            }
            let _ = std::fs::remove_file(&self.pid_file);
            let _ = std::fs::remove_file(&self.cleanup_file);
        }
    }

    fn spawn_contained_worker() -> Result<TestWorker, String> {
        let unique = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let base = std::env::temp_dir().join(format!(
            "task-bridge-job-{}-{unique}",
            std::process::id()
        ));
        let pid_file = base.with_extension("pid");
        let cleanup_file = base.with_extension("cleanup");
        let job = TaskChildJob::create()?;
        let executable = std::env::current_exe()
            .map_err(|error| format!("cannot locate test harness executable: {error}"))?;
        let child = Command::new(executable)
            .arg("job_containment_worker")
            .arg("--ignored")
            .arg("--nocapture")
            .env(PID_FILE_ENV, &pid_file)
            .env(CLEANUP_FILE_ENV, &cleanup_file)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(CREATE_SUSPENDED | CREATE_NO_WINDOW)
            .spawn()
            .map_err(|error| format!("cannot spawn suspended test worker: {error}"))?;
        let mut worker = TestWorker {
            child,
            job: Some(job),
            descendant: std::ptr::null_mut(),
            pid_file,
            cleanup_file,
        };
        worker
            .job
            .as_ref()
            .expect("new job")
            .assign(&worker.child)?;
        worker
            .job
            .as_ref()
            .expect("new job")
            .resume_suspended_process(worker.child.id())?;

        let deadline = Instant::now() + Duration::from_secs(10);
        let descendant_pid = loop {
            if let Ok(text) = std::fs::read_to_string(&worker.pid_file) {
                if let Ok(pid) = text.trim().parse::<u32>() {
                    break pid;
                }
            }
            if Instant::now() >= deadline {
                return Err("test worker did not publish its descendant PID".into());
            }
            std::thread::sleep(Duration::from_millis(10));
        };
        worker.descendant = unsafe {
            OpenProcess(
                PROCESS_QUERY_INFORMATION | PROCESS_TERMINATE | PROCESS_SYNCHRONIZE,
                0,
                descendant_pid,
            )
        };
        if worker.descendant.is_null() {
            return Err(format!(
                "cannot open descendant process {descendant_pid}: {}",
                std::io::Error::last_os_error()
            ));
        }
        if unsafe { WaitForSingleObject(worker.descendant, 0) } != WAIT_TIMEOUT {
            return Err("descendant process exited before the containment assertion".into());
        }
        Ok(worker)
    }

    #[test]
    fn failed_child_job_terminates_the_descendant_tree() {
        let mut worker = spawn_contained_worker().expect("spawn contained process tree");
        let job = worker.job.take().expect("contained worker job");
        assert!(
            job.contains_process(worker.descendant)
                .expect("query descendant job membership"),
            "newly created descendant processes must inherit the Task job"
        );
        job.terminate_and_wait()
            .expect("termination waits for every process in the job");
        drop(job);

        assert_eq!(
            unsafe { WaitForSingleObject(worker.descendant, 5_000) },
            WAIT_OBJECT_0,
            "closing a failed child job must terminate its descendant"
        );
        assert!(worker.child.wait().is_ok(), "the root child must be reaped");
    }

    #[test]
    fn closing_an_armed_child_job_terminates_the_descendant_tree() {
        let mut worker = spawn_contained_worker().expect("spawn contained process tree");
        drop(worker.job.take().expect("contained worker job"));

        assert_eq!(
            unsafe { WaitForSingleObject(worker.descendant, 5_000) },
            WAIT_OBJECT_0,
            "kill-on-close must terminate descendants if the bridge exits unexpectedly"
        );
        assert!(worker.child.wait().is_ok(), "the root child must be reaped");
    }

    #[test]
    fn disarming_ready_child_job_preserves_the_process_tree() {
        let mut worker = spawn_contained_worker().expect("spawn contained process tree");
        let mut job = worker.job.take().expect("contained worker job");
        job.disarm_kill_on_close()
            .expect("ready child clears kill-on-close");
        drop(job);

        assert_eq!(
            unsafe { WaitForSingleObject(worker.descendant, 0) },
            WAIT_TIMEOUT,
            "closing a disarmed job must preserve its descendant"
        );
        assert!(
            worker.child.try_wait().expect("observe root worker").is_none(),
            "closing a disarmed job must preserve the ready root"
        );
    }
}
