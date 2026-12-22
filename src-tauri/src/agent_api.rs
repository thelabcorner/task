//! Read-only, bounded agent projections of Task's EXISTING immutable monitor.
//! No collector, timer, process handle, scheduler, OS mutation or background work.
//! The caller must authenticate/authorize before reaching these functions.
use crate::monitor::{Monitor, ProcessRow, Snapshot};

fn compare_processes(sort: SortOrder, a: &ProcessRow, b: &ProcessRow) -> Ordering {
    match sort {
        SortOrder::CpuDesc => b.cpu_ready.cmp(&a.cpu_ready)
            .then_with(|| b.cpu.total_cmp(&a.cpu))
            .then_with(|| a.pid.cmp(&b.pid)),
        SortOrder::MemoryDesc => b.memory.cmp(&a.memory).then_with(|| a.pid.cmp(&b.pid)),
        SortOrder::NameAsc => a.name.to_lowercase().cmp(&b.name.to_lowercase())
            .then_with(|| a.pid.cmp(&b.pid)),
        SortOrder::PidAsc => a.pid.cmp(&b.pid),
    }
}
use serde::{Deserialize, Serialize};
use std::cmp::Ordering;
use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use std::time::{SystemTime, UNIX_EPOCH};

const DEFAULT_PAGE: usize = 25;
const MAX_PAGE: usize = 100;
const MAX_QUERY_CHARS: usize = 128;

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FindProcesses {
    #[serde(default)]
    pub query: String,
    #[serde(default)]
    pub sort: SortOrder,
    pub limit: Option<usize>,
    pub cursor: Option<String>,
    pub min_cpu: Option<f32>,
    pub min_memory_bytes: Option<u64>,
}

