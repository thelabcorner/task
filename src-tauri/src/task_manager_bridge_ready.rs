//! Pure, platform-independent readiness policy for the IFEO TaskManagerBridge.
//!
//! This module deliberately contains no Windows API calls so the bounded
//! decision logic can be unit-tested in isolation and the bridge still builds
//! on non-Windows targets.
//!
//! H0 (rejected): "the child process is still alive after a short sleep, so the
//! replacement is ready". That is falsified by a Task.exe that survives spawn
//! but never paints an interactive window (webview init hang, silent crash
//! before the renderer loop, or a zombie child). Process survival is evidence
//! that a process exists, not that the product is usable.
//!
//! H1 (accepted): readiness requires *both* (a) the child itself opened the
//! cryptographically random named event passed through `TASK_BRIDGE_READY_EVENT`
//! and signaled it after a usable native process snapshot was painted, and (b)
//! a visible top-level window owned by the child PID, whose executable path
//! matches the same installed Task.exe and answers `WM_NULL` within the bounded
//! timeout.
//! Receiving no event never counts as ready.
//!
//! The UI lane waits for a successful initial native snapshot, then signals
//! only after two animation frames so the content is actually painted.
//!
//! The falsifier test lives first in the `tests` module.

use sha2::{Digest, Sha256};
use std::time::Duration;

/// Environment variable carrying the per-launch ready-event name to Task.exe.
pub const READY_ENV_VAR: &str = "TASK_BRIDGE_READY_EVENT";

/// Named-event prefix. `Local\` keeps it inside the interactive session.
pub const READY_EVENT_PREFIX: &str = r"Local\TaskBridgeReady-";

/// Number of lowercase hex characters after the prefix (128 random bits).
pub const READY_EVENT_HEX_LEN: usize = 32;

/// Total bounded readiness deadline.
pub const READY_DEADLINE: Duration = Duration::from_secs(10);

/// Poll cadence while waiting for the frontend acknowledgement.
pub const READY_POLL_INTERVAL: Duration = Duration::from_millis(50);

/// Per-window `WM_NULL` responsiveness budget.
pub const RESPONSIVE_TIMEOUT_MS: u32 = 500;

/// Bound waiting for a same-install window that is still publishing its first
/// usable-UI heartbeat or recovering from renderer suspension.
pub const EXISTING_WINDOW_READY_DEADLINE: Duration = Duration::from_secs(10);
pub const WINDOW_READY_MAX_AGE_MS: u64 = 15_000;

/// Bound the time a concurrent bridge may wait for an earlier launch.
pub const LAUNCH_LOCK_TIMEOUT_MS: u32 = 12_000;
pub const LAUNCH_LOCK_PREFIX: &str = r"Local\TaskBridgeLaunch-";

/// Environment variable used to stop an OEM debug-bypass spawn loop.
pub const OEM_DEPTH_ENV_VAR: &str = "TASK_BRIDGE_OEM_DEPTH";

/// Maximum OEM launch depth. Depth 0 may launch; depth >= 1 refuses.
pub const OEM_MAX_DEPTH: u32 = 1;

fn is_lower_hex(byte: u8) -> bool {
    byte.is_ascii_digit() || matches!(byte, b'a'..=b'f')
}

/// Render 128 random bits as `Local\TaskBridgeReady-<32 lowercase hex>`.
pub fn encode_event_name(random: &[u8; 16]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut name = String::with_capacity(READY_EVENT_PREFIX.len() + READY_EVENT_HEX_LEN);
    name.push_str(READY_EVENT_PREFIX);
    for byte in random {
        name.push(HEX[(byte >> 4) as usize] as char);
        name.push(HEX[(byte & 0x0f) as usize] as char);
    }
    name
}

/// Check the shared protocol shape. Used by tests and defensive validation.
pub fn is_valid_ready_event_name(name: &str) -> bool {
    let Some(suffix) = name.strip_prefix(READY_EVENT_PREFIX) else {
        return false;
    };
    suffix.len() == READY_EVENT_HEX_LEN && suffix.bytes().all(is_lower_hex)
}

