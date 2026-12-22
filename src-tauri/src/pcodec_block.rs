//! Versioned, independently decodable Pcodec blocks for Flight Recorder.
//!
//! The block envelope is deliberately separate from the legacy Zstd archive.
//! Numeric JSON leaves are moved into typed Pcodec columns; frame structure,
//! nulls, omitted values, ranks, and unique labels remain in a bounded template.
//! Repeated string values are represented once in a per-block dictionary.
use flate2::{read::DeflateDecoder, write::DeflateEncoder, Compression};
use pco::standalone::{simple_compress, simple_decompress_into};
use pco::{ChunkConfig, DeltaSpec};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Number, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap};
use std::io::{Read, Write};
use std::sync::Arc;

const MAGIC: &[u8; 8] = b"TPCOBLK2";
const VERSION: u16 = 2;
pub const TARGET_FRAMES: usize = 60;
pub const MAX_FRAME_BYTES: usize = 256 * 1024;
pub const MAX_BLOCK_BYTES: usize = 4 * 1024 * 1024;
const MAX_HEADER_BYTES: usize = 2 * 1024 * 1024;
const MAX_COLUMNS: usize = 2048;
const MAX_DICTIONARY_STRINGS: usize = 8192;
const MAX_FIELD_PATH_BYTES: usize = 512;
const MAX_EPOCH_BYTES: usize = 128;
const ENVELOPE_BYTES: usize = 8 + 4 + 4 + 32;
const HEADER_COMPRESSED_FLAG: u32 = 1 << 31;
const HEADER_LENGTH_MASK: u32 = !HEADER_COMPRESSED_FLAG;
const DICTIONARY_MARKER: &str = "$p1:";
const KEY_MARKER: &str = "~k";

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BlockInfo {
    pub epoch: String,
    pub first_sequence: u64,
    pub last_sequence: u64,
    /// Sequence-order endpoints; wall time is allowed to jump backwards.
    pub first_at: u64,
    pub last_at: u64,
    /// Index bounds across all rows; these can differ from the sequence-order
    /// endpoints after a user or system clock adjustment.
    pub min_at: u64,
    pub max_at: u64,
    pub row_count: u16,
}

#[derive(Clone, Debug)]
pub struct EncodedBlock {
    pub info: BlockInfo,
    pub bytes: Arc<[u8]>,
}

