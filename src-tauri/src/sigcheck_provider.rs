//! Keyless reputation via Microsoft Sysinternals Sigcheck.
//! Downloads the official ZIP only upon an explicitly consented request.
//! Never bundled, downloaded at startup, or run in the process sampler.
use crate::process_reputation::ReputationResult;
use std::path::PathBuf;

const SIGCHECK_ARCHIVE_URL: &str = "https://download.sysinternals.com/files/Sigcheck.zip";
#[cfg(windows)]
const MAX_ARCHIVE_BYTES: u64 = 8 * 1024 * 1024;
#[cfg(windows)]
const MAX_EXECUTABLE_BYTES: u64 = 16 * 1024 * 1024;

#[cfg(windows)]
fn managed_directory() -> Result<PathBuf, String> {
    let base =
        std::env::var_os("LOCALAPPDATA").ok_or("Windows LocalAppData directory is unavailable")?;
    Ok(PathBuf::from(base)
        .join("Task")
        .join("Tools")
        .join("Sysinternals")
        .join("Sigcheck"))
}

#[cfg(windows)]
fn managed_binary() -> Result<PathBuf, String> {
    Ok(managed_directory()?.join(binary_name()))
}

#[cfg(windows)]
fn binary_name() -> &'static str {
    if cfg!(target_arch = "aarch64") {
        "sigcheck64a.exe"
    } else if cfg!(target_pointer_width = "64") {
        "sigcheck64.exe"
    } else {
        "sigcheck.exe"
    }
}

pub fn find_sigcheck() -> Option<String> {
    #[cfg(windows)]
    if let Ok(path) = managed_binary()
        && path.is_file()
    {
        return Some(path.to_string_lossy().into_owned());
    }
    let mut roots = Vec::new();
    for key in ["ProgramFiles", "ProgramFiles(x86)"] {
        if let Some(value) = std::env::var_os(key) {
            let root = PathBuf::from(value);
            roots.push(root.join("Sysinternals"));
            roots.push(root.join("SysinternalsSuite"));
        }
    }
    if let Some(home) = std::env::var_os("USERPROFILE") {
        roots.push(PathBuf::from(home).join("scoop/apps/sigcheck/current"));
    }
    for root in roots {
        for name in ["sigcheck64.exe", "sigcheck64a.exe", "sigcheck.exe"] {
            let file = root.join(name);
            if file.is_file() {
                return Some(file.to_string_lossy().into_owned());
            }
        }
    }
    None
}

#[cfg(windows)]
fn verify_microsoft_signature(exe: &std::path::Path) -> Result<(), String> {
    crate::authenticode_native::verify_microsoft_signature(exe)
}

// Session-only, content-addressed reputation cache. Never persisted. A repeat
// explicit lookup of the identical executable does not need another remote VT
// request or Sigcheck subprocess. Unknown reports expire sooner than known.
#[cfg(windows)]
struct CachedReputation {
    report: ReputationResult,
    recorded: std::time::Instant,
}
#[cfg(windows)]
static REPUTATION_CACHE: std::sync::OnceLock<
    std::sync::Mutex<std::collections::HashMap<String, CachedReputation>>,
> = std::sync::OnceLock::new();

#[cfg(windows)]
fn reputation_ttl(found: bool) -> std::time::Duration {
    std::time::Duration::from_secs(if found { 30 * 60 } else { 2 * 60 })
}

#[cfg(windows)]
fn cached_reputation(hash: &str) -> Option<ReputationResult> {
    let cache = REPUTATION_CACHE.get_or_init(|| std::sync::Mutex::new(Default::default()));
    let mut entries = cache.lock().ok()?;
    entries.retain(|_, entry| entry.recorded.elapsed() < reputation_ttl(entry.report.found));
    entries.get(hash).map(|entry| entry.report.clone())
}

#[cfg(windows)]
fn remember_reputation(report: &ReputationResult) {
    const MAX_REPORTS: usize = 256;
    let cache = REPUTATION_CACHE.get_or_init(|| std::sync::Mutex::new(Default::default()));
    let Ok(mut entries) = cache.lock() else {
        return;
    };
    entries.retain(|_, entry| entry.recorded.elapsed() < reputation_ttl(entry.report.found));
    if entries.len() >= MAX_REPORTS
        && !entries.contains_key(&report.sha256)
        && let Some(oldest) = entries
            .iter()
            .min_by_key(|(_, entry)| entry.recorded)
            .map(|(hash, _)| hash.clone())
    {
        entries.remove(&oldest);
    }
    entries.insert(
        report.sha256.clone(),
        CachedReputation {
            report: report.clone(),
            recorded: std::time::Instant::now(),
        },
    );
}