/// Normalize a native Windows path for comparison.
///
/// Strips verbatim (`\\?\`) prefixes, collapses `/` to `\`, removes trailing
/// separators except for a drive/UNC root, and lowercases ASCII. This is a
/// comparison helper, never a path used to open a file.
pub fn normalize_windows_path(raw: &str) -> String {
    let mut s = raw.trim().to_string();

    let bytes = s.as_bytes();
    if bytes.len() >= 8
        && bytes[..8].eq_ignore_ascii_case(br"\\?\UNC\")
        && s.is_char_boundary(8)
    {
        s = format!(r"\\{}", &s[8..]);
    } else if bytes.len() >= 4
        && bytes[..4].eq_ignore_ascii_case(br"\\?\")
        && s.is_char_boundary(4)
    {
        s = s[4..].to_string();
    }

    s = s.replace('/', "\\");
    while s.len() > 3 && s.ends_with('\\') {
        s.pop();
    }
    s.to_ascii_lowercase()
}

/// Case-insensitive comparison of two native Windows paths.
pub fn same_windows_path(a: &str, b: &str) -> bool {
    let left = normalize_windows_path(a);
    let right = normalize_windows_path(b);
    !left.is_empty() && left == right
}

/// Session-local, stable coordination name for one installed Task.exe path.
/// Use a digest of the normalized executable path so kernel-object names never
/// include unsafe path characters and distinct install directories do not mix.
pub fn launch_mutex_name(exe_path: &str) -> Option<String> {
    let normalized = normalize_windows_path(exe_path);
    if normalized.is_empty() {
        return None;
    }
    let digest = Sha256::digest(normalized.as_bytes());
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut name = String::with_capacity(LAUNCH_LOCK_PREFIX.len() + 32);
    name.push_str(LAUNCH_LOCK_PREFIX);
    for byte in digest.iter().take(16) {
        name.push(HEX[(byte >> 4) as usize] as char);
        name.push(HEX[(byte & 0x0f) as usize] as char);
    }
    Some(name)
}

fn has_windows_root(raw: &str) -> bool {
    let bytes = raw.as_bytes();
    let drive_absolute = bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && (bytes[2] == b'\\' || bytes[2] == b'/');
    let unc = bytes.len() >= 2 && bytes[0] == b'\\' && bytes[1] == b'\\';
    drive_absolute || unc
}

/// Validate the IFEO-forwarded original path without ever using it as an
/// execution target. The value is only accepted when it is an absolute path
/// whose final component is exactly `taskmgr.exe`.
pub fn is_plausible_ifeo_original(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.contains('\0') || trimmed.contains('"') {
        return false;
    }
    if trimmed.bytes().any(|byte| byte < 0x20) {
        return false;
    }
    if !has_windows_root(trimmed) {
        return false;
    }
    let file_name = trimmed
        .rsplit(['\\', '/'])
        .next()
        .unwrap_or_default();
    file_name.eq_ignore_ascii_case("taskmgr.exe")
}

/// Outcome of one bounded readiness evaluation.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Readiness {
    Pending,
    Ready,
    Failed(Failure),
}

/// Why the bridge stopped waiting.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Failure {
    /// The child exited or could no longer be monitored before readiness.
    ChildExited,
    /// The deadline elapsed with the child alive but not positively ready.
    TimedOut,
    /// The bridge could not safely contain or resume its newly created child.
    ProcessIsolationFailed,
}

/// Decide whether the bridged Task instance is ready.
///
/// `child_alive` is a liveness observation only. It never produces `Ready` by
/// itself; that is the H0 behavior this policy exists to replace.
pub fn evaluate_readiness(
    elapsed: Duration,
    deadline: Duration,
    child_alive: bool,
    ready_event_received: bool,
    responsive_window: bool,
) -> Readiness {
    if !child_alive {
        return Readiness::Failed(Failure::ChildExited);
    }
    if ready_event_received && responsive_window {
        return Readiness::Ready;
    }
    if elapsed >= deadline {
        return Readiness::Failed(Failure::TimedOut);
    }
    Readiness::Pending
}

/// Decide whether a responsive existing Task window is safe to reuse. A
/// missing, stale, or future heartbeat remains pending only while the bounded
/// grace period is open; a disappeared or identity-mismatched HWND fails closed.
pub fn evaluate_existing_window_readiness(
    elapsed: Duration,
    deadline: Duration,
    window_matches: bool,
    responsive_window: bool,
    fresh_marker: bool,
) -> Readiness {
    if !window_matches {
        return Readiness::Failed(Failure::ChildExited);
    }
    if elapsed >= deadline {
        return Readiness::Failed(Failure::TimedOut);
    }
    if responsive_window && fresh_marker {
        return Readiness::Ready;
    }
    Readiness::Pending
}

/// A HWND heartbeat is stored as a nonzero pointer-sized GetTickCount64 value.
/// Reject missing, future, or expired timestamps before reusing a window.
pub fn is_fresh_window_ready_timestamp(stored: usize, now_ms: u64) -> bool {
    let Some(recorded_ms) = u64::try_from(stored).ok() else {
        return false;
    };
    stored != 0 && now_ms >= recorded_ms && now_ms - recorded_ms <= WINDOW_READY_MAX_AGE_MS
}

/// Whether an OEM launch is allowed at the observed recursion depth.
pub fn oem_depth_allows_launch(depth: u32) -> bool {
    depth < OEM_MAX_DEPTH
}

