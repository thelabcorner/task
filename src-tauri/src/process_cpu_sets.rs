//! On-demand Windows CPU Sets inspection and guarded process-default mutation.
//!
//! CPU Sets are Windows' group-aware "soft" affinity mechanism. A CPU Set ID
//! carries its own processor group, so it can describe affinity on a machine
//! that exposes more than one processor group without pretending a 64-bit
//! primary-group mask covers the whole system.
//!
//! The semantics this module reports are deliberately narrow and sourced from
//! Microsoft's CPU Sets documentation:
//! - `GetProcessDefaultCpuSets` returns the *process-default* CPU Set list. It
//!   is not effective affinity and not a thread-selected list.
//! - An empty list means Windows has no explicit process-default assignment
//!   (Windows-managed state). It does not mean "all CPUs" or "no CPUs".
//! - A restrictive process affinity mask is honored above conflicting CPU
//!   Sets. On multi-group hosts, a CPU Set in a group that does not match the
//!   thread's affinity-mask group is ignored.
//! - `Allocated` / `AllocatedToTargetProcess` are Core Reservation flags, not
//!   the selected set.
//!
//! Because cross-group assignment semantics could not be empirically verified
//! on the one-group test host, process-default mutation is fail-closed when
//! `GetActiveProcessorGroupCount() > 1`; the group/ID topology remains
//! readable. This module never modifies thread-selected sets and never
//! migrates a process or thread to another processor group.
use serde::Serialize;
use std::collections::BTreeSet;

