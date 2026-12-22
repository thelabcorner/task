//! Conservative, read-only NTFS ownership/DACL gate for enabling machine-wide
//! Image File Execution Options. A Program Files spelling alone does not prove
//! that an installation is protected from modification by ordinary users.
//!
//! This module is intentionally NOT used when disabling IFEO; recovery must
//! remain possible even after files or access control entries are damaged.

use std::ffi::c_void;
use std::mem::{offset_of, size_of};
use std::os::windows::ffi::OsStrExt;
use std::path::Path;
use std::ptr::null_mut;

use windows_sys::Win32::Foundation::LocalFree;
use windows_sys::Win32::Security::Authorization::{
    ConvertSidToStringSidW, GetNamedSecurityInfoW, SE_FILE_OBJECT,
};
use windows_sys::Win32::Security::{
    ACL, ACCESS_ALLOWED_ACE, ACE_HEADER, DACL_SECURITY_INFORMATION, GetAce,
    GetLengthSid, GetSecurityDescriptorLength, IsValidAcl, IsValidSecurityDescriptor,
    IsValidSid, OWNER_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR, PSID,
};

// Access masks are Windows FILE_* and standard rights. Reject every way an
// ordinary principal can overwrite, delete, relocate or change ACL/ownership
// on a directory or executable. GENERIC_READ / GENERIC_EXECUTE are safe.
const MUTATING_ACCESS: u32 =
    0x0000_0002 | // FILE_WRITE_DATA / FILE_ADD_FILE
    0x0000_0004 | // FILE_APPEND_DATA / FILE_ADD_SUBDIRECTORY
    0x0000_0010 | // FILE_WRITE_EA
    0x0000_0040 | // FILE_DELETE_CHILD
    0x0000_0100 | // FILE_WRITE_ATTRIBUTES
    0x0001_0000 | // DELETE
    0x0004_0000 | // WRITE_DAC
    0x0008_0000 | // WRITE_OWNER
    0x0100_0000 | // ACCESS_SYSTEM_SECURITY
    0x0200_0000 | // MAXIMUM_ALLOWED
    0x1000_0000 | // GENERIC_ALL
    0x4000_0000;  // GENERIC_WRITE

const ACCESS_ALLOWED_ACE_KIND: u8 = 0;
const ACCESS_DENIED_ACE_KIND: u8 = 1;
const INHERIT_ONLY_ACE_FLAG: u8 = 0x08;
const INHERITED_ACE_FLAG: u8 = 0x10;
const MAX_SECURITY_DESCRIPTOR_BYTES: u32 = 1024 * 1024;

// The only trusted mutable principals. A file owner can always replace its
// DACL, so ownership must also be restricted to this set.
const SYSTEM: &str = "S-1-5-18";
const ADMINISTRATORS: &str = "S-1-5-32-544";
const TRUSTED_INSTALLER: &str =
    "S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464";
const CREATOR_OWNER: &str = "S-1-3-0";

fn is_trusted_owner(sid: &str) -> bool {
    matches!(sid, SYSTEM | ADMINISTRATORS | TRUSTED_INSTALLER)
}

fn can_grant_write(sid: &str, inherit_only: bool) -> bool {
    is_trusted_owner(sid) || (sid == CREATOR_OWNER && inherit_only)
}

fn validate_ace_policy(
    sid: &str,
    allowed: bool,
    mask: u32,
    inherit_only: bool,
) -> Result<(), String> {
    // Deny entries never grant additional write access. Every other ACE kind
    // is rejected by the caller; object/callback ACE masks are not guessed.
    if allowed && mask & MUTATING_ACCESS != 0 && !can_grant_write(sid, inherit_only) {
        return Err(format!(
            "NTFS permissions grant modification/control to an untrusted principal ({sid})"
        ));
    }
    Ok(())
}

struct OwnedSecurityDescriptor(PSECURITY_DESCRIPTOR);
impl Drop for OwnedSecurityDescriptor {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe { LocalFree(self.0.cast()) };
        }
    }
}

fn sid_to_string(sid: PSID) -> Result<String, String> {
    if sid.is_null() || unsafe { IsValidSid(sid) } == 0 {
        return Err("missing or invalid NTFS owner/ACE SID".into());
    }
    let mut raw = null_mut::<u16>();
    if unsafe { ConvertSidToStringSidW(sid, &mut raw) } == 0 || raw.is_null() {
        return Err(format!(
            "Cannot interpret NTFS SID: {}", std::io::Error::last_os_error()
        ));
    }
    let mut len = 0usize;
    unsafe {
        while len < 256 && *raw.add(len) != 0 {
            len += 1;
        }
    }
    let result = if len == 256 {
        Err("Unexpectedly long NTFS SID string".to_string())
    } else {
        String::from_utf16(unsafe { std::slice::from_raw_parts(raw, len) })
            .map_err(|_| "Malformed NTFS SID UTF-16".to_string())
    };
    unsafe { LocalFree(raw.cast()) };
    result
}

