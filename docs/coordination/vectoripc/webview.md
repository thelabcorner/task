# WebView / Tauri boundary — VectorIPC Phase 2 / Wave 4 evidence

Owner lane: `webview`. Scope: Tauri-only renderer boundary, redacted operator
health UI, hosted B8 CI status. No production/UI edits were made by this lane;
UI sources are integration-owned and were verified read-only. No local browser
was run (Task STYLE_GUIDE.md:63 prohibits local browser tests; hosted GitHub
Actions `ui.yml` is the adjudicator).

Seeds read in full this session: coordinator-wave4-reseed-20261213.md,
coordinator-wave3-reseed-20261213.md, coordinator-swarm-reseed-wave2-20261213.md,
coordinator-swarm-reseed-20261213.md; architecture H5/H6 normative set,
acceptance B1–B8/D18 amendments, security-review verdict, STYLE_GUIDE, and exact
current source. Steering admission is not execution; this doc is based on the
source reads and test runs below. Full production acceptance remains
**NOT CERTIFIED**; VectorIPC remains default-OFF, legacy default.

## 1. Boundary invariant (unchanged by the optional feature)

- The renderer is WebView2/Chromium JS. It reaches native code only through
  Tauri `invoke` / `ipc:` / raw `ipc::Response`. VectorIPC is a native Windows
  named-pipe C ABI (VIPC/1.0) with **no JavaScript binding**; it cannot be
  loaded or spoken by the renderer. Any VectorIPC use therefore lives entirely
  in native Rust beneath the existing Tauri commands / AgentAccess dispatcher.
- CSP (`src-tauri/tauri.conf.json`): `default-src 'self'`; `connect-src ipc:
  http://ipc.localhost` only in production; dev overlay adds only
  `ws://localhost:1420` + one pinned sha256 script. `withGlobalTauri: false`.
- Capabilities (`capabilities/default.json`): `core:default` + a window subset.
  No opener permission; `@tauri-apps/plugin-opener` is a dependency but is not
  imported by the panel (`grep` over `src/` finds no plugin-opener import).
- The panel imports only `{ invoke, isTauri }` from `@tauri-apps/api/core`:
  no Tauri `Channel`, no opener, no endpoint construction (asserted by
  `tests/vectoripc-webview-boundary.test.mjs`).

### Tauri binary Channel/Response vs VectorIPC — recommendation

These are different boundaries, not interchangeable transports:

| Path | Parties | Medium | Already used for |
|---|---|---|---|
| Tauri invoke + `ipc::Response` (TAC1/TAC2) | WebView2 renderer ↔ in-process Rust | in-process IPC, memory buffers | process snapshots (JSON+deltas), packed attribution rows, projected graph ranges |
| VectorIPC VIPC/1.0 | native process ↔ native process | Windows named pipe, 32-byte LE header, ≤16 MiB wire / 12,288 B req / 131,072 B resp product caps | opt-in MCP sidecar ↔ Task native server only |

Keep renderer↔native on Tauri invoke/Response (and Tauri `Channel` where
streaming is ever needed) inside the app process. Routing renderer traffic
through VectorIPC would require a native addon/plugin loaded into WebView2's
host — new attack surface, no measured benefit, and it would put a
cross-process pipe inside a same-process UI path for no reason. VectorIPC
adoption remains gated on the B6 production-equivalent parity fixture
(≥30% p95 at equal correctness); that gate concerns the external
sidecar↔Task pipe only and does not reopen the renderer boundary.

## 2. Agent Access UI truthfulness (configured / listening / progressing / failed)

Source: `src/components/agent-access-panel.tsx` (285 lines at verification),
Rust mapping in `src-tauri/src/agent_bridge.rs` `current()` /
`vectoripc_health_status()` / `accept_progress()` (lines 301–391), commands in
`src-tauri/src/lib.rs` (`get_agent_connection`:97, `set_agent_connection`:188,
`get_agent_activity`:181).

The panel's `Connection` type carries redacted native health only:
`vectoripcActive`, `vectoripcHealth: string | null`,
`vectoripcTerminalReason: string | null`, `vectoripcAcceptSequence: number`.
No endpoint, pipe path for VectorIPC, or credential is part of health state.

