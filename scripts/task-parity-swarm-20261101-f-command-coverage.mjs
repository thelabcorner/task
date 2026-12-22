#!/usr/bin/env node
/**
 * F — independent Tauri command coverage audit.
 *
 * A Tauri command exists only if it is BOTH declared (`#[tauri::command]`) and
 * registered in `generate_handler![]`. A frontend `invoke("name")` for a name
 * that is missing or unregistered fails at runtime, in the packaged app, often
 * only after a user clicks the control. Source review of individual lanes does
 * not catch this: each lane sees its own file compile.
 *
 * This audit answers three questions from source alone, without building:
 *   1. which command names does the frontend invoke,
 *   2. which names are declared and which are registered in the handler list,
 *   3. which invoked names are missing / declared-but-unregistered.
 *
 * It deliberately does not guess. A name documented as browser-only or
 * injected by a test harness can be listed in IGNORED_INVOKES with a reason,
 * but the default answer is "unregistered is a defect".
 *
 * USAGE
 *   node scripts/task-parity-swarm-20261101-f-command-coverage.mjs [--json]
 * Exit 0 when every invoked command is registered, 1 otherwise.
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "..");
const LIB_RS = "src-tauri/src/lib.rs";

/**
 * Names the frontend may legitimately invoke without a native handler.
 * Keep this list exact and justified; it is not a place to silence defects.
 */
export const IGNORED_INVOKES = new Map([
  // Filled only with evidence. Empty by default on purpose.
]);

/**
 * Blank Rust comments (preserving line structure) before parsing declarations.
 * Without this a commented-out `// #[tauri::command]` followed by `fn` would be
 * counted as a real declaration and would hide a deleted command, so the
 * "declared" set would be an upper bound rather than evidence.
 */
export function stripRustComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, " "))
    .replace(/\/\/[^\n]*/g, "");
}

/**
 * Rust ignores whitespace between an attribute and the item it attaches to,
 * and additional attributes (`#[allow(...)]`, `#[cfg(...)]`) may sit between
 * `#[tauri::command]` and `fn`. Anchor on the attribute and then skip only
 * tokens Rust itself allows there: whitespace and further attribute lists.
 * A *missing* command attribute still fails, because no attribute token is
 * invented.
 */
const ATTACHED_RUST_TOKENS = String.raw`(?:\s|#\[[^\]]*\])*`;

export function parseDeclaredCommands(libSource) {
  const declared = new Set();
  const source = stripRustComments(libSource);
  const pattern = new RegExp(
    `#\\[tauri::command[^\\]]*\\]${ATTACHED_RUST_TOKENS}(?:pub(?:\\([^)]*\\))?\\s+)?(?:async\\s+)?fn\\s+([a-z0-9_]+)`,
    "g",
  );
  for (const match of source.matchAll(pattern)) {
    declared.add(match[1]);
  }
  return declared;
}

export function parseHandlerCommands(libSource) {
  const start = libSource.indexOf("generate_handler![");
  if (start < 0) return new Set();
  const end = libSource.indexOf("]", start);
  if (end < 0) return new Set();
  const block = libSource.slice(start + "generate_handler![".length, end);
  const registered = new Set();
  for (const raw of block.split(",")) {
    const token = raw.trim();
    if (/^(?:[a-z0-9_]+::)*[a-z0-9_]+$/.test(token)) registered.add(token.split("::").at(-1));
  }
  return registered;
}

