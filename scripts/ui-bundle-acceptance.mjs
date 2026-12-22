import { spawn, spawnSync } from "node:child_process";
import {
  closeSync, createWriteStream, existsSync, mkdirSync, openSync,
  readFileSync, readdirSync, statSync, unlinkSync, writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { join, relative, resolve, sep } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { assertReleaseRuntime } from "./assert-release-runtime.mjs";
import {
  assetPathFromReference, compareAssetIdentity, currentAssetPaths,
  discoverNativeExecutables, fingerprintDist, fingerprintSources,
  inspectNativeExecutable, inspectTauriBuildConfig, isLocalRequest,
  measuredUtilityValues, newestSourceMtime, parseArgs, parseIndexAssets,
  sha256File, sourceFiles, utilityFixture, verificationStatement,
  UTILITY_VALUES,
} from "./ui-bundle-acceptance-lib.mjs";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const MAIN = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

function iso(milliseconds) {
  return Number.isFinite(milliseconds) ? new Date(milliseconds).toISOString() : null;
}

function ensure(condition, message) {
  if (!condition) throw new Error(message);
}

function note(summary, name, detail = {}) {
  summary.checks.push({name, ok: true, ...detail});
}

function recordError(summary, error) {
  summary.errors.push({
    name: error.name ?? "Error",
    message: error.message ?? String(error),
    code: error.code ?? null,
    exitCode: error.exitCode ?? null,
    stack: error.stack ?? null,
  });
}

function productionEnv() {
  const env = {...process.env, NODE_ENV: "production", BABEL_ENV: "production"};
  delete env.VITE_USER_NODE_ENV;
  return env;
}

async function acquireLock(lockPath, waitMs) {
  mkdirSync(resolve(lockPath, ".."), {recursive: true});
  const deadline = Date.now() + waitMs;
  for (;;) {
    try {
      const descriptor = openSync(lockPath, "wx");
      writeFileSync(descriptor, JSON.stringify({
        pid: process.pid, startedAt: new Date().toISOString(),
      }));
      closeSync(descriptor);
      return () => {
        try {
          const owner = JSON.parse(readFileSync(lockPath, "utf8"));
          if (owner.pid === process.pid) unlinkSync(lockPath);
        } catch {}
      };
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      let stale = false;
      try {
        const owner = JSON.parse(readFileSync(lockPath, "utf8"));
        const age = Date.now() - statSync(lockPath).mtimeMs;
        stale = !Number.isInteger(owner.pid) || !pidAlive(owner.pid) || age > 6 * 60 * 60 * 1000;
      } catch {
        stale = true;
      }
      if (stale) {
        try { unlinkSync(lockPath); } catch {}
        continue;
      }
      if (Date.now() >= deadline) {
        throw new Error(`Another ui-bundle-acceptance run owns ${lockPath}`);
      }
      await sleep(300);
    }
  }
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

function killTree(child) {
  if (!child?.pid) return;
  try { child.kill(); } catch {}
  if (process.platform === "win32") {
    try {
      spawnSync("taskkill", ["/pid", String(child.pid), "/t", "/f"], {
        windowsHide: true, stdio: "ignore",
      });
    } catch {}
  }
}

function readTail(path, lines = 40) {
  try {
    return readFileSync(path, "utf8").split(/\r?\n/).slice(-lines).join("\n");
  } catch {
    return "";
  }
}

function runLogged(command, args, {cwd, env, timeoutMs, logPath}) {
  return new Promise((resolvePromise, reject) => {
    const stream = createWriteStream(logPath);
    const child = spawn(command, args, {
      cwd, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
    });
    const chunks = [];
    let settled = false;
    let timedOut = false;
    const onData = chunk => {
      stream.write(chunk);
      chunks.push(chunk);
      if (chunks.length > 400) chunks.shift();
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
    }, timeoutMs);
    const finish = result => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      stream.end();
      resolvePromise(result);
    };
    child.on("error", error => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      stream.end();
      reject(error);
    });
    child.on("close", (code, signal) => finish({
      code, signal, timedOut, output: Buffer.concat(chunks).toString("utf8"),
    }));
  });
}

async function stopServer(child, stream) {
  if (!child) return;
  if (child.exitCode === null && child.signalCode === null) {
    try { child.kill(); } catch {}
    const deadline = Date.now() + 4000;
    while (Date.now() < deadline && child.exitCode === null && child.signalCode === null) {
      await sleep(100);
    }
    if (child.exitCode === null && child.signalCode === null) killTree(child);
  }
  try { stream.end(); } catch {}
}