/// Hard bound on a requested/observed process-default CPU Set list.
pub const MAX_CPU_SET_IDS: usize = 4096;
/// Hard bound on enumerated CPU Set records; plenty for 64 groups x 64 CPUs.
const MAX_CPU_SET_RECORDS: usize = 4096;

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CpuSetInfo {
    /// System-wide CPU Set identifier used by the CPU Set APIs.
    pub id: u32,
    /// Processor group this set belongs to. All other indexes are group-relative.
    pub group: u16,
    pub logical_processor_index: u8,
    pub core_index: u8,
    pub last_level_cache_index: u8,
    pub numa_node_index: u8,
    pub efficiency_class: u8,
    pub parked: bool,
    /// CPU Set is reserved through Core Reservation.
    pub allocated: bool,
    /// The reserved CPU Set is allocated to the inspected process.
    pub allocated_to_target_process: bool,
    pub real_time: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CpuSetsSnapshot {
    pub creation_ticks: String,
    pub processor_group_count: u16,
    pub cpu_set_count: u32,
    /// True only when a guarded mutation is demonstrably supported here.
    pub mutable: bool,
    /// Exact process-default CPU Set IDs. Empty means Windows-managed state.
    pub default_cpu_set_ids: Vec<u32>,
    /// Group-aware topology from GetSystemCpuSetInformation.
    pub cpu_sets: Vec<CpuSetInfo>,
    /// Primary-group affinity mask, full-width hex; exact on a one-group host.
    pub process_affinity_mask: Option<String>,
    pub system_affinity_mask: Option<String>,
    /// A restrictive affinity mask is honored above CPU Sets.
    pub affinity_restricts_cpu_sets: bool,
    pub note: Option<String>,
}

/// Canonicalize a CPU Set ID list for exact comparison. Windows does not
/// promise list order, so compare sorted sets; reject duplicates because a
/// duplicate list is not a meaningful process-default assignment.
fn canonical_ids(ids: &[u32], label: &str) -> Result<Vec<u32>, String> {
    if ids.len() > MAX_CPU_SET_IDS {
        return Err(format!("{label} exceeds the bounded CPU Set count"));
    }
    let mut sorted = ids.to_vec();
    sorted.sort_unstable();
    if sorted.windows(2).any(|pair| pair[0] == pair[1]) {
        return Err(format!("{label} contains duplicate CPU Set IDs"));
    }
    Ok(sorted)
}

fn validate_topology(groups: u16, sets: &[CpuSetInfo]) -> Result<(), String> {
    if groups == 0 {
        return Err("Windows processor group count is unavailable".into());
    }
    if sets.is_empty() {
        return Err("Windows reports no CPU Sets on this host".into());
    }
    if sets.len() > MAX_CPU_SET_RECORDS {
        return Err("Windows returned an unbounded CPU Set topology".into());
    }
    let mut seen = BTreeSet::new();
    for set in sets {
        if set.group >= groups {
            return Err("Windows returned a CPU Set outside the active processor groups".into());
        }
        if set.logical_processor_index >= 64 {
            return Err("Windows returned a group-relative logical processor index above 63".into());
        }
        if !seen.insert(set.id) {
            return Err("Windows returned duplicate CPU Set IDs".into());
        }
    }
    if groups == 1 && sets.len() > 64 {
        return Err("Windows returned more CPU Sets than a one-group host can contain".into());
    }
    Ok(())
}

/// Mutability prerequisites that are independent of a process handle.
/// A failure is an honest read-only explanation, not a read failure.
fn mutation_gate(groups: u16, sets: &[CpuSetInfo]) -> Result<(), String> {
    if groups != 1 {
        return Err(format!(
            "Host exposes {groups} Windows processor groups. CPU Set IDs and groups are reported read-only; \
             process-default CPU Set mutation is deliberately disabled because cross-group affinity semantics \
             are not verified on this build."
        ));
    }
    if sets.is_empty() {
        return Err("Windows reports no CPU Sets on this host.".into());
    }
    if sets.len() > 64 {
        return Err("Windows reports an inconsistent one-group CPU Set topology; mutation is disabled.".into());
    }
    Ok(())
}

/// An expected list may legitimately contain a parked/reserved set that was
/// observed earlier, so only topology membership is required for it. The
/// requested list is stricter because Windows would ignore those assignments.
fn validate_expected_membership(ids: &[u32], sets: &[CpuSetInfo]) -> Result<(), String> {
    for id in ids {
        if !sets.iter().any(|set| set.id == *id) {
            return Err(format!(
                "Expected CPU Set ID {id} is not present in the current Windows topology; refresh"
            ));
        }
    }
    Ok(())
}

/// Reject a requested assignment that Windows would silently ignore. Empty
/// means "clear to Windows-managed state" and is allowed.
fn validate_selection(next: &[u32], sets: &[CpuSetInfo]) -> Result<(), String> {
    for id in next {
        let found = sets
            .iter()
            .find(|set| set.id == *id)
            .ok_or_else(|| format!("CPU Set ID {id} is not present in the current Windows topology"))?;
        if found.parked {
            return Err(format!(
                "CPU Set ID {id} is parked; Windows can ignore assignments to parked sets. Refresh CPU topology."
            ));
        }
        if found.allocated && !found.allocated_to_target_process {
            return Err(format!(
                "CPU Set ID {id} is reserved for another process; Windows would ignore the assignment."
            ));
        }
    }
    Ok(())
}

/// Documented precedence: on a one-group host a restrictive process affinity
/// mask is honored above conflicting CPU Sets.
fn affinity_restriction(groups: u16, process: usize, system: usize) -> (bool, Option<&'static str>) {
    if groups == 1 {
        let restricts = process != system;
        let note = if restricts {
            Some(
                "A restrictive process affinity mask is set; Windows honors that mask above conflicting CPU Sets, \
                 so this process-default list is not effective affinity.",
            )
        } else {
            None
        };
        (restricts, note)
    } else {
        (
            false,
            Some(
                "Affinity-mask interaction was evaluated only for the process's primary processor group.",
            ),
        )
    }
}

fn join_ids(ids: &[u32]) -> String {
    ids.iter().map(u32::to_string).collect::<Vec<_>>().join(",")
}

#[cfg(windows)]
mod native {
    use super::*;
    use std::mem::{size_of, zeroed};
    use windows_sys::Win32::{
        Foundation::{CloseHandle, FILETIME, HANDLE, ERROR_INSUFFICIENT_BUFFER},
        System::{
            SystemInformation::{
                CpuSetInformation, GetSystemCpuSetInformation, SYSTEM_CPU_SET_INFORMATION,
                SYSTEM_CPU_SET_INFORMATION_ALLOCATED,
                SYSTEM_CPU_SET_INFORMATION_ALLOCATED_TO_TARGET_PROCESS,
                SYSTEM_CPU_SET_INFORMATION_PARKED, SYSTEM_CPU_SET_INFORMATION_REALTIME,
            },
            Threading::{
                GetActiveProcessorGroupCount, GetProcessAffinityMask, GetProcessDefaultCpuSets,
                GetProcessTimes, OpenProcess, SetProcessDefaultCpuSets,
                PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SET_LIMITED_INFORMATION,
            },
        },
    };

    struct Handle(HANDLE);

    impl Drop for Handle {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe { CloseHandle(self.0) };
            }
        }
    }

    fn active_groups() -> Result<u16, String> {
        let groups = unsafe { GetActiveProcessorGroupCount() };
        if groups == 0 {
            Err("Windows processor group count is unavailable".into())
        } else {
            Ok(groups)
        }
    }

    fn open(pid: u32, write: bool) -> Result<Handle, String> {
        if pid == 0 {
            return Err("Invalid process ID".into());
        }
        if pid <= 4 {
            return Err("Protected system PID has no editable CPU Set state".into());
        }
        if write && pid == std::process::id() {
            return Err("Task refuses to change its own process CPU Sets".into());
        }
        let access = PROCESS_QUERY_LIMITED_INFORMATION
            | if write { PROCESS_SET_LIMITED_INFORMATION } else { 0 };
        let raw = unsafe { OpenProcess(access, 0, pid) };
        if raw.is_null() {
            return Err(format!(
                "Cannot open process CPU Set state: {}",
                std::io::Error::last_os_error()
            ));
        }
        Ok(Handle(raw))
    }

    fn identity(raw: HANDLE, expected: &str) -> Result<(), String> {
        if expected.is_empty()
            || expected.len() > 20
            || !expected.bytes().all(|byte| byte.is_ascii_digit())
        {
            return Err("Invalid exact process creation identity".into());
        }
        let expected: u64 = expected.parse().map_err(|_| "Invalid exact process creation identity")?;
        if expected == 0 {
            return Err("Zero process creation identity".into());
        }
        let mut created: FILETIME = unsafe { zeroed() };
        let mut exited: FILETIME = unsafe { zeroed() };
        let mut kernel: FILETIME = unsafe { zeroed() };
        let mut user: FILETIME = unsafe { zeroed() };
        if unsafe { GetProcessTimes(raw, &mut created, &mut exited, &mut kernel, &mut user) } == 0 {
            return Err(format!(
                "Process creation time unavailable: {}",
                std::io::Error::last_os_error()
            ));
        }
        let observed = (u64::from(created.dwHighDateTime) << 32) | u64::from(created.dwLowDateTime);
        if observed != expected {
            return Err("Process identity changed since inspection; refresh CPU Set state".into());
        }
        Ok(())
    }

    /// Enumerate every CPU Set, annotated with Core Reservation flags for the
    /// inspected process. Records are variable-sized and must be walked by
    /// their `Size` field rather than by a fixed stride.
    fn topology(raw: HANDLE) -> Result<Vec<CpuSetInfo>, String> {
        let mut required = 0u32;
        // A NULL buffer intentionally fails with ERROR_INSUFFICIENT_BUFFER and
        // returns the required byte count; it is the documented sizing call.
        unsafe { GetSystemCpuSetInformation(std::ptr::null_mut(), 0, &mut required, raw, 0) };
        if required == 0 {
            return Err("Windows reports no CPU Sets on this host".into());
        }
        if required as usize > MAX_CPU_SET_RECORDS * 128 {
            return Err("Windows CPU Set information exceeds the bounded buffer".into());
        }
        let words = (required as usize).div_ceil(size_of::<u64>());
        let mut buffer = vec![0u64; words];
        let mut returned = 0u32;
        let ok = unsafe {
            GetSystemCpuSetInformation(
                buffer.as_mut_ptr().cast::<SYSTEM_CPU_SET_INFORMATION>(),
                required,
                &mut returned,
                raw,
                0,
            )
        };
        if ok == 0 {
            return Err(format!(
                "Windows cannot enumerate CPU Sets: {}",
                std::io::Error::last_os_error()
            ));
        }
        if returned > required {
            return Err("Windows returned an inconsistent CPU Set buffer length".into());
        }
        let mut sets = Vec::new();
        let base = buffer.as_ptr().cast::<u8>();
        let mut offset = 0usize;
        while offset + 8 <= returned as usize {
            let info = unsafe {
                std::ptr::read_unaligned(base.add(offset).cast::<SYSTEM_CPU_SET_INFORMATION>())
            };
            let size = info.Size as usize;
            if size < 8 {
                return Err("Windows returned a malformed CPU Set record".into());
            }
            if offset + size > returned as usize {
                return Err("Windows returned a truncated CPU Set record".into());
            }
            if info.Type == CpuSetInformation {
                let cpu_set = unsafe { info.Anonymous.CpuSet };
                let flags = unsafe { cpu_set.Anonymous1.AllFlags } as u32;
                sets.push(CpuSetInfo {
                    id: cpu_set.Id,
                    group: cpu_set.Group,
                    logical_processor_index: cpu_set.LogicalProcessorIndex,
                    core_index: cpu_set.CoreIndex,
                    last_level_cache_index: cpu_set.LastLevelCacheIndex,
                    numa_node_index: cpu_set.NumaNodeIndex,
                    efficiency_class: cpu_set.EfficiencyClass,
                    parked: flags & SYSTEM_CPU_SET_INFORMATION_PARKED != 0,
                    allocated: flags & SYSTEM_CPU_SET_INFORMATION_ALLOCATED != 0,
                    allocated_to_target_process: flags
                        & SYSTEM_CPU_SET_INFORMATION_ALLOCATED_TO_TARGET_PROCESS
                        != 0,
                    real_time: flags & SYSTEM_CPU_SET_INFORMATION_REALTIME != 0,
                });
            }
            offset += size;
            if sets.len() > MAX_CPU_SET_RECORDS {
                return Err("Windows returned an unbounded CPU Set topology".into());
            }
        }
        if sets.is_empty() {
            return Err("Windows returned no CPU Set records".into());
        }
        sets.sort_by_key(|set| (set.group, set.logical_processor_index, set.id));
        Ok(sets)
    }

    /// Read the exact process-default list. A successful zero-length result is
    /// Windows-managed state; an access/API failure must never look like an
    /// empty successful clear.
    fn read_default(raw: HANDLE) -> Result<Vec<u32>, String> {
        for _ in 0..2 {
            let mut required = 0u32;
            let ok = unsafe { GetProcessDefaultCpuSets(raw, std::ptr::null_mut(), 0, &mut required) };
            if ok == 0 {
                let error = std::io::Error::last_os_error();
                if error.raw_os_error() != Some(ERROR_INSUFFICIENT_BUFFER as i32) {
                    return Err(format!("Cannot query process-default CPU Sets: {error}"));
                }
            } else if required == 0 {
                return Ok(Vec::new());
            }
            if required as usize > MAX_CPU_SET_IDS {
                return Err("Windows returned an unbounded process-default CPU Set list".into());
            }
            if required == 0 {
                return Err(
                    "Windows requested an empty CPU Set buffer without reporting a Windows-managed state"
                        .into(),
                );
            }
            let mut ids = vec![0u32; required as usize];
            let mut got = 0u32;
            let ok = unsafe { GetProcessDefaultCpuSets(raw, ids.as_mut_ptr(), required, &mut got) };
            if ok == 0 {
                let error = std::io::Error::last_os_error();
                if error.raw_os_error() == Some(ERROR_INSUFFICIENT_BUFFER as i32) {
                    continue;
                }
                return Err(format!("Cannot read process-default CPU Sets: {error}"));
            }
            if got > required {
                return Err("Windows returned an inconsistent process-default CPU Set count".into());
            }
            ids.truncate(got as usize);
            return Ok(ids);
        }
        Err("Windows process-default CPU Sets changed repeatedly; refresh and retry".into())
    }

    fn write_default(raw: HANDLE, ids: &[u32]) -> Result<(), String> {
        let count = u32::try_from(ids.len())
            .map_err(|_| "Requested CPU Set list is too large for Windows".to_string())?;
        let pointer = if ids.is_empty() {
            std::ptr::null()
        } else {
            ids.as_ptr()
        };
        if unsafe { SetProcessDefaultCpuSets(raw, pointer, count) } == 0 {
            return Err(format!(
                "Windows denied the process-default CPU Set change: {}",
                std::io::Error::last_os_error()
            ));
        }
        Ok(())
    }

    fn affinity_state(
        raw: HANDLE,
        groups: u16,
    ) -> (Option<String>, Option<String>, bool, Option<String>) {
        let (mut process, mut system) = (0usize, 0usize);
        if unsafe { GetProcessAffinityMask(raw, &mut process, &mut system) } == 0 {
            return (
                None,
                None,
                false,
                Some(
                    "Process affinity mask is unavailable; CPU Set effectiveness cannot be compared with it."
                        .into(),
                ),
            );
        }
        if process == 0 || system == 0 || process & !system != 0 {
            return (
                None,
                None,
                false,
                Some(
                    "Windows returned inconsistent process affinity masks; CPU Set effectiveness cannot be compared."
                        .into(),
                ),
            );
        }
        let (restricts, restriction_note) = affinity_restriction(groups, process, system);
        (
            Some(format!("0x{process:X}")),
            Some(format!("0x{system:X}")),
            restricts,
            restriction_note.map(str::to_string),
        )
    }

    fn build_snapshot(
        pid: u32,
        raw: HANDLE,
        exact: &str,
        groups: u16,
        sets: Vec<CpuSetInfo>,
        default_ids: Vec<u32>,
    ) -> CpuSetsSnapshot {
        let mut notes: Vec<String> = Vec::new();
        let mut mutable = true;
        if let Err(reason) = mutation_gate(groups, &sets) {
            mutable = false;
            notes.push(reason);
        }
        if pid == std::process::id() {
            mutable = false;
            notes.push("Task does not change its own process CPU Sets.".into());
        } else if let Err(error) = crate::process_mutation_safety::require_unprotected_process(raw) {
            mutable = false;
            notes.push(format!(
                "Process protection could not be verified for editing: {error}"
            ));
        }
        let (process_mask, system_mask, affinity_restricts_cpu_sets, affinity_note) =
            affinity_state(raw, groups);
        if let Some(note) = affinity_note {
            notes.push(note);
        }
        if default_ids
            .iter()
            .any(|id| !sets.iter().any(|set| set.id == *id))
        {
            notes.push(
                "Windows reports a process-default CPU Set ID that is absent from the current topology; refresh."
                    .into(),
            );
        }
        CpuSetsSnapshot {
            creation_ticks: exact.into(),
            processor_group_count: groups,
            cpu_set_count: sets.len() as u32,
            mutable,
            default_cpu_set_ids: default_ids,
            cpu_sets: sets,
            process_affinity_mask: process_mask,
            system_affinity_mask: system_mask,
            affinity_restricts_cpu_sets,
            note: if notes.is_empty() {
                None
            } else {
                Some(notes.join(" "))
            },
        }
    }

    pub fn read(pid: u32, exact: &str) -> Result<CpuSetsSnapshot, String> {
        let handle = open(pid, false)?;
        identity(handle.0, exact)?;
        let groups = active_groups()?;
        let sets = topology(handle.0)?;
        validate_topology(groups, &sets)?;
        identity(handle.0, exact)?;
        let default_ids = canonical_ids(&read_default(handle.0)?, "Observed process-default CPU Set list")?;
        Ok(build_snapshot(pid, handle.0, exact, groups, sets, default_ids))
    }

    /// Compare-and-set against the exact process-default list. This is a
    /// sequence of kernel calls, not a transaction: identity is rechecked
    /// before and after, and the final list is verified. If Windows does not
    /// retain the requested list, the observed state is reported and no
    /// rollback is attempted because that state is no longer known to be ours.
    pub fn set(
        pid: u32,
        exact: &str,
        expected_cpu_set_ids: &[u32],
        next_cpu_set_ids: &[u32],
    ) -> Result<CpuSetsSnapshot, String> {
        let expected = canonical_ids(expected_cpu_set_ids, "Expected CPU Set list")?;
        let next = canonical_ids(next_cpu_set_ids, "Requested CPU Set list")?;
        let groups = active_groups()?;
        if groups != 1 {
            return Err(format!(
                "Process-default CPU Set mutation is disabled: host exposes {groups} Windows processor groups \
                 and cross-group affinity semantics are not verified on this build."
            ));
        }
        let handle = open(pid, true)?;
        identity(handle.0, exact)?;
        crate::process_mutation_safety::require_unprotected_process(handle.0)?;
        let sets = topology(handle.0)?;
        validate_topology(groups, &sets)?;
        mutation_gate(groups, &sets)?;
        validate_expected_membership(&expected, &sets)?;
        validate_selection(&next, &sets)?;
        let current = canonical_ids(&read_default(handle.0)?, "Observed process-default CPU Set list")?;
        if current != expected {
            return Err(
                "Process-default CPU Sets changed since inspection; refresh and retry".into(),
            );
        }
        identity(handle.0, exact)?;
        let mut final_ids = current.clone();
        if current != next {
            write_default(handle.0, &next)?;
            identity(handle.0, exact)?;
            let observed =
                canonical_ids(&read_default(handle.0)?, "Observed process-default CPU Set list")?;
            if observed != next {
                return Err(format!(
                    "Windows did not retain the requested process-default CPU Sets (observed [{}]). \
                     Task did not roll back because the observed state no longer matches the requested state; \
                     refresh before retrying.",
                    join_ids(&observed)
                ));
            }
            final_ids = observed;
        }
        identity(handle.0, exact)?;
        Ok(build_snapshot(pid, handle.0, exact, groups, sets, final_ids))
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use std::process::{Child, Command};

        struct Reap(Child);

        impl Drop for Reap {
            fn drop(&mut self) {
                let _ = self.0.kill();
                let _ = self.0.wait();
            }
        }

        fn disposable_child() -> (Reap, u32, String) {
            let child = Reap(
                Command::new("powershell.exe")
                    .args([
                        "-NoProfile",
                        "-NonInteractive",
                        "-Command",
                        "Start-Sleep -Seconds 40",
                    ])
                    .spawn()
                    .expect("spawn own disposable child"),
            );
            let pid = child.0.id();
            let ticks = crate::process_metadata::observe_creation_ticks(pid)
                .expect("exact child identity")
                .to_string();
            (child, pid, ticks)
        }

        #[test]
        fn live_cpu_set_topology_and_guarded_process_default_round_trip() {
            let (_child, pid, ticks) = disposable_child();
            let snapshot = read(pid, &ticks).expect("read child CPU Set state");
            assert_eq!(snapshot.creation_ticks, ticks);
            assert!(snapshot.processor_group_count >= 1);
            assert_eq!(snapshot.cpu_set_count as usize, snapshot.cpu_sets.len());
            assert!(!snapshot.cpu_sets.is_empty());
            assert!(snapshot
                .cpu_sets
                .iter()
                .all(|set| set.group < snapshot.processor_group_count));
            assert!(snapshot.cpu_sets.iter().all(|set| set.logical_processor_index < 64));
            let unique: BTreeSet<u32> = snapshot.cpu_sets.iter().map(|set| set.id).collect();
            assert_eq!(unique.len(), snapshot.cpu_sets.len());
            let min_id = unique.iter().next().copied().unwrap_or(0);
            let max_id = unique.iter().next_back().copied().unwrap_or(0);
            eprintln!(
                "LANE_B_HOST processorGroups={} cpuSets={} groups={:?} ids={}..{} \
                 flagsZero={} defaultBefore=[{}] mutable={} affinity={:?}/{:?} restricts={}",
                snapshot.processor_group_count,
                snapshot.cpu_set_count,
                snapshot.cpu_sets.iter().map(|set| set.group).collect::<BTreeSet<_>>(),
                min_id,
                max_id,
                snapshot
                    .cpu_sets
                    .iter()
                    .all(|set| !set.parked && !set.allocated && !set.real_time),
                join_ids(&snapshot.default_cpu_set_ids),
                snapshot.mutable,
                snapshot.process_affinity_mask,
                snapshot.system_affinity_mask,
                snapshot.affinity_restricts_cpu_sets
            );

            if snapshot.processor_group_count > 1 {
                // Read-only on multi-group hosts: the gate must be explicit and
                // must refuse mutation before it can touch the child.
                assert!(!snapshot.mutable);
                assert!(snapshot
                    .note
                    .as_deref()
                    .unwrap_or_default()
                    .contains("processor groups"));
                let refusal = set(pid, &ticks, &snapshot.default_cpu_set_ids, &snapshot.default_cpu_set_ids)
                    .expect_err("multi-group mutation must fail closed");
                assert!(refusal.contains("disabled"), "unexpected refusal: {refusal}");
                return;
            }

            assert!(snapshot.mutable, "fresh ordinary child should be editable: {:?}", snapshot.note);
            assert!(!snapshot.affinity_restricts_cpu_sets);
            let prior = snapshot.default_cpu_set_ids.clone();
            let usable: Vec<u32> = snapshot
                .cpu_sets
                .iter()
                .filter(|set| !set.parked && !(set.allocated && !set.allocated_to_target_process))
                .map(|set| set.id)
                .collect();
            assert!(!usable.is_empty(), "no usable CPU Set on this host");
            let single = usable
                .iter()
                .copied()
                .find(|id| !(prior.len() == 1 && prior[0] == *id))
                .expect("a CPU Set different from the current default");
            let other = usable
                .iter()
                .copied()
                .find(|id| *id != single)
                .expect("a second distinct CPU Set");

            let narrowed = set(pid, &ticks, &prior, &[single]).expect("set one CPU Set");
            assert_eq!(narrowed.default_cpu_set_ids, vec![single]);
            assert_eq!(narrowed.creation_ticks, ticks);
            assert!(!narrowed.affinity_restricts_cpu_sets);
            eprintln!(
                "LANE_B_SET single={} defaultAfterSet=[{}] cpuSetCount={}",
                single,
                join_ids(&narrowed.default_cpu_set_ids),
                narrowed.cpu_set_count
            );

            let stale = set(pid, &ticks, &prior, &[other])
                .expect_err("stale expected list must be refused");
            assert!(stale.contains("changed since inspection"), "unexpected stale error: {stale}");
            assert_eq!(read(pid, &ticks).expect("reread after stale refusal").default_cpu_set_ids, vec![single]);

            let unknown = set(pid, &ticks, &[single], &[u32::MAX])
                .expect_err("unknown CPU Set ID must be refused");
            assert!(unknown.contains("not present"), "unexpected unknown error: {unknown}");
            assert_eq!(read(pid, &ticks).expect("reread after unknown refusal").default_cpu_set_ids, vec![single]);

            let duplicate = set(pid, &ticks, &[single], &[single, single])
                .expect_err("duplicate CPU Set IDs must be refused");
            assert!(duplicate.contains("duplicate"), "unexpected duplicate error: {duplicate}");

            let wrong_ticks = (ticks.parse::<u64>().expect("ticks") + 1).to_string();
            let identity_error = set(pid, &wrong_ticks, &[single], &prior)
                .expect_err("wrong creation identity must be refused");
            assert!(identity_error.contains("identity changed"), "unexpected identity error: {identity_error}");
            assert_eq!(
                read(pid, &ticks).expect("reread after identity refusal").default_cpu_set_ids,
                vec![single]
            );

            let restored = set(pid, &ticks, &[single], &prior).expect("restore prior CPU Set state");
            assert_eq!(restored.default_cpu_set_ids, prior);
            eprintln!(
                "LANE_B_RESTORE defaultAfterRestore=[{}] identity={}",
                join_ids(&restored.default_cpu_set_ids),
                restored.creation_ticks
            );

            let self_error = set(std::process::id(), &ticks, &[], &[])
                .expect_err("Task must refuse its own process");
            assert!(self_error.contains("own process"), "unexpected self error: {self_error}");

            let system_error = read(4, &ticks).expect_err("system PID must be refused");
            assert!(system_error.contains("Protected system PID"), "unexpected system PID error: {system_error}");
        }
    }
}

