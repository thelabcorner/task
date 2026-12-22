//! Common fail-closed safety check for native process mutations.
//! A PID>4 is NOT sufficient proof that a process is safe to modify.
#[cfg(windows)]
pub fn require_unprotected_process(
    handle: windows_sys::Win32::Foundation::HANDLE,
) -> Result<(), String> {
    use std::ffi::c_void;
    use std::mem::size_of;
    use windows_sys::Win32::System::Threading::{
        GetProcessInformation, IsProcessCritical, PROCESS_PROTECTION_LEVEL_INFORMATION,
        PROTECTION_LEVEL_NONE, ProcessProtectionLevelInfo,
    };
    let mut critical = 0i32;
    if unsafe { IsProcessCritical(handle, &mut critical) } == 0 {
        return Err(format!(
            "Cannot verify whether process is Windows-critical: {}",
            std::io::Error::last_os_error()
        ));
    }
    if critical != 0 {
        return Err("Windows marks this process as critical; Task refuses to modify it".into());
    }
    let mut protection = PROCESS_PROTECTION_LEVEL_INFORMATION { ProtectionLevel: 0 };
    if unsafe {
        GetProcessInformation(
            handle,
            ProcessProtectionLevelInfo,
            (&mut protection as *mut PROCESS_PROTECTION_LEVEL_INFORMATION).cast::<c_void>(),
            size_of::<PROCESS_PROTECTION_LEVEL_INFORMATION>() as u32,
        )
    } == 0
    {
        return Err(format!(
            "Cannot verify process protection level: {}",
            std::io::Error::last_os_error()
        ));
    }
    if protection.ProtectionLevel != PROTECTION_LEVEL_NONE {
        return Err("Windows protected/PPL processes cannot be modified by Task".into());
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    #[cfg(windows)]
    #[test]
    fn current_unprotected_test_process_can_be_classified_without_mutation() {
        use windows_sys::Win32::System::Threading::GetCurrentProcess;
        let h = unsafe { GetCurrentProcess() };
        super::require_unprotected_process(h)
            .expect("current ordinary process should be noncritical and not PPL");
    }
}
