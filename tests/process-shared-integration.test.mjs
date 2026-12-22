import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, posix } from "node:path";
import { test } from "node:test";

const root = new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const read = path => readFileSync(join(root, path), "utf8");

function handlerList() {
  const source = read("src-tauri/src/lib.rs");
  const match = source.match(/generate_handler!\[([\s\S]*?)\]\)/);
  assert.ok(match, "lib.rs must contain a Tauri generate_handler list");
  return match[1]
    .split(",")
    .map(value => value.trim())
    .filter(value => /^(?:[a-z0-9_]+::)*[a-z0-9_]+$/.test(value))
    .map(value => value.split("::").at(-1));
}

/**
 * Only modules reachable from the running app can actually invoke native code.
 * Unmounted lane components are lane-owned experiments and must not make the
 * integration contract fail merely because they contain an invoke call.
 */
function reachableSources(roots) {
  const seen = new Set();
  const queue = [...roots];
  while (queue.length) {
    const path = queue.pop();
    if (seen.has(path) || !/\.(ts|tsx)$/.test(path)) continue;
    seen.add(path);
    const source = read(path);
    for (const match of source.matchAll(/(?:from\s+|import\s*\()\s*["'](\.{1,2}\/[^"']+)["']/g)) {
      const base = posix.normalize(posix.join(posix.dirname(path), match[1]));
      for (const candidate of [base, base + ".ts", base + ".tsx", base + "/index.ts", base + "/index.tsx"]) {
        if (existsSync(join(root, candidate))) { queue.push(candidate); break; }
      }
    }
  }
  return seen;
}

function invokeNames() {
  const names = new Set();
  for (const path of reachableSources(["src/app.tsx", "src/main.tsx"])) {
    const source = read(path);
    for (const match of source.matchAll(/invoke(?:<[^>]*>)?\(\s*"([a-z0-9_]+)"/g)) {
      names.add(match[1]);
    }
  }
  return names;
}

test("exactly one Processes workspace and no Details destination", () => {
  const app = read("src/app.tsx");
  assert.equal(/view\s*===\s*["']details["']/.test(app), false);
  assert.equal(/["']details["']\s*:\s*\{/.test(app), false);
  assert.equal(/>\s*Details\s*</.test(app), false);
  const tabs = read("src/components/process-inspector-tabs.tsx");
  const declaration = tabs.match(/const INSPECTOR_TABS = \[([\s\S]*?)\] as const;/);
  assert.ok(declaration, "inspector tab declaration missing");
  const keys = [...declaration[1].matchAll(/\["([a-z]+)",/g)].map(match => match[1]);
  assert.deepEqual(keys, ["overview", "threads", "modules", "ports", "image", "reputation"]);
  assert.equal(keys.includes("details"), false);
});

test("every frontend native invoke is registered exactly once", () => {
  const handlers = handlerList();
  const duplicates = handlers.filter((name, index) => handlers.indexOf(name) !== index);
  assert.deepEqual(duplicates, [], "duplicate Tauri commands: " + duplicates.join(", "));
  const missing = [...invokeNames()].filter(name => !handlers.includes(name));
  assert.deepEqual(missing, [], "frontend invokes without a registered native command: " + missing.join(", "));
});

test("every process mutation command requires exact creation identity and expected prior state", () => {
  const source = read("src-tauri/src/lib.rs");
  const mutations = [...source.matchAll(/async fn (set_process_[a-z0-9_]+)\(([\s\S]*?)\)\s*->/g)];
  assert.ok(mutations.length >= 3, "expected the existing process mutation commands");
  for (const [, command, parameters] of mutations) {
    assert.ok(parameters.includes("pid:"), command + " must target an explicit PID");
    assert.ok(parameters.includes("creation_ticks:"), command + " must verify exact creation FILETIME");
    assert.match(parameters, /expected_[a-z_]+:/,
      command + " must compare against an expected prior state");
  }
  const efficiency = source.match(/async fn set_process_efficiency_mode_exact\(([\s\S]*?)\)\s*->/);
  if (efficiency) {
    for (const parameter of ["expected_priority_class", "expected_control_mask", "expected_state_mask"]) {
      assert.ok(efficiency[1].includes(parameter + ":"),
        "composite Efficiency Mode must CAS " + parameter);
    }
  }
  // A dump is an explicit, consented action with no caller-supplied path and
  // no ability to target a process generation other than the selected one.
  const dump = source.match(/async fn create_process_dump\(([\s\S]*?)\)\s*->/);
  if (dump) {
    for (const parameter of ["pid:", "creation_ticks:", "consent:"]) {
      assert.ok(dump[1].includes(parameter), "create_process_dump must accept " + parameter);
    }
    assert.equal(/output_dir|path\s*:/.test(dump[1]), false,
      "create_process_dump must not accept a caller-supplied destination");
  }
});

test("no second process roster or autonomous sampler is named in the inspector", () => {
  const tabs = read("src/components/process-inspector-tabs.tsx");
  assert.equal(/setInterval\s*\(/.test(tabs), false, "inspector must not own a polling interval");
  assert.equal(/ProcessTable/.test(tabs), false, "inspector must not mount a second process roster");
});
