//! On-demand Process Explorer-style diagnostics. Not part of the hot sampler.
use serde::Serialize;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreadInfo {
    pub id: u32,
    pub base_priority: i32,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModuleInfo {
    pub name: String,
    pub path: String,
    pub size_bytes: u32,
    pub base_address: String,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessDiagnostics {
    pub pid: u32,
    pub creation_ticks: String,
    pub handle_count: Option<u32>,
    pub priority_class: Option<u32>,
    pub threads: Vec<ThreadInfo>,
    pub modules: Vec<ModuleInfo>,
    pub thread_enumeration_available: bool,
    pub module_enumeration_available: bool,
    pub threads_truncated: bool,
    pub modules_truncated: bool,
}
const MAX_THREADS: usize = 1024;
const MAX_MODULES: usize = 1024;

#[cfg(windows)]
pub fn inspect(pid: u32, started_at: u64, expected_ticks: Option<&str>) -> Result<ProcessDiagnostics, String> {
    use std::mem::{size_of, zeroed};
    use windows_sys::Win32::Foundation::{CloseHandle, FILETIME, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::*;
    use windows_sys::Win32::System::Threading::{
        GetPriorityClass, GetProcessHandleCount, GetProcessTimes, OpenProcess,
        PROCESS_QUERY_LIMITED_INFORMATION,
    };

    if pid == 0 {
        return Err("Invalid process ID".into());
    }
    let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
    if handle.is_null() {
        return Err(format!(
            "Cannot query process {pid}: {}",
            std::io::Error::last_os_error()
        ));
    }

    // All process-object queries use this same handle; reject stale selection
    // before reading external system snapshots that use a numerical PID.
    let outcome = (|| {
        let mut created: FILETIME = unsafe { zeroed() };
        let mut exited: FILETIME = unsafe { zeroed() };
        let mut kernel: FILETIME = unsafe { zeroed() };
        let mut user: FILETIME = unsafe { zeroed() };
        if unsafe { GetProcessTimes(handle, &mut created, &mut exited, &mut kernel, &mut user) }
            == 0
        {
            return Err(format!(
                "Cannot obtain creation identity: {}",
                std::io::Error::last_os_error()
            ));
        }
        let ticks = (u64::from(created.dwHighDateTime) << 32) | u64::from(created.dwLowDateTime);
        if crate::process_control::filetime_unix_seconds(ticks) != started_at
            || expected_ticks.is_some_and(|expected| expected != ticks.to_string())
        {
            return Err(
                "Process identity changed since the selected sample; refresh the list.".into(),
            );
        }
        let mut count = 0u32;
        let handle_count =
            (unsafe { GetProcessHandleCount(handle, &mut count) } != 0).then_some(count);
        let priority = unsafe { GetPriorityClass(handle) };
        let priority_class = (priority != 0).then_some(priority);

        let mut threads = Vec::new();
        let thread_snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0) };
        let thread_enumeration_available = thread_snapshot != INVALID_HANDLE_VALUE;
        let mut threads_truncated = false;
        if thread_enumeration_available {
            let mut entry: THREADENTRY32 = unsafe { zeroed() };
            entry.dwSize = size_of::<THREADENTRY32>() as u32;
            if unsafe { Thread32First(thread_snapshot, &mut entry) } != 0 {
                loop {
                    if entry.th32OwnerProcessID == pid {
                        if threads.len() == MAX_THREADS {
                            threads_truncated = true;
                            break;
                        }
                        threads.push(ThreadInfo {
                            id: entry.th32ThreadID,
                            base_priority: entry.tpBasePri,
                        });
                    }
                    entry.dwSize = size_of::<THREADENTRY32>() as u32;
                    if unsafe { Thread32Next(thread_snapshot, &mut entry) } == 0 {
                        break;
                    }
                }
            }
            unsafe {
                CloseHandle(thread_snapshot);
            }
        }

        let mut modules = Vec::new();
        let module_snapshot =
            unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPMODULE | TH32CS_SNAPMODULE32, pid) };
        let module_enumeration_available = module_snapshot != INVALID_HANDLE_VALUE;
        let mut modules_truncated = false;
        if module_enumeration_available {
            let mut entry: MODULEENTRY32W = unsafe { zeroed() };
            entry.dwSize = size_of::<MODULEENTRY32W>() as u32;
            if unsafe { Module32FirstW(module_snapshot, &mut entry) } != 0 {
                loop {
                    if modules.len() == MAX_MODULES {
                        modules_truncated = true;
                        break;
                    }
                    modules.push(ModuleInfo {
                        name: utf16_z(&entry.szModule),
                        path: utf16_z(&entry.szExePath),
                        size_bytes: entry.modBaseSize,
                        base_address: format!("0x{:X}", entry.modBaseAddr as usize),
                    });
                    entry.dwSize = size_of::<MODULEENTRY32W>() as u32;
                    if unsafe { Module32NextW(module_snapshot, &mut entry) } == 0 {
                        break;
                    }
                }
            }
            unsafe {
                CloseHandle(module_snapshot);
            }
        }
        threads.sort_unstable_by_key(|t| t.id);
        modules.sort_unstable_by(|a, b| a.name.cmp(&b.name));
        Ok(ProcessDiagnostics {
            pid,
            creation_ticks: ticks.to_string(),
            handle_count,
            priority_class,
            threads,
            modules,
            thread_enumeration_available,
            module_enumeration_available,
            threads_truncated,
            modules_truncated,
        })
    })();
    unsafe {
        CloseHandle(handle);
    }
    outcome
}
#[cfg(windows)]
fn utf16_z(value: &[u16]) -> String {
    String::from_utf16_lossy(&value[..value.iter().position(|v| *v == 0).unwrap_or(value.len())])
}
#[cfg(not(windows))]
pub fn inspect(_pid: u32, _started_at: u64, _expected_ticks: Option<&str>) -> Result<ProcessDiagnostics, String> {
    Err("Process diagnostics require Windows".into())
}
#[cfg(test)]
mod tests {
    #[cfg(windows)]
    #[test]
    fn inspects_current_process_without_mutating_it() {
        let pid = std::process::id();
        use windows_sys::Win32::{
            Foundation::FILETIME,
            System::Threading::{GetCurrentProcess, GetProcessTimes},
        };
        let h = unsafe { GetCurrentProcess() };
        let zero = || FILETIME {
            dwLowDateTime: 0,
            dwHighDateTime: 0,
        };
        let (mut c, mut e, mut k, mut u) = (zero(), zero(), zero(), zero());
        assert_ne!(
            unsafe { GetProcessTimes(h, &mut c, &mut e, &mut k, &mut u) },
            0
        );
        let ticks = (u64::from(c.dwHighDateTime) << 32) | u64::from(c.dwLowDateTime);
        let started = crate::process_control::filetime_unix_seconds(ticks);
        let result = super::inspect(pid, started, Some(&ticks.to_string()))
            .expect("exact self inspection should be read-only");
        assert!(super::inspect(pid, started, Some(&(ticks+1).to_string()))
            .unwrap_err().contains("identity changed"));
        assert!(super::inspect(pid, started, None).is_ok(),
            "Older UI may omit the exact creation token during HMR");
        assert_eq!(result.pid, pid);
        assert!(result.handle_count.is_some());
        assert!(!result.threads.is_empty());
        assert!(!result.modules.is_empty());
        // GetCurrentProcess returns a pseudo-handle which must not be closed.
    }
}
