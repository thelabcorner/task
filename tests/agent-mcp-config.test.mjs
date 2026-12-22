import test from "node:test";
import assert from "node:assert/strict";
import { agentMcpConfigurationReady, clientConfiguration, companionCommand, vectorIpcClientConfiguration } from "../src/lib/agent-mcp-config.ts";

const ABS = "C:\\Program Files\\Task\\task-mcp.exe";
const ENV = { TASK_MCP_PIPE: "PIPE", TASK_MCP_TOKEN: "TOKEN" };

test("absolute companion path is emitted for every client dialect", () => {
  const command = companionCommand(ABS);
  const v1 = clientConfiguration("opencode-v1", command, "PIPE", "TOKEN");
  assert.equal(v1.mcp.task.command[0], ABS);
  assert.deepEqual(v1.mcp.task.environment, ENV);
  const v2 = clientConfiguration("opencode-v2", command, "PIPE", "TOKEN");
  assert.equal(v2.mcp.servers.task.command[0], ABS);
  assert.deepEqual(v2.mcp.servers.task.environment, ENV);
  const claude = clientConfiguration("claude", command, "PIPE", "TOKEN");
  assert.equal(claude.mcpServers.task.command, ABS);
  assert.deepEqual(claude.mcpServers.task.env, ENV);
});

test("bare name is only the explicit dev/web fallback", () => {
  assert.equal(companionCommand(ABS), ABS);
  assert.equal(companionCommand(null), "task-mcp.exe");
  assert.equal(companionCommand(undefined), "task-mcp.exe");
});

test("VectorIPC emits the selected client dialect without mixing transports", () => {
  const env = { TASK_MCP_TRANSPORT: "vectoripc", TASK_MCP_VIPC_ENDPOINT: "task.snapshot", TASK_MCP_TOKEN: "TOKEN" };
  const v1 = vectorIpcClientConfiguration("opencode-v1", ABS, "TOKEN").mcp.task;
  const v2 = vectorIpcClientConfiguration("opencode-v2", ABS, "TOKEN").mcp.servers.task;
  const claude = vectorIpcClientConfiguration("claude", ABS, "TOKEN").mcpServers.task;
  assert.deepEqual(v1.environment, env);
  assert.deepEqual(v2.environment, env);
  assert.deepEqual(claude.env, env);
  assert.deepEqual(v1.command, [ABS]);
  assert.deepEqual(v2.command, [ABS]);
  assert.equal(claude.command, ABS);
  assert.equal(Object.hasOwn(v1.environment, "TASK_MCP_PIPE"), false);
});

test("native-owned transport identity, not health inference, gates copyable configuration",()=>{
  const baseline={enabled:true,transport:"vectoripc",pipeName:"task.snapshot",
    sessionToken:"a".repeat(64),vectoripcActive:false,vectoripcHealth:null};
  assert.equal(agentMcpConfigurationReady(baseline),false);
  assert.equal(agentMcpConfigurationReady({...baseline,vectoripcHealth:"failed"}),false);
  assert.equal(agentMcpConfigurationReady({...baseline,vectoripcActive:true,vectoripcHealth:"failed"}),false);
  assert.equal(agentMcpConfigurationReady({...baseline,vectoripcActive:true,vectoripcHealth:"listening"}),true);
  assert.equal(agentMcpConfigurationReady({...baseline,vectoripcActive:true,vectoripcHealth:"listening"},true),false);
  assert.equal(agentMcpConfigurationReady({...baseline,transport:"legacy"}),false,
    "public VectorIPC endpoint is not a legacy named pipe");
  assert.equal(agentMcpConfigurationReady({...baseline,transport:"legacy",
    pipeName:"\\\\.\\pipe\\task-agent-paired-1234"}),true);
  assert.equal(agentMcpConfigurationReady({...baseline,transport:null,
    pipeName:"\\\\.\\pipe\\task-agent-1234"}),false,"unknown mode fails closed");
  assert.equal(agentMcpConfigurationReady({...baseline,enabled:false,
    vectoripcHealth:"listening",vectoripcActive:true}),false);
});
