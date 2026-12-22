//! Read-only OS device snapshot collector.
//!
//! # Integration
//!
//! This module is self-contained. To wire it into the Tauri application:
//!
//! **Step 1 — `lib.rs`** add at the top:
//! ```ignore
//! mod system_devices;
//! ```
//!
//! **Step 2 — `lib.rs` `run()`** add to the builder:
//! ```ignore
//! .manage(system_devices::DeviceMonitor::new())
//! ```
//!
//! **Step 3 — new command** (add to `invoke_handler!` macro and to `lib.rs`):
//! ```ignore
//! #[tauri::command]
//! fn get_device_snapshot(
//!     state: tauri::State<'_, system_devices::DeviceMonitor>,
//! ) -> std::sync::Arc<system_devices::DeviceSnapshot> {
//!     state.get()
//! }
//! ```
//!
//! The monitor is intentionally lower-priority than the process sampler:
//! 1500 ms interval vs. 900 ms.  All reads return a shared `Arc`; callers
//! clone the Arc, not the data.
//!
//! # Honest limitations
//!
//! | Feature | Status | Reason |
//! |---------|--------|--------|
//! | Disk space (per volume) | Available | sysinfo Disks |
//! | Disk throughput | **Unavailable** | Requires PDH or WMI; process-level `disk_usage()` is OS I/O, not physical disk I/O |
//! | Network receive/transmit bytes/s | Available (None on first sample for each adapter) | sysinfo Networks delta |
//! | Network adapter MAC | Available | sysinfo |
//! | Network adapter manufacturer/model | **Unavailable** | Requires WMI or SetupDi |
//! | GPU counters | **Unavailable** | sysinfo has no GPU API; PDH/WMI excluded |
//! | Disk manufacturer/model | **Unavailable** | Requires WMI or SetupDi |
//!
//! No shell commands, no network requests, no inference.

use serde::Serialize;
use std::{
    collections::HashMap,
    sync::{Arc, RwLock},
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use sysinfo::{DiskKind, Disks, Networks};

const INTERVAL: Duration = Duration::from_millis(1500);
/// Guard against unusual volume configurations that would produce unbounded output.
const MAX_DISK_VOLUMES: usize = 64;
/// Guard against machines with extremely large numbers of virtual adapters.
const MAX_NETWORK_ADAPTERS: usize = 64;

// ---------------------------------------------------------------------------
// Public data contract — all fields serialise as camelCase.
// ---------------------------------------------------------------------------

/// One mounted volume with space metrics.
///
/// Throughput fields are permanently `None`; see `throughputStatus` for the
/// machine-readable explanation callers can surface in a UI.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiskVolume {
    /// Mount point, e.g. `"C:\\"` on Windows or `"/"` on Linux.
    pub mount_point: String,
    /// Volume label set by the OS/user, e.g. `"Local Disk"`.  May be empty.
    pub name: String,
    /// File system type string, e.g. `"NTFS"`, `"exFAT"`, `"ext4"`.
    pub file_system: String,
    /// `"SSD"`, `"HDD"`, or `"Unknown"`.
    pub kind: String,
    pub total_bytes: u64,
    pub available_bytes: u64,
    /// `total_bytes - available_bytes` (may differ from OS "used" by reserved blocks).
    pub used_bytes: u64,
    /// Always `None`.  Physical disk read throughput requires PDH or WMI.
    pub throughput_read_bytes_per_sec: Option<u64>,
    /// Always `None`.  Physical disk write throughput requires PDH or WMI.
    pub throughput_write_bytes_per_sec: Option<u64>,
    /// Human-readable explanation for why throughput counters are absent.
    pub throughput_status: String,
}

