//! Measured Windows system-memory taxonomy.
//!
//! One persistent PDH query collects the Windows page-list, cache, commit and
//! kernel-pool counters on a low-cadence optional worker. Physical usable,
//! available, installed and derived in-use/hardware-reserved values are read
//! from the same measurement window. Every counter is independently optional:
//! a failed read is `None` (Unavailable), never an invented zero.
//!
//! `PdhAddEnglishCounterW` is intentional: English counter paths work on
//! localized Windows, whereas `PdhAddCounterW` would require localized names.
//! PDH `\Memory\Cache Bytes` and `PERFORMANCE_INFORMATION.SystemCache` are
//! distinct accounting scopes; neither is Windows Task Manager's Cached value.
use serde::Serialize;
use std::sync::{Arc, RwLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

pub const ACTIVE_INTERVAL: Duration = Duration::from_secs(5);
pub const MINIMIZED_INTERVAL: Duration = Duration::from_secs(30);
const RESTORE_LAG: Duration = Duration::from_millis(250);
pub const SOURCE: &str =
    "Windows PDH Memory counters + GlobalMemoryStatusEx + GetPhysicallyInstalledSystemMemory";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryCounterFailure {
    pub name: &'static str,
    pub stage: &'static str,
    pub status: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemMemorySnapshot {
    pub sequence: u64,
    pub captured_at: u64,
    pub captured_mono_ms: u64,
    pub duration_ms: u64,
    pub status: &'static str,
    pub source: &'static str,
    pub message: Option<String>,
    pub pdh_available: bool,
    pub total_usable_bytes: Option<u64>,
    pub available_bytes: Option<u64>,
    pub in_use_bytes: Option<u64>,
    pub installed_bytes: Option<u64>,
    pub hardware_reserved_bytes: Option<u64>,
    pub standby_normal_bytes: Option<u64>,
    pub standby_reserve_bytes: Option<u64>,
    pub standby_core_bytes: Option<u64>,
    pub standby_total_bytes: Option<u64>,
    pub modified_bytes: Option<u64>,
    pub free_zero_bytes: Option<u64>,
    pub cache_bytes: Option<u64>,
    pub committed_bytes: Option<u64>,
    pub commit_limit_bytes: Option<u64>,
    pub paged_pool_bytes: Option<u64>,
    pub nonpaged_pool_bytes: Option<u64>,
    pub counter_failures: Vec<MemoryCounterFailure>,
}

pub struct SystemMemoryMonitor {
    current: Arc<RwLock<Arc<SystemMemorySnapshot>>>,
}

impl SystemMemoryMonitor {
    pub fn start() -> Self {
        let current = Arc::new(RwLock::new(Arc::new(unavailable_snapshot(
            0,
            "Memory taxonomy sampler starting",
        ))));
        #[cfg(windows)]
        {
            let published = Arc::clone(&current);
            let spawned = std::thread::Builder::new()
                .name("task-system-memory-taxonomy".into())
                .spawn(move || { crate::startup_lane::wait_optional(); native::sample_loop(published) });
            if spawned.is_err() {
                publish(
                    &current,
                    unavailable_snapshot(1, "Memory taxonomy worker could not start"),
                );
            }
        }
        #[cfg(not(windows))]
        publish(
            &current,
            unavailable_snapshot(1, "Windows PDH memory taxonomy requires Windows"),
        );
        Self { current }
    }

    pub fn since(&self, sequence: u64) -> Result<Option<Arc<SystemMemorySnapshot>>, String> {
        let current = self
            .current
            .read()
            .map_err(|_| "Memory taxonomy state temporarily unavailable".to_string())?;
        if current.sequence == 0 || current.sequence <= sequence {
            return Ok(None);
        }
        Ok(Some(Arc::clone(&*current)))
    }
}

fn publish(current: &RwLock<Arc<SystemMemorySnapshot>>, snapshot: SystemMemorySnapshot) {
    if let Ok(mut slot) = current.write() {
        *slot = Arc::new(snapshot);
    }
}

fn unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
        .min(u128::from(u64::MAX)) as u64
}

fn unavailable_snapshot(sequence: u64, message: impl Into<String>) -> SystemMemorySnapshot {
    SystemMemorySnapshot {
        sequence,
        captured_at: unix_ms(),
        captured_mono_ms: crate::recorder_clock::milliseconds(),
        duration_ms: 0,
        status: "unavailable",
        source: SOURCE,
        message: Some(message.into()),
        pdh_available: false,
        total_usable_bytes: None,
        available_bytes: None,
        in_use_bytes: None,
        installed_bytes: None,
        hardware_reserved_bytes: None,
        standby_normal_bytes: None,
        standby_reserve_bytes: None,
        standby_core_bytes: None,
        standby_total_bytes: None,
        modified_bytes: None,
        free_zero_bytes: None,
        cache_bytes: None,
        committed_bytes: None,
        commit_limit_bytes: None,
        paged_pool_bytes: None,
        nonpaged_pool_bytes: None,
        counter_failures: Vec::new(),
    }
}

fn exact_byte_value(value: f64) -> Option<u64> {
    (value.is_finite()
        && (0.0..=9_007_199_254_740_991.0).contains(&value)
        && value.fract() == 0.0)
        .then_some(value as u64)
}

fn complete_sum(values: [Option<u64>; 3]) -> Option<u64> {
    values
        .into_iter()
        .try_fold(0_u64, |total, value| total.checked_add(value?))
}

fn derive_in_use(total: Option<u64>, available: Option<u64>) -> Option<u64> {
    total?.checked_sub(available?)
}

fn derive_hardware_reserved(installed: Option<u64>, usable: Option<u64>) -> Option<u64> {
    installed?.checked_sub(usable?)
}

#[derive(Default, Clone, Copy)]
struct RequiredTaxonomy {
    total_usable: Option<u64>,
    available: Option<u64>,
    in_use: Option<u64>,
    standby_total: Option<u64>,
    modified: Option<u64>,
    free_zero: Option<u64>,
    cache: Option<u64>,
    committed: Option<u64>,
    paged_pool: Option<u64>,
    nonpaged_pool: Option<u64>,
}

impl RequiredTaxonomy {
    fn missing(self) -> Vec<&'static str> {
        let mut missing = Vec::new();
        macro_rules! check {
            ($field:ident, $name:literal) => {
                if self.$field.is_none() {
                    missing.push($name);
                }
            };
        }
        check!(total_usable, "totalUsableBytes");
        check!(available, "availableBytes");
        check!(in_use, "inUseBytes");
        check!(standby_total, "standbyTotalBytes");
        check!(modified, "modifiedBytes");
        check!(free_zero, "freeZeroBytes");
        check!(cache, "cacheBytes");
        check!(committed, "committedBytes");
        check!(paged_pool, "pagedPoolBytes");
        check!(nonpaged_pool, "nonpagedPoolBytes");
        missing
    }

    fn any_required(self) -> bool {
        [
            self.total_usable,
            self.available,
            self.in_use,
            self.standby_total,
            self.modified,
            self.free_zero,
            self.cache,
            self.committed,
            self.paged_pool,
            self.nonpaged_pool,
        ]
        .into_iter()
        .any(|value| value.is_some())
    }

    fn status(self, any_optional: bool) -> &'static str {
        if self.missing().is_empty() {
            "ready"
        } else if self.any_required() || any_optional {
            "partial"
        } else {
            "unavailable"
        }
    }
}

