//! Read-only, on-demand Windows HWND AppUserModelID query.
//!
//! Microsoft documents the PKEY_AppUserModel_ID window property as an explicit
//! override of a process AppUserModelID. Do not use a process-scoped ID to
//! silently group independently identified HWNDs.
//!
//! This module intentionally lives under examples/app_ownership: the consumer
//! NSIS build must never auto-discover another src/bin executable.

use std::{
    ffi::c_void,
    ptr::{null, null_mut},
};
use windows_sys::{Win32::Foundation::HWND, core::GUID};

#[repr(C)]
#[derive(Clone, Copy)]
struct PropertyKey {
    fmtid: GUID,
    pid: u32,
}

// These methods occupy the first 8 virtual table slots of IPropertyStore,
// following the 3 IUnknown slots. Unused functions retain pointer-sized
// placeholders, so the ABI layout is exact on x86/x64 without a new crate.
#[repr(C)]
struct PropertyStoreVtbl {
    query_interface: usize,
    add_ref: usize,
    release: unsafe extern "system" fn(*mut c_void) -> u32,
    get_count: usize,
    get_at: usize,
    get_value:
        unsafe extern "system" fn(*mut c_void, *const PropertyKey, *mut RawPropVariant) -> i32,
    set_value: usize,
    commit: usize,
}
#[repr(C)]
struct PropertyStore {
    vtbl: *const PropertyStoreVtbl,
}

// PROPVARIANT's vt/reserved header is 8 bytes. Its union begins at offset 8
// on 64-bit Windows. Reserve 24 data bytes (at least the Windows ABI size)
// and initialize the complete region to zero. Only VT_LPWSTR is read.
#[repr(C)]
struct RawPropVariant {
    vt: u16,
    reserved: [u16; 3],
    data: [u64; 3],
}

const IID_IPROPERTY_STORE: GUID = GUID {
    data1: 0x886d8eeb,
    data2: 0x8cf2,
    data3: 0x4446,
    data4: [0x8d, 0x02, 0xcd, 0xba, 0x1d, 0xbd, 0xcf, 0x99],
};
const APP_USER_MODEL_KEY: PropertyKey = PropertyKey {
    fmtid: GUID {
        data1: 0x9f4c2855,
        data2: 0x9f79,
        data3: 0x4b39,
        data4: [0xa8, 0xd0, 0xe1, 0xd4, 0x2d, 0xe1, 0xd5, 0xf3],
    },
    pid: 5,
};
const VT_LPWSTR: u16 = 31;
const COINIT_APARTMENT_THREADED: u32 = 2;
const MAX_AUMID_UTF16: usize = 512;

#[link(name = "shell32")]
unsafe extern "system" {
    fn SHGetPropertyStoreForWindow(hwnd: HWND, iid: *const GUID, store: *mut *mut c_void) -> i32;
}
#[link(name = "ole32")]
unsafe extern "system" {
    fn CoInitializeEx(reserved: *const c_void, init: u32) -> i32;
    fn CoUninitialize();
    fn PropVariantClear(value: *mut RawPropVariant) -> i32;
}

pub struct Apartment;
impl Apartment {
    pub fn initialize() -> Result<Self, String> {
        let status = unsafe { CoInitializeEx(null(), COINIT_APARTMENT_THREADED) };
        if status == 0 || status == 1 {
            Ok(Self)
        } else {
            Err(format!(
                "COM initialization unavailable: 0x{:08X}",
                status as u32
            ))
        }
    }
}
impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe { CoUninitialize() }
    }
}

struct Store(*mut PropertyStore);
impl Drop for Store {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe { ((*(*self.0).vtbl).release)(self.0.cast()) };
        }
    }
}
struct Value(RawPropVariant);
impl Value {
    fn empty() -> Self {
        Self(RawPropVariant {
            vt: 0,
            reserved: [0; 3],
            data: [0; 3],
        })
    }
    fn wide_string(&self) -> Result<Option<String>, ()> {
        if self.0.vt == 0 {
            return Ok(None);
        }
        if self.0.vt != VT_LPWSTR {
            return Err(());
        }
        let address = self.0.data[0] as usize as *const u16;
        if address.is_null() {
            return Err(());
        }
        let mut len = 0usize;
        // Bound the untrusted metadata length; never write it to a log.
        while len < MAX_AUMID_UTF16 && unsafe { *address.add(len) } != 0 {
            len += 1;
        }
        if len >= MAX_AUMID_UTF16 {
            return Err(());
        }
        if len == 0 {
            return Ok(None);
        }
        let units = unsafe { std::slice::from_raw_parts(address, len) };
        String::from_utf16(units)
            .map_err(|_| ())
            .map(|s| (!s.trim().is_empty()).then_some(s))
    }
}
impl Drop for Value {
    fn drop(&mut self) {
        unsafe { PropVariantClear(&raw mut self.0) };
    }
}

/// Read only explicit window-scoped AppUserModelID; never set property store.
/// Ok(None) is confirmed VT_EMPTY or empty; Err means inaccessible/invalid.
/// Must be called on a thread with an active Apartment.
pub fn explicit_window_aumid(hwnd: HWND) -> Result<Option<String>, ()> {
    let mut raw_store: *mut c_void = null_mut();
    let iid = IID_IPROPERTY_STORE;
    let status = unsafe { SHGetPropertyStoreForWindow(hwnd, &raw const iid, &mut raw_store) };
    if status < 0 || raw_store.is_null() {
        return Err(());
    }
    let store = Store(raw_store.cast());
    let mut value = Value::empty();
    let key = APP_USER_MODEL_KEY;
    let status =
        unsafe { ((*(*store.0).vtbl).get_value)(store.0.cast(), &raw const key, &raw mut value.0) };
    if status < 0 {
        return Err(());
    }
    value.wide_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn abi_matches_propvariant_header_and_shell_guid() {
        assert_eq!(std::mem::size_of::<PropertyKey>(), 20);
        assert_eq!(std::mem::size_of::<RawPropVariant>(), 32);
        assert_eq!(std::mem::offset_of!(RawPropVariant, data), 8);
        assert_eq!(APP_USER_MODEL_KEY.pid, 5);
        assert_eq!(APP_USER_MODEL_KEY.fmtid.data1, 0x9f4c2855);
        assert_eq!(IID_IPROPERTY_STORE.data1, 0x886d8eeb);
    }
    #[test]
    fn missing_or_wrong_variant_never_fabricates_an_aumid() {
        assert_eq!(Value::empty().wide_string(), Ok(None));
        let mut value = Value::empty();
        value.0.vt = 42;
        assert!(value.wide_string().is_err());
        value.0.vt = 0;
    }
}
