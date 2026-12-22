//! Graph-only time-range reads for the Performance and Hardware tabs.
//!
//! The Flight Recorder archives complete forensic frames (process
//! leaderboards, device evidence, every hardware sensor). Drawing a line needs
//! a tiny projection of that: system counters, graph-allowlisted device
//! evidence, and only the hardware sensors on screen. This module defines that
//! projection; `Monitor::graph_range` merges archived rows with the in-memory
//! rings so the newest, not-yet-sealed samples are included.
//!
//! Nothing here acquires a new measurement, interpolates, or substitutes a
//! zero for a missing reading: absent fields stay absent.
use crate::flight_recorder::RecorderGap;
use crate::monitor_history::{graph_evidence_allowed, DeviceEvidenceFrame, HistoryFrame, MetricFrame};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::{BTreeMap, HashMap, HashSet};

/// Two hours is the widest zoom; a little headroom for prefetch padding.
pub const MAX_GRAPH_SPAN_MS: u64 = 3 * 60 * 60 * 1000;
pub const MAX_GRAPH_ROWS: usize = 7200;
pub const MAX_GRAPH_BYTES: usize = 12 * 1024 * 1024;
pub const MAX_HARDWARE_SENSORS: usize = 64;

const SYSTEM_KEYS: &[&str] = &[
    "cpu", "systemCpuReady", "systemCpuSource", "usedMemory", "totalMemory",
    "readBytesPerSec", "writtenBytesPerSec", "totalIoBytesPerSec",
    "cpuUtilityPercent", "cpuUtilityObservation",
];
const IDENTITY_KEYS: &[&str] = &["sequence", "capturedAt", "capturedMonoMs", "reducedCadence"];

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct GraphRangeRequest {
    pub start_at: u64,
    pub end_at: u64,
    pub limit: usize,
    pub include_system: bool,
    pub include_logical: bool,
    pub include_evidence: bool,
    pub hardware_sensor_ids: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphRange {
    /// MetricFrame-compatible rows, ascending by capture time.
    pub frames: Vec<Value>,
    pub gaps: Vec<RecorderGap>,
    /// The span this response honestly describes. Outside it, absence of a
    /// row means "not loaded", never "nothing happened".
    pub covered_from: u64,
    pub covered_to: u64,
    pub truncated: bool,
    /// False when the Pcodec recorder is disabled: only RAM rings answered.
    pub recorder_available: bool,
}

pub struct Projection {
    system: bool,
    logical: bool,
    evidence: bool,
    sensors: HashSet<String>,
}

impl Projection {
    pub fn new(request: &GraphRangeRequest) -> Self {
        Self {
            system: request.include_system,
            logical: request.include_logical,
            evidence: request.include_evidence,
            sensors: request.hardware_sensor_ids.iter()
                .filter(|id| !id.is_empty() && id.len() <= 256)
                .take(MAX_HARDWARE_SENSORS)
                .cloned()
                .collect(),
        }
    }

    /// Project one archived (or serialized RAM) HistoryFrame value. Returns
    /// the projected row and a cheap size estimate for byte accounting.
    pub fn project(&self, frame: &Value) -> Option<(Value, usize)> {
        let sequence = frame.get("sequence").and_then(Value::as_u64).filter(|s| *s > 0)?;
        let captured_at = frame.get("capturedAt").and_then(Value::as_u64).filter(|t| *t > 0)?;
        let mut out = Map::new();
        out.insert("sequence".into(), sequence.into());
        out.insert("capturedAt".into(), captured_at.into());
        for key in &IDENTITY_KEYS[2..] {
            copy(frame, &mut out, key);
        }
        let mut bytes = 96_usize;
        if self.system {
            for key in SYSTEM_KEYS {
                copy(frame, &mut out, key);
            }
            bytes += 260;
        }
        if self.logical {
            if let Some(logical) = frame.get("logicalCpuUsage").and_then(Value::as_array) {
                bytes += logical.len() * 7;
                out.insert("logicalCpuUsage".into(), Value::Array(logical.clone()));
            }
        }
        if self.evidence {
            let evidence = frame.get("evidence").and_then(Value::as_array)
                .map(|items| items.iter().filter_map(project_evidence).collect::<Vec<_>>())
                .unwrap_or_default();
            if !evidence.is_empty() {
                bytes += evidence.len() * 128;
                out.insert("evidence".into(), Value::Array(evidence));
            }
        }
        if !self.sensors.is_empty() {
            let hardware = frame.get("hardwareSnapshots").and_then(Value::as_array)
                .map(|snapshots| snapshots.iter().filter_map(|s| self.project_hardware(s)).collect::<Vec<_>>())
                .unwrap_or_default();
            if !hardware.is_empty() {
                bytes += hardware.iter()
                    .map(|h| 96 + h.get("readings").and_then(Value::as_array).map_or(0, |r| r.len() * 48))
                    .sum::<usize>();
                out.insert("hardware".into(), Value::Array(hardware));
            }
        }
        Some((Value::Object(out), bytes))
    }

    /// RAM metric ring rows have no evidence or hardware of their own; the
    /// device projection for the same sequence is attached when present.
    pub fn project_metric(
        &self, metric: &MetricFrame, devices: Option<&DeviceEvidenceFrame>,
    ) -> Option<Value> {
        let mut value = serde_json::to_value(metric).ok()?;
        if let (true, Some(devices), Value::Object(object)) = (self.evidence, devices, &mut value) {
            let evidence = devices.evidence.iter()
                .filter(|e| graph_evidence_allowed(&e.id, e.group, e.unit, e.source, e.at, e.source_sequence, e.value))
                .filter_map(|e| serde_json::to_value(e).ok())
                .collect::<Vec<_>>();
            if !evidence.is_empty() {
                object.insert("evidence".into(), Value::Array(evidence));
            }
        }
        self.project(&value).map(|(projected, _)| projected)
    }

    /// The full-frame RAM tail is the only in-memory copy of hardware
    /// generations; project it exactly like an archived frame.
    pub fn project_history_frame(&self, frame: &HistoryFrame) -> Option<Value> {
        let value = serde_json::to_value(frame).ok()?;
        self.project(&value).map(|(projected, _)| projected)
    }

    pub fn wants_hardware(&self) -> bool {
        !self.sensors.is_empty()
    }

    fn project_hardware(&self, snapshot: &Value) -> Option<Value> {
        let status = snapshot.get("status").and_then(Value::as_str).unwrap_or("unknown");
        let readings = snapshot.get("sensors").and_then(Value::as_array)
            .map(|sensors| sensors.iter().filter_map(|sensor| {
                let id = sensor.get("id").and_then(Value::as_str)?;
                if !self.sensors.contains(id) {
                    return None;
                }
                let mut reading = Map::new();
                reading.insert("id".into(), id.into());
                // `null` is a reported-but-unavailable reading, never zero.
                reading.insert("value".into(), sensor.get("value").cloned()
                    .filter(|v| v.as_f64().is_some_and(f64::is_finite))
                    .unwrap_or(Value::Null));
                Some(Value::Object(reading))
            }).collect::<Vec<_>>())
            .unwrap_or_default();
        // A provider outage is still information for the sensors on screen;
        // a healthy generation that holds none of them is not.
        if readings.is_empty() && status == "ready" {
            return None;
        }
        let mut out = Map::new();
        for key in ["source", "sequence", "capturedAt", "capturedMonoMs", "status"] {
            copy(snapshot, &mut out, key);
        }
        out.insert("readings".into(), Value::Array(readings));
        Some(Value::Object(out))
    }
}

fn copy(from: &Value, to: &mut Map<String, Value>, key: &str) {
    if let Some(value) = from.get(key) {
        if !value.is_null() {
            to.insert(key.to_owned(), value.clone());
        }
    }
}

fn project_evidence(item: &Value) -> Option<Value> {
    let id = item.get("id").and_then(Value::as_str)?;
    let group = item.get("group").and_then(Value::as_str)?;
    let unit = item.get("unit").and_then(Value::as_str)?;
    let source = item.get("source").and_then(Value::as_str)?;
    let at = item.get("at").and_then(Value::as_u64)?;
    let source_sequence = item.get("sourceSequence").and_then(Value::as_u64)?;
    let value = item.get("value").and_then(Value::as_f64)?;
    if !graph_evidence_allowed(id, group, unit, source, at, source_sequence, value) {
        return None;
    }
    let mut out = Map::new();
    for key in ["id", "group", "unit", "value", "at", "sourceSequence", "source"] {
        copy(item, &mut out, key);
    }
    Some(Value::Object(out))
}

/// Merge archive and RAM rows, preferring whichever row carries hardware for
/// the same (session, sequence) and otherwise the first (archived) one.
pub fn merge_row(rows: &mut BTreeMap<(String, u64), (u64, Value)>, session: &str, value: Value) {
    let (Some(sequence), Some(at)) = (
        value.get("sequence").and_then(Value::as_u64),
        value.get("capturedAt").and_then(Value::as_u64),
    ) else { return };
    match rows.get_mut(&(session.to_owned(), sequence)) {
        Some((_, existing)) => {
            if existing.get("hardware").is_none() {
                if let (Some(hardware), Value::Object(object)) = (value.get("hardware"), existing) {
                    object.insert("hardware".into(), hardware.clone());
                }
            }
        }
        None => {
            let mut value = value;
            if !session.is_empty() {
                if let Value::Object(object) = &mut value {
                    object.insert("recordingSession".into(), Value::String(session.to_owned()));
                }
            }
            rows.insert((session.to_owned(), sequence), (at, value));
        }
    }
}

/// Missing sequence numbers inside one recording session, over the rows that
/// will actually be returned (boundary gaps are not invented).
pub fn sequence_gaps(rows: &[(String, u64, u64)]) -> Vec<RecorderGap> {
    let mut by_session = HashMap::<&str, Vec<(u64, u64)>>::new();
    for (session, sequence, at) in rows {
        by_session.entry(session.as_str()).or_default().push((*sequence, *at));
    }
    let mut gaps = Vec::new();
    for (session, rows) in &mut by_session {
        rows.sort_unstable_by_key(|(sequence, _)| *sequence);
        for pair in rows.windows(2) {
            let ((prior, prior_at), (next, next_at)) = (pair[0], pair[1]);
            if next > prior.saturating_add(1) {
                gaps.push(RecorderGap {
                    recording_session: (*session).to_owned(),
                    start_at: prior_at.min(next_at),
                    end_at: prior_at.max(next_at),
                    reason: "missingSamples".into(),
                    missing_frames: Some(next - prior - 1),
                });
            }
        }
    }
    gaps.sort_by_key(|gap| gap.start_at);
    gaps
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn request(system: bool, sensors: &[&str]) -> GraphRangeRequest {
        GraphRangeRequest {
            include_system: system,
            include_evidence: system,
            hardware_sensor_ids: sensors.iter().map(|s| s.to_string()).collect(),
            ..GraphRangeRequest::default()
        }
    }

    fn archived() -> Value {
        json!({
            "sequence": 41, "capturedAt": 1_700_000_000_000_u64, "capturedMonoMs": 9000,
            "cpu": 12.5, "usedMemory": 4, "totalMemory": 8, "readBytesPerSec": 1, "writtenBytesPerSec": 2,
            "totalIoBytesPerSec": 3, "cpuUtilityPercent": null, "reducedCadence": false,
            "logicalCpuUsage": [1.0, 2.0],
            "topCpu": [{"name": "secret.exe", "pid": 7}],
            "topMemory": [], "topIo": [],
            "evidence": [
                {"id": "disk:0 C:", "name": "Disk", "group": "Disk", "unit": "%", "value": 7.0,
                 "at": 1_700_000_000_100_u64, "monoAtMs": 1, "sourceSequence": 3, "source": "Windows PDH"},
                {"id": "ohm:/cpu/0/temperature/0", "name": "x", "group": "Hardware", "unit": "°C", "value": 50.0,
                 "at": 1_700_000_000_100_u64, "monoAtMs": 1, "sourceSequence": 3, "source": "OpenHardwareMonitor WMI"}
            ],
            "hardwareSnapshots": [
                {"sequence": 5, "capturedAt": 1_700_000_000_050_u64, "capturedMonoMs": 8950,
                 "source": "OpenHardwareMonitor WMI", "status": "ready", "message": null,
                 "sensors": [
                    {"id": "ohm:/cpu/0/temperature/0", "parent": "ohm:/cpu/0", "name": "Package", "kind": "Temperature", "unit": "°C", "value": 61.0},
                    {"id": "ohm:/cpu/0/load/0", "parent": "ohm:/cpu/0", "name": "Total", "kind": "Load", "unit": "%", "value": null}
                 ]},
                {"sequence": 6, "capturedAt": 1_700_000_000_060_u64, "capturedMonoMs": 8960,
                 "source": "NVIDIA NVML", "status": "ready", "message": null,
                 "sensors": [{"id": "nvml:GPU-1/temperature", "parent": "nvml:GPU-1", "name": "T", "kind": "Temperature", "unit": "°C", "value": 40.0}]}
            ]
        })
    }

    #[test]
    fn system_projection_drops_leaderboards_and_disallowed_evidence() {
        let (row, bytes) = Projection::new(&request(true, &[])).project(&archived()).unwrap();
        assert!(row.get("topCpu").is_none() && row.get("topMemory").is_none());
        assert!(row.get("logicalCpuUsage").is_none(), "logical is opt-in");
        assert!(row.get("hardware").is_none());
        assert!(row.get("cpuUtilityPercent").is_none(), "unmeasured stays absent, never 0");
        assert_eq!(row["cpu"], json!(12.5));
        let evidence = row["evidence"].as_array().unwrap();
        assert_eq!(evidence.len(), 1);
        assert_eq!(evidence[0]["id"], json!("disk:0 C:"));
        assert!(evidence[0].get("name").is_none());
        assert!(bytes < 1024);
    }

    #[test]
    fn hardware_projection_keeps_only_requested_sensors_and_nulls() {
        let projection = Projection::new(&request(false, &["ohm:/cpu/0/load/0"]));
        let (row, _) = projection.project(&archived()).unwrap();
        assert!(row.get("cpu").is_none());
        let hardware = row["hardware"].as_array().unwrap();
        assert_eq!(hardware.len(), 1, "NVML generation holds no requested sensor");
        let readings = hardware[0]["readings"].as_array().unwrap();
        assert_eq!(readings.len(), 1);
        assert_eq!(readings[0]["value"], Value::Null, "null is preserved, not zero");
        assert_eq!(hardware[0]["sequence"], json!(5));
    }

    #[test]
    fn merge_prefers_existing_row_but_adopts_hardware() {
        let mut rows = BTreeMap::new();
        merge_row(&mut rows, "s", json!({"sequence": 2, "capturedAt": 10, "cpu": 1.0}));
        merge_row(&mut rows, "s", json!({"sequence": 2, "capturedAt": 10, "cpu": 9.0, "hardware": []}));
        let (_, row) = &rows[&("s".to_string(), 2)];
        assert_eq!(row["cpu"], json!(1.0));
        assert!(row.get("hardware").is_some());
        assert_eq!(row["recordingSession"], json!("s"));
    }

    #[test]
    fn gaps_are_per_session_and_never_cross_sessions() {
        let gaps = sequence_gaps(&[
            ("a".into(), 1, 100), ("a".into(), 4, 400), ("b".into(), 1, 500), ("b".into(), 2, 600),
        ]);
        assert_eq!(gaps.len(), 1);
        assert_eq!(gaps[0].missing_frames, Some(2));
        assert_eq!((gaps[0].start_at, gaps[0].end_at), (100, 400));
    }
}
