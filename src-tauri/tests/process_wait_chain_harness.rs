//! Lane-D cargo-level harness. This includes the exact production module file
//! so its native WCT tests run inside the Task package without changing shared
//! `lib.rs` (owned by F) before handoff.
//!
//! Run with the campaign's OS-mutex Cargo wrapper only:
//!   powershell.exe -NoProfile -File docs/coordination/task-parity-20261101/task-cargo-exclusive.ps1 \
//!     test --manifest-path src-tauri/Cargo.toml --test process_wait_chain_harness -- --test-threads=1
#[path = "../src/process_wait_chain.rs"]
mod process_wait_chain;
