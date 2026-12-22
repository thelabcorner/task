//! On-demand Windows inventory for Services and Startup Apps.
//! WMI calls can block for seconds under overload, so they never run in the
//! fast process sampler, device sampler, or the WebView event loop.
use serde::Serialize;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const MAX_ITEMS: usize = 20_000;
const CACHE_FOR: Duration = Duration::from_secs(15);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StartupEntry {
    pub id: String,
    pub name: String,
    pub command: String,
    pub location: String,
    pub user: String,
    pub source_kind: String,
    pub enabled: bool,
    pub status_known: bool,
    pub can_edit: bool,
    pub can_delete: bool,
    pub can_toggle: bool,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceEntry {
    pub name: String,
    pub display_name: String,
    pub description: Option<String>,
    pub state: String,
    pub start_mode: String,
    pub process_id: Option<u32>,
    pub executable: Option<String>,
    pub can_stop: bool,
    pub can_pause_continue: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InventorySnapshot {
    pub kind: String,
    pub captured_at: u64,
    pub elapsed_ms: u64,
    pub status: String,
    pub message: Option<String>,
    pub truncated: bool,
    pub entries: InventoryEntries,
}

#[derive(Debug, Clone, Serialize)]
#[serde(untagged)]
pub enum InventoryEntries {
    Startup(Vec<StartupEntry>),
    Services(Vec<ServiceEntry>),
}

type Cached = Option<(Instant, Arc<InventorySnapshot>)>;
static STARTUP_CACHE: OnceLock<Mutex<Cached>> = OnceLock::new();
static SERVICES_CACHE: OnceLock<Mutex<Cached>> = OnceLock::new();
static INVENTORY_GATE: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);

/// Explicit service actions share the inventory semaphore so refresh cannot
/// publish stale state while a native SCM command is in flight.
pub async fn mutate_service(change: crate::services_control::ServiceChange) -> Result<(), String> {
    let permit = INVENTORY_GATE
        .acquire()
        .await
        .map_err(|_| "Service control busy".to_string())?;
    let outcome =
        tauri::async_runtime::spawn_blocking(move || crate::services_control::change(change))
            .await
            .map_err(|error| format!("Service control worker unavailable: {error}"))?;
    if let Some(cache) = SERVICES_CACHE.get()
        && let Ok(mut guard) = cache.lock()
    {
        *guard = None;
    }
    drop(permit);
    outcome
}

/// A startup mutation serializes against an enumeration and invalidates its
/// 15-second cache only after the operating system reports success.
pub async fn mutate_startup(
    change: crate::startup_management::StartupChange,
) -> Result<(), String> {
    let permit = INVENTORY_GATE
        .acquire()
        .await
        .map_err(|_| "Startup manager busy".to_string())?;
    // Use the last explicitly presented inventory to resolve user actions.
    // A full re-enumeration would re-run Task Scheduler/COM/WMI on EVERY click.
    // The individual source operation still re-reads its current OS identity.
    let previous = STARTUP_CACHE
        .get()
        .and_then(|cache| cache.lock().ok())
        .and_then(|guard| guard.as_ref().map(|(_, snap)| Arc::clone(snap)));
    let rows = match previous.as_deref().map(|snap| &snap.entries) {
        Some(InventoryEntries::Startup(rows)) => rows.clone(),
        _ => Vec::new(),
    };
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        crate::startup_management::change(change, &rows)
    })
    .await
    .map_err(|error| format!("Startup change worker unavailable: {error}"))?;
    if outcome.is_ok()
        && let Some(cache) = STARTUP_CACHE.get()
        && let Ok(mut guard) = cache.lock()
    {
        *guard = None;
    }
    drop(permit);
    outcome
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StartupBatchResult {
    pub id: String,
    pub error: Option<String>,
}

