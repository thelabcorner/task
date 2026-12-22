//! Windows CPU topology is captured once; cheap system counters accompany the
//! existing sampler tick. A failed Win32 call means unavailable, never zero.
#[derive(Clone, Copy, Default)]
pub struct CpuTopology {
    pub cores: Option<usize>,
    pub sockets: Option<usize>,
    pub numa_nodes: Option<usize>,
    /// Availability to this OS; a hypervisor can reserve firmware virtualization.
    pub virtualization_available: Option<bool>,
    pub l1_bytes: Option<u64>,
    pub l2_bytes: Option<u64>,
    pub l3_bytes: Option<u64>,
}
#[derive(Clone, Copy)]
pub struct PhysicalMemoryStatus {
    pub total: u64,
    pub available: u64,
}
#[derive(Clone, Copy, Default)]
pub struct SystemCounters {
    pub threads: Option<u32>,
    pub handles: Option<u32>,
    pub available_bytes: Option<u64>,
    pub committed_bytes: Option<u64>,
    pub commit_limit_bytes: Option<u64>,
    pub cached_bytes: Option<u64>,
    pub paged_pool_bytes: Option<u64>,
    pub nonpaged_pool_bytes: Option<u64>,
}

#[cfg(windows)]
mod native {
    use super::{CpuTopology, PhysicalMemoryStatus, SystemCounters};
    use std::collections::HashSet;
    use std::mem::size_of;
    use std::ptr;

