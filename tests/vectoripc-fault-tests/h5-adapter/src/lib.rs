//! Isolated H5 load/security regression fixture for the Task VectorIPC
//! server adapter.
//!
//! The production adapter source is compiled directly into this fixture via
//! `#[path]` (read-only); only the two AgentAccess-supplied callbacks are
//! synthetic. No production or vendor file is modified. Every test binds a
//! unique local endpoint, uses finite deadlines, and destroys its session
//! before returning.
//!
//! Coverage targets (H5 / authentication counters):
//! - four engaged channels, fifth request never dispatched while full,
//!   `capacity_saturated_polls` growth, and the pending fifth connection is
//!   served once a slot frees;
//! - third consecutive NOT_AUTHORIZED is flushed parseably then the channel
//!   closes;
//! - success resets the strike counter but does not clear the independent
//!   sliding-window flood counter: the fifth windowed failure closes silently
//!   with no response frame;
//! - exact product caps (12288 request / 131072 response) at the boundary,
//!   oversize request -> INVALID_FRAME then close, oversize response never
//!   emitted and counted;
//! - generation switch during in-flight dispatch: single execution, zero
//!   responses, no stale frame, endpoint released;
//! - malformed application envelope -> typed INVALID_REQUEST and the channel
//!   continues; invalid header classes (kind, correlation 0, op/method
//!   mismatch) close without dispatch; authenticated unknown op -> typed
//!   UNKNOWN_METHOD and the channel continues.

#![allow(dead_code)]

#[path = "../../../../src-tauri/src/vectoripc_server_adapter.rs"]
mod server_adapter;

#[cfg(test)]
mod h5_tests {
    use super::server_adapter;
    use serde_json::json;
    use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
    use std::sync::{mpsc, Arc, Mutex};
    use std::time::{Duration, Instant};
    use task_ipc_contract::{
        error_code, WireError, WireRequest, WireResponse, MAX_REQUEST_BYTES,
        MAX_RESPONSE_BYTES, OP_STATUS,
    };
    use vectoripc::{Channel, Endpoint, Message, MessageHeader, MessageKind};

    static NEXT: AtomicU64 = AtomicU64::new(1);
    const TIMEOUT: Duration = Duration::from_secs(3);
    const TOKEN: &str = "h5-fault-fixture-token";

    fn unique(tag: &str) -> String {
        format!(
            "task-vec-fault-h5-{}-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed),
            tag
        )
    }

    #[derive(Default)]
    struct ResponseMode {
        pad_response_to: AtomicU64,
        oversized: AtomicBool,
        block: AtomicBool,
    }

    struct Gate {
        entered_tx: mpsc::Sender<()>,
        entered_rx: Mutex<mpsc::Receiver<()>>,
        release_tx: mpsc::Sender<()>,
        release_rx: Mutex<mpsc::Receiver<()>>,
    }

    impl Gate {
        fn new() -> Self {
            let (entered_tx, entered_rx) = mpsc::channel();
            let (release_tx, release_rx) = mpsc::channel();
            Self {
                entered_tx,
                entered_rx: Mutex::new(entered_rx),
                release_tx,
                release_rx: Mutex::new(release_rx),
            }
        }

        fn wait_entered(&self, limit: Duration) -> bool {
            self.entered_rx
                .lock()
                .unwrap()
                .recv_timeout(limit)
                .is_ok()
        }

        fn release(&self) {
            let _ = self.release_tx.send(());
        }
    }

    struct Harness {
        session: server_adapter::AdapterSession,
        endpoint: Endpoint,
        endpoint_name: String,
        live: Arc<AtomicBool>,
        dispatches: Arc<AtomicU64>,
        mode: Arc<ResponseMode>,
        gate: Option<Arc<Gate>>,
    }

    impl Harness {
        fn start(tag: &str) -> Self {
            Self::build(tag, false)
        }

        fn start_gated(tag: &str) -> Self {
            Self::build(tag, true)
        }

