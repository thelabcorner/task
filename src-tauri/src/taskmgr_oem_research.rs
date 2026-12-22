//! Verified original Windows Task Manager launch paths. Ordinary launches use
//! the system executable without a debugger; the existing IFEO escape remains
//! confined to the standalone bridge process.
//!
//! Important: Cargo.toml needs windows-sys feature
//! `Win32_System_Diagnostics_Debug` when this module is included.
//!
//! Microsoft documents the debug creation flags and the detach APIs; the
//! combination is also used by Process Hacker's original-manager launch path.
//! Avoid undocumented process-PEB mutation inside Tauri; if the DEBUG flags do
//! not bypass IFEO in the intended environment, report failure rather than
//! attempting a recursive taskmgr.exe spawn.

#![cfg(windows)]

use std::{
    ffi::OsString,
    mem,
    os::windows::ffi::{OsStrExt, OsStringExt},
    path::{Path, PathBuf},
    ptr,
};

use windows_sys::Win32::{
    Foundation::{CloseHandle, GetLastError, HANDLE},
    System::{
        Diagnostics::Debug::{DebugActiveProcessStop, DebugSetProcessKillOnExit},
        SystemInformation::GetSystemDirectoryW,
        Threading::{
            CreateProcessW, QueryFullProcessImageNameW, DEBUG_ONLY_THIS_PROCESS,
            DEBUG_PROCESS, PROCESS_INFORMATION, PROCESS_NAME_WIN32, STARTUPINFOW,
        },
    },
};

fn original_taskmgr_path() -> Result<PathBuf, String> {
    // Resolve Microsoft's actual system directory without trusting PATH or
    // a caller-controlled command-line/environment value.
    let mut buffer = vec![0u16; 1024];
    let written = unsafe { GetSystemDirectoryW(buffer.as_mut_ptr(), buffer.len() as u32) };
    if written == 0 || written as usize >= buffer.len() {
        return Err(format!(
            "GetSystemDirectoryW failed or exceeded buffer (Windows error {})",
            unsafe { GetLastError() }
        ));
    }
    buffer.truncate(written as usize);
    Ok(PathBuf::from(OsString::from_wide(&buffer)).join("Taskmgr.exe"))
}

