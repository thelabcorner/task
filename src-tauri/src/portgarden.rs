//! Task networking uses Windows IP Helper as its low-overhead live source.
//! Port Garden (MIT, ../resources/portgarden-fast.ps1) supplies the companion
//! completeness oracle and the bounded loopback HTML identification contract.
//! No HTTP, PowerShell or IP Helper work is performed by the process sampler.
use serde::Serialize;
use std::{
    collections::HashMap,
    io::{Read, Write},
    net::{Ipv4Addr, SocketAddr, SocketAddrV4, TcpStream},
    sync::{
        Arc, RwLock, Weak,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

const PERIOD: Duration = Duration::from_secs(9);
const HTTP_TIMEOUT: Duration = Duration::from_millis(200);
const HTTP_BUDGET: usize = 8;
const MAX_LISTENERS: usize = 12_000;
const MAX_HTTP_BODY: usize = 16 * 1024;
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpInfo {
    pub state: String, // html, http, no-response, not-checked.
    pub url: String,
    pub status: Option<u16>,
    pub content_type: Option<String>,
    pub title: Option<String>,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PortRow {
    pub pid: u32,
    pub port: u16,
    pub started_at: Option<u64>,
    pub bindings: Vec<String>,
    pub http: Option<HttpInfo>,
}
#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PortSnapshot {
    pub sequence: u64,
    pub content_sequence: u64,
    pub captured_at: u64,
    pub duration_ms: u64,
    pub entries: Arc<Vec<PortRow>>,
    pub error: Option<String>,
}

/// Acknowledged immutable census content, with independently refreshed
/// acquisition metadata. Older callers can continue using the full snapshot.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PortUpdate {
    sequence: u64,
    content_sequence: u64,
    captured_at: u64,
    duration_ms: u64,
    entries: Option<Arc<Vec<PortRow>>>,
    error: Option<String>,
}
impl PortSnapshot {
    fn reuse_content(&mut self, previous: &Self) {
        if previous.content_sequence != 0 && self.entries == previous.entries {
            self.content_sequence = previous.content_sequence;
            self.entries = Arc::clone(&previous.entries);
        } else {
            self.content_sequence = self.sequence;
        }
    }
    fn update(&self, known_content: u64) -> PortUpdate {
        PortUpdate {
            sequence: self.sequence, content_sequence: self.content_sequence,
            captured_at: self.captured_at, duration_ms: self.duration_ms,
            entries: (known_content == 0 || known_content != self.content_sequence).then(|| Arc::clone(&self.entries)),
            error: self.error.clone(),
        }
    }
}

pub struct PortMonitor {
    latest: Arc<RwLock<Arc<PortSnapshot>>>,
    started: AtomicBool,
    last_demand: Arc<AtomicU64>,
}
impl PortMonitor {
    pub fn start() -> Self {
        Self {
            latest: Arc::new(RwLock::new(Arc::new(PortSnapshot::default()))),
            started: AtomicBool::new(false),
            last_demand: Arc::new(AtomicU64::new(0)),
        }
    }
    pub fn local_service_url(
        &self,
        pid: u32,
        started_at: u64,
        port: u16,
    ) -> Result<String, String> {
        let latest = self.latest.read().map_err(|_| "Port data unavailable")?;
        let row = latest
            .entries
            .iter()
            .find(|entry| {
                entry.pid == pid && entry.port == port && entry.started_at == Some(started_at)
            })
            .ok_or("Listener identity no longer matches the port census")?;
        let identity = row
            .http
            .as_ref()
            .filter(|http| matches!(http.state.as_str(), "html" | "http"))
            .ok_or("This listener has no verified local HTTP endpoint")?;
        let url = identity.url.clone();
        drop(latest);
        let ticks = crate::process_control::creation_ticks(pid)?;
        #[cfg(windows)]
        if crate::process_control::filetime_unix_seconds(ticks) != started_at {
            return Err("Process was replaced after port enumeration".into());
        }
        #[cfg(not(windows))]
        let _ = ticks;
        Ok(url)
    }
    pub fn since(&self, sequence: u64) -> Result<Option<Arc<PortSnapshot>>, String> {
        self.last_demand.store(now_ms(), Ordering::Release);
        self.start_when_requested();
        let current = self.latest.read().map_err(|_| "Port monitor unavailable")?;
        Ok((current.sequence > 0 && current.sequence != sequence).then(|| Arc::clone(&current)))
    }
    pub fn update_since(&self, sequence: u64, known_content: u64) -> Result<Option<PortUpdate>, String> {
        Ok(self.since(sequence)?.map(|snapshot| snapshot.update(known_content)))
    }
    fn start_when_requested(&self) {
        if self
            .started
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Relaxed)
            .is_ok()
        {
            let weak = Arc::downgrade(&self.latest);
            let last_demand = Arc::clone(&self.last_demand);
            let _ = thread::Builder::new()
                .name("task-port-census".into())
                .spawn(move || scan_loop(weak, last_demand));
        }
    }
}
// Strictly accept a canonical loopback origin with a numeric TCP port.
// Prefix/suffix-only validation would mistakenly accept a userinfo host such
// as http://127.0.0.1:5173@external.example/, opening a non-loopback page.
fn validate_local_url(url: &str) -> Result<(), String> {
    let invalid = || "Only canonical loopback HTTP URLs can be opened".to_string();
    if url.len() > 64 {
        return Err(invalid());
    }
    let port = url
        .strip_prefix("http://127.0.0.1:")
        .or_else(|| url.strip_prefix("http://[::1]:"))
        .and_then(|rest| rest.strip_suffix('/'))
        .ok_or_else(invalid)?;
    if port.is_empty() || !port.bytes().all(|byte| byte.is_ascii_digit()) {
        return Err(invalid());
    }
    let number = port.parse::<u16>().map_err(|_| invalid())?;
    if number == 0 || number.to_string() != port {
        return Err(invalid());
    }
    Ok(())
}

