# Bundle acceptance evidence - 2026-11-03

Owner scope: `scripts/ui-bundle-acceptance*.mjs`, `tests/ui-bundle-acceptance.test.mjs`,
this document. No `src/**`, `src-tauri/src/**`, `package.json`, readiness-matrix,
Taskmgr, IFEO, deployment, install, sign, Git cleanup, reset, or commit work was done.

## Result

- Bundle/browser acceptance: **PASS** against the freshly built `dist/`.
- Native release artifact identity: **MISMATCH (release artifact skew)**.
- Harness result: `ARTIFACT_SKEW`, exit code `6`.
- Installed Tauri/WebView2 delivery: **NOT TESTED**.
- Signed native package: **NOT TESTED**.

The static production bundle and its browser behavior are verified. The discovered
native executable is not built from that same frontend asset set, so this evidence
does not certify an installed native package or installed WebView2 parity.

## Why this harness exists

The existing UI suites assume a Vite dev server:

- `scripts/ui-processes.mjs` spawns `vite` (optionally `vite preview` with
  `TASK_TEST_PRODUCTION=1`) and runs against source modules.
- `scripts/ui-performance-cache.mjs` imports `/src/lib/performance-telemetry-store.ts`
  through the dev server.
- `scripts/ui-cpu-utility-toggle.mjs` injects Tauri fixtures, but still imports and
  serves source through Vite dev.

Those tests are meaningful source-level checks. They do not prove that the built
`dist/` artifact is what the browser executes, and they do not compare the built
asset identity with an embedded native executable.

## Commands

```powershell
node scripts/ui-bundle-acceptance.mjs
node scripts/ui-bundle-acceptance.mjs --existing-dist
node scripts/ui-bundle-acceptance.mjs --skip-native-exe
node --test tests/ui-bundle-acceptance.test.mjs
```

Default behavior:

1. Wait for a 4 s quiet window over `src/**` plus build-config inputs.
2. Hash the source set, run `node scripts/build.mjs`, hash again, and retry or fail
   if source changes during the build.
3. Record source, dist, index, entry-script and stylesheet hashes.
4. Serve only `dist/` through a child `vite preview` process on a free local port.
5. Run headless system Chrome with a fresh isolated profile.
6. Stop only its own preview server and browser; no Taskmgr or user process is touched.
7. Inspect discovered native release executables read-only for embedded frontend
   asset strings and compare them with the current dist assets.

`--existing-dist` skips the build and `--allow-stale` permits exit 0 for an older
dist during diagnostics. The default run fails (exit 4) when dist is older than
source. Source changes during the run fail with exit 5.

## Checks performed

- `dist/index.html` references only same-origin hashed assets; every referenced
  script, modulepreload and stylesheet exists and is served with the expected
  content type.
- No `/src/`, `@vite/client` or external URL appears in the built HTML.
- `assert-release-runtime.mjs` confirms 38 release JavaScript chunks contain no
  development React JSX runtime.
- Built JavaScript contains the current `CPU utility (PDH)` implementation marker.
- `?processes=20000` fixture: footer reports `20,000 of 20,000`; rendered virtual
  rows stay bounded at rest (31) and after midpoint scroll (37).
- Key process navigation: Processes -> Performance -> Processes, with the advanced
  column preference retained.
- Preference durability: advanced column set (19 columns) survives reload, then
  resets to the 4 essential columns.
- CPU Utility fixture: 6 frames, 4 measured Utility samples, 2 gaps, 1 reduced
  cadence sample, peak ceiling 143% (not clamped to 100), explicit machine-wide
  label, one overall tile, and accessible measured-sample wording.
- Missing Utility history disables the Utility source and keeps Time selected.
- No page errors, console errors, failed requests, non-local requests or non-favicon
  HTTP errors were observed.

## Provenance from the final default build run

Source (stable for 60 s before the run, unchanged after it):

- Digest: `92e7ab646429729c42b2898f9cceb713ea2da7e8576650d6a04b313d218122a5`
- Files: 214
- Bytes: 1,496,319
- Newest source mtime: `2026-11-03T09:11:32.480Z`

Dist:

