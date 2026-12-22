// bench-vectoripc-native-parity-driver.mjs — MCP stdio client driver for
// bench-vectoripc-native-parity.ps1 (performance lane, mechanics + timing).
//
// Spawns the real agent-mcp binary once per invocation batch, initializes
// the MCP session (2025-11-25 flow), then issues `count` sequential
// tools/call requests for one workload op, timing each call individually.
// Legacy arm: agent-mcp legacy mode (per-request pipe attach inside the
// client). VectorIPC arm: agent-mcp feature-on mode (persistent worker
// channel inside VectorIpcClient). The driver itself is transport-blind:
// env selection (TASK_MCP_TRANSPORT / TASK_MCP_PIPE / TASK_MCP_VIPC_ENDPOINT
// / TASK_MCP_TOKEN) is prepared by the harness and passed through here;
// opposite-mode vars are deleted from the child env so cross-mode config
// can never silently leak into a run.
//
// Usage (positional, supplied by harness argv template):
//   node bench-vectoripc-native-parity-driver.mjs \
//     <mode> <op> <count> <outJson> <seed> <endpoint> <label> <legacyPipe> <paramsJson>
// Env: BENCH_MCP_EXE overrides the agent-mcp binary path (default:
// ../agent-mcp/target/debug/task-mcp.exe relative to this script).
//
// Output JSON (driver schema vectoripc-parity-driver/2):
//   {schema, mode, op, equal, parityClaim, equalityMode, okCount,
//    successCount, typedErrorCount, malformedCount, errorCodeDistribution,
//    totalCount, normalizedHash (first-sample digest, compat),
//    normalizedDigests (PER SAMPLE), digestDistribution, distinctDigestCount,
//    volatileFieldsNormalized, samples:[{latencyUs, requestBytes,
//    responseBytes, attachUs, outcome, ok, errorCode, normalizedDigest,
//    invariantPass, invariantFailures}]}
//
// Evidence-integrity semantics (Wave8 fix; the v1 semantics counted typed
// application errors as successes and hashed only the first sample):
// - Positive workloads (default) require an explicit successful structured
//   result per sample: isError not true, no typed-error shape, and per-op
//   schema invariants (see invariantFailuresFor). A typed error in a
//   positive workload is a failed sample, never a success.
// - Negative workloads declare benchExpect="error" (optionally
//   benchExpectErrorCode) in workload params; those bench* control keys
//   are stripped from the actual tool arguments. A negative sample is ok
//   iff it is a typed error with the declared code (when declared).
// - okCount counts expectation-satisfying samples only; success/typed-
//   error/malformed counts and the error-code distribution are emitted
//   separately. Malformed samples (missing/non-object structuredContent,
//   JSON-RPC errors) fail the sample but are recorded, not thrown away.
// - Every sample gets a normalized digest (all samples, not just first)
//   plus a digest distribution. benchEquality="frozen" requires
//   benchExpectedDigests[count] and per-sample digest equality, else
//   equal=false (parityClaim="exact-frozen" only on full match).
//   benchEquality="normalized" requires an explicit benchVolatileKeys
//   list (no implicit broad stripping) and yields parityClaim=
//   "conformance-only". Default benchEquality="distribution" (live data):
//   equal means every sample conformed (outcome+invariants); it is NOT an
//   exact-parity claim — cross-arm comparison uses the per-sample digest
//   distributions, appropriate for live variable data.
// attachUs (first sample only) = child spawn -> initialize-complete.
// No allocation fields are emitted (fixture declares allocations
// unsupported; harness records null, never fabricated).
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const [mode, op, countText, outPath, seed, endpoint, label, legacyPipe, paramsJson] = process.argv.slice(2);
const TOOL_BY_OP = {
  status: "task_status",
  findProcesses: "task_find_processes",
  inspectProcess: "task_inspect_process",
  recentHistory: "task_recent_history",
  uiStatus: "task_ui_status",
};
const tool = TOOL_BY_OP[op];
if (!tool || !["legacy", "vectoripc"].includes(mode) || !outPath) {
  console.error(`driver usage error: mode=${mode} op=${op}`);
  process.exit(2);
}
const count = Number.parseInt(countText ?? "1", 10);
if (!Number.isInteger(count) || count < 1 || count > 100000) {
  console.error(`driver usage error: bad count ${countText}`);
  process.exit(2);
}
let args;
try {
  args = JSON.parse(paramsJson || "{}");
  if (!args || typeof args !== "object" || Array.isArray(args)) throw Error("params must be an object");
  if (args.benchEquality === "frozen" && (
    !Array.isArray(args.benchVolatileKeys) || args.benchVolatileKeys.length !== 0 ||
    !Array.isArray(args.benchExpectedDigests) || args.benchExpectedDigests.length !== count ||
    !args.benchExpectedDigests.every(d => typeof d === "string" && /^[a-f0-9]{64}$/.test(d))
  )) throw Error("frozen parity requires zero volatile keys and one SHA-256 per sample");
} catch (e) { console.error("invalid benchmark params: " + e.message); process.exit(2); }

