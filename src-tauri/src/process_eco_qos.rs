//! Windows process EcoQoS execution-speed hint, not a Task-owned sampler.
//! Do not conflate a process's explicitly configured power throttling state
//! with Task's *own* minimized sampling-efficiency preference.
use serde::Serialize;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EcoQosSnapshot {
    pub creation_ticks: String,
    /// "automatic": Windows owns QoS heuristics; "eco": explicit EcoQoS;
    /// "high": explicitly disabled throttling. This is *not* CPU priority.
    pub mode: &'static str,
    pub control_mask: u32,
    pub state_mask: u32,
    pub source: &'static str,
}

/// Guarded composite state for the Windows Task Manager Efficiency Mode
/// *pair*. This is an observation of what Windows currently reports; Chrome
/// and Edge apply the same pair themselves, so `full` is a detected state, not
/// proof that Task applied it.
// Test-only reference contract. A production build wires the composite
// Efficiency Mode through `process_efficiency_mode` (see lib.rs); this second,
// independent implementation is compiled only for the in-file tests and the
// read-only `tests/process_eco_qos_lane_a_review.rs` cross-contract harness.
#[cfg(any(test, not(windows)))]
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EfficiencyModeSnapshot {
    pub creation_ticks: String,
    pub priority_class: u32,
    /// Same vocabulary as Task's existing priority menu: 0x40 is "idle";
    /// Windows Task Manager presents that class as "Low".
    pub priority_label: &'static str,
    pub control_mask: u32,
    pub state_mask: u32,
    pub eco_mode: &'static str,
    /// True only when both halves are present right now.
    pub efficiency_mode: bool,
    /// "full" | "off" | "partial".
    pub composite: &'static str,
    /// "lowPriorityWithoutEco" | "ecoWithoutLowPriority" when partial.
    pub partial_reason: Option<&'static str>,
    pub source: &'static str,
}

/// Result of one guarded composite transaction. `prior_*` is the state this
/// exact call observed and replaced. It is CALLER-SUPPLIED and
/// compare-and-set-verified on restore — it is not a signed or server-side
/// authenticated receipt, and it proves nothing once the process exits.
#[cfg(any(test, not(windows)))]
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EfficiencyModeReceipt {
    pub snapshot: EfficiencyModeSnapshot,
    pub prior_priority_class: u32,
    pub prior_control_mask: u32,
    pub prior_state_mask: u32,
    pub changed: bool,
    pub restored: bool,
}

const EXECUTION_SPEED: u32 = 1;

fn policy(control: u32, state: u32) -> &'static str {
    if control & EXECUTION_SPEED == 0 {
        "automatic"
    } else if state & EXECUTION_SPEED != 0 {
        "eco"
    } else {
        "high"
    }
}
fn proposed_masks(control: u32, state: u32, next: &str) -> Result<(u32, u32), String> {
    if state & !control != 0 {
        return Err("Windows reported an inconsistent process power policy".into());
    }
    match next {
        "automatic" => Ok((control & !EXECUTION_SPEED, state & !EXECUTION_SPEED)),
        "eco" => Ok((control | EXECUTION_SPEED, state | EXECUTION_SPEED)),
        "high" => Ok((control | EXECUTION_SPEED, state & !EXECUTION_SPEED)),
        _ => Err("Invalid process EcoQoS policy".into()),
    }
}

/// `IDLE_PRIORITY_CLASS`. Windows Task Manager's priority list presents this
/// class to users as "Low"; Task's existing priority menu calls the same class
/// "idle". Efficiency Mode lowers base priority to this class, NOT
/// `BELOW_NORMAL_PRIORITY_CLASS` (0x4000), which Task Manager labels
/// "Below normal". The UI renders both names ("Low (0x40) / Idle").
#[cfg(test)]
const LOW_PRIORITY: u32 = 0x40;
#[cfg(test)]
const REALTIME_PRIORITY: u32 = 0x100;
#[cfg(test)]
const PRIORITY_LABELS: [(u32, &str); 6] = [
    (0x40, "idle"),
    (0x4000, "belowNormal"),
    (0x20, "normal"),
    (0x8000, "aboveNormal"),
    (0x80, "high"),
    (0x100, "realtime"),
];

#[cfg(test)]
fn priority_label(class: u32) -> &'static str {
    PRIORITY_LABELS
        .iter()
        .find(|(code, _)| *code == class)
        .map(|(_, label)| *label)
        .unwrap_or("unknown")
}

/// Restoration must be guaranteed *before* either half of Efficiency Mode is
/// written. A Realtime or unrecognized current class cannot be restored by
/// this module, so the composite action fails closed instead of half-applying.
#[cfg(test)]
fn restorable_priority(class: u32) -> Result<(), String> {
    if class == REALTIME_PRIORITY {
        return Err("Realtime priority cannot be restored by Task; Efficiency Mode is refused so the process keeps its original state.".into());
    }
    if priority_label(class) == "unknown" {
        return Err(
            "Unrecognized Windows priority class; Task cannot guarantee restoration.".into(),
        );
    }
    Ok(())
}

/// What Windows currently reports, not attribution of who set it.
#[cfg(test)]
fn composite_state(
    priority: u32,
    control: u32,
    state: u32,
) -> (&'static str, bool, Option<&'static str>) {
    let low = priority == LOW_PRIORITY;
    let eco = control & EXECUTION_SPEED != 0 && state & EXECUTION_SPEED != 0;
    match (low, eco) {
        (true, true) => ("full", true, None),
        (false, false) => ("off", false, None),
        (true, false) => ("partial", false, Some("lowPriorityWithoutEco")),
        (false, true) => ("partial", false, Some("ecoWithoutLowPriority")),
    }
}

