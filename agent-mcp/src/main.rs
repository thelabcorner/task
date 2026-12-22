//! Task MCP stdio sidecar. No independent process enumeration or native OS mutations.
//! Task's opt-in native bridge is the exclusive data and permission authority.
#[cfg(not(windows))]
compile_error!("task-mcp is currently supported on Windows only.");

#[cfg(feature = "vectoripc")]
mod vector_ipc_client;
#[cfg(feature = "vectoripc")]
mod vector_ipc_native_link;

use rmcp::{handler::server::wrapper::Parameters, model::CallToolResult, schemars, tool, tool_router, ServiceExt, transport::stdio};
use serde::{Deserialize, Serialize};
use serde_json::{json,Value};
use tokio::{io::{AsyncReadExt,AsyncWriteExt}, net::windows::named_pipe::ClientOptions};

#[derive(Debug,Clone,Default,Deserialize,schemars::JsonSchema,Serialize)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
struct ProcessQuery {
    /// Case-insensitive process name substring or PID substring. Maximum 128 characters.
    #[serde(default)]
    query: String,
    /// cpu_desc, memory_desc, name_asc, pid_asc
    #[serde(default)]
    sort: Sort,
    /// Defaults to 25, maximum 100.
    limit: Option<usize>,
    /// Exact continuation token from the previous result. Invalid after a new sampler generation.
    cursor: Option<String>,
    /// Minimum ready CPU percentage (0-100). Unready process samples never match.
    min_cpu: Option<f32>,
    /// Minimum private working-set bytes.
    min_memory_bytes: Option<u64>,
}

