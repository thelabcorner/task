#!/usr/bin/env node
// Acceptance-owned Wave 12 independent verification + negative tests for
// task/scripts/audit-vectoripc-release-readiness.mjs (coordinator-owned; read-only here).
// Writes only under --work (default: <tmp>/acceptance-wave12-negative).
// Synthetic artifacts created here are TEST FIXTURES ONLY and are never evidence.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync, mkdirSync, copyFileSync } from "node:fs";
import { resolve, join, dirname } from "node:path";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../../..");
const STAGE = "W:\\Dev\\task-vipc-014-WjIWAA";
const HARDENED = "05007d5ba7f4d7bfd5de6baf1a962394e1e6db1057a4ceaa3d5049bfa6889a76";
const SHIPPING = "d387773a6ff510a866d5d4c3c1c768de4e7b19b359c67a8d161664aeb4def1ee";
const SCRIPT = join(ROOT, "scripts", "audit-vectoripc-release-readiness.mjs");
const ORACLE = join(ROOT, "docs", "coordination", "vectoripc", "integration-wave11-frozen-expected.json");
const FROZEN_ART = join(tmpdir(), "task-vipc-w12-hardening-frozen-abba3.json");
const LIVE_ART = join(tmpdir(), "task-vipc-w12-hardening-abba3.json");
const IDLE_ART = join(tmpdir(), "task-vipc-w12-hardening-frozen-idle300.json");
const COORD_PRE_IDLE = join(tmpdir(), "task-vipc-w12-release-ledger-before-idle.json");
const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 && args[i + 1] ? args[i + 1] : d; };
const WORK = resolve(opt("--work", join(tmpdir(), "acceptance-wave12-negative")));
mkdirSync(WORK, { recursive: true });

const sha = b => createHash("sha256").update(b).digest("hex");
const shaFile = p => sha(readFileSync(p));
const readJson = p => JSON.parse(readFileSync(p, "utf8").replace(/^\uFEFF/, ""));
const clone = x => JSON.parse(JSON.stringify(x));
const med = a => { const s = [...a].sort((x, y) => x - y); return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2; };
const pctlLin = (a, p) => { const s = [...a].sort((x, y) => x - y); const i = (s.length - 1) * p; const lo = Math.floor(i), hi = Math.ceil(i); return s[lo] + (s[hi] - s[lo]) * (i - lo); };
const pctlFloor = (a, p) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(p * (s.length - 1))]; };
const close = (a, b) => typeof a === "number" && typeof b === "number" && Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a), Math.abs(b));

const checks = [];
const check = (id, ok, detail) => { checks.push({ id, ok: !!ok, detail }); return !!ok; };

const oracle = readJson(ORACLE);
const expected = oracle.expectedDigestsSha256;
const stageReceipt = readJson(join(STAGE, "candidate-stage.json"));
const frozenArt = readJson(FROZEN_ART);
const liveArt = readJson(LIVE_ART);
const frozenContract = readJson(frozenArt.contract.path);
const liveContract = readJson(liveArt.contract.path);
const fixturePath = join(STAGE, "src-tauri", "target", "debug", "task-vectoripc-fixture.exe");
const clientPath = join(STAGE, "agent-mcp", "target", "debug", "task-mcp.exe");

// ---------- A. Independent hash/identity verification ----------
const hashes = {
  coordinatorScript: shaFile(SCRIPT),
  oracle: shaFile(ORACLE),
  stagedNativeC: shaFile(join(STAGE, "crates/vectoripc-sys/vendor/src/platform/win/vipc_win_pipe.c")),
  shippingNativeC: shaFile(join(ROOT, "crates/vectoripc-sys/vendor/src/platform/win/vipc_win_pipe.c")),
  fixtureExe: shaFile(fixturePath),
  clientExe: shaFile(clientPath),
  frozenArtifact: shaFile(FROZEN_ART),
  liveArtifact: shaFile(LIVE_ART),
  frozenContract: shaFile(frozenArt.contract.path),
  liveContract: shaFile(liveArt.contract.path),
};
check("hash.staged-source", hashes.stagedNativeC === HARDENED && stageReceipt.hardenedNativeSha256 === HARDENED, { stagedNativeC: hashes.stagedNativeC });
check("hash.shipping-unchanged", hashes.shippingNativeC === SHIPPING && stageReceipt.shippingUnchanged === true && stageReceipt.shippingVersion === "0.1.3", { shippingNativeC: hashes.shippingNativeC });
check("hash.frozen-contract-matches-artifact", hashes.frozenContract === frozenArt.contract.sha256, { actual: hashes.frozenContract, claimed: frozenArt.contract.sha256 });
check("hash.live-contract-matches-artifact", hashes.liveContract === liveArt.contract.sha256, { actual: hashes.liveContract, claimed: liveArt.contract.sha256 });
check("hash.provenance-matches-binaries",
  frozenContract.hardeningProvenance?.nativeSha256 === HARDENED &&
  frozenContract.hardeningProvenance?.fixtureExeSha256 === hashes.fixtureExe &&
  frozenContract.hardeningProvenance?.mcpExeSha256 === hashes.clientExe &&
  liveContract.hardeningProvenance?.nativeSha256 === HARDENED &&
  liveContract.hardeningProvenance?.fixtureExeSha256 === hashes.fixtureExe &&
  liveContract.hardeningProvenance?.mcpExeSha256 === hashes.clientExe,
  { fixtureExe: hashes.fixtureExe, clientExe: hashes.clientExe });
check("caption.stage-receipt-status", stageReceipt.schema === "task-vectoripc-isolated-hardening/1" &&
  stageReceipt.status === "EXPERIMENTAL_UNCOMMITTED_NOT_UPSTREAM_RELEASE",
  { status: stageReceipt.status, sourceKind: stageReceipt.sourceKind });
