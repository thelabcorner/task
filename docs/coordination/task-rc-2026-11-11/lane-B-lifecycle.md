# Lane B — archive lifecycle + sparse-delta desync

Task: `swt_b_8f851e55...` (b-lifecycle). Author: lane-b-native. Sole writer of `src-tauri/src/**`.
Working tree: zero commits, so every claim below is anchored to explicit code citations at the
revision frozen 2026-11-11T19:0xZ, not to git history.

STATUS: **PART 1A COMPLETE (and it found a real defect). Caveat 2 = quantified. Caveat 4 =
precisely characterized. PARTS 2 and 3 NOT REACHED** — the campaign lead imposed a 12-minute
box on my second write window because the single final native build was blocked on me, and
directed that freezing the tree outranks finishing this task. Exact stopping point is recorded
per part.

---

## PART 1A — Does the flight archive drain pending frames on app shutdown?

**VERDICT: NO. There is no shutdown drain. Pending frames are lost at exit.**

This contradicts the reassuring shape of the code: the archive *does* have a correct
drain-on-drop path, and that path is simply unreachable at process exit.

### The drain path that exists (and works for `set_enabled(false)`)

- `flight_archive.rs:206-220` — `impl Drop for Inner`: `sender.take()` closes the channel, then
  `handle.join()`. The doc comment states the intent explicitly: "Drain channel and finalize WAL
  before releasing the final archive handle".
- `flight_archive.rs:442-446` — the worker's `Err(RecvTimeoutError::Disconnected)` arm calls
  `flush(...)` and then `break`s. So closing the sender really does flush, then exits the thread.
- `flight_archive.rs:469-488` — `stop_writer()` does the same close-and-join explicitly, and is
  called from `set_enabled(false)` at `531-562`. Disable is therefore safe **with respect to the
  drain itself** (see Caveat 2 for the ordering question).

### Why that path never runs at exit

1. `lib.rs:517-526` creates `RecorderArchive`, passes `Some(archive.clone())` into
   `Monitor::start_with_archive(...)` (522) and keeps one in Tauri managed state (526).
2. `monitor.rs:272-312` — `start_with_archive` **moves** the `Option<RecorderArchive>` into the
   `"task-optional-history"` thread closure (292-311). That thread is
   `while let Ok(snapshot) = history_rx.recv()`; it only ever exits when **every** `history_tx`
   sender is dropped.
3. The only `history_tx` lives in the `"task-process-sampler"` thread (`monitor.rs:313-325`),
   which runs `sample_loop(...)` forever.
4. `lib.rs:612` ends with `.run(tauri::generate_context!())`. There is **no** `RunEvent::Exit`,
   no `RunEvent::ExitRequested` handler, and no `Drop`/`Shutdown` call on the archive anywhere in
   `lib.rs` (verified by scanning the whole file for `RunEvent`, `exit(`, `.run(` — the only hit
   is line 612).
5. On a normal window close the event loop returns, `run()` returns, `main.rs` returns, and the
   process exits. Tauri drops managed state on the main thread, which decrements the archive's
   `Arc<Inner>` — **but the history thread still holds a clone**, so the strong count never
   reaches zero and `impl Drop for Inner` never runs.
6. On Windows, process exit terminates non-main threads abruptly; their stack values are not
   dropped either. So neither route closes the sender.

Net: the sender stays open, the worker never sees `Disconnected`, never performs its final
`flush`, and dies with the process. Nobody calls `stop_writer()` on the shutdown path.

### Quantified exposure

The worker is not merely buffering until exit; `flight_archive.rs:448-453` flushes whenever the
buffer reaches 3 frames or 2 s have elapsed since the last flush, and `recv_timeout` is 2 s
(410), so an idle worker also flushes on the 2 s tick. With the sampler cadence this bounds
unflushed work:

- **Worker buffer: ≤ 2-3 frames (~2-3 s of recording)** in the ordinary case.
- **Channel: up to `MAX_ARCHIVE_QUEUE` = 16 frames** (`flight_archive.rs:78`, `392`) if the worker
  is slow (contended disk, SQLite write stall) at the moment of exit. This is the true worst case.
- **Worst case at exit: ≤ 16 frames ≈ 16 s** at a 1 Hz sampler; typical case ≤ 3 frames.

