import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  assetPathFromReference, compareAssetIdentity, discoverNativeExecutables,
  extractEmbeddedAssetPaths, fingerprintDist, fingerprintSources,
  inspectNativeExecutable, inspectTauriBuildConfig, isLocalRequest,
  measuredUtilityValues, newestSourceMtime, parseArgs, parseIndexAssets,
  sourceFiles, utilityFixture, verificationStatement, UTILITY_VALUES,
} from "../scripts/ui-bundle-acceptance-lib.mjs";

test("bundle acceptance arguments have safe defaults and explicit overrides", () => {
  const defaults = parseArgs([]);
  assert.equal(defaults.existingDist, false);
  assert.equal(defaults.allowStale, false);
  assert.equal(defaults.dist, "dist");
  assert.equal(defaults.port, 0);
  assert(defaults.settleMs > 0);
  assert(defaults.settleTimeoutMs > defaults.settleMs);
  const explicit = parseArgs([
    "--existing-dist", "--allow-stale", "--dist", "build", "--port=15123",
    "--settle-ms", "250", "--build-attempts=3",
  ]);
  assert.equal(explicit.existingDist, true);
  assert.equal(explicit.allowStale, true);
  assert.equal(explicit.dist, "build");
  assert.equal(explicit.port, 15123);
  assert.equal(explicit.settleMs, 250);
  assert.equal(explicit.buildAttempts, 3);
  const native = parseArgs(["--native-exe", "a.exe", "--native-exe=b.exe"]);
  assert.deepEqual(native.nativeExes, ["a.exe", "b.exe"]);
  assert.equal(parseArgs(["--skip-native-exe"]).skipNativeExe, true);
  assert.throws(() => parseArgs(["--unknown"]), /Unknown option/);
  assert.throws(() => parseArgs(["--port", "-1"]), /non-negative/);
  assert.throws(() => parseArgs(["--build-attempts", "0"]), /positive integer/);
});

test("built index references are parsed without treating other links as assets", () => {
  const html = [
    '<script type="module" crossorigin src="/assets/index-abc.js"></script>',
    '<link rel="modulepreload" crossorigin href="/assets/react-abc.js">',
    '<link rel="stylesheet" crossorigin href="/assets/index-abc.css">',
    '<link rel="icon" href="/favicon.ico">',
  ].join("\n");
  const references = parseIndexAssets(html);
  assert.deepEqual(references.map(reference => [reference.kind, reference.url]), [
    ["script", "/assets/index-abc.js"],
    ["modulepreload", "/assets/react-abc.js"],
    ["style", "/assets/index-abc.css"],
  ]);
  assert.equal(references[0].module, true);
  assert.equal(references[2].module, false);
});

test("asset references stay inside the served bundle", () => {
  assert.equal(assetPathFromReference("/assets/index-abc.js"), "/assets/index-abc.js");
  assert.equal(assetPathFromReference("/assets/index-abc.js?v=1"), "/assets/index-abc.js");
  assert.throws(() => assetPathFromReference("https://example.com/a.js"), /same-origin/);
  assert.throws(() => assetPathFromReference("/assets/../../secret.js"), /escapes/);
});

test("only same-origin, data, blob and about requests are local", () => {
  const origin = "http://127.0.0.1:15123";
  assert.equal(isLocalRequest(origin + "/assets/a.js", origin), true);
  assert.equal(isLocalRequest("/assets/a.js", origin), true);
  assert.equal(isLocalRequest("data:text/css,a{}", origin), true);
  assert.equal(isLocalRequest("blob:http://127.0.0.1:15123/x", origin), true);
  assert.equal(isLocalRequest("about:blank", origin), true);
  assert.equal(isLocalRequest("https://example.com/a.js", origin), false);
  assert.equal(isLocalRequest("http://localhost:15123/a.js", origin), false);
});

