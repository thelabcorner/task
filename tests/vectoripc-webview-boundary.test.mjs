// Webview lane source-contract tests (Phase 2 / Wave 4).
// Static, browser-free evidence for the Tauri/WebView2 boundary. These tests
// assert what the current source guarantees; they are NOT browser runs and
// must not be reported as hosted UI (B8) evidence. Hosted adjudication is
// .github/workflows/ui.yml on GitHub Actions (STYLE_GUIDE.md:63).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const root = new URL("../", import.meta.url);
const read = (rel) => readFileSync(new URL(rel, root), "utf8");

const panel = read("src/components/agent-access-panel.tsx");
const mcpConfig = read("src/lib/agent-mcp-config.ts");
const bridge = read("src-tauri/src/agent_bridge.rs");
const useMonitor = read("src/hooks/use-monitor.ts");
const app = read("src/app.tsx");
const workflow = read(".github/workflows/ui.yml");
const workbench = read("src/components/ui/workbench.tsx");
const processTable = read("src/components/process-table.tsx");
const cargoTauri = read("src-tauri/Cargo.toml");
const cargoMcp = read("agent-mcp/Cargo.toml");
const sysCargo = read("crates/vectoripc-sys/Cargo.toml");
const sdkCargo = read("crates/vectoripc/Cargo.toml");
const releaseConf = JSON.parse(read("src-tauri/tauri.release.conf.json"));

test("panel connection model carries redacted native health, not transport secrets", () => {
  for (const field of [
    'transport: "legacy" | "vectoripc" | null',
    "vectoripcActive: boolean",
    "vectoripcHealth: string | null",
    "vectoripcTerminalReason: string | null",
    "vectoripcAcceptSequence: number",
  ]) assert.ok(panel.includes(field), `Connection is missing ${field}`);
  // Disabled/preview default carries no credential and no health claim.
  assert.match(panel, /const DISABLED: Connection = \{[^}]*sessionToken: null/s);
  assert.match(panel, /const DISABLED: Connection = \{[^}]*vectoripcHealth: null/s);
  assert.match(panel, /const DISABLED: Connection = \{[^}]*transport: null/s);
});

test("MCP copy mode is native-session-owned, never guessed from listener health",()=>{
  assert.ok(bridge.includes("pub transport: Option<String>"));
  assert.ok(bridge.includes('ServerTransport::VectorIpc => "vectoripc"'));
  assert.ok(panel.includes('const vectoripcMode = connection.transport === "vectoripc"'));
  assert.ok(panel.includes("agentMcpConfigurationReady(connection, unavailable)"));
  assert.ok(mcpConfig.includes('connection.transport === "vectoripc"'));
  assert.ok(mcpConfig.includes('connection.vectoripcHealth === "listening"'));
  assert.ok(mcpConfig.includes('connection.transport === "legacy"'));
  assert.ok(!panel.includes("connection.vectoripcHealth !== null || connection.vectoripcActive"));
});

test("badge truthfully separates reading/busy/failed/starting/listening/disabled", () => {
  assert.ok(panel.includes("Reading agent access"));
  assert.ok(panel.includes('"Enabling access"') && panel.includes('"Disabling access"'));
  assert.ok(panel.includes('vectoripcHealth === "failed"'));
  assert.ok(panel.includes("Listener failed"));
  assert.ok(panel.includes('vectoripcHealth === "listening"'));
  assert.ok(panel.includes("VectorIPC listening"));
  assert.ok(panel.includes("VectorIPC starting"));
  assert.ok(panel.includes('connection.enabled ? {label:"Listening",tone:"success"} : {label:"Disabled",tone:"neutral"}'));
  assert.ok(panel.includes('label: "Unavailable"'));
  assert.ok(panel.includes('label:"Listener stopped"'));
});

test("failed listener surfaces the redacted terminal reason without claiming sampler death", () => {
  const banner = panel.slice(panel.indexOf('vectoripcHealth === "failed" &&'));
  assert.ok(banner.includes("connection.vectoripcTerminalReason"));
  assert.ok(banner.includes("The agent session stays enabled"));
  assert.ok(banner.includes("disable and re-enable access to retry"));
  assert.ok(banner.includes("The native sampler is unaffected"));
});

