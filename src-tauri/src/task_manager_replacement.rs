//! Minimal, safe opt-in Task Manager replacement using IFEO Debugger.
//! Follows lane principles: read foreign status, never overwrite foreign,
//! restore only exactly owned values. Opt-in only via explicit UI toggle.
//! No machine mutation without user consent in UI.

use std::path::{Path, PathBuf};
use std::os::windows::fs::MetadataExt;
#[path = "task_ifeo_acl.rs"]
mod task_ifeo_acl;
use windows_sys::Win32::Foundation::{ERROR_FILE_NOT_FOUND, ERROR_SUCCESS};
use windows_sys::Win32::System::Registry::{
    HKEY, HKEY_LOCAL_MACHINE, KEY_QUERY_VALUE, KEY_SET_VALUE, KEY_WOW64_64KEY, KEY_WOW64_32KEY,
    REG_SZ, REG_DWORD, REG_OPTION_NON_VOLATILE, RegCloseKey, RegCreateKeyExW, RegOpenKeyExW, RegQueryValueExW, RegQueryInfoKeyW, RegSetValueExW, RegDeleteValueW,
};

const IFEO_KEY: &str = r"SOFTWARE\Microsoft\Windows NT\CurrentVersion\Image File Execution Options\taskmgr.exe";
const DEBUGGER_VALUE: &str = "Debugger";
const PROGRAM_FILES_KEY: &str = r"SOFTWARE\Microsoft\Windows\CurrentVersion";
const PROGRAM_FILES_VALUE: &str = "ProgramFilesDir";
const REPARSE_POINT_ATTRIBUTE: u32 = 0x0400;
/// Refuse an unreasonable IFEO command before allocating registry-controlled
/// memory or interpreting malformed UTF-16 as one of our debugger values.
const MAX_IFEO_DEBUGGER_BYTES: u32 = 32 * 1024;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ReplacementStatus {
    Disabled,
    Enabled { command: String },
    Foreign { current: String },
    Error(String),
}

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

fn open_key(access: u32) -> Result<Option<HKEY>, String> {
    open_key_view(access, KEY_WOW64_64KEY)
}

fn open_key_view(access: u32, view: u32) -> Result<Option<HKEY>, String> {
    unsafe {
        let mut key: HKEY = std::ptr::null_mut();
        let res = RegOpenKeyExW(
            HKEY_LOCAL_MACHINE,
            wide(IFEO_KEY).as_ptr(),
            0,
            access | view,
            &mut key,
        );
        if res == ERROR_FILE_NOT_FOUND {
            return Ok(None);
        }
        if res != ERROR_SUCCESS {
            return Err(format!("Failed to open IFEO key: {}", res));
        }
        Ok(Some(key))
    }
}

fn close_key(key: HKEY) {
    unsafe { RegCloseKey(key); }
}