/// Enable only the execution-speed bit while preserving timer-resolution and
/// any future Windows power flag.
#[cfg(test)]
fn efficiency_masks(control: u32, state: u32) -> Result<(u32, u32), String> {
    if state & !control != 0 {
        return Err("Windows reported an inconsistent process power policy".into());
    }
    Ok((control | EXECUTION_SPEED, state | EXECUTION_SPEED))
}

#[cfg(windows)]
mod native {
    use super::*;
    use std::{
        ffi::c_void,
        mem::{size_of, zeroed},
    };
    use windows_sys::Win32::{
        Foundation::{CloseHandle, FILETIME, HANDLE},
        System::Threading::{
            GetProcessInformation, GetProcessTimes, OpenProcess,
            PROCESS_POWER_THROTTLING_CURRENT_VERSION, PROCESS_POWER_THROTTLING_STATE,
            PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SET_INFORMATION, ProcessPowerThrottling,
            SetProcessInformation,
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
    fn open(pid: u32, write: bool) -> Result<Handle, String> {
        if pid <= 4 {
            return Err("Protected system process; power policy unavailable".into());
        }
        if write && pid == std::process::id() {
            return Err("Task cannot change its own process power policy".into());
        }
        let rights =
            PROCESS_QUERY_LIMITED_INFORMATION | if write { PROCESS_SET_INFORMATION } else { 0 };
        let handle = unsafe { OpenProcess(rights, 0, pid) };
        if handle.is_null() {
            return Err(format!(
                "Windows denied process policy access: {}",
                std::io::Error::last_os_error()
            ));
        }
        Ok(Handle(handle))
    }
    fn identity(handle: HANDLE, expected: &str) -> Result<u64, String> {
        if expected.is_empty()
            || expected.len() > 20
            || !expected.bytes().all(|b| b.is_ascii_digit())
        {
            return Err("Invalid full-resolution process creation identity".into());
        }
        let expected: u64 = expected.parse().map_err(|_| "Invalid creation identity")?;
        if expected == 0 {
            return Err("Zero process creation identity".into());
        }
        let mut a: FILETIME = unsafe { zeroed() };
        let mut b: FILETIME = unsafe { zeroed() };
        let mut c: FILETIME = unsafe { zeroed() };
        let mut d: FILETIME = unsafe { zeroed() };
        if unsafe { GetProcessTimes(handle, &mut a, &mut b, &mut c, &mut d) } == 0 {
            return Err(format!(
                "Cannot read process identity: {}",
                std::io::Error::last_os_error()
            ));
        }
        let observed = (u64::from(a.dwHighDateTime) << 32) | u64::from(a.dwLowDateTime);
        if observed != expected {
            return Err("Process identity changed; refresh before changing EcoQoS".into());
        }
        Ok(observed)
    }
    fn state(handle: HANDLE) -> Result<PROCESS_POWER_THROTTLING_STATE, String> {
        let mut data = PROCESS_POWER_THROTTLING_STATE {
            Version: PROCESS_POWER_THROTTLING_CURRENT_VERSION,
            ControlMask: 0,
            StateMask: 0,
        };
        if unsafe {
            GetProcessInformation(
                handle,
                ProcessPowerThrottling,
                (&mut data as *mut PROCESS_POWER_THROTTLING_STATE).cast::<c_void>(),
                size_of::<PROCESS_POWER_THROTTLING_STATE>() as u32,
            )
        } == 0
        {
            return Err(format!(
                "Windows process power policy unavailable: {}",
                std::io::Error::last_os_error()
            ));
        }
        if data.Version != PROCESS_POWER_THROTTLING_CURRENT_VERSION {
            return Err("Windows returned unsupported power policy version".into());
        }
        if data.StateMask & !data.ControlMask != 0 {
            return Err("Windows returned inconsistent power policy masks".into());
        }
        Ok(data)
    }
    /// Open query-only first, verify exact identity and the shared
    /// critical/PPL refusal, then open a write-capable handle and re-verify
    /// both on THAT handle. Task therefore never holds a write-capable handle
    /// for a protected/critical process, and identity is proven on the exact
    /// handle used for the mutation.
    fn guarded_handle(pid: u32, exact: &str) -> Result<(Handle, u64), String> {
        let query = open(pid, false)?;
        let ticks = identity(query.0, exact)?;
        crate::process_mutation_safety::require_unprotected_process(query.0)?;
        drop(query);
        let write = open(pid, true)?;
        let again = identity(write.0, exact)?;
        if again != ticks {
            return Err("Process identity changed between inspection and mutation".into());
        }
        crate::process_mutation_safety::require_unprotected_process(write.0)?;
        Ok((write, ticks))
    }
    fn output(ticks: u64, state: PROCESS_POWER_THROTTLING_STATE) -> EcoQosSnapshot {
        EcoQosSnapshot {
            creation_ticks: ticks.to_string(),
            mode: policy(state.ControlMask, state.StateMask),
            control_mask: state.ControlMask,
            state_mask: state.StateMask,
            source: "Windows GetProcessInformation/ProcessPowerThrottling",
        }
    }
    #[cfg(test)]
    fn priority_class(handle: HANDLE) -> Result<u32, String> {
        use windows_sys::Win32::System::Threading::GetPriorityClass;
        let class = unsafe { GetPriorityClass(handle) };
        if class == 0 {
            return Err(format!(
                "Cannot read process priority: {}",
                std::io::Error::last_os_error()
            ));
        }
        Ok(class)
    }
    #[cfg(test)]
    fn write_priority(handle: HANDLE, class: u32) -> Result<(), String> {
        use windows_sys::Win32::System::Threading::SetPriorityClass;
        if unsafe { SetPriorityClass(handle, class) } == 0 {
            return Err(format!(
                "Windows denied the priority change: {}",
                std::io::Error::last_os_error()
            ));
        }
        Ok(())
    }
    #[cfg(test)]
    fn write_masks(handle: HANDLE, control: u32, state: u32) -> Result<(), String> {
        let target = PROCESS_POWER_THROTTLING_STATE {
            Version: PROCESS_POWER_THROTTLING_CURRENT_VERSION,
            ControlMask: control,
            StateMask: state,
        };
        if unsafe {
            SetProcessInformation(
                handle,
                ProcessPowerThrottling,
                (&target as *const PROCESS_POWER_THROTTLING_STATE).cast::<c_void>(),
                size_of::<PROCESS_POWER_THROTTLING_STATE>() as u32,
            )
        } == 0
        {
            return Err(format!(
                "Windows denied EcoQoS change: {}",
                std::io::Error::last_os_error()
            ));
        }
        Ok(())
    }
    #[cfg(test)]
    fn observe(handle: HANDLE) -> Result<(u32, PROCESS_POWER_THROTTLING_STATE), String> {
        Ok((priority_class(handle)?, state(handle)?))
    }
    #[cfg(test)]
    thread_local! {
        static FAIL_READBACK: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
    }
    /// Test seam: inject a failure of the *post-write* verification read. The
    /// pre-write compare-and-set still reads for real, so a test can prove the
    /// rollback path rather than a validation path.
    #[cfg(test)]
    pub fn force_readback_failure(value: bool) {
        FAIL_READBACK.with(|flag| flag.set(value));
    }
    #[cfg(test)]
    fn observe_after_write(
        handle: HANDLE,
    ) -> Result<(u32, PROCESS_POWER_THROTTLING_STATE), String> {
        #[cfg(test)]
        if FAIL_READBACK.with(|flag| flag.get()) {
            return Err("Simulated post-write readback failure".into());
        }
        observe(handle)
    }
    /// Post-mutation verification. Every failure path (identity re-check,
    /// unreadable state, unexpected state) attempts an ownership-bounded
    /// rollback and reports truthfully whether it completed, so a caller never
    /// sees a bare `?` that skips restoration.
    #[cfg(test)]
    fn confirm_after_write(
        handle: HANDLE,
        exact: &str,
        target: (u32, u32, u32),
        wrote: (bool, bool),
        original: (u32, u32, u32),
        context: &str,
    ) -> Result<(u32, PROCESS_POWER_THROTTLING_STATE), String> {
        if let Err(e) = identity(handle, exact) {
            let rolled_back = rollback(handle, wrote, original, target);
            return Err(mutation_error(
                &format!("{context}; identity re-check failed: {e}"),
                &rolled_back,
            ));
        }
        match observe_after_write(handle) {
            Ok((priority, state)) => {
                if triple(priority, &state) == target {
                    Ok((priority, state))
                } else {
                    let rolled_back = rollback(handle, wrote, original, target);
                    Err(mutation_error(
                        &format!("{context}; Windows reported an unexpected state"),
                        &rolled_back,
                    ))
                }
            }
            Err(e) => {
                let rolled_back = rollback(handle, wrote, original, target);
                Err(mutation_error(
                    &format!("{context}; state readback failed: {e}"),
                    &rolled_back,
                ))
            }
        }
    }
    #[cfg(test)]
    fn triple(priority: u32, state: &PROCESS_POWER_THROTTLING_STATE) -> (u32, u32, u32) {
        (priority, state.ControlMask, state.StateMask)
    }
    #[cfg(test)]
    fn snapshot(
        ticks: u64,
        priority: u32,
        state: &PROCESS_POWER_THROTTLING_STATE,
    ) -> EfficiencyModeSnapshot {
        let (composite, efficiency_mode, partial_reason) =
            composite_state(priority, state.ControlMask, state.StateMask);
        EfficiencyModeSnapshot {
            creation_ticks: ticks.to_string(),
            priority_class: priority,
            priority_label: priority_label(priority),
            control_mask: state.ControlMask,
            state_mask: state.StateMask,
            eco_mode: policy(state.ControlMask, state.StateMask),
            efficiency_mode,
            composite,
            partial_reason,
            source: "Windows GetPriorityClass + GetProcessInformation/ProcessPowerThrottling",
        }
    }
    /// Fail closed when *either* half of the compare-and-set moved.
    #[cfg(test)]
    fn require_expected(
        handle: HANDLE,
        expected: (u32, u32, u32),
    ) -> Result<(u32, PROCESS_POWER_THROTTLING_STATE), String> {
        let (priority, state) = observe(handle)?;
        if triple(priority, &state) != expected {
            return Err(
                "Process priority or power policy changed since inspection; refresh and retry."
                    .into(),
            );
        }
        Ok((priority, state))
    }
    #[cfg(test)]
    struct Rollback {
        /// A field we wrote no longer holds our value, so another writer owns
        /// it now; it is deliberately left untouched.
        left_to_third_party: bool,
        failures: Vec<String>,
    }
    /// Undo only what this call wrote, and only while the field still holds our
    /// value. A newer third-party change is reported, never overwritten.
    #[cfg(test)]
    fn rollback(
        handle: HANDLE,
        wrote: (bool, bool),
        original: (u32, u32, u32),
        applied: (u32, u32, u32),
    ) -> Rollback {
        let mut out = Rollback {
            left_to_third_party: false,
            failures: Vec::new(),
        };
        let current = match observe(handle) {
            Ok((priority, state)) => triple(priority, &state),
            Err(e) => {
                out.failures.push(e);
                return out;
            }
        };
        if wrote.1 {
            if (current.1, current.2) == (applied.1, applied.2) {
                if let Err(e) = write_masks(handle, original.1, original.2) {
                    out.failures.push(e);
                }
            } else {
                out.left_to_third_party = true;
            }
        }
        if wrote.0 {
            if current.0 == applied.0 {
                if let Err(e) = write_priority(handle, original.0) {
                    out.failures.push(e);
                }
            } else {
                out.left_to_third_party = true;
            }
        }
        out
    }
    #[cfg(test)]
    fn mutation_error(context: &str, rollback: &Rollback) -> String {
        if !rollback.failures.is_empty() {
            format!(
                "{context}; rollback incomplete: {}",
                rollback.failures.join(" | ")
            )
        } else if rollback.left_to_third_party {
            format!("{context}; a newer change by another writer was left untouched")
        } else {
            format!("{context}; the previous priority and power policy were restored")
        }
    }
    #[cfg(test)]
    pub fn read_efficiency(pid: u32, exact: &str) -> Result<EfficiencyModeSnapshot, String> {
        let handle = open(pid, false)?;
        let ticks = identity(handle.0, exact)?;
        let (priority, found) = observe(handle.0)?;
        identity(handle.0, exact)?;
        Ok(snapshot(ticks, priority, &found))
    }
    /// One guarded transaction that applies Task Manager's documented pair:
    /// LOW base priority plus EcoQoS execution speed. Not atomic across the two
    /// Win32 setters; a failed second write rolls back only the half we own.
    #[cfg(test)]
    pub fn apply_efficiency(
        pid: u32,
        exact: &str,
        expected_priority: u32,
        expected_control: u32,
        expected_state: u32,
    ) -> Result<EfficiencyModeReceipt, String> {
        // Validate the entire request BEFORE opening a writable HANDLE.
        let (target_control, target_state) = efficiency_masks(expected_control, expected_state)?;
        restorable_priority(expected_priority)?;
        let (handle, ticks) = guarded_handle(pid, exact)?;
        let expected = (expected_priority, expected_control, expected_state);
        let (observed_priority, observed) = require_expected(handle.0, expected)?;
        let original = triple(observed_priority, &observed);
        let target = (LOW_PRIORITY, target_control, target_state);
        if original == target {
            return Ok(EfficiencyModeReceipt {
                snapshot: snapshot(ticks, observed_priority, &observed),
                prior_priority_class: original.0,
                prior_control_mask: original.1,
                prior_state_mask: original.2,
                changed: false,
                restored: false,
            });
        }
        let mut wrote_priority = false;
        if original.0 != LOW_PRIORITY {
            if let Err(e) = write_priority(handle.0, LOW_PRIORITY) {
                return Err(format!(
                    "Windows denied the Low priority half of Efficiency Mode: {e}"
                ));
            }
            wrote_priority = true;
        }
        let mut wrote_masks = false;
        if (original.1, original.2) != (target_control, target_state) {
            if let Err(e) = write_masks(handle.0, target_control, target_state) {
                let applied = (
                    if wrote_priority {
                        LOW_PRIORITY
                    } else {
                        original.0
                    },
                    original.1,
                    original.2,
                );
                let rolled_back = rollback(handle.0, (wrote_priority, false), original, applied);
                return Err(mutation_error(
                    &format!("Windows denied the EcoQoS half of Efficiency Mode: {e}"),
                    &rolled_back,
                ));
            }
            wrote_masks = true;
        }
        match confirm_after_write(
            handle.0,
            exact,
            target,
            (wrote_priority, wrote_masks),
            original,
            "Efficiency Mode was applied",
        ) {
            Ok((applied_priority, applied_state)) => Ok(EfficiencyModeReceipt {
                snapshot: snapshot(ticks, applied_priority, &applied_state),
                prior_priority_class: original.0,
                prior_control_mask: original.1,
                prior_state_mask: original.2,
                changed: wrote_priority || wrote_masks,
                restored: false,
            }),
            Err(e) => Err(e),
        }
    }
    /// Restore the exact captured triple, failing closed if a third writer (or
    /// the user's own priority menu) changed either half since the receipt.
    // The eight fields mirror the IPC expected/target pair exactly; packing them
    // into a tuple would obscure which value is compared and which is written.
    #[cfg(test)]
    #[allow(clippy::too_many_arguments)]
    pub fn restore_efficiency(
        pid: u32,
        exact: &str,
        expected_priority: u32,
        expected_control: u32,
        expected_state: u32,
        prior_priority: u32,
        prior_control: u32,
        prior_state: u32,
    ) -> Result<EfficiencyModeReceipt, String> {
        restorable_priority(prior_priority)?;
        if prior_state & !prior_control != 0 {
            return Err("Stored power policy to restore is inconsistent".into());
        }
        if expected_state & !expected_control != 0 {
            return Err("Observed power policy is inconsistent".into());
        }
        let (handle, ticks) = guarded_handle(pid, exact)?;
        let expected = (expected_priority, expected_control, expected_state);
        let (observed_priority, observed) = require_expected(handle.0, expected)?;
        let original = triple(observed_priority, &observed);
        let target = (prior_priority, prior_control, prior_state);
        if original == target {
            return Ok(EfficiencyModeReceipt {
                snapshot: snapshot(ticks, observed_priority, &observed),
                prior_priority_class: original.0,
                prior_control_mask: original.1,
                prior_state_mask: original.2,
                changed: false,
                restored: true,
            });
        }
        let mut wrote_priority = false;
        if original.0 != target.0 {
            if let Err(e) = write_priority(handle.0, target.0) {
                return Err(format!("Windows denied the priority restore: {e}"));
            }
            wrote_priority = true;
        }
        let mut wrote_masks = false;
        if (original.1, original.2) != (target.1, target.2) {
            if let Err(e) = write_masks(handle.0, target.1, target.2) {
                let applied = (
                    if wrote_priority {
                        target.0
                    } else {
                        original.0
                    },
                    original.1,
                    original.2,
                );
                let rolled_back = rollback(handle.0, (wrote_priority, false), original, applied);
                return Err(mutation_error(
                    &format!("Windows denied the power-policy restore: {e}"),
                    &rolled_back,
                ));
            }
            wrote_masks = true;
        }
        match confirm_after_write(
            handle.0,
            exact,
            target,
            (wrote_priority, wrote_masks),
            original,
            "Restore was applied",
        ) {
            Ok((applied_priority, applied_state)) => Ok(EfficiencyModeReceipt {
                snapshot: snapshot(ticks, applied_priority, &applied_state),
                prior_priority_class: original.0,
                prior_control_mask: original.1,
                prior_state_mask: original.2,
                changed: wrote_priority || wrote_masks,
                restored: true,
            }),
            Err(e) => Err(e),
        }
    }
    pub fn read(pid: u32, exact: &str) -> Result<EcoQosSnapshot, String> {
        let handle = open(pid, false)?;
        let ticks = identity(handle.0, exact)?;
        let found = state(handle.0)?;
        identity(handle.0, exact)?;
        Ok(output(ticks, found))
    }
    /// Compare-and-set on the same verified process HANDLE, preserving every
    /// unrelated Windows power flag (including timer-resolution policy).
    pub fn set(
        pid: u32,
        exact: &str,
        expected_control: u32,
        expected_state: u32,
        next: &str,
    ) -> Result<EcoQosSnapshot, String> {
        // Validate request BEFORE opening any writable process HANDLE.
        let (next_control, next_state) = proposed_masks(expected_control, expected_state, next)?;
        let (handle, ticks) = guarded_handle(pid, exact)?;
        let observed = state(handle.0)?;
        if observed.ControlMask != expected_control || observed.StateMask != expected_state {
            return Err(
                "Process EcoQoS policy changed since inspection; refresh and retry.".into(),
            );
        }
        if observed.ControlMask == next_control && observed.StateMask == next_state {
            return Ok(output(ticks, observed));
        }
        let target = PROCESS_POWER_THROTTLING_STATE {
            Version: PROCESS_POWER_THROTTLING_CURRENT_VERSION,
            ControlMask: next_control,
            StateMask: next_state,
        };
        if unsafe {
            SetProcessInformation(
                handle.0,
                ProcessPowerThrottling,
                (&target as *const PROCESS_POWER_THROTTLING_STATE).cast::<c_void>(),
                size_of::<PROCESS_POWER_THROTTLING_STATE>() as u32,
            )
        } == 0
        {
            return Err(format!(
                "Windows denied EcoQoS change: {}",
                std::io::Error::last_os_error()
            ));
        }
        identity(handle.0, exact)?;
        let applied = state(handle.0)?;
        if applied.ControlMask != next_control || applied.StateMask != next_state {
            return Err("Windows did not retain the requested EcoQoS state; refresh.".into());
        }
        Ok(output(ticks, applied))
    }
    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn changes_only_disposable_child_and_restores_policy() {
            use std::process::{Child, Command};
            struct Reap(Child);
            impl Drop for Reap {
                fn drop(&mut self) {
                    let _ = self.0.kill();
                    let _ = self.0.wait();
                }
            }
            let child = Command::new("powershell.exe")
                .args([
                    "-NoProfile",
                    "-NonInteractive",
                    "-Command",
                    "Start-Sleep -Seconds 25",
                ])
                .spawn()
                .expect("spawn harmless child under this test's ownership");
            let child = Reap(child);
            let pid = child.0.id();
            let ticks = crate::process_metadata::observe_creation_ticks(pid)
                .expect("exact disposable child FILETIME")
                .to_string();
            let prior = read(pid, &ticks).expect("child QoS policy");
            let target = if prior.mode == "eco" { "high" } else { "eco" };
            let changed = set(pid, &ticks, prior.control_mask, prior.state_mask, target)
                .expect("explicitly change only this disposable child");
            assert_eq!(changed.mode, target);
            assert_eq!(
                changed.control_mask & !EXECUTION_SPEED,
                prior.control_mask & !EXECUTION_SPEED
            );
            assert_eq!(
                changed.state_mask & !EXECUTION_SPEED,
                prior.state_mask & !EXECUTION_SPEED
            );
            let latest = read(pid, &ticks).expect("post-change child state");
            assert_eq!(latest.mode, target);
            assert!(
                set(
                    pid,
                    &ticks,
                    prior.control_mask,
                    prior.state_mask,
                    "automatic"
                )
                .unwrap_err()
                .contains("changed since inspection"),
                "stale compare-and-set must fail closed"
            );
            let invalid = (ticks.parse::<u64>().unwrap() + 1).to_string();
            assert!(
                set(
                    pid,
                    &invalid,
                    changed.control_mask,
                    changed.state_mask,
                    "automatic"
                )
                .unwrap_err()
                .contains("identity changed"),
                "a recycled same-second PID must never be changed"
            );
            let restored = set(
                pid,
                &ticks,
                changed.control_mask,
                changed.state_mask,
                prior.mode,
            )
            .expect("restore disposable process's original QoS");
            assert_eq!(restored.control_mask, prior.control_mask);
            assert_eq!(restored.state_mask, prior.state_mask);
        }

        #[test]
        fn self_read_and_mutation_rejected_without_side_effects() {
            let handle = Handle(unsafe {
                OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, std::process::id())
            });
            assert!(!handle.0.is_null());
            let mut a: FILETIME = unsafe { zeroed() };
            let mut b: FILETIME = unsafe { zeroed() };
            let mut c: FILETIME = unsafe { zeroed() };
            let mut d: FILETIME = unsafe { zeroed() };
            assert_ne!(
                unsafe { GetProcessTimes(handle.0, &mut a, &mut b, &mut c, &mut d) },
                0
            );
            let ticks =
                ((u64::from(a.dwHighDateTime) << 32) | u64::from(a.dwLowDateTime)).to_string();
            let snapshot = read(std::process::id(), &ticks)
                .expect("Windows 11 process power policy must be queryable");
            assert_eq!(snapshot.creation_ticks, ticks);
            assert!(matches!(snapshot.mode, "automatic" | "eco" | "high"));
            assert!(
                read(
                    std::process::id(),
                    &(ticks.parse::<u64>().unwrap() + 1).to_string()
                )
                .unwrap_err()
                .contains("identity changed")
            );
            assert!(
                set(
                    std::process::id(),
                    &ticks,
                    snapshot.control_mask,
                    snapshot.state_mask,
                    "eco"
                )
                .unwrap_err()
                .contains("Task cannot")
            );
        }
    }
}

