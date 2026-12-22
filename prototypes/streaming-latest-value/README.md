# streaming-latest-value prototype

Isolated, transport-agnostic pure-state prototype for demand-driven
bounded latest-value publication in the Task x VectorIPC swarm
(`streaming` lane). **Not production code. Not wired into anything.**
No sampler, poller, collector, thread, endpoint, auth, or transport
exists here; there is no VectorIPC linking and no claim that Task uses
VectorIPC (today it does not — `task-audit.md` SS0).

## Why this shape

Task already publishes state this way; the prototype extracts the
publication discipline without touching production sources:

| Production source | Pattern reused here |
|---|---|
| `src-tauri/src/monitor.rs` | Single sampler thread publishes immutable `Arc<Snapshot>` (`rows: Arc<[ProcessRow]>`); `sequence` is the generation (900 ms visible / 8 s minimized+efficient); `snapshot_since` returns `None` for seq 0 or `<= cursor`; `snapshot_delta` keeps exactly one client baseline and falls back to Full on source transition or idle > 6 s. |
| `src-tauri/src/process_delta.rs` | Delta legal only from the exact prior published generation with the same `cpu_sample_source`; anything else is a full snapshot. Here: `source_tag` change sets `requires_full`. |
| `src-tauri/src/snapshot_ring.rs` | Bounded `VecDeque<Arc<T>>` replay; eviction loses only the oldest. Here the live lane keeps only the latest; exact replay stays with `HistoryRing`/Pcodec and is out of scope. |
| `src-tauri/src/monitor_history.rs` | Monotonic push (reject `seq <= back`), bounded rings (32 full frames / 1200 metric / 360 device), `dropped_for_backpressure` + `overwritten_frames` health counters. Here: explicit `skipped` counts and hub `Stats`. |
| `src-tauri/src/runtime_activity.rs` | Condvar wake on restore, no busy polling, cadence only slows when minimized **and** efficient. Here: `wait_for_update` with a finite `Duration` deadline. |
| `src/lib/shared-snapshot-poller.ts` | One timer/IPC, refcounted owners, zero owners = timer cleared, single-flight, publish only when `sequence` advanced. Here: zero subscribers = zero per-subscriber publish work and zero notifications. |
| `src/lib/{performance,hardware,device}-snapshot-store.ts`, `telemetry-timeline.ts` | Renderless singletons with identity-equality publish guards; independently timestamped sources keep separate sequences; range channels are single-flight, pruned, and never poll while detached. Here: per-stream stamps are carried verbatim; clocks are never aligned across streams. |

## Semantics

- **Coalescible latest only.** One pending `Arc` slot per subscriber.
  A publish replaces an unconsumed slot (counted); deliveries report
  `skipped` generations explicitly. No replay, no interpolation, no
  invented zeros. Exact history is `HistoryRing`/PcodecRecorder's job.
- **Sequence/epoch.** Sequence `0` = not ready (rejected). Duplicate
  or regressing sequences in an epoch are rejected. An epoch change
  (publisher-session generation, cf. recorder epoch) requires an
  explicit `acknowledge_resync`; it is never adopted silently. A
  reconnect cursor ahead of the latest also requires resync.
- **Reconnect.** First poll after subscribing delivers `Initial`
  (the current latest). A cursor subscriber whose cursor predates the
  latest receives the latest as `Update` with the gap in `skipped`.
- **Budgets.** Per-subscriber `max_pending_bytes` checked against the
  publisher-supplied `estimated_bytes` (integer compare only; the hub
  never allocates from it). Oversized generations are skipped for that
  subscriber only, reported once, and counted in later `skipped`.
  Subscriber count is capped (`Config::max_subscribers`).
- **Cancellation / slow consumers.** `unsubscribe` frees the slot and
  is idempotent. The publisher never blocks: worst case per publish is
  one pointer swap per subscriber. `close()` mirrors disable = no
  listener (publish/subscribe fail, pollers observe `Closed`).
- **Freshness.** `Stamp::is_fresh` answers in the publisher's own
  monotonic domain and returns `None` for missing timestamps or
  clock-domain mismatch. Unknown is unknown.
- **Waits.** `wait_for_update(id, Duration)` — finite deadlines only,
  condvar-based, `Duration::ZERO` = immediate poll.

