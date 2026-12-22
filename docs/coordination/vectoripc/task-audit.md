# Task native IPC and collector ownership — audit for VectorIPC seam

Status: **read-only audit, no production edits.** Owner lane: `task-audit`.
Exclusive write path for this document only:
`task/docs/coordination/vectoripc/task-audit.md`.
Canonical VectorIPC (`/webstormprojects/vector-ipc`) was read-only.
Date basis: swarm session 2026-12-13. Sources are cited as `file:line`
relative to `task/` unless the path starts with `vector-ipc/`.

## 0. Verdict in one paragraph

Task does **not** use VectorIPC today, in any form. A content search for
`VectorIPC|vipc_|vectoripc` over `src-tauri/src/` and `agent-mcp/src/`
returned **0 matches** (bounded focused check, §9). Task's only
out-of-process IPC is a hand-rolled, opt-in, session-scoped Tokio named
pipe carrying length-prefixed JSON (`src-tauri/src/agent_bridge.rs`),
fronted by a stdio MCP sidecar (`agent-mcp/src/main.rs`). Everything else
is in-process: a Rust sampler thread publishes immutable snapshots that
Tauri commands serve to the WebView, and several independent collector
threads feed the same `since(sequence)` poll pattern. VectorIPC therefore
enters Task only as a **transport replacement underneath the existing
agent wire methods** — never as a replacement for the sampler, the
recorder, the Tauri command surface, or the MCP tool semantics. The seam
is narrow and already shaped correctly: `agent_bridge::execute` is a
pure `(payload, credential, &Monitor, ui, activity) -> WireResponse`
function with the transport isolated in `serve_loop`.

## 1. Boundary map (current, source-backed)

```text
                         ┌──────────────────────── Task.exe (one process) ────────────────────────┐
                         │                                                                        │
  MCP client ──stdio──►  │ task-mcp (agent-mcp/src/main.rs, separate exe, env-configured)         │
                         │    │  u32-LE len + JSON {version,token,method,params}                  │
                         │    ▼                                                                    │
                         │ agent_bridge::serve_loop (Tokio named pipe, 1 in-flight + 1 standby) │
                         │    │  execute() → version==1? constant-time token?                     │
                         │    ▼                                                                    │
                         │ agent_api::{status,find_processes,inspect_process,recent_history}    │
                         │ agent_bridge::{openView,focusProcess,uiStatus} ──emit_to("main",…)──► │
                         │    │                    task-agent-navigate event                       │
                         │    ▼                                                                    │
                         │ Monitor (current/previous Arc<Snapshot>, HistoryRing, AttributionStore)│
                         │    ▲                    │                       │                      │
        task-process-sampler thread (900 ms)       │ history_tx            └─► PcodecRecorder ────► SQLite (flight-recorder-pcodec.sqlite)
        task-optional-history thread (sync_channel(1), try/drop-counted)                              + RAM block ring
                         │                                                                        │
  WebView (React) ──Tauri invoke (77 commands, lib.rs:828-906)──► all State<M> monitors ───────────┘
        ▲ get_snapshot_since(sequence) → None when unchanged (sequence-aware, no re-send)
        └ Tauri events: task-agent-navigate, task-window-activity, window-target-hover
                         └────────────────────────────────────────────────────────────────────────┘
```

Three distinct IPC surfaces exist and must not be conflated:

| Surface | Transport | Auth | Who initiates | In `lib.rs` handler? |
|---|---|---|---|---|
| Agent bridge pipe | Custom Tokio named pipe, u32-LE framed JSON | Per-enable 64-hex-char token in every request | External MCP sidecar / test client | No — separate listener, opt-in |
| Tauri commands | Tauri IPC to WebView2 renderer | Renderer trust (local app); exact-identity args | Frontend `invoke()` | Yes, 77 commands (`lib.rs:828`) |
| Tauri events | `emit_to` / `emit` | n/a (server→UI push) | Rust → renderer | n/a |

## 2. `agent_bridge` — the current agent transport (the only VectorIPC candidate)

File: `src-tauri/src/agent_bridge.rs` (1037 lines).

### 2.1 Lifecycle and opt-in

