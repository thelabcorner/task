//! Authoritative per-process WDDM GPU attribution from Windows performance
//! counters. This module never projects a global adapter metric onto a process.
//!
//! Sources (PDH, English counter paths so the lookup is locale-independent):
//! - `\GPU Engine(*)\Utilization Percentage`
//! - `\GPU Process Memory(*)\Dedicated Usage`
//! - `\GPU Process Memory(*)\Shared Usage`
//! - `\GPU Process Memory(*)\Total Committed`
//!
//! Microsoft's DirectX team documents Task Manager's per-process GPU value as
//! the *busiest engine across all GPUs* for that process, with a second column
//! naming the GPU/engine. It is not the sum of engines and not a global GPU
//! reading. The same article documents that per-process shared GPU memory
//! includes cross-process shared allocations and therefore over-counts when
//! process rows are added together.
//!
//! Acquisition is strictly on-demand: one fresh PDH query per call, no helper
//! thread and no periodic sampler. GPU Engine utilization is a rate counter,
//! so a bounded baseline/sample interval is required; GPU Process Memory is an
//! instantaneous gauge and needs only one collect when no engine counter exists.
//!
//! PID reuse: PDH instance names contain only a PID. The caller therefore
//! supplies the exact creation FILETIME and this module holds one read-only
//! process HANDLE across the whole source query. The same handle's creation
//! time and liveness are checked before and after sampling. Any mismatch or
//! exit returns an error instead of attributing numbers to a recycled PID.
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::sync::{Mutex, MutexGuard, TryLockError};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// Task Manager updates GPU counters about once per second. This is also the
/// bounded wait used to turn the GPU Engine rate counter into a percentage.
pub const SAMPLE_INTERVAL_MS: u64 = 1_000;

const MAX_COUNTER_BYTES: u32 = 4 * 1024 * 1024;
const MAX_COUNTER_INSTANCES: u32 = 16_384;
const MAX_PHYSICAL_INDEX: u32 = 64;
const MAX_ENGINE_INDEX: u32 = 128;
const MAX_ENGINE_TYPE_LEN: usize = 64;

/// Process-wide single-flight permit. Two rapid UI actions must not run two
/// one-second provider reads at once. The permit is held only for the duration
/// of one on-demand read; it is not a sampler lease.
static SAMPLE_PERMIT: Mutex<()> = Mutex::new(());

