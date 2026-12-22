//! Headless production-dispatcher parity fixture server (feature `vectoripc`).
//!
//! Hosts the REAL Monitor + AgentAccess in one process, in exactly one
//! mode per run (argv-selected, never env/renderer): legacy named pipe
//! (`serve_loop`) or VectorIPC endpoint (`task.snapshot` adapter over
//! `dispatch_payload`) — the same dispatcher both arms.
//!
//! Usage:
//!   task-vectoripc-fixture --transport legacy|vectoripc \
//!     [--dataset live|frozen] \\
//!     --ready-file <path> [--pid-file <path>] [--token-file <path>] \
//!     [--legacy-pipe-file <path>] [--health-file <path>]
//!
//! `--dataset frozen` (Wave 11) selects the deterministic oracle
//! snapshot from `agent_bridge::frozen_fixture_monitor` (diagnostics
//! fixture Monitor, no live sampler) instead of the live Monitor.
//! Frozen mode is fixture-only and never a production default.
//!
//! File contract (performance harness):
//! - pid-file: written first, decimal pid (no newline).
//! - token-file: raw 64-hex session token (no newline), created with
//!   create-new semantics (fails closed if the path already exists, so
//!   a stale token can never be silently reused). Treat as a
//!   credential: the harness MUST place it in a per-user restricted
//!   directory (the fixture itself inherits that directory's ACL and
//!   sets none of its own), delete it when the arm ends, never log it.
//! - legacy-pipe-file: legacy mode only; full pipe path after bind.
//! - health-file: rewritten every 250ms from AgentAccess::current()
//!   health fields only (enabled/active/phase/reason/accept_sequence).
//!   Never contains the token.
//! - ready-file: written LAST, only after the selected listener bind
//!   succeeded; JSON {transport, pipeName, vectoripcActive,
//!   vectoripcHealth, vectoripcTerminalReason, vectoripcAcceptSequence,
//!   pid}. Absence of ready-file always means not-ready (fail closed).
//!
//! Runs until killed by the harness. Not a shipped binary: the
//! `vectoripc` feature is default-OFF and the installer allowlist is
//! unchanged.
use std::sync::Arc;
use std::time::{Duration, Instant};
use task_lib::agent_bridge::{AgentAccess, ServerTransport};
use task_lib::{HistorySources, Monitor, PcodecRecorder};

/// Readiness for the test fixture requires both a bound transport and a
/// published sampler snapshot. Otherwise immediate real status calls may
/// legitimately return NOT_READY and distort a transport benchmark.
/// This bounded preflight is fixture-only; production AgentAccess may expose
/// truthful NOT_READY during startup without delaying listener binding.
fn await_first_snapshot(
    monitor: &Monitor,
    timeout: Duration,
) -> Result<(), Box<dyn std::error::Error>> {
    let deadline = Instant::now() + timeout;
    loop {
        if monitor
            .snapshot_since(0)
            .map_err(std::io::Error::other)?
            .is_some()
        {
            return Ok(());
        }
        if Instant::now() >= deadline {
            return Err(std::io::Error::new(
                std::io::ErrorKind::TimedOut,
                "Task fixture sampler did not publish its first snapshot before readiness deadline",
            )
            .into());
        }
        std::thread::sleep(Duration::from_millis(20));
    }
}

fn fixture_monitor(dataset: &str) -> Monitor {
    if dataset == "frozen" {
        #[cfg(all(windows, feature = "vectoripc", feature = "diagnostics"))]
        {
            return task_lib::agent_bridge::frozen_fixture_monitor();
        }
        #[cfg(not(all(windows, feature = "vectoripc", feature = "diagnostics")))]
        {
            panic!("frozen dataset requires windows + vectoripc + diagnostics features");
        }
    }
    // Same construction as production setup (lib.rs run()), with
    // default (empty) history sources: sampler + recorder ring and
    // Pcodec store are real; optional disk/network/hardware history
    // collectors are absent in this fixture (documented limitation
    // for parity workloads W1-W10 status/find/inspect/history).
    let recorder = PcodecRecorder::new(std::env::temp_dir().join(format!(
        "task-vectoripc-fixture-recorder-{}",
        std::process::id()
    )));
    Monitor::start_with_recorder(HistorySources::default(), recorder)
}

