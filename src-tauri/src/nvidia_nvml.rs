//! Optional direct NVIDIA GPU telemetry. Completely isolated from the
//! process sampler, device disk/network sampler, and render/IPC hot paths.
//!
//! NVML is dynamically loaded only from the trusted Windows driver locations.
//! It is never bundled, initialized on the application/UI thread or used to
//! change driver settings. Unsupported counters remain None, not zero.
use serde::Serialize;
use crate::dashboard_history::DashboardRing;
use std::{
    sync::{Arc, RwLock},
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

const MAX_GPUS: u32 = 16;
const SAMPLE_INTERVAL: Duration = Duration::from_millis(1500);
const RETRY_INTERVAL: Duration = Duration::from_secs(15);
const HISTORY_CAPACITY: usize = 144;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NvidiaGpu {
    pub index: u32,
    pub name: String,
    pub uuid: Option<String>,
    pub utilization_percent: Option<u32>,
    pub memory_controller_percent: Option<u32>,
    /// Device video engines, not Windows WDDM 3D/Copy engine counters.
    pub encoder_percent: Option<u32>,
    pub decoder_percent: Option<u32>,
    pub memory_used_bytes: Option<u64>,
    pub memory_total_bytes: Option<u64>,
    pub driver_version: Option<String>,
    pub graphics_clock_mhz: Option<u32>,
    pub memory_clock_mhz: Option<u32>,
    pub performance_state: Option<u32>,
    pub temperature_celsius: Option<u32>,
    pub fan_percent: Option<u32>,
    pub power_watts: Option<f32>,
}
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NvidiaSnapshot {
    pub sequence: u64,
    pub captured_at: u64,
    pub captured_mono_ms: u64,
    pub duration_ms: u64,
    pub source: &'static str,
    pub status: &'static str,
    pub message: Option<String>,
    pub devices: Vec<NvidiaGpu>,
}
fn millis_now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
        .min(u128::from(u64::MAX)) as u64
}
impl NvidiaSnapshot {
    fn empty() -> Self {
        Self {
            sequence: 0,
            captured_at: 0,
            captured_mono_ms: 0,
            duration_ms: 0,
            source: "NVIDIA NVML",
            status: "initializing",
            message: None,
            devices: Vec::new(),
        }
    }
}
#[derive(Clone)]
pub struct NvidiaMonitor {
    current: Arc<RwLock<DashboardRing<NvidiaSnapshot>>>,
}
impl NvidiaMonitor {
    #[cfg(test)]
    pub(crate) fn from_test_snapshots(snapshots: Vec<NvidiaSnapshot>) -> Self {
        let mut ring = DashboardRing::new(Arc::new(NvidiaSnapshot::empty()), HISTORY_CAPACITY);
        for snapshot in snapshots {
            ring.publish(Arc::new(snapshot));
        }
        Self { current: Arc::new(RwLock::new(ring)) }
    }
    pub fn start() -> Self {
        let current = Arc::new(RwLock::new(DashboardRing::new(
            Arc::new(NvidiaSnapshot::empty()), HISTORY_CAPACITY)));
        let publish = Arc::clone(&current);
        if let Err(error) = thread::Builder::new()
            .name("task-gpu-nvml".into())
            .spawn(move || { crate::startup_lane::wait_optional(); run(publish) })
            && let Ok(mut lock) = current.write()
        {
            lock.publish(Arc::new(NvidiaSnapshot {
                sequence: 1,
                captured_at: millis_now(),
                captured_mono_ms: crate::recorder_clock::milliseconds(),
                duration_ms: 0,
                source: "NVIDIA NVML",
                status: "unavailable",
                message: Some(format!("GPU worker unavailable: {error}")),
                devices: Vec::new(),
            }));
        }
        Self { current }
    }
    pub fn since(&self, sequence: u64) -> Result<Option<Arc<NvidiaSnapshot>>, String> {
        let lock = self
            .current
            .read()
            .map_err(|_| "GPU state unavailable".to_string())?;
        Ok(lock.latest_since(sequence, |snapshot| snapshot.sequence))
    }
    pub fn dashboard_since(&self, sequence: u64) -> Result<Vec<Arc<crate::dashboard_history::SourceFrame>>, String> {
        self.current.read().map(|ring| ring.dashboard_since(sequence)).map_err(|_| "NVML history unavailable".into())
    }
    pub fn all_since(&self, sequence: u64) -> Result<Vec<Arc<NvidiaSnapshot>>, String> {
        let lock = self.current.read().map_err(|_| "GPU state unavailable".to_string())?;
        Ok(lock.all_since(sequence, |snapshot| snapshot.sequence))
    }
}
#[cfg(windows)]
mod native {
    use super::{MAX_GPUS, NvidiaGpu};
    use libloading::{Library, Symbol};
    use std::{
        ffi::{c_char, c_void},
        path::PathBuf,
    };