/// Depth inherited by an OEM child, saturating instead of wrapping.
pub fn next_oem_depth(depth: u32) -> u32 {
    depth.saturating_add(1)
}

/// Parse the inherited depth; malformed or absent values are depth 0.
pub fn parse_oem_depth(raw: Option<&str>) -> u32 {
    raw.and_then(|value| value.trim().parse::<u32>().ok())
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    // Falsifier first: reproduce the H0 claim and show it can never be Ready.
    #[test]
    fn process_survival_alone_never_satisfies_readiness() {
        let early = evaluate_readiness(
            Duration::from_millis(1),
            READY_DEADLINE,
            true,
            false,
            false,
        );
        assert_eq!(early, Readiness::Pending, "alive child alone must be pending");

        let late = evaluate_readiness(
            READY_DEADLINE,
            READY_DEADLINE,
            true,
            false,
            false,
        );
        assert_eq!(
            late,
            Readiness::Failed(Failure::TimedOut),
            "alive child at deadline is a hang, not success"
        );
    }

    #[test]
    fn event_without_window_is_not_ready() {
        assert_eq!(
            evaluate_readiness(Duration::from_secs(4), READY_DEADLINE, true, true, false),
            Readiness::Pending
        );
        assert_eq!(
            evaluate_readiness(READY_DEADLINE, READY_DEADLINE, true, true, false),
            Readiness::Failed(Failure::TimedOut)
        );
    }

    #[test]
    fn window_without_event_is_not_ready() {
        assert_eq!(
            evaluate_readiness(Duration::from_secs(4), READY_DEADLINE, true, false, true),
            Readiness::Pending
        );
    }

    #[test]
    fn event_and_responsive_window_is_ready() {
        assert_eq!(
            evaluate_readiness(Duration::from_secs(1), READY_DEADLINE, true, true, true),
            Readiness::Ready
        );
    }

    #[test]
    fn existing_window_requires_responsiveness_and_fresh_marker() {
        assert_eq!(
            evaluate_existing_window_readiness(
                Duration::from_secs(1),
                EXISTING_WINDOW_READY_DEADLINE,
                true,
                true,
                true,
            ),
            Readiness::Ready
        );
        assert_eq!(
            evaluate_existing_window_readiness(
                Duration::from_secs(1),
                EXISTING_WINDOW_READY_DEADLINE,
                true,
                true,
                false,
            ),
            Readiness::Pending,
            "a stale marker must not authorize reuse"
        );
        assert_eq!(
            evaluate_existing_window_readiness(
                Duration::from_secs(1),
                EXISTING_WINDOW_READY_DEADLINE,
                true,
                false,
                true,
            ),
            Readiness::Pending,
            "a fresh heartbeat on an unresponsive window must not authorize reuse"
        );
    }

    #[test]
    fn existing_window_timeout_or_identity_change_fails_closed() {
        assert_eq!(
            evaluate_existing_window_readiness(
                EXISTING_WINDOW_READY_DEADLINE,
                EXISTING_WINDOW_READY_DEADLINE,
                true,
                true,
                false,
            ),
            Readiness::Failed(Failure::TimedOut)
        );
        assert_eq!(
            evaluate_existing_window_readiness(
                Duration::ZERO,
                EXISTING_WINDOW_READY_DEADLINE,
                false,
                true,
                true,
            ),
            Readiness::Failed(Failure::ChildExited)
        );
        assert_eq!(
            evaluate_existing_window_readiness(
                EXISTING_WINDOW_READY_DEADLINE,
                EXISTING_WINDOW_READY_DEADLINE,
                true,
                true,
                true,
            ),
            Readiness::Failed(Failure::TimedOut),
            "a heartbeat observed at the deadline must not extend the bounded wait"
        );
    }

    #[test]
    fn existing_window_heartbeat_expires_and_rejects_future_ticks() {
        let tick = 123_456u64;
        let stored = usize::try_from(tick).unwrap();
        assert!(is_fresh_window_ready_timestamp(stored, tick));
        assert!(is_fresh_window_ready_timestamp(
            stored,
            tick + WINDOW_READY_MAX_AGE_MS
        ));
        assert!(!is_fresh_window_ready_timestamp(
            stored,
            tick + WINDOW_READY_MAX_AGE_MS + 1
        ));
        assert!(!is_fresh_window_ready_timestamp(stored, tick - 1));
        assert!(!is_fresh_window_ready_timestamp(0, tick));
    }

    #[test]
    fn exited_child_fails_even_with_stale_signals() {
        assert_eq!(
            evaluate_readiness(Duration::from_secs(1), READY_DEADLINE, false, true, true),
            Readiness::Failed(Failure::ChildExited)
        );
    }

    #[test]
    fn event_name_is_prefixed_lowercase_hex() {
        let mut bytes = [0u8; 16];
        for (index, byte) in bytes.iter_mut().enumerate() {
            *byte = (index as u8) << 4 | (0x0a + index as u8);
        }
        let name = encode_event_name(&bytes);
        assert!(name.starts_with(READY_EVENT_PREFIX));
        let suffix = &name[READY_EVENT_PREFIX.len()..];
        assert_eq!(suffix.len(), READY_EVENT_HEX_LEN);
        assert!(suffix.bytes().all(is_lower_hex));
        assert!(is_valid_ready_event_name(&name));
    }

    #[test]
    fn event_name_rejects_uppercase_and_wrong_length() {
        assert!(!is_valid_ready_event_name(
            r"Local\TaskBridgeReady-0123456789abcdef0123456789ABCDEF"
        ));
        assert!(!is_valid_ready_event_name(
            r"Local\TaskBridgeReady-0123456789abcdef"
        ));
        assert!(!is_valid_ready_event_name(
            r"Global\TaskBridgeReady-0123456789abcdef0123456789abcdef"
        ));
    }

    #[test]
    fn all_zero_random_bits_render_32_zeroes() {
        let name = encode_event_name(&[0u8; 16]);
        assert_eq!(
            name,
            r"Local\TaskBridgeReady-00000000000000000000000000000000"
        );
        assert!(is_valid_ready_event_name(&name));
    }

    #[test]
    fn native_paths_normalize_verbatim_and_separators() {
        assert_eq!(
            normalize_windows_path(r"\\?\C:\Program Files\Task\Task.exe"),
            r"c:\program files\task\task.exe"
        );
        assert_eq!(
            normalize_windows_path("C:/Program Files/Task/Task.exe"),
            r"c:\program files\task\task.exe"
        );
        assert_eq!(
            normalize_windows_path(r"\\?\UNC\server\share\Task.exe"),
            r"\\server\share\task.exe"
        );
        assert_eq!(normalize_windows_path(r"C:\A\"), r"c:\a");
        assert_eq!(normalize_windows_path(r"C:\"), r"c:\");
    }

    #[test]
    fn native_path_comparison_is_case_insensitive() {
        assert!(same_windows_path(r"C:\A\Task.exe", r"c:\a\task.exe"));
        assert!(!same_windows_path(r"C:\A\Task.exe", r"C:\B\Task.exe"));
        assert!(!same_windows_path("", r"C:\A\Task.exe"));
    }

    #[test]
    fn launch_mutex_stably_identifies_one_install_not_other_folders() {
        let first = launch_mutex_name(r"C:\Program Files\Task\Task.exe").unwrap();
        assert!(first.starts_with(LAUNCH_LOCK_PREFIX));
        assert_eq!(first.len(), LAUNCH_LOCK_PREFIX.len() + 32);
        assert_eq!(
            Some(first.clone()),
            launch_mutex_name(r"\\?\c:/PROGRAM FILES/Task/TASK.EXE")
        );
        assert_ne!(
            Some(first),
            launch_mutex_name(r"C:\Program Files\OtherTask\Task.exe")
        );
        assert_eq!(launch_mutex_name(""), None);
    }

    #[test]
    fn ifeo_original_validation_requires_absolute_taskmgr() {
        assert!(is_plausible_ifeo_original(r"C:\Windows\System32\taskmgr.exe"));
        assert!(is_plausible_ifeo_original(
            r"C:\Windows\System32\TASKMGR.EXE"
        ));
        assert!(is_plausible_ifeo_original(r"\\server\share\taskmgr.exe"));

        assert!(!is_plausible_ifeo_original("taskmgr.exe"));
        assert!(!is_plausible_ifeo_original(r"C:\evil\notepad.exe"));
        assert!(!is_plausible_ifeo_original(r"C:\evil\taskmgr.exe.bak"));
        assert!(!is_plausible_ifeo_original(r#"C:\evil\"taskmgr.exe""#));
        assert!(!is_plausible_ifeo_original("C:\\evil\nnewline\\taskmgr.exe"));
        assert!(!is_plausible_ifeo_original(""));
    }

    #[test]
    fn oem_depth_guard_caps_recursion() {
        assert!(oem_depth_allows_launch(0));
        assert!(!oem_depth_allows_launch(1));
        assert!(!oem_depth_allows_launch(u32::MAX));

        assert_eq!(next_oem_depth(0), 1);
        assert_eq!(next_oem_depth(u32::MAX), u32::MAX);

        assert_eq!(parse_oem_depth(None), 0);
        assert_eq!(parse_oem_depth(Some("")), 0);
        assert_eq!(parse_oem_depth(Some(" 2 ")), 2);
        assert_eq!(parse_oem_depth(Some("not-a-number")), 0);
    }
}