- Digest: `bf72d3076f2c3b4c0247d8f9391b83d209e242290f220fef6bf63673c17e49a2`
- Files: 51
- Bytes: 1,456,122
- Index HTML SHA-256: `3f8f0ea6deac2ddf6f2087099fff9644d2bb74267590930c3a6ee9d9eca0ce74`
- Entry script: `/assets/index-BHhXyMoh.js`, 539,074 bytes,
  SHA-256 `b3095bd0141ead5a4f1daccecae76ab1c9412c9563fa616019508d3b414dc0d7`
- Stylesheet: `/assets/index-DiBBHa__.css`, 249,231 bytes,
  SHA-256 `e4212b47824274cee1da8261a432703502d904224cb43a40d1ea6c1127bb7a48`
- Build time: 8,291 ms, attempt 1, source digest unchanged before and after the build.

The earlier audit cited `index-BfvhKnu5.js`; that was the pre-existing stale dist.
Intermediate rebuilds emitted `CuhWF2iF`; the final source snapshot emits
`index-BHhXyMoh.js`. The native executable still embeds `index-m8VPiFWi.js`, so the
skew finding is unchanged.

## Native artifact identity check

Read-only embedded-string scan, no executable launch, no installation:

- Executable: `src-tauri/target/a-isolated-test/release/Task.exe`
  (same file as `task.exe`; case-insensitive duplicate)
- Size: 11,059,712 bytes
- SHA-256: `a610410edaa08b82e310f8226c7e3f7aabecf56be9911a3197a490e3b848d664`
- Matches the audit's `A610...D664` isolated exe.
- Embedded entry script: `/assets/index-m8VPiFWi.js`
- Current entry script: `/assets/index-BHhXyMoh.js`
- Embedded frontend asset ids: 42
- Current js/css asset ids compared: 43
- Current assets absent from the exe: 20
- Embedded assets absent from current dist: 19
- Current entry present in exe: **false**

Build configuration provenance:

- `src-tauri/tauri.conf.json`: `beforeBuildCommand: "pnpm build"`
- `src-tauri/tauri.isolated-test.conf.json`: `beforeBuildCommand: ""`
- `src-tauri/tauri.release.conf.json`: `beforeBuildCommand: null`

The isolated test configuration disables the pre-build frontend rebuild. That is
consistent with the observed stale embedded asset identity: a native build under
that configuration can package whatever `dist/` happened to exist.

This is asset-identity evidence only. It does not prove what an installed WebView2
runtime serves, does not execute the exe, and does not test signing or packaging.

## Artifacts

- Final default build run:
  `artifacts/ui-bundle-acceptance/2026-11-03T09-13-29-127Z/`
  - `summary.json` SHA-256
    `7178b00675b7dd630a924dd106c260fffce446420265deafd538761b9788423c`
  - `build-1.log` SHA-256
    `5e233bc7120cde6c36af6918c701539da07d4a21c5c30a2759168a4d5ebe441e`
  - `vite-preview.log`
- Earlier diagnostic `--existing-dist` runs remain under
  `2026-11-03T09-10-06-336Z/` and `2026-11-03T09-07-57-414Z/`; their provenance
  describes earlier source snapshots, not the final source digest above.
- Earlier failed run before the favicon console-noise filter:
  `artifacts/ui-bundle-acceptance/2026-11-03T09-04-14-052Z/`
  (failure screenshot and HTML snapshot retained; the failure was a generic 404
  resource console message consistent with the automatic `/favicon.ico` request.
  Non-favicon 4xx responses are still tracked and fail the run; only duplicate
  generic console noise is filtered).

## Limits and next gate

- Browser engine was system Chrome headless, not WebView2.
- No install, upgrade, uninstall, signature, UAC or native launch was performed.
- Embedded strings show identity, not runtime serving behavior.
- Auto-discovery only checks known release paths; `--native-exe` can name a
  specific artifact. If none is found, native identity is reported as unavailable,
  not passed.
- To close the native skew finding, the isolated native artifact must be rebuilt
  with the current frontend (or `beforeBuildCommand` enabled) and this harness
  re-run until the embedded entry script matches. That rebuild/deployment is
  outside this task and was not performed.
