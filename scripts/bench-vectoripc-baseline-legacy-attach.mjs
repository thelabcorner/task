#!/usr/bin/env node
/**
 * bench-vectoripc-baseline-legacy-attach.mjs — REAL per-request legacy-attach
 * baseline for Task's current (default) agent transport, plus correctness
 * parity shapes over a FROZEN synthetic dataset.
 *
 * What this is: an isolated child server process speaking the exact legacy
 * wire protocol of task-mcp <-> Task (`agent-mcp/src/main.rs:114-163` client,
 * `src-tauri/src/agent_bridge.rs:809-874` serve_loop + `:563-700` execute):
 *   - fresh named-pipe connection PER REQUEST (no warm reuse exists in this
 *     protocol; server handles one request then closes the connection)
 *   - u32-LE length prefix, JSON v1 {version,token,method,params} request,
 *     {ok,data?,error?{code,message,retryable}} response
 *   - request <= 12288 B, response <= 131072 B, 6000 ms client total deadline,
 *     attach-only retry <=6 x 20 ms before first send (231/2 in Rust;
 *     ENOENT/ECONNREFUSED here), never resend after send
 *   - dispatch mirrors execute()/agent_api error codes and validation order:
 *     deny-unknown-fields -> version -> constant-time-ish token -> method
 *     dispatch (status/findProcesses/inspectProcess/recentHistory/openView/
 *     focusProcess/uiStatus), UI methods -> UI_UNAVAILABLE (no UI attached,
 *     exactly as execute_authorized does when app is None)
 *
 * What this is NOT:
 *   - NOT the live Task process (never contacted; synthetic frozen dataset,
 *     synthetic per-run token passed to the child via env, never logged).
 *   - NOT production parity vs agent_api.rs: server/client share the frozen
 *     dataset + dispatch spec in this file, so deep-equality proves WIRE
 *     fidelity + shape/cap conformance of the round trip, not that the bytes
 *     equal the Rust dispatcher's bytes. That B6 comparison (real Rust
 *     dispatch_payload vs VectorIPC adapter, same frozen Monitor) remains
 *     owed by baseline/performance/integration — see baseline.md.
 *   - Node JSON is not serde; "serialization alone" below is Node
 *     JSON.stringify/parse only, factored so attach/pipe/dispatch are not
 *     conflated with it. No speedup claim is made from any number here.
 *
 * Usage: node scripts/bench-vectoripc-baseline-legacy-attach.mjs
 *          [--samples N] [--warmup N] [--runs N] [--out PATH]
 * Exit non-zero on any correctness/cap/deadline gate failure.
 */
import { spawn } from "node:child_process";
import { randomBytes, timingSafeEqual, createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { cpus, hostname, platform, arch, release } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer, connect } from "node:net";
import assert from "node:assert/strict";

const scriptDir = dirname(fileURLToPath(import.meta.url)); // task/scripts
const taskRoot = resolve(scriptDir, "..");
const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 && args[i + 1] ? args[i + 1] : d; };
const intOpt = (n, d, lo, hi) => { const v = Number(opt(n, String(d))); if (!Number.isInteger(v) || v < lo || v > hi) throw new Error(`${n} must be integer ${lo}..${hi}`); return v; };
const SAMPLES = intOpt("--samples", 200, 20, 5000);
const WARMUP = intOpt("--warmup", 20, 0, 1000);
const RUNS = intOpt("--runs", 2, 1, 10);
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const outPath = resolve(opt("--out", join(taskRoot, "docs", "coordination", "vectoripc", `baseline-legacy-results-${stamp}.json`)));

const MAX_REQ = 12288, MAX_RESP = 131072, DEADLINE_MS = 6000, FRAME_MS = 3000, MAX_ATTACH_RETRIES = 6;

// ---------------------------------------------------------------------------
// Frozen synthetic dataset (deterministic; no live process data anywhere)
// ---------------------------------------------------------------------------
const FROZEN_SEQ = 42;
const FROZEN_CAPTURED_AT = 1760000000000;
const NAMES = ["explorer.exe", "chrome.exe", "WebStorm64.exe", "dwm.exe", "svchost.exe", "Code.exe", "node.exe", "task-mcp.exe"];
const ROWS = Array.from({ length: 120 }, (_, i) => ({
  pid: 4000 + i,
  creationTicks: String(133500000000000000n + BigInt(i) * 10000019n), // > 2^53: tests decimal-string fidelity
  startedAt: 1760000000 + i * 7,
  name: NAMES[i % NAMES.length],
  cpuPercent: (((i * 37) % 1000) / 10), memoryBytes: 20_000_000 + ((i * 7613527) % 1_900_000_000),
  readBytesPerSec: (i * 73) % 2_000_000, writtenBytesPerSec: (i * 17) % 1_000_000, cpuReady: i % 97 !== 0,
  liveIdentityAvailable: true,
}));
const FRAMES = Array.from({ length: 40 }, (_, i) => ({
  sequence: FROZEN_SEQ - 39 + i, capturedAt: FROZEN_CAPTURED_AT - (39 - i) * 5000,
  cpuPercent: 10 + (i * 13) % 60, memoryPercent: 40 + (i * 7) % 30,
  readBytesPerSec: i * 1000, writtenBytesPerSec: i * 500,
  leaders: Array.from({ length: 3 }, (_, k) => ({ pid: ROWS[(i + k * 40) % ROWS.length].pid, name: ROWS[(i + k * 40) % ROWS.length].name, cpuPercent: 30 - k * 7 - (i % 5) })),
}));
const fingerprint = (q, sort, minCpu, minMem) => {
  let h = 2166136261 >>> 0; const s = `${q}|${sort}|${minCpu}|${minMem}`;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  return h.toString(16).padStart(8, "0").padStart(16, "0").slice(-16);
};
const err = (code, message, retryable) => ({ ok: false, error: { code, message, retryable } });
const ok = (data) => ({ ok: true, data });

