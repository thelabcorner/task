//! H6 lifecycle SLA: real native Windows pipes and Task adapter; synthetic
//! read-only dispatch only. Evidence is local measurements, NOT production p99.
use crate::server_adapter::{self, AdapterHooks};
use serde_json::json;
use std::sync::{
    Arc,
    atomic::{AtomicBool, AtomicU32, Ordering},
};
use std::time::{Duration, Instant};
use task_ipc_contract::{WireRequest, WireResponse};
use vectoripc::{Channel, Endpoint, Message};
static NEXT: AtomicU32 = AtomicU32::new(1);
const IO: Duration = Duration::from_secs(3);
fn endpoint(tag: &str) -> String {
    format!(
        "task-h6-{}-{}-{tag}",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    )
}
fn launch(
    tag: &str,
    entered: Option<Arc<AtomicBool>>,
    delay: Duration,
) -> (String, server_adapter::AdapterSession, Arc<AtomicBool>) {
    let name = endpoint(tag);
    let alive = Arc::new(AtomicBool::new(true));
    let probe = Arc::clone(&alive);
    let hooks = AdapterHooks {
        generation_live: Arc::new(move |generation| {
            generation == 6789 && probe.load(Ordering::Acquire)
        }),
        dispatch: Arc::new(move |_, data| {
            let req: WireRequest = serde_json::from_slice(data).map_err(|e| e.to_string())?;
            let ok =
                req.version == 1 && req.method == "status" && req.token == "synthetic-h6-token";
            if let Some(flag) = &entered {
                flag.store(true, Ordering::Release);
            }
            if !delay.is_zero() {
                std::thread::sleep(delay);
            }
            let response = WireResponse {
                ok,
                data: ok.then(|| json!({"ready":true,"creationTicks":"13371337133713371337"})),
                error: (!ok).then(|| {
                    task_ipc_contract::WireError::new(
                        task_ipc_contract::error_code::NOT_AUTHORIZED,
                        "Synthetic denial",
                        false,
                    )
                }),
            };
            Ok(server_adapter::DispatchOutcome {
                payload: serde_json::to_vec(&response).map_err(|e| e.to_string())?,
                ok,
            })
        }),
    };
    let session = server_adapter::AdapterSession::start_for_fixture(&name, 6789, hooks).unwrap();
    (name, session, alive)
}
fn send_status(client: &mut Channel, corr: u64) {
    let body = serde_json::to_vec(&json!({
        "version":1,"token":"synthetic-h6-token","method":"status","params":{}
    }))
    .unwrap();
    client
        .send(
            &Message::request(task_ipc_contract::OP_STATUS, corr).unwrap(),
            &body,
            IO,
        )
        .unwrap();
    let mut buf = [0u8; 2048];
    let (header, response) = client.receive(&mut buf, IO).unwrap();
    assert_eq!(header.correlation_id(), corr);
    assert!(serde_json::from_slice::<WireResponse>(response).unwrap().ok);
}
fn summarize(name: &str, durations: &mut [Duration]) {
    durations.sort_unstable();
    let idx = (durations.len() * 95).div_ceil(100).saturating_sub(1);
    eprintln!(
        "H6_MEASURED {name} n={} p50_ms={:.2} p95_ms={:.2} max_ms={:.2}",
        durations.len(),
        durations[(durations.len() - 1) / 2].as_secs_f64() * 1000.0,
        durations[idx].as_secs_f64() * 1000.0,
        durations.last().unwrap().as_secs_f64() * 1000.0
    );
}
#[test]
fn idle_no_client_disable_repeated_under_600ms() {
    let mut results = Vec::new();
    for _ in 0..10 {
        let (_, mut session, enabled) = launch("idle", None, Duration::ZERO);
        let start = Instant::now();
        enabled.store(false, Ordering::Release);
        session.shutdown().unwrap();
        let took = start.elapsed();
        assert!(
            took <= Duration::from_millis(600),
            "H6 no-client disable >600ms: {took:?}"
        );
        assert_eq!(session.health_snapshot().channels_active, 0);
        results.push(took);
    }
    summarize("no_client_idle", &mut results);
}
#[test]
fn four_authenticated_idle_channels_disable_repeated_under_600ms() {
    let mut results = Vec::new();
    for _ in 0..8 {
        let (name, mut session, enabled) = launch("engaged", None, Duration::ZERO);
        let mut channels = Vec::new();
        for n in 1..=4 {
            let mut channel = Channel::connect(&Endpoint::new(&name).unwrap(), IO).unwrap();
            send_status(&mut channel, n);
            channels.push(channel);
        }
        assert_eq!(session.health_snapshot().channels_active, 4);
        let start = Instant::now();
        enabled.store(false, Ordering::Release);
        session.shutdown().unwrap();
        let took = start.elapsed();
        assert!(
            took <= Duration::from_millis(600),
            "H6 4-engaged idle disable >600ms: {took:?}"
        );
        assert_eq!(session.health_snapshot().channels_finished, 4);
        results.push(took);
        drop(channels);
    }
    summarize("four_authenticated_idle", &mut results);
}

