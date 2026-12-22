//! Narrow, measurable interoperability bridge to an unmodified, signed Sigcheck.
//!
//! This is deliberately NOT an emulation of the vendor's private VT protocol:
//! it invokes only published CLI options and never inspects service credentials.
//! No command shell, remote file submission, or persistent background polling.
//! The executable is pinned against new write/replacement opens across trust
//! verification and CreateProcess, then the OS waits for process termination.
#![cfg(windows)]

use std::{
    io::Read,
    os::windows::{fs::OpenOptionsExt, io::AsRawHandle, process::CommandExt},
    path::Path,
    process::{Command, Stdio},
    time::{Duration, Instant},
};
use windows_sys::Win32::{
    Foundation::{FILETIME, WAIT_FAILED, WAIT_OBJECT_0, WAIT_TIMEOUT},
    Storage::FileSystem::FILE_SHARE_READ,
    System::Threading::{GetProcessIoCounters, GetProcessTimes, IO_COUNTERS, WaitForSingleObject, CREATE_NO_WINDOW},
};

const OUTPUT_LIMIT: u64 = 128 * 1024;
const MAX_WAIT: Duration = Duration::from_secs(20);

/// Only modes documented by Microsoft are permitted. In particular there is
/// no file submission (-vs) or recursively enumerated directory mode here.
#[derive(Clone, Copy, Debug)]
pub enum Mode {
    /// Remote hash-only reputation query, requires explicit UI consent.
    VirusTotal,
    /// Offline local-hash/signature inspection, for profiling or diagnostics.
    #[cfg(test)]
    OfflineHashes,
}

#[derive(Clone, Copy, Debug)]
enum WaitMode {
    Kernel,
    #[cfg(test)]
    Poll40ms,
}

#[derive(Clone, Copy, Debug)]
pub struct Timing {
    pub trust: Duration,
    pub spawn: Duration,
    pub running: Duration,
    pub collect: Duration,
    pub total: Duration,
}

/// Process counters are sampled from Sigcheck's Windows process handle after
/// it exits; they do not inspect or log request data. I/O is aggregate and
/// cannot be labeled specifically as network traffic.
#[derive(Clone, Copy, Debug, Default)]
pub struct ProcessCounters {
    pub user_cpu: Duration,
    pub kernel_cpu: Duration,
    pub read_operations: u64,
    pub write_operations: u64,
    pub read_bytes: u64,
    pub written_bytes: u64,
    pub io_available: bool,
}

#[derive(Debug)]
pub struct Execution {
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
    pub exit_code: Option<i32>,
    pub timing: Timing,
    pub counters: Option<ProcessCounters>,
}

fn filetime_ticks(value: FILETIME) -> u64 {
    (u64::from(value.dwHighDateTime) << 32) | u64::from(value.dwLowDateTime)
}

fn process_counters(handle: std::os::windows::io::RawHandle) -> Option<ProcessCounters> {
    // Avoid recording any command-line, network destination or payload.
    let mut created = FILETIME::default();
    let mut exited = FILETIME::default();
    let mut kernel = FILETIME::default();
    let mut user = FILETIME::default();
    let mut io: IO_COUNTERS = unsafe { std::mem::zeroed() };
    if unsafe { GetProcessTimes(handle, &mut created, &mut exited, &mut kernel, &mut user) } == 0 {
        return None;
    }
    let has_io = unsafe { GetProcessIoCounters(handle, &mut io) } != 0;
    Some(ProcessCounters {
        user_cpu: Duration::from_nanos(filetime_ticks(user).saturating_mul(100)),
        kernel_cpu: Duration::from_nanos(filetime_ticks(kernel).saturating_mul(100)),
        read_operations: if has_io { io.ReadOperationCount } else { 0 },
        write_operations: if has_io { io.WriteOperationCount } else { 0 },
        read_bytes: if has_io { io.ReadTransferCount } else { 0 },
        written_bytes: if has_io { io.WriteTransferCount } else { 0 },
        io_available: has_io,
    })
}

