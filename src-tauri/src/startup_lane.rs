//! Prioritize the first genuine process snapshot over optional provider discovery.
//! The gate exists only in the desktop application, not library/test consumers.
use std::sync::{Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

struct Gate {
    deadline: Instant,
    ready: Mutex<bool>,
    wake: Condvar,
}

impl Gate {
    fn new(budget: Duration) -> Self {
        Self { deadline: Instant::now() + budget, ready: Mutex::new(false), wake: Condvar::new() }
    }
    fn wait(&self) {
        let Ok(ready) = self.ready.lock() else { return; };
        let _result = self.wake.wait_timeout_while(ready,
            self.deadline.saturating_duration_since(Instant::now()), |ready| !*ready);
    }
    fn release(&self) {
        if let Ok(mut ready) = self.ready.lock() {
            *ready = true;
            self.wake.notify_all();
        }
    }
}

static GATE: OnceLock<Gate> = OnceLock::new();
static START: OnceLock<Instant> = OnceLock::new();
static SETUP: OnceLock<u64> = OnceLock::new();
static SETUP_END: OnceLock<u64> = OnceLock::new();
static PROCESS: OnceLock<u64> = OnceLock::new();
static SHELL: OnceLock<u64> = OnceLock::new();
static READY: OnceLock<u64> = OnceLock::new();

fn elapsed_ms() -> u64 {
    START.get().map_or(0, |start| start.elapsed().as_millis() as u64)
}

pub fn begin() {
    START.get_or_init(Instant::now);
    if let Some(path) = std::env::var_os("TASK_STARTUP_TRACE_FILE") {
        // Emit incomplete milestones as well, so a hung WebView or sampler
        // leaves evidence instead of an absent success-only trace.
        let _ = std::thread::Builder::new().name("task-startup-trace".into())
            .spawn(move || {
                let deadline = Instant::now() + Duration::from_secs(20);
                let mut previous = String::new();
                loop {
                    let ready = READY.get().copied();
                    let report = serde_json::json!({
                        "setupStartMs": SETUP.get(), "setupEndMs": SETUP_END.get(),
                        "firstProcessMs": PROCESS.get(), "shellMountedMs": SHELL.get(),
                        "interactiveReadyMs": ready,
                    }).to_string();
                    if report != previous && std::fs::write(&path, &report).is_ok() {
                        previous = report;
                    }
                    if ready.is_some() || Instant::now() >= deadline { break; }
                    std::thread::sleep(Duration::from_millis(50));
                }
            });
    }
}
pub fn begin_setup() {
    SETUP.get_or_init(elapsed_ms);
    GATE.get_or_init(|| Gate::new(Duration::from_millis(750)));
}
pub fn setup_complete() { SETUP_END.get_or_init(elapsed_ms); }
pub fn shell_mounted() { if START.get().is_some() { SHELL.get_or_init(elapsed_ms); } }
pub fn wait_optional() { if let Some(gate) = GATE.get() { gate.wait(); } }
pub fn process_published() {
    if START.get().is_none() || PROCESS.get().is_some() { return; }
    PROCESS.get_or_init(|| {
        if let Some(gate) = GATE.get() { gate.release(); }
        elapsed_ms()
    });
}

/// The bridge still owns the actual readiness handshake. No filesystem work
/// on the event thread, regardless of whether opt-in tracing is enabled.
pub fn ready() {
    if START.get().is_some() { READY.get_or_init(elapsed_ms); }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn released_gate_does_not_wait_for_deadline() {
        let gate = Gate::new(Duration::from_secs(3));
        gate.release();
        let now = Instant::now();
        gate.wait();
        assert!(now.elapsed() < Duration::from_secs(1));
    }
    #[test]
    fn expired_gate_fails_open() {
        let gate = Gate::new(Duration::ZERO);
        let now = Instant::now();
        gate.wait();
        assert!(now.elapsed() < Duration::from_secs(1));
    }
    #[test]
    fn waiting_collector_is_released_by_publication() {
        let gate = Gate::new(Duration::from_secs(3));
        std::thread::scope(|scope| {
            scope.spawn(|| { std::thread::sleep(Duration::from_millis(20)); gate.release(); });
            let now = Instant::now();
            gate.wait();
            assert!(now.elapsed() < Duration::from_secs(1));
        });
    }
}