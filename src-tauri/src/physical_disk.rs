//! Windows physical-disk throughput using PDH's system-maintained counters.
//!
//! Separate from the sysinfo volume-capacity collector and the process sampler.
//! Read-only, fixed cadence, bounded counter arrays, no administrator privilege,
//! no per-process device queries and NO attribution of physical I/O to a volume.
//!
//! `activePercent` is Task Manager's Active time: the complement of PDH
//! `% Idle Time` (0..100). It is deliberately NOT PDH `% Disk Time`, which is
//! `Avg. Disk Queue Length x 100` and may exceed 100 under queueing. The
//! queue-derived value is preserved separately as `diskTimePercent`.
use serde::Serialize;
use std::{
    sync::{Arc, RwLock},
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

const INTERVAL: Duration = Duration::from_secs(2);
const RETRY: Duration = Duration::from_secs(20);
const MAX_ITEMS: usize = 64;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PhysicalDisk {
    pub instance: String,
    pub disk_index: Option<u32>,
    #[serde(flatten)]
    pub identity: crate::disk_identity::DiskIdentity,
    pub read_bytes_per_sec: Option<f64>,
    pub write_bytes_per_sec: Option<f64>,
    pub active_percent: Option<f64>,
    /// Legacy PDH `% Disk Time` (`Avg. Disk Queue Length x 100`). It may
    /// exceed 100 and is NOT Task Manager Active time; never used as a
    /// fallback for `active_percent`.
    pub disk_time_percent: Option<f64>,
    pub average_queue_length: Option<f64>,
    pub average_response_ms: Option<f64>,
    pub read_operations_per_sec: Option<f64>,
    pub write_operations_per_sec: Option<f64>,
    /// Independently sampled LogicalDisk counters; NOT apportioned physical I/O.
    pub volumes: Vec<LogicalVolume>,
}
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LogicalVolume {
    pub letter: String,
    pub read_bytes_per_sec: Option<f64>,
    pub write_bytes_per_sec: Option<f64>,
    pub active_percent: Option<f64>,
    /// Legacy PDH `% Disk Time` from the same LogicalDisk instance set.
    pub disk_time_percent: Option<f64>,
    pub average_response_ms: Option<f64>,
}
fn logical_letter(instance: &str) -> Option<String> {
    let bytes = instance.as_bytes();
    if bytes.len() != 2 || !bytes[0].is_ascii_alphabetic() || bytes[1] != b':' {
        return None;
    }
    Some(format!("{}:", (bytes[0] as char).to_ascii_uppercase()))
}
fn attach_logical_volumes(
    disks: &mut [PhysicalDisk],
    all: &std::collections::BTreeMap<String, LogicalVolume>,
) {
    for disk in disks {
        disk.volumes.clear();
        for letter in &disk.identity.volume_letters {
            if let Some(sample) = all.get(letter) {
                disk.volumes.push(sample.clone());
            }
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PhysicalDiskSnapshot {
    pub sequence: u64,
    pub captured_at: u64,
    pub captured_mono_ms: u64,
    pub duration_ms: u64,
    pub status: &'static str,
    pub source: &'static str,
    pub message: Option<String>,
    pub disks: Vec<PhysicalDisk>,
}
impl PhysicalDiskSnapshot {
    fn empty() -> Self {
        Self {
            sequence: 0,
            captured_at: 0,
            captured_mono_ms: 0,
            duration_ms: 0,
            status: "initializing",
            source: "Windows PDH · PhysicalDisk",
            message: None,
            disks: Vec::new(),
        }
    }
}
#[derive(Clone)]
pub struct PhysicalDiskMonitor {
    published: Arc<RwLock<crate::dashboard_history::DashboardRing<PhysicalDiskSnapshot>>>,
}
impl PhysicalDiskMonitor {
    pub fn start() -> Self {
        let published = Arc::new(RwLock::new(crate::dashboard_history::DashboardRing::new(Arc::new(PhysicalDiskSnapshot::empty()), 1)));
        let target = Arc::clone(&published);
        // Optional instrumentation: unavailability must never prevent Task launch.
        let _ = thread::Builder::new()
            .name("task-physical-disks".into())
            .spawn(move || { crate::startup_lane::wait_optional(); run(target) });
        Self { published }
    }
    pub fn dashboard_since(&self, sequence: u64) -> Result<Vec<Arc<crate::dashboard_history::SourceFrame>>, String> {
        self.published.read().map(|ring| ring.dashboard_since(sequence)).map_err(|_| "Disk history unavailable".into())
    }
    pub fn since(&self, sequence: u64) -> Result<Option<Arc<PhysicalDiskSnapshot>>, String> {
        let guard = self
            .published
            .read()
            .map_err(|_| "Disk readings unavailable".to_string())?;
        Ok(guard.latest_since(sequence, |snapshot| snapshot.sequence))
    }
}

fn timestamp_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
fn valid_measurement(value: f64) -> Option<f64> {
    (value.is_finite() && (0.0..1.0e18).contains(&value)).then_some(value)
}

/// Task Manager's disk "Active time" is derived from PDH `% Idle Time`, not
/// from queue-derived `% Disk Time`. Providers can report a tiny overshoot
/// above 100% for an idle disk; tolerate that and clamp, but reject a
/// materially invalid idle reading rather than guessing busy time.
const IDLE_OVERSHOOT_TOLERANCE: f64 = 0.5;

fn active_from_idle(idle_percent: f64) -> Option<f64> {
    (idle_percent.is_finite() && (0.0..=100.0 + IDLE_OVERSHOOT_TOLERANCE).contains(&idle_percent))
        .then(|| (100.0 - idle_percent).clamp(0.0, 100.0))
}

#[derive(Default)]
struct PhysicalCounters {
    reads: Vec<(String, f64)>,
    writes: Vec<(String, f64)>,
    disk_time: Vec<(String, f64)>,
    idle: Vec<(String, f64)>,
    queues: Vec<(String, f64)>,
    response_seconds: Vec<(String, f64)>,
    read_operations: Vec<(String, f64)>,
    write_operations: Vec<(String, f64)>,
}

fn assemble_physical(counters: PhysicalCounters) -> Vec<PhysicalDisk> {
    let mut map: std::collections::BTreeMap<String, PhysicalDisk> =
        std::collections::BTreeMap::new();
    {
        let names = counters
            .reads
            .iter()
            .chain(&counters.writes)
            .chain(&counters.disk_time)
            .chain(&counters.idle)
            .chain(&counters.queues)
            .chain(&counters.response_seconds)
            .chain(&counters.read_operations)
            .chain(&counters.write_operations)
            .map(|(name, _)| name);
        for name in names {
            let Some(index) = parse_physical_index(name) else {
                continue;
            };
            map.entry(name.clone()).or_insert_with(|| PhysicalDisk {
                instance: name.clone(),
                disk_index: Some(index),
                identity: Default::default(),
                read_bytes_per_sec: None,
                write_bytes_per_sec: None,
                active_percent: None,
                disk_time_percent: None,
                average_queue_length: None,
                average_response_ms: None,
                read_operations_per_sec: None,
                write_operations_per_sec: None,
                volumes: Vec::new(),
            });
        }
    }
    for (name, value) in counters.reads {
        if let Some(disk) = map.get_mut(&name) {
            disk.read_bytes_per_sec = valid_measurement(value);
        }
    }
    for (name, value) in counters.writes {
        if let Some(disk) = map.get_mut(&name) {
            disk.write_bytes_per_sec = valid_measurement(value);
        }
    }
    for (name, value) in counters.disk_time {
        if let Some(disk) = map.get_mut(&name) {
            // Queue-derived, may exceed 100; kept as a separate metric.
            disk.disk_time_percent = valid_measurement(value);
        }
    }
    for (name, idle) in counters.idle {
        if let Some(disk) = map.get_mut(&name) {
            // Task Manager Active time. Missing/invalid idle stays unavailable;
            // never substitute the queue-derived % Disk Time.
            disk.active_percent = active_from_idle(idle);
        }
    }
    for (name, value) in counters.queues {
        if let Some(disk) = map.get_mut(&name) {
            disk.average_queue_length = valid_measurement(value);
        }
    }
    for (name, seconds) in counters.response_seconds {
        if let Some(disk) = map.get_mut(&name) {
            disk.average_response_ms = valid_measurement(seconds * 1000.);
        }
    }
    for (name, value) in counters.read_operations {
        if let Some(disk) = map.get_mut(&name) {
            disk.read_operations_per_sec = valid_measurement(value);
        }
    }
    for (name, value) in counters.write_operations {
        if let Some(disk) = map.get_mut(&name) {
            disk.write_operations_per_sec = valid_measurement(value);
        }
    }
    map.into_values().take(MAX_ITEMS).collect()
}

#[derive(Default)]
struct LogicalCounters {
    reads: Vec<(String, f64)>,
    writes: Vec<(String, f64)>,
    disk_time: Vec<(String, f64)>,
    idle: Vec<(String, f64)>,
    response_seconds: Vec<(String, f64)>,
}

fn assemble_logical(
    counters: LogicalCounters,
) -> std::collections::BTreeMap<String, LogicalVolume> {
    let mut map = std::collections::BTreeMap::<String, LogicalVolume>::new();
    let mut insert = |pairs: Vec<(String, f64)>, field: u8, scale: f64| {
        for (instance, value) in pairs {
            let Some(letter) = logical_letter(&instance) else {
                continue;
            };
            let record = map.entry(letter.clone()).or_insert_with(|| LogicalVolume {
                letter,
                read_bytes_per_sec: None,
                write_bytes_per_sec: None,
                active_percent: None,
                disk_time_percent: None,
                average_response_ms: None,
            });
            match field {
                0 => record.read_bytes_per_sec = valid_measurement(value * scale),
                1 => record.write_bytes_per_sec = valid_measurement(value * scale),
                2 => record.disk_time_percent = valid_measurement(value * scale),
                3 => record.average_response_ms = valid_measurement(value * scale),
                4 => record.active_percent = active_from_idle(value * scale),
                _ => {}
            }
        }
    };
    insert(counters.reads, 0, 1.);
    insert(counters.writes, 1, 1.);
    insert(counters.disk_time, 2, 1.);
    insert(counters.response_seconds, 3, 1000.);
    insert(counters.idle, 4, 1.);
    map
}
fn parse_physical_index(instance: &str) -> Option<u32> {
    if instance.is_empty() || instance.len() > 130 || instance.starts_with('_') {
        return None;
    }
    // Examples: "0 C:", "1 D:", "2", "_Total". Do not interpret a volume
    // suffix as proof that every byte belongs to that mounted volume.
    let first = instance.split_whitespace().next()?;
    first.parse::<u32>().ok().filter(|index| *index < 4096)
}

fn publish(state: &Arc<RwLock<crate::dashboard_history::DashboardRing<PhysicalDiskSnapshot>>>, value: PhysicalDiskSnapshot) {
    if let Ok(mut guard) = state.write() {
        guard.publish(Arc::new(value));
    }
}

#[cfg(windows)]
fn run(state: Arc<RwLock<crate::dashboard_history::DashboardRing<PhysicalDiskSnapshot>>>) {
    let mut sequence = 0_u64;
    let mut identities = crate::disk_identity::DiskIdentities::new();
    let mut identity_refresh = Instant::now() - Duration::from_secs(61);
    let mut known_indices = Vec::<u32>::new();
    let mut identity_receiver: Option<
        std::sync::mpsc::Receiver<crate::disk_identity::DiskIdentities>,
    > = None;
    loop {
        match PdhQuery::new() {
            Ok(mut query) => {
                // Two observations are required to establish rates. Never
                // present an uninitialized counter as a genuine zero.
                match query.collect() {
                    Ok(()) => loop {
                        crate::runtime_activity::wait_for_next_optional(
                            Instant::now(),
                            INTERVAL,
                            Duration::from_secs(12),
                            Duration::from_millis(180),
                        );
                        let started = Instant::now();
                        let result = query.collect().and_then(|()| query.read());
                        sequence = sequence.wrapping_add(1);
                        let (status, message, disks) = match result {
                            Ok(mut disks) => {
                                if let Some(receiver) = identity_receiver.as_ref() {
                                    match receiver.try_recv() {
                                        Ok(next) => {
                                            identities = next;
                                            identity_receiver = None;
                                        }
                                        Err(std::sync::mpsc::TryRecvError::Disconnected) => {
                                            identity_receiver = None;
                                        }
                                        Err(std::sync::mpsc::TryRecvError::Empty) => {}
                                    }
                                }
                                let mut indices = disks
                                    .iter()
                                    .filter_map(|disk| disk.disk_index)
                                    .collect::<Vec<_>>();
                                indices.sort_unstable();
                                indices.dedup();
                                if identity_receiver.is_none()
                                    && (identity_refresh.elapsed() >= Duration::from_secs(60)
                                        || indices != known_indices)
                                {
                                    let (sender, receiver) = std::sync::mpsc::sync_channel(1);
                                    let wanted = indices.clone();
                                    if thread::Builder::new()
                                        .name("task-disk-inventory".into())
                                        .spawn(move || {
                                            let result = crate::disk_identity::enumerate(&wanted);
                                            let _ = sender.send(result);
                                        })
                                        .is_ok()
                                    {
                                        identity_receiver = Some(receiver);
                                        identity_refresh = Instant::now();
                                        known_indices = indices;
                                    }
                                }
                                for disk in &mut disks {
                                    if let Some(index) = disk.disk_index {
                                        disk.identity = crate::disk_identity::identity_for(
                                            index,
                                            &disk.instance,
                                            &identities,
                                        );
                                    }
                                }
                                attach_logical_volumes(&mut disks, &query.logical_values());
                                ("ready", None, disks)
                            }
                            Err(message) => ("unavailable", Some(message), Vec::new()),
                        };
                        publish(
                            &state,
                            PhysicalDiskSnapshot {
                                sequence,
                                captured_at: timestamp_ms(),
                                captured_mono_ms: crate::recorder_clock::milliseconds(),
                                duration_ms: started.elapsed().as_millis() as u64,
                                status,
                                source: "Windows PDH · PhysicalDisk",
                                message,
                                disks,
                            },
                        );
                        if status == "unavailable" {
                            break;
                        }
                    },
                    Err(message) => {
                        sequence = sequence.wrapping_add(1);
                        publish(
                            &state,
                            PhysicalDiskSnapshot {
                                sequence,
                                captured_at: timestamp_ms(),
                                captured_mono_ms: crate::recorder_clock::milliseconds(),
                                duration_ms: 0,
                                status: "unavailable",
                                source: "Windows PDH · PhysicalDisk",
                                message: Some(message),
                                disks: Vec::new(),
                            },
                        );
                    }
                }
            }
            Err(message) => {
                sequence = sequence.wrapping_add(1);
                publish(
                    &state,
                    PhysicalDiskSnapshot {
                        sequence,
                        captured_at: timestamp_ms(),
                        captured_mono_ms: crate::recorder_clock::milliseconds(),
                        duration_ms: 0,
                        status: "unavailable",
                        source: "Windows PDH · PhysicalDisk",
                        message: Some(message),
                        disks: Vec::new(),
                    },
                );
            }
        }
        crate::runtime_activity::wait_for_next(Instant::now(), RETRY, RETRY);
    }
}
#[cfg(not(windows))]
fn run(state: Arc<RwLock<crate::dashboard_history::DashboardRing<PhysicalDiskSnapshot>>>) {
    publish(
        &state,
        PhysicalDiskSnapshot {
            sequence: 1,
            captured_at: timestamp_ms(),
            captured_mono_ms: crate::recorder_clock::milliseconds(),
            duration_ms: 0,
            status: "unavailable",
            source: "Windows PDH · PhysicalDisk",
            message: Some("Physical disk counters require Windows".into()),
            disks: Vec::new(),
        },
    );
}

#[cfg(windows)]
struct PdhQuery {
    query: windows_sys::Win32::System::Performance::PDH_HQUERY,
    read: windows_sys::Win32::System::Performance::PDH_HCOUNTER,
    write: windows_sys::Win32::System::Performance::PDH_HCOUNTER,
    active: windows_sys::Win32::System::Performance::PDH_HCOUNTER,
    idle: windows_sys::Win32::System::Performance::PDH_HCOUNTER,
    queue: windows_sys::Win32::System::Performance::PDH_HCOUNTER,
    latency: windows_sys::Win32::System::Performance::PDH_HCOUNTER,
    reads_per_second: windows_sys::Win32::System::Performance::PDH_HCOUNTER,
    writes_per_second: windows_sys::Win32::System::Performance::PDH_HCOUNTER,
    volume_read: windows_sys::Win32::System::Performance::PDH_HCOUNTER,
    volume_write: windows_sys::Win32::System::Performance::PDH_HCOUNTER,
    volume_active: windows_sys::Win32::System::Performance::PDH_HCOUNTER,
    volume_idle: windows_sys::Win32::System::Performance::PDH_HCOUNTER,
    volume_latency: windows_sys::Win32::System::Performance::PDH_HCOUNTER,
}
#[cfg(windows)]
impl Drop for PdhQuery {
    fn drop(&mut self) {
        if !self.query.is_null() {
            unsafe {
                windows_sys::Win32::System::Performance::PdhCloseQuery(self.query);
            }
        }
    }
}
#[cfg(windows)]
impl PdhQuery {
    fn new() -> Result<Self, String> {
        use std::ptr;
        use windows_sys::Win32::System::Performance::*;
        let mut query = ptr::null_mut();
        let status = unsafe { PdhOpenQueryW(ptr::null(), 0, &mut query) };
        if status != 0 || query.is_null() {
            return Err(format!(
                "Windows performance counters unavailable (0x{status:08X})"
            ));
        }
        let mut result = Self {
            query,
            read: ptr::null_mut(),
            write: ptr::null_mut(),
            active: ptr::null_mut(),
            idle: ptr::null_mut(),
            queue: ptr::null_mut(),
            latency: ptr::null_mut(),
            reads_per_second: ptr::null_mut(),
            writes_per_second: ptr::null_mut(),
            volume_read: ptr::null_mut(),
            volume_write: ptr::null_mut(),
            volume_active: ptr::null_mut(),
            volume_idle: ptr::null_mut(),
            volume_latency: ptr::null_mut(),
        };
        result.read = Self::add(query, "\\PhysicalDisk(*)\\Disk Read Bytes/sec")?;
        result.write = Self::add(query, "\\PhysicalDisk(*)\\Disk Write Bytes/sec")?;
        // Optional counters: some drivers disable active/queue statistics.
        result.active =
            Self::add(query, "\\PhysicalDisk(*)\\% Disk Time").unwrap_or(ptr::null_mut());
        result.idle = Self::add(query, "\\PhysicalDisk(*)\\% Idle Time").unwrap_or(ptr::null_mut());
        result.queue = Self::add(query, "\\PhysicalDisk(*)\\Avg. Disk Queue Length")
            .unwrap_or(ptr::null_mut());
        result.latency = Self::add(query, "\\PhysicalDisk(*)\\Avg. Disk sec/Transfer")
            .unwrap_or(ptr::null_mut());
        result.reads_per_second =
            Self::add(query, "\\PhysicalDisk(*)\\Disk Reads/sec").unwrap_or(ptr::null_mut());
        result.writes_per_second =
            Self::add(query, "\\PhysicalDisk(*)\\Disk Writes/sec").unwrap_or(ptr::null_mut());
        result.volume_read =
            Self::add(query, "\\LogicalDisk(*)\\Disk Read Bytes/sec").unwrap_or(ptr::null_mut());
        result.volume_write =
            Self::add(query, "\\LogicalDisk(*)\\Disk Write Bytes/sec").unwrap_or(ptr::null_mut());
        result.volume_active =
            Self::add(query, "\\LogicalDisk(*)\\% Disk Time").unwrap_or(ptr::null_mut());
        result.volume_idle =
            Self::add(query, "\\LogicalDisk(*)\\% Idle Time").unwrap_or(ptr::null_mut());
        result.volume_latency =
            Self::add(query, "\\LogicalDisk(*)\\Avg. Disk sec/Transfer").unwrap_or(ptr::null_mut());
        Ok(result)
    }
    fn add(
        query: windows_sys::Win32::System::Performance::PDH_HQUERY,
        name: &str,
    ) -> Result<windows_sys::Win32::System::Performance::PDH_HCOUNTER, String> {
        use windows_sys::Win32::System::Performance::PdhAddEnglishCounterW;
        let wide: Vec<u16> = name.encode_utf16().chain(Some(0)).collect();
        let mut output = std::ptr::null_mut();
        let status = unsafe { PdhAddEnglishCounterW(query, wide.as_ptr(), 0, &mut output) };
        if status != 0 || output.is_null() {
            Err(format!(
                "Cannot add disk performance counter {name} (0x{status:08X})"
            ))
        } else {
            Ok(output)
        }
    }
    fn collect(&mut self) -> Result<(), String> {
        use windows_sys::Win32::System::Performance::PdhCollectQueryData;
        let status = unsafe { PdhCollectQueryData(self.query) };
        if status == 0 {
            Ok(())
        } else {
            Err(format!(
                "Windows disk counter collection failed (0x{status:08X})"
            ))
        }
    }
    fn read(&self) -> Result<Vec<PhysicalDisk>, String> {
        Ok(assemble_physical(PhysicalCounters {
            reads: Self::counter_values(self.read)?,
            writes: Self::counter_values(self.write)?,
            disk_time: Self::counter_values(self.active).unwrap_or_default(),
            idle: Self::counter_values(self.idle).unwrap_or_default(),
            queues: Self::counter_values(self.queue).unwrap_or_default(),
            response_seconds: Self::counter_values(self.latency).unwrap_or_default(),
            read_operations: Self::counter_values(self.reads_per_second).unwrap_or_default(),
            write_operations: Self::counter_values(self.writes_per_second).unwrap_or_default(),
        }))
    }
    fn logical_values(&self) -> std::collections::BTreeMap<String, LogicalVolume> {
        assemble_logical(LogicalCounters {
            reads: Self::counter_values(self.volume_read).unwrap_or_default(),
            writes: Self::counter_values(self.volume_write).unwrap_or_default(),
            disk_time: Self::counter_values(self.volume_active).unwrap_or_default(),
            idle: Self::counter_values(self.volume_idle).unwrap_or_default(),
            response_seconds: Self::counter_values(self.volume_latency).unwrap_or_default(),
        })
    }
    fn counter_values(
        counter: windows_sys::Win32::System::Performance::PDH_HCOUNTER,
    ) -> Result<Vec<(String, f64)>, String> {
        use windows_sys::Win32::System::Performance::*;
        if counter.is_null() {
            return Ok(Vec::new());
        }
        let mut needed = 0_u32;
        let mut count = 0_u32;
        let status = unsafe {
            PdhGetFormattedCounterArrayW(
                counter,
                PDH_FMT_DOUBLE,
                &mut needed,
                &mut count,
                std::ptr::null_mut(),
            )
        };
        if status != PDH_MORE_DATA && status != 0 {
            return Err(format!("Disk counter read failed (0x{status:08X})"));
        }
        if needed == 0 {
            return Ok(Vec::new());
        }
        // Aligned allocation for PDH_FMT_COUNTERVALUE_ITEM_W; never blindly
        // trust a provider-reported unbounded buffer size.
        if needed as usize > 128 * 1024 || count as usize > MAX_ITEMS * 4 {
            return Err("Physical disk counter buffer exceeded safety limits".into());
        }
        let mut buffer = vec![0usize; (needed as usize).div_ceil(std::mem::size_of::<usize>())];
        let mut bytes = (buffer.len() * std::mem::size_of::<usize>()) as u32;
        let mut count = 0_u32;
        let status = unsafe {
            PdhGetFormattedCounterArrayW(
                counter,
                PDH_FMT_DOUBLE,
                &mut bytes,
                &mut count,
                buffer.as_mut_ptr().cast(),
            )
        };
        if status != 0 {
            return Err(format!("Disk counter conversion failed (0x{status:08X})"));
        }
        if count as usize > MAX_ITEMS * 4 {
            return Err("Too many disk instances".into());
        }
        let begin = buffer.as_ptr() as usize;
        let end = begin + buffer.len() * std::mem::size_of::<usize>();
        let entries = unsafe {
            std::slice::from_raw_parts(
                buffer.as_ptr().cast::<PDH_FMT_COUNTERVALUE_ITEM_W>(),
                count as usize,
            )
        };
        let mut result = Vec::with_capacity(count.min(MAX_ITEMS as u32) as usize);
        for item in entries {
            // A malformed performance provider must not direct arbitrary
            // UTF-16 pointer reads outside the API-owned output buffer.
            let address = item.szName as usize;
            if address < begin || address >= end || !address.is_multiple_of(2) {
                continue;
            }
            let max_len = ((end - address) / 2).min(131);
            let string = unsafe { std::slice::from_raw_parts(item.szName, max_len) };
            let Some(end_name) = string.iter().position(|ch| *ch == 0) else {
                continue;
            };
            let name = String::from_utf16_lossy(&string[..end_name]);
            if item.FmtValue.CStatus > 1 {
                continue;
            }
            let value = unsafe { item.FmtValue.Anonymous.doubleValue };
            if value.is_finite() && value >= 0.0 {
                result.push((name, value));
            }
        }
        Ok(result)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn strict_instance_validation() {
        assert_eq!(parse_physical_index("0 C:"), Some(0));
        assert_eq!(parse_physical_index("1 D:"), Some(1));
        assert_eq!(parse_physical_index("2"), Some(2));
        assert_eq!(parse_physical_index("_Total"), None);
        assert_eq!(parse_physical_index("disk C:"), None);
        assert_eq!(parse_physical_index("99999 C:"), None);
    }
    #[test]
    fn invalid_counters_not_zeroed() {
        assert_eq!(valid_measurement(f64::NAN), None);
        assert_eq!(valid_measurement(-1.0), None);
        assert_eq!(valid_measurement(f64::INFINITY), None);
        assert_eq!(valid_measurement(0.0), Some(0.0));
    }
    #[test]
    fn active_time_is_idle_complement_not_queue_derived_disk_time() {
        let disks = assemble_physical(PhysicalCounters {
            reads: vec![("2 D:".into(), 1024.0)],
            writes: vec![("2 D:".into(), 2048.0)],
            disk_time: vec![("2 D:".into(), 250.0)],
            idle: vec![("2 D:".into(), 90.0)],
            ..Default::default()
        });
        assert_eq!(disks.len(), 1);
        assert_eq!(disks[0].disk_index, Some(2));
        assert_eq!(disks[0].active_percent, Some(10.0));
        assert_eq!(disks[0].disk_time_percent, Some(250.0));
        assert_eq!(disks[0].read_bytes_per_sec, Some(1024.0));
        assert_eq!(disks[0].write_bytes_per_sec, Some(2048.0));
    }

    #[test]
    fn missing_idle_never_substitutes_queue_derived_disk_time() {
        let disks = assemble_physical(PhysicalCounters {
            disk_time: vec![("3 W:".into(), 640.0)],
            ..Default::default()
        });
        assert_eq!(disks.len(), 1);
        assert_eq!(disks[0].active_percent, None);
        assert_eq!(disks[0].disk_time_percent, Some(640.0));
    }

    #[test]
    fn invalid_idle_is_unavailable_or_clamped_not_guessed() {
        assert_eq!(active_from_idle(f64::NAN), None);
        assert_eq!(active_from_idle(-0.001), None);
        assert_eq!(active_from_idle(100.6), None);
        assert_eq!(active_from_idle(100.0), Some(0.0));
        assert_eq!(active_from_idle(100.4), Some(0.0));
        assert_eq!(active_from_idle(0.0), Some(100.0));
        assert_eq!(active_from_idle(37.5), Some(62.5));
    }

    #[test]
    fn active_is_bounded_while_legacy_disk_time_is_not_relabelled() {
        let disks = assemble_physical(PhysicalCounters {
            disk_time: vec![("1 C:".into(), 987.5)],
            idle: vec![("1 C:".into(), 100.003)],
            ..Default::default()
        });
        assert_eq!(disks[0].active_percent, Some(0.0));
        assert_eq!(disks[0].disk_time_percent, Some(987.5));
    }

    #[test]
    fn logical_volume_active_uses_its_own_idle_complement() {
        let volumes = assemble_logical(LogicalCounters {
            reads: vec![("C:".into(), 70.0)],
            writes: vec![("C:".into(), 20.0)],
            disk_time: vec![("C:".into(), 200.0), ("H:".into(), 5.0)],
            idle: vec![("C:".into(), 75.0)],
            response_seconds: vec![("C:".into(), 0.25)],
        });
        let c = volumes.get("C:").expect("C: must be observed");
        assert_eq!(c.active_percent, Some(25.0));
        assert_eq!(c.disk_time_percent, Some(200.0));
        assert_eq!(c.average_response_ms, Some(250.0));
        let h = volumes.get("H:").expect("H: must be observed");
        assert_eq!(h.active_percent, None);
        assert_eq!(h.disk_time_percent, Some(5.0));
    }

    #[test]
    fn ipc_keeps_active_time_and_queue_derived_disk_time_separate() {
        let disks = assemble_physical(PhysicalCounters {
            reads: vec![("1 C:".into(), 4096.0)],
            disk_time: vec![("1 C:".into(), 250.0)],
            idle: vec![("1 C:".into(), 90.0)],
            ..Default::default()
        });
        let json = serde_json::to_value(&disks[0]).expect("physical disk must serialize");
        assert_eq!(json["activePercent"], 10.0);
        assert_eq!(json["diskTimePercent"], 250.0);
        assert!(json.get("active_percent").is_none(), "camelCase contract");
        assert!(json.get("disk_time_percent").is_none(), "camelCase contract");

        let missing = assemble_physical(PhysicalCounters {
            disk_time: vec![("3 W:".into(), 640.0)],
            ..Default::default()
        });
        let json = serde_json::to_value(&missing[0]).expect("physical disk must serialize");
        assert!(
            json["activePercent"].is_null(),
            "missing idle must stay null"
        );
        assert_eq!(json["diskTimePercent"], 640.0);

        let volumes = assemble_logical(LogicalCounters {
            disk_time: vec![("C:".into(), 200.0)],
            idle: vec![("C:".into(), 75.0)],
            ..Default::default()
        });
        let json = serde_json::to_value(&volumes["C:"]).expect("volume must serialize");
        assert_eq!(json["activePercent"], 25.0);
        assert_eq!(json["diskTimePercent"], 200.0);
        assert!(json.get("active_percent").is_none(), "camelCase contract");
    }

    #[test]
    fn logical_volume_instance_validation() {
        assert_eq!(logical_letter("e:"), Some("E:".into()));
        assert_eq!(logical_letter("C:"), Some("C:".into()));
        assert_eq!(logical_letter("_Total"), None);
        assert_eq!(logical_letter("HarddiskVolume3"), None);
        assert_eq!(logical_letter("0 C:"), None);
    }
    #[test]
    fn logical_disk_join_preserves_only_verified_volume_counters() {
        let mut first = PhysicalDisk {
            instance: "0 E: G: H:".into(),
            disk_index: Some(0),
            identity: crate::disk_identity::DiskIdentity {
                volume_letters: vec!["E:".into(), "G:".into(), "H:".into()],
                volume_mapping_source: "windows-ioctl",
                ..Default::default()
            },
            read_bytes_per_sec: Some(10_000.),
            write_bytes_per_sec: Some(9_000.),
            active_percent: Some(15.),
            disk_time_percent: Some(42.),
            average_queue_length: None,
            average_response_ms: None,
            read_operations_per_sec: None,
            write_operations_per_sec: None,
            volumes: Vec::new(),
        };
        let second = PhysicalDisk {
            instance: "1 C:".into(),
            disk_index: Some(1),
            identity: crate::disk_identity::DiskIdentity {
                volume_letters: vec!["C:".into()],
                volume_mapping_source: "windows-ioctl",
                ..Default::default()
            },
            ..first.clone()
        };
        let mut values = std::collections::BTreeMap::new();
        values.insert(
            "H:".into(),
            LogicalVolume {
                letter: "H:".into(),
                read_bytes_per_sec: Some(100.),
                write_bytes_per_sec: Some(50.),
                active_percent: Some(2.),
                disk_time_percent: Some(9.),
                average_response_ms: Some(0.25),
            },
        );
        values.insert(
            "C:".into(),
            LogicalVolume {
                letter: "C:".into(),
                read_bytes_per_sec: Some(70.),
                write_bytes_per_sec: Some(20.),
                active_percent: Some(3.),
                disk_time_percent: Some(11.),
                average_response_ms: Some(0.12),
            },
        );
        let mut disks = [first.clone(), second];
        attach_logical_volumes(&mut disks, &values);
        assert_eq!(disks[0].volumes.len(), 1);
        assert_eq!(disks[0].volumes[0].letter, "H:");
        assert_eq!(disks[0].volumes[0].active_percent, Some(2.));
        assert_eq!(disks[0].active_percent, Some(15.));
        assert_eq!(disks[1].volumes.len(), 1);
        assert_eq!(disks[1].volumes[0].letter, "C:");
        first.identity.volume_letters.clear();
        attach_logical_volumes(std::slice::from_mut(&mut first), &values);
        assert!(
            first.volumes.is_empty(),
            "No mapping must never imply disk ownership"
        );
    }
    #[cfg(windows)]
    #[test]
    fn read_only_windows_logical_disk_counter_probe() {
        let Ok(mut query) = PdhQuery::new() else {
            return;
        };
        if query.collect().is_err() {
            return;
        }
        std::thread::sleep(Duration::from_millis(1150));
        if query.collect().is_err() {
            return;
        }
        let volumes = query.logical_values();
        eprintln!(
            "Windows LogicalDisk per-volume counters: {}",
            serde_json::to_string(&volumes).unwrap()
        );
        assert!(
            volumes
                .keys()
                .all(|letter| logical_letter(letter).as_deref() == Some(letter))
        );
        assert!(
            volumes
                .values()
                .all(|sample| sample.read_bytes_per_sec.is_none_or(|rate| rate >= 0.))
        );
        assert!(volumes.values().all(|sample| {
            sample
                .active_percent
                .is_none_or(|active| (0.0..=100.0).contains(&active))
                && sample
                    .disk_time_percent
                    .is_none_or(|disk_time| disk_time >= 0.0)
        }));
    }
    #[cfg(windows)]
    #[test]
    fn live_physical_to_logical_volume_join_is_not_inferred_from_rates() {
        let Ok(mut query) = PdhQuery::new() else {
            return;
        };
        if query.collect().is_err() {
            return;
        }
        std::thread::sleep(Duration::from_millis(1120));
        if query.collect().is_err() {
            return;
        }
        let Ok(mut disks) = query.read() else { return };
        let indices = disks
            .iter()
            .filter_map(|disk| disk.disk_index)
            .collect::<Vec<_>>();
        let identities = crate::disk_identity::enumerate(&indices);
        for disk in &mut disks {
            if let Some(index) = disk.disk_index {
                disk.identity =
                    crate::disk_identity::identity_for(index, &disk.instance, &identities);
            }
        }
        let logical = query.logical_values();
        attach_logical_volumes(&mut disks, &logical);
        for disk in &disks {
            assert!(
                disk.volumes
                    .iter()
                    .all(|volume| disk.identity.volume_letters.contains(&volume.letter))
            );
        }
        eprintln!(
            "Verified physical→logical volume groupings: {}",
            serde_json::to_string(
                &disks
                    .iter()
                    .map(|disk| (
                        disk.disk_index,
                        disk.identity.volume_letters.clone(),
                        disk.volumes
                            .iter()
                            .map(|v| v.letter.clone())
                            .collect::<Vec<_>>()
                    ))
                    .collect::<Vec<_>>()
            )
            .unwrap()
        );
    }
    #[test]
    fn initial_snapshot_is_honestly_unavailable() {
        let snapshot = PhysicalDiskSnapshot::empty();
        assert!(snapshot.disks.is_empty());
        assert_eq!(snapshot.status, "initializing");
        assert_eq!(snapshot.sequence, 0);
    }
    #[cfg(windows)]
    #[test]
    fn probes_windows_physical_disk_counters_without_modifying_disk_state() {
        let Ok(mut query) = PdhQuery::new() else {
            eprintln!("PhysicalDisk PDH not installed/available on this Windows runner");
            return; // Optional provider: absence cannot fail core Task tests.
        };
        if query.collect().is_err() {
            return;
        }
        std::thread::sleep(Duration::from_millis(1100));
        if query.collect().is_err() {
            return;
        }
        match query.read() {
            Ok(disks) => {
                eprintln!(
                    "PDH live physical disks: {}",
                    serde_json::to_string(&disks).unwrap()
                );
                assert!(disks.len() <= MAX_ITEMS);
                assert!(disks.iter().all(|disk| disk.disk_index.is_some()));
                assert!(disks.iter().all(|disk| {
                    disk.active_percent
                        .is_none_or(|active| (0.0..=100.0).contains(&active))
                        && disk
                            .disk_time_percent
                            .is_none_or(|disk_time| disk_time >= 0.0)
                }));
            }
            Err(reason) => eprintln!("PhysicalDisk counters unavailable: {reason}"),
        }
    }
    #[cfg(windows)]
    #[test]
    #[ignore = "explicit bounded microbenchmark; excluded from ordinary tests"]
    fn benchmark_pdh_refresh_overhead() {
        let mut query = PdhQuery::new().expect("PhysicalDisk category must be available");
        query.collect().expect("initial PDH observation");
        std::thread::sleep(Duration::from_millis(250));
        let mut elapsed = Vec::with_capacity(64);
        let mut readings = 0;
        for _ in 0..64 {
            let started = Instant::now();
            query.collect().expect("collect PDH");
            let disks = query.read().expect("decode PDH");
            let volumes = query.logical_values();
            elapsed.push(started.elapsed().as_secs_f64() * 1000.0);
            readings += disks.len() + volumes.len();
            std::thread::sleep(Duration::from_millis(30));
        }
        elapsed.sort_by(f64::total_cmp);
        eprintln!(
            "PDH 64 cycles (collect + thirteen physical/logical counter arrays): p50={:.3} ms p95={:.3} ms p99={:.3} ms; {} total disk/volume readings",
            elapsed[31], elapsed[60], elapsed[62], readings
        );
        assert!(readings > 0);
    }
}