Note the contrast with `set_enabled(false)`, which loses ≤ 16 frames of *unaccepted* tail but then
guarantees a drain — shutdown guarantees nothing.

### Required fix (designed, NOT implemented — report-first per the lead's instruction)

A shutdown hook that runs while the process still owns its threads:

1. Give `RecorderArchive` a `shutdown()` that is `stop_writer()` plus a state flip, i.e. close
   sender → worker flushes → join, exactly the existing disable path.
2. Call it from a `RunEvent::Exit` / `ExitRequested` handler in `lib.rs` (before managed state
   drops), or from an explicit `app.cleanup_before_exit()`.
3. Make it idempotent against `set_enabled(false)` (both take `Inner::lifecycle`), and give the
   sampler/history threads a stop signal so `Inner` can actually reach strong count 0.
4. Liveness caveat: `join()` has no timeout, so a wedged SQLite write would delay exit. Choose
   explicitly between "bounded wait then abandon" and "unbounded wait"; do not silently pick one.

I did not implement this under a 12-minute freeze box: it changes process-exit behaviour in the
shutdown path lane D is measuring, and a wrong durability change is worse than a documented one.

### Residual risk

Recorded tail loss of ≤ 3 frames typical / ≤ 16 frames worst case per application exit. Silent:
`dropped` (`inner.dropped`) is **not** incremented for shutdown loss, so `status()` under-reports
it to the UI. That under-reporting is itself a correctness gap worth a follow-up.

---

## PART 1 — Caveat 2: persist-before-drain exposure window (QUANTIFIED)

**The caveat's premise is slightly wrong, and the ordering is defensible as written.**

From `flight_archive.rs:511-563`:

- `set_enabled(false)` holds `Inner::lifecycle` for the whole transition (531-536).
- It calls `persist_enabled(false)` (560), which posts `ArchiveMessage::PersistEnabled` to the
  worker and **blocks waiting for the reply** (519-527).
- The worker handles that message at `418-440`: **it flushes the buffered batch first**
  (`flush(...)`, 420), then writes the setting (`persist_setting`, 422), then replies (438).
- Only after the reply does `set_enabled` store `STATE_DISABLED` (561) and call `stop_writer()`
  (562), which closes the sender and waits for the final drain.

So the real ordering is **flush → persist → stop accepting → drain**, not "persist, then drain".
Data already inside the worker is durable *before* the opt-out intent is committed.

**Exposure window:** frames still in the 16-slot channel when the persist commits, plus frames
accepted between the persist commit and the `STATE_DISABLED` store (`try_enqueue` re-checks
`enabled()` at `500`, so this gap is one atomic store plus a lock acquisition — microseconds, and
it can only admit frames that were already queued behind the sender mutex). Bound:
**≤ 16 frames during the crash window, plus ≤ 3 frames still in the worker buffer** if the crash
lands between a flush and the next one. Crash-before-drain therefore loses **≤ 16 frames (~16 s
at 1 Hz)** and the recording stays disabled on restart.

**Decision: do NOT reorder to drain-then-persist.** The reason is not convenience, it is that the
reorder inverts the failure mode in the unsafe direction:

- Persist-first (current): a crash loses a bounded tail, and the user's opt-out is durable.
- Drain-first: if the process dies after the drain but before the small setting write commits, the
  database still says `enabled = true` while the user believes recording is off. The next launch
  would **resume recording against an explicit disable** — a privacy regression, silent, and not
  bounded by any frame count.

