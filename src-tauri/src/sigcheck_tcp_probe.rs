//! Test-only, bounded TCP connection-state observer for exact child PIDs.
//!
//! Uses GetExtendedTcpTable on IPv4 and IPv6, discarding IP addresses,
//! hostnames, ports, byte streams and all other per-connection metadata.
//! The aggregate numbers cannot establish which remote service was contacted
//! or distinguish an idle open socket from an in-flight HTTP request.
//! Never enabled in Task's normal process sampler.
#![cfg(all(windows, test))]

use std::{
    mem::{offset_of, size_of},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    thread::JoinHandle,
    time::{Duration, Instant},
};
use windows_sys::Win32::{
    Foundation::ERROR_INSUFFICIENT_BUFFER,
    NetworkManagement::IpHelper::{
        GetExtendedTcpTable, MIB_TCP6ROW_OWNER_PID, MIB_TCP6TABLE_OWNER_PID, MIB_TCPROW_OWNER_PID,
        MIB_TCPTABLE_OWNER_PID, TCP_TABLE_OWNER_PID_CONNECTIONS,
    },
    Networking::WinSock::{AF_INET, AF_INET6},
};

const MAX_TABLE_BYTES: usize = 4 * 1024 * 1024;
const MAX_SAMPLES: usize = 1400;
const INTERVAL: Duration = Duration::from_millis(15);

