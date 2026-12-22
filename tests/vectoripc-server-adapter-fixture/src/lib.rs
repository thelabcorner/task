//! Headless native Task VectorIPC server/client conformance fixture.
//! No production Task instance, browser, user credentials or OS mutations.
//! The real native Windows pipe implementation and MCP-client state machine
//! are linked directly from the Task-local source tree.

#[cfg(test)]
mod h6_sla;
#[cfg(test)]
mod health_tests;
#[cfg(test)]
mod r1_deadline;
#[cfg(test)]
mod reply_wake_probe;
#[cfg(test)]
mod resilience;
#[cfg(test)]
#[path = "../../../src-tauri/src/vectoripc_server_adapter.rs"]
mod server_adapter;
#[cfg(test)]
#[allow(dead_code)] // MCP production uses these methods; fixture imports a subset.
#[path = "../../../agent-mcp/src/vector_ipc_client.rs"]
mod vector_ipc_client;
#[cfg(test)]
#[path = "../../../agent-mcp/src/vector_ipc_native_link.rs"]
mod vector_ipc_native_link;

#[cfg(test)]
mod cross_layer_tests {
    use super::{server_adapter, vector_ipc_client, vector_ipc_native_link};
    use serde_json::{Value, json};
    use std::sync::Arc;
    use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
    use std::time::Duration;
    use vector_ipc_client::{
        AppOperations, BlockingChannel, BlockingLinkFactory, ClientConfig, ExecuteError, LinkError,
        TransportSelection, VectorIpcClient,
    };

    static NEXT: AtomicU32 = AtomicU32::new(1);

    // Only the test factory remaps the sanctioned product endpoint to an
    // isolated, unique pipe name. No production factory accepts overrides.
    struct TestFactory {
        target: String,
    }
    impl BlockingLinkFactory for TestFactory {
        fn connect(
            &self,
            endpoint: &str,
            timeout_ms: u32,
        ) -> Result<Box<dyn BlockingChannel>, LinkError> {
            assert_eq!(endpoint, "task.snapshot");
            vector_ipc_native_link::NativeLinkFactory.connect(&self.target, timeout_ms)
        }
    }

    fn start() -> (
        server_adapter::AdapterSession,
        String,
        Arc<AtomicBool>,
        String,
    ) {
        let endpoint = format!(
            "task-vipc-cross-layer-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed),
        );
        start_at(endpoint)
    }

