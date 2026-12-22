//! Golden-fixture tests: semantic shape after parse, never byte-exact
//! serialization (key order/whitespace are free; only caps are normative).

use serde_json::{json, Map, Value};
use task_ipc_contract::{
    error_code, is_creation_ticks_text, method_for_operation, operation_for_method, WireRequest,
    WireResponse, METHODS, OP_STATUS, PAYLOAD_VERSION,
};

fn load(file: &str) -> Map<String, Value> {
    let path = format!("{}/fixtures/{file}", env!("CARGO_MANIFEST_DIR"));
    let text = std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{path}: {e}"));
    let value: Value = serde_json::from_str(&text).expect("fixture file must be valid JSON");
    value.as_object().expect("fixture root object").clone()
}

fn cases(file: &str, key: &str) -> Vec<(String, Value)> {
    load(file)
        .into_iter()
        .map(|(name, case)| {
            let value = case
                .get(key)
                .unwrap_or_else(|| panic!("case {name} missing {key}"))
                .clone();
            (name, value)
        })
        .collect()
}

#[test]
fn all_methods_have_golden_requests() {
    let requests = cases("requests.json", "request");
    let mut seen = Vec::new();
    for (name, value) in &requests {
        let req: WireRequest =
            serde_json::from_value(value.clone()).unwrap_or_else(|e| panic!("{name}: {e}"));
        assert_eq!(req.version, PAYLOAD_VERSION, "{name}");
        assert!(METHODS.contains(&req.method.as_str()), "{name}: {}", req.method);
        seen.push(req.method.clone());
    }
    for method in METHODS {
        assert!(seen.contains(&method.to_string()), "missing golden request for {method}");
    }
}

#[test]
fn status_params_null_empty_and_missing_all_mean_no_params() {
    let requests: Map<String, Value> = cases("requests.json", "request").into_iter().collect();
    for name in ["status_params_null", "status_params_empty_object", "status_params_missing"] {
        let req: WireRequest = serde_json::from_value(requests[name].clone()).unwrap();
        assert_eq!(req.method, "status");
        assert!(
            req.params.is_null() || req.params == json!({}),
            "{name} params must be null or {{}} (any other params is UNKNOWN_METHOD server-side)"
        );
    }
}

#[test]
fn creation_ticks_are_decimal_strings_never_numbers() {
    let requests: Map<String, Value> = cases("requests.json", "request").into_iter().collect();
    for (name, field) in [
        ("inspect_process_with_ticks", "expectedCreationTicks"),
        ("focus_process", "creationTicks"),
    ] {
        let req: WireRequest = serde_json::from_value(requests[name].clone()).unwrap();
        let ticks = &req.params[field];
        assert!(ticks.is_string(), "{name}.{field} must be a JSON string, got {ticks}");
        let text = ticks.as_str().unwrap();
        assert!(is_creation_ticks_text(text), "{name}");
        // FILETIME-scale identity: exact as text, beyond JS safe integers.
        let parsed: u64 = text.parse().unwrap();
        assert!(parsed > 9_007_199_254_740_991, "{name} golden must exceed 2^53-1");
    }
    // The number form MUST fail String deserialization.
    #[derive(serde::Deserialize)]
    #[serde(rename_all = "camelCase", deny_unknown_fields)]
    struct Probe {
        #[allow(dead_code)]
        creation_ticks: String,
    }
    assert!(serde_json::from_value::<Probe>(json!({"creationTicks": 133500000000000000u64})).is_err());
    assert!(serde_json::from_value::<Probe>(json!({"creationTicks": "133500000000000000"})).is_ok());
}

#[test]
fn find_processes_null_fields_are_missing_equivalent() {
    let requests: Map<String, Value> = cases("requests.json", "request").into_iter().collect();
    let req: WireRequest = serde_json::from_value(requests["find_processes_full"].clone()).unwrap();
    for field in ["limit", "cursor", "minCpu", "minMemoryBytes"] {
        assert!(req.params[field].is_null(), "{field} golden must be explicit null");
    }
    let minimal: WireRequest =
        serde_json::from_value(requests["find_processes_minimal"].clone()).unwrap();
    assert_eq!(minimal.params, json!({}));
}

#[test]
fn request_envelope_rejects_unknown_fields() {
    let bad = json!({
        "version": 1, "token": "0".repeat(64), "method": "status", "params": {}, "extra": 1
    });
    assert!(serde_json::from_value::<WireRequest>(bad).is_err());
}

#[test]
fn request_debug_never_prints_token() {
    let token = "0".repeat(64);
    let req = WireRequest {
        version: 1,
        token: token.clone(),
        method: "status".into(),
        params: Value::Null,
    };
    let debug = format!("{req:?}");
    assert!(!debug.contains(&token), "Debug leaked credential: {debug}");
    assert!(debug.contains("<redacted>"));
}