#[derive(Debug,Clone,Copy,Default,Deserialize,schemars::JsonSchema,Serialize)]
#[serde(rename_all="snake_case")]
enum Sort {#[default] CpuDesc,MemoryDesc,NameAsc,PidAsc}

#[derive(Debug,Clone,Deserialize,schemars::JsonSchema,Serialize)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
struct InspectProcess {
    /// Exact live process ID, including PID 0 (Windows System Idle pseudo-process). Not a substring.
    pid: u32,
    /// Preserve decimal text from task_find_processes.creationTicks. Optional
    /// for first-party discovery, strongly recommended for follow-up inspection.
    expected_creation_ticks: Option<String>,
}

#[derive(Debug,Clone,Copy,Deserialize,schemars::JsonSchema,Serialize)]
#[serde(rename_all="snake_case")]
enum TaskView {
    Processes,Performance,Recorder,Ports,Hardware,Devices,Startup,Services,Settings,
}
#[derive(Debug,Clone,Deserialize,schemars::JsonSchema,Serialize)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
struct OpenView { view: TaskView }
#[derive(Debug,Clone,Deserialize,schemars::JsonSchema,Serialize)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
struct FocusProcess {
    /// Exact live PID greater than 4, from task_find_processes.
    pid:u32,
    /// Required decimal creationTicks string; never pass a JavaScript number.
    creation_ticks:String,
}
#[derive(Debug,Clone,Deserialize,schemars::JsonSchema,Serialize)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
struct PriorityChange {
    pid:u32,
    creation_ticks:String,
    expected_class:String,
    next_class:String,
}
#[derive(Debug,Clone,Default,Deserialize,schemars::JsonSchema,Serialize)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
struct DiagnosticQuery {
    /// Optional search, max 128 bytes.
    #[serde(default)]
    query:String,
    /// Offset into the current matching snapshot.
    #[serde(default)]
    offset:usize,
    /// Default 25, maximum 50 rows per source.
    limit:Option<usize>,
}
#[derive(Debug,Clone,Deserialize,schemars::JsonSchema,Serialize)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
struct AffinityChange {
    pid:u32,
    creation_ticks:String,
    expected_mask:String,
    next_mask:String,
}
#[derive(Debug,Clone,Deserialize,schemars::JsonSchema,Serialize)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
struct EfficiencyChange {
    pid:u32,
    creation_ticks:String,
    expected_priority_class:String,
    expected_control_mask:u32,
    expected_state_mask:u32,
    target_priority_class:String,
    target_control_mask:u32,
    target_state_mask:u32,
}
#[derive(Debug,Clone,Default,Deserialize,schemars::JsonSchema,Serialize)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
struct UiStatusQuery {
    /// The requestId returned by task_open_view. Omit for latest request.
    request_id:Option<u64>,
}

#[derive(Debug,Clone,Default,Deserialize,schemars::JsonSchema,Serialize)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
struct RecentHistoryQuery {
    /// Only frames newer than this native sequence. Omit for most recent frames.
    since_sequence: Option<u64>,
    /// Maximum 40 frames per request (default 12).
    limit: Option<usize>,
    /// Number of historical CPU leaders per frame; 1-5, default 3.
    top_n: Option<usize>,
}

#[derive(Clone)]
struct TaskServer {
    pipe: Option<String>,
    token: Option<String>,
    #[cfg(feature = "vectoripc")]
    client: Option<std::sync::Arc<tokio::sync::Mutex<vector_ipc_client::VectorIpcClient>>>,
}

fn result_ok(data: Value) -> CallToolResult {
    CallToolResult::structured(data)
}
fn result_error(code: &str, message: &str, retryable: bool) -> CallToolResult {
    CallToolResult::structured_error(json!({
        "ok":false,"error":{"code":code,"message":message,"retryable":retryable}
    }))
}

impl TaskServer {
    async fn execute(&self, method: &str, params: Value) -> CallToolResult {
        let mutation = matches!(method, "terminateProcess" | "setProcessPriority" | "setProcessAffinity" | "setProcessEfficiencyMode");
        #[cfg(feature = "vectoripc")]
        if let Some(slot) = &self.client {
            let Ok(mut client) = slot.try_lock() else {
                return result_error("SOURCE_BUSY", "Another Task MCP operation is in progress.", true);
            };
            // Replace only for a new invocation, never replay a delivered action.
            if client.is_poisoned() {
                client.close().await;
                match client.replacement(vector_ipc_native_link::NativeLinkFactory) {
                    Ok(replacement) => *client = replacement,
                    Err(error) => return result_error(error.code(), error.message(), error.retryable()),
                }
            }
            return match client.execute(method, params).await {
                Ok(data) => result_ok(data),
                Err(vector_ipc_client::ExecuteError::Application(error)) =>
                    CallToolResult::structured_error(error),
                Err(vector_ipc_client::ExecuteError::Call(error)) => {
                    if mutation {
                        result_error(error.code(), "Task could not verify this process-management outcome. Inspect the target before issuing another action.", false)
                    } else {
                        result_error(error.code(), error.message(), error.retryable())
                    }
                },
                Err(vector_ipc_client::ExecuteError::UnsupportedMethod(_)) =>
                    result_error("NOT_CONFIGURED", "Method is not available over VectorIPC.", false),
            };
        }
        let (Some(pipe),Some(token))=(&self.pipe,&self.token) else {
            return result_error("NOT_CONFIGURED","Provide TASK_MCP_PIPE and TASK_MCP_TOKEN from Task Settings > Agent access.",false);
        };
        let request=json!({"version":1,"token":token,"method":method,"params":params});
        let Ok(data)=serde_json::to_vec(&request) else {
            return result_error("ENCODE_ERROR","Could not encode request.",false);
        };
        if data.len() > 12_288 {
            return result_error("REQUEST_TOO_LARGE","Request exceeds Task's 12 KiB limit.",false);
        }
        let result=tokio::time::timeout(std::time::Duration::from_secs(6),async {
            // Task keeps one bounded pipe instance at a time. A fast follow-up
            // can race the disconnect/rebind boundary; retry ONLY attach, not
            // an action that might already have reached Task.
            let mut attempts=0u8;
            let mut stream=loop {
                match ClientOptions::new().open(pipe) {
                    Ok(value) => break value,
                    Err(err) if matches!(err.raw_os_error(),Some(231)|Some(2)) => {
                        if attempts >= 6 {return Err(err);}
                        attempts+=1;
                        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
                    }
                    Err(err) => return Err(err),
                }
            };
            stream.write_all(&(data.len() as u32).to_le_bytes()).await?;
            stream.write_all(&data).await?;
            stream.flush().await?;
            let mut prefix=[0u8;4];
            stream.read_exact(&mut prefix).await?;
            let size=u32::from_le_bytes(prefix) as usize;
            if size==0 || size>131_072 {
                return Err(std::io::Error::new(std::io::ErrorKind::InvalidData,"Invalid Task response size"));
            }
            let mut body=vec![0u8;size];
            stream.read_exact(&mut body).await?;
            Ok::<_,std::io::Error>(body)
        }).await;
        match result {
            Ok(Ok(bytes)) => match serde_json::from_slice::<Value>(&bytes) {
                Ok(response) if response.get("ok")==Some(&Value::Bool(true)) =>
                    result_ok(response.get("data").cloned().unwrap_or(Value::Null)),
                Ok(response) =>
                    CallToolResult::structured_error(response),
                Err(_) => result_error("BAD_RESPONSE","Task returned invalid JSON. Inspect the target before repeating a process-management action.",!mutation),
            },
            Ok(Err(_)) => result_error("TASK_UNAVAILABLE","Cannot communicate with Task; verify access is enabled. Inspect the target before repeating a process-management action.",!mutation),
            Err(_) => result_error("TIMEOUT","Task did not respond within six seconds; inspect current state before retrying.",!mutation),
        }
    }
}

#[tool_router(server_handler)]
impl TaskServer {
    #[tool(description="Read Task's currently published native sampler status, source timestamp, freshness, CPU/RAM totals and process count. Does not trigger collection. Read-only.")]
    async fn task_status(&self) -> CallToolResult {
        self.execute("status",json!({})).await
    }

