//! Native Windows startup sources and conservative source-aware mutations.
//! Runs only on explicit Startup workspace requests, never on the process sampler.
use crate::system_inventory::StartupEntry;
use serde::Deserialize;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartupChange {
    pub action: String,
    pub id: Option<String>,
    pub expected_command: Option<String>,
    pub expected_enabled: Option<bool>,
    pub name: Option<String>,
    pub command: Option<String>,
    pub target: Option<String>,
}

fn validate_text(s: &str, max: usize, field: &str) -> Result<(), String> {
    if s.trim().is_empty() || s.len() > max || s.chars().any(|c| c == '\0' || c.is_control()) {
        return Err(format!(
            "Invalid {field}: required, printable, maximum {max} bytes"
        ));
    }
    Ok(())
}
fn valid_name(s: &str) -> Result<(), String> {
    validate_text(s, 160, "startup name")?;
    if s.starts_with('!') || s.starts_with('*') {
        return Err("Reserved RunOnce startup name prefix".into());
    }
    Ok(())
}

#[cfg(windows)]
mod native {
    use super::*;
    use std::{
        collections::HashSet,
        ffi::OsStr,
        fs,
        os::windows::ffi::OsStrExt,
        path::{Path, PathBuf},
        ptr,
    };
    #[cfg(test)]
    use windows_sys::Win32::System::Registry::RegDeleteKeyW;
    use windows_sys::Win32::{
        Foundation::{CloseHandle, ERROR_NO_MORE_ITEMS, ERROR_SUCCESS},
        Security::{GetSidIdentifierAuthority, GetSidSubAuthority, GetSidSubAuthorityCount, GetTokenInformation, IsValidSid, TokenUser, TOKEN_QUERY, TOKEN_USER},
        System::Registry::{
            HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, HKEY_USERS, KEY_ENUMERATE_SUB_KEYS,
            KEY_QUERY_VALUE, KEY_SET_VALUE, KEY_WOW64_32KEY, KEY_WOW64_64KEY, REG_BINARY,
            REG_EXPAND_SZ, REG_OPTION_NON_VOLATILE, REG_SZ, RegCloseKey, RegCreateKeyExW,
            RegDeleteValueW, RegEnumKeyExW, RegEnumValueW, RegOpenKeyExW, RegQueryValueExW,
            RegSetValueExW,
        },
        System::Threading::{GetCurrentProcess, OpenProcessToken},
    };
    const RUN: &str = "Software\\Microsoft\\Windows\\CurrentVersion\\Run";
    const ONCE: &str = "Software\\Microsoft\\Windows\\CurrentVersion\\RunOnce";
    const POLICY_RUN: &str =
        "Software\\Microsoft\\Windows\\CurrentVersion\\Policies\\Explorer\\Run";
    const APPROVED: &str =
        "Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\";
    const MAX_VALUES: u32 = 4096;
    const MAX_PATHS: usize = 2048;
    // HKCU/HKU Software shares both WOW64 views; HKLM Software is
    // redirected except for its explicitly shared Policies subtree.
    fn registry_views(root: &str, path: &str) -> &'static [u32] {
        if root == "HKLM" && path != POLICY_RUN {
            &[KEY_WOW64_64KEY, KEY_WOW64_32KEY]
        } else {
            &[KEY_WOW64_64KEY]
        }
    }
    // Exact token SID identifies the HKCU alias in HKU. Never deduplicate
    // other user registrations merely because name and command match.
    fn current_user_sid() -> Option<String> {
        let mut token = ptr::null_mut();
        if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) } == 0 {
            return None;
        }
        let mut length = 0u32;
        unsafe { GetTokenInformation(token, TokenUser, ptr::null_mut(), 0, &mut length) };
        if length < std::mem::size_of::<TOKEN_USER>() as u32 || length > 4096 {
            unsafe { CloseHandle(token) };
            return None;
        }
        // Word-aligned allocation avoids casting an unaligned byte vector.
        let mut words = vec![0usize; (length as usize).div_ceil(std::mem::size_of::<usize>())];
        let ok = unsafe {
            GetTokenInformation(token, TokenUser, words.as_mut_ptr().cast(), length, &mut length)
        };
        unsafe { CloseHandle(token) };
        if ok == 0 { return None; }
        let sid = unsafe { (*(words.as_ptr() as *const TOKEN_USER)).User.Sid };
        if sid.is_null() || unsafe { IsValidSid(sid) } == 0 { return None; }
        let revision = unsafe { *(sid as *const u8) };
        let authority = unsafe { (*GetSidIdentifierAuthority(sid)).Value }
            .iter().fold(0u64, |value, part| (value << 8) | (*part as u64));
        let count = unsafe { *GetSidSubAuthorityCount(sid) } as usize;
        if count > 15 { return None; }
        let mut result = format!("S-{revision}-{authority}");
        for index in 0..count {
            result.push_str(&format!("-{}", unsafe { *GetSidSubAuthority(sid, index as u32) }));
        }
        Some(result)
    }
    fn wide(s: &str) -> Vec<u16> {
        OsStr::new(s).encode_wide().chain(Some(0)).collect()
    }
    struct Key(HKEY);
    impl Drop for Key {
        fn drop(&mut self) {
            unsafe {
                RegCloseKey(self.0);
            }
        }
    }
    fn open(hive: HKEY, path: &str, view: u32, access: u32) -> Result<Key, String> {
        let mut handle = ptr::null_mut();
        let rc = unsafe { RegOpenKeyExW(hive, wide(path).as_ptr(), 0, view | access, &mut handle) };
        if rc != ERROR_SUCCESS {
            return Err(format!("Registry access error {rc} ({path})"));
        }
        Ok(Key(handle))
    }
    fn create(hive: HKEY, path: &str, view: u32) -> Result<Key, String> {
        let mut handle = ptr::null_mut();
        let rc = unsafe {
            RegCreateKeyExW(
                hive,
                wide(path).as_ptr(),
                0,
                ptr::null(),
                REG_OPTION_NON_VOLATILE,
                KEY_QUERY_VALUE | KEY_SET_VALUE | view,
                ptr::null(),
                &mut handle,
                ptr::null_mut(),
            )
        };
        if rc != ERROR_SUCCESS {
            return Err(format!(
                "Cannot create registry key ({rc}): {path}. Elevated permissions may be required."
            ));
        }
        Ok(Key(handle))
    }
    fn enum_value_names(key: &Key) -> Vec<String> {
        let mut names = Vec::new();
        for index in 0..MAX_VALUES {
            let mut name = vec![0u16; 2048];
            let mut len = 2047u32;
            let rc = unsafe {
                RegEnumValueW(
                    key.0,
                    index,
                    name.as_mut_ptr(),
                    &mut len,
                    ptr::null(),
                    ptr::null_mut(),
                    ptr::null_mut(),
                    ptr::null_mut(),
                )
            };
            if rc == ERROR_NO_MORE_ITEMS {
                break;
            }
            if rc != ERROR_SUCCESS {
                continue;
            }
            if len == 0 {
                continue;
            }
            names.push(String::from_utf16_lossy(&name[..len as usize]));
        }
        names
    }
    fn raw_value(key: &Key, name: &str) -> Result<(u32, Vec<u8>), String> {
        let n = wide(name);
        let mut ty = 0u32;
        let mut len = 0u32;
        let rc = unsafe {
            RegQueryValueExW(
                key.0,
                n.as_ptr(),
                ptr::null(),
                &mut ty,
                ptr::null_mut(),
                &mut len,
            )
        };
        if rc != ERROR_SUCCESS {
            return Err(format!("Cannot read startup registry value ({rc})"));
        }
        if len > 16384 {
            return Err("Startup value exceeds 16 KiB security limit".into());
        }
        let mut bytes = vec![0u8; len as usize];
        let rc = unsafe {
            RegQueryValueExW(
                key.0,
                n.as_ptr(),
                ptr::null(),
                &mut ty,
                bytes.as_mut_ptr(),
                &mut len,
            )
        };
        if rc != ERROR_SUCCESS {
            return Err(format!("Startup value changed during read ({rc})"));
        }
        bytes.truncate(len as usize);
        Ok((ty, bytes))
    }
    fn text_value(kind: u32, raw: &[u8]) -> Option<String> {
        if kind != REG_SZ && kind != REG_EXPAND_SZ || !raw.len().is_multiple_of(2) {
            return None;
        }
        let words = raw
            .as_chunks::<2>()
            .0
            .iter()
            .map(|b| u16::from_le_bytes([b[0], b[1]]))
            .collect::<Vec<_>>();
        let end = words.iter().position(|c| *c == 0).unwrap_or(words.len());
        if end > 4096 {
            return None;
        }
        Some(String::from_utf16_lossy(&words[..end]))
    }
    fn set_raw(key: &Key, name: &str, kind: u32, bytes: &[u8]) -> Result<(), String> {
        let rc = unsafe {
            RegSetValueExW(
                key.0,
                wide(name).as_ptr(),
                0,
                kind,
                bytes.as_ptr(),
                bytes.len() as u32,
            )
        };
        if rc != ERROR_SUCCESS {
            return Err(format!(
                "Cannot write startup registry value ({rc}); elevation or policy may prevent changes."
            ));
        }
        Ok(())
    }
    fn remove_raw(key: &Key, name: &str) -> Result<(), String> {
        let rc = unsafe { RegDeleteValueW(key.0, wide(name).as_ptr()) };
        if rc != ERROR_SUCCESS {
            return Err(format!("Cannot remove startup value ({rc})"));
        }
        Ok(())
    }
    fn text_bytes(command: &str) -> Vec<u8> {
        wide(command)
            .into_iter()
            .flat_map(u16::to_le_bytes)
            .collect()
    }
    /// Binary StartupApproved representation (Windows Task Manager convention).
    /// Windows FILETIME is 100ns ticks since 1601-01-01; a disabled item gets
    /// a current timestamp, an enabled one clears it. Keep any trailing bytes.
    fn approval_bytes(previous: Option<Vec<u8>>, enabled: bool) -> Vec<u8> {
        use std::time::{SystemTime, UNIX_EPOCH};
        let mut data = previous
            .filter(|bytes| bytes.len() >= 12)
            .unwrap_or_else(|| vec![0u8; 12]);
        data[0] = if enabled { 2 } else { 3 };
        data[1..4].fill(0);
        let stamp = if enabled {
            0
        } else {
            let micros = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_micros() as u64;
            micros
                .saturating_mul(10)
                .saturating_add(116_444_736_000_000_000)
        };
        data[4..12].copy_from_slice(&stamp.to_le_bytes());
        data
    }
    #[derive(Clone)]
    struct RegistryLocation {
        hive: HKEY,
        root: String,
        path: String,
        view: u32,
        mutable: bool,
        account: String,
    }
    impl RegistryLocation {
        fn id(&self, name: &str) -> String {
            format!(
                "registry|{}|{}|{}|{}",
                self.root, self.view, self.path, name
            )
        }
        fn approved_path(&self) -> String {
            let is_once = self.path.ends_with("RunOnce");
            let category = if is_once {
                "RunOnce"
            } else if self.view == KEY_WOW64_32KEY {
                "Run32"
            } else {
                "Run"
            };
            // The StartupApproved registry is undocumented. Never invent status
            // for RunOnce: it remains enabled unless Windows explicitly says otherwise.
            let prefix = self
                .path
                .strip_suffix(RUN)
                .or_else(|| self.path.strip_suffix(ONCE))
                .unwrap_or("");
            format!("{prefix}{APPROVED}{category}")
        }
        fn approved(&self, name: &str) -> Option<bool> {
            let key = open(self.hive, &self.approved_path(), self.view, KEY_QUERY_VALUE).ok()?;
            let (ty, data) = raw_value(&key, name).ok()?;
            if ty != REG_BINARY || data.is_empty() {
                return None;
            }
            match data[0] {
                2 => Some(true),
                3 => Some(false),
                _ => None,
            }
        }
    }
    fn registry_locations() -> Vec<RegistryLocation> {
        let mut locations = Vec::new();
        for (root, hive, mutable, account) in [
            ("HKCU", HKEY_CURRENT_USER, true, "Current user"),
            ("HKLM", HKEY_LOCAL_MACHINE, true, "All users"),
        ] {
            for path in [RUN, ONCE, POLICY_RUN] {
                for &view in registry_views(root, path) {
                    locations.push(RegistryLocation {
                        hive,
                        root: root.into(),
                        path: path.into(),
                        view,
                        mutable: mutable && path != POLICY_RUN,
                        account: account.into(),
                    });
                }
            }
        }
        // Enumerate loaded user hives in addition to HKCU. Entries belonging
        // to another user's hive are visible but never made writable here.
        let current_sid = current_user_sid();
        if let Ok(hku) = open(HKEY_USERS, "", 0, KEY_ENUMERATE_SUB_KEYS) {
            for index in 0..256u32 {
                let mut chars = vec![0u16; 256];
                let mut len = 255u32;
                let rc = unsafe {
                    RegEnumKeyExW(
                        hku.0,
                        index,
                        chars.as_mut_ptr(),
                        &mut len,
                        ptr::null(),
                        ptr::null_mut(),
                        ptr::null_mut(),
                        ptr::null_mut(),
                    )
                };
                if rc == ERROR_NO_MORE_ITEMS {
                    break;
                }
                if rc != ERROR_SUCCESS {
                    continue;
                }
                let sid = String::from_utf16_lossy(&chars[..len as usize]);
                if !sid.starts_with("S-1-5-21-") || sid.ends_with("_Classes") {
                    continue;
                }
                if current_sid.as_deref() == Some(sid.as_str()) {
                    continue;
                }
                for suffix in [RUN, ONCE, POLICY_RUN] {
                    for &view in registry_views("HKU", suffix) {
                        locations.push(RegistryLocation {
                            hive: HKEY_USERS,
                            root: "HKU".into(),
                            path: format!("{sid}\\{suffix}"),
                            view,
                            mutable: false,
                            account: sid.clone(),
                        });
                    }
                }
            }
        }
        locations
    }
    fn collect_registry() -> Vec<StartupEntry> {
        let mut rows = Vec::new();
        for loc in registry_locations() {
            let Ok(key) = open(loc.hive, &loc.path, loc.view, KEY_QUERY_VALUE) else {
                continue;
            };
            for name in enum_value_names(&key) {
                let Ok((kind, data)) = raw_value(&key, &name) else {
                    continue;
                };
                let Some(command) = text_value(kind, &data) else {
                    continue;
                };
                if command.len() > 4096 {
                    continue;
                }
                let policy =
                    loc.path == POLICY_RUN || loc.path.ends_with(&format!("\\{POLICY_RUN}"));
                let approved = if policy { None } else { loc.approved(&name) };
                let once = loc.path.ends_with("RunOnce");
                let toggle = loc.mutable && !once && !policy;
                rows.push(StartupEntry {
                    id: loc.id(&name),
                    name,
                    command,
                    location: format!("{}\\{}", loc.root, loc.path),
                    user: loc.account.clone(),
                    source_kind: "registry".into(),
                    enabled: approved.unwrap_or(true),
                    status_known: !once || approved.is_some(),
                    can_edit: loc.mutable,
                    can_delete: loc.mutable,
                    can_toggle: toggle,
                    detail: if policy {
                        "Policy-enforced startup"
                    } else if loc.root != "HKLM" {
                        "Shared 32/64-bit view"
                    } else if once && loc.view == KEY_WOW64_32KEY {
                        "RunOnce · 32-bit"
                    } else if once {
                        "RunOnce · 64-bit"
                    } else if loc.view == KEY_WOW64_32KEY {
                        "Run · 32-bit"
                    } else {
                        "Run · 64-bit"
                    }
                    .into(),
                });
            }
        }
        rows
    }
    fn startup_folders() -> Vec<(PathBuf, bool, String)> {
        let mut dirs = Vec::new();
        if let Some(appdata) = std::env::var_os("APPDATA") {
            dirs.push((
                PathBuf::from(appdata).join("Microsoft\\Windows\\Start Menu\\Programs\\Startup"),
                true,
                "Current user".into(),
            ));
        }
        if let Some(programdata) = std::env::var_os("PROGRAMDATA") {
            dirs.push((
                PathBuf::from(programdata)
                    .join("Microsoft\\Windows\\Start Menu\\Programs\\Startup"),
                true,
                "All users".into(),
            ));
        }
        // Other local profiles are best-effort and are read-only. The current
        // user's folder is already included above; identity dedupe handles it.
        if let Some(systemdrive) = std::env::var_os("SystemDrive") {
            let profiles = PathBuf::from(systemdrive).join("Users");
            if let Ok(items) = fs::read_dir(profiles) {
                for item in items.flatten().take(128) {
                    if !item
                        .file_type()
                        .map(|t| t.is_dir() && !t.is_symlink())
                        .unwrap_or(false)
                    {
                        continue;
                    }
                    let path = item.path().join(
                        "AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Startup",
                    );
                    if path.is_dir() {
                        dirs.push((path, false, item.file_name().to_string_lossy().into_owned()));
                    }
                }
            }
        }
        let mut seen = HashSet::new();
        dirs.into_iter()
            .filter(|(p, _, _)| seen.insert(p.to_string_lossy().to_lowercase()))
            .collect()
    }
    fn is_supported_link(path: &Path) -> bool {
        let name = path
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .to_ascii_lowercase();
        name.ends_with(".lnk")
            || name.ends_with(".url")
            || name.ends_with(".lnk.task-disabled")
            || name.ends_with(".url.task-disabled")
    }
    fn folder_approval(account: &str, filename: &str) -> Option<bool> {
        let hive = if account == "All users" {
            HKEY_LOCAL_MACHINE
        } else {
            HKEY_CURRENT_USER
        };
        let key = open(
            hive,
            &format!("{APPROVED}StartupFolder"),
            KEY_WOW64_64KEY,
            KEY_QUERY_VALUE,
        )
        .ok()?;
        let (ty, data) = raw_value(&key, filename).ok()?;
        if ty != REG_BINARY {
            return None;
        }
        match data.first().copied() {
            Some(2) => Some(true),
            Some(3) => Some(false),
            _ => None,
        }
    }
    fn collect_folders() -> Vec<StartupEntry> {
        let mut rows = Vec::new();
        for (folder, mutable, account) in startup_folders() {
            let Ok(entries) = fs::read_dir(&folder) else {
                continue;
            };
            for result in entries.take(MAX_PATHS).flatten() {
                let path = result.path();
                let Ok(file_type) = result.file_type() else {
                    continue;
                };
                if !file_type.is_file() && !file_type.is_symlink() || !is_supported_link(&path) {
                    continue;
                }
                let filename = result.file_name().to_string_lossy().into_owned();
                let disabled = filename.to_ascii_lowercase().ends_with(".task-disabled");
                let display = filename.strip_suffix(".task-disabled").unwrap_or(&filename);
                let name = display
                    .trim_end_matches(".lnk")
                    .trim_end_matches(".url")
                    .to_string();
                let approved = if mutable {
                    folder_approval(&account, display)
                } else {
                    None
                };
                rows.push(StartupEntry {
                    id: format!("folder|{}", path.display()),
                    name,
                    // An .lnk is a binary shell link, NOT an executable command.
                    command: path.to_string_lossy().into_owned(),
                    location: folder.to_string_lossy().into_owned(),
                    user: account.clone(),
                    source_kind: "folder".into(),
                    enabled: !disabled && approved.unwrap_or(true),
                    status_known: true,
                    can_edit: false,
                    can_delete: mutable,
                    can_toggle: mutable,
                    detail: if disabled {
                        "Paused link"
                    } else {
                        "Startup shortcut"
                    }
                    .into(),
                });
            }
        }
        rows
    }
    pub(crate) fn scheduled_list() -> Result<Vec<StartupEntry>, String> {
        // Native Task Scheduler 2.0 COM, scoped to the blocking inventory lane:
        // no PowerShell startup, console creation, script parsing or pipe reader.
        crate::startup_scheduler::enumerate()
    }
    fn packaged_startup() -> Vec<StartupEntry> {
        let mut rows = Vec::new();
        // These records are Windows package startup registration identifiers.
        // Their executable/arguments are NOT reconstructable from this metadata.
        for (label, hive, account) in [
            ("HKCU", HKEY_CURRENT_USER, "Current user"),
            ("HKLM", HKEY_LOCAL_MACHINE, "All users"),
        ] {
            let path = format!("{APPROVED}StartupTask");
            let Ok(key) = open(hive, &path, KEY_WOW64_64KEY, KEY_QUERY_VALUE) else {
                continue;
            };
            for name in enum_value_names(&key) {
                let Ok((kind, data)) = raw_value(&key, &name) else {
                    continue;
                };
                if kind != REG_BINARY {
                    continue;
                }
                let state = match data.first().copied() {
                    Some(2) => Some(true),
                    Some(3) => Some(false),
                    _ => None,
                };
                rows.push(StartupEntry {
                    id: format!("packaged|{label}|{name}"),
                    name,
                    command: String::new(),
                    location: format!("{label}\\{path}"),
                    user: account.into(),
                    source_kind: "packaged".into(),
                    enabled: state.unwrap_or(false),
                    status_known: state.is_some(),
                    can_edit: false,
                    can_delete: false,
                    can_toggle: false,
                    detail: "Packaged app · managed by Windows".into(),
                });
            }
        }
        rows
    }
    #[derive(Deserialize)]
    #[allow(non_snake_case)]
    struct RawStartup {
        Name: Option<String>,
        Command: Option<String>,
        Location: Option<String>,
        User: Option<String>,
    }
    fn wmi_matches_native_folder(existing: &[StartupEntry], location: &str, name: &str) -> bool {
        let scope = if location.eq_ignore_ascii_case("Startup") {
            "Current user"
        } else if location.eq_ignore_ascii_case("Common Startup") {
            "All users"
        } else {
            return false;
        };
        existing.iter().any(|entry| {
            entry.source_kind == "folder"
                && entry.user == scope
                && entry.name.eq_ignore_ascii_case(name)
        })
    }
    fn canonical_wmi_location(location: &str, current_sid: Option<&str>) -> String {
        let upper = location.replace('/', "\\").to_ascii_uppercase();
        if let Some(remainder) = upper.strip_prefix("HKU\\.DEFAULT\\") {
            return format!("HKU\\S-1-5-18\\{remainder}");
        }
        if let Some(sid) = current_sid {
            let prefix = format!("HKU\\{}\\", sid.to_ascii_uppercase());
            if let Some(remainder) = upper.strip_prefix(&prefix) {
                return format!("HKCU\\{remainder}");
            }
        }
        upper
    }
    fn wmi_fallback(existing: &[StartupEntry]) -> Result<Vec<StartupEntry>, String> {
        let current_sid = current_user_sid();
        // Exact registration identity reconciliation is O(n + m), rather
        // than repeatedly scanning the entire registry/folder inventory for
        // every supplemental WMI record. Preserve independent user hives.
        let native_keys: HashSet<(String, String, String)> = existing.iter()
            .map(|entry| (
                canonical_wmi_location(&entry.location, current_sid.as_deref()),
                entry.name.to_ascii_lowercase(),
                entry.command.to_ascii_lowercase(),
            ))
            .collect();
        // WMI exposes HKCU registrations under HKU\<current token SID>.
        // Compare exact source locations rather than globally suppressing
        // the same program from independent users or registration mechanisms.
        let wmi = wmi::WMIConnection::new().map_err(|e| format!("WMI unavailable: {e}"))?;
        let mut raw = wmi
            .raw_query::<RawStartup>(
                "SELECT Name, Command, Location, User FROM Win32_StartupCommand",
            )
            .map_err(|e| format!("WMI startup discovery unavailable: {e}"))?;
        // Prefer the explicit SYSTEM SID over its .DEFAULT alias when both
        // report one entry. Other account order is immaterial.
        raw.sort_unstable_by_key(|record| record.Location.as_deref().is_some_and(
            |location| location.get(..13).is_some_and(
                |prefix| prefix.eq_ignore_ascii_case("HKU\\.DEFAULT\\")
            )
        ));
        let mut seen = HashSet::new();
        Ok(raw
            .into_iter()
            .take(4096)
            .filter_map(|record| {
                let name = record.Name.unwrap_or_default();
                let command = record.Command.unwrap_or_default();
                let location = record.Location.unwrap_or_default();
                let user = record.User.unwrap_or_default();
                if name.is_empty() || name.len() > 192 || command.len() > 4096 {
                    return None;
                }
                // WMI emits abstract folder locations and target commands
                // rather than the concrete registered shortcut identity.
                if wmi_matches_native_folder(existing, &location, &name) {
                    return None;
                }
                let source = canonical_wmi_location(&location, current_sid.as_deref());
                let key = (source, name.to_ascii_lowercase(), command.to_ascii_lowercase());
                if native_keys.contains(&key) || !seen.insert(key) {
                    return None;
                }
                Some(StartupEntry {
                    id: format!("wmi|{name}|{location}|{user}|{command}"),
                    name,
                    command,
                    location,
                    user,
                    source_kind: "other".into(),
                    enabled: false,
                    status_known: false,
                    can_edit: false,
                    can_delete: false,
                    can_toggle: false,
                    detail: "Additional Windows WMI discovery".into(),
                })
            })
            .collect())
    }
    pub fn enumerate_with_warnings() -> (Vec<StartupEntry>, Vec<String>) {
        let mut warnings = Vec::new();
        let mut rows = collect_registry();
        rows.extend(collect_folders());
        match scheduled_list() {
            Ok(tasks) => rows.extend(tasks),
            Err(error) => warnings.push(error),
        }
        rows.extend(packaged_startup());
        match wmi_fallback(&rows) {
            Ok(other) => rows.extend(other),
            Err(error) => warnings.push(error),
        }
        rows.sort_unstable_by(|a, b| {
            a.name
                .to_lowercase()
                .cmp(&b.name.to_lowercase())
                .then_with(|| a.id.cmp(&b.id))
        });
        (rows, warnings)
    }
    #[cfg(test)]
    pub fn enumerate() -> Vec<StartupEntry> {
        enumerate_with_warnings().0
    }
    fn registry_change(
        row: &StartupEntry,
        action: &str,
        new_name: Option<String>,
        new_command: Option<String>,
        enabled: Option<bool>,
    ) -> Result<(), String> {
        let loc = registry_locations()
            .into_iter()
            .find(|loc| loc.mutable && loc.id(&row.name) == row.id)
            .ok_or("Registry location is not editable for this account")?;
        let key = open(
            loc.hive,
            &loc.path,
            loc.view,
            KEY_QUERY_VALUE | KEY_SET_VALUE,
        )?;
        let (kind, raw) = raw_value(&key, &row.name)?;
        if loc.path.ends_with("Run") && loc.approved(&row.name).unwrap_or(true) != row.enabled {
            return Err("Windows changed this startup state; refresh first".into());
        }
        if text_value(kind, &raw).as_deref() != Some(&row.command) {
            return Err("Startup entry changed externally; refresh first".into());
        }
        match action {
            "delete" => {
                remove_raw(&key, &row.name)?;
                // Best-effort stale StartupApproved cleanup. A deleted Run value
                // never runs even when the Windows state record is unavailable.
                if loc.path.ends_with("Run")
                    && let Ok(approved) =
                        open(loc.hive, &loc.approved_path(), loc.view, KEY_SET_VALUE)
                {
                    let _ = remove_raw(&approved, &row.name);
                }
                Ok(())
            }
            "update" => {
                let name = new_name.ok_or("Missing name")?;
                let command = new_command.ok_or("Missing command")?;
                valid_name(&name)?;
                validate_text(&command, 4096, "startup command")?;
                if name != row.name {
                    if raw_value(&key, &name).is_ok() {
                        return Err("A startup entry with this name already exists".into());
                    }
                    let approved = if loc.path.ends_with("Run") {
                        open(
                            loc.hive,
                            &loc.approved_path(),
                            loc.view,
                            KEY_QUERY_VALUE | KEY_SET_VALUE,
                        )
                        .ok()
                    } else {
                        None
                    };
                    let old_state = approved
                        .as_ref()
                        .and_then(|key| raw_value(key, &row.name).ok());
                    if let (Some(key), Some(_)) = (&approved, &old_state)
                        && raw_value(key, &name).is_ok()
                    {
                        return Err(
                            "The new name already has a Windows startup-state record".into()
                        );
                    }
                    // Preserve the exact original registry value kind, with
                    // rollback if the second leg of a rename cannot commit.
                    set_raw(&key, &name, kind, &text_bytes(&command))?;
                    if let (Some(approved), Some((state_kind, raw_state))) = (&approved, &old_state)
                        && let Err(error) = set_raw(approved, &name, *state_kind, raw_state)
                    {
                        let _ = remove_raw(&key, &name);
                        return Err(error);
                    }
                    if let Err(error) = remove_raw(&key, &row.name) {
                        let _ = remove_raw(&key, &name);
                        if let (Some(approved), Some(_)) = (&approved, &old_state) {
                            let _ = remove_raw(approved, &name);
                        }
                        return Err(error);
                    }
                    if let (Some(approved), Some(_)) = (&approved, &old_state) {
                        let _ = remove_raw(approved, &row.name);
                    }
                } else {
                    set_raw(&key, &name, kind, &text_bytes(&command))?;
                }
                Ok(())
            }
            "toggle" => {
                if !row.can_toggle {
                    return Err("This startup source cannot be toggled".into());
                }
                let enabled = enabled.ok_or("Missing desired state")?;
                let approved = create(loc.hive, &loc.approved_path(), loc.view)?;
                // Windows-compatible StartupApproved Run/Run32 state:
                // 02 enabled, 03 disabled. We never infer a logon execution.
                let previous = raw_value(&approved, &row.name)
                    .ok()
                    .filter(|(ty, _)| *ty == REG_BINARY)
                    .map(|(_, bytes)| bytes);
                set_raw(
                    &approved,
                    &row.name,
                    REG_BINARY,
                    &approval_bytes(previous, enabled),
                )
            }
            _ => Err("Unsupported registry action".into()),
        }
    }
    fn folder_change(
        row: &StartupEntry,
        action: &str,
        enabled: Option<bool>,
    ) -> Result<(), String> {
        if !row.can_delete {
            return Err("Folder belongs to another account".into());
        }
        let path = PathBuf::from(
            row.id
                .strip_prefix("folder|")
                .ok_or("Bad folder identity")?,
        );
        if !startup_folders()
            .into_iter()
            .filter(|(_, mutable, _)| *mutable)
            .any(|(dir, _, _)| path.parent() == Some(dir.as_path()))
            || !is_supported_link(&path)
        {
            return Err("Refusing changes outside managed Startup folders".into());
        }
        if !path.exists() {
            return Err("Startup shortcut changed; refresh first".into());
        }
        let filename = path.file_name().unwrap_or_default().to_string_lossy();
        let legacy = filename.to_ascii_lowercase().ends_with(".task-disabled");
        let from_os = !legacy && folder_approval(&row.user, &filename).unwrap_or(true);
        if from_os != row.enabled {
            return Err("Windows changed the startup shortcut state; refresh first".into());
        }
        match action {
            "delete"=>fs::remove_file(path).map_err(|e|format!("Cannot delete shortcut: {e}")),
            "toggle"=>{
                let desired=enabled.ok_or("Missing desired state")?;
                let current=row.enabled;
                if desired==current{return Ok(())}
                if !path.to_string_lossy().to_ascii_lowercase().ends_with(".task-disabled"){
                    let hive=if row.user=="All users"{HKEY_LOCAL_MACHINE}else{HKEY_CURRENT_USER};
                    let approved=create(hive,&format!("{APPROVED}StartupFolder"),KEY_WOW64_64KEY)?;
                    let file=path.file_name().unwrap_or_default().to_string_lossy();
                    let previous=raw_value(&approved,&file).ok()
                        .filter(|(ty,_)|*ty==REG_BINARY).map(|(_,raw)|raw);
                    return set_raw(&approved,&file,REG_BINARY,&approval_bytes(previous,desired));
                }
                let from=path.to_string_lossy();
                let to=if current{PathBuf::from(format!("{from}.task-disabled"))}
                    else{PathBuf::from(from.trim_end_matches(".task-disabled"))};
                if to.exists(){return Err("Startup shortcut destination already exists".into())}
                fs::rename(path,to).map_err(|e|format!("Cannot change startup shortcut state: {e}"))
            }
            _=>Err("Startup shortcuts currently support enable/disable/delete; edit the .lnk target in Windows".into())
        }
    }
    #[cfg(test)]
    #[test]
    fn approved_state_encodes_windows_filetime_and_preserves_unknown_trailing_data() {
        let enabled = approval_bytes(Some(vec![55; 16]), true);
        assert_eq!(enabled.len(), 16);
        assert_eq!(enabled[0], 2);
        assert_eq!(&enabled[4..12], &[0u8; 8]);
        assert_eq!(&enabled[12..16], &[55u8; 4]);
        let disabled = approval_bytes(Some(enabled), false);
        assert_eq!(disabled[0], 3);
        assert_ne!(&disabled[4..12], &[0u8; 8]);
    }
    #[cfg(test)]
    #[test]
    fn shared_and_redirected_registry_views_remain_distinct() {
        assert_eq!(registry_views("HKCU", RUN), &[KEY_WOW64_64KEY]);
        assert_eq!(registry_views("HKCU", ONCE), &[KEY_WOW64_64KEY]);
        assert_eq!(registry_views("HKU", RUN), &[KEY_WOW64_64KEY]);
        assert_eq!(registry_views("HKLM", POLICY_RUN), &[KEY_WOW64_64KEY]);
        assert_eq!(registry_views("HKLM", RUN), &[KEY_WOW64_64KEY, KEY_WOW64_32KEY]);
        assert_eq!(registry_views("HKLM", ONCE), &[KEY_WOW64_64KEY, KEY_WOW64_32KEY]);
        assert!(current_user_sid().is_some_and(|sid| sid.starts_with("S-1-")));
    }
    #[cfg(test)]
    #[test]
    fn wmi_hive_aliases_normalize_without_conflating_service_accounts() {
        let run = "\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run";
        let system = canonical_wmi_location(&format!("HKU\\S-1-5-18{run}"), None);
        assert_eq!(canonical_wmi_location(&format!("HKU\\.DEFAULT{run}"), None), system);
        assert_ne!(canonical_wmi_location(&format!("HKU\\S-1-5-19{run}"), None), system);
        assert_ne!(canonical_wmi_location(&format!("HKU\\S-1-5-20{run}"), None), system);
        assert_eq!(canonical_wmi_location(&format!("HKU\\S-1-5-21-42{run}"), Some("S-1-5-21-42")),
            format!("HKCU{}", run.to_ascii_uppercase()));
        assert_ne!(canonical_wmi_location(&format!("HKU\\S-1-5-21-43{run}"), Some("S-1-5-21-42")),
            format!("HKCU{}", run.to_ascii_uppercase()));
    }
    #[cfg(test)]
    #[test]
    fn wmi_folder_reconciliation_checks_scope_and_preserves_wmi_only_files() {
        let row = StartupEntry {
            id: "folder|C:\\Users\\example\\Startup\\ShareX.lnk".into(),
            name: "ShareX".into(), command: "C:\\Users\\example\\Startup\\ShareX.lnk".into(),
            location: "C:\\Users\\example\\Startup".into(), user: "Current user".into(),
            source_kind: "folder".into(), enabled: true, status_known: true,
            can_edit: false, can_delete: true, can_toggle: true, detail: String::new(),
        };
        assert!(wmi_matches_native_folder(std::slice::from_ref(&row), "Startup", "sharex"));
        assert!(!wmi_matches_native_folder(std::slice::from_ref(&row), "Common Startup", "ShareX"));
        assert!(!wmi_matches_native_folder(std::slice::from_ref(&row), "Startup", "Another program"));
        assert!(!wmi_matches_native_folder(&[row], "HKU\\S-1-5-19\\Run", "ShareX"));
    }
    #[cfg(test)]
    #[test]
    #[ignore = "Writes and cleans an isolated HKCU scratch key, never any startup location"]
    fn isolated_registry_io_roundtrip() {
        let path = format!("Software\\TaskStartupManagerTest_{}", std::process::id());
        let key = create(HKEY_CURRENT_USER, &path, KEY_WOW64_64KEY).expect("Create scratch key");
        let command = "\"C:\\Program Files\\Example\\example.exe\" --quiet";
        set_raw(&key, "TaskScratch", REG_EXPAND_SZ, &text_bytes(command)).unwrap();
        let (kind, bytes) = raw_value(&key, "TaskScratch").unwrap();
        assert_eq!(kind, REG_EXPAND_SZ);
        assert_eq!(text_value(kind, &bytes).as_deref(), Some(command));
        remove_raw(&key, "TaskScratch").unwrap();
        assert!(raw_value(&key, "TaskScratch").is_err());
        drop(key);
        assert_eq!(
            unsafe { RegDeleteKeyW(HKEY_CURRENT_USER, wide(&path).as_ptr()) },
            ERROR_SUCCESS
        );
    }
    pub fn change(request: StartupChange, previous: &[StartupEntry]) -> Result<(), String> {
        if request.action == "create" {
            let name = request.name.ok_or("Missing startup name")?;
            let command = request.command.ok_or("Missing startup command")?;
            valid_name(&name)?;
            validate_text(&command, 4096, "startup command")?;
            let (hive, path, view) = match request.target.as_deref() {
                Some("userRun") => (HKEY_CURRENT_USER, RUN, KEY_WOW64_64KEY),
                Some("userOnce") => (HKEY_CURRENT_USER, ONCE, KEY_WOW64_64KEY),
                Some("machineRun") => (HKEY_LOCAL_MACHINE, RUN, KEY_WOW64_64KEY),
                Some("machineOnce") => (HKEY_LOCAL_MACHINE, ONCE, KEY_WOW64_64KEY),
                // Legacy API aliases: HKCU is shared, never a distinct Run32.
                Some("userRun32") => (HKEY_CURRENT_USER, RUN, KEY_WOW64_64KEY),
                Some("machineRun32") => (HKEY_LOCAL_MACHINE, RUN, KEY_WOW64_32KEY),
                Some("userOnce32") => (HKEY_CURRENT_USER, ONCE, KEY_WOW64_64KEY),
                Some("machineOnce32") => (HKEY_LOCAL_MACHINE, ONCE, KEY_WOW64_32KEY),
                _ => return Err("Unknown startup destination".into()),
            };
            let key = create(hive, path, view)?;
            if raw_value(&key, &name).is_ok() {
                return Err("Startup name already exists at this location".into());
            }
            return set_raw(&key, &name, REG_SZ, &text_bytes(&command));
        }
        let id = request.id.ok_or("Missing startup identity")?;
        let row = previous
            .iter()
            .find(|entry| entry.id == id)
            .cloned()
            .ok_or("Startup item is not in the last inventory snapshot; refresh first")?;
        if request.expected_command.as_deref() != Some(row.command.as_str())
            || request.expected_enabled != Some(row.enabled)
        {
            return Err("Startup entry changed externally; refresh and confirm again".into());
        }
        match row.source_kind.as_str() {
            "registry" => registry_change(
                &row,
                &request.action,
                request.name,
                request.command,
                request.expected_enabled.map(|v| !v),
            ),
            "folder" => folder_change(&row, &request.action, request.expected_enabled.map(|v| !v)),
            "scheduled" => {
                if request.action != "toggle" || !row.can_toggle {
                    return Err("Scheduled task is managed by Windows or is not toggleable".into());
                }
                let desired = !row.enabled;
                // Direct native COM mutation; the exact task path, actions,
                // trigger type and enabled state are all revalidated in the
                // same apartment before making this source-aware change.
                crate::startup_scheduler::set_enabled(&id, &row.command, row.enabled, desired)
            }
            _ => Err(
                "This startup source is informational; edits require a native source-specific API"
                    .into(),
            ),
        }
    }
}
#[cfg(all(windows, test))]
pub use native::enumerate;
#[cfg(windows)]
pub use native::{change, enumerate_with_warnings};