#[test]
fn responses_parse_and_envelope_invariants_hold() {
    for (name, value) in cases("responses.json", "response") {
        let resp: WireResponse =
            serde_json::from_value(value.clone()).unwrap_or_else(|e| panic!("{name}: {e}"));
        if resp.ok {
            assert!(resp.error.is_none(), "{name}: ok=true must carry no error");
            assert!(resp.data.is_some(), "{name}: ok=true must carry data");
        } else {
            assert!(resp.data.is_none(), "{name}: ok=false must carry no data key");
            let err = resp.error.as_ref().unwrap_or_else(|| panic!("{name}: ok=false needs error"));
            assert!(!err.code.is_empty() && !err.message.is_empty(), "{name}");
        }
    }
}

#[test]
fn ui_status_idle_and_active_shapes_differ_as_pinned() {
    let responses: Map<String, Value> = cases("responses.json", "response").into_iter().collect();
    let idle = &responses["ui_status_idle"]["data"];
    assert_eq!(idle["state"], "idle");
    assert!(idle["requestId"].is_null());
    for key in ["ackProbe", "focusPid", "lastError"] {
        assert!(idle.get(key).is_none(), "idle shape must NOT contain {key}");
    }
    let active = &responses["ui_status_active"]["data"];
    for key in ["ackProbe", "focusPid", "lastError"] {
        assert!(active.get(key).is_some(), "active shape MUST contain {key}");
    }
    assert_eq!(active["state"], "pending");
    assert_eq!(active["confirmed"], false, "pending delivery is not confirmation");
}

#[test]
fn error_fixture_codes_and_retryability() {
    let responses: Map<String, Value> = cases("responses.json", "response").into_iter().collect();
    let err = |name: &str| responses[name]["error"].clone();
    assert_eq!(err("error_not_authorized")["code"], error_code::NOT_AUTHORIZED);
    assert_eq!(err("error_not_authorized")["retryable"], false);
    assert_eq!(err("error_invalid_frame")["code"], error_code::INVALID_FRAME);
    assert_eq!(err("error_invalid_frame")["retryable"], false);
    assert_eq!(err("error_stale_cursor")["code"], error_code::STALE_CURSOR);
    assert_eq!(err("error_stale_cursor")["retryable"], true);
    assert_eq!(err("error_unknown_method")["code"], error_code::UNKNOWN_METHOD);
    assert_eq!(err("error_unknown_method")["retryable"], false);
}

#[test]
fn cursor_and_pending_shapes_are_opaque_and_exact() {
    let responses: Map<String, Value> = cases("responses.json", "response").into_iter().collect();
    let row = &responses["find_processes_page"]["data"]["rows"][0];
    assert_eq!(row["creationTicks"], "133500000000000000");
    assert!(row["creationTicks"].is_string());
    let cursor = responses["find_processes_page"]["data"]["nextCursor"].as_str().unwrap();
    assert!(cursor.starts_with("v1:49:25:"), "cursor is v1:{{seq}}:{{offset}}:{{sig16}}, got {cursor}");
    assert_eq!(cursor.rsplit(':').next().unwrap().len(), 16);
    for name in ["open_view_pending", "focus_process_pending"] {
        let data = &responses[name]["data"];
        assert_eq!(data["state"], "pending", "{name}");
        assert_eq!(data["confirmed"], false, "{name}: delivery != confirmation");
        let rid = data["requestId"].as_u64().expect("requestId integer");
        assert!(rid <= 9_007_199_254_740_991, "{name}: requestId must be JS-safe");
    }
    assert_eq!(responses["focus_process_pending"]["data"]["focusPid"], 4242);
}

