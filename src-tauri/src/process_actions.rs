//! On-demand Windows process actions. Never operate on a PID alone:
//! every mutation validates the *full* creation FILETIME using the same
//! process handle on which Get/SetPriorityClass are called.
use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrioritySnapshot {
    pub creation_ticks: String,
    pub priority_class: String,
}

const PRIORITIES: [(&str, u32); 6] = [
    ("idle", 0x40),
    ("belowNormal", 0x4000),
    ("normal", 0x20),
    ("aboveNormal", 0x8000),
    ("high", 0x80),
    ("realtime", 0x100),
];

fn class_code(value: &str) -> Option<u32> {
    PRIORITIES
        .iter()
        .find(|(label, _)| *label == value)
        .map(|(_, code)| *code)
}
fn class_label(code: u32) -> Option<&'static str> {
    PRIORITIES
        .iter()
        .find(|(_, value)| *value == code)
        .map(|(label, _)| *label)
}
fn requested_class(value: &str) -> Result<u32, String> {
    if value == "realtime" {
        return Err("Realtime priority is deliberately unavailable: it can starve Windows input and I/O threads.".into());
    }
    class_code(value).ok_or_else(|| "Unknown process priority class".into())
}

#[cfg(windows)]
mod native {
    use super::*;
    use std::{ffi::c_void, ptr};
    use windows_sys::Win32::{
        Foundation::{CloseHandle, FILETIME, HANDLE},
        System::{
            Com::{COINIT_APARTMENTTHREADED, CoInitializeEx, CoTaskMemFree, CoUninitialize},
            Threading::{
                GetPriorityClass, GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
                PROCESS_SET_INFORMATION, QueryFullProcessImageNameW, SetPriorityClass,
            },
        },
        UI::Shell::{Common::ITEMIDLIST, SHOpenFolderAndSelectItems, SHParseDisplayName},
    };

