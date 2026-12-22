//! Deliberate, opt-in, read-only VirusTotal reputation check.
//!
//! Task computes a SHA-256 locally; a report lookup only transmits the hash
//! after a user action. No executable bytes, paths, or command lines uploaded.
//! The user-supplied API key is transient: never persisted, never logged.
//! VirusTotal public keys are NONCOMMERCIAL ONLY: integrators must obey terms.
use serde::Serialize;
#[cfg(windows)]
use sha2::{Digest, Sha256};
#[cfg(windows)]
use std::{
    io::Read,
    sync::{Mutex, OnceLock},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

const MAX_IMAGE_BYTES: u64 = 512 * 1024 * 1024;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HashResult {
    pub sha256: String,
    pub file_size_bytes: u64,
    pub executable_path: String,
    pub file_may_have_changed: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReputationResult {
    pub sha256: String,
    pub found: bool,
    pub malicious: u64,
    pub suspicious: u64,
    pub harmless: u64,
    pub undetected: u64,
    pub engine_total: u64,
    pub last_analysis_date: Option<i64>,
    pub permalink: String,
    /// A native hash-only Sigcheck cache hit; no new VirusTotal request.
    /// Ordinary API and first-time Sigcheck results are always false.
    pub cache_hit: bool,
}

fn valid_sha256(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}
fn report_link(value: &str) -> Option<String> {
    valid_sha256(value).then(|| {
        format!(
            "https://www.virustotal.com/gui/file/{}",
            value.to_ascii_lowercase()
        )
    })
}

// A Sigcheck lookup must inspect exactly the bytes Task hashed. Keeping this
// Windows handle open with FILE_SHARE_READ prevents other processes acquiring
// new write/delete access between hashing and Sigcheck's own file inspection.
#[cfg(windows)]
pub struct PinnedProcessImage {
    pub hash: HashResult,
    _image: std::fs::File,
}

#[cfg(windows)]
fn checked_process_path(pid: u32, started_at: u64) -> Result<String, String> {
    let path = crate::process_metadata::fast_executable_path(pid, started_at)?;
    let bytes = path.as_bytes();
    if path.len() > 4096
        || path.len() < 4
        || !bytes[0].is_ascii_alphabetic()
        || bytes[1] != b':'
        || bytes[2] != b'\\'
    {
        return Err("Only local Windows executables can be hashed".into());
    }
    Ok(path)
}

#[cfg(windows)]
fn pin_file_for_sigcheck(path: &str) -> Result<std::fs::File, String> {
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::Storage::FileSystem::FILE_SHARE_READ;

    // No FILE_SHARE_WRITE or FILE_SHARE_DELETE: deny future writers and file
    // replacement while this handle exists. Existing writers cause fail-closed.
    std::fs::OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ)
        .open(path)
        .map_err(|e| format!("Cannot pin executable against changes during Sigcheck: {e}"))
}

#[cfg(windows)]
pub fn hash_process_image_pinned(pid: u32, started_at: u64) -> Result<PinnedProcessImage, String> {
    let begin = Instant::now();
    let path = checked_process_path(pid, started_at)?;
    let resolved = Instant::now();
    let file = pin_file_for_sigcheck(&path)?;
    let mut reader = file
        .try_clone()
        .map_err(|e| format!("Cannot clone pinned executable for hashing: {e}"))?;
    let opened = Instant::now();
    let hash = hash_open_image(pid, started_at, path, &mut reader)?;
    if std::env::var("TASK_SIGCHECK_TRACE").as_deref() == Ok("1") {
        eprintln!(
            "SIGCHECK_TARGET_HASH path_identity_ms={:.3} pin_open_ms={:.3} read_hash_identity_ms={:.3} total_ms={:.3} bytes={}",
            resolved.duration_since(begin).as_secs_f64() * 1000.,
            opened.duration_since(resolved).as_secs_f64() * 1000.,
            opened.elapsed().as_secs_f64() * 1000.,
            begin.elapsed().as_secs_f64() * 1000.,
            hash.file_size_bytes,
        );
    }
    Ok(PinnedProcessImage { hash, _image: file })
}

#[cfg(windows)]
pub fn hash_process_image(pid: u32, started_at: u64) -> Result<HashResult, String> {
    // This function is invoked *only on click* and must not be sampled.
    let path = checked_process_path(pid, started_at)?;
    let mut file =
        std::fs::File::open(&path).map_err(|e| format!("Cannot read executable: {e}"))?;
    hash_open_image(pid, started_at, path, &mut file)
}

#[cfg(windows)]
fn hash_open_image(
    pid: u32,
    started_at: u64,
    path: String,
    file: &mut std::fs::File,
) -> Result<HashResult, String> {
    let before = file
        .metadata()
        .map_err(|e| format!("Cannot inspect executable: {e}"))?;
    if before.len() == 0 || before.len() > MAX_IMAGE_BYTES {
        return Err("Executable is empty or exceeds the bounded 512 MiB hash limit".into());
    }
    let mut hasher = Sha256::new();
    let mut buffer = [0u8; 64 * 1024];
    let mut read_bytes = 0u64;
    loop {
        let count = file
            .read(&mut buffer)
            .map_err(|e| format!("Cannot hash executable: {e}"))?;
        if count == 0 {
            break;
        }
        read_bytes += count as u64;
        if read_bytes > MAX_IMAGE_BYTES {
            return Err("Executable exceeded hashing size cap".into());
        }
        hasher.update(&buffer[..count]);
    }
    let after = file
        .metadata()
        .map_err(|e| format!("File changed during hashing: {e}"))?;
    if before.len() != after.len()
        || before.modified().ok() != after.modified().ok()
        || read_bytes != before.len()
    {
        return Err("Executable changed during hashing; retry with a stable file.".into());
    }
    // Reject recycled PID after slow disk reads. This is an identity check,
    // not permission to terminate or modify the selected process.
    let latest = crate::process_metadata::observe_creation_ticks(pid)?;
    if crate::process_control::filetime_unix_seconds(latest) != started_at {
        return Err("Process identity changed during hashing; refresh and retry".into());
    }
    Ok(HashResult {
        sha256: format!("{:x}", hasher.finalize()),
        file_size_bytes: read_bytes,
        executable_path: path,
        file_may_have_changed: false,
    })
}
#[cfg(not(windows))]
pub fn hash_process_image(_pid: u32, _started_at: u64) -> Result<HashResult, String> {
    Err("Executable reputation requires Windows".into())
}

#[cfg(windows)]
#[derive(Default)]
struct QueryBudget {
    last: Option<Instant>,
    utc_day: u64,
    today: u32,
}
#[cfg(windows)]
static QUERY_BUDGET: OnceLock<Mutex<QueryBudget>> = OnceLock::new();
#[cfg(windows)]
pub fn virustotal_lookup(hash: &str, key: &str) -> Result<ReputationResult, String> {
    let link = report_link(hash).ok_or_else(|| "Invalid SHA-256".to_string())?;
    if key.trim().is_empty() || key.len() > 256 || key.chars().any(char::is_control) {
        return Err("Enter a valid VirusTotal API key. It is not saved.".into());
    }
    let query_gate = QUERY_BUDGET.get_or_init(|| Mutex::new(QueryBudget::default()));
    // Conservative per-instance budget: <= 3 calls/minute, even if repeated
    // button presses or multiple different process inspections occur.
    {
        let mut budget = query_gate
            .lock()
            .map_err(|_| "Reputation query gate unavailable")?;
        let day = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs()
            / 86400;
        if budget.utc_day != day {
            budget.utc_day = day;
            budget.today = 0;
        }
        if budget.today >= 480 {
            return Err(
                "Task's local VirusTotal daily safety budget (480 queries) has been reached."
                    .into(),
            );
        }
        if budget
            .last
            .is_some_and(|instant| instant.elapsed() < Duration::from_secs(21))
        {
            return Err("VirusTotal cooldown: wait 21 seconds between queries.".into());
        }
        budget.last = Some(Instant::now());
        budget.today += 1;
    }
    let client = reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(9))
        .connect_timeout(Duration::from_secs(3))
        .https_only(true)
        .build()
        .map_err(|_| "Cannot initialize the reputation HTTP client".to_string())?;
    let url = format!(
        "https://www.virustotal.com/api/v3/files/{}",
        hash.to_ascii_lowercase()
    );
    let response = client
        .get(url)
        .header("x-apikey", key)
        .header("accept", "application/json")
        .send()
        .map_err(|e| format!("VirusTotal request unavailable: {e}"))?;
    let status = response.status();
    if status == reqwest::StatusCode::NOT_FOUND {
        return Ok(ReputationResult {
            sha256: hash.to_ascii_lowercase(),
            found: false,
            malicious: 0,
            suspicious: 0,
            harmless: 0,
            undetected: 0,
            engine_total: 0,
            last_analysis_date: None,
            permalink: link,
            cache_hit: false,
        });
    }
    if status == reqwest::StatusCode::TOO_MANY_REQUESTS {
        return Err("VirusTotal rate limit reached (HTTP 429). Retry later.".into());
    }
    if status == reqwest::StatusCode::UNAUTHORIZED || status == reqwest::StatusCode::FORBIDDEN {
        return Err("VirusTotal rejected the API credentials or license.".into());
    }
    if !status.is_success() {
        return Err(format!("VirusTotal response: HTTP {status}"));
    }
    // Hard limit response size even for unexpected or malicious reverse-proxy payloads.
    let mut payload = Vec::new();
    response
        .take(256 * 1024 + 1)
        .read_to_end(&mut payload)
        .map_err(|_| "VirusTotal response could not be read".to_string())?;
    if payload.len() > 256 * 1024 {
        return Err("VirusTotal report exceeded response limit".into());
    }
    let root: serde_json::Value = serde_json::from_slice(&payload)
        .map_err(|_| "VirusTotal returned an invalid report".to_string())?;
    parse_virustotal_report(hash, link, &root)
}