#[test]
fn exact_response_key_sets_match_current_source_shapes() {
    // Wave-2 exactness: key sets derive from current source structs
    // (agent_api.rs AgentStatus/AgentProcess/ProcessInspection/
    // HistoricalSummary/HistoryPage; monitor.rs ProcessRow;
    // monitor_history.rs RecorderHealth/HistoricalEvidence).
    let responses: Map<String, Value> = cases("responses.json", "response").into_iter().collect();
    let keys = |v: &Value| -> Vec<String> {
        let mut ks: Vec<String> = v.as_object().unwrap().keys().cloned().collect();
        ks.sort();
        ks
    };
    let expect = |actual: Vec<String>, wanted: &[&str]| {
        let mut w: Vec<String> = wanted.iter().map(|s| s.to_string()).collect();
        w.sort();
        assert_eq!(actual, w);
    };
    expect(keys(&responses["status_ok"]["data"]), &["version","sequence","capturedAt","snapshotAgeMs","reducedCadence","cpuSampleSource","processCount","cpuPercent","systemCpuReady","systemCpuSource","systemCpuObservation","systemCpuWindowAligned","totalMemoryBytes","usedMemoryBytes","agentMutationsAvailable"]);
    expect(keys(&responses["find_processes_page"]["data"]), &["sequence","capturedAt","snapshotAgeMs","reducedCadence","cpuSampleSource","totalMatches","returned","rows","nextCursor"]);
    expect(keys(&responses["find_processes_page"]["data"]["rows"][0]), &["pid","creationTicks","startedAt","name","cpuPercent","cpuReady","privateWorkingSetBytes","readBytesPerSec","writtenBytesPerSec","liveIdentityAvailable"]);
    expect(keys(&responses["inspect_process_ok"]["data"]), &["sequence","capturedAt","snapshotAgeMs","cpuSampleSource","systemIdlePseudoProcess","row"]);
    // Full ProcessRow serialization WITH cycleCpu/cpuTimeMs present (24 keys);
    // when those are None they are skipped (22 keys) — never emit null.
    expect(keys(&responses["inspect_process_ok"]["data"]["row"]), &["pid","parentPid","startedAt","creationTicks","name","executable","cpu","cpuReady","cycleCpu","cpuTimeMs","memory","workingSet","virtualMemory","readBytesPerSec","writtenBytesPerSec","readBytesTotal","writtenBytesTotal","threadCount","handleCount","basePriority","sessionId","pageFaults","peakWorkingSet","peakVirtualMemory"]);
    let hist = &responses["recent_history_page"]["data"];
    expect(keys(hist), &["source","recorder","sinceSequence","latestSequence","frames"]);
    expect(keys(&hist["recorder"]), &["retainedFrames","totalRecorded","overwrittenFrames","droppedForBackpressure","workerDisconnected","oldestSequence","newestSequence","newestAt"]);
    let frame = &hist["frames"][0];
    // cpuUtilityObservation skipped when None (17 of 18 keys present).
    assert!(frame.get("cpuUtilityObservation").is_none());
    expect(keys(frame), &["sequence","capturedAt","capturedMonoMs","durationMs","cpuPercent","systemCpuReady","systemCpuSource","systemCpuObservation","systemCpuWindowAligned","cpuUtilityPercent","memoryKind","usedMemoryBytes","processCount","totalIoBytesPerSec","reducedCadence","topCpu","evidence"]);
    expect(keys(&frame["evidence"][0]), &["id","name","group","unit","value","at","monoAtMs","sourceSequence","source"]);
    expect(keys(&frame["topCpu"][0]), &["pid","creationTicks","name","cpuPercent","memoryBytes","ioBytesPerSec","historicalOnly"]);
    for observ in [&responses["status_ok"]["data"]["systemCpuObservation"], &frame["systemCpuObservation"]] {
        if !observ.is_null() {
            expect(keys(observ), &["observedAt","observedMonoMs","intervalMs"]);
        }
    }
}

#[test]
fn ui_status_all_active_states_pin_shape_and_semantics() {
    // Wave-3: UiControl::status (agent_bridge.rs:195-210) emits exactly
    // four active states over one 7-key shape; idle is the 4-key shape.
    let responses: Map<String, Value> = cases("responses.json", "response").into_iter().collect();
    let active_keys = ["state", "requestId", "view", "confirmed", "ackProbe", "focusPid", "lastError"];
    let check = |name: &str, state: &str, confirmed: bool| {
        let data = &responses[name]["data"];
        let mut ks: Vec<String> = data.as_object().unwrap().keys().cloned().collect();
        ks.sort();
        let mut want: Vec<String> = active_keys.iter().map(|s| s.to_string()).collect();
        want.sort();
        assert_eq!(ks, want, "{name} key set");
        assert_eq!(data["state"], state, "{name}");
        assert_eq!(data["confirmed"], confirmed, "{name}");
        assert!(data["ackProbe"].is_number(), "{name} ackProbe integer");
    };
    check("ui_status_active", "pending", false);
    check("ui_status_confirmed", "confirmed", true);
    check("ui_status_not_found", "not_found", false);
    check("ui_status_expired", "expired", false);
    // not_found (rejected ack path) carries lastError; pending does not.
    assert!(responses["ui_status_not_found"]["data"]["lastError"].is_string());
    assert_eq!(responses["ui_status_not_found"]["data"]["ackProbe"], 6, "FAIL_CONFIRM");
    assert_eq!(responses["ui_status_confirmed"]["data"]["ackProbe"], 7, "OK_CONFIRMED");
    assert!(responses["ui_status_active"]["data"]["lastError"].is_null());
    // openView navigation has no focus target.
    assert!(responses["ui_status_expired"]["data"]["focusPid"].is_null());
    // Unknown/superseded id is a typed non-retryable error, not idle.
    let resp: WireResponse = serde_json::from_value(responses["error_unknown_navigation"].clone()).unwrap();
    assert!(!resp.ok);
    let err = resp.error.unwrap();
    assert_eq!(err.code, error_code::UNKNOWN_NAVIGATION);
    assert!(!err.retryable);
}

#[test]
fn operation_ids_match_golden_methods() {
    assert_eq!(operation_for_method("status"), Some(OP_STATUS));
    assert_eq!(method_for_operation(OP_STATUS), Some("status"));
    assert_eq!(operation_for_method("uiStatus"), Some(0x106));
    assert_eq!(method_for_operation(0x100), Some("status"));
}
