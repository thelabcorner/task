export type Client = "opencode-v1" | "opencode-v2" | "claude";

/**
 * Permission to offer a copyable MCP configuration. This is intentionally
 * more conservative than the UI status label: a selected VectorIPC
 * transport with a failed/undemonstrated listener never becomes a legacy
 * configuration merely because its health phase is unavailable.
 */
export function agentMcpConfigurationReady(connection: {
  enabled: boolean;
  transport: "legacy" | "vectoripc" | null;
  pipeName: string | null;
  sessionToken: string | null;
  vectoripcActive: boolean;
  vectoripcHealth: string | null;
}, unavailable = false): boolean {
  if (!connection.enabled || unavailable || !connection.sessionToken) return false;
  if (connection.transport === "vectoripc")
    return connection.vectoripcActive && connection.vectoripcHealth === "listening";
  if (connection.transport === "legacy")
    return /^\\\\\.\\pipe\\task-agent-[A-Za-z0-9-]+$/.test(connection.pipeName ?? "");
  return false;
}

/**
 * Command for the MCP companion in client configuration. The native bridge
 * resolves the installed sibling exe; the bare name is only the explicit
 * fallback for dev/web states where no installed companion was reported.
 */
export function companionCommand(mcpExecutablePath: string | null | undefined): string {
  return mcpExecutablePath ?? "task-mcp.exe";
}

export function clientConfiguration(client: Client, command: string, pipe: string, token: string) {
  return configurationForEnvironment(client, command, { TASK_MCP_PIPE: pipe, TASK_MCP_TOKEN: token });
}

export function vectorIpcClientConfiguration(client: Client, command: string, token: string) {
  return configurationForEnvironment(client, command, {
    TASK_MCP_TRANSPORT: "vectoripc",
    TASK_MCP_VIPC_ENDPOINT: "task.snapshot",
    TASK_MCP_TOKEN: token,
  });
}

function configurationForEnvironment(client: Client, command: string, environment: Record<string, string>) {
  if (client === "opencode-v1") {
    return { mcp: { task: { type: "local", command: [command], enabled: true, environment } } };
  }
  if (client === "opencode-v2") {
    return { mcp: { servers: { task: { type: "local", command: [command], environment } } } };
  }
  return { mcpServers: { task: { command, args: [], env: environment } } };
}
