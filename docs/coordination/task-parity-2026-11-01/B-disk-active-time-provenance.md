# B — Physical disk Active time provenance and queue-derived `% Disk Time`

**Owner:** TASK-B-WDDM-IO. **Date:** 2026-11-01 (America/Chicago).
**Checkout:** `C:\Users\slooshied\WebstormProjects\task` — unborn `main`, every source file untracked. No git stage/commit/reset/clean was performed.
**Scope:** exclusive `src-tauri/src/physical_disk.rs` (plus read-only inspection of consumers). No UI, `lib.rs`, `app.tsx`, `monitor.rs`, registry, Taskmgr or process mutation.

## 1. Goal and invariants

- Task Manager's Performance > Disk **Active time** is a 0–100% busy-time measure. It must not be sourced from PDH `% Disk Time`, which Microsoft documents as `Avg. Disk Queue Length × 100` and which can exceed 100% under queueing.
- Missing or invalid counters stay unavailable (`null`). Never fabricate zero, never substitute a different metric, never cap a metric that is legitimately unbounded.
- Reuse the existing single PDH query, single thread and 2 s cadence. No second sampler, no added process/device query in the hot loop.
- Preserve the independently measured queue-derived value under a different, explicit name rather than deleting telemetry.

## 2. Observed baseline (before the change)

- `src-tauri/src/physical_disk.rs` added `\PhysicalDisk(*)\% Disk Time` and `\LogicalDisk(*)\% Disk Time` to one PDH query and assigned `PhysicalDisk::active_percent` / `LogicalVolume::active_percent` directly from `% Disk Time` (pre-change `PdhQuery::read`, loop over `active`). The comment said "Disk time can exceed 100% for parallel requests; don't lie by capping."
- `src/components/performance-workspace.tsx` labels that value **Active time** (~line 344), and `src/components/physical-disk-panel.tsx` labels it **Disk time** (line 58).
- Consequence: the headline Task Manager metric was a different quantity, could exceed 100%, and did not mean "disk busy time".

### Authoritative counter semantics

- Microsoft (Windows Core escalation engineer): `% Disk Time` is nothing more than `Avg. Disk Queue Length × 100`; values above 100% simply mean queue length > 1. `% Idle Time` is a direct timestamped busy/idle measurement ranging from 100 (always idle) to 0 (always busy).
  <https://learn.microsoft.com/en-us/archive/blogs/askcore/windows-performance-monitor-disk-counters-explained>
- Microsoft storage guidance: `% Disk Time` data can span more than one sample and "overstate disk utilization"; it should be compared against `% Idle Time`, and the two do not necessarily sum to 100.
  <https://learn.microsoft.com/en-us/previous-versions/windows/it-pro/windows-2000-server/cc938959(v=technet.10)>
- `% Idle Time` is formally "percentage of elapsed time during the sample interval that the selected disk drive was idle" (`PhysicalDisk` object reference).
  <https://learn.microsoft.com/en-us/previous-versions/windows/it-pro/windows-server-2003/cc776376(v=ws.10)>

### Live read-only differential on this host (Get-Counter, 10 × 1 s, synchronized samples)

| Instance | `% Disk Time` mean | Active mean (100 − `% Idle`) | Max abs difference | `% Disk Time` vs `Queue × 100` max abs difference | Max `% Idle` observed |
| --- | ---: | ---: | ---: | ---: | ---: |
| 0 | 0.57 | 0.56 | 1.04 pp | 0.00 pp | 100.00 |
| 1 C: | 5.91 | 19.33 | **34.26 pp** | 0.00 pp | 91.90 |
| 2 D: | 0.52 | 0.53 | 0.06 pp | 0.00 pp | 100.01 |
| 3 W: | 0.65 | 0.49 | 1.42 pp | 0.00 pp | 100.01 |
| 4 F: | 0.00 | 0.01 | 0.06 pp | 0.00 pp | 100.01 |

The queue-length identity matches to 0.00 pp on every non-`_Total` instance: `% Disk Time` is queue-derived, not busy time. Idle also legitimately overshoots 100% slightly (100.01), which must be tolerated and clamped rather than treated as "fully busy".

## 3. Alternatives and decision

| Candidate | Assessment | Verdict |
| --- | --- | --- |
| Keep `% Disk Time` and only relabel the UI | Leaves a value that can exceed 100% and is not busy time; a label change cannot make it Task Manager Active time. | Reject |
| Replace `activePercent` with idle complement and delete `% Disk Time` | Correct Active time, but loses a real measured queue-derived metric still used by the devices table and useful for latency diagnosis. | Reject |
| **Idle complement for `activePercent`, plus optional `diskTimePercent`** | Correct semantics; preserves all measured data with an explicit, non-equivocal name; additive to the snapshot; same query/thread/cadence. | **Choose** |

## 4. Implementation (B-owned `src-tauri/src/physical_disk.rs`)

