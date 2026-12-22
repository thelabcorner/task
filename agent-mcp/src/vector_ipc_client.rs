//! VectorIPC client for the Task MCP stdio sidecar — NEW MODULE ONLY.
//!
//! Wiring (integrator lane, not done here): `main.rs` adds
//! `mod vector_ipc_client;` and calls [`VectorIpcClient::execute`] from the
//! existing tool handlers, mapping [`ExecuteError`] onto the existing
//! `CallToolResult` shapes (`structured_error` for
//! [`ExecuteError::Application`]). The legacy named-pipe path in `main.rs`
//! stays byte-for-byte the default until the VectorIPC lane is proven.
//!
//! ## Frozen-by-architecture decisions this module implements
//! Preliminary freeze `architecture/freeze-decisions-pending-vipc-audit`
//! (final freeze withheld pending the vipc-audit canonical-ABI gate):
//! - Env selection (`architecture/env-and-correlation-decision`,
//!   superseding the earlier presence sketch): `TASK_MCP_TRANSPORT`
//!   exact lowercase `legacy|vectoripc` (unset => legacy; any other or
//!   empty value => `NOT_CONFIGURED`). `TASK_MCP_VIPC_ENDPOINT` is
//!   required in vectoripc mode with NO default (token grammar
//!   `[A-Za-z0-9._-]` 1..=80, sanctioned value `task.snapshot`;
//!   backslash/full-path => `NOT_CONFIGURED`, never passed raw to
//!   `CreateFileW`). `TASK_MCP_PIPE` is legacy-only and never
//!   reinterpreted as a VectorIPC endpoint; a cross-mode variable set
//!   in the wrong mode => `NOT_CONFIGURED` (single authority,
//!   fail-closed). `TASK_MCP_TOKEN` unchanged in both modes. Mode is
//!   fixed at startup; no silent fallback.
//! - SYSTEM ACE is dropped for the VectorIPC lane (canonical
//!   current-user-only DACL). The legacy pipe keeps SYSTEM only in legacy
//!   mode. This module claims no DACL/SQOS change of its own: SQOS
//!   (`SECURITY_IDENTIFICATION`) lives in the native `vipc_client_connect`
//!   the integrator's concrete link calls.
//! - Auth is the per-request 256-bit token inside the existing JSON
//!   envelope (`{version:1, token, method, params}`) — no hello operation.
//!   VectorIPC transport ACLs are not authentication.
//! - App operations `0x100..=0x106`, endpoint `task.snapshot`, and the
//!   product caps (request <= 12288, response <= 131072) are
//!   preliminary-accepted from the task-audit proposal. They are injected
//!   via [`AppOperations`] / [`ClientConfig`] (validated `>= 0x100`,
//!   distinct) rather than hard-coded as unchangeable, so the final
//!   architecture freeze can adjust them without a rewrite.
//!
//! ## Concurrency / deadline discipline
//! - The native C ABI (`vipc_client_connect` / `vipc_channel_send` /
//!   `vipc_channel_receive`) is blocking. It never runs on the Tokio
//!   reactor: a single dedicated worker thread owns the factory and the
//!   channel and executes jobs sequentially (serialized requests; no
//!   multiplexing is claimed).
//! - One finite overall deadline (default 6s, mirroring the legacy MCP
//!   timeout) spans attach + send + receive. Every native phase receives
//!   only the remaining milliseconds (minimum 1ms; `timeout_ms == 0` is
//!   never passed).
//! - Attach-only retry mirrors the legacy pipe client: connect failures
//!   that are busy/not-found are retried at most 6 times with 20ms pauses,
//!   only before any send, only within the same deadline.
//! - Once a send has been attempted, the request may have been delivered.
//!   No error path resends it. Transport failure destroys the channel
//!   (on the worker thread, after the in-flight native call returns —
//!   never racing it) and the next *new* caller request reconnects.
//!   Client-side timeout waiting for the worker poisons this client:
//!   subsequent calls fail `TASK_UNAVAILABLE` until a new client is built.
//! - Receive uses a caller-owned fixed 131072-byte buffer. Lengths are
//!   never trusted for allocation. Oversize dispositions
//!   (`architecture/invalid-frame-client-disposition`,
//!   `architecture/oversize-disposition-decision`):
//!   - RESPONSE larger than the 131072 product cap
//!     (`VIPC_ERR_BUFFER_TOO_SMALL`; the C layer drains the frame) is
//!     a client-local protocol error (`BAD_RESPONSE`) + channel
//!     close — transport sync-preservation does not override the
//!     product-cap close rule. The next request uses a fresh channel.
//!   - A parseable `INVALID_FRAME` application error (server request-
//!     oversize disposition) is delivered to the caller as an app
//!     error, after which the client locally abandons the channel
//!     (atomic close-request flag consumed by the worker before the
//!     next job — never occupying the depth-1 job queue slot) so the
//!     next request
//!     re-attaches on a fresh channel. It never relies on the
//!     server's close propagating, and never resends.
//!   - Any parse failure in VectorIPC mode poisons the client
//!     (`architecture/g1-parse-failure-ratification`): neither
//!     flagged nor unflagged unparseable payloads can prove the
//!     frozen `FLAG_ERROR <=> ok:false` equivalence, so nothing is
//!     delivered beyond the client-local `BAD_RESPONSE`.
//!
//! ## Native link contract (integrator implements over vectoripc-sys)
//! [`BlockingLinkFactory`] / [`BlockingChannel`] mirror
//! `vectoripc-sys::raw` (`vipc.h` ABI v1) exactly:
//! `connect(endpoint, timeout_ms)`, `send(&vipc_message{kind=REQUEST,
//! flags=0, operation, payload_size, correlation_id}, payload,
//! timeout_ms)`, `receive(&mut vipc_message, buffer, capacity,
//! &mut out_size, timeout_ms)`, `vipc_channel_destroy` in `close`/Drop
//! on the worker thread only.

use serde_json::{json, Value};
#[cfg(test)]
use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex as StdMutex, OnceLock};
use std::time::{Duration, Instant};

/// Product request cap (legacy `main.rs` 12 KiB limit), enforced before send.
pub const MAX_REQUEST_BYTES: usize = 12_288;
/// Product response cap (legacy `main.rs` 128 KiB limit), enforced as the
/// fixed receive-buffer capacity — never sized from an untrusted header.
pub const MAX_RESPONSE_BYTES: usize = 131_072;
/// Single overall deadline across attach + send + receive (legacy 6s).
pub const DEFAULT_TIMEOUT: Duration = Duration::from_secs(6);
/// Product validation ceiling for the overall deadline (G6): the
/// legacy 6s class with integrator headroom, far below the native
/// 24h `VIPC_TIMEOUT_MAX_MS` ceiling. A misconfigured 24h deadline is
/// rejected at construction instead of silently accepted.
pub const PRODUCT_TIMEOUT_MAX: Duration = Duration::from_secs(30);
/// Sanctioned VectorIPC endpoint allowlist (architecture freeze:
/// allowlist of one for this product). Grammar-valid but
/// non-sanctioned tokens are rejected in [`ClientConfig::validate`]
/// so a token can never be presented to a misdirected endpoint.
pub const SANCTIONED_ENDPOINT: &str = "task.snapshot";
/// Attach retries after the first attempt (legacy loop: `attempts >= 6`).
pub const ATTACH_MAX_RETRIES: usize = 6;
/// Pause between attach attempts (legacy 20ms).
pub const ATTACH_RETRY_DELAY: Duration = Duration::from_millis(20);
/// Task payload envelope version (distinct from wire `VIPC/1.0`).
pub const PAYLOAD_VERSION: u32 = 1;
/// This module's config struct version.
pub const CONFIG_VERSION: u32 = 1;
/// `VIPC_APP_OPERATION_MIN` (vipc_protocol.h): app ops live at `>= 0x100`.
pub const APP_OPERATION_MIN: u32 = 0x0000_0100;
/// `VIPC_ENDPOINT_MAX` (vipc.h).
pub const ENDPOINT_MAX_BYTES: usize = 80;
/// `VIPC_KIND_REQUEST` / `VIPC_KIND_RESPONSE` (vipc_protocol.h).
/// ABI mirror table: entries the worker does not itself reference are
/// kept for the native-link/integrator surface (binary-crate
/// dead-code lint would otherwise fire on the documented set).
#[allow(dead_code)]
pub const WIRE_KIND_REQUEST: u32 = 1;
pub const WIRE_KIND_RESPONSE: u32 = 2;
/// `VIPC_FLAG_ERROR` — the only defined wire flag.
#[allow(dead_code)]
pub const WIRE_FLAG_NONE: u32 = 0;
pub const WIRE_FLAG_ERROR: u32 = 1 << 0;
/// `VIPC_FLAG_KNOWN_MASK` — any other response flag bit fails closed.
pub const WIRE_FLAG_KNOWN_MASK: u32 = WIRE_FLAG_ERROR;

// vipc.h status values the mapping below depends on (ABI v1).
// ABI mirror table (see WIRE_KIND_REQUEST note): unused entries are
// the documented native status set the mapping/tests reference by name.
#[allow(dead_code)]
pub const STATUS_OK: u32 = 0;
#[allow(dead_code)]
pub const STATUS_INVALID_ENDPOINT: u32 = 2;
#[allow(dead_code)]
pub const STATUS_NOT_CONNECTED: u32 = 5;
#[allow(dead_code)]
pub const STATUS_BUSY: u32 = 6;
pub const STATUS_TIMEOUT: u32 = 7;
/// `VIPC_ERR_CANCEL_STUCK`: cancel settle failed; channel quarantined
/// by the native layer. Terminal for this channel: never reused,
/// never attach-retried (candidate-outcome matrix, Wave 8).
#[allow(dead_code)]
pub const STATUS_CANCEL_STUCK: u32 = 8;
#[allow(dead_code)]
pub const STATUS_ACCESS_DENIED: u32 = 9;
pub const STATUS_ENDPOINT_NOT_FOUND: u32 = 10;
/// `VIPC_ERR_ENDPOINT_BUSY`: all endpoint instances occupied at
/// native connect — the real attach-contention condition (verified
/// against `vectoripc-sys` `VIPC_ERR_ENDPOINT_BUSY`). Distinct from
/// `STATUS_BUSY` (6), which is same-direction slot misuse inside an
/// established channel and is NEVER attach-retried.
pub const STATUS_ENDPOINT_BUSY: u32 = 11;
#[allow(dead_code)]
pub const STATUS_PEER_CLOSED: u32 = 13;
/// `VIPC_ERR_IO`: generic native I/O failure. Terminal for this
/// channel under the candidate matrix (destroy, fresh attach next).
#[allow(dead_code)]
pub const STATUS_IO: u32 = 14;
#[allow(dead_code)]
pub const STATUS_PAYLOAD_TOO_LARGE: u32 = 18;
pub const STATUS_BUFFER_TOO_SMALL: u32 = 19;

// ---------------------------------------------------------------------------
// App operations (task-audit §8.2 proposal, preliminary-accepted by
// architecture pending the vipc-audit gate; injectable, validated).
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AppOperations {
    pub status: u32,
    pub find_processes: u32,
    pub inspect_process: u32,
    pub recent_history: u32,
    pub open_view: u32,
    pub focus_process: u32,
    pub ui_status: u32,
    pub terminate_process: u32,
    pub get_process_priority: u32,
    pub set_process_priority: u32,
    pub get_process_affinity: u32,
    pub set_process_affinity: u32,
    pub get_process_efficiency_mode: u32,
    pub set_process_efficiency_mode: u32,
    pub find_ports: u32,
    pub get_hardware: u32,
    pub get_services: u32,
    pub get_startup_entries: u32,
}

impl AppOperations {
    /// Task-audit §8.2 proposed mapping. NOT a unilateral freeze by this
    /// module: architecture preliminary-accepted these values pending the
    /// vipc-audit gate; the integrator/architecture lane can override.
    pub const fn proposed() -> Self {
        Self {
            status: 0x0000_0100,
            find_processes: 0x0000_0101,
            inspect_process: 0x0000_0102,
            recent_history: 0x0000_0103,
            open_view: 0x0000_0104,
            focus_process: 0x0000_0105,
            ui_status: 0x0000_0106,
            terminate_process: 0x00000110,
            get_process_priority: 0x00000111,
            set_process_priority: 0x00000112,
            get_process_affinity: 0x00000113,
            set_process_affinity: 0x00000114,
            get_process_efficiency_mode: 0x00000115,
            set_process_efficiency_mode: 0x00000116,
            find_ports: 0x00000120,
            get_hardware: 0x00000121,
            get_services: 0x00000122,
            get_startup_entries: 0x00000123,
        }
    }