/// One OS network adapter with cumulative counters and derived rates.
///
/// `receiveBytesPerSec` and `transmitBytesPerSec` are `None` on the very
/// first sample for a given adapter (no prior delta window yet).  From the
/// second sample onward they are reliably computed from the sysinfo delta
/// divided by the measured elapsed duration.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NetworkAdapter {
    /// OS interface name.  May be a GUID string on Windows.
    pub name: String,
    /// MAC address `"xx:xx:xx:xx:xx:xx"`, or `None` for all-zero / unavailable.
    pub mac_address: Option<String>,
    /// Bytes received per second over the last sample interval.
    /// `None` only on the first observation of this adapter.
    pub receive_bytes_per_sec: Option<u64>,
    /// Bytes transmitted per second over the last sample interval.
    /// `None` only on the first observation of this adapter.
    pub transmit_bytes_per_sec: Option<u64>,
    /// Cumulative bytes received (may wrap on 32-bit OS counters).
    pub total_receive_bytes: u64,
    /// Cumulative bytes transmitted.
    pub total_transmit_bytes: u64,
    /// Local Windows IP Helper configuration. None if exact interface alias
    /// does not match; never assign another adapter's IPs by fuzzy lookup.
    pub details: Option<crate::network_details::AdapterDetails>,
}

/// GPU availability status.  Always `available: false` in this collector.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GpuInfo {
    /// Always `false`.  Set to `true` only when counters are actually available.
    pub available: bool,
    /// Present whenever `available` is `false`.
    pub unavailable_reason: Option<String>,
}

/// Immutable point-in-time device snapshot.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceSnapshot {
    /// Monotonically increasing counter; 0 means the sampler has not yet run.
    pub sequence: u64,
    /// Unix timestamp (ms) at the moment the snapshot was published.
    pub captured_at: u64,
    pub captured_mono_ms: u64,
    /// Wall-clock time spent collecting this sample, in milliseconds.
    pub duration_ms: u64,
    pub disks: Vec<DiskVolume>,
    pub network_adapters: Vec<NetworkAdapter>,
    pub gpu: GpuInfo,
    /// Non-fatal collection note, e.g. a subsystem that temporarily errored.
    /// Individual subsystem errors do not prevent the rest of the snapshot.
    pub error: Option<String>,
}

impl DeviceSnapshot {
    fn empty() -> Self {
        Self {
            sequence: 0,
            captured_at: unix_ms(),
            captured_mono_ms: 0,
            duration_ms: 0,
            disks: Vec::new(),
            network_adapters: Vec::new(),
            gpu: gpu_unavailable(),
            error: None,
        }
    }
}

// ---------------------------------------------------------------------------
// DeviceMonitor — public handle, safe to clone and share across threads.
// ---------------------------------------------------------------------------

/// Read-only device monitor.  Starts its background thread immediately on
/// construction.
///
/// ```ignore
/// // In Tauri setup:
/// .manage(DeviceMonitor::new())
/// // In a command:
/// fn my_cmd(state: State<DeviceMonitor>) -> Arc<DeviceSnapshot> { state.get() }
/// ```
#[derive(Clone)]
pub struct DeviceMonitor {
    current: Arc<RwLock<crate::dashboard_history::DashboardRing<DeviceSnapshot>>>,
}

impl DeviceMonitor {
    /// Creates the monitor and launches the background sampler thread.
    pub fn new() -> Self {
        let current = Arc::new(RwLock::new(crate::dashboard_history::DashboardRing::new(Arc::new(DeviceSnapshot::empty()), 1)));
        let published = Arc::clone(&current);
        thread::Builder::new()
            .name("task-device-sampler".into())
            .spawn(move || { crate::startup_lane::wait_optional(); sample_loop(published) })
            .expect("unable to start device sampler thread");
        Self { current }
    }

    /// Returns the latest snapshot.  Never blocks meaningfully; returns a
    /// structurally valid empty snapshot on a poisoned lock rather than panicking.
    pub fn get(&self) -> Arc<DeviceSnapshot> {
        match self.current.read() {
            Ok(guard) => guard.latest(),
            Err(_) => Arc::new(DeviceSnapshot::empty()),
        }
    }

    /// Avoid serializing large interface and volume inventories when the
    /// native generation has not advanced. The read lock is never held while
    /// serializing or waiting on the WebView IPC transport.
    pub fn dashboard_since(&self, sequence: u64) -> Result<Vec<Arc<crate::dashboard_history::SourceFrame>>, String> {
        self.current.read().map(|ring| ring.dashboard_since(sequence)).map_err(|_| "Network history unavailable".into())
    }
    pub fn since(&self, sequence: u64) -> Option<Arc<DeviceSnapshot>> {
        let guard = self.current.read().ok()?;
        guard.latest_since(sequence, |snapshot| snapshot.sequence)
    }
}