/// Strict parser for the supported, authenticated VirusTotal API v3 schema.
/// Never attribute a score to the requested file unless the response's file
/// identity explicitly matches the SHA-256 that Task transmitted.
fn parse_virustotal_report(
    hash: &str,
    link: String,
    root: &serde_json::Value,
) -> Result<ReputationResult, String> {
    if !valid_sha256(hash) {
        return Err("Invalid requested SHA-256".into());
    }
    let returned_hash = root["data"]["id"]
        .as_str()
        .ok_or("VirusTotal report omitted the file identity")?;
    if !returned_hash.eq_ignore_ascii_case(hash) {
        return Err("VirusTotal returned a report for a different file hash".into());
    }
    let attrs = &root["data"]["attributes"];
    let entries = attrs["last_analysis_stats"]
        .as_object()
        .ok_or("VirusTotal report omitted analysis statistics")?;
    if entries.is_empty() {
        return Err("VirusTotal returned no analysis engine statistics".into());
    }
    let mut total = 0u64;
    for (category, value) in entries {
        let count = value
            .as_u64()
            .ok_or_else(|| format!("VirusTotal returned an invalid {category} engine count"))?;
        total = total
            .checked_add(count)
            .ok_or("VirusTotal engine counts overflowed")?;
    }
    if total == 0 || total > 10_000 {
        return Err("VirusTotal report engine count is implausible".into());
    }
    let number = |category: &str| {
        entries
            .get(category)
            .and_then(serde_json::Value::as_u64)
            .unwrap_or(0)
    };
    Ok(ReputationResult {
        sha256: hash.to_ascii_lowercase(),
        found: true,
        malicious: number("malicious"),
        suspicious: number("suspicious"),
        harmless: number("harmless"),
        undetected: number("undetected"),
        engine_total: total,
        last_analysis_date: attrs["last_analysis_date"].as_i64(),
        permalink: link,
        cache_hit: false,
    })
}
#[cfg(not(windows))]
pub fn virustotal_lookup(_hash: &str, _key: &str) -> Result<ReputationResult, String> {
    Err("VirusTotal integration requires Windows".into())
}

