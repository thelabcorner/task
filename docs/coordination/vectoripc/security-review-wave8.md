# Wave 8 — residual F1 ACL / F2 ready-file pipe name / F3 recorder temp dir verification

Status: **independent source-backed verification, docs-only fixes
specified for owning lanes. No fixture/harness/production edits by
this lane.** Owner lane: `security-review` (exclusive write
`security-review*` only). Task: `swt_b_523cc0c7621effaa8e93addb8fa925a09a49b908`.
Date basis: 2026-12-13 (Wave 8). No live credentials read; no fixture
process launched by this lane; legacy transport remains default;
**NO RELEASE / NOT CERTIFIED** (B1/B3/B4/B6/B8 unchanged by this doc).

## Current identity (hash-verified this session)

- Fixture: `task/src-tauri/src/bin/task_vectoripc_fixture.rs`
  SHA256 `BBDD72B75B28087402BB6B4773E61A66F69ED070A1E874F33C852BE0640134AC`
  (142 lines) — unchanged since Wave 4 delta. `required-features =
  ["vectoripc"]`, default-OFF (`src-tauri/Cargo.toml:69-100`).
- Harness: `task/scripts/bench-vectoripc-native-parity.ps1`
  SHA256 prefix `5B0E445CEA94…` (1038 lines).
- Contract paths are bare filenames resolved against the contract
  directory `task/docs/coordination/vectoripc/`
  (`performance-fixture-contract.live-smoke.json:17-30`; harness
  `Resolve-ContractPath` + `$contractDir`) — i.e. token/ready/health/
  legacy-pipe files land **inside the repo worktree**, inheriting that
  directory's ACL. No `fixture-*` files currently on disk; no
  `.gitignore` entries for them (verified: no matches).
- POC candidate `0ED3FB02…D49727` unchanged (architecture §12.20);
  pinned Task vendor `D387773A…DEF1EE` unchanged. This doc changes no
  vendor/default/release state.

## F1 — token-file ACL (deletion FIXED; ACL residual OPEN, LOW)

Current facts:
- Fixture writes the raw 64-hex token with `create_new`
  (`task_vectoripc_fixture.rs:62-70`), before the ready file
  (:98-104 before :137) — ordering and stale-reuse fail-closed are
  correct.