#[derive(Clone, Copy, Debug, Default)]
pub struct StateCounts {
    pub total: u32,
    pub established: u32,
    pub connecting: u32,
    pub closing: u32,
    pub other: u32,
}
impl StateCounts {
    fn observe(&mut self, state: u32) {
        self.total += 1;
        match state {
            3 | 4 => self.connecting += 1, // SYN-SENT, SYN-RECEIVED
            5 => self.established += 1,    // ESTABLISHED
            6..=11 => self.closing += 1,   // FIN-WAIT through TIME-WAIT
            _ => self.other += 1,
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub struct Sample {
    pub elapsed: Duration,
    pub states: StateCounts,
}

/// Read the Windows table into aligned and bounded temporary memory. Caller
/// uses only OwningPid and State. Addresses/ports never leave this function.
fn read_table(af: u32) -> Result<Vec<u64>, String> {
    let mut bytes = 0u32;
    let status = unsafe {
        GetExtendedTcpTable(
            std::ptr::null_mut(),
            &mut bytes,
            0,
            af,
            TCP_TABLE_OWNER_PID_CONNECTIONS,
            0,
        )
    };
    if status != ERROR_INSUFFICIENT_BUFFER && status != 0 {
        return Err(format!("GetExtendedTcpTable size query failed: {status}"));
    }
    for _ in 0..3 {
        let needed = bytes as usize;
        if !(size_of::<u32>()..=MAX_TABLE_BYTES).contains(&needed) {
            return Err("TCP table outside observer allocation budget".into());
        }
        let mut storage = vec![0u64; needed.div_ceil(8)];
        let allocated = storage.len() * size_of::<u64>();
        let mut requested = allocated as u32;
        let status = unsafe {
            GetExtendedTcpTable(
                storage.as_mut_ptr().cast(),
                &mut requested,
                0,
                af,
                TCP_TABLE_OWNER_PID_CONNECTIONS,
                0,
            )
        };
        if status == 0 {
            return Ok(storage);
        }
        if status != ERROR_INSUFFICIENT_BUFFER {
            return Err(format!("GetExtendedTcpTable query failed: {status}"));
        }
        bytes = requested;
    }
    Err("TCP table size changed during repeated snapshots".into())
}

fn count_rows<T: Copy>(
    storage: &[u64],
    offset: usize,
    pid: u32,
    state_of: impl Fn(&T) -> (u32, u32),
    counts: &mut StateCounts,
) -> Result<(), String> {
    let available = std::mem::size_of_val(storage);
    if available < offset {
        return Err("TCP table header truncated".into());
    }
    let count = unsafe { std::ptr::read_unaligned(storage.as_ptr().cast::<u32>()) } as usize;
    let length = count
        .checked_mul(size_of::<T>())
        .and_then(|size| offset.checked_add(size))
        .ok_or("TCP table size arithmetic overflow")?;
    if length > available {
        return Err("TCP table rows exceed snapshot buffer".into());
    }
    let base = unsafe { storage.as_ptr().cast::<u8>().add(offset) };
    for i in 0..count {
        let row = unsafe { std::ptr::read_unaligned(base.add(i * size_of::<T>()).cast::<T>()) };
        let (owner, state) = state_of(&row);
        if owner == pid {
            counts.observe(state);
        }
    }
    Ok(())
}

pub fn snapshot(pid: u32) -> Result<StateCounts, String> {
    if pid == 0 {
        return Err("TCP owner PID must not be zero".into());
    }
    let mut counts = StateCounts::default();
    let v4 = read_table(AF_INET as u32)?;
    count_rows::<MIB_TCPROW_OWNER_PID>(
        &v4,
        offset_of!(MIB_TCPTABLE_OWNER_PID, table),
        pid,
        |r| (r.dwOwningPid, r.dwState),
        &mut counts,
    )?;
    let v6 = read_table(AF_INET6 as u32)?;
    count_rows::<MIB_TCP6ROW_OWNER_PID>(
        &v6,
        offset_of!(MIB_TCP6TABLE_OWNER_PID, table),
        pid,
        |r| (r.dwOwningPid, r.dwState),
        &mut counts,
    )?;
    Ok(counts)
}

pub struct Capture {
    pub samples: Vec<Sample>,
    pub errors: u32,
    pub truncated: bool,
    pub observer_wall: Duration,
}

/// These are sampled socket-state *occupancies*, not HTTP or TLS phases.
/// The duration calculation excludes gaps >75 ms from credible coverage.
#[derive(Clone, Copy, Debug, Default)]
pub struct Timeline {
    pub max_connections: u32,
    pub first_connected: Option<Duration>,
    pub first_established: Option<Duration>,
    pub last_established: Option<Duration>,
    pub connecting_samples: usize,
    pub established_samples: usize,
    pub active_samples: usize,
    pub covered: Duration,
    pub estimated_connected: Duration,
    pub estimated_established: Duration,
    pub max_gap: Duration,
}

impl Capture {
    pub fn timeline(&self) -> Timeline {
        let mut result = Timeline::default();
        for (index, sample) in self.samples.iter().enumerate() {
            let counts = sample.states;
            result.max_connections = result.max_connections.max(counts.total);
            if counts.total > 0 {
                result.active_samples += 1;
                result.first_connected.get_or_insert(sample.elapsed);
            }
            if counts.connecting > 0 {
                result.connecting_samples += 1;
            }
            if counts.established > 0 {
                result.established_samples += 1;
                result.first_established.get_or_insert(sample.elapsed);
                result.last_established = Some(sample.elapsed);
            }
            if let Some(next) = self.samples.get(index + 1) {
                let gap = next.elapsed.saturating_sub(sample.elapsed);
                result.max_gap = result.max_gap.max(gap);
                if gap <= Duration::from_millis(75) {
                    result.covered += gap;
                    if counts.total > 0 {
                        result.estimated_connected += gap;
                    }
                    if counts.established > 0 {
                        result.estimated_established += gap;
                    }
                }
            }
        }
        result
    }
}

pub struct Sampler {
    stop: Arc<AtomicBool>,
    thread: Option<JoinHandle<Capture>>,
}

impl Sampler {
    /// Runs only for deliberately observed subprocesses. Bounded memory and
    /// sampling. The first snapshot is taken as soon as the thread starts.
    pub fn start(pid: u32) -> Self {
        let stop = Arc::new(AtomicBool::new(false));
        let flag = Arc::clone(&stop);
        let thread = std::thread::spawn(move || {
            let started = Instant::now();
            let mut samples = Vec::new();
            let mut errors = 0u32;
            while !flag.load(Ordering::Acquire) && samples.len() < MAX_SAMPLES {
                match snapshot(pid) {
                    Ok(states) => samples.push(Sample {
                        elapsed: started.elapsed(),
                        states,
                    }),
                    Err(_) => errors = errors.saturating_add(1),
                }
                std::thread::sleep(INTERVAL);
            }
            Capture {
                truncated: samples.len() == MAX_SAMPLES,
                samples,
                errors,
                observer_wall: started.elapsed(),
            }
        });
        Self {
            stop,
            thread: Some(thread),
        }
    }

    pub fn finish(mut self) -> Capture {
        self.stop.store(true, Ordering::Release);
        self.thread
            .take()
            .expect("TCP observation thread")
            .join()
            .expect("TCP observation worker panicked")
    }
}

impl Drop for Sampler {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{Read, Write},
        net::{TcpListener, TcpStream},
        sync::Mutex,
    };

    #[test]
    fn tcp_state_bucket_mapping_is_bounded_and_disjoint() {
        let mut counts = StateCounts::default();
        for state in [3, 4, 5, 6, 8, 11, 2] {
            counts.observe(state);
        }
        assert_eq!(counts.total, 7);
        assert_eq!(counts.connecting, 2);
        assert_eq!(counts.established, 1);
        assert_eq!(counts.closing, 3);
        assert_eq!(counts.other, 1);
    }

    #[test]
    fn timeline_excludes_large_observation_gaps_and_never_infers_http_latency() {
        let make = |ms, state| Sample {
            elapsed: Duration::from_millis(ms),
            states: state,
        };
        let connecting = StateCounts {
            total: 1,
            connecting: 1,
            ..Default::default()
        };
        let established = StateCounts {
            total: 1,
            established: 1,
            ..Default::default()
        };
        let trace = Capture {
            samples: vec![
                make(10, StateCounts::default()),
                make(30, connecting),
                make(50, established),
                make(70, established),
                make(250, established), // 180 ms instrumentation gap omitted
                make(270, StateCounts::default()),
            ],
            errors: 0,
            truncated: false,
            observer_wall: Duration::from_millis(280),
        };
        let timeline = trace.timeline();
        assert_eq!(timeline.first_connected, Some(Duration::from_millis(30)));
        assert_eq!(timeline.first_established, Some(Duration::from_millis(50)));
        assert_eq!(timeline.last_established, Some(Duration::from_millis(250)));
        assert_eq!(timeline.max_gap, Duration::from_millis(180));
        assert_eq!(timeline.estimated_connected, Duration::from_millis(60));
        assert_eq!(timeline.estimated_established, Duration::from_millis(40));
        assert_eq!(timeline.covered, Duration::from_millis(80));
    }

    #[test]
    fn owner_pid_snapshot_detects_established_loopback_without_addresses() {
        let listener = TcpListener::bind("127.0.0.1:0").expect("loopback listener");
        let port = listener.local_addr().unwrap().port();
        let receiver = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().expect("loopback connection");
            let mut byte = [0u8; 1];
            stream.read_exact(&mut byte).expect("receive one byte");
            stream.write_all(&byte).expect("echo");
        });
        let mut client = TcpStream::connect(("127.0.0.1", port)).expect("loopback client");
        let snap = snapshot(std::process::id()).expect("Windows TCP owner lookup");
        assert!(
            snap.established >= 1,
            "expected at least one PID-owned established TCP row"
        );
        client.write_all(b"x").expect("send");
        let mut data = [0u8; 1];
        client.read_exact(&mut data).expect("read response");
        receiver.join().unwrap();
    }

