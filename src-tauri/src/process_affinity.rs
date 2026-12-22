//! Bounded, identity-checked Windows process affinity, off the monitor thread.
//! We intentionally refuse mutation on multi-processor-group hosts: legacy
//! SetProcessAffinityMask is insufficient for full Windows 11 >64 CPU Sets.
use serde::Serialize;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AffinitySnapshot {
    pub creation_ticks: String,
    pub processor_group_count: u16,
    pub mutable: bool,
    /// Always hex strings: JS bitwise numbers lose bits beyond position 31.
    pub process_mask: Option<String>,
    pub system_mask: Option<String>,
    pub note: Option<String>,
}

fn parse_mask(source: &str) -> Result<usize, String> {
    let hex = source
        .strip_prefix("0x")
        .ok_or_else(|| "Affinity mask must be hex with 0x prefix".to_string())?;
    if hex.is_empty()
        || hex.len() > size_of::<usize>() * 2
        || !hex.bytes().all(|b| b.is_ascii_hexdigit())
    {
        return Err("Invalid process affinity mask".into());
    }
    usize::from_str_radix(hex, 16).map_err(|_| "Affinity mask is too large for this host".into())
}
use std::mem::size_of;
fn validate_mask(requested: usize, system: usize) -> Result<(), String> {
    if requested == 0 {
        return Err("At least one logical processor must remain enabled".into());
    }
    if requested & !system != 0 {
        return Err(
            "Requested affinity references a processor unavailable to this Windows group".into(),
        );
    }
    Ok(())
}
fn mask_string(value: usize) -> String {
    format!("0x{value:X}")
}