#[test]
fn revoked_listener_stops_without_owner_join_within_300ms() {
    use crate::server_adapter::health::ListenerPhase;
    let mut measurements = Vec::new();
    for _ in 0..8 {
        let (name, mut server, live) = launch("revoked-listener", None, Duration::ZERO);
        let mut channels = Vec::new();
        for n in 1..=4 {
            let mut ch = Channel::connect(&Endpoint::new(&name).unwrap(), IO).unwrap();
            send_status(&mut ch, n);
            channels.push(ch);
        }
        let start = Instant::now();
        live.store(false, Ordering::Release);
        let deadline = start + Duration::from_millis(300);
        loop {
            let s = server.health_snapshot();
            if s.phase == ListenerPhase::Stopped {
                break;
            }
            assert!(
                Instant::now() < deadline,
                "H6 listener did not finish after 300ms revocation; phase={:?}, accepted={}, active={}, seq={}",
                s.phase,
                s.channels_accepted,
                s.channels_active,
                s.accept_sequence
            );
            std::thread::sleep(Duration::from_millis(3));
        }
        let duration = start.elapsed();
        measurements.push(duration);
        assert_eq!(server.health_snapshot().channels_active, 0);
        server.shutdown().unwrap();
        drop(channels);
    }
    summarize("revoked_listener_4_engaged", &mut measurements);
}

#[cfg(windows)]
#[test]
fn h6_busy_partial_native_header_disable_stays_within_3500ms() {
    use std::fs::OpenOptions;
    use std::io::Write;
    unsafe extern "system" {
        #[link_name = "ProcessIdToSessionId"]
        fn process_id_to_session_id(pid: u32, sid: *mut u32) -> i32;
    }
    let (name, mut server, live) = launch("partial-frame", None, Duration::ZERO);
    let mut sid = 0u32;
    assert_ne!(
        unsafe { process_id_to_session_id(std::process::id(), &mut sid) },
        0
    );
    let pipe = format!(r"\\.\pipe\VectorIPC.{sid}.{name}");
    let mut partial = OpenOptions::new()
        .read(true)
        .write(true)
        .open(&pipe)
        .expect("connect raw test peer to synthetic native server");
    partial
        .write_all(b"VI")
        .expect("incomplete VIPC native frame");
    let deadline = Instant::now() + Duration::from_secs(2);
    while server.health_snapshot().channels_active == 0 {
        assert!(Instant::now() < deadline, "partial sender never accepted");
        std::thread::sleep(Duration::from_millis(5));
    }
    std::thread::sleep(Duration::from_millis(50));
    let started = Instant::now();
    live.store(false, Ordering::Release);
    server.shutdown().unwrap();
    let duration = started.elapsed();
    assert!(
        duration <= Duration::from_millis(3500),
        "H6 incomplete native receive blocked shutdown for {duration:?}"
    );
    let health = server.health_snapshot();
    assert_eq!(health.requests_dispatched, 0);
    assert_eq!(health.channels_active, 0);
    assert_eq!(health.channels_finished, 1);
    eprintln!(
        "H6_MEASURED incomplete_native_frame disable_ms={:.2}",
        duration.as_secs_f64() * 1000.0
    );
    drop(partial);
}

#[test]
fn bounded_inflight_dispatch_disable_under_3500ms_and_no_stale_reply() {
    let entered = Arc::new(AtomicBool::new(false));
    let (name, mut session, enabled) = launch(
        "busy",
        Some(Arc::clone(&entered)),
        Duration::from_millis(2700),
    );
    let client = std::thread::spawn(move || {
        let mut ch = Channel::connect(&Endpoint::new(&name).unwrap(), IO).unwrap();
        let body = serde_json::to_vec(&json!({
            "version":1,"token":"synthetic-h6-token","method":"status","params":{}
        }))
        .unwrap();
        ch.send(
            &Message::request(task_ipc_contract::OP_STATUS, 777).unwrap(),
            &body,
            IO,
        )
        .unwrap();
        let mut buf = [0u8; 1024];
        assert!(
            ch.receive(&mut buf, IO).is_err(),
            "revoked generation returned stale response"
        );
    });
    let deadline = Instant::now() + Duration::from_secs(2);
    while !entered.load(Ordering::Acquire) {
        assert!(
            Instant::now() < deadline,
            "synthetic in-flight operation was never entered"
        );
        std::thread::sleep(Duration::from_millis(5));
    }
    let start = Instant::now();
    enabled.store(false, Ordering::Release);
    session.shutdown().unwrap();
    let took = start.elapsed();
    assert!(
        took <= Duration::from_millis(3500),
        "H6 busy disable >3500ms: {took:?}"
    );
    client.join().unwrap();
    eprintln!(
        "H6_MEASURED busy_dispatch_2700ms disable_ms={:.2}",
        took.as_secs_f64() * 1000.0
    );
}
