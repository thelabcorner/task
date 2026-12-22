//! Task agent application-message contract (the JSON payload layer).
//!
//! This crate is the shared, narrowly-scoped contract for the existing
//! v1 agent wire protocol (`{version,token,method,params}` requests and
//! `{ok,data?,error?}` responses). Principal decisions (see `CONTRACT.md`):
//!
//! * **Envelope + fixtures only.** `params` and `data` stay opaque
//!   [`serde_json::Value`]s. Business payload types remain owned by the
//!   server (`agent_api`) and the MCP client (`agent-mcp`); duplicating
//!   them here would create a third copy that drifts. VectorIPC similarly
//!   treats the payload as opaque bytes.
//! * **No serialization byte-format mandate.** Golden fixtures assert
//!   semantic shape after parsing; key order and whitespace are free.
//!   Only the product byte caps are normative.
//! * **Auth stays a single product authority in `agent_bridge`.** Token
//!   generation (per-enable 32-byte CSPRNG) and the constant-time compare
//!   deliberately do *not* live here. This crate exposes only a
//!   client-side token *shape* check (64 hex chars, mirroring the env
//!   validation in `agent-mcp`) and a redacted `Debug` for requests so a
//!   credential can never leak into logs via formatting.
//! * **Three version axes stay distinct:** product payload `version == 1`
//!   (here), VectorIPC wire `VIPC/1.0`, C ABI `1`. There is no in-band
//!   negotiation handshake in v1; the token rides in every request
//!   (no hello operation).

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// Product payload version (`WireRequest.version`). Distinct from the
/// VectorIPC wire version (`VIPC/1.0`) and the C ABI version (`1`).
pub const PAYLOAD_VERSION: u32 = 1;
/// Product cap: maximum serialized request size in bytes.
pub const MAX_REQUEST_BYTES: usize = 12_288;
/// Product cap: maximum serialized response size in bytes (nonzero).
pub const MAX_RESPONSE_BYTES: usize = 131_072;
/// The one sanctioned VectorIPC endpoint token (per-session singleton).
pub const ENDPOINT_TOKEN: &str = "task.snapshot";
/// Minimum application operation ID. This is a convention constant only:
/// the VectorIPC transport enforces neither the op range nor kind/op
/// combinations; the server adapter must enforce them at the app layer.
pub const APP_OPERATION_MIN: u32 = 0x0000_0100;

pub const OP_STATUS: u32 = 0x0000_0100;
pub const OP_FIND_PROCESSES: u32 = 0x0000_0101;
pub const OP_INSPECT_PROCESS: u32 = 0x0000_0102;
pub const OP_RECENT_HISTORY: u32 = 0x0000_0103;
pub const OP_OPEN_VIEW: u32 = 0x0000_0104;
pub const OP_FOCUS_PROCESS: u32 = 0x0000_0105;
pub const OP_UI_STATUS: u32 = 0x0000_0106;
pub const OP_TERMINATE_PROCESS: u32 = 0x00000110;
pub const OP_GET_PROCESS_PRIORITY: u32 = 0x00000111;
pub const OP_SET_PROCESS_PRIORITY: u32 = 0x00000112;
pub const OP_GET_PROCESS_AFFINITY: u32 = 0x00000113;
pub const OP_SET_PROCESS_AFFINITY: u32 = 0x00000114;
pub const OP_GET_PROCESS_EFFICIENCY_MODE: u32 = 0x00000115;
pub const OP_SET_PROCESS_EFFICIENCY_MODE: u32 = 0x00000116;
pub const OP_FIND_PORTS: u32 = 0x00000120;
pub const OP_GET_HARDWARE: u32 = 0x00000121;
pub const OP_GET_SERVICES: u32 = 0x00000122;
pub const OP_GET_STARTUP_ENTRIES: u32 = 0x00000123;