    #[test]
    #[ignore = "explicit live hash-only service access: TASK_VT_LIVE=1 TASK_SIGCHECK_TCP=1"]
    fn live_sigcheck_pid_owned_tcp_timeline() {
        assert_eq!(std::env::var("TASK_VT_LIVE").as_deref(), Ok("1"));
        assert_eq!(std::env::var("TASK_SIGCHECK_TCP").as_deref(), Ok("1"));
        let installed = crate::sigcheck_provider::find_sigcheck()
            .expect("Signed Microsoft Sigcheck installation");
        let target = std::path::PathBuf::from(
            std::env::var("WINDIR").unwrap_or_else(|_| "C:\\Windows".into()),
        )
        .join("System32")
        .join("notepad.exe");
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_SHARE_READ;
        let _target_pin = std::fs::OpenOptions::new()
            .read(true)
            .share_mode(FILE_SHARE_READ)
            .open(&target)
            .expect("Pin known Microsoft test file against writes");
        let sampler = Mutex::new(None);
        let result = crate::sigcheck_bridge::execute_observed(
            std::path::Path::new(&installed),
            &target,
            crate::sigcheck_bridge::Mode::VirusTotal,
            crate::sigcheck_provider::verify_for_bridge,
            &|pid| {
                *sampler.lock().unwrap() = Some(Sampler::start(pid));
            },
        );
        let trace = sampler
            .lock()
            .unwrap()
            .take()
            .expect("Sigcheck process was created")
            .finish();
        let execution = result.expect("Original signed Sigcheck completed");
        let timeline = trace.timeline();
        let report = crate::sigcheck_provider::decode_output(&execution.stdout)
            .and_then(|text| crate::sigcheck_provider::parse_detection(&text));
        let cpu = execution.counters.unwrap_or_default();
        eprintln!(
            "SIGCHECK_TCP_PROFILE samples={} errors={} truncated={} observer_ms={:.3} child_running_ms={:.3} child_cpu_ms={:.3} max_connections={} first_connected_ms={:?} first_established_ms={:?} last_established_ms={:?} active_samples={} established_samples={} connecting_samples={} estimated_connected_ms={:.3} estimated_established_ms={:.3} covered_ms={:.3} max_sample_gap_ms={:.3} vt={:?}",
            trace.samples.len(),
            trace.errors,
            trace.truncated,
            trace.observer_wall.as_secs_f64() * 1000.,
            execution.timing.running.as_secs_f64() * 1000.,
            (cpu.user_cpu + cpu.kernel_cpu).as_secs_f64() * 1000.,
            timeline.max_connections,
            timeline.first_connected.map(|d| d.as_secs_f64() * 1000.),
            timeline.first_established.map(|d| d.as_secs_f64() * 1000.),
            timeline.last_established.map(|d| d.as_secs_f64() * 1000.),
            timeline.active_samples,
            timeline.established_samples,
            timeline.connecting_samples,
            timeline.estimated_connected.as_secs_f64() * 1000.,
            timeline.estimated_established.as_secs_f64() * 1000.,
            timeline.covered.as_secs_f64() * 1000.,
            timeline.max_gap.as_secs_f64() * 1000.,
            report
        );
        assert!(
            trace.errors == 0,
            "TCP snapshots failed; attribution unreliable"
        );
        assert!(
            !trace.truncated && !trace.samples.is_empty(),
            "TCP observation incomplete"
        );
        assert_eq!(execution.exit_code, Some(0));
        // A TCP connection is not guaranteed: a proxy, WinHTTP caching,
        // or Sigcheck's service errors can yield zero PID-owned rows.
        assert!(report.is_ok(), "Vendor report malformed or upstream failed");
    }
}