    type Handle = *mut c_void;
    type ResultCode = i32;
    #[repr(C)]
    #[derive(Default)]
    struct Utilization {
        gpu: u32,
        memory: u32,
    }
    #[repr(C)]
    #[derive(Default)]
    struct Memory {
        total: u64,
        free: u64,
        used: u64,
    }
    type InitFn = unsafe extern "C" fn() -> ResultCode;
    type ShutdownFn = unsafe extern "C" fn() -> ResultCode;
    type CountFn = unsafe extern "C" fn(*mut u32) -> ResultCode;
    type HandleFn = unsafe extern "C" fn(u32, *mut Handle) -> ResultCode;
    type TextFn = unsafe extern "C" fn(Handle, *mut c_char, u32) -> ResultCode;
    type UtilFn = unsafe extern "C" fn(Handle, *mut Utilization) -> ResultCode;
    type MemoryFn = unsafe extern "C" fn(Handle, *mut Memory) -> ResultCode;
    type ScalarFn = unsafe extern "C" fn(Handle, *mut u32) -> ResultCode;
    type TempFn = unsafe extern "C" fn(Handle, u32, *mut u32) -> ResultCode;
    type EngineFn = unsafe extern "C" fn(Handle, *mut u32, *mut u32) -> ResultCode;
    type ClockFn = unsafe extern "C" fn(Handle, u32, *mut u32) -> ResultCode;
    type SystemTextFn = unsafe extern "C" fn(*mut c_char, u32) -> ResultCode;
    fn bounded_text(buffer: &[c_char]) -> String {
        let length = buffer.iter().position(|&b| b == 0).unwrap_or(buffer.len());
        let bytes: Vec<u8> = buffer[..length].iter().map(|&byte| byte as u8).collect();
        String::from_utf8_lossy(&bytes).into_owned()
    }