## Architecture review conditions (2026-12-13, NO OBJECTION)

Accepted with conditions, recorded here so the prototype cannot be
misread as a production contract:

- No production subscription op IDs, endpoint tokens, or wire kinds are
  assigned (`0x100`-`0x106` remain the preliminary existing-method map;
  no op beyond them, no NOTIFY/EVENT-kind decision implied).
- `epoch` / `source_tag` / resync values and all caps/defaults are
  illustrative, prototype-local test fixtures — NOT the production
  generation/clock contract (production: `Snapshot.sequence` live,
  recorder `(epoch, sequence)` composite) and NOT production
  live-vs-exact delivery, budget, subscriber-cap, or drop policy.
- Std-only, no wire-codec duplication, no production wiring. Any scope
  widening is announced before writing.

## Deliberately not decided here

Architecture owns these before any production adaptation (preliminary
freeze pending vipc-audit; task-audit SS8.2-8.3, SS10.3, SS11):

- endpoint token and app-operation IDs for subscriptions (the
  preliminary `task.snapshot` / `0x100`-`0x106` map covers existing
  request/response methods only);
- channel kind semantics (REQUEST poll vs NOTIFY/EVENT push);
- production byte budgets, subscriber caps, and drop/error policy;
- SYSTEM-ACE/SQOS/env-mode migration details (`TASK_MCP_TRANSPORT`,
  `TASK_MCP_VIPC_ENDPOINT` decisions belong to architecture/client lanes).

Sequencing gate respected: sys crate ABI tests -> server/client
adapters against frozen ops -> contract fixtures. This prototype
precedes none of them in production.

## Run

From this directory only (standalone package, std-only):

```powershell
cargo test
cargo test --test bench_fixture -- --ignored --nocapture
```

The benchmark test asserts invariants (no-subscriber notifications =
0, slow-consumer coalescing = N-1 for one slot, finite wait deadlines)
and prints hub bookkeeping timings. It measures no wire, no
serialization, and no sampler; do not cite it as transport evidence.

## Reseed verification (2026-12-13)

Re-verified against current source, not stale docs: both production
manifests keep `vectoripc` default-OFF (feature defined, no `default`
entry; `lib.rs` cfg-gates the adapter and env+enable gate the bind).
This prototype remains outside that wiring: zero references from
`src-tauri/src`, no ops allocated, no second sampler/engine.

Strengthened prototype-local evidence (19 tests, `cargo test`):
stop-during-wait wakes (`close` → `Closed`, `unsubscribe` →
`UnknownSubscriber` with cap slot freed), fast-vs-slow backpressure
accounting (fast `skipped=0` every generation, slow coalesced exactly
4 replacements over one slot), and cap churn (bound never exceeded
across 10 fill/release cycles, count returns to 0). Release-profile
ignored bench invariants pass again (no-subscriber notifications=0;
slow consumer coalesced 19,999/20,000). Numbers are single-run debug/
release bookkeeping in `streaming/reseed-evidence-v1` (shared state);
they are not transport evidence and support no speedup claim. The
Windows condvar 1 ms-wait overshoot (~15 ms/wait) remains flagged:
production waits must use short-slice `wait_readable` + remaining-
deadline looping per the rust-sdk contract, remeasured there.

## Wave 2 evidence (2026-12-13)

Added `concurrent_single_publisher_four_subscribers_monotonic_bounded`:
one publisher thread offers 500 immutable values while four subscriber
threads pull concurrently through `wait_for_update` (whose delivery
advances the cursor — the first harness version discarded that return
value and lost the final delivery; fixed and documented in the test).
All four subscribers observe strictly increasing sequences ending at
500; hub stats show exactly 500 publishes with 4 subscribers. The hub
library itself still spawns no thread/sampler/poller.

`cargo test`: 20/20 pass. Release bench ×3 (invariants asserted each
run): no-subscriber notifications always 0 (183–202 ns/publish,
single-run bookkeeping), slow consumer coalesced 19,999/20,000 into
one slot every run, 8-polling-subscriber generations 325–559 ns/gen,
and 20×1 ms waits took 291–297 ms total (~15 ms/wait Windows condvar
overshoot, stable across runs — flagged, not hidden). These numbers
measure hub bookkeeping only; no transport or speedup claim.

