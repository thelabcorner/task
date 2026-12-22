# F — adversarial review v2: archive lifecycle (read-only startup state)

**Date:** 2026-11-01 · **Lane:** `task-archive-lifecycle-lane-20261101`, commit `c58440a` (supersedes `3408a4b`)
**Mode:** read-only. Nothing applied to main; the probe uses synthetic temp files only.

## 1. Identity verified

| Claim | Result |
|---|---|
| `docs/task-archive-lifecycle-integration-v2.patch.gz` -> SHA-256 `DB25091D…0FBDD9` | **Exact match**, 15,035 decompressed bytes |
| Patch base `57c0186` | equals **staging** `flight_archive.rs` |
| Patch post-image `2603bc5` | equals **lane** `flight_archive.rs` (`git hash-object` = 2603bc51b3e2…) |
| "Only atop unified staging, not main" | **Confirmed**: main blob is still `320d054…` |

Independent Rust runs in the lane:

```
cargo test --lib flight_archive --quiet   -> 14 passed, 0 failed, 3 ignored (17 tests)
cargo test --lib --quiet                  -> 245 passed, 0 failed, 34 ignored
```

Both match the lane's claim; the earlier v1 claim of "11 passed" is superseded (v1 was 13).

## 2. What v2 changed

`enabled_on_disk()` now reads the persisted opt-in flag through `connect_reader()`:
`SQLITE_OPEN_READ_ONLY` only (no `CREATE`), 100 ms busy timeout, `PRAGMA cache_size=-256;
PRAGMA mmap_size=0`, and **no** `journal_mode` pragma. The source comment correctly refuses
`immutable=1` because it can ignore an uncheckpointed WAL. Two regression tests were added:

* `existing_disabled_archive_status_read_is_byte_identical_and_schema_nonmutating` - byte-for-byte
  comparison plus explicit absence of `-wal` / `-shm` for a legacy disabled database.
* `read_only_enabled_setting_can_recover_an_uncheckpointed_wal` - writer keeps a live WAL with
  `wal_autocheckpoint=0`; the read-only startup path still sees `enabled=1`.

## 3. The -shm question, answered empirically

Probe: `scripts/task-parity-swarm-20261101-f-sqlite-wal-probe.mjs` (Node built-in SQLite 3.53.4,
synthetic temp directories, never a user profile path). It distinguishes sidecar creation from
database-content change and reports whether the WAL survives.

| Scenario | -shm before | Value read | -shm created by reader | DB bytes changed | WAL kept |
|---|---|---|---|---|---|
| Normal (writer connected) | yes | `1` | **no** | **no** | yes |
| WAL present, -shm missing | no | `1` | **YES** | **no** | yes (3 files remain) |
| No WAL (rollback journal) | no | `0` | **no** | **no** | n/a |

**Answer:** a read-only startup connection *can* create a `-shm` sidecar, but only in the narrow
state where a `-wal` exists and `-shm` does not (crash with a deleted sidecar, or a copied DB). That
matches sqlite.org/wal.html section 5: read-only WAL needs a readable existing `-shm`, or a writable
parent directory so the sidecar can be created, or `immutable`. Task deliberately does not use
`immutable`, so an uncheckpointed `enabled` flag is never missed.

**No corruption:** the main database bytes are unchanged in every scenario, the WAL is not deleted,
and `-shm` is a transient WAL index with no user rows. The cost of the sidecar is a file creation, not
a schema migration. If the profile directory were not writable, the read-only open would fail and
`enabled_on_disk()` would return `false` - fail-closed to "disabled", not corrupt; the user could
re-enable once the directory is writable.

## 4. Five caveats - acknowledged

The reviewer requested explicit acknowledgement; all five were raised against v1 and none is a
safety-critical defect.

1. **Enable window drops frames without counting them.** Acknowledged. Still present in v2:
   `set_enabled(true)` calls `start_writer()` then `store_enabled(true)` then `enabled.store(true)`,
   so frames arriving in that window early-return from `enqueue` and `dropped` does not move.
2. **Disable persists intent before draining.** Acknowledged by the lane: v1/v2 both call
   `store_enabled(false)` before `stop_writer()`. No claim of zero loss if the process crashes between
   intent and flush; the durable setting wins over the last accepted tail. Stated, not hidden.
3. **Persist can lose to writer contention.** Acknowledged. `store_enabled` opens a second connection
   while the worker may flush; `busy_timeout` is 1.5 s. A very large pending-journal flush can still
   make the toggle return SQLITE_BUSY and leave recording enabled (no corruption, just a failed toggle).
4. **Concurrency test forces a final explicit disable.** Acknowledged: it proves serialization and no
   orphaned writer, not that the last racing toggle persists.
5. **Double-fault residue.** Acknowledged: a failed `stop_writer()` join leaves `enabled=false` with the
   handle consumed; a later disable returns `Ok` on the idempotent path. Harmless, undocumented.

Items 1, 3 and 4 are still worth a follow-up; none blocks the lifecycle behaviour itself.

## 5. Merge gate

Unchanged and still blocking: the patch targets the unified staging base, which still contains the
whole-point `continue` at `monitor-graph-hydration.ts:183-188`. Current main has the fix at
`:120-126`. Staging + archive lifecycle must not ship without `A-graph-merge-enrichment.patch` applied
after the staged hunk. The archive change itself remains isolated to `flight_archive.rs`.

**Verdict:** identity, tests, safety and concurrency **PASS with the acknowledged caveats**; the
`-shm` sidecar is real, bounded, content-neutral and cannot miss an uncheckpointed setting. Release
gate stays RED for the CPU-Utility reconciliation and for the usual missing installed/Taskmgr evidence.