check("scope.stage-is-headless-fixture", existsSync(join(STAGE, "src-tauri", "src", "bin", "task_vectoripc_fixture.rs")) &&
  frozenContract.modes.legacy.server.argv[0] === fixturePath &&
  frozenContract.modes.vectoripc.server.argv[0] === fixturePath &&
  frozenContract.modes.legacy.env.BENCH_MCP_EXE === clientPath &&
  frozenArt.contract.fixtureKind === "headless-process-fixture",
  { fixture: fixturePath, client: clientPath, fixtureKind: frozenArt.contract.fixtureKind });
check("scope.not-production-console",
  !frozenContract.modes.vectoripc.server.argv.includes("tauri") &&
  frozenArt.contract.fixtureKind === "headless-process-fixture",
  { fixtureKind: frozenArt.contract.fixtureKind, fixtureComposition: frozenArt.contract.fixtureComposition });

// ---------- B. Independent per-sample digest verification ----------
const counts = { "status": 30, "findProcesses proc-01": 20, "inspectProcess pid5119": 20, "recentHistory limit1": 20 };
const EXPECTED_BLOCKS = 6; // repetitions 3 x 2 blocks per mode
function verifyFrozenSamples(art) {
  const problems = [];
  let verified = 0, total = 0;
  const byKey = new Map();
  for (const r of art.runs) { const k = `${r.mode}|${r.label}`; if (!byKey.has(k)) byKey.set(k, []); byKey.get(k).push(r); }
  for (const [label, count] of Object.entries(counts)) {
    const digest = expected[label];
    if (!/^[0-9a-f]{64}$/.test(digest ?? "")) problems.push(`oracle missing digest for ${label}`);
    for (const mode of ["legacy", "vectoripc"]) {
      const rows = byKey.get(`${mode}|${label}`) ?? [];
      if (rows.length !== EXPECTED_BLOCKS) problems.push(`rows ${mode}/${label}=${rows.length} expected ${EXPECTED_BLOCKS}`);
      for (const row of rows) {
        if (row.correct !== true) problems.push(`correct!=true ${mode}/${label}`);
        if (row.exitCode !== 0) problems.push(`exitCode!=0 ${mode}/${label}`);
        if (row.timedOut) problems.push(`timedOut ${mode}/${label}`);
        if (row.parityClaim !== "exact-frozen") problems.push(`parityClaim ${mode}/${label}`);
        if (row.driverSuccessCount !== count) problems.push(`driverSuccessCount ${mode}/${label}`);
        if (row.driverTypedErrorCount !== 0) problems.push(`typedError ${mode}/${label}`);
        if (row.driverMalformedCount !== 0) problems.push(`malformed ${mode}/${label}`);
        const inv = row.driverInvariantFailures;
        const invCount = Array.isArray(inv) ? inv.length : inv && typeof inv === "object" ? Object.keys(inv).length : (inv == null ? 0 : 1);
        if (invCount !== 0) problems.push(`invariantFailures ${mode}/${label}`);
        if (row.equalityMode !== "frozen") problems.push(`equalityMode ${mode}/${label}`);
        const ds = row.driverSampleDigests;
        if (!Array.isArray(ds) || ds.length !== count) { problems.push(`sampleDigests len ${mode}/${label}`); continue; }
        for (const d of ds) { total++; if (d === digest) verified++; else problems.push(`digest mismatch ${mode}/${label}`); }
      }
    }
  }
  return { problems, verified, total };
}
const fv = verifyFrozenSamples(frozenArt);
check("frozen.per-sample-digests", fv.problems.length === 0 && fv.verified === 1080 && fv.total === 1080,
  { verified: fv.verified, total: fv.total, expected: 1080, problems: fv.problems.slice(0, 8) });
check("frozen.gate-flags", frozenArt.correctnessGatePass === true && frozenArt.crossTransportResponseEqualityVerified === true &&
  (frozenArt.failures ?? []).length === 0 && frozenArt.contract.repetitions === 3 &&
  frozenArt.contract.datasetEqualityMode === "frozen" && frozenArt.runs.length === 48,
  { runs: frozenArt.runs.length, reps: frozenArt.contract.repetitions, failures: frozenArt.failures?.length });
check("frozen.contract-workloads",
  frozenContract.dataset.equalityMode === "frozen" && frozenContract.dataset.volatileFields.length === 0 &&
  Object.keys(counts).every(label => {
    const counts_ = counts[label];
    const w = frozenContract.workloads.find(x => x.label === label);
    return w && w.count === counts_ && w.params?.benchEquality === "frozen" &&
      w.params?.benchVolatileKeys?.length === 0 && w.params?.benchExpectedDigests?.length === counts_ &&
      w.params.benchExpectedDigests.every(d => d === expected[label]);
  }), { workloads: frozenContract.workloads.map(w => w.label) });

// live samples: 24 runs, 600 successes, normalized parity
function verifyLive(art) {
  const problems = [];
  let successes = 0;
  const labels = [...new Set(art.runs.map(r => r.label))];
  const reps = art.contract.repetitions;
  if (art.runs.length !== reps * 4 * labels.length) problems.push(`runs ${art.runs.length} != ${reps * 4 * labels.length}`);
  for (const r of art.runs) {
    if (!r.correct) problems.push(`correct ${r.mode}/${r.label}`);
    if (r.exitCode !== 0) problems.push(`exitCode ${r.mode}/${r.label}`);
    if (r.timedOut) problems.push(`timedOut ${r.mode}/${r.label}`);
    if (r.driverTypedErrorCount !== 0) problems.push(`typedError ${r.mode}/${r.label}`);
    if (r.driverMalformedCount !== 0) problems.push(`malformed ${r.mode}/${r.label}`);
    if (r.parityClaim === "exact-frozen") problems.push(`unexpected exact-frozen ${r.mode}/${r.label}`);
    successes += Number(r.driverSuccessCount) || 0;
  }
  return { problems, successes, labels, runs: art.runs.length };
}
const lv = verifyLive(liveArt);
check("live.runs-and-samples", lv.problems.length === 0 && lv.successes === 600,
  { runs: lv.runs, samples: lv.successes, expectedSamples: 600, labels: lv.labels, problems: lv.problems.slice(0, 8) });
