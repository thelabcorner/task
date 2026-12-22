//! Read-only DXGI 1.1 adapter capabilities. Unlike DXGI per-process memory budgets,
//! DXGI_ADAPTER_DESC1::SharedSystemMemory is the adapter's system-memory *capacity*.
//! Join with PDH GPU Adapter Memory usage by exact LUID, never by display order.
#![cfg(windows)]
use std::collections::HashMap;
use std::ffi::c_void;
use std::ptr;

#[derive(Debug, Clone)]
pub struct AdapterCapacity {
    pub name: String,
    pub dedicated_bytes: Option<u64>,
    pub shared_bytes: Option<u64>,
}

#[repr(C)]
struct Guid {
    data1: u32,
    data2: u16,
    data3: u16,
    data4: [u8; 8],
}
const IID_IDXGI_FACTORY1: Guid = Guid {
    data1: 0x770aae78,
    data2: 0xf26f,
    data3: 0x4dba,
    data4: [0xa8, 0x29, 0x25, 0x3c, 0x83, 0xd1, 0xb3, 0x87],
};
#[repr(C)]
#[derive(Default)]
struct Luid {
    low: u32,
    high: i32,
}
#[repr(C)]
struct AdapterDesc1 {
    description: [u16; 128],
    vendor_id: u32,
    device_id: u32,
    subsys_id: u32,
    revision: u32,
    dedicated_video_memory: usize,
    dedicated_system_memory: usize,
    shared_system_memory: usize,
    adapter_luid: Luid,
    flags: u32,
}
#[link(name = "dxgi")]
unsafe extern "system" {
    fn CreateDXGIFactory1(iid: *const Guid, factory: *mut *mut c_void) -> i32;
}
type ReleaseFn = unsafe extern "system" fn(*mut c_void) -> u32;
type EnumAdapters1Fn = unsafe extern "system" fn(*mut c_void, u32, *mut *mut c_void) -> i32;
type GetDesc1Fn = unsafe extern "system" fn(*mut c_void, *mut AdapterDesc1) -> i32;

/// DXGI COM interfaces have stable, documented vtable slots.
/// Factory1: IUnknown(3), IDXGIObject(4), IDXGIFactory(5), EnumAdapters1(12).
/// Adapter1: IUnknown(3), IDXGIObject(4), IDXGIAdapter(3), GetDesc1(10).
unsafe fn slot<T: Copy>(object: *mut c_void, index: usize) -> T {
    // SAFETY: callers hold a live COM interface pointer of the specified DXGI IID.
    let table = unsafe { *(object as *const *const *const c_void) };
    let entry = unsafe { *table.add(index) };
    unsafe { std::mem::transmute_copy::<*const c_void, T>(&entry) }
}
struct ComPtr(*mut c_void);
impl Drop for ComPtr {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe {
                (slot::<ReleaseFn>(self.0, 2))(self.0);
            }
        }
    }
}
pub fn enumerate() -> HashMap<String, AdapterCapacity> {
    let mut found = HashMap::new();
    let mut factory = ptr::null_mut();
    if unsafe { CreateDXGIFactory1(&IID_IDXGI_FACTORY1, &mut factory) } < 0 || factory.is_null() {
        return found;
    }
    let factory = ComPtr(factory);
    let enum_adapter = unsafe { slot::<EnumAdapters1Fn>(factory.0, 12) };
    for i in 0..32 {
        let mut adapter = ptr::null_mut();
        if unsafe { enum_adapter(factory.0, i, &mut adapter) } < 0 {
            break;
        }
        if adapter.is_null() {
            break;
        }
        let adapter = ComPtr(adapter);
        // DXGI fills every byte of the fixed C structure when GetDesc1 succeeds.
        let mut desc = std::mem::MaybeUninit::<AdapterDesc1>::uninit();
        let get_desc = unsafe { slot::<GetDesc1Fn>(adapter.0, 10) };
        if unsafe { get_desc(adapter.0, desc.as_mut_ptr()) } < 0 {
            continue;
        }
        let desc = unsafe { desc.assume_init() };
        let len = desc
            .description
            .iter()
            .position(|ch| *ch == 0)
            .unwrap_or(128);
        let name = String::from_utf16_lossy(&desc.description[..len])
            .trim()
            .to_string();
        if name.is_empty() {
            continue;
        }
        let luid = format!(
            "0x{:08X}_0x{:08X}",
            desc.adapter_luid.high as u32, desc.adapter_luid.low
        );
        found.entry(luid).or_insert_with(|| AdapterCapacity {
            name,
            dedicated_bytes: (desc.dedicated_video_memory > 0)
                .then_some(desc.dedicated_video_memory as u64),
            shared_bytes: (desc.shared_system_memory > 0)
                .then_some(desc.shared_system_memory as u64),
        });
    }
    found
}
#[cfg(test)]
mod tests {
    #[test]
    fn dxgi_adapter_caps_are_sensible_when_exposed() {
        let adapters = super::enumerate();
        eprintln!("DXGI adapter capacities: {adapters:?}");
        for (luid, adapter) in adapters {
            assert!(luid.starts_with("0x") && luid.contains("_0x"));
            assert!(!adapter.name.is_empty());
            assert!(adapter.shared_bytes.is_none_or(|b| b <= 2u64.pow(55)));
            assert!(adapter.dedicated_bytes.is_none_or(|b| b <= 2u64.pow(55)));
        }
    }
}