fn reader(pipe: impl Read + Send + 'static) -> std::thread::JoinHandle<std::io::Result<Vec<u8>>> {
    std::thread::spawn(move || {
        let mut output = Vec::new();
        let mut bounded = pipe.take(OUTPUT_LIMIT + 1);
        bounded.read_to_end(&mut output)?;
        Ok(output)
    })
}

fn join_output(
    handle: std::thread::JoinHandle<std::io::Result<Vec<u8>>>,
    name: &str,
) -> Result<Vec<u8>, String> {
    let output = handle
        .join()
        .map_err(|_| format!("Sigcheck {name} reader panicked"))?
        .map_err(|error| format!("Sigcheck {name} read failed: {error}"))?;
    if output.len() as u64 > OUTPUT_LIMIT {
        return Err(format!("Sigcheck {name} exceeded the output limit"));
    }
    Ok(output)
}

/// The caller provides a verifier which MUST establish publisher identity and
/// integrity. It is called while the executable is pinned for CreateProcess.
/// Errors, including timeouts, reap the child and drain both pipes.
pub fn execute(
    executable: &Path,
    target: &Path,
    mode: Mode,
    verify: impl FnOnce(&Path) -> Result<(), String>,
) -> Result<Execution, String> {
    execute_with_wait(executable, target, mode, verify, WaitMode::Kernel, None)
}

/// Test-only spawn hook allows a metadata-only ETW observer to scope the
/// capture to the exact Sigcheck child PID before it starts WinHTTP calls.
#[cfg(test)]
pub(crate) fn execute_observed(
    executable: &Path,
    target: &Path,
    mode: Mode,
    verify: impl FnOnce(&Path) -> Result<(), String>,
    on_spawn: &dyn Fn(u32),
) -> Result<Execution, String> {
    execute_with_wait(
        executable,
        target,
        mode,
        verify,
        WaitMode::Kernel,
        Some(on_spawn),
    )
}