#[cfg(windows)]
pub fn open_local_url(url: &str) -> Result<(), String> {
    use windows_sys::Win32::UI::Shell::ShellExecuteW;
    validate_local_url(url)?;
    let action: Vec<u16> = "open".encode_utf16().chain(Some(0)).collect();
    let wide: Vec<u16> = url.encode_utf16().chain(Some(0)).collect();
    let result = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            action.as_ptr(),
            wide.as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            1,
        )
    } as isize;
    if result <= 32 {
        return Err(format!("Windows could not open the local page ({result})"));
    }
    Ok(())
}
#[cfg(not(windows))]
pub fn open_local_url(_url: &str) -> Result<(), String> {
    Err("Requires Windows".into())
}
fn scan_loop(state: Weak<RwLock<Arc<PortSnapshot>>>, last_demand: Arc<AtomicU64>) {
    let mut sequence = 0;
    let mut previous = Arc::new(PortSnapshot::default());
    let mut next_scan = Instant::now();
    let mut cache: HashMap<(u32, u16, Option<u64>), (HttpInfo, Instant)> = HashMap::new();
    while let Some(shared) = state.upgrade() {
        // One dormant background thread is cheap; continuously polling IP
        // Helper while nobody is using port inspection is not. Resume within
        // one second of the next subscribed snapshot request.
        if now_ms().saturating_sub(last_demand.load(Ordering::Acquire)) > 25_000 {
            next_scan = Instant::now();
            drop(shared);
            crate::runtime_activity::wait_for_next(
                Instant::now(),
                Duration::from_secs(1),
                Duration::from_secs(15),
            );
            continue;
        }
        if Instant::now() < next_scan {
            drop(shared);
            crate::runtime_activity::wait_for_next(
                Instant::now(),
                Duration::from_secs(1),
                Duration::from_secs(15),
            );
            continue;
        }
        next_scan = Instant::now() + PERIOD;
        let t = Instant::now();
        let source = enumerate_windows_listeners();
        let mut next = match source {
            Ok(mut entries) => {
                cache.retain(|_, (_, time)| time.elapsed() < Duration::from_secs(90));
                let mut budget = HTTP_BUDGET;
                for row in &mut entries {
                    if !row
                        .bindings
                        .iter()
                        .any(|address| loopback_accessible(address))
                    {
                        continue;
                    }
                    if let Some((identity, _)) = cache.get(&(row.pid, row.port, row.started_at)) {
                        row.http = Some(identity.clone());
                    } else if budget > 0 && candidate_for_http(row.port) {
                        budget -= 1;
                        let identity = identify_loopback_http(
                            row.port,
                            row.bindings
                                .iter()
                                .any(|binding| binding == "127.0.0.1" || binding == "0.0.0.0"),
                        );
                        cache.insert(
                            (row.pid, row.port, row.started_at),
                            (identity.clone(), Instant::now()),
                        );
                        row.http = Some(identity);
                    }
                }
                PortSnapshot {
                    sequence: sequence + 1,
                    content_sequence: 0,
                    captured_at: now_ms(),
                    duration_ms: t.elapsed().as_millis() as u64,
                    entries: Arc::new(entries),
                    error: None,
                }
            }
            Err(err) => PortSnapshot {
                sequence: sequence + 1,
                content_sequence: 0,
                captured_at: now_ms(),
                duration_ms: t.elapsed().as_millis() as u64,
                entries: Arc::new(Vec::new()),
                error: Some(err),
            },
        };
        sequence += 1;
        next.reuse_content(&previous);
        previous = Arc::new(next);
        if let Ok(mut lock) = shared.write() {
            *lock = Arc::clone(&previous);
        }
        drop(shared);
    }
}
fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |time| time.as_millis() as u64)
}
fn loopback_accessible(value: &str) -> bool {
    matches!(value, "127.0.0.1" | "0.0.0.0" | "::" | "::1")
}
fn candidate_for_http(port: u16) -> bool {
    // This is a prioritization heuristic, not a claim that other ports cannot
    // serve HTTP. Every listener is shown, only probes are budgeted.
    !matches!(port, 3306 | 5432 | 5433 | 6379 | 27017 | 27018 | 27019)
        && matches!(port, 80 | 443 | 3000..=3999 | 4200..=4299 | 5000..=5999 |
        7000..=8999 | 9000..=9999 | 10000..=11999 | 1420)
}
fn identify_loopback_http(port: u16, ipv4: bool) -> HttpInfo {
    let mut info = HttpInfo {
        state: "no-response".into(),
        url: if ipv4 {
            format!("http://127.0.0.1:{port}/")
        } else {
            format!("http://[::1]:{port}/")
        },
        status: None,
        content_type: None,
        title: None,
    };
    let endpoint = if ipv4 {
        SocketAddr::V4(SocketAddrV4::new(Ipv4Addr::LOCALHOST, port))
    } else {
        SocketAddr::new(std::net::IpAddr::V6(std::net::Ipv6Addr::LOCALHOST), port)
    };
    let Ok(mut stream) = TcpStream::connect_timeout(&endpoint, HTTP_TIMEOUT) else {
        return info;
    };
    let _ = stream.set_read_timeout(Some(HTTP_TIMEOUT));
    let _ = stream.set_write_timeout(Some(HTTP_TIMEOUT));
    let host = if ipv4 { "127.0.0.1" } else { "[::1]" };
    if stream.write_all(format!("GET / HTTP/1.0\r\nHost: {host}\r\nAccept: text/html,*/*\r\nUser-Agent: Task-PortGarden/0.1\r\nConnection: close\r\n\r\n").as_bytes()).is_err() {
        return info;
    }
    let deadline = Instant::now() + HTTP_TIMEOUT;
    let mut buf = [0u8; 4096];
    let mut data = Vec::with_capacity(4096);
    while data.len() < MAX_HTTP_BODY {
        let remaining_time = deadline.saturating_duration_since(Instant::now());
        if remaining_time.is_zero() {
            break;
        }
        let _ = stream.set_read_timeout(Some(remaining_time));
        let remaining = (MAX_HTTP_BODY - data.len()).min(buf.len());
        match stream.read(&mut buf[..remaining]) {
            Ok(0) | Err(_) => break,
            Ok(n) => data.extend_from_slice(&buf[..n]),
        }
    }
    let text = String::from_utf8_lossy(&data);
    let Some((headers, body)) = text.split_once("\r\n\r\n") else {
        return info;
    };
    let first = headers.lines().next().unwrap_or_default();
    if !first.starts_with("HTTP/") {
        return info;
    }
    info.state = "http".into();
    info.status = first
        .split_whitespace()
        .nth(1)
        .and_then(|status| status.parse().ok());
    for header in headers.lines().skip(1) {
        let Some((key, value)) = header.split_once(':') else {
            continue;
        };
        if key.eq_ignore_ascii_case("content-type") && value.len() < 160 {
            info.content_type = Some(value.trim().to_owned());
        }
    }
    if let Some(start) = body.to_ascii_lowercase().find("<title")
        && let Some(open) = body[start..].find('>')
    {
        let title_start = start + open + 1;
        if let Some(end) = body[title_start..].to_ascii_lowercase().find("</title>") {
            let title = body[title_start..title_start + end].trim();
            if !title.is_empty() && title.len() <= 150 {
                info.title = Some(title.into());
            }
        }
    }
    if info
        .content_type
        .as_deref()
        .is_some_and(|value| value.to_ascii_lowercase().contains("text/html"))
        || body.to_ascii_lowercase().contains("<html")
    {
        info.state = "html".into();
    }
    info
}