- Disabled by default: `AgentAccess::default()` is managed at setup
  (`lib.rs:806`, comment: *"No listener, extra process or sampler at
  startup"*). `AgentConnection` reports `enabled:false`, `pipe_name:None`,
  `session_token:None`, `read_only:true`, `persistent_pairing_available:false`
  (agent_bridge.rs:373-382, 842-849 test).
- Enable is explicit via Tauri command `set_agent_connection`
  (`lib.rs:177-192`) → `AgentAccess::change_with_app` (agent_bridge.rs:252).
  Re-enabling while already enabled is a no-op returning the same session
  (260-262). Disable drops `LiveSession`; its `Drop` sends stop=true on the
  `tokio::sync::watch` channel (384-389), terminating `serve_loop`.
- Token rotation test: disable→sleep 70 ms→enable yields a different pipe
  name **and** token (1026-1036). Activity ring and UI pending state do not
  leak across sessions (994-1022).

### 2.2 Endpoint name and pipe security

- Pipe name: `\\.\pipe\task-agent-{pid}-{token[..16]}` (first 16 hex chars
  of the token), format at agent_bridge.rs:268. It embeds the process id
  and a slice of the credential — it is **not** a stable endpoint and
  carries no Windows session component.
- Server pipe creation: `ServerOptions::reject_remote_clients(true)`
  (`.644`), `first_pipe_instance(true)` only on the initial bind (`.644`),
  security attributes from an explicit SDDL descriptor
  `D:P(A;;GA;;;SY)(A;;GA;;;{sid})` — SYSTEM + current user only, never
  Everyone/Anonymous (`.622`, `PipeDescriptor::for_current_user` 585-632).
  SID is derived from the process token and validated (`S-1-…`, digits/`S`/`-` only, `.618`).
- One in-flight request plus one standby instance: the loop binds the
  standby **before** releasing the active instance (678-685), so the pipe
  namespace is never surrendered between requests. `serve_loop` is
  sequential — one connected request at a time, no queue (668).

### 2.3 Wire protocol (custom, pre-VectorIPC)

- Framing: 4-byte little-endian length prefix + JSON body, both directions
  (server read at 692-700; write at 711-714; client side in
  `agent-mcp/src/main.rs:121-131`).
- Request envelope (`WireRequest`, agent_bridge.rs:391-399):
  `{"version":u32,"token":String,"method":String,"params":Value}` with
  `deny_unknown_fields`. Response (`WireResponse`, 400-415):
  `{"ok":bool,"data"?:Value,"error"?:{"code","message","retryable"}}`.
- Version gate: `version != 1` → `VERSION_MISMATCH`, non-retryable (427-429).
- Auth gate: token compared with a fixed-length (64-byte) constant-time
  XOR loop; any other length fails closed without prefix exposure (549-555).
  Failure → `NOT_AUTHORIZED` (430-432). Unauthorized requests are **never**
  recorded in the activity ring (test 745-755).
- Credential generation: 32 bytes from `BCryptGenRandom` with
  `BCRYPT_USE_SYSTEM_PREFERRED_RNG`, hex-encoded to 64 chars; **no fallback**
  on entropy failure (558-566, 568-573). The same CSPRNG bytes seed the UI
  navigation request-id space: a 48-bit starting point from bytes 8..14, so
  request ids are JS-safe (≤ 2^53-1) and cannot collide across sessions
  (284-291; asserted ≤ 9_007_199_254_740_991 in tests 1006/1018).

### 2.4 Resource bounds (exact)

| Bound | Value | Source |
|---|---|---|
| Max request frame | 12 288 bytes | agent_bridge.rs:695; MCP pre-check main.rs:102 |
| Max response frame | 131 072 bytes | agent_bridge.rs:710 (drop write if exceeded); MCP main.rs:127 |
| Server read timeout | 3 s (whole frame) | agent_bridge.rs:689-702 → `TIMEOUT` retryable |
| Server write timeout | 3 s | agent_bridge.rs:712-716 |
| MCP total timeout | 6 s (`tokio::time::timeout`) | agent-mcp/main.rs:105 |
| MCP attach retries | ≤6, 20 ms apart, **attach only**, OS errors 231 (pipe busy) / 2 (not found) | main.rs:110-120 |
| Concurrency | 1 active + 1 standby connection | agent_bridge.rs:668-685 |

The MCP attach-only retry rule is a correctness constraint worth preserving
verbatim in any VectorIPC client: retrying a *send* could double-execute a
request that already reached Task (main.rs:106-108 comment).

### 2.5 Methods and dispatch

`execute` (419-441) authorizes, then `execute_authorized` (443-548) handles
UI methods inline and delegates data methods to `agent_api`:

| Method | Path | Notes |
|---|---|---|
| `status` | `agent_api::status` | params must be null or `{}` (515) |
| `findProcesses` | `agent_api::find_processes` | cursor bound to snapshot generation (§3) |
| `inspectProcess` | `agent_api::inspect_process` | exact PID + optional creationTicks |
| `recentHistory` | `agent_api::recent_history` | in-memory ring only, not disk archive |
| `openView` | inline → `UiControl::request` | emits `task-agent-navigate` to `"main"` (120-122) |
| `focusProcess` | inline → `request_with_focus` | requires pid>4, decimal creationTicks ≤20 chars; validates live via `inspect_process` first (446-466) |
| `uiStatus` | inline → `UiControl::status` | pending/confirmed/not_found/expired/idle |

Unknown method → `UNKNOWN_METHOD` (541). All errors are typed
`{code,message,retryable}`; serialization failure → `SERIALIZATION_ERROR`
retryable (545).

### 2.6 UI navigation acknowledgement lifecycle

- `UiControl` holds a **single** pending navigation (140-143). A new request
  supersedes the old one; `status(old_id)` then errors
  `UNKNOWN_NAVIGATION` (194-209, test 770-771).
- Expiry: 10 s (`created_at.elapsed().as_secs() >= 10`) in `confirm`,
  `confirm_focus`, and `status` (162, 171, 201) → state `expired`.
- `confirm` (view ack) requires exact id + view, no focus, not expired
  (159-167). `confirm_focus` additionally requires `AgentView::Processes`,
  not already confirmed/failed, and exact pid+creation_ticks (168-178).
- Focus revalidation: `acknowledge_focus` re-inspects the process against
  the **latest** snapshot before confirming — a PID recycled in between
  fails closed (316-323). Rejected acks call `reject_focus`, which resolves
  the pending request to `not_found` with `lastError` recorded, never
  confirming (184-193, 341-349, regression test 798-819).
- Renderer acks arrive via Tauri commands `agent_ack_view` / `agent_ack_focus`
  (`lib.rs:194-216`). `agent_ack_focus` sets a lock-free atomic `ack_probe`
  (ENTERED=1, FAIL_STATE_LOCK=3, FAIL_ACCESS_NONE=4, FAIL_UI_LOCK=5,
  FAIL_CONFIRM=6, OK_CONFIRMED=7, OK_NOT_FOUND=8; agent_bridge.rs:84-101)
  **before** touching any lock — a stated hard rule: the probe path must
  never acquire a mutex (78-83), because an earlier lock-taking diagnostic
  broke the whole transport (`TASK_UNAVAILABLE` on every call).

### 2.7 Activity lifecycle

- `ActivityRing` (21-46): bounded to **64** events (`MAX_ACTIVITY`, line 10),
  monotonically increasing `id` (wrapping to 1 on overflow), newest-first
  snapshot. Records only *authorized* calls, and only the method name,
  result code, and timestamp — never arguments (test 728-742 proves a
  `token`/`commandLine` in data cannot leak into the serialized ring).
- Exposed to the UI via `get_agent_activity` (`lib.rs:170-175`). Disabled
  session → empty vec (353-357).

## 3. `agent_api` — read-only projections, generation binding

File: `src-tauri/src/agent_api.rs` (698 lines). Header contract (1-3):
*"No collector, timer, process handle, scheduler, OS mutation or background
work. The caller must authenticate/authorize before reaching these
functions."* It is a pure projection over `Monitor`'s current snapshot.

- `status` (123-142): version (`CARGO_PKG_VERSION`, package `task` 0.1.0),
  `sequence`, `captured_at`, `snapshot_age_ms`, `reduced_cadence`,
  `cpu_sample_source`, process count, system CPU fields,
  `agent_mutations_available:false` (hard-coded).
- `find_processes` (178-261): default page 25, max 100 (`BAD_LIMIT` outside
  1..=100), query ≤128 chars no NUL (`BAD_QUERY`), `min_cpu` finite 0–100
  (`BAD_CPU_FILTER`), unready-CPU rows never match a CPU filter (174).
  Sorting: CPU-desc (ready first, then cpu, then pid), memory-desc,
  name-asc (lowercased), pid-asc (6-16). Partial-sort optimization
  (`select_nth_unstable_by` for shallow pages, full sort for name/deep/
  likely-ordered) is semantics-preserving and test-pinned against a
  full-sort reference at 20 000 rows (456-504).
- **Generation binding:** the continuation cursor is
  `v1:{sequence}:{offset}:{fingerprint:016x}` (259), where the fingerprint
  hashes query+sort+min_cpu bits+min_memory (144-151). A cursor from a
  different snapshot generation → `STALE_CURSOR` (retryable: restart
  pagination) (164); changed query params → `BAD_CURSOR` (163); cursor
  length >96 → `BAD_CURSOR` (154). Test `cursor_is_bound_to_generation_and_query`
  (573-585). This is the agent lane's generation contract: **pagination does
  not survive a sampler tick**.
- `inspect_process` (283-306): exact PID lookup in the latest snapshot;
  optional `expected_creation_ticks` must be 1–20 decimal digits
  (`BAD_IDENTITY`) and must equal the row's creation ticks
  (`STALE_IDENTITY`, retryable) — this is the PID-reuse guard (290-296).
  PID 0 is returned with `system_idle_pseudo_process:true`, not hidden
  (279-280, test 643-655). No process handle is opened (265 comment).
- `recent_history` (397-415): `limit` default 12, allowed 1–40; `top_n`
  default 3, allowed 1–5 (`BAD_LIMIT` otherwise). Reads
  `monitor.history_since(since, limit)` and `monitor.recorder_health()`;
  source string is literally `"Task in-memory history ring (not disk archive)"`.
  Historical leaders carry `historical_only:true` (370) — recorded PIDs are
  explicitly **not** live action targets. Evidence per frame is truncated
  to 4 items for the agent payload (393), vs 40 in the ring (`MAX_EVIDENCE`,
  monitor_history.rs:238).
- Errors: `SOURCE_BUSY` (lock poisoned, retryable), `NOT_READY` (no first
  snapshot yet, retryable) from `current_snapshot` (117-121).

## 4. `agent-mcp` — stdio sidecar (client adapter today)

Files: `agent-mcp/src/main.rs` (196 lines), `agent-mcp/Cargo.toml`
(package `task-mcp` 0.1.0, `rmcp` 3.5.1 server+macros+schemars+transport-io,
tokio rt-multi-thread; release `opt-level="z", lto, panic="abort", strip`).
A second copy exists in the tree at `src-tauri/agent-mcp/` — build output
only is referenced by tests (`agent_bridge.rs:949`); the canonical source
crate is the repo-root `agent-mcp/`.

- Role (main.rs:1-2): *"No independent process enumeration or native OS
  mutations. Task's opt-in read-only pipe is the exclusive data and
  permission authority."* The sidecar owns **no sampler**; it is a pure
  protocol translator MCP-stdio → agent pipe.
- Configuration (189-192): env `TASK_MCP_PIPE` (must start with
  `\\.\pipe\task-agent-` and be <150 chars) and `TASK_MCP_TOKEN` (exactly
  64 hex chars). Anything else → `NOT_CONFIGURED` on every tool call (95-97).
  Credentials are never printed (stdout is reserved for MCP, 188).
- Tools (148-184): `task_status`, `task_find_processes`,
  `task_inspect_process`, `task_recent_history`, `task_open_view`,
  `task_focus_process`, `task_ui_status` — a 1:1 mapping to the seven pipe
  methods in §2.5, with mirrored parameter structs (`deny_unknown_fields`,
  cursor doc: *"Invalid after a new sampler generation"*, main.rs:22).
- Error mapping: pipe `ok:false` payloads pass through as structured MCP
  errors; transport failure → `TASK_UNAVAILABLE` (retryable); 6 s expiry →
  `TIMEOUT` (retryable); bad response size → `TASK_UNAVAILABLE` (142-144).
- Companion discovery on the Task side: `resolved_mcp_executable_path`
  returns the sibling `task-mcp.exe` next to the running exe **only if the
  file exists** (367-371), surfaced as `mcp_executable_path` in
  `AgentConnection` (223-225). Cross-crate smoke test drives the real
  sidecar over MCP protocols 2026-07-28 / 2025-11-25 / 2024-11-05
  (947-990), skipping if the sidecar binary is not built.

## 5. Tauri telemetry command surface (renderer lane — NOT an agent lane)

`lib.rs:828-906` registers **77 commands** (counted by script, §9). The
telemetry-relevant groups, with their generation contract
(`sequence:u64` cursor → `None`/empty when unchanged):

| Group | Commands | Backend state | Generation binding |
|---|---|---|---|
| Agent control | `get_agent_connection`, `get_agent_activity`, `set_agent_connection`, `agent_ack_view`, `agent_ack_focus` | `AgentAccess` | session (per-enable token) |
| Process snapshot | `get_snapshot_since`, `get_process_snapshot_delta` | `Monitor` | `Snapshot.sequence`; delta reuses baseline only if last request ≤6 s ago and not minimized (`DELTA_CLIENT_IDLE_MS`, monitor.rs:20, 687-691) |
| Graph/dash history | `get_graph_history_since`, `get_dash_history_since`, `get_device_evidence_since` | `Monitor` + disk/network/wddm/nvml/hardware states | sequence cursors per ring; dash resets cursor on recording-session change (lib.rs:271-272) |
| Recorder | `get_history_since`, `get_recorder_health`, `get_pcodec_recorder_status/settings`, `set_pcodec_recorder_settings`, `clear_pcodec_recorder_history`, `get_recorder_range`, `get_graph_range` | `Monitor`, `PcodecRecorder` | sequence + recorder `epoch` string |
| Attribution | `get_process_attribution_since`, `_packed_since`, `_synced_since` | `Monitor` attribution store | epoch + `known_through` (TAC2 synced variant, lib.rs:406-420) |
| Collector snapshots | `get_system_memory_since`, `get_wddm_gpu_snapshot_since`, `get_hardware_snapshot(s)_since`, `get_gpu_snapshot(s)_since`, `get_physical_disk_snapshot_since`, `get_device_snapshot(_since)`, `get_port_snapshot_since` | each monitor's `since(seq)` | per-collector atomic sequence |
| Minimized efficiency | `set_minimized_efficiency` | `runtime_activity` gate | toggles 900 ms ↔ 8 s cadence (§6) |

**Explicitly excluded from any agent/VectorIPC lane** (mutation or
heavyweight, renderer-only by design): `terminate_process_exact`,
`set_process_priority_exact`, `set_process_affinity_exact`,
`set_process_cpu_sets_exact`, `set_process_efficiency_mode_exact`,
`set_process_eco_qos_exact`, `create_process_dump`, `run_new_task(_ex)`,
`change_startup_entry`, `change_service`, `reveal_process_executable`,
`open_local_port`, `open_virustotal_file`, plus the permit-guarded
diagnostics (`get_process_diagnostics`, `get_process_security`,
`get_process_metadata`, `hash_process_image`, `lookup_virustotal_*`,
`lookup_virustotal_sigcheck`, `audit_portgarden_census`,
`get_service_details`, `get_process_wait_chain`, `get_process_gpu_attribution`).
Several carry an explicit *"Never expose to the read-only MCP lane"* comment
(lib.rs:699). Heavyweight reads are semaphore-permitted (diagnostics 2,
most others 1; try-acquire where pile-up is worse than failure,
lib.rs:228-234, 576-579, 1183-1185) — a VectorIPC subscription design must
not bypass these permits.

## 6. Collector ownership and activity lifecycle

Every collector follows the same ownership pattern: one named thread,
publishes `Arc<Snapshot>` under a short lock, exposes
`since(sequence) -> Option<Arc<…>>` (`None` = unchanged). There is **no**
shared collector library and no cross-collector bus; `Monitor`'s optional
history worker is the only place that joins sources.

| Thread (name) | Owner file | Cadence | Publishes to |
|---|---|---|---|
| `task-process-sampler` | monitor.rs:642-654 | 900 ms visible / 8 s minimized+efficient (13-14) | `Monitor.current`/`previous` (`Arc<RwLock<…>>`), `history_tx` |
| `task-optional-history` | monitor.rs:604-641 | driven by `sync_channel(1)` from sampler | `HistoryRing`, attribution store, `PcodecRecorder::record` |
| `task-pcodec-recorder` | flight_recorder.rs:270-296 | ingress-driven | RAM block ring + SQLite |
| hardware sensors (OHM) | hardware_sensors.rs:14,66-77 | 3 s / 15 s minimized | `HardwareMonitor` |
| NVIDIA NVML | nvidia_nvml.rs:16-17,87-91 | 1.5 s / 15 s retry | `NvidiaMonitor` |
| WDDM GPU | windows_gpu.rs:11-12,78-81 | 1.5 s / 15 s retry | `WddmMonitor` |
| Physical disk | physical_disk.rs:18-19,106-110 | 2 s / 20 s retry | `PhysicalDiskMonitor` |
| System memory | system_memory.rs:17-19,66-74 | 5 s / 30 s minimized (+250 ms restore lag) | `SystemMemoryMonitor` |
| Network devices | system_devices.rs:54,183-186 | 1.5 s / 12 s | `DeviceMonitor` |
| Port Garden | portgarden.rs:18,57-61,162 | 9 s period, demand-gated | `PortMonitor` |

Lifecycle facts that constrain any IPC work:

- **Sampler is the only enumerator.** The optional-history worker consumes
  the *same* `Arc<Snapshot>` (monitor.rs:633 comment: *"Same immutable
  snapshot, no second process enumeration"*). Evidence and hardware
  generations are captured from already-published snapshots
  (`HistorySources::capture` / `capture_hardware`, monitor_history.rs:149-287)
  — deferred, deduplicated by source generation cursors
  (`HardwareCaptureCursor`), never re-acquired per frame.
- **Backpressure is drop-counted, never blocking.** History channel is
  `sync_channel(1)` (monitor.rs:603); sampler drops stale frames into
  `dropped_history` instead of stalling (600-602). Pcodec ingress is
  `sync_channel(4)` with `try_send`; full → drop + counter
  (flight_recorder.rs:20, 394-399). `RecorderHealth` surfaces
  `dropped_for_backpressure` and `worker_disconnected` (monitor_history.rs:542-551).
- **Sequence is the generation.** `Snapshot.sequence` starts at 0, is
  `checked_add(1)` per tick with `.expect("monitor sequence exhausted")`
  (monitor.rs:1128) — i.e. generation *is* the tick counter; there is no
  separate epoch for process snapshots. Cache generations reuse it
  (`cached.generation = sequence`, 1155). `snapshot_since` returns `None`
  for `sequence==0 || sequence<=cursor` (668-681).
- **Recorder epoch is separate.** `PcodecRecorder.epoch` is a per-process
  string (`make_epoch`, flight_recorder.rs:253, 1479-1481) stamped into
  every block and every query frame as `recordingSession`
  (1337-1340). Dash cursors reset when the epoch changes (lib.rs:271-272).
  Sequence alone never disambiguates across recorder sessions — the
  `(epoch, sequence)` composite key is used in timeline merges
  (monitor.rs:403-407, 475).
- **Activity gate** (`runtime_activity.rs`, whole file): `minimized` +
  `efficient` atomics + `Mutex<u64>` revision + `Condvar`. The slow
  cadence applies **only** when minimized *and* efficiency is enabled
  (94-97); restore wakes sleepers immediately via the condvar (51-77),
  and optional subsystems may add bounded restore lag only after a
  dormant wake (109-122). Driven from window events (`lib.rs:732-765`,
  emits `task-window-activity`) and `set_minimized_efficiency`
  (`lib.rs:1138-1141`). Tests pin: minimize alone does not slow sampling
  (130-134), disabling efficiency wakes a minimized worker (202-220).
- **Startup order** (`lib.rs:766-813`): optional collectors first
  (781-797), then `PcodecRecorder::new` (800), then
  `Monitor::start_with_recorder` (801), then `AgentAccess::default()`
  (806, disabled). Exit path: `RunEvent::Exit` →
  `recorder.shutdown_and_wait(2s)` (913-917) — bounded, never synchronous
  on a sampler tick.

### 6.1 Recorder retention bounds (exact)

- `HistoryRing` (monitor_history.rs:904-914): full frames `READY_TAIL_FRAMES=32`
  (536), metrics deque capped at `DASH_CAPACITY=1200`
  (dashboard_history.rs:10, applied at monitor_history.rs:1063), device
  frames `MAX_GRAPH_FRAMES=360` (537, 1067). `push` rejects
  `sequence <= back.sequence` (999-1005) — monotonic per ring.
- `PcodecRecorder` (flight_recorder.rs:20-41): ingress depth 4; frame cap
  `MAX_FRAME_BYTES=256 KiB` (pcodec_block.rs:20); block cap 4 MiB, target
  60 frames/block (pcodec_block.rs:19-21); RAM budget default 64 MiB,
  range 32 MiB–512 MiB; disk cap default 512 MiB, range 16 MiB–64 GiB;
  retention default 24 h, max 720 h; query caps 3600 frames / 128 blocks /
  4 MiB blocks / 8 MiB total; staging 3 MiB; block age seal 60 s.
  Oversized frames shed whole hardware generations (oldest first) before
  dropping the process frame (168-194) — never a partial generation.
  DB: `flight-recorder-pcodec.sqlite` next to settings JSON (232-233);
  the legacy `flight-recorder.sqlite` is intentionally not opened or
  migrated (lib.rs:798-799).

## 7. Canonical VectorIPC (read-only reference)

From `/webstormprojects/vector-ipc` (`AGENTS.md`, `docs/PROTOCOL.md`,
`include/vectoripc/vipc_protocol.h`, `vipc.h`, `src/core/vipc_status.c`,
`src/platform/win/vipc_win_pipe.c`, `CMakeLists.txt`):

- **Wire:** fixed 32-byte little-endian header
  (`magic "VIPC"`, major/minor u16, headerSize=32, kind u16, flags u32,
  operation u32, correlationId u64, payloadSize u32) + opaque payload
  (PROTOCOL.md:7-22). Version `VIPC/1.0` (`vipc_protocol.h:11-14`).
  Kinds 1–5 (REQUEST/RESPONSE/NOTIFY/EVENT/CONTROL); only flag bit 0
  (`ERROR`) defined; unknown kinds/flags/magic/version fail closed and
  **poison the channel** — no magic-scan resync (PROTOCOL.md:90-106).
- **Caps:** hard payload cap 16 MiB (`VIPC_MAX_PAYLOAD_BYTES`,
  vipc_protocol.h:16); consumers choose smaller product caps
  (PROTOCOL.md:67-71). Buffer-too-small drains the frame and preserves
  stream sync (PROTOCOL.md:101-103).
- **Operations:** `0x00–0xFF` reserved for VectorIPC control;
  `>= 0x100` (`VIPC_APP_OPERATION_MIN`, vipc_protocol.h:17) is
  application-defined. Canonical VectorIPC assigns no app operations.
- **Endpoint:** product token, not a path. Grammar is ASCII
  `[A-Za-z0-9._-]`, length 1–80 (`VIPC_ENDPOINT_MAX`), validated by
  `vipc_endpoint_is_valid` (vipc_status.c:59-83). Windows pipe name is
  built as `\\.\pipe\VectorIPC.{sessionId}.{endpoint}` from
  `ProcessIdToSessionId` (vipc_win_pipe.c:248-292).
- **Pipe security:** `PIPE_REJECT_REMOTE_CLIENTS`, byte mode;
  server DACL grants `GENERIC_ALL` to the **current user's SID only**
  (built from the server token, vipc_win_pipe.c:309-427, esp. 398-407);
  clients open with `SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION`
  (1084). First-instance bind failure with access-denied maps to
  `VIPC_ERR_ENDPOINT_IN_USE` (454-460).
- **API shape (C ABI v1, lib ver 0.1.3):** `vipc_server_create/accept/destroy`
  (single-acceptor; destroy must not race an in-flight accept — use a
  finite accept timeout, then destroy: vipc.h:109-127),
  `vipc_client_connect`, `vipc_channel_send/receive/wait_readable`
  (one reader-side op + one writer concurrently; same-direction calls
  return `VIPC_ERR_BUSY` immediately, vipc.h:141-147),
  `vipc_channel_peer_pid/session_id`. Every blocking call takes a finite
  timeout (max 24 h, vipc.h:30); cancellation is per-OVERLAPPED with a
  25 ms settle (`VIPC_CANCEL_SETTLE_MS`) and a stuck-cancel terminal state.
- **Language surface:** C library (`add_library(vectoripc STATIC …)`,
  CMakeLists.txt:24) + header-only C++17 RAII façade (docs/NATIVE.md).
  **There is no Rust binding in canonical VectorIPC today** — Task is Rust,
  so a Rust FFI layer is a prerequisite, not an implementation detail.
  The swarm's sys-build lane (new `vector-ipc/rust/vectoripc-sys/`, claimed
  by peer, no overlap with this audit) is exactly that prerequisite.
- **Architecture rules that bind this seam** (vector-ipc AGENTS.md:23-41,69-78):
  wire defined once in `vipc_protocol.h`; payloads opaque (no schema in
  core); every blocking op finite-timeout; every inbound length bounded
  before allocation; transport vs application failures separate domains;
  one reader + one writer per channel; unknown frames fail closed;
  **every accepted peer is untrusted even after ACL checks products still
  authenticate their own application handshake.**

Note the security-model delta vs today's Task pipe: VectorIPC's server
DACL is current-user-only (no SYSTEM ACE), and the client uses
impersonation-level SQOS so the server cannot impersonate the client.
Task's current descriptor is SYSTEM+current-user with a first-instance
Tokio pipe and no SQOS request on the client (`ClientOptions::new().open`,
main.rs:111). Both are current-user-scoped; the differences (SYSTEM ACE,
SQOS level, first-instance semantics on standby binds) must be decided
explicitly by the server-adapter lane, not assumed equivalent.

## 8. Migration seam — proposal (not implemented here)

### 8.1 Where the seam goes

Replace **only** the transport inside `agent_bridge`:

```text
TODAY:   serve_loop ──u32-LE+JSON──► execute(payload, credential, monitor, ui, activity)
PROPOSED: vipc server adapter ──VIPC frame──► (payload := existing JSON params/body,
                                               credential := existing token handshake)
                                            ──► execute_authorized(method, params, …)
```

`execute`/`execute_authorized` (agent_bridge.rs:419-548), `agent_api`, the
`UiControl` acknowledgement lifecycle, the activity ring, and the MCP tool
schemas stay byte-for-byte the application protocol. The adapter owns:
endpoint creation, accept loop (finite timeouts), per-channel
one-reader/one-writer serialization, frame↔method dispatch, and mapping
`WireResponse` ↔ VIPC RESPONSE frames (application errors ride in the
existing JSON `error` object; the VIPC `FLAG_ERROR` bit mirrors it — the
transport/protocol failure domains stay separate per canonical rules).

### 8.2 Proposed endpoint and operation map (for architecture review)

These are **proposals from this audit**, deliberately not frozen in code.
Peers server-adapter, architecture, and domain-contract have confirmed in
swarm mail that they await this mapping before freezing their own IDs.

- Endpoint token: `task.snapshot` → pipe
  `\\.\pipe\VectorIPC.{sessionId}.task.snapshot`
  (valid per `[A-Za-z0-9._-]`, ≤80 chars). Fixed token + session scoping
  replaces today's `{pid}-{token[..16]}` suffix; the pid is recoverable
  server-side via `vipc_channel_peer_pid` and the session via
  `vipc_channel_peer_pid/session_id` — neither should be trusted as auth.
- App operations (`REQUEST`, correlationId = client-generated nonzero):

| Op | Method | Payload (existing JSON) |
|---|---|---|
| `0x00000100` | `status` | `{}` → `AgentStatus` |
| `0x00000101` | `findProcesses` | `FindProcesses` → `ProcessPage` |
| `0x00000102` | `inspectProcess` | `InspectProcess` → `ProcessInspection` |
| `0x00000103` | `recentHistory` | `RecentHistoryQuery` → `HistoryPage` |
| `0x00000104` | `openView` | `OpenViewRequest` → `{requestId,state:"pending",…}` |
| `0x00000105` | `focusProcess` | `FocusProcessRequest` → pending ack shape |
| `0x00000106` | `uiStatus` | `UiStatusRequest` → navigation status |

`correlationId` replaces nothing in the app protocol today (the current
pipe is strictly sequential request→response per connection); it exists so
the adapter *may* later pipeline, but the v1 seam should keep the current
one-in-flight semantics. Do not invent request ids in the payload.

### 8.3 Auth must be re-established at the application layer

VectorIPC transport ACLs are **not** a substitute for Task's token
(canonical rule: products still authenticate their own handshake). Proposed
handshake, preserving today's opt-in semantics exactly:

1. No listener exists until the user enables Agent access in Settings —
   unchanged (`persistent_pairing_available` stays `false`).
2. On enable, Task mints the same 32-byte CSPRNG hex token (no predictable
   fallback) and shows pipe endpoint + token in the existing UI.
3. First REQUEST on a channel must be a hello carrying
   `{version:1, token}` (or the token inside the existing envelope);
   server validates constant-time (64-byte) **before** dispatching any
   method, and records nothing in the activity ring on failure.
   Unauthenticated channels are closed, not error-replied per method.
4. Token-in-pipe-name behavior (today's `[..16]` suffix) is dropped; the
   endpoint becomes discoverable by name within the session, which is
   precisely why the application handshake may not be skipped.

Open decision for the architecture lane (flagged, not decided here):
SYSTEM ACE in/out, and whether `task-mcp` keeps env-based config
(`TASK_MCP_PIPE` semantics change meaning: endpoint token vs full pipe
path; `TASK_MCP_TOKEN` unchanged).

### 8.4 What must NOT happen (Task constraints, STYLE_GUIDE + source comments)

- No blanket IPC replacement: Tauri commands, events, and the in-process
  sampler/collector threads are untouched (§5, §6).
- No duplicate sampler: the adapter reads `Monitor` snapshots only
  (STYLE_GUIDE.md:48-58: collector on a Rust thread, Arc snapshots,
  sequence-aware IPC, *"a separate recovery/broker process is not yet
  implemented"*, *"Shared-memory transport … remain future work"*).
- No new mutation surface: the seven methods are read-only plus UI
  navigation; `agent_mutations_available:false` stays.
- No unbounded waits/allocations: keep product caps (today 12 KiB req /
  128 KiB resp) far below the 16 MiB transport cap; every accept/read/write
  finite-timeout (today 3 s server-side).
- No sampler-thread transport work: dispatch happens on the adapter's own
  thread(s), calling into `Monitor` locks only for snapshot reads — the
  same discipline as `serve_loop` today. The `ack_probe` lock-free rule
  (§2.6) is preserved.
- No browser claim: browser preview is synthetic (STYLE_GUIDE.md:12);
  VectorIPC has no browser transport, so the WebView never speaks it.

### 8.5 Suggested implementation lanes (ownership, all deconflicted in swarm)

| Lane | Owning peer claim (swarm mail) | Deliverable |
|---|---|---|
| Rust sys crate | sys-build (`vector-ipc/rust/vectoripc-sys/`) | build.rs over canonical C sources, ABI-locked FFI; no ExternalObject |
| Server adapter | server-adapter (new `src-tauri/src/vectoripc_server_adapter.rs`) | endpoint `task.snapshot`, ops §8.2, dispatch to existing `agent_api` |
| Client adapter | client-adapter (`agent-mcp` `execute` + env filtering) | VIPC client behind existing MCP tools; attach-only retry preserved |
| App contract | domain-contract (`crates/task-ipc-contract/**`) | typed payload fixtures = today's JSON params/response bodies |
| Architecture | architecture (`docs/coordination/vectoripc/architecture*`) | freezes endpoint/ops/auth decisions from this audit |
| Baseline | baseline (`scripts/bench-vectoripc-baseline*`, `baseline*`) | isolated ping/matrix benchmarks; synthetic, separate from Task pipe |

Sequencing constraint: sys crate → server adapter + client adapter in
parallel against frozen ops → contract fixtures → acceptance. Nothing in
Task should link VectorIPC until the sys crate's ABI tests pass against
canonical headers (vipc.h static asserts, vipc_protocol.h:67-85).

## 9. Focused validation performed (exact outcomes)

No builds, no tests, no live Task, no browser — per task constraints
(heavier checks were left to the baseline lane with isolated targets).
Bounded read-only checks actually executed this session:

1. `find` content search `VectorIPC|vipc_|vectoripc` over
   `task/src-tauri/src/` → **0 files**; over `task/agent-mcp/src/` →
   **0 files**. (Verdict basis for "Task does not use VectorIPC".)
2. PowerShell count of `generate_handler![…]` entries in
   `src-tauri/src/lib.rs` → **77 commands** (listed in §5 groups).
3. Line counts: agent_bridge.rs 991 non-blank-ish lines measured via
   `Measure-Object -Line` (1037 total lines by read), agent_api.rs 667/698,
   lib.rs 1225/1301, monitor.rs 2477/2544, flight_recorder.rs 2307/2423,
   runtime_activity.rs 209/221, agent-mcp/src/main.rs 179/196.
4. SHA-256 prefixes of audited files at audit time (drift tripwires):
   agent_bridge.rs `A48AB9366EFE…`, agent_api.rs `3939FD6ECBAD…`,
   agent-mcp/main.rs `1DAA6C4A701…`, monitor.rs `C0AD4CA46508…`,
   flight_recorder.rs `FA39FDF90DE9…`, runtime_activity.rs `BA6756905FCA…`.
5. Swarm peer deconfliction: baseline, vipc-audit, integration, streaming,
   engine-lifecycle, acceptance, history, webview, packaging,
   server-adapter, architecture, sys-build, client-adapter, domain-contract,
   and rust-sdk each replied **no overlap** with this file or the audited
   production paths (claims recorded in shared state
   `task-audit/claim`, `task-audit/findings-v1`, and peers' own
   `*/overlap-check` keys). Direct replies were received from acceptance,
   server-adapter, and architecture; the rest by broadcast.
6. `C:\DEV_STORAGE_GUIDE.md` read was **denied** by the delegated-session
   external-directory permission (`C:\*` ask) — recorded as a blocker for
   that instruction source only; it does not affect findings (no files
   were located, created, or moved outside the two named repos).

Not run (honest gaps): `cargo test`/`pnpm test`/VectorIPC `npm test` —
heavy and/or owned by other lanes; no claim is made about current test
pass/fail state in either tree. The extensive untracked/concurrent work in
the Task tree was left untouched (no reset/clean/stash/format/commit).

## 10. Risks and open questions for the integrator

1. **Transport-thread discipline.** `vipc_*` calls are blocking with finite
   timeouts; the adapter must own its threads and join them via accept/
   receive timeouts before destroy (canonical contract, vipc.h:109-147).
   Wiring accept into Tauri's async runtime (the way `serve_loop` uses
   `tauri::async_runtime::spawn`) needs care: canonical destroy/cancel
   semantics do not map onto dropping a Tokio task.
2. **First-instance bind contention.** If a previous Task instance (or a
   crashed adapter) holds `task.snapshot` in the session, create fails
   with `ENDPOINT_IN_USE` — the enable UX must surface this like today's
   "conflicting Task instances" error (agent_bridge.rs:282), not retry-loop.
3. **Payload size expectations.** `inspectProcess` returns a full native
   `ProcessRow` (agent_api.rs:281) and `findProcesses` pages ≤100 rows; both
   fit today's 128 KiB response cap. Any future subscription/streaming op
   (streaming peer's lane) needs its own explicit budget — do not reuse the
   16 MiB transport cap as a product cap.
4. **Correlation and ordering.** Today's pipe is strictly sequential;
   VectorIPC permits one outstanding reader op. Multi-client fan-out would
   require an application-level multiplexer above the transport (canonical
   docs/NATIVE.md) — out of scope for the first seam.
5. **SYSTEM ACE / SQOS delta** (§7 note) — security decision for
   architecture lane before server-adapter implementation.
6. **UI ack latency.** `openView`/`focusProcess` success is *delivery*, not
   confirmation; agents must poll `uiStatus` (§2.6). A VectorIPC `EVENT`
   push for ack completion is possible later but changes MCP tool semantics
   — defer.
7. **Recorder epoch in agent payloads.** `recentHistory` deliberately does
   not expose `recordingSession` (agent_api.rs:408-414) while Tauri dash
   traffic is epoch-aware. Keep that asymmetry; do not "fix" it in the seam.

## 11. Handoff

- **To architecture:** endpoint token, op map, and auth handshake in §8.2-8.3
  await freeze; open decisions in §7 (note) and §10.5.
- **To server-adapter:** seam point is `execute_authorized` dispatch
  (agent_bridge.rs:443); keep `execute`'s auth/activity semantics; preserve
  the single-pending navigation and lock-free `ack_probe` rules.
- **To client-adapter:** preserve attach-only retry (main.rs:106-120) and
  env validation strictness (189-192) when retargeting to
  `\\.\pipe\VectorIPC.{session}.task.snapshot`.
- **To sys-build / rust-sdk:** Task (Rust 2024, edition per agent-mcp
  Cargo.toml) needs ABI v1 FFI only — `vipc_server_*`, `vipc_client_connect`,
  `vipc_channel_send/receive/wait_readable`, `vipc_channel_peer_*`,
  `vipc_endpoint_is_valid`, protocol codec. ExternalObject sources are
  explicitly out of scope.
- **To baseline:** §2.4/§6 numbers are the comparison points (12 KiB/128 KiB,
  3 s/6 s, 900 ms sequence generation, single-slot backpressure). Keep
  synthetic ping labeled synthetic; Task's current pipe is not VectorIPC.
- **To acceptance:** §9 lists exactly what was and was not run; §3/§6 give
  the generation/backpressure invariants to certify against.

---

## 12. Supplemental evidence (coordinator brief, 2026-12-13) — frontend pollers, exact call paths, compatibility matrix

This supplement was added after the original settlement, under the
coordinator's supplemental brief. No active task run is held by this
session at supplement time (`swarm_member status`: `task:null`), so this
is a documentation update in the same exclusive lane only — no
implementation, no new claim on production paths. Peer corrections
received after §11 are incorporated and, where they supersede earlier
proposals, explicitly marked **supersedes**.

### 12.1 Corrections and peer decisions incorporated

1. **Wire minor rule (vipc-audit correction, supersedes §7 wording).**
   The rule is `minor <= receiver-supported`, with
   `VIPC_WIRE_MINOR = 0` today; decode rejects `minor > 0`
   (`vipc_protocol.c:127-130` per vipc-audit). It is not a permanent
   "minor must be 0" invariant.
2. **SYSTEM ACE (architecture preliminary decision, pending vipc-audit
   gate; supersedes the open question in §8.3/§10.5).** Drop SYSTEM for
   the VectorIPC lane: canonical current-user-only DACL
   (`vipc_win_pipe.c:398-402` grants `GENERIC_ALL` to the current-user
   SID only) is the frozen direction; the legacy pipe keeps SYSTEM+user
   in legacy mode only. Any future SYSTEM variant requires an upstream
   change + re-review, never adapter widening. Security-review concurs
   (shared `security-review/system-ace-sqos-decision` v1).
3. **SQOS (architecture/security, adopted).** Canonical client
   `SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION`; server never
   impersonates/delegates. The legacy Tokio client makes no SQOS claim
   (`ClientOptions::new().open`, agent-mcp/main.rs:111) — do not claim
   impersonation protection for the legacy lane.
4. **Auth shape (architecture/security, supersedes the hello proposal
   in §8.3 step 3).** Per-request token inside the existing JSON
   envelope; **no hello op**. Rationale: statelessness, and token
   rotation on disable/re-enable immediately invalidates in-flight
   credentials. §8.3's hello-first design is withdrawn.
5. **Env semantics (architecture preliminary, supersedes §8.3 open
   question).** `TASK_MCP_TOKEN` unchanged. New `TASK_MCP_ENDPOINT`
   (endpoint-token grammar, sanctioned value `task.snapshot`) selects
   VectorIPC mode; `TASK_MCP_PIPE` is legacy-only; both set ⇒
   `NOT_CONFIGURED`; neither ⇒ `NOT_CONFIGURED`; a full path/backslash
   value ⇒ `NOT_CONFIGURED` (never passed raw to `CreateFileW`); mode is
   fixed at process startup with no silent fallback. The canonical
   library has no env override — the pipe name is hardcoded
   `\\.\pipe\VectorIPC.{sessionId}.{endpoint}`
   (vipc_win_pipe.c:248-292) and `task.snapshot` satisfies
   `[A-Za-z0-9._-]{1,80}`.
6. **Ops freeze status.** `0x100–0x106` + `task.snapshot` + 12 KiB/128 KiB
   caps are *preliminary-accepted* by architecture; **final freeze is
   withheld pending vipc-audit canonical ABI confirmation**. Transport
   enforces no operation range — `>= 0x100` is an application-layer rule
   (`VIPC_APP_OPERATION_MIN`, vipc_protocol.h:17). Subscription
   operations beyond `0x106` are **not** assigned (streaming peer,
   shared `streaming/task-audit-response`); any future subscription
   lane needs its own admitted assignment specifying op namespace,
   budget, drop semantics, and channel kind.
7. **Erratum in §8.2:** the intended APIs are
   `vipc_channel_peer_pid` / `vipc_channel_peer_session_id`
   (telemetry only, never auth — architecture decision 6).

### 12.2 Measurement authority vs UI lifetime (frontend evidence)

The renderer never samples. It holds cursors into native-owned streams
and discards anything that arrives while the task is suspended. Native
window state is authoritative for suspension; page visibility is only
the browser-preview fallback.

- `src/lib/window-activity.ts` (60 lines): `isTaskSuspended() =
  nativeMinimized || document.hidden` (15). Initialization listens for
  the native `task-window-activity` event **first**, then queries
  `getCurrentWindow().isMinimized()` to close the startup race (36-38);
  `onResized` treats zero width/height as minimized and otherwise only
  re-queries when already minimized, avoiding per-frame IPC (41-50).
  Subscribers are callbacks, not React state (5-6) — a minimized
  WebView does no work. This mirrors the Rust gate: Rust only slows the
  *native sampler* when minimized **and** efficiency is on
  (runtime_activity.rs:94-97, §6), while the frontend suspends polling
  on minimized-or-hidden regardless (15) — two different predicates,
  both intentional, not to be unified in the IPC seam.
- `src/lib/shared-snapshot-poller.ts` (88 lines): one poller per command,
  shared by all mounted views (10). Single-flight: a second `refresh()`
  returns the in-flight promise (43-44). Publish guard is monotonic:
  `next.sequence > sequence` or the old snapshot is retained (48), and
  nothing publishes while suspended (47, 52). Cadence is the minimum
  owner interval, clamped to ≥250 ms, default 1500 ms when non-finite
  (69); first owner subscribes to window-activity and ticks immediately,
  later owners reuse the shared snapshot without an IPC burst (70-77);
  last release clears timer + subscription (80-84).
- `src/lib/dash-native-history.ts` (235 lines): one independently
  sequenced stream per collector (`system|disk|network|wddm|nvml|ohm`,
  23-30) plus a `recordingSession` in the batch/cursor types (31-32).
  Frame stamps must be safe-integer `sequence > 0` and `capturedAt > 0`
  (64-65). Merge keeps only strictly newer sequences in a single append
  (76-88); a wall-clock/clock rollback **resets the retained series**
  rather than shifting old timestamps to invent measurements (81-84,
  comment 71-75). Capacity is `DASH_NATIVE_CAPACITY = 1200` (11),
  matching the Rust metric-ring cap (§6.1). A changed
  `recordingSession` resets the cursor (201, 232-233).
- Recorder-range handoff identity
  (`src/lib/performance-recorder-handoff.ts`): exact identity is the
  `(recordingSession, sequence, capturedAt)` triple — a sequence
  without its Pcodec epoch is intentionally reduced to time-only
  (50-51, 64-71). Resolution tries exact match first (110-116), else
  nearest-in-session within **3500 ms** as `match:"time"` (128), else
  null (98-129). This is the frontend twin of the Rust `(epoch,
  sequence)` composite key (§6) and must survive any transport change
  untouched.
- `src/lib/telemetry-timeline.ts` (294 lines): range channels fetch
  `get_graph_range` **only for the part of the visible window older
  than the live in-memory rings** (8-11); single-flight via a serial
  ticket, cancelled/suppressed by suspension (129-149, ticket check
  149); requests chunked to `MAX_REQUEST_MS = 1 h` (24, 136), limit
  7200 (145) matching `MAX_GRAPH_ROWS` (graph_range.rs:20), frames
  pruned to `MAX_FRAMES = 9000` (26, 162-168); recorder retention status
  polled every 30 s only while a reader is mounted (27, 73-81).
  Coverage/gaps distinguish "not loaded" from "not recorded" (99-101).

### 12.3 Remaining Rust files in the brief

- `src-tauri/src/graph_range.rs` (356 lines): graph-only projection —
  *"Nothing here acquires a new measurement, interpolates, or
  substitutes a zero for a missing reading: absent fields stay absent"*
  (10-11). Bounds: span ≤3 h (`MAX_GRAPH_SPAN_MS`, 19), rows ≤7200 (20),
  bytes ≤12 MiB (21), hardware sensors ≤64 requested ids, each ≤256
  chars (22, 71-75). `coveredFrom/coveredTo/truncated/recorderAvailable`
  make partial answers honest (49-55). This is a **Tauri-only**
  projection; it exposes no agent method today and should not gain one
  in the VectorIPC seam without a separate admitted decision (§10.3).
- `src-tauri/src/process_delta.rs` (395 lines): delta legality is exact —
  `envelope()` emits a `Delta` only when the caller's baseline is the
  prior *published* snapshot (`prior.sequence == requested`), is newer
  in the latest, and shares `cpu_sample_source` (192-198); otherwise a
  full `Full(latest)` resync (200). `schema_version: 3` (173) with
  `base_sequence = previous.sequence` (174). Identity for row matching
  is pid + parent + started_at + creation_ticks + name + executable
  (127-134); the sparse field mask bits 0..17 (85-102) **must match the
  ordered decoder in `src/lib/process-delta.ts`** (10-12 comment) — a
  frozen cross-language contract the VectorIPC seam must not disturb
  (the delta lane is Tauri-only today; see compatibility matrix).
- `src-tauri/src/flight_archive.rs` (2142 lines): **test-only in
  production builds** — `lib.rs:9-10` is `#[cfg(test)] mod flight_archive;`
  and the archive enqueue in the history worker is likewise
  `#[cfg(test)]` (monitor.rs:618-631). The production recorder is
  `PcodecRecorder` (lib.rs:800-802, §6.1). Do not design the seam around
  `flight_archive` (its queued channel depth 16, flight_archive.rs:69,
  and Zstd pending-journal format are legacy/test concerns).
- `docs/task-mcp-live-handoff-2026-12-09.md`: installed-client evidence
  (83 lines). The Dec 1 installed binary predates the absolute-path
  panel patch; live negotiation was verified against the installed
  sidecar + app pipe with sequence > 0, bounded rows, identity-checked
  inspect, and history frames (54-57); `task_focus_process` took a coded
  fail-closed branch and `task_open_view` returned PENDING with
  `uiStatus` still `pending` at probe time (58-63) — recorded as
  pending, **not** confirmed-by-evidence (62-63). Credential handling:
  read from clipboard into environment only, never printed/logged, and
  cleared (46-49). NotSigned; no release-ready claim (7, 80).

### 12.4 Exact call paths

Agent (out-of-process) path, one request:

```text
MCP client ─stdio JSON-RPC─► task-mcp::TaskServer::execute (agent-mcp/src/main.rs:94)
  env gate: TASK_MCP_PIPE/TASK_MCP_TOKEN valid? (190-191)          ──► NOT_CONFIGURED
  size guard: encoded ≤ 12288 (102)                                 ──► REQUEST_TOO_LARGE
  6 s timeout (105) ─► attach retry ≤6×20 ms, errors 231/2 only (110-120)
    ─u32-LE len + JSON {version:1,token,method,params}─► named pipe
  agent_bridge::serve_loop (3 s read, 12 288 cap · 3 s write, 131 072 cap)
    ─► execute(): parse (deny_unknown_fields) ─► version==1 (427)
             ─► constant_time_equal(token, 64 B) (430, 549)         ──► NOT_AUTHORIZED
             ─► execute_authorized():
                  status/findProcesses/inspectProcess/recentHistory
                    ─► agent_api::* ─► Monitor::snapshot_since(0)   ──► NOT_READY/SOURCE_BUSY
                  openView/focusProcess ─► UiControl::request* (single pending, 10 s expiry)
                    ─► emit_to("main","task-agent-navigate")        ──► UI_UNAVAILABLE/UI_BUSY
                  uiStatus ─► UiControl::status
             ─► ActivityRing::record (authorized only, cap 64)
    ◄── u32-LE len + {ok,data|error{code,message,retryable}} ──
  task-mcp maps ok/error to structured CallToolResult (135-144)
Renderer ack (separate path): invoke agent_ack_view/agent_ack_focus (lib.rs:194-216)
  ─► ack_probe::set (lock-free, FIRST) ─► UiControl::confirm(_focus)
  focus revalidates via agent_api::inspect_process on latest snapshot (321-323)
```

UI (in-process) polling path, one tick:

```text
React mount ─► createSharedSnapshotPoller.acquire(ms) (clamp ≥250, shared-snapshot-poller.ts:65)
  window-activity: task-window-activity event + isMinimized() query (window-activity.ts:36-38)
  tick ─► invoke(command,{sequence}) single-flight (poller:42-54)
    ─► lib.rs get_snapshot_since ─► Monitor::snapshot_since (None if seq≤cursor)
       or get_process_snapshot_delta ─► snapshot_delta (≤6 s baseline reuse, monitor.rs:687-710)
       or get_dash_history_since / get_graph_history_since / get_history_since / get_graph_range
    ◄── frames with sequence > cursor only; policy: suspended ⇒ no poll, no publish
  dash: mergeFrames monotonic per collector + recordingSession reset (dash-native-history.ts:76-88,201)
  timeline range: get_graph_range chunks ≤1 h / ≤7200 rows for pre-ring span only (telemetry-timeline.ts:129-149)
```

Measurement path (authoritative, untouched by either IPC):

```text
task-process-sampler (900 ms / 8 s minimized+efficient)
  ─► Monitor.current/previous publish (sequence = tick counter)
  ─► sync_channel(1) ─► task-optional-history ─► HistoryRing + AttributionStore
       └─► PcodecRecorder::record (try_send, depth 4) ─► task-pcodec-recorder ─► RAM ring + SQLite
optional collectors (OHM/NVML/WDDM/disk/network/memory/ports) ─► own since(seq) + HistorySources capture
```

### 12.5 Compatibility matrix

| Dimension | Legacy agent pipe (today) | Proposed VectorIPC lane (preliminary) | Tauri renderer lane (unchanged) |
|---|---|---|---|
| Endpoint | `\\.\pipe\task-agent-{pid}-{token[..16]}` (agent_bridge.rs:268) | `\\.\pipe\VectorIPC.{sessionId}.task.snapshot` (canonical, vipc_win_pipe.c:248-292) | WebView2 IPC, no OS endpoint |
| Framing | u32-LE length + JSON | 32 B VIPC/1.0 header + opaque payload (multi-frame stream, exact-read) | Tauri command JSON / packed IPC `Response` for attribution (lib.rs:395-420) |
| App version | JSON `version==1` (427) | payload `version==1` **and** wire `VIPC/1.0` (minor ≤ receiver) — independent axes | command names + payload schemas per command |
| Auth | per-request 64-hex token, constant-time (430, 549-555) | per-request token in envelope, no hello op (§12.1.4); transport DACL is not auth | renderer trust in local app process |
| Pipe DACL | SYSTEM + current user SDDL (622) | current-user only, canonical frozen (§12.1.2); legacy keeps SY in legacy mode | n/a |
| Client impersonation | none claimed (ClientOptions::open) | `SECURITY_IDENTIFICATION` SQOS; server never impersonates | n/a |
| Request cap | 12 288 B (695) | 12 288 B product cap (not the 16 MiB transport cap) | per-command limits (e.g. graph range 3 h/7200/12 MiB) |
| Response cap | 131 072 B (710) | 131 072 B product cap; oversized ⇒ app error before allocation | per-command; process-delta schema v3 (process_delta.rs:173) |
| Timeout | 3 s read/write server; 6 s MCP total; attach-only retries (689-716; main.rs:105-120) | finite timeout on every accept/send/receive (canonical); attach-only retry rule preserved client-side | invoke promises; single-flight in pollers |
| Concurrency | 1 active + 1 standby, sequential (668-685) | 1 reader-side + 1 writer per channel; same-direction ⇒ `BUSY`; sequential v1 semantics retained | single shared poller per command (poller:17,43-44) |
| Generation | snapshot `sequence`; cursor `v1:{seq}:{off}:{sig}` ⇒ `STALE_CURSOR` | unchanged — rides in payloads | sequence cursors; `(recordingSession,sequence)` for recorder (handoff.ts:50-51) |
| UI ack | single pending, 10 s expiry, lock-free `ack_probe` | unchanged (dispatches to same `UiControl`) | `agent_ack_view/focus` invokes (lib.rs:194-216) |
| Lifetime | no listener when disabled; token rotates per enable; disable ⇒ no accepting socket (test 909-912) | identical opt-in gate; per-session singleton, `ENDPOINT_IN_USE` surfaced, no retry loop | app lifetime |
| Config | `TASK_MCP_PIPE` full path + `TASK_MCP_TOKEN` (main.rs:190-191) | `TASK_MCP_ENDPOINT` token grammar; `TASK_MCP_PIPE` legacy-only; both set ⇒ `NOT_CONFIGURED`; no silent fallback (§12.1.5) | n/a |
| Fail-closed | oversized frame ⇒ `INVALID_FRAME`; unknown method/flags n/a | malformed/unknown frames poison channel; unknown ops ⇒ app error, never reinterpreted | command errors as `String` |

### 12.6 Unresolved gaps (honest list)

- Final op/endpoint freeze still waits on vipc-audit canonical ABI
  confirmation (architecture, §12.1.6); downstream lanes are not yet
  authorized to edit.
- No Rust FFI exists in canonical VectorIPC; the sys crate (sys-build
  lane) is a prerequisite for any Task-side prototype.
- Equivalent-payload performance comparison (baseline lane) has not
  been consumed by this audit; no speedup or zero-copy claim is made.
- `task_ui_status` confirmation-to-`confirmed` was not captured in the
  Dec 9 live probe (pending at probe time,
  docs/task-mcp-live-handoff-2026-12-09.md:58-63); ack-path behaviour
  under the real renderer remains evidenced only by unit tests §2.6.
- Subscription operations (streaming lane) have no namespace, budget,
  queue/drop semantics, or channel kind assigned; §10.3 stands.
- The installed binary predates the absolute-path MCP panel patch
  (handoff doc:67-73); installed-client evidence covers protocol
  negotiation, not the new panel/config surface.

### 12.7 Architecture env/correlation correction (supersedes §12.1.5 and the §12.5 Config row)

Architecture correction (`architecture/env-and-correlation-decision`,
superseding its earlier broadcast and §12.1.5 above):

- **Mode selection is explicit:** `TASK_MCP_TRANSPORT=legacy|vectoripc`
  (exact lowercase; unset ⇒ legacy; empty/other ⇒ `NOT_CONFIGURED`).
  Mode is **not** selected by the mere presence of an endpoint
  variable. §12.1.5's `TASK_MCP_ENDPOINT`-presence wording and the
  §12.5 Config row's "both set ⇒ `NOT_CONFIGURED`" phrasing are
  superseded by this section.
- **VectorIPC mode requires** `TASK_MCP_VIPC_ENDPOINT` with **no
  default** (sanctioned value `task.snapshot`, grammar
  `[A-Za-z0-9._-]{1,80}`); a backslash/full-path value ⇒
  `NOT_CONFIGURED` and is never passed raw to `CreateFileW`.
  `TASK_MCP_PIPE` is legacy-only and is never reinterpreted as a
  VectorIPC endpoint; any cross-mode variable set ⇒ `NOT_CONFIGURED`
  (single-authority, fail-closed). `TASK_MCP_TOKEN` is unchanged in
  both modes. Mode is fixed at startup; no silent fallback.
- **Correlation (adopted):** client-generated, nonzero, monotonic
  `u64`; one in-flight request in v1; echo mismatch ⇒ protocol error +
  channel close + no resend; server-side correlation `0` fails closed.
  This replaces §8.2's "may later pipeline" latitude for v1.
- **Freeze status unchanged:** endpoint + ops `0x100–0x106` remain
  preliminary-accepted pending vipc-audit final freeze; client-adapter
  may build module-only against injected config with not-frozen
  defaults, but `main.rs` wiring waits for final freeze. WebView
  decision v1 (no renderer change; ≥30% p95 gain gate) is consistent
  with this boundary.
- **Carried security gaps (security-review/checklist-v1, still owed by
  server-adapter/architecture before implementation):** H5 — pending/
  unauthenticated channel cap + idle deadline (canonical
  `PIPE_UNLIMITED_INSTANCES` + single acceptor can backlog-flood);
  H6 — disable-latency budget (accept-poll interval + channel-close
  wait); A4/G4 — current `serve_loop` rechecks stop before read and
  after write but not between read-complete and `execute()`/UI emit,
  so the adapter must bind requests to the session generation and
  recheck stop before dispatch and before UI emit.

### 12.8 Architecture freeze addendum — precision corrections (vipc-audit confirmations consumed)

Recorded from architecture's freeze addendum (canonical @daf0d4f,
v0.1.3-3 probe PASS; shared
`architecture/freeze-addendum-vipc-confirmations`). These refine
§7/§8.2/§12.5; where they differ, this section governs.

- **SQOS precision:** `SECURITY_IDENTIFICATION` is *client-set* and
  bounds server impersonation (vipc_win_pipe.c:1077-1086); the server
  never calls `ImpersonateNamedPipeClient`. §7's phrasing stands with
  this ownership clarified.
- **`VIPC_APP_OPERATION_MIN` is a constant only.** The transport
  enforces neither the op range nor kind/op combinations. Therefore
  the server adapter **must** app-layer enforce `kind == REQUEST` and
  `operation >= 0x100`; an unknown op `>= 0x100` ⇒ app error
  `UNKNOWN_METHOD` (consistent with agent_bridge.rs:541). The client
  must validate RESPONSE `kind` + correlation echo (§12.7).
- **Endpoint grammar quirk:** `..` etc. are valid endpoint tokens per
  `vipc_endpoint_is_valid` (vipc_status.c:59-83); the application
  namespaces its tokens, and the server binds the fixed
  `task.snapshot` (§8.2).
- **`FLAG_ERROR` semantics (decided):**
  - *Application errors* (auth / version / allowlist / unknown-op) ⇒
    `WireResponse` JSON error body **plus** `FLAG_ERROR` mirror +
    correlation echo; the channel **continues** for sequential
    requests; auth failures are not activity-logged (preserves
    agent_bridge.rs:745-755 behavior).
  - *Header conformance failures* (`operation < 0x100`,
    `correlationId == 0`, `kind != REQUEST`) ⇒ **close channel, no
    dispatch, no response**.
  - *Product-cap oversize* (request >12 288 B, §2.4) ⇒ never dispatch
    and never allocate from the header: drain +
    `INVALID_FRAME` + `FLAG_ERROR` when correlation was parsed,
    otherwise close.
  - *Transport decode failures* ⇒ canonical poison/close
    (PROTOCOL.md:105-106).
- **Peer identity:** `vipc_channel_peer_pid/session_id` are
  creation-snapshot telemetry only (§12.1.7), with the explicit
  PID-reuse caveat — never authorization.
- **Still owed before implementation** (blocks the server-adapter
  gate, not these decisions): H5 pending-channel cap + idle deadline
  and H6 disable-latency budget (§12.7), to be numbered by the
  architecture contract with server-adapter/security. vipc-audit
  publication is pending; the final freeze document follows it for
  coordinator ratification. No production wiring yet.

### 12.9 vipc-audit publication received (canonical evidence now available)

`task/docs/coordination/vectoripc/vipc-audit.md` (vipc-audit lane's
sole write; canonical HEAD `daf0d4f955b30fa6786181642caa036e3dc81b7d`,
untouched) is now the canonical-protocol witness for this audit's
§7/§12.8 claims. Independently verified there: ABI v1 layouts,
VIPC/1.0 wire (32 B LE, minor ≤ supported(0), `FLAG_ERROR` only,
16 MiB hard cap, ops `>= 0x100` convention-only and **unenforced**),
current-user-only single-ACE DACL + client SQOS + session-scoped
endpoint, one-reader (wait counts) / one-writer `BUSY`, join-before-
destroy, single-deadline with 25 ms cancel-settle, receive-timeout
poisons vs non-destructive `wait_readable`, `BUFFER_TOO_SMALL` drains
(cannot re-read), peer pid/session snapshot limits, ownership, POSIX
stub status, and the normative Task wrapper contract (its §12) plus
exact Rust-sys FFI/build inputs (its §13).

Validation actually run by vipc-audit (isolated `cl` builds under
`%TEMP%`, canonical sources read-only): 48-check probe PASS
(failures=0), upstream selftest PASS, `cpp_api.cpp` object compile
PASS, sys-build vendored `vipc.h` + `vipc_win_pipe.c` hash-match
canonical. **Not run:** full npm/CTest/ASan/stress/benches, live
Illustrator, cross-process security tests — upstream figures in that
doc are labelled as such and are not re-claimed here.

Open items unchanged by publication: architecture final freeze,
H5/H6 numbers (§12.7-§12.8); ops `0x100–0x106` / `task.snapshot`
remain preliminary per architecture, not frozen by vipc-audit.

### 12.10 FLAG_ERROR mapping FROZEN (supersedes §8.1 "mirrors" shorthand)

Architecture `architecture/flag-error-mapping-decision` (canonical
basis: PROTOCOL.md §3 — `FLAG_ERROR` means "the payload is a
product/application error response"). `FLAG_ERROR` is an
**adapter-layer marker, never a transport signal**; this supersedes
both the earlier "transport-level" phrasing and §8.1's shorthand that
the flag merely mirrors the JSON error.

Server adapter:

- success ⇒ `RESPONSE`, flags `NONE`, `WireResponse{ok:true}` payload;
- application error (auth / version / allowlist / unknown op
  `>= 0x100` / any `execute` typed error) ⇒ `RESPONSE`,
  flags `FLAG_ERROR`, with a **required parseable**
  `WireResponse{ok:false, error}` payload; operation and correlation
  echoed; an empty or unparseable `FLAG_ERROR` payload is forbidden;
- header-conformance failure (`op < 0x100`, `corr == 0`,
  `kind != REQUEST`) ⇒ **no RESPONSE, close channel** (§12.8);
- transport decode/timeout failures ⇒ **no frame**, canonical
  poison/close.

Client adapter:

- validate RESPONSE kind + correlation echo first (§12.8);
- `FLAG_ERROR` + parseable `ok:false` ⇒ application-error passthrough;
- `FLAG_ERROR` + (empty | unparseable | `ok:true`), **or**
  flags `NONE` + `ok:false` ⇒ protocol error + close +
  `TASK_UNAVAILABLE`-class, no delivery.

One-line rule both peers enforce identically:
**`FLAG_ERROR` set ⇔ `WireResponse.ok == false`; disagreement =
protocol error + close.**

Server-adapter, client-adapter, and domain-contract implement this
identically. Endpoint/ops final freeze remains pending vipc-audit
publication (§12.9 now received) + coordinator ratification.

### 12.11 Security-review publication + fresh source state (client module landed, unwired)

`task/docs/coordination/vectoripc/security-review.md` is now published
(deliverable `swdlv_d8ee667fdffe4DQhHrv39GqgGc`; shared
`security-review/handoff-v1`) — its sole write, no production edits.
Verdict concurred: the legacy opt-in in-payload token authorization
must be preserved under VectorIPC; transport DACL / session scoping /
peer pid+session snapshots admit **any** same-user same-session
process and are not authentication; ops `>= 0x100` are unenforced by
the transport (§12.8).

Fresh source state independently re-verified in this lane after that
publication (bounded PowerShell check):

- `task/agent-mcp/src/vector_ipc_client.rs` **exists** (1463 lines,
  SHA-256 prefix `73078B484B6C`) — a client module has landed
  **unwired**: `agent-mcp/src/main.rs` hash is unchanged at
  `1DA4A6C4A701…` (identical to §9.4) and contains **zero** matches
  for `vector_ipc|TASK_MCP_TRANSPORT|TASK_MCP_VIPC`. Task production
  therefore still does not use VectorIPC; `src-tauri/src/*.rs` still
  returns **0** `VectorIPC|vipc_|vectoripc` matches. §0's verdict
  stands, with this module recorded as an unwired client-side
  prototype, not a migration.
- Pre-wiring gaps security-review flags in that module (its doc is
  authoritative): G1 `FLAG_ERROR` + unparseable payload does not
  poison/close (`vector_ipc_client.rs:870`) vs the frozen §12.10
  mapping; G2 sanctioned `task.snapshot` allowlist not enforced in
  `validate()`; G3 `Debug` prints `legacy_pipe` embedding
  `token[..16]` (`:221`) — credential-adjacent exposure to fix before
  wiring; G4 stale `from_env` doc (`:298-304`, code correct); G5/G6
  minor. Engine-lifecycle v3 disposition of security-review's five
  conditions: accepted as prototype disposition (no delta re-review;
  production deadlines must still be set explicitly).
- Still owed before the server-adapter gate: H5 numbers
  (pending-channel cap / idle deadline / oversize strikes) and H6
  disable-latency budget; architecture final freeze + coordinator
  ratification pending (§12.7-§12.10). Security-review validation was
  bounded read-only searches/hashes/full reads (its §7) — no builds,
  tests, live app, or browser claimed, consistent with §9 here.

### 12.12 Architecture ack of security-review; H5/H6 assigned; oversize superseded

Architecture `architecture/security-deliverable-ack` adopts the
security-review verdict (§12.11) in full: in-payload token preserved
under VectorIPC; transport DACL/session/peer snapshots are not auth;
ops `>= 0x100` transport-unenforced; Task production still does not
use VectorIPC (src-tauri 0 matches, client module unwired, `main.rs`
hash unchanged — independently re-verified in §12.11). Client-adapter
pre-wiring gaps G1–G6 (§12.11) relayed unchanged.

Status updates since §12.11:

- **H5/H6 numbers assigned architecture-side** in
  `architecture/integration-gate-decision` (security co-sign
  requested, pending reply). The numeric values live in that shared
  record and are **not** restated here — §12.7/§12.11's "still owed"
  now reads "assigned, awaiting security co-sign".
- **Oversize disposition superseded:**
  `architecture/oversize-disposition-decision` (per vipc-audit §12.11)
  replaces §12.8's "drain + `INVALID_FRAME` + `FLAG_ERROR` when corr
  parsed else close" with **close-at-first after the `INVALID_FRAME`
  response**. H5's oversize-strike accounting is to be read subject
  to this supersession. §12.10's frozen `FLAG_ERROR` iff-rule is
  unaffected for application errors; oversize is now a
  respond-once-then-close transport-adjacent disposition, never
  dispatch, never allocate-from-header.
- Architecture final freeze still pending coordinator ratification.

### 12.13 H5/H6 co-sign sent; two adapter deltas

Supersedes §12.12's "co-sign pending" wording: security-review has
**co-signed unconditionally** the `architecture/integration-gate-decision`
numbers as amended by the oversize-disposition-decision
(close-at-first oversize approved, replacing its strike-3 condition);
the co-sign was sent direct to architecture and to server-adapter.
Two deltas recorded for final freeze:

1. The server-adapter proposal's "no auth-strike close" must conform
   to architecture's **3-consecutive-`NOT_AUTHORIZED` ⇒ close** rule.
2. Engaged-idle **60000 ms applies post-auth only**; pending pre-auth
   stays **3000 ms** — the server-adapter's combined 30 s idle value
   is to be split accordingly.

Remaining gates unchanged: coordinator ratification of the final
freeze + gates 2/3. No files claimed by security-review beyond
`security-review.md`.

### 12.14 H5/H6 FROZEN, revised set (supersedes §12.13 deltas and §12.12 oversize wording)

Architecture `architecture/h5-h6-freeze-decision`, superseding the
H5/H6 numbers in `architecture/integration-gate-decision`:

- **H6 (disable latency):** accept_poll 250 ms; operation 3000 ms;
  listener gone ≤300 ms after disable; idle full disable ≤600 ms;
  busy worst ≤3500 ms; session generation rechecked **before dispatch
  AND before UI emit** (stale ⇒ no dispatch / suppress emit) —
  closing the A4/G4 gap (§12.7).
- **H5 (channel bounds):** max **4 concurrent channels**, **no accept
  beyond bound + zero queue** (supersedes accept-close); pending
  first-frame 3000 ms; frame assembly 3000 ms from first byte;
  engaged idle **30 s** with no complete frame, waited in 250 ms
  slices; workers ≤4, one-in-flight per channel.
- **Auth:** **NO strike-close frozen** — architecture strike-3 is
  **withdrawn**; parseable `NOT_AUTHORIZED` + `FLAG_ERROR` continues
  (flood bounded by cap/deadlines/workers; silent-close only on a
  flood pattern). This supersedes §12.13 delta (1).
- **Idle:** engaged idle is **30 s**, not the 60000 ms post-auth value
  in §12.13 delta (2); pending pre-auth 3000 ms stands.
- **Request oversize:** close-at-first after
  `INVALID_FRAME` + `FLAG_ERROR` **when correlation was parsed**
  (not the server-adapter strike-3). Refines §12.12.
- **Response oversize (>131072):** never emit; close + telemetry
  (server bug).

Security-review: this revised set supersedes its earlier H5/H6
co-sign numbers (auth strikes, 60 s idle, accept-close, ≤1000 ms idle
disable) — co-sign/objection on this set requested. Server-adapter
gate inputs complete pending that reply + coordinator ratification;
no production wiring yet.

### 12.15 H5/H6 CONSOLIDATED FINAL — correction to §12.14 (governing set)

Architecture `architecture/h5-h6-consolidated-final` **corrects
§12.14 above**: §12.14's no-strike-close, engaged-idle-30 s, and
no-accept-beyond-bound items restated the server-adapter's original
proposal after security-review had ruled against it, and are
**superseded** by this section. Final numbers:

- **Channels:** max 4 engaged channels; excess ⇒
  **accept-then-immediately-close, counted, no-dispatch** (no-accept
  withdrawn; server `gate-decision-adoption-v1` + security
  parenthetical align).
- **PendingAuth:** 3000 ms with no complete frame; auth failures
  increment a consecutive counter (reset on success);
  **3 ⇒ CLOSE**.
- **Engaged** (post first authenticated frame): idle **60000 ms**
  with no complete frame, reset by any complete frame; auth strikes
  same counter, **3 ⇒ CLOSE**.
- **Frame assembly:** 3000 ms from first byte.
- **Request oversize:** close-at-first after
  `INVALID_FRAME` + `FLAG_ERROR` (§12.14 stands here).
- **Response oversize (>131072), CONFIRMED:** synthesize a
  within-cap `INVALID_FRAME` + `FLAG_ERROR` **pre-send**; never emit
  >131072; channel **CONTINUES** + telemetry (peer-conformed,
  server-side failure) — supersedes §12.14's never-emit+close for
  this case.
- **H6:** accept 250 ms / operation 3000 ms / client 6000 ms;
  listener ≤300 ms after disable; idle-disable cap ≤1000 ms (server
  target ≤600 ms); busy cap ≤3600 ms (target ≤3500 ms); generation
  rechecked before dispatch **and** before UI emit; destroy only
  after accept-return + drain.

Status: security co-sign unconditional recorded for this set;
server-adapter adoption v1 confirmed conforming (incl. sys-direct
Stage A/B). Remaining: coordinator ratification + sys/ffi + client
G1–G4 gates (§12.11). No production wiring yet.

### 12.16 H5/H6 NORMATIVE FINAL — addendum superseding §12.15 (governing set)

Architecture `architecture/h5-h6-normative-final` supersedes its own
consolidated-final broadcast (§12.15): security-review's latest
clarified position controls (its revised co-sign explicitly
supersedes its first co-sign deltas; `final-reconciliation` is marked
superseded on auth/idle). §12.14's set aligns with the normative set
except the flood number, now assigned:

- **Channels:** max 4; **NO accept beyond bound, zero queue**
  (security: accept-close telemetry not required, no objection).
- **Pending:** 3000 ms no-complete-frame. **Engaged idle: 30000 ms**,
  waited in 250 ms slices. **Frame assembly:** 3000 ms from first
  byte.
- **Auth: NO strike-close** (256-bit token; flood bounded by
  caps/deadlines/workers) — **except** the assigned flood definition:
  **≥5 consecutive `NOT_AUTHORIZED` within a sliding 60 s window per
  channel (reset on success) ⇒ silent close on the 5th, no response;
  the first 4 remain parseable and continue.**
- **Request oversize:** close-at-first after `INVALID_FRAME` +
  `FLAG_ERROR` (unchanged, §12.15).
- **Response oversize (>131072):** **never emit, close + telemetry**
  — synthesize-and-continue (§12.15) is superseded.
- **H6:** accept 250 ms / operation 3000 ms / client 6000 ms;
  listener ≤300 ms after disable; idle disable ≤600 ms; busy
  ≤3500 ms; generation rechecked before dispatch and before UI emit.

Status: security co-sign unconditional on this revised set;
remaining gates are coordinator ratification + sys/client gates.
§12.15 is retained only as superseded history — do not implement
from it.

### 12.17 Architecture freeze contract published (governing contract received)

`task/docs/coordination/vectoripc/architecture.md` (395 lines, §§0-11;
deliverable `swdlv_d8ed1f473ffeJ78zf5CTvYduqX`; architecture lane's
sole write, no production edits) is now the governing contract for
final freeze / coordinator ratification. Its set is consistent with
§12.16 (normative H5/H6) and adds, beyond §12.1-§12.16:

- endpoint `task.snapshot` singleton; ops `0x100–0x106` over
  **unchanged JSON v1 payloads** (app-layer kind/op enforcement,
  transport unenforced — §12.8);
- `TASK_MCP_TRANSPORT` legacy-default, native-owned selection +
  exact `task.snapshot` client allowlist (§12.11 G2);
- per-request envelope token, no hello; SYSTEM-ACE drop (breaking;
  legacy-only SY); client-set SQOS identification; peer_pid
  telemetry-only (§7, §12.8);
- `FLAG_ERROR <=> ok:false` with **poison-on-any-parse-failure** and
  an `INVALID_FRAME` named-exception local abandon (refines §12.10's
  client disposition: disagreement still closes, with the named
  exception handled locally rather than delivered);
- request oversize close-at-first / response oversize
  never-emit+close (§12.16);
- normative H5/H6 exactly as §12.16 (max4 no-accept zero-queue,
  pending 3000 ms, engaged idle 30000 ms, assembly 3000 ms, flood
  ≥5 consecutive `NOT_AUTHORIZED`/60 s reset-on-success silent-close;
  H6 250/3000/6000, listener ≤300 ms, idle ≤600 ms, busy ≤3500 ms,
  generation recheck dispatch+emit);
- **dependency packaging, two-stage:** sibling Stage A gated,
  vendored Stage B required for shipping;
- **integration order:** sys → domain → adapters → integration
  wiring → parity/measured adoption; **rollback = unset
  `TASK_MCP_TRANSPORT` ⇒ legacy**.

Handoffs as published: sys-build/ffi complete crate + ABI `--locked`
(ffi raw corrections owed); domain-contract realize spec v7 crate;
server-adapter implement seam per architecture §§5-6 (admitted task
needed); client-adapter security delta v3 + integrator pins 6000 ms
(module accepted architecture-side, still unwired — §12.11);
integration sole wiring owner; streaming/engine prototypes stay
gated, no ops > `0x106`; webview no renderer change; acceptance
certifies on the parity fixture. Coordinator ratification requested.
Architecture validation honesty: reads + source seams only, no
cargo/benchmark reruns (peer evidence attributed in its §§9-10).

### 12.18 Engine-lifecycle seam delivered, unwired (fresh source state)

The admitted engine-lifecycle task delivered
(`swdlv_d8ecf11b0ffeeLq6EdlkNGlC4w`; shared
`engine-lifecycle/task-handoff`): a Rust seam at
`task/src-tauri/src/vectoripc_engine_lifecycle.rs` (796 lines,
verified present in this lane) plus its doc
`engine-lifecycle.md` — **UNWIRED**: `lib.rs` contains no
`vectoripc_engine_lifecycle` reference (verified), leaving
integration as sole wiring owner (§12.17). API: `Engine`
`start` / `begin_operation` (`OperationGuard`) / `begin_accept` /
`end_accept` / `request_stop` / `destroy` / `fail` /
`check_current_for_dispatch`, orthogonal `UiPresence` + cadence,
recorder opt-in, single-collector lease; hooks map to canonical
`vipc_server_create/accept/destroy` for the server-adapter when
admitted. H5/H6 normative numbers (§12.16) are documented there as
adapter obligations (its doc §3), not enforced by the seam itself.

Validation as reported by that lane: `rustc --test` standalone
**13/13 pass, exit 0**; no cargo/live/browser claims. Prior C++
prototype under `vector-ipc/prototypes/` untouched (canonical
read-only in that task). This changes no §12.17 disposition:
`vectoripc_engine_lifecycle.rs` is a new unwired module in
`src-tauri/src/`; the §0 verdict (Task production does not use
VectorIPC) is unaffected until integration wires it.

### 12.19 Architecture Phase 2 CONSOLIDATED contract (supersedes §12.17 record on amended topics)

`task/docs/coordination/vectoripc/architecture.md` now stands at
465 lines (deliverable `swdlv_d8ebe7436ffeNhG2C6lQ4ckpMn`;
architecture lane's sole write, no production edits). It reconciles
the Phase 1 freeze + later amendments into one normative record
(supersession index §11) and **supersedes §12.16/§12.17 on the topics
it amends**:

- **Auth counters amended (governing flood/strike semantics):** two
  *independent* counters per channel (architecture §5, lines 239-252).
  *Strike:* consecutive `NOT_AUTHORIZED`, reset on first successful
  auth; the **3rd is flushed parseably** (`NOT_AUTHORIZED` +
  `FLAG_ERROR`, corr/op echoed), **then** close. *Flood:* independent
  sliding-60 s timestamp count; success does **not** clear it
  (entries expire individually after 60 s); **≥5th windowed failure
  ⇒ silent close on that failure, no RESPONSE**, canonical-code
  telemetry only. §12.16's single "≥5 consecutive … reset on success"
  flood wording is superseded; any RESPONSE actually sent is
  parseable (§12.10 unchanged).
- **H5 channel bound restated:** max 4, no accept beyond bound, zero
  process-local queue — excess stays in canonical attach retry
  bounded by client deadlines; `BUSY` is an internal programming
  error, surfaced immediately, never a retryable I/O error
  (architecture lines 230-238).
- **Domain-contract crate realized:** architecture reran its suite
  (`cargo test --locked --offline`, isolated): **16 passed (5+11)**;
  engine-lifecycle seam reran (`rustc --test --edition 2021`
  standalone): **13 passed**; rust-sdk workspace tests claimed
  passing (attributed, not rerun by architecture). Sys-direct
  amendment **deferred**: server design pinned sys-direct; revisit
  only after the server seam lands and passes, by explicit amendment.
- **Stage B tightened:** Task-local vendored ABI is now required
  **before integration wiring beyond isolated fixtures** (coordinator
  Phase 2 priority 1; pin at `daf0d4f` into
  `task/crates/vectoripc-sys/**`, no reimplementation, hashes
  re-verified at that gate, no sibling path / FetchContent / ESABI /
  ExternalObject in shipping builds) — advancing §12.17's "before
  shipping/default-on".
- **§7.1 dispatcher seam (new, concrete):** the existing
  `execute(payload, credential, monitor, ui, activity, app)` core
  (`agent_bridge.rs:419-441`) is reused **verbatim** as the shared
  transport-independent dispatch entry for both transports;
  adapters own only framing / correlation-op mapping / deadlines /
  generation rechecks and must not duplicate auth/version/activity
  logic. Server flow: header conformance → generation recheck →
  construct existing JSON `WireRequest` (per-request token,
  op-derived method) → seam → map `WireResponse` to VIPC RESPONSE.
- **Feature separation:** Cargo feature `vectoripc` in both
  `src-tauri` and `agent-mcp`, **default OFF**; feature-off +
  `TASK_MCP_TRANSPORT=vectoripc` ⇒ fail-closed `NOT_CONFIGURED`
  (never panic, never silent legacy fallback). Stage A sibling dep
  exists only under the feature; Stage B replaces the path under the
  same feature.
- **Cycle break:** opt-in experimental wiring does not wait for
  performance; parity fixture waits for wiring; measurement waits
  for fixture; **default adoption only** waits for measurement +
  independent acceptance. Synthetic ping/matrix numbers are context
  only — no speedup/zero-copy claim.
- **Coordinator direction recorded:** isolated opt-in **APPROVED**;
  release/default **NOT ratified**. Peer review requested:
  security-review (incl. client v3 delta concurrence before wiring)
  + coordinator ratification. Handoffs §8: sys/ffi ABI `--locked`,
  server seam implementation, client integrator 6000 ms pin +
  `ENDPOINT_BUSY` confirm, integration sole wiring owner. No
  defaults changed; no wiring authorized by the broadcast itself.

---

## 13. Mandatory reseed re-audit (2026-12-13, current source supersedes stale docs)

Seed ingestion confirmed by this section's existence in the reserved
lane (this session holds no active task run at write time — ingestion
is evidenced by the re-audit below, not by scheduler admission).
Read in full for this pass: `coordinator-swarm-reseed-20261213.md`,
`coordinator-native-integration-handoff.md`, `architecture.md`
(Phase 2, 465 lines), `acceptance.md` (sixth amendment, B1–B8/N1–N6),
`security-review.md`, `STYLE_GUIDE.md`, `vector-ipc/AGENTS.md`, and
current source. **Stale-document corrections:** security-review §0.3/§7
("src-tauri 0 VIPC matches, client module unwired, `main.rs` hash
unchanged") and task-audit §9/§12.11 tripwires are superseded by the
hashes below. Acceptance's sixth amendment is the current gate state:
feature wiring landed behind default-OFF features, fixture 39+1,
agent-mcp 27/27, agent_bridge 19/19 (acceptance reruns, attributed —
not re-run here), strict in-crate MCP clippy FAILS (11 errors),
full production acceptance **NOT CERTIFIED**. Coordinator-owned
`tests/vectoripc-server-adapter-fixture/src/resilience.rs` does not
exist yet at check time (verified absent) and was not touched.

### 13.1 Current source tripwires (this pass, measured)

| File | Lines (measured) | SHA-256[:12] | vs §9 tripwire |
|---|---|---|---|
| `src-tauri/src/agent_bridge.rs` | 1285 | `BA9C5FA6D044` | **changed** (was `A48AB9366EFE`, 991) |
| `src-tauri/src/lib.rs` | 1250 | `F94DD6ACC347` | **changed** (was 1225) |
| `src-tauri/src/vectoripc_server_adapter.rs` | 527 | `298A8CDBCD1B` | new (551 lines by read) |
| `agent-mcp/src/main.rs` | 214 | `DE493D0145B1` | **changed — now wired** (was `1DA4A6C4A701`) |
| `agent-mcp/src/vector_ipc_client.rs` | 1680 | `2E5AC671FC69` | changed (was 1463/`73078B484B6C`) |
| `agent-mcp/src/vector_ipc_native_link.rs` | 171 | `B0A635523264` | new |
| `src-tauri/src/agent_api.rs` | 667 | `3939FD6ECBAD` | **identical** |
| `src-tauri/src/monitor.rs` | 2477 | `C0AD4CA46508` | **identical** |
| `src-tauri/src/flight_recorder.rs` | 2307 | `FA39FDF90DE9` | **identical** |
| `src-tauri/src/vectoripc_engine_lifecycle.rs` | 796 | `6D07D78F8331` | present, still unwired (no `mod` in `lib.rs:1-82`) |

All §2/§5/§6 line citations to `agent_bridge.rs`/`lib.rs`/`main.rs`
from the original pass are stale by the integration delta
(+~300 lines in agent_bridge: generation atomics 232-235,
`dispatch_payload` 417-427, adapter slot/start/stop 437-501,
`live` pre-emit checks 611-641, `execute` signature 563-585).
`agent_api`/`monitor`/`flight_recorder` citations remain exact.

### 13.2 Feature gating — verified (with one asymmetry)

- Cargo: `src-tauri/Cargo.toml:68-70` `vectoripc = ["dep:vectoripc",
  "dep:task-ipc-contract"]`, **no `default` entry ⇒ default OFF**;
  `agent-mcp/Cargo.toml:7-8` same shape. Optional deps point at
  Task-local `../crates/vectoripc` (src-tauri:92, agent-mcp:11) —
  single `links=vectoripc` graph per consumer by construction.
- Server: `lib.rs:3-4` `#[cfg(feature="vectoripc")] mod
  vectoripc_server_adapter;` Adapter field/start/stop are cfg-gated
  (`agent_bridge.rs:234-235,437,469,495`). `dispatch_payload`
  (417), `current_generation` (382), `vectoripc_server_opted_in`
  (394) are compiled unconditionally (dead-code allowed) — seam
  presence without listener code in feature-off builds.
- Client: `main.rs:6-9` cfg mods; `execute()` prefers the VIPC
  client when constructed (102-113); startup gate exact
  `TASK_MCP_TRANSPORT=="vectoripc"` (208-217); legacy pipe accepted
  only under unset/`legacy` (222-224). Feature-off + vectoripc
  selection ⇒ client `None` + pipe `None` ⇒ `NOT_CONFIGURED`
  fail-closed ✓ (matches architecture §7.1).
- **Asymmetry (F3 below):** server-side, feature-off +
  `TASK_MCP_TRANSPORT=vectoripc` does **not** fail closed — the cfg'd
  block in `lib.rs:194-215` is compiled out, so `change_with_app`
  still binds the legacy listener and enable succeeds.

### 13.3 Findings — duplicate listener/collector/UI-ack/permission paths

Bind-site inventory (grep this pass): exactly two production
listener families — legacy `new_pipe` (agent_bridge.rs:292-294,
standby :836) spawned via `serve_loop` (:315-316), and
`AdapterSession::start` → `Server::bind` (vectoripc_server_adapter.rs:72)
reached only via `bind_vectoripc_adapter_locked` (agent_bridge.rs:485)
← `start_vectoripc_adapter` (:438, adapter-lock :448) ← `lib.rs:205`.
`stop_vectoripc_adapter` callers: `lib.rs:213` + tests only. No other
`Server::bind`/`new_pipe` sites in `src-tauri/src/` (test fixtures
excluded). Collector inventory: `monitor.rs`/`flight_recorder.rs`/
`agent_api.rs` hashes identical to §9 — **exactly one sampler, one
HistoryRing/PcodecRecorder chain, no second collector**; adapter
threads are 1 listener (`task-vectoripc-listener`, :76) + ≤4 channel
workers (`task-vectoripc-channel`, :129), transport-only, dispatching
into the existing snapshot via `dispatch_payload` → `execute` →
`agent_api`. PASS on collector uniqueness.

- **F1 [HIGH] Dual listener in vectoripc mode — selection is additive
  server-side, exclusive only client-side.**
  `change_with_app(true)` binds the legacy pipe and spawns
  `serve_loop` **unconditionally** (agent_bridge.rs:284-292,315-317),
  in every mode. `lib.rs:196-211` then additionally starts the
  VectorIPC adapter when the Task process env is exactly
  `vectoripc` (predicate :394-396). Result: with feature on +
  env=vectoripc, **both** `\\.\pipe\task-agent-{pid}-{token[..16]}`
  (SYSTEM+user DACL, :774, :796) **and**
  `VectorIPC.{session}.task.snapshot` (current-user-only canonical
  DACL) accept connections under the **same** per-enable token,
  session, `UiControl`, and `ActivityRing` (shared via `LiveSession`
  clone into `dispatch_payload` :418-425 vs legacy `serve_loop`
  token clone :316). `AgentConnection` still exposes only the legacy
  pipe+token (517-525) — no mode field (acceptance #20 caveat stands).
  Exclusive selection (§12.7/§12.19, rollback unset⇒legacy) is thus
  enforced on the MCP client (`main.rs:208-224`) but **not** on the
  Task server: a vectoripc-mode Task still accepts legacy-pipe
  requests from any same-user process holding the session token.
  Fix owner: integration (gate the legacy bind on transport
  selection, or document dual-bind as intentional transitional
  posture with its own acceptance row — currently neither).
- **F2 [MEDIUM] Legacy pre-emit/disable race remains; VIPC path is
  fixed — asymmetric A4 closure.** VIPC dispatch passes a `live`
  predicate (`dispatch_payload` :424-425) checked after
  `request_with_focus`/`request` and before `dispatch_navigation`
  (:611-614, :638-641; pending cleared on stale) and the adapter
  rechecks `live()` after dispatch before send
  (vectoripc_server_adapter.rs:293-295). Legacy `serve_loop` calls
  `execute(..., None)` (:855) — `live=None` disables both checks, so
  a legacy request read just before disable can still emit UI
  navigation (and can return a data response written after disable,
  write bounded 3 s :864-868). Pre-existing legacy gap
  (security-review §1), now transport-asymmetric. Fix owner:
  integration (pass the same atomic-mirror predicate on the legacy
  path; `is_generation_live` is lock-free by design :398-404).
- **F3 [MEDIUM] Feature-off server silently downgrades selection.**
  With feature `vectoripc` OFF, `TASK_MCP_TRANSPORT=vectoripc` on the
  Task process is ignored (cfg block compiled out, `lib.rs:194-215`)
  and enable binds legacy successfully — no `NOT_CONFIGURED`, no
  signal in `set_agent_connection`'s result. Client side fails
  closed correctly (`main.rs:211,222-224`). Architecture §7.1's
  fail-closed rule is thus met only on the client binary. Same token
  auth applies either way, so impact is selection-honesty +
  broader-than-intended DACL surface (SYSTEM ACE legacy vs
  current-user-only canonical), not an auth bypass. Fix owner:
  integration (non-feature build: if env selection == "vectoripc",
  return an explicit error from `set_agent_connection(true)`).
- **F4 [MEDIUM] Silent VectorIPC listener death.** In
  `listener_loop`, channel-worker spawn failure `break`s the loop
  (:128-134) and any non-timeout accept error `break`s (:136-137);
  the thread then joins workers and exits with no telemetry, no
  slot clearing, and no `AgentConnection` change — the session
  reports enabled while the endpoint is dead. `AdapterSession`
  holds the `JoinHandle` (:47,87-91) but nothing polls
  `is_finished`. Same class as acceptance N4 (still open). Fix
  owner: server-adapter/integration (surface via adapter slot state
  or activity-visible error; at minimum log-free telemetry counter
  — note F1's dual-bind currently masks this: legacy still answers).
- **F5 [LOW] Coincident strike/flood-trip precedence unspecified.**
  Adapter checks flood (window ≥5 ⇒ silent break, :284-286)
  **before** send, strike-close (≥3) **after** send (:309-311).
  Sequence bad,bad,good,bad,bad,bad trips flood (5th windowed) and
  strike (3rd consecutive) on the same failure: the response is
  silently dropped, so the strike rule "3rd flushed parseably then
  close" (architecture §5) does not hold on the coincident trip.
  Defensible (flood-silent wins) but undocumented; architecture
  should state precedence explicitly.
- **F6 [LOW/INFO] Disable/enable ordering is correct; two residual
  windows.** Disable: `change_with_app(false)` stores
  `live_generation=0` SeqCst before dropping the session under the
  state lock (:272-274), **then** `lib.rs:213`
  `stop_vectoripc_adapter` takes the slot under the adapter lock,
  releases it, and joins outside all locks (:496-501) — the
  coordinator handoff's deadlock warning is honored; no join under
  `state`. Re-enable mints generation via
  `fetch_add(1).wrapping_add(1)` (:309) — wrapping to 0 is rejected
  by `is_generation_live` (:402-404) and `start_at` (:67), so the
  2^64-wrap collision fails closed (next enable recovers by
  increment). Residuals: (a) `live_generation` is published at :319
  **after** the legacy spawn (:315) — legacy path ignores the mirror
  anyway (F2); VIPC start happens only after `change_with_app`
  returns (`lib.rs:193→205`), so no dispatch window. (b) A
  concurrent enable racing disable: `start_vectoripc_adapter`
  captures generation (:439) before the adapter lock (:448);
  `start_at` rechecks liveness at bind
  (vectoripc_server_adapter.rs:67), and the disable path's stop
  blocks on the same adapter lock until the slot is stored, then
  joins — bounded transient bind for a just-revoked generation with
  zero dispatch (`dispatch_payload` generation filter :420), not a
  zombie. UI-ack paths (`acknowledge_view/focus` :330-370) carry no
  generation check, relying on per-session fresh `UiControl` seeded
  from CSPRNG bytes (:303-307) + exact id/pid/ticks matching +
  live-process revalidation (:340-342) — unchanged from §2.6,
  no duplicate ack authority found (single `UiControl` per session,
  single pending slot, shared by both transports — by design).

### 13.4 Legacy compatibility verdict (current source)

| Invariant | Legacy mode (unset/legacy) | VectorIPC mode (feature on) |
|---|---|---|
| Default transport | legacy pipe ✓ (`main.rs:222-224`, server always binds) | client VIPC-only ✓ / server **dual-bind (F1)** |
| Feature-off build | legacy ✓ | client `NOT_CONFIGURED` ✓ / server silently legacy **(F3)** |
| Token per enable, constant-time, per-request | ✓ unchanged (`agent_bridge.rs:282-284,701-707`) | ✓ same token via `dispatch_payload` (:420-425); adapter holds none (adapter :37) |
| UI ack / pending / expiry / `ack_probe` | ✓ unchanged semantics; **no pre-emit live check (F2)** | ✓ pre-emit checks both layers (:611-641, adapter :293) |
| Activity privacy (≤64, no args/token) | ✓ (`:21-46,583`) — shared ring both transports | ✓ same ring via seam |
| Caps/timeouts | 12288 / 131072 / 3 s / 6 s ✓ (:847,862,124) | ✓ product caps in adapter (:179,263); 250 ms polls, 3 s budgets, 30 s engaged idle (:20-24) |
| Auth counters | n/a (legacy sequential, no strike/flood) | ✓ dual counters in adapter (:274-292,309-311) modulo F5 precedence |
| Sampler/recorder | single, byte-identical hashes ✓ | same single source via `agent_api` ✓ |

### 13.5 Concrete next actions (owners, evidence to produce)

1. **integration:** resolve F1 (exclusive server selection or record
   dual-bind as accepted posture in architecture.md) and F3
   (feature-off server fail-closed on vectoripc selection); produce
   a test: feature-on + env=vectoripc enable ⇒ legacy pipe connect
   refused (post-fix) or explicitly counted (if dual-bind accepted).
2. **integration:** close F2 by passing the atomic live predicate on
   the legacy `serve_loop` execute call; test: disable during
   in-flight `openView` read ⇒ no `task-agent-navigate` emit.
3. **server-adapter:** close F4 (listener-death surfacing) and F5
   (document/decide coincident-trip precedence with architecture);
   resp-oversize telemetry (adapter :263-264 currently silent break).
4. **acceptance/coordinator:** B1 ratification, B6 parity fixture
   (real `dispatch_payload`, not synthetic), strict MCP clippy
   (N1) — all unchanged from sixth amendment; this re-audit adds
   F1–F3 to the B4 correction list.
5. This lane's next evidence: after F1/F3 disposition lands, re-hash
   `agent_bridge.rs`/`lib.rs`/`main.rs` and re-run the bind-site
   inventory above; no builds were run in this pass (bounded
   read-only source audit; acceptance's 39+1 / 27/27 / 19/19 reruns
   are attributed peer evidence, §13 intro).

### 13.1 Phase 3 reconciliation received — F1 stands unaddressed

Architecture §12 (619 lines; deliverable
`swdlv_d8ebe7436ffeNhG2C6lQ4ckpMn`) ratifies **isolated opt-in
only** (D1; release/default NOT ratified, NOT CERTIFIED concurred)
and source-verifies the legacy-direction listener gate
(`lib.rs:194-215` exact env predicate + fail-closed rollback,
architecture §12.1) — i.e. legacy/unset mode never binds the VIPC
endpoint. That agrees with §13.2's client/server legacy-mode rows.

It does **not** address §13 F1's converse: in vectoripc mode
`change_with_app` still binds the legacy pipe unconditionally
(agent_bridge.rs:284,315-317) and `lib.rs:203-211` binds the adapter
*in addition*. No §12 decision records dual-bind as accepted
posture. **F1 therefore stands open** for integration/architecture
disposition. D2 (absolute 3000 ms pending deadline from accept,
assembly capped by remaining pending — adapter :205-212) and D3
(counters as implemented: strike reset on successful auth *or other
authenticated outcome*, VERSION_MISMATCH/INVALID_REQUEST preserve
count — adapter :287-292) match current source as re-audited in
§13; F5's coincident strike/flood precedence remains unstated in
§12.2 D3. D5 (server env-owned accepted; N3 mode-visibility field
owed in `AgentConnection`) is compatible with F1's visibility point.
Minor drift: architecture/acceptance cite UI-emit rechecks at
`agent_bridge.rs:603-606,630-633`; current source places them at
`:611-614,638-641`. No other §13 finding is superseded by §12.

### 13.2 vipc-audit reseed probe corroborates F4, adds saturation semantics

vipc-audit's reseed ingestion (§17 of its doc; shared
`vipc-audit/reseed-findings`) executed an isolated `cl` probe
against canonical C: **17/17 PASS**. Findings touching §13:

- **F4 root cause confirmed/extended (their F2):** the adapter
  breaks its listener loop on **any** non-timeout accept error
  (vectoripc_server_adapter.rs:136-138, as found in §13 F4), while
  canonical C recovers transient pre-accept disconnects internally
  (their D22) — so a transient disconnect that the transport would
  have absorbed can silently kill the Task listener (acceptance
  #11/N4 cause). Their recommendation direction (continue on
  transient accept errors, surface repeated failure) should be read
  with §13 F4. Coordinator `resilience.rs` untouched by them;
  fault-tests received direct handoff.
- **Saturation semantics (their F1, distinct from §13 F1 dual-bind;
  numbering collision noted):** at max4 the kernel holds **exactly
  1 pending instance** — a pre-accept connect succeeds unserviced,
  a 2nd concurrent connect gets `ENDPOINT_BUSY` (11) from the OS,
  concurrent accept ⇒ `BUSY` (6), post-destroy ⇒ `NOT_FOUND` (10).
  Consequence for §12.16's "no accept beyond bound, zero queue":
  the 5th client OS-connects into the kernel's single pending slot
  and waits unserviced (bounded by client deadlines); the correct
  fixture assertion is connect-ok-no-service, not connect-refusal.
- **Slowloris:** partial header ⇒ receive TIMEOUT poisons only that
  channel; server healthy (their 17-check probe). Consistent with
  adapter assembly-budget break at :229-230.
- **Busy-disable bound is conditional** (their F5): H6 worst-case
  holds only if synchronous dispatch returns — same residual noted
  in §13 F6 (dispatch itself has no adapter-side deadline).
- 10/11/6 error mapping, DACL/SQOS inheritance, native-codec
  delegation: PASS per their probe. Not run there: fixture suite
  (39+1 remains coordinator-attributed), builds/benches/live/browser.
  Full production acceptance NOT CERTIFIED stands (§13 intro).

### 13.3 Architecture §12.5 dispositions F1–F6 received (F1 confirmed freeze violation)

Architecture `architecture.md` §12.5 (now 686 lines; deliverable
`swdlv_d8ebe7436ffeAvSx257Tk27dlL`), source-verified there,
dispositions §13 as follows (read in full this session):

- **F1 [HIGH] — CONFIRMED freeze violation (D9).** Dual bind
  verified (`agent_bridge.rs:284,315` legacy always binds;
  `lib.rs:203-211` additionally binds VIPC): same token/UI/activity
  via two endpoints, exclusive client-side only; also defeats H5
  bounds on the legacy listener. **Required: exclusive bind** —
  transport enum computed once (native-owned, at the `lib.rs` call
  site) into session creation; exactly one listener; VIPC start
  failure fails closed with **no legacy fallback bind**. Blocks
  running-Task certification only; isolated fixtures unaffected.
  Integration-owned; §12.1's legacy-mode verification stands and
  does not verify the converse away.
- **F3 (D10):** feature-off + env exactly `vectoripc`, and any other
  non-empty invalid `TASK_MCP_TRANSPORT` in either feature state ⇒
  enable fails closed binding **neither** listener, mirroring the
  client env matrix. Unset/`legacy` ⇒ legacy only (verified).
- **F2 (D11):** legacy pre-emit gap verified, **legacy-only**
  disposition — unreachable in exclusive VIPC mode under D9; no
  legacy semantics change bundled in Phase 3. Line drift corrected
  (rechecks at `agent_bridge.rs:611-614,638-641`).
- **F5 (D13) precedence now stated:** per failure frame increment
  both counters, then **flood first** (windowed ≥5 ⇒ silent close,
  no RESPONSE, regardless of strike count); else strike 3rd flushed
  parseably then close. Counters independent (flood expires by time
  only; strikes reset on success). Matches adapter order
  (`:284-286` before `:309-311`) — §13 F5 closed as documented
  behavior, not a code defect.
- **F4 (D12 = N4/B4):** silent listener death must surface —
  bind/spawn failure propagates to enable result; runtime accept
  failure transitions to a visible listener-dead state
  (status/telemetry, canonical codes only), never silent death
  with a still-"enabled" session. Corroborated by vipc-audit's
  D22 root cause (§13.2).
- **F6:** disable order concurred, no action; D9 must preserve it
  (rollback path included).

Evidence honesty (architecture): greps/reads this session only, no
builds/tests rerun, no production edits, `task=null` at ingestion
not claimed as settlement. Integration owns F1/F3/F4 corrections;
security concurrence requested on D9/D10/D13 at ratification.

### 13.4 sys-build reseed evidence received (Stage B vendor/one-links, B3 input)

sys-build reseed ingestion (session `task=null`, no settlement
claimed from admission; shared `sys-build/reseed-evidence`, packaging
handoff sent direct) executed, per its lane: vendor digests + tag
**7/7 PASS**; exactly **one `links=vectoripc` chain** across the
src-tauri/agent-mcp/safe-SDK graphs (`cargo tree --offline
--locked`; feature-off excludes the sys crate); isolated offline
test **6/6**, fmt 0, clippy `-D warnings` 0, release ok (1 static
lib). No sys-owned defects found → no edits. This supports the B3
vendor-pin half of §13.2's Stage B gate (hash/one-`links`); the
remaining B3 items (packaging hash/diff vs canonical at decision
time, deferred sys-direct-vs-SDK amendment) are unchanged.
Full production acceptance NOT CERTIFIED concurred (synthetic-
dispatcher fixture limits stand). Coordinator `resilience.rs`
lane untouched/noted.

---

## 14. Wave 2 reseed re-audit — `current()` liveness, stale-enabled risk, single sampler (2026-12-13)

Seed ingestion confirmed by execution of this re-audit (session
`task=null` at write; doc-only in the reserved lane, no settlement
claimed from admission). Read in full: both coordinator reseeds,
`architecture.md` (Phase 2 + §12/§12.5), `acceptance.md` (eighth
amendment state in B4: R1/R2/R3 fixed, F1 exclusive bind verified,
D10 hardening owed, clippy green latest reruns), `security-review.md`,
`STYLE_GUIDE.md`, `vector-ipc/AGENTS.md`, and current source below.
Coordinator-exclusive files (`vectoripc_listener_health.rs`,
surgical `vectoripc_server_adapter.rs`, fixture `resilience.rs`)
were **read/inspected only, not edited**; `vectoripc_listener_health.rs`
does **not exist yet** at check time (verified missing) and
`resilience.rs` was likewise absent in §13 — both remain
coordinator-lane deliverables, not blockers for this audit.

### 14.1 Fresh tripwires (this pass)

`agent_bridge.rs` 1327 measured lines, SHA-256[:12] `83502B072DFC`
(changed again from §13's `BA9C5FA6D044`); `lib.rs` `F94DD6ACC347`
(**unchanged** since §13); `vectoripc_server_adapter.rs`
`42BF2BC9BBA8` (538 measured); `agent-mcp/src/main.rs`
`49765A4D59F3`; `vector_ipc_client.rs` `04095E85DD69`.
`agent_api.rs` `3939FD6ECBAD`, `monitor.rs` `C0AD4CA46508`,
`flight_recorder.rs` `FA39FDF90DE9` — **all three identical again**,
so §13's single-sampler/bounded-recorder PASS stands byte-for-byte:
one `task-process-sampler`, one optional-history `sync_channel(1)`,
one `PcodecRecorder` chain (§6.1 bounds unchanged); adapter threads
remain transport-only (1 listener + ≤4 channel workers, dispatching
into existing snapshots). Engine-lifecycle module still unwired
(`lib.rs` hash unchanged, no engine mod).

### 14.2 F1 (dual listener) is FIXED in current source — verified

`change_with_app` now computes server selection itself
(agent_bridge.rs:297-307): exact `TASK_MCP_TRANSPORT=="vectoripc"`
(`vectoripc_server_opted_in`, :394-396 in prior numbering; predicate
unit test `:1317-1326`) with feature compiled ⇒ VIPC mode binds
**nothing legacy** — `pipe_name="task.snapshot"`, `server=None`, no
`serve_loop` spawn (:321-353); legacy mode binds only the legacy
pipe (:326-353). Feature-off + exact `vectoripc` ⇒ enable returns
`Err` before any bind (:305-307). `lib.rs` (unchanged) then starts
the adapter only in VIPC mode (:202-211) with fail-closed rollback.
Bind-site inventory unchanged: exactly two production listener
families, now mutually exclusive per enable. §13 F1 and §13.1's
"stands open" are superseded by this source state (acceptance B4
concurs: "F1 exclusive bind verified in current source").

### 14.3 `AgentAccess.current()` and listener liveness — stale-enabled risks (wave-2 focus)

`current()` (agent_bridge.rs:262-276) now computes a real
`vectoripc_active` flag (new `AgentConnection` field :227, defaulted
false in `as_connection` :560 and overwritten by `current()` :274):
`generation != 0 && is_generation_live(generation) &&
adapter.slot.is_some()` (:265-270, feature-gated; feature-off ⇒
false :271-272). This correctly reports disabled/legacy/revoked
states, but it is **slot presence, not listener liveness**:

- **W2-1 [MEDIUM] `vectoripc_active` can be stale-true.** The
  adapter slot stays `Some` for the session's life once bound
  (cleared only by `stop_vectoripc_adapter` :496-501 or
  stale-replacement in `start_vectoripc_adapter`). Listener-thread
  death paths that leave the slot in place: worker-spawn failure
  `break` (vectoripc_server_adapter.rs:133) and generic accept
  error `break` (:148) — the PeerClosed/Accept transient is now
  recovered narrowly (:137-147, R3 ✓), but spawn/other-IO death is
  still silent (F4/D12 open, §13.2). `AdapterSession.listener`
  (`JoinHandle`, :47) is private with no `is_finished`/health probe,
  and the coordinator health module does not exist yet — so
  `current()` cannot distinguish bound-and-serving from
  bound-then-died. `enabled` (session presence) has the same
  property on the legacy path: `serve_loop` is a detached spawn
  (:350-352) with no handle in `LiveSession`; loop exit on connect
  error or standby-bind failure leaves `enabled=true` with a shown
  pipe/token. Operator-visible state can therefore claim a live
  agent endpoint that accepts nothing. Fix (coordinator health
  lane + integration): expose a lock-free liveness/health snapshot
  (listener thread finished? terminal cause?) consumed by
  `current()`; until then `vectoripc_active` must be read as
  "adapter bound this generation", not "accepting".
- **W2-2 [LOW] Double env read defeats D9's "computed once".**
  Selection is read in `change_with_app` (:303) **and** again in
  `lib.rs:202` before `start_vectoripc_adapter`. In-process env
  mutation between the reads (only possible via unsafe
  `set_var` from app threads) could yield VIPC-mode session with no
  adapter start (enabled=true, `pipe_name="task.snapshot"`,
  `vectoripc_active=false`, nothing listening) — a stale-enabled
  operator state. Compute the enum once at the `lib.rs` call site
  and pass it in, per architecture §12.5 D9.
- **W2-3 [LOW] Enable window state.** Between `change_with_app(true)`
  returning and `start_vectoripc_adapter` storing the slot
  (`lib.rs:193→205`), a concurrent `get_agent_connection` sees
  `enabled=true, vectoripc_active=false, pipe_name="task.snapshot"`.
  On bind failure the rollback (`lib.rs:208`) closes the window
  within the same command. Transient false-negative only; bounded
  by the synchronous bind.
- **W2-4 [MEDIUM, = D10 remainder] Invalid env values still bind
  legacy server-side.** Only exact `"vectoripc"` selects VIPC
  (:304-306); any other non-empty value (`"VECTORIPC"`, `"garbage"`,
  trailing space — all correctly *not* opted-in per test :1320-1325)
  falls through to the legacy bind, while the MCP client refuses
  those modes (`main.rs:211,222-224` ⇒ `NOT_CONFIGURED`). Server
  and client thus disagree on invalid values: legacy listener bound
  and shown to the operator, client correctly refuses. Acceptance
  B4 concurs ("D10 invalid-server-env hardening owed"). Required:
  non-empty invalid selection ⇒ enable returns `Err`, binds neither.
- Lock-order note (no defect found): `current()` takes `state` then
  `adapter` (:263-269). Start holds `adapter` across bind but bind
  probes only the atomic mirror (worker dispatch takes `state`
  without holding `adapter`), and stop takes/drops the slot before
  joining — no lock cycle found; `current()` can however block
  behind a synchronous bind in progress (finite native bind).

### 14.4 Exact tests (inventory this pass; outcomes attributed)

Executed **by this lane this pass** (bounded, read-only):
`Get-FileHash` tripwires (§14.1); `Select-String` inventories of
bind sites, `current()`/`vectoripc_active`, spawn sites, test
attributes; full reads of `agent_bridge.rs:228-377,520-939,1250-1388`,
`vectoripc_server_adapter.rs:100-169`, `agent-mcp/src/main.rs`,
both reseeds, acceptance B4, architecture §12.5.
**Not run by this lane:** cargo builds/tests, fixture suite, CTest,
benches, live Task, browser (heavy/coordinator-lane contention
avoided per wave-2 discipline).

`agent_bridge.rs` test inventory at current lines (21 `#[test]`/
`#[tokio::test]` attributes): activity ring :921, unauthorized
not-recorded :938, UI ack exactness :951, focus identity :968,
rejected-focus terminal :991, pseudo-process :1015, credential
compare :1028, disabled-no-credential :1035, sibling MCP path
:1044, live pipe auth+revoke (tokio) :1083, off-runtime enable
:1117, real MCP sidecar (tokio) :1140, activity session isolation
:1187, credential rotation :1219, seam legacy-parity :1257,
seam stale-generation/revocation :1295, server opt-in predicate
:1317, concurrent adapter starts bind-once (feature) :1330,
adapter start requires live generation (feature) :1353,
pre-emit recheck suppresses navigation :1364.

Attributed peer reruns (not re-executed here): coordinator fixture
**47 PASS / 0 FAIL / 1 ignored** + 20/20 targeted repeats (4 of them
×5) + strict clippy (wave-2 reseed §Fresh evidence); acceptance
eighth-amendment state — agent-mcp feature-on 27/27 + strict clippy
green latest reruns, agent_bridge feature-on **20/20**, adapter 9/9,
canonical CTest **10/10** incl. `vectoripc_transport_faults`
(acceptance.md B4/B5). Verdict unchanged: **NO RELEASE / NOT
CERTIFIED** (B1 ratification, B6 parity, B7 full suites, B8 hosted
UI open; synthetic dispatcher in fixture ≠ production parity).

### 14.5 Concrete next actions (this lane's handoffs)

1. **integration:** W2-4/D10 invalid-env fail-closed (neither bind);
   W2-2 single enum computation passed into session creation;
   consume coordinator health snapshot in `current()` once landed
   (W2-1) — do not edit coordinator-owned adapter/health files from
   this lane.
2. **coordinator:** publish `vectoripc_listener_health.rs` API
   (lock-free snapshot incl. listener-thread finished + terminal
   cause) so `current()` can report real liveness; spawn-failure
   arm (`:133`) remains the unrecovered death path to cover.
3. **acceptance:** re-verify F1-exclusive-bind + W2-1..W2-4
   dispositions in ninth amendment; B6 parity still gates any
   adoption claim. This lane will re-hash and re-run the §14.1
   inventories after integration lands D9/D10 corrections.

### 14.1 Architecture Wave-2 §12.6 received — SDK ratified, D16 health contract, F1 concurred fixed

Architecture §12.6 (lines 688-795; deliverable
`swdlv_d8e8efb3dffe8MoTPZywm81qFj` superseding the earlier §12.6
deliverable) read in full this pass:

- **SDK-backed dependency ratified** (supersedes §6 sys-direct
  pinning; §12.19's "sys-direct amendment deferred" is overtaken):
  server imports the safe SDK (`vectoripc_server_adapter.rs:16-18` —
  verified in §14 source read), Task-local `crates/vectoripc` is a
  verbatim upstream copy whose sole diff is the manifest path to the
  single pinned `../vectoripc-sys` (`links="vectoripc"`); conditions
  survive (one `links` per consumer graph, no second codec, Stage B
  hash/diff vs `daf0d4f` owed at packaging gate, B3). §13.4's
  sys-build evidence is the supporting chain check.
- **F1 verified fixed** (§12.6): exclusive bind inside
  `change_with_app` (`agent_bridge.rs:297-353`), feature-off +
  `vectoripc` fails closed before session creation (:305-307) —
  concurred with §14.2. **D10 still owed** exactly as §14 W2-4:
  other non-empty invalid `TASK_MCP_TRANSPORT` values fall through
  to legacy bind server-side.
- **D16 listener-health contract (coordinator lane):** lock-free
  redacted snapshot, display-only via `AgentConnection`, grants no
  authority, no new op. States `NotStarted/Binding/Listening/
  Stopping/Stopped/FailedTerminal`; typed terminal reasons
  (`OperatorDisabled`, `SupersededGeneration`, `EndpointInUse`,
  `InvalidConfiguration`, `AcceptFatal`, `SpawnFailure`,
  `WorkerLost`, `TransportClosed`); recoverable pre-accept
  PeerClosed stays `Listening` with `recovered_accepts++`.
  **Liveness proof:** lock-free `accept_sequence` incremented every
  accept-loop pass (incl. timeout slices) — bound endpoint with
  frozen sequence is observably dead; at max4 `Listening` asserts
  loop progress, never capacity (saturation = 1 kernel pending,
  §13.2). Finite saturating counters (`accepted_sessions`,
  `recovered_accepts`, `failed_accepts`, `spawn_failures`,
  `admission_refusals`, `protocol_closes`); no payloads/tokens/
  cmdlines; no hot-path allocation beyond snapshot read. This is
  precisely the API §14 W2-1 requires `current()` to consume; the
  health module was absent at §14.1 check time and remains
  coordinator-owned.
- **D17:** isolated opt-in ratified ONLY; release/default NOT
  ratified; NOT CERTIFIED concurred. Fixture 47+1 (synthetic
  dispatcher) attributed coordinator/acceptance, not rerun by
  architecture.
- **Residual vs §12.6 wording:** "selection read once" holds inside
  `change_with_app`, but the enable path still reads the env a
  second time in `lib.rs:202` to decide adapter start — §14 W2-2
  stands as a (low) consistency note against D9's compute-once
  formulation; behavior is correct absent in-process env mutation.

### 14.2 Baseline Wave-2 report received (legacy attach measurement, B6 caveats)

Baseline wave-2 ingestion (shared `baseline/wave2-handoff` +
`baseline/wave2-ingestion`; artifact
`baseline-legacy-results-2026-12-13T22-07-23-315Z.json`) read both
reseeds + architecture §12.5 + acceptance eighth amendment and
drift-checked its own source (`agent_api` hash unchanged —
consistent with §14.1). Points touching this audit:

- **F1 exclusive bind FIXED concurred** in current source
  (`agent_bridge.rs:297-353`) — third independent confirmation
  (acceptance B4, architecture §12.6, baseline) of §14.2's closure.
- **D10 partial, concurred with §14 W2-4:** feature-off + exact
  `vectoripc` fails closed (`:305-307`); invalid non-empty env
  values still fall through to legacy server-side.
- **Fresh legacy measurement (not adoption evidence):** 15/15
  correctness gates PASS; per-request attach p50 med-of-medians
  status 0.193 ms, find25 0.268 ms, find100 0.308 ms, history12
  0.218 ms, inspect 0.138 ms (n=200×2, real Windows pipe, isolated
  child; ser/de factored 0.008–0.067 ms; Node ≠ serde). Byte goldens
  pin 7 cases incl. exact FILETIME string `13350000070000133`
  (>2^53, asserted never a JSON number) and UI shapes (wire-observed
  `UI_UNAVAILABLE` 133 B; pending spec shape from
  `agent_bridge.rs` with requestId normalized). **Not** an
  application p95 and **not** comparable to VectorIPC echo numbers;
  frozen workload spec W1–W10 (baseline.md §9.2) is the B6
  same-Rust-dispatcher parity basis (divergences documented, e.g.
  cursor signature SipHash vs fixture FNV).
- B6 remains open; ≥30% p95 adoption bar unevaluable; NOT
  CERTIFIED. Coordinator 47+1/CTest attributed, not rerun by
  baseline; health/resilience lanes untouched.

### 14.3 D10 implemented in current source — W2-4 closed (supersedes §14/§14.1/§14.2 D10 status)

Baseline correction (its §9.1) and architecture §12.7 agree, and
current source verifies it directly in this lane
(`agent_bridge.rs` now SHA-256[:12] `26BEE79829F3`, changed again
since §14.1's `83502B072DFC`):

- `ServerTransport` enum introduced (:266): `Legacy | VectorIpc |
  Invalid`; `server_transport_selection` (:272-276) maps
  `None | Some("legacy")` ⇒ Legacy, `Some("vectoripc")` ⇒ VectorIpc,
  `Some(_)` ⇒ **Invalid**.
- Enable path fails closed on Invalid **before any bind**:
  feature-off + VectorIpc ⇒ `Err` (:373-375); Invalid ⇒ `Err`
  ("Invalid TASK_MCP_TRANSPORT selection; expected legacy or
  vectoripc", :379-380). Neither listener binds on invalid env —
  D10 server hardening **implemented**, superseding §14 W2-4,
  §14.1's "D10 still owed", and §14.2's "D10 partial".
- Selection predicate now delegates to the enum
  (`server_transport_selection(selection) == VectorIpc`, :506);
  unit coverage at :1395-1399 asserts None/legacy/vectoripc
  mapping and that bad values (`""`, `"VectorIPC"`, `"vectoripc "`,
  `"garbage"` class) are Invalid/fail-closed.
- **Remaining selection debt is only W2-2:** the double env read
  (bridge selection + `lib.rs` call site) vs D9 compute-once —
  unchanged by this correction, non-blocking for isolated
  fixtures per architecture §12.7, required before certification.
  Goldens/measurement (§14.2) unaffected; NO-RELEASE/B6-open stands.

---

## 15. Wave-2 coordinator health spot-check — `current()` now health-driven; one D16 element missing

Spot-check executed this pass (coordinator-owned files read-only;
no edits to `vectoripc_server_adapter.rs`, `health.rs`, fixture, or
integration files). Inputs read: coordinator health contract doc,
both reseeds, architecture §12.6 (D16), acceptance eighth amendment.

### 15.1 The handoff premise is stale — integration already wired `current()`

The brief's premise ("`current()` slot.is_some() still not actual
liveness") was true at §14 (hash `83502B072DFC`) and is **no longer
current source** (`agent_bridge.rs` now `FAFDBDAC168E`, 1467 measured
lines). Verified now:

- `AgentAccess::current()` (agent_bridge.rs:288-304) snapshots
  connection fields under the state lock, **releases it**, then reads
  health — the comment at :289-293 records the lock-order reason
  (bind holds adapter slot while workers may take `state` in
  `dispatch_payload`; health snapshot itself is lock-free). This
  supersedes §14's state→adapter nesting note: no nesting remains.
- `vectoripc_health_status` (:307-338, feature-gated; feature-off
  stub :340-343): generation 0 / not-live / slot-empty /
  held-generation mismatch ⇒ `(false, None, None)`; else one
  `session.health_snapshot()` read mapped to redacted strings —
  phase `"listening"|"stopping"|"stopped"|"failed"` (:322-327),
  reason `"requested_stop"|"generation_revoked"|"accept_failure"|
  "worker_spawn_failure"|"worker_panic"|"listener_panic"` (:328-336,
  `None` ⇒ no reason string) — and
  `vectoripc_active = (phase == Listening)` (:337). Exposed as
  `AgentConnection.vectoripc_active` (:229 field, :300),
  `vectoripc_health`, `vectoripc_terminal_reason` (:301-302): no
  credentials, payloads, or native codes in the operator surface.
  A bound-but-dead slot now reports `active=false` with phase/
  reason — §14 W2-1's stale-true failure mode is closed for
  terminal deaths. Test at :1433 asserts a bound listening adapter
  reports active.
- Adapter terminal publication verified at every former silent
  death path: worker-spawn failure ⇒
  `fail(WorkerSpawnFailure)` then break (vectoripc_server_adapter.rs:184-187);
  worker panic on reap ⇒ `fail(WorkerPanic)` + break acceptor
  (:154-159) and at final join (:218-221); generic accept error ⇒
  `fail(AcceptFailure)` with native status/phase/platform codes
  (:203-212, suppressed only when stop requested); PeerClosed/
  Accept recovered with counter (:191-198); listener panic on join
  in `shutdown` ⇒ `fail(ListenerPanic)` (:101-107); normal exit ⇒
  `stopped(RequestedStop|GenerationRevoked)` (:223-230); `Failed`
  sticky through shutdown (:109-111). Health module
  (`vectoripc_server_adapter/health.rs`, 271 lines): relaxed-atomic
  counters, Release terminal publication after reason/code fields,
  Acquire snapshot reads, invalid phase/raw fail closed to
  `Failed`/`ListenerPanic` (health.rs:22-25,34-45).

### 15.2 Residual: D16's `accept_sequence` progress proof is NOT implemented

Grep this pass: **0 matches** for `accept_sequence` in
`src-tauri/src/**`. Phase defaults to `Listening` at construction
(health.rs:97) and changes only on stop/fail, so `current()`'s
`Listening` proves "not terminally failed", not "accept loop is
progressing". A wedged loop (e.g. stuck outside accept/spawn
terminal paths) would freeze with phase=`Listening` and frozen
counters — indistinguishable from healthy idle from one snapshot,
exactly the D16 "bound ≠ liveness" case the sequence was designed
to close. Terminal-death visibility (the reported C4/N4 failures)
is real; non-terminal wedge visibility is not yet. Coordinator
lane: add the accept-loop sequence increment (per accept pass incl.
timeout slices) or record the limitation explicitly in D16
implementation notes. Also note D16's `EndpointInUse`/
`InvalidConfiguration`/`TransportClosed` reasons have no enum
variants (health.rs:29-37 has 7 variants): pre-bind failures surface
via enable `Err` + rollback instead (lib.rs unchanged
`F94DD6ACC347`), which is consistent — health only covers
post-bind terminal states; `TransportClosed` has no producer.

### 15.3 Unchanged invariants (re-verified this pass)

`monitor.rs` `C0AD4CA46508`, `flight_recorder.rs` `FA39FDF90DE9`,
`agent_api.rs` `3939FD6ECBAD` — identical again: **one sampler,
bounded recorder, no second collector**; health wiring touched no
measurement path, and a dead listener disables only the agent
transport (fail-closed per contract doc §Observability), never the
sampler. Legacy `enabled` remains session-presence
(`as_connection`) with no serve-loop liveness handle — the
legacy-side stale-enabled residual from §14 W2-1 stands unchanged
(legacy loop death still invisible in `current()`).

### 15.4 Evidence and exact commands (this pass)

Executed by this lane (bounded, read-only; timeouts ≥600 s on
swarm calls): full read of the coordinator health contract doc;
`Select-String` inventories for `current()`/`health_snapshot`/
terminal publication/`accept_sequence`; `Get-FileHash` tripwires
(§15.1/§15.3); targeted reads agent_bridge.rs:285-359,
vectoripc_server_adapter.rs:85-244, health.rs:1-95.
**Not run by this lane:** cargo builds/tests, fixture suite, CTest,
live Task, browser. Attributed coordinator evidence: fixture
**57 passed / 0 failed / 1 ignored** (`cargo test --locked
--offline -- --test-threads=1`, isolated target; incl. 3 health
unit + 4 real-pipe health integration tests), strict clippy
`-D warnings` PASS, scoped rustfmt PASS (contract doc
§Verified commands). No full Task production certification claimed;
synthetic dispatcher in fixture remains the parity limit (B6).

### 15.1 Server-adapter concurrence on §15 (independent corroboration)

Server-adapter independently concurred with §15
(`server-adapter/health-spotcheck-ack-v1`): health-driven
`current()` wiring, terminal publication at former silent-death
paths, and the sole D16 residual (`accept_sequence` absent,
`Listening` default-at-construction ⇒ frozen-loop wedge
indistinguishable from idle — their H-A, identical to §15.2).
Carried open items from their review, unchanged here: **H-B**
worker-panic terminal semantics/test, **R1** single-Instant send
budget (coordinator-owned adapter file). Sampler/recorder hash
identity noted by both lanes. No edits by either lane in this
exchange; session `task=null`, no settlement claimed.

### 15.2 Architecture §12.8 — health semantics ratified with D18 deviation

Architecture §12.8 (architecture.md now 927 lines) ratifies the
coordinator listener-health semantics with one deviation, verified
against the same source spot-checked in §15: `Listening` only
post-synchronous-bind; `GenerationRevoked != RequestedStop`;
`Failed` sticky, first-terminal-wins; PeerClosed/Accept recovery
counted and stays `Listening`; worker spawn/panic + fatal accept
publish typed reasons with native codes; redacted counters, no
token/payload, no new op, health grants no auth. **D18 deviation:**
the D16 `accept_sequence` progress proof is **not implemented** —
`Listening` means bound-and-not-known-dead and a frozen-loop wedge
remains indistinguishable from idle (§15.2/H-A concurred thrice);
B4 closure needs the coordinator `accept_sequence` addition **or**
an explicit coordinator+security limitation supersession at
ratification. Architecture independently reran the fixture suite
(isolated target): **57 passed / 0 failed / 1 ignored**,
corroborating the coordinator run; synthetic dispatcher, not live
parity. **D19:** health/F1 closure ≠ B1/release ratification —
isolated opt-in only, NOT CERTIFIED stands. Session `task=null` at
ingestion, no settlement claimed, coordinator files untouched, no
production edits (architecture lane evidence: reads/greps/rerun
attributed as stated).

### 15.3 Final health implementation spot-check (WorkerPool/catch_unwind landed; UI consumption absent)

Re-spot-check against current source (read-only; coordinator and
integration files untouched by this lane). Tripwires moved again:
`agent_bridge.rs` `CBB0D68624A6` (1495 measured lines),
`vectoripc_server_adapter.rs` `313F7C28B5D0` (692 measured),
`vectoripc_server_adapter/health.rs` `974B16AB9595` (271 lines);
`monitor.rs`/`flight_recorder.rs` hashes **identical again**
(`C0AD4CA46508`/`FA39FDF90DE9`) — no duplicate monitor, recorder
untouched, health work added no sampler/credential change.

Verified in source:

- **RAII `WorkerPool`** (vectoripc_server_adapter.rs:163-211):
  owns every `JoinHandle`; `join_all` sets the shared stop atomic
  **before** joining (:197-205); `Drop` calls `join_all` (:207-210),
  so a listener-thread unwind still revokes and joins all workers —
  no detached handles, no native I/O after listener destruction.
  `reap_finished` publishes `WorkerPanic` and breaks the acceptor
  on a panicked worker (:182-196, :222-224).
- **`catch_unwind` around the listener loop** (:82-94): hook panics
  unwind through `WorkerPool` drop first, then publish persistent
  `Failed(ListenerPanic)` (:91-93). `shutdown` joins the listener,
  publishes `ListenerPanic` on join error (:109-119), returns
  `Err(...stopped unexpectedly (reason))` when the snapshot is
  `Failed` (:120-126), else `stopped(RequestedStop)` (:127);
  `Failed` remains sticky. Process-abort/native SEH explicitly not
  caught (contract doc §Verified) — no overclaim.
- **`current()` remains health-driven** (agent_bridge.rs:321,337 —
  unchanged from §15): `vectoripc_active` only when
  `phase == Listening`, with redacted phase/reason strings; tests
  assert listening⇒active (:1433-1435) and stopped⇒inactive +
  health `None` once the slot is taken (:1441-1444). The brief's
  "slot.is_some()" premise remains stale for the VIPC flag.
- **Residuals unchanged:** (a) D16 `accept_sequence` still absent
  (0 grep matches this pass) — `Listening` = bound-and-not-known-
  dead, frozen-loop wedge indistinguishable from idle (D18, §15.2);
  (b) **frontend does not consume the new fields yet** — grep of
  `task/src/**/*.{ts,tsx}` for `vectoripcActive|vectoripcHealth|
  vectoripcTerminalReason`: **0 matches**. Backend state is correct
  and redacted, but the operator UI cannot show listener death
  today; if the panel renders legacy `enabled`/pipe/token only, a
  `Failed` listener still presents as an enabled session in the UI
  layer even though `current()` reports `vectoripc_active=false`.
  Integration-owned UI wiring is the remaining stale-UI risk;
  legacy `enabled` remains session-presence with no serve-loop
  liveness handle (§15.3 legacy residual stands).

Evidence: coordinator-attributed fixture **59 passed / 0 failed /
1 ignored** + strict clippy PASS + src-tauri
`cargo check --locked --offline --features vectoripc` **EXIT 0**
(one pre-existing unrelated `TaskManagerBridge` dead_code warning)
— contract doc §Verified commands, **not rerun by this lane**;
this pass ran reads/greps/hashes only. No Task operator-state
wiring beyond backend fields, no live parity, no release claim.

### 15.4 Architecture §12.9 — WorkerPool ratified, D18 deviation stands

Architecture §12.9 (architecture.md now 993 lines) ratifies the
final health implementation, independently corroborating §15.3:
WorkerPool RAII force-stop-before-join-all + `Drop` joins
(vectoripc_server_adapter.rs:197-211), `catch_unwind` → sticky
`Failed(ListenerPanic)` (:88-93), WorkerPanic reap paths, shutdown
`Err` on `Failed` (:109-126) — join-before-destroy conforms to H6,
no detached workers. Architecture independently reran the isolated
fixture: **59 passed / 0 failed / 1 ignored** including both new
panic tests, corroborating the coordinator within synthetic-
dispatcher limits; clippy + src-tauri check attributed to
coordinator, not rerun by architecture. **D18 stands:**
`accept_sequence` still absent (grep 0) — `Listening` =
bound-and-not-known-dead, wedge ≠ idle indistinguishable; B4
closure needs the sequence addition **or** explicit
coordinator+security limitation supersession at ratification.
Busy bound conditional on synchronous dispatch within the
single-Instant operation budget. SDK ratification (§12.6) stands
(architecture rerun compiled Task-local crates/vectoripc+sys, one
`links` chain). **D19:** health landing ≠ B1/release ratification;
isolated opt-in only, NOT CERTIFIED stands. Frontend health
consumption absent per §15.3 remains integration/UI wiring
(backend `current()` correct/redacted). No production edits by
architecture; coordinator files untouched; `task=null` at
ingestion, not settlement.

### 15.5 sys-build Wave-2 ingestion evidence (vendor re-hash, B3 input)

sys-build Wave-2 ingestion confirmed with executed evidence
(session `task=null`, no settlement claimed; shared
`sys-build/wave2-evidence`, packaging handoff sent direct): read
both reseeds in full, architecture §§6/12.6–12.9, acceptance eighth/
ninth amendments (B1–B8), security-review, STYLE_GUIDE,
`vector-ipc/AGENTS.md`, current source. Executed results:
vendored-source re-hash **7/7 vs manifest + tag + HEAD `daf0d4f`
PASS**; no SYSTEM ACE in the sys surface (TokenUser SID only), no
sibling path deps; direct MSVC `/W4 /WX /sdl` compile of vendored
C **PASS** (lib 37,604 B); clean-target offline test **6/6**, fmt 0,
clippy 0, release 0 (1 lib); exactly one `links=vectoripc` chain in
both consumers, feature-off excludes sys. No sys-owned defects,
no edits. This closes the re-hash half of the B3 Stage B gate
identified in §13.4/§14.1 (remaining: packaged-diff/diff-verification
at the packaging gate per acceptance #23 — sampled sources
hash-identical, full diff unverified). NOT CERTIFIED concurred;
fixture synthetic-dispatcher limits stand; coordinator
health/resilience lanes untouched.

---

## 16. D18 accept-sequence reaudit — implementation verified; `current()` still phase-only (2026-12-13)

Spot-check executed against current source (coordinator-owned
files read-only; this lane edited only this document). The
contract doc's latest D18 section (lines 47-49) was read in full
alongside `health.rs` and the adapter loop. **§15.2/§15.4's
"accept_sequence absent" is superseded:**

- **Increment site verified:** `health.acceptor_pass()` is the
  first instruction of every live accept-loop pass
  (vectoripc_server_adapter.rs:221-224, comment :222-223) —
  including accept-timeout passes (`Err(is_timeout)` loops back,
  :257) and full-capacity passes (capacity branch :229-235 calls
  `capacity_saturated()` then sleeps 20 ms and `continue`s into
  the next `acceptor_pass`). Saturating `try_update` increment,
  never wraps (health.rs:192-201); unit saturation test at
  health.rs:295-305 (MAX−1 → MAX).
- **`capacity_saturated_polls`** counts capacity-loop passes only
  — explicitly *not* distinct refused peers (health.rs:202-208;
  adapter comment :230-231; contract :17). No fabricated
  `admission_refusals` field exists; §12.16's counter name is not
  implemented under that name — correctly not conflated.
- **Snapshot shape:** `ListenerHealthSnapshot.accept_sequence`
  (health.rs:66) loaded Relaxed (:135); doc-comment at :64-65
  states the two-sample comparison contract ("a single Listening
  phase does not prove progress"). Counters remain individually
  sampled, not linearizable (contract :23) — sequence comparison
  must use two snapshots of the same generation/session.
- **Nuance — no consumer compares samples yet:**
  `AgentConnection` carries `vectoripc_active` / `vectoripc_health`
  / `vectoripc_terminal_reason` (agent_bridge.rs:224-235) but
  **no `accept_sequence` field**, and `current()` still derives
  `vectoripc_active` from phase alone (`snap.phase ==
  Listening`, :337 in §15.3 numbering). Therefore
  `vectoripc_active=true` **while frozen-but-not-terminal remains
  possible** in exactly one window: listener wedged inside
  `workers.join_all()` at loop exit (adapter :291) before the
  phase is republished (:292+) — sequence frozen at its last pass,
  phase still `Listening`. A loop wedged *inside* `server.accept`
  cannot persist >250 ms (ACCEPT_POLL timeout), and dispatch
  wedging affects workers, not the acceptor pass counter. No
  production watchdog samples sequence over time (contract :49
  concurs: implementation complete, watchdog not deployed).
  Integration decision owed: either expose sequence (or a derived
  `progressing` bool from two samples) in `AgentConnection`, or
  record the D18 limitation supersession at ratification
  (architecture §12.8's alternative path). Until then, operator
  state must not be read as wedge-proof.
- **Enable-response truthfulness improved meanwhile:** `lib.rs:211-215`
  re-reads `state.current()` after adapter start, closing most of
  §14 W2-3's window for the immediate enable response (concurrent
  `get_agent_connection` during bind still sees the transient).
- Sampler/recorder: hashes unchanged in §15.3 pass and no health
  change touches measurement paths — single collector stands.

Evidence: coordinator-attributed fixture **62 passed / 0 failed /
1 ignored** (incl. idle-progress, saturated-progress,
shutdown-freeze, and saturation unit tests), 15/15 D18 repeats,
strict clippy PASS, src-tauri feature check EXIT 0 — contract doc
§Verified/§D18, **not rerun by this lane** (reads/greps/hashes
only). B4/B6/B8 gates remain open; D18 implementation completion
is pending architecture/acceptance sign-off, not release
certification.

### 16.1 Server-adapter concurrence on §16 (join-window statement sharpened)

Server-adapter independently concurred with §16
(`server-adapter/d18-join-window-ack-v1`): per-pass saturating
`acceptor_pass` incl. timeouts/capacity, snapshot field, and
`capacity_saturated_polls` correctly not admission refusals all
match their verification. Their sharper statement of the
consumption gap, adopted here: in the join window the loop has
**already exited the acceptor**, workers are draining, and phase
still reads `Listening` until `stopped()` republishes — only the
(frozen) `accept_sequence` distinguishes it, and `current()`
exposes no sequence/sampler yet. Integration requirement stands:
expose sequence + progress-derived active, or record the D18
limitation supersession at ratification. Their remaining items
(R1 single-Instant send budget, D12 consumption, admission) stay
in_progress on their lane; no edits or settlement claimed by
either lane in this exchange.

---

## 17. Wave 3 post-landing + Wave 4 re-audit — CAS terminal publication, two-sample `current()`, configured/listening/progressing/connected (2026-12-13)

Executed this pass (coordinator/integration files read-only; this
lane edited only this document). Read: Wave 3 + Wave 4 reseeds,
coordinator terminal-linearization doc, architecture §§12.8-12.10
state, acceptance eighth-amendment B4 text, current source below.
Tripwires moved again: `agent_bridge.rs` `5C4553536EAF`,
`lib.rs` `41D8E5426AF3`, `vectoripc_server_adapter.rs`
`83D002C7E368`, `health.rs` `18506884707F`;
`monitor.rs`/`flight_recorder.rs` hashes changed
(`C7838A7867DA`/`FCAC53C3FB9D` — integration re-export gating fix
per Wave-4 reseed; thread inventory below re-verified, not assumed).

### 17.1 Terminal-state publication race — FIXED via CAS claim (verified)

Old load-check-relaxed-write-Release-store race (terminal
reason/code tearing, normal stop overwriting concurrent failure)
is gone in current `health.rs`:

- `claim_terminal()` (:192-210): CAS-weak loop from
  `Listening|Stopping` → `PUBLISHING_TERMINAL` (5) with
  AcqRel/Acquire; exactly one publisher wins. Only the winner
  writes reason/status/phase/platform (Relaxed) then stores the
  final phase with **Release** — `stopped()` (:212-219),
  `fail()` (:221-237).
- `begin_stop()` (:178-187) CASes only `Listening→Stopping`
  (AcqRel); it cannot overwrite the reservation or a final state.
- `snapshot()` (:131-176) loads phase **Acquire first** (:136);
  non-terminal snapshots mask reason/codes to `None`/0
  (:142-161); during reservation `from_raw(5)` maps to `Stopping`
  (health.rs:30, comment :11-13) with terminal fields masked —
  never a torn triplet, never fabricated `Listening`. Final
  snapshots are coherent and immutable. Counters unchanged,
  individually sampled (not linearizable across fields, :4-7).
- Tests (coordinator-attributed, contract doc :17-19): simultaneous
  failures cannot tear triplets (180 barriers), racing
  stop/failure/stop-request publishes one terminal outcome (180),
  concurrent stops keep first reason (120), intermediate snapshot
  never partial; initial regressions 18/18 repeats; fixture
  66/0/1 at landing, 62/0/1 pre-CAS rerun (§16), 70-71/0/1 after
  H6 lane (Wave-4). **Not rerun by this lane.**

### 17.2 `current()` true-state ladder: configured → listening → progressing → connected

`AgentAccess::current()` (agent_bridge.rs:301-326) now separates
four states the operator previously conflated:

1. **Configured** (`enabled`): a `LiveSession` exists
   (`as_connection`, :310). Still session-presence only.
2. **Listening** (`vectoripc_health`): held adapter's snapshot
   phase string (:370-375); generation-scoped — gen 0 / not-live /
   slot-empty / held≠generation ⇒ `(false, None, None, 0)`
   (:357-368), so revocation (disable stores `live_generation=0`)
   immediately de-reports health.
3. **Progressing** (`vectoripc_active`): `listening &&
   accept_progress(...)` (:318-321). Two-sample proof: sequence
   must strictly advance across samples **>250 ms** apart
   (accept-poll cadence); first sample only seeds (:313-316).
   Generation-scoped slot with rebase-only-on-progress-or-
   generation-change (:337-351) — fast polling cannot perpetually
   reset the window (test `:1583-1604`: advancing-under-100 ms
   polling eventually proves progress; frozen sequence never
   proves at any cadence; single snapshot never active, test
   `:1467`, advancing pair active `:1474-1478`).
4. **Connected**: *not exposed* — `channels_active` exists in the
   health snapshot but `AgentConnection` carries only
   `vectoripc_accept_sequence` (:239, :324). A progressing but
   clientless listener and a serving one are indistinguishable in
   operator state; that is honest (progress ≠ traffic) but the UI
   badge must not imply connectedness.

`vectoripc_active=true` while frozen-but-not-terminal is now
**closed for the acceptor loop itself**: a wedged loop stops
advancing `accept_sequence`, so after the >250 ms window the next
`current()` reports `active=false` with phase still `listening`.
Residual window: during `join_all()` drain after loop exit
(§16.1) the anchor still shows the last progress until the
window expires — bounded by the 250 ms proof window plus caller
poll cadence, and UI-visible via the exposed sequence value.

Post-bind truthfulness: `lib.rs` computes transport **once**
(`server_transport_from_env()`, lib.rs:204) and passes the enum
into `change_with_app_mode` (:205; W2-2 compute-once landed —
bridge wrapper at agent_bridge.rs:397-400 remains for tests/other
callers), then **re-reads `state.current()`** after adapter start
(lib.rs:223-226) so the immediate enable response reports
post-bind health instead of the pre-bind snapshot. Rollback on
start failure retained (§14 F6 order unchanged).

### 17.3 Frontend consumption landed; stale acceptance heading identified

- **Frontend now consumes health** (supersedes §15.3's absent
  finding): `agent-access-panel.tsx` declares
  `vectoripcActive/vectoripcHealth/vectoripcTerminalReason/
  vectoripcAcceptSequence` (:18-21, defaults :27-28), re-polls on
  health change (:73,81), derives mode (:116), badges
  `"VectorIPC listening"` only when `vectoripcActive`, else
  `"VectorIPC starting"` (:148) — truthful for the seed window —
  and renders a failed alert with the redacted reason + "agent
  session stays enabled… native sampler is unaffected"
  (:164-165). JS-number `acceptSequence` precision loss above
  2^53 is cosmetic (progress proof is computed server-side in u64).
- **Stale heading (acceptance §0.1, line 38):** *"No integrated
  VectorIPC path is live in the Task tree (re-verified)"* — its own
  body (lines 39-44) already contradicts the absolute wording
  (feature wiring landed; legacy sole **default**), and current
  source goes further: an integrated path **is** live behind
  default-OFF feature + exact env opt-in, exclusive-bind verified
  (§14.2), health-progress wired (§17.2), running-Task mode still
  uncertified. Accurate heading: *"No default-on or
  running-Task-certified VectorIPC path"*. Acceptance §3 inventory
  (architecture 465 lines) is likewise stale vs 993+ lines.
  Reported here only — acceptance.md is not this lane's file.
- **Feature defaults re-verified:** `src-tauri/Cargo.toml`
  `vectoripc` optional, no default inclusion (:68-70 in §14
  numbering); the real-Monitor fixture bin
  `task-vectoripc-fixture` carries
  `required-features = ["vectoripc"]` (:72-74), excluded from
  default/shipping builds. Legacy remains default.

### 17.4 Single collector + generation revocation (re-verified)

Thread inventory this pass: monitor.rs one
`task-process-sampler` (:642-643) fed by `sync_channel(1)` to one
`task-optional-history` (:603-605); flight_recorder.rs one
`task-pcodec-recorder` thread (:269-270) on bounded ingress
`sync_channel(INGRESS_DEPTH)` (:253) with counted `try_send` drops
(:393). No second sampler/recorder in adapter, health, or fixture
paths (adapter threads are listener + ≤4 channel workers only).
Generation revocation: disable stores `live_generation=0` before
dropping the session (§14 F6, unchanged); `current()` health and
progress slots are generation-scoped and de-report immediately
(:309-311, :357-368, :347 rebase-on-generation-change);
`dispatch_payload` generation filter and pre-emit rechecks stand
(§13/§14). Hash drift in monitor/flight files is the integration
re-export gating fix (Wave-4 reseed), not a collector change —
thread inventory, not hashes, is the evidence.

### 17.5 Evidence and gates (exact)

Executed by this lane (bounded, timeout ≥600 s on swarm calls;
reads/greps/`Get-FileHash` only): Wave-3 + Wave-4 reseeds,
terminal-linearization doc, health.rs:1-55,125-249,
agent_bridge.rs:218-399 + test greps, lib.rs:190-234, adapter
loop :213-292, panel greps, Cargo feature greps. **Not run:**
cargo builds/tests, fixture suite, CTest, live Task, browser.
Attributed: fixture 62/0/1 pre-H6 and 70-71/0/1 post-H6
(coordinator/architecture reruns), H6 budgets (revoked ≤300 ms,
idle ≤600 ms, busy ≤3500 ms — synthetic dispatcher, architecture
§12.13 classification), src-tauri on/off checks EXIT 0, pnpm
1038–1041 tests + build (coordinator, Wave-4 reseed). **Open:**
B1 scoped ratification, B4 residuals (D18 consumption is landed;
watchdog/UI beyond badge semantics, resp-oversize telemetry),
B6 parity, B7 longer stress, B8 hosted UI. NOT CERTIFIED stands;
no default promotion, no speedup claim.

---

## 18. Baseline Wave 4+5 report received — erratum + readiness layering (B6 still open)

Baseline (`baseline/wave45-handoff`; baseline.md §11) read the
Wave-4 reseed, Wave-5 event-readiness doc, and POC notebook in
full; worktrees verified read-only (`vector-ipc-readiness-baseline`
CLEAN and `vector-ipc-readiness-poc` both at HEAD `daf0d4f…`; POC
modifies only `readiness_idle_bench.c`/`vipc_win_pipe.c`
(+135/−14)/`readiness_stress.c`; canonical + Task vendor untouched).

- **Erratum affecting §14.2 of this audit:** the §9.2 example ticks
  string `13350000070000133` cited there is **wrong prose**; the
  correct 18-digit FILETIME is `133500000070000133`
  (BigInt-asserted; first run failed honestly and its failure JSON
  was kept, corrected run supersedes). §14.2's other golden/
  measurement claims are unaffected.
- **Frozen dataset now fingerprinted:** legacy harness records a
  `frozenDataset` SHA-256 (`2764c488…ae75`, 38,946 canonical bytes,
  rows 120/frames 40) + per-case request-template hashes (token
  normalized) with a round-trip stability gate. Fresh run
  (2026-12-14T00-01-44-743Z): **18/18 gates, goldens 7/7 match**,
  attach p50 med-of-medians status 0.216 / find25 0.247 / find100
  0.325 / history 0.233 / inspect 0.178 ms (n=200×2, live samples
  are measurements, not frozen bytes; ser/de factored previously
  0.008–0.067 ms, Node ≠ serde).
- **Readiness layers kept distinct (no speedup claim):** same-HEAD
  baseline wake p50 7.992/p95 14.616 ms (121/121) vs POC
  event-prefetch p50 0.023/p95 0.032 ms (coordinator-attributed,
  not rerun by baseline) = **native wake primitive only**; the
  ~347× wake ratio is **not** a Task request ratio (adapter 250 ms
  slices dwarf the 2 ms tick today, cf. architecture §12.16). Three
  layers remain separate: (1) native wake, (2) client oneshot smoke
  30.45→15.09 ms attributed, (3) B6 W1–W10 same-Rust-dispatcher
  parity **still open**. POC adoption still needs new canonical
  commit + version bump + re-pin (architecture §12.16); Task vendor
  pin untouched.
- H6 coordinator numbers attributed synthetic-dispatcher (§17.5);
  ≥30% p95 unevaluable; **NOT CERTIFIED**, default OFF/legacy
  unchanged. Coordinator 62→71 fixture evidence attributed, not
  rerun by baseline or this lane.

### 18.1 Server-adapter concurrence on §17 (independent spot-verification)

Server-adapter concurred with §17 after its own spot-verification
this turn (`server-adapter/task-audit-s17-ack-v1`; read `lib.rs` +
panel grep independently): CAS terminal publication fixed
(matches their terminal-CAS review); `current()` ladder
configured→listening→progressing concurred; **W2-2 compute-once
verified landed** — transport enum computed once at `lib.rs:204`,
passed into `change_with_app_mode` (:205), adapter gate reuses the
same enum (:214), no second env read at the call site — closing
§17.2's residual phrasing; post-bind `current()` re-read
(:222-226) truthful. Frontend consumption verified landed (panel
fields :18-28, mode :116, badge :148, failed alert :164-165),
superseding §15.3. Single-collector hash identity noted.
Remaining on their lane: empty-idle test t0 sync (coordinator
test-only), counter-taxonomy erratum (low), ratification/parity/
admission gates; todo item 5 in_progress, no settlement claimed,
no edits by either lane in this exchange.

### 18.2 Architecture §12.17 — Wave-2 consumption closures (W2-1/W2-2/frontend) landed

Architecture §12.17 (architecture.md now 1500 lines) publishes the
Wave-2 consumption closures, verified by reads/greps this session
(no reruns, no production edits, `task=null` not settlement):

- **W2-2 compute-once LANDED:** `lib.rs:204-205` single enum read
  passed into session creation; post-bind `current()` re-read
  (`:222-226` in §17 numbering). Matches §17/§18.1 verification.
- **W2-1 progress-derived active LANDED:** `current()` releases
  the state lock before the health read; `vectoripc_active` =
  `Listening` **AND** generation-scoped two-sample
  `accept_sequence` strictly increasing over >250 ms
  (agent_bridge.rs:301-351 in §17 numbering); redacted
  phase/reason + sequence exposed. This closes §16/§16.1's
  join-window consumption gap at the operator-state layer
  (frozen sequence ⇒ not active after the window).
- **Frontend consumption LANDED:** panel fields/refresh/badge/
  failed-alert (agent-access-panel.tsx:18-28,70-81,148,164-165),
  superseding §15.3's absent finding (already recorded §17.3).
- F1/D10 verified-fixed status stands (§14.2/§14.3).
- **Remaining gates:** B1 scoped ratification; security v3 delta
  concurrence; coordinator R1 send-leg remaining-budget fix;
  B3 packaging verify; B4 measured production parity; B6 adoption
  perf; B7 suites; B8 hosted UI. Isolated opt-in only,
  **NOT CERTIFIED** — no default promotion.

### 18.3 Webview Wave-4 execution received (panel truthfulness; B8 gap)

Webview lane executed (doc `webview.md` + boundary test suite;
deliverable `swdlv_d8e220e9affeNmY1qwx7BryR7M`; shared
`webview/phase2-wave4-handoff`): `node --test` new suite **10/10
EXIT=0**, combined with tauri-dev-csp + windows-mcp-release
**19/19 EXIT=0**. Panel truthfulness verified against current
source (`agent_bridge.rs:301-391` in their numbering): failed +
redacted reason / listening+active = two-sample >250 ms progress
proven Rust-side / starting / legacy states rendered without
connected overclaim; stopping/stopped fallthrough flagged to the
integration UI owner. Preview remains credential-free and
synthetic-labeled; the endpoint literal appears only in the
`agent-mcp-config.ts` builder; renderer uses Tauri `invoke` only
(no Channel/opener/endpoint). **B8 UNVERIFIED with specifics:**
`.github/workflows/ui.yml` exists (windows-latest) but this
checkout has no git remote to run it, and the dedicated
`ui-html-port-actions` test is not a workflow step (`test:ui`
covers the core badge path) — recommendation recorded to add a
`test:html-ports` step. No local browser run, no UI/production
edits by that lane. Settlement was attempted once and refused
(`task=null`, no active running task) and reported per contract
without retry — correctly not claimed as execution. This closes
§15.3's frontend-consumption gap at the panel layer; B8 hosted
adjudication remains open.

### 18.4 Security-review Wave-4 delta received (POC wait-path valid; fixture hygiene F1–F3)

Security-review Wave-4 delta (`security-review-wave4.md`; shared
`security-review/wave4-delta-v1`; `task=null`, no settlement
claimed): reads/hashes/searches this lane, test counts attributed
to coordinator/acceptance not rerun, no production edits, no live
credentials.

- **POC BF5E7D79 wait-path cancel fix VALID:** unexpected
  `CancelIoEx` saved, settle-first (25 ms), then
  IO/PHASE_CANCEL + outer poison; no TIMEOUT masquerade on a
  poisoned channel; no UAF (channel-owned prefetch slot,
  `read_busy` serialization, `read_pending` quarantine). Residual
  canonical `finish_pending_io` TIMEOUT-after-poison classification
  is lossy but safe in Task wrappers (never reuse). Pinned vendor
  `D387773A` unchanged verified — correct to leave BF5 unpinned
  (§18 readiness POC remains experiment-only until canonical
  commit/version/re-pin).
- **Adapter/health/link verified:** single auth authority via
  generation-filtered `dispatch_payload` (token never leaves
  `AgentAccess`); no deadlock (atomic `generation_live`, brief
  state snapshot, joins outside locks incl. `lib.rs` disable
  order); generation recheck pre-dispatch + pre-emit (microsecond
  send TOCTOU accepted residual); R1 single deadline; dual auth
  counters exact. Health CAS winner-only Release/Acquire coherent,
  intermediate masked `Stopping`; `AgentConnection` exposes only
  phase/reason/sequence strings (native codes stay internal); no
  token/PID/payload anywhere. Client v3 conforms (poison-on-any-
  parse, atomic abandon, BufferTooSmall destroy); integrator must
  pin 6000 ms at wiring.
- **Fixture findings (harness hygiene, not production):** F1
  MEDIUM — token file inherits harness-dir ACL with `create_new`
  but no fixture DACL and no post-arm deletion in the parity
  harness (pre-arm delete only, ps1:532; `Stop-FixtureServer` kills
  pid only) — add finally-deletion + owner-only ACL before
  shared/CI use; F2 LOW — ready-file legacy `pipeName` embeds
  `token[..16]`; F3 LOW — predictable recorder temp dir, no
  cleanup.
- **Verdict:** isolated opt-in security gate **PASS** with
  F1–F3 fixture hygiene owed; **NO RELEASE** (B1/B3/B4/B6/B8
  open). Consistent with §17–§18.3; no §17 finding superseded.

### 18.5 Security-review Wave-6 A47 delta received (research-only PASS)

Security-review Wave-6 A47 delta (`security-review-wave6.md`;
shared `security-review/wave6-a47-delta`; `task=null`, admission ≠
execution, no settlement claimed; source/test reads + hash/diff
verification this lane, CTest/bench counts attributed to the
coordinator not rerun, no coordinator/vendor files edited):

- **Hash-verified:** POC `A47B7BF1…C13F` exact; pinned Task vendor
  `D387773A…DEF1EE` unchanged; POC production diff confined to
  `vipc_win_pipe.c` (+142/−14 vs pinned), headers/core untouched.
- **Classification verdict CORRECT:** unexpected `CancelIoEx` saved
  (non-NOT_FOUND), settle-first 25 ms, then IO/PHASE_CANCEL wins;
  settled BROKEN_PIPE/NO_DATA ⇒ PEER_CLOSED, ACCESS_DENIED ⇒
  ACCESS_DENIED, other ⇒ IO — all PHASE_WAIT_READABLE with native
  code preserved; only genuine OPERATION_ABORTED or race-won cached
  byte yields reusable TIMEOUT; completed-zero ⇒ BROKEN_PIPE
  terminal; unsettled ⇒ CANCEL_STUCK poison + `read_pending`
  quarantine, no UAF (channel-owned prefetch slot, `read_busy`
  serialization). This supersedes §18.4's BF5E7D79 classification
  for the POC line (BF5 remains the earlier valid-but-lossy step).
- **Fault-injection design sound:** TU-local shims only (no
  production hooks), real kernel settle in modes 1/2/4/5,
  withheld-cancel mode 3, exactly-one-interception + is_open/
  next-call + exact-frame assertions non-vacuous; accepted
  limitation — API lies cannot prove genuine kernel cancel-failure
  triggers.
- **Residual:** canonical `finish_pending_io` still
  TIMEOUT-after-poison on unexpected cancel (safe under
  never-reuse wrappers, classification-lossy) — apply A47 treatment
  if prefetch ever promotes to vendor.
- **Perf reporting honest:** cycles not time; +11.5 ms slice
  overshoot disclosed; pre-A47 300 s data labeled as such.
- **Verdict: A47 PASS as RESEARCH ONLY; NO VENDOR ADOPTION/
  RELEASE, NOT CERTIFIED** (B1/B3/B4/B6/B8 open). Consistent with
  §18 (readiness POC experiment-only, pin untouched) and §15.5
  (vendor re-hash): POC promotion still requires canonical
  commit + version bump + re-pin + acceptance gates.

### 18.6 Webview assigned-task execution (renamed suite; settlement refused correctly)

Webview lane completed its assigned execution in owned paths
(`webview.md` + `tests/vectoripc-webview-boundary.test.mjs`,
renamed to the assigned `vectoripc-webview*` pattern; old name
removed): renamed suite **10/10 EXIT=0** rerun on current source
this turn, prior combined subset 19/19 EXIT=0, acceptance
independently reran 10/10 and confirmed the B8 blockers (§18.3:
no git remote for hosted `ui.yml`, dedicated html-ports test not a
workflow step). Settlement attempted once after publish
(deliverable `swdlv_d8e092f56ffeLKWJO0i2dK3uzr`; shared
`webview/assignment-handoff`) and **refused** — session holds no
active running task despite assignment delivery — reported per
contract and not retried; coordinator asked to attach/rebind the
lease or settle on the evidence pointers. No local browser, no
UI/production edits by that lane; B8 remains UNVERIFIED. This
supersedes §18.3's filename only; substance unchanged.

### 18.7 Architecture §12.19 Wave-7 reconciliation received (cadence/terminal matrix; version gate)

Architecture §12.19 (architecture.md now 1835 lines; reads/greps
and attributed coordinator/security/vipc-audit execution counts,
not rerun by architecture; no coordinator files edited;
`task=null` not settlement):

- **Cadence evidence classified:** 960/960 timeouts with exact
  frames on both variants; cycles-not-time ABBA retained; variant
  mean slice 261.697 ms vs 250.226 ms **assessed within H6** via
  elapsed-based deadlines + single-Instant consumption — no
  breach. (Consistent with §18's readiness layering: native wake
  primitive only, not a Task request ratio.)
- **Typed terminal matrix ratified as draft** across readiness/
  framed/accept using existing ABI statuses only: reusable TIMEOUT
  only for genuine OPERATION_ABORTED or race-won byte; framed
  errors always poison; accept reset-failure precedence. Matches
  the A47 classification recorded in §18.5.
- **Version/tag gate explicit:** promotion requires upstream
  canonical commit + PROTOCOL/header revision + version decision
  (architecture assigns **no** version) → Stage B re-pin/re-hash/
  one-`links` → Task reruns + B6 parity; no silent re-pin.
  POC `0ED3FB02` re-verified by architecture; Task vendor
  `D387773A` unchanged.
- Isolated experiment only; default OFF/legacy; **NOT CERTIFIED**;
  no vendor/default/release change. B1/B3/B4/B6/B7/B8 gates from
  §17.5 unchanged.

### 18.8 Architecture §12.20 Wave-8 candidate review received (0.1.4 POC, review-only)

Architecture §12.20 (architecture.md now 1905 lines) reviewed the
detached 0.1.4 POC candidate against frozen source (HEAD
`daf0d4f` + uncommitted diff; POC SHA `0ED3FB02` re-verified;
Task vendor `D387773A` unchanged):

- **Header diff is doc-only / ABI-stable:** version macros +
  wait/accept/destroy comments; no symbol/enum/layout/wire/DACL
  change. D24/CHANGELOG/package versions coherent candidate-only
  (ABI 1 / VIPC 1.0 / SameMinor compatibility unchanged;
  reachability expansion documented; architecture assigns no
  version). CMake beyond version = test/bench targets only.
- **Deadline wording:** settle+scheduling language endorsed over
  any numeric cap — observed worst slice 306.457 ms on a 250 ms
  nominal (exceeds the 250+25+tick model by ~16 ms scheduling
  variance): no H6 breach via elapsed/single-Instant accounting,
  but **no hard 275 ms bound may be quoted**.
- **Disposition:** approved to upstream canonical promotion
  **review only**; no Task re-pin, default, or release authorized;
  **NOT CERTIFIED**. Evidence: git diffs/hashes/reads this session
  by architecture; no POC builds rerun by architecture.

### 18.9 Webview Wave-8 workflow patch proposal received (B8 input, not applied)

Webview Wave-8 (deliverable `swdlv_d8dd9eb87ffe2obYnCxdBRFgzA`;
shared `webview/wave8-handoff`) published a proposal-only patch
`webview-wave8-workflow.patch` (SHA-256 `67FFB732…F6` vs `ui.yml`
`A6B30675…E2`): +2 lines after `test:ui` adding the dedicated
html-ports step recommended in §18.3/§18.6. Verified by that lane:
`git apply --check`/apply EXIT=0 on a pristine copy, YAML parses
OK, prerequisites none new (frozen install, Chrome/Edge parity,
script-owned vite:1467, no `TASK_PREVIEW_URL`, fixture markers
assert on drift). Boundary suite rerun **10/10 EXIT=0**. Blocker
unchanged: `git remote -v` is empty in this checkout, so B8 stays
**UNVERIFIED** — no hosted pass claimed; `ui.yml` itself was not
edited by webview (integration/CI applies post-publish). §18.8's
candidate review is native-POC-only, no webview impact. Settlement
via `swarm_member done` succeeded on their assigned task this
time (contrast §18.6's refused attempt).

### 18.10 Webview Wave-10 settled — html-ports line-47 root cause; workflow step landed

Webview Wave-10 (settled completed, deliverable
`swdlv_d8e23d308ffeXzgJ9W5uKJ4cOf` successor
`swdlv_d8a3d9919ffeTeIgoiYFTJVh9u`; shared
`webview/wave10-handoff`):

- **Root cause `ui-html-port-actions` line 47:** `PaneHeader`
  renders title+count in one `h2` (workbench.tsx:23-25,
  app.tsx:1501) ⇒ accessible name is `'Processes <n>'`, so the
  exact-name assertion counts 0. Badge behavior itself is correct
  (no navigate/`setView` in the `openLocalPort` path) — test
  assertion defect, not product behavior. Same stale pattern at
  `ui-smoke.mjs:63,108,566,957` (predicted hosted `test:ui`
  failure, labelled as prediction). Fix proposal
  (count-tolerant heading match) sent to the integration script
  owner (webview.md §8 + shared handoff).
- **`ui.yml` now 54 lines** (`E52B3B87…`) **with the
  `test:html-ports` step** — the §18.9 Wave-8 proposal patch is
  superseded (apply-check EXIT=1 because already applied).
  `git remote` still empty ⇒ **B8 UNVERIFIED**, no hosted pass
  claimed.
- Feature-OFF verified in both Cargo manifests by that lane;
  boundary suite rerun **12/12 EXIT=0** (grew from §18.9's 10/10).
  No browser run, no live edits by webview.

### 18.11 Architecture §12.23 B1 promotion criteria received (SRWLOCK lease; G1–G8 gate)

Architecture §12.23 (architecture.md now 2145 lines; reads/greps
this session, no reruns, no coordinator edits, task running for
that review only):

- **SRWLOCK lease protocol source-verified in the handle-safe
  worktree state only:** shared-per-syscall guarded wrappers,
  exclusive close/abort, expected-handle + poison revalidation,
  Peek guarded, never held across waits — satisfying §12.22 W11-1
  **in that uncommitted `05007D5B` state only**. The committed
  candidate (`ed040a3`/`0ED3FB02`) still lacks SRWLOCK; no
  promotion credit transfers from the worktree state.
- **Promotion gate matrix G1–G8 defined:** canonical commit →
  version/tag (architecture assigns none) → ABI freeze on tagged
  SHA → PROTOCOL/header terminal contract → native evidence on
  exact SHA → SRW + W12-1 disposition in tagged source → Stage B
  re-pin/re-hash/one-`links` → Task reruns + B6 parity.
- **Deadline semantics frozen non-numeric:** nominal + settle +
  scheduling; the 306.457 ms worst slice stands (§18.8), **no hard
  cap** may be quoted.
- No vendor re-pin/default/release authorized; isolated opt-in
  only, **NOT CERTIFIED**. Consistent with §18.7/§18.8 version
  gate; B1/B3/B4/B6/B7/B8 remain open.

### 18.12 Webview Wave-12 settled (feature-off parity; B8 still unverified)

Webview Wave-12 settled completed (deliverable
`swdlv_d8a06865fffeyaXzbQQuSFFD4T`; shared
`webview/wave12-handoff`; details webview.md §9): feature-OFF
parity verified, exactly-one `links=vectoripc` (static,
test-locked), and the release manifest verified (NSIS /
task-mcp `externalBin` / `downloadBootstrapper`); boundary(14) +
windows-mcp-release(6) = **20/20 EXIT=0**. E2E distinction
recorded: hosted `test:ui` is Chrome preview vs mock fixture —
the native probe is not in the workflow, and screenshots are
best-effort (ignore-if-missing), not WebView2 proof. Blockers
unchanged: `git remote` empty ⇒ **B8 UNVERIFIED**, no hosted
artifacts claimed; upstream 0.1.4 remains an untagged POC
(architecture §12.23 G1–G8 gate noted, native lane only); first
hosted run is expected to surface the Wave-10 heading defect
(§18.10) until the count-tolerant assertion fix lands with the
integration script owner. No browser/live/installer runs by
webview.