#[derive(Debug, Clone, Copy, Default, Deserialize, Serialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "snake_case")]
pub enum SortOrder {
    #[default]
    CpuDesc,
    MemoryDesc,
    NameAsc,
    PidAsc,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentProcess {
    pub pid: u32,
    pub creation_ticks: Option<String>,
    pub started_at: u64,
    pub name: String,
    pub cpu_percent: f32,
    pub cpu_ready: bool,
    pub private_working_set_bytes: u64,
    pub read_bytes_per_sec: u64,
    pub written_bytes_per_sec: u64,
    pub live_identity_available: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessPage {
    pub sequence: u64,
    pub captured_at: u64,
    pub snapshot_age_ms: u64,
    pub reduced_cadence: bool,
    pub cpu_sample_source: &'static str,
    pub total_matches: usize,
    pub returned: usize,
    pub rows: Vec<AgentProcess>,
    pub next_cursor: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentStatus {
    pub version: &'static str,
    pub sequence: u64,
    pub captured_at: u64,
    pub snapshot_age_ms: u64,
    pub reduced_cadence: bool,
    pub cpu_sample_source: &'static str,
    pub process_count: usize,
    pub cpu_percent: f32,
    pub system_cpu_ready: Option<bool>,
    pub system_cpu_source: &'static str,
    pub system_cpu_observation: Option<crate::monitor::CpuRateObservation>,
    pub system_cpu_window_aligned: Option<bool>,
    pub total_memory_bytes: u64,
    pub used_memory_bytes: u64,
    pub agent_mutations_available: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentApiError {
    pub code: &'static str,
    pub message: &'static str,
    pub retryable: bool,
}

fn bad(code: &'static str, message: &'static str, retryable: bool) -> AgentApiError {
    AgentApiError { code, message, retryable }
}

fn age_ms(captured_at: u64) -> u64 {
    (SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default()
        .as_millis().min(u64::MAX as u128) as u64)
        .saturating_sub(captured_at)
}

fn current_snapshot(monitor: &Monitor) -> Result<Snapshot, AgentApiError> {
    monitor.snapshot_since(0)
        .map_err(|_| bad("SOURCE_BUSY", "Task's native monitor is temporarily unavailable.", true))?
        .ok_or_else(|| bad("NOT_READY", "The native sampler has not published its first snapshot.", true))
}

pub fn status(monitor: &Monitor) -> Result<AgentStatus, AgentApiError> {
    let s = current_snapshot(monitor)?;
    Ok(AgentStatus {
        version: env!("CARGO_PKG_VERSION"),
        sequence: s.sequence,
        captured_at: s.captured_at,
        snapshot_age_ms: age_ms(s.captured_at),
        reduced_cadence: s.reduced_cadence,
        cpu_sample_source: s.cpu_sample_source,
        process_count: s.process_count,
        cpu_percent: s.cpu,
        system_cpu_ready: s.system_cpu_ready,
        system_cpu_source: s.system_cpu_source,
        system_cpu_observation: s.system_cpu_observation,
        system_cpu_window_aligned: s.system_cpu_window_aligned,
        total_memory_bytes: s.total_memory,
        used_memory_bytes: s.used_memory,
        agent_mutations_available: false,
    })
}

fn signature(input: &FindProcesses) -> u64 {
    let mut h = DefaultHasher::new();
    input.query.to_lowercase().hash(&mut h);
    input.sort.hash(&mut h);
    input.min_cpu.map(f32::to_bits).hash(&mut h);
    input.min_memory_bytes.hash(&mut h);
    h.finish()
}

fn parse_cursor(s: &str, sequence: u64, fingerprint: u64) -> Result<usize, AgentApiError> {
    if s.len() > 96 {
        return Err(bad("BAD_CURSOR", "Invalid continuation cursor.", false));
    }
    let mut parts = s.split(':');
    match (parts.next(), parts.next(), parts.next(), parts.next(), parts.next()) {
        (Some("v1"), Some(seq), Some(offset), Some(hash), None) => {
            let seq: u64 = seq.parse().map_err(|_| bad("BAD_CURSOR", "Invalid continuation cursor.", false))?;
            let offset: usize = offset.parse().map_err(|_| bad("BAD_CURSOR", "Invalid continuation cursor.", false))?;
            let hash: u64 = u64::from_str_radix(hash, 16).map_err(|_| bad("BAD_CURSOR", "Invalid continuation cursor.", false))?;
            if hash != fingerprint { return Err(bad("BAD_CURSOR", "Query parameters changed; restart pagination.", false)); }
            if seq != sequence { return Err(bad("STALE_CURSOR", "Native snapshot changed; restart pagination from the first page.", true)); }
            Ok(offset)
        }
        _ => Err(bad("BAD_CURSOR", "Invalid continuation cursor.", false))
    }
}

fn matches(row: &ProcessRow, needle: &str, request: &FindProcesses) -> bool {
    (needle.is_empty() || row.name.to_lowercase().contains(needle)
        || row.pid.to_string().contains(needle))
        && request.min_cpu.is_none_or(|min| row.cpu_ready && row.cpu >= min)
        && request.min_memory_bytes.is_none_or(|min| row.memory >= min)
}

pub fn find_processes(monitor: &Monitor, input: FindProcesses) -> Result<ProcessPage, AgentApiError> {
    let snapshot = current_snapshot(monitor)?;
    query_snapshot(&snapshot, input)
}

/// Pure path supports large synthetic adversarial fixtures without creating a sampler.
fn query_snapshot(s: &Snapshot, input: FindProcesses) -> Result<ProcessPage, AgentApiError> {
    if input.query.chars().count() > MAX_QUERY_CHARS || input.query.contains('\0') {
        return Err(bad("BAD_QUERY", "Search must be at most 128 characters and contain no NUL.", false));
    }
    if input.min_cpu.is_some_and(|value| !value.is_finite() || !(0.0..=100.0).contains(&value)) {
        return Err(bad("BAD_CPU_FILTER", "CPU threshold must be finite and between 0 and 100.", false));
    }
    let limit = input.limit.unwrap_or(DEFAULT_PAGE);
    if !(1..=MAX_PAGE).contains(&limit) {
        return Err(bad("BAD_LIMIT", "Page size must be between 1 and 100.", false));
    }
    let fingerprint = signature(&input);
    // Reject stale/mismatched cursors before scanning or ranking any rows.
    let start = match input.cursor.as_deref() {
        None => 0,
        Some(cursor) => parse_cursor(cursor, s.sequence, fingerprint)?,
    };
    let needle = input.query.to_lowercase();
    let mut matched: Vec<&ProcessRow> = s.rows.iter().filter(|r| matches(r, &needle, &input)).collect();
    if start > matched.len() {
        return Err(bad("BAD_CURSOR", "Cursor is beyond the matching result set.", false));
    }
    let end = start.saturating_add(limit).min(matched.len());
    // Sort the full roster for names, deep pages, and almost-sorted numeric
    // input. The standard library's adaptive sort exploits such input very
    // efficiently. Sampling at most 16 dispersed adjacent pairs avoids an
    // extra O(n) orderedness scan on every single shallow agent request.
    // The hint ONLY chooses an algorithm: both paths perform a complete,
    // correct comparison sort of the returned prefix.
    let likely_ordered = matches!(input.sort, SortOrder::PidAsc | SortOrder::MemoryDesc)
        && matched.len() >= 32
        && {
            let step = matched.len() / 16;
            let mut ascending=true;
            let mut descending=true;
            for i in 0..16 {
                let at=i*step;
                let order=compare_processes(input.sort,matched[at],matched[at+1]);
                ascending &= order!=Ordering::Greater;
                descending &= order!=Ordering::Less;
                if !ascending && !descending {break;}
            }
            ascending || descending
        };
    if input.sort==SortOrder::NameAsc || end>=matched.len()/2 || likely_ordered {
        matched.sort_unstable_by(|a,b| compare_processes(input.sort,a,b));
    } else if end < matched.len() {
        // Introselect partitions the first k rows in O(n) average time,
        // then only the k-row prefix needs O(k log k) comparison sorting.
        matched.select_nth_unstable_by(end, |a,b| compare_processes(input.sort,a,b));
        matched[..end].sort_unstable_by(|a,b| compare_processes(input.sort,a,b));
    } else {
        matched.sort_unstable_by(|a,b| compare_processes(input.sort,a,b));
    }
    let rows: Vec<AgentProcess> = matched[start..end].iter().map(|r| AgentProcess {
        pid: r.pid,
        creation_ticks: r.creation_ticks.as_deref().map(str::to_owned),
        started_at: r.started_at,
        name: r.name.to_string(),
        cpu_percent: r.cpu,
        cpu_ready: r.cpu_ready,
        private_working_set_bytes: r.memory,
        read_bytes_per_sec: r.read_bytes_per_sec,
        written_bytes_per_sec: r.written_bytes_per_sec,
        live_identity_available: r.creation_ticks.is_some(),
    }).collect();
    Ok(ProcessPage {
        sequence: s.sequence,
        captured_at: s.captured_at,
        snapshot_age_ms: age_ms(s.captured_at),
        reduced_cadence: s.reduced_cadence,
        cpu_sample_source: s.cpu_sample_source,
        total_matches: matched.len(),
        returned: rows.len(),
        rows,
        next_cursor: (end < matched.len()).then(|| format!("v1:{}:{}:{fingerprint:016x}", s.sequence, end)),
    })
}

/// Return one native-snapshot process record with the same fields as Task's UI.
/// Exact instance identity is mandatory when the caller wants to inspect an
/// identity it saw in an earlier generation. Never probes or opens a process.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct InspectProcess {
    pub pid: u32,
    pub expected_creation_ticks: Option<String>,
}
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessInspection {
    pub sequence: u64,
    pub captured_at: u64,
    pub snapshot_age_ms: u64,
    pub cpu_sample_source: &'static str,
    /// PID 0 is the Windows System Idle pseudo-process, not a user task.
    pub system_idle_pseudo_process: bool,
    pub row: ProcessRow,
}
pub fn inspect_process(monitor: &Monitor, input: InspectProcess) -> Result<ProcessInspection, AgentApiError> {
    let snapshot=current_snapshot(monitor)?;
    inspect_snapshot(&snapshot,input)
}
fn inspect_snapshot(snapshot: &Snapshot, input: InspectProcess) -> Result<ProcessInspection, AgentApiError> {
    let row=snapshot.rows.iter().find(|row|row.pid == input.pid)
        .ok_or_else(||bad("PROCESS_NOT_FOUND","Process is no longer present in the latest native snapshot.",true))?;
    if let Some(expected) = input.expected_creation_ticks.as_deref() {
        if expected.is_empty() || expected.len()>20 || !expected.bytes().all(|b|b.is_ascii_digit()) {
            return Err(bad("BAD_IDENTITY","Expected creationTicks must be the original exact decimal string.",false));
        }
        if row.creation_ticks.as_deref()!=Some(expected) {
            return Err(bad("STALE_IDENTITY","PID refers to a different or unidentifiable process instance.",true));
        }
    }
    Ok(ProcessInspection {
        sequence:snapshot.sequence,
        captured_at:snapshot.captured_at,
        snapshot_age_ms:age_ms(snapshot.captured_at),
        cpu_sample_source:snapshot.cpu_sample_source,
        system_idle_pseudo_process:input.pid==0,
        row:row.clone(),
    })
}

/// Bounded read of the existing five-minute in-memory Flight Recorder ring.
/// Historical process references are explicitly not live action targets.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all="camelCase", deny_unknown_fields)]
pub struct RecentHistoryQuery {
    pub since_sequence: Option<u64>,
    pub limit: Option<usize>,
    pub top_n: Option<usize>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all="camelCase")]
pub struct HistoricalLeader {
    pub pid: u32,
    pub creation_ticks: Option<String>,
    pub name: String,
    pub cpu_percent: f32,
    pub memory_bytes: u64,
    pub io_bytes_per_sec: u64,
    pub historical_only: bool,
}
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all="camelCase")]
pub struct HistoricalSummary {
    pub sequence: u64,
    pub captured_at: u64,
    pub captured_mono_ms: u64,
    pub duration_ms: u64,
    pub cpu_percent: f32,
    pub system_cpu_ready: Option<bool>,
    pub system_cpu_source: Option<&'static str>,
    pub system_cpu_observation: Option<crate::monitor::CpuRateObservation>,
    pub system_cpu_window_aligned: Option<bool>,
    pub cpu_utility_percent: Option<f32>,
    #[serde(skip_serializing_if="Option::is_none")]
    pub cpu_utility_observation: Option<crate::monitor::CpuUtilityObservation>,
    pub memory_kind: &'static str,
    pub used_memory_bytes: u64,
    pub process_count: usize,
    pub total_io_bytes_per_sec: u64,
    pub reduced_cadence: bool,
    pub top_cpu: Vec<HistoricalLeader>,
    pub evidence: Vec<crate::monitor_history::HistoricalEvidence>,
}
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all="camelCase")]
pub struct HistoryPage {
    pub source: &'static str,
    pub recorder: crate::monitor_history::RecorderHealth,
    pub since_sequence: u64,
    pub latest_sequence: Option<u64>,
    pub frames: Vec<HistoricalSummary>,
}