test("health refresh is native+enabled gated and does not invent progress", () => {
  assert.ok(panel.includes(
    "if (!native || !connection.enabled || connection.vectoripcHealth === null || busy) return;"));
  assert.ok(panel.includes("if (active) timer = setTimeout(poll, 1000);"));
  assert.ok(panel.includes("clearTimeout(timer)"));
  assert.ok(panel.includes("epoch === requestEpoch.current && !mutation.current"));
  assert.ok(panel.includes("!document.hidden"));
  // Rust side: a single Listening snapshot never proves progress; the
  // accept_sequence must strictly advance across >250ms, same generation.
  assert.ok(bridge.includes("a single Listening snapshot"));
  assert.ok(bridge.includes("is never sufficient"));
  assert.ok(bridge.includes("seq < sequence"));
  assert.ok(bridge.includes("from_millis(250)"));
  assert.ok(bridge.includes("g == generation && seq < sequence"));
  // No live generation (0 / revoked) => no health claim at all.
  assert.ok(bridge.includes("if generation == 0 || !self.is_generation_live(generation)"));
  assert.ok(bridge.includes("return (false, None, None, 0);"));
});

test("Rust health literals emitted match the strings the panel branches on", () => {
  for (const phase of ['"listening"', '"stopping"', '"stopped"', '"failed"'])
    assert.ok(bridge.includes(`ListenerPhase::${phase.slice(1, -1).replace(/^./, (c) => c.toUpperCase())} => ${phase}`),
      `missing phase mapping for ${phase}`);
  for (const reason of [
    "requested_stop", "generation_revoked", "accept_failure",
    "worker_spawn_failure", "worker_panic", "listener_panic",
  ]) assert.ok(bridge.includes(`"${reason}"`), `missing terminal reason ${reason}`);
});

test("browser preview can never obtain a credential or invoke the bridge", () => {
  assert.ok(panel.includes("const native = isTauri();"));
  assert.ok(panel.includes("if (!native) { setLoaded(true); return; }"));
  assert.ok(panel.includes("disabled={!native || busy || !loaded}"));
  // Synthetic preview path is labeled, in both the monitor and shell.
  assert.ok(useMonitor.includes('export const nativeRuntime = "__TAURI_INTERNALS__" in window;'));
  assert.ok(useMonitor.includes("if (!nativeRuntime) {"));
  assert.ok(useMonitor.includes("samplePreview()"));
  assert.ok(useMonitor.includes("Preview CPU · simulated telemetry"));
  assert.ok(app.includes("Browser preview · simulated data"));
  assert.ok(app.includes("simulated samples in browser-only preview"));
});

test("displayed configuration is redacted; token exists only in user-initiated copy text", () => {
  assert.ok(panel.includes("(copy to include credential)"));
  assert.ok(panel.includes('"VectorIPC MCP JSON configuration with redacted credential"'));
  assert.ok(panel.includes('"MCP JSON configuration with redacted credential"'));
  // Display calls pass a fixed placeholder token; the live token is passed
  // only to the copy-text builders.
  assert.ok(panel.includes('"•••••••••••••••• (copy to include credential)"'));
  assert.ok(panel.includes("vectorIpcClientConfiguration(client, companionCommand(connection.mcpExecutablePath), connection.sessionToken)"));
  assert.ok(panel.includes("clientConfiguration(client, companionCommand(connection.mcpExecutablePath),"));
  assert.ok(panel.includes("vectorIpcClientConfiguration(client, command, REDACTED)"));
  assert.ok(panel.includes('clientConfiguration(client, command, connection.pipeName ?? "<assigned when enabled>", REDACTED)'));
  assert.ok(panel.includes("<CodePreview json={preview}"));
  assert.ok(mcpConfig.includes("TASK_MCP_TOKEN: token"));
});

test("endpoint is a fixed native-owned literal, never renderer-selected input", () => {
  // The endpoint literal lives only in the output-config builder; the panel
  // never hardcodes it, offers an input for it, or connects to it.
  assert.ok(mcpConfig.includes('TASK_MCP_TRANSPORT: "vectoripc"'));
  assert.ok(mcpConfig.includes('TASK_MCP_VIPC_ENDPOINT: "task.snapshot"'));
  assert.equal(mcpConfig.split("task.snapshot").length - 1, 1);
  assert.ok(!panel.includes("TASK_MCP_VIPC_ENDPOINT"));
  assert.ok(!panel.includes("TASK_MCP_ENDPOINT="), "superseded presence-based env name must not return");
  // Copy text is generated from the builder, and the panel's only onClick
  // config action is copyConfig (no endpoint/mode setter invoke).
  assert.ok(panel.includes("await navigator.clipboard.writeText(JSON.stringify(config,null,2))"));
  assert.ok(panel.includes("if (!ready || busy || !connection.sessionToken) return;"));
  // The two setters are access and management, not mode/endpoint.
  assert.equal(panel.split('invoke<Connection>("set_agent_connection"').length - 1, 1);
  assert.equal(panel.split('invoke<Connection>("set_agent_management"').length - 1, 1);
  assert.ok(!panel.includes("set_agent_transport") && !panel.includes("TASK_MCP_TRANSPORT="));
});

