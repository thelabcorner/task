import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import ts from "typescript";

// Exercise the production TS module with an in-memory Tauri/React adapter.
// No browser, Windows Shell call or native application is required.
const source = readFileSync(new URL("../src/lib/process-icons.ts", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022},
}).outputText;

function harness(image = "data:image/png;base64,AAAA") {
  const calls = [];
  const module = {exports: {}};
  const fakeRequire = id => {
    if (id === "@tauri-apps/api/core") return {
      invoke: async (command, {paths}) => {
        assert.equal(command, "get_process_icons");
        calls.push(paths);
        return paths.map(path => ({path, dataUrl: image}));
      },
    };
    if (id === "../hooks/use-monitor") return {nativeRuntime: true};
    if (id === "react") return {
      useCallback: callback => callback,
      useEffect: callback => callback(),
      useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
    };
    throw Error(`Unmocked import: ${id}`);
  };
  // Use immediate macrotasks rather than 18ms rendering delays in unit tests.
  const timers = {setTimeout: fn => setTimeout(fn, 0)};
  new Function("require", "module", "exports", "window", compiled)(
    fakeRequire, module, module.exports, timers,
  );
  return {api: module.exports, calls};
}

async function until(predicate, timeout = 2000) {
  const start = performance.now();
  while (!predicate()) {
    if (performance.now() - start > timeout) throw Error("Timed out draining icon queue");
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}

const frame = (name, count = 1) => ({
  topCpu: Array.from({length: count}, (_, i) => ({executable: `C:\\${name}-${i}.exe`})),
  topIo: [],
  topMemory: [],
});

test("visible process icons outrank archival speculative requests", async () => {
  const {api, calls} = harness();
  api.prefetchRecordedProcessIcons([frame("history", 40)]);
  api.useProcessIcon("C:\\visible.exe");
  await until(() => calls.length > 0);
  assert.equal(calls[0][0], "C:\\visible.exe");
  assert.ok(calls[0].length <= 32);
});

test("recorder prewarm ignores old frames and caps its queue", async () => {
  const {api, calls} = harness();
  api.prefetchRecordedProcessIcons([
    frame("old0", 10), frame("old1", 10), frame("old2", 10),
    frame("recent", 40), frame("newest", 40),
  ]);
  await until(() => calls.flat().length === 48);
  const paths = calls.flat();
  assert.equal(paths.length, 48);
  assert.ok(paths.every(path => !path.includes("old")));
  assert.equal(paths[0], "C:\\newest-0.exe");
});

test("high-cardinality icons evict by payload bytes, not only count", async () => {
  const {api, calls} = harness("data:image/png;base64," + "A".repeat(48_000));
  for (let i = 0; i < 110; i++) api.useProcessIcon(`C:\\app-${i}.exe`);
  await until(() => calls.flat().length === 110);
  api.useProcessIcon("C:\\app-0.exe");
  await until(() => calls.flat().length === 111);
  assert.equal(calls.at(-1)[0], "C:\\app-0.exe");
});