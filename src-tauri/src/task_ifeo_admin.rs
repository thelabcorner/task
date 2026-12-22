//! Narrow administration helpers for the opt-in Task Manager replacement lane.
//!
//! This module owns only the decisions that are not part of the shared registry
//! module: access-denied classification, status presentation (including a
//! registered-but-ineffective value), the frontend readiness acknowledgement,
//! the verified elevated-helper handoff, and the standalone OEM helper call.
//!
//! The fail-closed "protected per-machine install" gate lives in
//! `task_manager_replacement.rs` and is shared with the elevated bridge. It is
//! deliberately not duplicated here.
//!
//! Default tests exercise pure predicates and presentation. The explicitly
//! ignored live launch smoke test reads IFEO and opens OEM Task Manager;
//! no test mutates the machine registry.

use crate::task_manager_replacement::ReplacementStatus;
#[path = "task_window_ready_marker.rs"]
mod ready_marker;

/// Environment variable carrying `Local\TaskBridgeReady-<32 lowercase hex>`.
pub const TASK_BRIDGE_READY_EVENT_ENV: &str = "TASK_BRIDGE_READY_EVENT";
const READY_EVENT_PREFIX: &str = r"Local\TaskBridgeReady-";
const READY_EVENT_HEX_LEN: usize = 32;
const BRIDGE_FILE_NAME: &str = "TaskManagerBridge.exe";
const TASK_FILE_NAME: &str = "Task.exe";

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ReplacementView {
    /// The value is exactly the one Task owns, even if the install is broken.
    pub enabled: bool,
    /// The replacement can actually run: owned value plus both helper binaries.
    pub effective: bool,
    /// Owned-or-unreadable state that needs attention (missing helper or error).
    pub broken: bool,
    pub details: String,
}

/// Present a registry status without asserting availability it cannot prove.
pub fn describe_replacement_status(
    status: &ReplacementStatus,
    task_present: bool,
    bridge_present: bool,
) -> ReplacementView {
    match status {
        ReplacementStatus::Disabled => ReplacementView {
            enabled: false,
            effective: false,
            broken: false,
            details: "Disabled (Windows Task Manager is the default)".to_string(),
        },
        ReplacementStatus::Enabled { command } => {
            let mut missing = Vec::new();
            if !task_present {
                missing.push(TASK_FILE_NAME);
            }
            if !bridge_present {
                missing.push(BRIDGE_FILE_NAME);
            }
            if missing.is_empty() {
                ReplacementView {
                    enabled: true,
                    effective: true,
                    broken: false,
                    details: format!("Enabled: {command}"),
                }
            } else {
                ReplacementView {
                    enabled: true,
                    effective: false,
                    broken: true,
                    details: format!(
                        "Enabled in the registry, but {} is missing from the install folder; the replacement is not effective. Turn it off or repair the install.",
                        missing.join(" and ")
                    ),
                }
            }
        }
        ReplacementStatus::Foreign { current } => ReplacementView {
            enabled: false,
            effective: false,
            broken: false,
            details: format!(
                "Foreign or filtered IFEO configuration present; Task will not modify it: {current}"
            ),
        },
        ReplacementStatus::Error(error) => ReplacementView {
            enabled: false,
            effective: false,
            broken: true,
            details: format!("Status unavailable: {error}"),
        },
    }
}

/// Windows maps an access-denied IFEO open to raw error 5, not to a phrase.
/// The previous string-only check missed `Failed to open IFEO key: 5`.
pub fn is_elevation_required_error(message: &str) -> bool {
    let lower = message.to_ascii_lowercase();
    const PHRASES: &[&str] = &[
        "admin",
        "access denied",
        "access is denied",
        "access_denied",
        "accessdenied",
        "elevation",
        "elevated",
        "privilege",
        "permission denied",
    ];
    if PHRASES.iter().any(|phrase| lower.contains(phrase)) {
        return true;
    }
    if lower.contains("80070005") {
        return true;
    }
    // Match Windows error 5 only as a standalone numeric token so 50, 500 and
    // unrelated diagnostic ids are not mistaken for ERROR_ACCESS_DENIED.
    lower
        .split(|character: char| !character.is_ascii_alphanumeric() && character != 'x')
        .filter(|token| !token.is_empty())
        .any(|token| token == "5" || token == "0x5")
}

