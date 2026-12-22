//! Verify the actual Authenticode signature with native Windows APIs (no PowerShell).
//! Windows trust *and* the signing certificate's organization must match.
#[cfg(windows)]
pub fn verify_microsoft_signature(path: &std::path::Path) -> Result<(), String> {
    use std::{ffi::c_void, mem::size_of, os::windows::ffi::OsStrExt, ptr};
    use windows_sys::Win32::Security::{
        Cryptography::{CERT_NAME_ATTR_TYPE, CertGetNameStringW, szOID_ORGANIZATION_NAME},
        WinTrust::{
            WINTRUST_ACTION_GENERIC_VERIFY_V2, WINTRUST_DATA, WINTRUST_DATA_0, WINTRUST_FILE_INFO,
            WTD_CACHE_ONLY_URL_RETRIEVAL, WTD_CHOICE_FILE, WTD_DISABLE_MD2_MD4,
            WTD_REVOCATION_CHECK_NONE, WTD_REVOKE_NONE, WTD_STATEACTION_CLOSE,
            WTD_STATEACTION_VERIFY, WTD_UI_NONE, WTHelperGetProvCertFromChain,
            WTHelperGetProvSignerFromChain, WTHelperProvDataFromStateData, WinVerifyTrust,
        },
    };
    if !path.is_absolute() || !path.is_file() {
        return Err("Sigcheck verification requires an existing absolute file path".into());
    }
    let wide_path: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    let mut file = WINTRUST_FILE_INFO {
        cbStruct: size_of::<WINTRUST_FILE_INFO>() as u32,
        pcwszFilePath: wide_path.as_ptr(),
        hFile: ptr::null_mut(),
        pgKnownSubject: ptr::null_mut(),
    };
    let mut data = WINTRUST_DATA {
        cbStruct: size_of::<WINTRUST_DATA>() as u32,
        dwUIChoice: WTD_UI_NONE,
        fdwRevocationChecks: WTD_REVOKE_NONE,
        dwUnionChoice: WTD_CHOICE_FILE,
        Anonymous: WINTRUST_DATA_0 { pFile: &mut file },
        dwStateAction: WTD_STATEACTION_VERIFY,
        // Do not fetch certificates/CRLs over the network during trust checks.
        dwProvFlags: WTD_CACHE_ONLY_URL_RETRIEVAL | WTD_REVOCATION_CHECK_NONE | WTD_DISABLE_MD2_MD4,
        ..Default::default()
    };
    let mut action = WINTRUST_ACTION_GENERIC_VERIFY_V2;
    // WinVerifyTrust's Win32 return code means ONLY exactly 0 is success.
    let status = unsafe {
        WinVerifyTrust(
            ptr::null_mut(),
            &mut action,
            (&mut data as *mut WINTRUST_DATA).cast::<c_void>(),
        )
    };
    let result = (|| {
        if status != 0 {
            return Err(format!(
                "Sigcheck Windows Authenticode verification failed (0x{:08X})",
                status as u32
            ));
        }
        if data.hWVTStateData.is_null() {
            return Err("Windows Authenticode provider did not return signer state".into());
        }
        // Signer pointers remain valid until STATEACTION_CLOSE.
        let provider = unsafe { WTHelperProvDataFromStateData(data.hWVTStateData) };
        if provider.is_null() {
            return Err("Cannot inspect Authenticode provider state".into());
        }
        let signer = unsafe { WTHelperGetProvSignerFromChain(provider, 0, 0, 0) };
        if signer.is_null() {
            return Err("Authenticode signer is missing".into());
        }
        if unsafe { (*signer).csCertChain } == 0 {
            return Err("Authenticode signer certificate chain is empty".into());
        }
        let signer_cert = unsafe { WTHelperGetProvCertFromChain(signer, 0) };
        if signer_cert.is_null() {
            return Err("Authenticode signing certificate is missing".into());
        }
        let context = unsafe { (*signer_cert).pCert };
        if context.is_null() {
            return Err("Authenticode signer certificate is unavailable".into());
        }
        let mut organization = [0u16; 256];
        let count = unsafe {
            CertGetNameStringW(
                context,
                CERT_NAME_ATTR_TYPE,
                0,
                szOID_ORGANIZATION_NAME.cast::<c_void>(),
                organization.as_mut_ptr(),
                organization.len() as u32,
            )
        } as usize;
        if count < 2 || count > organization.len() {
            return Err("Signing certificate has no organization name".into());
        }
        let name = String::from_utf16(&organization[..count - 1])
            .map_err(|_| "Invalid organization name in signer certificate")?;
        if name != "Microsoft Corporation" {
            return Err("Sigcheck executable was not signed by Microsoft Corporation".into());
        }
        Ok(())
    })();
    if !data.hWVTStateData.is_null() {
        data.dwStateAction = WTD_STATEACTION_CLOSE;
        let closed = unsafe {
            WinVerifyTrust(
                ptr::null_mut(),
                &mut action,
                (&mut data as *mut WINTRUST_DATA).cast::<c_void>(),
            )
        };
        if closed != 0 && result.is_ok() {
            return Err(format!(
                "Windows Authenticode state could not be released (0x{:08X})",
                closed as u32
            ));
        }
    }
    result
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    #[test]
    fn rejects_unsigned_own_test_binary() {
        let path = std::env::current_exe().expect("running test executable");
        assert!(verify_microsoft_signature(&path).is_err());
    }
    #[test]
    fn accepts_valid_installed_sigcheck_when_available() {
        if let Some(path) = crate::sigcheck_provider::find_sigcheck() {
            verify_microsoft_signature(std::path::Path::new(&path))
                .expect("installed Microsoft Sigcheck must validate natively");
        }
    }
    #[test]
    fn rejects_a_tampered_copy_of_microsoft_signed_sigcheck() {
        use std::{
            fs,
            io::{Read, Seek, SeekFrom, Write},
        };
        let Some(source) = crate::sigcheck_provider::find_sigcheck() else {
            return;
        };
        let copy = std::env::temp_dir().join(format!(
            "task-authenticode-tamper-{}-{}.exe",
            std::process::id(),
            std::thread::current().name().unwrap_or("test").len()
        ));
        struct DeleteOnExit(std::path::PathBuf);
        impl Drop for DeleteOnExit {
            fn drop(&mut self) {
                let _ = fs::remove_file(&self.0);
            }
        }
        let _delete = DeleteOnExit(copy.clone());
        fs::copy(source, &copy).expect("copy signed executable to temporary test file");
        verify_microsoft_signature(&copy).expect("untampered signed executable remains trusted");
        // PE image code is Authenticode-hashed, unlike the signature and
        // checksum header. Alter a byte in the mapped image, not the signature.
        let mut file = fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(&copy)
            .unwrap();
        file.seek(SeekFrom::Start(4096)).unwrap();
        let mut byte = [0u8; 1];
        file.read_exact(&mut byte).unwrap();
        file.seek(SeekFrom::Start(4096)).unwrap();
        file.write_all(&[byte[0] ^ 1]).unwrap();
        file.sync_all().unwrap();
        drop(file);
        assert!(
            verify_microsoft_signature(&copy).is_err(),
            "Tampered signed images must be rejected before execution"
        );
    }
}