        fn build(tag: &str, gated: bool) -> Self {
            const GENERATION: u64 = 11;
            let endpoint_name = unique(tag);
            let endpoint = Endpoint::new(&endpoint_name).unwrap();
            let live = Arc::new(AtomicBool::new(true));
            let dispatches = Arc::new(AtomicU64::new(0));
            let mode = Arc::new(ResponseMode::default());
            let gate = gated.then(|| Arc::new(Gate::new()));

            let live_probe = Arc::clone(&live);
            let dispatches_probe = Arc::clone(&dispatches);
            let mode_probe = Arc::clone(&mode);
            let gate_probe = gate.clone();
            let expected_token = TOKEN.to_owned();

            let hooks = server_adapter::AdapterHooks {
                generation_live: Arc::new(move |g| {
                    g == GENERATION && live_probe.load(Ordering::Acquire)
                }),
                dispatch: Arc::new(move |g, bytes| {
                    assert_eq!(g, GENERATION, "adapter passed the wrong generation");
                    dispatches_probe.fetch_add(1, Ordering::SeqCst);

                    if let Some(gate) = &gate_probe {
                        if mode_probe.block.load(Ordering::SeqCst) {
                            gate.entered_tx.send(()).map_err(|e| e.to_string())?;
                            let _ = gate.release_rx.lock().unwrap().recv();
                        }
                    }

                    if mode_probe.oversized.load(Ordering::SeqCst) {
                        return Ok(server_adapter::DispatchOutcome {
                            payload: vec![b'x'; MAX_RESPONSE_BYTES + 1],
                            ok: true,
                        });
                    }

                    let parsed: Result<WireRequest, _> = serde_json::from_slice(bytes);
                    let response = match parsed {
                        Err(_) => WireResponse {
                            ok: false,
                            data: None,
                            error: Some(WireError::new(
                                error_code::INVALID_REQUEST,
                                "Invalid request envelope.",
                                false,
                            )),
                        },
                        Ok(request) => {
                            if request.version != 1 {
                                WireResponse {
                                    ok: false,
                                    data: None,
                                    error: Some(WireError::new(
                                        error_code::VERSION_MISMATCH,
                                        "Version mismatch.",
                                        false,
                                    )),
                                }
                            } else if request.token != expected_token {
                                WireResponse {
                                    ok: false,
                                    data: None,
                                    error: Some(WireError::new(
                                        error_code::NOT_AUTHORIZED,
                                        "Not authorized.",
                                        false,
                                    )),
                                }
                            } else if request.method == "status" {
                                let target =
                                    mode_probe.pad_response_to.load(Ordering::SeqCst) as usize;
                                if target != 0 {
                                    let base = WireResponse {
                                        ok: true,
                                        data: Some(json!({"pad": ""})),
                                        error: None,
                                    };
                                    let base_len = serde_json::to_vec(&base)
                                        .map_err(|e| e.to_string())?
                                        .len();
                                    if target <= base_len {
                                        return Err("pad target below base length".into());
                                    }
                                    WireResponse {
                                        ok: true,
                                        data: Some(json!({"pad": "a".repeat(target - base_len)})),
                                        error: None,
                                    }
                                } else {
                                    WireResponse {
                                        ok: true,
                                        data: Some(json!({"ready": true, "sampled": false})),
                                        error: None,
                                    }
                                }
                            } else {
                                WireResponse {
                                    ok: false,
                                    data: None,
                                    error: Some(WireError::new(
                                        error_code::UNKNOWN_METHOD,
                                        "Unknown method.",
                                        false,
                                    )),
                                }
                            }
                        }
                    };

                    let ok = response.ok;
                    Ok(server_adapter::DispatchOutcome {
                        payload: serde_json::to_vec(&response).map_err(|e| e.to_string())?,
                        ok,
                    })
                }),
            };

            let session =
                server_adapter::AdapterSession::start_for_fixture(&endpoint_name, GENERATION, hooks)
                    .unwrap();
            Self {
                session,
                endpoint,
                endpoint_name,
                live,
                dispatches,
                mode,
                gate,
            }
        }

