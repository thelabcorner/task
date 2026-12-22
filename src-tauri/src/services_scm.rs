//! Read-only, bounded Windows Service Control Manager enumeration.
//!
//! SCM supplies service name, state and owning PID without spinning up WMI or
//! querying every service's executable. Optional configuration is read through
//! SERVICE_QUERY_CONFIG only and cached independently of state. Nothing here
//! requests SERVICE_START, SERVICE_STOP or changes service configuration.
use crate::system_inventory::ServiceEntry;
use serde::Serialize;
#[cfg(windows)]
use std::{
    collections::HashMap,
    ptr,
    sync::{Mutex, OnceLock},
    time::{Duration, Instant},
};
#[cfg(windows)]
use windows_sys::Win32::{
    Foundation::{ERROR_MORE_DATA, GetLastError},
    System::Services::{
        CloseServiceHandle, ENUM_SERVICE_STATUS_PROCESSW, EnumServicesStatusExW, OpenSCManagerW,
        OpenServiceW, QUERY_SERVICE_CONFIGW, QueryServiceConfig2W, QueryServiceConfigW,
        SC_ENUM_PROCESS_INFO, SC_HANDLE, SC_MANAGER_CONNECT, SC_MANAGER_ENUMERATE_SERVICE,
        SERVICE_ACCEPT_PAUSE_CONTINUE, SERVICE_ACCEPT_STOP, SERVICE_AUTO_START, SERVICE_BOOT_START,
        SERVICE_CONFIG_DESCRIPTION, SERVICE_CONTINUE_PENDING, SERVICE_DEMAND_START,
        SERVICE_DESCRIPTIONW, SERVICE_DISABLED, SERVICE_PAUSE_PENDING, SERVICE_PAUSED,
        SERVICE_QUERY_CONFIG, SERVICE_RUNNING, SERVICE_START_PENDING, SERVICE_STATE_ALL,
        SERVICE_STOP_PENDING, SERVICE_STOPPED, SERVICE_SYSTEM_START, SERVICE_WIN32,
        SERVICE_WIN32_SHARE_PROCESS,
    },
};

#[cfg(windows)]
const PAGE_BYTES: usize = 256 * 1024;
#[cfg(windows)]
const MAX_PAGES: usize = 8;
#[cfg(windows)]
const MAX_SERVICES: usize = 2049;
#[cfg(windows)]
const CONFIG_MAX_BYTES: usize = 32 * 1024;
#[cfg(windows)]
const CONFIG_TTL: Duration = Duration::from_secs(90);

#[cfg(windows)]
struct Handle(SC_HANDLE);
#[cfg(windows)]
impl Drop for Handle {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe {
                CloseServiceHandle(self.0);
            }
        }
    }
}

#[cfg(windows)]
#[derive(Clone)]
struct Configuration {
    start_mode: String,
    executable: Option<String>,
    description: Option<String>,
}
#[cfg(windows)]
type ConfigurationMap = HashMap<String, (Instant, Option<Configuration>)>;
#[cfg(windows)]
static CONFIG_CACHE: OnceLock<Mutex<ConfigurationMap>> = OnceLock::new();

#[cfg(windows)]
pub fn invalidate_configuration(name: &str) {
    if let Some(cache) = CONFIG_CACHE.get()
        && let Ok(mut values) = cache.lock()
    {
        values.remove(name);
    }
}