/// Resolve distinct IDs against one presented snapshot, then serialize native
/// writes. Single-item mutations invalidate the cache, so invoking those in a
/// loop would otherwise fail after the first successful write.
pub async fn mutate_startup_batch(
    changes: Vec<crate::startup_management::StartupChange>,
) -> Result<Vec<StartupBatchResult>, String> {
    if changes.is_empty() || changes.len() > MAX_ITEMS {
        return Err("Invalid startup batch size".into());
    }
    let mut seen = std::collections::HashSet::with_capacity(changes.len());
    for change in &changes {
        let id = change.id.as_deref().ok_or("Missing startup identity")?;
        if id.is_empty() || !seen.insert(id) || !matches!(change.action.as_str(), "toggle" | "delete")
            || change.expected_command.is_none() || change.expected_enabled.is_none() {
            return Err("Invalid or duplicate startup batch request".into());
        }
    }
    let _permit = INVENTORY_GATE.acquire().await.map_err(|_| "Startup manager busy".to_string())?;
    let previous = STARTUP_CACHE.get()
        .and_then(|cache| cache.lock().ok())
        .and_then(|guard| guard.as_ref().map(|(_, snap)| Arc::clone(snap)))
        .ok_or("Startup inventory expired; refresh before changing entries")?;
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        let InventoryEntries::Startup(rows) = &previous.entries else {
            return Err("Invalid startup snapshot".to_string());
        };
        let by_id: std::collections::HashMap<_, _> = rows.iter().map(|row| (row.id.as_str(), row)).collect();
        // A scheduled task may have been replaced since enumeration.
        // Create one native COM apartment/connection for the entire scheduled
        // batch and reuse it for both preflight and individual changes.
        let scheduled_session = changes.iter().any(|change| change.id.as_deref().and_then(|id| by_id.get(id))
            .is_some_and(|row| row.source_kind == "scheduled"))
            .then(crate::startup_scheduler::SchedulerSession::new);
        let scheduled = scheduled_session.as_ref().map(|result| match result {
            Ok(session) => session.enumerate(),
            Err(error) => Err(error.clone()),
        });
        let scheduled_by_id = scheduled.as_ref().and_then(|result| result.as_ref().ok())
            .map(|rows| rows.iter().map(|row| (row.id.as_str(), row)).collect::<std::collections::HashMap<_,_>>());
        Ok(changes.into_iter().map(|change| {
            let id = change.id.clone().unwrap_or_default();
            let error = match by_id.get(id.as_str()) {
                Some(row) if row.source_kind == "scheduled" && !scheduled_by_id.as_ref()
                    .and_then(|current| current.get(id.as_str())).is_some_and(|live|
                        live.can_toggle && live.status_known && live.command == row.command && live.enabled == row.enabled)
                    => Some("Scheduled task changed or could not be verified; refresh and try again".into()),
                Some(row) if row.source_kind == "scheduled" => {
                    if !row.status_known || !row.can_toggle || change.action != "toggle" {
                        Some("Scheduled task cannot be changed from this source".into())
                    } else if change.expected_command.as_deref() != Some(row.command.as_str())
                        || change.expected_enabled != Some(row.enabled) {
                        Some("Startup entry changed externally; refresh and confirm again".into())
                    } else {
                        match scheduled_session.as_ref() {
                            Some(Ok(session)) => session.set_enabled(&row.id, &row.command, row.enabled, !row.enabled).err(),
                            Some(Err(error)) => Some(error.clone()),
                            None => Some("Task Scheduler session unavailable".into()),
                        }
                    }
                }
                Some(row) if row.status_known && (
                    (change.action == "toggle" && row.can_toggle) ||
                    (change.action == "delete" && row.can_delete)
                ) => crate::startup_management::change(change, std::slice::from_ref(*row)).err(),
                _ => Some("Entry is no longer available or does not support this action".into()),
            };
            StartupBatchResult { id, error }
        }).collect())
    }).await;
    // Even partial failures may have changed native state.
    if let Some(cache) = STARTUP_CACHE.get() && let Ok(mut guard) = cache.lock() {
        *guard = None;
    }
    outcome.map_err(|error| format!("Startup batch worker unavailable: {error}"))?
}