- `active_from_idle()` (`:140`) accepts finite idle in `0.0..=100.5` (0.5 pp tolerance for observed provider overshoot), returns `clamp(100 − idle, 0, 100)`. NaN, negative, or materially out-of-range idle returns `None`.
- `assemble_physical()` (`:157`) and `assemble_logical()` (`:247`) are pure decoders over counter arrays, so semantics are unit-testable without Windows. `active_percent` is set only from the idle channel; `disk_time_percent` is set only from `% Disk Time`.
- `PdhQuery` adds `\PhysicalDisk(*)\% Idle Time` (`:507`) and `\LogicalDisk(*)\% Idle Time` (`:523`) to the existing query. Total arrays: 13. `read()` (`:555`) and `logical_values()` (`:567`) now assemble from the same one collection. (Anchors verified after `rustfmt --edition 2024`; formatting-only, no semantic change.)
- IPC (additive, backward-compatible): `PhysicalDisk` and `LogicalVolume` each gain `disk_time_percent: Option<f64>` → camelCase `diskTimePercent: number | null`. `activePercent` keeps name and type; only its measured semantics change (0–100 Active time). No command, argument, sparse-delta, preference, route or column change. `lib.rs`/`app.tsx` needed no edit.

## 5. Verification

### RED (independent peer observation, pre-fix)

C's independently run full suite at 2026-11-01T09:05Z, on the shared worktree while the mapping was still behavior-preserving, reported **209 passed, 4 failed, 32 ignored**, all four in `physical_disk::tests`:

- `active_time_is_idle_complement_not_queue_derived_disk_time` — `Some(200.0)` vs expected `Some(25.0)`
- `missing_idle_never_substitutes_queue_derived_disk_time` — `Some(640.0)` vs expected `None`
- `logical_volume_active_uses_its_own_idle_complement`
- `active_is_bounded_while_legacy_disk_time_is_not_relabelled`

That is the real semantic RED (tests authored before the mapping change), not a test-only expectation update. The production mapping was subsequently changed, not the expectations.

### GREEN (this owner, dedicated claimed build slot)

```
cargo test --manifest-path src-tauri/Cargo.toml --lib physical_disk::tests --quiet
-> running 14 tests; test result: ok. 13 passed; 0 failed; 1 ignored; 0 measured; 238 filtered out; finished in 1.47s

cargo test --manifest-path src-tauri/Cargo.toml --lib --quiet
-> running 252 tests; test result: ok. 220 passed; 0 failed; 32 ignored; 0 measured; 0 filtered out; finished in 4.12s
```

After whitespace-only `rustfmt --edition 2024` and the IPC serialization test, re-run through the cross-swarm OS mutex:

```
powershell -File docs/coordination/task-parity-20261101/task-cargo-exclusive.ps1 test --manifest-path src-tauri/Cargo.toml --lib physical_disk::tests --quiet
-> running 15 tests; test result: ok. 14 passed; 0 failed; 1 ignored; finished in 1.63s; [TaskParity] Cargo exit: 0

powershell -File docs/coordination/task-parity-20261101/task-cargo-exclusive.ps1 test --manifest-path src-tauri/Cargo.toml --lib --quiet
-> running 264 tests; test result: ok. 232 passed; 0 failed; 32 ignored; 0 measured; 0 filtered out; finished in 20.85s; [TaskParity] Cargo exit: 0
```

The full-suite number includes concurrent A–E/F test additions; the focused `physical_disk` result is the authoritative slice proof. Full suite was also green at 220/0/32 earlier when fewer other-lane tests existed.

Build lease `build/cargo-exclusive` was acquired only for active runs and released immediately after each (09:14:32Z, 09:23:21Z, 09:27:18Z, 09:30:30Z). The cross-swarm OS mutex wrapper was used because the Swarm claim alone is not a global Cargo lock.

### Negative and boundary tests

- Idle absent with `% Disk Time` = 640 → `activePercent = None`, `diskTimePercent = 640` (no substitution).
- Idle NaN, `-0.001`, `100.6` → `None`; idle `100.0` / `100.4` → `activePercent = 0`; idle `0` → `100`; idle `37.5` → `62.5`.
- `% Disk Time` = 987.5 → preserved as 987.5 while active is bounded to 0–100.
- Per-volume path uses each LogicalDisk instance's own idle (C: 200 `/` idle 75 → active 25; H: no idle → `None`), never another volume's or the physical disk's value.
- IPC serialization: `activePercent` and `diskTimePercent` are the only emitted keys (no snake_case), missing idle serializes `activePercent: null` while `diskTimePercent` keeps its measured value, and the volume path does the same. This is the exact contract F gates.
- Existing physical→logical mapping test still proves no volume is inferred without verified IOCTL mapping.

### Bounded collector measurement (no FPS claim)

```
cargo test --manifest-path src-tauri/Cargo.toml --lib physical_disk::tests::benchmark_pdh_refresh_overhead -- --ignored --nocapture
-> PDH 64 cycles (collect + thirteen physical/logical counter arrays):
   p50=0.414 ms p95=0.629 ms p99=1.040 ms; 576 total disk/volume readings; 1 passed
```