/// Native agent method registry; existing operation numbers are preserved.
pub const METHODS: [&str; 18] = [
    "status",
    "findProcesses",
    "inspectProcess",
    "recentHistory",
    "openView",
    "focusProcess",
    "uiStatus",
    "terminateProcess",
    "getProcessPriority",
    "setProcessPriority",
    "getProcessAffinity",
    "setProcessAffinity",
    "getProcessEfficiencyMode",
    "setProcessEfficiencyMode",
    "findPorts",
    "getHardware",
    "getServices",
    "getStartupEntries",
];

/// Map an application method name to its frozen VectorIPC operation ID.
pub fn operation_for_method(method: &str) -> Option<u32> {
    Some(match method {
        "status" => OP_STATUS,
        "findProcesses" => OP_FIND_PROCESSES,
        "inspectProcess" => OP_INSPECT_PROCESS,
        "recentHistory" => OP_RECENT_HISTORY,
        "openView" => OP_OPEN_VIEW,
        "focusProcess" => OP_FOCUS_PROCESS,
        "uiStatus" => OP_UI_STATUS,
        "terminateProcess" => OP_TERMINATE_PROCESS,
        "getProcessPriority" => OP_GET_PROCESS_PRIORITY,
        "setProcessPriority" => OP_SET_PROCESS_PRIORITY,
        "getProcessAffinity" => OP_GET_PROCESS_AFFINITY,
        "setProcessAffinity" => OP_SET_PROCESS_AFFINITY,
        "getProcessEfficiencyMode" => OP_GET_PROCESS_EFFICIENCY_MODE,
        "setProcessEfficiencyMode" => OP_SET_PROCESS_EFFICIENCY_MODE,
        "findPorts" => OP_FIND_PORTS,
        "getHardware" => OP_GET_HARDWARE,
        "getServices" => OP_GET_SERVICES,
        "getStartupEntries" => OP_GET_STARTUP_ENTRIES,
        _ => return None,
    })
}

/// Map a VectorIPC operation ID back to its method name. Operations
/// below [`APP_OPERATION_MIN`] and unknown operations above it have no
/// method mapping (the server adapter handles the former by closing
/// the channel with no dispatch, the latter as `UNKNOWN_METHOD`).
pub fn method_for_operation(operation: u32) -> Option<&'static str> {
    Some(match operation {
        OP_STATUS => "status",
        OP_FIND_PROCESSES => "findProcesses",
        OP_INSPECT_PROCESS => "inspectProcess",
        OP_RECENT_HISTORY => "recentHistory",
        OP_OPEN_VIEW => "openView",
        OP_FOCUS_PROCESS => "focusProcess",
        OP_UI_STATUS => "uiStatus",
        OP_TERMINATE_PROCESS => "terminateProcess",
        OP_GET_PROCESS_PRIORITY => "getProcessPriority",
        OP_SET_PROCESS_PRIORITY => "setProcessPriority",
        OP_GET_PROCESS_AFFINITY => "getProcessAffinity",
        OP_SET_PROCESS_AFFINITY => "setProcessAffinity",
        OP_GET_PROCESS_EFFICIENCY_MODE => "getProcessEfficiencyMode",
        OP_SET_PROCESS_EFFICIENCY_MODE => "setProcessEfficiencyMode",
        OP_FIND_PORTS => "findPorts",
        OP_GET_HARDWARE => "getHardware",
        OP_GET_SERVICES => "getServices",
        OP_GET_STARTUP_ENTRIES => "getStartupEntries",
        _ => return None,
    })
}

/// Whether a transport operation ID and an envelope method name agree
/// under the frozen table. This is the exact predicate the server
/// adapter enforces after auth-independent header conformance: a
/// *known* method carried on a *different known* operation is a
/// mismatch (close, no dispatch); operations with no mapping are not
/// matches for any method. Case-sensitive; unknown methods never match.
pub fn method_matches_operation(method: &str, operation: u32) -> bool {
    operation_for_method(method) == Some(operation)
}

