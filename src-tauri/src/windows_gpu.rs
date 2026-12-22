//! Windows WDDM/Perflib GPU instrumentation, independent of NVIDIA NVML.
//! GPU Engine instances are per-process and per-physical-engine; never treat
//! an NVML overall GPU reading as a Windows 3D or Copy engine reading.
use serde::Serialize;
use std::collections::{BTreeMap, HashMap};
use std::{
    sync::{Arc, RwLock},
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
const INTERVAL: Duration = Duration::from_millis(1500);
const RETRY: Duration = Duration::from_secs(15);
const MAX_ADAPTERS: usize = 32;
const MAX_COUNTER_BYTES: usize = 4 * 1024 * 1024;
const MAX_COUNTER_INSTANCES: usize = 16_384;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WddmEngine {
    pub kind: String,
    pub index: u32,
    pub utilization_percent: f64,
}
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WddmAdapter {
    /// LUID is a Windows-session identity, not a stable hardware identifier.
    pub id: String,
    pub luid: String,
    pub physical_index: u32,
    pub name: Option<String>,
    pub engines: Vec<WddmEngine>,
    pub dedicated_used_bytes: Option<u64>,
    pub shared_used_bytes: Option<u64>,
    pub committed_bytes: Option<u64>,
    /// DXGI adapter capacity (not DXGI's process-specific memory budget).
    pub dedicated_capacity_bytes: Option<u64>,
    pub shared_capacity_bytes: Option<u64>,
}
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WddmSnapshot {
    pub sequence: u64,
    pub captured_at: u64,
    pub captured_mono_ms: u64,
    pub duration_ms: u64,
    pub status: &'static str,
    pub source: &'static str,
    pub message: Option<String>,
    pub adapters: Vec<WddmAdapter>,
}
fn timestamp_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
        .min(u128::from(u64::MAX)) as u64
}
impl WddmSnapshot {
    fn empty() -> Self {
        Self {
            sequence: 0,
            captured_at: 0,
            captured_mono_ms: 0,
            duration_ms: 0,
            status: "initializing",
            source: "Windows WDDM / PDH",
            message: None,
            adapters: Vec::new(),
        }
    }
}
#[derive(Clone)]
pub struct WddmMonitor {
    current: Arc<RwLock<crate::dashboard_history::DashboardRing<WddmSnapshot>>>,
}
impl WddmMonitor {
    pub fn start() -> Self {
        let current = Arc::new(RwLock::new(crate::dashboard_history::DashboardRing::new(Arc::new(WddmSnapshot::empty()), 1)));
        let publisher = Arc::clone(&current);
        if let Err(error) = thread::Builder::new()
            .name("task-gpu-wddm".into())
            .spawn(move || { crate::startup_lane::wait_optional(); run(publisher) })
            && let Ok(mut lock) = current.write()
        {
            lock.publish(Arc::new(WddmSnapshot {
                sequence: 1,
                captured_at: timestamp_ms(),
                captured_mono_ms: crate::recorder_clock::milliseconds(),
                duration_ms: 0,
                status: "unavailable",
                source: "Windows WDDM / PDH",
                message: Some(format!("Windows GPU monitor unavailable: {error}")),
                adapters: Vec::new(),
            }));
        }
        Self { current }
    }
    pub fn dashboard_since(&self, sequence: u64) -> Result<Vec<Arc<crate::dashboard_history::SourceFrame>>, String> {
        self.current.read().map(|ring| ring.dashboard_since(sequence)).map_err(|_| "WDDM history unavailable".into())
    }
    pub fn since(&self, sequence: u64) -> Result<Option<Arc<WddmSnapshot>>, String> {
        self.current
            .read()
            .map_err(|_| "GPU counter state unavailable".to_string())
            .map(|value| value.latest_since(sequence, |snapshot| snapshot.sequence))
    }
}
// Strict parser: no PID-to-adapter guesses and no reinterpretation of
// "_Total" or malformed engine instances as physical GPUs.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Instance {
    luid: String,
    phys: u32,
    engine: Option<u32>,
    kind: Option<String>,
}
fn parse_instance(raw: &str) -> Option<Instance> {
    let prefix = raw.find("luid_")?;
    let components: Vec<&str> = raw[prefix + 5..].split('_').collect();
    if components.len() < 4 || components[2] != "phys" {
        return None;
    }
    let high = components[0].strip_prefix("0x")?;
    let low = components[1].strip_prefix("0x")?;
    if high.len() != 8 || low.len() != 8 {
        return None;
    }
    let high = u32::from_str_radix(high, 16).ok()?;
    let low = u32::from_str_radix(low, 16).ok()?;
    let phys = components[3].parse::<u32>().ok()?;
    if phys > 32 {
        return None;
    }
    let (engine, kind) = if components.len() > 4 {
        if components.len() < 8 || components[4] != "eng" || components[6] != "engtype" {
            return None;
        }
        let engine = components[5].parse::<u32>().ok()?;
        if engine > 128 {
            return None;
        }
        let kind = components[7..].join("_");
        if kind.is_empty() || kind.len() > 64 {
            return None;
        }
        (Some(engine), Some(kind))
    } else {
        (None, None)
    };
    Some(Instance {
        luid: format!("0x{high:08X}_0x{low:08X}"),
        phys,
        engine,
        kind,
    })
}