#[cfg(windows)]
pub use native::{read, set};

#[cfg(not(windows))]
pub fn read(_pid: u32, _exact: &str) -> Result<CpuSetsSnapshot, String> {
    Err("Windows-only process CPU Sets".into())
}

#[cfg(not(windows))]
pub fn set(
    _pid: u32,
    _exact: &str,
    _expected_cpu_set_ids: &[u32],
    _next_cpu_set_ids: &[u32],
) -> Result<CpuSetsSnapshot, String> {
    Err("Windows-only process CPU Sets".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cpu_set(id: u32, group: u16, logical: u8, parked: bool, allocated: bool, to_target: bool) -> CpuSetInfo {
        CpuSetInfo {
            id,
            group,
            logical_processor_index: logical,
            core_index: logical,
            last_level_cache_index: logical,
            numa_node_index: 0,
            efficiency_class: 0,
            parked,
            allocated,
            allocated_to_target_process: to_target,
            real_time: false,
        }
    }

    #[test]
    fn canonical_ids_sorts_and_rejects_duplicates_and_oversize_lists() {
        assert_eq!(canonical_ids(&[9, 2, 5], "list").unwrap(), vec![2, 5, 9]);
        assert!(canonical_ids(&[2, 2], "list").unwrap_err().contains("duplicate"));
        assert!(canonical_ids(&vec![7u32; MAX_CPU_SET_IDS + 1], "list")
            .unwrap_err()
            .contains("bounded"));
    }

    #[test]
    fn topology_validation_rejects_inconsistent_windows_data() {
        let good = vec![cpu_set(256, 0, 0, false, false, false), cpu_set(257, 0, 1, false, false, false)];
        assert!(validate_topology(1, &good).is_ok());
        assert!(validate_topology(0, &good).unwrap_err().contains("group count"));
        assert!(validate_topology(1, &[]).unwrap_err().contains("no CPU Sets"));
        assert!(validate_topology(1, &[cpu_set(256, 1, 0, false, false, false)])
            .unwrap_err()
            .contains("outside"));
        assert!(validate_topology(1, &[cpu_set(256, 0, 64, false, false, false)])
            .unwrap_err()
            .contains("above 63"));
        assert!(validate_topology(1, &[cpu_set(256, 0, 0, false, false, false), cpu_set(256, 0, 1, false, false, false)])
            .unwrap_err()
            .contains("duplicate"));
        assert!(validate_topology(2, &[cpu_set(256, 0, 0, false, false, false), cpu_set(257, 1, 0, false, false, false)])
            .is_ok());
    }

    #[test]
    fn mutation_gate_is_fail_closed_above_one_processor_group() {
        let sets = vec![cpu_set(256, 0, 0, false, false, false)];
        assert!(mutation_gate(1, &sets).is_ok());
        let refusal = mutation_gate(2, &sets).expect_err("multi-group must be read-only");
        assert!(refusal.contains("2 Windows processor groups"));
        assert!(refusal.contains("deliberately disabled"));
        assert!(!refusal.contains("not supported by Windows"));
    }

    #[test]
    fn selection_rejects_unknown_duplicate_parked_and_foreign_reserved_sets() {
        let sets = vec![
            cpu_set(256, 0, 0, false, false, false),
            cpu_set(257, 0, 1, true, false, false),
            cpu_set(258, 0, 2, false, true, false),
            cpu_set(259, 0, 3, false, true, true),
        ];
        assert!(validate_selection(&[], &sets).is_ok(), "empty clears to Windows-managed state");
        assert!(validate_selection(&[256, 259], &sets).is_ok());
        assert!(validate_selection(&[999], &sets).unwrap_err().contains("not present"));
        assert!(validate_selection(&[257], &sets).unwrap_err().contains("parked"));
        assert!(validate_selection(&[258], &sets).unwrap_err().contains("reserved for another process"));
        assert!(validate_expected_membership(&[256, 259], &sets).is_ok());
        assert!(validate_expected_membership(&[], &sets).is_ok());
        assert!(validate_expected_membership(&[999], &sets)
            .unwrap_err()
            .contains("Expected CPU Set ID 999 is not present"));
    }

    #[test]
    fn affinity_restriction_is_reported_only_where_it_can_be_measured() {
        let (restricts, note) = affinity_restriction(1, 0x3, 0xFFFFFF);
        assert!(restricts);
        assert!(note.unwrap().contains("honors that mask above"));
        assert_eq!(affinity_restriction(1, 0xFFFFFF, 0xFFFFFF), (false, None));
        let (restricts, note) = affinity_restriction(2, 0x3, 0xFFFFFF);
        assert!(!restricts);
        assert!(note.unwrap().contains("primary processor group"));
    }

    #[test]
    fn serde_contract_uses_camel_case_and_exact_ids() {
        let snapshot = CpuSetsSnapshot {
            creation_ticks: "133900000001000000".into(),
            processor_group_count: 1,
            cpu_set_count: 1,
            mutable: true,
            default_cpu_set_ids: vec![256],
            cpu_sets: vec![cpu_set(256, 0, 0, false, false, false)],
            process_affinity_mask: Some("0xFFFFFFFF".into()),
            system_affinity_mask: Some("0xFFFFFFFF".into()),
            affinity_restricts_cpu_sets: false,
            note: None,
        };
        let value = serde_json::to_value(&snapshot).expect("serialize snapshot");
        assert_eq!(value["creationTicks"], "133900000001000000");
        assert_eq!(value["processorGroupCount"], 1);
        assert_eq!(value["cpuSetCount"], 1);
        assert_eq!(value["defaultCpuSetIds"][0], 256);
        assert_eq!(value["cpuSets"][0]["logicalProcessorIndex"], 0);
        assert_eq!(value["cpuSets"][0]["allocatedToTargetProcess"], false);
        assert_eq!(value["affinityRestrictsCpuSets"], false);
        assert!(value.get("default_cpu_set_ids").is_none());
    }
}