impl Default for DeviceMonitor {
    fn default() -> Self {
        Self::new()
    }
}

// ---------------------------------------------------------------------------
// Internal sampler — runs on a dedicated background thread.
// ---------------------------------------------------------------------------

fn unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

/// Returns bytes-per-second given a delta and a measured elapsed duration.
/// Returns `None` when `elapsed` is sub-millisecond (degenerate clock reading).
fn bytes_per_second(delta: u64, elapsed: Duration) -> Option<u64> {
    let ms = elapsed.as_millis();
    if ms == 0 {
        return None;
    }
    Some(((delta as u128 * 1_000 / ms).min(u64::MAX as u128)) as u64)
}

fn disk_kind_str(kind: DiskKind) -> &'static str {
    match kind {
        DiskKind::SSD => "SSD",
        DiskKind::HDD => "HDD",
        _ => "Unknown",
    }
}

fn gpu_unavailable() -> GpuInfo {
    GpuInfo {
        available: false,
        unavailable_reason: Some(
            "GPU counters require PDH or WMI; neither is available in this collector".into(),
        ),
    }
}

/// Per-adapter state retained across ticks to detect first-observation.
struct AdapterSeen;

fn sample_loop(current: Arc<RwLock<crate::dashboard_history::DashboardRing<DeviceSnapshot>>>) {
    let mut networks = Networks::new_with_refreshed_list();
    let mut disks = Disks::new_with_refreshed_list();
    let mut sequence = 0_u64;

    // Tracks which adapters have been seen at least once so we can mark
    // rates as None on their first appearance (no prior delta window).
    let mut seen_adapters: HashMap<String, AdapterSeen> = HashMap::new();
    let mut ip_configuration: Vec<crate::network_details::AdapterDetails> = Vec::new();
    let mut last_ip_query: Option<Instant> = None;

    // Set prev_tick AFTER initialization so the first elapsed accurately
    // measures only the sleep window, not the sysinfo init time.
    let mut prev_tick = Instant::now();

    loop {
        crate::runtime_activity::wait_for_next_optional(
            prev_tick,
            INTERVAL,
            Duration::from_secs(12),
            Duration::from_millis(400),
        );

        let tick = Instant::now();
        let elapsed = tick.duration_since(prev_tick);
        prev_tick = tick;
        sequence = sequence.wrapping_add(1);

        let sample_start = Instant::now();

        // --- Network adapters -------------------------------------------
        // IP configuration is slow-moving. A separate 30s local enumeration
        // keeps GetAdaptersAddresses off every 1.5s throughput sample.
        if crate::network_details::take_refresh_request()
            || last_ip_query.is_none_or(|last| last.elapsed() >= Duration::from_secs(30))
        {
            ip_configuration = crate::network_details::enumerate();
            last_ip_query = Some(Instant::now());
        }
        // false = keep adapters that temporarily disappear (USB dongles, VPNs)
        // rather than dropping and re-adding them on the next cycle.
        networks.refresh(false);

        let mut network_adapters = Vec::with_capacity(networks.len().min(MAX_NETWORK_ADAPTERS));
        let mut current_names: Vec<String> = Vec::with_capacity(networks.len());

        for (name, data) in networks.iter().take(MAX_NETWORK_ADAPTERS) {
            current_names.push(name.clone());
            let is_first = !seen_adapters.contains_key(name.as_str());

            let rx_delta = data.received();
            let tx_delta = data.transmitted();

            let (rx_rate, tx_rate) = if is_first {
                // The delta for a brand-new adapter covers an unknown window
                // that may include traffic before this process started.
                (None, None)
            } else {
                (
                    bytes_per_second(rx_delta, elapsed),
                    bytes_per_second(tx_delta, elapsed),
                )
            };

            let mac = {
                let m = data.mac_address().to_string();
                if m == "00:00:00:00:00:00" {
                    None
                } else {
                    Some(m)
                }
            };
            let details =
                crate::network_details::match_adapter(name, mac.as_deref(), &ip_configuration)
                    .cloned();
            network_adapters.push(NetworkAdapter {
                name: name.clone(),
                mac_address: mac,
                receive_bytes_per_sec: rx_rate,
                transmit_bytes_per_sec: tx_rate,
                total_receive_bytes: data.total_received(),
                total_transmit_bytes: data.total_transmitted(),
                details,
            });
        }

        // Record all observed adapters so next tick can compute rates.
        for name in &current_names {
            seen_adapters.entry(name.clone()).or_insert(AdapterSeen);
        }
        // Evict adapters that have not been seen for this cycle to bound memory.
        seen_adapters.retain(|name, _| current_names.contains(name));

        // --- Disk volumes ------------------------------------------------
        // false = update space on existing volumes, do not re-enumerate.
        // Call refresh_list() separately if hot-plug support is ever needed.
        disks.refresh(false);

        let mut disk_volumes = Vec::with_capacity(disks.list().len().min(MAX_DISK_VOLUMES));
        for disk in disks.list().iter().take(MAX_DISK_VOLUMES) {
            let total = disk.total_space();
            // Skip pseudo-devices and unmounted entries that report zero size.
            if total == 0 {
                continue;
            }
            let available = disk.available_space();
            disk_volumes.push(DiskVolume {
                mount_point: disk.mount_point().to_string_lossy().into_owned(),
                name: disk.name().to_string_lossy().into_owned(),
                file_system: disk.file_system().to_string_lossy().into_owned(),
                kind: disk_kind_str(disk.kind()).to_string(),
                total_bytes: total,
                available_bytes: available,
                used_bytes: total.saturating_sub(available),
                throughput_read_bytes_per_sec: None,
                throughput_write_bytes_per_sec: None,
                throughput_status: "unavailable: physical disk I/O counters require PDH or WMI"
                    .to_string(),
            });
        }

        let snapshot = Arc::new(DeviceSnapshot {
            sequence,
            captured_at: unix_ms(),
            captured_mono_ms: crate::recorder_clock::milliseconds(),
            duration_ms: sample_start.elapsed().as_millis() as u64,
            disks: disk_volumes,
            network_adapters,
            gpu: gpu_unavailable(),
            error: None,
        });

        if let Ok(mut slot) = current.write() {
            slot.publish(snapshot);
        }
    }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    // --- Pure unit tests (no hardware) ---

    #[test]
    fn bytes_per_second_basic() {
        assert_eq!(
            bytes_per_second(10_000, Duration::from_millis(500)),
            Some(20_000)
        );
        assert_eq!(
            bytes_per_second(1_500, Duration::from_millis(1_000)),
            Some(1_500)
        );
        assert_eq!(bytes_per_second(0, Duration::from_millis(1_000)), Some(0));
    }

    #[test]
    fn bytes_per_second_zero_elapsed_is_none() {
        assert_eq!(bytes_per_second(99_999, Duration::ZERO), None);
        assert_eq!(bytes_per_second(0, Duration::ZERO), None);
    }

    #[test]
    fn bytes_per_second_saturates_at_u64_max() {
        // Overflow must not panic; saturate at u64::MAX.
        assert_eq!(
            bytes_per_second(u64::MAX, Duration::from_millis(1)),
            Some(u64::MAX)
        );
    }

    #[test]
    fn disk_kind_str_all_variants() {
        assert_eq!(disk_kind_str(DiskKind::SSD), "SSD");
        assert_eq!(disk_kind_str(DiskKind::HDD), "HDD");
        assert_eq!(disk_kind_str(DiskKind::Unknown(-1)), "Unknown");
        assert_eq!(disk_kind_str(DiskKind::Unknown(0)), "Unknown");
    }

    #[test]
    fn empty_snapshot_structural_invariants() {
        let s = DeviceSnapshot::empty();
        assert_eq!(s.sequence, 0);
        assert!(s.disks.is_empty());
        assert!(s.network_adapters.is_empty());
        assert!(!s.gpu.available);
        assert!(s.gpu.unavailable_reason.is_some());
        assert!(s.error.is_none());
    }

    #[test]
    fn unchanged_device_generations_do_not_need_serialization() {
        let mut observation = DeviceSnapshot::empty();
        observation.sequence = 42;
        let original = Arc::new(observation);
        let monitor = DeviceMonitor {
            current: Arc::new(RwLock::new(crate::dashboard_history::DashboardRing::new(Arc::clone(&original), 1))),
        };
        assert!(monitor.since(42).is_none());
        assert!(monitor.since(43).is_none());
        let fresh = monitor.since(41).expect("changed generation");
        assert!(Arc::ptr_eq(&original, &fresh));
    }

    #[test]
    fn gpu_is_always_explicitly_unavailable() {
        let info = gpu_unavailable();
        assert!(!info.available, "GPU must never be claimed available");
        let reason = info.unavailable_reason.expect("reason must be present");
        // Reason must name the technology that would be needed.
        assert!(
            reason.to_lowercase().contains("pdh") || reason.to_lowercase().contains("wmi"),
            "reason should mention PDH or WMI, got: {reason}"
        );
    }

    #[test]
    fn disk_throughput_fields_are_explicitly_absent() {
        let vol = DiskVolume {
            mount_point: "C:\\".into(),
            name: "System".into(),
            file_system: "NTFS".into(),
            kind: "SSD".into(),
            total_bytes: 512_000_000_000,
            available_bytes: 100_000_000_000,
            used_bytes: 412_000_000_000,
            throughput_read_bytes_per_sec: None,
            throughput_write_bytes_per_sec: None,
            throughput_status: "unavailable: physical disk I/O counters require PDH or WMI".into(),
        };
        assert!(vol.throughput_read_bytes_per_sec.is_none());
        assert!(vol.throughput_write_bytes_per_sec.is_none());
        assert!(
            vol.throughput_status.contains("unavailable"),
            "throughputStatus must say 'unavailable', got: {}",
            vol.throughput_status
        );
    }

    #[test]
    fn snapshot_serialises_camel_case() {
        let snap = DeviceSnapshot::empty();
        let json =
            serde_json::to_value(&snap).expect("DeviceSnapshot must serialise without error");
        // Required camelCase fields must exist.
        assert!(json.get("capturedAt").is_some(), "capturedAt missing");
        assert!(json.get("durationMs").is_some(), "durationMs missing");
        assert!(
            json.get("networkAdapters").is_some(),
            "networkAdapters missing"
        );
        // snake_case must NOT appear — would break the frontend contract.
        assert!(
            json.get("captured_at").is_none(),
            "snake_case must not appear"
        );
        assert!(
            json.get("network_adapters").is_none(),
            "snake_case must not appear"
        );
    }

    #[test]
    fn disk_volume_serialises_camel_case() {
        let vol = DiskVolume {
            mount_point: "/".into(),
            name: "root".into(),
            file_system: "ext4".into(),
            kind: "SSD".into(),
            total_bytes: 100,
            available_bytes: 50,
            used_bytes: 50,
            throughput_read_bytes_per_sec: None,
            throughput_write_bytes_per_sec: None,
            throughput_status: "unavailable: physical disk I/O counters require PDH or WMI".into(),
        };
        let json = serde_json::to_value(&vol).unwrap();
        assert!(json.get("mountPoint").is_some());
        assert!(json.get("fileSystem").is_some());
        assert!(json.get("totalBytes").is_some());
        assert!(json.get("throughputStatus").is_some());
        assert!(json.get("mount_point").is_none());
    }

    #[test]
    fn network_adapter_serialises_camel_case() {
        let adapter = NetworkAdapter {
            name: "eth0".into(),
            mac_address: Some("aa:bb:cc:dd:ee:ff".into()),
            receive_bytes_per_sec: Some(1_000_000),
            transmit_bytes_per_sec: None,
            total_receive_bytes: 1_000_000_000,
            total_transmit_bytes: 500_000_000,
            details: None,
        };
        let json = serde_json::to_value(&adapter).unwrap();
        assert!(json.get("macAddress").is_some());
        assert!(json.get("receiveBytesPerSec").is_some());
        assert!(json.get("transmitBytesPerSec").is_some()); // present as null
        assert!(json.get("totalReceiveBytes").is_some());
        assert!(json.get("mac_address").is_none());
    }

    #[test]
    fn monitor_starts_and_returns_valid_snapshot() {
        let monitor = DeviceMonitor::new();
        let snap = monitor.get();
        // Pre-population: sequence 0 until sampler completes first cycle.
        assert!(!snap.gpu.available);
        assert!(snap.gpu.unavailable_reason.is_some());
    }

    #[test]
    fn monitor_clone_shares_same_snapshot() {
        let m1 = DeviceMonitor::new();
        let m2 = m1.clone();
        let s1 = m1.get();
        let s2 = m2.get();
        // Both handles read the same published snapshot.
        assert_eq!(s1.sequence, s2.sequence);
        assert!(Arc::ptr_eq(&s1, &s2));
    }

    #[test]
    fn monitor_get_never_panics() {
        // Repeated fast reads must not panic or deadlock.
        let monitor = DeviceMonitor::new();
        for _ in 0..50 {
            let snap = monitor.get();
            let _ = snap.sequence;
        }
    }

    // --- Live tests (require actual hardware; Windows-gated) ---

    #[cfg(windows)]
    #[test]
    fn live_at_least_one_disk_volume_after_first_cycle() {
        let monitor = DeviceMonitor::new();
        // Wait for the sampler to complete one full cycle.
        std::thread::sleep(Duration::from_millis(2_500));
        let snap = monitor.get();
        assert!(
            snap.sequence >= 1,
            "sampler must have completed at least one cycle (seq={})",
            snap.sequence
        );
        assert!(
            !snap.disks.is_empty(),
            "at least one mounted volume must be visible on Windows"
        );
        for disk in &snap.disks {
            assert!(
                disk.total_bytes > 0,
                "volume '{}' has zero total size",
                disk.mount_point
            );
            assert!(
                disk.used_bytes <= disk.total_bytes,
                "used_bytes ({}) > total_bytes ({}) for '{}'",
                disk.used_bytes,
                disk.total_bytes,
                disk.mount_point
            );
            assert!(
                disk.throughput_read_bytes_per_sec.is_none(),
                "throughput must not be fabricated"
            );
            assert!(
                disk.throughput_status.contains("unavailable"),
                "throughput_status must explain absence"
            );
        }
    }

    #[cfg(windows)]
    #[test]
    fn live_at_least_one_network_adapter_after_first_cycle() {
        let monitor = DeviceMonitor::new();
        std::thread::sleep(Duration::from_millis(2_500));
        let snap = monitor.get();
        assert!(
            !snap.network_adapters.is_empty(),
            "at least one network adapter must be visible on Windows"
        );
    }

    #[cfg(windows)]
    #[test]
    fn live_network_rates_are_some_after_second_cycle() {
        let monitor = DeviceMonitor::new();
        // Two full cycles: 1st marks adapters as seen; 2nd computes rates.
        std::thread::sleep(Duration::from_millis(4_000));
        let snap = monitor.get();
        assert!(
            snap.sequence >= 2,
            "need at least two samples for rate assertion (seq={})",
            snap.sequence
        );
        // On a typical Windows machine, loopback or LAN adapter will have seen
        // at least some traffic, so at least one adapter should have a rate.
        let any_rate = snap
            .network_adapters
            .iter()
            .any(|a| a.receive_bytes_per_sec.is_some());
        assert!(
            any_rate,
            "expected at least one adapter with a computed rate after two samples"
        );
    }

    #[cfg(windows)]
    #[test]
    fn live_disk_file_system_is_nonempty() {
        let monitor = DeviceMonitor::new();
        std::thread::sleep(Duration::from_millis(2_500));
        let snap = monitor.get();
        for disk in &snap.disks {
            assert!(
                !disk.file_system.is_empty(),
                "file_system must not be empty for '{}'",
                disk.mount_point
            );
        }
    }

    #[cfg(windows)]
    #[test]
    fn live_sequence_advances_across_reads() {
        let monitor = DeviceMonitor::new();
        std::thread::sleep(Duration::from_millis(2_000));
        let seq1 = monitor.get().sequence;
        std::thread::sleep(Duration::from_millis(2_000));
        let seq2 = monitor.get().sequence;
        assert!(
            seq2 > seq1,
            "sequence must advance between samples: {seq1} -> {seq2}"
        );
    }
}
