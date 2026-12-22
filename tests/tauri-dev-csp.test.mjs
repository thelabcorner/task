import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import react from "@vitejs/plugin-react";

const dev = JSON.parse(await readFile(new URL("../src-tauri/tauri.dev.conf.json", import.meta.url), "utf8"));
const production = JSON.parse(await readFile(new URL("../src-tauri/tauri.conf.json", import.meta.url), "utf8"));
const html = await readFile(new URL("../index.html", import.meta.url), "utf8");

test("Tauri dev CSP admits only Vite React's current inline preamble", () => {
  const preamble = react.preambleCode.replace("__BASE__", "/");
  const hash = createHash("sha256").update(preamble, "utf8").digest("base64");
  const directives = dev.app.security.csp.split(";").map(value => value.trim());
  const scriptSrc = directives.find(value => value.startsWith("script-src "));
  const connectSrc = directives.find(value => value.startsWith("connect-src "));

  assert.ok(scriptSrc, "dev CSP must declare script-src explicitly");
  assert.ok(scriptSrc.includes(`'sha256-${hash}'`),
    "the inline Vite React preamble hash must match the installed plugin");
  assert.ok(!scriptSrc.includes("'unsafe-inline'"),
    "dev CSP must not allow arbitrary inline scripts");
  const hmr = new URL(production.build.devUrl);
  hmr.protocol = "ws:";
  assert.ok(connectSrc?.split(/\s+/).includes(hmr.origin),
    "Vite HMR needs its local WebSocket origin in dev");
});

test("development CSP allowances do not enter the production configuration", () => {
  const csp = production.app.security.csp;
  assert.ok(!csp.includes("sha256-"));
  assert.ok(!csp.includes("ws://"));
});

test("Vite and Tauri share the explicit loopback development endpoint", async () => {
  const vite = await readFile(new URL("../vite.config.ts", import.meta.url), "utf8");
  const url = new URL(production.build.devUrl);
  assert.equal(url.hostname, "127.0.0.1");
  assert.match(vite, new RegExp("port: " + url.port + "\\b"));
  assert.match(vite, /host: host \|\| "127\.0\.0\.1"/);
  assert.match(vite, /strictPort: true/);
});

test("startup diagnostics load before React and static startup feedback exists", async () => {
  const diagnostics = html.indexOf('src="/src/startup-diagnostics.ts"');
  assert(diagnostics >= 0 && !html.includes('src="/src/main.tsx"'), "only the standalone bootstrap is an HTML entry");
  const source = await readFile(new URL("../src/startup-diagnostics.ts", import.meta.url), "utf8");
  assert(source.indexOf("const watchdog") < source.indexOf('import("./main")'));
  assert.match(source, /import\("\.\/main"\)/);
  assert.match(html, /id="task-boot-status"/);
});
