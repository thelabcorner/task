// Protocol smoke for real task-mcp.exe; no browser or OS mutations.
// Usage: TASK_MCP_EXE=<absolute exe> node scripts/test-task-mcp.mjs
// Optional TASK_MCP_PIPE + TASK_MCP_TOKEN from an enabled Task session => real native read.
import { spawn } from "node:child_process";
import { strict as assert } from "node:assert";
import { resolve } from "node:path";

const exe = process.env.TASK_MCP_EXE ?? resolve("agent-mcp/target/debug/task-mcp.exe");
const protocolVersion = process.env.TASK_MCP_PROTOCOL ?? "2026-07-28";
const modern = protocolVersion === "2026-07-28";
const live = !!(process.env.TASK_MCP_PIPE && process.env.TASK_MCP_TOKEN);
const child = spawn(exe, [], { env: process.env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
const pending = new Map();
let stdout = "";
let stderr = "";
let seq = 1;
let exited = false;
const timer = setTimeout(() => {
  console.error("Task MCP protocol timeout", stderr.slice(0, 2000));
  child.kill();
  process.exitCode = 1;
}, 12_000);

child.on("error", e => {
  console.error("Cannot launch sidecar:", e.message);
  process.exitCode = 1;
  clearTimeout(timer);
});
child.on("exit", code => {
  exited = true;
  for (const { reject } of pending.values()) reject(new Error("MCP child terminated " + code));
});
child.stderr.setEncoding("utf8");
child.stderr.on("data", chunk => { stderr += chunk; });
child.stdout.setEncoding("utf8");
child.stdout.on("data", chunk => {
  stdout += chunk;
  assert.ok(stdout.length < 1_000_000, "stdout frame unbounded");
  for (;;) {
    const lineEnd = stdout.indexOf("\n");
    if (lineEnd < 0) break;
    const line = stdout.slice(0, lineEnd).trim();
    stdout = stdout.slice(lineEnd + 1);
    if (!line) continue;
    const data = JSON.parse(line);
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
    "io.modelcontextprotocol/clientInfo": {name:"task-mcp-smoke",version:"1.0.0"},
    "io.modelcontextprotocol/clientCapabilities": {},
  };
  const value = { jsonrpc: "2.0", id, method,
    params: modern ? {...params, _meta: meta} : params };
  return new Promise((resolve, reject) => {
    if (exited) return reject(new Error("MCP child exited"));
    pending.set(id, { resolve, reject });
    child.stdin.write(JSON.stringify(value) + "\n");
  });
}
function notification(method, params) {
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
}
try {
  if (modern) {
    const discover = await request("server/discover", {});
    assert.ok(discover.result, JSON.stringify(discover));
    assert.ok(discover.result.supportedVersions?.includes(protocolVersion),
      "2026 stateless discover must advertise this protocol version");
    assert.equal(discover.result.resultType, "complete");
  } else {
    const init = await request("initialize", {
      protocolVersion,
      capabilities: {},
      clientInfo: { name: "task-mcp-smoke", version: "1.0.0" },
    });
    assert.ok(init.result, JSON.stringify(init));
    assert.ok(init.result.serverInfo, "Missing MCP server identity");
    assert.equal(init.result.protocolVersion, protocolVersion, "MCP protocol negotiation mismatch");
    notification("notifications/initialized", {});
  }
  const list = await request("tools/list", {});
  const names = list.result?.tools?.map(tool => tool.name).sort();
  assert.deepEqual(names, ["task_find_ports","task_find_processes","task_focus_process","task_get_hardware","task_get_process_affinity","task_get_process_efficiency_mode","task_get_process_priority","task_get_services","task_get_startup_entries","task_inspect_process","task_open_view","task_recent_history","task_set_process_affinity","task_set_process_efficiency_mode","task_set_process_priority","task_status","task_terminate_process","task_ui_status"]);
  const status = await request("tools/call", { name: "task_status", arguments: {} });
  assert.ok(status.result, "MCP tool call not handled");
  if (live) {
    assert.equal(status.result.isError, false, JSON.stringify(status));
    assert.ok(status.result.structuredContent?.sequence > 0);
    const processList = await request("tools/call", {
      name: "task_find_processes", arguments: { limit: 3, sort: "cpu_desc" },
    });
    assert.equal(processList.result?.isError, false, JSON.stringify(processList));
    assert.ok(processList.result.structuredContent?.rows?.length <= 3);
    const first = processList.result.structuredContent.rows[0];
    if (first) {
      const detail = await request("tools/call", {
        name: "task_inspect_process",
        arguments: { pid: first.pid, expectedCreationTicks: first.creationTicks },
      });
      // A process can genuinely exit between snapshots; this is NOT a failed identity
      // contract as long as Task explicitly returns PROCESS_NOT_FOUND/STALE_IDENTITY.
      if (detail.result?.isError) {
        const error = JSON.stringify(detail.result);
        assert.ok(error.includes("PROCESS_NOT_FOUND") || error.includes("STALE_IDENTITY"), error);
      } else {
        assert.equal(detail.result?.structuredContent?.row?.pid, first.pid);
        assert.equal(detail.result?.structuredContent?.row?.creationTicks, first.creationTicks);
      }
      if (first.pid > 4 && typeof first.creationTicks === "string") {
        const focused = await request("tools/call", {
          name: "task_focus_process",
          arguments: { pid: first.pid, creationTicks: first.creationTicks },
        });
        // The Rust integration harness has no desktop renderer and must fail
        // closed; a real installed GUI may accept the request (PENDING, to be
        // confirmed via task_ui_status). Either outcome must be typed.
        if (focused.result?.isError) {
          const detail = JSON.stringify(focused.result);
          assert.ok(["UI_UNAVAILABLE","STALE_IDENTITY","PROCESS_NOT_FOUND"].some(code =>
            detail.includes(code)), detail);
        } else {
          assert.ok(focused.result?.structuredContent, JSON.stringify(focused));
          console.log("live task_focus_process accepted:", JSON.stringify(focused.result.structuredContent).slice(0, 300));
        }
      }
    }
    const history = await request("tools/call", {
      name: "task_recent_history", arguments: { limit: 2, topN: 1 },
    });
    assert.equal(history.result?.isError, false, JSON.stringify(history));
    assert.ok(history.result.structuredContent?.frames?.length <= 2);
    // The native isolated integration harness has no Tauri window: navigation
    // must fail closed with UI_UNAVAILABLE. A real installed GUI may accept
    // the request as PENDING instead; record whichever actually happens.
    const opened = await request("tools/call", {
      name: "task_open_view", arguments: {view:"recorder"},
    });
    if (opened.result?.isError) {
      assert.ok(JSON.stringify(opened.result).includes("UI_UNAVAILABLE"), JSON.stringify(opened));
    } else {
      assert.ok(opened.result?.structuredContent, JSON.stringify(opened));
      console.log("live task_open_view accepted:", JSON.stringify(opened.result.structuredContent).slice(0, 300));
    }
    const uiStatus = await request("tools/call", {
      name: "task_ui_status", arguments: {},
    });
    assert.equal(uiStatus.result?.isError,false,JSON.stringify(uiStatus));
    assert.equal(typeof uiStatus.result?.structuredContent?.state,"string");
    console.log("live task_ui_status state:", uiStatus.result.structuredContent.state);
    console.log(`PASS: ${protocolVersion} real Task sampler attached via authenticated MCP; 3-row query bounded`);
  } else {
    assert.equal(status.result.isError, true, "Unconfigured local MCP must not invent a Task monitor");
    console.log(`PASS: ${protocolVersion} MCP ${modern?"stateless discover":"handshake"}/tools/call; fail-closed when bridge is unavailable`);
  }
  const invalid = await request("tools/call", {
    name: "task_find_processes", arguments: { limit: "unexpected string" },
  });
  assert.ok(invalid.error || invalid.result?.isError === true, "Invalid tool schema accepted");
  const invalidView = await request("tools/call", {
    name:"task_open_view", arguments:{view:"terminate_everything"},
  });
  assert.ok(invalidView.error || invalidView.result?.isError === true, "Invalid navigation target accepted");
  const invalidFocus = await request("tools/call", {
    name:"task_focus_process", arguments:{pid:500},
  });
  assert.ok(invalidFocus.error || invalidFocus.result?.isError === true,
    "Process targeting accepted a PID without exact creationTicks");
  console.log("PASS: invalid tool arguments rejected");
} finally {
  clearTimeout(timer);
  child.stdin.end();
  child.kill();
}