// Automatic reputation queries have a process-wide native safety budget,
// including across WebView reloads. Manual inspector requests are separate.
#[cfg(windows)]
#[derive(Default)]
struct AutoBudget {
    utc_day: u64,
    attempts: u32,
    previous: Option<std::time::Instant>,
}
#[cfg(windows)]
static AUTO_BUDGET: std::sync::OnceLock<std::sync::Mutex<AutoBudget>> = std::sync::OnceLock::new();

#[cfg(windows)]
fn claim_automatic_request() -> Result<(), String> {
    use std::time::{Duration, SystemTime, UNIX_EPOCH};
    let day = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| "Cannot establish UTC day for VirusTotal limiting")?
        .as_secs()
        / 86_400;
    let mut budget = AUTO_BUDGET
        .get_or_init(|| std::sync::Mutex::new(AutoBudget::default()))
        .lock()
        .map_err(|_| "Automatic VirusTotal safety budget unavailable")?;
    if budget.utc_day != day {
        budget.utc_day = day;
        budget.attempts = 0;
    }
    if budget.attempts >= 400 {
        return Err("Automatic VirusTotal daily safety budget reached (400 requests)".into());
    }
    if budget
        .previous
        .is_some_and(|at| at.elapsed() < Duration::from_secs(22))
    {
        return Err("Automatic Sigcheck cooldown; retry after the next rate-limit interval".into());
    }
    budget.attempts += 1;
    budget.previous = Some(std::time::Instant::now());
    Ok(())
}

/// Direct Windows Authenticode verification was measured to be faster than
/// hashing the full image for the old trust cache (warm 3.9–5.7 ms vs
/// 13.6–20.2 ms median on the test machine). It is also stronger: each lookup
/// revalidates Microsoft's signer and the actual executable's integrity.
/// The bridge pins the file against writers/replacement across verification
/// and CreateProcess; no mutable global trust cache is needed.
#[cfg(windows)]
fn verify_sigcheck_for_execution(exe: &std::path::Path) -> Result<(), String> {
    let length = std::fs::metadata(exe)
        .map_err(|e| format!("Sigcheck executable metadata unavailable: {e}"))?
        .len();
    if length == 0 || length > MAX_EXECUTABLE_BYTES {
        return Err("Sigcheck binary outside verified size budget".into());
    }
    verify_microsoft_signature(exe)
}

#[cfg(all(windows, test))]
pub(crate) fn verify_for_bridge(exe: &std::path::Path) -> Result<(), String> {
    verify_sigcheck_for_execution(exe)
}

#[cfg(windows)]
fn extract_signed_binary(archive: &[u8], destination: &std::path::Path) -> Result<(), String> {
    use std::{
        fs::OpenOptions,
        io::{Cursor, Read, Write},
    };
    // Exact ZIP entry selection avoids path traversal. Bound inflated size
    // independently of the compressed download limit to prevent ZIP bombs.
    let mut zip = zip::ZipArchive::new(Cursor::new(archive))
        .map_err(|_| "Official Sigcheck download is not a valid ZIP archive")?;
    let mut entry = zip
        .by_name(binary_name())
        .map_err(|_| "Sigcheck archive does not contain the required Windows executable")?;
    if entry.is_dir() || entry.size() == 0 || entry.size() > MAX_EXECUTABLE_BYTES {
        return Err("Sigcheck executable has an invalid size".into());
    }
    let mut binary = Vec::with_capacity(entry.size() as usize);
    entry
        .by_ref()
        .take(MAX_EXECUTABLE_BYTES + 1)
        .read_to_end(&mut binary)
        .map_err(|_| "Cannot extract Sigcheck executable")?;
    if binary.is_empty() || binary.len() as u64 > MAX_EXECUTABLE_BYTES || !binary.starts_with(b"MZ")
    {
        return Err("Sigcheck archive contains an invalid executable".into());
    }
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(destination)
        .map_err(|error| format!("Cannot stage Sigcheck installation: {error}"))?;
    file.write_all(&binary)
        .map_err(|error| format!("Cannot save Sigcheck: {error}"))?;
    file.sync_all()
        .map_err(|error| format!("Cannot flush Sigcheck: {error}"))?;
    drop(file);
    verify_microsoft_signature(destination)
}

