//! Read-only, PID-identity-verified process image metadata.
//!
//! The metadata path is deliberately OFF-DEMAND. File version resources and
//! Win32_Process WMI can block, so none runs in the 900ms process sampler.
//! A CompanyName resource is *not* an Authenticode-verified publisher.
use serde::Serialize;
#[cfg(windows)]
use std::ffi::c_void;

const MAX_COMMAND_LINE: usize = 32768;
const MAX_IMAGE_PATH: usize = 4096;
const MAX_VERSION_BYTES: usize = 1024 * 1024;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageMetadata {
    pub pid: u32,
    pub creation_ticks: String,
    pub executable_path: Option<String>,
    pub command_line: Option<String>,
    pub command_line_truncated: bool,
    pub company_name: Option<String>,
    pub file_description: Option<String>,
    pub product_name: Option<String>,
    pub file_version: Option<String>,
    pub product_version: Option<String>,
    pub original_filename: Option<String>,
    /// We have not executed Windows Authenticode verification.
    pub publisher_verified: bool,
    pub command_line_source: &'static str,
    pub version_source: &'static str,
    pub command_line_note: Option<String>,
}

#[cfg(windows)]
#[derive(serde::Deserialize)]
#[allow(non_snake_case)]
struct RawProcess {
    CommandLine: Option<String>,
}

fn limited(value: Option<String>, max: usize) -> (Option<String>, bool) {
    let Some(value) = value else {
        return (None, false);
    };
    if value.is_empty() {
        return (None, false);
    }
    if value.len() <= max {
        return (Some(value), false);
    }
    let mut end = max;
    while !value.is_char_boundary(end) {
        end -= 1;
    }
    (Some(value[..end].to_string()), true)
}

#[cfg(windows)]
fn command_line_for(pid: u32) -> (Option<String>, bool, Option<String>) {
    let connection = match wmi::WMIConnection::with_namespace_path("root\\cimv2") {
        Ok(value) => value,
        Err(error) => {
            return (
                None,
                false,
                Some(format!("Windows WMI unavailable: {error}")),
            );
        }
    };
    let query = format!("SELECT CommandLine FROM Win32_Process WHERE ProcessId={pid}");
    match connection.raw_query::<RawProcess>(&query) {
        Ok(items) => {
            let raw = items.into_iter().next().and_then(|item| item.CommandLine);
            let (line, truncated) = limited(raw, MAX_COMMAND_LINE);
            (line, truncated, None)
        }
        Err(error) => (
            None,
            false,
            Some(format!("Windows denied command-line query: {error}")),
        ),
    }
}