export function scanInvokedCommands(root = REPO_ROOT, files = null) {
  const invokes = new Map();
  const targets = files ?? listSourceFiles(join(root, "src"));
  for (const path of targets) {
    const text = readFileSync(path, "utf8");
    const patterns = [
      /invoke(?:Native)?\s*<[^>]*>\s*\(\s*"([a-z0-9_]+)"/g,
      /invoke(?:Native)?\s*\(\s*"([a-z0-9_]+)"/g,
    ];
    for (const pattern of patterns) {
      for (const match of text.matchAll(pattern)) {
        const name = match[1];
        const relative = path.slice(root.length + 1).replaceAll("\\", "/");
        if (!invokes.has(name)) invokes.set(name, new Set());
        invokes.get(name).add(relative);
      }
    }
  }
  return invokes;
}

export function listSourceFiles(directory) {
  const files = [];
  for (const entry of readdirSync(directory)) {
    const path = join(directory, entry);
    if (statSync(path).isDirectory()) {
      files.push(...listSourceFiles(path));
      continue;
    }
    if (/\.(ts|tsx)$/.test(entry)) files.push(path);
  }
  return files;
}

/**
 * Modules actually reachable from the app entry point through relative
 * static/dynamic imports. A component that nobody imports cannot run, so an
 * unregistered command inside it is inert source, not a user-facing defect.
 * Conversely, a *reachable* module invoking an unregistered command is a real
 * runtime failure the moment the user opens that surface.
 */
export function reachableSources(root = REPO_ROOT, entry = "src/main.tsx") {
  const seen = new Set();
  const queue = [join(root, entry)];
  while (queue.length) {
    const current = queue.pop();
    if (seen.has(current)) continue;
    if (!existsSync(current)) continue;
    seen.add(current);
    const text = readFileSync(current, "utf8");
    const specifiers = new Set();
    for (const pattern of [
      /from\s+["'](\.[^"']+)["']/g,
      /import\s+["'](\.[^"']+)["']/g,
      /import\s*\(\s*["'](\.[^"']+)["']\s*\)/g,
    ]) {
      for (const match of text.matchAll(pattern)) specifiers.add(match[1]);
    }
    for (const specifier of specifiers) {
      const base = resolve(dirname(current), specifier);
      for (const candidate of [
        base,
        `${base}.ts`,
        `${base}.tsx`,
        `${base}.js`,
        `${base}.mjs`,
        join(base, "index.ts"),
        join(base, "index.tsx"),
      ]) {
        if (existsSync(candidate) && statSync(candidate).isFile()) queue.push(candidate);
      }
    }
  }
  return seen;
}

export function commandCoverage(root = REPO_ROOT) {
  const libPath = join(root, LIB_RS);
  const libSource = readFileSync(libPath, "utf8");
  const libMtime = statSync(libPath).mtime.toISOString();
  const declared = parseDeclaredCommands(libSource);
  // Resolve explicitly registered module-qualified handlers against their
  // source module, not arbitrary unrelated files or an exception list.
  const handlerBlock = libSource.match(/generate_handler!\[([\s\S]*?)\]/)?.[1] ?? "";
  for (const token of handlerBlock.split(",").map(value => value.trim())) {
    if (!/^(?:[a-z0-9_]+::)+[a-z0-9_]+$/.test(token)) continue;
    const segments = token.split("::");
    const name = segments.pop();
    if (segments[0] === "crate" || segments[0] === "self") segments.shift();
    const modulePath = join(dirname(libPath), ...segments);
    for (const candidate of [modulePath + ".rs", join(modulePath, "mod.rs")]) {
      if (existsSync(candidate) && parseDeclaredCommands(readFileSync(candidate, "utf8")).has(name)) declared.add(name);
    }
  }
  const registered = parseHandlerCommands(libSource);
  const reachable = reachableSources(root);
  const reachableRelative = new Set(
    [...reachable].map((path) => path.slice(root.length + 1).replaceAll("\\", "/")),
  );
  const reachableFiles = [...reachable].filter((path) => /\.(ts|tsx)$/.test(path));
  const invoked = scanInvokedCommands(root, reachableFiles);
  const invokedEverywhere = scanInvokedCommands(root);

  const classify = (invokes) => {
    const missing = [];
    const unregistered = [];
    for (const [name, files] of [...invokes].sort(([a], [b]) => a.localeCompare(b))) {
      if (IGNORED_INVOKES.has(name)) continue;
      if (!declared.has(name)) {
        missing.push({ name, files: [...files].sort() });
        continue;
      }
      if (!registered.has(name)) unregistered.push({ name, files: [...files].sort() });
    }
    return { missing, unregistered };
  };
  const mounted = classify(invoked);
  const { missing, unregistered } = mounted;

  // Informational only: commands referenced by source that the app shell does
  // not import. Inert today, a real defect the moment one of these files is
  // mounted. Kept separate so the gate never silently widens or narrows.
  const unmounted = [...invokedEverywhere]
    .filter(([name, files]) => [...files].some((file) => !reachableRelative.has(file)))
    .map(([name, files]) => ({
      name,
      files: [...files].filter((file) => !reachableRelative.has(file)).sort(),
      declared: declared.has(name),
      registered: registered.has(name),
    }))
    .filter((entry) => !entry.registered)
    .sort((a, b) => a.name.localeCompare(b.name));

  const declaredButNeverRegistered = [...declared].filter((name) => !registered.has(name)).sort();

  return {
    ok: missing.length === 0 && unregistered.length === 0,
    libMtime,
    declaredCount: declared.size,
    registeredCount: registered.size,
    reachableModules: reachableFiles.length,
    invokedCount: invoked.size,
    missing,
    unregistered,
    unmounted,
    declaredButNeverRegistered,
    ignored: [...IGNORED_INVOKES.keys()].sort(),
  };
}

function main(argv) {
  if (argv.some((arg) => arg !== "--json")) {
    process.stderr.write(
      "usage: node scripts/task-parity-swarm-20261101-f-command-coverage.mjs [--json]\n",
    );
    process.exitCode = 2;
    return;
  }
  const report = commandCoverage();
  if (argv.includes("--json")) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    process.stdout.write(
      `F command coverage: ${report.invokedCount} mounted invokes, ${report.reachableModules} reachable modules, `
      + `${report.declaredCount} declared, ${report.registeredCount} registered\n`,
    );
    for (const { name, files } of report.missing) {
      process.stdout.write(`MISSING (no #[tauri::command]) ${name} <- ${files.join(", ")}\n`);
    }
    for (const { name, files } of report.unregistered) {
      process.stdout.write(`UNREGISTERED (not in generate_handler!) ${name} <- ${files.join(", ")}\n`);
    }
    for (const { name, files } of report.unmounted) {
      process.stdout.write(
        `INFO unmounted module references unregistered ${name} <- ${files.join(", ")} `
        + "(not reachable from src/main.tsx; inert until mounted)\n",
      );
    }
    process.stdout.write(report.ok ? "PASS: every mounted frontend invoke reaches a registered command.\n" : "FAIL: integration gap present.\n");
  }
  process.exitCode = report.ok ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  main(process.argv.slice(2));
}
