//! Read-only, on-demand Windows process-token attribution.
//! This is NOT part of the native 900 ms process sampler. A session number
//! does not identify an account. Never guess an identity on access denial.
use serde::Serialize;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessSecurity {
    pub pid: u32,
    pub creation_ticks: String,
    /// Canonical security principal identity, not user-visible name.
    pub user_sid: String,
    pub account_name: Option<String>,
    pub account_lookup_note: Option<String>,
    /// "default" does not mean elevated; the linked UAC token may be absent.
    pub elevation_type: Option<&'static str>,
    pub elevated: Option<bool>,
    pub source: &'static str,
}

#[cfg(windows)]
mod win {
    use super::*;
    use std::ffi::c_void;
    use std::mem::{size_of, zeroed};
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::Foundation::{CloseHandle, FILETIME, HANDLE, LocalFree};
    use windows_sys::Win32::Security::Authorization::ConvertSidToStringSidW;
    use windows_sys::Win32::Security::{
        GetTokenInformation, LookupAccountSidW, TOKEN_ELEVATION, TOKEN_QUERY, TOKEN_USER,
        TokenElevation, TokenElevationType, TokenUser,
    };
    use windows_sys::Win32::System::Threading::{
        GetExitCodeProcess, GetProcessTimes, OpenProcess, OpenProcessToken,
        PROCESS_QUERY_LIMITED_INFORMATION,
    };
    // Windows token structures are fixed ABI; cap a malicious/unexpected size.
    const MAX_TOKEN_BUFFER: usize = 65_536;
    const MAX_ACCOUNT_CHARS: usize = 512;
    const STILL_ACTIVE: u32 = 259;