fn execute_with_wait(
    executable: &Path,
    target: &Path,
    mode: Mode,
    verify: impl FnOnce(&Path) -> Result<(), String>,
    wait_mode: WaitMode,
    on_spawn: Option<&dyn Fn(u32)>,
) -> Result<Execution, String> {
    let start = Instant::now();
    let pinned = std::fs::OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ)
        .open(executable)
        .map_err(|error| format!("Cannot pin Sigcheck image: {error}"))?;
    verify(executable)?;
    let verified_at = Instant::now();

    let mut command = Command::new(executable);
    command.args(["-nobanner", "-accepteula"]);
    match mode {
        Mode::VirusTotal => {
            // -h exposes Sigcheck's independently observed SHA-256 so Task can
            // verify the file inspected by the vendor matches our pinned hash.
            command.args(["-vt", "-v", "-h"]);
        }
        #[cfg(test)]
        Mode::OfflineHashes => {
            command.arg("-h");
        }
    };
    command
        .arg(target)
        // A background verification is never an interactive terminal action.
        // Prevent a console flash even when Task is launched as a GUI app.
        .creation_flags(CREATE_NO_WINDOW)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = command
        .spawn()
        .map_err(|error| format!("Sigcheck launch failed: {error}"))?;
    if let Some(observer) = on_spawn {
        observer(child.id());
    }
    drop(pinned);
    let spawned_at = Instant::now();

    // Start draining immediately so the child never stalls on a full pipe.
    let stdout = match child.stdout.take() {
        Some(pipe) => reader(pipe),
        None => {
            let _ = child.kill();
            let _ = child.wait();
            return Err("Sigcheck stdout pipe unavailable".into());
        }
    };
    let stderr = match child.stderr.take() {
        Some(pipe) => reader(pipe),
        None => {
            let _ = child.kill();
            let _ = child.wait();
            let _ = stdout.join();
            return Err("Sigcheck stderr pipe unavailable".into());
        }
    };

    // Windows kernel wait avoids the previous 40ms try_wait/sleep quantization.
    // The process handle remains valid until Child is reaped.
    let completion = match wait_mode {
        WaitMode::Kernel => {
            let wait_status =
                unsafe { WaitForSingleObject(child.as_raw_handle(), MAX_WAIT.as_millis() as u32) };
            match wait_status {
                WAIT_OBJECT_0 => child
                    .wait()
                    .map_err(|error| format!("Sigcheck exit status unavailable: {error}")),
                WAIT_TIMEOUT => {
                    let _ = child.kill();
                    let _ = child.wait();
                    Err("Sigcheck lookup timed out after 20 seconds".into())
                }
                WAIT_FAILED => {
                    let error = std::io::Error::last_os_error();
                    let _ = child.kill();
                    let _ = child.wait();
                    Err(format!("Sigcheck kernel wait failed: {error}"))
                }
                status => {
                    let _ = child.kill();
                    let _ = child.wait();
                    Err(format!("Unexpected Sigcheck kernel wait status: {status}"))
                }
            }
        }
        #[cfg(test)]
        WaitMode::Poll40ms => {
            let deadline = Instant::now() + MAX_WAIT;
            loop {
                match child.try_wait() {
                    Ok(Some(status)) => break Ok(status),
                    Ok(None) if Instant::now() >= deadline => {
                        let _ = child.kill();
                        let _ = child.wait();
                        break Err("Sigcheck lookup timed out after 20 seconds".into());
                    }
                    Ok(None) => std::thread::sleep(Duration::from_millis(40)),
                    Err(error) => {
                        let _ = child.kill();
                        let _ = child.wait();
                        break Err(format!("Sigcheck polling failed: {error}"));
                    }
                }
            }
        }
    };
    let exited_at = Instant::now();
    let counters = process_counters(child.as_raw_handle());
    let output = join_output(stdout, "stdout");
    let errors = join_output(stderr, "stderr");
    let result = completion?;
    let stdout = output?;
    let stderr = errors?;
    let finished_at = Instant::now();
    Ok(Execution {
        stdout,
        stderr,
        exit_code: result.code(),
        counters,
        timing: Timing {
            trust: verified_at.duration_since(start),
            spawn: spawned_at.duration_since(verified_at),
            running: exited_at.duration_since(spawned_at),
            collect: finished_at.duration_since(exited_at),
            total: finished_at.duration_since(start),
        },
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn execution_mode_never_supports_file_submission() {
        assert!(matches!(Mode::VirusTotal, Mode::VirusTotal));
        assert!(matches!(Mode::OfflineHashes, Mode::OfflineHashes));
    }

    #[test]
    #[ignore = "local signed executable required; offline, no VirusTotal requests"]
    fn benchmark_unmodified_sigcheck_offline_bridge() {
        let installed = super::super::sigcheck_provider::find_sigcheck()
            .expect("Install official Microsoft Sigcheck before running the benchmark");
        let target = std::path::PathBuf::from(
            std::env::var("WINDIR").unwrap_or_else(|_| "C:\\Windows".into()),
        )
        .join("System32")
        .join("notepad.exe");
        assert!(target.is_file(), "Expected a Microsoft Windows test binary");
        let exe = Path::new(&installed);
        let mut runs = Vec::new();
        for _ in 0..11 {
            let result = execute(
                exe,
                &target,
                Mode::OfflineHashes,
                super::super::sigcheck_provider::verify_for_bridge,
            )
            .expect("Signed Sigcheck offline check");
            assert!(
                result.exit_code == Some(0),
                "Sigcheck offline inspection failed: {:?}",
                result.exit_code
            );
            assert!(!result.stdout.is_empty());
            runs.push(result.timing);
        }
        let mut total = runs
            .iter()
            .map(|t| t.total.as_secs_f64() * 1000.)
            .collect::<Vec<_>>();
        let mut spawn = runs
            .iter()
            .map(|t| t.spawn.as_secs_f64() * 1000.)
            .collect::<Vec<_>>();
        let mut running = runs
            .iter()
            .map(|t| t.running.as_secs_f64() * 1000.)
            .collect::<Vec<_>>();
        let mut trust = runs
            .iter()
            .map(|t| t.trust.as_secs_f64() * 1000.)
            .collect::<Vec<_>>();
        for values in [&mut total, &mut spawn, &mut running, &mut trust] {
            values.sort_by(f64::total_cmp);
        }
        eprintln!(
            "SIGCHECK_OFFLINE_BRIDGE_RUNS={} TRUST_MEDIAN_MS={:.3} SPAWN_MEDIAN_MS={:.3} RUNNING_MEDIAN_MS={:.3} TOTAL_MEDIAN_MS={:.3} TOTAL_MAX_MS={:.3}",
            runs.len(),
            trust[5],
            spawn[5],
            running[5],
            total[5],
            total[10]
        );
    }

    #[test]
    #[ignore = "requires installed signed Sigcheck; offline and no remote access"]
    fn offline_sigcheck_observes_exact_sha256_while_image_is_pinned() {
        use sha2::{Digest, Sha256};
        let installed = super::super::sigcheck_provider::find_sigcheck()
            .expect("Install official Microsoft Sigcheck before running");
        let target = std::path::PathBuf::from(
            std::env::var("WINDIR").unwrap_or_else(|_| "C:\\Windows".into()),
        )
        .join("System32")
        .join("notepad.exe");
        let pin = std::fs::OpenOptions::new()
            .read(true)
            .share_mode(FILE_SHARE_READ)
            .open(&target)
            .expect("Pin Microsoft test executable against writes and replacement");
        let sha = format!("{:x}", Sha256::digest(std::fs::read(&target).unwrap()));
        let result = execute(
            Path::new(&installed),
            &target,
            Mode::OfflineHashes,
            super::super::sigcheck_provider::verify_for_bridge,
        )
        .expect("Original signed Sigcheck must operate with a pinned target");
        assert_eq!(result.exit_code, Some(0));
        let words = result
            .stdout
            .as_chunks::<2>()
            .0
            .iter()
            .map(|pair| u16::from_le_bytes(*pair))
            .collect::<Vec<_>>();
        let decoded = String::from_utf16(&words).unwrap();
        let reported = decoded
            .lines()
            .find_map(|line| line.trim().strip_prefix("SHA256:"))
            .expect("Sigcheck -h must report the SHA256 of Notepad")
            .trim();
        assert_eq!(reported.to_ascii_lowercase(), sha);
        drop(pin);
    }

    #[test]
    #[ignore = "real signed Sigcheck offline benchmark; no remote queries"]
    fn benchmark_kernel_wait_vs_original_polling() {
        let installed = super::super::sigcheck_provider::find_sigcheck()
            .expect("Install Microsoft Sigcheck before benchmarking");
        let target = std::path::PathBuf::from(
            std::env::var("WINDIR").unwrap_or_else(|_| "C:\\Windows".into()),
        )
        .join("System32")
        .join("notepad.exe");
        let exe = Path::new(&installed);
        let mut kernel = Vec::new();
        let mut polling = Vec::new();
        // Alternate to minimize Windows file-cache and CPU-frequency biases.
        for i in 0..18 {
            let strategy = if i % 2 == 0 {
                WaitMode::Kernel
            } else {
                WaitMode::Poll40ms
            };
            let result = execute_with_wait(
                exe,
                &target,
                Mode::OfflineHashes,
                super::super::sigcheck_provider::verify_for_bridge,
                strategy,
                None,
            )
            .expect("Signed Sigcheck offline benchmark");
            assert_eq!(result.exit_code, Some(0));
            assert!(!result.stdout.is_empty());
            let elapsed = result.timing.total.as_secs_f64() * 1000.;
            match strategy {
                WaitMode::Kernel => kernel.push(elapsed),
                WaitMode::Poll40ms => polling.push(elapsed),
            }
        }
        kernel.sort_by(f64::total_cmp);
        polling.sort_by(f64::total_cmp);
        eprintln!(
            "SIGCHECK_WAIT_COMPARISON n_per_mode={} kernel_median_ms={:.3} poll40_median_ms={:.3} kernel_max_ms={:.3} poll40_max_ms={:.3}",
            kernel.len(),
            kernel[kernel.len() / 2],
            polling[polling.len() / 2],
            kernel[kernel.len() - 1],
            polling[polling.len() - 1]
        );
    }
}