check("live.declared-normalized-not-exact",
  liveArt.correctnessGatePass === true && liveArt.crossTransportResponseEqualityVerified === false &&
  (liveArt.failures ?? []).length === 0 && liveArt.contract.datasetEqualityMode === "normalized" &&
  liveContract.dataset.equalityMode === "normalized" &&
  liveArt.contract.serverArgv0?.vectoripc === fixturePath,
  { mode: liveArt.contract.datasetEqualityMode, crossEq: liveArt.crossTransportResponseEqualityVerified });

// ---------- C. Independent aggregate recomputation ----------
function recompute(art) {
  const groups = new Map();
  for (const r of art.runs) {
    if (!Array.isArray(r.latenciesUs) || r.latenciesUs.length === 0) return { ok: false, reason: `no latenciesUs for ${r.mode}/${r.label}` };
    const k = `${r.mode}|${r.label}`; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r);
  }
  const rows = [];
  for (const [k, rs] of groups) {
    rows.push({
      key: k, reps: rs.length,
      p50: med(rs.map(r => pctlLin(r.latenciesUs, 0.5))),
      p95: med(rs.map(r => pctlFloor(r.latenciesUs, 0.95))),
      p99: med(rs.map(r => pctlFloor(r.latenciesUs, 0.99))),
      n: rs.reduce((s, r) => s + r.latenciesUs.length, 0),
    });
  }
  const mismatches = [];
  for (const row of rows) {
    const [mode, ...rest] = row.key.split("|"); const label = rest.join("|");
    const a = art.aggregates?.find(x => x.mode === mode && x.label === label);
    if (!a) { mismatches.push(`missing aggregate ${row.key}`); continue; }
    if (a.reps !== row.reps) mismatches.push(`reps ${row.key}`);
    if (!close(a.medianOfRepMediansUs, row.p50)) mismatches.push(`p50 ${row.key} agg=${a.medianOfRepMediansUs} rec=${row.p50}`);
    if (!close(a.medianOfRepP95Us, row.p95)) mismatches.push(`p95 ${row.key} agg=${a.medianOfRepP95Us} rec=${row.p95}`);
    if (!close(a.medianOfRepP99Us, row.p99)) mismatches.push(`p99 ${row.key} agg=${a.medianOfRepP99Us} rec=${row.p99}`);
    if (a.pooled?.n !== row.n) mismatches.push(`pooled.n ${row.key}`);
  }
  if ((art.aggregates?.length ?? 0) !== rows.length) mismatches.push(`aggregate count ${art.aggregates?.length} != ${rows.length}`);
  return { ok: mismatches.length === 0, rows, mismatches };
}
const fr = recompute(frozenArt);
const lr = recompute(liveArt);
check("frozen.aggregates-recompute-from-runs", fr.ok, { mismatches: fr.mismatches, rows: fr.rows.map(r => ({ key: r.key, reps: r.reps, p95: r.p95, n: r.n })) });
check("live.aggregates-recompute-from-runs", lr.ok, { mismatches: lr.mismatches });
// real p95 gate outcome from recomputed rows
const realP95 = ["status", "findProcesses proc-01", "inspectProcess pid5119", "recentHistory limit1"].map(label => {
  const l = fr.rows.find(r => r.key === `legacy|${label}`);
  const v = fr.rows.find(r => r.key === `vectoripc|${label}`);
  const ratio = v.p95 / l.p95;
  return { label, legacyP95Us: +l.p95.toFixed(2), vectoripcP95Us: +v.p95.toFixed(2), ratio: +ratio.toFixed(4), improvementPct: +((1 - ratio) * 100).toFixed(2), meets30Pct: ratio <= 0.70 };
});
check("frozen.real-30pct-gate-not-met", realP95.every((r, i) => {
  const c = frozenArt.comparison?.find(x => x.label === r.label) ?? frozenArt.comparison?.[i];
  return c && r.meets30Pct === (c.gate30Met === true);
}), { realP95 });

// ---------- D. Coordinator script runner + baseline ----------
function runLedger(tag, { stage = STAGE, frozen = FROZEN_ART, live = LIVE_ART, idle = join(WORK, "no-such-idle300.json") } = {}) {
  const out = join(WORK, `ledger-${tag}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}.json`);
  const res = spawnSync(process.execPath, [SCRIPT, "--stage", stage, "--frozen", frozen, "--live", live, "--idle", idle, "--out", out], { encoding: "utf8" });
  let report = null; try { report = readJson(out); } catch { /* no report */ }
  const gates = {}; if (report) for (const g of report.gates) gates[g.id] = g.status;
  return { exit: res.status, report, gates, stderr: (res.stderr ?? "").slice(0, 300), out };
}
function writeArt(tag, obj) { const p = join(WORK, `art-${tag}.json`); writeFileSync(p, JSON.stringify(obj)); return p; }
function withContract(baseArt, work, tag, fn) {
  const c = readJson(baseArt.contract.path); fn(c);
  const cp = join(work, `contract-${tag}.json`); writeFileSync(cp, JSON.stringify(c));
  const art = clone(baseArt); art.contract.path = cp; art.contract.sha256 = shaFile(cp);
  return art;
}