#[cfg(windows)]
mod platform {
    use super::*;
    use std::collections::BTreeSet;
    use std::ptr;
    use windows_sys::Win32::System::Performance::*;
    type Counter = PDH_HCOUNTER;
    pub struct Query {
        query: PDH_HQUERY,
        engine: Counter,
        dedicated: Counter,
        shared: Counter,
        committed: Counter,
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
    impl Query {
        fn add(query: PDH_HQUERY, name: &str) -> Option<Counter> {
            let wide: Vec<u16> = name.encode_utf16().chain(Some(0)).collect();
            let mut counter = ptr::null_mut();
            (unsafe { PdhAddEnglishCounterW(query, wide.as_ptr(), 0, &mut counter) } == 0
                && !counter.is_null())
            .then_some(counter)
        }
        pub fn new() -> Result<Self, String> {
            let mut query = ptr::null_mut();
            let code = unsafe { PdhOpenQueryW(ptr::null(), 0, &mut query) };
            if code != 0 || query.is_null() {
                return Err(format!("Cannot open GPU PDH query (0x{code:08X})"));
            }
            let mut out = Self {
                query,
                engine: ptr::null_mut(),
                dedicated: ptr::null_mut(),
                shared: ptr::null_mut(),
                committed: ptr::null_mut(),
            };
            out.engine = Self::add(query, r"\GPU Engine(*)\Utilization Percentage")
                .unwrap_or(ptr::null_mut());
            out.dedicated = Self::add(query, r"\GPU Adapter Memory(*)\Dedicated Usage")
                .unwrap_or(ptr::null_mut());
            out.shared =
                Self::add(query, r"\GPU Adapter Memory(*)\Shared Usage").unwrap_or(ptr::null_mut());
            out.committed = Self::add(query, r"\GPU Adapter Memory(*)\Total Committed")
                .unwrap_or(ptr::null_mut());
            if out.engine.is_null() && out.dedicated.is_null() && out.shared.is_null() {
                return Err("WDDM GPU performance counters are not exposed by Windows".into());
            }
            Ok(out)
        }
        pub fn collect(&mut self) -> Result<(), String> {
            let code = unsafe { PdhCollectQueryData(self.query) };
            if code == 0 {
                Ok(())
            } else {
                Err(format!("GPU PDH sample failed (0x{code:08X})"))
            }
        }
        fn read_counter(counter: Counter) -> Result<Vec<(String, f64)>, String> {
            if counter.is_null() {
                return Ok(Vec::new());
            }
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
                return Err(format!("Cannot enumerate GPU counter (0x{code:08X})"));
            }
            if size == 0 {
                return Ok(Vec::new());
            }
            if size as usize > MAX_COUNTER_BYTES || count as usize > MAX_COUNTER_INSTANCES {
                return Err("GPU performance counter output exceeded hard limit".into());
            }
            // Aligned backing allocation: PDH_FMT_COUNTERVALUE_ITEM_W contains pointers.
            let mut buffer = vec![0_usize; (size as usize).div_ceil(std::mem::size_of::<usize>())];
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
            if code != 0 || count as usize > MAX_COUNTER_INSTANCES {
                return Err(format!("GPU counters changed during read (0x{code:08X})"));
            }
            let first = buffer.as_ptr() as usize;
            let last = first + buffer.len() * std::mem::size_of::<usize>();
            let values = unsafe {
                std::slice::from_raw_parts(
                    buffer.as_ptr().cast::<PDH_FMT_COUNTERVALUE_ITEM_W>(),
                    count as usize,
                )
            };
            let mut out = Vec::with_capacity(values.len().min(MAX_COUNTER_INSTANCES));
            for item in values {
                let addr = item.szName as usize;
                if addr < first
                    || addr >= last
                    || !addr.is_multiple_of(2)
                    || item.FmtValue.CStatus > 1
                {
                    continue;
                }
                let max = ((last - addr) / 2).min(260);
                let chars = unsafe { std::slice::from_raw_parts(item.szName, max) };
                let Some(length) = chars.iter().position(|&unit| unit == 0) else {
                    continue;
                };
                let reading = unsafe { item.FmtValue.Anonymous.doubleValue };
                if !reading.is_finite() || reading < 0.0 {
                    continue;
                }
                out.push((String::from_utf16_lossy(&chars[..length]), reading));
            }
            Ok(out)
        }
        pub fn read(
            &self,
            names: &HashMap<String, String>,
            capacities: &HashMap<String, crate::gpu_dxgi::AdapterCapacity>,
        ) -> Result<(Vec<WddmAdapter>, Option<String>), String> {
            // A missing/temporarily broken counter must not erase healthy shared
            // memory telemetry. Optional channels fail independently.
            let mut unavailable = Vec::new();
            let mut read = |counter: Counter, label: &'static str| {
                if counter.is_null() {
                    unavailable.push(label);
                    return Vec::new();
                }
                match Self::read_counter(counter) {
                    Ok(records) => records,
                    Err(_) => {
                        unavailable.push(label);
                        Vec::new()
                    }
                }
            };
            let engine = read(self.engine, "GPU engines");
            let dedicated = read(self.dedicated, "Dedicated usage");
            let shared = read(self.shared, "Shared usage");
            let committed = read(self.committed, "Committed usage");
            if unavailable.len() == 4 {
                return Err("All Windows WDDM GPU counters are unavailable".into());
            }
            let mut ids = BTreeSet::<(String, u32)>::new();
            let mut memory = BTreeMap::<(String, u32), [Option<u64>; 3]>::new();
            for (slot, records) in [(0, dedicated), (1, shared), (2, committed)] {
                for (instance, value) in records {
                    let Some(identity) = parse_instance(&instance) else {
                        continue;
                    };
                    let key = (identity.luid, identity.phys);
                    ids.insert(key.clone());
                    if value < u64::MAX as f64 {
                        memory.entry(key).or_default()[slot] = Some(value.round() as u64);
                    }
                }
            }
            let mut engine_readings = BTreeMap::<(String, u32, String, u32), f64>::new();
            for (instance, value) in engine {
                let Some(identity) = parse_instance(&instance) else {
                    continue;
                };
                let (Some(kind), Some(index)) = (identity.kind, identity.engine) else {
                    continue;
                };
                let key = (identity.luid.clone(), identity.phys);
                ids.insert(key.clone());
                // PDH GPU Engine instances represent per-PID utilization; aggregate
                // only within the same engine node. Do not sum different GPU nodes.
                let entry = engine_readings
                    .entry((key.0, key.1, kind, index))
                    .or_default();
                *entry += value;
            }
            let mut adapters = Vec::with_capacity(ids.len().min(MAX_ADAPTERS));
            for (luid, phys) in ids.into_iter().take(MAX_ADAPTERS) {
                let id = format!("luid_{luid}_phys_{phys}");
                let metrics = memory.remove(&(luid.clone(), phys)).unwrap_or([None; 3]);
                let engines = engine_readings
                    .iter()
                    .filter(|((adapter, p, _, _), _)| adapter == &luid && *p == phys)
                    .map(|((_, _, kind, index), value)| WddmEngine {
                        kind: kind.clone(),
                        index: *index,
                        utilization_percent: value.clamp(0.0, 100.0),
                    })
                    .collect();
                adapters.push(WddmAdapter {
                    id,
                    luid: luid.clone(),
                    physical_index: phys,
                    name: capacities
                        .get(&luid)
                        .map(|c| c.name.clone())
                        .or_else(|| names.get(&luid).cloned()),
                    engines,
                    dedicated_used_bytes: metrics[0],
                    shared_used_bytes: metrics[1],
                    committed_bytes: metrics[2],
                    dedicated_capacity_bytes: capacities.get(&luid).and_then(|c| c.dedicated_bytes),
                    shared_capacity_bytes: capacities.get(&luid).and_then(|c| c.shared_bytes),
                });
            }
            let warning = (!unavailable.is_empty()).then(|| {
                format!(
                    "Windows GPU counters unavailable: {}",
                    unavailable.join(", ")
                )
            });
            Ok((adapters, warning))
        }
    }

    /// DirectX adapter registry carries the WDDM LUID and adapter description.
    /// Read-only, bounded enumeration; unlike names/ordering, the LUID is an exact join.
    pub fn adapter_names() -> HashMap<String, String> {
        use windows_sys::Win32::System::Registry::*;
        fn wide(name: &str) -> Vec<u16> {
            name.encode_utf16().chain(Some(0)).collect()
        }
        let mut out = HashMap::new();
        let mut root = ptr::null_mut();
        if unsafe {
            RegOpenKeyExW(
                HKEY_LOCAL_MACHINE,
                wide(r"SOFTWARE\Microsoft\DirectX").as_ptr(),
                0,
                KEY_READ,
                &mut root,
            )
        } != 0
        {
            return out;
        }
        for index in 0..256_u32 {
            let mut chars = [0_u16; 260];
            let mut len = 259_u32;
            let code = unsafe {
                RegEnumKeyExW(
                    root,
                    index,
                    chars.as_mut_ptr(),
                    &mut len,
                    ptr::null_mut(),
                    ptr::null_mut(),
                    ptr::null_mut(),
                    ptr::null_mut(),
                )
            };
            if code != 0 {
                break;
            }
            let mut sub = ptr::null_mut();
            if unsafe {
                RegOpenKeyExW(
                    root,
                    wide(&String::from_utf16_lossy(&chars[..len as usize])).as_ptr(),
                    0,
                    KEY_READ,
                    &mut sub,
                )
            } != 0
            {
                continue;
            }
            let mut luid = 0_u64;
            let mut typ = 0_u32;
            let mut n = 8_u32;
            let got_luid = unsafe {
                RegQueryValueExW(
                    sub,
                    wide("AdapterLuid").as_ptr(),
                    ptr::null(),
                    &mut typ,
                    (&mut luid as *mut u64).cast(),
                    &mut n,
                )
            } == 0
                && typ == REG_QWORD
                && n == 8;
            let mut desc = [0_u16; 256];
            let mut bytes = (desc.len() * 2) as u32;
            let got_name = unsafe {
                RegQueryValueExW(
                    sub,
                    wide("Description").as_ptr(),
                    ptr::null(),
                    &mut typ,
                    desc.as_mut_ptr().cast(),
                    &mut bytes,
                )
            } == 0
                && typ == REG_SZ;
            unsafe {
                RegCloseKey(sub);
            }
            if !got_luid || !got_name || luid == 0 {
                continue;
            }
            let name = String::from_utf16_lossy(&desc[..(bytes as usize / 2).min(desc.len())])
                .trim_end_matches('\0')
                .trim()
                .to_string();
            if name.is_empty() {
                continue;
            }
            let key = format!("0x{:08X}_0x{:08X}", (luid >> 32) as u32, luid as u32);
            out.insert(key, name);
        }
        unsafe {
            RegCloseKey(root);
        }
        out
    }
}