    #[tool(description="Search Task's EXISTING native Windows process snapshot. Bounded to 100 rows per call with snapshot-anchored cursor; exact FILETIME creationTicks are string values. Historical recordings and terminated processes are not included. Read-only.")]
    async fn task_find_processes(&self,Parameters(query): Parameters<ProcessQuery>) -> CallToolResult {
        self.execute("findProcesses",serde_json::to_value(query).unwrap_or(Value::Null)).await
    }

    #[tool(description="Inspect one process from Task's EXISTING latest immutable native snapshot. Exact PID lookup; supply expectedCreationTicks from a previous Task result to reject recycled PIDs. Includes native metadata, memory, threads, handles, cycle CPU and I/O when available. Does not open a process handle. Read-only.")]
    async fn task_inspect_process(&self,Parameters(query): Parameters<InspectProcess>) -> CallToolResult {
        self.execute("inspectProcess",serde_json::to_value(query).unwrap_or(Value::Null)).await
    }

    #[tool(description="Read up to 40 already-retained in-memory Flight Recorder frames (about five minutes of history when sampling is active), including CPU/RAM/I-O summaries, up to five historical CPU leaders, evidence timestamps and recorder backpressure/gap diagnostics. Recorded PIDs are not live action targets. No archive disk scan. Read-only.")]
    async fn task_recent_history(&self, Parameters(query): Parameters<RecentHistoryQuery>) -> CallToolResult {
        self.execute("recentHistory",serde_json::to_value(query).unwrap_or(Value::Null)).await
    }

    #[tool(description="Request Task's existing desktop UI navigate to a named workspace. Never modifies Windows processes or services. Returns PENDING; call task_ui_status(requestId) to verify actual frontend acknowledgment. Requires a running Task GUI and enabled agent access.")]
    async fn task_open_view(&self, Parameters(query): Parameters<OpenView>) -> CallToolResult {
        self.execute("openView",serde_json::to_value(query).unwrap_or(Value::Null)).await
    }

    #[tool(description="Open Task's Processes workspace and focus the exact currently running process instance (PID plus decimal creationTicks) in its existing inspector. Does not change or terminate processes. Returns PENDING; task_ui_status confirms or reports failure. Requires a live desktop renderer.")]
    async fn task_focus_process(&self,Parameters(query):Parameters<FocusProcess>) -> CallToolResult {
        self.execute("focusProcess",serde_json::to_value(query).unwrap_or(Value::Null)).await
    }

    #[tool(description="Check if Task's desktop renderer acknowledged committing a previous task_open_view request. Returns pending/confirmed/idle and exact requestId. An unknown or superseded request returns a typed error. Read-only.")]
    async fn task_ui_status(&self, Parameters(query): Parameters<UiStatusQuery>) -> CallToolResult {
        self.execute("uiStatus",serde_json::to_value(query).unwrap_or(Value::Null)).await
    }

    #[tool(description="Request termination of one exact process instance. Requires process-management access in Task. Returns termination_requested, not proof of exit.")]
    async fn task_terminate_process(&self, Parameters(query): Parameters<FocusProcess>) -> CallToolResult {
        self.execute("terminateProcess",serde_json::to_value(query).unwrap_or(Value::Null)).await
    }

    #[tool(description="Read current priority class for the exact PID and creationTicks.")]
    async fn task_get_process_priority(&self, Parameters(query): Parameters<FocusProcess>) -> CallToolResult {
        self.execute("getProcessPriority",serde_json::to_value(query).unwrap_or(Value::Null)).await
    }

    #[tool(description="Change the exact process priority using the previously observed class. Requires process-management access. Realtime is unavailable.")]
    async fn task_set_process_priority(&self, Parameters(query): Parameters<PriorityChange>) -> CallToolResult {
        self.execute("setProcessPriority",serde_json::to_value(query).unwrap_or(Value::Null)).await
    }