        fn connect(&self) -> Channel {
            Channel::connect(&self.endpoint, TIMEOUT).unwrap()
        }

        fn snapshot(&self) -> server_adapter::health::ListenerHealthSnapshot {
            self.session.health_snapshot()
        }

        fn dispatch_count(&self) -> u64 {
            self.dispatches.load(Ordering::SeqCst)
        }

        fn finish(mut self) {
            self.session.shutdown().unwrap();
            drop(self.endpoint_name);
        }
    }

    fn request_payload(method: &str, token: &str, pad_to: Option<usize>) -> Vec<u8> {
        if let Some(target) = pad_to {
            let base = json!({"version": 1, "token": token, "method": method, "params": {"pad": ""}});
            let base_len = serde_json::to_vec(&base).unwrap().len();
            assert!(target > base_len, "pad target too small");
            let padded = json!({
                "version": 1,
                "token": token,
                "method": method,
                "params": {"pad": "a".repeat(target - base_len)}
            });
            let bytes = serde_json::to_vec(&padded).unwrap();
            assert_eq!(bytes.len(), target, "padded request must hit the exact target");
            bytes
        } else {
            serde_json::to_vec(&json!({
                "version": 1,
                "token": token,
                "method": method,
                "params": {}
            }))
            .unwrap()
        }
    }

    fn send_and_receive(
        client: &mut Channel,
        correlation: u64,
        op: u32,
        payload: &[u8],
    ) -> (MessageHeader, WireResponse) {
        client
            .send(&Message::request(op, correlation).unwrap(), payload, TIMEOUT)
            .unwrap();
        let mut buf = [0u8; MAX_RESPONSE_BYTES];
        let (header, body) = client.receive(&mut buf, TIMEOUT).unwrap();
        let parsed: WireResponse = serde_json::from_slice(body).unwrap();
        assert_eq!(header.kind(), MessageKind::Response);
        assert_eq!(header.correlation_id(), correlation);
        assert_eq!(header.operation(), op);
        // FLAG_ERROR iff the application response says ok:false.
        assert_eq!(header.is_error(), !parsed.ok);
        (header, parsed)
    }

    fn status_request(client: &mut Channel, correlation: u64, token: &str) -> (MessageHeader, WireResponse) {
        let payload = request_payload("status", token, None);
        send_and_receive(client, correlation, OP_STATUS, &payload)
    }

    fn expect_no_frame(client: &mut Channel) {
        let mut buf = [0u8; 256];
        assert!(
            client.receive(&mut buf, TIMEOUT).is_err(),
            "expected the adapter to close without emitting a frame"
        );
    }

