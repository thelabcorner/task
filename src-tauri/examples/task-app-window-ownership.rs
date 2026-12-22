//! Read-only Windows desktop application ownership discovery.
//!
//! This is deliberately a standalone, on-demand diagnostic: EnumWindows,
//! GetProcessTimes and optional DWM queries must never join Task's hot sampler.
//! A visible HWND gives an observed window owner, not a Microsoft Task
//! Manager "Apps (N)" membership contract or a complete UWP identity mapping.
//!
//! cargo run --manifest-path src-tauri/Cargo.toml --example task-app-window-ownership
//! cargo run --manifest-path src-tauri/Cargo.toml --example task-app-window-ownership -- --require-anchors --include-members
#![allow(clippy::cast_precision_loss)]

#[cfg(not(windows))]
fn main() {
    eprintln!("task-app-window-ownership requires Windows");
    std::process::exit(1);
}

#[cfg(windows)]
mod app_ownership {
    #[path = "window_identity.rs"]
    mod window_identity;
    use serde::Serialize;
    use std::{
        collections::{HashMap, HashSet},
        ffi::c_void,
        mem::size_of,
        time::{Instant, SystemTime, UNIX_EPOCH},
    };
    use task_lib::native_process_list::{NativeEntry, NativeScanner};
    use windows_sys::Win32::{
        Foundation::{CloseHandle, FILETIME, HANDLE, HWND, LPARAM},
        Graphics::Dwm::{DWMWA_CLOAKED, DwmGetWindowAttribute},
        System::Threading::{GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION},
        UI::WindowsAndMessaging::{
            EnumWindows, GW_OWNER, GWL_EXSTYLE, GetWindow, GetWindowLongW, GetWindowTextLengthW,
            GetWindowThreadProcessId, IsWindow, IsWindowVisible, WS_EX_TOOLWINDOW,
        },
    };

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetPackageFamilyName(process: HANDLE, name_length: *mut u32, name: *mut u16) -> i32;
        fn GetPackageFullName(process: HANDLE, name_length: *mut u32, name: *mut u16) -> i32;
        fn GetApplicationUserModelId(process: HANDLE, name_length: *mut u32, name: *mut u16)
        -> i32;
    }

    #[derive(Default)]
    struct AppIdentity {
        package_family: Option<String>,
        app_user_model_id: Option<String>,
    }
    const APPMODEL_ERROR_NO_PACKAGE: i32 = 15700;
    const ERROR_INSUFFICIENT_BUFFER: i32 = 122;
    /// Read an identity without changing its meaning. A process that lacks
    /// package identity is different from one whose package API failed.
    fn read_package_identity(
        handle: HANDLE,
        query: unsafe extern "system" fn(HANDLE, *mut u32, *mut u16) -> i32,
    ) -> Result<Option<String>, i32> {
        let mut len = 0u32;
        let result = unsafe { query(handle, &mut len, std::ptr::null_mut()) };
        if result == APPMODEL_ERROR_NO_PACKAGE {
            return Ok(None);
        }
        if result != ERROR_INSUFFICIENT_BUFFER {
            return Err(result);
        }
        if !(2..=512).contains(&len) {
            return Err(ERROR_INSUFFICIENT_BUFFER);
        }
        let mut buffer = vec![0u16; len as usize];
        let result = unsafe { query(handle, &mut len, buffer.as_mut_ptr()) };
        if result != 0 {
            return Err(result);
        }
        if len < 2 || len as usize > buffer.len() || buffer[len as usize - 1] != 0 {
            return Err(ERROR_INSUFFICIENT_BUFFER);
        }
        buffer.truncate(len as usize - 1);
        String::from_utf16(&buffer)
            .map(Some)
            .map_err(|_| ERROR_INSUFFICIENT_BUFFER)
    }
    #[derive(serde::Serialize, Debug)]
    #[serde(rename_all = "camelCase")]
    struct CandidatePackageEvidence {
        pid: u32,
        creation_ticks: String,
        status: &'static str,
        unavailable_reason: Option<&'static str>,
        package_family: Option<String>,
        package_full_name: Option<String>,
        application_user_model_id: Option<String>,
    }
    fn classify_package(
        family: &Result<Option<String>, i32>,
        full: &Result<Option<String>, i32>,
    ) -> &'static str {
        match (family, full) {
            (Ok(Some(_)), Ok(Some(_))) => "packaged",
            (Ok(None), Ok(None)) => "unpackaged",
            _ => "unavailable",
        }
    }
    /// Optional on-demand identity verification. This must never run for all
    /// processes in Task's 900ms production monitoring loop.
    fn verified_candidate_package(pid: u32, birth: u64) -> CandidatePackageEvidence {
        let mut evidence = CandidatePackageEvidence {
            pid,
            creation_ticks: birth.to_string(),
            status: "unavailable",
            unavailable_reason: Some("open_process_failed"),
            package_family: None,
            package_full_name: None,
            application_user_model_id: None,
        };
        let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
        if handle.is_null() {
            return evidence;
        }
        let zero = FILETIME {
            dwLowDateTime: 0,
            dwHighDateTime: 0,
        };
        let (mut created, mut exited, mut kernel, mut user) = (zero, zero, zero, zero);
        let queried =
            unsafe { GetProcessTimes(handle, &mut created, &mut exited, &mut kernel, &mut user) }
                != 0;
        let valid = queried && birth > 0 && filetime(created) == birth;
        if valid {
            let family = read_package_identity(handle, GetPackageFamilyName);
            let full = read_package_identity(handle, GetPackageFullName);
            evidence.status = classify_package(&family, &full);
            evidence.unavailable_reason =
                (evidence.status == "unavailable").then_some("package_api_failed_or_inconsistent");
            if evidence.status == "packaged" {
                evidence.package_family = family.ok().flatten();
                evidence.package_full_name = full.ok().flatten();
                evidence.application_user_model_id =
                    read_app_identity(handle, GetApplicationUserModelId);
            }
        } else {
            evidence.unavailable_reason = Some(if queried {
                "creation_identity_mismatch"
            } else {
                "process_times_unavailable"
            });
        }
        unsafe { CloseHandle(handle) };
        evidence
    }
    #[derive(Debug, Serialize, PartialEq, Eq)]
    #[serde(rename_all = "camelCase")]
    struct ExplicitWindowGroupOwner {
        pid: u32,
        creation_ticks: String,
        window_count: usize,
    }
    #[derive(Debug, Serialize, PartialEq, Eq)]
    #[serde(rename_all = "camelCase")]
    struct ExplicitWindowGroup {
        id: String,
        session_id: u32,
        window_count: usize,
        owners: Vec<ExplicitWindowGroupOwner>,
    }
    /// Only group *observed explicit HWND properties*. Never manufacture an
    /// implicit AUMID, merge by executable, or count one PID's process
    /// resources multiple times merely because it owns several app IDs.
    fn explicit_window_groups(
        observed: &HashMap<u32, HashMap<String, usize>>,
        verified_owners: &HashSet<u32>,
        native: &HashMap<u32, &NativeEntry>,
    ) -> Vec<ExplicitWindowGroup> {
        // AUMID equality does not imply grouping across Windows logon
        // sessions. The taskbar/application view is desktop/session-scoped.
        let mut index: HashMap<(String, u32), Vec<ExplicitWindowGroupOwner>> = HashMap::new();
        for (pid, ids) in observed {
            if !verified_owners.contains(pid) {
                continue;
            }
            let Some(row) = native.get(pid) else {
                continue;
            };
            for (id, count) in ids {
                index.entry((id.clone(), row.session_id)).or_default().push(
                    ExplicitWindowGroupOwner {
                        pid: *pid,
                        creation_ticks: row.creation_ticks.to_string(),
                        window_count: *count,
                    },
                );
            }
        }
        let mut groups: Vec<_> = index
            .into_iter()
            .map(|((id, session_id), mut owners)| {
                owners.sort_unstable_by_key(|owner| owner.pid);
                ExplicitWindowGroup {
                    id,
                    session_id,
                    window_count: owners.iter().map(|owner| owner.window_count).sum(),
                    owners,
                }
            })
            .collect();
        groups.sort_unstable_by(|a, b| a.id.cmp(&b.id).then(a.session_id.cmp(&b.session_id)));
        groups
    }
    fn read_app_identity(
        handle: HANDLE,
        query: unsafe extern "system" fn(HANDLE, *mut u32, *mut u16) -> i32,
    ) -> Option<String> {
        let mut length = 0u32;
        if unsafe { query(handle, &mut length, std::ptr::null_mut()) } != 122
            || !(2..=512).contains(&length)
        {
            return None;
        }
        let mut wide = vec![0u16; length as usize];
        if unsafe { query(handle, &mut length, wide.as_mut_ptr()) } != 0
            || length < 2
            || length > wide.len() as u32
        {
            return None;
        }
        wide.truncate(length as usize);
        if wide.last() == Some(&0) {
            wide.pop();
        }
        String::from_utf16(&wide)
            .ok()
            .filter(|name| !name.is_empty())
    }
    #[derive(Debug, Clone, Copy)]
    struct WindowCandidate {
        hwnd: usize,
        thread_id: u32,
        pid: u32,
    }
    #[derive(Default)]
    struct DesktopEnumeration {
        examined: usize,
        truncated: bool,
        unverified_dwm: usize,
        visible: Vec<WindowCandidate>,
    }
    // Bound enumeration even if another application creates thousands of
    // pathological top-level HWNDs. EnumWindows runs only in this CLI.
    const MAX_WINDOWS: usize = 8192;
    unsafe extern "system" fn capture_window(hwnd: HWND, argument: LPARAM) -> i32 {
        let scan = unsafe { &mut *(argument as *mut DesktopEnumeration) };
        if scan.examined >= MAX_WINDOWS {
            scan.truncated = true;
            return 0;
        }
        scan.examined += 1;
        if unsafe { IsWindowVisible(hwnd) } == 0 {
            return 1;
        }
        if !unsafe { GetWindow(hwnd, GW_OWNER) }.is_null() {
            return 1;
        }
        let exstyle = unsafe { GetWindowLongW(hwnd, GWL_EXSTYLE) } as u32;
        if exstyle & WS_EX_TOOLWINDOW != 0 {
            return 1;
        }
        // Windows can report app windows that are DWM cloaked, including
        // virtual-desktop and UWP hosting states.
        let mut cloaked = 0u32;
        let dwm_status = unsafe {
            DwmGetWindowAttribute(
                hwnd,
                DWMWA_CLOAKED as u32,
                (&raw mut cloaked).cast::<c_void>(),
                size_of::<u32>() as u32,
            )
        };
        // An unreadable cloaking state does not establish visibility. Avoid
        // claiming an OS-verified *uncloaked* anchor on a failed DWM call.
        if dwm_status != 0 {
            scan.unverified_dwm += 1;
            return 1;
        }
        if cloaked != 0 {
            return 1;
        }
        // A title is a conservative approximation to a user-facing
        // window. Never read or persist its contents: can contain secrets.
        if unsafe { GetWindowTextLengthW(hwnd) } <= 0 {
            return 1;
        }
        let mut pid = 0u32;
        let thread_id = unsafe { GetWindowThreadProcessId(hwnd, &mut pid) };
        if pid > 4 && thread_id > 0 {
            scan.visible.push(WindowCandidate {
                hwnd: hwnd as usize,
                thread_id,
                pid,
            });
        }
        1
    }
    /// A window may close or change ownership during the two native roster
    /// scans. Reverify the exact HWND/thread/PID and all window-eligibility
    /// conditions immediately before accepting it as an app anchor.
    fn still_eligible(candidate: WindowCandidate) -> bool {
        let hwnd = candidate.hwnd as HWND;
        if unsafe { IsWindow(hwnd) } == 0
            || unsafe { IsWindowVisible(hwnd) } == 0
            || !unsafe { GetWindow(hwnd, GW_OWNER) }.is_null()
            || (unsafe { GetWindowLongW(hwnd, GWL_EXSTYLE) } as u32 & WS_EX_TOOLWINDOW) != 0
            || unsafe { GetWindowTextLengthW(hwnd) } <= 0
        {
            return false;
        }
        let mut pid = 0u32;
        let tid = unsafe { GetWindowThreadProcessId(hwnd, &mut pid) };
        if tid != candidate.thread_id || pid != candidate.pid {
            return false;
        }
        let mut cloaked = 0u32;
        let status = unsafe {
            DwmGetWindowAttribute(
                hwnd,
                DWMWA_CLOAKED as u32,
                (&raw mut cloaked).cast::<c_void>(),
                size_of::<u32>() as u32,
            )
        };
        status == 0 && cloaked == 0
    }
    fn enumerate_desktop() -> Result<DesktopEnumeration, String> {
        let mut result = DesktopEnumeration::default();
        let completed = unsafe {
            EnumWindows(
                Some(capture_window),
                &raw mut result as LPARAM,
            )
        };
        if result.truncated {
            return Err(format!("Desktop enumeration exceeded {MAX_WINDOWS} HWNDs"));
        }
        if completed == 0 {
            return Err("EnumWindows failed; no complete desktop observation".into());
        }
        Ok(result)
    }
    fn filetime(value: FILETIME) -> u64 {
        u64::from(value.dwLowDateTime) | (u64::from(value.dwHighDateTime) << 32)
    }
    fn confirm_creation(pid: u32, expected: u64) -> Option<AppIdentity> {
        let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
        if handle.is_null() {
            return None;
        }
        let zero = FILETIME {
            dwLowDateTime: 0,
            dwHighDateTime: 0,
        };
        let (mut created, mut exit, mut kernel, mut user) = (zero, zero, zero, zero);
        let success =
            unsafe { GetProcessTimes(handle, &mut created, &mut exit, &mut kernel, &mut user) }
                != 0;
        let result = (success && filetime(created) == expected).then(|| AppIdentity {
            package_family: read_app_identity(handle, GetPackageFamilyName),
            app_user_model_id: read_app_identity(handle, GetApplicationUserModelId),
        });
        unsafe { CloseHandle(handle) };
        result
    }

    // This is a conservative *candidate* family assignment: nearest live
    // visible-window owner in the validated parent chain. It is NOT a claim
    // about Task Manager grouping, UWP host mappings, window titles, or
    // application package identity.
    //
    // All work is iterative. A reused PID, newer parent, absent ancestor or
    // corrupt cycle fails closed. Each family contains each PID at most once.
    fn nearest_visible_owner(rows: &[NativeEntry], anchors: &HashSet<u32>) -> Vec<Option<u32>> {
        let index: HashMap<u32, usize> = rows.iter().enumerate().map(|(i, r)| (r.pid, i)).collect();
        let mut result = vec![None; rows.len()];
        let mut resolved = vec![false; rows.len()];
        // Reuse one ancestry stack and a generation-tagged visited array.
        // A separate HashSet per process would allocate thousands of
        // short-lived hash tables for a large mostly-rooted process roster.
        let mut path = Vec::<usize>::new();
        let mut seen_epoch = vec![0usize; rows.len()];
        for start in 0..rows.len() {
            if resolved[start] {
                continue;
            }
            let mut current = Some(start);
            path.clear();
            let epoch = start + 1;
            let mut owner = None;
            while let Some(i) = current {
                if resolved[i] {
                    owner = result[i];
                    break;
                }
                if seen_epoch[i] == epoch {
                    // No invented owner for an invalid ancestry cycle.
                    owner = None;
                    break;
                }
                seen_epoch[i] = epoch;
                path.push(i);
                if anchors.contains(&rows[i].pid) {
                    owner = Some(rows[i].pid);
                    break;
                }
                let row = &rows[i];
                current = index.get(&row.parent_pid).copied().filter(|&p| {
                    p != i
                        && rows[p].session_id == row.session_id
                        && rows[p].creation_ticks > 0
                        && row.creation_ticks > 0
                        && rows[p].creation_ticks <= row.creation_ticks
                });
            }
            // Ancestors closer to the root can belong to a different owner:
            // propagate until the nearest visible owner overrides it.
            for &i in path.iter().rev() {
                if anchors.contains(&rows[i].pid) {
                    owner = Some(rows[i].pid);
                }
                result[i] = owner;
                resolved[i] = true;
            }
        }
        result
    }

    #[derive(Default)]
    struct Options {
        require_anchors: bool,
        include_members: bool,
        include_process_packages: bool,
        skip_window_appids: bool,
    }
    fn parse_options(args: impl IntoIterator<Item = String>) -> Result<Options, String> {
        let mut options = Options::default();
        for arg in args {
            match arg.as_str() {
                "--require-anchors" => options.require_anchors = true,
                "--include-members" => options.include_members = true,
                "--include-process-packages" => options.include_process_packages = true,
                "--skip-window-appids" => options.skip_window_appids = true,
                _ => {
                    return Err(format!(
                        "Unsupported option {arg}; allowed: --require-anchors, --include-members, --include-process-packages, --skip-window-appids"
                    ));
                }
            }
        }
        Ok(options)
    }

    pub fn run() -> Result<(), String> {
        let options = parse_options(std::env::args().skip(1))?;
        let begin = Instant::now();
        let mut scanner = NativeScanner::default();
        let before = scanner.snapshot()?;
        let first_scan_ms = begin.elapsed().as_secs_f64() * 1_000.0;
        let desktop = enumerate_desktop()?;
        let window_scan_ms = begin.elapsed().as_secs_f64() * 1_000.0 - first_scan_ms;
        let after = scanner.snapshot()?;
        let second_scan_ms =
            begin.elapsed().as_secs_f64() * 1_000.0 - first_scan_ms - window_scan_ms;
        let baseline: HashMap<u32, &NativeEntry> =
            before.iter().map(|row| (row.pid, row)).collect();
        let end: HashMap<u32, &NativeEntry> = after.iter().map(|row| (row.pid, row)).collect();
        // This diagnostic is the only owner of the COM apartment. It has no
        // access to Task's UI thread or production sampler.
        let apartment = (!options.skip_window_appids).then(window_identity::Apartment::initialize);
        let window_property_query_available = apartment.as_ref().is_some_and(Result::is_ok);
        let mut owners: HashMap<u32, usize> = HashMap::new();
        let mut window_app_ids: HashMap<u32, HashMap<String, usize>> = HashMap::new();
        let mut windows_with_explicit_ids = 0usize;
        let mut windows_with_absent_ids = 0usize;
        let mut window_property_failures = 0usize;
        let mut stable_window_count = 0usize;
        for window in &desktop.visible {
            if still_eligible(*window) {
                let window_id = if window_property_query_available {
                    window_identity::explicit_window_aumid(window.hwnd as HWND)
                } else {
                    Err(())
                };
                // A HWND can disappear or be recycled during a Shell COM
                // property-store query. Count only identities still attached
                // to the same window, owning PID and thread afterwards.
                if !still_eligible(*window) {
                    continue;
                }
                stable_window_count += 1;
                *owners.entry(window.pid).or_default() += 1;
                match window_id {
                    Ok(Some(id)) => {
                        *window_app_ids
                            .entry(window.pid)
                            .or_default()
                            .entry(id)
                            .or_default() += 1;
                        windows_with_explicit_ids += 1;
                    }
                    Ok(None) => windows_with_absent_ids += 1,
                    Err(()) => window_property_failures += 1,
                }
            }
        }
        let mut anchors = HashSet::new();
        let mut identities = HashMap::new();
        let mut excluded = 0usize;
        for pid in owners.keys() {
            let identity = baseline.get(pid).zip(end.get(pid)).and_then(|(a, b)| {
                (a.creation_ticks > 0 && a.creation_ticks == b.creation_ticks)
                    .then(|| confirm_creation(*pid, a.creation_ticks))
                    .flatten()
            });
            if let Some(identity) = identity {
                anchors.insert(*pid);
                identities.insert(*pid, identity);
            } else {
                excluded += 1;
            }
        }
        let assigned = nearest_visible_owner(&after, &anchors);
        let explicit_groups = explicit_window_groups(&window_app_ids, &anchors, &end);
        let mut member_count: HashMap<u32, usize> = HashMap::new();
        for &pid in assigned.iter().flatten() {
            *member_count.entry(pid).or_default() += 1;
        }
        let members = options.include_members.then(|| {
            let mut members: Vec<_> = after
                .iter()
                .zip(&assigned)
                .filter_map(|(row, owner)| {
                    let anchor = end.get(owner.as_ref()?)?;
                    Some(serde_json::json!({
                        "pid":row.pid,
                        "creationTicks":row.creation_ticks.to_string(),
                        "parentPid":row.parent_pid,
                        "processName":row.name,
                        "anchorPid":anchor.pid,
                        "anchorCreationTicks":anchor.creation_ticks.to_string(),
                    }))
                })
                .collect();
            members.sort_by(|a, b| {
                a["anchorPid"]
                    .as_u64()
                    .cmp(&b["anchorPid"].as_u64())
                    .then_with(|| a["pid"].as_u64().cmp(&b["pid"].as_u64()))
            });
            members
        });
        // Package identity of *each* candidate member is an independent
        // Windows source signal. This is opt-in, identity-verified, bounded by
        // the native roster and never queried by the production hot sampler.
        let package_start = Instant::now();
        let package_evidence = options.include_process_packages.then(|| {
            let mut evidence: Vec<_> = after
                .iter()
                .zip(&assigned)
                .filter_map(|(row, owner)| {
                    owner.as_ref()?;
                    let same_generation = baseline.get(&row.pid).is_some_and(|previous| {
                        row.creation_ticks > 0 && previous.creation_ticks == row.creation_ticks
                    });
                    Some(if same_generation {
                        verified_candidate_package(row.pid, row.creation_ticks)
                    } else {
                        CandidatePackageEvidence {
                            pid: row.pid,
                            creation_ticks: row.creation_ticks.to_string(),
                            status: "unavailable",
                            unavailable_reason: Some("generation_changed_between_rosters"),
                            package_family: None,
                            package_full_name: None,
                            application_user_model_id: None,
                        }
                    })
                })
                .collect();
            evidence.sort_unstable_by_key(|row| row.pid);
            evidence
        });
        let package_query_ms = options
            .include_process_packages
            .then(|| package_start.elapsed().as_secs_f64() * 1_000.0);
        let packaged_count = package_evidence.as_ref().map_or(0, |entries| {
            entries
                .iter()
                .filter(|entry| entry.status == "packaged")
                .count()
        });
        let unpackaged_count = package_evidence.as_ref().map_or(0, |entries| {
            entries
                .iter()
                .filter(|entry| entry.status == "unpackaged")
                .count()
        });
        let unavailable_package_count = package_evidence.as_ref().map_or(0, |entries| {
            entries
                .iter()
                .filter(|entry| entry.status == "unavailable")
                .count()
        });
        let mut applications:Vec<_>=anchors.iter().filter_map(|pid|{
            let mut explicit_window_groups: Vec<_>=window_app_ids
                .get(pid).map(|ids|ids.iter().map(|(id,count)|
                    serde_json::json!({"id":id,"windowCount":count})).collect()).unwrap_or_default();
            explicit_window_groups.sort_unstable_by(|a,b|
                a["id"].as_str().cmp(&b["id"].as_str()));
            let explicit_window_ids:Vec<_>=explicit_window_groups.iter()
                .filter_map(|group|group["id"].as_str()).collect();
            end.get(pid).map(|row|serde_json::json!({
                "pid":pid,
                "creationTicks":row.creation_ticks.to_string(),
                "processName":row.name,
                "packageFamily":identities.get(pid).and_then(|i:&AppIdentity|i.package_family.as_deref()),
                "applicationUserModelId":identities.get(pid).and_then(|i:&AppIdentity|i.app_user_model_id.as_deref()),
                "windowExplicitAppUserModelIds":explicit_window_ids,
                "windowExplicitAppModelGroups":explicit_window_groups,
                "hasDistinctWindowAppIds":explicit_window_ids.len()>1,
                "observedTopLevelWindowCount":owners.get(pid).copied().unwrap_or_default(),
                "nearestVisibleOwnerCandidateProcessCount":member_count.get(pid).copied().unwrap_or_default(),
                "sessionId":row.session_id,
            }))
        }).collect();
        applications.sort_by(|a, b| a["pid"].as_u64().cmp(&b["pid"].as_u64()));
        let elapsed_ms = begin.elapsed().as_secs_f64() * 1_000.0;
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis();
        println!(
            "{}",
            serde_json::json!({
                "type":"desktopApplicationOwnership",
                "observedUnixMs":now,
                "completeWindowEnumeration":true,
                "windowsExamined":desktop.examined,
                "unverifiedDwmWindows":desktop.unverified_dwm,
                "visibleTopLevelWindows":stable_window_count,
                "initialVisibleTopLevelWindows":desktop.visible.len(),
                "unstableWindowCount":desktop.visible.len()-stable_window_count,
                "uniqueWindowOwnerPids":owners.len(),
                "identityVerifiedAnchorCount":anchors.len(),
                "packageIdentifiedAnchorCount":identities.values().filter(|i|i.package_family.is_some()).count(),
                "appUserModelIdentifiedAnchorCount":identities.values().filter(|i|i.app_user_model_id.is_some()).count(),
                "windowAppModelQueryAvailable":window_property_query_available,
                "windowAppModelQuerySkipped":options.skip_window_appids,
                "windowsWithExplicitAppModelId":windows_with_explicit_ids,
                "windowsWithoutExplicitAppModelId":windows_with_absent_ids,
                "windowPropertyStoreFailures":window_property_failures,
                "verifiedOwnersWithExplicitWindowId":anchors.iter().filter(|pid|window_app_ids.get(pid).is_some_and(|ids|!ids.is_empty())).count(),
                "verifiedOwnersWithDistinctWindowIds":anchors.iter().filter(|pid|window_app_ids.get(pid).is_some_and(|ids|ids.len()>1)).count(),
                "explicitWindowIdentityGroups":explicit_groups,
                "unverifiedWindowOwnerPidCount":excluded,
                "nativeRosterProcessCount":after.len(),
                "candidateAssociatedProcessCount":member_count.values().sum::<usize>(),
                "membersIncluded":options.include_members,
                "candidateMembers":members,
                "processPackageEvidenceIncluded":options.include_process_packages,
                "candidateProcessPackageEvidence":package_evidence,
                "packagedCandidateCount":packaged_count,
                "unpackagedCandidateCount":unpackaged_count,
                "unavailableCandidatePackageCount":unavailable_package_count,
                "candidatePackageQueryMs":package_query_ms,
                "firstNativeScanMs":first_scan_ms,
                "windowEnumerationMs":window_scan_ms,
                "secondNativeScanMs":second_scan_ms,
                "totalDiagnosticMs":elapsed_ms,
                "anchors":applications,
                "definition":"An anchor is a visible, titled, unowned, uncloaked desktop top-level window's process, verified against two NT snapshots and Win32 GetProcessTimes",
                "limitation":"Window-level explicit AppUserModelID may override process identity and split one PID across several Windows taskbar identities. Nearest-visible-owner ancestry is only a candidate process family; exact Windows Task Manager application groups and UWP host membership remain unverified."
            })
        );
        if options.require_anchors && anchors.is_empty() {
            return Err("No identity-verified visible application anchors".into());
        }
        Ok(())
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn optional_membership_export_requires_explicit_flag() {
            let defaults = parse_options(Vec::<String>::new()).unwrap();
            assert!(!defaults.include_members);
            assert!(!defaults.include_process_packages);
            assert!(!defaults.require_anchors);
            assert!(!defaults.skip_window_appids);
            let enabled =
                parse_options(vec!["--include-members".into(), "--require-anchors".into()])
                    .unwrap();
            assert!(enabled.include_members && enabled.require_anchors);
            let skip = parse_options(vec!["--skip-window-appids".into()]).unwrap();
            assert!(skip.skip_window_appids && !skip.include_members);
            let package = parse_options(vec!["--include-process-packages".into()]).unwrap();
            assert!(package.include_process_packages);
            assert!(!package.include_members);
            assert!(parse_options(vec!["--delete".into()]).is_err());
        }
        #[test]
        fn package_status_does_not_fabricate_missing_or_failed_identity() {
            let present = Ok(Some("Example.Package_0123".to_owned()));
            let absent = Ok(None);
            let failed = Err(5);
            assert_eq!(classify_package(&present, &present), "packaged");
            assert_eq!(classify_package(&absent, &absent), "unpackaged");
            assert_eq!(classify_package(&present, &absent), "unavailable");
            assert_eq!(classify_package(&present, &failed), "unavailable");
            assert_eq!(classify_package(&failed, &failed), "unavailable");
        }

        fn row(pid: u32, parent_pid: u32, creation_ticks: u64) -> NativeEntry {
            NativeEntry {
                pid,
                parent_pid,
                creation_ticks,
                name: format!("p{pid}.exe"),
                working_set: 0,
                private_working_set: 0,
                thread_count: 0,
                handle_count: 0,
                base_priority: 0,
                session_id: 0,
                page_faults: 0,
                peak_working_set: 0,
                peak_virtual_memory: 0,
                cpu_time_100ns: 0,
                cpu_cycles: 0,
                read_bytes_total: 0,
                written_bytes_total: 0,
                virtual_memory: 0,
            }
        }
        #[test]
        fn nearest_visible_owner_follows_valid_creation_aware_lineage() {
            let rows = vec![
                row(10, 4, 100),
                row(11, 10, 110),
                row(12, 11, 120),
                row(13, 11, 130),
                row(20, 4, 100),
                row(21, 20, 140),
            ];
            let anchors = HashSet::from([10, 12, 20]);
            assert_eq!(
                nearest_visible_owner(&rows, &anchors),
                vec![Some(10), Some(10), Some(12), Some(10), Some(20), Some(20)]
            );
        }
        #[test]
        fn recycled_pid_newer_parent_is_not_a_valid_app_owner() {
            let rows = vec![row(10, 4, 300), row(11, 10, 110), row(12, 11, 120)];
            assert_eq!(
                nearest_visible_owner(&rows, &HashSet::from([10])),
                vec![Some(10), None, None]
            );
        }
        #[test]
        fn orphan_and_cycle_do_not_hijack_an_unrelated_application() {
            let rows = vec![
                row(10, 11, 100),
                row(11, 10, 100),
                row(20, 9999, 100),
                row(22, 20, 120),
            ];
            assert_eq!(
                nearest_visible_owner(&rows, &HashSet::from([22])),
                vec![None, None, None, Some(22)]
            );
        }
        #[test]
        fn cross_session_parentage_never_assigns_another_users_application() {
            let mut rows = vec![row(10, 4, 100), row(11, 10, 110), row(12, 11, 120)];
            rows[0].session_id = 1;
            rows[1].session_id = 2;
            rows[2].session_id = 2;
            assert_eq!(
                nearest_visible_owner(&rows, &HashSet::from([10])),
                vec![Some(10), None, None]
            );
        }
        #[test]
        fn output_is_stable_when_native_roster_is_reordered() {
            let rows = vec![
                row(100, 4, 100),
                row(101, 100, 101),
                row(102, 101, 102),
                row(103, 100, 103),
                row(200, 4, 200),
            ];
            let anchors = HashSet::from([100, 200]);
            let forward = nearest_visible_owner(&rows, &anchors);
            let mut reversed = rows.clone();
            reversed.reverse();
            let back = nearest_visible_owner(&reversed, &anchors);
            for (i, row) in rows.iter().enumerate() {
                let j = reversed
                    .iter()
                    .position(|candidate| candidate.pid == row.pid)
                    .unwrap();
                assert_eq!(forward[i], back[j]);
            }
        }
        #[test]
        fn long_chain_remains_iterative_and_identity_correct() {
            let rows: Vec<_> = (1..=20_000u32)
                .map(|pid| row(pid, if pid == 1 { 0 } else { pid - 1 }, 100 + pid as u64))
                .collect();
            let assigned = nearest_visible_owner(&rows, &HashSet::from([1]));
            assert_eq!(assigned.len(), 20_000);
            assert!(assigned.iter().all(|owner| *owner == Some(1)));
            let reversed: Vec<_> = rows.into_iter().rev().collect();
            assert!(
                nearest_visible_owner(&reversed, &HashSet::from([1]))
                    .iter()
                    .all(|owner| *owner == Some(1))
            );
        }
        #[test]
        fn one_pid_can_have_two_window_ids_and_one_id_can_cross_two_pids() {
            let rows = vec![row(100, 4, 101), row(200, 4, 202), row(300, 4, 303)];
            let native: HashMap<u32, &NativeEntry> = rows.iter().map(|r| (r.pid, r)).collect();
            let observed = HashMap::from([
                (
                    100,
                    HashMap::from([
                        ("Chrome".to_string(), 2),
                        ("Chrome.DevToolsApp".to_string(), 1),
                    ]),
                ),
                (200, HashMap::from([("Chrome".to_string(), 1)])),
                (300, HashMap::from([("Unverified".to_string(), 1)])),
            ]);
            let groups = explicit_window_groups(&observed, &HashSet::from([100, 200]), &native);
            assert_eq!(groups.len(), 2);
            assert_eq!(groups[0].id, "Chrome");
            assert_eq!(groups[0].session_id, 0);
            assert_eq!(groups[0].window_count, 3);
            assert_eq!(groups[0].owners.len(), 2);
            assert_eq!(groups[0].owners[0].creation_ticks, "101");
            assert_eq!(groups[1].id, "Chrome.DevToolsApp");
            assert_eq!(groups[1].window_count, 1);
            assert_eq!(groups[1].owners.len(), 1);
            assert_eq!(groups[1].owners[0].pid, 100);
        }
        #[test]
        fn same_app_id_across_sessions_is_never_merged() {
            let mut rows = vec![row(100, 4, 101), row(200, 4, 202)];
            rows[0].session_id = 1;
            rows[1].session_id = 2;
            let native: HashMap<u32, &NativeEntry> = rows.iter().map(|r| (r.pid, r)).collect();
            let observed = HashMap::from([
                (100, HashMap::from([("Shared.App".to_string(), 1)])),
                (200, HashMap::from([("Shared.App".to_string(), 1)])),
            ]);
            let groups = explicit_window_groups(&observed, &HashSet::from([100, 200]), &native);
            assert_eq!(groups.len(), 2);
            assert_eq!(groups[0].session_id, 1);
            assert_eq!(groups[0].owners.len(), 1);
            assert_eq!(groups[1].session_id, 2);
            assert_eq!(groups[1].owners.len(), 1);
        }
    }
}
#[cfg(windows)]
fn main() {
    if let Err(error) = app_ownership::run() {
        eprintln!("task-app-window-ownership: {error}");
        std::process::exit(1);
    }
}
