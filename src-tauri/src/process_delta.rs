//! Lossless, generation-checked, metadata-free process metric updates.
//! A delta is legal only from exactly the prior *published* native snapshot.
//! All other cursors receive an ordinary full snapshot for safe resynchronization.
use crate::monitor::{ProcessRow, Snapshot};
use serde::Serialize;
use serde::ser::{SerializeSeq, Serializer};
use std::collections::HashMap;
use std::sync::Arc;

/// Sparse wire record [pid, field-mask, ...changed-values]. Bit positions and
/// field types must match the ordered decoder in src/lib/process-delta.ts.
/// Untagged serde variants emit scalar JSON with no per-value heap allocation.
#[derive(Debug, Serialize)]
#[serde(untagged)]
pub enum MetricValue {
    Float(f32),
    Bool(bool),
    Unsigned(u64),
    Signed(i32),
    Null,
}
impl From<f32> for MetricValue {
    fn from(v: f32) -> Self {
        Self::Float(v)
    }
}
impl From<bool> for MetricValue {
    fn from(v: bool) -> Self {
        Self::Bool(v)
    }
}
impl From<u32> for MetricValue {
    fn from(v: u32) -> Self {
        Self::Unsigned(u64::from(v))
    }
}
impl From<u64> for MetricValue {
    fn from(v: u64) -> Self {
        Self::Unsigned(v)
    }
}
impl From<i32> for MetricValue {
    fn from(v: i32) -> Self {
        Self::Signed(v)
    }
}
impl<T: Into<MetricValue>> From<Option<T>> for MetricValue {
    fn from(v: Option<T>) -> Self {
        v.map(Into::into).unwrap_or(Self::Null)
    }
}

#[derive(Debug)]
pub struct ProcessMetrics(pub u32, pub u32, pub Vec<MetricValue>);
impl Serialize for ProcessMetrics {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        // Flatten values directly into one JSON array, instead of constructing
        // a second nested JS array per changed process on every frontend poll.
        let mut seq = serializer.serialize_seq(Some(2 + self.2.len()))?;
        seq.serialize_element(&self.0)?;
        seq.serialize_element(&self.1)?;
        for value in &self.2 {
            seq.serialize_element(value)?;
        }
        seq.end()
    }
}
impl ProcessMetrics {
    fn changed(prior: &ProcessRow, next: &ProcessRow) -> Option<Self> {
        let mut mask = 0_u32;
        // Most processes have no changed metrics on a given generation.
        // Vec::new is allocation-free; allocate only on the first change.
        let mut values = Vec::new();
        macro_rules! changed {
            ($bit:expr, $field:ident) => {
                if prior.$field != next.$field {
                    mask |= 1 << $bit;
                    if values.capacity() == 0 {
                        values.reserve(8);
                    }
                    values.push(MetricValue::from(next.$field));
                }
            };
        }
        changed!(0, cpu);
        changed!(1, cpu_ready);
        changed!(2, cycle_cpu);
        changed!(3, memory);
        changed!(4, working_set);
        changed!(5, virtual_memory);
        changed!(6, read_bytes_per_sec);
        changed!(7, written_bytes_per_sec);
        changed!(8, read_bytes_total);
        changed!(9, written_bytes_total);
        changed!(10, thread_count);
        changed!(11, handle_count);
        changed!(12, base_priority);
        changed!(13, session_id);
        changed!(14, page_faults);
        changed!(15, peak_working_set);
        changed!(16, peak_virtual_memory);
        changed!(17, cpu_time_ms);
        (mask != 0).then_some(Self(next.pid, mask, values))
    }
}