#[cfg(windows)]
mod native {
    use super::*;
    use std::mem::zeroed;
    use windows_sys::Win32::{
        Foundation::{CloseHandle, FILETIME, HANDLE},
        System::Threading::{
            GetActiveProcessorGroupCount, GetProcessAffinityMask, GetProcessTimes, OpenProcess,
            PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SET_INFORMATION, SetProcessAffinityMask,
        },
    };
    struct Handle(HANDLE);
    impl Drop for Handle {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe { CloseHandle(self.0) };
            }
        }
    }
    fn process(pid: u32, write: bool) -> Result<Handle, String> {
        if pid <= 4 {
            return Err("Protected system PID has no editable affinity".into());
        }
        if write && pid == std::process::id() {
            return Err("Task refuses to change its own process affinity".into());
        }
        let rights =
            PROCESS_QUERY_LIMITED_INFORMATION | if write { PROCESS_SET_INFORMATION } else { 0 };
        let raw = unsafe { OpenProcess(rights, 0, pid) };
        if raw.is_null() {
            return Err(format!(
                "Cannot query Windows process affinity: {}",
                std::io::Error::last_os_error()
            ));
        }
        Ok(Handle(raw))
    }
    fn identity(raw: HANDLE, expected: &str) -> Result<(), String> {
        if expected.is_empty()
            || expected.len() > 20
            || !expected.bytes().all(|b| b.is_ascii_digit())
        {
            return Err("Invalid exact process creation identity".into());
        }
        let expected: u64 = expected.parse().map_err(|_| "Invalid identity")?;
        if expected == 0 {
            return Err("Zero process identity".into());
        }
        let mut a: FILETIME = unsafe { zeroed() };
        let mut b: FILETIME = unsafe { zeroed() };
        let mut c: FILETIME = unsafe { zeroed() };
        let mut d: FILETIME = unsafe { zeroed() };
        if unsafe { GetProcessTimes(raw, &mut a, &mut b, &mut c, &mut d) } == 0 {
            return Err(format!(
                "Process creation time unavailable: {}",
                std::io::Error::last_os_error()
            ));
        }
        let got = (u64::from(a.dwHighDateTime) << 32) | u64::from(a.dwLowDateTime);
        if got != expected {
            return Err("Process identity changed; refresh before setting affinity".into());
        }
        Ok(())
    }
    fn masks(raw: HANDLE) -> Result<(usize, usize), String> {
        let (mut process, mut system) = (0usize, 0usize);
        if unsafe { GetProcessAffinityMask(raw, &mut process, &mut system) } == 0 {
            return Err(format!(
                "Windows cannot provide this process affinity: {}",
                std::io::Error::last_os_error()
            ));
        }
        if process == 0 || system == 0 || process & !system != 0 {
            return Err("Windows returned inconsistent processor affinity masks".into());
        }
        Ok((process, system))
    }
    pub fn read(pid: u32, exact: &str) -> Result<AffinitySnapshot, String> {
        let handle = process(pid, false)?;
        identity(handle.0, exact)?;
        let groups = unsafe { GetActiveProcessorGroupCount() };
        if groups == 0 {
            return Err("Windows CPU topology is unavailable".into());
        }
        if groups > 1 {
            // Do not claim a primary-group bitmask covers the entire Windows
            // 11 machine (all CPUs may span multiple processor groups).
            identity(handle.0, exact)?;
            return Ok(AffinitySnapshot{
                creation_ticks:exact.into(),processor_group_count:groups,
                mutable:false,process_mask:None,system_mask:None,
                note:Some("Multiple processor groups: full affinity requires CPU Sets or group-aware thread management. Editing is intentionally unavailable.".into())
            });
        }
        let (active, system) = masks(handle.0)?;
        identity(handle.0, exact)?;
        Ok(AffinitySnapshot {
            creation_ticks: exact.into(),
            processor_group_count: groups,
            mutable: true,
            process_mask: Some(mask_string(active)),
            system_mask: Some(mask_string(system)),
            note: None,
        })
    }
    /// Compare-and-set with full creation identity and exact previous mask.
    pub fn set(
        pid: u32,
        exact: &str,
        expected_mask: &str,
        next_mask: &str,
    ) -> Result<AffinitySnapshot, String> {
        // Reject invalid requests before requesting a writable process handle.
        let expected = parse_mask(expected_mask)?;
        let target = parse_mask(next_mask)?;
        if unsafe { GetActiveProcessorGroupCount() } != 1 {
            return Err("Affinity changes on multi-group Windows hosts are disabled until CPU Sets are supported".into());
        }
        let handle = process(pid, true)?;
        identity(handle.0, exact)?;
        crate::process_mutation_safety::require_unprotected_process(handle.0)?;
        let (observed, system) = masks(handle.0)?;
        if observed != expected {
            return Err("Process affinity changed since inspection; refresh and retry".into());
        }
        validate_mask(target, system)?;
        if observed != target
            && unsafe { SetProcessAffinityMask(handle.0, target) } == 0 {
            return Err(format!(
                "Windows denied process affinity change: {}",
                std::io::Error::last_os_error()
            ));
        }
        identity(handle.0, exact)?;
        let (actual, system) = masks(handle.0)?;
        if actual != target {
            return Err("Windows did not retain requested process affinity; refresh".into());
        }
        Ok(AffinitySnapshot {
            creation_ticks: exact.into(),
            processor_group_count: 1,
            mutable: true,
            process_mask: Some(mask_string(actual)),
            system_mask: Some(mask_string(system)),
            note: None,
        })
    }
    #[cfg(test)]
    mod tests {
        use super::*;
        #[test]
        fn harmless_child_compare_and_set_and_restore() {
            use std::process::{Child, Command};
            struct Reap(Child);
            impl Drop for Reap {
                fn drop(&mut self) {
                    let _ = self.0.kill();
                    let _ = self.0.wait();
                }
            }
            let child = Reap(
                Command::new("powershell.exe")
                    .args([
                        "-NoProfile",
                        "-NonInteractive",
                        "-Command",
                        "Start-Sleep -Seconds 25",
                    ])
                    .spawn()
                    .expect("own disposable child"),
            );
            let pid = child.0.id();
            let ticks = crate::process_metadata::observe_creation_ticks(pid)
                .expect("exact child identity")
                .to_string();
            let prior = read(pid, &ticks).expect("read child process affinity");
            if prior.processor_group_count > 1 {
                assert!(!prior.mutable);
                assert!(set(pid, &ticks, "0x1", "0x1").is_err());
                return;
            }
            let initial = parse_mask(prior.process_mask.as_deref().unwrap()).unwrap();
            let lowest = initial.isolate_lowest_one();
            let narrowed = set(
                pid,
                &ticks,
                prior.process_mask.as_deref().unwrap(),
                &mask_string(lowest),
            )
            .expect("narrow disposable child only");
            assert_eq!(
                narrowed.process_mask.as_deref(),
                Some(mask_string(lowest).as_str())
            );
            if initial != lowest {
                assert!(
                    set(
                        pid,
                        &ticks,
                        prior.process_mask.as_deref().unwrap(),
                        &mask_string(initial)
                    )
                    .unwrap_err()
                    .contains("changed since inspection")
                );
            }
            assert!(
                set(
                    pid,
                    &(ticks.parse::<u64>().unwrap() + 1).to_string(),
                    &mask_string(lowest),
                    &mask_string(initial)
                )
                .unwrap_err()
                .contains("identity changed")
            );
            let restored = set(pid, &ticks, &mask_string(lowest), &mask_string(initial))
                .expect("restore child affinity");
            assert_eq!(restored.process_mask, prior.process_mask);
            assert!(
                set(
                    std::process::id(),
                    &ticks,
                    &mask_string(initial),
                    &mask_string(initial)
                )
                .unwrap_err()
                .contains("Task refuses")
            );
        }
    }
}
#[cfg(windows)]
pub use native::{read, set};
#[cfg(not(windows))]
pub fn read(_pid: u32, _exact: &str) -> Result<AffinitySnapshot, String> {
    Err("Windows-only process affinity".into())
}
#[cfg(not(windows))]
pub fn set(
    _pid: u32,
    _exact: &str,
    _expected: &str,
    _next: &str,
) -> Result<AffinitySnapshot, String> {
    Err("Windows-only process affinity".into())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn masks_require_real_available_cpus_and_precise_hex() {
        assert!(parse_mask("0x0").is_ok());
        assert_eq!(parse_mask("0x1").unwrap(), 1);
        assert!(parse_mask("0x").is_err());
        assert!(parse_mask("12").is_err());
        assert!(parse_mask("0xG").is_err());
        assert!(parse_mask("0xFFFFFFFFFFFFFFFFF").is_err());
        assert!(validate_mask(0, 0xff).is_err());
        assert!(validate_mask(0x100, 0xff).is_err());
        assert!(validate_mask(0x5, 0xff).is_ok());
    }
}