    fn start_at(
        endpoint: String,
    ) -> (
        server_adapter::AdapterSession,
        String,
        Arc<AtomicBool>,
        String,
    ) {
        let token = "a".repeat(64);
        let expected = token.clone();
        let active = Arc::new(AtomicBool::new(true));
        let liveness = Arc::clone(&active);
        let hooks = server_adapter::AdapterHooks {
            generation_live: Arc::new(move |g| g == 15 && liveness.load(Ordering::Acquire)),
            dispatch: Arc::new(move |g, payload| {
                assert_eq!(g, 15);
                let request: task_ipc_contract::WireRequest =
                    serde_json::from_slice(payload).map_err(|e| e.to_string())?;
                let response = if request.token != expected {
                    task_ipc_contract::WireResponse {
                        ok: false,
                        data: None,
                        error: Some(task_ipc_contract::WireError::new(
                            "NOT_AUTHORIZED",
                            "Not authorized.",
                            false,
                        )),
                    }
                } else {
                    let data: Value = match request.method.as_str() {
                        "status" => json!({"ready":true,"sampled":false}),
                        "findProcesses" => json!({
                            "rows":[{
                                "pid":1234,
                                "creationTicks":"13371337133713371337",
                                "name":"fixture.exe",
                            }],
                            "nextCursor":null
                        }),
                        _ => return Err("unexpected fixture method".into()),
                    };
                    task_ipc_contract::WireResponse {
                        ok: true,
                        data: Some(data),
                        error: None,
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
            server_adapter::AdapterSession::start_for_fixture(&endpoint, 15, hooks).unwrap();
        (session, endpoint, active, token)
    }

    fn client(endpoint: String, token: String) -> VectorIpcClient {
        let config = ClientConfig {
            config_version: 1,
            transport: TransportSelection::VectorIpc,
            token,
            legacy_pipe: None,
            vipc_endpoint: Some("task.snapshot".to_owned()),
            operations: AppOperations::proposed(),
            timeout: Duration::from_secs(6),
        };
        VectorIpcClient::new(config, TestFactory { target: endpoint }).unwrap()
    }

    #[tokio::test]
    async fn real_native_roundtrip_via_actual_mcp_client_state_machine() {
        let (mut server, endpoint, active, token) = start();
        let client = client(endpoint, token);
        let status = client.execute("status", json!({})).await.unwrap();
        assert_eq!(status["ready"], true);
        assert_eq!(status["sampled"], false);
        let processes = client
            .execute("findProcesses", json!({"query":"fixture"}))
            .await
            .unwrap();
        // FILETIME > 2^53 remains a decimal STRING, never a JS number.
        assert_eq!(
            processes["rows"][0]["creationTicks"],
            "13371337133713371337"
        );
        assert_eq!(processes["rows"][0]["pid"], 1234);
        client.close().await;
        active.store(false, Ordering::Release);
        server.shutdown().unwrap();
    }

    #[tokio::test]
    async fn app_authorization_error_preserved_through_native_client() {
        let (mut server, endpoint, active, _) = start();
        let client = client(endpoint, "b".repeat(64));
        let result = client.execute("status", json!({})).await;
        match result {
            Err(ExecuteError::Application(error)) => {
                assert_eq!(error["ok"], false);
                assert_eq!(error["error"]["code"], "NOT_AUTHORIZED");
            }
            other => panic!("application error must not be a transport error: {other:?}"),
        }
        client.close().await;
        active.store(false, Ordering::Release);
        server.shutdown().unwrap();
    }

    /// This child is invoked by its own parent test binary, never during
    /// ordinary test enumeration. It binds an isolated native endpoint in a
    /// separate OS process, then exits on a bounded sentinel from the parent.
    #[test]
    #[ignore = "spawned only by native_cross_process_mcp_roundtrip"]
    fn native_server_child_entry() {
        use std::time::Instant;

        let endpoint = std::env::var("TASK_VIPC_FIXTURE_ENDPOINT").expect("child endpoint");
        let ready = std::path::PathBuf::from(
            std::env::var("TASK_VIPC_FIXTURE_READY_FILE").expect("ready path"),
        );
        let stop = std::path::PathBuf::from(
            std::env::var("TASK_VIPC_FIXTURE_STOP_FILE").expect("stop path"),
        );
        let (mut server, _, active, _) = start_at(endpoint);
        // The server has synchronously bound, so this is an honest ready signal.
        std::fs::write(&ready, b"ready").expect("child ready marker");
        let deadline = Instant::now() + Duration::from_secs(15);
        while !stop.exists() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(20));
        }
        active.store(false, Ordering::Release);
        server.shutdown().expect("clean native listener shutdown");
        assert!(stop.exists(), "parent never signalled shutdown");
    }

    struct ChildGuard(std::process::Child);
    impl Drop for ChildGuard {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }

    #[tokio::test]
    async fn native_cross_process_mcp_roundtrip() {
        use std::process::{Command, Stdio};
        use std::time::Instant;
        let suffix = format!(
            "{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed),
        );
        let endpoint = format!("task-vipc-separate-process-{suffix}");
        let scratch = std::env::temp_dir().join(format!("task-vipc-crossproc-{suffix}"));
        std::fs::create_dir(&scratch).expect("unique scratch dir");
        let ready = scratch.join("ready");
        let stop = scratch.join("stop");
        let child = Command::new(std::env::current_exe().expect("test executable"))
            .arg("--ignored")
            .arg("--exact")
            .arg("cross_layer_tests::native_server_child_entry")
            .arg("--nocapture")
            .env("TASK_VIPC_FIXTURE_ENDPOINT", &endpoint)
            .env("TASK_VIPC_FIXTURE_READY_FILE", &ready)
            .env("TASK_VIPC_FIXTURE_STOP_FILE", &stop)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("launch separate fixture server process");
        let mut child = ChildGuard(child);
        let deadline = Instant::now() + Duration::from_secs(8);
        while !ready.exists() && Instant::now() < deadline {
            if let Some(code) = child.0.try_wait().expect("child liveness") {
                panic!("separate native fixture process exited before binding: {code}");
            }
            std::thread::sleep(Duration::from_millis(15));
        }
        assert!(
            ready.exists(),
            "separate native fixture process never bound"
        );
        let client = client(endpoint, "a".repeat(64));
        let status = client.execute("status", json!({})).await.unwrap();
        assert_eq!(status["ready"], true);
        let response = client
            .execute("findProcesses", json!({"query":"fixture"}))
            .await
            .unwrap();
        assert_eq!(response["rows"][0]["creationTicks"], "13371337133713371337",);
        client.close().await;
        std::fs::write(&stop, b"stop").expect("request child stop");
        let exit_deadline = Instant::now() + Duration::from_secs(5);
        loop {
            if let Some(code) = child.0.try_wait().expect("check child exit") {
                assert!(code.success(), "separate server exited with {code}");
                break;
            }
            assert!(
                Instant::now() < exit_deadline,
                "separate server failed to shut down within bounded deadline",
            );
            std::thread::sleep(Duration::from_millis(20));
        }
        let _ = std::fs::remove_file(&ready);
        let _ = std::fs::remove_file(&stop);
        let _ = std::fs::remove_dir(&scratch);
    }
}
