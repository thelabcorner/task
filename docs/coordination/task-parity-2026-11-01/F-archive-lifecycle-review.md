# F — adversarial review: archive lifecycle (writer stop / drain / serialize)

**Date:** 2026-11-01 · **Lane reviewed:** `task-archive-lifecycle-lane-20261101`, commit `3408a4b`
**Mode:** read-only. F applied nothing; no user state, registry, service, process or install was touched.

## 1. Artifact identity — verified, not assumed

| Claim | Verified result |
|---|---|
| Patch `docs/task-archive-lifecycle-integration.patch.gz` decompresses to SHA-256 `BAC0D49F…58BF516` | **Exact match**; 10,889 uncompressed bytes |
| Commit `3408a4b` | HEAD of the lane repo; touches `flight_archive.rs` + 2 docs, nothing else |
| Patch base blob `57c0186` | equals **staging** `src-tauri/src/flight_archive.rs` (`git hash-object` = 57c018696ba1…) |
| Patch post-image `2940d02` | equals **lane** `flight_archive.rs` (2940d029ad49…) |
| "Only atop unified staging, not current main" | **Confirmed**: current main blob is `320d054…`, so `git apply` refuses it there |

Test claim: the lane says "archive scoped 11 passed, 3 ignored". I ran
`cargo test --manifest-path src-tauri/Cargo.toml --lib flight_archive --quiet` independently:
**13 passed, 0 failed, 3 ignored** (16 archive tests, 262 filtered out, 3.71 s). All green, but the
quoted count is 11 vs the 13 that the current commit actually contains - correct the claim, do not
reuse the stale number.

## 2. Safety and concurrency analysis (source-level)

Sound by construction:

- **No deadlock.** Lock order is always `sender` then `writer`, and both guards are released before
  `join()`. The worker never locks `sender`. `Drop for Inner` uses `get_mut`, so it cannot block, and it
  can only run when the last `Arc<Inner>` is gone.
- **Disable drains accepted frames.** `stop_writer()` drops the `SyncSender` (the worker observes
  `Disconnected` only after the queue empties), the worker flushes the buffer, drops its SQLite
  connection, then the thread is joined. The lane test asserts 8/8 accepted frames survive with no sleep.
- **OFF is inert.** `enqueue` returns before touching the channel; the test proves `dropped` does not move.
- **OFF creates no SQLite file.** `enabled_on_disk`, `status`, `range` and `overview` all guard
  `path.exists()` and `connect()` is the only creator. A fresh recorder disabled twice leaves no file.
- **Persisted intent survives restart** (concurrency test reopens the archive and observes disabled).
- **UI thread not blocked.** `set_archive_enabled` is `async` + `spawn_blocking` (lib.rs:178-190), so the
  join runs off the event loop.
- **No user state.** Only the archive DB under app data; tests use `std::env::temp_dir()`.

## 3. Findings (none safety-critical)

1. **Enable window silently drops un-counted frames.** `set_enabled(true)` calls `start_writer()`, then
   `store_enabled(true)` (SQLite open + WAL + INSERT), and only then `enabled.store(true)`. Frames arriving
   in that window return early from `enqueue` because `enabled` is still false, and `dropped` is **not**
   incremented. The drop counter therefore under-reports. Cheap fix: store `enabled = true` immediately
   after `start_writer()` succeeds and flip it back if `store_enabled` fails, or count those frames as dropped.
2. **Disable persists OFF before draining.** `store_enabled(false)` then `stop_writer()`. If the process dies
   between them, the tail of already-accepted frames is lost while the durable setting already says OFF.
   This is a defensible trade-off (user intent wins over the last ≤2 s of forensic tail) but it is a
   deliberate choice and should be stated in the doc rather than implied by "drain" alone.
3. **Persist can lose to writer contention.** `store_enabled` opens a second connection while the worker may
   be flushing; `busy_timeout` is 1.5 s (flight_archive.rs:237). Under a large pending-journal flush the
   toggle can return SQLITE_BUSY and leave recording enabled. Not corrupting, but the UI toggle can fail.
   A bounded retry (2-3 attempts) or persisting after the join would remove the failure mode.
4. **Claim precision in the concurrency test.** The test spawns 4 threads x 5 toggles, then calls an explicit
   `set_enabled(false)` before asserting "the last explicit disabled setting must persist". It proves
   serialization and no orphaned writer; it does **not** prove that the last racing toggle persists.
5. **Minor double-fault residue.** If `stop_writer()` fails (worker panic), `enabled` is already false and the
   writer handle is consumed; a later `set_enabled(false)` returns `Ok` early on the idempotent path. Harmless
   in practice, worth a comment.

## 4. Interaction with the CPU-Utility merge blocker — still blocking

The lifecycle patch targets the **unified staging** base, and that staging base still contains the
whole-point `continue` in `monitor-graph-hydration.ts:183-188` that discards measured Utility,
reduced-cadence provenance and the monotonic clock on compact replay. Current main has the fix at
`:120-126`. **Therefore the archive lifecycle lane must not be merged via the unified patch unless
`A-graph-merge-enrichment.patch` is applied after it.** The archive change itself is isolated to
`flight_archive.rs` and has no interaction with that file.

## 5. Verdict

- Safety/concurrency: **PASS with conditions** - no deadlock, no orphan thread, no user-state mutation,
  no DB on OFF, drain on normal disable proven.
- Recommended before integration: fix (1) and (3), correct claim (2) and (4).
- Merge gate: **blocked by the CPU-Utility reconciliation**, not by this patch.
- Not reviewed as an installed product: no installer, no WebView2, no Taskmgr GUI parity claim.