    pub fn all(&self) -> [u32; 18] {
        [
            self.status,
            self.find_processes,
            self.inspect_process,
            self.recent_history,
            self.open_view,
            self.focus_process,
            self.ui_status,
            self.terminate_process,
            self.get_process_priority,
            self.set_process_priority,
            self.get_process_affinity,
            self.set_process_affinity,
            self.get_process_efficiency_mode,
            self.set_process_efficiency_mode,
            self.find_ports,
            self.get_hardware,
            self.get_services,
            self.get_startup_entries,
        ]
    }

    /// Every op must be application-owned (`>= 0x100`) and distinct.
    pub fn validate(&self) -> bool {
        let ops = self.all();
        ops.iter().all(|&op| op >= APP_OPERATION_MIN)
            && (0..ops.len()).all(|i| (i + 1..ops.len()).all(|j| ops[i] != ops[j]))
    }

    /// The seven-method allowlist shared with `agent_bridge` dispatch.
    pub fn for_method(&self, method: &str) -> Option<u32> {
        Some(match method {
            "status" => self.status,
            "findProcesses" => self.find_processes,
            "inspectProcess" => self.inspect_process,
            "recentHistory" => self.recent_history,
            "openView" => self.open_view,
            "focusProcess" => self.focus_process,
            "uiStatus" => self.ui_status,
            "terminateProcess" => self.terminate_process,
            "getProcessPriority" => self.get_process_priority,
            "setProcessPriority" => self.set_process_priority,
            "getProcessAffinity" => self.get_process_affinity,
            "setProcessAffinity" => self.set_process_affinity,
            "getProcessEfficiencyMode" => self.get_process_efficiency_mode,
            "setProcessEfficiencyMode" => self.set_process_efficiency_mode,
            "findPorts" => self.find_ports,
            "getHardware" => self.get_hardware,
            "getServices" => self.get_services,
            "getStartupEntries" => self.get_startup_entries,
            _ => return None,
        })
    }
}

// ---------------------------------------------------------------------------
// Config: explicit transport selection, versioned, fail-closed.
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TransportSelection {
    LegacyPipe,
    VectorIpc,
}

#[derive(Clone, PartialEq)]
pub struct ClientConfig {
    pub config_version: u32,
    pub transport: TransportSelection,
    /// 64-hex per-enable token. Never logged; [`ClientConfig`]’s `Debug`
    /// redacts it. Carried only inside the payload envelope.
    pub token: String,
    /// Legacy named-pipe path. Required iff transport is `LegacyPipe`;
    /// ignored (and its presence rejected) in VectorIPC mode.
    pub legacy_pipe: Option<String>,
    /// VectorIPC endpoint token (e.g. `task.snapshot`). Required iff
    /// transport is `VectorIpc`. A product name, never a path/secret.
    pub vipc_endpoint: Option<String>,
    pub operations: AppOperations,
    /// Finite overall deadline. Default [`DEFAULT_TIMEOUT`].
    pub timeout: Duration,
}

impl std::fmt::Debug for ClientConfig {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ClientConfig")
            .field("config_version", &self.config_version)
            .field("transport", &self.transport)
            .field("token", &"<redacted>")
            // Legacy pipe names embed token[..16]: never print them.
            .field(
                "legacy_pipe",
                &self.legacy_pipe.as_ref().map(|_| "<redacted>"),
            )
            .field("vipc_endpoint", &self.vipc_endpoint)
            .field("operations", &self.operations)
            .field("timeout", &self.timeout)
            .finish()
    }
}

/// Legacy env validation, mirror of `main.rs` pipe filtering.
fn legacy_pipe_is_valid(pipe: &str) -> bool {
    pipe.starts_with(r"\\.\pipe\task-agent-") && pipe.len() < 150
}

/// Legacy env validation, mirror of `main.rs` token filtering.
fn token_is_valid(token: &str) -> bool {
    token.len() == 64 && token.bytes().all(|b| b.is_ascii_hexdigit())
}

/// `vipc_endpoint_is_valid` grammar (vipc_status.c): ASCII
/// `[A-Za-z0-9._-]`, length 1..=80.
fn endpoint_grammar_is_valid(endpoint: &str) -> bool {
    !endpoint.is_empty()
        && endpoint.len() <= ENDPOINT_MAX_BYTES
        && endpoint
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

/// Endpoint secrets guard: token material must never appear in the
/// (discoverable) endpoint name. Rejects the token itself, any endpoint
/// containing the token, and any endpoint that is a >=8-char substring
/// of the token (legacy pipe names embedded `token[..16]`).
fn endpoint_embeds_token_material(endpoint: &str, token: &str) -> bool {
    if endpoint == token || endpoint.contains(token) {
        return true;
    }
    endpoint.len() >= 8 && token.contains(endpoint)
}

impl ClientConfig {
    pub fn validate(&self) -> Result<(), CallError> {
        if self.config_version != CONFIG_VERSION
            || !token_is_valid(&self.token)
            || self.timeout.is_zero()
            // Finite product bound (G6), far below the native 24h ceiling.
            || self.timeout > PRODUCT_TIMEOUT_MAX
            || !self.operations.validate()
        {
            return Err(CallError::NotConfigured);
        }
        match self.transport {
            TransportSelection::LegacyPipe => {
                let valid = self
                    .legacy_pipe
                    .as_deref()
                    .is_some_and(legacy_pipe_is_valid)
                    && self.vipc_endpoint.is_none();
                if !valid {
                    return Err(CallError::NotConfigured);
                }
            }
            TransportSelection::VectorIpc => {
                let valid = self
                    .vipc_endpoint
                    .as_deref()
                    .is_some_and(|e| {
                        endpoint_grammar_is_valid(e)
                            && e == SANCTIONED_ENDPOINT
                            && !endpoint_embeds_token_material(e, &self.token)
                    })
                    && self.legacy_pipe.is_none();
                if !valid {
                    return Err(CallError::NotConfigured);
                }
            }
        }
        Ok(())
    }

    /// Build from environment via an injected getter (testable without
    /// touching process env). Frozen selection semantics
    /// (`architecture/env-and-correlation-decision`):
    /// `TASK_MCP_TRANSPORT` exact lowercase `legacy|vectoripc`
    /// (unset => legacy; any other or empty value =>
    /// `NOT_CONFIGURED`); `TASK_MCP_VIPC_ENDPOINT` required with no
    /// default in vectoripc mode; `TASK_MCP_PIPE` legacy-only, never
    /// reinterpreted as a VectorIPC endpoint; a cross-mode variable
    /// set => `NOT_CONFIGURED` (single authority, fail-closed);
    /// `TASK_MCP_TOKEN` required either way. Mode is fixed at
    /// startup — no silent transport fallback.
    pub fn from_env_with<F: Fn(&str) -> Option<String>>(get: F) -> Result<Self, CallError> {
        let token = get("TASK_MCP_TOKEN").filter(|s| !s.is_empty());
        let pipe = get("TASK_MCP_PIPE").filter(|s| !s.is_empty());
        let endpoint = get("TASK_MCP_VIPC_ENDPOINT").filter(|s| !s.is_empty());
        // Explicit transport selection: unset defaults to legacy (the
        // pre-existing behavior); any other value, including empty,
        // fail-closed. A cross-mode variable (endpoint in legacy mode,
        // pipe in vectoripc mode) is NOT_CONFIGURED — single authority.
        let transport = match get("TASK_MCP_TRANSPORT").as_deref() {
            None | Some("legacy") => TransportSelection::LegacyPipe,
            Some("vectoripc") => TransportSelection::VectorIpc,
            Some(_) => return Err(CallError::NotConfigured),
        };
        let (legacy_pipe, vipc_endpoint) = match transport {
            TransportSelection::LegacyPipe if endpoint.is_none() => (pipe, None),
            TransportSelection::VectorIpc if pipe.is_none() => (None, endpoint),
            _ => return Err(CallError::NotConfigured),
        };
        let config = Self {
            config_version: CONFIG_VERSION,
            transport,
            token: token.unwrap_or_default(),
            legacy_pipe,
            vipc_endpoint,
            operations: AppOperations::proposed(),
            timeout: DEFAULT_TIMEOUT,
        };
        config.validate()?;
        Ok(config)
    }
}

// ---------------------------------------------------------------------------
// Errors: the six preserved MCP typed codes, plus app-response passthrough.
// ---------------------------------------------------------------------------

/// Client-side failures. `code()`/`retryable()`/`message()` preserve the
/// legacy `main.rs` `result_error` contract exactly.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CallError {
    NotConfigured,
    Encode,
    RequestTooLarge,
    BadResponse,
    TaskUnavailable,
    Timeout,
}

impl CallError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::NotConfigured => "NOT_CONFIGURED",
            Self::Encode => "ENCODE_ERROR",
            Self::RequestTooLarge => "REQUEST_TOO_LARGE",
            Self::BadResponse => "BAD_RESPONSE",
            Self::TaskUnavailable => "TASK_UNAVAILABLE",
            Self::Timeout => "TIMEOUT",
        }
    }

    pub fn retryable(&self) -> bool {
        matches!(
            self,
            Self::BadResponse | Self::TaskUnavailable | Self::Timeout
        )
    }

    pub fn message(&self) -> &'static str {
        match self {
            Self::NotConfigured => {
                "Client is not configured; provide a valid TASK_MCP_TOKEN with TASK_MCP_TRANSPORT=legacy (+TASK_MCP_PIPE) or TASK_MCP_TRANSPORT=vectoripc (+TASK_MCP_VIPC_ENDPOINT)."
            }
            Self::Encode => "Could not encode request.",
            Self::RequestTooLarge => "Request exceeds Task's 12 KiB limit.",
            Self::BadResponse => "Task returned an invalid response.",
            Self::TaskUnavailable => {
                "Cannot communicate with this running Task instance; verify agent access is enabled and connection parameters are current."
            }
            Self::Timeout => {
                "Task did not respond within the configured deadline; inspect the connection before retrying an action that may already have been delivered."
            }
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum ExecuteError {
    /// Complete server `WireResponse` JSON with `ok:false`. The integrator
    /// returns it via the legacy `CallToolResult::structured_error`
    /// passthrough — application errors are not transport errors.
    Application(Value),
    /// Transport/client failure with a preserved typed code.
    Call(CallError),
    /// Method outside the seven-method allowlist. Rejected before any
    /// send; the integrator must never call with an unknown method (its
    /// tool schemas only produce allowlisted methods).
    UnsupportedMethod(String),
}

// ---------------------------------------------------------------------------
// Blocking native-link traits (integrator implements over vectoripc-sys).
// ---------------------------------------------------------------------------

/// Mirror of `vipc_error` (vipc.h ABI v1): fixed-width status/phase/code.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LinkError {
    pub status: u32,
    pub phase: u32,
    pub platform_code: u32,
}

impl LinkError {
    pub const fn new(status: u32, phase: u32, platform_code: u32) -> Self {
        Self {
            status,
            phase,
            platform_code,
        }
    }

    /// Attach-phase failures worth the bounded pre-send retry:
    /// `ENDPOINT_BUSY` (all endpoint instances occupied — the native
    /// attach-contention signal) and `ENDPOINT_NOT_FOUND` (listener
    /// not yet bound). `STATUS_BUSY` (6) is same-direction slot misuse
    /// on an established channel, not an attach condition, and is
    /// deliberately NOT retryable here. Never retry after send.
    pub fn is_attach_retryable(&self) -> bool {
        matches!(
            self.status,
            STATUS_ENDPOINT_BUSY | STATUS_ENDPOINT_NOT_FOUND
        )
    }

    pub fn is_buffer_too_small(&self) -> bool {
        self.status == STATUS_BUFFER_TOO_SMALL
    }

    pub fn is_timeout(&self) -> bool {
        self.status == STATUS_TIMEOUT
    }
}

/// Header fields of one received frame (mirror of `vipc_message` minus
/// `payload_size`, which the worker derives from the copied length and
/// cross-checks against the fixed receive capacity).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ReceivedFrame {
    pub kind: u32,
    pub flags: u32,
    pub operation: u32,
    pub correlation_id: u64,
    pub payload_len: usize,
}