/// Downloads only after explicit user consent to the license and lookup.
/// Installs under LocalAppData without elevation, shell execution or PATH edits.
#[cfg(windows)]
pub fn ensure_sigcheck(accepted_terms: bool) -> Result<String, String> {
    use std::{
        fs,
        io::Read,
        time::{Duration, SystemTime, UNIX_EPOCH},
    };
    if !accepted_terms {
        return Err(
            "Accept Microsoft's license and VirusTotal terms before installing Sigcheck".into(),
        );
    }
    if let Some(found) = find_sigcheck()
        && verify_sigcheck_for_execution(std::path::Path::new(&found)).is_ok()
    {
        return Ok(found);
    }
    let target = managed_binary()?;
    let folder = target
        .parent()
        .ok_or("Sigcheck installation directory unavailable")?;
    fs::create_dir_all(folder).map_err(|e| format!("Cannot create Sigcheck directory: {e}"))?;
    let client = reqwest::blocking::Client::builder()
        .https_only(true)
        .connect_timeout(Duration::from_secs(6))
        .timeout(Duration::from_secs(30))
        .redirect(reqwest::redirect::Policy::limited(3))
        .build()
        .map_err(|e| format!("Cannot initialize Sigcheck downloader: {e}"))?;
    let response = client
        .get(SIGCHECK_ARCHIVE_URL)
        .send()
        .and_then(reqwest::blocking::Response::error_for_status)
        .map_err(|e| format!("Cannot download Sigcheck from Microsoft: {e}"))?;
    if response
        .content_length()
        .is_some_and(|size| size > MAX_ARCHIVE_BYTES)
    {
        return Err("Sigcheck download exceeds the archive size limit".into());
    }
    let mut data = Vec::new();
    response
        .take(MAX_ARCHIVE_BYTES + 1)
        .read_to_end(&mut data)
        .map_err(|e| format!("Sigcheck download failed: {e}"))?;
    if data.len() as u64 > MAX_ARCHIVE_BYTES {
        return Err("Sigcheck download exceeded the archive size limit".into());
    }
    let unique = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let staging = folder.join(format!(".sigcheck-{}-{unique}.exe", std::process::id()));
    let result = (|| {
        extract_signed_binary(&data, &staging)?;
        // Replace only Task's own cache, after successful publisher verification.
        if target.exists() {
            fs::remove_file(&target).map_err(|e| format!("Cannot replace Sigcheck: {e}"))?;
        }
        fs::rename(&staging, &target).map_err(|e| format!("Cannot install Sigcheck: {e}"))?;
        Ok(target.to_string_lossy().into_owned())
    })();
    let _ = fs::remove_file(&staging);
    result
}
#[cfg(not(windows))]
pub fn ensure_sigcheck(_accepted_terms: bool) -> Result<String, String> {
    Err("Automatic Sigcheck installation requires Windows".into())
}

fn resolve_sigcheck(path: &str) -> Result<PathBuf, String> {
    let path =
        if path.trim().is_empty() {
            PathBuf::from(find_sigcheck().ok_or(
                "Microsoft Sigcheck was not found. Install it and enter its absolute path.",
            )?)
        } else {
            PathBuf::from(path.trim().trim_matches('"'))
        };
    let allowed = path
        .file_name()
        .and_then(|v| v.to_str())
        .is_some_and(|file| {
            ["sigcheck64.exe", "sigcheck64a.exe", "sigcheck.exe"]
                .iter()
                .any(|name| file.eq_ignore_ascii_case(name))
        });
    if !allowed || !path.is_absolute() || !path.is_file() {
        return Err("Select an existing absolute path to Microsoft's Sigcheck executable.".into());
    }
    Ok(path)
}

