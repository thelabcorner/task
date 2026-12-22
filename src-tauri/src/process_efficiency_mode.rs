//! Composite Windows process "Efficiency Mode" action, source-led from the
//! documented Microsoft Task Manager behavior: lower the process base priority
//! to Low (`IDLE_PRIORITY_CLASS`, 0x40) and set the process execution-speed
//! quality-of-service policy to EcoQoS.
//!
//! This is deliberately NOT a transaction. Windows exposes priority and
//! power-throttling as two independent values on independent APIs, so this
//! module applies exactly two guarded legs on one verified process HANDLE,
//! verifies each leg, and performs a conditional restore of the first leg if
//! the second leg fails. It never invents an original state.
//!
//! Windows exposes no atomic compare-and-swap for priority class or process
//! power throttling: the expected-value comparison below is compare-then-set,
//! so an unrelated writer can still win between Task's check and write. The
//! conditional restore narrows and re-checks that window but cannot close it.
//! Task therefore reports "best-effort, non-atomic" and never claims that a
//! process was restored merely because a restore call was attempted.
//!
//! Every request is compare-and-set against an explicit expected triple
//! (priority class label, full ControlMask, full StateMask) and applies an
//! explicit user-confirmed target triple. The UI constructs the target; this
//! module does not infer or fabricate target bits from a boolean mode.
use serde::Serialize;

const IDLE: u32 = 0x40;
const BELOW_NORMAL: u32 = 0x4000;
const NORMAL: u32 = 0x20;
const ABOVE_NORMAL: u32 = 0x8000;
const HIGH: u32 = 0x80;
const REALTIME: u32 = 0x100;
const EXECUTION_SPEED: u32 = 1;

const PRIORITIES: [(&str, u32); 6] = [
    ("idle", IDLE),
    ("belowNormal", BELOW_NORMAL),
    ("normal", NORMAL),
    ("aboveNormal", ABOVE_NORMAL),
    ("high", HIGH),
    ("realtime", REALTIME),
];

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EfficiencyModeSnapshot {
    /// Exact NT FILETIME decimal text for the process generation inspected.
    pub creation_ticks: String,
    /// Task's established priority-class vocabulary, e.g. "idle".
    pub priority_class: String,
    /// Raw Windows priority class code; 0x40 is Low / IDLE_PRIORITY_CLASS.
    pub priority_class_code: u32,
    /// Task Manager's display vocabulary, derived strictly from the class
    /// code (0x40 -> "Low"). This is a label mapping, not a claim that Task
    /// reproduces Task Manager's exact internal implementation.
    pub task_manager_priority_label: &'static str,
    /// Full Windows process power-throttling control mask.
    pub control_mask: u32,
    /// Full Windows process power-throttling state mask.
    pub eco_state_mask: u32,
    /// "automatic", "eco", or "high" for the execution-speed QoS bit.
    pub eco_mode: &'static str,
    /// "efficiency" only when both Low priority and explicit EcoQoS are
    /// observed; "baseline" only when neither is observed; "partial" when
    /// exactly one leg is observed; "unknown" for an unrecognized class code.
    pub efficiency_mode: &'static str,
    /// False when Task would refuse a mutation (system/self/protected).
    pub mutable: bool,
    pub mutation_block_reason: Option<String>,
    pub source: &'static str,
}

fn class_code(label: &str) -> Option<u32> {
    PRIORITIES
        .iter()
        .find(|(name, _)| *name == label)
        .map(|(_, code)| *code)
}

fn class_label(code: u32) -> Option<&'static str> {
    PRIORITIES
        .iter()
        .find(|(_, value)| *value == code)
        .map(|(name, _)| *name)
}

fn task_manager_label(code: u32) -> &'static str {
    match code {
        IDLE => "Low",
        BELOW_NORMAL => "Below normal",
        NORMAL => "Normal",
        ABOVE_NORMAL => "Above normal",
        HIGH => "High",
        REALTIME => "Realtime",
        _ => "Unavailable",
    }
}

fn requested_code(label: &str, what: &str) -> Result<u32, String> {
    if label == "realtime" {
        return Err(
            "Realtime priority is deliberately unavailable: it can starve Windows input and I/O threads."
                .into(),
        );
    }
    class_code(label).ok_or_else(|| format!("Unknown {what} process priority class"))
}

fn validate_masks(control: u32, state: u32, what: &str) -> Result<(), String> {
    if state & !control != 0 {
        return Err(format!("{what} EcoQoS masks are inconsistent"));
    }
    Ok(())
}

fn eco_policy(control: u32, state: u32) -> &'static str {
    if control & EXECUTION_SPEED == 0 {
        "automatic"
    } else if state & EXECUTION_SPEED != 0 {
        "eco"
    } else {
        "high"
    }
}

fn efficiency_mode(priority: u32, control: u32, state: u32) -> &'static str {
    if class_label(priority).is_none() {
        return "unknown";
    }
    let low = priority == IDLE;
    let eco = control & EXECUTION_SPEED != 0 && state & EXECUTION_SPEED != 0;
    if low && eco {
        "efficiency"
    } else if !low && !eco {
        "baseline"
    } else {
        "partial"
    }
}