pub(crate) fn verify_protected_acl(path: &Path) -> Result<(), String> {
    let text: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    let mut owner: PSID = null_mut();
    let mut dacl: *mut ACL = null_mut();
    let mut raw_sd: PSECURITY_DESCRIPTOR = null_mut();
    let status = unsafe {
        GetNamedSecurityInfoW(
            text.as_ptr(),
            SE_FILE_OBJECT,
            OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
            &mut owner,
            null_mut(),
            &mut dacl,
            null_mut(),
            &mut raw_sd,
        )
    };
    let sd = OwnedSecurityDescriptor(raw_sd);
    if status != 0 || sd.0.is_null() {
        return Err(format!(
            "Cannot verify protected NTFS permissions for {} (Windows error {status})",
            path.display()
        ));
    }
    if unsafe { IsValidSecurityDescriptor(sd.0) } == 0 {
        return Err("Invalid NTFS security descriptor; refusing IFEO enable".into());
    }
    let descriptor_bytes = unsafe { GetSecurityDescriptorLength(sd.0) };
    if descriptor_bytes < 20 || descriptor_bytes > MAX_SECURITY_DESCRIPTOR_BYTES {
        return Err("Unexpected NTFS security descriptor size".into());
    }
    if !is_trusted_owner(&sid_to_string(owner)?) {
        return Err(format!(
            "Installation {} is owned by a principal that can alter its files",
            path.display()
        ));
    }
    if dacl.is_null() || unsafe { IsValidAcl(dacl) } == 0 {
        return Err("NTFS DACL missing, null or malformed; refusing IFEO enable".into());
    }
    let acl = unsafe { &*dacl };
    if acl.AceCount == 0 {
        return Err("NTFS DACL has no access rules; Task may be inaccessible".into());
    }

    // A simple canonical-order test: explicit deny, explicit allow, inherited
    // deny, inherited allow. Windows may have additional ACE flavors, which
    // this conservative gate rejects rather than misinterpreting.
    let mut previous_rank: i32 = -1;
    for index in 0..u32::from(acl.AceCount) {
        let mut ace_ptr: *mut c_void = null_mut();
        if unsafe { GetAce(dacl, index, &mut ace_ptr) } == 0 || ace_ptr.is_null() {
            return Err("Cannot inspect an NTFS access rule".into());
        }
        let header = unsafe { &*(ace_ptr as *const ACE_HEADER) };
        if !matches!(header.AceType, ACCESS_ALLOWED_ACE_KIND | ACCESS_DENIED_ACE_KIND) {
            return Err(format!(
                "Unrecognized NTFS ACE type {}; permission cannot be certified",
                header.AceType
            ));
        }
        if usize::from(header.AceSize) < size_of::<ACCESS_ALLOWED_ACE>() {
            return Err("Malformed NTFS ACE size".into());
        }
        let inherited = header.AceFlags & INHERITED_ACE_FLAG != 0;
        let allowed = header.AceType == ACCESS_ALLOWED_ACE_KIND;
        let rank = i32::from(inherited) * 2 + i32::from(allowed);
        if rank < previous_rank {
            return Err("NTFS DACL is not in canonical deny/allow order".into());
        }
        previous_rank = rank;
        let ace = unsafe { &*(ace_ptr as *const ACCESS_ALLOWED_ACE) };
        let sid_ptr = (&ace.SidStart as *const u32).cast::<c_void>() as PSID;
        if unsafe { IsValidSid(sid_ptr) } == 0 {
            return Err("Malformed NTFS ACE SID".into());
        }
        let sid_len = unsafe { GetLengthSid(sid_ptr) } as usize;
        let sid_capacity = usize::from(header.AceSize)
            .saturating_sub(offset_of!(ACCESS_ALLOWED_ACE, SidStart));
        if sid_len == 0 || sid_len > sid_capacity {
            return Err("NTFS ACE SID exceeds its declared size".into());
        }
        let sid = sid_to_string(sid_ptr)?;
        validate_ace_policy(
            &sid,
            allowed,
            ace.Mask,
            header.AceFlags & INHERIT_ONLY_ACE_FLAG != 0,
        )?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn no_untrusted_principal_may_grant_mutation() {
        for sid in ["S-1-1-0", "S-1-5-11", "S-1-5-32-545", "S-1-5-21-1-2-3-1001"] {
            assert!(validate_ace_policy(sid, true, 0x120089, false).is_ok());
            for mask in [0x0002, 0x0100, 0x10000, 0x40000, 0x40000000, 0x10000000] {
                assert!(validate_ace_policy(sid, true, mask, false).is_err());
            }
            assert!(validate_ace_policy(sid, false, MUTATING_ACCESS, false).is_ok());
        }
        for trusted in [SYSTEM, ADMINISTRATORS, TRUSTED_INSTALLER] {
            assert!(is_trusted_owner(trusted));
            assert!(validate_ace_policy(trusted, true, MUTATING_ACCESS, false).is_ok());
        }
        assert!(!is_trusted_owner(CREATOR_OWNER));
        assert!(validate_ace_policy(CREATOR_OWNER, true, MUTATING_ACCESS, true).is_ok());
        assert!(validate_ace_policy(CREATOR_OWNER, true, MUTATING_ACCESS, false).is_err());
    }

    #[test]
    fn current_windows_program_files_has_read_only_unprivileged_acl() {
        let program_files = std::env::var_os("ProgramFiles")
            .expect("Windows Program Files should be available");
        verify_protected_acl(Path::new(&program_files))
            .expect("Windows Program Files root should have protected ACLs");
    }

    #[test]
    fn developer_checkout_must_not_pass_protected_acl_check() {
        let path = Path::new(env!("CARGO_MANIFEST_DIR"));
        assert!(verify_protected_acl(path).is_err());
    }
}