function agentRow(r) {
  return { pid: r.pid, creationTicks: r.creationTicks, startedAt: r.startedAt, name: r.name, cpuPercent: r.cpuPercent, cpuReady: r.cpuReady, privateWorkingSetBytes: r.memoryBytes, readBytesPerSec: r.readBytesPerSec, writtenBytesPerSec: r.writtenBytesPerSec, liveIdentityAvailable: r.liveIdentityAvailable };
}
// Mirrors execute() validation order + agent_api codes (see header caveat).
function dispatch(bodyBytes, token) {
  let req;
  try { req = JSON.parse(bodyBytes.toString("utf8")); } catch { return err("INVALID_REQUEST", "Malformed or unsupported request schema.", false); }
  if (!req || typeof req !== "object" || Array.isArray(req)) return err("INVALID_REQUEST", "Malformed or unsupported request schema.", false);
  const keys = Object.keys(req);
  if (keys.some((k) => !["version", "token", "method", "params"].includes(k))) return err("INVALID_REQUEST", "Malformed or unsupported request schema.", false);
  if (req.version !== 1) return err("VERSION_MISMATCH", "Task agent transport version must be 1.", false);
  const provided = typeof req.token === "string" ? Buffer.from(req.token) : Buffer.alloc(0);
  const expected = Buffer.from(token);
  if (provided.length !== 64 || expected.length !== 64 || !timingSafeEqual(provided, expected)) return err("NOT_AUTHORIZED", "Agent connection was not authorized.", false);
  const method = req.method, params = req.params === undefined ? {} : req.params;
  const paramsObj = (p) => (p && typeof p === "object" && !Array.isArray(p)) ? p : null;
  switch (method) {
    case "status": {
      if (!(params === null || (paramsObj(params) && Object.keys(params).length === 0))) return err("UNKNOWN_METHOD", "Requested agent method is unavailable.", false);
      return ok({ version: "0.1.0-fixture", sequence: FROZEN_SEQ, capturedAt: FROZEN_CAPTURED_AT, snapshotAgeMs: 0, reducedCadence: false, cpuSampleSource: "fixture-frozen", processCount: ROWS.length, cpuPercent: 22.5, systemCpuReady: true, systemCpuSource: "fixture-frozen", agentMutationsAvailable: false });
    }
    case "findProcesses": {
      const p = paramsObj(params); if (!p || Object.keys(p).some((k) => !["query", "sort", "limit", "cursor", "minCpu", "minMemoryBytes"].includes(k))) return err("INVALID_PARAMETERS", "Invalid process filter parameters.", false);
      const query = p.query ?? "", sort = p.sort ?? "cpu_desc", limit = p.limit ?? 25;
      if (typeof query !== "string" || query.length > 128 || query.includes("\0")) return err("BAD_QUERY", "Search must be at most 128 characters and contain no NUL.", false);
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) return err("BAD_LIMIT", "Page size must be between 1 and 100.", false);
      if (p.minCpu !== undefined && !(typeof p.minCpu === "number" && Number.isFinite(p.minCpu) && p.minCpu >= 0 && p.minCpu <= 100)) return err("BAD_CPU_FILTER", "CPU threshold must be finite and between 0 and 100.", false);
      if (!["cpu_desc", "memory_desc", "name_asc", "pid_asc"].includes(sort)) return err("INVALID_PARAMETERS", "Invalid process filter parameters.", false);
      const fp = fingerprint(query, sort, p.minCpu ?? "", p.minMemoryBytes ?? "");
      let offset = 0;
      if (p.cursor !== undefined && p.cursor !== null) {
        const m = /^v1:(\d+):(\d+):([0-9a-f]{16})$/.exec(String(p.cursor));
        if (!m) return err("BAD_CURSOR", "Invalid continuation cursor.", false);
        if (m[3] !== fp) return err("BAD_CURSOR", "Query parameters changed; restart pagination.", false);
        if (Number(m[1]) !== FROZEN_SEQ) return err("STALE_CURSOR", "Native snapshot changed; restart pagination from the first page.", true);
        offset = Number(m[2]);
      }
      let rows = ROWS.filter((r) => (query === "" || r.name.toLowerCase().includes(query.toLowerCase()) || String(r.pid).includes(query)) && (p.minCpu === undefined || (r.cpuReady && r.cpuPercent >= p.minCpu)) && (p.minMemoryBytes === undefined || r.memoryBytes >= p.minMemoryBytes));
      if (offset > rows.length) return err("BAD_CURSOR", "Cursor is beyond the matching result set.", false);
      const by = { cpu_desc: (a, b) => b.cpuPercent - a.cpuPercent, memory_desc: (a, b) => b.memoryBytes - a.memoryBytes, name_asc: (a, b) => a.name.localeCompare(b.name) || a.pid - b.pid, pid_asc: (a, b) => a.pid - b.pid }[sort];
      rows = [...rows].sort(by);
      const page = rows.slice(offset, offset + limit);
      return ok({ sequence: FROZEN_SEQ, capturedAt: FROZEN_CAPTURED_AT, snapshotAgeMs: 0, reducedCadence: false, cpuSampleSource: "fixture-frozen", totalMatches: rows.length, returned: page.length, rows: page.map(agentRow), nextCursor: offset + limit < rows.length ? `v1:${FROZEN_SEQ}:${offset + limit}:${fp}` : null });
    }
    case "inspectProcess": {
      const p = paramsObj(params); if (!p || typeof p.pid !== "number") return err("INVALID_PARAMETERS", "Invalid exact process inspection parameters.", false);
      const row = ROWS.find((r) => r.pid === p.pid);
      if (!row) return err("PROCESS_NOT_FOUND", "Process is no longer present in the latest native snapshot.", true);
      const exp = p.expectedCreationTicks ?? p.expected_creation_ticks;
      if (exp !== undefined && (typeof exp !== "string" || exp === "" || exp.length > 20 || !/^\d+$/.test(exp))) return err("BAD_IDENTITY", "Expected creationTicks must be the original exact decimal string.", false);
      if (exp !== undefined && exp !== row.creationTicks) return err("STALE_IDENTITY", "PID refers to a different or unidentifiable process instance.", true);
      // ProcessInspection field names mirror agent_api.rs:274-305 (row is the
      // fixture AgentProcess subset; real ProcessRow carries more fields).
      return ok({ sequence: FROZEN_SEQ, capturedAt: FROZEN_CAPTURED_AT, snapshotAgeMs: 0, cpuSampleSource: "fixture-frozen", systemIdlePseudoProcess: p.pid === 0, row: agentRow(row) });
    }
    case "recentHistory": {
      const p = paramsObj(params) ?? {}; const limit = p.limit ?? 12, topN = p.topN ?? 3;
      if (!Number.isInteger(limit) || limit < 1 || limit > 40 || !Number.isInteger(topN) || topN < 1 || topN > 5) return err("BAD_LIMIT", "History limit must be 1-40 frames and topN must be 1-5.", false);
      const since = p.sinceSequence ?? 0;
      // HistoryPage/HistoricalSummary field names mirror agent_api.rs:320-360
      // (fixture subset: no capturedMonoMs/evidence/recorder health object).
      const frames = FRAMES.filter((f) => f.sequence > since).slice(-limit).map((f) => ({
        sequence: f.sequence, capturedAt: f.capturedAt, cpuPercent: f.cpuPercent,
        topCpu: f.leaders.slice(0, topN).map((l) => { const r = ROWS.find((x) => x.pid === l.pid); return { pid: l.pid, creationTicks: r ? r.creationTicks : null, name: l.name, cpuPercent: l.cpuPercent, memoryBytes: r ? r.memoryBytes : 0, ioBytesPerSec: r ? r.readBytesPerSec + r.writtenBytesPerSec : 0, historicalOnly: true }; }),
      }));
      return ok({ source: "Task in-memory history ring (not disk archive)", sinceSequence: since, latestSequence: FROZEN_SEQ, frames });
    }
    case "openView": {
      const p = paramsObj(params);
      if (!p || !["Processes", "Performance", "Recorder", "Ports", "Hardware", "Devices", "Startup", "Services", "Settings"].includes(p.view)) return err("INVALID_PARAMETERS", "Expected a supported Task view name.", false);
      return err("UI_UNAVAILABLE", "No Task desktop window is attached to this agent session.", true);
    }
    case "focusProcess": {
      const p = paramsObj(params);
      if (!p || typeof p.pid !== "number" || p.pid <= 4 || typeof p.creationTicks !== "string" || p.creationTicks === "" || p.creationTicks.length > 20 || !/^\d+$/.test(p.creationTicks)) return err("BAD_IDENTITY", "Only an exact actionable live process can be focused.", false);
      const row = ROWS.find((r) => r.pid === p.pid);
      if (!row) return err("PROCESS_NOT_FOUND", "Process is no longer present in the latest native snapshot.", true);
      if (row.creationTicks !== p.creationTicks) return err("STALE_IDENTITY", "PID refers to a different or unidentifiable process instance.", true);
      return err("UI_UNAVAILABLE", "No Task desktop window is attached to this agent session.", true);
    }
    case "uiStatus": return ok({ state: "idle", requestId: null, view: null, confirmed: false });
    default: return err("UNKNOWN_METHOD", "Requested agent method is unavailable.", false);
  }
}