/// Strict shared-protocol shape for the bridge readiness acknowledgement.
pub fn is_valid_bridge_ready_event_name(name: &str) -> bool {
    let Some(suffix) = name.strip_prefix(READY_EVENT_PREFIX) else {
        return false;
    };
    suffix.len() == READY_EVENT_HEX_LEN
        && suffix
            .bytes()
            .all(|byte| byte.is_ascii_digit() || matches!(byte, b'a'..=b'f'))
}

/// Signal readiness from `TASK_BRIDGE_READY_EVENT`. Ordinary launches have no
/// variable and are a silent no-op; malformed values are also ignored.
pub fn signal_bridge_ready_from_env() -> Result<bool, String> {
    match std::env::var(TASK_BRIDGE_READY_EVENT_ENV) {
        Ok(name) => signal_bridge_ready_name(&name),
        Err(std::env::VarError::NotPresent) => Ok(false),
        Err(error) => Err(format!(
            "{TASK_BRIDGE_READY_EVENT_ENV} is not valid Unicode: {error}"
        )),
    }
}

/// After the first usable native snapshot is committed and painted, mark the
/// actual native Task window ready for later IFEO bridge invocations. The
/// renderer refreshes this timestamp as a heartbeat; a stale property cannot
/// authorize reuse after the frontend stops responding.
///
/// Mark the window BEFORE signalling the random per-launch event. If marking
/// fails, the bridge must time out to OEM rather than accepting an unready UI.
#[cfg(windows)]
pub fn mark_native_window_ready(app: &tauri::AppHandle) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use tauri::Manager;
    use windows_sys::Win32::Foundation::HANDLE;
    use windows_sys::Win32::System::SystemInformation::GetTickCount64;
    use windows_sys::Win32::UI::WindowsAndMessaging::SetPropW;

    let window = app.get_webview_window("main")
        .ok_or("Cannot confirm the main Task window before acknowledging readiness")?;
    let hwnd = window.hwnd()
        .map_err(|error| format!("Cannot obtain Task HWND for native readiness: {error}"))?;
    let hwnd = hwnd.0 as windows_sys::Win32::Foundation::HWND;
    if hwnd.is_null() {
        return Err("Cannot acknowledge a null Task window handle".into());
    }
    let name: Vec<u16> = std::ffi::OsStr::new(ready_marker::WINDOW_READY_PROPERTY)
        .encode_wide().chain(Some(0)).collect();
    let tick = unsafe { GetTickCount64() };
    let property = ready_marker::encode_ready_timestamp(tick)
        .ok_or("Cannot encode frontend readiness timestamp for this Windows target")?
        as HANDLE;
    if unsafe { SetPropW(hwnd, name.as_ptr(), property) } == 0 {
        return Err(format!(
            "Cannot mark Task frontend ready on its native window: {}",
            std::io::Error::last_os_error()
        ));
    }
    Ok(())
}

/// Withdraw the reusable-window marker when native sampling fails or the
/// renderer unloads. If this best-effort notification is missed, the timestamp
/// still expires and the bridge refuses stale reuse.
#[cfg(windows)]
pub fn mark_native_window_unready(app: &tauri::AppHandle) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use tauri::Manager;
    use windows_sys::Win32::UI::WindowsAndMessaging::RemovePropW;

    let window = app.get_webview_window("main")
        .ok_or("Cannot locate the main Task window to withdraw readiness")?;
    let hwnd = window.hwnd()
        .map_err(|error| format!("Cannot obtain Task HWND to withdraw readiness: {error}"))?;
    let hwnd = hwnd.0 as windows_sys::Win32::Foundation::HWND;
    if hwnd.is_null() {
        return Err("Cannot withdraw readiness from a null Task window handle".into());
    }
    let name: Vec<u16> = std::ffi::OsStr::new(ready_marker::WINDOW_READY_PROPERTY)
        .encode_wide().chain(Some(0)).collect();
    unsafe { RemovePropW(hwnd, name.as_ptr()); }
    Ok(())
}

