//! Adversarial domain fixtures (reseed revalidation).
//!
//! These pin *where* each malformed shape fails: envelope parse in this
//! crate, typed-param deserialization in the owning server/client
//! crates, or server semantic validation (`agent_bridge.execute` /
//! `agent_api`). The envelope is deliberately opaque above the request
//! header, so most param-level cases still parse as `WireRequest` —
//! the assertions below document the exact downstream failure class
//! against current source (`agent_bridge.rs`, `agent_api.rs`,
//! `vectoripc_server_adapter.rs`, `agent-mcp/src/main.rs`).

use serde_json::{json, Map, Value};
use task_ipc_contract::{
    has_token_shape, is_creation_ticks_text, method_matches_operation, operation_for_method,
    WireRequest, WireResponse, METHODS, OP_FIND_PROCESSES, OP_FOCUS_PROCESS, OP_INSPECT_PROCESS,
    OP_OPEN_VIEW, OP_RECENT_HISTORY, OP_STATUS, OP_UI_STATUS, PAYLOAD_VERSION,
};

fn adversarial() -> Map<String, Value> {
    let path = format!("{}/fixtures/adversarial.json", env!("CARGO_MANIFEST_DIR"));
    let text = std::fs::read_to_string(&path).expect("adversarial fixtures must exist");
    serde_json::from_str::<Value>(&text)
        .expect("adversarial fixtures valid JSON")
        .as_object()
        .expect("root object")
        .clone()
}

fn doc(name: &str) -> Value {
    adversarial()[name]["document"].clone()
}

fn expect(name: &str) -> String {
    adversarial()[name]["expect"].as_str().expect("expect string").to_string()
}

#[test]
fn envelope_parse_failures_are_rejected() {
    for name in [
        "version_string",
        "version_missing",
        "token_missing",
        "token_nonstring",
        "method_missing",
        "unknown_envelope_field",
    ] {
        assert_eq!(expect(name), "envelope_parse_fails", "{name}");
        assert!(
            serde_json::from_value::<WireRequest>(doc(name)).is_err(),
            "{name} must fail WireRequest parse"
        );
    }
    // Raw truncated / non-JSON payloads (poison-on-any-parse-failure class).
    for raw in ["", "{", "{\"version\":1,", "not json", "[]", "null"] {
        assert!(serde_json::from_slice::<WireRequest>(raw.as_bytes()).is_err(), "raw {raw:?}");
        assert!(serde_json::from_slice::<WireResponse>(raw.as_bytes()).is_err(), "raw resp {raw:?}");
    }
}

#[test]
fn envelope_parses_but_version_gate_is_server_side() {
    let req: WireRequest = serde_json::from_value(doc("version_two")).unwrap();
    assert_eq!(req.version, 2);
    assert_ne!(req.version, PAYLOAD_VERSION, "server must answer VERSION_MISMATCH");
}

#[test]
fn token_shape_never_authenticates() {
    let req: WireRequest = serde_json::from_value(doc("token_short_parses_but_shape_fails")).unwrap();
    assert!(!has_token_shape(&req.token), "short token shape must fail (shape only; server decides NOT_AUTHORIZED)");
    // Case-variant method: envelope parses, no operation mapping exists.
    let req: WireRequest = serde_json::from_value(doc("method_case_variant")).unwrap();
    assert_eq!(operation_for_method(&req.method), None);
    assert!(!method_matches_operation(&req.method, OP_STATUS));
}

#[test]
fn status_nonempty_params_pin_unknown_method_semantics() {
    let req: WireRequest = serde_json::from_value(doc("status_params_nonempty")).unwrap();
    assert_eq!(req.method, "status");
    assert!(req.params.is_object() && !req.params.as_object().unwrap().is_empty());
    // agent_bridge.rs:515 accepts only null|{} for status; anything else
    // falls through to UNKNOWN_METHOD. Pinned here as documentation-by-test.
}