#[cfg(windows)]
fn capped_wide(pointer: *const u16, block: &[u64], max_chars: usize) -> String {
    if pointer.is_null() {
        return String::new();
    }
    let base = block.as_ptr() as usize;
    let end = base + std::mem::size_of_val(block);
    let address = pointer as usize;
    if address < base || address >= end || !address.is_multiple_of(2) {
        return String::new();
    }
    let available = (end - address) / std::mem::size_of::<u16>();
    let len = available.min(max_chars);
    let chars = unsafe { std::slice::from_raw_parts(pointer, len) };
    let stop = chars.iter().position(|v| *v == 0).unwrap_or(len);
    String::from_utf16_lossy(&chars[..stop])
        .chars()
        .filter(|c| !c.is_control())
        .collect()
}
#[cfg(windows)]
fn state_name(state: u32) -> &'static str {
    match state {
        SERVICE_STOPPED => "Stopped",
        SERVICE_START_PENDING => "Start pending",
        SERVICE_STOP_PENDING => "Stop pending",
        SERVICE_RUNNING => "Running",
        SERVICE_CONTINUE_PENDING => "Continue pending",
        SERVICE_PAUSE_PENDING => "Pause pending",
        SERVICE_PAUSED => "Paused",
        _ => "Unknown",
    }
}
#[cfg(windows)]
fn start_name(mode: u32) -> &'static str {
    match mode {
        SERVICE_AUTO_START => "Auto",
        SERVICE_DEMAND_START => "Manual",
        SERVICE_DISABLED => "Disabled",
        SERVICE_BOOT_START => "Boot",
        SERVICE_SYSTEM_START => "System",
        _ => "Unknown",
    }
}
#[cfg(windows)]
fn configuration(manager: SC_HANDLE, name: &str) -> Option<Configuration> {
    let cache = CONFIG_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(lock) = cache.lock()
        && let Some((at, item)) = lock.get(name)
        && at.elapsed() < CONFIG_TTL
    {
        return item.clone();
    }
    let wide: Vec<u16> = name.encode_utf16().chain(Some(0)).collect();
    let service = Handle(unsafe { OpenServiceW(manager, wide.as_ptr(), SERVICE_QUERY_CONFIG) });
    let result = if service.0.is_null() {
        None
    } else {
        let mut bytes = 0_u32;
        unsafe {
            QueryServiceConfigW(service.0, ptr::null_mut(), 0, &mut bytes);
        }
        if bytes == 0 || bytes as usize > CONFIG_MAX_BYTES {
            None
        } else {
            // Win32 returns an array of pointers, requiring pointer-aligned storage.
            let mut buffer = vec![0_u64; (bytes as usize).div_ceil(8)];
            let config = buffer.as_mut_ptr().cast::<QUERY_SERVICE_CONFIGW>();
            let ok = unsafe {
                QueryServiceConfigW(service.0, config, (buffer.len() * 8) as u32, &mut bytes)
            };
            if ok == 0 {
                None
            } else {
                let cfg = unsafe { &*config };
                let value = capped_wide(cfg.lpBinaryPathName, &buffer, 2048);
                // Description is an SCM-native optional field. Query once per
                // config-cache lifetime so selecting the Description column
                // never starts an N-RPC-per-scroll loop in the renderer.
                let mut needed = 0u32;
                unsafe {
                    QueryServiceConfig2W(
                        service.0,
                        SERVICE_CONFIG_DESCRIPTION,
                        ptr::null_mut(),
                        0,
                        &mut needed,
                    );
                }
                let description = if needed >= std::mem::size_of::<SERVICE_DESCRIPTIONW>() as u32
                    && needed <= 8 * 1024
                {
                    let mut buf = vec![0u64; (needed as usize).div_ceil(8)];
                    let ok = unsafe {
                        QueryServiceConfig2W(
                            service.0,
                            SERVICE_CONFIG_DESCRIPTION,
                            buf.as_mut_ptr().cast(),
                            (buf.len() * 8) as u32,
                            &mut needed,
                        )
                    };
                    if ok != 0 {
                        let info = unsafe { &*buf.as_ptr().cast::<SERVICE_DESCRIPTIONW>() };
                        let text = capped_wide(info.lpDescription, &buf, 1024);
                        (!text.is_empty()).then_some(text)
                    } else {
                        None
                    }
                } else {
                    None
                };
                Some(Configuration {
                    start_mode: start_name(cfg.dwStartType).to_owned(),
                    executable: (!value.is_empty()).then_some(value),
                    description,
                })
            }
        }
    };
    if let Ok(mut lock) = cache.lock() {
        if lock.len() > MAX_SERVICES {
            lock.retain(|_, (stamp, _)| stamp.elapsed() < CONFIG_TTL);
        }
        lock.insert(name.to_owned(), (Instant::now(), result.clone()));
    }
    result
}

