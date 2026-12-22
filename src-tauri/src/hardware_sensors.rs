//! Optional, out-of-band OHM / LibreHardwareMonitor WMI supervisor.
//! Consumes published measurements and requests an approved managed provider
//! launch when no publisher is running. The scheduler owns elevation.
//! Never loads its ring-0 driver, never probes hardware from Task's hot sampler,
//! never mutates fans, and never asks Windows for a new sensor measurement
//! inside a renderer command.
use serde::Serialize;
use crate::dashboard_history::{DashboardRing,DashProject};
use std::{
    collections::HashSet,
    sync::{Arc, RwLock},
    thread,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

const INTERVAL: Duration = Duration::from_secs(3);
const MAX_SENSORS: usize = 600;
const HISTORY_CAPACITY: usize = 72;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Sensor {
    pub id: Arc<str>,
    pub parent: Arc<str>,
    pub name: Arc<str>,
    pub kind: Arc<str>,
    pub unit: &'static str,
    pub value: Option<f32>,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ProviderState {
    Discovering, Healthy, LaunchRequested, Starting, Conflict, Unresponsive,
    Backoff, LaunchFailed, InspectionFailed, Unsupported,
}
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HardwareSnapshot {
    pub sequence: u64,
    pub captured_at: u64,
    pub captured_mono_ms: u64,
    pub source: &'static str,
    pub status: &'static str,
    pub provider_state: ProviderState,
    pub message: Option<String>,
    pub sensors: Vec<Sensor>,
}

impl HardwareSnapshot {
    fn empty() -> Self {
        Self {
            sequence: 0,
            captured_at: 0,
            captured_mono_ms: 0,
            source: "OpenHardwareMonitor WMI",
            status: "initializing",
            provider_state: ProviderState::Discovering,
            message: None,
            sensors: Vec::new(),
        }
    }
}
#[derive(Clone)]
pub struct HardwareMonitor {
    current: Arc<RwLock<DashboardRing<HardwareSnapshot>>>,
}
impl HardwareMonitor {
    #[cfg(test)]
    pub(crate) fn from_test_snapshots(snapshots: Vec<HardwareSnapshot>) -> Self {
        let mut ring = DashboardRing::new(Arc::new(HardwareSnapshot::empty()), HISTORY_CAPACITY);
        for snapshot in snapshots {
            ring.publish(Arc::new(snapshot));
        }
        Self { current: Arc::new(RwLock::new(ring)) }
    }
    pub fn start() -> Self {
        let current = Arc::new(RwLock::new(DashboardRing::new(
            Arc::new(HardwareSnapshot::empty()), HISTORY_CAPACITY)));
        let publish = Arc::clone(&current);
        // OHM might not be installed or running. This worker is entirely
        // optional: failure never prevents process sampling or app launch.
        let _ = thread::Builder::new()
            .name("task-optional-hardware".into())
            .spawn(move || { crate::startup_lane::wait_optional(); run(publish) });
        Self { current }
    }
    pub fn since(&self, sequence: u64) -> Result<Option<Arc<HardwareSnapshot>>, String> {
        let lock = self
            .current
            .read()
            .map_err(|_| "Sensor state unavailable".to_string())?;
        Ok(lock.latest_since(sequence, |snapshot| snapshot.sequence))
    }
    pub fn dashboard_since(&self, sequence: u64) -> Result<Vec<Arc<crate::dashboard_history::SourceFrame>>, String> {
        self.current.read().map(|ring| ring.dashboard_since(sequence)).map_err(|_| "Sensor history unavailable".into())
    }
    pub fn all_since(&self, sequence: u64) -> Result<Vec<Arc<HardwareSnapshot>>, String> {
        let lock = self.current.read().map_err(|_| "Sensor state unavailable".to_string())?;
        Ok(lock.all_since(sequence, |snapshot| snapshot.sequence))
    }
}
#[cfg(windows)]
#[derive(serde::Deserialize)]
#[allow(non_snake_case)]
struct RawSensor {
    Name: String,
    Identifier: String,
    Parent: Option<String>,
    SensorType: String,
    Value: Option<f32>,
}
fn classify_unit(kind: &str) -> &'static str {
    match kind {
        "Temperature" => "°C",
        "Fan" => "RPM",
        "Control" | "Load" | "Level" => "%",
        "Clock" => "MHz",
        "Voltage" => "V",
        "Power" => "W",
        "Current" => "A",
        "Data" => "GiB",
        "Throughput" => "B/s",
        "SmallData" => "MiB",
        "Frequency" => "Hz",
        _ => "",
    }
}
/// Retain only the current inventory's metadata. Historical snapshots retain
/// their own references; hot-plug cannot grow the interning pool indefinitely.
#[cfg(any(windows,test))]
fn intern_metadata(value:String,previous:&HashSet<Arc<str>>,current:&mut HashSet<Arc<str>>)->Arc<str>{
    if let Some(shared)=current.get(value.as_str()){return Arc::clone(shared);}
    let shared=previous.get(value.as_str()).cloned().unwrap_or_else(||Arc::from(value));
    current.insert(Arc::clone(&shared));shared
}
#[cfg(windows)]
fn sample(wmi: &wmi::WMIConnection,metadata:&mut HashSet<Arc<str>>) -> Result<Vec<Sensor>, String> {
    let raw: Vec<RawSensor> = wmi
        .raw_query("SELECT Name, Identifier, Parent, SensorType, Value FROM Sensor")
        .map_err(|e| format!("Cannot read hardware WMI sensors: {e}"))?;
    let mut current=HashSet::with_capacity(metadata.len().max(raw.len().min(MAX_SENSORS)));
    let mut seen = HashSet::new();
    let mut values: Vec<Sensor> = raw
        .into_iter()
        .take(MAX_SENSORS)
        .filter_map(|value| {
            if value.Identifier.is_empty() || value.Identifier.len() > 256
                || value.Name.len() > 128 || value.SensorType.len() > 64
                || value.Parent.as_ref().is_some_and(|p| p.len() > 256)
            {
                return None;
            }
            let id = intern_metadata(value.Identifier,metadata,&mut current);
            if !seen.insert(Arc::clone(&id)) { return None; }
            Some(Sensor {
                id,
                parent: intern_metadata(value.Parent.unwrap_or_default(),metadata,&mut current),
                name: intern_metadata(value.Name,metadata,&mut current),
                unit: classify_unit(&value.SensorType),
                kind: intern_metadata(value.SensorType,metadata,&mut current),
                value: value.Value.filter(|v| v.is_finite()),
            })
        })
        .collect();
    values.sort_unstable_by(|a, b| {
        a.parent
            .cmp(&b.parent)
            .then_with(|| a.kind.cmp(&b.kind))
            .then_with(|| a.name.cmp(&b.name))
    });
    *metadata=current;
    Ok(values)
}
// Only the fixed, administrator-provisioned scheduler task may launch a
// provider. Never kill an external publisher or start a competing driver.
#[cfg(any(windows,test))]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Publisher { Ohm, Libre }
#[cfg(any(windows,test))]
impl Publisher {
    fn source(self) -> &'static str {
        match self { Self::Ohm => "OpenHardwareMonitor WMI", Self::Libre => "LibreHardwareMonitor WMI" }
    }
    fn namespace(self) -> &'static str {
        match self { Self::Ohm => r"root\OpenHardwareMonitor", Self::Libre => r"root\LibreHardwareMonitor" }
    }
    fn other(self) -> Self { match self { Self::Ohm => Self::Libre, Self::Libre => Self::Ohm } }
}
pub fn sensor_prefix(source: &str) -> &'static str {
    if source == "LibreHardwareMonitor WMI" { "lhm:" } else { "ohm:" }
}
#[cfg(any(windows,test))]
fn publisher_name(name: &str) -> Option<Publisher> {
    if ["OpenHardwareMonitor.exe","OpenHardwareMonitor_x64.exe","OpenHardwareMonitor_x86.exe"].iter().any(|n|name.eq_ignore_ascii_case(n)) {
        Some(Publisher::Ohm)
    } else if ["LibreHardwareMonitor.exe","LibreHardwareMonitor_x64.exe","LibreHardwareMonitor_x86.exe"].iter().any(|n|name.eq_ignore_ascii_case(n)) {
        Some(Publisher::Libre)
    } else { None }
}
#[cfg(any(windows,test))]
#[derive(Default, Debug, PartialEq, Eq)]
struct ProviderProcesses { managed: bool, external_ohm: bool, external_libre: bool }
#[cfg(any(windows,test))]
impl ProviderProcesses {
    fn conflicting(&self) -> bool { self.external_ohm || self.external_libre }
}
#[cfg(any(windows,test))]
#[derive(Debug, PartialEq, Eq)]
enum RecoveryAction { Wait, Launch, Conflict, ManagedWaiting, ManagedUnresponsive }
#[cfg(any(windows,test))]
struct ProviderRecovery {
    next_inspect: Option<std::time::Instant>,
    next_launch: Option<std::time::Instant>,
    launched_at: Option<std::time::Instant>,
    failures: u32,
    managed_seen_at: Option<std::time::Instant>,
    healthy_since: Option<std::time::Instant>,
}
#[cfg(any(windows,test))]
impl ProviderRecovery {
    fn new() -> Self { Self { next_inspect: None, next_launch: None, launched_at: None, failures: 0, managed_seen_at: None, healthy_since: None } }
    fn ready(&mut self, now: std::time::Instant) {
        let since = *self.healthy_since.get_or_insert(now);
        // One successful generation must not reset the crash-loop budget.
        if now.saturating_duration_since(since) >= Duration::from_secs(30) {
            self.next_launch = None;
            self.launched_at = None;
            self.failures = 0;
        }
        self.next_inspect = None;
        self.managed_seen_at = None;
    }
    fn unavailable(&mut self) { self.healthy_since = None; }
    fn inspect(&mut self, now: std::time::Instant) -> bool {
        if self.next_inspect.is_some_and(|next| now < next) { return false; }
        self.next_inspect = Some(now + Duration::from_secs(6));
        true
    }
    fn decide(&mut self, now: std::time::Instant, processes: &ProviderProcesses) -> RecoveryAction {
        if processes.conflicting() {
            self.managed_seen_at = None;
            return RecoveryAction::Conflict;
        }
        if processes.managed {
            let since = *self.managed_seen_at.get_or_insert(self.launched_at.unwrap_or(now));
            return if now.saturating_duration_since(since) < Duration::from_secs(45) {
                RecoveryAction::ManagedWaiting
            } else { RecoveryAction::ManagedUnresponsive };
        }
        self.managed_seen_at = None;
        if self.launched_at.is_some_and(|at| now.saturating_duration_since(at) < Duration::from_secs(45)) {
            return RecoveryAction::Wait;
        }
        if self.next_launch.is_some_and(|next| now < next) { return RecoveryAction::Wait; }
        RecoveryAction::Launch
    }
    fn requested(&mut self, now: std::time::Instant, accepted: bool) {
        let delay = (if accepted { 45u64 } else { 10u64 })
            .saturating_mul(1u64 << self.failures.min(5)).min(300);
        self.failures = self.failures.saturating_add(1);
        self.next_launch = Some(now + Duration::from_secs(delay));
        self.launched_at = accepted.then_some(now);
    }
}
#[cfg(windows)]
fn provider_processes() -> Result<ProviderProcesses,String> {
    use windows_sys::Win32::{
        Foundation::{CloseHandle,INVALID_HANDLE_VALUE,ERROR_NO_MORE_FILES},
        System::{
            Diagnostics::ToolHelp::{CreateToolhelp32Snapshot,Process32FirstW,Process32NextW,PROCESSENTRY32W,TH32CS_SNAPPROCESS},
            Threading::{OpenProcess,QueryFullProcessImageNameW,PROCESS_QUERY_LIMITED_INFORMATION},
        },
    };
    let expected = std::env::var_os("ProgramFiles").map(|p| std::path::PathBuf::from(p)
        .join("Task Hardware Provider").join("OpenHardwareMonitor_x64.exe"));
    let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS,0) };
    if snapshot == INVALID_HANDLE_VALUE { return Err(std::io::Error::last_os_error().to_string()); }
    let mut entry: PROCESSENTRY32W = unsafe { std::mem::zeroed() };
    entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
    let mut ok = unsafe { Process32FirstW(snapshot,&mut entry) };
    let mut processes = ProviderProcesses::default();
    let result = loop {
        if ok == 0 {
            let error = std::io::Error::last_os_error();
            break if error.raw_os_error() == Some(ERROR_NO_MORE_FILES as i32) { Ok(processes) } else { Err(error.to_string()) };
        }
        let len = entry.szExeFile.iter().position(|&c|c==0).unwrap_or(entry.szExeFile.len());
        let name = String::from_utf16_lossy(&entry.szExeFile[..len]);
        match publisher_name(&name) {
            Some(Publisher::Libre) => processes.external_libre = true,
            Some(Publisher::Ohm) => {
                // If access is denied, identity is unknown, not permission to launch.
                let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION,0,entry.th32ProcessID) };
                let managed = if handle.is_null() { false } else {
                    let mut path = vec![0u16;32768];
                    let mut size = path.len() as u32;
                    let success = unsafe { QueryFullProcessImageNameW(handle,0,path.as_mut_ptr(),&mut size) } != 0;
                    unsafe { CloseHandle(handle) };
                    success && expected.as_ref().is_some_and(|expected| {
                        String::from_utf16_lossy(&path[..size as usize])
                            .eq_ignore_ascii_case(&expected.to_string_lossy())
                    })
                };
                if managed { processes.managed = true; } else { processes.external_ohm = true; }
            }
            None => {}
        }
        ok = unsafe { Process32NextW(snapshot,&mut entry) };
    };
    unsafe { CloseHandle(snapshot) };
    result
}
#[cfg(windows)]
fn request_provider()->Result<(),String>{
    use std::{os::windows::process::CommandExt,process::{Command,Stdio}};
    use windows_sys::Win32::System::{SystemInformation::GetSystemDirectoryW,Threading::CREATE_NO_WINDOW};
    // An administrator-provisioned demand-only task is the authority for the
    // executable and token. Never elevate an executable found in Downloads.
    let mut path=[0u16;32768];let n=unsafe{GetSystemDirectoryW(path.as_mut_ptr(),path.len() as u32)} as usize;
    if n==0||n>=path.len(){return Err("Windows scheduler path unavailable".into());}
    let exe=std::path::PathBuf::from(String::from_utf16_lossy(&path[..n])).join("schtasks.exe");
    let mut child=Command::new(exe).args(["/Run","/TN",r"\Task-HardwareProvider-OHM"])
        .creation_flags(CREATE_NO_WINDOW).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null())
        .spawn().map_err(|e|format!("OHM launch request failed: {e}"))?;
    let deadline=std::time::Instant::now()+Duration::from_secs(3);
    loop{match child.try_wait(){
        Ok(Some(status)) if status.success()=>return Ok(()),
        Ok(Some(status))=>return Err(format!("OHM scheduler request failed ({status}). Verify the demand-only Task-HardwareProvider-OHM task is registered and permitted.")),
        Ok(None) if std::time::Instant::now()<deadline=>thread::sleep(Duration::from_millis(50)),
        _=>{let _=child.kill();let _=child.wait();return Err("OHM launch request did not complete".into());}
    }}
}
#[cfg(any(windows,test))]
fn has_valid_readings(sensors: &[Sensor]) -> bool {
    sensors.iter().any(|sensor| sensor.value.is_some_and(f32::is_finite))
}
#[cfg(windows)]
fn read_publisher(
    publisher: Publisher,
    connection: &mut Option<wmi::WMIConnection>,
    metadata: &mut HashSet<Arc<str>>,
) -> Result<Vec<Sensor>, String> {
    if connection.is_none() {
        *connection = Some(wmi::WMIConnection::with_namespace_path(publisher.namespace())
            .map_err(|e|format!("{} namespace unavailable: {e}", publisher.source()))?);
    }
    let result = sample(connection.as_ref().expect("connected"), metadata);
    match result {
        Ok(values) if has_valid_readings(&values) => Ok(values),
        Ok(_) => { *connection = None; Err(format!("{} has no valid sensor readings.",publisher.source())) }
        Err(error) => { *connection = None; metadata.clear(); Err(error) }
    }
}
#[cfg(windows)]
fn run(published: Arc<RwLock<DashboardRing<HardwareSnapshot>>>) {
    let mut ohm = None;
    let mut libre = None;
    let mut ohm_metadata = HashSet::new();
    let mut libre_metadata = HashSet::new();
    let mut preferred = Publisher::Ohm;
    let mut sequence = 0_u64;
    let mut recovery = ProviderRecovery::new();
    let mut recovery_message: Option<String> = None;
    let mut provider_state = ProviderState::Discovering;
    loop {
        let started = std::time::Instant::now();
        let mut read = |publisher| match publisher {
            Publisher::Ohm => read_publisher(publisher,&mut ohm,&mut ohm_metadata),
            Publisher::Libre => read_publisher(publisher,&mut libre,&mut libre_metadata),
        };
        // Stick to a healthy publisher. Only discover the other namespace when
        // the selected publisher fails; no additional work on the hot path.
        let result = read(preferred).or_else(|first_error| {
            let alternate = preferred.other();
            match read(alternate) {
                Ok(values) => { preferred = alternate; Ok(values) }
                Err(second_error) => Err(format!("{first_error}; {second_error}")),
            }
        });
        let (sensors,status,message) = match result {
            Ok(values) => {
                recovery.ready(started);
                provider_state = ProviderState::Healthy;
                recovery_message = None;
                (values,"ready",None)
            }
            Err(error) => {
                recovery.unavailable();
                if recovery.inspect(started) {
                    let (state, detail) = match provider_processes() {
                        Ok(processes) => match recovery.decide(started,&processes) {
                            RecoveryAction::Conflict => (ProviderState::Conflict, format!(
                                "Hardware provider conflict: {}{} is running but not publishing valid WMI readings. Close the unrelated monitor; Task can then start its provisioned OHM automatically.",
                                if processes.external_ohm { "external OpenHardwareMonitor" } else { "" },
                                if processes.external_libre { if processes.external_ohm { " and LibreHardwareMonitor" } else { "LibreHardwareMonitor" } } else { "" })),
                            RecoveryAction::ManagedWaiting => (ProviderState::Starting,
                                "Managed OHM is starting; waiting for valid WMI readings.".into()),
                            RecoveryAction::ManagedUnresponsive => (ProviderState::Unresponsive,
                                "Managed OHM is running but has no valid readings. Close it to permit safe recovery; Task will not force-restart a running hardware driver.".into()),
                            RecoveryAction::Wait => if recovery.launched_at.is_some_and(|at| started.saturating_duration_since(at)<Duration::from_secs(45)) {
                                (ProviderState::LaunchRequested, "Managed OHM launch requested; waiting for WMI publication.".into())
                            } else {
                                (ProviderState::Backoff, recovery_message.clone().unwrap_or_else(||
                                    "Hardware provider unavailable; retrying after recovery backoff.".into()))
                            },
                            RecoveryAction::Launch => {
                                let result = request_provider();
                                recovery.requested(std::time::Instant::now(),result.is_ok());
                                match result {
                                    Ok(()) => (ProviderState::LaunchRequested, "Managed OHM launch requested; waiting for WMI publication.".into()),
                                    Err(error) => (ProviderState::LaunchFailed,error),
                                }
                            },
                        },
                        Err(error) => (ProviderState::InspectionFailed,
                            format!("Cannot verify hardware provider processes: {error}. Automatic launch deferred.")),
                    };
                    provider_state = state;
                    recovery_message = Some(detail);
                }
                (Vec::new(),"unavailable",Some(recovery_message.clone().unwrap_or(error)))
            }
        };
        sequence = sequence.wrapping_add(1);
        let captured_at = SystemTime::now().duration_since(UNIX_EPOCH)
            .map_or(0, |duration| duration.as_millis() as u64);
        let snapshot = Arc::new(HardwareSnapshot {
            sequence,captured_at,
            captured_mono_ms: crate::recorder_clock::milliseconds(),
            source: preferred.source(),status,provider_state,message,sensors,
        });
        let projected = snapshot.dashboard_frame();
        if let Ok(mut state) = published.write() { state.publish_projected(snapshot,projected); }
        crate::runtime_activity::wait_for_next_optional(started,INTERVAL,Duration::from_secs(15),Duration::from_millis(320));
    }
}
#[cfg(not(windows))]
fn run(published: Arc<RwLock<DashboardRing<HardwareSnapshot>>>) {
    let mut snapshot = HardwareSnapshot::empty();
    snapshot.sequence = 1;
    snapshot.status = "unavailable";
    snapshot.provider_state = ProviderState::Unsupported;
    snapshot.message = Some("Windows sensor monitoring only".to_string());
    if let Ok(mut state) = published.write() {
        state.publish(Arc::new(snapshot));
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn provider_recovery_throttles_launches_and_rearms_after_health() {
        use RecoveryAction::*;
        let start = std::time::Instant::now();
        let absent = ProviderProcesses::default();
        let mut recovery = ProviderRecovery::new();
        assert!(recovery.inspect(start));
        assert_eq!(recovery.decide(start,&absent),Launch);
        recovery.requested(start,true);
        assert!(!recovery.inspect(start+Duration::from_secs(3)));
        assert_eq!(recovery.decide(start+Duration::from_secs(30),&absent),Wait);
        assert_eq!(recovery.decide(start+Duration::from_secs(45),&absent),Launch);
        recovery.requested(start+Duration::from_secs(45),true);
        assert_eq!(recovery.decide(start+Duration::from_secs(100),&absent),Wait);
        recovery.ready(start+Duration::from_secs(101));
        assert_eq!(recovery.decide(start+Duration::from_secs(102),&absent),Wait);
        recovery.ready(start+Duration::from_secs(131));
        assert_eq!(recovery.decide(start+Duration::from_secs(132),&absent),Launch);
    }
    #[test]
    fn foreign_process_never_authorizes_competing_driver() {
        let start=std::time::Instant::now();
        let mut recovery=ProviderRecovery::new();
        for processes in [
            ProviderProcesses { external_ohm:true,..Default::default() },
            ProviderProcesses { external_libre:true,..Default::default() },
            ProviderProcesses { managed:true,external_ohm:true,external_libre:true },
        ] {
            assert_eq!(recovery.decide(start,&processes),RecoveryAction::Conflict);
        }
        assert_eq!(recovery.decide(start,&ProviderProcesses::default()),RecoveryAction::Launch);
    }
    #[test]
    fn managed_running_but_unresponsive_is_not_force_restarted() {
        let start=std::time::Instant::now();
        let mut recovery=ProviderRecovery::new();
        let managed=ProviderProcesses { managed:true,..Default::default() };
        assert_eq!(recovery.decide(start,&managed),RecoveryAction::ManagedWaiting);
        assert_eq!(recovery.decide(start+Duration::from_secs(45),&managed),RecoveryAction::ManagedUnresponsive);
        assert_eq!(recovery.decide(start+Duration::from_secs(46),&ProviderProcesses::default()),RecoveryAction::Launch);
    }
    #[test]
    fn launch_failure_is_bounded_and_provider_identity_is_distinct() {
        let start=std::time::Instant::now();
        let mut recovery=ProviderRecovery::new();
        recovery.requested(start,false);
        assert_eq!(recovery.decide(start+Duration::from_secs(9),&ProviderProcesses::default()),RecoveryAction::Wait);
        assert_eq!(recovery.decide(start+Duration::from_secs(10),&ProviderProcesses::default()),RecoveryAction::Launch);
        assert_eq!(publisher_name("LIBREHARDWAREMONITOR.EXE"),Some(Publisher::Libre));
        assert_eq!(publisher_name("OpenHardwareMonitor_x64.exe"),Some(Publisher::Ohm));
        assert_eq!(publisher_name("other.exe"),None);
        assert_ne!(sensor_prefix(Publisher::Ohm.source()),sensor_prefix(Publisher::Libre.source()));
    }
    #[test]
    fn a_single_success_does_not_reset_the_launch_crash_loop_budget() {
        use RecoveryAction::*;
        let start=std::time::Instant::now();
        let absent=ProviderProcesses::default();
        let mut recovery=ProviderRecovery::new();
        recovery.requested(start,true);
        recovery.ready(start+Duration::from_secs(5));
        recovery.unavailable();
        assert_eq!(recovery.decide(start+Duration::from_secs(6),&absent),Wait);
        assert_eq!(recovery.decide(start+Duration::from_secs(45),&absent),Launch);
        recovery.requested(start+Duration::from_secs(45),true);
        recovery.ready(start+Duration::from_secs(50));
        recovery.unavailable();
        assert_eq!(recovery.decide(start+Duration::from_secs(90),&absent),Wait);
    }
    #[test]
    fn empty_null_and_nonfinite_collections_are_not_healthy() {
        let sensor = |value| Sensor {
            id:"test".into(),parent:"/cpu/0".into(),name:"test".into(),
            kind:"Load".into(),unit:"%",value,
        };
        assert!(!has_valid_readings(&[]));
        assert!(!has_valid_readings(&[sensor(None),sensor(Some(f32::NAN)),sensor(Some(f32::INFINITY))]));
        assert!(has_valid_readings(&[sensor(None),sensor(Some(0.0))]));
    }
    #[test]
    fn provider_state_uses_stable_wire_names() {
        assert_eq!(serde_json::to_value(ProviderState::LaunchRequested).unwrap(),"launchRequested");
        assert_eq!(serde_json::to_value(ProviderState::Conflict).unwrap(),"conflict");
    }
    #[test]
    fn metadata_is_shared_across_generations_without_pinning_removed_keys(){
        let previous=HashSet::new();let mut first=HashSet::new();
        let a=intern_metadata("CPU Package".into(),&previous,&mut first);
        let duplicate=intern_metadata("CPU Package".into(),&previous,&mut first);
        let old=intern_metadata("Removed device".into(),&previous,&mut first);
        let mut next=HashSet::new();let b=intern_metadata("CPU Package".into(),&first,&mut next);
        assert!(Arc::ptr_eq(&a,&duplicate)&&Arc::ptr_eq(&a,&b));assert_eq!(next.len(),1);assert!(!next.contains(old.as_ref()));
        let sensor=Sensor{id:a.clone(),parent:b.clone(),name:b.clone(),kind:"Temperature".into(),unit:"°C",value:Some(48.)};
        let wire=serde_json::to_value(sensor).unwrap();assert_eq!(wire["name"],"CPU Package");assert_eq!(wire["value"],48.);
    }
    #[test]
    fn units_are_distinct_and_unspecified_units_remain_blank() {
        assert_eq!(classify_unit("Temperature"), "°C");
        assert_eq!(classify_unit("Fan"), "RPM");
        assert_eq!(classify_unit("Throughput"), "B/s");
        assert_eq!(classify_unit("Missing"), "");
    }
}