#[cfg(windows)]
pub(super) fn enumerate_windows_listeners() -> Result<Vec<PortRow>, String> {
    use std::ffi::c_void;
    use windows_sys::Win32::NetworkManagement::IpHelper::{
        GetExtendedTcpTable, MIB_TCP6ROW_OWNER_PID, MIB_TCPROW_OWNER_PID,
        TCP_TABLE_OWNER_PID_LISTENER,
    };
    // The IP Helper API returns all process-associated IPv4/6 listeners in one
    // native call per family. Port Garden's CIM script remains the independent
    // completeness oracle; netstat alone was proven to omit entries.
    fn query(af: u32) -> Result<Vec<u32>, String> {
        let mut size = 0u32;
        unsafe {
            GetExtendedTcpTable(
                std::ptr::null_mut(),
                &mut size,
                0,
                af,
                TCP_TABLE_OWNER_PID_LISTENER,
                0,
            );
        }
        if !(4..=2_000_000).contains(&size) {
            return Err("Unexpected Windows TCP table size".into());
        }
        // u64 backing storage guarantees >= DWORD alignment.
        let mut storage = vec![0u64; (size as usize).div_ceil(8)];
        let code = unsafe {
            GetExtendedTcpTable(
                storage.as_mut_ptr().cast::<c_void>(),
                &mut size,
                0,
                af,
                TCP_TABLE_OWNER_PID_LISTENER,
                0,
            )
        };
        if code != 0 {
            return Err(format!("GetExtendedTcpTable returned Windows error {code}"));
        }
        let pointer = storage.as_ptr().cast::<u32>();
        let count = unsafe { *pointer } as usize;
        if count > MAX_LISTENERS {
            return Err("TCP listener count exceeded configured budget".into());
        }
        let words = ((size as usize) / 4).min(storage.len() * 2);
        Ok(unsafe { std::slice::from_raw_parts(pointer, words) }.to_vec())
    }
    let mut map: HashMap<(u32, u16), PortRow> = HashMap::new();
    let ipv4 = query(2)?;
    let stride4 = std::mem::size_of::<MIB_TCPROW_OWNER_PID>() / 4;
    let count4 = ipv4.first().copied().unwrap_or(0) as usize;
    for index in 0..count4 {
        let first = 1 + index * stride4;
        if first + stride4 > ipv4.len() {
            break;
        }
        let row = &ipv4[first..first + stride4];
        if row[0] != 2 {
            continue;
        }
        let pid = row[5];
        let port = u16::from_be(row[2] as u16);
        if pid == 0 || port == 0 {
            continue;
        }
        let address = Ipv4Addr::from(u32::from_be(row[1])).to_string();
        let item = map.entry((pid, port)).or_insert_with(|| PortRow {
            pid,
            port,
            started_at: None,
            bindings: Vec::new(),
            http: None,
        });
        if !item.bindings.contains(&address) {
            item.bindings.push(address);
        }
    }
    let ipv6 = query(23)?;
    let stride6 = std::mem::size_of::<MIB_TCP6ROW_OWNER_PID>() / 4;
    let count6 = ipv6.first().copied().unwrap_or(0) as usize;
    for index in 0..count6 {
        let first = 1 + index * stride6;
        if first + stride6 > ipv6.len() {
            break;
        }
        let row = &ipv6[first..first + stride6];
        // ipv6 address is 4 DWORDs, scope id, local port, remote info, pid.
        // Decode fields using the actual Win32 struct to avoid guessed offsets.
        let native = unsafe { &*(row.as_ptr().cast::<MIB_TCP6ROW_OWNER_PID>()) };
        if native.dwState != 2 {
            continue;
        }
        let pid = native.dwOwningPid;
        let port = u16::from_be(native.dwLocalPort as u16);
        if pid == 0 || port == 0 {
            continue;
        }
        let address = std::net::Ipv6Addr::from(native.ucLocalAddr).to_string();
        let item = map.entry((pid, port)).or_insert_with(|| PortRow {
            pid,
            port,
            started_at: None,
            bindings: Vec::new(),
            http: None,
        });
        if !item.bindings.contains(&address) {
            item.bindings.push(address);
        }
    }
    let mut rows: Vec<_> = map.into_values().collect();
    let mut creation_times: HashMap<u32, Option<u64>> = HashMap::new();
    for row in &mut rows {
        row.started_at = *creation_times.entry(row.pid).or_insert_with(|| {
            crate::process_control::creation_ticks(row.pid)
                .ok()
                .map(crate::process_control::filetime_unix_seconds)
        });
    }
    rows.sort_unstable_by_key(|row| (row.port, row.pid));
    Ok(rows)
}