fn arg_value(args: &[String], name: &str) -> Option<String> {
    args.windows(2).find(|w| w[0] == name).map(|w| w[1].clone())
}

fn write_file(path: &str, contents: &str) -> Result<(), Box<dyn std::error::Error>> {
    std::fs::write(path, contents)?;
    Ok(())
}

fn write_token_file(path: &str, token: &str) -> Result<(), Box<dyn std::error::Error>> {
    use std::io::Write as _;
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)?;
    file.write_all(token.as_bytes())?;
    Ok(())
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<String> = std::env::args().collect();
    let transport_name =
        arg_value(&args, "--transport").ok_or("missing --transport legacy|vectoripc")?;
    let transport = match transport_name.as_str() {
        "legacy" => ServerTransport::Legacy,
        "vectoripc" => ServerTransport::VectorIpc,
        other => return Err(format!("invalid --transport {other}").into()),
    };
    let dataset_name = arg_value(&args, "--dataset").unwrap_or_else(|| "live".into());
    if !matches!(dataset_name.as_str(), "live" | "frozen") {
        return Err(format!("invalid --dataset {dataset_name}").into());
    }
    let ready_file = arg_value(&args, "--ready-file").ok_or("missing --ready-file")?;

    if let Some(pid_file) = arg_value(&args, "--pid-file") {
        write_file(&pid_file, &std::process::id().to_string())?;
    }

    let monitor = fixture_monitor(&dataset_name);
    // The ready-file is a positive-workload readiness contract, not merely
    // a proof that the native pipe is listening. Wait for real Monitor data.
    await_first_snapshot(&monitor, Duration::from_secs(10))?;
    let access = Arc::new(AgentAccess::default());
    access.change_with_app_mode(true, monitor, None, transport)?;
    if transport == ServerTransport::VectorIpc {
        // Synchronous bind inside start(): Ok is the readiness proof
        // for this arm; Err propagates and ready-file is never written.
        access.start_vectoripc_adapter(Arc::clone(&access))?;
    }

    // Post-bind truthful snapshot (never the pre-bind result).
    let status = access.current()?;
    if let Some(token_file) = arg_value(&args, "--token-file") {
        let token = status
            .session_token
            .clone()
            .ok_or("no session token issued")?;
        write_token_file(&token_file, &token)?;
    }
    if let Some(legacy_file) = arg_value(&args, "--legacy-pipe-file") {
        if transport == ServerTransport::Legacy {
            let pipe = status.pipe_name.clone().ok_or("no legacy pipe bound")?;
            write_file(&legacy_file, &pipe)?;
        }
    }
    if let Some(health_file) = arg_value(&args, "--health-file") {
        let writer_access = Arc::clone(&access);
        std::thread::spawn(move || {
            loop {
                if let Ok(s) = writer_access.current() {
                    let json = serde_json::json!({
                        "enabled": s.enabled,
                        "vectoripcActive": s.vectoripc_active,
                        "vectoripcHealth": s.vectoripc_health,
                        "vectoripcTerminalReason": s.vectoripc_terminal_reason,
                        "vectoripcAcceptSequence": s.vectoripc_accept_sequence,
                    });
                    let _ = std::fs::write(&health_file, json.to_string());
                }
                std::thread::sleep(Duration::from_millis(250));
            }
        });
    }

    let ready = serde_json::json!({
        "transport": transport_name,
        "dataset": dataset_name,
        "pipeName": status.pipe_name,
        "vectoripcActive": status.vectoripc_active,
        "vectoripcHealth": status.vectoripc_health,
        "vectoripcTerminalReason": status.vectoripc_terminal_reason,
        "vectoripcAcceptSequence": status.vectoripc_accept_sequence,
        "pid": std::process::id(),
    });
    write_file(&ready_file, &ready.to_string())?;

    loop {
        std::thread::sleep(Duration::from_secs(3600));
    }
}