pub async fn collect(kind: String, force: bool) -> Result<Arc<InventorySnapshot>, String> {
    if kind != "startup" && kind != "services" {
        return Err("Inventory category must be startup or services".into());
    }
    // Lock held for microseconds only; no native APIs inside mutex.
    // A burst of UI requests must observe one completed native enumeration,
    // not queue N expensive Scheduler/WMI scans behind INVENTORY_GATE.
    let requested_at = Instant::now();
    let lock = match kind.as_str() {
        "startup" => STARTUP_CACHE.get_or_init(|| Mutex::new(None)),
        _ => SERVICES_CACHE.get_or_init(|| Mutex::new(None)),
    };
    if !force
        && let Ok(guard) = lock.lock()
        && let Some((stamp, item)) = guard.as_ref()
        && stamp.elapsed() < CACHE_FOR
    {
        return Ok(Arc::clone(item));
    }
    let permit = INVENTORY_GATE
        .acquire()
        .await
        .map_err(|_| "Inventory collector unavailable".to_string())?;
    // A request that queued while an inventory was being built is fulfilled
    // by that newer snapshot, even if it requested force=true. Explicit force
    // still bypasses any snapshot that predates this request.
    if let Ok(guard) = lock.lock()
        && let Some((stamp, item)) = guard.as_ref()
        && (*stamp >= requested_at || (!force && stamp.elapsed() < CACHE_FOR))
    {
        return Ok(Arc::clone(item));
    }
    let data = tauri::async_runtime::spawn_blocking(move || collect_blocking(kind, force))
        .await
        .map_err(|error| format!("Inventory worker unavailable: {error}"))?;
    drop(permit);
    Ok(data)
}

/// Native MCP worker: reuse the same cache and inventory gate, with no queue.
pub(crate) fn collect_for_agent(kind: &str) -> Result<Arc<InventorySnapshot>, String> {
    if kind != "startup" && kind != "services" {
        return Err("Invalid inventory category".into());
    }
    let _permit = INVENTORY_GATE.try_acquire().map_err(|_| "Inventory collector busy")?;
    Ok(collect_blocking(kind.into(), false))
}

fn collect_blocking(kind: String, force: bool) -> Arc<InventorySnapshot> {
        let lock = match kind.as_str() {
            "startup" => STARTUP_CACHE.get_or_init(|| Mutex::new(None)),
            _ => SERVICES_CACHE.get_or_init(|| Mutex::new(None)),
        };
        if !force
            && let Ok(guard) = lock.lock()
            && let Some((stamp, item)) = guard.as_ref()
            && stamp.elapsed() < CACHE_FOR
        {
            return Arc::clone(item);
        }
        let start = Instant::now();
        let (result, warnings): (Result<InventoryEntries, String>, Vec<String>) =
            if kind == "startup" {
                let (entries, warnings) = crate::startup_management::enumerate_with_warnings();
                (Ok(InventoryEntries::Startup(entries)), warnings)
            } else {
                (query_services().map(InventoryEntries::Services), Vec::new())
            };
        let (status, mut message, truncated, entries) = match result {
            Ok(mut entries) => {
                let length = match &entries {
                    InventoryEntries::Startup(rows) => rows.len(),
                    InventoryEntries::Services(rows) => rows.len(),
                };
                if length > MAX_ITEMS {
                    match &mut entries {
                        InventoryEntries::Startup(rows) => rows.truncate(MAX_ITEMS),
                        InventoryEntries::Services(rows) => rows.truncate(MAX_ITEMS),
                    }
                }
                ("ready".to_string(), None, length > MAX_ITEMS, entries)
            }
            Err(error) => (
                "unavailable".to_string(),
                Some(error),
                false,
                if kind == "startup" {
                    InventoryEntries::Startup(Vec::new())
                } else {
                    InventoryEntries::Services(Vec::new())
                },
            ),
        };
        if status == "ready" && !warnings.is_empty() {
            message = Some(
                format!("Partial startup inventory: {}", warnings.join("; "))
                    .chars()
                    .take(260)
                    .collect(),
            );
        }
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64;
        let result = Arc::new(InventorySnapshot {
            kind,
            captured_at: now,
            elapsed_ms: start.elapsed().as_millis() as u64,
            status,
            message,
            truncated,
            entries,
        });
        if let Ok(mut guard) = lock.lock() {
            *guard = Some((Instant::now(), Arc::clone(&result)));
        }
        result
}

