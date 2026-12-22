//! Test-only, opt-in, zero-payload Windows WinHTTP/TCPIP ETW observer.
//!
//! The callback deliberately accesses ONLY EVENT_RECORD.EventHeader. It never
//! dereferences UserData, ExtendedData or any request/response contents.
//! No ETL files, environment variables, credentials, or destinations are logged.
//! Trace sessions are uniquely named, bounded, and stopped on every exit path.
//! This is research instrumentation, NOT a production monitoring service.
#![cfg(all(test, windows))]

use std::{
    mem::size_of,
    ptr::null,
    sync::{
        Mutex,
        atomic::{AtomicU32, Ordering},
    },
    thread::JoinHandle,
    time::{SystemTime, UNIX_EPOCH},
};
use windows_sys::{
    Win32::System::Diagnostics::Etw::{
        CONTROLTRACE_HANDLE, CloseTrace, ControlTraceW, EVENT_CONTROL_CODE_ENABLE_PROVIDER,
        EVENT_RECORD, EVENT_TRACE_CONTROL_STOP, EVENT_TRACE_LOGFILEW, EVENT_TRACE_LOGFILEW_0,
        EVENT_TRACE_LOGFILEW_1, EVENT_TRACE_PROPERTIES, EVENT_TRACE_REAL_TIME_MODE, EnableTraceEx2,
        OpenTraceW, PROCESS_TRACE_MODE_EVENT_RECORD, PROCESS_TRACE_MODE_REAL_TIME,
        PROCESSTRACE_HANDLE, ProcessTrace, StartTraceW, WNODE_FLAG_TRACED_GUID,
    },
    core::GUID,
};

const WINHTTP_PROVIDER: GUID = GUID::from_u128(0x7d44233d_3055_4b9c_ba64_0d47ca40a232);
// Verified using local Windows provider registry (logman query providers).
const TCPIP_PROVIDER: GUID = GUID::from_u128(0x2f07e2ee_15db_40f1_90ef_9d7ba282188a);
// Endpoint/Tcb/connect/close/process hint. Never use packet/payload keywords.
const TCPIP_KEYWORDS: u64 = 0x0000_0014_0000_0205;

#[derive(Clone, Copy, Debug)]
pub enum Provider {
    WinHttp,
    TcpIp,
}
// API + SEND + RECEIVE + CONNECT + CLOSE + ResponseTime only.
// Deliberately omit PII_PRESENT, PACKET and ADDRESS provider keywords.
const SAFE_KEYWORDS: u64 = 0x0001_0000_0000_0000 | 0x0000_0017_0000_0001;
const MAX_EVENTS: usize = 4096;

#[derive(Clone, Copy, Debug)]
pub struct HeaderEvent {
    pub timestamp: i64,
    pub event_id: u16,
    pub opcode: u8,
    pub keyword: u64,
}

#[derive(Debug, Default)]
struct State {
    pid: AtomicU32,
    events: Mutex<Vec<HeaderEvent>>,
    discarded: AtomicU32,
    callback_count: AtomicU32,
    ignored_event_id: AtomicU32,
}

unsafe extern "system" fn on_record(event: *mut EVENT_RECORD) {
    if event.is_null() {
        return;
    }
    // SAFETY: ETW guarantees the EVENT_RECORD is valid for this callback.
    // Its UserContext points to our State allocation, which outlives ProcessTrace.
    let header = unsafe { &(*event).EventHeader };
    let state_ptr = unsafe { (*event).UserContext as *const State };
    if state_ptr.is_null() {
        return;
    }
    let state = unsafe { &*state_ptr };
    state.callback_count.fetch_add(1, Ordering::Relaxed);
    let ignored = state.ignored_event_id.load(Ordering::Relaxed);
    if ignored != 0 && u32::from(header.EventDescriptor.Id) == ignored {
        return;
    }
    let expected = state.pid.load(Ordering::Acquire);
    if expected == 0 || header.ProcessId != expected {
        return;
    }
    if let Ok(mut events) = state.events.try_lock() {
        if events.len() < MAX_EVENTS {
            events.push(HeaderEvent {
                timestamp: header.TimeStamp,
                event_id: header.EventDescriptor.Id,
                opcode: header.EventDescriptor.Opcode,
                keyword: header.EventDescriptor.Keyword,
            });
        } else {
            state.discarded.fetch_add(1, Ordering::Relaxed);
        }
    } else {
        state.discarded.fetch_add(1, Ordering::Relaxed);
    }
}