Bounded tail loss is strictly preferable to resurrecting recording without consent. The current
order is the correct one; the caveat should be closed as *documented and justified*, not fixed.
Only the ≤ 3-frame window (crash between the worker's flush and the persist) has no possible fix —
the two writes are two separate SQLite transactions and cannot be made atomic without merging the
setting row into the same transaction as the last frame batch, which is possible but not worth the
complexity for 3 frames.

Residual risk: bounded ≤ 16-frame tail loss on a crash inside the disable window; no
silent-resume path exists because the setting precedes the drain.

---

## PART 1 — Caveat 4: concurrent `set_enabled` semantics (PRECISELY CHARACTERIZED)

**Guarantee that actually holds: total serialization, not last-writer-wins.**

- Every `set_enabled` call takes `Inner::lifecycle` (`531-536`) and holds it across the entire
  transition, including `stop_writer()`'s join (`562`). Two concurrent toggles therefore execute
  in some order defined by mutex acquisition, and neither observes a half-applied state.
- The persisted value on disk equals the value written by the **last call to complete its
  serialized transition**, which is *not necessarily the call that started last*. With
  `enable` and `disable` racing, the loser is whichever blocks on the mutex, and its write wins
  only if it runs second. There is no timestamp, no generation, and no compare-and-set on the
  setting — so a caller cannot express "set this only if nothing changed since I looked".
- No frames are lost across a concurrent pair: each transition drains via `stop_writer` before
  releasing the mutex, and `try_enqueue` refuses frames while `STATE_DISABLED`
  (`493-502`), counting refusals in `dropped`.
- Consequence worth stating: because the caller-facing contract is "the value I asked for was
  applied at some point", a UI that fires `set_archive_enabled(true)` and `(false)` concurrently
  can end enabled or disabled and both answers are contract-compliant. The UI must serialize its
  own toggles if it wants the visible checkbox to match the final state.

`concurrent_toggles_serialize_and_every_accepted_frame_survives_final_disable`
(`flight_archive.rs:1246`) proves exactly the properties above (serialization + no accepted frame
lost), which is the strongest property the implementation actually offers. It is **not** a
last-writer-wins proof and should not be described as one; strengthening it to assert a
particular winner would assert a guarantee the code does not give.

Residual risk: caller-order ambiguity only. No data loss, no torn state, no orphaned worker.

---

## PART 2 — Sparse process-delta desync: NOT REACHED

Stopping point, with what I established read-only before the box expired:

- Producer: `monitor.rs:337` `snapshot_since(sequence)` captures cursor and latest under one lock
  order, and `snapshot_delta` publishes a `base_sequence` the consumer must match.
  `monitor.rs:1078-1120` is the native test that walks cursor forwards and asserts
  `delta.base_sequence == cursor` and `delta.snapshot.sequence > cursor + 1`.
- Consumer: `src/lib/process-delta.ts` is a strict validator — `ProcessDeltaDesync` is thrown for
  a base-generation mismatch, an out-of-range optional-metric offset, a trailing/overlapping
  update list, a duplicate add/remove/change PID, a row-count mismatch, and `processCount`
  disagreement (`applyProcessEnvelope`, 97-181). `classifyProcessDeltaFailure` (42-56) types the
  failure and `use-monitor.ts` drives the reset/refetch fallback.

The shape strongly suggests the failure is **not** a validator bug but a base-generation
mismatch whose cause has to be proven at the producer: the two candidates to eliminate are (a) a
delta built against a generation the consumer never received because a full snapshot was
superseded, and (b) PID+start-time identity reuse where the row is "unchanged" by sequence but is
a different process. Neither is proven here, and I will not present a hypothesis as a root cause.

Required next step (small, deterministic): a producer-side test that drops one published
generation between two consumer reads and asserts the exact `base_sequence` mismatch, plus a
consumer unit test that feeds a stale-base envelope and asserts `ProcessDeltaDesync` — then check
whether any recovery path can leave `previous` non-null while rows are stale.

## PART 3 — The single `ui-delta-resync` console error: NOT REACHED

Stopping point: the harness collects errors at `scripts/ui-delta-resync.mjs:334-347`
(`page.on("pageerror")` → `pageErrors`, `page.on("console")` where `type() === "error"` →
`consoleErrors`) and asserts `pageErrors` empty at 437 while only *counting* `consoleErrors`
(442-443). So the "one console error" is a browser `console.error` that the harness deliberately
tolerates. I did not run the harness (it drives a browser and the box was for source work), so I
will not name the message; naming it from reading alone would be a guess.

---

## Verification performed

Read-only trace; no code changes were made for this task, so the clippy/test evidence from the
frozen revision still applies unchanged:

- `cargo clippy --all-targets` → exit 0, 0 errors / 0 warnings.
- `cargo test --lib` → exit 0, 311 passed / 0 failed / 35 ignored.

Both were re-verified after `cargo clean -p task` on the same source this document describes.

Note for the footprint lane: a second, unused composite Efficiency-Mode implementation in
`process_eco_qos.rs` is now compiled only for test builds. It has zero production call sites, so
any exe size delta versus older builds is **composition, not behaviour, and not a regression**.