#[cfg(not(windows))]
pub fn mark_native_window_unready(_app: &tauri::AppHandle) -> Result<(), String> {
    Ok(())
}

fn signal_bridge_ready_name(name: &str) -> Result<bool, String> {
    if !is_valid_bridge_ready_event_name(name) {
        return Ok(false);
    }
    #[cfg(windows)]
    {
        signal_windows_event(name)
    }
    #[cfg(not(windows))]
    {
        let _ = name;
        Ok(false)
    }
}

#[cfg(windows)]
fn signal_windows_event(name: &str) -> Result<bool, String> {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{OpenEventW, SetEvent, EVENT_MODIFY_STATE};

    let wide: Vec<u16> = OsStr::new(name).encode_wide().chain(Some(0)).collect();
    let handle = unsafe { OpenEventW(EVENT_MODIFY_STATE, 0, wide.as_ptr()) };
    if handle.is_null() {
        // The bridge may already have reached its deadline; acknowledgement is
        // best effort and must never fail an otherwise usable launch.
        return Ok(false);
    }
    let signaled = unsafe { SetEvent(handle) };
    unsafe {
        let _ = CloseHandle(handle);
    }
    Ok(signaled != 0)
}

/// Direct attempt first, then a UAC helper handoff only when Windows reported
/// access denied. Both routes re-read the live registry before success.
pub fn apply_replacement_toggle(install: &std::path::Path, enable: bool) -> Result<(), String> {
    match crate::task_manager_replacement::set_replacement_enabled(&install.to_path_buf(), enable)
    {
        Ok(()) => verify_toggle_state(install, enable),
        Err(error) if is_elevation_required_error(&error) => {
            let bridge = install.join(BRIDGE_FILE_NAME);
            if !bridge.is_file() {
                return Err(format!(
                    "Administrator approval is required to {} Task Manager replacement, but the elevated helper {} is missing. Run the per-machine installer or repair it, then retry.",
                    if enable { "enable" } else { "disable" },
                    bridge.display()
                ));
            }
            // Never execute an installed EXE elevated solely because its
            // filename matches TaskManagerBridge.exe. The per-machine NSIS
            // installer permits custom directories; if one is writable by a
            // standard user, an attacker could replace this helper and obtain
            // admin execution when a user approves UAC. Check real NTFS
            // owner/DACL on the bridge and every ancestor before ShellExecute.
            // A damaged/unprotected install can still be repaired through the
            // ownership-aware recovery script without executing this helper.
            crate::task_manager_replacement::validate_elevated_helper_path(install)
                .map_err(|reason| format!(
                    "Refusing to elevate an unprotected or replaceable TaskManagerBridge.exe: {reason}. \
                     Use the per-machine installer to repair Task or the ownership-aware IFEO recovery script."
                ))?;
            launch_elevated_helper(&bridge, enable)?;
            verify_toggle_state(install, enable)
        }
        Err(error) => Err(error),
    }
}

fn verify_toggle_state(install: &std::path::Path, enable: bool) -> Result<(), String> {
    let status = crate::task_manager_replacement::get_replacement_status(&install.to_path_buf());
    match (enable, &status) {
        (true, ReplacementStatus::Enabled { .. }) => {
            if install.join(TASK_FILE_NAME).is_file() && install.join(BRIDGE_FILE_NAME).is_file() {
                Ok(())
            } else {
                Err(
                    "Task Manager replacement is registered but a helper binary is missing; the change is not effective."
                        .to_string(),
                )
            }
        }
        (false, ReplacementStatus::Disabled) => Ok(()),
        (_, ReplacementStatus::Foreign { current }) => Err(format!(
            "The registry now contains a foreign Debugger value; Task will not modify it: {current}"
        )),
        (true, ReplacementStatus::Disabled) => Err(
            "The elevated helper completed but Task Manager replacement is still disabled; nothing took effect."
                .to_string(),
        ),
        (false, ReplacementStatus::Enabled { .. }) => Err(
            "The elevated helper completed but Task Manager replacement is still enabled; nothing changed."
                .to_string(),
        ),
        (_, ReplacementStatus::Error(error)) => Err(format!(
            "Cannot confirm Task Manager replacement state after the change: {error}"
        )),
    }
}