/// One short-lived ETW session and its in-memory consumer.
///
/// Caller must not call this during background monitoring. Starting a provider
/// session has machine-wide overhead even though callback stores only events
/// for one explicitly selected PID.
pub struct Trace {
    name: Vec<u16>,
    property_storage: Vec<u64>,
    session: CONTROLTRACE_HANDLE,
    consumer: PROCESSTRACE_HANDLE,
    thread: Option<JoinHandle<u32>>,
    state: Box<State>,
    stopped: bool,
    process_status: u32,
}

pub struct Capture {
    pub events: Vec<HeaderEvent>,
    pub discarded: u32,
    pub callbacks: u32,
    pub lost_buffers: u32,
    pub process_status: u32,
}

impl Trace {
    fn properties(&mut self) -> *mut EVENT_TRACE_PROPERTIES {
        self.property_storage.as_mut_ptr().cast()
    }

    pub fn start() -> Result<Self, String> {
        Self::start_for(Provider::WinHttp)
    }

    pub fn start_for(provider: Provider) -> Result<Self, String> {
        let (name_prefix, guid, keywords) = match provider {
            Provider::WinHttp => ("TaskSigcheckWinHttp", &WINHTTP_PROVIDER, SAFE_KEYWORDS),
            Provider::TcpIp => ("TaskSigcheckTcpIp", &TCPIP_PROVIDER, TCPIP_KEYWORDS),
        };
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let name: Vec<u16> = format!("{name_prefix}-{}-{stamp}", std::process::id())
            .encode_utf16()
            .chain(std::iter::once(0))
            .collect();
        let offset = size_of::<EVENT_TRACE_PROPERTIES>();
        let needed = offset + 2 * name.len();
        // Vec<u64> ensures EVENT_TRACE_PROPERTIES alignment, unlike Vec<u8>.
        let mut property_storage = vec![0u64; needed.div_ceil(8)];
        let properties = property_storage
            .as_mut_ptr()
            .cast::<EVENT_TRACE_PROPERTIES>();
        unsafe {
            (*properties).Wnode.BufferSize = (property_storage.len() * 8) as u32;
            (*properties).Wnode.Flags = WNODE_FLAG_TRACED_GUID;
            (*properties).Wnode.ClientContext = 2; // Windows system FILETIME clock
            (*properties).Wnode.Guid = GUID::from_u128(stamp ^ u128::from(std::process::id()));
            (*properties).BufferSize = 32; // 32 KiB ETW buffers
            (*properties).MinimumBuffers = 2;
            (*properties).MaximumBuffers = 4;
            (*properties).LogFileMode = EVENT_TRACE_REAL_TIME_MODE;
            (*properties).FlushTimer = 1;
            (*properties).LoggerNameOffset = offset as u32;
            std::ptr::copy_nonoverlapping(
                name.as_ptr(),
                (property_storage.as_mut_ptr() as *mut u8)
                    .add(offset)
                    .cast::<u16>(),
                name.len(),
            );
        }
        let mut session = CONTROLTRACE_HANDLE { Value: 0 };
        let status = unsafe { StartTraceW(&mut session, name.as_ptr(), properties) };
        if status != 0 {
            return Err(format!(
                "WinHTTP ETW StartTraceW failed (Windows code {status}); elevated permission may be required"
            ));
        }
        let state = Box::<State>::default();
        // TcpConnectionRundown (1300) snapshots pre-existing connections.
        // It overwhelms request-stage events without tracking new activity.
        if matches!(provider, Provider::TcpIp) {
            state.ignored_event_id.store(1300, Ordering::Relaxed);
        }
        let mut logfile = EVENT_TRACE_LOGFILEW {
            LoggerName: name.as_ptr() as *mut u16,
            Anonymous1: EVENT_TRACE_LOGFILEW_0 {
                ProcessTraceMode: PROCESS_TRACE_MODE_REAL_TIME | PROCESS_TRACE_MODE_EVENT_RECORD,
            },
            Anonymous2: EVENT_TRACE_LOGFILEW_1 {
                EventRecordCallback: Some(on_record),
            },
            Context: (&*state as *const State).cast_mut().cast(),
            ..Default::default()
        };
        let consumer = unsafe { OpenTraceW(&mut logfile) };
        if consumer.Value == u64::MAX {
            unsafe {
                ControlTraceW(session, name.as_ptr(), properties, EVENT_TRACE_CONTROL_STOP);
            }
            return Err(format!(
                "WinHTTP ETW OpenTraceW failed: {}",
                std::io::Error::last_os_error()
            ));
        }
        let thread =
            std::thread::spawn(move || unsafe { ProcessTrace(&consumer, 1, null(), null()) });
        let mut trace = Self {
            name,
            property_storage,
            session,
            consumer,
            thread: Some(thread),
            state,
            stopped: false,
            process_status: 0,
        };
        let status = unsafe {
            EnableTraceEx2(
                trace.session,
                guid,
                EVENT_CONTROL_CODE_ENABLE_PROVIDER,
                5,
                keywords,
                0,
                0,
                null(),
            )
        };
        if status != 0 {
            trace.stop();
            return Err(format!(
                "WinHTTP ETW EnableTraceEx2 failed (Windows code {status})"
            ));
        }
        Ok(trace)
    }