#[test]
fn typed_param_type_confusions_fail_string_or_u32_deserialization() {
    // creationTicks as JSON number: envelope (opaque Value) parses, but
    // the owning String field rejects it — identity must stay decimal text.
    #[derive(serde::Deserialize)]
    #[serde(rename_all = "camelCase", deny_unknown_fields)]
    struct InspectProbe {
        #[allow(dead_code)]
        pid: u32,
        #[allow(dead_code)]
        expected_creation_ticks: Option<String>,
    }
    let envelope: WireRequest = serde_json::from_value(doc("inspect_ticks_number")).unwrap();
    assert!(envelope.params["expectedCreationTicks"].is_number());
    assert!(serde_json::from_value::<InspectProbe>(envelope.params.clone()).is_err());

    // pid type confusions all fail the owning u32 field.
    #[derive(serde::Deserialize)]
    #[serde(rename_all = "camelCase", deny_unknown_fields)]
    struct PidProbe {
        #[allow(dead_code)]
        pid: u32,
    }
    for name in ["inspect_pid_string", "inspect_pid_negative", "inspect_pid_float", "inspect_pid_above_u32"] {
        let envelope: WireRequest = serde_json::from_value(doc(name)).unwrap();
        assert!(
            serde_json::from_value::<PidProbe>(envelope.params.clone()).is_err(),
            "{name} must fail u32 pid deserialization"
        );
    }
}

#[test]
fn creation_ticks_shape_vs_numeric_overflow_are_distinct() {
    for name in ["inspect_ticks_empty", "inspect_ticks_21_digits", "inspect_ticks_nondigit"] {
        let envelope: WireRequest = serde_json::from_value(doc(name)).unwrap();
        let text = envelope.params["expectedCreationTicks"].as_str().unwrap();
        assert!(!is_creation_ticks_text(text), "{name} must fail decimal-text shape");
    }
    // 20 nines: shape-valid (server compares strings, never parses u64),
    // yet numerically overflows u64 — proves identity is text, not a number.
    let envelope: WireRequest = serde_json::from_value(doc("inspect_ticks_overflow_text")).unwrap();
    let text = envelope.params["expectedCreationTicks"].as_str().unwrap();
    assert!(is_creation_ticks_text(text));
    assert!(text.parse::<u64>().is_err(), "overflow text must not be treated as a number");
    // u64::MAX text: shape-valid and parses exactly.
    assert!(is_creation_ticks_text("18446744073709551615"));
    assert_eq!("18446744073709551615".parse::<u64>().unwrap(), u64::MAX);
}

#[test]
fn numeric_param_semantics_are_pinned() {
    // findProcesses limit bounds are server semantic validation (BAD_LIMIT 1..=100).
    for (name, limit) in [("find_limit_zero", 0u64), ("find_limit_101", 101u64)] {
        let envelope: WireRequest = serde_json::from_value(doc(name)).unwrap();
        assert_eq!(envelope.params["limit"].as_u64(), Some(limit), "{name}");
        assert!(!(1..=100).contains(&limit), "{name} outside server 1..=100");
    }
    // focusProcess requires pid > 4 (server BAD_IDENTITY otherwise).
    let envelope: WireRequest = serde_json::from_value(doc("focus_pid_four")).unwrap();
    assert_eq!(envelope.params["pid"].as_u64(), Some(4));
    assert!(is_creation_ticks_text(envelope.params["creationTicks"].as_str().unwrap()));
    // minCpu above 100 is server BAD_CPU_FILTER territory.
    let envelope: WireRequest = serde_json::from_value(doc("find_min_cpu_over_100")).unwrap();
    assert!(envelope.params["minCpu"].as_f64().unwrap() > 100.0);
    // requestId above JS-safe range violates the 48-bit session-seed invariant.
    let envelope: WireRequest = serde_json::from_value(doc("ui_status_requestid_above_js_safe")).unwrap();
    assert_eq!(envelope.params["requestId"].as_u64(), Some(9_007_199_254_740_993));
    assert!(envelope.params["requestId"].as_u64().unwrap() > 9_007_199_254_740_991);
}

#[test]
fn enum_and_string_param_confusions_stay_stringly_typed() {
    // sort/view enums are snake_case; camelCase/PascalCase/unknown values
    // fail owning-enum deserialization server/client-side.
    for name in ["find_sort_camelcase", "open_view_unknown", "open_view_pascalcase"] {
        let envelope: WireRequest = serde_json::from_value(doc(name)).unwrap();
        let params = envelope.params.as_object().unwrap();
        for v in params.values() {
            assert!(v.is_string(), "{name} value must be the (invalid) string itself");
        }
    }
    let envelope: WireRequest = serde_json::from_value(doc("ui_status_requestid_string")).unwrap();
    assert!(envelope.params["requestId"].is_string(), "requestId must be integer, not string");
    let envelope: WireRequest = serde_json::from_value(doc("find_limit_string")).unwrap();
    assert!(envelope.params["limit"].is_string(), "limit must be integer, not string");
}