const base = runLedger("baseline");
const expectedBaseline = {
  "B3.isolated-source-and-unchanged-vendor": "PASS", "B3.test-binaries": "PASS",
  "B6.exact-frozen-MCP-response-equality": "PASS", "B6.real-live-workload-conformance": "PASS",
  "B6.p95-at-least-30pct-all-frozen-workloads": "BLOCKED", "B6.application-engaged-300s-both-transports": "BLOCKED",
  "B1.canonical-upstream-tag-ratified": "BLOCKED", "B3.shipping-vendor-release-pin-and-installer": "BLOCKED",
  "B4.production-contention-saturation-and-H5-H6": "BLOCKED", "B6.release-quality-p99-CPU-allocations": "BLOCKED",
  "B7.in-app-E2E": "BLOCKED", "B8.hosted-CI-green": "BLOCKED",
};
check("baseline.verdict-not-release-certified", base.exit === 0 && base.report?.verdict === "NOT_RELEASE_CERTIFIED" &&
  base.report?.readyForShipping === false && Object.entries(expectedBaseline).every(([k, v]) => base.gates[k] === v),
  { exit: base.exit, verdict: base.report?.verdict, gates: base.gates });
check("baseline.provenance-input-hashes", base.report?.provenance?.frozenInputSha256 === hashes.frozenArtifact &&
  base.report?.provenance?.liveInputSha256 === hashes.liveArtifact &&
  base.report?.provenance?.idleInputSha256 === null &&
  base.report?.provenance?.shippingVendorModified === false &&
  base.report?.provenance?.officialUpstreamTagVerified === false,
  base.report?.provenance);
let preIdleParity = { present: false };
if (existsSync(COORD_PRE_IDLE)) {
  const c = readJson(COORD_PRE_IDLE); const cg = {}; for (const g of c.gates) cg[g.id] = g.status;
  preIdleParity = { present: true, sha: shaFile(COORD_PRE_IDLE), gatesEqual: JSON.stringify(cg) === JSON.stringify(base.gates), verdictEqual: c.verdict === base.report?.verdict, coordVerdict: c.verdict };
}
check("baseline.matches-coordinator-pre-idle-ledger", !preIdleParity.present || (preIdleParity.gatesEqual && preIdleParity.verdictEqual), preIdleParity);

// ---------- E. Negative cases ----------
const cases = [];
function recordCase(id, description, gate, expectedStatus, run) {
  const observed = run.gates[gate] ?? null;
  const ok = observed === expectedStatus;
  cases.push({ id, description, gate, expected: expectedStatus, observed, ok, exit: run.exit });
  return ok;
}
const frozenBase = frozenArt, liveBase = liveArt;

// frozen exact-gate mutations
for (const c of [
  ["N01-frozen-one-sample-digest-tampered", "one sample digest changed", a => { a.runs[0].driverSampleDigests[0] = "0".repeat(64); }],
  ["N02-frozen-one-run-exitcode-1", "one run exitCode 1", a => { a.runs[0].exitCode = 1; }],
  ["N03-frozen-parity-normalized", "one run parityClaim normalized", a => { a.runs[0].parityClaim = "normalized"; }],
  ["N04-frozen-missing-run", "one run removed", a => { a.runs.pop(); }],
  ["N05-frozen-typed-error", "typed error count 1", a => { a.runs[0].driverTypedErrorCount = 1; }],
  ["N06-frozen-malformed", "malformed count 1", a => { a.runs[0].driverMalformedCount = 1; }],
  ["N07-frozen-contract-hash-mismatch", "contract sha mismatch", a => { a.contract.sha256 = "0".repeat(64); }],
  ["N08-frozen-contract-path-missing", "contract path missing", a => { a.contract.path = join(WORK, "missing-contract.json"); }],
  ["N09-frozen-correctness-false", "correctnessGatePass false", a => { a.correctnessGatePass = false; }],
  ["N10-frozen-eqmode-normalized", "artifact equalityMode normalized", a => { a.contract.datasetEqualityMode = "normalized"; }],
  ["N11-frozen-failures-nonempty", "failures non-empty", a => { a.failures = [{ stage: "x" }]; }],
  ["N12-frozen-timedout", "run timedOut true", a => { a.runs[1].timedOut = true; }],
  ["N13-frozen-driverSuccessCount", "driverSuccessCount wrong", a => { a.runs[0].driverSuccessCount = 29; }],
]) {
  const art = clone(frozenBase); c[2](art);
  recordCase(c[0], c[1], "B6.exact-frozen-MCP-response-equality", "BLOCKED", runLedger(c[0], { frozen: writeArt(c[0], art) }));
}
// frozen contract mutations (copy contract, re-pin hash into artifact)
for (const c of [
  ["N14-frozen-contract-argv0-swapped", "contract vectoripc argv0 swapped", k => { k.modes.vectoripc.server.argv[0] = "C:\\Windows\\System32\\cmd.exe"; }],
  ["N15-frozen-contract-volatile-nonempty", "volatile keys non-empty", k => { k.workloads[0].params.benchVolatileKeys = ["sequence"]; }],
  ["N16-frozen-contract-expected-digest-changed", "expected digest changed", k => { k.workloads[0].params.benchExpectedDigests[0] = "f".repeat(64); }],
  ["N17-frozen-contract-native-sha-wrong", "hardeningProvenance native sha wrong", k => { k.hardeningProvenance.nativeSha256 = "0".repeat(64); }],
  ["N18-frozen-contract-mcp-sha-wrong", "hardeningProvenance mcp sha wrong", k => { k.hardeningProvenance.mcpExeSha256 = "0".repeat(64); }],
  ["N19-frozen-contract-count-wrong", "workload count wrong", k => { k.workloads[0].count = 31; }],
  ["N20-frozen-contract-equality-nonfrozen", "contract dataset equalityMode normalized", k => { k.dataset.equalityMode = "normalized"; }],
]) {
  const art = withContract(frozenBase, WORK, c[0], c[2]);
  recordCase(c[0], c[1], "B6.exact-frozen-MCP-response-equality", "BLOCKED", runLedger(c[0], { frozen: writeArt(c[0], art) }));
}
// live mutations
for (const c of [
  ["N21-live-one-run-exitcode-1", "live run exitCode 1", a => { a.runs[0].exitCode = 1; }],
  ["N22-live-crossEq-true", "live claims cross-transport equality", a => { a.crossTransportResponseEqualityVerified = true; }],
  ["N23-live-dataset-frozen", "live artifact claims frozen dataset", a => { a.contract.datasetEqualityMode = "frozen"; }],
  ["N24-live-failures-nonempty", "live failures non-empty", a => { a.failures = [{ stage: "x" }]; }],
  ["N25-live-contract-argv0-wrong", "live contract vectoripc argv0 wrong", a => { a.contract.serverArgv0.vectoripc = "C:\\Windows\\System32\\cmd.exe"; }],
  ["N26-live-timedout", "live run timedOut true", a => { a.runs[0].timedOut = true; }],
  ["N27-live-typed-error", "live typed error count 1", a => { a.runs[0].driverTypedErrorCount = 1; }],
  ["N28-live-missing-run", "live run removed", a => { a.runs.pop(); }],
]) {
  const art = clone(liveBase); c[2](art);
  recordCase(c[0], c[1], "B6.real-live-workload-conformance", "BLOCKED", runLedger(c[0], { live: writeArt(c[0], art) }));
}
// stage mutations via sparse stage dirs (only receipt + native C matter for stageValid=false)
function sparseStage(tag, mutate) {
  const dir = join(WORK, `stage-${tag}`); mkdirSync(dir, { recursive: true });
  const receipt = clone(stageReceipt); mutate(receipt);
  writeFileSync(join(dir, "candidate-stage.json"), JSON.stringify(receipt));
  const cTarget = join(dir, "crates", "vectoripc-sys", "vendor", "src", "platform", "win");
  mkdirSync(cTarget, { recursive: true });
  if (receipt.__mutateC) writeFileSync(join(cTarget, "vipc_win_pipe.c"), readFileSync(join(STAGE, "crates/vectoripc-sys/vendor/src/platform/win/vipc_win_pipe.c")) + "\n// tampered\n");
  else copyFileSync(join(STAGE, "crates/vectoripc-sys/vendor/src/platform/win/vipc_win_pipe.c"), join(cTarget, "vipc_win_pipe.c"));
  delete receipt.__mutateC; writeFileSync(join(dir, "candidate-stage.json"), JSON.stringify(receipt));
  return dir;
}
for (const c of [
  ["N29-stage-shipping-flag-false", "receipt shippingUnchanged false", r => { r.shippingUnchanged = false; }],
  ["N30-stage-hardened-sha-wrong", "receipt hardenedNativeSha256 wrong", r => { r.hardenedNativeSha256 = "0".repeat(64); }],
  ["N31-stage-status-not-experimental", "receipt status changed", r => { r.status = "RELEASE"; }],
  ["N32-stage-staged-C-modified", "staged C file modified vs receipt hash", r => { r.__mutateC = true; }],
]) {
  const st = sparseStage(c[0], c[2]);
  const r = runLedger(c[0], { stage: st });
  recordCase(c[0], c[1], "B3.isolated-source-and-unchanged-vendor", "BLOCKED", r);
  cases.push({ id: c[0] + "-binaries", description: c[1] + " (test-binaries also blocked)", gate: "B3.test-binaries", expected: "BLOCKED", observed: r.gates["B3.test-binaries"] ?? null, ok: r.gates["B3.test-binaries"] === "BLOCKED", exit: r.exit });
}