    pub fn set_target_pid(&self, pid: u32) {
        self.state.pid.store(pid, Ordering::Release);
    }

    fn stop(&mut self) -> u32 {
        if self.stopped {
            return 0;
        }
        self.stopped = true;
        let name = self.name.as_ptr();
        let session = self.session;
        let status =
            unsafe { ControlTraceW(session, name, self.properties(), EVENT_TRACE_CONTROL_STOP) };
        if status != 0 {
            // CloseTrace interrupts a real-time consumer if STOP failed.
            unsafe {
                CloseTrace(self.consumer);
            }
        }
        if let Some(thread) = self.thread.take() {
            self.process_status = thread.join().unwrap_or(u32::MAX);
        }
        if status == 0 {
            unsafe {
                CloseTrace(self.consumer);
            }
        }
        status
    }

    pub fn finish(mut self) -> Result<Capture, String> {
        // Explicitly stop before consuming buffered metadata; ProcessTrace
        // flushes the final ETW buffers and the callback thread is joined.
        let stop_status = self.stop();
        if stop_status != 0 {
            return Err(format!("WinHTTP ETW session stop failed: {stop_status}"));
        }
        let events = self
            .state
            .events
            .lock()
            .map_err(|_| "WinHTTP ETW metadata lock failed")?
            .clone();
        let lost_buffers = unsafe { (*self.properties()).RealTimeBuffersLost };
        Ok(Capture {
            events,
            discarded: self.state.discarded.load(Ordering::Relaxed),
            callbacks: self.state.callback_count.load(Ordering::Relaxed),
            lost_buffers,
            process_status: self.process_status,
        })
    }
}

impl Drop for Trace {
    fn drop(&mut self) {
        self.stop();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{Read, Write},
        net::TcpListener,
        ptr::null_mut,
    };
    use windows_sys::Win32::Networking::WinHttp::{
        WINHTTP_ACCESS_TYPE_NO_PROXY, WinHttpCloseHandle, WinHttpConnect, WinHttpOpen,
        WinHttpOpenRequest, WinHttpReadData, WinHttpReceiveResponse, WinHttpSendRequest,
    };