/// Distinguish a true 0/N reputation from an unknown or malformed report.
/// Sigcheck 2.92 writes UTF-16LE when stdout is redirected to a pipe.
/// Treating this as UTF-8 produces interleaved NULs and invalid VT results.
pub(crate) fn decode_output(bytes: &[u8]) -> Result<String, String> {
    if bytes.len() > 128 * 1024 {
        return Err("Sigcheck output too large".into());
    }
    let bom = bytes.starts_with(&[0xff, 0xfe]);
    let looks_utf16 = bytes.len() >= 8
        && bytes
            .as_chunks::<2>()
            .0
            .iter()
            .take(24)
            .filter(|pair| pair[1] == 0)
            .count()
            >= 3;
    if bom || looks_utf16 {
        let data = if bom { &bytes[2..] } else { bytes };
        if !data.len().is_multiple_of(2) {
            return Err("Malformed UTF-16LE output".into());
        }
        let words = data
            .as_chunks::<2>()
            .0
            .iter()
            .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
            .collect::<Vec<_>>();
        return String::from_utf16(&words).map_err(|_| "Invalid UTF-16LE Sigcheck output".into());
    }
    String::from_utf8(bytes.to_vec()).map_err(|_| "Invalid UTF-8 Sigcheck output".into())
}

pub(crate) fn parse_detection(output: &str) -> Result<Option<(u64, u64)>, String> {
    let mut observed: Option<Option<(u64, u64)>> = None;
    for line in output.lines() {
        let line = line.trim();
        if !line.to_ascii_lowercase().starts_with("vt detection:") {
            continue;
        }
        if observed.is_some() {
            return Err("Sigcheck output contains multiple VirusTotal detection fields".into());
        }
        let raw = line
            .split_once(':')
            .map(|(_, value)| value.trim())
            .unwrap_or("");
        if raw.eq_ignore_ascii_case("unknown") {
            observed = Some(None);
            continue;
        }
        if raw
            .to_ascii_lowercase()
            .contains("a device attached to the system is not functioning")
        {
            return Err("The Sigcheck VirusTotal provider returned Windows error 31; no reputation result was obtained. Please retry later or use your own VirusTotal API credentials.".into());
        }
        let (a, b) = raw
            .split_once('/')
            .ok_or("Invalid Sigcheck VirusTotal format")?;
        let hits = a
            .trim()
            .parse::<u64>()
            .map_err(|_| "Invalid VT detection count")?;
        let engines = b
            .trim()
            .parse::<u64>()
            .map_err(|_| "Invalid VT engine count")?;
        if engines == 0 || hits > engines || engines > 10_000 {
            return Err("Invalid VT counts".into());
        }
        observed = Some(Some((hits, engines)));
    }
    if let Some(value) = observed {
        return Ok(value);
    }
    if output
        .to_ascii_lowercase()
        .contains("not found in virustotal")
    {
        return Ok(None);
    }
    Err("Sigcheck did not return a VirusTotal report".into())
}

/// Bind Sigcheck's own observed SHA-256 to the independently hashed, pinned
/// target. This detects unexpected path resolution, pre-existing writable
/// mappings, or other cases where pinning alone is not enough to prove that
/// the external tool inspected the exact bytes that Task attributed the score
/// to. Vendor output comes from -h in the *same* invocation as -v.
fn verify_report_subject(output: &str, expected_sha256: &str) -> Result<(), String> {
    if expected_sha256.len() != 64 || !expected_sha256.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("Invalid expected process SHA-256".into());
    }
    let mut observed: Option<&str> = None;
    for line in output.lines() {
        let Some((key, raw)) = line.trim().split_once(':') else {
            continue;
        };
        if !key.eq_ignore_ascii_case("SHA256") {
            continue;
        }
        let value = raw.trim();
        if observed.is_some() {
            return Err("Sigcheck output contains multiple SHA-256 identities".into());
        }
        if value.len() != 64 || !value.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err("Sigcheck returned a malformed file SHA-256".into());
        }
        observed = Some(value);
    }
    let observed = observed.ok_or("Sigcheck omitted the inspected file SHA-256")?;
    if !observed.eq_ignore_ascii_case(expected_sha256) {
        return Err("Sigcheck inspected file bytes that do not match Task's pinned SHA-256; reputation was discarded".into());
    }
    // When Sigcheck supplies its own VT link, the 64-hex identifier must also
    // resolve to the same hash. Unknown entries may legitimately have n/a.
    for line in output.lines() {
        let Some((key, raw)) = line.trim().split_once(':') else {
            continue;
        };
        if !key.eq_ignore_ascii_case("VT link") {
            continue;
        }
        let link = raw.trim();
        if link.eq_ignore_ascii_case("n/a") || link.is_empty() {
            continue;
        }
        let Some(tail) = link.strip_prefix("https://www.virustotal.com/gui/file/") else {
            return Err("Sigcheck returned an unexpected VirusTotal link".into());
        };
        let Some(hash) = tail.get(..64) else {
            return Err("Sigcheck VirusTotal link lacks a complete SHA-256".into());
        };
        if !hash.eq_ignore_ascii_case(expected_sha256)
            || !tail
                .as_bytes()
                .get(64)
                .is_none_or(|b| *b == b'/' || *b == b'?' || *b == b'#')
        {
            return Err("Sigcheck VirusTotal link does not match Task's pinned SHA-256".into());
        }
    }
    Ok(())
}

