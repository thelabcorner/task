# Task — process subtree measurement completeness (2026-10-31)

## Independent ownership / non-overlap

This is an isolated correctness hardening of `src/lib/process-subtree-totals.ts` and
`tests/process-subtree-totals.test.mjs`. It does not change any native sampler,
agent MCP API, Windows IFEO/recovery integration, process-control action, GUI
component/CSS, or footprint/GUI acceptance harness. Existing external worktrees
and untracked repository contents were preserved.

## The defect

When a parent process has a descendant with nonfinite, fractional, negative,
missing, or >MAX_SAFE_INTEGER private working-set bytes, the old aggregator
inserted **zero** for that descendant and returned the remaining positive
subtree sum as if it were complete. A user could therefore see a falsely low
private-memory subtotal. Separately, adding individually safe integer byte
counts could cross JavaScript's exact integer range and be mislabeled exact.

## Product behavior after correction

- Native private-memory subtree totals are reported only when **every member**
  has a valid, safely representable integer byte count and the aggregate
  remains an exact safe integer. An incomplete measurement produces `null`
  for that subtree and each of its ancestors. Unaffected siblings and
  unrelated roots retain valid numbers.
- CPU completeness remains independently tracked. A sum of individually
  finite readings that overflows to nonfinite now yields `null`, not Infinity.
  Process counts and unmeasured CPU counts are unchanged.
- The existing iterative, cycle-safe topological rollup is retained: O(n)
  time and space, no recursion, no new collectors, and no updates to the
  sampler or IPC. For 20,000 native rows, the new binary memory-validity
  buffer is 20 KiB. When the source is the non-additive resident-working-set
  fallback (`privateMemory=false`), both memory accumulator buffers are
  **not allocated** and memory remains unavailable.
- `withProcessSubtreeMetrics` continues returning new decorated rows only on
  the existing optional subtree-column/sort path; it never mutates the
  immutable native rows.

## Verification / limits

- The targeted process-subtree suite passes **12/12** cases. New checks cover
  invalid descendants, safe-integer overflow, finite CPU sum overflow,
  corrupt cycles with missing memory, and a deterministic 500-row oracle
  checked across three input permutations.
- The existing 20,000-deep ancestry test passes and remains iterative.
  Observed development-host elapsed time on one run was **17.94 ms**; this
  is not a release-build p95 or evidence of improved latency.
- TypeScript `pnpm exec tsc --noEmit` passes. The frontend Node test runner
  reported **354 passed, zero failed** during the final verification.
- This change deliberately does **not** attempt Windows Task Manager
  application-group equivalence: these metrics still represent exact
  parent-PID ancestry rather than shell/application ownership.

## Follow-on gate

Live Windows/WebView2 acceptance should verify that an unmeasured private
working-set value displays Task's existing unavailable representation
  rather than a misleading `0 B`. This is not yet certified by the pure tests.