import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const workflow=readFileSync(new URL("../.github/workflows/native-transport.yml",import.meta.url),"utf8");

test("native Windows workflow selects GitHub hosted Windows and preserves guarded checkout",()=>{
  assert.match(workflow,/runs-on: windows-latest/);
  assert.match(workflow,/uses: actions\/checkout@v4/);
  assert.match(workflow,/cargo check --locked/);
  assert.match(workflow,/pnpm install --frozen-lockfile/);
  assert.match(workflow,/pnpm build/);
  assert.doesNotMatch(workflow,/continue-on-error:\s*true/);
});

test("both Task and MCP feature OFF/ON modes are compiled without promoting default transport",()=>{
  for(const manifest of ["src-tauri/Cargo.toml","agent-mcp/Cargo.toml"]) {
    assert.ok(workflow.includes(`--manifest-path ${manifest} --no-default-features`));
    assert.ok(workflow.includes(`--manifest-path ${manifest} --features vectoripc`));
  }
  assert.match(workflow,/sourceScope = "Task checkout shipping vendor; not isolated W17 candidate"/);
  assert.match(workflow,/releaseCertified = \$false/);
  assert.match(workflow,/installerTested = \$false/);
  assert.match(workflow,/webview2AppE2ETested = \$false/);
});

test("hosted test runs actual AgentAccess and native fault suites serially, not only synthetic echo",()=>{
  assert.match(workflow,/agent_bridge::tests:: -- --test-threads=1/);
  assert.match(workflow,/vectoripc_server::tests:: -- --test-threads=1/);
  assert.match(workflow,/vectoripc-server-adapter-fixture\/Cargo.toml --lib -- --test-threads=1/);
  assert.match(workflow,/actions\/upload-artifact@v4/);
  assert.match(workflow,/Get-FileHash src-tauri\/target\/release\/task.exe/);
  assert.match(workflow,/Get-FileHash agent-mcp\/target\/release\/task-mcp.exe/);
});

test("workflow does not invent an approved native v0.1.4 tag or a WebView2 NSIS certificate",()=>{
  assert.doesNotMatch(workflow,/\bgh release create\b/);
  assert.doesNotMatch(workflow,/\bgit tag\b/);
  assert.doesNotMatch(workflow,/--sign-release/);
});