// ---------- F. Synthetic idle gate logic (TEST FIXTURES ONLY, not evidence) ----------
function buildIdle(tag, mutate = () => {}) {
  const c = readJson(frozenBase.contract.path);
  c.repetitions = 1;
  c.fixtureTopology = "separate-server-and-client-processes";
  c.benchScratch = { root: WORK, aclRestricted: true };
  const contractPath = join(WORK, `idle-contract-${tag}.json`);
  const writeContract = () => writeFileSync(contractPath, JSON.stringify(c));
  writeContract();
  const rows = [];
  for (const [label, count] of Object.entries(counts)) {
    for (const mode of ["legacy", "vectoripc"]) {
      for (let block = 0; block < 2; block++) {
        rows.push({
          mode, label, parityClaim: "exact-frozen", correct: true, exitCode: 0, timedOut: false,
          equalityMode: "frozen", driverSuccessCount: count, driverTypedErrorCount: 0, driverMalformedCount: 0,
          driverInvariantFailures: [], distinctDigestCount: 1,
          driverSampleDigests: Array(count).fill(expected[label]),
          latenciesUs: Array(count).fill(1000 + block),
        });
      }
    }
  }
  const idle = {
    schema: "vectoripc-parity-performance/1", correctnessGatePass: true,
    crossTransportResponseEqualityVerified: true, failures: [],
    contract: {
      path: contractPath, sha256: shaFile(contractPath), repetitions: 1,
      datasetEqualityMode: "frozen", fixtureTopology: "separate-server-and-client-processes",
      benchScratch: { root: WORK, aclRestricted: true },
    },
    runs: rows,
    idleResults: ["legacy", "vectoripc"].map(mode => ({
      mode, kind: "engaged-mcp", engagedAuthenticated: true, qualifying: true,
      requestedSeconds: 300, wallMs: 300000, successfulHeartbeats: 60, heartbeatIntervalMs: 5000,
      mcpClientCpuDeltaSec: 0.25, serverCpuDeltaSec: 0.25, proofReadFailures: 0, maxHeartbeatAgeMs: 5000,
    })),
  };
  mutate(idle, c);
  writeContract();
  if (!mutate.noReSha) idle.contract.sha256 = shaFile(contractPath);
  return writeArt(`idle-${tag}`, idle);
}
const IDLE_GATE = "B6.application-engaged-300s-both-transports";
// positive control: synthetic well-formed idle should pass the gate (proves gate is reachable)
{
  const r = runLedger("idle-synthetic-control", { idle: buildIdle("control") });
  cases.push({ id: "C00-synthetic-idle-control", description: "synthetic well-formed idle fixture (NOT evidence) exercises gate to PASS", gate: IDLE_GATE, expected: "PASS", observed: r.gates[IDLE_GATE] ?? null, ok: r.gates[IDLE_GATE] === "PASS", exit: r.exit });
}
for (const c of [
  ["N33-idle-missing-vectoripc", "vectoripc idle row missing", i => { i.idleResults = i.idleResults.filter(x => x.mode !== "vectoripc"); }],
  ["N34-idle-wall-299999", "wallMs 299999", i => { i.idleResults[0].wallMs = 299999; }],
  ["N35-idle-requested-299", "requestedSeconds 299", i => { i.idleResults[0].requestedSeconds = 299; }],
  ["N36-idle-heartbeats-49", "successfulHeartbeats 49", i => { i.idleResults[1].successfulHeartbeats = 49; }],
  ["N37-idle-interval-20001", "heartbeatIntervalMs 20001", i => { i.idleResults[0].heartbeatIntervalMs = 20001; }],
  ["N38-idle-proof-fail-1", "proofReadFailures 1", i => { i.idleResults[1].proofReadFailures = 1; }],
  ["N39-idle-cpu-null", "mcpClientCpuDeltaSec null", i => { i.idleResults[0].mcpClientCpuDeltaSec = null; }],
  ["N40-idle-kind-not-engaged", "kind idle not engaged-mcp", i => { i.idleResults[0].kind = "idle"; }],
  ["N41-idle-not-authenticated", "engagedAuthenticated false", i => { i.idleResults[0].engagedAuthenticated = false; }],
  ["N42-idle-qualifying-false", "qualifying false", i => { i.idleResults[1].qualifying = false; }],
  ["N43-idle-run-digest-wrong", "idle run digest wrong", i => { i.runs[0].driverSampleDigests[0] = "0".repeat(64); }],
  ["N44-idle-runs-15", "idle runs 15 not 16", i => { i.runs.pop(); }],
  ["N45-idle-failures-nonempty", "idle failures non-empty", i => { i.failures = [{ stage: "x" }]; }],
  ["N46-idle-contract-sha-mismatch", "idle contract sha mismatch", Object.assign(i => { i.contract.sha256 = "0".repeat(64); }, { noReSha: true })],
  ["N47-idle-contract-argv0-swapped", "idle contract argv0 swapped", (i, c) => { c.modes.legacy.server.argv[0] = "C:\\Windows\\System32\\cmd.exe"; }],
  ["N48-idle-artifact-dataset-normalized", "idle artifact datasetEqualityMode normalized", i => { i.contract.datasetEqualityMode = "normalized"; }],
]) {
  const idlePath = buildIdle(c[0], c[2]);
  recordCase(c[0], c[1], IDLE_GATE, "BLOCKED", runLedger(c[0], { idle: idlePath }));
}