/// Whether spawning the sibling OEM helper requires the protected-install
/// gate. The helper inherits this process's token: an elevated Task must
/// never execute a user-replaceable sibling, while a standard-user
/// (developer) launch keeps the non-elevated escape. Unknown elevation
/// state fails closed into the protected gate.
fn oem_helper_requires_protected_install(elevated: Option<bool>) -> bool {
    elevated != Some(false)
}

#[cfg(windows)]
fn current_process_elevated() -> Option<bool> {
    use windows_sys::Win32::{
        Foundation::CloseHandle,
        Security::{GetTokenInformation, TokenElevation, TOKEN_ELEVATION, TOKEN_QUERY},
        System::Threading::{GetCurrentProcess, OpenProcessToken},
    };

    let mut token = std::ptr::null_mut();
    if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) } == 0
        || token.is_null()
    {
        return None;
    }
    let mut data: TOKEN_ELEVATION = unsafe { std::mem::zeroed() };
    let mut bytes = 0u32;
    let queried = unsafe {
        GetTokenInformation(
            token,
            TokenElevation,
            &mut data as *mut _ as *mut std::ffi::c_void,
            std::mem::size_of::<TOKEN_ELEVATION>() as u32,
            &mut bytes,
        )
    };
    unsafe {
        CloseHandle(token);
    }
    (queried != 0).then_some(data.TokenIsElevated != 0)
}

#[cfg(not(windows))]
fn current_process_elevated() -> Option<bool> {
    None
}

/// Distinguish ordinary system process creation from the bridge's exit result.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OemHelperOutcome {
    pub route: &'static str,
    pub exit_code: Option<i32>,
    pub pid: Option<u32>,
}

#[derive(Debug, PartialEq, Eq)]
enum OemRoute { System, Bridge }

fn oem_route(status: &ReplacementStatus) -> Result<OemRoute, String> {
    match status {
        ReplacementStatus::Disabled => Ok(OemRoute::System),
        ReplacementStatus::Enabled { .. } => Ok(OemRoute::Bridge),
        ReplacementStatus::Foreign { current } => Err(format!("Task Manager launch is blocked by an external or filtered IFEO configuration: {current}")),
        ReplacementStatus::Error(error) => Err(format!("Cannot establish Task Manager launch eligibility: {error}")),
    }
}

pub fn oem_launch_eligibility(install: &std::path::Path, status: &ReplacementStatus) -> Result<&'static str, String> {
    match oem_route(status)? {
        OemRoute::System => Ok("system"),
        OemRoute::Bridge => { validate_oem_bridge(install)?; Ok("bridge") }
    }
}

#[cfg(windows)]
pub fn launch_oem_task_manager(install: &std::path::Path) -> Result<OemHelperOutcome, String> {
    let status = crate::task_manager_replacement::get_replacement_status(&install.to_path_buf());
    match oem_route(&status)? {
        OemRoute::System => crate::taskmgr_oem_research::launch_system_task_manager()
            .map(|pid| OemHelperOutcome { route: "system", exit_code: None, pid: Some(pid) }),
        OemRoute::Bridge => launch_oem_via_bridge(install),
    }
}

pub fn launch_oem_via_bridge(install: &std::path::Path) -> Result<OemHelperOutcome, String> {
    validate_oem_bridge(install)?;
    spawn_and_wait_oem_helper(&install.join(BRIDGE_FILE_NAME))
}

