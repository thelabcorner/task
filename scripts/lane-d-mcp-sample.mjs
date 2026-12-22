// Lane-D release evidence helper: authenticated MCP/IPC sampling of a LIVE Task
// instance over Task's own local named pipe, using the shipped task-mcp.exe sidecar.
//
// This is the app's native IPC surface, not a mock: the sidecar opens the pipe
// \\.\pipe\task-agent-*, sends a framed request with the session bearer token, and
// Task's Rust agent bridge answers from its live sampler.
//
// It never prints the bearer token and never writes it to the artifact.
//
// Usage:
//   TASK_MCP_EXE=... TASK_MCP_PIPE=... TASK_MCP_TOKEN=... LANE_D_GAP_MS=15000 \
//   node scripts/lane-d-mcp-sample.mjs <outfile.json>
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";

const outPath = resolve(process.argv[2] ?? "artifacts/rc-2026-11-11/native-runtime-ipc-samples.json");
const exe = process.env.TASK_MCP_EXE ?? resolve("agent-mcp/target/debug/task-mcp.exe");
const gapMs = Number(process.env.LANE_D_GAP_MS ?? 15000);
const protocolVersion = process.env.TASK_MCP_PROTOCOL ?? "2026-07-28";
const modern = protocolVersion === "2026-07-28";

if (!process.env.TASK_MCP_PIPE || !process.env.TASK_MCP_TOKEN) {
  console.error("TASK_MCP_PIPE and TASK_MCP_TOKEN are required (from the running Task session).");
  process.exit(2);
}

const child = spawn(exe, [], { env: process.env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
const pending = new Map();
const stderrChunks = [];
let stdout = "";
let seq = 1;
let exited = false;
const log = [];

child.on("error", error => { console.error("Cannot launch sidecar:", error.message); process.exitCode = 1; });
child.on("exit", code => {
  exited = true;
  for (const { reject } of pending.values()) reject(new Error("MCP child terminated " + code));
});
child.stderr.setEncoding("utf8");
child.stderr.on("data", chunk => { if (stderrChunks.join("").length < 8000) stderrChunks.push(chunk); });
child.stdout.setEncoding("utf8");
child.stdout.on("data", chunk => {
  stdout += chunk;
  for (;;) {
    const newline = stdout.indexOf("\n");
    if (newline < 0) break;
    const line = stdout.slice(0, newline).trim();
    stdout = stdout.slice(newline + 1);
    if (!line) continue;
    let data;
    try { data = JSON.parse(line); } catch { continue; }
    if ("id" in data) {
      const item = pending.get(data.id);
      if (item) { pending.delete(data.id); item.resolve(data); }
    }
  }
});

function request(method, params) {
  const id = seq++;
  const meta = {
    "io.modelcontextprotocol/protocolVersion": protocolVersion,
    "io.modelcontextprotocol/clientInfo": { name: "lane-d-runtime-probe", version: "1.0.0" },
    "io.modelcontextprotocol/clientCapabilities": {},
  };
  const value = { jsonrpc: "2.0", id, method, params: modern ? { ...params, _meta: meta } : params };
  return new Promise((resolvePromise, reject) => {
    if (exited) return reject(new Error("MCP child exited"));
    pending.set(id, { resolve: resolvePromise, reject });
    child.stdin.write(JSON.stringify(value) + "\n");
  });
}

function call(tool, args) {
  const startedAt = Date.now();
  return request("tools/call", { name: tool, arguments: args ?? {} }).then(response => {
    const entry = {
      tool,
      arguments: args ?? {},
      startedAt: new Date(startedAt).toISOString(),
      durationMs: Date.now() - startedAt,
      isError: response?.result?.isError ?? null,
      structured: response?.result?.structuredContent ?? null,
      error: response?.error ?? null,
    };
    log.push(entry);
    return entry;
  });
}

async function readSample(tag) {
  const status = await call("task_status", {});
  const top = await call("task_find_processes", { limit: 8, sort: "cpu_desc" });
  const history = await call("task_recent_history", { limit: 3, topN: 2 });
  return { tag, at: new Date().toISOString(), status, top, history };
}

async function navigate(view) {
  const opened = await call("task_open_view", { view });
  const requestId = opened.structured?.requestId ?? null;
  const deadline = Date.now() + 8000;
  let last = null;
  while (Date.now() < deadline) {
    last = await call("task_ui_status", requestId === null ? {} : { requestId });
    const state = last.structured?.state;
    if (state === "confirmed") break;
    await new Promise(r => setTimeout(r, 400));
  }
  return { view, opened, finalStatus: last?.structured ?? null };
}

const report = {
  kind: "lane-d-ipc-samples",
  sidecar: exe,
  sidecarSha256: null,
  protocolVersion,
  gapMs,
  startedAt: new Date().toISOString(),
  tools: null,
  samples: [],
  navigation: [],
  focus: null,
  stderrTail: null,
  log,
};

try {
  if (modern) {
    const discover = await request("server/discover", {});
    if (discover?.error) {
      const init = await request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "lane-d-runtime-probe", version: "1.0.0" } });
      report.handshake = { mode: "initialize-fallback", result: init?.result ?? null, error: init?.error ?? null };
    } else {
      report.handshake = { mode: "server-discover", result: discover?.result ?? null };
    }
  } else {
    const init = await request("initialize", { protocolVersion, capabilities: {}, clientInfo: { name: "lane-d-runtime-probe", version: "1.0.0" } });
    report.handshake = { mode: "initialize", result: init?.result ?? null, error: init?.error ?? null };
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized", params: {} }) + "\n");
  }

  const list = await request("tools/list", {});
  report.tools = (list?.result?.tools ?? []).map(tool => tool.name).sort();

  report.samples.push(await readSample("A"));
  await new Promise(r => setTimeout(r, Math.max(2000, gapMs)));
  report.samples.push(await readSample("B"));

  report.navigation.push(await navigate("performance"));
  report.navigation.push(await navigate("processes"));

  const rows = report.samples[1].top?.structured?.rows ?? [];
  const focusTarget = rows.find(row => typeof row.pid === "number" && row.pid > 4 && typeof row.creationTicks === "string");
  if (focusTarget) {
    const focus = await call("task_focus_process", { pid: focusTarget.pid, creationTicks: focusTarget.creationTicks });
    let confirm = null;
    const deadline = Date.now() + 6000;
    while (Date.now() < deadline) {
      confirm = await call("task_ui_status", focus.structured?.requestId == null ? {} : { requestId: focus.structured.requestId });
      if (confirm.structured?.state === "confirmed") break;
      await new Promise(r => setTimeout(r, 400));
    }
    report.focus = { target: { pid: focusTarget.pid, name: focusTarget.name ?? null }, request: focus, finalStatus: confirm?.structured ?? null };
  }
} catch (error) {
  report.fatal = String(error && error.stack ? error.stack : error);
  process.exitCode = 1;
} finally {
  report.finishedAt = new Date().toISOString();
  report.stderrTail = stderrChunks.join("").slice(-4000);
  writeFileSync(outPath, JSON.stringify(report, null, 2) + "\n", "utf8");
  console.log(`WROTE ${outPath}`);
  child.stdin.end();
  child.kill();
  await new Promise(r => setTimeout(r, 150));
  const failures = log.filter(entry => entry.isError || entry.error);
  if (failures.length) {
    console.error(`${failures.length} IPC call(s) reported errors: ${failures.map(f => f.tool).join(", ")}`);
    if (!process.exitCode) process.exitCode = 1;
  }
  process.exit(process.exitCode ?? 0);
}