/// One connected VectorIPC channel. Owned and driven exclusively by this
/// module's worker thread: implementations are never called concurrently
/// and `close` is never invoked while a `send`/`receive` is in flight
/// (the worker destroys channels only between jobs), satisfying the
/// `vipc.h` destroy-not-racing rule by construction.
pub trait BlockingChannel: Send {
    /// `vipc_channel_send` with message `{kind: REQUEST, flags: 0,
    /// operation, payload_size: payload.len(), correlation_id}`.
    /// `timeout_ms` is finite (remaining overall deadline, >= 1).
    /// An error here means delivery is ambiguous: the caller must not
    /// retry this request on any channel.
    fn send(
        &mut self,
        operation: u32,
        correlation_id: u64,
        payload: &[u8],
        timeout_ms: u32,
    ) -> Result<(), LinkError>;

    /// `vipc_channel_receive` into the caller-owned `buffer` (capacity is
    /// the fixed product cap). Implementations must pass `buffer.len()`
    /// as the capacity and must never size any allocation from a frame
    /// header. On `VIPC_ERR_BUFFER_TOO_SMALL` the native layer has
    /// already drained the frame; the channel stays synchronized.
    fn receive(
        &mut self,
        buffer: &mut [u8],
        timeout_ms: u32,
    ) -> Result<ReceivedFrame, LinkError>;

    /// Destroy the native channel (`vipc_channel_destroy`). Worker-thread
    /// only, between jobs. Default no-op for impls that destroy in Drop.
    fn close(&mut self) {}
}

/// `vipc_client_connect(endpoint, timeout_ms, &mut channel, &mut error)`.
/// The native client opens with `SECURITY_SQOS_PRESENT |
/// SECURITY_IDENTIFICATION` (canonical, vipc_win_pipe.c); this module
/// makes no SQOS claim for the legacy pipe path.
pub trait BlockingLinkFactory: Send {
    fn connect(
        &self,
        endpoint: &str,
        timeout_ms: u32,
    ) -> Result<Box<dyn BlockingChannel>, LinkError>;
}

// ---------------------------------------------------------------------------
// Client: serialized async facade over one bounded worker thread.
// ---------------------------------------------------------------------------

struct Job {
    operation: u32,
    correlation_id: u64,
    payload: Vec<u8>,
    deadline: Instant,
    reply: tokio::sync::oneshot::Sender<WorkerReply>,
    /// Wave11 discriminator: worker stamps send/recv completion only
    /// when the caller enabled phase timing (env-gated, off by default).
    phase_timing: bool,
}

enum WorkerReply {
    Response {
        frame: ReceivedFrame,
        payload: Vec<u8>,
        /// Wave11 phase stamps (worker thread): send completed /
        /// receive completed. `None` unless phase timing enabled.
        send_done: Option<Instant>,
        recv_done: Option<Instant>,
    },
    /// `delivered` is true once a send was attempted: the request may
    /// have reached the server and must never be replayed.
    Failed {
        error: LinkError,
        delivered: bool,
    },
    /// Overall deadline expired before the named phase could start.
    DeadlineBeforeSend,
}

struct Inner {
    job_tx: StdMutex<Option<mpsc::SyncSender<Job>>>,
    worker: StdMutex<Option<std::thread::JoinHandle<()>>>,
    poisoned: AtomicBool,
    gate: tokio::sync::Mutex<()>,
    next_correlation: AtomicU64,
    /// Atomic channel-abandon request (INVALID_FRAME disposition),
    /// consumed by the worker before the next job. Deliberately NOT a
    /// queue message: a CloseChannel occupying the depth-1 job slot
    /// made the legitimate next job see Full and poison the client
    /// (coordinator cross-layer race, v3.3). The flag costs no slot.
    close_requested: Arc<AtomicBool>,
}

pub struct VectorIpcClient {
    config: ClientConfig,
    inner: Arc<Inner>,
}

/// Wave11 B6 discriminator (performance/wave11-analysis-v1):
/// optional per-call phase timestamps so a bench driver can split
/// client scheduling (gate/queue) from transport (worker send +
/// framed receive) from reply wake. Enabled only by
/// `TASK_MCP_PHASE_TIMING=1`; lines go to **stderr** (stdout is
/// reserved for MCP protocol). Flag off: no stamps are taken in
/// the worker and nothing is logged — zero behavior change.
fn phase_timing_enabled() -> bool {
    static ENABLED: OnceLock<bool> = OnceLock::new();
    *ENABLED.get_or_init(|| {
        std::env::var("TASK_MCP_PHASE_TIMING").ok().as_deref() == Some("1")
    })
}

fn format_phase_timing(
    method: &str,
    t0: Instant,
    gate: Instant,
    queued: Instant,
    send_done: Option<Instant>,
    recv_done: Option<Instant>,
    replied: Instant,
) -> String {
    let us = |from: Instant, to: Instant| to.saturating_duration_since(from).as_micros();
    let send = send_done.unwrap_or(queued);
    let recv = recv_done.unwrap_or(send);
    format!(
        "phase_timing method={method} gate_us={} queue_us={} send_us={} recv_us={} reply_us={} total_us={}",
        us(t0, gate),
        us(gate, queued),
        us(queued, send),
        us(send, recv),
        us(recv, replied),
        us(t0, replied),
    )
}

fn remaining_ms(deadline: Instant) -> Option<u32> {
    let now = Instant::now();
    if now >= deadline {
        return None;
    }
    // Ceil to whole ms so a sub-ms remainder still yields a finite 1ms
    // native timeout instead of the ambiguous timeout_ms=0.
    let ms = deadline.saturating_duration_since(now).as_millis();
    Some(u32::try_from(ms).unwrap_or(u32::MAX).max(1))
}

fn worker_loop(
    mut factory: Box<dyn BlockingLinkFactory>,
    endpoint: String,
    close_requested: Arc<AtomicBool>,
    job_rx: mpsc::Receiver<Job>,
) {
    let mut channel: Option<Box<dyn BlockingChannel>> = None;
    let mut buffer = vec![0u8; MAX_RESPONSE_BYTES];
    while let Ok(job) = job_rx.recv() {
        // Atomic abandon handshake: consume a pending close request
        // BEFORE running the next job, so the fresh job re-attaches
        // on a new channel. No queue slot is consumed by closing,
        // so the next job can never observe a spurious Full.
        if close_requested.swap(false, Ordering::SeqCst) {
            destroy_channel(&mut channel);
        }
        let reply = run_job(&mut factory, &endpoint, &mut channel, &mut buffer, &job);
        let _ = job.reply.send(reply);
    }
    if let Some(mut ch) = channel.take() {
        ch.close();
    }
}

fn destroy_channel(channel: &mut Option<Box<dyn BlockingChannel>>) {
    if let Some(mut ch) = channel.take() {
        ch.close();
    }
}

fn run_job(
    factory: &mut Box<dyn BlockingLinkFactory>,
    endpoint: &str,
    channel: &mut Option<Box<dyn BlockingChannel>>,
    buffer: &mut [u8],
    job: &Job,
) -> WorkerReply {
    // Attach phase (only when no channel is held): bounded retry of
    // busy/not-found, strictly before any send, within the same deadline.
    if channel.is_none() {
        let mut retries = 0usize;
        loop {
            let Some(ms) = remaining_ms(job.deadline) else {
                return WorkerReply::DeadlineBeforeSend;
            };
            match factory.connect(endpoint, ms) {
                Ok(ch) => {
                    *channel = Some(ch);
                    break;
                }
                Err(e) => {
                    if !e.is_attach_retryable() || retries >= ATTACH_MAX_RETRIES {
                        return WorkerReply::Failed {
                            error: e,
                            delivered: false,
                        };
                    }
                    retries += 1;
                    let pause = ATTACH_RETRY_DELAY
                        .min(job.deadline.saturating_duration_since(Instant::now()));
                    if pause.is_zero() {
                        return WorkerReply::DeadlineBeforeSend;
                    }
                    std::thread::sleep(pause);
                }
            }
        }
    }
    let ch = channel.as_mut().expect("channel connected above");

    // Send phase: once attempted, delivery is ambiguous on any error.
    let Some(ms) = remaining_ms(job.deadline) else {
        return WorkerReply::DeadlineBeforeSend;
    };
    if let Err(e) = ch.send(job.operation, job.correlation_id, &job.payload, ms) {
        let reply = WorkerReply::Failed {
            error: e,
            delivered: true,
        };
        destroy_channel(channel);
        return reply;
    }
    let send_done = job.phase_timing.then(Instant::now);

    // Receive phase into the fixed-capacity caller buffer.
    let Some(ms) = remaining_ms(job.deadline) else {
        // Bytes are already on the wire: poison the channel, never replay.
        destroy_channel(channel);
        return WorkerReply::Failed {
            error: LinkError::new(STATUS_TIMEOUT, 0, 0),
            delivered: true,
        };
    };
    match ch.receive(buffer, ms) {
        Ok(frame) => {
            if frame.payload_len > buffer.len() {
                // Trait-contract violation: never trust a length that
                // exceeds the capacity we handed over.
                destroy_channel(channel);
                return WorkerReply::Failed {
                    error: LinkError::new(STATUS_BUFFER_TOO_SMALL, 0, 0),
                    delivered: true,
                };
            }
            WorkerReply::Response {
                payload: buffer[..frame.payload_len].to_vec(),
                frame,
                send_done,
                recv_done: job.phase_timing.then(Instant::now),
            }
        }
        Err(e) => {
            let reply = WorkerReply::Failed {
                error: e,
                delivered: true,
            };
            // Any receive error destroys the channel, including
            // BUFFER_TOO_SMALL: response-oversize is a protocol error
            // + close under the frozen disposition (the conforming
            // server never emits it). Fresh attach on the next job.
            destroy_channel(channel);
            reply
        }
    }
}

impl VectorIpcClient {
    /// Build a VectorIPC-mode client. Rejects legacy-transport config:
    /// the legacy pipe path stays in `main.rs` until parity is proven.
    pub fn new(
        config: ClientConfig,
        factory: impl BlockingLinkFactory + 'static,
    ) -> Result<Self, CallError> {
        config.validate()?;
        if config.transport != TransportSelection::VectorIpc {
            return Err(CallError::NotConfigured);
        }
        let endpoint = config.vipc_endpoint.clone().expect("validated");
        let inner = Arc::new(Inner {
            job_tx: StdMutex::new(None),
            worker: StdMutex::new(None),
            poisoned: AtomicBool::new(false),
            gate: tokio::sync::Mutex::new(()),
            next_correlation: AtomicU64::new(1),
            close_requested: Arc::new(AtomicBool::new(false)),
        });
        // Bounded queue (depth 1 job): the single-in-flight gate
        // already bounds queued work to one job; the bounded channel
        // makes that invariant structural instead of conventional.
        // Channel abandonment is an atomic flag consumed by the
        // worker before the next job — it never occupies a queue
        // slot, so the next try_send cannot see a spurious Full.
        // Sends use try_send — Full/Disconnected fail closed (poison)
        // rather than ever blocking the Tokio reactor.
        let (tx, rx) = mpsc::sync_channel::<Job>(1);
        let close_requested = Arc::clone(&inner.close_requested);
        let handle = std::thread::Builder::new()
            .name("task-vectoripc-client".to_string())
            .spawn(move || worker_loop(Box::new(factory), endpoint, close_requested, rx))
            .map_err(|_| CallError::TaskUnavailable)?;
        *inner.job_tx.lock().expect("job_tx lock") = Some(tx);
        *inner.worker.lock().expect("worker lock") = Some(handle);
        Ok(Self { config, inner })
    }

    fn next_correlation(&self) -> u64 {
        loop {
            let v = self.inner.next_correlation.fetch_add(1, Ordering::SeqCst);
            if v != 0 {
                return v;
            }
        }
    }

    /// Abandon the current channel without poisoning the client: set
    /// the atomic close-request flag; the worker consumes it before
    /// the next job (destroying the channel on its own thread) and
    /// that job re-attaches fresh. Used for the INVALID_FRAME
    /// disposition; never relies on the server's close propagating,
    /// and never occupies the depth-1 job queue slot.
    fn abandon_channel(&self) {
        self.inner
            .close_requested
            .store(true, Ordering::SeqCst);
    }

