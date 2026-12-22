//! Lane E acceptance harness. Keeps the new module out of the shared crate
//! until F integrates the tested handoff. The module under test is compiled
//! through `#[path]`, exactly like the other lane harnesses.
//!
//! Run with the campaign Cargo serializer:
//! powershell.exe -NoProfile -File docs/coordination/task-parity-20261101/task-cargo-exclusive.ps1 `
//!   test --manifest-path src-tauri/Cargo.toml --test process_dump_lane_e -- --nocapture

#[path = "../src/process_dump.rs"]
mod process_dump;

#[path = "../src/process_mutation_safety.rs"]
mod process_mutation_safety;

#[test]
fn lane_e_harness_links_the_dump_policy_constants() {
    assert_eq!(process_dump::DUMP_TYPE_LABEL, "MiniDumpNormal");
    assert_eq!(process_dump::MAX_DUMP_FILE_BYTES, 256 * 1024 * 1024);
    assert_eq!(process_dump::MAX_DUMP_DIR_BYTES, 1024 * 1024 * 1024);
    assert_eq!(process_dump::MIN_FREE_BYTES, 512 * 1024 * 1024);
}