fn validate_oem_bridge(install: &std::path::Path) -> Result<(), String> {
    let bridge = install.join(BRIDGE_FILE_NAME);
    if !bridge.is_file() {
        return Err(format!(
            "Cannot launch Windows Task Manager: the TaskManagerBridge helper {} is missing. Repair the per-machine installation.",
            bridge.display()
        ));
    }
    // The OEM helper inherits this process's token. Reuse the same
    // protected-install gate as the UAC toggle so an elevated Task can
    // never execute a user-replaceable sibling bridge elevated. A
    // non-elevated (developer) launch keeps the escape without admin rights.
    if oem_helper_requires_protected_install(current_process_elevated()) {
        crate::task_manager_replacement::validate_elevated_helper_path(install).map_err(
            |reason| {
                format!(
                    "Refusing to launch the OEM helper elevated from an unprotected or replaceable TaskManagerBridge.exe: {reason}. Run Task unelevated for the OEM escape, or repair the per-machine installation."
                )
            },
        )?;
    }
    Ok(())
}

#[cfg(windows)]
fn launch_elevated_helper(bridge: &std::path::Path, enable: bool) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::{
        Foundation::{CloseHandle, ERROR_CANCELLED, WAIT_OBJECT_0, WAIT_TIMEOUT},
        System::Threading::{GetExitCodeProcess, WaitForSingleObject},
        UI::{
            Shell::{ShellExecuteExW, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW},
            WindowsAndMessaging::SW_HIDE,
        },
    };

    fn wide(value: &std::ffi::OsStr) -> Vec<u16> {
        value.encode_wide().chain(Some(0)).collect()
    }

    let verb: Vec<u16> = "runas".encode_utf16().chain(Some(0)).collect();
    let file = wide(bridge.as_os_str());
    let parameters: Vec<u16> = format!("--set-ifeo-enabled={}", if enable { 1 } else { 0 })
        .encode_utf16()
        .chain(Some(0))
        .collect();
    let mut info: SHELLEXECUTEINFOW = unsafe { std::mem::zeroed() };
    info.cbSize = std::mem::size_of::<SHELLEXECUTEINFOW>() as u32;
    info.fMask = SEE_MASK_NOCLOSEPROCESS;
    info.lpVerb = verb.as_ptr();
    info.lpFile = file.as_ptr();
    info.lpParameters = parameters.as_ptr();
    info.nShow = SW_HIDE;

    if unsafe { ShellExecuteExW(&mut info) } == 0 {
        let error = std::io::Error::last_os_error();
        if error.raw_os_error() == Some(ERROR_CANCELLED as i32) {
            return Err(
                "Elevation was cancelled; Task Manager replacement was not changed.".to_string(),
            );
        }
        return Err(format!(
            "Windows could not start the elevated Task Manager replacement helper: {error}"
        ));
    }
    if info.hProcess.is_null() {
        return Err(
            "Windows started the elevated helper but supplied no completion handle; Task Manager replacement state is unconfirmed."
                .to_string(),
        );
    }

    let wait = unsafe { WaitForSingleObject(info.hProcess, 120_000) };
    if wait == WAIT_TIMEOUT {
        unsafe {
            let _ = CloseHandle(info.hProcess);
        }
        return Err(
            "The elevated helper did not finish within 120 seconds; Task Manager replacement state is unconfirmed."
                .to_string(),
        );
    }
    if wait != WAIT_OBJECT_0 {
        unsafe {
            let _ = CloseHandle(info.hProcess);
        }
        return Err(format!(
            "Waiting for the elevated helper failed (wait code {wait}); Task Manager replacement state is unconfirmed."
        ));
    }

    let mut exit_code: u32 = 0;
    let read_exit = unsafe { GetExitCodeProcess(info.hProcess, &mut exit_code) };
    unsafe {
        let _ = CloseHandle(info.hProcess);
    }
    if read_exit == 0 {
        return Err(
            "Cannot read the elevated helper exit code; Task Manager replacement state is unconfirmed."
                .to_string(),
        );
    }
    if exit_code != 0 {
        return Err(format!(
            "The elevated Task Manager replacement helper failed (exit code {exit_code})."
        ));
    }
    Ok(())
}