/// Canonical endpoint-token grammar: ASCII `[A-Za-z0-9._-]`, length 1..=80.
/// Grammar-valid is not the same as sanctioned — see [`is_sanctioned_endpoint`].
pub fn is_valid_endpoint_token(token: &str) -> bool {
    !token.is_empty()
        && token.len() <= 80
        && token
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

/// Whether `token` is the one sanctioned endpoint ([`ENDPOINT_TOKEN`]).
pub fn is_sanctioned_endpoint(token: &str) -> bool {
    token == ENDPOINT_TOKEN
}

/// Client-side token *shape* check only (exactly 64 ASCII hex chars).
/// This is configuration validation mirroring `agent-mcp`'s env filter;
/// it is **not** authorization. The authoritative constant-time
/// comparison lives in `agent_bridge` and must not be replicated here.
pub fn has_token_shape(token: &str) -> bool {
    token.len() == 64 && token.bytes().all(|b| b.is_ascii_hexdigit())
}

/// Exact decimal FILETIME identity text: 1..=20 ASCII digits, carried as
/// a JSON string end-to-end (never a JavaScript number — values exceed
/// 2^53). Mirrors the server-side shape rule; live-instance validation
/// (PID + ticks against the latest snapshot) stays server-owned.
pub fn is_creation_ticks_text(text: &str) -> bool {
    !text.is_empty() && text.len() <= 20 && text.bytes().all(|b| b.is_ascii_digit())
}

/// Request envelope, server-side shape (`deny_unknown_fields`).
/// `params` defaults to `null` when absent; per-method params schemas
/// are owned and validated by the server/client crates.
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WireRequest {
    pub version: u32,
    pub token: String,
    pub method: String,
    #[serde(default)]
    pub params: Value,
}

/// Redacted `Debug`: the credential token is never printed.
impl std::fmt::Debug for WireRequest {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("WireRequest")
            .field("version", &self.version)
            .field("token", &"<redacted>")
            .field("token_len", &self.token.len())
            .field("method", &self.method)
            .field("params", &self.params)
            .finish()
    }
}

/// Response envelope. Serialize-only on the server historically; here it
/// is also deserializable for client-side validation and fixtures.
/// Deliberately **no** `deny_unknown_fields`: v1 clients tolerate
/// unknown fields inside `data` (opaque passthrough).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WireResponse {
    pub ok: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<WireError>,
}

/// Structured application error. Transport failures are a separate
/// domain and must never be synthesized into this shape by adapters
/// (except the documented client-local MCP codes, which live in the
/// client crate, not here).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WireError {
    pub code: String,
    pub message: String,
    pub retryable: bool,
}

impl WireError {
    pub fn new(code: impl Into<String>, message: impl Into<String>, retryable: bool) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
            retryable,
        }
    }
}

/// The frozen `FLAG_ERROR` equivalence: the VectorIPC `FLAG_ERROR` bit
/// is set **iff** the payload is an application error (`ok == false`).
/// Both peers enforce this in both directions; any disagreement
/// (flagged success, unflagged error, empty/unparseable payload under
/// either flag state) is a protocol error: no delivery, close channel.
pub fn response_matches_flag_error(flag_error_set: bool, response_ok: bool) -> bool {
    flag_error_set == !response_ok
}