    /// Poison this client: drop the job sender so the worker exits after
    /// its current (deadline-bounded) native call, and fail fast thereafter.
    fn poison(&self) {
        self.inner.poisoned.store(true, Ordering::SeqCst);
        if let Ok(mut tx) = self.inner.job_tx.lock() {
            tx.take();
        }
    }

    pub fn is_poisoned(&self) -> bool {
        self.inner.poisoned.load(Ordering::SeqCst)
    }

    pub fn replacement(&self, factory: impl BlockingLinkFactory + 'static) -> Result<Self, CallError> {
        Self::new(self.config.clone(), factory)
    }

    /// Shut the worker down: no new jobs, the in-flight native call (if
    /// any) returns within its own deadline, the channel is destroyed on
    /// the worker thread, then the thread is joined off-reactor.
    // Lifecycle API for the integration owner (join worker on
    // shutdown); exercised by tests, not yet by main.rs wiring.
    #[allow(dead_code)]
    pub async fn close(&self) {
        self.poison();
        let handle = self
            .inner
            .worker
            .lock()
            .ok()
            .and_then(|mut slot| slot.take());
        if let Some(handle) = handle {
            let _ = tokio::task::spawn_blocking(move || {
                let _ = handle.join();
            })
            .await;
        }
    }

    /// Execute one allowlisted method. On success returns the server
    /// `data` value (opaque `Value`: exact FILETIME strings and the
    /// `state:"pending"` UI-ack shape pass through untouched). On an
    /// application error returns the complete server response value.
    pub async fn execute(&self, method: &str, params: Value) -> Result<Value, ExecuteError> {
        if self.inner.poisoned.load(Ordering::SeqCst) {
            return Err(CallError::TaskUnavailable.into());
        }
        let Some(operation) = self.config.operations.for_method(method) else {
            return Err(ExecuteError::UnsupportedMethod(method.to_string()));
        };
        let payload = build_payload(&self.config.token, method, params)
            .map_err(ExecuteError::Call)?;
        if payload.len() > MAX_REQUEST_BYTES {
            return Err(CallError::RequestTooLarge.into());
        }
        let deadline = Instant::now() + self.config.timeout;
        // Wave11 phase timing (env-gated; off by default = no stamps,
        // no log, identical behavior). t0 anchors gate segment.
        let timing = phase_timing_enabled();
        let t0 = timing.then(Instant::now);

        // Single-in-flight gate: serialized requests (legacy semantics),
        // deadline-bounded event-driven acquisition (tokio Mutex; no
        // polling sleep anywhere in the async reply path — the last
        // 1ms CAS sleep is gone, closing ss12.14's client-polling
        // attribution for the remaining floor as far as this module
        // can). A queued caller times out at the same overall
        // deadline without sending.
        let _gate = match tokio::time::timeout_at(
            tokio::time::Instant::from_std(deadline),
            self.inner.gate.lock(),
        )
        .await
        {
            Ok(guard) => guard,
            Err(_elapsed) => return Err(CallError::Timeout.into()),
        };
        let t_gate = t0.map(|_| Instant::now());
        // Allocate correlation only after gate acquisition (G5) so
        // allocation order matches send order under concurrency.
        let correlation_id = self.next_correlation();

        if self.inner.poisoned.load(Ordering::SeqCst) {
            return Err(CallError::TaskUnavailable.into());
        }
        if Instant::now() >= deadline {
            return Err(CallError::Timeout.into());
        }
        let (reply_tx, reply_rx) = tokio::sync::oneshot::channel::<WorkerReply>();
        let job = Job {
            operation,
            correlation_id,
            payload,
            deadline,
            reply: reply_tx,
            phase_timing: timing,
        };
        let sent = {
            let guard = self.inner.job_tx.lock().expect("job_tx lock");
            match guard.as_ref() {
                // try_send: queue depth 1 by gate invariant; Full =
                // invariant broken = nothing delivered, fail closed.
                Some(tx) => tx.try_send(job).is_ok(),
                None => false,
            }
        };
        if !sent {
            self.poison();
            return Err(CallError::TaskUnavailable.into());
        }
        let t_queued = t0.map(|_| Instant::now());

        // Await the worker reply event-driven within the same overall
        // deadline — no polling. (A 1ms sleep-poll loop quantized to
        // ~15.6ms Windows timer ticks dominated per-call latency in
        // B6 measurement; oneshot wakes on the worker's send.) On
        // timeout the request may already have been delivered: poison
        // and never replay. Closed channel (worker gone) likewise
        // poisons fail-closed.
        let reply = match tokio::time::timeout_at(
            tokio::time::Instant::from_std(deadline),
            reply_rx,
        )
        .await
        {
            Ok(Ok(reply)) => reply,
            Ok(Err(_closed)) => {
                self.poison();
                return Err(CallError::TaskUnavailable.into());
            }
            Err(_elapsed) => {
                self.poison();
                return Err(CallError::Timeout.into());
            }
        };

        match reply {
            WorkerReply::DeadlineBeforeSend => Err(CallError::Timeout.into()),
            WorkerReply::Failed { error, delivered } => {
                let _ = delivered; // worker already destroyed the channel; never replayed
                if error.is_buffer_too_small() {
                    // Response exceeded the product cap (native layer
                    // drained the frame); worker destroyed the channel
                    // under the ratified oversize disposition. Fresh
                    // attach on the next execute; never resend this one.
                    Err(CallError::BadResponse.into())
                } else if error.is_timeout() {
                    Err(CallError::Timeout.into())
                } else {
                    // Attach failures and post-send transport failures
                    // alike: nothing is resent by this client.
                    Err(CallError::TaskUnavailable.into())
                }
            }
            WorkerReply::Response {
                frame,
                payload,
                send_done,
                recv_done,
            } => {
                // Wave11: emit phase segments to stderr only (stdout
                // is MCP protocol). Successful transport path only;
                // error paths keep existing typed returns silently.
                if let (Some(t0), Some(t_gate), Some(t_queued)) = (t0, t_gate, t_queued) {
                    eprintln!(
                        "{}",
                        format_phase_timing(
                            method,
                            t0,
                            t_gate,
                            t_queued,
                            send_done,
                            recv_done,
                            Instant::now(),
                        )
                    );
                }
                // Fail-closed wire validation: kind, correlation echo,
                // operation echo, flags mask. Any violation poisons the
                // client (stream trust is broken; never reinterpret).
                if frame.kind != WIRE_KIND_RESPONSE
                    || frame.correlation_id == 0
                    || frame.correlation_id != correlation_id
                    || frame.operation != operation
                    || frame.flags & !WIRE_FLAG_KNOWN_MASK != 0
                    || payload.is_empty()
                    || payload.len() > MAX_RESPONSE_BYTES
                {
                    self.poison();
                    return Err(CallError::BadResponse.into());
                }
                // Semantic shape, mirroring legacy `main.rs` handling:
                // ok:true -> data (or Null); ok:false -> whole response
                // as structured error; anything else -> BAD_RESPONSE.
                // Server contract: FLAG_ERROR is set iff payload
                // ok:false (adapter-synthesized pre-dispatch errors
                // included). Any flag/payload-ok mismatch is a
                // fail-closed protocol error: poison, deliver nothing.
                let flag_error = frame.flags & WIRE_FLAG_ERROR != 0;
                let Ok(value) = serde_json::from_slice::<Value>(&payload) else {
                    // G1 ratified (`architecture/g1-parse-failure-
                    // ratification`): poison-on-any-parse-failure in
                    // VIPC mode. Unparseable payload — flagged or not —
                    // cannot prove the frozen FLAG_ERROR<=>ok:false
                    // equivalence (NONE must pair with parseable
                    // ok:true), so: no delivery, poison/close, client-
                    // local BAD_RESPONSE; next request needs a fresh
                    // client/channel (attach-only). Legacy per-request
                    // BAD_RESPONSE-continue does not transfer.
                    let _ = flag_error;
                    self.poison();
                    return Err(CallError::BadResponse.into());
                };
                let flag_consistent = matches!(
                    (flag_error, value.get("ok")),
                    (false, Some(Value::Bool(true))) | (true, Some(Value::Bool(false)))
                );
                if !flag_consistent {
                    self.poison();
                    return Err(CallError::BadResponse.into());
                }
                match value.get("ok") {
                    Some(Value::Bool(true)) => {
                        Ok(value.get("data").cloned().unwrap_or(Value::Null))
                    }
                    Some(Value::Bool(false)) => {
                        // INVALID_FRAME exception (frozen): deliver the
                        // app error, THEN locally abandon the channel —
                        // server close-after-response is never relied
                        // on. All other app errors continue the channel.
                        let invalid_frame = value.pointer("/error/code")
                            == Some(&Value::String("INVALID_FRAME".to_string()));
                        if invalid_frame {
                            self.abandon_channel();
                        }
                        Err(ExecuteError::Application(value))
                    }
                    _ => Err(CallError::BadResponse.into()),
                }
            }
        }
    }
}

impl Drop for VectorIpcClient {
    fn drop(&mut self) {
        // Signal shutdown; the worker finishes its current bounded native
        // call, destroys the channel on its own thread, then exits. The
        // JoinHandle is dropped (detached) — `close()` is the joining API.
        self.inner.poisoned.store(true, Ordering::SeqCst);
        if let Ok(mut tx) = self.inner.job_tx.lock() {
            tx.take();
        }
    }
}

impl From<CallError> for ExecuteError {
    fn from(error: CallError) -> Self {
        ExecuteError::Call(error)
    }
}

/// Legacy envelope, byte-identical shape to `main.rs`:
/// `{"version":1,"token":…,"method":…,"params":…}`. The token exists
/// only inside this payload (server-side constant-time checked); it is
/// never placed in the endpoint and never logged by this module.
fn build_payload(token: &str, method: &str, params: Value) -> Result<Vec<u8>, CallError> {
    serde_json::to_vec(&json!({
        "version": PAYLOAD_VERSION,
        "token": token,
        "method": method,
        "params": params,
    }))
    .map_err(|_| CallError::Encode)
}