    struct ProcessHandle(HANDLE);
    impl Drop for ProcessHandle {
        fn drop(&mut self) {
            unsafe {
                CloseHandle(self.0);
            }
        }
    }
    impl ProcessHandle {
        fn open(pid: u32, rights: u32) -> Result<Self, String> {
            if pid <= 4 || pid == std::process::id() {
                return Err("System, critical and Task's own process are protected.".into());
            }
            let handle = unsafe { OpenProcess(rights, 0, pid) };
            if handle.is_null() {
                return Err(format!(
                    "Cannot open process {pid}: {}",
                    std::io::Error::last_os_error()
                ));
            }
            Ok(Self(handle))
        }
        fn ticks(&self) -> Result<u64, String> {
            let zero = || FILETIME {
                dwLowDateTime: 0,
                dwHighDateTime: 0,
            };
            let (mut a, mut b, mut c, mut d) = (zero(), zero(), zero(), zero());
            if unsafe { GetProcessTimes(self.0, &mut a, &mut b, &mut c, &mut d) } == 0 {
                return Err(format!(
                    "Cannot read process creation time: {}",
                    std::io::Error::last_os_error()
                ));
            }
            Ok((u64::from(a.dwHighDateTime) << 32) | u64::from(a.dwLowDateTime))
        }
        fn verify_seconds(&self, started_at: u64) -> Result<u64, String> {
            let ticks = self.ticks()?;
            if started_at == 0 || crate::process_control::filetime_unix_seconds(ticks) != started_at
            {
                return Err("Process identity changed. Refresh the process list and retry.".into());
            }
            Ok(ticks)
        }
        fn verify_exact(&self, creation_ticks: &str) -> Result<(), String> {
            let expected: u64 = creation_ticks
                .parse()
                .map_err(|_| "Invalid full-resolution process identity".to_string())?;
            if expected == 0 || self.ticks()? != expected {
                return Err("Process identity changed. Refresh the process list and retry.".into());
            }
            Ok(())
        }
    }
    pub fn read(pid: u32, started_at: u64) -> Result<PrioritySnapshot, String> {
        let process = ProcessHandle::open(pid, PROCESS_QUERY_LIMITED_INFORMATION)?;
        let ticks = process.verify_seconds(started_at)?;
        let class = unsafe { GetPriorityClass(process.0) };
        if class == 0 {
            return Err(format!(
                "Cannot read process priority: {}",
                std::io::Error::last_os_error()
            ));
        }
        Ok(PrioritySnapshot {
            creation_ticks: ticks.to_string(),
            priority_class: class_label(class).unwrap_or("unavailable").into(),
        })
    }
    pub fn set(
        pid: u32,
        creation_ticks: &str,
        expected_class: &str,
        next_class: &str,
    ) -> Result<(), String> {
        let target = requested_class(next_class)?;
        let expected = class_code(expected_class)
            .ok_or_else(|| "A verified current priority is required".to_string())?;
        let process = ProcessHandle::open(
            pid,
            PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SET_INFORMATION,
        )?;
        process.verify_exact(creation_ticks)?;
        crate::process_mutation_safety::require_unprotected_process(process.0)?;
        let current = unsafe { GetPriorityClass(process.0) };
        if current == 0 {
            return Err(format!(
                "Cannot read current priority: {}",
                std::io::Error::last_os_error()
            ));
        }
        if current != expected {
            return Err("Process priority changed since you opened the menu; inspect its current priority and retry.".into());
        }
        if current == target {
            return Ok(());
        }
        if unsafe { SetPriorityClass(process.0, target) } == 0 {
            return Err(format!(
                "Windows denied priority change: {}",
                std::io::Error::last_os_error()
            ));
        }
        if unsafe { GetPriorityClass(process.0) } != target {
            return Err("Windows did not retain the requested priority class; refresh before retrying.".into());
        }
        Ok(())
    }
    fn image_path(process: &ProcessHandle) -> Result<String, String> {
        let mut size = 32768u32;
        let mut buffer = vec![0u16; size as usize];
        if unsafe { QueryFullProcessImageNameW(process.0, 0, buffer.as_mut_ptr(), &mut size) } == 0
        {
            return Err(format!(
                "Executable location is not accessible: {}",
                std::io::Error::last_os_error()
            ));
        }
        let path = String::from_utf16(&buffer[..size as usize])
            .map_err(|_| "Windows returned an invalid image path".to_string())?;
        if !std::path::Path::new(&path).is_file() {
            return Err("Executable is no longer present on disk or cannot be accessed.".into());
        }
        Ok(path)
    }

    struct ComApartment;
    impl ComApartment {
        fn initialize() -> Result<Self, String> {
            let code = unsafe { CoInitializeEx(ptr::null(), COINIT_APARTMENTTHREADED as u32) };
            if code < 0 {
                return Err(format!(
                    "Windows Shell initialization failed (0x{:X})",
                    code as u32
                ));
            }
            Ok(Self)
        }
    }
    impl Drop for ComApartment {
        fn drop(&mut self) {
            unsafe {
                CoUninitialize();
            }
        }
    }
    struct Pidl(*mut ITEMIDLIST);
    impl Drop for Pidl {
        fn drop(&mut self) {
            unsafe {
                CoTaskMemFree(self.0.cast::<c_void>());
            }
        }
    }
    fn select_image(path: &str) -> Result<(), String> {
        // Called on a fresh STA so no previously initialized MTA worker can
        // cause RPC_E_CHANGED_MODE. No PowerShell, cmd.exe or shell injection.
        let _com = ComApartment::initialize()?;
        let wide: Vec<u16> = path.encode_utf16().chain(Some(0)).collect();
        let mut raw = ptr::null_mut();
        let hr = unsafe {
            SHParseDisplayName(wide.as_ptr(), ptr::null_mut(), &mut raw, 0, ptr::null_mut())
        };
        if hr < 0 || raw.is_null() {
            return Err(format!(
                "Explorer cannot resolve executable (0x{:X})",
                hr as u32
            ));
        }
        let pidl = Pidl(raw);
        let result = unsafe { SHOpenFolderAndSelectItems(pidl.0, 0, ptr::null(), 0) };
        if result < 0 {
            return Err(format!(
                "Explorer could not select the executable (0x{:X})",
                result as u32
            ));
        }
        Ok(())
    }
    pub fn reveal(pid: u32, creation_ticks: &str) -> Result<String, String> {
        let process = ProcessHandle::open(pid, PROCESS_QUERY_LIMITED_INFORMATION)?;
        process.verify_exact(creation_ticks)?;
        let path = image_path(&process)?;
        // Do not retain a privileged process handle during Shell COM work.
        drop(process);
        let selected = path.clone();
        std::thread::spawn(move || select_image(&selected))
            .join()
            .map_err(|_| "Explorer selection worker failed".to_string())??;
        Ok(path)
    }
}