fn run(publisher: Arc<RwLock<crate::dashboard_history::DashboardRing<WddmSnapshot>>>) {
    let mut sequence = 0_u64;
    #[cfg(windows)]
    let mut query: Option<platform::Query> = None;
    #[cfg(windows)]
    let mut names = HashMap::new();
    #[cfg(windows)]
    let mut capacities = HashMap::new();
    #[cfg(windows)]
    let mut last_name_refresh = Instant::now() - Duration::from_secs(120);
    loop {
        let started = Instant::now();
        #[cfg(windows)]
        let result: Result<(Vec<WddmAdapter>, Option<String>), String> = {
            if query.is_none() {
                query = platform::Query::new().ok();
            }
            if last_name_refresh.elapsed() > Duration::from_secs(30) {
                names = platform::adapter_names();
                capacities = crate::gpu_dxgi::enumerate();
                last_name_refresh = Instant::now();
            }
            match query.as_mut() {
                Some(collector) => collector
                    .collect()
                    .and_then(|()| collector.read(&names, &capacities)),
                None => Err(
                    "Cannot initialize Windows GPU Engine / Adapter Memory performance counters"
                        .into(),
                ),
            }
        };
        #[cfg(not(windows))]
        let result: Result<(Vec<WddmAdapter>, Option<String>), String> =
            Err("WDDM requires Windows".into());
        let (status, adapters, message) = match result {
            Ok((adapters, warning)) if !adapters.is_empty() => ("ready", adapters, warning),
            Ok(_) => (
                "unavailable",
                Vec::new(),
                Some("No WDDM GPU counters available yet".into()),
            ),
            Err(error) => {
                #[cfg(windows)]
                {
                    query = None;
                }
                ("unavailable", Vec::new(), Some(error))
            }
        };
        sequence = sequence.wrapping_add(1);
        let snapshot = Arc::new(WddmSnapshot {
            sequence,
            captured_at: timestamp_ms(),
            captured_mono_ms: crate::recorder_clock::milliseconds(),
            duration_ms: started.elapsed().as_millis() as u64,
            status,
            source: "Windows WDDM / PDH",
            message,
            adapters,
        });
        if let Ok(mut lock) = publisher.write() {
            lock.publish(snapshot);
        }
        let delay = if status == "ready" { INTERVAL } else { RETRY };
        crate::runtime_activity::wait_for_next_optional(
            started,
            delay,
            delay.max(Duration::from_secs(10)),
            Duration::from_millis(220),
        );
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn refuses_malformed_wddm_instances() {
        assert!(parse_instance("_Total").is_none());
        assert!(
            parse_instance("pid_10_luid_0xFFFFFFFF_0x00333223_phys_x_eng_0_engtype_3D").is_none()
        );
        assert!(parse_instance("pid_10_luid_0xZZZZZZZZ_0x00000000_phys_0").is_none());
        assert!(
            parse_instance("pid_10_luid_0x00000000_0x00000001_phys_0_eng_2_engtype_").is_none()
        );
    }
    #[test]
    fn parser_keeps_adapter_engine_identity_exact() {
        let parsed =
            parse_instance("pid_346_luid_0x00000000_0x00013388_phys_0_eng_2_engtype_VideoDecode")
                .unwrap();
        assert_eq!(parsed.luid, "0x00000000_0x00013388");
        assert_eq!(parsed.phys, 0);
        assert_eq!(parsed.engine, Some(2));
        assert_eq!(parsed.kind.as_deref(), Some("VideoDecode"));
        let memory = parse_instance("luid_0x00000000_0x00013388_phys_0").unwrap();
        assert!(memory.engine.is_none());
    }
    #[cfg(windows)]
    #[test]
    fn probes_real_wddm_counters_without_guessing_adapter_identity() {
        let Ok(mut collector) = platform::Query::new() else {
            eprintln!("WDDM GPU performance counters not available on this Windows installation");
            return;
        };
        if collector.collect().is_err() {
            return;
        }
        thread::sleep(Duration::from_millis(1100));
        if collector.collect().is_err() {
            return;
        }
        let started = Instant::now();
        let names = platform::adapter_names();
        let capacities = crate::gpu_dxgi::enumerate();
        match collector.read(&names, &capacities) {
            Ok((adapters, warning)) => {
                eprintln!(
                    "WDDM live: adapters={} read={:.3}ms warning={warning:?} data={adapters:?}",
                    adapters.len(),
                    started.elapsed().as_secs_f64() * 1000.0
                );
                for adapter in adapters {
                    assert!(!adapter.luid.is_empty());
                    // Capacity is joined by the same LUID as the PDH usage
                    // counters. Never assign an unrelated DXGI adapter budget.
                    let matched = capacities.get(&adapter.luid);
                    assert_eq!(
                        adapter.shared_capacity_bytes,
                        matched.and_then(|cap| cap.shared_bytes)
                    );
                    assert_eq!(
                        adapter.dedicated_capacity_bytes,
                        matched.and_then(|cap| cap.dedicated_bytes)
                    );
                    assert!(
                        adapter
                            .engines
                            .iter()
                            .all(|engine| engine.utilization_percent.is_finite()
                                && (0.0..=100.0).contains(&engine.utilization_percent))
                    );
                }
            }
            Err(error) => eprintln!("WDDM optional provider unavailable: {error}"),
        }
    }
}
