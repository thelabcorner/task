//! Lane-A targeted negative coverage for the *existing* composite Efficiency
//! Mode implementation in `src-tauri/src/process_eco_qos.rs`.
//!
//! The existing file is owned by a concurrent external lane, so this harness
//! compiles it read-only through `#[path]` and never edits it. It adds the
//! missing stale-mask-only and inconsistent-policy refusals so the integration
//! owner can compare the two candidate contracts with actual evidence.
#![cfg(windows)]

#[path = "../src/process_control.rs"]
mod process_control;

#[path = "../src/process_metadata.rs"]
mod process_metadata;

#[path = "../src/process_mutation_safety.rs"]
mod process_mutation_safety;

#[path = "../src/process_eco_qos.rs"]
mod process_eco_qos;

use std::process::{Child, Command, Stdio};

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
                "Start-Sleep -Seconds 25",
            ])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("own a disposable PowerShell child"),
    );
    let pid = child.0.id();
    let ticks = process_metadata::observe_creation_ticks(pid)
        .expect("exact disposable child FILETIME")
        .to_string();
    (child, pid, ticks)
}

#[test]
fn existing_api_refuses_stale_masks_with_a_correct_priority_without_mutation() {
    let (_child, pid, ticks) = disposable_child();
    let prior = process_eco_qos::read_efficiency(pid, &ticks).expect("read prior composite");
    assert_ne!(prior.priority_class, 0x100, "Realtime child is not restorable");

    // Change only the *expected* masks while keeping state/control consistent.
    // The priority is still exactly what the API observes, so this isolates the
    // mask half of the compare-and-set.
    let bit = if prior.control_mask & 4 != 0 { 4u32 } else { 2u32 };
    let expected_control = prior.control_mask ^ bit;
    let expected_state = prior.state_mask ^ bit;
    let error = process_eco_qos::apply_efficiency(
        pid,
        &ticks,
        prior.priority_class,
        expected_control,
        expected_state,
    )
    .expect_err("stale expected masks must fail closed");
    assert!(
        error.contains("changed since inspection"),
        "expected a compare-and-set refusal, got: {error}"
    );

    let after = process_eco_qos::read_efficiency(pid, &ticks).expect("read after refusal");
    assert_eq!(
        (
            after.priority_class,
            after.control_mask,
            after.state_mask
        ),
        (prior.priority_class, prior.control_mask, prior.state_mask),
        "a refused stale request must not mutate the disposable child"
    );
}

#[test]
fn existing_api_refuses_stale_priority_with_correct_masks_without_mutation() {
    let (_child, pid, ticks) = disposable_child();
    let prior = process_eco_qos::read_efficiency(pid, &ticks).expect("read prior composite");
    let wrong_priority = if prior.priority_class == 0x40 { 0x20 } else { 0x40 };
    let error = process_eco_qos::apply_efficiency(
        pid,
        &ticks,
        wrong_priority,
        prior.control_mask,
        prior.state_mask,
    )
    .expect_err("stale expected priority must fail closed");
    assert!(
        error.contains("changed since inspection"),
        "expected a compare-and-set refusal, got: {error}"
    );
    let after = process_eco_qos::read_efficiency(pid, &ticks).expect("read after refusal");
    assert_eq!(
        (
            after.priority_class,
            after.control_mask,
            after.state_mask
        ),
        (prior.priority_class, prior.control_mask, prior.state_mask)
    );
}

#[test]
fn existing_api_rejects_inconsistent_policy_before_opening_a_write_handle() {
    let (_child, pid, ticks) = disposable_child();
    let prior = process_eco_qos::read_efficiency(pid, &ticks).expect("read prior composite");
    let error = process_eco_qos::apply_efficiency(
        pid,
        &ticks,
        prior.priority_class,
        0,
        1,
    )
    .expect_err("inconsistent expected policy must be rejected");
    assert!(
        error.contains("inconsistent"),
        "expected an inconsistency refusal, got: {error}"
    );
    let error = process_eco_qos::restore_efficiency(
        pid,
        &ticks,
        prior.priority_class,
        prior.control_mask,
        prior.state_mask,
        0x20,
        0,
        1,
    )
    .expect_err("inconsistent stored restore policy must be rejected");
    assert!(
        error.contains("inconsistent"),
        "expected an inconsistency refusal, got: {error}"
    );
    let after = process_eco_qos::read_efficiency(pid, &ticks).expect("read after refusals");
    assert_eq!(
        (
            after.priority_class,
            after.control_mask,
            after.state_mask
        ),
        (prior.priority_class, prior.control_mask, prior.state_mask)
    );
}