#[cfg(not(windows))]
pub fn enumerate_with_warnings() -> (Vec<StartupEntry>, Vec<String>) {
    (
        Vec::new(),
        vec!["Startup management requires Windows".into()],
    )
}
#[cfg(not(windows))]
pub fn change(_request: StartupChange, _previous: &[StartupEntry]) -> Result<(), String> {
    Err("Windows required".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(windows)]
    #[test]
    fn native_readonly_census() {
        let start = std::time::Instant::now();
        let rows = enumerate();
        let mut counts = std::collections::BTreeMap::new();
        let mut identities = std::collections::HashSet::new();
        for row in &rows {
            assert!(identities.insert(&row.id), "Duplicate source identity: {}", row.id);
            *counts.entry(row.source_kind.clone()).or_insert(0usize) += 1;
        }
        println!(
            "startup sources: {counts:?}; unique rows={}; elapsed={:?}",
            rows.len(),
            start.elapsed()
        );
        assert!(rows.iter().all(|row| !row.id.is_empty()));
        assert!(rows.iter().all(|row| row.command.len() <= 4096));
    }
    #[test]
    fn mutation_validates_input_and_disallows_reserved_names() {
        assert!(valid_name("User application").is_ok());
        assert!(valid_name("*Setup").is_err());
        assert!(validate_text("cmd\n /c bad", 4096, "command").is_err());
        assert!(validate_text("", 4096, "command").is_err());
    }
}