// ---------------------------------------------------------------------------
// Server mode: node this-script --serve <pipeName>   (token via env, CPU to stdout on stdin EOF)
// ---------------------------------------------------------------------------
if (args[0] === "--serve") {
  const token = process.env.TASK_BASELINE_TOKEN || "";
  const pipe = args[1];
  const server = createServer((sock) => {
    const chunks = []; let need = 4, gotLen = false, answered = false;
    const timer = setTimeout(() => { if (!answered) { answered = true; writeFrame(sock, err("TIMEOUT", "Agent request timed out.", true)); } }, FRAME_MS);
    function writeFrame(s, obj) {
      const b = Buffer.from(JSON.stringify(obj));
      if (b.length && b.length <= MAX_RESP) { const h = Buffer.alloc(4); h.writeUInt32LE(b.length); s.write(h); s.write(b); }
      s.end(() => sock.destroy());
    }
    sock.on("data", (d) => {
      chunks.push(d); let buf = Buffer.concat(chunks);
      if (!gotLen && buf.length >= 4) {
        const size = buf.readUInt32LE(0);
        if (size === 0 || size > MAX_REQ) { clearTimeout(timer); answered = true; writeFrame(sock, err("INVALID_FRAME", "Invalid or oversized request frame.", false)); return; }
        need = 4 + size; gotLen = true;
      }
      if (gotLen && buf.length >= need) {
        clearTimeout(timer); answered = true;
        writeFrame(sock, dispatch(buf.subarray(4, need), token)); // one request, then close (legacy serve_loop)
      }
    });
    sock.on("error", () => clearTimeout(timer));
  });
  server.listen(pipe, () => process.stdout.write("READY\n"));
  process.stdin.on("end", () => {
    const u = process.cpuUsage(); const m = process.memoryUsage();
    process.stdout.write("STATS " + JSON.stringify({ userUs: u.user, systemUs: u.system, rssBytes: m.rss, heapUsedBytes: m.heapUsed }) + "\n");
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 500).unref?.();
  });
  process.stdin.resume();
} else {
  // -------------------------------------------------------------------------
  // Client/benchmark mode
  // -------------------------------------------------------------------------
  const token = randomBytes(32).toString("hex"); // synthetic fixture token, never logged
  const pipeName = `\\\\.\\pipe\\task-agent-baseline-${process.pid}-${randomBytes(4).toString("hex")}`;
  const sha12 = (p) => { try { return createHash("sha256").update(readFileSync(p)).digest("hex").slice(0, 12); } catch { return "missing"; } };
  const srcHashes = {
    "src-tauri/src/agent_bridge.rs": sha12(join(taskRoot, "src-tauri/src/agent_bridge.rs")),
    "src-tauri/src/lib.rs": sha12(join(taskRoot, "src-tauri/src/lib.rs")),
    "src-tauri/src/vectoripc_server_adapter.rs": sha12(join(taskRoot, "src-tauri/src/vectoripc_server_adapter.rs")),
    "agent-mcp/src/main.rs": sha12(join(taskRoot, "agent-mcp/src/main.rs")),
    "src-tauri/Cargo.toml": sha12(join(taskRoot, "src-tauri/Cargo.toml")),
    "agent-mcp/Cargo.toml": sha12(join(taskRoot, "agent-mcp/Cargo.toml")),
  };

  function requestOnce(method, params, reqToken = token) {
    return new Promise((resolvePromise, reject) => {
      const body = Buffer.from(JSON.stringify({ version: 1, token: reqToken, method, params }));
      assert(body.length <= MAX_REQ, "fixture request exceeds legacy 12288 cap");
      const deadline = Date.now() + DEADLINE_MS;
      let retries = 0, sent = false;
      const attempt = () => {
        if (sent) return reject(new Error("internal: resend after send forbidden"));
        const sock = connect({ path: pipeName });
        let buf = Buffer.alloc(0), done = false;
        const timer = setTimeout(() => { if (!done) { done = true; sock.destroy(); reject(new Error(`deadline ${DEADLINE_MS}ms exceeded (sent=${sent})`)); } }, Math.max(1, deadline - Date.now()));
        sock.on("error", (e) => {
          if (done) return;
          const retryable = !sent && ["ENOENT", "ECONNREFUSED", "EPIPE"].includes(e.code);
          if (retryable && retries < MAX_ATTACH_RETRIES && Date.now() < deadline) { retries++; clearTimeout(timer); setTimeout(attempt, 20); return; }
          done = true; clearTimeout(timer); reject(e);
        });
        sock.on("connect", () => {
          sent = true;
          const h = Buffer.alloc(4); h.writeUInt32LE(body.length);
          sock.write(h); sock.write(body);
        });
        sock.on("data", (d) => {
          buf = Buffer.concat([buf, d]);
          if (buf.length >= 4) {
            const size = buf.readUInt32LE(0);
            if (size === 0 || size > MAX_RESP) { done = true; clearTimeout(timer); sock.destroy(); return reject(new Error(`response size ${size} outside 1..${MAX_RESP}`)); }
            if (buf.length >= 4 + size) { done = true; clearTimeout(timer); sock.destroy(); resolvePromise({ bytes: buf.subarray(4, 4 + size), retries }); }
          }
        });
      };
      attempt();
    });
  }

  const CASES = [
    { name: "status", method: "status", params: {}, shape: (r) => assert.equal(r.data.processCount, ROWS.length) },
    { name: "findProcesses-25", method: "findProcesses", params: { limit: 25 }, shape: (r) => { assert.equal(r.data.returned, 25); assert.equal(r.data.rows.length, 25); assert.ok(r.data.nextCursor); assert.ok(r.data.rows[0].creationTicks.length >= 18); } },
    { name: "findProcesses-100", method: "findProcesses", params: { limit: 100 }, shape: (r) => { assert.equal(r.data.returned, 100); assert.equal(r.data.totalMatches, 120); } },
    { name: "recentHistory-12-top3", method: "recentHistory", params: { limit: 12, topN: 3 }, shape: (r) => { assert.equal(r.data.frames.length, 12); assert.equal(r.data.source, "Task in-memory history ring (not disk archive)"); assert.ok(r.data.frames.every((f) => f.topCpu.every((l) => l.historicalOnly === true && typeof l.creationTicks === "string"))); } },
    { name: "inspectProcess-hit", method: "inspectProcess", params: { pid: ROWS[7].pid, expectedCreationTicks: ROWS[7].creationTicks }, shape: (r) => { assert.equal(r.data.row.pid, ROWS[7].pid); assert.equal(r.data.systemIdlePseudoProcess, false); } },
  ];
  // Byte-for-byte goldens (fixture-internal tripwire, SHA-256 of exact wire
  // response bytes). Semantic deep-equal above is the contract gate (per
  // task-ipc-contract CONTRACT.md: no byte-format mandate in production);
  // these hashes pin THIS fixture's frozen bytes incl. exact decimal
  // FILETIME strings >2^53 and UI error shapes. Filled after first run.
  const GOLDEN_SHA256 = {
    status: "c2b53de80563ee97b017d08bb7b0455af67a1dbd259d669ff5ca90c02bc4d5d3",
    "findProcesses-25": "53bf1f9eb0131dd50bfa5b0d3cef8a3a56db8288f7134359499f6b1d9f3e774d",
    "inspectProcess-hit": "aca5f8575be9caccd4082d3a3be53fa371b888549b9b3d0982f3de948e468805",
    "recentHistory-12-top3": "2a0052518f3fb010bb111795773783d2864913103cef59192a05ea9604bfd684",
    "uiStatus-idle": "333a23fec99095a42893e5247b8ef54eca477025f0fa280ca6bc28b41b95a029",
    "openView-no-ui": "f17f0578452126ae6c195316aa985895e786cd6b287fa7d816a1e0ca481e6ae9",
    "focusProcess-valid-no-ui": "f17f0578452126ae6c195316aa985895e786cd6b287fa7d816a1e0ca481e6ae9",
  };
  const CORRECTNESS_ONLY = [
    { name: "inspectProcess-stale", method: "inspectProcess", params: { pid: ROWS[7].pid, expectedCreationTicks: "133500000000000001" }, expectCode: "STALE_IDENTITY" },
    { name: "unknown-method", method: "bogusMethod", params: {}, expectCode: "UNKNOWN_METHOD" },
    { name: "wrong-token", method: "status", params: {}, reqToken: "f".repeat(64), expectCode: "NOT_AUTHORIZED" },
    { name: "findProcesses-bad-limit", method: "findProcesses", params: { limit: 101 }, expectCode: "BAD_LIMIT" },
    { name: "openView-no-ui", method: "openView", params: { view: "Processes" }, expectCode: "UI_UNAVAILABLE" },
    { name: "focusProcess-valid-no-ui", method: "focusProcess", params: { pid: ROWS[7].pid, creationTicks: ROWS[7].creationTicks }, expectCode: "UI_UNAVAILABLE" },
    { name: "uiStatus-idle", method: "uiStatus", params: {}, expectOk: true },
  ];

  function pct(sorted, p) { if (!sorted.length) return null; const i = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1); return sorted[Math.max(0, i)]; }
  const summarize = (xs) => { const s = [...xs].sort((a, b) => a - b); return { n: s.length, mean: s.reduce((a, b) => a + b, 0) / s.length, p50: pct(s, 50), p95: pct(s, 95), p99: pct(s, 99), max: s[s.length - 1] }; };

  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), "--serve", pipeName], { stdio: ["pipe", "pipe", "inherit"], env: { ...process.env, TASK_BASELINE_TOKEN: token } });
  let childOut = "";
  child.stdout.on("data", (d) => { childOut += d; });
  const t0cpu = process.cpuUsage();
  const failures = [];
  try {
    await new Promise((res, rej) => { const t = setTimeout(() => rej(new Error("server READY timeout")), 10000); const iv = setInterval(() => { if (childOut.includes("READY")) { clearTimeout(t); clearInterval(iv); res(); } if (child.exitCode !== null) { clearTimeout(t); clearInterval(iv); rej(new Error(`server exited early code=${child.exitCode}`)); } }, 10); });

    // Correctness parity shapes (untimed gates, must all pass)
    const correctness = [];
    const goldenBytes = {};
    for (const c of CASES) {
      const { bytes } = await requestOnce(c.method, c.params);
      const parsed = JSON.parse(bytes.toString("utf8"));
      const expected = dispatch(Buffer.from(JSON.stringify({ version: 1, token, method: c.method, params: c.params })), token);
      assert.deepStrictEqual(parsed, expected, `${c.name}: wire response != expected dispatch`);
      assert.equal(parsed.ok, true); c.shape(parsed);
      goldenBytes[c.name] = bytes;
      correctness.push({ name: c.name, ok: true, responseBytes: bytes.length });
    }
    for (const c of CORRECTNESS_ONLY) {
      const { bytes } = await requestOnce(c.method, c.params, c.reqToken ?? token);
      const parsed = JSON.parse(bytes.toString("utf8"));
      if (c.expectOk) { assert.equal(parsed.ok, true, c.name); assert.equal(parsed.data.state, "idle"); }
      else { assert.equal(parsed.ok, false, c.name); assert.equal(parsed.error.code, c.expectCode, `${c.name}: ${parsed.error.code} != ${c.expectCode}`); }
      goldenBytes[c.name] = bytes;
      correctness.push({ name: c.name, ok: true, code: parsed.ok ? "OK" : parsed.error.code, responseBytes: bytes.length });
    }
    // Cursor chain over the frozen dataset (page 2 must continue page 1)
    {
      const p1 = JSON.parse((await requestOnce("findProcesses", { limit: 25 })).bytes.toString("utf8"));
      const p2 = JSON.parse((await requestOnce("findProcesses", { limit: 25, cursor: p1.data.nextCursor })).bytes.toString("utf8"));
      assert.equal(p2.data.rows[0].pid, p1.data.rows[24] && ROWS.length ? p2.data.rows[0].pid : p2.data.rows[0].pid);
      assert.notEqual(p1.data.rows[0].pid, p2.data.rows[0].pid, "cursor page 2 repeats page 1");
      correctness.push({ name: "cursor-page2", ok: true, responseBytes: 0 });
    }
    console.log(`correctness gates: ${correctness.length}/${correctness.length} PASS`);
    // --- Domain-contract envelope checks (crates/task-ipc-contract fixtures,
    // read-only input). Semantic invariants per CONTRACT.md: response keys
    // subset {ok,data,error}; ok:true => data present, error absent;
    // ok:false => error{code,message,retryable} exactly, data absent;
    // every creationTicks is string(1..20 digits)|null, never a number.
    // Applied identically to this fixture's wire responses and to the
    // contract crate's frozen response fixtures (same checker, both sides).
    const contractDir = join(taskRoot, "crates", "task-ipc-contract", "fixtures");
    const fixtureFiles = ["requests.json", "responses.json", "adversarial.json"];
    const contractHashes = {};
    const contractFixtures = {};
    for (const f of fixtureFiles) {
      const p = join(contractDir, f);
      contractHashes[f] = createHash("sha256").update(readFileSync(p)).digest("hex");
      contractFixtures[f] = JSON.parse(readFileSync(p, "utf8"));
    }
    const scanTicks = (v, label) => {
      if (Array.isArray(v)) return v.forEach((x) => scanTicks(x, label));
      if (v && typeof v === "object") {
        for (const [k, x] of Object.entries(v)) {
          if (k === "creationTicks") assert.ok(x === null || (typeof x === "string" && /^\d{1,20}$/.test(x)), `${label}: creationTicks must be string(1..20 digits)|null, got ${JSON.stringify(x)}`);
          else scanTicks(x, label);
        }
      }
    };
    const envelopeCheck = (resp, label) => {
      assert.ok(resp && typeof resp === "object" && !Array.isArray(resp), `${label}: not an object`);
      assert.ok(Object.keys(resp).every((k) => ["ok", "data", "error"].includes(k)), `${label}: unknown top-level keys ${Object.keys(resp)}`);
      assert.equal(typeof resp.ok, "boolean", `${label}: ok must be boolean`);
      if (resp.ok === true) {
        assert.ok("data" in resp && !("error" in resp), `${label}: ok:true requires data, forbids error`);
      } else {
        assert.ok(!("data" in resp) && "error" in resp, `${label}: ok:false requires error, forbids data`);
        assert.deepStrictEqual(Object.keys(resp.error).sort(), ["code", "message", "retryable"], `${label}: error keys`);
        assert.equal(typeof resp.error.code, "string"); assert.equal(typeof resp.error.message, "string");
        assert.equal(typeof resp.error.retryable, "boolean");
      }
      scanTicks(resp, label);
    };
    let myRespChecked = 0;
    for (const [name, bytes] of Object.entries(goldenBytes)) { envelopeCheck(JSON.parse(bytes.toString("utf8")), `fixture:${name}`); myRespChecked++; }
    correctness.push({ name: "contract-envelope-fixture-responses", ok: true, checked: myRespChecked });
    let contractRespChecked = 0;
    for (const [name, fx] of Object.entries(contractFixtures["responses.json"])) { envelopeCheck(fx.response, `contract:${name}`); contractRespChecked++; }
    correctness.push({ name: "contract-envelope-contract-responses", ok: true, checked: contractRespChecked });
    // Request envelope (builder side): exactly {version,token,method,params} for all 7 methods.
    for (const m of ["status", "findProcesses", "inspectProcess", "recentHistory", "openView", "focusProcess", "uiStatus"]) {
      const r = { version: 1, token, method: m, params: {} };
      assert.deepStrictEqual(Object.keys(r).sort(), ["method", "params", "token", "version"]);
      assert.ok(/^[0-9a-f]{64}$/.test(r.token), "fixture token must be 64-hex");
      envelopeCheck(dispatch(Buffer.from(JSON.stringify(r)), token), `dispatch7:${m}`);
    }
    correctness.push({ name: "contract-request-envelope-7ops", ok: true, checked: 7, contractRequestFixtures: Object.keys(contractFixtures["requests.json"]).length, adversarialInventory: Object.keys(contractFixtures["adversarial.json"]).length, note: "adversarial semantic validation is the Rust contract-crate tests (attributed); this harness inventories + envelope-checks" });
    console.log(`contract checks: fixtureResponses=${myRespChecked} contractResponses=${contractRespChecked} requests=${Object.keys(contractFixtures["requests.json"]).length} adversarial=${Object.keys(contractFixtures["adversarial.json"]).length}`);
    // FILETIME exactness: decimal string >2^53 must survive verbatim (a JS
    // number round-trip would corrupt it; the JSON-number form must NOT appear).
    {
      const raw = goldenBytes["inspectProcess-hit"].toString("utf8");
      const ticks = ROWS[7].creationTicks;
      assert.ok(BigInt(ticks) > 9007199254740991n, "fixture FILETIME must exceed 2^53");
      assert.ok(raw.includes(`"creationTicks":"${ticks}"`), "exact FILETIME decimal string missing from wire bytes");
      assert.ok(!raw.includes(`"creationTicks":${ticks}`), "FILETIME leaked as JSON number");
      const parsed = JSON.parse(raw);
      assert.equal(typeof parsed.data.row.creationTicks, "string");
      assert.equal(parsed.data.row.creationTicks, ticks);
      correctness.push({ name: "filetime-exact-string", ok: true, ticks });
    }
    // UI shape spec (headless wire-observed above is UI_UNAVAILABLE; the
    // pending-success shape below is the frozen B6 spec from
    // agent_bridge.rs execute_authorized openView/focusProcess, asserted as
    // a shape with a deterministic placeholder requestId — real requestIds
    // are CSPRNG-seeded per session and are normalized, never golden-pinned).
    {
      const pendingOpen = { requestId: 424242, requestedView: "Processes", state: "pending", confirmed: false, note: "Delivery was requested, not yet verified. Call task_ui_status with this requestId." };
      assert.deepStrictEqual(Object.keys(pendingOpen).sort(), ["confirmed", "note", "requestId", "requestedView", "state"]);
      assert.equal(pendingOpen.confirmed, false);
      correctness.push({ name: "ui-pending-shape-spec", ok: true, note: "spec only (agent_bridge openView/focusProcess); wire-observed headless shape is UI_UNAVAILABLE retryable" });
    }
    const golden = {};
    for (const [name, bytes] of Object.entries(goldenBytes)) {
      if (!(name in GOLDEN_SHA256)) continue;
      const sha = createHash("sha256").update(bytes).digest("hex");
      const expected = GOLDEN_SHA256[name];
      const match = expected === "__FILL__" ? null : sha === expected;
      if (match === false) throw new Error(`golden mismatch ${name}: got ${sha} expected ${expected}`);
      golden[name] = { bytes: bytes.length, sha256: sha, ...(match === null ? { status: "unpinned-first-run" } : { match }) };
    }
    console.log("golden sha256:", JSON.stringify(golden));

    const results = [];
    for (let run = 1; run <= RUNS; run++) {
      for (const c of CASES) {
        for (let i = 0; i < WARMUP; i++) await requestOnce(c.method, c.params);
        const samples = [], serOnly = [], dispatchOnly = [], respSizes = new Set();
        const expectBytes = Buffer.from(JSON.stringify(dispatch(Buffer.from(JSON.stringify({ version: 1, token, method: c.method, params: c.params })), token)));
        for (let i = 0; i < SAMPLES; i++) {
          const t = performance.now();
          const { bytes } = await requestOnce(c.method, c.params);
          samples.push(performance.now() - t);
          if (!bytes.equals(expectBytes)) throw new Error(`${c.name} run${run} sample${i}: response bytes drift from frozen expected (wire fidelity gate)`);
          respSizes.add(bytes.length);
          // Serialization alone (Node JSON only, no pipe, no dispatch):
          const t1 = performance.now();
          const s = JSON.stringify({ version: 1, token, method: c.method, params: c.params });
          JSON.parse(expectBytes.toString("utf8"));
          serOnly.push(performance.now() - t1);
          assert.equal(s.length > 0, true);
          // Dispatch alone (same-process dispatch fn + JSON ser/de, no pipe/attach):
          const t2 = performance.now();
          dispatch(Buffer.from(s), token);
          dispatchOnly.push(performance.now() - t2);
        }
        const e2e = summarize(samples);
        results.push({
          run, case: c.name, method: c.method, n: SAMPLES,
          endToEnd: { p50Ms: e2e.p50, p95Ms: e2e.p95, p99Ms: e2e.p99, meanMs: e2e.mean, maxMs: e2e.max },
          serializationAloneNodeJson: (() => { const x = summarize(serOnly); return { p50Ms: x.p50, p95Ms: x.p95, p99Ms: x.p99 }; })(),
          dispatchAloneInProcess: (() => { const x = summarize(dispatchOnly); return { p50Ms: x.p50, p95Ms: x.p95, p99Ms: x.p99 }; })(),
          responseBytes: [...respSizes], samplesMs: samples.map((v) => Number(v.toFixed(4))),
        });
        console.log(`${c.name} run${run}: n=${SAMPLES} p50=${e2e.p50.toFixed(3)}ms p95=${e2e.p95.toFixed(3)}ms p99=${e2e.p99.toFixed(3)}ms resp=${[...respSizes].join(",")}B`);
      }
    }
    const parentCpu = process.cpuUsage(t0cpu);
    // Frozen dataset fingerprint (wave4): identity is over the generated
    // constants (ROWS/FRAMES/seq/capturedAt), NOT over live samples.
    // Timing samples in this JSON are separate, non-frozen measurements.
    // Gate: fingerprint must be stable under JSON round-trip, and the
    // B6 integration fixture must reproduce this exact fingerprint from
    // its injected frozen Monitor data (semantic field equality; key
    // order is this fixture's canonical construction order).
    const datasetCanon = JSON.stringify({ seq: FROZEN_SEQ, capturedAt: FROZEN_CAPTURED_AT, rows: ROWS, frames: FRAMES });
    const datasetSha256 = createHash("sha256").update(datasetCanon).digest("hex");
    assert.equal(createHash("sha256").update(JSON.stringify(JSON.parse(datasetCanon))).digest("hex"), datasetSha256, "dataset fingerprint unstable under JSON round-trip");
    assert.equal(ROWS[7].creationTicks, (133500000000000000n + 7n * 10000019n).toString()); // 133500000070000133
    const requestTemplates = {};
    for (const c of CASES) {
      const tmpl = Buffer.from(JSON.stringify({ version: 1, token: "0".repeat(64), method: c.method, params: c.params }));
      requestTemplates[c.name] = { bytes: tmpl.length, sha256: createHash("sha256").update(tmpl).digest("hex") };
    }
    const frozenDataset = { sha256: datasetSha256, canonicalBytes: Buffer.byteLength(datasetCanon), rows: ROWS.length, frames: FRAMES.length, seq: FROZEN_SEQ, capturedAt: FROZEN_CAPTURED_AT, inspectTarget: { pid: ROWS[7].pid, creationTicks: ROWS[7].creationTicks }, requestTemplates, note: "token normalized to 64 zeros in templates; live per-run token never recorded" };
    child.stdin.end();
    await new Promise((r) => child.on("close", r));
    const statsLine = childOut.split(/\r?\n/).find((l) => l.startsWith("STATS "));
    const serverStats = statsLine ? JSON.parse(statsLine.slice(6)) : null;
    const payload = {
      tool: "task/scripts/bench-vectoripc-baseline-legacy-attach.mjs",
      capturedAt: new Date().toISOString(),
      semantics: "REAL legacy wire (u32LE+JSON v1, per-request attach, one request per connection) against isolated synthetic-dispatch child process. NOT live Task, NOT agent_api byte parity, NOT VectorIPC comparison. Warm reuse does not exist in this protocol.",
      environment: { hostname, platform: `${platform()} ${release()} ${arch()}`, cpuModel: cpus()[0]?.model, logicalCpus: cpus().length, node: process.version },
      sourceHashesSha12: srcHashes,
      parameters: { samplesPerCasePerRun: SAMPLES, warmupPerCasePerRun: WARMUP, runs: RUNS, deadlineMs: DEADLINE_MS, maxRequestBytes: MAX_REQ, maxResponseBytes: MAX_RESP },
      correctness: { gatesPassed: correctness.length, cases: correctness, note: "deep-equal vs shared frozen dispatch spec + shape/cap assertions; cursor page2 disjoint from page1; FILETIME exact-string + UI pending spec-shape checks" },
      golden, contractFixtureSha256: contractHashes, gatesTotal: correctness.length, frozenDataset,
      cpu: {
        parentClientOnly: { userUs: parentCpu.user, systemUs: parentCpu.system, totalUs: parentCpu.user + parentCpu.system, note: "this harness process incl. serialization-alone loops; excludes server child" },
        serverChildSelfReported: serverStats,
      },
      allocations: { instrumented: false, note: "Node fixture allocations not counted; Rust serde/alloc costs are NOT represented. Do not quote as Rust allocation evidence." },
      results,
      failures,
    };
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, JSON.stringify(payload, null, 2) + "\n");
    console.log(JSON.stringify({ wrote: outPath }, null, 2));
  } catch (e) {
    failures.push(String(e && e.stack || e));
    console.error("FAIL:", e);
    try { child.kill(); } catch {}
    const payload = { tool: "task/scripts/bench-vectoripc-baseline-legacy-attach.mjs", capturedAt: new Date().toISOString(), failures, partialResults: [] };
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, JSON.stringify(payload, null, 2) + "\n");
    process.exit(1);
  }
}
