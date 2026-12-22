//! Bounded retention for Task's own WebView2 profile caches.
//!
//! Task's WebView2 profile accumulates Chromium cache directories that grow
//! without bound (about 617 MB across ~10,285 files was observed on a profile
//! that had been in use for several days). Left alone, the cache eventually
//! costs more disk than the application itself.
//!
//! Safety boundary: only regenerable Chromium *cache* directories are pruned.
//! `Local Storage`, `IndexedDB`, `Cookies`, `Preferences`, `Network` and the
//! crash database are never touched, so no user state and no workspace
//! preference can be lost by this code even if it is wrong about a path. Every
//! deletion is additionally bounded by age and by a per-run byte budget, and any
//! error (including a file locked by a running WebView2) is skipped rather than
//! propagated: a failed prune must never affect startup.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

/// Best-effort maintenance, never on the Tauri event thread. A short-lived
/// rescue launch need not scan the WebView profile at all.
pub fn schedule_cache_retention(webview_root: PathBuf) {
    let _ = std::thread::Builder::new()
        .name("task-webview-cache-retention".into())
        .spawn(move || {
            std::thread::sleep(Duration::from_secs(15));
            let policy = PrunePolicy::default();
            let report = prune_cache(&webview_root, policy);
            if report.files_removed > 0 {
                eprintln!(
                    "Task webview cache retention: removed {} files ({} MiB) older than {} days",
                    report.files_removed,
                    report.bytes_removed / (1024 * 1024),
                    policy.max_age.as_secs() / 86_400
                );
            }
        });
}

/// Relative directories that hold only regenerable Chromium cache data.
/// Anything not on this list is out of scope, including all user state.
const CACHE_DIRS: &[&str] = &[
    "Default/Cache",
    "Default/Code Cache",
    "Default/GPUCache",
    "Default/DawnGraphiteCache",
    "Default/DawnWebGPUCache",
    "Default/GrShaderCache",
    "Default/ShaderCache",
    "Default/Service Worker/CacheStorage",
    "Default/Shared Dictionary/cache",
    "GrShaderCache",
    "ShaderCache",
    "GPUPersistentCache",
];

/// Depth cap keeps the walk bounded even if a cache directory is unexpectedly
/// deep; Chromium's own cache trees are only a few levels.
const MAX_DEPTH: usize = 6;

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct PruneReport {
    pub files_removed: u64,
    pub bytes_removed: u64,
    pub files_kept: u64,
    pub directories_scanned: u32,
}

#[derive(Debug, Clone, Copy)]
pub struct PrunePolicy {
    /// Only files older than this are eligible. A running WebView2 rewrites
    /// current cache entries, so a short age window would fight it and would
    /// delete data that is about to be used again.
    pub max_age: Duration,
    /// Hard ceiling on bytes removed in one run, so startup work is bounded.
    pub byte_budget: u64,
}

impl Default for PrunePolicy {
    fn default() -> Self {
        Self {
            max_age: Duration::from_secs(14 * 24 * 60 * 60),
            byte_budget: 256 * 1024 * 1024,
        }
    }
}

fn is_regular_file(path: &Path) -> bool {
    match fs::symlink_metadata(path) {
        // Never follow a symlink or reparse point: a link could point outside the
        // profile and this code must not be able to delete anything else.
        Ok(metadata) => metadata.file_type().is_file(),
        Err(_) => false,
    }
}

fn prune_dir(
    dir: &Path,
    policy: PrunePolicy,
    now: SystemTime,
    depth: usize,
    report: &mut PruneReport,
) {
    if depth > MAX_DEPTH || report.bytes_removed >= policy.byte_budget {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        if report.bytes_removed >= policy.byte_budget {
            return;
        }
        let path = entry.path();
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if file_type.is_dir() {
            prune_dir(&path, policy, now, depth + 1, report);
            continue;
        }
        if !file_type.is_file() || !is_regular_file(&path) {
            continue;
        }
        let Ok(metadata) = entry.metadata() else {
            continue;
        };
        let age = match metadata.modified() {
            Ok(modified) => now.duration_since(modified).unwrap_or_default(),
            // Unreadable timestamp: treat as recent and keep it.
            Err(_) => {
                report.files_kept += 1;
                continue;
            }
        };
        if age < policy.max_age {
            report.files_kept += 1;
            continue;
        }
        let size = metadata.len();
        if report.bytes_removed.saturating_add(size) > policy.byte_budget {
            report.files_kept += 1;
            continue;
        }
        // A locked cache file (WebView2 still running) is skipped, not an error.
        if fs::remove_file(&path).is_ok() {
            report.files_removed += 1;
            report.bytes_removed += size;
        } else {
            report.files_kept += 1;
        }
    }
}