test("source fingerprint is deterministic and changes with file content", () => {
  const root = mkdtempSync(join(tmpdir(), "task-bundle-acceptance-"));
  try {
    mkdirSync(join(root, "src"));
    writeFileSync(join(root, "src", "a.ts"), "export const a = 1;\n");
    writeFileSync(join(root, "index.html"), "<div id=\"root\"></div>\n");
    const files = sourceFiles(root, ["src", "index.html"]);
    assert.equal(files.length, 2);
    const first = fingerprintSources(files);
    const second = fingerprintSources(sourceFiles(root, ["src", "index.html"]));
    assert.equal(first.digest, second.digest);
    writeFileSync(join(root, "src", "a.ts"), "export const a = 2;\n");
    const changed = fingerprintSources(sourceFiles(root, ["src", "index.html"]));
    assert.notEqual(changed.digest, first.digest);
    assert(changed.bytes > 0);
    assert(newestSourceMtime(sourceFiles(root, ["src"])) > 0);
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

test("Utility fixture preserves measured zero-free gaps, reduced cadence and over-100", () => {
  const {history, snapshot} = utilityFixture(true);
  assert.equal(history.length, UTILITY_VALUES.length);
  assert.deepEqual(measuredUtilityValues(true), [120, 142.5, 99, 130]);
  assert.equal(Math.max(...measuredUtilityValues(true)), 142.5);
  assert.equal(history[2].reducedCadence, true);
  assert.equal(history.filter(frame => frame.reducedCadence === true).length, 1);
  assert.equal(history.filter(frame =>
    typeof frame.cpuUtilityPercent === "number").length, 4);
  assert.equal(snapshot.cpuUtilityPercent, 130);
  assert.equal(snapshot.rows.length, 1);
});

test("Utility fixture without PDH samples cannot imply zero percent", () => {
  const {history, snapshot} = utilityFixture(false);
  assert.equal(measuredUtilityValues(false).length, 0);
  assert(history.every(frame => !("cpuUtilityPercent" in frame)));
  assert.equal(snapshot.cpuUtilityPercent, null);
});

test("embedded asset identity detects stale native release artifacts", () => {
  const root = mkdtempSync(join(tmpdir(), "task-native-assets-"));
  try {
    const dist = join(root, "dist");
    mkdirSync(join(dist, "assets"), {recursive: true});
    writeFileSync(join(dist, "assets", "index-new.js"), "console.log('new')");
    writeFileSync(join(dist, "assets", "chunk-a.js"), "console.log('a')");
    writeFileSync(join(dist, "assets", "index-new.css"), "body{}");
    const current = ["/assets/index-new.js", "/assets/chunk-a.js", "/assets/index-new.css"];
    const exe = join(root, "task.exe");
    writeFileSync(exe, Buffer.concat([
      Buffer.from("/assets/index-new.js\0/assets/chunk-a.js\0/assets/index-new.css\0"),
      Buffer.from("/assets/index-old.js", "utf16le"),
    ]));
    const native = inspectNativeExecutable(exe, root);
    assert.equal(native.path, "task.exe");
    assert.deepEqual(native.embeddedEntryScripts.sort(),
      ["/assets/index-new.js", "/assets/index-old.js"]);
    const stale = compareAssetIdentity(current, native);
    assert.equal(stale.match, false);
    assert.deepEqual(stale.staleEmbeddedEntries, ["/assets/index-old.js"]);
    assert.equal(stale.currentEntryPresent, true);
    writeFileSync(exe, Buffer.from(current.join("\0")));
    const fresh = compareAssetIdentity(current, inspectNativeExecutable(exe, root));
    assert.equal(fresh.match, true);
    assert.deepEqual(fresh.missingFromExe, []);
    assert.deepEqual(fresh.staleInExe, []);
    assert.deepEqual(
      extractEmbeddedAssetPaths(Buffer.from("/assets/only-one.js")),
      ["/assets/only-one.js"]);
    assert.equal(fingerprintDist(dist).files, 3);
    assert.deepEqual(discoverNativeExecutables(root, ["task.exe"]).paths,
      [join(root, "task.exe")].map(path => path));
    assert.throws(() => discoverNativeExecutables(root, ["missing.exe"]),
      /Native executable not found/);
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

test("isolated Tauri config provenance exposes an empty beforeBuildCommand", () => {
  const root = mkdtempSync(join(tmpdir(), "task-tauri-config-"));
  try {
    mkdirSync(join(root, "src-tauri"), {recursive: true});
    writeFileSync(join(root, "src-tauri", "tauri.conf.json"), JSON.stringify({
      build: {beforeBuildCommand: "pnpm build", frontendDist: "../dist"},
      bundle: {active: true},
    }));
    writeFileSync(join(root, "src-tauri", "tauri.isolated-test.conf.json"),
      JSON.stringify({build: {beforeBuildCommand: ""}, bundle: {active: false}}));
    const configs = inspectTauriBuildConfig(root);
    assert.equal(configs.length, 2);
    assert.equal(configs[0].beforeBuildCommand, "pnpm build");
    assert.equal(configs[1].beforeBuildCommand, "");
    assert.equal(configs[1].bundleActive, false);
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

test("verification statement keeps bundle, WebView2 and signing claims separate", () => {
  const fresh = verificationStatement({dist: {built: true, stale: false}});
  assert.match(fresh, /fresh production dist built and checked/);
  assert.match(fresh, /static artifact verified/);
  assert.match(fresh, /Installed Tauri\/WebView2: NOT TESTED/);
  assert.match(fresh, /Signed native package: NOT TESTED/);
  const stale = verificationStatement({dist: {built: false, stale: true}});
  assert.match(stale, /stale dist served and checked/);
  assert.match(stale, /NOT current-source verified/);
});