#[cfg(windows)]
mod winversion {
    use super::{MAX_IMAGE_PATH, MAX_VERSION_BYTES, c_void};
    #[link(name = "version")]
    unsafe extern "system" {
        fn GetFileVersionInfoSizeW(filename: *const u16, handle: *mut u32) -> u32;
        fn GetFileVersionInfoW(
            filename: *const u16,
            handle: u32,
            length: u32,
            buffer: *mut c_void,
        ) -> i32;
        fn VerQueryValueW(
            block: *const c_void,
            subblock: *const u16,
            output: *mut *mut c_void,
            length: *mut u32,
        ) -> i32;
    }
    #[derive(Default)]
    pub struct VersionFields {
        pub company: Option<String>,
        pub description: Option<String>,
        pub product: Option<String>,
        pub file_version: Option<String>,
        pub product_version: Option<String>,
        pub original_filename: Option<String>,
    }
    fn wide(value: &str) -> Vec<u16> {
        value.encode_utf16().chain(Some(0)).collect()
    }
    fn query(block: &[u8], key: &str) -> Option<Vec<u16>> {
        let mut value: *mut c_void = std::ptr::null_mut();
        let mut length = 0u32;
        let found = unsafe {
            VerQueryValueW(
                block.as_ptr().cast(),
                wide(key).as_ptr(),
                &mut value,
                &mut length,
            )
        };
        if found == 0 || value.is_null() || length == 0 || length > 4096 {
            return None;
        }
        let base = block.as_ptr() as usize;
        let addr = value as usize;
        let total = usize::try_from(length).ok()?.checked_mul(2)?;
        if addr < base
            || addr.checked_add(total)? > base.checked_add(block.len())?
            || !addr.is_multiple_of(2)
        {
            return None;
        }
        let source = unsafe { std::slice::from_raw_parts(value.cast::<u16>(), length as usize) };
        Some(source.iter().copied().take_while(|ch| *ch != 0).collect())
    }
    fn field(block: &[u8], translations: &[(u16, u16)], name: &str) -> Option<String> {
        for (lang, page) in translations {
            let key = format!("\\StringFileInfo\\{lang:04x}{page:04x}\\{name}");
            if let Some(wide) = query(block, &key) {
                let value = String::from_utf16_lossy(&wide);
                if !value.trim().is_empty() {
                    return Some(value);
                }
            }
        }
        None
    }
    fn translations(block: &[u8]) -> Vec<(u16, u16)> {
        let mut value: *mut c_void = std::ptr::null_mut();
        let mut bytes = 0u32;
        let found = unsafe {
            VerQueryValueW(
                block.as_ptr().cast(),
                wide("\\VarFileInfo\\Translation").as_ptr(),
                &mut value,
                &mut bytes,
            )
        };
        if found == 0 || value.is_null() || bytes == 0 || bytes > 128 || !bytes.is_multiple_of(4) {
            return Vec::new();
        }
        let base = block.as_ptr() as usize;
        let addr = value as usize;
        if addr < base
            || addr
                .checked_add(bytes as usize)
                .is_none_or(|end| end > base + block.len())
            || !addr.is_multiple_of(2)
        {
            return Vec::new();
        }
        let words = unsafe { std::slice::from_raw_parts(value.cast::<u16>(), bytes as usize / 2) };
        words
            .as_chunks::<2>()
            .0
            .iter()
            .take(16)
            .map(|p| (p[0], p[1]))
            .collect()
    }
    pub fn read(path: &str) -> VersionFields {
        // Refuse network shares and device paths, and retain a strict memory cap.
        let bytes = path.as_bytes();
        if path.len() < 4
            || path.len() > MAX_IMAGE_PATH
            || bytes[1] != b':'
            || bytes[2] != b'\\'
            || !bytes[0].is_ascii_alphabetic()
        {
            return VersionFields::default();
        }
        let wide_path = wide(path);
        let count =
            unsafe { GetFileVersionInfoSizeW(wide_path.as_ptr(), std::ptr::null_mut()) } as usize;
        if count == 0 || count > MAX_VERSION_BYTES {
            return VersionFields::default();
        }
        let mut buffer = vec![0u8; count];
        if unsafe {
            GetFileVersionInfoW(
                wide_path.as_ptr(),
                0,
                count as u32,
                buffer.as_mut_ptr().cast(),
            )
        } == 0
        {
            return VersionFields::default();
        }
        let mut translations = translations(&buffer);
        translations.extend_from_slice(&[(0x0409, 0x04B0), (0x0409, 0x04E4), (0x0000, 0x04B0)]);
        VersionFields {
            company: field(&buffer, &translations, "CompanyName"),
            description: field(&buffer, &translations, "FileDescription"),
            product: field(&buffer, &translations, "ProductName"),
            file_version: field(&buffer, &translations, "FileVersion"),
            product_version: field(&buffer, &translations, "ProductVersion"),
            original_filename: field(&buffer, &translations, "OriginalFilename"),
        }
    }
}

/// Fast, query-only process image lookup for the hashing/reputation path.
/// Unlike inspect(), never touches WMI or VERSIONINFO and keeps a single
/// HANDLE pinned while checking start time and liveness. This avoids adding
/// multi-hundred-millisecond WMI latency to every reputation query.
#[cfg(windows)]
pub fn fast_executable_path(pid: u32, started_at: u64) -> Result<String, String> {
    fast_executable_path_matching(pid, |ticks| {
        crate::process_control::filetime_unix_seconds(ticks) == started_at
    })
}