/// Validate one explicit transition before opening a writable process handle.
/// The target is intentionally not derived here; it is the exact triple the
/// user reviewed. The enable UI is responsible for preserving unrelated power
/// bits (`observed | EXECUTION_SPEED`); a restore target is the exact captured
/// triple and may legitimately differ in other bits. Realtime is rejected in
/// either direction.
fn validate_transition(
    expected_priority_class: &str,
    expected_control_mask: u32,
    expected_state_mask: u32,
    target_priority_class: &str,
    target_control_mask: u32,
    target_state_mask: u32,
) -> Result<(u32, u32), String> {
    validate_masks(expected_control_mask, expected_state_mask, "Expected")?;
    validate_masks(target_control_mask, target_state_mask, "Target")?;
    let expected = requested_code(expected_priority_class, "current")?;
    let target = requested_code(target_priority_class, "target")?;
    Ok((expected, target))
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
            GetPriorityClass, GetProcessInformation, GetProcessTimes, OpenProcess,
            PROCESS_POWER_THROTTLING_CURRENT_VERSION, PROCESS_POWER_THROTTLING_STATE,
            PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SET_INFORMATION, ProcessPowerThrottling,
            SetPriorityClass, SetProcessInformation,
        },
    };

    /// Serializes this module's composite mutations inside Task. Windows offers
    /// no process-level transaction, so two Task invocations for the same or
    /// different PIDs could otherwise interleave their two legs. External
    /// writers remain outside this lock; the TOCTOU caveat still applies.
    static MUTATION_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

    fn mutation_lock() -> std::sync::MutexGuard<'static, ()> {
        MUTATION_LOCK
            .lock()
            .unwrap_or_else(|poison| poison.into_inner())
    }

    struct Handle(HANDLE);
    impl Drop for Handle {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe { CloseHandle(self.0) };
            }
        }
    }

    fn open(pid: u32, write: bool) -> Result<Handle, String> {
        if write && pid <= 4 {
            return Err(
                "Windows system processes (PID 0-4) are protected from Efficiency Mode changes"
                    .into(),
            );
        }
        if write && pid == std::process::id() {
            return Err("Task cannot change its own process efficiency mode".into());
        }
        let rights =
            PROCESS_QUERY_LIMITED_INFORMATION | if write { PROCESS_SET_INFORMATION } else { 0 };
        let handle = unsafe { OpenProcess(rights, 0, pid) };
        if handle.is_null() {
            return Err(format!(
                "Windows denied process efficiency-mode access: {}",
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
        let expected: u64 = expected
            .parse()
            .map_err(|_| "Invalid process creation identity".to_string())?;
        if expected == 0 {
            return Err("Zero process creation identity".into());
        }
        let mut a: FILETIME = unsafe { zeroed() };
        let mut b: FILETIME = unsafe { zeroed() };
        let mut c: FILETIME = unsafe { zeroed() };
        let mut d: FILETIME = unsafe { zeroed() };
        if unsafe { GetProcessTimes(handle, &mut a, &mut b, &mut c, &mut d) } == 0 {
            return Err(format!(
                "Cannot re-verify process identity: {}",
                std::io::Error::last_os_error()
            ));
        }
        let observed = (u64::from(a.dwHighDateTime) << 32) | u64::from(a.dwLowDateTime);
        if observed != expected {
            return Err(
                "Process identity changed; refresh before changing Efficiency Mode.".into(),
            );
        }
        Ok(observed)
    }

    fn priority(handle: HANDLE) -> Result<u32, String> {
        let class = unsafe { GetPriorityClass(handle) };
        if class == 0 {
            return Err(format!(
                "Cannot read process priority: {}",
                std::io::Error::last_os_error()
            ));
        }
        Ok(class)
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
            return Err("Windows returned an unsupported power policy version".into());
        }
        if data.StateMask & !data.ControlMask != 0 {
            return Err("Windows returned inconsistent process power-policy masks".into());
        }
        Ok(data)
    }

    fn write_state(
        handle: HANDLE,
        control: u32,
        state_mask: u32,
    ) -> Result<(), String> {
        let target = PROCESS_POWER_THROTTLING_STATE {
            Version: PROCESS_POWER_THROTTLING_CURRENT_VERSION,
            ControlMask: control,
            StateMask: state_mask,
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
                "Windows denied the EcoQoS change: {}",
                std::io::Error::last_os_error()
            ));
        }
        Ok(())
    }

    fn mutability(pid: u32, handle: HANDLE) -> (bool, Option<String>) {
        if pid <= 4 {
            return (
                false,
                Some("Windows system processes (PID 0-4) are protected from Efficiency Mode changes".into()),
            );
        }
        if pid == std::process::id() {
            return (
                false,
                Some("Task cannot change its own process efficiency mode".into()),
            );
        }
        match crate::process_mutation_safety::require_unprotected_process(handle) {
            Ok(()) => (true, None),
            Err(reason) => (false, Some(reason)),
        }
    }

    fn output(
        ticks: u64,
        priority_code: u32,
        eco: &PROCESS_POWER_THROTTLING_STATE,
        mutable: bool,
        reason: Option<String>,
    ) -> EfficiencyModeSnapshot {
        EfficiencyModeSnapshot {
            creation_ticks: ticks.to_string(),
            priority_class: class_label(priority_code).unwrap_or("unavailable").into(),
            priority_class_code: priority_code,
            task_manager_priority_label: task_manager_label(priority_code),
            control_mask: eco.ControlMask,
            eco_state_mask: eco.StateMask,
            eco_mode: eco_policy(eco.ControlMask, eco.StateMask),
            efficiency_mode: efficiency_mode(priority_code, eco.ControlMask, eco.StateMask),
            mutable,
            mutation_block_reason: reason,
            source: "Windows GetPriorityClass + GetProcessInformation/ProcessPowerThrottling; exact PID+FILETIME",
        }
    }

    pub fn read(pid: u32, creation_ticks: &str) -> Result<EfficiencyModeSnapshot, String> {
        let handle = open(pid, false)?;
        let ticks = identity(handle.0, creation_ticks)?;
        let priority_code = priority(handle.0)?;
        let eco = state(handle.0)?;
        identity(handle.0, creation_ticks)?;
        let (mutable, reason) = mutability(pid, handle.0);
        Ok(output(ticks, priority_code, &eco, mutable, reason))
    }

    #[derive(Clone, Copy, PartialEq, Eq)]
    enum PriorityRestore {
        Restored,
        AlreadyPrior,
    }
    #[derive(Clone, Copy, PartialEq, Eq)]
    enum EcoRestore {
        Restored,
        AlreadyPrior,
    }

    /// Restore the priority leg only when the observed state is still exactly
    /// the value Task wrote. Never overwrite a third-party change.
    fn rollback_priority(
        handle: HANDLE,
        creation_ticks: &str,
        target_priority: u32,
        previous_priority: u32,
    ) -> Result<PriorityRestore, String> {
        identity(handle, creation_ticks)
            .map_err(|error| format!("identity could not be re-verified ({error})"))?;
        crate::process_mutation_safety::require_unprotected_process(handle)
            .map_err(|error| format!("protection could not be re-verified ({error})"))?;
        let current = priority(handle)?;
        if current == previous_priority {
            return Ok(PriorityRestore::AlreadyPrior);
        }
        if current != target_priority {
            return Err(format!(
                "priority changed to {} after Task's write; refusing to overwrite an unverified value",
                task_manager_label(current)
            ));
        }
        if unsafe { SetPriorityClass(handle, previous_priority) } == 0 {
            return Err(format!(
                "Windows denied the conditional priority restore: {}",
                std::io::Error::last_os_error()
            ));
        }
        let restored = priority(handle)?;
        if restored != previous_priority {
            return Err(format!(
                "Windows did not retain the restored {} priority",
                task_manager_label(previous_priority)
            ));
        }
        Ok(PriorityRestore::Restored)
    }

    /// Restore the EcoQoS leg only when it still equals the target Task wrote.
    /// Identity and protection are re-verified immediately before this write,
    /// matching the priority leg because the critical flag is dynamic.
    fn rollback_eco(
        handle: HANDLE,
        creation_ticks: &str,
        previous_control: u32,
        previous_state: u32,
        target_control: u32,
        target_state: u32,
    ) -> Result<EcoRestore, String> {
        identity(handle, creation_ticks)
            .map_err(|error| format!("identity could not be re-verified ({error})"))?;
        crate::process_mutation_safety::require_unprotected_process(handle)
            .map_err(|error| format!("protection could not be re-verified ({error})"))?;
        let observed = state(handle)?;
        if observed.ControlMask == previous_control && observed.StateMask == previous_state {
            return Ok(EcoRestore::AlreadyPrior);
        }
        if observed.ControlMask != target_control || observed.StateMask != target_state {
            return Err(
                "EcoQoS masks changed to a third value after Task's write; refusing to overwrite an unverified value"
                    .into(),
            );
        }
        write_state(handle, previous_control, previous_state)?;
        let restored = state(handle)?;
        if restored.ControlMask != previous_control || restored.StateMask != previous_state {
            return Err("Windows did not retain the restored EcoQoS masks".into());
        }
        Ok(EcoRestore::Restored)
    }

    /// Test-only override for the reporting read. Production has no switch.
    fn report_eco(handle: HANDLE) -> Result<PROCESS_POWER_THROTTLING_STATE, String> {
        #[cfg(test)]
        if matches!(
            test_hooks::mode(),
            test_hooks::FAIL_ECO_REPORT_READ
                | test_hooks::FAIL_PRIORITY_READBACK_AND_ECO_REPORT
        ) {
            return Err("injected reporting read failure".into());
        }
        state(handle)
    }

    /// Every post-write failure path lands here. It attempts a guarded,
    /// readback-verified restore of each leg Task wrote, then reports exactly
    /// which legs were restored, already at prior, refused, unverified, or
    /// persisted. It never claims a blanket restoration.
    #[allow(clippy::too_many_arguments)]
    fn restore_and_report(
        handle: HANDLE,
        creation_ticks: &str,
        expected_priority: u32,
        target_priority: u32,
        expected_control: u32,
        expected_state: u32,
        target_control: u32,
        target_state: u32,
        priority_was_applied: bool,
        eco_was_applied: bool,
        detail: &str,
    ) -> String {
        let mut notes = Vec::new();
        let observed_eco = report_eco(handle).ok();
        match observed_eco.as_ref() {
            Some(eco)
                if eco.ControlMask == target_control && eco.StateMask == target_state =>
            {
                if eco_was_applied {
                    match rollback_eco(
                        handle,
                        creation_ticks,
                        expected_control,
                        expected_state,
                        target_control,
                        target_state,
                    ) {
                        Ok(EcoRestore::Restored) => notes.push(
                            "EcoQoS restore was attempted and readback-verified (best-effort, non-atomic)"
                                .to_string(),
                        ),
                        Ok(EcoRestore::AlreadyPrior) => notes.push(
                            "EcoQoS was already back at the expected masks; no EcoQoS write was needed"
                                .to_string(),
                        ),
                        Err(reason) => notes.push(format!(
                            "EcoQoS target leg persists; guarded EcoQoS restore was refused or failed: {reason}"
                        )),
                    }
                } else {
                    notes.push(
                        "EcoQoS target masks were observed but Task did not write them; not overwritten"
                            .to_string(),
                    );
                }
            }
            Some(eco)
                if eco.ControlMask == expected_control && eco.StateMask == expected_state =>
            {
                notes.push(if eco_was_applied {
                    "EcoQoS readback still shows the expected masks despite the write; no EcoQoS restore was needed".to_string()
                } else {
                    "EcoQoS was never written and remains at the expected masks".to_string()
                });
            }
            Some(_) => notes.push(if eco_was_applied {
                "EcoQoS masks are a third value; Task did not overwrite them and cannot verify that leg"
                    .to_string()
            } else {
                "EcoQoS was never written; the observed third-party masks were not overwritten"
                    .to_string()
            }),
            None => notes.push(if eco_was_applied {
                "EcoQoS masks could not be read back; the EcoQoS leg is unverified and may persist"
                    .to_string()
            } else {
                "EcoQoS state is unavailable; no EcoQoS write was attempted".to_string()
            }),
        }
        if priority_was_applied {
            match rollback_priority(handle, creation_ticks, target_priority, expected_priority) {
                Ok(PriorityRestore::Restored) => notes.push(format!(
                    "Priority restore was attempted and readback-verified to {} (best-effort, non-atomic)",
                    task_manager_label(expected_priority)
                )),
                Ok(PriorityRestore::AlreadyPrior) => notes.push(format!(
                    "Priority was already back at the captured prior {}; no write was needed",
                    task_manager_label(expected_priority)
                )),
                Err(reason) => notes.push(format!(
                    "Priority rollback was refused or failed: {reason}"
                )),
            }
        } else {
            notes.push("No priority write was attempted".into());
        }
        // Re-read after all restore attempts so the reported Observed values
        // describe the final state, not the pre-restore target state.
        let final_priority = priority(handle).ok();
        let final_eco = report_eco(handle).ok();
        let observed = format!(
            "priority={}, power controlMask/stateMask={}/{}",
            final_priority
                .map(task_manager_label)
                .unwrap_or("unavailable"),
            final_eco
                .as_ref()
                .map(|eco| eco.ControlMask.to_string())
                .unwrap_or_else(|| "unavailable".into()),
            final_eco
                .as_ref()
                .map(|eco| eco.StateMask.to_string())
                .unwrap_or_else(|| "unavailable".into()),
        );
        format!(
            "Efficiency Mode composite action failed: {detail}. {} Observed {observed}. This is a partial-state outcome; Task does not claim the process was restored and this action is not atomic.",
            notes.join("; ")
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn set(
        pid: u32,
        creation_ticks: &str,
        expected_priority_class: &str,
        expected_control_mask: u32,
        expected_state_mask: u32,
        target_priority_class: &str,
        target_control_mask: u32,
        target_state_mask: u32,
    ) -> Result<EfficiencyModeSnapshot, String> {
        // Serialize Task's own composite mutations. This does not constrain
        // external writers, so the compare-then-set window remains.
        let _serial = mutation_lock();
        // Validate the complete request BEFORE opening any writable HANDLE.
        let (expected_priority, target_priority) = validate_transition(
            expected_priority_class,
            expected_control_mask,
            expected_state_mask,
            target_priority_class,
            target_control_mask,
            target_state_mask,
        )?;

        let handle = open(pid, true)?;
        let ticks = identity(handle.0, creation_ticks)?;
        crate::process_mutation_safety::require_unprotected_process(handle.0)?;

        let observed_eco = state(handle.0)?;
        let observed_priority = priority(handle.0)?;
        if observed_priority != expected_priority {
            return Err(
                "Process priority changed since inspection; refresh and retry.".into(),
            );
        }
        if observed_eco.ControlMask != expected_control_mask
            || observed_eco.StateMask != expected_state_mask
        {
            return Err(
                "Process EcoQoS policy changed since inspection; refresh and retry.".into(),
            );
        }

        let priority_needs_change = observed_priority != target_priority;
        let eco_needs_change = observed_eco.ControlMask != target_control_mask
            || observed_eco.StateMask != target_state_mask;

        let failure = |detail: &str, priority_applied: bool, eco_applied: bool| {
            restore_and_report(
                handle.0,
                creation_ticks,
                expected_priority,
                target_priority,
                expected_control_mask,
                expected_state_mask,
                target_control_mask,
                target_state_mask,
                priority_applied,
                eco_applied,
                detail,
            )
        };

        if priority_needs_change {
            if unsafe { SetPriorityClass(handle.0, target_priority) } == 0 {
                return Err(format!(
                    "Windows denied the process priority change: {}",
                    std::io::Error::last_os_error()
                ));
            }
            #[cfg(test)]
            if matches!(
                test_hooks::mode(),
                test_hooks::FAIL_PRIORITY_READBACK_AFTER_WRITE
                    | test_hooks::FAIL_PRIORITY_READBACK_AND_ECO_REPORT
            ) {
                return Err(failure(
                    "priority readback failed after SetPriorityClass succeeded: injected test failure",
                    true,
                    false,
                ));
            }
            let after = match priority(handle.0) {
                Ok(after) => after,
                Err(error) => {
                    return Err(failure(
                        &format!(
                            "priority readback failed after SetPriorityClass succeeded: {error}"
                        ),
                        true,
                        false,
                    ))
                }
            };
            if after != target_priority {
                return Err(failure(
                    &format!(
                        "priority leg did not retain the requested {} priority (observed {}); no EcoQoS change was attempted",
                        task_manager_label(target_priority),
                        task_manager_label(after)
                    ),
                    true,
                    false,
                ));
            }
            if let Err(error) = identity(handle.0, creation_ticks) {
                return Err(failure(
                    &format!(
                        "process identity could not be re-verified after the priority leg: {error}; no EcoQoS change was attempted"
                    ),
                    true,
                    false,
                ));
            }
        }

        #[cfg(test)]
        if eco_needs_change {
            match test_hooks::mode() {
                test_hooks::FOREIGN_PRIORITY_WRITE_THEN_FAIL => {
                    // Simulate an unrelated writer between the two legs. This
                    // is a test-only mutation of the disposable child.
                    unsafe {
                        SetPriorityClass(
                            handle.0,
                            foreign_priority_class(expected_priority, target_priority),
                        )
                    };
                    return Err(failure(
                        "EcoQoS leg failed: injected foreign priority write before SetProcessInformation",
                        priority_needs_change,
                        false,
                    ));
                }
                test_hooks::FAIL_SECOND_LEG => {
                    return Err(failure(
                        "EcoQoS leg failed: injected test failure before SetProcessInformation",
                        priority_needs_change,
                        false,
                    ));
                }
                _ => {}
            }
        }

        if eco_needs_change {
            if let Err(error) = write_state(handle.0, target_control_mask, target_state_mask) {
                return Err(failure(
                    &format!("EcoQoS leg failed: {error}"),
                    priority_needs_change,
                    false,
                ));
            }
            #[cfg(test)]
            match test_hooks::mode() {
                test_hooks::FAIL_ECO_READBACK_AFTER_WRITE => {
                    return Err(failure(
                        "EcoQoS leg failed: injected post-write readback failure",
                        priority_needs_change,
                        true,
                    ))
                }
                test_hooks::FOREIGN_ECO_WRITE_THEN_FAIL => {
                    // Pick a bit whose value is equal in control and state so
                    // the simulated third-party masks stay internally consistent.
                    let bit = [2u32, 4, 8, 16]
                        .into_iter()
                        .find(|bit| (expected_control_mask ^ expected_state_mask) & bit == 0)
                        .unwrap_or(2);
                    let foreign_control = expected_control_mask ^ bit;
                    let foreign_state = expected_state_mask ^ bit;
                    let _ = write_state(handle.0, foreign_control, foreign_state);
                    return Err(failure(
                        "EcoQoS leg failed: injected third-party EcoQoS write after Task's write",
                        priority_needs_change,
                        true,
                    ));
                }
                _ => {}
            }
            if let Err(error) = identity(handle.0, creation_ticks) {
                return Err(failure(
                    &format!(
                        "process identity could not be re-verified after the EcoQoS leg: {error}"
                    ),
                    priority_needs_change,
                    true,
                ));
            }
            let after = match state(handle.0) {
                Ok(after) => after,
                Err(error) => {
                    return Err(failure(
                        &format!("EcoQoS readback failed after a successful write: {error}"),
                        priority_needs_change,
                        true,
                    ))
                }
            };
            if after.ControlMask != target_control_mask || after.StateMask != target_state_mask {
                return Err(failure(
                    "Windows did not retain the requested EcoQoS masks",
                    priority_needs_change,
                    true,
                ));
            }
        }

        #[cfg(test)]
        match test_hooks::mode() {
            test_hooks::FOREIGN_PRIORITY_WRITE_AFTER_ECO => {
                // Simulate a third-party priority write after both legs were
                // applied, forcing the final-verification partial-state path.
                unsafe {
                    SetPriorityClass(
                        handle.0,
                        foreign_priority_class(expected_priority, target_priority),
                    )
                };
                return Err(failure(
                    "final composite verification failed: injected third-party priority write after both legs",
                    priority_needs_change,
                    eco_needs_change,
                ));
            }
            test_hooks::ALREADY_PRIOR_AFTER_ECO => {
                // Simulate Windows or another writer resetting the priority to
                // the captured prior class after both legs. This must be
                // reported as already-prior, not as a foreign value.
                unsafe { SetPriorityClass(handle.0, expected_priority) };
                return Err(failure(
                    "final composite verification failed: injected already-at-prior priority after both legs",
                    priority_needs_change,
                    eco_needs_change,
                ));
            }
            test_hooks::FAIL_ECO_REPORT_READ => {
                return Err(failure(
                    "post-write EcoQoS reporting read failed: injected test failure",
                    priority_needs_change,
                    eco_needs_change,
                ));
            }
            _ => {}
        }

        if let Err(error) = identity(handle.0, creation_ticks) {
            return Err(failure(
                &format!("final identity re-check failed after the writes: {error}"),
                priority_needs_change,
                eco_needs_change,
            ));
        }
        let final_priority = match priority(handle.0) {
            Ok(priority) => priority,
            Err(error) => {
                return Err(failure(
                    &format!("final priority readback failed after the writes: {error}"),
                    priority_needs_change,
                    eco_needs_change,
                ))
            }
        };
        let final_eco = match state(handle.0) {
            Ok(eco) => eco,
            Err(error) => {
                return Err(failure(
                    &format!("final EcoQoS readback failed after the writes: {error}"),
                    priority_needs_change,
                    eco_needs_change,
                ))
            }
        };
        if final_priority != target_priority
            || final_eco.ControlMask != target_control_mask
            || final_eco.StateMask != target_state_mask
        {
            return Err(failure(
                &format!(
                    "final composite verification found an unexpected state (priority {}, controlMask {}, stateMask {})",
                    task_manager_label(final_priority),
                    final_eco.ControlMask,
                    final_eco.StateMask
                ),
                priority_needs_change,
                eco_needs_change,
            ));
        }
        Ok(output(ticks, final_priority, &final_eco, true, None))
    }

    /// Pick a test-only "foreign" class that is neither the captured prior nor
    /// Task's target, so a third-party simulation cannot be mistaken for
    /// "already at prior". Falls back to HIGH only on an impossible collision.
    #[cfg(test)]
    fn foreign_priority_class(prior: u32, target: u32) -> u32 {
        [BELOW_NORMAL, NORMAL, ABOVE_NORMAL, HIGH]
            .into_iter()
            .find(|class| *class != prior && *class != target)
            .unwrap_or(HIGH)
    }

    /// Test-only failure injection. Production builds contain no switch that
    /// can bypass a Windows error path.
    #[cfg(test)]
    pub mod test_hooks {
        use std::sync::atomic::{AtomicU8, Ordering};
        pub const NONE: u8 = 0;
        pub const FAIL_SECOND_LEG: u8 = 1;
        pub const FOREIGN_PRIORITY_WRITE_THEN_FAIL: u8 = 2;
        pub const FAIL_PRIORITY_READBACK_AFTER_WRITE: u8 = 3;
        pub const FAIL_ECO_READBACK_AFTER_WRITE: u8 = 4;
        pub const FOREIGN_ECO_WRITE_THEN_FAIL: u8 = 5;
        pub const FAIL_ECO_REPORT_READ: u8 = 6;
        pub const FOREIGN_PRIORITY_WRITE_AFTER_ECO: u8 = 7;
        pub const FAIL_PRIORITY_READBACK_AND_ECO_REPORT: u8 = 8;
        pub const ALREADY_PRIOR_AFTER_ECO: u8 = 9;
        static MODE: AtomicU8 = AtomicU8::new(NONE);
        pub fn set(mode: u8) {
            MODE.store(mode, Ordering::SeqCst);
        }
        pub(super) fn mode() -> u8 {
            MODE.load(Ordering::SeqCst)
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use std::sync::Mutex;

        static TEST_LOCK: Mutex<()> = Mutex::new(());

        fn lock() -> std::sync::MutexGuard<'static, ()> {
            TEST_LOCK.lock().unwrap_or_else(|poison| poison.into_inner())
        }

        /// Resets the cfg(test) failure hook even if an assertion panics before
        /// the test can clear it manually.
        struct Hook;
        impl Hook {
            fn set(mode: u8) -> Self {
                test_hooks::set(mode);
                Self
            }
        }
        impl Drop for Hook {
            fn drop(&mut self) {
                test_hooks::set(test_hooks::NONE);
            }
        }

        fn apply_enable(
            pid: u32,
            ticks: &str,
            prior: &EfficiencyModeSnapshot,
        ) -> Result<EfficiencyModeSnapshot, String> {
            set(
                pid,
                ticks,
                &prior.priority_class,
                prior.control_mask,
                prior.eco_state_mask,
                "idle",
                prior.control_mask | EXECUTION_SPEED,
                prior.eco_state_mask | EXECUTION_SPEED,
            )
        }

        fn own_ticks() -> String {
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
            ((u64::from(a.dwHighDateTime) << 32) | u64::from(a.dwLowDateTime)).to_string()
        }

        struct Child(std::process::Child);
        impl Drop for Child {
            fn drop(&mut self) {
                let _ = self.0.kill();
                let _ = self.0.wait();
            }
        }
        fn spawn_child() -> Child {
            Child(
                std::process::Command::new("powershell.exe")
                    .args([
                        "-NoProfile",
                        "-NonInteractive",
                        "-Command",
                        "Start-Sleep -Seconds 30",
                    ])
                    .stdout(std::process::Stdio::null())
                    .stderr(std::process::Stdio::null())
                    .spawn()
                    .expect("spawn disposable child owned by this test"),
            )
        }

        fn child_ticks(pid: u32) -> String {
            let handle = Handle(unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) });
            assert!(!handle.0.is_null(), "query disposable child identity");
            let mut a: FILETIME = unsafe { zeroed() };
            let mut b: FILETIME = unsafe { zeroed() };
            let mut c: FILETIME = unsafe { zeroed() };
            let mut d: FILETIME = unsafe { zeroed() };
            assert_ne!(
                unsafe { GetProcessTimes(handle.0, &mut a, &mut b, &mut c, &mut d) },
                0
            );
            ((u64::from(a.dwHighDateTime) << 32) | u64::from(a.dwLowDateTime)).to_string()
        }

        #[test]
        fn composite_conversion_and_labels_are_explicit_and_fail_closed() {
            assert_eq!(task_manager_label(IDLE), "Low");
            assert_eq!(class_label(IDLE), Some("idle"));
            assert_eq!(efficiency_mode(IDLE, 1, 1), "efficiency");
            assert_eq!(efficiency_mode(NORMAL, 0, 0), "baseline");
            assert_eq!(efficiency_mode(IDLE, 0, 0), "partial");
            assert_eq!(efficiency_mode(NORMAL, 1, 1), "partial");
            assert_eq!(efficiency_mode(0x7fff_ffff, 0, 0), "unknown");
            assert_eq!(eco_policy(0, 0), "automatic");
            assert_eq!(eco_policy(1, 0), "high");
            assert_eq!(eco_policy(1, 1), "eco");
            assert_eq!(eco_policy(5, 5), "eco");
            assert!(validate_transition("normal", 0, 0, "idle", 1, 1).is_ok());
            assert!(validate_transition("normal", 0, 0, "realtime", 1, 1).is_err());
            assert!(validate_transition("realtime", 0, 0, "idle", 1, 1).is_err());
            assert!(validate_transition("normal", 0, 4, "idle", 1, 1).is_err());
            assert!(validate_transition("normal", 0, 0, "idle", 1, 0).is_ok());
            assert!(validate_transition("normal", 0, 0, "idle", 1, 4).is_err());
            assert!(validate_transition("not-a-class", 0, 0, "idle", 1, 1).is_err());
        }

        #[test]
        fn read_self_reports_exact_identity_and_rejects_forged_generation() {
            let ticks = own_ticks();
            let snapshot = read(std::process::id(), &ticks)
                .expect("read Task's own process policy without mutation");
            assert_eq!(snapshot.creation_ticks, ticks);
            assert!(!snapshot.mutable, "Task must not mutate itself");
            assert_eq!(
                snapshot.mutation_block_reason.as_deref(),
                Some("Task cannot change its own process efficiency mode")
            );
            let forged = (ticks.parse::<u64>().unwrap() + 1).to_string();
            assert!(
                read(std::process::id(), &forged)
                    .unwrap_err()
                    .contains("identity changed")
            );
            assert!(
                set(
                    std::process::id(),
                    &ticks,
                    &snapshot.priority_class,
                    snapshot.control_mask,
                    snapshot.eco_state_mask,
                    "idle",
                    snapshot.control_mask | EXECUTION_SPEED,
                    snapshot.eco_state_mask | EXECUTION_SPEED,
                )
                .unwrap_err()
                .contains("Task cannot")
            );
        }

        #[test]
        fn enable_verify_and_restore_only_disposable_child_with_exact_identity() {
            let _serial = lock();
            test_hooks::set(test_hooks::NONE);
            let child = spawn_child();
            let pid = child.0.id();
            let ticks = child_ticks(pid);
            let prior = read(pid, &ticks).expect("read disposable child baseline");
            assert_ne!(
                prior.efficiency_mode, "efficiency",
                "a fresh disposable child must not already be in Efficiency Mode"
            );
            let prior_code = class_code(&prior.priority_class).expect("known child class");
            assert_ne!(prior_code, REALTIME);

            let target_control = prior.control_mask | EXECUTION_SPEED;
            let target_state = prior.eco_state_mask | EXECUTION_SPEED;
            let enabled = set(
                pid,
                &ticks,
                &prior.priority_class,
                prior.control_mask,
                prior.eco_state_mask,
                "idle",
                target_control,
                target_state,
            )
            .expect("apply composite Efficiency Mode to disposable child");
            assert_eq!(enabled.priority_class, "idle");
            assert_eq!(enabled.priority_class_code, IDLE);
            assert_eq!(enabled.task_manager_priority_label, "Low");
            assert_eq!(enabled.eco_mode, "eco");
            assert_eq!(enabled.efficiency_mode, "efficiency");
            assert_eq!(
                enabled.control_mask & !EXECUTION_SPEED,
                prior.control_mask & !EXECUTION_SPEED,
                "unrelated power-policy bits must be preserved by the reviewed target"
            );
            assert_eq!(
                enabled.eco_state_mask & !EXECUTION_SPEED,
                prior.eco_state_mask & !EXECUTION_SPEED
            );

            // Stale priority expectation must refuse before any mutation.
            assert!(
                set(
                    pid,
                    &ticks,
                    "normal",
                    enabled.control_mask,
                    enabled.eco_state_mask,
                    &prior.priority_class,
                    prior.control_mask,
                    prior.eco_state_mask,
                )
                .unwrap_err()
                .contains("priority changed since inspection")
            );
            // Stale EcoQoS expectation must refuse before any mutation.
            assert!(
                set(
                    pid,
                    &ticks,
                    "idle",
                    enabled.control_mask & !EXECUTION_SPEED,
                    enabled.eco_state_mask & !EXECUTION_SPEED,
                    &prior.priority_class,
                    prior.control_mask,
                    prior.eco_state_mask,
                )
                .unwrap_err()
                .contains("EcoQoS policy changed since inspection")
            );
            // Forged generation must never mutate a same-PID replacement.
            let forged = (ticks.parse::<u64>().unwrap() + 1).to_string();
            assert!(
                set(
                    pid,
                    &forged,
                    "idle",
                    enabled.control_mask,
                    enabled.eco_state_mask,
                    &prior.priority_class,
                    prior.control_mask,
                    prior.eco_state_mask,
                )
                .unwrap_err()
                .contains("identity changed")
            );

            let restored = set(
                pid,
                &ticks,
                "idle",
                enabled.control_mask,
                enabled.eco_state_mask,
                &prior.priority_class,
                prior.control_mask,
                prior.eco_state_mask,
            )
            .expect("restore the disposable child's captured prior triple");
            assert_eq!(restored.priority_class, prior.priority_class);
            assert_eq!(restored.control_mask, prior.control_mask);
            assert_eq!(restored.eco_state_mask, prior.eco_state_mask);
            assert_eq!(restored.efficiency_mode, prior.efficiency_mode);

            let latest = read(pid, &ticks).expect("verify restored child state");
            assert_eq!(latest.priority_class, prior.priority_class);
            assert_eq!(latest.control_mask, prior.control_mask);
            assert_eq!(latest.eco_state_mask, prior.eco_state_mask);
        }

        #[test]
        fn forced_second_leg_failure_rolls_back_the_priority_leg() {
            let _serial = lock();
            let child = spawn_child();
            let pid = child.0.id();
            let ticks = child_ticks(pid);
            let prior = read(pid, &ticks).expect("read disposable child baseline");
            assert_ne!(prior.efficiency_mode, "efficiency");
            let _hook = Hook::set(test_hooks::FAIL_SECOND_LEG);
            let error = apply_enable(pid, &ticks, &prior)
                .expect_err("injected second-leg failure must return a partial-state error");
            assert!(error.contains("composite action failed"), "{error}");
            assert!(error.contains("EcoQoS leg failed"), "{error}");
            assert!(error.contains("Priority restore was attempted and readback-verified"), "{error}");
            assert!(error.contains("not atomic"), "{error}");
            let observed = read(pid, &ticks).expect("observe disposable child after rollback");
            assert_eq!(observed.priority_class, prior.priority_class);
            assert_eq!(observed.control_mask, prior.control_mask);
            assert_eq!(observed.eco_state_mask, prior.eco_state_mask);
            assert_eq!(observed.efficiency_mode, "baseline");
        }

        #[test]
        fn forced_second_leg_failure_refuses_rollback_after_foreign_priority_write() {
            let _serial = lock();
            let child = spawn_child();
            let pid = child.0.id();
            let ticks = child_ticks(pid);
            let prior = read(pid, &ticks).expect("read disposable child baseline");
            assert_ne!(prior.efficiency_mode, "efficiency");
            let _hook = Hook::set(test_hooks::FOREIGN_PRIORITY_WRITE_THEN_FAIL);
            let error = apply_enable(pid, &ticks, &prior)
                .expect_err("foreign priority write must make rollback refuse");
            assert!(error.contains("Priority rollback was refused or failed"), "{error}");
            assert!(error.contains("after Task's write"), "{error}");
            assert!(error.contains("refusing to overwrite an unverified value"), "{error}");
            assert!(error.contains("partial-state"), "{error}");
            let observed = read(pid, &ticks).expect("observe disposable child after refusal");
            assert_ne!(
                observed.priority_class, "idle",
                "Task must not overwrite the foreign priority"
            );
            assert_ne!(
                observed.priority_class, prior.priority_class,
                "the simulated foreign class must differ from the captured prior"
            );
            assert_eq!(observed.control_mask, prior.control_mask);
            assert_eq!(observed.eco_state_mask, prior.eco_state_mask);
        }

        #[test]
        fn post_eco_write_readback_failure_restores_both_legs() {
            let _serial = lock();
            let child = spawn_child();
            let pid = child.0.id();
            let ticks = child_ticks(pid);
            let prior = read(pid, &ticks).expect("read disposable child baseline");
            assert_ne!(prior.efficiency_mode, "efficiency");
            let _hook = Hook::set(test_hooks::FAIL_ECO_READBACK_AFTER_WRITE);
            let error = apply_enable(pid, &ticks, &prior)
                .expect_err("injected post-write readback failure must be reported");
            assert!(error.contains("EcoQoS restore was attempted and readback-verified"), "{error}");
            assert!(error.contains("Priority restore was attempted and readback-verified"), "{error}");
            assert!(
                error.contains(&format!(
                    "power controlMask/stateMask={}/{}",
                    prior.control_mask, prior.eco_state_mask
                )),
                "Observed values must be re-read after the restore: {error}"
            );
            assert!(error.contains("partial-state"), "{error}");
            assert!(error.contains("not atomic"), "{error}");
            let observed = read(pid, &ticks).expect("observe child after guarded restore");
            assert_eq!(observed.priority_class, prior.priority_class);
            assert_eq!(observed.control_mask, prior.control_mask);
            assert_eq!(observed.eco_state_mask, prior.eco_state_mask);
            assert_eq!(observed.efficiency_mode, prior.efficiency_mode);
        }

        #[test]
        fn foreign_eco_write_is_not_overwritten_but_the_priority_leg_is_restored() {
            let _serial = lock();
            let child = spawn_child();
            let pid = child.0.id();
            let ticks = child_ticks(pid);
            let prior = read(pid, &ticks).expect("read disposable child baseline");
            assert_ne!(prior.efficiency_mode, "efficiency");
            let _hook = Hook::set(test_hooks::FOREIGN_ECO_WRITE_THEN_FAIL);
            let error = apply_enable(pid, &ticks, &prior)
                .expect_err("foreign EcoQoS write must be reported without overwriting");
            assert!(error.contains("third value"), "{error}");
            assert!(error.contains("did not overwrite"), "{error}");
            assert!(error.contains("Priority restore was attempted and readback-verified"), "{error}");
            assert!(error.contains("partial-state"), "{error}");
            let observed = read(pid, &ticks).expect("observe child after foreign EcoQoS write");
            assert_eq!(observed.priority_class, prior.priority_class);
            assert_ne!(observed.control_mask, prior.control_mask);
            assert_ne!(observed.control_mask, prior.control_mask | EXECUTION_SPEED);
            assert_ne!(observed.eco_state_mask, prior.eco_state_mask);
            assert_ne!(
                observed.eco_state_mask,
                prior.eco_state_mask | EXECUTION_SPEED
            );
        }

        #[test]
        fn post_write_priority_readback_failure_is_reported_and_restored() {
            let _serial = lock();
            let child = spawn_child();
            let pid = child.0.id();
            let ticks = child_ticks(pid);
            let prior = read(pid, &ticks).expect("read disposable child baseline");
            assert_ne!(prior.efficiency_mode, "efficiency");
            let _hook = Hook::set(test_hooks::FAIL_PRIORITY_READBACK_AFTER_WRITE);
            let error = apply_enable(pid, &ticks, &prior)
                .expect_err("injected priority readback failure must be reported");
            assert!(
                error.contains("priority readback failed after SetPriorityClass succeeded"),
                "{error}"
            );
            assert!(error.contains("Priority restore was attempted and readback-verified"), "{error}");
            assert!(error.contains("EcoQoS leg did not persist") || error.contains("EcoQoS was never written"), "{error}");
            assert!(error.contains("partial-state"), "{error}");
            let observed = read(pid, &ticks).expect("observe child after guarded priority restore");
            assert_eq!(observed.priority_class, prior.priority_class);
            assert_eq!(observed.control_mask, prior.control_mask);
            assert_eq!(observed.eco_state_mask, prior.eco_state_mask);
        }

        #[test]
        fn unavailable_eco_reporting_is_explicitly_unverified() {
            let _serial = lock();
            let child = spawn_child();
            let pid = child.0.id();
            let ticks = child_ticks(pid);
            let prior = read(pid, &ticks).expect("read disposable child baseline");
            assert_ne!(prior.efficiency_mode, "efficiency");
            let _hook = Hook::set(test_hooks::FAIL_ECO_REPORT_READ);
            let error = apply_enable(pid, &ticks, &prior)
                .expect_err("injected reporting failure must be reported as unverified");
            assert!(error.contains("could not be read back"), "{error}");
            assert!(error.contains("unverified and may persist"), "{error}");
            assert!(error.contains("Priority restore was attempted and readback-verified"), "{error}");
            assert!(!error.contains("EcoQoS restore was attempted"), "{error}");
            let observed = read(pid, &ticks).expect("observe child after unverified EcoQoS leg");
            assert_eq!(observed.priority_class, prior.priority_class);
            // The helper could not verify the EcoQoS leg, so it must not restore
            // blindly; the target masks may persist on this disposable child.
            assert_eq!(observed.control_mask, prior.control_mask | EXECUTION_SPEED);
            assert_eq!(observed.eco_state_mask, prior.eco_state_mask | EXECUTION_SPEED);
        }

        #[test]
        fn foreign_priority_write_after_both_legs_reports_partial_state() {
            let _serial = lock();
            let child = spawn_child();
            let pid = child.0.id();
            let ticks = child_ticks(pid);
            let prior = read(pid, &ticks).expect("read disposable child baseline");
            assert_ne!(prior.efficiency_mode, "efficiency");
            let _hook = Hook::set(test_hooks::FOREIGN_PRIORITY_WRITE_AFTER_ECO);
            let error = apply_enable(pid, &ticks, &prior)
                .expect_err("foreign priority write after both legs must be partial-state");
            assert!(error.contains("final composite verification failed"), "{error}");
            assert!(error.contains("EcoQoS restore was attempted and readback-verified"), "{error}");
            assert!(error.contains("Priority rollback was refused or failed"), "{error}");
            assert!(error.contains("after Task's write"), "{error}");
            assert!(error.contains("refusing to overwrite an unverified value"), "{error}");
            assert!(
                error.contains(&format!(
                    "power controlMask/stateMask={}/{}",
                    prior.control_mask, prior.eco_state_mask
                )),
                "Observed EcoQoS masks must be the restored prior masks: {error}"
            );
            assert!(error.contains("partial-state"), "{error}");
            let observed = read(pid, &ticks).expect("observe child after foreign priority write");
            assert_ne!(observed.priority_class, "idle");
            assert_ne!(observed.priority_class, prior.priority_class);
            assert_eq!(observed.control_mask, prior.control_mask);
            assert_eq!(observed.eco_state_mask, prior.eco_state_mask);
        }

        #[test]
        fn already_prior_priority_is_reported_as_already_prior_not_foreign() {
            let _serial = lock();
            let child = spawn_child();
            let pid = child.0.id();
            let ticks = child_ticks(pid);
            let prior = read(pid, &ticks).expect("read disposable child baseline");
            assert_ne!(prior.efficiency_mode, "efficiency");
            let _hook = Hook::set(test_hooks::ALREADY_PRIOR_AFTER_ECO);
            let error = apply_enable(pid, &ticks, &prior)
                .expect_err("injected final verification failure must be reported");
            assert!(error.contains("final composite verification failed"), "{error}");
            assert!(error.contains("EcoQoS restore was attempted and readback-verified"), "{error}");
            assert!(error.contains("Priority was already back at the captured prior"), "{error}");
            assert!(!error.contains("Priority rollback was refused or failed"), "{error}");
            assert!(
                error.contains(&format!(
                    "power controlMask/stateMask={}/{}",
                    prior.control_mask, prior.eco_state_mask
                )),
                "Observed EcoQoS masks must be the restored prior masks: {error}"
            );
            let observed = read(pid, &ticks).expect("observe child after already-prior reset");
            assert_eq!(observed.priority_class, prior.priority_class);
            assert_eq!(observed.control_mask, prior.control_mask);
            assert_eq!(observed.eco_state_mask, prior.eco_state_mask);
        }

        #[test]
        fn priority_only_failure_with_unavailable_eco_report_is_not_may_persist() {
            let _serial = lock();
            let child = spawn_child();
            let pid = child.0.id();
            let ticks = child_ticks(pid);
            let prior = read(pid, &ticks).expect("read disposable child baseline");
            assert_ne!(prior.efficiency_mode, "efficiency");
            let _hook = Hook::set(test_hooks::FAIL_PRIORITY_READBACK_AND_ECO_REPORT);
            let error = apply_enable(pid, &ticks, &prior)
                .expect_err("injected priority-only failure must be reported");
            assert!(
                error.contains("priority readback failed after SetPriorityClass succeeded"),
                "{error}"
            );
            assert!(error.contains("EcoQoS state is unavailable"), "{error}");
            assert!(error.contains("no EcoQoS write was attempted"), "{error}");
            assert!(!error.contains("may persist"), "{error}");
            assert!(error.contains("Priority restore was attempted and readback-verified"), "{error}");
            let observed = read(pid, &ticks).expect("observe child after priority-only failure");
            assert_eq!(observed.priority_class, prior.priority_class);
            assert_eq!(observed.control_mask, prior.control_mask);
            assert_eq!(observed.eco_state_mask, prior.eco_state_mask);
        }

        #[test]
        fn system_and_inaccessible_targets_are_refused_before_mutation() {
            let _serial = lock();
            let ticks = own_ticks();
            assert!(
                set(4, &ticks, "normal", 0, 0, "idle", 1, 1)
                    .unwrap_err()
                    .contains("PID 0-4")
            );
            // A PID that no longer exists (or was reused) must fail closed
            // without touching an unrelated process.
            let child = spawn_child();
            let pid = child.0.id();
            let ticks = child_ticks(pid);
            let mut child = child;
            let _ = child.0.kill();
            let _ = child.0.wait();
            let result = read(pid, &ticks).and_then(|snapshot| {
                set(
                    pid,
                    &ticks,
                    &snapshot.priority_class,
                    snapshot.control_mask,
                    snapshot.eco_state_mask,
                    "idle",
                    snapshot.control_mask | EXECUTION_SPEED,
                    snapshot.eco_state_mask | EXECUTION_SPEED,
                )
            });
            assert!(
                result.is_err(),
                "an exited or recycled PID must never be mutated"
            );
        }
    }
}

#[cfg(windows)]
#[allow(unused_imports)]
pub use native::{read, set};

#[cfg(not(windows))]
pub fn read(_pid: u32, _creation_ticks: &str) -> Result<EfficiencyModeSnapshot, String> {
    Err("Process Efficiency Mode requires Windows".into())
}

#[cfg(not(windows))]
#[allow(clippy::too_many_arguments)]
pub fn set(
    _pid: u32,
    _creation_ticks: &str,
    _expected_priority_class: &str,
    _expected_control_mask: u32,
    _expected_state_mask: u32,
    _target_priority_class: &str,
    _target_control_mask: u32,
    _target_state_mask: u32,
) -> Result<EfficiencyModeSnapshot, String> {
    Err("Process Efficiency Mode requires Windows".into())
}

#[cfg(test)]
mod pure_tests {
    #[test]
    fn nonwindows_fallback_never_fabricates_success() {
        #[cfg(not(windows))]
        assert!(super::read(1, "1").is_err());
    }
}