#[cfg(windows)]
pub fn open_report(hash: &str) -> Result<(), String> {
    use windows_sys::Win32::UI::Shell::ShellExecuteW;
    let link = report_link(hash).ok_or_else(|| "Invalid SHA-256".to_string())?;
    let wide: Vec<u16> = link.encode_utf16().chain(Some(0)).collect();
    let verb: Vec<u16> = "open".encode_utf16().chain(Some(0)).collect();
    let result = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            verb.as_ptr(),
            wide.as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            1,
        )
    };
    if (result as isize) <= 32 {
        return Err("Windows could not open the VirusTotal report".into());
    }
    Ok(())
}
#[cfg(not(windows))]
pub fn open_report(_hash: &str) -> Result<(), String> {
    Err("Requires Windows".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn authenticated_report_parser_rejects_identity_mismatch_and_malformed_counts() {
        let sha = "a".repeat(64);
        let link = report_link(&sha).unwrap();
        let mut body = serde_json::json!({
            "data": { "id": sha, "attributes": {
                "last_analysis_stats": {
                    "malicious": 0, "suspicious": 1, "harmless": 50,
                    "undetected": 23, "failure": 2
                }, "last_analysis_date": 1791730000
            }}
        });
        let result = parse_virustotal_report(&sha, link.clone(), &body).unwrap();
        assert_eq!(
            (result.malicious, result.suspicious, result.engine_total),
            (0, 1, 76)
        );
        assert_eq!(result.sha256, sha);
        body["data"]["id"] = serde_json::Value::String("b".repeat(64));
        assert!(
            parse_virustotal_report(&sha, link.clone(), &body)
                .unwrap_err()
                .contains("different file hash")
        );
        body["data"]["id"] = serde_json::Value::String(sha.clone());
        body["data"]["attributes"]["last_analysis_stats"]["malicious"] = serde_json::json!("0");
        assert!(
            parse_virustotal_report(&sha, link.clone(), &body)
                .unwrap_err()
                .contains("invalid malicious")
        );
        body["data"]["attributes"]["last_analysis_stats"] = serde_json::json!({});
        assert!(parse_virustotal_report(&sha, link.clone(), &body).is_err());
        body["data"]["attributes"]["last_analysis_stats"] =
            serde_json::json!({"malicious": 0, "undetected": 0});
        assert!(parse_virustotal_report(&sha, link, &body).is_err());
    }
    #[test]
    fn validates_external_hash_links_without_accepting_untrusted_urls() {
        assert!(
            report_link(&"a".repeat(64))
                .unwrap()
                .starts_with("https://www.virustotal.com/gui/file/")
        );
        assert!(report_link("../bad").is_none());
        assert!(report_link(&"x".repeat(64)).is_none());
        assert!(report_link(&"0".repeat(65)).is_none());
    }
    #[cfg(windows)]
    #[test]
    fn pinned_sigcheck_image_blocks_writers_then_releases_cleanly() {
        use std::io::Write;
        let unique = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let path =
            std::env::temp_dir().join(format!("task-pin-{}-{unique}.bin", std::process::id()));
        {
            let mut file = std::fs::File::create(&path).unwrap();
            file.write_all(b"test bytes").unwrap();
        }
        let pin = pin_file_for_sigcheck(path.to_str().unwrap()).unwrap();
        let denied = std::fs::OpenOptions::new().write(true).open(&path);
        assert!(denied.is_err(), "File writes must be denied while pinned");
        drop(pin);
        let writable = std::fs::OpenOptions::new().write(true).open(&path);
        assert!(writable.is_ok(), "Pin release must restore write access");
        drop(writable);
        std::fs::remove_file(path).unwrap();
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "real Windows Explorer file-hashing benchmark; no network"]
    fn benchmark_explorer_pinned_vs_normal_sha256_no_network() {
        let system = sysinfo::System::new_all();
        let expected =
            std::path::PathBuf::from(std::env::var("WINDIR").unwrap()).join("explorer.exe");
        let (pid, started_at) = system
            .processes()
            .iter()
            .find_map(|(pid, process)| {
                let path = process.exe()?;
                if path
                    .to_string_lossy()
                    .eq_ignore_ascii_case(&expected.to_string_lossy())
                {
                    Some((pid.as_u32(), process.start_time()))
                } else {
                    None
                }
            })
            .expect("A running Microsoft Explorer process is required");
        let mut pinned_ms = Vec::new();
        let mut ordinary_ms = Vec::new();
        let mut reference_hash: Option<String> = None;
        for i in 0..16 {
            let start = Instant::now();
            let report = if i % 2 == 0 {
                hash_process_image_pinned(pid, started_at).unwrap().hash
            } else {
                hash_process_image(pid, started_at).unwrap()
            };
            if let Some(ref expected) = reference_hash {
                assert_eq!(report.sha256, *expected);
            } else {
                reference_hash = Some(report.sha256.clone());
            }
            let elapsed_ms = start.elapsed().as_secs_f64() * 1000.;
            if i % 2 == 0 {
                pinned_ms.push(elapsed_ms);
            } else {
                ordinary_ms.push(elapsed_ms);
            }
        }
        pinned_ms.sort_by(f64::total_cmp);
        ordinary_ms.sort_by(f64::total_cmp);
        eprintln!(
            "EXPLORER_HASH bytes={} n_each={} pinned_median_ms={:.3} ordinary_median_ms={:.3} pinned_max_ms={:.3} ordinary_max_ms={:.3}",
            std::fs::metadata(expected).unwrap().len(),
            pinned_ms.len(),
            pinned_ms[4],
            ordinary_ms[4],
            pinned_ms[7],
            ordinary_ms[7],
        );
    }

    #[cfg(windows)]
    #[test]
    fn computes_real_sha256_for_our_own_running_executable_without_network_or_upload() {
        use windows_sys::Win32::{
            Foundation::FILETIME,
            System::Threading::{GetCurrentProcess, GetProcessTimes},
        };
        let blank = || FILETIME {
            dwLowDateTime: 0,
            dwHighDateTime: 0,
        };
        let (mut created, mut exited, mut kernel, mut user) = (blank(), blank(), blank(), blank());
        assert_ne!(
            unsafe {
                GetProcessTimes(
                    GetCurrentProcess(),
                    &mut created,
                    &mut exited,
                    &mut kernel,
                    &mut user,
                )
            },
            0
        );
        let ticks = (u64::from(created.dwHighDateTime) << 32) | u64::from(created.dwLowDateTime);
        let started = crate::process_control::filetime_unix_seconds(ticks);
        let data = hash_process_image(std::process::id(), started)
            .expect("Self executable must be locally hashable");
        assert_eq!(data.sha256.len(), 64);
        assert!(data.sha256.bytes().all(|byte| byte.is_ascii_hexdigit()));
        assert!(data.file_size_bytes > 0);
        assert!(!data.file_may_have_changed);
        // The stricter Sigcheck path hashes identical bytes and retains the
        // executable handle for its child process's entire inspection.
        let pinned = hash_process_image_pinned(std::process::id(), started)
            .expect("Running executable must be pinnable for signed Sigcheck");
        assert_eq!(pinned.hash.sha256, data.sha256);
        assert_eq!(pinned.hash.file_size_bytes, data.file_size_bytes);
        // Invalid credentials must be rejected BEFORE any network activity.
        assert!(virustotal_lookup(&data.sha256, "").is_err());
    }
}