#[cfg(windows)]
// Used by the Tauri command wrappers; the read-only `#[path]` harnesses that
// compile this file call only the composite half, so `read` looks unused there.
#[allow(unused_imports)]
pub use native::{read, set};
// Test-only half of the contract: the read-only `#[path]` harness calls these,
// a production build has no caller for them.
#[cfg(all(windows, test))]
pub use native::{apply_efficiency, read_efficiency, restore_efficiency};
#[cfg(not(windows))]
pub fn read(_pid: u32, _exact: &str) -> Result<EcoQosSnapshot, String> {
    Err("Process EcoQoS requires Windows".into())
}
#[cfg(not(windows))]
pub fn set(
    _pid: u32,
    _exact: &str,
    _expected_control: u32,
    _expected_state: u32,
    _next: &str,
) -> Result<EcoQosSnapshot, String> {
    Err("Process EcoQoS requires Windows".into())
}
#[cfg(not(windows))]
pub fn read_efficiency(_pid: u32, _exact: &str) -> Result<EfficiencyModeSnapshot, String> {
    Err("Composite Efficiency Mode requires Windows".into())
}
#[cfg(not(windows))]
pub fn apply_efficiency(
    _pid: u32,
    _exact: &str,
    _expected_priority: u32,
    _expected_control: u32,
    _expected_state: u32,
) -> Result<EfficiencyModeReceipt, String> {
    Err("Composite Efficiency Mode requires Windows".into())
}
#[cfg(not(windows))]
pub fn restore_efficiency(
    _pid: u32,
    _exact: &str,
    _expected_priority: u32,
    _expected_control: u32,
    _expected_state: u32,
    _prior_priority: u32,
    _prior_control: u32,
    _prior_state: u32,
) -> Result<EfficiencyModeReceipt, String> {
    Err("Composite Efficiency Mode requires Windows".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn modes_are_three_way_and_preserve_unrelated_win32_policy_bits() {
        assert_eq!(policy(0, 0), "automatic");
        assert_eq!(policy(1, 1), "eco");
        assert_eq!(policy(1, 0), "high");
        assert_eq!(proposed_masks(4, 4, "eco").unwrap(), (5, 5));
        assert_eq!(proposed_masks(5, 5, "automatic").unwrap(), (4, 4));
        assert_eq!(proposed_masks(5, 5, "high").unwrap(), (5, 4));
        assert_eq!(proposed_masks(5, 4, "eco").unwrap(), (5, 5));
        assert!(proposed_masks(4, 4, "not-a-mode").is_err());
        assert!(proposed_masks(0, 4, "eco").is_err());
    }

    #[test]
    fn composite_requires_low_priority_and_ecosysqos_both() {
        assert_eq!(composite_state(0x20, 0, 0), ("off", false, None));
        assert_eq!(composite_state(0x40, 5, 5), ("full", true, None));
        assert_eq!(
            composite_state(0x40, 0, 0),
            ("partial", false, Some("lowPriorityWithoutEco"))
        );
        // Explicit "high" power policy (execution-speed throttling disabled)
        // is not EcoQoS, so Low priority alone must never be called full.
        assert_eq!(
            composite_state(0x40, 1, 0),
            ("partial", false, Some("lowPriorityWithoutEco"))
        );
        assert_eq!(
            composite_state(0x20, 5, 5),
            ("partial", false, Some("ecoWithoutLowPriority"))
        );
        assert_eq!(
            composite_state(0x4000, 5, 5),
            ("partial", false, Some("ecoWithoutLowPriority"))
        );
        // A half-set execution-speed mask is not EcoQoS at all.
        assert_eq!(composite_state(0x20, 5, 4), ("off", false, None));
    }

    #[test]
    fn efficiency_masks_preserve_unrelated_policy_and_reject_inconsistency() {
        assert_eq!(efficiency_masks(4, 4).unwrap(), (5, 5));
        assert_eq!(efficiency_masks(0, 0).unwrap(), (1, 1));
        assert_eq!(efficiency_masks(6, 4).unwrap(), (7, 5));
        assert!(efficiency_masks(0, 4).is_err());
    }

    #[test]
    fn only_restorable_windows_classes_may_be_captured_or_restored() {
        assert!(restorable_priority(0x40).is_ok());
        assert!(restorable_priority(0x4000).is_ok());
        assert!(restorable_priority(0x20).is_ok());
        assert!(restorable_priority(0x8000).is_ok());
        assert!(restorable_priority(0x80).is_ok());
        assert!(restorable_priority(0x100)
            .unwrap_err()
            .contains("Realtime"));
        assert!(restorable_priority(0x1234)
            .unwrap_err()
            .contains("Unrecognized"));
        assert_eq!(priority_label(0x40), "idle");
        assert_eq!(priority_label(0x4000), "belowNormal");
        assert_eq!(priority_label(0x1234), "unknown");
    }

    #[cfg(windows)]
    #[test]
    fn composite_applies_verifies_and_restores_disposable_child() {
        use std::process::{Child, Command};
        struct Reap(Child);
        impl Drop for Reap {
            fn drop(&mut self) {
                let _ = self.0.kill();
                let _ = self.0.wait();
            }
        }
        let child = Reap(
            Command::new("powershell.exe")
                .args([
                    "-NoProfile",
                    "-NonInteractive",
                    "-Command",
                    "Start-Sleep -Seconds 30",
                ])
                .spawn()
                .expect("own disposable child"),
        );
        let pid = child.0.id();
        let ticks = crate::process_metadata::observe_creation_ticks(pid)
            .expect("exact disposable child FILETIME")
            .to_string();
        let prior = read_efficiency(pid, &ticks).expect("read composite state");
        let prior_triple = (prior.priority_class, prior.control_mask, prior.state_mask);
        // A fresh PowerShell child is Normal priority; a Realtime process could
        // never be restored by Task, so this would be an environment surprise,
        // not something to skip silently.
        assert_ne!(prior.priority_class, 0x100, "disposable child must be restorable");
        let apply_start = std::time::Instant::now();
        let applied = apply_efficiency(pid, &ticks, prior_triple.0, prior_triple.1, prior_triple.2)
            .expect("apply composite to disposable child");
        let apply_elapsed = apply_start.elapsed();
        // One guarded transaction is a fixed handful of Win32 calls on one
        // HANDLE; anything near this bound would mean polling or bulk work crept in.
        assert!(
            apply_elapsed < std::time::Duration::from_millis(250),
            "apply must stay bounded, took {apply_elapsed:?}"
        );
        assert_eq!(applied.snapshot.priority_class, 0x40);
        assert_eq!(applied.snapshot.priority_label, "idle");
        assert!(applied.snapshot.efficiency_mode);
        assert_eq!(applied.snapshot.composite, "full");
        assert_eq!(
            (
                applied.prior_priority_class,
                applied.prior_control_mask,
                applied.prior_state_mask
            ),
            prior_triple
        );
        assert!(applied.changed);
        // Verify through an independent read, not just the returned receipt.
        let direct = read_efficiency(pid, &ticks).expect("post-apply readback");
        assert_eq!(direct.priority_class, 0x40);
        assert_eq!(direct.control_mask & 1, 1);
        assert_eq!(direct.state_mask & 1, 1);
        assert!(direct.efficiency_mode);
        // Idempotent re-apply performs no additional write.
        let again = apply_efficiency(
            pid,
            &ticks,
            direct.priority_class,
            direct.control_mask,
            direct.state_mask,
        )
        .expect("idempotent apply");
        assert!(!again.changed);
        // Both halves participate in the compare-and-set.
        assert!(apply_efficiency(
            pid,
            &ticks,
            prior_triple.0,
            direct.control_mask,
            direct.state_mask
        )
        .unwrap_err()
        .contains("changed since inspection"));
        let forged = (ticks.parse::<u64>().unwrap() + 1).to_string();
        assert!(apply_efficiency(
            pid,
            &forged,
            prior_triple.0,
            prior_triple.1,
            prior_triple.2
        )
        .unwrap_err()
        .contains("identity changed"));
        // Self-mutation must be refused with Task's OWN exact identity, so the
        // refusal is the self guard rather than an identity mismatch.
        let own_ticks = crate::process_metadata::observe_creation_ticks(std::process::id())
            .expect("own exact creation identity")
            .to_string();
        assert!(apply_efficiency(
            std::process::id(),
            &own_ticks,
            prior_triple.0,
            prior_triple.1,
            prior_triple.2
        )
        .unwrap_err()
        .contains("Task cannot"));
        let applied_triple = (direct.priority_class, direct.control_mask, direct.state_mask);
        let restore_start = std::time::Instant::now();
        let restored = restore_efficiency(
            pid,
            &ticks,
            applied_triple.0,
            applied_triple.1,
            applied_triple.2,
            prior_triple.0,
            prior_triple.1,
            prior_triple.2,
        )
        .expect("restore disposable child");
        let restore_elapsed = restore_start.elapsed();
        assert!(
            restore_elapsed < std::time::Duration::from_millis(250),
            "restore must stay bounded, took {restore_elapsed:?}"
        );
        eprintln!(
            "bounded composite transaction: apply {apply_elapsed:?}, restore {restore_elapsed:?}"
        );
        assert!(restored.restored && restored.changed);
        assert_eq!(
            (
                restored.snapshot.priority_class,
                restored.snapshot.control_mask,
                restored.snapshot.state_mask
            ),
            prior_triple
        );
        assert_eq!(restored.snapshot.composite, prior.composite);
        // Restore must fail closed when the observed state drifted.
        assert!(restore_efficiency(
            pid,
            &ticks,
            applied_triple.0,
            applied_triple.1,
            applied_triple.2,
            prior_triple.0,
            prior_triple.1,
            prior_triple.2
        )
        .unwrap_err()
        .contains("changed since inspection"));
        // Restoring to Realtime is never attempted.
        assert!(restore_efficiency(
            pid,
            &ticks,
            prior_triple.0,
            prior_triple.1,
            prior_triple.2,
            0x100,
            prior_triple.1,
            prior_triple.2
        )
        .unwrap_err()
        .contains("Realtime"));
    }

    #[cfg(windows)]
    #[test]
    fn unreadable_post_write_state_still_restores_the_disposable_child() {
        use std::process::{Child, Command};
        struct Reap(Child);
        impl Drop for Reap {
            fn drop(&mut self) {
                let _ = self.0.kill();
                let _ = self.0.wait();
                super::native::force_readback_failure(false);
            }
        }
        let child = Reap(
            Command::new("powershell.exe")
                .args([
                    "-NoProfile",
                    "-NonInteractive",
                    "-Command",
                    "Start-Sleep -Seconds 25",
                ])
                .spawn()
                .expect("own disposable child"),
        );
        let pid = child.0.id();
        let ticks = crate::process_metadata::observe_creation_ticks(pid)
            .expect("exact disposable child FILETIME")
            .to_string();
        let prior = read_efficiency(pid, &ticks).expect("read composite state");
        assert_ne!(prior.priority_class, 0x100, "disposable child must be restorable");
        super::native::force_readback_failure(true);
        let error = apply_efficiency(pid, &ticks, prior.priority_class, prior.control_mask, prior.state_mask)
            .expect_err("post-write readback failure must be reported, never hidden");
        super::native::force_readback_failure(false);
        // Honest error: the write happened, verification failed, and the
        // previous state was restored rather than left half-applied.
        assert!(error.contains("readback failed"), "unexpected error: {error}");
        assert!(
            error.contains("previous priority and power policy were restored"),
            "rollback must be attempted and reported: {error}"
        );
        let after = read_efficiency(pid, &ticks).expect("read state after injected failure");
        assert_eq!(after.priority_class, prior.priority_class);
        assert_eq!(after.control_mask, prior.control_mask);
        assert_eq!(after.state_mask, prior.state_mask);
        assert_eq!(after.composite, prior.composite);
    }

    #[cfg(windows)]
    #[test]
    fn eco_only_is_reported_partial_never_as_efficiency_mode() {
        use std::process::{Child, Command};
        struct Reap(Child);
        impl Drop for Reap {
            fn drop(&mut self) {
                let _ = self.0.kill();
                let _ = self.0.wait();
            }
        }
        let child = Reap(
            Command::new("powershell.exe")
                .args([
                    "-NoProfile",
                    "-NonInteractive",
                    "-Command",
                    "Start-Sleep -Seconds 25",
                ])
                .spawn()
                .expect("own disposable child"),
        );
        let pid = child.0.id();
        let ticks = crate::process_metadata::observe_creation_ticks(pid)
            .expect("exact disposable child FILETIME")
            .to_string();
        let prior = read_efficiency(pid, &ticks).expect("read composite state");
        if prior.priority_class != 0x40 {
            let eco = set(pid, &ticks, prior.control_mask, prior.state_mask, "eco")
                .expect("apply EcoQoS half only");
            let snap = read_efficiency(pid, &ticks).expect("read partial state");
            assert_eq!(snap.composite, "partial");
            assert_eq!(snap.partial_reason, Some("ecoWithoutLowPriority"));
            assert!(!snap.efficiency_mode);
            assert_eq!(snap.priority_class, prior.priority_class);
            assert_eq!(snap.eco_mode, "eco");
            let back = set(pid, &ticks, eco.control_mask, eco.state_mask, prior.eco_mode)
                .expect("restore EcoQoS half");
            assert_eq!(back.control_mask, prior.control_mask);
            assert_eq!(back.state_mask, prior.state_mask);
        }
        // The composite invariant must hold in every observed case.
        let latest = read_efficiency(pid, &ticks).expect("final read");
        assert_eq!(
            latest.efficiency_mode,
            latest.priority_class == 0x40
                && latest.control_mask & 1 != 0
                && latest.state_mask & 1 != 0
        );
    }
}