/// Require the actual canonical executable path, not merely the process name
/// or the requested CreateProcessW image. An active IFEO debugger may cause a
/// different executable to launch, even if debugging and detaching succeed.
fn canonical_native_image_identity(path: &Path) -> Result<String, String> {
    let resolved = std::fs::canonicalize(path)
        .map_err(|error| format!("Cannot resolve executable {}: {error}", path.display()))?;
    let spelling = resolved.to_string_lossy().replace('/', "\\");
    Ok(spelling
        .strip_prefix(r"\\?\")
        .unwrap_or(&spelling)
        .to_ascii_lowercase())
}

fn verify_oem_process_image(process: HANDLE, target: &Path) -> Result<(), String> {
    let mut buffer = vec![0u16; 32_768];
    let mut length = buffer.len() as u32;
    let queried = unsafe {
        QueryFullProcessImageNameW(
            process, PROCESS_NAME_WIN32, buffer.as_mut_ptr(), &mut length,
        )
    };
    if queried == 0 || length == 0 || length as usize >= buffer.len() {
        return Err(format!(
            "Cannot verify the newly launched OEM process image (Windows error {})",
            unsafe { GetLastError() }
        ));
    }
    let actual = PathBuf::from(OsString::from_wide(&buffer[..length as usize]));
    let actual_image = canonical_native_image_identity(&actual)?;
    let expected_image = canonical_native_image_identity(target)?;
    if actual_image != expected_image {
        return Err(format!(
            "OEM bypass was re-intercepted or redirected: created image {} instead of {}",
            actual.display(), target.display()
        ));
    }
    Ok(())
}

/// Caller must first establish that IFEO is disabled. Start suspended so a
/// concurrent registry change cannot make us execute an unverified child.
/// No debugger, helper executable, shell, registry write or privilege change.
pub(crate) fn launch_system_task_manager() -> Result<u32, String> {
    use windows_sys::Win32::System::Threading::{CREATE_SUSPENDED, ResumeThread, TerminateProcess};
    let target = original_taskmgr_path()?;
    let image: Vec<u16> = target.as_os_str().encode_wide().chain(Some(0)).collect();
    let directory: Vec<u16> = target.parent().ok_or("Missing system directory")?.as_os_str().encode_wide().chain(Some(0)).collect();
    let mut startup: STARTUPINFOW = unsafe { mem::zeroed() };
    startup.cb = mem::size_of::<STARTUPINFOW>() as u32;
    let mut info: PROCESS_INFORMATION = unsafe { mem::zeroed() };
    let started = unsafe { CreateProcessW(image.as_ptr(), ptr::null_mut(), ptr::null(), ptr::null(),
        0, CREATE_SUSPENDED, ptr::null(), directory.as_ptr(), &startup, &mut info) };
    if started == 0 {
        let code = unsafe { GetLastError() };
        return Err(if code == 740 {
            "Windows requires elevation to start Task Manager from this token. Open it from Windows or run Task as administrator.".into()
        } else { format!("Cannot start Windows Task Manager (Windows error {code})") });
    }
    let result = verify_oem_process_image(info.hProcess, &target).and_then(|()| {
        let previous = unsafe { ResumeThread(info.hThread) };
        if previous == 1 { Ok(info.dwProcessId) }
        else { Err(format!("Cannot resume verified Windows Task Manager (suspend count {previous}, Windows error {})", unsafe { GetLastError() })) }
    });
    let result = match result {
        Err(error) => {
            // Only the newly created child, never an existing Task Manager.
            if unsafe { TerminateProcess(info.hProcess, 1) } == 0 {
                Err(format!("{error}; could not discard the newly created child (Windows error {})", unsafe { GetLastError() }))
            } else { Err(error) }
        }
        ok => ok,
    };
    unsafe { CloseHandle(info.hThread); CloseHandle(info.hProcess); }
    result
}

/// Launch Microsoft's original Task Manager without recursively invoking the
/// TaskManagerBridge registered in IFEO.
///
/// The caller must be a small standalone process with a bounded execution
/// lifetime, not the Tauri renderer event loop. This routine does not touch
/// registry entries, manipulate Windows system files, or elevate itself.
///
/// Returns the OEM process ID only after debugger detachment AND verification
/// that the created process image is genuinely System32 Taskmgr.exe. A
/// successful CreateProcessW/debug detach by itself is insufficient.
pub fn launch_original_task_manager() -> Result<u32, String> {
    let target = original_taskmgr_path()?;
    let image: Vec<u16> = target.as_os_str().encode_wide().chain(Some(0)).collect();
    let mut startup: STARTUPINFOW = unsafe { mem::zeroed() };
    startup.cb = mem::size_of::<STARTUPINFOW>() as u32;
    let mut info: PROCESS_INFORMATION = unsafe { mem::zeroed() };

    let started = unsafe {
        CreateProcessW(
            image.as_ptr(),
            ptr::null_mut(), // lpCommandLine; only trusted system executable
            ptr::null(),
            ptr::null(),
            0, // no inherited handles
            DEBUG_PROCESS | DEBUG_ONLY_THIS_PROCESS,
            ptr::null(),
            ptr::null(),
            &startup,
            &mut info,
        )
    };
    if started == 0 {
        return Err(format!(
            "Cannot launch original Windows Task Manager (Windows error {})",
            unsafe { GetLastError() }
        ));
    }

    // IFEO may have intercepted this CreateProcessW and launched a different
    // debugger image. Verify while the actual process handle is still valid,
    // and never report a successful OEM escape for a non-OEM executable.
    let image_identity = verify_oem_process_image(info.hProcess, &target);

    // Once detached, the OEM should continue normally. Avoid leaving a
    // debugee suspended or terminated simply because this short-lived bridge
    // exits. Process Hacker uses the same order for its IFEO escape path.
    unsafe {
        let _ = DebugSetProcessKillOnExit(0);
    }
    let detached = unsafe { DebugActiveProcessStop(info.dwProcessId) };
    let failure = if detached == 0 {
        let code = unsafe { GetLastError() };
        // If detach fails, do not falsely claim OEM availability.
        // Restore default debuggee kill-on-exit as best effort; the bridge
        // should report the failure and offer independent IFEO disable.
        unsafe {
            let _ = DebugSetProcessKillOnExit(1);
        }
        Some(code)
    } else {
        None
    };

    unsafe {
        if !info.hThread.is_null() {
            let _ = CloseHandle(info.hThread);
        }
        if !info.hProcess.is_null() {
            let _ = CloseHandle(info.hProcess);
        }
    }
    if let Some(error) = failure {
        Err(format!(
            "Original Task Manager launched but debug detach failed (Windows error {error})"
        ))
    } else {
        image_identity.map(|()| info.dwProcessId)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn oem_identity_requires_the_actual_system_image_not_just_a_name() {
        let system = original_taskmgr_path().expect("Windows System32 Taskmgr");
        let expected = canonical_native_image_identity(&system).unwrap();
        assert_eq!(expected, canonical_native_image_identity(&system).unwrap());
        let this_executable = std::env::current_exe().expect("test executable");
        assert_ne!(
            expected, canonical_native_image_identity(&this_executable).unwrap(),
            "a bridge or other executable cannot be accepted as original Taskmgr"
        );
    }
}