fn acquire_permit(permit: &'static Mutex<()>) -> Result<MutexGuard<'static, ()>, String> {
    match permit.try_lock() {
        Ok(guard) => Ok(guard),
        Err(TryLockError::Poisoned(poisoned)) => Ok(poisoned.into_inner()),
        Err(TryLockError::WouldBlock) => Err(
            "Another on-demand per-PID GPU attribution read is already in progress; retry after it completes"
                .into(),
        ),
    }
}

const SOURCE: &str = "Windows WDDM / PDH";
const SCOPE: &str = "per-process GPU Engine and GPU Process Memory instances filtered by exact PID";
const AGGREGATION: &str =
    "busiest observed engine across adapters (Task Manager process GPU semantics)";
const COUNTER_PATHS: [&str; 4] = [
    r"\GPU Engine(*)\Utilization Percentage",
    r"\GPU Process Memory(*)\Dedicated Usage",
    r"\GPU Process Memory(*)\Shared Usage",
    r"\GPU Process Memory(*)\Total Committed",
];

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessGpuEngine {
    pub adapter_luid: String,
    pub physical_index: u32,
    pub engine_index: u32,
    /// Exact `engtype` token from the provider instance, e.g. `3d`, `copy`,
    /// `videodecode`. The UI may humanize it; provenance stays exact.
    pub engine_type: String,
    /// A present engine instance with a valid rate reading, or `None` when the
    /// provider exposed the instance but no valid rate was available.
    pub utilization_percent: Option<f64>,
    /// Joined by exact LUID from DXGI; never by display order. Optional because
    /// adapter enumeration is independent and may fail.
    pub adapter_name: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessGpuMemory {
    pub adapter_luid: String,
    pub physical_index: u32,
    pub dedicated_bytes: Option<u64>,
    pub shared_bytes: Option<u64>,
    /// Distinct from dedicated + shared; this is the provider's own committed
    /// accounting and is not recomputed by this module.
    pub committed_bytes: Option<u64>,
    pub adapter_name: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessGpuAttribution {
    pub pid: u32,
    /// Echo of the exact creation FILETIME verified on the sampled handle.
    pub creation_ticks: String,
    /// `ready` — at least one authoritative per-PID instance was observed.
    /// `no_gpu_activity` — every applicable provider channel was available and
    ///   reported no instance for this exact PID. This is a sampled absence,
    ///   not a fabricated 0%.
    /// `provider_unavailable` — neither GPU counter set is exposed.
    /// `sample_unavailable` — the provider exists but a channel failed, or a
    ///   channel was unavailable while another channel had no instance, so
    ///   absence cannot be asserted.
    pub status: &'static str,
    pub source: &'static str,
    pub scope: &'static str,
    pub aggregation: &'static str,
    pub counter_paths: Vec<&'static str>,
    /// Always false: no `GPU Adapter Memory` global value is ever substituted.
    pub global_adapter_metrics_used: bool,
    pub identity_verified: bool,
    pub captured_at: u64,
    pub sample_interval_ms: u64,
    pub sample_duration_ms: u64,
    pub engine_counter_available: bool,
    pub memory_counter_available: bool,
    /// Busiest engine's utilization. `None` means unknown/unavailable, never 0.
    pub gpu_utilization_percent: Option<f64>,
    pub busiest_engine: Option<ProcessGpuEngine>,
    pub engines: Vec<ProcessGpuEngine>,
    pub memory: Vec<ProcessGpuMemory>,
    /// Sum of the observed per-adapter process memory rows. Shared bytes are
    /// not additive across processes because Windows counts cross-process
    /// shared allocations against every participating process.
    pub dedicated_bytes: Option<u64>,
    pub shared_bytes: Option<u64>,
    pub committed_bytes: Option<u64>,
    pub adapter_count: u32,
    pub message: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct EngineId {
    index: u32,
    kind: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct InstanceId {
    pid: u32,
    luid: String,
    physical_index: u32,
    engine: Option<EngineId>,
}

#[derive(Debug, Clone, PartialEq)]
struct RawEngine {
    identity: InstanceId,
    /// `None` preserves an observed engine instance whose formatted rate is
    /// invalid/unavailable; it must never become 0%.
    utilization_percent: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
struct MemoryValues {
    dedicated_bytes: Option<u64>,
    shared_bytes: Option<u64>,
    committed_bytes: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct RawMemory {
    identity: InstanceId,
    values: MemoryValues,
}

/// One provider sample. `*_available` means the PDH counter was successfully
/// added; `*_error` means it was added but could not be read. Keeping these
/// separate lets the UI distinguish "provider absent" from "provider failed".
#[derive(Debug, Clone, Default)]
struct RawSample {
    engine_available: bool,
    memory_available: bool,
    provider_error: Option<String>,
    sample_error: Option<String>,
    engine_error: Option<String>,
    memory_error: Option<String>,
    warnings: Vec<String>,
    engines: Vec<RawEngine>,
    memory: Vec<RawMemory>,
    malformed_instances: u32,
    /// Provider readings skipped because PDH reported an invalid status, a
    /// negative value, or a non-finite value. Reported as unknown, not zero.
    invalid_readings: u32,
    sample_interval_ms: u64,
}

fn timestamp_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
        .min(u128::from(u64::MAX)) as u64
}

fn parse_hex_u32(source: &str) -> Option<u32> {
    let raw = source.strip_prefix("0x")?;
    if raw.len() != 8 || !raw.bytes().all(|unit| unit.is_ascii_hexdigit()) {
        return None;
    }
    u32::from_str_radix(raw, 16).ok()
}

/// Strict grammar for WDDM PDH instance names:
/// `pid_<pid>_luid_0x<high>_0x<low>_phys_<n>[_eng_<n>_engtype_<type>]`.
/// `_Total`, adapter-only names, malformed hex, and unknown suffixes are
/// rejected; they must never be guessed into a process or adapter identity.
fn parse_instance(raw: &str) -> Option<InstanceId> {
    let rest = raw.strip_prefix("pid_")?;
    let mut parts = rest.split('_');
    let pid = parts.next()?.parse::<u32>().ok()?;
    if parts.next()? != "luid" {
        return None;
    }
    let high = parse_hex_u32(parts.next()?)?;
    let low = parse_hex_u32(parts.next()?)?;
    if parts.next()? != "phys" {
        return None;
    }
    let physical_index = parts.next()?.parse::<u32>().ok()?;
    if physical_index > MAX_PHYSICAL_INDEX {
        return None;
    }
    let engine = match parts.next() {
        None => None,
        Some("eng") => {
            let index = parts.next()?.parse::<u32>().ok()?;
            if index > MAX_ENGINE_INDEX || parts.next()? != "engtype" {
                return None;
            }
            let mut kind_parts = Vec::new();
            for part in parts {
                if part.is_empty() {
                    return None;
                }
                kind_parts.push(part);
            }
            if kind_parts.is_empty() {
                return None;
            }
            let kind = kind_parts.join("_");
            if kind.len() > MAX_ENGINE_TYPE_LEN
                || !kind
                    .bytes()
                    .all(|unit| unit.is_ascii_alphanumeric() || unit == b'_')
            {
                return None;
            }
            Some(EngineId { index, kind })
        }
        Some(_) => return None,
    };
    Some(InstanceId {
        pid,
        luid: format!("0x{high:08X}_0x{low:08X}"),
        physical_index,
        engine,
    })
}

fn parse_engine_instance(raw: &str) -> Option<InstanceId> {
    let instance = parse_instance(raw)?;
    instance.engine.as_ref()?;
    Some(instance)
}

fn parse_memory_instance(raw: &str) -> Option<InstanceId> {
    let instance = parse_instance(raw)?;
    if instance.engine.is_some() {
        return None;
    }
    Some(instance)
}

fn merge_max(current: &mut Option<u64>, candidate: Option<u64>) {
    if let Some(candidate) = candidate {
        *current = Some(current.map_or(candidate, |existing| existing.max(candidate)));
    }
}

fn total(values: impl Iterator<Item = Option<u64>>) -> Option<u64> {
    let mut observed = false;
    let mut sum = 0_u64;
    for value in values.flatten() {
        observed = true;
        sum = sum.saturating_add(value);
    }
    observed.then_some(sum)
}

fn assemble(
    pid: u32,
    creation_ticks: &str,
    raw: RawSample,
    duration: Duration,
    adapter_names: &HashMap<String, String>,
) -> ProcessGpuAttribution {
    let mut engine_map: BTreeMap<(String, u32, u32, String), Option<f64>> = BTreeMap::new();
    for reading in raw.engines {
        if reading.identity.pid != pid {
            continue;
        }
        let Some(engine) = reading.identity.engine.as_ref() else {
            continue;
        };
        let key = (
            reading.identity.luid.clone(),
            reading.identity.physical_index,
            engine.index,
            engine.kind.clone(),
        );
        // Duplicate identical provider instance names are collapsed to the
        // largest valid reading. Summing duplicate names would invent
        // utilization; an invalid duplicate never erases a valid one.
        let entry = engine_map.entry(key).or_insert(None);
        if let Some(candidate) = reading.utilization_percent {
            let candidate = candidate.clamp(0.0, 100.0);
            *entry = Some(entry.map_or(candidate, |existing| existing.max(candidate)));
        }
    }
    let mut engines = engine_map
        .into_iter()
        .map(
            |((luid, physical_index, engine_index, engine_type), utilization)| ProcessGpuEngine {
                adapter_name: adapter_names.get(&luid).cloned(),
                adapter_luid: luid,
                physical_index,
                engine_index,
                engine_type,
                utilization_percent: utilization,
            },
        )
        .collect::<Vec<_>>();
    // Deterministic: highest valid utilization first, then exact LUID, physical
    // index, engine index and raw engtype. Equal rows therefore never flicker.
    engines.sort_by(|left, right| {
        right
            .utilization_percent
            .unwrap_or(f64::NEG_INFINITY)
            .total_cmp(&left.utilization_percent.unwrap_or(f64::NEG_INFINITY))
            .then_with(|| left.adapter_luid.cmp(&right.adapter_luid))
            .then_with(|| left.physical_index.cmp(&right.physical_index))
            .then_with(|| left.engine_index.cmp(&right.engine_index))
            .then_with(|| left.engine_type.cmp(&right.engine_type))
    });
    // "Busiest engine" is only a valid label when a numeric rate exists. An
    // observed engine with an unavailable rate remains a row with null.
    let busiest_engine = engines
        .iter()
        .find(|engine| engine.utilization_percent.is_some())
        .cloned();
    let gpu_utilization_percent = busiest_engine
        .as_ref()
        .and_then(|engine| engine.utilization_percent);

    let mut memory_map: BTreeMap<(String, u32), MemoryValues> = BTreeMap::new();
    for reading in raw.memory {
        if reading.identity.pid != pid || reading.identity.engine.is_some() {
            continue;
        }
        let values = memory_map
            .entry((
                reading.identity.luid.clone(),
                reading.identity.physical_index,
            ))
            .or_default();
        merge_max(&mut values.dedicated_bytes, reading.values.dedicated_bytes);
        merge_max(&mut values.shared_bytes, reading.values.shared_bytes);
        merge_max(&mut values.committed_bytes, reading.values.committed_bytes);
    }
    let memory = memory_map
        .into_iter()
        .map(|((luid, physical_index), values)| ProcessGpuMemory {
            adapter_name: adapter_names.get(&luid).cloned(),
            adapter_luid: luid,
            physical_index,
            dedicated_bytes: values.dedicated_bytes,
            shared_bytes: values.shared_bytes,
            committed_bytes: values.committed_bytes,
        })
        .collect::<Vec<_>>();

    let dedicated_bytes = total(memory.iter().map(|row| row.dedicated_bytes));
    let shared_bytes = total(memory.iter().map(|row| row.shared_bytes));
    let committed_bytes = total(memory.iter().map(|row| row.committed_bytes));
    let adapter_count = engines
        .iter()
        .map(|engine| engine.adapter_luid.as_str())
        .chain(memory.iter().map(|row| row.adapter_luid.as_str()))
        .collect::<BTreeSet<_>>()
        .len() as u32;

    let engine_usable = raw.engine_available && raw.engine_error.is_none();
    let memory_usable = raw.memory_available && raw.memory_error.is_none();
    let has_process_rows = !engines.is_empty() || !memory.is_empty();
    let status = if raw.sample_error.is_some() {
        "sample_unavailable"
    } else if !raw.engine_available && !raw.memory_available {
        "provider_unavailable"
    } else if has_process_rows {
        "ready"
    } else if engine_usable && memory_usable {
        "no_gpu_activity"
    } else {
        "sample_unavailable"
    };

    let mut notes = Vec::new();
    if let Some(error) = raw.provider_error {
        notes.push(error);
    }
    if let Some(error) = raw.sample_error {
        notes.push(error);
    }
    if let Some(error) = raw.engine_error {
        notes.push(format!("GPU Engine counter unavailable: {error}"));
    }
    if let Some(error) = raw.memory_error {
        notes.push(format!("GPU Process Memory counters unavailable: {error}"));
    }
    notes.extend(raw.warnings);
    if raw.malformed_instances > 0 {
        notes.push(format!(
            "Ignored {} malformed GPU counter instance name(s).",
            raw.malformed_instances
        ));
    }
    if raw.invalid_readings > 0 {
        notes.push(format!(
            "{} provider counter reading(s) had invalid PDH status or an out-of-range value and were exposed as unknown, not zero.",
            raw.invalid_readings
        ));
    }
    if !engines.is_empty() && gpu_utilization_percent.is_none() && engine_usable {
        notes.push(
            "GPU Engine instances were observed for this PID but no valid utilization rate was available; utilization is unknown, not 0%."
                .into(),
        );
    } else if status == "no_gpu_activity" {
        notes.push(
            "No WDDM per-process GPU instance was observed for this exact PID during the sample; this is not a measured 0% and no global adapter value was substituted."
                .into(),
        );
    } else if status == "ready" && engines.is_empty() {
        notes.push(
            "No GPU Engine utilization is available for this PID; utilization is unknown, not 0%."
                .into(),
        );
    } else if status == "provider_unavailable" {
        notes.push(
            "Windows did not expose the GPU Engine and GPU Process Memory counter sets; per-process GPU metrics are unavailable."
                .into(),
        );
    } else if status == "sample_unavailable" {
        notes.push(
            "Per-PID GPU attribution is incomplete for this sample; unavailable fields are unknown, not zero."
                .into(),
        );
    }

    ProcessGpuAttribution {
        pid,
        creation_ticks: creation_ticks.to_string(),
        status,
        source: SOURCE,
        scope: SCOPE,
        aggregation: AGGREGATION,
        counter_paths: COUNTER_PATHS.to_vec(),
        global_adapter_metrics_used: false,
        identity_verified: true,
        captured_at: timestamp_ms(),
        sample_interval_ms: raw.sample_interval_ms,
        sample_duration_ms: duration.as_millis().min(u128::from(u64::MAX)) as u64,
        engine_counter_available: engine_usable,
        memory_counter_available: memory_usable,
        gpu_utilization_percent,
        busiest_engine,
        engines,
        memory,
        dedicated_bytes,
        shared_bytes,
        committed_bytes,
        adapter_count,
        message: (!notes.is_empty()).then(|| notes.join(" ")),
    }
}

fn validate_creation_token(expected: &str) -> Result<u64, String> {
    if expected.is_empty()
        || expected.len() > 20
        || !expected.bytes().all(|unit| unit.is_ascii_digit())
    {
        return Err("Invalid full-resolution process creation identity".into());
    }
    let ticks = expected
        .parse::<u64>()
        .map_err(|_| "Process creation identity is not representable".to_string())?;
    if ticks == 0 {
        return Err("Missing process creation identity".into());
    }
    Ok(ticks)
}

fn read_inner<S>(
    pid: u32,
    expected_creation_ticks: &str,
    adapter_names: &HashMap<String, String>,
    sample: S,
) -> Result<ProcessGpuAttribution, String>
where
    S: FnOnce() -> RawSample,
{
    let started = Instant::now();
    #[cfg(windows)]
    let guard = native::IdentityGuard::open_exact(pid, expected_creation_ticks)?;
    let raw = sample();
    #[cfg(windows)]
    guard.verify_alive()?;
    Ok(assemble(
        pid,
        expected_creation_ticks,
        raw,
        started.elapsed(),
        adapter_names,
    ))
}

/// Read authoritative per-PID GPU attribution on demand.
///
/// The command wrapper must run this on a blocking worker because the GPU
/// Engine rate counter needs a bounded 1 s baseline interval. There is no
/// background thread, no persistent query, and no periodic sampling.
#[cfg(windows)]
pub fn read(pid: u32, expected_creation_ticks: &str) -> Result<ProcessGpuAttribution, String> {
    let _permit = acquire_permit(&SAMPLE_PERMIT)?;
    let adapter_names = adapter_names();
    read_inner(pid, expected_creation_ticks, &adapter_names, native::sample)
}

#[cfg(not(windows))]
pub fn read(_pid: u32, _expected_creation_ticks: &str) -> Result<ProcessGpuAttribution, String> {
    Err("Per-process WDDM GPU attribution requires Windows".into())
}

#[cfg(all(windows, not(test)))]
fn adapter_names() -> HashMap<String, String> {
    // Reuse the existing DXGI LUID join; never assign a name by adapter order.
    crate::gpu_dxgi::enumerate()
        .into_iter()
        .map(|(luid, capacity)| (luid, capacity.name))
        .collect()
}

#[cfg(any(not(windows), test))]
fn adapter_names() -> HashMap<String, String> {
    HashMap::new()
}

#[cfg(windows)]
mod native {
    use super::*;
    use std::ptr;
    use windows_sys::Win32::Foundation::{CloseHandle, FILETIME, HANDLE};
    use windows_sys::Win32::System::Performance::*;
    use windows_sys::Win32::System::Threading::{
        GetExitCodeProcess, GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
    };

    const STILL_ACTIVE: u32 = 259;

    pub(super) struct IdentityGuard {
        handle: HANDLE,
        creation_ticks: u64,
    }

    impl IdentityGuard {
        pub(super) fn open_exact(pid: u32, expected: &str) -> Result<Self, String> {
            let expected_ticks = validate_creation_token(expected)?;
            let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
            if handle.is_null() {
                return Err(format!(
                    "Windows denied the read-only process identity query for PID {pid}: {}",
                    std::io::Error::last_os_error()
                ));
            }
            let guard = Self {
                handle,
                creation_ticks: expected_ticks,
            };
            let actual = guard.handle_creation_ticks()?;
            if actual != expected_ticks {
                return Err(format!(
                    "Process creation identity mismatch for PID {pid}; refusing per-PID GPU attribution because the PID may have been reused"
                ));
            }
            guard.verify_alive()?;
            Ok(guard)
        }

        fn handle_creation_ticks(&self) -> Result<u64, String> {
            let zero = || FILETIME {
                dwLowDateTime: 0,
                dwHighDateTime: 0,
            };
            let mut created = zero();
            let mut exited = zero();
            let mut kernel = zero();
            let mut user = zero();
            if unsafe {
                GetProcessTimes(
                    self.handle,
                    &mut created,
                    &mut exited,
                    &mut kernel,
                    &mut user,
                )
            } == 0
            {
                return Err(format!(
                    "Cannot read process creation identity: {}",
                    std::io::Error::last_os_error()
                ));
            }
            Ok((u64::from(created.dwHighDateTime) << 32) | u64::from(created.dwLowDateTime))
        }

        pub(super) fn verify_alive(&self) -> Result<(), String> {
            let mut exit_code = 0_u32;
            if unsafe { GetExitCodeProcess(self.handle, &mut exit_code) } == 0 {
                return Err(format!(
                    "Cannot verify process liveness during GPU sampling: {}",
                    std::io::Error::last_os_error()
                ));
            }
            if exit_code != STILL_ACTIVE {
                return Err(
                    "Process exited during GPU sampling; per-PID counters cannot be attributed safely"
                        .into(),
                );
            }
            if self.handle_creation_ticks()? != self.creation_ticks {
                return Err(
                    "Process creation identity changed during GPU sampling; refusing per-PID GPU attribution"
                        .into(),
                );
            }
            Ok(())
        }
    }

    impl Drop for IdentityGuard {
        fn drop(&mut self) {
            if !self.handle.is_null() {
                unsafe { CloseHandle(self.handle) };
            }
        }
    }

    #[cfg_attr(not(test), allow(dead_code))]
    pub(super) fn current_creation_ticks(pid: u32) -> Result<u64, String> {
        let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
        if handle.is_null() {
            return Err(format!(
                "Windows denied the read-only process identity query for PID {pid}: {}",
                std::io::Error::last_os_error()
            ));
        }
        let guard = IdentityGuard {
            handle,
            creation_ticks: 0,
        };
        guard.handle_creation_ticks()
    }

    struct Query {
        query: PDH_HQUERY,
        engine: PDH_HCOUNTER,
        dedicated: PDH_HCOUNTER,
        shared: PDH_HCOUNTER,
        committed: PDH_HCOUNTER,
        add_errors: Vec<String>,
    }

    impl Drop for Query {
        fn drop(&mut self) {
            if !self.query.is_null() {
                unsafe {
                    PdhCloseQuery(self.query);
                }
            }
        }
    }

    /// GPU counter instance name paired with its formatted PDH value.
    type FormattedCounterValues = Vec<(String, Option<f64>)>;

    impl Query {
        fn add(query: PDH_HQUERY, name: &str) -> PDH_HCOUNTER {
            let wide: Vec<u16> = name.encode_utf16().chain(Some(0)).collect();
            let mut counter: PDH_HCOUNTER = ptr::null_mut();
            let code = unsafe { PdhAddEnglishCounterW(query, wide.as_ptr(), 0, &mut counter) };
            if code == 0 && !counter.is_null() {
                counter
            } else {
                ptr::null_mut()
            }
        }

        fn new() -> Result<Self, String> {
            let mut query = ptr::null_mut();
            let code = unsafe { PdhOpenQueryW(ptr::null(), 0, &mut query) };
            if code != 0 || query.is_null() {
                return Err(format!("Cannot open WDDM GPU PDH query (0x{code:08X})"));
            }
            let mut add_errors = Vec::new();
            let engine = Self::add(query, COUNTER_PATHS[0]);
            if engine.is_null() {
                add_errors.push(format!("{} is not exposed", COUNTER_PATHS[0]));
            }
            let dedicated = Self::add(query, COUNTER_PATHS[1]);
            let shared = Self::add(query, COUNTER_PATHS[2]);
            let committed = Self::add(query, COUNTER_PATHS[3]);
            if dedicated.is_null() && shared.is_null() && committed.is_null() {
                add_errors.push("GPU Process Memory counters are not exposed".into());
            }
            Ok(Self {
                query,
                engine,
                dedicated,
                shared,
                committed,
                add_errors,
            })
        }

        fn collect(&self) -> Result<(), String> {
            let code = unsafe { PdhCollectQueryData(self.query) };
            if code == 0 {
                Ok(())
            } else {
                Err(format!("WDDM GPU PDH sample failed (0x{code:08X})"))
            }
        }

        fn read_counter(
            counter: PDH_HCOUNTER,
        ) -> Result<(FormattedCounterValues, u32), String> {
            if counter.is_null() {
                return Ok((Vec::new(), 0));
            }
            // A wildcard query can gain or lose instances between the sizing
            // call and the read. Retry once with the fresh size; never return a
            // partially parsed stale buffer.
            for _attempt in 0..2 {
                let (mut size, mut count) = (0_u32, 0_u32);
                let code = unsafe {
                    PdhGetFormattedCounterArrayW(
                        counter,
                        PDH_FMT_DOUBLE,
                        &mut size,
                        &mut count,
                        ptr::null_mut(),
                    )
                };
                if code != PDH_MORE_DATA && code != 0 {
                    return Err(format!(
                        "Cannot enumerate a WDDM GPU counter (0x{code:08X})"
                    ));
                }
                if size == 0 {
                    return Ok((Vec::new(), 0));
                }
                if size > MAX_COUNTER_BYTES || count > MAX_COUNTER_INSTANCES {
                    return Err("WDDM GPU counter output exceeded the hard limit".into());
                }
                let mut buffer =
                    vec![0_usize; (size as usize).div_ceil(std::mem::size_of::<usize>())];
                size = (buffer.len() * std::mem::size_of::<usize>()) as u32;
                count = 0;
                let code = unsafe {
                    PdhGetFormattedCounterArrayW(
                        counter,
                        PDH_FMT_DOUBLE,
                        &mut size,
                        &mut count,
                        buffer.as_mut_ptr().cast(),
                    )
                };
                if code == PDH_MORE_DATA {
                    continue;
                }
                if code != 0 || count > MAX_COUNTER_INSTANCES {
                    return Err(format!(
                        "WDDM GPU counter instances changed during read (0x{code:08X})"
                    ));
                }
                let first = buffer.as_ptr() as usize;
                let last = first + buffer.len() * std::mem::size_of::<usize>();
                let values = unsafe {
                    std::slice::from_raw_parts(
                        buffer.as_ptr().cast::<PDH_FMT_COUNTERVALUE_ITEM_W>(),
                        count as usize,
                    )
                };
                let mut out = Vec::with_capacity(values.len().min(MAX_COUNTER_INSTANCES as usize));
                let mut invalid = 0_u32;
                for item in values {
                    let address = item.szName as usize;
                    if address < first || address >= last || !address.is_multiple_of(2) {
                        invalid = invalid.saturating_add(1);
                        continue;
                    }
                    let max_chars = ((last - address) / 2).min(260);
                    let chars = unsafe { std::slice::from_raw_parts(item.szName, max_chars) };
                    let Some(length) = chars.iter().position(|unit| *unit == 0) else {
                        invalid = invalid.saturating_add(1);
                        continue;
                    };
                    let name = String::from_utf16_lossy(&chars[..length]);
                    // PDH_CSTATUS_VALID_DATA (0) and PDH_CSTATUS_NEW_DATA (1)
                    // are usable. Any other status, a negative rate, NaN or
                    // infinity is preserved as an observed instance with an
                    // unknown value, never coerced to 0%.
                    let reading = unsafe { item.FmtValue.Anonymous.doubleValue };
                    if item.FmtValue.CStatus > 1 || !reading.is_finite() || reading < 0.0 {
                        out.push((name, None));
                        invalid = invalid.saturating_add(1);
                    } else {
                        out.push((name, Some(reading)));
                    }
                }
                return Ok((out, invalid));
            }
            Err("WDDM GPU counter instance set did not stabilize within two reads".into())
        }

        fn read_engines(&self) -> (Vec<RawEngine>, u32, u32, Option<String>) {
            if self.engine.is_null() {
                return (Vec::new(), 0, 0, None);
            }
            match Self::read_counter(self.engine) {
                Ok((records, invalid)) => {
                    let mut malformed = 0_u32;
                    let mut engines = Vec::new();
                    for (name, utilization_percent) in records {
                        match parse_engine_instance(&name) {
                            Some(identity) => engines.push(RawEngine {
                                identity,
                                utilization_percent,
                            }),
                            None => malformed = malformed.saturating_add(1),
                        }
                    }
                    (engines, malformed, invalid, None)
                }
                Err(error) => (Vec::new(), 0, 0, Some(error)),
            }
        }

        fn read_memory(&self) -> (Vec<RawMemory>, u32, u32, Option<String>, Vec<String>) {
            let mut malformed = 0_u32;
            let mut invalid = 0_u32;
            let mut warnings = Vec::new();
            let mut attempts = 0_u32;
            let mut failures = 0_u32;
            let mut by_instance: BTreeMap<String, MemoryValues> = BTreeMap::new();
            for (counter, slot, path) in [
                (self.dedicated, 0_u8, COUNTER_PATHS[1]),
                (self.shared, 1_u8, COUNTER_PATHS[2]),
                (self.committed, 2_u8, COUNTER_PATHS[3]),
            ] {
                if counter.is_null() {
                    continue;
                }
                attempts = attempts.saturating_add(1);
                match Self::read_counter(counter) {
                    Ok((records, skipped)) => {
                        invalid = invalid.saturating_add(skipped);
                        for (name, value) in records {
                            if parse_memory_instance(&name).is_none() {
                                malformed = malformed.saturating_add(1);
                                continue;
                            }
                            // Preserve the observed process/adapter row even when
                            // this counter value is unavailable.
                            let values = by_instance.entry(name).or_default();
                            let Some(bytes) = value.and_then(float_bytes) else {
                                if value.is_some() {
                                    warnings.push(format!("{path} returned an out-of-range value"));
                                }
                                continue;
                            };
                            match slot {
                                0 => merge_max(&mut values.dedicated_bytes, Some(bytes)),
                                1 => merge_max(&mut values.shared_bytes, Some(bytes)),
                                _ => merge_max(&mut values.committed_bytes, Some(bytes)),
                            }
                        }
                    }
                    Err(error) => {
                        failures = failures.saturating_add(1);
                        warnings.push(format!("{path} read failed: {error}"));
                    }
                }
            }
            let memory_error = (attempts > 0 && failures == attempts).then(|| {
                "All exposed GPU Process Memory counters failed to produce a sample".into()
            });
            let memory = by_instance
                .into_iter()
                .filter_map(|(name, values)| {
                    parse_memory_instance(&name).map(|identity| RawMemory { identity, values })
                })
                .collect();
            (memory, malformed, invalid, memory_error, warnings)
        }
    }

    fn float_bytes(value: f64) -> Option<u64> {
        if !value.is_finite() || value < 0.0 || value >= u64::MAX as f64 {
            None
        } else {
            Some(value.round() as u64)
        }
    }

    /// One bounded, on-demand source read. No thread is created and no query
    /// survives this function.
    pub(super) fn sample() -> RawSample {
        let query = match Query::new() {
            Ok(query) => query,
            Err(error) => {
                return RawSample {
                    provider_error: Some(error),
                    ..RawSample::default()
                };
            }
        };
        let engine_available = !query.engine.is_null();
        let memory_available =
            !query.dedicated.is_null() || !query.shared.is_null() || !query.committed.is_null();
        let provider_error = (!query.add_errors.is_empty()).then(|| {
            format!(
                "Windows WDDM GPU provider is incomplete: {}",
                query.add_errors.join("; ")
            )
        });
        if !engine_available && !memory_available {
            return RawSample {
                engine_available,
                memory_available,
                provider_error,
                ..RawSample::default()
            };
        }

        let started = Instant::now();
        if let Err(error) = query.collect() {
            return RawSample {
                engine_available,
                memory_available,
                provider_error,
                sample_error: Some(format!("First WDDM GPU sample failed: {error}")),
                ..RawSample::default()
            };
        }
        let mut sample_interval_ms = 0_u64;
        if engine_available {
            // GPU Engine utilization is a rate. The interval is bounded and
            // occurs on the caller's blocking worker, not a new task thread.
            std::thread::sleep(Duration::from_millis(SAMPLE_INTERVAL_MS));
            sample_interval_ms = started.elapsed().as_millis().min(u128::from(u64::MAX)) as u64;
            if let Err(error) = query.collect() {
                return RawSample {
                    engine_available,
                    memory_available,
                    provider_error,
                    sample_error: Some(format!("Second WDDM GPU sample failed: {error}")),
                    sample_interval_ms,
                    ..RawSample::default()
                };
            }
        }

        let (engines, malformed_engines, invalid_engines, engine_error) = query.read_engines();
        let (memory, malformed_memory, invalid_memory, memory_error, warnings) =
            query.read_memory();
        RawSample {
            engine_available,
            memory_available,
            provider_error,
            sample_error: None,
            engine_error,
            memory_error,
            warnings,
            engines,
            memory,
            malformed_instances: malformed_engines.saturating_add(malformed_memory),
            invalid_readings: invalid_engines.saturating_add(invalid_memory),
            sample_interval_ms,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, Ordering};

    fn engine(instance: &str, utilization: f64) -> RawEngine {
        RawEngine {
            identity: parse_engine_instance(instance).expect("valid engine fixture"),
            utilization_percent: Some(utilization),
        }
    }

    fn engine_without_rate(instance: &str) -> RawEngine {
        RawEngine {
            identity: parse_engine_instance(instance).expect("valid engine fixture"),
            utilization_percent: None,
        }
    }

    fn memory(instance: &str, dedicated: u64, shared: u64, committed: u64) -> RawMemory {
        RawMemory {
            identity: parse_memory_instance(instance).expect("valid memory fixture"),
            values: MemoryValues {
                dedicated_bytes: Some(dedicated),
                shared_bytes: Some(shared),
                committed_bytes: Some(committed),
            },
        }
    }

    fn raw(engines: Vec<RawEngine>, memory: Vec<RawMemory>) -> RawSample {
        RawSample {
            engine_available: true,
            memory_available: true,
            engines,
            memory,
            ..RawSample::default()
        }
    }

    const ENGINE_VIDEO: &str =
        "pid_50536_luid_0x00000000_0x00012ce3_phys_0_eng_2_engtype_videodecode";
    const ENGINE_3D: &str = "pid_50536_luid_0x00000000_0x00012ce3_phys_0_eng_0_engtype_3d";
    const ENGINE_COPY: &str = "pid_50536_luid_0x00000000_0x00012ce3_phys_0_eng_4_engtype_copy";
    const MEMORY_0: &str = "pid_50536_luid_0x00000000_0x00012ce3_phys_0";
    const MEMORY_1: &str = "pid_50536_luid_0x00000000_0x00013d13_phys_0";

    #[test]
    fn parses_real_engine_instance_exactly() {
        let parsed = parse_engine_instance(ENGINE_VIDEO).unwrap();
        assert_eq!(parsed.pid, 50536);
        assert_eq!(parsed.luid, "0x00000000_0x00012CE3");
        assert_eq!(parsed.physical_index, 0);
        let engine = parsed.engine.unwrap();
        assert_eq!(engine.index, 2);
        assert_eq!(engine.kind, "videodecode");
        assert_eq!(
            parse_engine_instance(ENGINE_3D)
                .unwrap()
                .engine
                .unwrap()
                .kind,
            "3d"
        );
        assert_eq!(
            parse_engine_instance(
                "pid_50536_luid_0x00000000_0x00012ce3_phys_0_eng_13_engtype_security_1"
            )
            .unwrap()
            .engine
            .unwrap()
            .kind,
            "security_1"
        );
    }

    #[test]
    fn parses_memory_instance_without_engine() {
        let parsed = parse_memory_instance(MEMORY_0).unwrap();
        assert_eq!(parsed.pid, 50536);
        assert_eq!(parsed.luid, "0x00000000_0x00012CE3");
        assert_eq!(parsed.physical_index, 0);
        assert!(parsed.engine.is_none());
        assert!(parse_memory_instance(ENGINE_3D).is_none());
    }

    #[test]
    fn refuses_malformed_total_and_unknown_instances() {
        for value in [
            "_Total",
            "luid_0x00000000_0x00012ce3_phys_0",
            "pid__luid_0x00000000_0x00012ce3_phys_0",
            "pid_10_luid_0x0_0x00000001_phys_0",
            "pid_10_luid_0xZZZZZZZZ_0x00000001_phys_0",
            "pid_10_luid_0x00000000_0x00000001_phys_999",
            "pid_10_luid_0x00000000_0x00000001_phys_0_eng_x_engtype_3d",
            "pid_10_luid_0x00000000_0x00000001_phys_0_eng_2_engtype_",
            "pid_10_luid_0x00000000_0x00000001_phys_0_eng_129_engtype_3d",
            "pid_10_luid_0x00000000_0x00000001_phys_0_extra_1",
            "pid_10_luid_0x00000000_0x00000001_phys_0_eng_2_engtype_bad type",
        ] {
            assert!(
                parse_instance(value).is_none(),
                "malformed instance was accepted: {value}"
            );
        }
    }

    #[test]
    fn exact_pid_filter_rejects_prefix_and_sibling_processes() {
        let sample = raw(
            vec![
                engine(
                    "pid_12_luid_0x00000000_0x00012ce3_phys_0_eng_0_engtype_3d",
                    1.0,
                ),
                engine(
                    "pid_123_luid_0x00000000_0x00012ce3_phys_0_eng_0_engtype_3d",
                    99.0,
                ),
                engine(
                    "pid_120_luid_0x00000000_0x00012ce3_phys_0_eng_0_engtype_3d",
                    88.0,
                ),
            ],
            vec![
                memory("pid_12_luid_0x00000000_0x00012ce3_phys_0", 100, 10, 120),
                memory("pid_123_luid_0x00000000_0x00012ce3_phys_0", 900, 90, 990),
            ],
        );
        let result = assemble(
            12,
            "100",
            sample,
            Duration::from_millis(10),
            &HashMap::new(),
        );
        assert_eq!(result.gpu_utilization_percent, Some(1.0));
        assert_eq!(result.dedicated_bytes, Some(100));
        assert_eq!(result.shared_bytes, Some(10));
        assert_eq!(result.committed_bytes, Some(120));
        assert_eq!(result.engines.len(), 1);
        assert_eq!(result.memory.len(), 1);
        assert_eq!(result.status, "ready");
    }

    #[test]
    fn system_pid_zero_and_other_processes_are_never_projected_into_selection() {
        let sample = raw(
            vec![
                engine(
                    "pid_0_luid_0x00000000_0x00012ce3_phys_0_eng_0_engtype_3d",
                    71.0,
                ),
                engine(
                    "pid_50536_luid_0x00000000_0x00012ce3_phys_0_eng_0_engtype_3d",
                    3.0,
                ),
            ],
            vec![
                memory(
                    "pid_0_luid_0x00000000_0x00012ce3_phys_0",
                    900_000,
                    1,
                    900_001,
                ),
                memory(MEMORY_0, 100, 10, 120),
            ],
        );
        let result = assemble(
            50536,
            "100",
            sample,
            Duration::from_millis(1010),
            &HashMap::new(),
        );
        assert_eq!(result.gpu_utilization_percent, Some(3.0));
        assert_eq!(result.dedicated_bytes, Some(100));
        assert_eq!(result.engines.len(), 1);
        assert_eq!(result.memory.len(), 1);
        assert!(
            result
                .engines
                .iter()
                .all(|engine| engine.adapter_luid == "0x00000000_0x00012CE3")
        );
    }

    #[test]
    fn process_gpu_uses_busiest_engine_not_sum_or_global_projection() {
        let sample = raw(
            vec![
                engine(ENGINE_VIDEO, 15.66),
                engine(ENGINE_3D, 9.49),
                engine(ENGINE_COPY, 0.0),
                engine(
                    "pid_50536_luid_0x00000000_0x00013d13_phys_0_eng_0_engtype_3d",
                    2.5,
                ),
                engine(
                    "pid_99999_luid_0x00000000_0x00012ce3_phys_0_eng_0_engtype_3d",
                    100.0,
                ),
            ],
            vec![
                memory(MEMORY_0, 100, 10, 120),
                memory(MEMORY_1, 200, 20, 220),
                memory(
                    "pid_99999_luid_0x00000000_0x00012ce3_phys_0",
                    999_999,
                    999_999,
                    999_999,
                ),
            ],
        );
        let result = assemble(
            50536,
            "116444736000000000",
            sample,
            Duration::from_millis(1010),
            &HashMap::new(),
        );
        assert_eq!(result.status, "ready");
        assert_eq!(result.gpu_utilization_percent, Some(15.66));
        assert_ne!(result.gpu_utilization_percent, Some(27.65));
        assert_eq!(
            result.busiest_engine.as_ref().unwrap().engine_type,
            "videodecode"
        );
        assert_eq!(
            result.busiest_engine.as_ref().unwrap().adapter_luid,
            "0x00000000_0x00012CE3"
        );
        assert_eq!(result.engines.len(), 4);
        assert_eq!(result.adapter_count, 2);
        assert_eq!(result.dedicated_bytes, Some(300));
        assert_eq!(result.shared_bytes, Some(30));
        assert_eq!(result.committed_bytes, Some(340));
        assert_eq!(result.memory.len(), 2);
        assert_eq!(result.sample_interval_ms, 0);
    }

    #[test]
    fn measured_zero_requires_an_actual_instance() {
        let observed = assemble(
            50536,
            "100",
            raw(vec![engine(ENGINE_COPY, 0.0)], Vec::new()),
            Duration::from_millis(1000),
            &HashMap::new(),
        );
        assert_eq!(observed.status, "ready");
        assert_eq!(observed.gpu_utilization_percent, Some(0.0));
        assert_eq!(observed.engines.len(), 1);

        let absent = assemble(
            4242,
            "100",
            raw(Vec::new(), Vec::new()),
            Duration::from_millis(1000),
            &HashMap::new(),
        );
        assert_eq!(absent.status, "no_gpu_activity");
        assert!(absent.gpu_utilization_percent.is_none());
        assert!(absent.dedicated_bytes.is_none());
        assert!(
            absent
                .message
                .as_deref()
                .unwrap()
                .contains("not a measured 0%")
        );
    }

    #[test]
    fn observed_engine_with_invalid_rate_is_unknown_not_zero() {
        let mut sample = raw(vec![engine_without_rate(ENGINE_3D)], Vec::new());
        sample.invalid_readings = 1;
        let result = assemble(
            50536,
            "100",
            sample,
            Duration::from_millis(1000),
            &HashMap::new(),
        );
        assert_eq!(result.status, "ready");
        assert!(result.gpu_utilization_percent.is_none());
        assert!(result.busiest_engine.is_none());
        assert_eq!(result.engines.len(), 1);
        assert_eq!(result.engines[0].utilization_percent, None);
        assert!(
            result
                .message
                .as_deref()
                .unwrap()
                .contains("no valid utilization rate")
        );
        assert!(result.message.as_deref().unwrap().contains("not zero"));
    }

    #[cfg(windows)]
    #[test]
    fn rapid_reads_are_single_flight() {
        static TEST_PERMIT: Mutex<()> = Mutex::new(());
        let _held = acquire_permit(&TEST_PERMIT).expect("test permit is free");
        let error =
            acquire_permit(&TEST_PERMIT).expect_err("a second on-demand GPU read must be refused");
        assert!(error.contains("already in progress"), "{error}");
    }

    #[test]
    fn unavailable_provider_preserves_unknown_not_zero() {
        let sample = RawSample {
            provider_error: Some("injected: GPU counters absent".into()),
            ..RawSample::default()
        };
        let result = assemble(1, "100", sample, Duration::from_millis(2), &HashMap::new());
        assert_eq!(result.status, "provider_unavailable");
        assert!(result.gpu_utilization_percent.is_none());
        assert!(result.busiest_engine.is_none());
        assert!(result.dedicated_bytes.is_none());
        assert!(result.shared_bytes.is_none());
        assert!(result.committed_bytes.is_none());
        assert!(!result.engine_counter_available);
        assert!(!result.memory_counter_available);
        assert!(!result.global_adapter_metrics_used);
        assert!(result.message.as_deref().unwrap().contains("injected"));
    }

    #[test]
    fn partial_provider_unavailability_is_not_reported_as_no_activity() {
        let sample = RawSample {
            engine_available: true,
            memory_available: false,
            ..RawSample::default()
        };
        let result = assemble(
            7,
            "100",
            sample,
            Duration::from_millis(1000),
            &HashMap::new(),
        );
        assert_eq!(result.status, "sample_unavailable");
        assert!(result.gpu_utilization_percent.is_none());
        assert!(result.dedicated_bytes.is_none());
    }

    #[test]
    fn memory_only_attribution_is_ready_but_utilization_unknown() {
        let sample = RawSample {
            engine_available: false,
            memory_available: true,
            memory: vec![memory(MEMORY_0, 100, 10, 120)],
            ..RawSample::default()
        };
        let result = assemble(
            50536,
            "100",
            sample,
            Duration::from_millis(20),
            &HashMap::new(),
        );
        assert_eq!(result.status, "ready");
        assert!(result.gpu_utilization_percent.is_none());
        assert_eq!(result.dedicated_bytes, Some(100));
        assert!(
            result
                .message
                .as_deref()
                .unwrap()
                .contains("utilization is unknown")
        );
    }

    #[test]
    fn engine_failure_with_memory_rows_keeps_authoritative_memory_and_marks_utilization_unknown() {
        let sample = RawSample {
            engine_available: true,
            memory_available: true,
            engine_error: Some("injected engine read failure".into()),
            memory: vec![memory(MEMORY_0, 100, 10, 120)],
            ..RawSample::default()
        };
        let result = assemble(
            50536,
            "100",
            sample,
            Duration::from_millis(20),
            &HashMap::new(),
        );
        assert_eq!(result.status, "ready");
        assert!(result.gpu_utilization_percent.is_none());
        assert_eq!(result.dedicated_bytes, Some(100));
        assert!(
            result
                .message
                .as_deref()
                .unwrap()
                .contains("injected engine read failure")
        );
    }

    #[test]
    fn malformed_instance_names_are_counted_and_never_attributed() {
        let mut sample = raw(Vec::new(), Vec::new());
        sample.malformed_instances = 3;
        sample.engines.push(engine(ENGINE_3D, 4.0));
        let result = assemble(
            50536,
            "100",
            sample,
            Duration::from_millis(1000),
            &HashMap::new(),
        );
        assert_eq!(result.engines.len(), 1);
        assert!(result.message.as_deref().unwrap().contains("3 malformed"));
    }

    #[test]
    fn creation_identity_tokens_are_strictly_validated() {
        assert_eq!(
            validate_creation_token("116444736000000000").unwrap(),
            116_444_736_000_000_000
        );
        for invalid in ["", "0", "-1", "12x", " 123", "123456789012345678901"] {
            assert!(
                validate_creation_token(invalid).is_err(),
                "invalid token accepted: {invalid:?}"
            );
        }
    }

    #[cfg(windows)]
    #[test]
    fn identity_mismatch_is_refused_before_any_provider_read() {
        let pid = std::process::id();
        let ticks = native::current_creation_ticks(pid).expect("self identity is readable");
        let sampled = AtomicBool::new(false);
        let wrong = (ticks + 1).to_string();
        let error = read_inner(pid, &wrong, &HashMap::new(), || {
            sampled.store(true, Ordering::SeqCst);
            RawSample::default()
        })
        .expect_err("mismatched creation identity must fail closed");
        assert!(error.contains("creation identity mismatch"), "{error}");
        assert!(
            !sampled.load(Ordering::SeqCst),
            "provider sampling must not run after identity refusal"
        );
    }

    #[cfg(windows)]
    #[test]
    fn injected_provider_absence_returns_unknown_status_through_public_path() {
        let pid = std::process::id();
        let ticks = native::current_creation_ticks(pid).expect("self identity is readable");
        let result = read_inner(pid, &ticks.to_string(), &HashMap::new(), || RawSample {
            provider_error: Some("injected no-provider".into()),
            ..RawSample::default()
        })
        .expect("provider absence is a status, not a hard error");
        assert_eq!(result.status, "provider_unavailable");
        assert!(result.gpu_utilization_percent.is_none());
        assert!(result.dedicated_bytes.is_none());
        assert_eq!(result.pid, pid);
        assert_eq!(result.creation_ticks, ticks.to_string());
    }

    #[cfg(windows)]
    #[test]
    fn live_provider_probe_reports_real_instances_and_bounded_cost() {
        let started = Instant::now();
        let raw = native::sample();
        let elapsed = started.elapsed();
        eprintln!(
            "LIVE GPU PROBE: engine_available={} memory_available={} engines={} memory={} malformed={} interval_ms={} elapsed_ms={} provider_error={:?} engine_error={:?} memory_error={:?}",
            raw.engine_available,
            raw.memory_available,
            raw.engines.len(),
            raw.memory.len(),
            raw.malformed_instances,
            raw.sample_interval_ms,
            elapsed.as_millis(),
            raw.provider_error,
            raw.engine_error,
            raw.memory_error
        );
        if raw.engine_available {
            assert!(
                raw.engines.iter().all(|engine| {
                    engine
                        .utilization_percent
                        .is_none_or(|value| (0.0..=100.0).contains(&value))
                        && !engine.identity.luid.is_empty()
                }),
                "engine readings must stay in percentage bounds with an exact LUID"
            );
            assert!(
                elapsed >= Duration::from_millis(900),
                "GPU Engine rate sampling must respect the bounded baseline interval"
            );
            assert!(
                elapsed < Duration::from_secs(5),
                "GPU Engine sampling exceeded its bounded budget: {elapsed:?}"
            );
        }
        if raw.memory_available {
            assert!(
                raw.memory
                    .iter()
                    .all(|row| { row.identity.engine.is_none() && !row.identity.luid.is_empty() }),
                "memory instances must be per-process adapter identities, not engine nodes"
            );
        }
    }

    #[cfg(windows)]
    #[test]
    fn live_read_of_self_never_fabricates_gpu_metrics() {
        let pid = std::process::id();
        let ticks = native::current_creation_ticks(pid).expect("self identity is readable");
        let started = Instant::now();
        let result = read(pid, &ticks.to_string()).expect("read-only self attribution");
        let elapsed = started.elapsed();
        eprintln!(
            "LIVE SELF ATTRIBUTION: status={} util={:?} dedicated={:?} shared={:?} duration_ms={} total_ms={} message={:?}",
            result.status,
            result.gpu_utilization_percent,
            result.dedicated_bytes,
            result.shared_bytes,
            result.sample_duration_ms,
            elapsed.as_millis(),
            result.message
        );
        assert_eq!(result.pid, pid);
        assert_eq!(result.creation_ticks, ticks.to_string());
        assert!(result.identity_verified);
        assert!(!result.global_adapter_metrics_used);
        match result.status {
            "ready" => assert!(
                !result.engines.is_empty()
                    || !result.memory.is_empty()
                    || result.dedicated_bytes.is_some()
            ),
            "no_gpu_activity" => {
                assert!(result.gpu_utilization_percent.is_none());
                assert!(result.dedicated_bytes.is_none());
            }
            "provider_unavailable" | "sample_unavailable" => {
                assert!(result.gpu_utilization_percent.is_none());
                assert!(result.dedicated_bytes.is_none());
            }
            other => panic!("unexpected GPU attribution status: {other}"),
        }
        let max_allowed =
            if result.status == "provider_unavailable" || result.status == "sample_unavailable" {
                Duration::from_secs(3)
            } else {
                Duration::from_secs(5)
            };
        assert!(
            elapsed < max_allowed,
            "on-demand attribution exceeded its bounded budget: {elapsed:?}"
        );
    }
}
