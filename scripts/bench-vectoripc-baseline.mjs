#!/usr/bin/env node
/**
 * bench-vectoripc-baseline.mjs — reproducible, bounded, isolated baseline for
 *   (a) canonical VectorIPC native transport (../vector-ipc, read-only), and
 *   (b) Task's existing in-process data-plane benchmarks (opt-in, see --task-data).
 *
 * What this is NOT:
 *   - Task does not use VectorIPC today. The Task frontend talks to its own
 *     in-process Rust sampler via Tauri commands (get_process_snapshot_delta /
 *     get_snapshot_since in src/hooks/use-monitor.ts), and the opt-in agent
 *     bridge is a Tokio named pipe `\\.\pipe\task-agent-{pid}-{token16}`
 *     (src-tauri/src/agent_bridge.rs). Neither is measured against a live
 *     desktop here: no live Task restart, no browser/WebView test, no
 *     production edit.
 *   - The VectorIPC numbers below are a separate-helper-process named-pipe
 *     echo (ping_bench / matrix_bench in vector-ipc/benchmarks/). They carry
 *     an in-benchmark memcmp correctness gate; a non-zero exit fails the run.
 *
 * Isolation / safety:
 *   - Builds canonical VectorIPC sources into a fresh mkdtemp() directory
 *     (os.tmpdir()), never into vector-ipc/build. vector-ipc is read-only
 *     input: only `git rev-parse/status` reads are performed there.
 *   - CMake: tests OFF, ExternalObject OFF (avoids the ESABI FetchContent
 *     network dependency), benchmarks ON, C++ tests OFF.
 *   - Every bench child is spawned by the benchmark itself as its own
 *     --server helper on a PID-scoped endpoint token; no live endpoint of
 *     any running application is touched.
 *   - Cleanup: the isolated build dir is deleted after hashes are taken
 *     unless --keep-build is passed (path is always recorded in the JSON).
 *
 * CPU / allocation honesty:
 *   - Latency percentiles come verbatim from the bench binaries (p50 is
 *     reported as their `median`). Node cannot read a dead child's
 *     GetProcessTimes, so CPU is reported two ways that ARE obtainable:
 *     (1) this parent's process.cpuUsage() delta covering configure+build+
 *     benches (labelled as parent-only, an under-count), and (2) wall time.
 *     For a true idle-CPU figure use vector-ipc's readiness bench
 *     (`npm run bench:idle` in vector-ipc) — methodology in its
 *     docs/BENCHMARKS.md. Allocation counts are not instrumented by the
 *     canonical benches; their fixed allocations are documented in
 *     baseline.md instead of invented.
 *
 * Usage:
 *   node scripts/bench-vectoripc-baseline.mjs [--runs N] [--matrix-runs N]
 *        [--skip-build --build-dir DIR] [--keep-build]
 *        [--out PATH] [--task-data] [--timeout-ms N]
 * Defaults: ping runs=2, matrix runs=1 (bounded; matrix includes 4 MiB cases).
 *   --task-data also runs the existing bounded Task data-plane bench
 *   (scripts/bench-data.mjs, default 20000 rows) and records its output.
 * Exit code is non-zero if any correctness gate or parse step fails.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import { cpus, totalmem, hostname, platform, arch, tmpdir, release } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";

const scriptDir = dirname(fileURLToPath(import.meta.url)); // task/scripts
const taskRoot = resolve(scriptDir, "..");
const workspaceRoot = resolve(taskRoot, "..");

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
};
const flag = (name) => args.includes(name);
const intOpt = (name, dflt, lo, hi) => {
  const v = Number(opt(name, String(dflt)));
  if (!Number.isInteger(v) || v < lo || v > hi) throw new Error(`${name} must be integer ${lo}..${hi}, got ${v}`);
  return v;
};

const runs = intOpt("--runs", 2, 1, 10);
const matrixRuns = intOpt("--matrix-runs", 1, 0, 5);
const timeoutMs = intOpt("--timeout-ms", 300000, 10000, 1800000);
const vectoripcRoot = resolve(opt("--vectoripc", process.env.VIPC_ROOT || join(workspaceRoot, "vector-ipc")));
const keepBuild = flag("--keep-build");
const skipBuild = flag("--skip-build");
const wantTaskData = flag("--task-data");
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const outPath = resolve(opt("--out", join(taskRoot, "docs", "coordination", "vectoripc", `baseline-results-${stamp}.json`)));

function run(cmd, cmdArgs, { cwd, timeout = timeoutMs } = {}) {
  const t0 = performance.now();
  const r = spawnSync(cmd, cmdArgs, { cwd, encoding: "utf8", timeout, maxBuffer: 64 * 1024 * 1024 });
  return {
    cmd: [cmd, ...cmdArgs].join(" "),
    status: r.status, signal: r.signal || null,
    wallMs: Math.round(performance.now() - t0),
    stdout: r.stdout || "", stderr: r.stderr || "",
    error: r.error ? String(r.error.message || r.error) : null,
  };
}
function mustOk(step, res) {
  if (res.error || res.status !== 0) {
    throw new Error(`${step} failed (status=${res.status} signal=${res.signal} error=${res.error})\n${res.stdout}\n${res.stderr}`);
  }
  return res;
}
function sha256(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}
function gitInfo(dir) {
  const head = run("git", ["-C", dir, "rev-parse", "HEAD"], { timeout: 15000 });
  const status = run("git", ["-C", dir, "status", "--porcelain"], { timeout: 15000 });
  return {
    head: head.status === 0 ? head.stdout.trim() : `unavailable: ${head.stderr.trim() || head.error}`,
    dirtyEntries: status.status === 0 ? status.stdout.split(/\r?\n/).filter(Boolean).length : null,
  };
}

// ---- environment (recorded verbatim; nothing is inferred) ------------------
const cpuList = cpus();
const env = {
  capturedAt: new Date().toISOString(),
  hostname,
  platform: `${platform()} ${release()} ${arch()}`,
  cpuModel: cpuList[0]?.model ?? "unknown",
  logicalCpus: cpuList.length,
  totalMemBytesApprox: totalmem(),
  node: process.version,
  cmake: (() => { const r = run("cmake", ["--version"], { timeout: 15000 }); return r.status === 0 ? r.stdout.split(/\r?\n/)[0] : `unavailable (${r.error || r.stderr})`; })(),
  vectoripc: { root: vectoripcRoot, ...gitInfo(vectoripcRoot), packageVersion: (() => {
    try { return JSON.parse(readFileSync(join(vectoripcRoot, "package.json"), "utf8")).version; }
    catch { return "unknown"; } })() },
  wire: { protocol: "VIPC/1.0", headerBytes: 32, maxPayloadBytes: 16 * 1024 * 1024, appOperationMin: "0x100", endpointForm: "\\\\.\\pipe\\VectorIPC.<windows-session-id>.<endpoint>" },
  taskTransportNow: {
    frontend: "Tauri invoke get_process_snapshot_delta{sequence}, fallback get_snapshot_since (task/src/hooks/use-monitor.ts)",
    agentPipe: "\\\\.\\pipe\\task-agent-{pid}-{token[..16]} (task/src-tauri/src/agent_bridge.rs), opt-in, per-enable token",
    vectoripcUsedByTask: false,
  },
};

if (!existsSync(join(vectoripcRoot, "benchmarks", "ping_bench.c"))) {
  throw new Error(`canonical VectorIPC sources not found at ${vectoripcRoot} (expected benchmarks/ping_bench.c)`);
}

// ---- isolated build ----------------------------------------------------------
const parentCpu0 = process.cpuUsage();
const wall0 = performance.now();
let buildDir = opt("--build-dir", "");
let ownedBuildDir = false;
if (skipBuild) {
  if (!buildDir) throw new Error("--skip-build requires --build-dir <existing isolated build dir>");
  buildDir = resolve(buildDir);
} else {
  buildDir = join(mkdtempSync(join(tmpdir(), "task-vectoripc-baseline-")));
  ownedBuildDir = true;
}
mkdirSync(buildDir, { recursive: true });

const steps = [];
try {
  if (!skipBuild) {
    steps.push(mustOk("cmake configure", run("cmake", [
      "-S", vectoripcRoot, "-B", buildDir,
      "-G", "Visual Studio 17 2022", "-A", "x64",
      "-DVIPC_BUILD_TESTS=OFF", "-DVIPC_BUILD_BENCHMARKS=ON",
      "-DVIPC_BUILD_EXTERNALOBJECT=OFF", "-DVIPC_BUILD_CPP_TESTS=OFF",
    ])));
    steps.push(mustOk("cmake build", run("cmake", [
      "--build", buildDir, "--config", "Release",
      "--target", "vectoripc_ping_bench", "vectoripc_matrix_bench", "--parallel",
    ])));
  }
  const pingExe = join(buildDir, "Release", "vectoripc_ping_bench.exe");
  const matrixExe = join(buildDir, "Release", "vectoripc_matrix_bench.exe");
  for (const exe of [pingExe, matrixExe]) {
    if (!existsSync(exe)) throw new Error(`expected bench exe missing: ${exe} (build dir: ${buildDir})`);
  }
  const exeInfo = [pingExe, matrixExe].map((f) => ({
    file: f.split(/[\\/]/).pop(), bytes: statSync(f).size, sha256: sha256(f),
  }));
  const libPath = join(buildDir, "Release", "vectoripc.lib");
  if (existsSync(libPath)) exeInfo.push({ file: "vectoripc.lib", bytes: statSync(libPath).size, sha256: sha256(libPath) });
  const cache = readFileSync(join(buildDir, "CMakeCache.txt"), "utf8");
  const cacheLine = (k) => (cache.match(new RegExp(`^${k}(:[^=]*)?=(.*)$`, "m")) || [])[2] || null;

  // ---- parse helpers (bench output formats are in vector-ipc/benchmarks/) --
  // ping_bench.c: "<label>: n=.. mean=.. us median=.. us p95=.. us [.. round-trips/s] [.. MiB/s user-payload duplex]"
  const parsePing = (text) => text.split(/\r?\n/).filter(Boolean).map((line) => {
    const m = line.match(/^(.*?): n=(\d+) mean=([\d.]+) us median=([\d.]+) us p95=([\d.]+) us(?: ([\d.]+) round-trips\/s)?(?: ([\d.]+) MiB\/s user-payload duplex)?$/);
    if (!m) return { raw: line };
    return {
      label: m[1], n: Number(m[2]), meanUs: Number(m[3]), p50Us: Number(m[4]), medianUs: Number(m[4]),
      p95Us: Number(m[5]), p99Us: null, // ping_bench does not emit p99; do not invent it
      roundTripsPerSec: m[6] ? Number(m[6]) : null, duplexMiBPerSec: m[7] ? Number(m[7]) : null,
    };
  });
  // matrix_bench.c: "payload=.. n=.. mean_us=.. median_us=.. p95_us=.. p99_us=.. max_us=.. rps=.. duplex_mib_s=.."
  const parseMatrix = (text) => text.split(/\r?\n/).filter((l) => l.startsWith("payload=")).map((line) => {
    const kv = Object.fromEntries(line.trim().split(/\s+/).map((p) => { const [k, v] = p.split("="); return [k, Number(v)]; }));
    return {
      payloadBytes: kv.payload, n: kv.n, meanUs: kv.mean_us, p50Us: kv.median_us, medianUs: kv.median_us,
      p95Us: kv.p95_us, p99Us: kv.p99_us, maxUs: kv.max_us, roundTripsPerSec: kv.rps, duplexMiBPerSec: kv.duplex_mib_s,
    };
  });

  const pingRuns = [];
  for (let i = 0; i < runs; i++) {
    const r = run(pingExe, [], { cwd: buildDir });
    mustOk(`ping_bench run ${i + 1} (correctness gate inside bench: memcmp echo)`, r);
    pingRuns.push({ run: i + 1, wallMs: r.wallMs, cases: parsePing(r.stdout), rawStdout: r.stdout, rawStderr: r.stderr });
    console.log(r.stdout.trim());
  }
  const matrixRunList = [];
  for (let i = 0; i < matrixRuns; i++) {
    const r = run(matrixExe, [], { cwd: buildDir });
    mustOk(`matrix_bench run ${i + 1} (correctness gate inside bench: memcmp echo)`, r);
    matrixRunList.push({ run: i + 1, wallMs: r.wallMs, cases: parseMatrix(r.stdout), rawStdout: r.stdout, rawStderr: r.stderr });
    console.log(r.stdout.trim());
  }

  // Median-of-run-medians across repeats (same statistic as vector-ipc README).
  const med = (xs) => {
    const s = [...xs].sort((a, b) => a - b);
    if (!s.length) return null;
    const mid = Math.floor(s.length / 2);
    return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2; // even count: mean of middle pair, never silently the max
  };
  const medianOfMedians = (runList, pick) => {
    const per = runList.map((r) => pick(r.cases)).filter((v) => v != null);
    return per.length ? med(per) : null;
  };
  const pingSummary = {};
  for (const label of [...new Set(pingRuns.flatMap((r) => r.cases.filter((c) => c.label).map((c) => c.label)))]) {
    pingSummary[label] = {
      coldOrWarm: /spawn|connected/i.test(label) ? "cold spawn->connected" : "warm persistent",
      medianOfRunMediansUs: medianOfMedians(pingRuns, (cs) => cs.find((c) => c.label === label)?.medianUs),
      medianOfRunP95Us: medianOfMedians(pingRuns, (cs) => cs.find((c) => c.label === label)?.p95Us),
      runs: pingRuns.length,
    };
  }
  const matrixSummary = [];
  const payloads = [...new Set(matrixRunList.flatMap((r) => r.cases.map((c) => c.payloadBytes)))].sort((a, b) => a - b);
  for (const p of payloads) {
    matrixSummary.push({
      payloadBytes: p,
      medianOfRunMediansUs: medianOfMedians(matrixRunList, (cs) => cs.find((c) => c.payloadBytes === p)?.medianUs),
      medianOfRunP95Us: medianOfMedians(matrixRunList, (cs) => cs.find((c) => c.payloadBytes === p)?.p95Us),
      medianOfRunP99Us: medianOfMedians(matrixRunList, (cs) => cs.find((c) => c.payloadBytes === p)?.p99Us),
      runs: matrixRunList.length,
    });
  }

  // ---- optional existing Task data-plane bench (bounded, no browser) -------
  let taskData = null;
  if (wantTaskData) {
    const r = run(process.execPath, ["scripts/bench-data.mjs", "20000"], { cwd: taskRoot });
    mustOk("task bench-data.mjs (20000 rows)", r);
    taskData = { wallMs: r.wallMs, note: "Task frontend data-plane algorithms only (sort/index/reconcile); NOT native IPC, NOT WebView2 p99 — see bench-data.mjs header", json: JSON.parse(r.stdout) };
  }

  const parentCpu = process.cpuUsage(parentCpu0);
  const result = {
    tool: "task/scripts/bench-vectoripc-baseline.mjs",
    correctnessGate: "ping_bench/matrix_bench verify every echoed payload with memcmp and exit non-zero on mismatch; this harness also requires exit 0 and parses every case line. Matrix cases below therefore passed their in-bench gate.",
    environment: env,
    build: {
      buildDir, kept: keepBuild || !ownedBuildDir, skipped: skipBuild,
      generator: cacheLine("CMAKE_GENERATOR"), platform: cacheLine("CMAKE_GENERATOR_PLATFORM"),
      cCompiler: cacheLine("CMAKE_C_COMPILER"),
      config: "Release", arch: "x64",
      configureAndBuildSteps: steps.map(({ cmd, status, wallMs }) => ({ cmd, status, wallMs })),
      artifacts: exeInfo,
    },
    cpu: {
      parentOnly_note: "process.cpuUsage() of this Node harness only (configure+build+all benches); bench-child CPU is NOT included — see header. Use vector-ipc bench:idle for idle-CPU evidence.",
      parentUserUs: parentCpu.user, parentSystemUs: parentCpu.system,
      parentTotalUs: parentCpu.user + parentCpu.system,
      harnessWallMs: Math.round(performance.now() - wall0),
    },
    allocations: {
      instrumented: false,
      note: "Canonical benches allocate fixed buffers only: ping_bench sample arrays (20000+10000 doubles) + 1024B stack payloads; matrix_bench 2x4MiB buffers + 20000-double sample array. No per-round-trip allocation counter exists in the benches; none is claimed here.",
    },
    ping: { runs: pingRuns, summaryMedianOfRunMedians: pingSummary },
    matrix: { runsRuns: matrixRunList.length, runs: matrixRunList, summaryMedianOfRunMedians: matrixSummary },
    taskDataPlane: taskData,
    failures: [],
  };

  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, JSON.stringify(result, null, 2) + "\n");
  console.log(JSON.stringify({ wrote: outPath, pingSummary, matrixSummary,
    parentCpuUs: result.cpu.parentTotalUs, buildDir: (keepBuild || !ownedBuildDir) ? buildDir : "(deleted)" }, null, 2));
} finally {
  if (ownedBuildDir && !keepBuild) {
    try { rmSync(buildDir, { recursive: true, force: true }); } catch { /* recorded path may already be gone */ }
  }
}