    #[test]
    fn header_callback_never_reads_payload_and_filters_other_processes() {
        let state = State::default();
        state.pid.store(4242, Ordering::Release);
        // Deliberately invalid payload address: callback must never dereference it.
        let mut record = EVENT_RECORD {
            UserContext: (&state as *const State).cast_mut().cast(),
            UserData: std::ptr::dangling_mut::<core::ffi::c_void>(),
            UserDataLength: u16::MAX,
            ..Default::default()
        };
        record.EventHeader.ProcessId = 777;
        record.EventHeader.EventDescriptor.Id = 834;
        unsafe { on_record(&mut record) };
        assert!(state.events.lock().unwrap().is_empty());

        record.EventHeader.ProcessId = 4242;
        record.EventHeader.EventDescriptor.Id = 835;
        record.EventHeader.EventDescriptor.Opcode = 2;
        record.EventHeader.EventDescriptor.Keyword = SAFE_KEYWORDS;
        for _ in 0..MAX_EVENTS + 1 {
            unsafe { on_record(&mut record) };
        }
        let events = state.events.lock().unwrap();
        assert_eq!(events.len(), MAX_EVENTS);
        assert!(events.iter().all(|event| event.event_id == 835
            && event.opcode == 2
            && event.keyword == SAFE_KEYWORDS));
        assert_eq!(state.discarded.load(Ordering::Relaxed), 1);
        assert_eq!(
            state.callback_count.load(Ordering::Relaxed),
            MAX_EVENTS as u32 + 2
        );
    }

    #[test]
    fn tcpip_rundown_filter_does_not_consume_output_budget() {
        let state = State::default();
        state.pid.store(1234, Ordering::Release);
        state.ignored_event_id.store(1300, Ordering::Relaxed);
        let mut record = EVENT_RECORD {
            UserContext: (&state as *const State).cast_mut().cast(),
            UserData: std::ptr::dangling_mut::<core::ffi::c_void>(),
            UserDataLength: u16::MAX,
            ..Default::default()
        };
        record.EventHeader.ProcessId = 1234;
        record.EventHeader.EventDescriptor.Id = 1300;
        for _ in 0..MAX_EVENTS + 1 {
            unsafe { on_record(&mut record) };
        }
        assert!(state.events.lock().unwrap().is_empty());
        assert_eq!(state.discarded.load(Ordering::Relaxed), 0);
        record.EventHeader.EventDescriptor.Id = 1002;
        unsafe { on_record(&mut record) };
        assert_eq!(state.events.lock().unwrap().len(), 1);
    }

