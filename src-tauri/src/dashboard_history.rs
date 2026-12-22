//! Compact native source history for the live dashboard. The source publisher
//! owns both the latest full snapshot and the bounded history projection.
//! No extra driver queries, renderer timers or forensic process payloads.
use crate::{hardware_sensors::HardwareSnapshot, nvidia_nvml::NvidiaSnapshot,
    physical_disk::PhysicalDiskSnapshot, system_devices::DeviceSnapshot,
    windows_gpu::WddmSnapshot, snapshot_ring::SnapshotRing};
use serde::{Deserialize, Serialize};
use std::{collections::VecDeque, sync::Arc};

pub const DASH_CAPACITY: usize = 1200;
const RETENTION_MS: u64 = 15 * 60 * 1000;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceFrame {
    pub sequence: u64,
    pub captured_at: u64,
    pub captured_mono_ms: u64,
    pub expected_interval_ms: u64,
    pub data: SourceData,
}
#[derive(Clone, Debug, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum SourceData {
    Disk { active: Option<f64>, throughput: Option<f64> },
    Network { value: Option<f64> },
    Wddm { adapters: Vec<WindowsGpu> },
    Nvml { adapters: Vec<VendorGpu>, temperature: Option<ThermalReading> },
    Ohm { readings: Vec<ThermalReading> },
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowsGpu {
    name: Option<String>,
    value: Option<f64>,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VendorGpu {
    name: String,
    index: u32,
    uuid: Option<String>,
    value: Option<f64>,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThermalReading {
    slot: &'static str,
    value: f64,
    label: &'static str,
    source: String,
}
pub trait DashProject {
    fn dashboard_frame(&self) -> SourceFrame;
}

/// Only the compact history grows to 15 minutes. Existing full snapshot
/// retention and IPC contracts remain exactly as before.
pub struct DashboardRing<T> {
    full: SnapshotRing<T>,
    history: VecDeque<Arc<SourceFrame>>,
}
impl<T: DashProject> DashboardRing<T> {
    pub fn new(initial: Arc<T>, full_capacity: usize) -> Self {
        Self { full: SnapshotRing::new(initial, full_capacity), history: VecDeque::new() }
    }
    pub fn publish(&mut self, sample: Arc<T>) {
        let frame = sample.dashboard_frame();
        self.publish_projected(sample,frame);
    }
    /// Prepare the matching projection before taking a publication lock.
    pub(crate) fn publish_projected(&mut self,sample:Arc<T>,frame:SourceFrame){
        self.full.publish(sample);
        if frame.sequence == 0 || frame.captured_at == 0 || frame.captured_mono_ms == 0
            || self.history.back().is_some_and(|previous| previous.sequence >= frame.sequence) {
            return;
        }
        let cutoff = frame.captured_mono_ms.saturating_sub(RETENTION_MS);
        while self.history.front().is_some_and(|old| old.captured_mono_ms < cutoff)
            || self.history.len() >= DASH_CAPACITY {
            self.history.pop_front();
        }
        self.history.push_back(Arc::new(frame));
    }
    pub fn latest_since(&self, sequence: u64, number: impl Fn(&T) -> u64) -> Option<Arc<T>> {
        self.full.latest_since(sequence, number)
    }
    pub fn latest(&self) -> Arc<T> { self.full.latest() }
    pub fn all_since(&self, sequence: u64, number: impl Fn(&T) -> u64) -> Vec<Arc<T>> {
        self.full.all_since(sequence, number)
    }
    pub fn dashboard_since(&self, sequence: u64) -> Vec<Arc<SourceFrame>> {
        // Clone Arc handles only; serialization occurs after unlocking.
        let start = self.history.partition_point(|frame| frame.sequence <= sequence);
        self.history.iter().skip(start).cloned().collect()
    }
}
fn frame(sequence: u64, captured_at: u64, captured_mono_ms: u64, data: SourceData) -> SourceFrame {
    let reduced = crate::runtime_activity::uses_minimized_cadence();
    let expected_interval_ms = match &data {
        SourceData::Disk { .. } => if reduced { 12_000 } else { 2_000 },
        SourceData::Network { .. } => if reduced { 12_000 } else { 1_500 },
        SourceData::Wddm { .. } | SourceData::Nvml { .. } => if reduced { 10_000 } else { 1_500 },
        SourceData::Ohm { .. } => if reduced { 15_000 } else { 3_000 },
    };
    SourceFrame { sequence, captured_at, captured_mono_ms, expected_interval_ms, data }
}
fn valid(value: Option<f64>) -> Option<f64> {
    value.filter(|v| v.is_finite() && *v >= 0.)
}
impl DashProject for PhysicalDiskSnapshot {
    fn dashboard_frame(&self) -> SourceFrame {
        let active = self.disks.iter().filter_map(|d| valid(d.active_percent).filter(|v| *v <= 100.))
            .reduce(f64::max);
        let read = self.disks.iter().filter_map(|d| valid(d.read_bytes_per_sec)).reduce(|a,b| a+b);
        let write = self.disks.iter().filter_map(|d| valid(d.write_bytes_per_sec)).reduce(|a,b| a+b);
        frame(self.sequence,self.captured_at,self.captured_mono_ms,SourceData::Disk {
            active, throughput: read.zip(write).map(|(a,b)| a+b),
        })
    }
}
impl DashProject for DeviceSnapshot {
    fn dashboard_frame(&self) -> SourceFrame {
        // Same primary-adapter policy as Dash: total traffic since boot,
        // NOT instantaneous rate, and never sum virtual interfaces.
        let primary = self.network_adapters.iter()
            .filter(|a| a.receive_bytes_per_sec.is_some() || a.transmit_bytes_per_sec.is_some())
            .max_by(|a,b| {
                let total = |a: &crate::system_devices::NetworkAdapter|
                    u128::from(a.total_receive_bytes) + u128::from(a.total_transmit_bytes);
                total(a).cmp(&total(b)).then_with(|| b.name.cmp(&a.name))
            });
        let value = primary.and_then(|a| a.receive_bytes_per_sec.zip(a.transmit_bytes_per_sec))
            .map(|(r,t)| r as f64 + t as f64);
        frame(self.sequence,self.captured_at,self.captured_mono_ms,SourceData::Network { value })
    }
}
impl DashProject for WddmSnapshot {
    fn dashboard_frame(&self) -> SourceFrame {
        let adapters = self.adapters.iter().map(|gpu| WindowsGpu {
            name: gpu.name.clone(),
            value: gpu.engines.iter().filter_map(|e| valid(Some(e.utilization_percent)))
                .reduce(f64::max).map(|v| v.min(100.)),
        }).collect();
        frame(self.sequence,self.captured_at,self.captured_mono_ms,SourceData::Wddm { adapters })
    }
}
impl DashProject for NvidiaSnapshot {
    fn dashboard_frame(&self) -> SourceFrame {
        let adapters = self.devices.iter().map(|gpu| VendorGpu {
            name: gpu.name.clone(), index: gpu.index, uuid: gpu.uuid.clone(),
            value: gpu.utilization_percent.map(|v| f64::from(v.min(100))),
        }).collect();
        let temperature = self.devices.iter().filter_map(|gpu| gpu.temperature_celsius.map(|v| (gpu,v)))
            .max_by_key(|(_,v)| *v)
            .map(|(gpu,v)| ThermalReading { slot: "gpu", value: f64::from(v), label: "GPU",
                source: format!("{} · NVML",gpu.name) });
        frame(self.sequence,self.captured_at,self.captured_mono_ms,SourceData::Nvml { adapters, temperature })
    }
}
fn thermal_slot(parent: &str) -> usize {
    let p = parent.to_lowercase();
    if p.starts_with("nvml:") || p.contains("gpu") { 1 }
    else if p.contains("cpu") { 0 }
    else if ["hdd","storage","nvme","ssd"].iter().any(|s| p.contains(s)) { 2 }
    else { 3 }
}
fn offer<'a>(best: &mut Option<(&'a crate::hardware_sensors::Sensor,f32)>, sensor: &'a crate::hardware_sensors::Sensor, value: f32) {
    if best.is_none_or(|(_,old)| value > old) { *best = Some((sensor,value)); }
}
impl DashProject for HardwareSnapshot {
    fn dashboard_frame(&self) -> SourceFrame {
        // Exactly the dashboard's CPU package / GPU core / hottest drive /
        // board fallback semantics, without retaining hundreds of sensor names.
        let mut all = [None;4];
        let mut preferred = [None;4];
        let mut count = [0usize;4];
        for sensor in &self.sensors {
            let Some(value) = sensor.value.filter(|v| v.is_finite() && *v > -40. && *v < 150.) else { continue };
            if sensor.kind.as_ref() != "Temperature" || !matches!(sensor.unit.trim(), "" | "°C" | "C" | "°c" | "c") { continue }
            let slot = thermal_slot(&sensor.parent);
            count[slot] += 1;
            let name = sensor.name.to_lowercase();
            let named = match slot {
                0 => ["package","tctl","tdie","cpu die"].iter().any(|s|name.contains(s)) || name.ends_with("cpu"),
                1 => ["gpu core","gpu temperature","hotspot","hot spot"].iter().any(|s|name.contains(s)) || name == "core",
                _ => false,
            };
            offer(&mut all[slot], sensor, value);
            if named { offer(&mut preferred[slot], sensor, value); }
        }
        let mut readings = Vec::with_capacity(4);
        for slot in 0..4 {
            if slot == 3 && all[0].is_some() { continue }
            if let Some((sensor,value)) = preferred[slot].or(all[slot]) {
                let label = match slot { 0=>"CPU",1=>"GPU",2 if count[slot]>1=>"Hottest drive",2=>"Drive",_=>"Board" };
                let source = if slot == 0 && preferred[slot].is_none() {
                    format!("Hottest core · {}", sensor.name)
                } else { sensor.name.to_string() };
                readings.push(ThermalReading { slot: ["cpu","gpu","drive","board"][slot],
                    value: f64::from(value), label, source });
            }
        }
        frame(self.sequence,self.captured_at,self.captured_mono_ms,SourceData::Ohm { readings })
    }
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DashCursor {
    pub recording_session: Option<String>,
    pub system: u64,
    pub disk: u64,
    pub network: u64,
    pub wddm: u64,
    pub nvml: u64,
    pub ohm: u64,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DashBatch {
    pub recording_session: Option<String>,
    pub system: Vec<Arc<crate::monitor_history::MetricFrame>>,
    pub disk: Vec<Arc<SourceFrame>>,
    pub network: Vec<Arc<SourceFrame>>,
    pub wddm: Vec<Arc<SourceFrame>>,
    pub nvml: Vec<Arc<SourceFrame>>,
    pub ohm: Vec<Arc<SourceFrame>>,
}

#[cfg(test)]
mod tests {
    use super::*;
    #[derive(Clone)] struct Sample(u64);
    impl DashProject for Sample {
        fn dashboard_frame(&self) -> SourceFrame {
            frame(self.0, self.0 * 1000, self.0 * 1000, SourceData::Network { value: Some(0.) })
        }
    }
    #[test]
    fn projection_retains_fifteen_minutes_without_retaining_full_snapshots() {
        let mut ring = DashboardRing::new(Arc::new(Sample(0)), 1);
        for n in 1..=1400 { ring.publish(Arc::new(Sample(n))); }
        let samples = ring.dashboard_since(0);
        assert_eq!(samples.first().unwrap().sequence, 500);
        assert_eq!(samples.last().unwrap().sequence, 1400);
        assert_eq!(ring.all_since(0, |s|s.0).len(),1);
        assert_eq!(ring.dashboard_since(1398).iter().map(|f|f.sequence).collect::<Vec<_>>(),vec![1399,1400]);
    }
}