/// Header is exactly the original Snapshot JSON, with its rows emptied.
/// The client replaces rows after applying the verified metric changes.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessDelta {
    pub schema_version: u8,
    pub base_sequence: u64,
    pub snapshot: Snapshot,
    pub updated: Vec<ProcessMetrics>,
    pub added: Vec<ProcessRow>,
    pub removed: Vec<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub order: Option<Vec<u32>>,
}
#[derive(Serialize)]
#[serde(tag = "kind", content = "data", rename_all = "lowercase")]
pub enum ProcessEnvelope {
    Full(Snapshot),
    Delta(ProcessDelta),
}
fn same_identity(a: &ProcessRow, b: &ProcessRow) -> bool {
    a.pid == b.pid
        && a.parent_pid == b.parent_pid
        && a.started_at == b.started_at
        && a.creation_ticks == b.creation_ticks
        && a.name == b.name
        && a.executable == b.executable
}
pub fn build(previous: &Snapshot, next: &Snapshot) -> ProcessDelta {
    let mut old = HashMap::with_capacity(previous.rows.len());
    for row in previous.rows.iter() {
        old.insert(row.pid, row);
    }
    let mut updated = Vec::new();
    let mut added = Vec::new();
    // Order must match the authoritative native snapshot. Do not assume the
    // kernel enumerates processes in a stable PID or creation-time order.
    for row in next.rows.iter() {
        // Matched PIDs leave this index, so remaining keys are terminations.
        // Avoid constructing another O(P) HashSet for every IPC request.
        match old.remove(&row.pid) {
            Some(prior) if same_identity(prior, row) => {
                if let Some(change) = ProcessMetrics::changed(prior, row) {
                    updated.push(change);
                }
            }
            _ => added.push(row.clone()),
        }
    }
    let removed: Vec<u32> = old.keys().copied().collect();
    let stable_order = removed.is_empty()
        && added.is_empty()
        && previous.rows.len() == next.rows.len()
        && previous
            .rows
            .iter()
            .zip(next.rows.iter())
            .all(|(a, b)| a.pid == b.pid);
    let order = if stable_order {
        None
    } else {
        Some(next.rows.iter().map(|p| p.pid).collect())
    };
    let mut header = next.clone();
    header.rows = Arc::from([]);
    ProcessDelta {
        schema_version: 3,
        base_sequence: previous.sequence,
        snapshot: header,
        updated,
        added,
        removed,
        order,
    }
}
/// Match the exact client-observed baseline even when native generations were
/// skipped. Recycled PIDs are checked by exact creation-time identity.
pub fn envelope(
    requested: u64,
    prior: Option<&Snapshot>,
    latest: &Snapshot,
) -> Option<ProcessEnvelope> {
    if latest.sequence == 0 || latest.sequence == requested {
        return None;
    }
    if let Some(prior) = prior
        && prior.sequence == requested
        && latest.sequence > requested
        && prior.sequence > 0
        && prior.cpu_sample_source == latest.cpu_sample_source
    {
        return Some(ProcessEnvelope::Delta(build(prior, latest)));
    }
    Some(ProcessEnvelope::Full(latest.clone()))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn row(pid: u32, ticks: &str, cpu: f32) -> ProcessRow {
        ProcessRow {
            pid,
            parent_pid: None,
            started_at: 1700000000,
            creation_ticks: Some(Arc::<str>::from(ticks)),
            name: Arc::<str>::from("editor.exe"),
            executable: Some(Arc::<str>::from("C:\\editor.exe")),
            cpu,
            cpu_ready: true,
            cycle_cpu: None,
            cpu_time_ms: Some(13_500),
            memory: 4000,
            working_set: Some(4100),
            virtual_memory: 10000,
            read_bytes_per_sec: 700,
            written_bytes_per_sec: 300,
            read_bytes_total: 70_000,
            written_bytes_total: 30_000,
            thread_count: Some(4),
            handle_count: Some(70),
            base_priority: Some(8),
            session_id: Some(1),
            page_faults: Some(5),
            peak_working_set: Some(6000),
            peak_virtual_memory: Some(15000),
        }
    }
    fn snap(seq: u64, rows: Vec<ProcessRow>) -> Snapshot {
        Snapshot {
            sequence: seq,
            rows: rows.into(),
            ..Snapshot::empty()
        }
    }
    #[test]
    fn skips_native_generations_but_requires_exact_client_baseline() {
        let before = snap(9, vec![row(40, "123", 0.0)]);
        let next = snap(11, vec![row(40, "123", 2.0)]);
        assert!(matches!(
            envelope(9, Some(&before), &next),
            Some(ProcessEnvelope::Delta(_))
        ));
        assert!(matches!(
            envelope(8, Some(&before), &next),
            Some(ProcessEnvelope::Full(_))
        ));
        assert!(envelope(11, Some(&before), &next).is_none());
        assert!(matches!(
            envelope(0, None, &next),
            Some(ProcessEnvelope::Full(_))
        ));
    }
    #[test]
    fn source_transition_requires_full_snapshot_even_with_exact_cursor() {
        let mut before = snap(42, vec![row(40, "123", 1.0)]);
        before.cpu_sample_source = "nt-kernel";
        let mut next = snap(43, vec![row(40, "123", 0.0)]);
        next.cpu_sample_source = "sysinfo";
        assert!(matches!(envelope(42, Some(&before), &next), Some(ProcessEnvelope::Full(_))));
    }
    #[test]
    fn exact_pid_reuse_replaces_identity_and_reorders_rows() {
        let previous = snap(1, vec![row(40, "123", 1.0), row(45, "456", 3.0)]);
        let latest = snap(2, vec![row(45, "456", 4.0), row(40, "124", 2.0)]);
        let ProcessEnvelope::Delta(delta) = envelope(1, Some(&previous), &latest).unwrap() else {
            panic!("delta expected")
        };
        assert_eq!(delta.added.len(), 1);
        assert_eq!(delta.added[0].creation_ticks.as_deref(), Some("124"));
        assert_eq!(delta.updated.len(), 1);
        assert_eq!(delta.order, Some(vec![45, 40]));
        assert_eq!(delta.base_sequence, 1);
        let json = serde_json::to_value(&delta).unwrap();
        assert_eq!(json["schemaVersion"], 3);
        assert!(json["updated"][0].is_array());
        assert_eq!(json["updated"][0][0], 45);
        assert!(json["updated"][0][1].as_u64().unwrap() & 1 != 0);
        assert_eq!(json["updated"][0][2], serde_json::json!(4.0));
        assert_eq!(json["snapshot"]["rows"], serde_json::json!([]));
    }
    #[test]
    fn cumulative_cpu_time_updates_as_an_optional_sparse_field() {
        let source = row(42, "123", 2.0);
        let mut next = source.clone();
        next.cpu_time_ms = Some(3_600_050);
        let packet = build(&snap(1, vec![source]), &snap(2, vec![next]));
        assert_eq!(packet.updated.len(), 1);
        let json = serde_json::to_value(packet).unwrap();
        assert_eq!(json["updated"][0][1], 1 << 17);
        assert_eq!(json["updated"][0][2], 3_600_050);
    }
    #[test]
    fn unchanged_rows_are_not_retransmitted_and_all_optional_metrics_clear() {
        let previous = snap(1, vec![row(44, "123", 0.0)]);
        let mut modified = row(44, "123", 0.0);
        modified.working_set = None;
        modified.handle_count = None;
        modified.cycle_cpu = Some(8.5);
        let latest = snap(2, vec![modified]);
        let result = build(&previous, &latest);
        assert!(result.added.is_empty());
        assert!(result.removed.is_empty());
        assert!(result.order.is_none());
        let json = serde_json::to_value(result).unwrap();
        assert_eq!(
            json["updated"][0][1],
            serde_json::json!((1 << 2) | (1 << 4) | (1 << 11))
        );
        assert_eq!(json["updated"][0].as_array().unwrap().len(), 5);
        assert_eq!(json["updated"][0][2], serde_json::json!(8.5));
        assert_eq!(json["updated"][0][3], serde_json::Value::Null);
        assert_eq!(json["updated"][0][4], serde_json::Value::Null);
    }

    #[test]
    fn sparse_field_mask_roundtrips_every_metric_and_omits_unchanged_rows() {
        let source = row(41, "133700000000000001", 0.0);
        let mut changed = source.clone();
        changed.cpu = 3.25;
        changed.cpu_ready = false;
        changed.cycle_cpu = Some(5.5);
        changed.memory = 10_000;
        changed.working_set = None;
        changed.virtual_memory = 20_000;
        changed.read_bytes_per_sec = 250;
        changed.written_bytes_per_sec = 360;
        changed.read_bytes_total = 80_000;
        changed.written_bytes_total = 40_000;
        changed.thread_count = None;
        changed.handle_count = None;
        changed.base_priority = None;
        changed.session_id = None;
        changed.page_faults = None;
        changed.peak_working_set = None;
        changed.peak_virtual_memory = None;
        let first = snap(1, vec![source.clone(), row(42, "133700000000000002", 0.0)]);
        let second = snap(5, vec![changed, row(42, "133700000000000002", 0.0)]);
        let packet = build(&first, &second);
        assert_eq!(packet.updated.len(), 1);
        let value = serde_json::to_value(packet).unwrap();
        assert_eq!(value["updated"][0][0], 41);
        assert_eq!(value["updated"][0][1], (1 << 17) - 1);
        let wire = value["updated"][0].as_array().unwrap();
        assert_eq!(wire.len(), 19);
        assert_eq!(wire[2], serde_json::json!(3.25));
        assert_eq!(wire[3], serde_json::json!(false));
        assert_eq!(wire[4], serde_json::json!(5.5));
        assert_eq!(wire[6], serde_json::Value::Null);
        assert_eq!(wire[18], serde_json::Value::Null);
    }

    #[test]
    #[ignore = "explicit comparative wire-size and delta-build benchmark"]
    fn benchmark_delta_wire_size() {
        for count in [1_000, 5_000, 20_000] {
            let mut before_rows = Vec::with_capacity(count);
            let mut after_rows = Vec::with_capacity(count);
            for n in 0..count {
                let mut process = row((n + 100) as u32, "133712345678901234", 0.5);
                process.name = format!("sample_editor_process_{n}.exe").into();
                process.executable = Some(
                    format!("C:\\Program Files\\Synthetic\\sample_editor_process_{n}.exe").into(),
                );
                let mut updated = process.clone();
                updated.cpu = 1.5 + (n % 15) as f32;
                updated.memory += n as u64;
                updated.read_bytes_total += 1000;
                before_rows.push(process);
                after_rows.push(updated);
            }
            let before = snap(22, before_rows);
            let after = snap(23, after_rows);
            let started = std::time::Instant::now();
            let delta = build(&before, &after);
            let build_us = started.elapsed().as_micros();
            let delta_bytes = serde_json::to_vec(&ProcessEnvelope::Delta(delta))
                .unwrap()
                .len();
            let full_bytes = serde_json::to_vec(&ProcessEnvelope::Full(after))
                .unwrap()
                .len();
            let reduction = 100.0 * (1.0 - delta_bytes as f64 / full_bytes as f64);
            eprintln!(
                "process_delta count={count} full={full_bytes} delta={delta_bytes} saved={reduction:.2}% build_us={build_us}"
            );
            assert!(delta_bytes < full_bytes);
        }
    }
}
