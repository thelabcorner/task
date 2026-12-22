//! Windows process-object identity verification shared by the GUI and rescue CLI.
//! No global mutable process handles. Every destructive operation opens one
//! HANDLE, checks creation time, and terminates through that exact HANDLE.

#[cfg(windows)]
mod native {
    use windows_sys::Win32::Foundation::{CloseHandle, FILETIME, HANDLE};
    use windows_sys::Win32::System::Threading::{
        GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_TERMINATE,
        TerminateProcess,
    };

    pub const UNIX_EPOCH_OFFSET: u64 = 11_644_473_600;

    pub fn filetime_unix_seconds(filetime: u64) -> u64 {
        (filetime / 10_000_000).saturating_sub(UNIX_EPOCH_OFFSET)
    }

    struct OwnedProcess(HANDLE);
    impl OwnedProcess {
        fn open(pid: u32, rights: u32) -> Result<Self, String> {
            if pid <= 4 || pid == std::process::id() {
                return Err("Critical, invalid, or self process is not a valid target".into());
            }
            let handle = unsafe { OpenProcess(rights, 0, pid) };
            if handle.is_null() {
                return Err(format!(
                    "OpenProcess(PID {}) failed: {}",
                    pid,
                    std::io::Error::last_os_error()
                ));
            }
            Ok(Self(handle))
        }

        fn created_ticks(&self) -> Result<u64, String> {
            let zero = || FILETIME {
                dwLowDateTime: 0,
                dwHighDateTime: 0,
            };
            let mut created = zero();
            let mut exited = zero();
            let mut kernel = zero();
            let mut user = zero();
            if unsafe { GetProcessTimes(self.0, &mut created, &mut exited, &mut kernel, &mut user) }
                == 0
            {
                return Err(format!(
                    "GetProcessTimes failed: {}",
                    std::io::Error::last_os_error()
                ));
            }
            Ok((u64::from(created.dwHighDateTime) << 32) | u64::from(created.dwLowDateTime))
        }

        fn terminate(self) -> Result<(), String> {
            if unsafe { TerminateProcess(self.0, 1) } == 0 {
                return Err(format!(
                    "TerminateProcess failed: {}",
                    std::io::Error::last_os_error()
                ));
            }
            Ok(())
        }
    }
    impl Drop for OwnedProcess {
        fn drop(&mut self) {
            unsafe { CloseHandle(self.0) };
        }
    }

    pub fn creation_ticks(pid: u32) -> Result<u64, String> {
        OwnedProcess::open(pid, PROCESS_QUERY_LIMITED_INFORMATION)?.created_ticks()
    }

    fn terminate_if(pid: u32, validate: impl FnOnce(u64) -> bool) -> Result<(), String> {
        // HANDLE pins a specific kernel process object even after the PID is
        // recycled. The validation and termination use the SAME HANDLE.
        let handle =
            OwnedProcess::open(pid, PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_TERMINATE)?;
        if !validate(handle.created_ticks()?) {
            return Err("Process creation identity mismatch; refusing termination".into());
        }
        crate::process_mutation_safety::require_unprotected_process(handle.0)?;
        handle.terminate()
    }

    pub fn terminate_exact(pid: u32, creation_ticks: u64) -> Result<(), String> {
        if creation_ticks == 0 {
            return Err("Missing creation identity".into());
        }
        terminate_if(pid, |ticks| ticks == creation_ticks)
    }
}

#[cfg(windows)]
pub use native::{creation_ticks, filetime_unix_seconds, terminate_exact};

#[cfg(not(windows))]
pub fn creation_ticks(_pid: u32) -> Result<u64, String> {
    Err("Windows-only process control".into())
}
#[cfg(not(windows))]
pub fn terminate_exact(_pid: u32, _ticks: u64) -> Result<(), String> {
    Err("Windows-only process control".into())
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    #[test]
    fn full_resolution_process_identity_is_observable() {
        let pid = std::process::id();
        // Explicitly refuse to open or terminate our own process.
        assert!(creation_ticks(pid).is_err());
        assert!(terminate_exact(pid, 1).is_err());
    }
    #[test]
    fn timestamp_epoch_math_is_exact() {
        assert_eq!(filetime_unix_seconds(116_444_736_000_000_000), 0);
        assert_eq!(filetime_unix_seconds(116_444_736_010_000_000), 1);
    }
    #[test]
    fn windows_creation_times_agree_with_sampler_identity() {
        use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System};
        let mut system = System::new();
        system.refresh_processes_specifics(
            ProcessesToUpdate::All,
            true,
            ProcessRefreshKind::nothing(),
        );
        let mut validated = 0;
        for (pid, process) in system.processes() {
            if pid.as_u32() <= 4 || pid.as_u32() == std::process::id() {
                continue;
            }
            if let Ok(ticks) = creation_ticks(pid.as_u32()) {
                assert_eq!(
                    filetime_unix_seconds(ticks),
                    process.start_time(),
                    "Windows vs sysinfo identity for PID {}",
                    pid.as_u32()
                );
                validated += 1;
            }
            if validated == 12 {
                break;
            }
        }
        assert!(
            validated > 0,
            "No accessible process identity found for verification"
        );
    }
}