Debug-profile, single run, includes only `PdhCollectQueryData` + counter decoding; excludes WebView2, IPC and rendering. The prior 11-array published figure (p50 0.307 ms) is not a controlled A/B comparison, so no speed claim is made; the added arrays are two optional reads on the same already-collected query.

### Acceptance classification

| Claim | Classification |
| --- | --- |
| Native counter provenance: activePercent is idle complement, not queue-derived | **PASS** (source + deterministic tests + live differential) |
| Missing/invalid idle stays unavailable; no zero or metric fallback | **PASS** (negative tests) |
| One sampler, same cadence, bounded counter arrays | **PASS** (source; benchmark) |
| Additive `diskTimePercent` IPC field + idle-derived `activePercent` | **ACCEPTED** by independent QA F in `docs/coordination/task-parity-2026-11-01/F-parity-gate.md`: additive optional field accepted; no `% Disk Time` substitution. |
| Direct Task Manager GUI Active-time equality on this OS build | **UNVERIFIED** — Taskmgr.exe was not launched/focused/UIA-enumerated by this lane per F's stability policy. F owns any GUI comparison. |
| Installed beta / release parity | **NOT CLAIMED** |

## 6. Boundaries and handoff

- No `Task.exe` or `Taskmgr.exe` launch, focus, termination or interaction; no registry, service, IFEO, installer, Git write, or process mutation. Only read-only PDH and counter probes.
- F parity gate (2026-11-01) accepted the additive field. Cross-Swarm arbitration made `TASK-F-INTEGRATE` (the other Swarm) sole integrator for `lib.rs`/`app.tsx`/`process-inspector-tabs.tsx`; this slice needed no patch to any of those.
- Cross-boundary UI status, **not edited by B**:
  1. **Closed by UI owner per F:** `src/components/physical-disk-panel.tsx:58` now reads "Active time".
  2. **Fixed by UI owner per F:** `performance-telemetry-keeper.tsx` percent/bytes-s conflation was repaired at 14:41:55 with a new `src/lib/disk-active-history.ts` helper; B has not independently inspected that fix and makes no acceptance claim about it.
  3. **Relinquished by B:** the new frontend module `src/lib/physical-disk-graph-parity.ts` (per-unit series, capture-clock rejection, NaN gaps) is frontend graph/UX code outside B's exclusive native scope; sole-integrator/D may own it. B will not create, edit or claim it.
  4. **Remaining gap from this slice:** `diskTimePercent` has **zero references in `src/**`** at this revision (F adversarial review 2026-11-01b). The Rust field is delivered and accepted, but the TS type layer drops it, so this doc claims native counter provenance only — not a surfaced legacy `% Disk Time` UI.
- The corrected separate `disk:read:`/`disk:write:` series already existed; the defect was the mixed `disk:<instance>` fallback plus `?? 0` zero fabrication, now handled by the frontend owner.
- Still open for B's broader lane (not this slice): VidMm/cross-adapter identity re-audit, WDDM busiest-engine vs vendor GPU native comparison, network interface attribution/link-speed review, Taskmgr GUI acceptance.
- **Non-owner peer review of this slice (C): PASS** on four checks: (1) unavailable idle never becomes 0 or `% Disk Time`; (2) no `Process(*)` counter is read, so physical disk active time cannot be conflated with process I/O; (3) one `PdhQuery` created in `run`, one `collect()` per 2 s interval; (4) `disk_time_percent` and `active_percent` have no cross-fallback. C's honest caveat: with an unborn `main` and every file untracked there is no baseline diff, so "no second sampler/thread" is attested from source, not proved by diff. C is recorded as the non-owner independent leg.
- Independent review leg performed for C: `cargo test ... --lib process_eco_qos --quiet` returned 8 passed / 1 failed (`composite_applies_verifies_and_restores_disposable_child`, 0.01 s). C confirmed this was a **real test regression**, not a build race: C's query-first handle hardening reordered which guard fired first, so the self-refusal assertion saw an exact-identity refusal instead of the self guard. C fixed the test; B re-ran through the cross-swarm mutex and observed `9 passed; 0 failed; 0 ignored`, Cargo exit 0. C cites B's reproducer as the non-owner leg.

## 7. Reproduce

```
cd C:\Users\slooshied\WebstormProjects\task
cargo test --manifest-path src-tauri/Cargo.toml --lib physical_disk::tests --quiet
cargo test --manifest-path src-tauri/Cargo.toml --lib --quiet
cargo test --manifest-path src-tauri/Cargo.toml --lib physical_disk::tests::benchmark_pdh_refresh_overhead -- --ignored --nocapture
```

Read-only live differential (no mutation, no Taskmgr):

```
Get-Counter -Counter '\PhysicalDisk(*)\% Disk Time','\PhysicalDisk(*)\% Idle Time','\PhysicalDisk(*)\Avg. Disk Queue Length' -SampleInterval 1 -MaxSamples 10
```
