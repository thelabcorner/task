//! Lane C integration harness. It compiles the lane-owned module directly so
//! the implementation can be tested before F registers the shared lib.rs entry.
//! All live targets are test-owned disposable children; no user process is
//! mutated and no GPU driver/Taskmgr state is changed.
#[path = "../src/process_gpu_attribution.rs"]
mod process_gpu_attribution;

use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

struct DisposableChild {
    child: Child,
}

impl DisposableChild {
    fn ping_child() -> Self {
        let child = Command::new("cmd.exe")
            .args(["/C", "ping", "-n", "4", "127.0.0.1"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("spawn test-owned disposable child");
        Self { child }
    }

    fn pid(&self) -> u32 {
        self.child.id()
    }
}

impl Drop for DisposableChild {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[test]
fn lane_c_module_is_compiled_and_on_demand_interval_is_documented() {
    assert_eq!(process_gpu_attribution::SAMPLE_INTERVAL_MS, 1_000);
}

#[test]
fn disposable_child_identity_and_gpu_status_are_handled_without_user_process_impact() {
    let mut child = DisposableChild::ping_child();
    let ticks = task_lib::process_control::creation_ticks(child.pid())
        .expect("test-owned child has a readable creation identity");
    let started = Instant::now();
    let result = process_gpu_attribution::read(child.pid(), &ticks.to_string())
        .expect("live per-PID GPU read must not require process mutation");
    let elapsed = started.elapsed();
    eprintln!(
        "DISPOSABLE CHILD GPU: pid={} ticks={} status={} util={:?} dedicated={:?} shared={:?} adapters={} duration_ms={} elapsed_ms={} message={:?}",
        child.pid(),
        ticks,
        result.status,
        result.gpu_utilization_percent,
        result.dedicated_bytes,
        result.shared_bytes,
        result.adapter_count,
        result.sample_duration_ms,
        elapsed.as_millis(),
        result.message
    );
    assert_eq!(result.pid, child.pid());
    assert_eq!(result.creation_ticks, ticks.to_string());
    assert!(result.identity_verified);
    assert!(!result.global_adapter_metrics_used);
    match result.status {
        "ready" => assert!(
            !result.engines.is_empty()
                || !result.memory.is_empty()
                || result.dedicated_bytes.is_some()
        ),
        "no_gpu_activity" => {
            assert!(result.gpu_utilization_percent.is_none());
            assert!(result.dedicated_bytes.is_none());
            assert!(result.shared_bytes.is_none());
            assert!(result.committed_bytes.is_none());
        }
        "provider_unavailable" | "sample_unavailable" => {
            assert!(result.gpu_utilization_percent.is_none());
            assert!(result.dedicated_bytes.is_none());
        }
        other => panic!("unexpected live GPU status: {other}"),
    }
    assert!(
        elapsed < Duration::from_secs(5),
        "on-demand read exceeded its bounded budget: {elapsed:?}"
    );
    // Drop reaps the exact test-owned child; no real process is selected.
    let _ = child.child.kill();
}

#[test]
fn missing_pid_is_refused_without_fabricated_values() {
    let started = Instant::now();
    let error = process_gpu_attribution::read(u32::MAX - 1, "1")
        .expect_err("a missing PID must not produce per-process GPU values");
    let elapsed = started.elapsed();
    eprintln!(
        "MISSING PID REFUSAL: pid={} error={} elapsed_ms={}",
        u32::MAX - 1,
        error,
        elapsed.as_millis()
    );
    assert!(
        error.to_lowercase().contains("denied")
            || error.to_lowercase().contains("identity")
            || error.to_lowercase().contains("invalid"),
        "unexpected missing-PID error: {error}"
    );
    assert!(
        elapsed < Duration::from_secs(2),
        "missing PID should fail before the one-second provider interval: {elapsed:?}"
    );
}

#[test]
fn exact_creation_identity_mismatch_is_refused_before_provider_sampling() {
    let child = DisposableChild::ping_child();
    let ticks = task_lib::process_control::creation_ticks(child.pid())
        .expect("test-owned child has a readable creation identity");
    let started = Instant::now();
    let error = process_gpu_attribution::read(child.pid(), &(ticks + 1).to_string())
        .expect_err("same PID with a different creation FILETIME must fail closed");
    let elapsed = started.elapsed();
    eprintln!(
        "CHILD IDENTITY REFUSAL: pid={} expected_wrong={} error={} elapsed_ms={}",
        child.pid(),
        ticks + 1,
        error,
        elapsed.as_millis()
    );
    assert!(
        error.to_lowercase().contains("creation identity mismatch"),
        "unexpected refusal: {error}"
    );
    assert!(
        elapsed < Duration::from_secs(2),
        "identity refusal should not run the one-second GPU rate interval: {elapsed:?}"
    );
}