/// Sampler metadata may be captured a moment before OpenProcess. Compare
/// *exact* creation ticks to reject PID reuse even within the same second.
#[cfg(windows)]
// The lib target calls this from `monitor.rs`; the read-only `#[path]` lane
// harnesses compile this file without that caller, so it is unused only there.
#[allow(dead_code)]
pub(crate) fn fast_executable_path_exact(pid: u32, creation_ticks: u64) -> Result<String, String> {
    fast_executable_path_matching(pid, |ticks| ticks == creation_ticks)
}

#[cfg(windows)]
fn fast_executable_path_matching(
    pid: u32,
    matches_creation: impl FnOnce(u64) -> bool,
) -> Result<String, String> {
    use windows_sys::Win32::Foundation::{CloseHandle, FILETIME};
    use windows_sys::Win32::System::Threading::{
        GetExitCodeProcess, GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
        QueryFullProcessImageNameW,
    };
    if pid == 0 {
        return Err("Invalid process ID".into());
    }
    let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
    if handle.is_null() {
        return Err(format!(
            "Cannot inspect process {pid}: {}",
            std::io::Error::last_os_error()
        ));
    }
    let result = (|| {
        let blank = || FILETIME {
            dwLowDateTime: 0,
            dwHighDateTime: 0,
        };
        let (mut created, mut exited, mut kernel, mut user) = (blank(), blank(), blank(), blank());
        if unsafe { GetProcessTimes(handle, &mut created, &mut exited, &mut kernel, &mut user) }
            == 0
        {
            return Err("Process creation identity unavailable".into());
        }
        let ticks = (u64::from(created.dwHighDateTime) << 32) | u64::from(created.dwLowDateTime);
        if !matches_creation(ticks) {
            return Err("Process identity changed since selection".into());
        }
        let mut exit_code = 0u32;
        if unsafe { GetExitCodeProcess(handle, &mut exit_code) } == 0 || exit_code != 259 {
            return Err("Process exited before reputation inspection".into());
        }
        let mut buffer = vec![0u16; MAX_IMAGE_PATH];
        let mut capacity = buffer.len() as u32;
        if unsafe { QueryFullProcessImageNameW(handle, 0, buffer.as_mut_ptr(), &mut capacity) } == 0
            || capacity == 0
            || capacity as usize > buffer.len()
        {
            return Err("Process image path unavailable".into());
        }
        let path = String::from_utf16_lossy(&buffer[..capacity as usize]);
        // Reject exit or selection races; the exact kernel object is still pinned.
        if unsafe { GetExitCodeProcess(handle, &mut exit_code) } == 0 || exit_code != 259 {
            return Err("Process exited during reputation inspection".into());
        }
        Ok(path)
    })();
    unsafe {
        CloseHandle(handle);
    }
    result
}
#[cfg(not(windows))]
pub fn fast_executable_path(_pid: u32, _started_at: u64) -> Result<String, String> {
    Err("Fast process image lookup requires Windows".into())
}