// ---------- G. Spoof-acceptance probes (findings, not pass/fail on script intent) ----------
const spoofs = [];
{
  // G1: inflated aggregates (no run latency change) - does script accept aggregate numbers without recompute?
  const art = clone(frozenBase);
  for (const a of art.aggregates) { if (a.mode === "legacy") a.medianOfRepP95Us = a.medianOfRepP95Us * 10; }
  const r = runLedger("S01-frozen-aggregates-spoof", { frozen: writeArt("S01-frozen-aggregates-spoof", art) });
  spoofs.push({
    id: "S01-frozen-aggregates-spoof",
    description: "All legacy aggregates multiplied x10 in artifact JSON; runs[].latenciesUs untouched; recomputed p95 unchanged (28.19/14.55/9.50/30.99%).",
    gate: "B6.p95-at-least-30pct-all-frozen-workloads",
    observed: r.gates["B6.p95-at-least-30pct-all-frozen-workloads"] ?? null,
    accepted: r.gates["B6.p95-at-least-30pct-all-frozen-workloads"] === "PASS",
    finding: "Coordinator script reads aggregates.medianOfRepP95Us directly and never recomputes from runs[].latenciesUs; inflated JSON flips B6.p95 to PASS although real runs fail 3/4 workloads. Verdict stays NOT_RELEASE_CERTIFIED only because of six hardcoded BLOCKED gates.",
    reportClaim: r.report?.gates?.find(g => g.id === "B6.p95-at-least-30pct-all-frozen-workloads")?.measurements,
  });
}
{
  // G2: also forged comparison block with gate30Met true (script ignores comparison; documents trust)
  const art = clone(frozenBase);
  for (const a of art.aggregates) { if (a.mode === "legacy") a.medianOfRepP95Us = a.medianOfRepP95Us * 5; }
  art.comparison = (art.comparison ?? []).map(c => ({ ...c, gate30Met: true, p95ImprovementPct: 50 }));
  const r = runLedger("S02-frozen-comparison-spoof", { frozen: writeArt("S02-frozen-comparison-spoof", art) });
  spoofs.push({
    id: "S02-frozen-comparison-spoof",
    description: "Artifact comparison block forged gate30Met=true and improvement 50%",
    gate: "B6.p95-at-least-30pct-all-frozen-workloads",
    observed: r.gates["B6.p95-at-least-30pct-all-frozen-workloads"] ?? null,
    accepted: r.gates["B6.p95-at-least-30pct-all-frozen-workloads"] === "PASS",
    finding: "Same aggregate-trust weakness; comparison block itself is ignored by the script (informational).",
  });
}
{
  // G3: synthetic idle with semantically fabricated CPU/wall values passes idle gate
  const idlePath = buildIdle("S03-synthetic-idle-spoof");
  const r = runLedger("S03-synthetic-idle-spoof", { idle: idlePath });
  spoofs.push({
    id: "S03-synthetic-idle-spoof",
    description: "Entirely fabricated idle artifact (no processes run) built from JSON fields only",
    gate: IDLE_GATE,
    observed: r.gates[IDLE_GATE] ?? null,
    accepted: r.gates[IDLE_GATE] === "PASS",
    finding: "Idle gate is a schema/plausibility check only: any well-formed JSON with fabricated CPU numbers, wallMs>=300000 and 2 engaged-mcp rows passes. The gate cannot attest that a real 300s hold occurred; release sign-off must rely on independently witnessed execution or OS-level process evidence outside this JSON.",
  });
}
{
  // G4: non-empty driverInvariantFailures object ignored by coordinator script
  const art = clone(frozenBase);
  art.runs[0].driverInvariantFailures = { spoofedInvariant: "failure record" };
  const r = runLedger("S04-frozen-invariant-failures", { frozen: writeArt("S04-frozen-invariant-failures", art) });
  spoofs.push({
    id: "S04-frozen-invariant-failures-ignored",
    description: "One run given non-empty driverInvariantFailures object; per-sample digests untouched.",
    gate: "B6.exact-frozen-MCP-response-equality",
    observed: r.gates["B6.exact-frozen-MCP-response-equality"] ?? null,
    accepted: r.gates["B6.exact-frozen-MCP-response-equality"] === "PASS",
    finding: "Coordinator exact gate never inspects driverInvariantFailures; a run recording invariant failures still passes B6.exact. Present data rows carry {} (empty) so no present-data error, but the gate is blind to this field.",
  });
}