    pub struct Nvml {
        // Library is dropped after nvmlShutdown, never before the function pointers.
        _library: Library,
        shutdown: ShutdownFn,
        count: CountFn,
        handle: HandleFn,
        name: TextFn,
        uuid: Option<TextFn>,
        utilization: Option<UtilFn>,
        encoder: Option<EngineFn>,
        decoder: Option<EngineFn>,
        memory: Option<MemoryFn>,
        driver_version: Option<SystemTextFn>,
        clock: Option<ClockFn>,
        performance_state: Option<ScalarFn>,
        temperature: Option<TempFn>,
        fan: Option<ScalarFn>,
        power: Option<ScalarFn>,
    }
    impl Drop for Nvml {
        fn drop(&mut self) {
            unsafe {
                (self.shutdown)();
            }
        }
    }
    fn trusted_library_paths() -> Vec<PathBuf> {
        let mut paths = Vec::with_capacity(2);
        // Absolute system path, not a bare DLL search that an application
        // working directory or user-owned PATH could hijack.
        if let Some(root) = std::env::var_os("SystemRoot") {
            paths.push(PathBuf::from(root).join("System32").join("nvml.dll"));
        } else {
            paths.push(PathBuf::from(r"C:\Windows\System32\nvml.dll"));
        }
        if let Some(program_files) =
            std::env::var_os("ProgramW6432").or_else(|| std::env::var_os("ProgramFiles"))
        {
            paths.push(
                PathBuf::from(program_files)
                    .join("NVIDIA Corporation")
                    .join("NVSMI")
                    .join("nvml.dll"),
            );
        }
        paths
    }
    unsafe fn require<T: Copy>(library: &Library, name: &[u8]) -> Result<T, String> {
        let symbol: Symbol<'_, T> = unsafe { library.get(name) }.map_err(|error| {
            format!(
                "Missing NVML export {}: {error}",
                String::from_utf8_lossy(name)
            )
        })?;
        Ok(*symbol)
    }
    unsafe fn optional<T: Copy>(library: &Library, name: &[u8]) -> Option<T> {
        unsafe { library.get::<T>(name).ok().map(|sym| *sym) }
    }
    impl Nvml {
        pub fn open() -> Result<Self, String> {
            let mut last_error = "The NVIDIA NVML driver DLL is not installed".to_string();
            for path in trusted_library_paths() {
                if !path.is_file() {
                    continue;
                }
                // SAFETY: path is an absolute driver library location. Symbol
                // ABI signatures match NVML C headers for supported Windows x64.
                let library = match unsafe { Library::new(&path) } {
                    Ok(lib) => lib,
                    Err(error) => {
                        last_error = format!("Cannot load NVML: {error}");
                        continue;
                    }
                };
                let functions = (|| unsafe {
                    Ok::<_, String>((
                        require::<InitFn>(&library, b"nvmlInit_v2\0")?,
                        require::<ShutdownFn>(&library, b"nvmlShutdown\0")?,
                        require::<CountFn>(&library, b"nvmlDeviceGetCount_v2\0")?,
                        require::<HandleFn>(&library, b"nvmlDeviceGetHandleByIndex_v2\0")?,
                        require::<TextFn>(&library, b"nvmlDeviceGetName\0")?,
                    ))
                })();
                let (init, shutdown, count, handle, name) = match functions {
                    Ok(funcs) => funcs,
                    Err(error) => {
                        last_error = error;
                        continue;
                    }
                };
                let status = unsafe { init() };
                if status != 0 {
                    last_error = format!("NVML initialization failed (driver code {status})");
                    continue;
                }
                return Ok(Self {
                    uuid: unsafe { optional(&library, b"nvmlDeviceGetUUID\0") },
                    utilization: unsafe { optional(&library, b"nvmlDeviceGetUtilizationRates\0") },
                    encoder: unsafe { optional(&library, b"nvmlDeviceGetEncoderUtilization\0") },
                    decoder: unsafe { optional(&library, b"nvmlDeviceGetDecoderUtilization\0") },
                    memory: unsafe { optional(&library, b"nvmlDeviceGetMemoryInfo\0") },
                    driver_version: unsafe { optional(&library, b"nvmlSystemGetDriverVersion\0") },
                    clock: unsafe { optional(&library, b"nvmlDeviceGetClockInfo\0") },
                    performance_state: unsafe {
                        optional(&library, b"nvmlDeviceGetPerformanceState\0")
                    },
                    temperature: unsafe { optional(&library, b"nvmlDeviceGetTemperature\0") },
                    fan: unsafe { optional(&library, b"nvmlDeviceGetFanSpeed\0") },
                    power: unsafe { optional(&library, b"nvmlDeviceGetPowerUsage\0") },
                    _library: library,
                    shutdown,
                    count,
                    handle,
                    name,
                });
            }
            Err(last_error)
        }
        pub fn sample(&self) -> Result<Vec<NvidiaGpu>, String> {
            let mut count = 0;
            let status = unsafe { (self.count)(&mut count) };
            if status != 0 {
                return Err(format!("NVML device census failed (code {status})"));
            }
            let mut out = Vec::with_capacity(count.min(MAX_GPUS) as usize);
            let driver_version = self.driver_version.and_then(|f| {
                let mut bytes = [0_i8; 96];
                (unsafe { f(bytes.as_mut_ptr(), bytes.len() as u32) } == 0)
                    .then(|| bounded_text(&bytes))
                    .filter(|version| !version.is_empty())
            });
            for index in 0..count.min(MAX_GPUS) {
                let mut device = std::ptr::null_mut();
                if unsafe { (self.handle)(index, &mut device) } != 0 || device.is_null() {
                    continue; // Missing permissions for this device: do not invent data.
                }
                let mut name_bytes = [0_i8; 96];
                let name = if unsafe {
                    (self.name)(device, name_bytes.as_mut_ptr(), name_bytes.len() as u32)
                } == 0
                {
                    bounded_text(&name_bytes)
                } else {
                    format!("NVIDIA GPU {index}")
                };
                let uuid = self.uuid.and_then(|f| {
                    let mut bytes = [0_i8; 96];
                    (unsafe { f(device, bytes.as_mut_ptr(), bytes.len() as u32) } == 0)
                        .then(|| bounded_text(&bytes))
                });
                let util = self.utilization.and_then(|f| {
                    let mut metric = Utilization::default();
                    (unsafe { f(device, &mut metric) } == 0).then_some(metric)
                });
                let memory = self.memory.and_then(|f| {
                    let mut metric = Memory::default();
                    // NVML v1 memory ABI: total, free, used, all u64 bytes.
                    // Reject impossible driver responses instead of showing
                    // negative free VRAM or utilization above 100 percent.
                    (unsafe { f(device, &mut metric) } == 0
                        && metric.total > 0
                        && metric.used <= metric.total
                        && metric.free <= metric.total)
                        .then_some(metric)
                });
                let scalar = |f: Option<ScalarFn>| {
                    f.and_then(|function| {
                        let mut value = 0_u32;
                        (unsafe { function(device, &mut value) } == 0).then_some(value)
                    })
                };
                let engine = |f: Option<EngineFn>| {
                    f.and_then(|function| {
                        let mut utilization = 0_u32;
                        let mut sample_period_us = 0_u32;
                        (unsafe { function(device, &mut utilization, &mut sample_period_us) } == 0
                            && utilization <= 100)
                            .then_some(utilization)
                    })
                };
                let clock = |clock_type: u32| {
                    self.clock.and_then(|f| {
                        let mut mhz = 0_u32;
                        (unsafe { f(device, clock_type, &mut mhz) } == 0 && mhz > 0).then_some(mhz)
                    })
                };
                let temperature_celsius = self.temperature.and_then(|f| {
                    let mut temp = 0_u32;
                    (unsafe { f(device, 0, &mut temp) } == 0).then_some(temp)
                });
                out.push(NvidiaGpu {
                    index,
                    name: name.chars().take(128).collect(),
                    uuid: uuid.map(|value| value.chars().take(128).collect()),
                    utilization_percent: util.as_ref().map(|u| u.gpu.min(100)),
                    memory_controller_percent: util.as_ref().map(|u| u.memory.min(100)),
                    encoder_percent: engine(self.encoder),
                    decoder_percent: engine(self.decoder),
                    memory_used_bytes: memory.as_ref().map(|m| m.used),
                    memory_total_bytes: memory.as_ref().map(|m| m.total),
                    driver_version: driver_version.clone(),
                    graphics_clock_mhz: clock(0),
                    memory_clock_mhz: clock(2),
                    performance_state: scalar(self.performance_state),
                    temperature_celsius,
                    fan_percent: scalar(self.fan).map(|x| x.min(100)),
                    power_watts: scalar(self.power).map(|millis| millis as f32 / 1000.0),
                });
            }
            Ok(out)
        }
    }
}
fn run(published: Arc<RwLock<DashboardRing<NvidiaSnapshot>>>) {
    let mut sequence = 0_u64;
    #[cfg(windows)]
    let mut provider: Option<native::Nvml> = None;
    loop {
        let started = Instant::now();
        #[cfg(windows)]
        let result = {
            if provider.is_none() {
                provider = native::Nvml::open().ok();
            }
            match provider.as_ref() {
                Some(api) => api.sample(),
                None => Err(
                    "NVIDIA NVML unavailable; NVIDIA driver not found or unsupported".to_string(),
                ),
            }
        };
        #[cfg(not(windows))]
        let result: Result<Vec<NvidiaGpu>, String> = Err("Native NVML requires Windows".into());
        let (status, devices, message) = match result {
            Ok(devices) if !devices.is_empty() => ("ready", devices, None),
            Ok(_) => (
                "unavailable",
                Vec::new(),
                Some("No accessible NVIDIA GPU".into()),
            ),
            Err(error) => {
                #[cfg(windows)]
                {
                    provider = None;
                }
                ("unavailable", Vec::new(), Some(error))
            }
        };
        sequence = sequence.wrapping_add(1);
        let snapshot = Arc::new(NvidiaSnapshot {
            sequence,
            captured_at: millis_now(),
            captured_mono_ms: crate::recorder_clock::milliseconds(),
            duration_ms: started.elapsed().as_millis().min(u128::from(u64::MAX)) as u64,
            source: "NVIDIA NVML",
            status,
            message,
            devices,
        });
        if let Ok(mut lock) = published.write() {
            lock.publish(snapshot);
        }
        let delay = if status == "ready" {
            SAMPLE_INTERVAL
        } else {
            RETRY_INTERVAL
        };
        crate::runtime_activity::wait_for_next_optional(
            started,
            delay,
            delay.max(Duration::from_secs(10)),
            Duration::from_millis(270),
        );
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn initialization_has_no_fabricated_gpu_measurements() {
        let snapshot = NvidiaSnapshot::empty();
        assert_eq!(snapshot.status, "initializing");
        assert!(snapshot.devices.is_empty());
        assert_eq!(snapshot.sequence, 0);
    }
    #[test]
    fn nvidia_gpu_optional_metrics_serialize_with_null_when_not_supported() {
        let gpu = NvidiaGpu {
            index: 0,
            name: "Test".into(),
            uuid: None,
            utilization_percent: None,
            memory_controller_percent: None,
            encoder_percent: None,
            decoder_percent: None,
            memory_used_bytes: None,
            memory_total_bytes: None,
            driver_version: None,
            graphics_clock_mhz: None,
            memory_clock_mhz: None,
            performance_state: None,
            temperature_celsius: None,
            fan_percent: None,
            power_watts: None,
        };
        let value = serde_json::to_value(gpu).expect("serializes");
        assert!(value.get("memoryUsedBytes").is_some_and(|x| x.is_null()));
        assert!(value.get("fanPercent").is_some_and(|x| x.is_null()));
    }
    #[cfg(windows)]
    #[test]
    fn real_nvidia_driver_samples_and_reports_observed_latency() {
        let Ok(api) = native::Nvml::open() else {
            eprintln!("NVML driver unavailable; hardware-dependent validation skipped");
            return;
        };
        let mut samples = Vec::with_capacity(60);
        let mut observed = Vec::new();
        for _ in 0..60 {
            let start = Instant::now();
            let devices = api.sample().expect("NVML returned a device query error");
            samples.push(start.elapsed().as_secs_f64() * 1000.0);
            if observed.is_empty() {
                observed = devices;
            }
        }
        samples.sort_by(f64::total_cmp);
        eprintln!(
            "NVML direct GPU sample: median={:.3} ms p95={:.3} ms GPUs={} details={:?}",
            samples[30],
            samples[56],
            observed.len(),
            observed
        );
        assert!(
            !observed.is_empty(),
            "NVIDIA driver loaded, but no GPU enumerated"
        );
        assert!(observed.iter().all(|gpu| !gpu.name.is_empty()));
        assert!(
            observed
                .iter()
                .all(|gpu| gpu.memory_total_bytes.is_none_or(|total| total > 0))
        );
        assert!(
            observed.iter().all(
                |gpu| match (gpu.memory_used_bytes, gpu.memory_total_bytes) {
                    (Some(used), Some(total)) => used <= total && total >= 1024 * 1024,
                    _ => true,
                }
            ),
            "NVML memory ABI must never report VRAM used > installed VRAM"
        );
    }
}