    /// The TCP/IP kernel provider may emit ETW records under the System PID
    /// rather than the application PID. This test records ONLY matching event
    /// headers and reports zero matches honestly if PID correlation fails.
    #[test]
    #[ignore = "manual short-lived machine-wide TCPIP ETW test; may require elevation"]
    fn local_tcpip_provider_pid_attribution_control() {
        let listener = TcpListener::bind("127.0.0.1:0").expect("loopback bind");
        let port = listener.local_addr().unwrap().port();
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().expect("TCP accepted");
            let mut data = [0u8; 1];
            stream.read_exact(&mut data).unwrap();
            stream.write_all(&data).unwrap();
        });
        let trace = Trace::start_for(Provider::TcpIp).expect("TCPIP ETW session");
        trace.set_target_pid(std::process::id());
        // Give the short-lived ETW consumer time to attach before connecting.
        std::thread::sleep(std::time::Duration::from_millis(50));
        let mut client = std::net::TcpStream::connect(("127.0.0.1", port)).unwrap();
        client.write_all(b"x").unwrap();
        let mut response = [0u8; 1];
        client.read_exact(&mut response).unwrap();
        assert_eq!(response, [b'x']);
        server.join().unwrap();
        std::thread::sleep(std::time::Duration::from_millis(200));
        let capture = trace.finish().expect("TCPIP ETW cleanup");
        let mut event_counts = std::collections::BTreeMap::new();
        for event in &capture.events {
            *event_counts.entry(event.event_id).or_insert(0usize) += 1;
        }
        eprintln!(
            "TCPIP_ETW_LOCAL matched_headers={} callbacks={} discarded={} lost={} consumer_status={} event_counts={:?}",
            capture.events.len(),
            capture.callbacks,
            capture.discarded,
            capture.lost_buffers,
            capture.process_status,
            event_counts
        );
        assert_eq!(capture.discarded, 0);
        assert_eq!(capture.lost_buffers, 0);
        assert_eq!(capture.process_status, 0);
        // An empty matched set is a meaningful negative result: unlike the
        // per-PID TCP table, kernel TCPIP event-header PID may not be usable.
    }

    /// PID-filtered TCP/IP ETW headers correlated with aggregate TCP states.
    /// Filetime timestamps are anchored at the child CreateProcess callback.
    /// This never examines HTTP requests, remote endpoints, or credentials.
    #[test]
    #[ignore = "requires TASK_VT_LIVE=1 TASK_SIGCHECK_TCP_ETW=1 and signed Sigcheck"]
    fn live_sigcheck_tcpip_event_timeline_only() {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::{
            Foundation::FILETIME, Storage::FileSystem::FILE_SHARE_READ,
            System::SystemInformation::GetSystemTimePreciseAsFileTime,
        };
        assert_eq!(std::env::var("TASK_VT_LIVE").as_deref(), Ok("1"));
        assert_eq!(std::env::var("TASK_SIGCHECK_TCP_ETW").as_deref(), Ok("1"));
        let installed = crate::sigcheck_provider::find_sigcheck()
            .expect("Original Microsoft-signed Sigcheck required");
        let target = std::path::PathBuf::from(
            std::env::var("WINDIR").unwrap_or_else(|_| "C:\\Windows".into()),
        )
        .join("System32")
        .join("notepad.exe");
        let _target_pin = std::fs::OpenOptions::new()
            .read(true)
            .share_mode(FILE_SHARE_READ)
            .open(&target)
            .expect("Pin known Microsoft target executable");
        let trace = Trace::start_for(Provider::TcpIp).expect("TCPIP ETW session");
        let sampler = std::sync::Mutex::new(None);
        let child_start_filetime = std::sync::Mutex::new(0i64);
        let result = crate::sigcheck_bridge::execute_observed(
            std::path::Path::new(&installed),
            &target,
            crate::sigcheck_bridge::Mode::VirusTotal,
            crate::sigcheck_provider::verify_for_bridge,
            &|pid| {
                let mut now = FILETIME::default();
                unsafe {
                    GetSystemTimePreciseAsFileTime(&mut now);
                }
                *child_start_filetime.lock().unwrap() =
                    ((u64::from(now.dwHighDateTime) << 32) | u64::from(now.dwLowDateTime)) as i64;
                trace.set_target_pid(pid);
                *sampler.lock().unwrap() = Some(crate::sigcheck_tcp_probe::Sampler::start(pid));
            },
        );
        let timeline = sampler
            .lock()
            .unwrap()
            .take()
            .expect("child was started")
            .finish();
        let events = trace.finish().expect("TCP/IP trace stopped and drained");
        let result = result.expect("Signed Sigcheck executed");
        let origin = *child_start_filetime.lock().unwrap();
        let mut counts: std::collections::BTreeMap<u16, (usize, i64, i64)> =
            std::collections::BTreeMap::new();
        for event in &events.events {
            let ms = (event.timestamp - origin) / 10_000;
            let entry = counts.entry(event.event_id).or_insert((0, ms, ms));
            entry.0 += 1;
            entry.1 = entry.1.min(ms);
            entry.2 = entry.2.max(ms);
        }
        let tcp = timeline.timeline();
        let report = crate::sigcheck_provider::decode_output(&result.stdout)
            .and_then(|text| crate::sigcheck_provider::parse_detection(&text));
        eprintln!(
            "SIGCHECK_TCPIP_ETW matched={} callbacks={} discarded={} lost={} process_status={} event_ranges_ms={:?} tcp_samples={} tcp_errors={} tcp_established_estimate_ms={:.3} tcp_first_established_ms={:?} child_running_ms={:.3} vt={:?}",
            events.events.len(),
            events.callbacks,
            events.discarded,
            events.lost_buffers,
            events.process_status,
            counts,
            timeline.samples.len(),
            timeline.errors,
            tcp.estimated_established.as_secs_f64() * 1000.,
            tcp.first_established.map(|v| v.as_secs_f64() * 1000.),
            result.timing.running.as_secs_f64() * 1000.,
            report
        );
        assert_eq!(events.discarded, 0);
        assert_eq!(events.lost_buffers, 0);
        assert_eq!(events.process_status, 0);
        assert_eq!(timeline.errors, 0);
        assert!(!timeline.samples.is_empty());
        assert_eq!(result.exit_code, Some(0));
        assert!(
            report.is_ok(),
            "Sigcheck service did not produce valid report"
        );
    }

    /// Make a real HTTP exchange exclusively over 127.0.0.1. This validates
    /// ETW metadata collection without disclosing hashes or visiting VT.
    #[test]
    #[ignore = "manual Windows ETW test; may require elevation"]
    fn local_winhttp_provider_metadata_only() {
        let listener = TcpListener::bind("127.0.0.1:0").expect("localhost test listener");
        let port = listener.local_addr().unwrap().port();
        let server = std::thread::spawn(move || {
            let (mut socket, _) = listener.accept().expect("local WinHTTP test connection");
            socket
                .set_read_timeout(Some(std::time::Duration::from_secs(2)))
                .unwrap();
            let mut data = [0u8; 4096];
            assert!(socket.read(&mut data).unwrap() > 0);
            socket
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nOK")
                .expect("localhost test response");
        });
        let trace = Trace::start().expect("Administrative ETW provider session required");
        trace.set_target_pid(std::process::id());
        let agent: Vec<u16> = "Task-ETW-Offline-Probe\0".encode_utf16().collect();
        let local: Vec<u16> = "127.0.0.1\0".encode_utf16().collect();
        let resource: Vec<u16> = "/\0".encode_utf16().collect();
        unsafe {
            let h = WinHttpOpen(
                agent.as_ptr(),
                WINHTTP_ACCESS_TYPE_NO_PROXY,
                null(),
                null(),
                0,
            );
            assert!(!h.is_null());
            let connection = WinHttpConnect(h, local.as_ptr(), port, 0);
            assert!(!connection.is_null());
            let request = WinHttpOpenRequest(
                connection,
                null(),
                resource.as_ptr(),
                null(),
                null(),
                null(),
                0,
            );
            assert!(!request.is_null());
            assert_ne!(WinHttpSendRequest(request, null(), 0, null(), 0, 0, 0), 0);
            assert_ne!(WinHttpReceiveResponse(request, null_mut()), 0);
            let mut response = [0u8; 8];
            let mut count = 0;
            assert_ne!(
                WinHttpReadData(request, response.as_mut_ptr().cast(), 8, &mut count),
                0
            );
            assert_eq!(&response[..count as usize], b"OK");
            WinHttpCloseHandle(request);
            WinHttpCloseHandle(connection);
            WinHttpCloseHandle(h);
        }
        server.join().expect("Local HTTP server finished");
        std::thread::sleep(std::time::Duration::from_millis(200));
        let capture = trace.finish().expect("Stop WinHTTP metadata trace");
        let elapsed_100ns = capture
            .events
            .last()
            .zip(capture.events.first())
            .map(|(end, start)| end.timestamp.saturating_sub(start.timestamp))
            .unwrap_or(0);
        eprintln!(
            "WINHTTP_ETW_LOCAL pid={} headers={} callbacks={} discarded={} lost_buffers={} consumer_status={} header_window_ms={:.3} headers={:?}",
            std::process::id(),
            capture.events.len(),
            capture.callbacks,
            capture.discarded,
            capture.lost_buffers,
            capture.process_status,
            elapsed_100ns as f64 / 10000.,
            capture
                .events
                .iter()
                .map(|event| (event.event_id, event.opcode, event.keyword))
                .collect::<Vec<_>>()
        );
        assert_eq!(capture.discarded, 0);
        assert_eq!(capture.lost_buffers, 0);
        assert!(
            !capture.events.is_empty(),
            "WinHTTP loopback request yielded no event headers"
        );
    }

    /// One deliberately authorized, hash-only VT request against a known
    /// Microsoft-supplied file. ETW callback saves ONLY provider headers.
    #[test]
    #[ignore = "requires TASK_VT_LIVE=1, TASK_SIGCHECK_ETW=1, elevation, and explicit terms"]
    fn live_sigcheck_winhttp_stages_metadata_only() {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_SHARE_READ;
        assert_eq!(std::env::var("TASK_VT_LIVE").as_deref(), Ok("1"));
        assert_eq!(std::env::var("TASK_SIGCHECK_ETW").as_deref(), Ok("1"));
        let path = crate::sigcheck_provider::find_sigcheck()
            .expect("Install Microsoft-signed Sigcheck for this test");
        let target = std::path::PathBuf::from(
            std::env::var("WINDIR").unwrap_or_else(|_| "C:\\Windows".into()),
        )
        .join("System32")
        .join("notepad.exe");
        assert!(target.is_file(), "Windows Notepad test subject must exist");
        let _pin = std::fs::OpenOptions::new()
            .read(true)
            .share_mode(FILE_SHARE_READ)
            .open(&target)
            .expect("Pin test subject against writes/replacement");

        let trace = Trace::start().expect("WinHTTP ETW session");
        let result = crate::sigcheck_bridge::execute_observed(
            std::path::Path::new(&path),
            &target,
            crate::sigcheck_bridge::Mode::VirusTotal,
            crate::sigcheck_provider::verify_for_bridge,
            &|pid| trace.set_target_pid(pid),
        );
        let capture = trace
            .finish()
            .expect("Close short-lived WinHTTP ETW session");
        let result = result.expect("Signed Sigcheck bridge executed");
        let event_window_ms = capture
            .events
            .last()
            .zip(capture.events.first())
            .map(|(end, start)| end.timestamp.saturating_sub(start.timestamp) as f64 / 10000.)
            .unwrap_or(0.);
        let mut groups = std::collections::BTreeMap::new();
        for event in &capture.events {
            *groups
                .entry((event.event_id, event.opcode))
                .or_insert(0usize) += 1;
        }
        let cpu = result.counters.unwrap_or_default();
        let report = crate::sigcheck_provider::decode_output(&result.stdout)
            .and_then(|decoded| crate::sigcheck_provider::parse_detection(&decoded));
        eprintln!(
            "SIGCHECK_WINHTTP_ETW headers={} callbacks={} discarded={} lost_buffers={} process_status={} header_window_ms={:.3} child_running_ms={:.3} child_cpu_ms={:.3} child_io_read_bytes={} child_io_write_bytes={} vt_valid={} event_id_opcode_counts={:?}",
            capture.events.len(),
            capture.callbacks,
            capture.discarded,
            capture.lost_buffers,
            capture.process_status,
            event_window_ms,
            result.timing.running.as_secs_f64() * 1000.,
            (cpu.user_cpu + cpu.kernel_cpu).as_secs_f64() * 1000.,
            cpu.read_bytes,
            cpu.written_bytes,
            report.is_ok(),
            groups
        );
        if let Ok(value) = report {
            eprintln!("SIGCHECK_WINHTTP_ETW detection={value:?}");
        }
        assert_eq!(result.exit_code, Some(0), "Sigcheck must exit normally");
        assert_eq!(
            capture.discarded, 0,
            "Metadata-only observation must not overflow"
        );
        assert_eq!(
            capture.lost_buffers, 0,
            "ETW buffers lost; timings unreliable"
        );
        assert!(
            !capture.events.is_empty(),
            "No WinHTTP events observed in Sigcheck child"
        );
    }
}