#[cfg(not(windows))]
pub(super) fn enumerate_windows_listeners() -> Result<Vec<PortRow>, String> {
    Err("TCP listeners require Windows".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn unchanged_census_keeps_payload_identity_and_sends_only_metadata() {
        let mut first = PortSnapshot { sequence: 1, entries: Arc::new(vec![PortRow { pid: 7, port: 3000, started_at: Some(10), bindings: vec!["127.0.0.1".into()], http: None }]), ..Default::default() };
        first.reuse_content(&PortSnapshot::default());
        assert_eq!(first.content_sequence, 1);
        let mut second = PortSnapshot { sequence: 2, captured_at: 200, duration_ms: 4, entries: Arc::new(first.entries.as_ref().clone()), ..Default::default() };
        second.reuse_content(&first);
        assert!(Arc::ptr_eq(&first.entries, &second.entries));
        assert!(second.update(1).entries.is_none());
        assert!(second.update(0).entries.is_some());
        assert!(second.update(99).entries.is_some());
        let wire = serde_json::to_value(second.update(1)).unwrap();
        assert_eq!(wire["sequence"], 2);assert_eq!(wire["contentSequence"], 1);assert_eq!(wire["capturedAt"], 200);assert!(wire["entries"].is_null());
        let mut third = PortSnapshot { sequence: 3, error: Some("unavailable".into()), ..Default::default() };
        third.reuse_content(&second);
        assert_eq!(third.content_sequence, 3);
        assert!(third.update(1).entries.unwrap().is_empty());
    }
    #[test]
    fn browser_only_opens_canonical_loopback_http_origins() {
        for valid in ["http://127.0.0.1:5173/", "http://[::1]:1420/"] {
            assert!(validate_local_url(valid).is_ok(), "{valid}");
        }
        for invalid in [
            "https://127.0.0.1:5173/",
            "http://localhost:5173/",
            "http://127.0.0.1:5173@external.example/",
            "http://127.0.0.1:5173/#foo",
            "http://127.0.0.1:5173/path",
            "http://127.0.0.1:005173/",
            "http://127.0.0.1:0/",
            "http://127.0.0.1:65536/",
            "http://[::1]:5173@evil/",
            "http://127.0.0.1:80/\r\n",
        ] {
            assert!(validate_local_url(invalid).is_err(), "{invalid}");
        }
    }
    #[test]
    fn strict_probe_scope_and_port_priority() {
        assert!(!loopback_accessible("192.168.1.7"));
        assert!(loopback_accessible("::"));
        assert!(candidate_for_http(5173));
        assert!(!candidate_for_http(22));
        assert!(!candidate_for_http(5432));
    }
    #[cfg(windows)]
    #[test]
    fn can_query_real_native_tcp_tables_without_powershell() {
        let begin = Instant::now();
        let rows = enumerate_windows_listeners().expect("Windows IP Helper available");
        println!(
            "Native IP Helper: {} unique PID/port pairs in {} ms",
            rows.len(),
            begin.elapsed().as_millis()
        );
        assert!(rows.len() < MAX_LISTENERS);
        assert!(
            rows.windows(2)
                .all(|w| (w[0].port, w[0].pid) <= (w[1].port, w[1].pid))
        );
    }
    #[cfg(windows)]
    #[test]
    fn owner_and_port_are_correct_for_an_actual_local_listener() {
        let listener = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        let pid = std::process::id();
        let start = Instant::now();
        let mut seen = false;
        while start.elapsed() < Duration::from_secs(2) {
            let entries = enumerate_windows_listeners().unwrap();
            if entries.iter().any(|entry| {
                entry.pid == pid
                    && entry.port == port
                    && entry.bindings.iter().any(|value| value == "127.0.0.1")
            }) {
                seen = true;
                break;
            }
            std::thread::sleep(Duration::from_millis(40));
        }
        assert!(
            seen,
            "IP Helper failed to correlate the real loopback listener {port} with PID {pid}"
        );
    }
}
