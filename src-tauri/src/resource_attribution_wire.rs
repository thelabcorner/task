//! Version 1 compact, self-contained attribution IPC. No archive/schema change.
//!
//! TAC1 | u32 metadata byte length | UTF-8 JSON metadata | packed samples.
//! Each 16-byte sample: u32 dictionary index (bit 31 = CPU ready), f32
//! CPU, u64 memory bytes, all little-endian. The dictionary retains original
//! exact IDs and FILETIME strings. No rounding, sampling or lossy compression.
use crate::resource_attribution::{
    AttributionFrame, AttributionResponse, ProcessIdentity, SyncedAttributionResponse,
};
use serde::Serialize;
use std::collections::HashMap;

const MAX_WIRE_BYTES: usize = 64 * 1024 * 1024;
const MAX_SAFE_INTEGER: u64 = (1_u64 << 53) - 1;
const READY_BIT: u32 = 1 << 31;
const ROW_BYTES: usize = 16;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FrameHeader<'a> {
    sequence: u64,
    captured_at: u64,
    captured_mono_ms: u64,
    sample_interval_ms: u64,
    total_cpu: f32,
    used_memory: u64,
    total_memory: u64,
    cpu_source: &'a str,
    system_cpu_source: &'a str,
    memory_kind: &'a str,
    reduced_cadence: bool,
    row_count: usize,
}

impl<'a> From<&'a AttributionFrame> for FrameHeader<'a> {
    fn from(f: &'a AttributionFrame) -> Self {
        Self {
            sequence: f.sequence,
            captured_at: f.captured_at,
            captured_mono_ms: f.captured_mono_ms,
            sample_interval_ms: f.sample_interval_ms,
            total_cpu: f.total_cpu,
            used_memory: f.used_memory,
            total_memory: f.total_memory,
            cpu_source: f.cpu_source,
            system_cpu_source: f.system_cpu_source,
            memory_kind: f.memory_kind,
            reduced_cadence: f.reduced_cadence,
            row_count: f.processes.len(),
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Header<'a> {
    frames: Vec<FrameHeader<'a>>,
    identities: &'a [ProcessIdentity],
    dropped_history: u64,
    truncated: bool,
}

/// TAC2 uses the immutable 31-bit recorder identity ID directly in each row,
/// retaining the high bit for readiness. Unlike TAC1 there is no per-packet
/// dictionary-index table. Only new metadata since the client's acknowledged
/// store-local watermark is serialized. The first packet always supplies all
/// retained identities; a recorder restart supplies a different OS GUID.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SyncedHeader<'a> {
    frames: Vec<FrameHeader<'a>>,
    identities: &'a [ProcessIdentity],
    dropped_history: u64,
    truncated: bool,
    epoch: &'a str,
    known_through: u64,
    reset: bool,
}