// ---------- H. Idle 300s artifact presence ----------
let idle300 = { path: IDLE_ART, exists: existsSync(IDLE_ART) };
if (idle300.exists) {
  const art = readJson(IDLE_ART);
  idle300.sha256 = shaFile(IDLE_ART);
  const problems = [];
  let samples = 0, total = 0;
  const cpath = art.contract?.path;
  const ic = cpath && existsSync(cpath) ? readJson(cpath) : null;
  if (!ic) problems.push("contract missing");
  else {
    if (shaFile(cpath) !== art.contract.sha256) problems.push("contract sha mismatch");
    if (art.contract.repetitions !== 1) problems.push("artifact contract repetitions != 1");
    if (art.contract.datasetEqualityMode !== "frozen") problems.push("artifact contract datasetEqualityMode != frozen");
    if (art.contract.fixtureTopology !== "separate-server-and-client-processes") problems.push("artifact fixtureTopology");
    if (art.contract.benchScratch?.aclRestricted !== true) problems.push("artifact benchScratch not aclRestricted");
    if (art.contract.serverArgv0?.vectoripc !== fixturePath) problems.push("artifact serverArgv0.vectoripc");
    if (ic.dataset?.equalityMode !== "frozen") problems.push("contract dataset equalityMode != frozen");
    if (ic.hardeningProvenance?.nativeSha256 !== HARDENED) problems.push("contract native sha");
    if (ic.hardeningProvenance?.fixtureExeSha256 !== hashes.fixtureExe) problems.push("contract fixture sha");
    if (ic.hardeningProvenance?.mcpExeSha256 !== hashes.clientExe) problems.push("contract mcp sha");
    if (ic.modes?.legacy?.server?.argv?.[0] !== fixturePath || ic.modes?.vectoripc?.server?.argv?.[0] !== fixturePath) problems.push("contract argv0");
    if (ic.idle?.hold?.legacy?.kind !== "engaged-mcp" || ic.idle?.hold?.vectoripc?.kind !== "engaged-mcp" || ic.idle?.hold?.legacy?.intervalMs !== 5000) problems.push("contract idle.hold config");
  }
  if (art.runs?.length !== 16) problems.push(`runs ${art.runs?.length} != 16`);
  if (art.correctnessGatePass !== true || art.crossTransportResponseEqualityVerified !== true || (art.failures ?? []).length !== 0) problems.push("gate flags");
  const block = new Map();
  for (const row of art.runs ?? []) {
    const count = counts[row.label]; const digest = expected[row.label];
    if (!count) { problems.push(`unknown label ${row.label}`); continue; }
    block.set(`${row.mode}|${row.label}`, (block.get(`${row.mode}|${row.label}`) ?? 0) + 1);
    if (row.correct !== true || row.exitCode !== 0 || row.timedOut !== false) problems.push(`row flags ${row.mode}/${row.label}`);
    if (row.parityClaim !== "exact-frozen") problems.push(`parityClaim ${row.mode}/${row.label}`);
    if (row.driverSuccessCount !== count || row.driverTypedErrorCount !== 0 || row.driverMalformedCount !== 0) problems.push(`counts ${row.mode}/${row.label}`);
    const ds = row.driverSampleDigests;
    if (!Array.isArray(ds) || ds.length !== count) { problems.push(`digest len ${row.mode}/${row.label}`); continue; }
    for (const d of ds) { total++; if (d === digest) samples++; else problems.push(`digest mismatch ${row.mode}/${row.label}`); }
  }
  for (const label of Object.keys(counts)) for (const mode of ["legacy", "vectoripc"]) if ((block.get(`${mode}|${label}`) ?? 0) !== 2) problems.push(`blocks ${mode}/${label}`);
  const rows = art.idleResults ?? [];
  if (rows.length !== 2) problems.push(`idleResults ${rows.length} != 2`);
  for (const row of rows) {
    if (row.kind !== "engaged-mcp") problems.push(`kind ${row.mode}`);
    if (row.engagedAuthenticated !== true) problems.push(`auth ${row.mode}`);
    if (row.qualifying !== true) problems.push(`qualifying ${row.mode}`);
    if (!(row.requestedSeconds >= 300)) problems.push(`requestedSeconds ${row.mode}`);
    if (!(row.wallMs >= 300000)) problems.push(`wallMs ${row.mode}`);
    if (!(row.successfulHeartbeats >= 50)) problems.push(`heartbeats ${row.mode}`);
    if (!(row.heartbeatIntervalMs <= 20000)) problems.push(`interval ${row.mode}`);
    if (!Number.isFinite(row.mcpClientCpuDeltaSec) || !Number.isFinite(row.serverCpuDeltaSec)) problems.push(`cpu ${row.mode}`);
    if (row.proofReadFailures !== 0) problems.push(`proofReadFailures ${row.mode}`);
  }
  for (const mode of ["legacy", "vectoripc"]) if (!rows.some(x => x.mode === mode)) problems.push(`missing idle row ${mode}`);
  idle300.ok = problems.length === 0 && samples === 360 && total === 360;
  idle300.independent = { samples, total, problems, checks: rows.map(x => ({ mode: x.mode, wallMs: x.wallMs, requestedSeconds: x.requestedSeconds, successfulHeartbeats: x.successfulHeartbeats, heartbeatIntervalMs: x.heartbeatIntervalMs, maxHeartbeatAgeMs: x.maxHeartbeatAgeMs, serverCpuDeltaSec: x.serverCpuDeltaSec, mcpClientCpuDeltaSec: x.mcpClientCpuDeltaSec, proofReadFailures: x.proofReadFailures, sampleCount: x.sampleCount })) };
  idle300.rows = rows.map(x => ({ mode: x.mode, kind: x.kind, qualifying: x.qualifying, wallMs: x.wallMs, successfulHeartbeats: x.successfulHeartbeats, requestedSeconds: x.requestedSeconds, proofReadFailures: x.proofReadFailures }));
  idle300.runs = art.runs?.length ?? null;
  const r = runLedger("idle300-real", { idle: IDLE_ART });
  idle300.gate = r.gates[IDLE_GATE] ?? null;
  idle300.verdict = r.report?.verdict;
  idle300.exit = r.exit;
  idle300.gates = r.gates;
  idle300.testsPassed = r.report?.testsPassed;
  idle300.gatesBlocked = r.report?.gatesBlocked;
  const coordAfter = join(tmpdir(), "task-vipc-w12-release-ledger-after-idle.json");
  if (existsSync(coordAfter)) {
    const c = readJson(coordAfter); const cg = {}; for (const g of c.gates) cg[g.id] = g.status;
    idle300.matchesCoordinatorAfterIdle = JSON.stringify(cg) === JSON.stringify(r.gates) && c.verdict === r.report?.verdict && c.provenance?.idleInputSha256 === idle300.sha256;
    idle300.coordinatorAfterIdle = { sha256: shaFile(coordAfter), verdict: c.verdict, testsPassed: c.testsPassed, gatesBlocked: c.gatesBlocked };
  }
} else {
  idle300.status = "NOT_PRESENT_AT_AUDIT_TIME (coordinator reports ongoing; not yet produced)";
}
if (idle300.exists) check("idle300.independent-samples-and-rows", idle300.ok, { samples: idle300.independent.samples, total: idle300.independent.total, problems: idle300.independent.problems, checks: idle300.independent.checks });