const scriptDir = dirname(fileURLToPath(import.meta.url));
const exe = process.env.BENCH_MCP_EXE ?? resolve(scriptDir, "../agent-mcp/target/debug/task-mcp.exe");
const childEnv = { ...process.env };
delete childEnv.TASK_MCP_PIPE;
delete childEnv.TASK_MCP_VIPC_ENDPOINT;
childEnv.TASK_MCP_TRANSPORT = mode;
if (mode === "legacy") {
  if (!legacyPipe) { console.error("driver: legacy mode requires {legacyPipe}"); process.exit(2); }
  childEnv.TASK_MCP_PIPE = legacyPipe;
} else {
  childEnv.TASK_MCP_VIPC_ENDPOINT = endpoint || "task.snapshot";
}

const VOLATILE_KEYS = new Set([
  "sequence", "capturedAt", "snapshotAgeMs", "ageMs", "age", "cpu",
  "cpuPercent", "usedMemory", "processCount", "requestId",
]);
function normalize(value, keys = VOLATILE_KEYS) {
  if (Array.isArray(value)) return value.map((v) => normalize(v, keys));
  if (value && typeof value === "object") {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      if (!keys.has(key)) out[key] = normalize(value[key], keys);
    }
    return out;
  }
  return value;
}
function sha256Of(value) {
  return createHash("sha256").update(JSON.stringify(value ?? null)).digest("hex");
}
// bench* control keys ride in workload params (harness {paramsJson}) but are
// stripped before the tool call so they never pollute the real arguments.
const toolArgs = { ...args };
for (const k of ["benchExpect", "benchExpectErrorCode", "benchEquality", "benchVolatileKeys", "benchExpectedDigests"]) delete toolArgs[k];
const expectError = args.benchExpect === "error";
const expectedErrorCode = typeof args.benchExpectErrorCode === "string" ? args.benchExpectErrorCode : null;
const equalityMode = (args.benchEquality === "frozen" || args.benchEquality === "normalized") ? args.benchEquality : "distribution";
const declaredVolatile = Array.isArray(args.benchVolatileKeys) ? args.benchVolatileKeys.filter((x) => typeof x === "string") : null;
const volatileKeys = new Set(
  equalityMode === "frozen"
    ? (declaredVolatile ?? [])
    : (declaredVolatile && declaredVolatile.length > 0 ? declaredVolatile : [...VOLATILE_KEYS])
);
const expectedDigests = args.benchExpectedDigests;
function errorCodeOf(s) {
  if (!s || typeof s !== "object") return null;
  if (s.error && typeof s.error === "object" && typeof s.error.code === "string") return s.error.code;
  if (typeof s.code === "string") return s.code;
  return null;
}
function classifySample(reply) {
  if (reply && reply.error) {
    const rpcCode = typeof reply.error.code === "number" ? `RPC_${reply.error.code}` : String(reply.error.code ?? "RPC_ERROR");
    return { outcome: "malformed", structured: null, errorCode: rpcCode, detail: "json-rpc error" };
  }
  const structured = reply.result?.structuredContent;
  if (!structured || typeof structured !== "object" || Array.isArray(structured)) {
    return { outcome: "malformed", structured: null, errorCode: "MALFORMED_STRUCTURED", detail: "missing/non-object structuredContent" };
  }
  const code = errorCodeOf(structured);
  const typedShape = structured.ok === false || (structured.error && typeof structured.error === "object" && typeof structured.error.code === "string");
  if (reply.result?.isError === true || typedShape) {
    return { outcome: "typed-error", structured, errorCode: code ?? "UNKNOWN_TYPED_ERROR", detail: "typed structured error" };
  }
  return { outcome: "success", structured, errorCode: null, detail: "" };
}
function invariantFailuresFor(opName, s, sentArgs) {
  const failures = [];
  const hasAny = (keys) => keys.some((k) => k in s);
  if (opName === "status") {
    if (!hasAny(["state", "phase", "status", "capturedAt", "sequence", "processCount", "source", "freshness"])) failures.push("status: no recognized state/freshness key");
    if (Object.keys(s).length < 2) failures.push("status: payload too small");
  } else if (opName === "findProcesses") {
    if (!["processes", "rows", "items", "results", "data"].some((k) => Array.isArray(s[k]))) failures.push("findProcesses: no processes/rows/items/results/data array");
  } else if (opName === "inspectProcess") {
    // Real Task ProcessInspection serializes the immutable ProcessRow under row.
    const pidVal = s.row?.pid;
    if (!Number.isInteger(pidVal)) failures.push("inspectProcess: missing row.pid");
    else if (sentArgs.pid !== undefined && pidVal !== sentArgs.pid) failures.push("inspectProcess: pid mismatch");
    if (sentArgs.expectedCreationTicks !== undefined && s.row?.creationTicks !== sentArgs.expectedCreationTicks) failures.push("inspectProcess: exact creationTicks mismatch");
  } else if (opName === "recentHistory") {
    if (!["frames", "history", "rows", "data"].some((k) => Array.isArray(s[k]))) failures.push("recentHistory: no frames/history/rows/data array");
  } else if (opName === "uiStatus") {
    const st = s.state ?? s.status ?? s.phase;
    if (typeof st !== "string") failures.push("uiStatus: missing state/status/phase string");
  }
  return failures;
}

