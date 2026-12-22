//! Canonical-bytes parity pins (Wave 4 handoff to integration/performance).
//!
//! Canonical form: `serde_json` compact serialization of the parsed
//! fixture document (object keys sorted — serde_json's default BTreeMap
//! ordering, no whitespace). `fixtures/canonical-bytes.json` records the
//! byte length and SHA-256 of those canonical bytes per case, generated
//! independently with Python `json.dumps(sort_keys=True, separators=
//! (",", ":"))` (see `domain-contract/wave4-revalidation-v1` for the
//! generator command). Parity harnesses (legacy pipe vs VectorIPC on the
//! same frozen payloads, B6) can compare against these digests without
//! adopting any wire-format mandate: the *transport* payload remains the
//! sender's chosen serialization; this only pins what *our* fixtures
//! canonicalize to.

use serde_json::{Map, Value};
use sha2::{Digest, Sha256};

fn load(file: &str) -> Map<String, Value> {
    let path = format!("{}/fixtures/{file}", env!("CARGO_MANIFEST_DIR"));
    let text = std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{path}: {e}"));
    serde_json::from_str::<Value>(&text)
        .unwrap_or_else(|e| panic!("{path}: {e}"))
        .as_object()
        .expect("root object")
        .clone()
}

#[test]
fn canonical_bytes_match_for_all_golden_and_adversarial_cases() {
    let canon_file = load("canonical-bytes.json");
    let mut checked = 0usize;
    for (source_file, inner_key) in [
        ("requests.json", "request"),
        ("responses.json", "response"),
        ("adversarial.json", "document"),
    ] {
        let source = load(source_file);
        let expected = canon_file[source_file].as_object().expect("canonical section");
        assert_eq!(
            expected.len(),
            source.len(),
            "{source_file}: canonical table must cover every case exactly once"
        );
        for (name, case) in &source {
            let doc = &case[inner_key];
            let bytes = serde_json::to_vec(doc).expect("canonical serialization must not fail");
            let pin = &expected[name];
            assert_eq!(bytes.len(), pin["bytes"].as_u64().unwrap() as usize, "{source_file}:{name} byte length");
            let digest = hex(&Sha256::digest(&bytes));
            assert_eq!(digest, pin["sha256"].as_str().unwrap(), "{source_file}:{name} sha256");
            checked += 1;
        }
    }
    assert_eq!(checked, 78, "23 requests + 16 responses + 39 adversarial");
}

#[test]
fn canonical_serialization_round_trips_semantically() {
    // Canonical bytes re-parse to the identical Value (no precision or
    // string fidelity loss — FILETIME strings stay strings).
    for (source_file, inner_key) in [("requests.json", "request"), ("responses.json", "response")] {
        for (name, case) in load(source_file) {
            let doc = case[inner_key].clone();
            let bytes = serde_json::to_vec(&doc).unwrap();
            let reparsed: Value = serde_json::from_slice(&bytes).unwrap();
            assert_eq!(reparsed, doc, "{source_file}:{name} roundtrip");
        }
    }
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}