    #[repr(C)]
    #[derive(Default)]
    struct PerformanceInformation {
        cb: u32,
        commit_total: usize,
        commit_limit: usize,
        commit_peak: usize,
        physical_total: usize,
        physical_available: usize,
        system_cache: usize,
        kernel_total: usize,
        kernel_paged: usize,
        kernel_nonpaged: usize,
        page_size: usize,
        handle_count: u32,
        process_count: u32,
        thread_count: u32,
    }
    #[link(name = "psapi")]
    unsafe extern "system" {
        fn GetPerformanceInfo(out: *mut PerformanceInformation, size: u32) -> i32;
    }
    #[repr(C)]
    #[derive(Default)]
    struct MemoryStatusEx {
        length: u32,
        memory_load: u32,
        total_phys: u64,
        available_phys: u64,
        total_page: u64,
        available_page: u64,
        total_virtual: u64,
        available_virtual: u64,
        available_extended_virtual: u64,
    }
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetLogicalProcessorInformationEx(relation: u32, buffer: *mut u8, size: *mut u32) -> i32;
        fn IsProcessorFeaturePresent(feature: u32) -> i32;
        fn GlobalMemoryStatusEx(value: *mut MemoryStatusEx) -> i32;
    }
    /// Constant-size memory-state query independent of process count. This
    /// retains sub-second RAM fidelity while the slow system counter call runs
    /// on an optional diagnostics worker.
    pub fn memory_status() -> Option<PhysicalMemoryStatus> {
        let mut value = MemoryStatusEx {
            length: size_of::<MemoryStatusEx>() as u32,
            ..Default::default()
        };
        if unsafe { GlobalMemoryStatusEx(&mut value) } == 0
            || value.total_phys == 0
            || value.available_phys > value.total_phys
        {
            return None;
        }
        Some(PhysicalMemoryStatus {
            total: value.total_phys,
            available: value.available_phys,
        })
    }
    fn bytes(pages: usize, page_size: usize) -> u64 {
        (pages as u64).saturating_mul(page_size as u64)
    }
    pub fn counters() -> SystemCounters {
        let mut value = PerformanceInformation {
            cb: size_of::<PerformanceInformation>() as u32,
            ..Default::default()
        };
        // SAFETY: an initialized, repr(C) structure and its exact byte size.
        if unsafe { GetPerformanceInfo(&mut value, size_of::<PerformanceInformation>() as u32) }
            == 0
        {
            return SystemCounters::default();
        }
        let p = value.page_size;
        SystemCounters {
            threads: Some(value.thread_count),
            handles: Some(value.handle_count),
            available_bytes: Some(bytes(value.physical_available, p)),
            committed_bytes: Some(bytes(value.commit_total, p)),
            commit_limit_bytes: Some(bytes(value.commit_limit, p)),
            cached_bytes: Some(bytes(value.system_cache, p)),
            paged_pool_bytes: Some(bytes(value.kernel_paged, p)),
            nonpaged_pool_bytes: Some(bytes(value.kernel_nonpaged, p)),
        }
    }
    fn read_u32(bytes: &[u8]) -> Option<u32> {
        Some(u32::from_ne_bytes(bytes.get(..4)?.try_into().ok()?))
    }
    fn decode_topology(raw: &[u8]) -> Option<CpuTopology> {
        let mut offset = 0_usize;
        let mut cores = 0_usize;
        let mut sockets = 0_usize;
        let mut nodes = HashSet::<u32>::new();
        let mut caches = [0_u64; 3];
        let mut seen_cache = [false; 3];
        while offset < raw.len() {
            let header = raw.get(offset..offset.checked_add(8)?)?;
            let kind = read_u32(header)?;
            let size = read_u32(&header[4..])? as usize;
            if size < 8 || size > raw.len() - offset {
                return None;
            }
            let record = &raw[offset..offset + size];
            match kind {
                0 => cores += 1,   // RelationProcessorCore
                3 => sockets += 1, // RelationProcessorPackage
                1 | 6 => {
                    if let Some(number) = record.get(8..12).and_then(read_u32) {
                        nodes.insert(number);
                    }
                }
                2 => {
                    // RelationCache: Level at +8, CacheSize DWORD at +12.
                    if let (Some(&level), Some(size)) =
                        (record.get(8), record.get(12..16).and_then(read_u32))
                        && (1..=3).contains(&level)
                    {
                        let index = usize::from(level - 1);
                        seen_cache[index] = true;
                        caches[index] = caches[index].saturating_add(u64::from(size));
                    }
                }
                _ => {}
            }
            offset += size;
        }
        if raw.is_empty() {
            return None;
        }
        Some(CpuTopology {
            cores: (cores > 0).then_some(cores),
            sockets: (sockets > 0).then_some(sockets),
            numa_nodes: (!nodes.is_empty()).then_some(nodes.len()),
            virtualization_available: None,
            l1_bytes: seen_cache[0].then_some(caches[0]),
            l2_bytes: seen_cache[1].then_some(caches[1]),
            l3_bytes: seen_cache[2].then_some(caches[2]),
        })
    }
    pub fn topology() -> CpuTopology {
        let mut required = 0_u32;
        // Probe with a null buffer. Only the required byte count is trusted.
        unsafe {
            GetLogicalProcessorInformationEx(0xffff, ptr::null_mut(), &mut required);
        }
        if !(8..=8 * 1024 * 1024).contains(&required) {
            return CpuTopology::default();
        }
        let mut bytes = vec![0_u8; required as usize];
        // SAFETY: capacity is exactly the size requested by the Windows API.
        if unsafe { GetLogicalProcessorInformationEx(0xffff, bytes.as_mut_ptr(), &mut required) }
            == 0
            || required as usize > bytes.len()
        {
            return CpuTopology::default();
        }
        let mut result = decode_topology(&bytes[..required as usize]).unwrap_or_default();
        // PF_VIRT_FIRMWARE_ENABLED: virtual extensions available to this OS.
        // False is NOT proof that the BIOS setting is disabled (e.g. Hyper-V).
        result.virtualization_available = Some(unsafe { IsProcessorFeaturePresent(21) } != 0);
        result
    }
    #[cfg(test)]
    mod tests {
        use super::*;
        #[test]
        fn malformed_topology_returns_unavailable() {
            assert!(decode_topology(&[]).is_none());
            assert!(decode_topology(&[0_u8; 8]).is_none());
            assert!(decode_topology(&[1, 0, 0, 0, 0xff, 0xff, 0xff, 0xff]).is_none());
        }
        #[test]
        fn topology_totals_only_real_cache_records() {
            let mut data = Vec::new();
            for (kind, level, size) in [
                (0, 0, 0),
                (3, 0, 0),
                (1, 0, 0),
                (2, 1, 64_000),
                (2, 2, 512_000),
                (2, 3, 32_000_000),
            ] {
                let mut row = vec![0_u8; 16];
                row[..4].copy_from_slice(&(kind as u32).to_ne_bytes());
                row[4..8].copy_from_slice(&16_u32.to_ne_bytes());
                row[8] = level;
                row[12..16].copy_from_slice(&(size as u32).to_ne_bytes());
                data.extend(row);
            }
            let topo = decode_topology(&data).unwrap();
            assert_eq!(topo.cores, Some(1));
            assert_eq!(topo.sockets, Some(1));
            assert_eq!(topo.numa_nodes, Some(1));
            assert_eq!(topo.l1_bytes, Some(64_000));
            assert_eq!(topo.l2_bytes, Some(512_000));
            assert_eq!(topo.l3_bytes, Some(32_000_000));
        }
        #[test]
        fn global_memory_status_reports_valid_physical_ranges() {
            assert_eq!(size_of::<MemoryStatusEx>(), 64);
            let status = memory_status().expect("GlobalMemoryStatusEx");
            assert!(status.total > 1024 * 1024 * 1024);
            assert!(status.available <= status.total);
        }
        #[test]
        fn live_windows_cpu_topology_and_system_counters() {
            let topology = topology();
            assert!(
                topology.cores.unwrap_or(0) >= 1,
                "Windows must report at least one physical core"
            );
            assert!(
                topology.sockets.unwrap_or(0) >= 1,
                "Windows must report at least one package"
            );
            let counters = counters();
            assert!(counters.threads.unwrap_or(0) > 0);
            assert!(counters.handles.unwrap_or(0) > 0);
            assert!(counters.available_bytes.unwrap_or(0) > 0);
        }
    }
}
#[cfg(windows)]
pub use native::{counters, memory_status, topology};
#[cfg(not(windows))]
pub fn memory_status() -> Option<PhysicalMemoryStatus> {
    None
}
#[cfg(not(windows))]
pub fn topology() -> CpuTopology {
    CpuTopology::default()
}
#[cfg(not(windows))]
pub fn counters() -> SystemCounters {
    SystemCounters::default()
}