test("renderer boundary remains Tauri invoke only (no VectorIPC/Channel/opener in panel)", () => {
  assert.ok(panel.includes('import { invoke, isTauri } from "@tauri-apps/api/core";'));
  assert.ok(!panel.includes("Channel"), "panel must not open Tauri Channels for agent transport");
  assert.ok(!panel.includes("plugin-opener"), "panel must not use the opener plugin");
  assert.ok(!panel.includes("task.snapshot\")"), "renderer must not construct/connect an endpoint");
});

test("hosted UI workflow exists as the B8 adjudicator (source contract, not a pass claim)", () => {
  assert.ok(workflow.includes("runs-on: windows-latest"));
  assert.ok(workflow.includes("pnpm test:ui"));
  assert.ok(workflow.includes("pnpm test"));
  assert.ok(workflow.includes("pnpm build"));
  // Wave 10: the dedicated html-ports step is now wired (applied equivalent
  // of the Wave 8 proposal; the old webview-wave8 patch no longer applies).
  assert.ok(workflow.includes("run: pnpm test:html-ports"));
});

test("Wave10 diagnosis: exact-name Processes heading cannot match PaneHeader title+count", () => {
  // PaneHeader renders title and count inside ONE h2, so the heading's
  // accessible name is e.g. "Processes 240", never exactly "Processes".
  assert.ok(workbench.includes('<span>{title}</span>{count != null && <span className="wb-count">{count}</span>}'));
  assert.ok(app.includes('title="Processes" count={rows.length.toLocaleString()}'));
  // The badge path itself must not switch views: this is why the dedicated
  // script's launched-count assertions pass while its heading assertion fails.
  assert.ok(processTable.includes("event.stopPropagation();"));
  const start = app.indexOf("const openLocalPort=useCallback");
  const end = app.indexOf("const focusProcessSearch", start);
  assert.ok(start >= 0 && end > start);
  const slice = app.slice(start, end);
  assert.ok(slice.includes('invoke("open_local_port"'));
  assert.ok(!slice.includes("navigate(") && !slice.includes("setView("));
});

test("Wave12: exactly one links=vectoripc declaration across Task-local crates", () => {
  const decls = `${sysCargo}\n${sdkCargo}`.match(/^links = "vectoripc"$/gm) ?? [];
  assert.equal(decls.length, 1, "only vectoripc-sys may declare links");
  assert.ok(/^links = "vectoripc"$/m.test(sysCargo));
  assert.ok(!/^links =/m.test(sdkCargo), "safe SDK must not declare links");
  // SDK depends only on the Task-local sys crate by relative path (x2: deps+dev).
  assert.equal(sdkCargo.split('path = "../vectoripc-sys"').length - 1, 2);
  assert.ok(!/path\s*=\s*"[^"]*vector-ipc\/rust/.test(sdkCargo), "no sibling upstream sys path dep");
});

test("Wave12: release installer manifest stages sidecar, host WebView2 bootstrapper", () => {
  assert.deepEqual(releaseConf.bundle.targets, ["nsis"]);
  assert.ok(releaseConf.bundle.externalBin.includes("binaries/task-mcp"));
  assert.equal(releaseConf.bundle.windows.webviewInstallMode.type, "downloadBootstrapper");
  assert.equal(releaseConf.build.beforeBuildCommand, null);
  // Screenshot artifacts are best-effort evidence only: missing files never fail the job.
  assert.ok(workflow.includes("path: artifacts/task-*.png"));
  assert.ok(workflow.includes("if-no-files-found: ignore"));
});

test("vectoripc stays feature-OFF by default in both native manifests", () => {
  assert.ok(cargoTauri.includes('vectoripc = ["dep:vectoripc", "dep:task-ipc-contract"]'));
  assert.ok(cargoTauri.includes('vectoripc = { version = "0.1.4", path = "../crates/vectoripc", optional = true }'));
  assert.ok(!cargoTauri.includes('default = ["vectoripc"]'));
  assert.ok(cargoMcp.includes('vectoripc = ["dep:vectoripc"]'));
  assert.ok(cargoMcp.includes('vectoripc = { version = "0.1.4", path = "../crates/vectoripc", optional = true }'));
  assert.ok(!cargoMcp.includes('default = ["vectoripc"]'));
});