#[test]
fn method_operation_mismatch_matrix_is_closed() {
    // Known method on a different known op: mismatch (server adapter
    // breaks/closes, no dispatch — vectoripc_server_adapter.rs:246).
    let pairs = [
        ("status", OP_STATUS),
        ("findProcesses", OP_FIND_PROCESSES),
        ("inspectProcess", OP_INSPECT_PROCESS),
        ("recentHistory", OP_RECENT_HISTORY),
        ("openView", OP_OPEN_VIEW),
        ("focusProcess", OP_FOCUS_PROCESS),
        ("uiStatus", OP_UI_STATUS),
        ("terminateProcess", task_ipc_contract::OP_TERMINATE_PROCESS),
        ("getProcessPriority", task_ipc_contract::OP_GET_PROCESS_PRIORITY),
        ("setProcessPriority", task_ipc_contract::OP_SET_PROCESS_PRIORITY),
        ("getProcessAffinity", task_ipc_contract::OP_GET_PROCESS_AFFINITY),
        ("setProcessAffinity", task_ipc_contract::OP_SET_PROCESS_AFFINITY),
        ("getProcessEfficiencyMode", task_ipc_contract::OP_GET_PROCESS_EFFICIENCY_MODE),
        ("setProcessEfficiencyMode", task_ipc_contract::OP_SET_PROCESS_EFFICIENCY_MODE),
        ("findPorts", task_ipc_contract::OP_FIND_PORTS),
        ("getHardware", task_ipc_contract::OP_GET_HARDWARE),
        ("getServices", task_ipc_contract::OP_GET_SERVICES),
        ("getStartupEntries", task_ipc_contract::OP_GET_STARTUP_ENTRIES),
    ];
    assert_eq!(pairs.len(), METHODS.len());
    for (method, op) in pairs {
        assert!(method_matches_operation(method, op), "{method}@{op:#x}");
        assert!(!method_matches_operation(method, op ^ 1), "{method} must not match neighbouring op");
        assert!(!method_matches_operation(method, 0x107), "{method} must not match unassigned op");
        assert!(!method_matches_operation(method, 0x00), "{method} must not match reserved op");
    }
}

#[test]
fn response_envelope_parse_failures() {
    for name in ["resp_ok_missing", "resp_ok_string", "resp_error_missing_retryable", "resp_error_retryable_string"] {
        assert!(
            serde_json::from_value::<WireResponse>(doc(name)).is_err(),
            "{name} must fail WireResponse parse"
        );
    }
}

#[test]
fn response_inconsistencies_parse_but_are_flagged_by_shape() {
    // ok:true + error present: parses tolerantly; success payloads must
    // not carry an error (adapters deliver data only when ok:true).
    let resp: WireResponse = serde_json::from_value(doc("resp_ok_true_with_error")).unwrap();
    assert!(resp.ok && resp.error.is_some() && resp.data.is_some());
    // ok:false + data present: parses tolerantly; error path must not
    // deliver data as success.
    let resp: WireResponse = serde_json::from_value(doc("resp_ok_false_with_data")).unwrap();
    assert!(!resp.ok && resp.data.is_some() && resp.error.is_some());
    // ok:false with NO error: parses (error defaults None) but is a
    // contract violation — server adapter breaks (close) on this shape
    // (vectoripc_server_adapter.rs:269), client poisons on parse class.
    let resp: WireResponse = serde_json::from_value(doc("resp_ok_false_no_error")).unwrap();
    assert!(!resp.ok && resp.error.is_none());
}

#[test]
fn response_unknown_fields_tolerated_v1() {
    for name in ["resp_unknown_top_level_field", "resp_error_unknown_field"] {
        assert_eq!(expect(name), "response_parses_tolerated_v1");
        assert!(serde_json::from_value::<WireResponse>(doc(name)).is_ok(), "{name}");
    }
}

#[test]
fn cursor_strings_remain_opaque_at_domain_layer() {
    // Domain layer never interprets cursors: any string is opaque here;
    // generation/fingerprint validation is server-owned (agent_api).
    for cursor in [
        "",
        "v2:49:0:abc",
        "v1:49:0:xyz",
        "v1:49:0:0123456789ABCDEF",
        "v1:99999999999999999999999:0:0123456789abcdef",
        "v1:49:25:0123456789abcdef",
    ] {
        let req = json!({
            "version": 1, "token": "0".repeat(64), "method": "findProcesses",
            "params": {"cursor": cursor}
        });
        let parsed: WireRequest = serde_json::from_value(req).unwrap();
        assert_eq!(parsed.params["cursor"], cursor, "cursor must pass through byte-identical");
    }
}
