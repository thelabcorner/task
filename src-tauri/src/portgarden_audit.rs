//! Explicit, user-triggered completeness comparison against Port Garden's
//! original MIT-licensed audited CIM PowerShell probe. Never on hot path.
//! This reference implementation is intentionally slower than Windows
//! IP Helper; transient port churn is acknowledged in the resulting report.
use serde::Serialize;
use serde_json::Value;
use std::{
    collections::HashSet,
    io::Read,
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};

const SCRIPT: &str = include_str!("../resources/portgarden-fast.ps1");
const AUDIT_TIMEOUT: Duration = Duration::from_secs(45);
const MAX_OUTPUT: u64 = 2 * 1024 * 1024;
const MAX_BINDINGS: usize = 16_000;
const FIELD: char = '\u{001f}';
const RECORD: char = '\u{001e}';

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuditPort {
    pub pid: u32,
    pub port: u16,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuditReport {
    pub elapsed_ms: u64,
    pub fast_census_ms: u64,
    pub native_endpoints: usize,
    pub portgarden_endpoints: usize,
    pub common_endpoints: usize,
    pub only_native: Vec<AuditPort>,
    pub only_portgarden: Vec<AuditPort>,
    pub truncated: bool,
    pub caution: String,
}

fn parse_reference(text: &str) -> Result<HashSet<(u32, u16)>, String> {
    let mut found = None;
    for line in text.lines().map(str::trim) {
        if !line.starts_with('{') {
            continue;
        }
        let Ok(item) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        match item.get("k").and_then(Value::as_str) {
            Some("tb") => found = item.get("v").and_then(Value::as_str).map(str::to_owned),
            Some("e") => return Err("Port Garden CIM listener query failed".into()),
            _ => {}
        }
    }
    let packed = found.ok_or("Missing Port Garden TCP bindings record")?;
    let mut table = HashSet::new();
    for record in packed
        .split(RECORD)
        .filter(|s| !s.is_empty())
        .take(MAX_BINDINGS)
    {
        let mut fields = record.split(FIELD);
        let (Some(port), Some(pid)) = (fields.next(), fields.next()) else {
            continue;
        };
        if let (Ok(port), Ok(pid)) = (port.parse::<u16>(), pid.parse::<u32>())
            && port > 0
            && pid > 0
        {
            table.insert((pid, port));
        }
    }
    Ok(table)
}

#[cfg(windows)]
fn reference_probe() -> Result<String, String> {
    use std::os::windows::process::CommandExt;
    let mut child = Command::new("powershell.exe")
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-NoLogo",
            "-ExecutionPolicy",
            "Bypass",
            "-Command",
            SCRIPT,
        ])
        .creation_flags(0x08000000)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("Cannot start Port Garden reference probe: {e}"))?;
    let stdout = child
        .stdout
        .take()
        .ok_or("Reference probe stdout missing")?;
    let reader = thread::spawn(move || {
        let mut bytes = Vec::new();
        stdout
            .take(MAX_OUTPUT + 1)
            .read_to_end(&mut bytes)
            .map(|_| bytes)
    });
    let started = Instant::now();
    let outcome = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) if started.elapsed() < AUDIT_TIMEOUT => {
                thread::sleep(Duration::from_millis(70))
            }
            _ => break None,
        }
    };
    if outcome.is_none() {
        let _ = child.kill();
        let _ = child.wait();
    }
    let output = reader
        .join()
        .map_err(|_| "Reference reader failed".to_string())?
        .map_err(|e| format!("Cannot read Port Garden output: {e}"))?;
    if output.len() > MAX_OUTPUT as usize {
        return Err("Port Garden reference output exceeded 2 MiB".into());
    }
    if !outcome.is_some_and(|status| status.success()) {
        return Err(
            "Port Garden CIM audit timed out or failed. Live monitoring was unaffected.".into(),
        );
    }
    String::from_utf8(output).map_err(|_| "Reference probe output was not UTF-8".into())
}
#[cfg(not(windows))]
fn reference_probe() -> Result<String, String> {
    Err("Port Garden audit requires Windows".into())
}

pub fn audit() -> Result<AuditReport, String> {
    let started = Instant::now();
    let fast_start = Instant::now();
    let live: HashSet<_> = super::portgarden::enumerate_windows_listeners()?
        .into_iter()
        .map(|item| (item.pid, item.port))
        .collect();
    let fast_census_ms = fast_start.elapsed().as_millis() as u64;
    let output = reference_probe()?;
    let reference = parse_reference(&output)?;
    let mut only_native: Vec<_> = live
        .difference(&reference)
        .map(|(pid, port)| AuditPort {
            pid: *pid,
            port: *port,
        })
        .collect();
    let mut only_portgarden: Vec<_> = reference
        .difference(&live)
        .map(|(pid, port)| AuditPort {
            pid: *pid,
            port: *port,
        })
        .collect();
    only_native.sort_unstable_by_key(|row| (row.port, row.pid));
    only_portgarden.sort_unstable_by_key(|row| (row.port, row.pid));
    let truncated = only_native.len() > 40 || only_portgarden.len() > 40;
    only_native.truncate(40);
    only_portgarden.truncate(40);
    Ok(AuditReport { elapsed_ms: started.elapsed().as_millis() as u64,
        fast_census_ms, native_endpoints: live.len(),
        portgarden_endpoints: reference.len(),
        common_endpoints: live.intersection(&reference).count(),
        only_native, only_portgarden, truncated,
        caution: "The two readers execute at different times. Short-lived listener churn may explain differences; investigate persistent mismatches rather than assuming one source is wrong.".into(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn parses_original_portgarden_records_into_unique_pid_port_pairs() {
        let sample = serde_json::json!({"k":"tb", "v": format!(
            "3000{FIELD}81{FIELD}0.0.0.0{RECORD}3000{FIELD}81{FIELD}::{RECORD}5173{FIELD}91{FIELD}127.0.0.1"
        )}).to_string();
        let found = parse_reference(&sample).unwrap();
        assert_eq!(found.len(), 2);
        assert!(found.contains(&(81, 3000)));
        assert!(found.contains(&(91, 5173)));
    }
    #[test]
    fn original_reference_script_is_bundled_intact() {
        assert!(SCRIPT.contains("MSFT_NetTCPConnection"));
        assert!(SCRIPT.contains("$F = [string][char]0x1f"));
        assert!(SCRIPT.contains("Get-Process -IncludeUserName"));
    }
}