#[cfg(windows)]
pub fn inspect(pid: u32, started_at: u64, exact_ticks: Option<&str>) -> Result<ImageMetadata, String> {
    use windows_sys::Win32::Foundation::{CloseHandle, FILETIME};
    use windows_sys::Win32::System::Threading::{
        GetExitCodeProcess, GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
        QueryFullProcessImageNameW,
    };
    if pid == 0 {
        return Err("Invalid process ID".into());
    }
    let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
    if handle.is_null() {
        return Err(format!(
            "Cannot open process {pid}: {}",
            std::io::Error::last_os_error()
        ));
    }
    let result = (|| {
        let blank = || FILETIME {
            dwLowDateTime: 0,
            dwHighDateTime: 0,
        };
        let (mut created, mut exited, mut kernel, mut user) = (blank(), blank(), blank(), blank());
        if unsafe { GetProcessTimes(handle, &mut created, &mut exited, &mut kernel, &mut user) }
            == 0
        {
            return Err(format!(
                "Process identity unavailable: {}",
                std::io::Error::last_os_error()
            ));
        }
        let ticks = (u64::from(created.dwHighDateTime) << 32) | u64::from(created.dwLowDateTime);
        if crate::process_control::filetime_unix_seconds(ticks) != started_at
            || exact_ticks.is_some_and(|expected| expected != ticks.to_string())
        {
            return Err(
                "Process changed since selection; refresh before inspecting its image.".into(),
            );
        }
        let mut path = vec![0u16; MAX_IMAGE_PATH];
        let mut capacity = path.len() as u32;
        let executable =
            if unsafe { QueryFullProcessImageNameW(handle, 0, path.as_mut_ptr(), &mut capacity) }
                != 0
                && capacity > 0
                && capacity as usize <= path.len()
            {
                Some(String::from_utf16_lossy(&path[..capacity as usize]))
            } else {
                None
            };
        let (command_line, command_line_truncated, command_line_note) = command_line_for(pid);
        let fields = executable
            .as_deref()
            .map(winversion::read)
            .unwrap_or_default();
        // The WMI and resource queries can take seconds. Recheck the SAME
        // kernel process object to reject process exit/reuse before publishing.
        let (mut check_created, mut check_exited, mut check_kernel, mut check_user) =
            (blank(), blank(), blank(), blank());
        if unsafe {
            GetProcessTimes(
                handle,
                &mut check_created,
                &mut check_exited,
                &mut check_kernel,
                &mut check_user,
            )
        } == 0
            || ((u64::from(check_created.dwHighDateTime) << 32)
                | u64::from(check_created.dwLowDateTime))
                != ticks
        {
            return Err("Process identity changed during inspection; refresh and retry.".into());
        }
        let mut exit_code = 0u32;
        if unsafe { GetExitCodeProcess(handle, &mut exit_code) } == 0 || exit_code != 259 {
            return Err(
                "Selected process exited during metadata collection; refresh and retry.".into(),
            );
        }
        Ok(ImageMetadata {
            pid,
            creation_ticks: ticks.to_string(),
            executable_path: executable,
            command_line,
            command_line_truncated,
            command_line_note,
            company_name: fields.company,
            file_description: fields.description,
            product_name: fields.product,
            file_version: fields.file_version,
            product_version: fields.product_version,
            original_filename: fields.original_filename,
            publisher_verified: false,
            command_line_source: "Windows Win32_Process (WMI)",
            version_source: "Executable VERSIONINFO resource (not signature verified)",
        })
    })();
    unsafe {
        CloseHandle(handle);
    }
    result
}
#[cfg(not(windows))]
pub fn inspect(_pid: u32, _started_at: u64, _exact_ticks: Option<&str>) -> Result<ImageMetadata, String> {
    Err("Process image inspection requires Windows".into())
}