- Harness deletes the token file at three points: pre-arm stale delete
  (`ps1:532`), immediately after read-into-memory (`:592`), and in
  `Stop-FixtureServer` (`:624`). **The deletion half of the original
  MEDIUM finding is fixed** (concurred with acceptance's correction).
  Token never printed; passed to client children via env only
  (`:670-676`, restored at `:727`; idle path set/restore `:871-918`).
- Residual after harness Wave-8 update (ps1 SHA `BDE0F3C18969…`,
  1127 lines, verified this re-check): a per-run GUID scratch root
  under `%TEMP%` is now created with an owner-only `icacls`
  restriction attempted (`/inheritance:r`, grant current identity
  `(OI)(CI)F`, :525-555, recorded as `benchScratch.aclRestricted`;
  failure warns and continues on per-user TEMP ACL — fail-visible,
  not fail-closed), guarded recursive cleanup in `finally`
  (leaf-regex + under-TEMP checks, :1010-1016). BUT the restricted
  workdir redirection applies only when the contract dir is under
  `%TEMP%` (:568); the live-smoke contract sits in the repo docs dir,
  so metadata files still land there with repo-dir ACL inheritance
  (meta-dir restriction at :596 also TEMP-only). The fixture itself
  still sets no DACL (doc :18-20 assigns duty to harness; harness doc
  still asserts fixture ownership) — ownership alignment + forcing
  the live contract's metadata into the scratch/restricted dir
  remain owed. Exposure window is brief (fixture write → harness
  ready-poll ≤250 ms → read+delete) and bounded to readers of that
  directory ACL; token now preferably never re-read from disk
  (in-memory `tokenValue`, ps1:736-738; fallback read+delete :674-676).

Exact safe fix (owner: integration/performance; either layer, both
preferred):
1. Harness (primary): before launching a fixture arm, create a
   per-run GUID directory under `%TEMP%` with an owner-only DACL
   (disable inheritance; grant FullControl only to the current user
   SID via `DirectorySecurity`), place token/ready/health/legacy-pipe
   files there, and remove the tree in the harness `finally` (the
   existing finally at ps1:~925 deletes only driver temp files —
   extend it). Resolve contract paths under that dir instead of the
   repo docs dir.
2. Fixture (defense in depth): `write_token_file` sets an explicit
   owner-only protected DACL at creation (current-user SID
   `GENERIC_ALL`, SDDL `D:P(A;;GA;;;{sid})` — the
   `PipeDescriptor::for_current_user` pattern already in
   `agent_bridge.rs`), via `CreateFileW` with `SECURITY_ATTRIBUTES`
   (std `OpenOptions` cannot set a DACL); fail closed if SD creation
   fails. No SYSTEM ACE (that grant belongs to the legacy pipe only).
3. Align the two doc comments on who owns ACLs; add `.gitignore`
   entries for `fixture-*` artifacts as a backstop so a stray token/
   ready file can never be committed from a shared capture.

Validation owed (owning lane): launch one legacy + one vectoripc arm
into the restricted dir; assert `Get-Acl` on the token file shows a
single owner allow ACE during the arm; assert token file absent after
arm + harness exit (including a forced-throw path through the
finally); assert `TASK_MCP_TOKEN` env restored in the harness process
after a throwing workload.

## F2 — token-derived pipe name in ready file (OPEN, LOW)

Current facts:
- Legacy pipe names embed `token[..16]`
  (`agent_bridge.rs` pipe format; fixture ready JSON writes
  `status.pipe_name` verbatim at `task_vectoripc_fixture.rs:130`).
  Persistence FIXED by harness Wave-8 update: ready file is deleted
  immediately after parse (`ps1:658`), legacy-pipe file immediately
  after read (`:648`), both re-cleaned in `Stop-FixtureServer`
  (:689+), values retained in memory only and never written to
  results. Residual (LOW): the prefix still exists transiently on
  disk between fixture write and harness parse+delete under the
  F1-residual directory ACL, and pre-Wave-8 stale ready/legacy
  metadata under `%TEMP%\parity-live` from earlier runs was still
  on disk at last report — fixture-side redaction (below) remains
  the defense-in-depth fix; stale leftovers should be deleted once.
- VectorIPC mode is unaffected (`pipeName` is the constant
  `task.snapshot`, `agent_bridge.rs:453`).
- The separate legacy-pipe file (`--legacy-pipe-file`, fixture :105-110)
  carries the same full pipe name; the harness reads it (:585-587)
  but never deletes it — same persistence window as the ready file
  (token itself is strictly more sensitive and is deleted; the
  prefix alone cannot authenticate, and same-user pipe enumeration
  reveals the name anyway — hence LOW, not MEDIUM).

Exact safe fix (owner: integration):
1. Fixture: redact the ready file — in legacy mode write
   `pipeName` with the token suffix replaced (e.g.
   `\\.\pipe\task-agent-{pid}-<redacted>`), keeping the full name
   only in `--legacy-pipe-file`. Harness already consumes the pipe
   from that separate file, so no contract break.
2. Harness: delete the legacy-pipe file immediately after read
   (mirror the token-file pattern at ps1:592) and delete ready/health
   files in the same finally that removes driver temps; add the
   `.gitignore` backstop from F1.

Validation owed: after a legacy arm, assert the ready file does not
contain `token[..16]` (harness knows the token post-read and can
check substring absence before deleting it), assert legacy-pipe and
ready files are gone after the finally runs.

## F3 — recorder temporary directory (OPEN, LOW)

Current facts:
- Fixture constructs the recorder at the predictable path
  `%TEMP%/task-vectoripc-fixture-recorder-{pid}`
  (`task_vectoripc_fixture.rs:44-49`, fixture hash unchanged) —
  the actual PID makes pre-creation by another same-user process
  practical. The resulting Pcodec store (SQLite + settings) persists
  after the harness kills the fixture PID; the harness still
  contains **zero** recorder references (searched) and the fixture
  accepts no recorder-dir argument, so the Wave-8 scratch-root fix
  covers harness-owned files only, not this directory. **F3 remains
  OPEN.** Impact is evidence integrity
  (a pre-seeded/recycled store could perturb parity workloads) and
  residue (process-history data at rest under `%TEMP%` default ACL),
  not a privilege boundary — same-user processes already own the
  namespace. Hence LOW.

Exact safe fix (owner: integration/performance):
1. Fixture accepts an optional `--recorder-dir <path>` argv (harness-
   supplied, inside the F1 restricted per-run GUID dir); default when
   absent: `temp_dir().join(format!("task-vectoripc-fixture-recorder-{}-{}", pid, <16 CSPRNG bytes hex>))`
   created with `create_dir` (fail-closed if it already exists, same
   primitive as the token file) so pre-creation/symlink squatting
   fails the arm loudly instead of silently reusing a foreign store.
2. Harness deletes the recorder dir in its finally after
   `Stop-FixtureServer` (recursive delete of a harness-owned GUID
   path only — never a glob).

Validation owed: two concurrent/sequential arms use distinct recorder
dirs; pre-created target dir ⇒ fixture exits non-zero before ready
file; post-arm dir absent.

## Gate verdict

- F1 deletion: **FIXED** (verified). F1 ACL: **PARTIALLY MITIGATED
  (LOW residual)** — scratch-root icacls restriction exists but
  TEMP-contracts-only; live repo-dir contract still unrestricted.
  F2 persistence: **FIXED by harness deletion** (transient window +
  fixture-side redaction still LOW residual). F3: **OPEN (LOW)**
  for the fixture recorder dir (harness files fixed). All fixture/
  harness hygiene on the integration/performance lanes; none affects
  shipped Task (fixture is feature-gated, default-OFF, not in the
  installer allowlist — packaging to re-confirm at B3).
- This verification changes no acceptance gate: isolated opt-in only,
  **NO RELEASE / NOT CERTIFIED (B1/B3/B4/B6/B8 open)**. No POC/vendor/
  default change (POC `0ED3FB02…` research-only per architecture
  §12.20; no re-pin performed or authorized here).

## Evidence actually run by this lane

- Hashes: fixture `BBDD72B75B28…0134AC` (142 lines), harness
  `5B0E445CEA94…` (1038 lines); POC/pinned hashes as in header.
- Searches: ACL constructs in fixture+harness (none in code; one doc
  comment), token deletion points (ps1:532/592/624), env set/restore
  points (ps1:670-676/727/871-918), recorder refs in harness (none),
  `.gitignore` fixture entries (none), on-disk `fixture-*` files in
  the contract dir (none currently).
- Full read of `task_vectoripc_fixture.rs`; ranged reads of the
  harness token/start/stop/workload paths.
- NOT RUN by this lane: no fixture launch, no cargo tests, no live
  Task, no browser — validation owed items above belong to the
  owning lanes’ next runs.