fn taxonomy_message(
    status: &str,
    missing: &[&'static str],
    failures: &[MemoryCounterFailure],
    pdh_error: Option<&str>,
) -> Option<String> {
    if status == "ready" && failures.is_empty() && pdh_error.is_none() {
        return None;
    }
    let mut parts = Vec::new();
    if let Some(error) = pdh_error {
        parts.push(error.to_string());
    }
    if !missing.is_empty() {
        parts.push(format!("Missing required counters: {}", missing.join(", ")));
    }
    if !failures.is_empty() {
        parts.push(format!("{} counter read(s) unavailable", failures.len()));
    }
    (!parts.is_empty()).then(|| parts.join("; "))
}

#[cfg(windows)]
mod native {
    use super::*;
    use crate::performance_metadata::memory_status;
    use std::collections::BTreeMap;
    use std::ptr::{null, null_mut};
    use std::time::Instant;
    use windows_sys::Win32::System::Performance::{
        PDH_FMT_COUNTERVALUE, PDH_FMT_DOUBLE, PDH_HCOUNTER, PDH_HQUERY, PdhAddEnglishCounterW,
        PdhCloseQuery, PdhCollectQueryData, PdhGetFormattedCounterValue, PdhOpenQueryW,
    };

    const PDH_CSTATUS_NEW_DATA: u32 = 1;
    const COUNTER_PATHS: [(&str, &str); 10] = [
        (
            "standbyNormal",
            r"\Memory\Standby Cache Normal Priority Bytes",
        ),
        ("standbyReserve", r"\Memory\Standby Cache Reserve Bytes"),
        ("standbyCore", r"\Memory\Standby Cache Core Bytes"),
        ("modified", r"\Memory\Modified Page List Bytes"),
        ("freeZero", r"\Memory\Free & Zero Page List Bytes"),
        ("cache", r"\Memory\Cache Bytes"),
        ("committed", r"\Memory\Committed Bytes"),
        ("commitLimit", r"\Memory\Commit Limit"),
        ("pagedPool", r"\Memory\Pool Paged Bytes"),
        ("nonpagedPool", r"\Memory\Pool Nonpaged Bytes"),
    ];

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetPhysicallyInstalledSystemMemory(total_kilobytes: *mut u64) -> i32;
    }

    struct Counter {
        key: &'static str,
        handle: PDH_HCOUNTER,
    }

    struct PdhMemory {
        query: PDH_HQUERY,
        counters: Vec<Counter>,
        add_failures: Vec<MemoryCounterFailure>,
    }

    impl PdhMemory {
        fn open() -> Result<Self, (String, Vec<MemoryCounterFailure>)> {
            let mut query = null_mut();
            let status = unsafe { PdhOpenQueryW(null(), 0, &mut query) };
            if status != 0 {
                return Err((
                    format!("PDH OpenQueryW failed: 0x{status:08X}"),
                    vec![MemoryCounterFailure {
                        name: "query",
                        stage: "open",
                        status,
                    }],
                ));
            }
            let mut result = Self {
                query,
                counters: Vec::new(),
                add_failures: Vec::new(),
            };
            for (key, path) in COUNTER_PATHS {
                let encoded: Vec<u16> = path
                    .encode_utf16()
                    .chain(std::iter::once(0))
                    .collect();
                let mut handle = null_mut();
                let status =
                    unsafe { PdhAddEnglishCounterW(query, encoded.as_ptr(), 0, &mut handle) };
                if status == 0 {
                    result.counters.push(Counter { key, handle });
                } else {
                    result.add_failures.push(MemoryCounterFailure {
                        name: key,
                        stage: "add",
                        status,
                    });
                }
            }
            if result.counters.is_empty() {
                let failures = result.add_failures.clone();
                unsafe { PdhCloseQuery(query) };
                return Err((
                    "No Windows PDH memory counters could be added".into(),
                    failures,
                ));
            }
            Ok(result)
        }

        fn collect(
            &self,
        ) -> (
            BTreeMap<&'static str, Option<u64>>,
            Vec<MemoryCounterFailure>,
            Option<String>,
        ) {
            let mut values = BTreeMap::new();
            let mut failures = Vec::new();
            let status = unsafe { PdhCollectQueryData(self.query) };
            if status != 0 {
                return (
                    values,
                    vec![MemoryCounterFailure {
                        name: "query",
                        stage: "collect",
                        status,
                    }],
                    Some(format!("PDH CollectQueryData failed: 0x{status:08X}")),
                );
            }
            for counter in &self.counters {
                let mut value = PDH_FMT_COUNTERVALUE::default();
                let status = unsafe {
                    PdhGetFormattedCounterValue(
                        counter.handle,
                        PDH_FMT_DOUBLE,
                        null_mut(),
                        &mut value,
                    )
                };
                let cstatus = value.CStatus;
                if status != 0 || cstatus > PDH_CSTATUS_NEW_DATA {
                    failures.push(MemoryCounterFailure {
                        name: counter.key,
                        stage: "format",
                        status: if status != 0 { status } else { cstatus },
                    });
                    values.insert(counter.key, None);
                    continue;
                }
                let reading = exact_byte_value(unsafe { value.Anonymous.doubleValue });
                if reading.is_none() {
                    failures.push(MemoryCounterFailure {
                        name: counter.key,
                        stage: "value",
                        status: cstatus,
                    });
                }
                values.insert(counter.key, reading);
            }
            (values, failures, None)
        }
    }

    impl Drop for PdhMemory {
        fn drop(&mut self) {
            unsafe { PdhCloseQuery(self.query) };
        }
    }

    fn installed_memory_bytes() -> Option<u64> {
        let mut kib = 0_u64;
        if unsafe { GetPhysicallyInstalledSystemMemory(&mut kib) } == 0 || kib == 0 {
            return None;
        }
        kib.checked_mul(1024)
    }

    pub(super) fn sample_loop(current: Arc<RwLock<Arc<SystemMemorySnapshot>>>) {
        let mut query = None;
        let mut sequence = 0_u64;
        loop {
            let started = Instant::now();
            sequence = sequence.wrapping_add(1);
            let snapshot = measure(sequence, &mut query);
            publish(&current, snapshot);
            crate::runtime_activity::wait_for_next_optional(
                started,
                ACTIVE_INTERVAL,
                MINIMIZED_INTERVAL,
                RESTORE_LAG,
            );
        }
    }

    fn measure(sequence: u64, query: &mut Option<PdhMemory>) -> SystemMemorySnapshot {
        let started = Instant::now();
        let started_mono = crate::recorder_clock::milliseconds();
        let mut failures = Vec::new();
        let mut pdh_error = None;
        let mut values = BTreeMap::new();
        let mut pdh_available = false;

        if query.is_none() {
            match PdhMemory::open() {
                Ok(opened) => *query = Some(opened),
                Err((message, open_failures)) => {
                    pdh_error = Some(message);
                    failures.extend(open_failures);
                }
            }
        }
        if let Some(pdh) = query.as_ref() {
            let (collected, collect_failures, collect_error) = pdh.collect();
            values = collected;
            pdh_available = collect_error.is_none();
            pdh_error = collect_error;
            failures.extend(pdh.add_failures.iter().cloned());
            failures.extend(collect_failures);
        }

        let physical = memory_status();
        let total_usable = physical.map(|value| value.total);
        let available = physical.map(|value| value.available);
        let in_use = derive_in_use(total_usable, available);
        let installed = installed_memory_bytes();
        let hardware_reserved = derive_hardware_reserved(installed, total_usable);

        let get = |key: &str| values.get(key).copied().flatten();
        let standby_normal = get("standbyNormal");
        let standby_reserve = get("standbyReserve");
        let standby_core = get("standbyCore");
        let standby_total = complete_sum([standby_normal, standby_reserve, standby_core]);
        let modified = get("modified");
        let free_zero = get("freeZero");
        let cache = get("cache");
        let committed = get("committed");
        let commit_limit = get("commitLimit");
        let paged_pool = get("pagedPool");
        let nonpaged_pool = get("nonpagedPool");

        let required = RequiredTaxonomy {
            total_usable,
            available,
            in_use,
            standby_total,
            modified,
            free_zero,
            cache,
            committed,
            paged_pool,
            nonpaged_pool,
        };
        let any_optional = installed.is_some()
            || commit_limit.is_some()
            || standby_normal.is_some()
            || standby_reserve.is_some()
            || standby_core.is_some();
        let status = required.status(any_optional);
        let missing = required.missing();
        let message = taxonomy_message(status, &missing, &failures, pdh_error.as_deref());

        let elapsed_ms = started
            .elapsed()
            .as_millis()
            .min(u128::from(u64::MAX)) as u64;
        let midpoint_ms = elapsed_ms / 2;
        SystemMemorySnapshot {
            sequence,
            captured_at: unix_ms().saturating_sub(midpoint_ms),
            captured_mono_ms: started_mono.saturating_add(midpoint_ms),
            duration_ms: elapsed_ms,
            status,
            source: SOURCE,
            message,
            pdh_available,
            total_usable_bytes: total_usable,
            available_bytes: available,
            in_use_bytes: in_use,
            installed_bytes: installed,
            hardware_reserved_bytes: hardware_reserved,
            standby_normal_bytes: standby_normal,
            standby_reserve_bytes: standby_reserve,
            standby_core_bytes: standby_core,
            standby_total_bytes: standby_total,
            modified_bytes: modified,
            free_zero_bytes: free_zero,
            cache_bytes: cache,
            committed_bytes: committed,
            commit_limit_bytes: commit_limit,
            paged_pool_bytes: paged_pool,
            nonpaged_pool_bytes: nonpaged_pool,
            counter_failures: failures,
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use std::collections::BTreeSet;

        #[test]
        fn counter_paths_are_unique_english_memory_counters() {
            let mut keys = BTreeSet::new();
            let mut paths = BTreeSet::new();
            for (key, path) in COUNTER_PATHS {
                assert!(keys.insert(key), "duplicate counter key {key}");
                assert!(paths.insert(path), "duplicate counter path {path}");
                assert!(path.starts_with(r"\Memory\"), "{path}");
            }
            assert!(paths.contains(r"\Memory\Cache Bytes"));
            assert!(paths.contains(r"\Memory\Free & Zero Page List Bytes"));
            assert!(paths.contains(r"\Memory\Standby Cache Normal Priority Bytes"));
            assert!(paths.contains(r"\Memory\Standby Cache Reserve Bytes"));
            assert!(paths.contains(r"\Memory\Standby Cache Core Bytes"));
            assert!(paths.contains(r"\Memory\Modified Page List Bytes"));
        }

        #[test]
        fn live_pdh_memory_taxonomy_counters_are_measured() {
            let pdh = PdhMemory::open().expect("PDH Memory query opens");
            let (values, failures, error) = pdh.collect();
            assert!(error.is_none(), "PDH collect failed: {error:?}");
            for key in [
                "standbyNormal",
                "standbyReserve",
                "standbyCore",
                "modified",
                "freeZero",
                "cache",
                "committed",
                "commitLimit",
                "pagedPool",
                "nonpagedPool",
            ] {
                assert!(
                    values.get(key).copied().flatten().is_some(),
                    "{key} is unavailable; failures={failures:?}"
                );
            }
            let standby = complete_sum([
                values.get("standbyNormal").copied().flatten(),
                values.get("standbyReserve").copied().flatten(),
                values.get("standbyCore").copied().flatten(),
            ]);
            assert!(standby.is_some(), "standby total requires all three priorities");
            assert!(installed_memory_bytes().is_some());
            assert!(crate::performance_metadata::memory_status().is_some());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn complete_required() -> RequiredTaxonomy {
        RequiredTaxonomy {
            total_usable: Some(100),
            available: Some(40),
            in_use: Some(60),
            standby_total: Some(20),
            modified: Some(5),
            free_zero: Some(15),
            cache: Some(10),
            committed: Some(50),
            paged_pool: Some(3),
            nonpaged_pool: Some(2),
        }
    }

    #[test]
    fn invalid_counter_bytes_are_unavailable_not_zero() {
        assert_eq!(exact_byte_value(f64::NAN), None);
        assert_eq!(exact_byte_value(f64::INFINITY), None);
        assert_eq!(exact_byte_value(-1.0), None);
        assert_eq!(exact_byte_value(1.5), None);
        assert_eq!(exact_byte_value(9_007_199_254_740_992.0), None);
        assert_eq!(exact_byte_value(0.0), Some(0));
        assert_eq!(exact_byte_value(4096.0), Some(4096));
    }

    #[test]
    fn standby_total_requires_every_priority_counter() {
        assert_eq!(complete_sum([Some(1), Some(2), Some(3)]), Some(6));
        assert_eq!(complete_sum([Some(1), None, Some(3)]), None);
        assert_eq!(complete_sum([None, None, None]), None);
        assert_eq!(complete_sum([Some(u64::MAX), Some(1), Some(0)]), None);
    }

    #[test]
    fn derived_values_never_fabricate_from_missing_or_inconsistent_sources() {
        assert_eq!(derive_in_use(Some(100), Some(30)), Some(70));
        assert_eq!(derive_in_use(Some(100), Some(101)), None);
        assert_eq!(derive_in_use(None, Some(1)), None);
        assert_eq!(derive_hardware_reserved(Some(100), Some(80)), Some(20));
        assert_eq!(derive_hardware_reserved(Some(80), Some(100)), None);
        assert_eq!(derive_hardware_reserved(None, Some(80)), None);
    }

    #[test]
    fn status_distinguishes_ready_partial_and_unavailable() {
        let complete = complete_required();
        assert_eq!(complete.status(false), "ready");
        assert!(complete.missing().is_empty());

        let partial = RequiredTaxonomy {
            nonpaged_pool: None,
            ..complete
        };
        assert_eq!(partial.status(false), "partial");
        assert_eq!(partial.missing(), vec!["nonpagedPoolBytes"]);

        let optional_only = RequiredTaxonomy::default();
        assert_eq!(optional_only.status(false), "unavailable");
        assert_eq!(optional_only.status(true), "partial");
    }

    #[test]
    fn snapshot_serializes_the_frontend_camel_case_contract() {
        let value = serde_json::to_value(unavailable_snapshot(1, "test"))
            .expect("memory snapshot serializes");
        for key in [
            "sequence",
            "capturedAt",
            "capturedMonoMs",
            "durationMs",
            "status",
            "source",
            "message",
            "pdhAvailable",
            "totalUsableBytes",
            "availableBytes",
            "inUseBytes",
            "installedBytes",
            "hardwareReservedBytes",
            "standbyNormalBytes",
            "standbyReserveBytes",
            "standbyCoreBytes",
            "standbyTotalBytes",
            "modifiedBytes",
            "freeZeroBytes",
            "cacheBytes",
            "committedBytes",
            "commitLimitBytes",
            "pagedPoolBytes",
            "nonpagedPoolBytes",
            "counterFailures",
        ] {
            assert!(value.get(key).is_some(), "missing serialized field {key}");
        }
        assert_eq!(value["status"], "unavailable");
        assert_eq!(value["totalUsableBytes"], serde_json::Value::Null);
        assert_eq!(value["modifiedBytes"], serde_json::Value::Null);
    }

    #[test]
    fn failure_message_keeps_missing_counters_explicit() {
        assert_eq!(taxonomy_message("ready", &[], &[], None), None);
        let message = taxonomy_message(
            "partial",
            &["cacheBytes"],
            &[MemoryCounterFailure {
                name: "cache",
                stage: "format",
                status: 2,
            }],
            Some("PDH CollectQueryData failed: 0x00000001"),
        )
        .expect("partial message");
        assert!(message.contains("cacheBytes"));
        assert!(message.contains("1 counter read(s) unavailable"));
        assert!(message.contains("PDH CollectQueryData failed"));
    }
}