const t0 = performance.now();
const child = spawn(exe, [], { env: childEnv, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
let stdoutBuf = "";
let stderrBuf = "";
let exited = false;
let seq = 1;
const pending = new Map();
const overall = setTimeout(() => { finish(new Error("driver overall timeout")); }, 300_000);

child.on("error", (e) => finish(e));
child.on("exit", (code) => {
  exited = true;
  for (const { reject } of pending.values()) reject(new Error("agent-mcp exited " + code));
  pending.clear();
});
child.stderr.setEncoding("utf8");
child.stderr.on("data", (c) => { stderrBuf = (stderrBuf + c).slice(-1048576); });
child.stdout.setEncoding("utf8");
child.stdout.on("data", (chunk) => {
  stdoutBuf += chunk;
  if (stdoutBuf.length > 16_000_000) { finish(new Error("agent-mcp stdout unbounded")); return; }
  for (;;) {
    const nl = stdoutBuf.indexOf("\n");
    if (nl < 0) break;
    const line = stdoutBuf.slice(0, nl).trim();
    stdoutBuf = stdoutBuf.slice(nl + 1);
    if (!line) continue;
    let data;
    try { data = JSON.parse(line); } catch { continue; }
    if ("id" in data && pending.has(data.id)) {
      const item = pending.get(data.id);
      pending.delete(data.id);
      // Preserve actual MCP stdout frame size on the resolved reply.
      // The former item.lineBytes assignment never reached the caller,
      // leaving every responseBytes observation spuriously zero.
      item.resolve({ ...data, lineBytes: Buffer.byteLength(line) + 1 });
    }
  }
});

function request(method, params) {
  const id = seq++;
  return new Promise((resolvePromise, rejectPromise) => {
    if (exited) return rejectPromise(new Error("agent-mcp already exited"));
    const requestLine = JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n";
    const requestLineBytes = Buffer.byteLength(requestLine);
    pending.set(id, { resolve: (reply) => resolvePromise({ ...reply, requestLineBytes }), reject: rejectPromise });
    child.stdin.write(requestLine);
  });
}
function notify(method, params) {
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
}

let finished = false;
function finish(error) {
  if (finished) return;
  finished = true;
  clearTimeout(overall);
  try { child.stdin.end(); } catch {}
  try { child.kill(); } catch {}
  if (error) {
    console.error(`driver failed: ${error.message}; stderr tail: ${stderrBuf.slice(-2000)}`);
    process.exit(1);
  }
}

try {
  const init = await request("initialize", {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "bench-vectoripc-native-parity-driver", version: "1.0.0" },
  });
  if (!init.result) throw new Error("initialize failed: " + JSON.stringify(init).slice(0, 500));
  notify("notifications/initialized", {});
  const attachUs = (performance.now() - t0) * 1000;

  // Disclosed warmup calls (default 0 = legacy behavior): prime channel
  // pickup + dispatcher first-touch outside the timed loop so first-sample
  // inflation does not contaminate p95. Warmup replies are counted here and
  // their phase stamps are skipped during later stamp alignment.
  const warmupCallsRequested = Math.max(0, Math.min(10, Number.parseInt(process.env.BENCH_DRIVER_WARMUP_CALLS ?? "0", 10) || 0));
  let warmupCallsCompleted = 0, warmupSuccessStamps = 0;
  for (let w = 0; w < warmupCallsRequested; w++) {
    const warmReply = await request("tools/call", { name: tool, arguments: toolArgs });
    if (classifySample(warmReply).outcome === "success") warmupSuccessStamps++;
    warmupCallsCompleted++;
  }

  const samples = [];
  const cpuBefore = process.cpuUsage();
  let successCount = 0, typedErrorCount = 0, malformedCount = 0, okCount = 0;
  const digests = [];
  const digestDistribution = {};
  const errorCodeDistribution = {};
  const frozen = equalityMode === "frozen";
  for (let i = 0; i < count; i++) {
    const started = performance.now();
    const reply = await request("tools/call", { name: tool, arguments: toolArgs });
    const latencyUs = (performance.now() - started) * 1000;
    const cls = classifySample(reply);
    const digest = cls.structured ? sha256Of(normalize(cls.structured, volatileKeys)) : null;
    if (digest) { digests.push(digest); digestDistribution[digest] = (digestDistribution[digest] ?? 0) + 1; }
    if (cls.errorCode) errorCodeDistribution[cls.errorCode] = (errorCodeDistribution[cls.errorCode] ?? 0) + 1;
    const invariantFailures = [];
    let sampleOk = false;
    if (cls.outcome === "success") {
      successCount++;
      if (expectError) { invariantFailures.push("expected typed error but got success"); }
      else { invariantFailures.push(...invariantFailuresFor(op, cls.structured, toolArgs)); sampleOk = invariantFailures.length === 0; }
    } else if (cls.outcome === "typed-error") {
      typedErrorCount++;
      if (expectError) {
        sampleOk = !expectedErrorCode || cls.errorCode === expectedErrorCode;
        if (!sampleOk) invariantFailures.push(`error code ${cls.errorCode} != expected ${expectedErrorCode}`);
      } else { invariantFailures.push(`typed error ${cls.errorCode} in positive workload`); }
    } else {
      malformedCount++;
      invariantFailures.push(cls.detail);
    }
    let frozenMatch = null;
    if (frozen) {
      frozenMatch = !!digest && Array.isArray(expectedDigests) && expectedDigests[i] === digest;
      if (!frozenMatch) invariantFailures.push(`frozen digest mismatch at sample ${i}`);
      if (!frozenMatch) sampleOk = false;
    }
    if (sampleOk) okCount++;
    samples.push({
      latencyUs,
      requestBytes: reply.requestLineBytes ?? null,
      responseBytes: reply.lineBytes ?? null,
      attachUs: i === 0 ? attachUs : null,
      outcome: cls.outcome,
      ok: sampleOk,
      errorCode: cls.errorCode,
      normalizedDigest: digest,
      invariantPass: invariantFailures.length === 0,
      invariantFailures,
    });
  }
  const cpuDelta = process.cpuUsage(cpuBefore);
  const phaseRequested = mode === "vectoripc" && childEnv.TASK_MCP_PHASE_TIMING === "1";
  // stdout and stderr are independent pipes. Wait for stderr drain only
  // AFTER timed calls, so final stamps cannot be silently undercounted.
  if (phaseRequested) await new Promise((resolve) => setTimeout(resolve, 10));
  // Client phase stamps (agent-mcp TASK_MCP_PHASE_TIMING=1, stderr lines):
  // sequential tools/call means stamp order aligns with successful samples.
  const phaseTimings = [];
  for (const line of stderrBuf.split(/\r?\n/)) {
    const m = line.match(/phase_timing method=(\S+) gate_us=(\d+) queue_us=(\d+) send_us=(\d+) recv_us=(\d+) reply_us=(\d+) total_us=(\d+)/);
    if (m && m[1] === op) phaseTimings.push({ gateUs: +m[2], queueUs: +m[3], sendUs: +m[4], recvUs: +m[5], replyUs: +m[6], totalUs: +m[7] });
  }
  let phaseIdx = warmupSuccessStamps;
  for (const s of samples) {
    s.phaseTiming = s.outcome === "success" ? (phaseTimings[phaseIdx++] ?? null) : null;
    s.outsideMcpClientUs = s.phaseTiming && s.phaseTiming.totalUs <= s.latencyUs
      ? s.latencyUs - s.phaseTiming.totalUs : null;
  }
  const medianOf = (vals) => { const v = vals.filter((x) => typeof x === "number").sort((a, b) => a - b); if (!v.length) return null; const mid = Math.floor(v.length / 2); return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2; };
  const phaseTimingMediansUs = phaseTimings.length ? {
    gateUs: medianOf(phaseTimings.map((p) => p.gateUs)), queueUs: medianOf(phaseTimings.map((p) => p.queueUs)),
    sendUs: medianOf(phaseTimings.map((p) => p.sendUs)), recvUs: medianOf(phaseTimings.map((p) => p.recvUs)),
    replyUs: medianOf(phaseTimings.map((p) => p.replyUs)), totalUs: medianOf(phaseTimings.map((p) => p.totalUs)),
  } : null;
  const equalityReasons = [];
  let equal = okCount === count && malformedCount === 0;
  if (phaseRequested && (phaseTimings.length !== successCount + warmupSuccessStamps || successCount !== count ||
      phaseTimings.some(t => { const roundingUs = t.totalUs - t.gateUs - t.queueUs - t.sendUs - t.recvUs - t.replyUs; return roundingUs < 0 || roundingUs > 4; }))) {
    equal = false;
    equalityReasons.push(`phase timing incomplete/incoherent: stamps=${phaseTimings.length} success=${successCount} expected=${count}`);
  }
  if (equalityMode === "normalized" && !(declaredVolatile && declaredVolatile.length > 0)) {
    equal = false;
    equalityReasons.push("normalized equality requires explicit benchVolatileKeys");
  }
  if (frozen && !(Array.isArray(expectedDigests) && expectedDigests.length === count)) {
    equal = false;
    equalityReasons.push("frozen equality requires benchExpectedDigests with count entries");
  }
  const parityClaim = !equal ? "none" : (frozen ? "exact-frozen" : "conformance-only");
  const normalizedHash = samples[0]?.normalizedDigest ?? sha256Of(null);
  const doc = {
    schema: "vectoripc-parity-driver/2",
    mode, op, label: label ?? op, seed: seed ?? "",
    equal, parityClaim, equalityMode, equalityReasons,
    volatileFieldsNormalized: [...volatileKeys].sort(),
    okCount, successCount, typedErrorCount, malformedCount,
    errorCodeDistribution,
    totalCount: count,
    normalizedHash,
    normalizedDigests: digests,
    digestDistribution,
    distinctDigestCount: Object.keys(digestDistribution).length,
    warmupCallsRequested, warmupCallsCompleted,
    phaseTimingCount: samples.filter((s) => s.phaseTiming).length,
    phaseTimingRequested: phaseRequested,
    phaseTimingMediansUs,
    outsideMcpClientMedianUs: medianOf(samples.map(s => s.outsideMcpClientUs)),
    clientCpuUs: cpuDelta.user + cpuDelta.system,
    mcpChildPid: child.pid,
    samples,
  };
  writeFileSync(outPath, JSON.stringify(doc, null, 2) + "\n");
  finish(null);
} catch (e) {
  finish(e);
}