| UI state | Rendering | Native truth behind it | Verdict |
|---|---|---|---|
| Reading | `Reading agent access` busy label while `!loaded` | `get_agent_connection` in flight | truthful |
| Enabling / Disabling | busy label from the toggle handler | `set_agent_connection` in flight | truthful |
| VectorIPC starting | health=`listening` ∧ `vectoripcActive=false` (secondary badge) | Listener phase Listening, but accept-loop progress **not yet proven**: `vectoripc_active = listening && progressing`, where progressing requires `accept_sequence` to strictly advance across two samples >250 ms apart in the same generation (`agent_bridge.rs:313-352`). A single Listening snapshot never claims active (Rust test at `agent_bridge.rs:1467` asserts this). Panel polls every 1000 ms while enabled ∧ health≠null (`agent-access-panel.tsx:72-81`), so the flip to active is observed within ~1–2 s. | truthful, no overclaim |
| VectorIPC listening | health=`listening` ∧ active (success badge) | Accept loop demonstrably progressing (two-sample proof). It does **not** claim a client is connected; no "connected" state is rendered anywhere. | truthful |
| Listener failed | destructive `Listener failed` badge + alert banner | Rust phase `failed` with redacted terminal reason (`requested_stop`, `generation_revoked`, `accept_failure`, `worker_spawn_failure`, `worker_panic`, `listener_panic`). Banner states the session stays enabled, retry = disable/re-enable, sampler unaffected — matches `current()` semantics (health is read from the adapter slot; the session guard/enabled flag is independent). | truthful |
| Listening / Disabled | generic badge for legacy mode | Legacy bind state from the same `enabled` flag | truthful |

Known minor nuance (integration-owned UI, not edited here): Rust also emits
health strings `stopping` and `stopped`, which the badge does not branch on;
they fall through to the generic enabled/disabled label. In practice the busy
label covers normal disable-in-flight, so this is a transient-label gap, not a
false "connected" claim. Sharpened by server-adapter spot-check
(`server-adapter/continue-review-v1`, panel :145-166): a stopped-but-
session-enabled listener (e.g. `generation_revoked` terminal with slot still
present) displays generic `Listening` success while `vectoripcActive=false`.
Backend `current()` semantics are correct; this is display derivation only.
Recommendation to integration: add explicit branches before the fallthrough —
`stopping` => secondary `VectorIPC stopping`; `stopped` => secondary (or
destructive when a terminal reason is present) `VectorIPC stopped`; keep the
failed alert as-is; consider gating the copy-config affordance when health is
`stopping`/`stopped`/`failed` so operators do not configure clients against a
dead endpoint.

Second minor nuance: while health=`failed` but the session is enabled with a
token, the copyable VectorIPC configuration is still offered (banner already
warns to disable/re-enable). Copying it is harmless (endpoint is public, token
is per-enable), but the copy block is not useful until re-enable. Noted, not
edited (UI intact per Wave 4 constraints).

Progress semantics are deliberately conservative: `accept_sequence` is
transported but the panel never displays the raw counter and never infers
progress itself; progress is proven Rust-side by the two-sample comparison.
Phase `Listening` alone is never rendered as proven progress.

## 3. Redaction and browser-preview confinement

