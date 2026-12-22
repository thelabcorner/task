//! Lane-B integration harness.
//!
//! `src-tauri/src/lib.rs` is exclusively owned by the integration peer (F), so
//! lane B compiles its new module plus the existing identity/protection helpers
//! through `#[path]` here. This proves the exact source bytes compile and its
//! native tests run without editing any shared integration file.
//!
//! After F declares `mod process_cpu_sets;` in lib.rs, `cargo test --lib` runs
//! the same module tests inside the library target as well. This harness stays a
//! lane-owned regression target and does not gate F's wiring.
#![cfg(windows)]

#[path = "../src/process_control.rs"]
mod process_control;

#[path = "../src/process_metadata.rs"]
mod process_metadata;

#[path = "../src/process_mutation_safety.rs"]
mod process_mutation_safety;

#[path = "../src/process_cpu_sets.rs"]
mod process_cpu_sets;

#[test]
fn lane_b_module_compiles_with_shared_identity_and_safety_dependencies() {
    let error = process_cpu_sets::read(std::process::id(), "1")
        .expect_err("a forged creation identity must fail closed");
    assert!(error.contains("identity"), "{error}");
    let self_error = process_cpu_sets::set(std::process::id(), "1", &[], &[])
        .expect_err("Task must refuse its own process even in the harness");
    assert!(self_error.contains("own process"), "{self_error}");
}