/// Read the trusted per-machine installation root from HKLM rather than a
/// caller-controlled environment variable. IFEO applies machine-wide.
fn trusted_program_files() -> Result<PathBuf, String> {
    let mut key: HKEY = std::ptr::null_mut();
    let result = unsafe {
        RegOpenKeyExW(HKEY_LOCAL_MACHINE, wide(PROGRAM_FILES_KEY).as_ptr(),
            0, KEY_QUERY_VALUE | KEY_WOW64_64KEY, &mut key)
    };
    if result != ERROR_SUCCESS {
        return Err(format!("Cannot resolve machine Program Files location: {result}"));
    }
    let name = wide(PROGRAM_FILES_VALUE);
    let mut kind = 0u32;
    let mut len = 0u32;
    let query = unsafe {
        RegQueryValueExW(key, name.as_ptr(), std::ptr::null(), &mut kind,
            std::ptr::null_mut(), &mut len)
    };
    if query != ERROR_SUCCESS || kind != REG_SZ || len < 4 || len > 32_768 || len % 2 != 0 {
        close_key(key);
        return Err("Machine Program Files registry location is unavailable or malformed".into());
    }
    let mut bytes = vec![0u8; len as usize];
    let mut actual = len;
    let query = unsafe {
        RegQueryValueExW(key, name.as_ptr(), std::ptr::null(), &mut kind,
            bytes.as_mut_ptr(), &mut actual)
    };
    close_key(key);
    if query != ERROR_SUCCESS || kind != REG_SZ || actual < 4 ||
        actual as usize > bytes.len() || actual % 2 != 0 {
        return Err("Machine Program Files location changed while reading".into());
    }
    let units: Vec<u16> = bytes[..actual as usize].chunks_exact(2)
        .map(|pair| u16::from_le_bytes([pair[0], pair[1]])).collect();
    if units.last() != Some(&0) {
        return Err("Machine Program Files location is not terminated".into());
    }
    let path = String::from_utf16(&units[..units.len()-1])
        .map_err(|_| "Machine Program Files path is not valid UTF-16")?;
    if path.is_empty() {
        return Err("Machine Program Files location is empty".into());
    }
    Ok(PathBuf::from(path))
}