/// Read-only observation deliberately permits Task's own process. Never
/// relax the termination-oriented process_control API to support hashing.
#[cfg(windows)]
pub fn observe_creation_ticks(pid: u32) -> Result<u64, String> {
    use windows_sys::Win32::Foundation::{CloseHandle, FILETIME};
    use windows_sys::Win32::System::Threading::{
        GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    if pid == 0 {
        return Err("Invalid process ID".into());
    }
    let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
    if handle.is_null() {
        return Err(format!(
            "Process unavailable: {}",
            std::io::Error::last_os_error()
        ));
    }
    let blank = || FILETIME {
        dwLowDateTime: 0,
        dwHighDateTime: 0,
    };
    let (mut created, mut exited, mut kernel, mut user) = (blank(), blank(), blank(), blank());
    let ok = unsafe { GetProcessTimes(handle, &mut created, &mut exited, &mut kernel, &mut user) };
    unsafe {
        CloseHandle(handle);
    }
    if ok == 0 {
        return Err(format!(
            "Process identity unavailable: {}",
            std::io::Error::last_os_error()
        ));
    }
    Ok((u64::from(created.dwHighDateTime) << 32) | u64::from(created.dwLowDateTime))
}

#[cfg(test)]
mod tests {
    use super::limited;
    #[test]
    fn caps_commandline_on_utf8_boundaries() {
        let text = format!("{}.exe {}", "x".repeat(32000), "🌎".repeat(300));
        let (limited, truncated) = limited(Some(text), 32768);
        assert!(truncated);
        assert!(limited.unwrap().len() <= 32768);
    }
    #[cfg(windows)]
    #[test]
    fn same_second_identity_mismatch_is_rejected_before_wmi_or_version_io() {
        use windows_sys::Win32::Foundation::FILETIME;
        use windows_sys::Win32::System::Threading::{GetCurrentProcess, GetProcessTimes};
        let blank=|| FILETIME {dwLowDateTime:0,dwHighDateTime:0};
        let (mut c,mut e,mut k,mut u)=(blank(),blank(),blank(),blank());
        assert_ne!(unsafe {GetProcessTimes(GetCurrentProcess(),&mut c,&mut e,&mut k,&mut u)},0);
        let ticks=(u64::from(c.dwHighDateTime)<<32)|u64::from(c.dwLowDateTime);
        let started=crate::process_control::filetime_unix_seconds(ticks);
        let wrong=ticks.wrapping_add(1).to_string();
        assert!(super::inspect(std::process::id(),started,Some(&wrong))
            .unwrap_err().contains("Process changed"));
    }
    /// Explicitly opt-in; prints observed latency without enforcing a
    /// machine-dependent performance threshold on CI.
    #[cfg(windows)]
    #[test]
    #[ignore = "manual Windows native-vs-WMI reputation path benchmark"]
    fn benchmark_fast_image_lookup_against_extended_metadata() {
        use std::time::Instant;
        use windows_sys::Win32::Foundation::FILETIME;
        use windows_sys::Win32::System::Threading::{GetCurrentProcess, GetProcessTimes};
        let blank = || FILETIME {
            dwLowDateTime: 0,
            dwHighDateTime: 0,
        };
        let (mut c, mut e, mut k, mut u) = (blank(), blank(), blank(), blank());
        assert_ne!(
            unsafe { GetProcessTimes(GetCurrentProcess(), &mut c, &mut e, &mut k, &mut u) },
            0
        );
        let ticks = (u64::from(c.dwHighDateTime) << 32) | u64::from(c.dwLowDateTime);
        let started = crate::process_control::filetime_unix_seconds(ticks);
        let pid = std::process::id();
        let mut native = Vec::new();
        let mut extended = Vec::new();
        for _ in 0..25 {
            let t = Instant::now();
            let path = super::fast_executable_path(pid, started).expect("Native process image");
            assert!(path.to_ascii_lowercase().ends_with(".exe"));
            native.push(t.elapsed().as_secs_f64() * 1000.);
        }
        for _ in 0..6 {
            let t = Instant::now();
            super::inspect(pid, started, Some(&ticks.to_string()))
                .expect("WMI/version metadata");
            extended.push(t.elapsed().as_secs_f64() * 1000.);
        }
        native.sort_by(f64::total_cmp);
        extended.sort_by(f64::total_cmp);
        eprintln!(
            "BENCH_NATIVE_IMAGE_MS_MEDIAN={:.3}",
            native[native.len() / 2]
        );
        eprintln!(
            "BENCH_WMI_IMAGE_MS_MEDIAN={:.3}",
            extended[extended.len() / 2]
        );
        eprintln!(
            "BENCH_FAST_IMAGE_P95_MS={:.3}",
            native[native.len() * 95 / 100]
        );
    }

    #[cfg(windows)]
    #[test]
    fn inspects_our_own_process_image_without_modification() {
        use windows_sys::Win32::{
            Foundation::FILETIME,
            System::Threading::{GetCurrentProcess, GetProcessTimes},
        };
        let blank = || FILETIME {
            dwLowDateTime: 0,
            dwHighDateTime: 0,
        };
        let (mut created, mut exited, mut kernel, mut user) = (blank(), blank(), blank(), blank());
        assert_ne!(
            unsafe {
                GetProcessTimes(
                    GetCurrentProcess(),
                    &mut created,
                    &mut exited,
                    &mut kernel,
                    &mut user,
                )
            },
            0
        );
        let ticks = (u64::from(created.dwHighDateTime) << 32) | u64::from(created.dwLowDateTime);
        let started = crate::process_control::filetime_unix_seconds(ticks);
        let result =
            super::inspect(std::process::id(), started, Some(&ticks.to_string()))
                .expect("Own image should be readable");
        assert!(
            result
                .executable_path
                .as_deref()
                .is_some_and(|path| path.to_lowercase().ends_with(".exe"))
        );
        assert!(!result.publisher_verified);
        assert_eq!(result.pid, std::process::id());
    }
}