#[derive(Clone, Debug)]
pub struct DecodedBlock {
    pub info: BlockInfo,
    pub frames: Vec<Value>,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum NumericKind {
    U64,
    I64,
    F64,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum ColumnCodec {
    Raw,
    PcoAuto,
    PcoDelta1,
    PcoDelta2,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ColumnDescriptor {
    path: String,
    kind: NumericKind,
    codec: ColumnCodec,
    value_count: u16,
    presence_offset: u32,
    presence_len: u16,
    data_offset: u32,
    data_len: u32,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BlockHeader {
    version: u16,
    info: BlockInfo,
    /// Unique numeric-stripped row shapes; repeated structures share a template.
    templates: Vec<Value>,
    /// One template index per frame row, preserving row-specific missingness.
    template_rows: Vec<u16>,
    dictionary: Vec<String>,
    key_dictionary: Vec<String>,
    columns: Vec<ColumnDescriptor>,
}

#[derive(Clone, Copy, Debug)]
enum Numeric {
    U64(u64),
    I64(i64),
    F64(f64),
}

impl Numeric {
    fn kind(self) -> NumericKind {
        match self {
            Self::U64(_) => NumericKind::U64,
            Self::I64(_) => NumericKind::I64,
            Self::F64(_) => NumericKind::F64,
        }
    }
}

#[derive(Clone, Debug)]
struct ColumnBuilder {
    kind: NumericKind,
    values: Vec<Option<Numeric>>,
}

#[cfg(test)]
fn test_json_len<T: Serialize>(value: &T) -> usize {
    serde_json::to_vec(value).map(|bytes| bytes.len()).unwrap_or(0)
}

fn error(message: impl Into<String>) -> String {
    format!("Pcodec history block: {}", message.into())
}

fn encode_header_segment(raw: &[u8]) -> Result<(Vec<u8>, bool), String> {
    let mut encoder = DeflateEncoder::new(Vec::new(), Compression::fast());
    encoder.write_all(raw)
        .map_err(|e| error(format!("header compression failed: {e}")))?;
    let compressed = encoder.finish()
        .map_err(|e| error(format!("header compression failed: {e}")))?;
    // Keep tiny or high-entropy headers raw. The block flag distinguishes this
    // structural DEFLATE stream from older uncompressed Pcodec-v2 headers.
    if compressed.len().saturating_add(32) < raw.len() {
        Ok((compressed, true))
    } else {
        Ok((raw.to_vec(), false))
    }
}

fn decode_header_segment(stored: &[u8], compressed: bool) -> Result<Vec<u8>, String> {
    if !compressed {
        if stored.len() > MAX_HEADER_BYTES {
            return Err(error("header length exceeds the decode limit"));
        }
        return Ok(stored.to_vec());
    }
    if stored.is_empty() || stored.len() > MAX_HEADER_BYTES {
        return Err(error("compressed header length exceeds the decode limit"));
    }
    let mut decoder = DeflateDecoder::new(stored);
    let mut output = Vec::with_capacity(stored.len().saturating_mul(2).min(MAX_HEADER_BYTES));
    decoder.by_ref()
        .take((MAX_HEADER_BYTES + 1) as u64)
        .read_to_end(&mut output)
        .map_err(|e| error(format!("header decompression failed: {e}")))?;
    if output.len() > MAX_HEADER_BYTES {
        return Err(error("decompressed header exceeds the decode limit"));
    }
    if decoder.total_in() as usize != stored.len() {
        return Err(error("compressed header stream has trailing bytes"));
    }
    Ok(output)
}

fn number_kind(number: &Number) -> Result<Numeric, String> {
    if let Some(value) = number.as_u64() {
        Ok(Numeric::U64(value))
    } else if let Some(value) = number.as_i64() {
        Ok(Numeric::I64(value))
    } else if let Some(value) = number.as_f64() {
        if value.is_finite() {
            Ok(Numeric::F64(value))
        } else {
            Err(error("non-finite numeric value"))
        }
    } else {
        Err(error("unsupported JSON number"))
    }
}

fn count_strings(value: &Value, counts: &mut HashMap<String, usize>) {
    match value {
        Value::String(text) => {
            *counts.entry(text.clone()).or_default() += 1;
        }
        Value::Array(items) => {
            for item in items {
                count_strings(item, counts);
            }
        }
        Value::Object(object) => {
            for item in object.values() {
                count_strings(item, counts);
            }
        }
        _ => {}
    }
}

fn count_object_keys(value: &Value, counts: &mut HashMap<String, usize>) {
    match value {
        Value::Array(items) => {
            for item in items {
                count_object_keys(item, counts);
            }
        }
        Value::Object(object) => {
            for (key, item) in object {
                *counts.entry(key.clone()).or_default() += 1;
                count_object_keys(item, counts);
            }
        }
        _ => {}
    }
}

fn compact_object_keys(value: &mut Value, ids: &HashMap<String, u32>) -> Result<(), String> {
    match value {
        Value::Array(items) => {
            for item in items {
                compact_object_keys(item, ids)?;
            }
        }
        Value::Object(object) => {
            let mut compacted = Map::new();
            for (key, mut item) in std::mem::take(object) {
                compact_object_keys(&mut item, ids)?;
                let key = if let Some(index) = ids.get(&key) {
                    format!("{KEY_MARKER}{index}")
                } else if key.starts_with(KEY_MARKER) {
                    format!("{KEY_MARKER}{key}")
                } else {
                    key
                };
                if compacted.insert(key, item).is_some() {
                    return Err(error("object key compaction produced a duplicate key"));
                }
            }
            *object = compacted;
        }
        _ => {}
    }
    Ok(())
}

fn restore_object_keys(value: &mut Value, dictionary: &[String]) -> Result<(), String> {
    match value {
        Value::Array(items) => {
            for item in items {
                restore_object_keys(item, dictionary)?;
            }
        }
        Value::Object(object) => {
            let mut restored = Map::new();
            for (key, mut item) in std::mem::take(object) {
                restore_object_keys(&mut item, dictionary)?;
                let key = if let Some(token) = key.strip_prefix(KEY_MARKER) {
                    if token.starts_with(KEY_MARKER) {
                        token.to_owned()
                    } else {
                        let index = token.parse::<usize>()
                            .map_err(|_| error("invalid key dictionary reference"))?;
                        dictionary.get(index)
                            .ok_or_else(|| error("key dictionary reference is out of range"))?
                            .clone()
                    }
                } else {
                    key
                };
                if restored.insert(key, item).is_some() {
                    return Err(error("restored frame contains duplicate object keys"));
                }
            }
            *object = restored;
        }
        _ => {}
    }
    Ok(())
}

fn replace_dictionary_strings(
    value: &mut Value,
    dictionary_ids: &HashMap<String, u32>,
) -> Result<(), String> {
    match value {
        Value::String(text) => {
            if let Some(index) = dictionary_ids.get(text) {
                *text = format!("{DICTIONARY_MARKER}{index}");
            } else if text.starts_with(DICTIONARY_MARKER) {
                // Escape source strings that occupy the compact token namespace.
                text.insert_str(0, DICTIONARY_MARKER);
            }
        }
        Value::Array(items) => {
            for item in items {
                replace_dictionary_strings(item, dictionary_ids)?;
            }
        }
        Value::Object(object) => {
            for item in object.values_mut() {
                replace_dictionary_strings(item, dictionary_ids)?;
            }
        }
        _ => {}
    }
    Ok(())
}

fn restore_dictionary_strings(value: &mut Value, dictionary: &[String]) -> Result<(), String> {
    match value {
        Value::String(text) if text.starts_with(DICTIONARY_MARKER) => {
            let token = &text[DICTIONARY_MARKER.len()..];
            if let Some(escaped) = token.strip_prefix(DICTIONARY_MARKER) {
                *text = format!("{DICTIONARY_MARKER}{escaped}");
                return Ok(());
            }
            let index = token.parse::<usize>()
                .map_err(|_| error("invalid dictionary reference"))?;
            let replacement = dictionary
                .get(index)
                .ok_or_else(|| error("dictionary reference is out of range"))?;
            *text = replacement.clone();
        }
        Value::Array(items) => {
            for item in items {
                restore_dictionary_strings(item, dictionary)?;
            }
        }
        Value::Object(object) => {
            for item in object.values_mut() {
                restore_dictionary_strings(item, dictionary)?;
            }
        }
        _ => {}
    }
    Ok(())
}

fn escape_pointer_segment(segment: &str) -> String {
    segment.replace('~', "~0").replace('/', "~1")
}

fn extract_numbers(
    value: &mut Value,
    path: &str,
    row: usize,
    row_count: usize,
    columns: &mut BTreeMap<String, ColumnBuilder>,
) -> Result<(), String> {
    match value {
        Value::Number(number) => {
            let numeric = number_kind(number)?;
            let kind = numeric.kind();
            let column = columns.entry(path.to_owned()).or_insert_with(|| ColumnBuilder {
                kind,
                values: vec![None; row_count],
            });
            if column.kind != kind || column.values[row].is_some() {
                return Err(error("numeric column changed type or repeated a row"));
            }
            column.values[row] = Some(numeric);
            *value = Value::Null;
        }
        Value::Array(items) => {
            for (index, item) in items.iter_mut().enumerate() {
                let child = format!("{path}/{index}");
                extract_numbers(item, &child, row, row_count, columns)?;
            }
        }
        Value::Object(object) => {
            for (key, item) in object.iter_mut() {
                let child = format!("{path}/{}", escape_pointer_segment(key));
                extract_numbers(item, &child, row, row_count, columns)?;
            }
        }
        _ => {}
    }
    Ok(())
}

fn pointer_segment(text: &str) -> String {
    text.replace("~1", "/").replace("~0", "~")
}

fn set_pointer(root: &mut Value, pointer: &str, replacement: Value) -> Result<(), String> {
    if !pointer.starts_with('/') || pointer.len() > MAX_FIELD_PATH_BYTES {
        return Err(error("invalid numeric field path"));
    }
    let segments: Vec<String> = pointer.split('/').skip(1).map(pointer_segment).collect();
    if segments.is_empty() {
        return Err(error("empty numeric field path"));
    }
    let mut current = root;
    for segment in &segments[..segments.len() - 1] {
        current = match current {
            Value::Object(object) => object
                .get_mut(segment)
                .ok_or_else(|| error("numeric field path is absent"))?,
            Value::Array(items) => {
                let index = segment
                    .parse::<usize>()
                    .map_err(|_| error("invalid array index in field path"))?;
                items
                    .get_mut(index)
                    .ok_or_else(|| error("numeric array index is out of range"))?
            }
            _ => return Err(error("numeric field path crosses a scalar")),
        };
    }
    let final_segment = segments.last().expect("nonempty path");
    match current {
        Value::Object(object) => {
            let slot = object
                .get_mut(final_segment)
                .ok_or_else(|| error("numeric field path is absent"))?;
            if !slot.is_null() {
                return Err(error("numeric placeholder is not null"));
            }
            *slot = replacement;
        }
        Value::Array(items) => {
            let index = final_segment
                .parse::<usize>()
                .map_err(|_| error("invalid final array index"))?;
            let slot = items
                .get_mut(index)
                .ok_or_else(|| error("final array index is out of range"))?;
            if !slot.is_null() {
                return Err(error("numeric placeholder is not null"));
            }
            *slot = replacement;
        }
        _ => return Err(error("numeric field parent is a scalar")),
    }
    Ok(())
}

fn info_from_frames(frames: &[Value], epoch: &str) -> Result<BlockInfo, String> {
    if frames.is_empty() || frames.len() > TARGET_FRAMES {
        return Err(error("frame count is outside the block limit"));
    }
    if epoch.is_empty() || epoch.len() > MAX_EPOCH_BYTES {
        return Err(error("stream epoch is empty or oversized"));
    }
    let mut first_sequence = None;
    let mut previous_sequence = None;
    let mut first_at = None;
    let mut last_at = None;
    let mut min_at = u64::MAX;
    let mut max_at = 0_u64;
    for frame in frames {
        let sequence = frame
            .get("sequence")
            .and_then(Value::as_u64)
            .ok_or_else(|| error("frame has no exact unsigned sequence"))?;
        let at = frame
            .get("capturedAt")
            .and_then(Value::as_u64)
            .ok_or_else(|| error("frame has no exact unsigned timestamp"))?;
        if previous_sequence.is_some_and(|previous| sequence <= previous) {
            return Err(error("frame sequences must be strictly increasing"));
        }
        first_sequence.get_or_insert(sequence);
        first_at.get_or_insert(at);
        previous_sequence = Some(sequence);
        last_at = Some(at);
        min_at = min_at.min(at);
        max_at = max_at.max(at);
    }
    Ok(BlockInfo {
        epoch: epoch.to_owned(),
        first_sequence: first_sequence.expect("nonempty block"),
        last_sequence: previous_sequence.expect("nonempty block"),
        first_at: first_at.expect("nonempty block"),
        last_at: last_at.expect("nonempty block"),
        min_at,
        max_at,
        row_count: frames.len() as u16,
    })
}

fn raw_bytes(kind: NumericKind, values: &[Numeric]) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::with_capacity(values.len().saturating_mul(8));
    for value in values {
        match (kind, *value) {
            (NumericKind::U64, Numeric::U64(value)) => bytes.extend_from_slice(&value.to_le_bytes()),
            (NumericKind::I64, Numeric::I64(value)) => bytes.extend_from_slice(&value.to_le_bytes()),
            (NumericKind::F64, Numeric::F64(value)) => bytes.extend_from_slice(&value.to_bits().to_le_bytes()),
            _ => return Err(error("numeric column contains a value of the wrong type")),
        }
    }
    Ok(bytes)
}

fn encode_numeric(kind: NumericKind, values: &[Numeric], path: &str) -> Result<(ColumnCodec, Vec<u8>), String> {
    let raw = raw_bytes(kind, values)?;
    if values.len() < 2 {
        return Ok((ColumnCodec::Raw, raw));
    }

    let second_order_time = path == "/capturedAt" || path == "/capturedMonoMs";
    let auto_config = ChunkConfig::default();
    let compressed = match kind {
        NumericKind::U64 => {
            let values: Vec<u64> = values.iter().map(|v| match v {
                Numeric::U64(value) => *value,
                _ => unreachable!("validated numeric type"),
            }).collect();
            if second_order_time {
                simple_compress(
                    &values,
                    &ChunkConfig::default().with_delta_spec(DeltaSpec::TryConsecutive(2)),
                )
                .map(|bytes| (ColumnCodec::PcoDelta2, bytes))
                .map_err(|e| error(format!("Pcodec timestamp compression failed: {e}")))
            } else {
                let automatic = simple_compress(&values, &auto_config)
                    .map_err(|e| error(format!("Pcodec unsigned compression failed: {e}")))?;
                let first_order = if values.len() >= 16 {
                    simple_compress(
                        &values,
                        &ChunkConfig::default().with_delta_spec(DeltaSpec::TryConsecutive(1)),
                    ).ok()
                } else {
                    None
                };
                Ok(match first_order {
                    Some(bytes) if bytes.len() + 4 < automatic.len() =>
                        (ColumnCodec::PcoDelta1, bytes),
                    _ => (ColumnCodec::PcoAuto, automatic),
                })
            }
        }
        NumericKind::I64 => {
            let values: Vec<i64> = values.iter().map(|v| match v {
                Numeric::I64(value) => *value,
                _ => unreachable!("validated numeric type"),
            }).collect();
            if second_order_time {
                simple_compress(
                    &values,
                    &ChunkConfig::default().with_delta_spec(DeltaSpec::TryConsecutive(2)),
                )
                .map(|bytes| (ColumnCodec::PcoDelta2, bytes))
                .map_err(|e| error(format!("Pcodec timestamp compression failed: {e}")))
            } else {
                let automatic = simple_compress(&values, &auto_config)
                    .map_err(|e| error(format!("Pcodec signed compression failed: {e}")))?;
                let first_order = if values.len() >= 16 {
                    simple_compress(
                        &values,
                        &ChunkConfig::default().with_delta_spec(DeltaSpec::TryConsecutive(1)),
                    ).ok()
                } else {
                    None
                };
                Ok(match first_order {
                    Some(bytes) if bytes.len() + 4 < automatic.len() =>
                        (ColumnCodec::PcoDelta1, bytes),
                    _ => (ColumnCodec::PcoAuto, automatic),
                })
            }
        }
        NumericKind::F64 => {
            let values: Vec<f64> = values.iter().map(|v| match v {
                Numeric::F64(value) => *value,
                _ => unreachable!("validated numeric type"),
            }).collect();
            match simple_compress(&values, &auto_config) {
                Ok(bytes) => {
                    let mut roundtrip = vec![0.0_f64; values.len()];
                    let exact = simple_decompress_into(&bytes, &mut roundtrip)
                        .ok()
                        .is_some_and(|progress| {
                            progress.n_processed == values.len()
                                && progress.finished
                                && roundtrip
                                    .iter()
                                    .zip(&values)
                                    .all(|(decoded, original)| decoded.to_bits() == original.to_bits())
                        });
                    if exact {
                        Ok((ColumnCodec::PcoAuto, bytes))
                    } else {
                        Ok((ColumnCodec::Raw, raw.clone()))
                    }
                }
                Err(_) => Ok((ColumnCodec::Raw, raw.clone())),
            }
        }
    }?;

    if compressed.1.len().saturating_add(4) >= raw.len() {
        Ok((ColumnCodec::Raw, raw))
    } else {
        Ok(compressed)
    }
}

fn push_segment(payload: &mut Vec<u8>, bytes: &[u8]) -> Result<(u32, u32), String> {
    let offset = u32::try_from(payload.len()).map_err(|_| error("payload offset overflow"))?;
    let len = u32::try_from(bytes.len()).map_err(|_| error("payload segment overflow"))?;
    payload.extend_from_slice(bytes);
    Ok((offset, len))
}

pub fn encode(frames: &[Value], epoch: &str) -> Result<EncodedBlock, String> {
    let info = info_from_frames(frames, epoch)?;
    let row_count = frames.len();
    let mut templates = Vec::with_capacity(row_count);
    for frame in frames {
        let raw = serde_json::to_vec(frame).map_err(|e| error(format!("frame serialization failed: {e}")))?;
        if raw.len() > MAX_FRAME_BYTES {
            return Err(error("one frame exceeds the raw frame limit"));
        }
        // Clone the in-memory JSON value directly. A text round-trip can
        // lose a low bit of an f64 when serde_json's float_roundtrip feature is
        // disabled, which would violate recorder bitwise fidelity.
        templates.push(frame.clone());
    }

    let mut counts = HashMap::<String, usize>::new();
    for template in &templates {
        count_strings(template, &mut counts);
    }
    let dictionary: Vec<String> = counts
        .into_iter()
        .filter_map(|(text, count)| (count >= 2).then_some(text))
        .collect::<std::collections::BTreeSet<_>>()
        .into_iter()
        .collect();
    if dictionary.len() > MAX_DICTIONARY_STRINGS {
        return Err(error("block string dictionary exceeds its entry limit"));
    }
    let dictionary_ids: HashMap<String, u32> = dictionary
        .iter()
        .enumerate()
        .map(|(index, text)| (text.clone(), index as u32))
        .collect();

    let mut columns = BTreeMap::<String, ColumnBuilder>::new();
    for (row, template) in templates.iter_mut().enumerate() {
        replace_dictionary_strings(template, &dictionary_ids)?;
        extract_numbers(template, "", row, row_count, &mut columns)?;
    }
    if columns.len() > MAX_COLUMNS {
        return Err(error("block has too many numeric columns"));
    }

    let mut key_counts = HashMap::<String, usize>::new();
    for template in &templates {
        count_object_keys(template, &mut key_counts);
    }
    let key_dictionary: Vec<String> = key_counts
        .into_iter()
        .filter_map(|(key, count)| (count >= 2).then_some(key))
        .collect::<std::collections::BTreeSet<_>>()
        .into_iter()
        .collect();
    if key_dictionary.len() > MAX_DICTIONARY_STRINGS {
        return Err(error("block key dictionary exceeds its entry limit"));
    }
    let key_ids: HashMap<String, u32> = key_dictionary
        .iter()
        .enumerate()
        .map(|(index, key)| (key.clone(), index as u32))
        .collect();

    let mut payload = Vec::new();
    let mut descriptors = Vec::with_capacity(columns.len());
    for (path, builder) in columns {
        if path.is_empty() || path.len() > MAX_FIELD_PATH_BYTES {
            return Err(error("numeric field path is empty or oversized"));
        }
        let mut present = vec![0_u8; row_count.div_ceil(8)];
        let values: Vec<Numeric> = builder.values.iter().enumerate().filter_map(|(row, value)| {
            value.map(|value| {
                present[row / 8] |= 1 << (row % 8);
                value
            })
        }).collect();
        if values.is_empty() || values.len() > row_count {
            return Err(error("numeric column value count is invalid"));
        }
        let (codec, encoded) = encode_numeric(builder.kind, &values, &path)?;
        let (presence_offset, _) = push_segment(&mut payload, &present)?;
        let (data_offset, data_len) = push_segment(&mut payload, &encoded)?;
        descriptors.push(ColumnDescriptor {
            path,
            kind: builder.kind,
            codec,
            value_count: values.len() as u16,
            presence_offset,
            presence_len: present.len() as u16,
            data_offset,
            data_len,
        });
    }

    for template in &mut templates {
        compact_object_keys(template, &key_ids)?;
    }

    let mut unique_templates = Vec::<Value>::new();
    let mut template_rows = Vec::<u16>::with_capacity(row_count);
    let mut template_ids = HashMap::<Vec<u8>, u16>::new();
    for template in templates {
        let key = serde_json::to_vec(&template)
            .map_err(|e| error(format!("frame template serialization failed: {e}")))?;
        let index = if let Some(index) = template_ids.get(&key).copied() {
            index
        } else {
            let index = u16::try_from(unique_templates.len())
                .map_err(|_| error("block has too many unique frame templates"))?;
            template_ids.insert(key, index);
            unique_templates.push(template);
            index
        };
        template_rows.push(index);
    }

    let header = BlockHeader {
        version: VERSION,
        info: info.clone(),
        templates: unique_templates,
        template_rows,
        dictionary,
        key_dictionary,
        columns: descriptors,
    };
    let header_bytes = serde_json::to_vec(&header)
        .map_err(|e| error(format!("block header serialization failed: {e}")))?;
    #[cfg(test)]
    eprintln!(
        "PCODEC_HEADER_PARTS templates={} string_dictionary={} key_dictionary={} column_descriptors={} row_map={} total_header={}",
        test_json_len(&header.templates),
        test_json_len(&header.dictionary),
        test_json_len(&header.key_dictionary),
        test_json_len(&header.columns),
        test_json_len(&header.template_rows),
        header_bytes.len(),
    );
    if header_bytes.len() > MAX_HEADER_BYTES {
        return Err(error("block header exceeds its decode limit"));
    }
    let (stored_header, header_compressed) = encode_header_segment(&header_bytes)?;
    let total = ENVELOPE_BYTES
        .checked_add(stored_header.len())
        .and_then(|n| n.checked_add(payload.len()))
        .ok_or_else(|| error("block length overflow"))?;
    if total > MAX_BLOCK_BYTES {
        return Err(error("encoded block exceeds its byte limit"));
    }
    let stored_header_len = u32::try_from(stored_header.len())
        .map_err(|_| error("header length overflow"))?;
    if stored_header_len > HEADER_LENGTH_MASK {
        return Err(error("stored header length exceeds its envelope limit"));
    }
    let header_field = stored_header_len
        | if header_compressed { HEADER_COMPRESSED_FLAG } else { 0 };
    let payload_len = u32::try_from(payload.len()).map_err(|_| error("payload length overflow"))?;
    let mut checksum = Sha256::new();
    checksum.update(&stored_header);
    checksum.update(&payload);
    let digest = checksum.finalize();

    let mut bytes = Vec::with_capacity(total);
    bytes.extend_from_slice(MAGIC);
    bytes.extend_from_slice(&header_field.to_le_bytes());
    bytes.extend_from_slice(&payload_len.to_le_bytes());
    bytes.extend_from_slice(&digest);
    bytes.extend_from_slice(&stored_header);
    bytes.extend_from_slice(&payload);

    Ok(EncodedBlock {
        info,
        bytes: Arc::from(bytes),
    })
}

fn read_u64(bytes: &[u8]) -> Result<u64, String> {
    let raw: [u8; 8] = bytes.try_into().map_err(|_| error("truncated raw numeric value"))?;
    Ok(u64::from_le_bytes(raw))
}

fn decode_column(
    kind: NumericKind,
    codec: ColumnCodec,
    bytes: &[u8],
    count: usize,
) -> Result<Vec<Numeric>, String> {
    if count == 0 || count > TARGET_FRAMES {
        return Err(error("numeric value count is outside the block limit"));
    }
    if codec == ColumnCodec::Raw {
        let expected = count.checked_mul(8).ok_or_else(|| error("raw column length overflow"))?;
        if bytes.len() != expected {
            return Err(error("raw numeric column length mismatch"));
        }
        return bytes
            .chunks_exact(8)
            .map(|word| {
                let bits = read_u64(word)?;
                Ok(match kind {
                    NumericKind::U64 => Numeric::U64(bits),
                    NumericKind::I64 => Numeric::I64(bits as i64),
                    NumericKind::F64 => Numeric::F64(f64::from_bits(bits)),
                })
            })
            .collect();
    }

    macro_rules! decompress {
        ($ty:ty, $variant:ident) => {{
            let mut output = vec![0 as $ty; count];
            let progress = simple_decompress_into(bytes, &mut output)
                .map_err(|e| error(format!("Pcodec column decode failed: {e}")))?;
            if progress.n_processed != count || !progress.finished {
                return Err(error("Pcodec column count or stream boundary mismatch"));
            }
            Ok(output.into_iter().map(Numeric::$variant).collect())
        }};
    }

    match kind {
        NumericKind::U64 => decompress!(u64, U64),
        NumericKind::I64 => decompress!(i64, I64),
        NumericKind::F64 => decompress!(f64, F64),
    }
}

fn numeric_to_json(value: Numeric) -> Result<Value, String> {
    let number = match value {
        Numeric::U64(value) => Number::from(value),
        Numeric::I64(value) => Number::from(value),
        Numeric::F64(value) => Number::from_f64(value).ok_or_else(|| error("decoded float is not finite"))?,
    };
    Ok(Value::Number(number))
}

fn validate_segments(header: &BlockHeader, payload: &[u8]) -> Result<(), String> {
    let rows = usize::from(header.info.row_count);
    let expected_presence = rows.div_ceil(8);
    let mut ranges = Vec::<(usize, usize)>::with_capacity(header.columns.len() * 2);
    let mut paths = std::collections::HashSet::new();
    for column in &header.columns {
        if column.path.is_empty()
            || column.path.len() > MAX_FIELD_PATH_BYTES
            || !column.path.starts_with('/')
            || !paths.insert(column.path.as_str())
        {
            return Err(error("numeric column path is invalid or duplicated"));
        }
        if usize::from(column.presence_len) != expected_presence {
            return Err(error("numeric presence bitmap length mismatch"));
        }
        let value_count = usize::from(column.value_count);
        if value_count == 0 || value_count > rows {
            return Err(error("numeric column count exceeds the frame count"));
        }
        let presence_start = usize::try_from(column.presence_offset).map_err(|_| error("presence offset overflow"))?;
        let presence_end = presence_start.checked_add(usize::from(column.presence_len))
            .ok_or_else(|| error("presence range overflow"))?;
        let data_start = usize::try_from(column.data_offset).map_err(|_| error("data offset overflow"))?;
        let data_end = data_start.checked_add(usize::try_from(column.data_len).map_err(|_| error("data length overflow"))?)
            .ok_or_else(|| error("data range overflow"))?;
        if presence_end > payload.len() || data_end > payload.len() || data_start >= data_end {
            return Err(error("numeric column range exceeds the payload"));
        }
        let bitmap = &payload[presence_start..presence_end];
        let bits = bitmap.iter().map(|byte| byte.count_ones() as usize).sum::<usize>();
        if bits != value_count {
            return Err(error("numeric presence count does not match its descriptor"));
        }
        if rows % 8 != 0 {
            let used = rows % 8;
            if bitmap.last().is_some_and(|last| (*last >> used) != 0) {
                return Err(error("numeric presence bitmap has out-of-range bits"));
            }
        }
        let expected_raw = value_count.checked_mul(8).ok_or_else(|| error("raw length overflow"))?;
        if column.codec == ColumnCodec::Raw && data_end - data_start != expected_raw {
            return Err(error("raw column byte count does not match its descriptor"));
        }
        ranges.push((presence_start, presence_end));
        ranges.push((data_start, data_end));
    }
    ranges.sort_unstable();
    if ranges.windows(2).any(|pair| pair[0].1 > pair[1].0) {
        return Err(error("numeric column segments overlap"));
    }
    Ok(())
}

fn validate_restored_frames(info: &BlockInfo, frames: &[Value]) -> Result<(), String> {
    if frames.len() != usize::from(info.row_count) || frames.is_empty() {
        return Err(error("decoded frame count does not match the block header"));
    }
    let mut previous = None;
    let mut min_at = u64::MAX;
    let mut max_at = 0_u64;
    for frame in frames {
        let sequence = frame.get("sequence").and_then(Value::as_u64)
            .ok_or_else(|| error("decoded frame sequence is unavailable"))?;
        let at = frame.get("capturedAt").and_then(Value::as_u64)
            .ok_or_else(|| error("decoded frame timestamp is unavailable"))?;
        if previous.is_some_and(|prior| sequence <= prior) {
            return Err(error("decoded sequence order is not increasing"));
        }
        previous = Some(sequence);
        min_at = min_at.min(at);
        max_at = max_at.max(at);
    }
    if frames.first().and_then(|f| f.get("sequence")).and_then(Value::as_u64) != Some(info.first_sequence)
        || frames.last().and_then(|f| f.get("sequence")).and_then(Value::as_u64) != Some(info.last_sequence)
        || frames.first().and_then(|f| f.get("capturedAt")).and_then(Value::as_u64) != Some(info.first_at)
        || frames.last().and_then(|f| f.get("capturedAt")).and_then(Value::as_u64) != Some(info.last_at)
        || min_at != info.min_at
        || max_at != info.max_at
    {
        return Err(error("decoded frame time or sequence range does not match the header"));
    }
    Ok(())
}

pub fn decode(bytes: &[u8]) -> Result<DecodedBlock, String> {
    if bytes.len() > MAX_BLOCK_BYTES || bytes.len() < ENVELOPE_BYTES {
        return Err(error("block length is outside the decode limit"));
    }
    if &bytes[..8] != MAGIC {
        return Err(error("unknown block magic"));
    }
    let header_field = u32::from_le_bytes(bytes[8..12].try_into().expect("fixed envelope"));
    let header_compressed = header_field & HEADER_COMPRESSED_FLAG != 0;
    let header_len = (header_field & HEADER_LENGTH_MASK) as usize;
    let payload_len = u32::from_le_bytes(bytes[12..16].try_into().expect("fixed envelope")) as usize;
    if header_len > MAX_HEADER_BYTES {
        return Err(error("header length exceeds the decode limit"));
    }
    let expected = ENVELOPE_BYTES
        .checked_add(header_len)
        .and_then(|n| n.checked_add(payload_len))
        .ok_or_else(|| error("block length overflow"))?;
    if expected != bytes.len() {
        return Err(error("envelope lengths do not match the block"));
    }
    let header_start = ENVELOPE_BYTES;
    let payload_start = header_start + header_len;
    let stored_header = &bytes[header_start..payload_start];
    let payload = &bytes[payload_start..];
    let mut checksum = Sha256::new();
    checksum.update(stored_header);
    checksum.update(payload);
    let actual = checksum.finalize();
    if actual.as_slice() != &bytes[16..ENVELOPE_BYTES] {
        return Err(error("block integrity check failed"));
    }

    let header_bytes = decode_header_segment(stored_header, header_compressed)?;
    let mut header: BlockHeader = serde_json::from_slice(&header_bytes)
        .map_err(|e| error(format!("invalid block header: {e}")))?;
    if header.version != VERSION {
        return Err(error("unsupported block version"));
    }
    if header.info.epoch.is_empty() || header.info.epoch.len() > MAX_EPOCH_BYTES {
        return Err(error("invalid stream epoch"));
    }
    let rows = usize::from(header.info.row_count);
    if rows == 0 || rows > TARGET_FRAMES || header.templates.is_empty()
        || header.templates.len() > rows || header.template_rows.len() != rows
    {
        return Err(error("header frame template count exceeds its decode limit"));
    }
    if header.template_rows.iter().any(|index| usize::from(*index) >= header.templates.len()) {
        return Err(error("frame template reference is outside the template table"));
    }
    if header.dictionary.len() > MAX_DICTIONARY_STRINGS
        || header.key_dictionary.len() > MAX_DICTIONARY_STRINGS
        || header.columns.len() > MAX_COLUMNS
    {
        return Err(error("header dictionary or column count exceeds its limit"));
    }
    if header.columns.len().saturating_mul(2) > MAX_COLUMNS * 2 {
        return Err(error("too many numeric payload segments"));
    }
    validate_segments(&header, payload)?;

    for template in &mut header.templates {
        restore_dictionary_strings(template, &header.dictionary)?;
        restore_object_keys(template, &header.key_dictionary)?;
    }
    let mut frames = header.template_rows.iter().map(|index| {
        header.templates.get(usize::from(*index)).cloned()
            .ok_or_else(|| error("frame template reference is outside the template table"))
    }).collect::<Result<Vec<_>, _>>()?;
    for column in &header.columns {
        let rows = usize::from(header.info.row_count);
        let presence_start = column.presence_offset as usize;
        let bitmap = &payload[presence_start..presence_start + usize::from(column.presence_len)];
        let data_start = column.data_offset as usize;
        let data_end = data_start + column.data_len as usize;
        let values = decode_column(
            column.kind,
            column.codec,
            &payload[data_start..data_end],
            usize::from(column.value_count),
        )?;
        let mut value_index = 0;
        for row in 0..rows {
            if bitmap[row / 8] & (1 << (row % 8)) == 0 {
                continue;
            }
            let value = values.get(value_index).copied()
                .ok_or_else(|| error("presence bitmap references a missing numeric value"))?;
            value_index += 1;
            set_pointer(&mut frames[row], &column.path, numeric_to_json(value)?)?;
        }
        if value_index != values.len() {
            return Err(error("numeric column has unreferenced values"));
        }
    }
    validate_restored_frames(&header.info, &frames)?;
    Ok(DecodedBlock {
        info: header.info,
        frames,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn frames(count: usize) -> Vec<Value> {
        (0..count)
            .map(|index| {
                let n = index as u64;
                let mut row = json!({
                    "sequence": n + 10,
                    "capturedAt": 1_800_000_000_000_u64 + n * 900,
                    "capturedMonoMs": n * 900,
                    "cpu": (n as f64 * 0.1375),
                    "logicalCpuUsage": [n as f64, null, (100.0 - n as f64)],
                    "memoryKind": "private",
                    "usedMemory": 1_000_000_u64 + n * 4096,
                    "availableMemoryBytes": null,
                    "committedBytes": 9_007_199_254_740_993_u64 + n,
                    "reducedCadence": n % 4 == 0,
                    "topCpu": [
                        {"pid": 700 + n, "creationTicks": "134401105276582920", "name": "worker.exe",
                         "cpu": n as f64 / 8.0, "cpuReady": true},
                        {"pid": 800 + n, "creationTicks": null, "name": "rare-name.exe",
                         "cpu": null, "cpuReady": false}
                    ],
                    "topIo": [],
                    "topMemory": [{"pid": 900 + n, "creationTicks": "134401105276582920",
                        "name": "worker.exe", "memory": 1_000_000_u64 + n * 1024}],
                    "evidence": [
                        {"id": "disk:read:0", "name": "Physical 0", "group": "Disk",
                         "unit": "B/s", "value": n as f64 * 1024.0, "at": 1_800_000_000_000_u64 + n * 3000,
                         "monoAtMs": n * 3000, "sourceSequence": 300 + n, "source": "Windows PDH read"}
                    ]
                });
                if index % 3 == 0 {
                    row.as_object_mut().unwrap().remove("availableMemoryBytes");
                }
                row
            })
            .collect()
    }

    fn test_header(bytes: &[u8]) -> BlockHeader {
        let field = u32::from_le_bytes(bytes[8..12].try_into().unwrap());
        let compressed = field & HEADER_COMPRESSED_FLAG != 0;
        let len = (field & HEADER_LENGTH_MASK) as usize;
        let raw = decode_header_segment(&bytes[ENVELOPE_BYTES..ENVELOPE_BYTES + len], compressed)
            .unwrap();
        serde_json::from_slice(&raw).unwrap()
    }

    fn test_wrap_header(stored_header: &[u8], payload: &[u8], compressed: bool) -> Vec<u8> {
        let len = u32::try_from(stored_header.len()).unwrap();
        let field = len | if compressed { HEADER_COMPRESSED_FLAG } else { 0 };
        let mut checksum = Sha256::new();
        checksum.update(stored_header);
        checksum.update(payload);
        let digest = checksum.finalize();
        let mut block = Vec::new();
        block.extend_from_slice(MAGIC);
        block.extend_from_slice(&field.to_le_bytes());
        block.extend_from_slice(&(payload.len() as u32).to_le_bytes());
        block.extend_from_slice(&digest);
        block.extend_from_slice(stored_header);
        block.extend_from_slice(payload);
        block
    }

    #[test]
    fn block_roundtrips_timestamps_columns_dictionaries_missingness_and_rank_order() {
        let mut source = frames(TARGET_FRAMES);
        // Reserved-looking application strings must survive dictionary escaping.
        source[7]["markerCollision"] = Value::String("$p1:source".into());
        source[8]["~k7"] = Value::String("user-defined key marker".into());
        let encoded = encode(&source, "test-epoch-1").unwrap();
        let decoded = decode(&encoded.bytes).unwrap();
        assert_eq!(decoded.info.epoch, "test-epoch-1");
        assert_eq!(decoded.info.row_count as usize, TARGET_FRAMES);
        for (index, (actual, expected)) in decoded.frames.iter().zip(&source).enumerate() {
            assert_eq!(actual, expected, "decoded frame {index} differs");
        }
        assert_eq!(decoded.frames[0]["topCpu"][0]["pid"], source[0]["topCpu"][0]["pid"]);
        assert_eq!(decoded.frames[0]["topCpu"][1]["creationTicks"], Value::Null);
        assert_eq!(decoded.frames[1]["availableMemoryBytes"], Value::Null);
        assert!(decoded.frames[0].get("availableMemoryBytes").is_none());

        let header = test_header(&encoded.bytes);
        let timestamp = header.columns.iter().find(|column| column.path == "/capturedAt").unwrap();
        assert_eq!(timestamp.codec, ColumnCodec::PcoDelta2);
        assert!(header.dictionary.contains(&"worker.exe".to_owned()));
        assert_eq!(header.template_rows.len(), TARGET_FRAMES);
        assert!(header.key_dictionary.contains(&"sequence".to_owned()));
        assert!(header.templates.len() < TARGET_FRAMES,
            "repeated structure should be shared instead of copied into every frame");
    }

    #[test]
    fn structural_header_compression_is_bounded_and_keeps_raw_v2_blocks_readable() {
        let source = frames(TARGET_FRAMES);
        let encoded = encode(&source, "header-compression-test").unwrap();
        let field = u32::from_le_bytes(encoded.bytes[8..12].try_into().unwrap());
        assert_ne!(field & HEADER_COMPRESSED_FLAG, 0, "repeated frame structure should compress");
        let stored_len = (field & HEADER_LENGTH_MASK) as usize;
        let raw_header = serde_json::to_vec(&test_header(&encoded.bytes)).unwrap();
        let payload = &encoded.bytes[ENVELOPE_BYTES + stored_len..];

        // Pcodec-v2 blocks written before the structural flag remain readable.
        let uncompressed_v2 = test_wrap_header(&raw_header, payload, false);
        assert_eq!(decode(&uncompressed_v2).unwrap().frames, source);

        let (tiny, compressed) = encode_header_segment(b"{}").unwrap();
        assert!(!compressed, "tiny headers should use the raw fallback");
        assert_eq!(tiny, b"{}");

        // A small compressed input cannot expand past the hard decoded-header cap.
        let bomb_source = vec![b'x'; MAX_HEADER_BYTES + 1];
        let mut encoder = DeflateEncoder::new(Vec::new(), Compression::fast());
        encoder.write_all(&bomb_source).unwrap();
        let bomb = encoder.finish().unwrap();
        let bomb_block = test_wrap_header(&bomb, &[], true);
        assert!(decode(&bomb_block).unwrap_err().contains("decompressed header exceeds"));
    }

    #[test]
    fn small_float_columns_use_raw_fallback_and_preserve_negative_zero() {
        let mut source = frames(1);
        source[0]["cpu"] = json!(-0.0_f64);
        let encoded = encode(&source, "one-frame").unwrap();
        let decoded = decode(&encoded.bytes).unwrap();
        let header = test_header(&encoded.bytes);
        assert_eq!(
            header.columns.iter().find(|column| column.path == "/cpu").unwrap().codec,
            ColumnCodec::Raw
        );
        assert_eq!(
            decoded.frames[0]["cpu"].as_f64().unwrap().to_bits(),
            (-0.0_f64).to_bits()
        );
    }

    #[test]
    fn corrupt_truncated_oversized_and_unknown_version_blocks_fail_closed() {
        let encoded = encode(&frames(8), "bad-block-test").unwrap();
        let mut corrupt = encoded.bytes.to_vec();
        *corrupt.last_mut().unwrap() ^= 0x80;
        assert!(decode(&corrupt).unwrap_err().contains("integrity"));
        assert!(decode(&encoded.bytes[..encoded.bytes.len() - 1]).is_err());
        assert!(decode(&vec![0; MAX_BLOCK_BYTES + 1]).is_err());

        let mut header = test_header(&encoded.bytes);
        header.version = VERSION + 1;
        let header_bytes = serde_json::to_vec(&header).unwrap();
        let field = u32::from_le_bytes(encoded.bytes[8..12].try_into().unwrap());
        let stored_len = (field & HEADER_LENGTH_MASK) as usize;
        let payload = &encoded.bytes[ENVELOPE_BYTES + stored_len..];
        let (stored_header, compressed) = encode_header_segment(&header_bytes).unwrap();
        let rebuilt = test_wrap_header(&stored_header, payload, compressed);
        assert!(decode(&rebuilt).unwrap_err().contains("unsupported block version"));
    }
}
