//! Explicitly enrolled, DPAPI-protected local pairing.
use std::{fs, io::{Read, Write}, path::Path};
const FILE: &str = "agent-pairing.v1.dpapi";
const MANAGEMENT_FILE: &str = "agent-management.v1";

fn management_fingerprint(token: &str) -> [u8; 32] {
    use sha2::{Digest, Sha256};
    Sha256::digest(token.as_bytes()).into()
}

pub fn management_enabled(dir: &Path, token: &str) -> bool {
    let Ok(file) = fs::File::open(dir.join(MANAGEMENT_FILE)) else { return false };
    let mut bytes = Vec::with_capacity(33);
    file.take(33).read_to_end(&mut bytes).is_ok() && bytes == management_fingerprint(token)
}

pub fn set_management(dir: &Path, token: &str, enabled: bool) -> Result<(), String> {
    let path = dir.join(MANAGEMENT_FILE);
    if !enabled {
        return match fs::remove_file(path) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(format!("Cannot clear process-management preference: {e}")),
        };
    }
    let mut file = fs::OpenOptions::new().write(true).create(true).truncate(true).open(path)
        .map_err(|e| e.to_string())?;
    file.write_all(&management_fingerprint(token)).and_then(|_| file.sync_all())
        .map_err(|e| format!("Cannot save process-management preference: {e}"))
}

#[cfg(windows)]
fn protect(bytes: &[u8], decrypt: bool) -> Result<Vec<u8>, String> {
    use windows_sys::Win32::Security::Cryptography::{
        CryptProtectData, CryptUnprotectData, CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN,
    };
    use windows_sys::Win32::Foundation::LocalFree;
    use std::ptr::{null, null_mut};
    let input = CRYPT_INTEGER_BLOB { cbData: bytes.len() as u32, pbData: bytes.as_ptr() as *mut u8 };
    let mut output = CRYPT_INTEGER_BLOB { cbData: 0, pbData: null_mut() };
    let ok = unsafe {
        if decrypt {
            CryptUnprotectData(&input, null_mut(), null(), null(), null(), CRYPTPROTECT_UI_FORBIDDEN, &mut output)
        } else {
            CryptProtectData(&input, null(), null(), null(), null(), CRYPTPROTECT_UI_FORBIDDEN, &mut output)
        }
    };
    if ok == 0 { return Err("Windows could not protect or unlock the Task pairing".into()); }
    let result = if output.pbData.is_null() || output.cbData == 0 || output.cbData > 16_384 {
        Err("Invalid pairing data returned by Windows".into())
    } else {
        Ok(unsafe { std::slice::from_raw_parts(output.pbData, output.cbData as usize) }.to_vec())
    };
    if !output.pbData.is_null() { unsafe { LocalFree(output.pbData.cast()); } }
    result
}

#[cfg(windows)]
pub fn load_or_create(dir: &Path) -> Result<[u8; 32], String> {
    let path = dir.join(FILE);
    match fs::File::open(&path) {
        Ok(file) => {
            let mut encrypted = Vec::new();
            file.take(16_385).read_to_end(&mut encrypted).map_err(|e| format!("Cannot read pairing: {e}"))?;
            if encrypted.is_empty() || encrypted.len() > 16_384 { return Err("Invalid stored Task pairing".into()); }
            protect(&encrypted, true)?.try_into().map_err(|_| "Invalid pairing length".into())
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            let bytes = crate::agent_bridge::secure_random()?;
            let encrypted = protect(&bytes, false)?;
            fs::create_dir_all(dir).map_err(|e| e.to_string())?;
            let mut file = fs::OpenOptions::new().write(true).create_new(true).open(&path).map_err(|e| e.to_string())?;
            if let Err(e) = file.write_all(&encrypted).and_then(|_| file.sync_all()) {
                drop(file);
                let _ = fs::remove_file(&path);
                return Err(format!("Cannot save Task pairing: {e}"));
            }
            Ok(bytes)
        }
        Err(e) => Err(format!("Cannot open Task pairing: {e}")),
    }
}

#[cfg(not(windows))]
pub fn load_or_create(_: &Path) -> Result<[u8; 32], String> { Err("Task pairing requires Windows".into()) }

pub fn revoke(dir: &Path) -> Result<(), String> {
    let management = set_management(dir, "", false);
    let pairing = match fs::remove_file(dir.join(FILE)) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("Cannot revoke Task pairing: {e}")),
    };
    pairing.and(management)
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    #[test]
    fn pairing_survives_relaunch_and_rotates_on_revoke() {
        let dir = std::env::temp_dir().join(format!("task-pairing-{}-{}", std::process::id(), std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
        let first = load_or_create(&dir).unwrap();
        assert_eq!(first, load_or_create(&dir).unwrap());
        let disk = fs::read(dir.join(FILE)).unwrap();
        assert!(!disk.windows(first.len()).any(|w| w == first));
        assert!(!management_enabled(&dir, "first"));
        set_management(&dir, "first", true).unwrap();
        assert!(management_enabled(&dir, "first"));
        assert!(!management_enabled(&dir, "other"));
        revoke(&dir).unwrap();
        assert!(!management_enabled(&dir, "first"));
        assert_ne!(first, load_or_create(&dir).unwrap());
        fs::write(dir.join(FILE), b"invalid").unwrap();
        assert!(load_or_create(&dir).is_err());
        fs::remove_dir_all(dir).unwrap();
    }
}