pub fn encode_synced(response: &SyncedAttributionResponse) -> Result<Vec<u8>, String> {
    if response.use_legacy_wire {
        return encode(&response.packet);
    }
    let packet = &response.packet;
    if packet.frames.len() > 360
        || packet.identities.len() > 250_000
        || response.known_through > u64::from(READY_BIT - 1)
        || response.epoch.len() > 128
    {
        return Err("Invalid synchronized attribution header".into());
    }
    let mut ids = std::collections::HashSet::with_capacity(packet.identities.len());
    for identity in &packet.identities {
        if identity.id == 0 || identity.id > response.known_through || !ids.insert(identity.id) {
            return Err("Invalid synchronized attribution metadata".into());
        }
    }
    let mut rows = 0_usize;
    for frame in &packet.frames {
        if frame.processes.len() > 40_000 {
            return Err("Synchronized attribution roster exceeds limit".into());
        }
        rows = rows
            .checked_add(frame.processes.len())
            .ok_or("Row count overflow")?;
    }
    let row_bytes = rows
        .checked_mul(ROW_BYTES)
        .ok_or("Row byte count overflow")?;
    let metadata = serde_json::to_vec(&SyncedHeader {
        frames: packet.frames.iter().map(FrameHeader::from).collect(),
        identities: &packet.identities,
        dropped_history: packet.dropped_history,
        truncated: packet.truncated,
        epoch: &response.epoch,
        known_through: response.known_through,
        reset: response.reset,
    })
    .map_err(|error| error.to_string())?;
    let total = 8_usize
        .checked_add(metadata.len())
        .and_then(|value| value.checked_add(row_bytes))
        .filter(|size| *size <= MAX_WIRE_BYTES)
        .ok_or("Synchronized attribution packet exceeds wire budget")?;
    let mut bytes = Vec::with_capacity(total);
    bytes.extend_from_slice(b"TAC2");
    bytes.extend_from_slice(&(metadata.len() as u32).to_le_bytes());
    bytes.extend_from_slice(&metadata);
    for frame in &packet.frames {
        for &(id, cpu, memory, ready) in frame.processes.iter() {
            if id == 0
                || id > response.known_through
                || id > u64::from(READY_BIT - 1)
                || !cpu.is_finite()
                || cpu < 0.0
                || memory > MAX_SAFE_INTEGER
                || ready > 1
            {
                return Err("Invalid synchronized attribution sample".into());
            }
            bytes.extend_from_slice(&((id as u32) | (u32::from(ready) * READY_BIT)).to_le_bytes());
            bytes.extend_from_slice(&cpu.to_le_bytes());
            bytes.extend_from_slice(&memory.to_le_bytes());
        }
    }
    debug_assert_eq!(bytes.len(), total);
    Ok(bytes)
}

pub fn encode(packet: &AttributionResponse) -> Result<Vec<u8>, String> {
    if packet.frames.len() > 360 || packet.identities.len() > 250_000 {
        return Err("Attribution packet exceeds protocol limits".into());
    }
    let mut indices = HashMap::with_capacity(packet.identities.len());
    for (index, identity) in packet.identities.iter().enumerate() {
        if identity.id == 0
            || identity.id > MAX_SAFE_INTEGER
            || indices.insert(identity.id, index as u32).is_some()
        {
            return Err("Invalid attribution identity dictionary".into());
        }
    }
    let mut rows = 0_usize;
    for frame in &packet.frames {
        if frame.processes.len() > 40_000 {
            return Err("Attribution frame exceeds roster limit".into());
        }
        rows = rows
            .checked_add(frame.processes.len())
            .ok_or("Attribution row count overflow")?;
    }
    let row_bytes = rows
        .checked_mul(ROW_BYTES)
        .ok_or("Attribution size overflow")?;
    if row_bytes > MAX_WIRE_BYTES {
        return Err("Attribution samples exceed wire budget".into());
    }
    let metadata = serde_json::to_vec(&Header {
        frames: packet.frames.iter().map(FrameHeader::from).collect(),
        identities: &packet.identities,
        dropped_history: packet.dropped_history,
        truncated: packet.truncated,
    })
    .map_err(|e| e.to_string())?;
    let size = 8_usize
        .checked_add(metadata.len())
        .and_then(|n| n.checked_add(row_bytes))
        .filter(|size| *size <= MAX_WIRE_BYTES)
        .ok_or("Attribution packet exceeds wire budget")?;
    let mut bytes = Vec::with_capacity(size);
    bytes.extend_from_slice(b"TAC1");
    bytes.extend_from_slice(&(metadata.len() as u32).to_le_bytes());
    bytes.extend_from_slice(&metadata);
    for frame in &packet.frames {
        for &(id, cpu, memory, ready) in frame.processes.iter() {
            let index = *indices.get(&id).ok_or("Missing attribution identity")?;
            if !cpu.is_finite() || cpu < 0.0 || ready > 1 || memory > MAX_SAFE_INTEGER {
                return Err("Invalid attribution sample".into());
            }
            let flags = index | (u32::from(ready) * READY_BIT);
            bytes.extend_from_slice(&flags.to_le_bytes());
            bytes.extend_from_slice(&cpu.to_le_bytes());
            bytes.extend_from_slice(&memory.to_le_bytes());
        }
    }
    debug_assert_eq!(bytes.len(), size);
    Ok(bytes)
}
