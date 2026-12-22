//! Lane-A integration harness.
//!
//! `src-tauri/src/lib.rs` is exclusively owned by the integration peer (F), so
//! lane A compiles its new module and the existing protection helper through
//! `#[path]` here. This proves the source compiles and its native tests run
//! without editing any shared integration file.
//!
//! After F declares `mod process_efficiency_mode;` in lib.rs, `cargo test --lib`
//! runs the same module tests inside the library target as well. This harness
//! remains a lane-owned regression target and does not gate F's wiring.
#![cfg(windows)]

#[path = "../src/process_mutation_safety.rs"]
mod process_mutation_safety;

#[path = "../src/process_efficiency_mode.rs"]
mod process_efficiency_mode;

#[test]
fn lane_a_module_compiles_with_shared_safety_dependency() {
    let error = process_efficiency_mode::read(std::process::id(), "1")
        .expect_err("a forged creation identity must fail closed");
    assert!(error.contains("identity"), "{error}");
}