    struct OwnedHandle(HANDLE);
    impl Drop for OwnedHandle {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe { CloseHandle(self.0) };
            }
        }
    }
    fn creation_ticks(handle: HANDLE) -> Result<u64, String> {
        let mut created: FILETIME = unsafe { zeroed() };
        let mut exited: FILETIME = unsafe { zeroed() };
        let mut kernel: FILETIME = unsafe { zeroed() };
        let mut user: FILETIME = unsafe { zeroed() };
        if unsafe { GetProcessTimes(handle, &mut created, &mut exited, &mut kernel, &mut user) }
            == 0
        {
            return Err(format!(
                "Windows process creation identity unavailable: {}",
                std::io::Error::last_os_error()
            ));
        }
        Ok((u64::from(created.dwHighDateTime) << 32) | u64::from(created.dwLowDateTime))
    }
    fn validate_identity(actual: u64, expected: &str) -> Result<(), String> {
        if expected.is_empty()
            || expected.len() > 20
            || expected.bytes().any(|c| !c.is_ascii_digit())
        {
            return Err("Invalid exact process creation token".into());
        }
        let value: u64 = expected
            .parse()
            .map_err(|_| "Invalid process creation token")?;
        if actual != value {
            return Err("Process identity changed; refresh the process selection.".into());
        }
        Ok(())
    }
    fn account_for(sid: *mut c_void) -> (Option<String>, Option<String>) {
        let mut name_len = 0u32;
        let mut domain_len = 0u32;
        let mut kind = 0i32;
        // First call is sizing-only, no unbounded buffers.
        unsafe {
            LookupAccountSidW(
                null(),
                sid,
                null_mut(),
                &mut name_len,
                null_mut(),
                &mut domain_len,
                &mut kind,
            )
        };
        if name_len == 0
            || name_len as usize > MAX_ACCOUNT_CHARS
            || domain_len as usize > MAX_ACCOUNT_CHARS
        {
            return (None, Some("Account name unavailable or too long".into()));
        }
        let mut name = vec![0u16; name_len as usize];
        let mut domain = vec![0u16; domain_len.max(1) as usize];
        if unsafe {
            LookupAccountSidW(
                null(),
                sid,
                name.as_mut_ptr(),
                &mut name_len,
                domain.as_mut_ptr(),
                &mut domain_len,
                &mut kind,
            )
        } == 0
        {
            return (
                None,
                Some("SID resolved, but account name lookup was denied or unavailable".into()),
            );
        }
        let n = String::from_utf16_lossy(&name[..name_len as usize]);
        let d = String::from_utf16_lossy(&domain[..domain_len as usize]);
        if n.is_empty() {
            return (None, Some("SID has no resolvable account name".into()));
        }
        (
            Some(if d.is_empty() { n } else { format!("{d}\\{n}") }),
            None,
        )
    }
    fn token_sid(token: HANDLE) -> Result<(*mut c_void, Vec<usize>), String> {
        let mut required = 0u32;
        unsafe { GetTokenInformation(token, TokenUser, null_mut(), 0, &mut required) };
        if (required as usize) < size_of::<TOKEN_USER>() || (required as usize) > MAX_TOKEN_BUFFER {
            return Err("Token User SID buffer rejected".into());
        }
        // Vec<usize> guarantees TOKEN_USER pointer alignment, unlike Vec<u8>.
        let words = (required as usize).div_ceil(size_of::<usize>());
        let mut aligned = vec![0usize; words];
        if unsafe {
            GetTokenInformation(
                token,
                TokenUser,
                aligned.as_mut_ptr().cast::<c_void>(),
                (words * size_of::<usize>()) as u32,
                &mut required,
            )
        } == 0
        {
            return Err(format!(
                "Windows TokenUser denied: {}",
                std::io::Error::last_os_error()
            ));
        }
        let user = unsafe { &*(aligned.as_ptr().cast::<TOKEN_USER>()) };
        let sid = user.User.Sid;
        if sid.is_null() {
            return Err("Windows token has no user SID".into());
        }
        Ok((sid, aligned))
    }
    fn sid_string(sid: *mut c_void) -> Result<String, String> {
        let mut raw: *mut u16 = null_mut();
        if unsafe { ConvertSidToStringSidW(sid, &mut raw) } == 0 || raw.is_null() {
            return Err(format!(
                "Cannot format process user SID: {}",
                std::io::Error::last_os_error()
            ));
        }
        // ConvertSidToStringSidW allocates with LocalAlloc.
        let mut len = 0usize;
        unsafe {
            while len < 256 && *raw.add(len) != 0 {
                len += 1
            }
        }
        let sid_string = if len == 256 {
            Err("Invalid SID string length".to_string())
        } else {
            Ok(String::from_utf16_lossy(unsafe {
                std::slice::from_raw_parts(raw, len)
            }))
        };
        unsafe { LocalFree(raw.cast()) };
        sid_string
    }
    fn elevation(token: HANDLE) -> (Option<bool>, Option<&'static str>) {
        let mut data: TOKEN_ELEVATION = unsafe { zeroed() };
        let mut bytes = 0u32;
        let elevated = (unsafe {
            GetTokenInformation(
                token,
                TokenElevation,
                (&mut data as *mut TOKEN_ELEVATION).cast::<c_void>(),
                size_of::<TOKEN_ELEVATION>() as u32,
                &mut bytes,
            )
        } != 0)
            .then_some(data.TokenIsElevated != 0);
        let mut kind = 0i32;
        bytes = 0;
        let typ = (unsafe {
            GetTokenInformation(
                token,
                TokenElevationType,
                (&mut kind as *mut i32).cast::<c_void>(),
                size_of::<i32>() as u32,
                &mut bytes,
            )
        } != 0)
            .then_some(match kind {
                1 => "default",
                2 => "full",
                3 => "limited",
                _ => "unknown",
            });
        (elevated, typ)
    }
    pub(super) fn inspect(pid: u32, expected: &str) -> Result<ProcessSecurity, String> {
        if pid == 0 {
            return Err("Cannot inspect the System Idle Process".into());
        }
        // Read-only rights only. No SeDebugPrivilege escalation.
        let process =
            OwnedHandle(unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) });
        if process.0.is_null() {
            return Err(format!(
                "Windows denied process identity query: {}",
                std::io::Error::last_os_error()
            ));
        }
        let creation = creation_ticks(process.0)?;
        validate_identity(creation, expected)?;
        let mut token_raw: HANDLE = null_mut();
        if unsafe { OpenProcessToken(process.0, TOKEN_QUERY, &mut token_raw) } == 0 {
            return Err(format!(
                "Windows denied process token access: {}",
                std::io::Error::last_os_error()
            ));
        }
        let token = OwnedHandle(token_raw);
        let (sid, sid_storage) = token_sid(token.0)?;
        let sid_value = sid_string(sid)?;
        // SID remains valid because sid_storage still owns the token-user data.
        let (account_name, account_lookup_note) = account_for(sid);
        let (elevated, elevation_type) = elevation(token.0);
        drop(sid_storage);
        // Account translation can cross a domain boundary and take time.
        // The exact process object remains pinned; reject exit/races.
        if creation_ticks(process.0)? != creation {
            return Err("Process identity changed during security inspection".into());
        }
        let mut exit_code = 0u32;
        if unsafe { GetExitCodeProcess(process.0, &mut exit_code) } == 0
            || exit_code != STILL_ACTIVE
        {
            return Err("Selected process exited during security inspection".into());
        }
        Ok(ProcessSecurity {
            pid,
            creation_ticks: creation.to_string(),
            user_sid: sid_value,
            account_name,
            account_lookup_note,
            elevated,
            elevation_type,
            source: "Windows process access token (TokenUser)",
        })
    }
    #[cfg(test)]
    mod tests {
        use super::*;
        #[test]
        fn exact_identity_rejects_same_second_pid_reuse() {
            let pid = std::process::id();
            let process =
                OwnedHandle(unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) });
            assert!(!process.0.is_null());
            let creation = creation_ticks(process.0).unwrap();
            let correct = inspect(pid, &creation.to_string()).expect("self token is queryable");
            assert_eq!(correct.pid, pid);
            assert_eq!(correct.creation_ticks, creation.to_string());
            assert!(correct.user_sid.starts_with("S-1-"));
            assert!(!correct.user_sid.is_empty());
            let wrong = creation.wrapping_add(1);
            assert!(
                inspect(pid, &wrong.to_string())
                    .unwrap_err()
                    .contains("identity changed")
            );
            assert!(
                inspect(pid, "not-a-filetime")
                    .unwrap_err()
                    .contains("Invalid")
            );
        }
    }
}

#[cfg(windows)]
pub fn inspect(pid: u32, creation_ticks: &str) -> Result<ProcessSecurity, String> {
    win::inspect(pid, creation_ticks)
}
#[cfg(not(windows))]
pub fn inspect(_pid: u32, _creation_ticks: &str) -> Result<ProcessSecurity, String> {
    Err("Process security inspection requires Windows".into())
}