fn historical_summary(frame: crate::monitor_history::HistoryFrame, top_n: usize) -> HistoricalSummary {
    let top_cpu=frame.top_cpu.iter().take(top_n).map(|p|HistoricalLeader {
        pid:p.pid,
        creation_ticks:p.creation_ticks.as_deref().map(str::to_owned),
        name:p.name.to_string(),
        cpu_percent:p.cpu,
        memory_bytes:p.memory,
        io_bytes_per_sec:p.io_bytes_per_sec,
        historical_only:true,
    }).collect();
    HistoricalSummary {
        sequence:frame.sequence,
        captured_at:frame.captured_at,
        captured_mono_ms:frame.captured_mono_ms,
        duration_ms:frame.duration_ms,
        cpu_percent:frame.cpu,
        system_cpu_ready:frame.system_cpu_ready,
        system_cpu_source:frame.system_cpu_source,
        system_cpu_observation:frame.system_cpu_observation,
        system_cpu_window_aligned:frame.system_cpu_window_aligned,
        cpu_utility_percent:frame.cpu_utility_percent,
        // Preserve the PDH source identity on the wire. Legacy history frames
        // have None and serialize without inventing an observation time.
        cpu_utility_observation:frame.cpu_utility_observation,
        memory_kind:frame.memory_kind,
        used_memory_bytes:frame.used_memory,
        process_count:frame.process_count,
        total_io_bytes_per_sec:frame.total_io_bytes_per_sec,
        reduced_cadence:frame.reduced_cadence,
        top_cpu,
        // Restrict historical evidence payload; full GUI recorder remains unchanged.
        evidence:frame.evidence.into_iter().take(4).collect(),
    }
}

