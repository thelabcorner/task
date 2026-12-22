// Real engaged-channel idle proof for Task x VectorIPC B6.
// Owns one MCP stdio child and periodically calls the production Task
// status tool. The native worker remains alive across the 30s engaged
// idle timeout because real authenticated requests refresh the session.
// NO synthetic pipe traffic, artificial sleep-only qualification or
// changing the Task sampler, credentials, or transport implementation.
//
// node bench-vectoripc-engaged-hold.mjs <legacy|vectoripc> <endpoint>
//   <legacyPipe> <proofFile> <intervalMs>
//
// Proof contains status/count/timing/PIDs only. Never publish the session
// token or pipe path; the benchmark harness passes them through child env.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { writeFileSync, renameSync, unlinkSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const [mode, endpoint, legacyPipe, proofPath, intervalArg] = process.argv.slice(2);
const intervalMs = Number(intervalArg ?? 5000);
if (!["legacy", "vectoripc"].includes(mode) || !proofPath ||
    !Number.isInteger(intervalMs) || intervalMs < 250 || intervalMs > 20000) {
  console.error("engaged hold: usage <legacy|vectoripc> <endpoint> <legacyPipe> <proofFile> <intervalMs 250..20000>");
  process.exit(2);
}
if (mode === "legacy" && !legacyPipe) {
  console.error("engaged hold: legacy pipe is required");
  process.exit(2);
}
const resolvedProof = resolve(proofPath);
const nonce = randomUUID();
const exe = process.env.BENCH_MCP_EXE ??
  resolve(dirname(fileURLToPath(import.meta.url)), "../agent-mcp/target/debug/task-mcp.exe");
const env = { ...process.env, TASK_MCP_TRANSPORT: mode };
delete env.TASK_MCP_PIPE;
delete env.TASK_MCP_VIPC_ENDPOINT;
if (mode === "legacy") env.TASK_MCP_PIPE = legacyPipe;
else env.TASK_MCP_VIPC_ENDPOINT = endpoint || "task.snapshot";

const child = spawn(exe, [], {
  env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true,
});
let stderrTail = "";
let stdoutBuffer = "";
let seq = 1;
let shutdown = false;
let stopped = false;
let failure = "";
const pending = new Map();
const proof = {
  schema: "task-vectoripc-engaged-hold/1", mode,
  holderPid: process.pid, mcpPid: child.pid ?? null,
  ready: false, initialConnectionSucceeded: false,
  firstSuccessEpochMs: null, lastSuccessEpochMs: null,
  intervalMs, successfulHeartbeats: 0, failedHeartbeats: 0,
  lastLatencyMs: null, maxLatencyMs: null, lastError: null,
};
function emitProof() {
  // Snapshot-only proof, no auth token, endpoint, raw result or pipe path.
  const temp = resolvedProof + "." + nonce + ".tmp";
  try {
    writeFileSync(temp, JSON.stringify(proof));
    renameSync(temp, resolvedProof);
  } catch (e) {
    try { unlinkSync(temp); } catch {}
    console.error("engaged hold proof write failed:", e.message);
  }
}
function cleanup() {
  if (stopped) return;
  stopped = true;
  shutdown = true;
  for (const slot of pending.values()) {
    clearTimeout(slot.timeout);
    slot.reject(new Error("engaged hold shutting down"));
  }
  pending.clear();
  try { child.stdin.end(); } catch {}
  try { child.kill(); } catch {}
}
function fail(err) {
  if (shutdown) return;
  failure = String(err?.message || err);
  proof.ready = false;
  proof.lastError = failure.slice(0, 180);
  proof.failedHeartbeats++;
  emitProof();
  cleanup();
  console.error("engaged hold failed:", proof.lastError, stderrTail.slice(-400));
  process.exitCode = 1;
}
child.stderr.setEncoding("utf8");
child.stderr.on("data", (text) => { stderrTail = (stderrTail + text).slice(-2048); });
child.on("error", fail);
child.on("exit", (code) => {
  if (!shutdown) fail(new Error("MCP child exited unexpectedly: " + code));
});
child.stdout.setEncoding("utf8");
child.stdout.on("data", (part) => {
  stdoutBuffer += part;
  if (stdoutBuffer.length > 8 * 1024 * 1024) {
    fail(new Error("MCP child produced an unbounded line"));
    return;
  }
  for (;;) {
    const newline = stdoutBuffer.indexOf("\n");
    if (newline < 0) return;
    const line = stdoutBuffer.slice(0, newline).trim();
    stdoutBuffer = stdoutBuffer.slice(newline + 1);
    if (!line) continue;
    let reply;
    try { reply = JSON.parse(line); } catch {
      fail(new Error("invalid JSON-RPC line from MCP child")); return;
    }
    if (!Object.hasOwn(reply, "id")) continue;
    const waiter = pending.get(reply.id);
    if (!waiter) continue;
    pending.delete(reply.id);
    clearTimeout(waiter.timeout);
    waiter.resolve(reply);
  }
});
function request(method, params, timeoutMs = 8000) {
  if (shutdown) return Promise.reject(new Error("hold is shutting down"));
  const id = seq++;
  return new Promise((resolveResult, reject) => {
    const timeout = setTimeout(() => {
      pending.delete(id);
      reject(new Error(method + " timed out after " + timeoutMs + "ms"));
    }, timeoutMs);
    pending.set(id, { resolve: resolveResult, reject, timeout });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n", (error) => {
      if (error && pending.has(id)) {
        pending.delete(id);
        clearTimeout(timeout);
        reject(error);
      }
    });
  });
}
function notify(method, params) {
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
}
function assertReply(reply, phase) {
  if (!reply || reply.error || !reply.result) {
    throw new Error(phase + " returned JSON-RPC error or no result");
  }
  if (phase === "status") {
    const body = reply.result.structuredContent;
    if (reply.result.isError || !body || typeof body !== "object" || body.ok === false) {
      throw new Error("Task status failed to return a successful structured result");
    }
  }
}
const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
const run = async () => {
  const greeting = await request("initialize", {
    protocolVersion: "2025-11-25", capabilities: {},
    clientInfo: { name: "task-vectoripc-engaged-hold", version: "1.0.0" },
  });
  assertReply(greeting, "initialize");
  notify("notifications/initialized", {});
  const token = process.env.TASK_MCP_TOKEN;
  if (!token || !/^[a-f0-9]{64}$/i.test(token)) {
    throw new Error("hold lacks a correctly shaped session credential");
  }
  // Record only proof that the SAME MCP client survives and authenticates.
  proof.initialConnectionSucceeded = true;
  emitProof();
  while (!shutdown) {
    const started = performance.now();
    try {
      const status = await request("tools/call", { name: "task_status", arguments: {} });
      assertReply(status, "status");
    } catch (error) { throw new Error("authenticated heartbeat: " + error.message); }
    const latency = performance.now() - started;
    const now = Date.now();
    proof.ready = true;
    if (!proof.firstSuccessEpochMs) proof.firstSuccessEpochMs = now;
    proof.lastSuccessEpochMs = now;
    proof.lastLatencyMs = Math.round(latency * 1000) / 1000;
    proof.maxLatencyMs = Math.max(proof.maxLatencyMs ?? 0, proof.lastLatencyMs);
    proof.successfulHeartbeats++;
    emitProof();
    await sleep(intervalMs);
  }
};
for (const signal of ["SIGINT", "SIGTERM", "SIGBREAK"]) {
  process.on(signal, () => { cleanup(); process.exit(0); });
}
process.on("uncaughtException", fail);
process.on("unhandledRejection", fail);
run().catch(fail);