// ---------- Summary ----------
const failedIndependent = checks.filter(c => !c.ok);
const failedCases = cases.filter(c => !c.ok);
const result = {
  schema: "acceptance-wave12-negative-tests/1",
  generatedAt: new Date().toISOString(),
  scope: "Acceptance-owned independent verification + negative tests for coordinator script and Wave12 artifacts. Synthetic fixtures are TEST DATA ONLY and are never evidence. No coordinator source modified.",
  inputs: {
    stage: STAGE, coordinatorScript: { path: SCRIPT, sha256: hashes.coordinatorScript },
    frozenArtifact: { path: FROZEN_ART, sha256: hashes.frozenArtifact },
    liveArtifact: { path: LIVE_ART, sha256: hashes.liveArtifact },
    frozenContract: { path: frozenArt.contract.path, sha256: hashes.frozenContract },
    liveContract: { path: liveArt.contract.path, sha256: hashes.liveContract },
    oracle: { path: ORACLE, sha256: hashes.oracle },
    hashes,
  },
  independent: { checks, passed: checks.length - failedIndependent.length, failed: failedIndependent.length },
  baseline: { exit: base.exit, verdict: base.report?.verdict, readyForShipping: base.report?.readyForShipping, gates: base.gates, testsPassed: base.report?.testsPassed, gatesBlocked: base.report?.gatesBlocked, preIdleParity },
  negativeCases: cases,
  negativeSummary: { total: cases.length, ok: cases.length - failedCases.length, failed: failedCases.map(c => c.id) },
  spoofProbes: spoofs,
  idle300,
  verdict: failedIndependent.length === 0 && failedCases.length === 0 ? "ACCEPTANCE_HARNESS_OK_GATES_NOT_RELEASE_CERTIFIED" : "ACCEPTANCE_HARNESS_FAILURES",
};
const resultPath = join(WORK, "acceptance-wave12-negative-tests-result.json");
writeFileSync(resultPath, JSON.stringify(result, null, 2));
console.log(JSON.stringify({
  resultPath,
  independent: { passed: result.independent.passed, failed: result.independent.failed, failures: failedIndependent.map(c => c.id) },
  baseline: { verdict: base.report?.verdict, gates: base.gates },
  negative: result.negativeSummary,
  spoofProbes: spoofs.map(s => ({ id: s.id, gate: s.gate, observed: s.observed })),
  idle300: { exists: idle300.exists, gate: idle300.gate ?? null },
  verdict: result.verdict,
}, null, 2));
process.exitCode = result.verdict === "ACCEPTANCE_HARNESS_OK_GATES_NOT_RELEASE_CERTIFIED" ? 0 : 1;