pub fn recent_history(monitor: &Monitor, input: RecentHistoryQuery) -> Result<HistoryPage, AgentApiError> {
    let limit = input.limit.unwrap_or(12);
    let top_n = input.top_n.unwrap_or(3);
    if !(1..=40).contains(&limit) || !(1..=5).contains(&top_n) {
        return Err(bad("BAD_LIMIT", "History limit must be 1-40 frames and topN must be 1-5.",false));
    }
    let since = input.since_sequence.unwrap_or(0);
    let recorder=monitor.recorder_health().map_err(|_|bad("RECORDER_BUSY","Recorder state temporarily unavailable.",true))?;
    let frames=monitor.history_since(since,limit)
        .map_err(|_|bad("RECORDER_BUSY","Recorder history temporarily unavailable.",true))?
        .into_iter().map(|f|historical_summary(f,top_n)).collect();
    Ok(HistoryPage {
        source:"Task in-memory history ring (not disk archive)",
        latest_sequence:recorder.newest_sequence,
        recorder,
        since_sequence:since,
        frames,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;
    fn fixture(n: u32) -> Snapshot {
        let mut s = Snapshot::empty();
        s.sequence = 49;
        s.rows = (0..n).map(|i| ProcessRow {
            pid: i + 10, parent_pid: Some(4), started_at: 100,
            creation_ticks: Some(format!("{}", 100000000000000000_u64 + i as u64).into()),
            name: format!("proc_{i:05}").into(), executable: None,
            cpu: (i % 100) as f32, cpu_ready: true, cycle_cpu: None, cpu_time_ms: Some(1500),
            memory: i as u64 * 4096, working_set: None, virtual_memory: 0,
            read_bytes_per_sec: 0, written_bytes_per_sec: 0,
            read_bytes_total: 0, written_bytes_total: 0, thread_count: None,
            handle_count: None, base_priority: None, session_id: None,
            page_faults: None, peak_working_set: None, peak_virtual_memory: None,
        }).collect::<Vec<_>>().into();
        s.process_count = n as usize;
        s
    }

    #[test]
    fn bounded_large_roster_and_exact_identity() {
        let s = fixture(20_000);
        let first = query_snapshot(&s, FindProcesses::default()).unwrap();
        assert_eq!(first.returned, 25);
        assert_eq!(first.total_matches, 20_000);
        assert_eq!(first.rows[0].pid, 109);
        assert_eq!(first.rows[0].creation_ticks.as_deref(), Some("100000000000000099"));
        assert!(serde_json::to_vec(&first).unwrap().len() < 16_384);
        let second = query_snapshot(&s, FindProcesses {
            cursor: first.next_cursor, ..FindProcesses::default()
        }).unwrap();
        assert_eq!(second.returned, 25);
        assert_ne!(first.rows[0].pid, second.rows[0].pid);
    }

    #[test]
    fn partial_ranking_matches_full_sort_across_all_orders_filters_and_offsets() {
        let mut s = fixture(20_000);
        let mut rows = s.rows.to_vec();
        for (i, row) in rows.iter_mut().enumerate() {
            if i % 11 == 0 {
                row.cpu_ready = false;
            }
            if i % 13 == 0 {
                row.name = if i % 2 == 0 { "ALPHA" } else { "alpha" }.into();
            }
        }
        s.rows = rows.into();
        for sort in [SortOrder::CpuDesc, SortOrder::MemoryDesc, SortOrder::NameAsc, SortOrder::PidAsc] {
            for (query, min_cpu, min_memory_bytes) in [
                ("", None, None),
                ("proc_", None, None),
                ("alpha", None, None),
                ("", Some(60.0), Some(4096 * 500)),
            ] {
                let input = FindProcesses {
                    query: query.into(), sort, min_cpu, min_memory_bytes,
                    limit: Some(37), cursor: None,
                };
                // Independent full-sort reference, including every matching
                // row and exactly the public sort semantics.
                let needle = query.to_lowercase();
                let mut expected: Vec<&ProcessRow> = s.rows.iter()
                    .filter(|row| matches(row, &needle, &input)).collect();
                expected.sort_unstable_by(|a, b| compare_processes(sort, a, b));
                for start in [0, 1, 36, 37, 100, expected.len() / 2,
                    expected.len().saturating_sub(1), expected.len()] {
                    let cursor = (start > 0).then(|| format!(
                        "v1:{}:{}:{:016x}", s.sequence, start, signature(&input)
                    ));
                    let actual = query_snapshot(&s, FindProcesses {
                        cursor, ..input.clone()
                    }).unwrap();
                    let end = (start + 37).min(expected.len());
                    assert_eq!(actual.total_matches, expected.len());
                    assert_eq!(
                        actual.rows.iter().map(|row| row.pid).collect::<Vec<_>>(),
                        expected[start..end].iter().map(|row| row.pid).collect::<Vec<_>>(),
                        "{sort:?}, {query:?}, page offset {start}"
                    );
                    assert_eq!(actual.next_cursor.is_some(), end < expected.len());
                }
            }
        }
    }

    #[test]
    fn reordered_and_reversed_rosters_keep_exact_pagination_for_all_sorts() {
        let source=fixture(20_000);
        for layout in ["shuffled","reversed"] {
            let mut s=source.clone();
            s.rows=(0..20_000).map(|i|source.rows[match layout {
                "shuffled"=>(i*10007)%20_000,
                _=>19_999-i,
            }].clone()).collect::<Vec<_>>().into();
            for sort in [SortOrder::CpuDesc,SortOrder::MemoryDesc,SortOrder::NameAsc,SortOrder::PidAsc] {
                let request=FindProcesses{sort,limit:Some(25),..FindProcesses::default()};
                let mut reference=s.rows.iter().collect::<Vec<_>>();
                reference.sort_unstable_by(|a,b|compare_processes(sort,a,b));
                for start in [0,25,250,5_000,19_975] {
                    let cursor=(start!=0).then(||format!(
                        "v1:{}:{}:{:016x}",s.sequence,start,signature(&request)));
                    let page=query_snapshot(&s,FindProcesses{cursor,..request.clone()}).unwrap();
                    assert_eq!(page.rows.iter().map(|r|r.pid).collect::<Vec<_>>(),
                        reference[start..start+25].iter().map(|r|r.pid).collect::<Vec<_>>(),
                        "{layout} {sort:?} {start}");
                }
            }
        }
    }

    #[test]
    #[ignore = "Run explicitly to compare full end-to-end queries at 20k rows"]
    fn benchmark_partial_page_against_full_sort() {
        use std::hint::black_box;
        use std::time::Instant;
        let ordered=fixture(20_000);
        let mut shuffled=ordered.clone();
        shuffled.rows=(0..20_000).map(|i|
            ordered.rows[(i*10007)%20_000].clone()).collect::<Vec<_>>().into();
        for (label,s) in [("ordered",&ordered),("shuffled",&shuffled)] {
            for sort in [SortOrder::CpuDesc, SortOrder::MemoryDesc, SortOrder::NameAsc, SortOrder::PidAsc] {
                let input = FindProcesses { sort, ..FindProcesses::default() };
                let mut full = Vec::new();
                let mut partial = Vec::new();
                for _ in 0..30 {
                    let start = Instant::now();
                    let mut rows: Vec<_> = s.rows.iter().filter(|r| matches(r,"",&input)).collect();
                    rows.sort_unstable_by(|a,b| compare_processes(sort,a,b));
                    let page:Vec<_>=rows.iter().take(25).map(|r| AgentProcess {
                        pid:r.pid,creation_ticks:r.creation_ticks.as_deref().map(str::to_owned),
                        started_at:r.started_at,name:r.name.to_string(),
                        cpu_percent:r.cpu,cpu_ready:r.cpu_ready,
                        private_working_set_bytes:r.memory,
                        read_bytes_per_sec:r.read_bytes_per_sec,
                        written_bytes_per_sec:r.written_bytes_per_sec,
                        live_identity_available:r.creation_ticks.is_some(),
                    }).collect();
                    black_box(page);
                    full.push(start.elapsed().as_micros());
                    let start = Instant::now();
                    black_box(query_snapshot(s, input.clone()).unwrap());
                    partial.push(start.elapsed().as_micros());
                }
                full.sort_unstable();
                partial.sort_unstable();
                println!("{label} {sort:?}: full-query baseline p50={}us p95={}us; optimized full-query p50={}us p95={}us",
                    full[15], full[28], partial[15], partial[28]);
            }
        }
    }

    #[test]
    fn cursor_is_bound_to_generation_and_query() {
        let s = fixture(200);
        let first = query_snapshot(&s, FindProcesses::default()).unwrap();
        let cursor = first.next_cursor.unwrap();
        assert_eq!(query_snapshot(&s, FindProcesses {
            query: "proc".into(), cursor: Some(cursor.clone()), ..FindProcesses::default()
        }).unwrap_err().code, "BAD_CURSOR");
        let mut newer = s.clone();
        newer.sequence = 50;
        assert_eq!(query_snapshot(&newer, FindProcesses {
            cursor: Some(cursor), ..FindProcesses::default()
        }).unwrap_err().code, "STALE_CURSOR");
    }

    #[test]
    fn rejects_unbounded_and_nan_filters() {
        let s = fixture(1);
        assert_eq!(query_snapshot(&s, FindProcesses {
            limit: Some(101), ..FindProcesses::default()
        }).unwrap_err().code, "BAD_LIMIT");
        assert_eq!(query_snapshot(&s, FindProcesses {
            min_cpu: Some(f32::NAN), ..FindProcesses::default()
        }).unwrap_err().code, "BAD_CPU_FILTER");
    }

    #[test]
    fn filters_stay_deterministic() {
        let s = fixture(250);
        let page = query_snapshot(&s, FindProcesses {
            query: "proc_0001".into(), sort: SortOrder::PidAsc,
            limit: Some(100), ..FindProcesses::default()
        }).unwrap();
        assert_eq!(page.total_matches, 10);
        assert!(page.rows.iter().all(|p| p.name.starts_with("proc_0001")));
    }

    #[test]
    fn sort_does_not_present_not_ready_cpu_as_high_confidence() {
        let mut s = fixture(2);
        let mut rows: Vec<_> = s.rows.iter().cloned().collect();
        rows[1].cpu_ready = false;
        rows[1].cpu = 99.0;
        s.rows = Arc::from(rows);
        assert_eq!(query_snapshot(&s, FindProcesses::default()).unwrap().rows[0].pid, 10);
    }
    #[test]
    fn exact_inspection_preserves_full_precision_identity_and_native_row() {
        let s=fixture(3);
        let result=inspect_snapshot(&s,InspectProcess {
            pid:11,expected_creation_ticks:Some("100000000000000001".into()),
        }).unwrap();
        assert_eq!(result.row.pid,11);
        assert_eq!(result.row.memory,4096);
        assert_eq!(result.row.creation_ticks.as_deref(),Some("100000000000000001"));
        assert_eq!(result.sequence,49);
    }
    #[test]
    fn stale_process_identity_cannot_resolve_reused_pid() {
        let s=fixture(3);
        assert_eq!(inspect_snapshot(&s,InspectProcess {
            pid:11,expected_creation_ticks:Some("100000000000000002".into()),
        }).unwrap_err().code,"STALE_IDENTITY");
        assert_eq!(inspect_snapshot(&s,InspectProcess {
            pid:999,expected_creation_ticks:None,
        }).unwrap_err().code,"PROCESS_NOT_FOUND");
        assert_eq!(inspect_snapshot(&s,InspectProcess {
            pid:11,expected_creation_ticks:Some("not-a-token".into()),
        }).unwrap_err().code,"BAD_IDENTITY");
    }
    #[test]
    fn system_idle_pid_zero_is_readable_but_explicitly_marked_pseudo_process() {
        let mut s=fixture(1);
        let mut rows=s.rows.to_vec();
        rows[0].pid=0;
        rows[0].creation_ticks=None;
        s.rows=rows.into();
        let info=inspect_snapshot(&s,InspectProcess {
            pid:0,expected_creation_ticks:None,
        }).unwrap();
        assert!(info.system_idle_pseudo_process);
        assert_eq!(info.row.pid,0);
        assert!(info.row.creation_ticks.is_none());
    }
    #[test]
    fn recent_history_summary_preserves_utility_observation_and_boosted_value() {
        let mut snapshot=fixture(1);
        snapshot.sequence=50;
        snapshot.captured_at=1_790_000_002_000;
        snapshot.cpu_utility_percent=Some(142.5);
        snapshot.cpu_utility_observation=Some(crate::monitor::CpuUtilityObservation {
            observed_at:1_790_000_001_123,
            observed_mono_ms:98_765,
            interval_ms:900,
        });
        let mut ring=crate::monitor_history::HistoryRing::default();
        ring.push(&snapshot);
        let frame=ring.since(0,1).remove(0);
        let summary=historical_summary(frame,3);
        assert_eq!(summary.cpu_utility_percent,Some(142.5));
        let observation=summary.cpu_utility_observation.unwrap();
        assert_eq!(observation.observed_at,1_790_000_001_123);
        assert_eq!(observation.observed_mono_ms,98_765);
        assert_eq!(observation.interval_ms,900);
        let json=serde_json::to_string(&summary).unwrap();
        assert!(json.contains(r#""cpuUtilityPercent":142.5"#),"{json}");
        assert!(json.contains(
            r#""cpuUtilityObservation":{"observedAt":1790000001123,"observedMonoMs":98765,"intervalMs":900}"#
        ),"{json}");
    }
    #[test]
    fn recent_history_summary_marks_legacy_utility_observation_unknown() {
        let mut snapshot=fixture(1);
        snapshot.sequence=51;
        snapshot.cpu_utility_percent=Some(0.0);
        snapshot.cpu_utility_observation=None;
        let mut ring=crate::monitor_history::HistoryRing::default();
        ring.push(&snapshot);
        let frame=ring.since(0,1).remove(0);
        let summary=historical_summary(frame,3);
        assert_eq!(summary.cpu_utility_percent,Some(0.0));
        assert!(summary.cpu_utility_observation.is_none());
        let json=serde_json::to_string(&summary).unwrap();
        assert!(json.contains(r#""cpuUtilityPercent":0.0"#),"{json}");
        assert!(!json.contains("cpuUtilityObservation"),"{json}");
    }
}