- Displayed configurations are redacted: both `<pre>` blocks pass the fixed
  placeholder `•••••••••••••••• (copy to include credential)` as the token
  argument (`agent-access-panel.tsx:203,214`, aria-labelled "with redacted
  credential"). The live token is interpolated only into the user-initiated
  clipboard copy text (`copyConfig`, lines 125–134).
- The VectorIPC endpoint literal `task.snapshot` and
  `TASK_MCP_TRANSPORT=vectoripc` appear exactly once in the renderer tree, in
  the output-only builder `vectorIpcClientConfiguration`
  (`src/lib/agent-mcp-config.ts:16-22`). The panel contains no
  `TASK_MCP_VIPC_ENDPOINT` string, no endpoint/mode input, and no setter invoke
  other than the enable toggle — transport selection stays native-owned
  (startup env), never renderer-constructed. (Observed during this session:
  integration replaced an earlier inline env-string in the panel with this
  builder; the boundary got stricter — endpoint literal left the panel.)
- Browser preview (`isTauri() === false`): the panel short-circuits
  (`if (!native) { setLoaded(true); return; }`), never invokes, holds
  `DISABLED` (token null, health null, accept_sequence 0), and the switch is
  disabled. Preview can therefore never see a credential or construct a pipe.
- Synthetic preview remains synthetic and labeled: `samplePreview()` only
  under `!nativeRuntime` (`use-monitor.ts:76-77`), `Preview CPU · simulated
  telemetry` (:47), `Preview data` / `Browser preview · simulated data`
  (`app.tsx:141,1900`), and the Runtime row "simulated samples in browser-only
  preview" (`app.tsx:1815`). Detection is `__TAURI_INTERNALS__ in window`
  (`use-monitor.ts:9`); the panel uses Tauri's `isTauri()` — equivalent today.
  Recommendation carried from Phase 1: unify on one detection source before
  any future transport change touches this code.

## 4. B8 hosted UI — actual status (no local browser, no fabricated screenshots)

- Workflow source: `.github/workflows/ui.yml` — `windows-latest`, triggers
  push / pull_request / workflow_dispatch; steps: `pnpm install
  --frozen-lockfile`, `pnpm test`, `pnpm build`,
  `pnpm test:processes:selection`, `pnpm test:processes:tree`,
  `pnpm test:recorder:ui`, `pnpm test:ui`, `pnpm test:ui:startup`, screenshot
  artifacts `if: always()`.
- This checkout has **no git remote** (`git remote -v` empty), so no hosted
  run could be queried from this session. B8 status is therefore
  **UNVERIFIED** — not passed, not failed. No screenshots were taken or faked.
- Coverage gap found by source inspection: the hosted `test:ui` suite
  (`scripts/ui-smoke.mjs`) does exercise the core port-badge/open path
  (`open_local_port` mock at :750, badge assertions :942-995), but the
  dedicated `scripts/ui-html-port-actions.mjs` (multi-port, keyboard Enter,
  native-error path, stale-PID rejection) is **not a workflow step**. The one
  pre-rule local run of that script failed at its line 47 (badge click had
  already invoked `open_local_port` twice correctly; the Processes-heading
  assertion failed) — single observation, no re-run permitted locally.
  Recommendation to integration/CI owner: add `pnpm test:html-ports` as a
  workflow step (or fold its assertions into `ui-smoke.mjs`) so a hosted run
  actually adjudicates it. Until then B8 cannot certify that script.

## 5. Tests actually run by webview lane (exact commands + exits)

Node source-contract suite (new, this lane; renamed from
`webview-vectoripc-boundary.test.mjs` to match the assigned
`tests/vectoripc-webview*` ownership pattern — content unchanged):

```
node --test tests/vectoripc-webview-boundary.test.mjs
→ 10 pass / 0 fail, EXIT=0   (after retargeting 2 assertions at the
  integration panel change described in §3; first run was 8 pass / 2 fail
  against the pre-change inline env string — the retarget asserts the
  stricter current builder contract, it does not weaken the checks)
```

Reconciliation rerun with the Phase-1 subset:

```
node --test tests/vectoripc-webview-boundary.test.mjs tests/tauri-dev-csp.test.mjs tests/windows-mcp-release.test.mjs
→ 19 pass / 0 fail, EXIT=0 (27.1 s; windows-mcp-release self-tests dominate)
```

The new suite asserts: health fields in the panel `Connection` model;
badge branch separation; failed banner surfaces the redacted reason;
health polling gate (native ∧ enabled ∧ health≠null, 1000 ms); Rust
two-sample progress rule (`seq < sequence`, >250 ms, same generation,
generation-0 ⇒ no health); Rust phase/reason literals match panel branches;
preview non-invocation + synthetic labeling; display redaction vs
copy-only token use; endpoint literal confined to the output builder;
panel imports Tauri invoke only (no Channel/opener/endpoint connect);
hosted workflow exists as B8 adjudicator (source contract only).

Not run by this lane: any browser/WebView2 execution (prohibited locally),
hosted CI (no remote to query), full `pnpm test`, `pnpm build`, Cargo suites.
Coordinator/acceptance-attributed evidence (fixture 70/71 pass, H6
measurements ≤300 ms / ≤600 ms / ≤3500 ms bounds, strict Clippy) is synthetic-
dispatcher native-pipe evidence and is **not** production certification; this
lane neither reran nor relies on it beyond attribution.

## 6. Wave 8 — `test:html-ports` workflow patch proposal (B8)

Proposal artifact (owned lane only; workflow itself not edited by webview):
`docs/coordination/vectoripc/webview-wave8-workflow.patch`
(SHA-256 `67FFB732AA82B1700098FFE8973A13EE3DA95A337B602CCEF67A5F6F7CE075F6`),
against `.github/workflows/ui.yml` SHA-256
`A6B306750D70C80A1C7DDDCADEC43F2CE530FAA122583072079F68101E4B37E2` (52 lines).

The patch inserts exactly two lines after the `pnpm test:ui` step (lines 41–44
context): `HTML port open actions (hosted GitHub runner)` / `pnpm test:html-ports`,
keeping it in the browser-dependent step group and using identical indentation
to neighboring steps. Verified mechanically this session: `git apply --check`
EXIT=0 and `git apply` EXIT=0 against a pristine temporary copy of `ui.yml`
(52 → 54 lines, step present at line 44), and the patched copy parses as YAML
(`yaml.safe_load` OK). Integration/CI owner applies it with
`git apply docs/coordination/vectoripc/webview-wave8-workflow.patch` from the
repo root once B8 publishing (below) is unblocked.

Actual prerequisites of `pnpm test:html-ports`
(`node scripts/ui-html-port-actions.mjs`, package.json:28), all already
satisfied by earlier workflow steps — no new install step is needed:

- `playwright-core` from `pnpm install --frozen-lockfile` (step at ui.yml:29-30).
- A Chrome or Edge binary: script selects `$TASK_BROWSER_PATH`, else
  `C:\Program Files\Google\Chrome\Application\chrome.exe` if present, else the
  x86 Edge path (ui-html-port-actions.mjs:20-23) — the same selection
  `pnpm test:ui` already relies on hosted `windows-latest` runners.
- The script spawns and owns its Vite dev server on `127.0.0.1:1467`
  (`--strictPort`, lines 7-11) and kills it + closes the browser in `finally`;
  do **not** set `TASK_PREVIEW_URL` in the step (that skips the spawn and would
  require an external server). Port 1467 is free on a fresh runner; job
  `timeout-minutes: 15` has ample headroom versus the preceding steps.
- Fixture coupling: the script slices the mock-Tauri fixture out of
  `scripts/ui-smoke.mjs` by string markers and asserts with a clear message if
  they drift (lines 29-33). Maintenance risk is explicit: if `ui-smoke.mjs`
  renames the marker, this step fails loudly rather than silently passing.
- Failure diagnostics: assertion stacks in the job log; the script produces no
  screenshot artifacts, so the existing `if: always()` artifact step gains
  nothing from this step on failure.

Blocker identity (unchanged, re-confirmed this session): `git remote -v` in
this checkout is **empty** — the workflow has never executed for this tree, so
no hosted pass/fail exists to report. Publishing to a remote (push/PR/
workflow_dispatch trigger) plus applying this patch is what first adjudicates
both the workflow and the one unresolved local observation
(`ui-html-port-actions` line 47: badge invocations correct, Processes-heading
assertion failed, single pre-rule run). Either hosted outcome is evidence;
this proposal does not presume a pass. B8 remains UNVERIFIED until that run.

Boundary suite re-verified this session on current source:
`node --test tests/vectoripc-webview-boundary.test.mjs` → 10 pass / 0 fail,
EXIT=0. The suite is picked up by the workflow's existing `pnpm test` step
(`tests/*.test.mjs` glob) once the workflow runs at all.

## 7. Verdict

Renderer boundary is unchanged and truthful: VectorIPC (default-OFF, legacy
default) sits beneath native Rust only; the WebView2 renderer keeps Tauri
invoke/`ipc:`/Response; browser preview stays synthetic, credential-free, and
labeled; Agent Access distinguishes configured/enabled, starting,
progress-proven listening, and failed-with-reason without claiming client
connection or sampler impact. B8 hosted UI remains **UNVERIFIED** from this
session (no remote; dedicated html-ports script not in workflow). No renderer
replacement is proposed: Tauri binary Response/Channel remains correct for
in-process renderer traffic, and any VectorIPC adoption still requires the B6
production-equivalent parity fixture, which does not yet exist.

## 8. Wave 10 addendum — html-ports failure diagnosis, workflow applied, feature-OFF

**Workflow state changed since §6:** `.github/workflows/ui.yml` is now 54 lines
(SHA-256 `E52B3B87BC6E6AA0E49EBADD9D38448A8B57BB26BBAD486A0FAD959D88611544`) and
**contains** the `pnpm test:html-ports` step (lines 43–44) — an applied
equivalent of the Wave 8 proposal (step name wording differs slightly). The
Wave 8 patch file is therefore **superseded**: `git apply --check` against the
current `ui.yml` exits 1 ("patch does not apply" at ui.yml:41), as expected for
an already-applied step. Do not apply it again. `git remote -v` is still empty
in this checkout, so the workflow has still never executed; B8 remains
UNVERIFIED and no hosted pass is claimed.

**Root cause of the known `ui-html-port-actions` failure (line 47), diagnosed
statically — no local browser run:** the badge behavior is correct; the
assertion is stale.

- The script clicks the green HTML badge and the `:5173` port badge; both
  `launched(n)` waits passed in the single observed run, i.e. `open_local_port`
  was invoked with the exact identity twice.
- Badge handler (`process-table.tsx:241-245`, SHA-256
  `851029F61F9498DCC4607792E0B13CC973366E17756C584FB785473D05A15B16`):
  `stopPropagation()` then `onOpenPort` for HTML ports. `openHtmlPort` →
  `openLocalPort` (`app.tsx:843-857`, SHA-256
  `C8AA73DF2E407000BF08C8F00F8C88743E3792A95539F5F965F28F28ECF8F483`) contains
  **no** `navigate(`/`setView(` — the view cannot switch on this path. The
  toolbar title is a plain `<div>`, not a heading (`app.tsx:1423-1425`).
- The only `Processes` heading is `PaneHeader` (`app.tsx:1501`, passing
  `count={rows.length.toLocaleString()}`), and `PaneHeader` renders title and
  count inside ONE `<h2>`: `<span>{title}</span><span class="wb-count">{count}</span>`
  (`src/components/ui/workbench.tsx:23-25`, SHA-256
  `9D2EAE2CA87BE6773F82A198CC91BA8816986CC61507C67000B8FB61E07D452C`). Its
  accessible name is therefore e.g. `Processes 240`, so
  `getByRole("heading", {name:"Processes", exact:true})` matches **0** elements
  — exactly the observed `0 !== 1`. Same stale pattern at
  `ui-html-port-actions.mjs:140` and in `ui-smoke.mjs:63,108,566,957`
  (script SHA-256 `A743AAAE47B6360EF1901A297899AB2B063A50706A17F8994588077F0548DEBE`);
  by the same mechanism those `test:ui` assertions are expected to fail hosted
  until fixed — stated as a source-derived prediction, not a run result.

**Correction proposal (script owner = integration; scripts are outside
webview-owned paths, so this lane does not edit them):** replace the exact-name
heading assertions with a count-tolerant match, e.g.
`getByRole("heading", {name: /^Processes(\s|$)/})`, or scope to
`.wb-pane-title` and assert it contains `Processes`. The behavioral assertions
(badge invokes with exact pid/startedAt/port, no view switch) are already
correct and should be kept verbatim.

**Feature-OFF default re-verified:** neither manifest puts `vectoripc` in
`default` features — `src-tauri/Cargo.toml:76-78,100` (`[features]` has only
`diagnostics`/`vectoripc`; dep `optional = true`) and
`agent-mcp/Cargo.toml:7-11` likewise. Runtime transport selection remains
native-owned with legacy default (unset ⇒ legacy). No default/release change.

**Repro (hosted/future, not run locally):** after `pnpm install
--frozen-lockfile`, `pnpm test:html-ports` on a Windows host with Chrome/Edge
(reaches the line-47 assertion); `pnpm test:ui` for the `ui-smoke` occurrences.
With a remote published, the now-wired workflow step will produce the first
real hosted verdict either way.

**Tests run this session:** `node --test tests/vectoripc-webview-boundary.test.mjs`
→ **12 pass / 0 fail, EXIT=0** (two Wave-10 tests added: PaneHeader/badge
diagnosis invariants; feature-OFF manifest contract; workflow test now also
asserts the wired `test:html-ports` step). No local browser, no hosted claim.

## 9. Wave 12 addendum — hosted UI / installer acceptance evidence status

Scope executed this session: source-backed verification in webview-owned paths
only. No local browser was run (STYLE_GUIDE.md:63 prohibits it; the assignment
cannot override that), no live Task restart, no installer build. Local static
test success below is **not** hosted CI success.

**True in-app E2E vs preview E2E (distinguished):**

- Hosted workflow (`.github/workflows/ui.yml`, SHA-256
  `E52B3B87BC6E6AA0E49EBADD9D38448A8B57BB26BBAD486A0FAD959D88611544`, 54 lines)
  runs on `windows-latest`: frozen install → `pnpm test` → `pnpm build` →
  processes selection/tree → recorder UI → `test:ui` → `test:html-ports` →
  `test:ui:startup` → screenshot artifact upload.
- `test:ui` (`scripts/ui-smoke.mjs`) is **Chrome-headless browser-preview E2E
  with a mock-native Tauri fixture** (`addInitScript` on `nativePage`), not the
  real Task process in WebView2. It proves frontend behavior against the mock,
  including the port-badge/open path (`ui-smoke.mjs:942-995`) — subject to the
  Wave 10 exact-heading defect (§8) in its heading assertions.
- Real native WebView2 evidence exists only via the diagnostics composition
  probe (`scripts/native-composition-probe.mjs`, `pnpm test:composition:native*`),
  which is **not** part of `ui.yml`. Per STYLE_GUIDE.md:59, Chrome smoke does
  not prove native WebView2 responsiveness; neither is claimed here.

**Screenshot correctness:** `ui-smoke.mjs` writes `artifacts/task-*.png`
(e.g. :356, :477-480, :1108-1167). The workflow uploads them with
`if: always()` + `if-no-files-found: ignore` — presence of artifacts after a
real run is supporting evidence; absence never fails the job and proves
nothing. Screenshots are Chrome-headless captures, not WebView2 compositor
evidence (the probe's CDP captures are explicitly non-persisted,
`composition-tooltip-response.mjs:143,202`).

**Feature-OFF default parity:** verified in source and now locked by test —
`src-tauri/Cargo.toml:76-78,100` and `agent-mcp/Cargo.toml:7-11` declare no
default feature containing `vectoripc`; both deps are `optional = true`;
runtime selection defaults to legacy when unset. Dynamic feature-on/off Cargo
checks are acceptance/packaging-lane evidence (attributed, not rerun here).

**Exactly-one native link (feature-on):** static proof this session —
exactly one `links = "vectoripc"` declaration exists across the Task-local
crates (`crates/vectoripc-sys/Cargo.toml:10`); the safe SDK
(`crates/vectoripc/Cargo.toml:23,26`) depends only on `../vectoripc-sys` and
declares no `links`. Both now asserted by
`tests/vectoripc-webview-boundary.test.mjs`. Dynamic `cargo tree` graph proof
remains sys-build-lane evidence (attributed).

**Installer manifest:** `src-tauri/tauri.release.conf.json` parsed in test —
NSIS target only, `externalBin: binaries/task-mcp`, WebView2
`downloadBootstrapper`, `beforeBuildCommand: null` (prebuilt frontend). The
`windows-mcp-release` suite (staged sidecar, PE arch validation, dry-run
planning, installer-certification gate) passes 6/6 this session. An actual
installer build/install run is packaging-lane evidence, not performed here.

**Blockers (exact):** (1) `git remote -v` empty in this checkout — the
workflow has never executed, so no hosted run, artifact, or screenshot exists
to inspect; (2) upstream VectorIPC candidate 0.1.4 is uncommitted POC
(architecture §12.20) — no canonical tag to re-pin, Task vendor pin unchanged;
(3) first hosted run will also surface the Wave 10 heading-assertion defect in
`test:ui`/`test:html-ports` until the script owner applies the count-tolerant
fix. **B8 remains UNVERIFIED; B7 installer/hosted evidence NOT CERTIFIED.**

**Tests run this session:**
`node --test tests/vectoripc-webview-boundary.test.mjs tests/windows-mcp-release.test.mjs`
→ **20 pass / 0 fail, EXIT=0** (boundary suite now 14 tests incl. Wave-12
exactly-one-links and release-manifest contracts).