#[cfg(not(windows))]
fn launch_elevated_helper(_bridge: &std::path::Path, _enable: bool) -> Result<(), String> {
    Err("Changing machine-wide Task Manager replacement requires the Windows desktop build.".into())
}

#[cfg(windows)]
fn spawn_and_wait_oem_helper(bridge: &std::path::Path) -> Result<OemHelperOutcome, String> {
    use std::io::Read;
    use std::os::windows::process::CommandExt;
    use std::process::{Command, Stdio};
    use std::time::{Duration, Instant};
    use windows_sys::Win32::System::Threading::CREATE_NO_WINDOW;

    let mut child = Command::new(bridge)
        .arg("--open-oem")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map_err(|error| {
            format!(
                "Windows could not start the TaskManagerBridge OEM helper {}: {error}",
                bridge.display()
            )
        })?;

    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                let exit_code = status.code().unwrap_or(-1);
                if exit_code == 0 {
                    return Ok(OemHelperOutcome { route: "bridge", exit_code: Some(exit_code), pid: None });
                }
                let mut detail = String::new();
                if let Some(mut stderr) = child.stderr.take() {
                    let _ = stderr.read_to_string(&mut detail);
                }
                let detail = detail.trim();
                return Err(if detail.is_empty() {
                    format!(
                        "The TaskManagerBridge OEM helper failed (exit code {exit_code}); Windows Task Manager was not confirmed running."
                    )
                } else {
                    format!(
                        "The TaskManagerBridge OEM helper failed (exit code {exit_code}): {detail}"
                    )
                });
            }
            Ok(None) if Instant::now() >= deadline => {
                return Err(
                    "Timed out waiting for the TaskManagerBridge OEM helper; Windows Task Manager was not confirmed running."
                        .to_string(),
                );
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(25)),
            Err(error) => {
                return Err(format!(
                    "Cannot observe the TaskManagerBridge OEM helper: {error}"
                ));
            }
        }
    }
}