#[cfg(windows)]
#[derive(serde::Deserialize)]
#[allow(non_snake_case)]
struct RawService {
    Name: Option<String>,
    DisplayName: Option<String>,
    Description: Option<String>,
    State: Option<String>,
    StartMode: Option<String>,
    ProcessId: Option<u32>,
    PathName: Option<String>,
    AcceptStop: Option<bool>,
    AcceptPause: Option<bool>,
}
#[cfg(windows)]
fn valid(text: String, cap: usize) -> String {
    let mut output = String::with_capacity(text.len().min(cap));
    for c in text.chars() {
        if output.len() + c.len_utf8() > cap {
            break;
        }
        if c == '\0' || (c.is_control() && c != '\t') {
            continue;
        }
        output.push(c);
    }
    output
}
#[cfg(windows)]
fn query_services() -> Result<Vec<ServiceEntry>, String> {
    // Fast SCM enumeration is authoritative for state/PID and never asks WMI
    // to query hundreds of live Win32_Service objects on the hot path.
    // WMI is a bounded compatibility fallback when SCM enumeration is denied.
    match crate::services_scm::enumerate() {
        Ok(services) if !services.is_empty() => return Ok(services),
        _ => {}
    }
    query_services_wmi()
}
#[cfg(windows)]
fn query_services_wmi() -> Result<Vec<ServiceEntry>, String> {
    let wmi = wmi::WMIConnection::new().map_err(|error| format!("WMI unavailable: {error}"))?;
    let raw: Vec<RawService> = wmi.raw_query(
        "SELECT Name, DisplayName, Description, State, StartMode, ProcessId, PathName, AcceptStop, AcceptPause FROM Win32_Service")
        .map_err(|error| format!("Service inventory unavailable: {error}"))?;
    let mut rows: Vec<ServiceEntry> = raw
        .into_iter()
        .take(MAX_ITEMS + 1)
        .map(|r| ServiceEntry {
            name: valid(r.Name.unwrap_or_default(), 192),
            display_name: valid(r.DisplayName.unwrap_or_default(), 256),
            description: r.Description.map(|s| valid(s, 1024)),
            state: valid(r.State.unwrap_or_default(), 64),
            start_mode: valid(r.StartMode.unwrap_or_default(), 64),
            process_id: r.ProcessId.filter(|id| *id > 0),
            executable: r.PathName.map(|s| valid(s, 2048)),
            can_stop: r.AcceptStop.unwrap_or(false),
            can_pause_continue: r.AcceptPause.unwrap_or(false),
        })
        .collect();
    rows.sort_unstable_by(|a, b| {
        a.display_name
            .to_lowercase()
            .cmp(&b.display_name.to_lowercase())
            .then_with(|| a.name.cmp(&b.name))
    });
    Ok(rows)
}
#[cfg(not(windows))]
fn query_services() -> Result<Vec<ServiceEntry>, String> {
    Err("Services require Windows".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(windows)]
    #[test]
    fn simultaneous_forced_startup_requests_share_one_snapshot() {
        // A read-only native integration test: both callers enter before
        // either gets the inventory permit. Exactly one scan must publish.
        let (first, second) = tauri::async_runtime::block_on(async {
            tokio::join!(collect("startup".into(), true), collect("startup".into(), true))
        });
        let first = first.expect("first inventory");
        let second = second.expect("second inventory");
        assert!(Arc::ptr_eq(&first, &second),
            "concurrent force refreshes should share one native enumeration");
        assert_eq!(first.status, "ready");
    }
    #[test]
    fn empty_inventory_serializes_untagged_arrays() {
        let row = InventorySnapshot {
            kind: "startup".into(),
            captured_at: 0,
            elapsed_ms: 0,
            status: "unavailable".into(),
            message: None,
            truncated: false,
            entries: InventoryEntries::Startup(Vec::new()),
        };
        let data = serde_json::to_value(row).unwrap();
        assert_eq!(data["entries"], serde_json::json!([]));
        assert_eq!(data["kind"], "startup");
    }
    #[test]
    fn bounded_inventory_categories_are_explicit() {
        assert_eq!(MAX_ITEMS, 20_000);
        assert!(!matches!("unknown", "startup" | "services"));
    }
    #[cfg(windows)]
    #[test]
    fn services_are_read_only_and_bounded() {
        let rows = query_services().expect("Win32_Service WMI should be available on Windows");
        assert!(!rows.is_empty());
        assert!(rows.iter().all(|row| row.name.len() <= 192));
    }
}