/// Prune allowlisted cache directories under `webview_root`
/// (normally `<app local data>\EBWebView`). Never fails: an unavailable or
/// partially locked profile yields a partial report.
pub fn prune_cache(webview_root: &Path, policy: PrunePolicy) -> PruneReport {
    let mut report = PruneReport::default();
    if !webview_root.is_dir() {
        return report;
    }
    // Resolve the root once. Every candidate directory must canonicalise inside it,
    // which is what stops a symlinked or reparse-pointed cache directory from
    // redirecting deletion outside Task's own profile.
    let Ok(root_canonical) = webview_root.canonicalize() else {
        return report;
    };
    let now = SystemTime::now();
    for relative in CACHE_DIRS {
        if report.bytes_removed >= policy.byte_budget {
            break;
        }
        let dir: PathBuf = webview_root.join(relative.replace('/', std::path::MAIN_SEPARATOR_STR));
        if !dir.is_dir() {
            continue;
        }
        let Ok(dir_canonical) = dir.canonicalize() else {
            continue;
        };
        if !dir_canonical.starts_with(&root_canonical) {
            continue;
        }
        report.directories_scanned += 1;
        prune_dir(&dir, policy, now, 0, &mut report);
    }
    report
}

#[cfg(test)]
mod tests {
    use super::*;

    fn seed(root: &Path, relative: &str, name: &str, bytes: usize) -> PathBuf {
        let dir = root.join(relative.replace('/', std::path::MAIN_SEPARATOR_STR));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join(name);
        fs::write(&path, vec![0u8; bytes]).unwrap();
        path
    }

    #[test]
    fn only_allowlisted_cache_directories_are_pruned() {
        let root = std::env::temp_dir().join(format!(
            "task-prune-allowlist-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(SystemTime::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let cache = seed(&root, "Default/Cache", "entry.bin", 4096);
        let code_cache = seed(&root, "Default/Code Cache/js", "chunk.bin", 2048);
        // User state: must survive regardless of age or budget.
        let local_storage = seed(&root, "Default/Local Storage/leveldb", "000003.log", 1024);
        let preferences = seed(&root, "Default", "Preferences", 512);
        let cookies = seed(&root, "Default/Network", "Cookies", 256);
        // Not an allowlisted directory, even though it is a cache-like name.
        let unrelated = seed(&root, "Default/Session Storage", "000003.log", 128);

        // max_age 0 makes every file eligible, isolating the allowlist behaviour.
        let report = prune_cache(
            &root,
            PrunePolicy { max_age: Duration::ZERO, byte_budget: u64::MAX },
        );

        assert!(!cache.exists(), "allowlisted cache file must be pruned");
        assert!(!code_cache.exists(), "nested allowlisted cache file must be pruned");
        assert!(local_storage.exists(), "Local Storage holds user state and must survive");
        assert!(preferences.exists(), "Preferences must survive");
        assert!(cookies.exists(), "Cookies must survive");
        assert!(
            unrelated.exists(),
            "Session Storage is not an allowlisted cache directory and must survive"
        );
        assert_eq!(report.files_removed, 2, "exactly the two cache files");
        assert_eq!(report.bytes_removed, 4096 + 2048);
        assert!(report.directories_scanned >= 2);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn age_threshold_keeps_recent_files() {
        let root = std::env::temp_dir().join(format!(
            "task-prune-age-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(SystemTime::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let fresh = seed(&root, "Default/Cache", "fresh.bin", 1024);
        let report = prune_cache(
            &root,
            PrunePolicy { max_age: Duration::from_secs(3600), byte_budget: u64::MAX },
        );
        assert!(fresh.exists(), "a fresh cache entry must be kept for reuse");
        assert_eq!(report.files_removed, 0);
        assert_eq!(report.files_kept, 1);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn byte_budget_bounds_a_single_run() {
        let root = std::env::temp_dir().join(format!(
            "task-prune-budget-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(SystemTime::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        for index in 0..8 {
            seed(&root, "Default/Cache", &format!("entry-{index}.bin"), 1024);
        }
        let report = prune_cache(
            &root,
            PrunePolicy { max_age: Duration::ZERO, byte_budget: 3072 },
        );
        assert!(report.bytes_removed <= 3072, "must respect the byte budget");
        assert_eq!(report.files_removed, 3);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn missing_profile_is_a_no_op() {
        let report = prune_cache(
            Path::new("Z:\\definitely-not-a-real-task-profile-path"),
            PrunePolicy::default(),
        );
        assert_eq!(report, PruneReport::default());
    }
}