#[cfg(not(windows))]
fn spawn_and_wait_oem_helper(_bridge: &std::path::Path) -> Result<OemHelperOutcome, String> {
    Err("Windows Task Manager can only be launched by the Windows desktop build.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn raw_windows_access_denied_is_classified_for_elevation() {
        for message in [
            "Failed to open IFEO key: 5",
            "Set failed: 5",
            "Failed to create IFEO key (admin required): 5",
            "Access is denied.",
            "ERROR_ACCESS_DENIED",
            "The requested operation requires elevation",
            "0x80070005",
        ] {
            assert!(
                is_elevation_required_error(message),
                "must be treated as elevation required: {message}"
            );
        }
    }

    #[test]
    fn unrelated_numbers_and_foreign_states_are_not_elevation_errors() {
        for message in [
            "Failed to open IFEO key: 50",
            "Failed to open IFEO key: 500",
            "query data failed: 2",
            "Foreign Debugger value present. Refusing to mutate.",
            "Refusing machine-wide Task Manager interception from an unprotected install",
            "",
        ] {
            assert!(
                !is_elevation_required_error(message),
                "must not request elevation: {message}"
            );
        }
    }

    #[test]
    fn status_separates_owned_effective_broken_foreign_and_error() {
        let enabled = ReplacementStatus::Enabled {
            command: "\"C:\\Program Files\\Task\\TaskManagerBridge.exe\" --task-ifeo-bridge"
                .to_string(),
        };

        let healthy = describe_replacement_status(&enabled, true, true);
        assert!(healthy.enabled);
        assert!(healthy.effective);
        assert!(!healthy.broken);
        assert!(healthy.details.contains("Enabled"));

        let bridge_missing = describe_replacement_status(&enabled, true, false);
        assert!(bridge_missing.enabled);
        assert!(!bridge_missing.effective);
        assert!(bridge_missing.broken);
        assert!(bridge_missing.details.contains("TaskManagerBridge.exe"));
        assert!(bridge_missing.details.to_lowercase().contains("not effective"));

        let both_missing = describe_replacement_status(&enabled, false, false);
        assert!(both_missing.enabled);
        assert!(!both_missing.effective);
        assert!(both_missing.broken);
        assert!(both_missing.details.contains("Task.exe"));

        let disabled = describe_replacement_status(&ReplacementStatus::Disabled, false, false);
        assert!(!disabled.enabled);
        assert!(!disabled.effective);
        assert!(!disabled.broken);
        assert!(disabled.details.contains("default"));

        let foreign = describe_replacement_status(
            &ReplacementStatus::Foreign {
                current: "C:\\Other.exe".to_string(),
            },
            true,
            true,
        );
        assert!(!foreign.enabled);
        assert!(!foreign.effective);
        assert!(foreign.details.contains("Foreign"));

        let error = describe_replacement_status(&ReplacementStatus::Error("boom".into()), true, true);
        assert!(!error.enabled);
        assert!(error.broken);
        assert!(error.details.contains("boom"));
    }

    #[test]
    fn oem_helper_requires_protected_install_only_when_elevated_or_unknown() {
        assert!(oem_helper_requires_protected_install(Some(true)));
        assert!(oem_helper_requires_protected_install(None));
        assert!(!oem_helper_requires_protected_install(Some(false)));
        #[cfg(windows)]
        assert!(current_process_elevated().is_some());
    }

    #[test]
    fn oem_route_requires_no_helper_for_disabled_registry() {
        assert_eq!(oem_route(&ReplacementStatus::Disabled), Ok(OemRoute::System));
        assert_eq!(oem_route(&ReplacementStatus::Enabled { command: "owned".into() }), Ok(OemRoute::Bridge));
        assert!(oem_route(&ReplacementStatus::Foreign { current: "external".into() }).is_err());
        assert!(oem_route(&ReplacementStatus::Error("denied".into())).is_err());
        assert_eq!(oem_launch_eligibility(std::path::Path::new("nonexistent-install"), &ReplacementStatus::Disabled), Ok("system"));
        assert!(oem_launch_eligibility(std::path::Path::new("nonexistent-install"), &ReplacementStatus::Enabled { command: "owned".into() }).is_err());
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "opens Windows Task Manager on the local desktop"]
    fn live_direct_oem_launch() {
        let install = std::env::current_exe().unwrap().parent().unwrap().to_path_buf();
        assert_eq!(crate::task_manager_replacement::get_replacement_status(&install), ReplacementStatus::Disabled);
        let outcome = launch_oem_task_manager(&install).expect("verified ordinary Windows Task Manager launch");
        assert_eq!(outcome.route, "system");
        assert!(outcome.pid.is_some());
        assert_eq!(outcome.exit_code, None);
        eprintln!("Verified OEM process PID {}", outcome.pid.unwrap());
    }

    #[test]
    fn readiness_ack_accepts_only_the_exact_local_event_contract() {
        let valid = format!("{READY_EVENT_PREFIX}0123456789abcdef0123456789abcdef");
        assert!(is_valid_bridge_ready_event_name(&valid));

        for invalid in [
            String::new(),
            format!("{READY_EVENT_PREFIX}0123456789ABCDEF0123456789ABCDEF"),
            format!("{READY_EVENT_PREFIX}0123456789abcdef0123456789abcde"),
            format!("{READY_EVENT_PREFIX}0123456789abcdef0123456789abcdef0"),
            r"Global\TaskBridgeReady-0123456789abcdef0123456789abcdef".to_string(),
            r"Local\TaskBridgeReady0123456789abcdef0123456789abcdef".to_string(),
            r"Local/TaskBridgeReady-0123456789abcdef0123456789abcdef".to_string(),
            r"Local\TaskBridgeReady-0123456789abcdef0123456789abcdeg".to_string(),
        ] {
            assert!(
                !is_valid_bridge_ready_event_name(&invalid),
                "must reject readiness event name: {invalid}"
            );
        }
    }
}