fn normalized_windows_path(path: &Path) -> String {
    let string = path.to_string_lossy().replace('/', "\\");
    string.trim_start_matches(r"\\?\").trim_end_matches('\\').to_ascii_lowercase()
}

fn is_strict_child(root: &Path, candidate: &Path) -> bool {
    let root = normalized_windows_path(root);
    let child = normalized_windows_path(candidate);
    child.starts_with(&format!("{root}\\"))
}

fn debugger_command(install_path: &Path) -> String {
    format!(r#""{}" --task-ifeo-bridge"#, install_path.join("TaskManagerBridge.exe").display())
}

/// Only adopt a precisely formed invocation targeting the same executable.
/// Windows paths ignore case and may use short/long aliases. Extra flags,
/// different programs, malformed quoting, and a literal %1 stay FOREIGN.
fn classify_debugger_value(value: String, install_path: &Path) -> ReplacementStatus {
    let foreign = || ReplacementStatus::Foreign { current: value.clone() };
    let Some(quoted_path) = value.strip_suffix(" --task-ifeo-bridge") else {
        return foreign();
    };
    let Some(path_text) = quoted_path.strip_prefix('"').and_then(|s| s.strip_suffix('"')) else {
        return foreign();
    };
    if path_text.is_empty() || path_text.ends_with('\\') ||
        path_text.ends_with('/') || path_text.contains('"') {
        return foreign();
    }
    let actual_path = Path::new(path_text);
    let expected_path = install_path.join("TaskManagerBridge.exe");
    let lexical_match = normalized_windows_path(actual_path)
        == normalized_windows_path(&expected_path);
    let resolved_match = || -> bool {
        let Ok(actual) = std::fs::canonicalize(actual_path) else { return false; };
        let Ok(expected) = std::fs::canonicalize(&expected_path) else { return false; };
        normalized_windows_path(&actual) == normalized_windows_path(&expected)
    };
    if lexical_match || resolved_match() {
        ReplacementStatus::Enabled { command: value }
    } else {
        foreign()
    }
}

/// Decode REG_SZ exactly, without lossy Unicode replacement, trimming, or
/// interior NUL acceptance. Errors never grant permission to mutate IFEO.
fn classify_raw_debugger_value(
    kind: u32,
    raw: &[u8],
    install_path: &Path,
) -> ReplacementStatus {
    if kind != REG_SZ {
        return ReplacementStatus::Foreign {
            current: format!("non-string (kind {kind})"),
        };
    }
    if raw.len() < 2 || raw.len() % 2 != 0 || raw.len() > MAX_IFEO_DEBUGGER_BYTES as usize {
        return ReplacementStatus::Error("malformed IFEO REG_SZ length".into());
    }
    let units: Vec<u16> = raw.chunks_exact(2)
        .map(|pair| u16::from_le_bytes([pair[0], pair[1]])).collect();
    if units.last() != Some(&0) || units[..units.len() - 1].contains(&0) {
        return ReplacementStatus::Error("invalid IFEO REG_SZ termination".into());
    }
    match String::from_utf16(&units[..units.len() - 1]) {
        Ok(value) => classify_debugger_value(value, install_path),
        Err(_) => ReplacementStatus::Error("invalid IFEO REG_SZ UTF-16".into()),
    }
}

/// Validate trusted NTFS ownership/DACL as well as canonical local paths.
/// Low-integrity/writable installed helpers may NEVER be executed via UAC.
fn validate_protected_binaries(
    install_path: &Path,
    required_binaries: &[&str],
) -> Result<(), String> {
    let refuse = || "Refusing machine-wide Task Manager interception from an unprotected, incomplete, or moved installation; install Task per-machine under Program Files first".to_string();
    let program_files = trusted_program_files()?;
    let official = std::fs::canonicalize(&program_files).map_err(|_| refuse())?;
    let installed = std::fs::canonicalize(install_path).map_err(|_| refuse())?;
    // Both the original spelling and the final target must be within the
    // trusted OS installation root, not a junction rooted elsewhere.
    if !is_strict_child(&program_files, install_path) ||
        !is_strict_child(&official, &installed) {
        return Err(refuse());
    }
    // A protected name does NOT prove protected ACLs. A writable Program Files
    // subdirectory allows a standard user to replace the machine-wide IFEO
    // debugger. Validate the actual owner and DACL of the root, all install
    // ancestors and both executables before any registry mutation.
    task_ifeo_acl::verify_protected_acl(&program_files)?;

    let mut ancestor = install_path.to_path_buf();
    while is_strict_child(&program_files, &ancestor) {
        let metadata = std::fs::symlink_metadata(&ancestor).map_err(|_| refuse())?;
        if !metadata.is_dir() || metadata.file_attributes() & REPARSE_POINT_ATTRIBUTE != 0 {
            return Err(refuse());
        }
        task_ifeo_acl::verify_protected_acl(&ancestor)?;
        ancestor = ancestor.parent().ok_or_else(refuse)?.to_path_buf();
    }
    if normalized_windows_path(&ancestor) != normalized_windows_path(&program_files) {
        return Err(refuse());
    }
    for binary in required_binaries {
        let file = install_path.join(binary);
        let metadata = std::fs::symlink_metadata(&file).map_err(|_| refuse())?;
        if !metadata.is_file() || metadata.file_attributes() & REPARSE_POINT_ATTRIBUTE != 0 {
            return Err(refuse());
        }
        let resolved = std::fs::canonicalize(&file).map_err(|_| refuse())?;
        let Some(parent) = resolved.parent() else { return Err(refuse()); };
        if normalized_windows_path(parent) != normalized_windows_path(&installed) {
            return Err(refuse());
        }
        task_ifeo_acl::verify_protected_acl(&file)?;
    }
    Ok(())
}

/// Required only when enabling machine-wide interception. Disabling an owned
/// IFEO registration does not impose this gate, so recovery still works even
/// if Task.exe or the installation has been damaged.
pub(crate) fn validate_protected_install(install_path: &Path) -> Result<(), String> {
    validate_protected_binaries(install_path, &["Task.exe", "TaskManagerBridge.exe"])
}

/// Before ever invoking ShellExecuteExW("runas") on a sibling bridge, prove
/// the executable cannot be replaced by an unprivileged user. This is separate
/// from disabling the registry value: a damaged/unprotected install should use
/// ownership-aware recovery, not elevate a potentially attacker-owned EXE.
pub(crate) fn validate_elevated_helper_path(install_path: &Path) -> Result<(), String> {
    validate_protected_binaries(install_path, &["TaskManagerBridge.exe"])
}

pub fn get_replacement_status(install_path: &PathBuf) -> ReplacementStatus {
    let read_view = |view| {
        let key = match open_key_view(KEY_QUERY_VALUE, view) {
            Ok(Some(k)) => k,
            Ok(None) => return ReplacementStatus::Disabled,
            Err(e) => return ReplacementStatus::Error(e),
        };
        // The UI and the mutation path deliberately share one strict parser.
        let status = read_debugger_under_key(key, install_path);
        close_key(key);
        status
    };
    combine_registry_views(read_view(KEY_WOW64_64KEY), read_view(KEY_WOW64_32KEY))
}

// The native 64-bit registration is the only one we own for mutation.
// Refuse conflicting or ambiguous alternate-view configurations.
fn combine_registry_views(native: ReplacementStatus, alternate: ReplacementStatus) -> ReplacementStatus {
    match (&native, &alternate) {
        (ReplacementStatus::Error(_), _) | (ReplacementStatus::Foreign { .. }, _) => native,
        (_, ReplacementStatus::Error(error)) => ReplacementStatus::Error(format!("Alternate IFEO view: {error}")),
        (_, ReplacementStatus::Foreign { current }) => ReplacementStatus::Foreign { current: format!("Alternate IFEO view: {current}") },
        (ReplacementStatus::Disabled, ReplacementStatus::Enabled { .. }) => ReplacementStatus::Foreign { current: "Task registration exists only in the alternate registry view; repair installation".into() },
        _ => native,
    }
}

#[cfg(test)]
#[test]
fn registry_views_never_authorize_ambiguous_launch() {
    let disabled = ReplacementStatus::Disabled;
    let owned = ReplacementStatus::Enabled { command: "owned".into() };
    let foreign = ReplacementStatus::Foreign { current: "filtered".into() };
    let error = ReplacementStatus::Error("access denied".into());
    assert_eq!(combine_registry_views(disabled.clone(), disabled.clone()), disabled);
    assert_eq!(combine_registry_views(owned.clone(), disabled.clone()), owned);
    assert_eq!(combine_registry_views(owned.clone(), owned.clone()), owned);
    assert!(matches!(combine_registry_views(disabled.clone(), owned.clone()), ReplacementStatus::Foreign { .. }));
    assert!(matches!(combine_registry_views(owned.clone(), foreign.clone()), ReplacementStatus::Foreign { .. }));
    assert!(matches!(combine_registry_views(disabled.clone(), error.clone()), ReplacementStatus::Error(_)));
    assert!(matches!(combine_registry_views(foreign, disabled), ReplacementStatus::Foreign { .. }));
}

fn filtered_configuration(key: HKEY) -> Result<bool, String> {
    let mut subkeys = 0u32;
    let result = unsafe { RegQueryInfoKeyW(key, std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null(), &mut subkeys,
        std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null_mut()) };
    if result != ERROR_SUCCESS { return Err(format!("Cannot inspect IFEO subkeys: {result}")); }
    if subkeys != 0 { return Ok(true); }
    let mut kind = 0;
    let mut value = 0u32;
    let mut size = 4u32;
    let result = unsafe { RegQueryValueExW(key, wide("UseFilter").as_ptr(), std::ptr::null(), &mut kind, (&mut value as *mut u32).cast(), &mut size) };
    match result {
        ERROR_FILE_NOT_FOUND => Ok(false),
        ERROR_SUCCESS => Ok(kind != REG_DWORD || size != 4 || value != 0),
        _ => Err(format!("Cannot inspect IFEO UseFilter: {result}")),
    }
}

fn read_debugger_under_key(key: HKEY, install_path: &PathBuf) -> ReplacementStatus {
    match filtered_configuration(key) {
        Ok(false) => {}
        Ok(true) => return ReplacementStatus::Foreign { current: "Filtered IFEO configuration or subkeys present; Task will not modify or bypass them".into() },
        Err(error) => return ReplacementStatus::Error(error),
    }
    let name = wide(DEBUGGER_VALUE);
    let mut kind: u32 = 0;
    let mut len: u32 = 0;
    unsafe {
        let res = RegQueryValueExW(key, name.as_ptr(), std::ptr::null(), &mut kind, std::ptr::null_mut(), &mut len);
        if res == ERROR_FILE_NOT_FOUND {
            return ReplacementStatus::Disabled;
        }
        if res != ERROR_SUCCESS {
            return ReplacementStatus::Error(format!("query meta failed: {}", res));
        }
    }

    // A large or malformed REG_SZ is not ours, and it must not be able to
    // exhaust process memory before an ownership decision.
    if kind == REG_SZ && (len < 2 || len % 2 != 0 || len > MAX_IFEO_DEBUGGER_BYTES) {
        return ReplacementStatus::Error("malformed IFEO REG_SZ length".into());
    }
    if kind != REG_SZ {
        return ReplacementStatus::Foreign {
            current: format!("non-string (kind {kind})"),
        };
    }
    let mut buf = vec![0u8; len as usize];
    let mut actual = len;
    let res = unsafe {
        RegQueryValueExW(
            key,
            name.as_ptr(),
            std::ptr::null(),
            &mut kind,
            buf.as_mut_ptr(),
            &mut actual,
        )
    };
    if res != ERROR_SUCCESS {
        return ReplacementStatus::Error(format!("query data failed: {}", res));
    }
    if actual > len {
        return ReplacementStatus::Error("IFEO REG_SZ grew while reading".into());
    }
    buf.truncate(actual as usize);

    classify_raw_debugger_value(kind, &buf, install_path)
}

pub fn set_replacement_enabled(install_path: &PathBuf, enable: bool) -> Result<(), String> {
    // Initial snapshot for early UI decisions (may be stale — we re-verify under handle)
    let pre = get_replacement_status(install_path);
    match &pre {
        ReplacementStatus::Foreign { .. } => {
            return Err("Foreign Debugger value present. Refusing to mutate.".into());
        }
        ReplacementStatus::Error(e) => {
            return Err(format!("Status error; refusing mutation: {}", e));
        }
        ReplacementStatus::Disabled if !enable => {
            return Ok(()); // idempotent no-op, no write
        }
        _ => {}
    }

    // This check is shared by the Tauri UI and elevated bridge helper.
    // Never enable a machine-wide debugger targeting missing or mutable
    // developer binaries. Disabling an already-owned key stays possible.
    if enable {
        validate_protected_install(install_path)?;
    }

    let key: HKEY = match open_key(KEY_QUERY_VALUE | KEY_SET_VALUE) {
        Ok(Some(k)) => k,
        Ok(None) if !enable => return Ok(()),
        Ok(None) => {
            if !enable {
                return Ok(());
            }
            let mut raw: HKEY = std::ptr::null_mut();
            let res = unsafe {
                RegCreateKeyExW(
                    HKEY_LOCAL_MACHINE,
                    wide(IFEO_KEY).as_ptr(),
                    0,
                    std::ptr::null_mut(),
                    REG_OPTION_NON_VOLATILE,
                    KEY_QUERY_VALUE | KEY_SET_VALUE | KEY_WOW64_64KEY,
                    std::ptr::null(),
                    &mut raw,
                    std::ptr::null_mut(),
                )
            };
            if res != ERROR_SUCCESS {
                return Err(format!("Failed to create IFEO key (admin required): {}", res));
            }
            raw
        }
        Err(e) => return Err(e),
    };

    // Re-read the actual live value under the handle we will mutate. This is the
    // ownership decision that matters. Stale pre-check is only for fast reject.
    let live = read_debugger_under_key(key, install_path);

    // Fail-closed for any non-owned or error state on BOTH directions.
    match &live {
        ReplacementStatus::Foreign { .. } => {
            close_key(key);
            return Err("Foreign Debugger value present under open handle. Refusing to mutate.".into());
        }
        ReplacementStatus::Error(e) => {
            close_key(key);
            return Err(format!("Error re-reading under handle; refusing: {}", e));
        }
        ReplacementStatus::Disabled if !enable => {
            close_key(key);
            return Ok(());
        }
        ReplacementStatus::Enabled { .. } if enable => {
            close_key(key);
            return Ok(()); // already resolves to our exact bridge+flag
        }
        _ => {}
    }

    let name = wide(DEBUGGER_VALUE);
    if enable {
        // Only reach here for Disabled -> enable, and live confirmed not foreign
        let cmd = debugger_command(install_path);
        let wide_cmd = wide(&cmd);
        let res = unsafe {
            RegSetValueExW(
                key,
                name.as_ptr(),
                0,
                REG_SZ,
                wide_cmd.as_ptr() as *const _,
                (wide_cmd.len() * 2) as u32,
            )
        };
        close_key(key);
        if res != ERROR_SUCCESS {
            return Err(format!("Set failed: {}", res));
        }
        Ok(())
    } else {
        // Only reach here when live is exactly our Enabled (or absent handled earlier)
        let res = unsafe { RegDeleteValueW(key, name.as_ptr()) };
        close_key(key);
        if res != ERROR_SUCCESS && res != ERROR_FILE_NOT_FOUND {
            return Err(format!("Delete failed: {}", res));
        }
        Ok(())
    }
}

// Elevation for HKLM IFEO is handled via explicit opt-in + elevated helper handoff (bridge --set-ifeo or runas).

#[cfg(test)]
mod installation_tests {
    use super::{classify_debugger_value, classify_raw_debugger_value,
        debugger_command, is_strict_child, MAX_IFEO_DEBUGGER_BYTES, REG_SZ,
        normalized_windows_path, trusted_program_files, validate_protected_install,
        validate_elevated_helper_path,
        ReplacementStatus};
    use std::path::{Path, PathBuf};

    #[test]
    fn protected_location_must_be_strict_child_not_lexical_prefix() {
        let root = Path::new(r"C:\Program Files");
        assert!(is_strict_child(root, Path::new(r"C:\Program Files\Task")));
        assert!(is_strict_child(root, Path::new(r"c:\program files\Task\bin")));
        assert!(!is_strict_child(root, root));
        assert!(!is_strict_child(root, Path::new(r"C:\Program Files Evil\Task")));
        assert!(!is_strict_child(root, Path::new(r"C:\Users\Developer\Task")));
    }

    #[test]
    fn extended_windows_paths_normalize_to_same_trusted_root() {
        assert_eq!(
            normalized_windows_path(Path::new(r"\\?\C:\Program Files\Task")),
            normalized_windows_path(Path::new(r"C:\Program Files\Task"))
        );
    }

    #[test]
    fn machine_program_files_root_is_absolute_and_exists() {
        let root = trusted_program_files().expect("Windows ProgramFilesDir registry value");
        assert!(root.is_absolute());
        assert!(root.is_dir());
    }

    #[test]
    fn development_checkout_cannot_be_registered_as_a_machine_debugger() {
        let development_path = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let result = validate_protected_install(&development_path);
        assert!(result.is_err(), "development checkout must not be IFEO target");
        assert!(validate_elevated_helper_path(&development_path).is_err(),
            "UAC must not launch a helper from a writable developer checkout");
    }

    #[test]
    fn debugger_value_classifies_case_variants_and_exact_command() {
        let location = Path::new(r"C:\Program Files\Task");
        let expected = debugger_command(location);
        assert!(matches!(
            classify_debugger_value(expected, location),
            ReplacementStatus::Enabled { .. }
        ));
        let equivalent = r#""c:\PROGRAM FILES\TASK\TASKMANAGERBRIDGE.EXE" --task-ifeo-bridge"#;
        assert!(matches!(
            classify_debugger_value(equivalent.to_string(), location),
            ReplacementStatus::Enabled { .. }
        ));
        let extended = r#""\\?\C:\Program Files\Task\TaskManagerBridge.exe" --task-ifeo-bridge"#;
        assert!(matches!(
            classify_debugger_value(extended.to_string(), location),
            ReplacementStatus::Enabled { .. }
        ));
    }

    #[test]
    fn debugger_value_never_adopts_foreign_or_malformed_commands() {
        let location = Path::new(r"C:\Program Files\Task");
        for value in [
            r#""C:\Program Files\Elsewhere\TaskManagerBridge.exe" --task-ifeo-bridge"#,
            r#""C:\Program Files\Task\TaskManagerBridge.exe" --task-ifeo-bridge %1"#,
            r#""C:\Program Files\Task\TaskManagerBridge.exe" --TASK-IFEO-BRIDGE"#,
            r#""C:\Program Files\Task\TaskManagerBridge.exe" --task-ifeo-bridge --extra"#,
            r#""C:\Program Files\Task\TaskManagerBridge.exe\" --task-ifeo-bridge"#,
            r#"C:\Program Files\Task\TaskManagerBridge.exe --task-ifeo-bridge"#,
            r#""C:\Program Files\Task\Other.exe" --task-ifeo-bridge"#,
        ] {
            assert!(
                matches!(
                    classify_debugger_value(value.to_string(), location),
                    ReplacementStatus::Foreign { .. }
                ),
                "must preserve foreign registry value: {value}"
            );
        }
    }

    fn reg_sz_bytes(value: &str) -> Vec<u8> {
        value.encode_utf16().chain(std::iter::once(0))
            .flat_map(u16::to_le_bytes)
            .collect()
    }

    #[test]
    fn ifeo_raw_value_accepts_only_exact_valid_utf16_command() {
        let install = Path::new(r"C:\Program Files\Task");
        let value = debugger_command(install);
        let valid = reg_sz_bytes(&value);
        assert!(matches!(
            classify_raw_debugger_value(REG_SZ, &valid, install),
            ReplacementStatus::Enabled { .. }
        ));
        // The previous lossy parser trimmed the value and could adopt a
        // registry command that was not actually written in canonical form.
        for padded in [format!(" {value}"), format!("{value} ")] {
            assert!(matches!(
                classify_raw_debugger_value(REG_SZ, &reg_sz_bytes(&padded), install),
                ReplacementStatus::Foreign { .. }
            ));
        }
        assert!(matches!(
            classify_raw_debugger_value(2, &valid, install),
            ReplacementStatus::Foreign { .. }
        ));
    }

    #[test]
    fn ifeo_raw_value_rejects_invalid_length_unicode_and_interior_null() {
        let install = Path::new(r"C:\Program Files\Task");
        let valid = reg_sz_bytes(&debugger_command(install));
        let mut odd = valid.clone();
        odd.pop();
        let mut unterminated = valid.clone();
        unterminated.truncate(unterminated.len() - 2);
        let mut interior_nul = reg_sz_bytes("part");
        interior_nul.extend_from_slice(&reg_sz_bytes("other"));
        let malformed_surrogate = [0x00u8, 0xD8, 0, 0];
        for bad in [
            &[][..],
            &odd[..],
            &unterminated[..],
            &interior_nul[..],
            &malformed_surrogate[..],
            &vec![0u8; MAX_IFEO_DEBUGGER_BYTES as usize + 2][..],
        ] {
            assert!(
                matches!(
                    classify_raw_debugger_value(REG_SZ, bad, install),
                    ReplacementStatus::Error(_)
                ),
                "malformed registry buffer must fail closed"
            );
        }
    }
}
// Fallback, bridge build, and OEM escape are implemented in the independent TaskManagerBridge binary and oem research module.