#[cfg(windows)]
pub use native::{read, reveal, set};

#[cfg(not(windows))]
pub fn read(_pid: u32, _started_at: u64) -> Result<PrioritySnapshot, String> {
    Err("Windows only".into())
}
#[cfg(not(windows))]
pub fn set(_pid: u32, _ticks: &str, _expected: &str, _next: &str) -> Result<(), String> {
    Err("Windows only".into())
}
#[cfg(not(windows))]
pub fn reveal(_pid: u32, _ticks: &str) -> Result<String, String> {
    Err("Windows only".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn validate_priority_request() {
        assert_eq!(requested_class("normal").unwrap(), 0x20);
        assert_eq!(requested_class("high").unwrap(), 0x80);
        assert!(requested_class("realtime").is_err());
        assert!(requested_class("unknown").is_err());
        for (name, code) in PRIORITIES {
            assert_eq!(class_label(code), Some(name));
        }
    }
    #[test]
    fn disallow_nonwindows_without_fake_success() {
        #[cfg(not(windows))]
        assert!(read(1, 1).is_err());
    }
    #[cfg(windows)]
    #[test]
    fn change_only_a_self_spawned_test_process_with_exact_identity() {
        use std::process::{Command, Stdio};
        struct Cleanup(std::process::Child);
        impl Drop for Cleanup {
            fn drop(&mut self) {
                let _ = self.0.kill();
                let _ = self.0.wait();
            }
        }
        // Never mutate an arbitrary running application during tests. Ping is
        // a short-lived, noncritical child under exactly the test user's ACL.
        let child = Cleanup(
            Command::new("ping.exe")
                .args(["-n", "10", "127.0.0.1"])
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .expect("spawn isolated test child"),
        );
        let pid = child.0.id();
        let ticks = crate::process_control::creation_ticks(pid)
            .expect("full-resolution child creation identity");
        let snapshot = read(pid, crate::process_control::filetime_unix_seconds(ticks))
            .expect("read child class");
        assert_eq!(snapshot.creation_ticks, ticks.to_string());
        let target = if snapshot.priority_class == "belowNormal" {
            "normal"
        } else {
            "belowNormal"
        };
        assert!(
            set(pid, "0", &snapshot.priority_class, target).is_err(),
            "stale process identity must fail closed"
        );
        assert!(
            set(
                pid,
                &snapshot.creation_ticks,
                &snapshot.priority_class,
                "realtime"
            )
            .is_err(),
            "Realtime must remain unchangeable"
        );
        set(
            pid,
            &snapshot.creation_ticks,
            &snapshot.priority_class,
            target,
        )
        .expect("set harmless child priority");
        let next = read(pid, crate::process_control::filetime_unix_seconds(ticks))
            .expect("verify child priority");
        assert_eq!(next.priority_class, target);
        assert!(
            set(
                pid,
                &snapshot.creation_ticks,
                &snapshot.priority_class,
                "high"
            )
            .is_err(),
            "a stale expected priority must not overwrite another change"
        );
        set(
            pid,
            &snapshot.creation_ticks,
            target,
            &snapshot.priority_class,
        )
        .expect("restore child priority");
        assert_eq!(
            read(pid, crate::process_control::filetime_unix_seconds(ticks))
                .unwrap()
                .priority_class,
            snapshot.priority_class
        );
    }
}