// ---------------------------------------------------------------------------
// Isolated fixture tests: scripted fake blocking link, no live Task, no
// OS pipes, no credentials beyond the fixture token below.
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;

    const FIXTURE_TOKEN: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

    #[derive(Debug, Clone)]
    enum RecvScript {
        Frame {
            kind: u32,
            flags: u32,
            operation: Option<u32>,
            correlation: Option<u64>,
            payload: Vec<u8>,
        },
        Fail(LinkError),
        Sleep {
            delay: Duration,
            honor_timeout: bool,
            payload: Vec<u8>,
        },
        /// Per-receive script sequence (last element repeats): models
        /// a persistent channel whose behaviour changes mid-stream
        /// (e.g. healthy responses, then peer death).
        Sequence(VecDeque<RecvScript>),
    }

    #[derive(Debug, Clone)]
    struct ChanScript {
        send_err: Option<LinkError>,
        recv: RecvScript,
    }

    fn ok_payload(data: Value) -> Vec<u8> {
        serde_json::to_vec(&json!({"ok":true,"data":data})).unwrap()
    }

    fn frame(recv: RecvScript) -> ChanScript {
        ChanScript {
            send_err: None,
            recv,
        }
    }

    #[derive(Default)]
    struct Counters {
        connects: AtomicUsize,
        sends: AtomicUsize,
        closes: AtomicUsize,
        in_flight: AtomicUsize,
        max_in_flight: AtomicUsize,
        capacities: StdMutex<Vec<usize>>,
        timeouts: StdMutex<Vec<u32>>,
        payloads: StdMutex<Vec<Vec<u8>>>,
        operations: StdMutex<Vec<u32>>,
        correlations: StdMutex<Vec<u64>>,
    }

    struct FakeFactory {
        outcomes: StdMutex<VecDeque<Result<ChanScript, LinkError>>>,
        counters: Arc<Counters>,
    }

    impl BlockingLinkFactory for FakeFactory {
        fn connect(
            &self,
            _endpoint: &str,
            _timeout_ms: u32,
        ) -> Result<Box<dyn BlockingChannel>, LinkError> {
            self.counters.connects.fetch_add(1, Ordering::SeqCst);
            let mut guard = self.outcomes.lock().unwrap();
            match guard.pop_front() {
                Some(Ok(script)) => Ok(Box::new(FakeChannel {
                    script,
                    counters: Arc::clone(&self.counters),
                    last_operation: 0,
                    last_correlation: 0,
                })),
                Some(Err(e)) => Err(e),
                None => Err(LinkError::new(STATUS_ENDPOINT_NOT_FOUND, 5, 0)),
            }
        }
    }

    struct FakeChannel {
        script: ChanScript,
        counters: Arc<Counters>,
        last_operation: u32,
        last_correlation: u64,
    }

    impl FakeChannel {
        fn fill(&self, buffer: &mut [u8], payload: &[u8]) -> Result<ReceivedFrame, LinkError> {
            if payload.len() > buffer.len() {
                return Err(LinkError::new(STATUS_BUFFER_TOO_SMALL, 9, 0));
            }
            buffer[..payload.len()].copy_from_slice(payload);
            Ok(ReceivedFrame {
                kind: WIRE_KIND_RESPONSE,
                flags: WIRE_FLAG_NONE,
                operation: self.last_operation,
                correlation_id: self.last_correlation,
                payload_len: payload.len(),
            })
        }
    }

    impl BlockingChannel for FakeChannel {
        fn send(
            &mut self,
            operation: u32,
            correlation_id: u64,
            payload: &[u8],
            timeout_ms: u32,
        ) -> Result<(), LinkError> {
            self.counters.sends.fetch_add(1, Ordering::SeqCst);
            self.counters.operations.lock().unwrap().push(operation);
            self.counters.correlations.lock().unwrap().push(correlation_id);
            self.counters.payloads.lock().unwrap().push(payload.to_vec());
            self.counters.timeouts.lock().unwrap().push(timeout_ms);
            self.last_operation = operation;
            self.last_correlation = correlation_id;
            match self.script.send_err {
                Some(e) => Err(e),
                None => Ok(()),
            }
        }

        fn receive(
            &mut self,
            buffer: &mut [u8],
            timeout_ms: u32,
        ) -> Result<ReceivedFrame, LinkError> {
            self.counters.capacities.lock().unwrap().push(buffer.len());
            self.counters.timeouts.lock().unwrap().push(timeout_ms);
            let now_in_flight = self.counters.in_flight.fetch_add(1, Ordering::SeqCst) + 1;
            self.counters
                .max_in_flight
                .fetch_max(now_in_flight, Ordering::SeqCst);
            // Resolve Sequence scripts: pop front while >1 remain,
            // otherwise repeat the last element indefinitely.
            let script = match &mut self.script.recv {
                RecvScript::Sequence(queue) => {
                    if queue.len() > 1 {
                        queue.pop_front().expect("sequence len > 1")
                    } else {
                        queue.front().expect("sequence nonempty").clone()
                    }
                }
                other => other.clone(),
            };
            let result = match &script {
                RecvScript::Fail(e) => Err(*e),
                RecvScript::Frame {
                    kind,
                    flags,
                    operation,
                    correlation,
                    payload,
                } => match self.fill(buffer, payload) {
                    Ok(mut f) => {
                        f.kind = *kind;
                        f.flags = *flags;
                        if let Some(op) = operation {
                            f.operation = *op;
                        }
                        if let Some(c) = correlation {
                            f.correlation_id = *c;
                        }
                        Ok(f)
                    }
                    Err(e) => Err(e),
                },
                RecvScript::Sleep {
                    delay,
                    honor_timeout,
                    payload,
                } => {
                    let budget = Duration::from_millis(u64::from(timeout_ms));
                    let actual = if *honor_timeout {
                        (*delay).min(budget)
                    } else {
                        *delay
                    };
                    std::thread::sleep(actual);
                    if *honor_timeout && *delay > budget {
                        Err(LinkError::new(STATUS_TIMEOUT, 8, 0))
                    } else {
                        self.fill(buffer, payload)
                    }
                }
                // Sequences are resolved to a single step above;
                // nested sequences are unsupported in this fake.
                RecvScript::Sequence(_) => Err(LinkError::new(20, 0, 0)),
            };
            self.counters.in_flight.fetch_sub(1, Ordering::SeqCst);
            result
        }

        fn close(&mut self) {
            self.counters.closes.fetch_add(1, Ordering::SeqCst);
        }
    }

    fn factory_with(outcomes: Vec<Result<ChanScript, LinkError>>) -> (FakeFactory, Arc<Counters>) {
        let counters = Arc::new(Counters::default());
        (
            FakeFactory {
                outcomes: StdMutex::new(outcomes.into()),
                counters: Arc::clone(&counters),
            },
            counters,
        )
    }

    fn vipc_config(timeout: Duration) -> ClientConfig {
        ClientConfig {
            config_version: CONFIG_VERSION,
            transport: TransportSelection::VectorIpc,
            token: FIXTURE_TOKEN.to_string(),
            legacy_pipe: None,
            vipc_endpoint: Some("task.snapshot".to_string()),
            operations: AppOperations::proposed(),
            timeout,
        }
    }

    fn fast_client(outcomes: Vec<Result<ChanScript, LinkError>>) -> (VectorIpcClient, Arc<Counters>) {
        let (factory, counters) = factory_with(outcomes);
        let client = VectorIpcClient::new(vipc_config(Duration::from_secs(2)), factory)
            .expect("fixture client");
        (client, counters)
    }

    fn env_get(pairs: &[(&str, &str)]) -> impl Fn(&str) -> Option<String> {
        let owned: Vec<(String, String)> = pairs
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect();
        move |key: &str| {
            owned
                .iter()
                .find(|(k, _)| k == key)
                .map(|(_, v)| v.clone())
        }
    }

    // -- config / env ------------------------------------------------------

    #[test]
    fn env_legacy_selection_preserved() {
        let cfg = ClientConfig::from_env_with(env_get(&[
            ("TASK_MCP_PIPE", r"\\.\pipe\task-agent-1234-abcdef0123456789"),
            ("TASK_MCP_TOKEN", FIXTURE_TOKEN),
        ]))
        .expect("legacy config");
        assert_eq!(cfg.transport, TransportSelection::LegacyPipe);
        assert!(cfg.legacy_pipe.as_deref().unwrap().starts_with(r"\\.\pipe\task-agent-"));
    }

    #[test]
    fn env_vectoripc_selection_never_reinterprets_pipe() {
        let cfg = ClientConfig::from_env_with(env_get(&[
            ("TASK_MCP_TRANSPORT", "vectoripc"),
            ("TASK_MCP_VIPC_ENDPOINT", "task.snapshot"),
            ("TASK_MCP_TOKEN", FIXTURE_TOKEN),
        ]))
        .expect("vipc config");
        assert_eq!(cfg.transport, TransportSelection::VectorIpc);
        assert_eq!(cfg.vipc_endpoint.as_deref(), Some("task.snapshot"));
        // Frozen client total: from_env pins 6000ms (30s is only the
        // validation ceiling for programmatic construction).
        assert_eq!(cfg.timeout, Duration::from_secs(6));
        assert!(cfg.legacy_pipe.is_none());
    }

    #[test]
    fn env_both_or_neither_is_not_configured() {
        let both = ClientConfig::from_env_with(env_get(&[
            ("TASK_MCP_TRANSPORT", "vectoripc"),
            ("TASK_MCP_PIPE", r"\\.\pipe\task-agent-1-x"),
            ("TASK_MCP_VIPC_ENDPOINT", "task.snapshot"),
            ("TASK_MCP_TOKEN", FIXTURE_TOKEN),
        ]));
        assert_eq!(both, Err(CallError::NotConfigured));
        // Unset transport defaults to legacy; legacy without a pipe fails.
        let neither =
            ClientConfig::from_env_with(env_get(&[("TASK_MCP_TOKEN", FIXTURE_TOKEN)]));
        assert_eq!(neither, Err(CallError::NotConfigured));
        // Unknown/empty transport values fail closed (no fallback).
        for bad in ["VECTORIPC", "", "unix"] {
            let cfg = ClientConfig::from_env_with(env_get(&[
                ("TASK_MCP_TRANSPORT", bad),
                ("TASK_MCP_VIPC_ENDPOINT", "task.snapshot"),
                ("TASK_MCP_TOKEN", FIXTURE_TOKEN),
            ]));
            assert_eq!(cfg, Err(CallError::NotConfigured), "transport={bad:?}");
        }
        // Endpoint var set in legacy mode is a cross-mode violation.
        let cross = ClientConfig::from_env_with(env_get(&[
            ("TASK_MCP_TRANSPORT", "legacy"),
            ("TASK_MCP_PIPE", r"\\.\pipe\task-agent-1-x"),
            ("TASK_MCP_VIPC_ENDPOINT", "task.snapshot"),
            ("TASK_MCP_TOKEN", FIXTURE_TOKEN),
        ]));
        assert_eq!(cross, Err(CallError::NotConfigured));
    }

    #[test]
    fn env_endpoint_path_and_token_material_rejected() {
        let path = ClientConfig::from_env_with(env_get(&[
            ("TASK_MCP_TRANSPORT", "vectoripc"),
            ("TASK_MCP_VIPC_ENDPOINT", r"\\.\pipe\VectorIPC.1.task.snapshot"),
            ("TASK_MCP_TOKEN", FIXTURE_TOKEN),
        ]));
        assert_eq!(path, Err(CallError::NotConfigured));
        // Endpoint equal to the first 16 hex chars of the token embeds
        // legacy token material in a discoverable name: rejected.
        let embedded = ClientConfig::from_env_with(env_get(&[
            ("TASK_MCP_TRANSPORT", "vectoripc"),
            ("TASK_MCP_VIPC_ENDPOINT", "aaaaaaaaaaaaaaaa"),
            ("TASK_MCP_TOKEN", FIXTURE_TOKEN),
        ]));
        assert_eq!(embedded, Err(CallError::NotConfigured));
        let short_token = ClientConfig::from_env_with(env_get(&[
            ("TASK_MCP_TRANSPORT", "vectoripc"),
            ("TASK_MCP_VIPC_ENDPOINT", "task.snapshot"),
            ("TASK_MCP_TOKEN", "abc123"),
        ]));
        assert_eq!(short_token, Err(CallError::NotConfigured));
    }

    #[test]
    fn operations_validation() {
        assert!(AppOperations::proposed().validate());
        let mut dup = AppOperations::proposed();
        dup.ui_status = dup.status;
        assert!(!dup.validate());
        let mut reserved = AppOperations::proposed();
        reserved.status = 0x10;
        assert!(!reserved.validate());
        assert_eq!(AppOperations::proposed().for_method("focusProcess"), Some(0x105));
        assert_eq!(AppOperations::proposed().for_method("terminateProcess"), Some(0x110));
        assert_eq!(AppOperations::proposed().for_method("unknownProcessAction"), None);
    }

    #[test]
    fn debug_redacts_legacy_pipe_and_token() {
        let mut cfg = vipc_config(Duration::from_secs(2));
        cfg.transport = TransportSelection::LegacyPipe;
        cfg.legacy_pipe = Some(format!(r"\\.\pipe\task-agent-4242-{}", &FIXTURE_TOKEN[..16]));
        cfg.vipc_endpoint = None;
        let rendered = format!("{cfg:?}");
        assert!(!rendered.contains(&FIXTURE_TOKEN[..16]), "{rendered}");
        assert!(!rendered.contains(FIXTURE_TOKEN));
        assert!(rendered.contains("<redacted>"), "{rendered}");
    }

    #[test]
    fn nonsanctioned_endpoint_and_timeout_cap_rejected() {
        for endpoint in ["task.evil", "..", "other.product"] {
            let mut cfg = vipc_config(Duration::from_secs(2));
            cfg.vipc_endpoint = Some(endpoint.to_string());
            assert_eq!(cfg.validate(), Err(CallError::NotConfigured), "{endpoint}");
        }
        let cfg = vipc_config(Duration::from_secs(24 * 60 * 60));
        assert_eq!(cfg.validate(), Err(CallError::NotConfigured));
    }

    #[test]
    fn typed_error_codes_preserved() {
        assert_eq!(CallError::NotConfigured.code(), "NOT_CONFIGURED");
        assert_eq!(CallError::Encode.code(), "ENCODE_ERROR");
        assert_eq!(CallError::RequestTooLarge.code(), "REQUEST_TOO_LARGE");
        assert_eq!(CallError::BadResponse.code(), "BAD_RESPONSE");
        assert_eq!(CallError::TaskUnavailable.code(), "TASK_UNAVAILABLE");
        assert_eq!(CallError::Timeout.code(), "TIMEOUT");
        assert!(!CallError::NotConfigured.retryable());
        assert!(CallError::BadResponse.retryable());
        assert!(CallError::Timeout.retryable());
    }

    // -- execute behaviour ---------------------------------------------------

    #[tokio::test]
    async fn happy_path_preserves_filetime_string_and_pending_shape() {
        let script = frame(RecvScript::Frame {
            kind: WIRE_KIND_RESPONSE,
            flags: WIRE_FLAG_NONE,
            operation: None,
            correlation: None,
            payload: ok_payload(json!({
                "processes":[{"pid":42,"creationTicks":"133500000000000000"}],
                "state":"pending","requestId":7,"confirmed":false
            })),
        });
        let (client, counters) = fast_client(vec![Ok(script)]);
        let data = client
            .execute(
                "findProcesses",
                json!({"query":"hello","limit":5}),
            )
            .await
            .expect("ok data");
        // FILETIME remains an exact decimal string, never a JSON number.
        assert_eq!(data["processes"][0]["creationTicks"], json!("133500000000000000"));
        assert_eq!(data["state"], json!("pending"));
        // Sent envelope is the legacy shape; token only inside payload.
        let sent: Value =
            serde_json::from_slice(&counters.payloads.lock().unwrap()[0]).unwrap();
        assert_eq!(sent["version"], json!(1));
        assert_eq!(sent["token"], json!(FIXTURE_TOKEN));
        assert_eq!(sent["method"], json!("findProcesses"));
        assert_eq!(sent["params"]["query"], json!("hello"));
        assert_eq!(counters.operations.lock().unwrap()[0], 0x101);
        assert_ne!(counters.correlations.lock().unwrap()[0], 0);
        assert_eq!(counters.capacities.lock().unwrap()[0], MAX_RESPONSE_BYTES);
        client.close().await;
    }

    #[tokio::test]
    async fn application_error_passthrough_with_flag_error() {
        let payload = serde_json::to_vec(&json!({
            "ok":false,
            "error":{"code":"INVALID_PARAMETERS","message":"Invalid process filter parameters.","retryable":false}
        }))
        .unwrap();
        let script = frame(RecvScript::Frame {
            kind: WIRE_KIND_RESPONSE,
            flags: WIRE_FLAG_ERROR,
            operation: None,
            correlation: None,
            payload,
        });
        let (client, counters) = fast_client(vec![Ok(script)]);
        let err = client.execute("findProcesses", json!({})).await.unwrap_err();
        match err {
            ExecuteError::Application(value) => {
                assert_eq!(value["error"]["code"], json!("INVALID_PARAMETERS"));
            }
            other => panic!("expected Application passthrough, got {other:?}"),
        }
        // Ordinary app errors continue the channel: same connection,
        // no reconnect, next request delivered normally.
        let err2 = client.execute("findProcesses", json!({})).await.unwrap_err();
        assert!(matches!(err2, ExecuteError::Application(_)));
        assert_eq!(counters.connects.load(Ordering::SeqCst), 1);
        assert_eq!(counters.sends.load(Ordering::SeqCst), 2);
        client.close().await;
    }

    #[tokio::test]
    async fn attach_retry_only_before_send() {
        let endpoint_busy = LinkError::new(STATUS_ENDPOINT_BUSY, 5, 0);
        let script = frame(RecvScript::Frame {
            kind: WIRE_KIND_RESPONSE,
            flags: 0,
            operation: None,
            correlation: None,
            payload: ok_payload(json!({"ok":true})),
        });
        let (client, counters) =
            fast_client(vec![Err(endpoint_busy), Err(endpoint_busy), Ok(script)]);
        let data = client.execute("status", json!({})).await.expect("ok after retry");
        assert_eq!(data, json!({"ok":true}));
        assert_eq!(counters.connects.load(Ordering::SeqCst), 3);
        assert_eq!(counters.sends.load(Ordering::SeqCst), 1);
        client.close().await;
    }

    #[tokio::test]
    async fn attach_exhaustion_never_sends() {
        let endpoint_busy = LinkError::new(STATUS_ENDPOINT_BUSY, 5, 0);
        let outcomes: Vec<_> = (0..10).map(|_| Err(endpoint_busy)).collect();
        let (client, counters) = fast_client(outcomes);
        let err = client.execute("status", json!({})).await.unwrap_err();
        assert_eq!(err, ExecuteError::Call(CallError::TaskUnavailable));
        // 1 initial attempt + at most 6 retries (legacy bound).
        let connects = counters.connects.load(Ordering::SeqCst);
        assert!((2..=7).contains(&connects), "connects={connects}");
        assert_eq!(counters.sends.load(Ordering::SeqCst), 0);
        client.close().await;
    }

    #[tokio::test]
    async fn internal_busy_is_terminal_not_attach_retryable() {
        // STATUS_BUSY (6) = same-direction slot misuse in the canonical
        // ABI, NOT an attach condition: one attempt, definitive
        // failure, no send. Real attach contention is ENDPOINT_BUSY
        // (11), covered by the retry tests above. Cross-layer fix
        // verified against vectoripc-sys VIPC_ERR_ENDPOINT_BUSY=11.
        assert!(!LinkError::new(STATUS_BUSY, 5, 0).is_attach_retryable());
        assert!(LinkError::new(STATUS_ENDPOINT_BUSY, 5, 0).is_attach_retryable());
        assert!(LinkError::new(STATUS_ENDPOINT_NOT_FOUND, 5, 0).is_attach_retryable());
        let slot_busy = LinkError::new(STATUS_BUSY, 6, 0);
        let (client, counters) = fast_client(vec![Err(slot_busy)]);
        let err = client.execute("status", json!({})).await.unwrap_err();
        assert_eq!(err, ExecuteError::Call(CallError::TaskUnavailable));
        assert_eq!(counters.connects.load(Ordering::SeqCst), 1);
        assert_eq!(counters.sends.load(Ordering::SeqCst), 0);
        client.close().await;
    }

    #[tokio::test]
    async fn oversize_request_rejected_before_any_connect() {
        let (client, counters) = fast_client(vec![]);
        let huge = json!({"query": "x".repeat(MAX_REQUEST_BYTES)});
        let err = client.execute("findProcesses", huge).await.unwrap_err();
        assert_eq!(err, ExecuteError::Call(CallError::RequestTooLarge));
        assert_eq!(counters.connects.load(Ordering::SeqCst), 0);
        client.close().await;
    }

    #[tokio::test]
    async fn buffer_too_small_is_protocol_error_and_closes_channel() {
        // Frozen disposition: RESPONSE oversize (>131072) =>
        // BAD_RESPONSE + channel close (NOT kept, despite C-layer
        // drain preserving sync). Next request fresh channel.
        let big = frame(RecvScript::Frame {
            kind: WIRE_KIND_RESPONSE,
            flags: 0,
            operation: None,
            correlation: None,
            payload: vec![b'x'; MAX_RESPONSE_BYTES + 16],
        });
        let good = frame(RecvScript::Frame {
            kind: WIRE_KIND_RESPONSE,
            flags: 0,
            operation: None,
            correlation: None,
            payload: ok_payload(json!({"recovered":true})),
        });
        let (client, counters) = fast_client(vec![Ok(big), Ok(good)]);
        let err = client.execute("inspectProcess", json!({"pid":1})).await.unwrap_err();
        assert_eq!(err, ExecuteError::Call(CallError::BadResponse));
        assert!(counters.closes.load(Ordering::SeqCst) >= 1);
        let data = client.execute("status", json!({})).await.expect("fresh channel ok");
        assert_eq!(data["recovered"], json!(true));
        assert_eq!(counters.connects.load(Ordering::SeqCst), 2);
        assert_eq!(counters.sends.load(Ordering::SeqCst), 2);
        client.close().await;
    }

    #[tokio::test]
    async fn correlation_mismatch_poisons_client() {
        let script = frame(RecvScript::Frame {
            kind: WIRE_KIND_RESPONSE,
            flags: 0,
            operation: None,
            correlation: Some(999_999),
            payload: ok_payload(json!({})),
        });
        let (client, counters) = fast_client(vec![Ok(script)]);
        let err = client.execute("status", json!({})).await.unwrap_err();
        assert_eq!(err, ExecuteError::Call(CallError::BadResponse));
        // Poison drops the job sender; close() joins the worker, which
        // destroys the channel on its own thread before exiting.
        client.close().await;
        assert!(counters.closes.load(Ordering::SeqCst) >= 1);
        let sends_before = counters.sends.load(Ordering::SeqCst);
        let err2 = client.execute("status", json!({})).await.unwrap_err();
        assert_eq!(err2, ExecuteError::Call(CallError::TaskUnavailable));
        assert_eq!(counters.sends.load(Ordering::SeqCst), sends_before);
    }

    #[tokio::test]
    async fn parse_failures_poison_in_vipc_mode() {
        // G1 ratified: ANY parse failure poisons (flagged or not);
        // NONE+unparseable cannot prove ok:true. Three fixtures.
        for (label, flags, payload) in [
            ("flagged+unparseable", WIRE_FLAG_ERROR, b"not json".to_vec()),
            ("none+invalid-json", WIRE_FLAG_NONE, b"not json".to_vec()),
            ("none+empty", WIRE_FLAG_NONE, Vec::new()),
        ] {
            let script = frame(RecvScript::Frame {
                kind: WIRE_KIND_RESPONSE,
                flags,
                operation: None,
                correlation: None,
                payload,
            });
            let (client, counters) = fast_client(vec![Ok(script)]);
            let err = client.execute("status", json!({})).await.unwrap_err();
            assert_eq!(err, ExecuteError::Call(CallError::BadResponse), "{label}");
            let err2 = client.execute("status", json!({})).await.unwrap_err();
            assert_eq!(err2, ExecuteError::Call(CallError::TaskUnavailable), "{label}");
            assert_eq!(counters.sends.load(Ordering::SeqCst), 1, "{label}");
            client.close().await;
        }
    }

    #[tokio::test]
    async fn flag_ok_mismatch_is_protocol_error_and_poisons() {
        // FLAG_ERROR set but payload claims ok:true — server contract
        // says FLAG_ERROR iff ok:false; mismatch delivers nothing.
        let script = frame(RecvScript::Frame {
            kind: WIRE_KIND_RESPONSE,
            flags: WIRE_FLAG_ERROR,
            operation: None,
            correlation: None,
            payload: ok_payload(json!({"claims": "success"})),
        });
        let (client, counters) = fast_client(vec![Ok(script)]);
        let err = client.execute("status", json!({})).await.unwrap_err();
        assert_eq!(err, ExecuteError::Call(CallError::BadResponse));
        let err2 = client.execute("status", json!({})).await.unwrap_err();
        assert_eq!(err2, ExecuteError::Call(CallError::TaskUnavailable));
        assert_eq!(counters.sends.load(Ordering::SeqCst), 1);
        client.close().await;
    }

    #[tokio::test]
    async fn invalid_frame_delivered_then_channel_locally_abandoned() {
        // Frozen exception: parseable INVALID_FRAME app error is
        // delivered to the caller, THEN the client locally closes the
        // channel (not relying on server close); next request uses a
        // fresh attach-only channel; the oversize request is never resent.
        let invalid = serde_json::to_vec(&json!({
            "ok":false,
            "error":{"code":"INVALID_FRAME","message":"Request exceeds product cap.","retryable":false}
        }))
        .unwrap();
        let script1 = frame(RecvScript::Frame {
            kind: WIRE_KIND_RESPONSE,
            flags: WIRE_FLAG_ERROR,
            operation: None,
            correlation: None,
            payload: invalid,
        });
        let script2 = frame(RecvScript::Frame {
            kind: WIRE_KIND_RESPONSE,
            flags: WIRE_FLAG_NONE,
            operation: None,
            correlation: None,
            payload: ok_payload(json!({"fresh":true})),
        });
        let (client, counters) = fast_client(vec![Ok(script1), Ok(script2)]);
        let err = client.execute("findProcesses", json!({"query":"x"})).await.unwrap_err();
        match err {
            ExecuteError::Application(value) => {
                assert_eq!(value["error"]["code"], json!("INVALID_FRAME"));
            }
            other => panic!("expected INVALID_FRAME Application, got {other:?}"),
        }
        let data = client.execute("status", json!({})).await.expect("fresh channel ok");
        assert_eq!(data["fresh"], json!(true));
        assert_eq!(counters.connects.load(Ordering::SeqCst), 2);
        assert!(counters.closes.load(Ordering::SeqCst) >= 1);
        assert_eq!(counters.sends.load(Ordering::SeqCst), 2);
        client.close().await;
    }

    #[tokio::test]
    async fn no_replay_after_ambiguous_delivery() {
        let closed = frame(RecvScript::Fail(LinkError::new(
            STATUS_PEER_CLOSED,
            8,
            0,
        )));
        let good = frame(RecvScript::Frame {
            kind: WIRE_KIND_RESPONSE,
            flags: 0,
            operation: None,
            correlation: None,
            payload: ok_payload(json!({"second":true})),
        });
        let (client, counters) = fast_client(vec![Ok(closed), Ok(good)]);
        let err = client.execute("openView", json!({"view":"processes"})).await.unwrap_err();
        assert_eq!(err, ExecuteError::Call(CallError::TaskUnavailable));
        // Exactly one send for the ambiguous request; its channel was
        // destroyed without any resend.
        assert_eq!(counters.sends.load(Ordering::SeqCst), 1);
        assert!(counters.closes.load(Ordering::SeqCst) >= 1);
        // A NEW caller request reconnects and sends exactly once more.
        let data = client
            .execute("openView", json!({"view":"processes"}))
            .await
            .expect("second request ok");
        assert_eq!(data["second"], json!(true));
        assert_eq!(counters.sends.load(Ordering::SeqCst), 2);
        assert_eq!(counters.connects.load(Ordering::SeqCst), 2);
        client.close().await;
    }

    #[tokio::test]
    async fn worker_honors_remaining_deadline_and_unknown_method_short_circuits() {
        let script = frame(RecvScript::Sleep {
            delay: Duration::from_millis(250),
            honor_timeout: true,
            payload: ok_payload(json!({})),
        });
        let (factory, counters) = factory_with(vec![Ok(script)]);
        let client = VectorIpcClient::new(
            vipc_config(Duration::from_millis(40)),
            factory,
        )
        .expect("fixture client");
        let unknown = client.execute("unknownProcessAction", json!({})).await.unwrap_err();
        assert!(matches!(unknown, ExecuteError::UnsupportedMethod(_)));
        assert_eq!(counters.connects.load(Ordering::SeqCst), 0);
        let started = Instant::now();
        let err = client.execute("status", json!({})).await.unwrap_err();
        assert_eq!(err, ExecuteError::Call(CallError::Timeout));
        assert!(started.elapsed() < Duration::from_millis(240));
        // Every native timeout handed to the link was finite and within
        // the single overall deadline.
        {
            let timeouts = counters.timeouts.lock().unwrap();
            assert!(!timeouts.is_empty());
            assert!(
                timeouts.iter().all(|&ms| (1..=40).contains(&ms)),
                "{timeouts:?}"
            );
        }
        client.close().await;
    }

    #[tokio::test]
    async fn async_deadline_poisons_misbehaving_link_without_replay() {
        // Deterministic synchronization (coordinator finding): spawn
        // execute, poll until the fake link has ENTERED send (counter
        // incremented before the ignored-timeout sleep), only then
        // await the result. A 30ms budget raced thread scheduling
        // (sends==0 is legitimate if the worker never ran); entering
        // send is now an observed precondition, while the 3s
        // ignored-timeout receive still guarantees the async deadline
        // fires mid-receive => Timeout + poison + never a second send.
        let script = frame(RecvScript::Sleep {
            delay: Duration::from_secs(3),
            honor_timeout: false,
            payload: ok_payload(json!({})),
        });
        let (factory, counters) = factory_with(vec![Ok(script)]);
        let client = Arc::new(
            VectorIpcClient::new(vipc_config(Duration::from_millis(500)), factory)
                .expect("fixture client"),
        );
        let started = Instant::now();
        let handle = {
            let shared = Arc::clone(&client);
            tokio::spawn(async move { shared.execute("status", json!({})).await })
        };
        let entered_deadline = Instant::now() + Duration::from_secs(2);
        while counters.sends.load(Ordering::SeqCst) == 0 {
            assert!(
                Instant::now() < entered_deadline,
                "worker never entered send"
            );
            tokio::time::sleep(Duration::from_millis(1)).await;
        }
        let err = handle.await.expect("execute task").unwrap_err();
        assert_eq!(err, ExecuteError::Call(CallError::Timeout));
        assert!(started.elapsed() < Duration::from_secs(2));
        assert_eq!(counters.sends.load(Ordering::SeqCst), 1);
        // Poisoned: no further sends, no reconnect attempt by this client.
        let err2 = client.execute("status", json!({})).await.unwrap_err();
        assert_eq!(err2, ExecuteError::Call(CallError::TaskUnavailable));
        assert_eq!(counters.sends.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn concurrent_calls_are_serialized() {
        let script = || {
            frame(RecvScript::Sleep {
                delay: Duration::from_millis(15),
                honor_timeout: true,
                payload: ok_payload(json!({"ok":true})),
            })
        };
        let (client, counters) = fast_client(vec![Ok(script())]);
        // One scripted channel serves all four sequentialized calls: the
        // fake replays its Sleep script per receive once the channel is
        // held by the worker (channel reuse across jobs).
        let client = Arc::new(client);
        let mut handles = Vec::new();
        for _ in 0..4 {
            let shared = Arc::clone(&client);
            handles.push(tokio::spawn(async move {
                shared.execute("status", json!({})).await
            }));
        }
        for handle in handles {
            handle.await.unwrap().expect("serialized call ok");
        }
        assert_eq!(counters.max_in_flight.load(Ordering::SeqCst), 1);
        assert_eq!(counters.sends.load(Ordering::SeqCst), 4);
        let corrs: Vec<u64> = counters.correlations.lock().unwrap().clone();
        let unique: std::collections::HashSet<u64> = corrs.iter().copied().collect();
        assert_eq!(unique.len(), 4);
        assert!(corrs.iter().all(|&c| c != 0));
        client.close().await;
    }

    #[tokio::test]
    async fn invalid_frame_then_many_immediate_successes_no_queue_poison() {
        // Wave2 scheduling proof: after INVALID_FRAME abandon (atomic
        // close_requested flag, no queue slot consumed), hammer the
        // client with 30 immediate successive calls. The depth-1 job
        // queue must never observe spurious Full: every call lands on
        // the fresh channel, no poison, exactly one connect per channel.
        let invalid = serde_json::to_vec(&json!({
            "ok":false,
            "error":{"code":"INVALID_FRAME","message":"Request exceeds product cap.","retryable":false}
        }))
        .unwrap();
        let script1 = frame(RecvScript::Frame {
            kind: WIRE_KIND_RESPONSE,
            flags: WIRE_FLAG_ERROR,
            operation: None,
            correlation: None,
            payload: invalid,
        });
        let script2 = frame(RecvScript::Sleep {
            delay: Duration::from_millis(2),
            honor_timeout: true,
            payload: ok_payload(json!({"fresh":true})),
        });
        let (client, counters) = fast_client(vec![Ok(script1), Ok(script2)]);
        let err = client.execute("findProcesses", json!({"query":"x"})).await.unwrap_err();
        assert!(matches!(&err, ExecuteError::Application(v) if v["error"]["code"] == json!("INVALID_FRAME")));
        for _ in 0..30 {
            let data = client.execute("status", json!({})).await.expect("immediate successive ok");
            assert_eq!(data["fresh"], json!(true));
        }
        assert_eq!(counters.connects.load(Ordering::SeqCst), 2);
        assert_eq!(counters.sends.load(Ordering::SeqCst), 31);
        assert!(counters.closes.load(Ordering::SeqCst) >= 1);
        let corrs = counters.correlations.lock().unwrap().clone();
        let unique: std::collections::HashSet<u64> = corrs.iter().copied().collect();
        assert_eq!(unique.len(), 31);
        assert!(corrs.iter().all(|&c| c != 0));
        client.close().await;
    }

    #[tokio::test]
    async fn endpoint_not_found_retries_before_send() {
        // Status 10 is attach-retryable pre-send (listener not yet
        // bound / post-restart race), within the same deadline.
        let script = frame(RecvScript::Frame {
            kind: WIRE_KIND_RESPONSE,
            flags: WIRE_FLAG_NONE,
            operation: None,
            correlation: None,
            payload: ok_payload(json!({"bound":true})),
        });
        let not_found = LinkError::new(STATUS_ENDPOINT_NOT_FOUND, 5, 0);
        let (client, counters) = fast_client(vec![Err(not_found), Ok(script)]);
        let data = client.execute("status", json!({})).await.expect("ok after NOT_FOUND retry");
        assert_eq!(data["bound"], json!(true));
        assert_eq!(counters.connects.load(Ordering::SeqCst), 2);
        assert_eq!(counters.sends.load(Ordering::SeqCst), 1);
        client.close().await;
    }

    #[tokio::test]
    async fn persistent_channel_crash_never_replays_and_recovers() {
        // Persistent-channel crash (remote process death model):
        // healthy response, then PeerClosed mid-request. The crashed
        // request must NOT be resent (sends increments exactly once
        // per execute), the channel is destroyed, and the NEXT
        // execute re-attaches on a fresh channel and succeeds.
        let crashy = frame(RecvScript::Sequence(VecDeque::from([
            RecvScript::Frame {
                kind: WIRE_KIND_RESPONSE,
                flags: WIRE_FLAG_NONE,
                operation: None,
                correlation: None,
                payload: ok_payload(json!({"n":1})),
            },
            RecvScript::Fail(LinkError::new(STATUS_PEER_CLOSED, 8, 0)),
        ])));
        let fresh = frame(RecvScript::Frame {
            kind: WIRE_KIND_RESPONSE,
            flags: WIRE_FLAG_NONE,
            operation: None,
            correlation: None,
            payload: ok_payload(json!({"n":3})),
        });
        let (client, counters) = fast_client(vec![Ok(crashy), Ok(fresh)]);
        let first = client.execute("status", json!({})).await.expect("healthy first");
        assert_eq!(first["n"], json!(1));
        let crashed = client.execute("status", json!({})).await.unwrap_err();
        assert_eq!(crashed, ExecuteError::Call(CallError::TaskUnavailable));
        assert_eq!(counters.sends.load(Ordering::SeqCst), 2, "no resend of crashed request");
        let third = client.execute("status", json!({})).await.expect("fresh channel recovers");
        assert_eq!(third["n"], json!(3));
        assert_eq!(counters.connects.load(Ordering::SeqCst), 2);
        assert_eq!(counters.sends.load(Ordering::SeqCst), 3);
        client.close().await;
    }

    #[tokio::test]
    async fn disable_during_inflight_never_replays_persistent_request() {
        // Wave4 H6-shaped scenario on the client side: server accepts
        // a request on the persistent channel, then disable/revocation
        // (or an equivalently wedged dispatch) makes the reply never
        // arrive inside the client budget. The send HAS been attempted
        // (observed via counter before awaiting the result), so the
        // request is ambiguous: client must time out at its own finite
        // deadline, poison, and NEVER resend it — not within this
        // execute(), and not disguised as a fresh next call.
        let wedged = frame(RecvScript::Sequence(VecDeque::from([
            RecvScript::Frame {
                kind: WIRE_KIND_RESPONSE,
                flags: WIRE_FLAG_NONE,
                operation: None,
                correlation: None,
                payload: ok_payload(json!({"phase":1})),
            },
            RecvScript::Sleep {
                delay: Duration::from_secs(3),
                honor_timeout: false,
                payload: ok_payload(json!({"phase":2})),
            },
        ])));
        let (factory, counters) = factory_with(vec![Ok(wedged)]);
        let client = Arc::new(
            VectorIpcClient::new(vipc_config(Duration::from_millis(500)), factory)
                .expect("fixture client"),
        );
        let first = client.execute("status", json!({})).await.expect("healthy first");
        assert_eq!(first["phase"], json!(1));
        assert_eq!(counters.connects.load(Ordering::SeqCst), 1);
        let started = Instant::now();
        let handle = {
            let shared = Arc::clone(&client);
            tokio::spawn(async move { shared.execute("status", json!({})).await })
        };
        // Synchronize on observed send-entry (deterministic, as in the
        // deadline test): the wedged request demonstrably reached the
        // link exactly once before the disable window.
        let entered_deadline = Instant::now() + Duration::from_secs(2);
        while counters.sends.load(Ordering::SeqCst) < 2 {
            assert!(Instant::now() < entered_deadline, "second send never entered");
            tokio::time::sleep(Duration::from_millis(1)).await;
        }
        let err = handle.await.expect("execute task").unwrap_err();
        assert_eq!(err, ExecuteError::Call(CallError::Timeout));
        // Bounded wait: client deadline (500ms synthetic here; 6000ms
        // product) governs, never one unbounded wait on the server.
        assert!(started.elapsed() < Duration::from_secs(2));
        assert_eq!(counters.sends.load(Ordering::SeqCst), 2, "wedged request sent exactly once");
        let err2 = client.execute("status", json!({})).await.unwrap_err();
        assert_eq!(err2, ExecuteError::Call(CallError::TaskUnavailable));
        assert_eq!(counters.sends.load(Ordering::SeqCst), 2, "no replay after poison");
        assert_eq!(counters.connects.load(Ordering::SeqCst), 1, "no silent reconnect within poisoned client");
    }

    #[tokio::test]
    async fn send_failure_is_terminal_never_retried_within_execute() {
        // Send-phase failure (peer died between connect and send):
        // delivery is ambiguous, so this execute() must NOT retry on
        // a fresh channel — exactly one connect, one send attempt.
        // Recovery is only via a NEW caller execute() (fresh attach).
        let dead_on_send = ChanScript {
            send_err: Some(LinkError::new(STATUS_PEER_CLOSED, 6, 0)),
            recv: RecvScript::Frame {
                kind: WIRE_KIND_RESPONSE,
                flags: WIRE_FLAG_NONE,
                operation: None,
                correlation: None,
                payload: ok_payload(json!({"unreachable":true})),
            },
        };
        let fresh = frame(RecvScript::Frame {
            kind: WIRE_KIND_RESPONSE,
            flags: WIRE_FLAG_NONE,
            operation: None,
            correlation: None,
            payload: ok_payload(json!({"recovered":true})),
        });
        let (client, counters) = fast_client(vec![Ok(dead_on_send), Ok(fresh)]);
        let err = client.execute("status", json!({})).await.unwrap_err();
        assert_eq!(err, ExecuteError::Call(CallError::TaskUnavailable));
        assert_eq!(counters.connects.load(Ordering::SeqCst), 1, "no in-execute reconnect retry");
        assert_eq!(counters.sends.load(Ordering::SeqCst), 1, "exactly one send attempt");
        let data = client.execute("status", json!({})).await.expect("next call fresh attach");
        assert_eq!(data["recovered"], json!(true));
        assert_eq!(counters.connects.load(Ordering::SeqCst), 2);
        assert_eq!(counters.sends.load(Ordering::SeqCst), 2);
        client.close().await;
    }

    #[tokio::test]
    async fn fast_path_reply_wakes_without_poll_quantization() {
        // B6 candidate regression guard: reply completion must be
        // event-driven (oneshot), not a 1ms sleep-poll subject to
        // Windows ~15.6ms timer quantization (~15-30ms per call).
        // 30 sequential instant replies must land far below that:
        // the bound is generous for event-driven wake (sub-ms/call)
        // and unreachable for quantized polling (~450ms+ total).
        let script = frame(RecvScript::Frame {
            kind: WIRE_KIND_RESPONSE,
            flags: WIRE_FLAG_NONE,
            operation: None,
            correlation: None,
            payload: ok_payload(json!({"fast":true})),
        });
        let (client, counters) = fast_client(vec![Ok(script)]);
        let started = Instant::now();
        for _ in 0..30 {
            let data = client.execute("status", json!({})).await.expect("fast ok");
            assert_eq!(data["fast"], json!(true));
        }
        let elapsed = started.elapsed();
        assert!(
            elapsed < Duration::from_millis(300),
            "30 fast replies took {elapsed:?} (poll quantization suspected)"
        );
        assert_eq!(counters.sends.load(Ordering::SeqCst), 30);
        assert_eq!(counters.connects.load(Ordering::SeqCst), 1);
        client.close().await;
    }

    #[tokio::test]
    async fn receive_terminal_outcomes_destroy_never_replay() {
        // Wave8 candidate-outcome matrix, framed-receive leg: every
        // terminal status destroys the channel, is sent exactly once,
        // maps to its typed error, and recovers only via a NEW
        // execute on a fresh channel. TIMEOUT here is framed-receive
        // (poison per matrix — the reusable ABORTED/cached-byte
        // TIMEOUT exists only on the wait_readable path this client
        // never calls), so it must destroy like the others and must
        // never be treated as success/reusable.
        let cases: [(u32, CallError); 4] = [
            (STATUS_TIMEOUT, CallError::Timeout),
            (STATUS_CANCEL_STUCK, CallError::TaskUnavailable),
            (STATUS_ACCESS_DENIED, CallError::TaskUnavailable),
            (STATUS_IO, CallError::TaskUnavailable),
        ];
        for (status, expected) in cases {
            let dead = frame(RecvScript::Fail(LinkError::new(status, 8, 0)));
            let fresh = frame(RecvScript::Frame {
                kind: WIRE_KIND_RESPONSE,
                flags: WIRE_FLAG_NONE,
                operation: None,
                correlation: None,
                payload: ok_payload(json!({"recovered":true})),
            });
            let (client, counters) = fast_client(vec![Ok(dead), Ok(fresh)]);
            let err = client.execute("status", json!({})).await.unwrap_err();
            assert_eq!(err, ExecuteError::Call(expected), "status={status}");
            assert_eq!(counters.sends.load(Ordering::SeqCst), 1, "status={status}: exactly one send, no replay");
            assert!(counters.closes.load(Ordering::SeqCst) >= 1, "status={status}: channel destroyed");
            let data = client.execute("status", json!({})).await.expect("fresh channel recovers");
            assert_eq!(data["recovered"], json!(true), "status={status}");
            assert_eq!(counters.connects.load(Ordering::SeqCst), 2, "status={status}");
            assert_eq!(counters.sends.load(Ordering::SeqCst), 2);
            client.close().await;
        }
    }

    #[tokio::test]
    async fn send_terminal_outcomes_never_retried_within_execute() {
        // Send-leg outcomes: delivery is ambiguous the moment send is
        // attempted, so TIMEOUT/CANCEL_STUCK on send must terminate
        // this execute after exactly one attempt (no reconnect retry
        // inside execute — attach retry is pre-send only). Recovery
        // is the NEXT caller execute on a fresh channel.
        let cases: [(u32, CallError); 2] = [
            (STATUS_TIMEOUT, CallError::Timeout),
            (STATUS_CANCEL_STUCK, CallError::TaskUnavailable),
        ];
        for (status, expected) in cases {
            let dead_on_send = ChanScript {
                send_err: Some(LinkError::new(status, 6, 0)),
                recv: RecvScript::Frame {
                    kind: WIRE_KIND_RESPONSE,
                    flags: WIRE_FLAG_NONE,
                    operation: None,
                    correlation: None,
                    payload: ok_payload(json!({"unreachable":true})),
                },
            };
            let fresh = frame(RecvScript::Frame {
                kind: WIRE_KIND_RESPONSE,
                flags: WIRE_FLAG_NONE,
                operation: None,
                correlation: None,
                payload: ok_payload(json!({"recovered":true})),
            });
            let (client, counters) = fast_client(vec![Ok(dead_on_send), Ok(fresh)]);
            let err = client.execute("status", json!({})).await.unwrap_err();
            assert_eq!(err, ExecuteError::Call(expected), "send status={status}");
            assert_eq!(counters.connects.load(Ordering::SeqCst), 1, "send status={status}: no in-execute reconnect");
            assert_eq!(counters.sends.load(Ordering::SeqCst), 1, "send status={status}: one attempt");
            assert!(counters.closes.load(Ordering::SeqCst) >= 1);
            let data = client.execute("status", json!({})).await.expect("next call fresh attach");
            assert_eq!(data["recovered"], json!(true));
            assert_eq!(counters.connects.load(Ordering::SeqCst), 2);
            assert_eq!(counters.sends.load(Ordering::SeqCst), 2);
            client.close().await;
        }
    }

    #[tokio::test]
    async fn persistent_channel_survives_idle_and_reuses_without_reconnect() {
        // Wave9 idle/read behavior: between calls the client holds
        // the persistent channel with no reader thread and no polling;
        // after an idle gap well beyond one server poll slice the
        // next execute must reuse the SAME channel (connects stays 1,
        // sends==2) — idle time alone neither poisons nor reconnects.
        let script = frame(RecvScript::Frame {
            kind: WIRE_KIND_RESPONSE,
            flags: WIRE_FLAG_NONE,
            operation: None,
            correlation: None,
            payload: ok_payload(json!({"idle":true})),
        });
        let (client, counters) = fast_client(vec![Ok(script)]);
        let first = client.execute("status", json!({})).await.expect("first ok");
        assert_eq!(first["idle"], json!(true));
        tokio::time::sleep(Duration::from_millis(120)).await;
        let second = client.execute("status", json!({})).await.expect("post-idle ok");
        assert_eq!(second["idle"], json!(true));
        assert_eq!(counters.connects.load(Ordering::SeqCst), 1, "same persistent channel reused");
        assert_eq!(counters.sends.load(Ordering::SeqCst), 2);
        assert_eq!(counters.closes.load(Ordering::SeqCst), 0, "idle alone must not close");
        client.close().await;
    }

    #[tokio::test]
    async fn two_hundred_sequential_calls_exact_sends_no_replay() {
        // Wave9 no-replay under load: 200 sequential calls on one
        // persistent channel => exactly 200 sends, 1 connect, 200
        // distinct nonzero monotonically increasing correlations
        // (allocation after gate acquisition => send order == alloc
        // order), zero closes. Any hidden retry/replay would break
        // the exact send count.
        let script = frame(RecvScript::Frame {
            kind: WIRE_KIND_RESPONSE,
            flags: WIRE_FLAG_NONE,
            operation: None,
            correlation: None,
            payload: ok_payload(json!({"n":0})),
        });
        let (client, counters) = fast_client(vec![Ok(script)]);
        for _ in 0..200 {
            let data = client.execute("status", json!({})).await.expect("load ok");
            assert_eq!(data["n"], json!(0));
        }
        assert_eq!(counters.sends.load(Ordering::SeqCst), 200);
        assert_eq!(counters.connects.load(Ordering::SeqCst), 1);
        assert_eq!(counters.closes.load(Ordering::SeqCst), 0);
        let corrs = counters.correlations.lock().unwrap().clone();
        assert_eq!(corrs.len(), 200);
        assert!(corrs.iter().all(|&c| c != 0));
        assert!(corrs.windows(2).all(|w| w[1] > w[0]), "correlations strictly increasing in send order");
        client.close().await;
    }

    #[test]
    fn phase_timing_formatter_segments_are_monotonic_and_exact() {
        // Wave11 discriminator format: gate/queue/send/recv/reply
        // segments for the performance driver to split client
        // scheduling from transport. Exactµs arithmetic on synthetic
        // instants (flag-independent; no env mutation in tests).
        let t0 = Instant::now();
        let at = |us: u64| t0 + Duration::from_micros(us);
        let line = format_phase_timing(
            "status",
            t0,
            at(10),
            at(25),
            Some(at(50)),
            Some(at(450)),
            at(455),
        );
        assert_eq!(
            line,
            "phase_timing method=status gate_us=10 queue_us=15 send_us=25 recv_us=400 reply_us=5 total_us=455"
        );
        // Missing worker stamps degrade to zero-length segments
        // (never negative, never panic) — flag-off shape.
        let degraded = format_phase_timing("status", t0, at(10), at(25), None, None, at(30));
        assert!(degraded.contains("send_us=0"), "{degraded}");
        assert!(degraded.contains("recv_us=0"), "{degraded}");
        assert!(degraded.contains("reply_us=5"), "{degraded}");
    }

    #[tokio::test]
    async fn legacy_transport_rejected_by_vipc_client_ctor() {
        let (factory, _counters) = factory_with(vec![]);
        let mut cfg = vipc_config(Duration::from_secs(2));
        cfg.transport = TransportSelection::LegacyPipe;
        cfg.legacy_pipe = Some(r"\\.\pipe\task-agent-1-x".to_string());
        cfg.vipc_endpoint = None;
        assert_eq!(
            VectorIpcClient::new(cfg, factory).err(),
            Some(CallError::NotConfigured)
        );
    }
}