#[cfg(windows)]
pub fn enumerate() -> Result<Vec<ServiceEntry>, String> {
    let manager = Handle(unsafe {
        OpenSCManagerW(
            ptr::null(),
            ptr::null(),
            SC_MANAGER_CONNECT | SC_MANAGER_ENUMERATE_SERVICE,
        )
    });
    if manager.0.is_null() {
        return Err(format!(
            "Service Control Manager unavailable: {}",
            std::io::Error::last_os_error()
        ));
    }
    let mut results: Vec<ServiceEntry> = Vec::with_capacity(512);
    let mut resume = 0_u32;
    // 256 KiB is the documented maximum single enumeration page. Use a
    // pointer-aligned Vec<u64>, because returned structs contain raw pointers.
    let mut page = vec![0_u64; PAGE_BYTES / 8];
    for _ in 0..MAX_PAGES {
        let mut required = 0_u32;
        let mut returned = 0_u32;
        let previous_resume = resume;
        let success = unsafe {
            EnumServicesStatusExW(
                manager.0,
                SC_ENUM_PROCESS_INFO,
                SERVICE_WIN32,
                SERVICE_STATE_ALL,
                page.as_mut_ptr().cast::<u8>(),
                PAGE_BYTES as u32,
                &mut required,
                &mut returned,
                &mut resume,
                ptr::null(),
            )
        };
        let code = if success == 0 {
            unsafe { GetLastError() }
        } else {
            0
        };
        if success == 0 && code != ERROR_MORE_DATA {
            return Err(format!(
                "Service enumeration failed: {}",
                std::io::Error::from_raw_os_error(code as i32)
            ));
        }
        if returned > 0 {
            let count = (returned as usize).min(MAX_SERVICES.saturating_sub(results.len()));
            let items = unsafe {
                std::slice::from_raw_parts(
                    page.as_ptr().cast::<ENUM_SERVICE_STATUS_PROCESSW>(),
                    count,
                )
            };
            for service in items {
                let name = capped_wide(service.lpServiceName, &page, 192);
                if name.is_empty() {
                    continue;
                }
                let display_name = capped_wide(service.lpDisplayName, &page, 256);
                let config = configuration(manager.0, &name);
                let status = &service.ServiceStatusProcess;
                results.push(ServiceEntry {
                    name,
                    display_name,
                    description: config.as_ref().and_then(|c| c.description.clone()),
                    state: state_name(status.dwCurrentState).into(),
                    start_mode: config
                        .as_ref()
                        .map_or("Unavailable", |c| c.start_mode.as_str())
                        .into(),
                    process_id: (status.dwProcessId > 0).then_some(status.dwProcessId),
                    executable: config.as_ref().and_then(|c| c.executable.clone()),
                    can_stop: (status.dwControlsAccepted & SERVICE_ACCEPT_STOP) != 0,
                    can_pause_continue: (status.dwControlsAccepted & SERVICE_ACCEPT_PAUSE_CONTINUE)
                        != 0,
                });
            }
        }
        if results.len() >= MAX_SERVICES {
            break;
        }
        if success != 0 {
            break;
        }
        // ERROR_MORE_DATA may still report a partial page. Reject nonprogress
        // rather than silently looping forever under a corrupt/inaccessible SCM.
        if returned == 0 && resume == previous_resume {
            return Err("Service enumeration did not make progress".into());
        }
    }
    results.sort_unstable_by(|a, b| {
        a.display_name
            .to_lowercase()
            .cmp(&b.display_name.to_lowercase())
            .then_with(|| a.name.cmp(&b.name))
    });
    Ok(results)
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceDetails {
    pub name: String,
    pub description: Option<String>,
    pub binary_path: Option<String>,
    pub service_account: Option<String>,
    pub load_order_group: Option<String>,
    pub start_mode: String,
    pub process_model: String,
}
#[cfg(windows)]
pub fn inspect_service(name: &str) -> Result<ServiceDetails, String> {
    if name.is_empty() || name.len() > 192 || name.chars().any(char::is_control) {
        return Err("Invalid Windows service identifier".into());
    }
    let manager = Handle(unsafe { OpenSCManagerW(ptr::null(), ptr::null(), SC_MANAGER_CONNECT) });
    if manager.0.is_null() {
        return Err(format!(
            "SCM unavailable: {}",
            std::io::Error::last_os_error()
        ));
    }
    let wide: Vec<u16> = name.encode_utf16().chain(Some(0)).collect();
    let service = Handle(unsafe { OpenServiceW(manager.0, wide.as_ptr(), SERVICE_QUERY_CONFIG) });
    if service.0.is_null() {
        return Err(format!(
            "Cannot read service configuration: {}",
            std::io::Error::last_os_error()
        ));
    }
    let mut required = 0u32;
    unsafe {
        QueryServiceConfigW(service.0, ptr::null_mut(), 0, &mut required);
    }
    if required == 0 || required as usize > CONFIG_MAX_BYTES {
        return Err("Windows returned an oversized or empty service configuration".into());
    }
    let mut buffer = vec![0_u64; (required as usize).div_ceil(8)];
    let ptr = buffer.as_mut_ptr().cast::<QUERY_SERVICE_CONFIGW>();
    if unsafe { QueryServiceConfigW(service.0, ptr, (buffer.len() * 8) as u32, &mut required) } == 0
    {
        return Err(format!(
            "Cannot query service configuration: {}",
            std::io::Error::last_os_error()
        ));
    }
    let config = unsafe { &*ptr };
    let decode = |ptr: *const u16| {
        let value = capped_wide(ptr, &buffer, 2048);
        (!value.is_empty()).then_some(value)
    };
    let mut description = None;
    let mut desc_bytes = 0u32;
    unsafe {
        QueryServiceConfig2W(
            service.0,
            SERVICE_CONFIG_DESCRIPTION,
            ptr::null_mut(),
            0,
            &mut desc_bytes,
        );
    }
    if desc_bytes > 0 && desc_bytes <= 8 * 1024 {
        let mut desc_buffer = vec![0_u64; (desc_bytes as usize).div_ceil(8)];
        let result = unsafe {
            QueryServiceConfig2W(
                service.0,
                SERVICE_CONFIG_DESCRIPTION,
                desc_buffer.as_mut_ptr().cast::<u8>(),
                (desc_buffer.len() * 8) as u32,
                &mut desc_bytes,
            )
        };
        if result != 0 {
            let info = unsafe { &*desc_buffer.as_ptr().cast::<SERVICE_DESCRIPTIONW>() };
            let text = capped_wide(info.lpDescription, &desc_buffer, 1024);
            description = (!text.is_empty()).then_some(text);
        }
    }
    Ok(ServiceDetails {
        name: name.to_owned(),
        description,
        binary_path: decode(config.lpBinaryPathName),
        service_account: decode(config.lpServiceStartName),
        load_order_group: decode(config.lpLoadOrderGroup),
        start_mode: start_name(config.dwStartType).to_string(),
        process_model: if config.dwServiceType & SERVICE_WIN32_SHARE_PROCESS != 0 {
            "Shared process".into()
        } else {
            "Own process".into()
        },
    })
}
#[cfg(not(windows))]
pub fn inspect_service(_name: &str) -> Result<ServiceDetails, String> {
    Err("Windows Service Control Manager unavailable".into())
}

#[cfg(not(windows))]
pub fn enumerate() -> Result<Vec<ServiceEntry>, String> {
    Err("Native service enumeration requires Windows".into())
}

#[cfg(test)]
mod tests {
    #[cfg(windows)]
    #[test]
    fn names_are_bounded_and_mapping_covers_all_scm_states() {
        assert_eq!(super::state_name(4), "Running");
        assert_eq!(super::state_name(1), "Stopped");
        assert_eq!(super::state_name(2), "Start pending");
        assert_eq!(super::state_name(99), "Unknown");
        assert_eq!(super::start_name(2), "Auto");
        assert_eq!(super::start_name(4), "Disabled");
    }
    #[cfg(windows)]
    #[test]
    fn can_read_real_scm_inventory_without_elevation_or_mutation() {
        let services = super::enumerate().expect("SCM enumeration should be read-only");
        assert!(
            services.len() > 30,
            "Windows normally has dozens of services"
        );
        assert!(services.iter().any(|row| row.state == "Running"));
        assert!(services.iter().any(|row| row.start_mode != "Unavailable"));
        assert!(
            services
                .iter()
                .all(|row| !row.name.is_empty() && row.name.len() <= 192)
        );
    }
}