    #[tool(description="Read the exact process affinity and allowed system mask.")]
    async fn task_get_process_affinity(&self, Parameters(query): Parameters<FocusProcess>) -> CallToolResult {
        self.execute("getProcessAffinity",serde_json::to_value(query).unwrap_or(Value::Null)).await
    }

    #[tool(description="Set the exact process affinity using the previous mask. Requires process-management access.")]
    async fn task_set_process_affinity(&self, Parameters(query): Parameters<AffinityChange>) -> CallToolResult {
        self.execute("setProcessAffinity",serde_json::to_value(query).unwrap_or(Value::Null)).await
    }

    #[tool(description="Read the exact process efficiency mode and full Windows policy masks.")]
    async fn task_get_process_efficiency_mode(&self, Parameters(query): Parameters<FocusProcess>) -> CallToolResult {
        self.execute("getProcessEfficiencyMode",serde_json::to_value(query).unwrap_or(Value::Null)).await
    }

    #[tool(description="Apply an explicitly specified efficiency policy using the observed priority and full masks. Requires process-management access.")]
    async fn task_set_process_efficiency_mode(&self, Parameters(query): Parameters<EfficiencyChange>) -> CallToolResult {
        self.execute("setProcessEfficiencyMode",serde_json::to_value(query).unwrap_or(Value::Null)).await
    }

    #[tool(description="Find local listening ports from the existing Port Garden census. Filter by PID, port or binding. Read-only.")]
    async fn task_find_ports(&self, Parameters(query): Parameters<DiagnosticQuery>) -> CallToolResult {
        self.execute("findPorts",serde_json::to_value(query).unwrap_or(Value::Null)).await
    }

    #[tool(description="Read existing hardware sensors and NVIDIA GPU telemetry with source status. Read-only.")]
    async fn task_get_hardware(&self, Parameters(query): Parameters<DiagnosticQuery>) -> CallToolResult {
        self.execute("getHardware",serde_json::to_value(query).unwrap_or(Value::Null)).await
    }

    #[tool(description="Search Windows service inventory with owning PID and start mode. Read-only.")]
    async fn task_get_services(&self, Parameters(query): Parameters<DiagnosticQuery>) -> CallToolResult {
        self.execute("getServices",serde_json::to_value(query).unwrap_or(Value::Null)).await
    }

    #[tool(description="Search Windows startup inventory with enabled status and source kind. Read-only.")]
    async fn task_get_startup_entries(&self, Parameters(query): Parameters<DiagnosticQuery>) -> CallToolResult {
        self.execute("getStartupEntries",serde_json::to_value(query).unwrap_or(Value::Null)).await
    }
}

#[tokio::main]
async fn main() -> Result<(),Box<dyn std::error::Error>> {
    // Never put diagnostics or session credentials on stdout (reserved for MCP).
    let transport=std::env::var("TASK_MCP_TRANSPORT").ok();
    #[cfg(feature = "vectoripc")]
    let vipc_client={
        if transport.as_deref()==Some("vectoripc") {
            vector_ipc_client::ClientConfig::from_env_with(|key|std::env::var(key).ok())
                .ok()
                .and_then(|config| vector_ipc_client::VectorIpcClient::new(config, vector_ipc_native_link::NativeLinkFactory).ok())
                .map(|client| std::sync::Arc::new(tokio::sync::Mutex::new(client)))
        } else { None }
    };
    let server=TaskServer {
        // Legacy pipe is accepted only under legacy selection. In
        // vectoripc mode (or with the feature off) it stays None so
        // execute() fails NOT_CONFIGURED instead of falling back.
        pipe:if matches!(transport.as_deref(),None|Some("legacy")) {
            std::env::var("TASK_MCP_PIPE").ok().filter(|s|s.starts_with(r"\\.\pipe\task-agent-") && s.len()<150)
        } else { None },
        token:std::env::var("TASK_MCP_TOKEN").ok().filter(|s|s.len()==64 && s.bytes().all(|b|b.is_ascii_hexdigit())),
        #[cfg(feature = "vectoripc")]
        client:vipc_client,
    };
    #[cfg(feature = "vectoripc")]
    let vipc_close_handle=server.client.clone();
    let service=server.serve(stdio()).await?;
    service.waiting().await?;
    #[cfg(feature = "vectoripc")]
    if let Some(client)=&vipc_close_handle { client.lock().await.close().await; }
    Ok(())
}