    fn wait_until(label: &str, limit: Duration, mut cond: impl FnMut() -> bool) {
        let deadline = Instant::now() + limit;
        loop {
            if cond() {
                return;
            }
            if Instant::now() >= deadline {
                panic!("condition not reached within {limit:?}: {label}");
            }
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    #[test]
    fn three_consecutive_unauthorized_are_parseable_then_channel_closes() {
        let h = Harness::start("strike3");
        let mut client = h.connect();

        for correlation in 1..=3u64 {
            let (header, body) = status_request(&mut client, correlation, "wrong-token");
            assert!(header.is_error(), "FLAG_ERROR must mirror ok:false");
            assert_eq!(header.correlation_id(), correlation);
            assert_eq!(header.operation(), OP_STATUS);
            assert!(!body.ok);
            assert_eq!(body.error.as_ref().unwrap().code, error_code::NOT_AUTHORIZED);
        }

        // Third failure was flushed parseably; the next read must see closure.
        expect_no_frame(&mut client);

        let snap = h.snapshot();
        assert_eq!(snap.authentication_rejections, 3);
        assert_eq!(snap.responses_sent, 3);
        assert_eq!(snap.requests_dispatched, 3);
        assert_eq!(snap.channels_accepted, 1);
        wait_until("strike worker finishes", Duration::from_secs(2), || {
            h.snapshot().channels_finished == 1 && h.snapshot().channels_active == 0
        });
        // Listener is still healthy: a fresh channel authenticates normally.
        let mut fresh = h.connect();
        let (_, ok) = status_request(&mut fresh, 9, TOKEN);
        assert!(ok.ok, "fresh channel must succeed after a strike-closed channel");
        assert_eq!(h.dispatch_count(), 4);
        h.finish();
    }

    #[test]
    fn success_resets_strike_but_not_flood_window_and_fifth_failure_is_silent() {
        let h = Harness::start("flood5");
        let mut client = h.connect();

        // B B G B B G B: strike counter never reaches 3 because each success
        // resets it, but the independent sliding-window flood counter counts
        // every NOT_AUTHORIZED and is NOT cleared by success. The fifth
        // windowed failure (correlation 7) must close silently.
        let bad = |client: &mut Channel, correlation: u64| {
            let (header, body) = status_request(client, correlation, "wrong-token");
            assert!(header.is_error());
            assert_eq!(body.error.as_ref().unwrap().code, error_code::NOT_AUTHORIZED);
        };
        let good = |client: &mut Channel, correlation: u64| {
            let (header, body) = status_request(client, correlation, TOKEN);
            assert!(!header.is_error());
            assert!(body.ok);
        };

        bad(&mut client, 1);
        bad(&mut client, 2);
        good(&mut client, 3);
        bad(&mut client, 4);
        bad(&mut client, 5);
        good(&mut client, 6);

        // Seventh request: fifth windowed NOT_AUTHORIZED -> silent close, no
        // response frame is emitted for it.
        let payload = request_payload("status", "wrong-token", None);
        client
            .send(&Message::request(OP_STATUS, 7).unwrap(), &payload, TIMEOUT)
            .unwrap();
        expect_no_frame(&mut client);

        let snap = h.snapshot();
        assert_eq!(snap.authentication_rejections, 5, "all five bad tokens counted");
        assert_eq!(snap.responses_sent, 6, "only the first six outcomes were answered");
        assert_eq!(snap.requests_dispatched, 7, "silent failure was still dispatched");
        assert_eq!(h.dispatch_count(), 7);

        // Per-channel state: a fresh channel starts with zero counters.
        let mut fresh = h.connect();
        let (_, ok) = status_request(&mut fresh, 8, TOKEN);
        assert!(ok.ok);
        let snap = h.snapshot();
        assert_eq!(snap.authentication_rejections, 5);
        assert_eq!(snap.responses_sent, 7);
        assert_eq!(snap.channels_accepted, 2);
        h.finish();
    }

    #[test]
    fn four_engaged_channels_capacity_fifth_held_without_dispatch_then_served() {
        let h = Harness::start("capacity");
        let mut engaged: Vec<Channel> = Vec::new();
        for i in 0..4u64 {
            let mut channel = h.connect();
            let (_, ok) = status_request(&mut channel, 10 + i, TOKEN);
            assert!(ok.ok, "engaged channel {i} authenticates");
            engaged.push(channel);
        }
        assert_eq!(h.dispatch_count(), 4);
        let p0 = h.snapshot();
        assert_eq!(p0.channels_accepted, 4);
        assert_eq!(p0.channels_active, 4);
        let saturated_before = p0.capacity_saturated_polls;

        // Fifth client: the kernel keeps one pending instance, so connect
        // succeeds; the adapter must not accept or dispatch it while full.
        let mut fifth = h.connect();
        let payload = request_payload("status", TOKEN, None);
        fifth
            .send(&Message::request(OP_STATUS, 55).unwrap(), &payload, TIMEOUT)
            .unwrap();
        std::thread::sleep(Duration::from_millis(350));
        assert_eq!(h.dispatch_count(), 4, "fifth request must not be dispatched while full");
        let held = h.snapshot();
        assert_eq!(held.requests_dispatched, 4);
        assert_eq!(held.channels_accepted, 4, "no fifth worker admitted");
        assert!(
            held.capacity_saturated_polls > saturated_before,
            "capacity pauses must be counted as progress (was {saturated_before}, now {})",
            held.capacity_saturated_polls
        );
        assert!(
            fifth.wait_readable(Duration::from_millis(150)).is_err(),
            "no response may reach the pending fifth client while four are engaged"
        );

        // Release one slot: the pending fifth connection must be served on the
        // same listener without any client reconnect.
        drop(engaged.remove(0));
        let deadline = Instant::now() + Duration::from_secs(3);
        loop {
            match fifth.wait_readable(Duration::from_millis(50)) {
                Ok(()) => break,
                Err(_) if Instant::now() < deadline => {}
                Err(e) => panic!("fifth client never became readable: {e:?}"),
            }
        }
        let mut buf = [0u8; MAX_RESPONSE_BYTES];
        let (header, body) = fifth.receive(&mut buf, TIMEOUT).unwrap();
        assert_eq!(header.correlation_id(), 55);
        assert_eq!(header.operation(), OP_STATUS);
        let response: WireResponse = serde_json::from_slice(body).unwrap();
        assert!(response.ok);
        assert_eq!(h.dispatch_count(), 5, "fifth request dispatched exactly once after a slot freed");
        let after = h.snapshot();
        assert_eq!(after.requests_dispatched, 5);
        assert_eq!(after.channels_accepted, 5);
        assert!(after.channels_active <= 4, "active channels never exceed the cap");
        drop(engaged);
        drop(fifth);
        h.finish();
    }

    #[test]
    fn exact_product_caps_are_accepted_and_overflow_is_fail_closed() {
        let h = Harness::start("caps");
        let mut client = h.connect();

        // (a) Request of exactly MAX_REQUEST_BYTES is accepted and dispatched.
        let exact_request = request_payload("status", TOKEN, Some(MAX_REQUEST_BYTES));
        assert_eq!(exact_request.len(), MAX_REQUEST_BYTES);
        let (header, body) = send_and_receive(&mut client, 101, OP_STATUS, &exact_request);
        assert!(!header.is_error());
        assert!(body.ok, "12288-byte request must be dispatched");
        assert_eq!(h.snapshot().invalid_frames, 0);

        // (b) Response of exactly MAX_RESPONSE_BYTES is emitted intact.
        h.mode
            .pad_response_to
            .store(MAX_RESPONSE_BYTES as u64, Ordering::SeqCst);
        let payload = request_payload("status", TOKEN, None);
        client
            .send(&Message::request(OP_STATUS, 102).unwrap(), &payload, TIMEOUT)
            .unwrap();
        let mut buf = vec![0u8; MAX_RESPONSE_BYTES];
        let (header, body) = client.receive(&mut buf, TIMEOUT).unwrap();
        assert_eq!(header.correlation_id(), 102);
        assert_eq!(body.len(), MAX_RESPONSE_BYTES, "response must hit the exact cap");
        let parsed: WireResponse = serde_json::from_slice(body).unwrap();
        assert!(parsed.ok);
        h.mode.pad_response_to.store(0, Ordering::SeqCst);

        // (c) Request one byte over the product cap: the adapter drains, emits a
        // single parseable INVALID_FRAME with correlation echoed, then closes.
        let mut overflow_client = h.connect();
        let oversize = vec![b'x'; MAX_REQUEST_BYTES + 1];
        overflow_client
            .send(&Message::request(OP_STATUS, 31).unwrap(), &oversize, TIMEOUT)
            .unwrap();
        let mut rbuf = [0u8; MAX_RESPONSE_BYTES];
        let (hdr, rbody) = overflow_client.receive(&mut rbuf, TIMEOUT).unwrap();
        assert!(hdr.is_error());
        assert_eq!(hdr.correlation_id(), 31);
        let err: WireResponse = serde_json::from_slice(rbody).unwrap();
        assert!(!err.ok);
        assert_eq!(err.error.as_ref().unwrap().code, error_code::INVALID_FRAME);
        expect_no_frame(&mut overflow_client);
        assert_eq!(h.snapshot().invalid_frames, 1);
        assert_eq!(h.dispatch_count(), 2, "oversized request is never dispatched");

        // (d) Response one byte over the product cap is never emitted and is
        // counted as an oversized response (0 responses for that channel).
        h.mode.oversized.store(true, Ordering::SeqCst);
        let mut big_client = h.connect();
        big_client
            .send(&Message::request(OP_STATUS, 103).unwrap(), &payload, TIMEOUT)
            .unwrap();
        expect_no_frame(&mut big_client);
        h.mode.oversized.store(false, Ordering::SeqCst);

        let snap = h.snapshot();
        assert_eq!(snap.oversized_responses, 1);
        assert_eq!(snap.invalid_frames, 1);
        assert_eq!(snap.responses_sent, 3, "two ok responses + one INVALID_FRAME");
        assert_eq!(snap.requests_dispatched, 3);
        drop(client);
        drop(overflow_client);
        drop(big_client);
        h.finish();
    }

    #[test]
    fn generation_switch_during_dispatch_yields_no_stale_reply_and_releases_endpoint() {
        let h = Harness::start_gated("genstale");
        let gate = Arc::clone(h.gate.as_ref().expect("gated harness"));
        let mut client = h.connect();
        h.mode.block.store(true, Ordering::SeqCst);

        let payload = request_payload("status", TOKEN, None);
        client
            .send(&Message::request(OP_STATUS, 77).unwrap(), &payload, TIMEOUT)
            .unwrap();
        assert!(gate.wait_entered(Duration::from_secs(3)), "dispatch must be in flight");

        // Switch the generation while the application callback is executing.
        h.live.store(false, Ordering::Release);
        gate.release();

        // No response frame may be delivered; the channel ends closed.
        let mut saw_frame = false;
        let mut terminal = false;
        let deadline = Instant::now() + Duration::from_secs(3);
        while Instant::now() < deadline {
            match client.wait_readable(Duration::from_millis(100)) {
                Ok(()) => {
                    let mut buf = [0u8; 256];
                    if client.receive(&mut buf, Duration::from_millis(500)).is_ok() {
                        saw_frame = true;
                    }
                    break;
                }
                Err(e) => {
                    if e.is_timeout() {
                        continue;
                    }
                    terminal = true;
                    break;
                }
            }
        }
        assert!(!saw_frame, "stale success reply must never be delivered after generation switch");
        assert!(terminal, "channel must close after generation revocation");

        let snap = h.snapshot();
        assert_eq!(h.dispatch_count(), 1, "request executed exactly once, no retry");
        assert_eq!(snap.requests_dispatched, 1);
        assert_eq!(snap.responses_sent, 0, "no response emitted for a stale generation");
        wait_until("listener worker joins after revocation", Duration::from_secs(3), || {
            h.snapshot().channels_finished == 1 && h.snapshot().channels_active == 0
        });

        // Endpoint is released once the listener exits: fresh connects fail.
        let mut released = false;
        let deadline = Instant::now() + Duration::from_secs(3);
        while Instant::now() < deadline {
            match Channel::connect(&h.endpoint, Duration::from_millis(100)) {
                Ok(channel) => {
                    drop(channel);
                    std::thread::sleep(Duration::from_millis(50));
                }
                Err(_) => {
                    released = true;
                    break;
                }
            }
        }
        assert!(released, "revoked adapter must release its endpoint (listener gone)");
        h.finish();
    }

    #[test]
    fn malformed_application_envelope_is_typed_and_channel_continues() {
        let h = Harness::start("badjson");
        let mut client = h.connect();

        client
            .send(&Message::request(OP_STATUS, 41).unwrap(), b"{not-json", TIMEOUT)
            .unwrap();
        let mut buf = [0u8; MAX_RESPONSE_BYTES];
        let (header, body) = client.receive(&mut buf, TIMEOUT).unwrap();
        assert!(header.is_error());
        assert_eq!(header.correlation_id(), 41);
        assert_eq!(header.operation(), OP_STATUS);
        let response: WireResponse = serde_json::from_slice(body).unwrap();
        assert!(!response.ok);
        assert_eq!(response.error.as_ref().unwrap().code, error_code::INVALID_REQUEST);

        // The channel survives a typed application error and serves the next request.
        let (_, ok) = status_request(&mut client, 42, TOKEN);
        assert!(ok.ok);

        let snap = h.snapshot();
        assert_eq!(snap.invalid_frames, 0, "typed app error is not a transport invalid frame");
        assert_eq!(snap.authentication_rejections, 0);
        assert_eq!(snap.responses_sent, 2);
        assert_eq!(snap.requests_dispatched, 2);
        assert_eq!(h.dispatch_count(), 2);
        h.finish();
    }

    #[test]
    fn invalid_header_classes_close_without_dispatch_and_unknown_op_is_typed() {
        // (a) Non-REQUEST kind (EVENT) with an otherwise valid op: close, no dispatch.
        let h = Harness::start("badkind");
        let mut client = h.connect();
        let payload = request_payload("status", TOKEN, None);
        let event = Message::event(OP_STATUS, 0x0E).unwrap();
        client.send(&event, &payload, TIMEOUT).unwrap();
        expect_no_frame(&mut client);
        let snap = h.snapshot();
        assert_eq!(snap.invalid_frames, 1);
        assert_eq!(snap.requests_dispatched, 0);
        assert_eq!(h.dispatch_count(), 0);
        h.finish();

        // (b) REQUEST with correlation 0: close, no dispatch.
        let h = Harness::start("corr0");
        let mut client = h.connect();
        client
            .send(&Message::request(OP_STATUS, 0).unwrap(), &payload, TIMEOUT)
            .unwrap();
        expect_no_frame(&mut client);
        let snap = h.snapshot();
        assert_eq!(snap.invalid_frames, 1);
        assert_eq!(snap.requests_dispatched, 0);
        assert_eq!(h.dispatch_count(), 0);
        h.finish();

        // (c) Known op paired with a different known method: close, no dispatch.
        let h = Harness::start("mismatch");
        let mut client = h.connect();
        let find_op = 0x101u32;
        let payload = request_payload("status", TOKEN, None);
        client
            .send(&Message::request(find_op, 43).unwrap(), &payload, TIMEOUT)
            .unwrap();
        expect_no_frame(&mut client);
        let snap = h.snapshot();
        assert_eq!(snap.invalid_frames, 1);
        assert_eq!(snap.requests_dispatched, 0);
        assert_eq!(h.dispatch_count(), 0);
        h.finish();

        // (d) Unknown app op >= 0x100 is forwarded through the authenticated
        // dispatcher and returned as a typed UNKNOWN_METHOD; channel continues.
        let h = Harness::start("unknownop");
        let mut client = h.connect();
        let unknown_op = 0x1F0u32;
        let payload = request_payload("status", TOKEN, None);
        let (header, body) = send_and_receive(&mut client, 44, unknown_op, &payload);
        assert!(header.is_error());
        let response = body;
        assert!(!response.ok);
        assert_eq!(response.error.as_ref().unwrap().code, error_code::UNKNOWN_METHOD);
        let (_, ok) = status_request(&mut client, 45, TOKEN);
        assert!(ok.ok, "channel continues after typed UNKNOWN_METHOD");
        let snap = h.snapshot();
        assert_eq!(snap.invalid_frames, 0);
        assert_eq!(snap.responses_sent, 2);
        assert_eq!(snap.requests_dispatched, 2);
        h.finish();

        // (e) SDK-layer strictness: an app op below 0x100 is unrepresentable as
        // a REQUEST through the safe SDK; Control may carry only <0x100.
        assert!(Message::request(0x99, 1).is_err(), "SDK rejects op < 0x100 for REQUEST");
        assert!(Message::control(0x99, 1).is_ok(), "Control keeps the low op range");
    }
}