#[cfg(windows)]
pub fn query(
    pid: u32,
    started_at: u64,
    path: &str,
    accepted_terms: bool,
) -> Result<ReputationResult, String> {
    query_inner(pid, started_at, path, accepted_terms, false, None)
}

#[cfg(windows)]
pub fn query_automatic(
    pid: u32,
    started_at: u64,
    path: &str,
    accepted_terms: bool,
    creation_ticks: &str,
) -> Result<ReputationResult, String> {
    let ticks = creation_ticks
        .parse::<u64>()
        .map_err(|_| "Automatic VirusTotal lookups require exact process creation identity")?;
    if ticks == 0 {
        return Err("Invalid exact process creation identity".into());
    }
    query_inner(pid, started_at, path, accepted_terms, true, Some(ticks))
}

#[cfg(windows)]
fn query_inner(
    pid: u32,
    started_at: u64,
    path: &str,
    accepted_terms: bool,
    automatic: bool,
    exact_ticks: Option<u64>,
) -> Result<ReputationResult, String> {
    if !accepted_terms {
        return Err("Accept VirusTotal terms and Microsoft's Sigcheck license first.".into());
    }
    if let Some(expected) = exact_ticks
        && (crate::process_control::creation_ticks(pid)? != expected
            || crate::process_control::filetime_unix_seconds(expected) != started_at)
    {
        return Err("Process identity changed before automatic reputation inspection".into());
    }
    // Reputation is attached to exact process creation identity and SHA-256,
    // never a potentially reused PID, name, path, or modification timestamp.
    let pinned_image = crate::process_reputation::hash_process_image_pinned(pid, started_at)?;
    if let Some(expected) = exact_ticks
        && crate::process_control::creation_ticks(pid)? != expected
    {
        return Err("Process identity changed during automatic reputation inspection".into());
    }
    let hash = &pinned_image.hash;
    if let Some(mut report) = cached_reputation(&hash.sha256) {
        report.cache_hit = true;
        return Ok(report);
    }
    let executable = if path.trim().is_empty() {
        if let Some(existing) = find_sigcheck() {
            // Signed-publisher verification happens once, under an exclusive
            // writer-denying pin, inside the bridge. Do not preverify an
            // existing binary only to verify it again in CreateProcess.
            // Corrupt installations fail closed rather than being replaced
            // without a separate, explicit repair action.
            PathBuf::from(existing)
        } else {
            PathBuf::from(ensure_sigcheck(accepted_terms)?)
        }
    } else {
        resolve_sigcheck(path)?
    };
    if automatic {
        claim_automatic_request()?;
    }
    let execution = crate::sigcheck_bridge::execute(
        &executable,
        std::path::Path::new(&hash.executable_path),
        crate::sigcheck_bridge::Mode::VirusTotal,
        verify_sigcheck_for_execution,
    )?;
    // Hold the target pin for the entire child inspection. Windows sharing
    // prevents ordinary new file writes/replacements; existing writable
    // mappings or privileged filesystem operations are outside this guarantee.
    if std::env::var("TASK_SIGCHECK_TRACE").as_deref() == Ok("1") {
        // Opt-in timing telemetry only; deliberately excludes file paths,
        // fingerprints, output bytes, and other sensitive contents.
        let t = execution.timing;
        let c = execution.counters.unwrap_or_default();
        eprintln!(
            "SIGCHECK_BRIDGE trust_ms={:.3} spawn_ms={:.3} running_ms={:.3} collect_ms={:.3} total_ms={:.3} child_user_cpu_ms={:.3} child_kernel_cpu_ms={:.3} io_read_ops={} io_write_ops={} io_read_bytes={} io_write_bytes={} cpu_counters_available={} io_counters_available={} stderr_bytes={}",
            t.trust.as_secs_f64() * 1000.,
            t.spawn.as_secs_f64() * 1000.,
            t.running.as_secs_f64() * 1000.,
            t.collect.as_secs_f64() * 1000.,
            t.total.as_secs_f64() * 1000.,
            c.user_cpu.as_secs_f64() * 1000.,
            c.kernel_cpu.as_secs_f64() * 1000.,
            c.read_operations,
            c.write_operations,
            c.read_bytes,
            c.written_bytes,
            execution.counters.is_some(),
            c.io_available,
            execution.stderr.len(),
        );
    }
    let stdout = decode_output(&execution.stdout)?;
    verify_report_subject(&stdout, &hash.sha256)?;
    let detection = parse_detection(&stdout)?;
    if execution.exit_code != Some(0) && detection.is_none() {
        return Err(format!(
            "Sigcheck returned no valid reputation report (exit code {:?})",
            execution.exit_code
        ));
    }
    let (found, malicious, engine_total) = match detection {
        Some((hits, total)) => (true, hits, total),
        None => (false, 0, 0),
    };
    let report = ReputationResult {
        sha256: hash.sha256.clone(),
        found,
        malicious,
        suspicious: 0,
        harmless: 0,
        undetected: 0,
        engine_total,
        last_analysis_date: None,
        permalink: format!("https://www.virustotal.com/gui/file/{}", hash.sha256),
        cache_hit: false,
    };
    remember_reputation(&report);
    Ok(report)
}
#[cfg(not(windows))]
pub fn query(
    _pid: u32,
    _started_at: u64,
    _path: &str,
    _accepted_terms: bool,
) -> Result<ReputationResult, String> {
    Err("Sigcheck requires Windows".into())
}
#[cfg(not(windows))]
pub fn query_automatic(
    _pid: u32,
    _started_at: u64,
    _path: &str,
    _accepted_terms: bool,
    _creation_ticks: &str,
) -> Result<ReputationResult, String> {
    Err("Sigcheck requires Windows".into())
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn binds_vendor_inspection_and_virustotal_link_to_pinned_sha256() {
        let hash = "ab".repeat(32);
        let other = "cd".repeat(32);
        let valid = format!(
            "C:\\Windows\\notepad.exe:\r\n SHA256:  {hash}\r\n VT detection: 0/76\r\n VT link: https://www.virustotal.com/gui/file/{hash}/detection\r\n",
        );
        assert!(verify_report_subject(&valid, &hash.to_uppercase()).is_ok());
        let variant = valid.replace(&hash, &hash.to_uppercase());
        assert!(verify_report_subject(&variant, &hash).is_ok());
        assert!(verify_report_subject(&valid.replace(&hash, &other), &hash).is_err());
        assert!(
            verify_report_subject(
                &valid.replace(&format!("gui/file/{hash}"), &format!("gui/file/{other}"),),
                &hash
            )
            .unwrap_err()
            .contains("link does not match")
        );
        assert!(
            verify_report_subject(
                &valid.replace(&format!("SHA256:  {hash}"), "SHA256:  not-a-valid-hash",),
                &hash
            )
            .is_err()
        );
        assert!(
            verify_report_subject(&valid.replace(&format!("SHA256:  {hash}"), "",), &hash).is_err()
        );
        assert!(verify_report_subject(&format!("{valid}\r\nSHA256: {hash}"), &hash).is_err());
        assert!(verify_report_subject(&valid, "short").is_err());
        assert!(
            verify_report_subject(
                &format!("SHA256: {hash}\r\nVT detection: Unknown\r\nVT link: n/a"),
                &hash,
            )
            .is_ok()
        );
        assert!(
            verify_report_subject(
                &valid.replace("https://www.virustotal.com/", "https://example.test/"),
                &hash,
            )
            .is_err()
        );
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "live external service access: requires TASK_VT_LIVE=1 and explicit consent"]
    fn integration_live_known_microsoft_explorer_only() {
        assert_eq!(
            std::env::var("TASK_VT_LIVE").as_deref(),
            Ok("1"),
            "A live VirusTotal test requires an explicit environment opt-in"
        );
        let system = sysinfo::System::new_all();
        let candidate = system
            .processes()
            .iter()
            .find_map(|(pid, process)| {
                let path = process.exe()?.to_str()?;
                let root = std::env::var("WINDIR").ok()?;
                let expected = std::path::PathBuf::from(root).join("explorer.exe");
                if path.eq_ignore_ascii_case(&expected.to_string_lossy()) {
                    Some((pid.as_u32(), process.start_time()))
                } else {
                    None
                }
            })
            .expect("A running standard Windows Explorer executable is required");
        let image = crate::process_reputation::hash_process_image(candidate.0, candidate.1)
            .expect("Native pinned-process identity hashing");
        eprintln!(
            "Live test subject: Microsoft Windows explorer.exe ({} bytes)",
            image.file_size_bytes
        );
        let start = std::time::Instant::now();
        match query(candidate.0, candidate.1, "", true) {
            Ok(result) => {
                assert_eq!(
                    result.sha256, image.sha256,
                    "VirusTotal verdict must be bound to the current executable SHA256"
                );
                eprintln!(
                    "Live Sigcheck success: found={} detections={} engines={} elapsed_ms={:.2}",
                    result.found,
                    result.malicious,
                    result.engine_total,
                    start.elapsed().as_secs_f64() * 1000.
                );
            }
            Err(error) => panic!(
                "LIVE_SIGCHECK_FAILED elapsed_ms={:.2}: {error}",
                start.elapsed().as_secs_f64() * 1000.
            ),
        }
    }
    #[cfg(windows)]
    #[test]
    fn session_cache_is_content_addressed_and_bounded() {
        let hash = "f".repeat(64);
        let sample = ReputationResult {
            sha256: hash.clone(),
            found: true,
            malicious: 2,
            suspicious: 0,
            harmless: 0,
            undetected: 0,
            engine_total: 76,
            last_analysis_date: None,
            permalink: format!("https://www.virustotal.com/gui/file/{hash}"),
            cache_hit: false,
        };
        remember_reputation(&sample);
        let cached = cached_reputation(&hash).expect("fresh report must be reused");
        assert_eq!(cached.malicious, 2);
        assert_eq!(cached.engine_total, 76);
        assert!(
            cached_reputation(&"e".repeat(64)).is_none(),
            "Never reuse by executable name or process ID"
        );
        let state = REPUTATION_CACHE.get().unwrap();
        let mut entries = state.lock().unwrap();
        entries.get_mut(&hash).unwrap().recorded =
            std::time::Instant::now() - reputation_ttl(true) - std::time::Duration::from_secs(1);
        drop(entries);
        assert!(
            cached_reputation(&hash).is_none(),
            "Expired reputation must be removed before another remote lookup"
        );
    }
    #[test]
    fn keyless_parser_distinguishes_unknown_and_errors() {
        assert_eq!(
            parse_detection("VT detection: 0/76\r\nVT link: something").unwrap(),
            Some((0, 76))
        );
        assert_eq!(
            parse_detection("VT detection:\t12/73").unwrap(),
            Some((12, 73))
        );
        assert_eq!(parse_detection("VT detection: Unknown").unwrap(), None);
        assert!(parse_detection("VT detection: 0/76\r\nVT detection: 0/76").is_err());
        assert!(parse_detection("VT detection: Unknown\r\nVT detection: 0/76").is_err());
        assert!(parse_detection("VT detection: 75/74").is_err());
        assert!(parse_detection("Verified: Signed").is_err());
        assert!(parse_detection("VT detection:\tA device attached to the system is not functioning.\r\nVT link:\tn/a")
            .unwrap_err().contains("Windows error 31"));
    }
    #[cfg(windows)]
    #[test]
    fn install_never_downloads_without_explicit_terms_consent() {
        assert!(ensure_sigcheck(false).is_err());
        assert_eq!(
            SIGCHECK_ARCHIVE_URL,
            "https://download.sysinternals.com/files/Sigcheck.zip"
        );
    }
    #[cfg(windows)]
    #[test]
    fn rejects_forged_or_traversing_zip_content_without_installing() {
        use std::{
            fs,
            io::{Cursor, Write},
        };
        let mut bytes = Cursor::new(Vec::new());
        {
            let mut zip = zip::ZipWriter::new(&mut bytes);
            zip.start_file(
                "../../outside.exe",
                zip::write::SimpleFileOptions::default(),
            )
            .unwrap();
            zip.write_all(b"MZ").unwrap();
            zip.finish().unwrap();
        }
        let destination = std::env::temp_dir().join(format!(
            "task-sigcheck-{}-untrusted.exe",
            std::process::id()
        ));
        let _ = fs::remove_file(&destination);
        assert!(extract_signed_binary(bytes.get_ref(), &destination).is_err());
        assert!(
            !destination.exists(),
            "Untrusted archive must never write a file"
        );
        // A matching name with an invalid Portable Executable is rejected
        // before the signer verifier or subprocess could execute it.
        let mut bytes = Cursor::new(Vec::new());
        {
            let mut zip = zip::ZipWriter::new(&mut bytes);
            zip.start_file(binary_name(), zip::write::SimpleFileOptions::default())
                .unwrap();
            zip.write_all(b"definitely-not-a-portable-executable")
                .unwrap();
            zip.finish().unwrap();
        }
        assert!(extract_signed_binary(bytes.get_ref(), &destination).is_err());
        assert!(!destination.exists());
    }
    #[cfg(windows)]
    #[test]
    #[ignore = "manual signed binary verification benchmark"]
    fn benchmark_signature_first_vs_warm() {
        use std::time::Instant;
        let found = find_sigcheck().expect("Install Microsoft Sigcheck before benchmarking");
        let exe = std::path::Path::new(&found);
        let start = Instant::now();
        verify_sigcheck_for_execution(exe).expect("Sigcheck Microsoft Authenticode");
        let initial = start.elapsed().as_secs_f64() * 1000.;
        let mut repeated = Vec::new();
        for _ in 0..15 {
            let start = Instant::now();
            verify_sigcheck_for_execution(exe).expect("Actual Microsoft signature on each call");
            repeated.push(start.elapsed().as_secs_f64() * 1000.);
        }
        repeated.sort_by(f64::total_cmp);
        eprintln!("BENCH_SIGCHECK_AUTHENTICODE_FIRST_MS={initial:.3}");
        eprintln!(
            "BENCH_SIGCHECK_AUTHENTICODE_WARM_MEDIAN_MS={:.3}",
            repeated[7]
        );
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "manual signed Sigcheck trust-path benchmark; offline"]
    fn benchmark_native_authenticode_vs_cached_digest() {
        use sha2::{Digest, Sha256};
        use std::time::Instant;
        let installed = find_sigcheck().expect("Sigcheck installed");
        let exe = std::path::Path::new(&installed);
        verify_sigcheck_for_execution(exe).unwrap();
        // Legacy full-file digest comparison, test-only. The original cache
        // also required byte-for-byte digest comparison on every query.
        let expected: [u8; 32] = Sha256::digest(std::fs::read(exe).unwrap()).into();
        let mut full_trust = Vec::new();
        let mut cached_digest = Vec::new();
        for round in 0..24 {
            let start = Instant::now();
            if round % 2 == 0 {
                verify_sigcheck_for_execution(exe).expect("Authenticode must verify");
                full_trust.push(start.elapsed().as_secs_f64() * 1000.);
            } else {
                let got: [u8; 32] = Sha256::digest(std::fs::read(exe).unwrap()).into();
                assert_eq!(got, expected, "Test file bytes changed mid-benchmark");
                cached_digest.push(start.elapsed().as_secs_f64() * 1000.);
            }
        }
        full_trust.sort_by(f64::total_cmp);
        cached_digest.sort_by(f64::total_cmp);
        eprintln!(
            "AUTHENTICODE_VS_DIGEST n=12 native_median_ms={:.3} digest_median_ms={:.3} native_max_ms={:.3} digest_max_ms={:.3}",
            full_trust[6], cached_digest[6], full_trust[11], cached_digest[11],
        );
    }

    #[test]
    fn decodes_native_sigcheck_utf16le_and_legacy_utf8() {
        let sample = "c:\\windows\\notepad.exe:\r\n\tVT detection:\t0/76\r\n";
        let utf16 = sample
            .encode_utf16()
            .flat_map(u16::to_le_bytes)
            .collect::<Vec<_>>();
        assert_eq!(
            parse_detection(&decode_output(&utf16).unwrap()).unwrap(),
            Some((0, 76))
        );
        let mut with_bom = vec![0xff, 0xfe];
        with_bom.extend_from_slice(&utf16);
        assert_eq!(
            parse_detection(&decode_output(&with_bom).unwrap()).unwrap(),
            Some((0, 76))
        );
        assert_eq!(
            parse_detection(&decode_output(sample.as_bytes()).unwrap()).unwrap(),
            Some((0, 76))
        );
        assert!(decode_output(&[0xff, 0xfe, 0x61]).is_err());
        assert!(decode_output(&vec![b'a'; 128 * 1024 + 1]).is_err());
    }
    #[test]
    fn no_implicit_path_execution() {
        assert!(resolve_sigcheck("sigcheck64.exe").is_err());
        assert!(resolve_sigcheck("cmd.exe").is_err());
    }
}