function freePort() {
  return new Promise((resolvePromise, reject) => {
    const server = createServer();
    server.unref();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolvePromise(port));
    });
  });
}

async function startPreviewServer(port, runDir, options, summary) {
  const logPath = join(runDir, "vite-preview.log");
  summary.artifacts.serverLog = relative(ROOT, logPath);
  const stream = createWriteStream(logPath);
  const child = spawn(process.execPath, [
    join(ROOT, "node_modules/vite/bin/vite.js"),
    "preview", "--host", "127.0.0.1", "--port", String(port), "--strictPort",
  ], {
    cwd: ROOT, env: productionEnv(), windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.pipe(stream);
  child.stderr.pipe(stream);
  let exited = false;
  child.once("exit", () => { exited = true; });
  const origin = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + Math.max(options.timeoutMs, 15000);
  while (Date.now() < deadline) {
    if (exited) break;
    try {
      const response = await fetch(origin + "/", {signal: AbortSignal.timeout(1000)});
      if (response.ok) {
        const html = await response.text();
        if (/id=["']root["']/.test(html)) {
          return {
            child, origin, logPath,
            stop: () => stopServer(child, stream),
          };
        }
      }
    } catch {}
    await sleep(150);
  }
  killTree(child);
  stream.end();
  const error = new Error(
    `Vite preview did not become ready at ${origin}. ${readTail(logPath)}`);
  error.exitCode = 1;
  throw error;
}

async function settleSources(options, summary) {
  const startedAt = Date.now();
  let last = null;
  let lastChange = Date.now();
  for (;;) {
    const files = sourceFiles(ROOT);
    const fingerprint = fingerprintSources(files);
    if (!last || fingerprint.digest !== last.digest) {
      last = fingerprint;
      lastChange = Date.now();
    }
    summary.source.files = fingerprint.files;
    summary.source.bytes = fingerprint.bytes;
    summary.source.newestMtime = iso(newestSourceMtime(files));
    if (Date.now() - lastChange >= options.settleMs) {
      summary.source.settle = {
        waitedMs: Date.now() - startedAt,
        stableForMs: Date.now() - lastChange,
        digest: fingerprint.digest,
      };
      return fingerprint;
    }
    if (Date.now() - startedAt >= options.settleTimeoutMs) {
      const error = new Error(
        `Source files were still changing after ${options.settleTimeoutMs}ms. ` +
        "Refusing to build a moving target. Re-run later or pass --existing-dist.");
      error.exitCode = 3;
      throw error;
    }
    await sleep(Math.min(500, Math.max(100, Math.floor(options.settleMs / 4))));
  }
}

async function buildFresh(options, runDir, summary, baseline) {
  let settled = baseline;
  for (let attempt = 1; attempt <= options.buildAttempts; attempt++) {
    const logPath = join(runDir, `build-${attempt}.log`);
    summary.artifacts.buildLogs.push(relative(ROOT, logPath));
    const startedAt = Date.now();
    const result = await runLogged(process.execPath, [join(ROOT, "scripts/build.mjs")], {
      cwd: ROOT, env: productionEnv(), timeoutMs: options.buildTimeoutMs, logPath,
    });
    if (result.timedOut) {
      const error = new Error(
        `Production build timed out after ${options.buildTimeoutMs}ms. See ${relative(ROOT, logPath)}`);
      error.exitCode = 1;
      throw error;
    }
    if (result.code !== 0) {
      const error = new Error(
        `Production build exited ${result.code}. See ${relative(ROOT, logPath)}\n` +
        readTail(logPath, 60));
      error.exitCode = 1;
      throw error;
    }
    const after = sourceFiles(ROOT);
    const post = fingerprintSources(after);
    summary.dist.attempt = attempt;
    summary.dist.buildDurationMs = Date.now() - startedAt;
    summary.dist.builtAt = iso(Date.now());
    summary.dist.sourceDigest = post.digest;
    if (post.digest === settled.digest) {
      summary.dist.built = true;
      note(summary, "production-build", {
        attempt, durationMs: summary.dist.buildDurationMs, files: post.files,
      });
      return post;
    }
    summary.source.changedDuringBuild = true;
    if (attempt === options.buildAttempts) {
      const error = new Error(
        "Source files changed while the production bundle was being built; " +
        "the dist does not provably match current source.");
      error.exitCode = 3;
      throw error;
    }
    settled = await settleSources(options, summary);
  }
  throw new Error("Unreachable build state");
}

async function launchBrowser() {
  const candidates = [
    process.env.TASK_BROWSER_PATH,
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    process.env.LOCALAPPDATA
      ? join(process.env.LOCALAPPDATA, "Google", "Chrome", "Application", "chrome.exe")
      : null,
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  ].filter(Boolean);
  const executablePath = candidates.find(candidate => existsSync(candidate));
  ensure(executablePath,
    "No system Chrome or Edge executable found. Set TASK_BROWSER_PATH.");
  const browser = await chromium.launch({
    executablePath,
    headless: true,
    args: [
      "--no-first-run", "--no-default-browser-check", "--disable-extensions",
      "--disable-background-networking", "--disable-component-update",
      "--disable-sync",
    ],
  });
  return {browser, executablePath};
}

function instrument(page, origin) {
  const state = {
    pageErrors: [], consoleErrors: [], failedRequests: [],
    externalRequests: [], badResponses: [],
  };
  page.on("pageerror", error => state.pageErrors.push(error.stack || error.message));
  page.on("console", message => {
    if (message.type() === "error") state.consoleErrors.push(message.text());
  });
  page.on("requestfailed", request => state.failedRequests.push({
    url: request.url(), error: request.failure()?.errorText ?? "unknown",
  }));
  page.on("request", request => {
    if (!isLocalRequest(request.url(), origin)) state.externalRequests.push(request.url());
  });
  page.on("response", response => {
    const url = response.url();
    if (!isLocalRequest(url, origin) || response.status() < 400) return;
    try {
      if (new URL(url).pathname === "/favicon.ico") return;
    } catch {}
    state.badResponses.push({url, status: response.status()});
  });
  return state;
}

function assertClean(state, label) {
  const consoleErrors = state.consoleErrors.filter(message =>
    !/Failed to load resource: the server responded with a status of [45]\d\d/.test(message));
  const problems = [
    ...state.pageErrors.map(message => `${label} pageerror: ${message}`),
    ...consoleErrors.map(message => `${label} console.error: ${message}`),
    ...state.failedRequests.map(item => `${label} request failed: ${item.url} (${item.error})`),
    ...state.externalRequests.map(url => `${label} non-local request: ${url}`),
    ...state.badResponses.map(item => `${label} HTTP ${item.status}: ${item.url}`),
  ];
  ensure(problems.length === 0, problems.join("\n"));
}

async function captureFailure(page, runDir, name, summary) {
  if (!page) return;
  try {
    const screenshot = join(runDir, `failure-${name}.png`);
    await page.screenshot({path: screenshot});
    summary.artifacts.screenshots.push(relative(ROOT, screenshot));
  } catch {}
  try {
    const snapshot = join(runDir, `failure-${name}.html`);
    writeFileSync(snapshot, await page.content());
    summary.artifacts.htmlSnapshots.push(relative(ROOT, snapshot));
  } catch {}
}

async function verifyStaticBundle(distDir, origin, summary) {
  const indexPath = join(distDir, "index.html");
  const html = readFileSync(indexPath, "utf8");
  ensure(/id=["']root["']/.test(html), "dist/index.html has no React root element");
  ensure(!/(?:src|href)=["'](?:https?:)?\/\//i.test(html),
    "dist/index.html references an external URL");
  ensure(!/\/src\/|@vite\/client|\/vite\/client/.test(html),
    "dist/index.html references Vite dev-server source assets");
  const references = parseIndexAssets(html);
  ensure(references.some(reference => reference.kind === "script" && reference.module),
    "dist/index.html has no module script");
  ensure(references.some(reference => reference.kind === "style"),
    "dist/index.html has no stylesheet");
  const checked = [];
  for (const reference of references) {
    const path = assetPathFromReference(reference.url);
    ensure(!path.startsWith("/src/"), `Bundle references source path ${path}`);
    const absolute = resolve(distDir, "." + path);
    ensure(absolute.startsWith(resolve(distDir) + sep),
      `Asset path escapes dist: ${path}`);
    ensure(existsSync(absolute), `Referenced ${reference.kind} is missing: ${path}`);
    const response = await fetch(origin + path, {signal: AbortSignal.timeout(5000)});
    ensure(response.ok, `HTTP ${response.status} for ${path}`);
    const contentType = response.headers.get("content-type") ?? "";
    if (reference.kind === "style") {
      ensure(/text\/css/i.test(contentType), `Wrong content type for ${path}: ${contentType}`);
    } else {
      ensure(/javascript|ecmascript/i.test(contentType),
        `Wrong content type for ${path}: ${contentType}`);
    }
    checked.push({kind: reference.kind, path, bytes: statSync(absolute).size});
    await response.arrayBuffer();
  }
  const assetsDir = join(distDir, "assets");
  const jsFiles = readdirSync(assetsDir).filter(name => name.endsWith(".js"));
  ensure(jsFiles.length >= 10, `Too few JavaScript chunks in dist: ${jsFiles.length}`);
  const chunkCount = assertReleaseRuntime(distDir);
  const marker = "CPU utility (PDH)";
  const markerFound = jsFiles.some(name =>
    readFileSync(join(assetsDir, name), "utf8").includes(marker));
  ensure(markerFound, "Built JavaScript lacks the CPU Utility implementation");
  const entryReference = references.find(reference =>
    reference.kind === "script" && reference.module);
  const styleReference = references.find(reference => reference.kind === "style");
  const entryPath = assetPathFromReference(entryReference.url);
  const stylePath = styleReference ? assetPathFromReference(styleReference.url) : null;
  const entryHash = sha256File(resolve(distDir, "." + entryPath));
  const styleHash = stylePath
    ? sha256File(resolve(distDir, "." + stylePath)) : null;
  const distFingerprint = fingerprintDist(distDir);
  summary.dist.indexMtime = iso(statSync(indexPath).mtimeMs);
  summary.dist.distDigest = distFingerprint.digest;
  summary.dist.distFiles = distFingerprint.files;
  summary.dist.distBytes = distFingerprint.bytes;
  summary.dist.assets = {
    javascriptChunks: jsFiles.length,
    releaseRuntimeChunks: chunkCount,
    cpuUtilityMarker: markerFound,
    totalBytes: checked.reduce((sum, item) => sum + item.bytes, 0),
  };
  summary.provenance = {
    source: {
      digest: summary.source.settle?.digest ?? summary.source.digest ?? null,
      files: summary.source.files ?? null,
      bytes: summary.source.bytes ?? null,
      newestMtime: summary.source.newestMtime ?? null,
    },
    dist: {
      digest: distFingerprint.digest,
      files: distFingerprint.files,
      bytes: distFingerprint.bytes,
      indexHtml: {sha256: sha256File(indexPath).sha256, bytes: statSync(indexPath).size},
      entryScript: {path: entryPath, ...entryHash},
      stylesheet: stylePath ? {path: stylePath, ...styleHash} : null,
    },
    build: {
      built: summary.dist.built === true,
      builtAt: summary.dist.builtAt ?? null,
      sourceDigest: summary.dist.sourceDigest ?? null,
      buildDurationMs: summary.dist.buildDurationMs ?? null,
    },
    nativeBuildConfig: inspectTauriBuildConfig(ROOT),
  };
  note(summary, "static-bundle", {
    references: checked,
    javascriptChunks: jsFiles.length,
    releaseRuntimeChunks: chunkCount,
    cpuUtilityMarker: markerFound,
  });
}

function verifyNativeExecutables(options, summary, distDir) {
  if (options.skipNativeExe) {
    summary.native = {
      skipped: true,
      inspected: false,
      skew: false,
      note: "Skipped by --skip-native-exe; no native executable identity was checked.",
    };
    note(summary, "native-exe-identity", {skipped: true});
    return;
  }
  const discovery = discoverNativeExecutables(ROOT, options.nativeExes);
  if (!discovery.paths.length) {
    summary.native = {
      source: discovery.source,
      inspected: false,
      skew: false,
      executables: [],
      note: "No native release executable found; installed WebView2 parity remains NOT TESTED.",
    };
    note(summary, "native-exe-identity", {found: 0, source: discovery.source});
    return;
  }
  const currentAssets = currentAssetPaths(distDir);
  const executables = [];
  for (const path of discovery.paths) {
    const native = inspectNativeExecutable(path, ROOT);
    const comparison = compareAssetIdentity(currentAssets, native);
    executables.push({...native, comparison});
    note(summary, "native-exe-identity", {
      path: native.path,
      sha256: native.sha256,
      match: comparison.match,
      currentEntry: comparison.currentEntry,
      embeddedEntryScripts: comparison.embeddedEntryScripts,
      staleEmbeddedEntries: comparison.staleEmbeddedEntries,
    });
  }
  summary.native = {
    source: discovery.source,
    inspected: true,
    skew: executables.some(executable => !executable.comparison.match),
    comparedAssetCount: currentAssets.length,
    executables,
    note: "Read-only scan of embedded asset strings; the executable was not launched. " +
      "Installed WebView2 parity remains NOT TESTED.",
  };
}

async function verifyProcesses(browser, origin, options, runDir, summary) {
  const context = await browser.newContext({
    viewport: {width: 1440, height: 900}, serviceWorkers: "block",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(options.timeoutMs);
  const state = instrument(page, origin);
  try {
    await page.goto(origin + "/?processes=20000", {waitUntil: "domcontentloaded"});
    await page.getByRole("heading", {name: "Processes", exact: true}).waitFor();
    await page.waitForFunction(() =>
      document.querySelector(".data-panel-foot")?.textContent?.includes("20,000 of 20,000"),
    null, {timeout: options.timeoutMs});
    const headers = page.locator(".process-table-head [data-column-key]");
    const keys = () => headers.evaluateAll(items =>
      items.map(node => node.dataset.columnKey));
    const initialKeys = await keys();
    ensure(initialKeys.length >= 4, `Essential process columns missing: ${initialKeys}`);
    for (const key of ["name", "pid", "cpu", "memory"]) {
      ensure(initialKeys.includes(key), `Missing essential process column ${key}`);
    }
    const initialRows = await page.locator(".process-row").count();
    ensure(initialRows > 0 && initialRows < 80,
      `20k virtual row budget invalid at rest: ${initialRows}`);
    await page.locator(".process-table-scroll").evaluate(node => {
      node.scrollTop = node.scrollHeight / 2;
    });
    await page.waitForFunction(() =>
      (document.querySelector(".process-table-scroll")?.scrollTop ?? 0) > 10000,
    null, {timeout: options.timeoutMs});
    const scrolledRows = await page.locator(".process-row").count();
    ensure(scrolledRows > 0 && scrolledRows < 80,
      `20k virtual row budget invalid after scroll: ${scrolledRows}`);
    ensure(await page.locator(".data-panel-foot").innerText()
      .then(text => text.includes("20,000 of 20,000")),
    "20k fixture footer changed after scroll");
    note(summary, "processes-20k", {initialRows, scrolledRows, columns: initialKeys.length});

    const columnMenu = page.getByRole("menu", {name: "Process columns"});
    await page.getByRole("button", {name: /^Columns/}).click();
    await columnMenu.getByRole("menuitem", {name: /Show advanced process columns/}).click();
    const advancedKeys = await keys();
    ensure(advancedKeys.length === 19,
      `Advanced column preference did not expose 19 columns: ${advancedKeys.length}`);
    for (const key of ["threadCount", "handleCount", "basePriority", "sessionId",
      "workingSet", "pageFaults", "virtualMemory", "cycleCpu", "cpuTimeMs"]) {
      ensure(advancedKeys.includes(key), `Advanced column missing: ${key}`);
    }
    note(summary, "process-columns-advanced", {columns: advancedKeys.length});

    await page.getByRole("button", {name: "Performance", exact: true}).click();
    await page.locator(".performance-workspace").waitFor();
    await page.getByRole("button", {name: "Processes", exact: true}).click();
    await page.getByRole("heading", {name: "Processes", exact: true}).waitFor();
    await page.waitForFunction(() => document.querySelectorAll(".process-row").length > 0);
    ensure((await keys()).length === 19,
      "Process column preference was lost during Processes/Performance navigation");
    note(summary, "process-navigation", {roundTrip: "Processes/Performance/Processes"});

    await page.reload({waitUntil: "domcontentloaded"});
    await page.getByRole("heading", {name: "Processes", exact: true}).waitFor();
    await page.waitForFunction(() => document.querySelectorAll(".process-row").length > 0);
    ensure((await keys()).length === 19,
      "Process column preference did not survive reload");
    note(summary, "process-preference-reload", {columns: (await keys()).length});

    await page.getByRole("button", {name: /^Columns/}).click();
    await columnMenu.getByRole("menuitem", {name: /Reset to essential columns/}).click();
    const resetKeys = await keys();
    ensure(resetKeys.length === 4,
      `Reset to essential columns did not restore 4 columns: ${resetKeys.length}`);
    ensure((await page.locator(".process-row").first().locator(".process-cell").count()) === 4,
      "Rendered process row cells do not match the essential column set");
    note(summary, "process-columns-reset", {columns: resetKeys.length});
    assertClean(state, "processes");
  } catch (error) {
    await captureFailure(page, runDir, "processes", summary);
    throw error;
  } finally {
    await context.close();
  }
}

function installTauriFixture({history, snapshot}) {
  let callback = 0;
  window.__bundleAcceptanceCalls = {compact: 0, forensic: 0, delta: 0};
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {unregisterListener: () => {}};
  window.__TAURI_INTERNALS__ = {
    transformCallback: () => ++callback,
    unregisterCallback: () => {},
    convertFileSrc: path => path,
    invoke: async (command, args) => {
      if (command === "get_graph_history_since") {
        window.__bundleAcceptanceCalls.compact++;
        return history;
      }
      if (command === "get_history_since") {
        window.__bundleAcceptanceCalls.forensic++;
        return [];
      }
      if (command === "get_process_snapshot_delta") {
        window.__bundleAcceptanceCalls.delta++;
        return (args?.sequence ?? 0) < history.length
          ? {kind: "full", data: snapshot} : null;
      }
      if (command.startsWith("plugin:")) return 0;
      if (command === "get_process_icons") return [];
      return null;
    },
  };
}

async function openFixturePage(browser, origin, options, withUtility) {
  const context = await browser.newContext({
    viewport: {width: 1400, height: 900}, serviceWorkers: "block",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(options.timeoutMs);
  await page.addInitScript(installTauriFixture, utilityFixture(withUtility));
  const state = instrument(page, origin);
  await page.goto(origin + "/", {waitUntil: "domcontentloaded"});
  await page.waitForFunction(() =>
    (window.__bundleAcceptanceCalls?.compact ?? 0) >= 1,
  null, {timeout: options.timeoutMs});
  await page.getByRole("button", {name: "Performance", exact: true}).click();
  await page.locator("canvas.performance-canvas").waitFor();
  await page.locator(".performance-graph-axis-foot").waitFor();
  return {context, page, state};
}

async function verifyCpuUtility(browser, origin, options, runDir, summary) {
  const measured = measuredUtilityValues(true);
  ensure(measured.length === 4, `Utility fixture measured count changed: ${measured.length}`);
  ensure(Math.max(...measured) === 142.5, "Utility fixture no longer contains >100 percent");
  let page;
  try {
    const opened = await openFixturePage(browser, origin, options, true);
    page = opened.page;
    const heading = page.locator(".performance-graph-identity h3");
    const graph = page.locator(".performance-graph");
    const axisHead = page.locator(".performance-graph-axis-head");
    const axisFoot = page.locator(".performance-graph-axis-foot");
    const timeButton = page.getByRole("button", {name: /Show CPU time history/});
    const utilityButton = page.getByRole("button", {name: /Show CPU utility \(PDH\) history/});
    ensure((await heading.innerText()) === "CPU utilization",
      "CPU graph did not default to measured Time");
    ensure((await graph.getAttribute("data-percent-max")) === "100",
      "Time chart ceiling is not 100");
    ensure((await timeButton.getAttribute("aria-pressed")) === "true",
      "Time source is not pressed by default");
    ensure(/6 measured samples/.test(await axisFoot.innerText()),
      "Time fixture did not count all six measured samples");
    await utilityButton.click();
    await heading.getByText("CPU utility (PDH)").waitFor();
    ensure((await graph.getAttribute("data-percent-max")) === "143",
      "Utility chart did not expand above 100 percent");
    const head = await axisHead.innerText();
    ensure(/Peak 143%/.test(head), "Utility peak label is wrong");
    ensure(/machine-wide; not per logical CPU/.test(head),
      "Utility machine-wide label is missing");
    ensure(/1 reduced-cadence samples/.test(head),
      "Reduced-cadence Utility sample count is missing");
    const foot = await axisFoot.innerText();
    ensure(/4 measured samples/.test(foot),
      "Sparse Utility history was interpolated or miscounted");
    ensure((await graph.getAttribute("data-mode")) === "overall",
      "Utility graph is not machine-wide overall mode");
    ensure((await page.locator(".performance-canvas").getAttribute("data-tiles")) === "1",
      "Utility graph rendered a per-core tile matrix");
    ensure(/4 measured samples, machine-wide/.test(
      await utilityButton.getAttribute("aria-label") ?? ""),
    "Utility accessible label does not state measured/gap/machine-wide semantics");
    note(summary, "cpu-utility", {
      measuredSamples: measured.length, percentCeiling: 143,
      gaps: UTILITY_VALUES.length - measured.length,
      reducedCadence: 1, machineWide: true,
    });
    assertClean(opened.state, "cpu-utility");
    await opened.context.close();
    page = null;

    const missing = await openFixturePage(browser, origin, options, false);
    page = missing.page;
    const unavailable = page.getByRole("button",
      {name: /CPU utility \(PDH\) unavailable/});
    ensure(await unavailable.isDisabled(),
      "Missing Utility history must disable the Utility source");
    ensure(/No measured Windows PDH % Processor Utility samples yet/.test(
      await unavailable.getAttribute("title") ?? ""),
    "Missing Utility source lacks its explicit explanation");
    ensure((await page.locator(".performance-graph-identity h3").innerText()) ===
      "CPU utilization", "Missing Utility history did not keep Time selected");
    ensure((await page.locator(".performance-graph").getAttribute("data-percent-max")) === "100",
      "Missing Utility history changed the Time ceiling");
    note(summary, "cpu-utility-unavailable", {disabled: true, fallback: "time"});
    assertClean(missing.state, "cpu-utility-missing");
    await missing.context.close();
    page = null;
  } catch (error) {
    await captureFailure(page, runDir, "cpu-utility", summary);
    throw error;
  }
}

function createSummary(options, startedAt) {
  return {
    tool: "ui-bundle-acceptance",
    startedAt: startedAt.toISOString(),
    finishedAt: null,
    host: {platform: process.platform, arch: process.arch, node: process.version},
    options,
    result: null,
    exitCode: null,
    source: {},
    dist: {},
    provenance: {},
    native: {},
    server: null,
    browser: null,
    checks: [],
    errors: [],
    artifacts: {
      runDir: null, buildLogs: [], serverLog: null,
      screenshots: [], htmlSnapshots: [], summary: null,
    },
    verification: {},
  };
}

async function runAcceptance(options, runDir, summary) {
  let server;
  let browserHandle;
  let baseline = null;
  try {
    const distDir = resolve(ROOT, options.dist);
    const files = sourceFiles(ROOT);
    const initialFingerprint = fingerprintSources(files);
    summary.source = {
      ...summary.source,
      files: initialFingerprint.files,
      bytes: initialFingerprint.bytes,
      digest: initialFingerprint.digest,
      newestMtime: iso(newestSourceMtime(files)),
    };
    baseline = initialFingerprint;
    if (options.existingDist) {
      summary.source.settle = "skipped (--existing-dist)";
      note(summary, "existing-dist", {explicit: true});
    } else {
      baseline = await settleSources(options, summary);
      note(summary, "source-settled", summary.source.settle);
      baseline = await buildFresh(options, runDir, summary, baseline);
    }
    ensure(existsSync(join(distDir, "index.html")),
      `Missing ${relative(ROOT, join(distDir, "index.html"))}`);
    const distIndexMtime = statSync(join(distDir, "index.html")).mtimeMs;
    const currentFiles = sourceFiles(ROOT);
    const currentNewest = newestSourceMtime(currentFiles);
    const stale = distIndexMtime < currentNewest - 1000;
    summary.dist = {
      ...summary.dist,
      path: relative(ROOT, distDir) || ".",
      indexMtime: iso(distIndexMtime),
      newestSourceMtime: iso(currentNewest),
      stale,
    };
    if (stale) {
      console.error(
        `WARNING: dist is older than current source (${summary.dist.indexMtime} < ` +
        `${summary.dist.newestSourceMtime}). Browser checks describe the stale artifact.`);
      note(summary, "dist-freshness", {stale: true});
    } else {
      note(summary, "dist-freshness", {stale: false});
    }

    const port = options.port || await freePort();
    server = await startPreviewServer(port, runDir, options, summary);
    summary.server = {origin: server.origin, pid: server.child.pid, mode: "vite-preview"};
    note(summary, "preview-server", {origin: server.origin, pid: server.child.pid});

    await verifyStaticBundle(distDir, server.origin, summary);
    verifyNativeExecutables(options, summary, distDir);
    browserHandle = await launchBrowser();
    summary.browser = {
      executablePath: browserHandle.executablePath, headless: true,
      isolatedProfile: true,
    };
    note(summary, "browser-launch", {executablePath: browserHandle.executablePath});
    await verifyProcesses(browserHandle.browser, server.origin, options, runDir, summary);
    await verifyCpuUtility(browserHandle.browser, server.origin, options, runDir, summary);

    const endFiles = sourceFiles(ROOT);
    const endFingerprint = fingerprintSources(endFiles);
    if (baseline && baseline.digest !== endFingerprint.digest) {
      summary.source.changedDuringRun = true;
      summary.errors.push({
        name: "SourceChanged",
        message: "Source changed after the bundle was built; the browser results " +
          "describe the built artifact, not the current worktree.",
        code: null,
        exitCode: 5,
        stack: null,
      });
    }

    const nativeSkew = summary.native?.skew === true;
    if (summary.source.changedDuringRun) {
      summary.result = "SOURCE_CHANGED";
      summary.exitCode = 5;
    } else if (stale) {
      summary.result = options.allowStale ? "PASS_STALE_DIST" : "STALE_DIST";
      summary.exitCode = options.allowStale ? 0 : 4;
    } else if (nativeSkew) {
      summary.result = "ARTIFACT_SKEW";
      summary.exitCode = 6;
    } else {
      summary.result = "PASS";
      summary.exitCode = 0;
    }
    return summary.exitCode;
  } catch (error) {
    recordError(summary, error);
    summary.result = summary.result ?? "FAIL";
    summary.exitCode = summary.exitCode ?? error.exitCode ?? 1;
    return summary.exitCode;
  } finally {
    await browserHandle?.browser.close().catch(() => {});
    if (server) {
      if (options.keepServer) {
        summary.server.keptRunning = true;
      } else {
        await server.stop();
        summary.server.stopped = true;
      }
    }
    summary.finishedAt = new Date().toISOString();
  }
}

function finalizeSummary(runDir, summary) {
  const stale = summary.dist.stale === true;
  const failed = summary.result === "FAIL";
  const nativeSkew = summary.native?.skew === true;
  const nativeStatus = summary.native?.skipped ? "SKIPPED" :
    summary.native?.inspected ? (nativeSkew ? "MISMATCH" : "MATCH") : "NOT AVAILABLE";
  summary.verification = {
    staticBundle: failed ? "FAILED" : stale ? "verified against stale dist" : "verified",
    browser: failed ? "FAILED" : stale ? "verified against stale dist" : "verified",
    currentSourceBundle: stale || summary.source.changedDuringRun ? "NO" : "YES",
    nativeExeAssetIdentity: nativeStatus,
    nativeExeEvidence: summary.native?.note ?? null,
    installedTauriWebView2: "NOT TESTED",
    signedNativePackage: "NOT TESTED",
    statement: verificationStatement(summary),
  };
  const summaryPath = join(runDir, "summary.json");
  summary.artifacts.summary = relative(ROOT, summaryPath);
  writeFileSync(summaryPath, JSON.stringify(summary, null, 2));
  console.log(JSON.stringify({
    result: summary.result,
    exitCode: summary.exitCode,
    verification: summary.verification,
    source: summary.source,
    dist: summary.dist,
    provenance: summary.provenance,
    native: summary.native,
    server: summary.server,
    browser: summary.browser,
    checks: summary.checks,
    errors: summary.errors,
    artifacts: summary.artifacts,
  }, null, 2));
}

function printUsage() {
  console.log([
    "Usage: node scripts/ui-bundle-acceptance.mjs [options]",
    "",
    "  --existing-dist        Serve the current dist without building",
    "  --allow-stale          Exit 0 even when dist is older than source",
    "  --dist <path>          Dist directory (default: dist)",
    "  --port <port>          Preview port (default: free local port)",
    "  --settle-ms <ms>       Required source quiet window (default: 4000)",
    "  --settle-timeout-ms    Max wait for source quiet (default: 30000)",
    "  --build-timeout-ms     Build timeout (default: 180000)",
    "  --timeout-ms <ms>      Browser wait timeout (default: 20000)",
    "  --build-attempts <n>   Rebuild attempts on source change (default: 2)",
    "  --lock-wait-ms <ms>    Wait for another harness instance (default: 120000)",
    "  --artifacts <path>     Artifact root (default: artifacts/ui-bundle-acceptance)",
    "  --native-exe <path>    Inspect a specific native exe (repeatable)",
    "  --skip-native-exe      Skip read-only native exe asset identity",
    "  --keep-server          Leave this harness's own preview server running",
  ].join("\n"));
}

async function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    printUsage();
    return 2;
  }
  if (options.help) {
    printUsage();
    return 0;
  }
  const startedAt = new Date();
  const stamp = startedAt.toISOString().replace(/[:.]/g, "-");
  const runDir = join(ROOT, options.artifacts, stamp);
  mkdirSync(runDir, {recursive: true});
  const summary = createSummary(options, startedAt);
  summary.artifacts.runDir = relative(ROOT, runDir) || runDir;
  let releaseLock;
  try {
    releaseLock = await acquireLock(join(ROOT, options.artifacts, ".lock"),
      options.lockWaitMs);
    return await runAcceptance(options, runDir, summary);
  } catch (error) {
    recordError(summary, error);
    summary.result = summary.result ?? "FAIL";
    summary.exitCode = summary.exitCode ?? error.exitCode ?? 1;
    console.error(error.stack || String(error));
    return summary.exitCode;
  } finally {
    releaseLock?.();
    try {
      finalizeSummary(runDir, summary);
    } catch (error) {
      console.error("Failed to write summary: " + (error.stack || error));
    }
  }
}

if (MAIN) {
  main().then(code => {
    process.exitCode = code;
  }).catch(error => {
    console.error(error.stack || String(error));
    process.exitCode = 1;
  });
}