Boundary re-verified in current source: both manifests keep
`vectoripc` default-OFF; zero streaming references under
`src-tauri/src`; coordinator-owned `resilience.rs` exists in the
fixture and was only inventoried, never edited; no ops allocated.
Full record: shared `streaming/wave2-evidence-v1`.

## Wave 3 evidence (2026-12-13)

Two tests added (prototype mechanics only; production still has
exactly one sampler and this hub creates none):

- `fairness_eight_subscribers_equal_treatment_under_backpressure`:
  8 subscribers, publish seq 1, all poll Initial, then seq 2..=100
  with no polls. Every subscriber then receives Update seq=100 with
  `skipped=98` identically; hub stats show exactly 8*98 coalesced
  slot replacements. Per-subscriber slots mean no subscriber can
  starve another — delivery work per publish is one pointer swap
  per subscriber regardless of poll rate.
- `competing_publishers_serialized_by_generation_no_duplicate_acceptance`:
  two producer threads race the same 1..=100 range against one hub.
  Acceptance is serialized by the hub lock + monotonic check: total
  accepted+rejected = 200, accepted is a strictly increasing
  subsequence (1..=100) ending at latest=100, duplicates are typed
  `StaleOrDuplicate` rejections counted in stats. This evidences
  generation serialization at the hub boundary only — it does not
  create or sanction a second production collector.

Zero-collector audit of `src/lib.rs`: grep for
`thread::spawn|Sampler|sampler|sysinfo|sleep(|collect(|process::`
matches only doc comments (lines 4, 9, 36, 91); the library spawns
no thread, sleeps never, enumerates no processes, and `publish`
consumes a caller-supplied `Arc` from existing state. Threads exist
only in tests, as consumers/producers of the fixture.

Verification: `cargo test` 22/22 pass (direct binary capture;
cargo's combined output truncated in this harness), each new test
also passes filtered individually; `cargo clippy --all-targets --
-D warnings` clean. Boundary re-verified: both manifests keep
`vectoripc` default-OFF, zero streaming references under
`src-tauri/src`, coordinator `health.rs`/`resilience.rs` inventoried
only and untouched. Full record: shared `streaming/wave3-evidence-v1`.
Admission remained `task=null`; steering is not execution and no
settlement is claimed.

## Wave 4 evidence (2026-12-13)

Added `dropped_samples_conservation_accounting`: for a single
subscriber in one epoch, deliveries account for every generation
exactly once — Initial(1) + Update(seq3, skipped=1) +
Update(seq4, skipped=0) + Update(seq7, skipped=2) accounts for
1..=7 with no invention; summed skipped (3) equals hub
`coalesced_replacements` exactly, `oversized_skips=0`,
`published=7`. Dropped samples are thus explicit, countable loss —
never replayed, interpolated, or silently absorbed.

Zero-collector re-audit (current `src/lib.rs`): grep for
`thread::spawn|Sampler|sampler|sysinfo|sleep(|collect(|process::`
hits only doc comments (lines 4, 9, 36, 91). The library spawns no
thread, enumerates no processes, and contains no sampler; `publish`
consumes a caller-supplied `Arc` from existing state (in production
terms, the single `Monitor` sampler's immutable snapshot, owned by
integration wiring — not this prototype).

Verification: `cargo test` 23/23 pass (direct binary capture);
`cargo clippy --all-targets -- -D warnings` clean; release bench
invariants pass on a fresh single run (no-subscriber
notifications=0 at ~228 ns/publish bookkeeping, slow consumer
coalesced 19,999/20,000 into one slot, 8-polling 319 ns/gen;
20×1 ms waits took 295 ms — the previously flagged Windows
condvar overshoot, unchanged). Coordinator H6 SLA numbers
(262.55 ms / 260.69 ms / 2700.69 ms against 300/600/3500 ms
budgets) are coordinator/acceptance evidence on the real native
fixture with a synthetic dispatcher; this prototype reran none of
that and claims no release. Full record: shared
`streaming/wave4-evidence-v1`. Admission remained `task=null`;
steering is not execution and no settlement is claimed.