/// Known application error codes (stable strings; `retryable` semantics
/// per code are pinned by the golden fixtures and the server source).
pub mod error_code {
    pub const INVALID_REQUEST: &str = "INVALID_REQUEST";
    pub const VERSION_MISMATCH: &str = "VERSION_MISMATCH";
    pub const NOT_AUTHORIZED: &str = "NOT_AUTHORIZED";
    pub const INVALID_PARAMETERS: &str = "INVALID_PARAMETERS";
    pub const INVALID_FRAME: &str = "INVALID_FRAME";
    pub const UNKNOWN_METHOD: &str = "UNKNOWN_METHOD";
    pub const UNKNOWN_NAVIGATION: &str = "UNKNOWN_NAVIGATION";
    pub const BAD_IDENTITY: &str = "BAD_IDENTITY";
    pub const BAD_LIMIT: &str = "BAD_LIMIT";
    pub const BAD_QUERY: &str = "BAD_QUERY";
    pub const BAD_CPU_FILTER: &str = "BAD_CPU_FILTER";
    pub const BAD_CURSOR: &str = "BAD_CURSOR";
    pub const STALE_CURSOR: &str = "STALE_CURSOR";
    pub const STALE_IDENTITY: &str = "STALE_IDENTITY";
    pub const PROCESS_NOT_FOUND: &str = "PROCESS_NOT_FOUND";
    pub const RECORDER_BUSY: &str = "RECORDER_BUSY";
    pub const SOURCE_BUSY: &str = "SOURCE_BUSY";
    pub const NOT_READY: &str = "NOT_READY";
    pub const UI_UNAVAILABLE: &str = "UI_UNAVAILABLE";
    pub const UI_BUSY: &str = "UI_BUSY";
    pub const SERIALIZATION_ERROR: &str = "SERIALIZATION_ERROR";
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn operation_table_round_trips() {
        for method in METHODS {
            let op = operation_for_method(method).expect("known method");
            assert!(op >= APP_OPERATION_MIN);
            assert_eq!(method_for_operation(op), Some(method));
        }
        assert_eq!(operation_for_method("nope"), None);
        assert_eq!(method_for_operation(0xFF), None);
        assert_eq!(method_for_operation(0x107), None);
    }

    #[test]
    fn method_operation_mismatch_never_matches() {
        for method in METHODS {
            let op = operation_for_method(method).unwrap();
            assert!(method_matches_operation(method, op));
            // Every other frozen op is a mismatch for this method.
            for other in METHODS.into_iter().map(|m| operation_for_method(m).unwrap()) {
                if other != op {
                    assert!(!method_matches_operation(method, other), "{method} on {other:#x}");
                }
            }
            assert!(!method_matches_operation(method, 0xFF));
            assert!(!method_matches_operation(method, 0x107));
        }
        assert!(!method_matches_operation("Status", OP_STATUS));
        assert!(!method_matches_operation("findprocesses", OP_FIND_PROCESSES));
        assert!(!method_matches_operation("", OP_STATUS));
    }

    #[test]
    fn token_shape_is_not_authorization() {
        assert!(has_token_shape(&"0".repeat(64)));
        assert!(!has_token_shape(&"0".repeat(63)));
        assert!(!has_token_shape(&"g".repeat(64)));
    }

    #[test]
    fn endpoint_grammar_vs_allowlist() {
        assert!(is_valid_endpoint_token(ENDPOINT_TOKEN));
        assert!(is_sanctioned_endpoint(ENDPOINT_TOKEN));
        assert!(is_valid_endpoint_token(".."));
        assert!(!is_sanctioned_endpoint(".."));
        assert!(!is_valid_endpoint_token(r"\\.\pipe\x"));
        assert!(!is_valid_endpoint_token(""));
        assert!(!is_valid_endpoint_token(&"a".repeat(81)));
    }

    #[test]
    fn creation_ticks_decimal_text() {
        assert!(is_creation_ticks_text("133500000000000000"));
        assert!(!is_creation_ticks_text(""));
        assert!(!is_creation_ticks_text("123456789012345678901"));
        assert!(!is_creation_ticks_text("12x"));
    }

    #[test]
    fn flag_error_equivalence() {
        assert!(response_matches_flag_error(true, false));
        assert!(response_matches_flag_error(false, true));
        assert!(!response_matches_flag_error(true, true));
        assert!(!response_matches_flag_error(false, false));
    }
}
