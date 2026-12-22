import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { join, posix, relative, resolve, sep } from "node:path";

export const SOURCE_ROOTS = [
  "src",
  "index.html",
  "vite.config.ts",
  "tsconfig.json",
  "package.json",
  "components.json",
];

const BOOLEAN_FLAGS = new Map([
  ["help", "help"],
  ["existing-dist", "existingDist"],
  ["allow-stale", "allowStale"],
  ["keep-server", "keepServer"],
  ["skip-native-exe", "skipNativeExe"],
]);

const VALUE_FLAGS = new Map([
  ["dist", "dist"],
  ["port", "port"],
  ["settle-ms", "settleMs"],
  ["settle-timeout-ms", "settleTimeoutMs"],
  ["build-timeout-ms", "buildTimeoutMs"],
  ["timeout-ms", "timeoutMs"],
  ["build-attempts", "buildAttempts"],
  ["lock-wait-ms", "lockWaitMs"],
  ["artifacts", "artifacts"],
]);

const NUMBER_FLAGS = new Set([
  "port",
  "settleMs",
  "settleTimeoutMs",
  "buildTimeoutMs",
  "timeoutMs",
  "buildAttempts",
  "lockWaitMs",
]);

export function parseArgs(argv) {
  const parsed = {
    help: false,
    existingDist: false,
    allowStale: false,
    keepServer: false,
    skipNativeExe: false,
    nativeExes: [],
    dist: "dist",
    port: 0,
    settleMs: 4000,
    settleTimeoutMs: 30000,
    buildTimeoutMs: 180000,
    timeoutMs: 20000,
    buildAttempts: 2,
    lockWaitMs: 120000,
    artifacts: "artifacts/ui-bundle-acceptance",
  };
  for (let index = 0; index < argv.length; index++) {
    const raw = argv[index];
    if (!raw.startsWith("--")) throw new Error(`Unexpected argument: ${raw}`);
    const [name, inline] = raw.slice(2).split("=", 2);
    if (BOOLEAN_FLAGS.has(name)) {
      if (inline !== undefined) throw new Error(`--${name} does not take a value`);
      parsed[BOOLEAN_FLAGS.get(name)] = true;
      continue;
    }
    if (name === "native-exe") {
      const value = inline ?? argv[++index];
      if (!value || value.startsWith("--")) {
        throw new Error("--native-exe requires a path");
      }
      parsed.nativeExes.push(value);
      continue;
    }
    if (!VALUE_FLAGS.has(name)) throw new Error(`Unknown option: --${name}`);
    const key = VALUE_FLAGS.get(name);
    const value = inline ?? argv[++index];
    if (value === undefined || value.startsWith("--")) {
      throw new Error(`--${name} requires a value`);
    }
    if (NUMBER_FLAGS.has(key)) {
      const number = Number(value);
      if (!Number.isFinite(number) || number < 0) {
        throw new Error(`--${name} requires a non-negative number`);
      }
      parsed[key] = number;
    } else {
      parsed[key] = value;
    }
  }
  if (!Number.isInteger(parsed.port) || parsed.port > 65535) {
    throw new Error("--port must be an integer from 0 to 65535");
  }
  if (!Number.isInteger(parsed.buildAttempts) || parsed.buildAttempts < 1) {
    throw new Error("--build-attempts must be a positive integer");
  }
  return parsed;
}

function tagAttributes(tag) {
  const attributes = {};
  for (const match of tag.matchAll(/([A-Za-z0-9:_-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
    attributes[match[1].toLowerCase()] = match[2] ?? match[3] ?? "";
  }
  return attributes;
}

export function parseIndexAssets(html) {
  const references = [];
  for (const tagMatch of html.matchAll(/<(script|link)\b[^>]*>/gi)) {
    const tag = tagMatch[0];
    const attributes = tagAttributes(tag);
    if (tagMatch[1].toLowerCase() === "script" && attributes.src) {
      references.push({
        kind: "script",
        url: attributes.src,
        module: (attributes.type ?? "").toLowerCase() === "module",
        crossorigin: "crossorigin" in attributes,
      });
    }
    if (tagMatch[1].toLowerCase() === "link" && attributes.href) {
      const relations = (attributes.rel ?? "").toLowerCase().split(/\s+/);
      if (relations.includes("stylesheet")) {
        references.push({
          kind: "style",
          url: attributes.href,
          module: false,
          crossorigin: "crossorigin" in attributes,
        });
      }
      if (relations.includes("modulepreload")) {
        references.push({
          kind: "modulepreload",
          url: attributes.href,
          module: true,
          crossorigin: "crossorigin" in attributes,
        });
      }
    }
  }
  return references;
}

export function assetPathFromReference(reference) {
  const rawPath = reference.split(/[?#]/)[0];
  for (const segment of rawPath.split("/")) {
    let decoded = segment;
    try { decoded = decodeURIComponent(segment); } catch {}
    if (decoded === "..") {
      throw new Error(`Asset reference escapes the bundle: ${reference}`);
    }
  }
  const url = new URL(reference, "http://bundle.invalid/");
  if (url.origin !== "http://bundle.invalid") {
    throw new Error(`Asset reference must be same-origin: ${reference}`);
  }
  const pathname = decodeURIComponent(url.pathname);
  const normalized = posix.normalize(pathname);
  if (!normalized.startsWith("/") || pathname.split("/").includes("..") ||
      pathname.includes("\0")) {
    throw new Error(`Asset reference escapes the bundle: ${reference}`);
  }
  return normalized;
}

export function isLocalRequest(raw, origin) {
  if (/^(data|blob|about):/i.test(raw)) return true;
  try {
    return new URL(raw, origin).origin === new URL(origin).origin;
  } catch {
    return false;
  }
}

export function sourceFiles(root, roots = SOURCE_ROOTS) {
  const files = [];
  const visit = target => {
    let info;
    try {
      info = statSync(target);
    } catch {
      return;
    }
    if (info.isDirectory()) {
      for (const entry of readdirSync(target, {withFileTypes: true}).sort((a, b) =>
        a.name.localeCompare(b.name))) {
        visit(join(target, entry.name));
      }
      return;
    }
    if (info.isFile()) files.push(target);
  };
  for (const entry of roots) visit(resolve(root, entry));
  return files.sort();
}

function fingerprintFiles(files, base) {
  const hash = createHash("sha256");
  let bytes = 0;
  for (const file of files) {
    const content = readFileSync(file);
    bytes += content.length;
    hash.update(relative(base, file).split(sep).join("/"));
    hash.update("\0");
    hash.update(String(content.length));
    hash.update("\0");
    hash.update(content);
    hash.update("\0");
  }
  return {digest: hash.digest("hex"), bytes};
}

export function fingerprintSources(files) {
  return {...fingerprintFiles(files, process.cwd()), files: files.length};
}

export function filesUnder(root) {
  const files = [];
  const visit = target => {
    let info;
    try {
      info = statSync(target);
    } catch {
      return;
    }
    if (info.isDirectory()) {
      for (const entry of readdirSync(target, {withFileTypes: true}).sort((a, b) =>
        a.name.localeCompare(b.name))) {
        visit(join(target, entry.name));
      }
    } else if (info.isFile()) {
      files.push(target);
    }
  };
  visit(resolve(root));
  return files.sort();
}

export function fingerprintDist(distDir) {
  const files = filesUnder(distDir);
  return {...fingerprintFiles(files, distDir), files: files.length};
}

export function sha256File(file) {
  const content = readFileSync(file);
  return {
    sha256: createHash("sha256").update(content).digest("hex"),
    bytes: content.length,
  };
}

export function newestSourceMtime(files) {
  let newest = 0;
  for (const file of files) {
    try {
      newest = Math.max(newest, statSync(file).mtimeMs);
    } catch {}
  }
  return newest;
}

export const UTILITY_BASE = 1_793_600_000_000;
export const UTILITY_VALUES = [120, 142.5, null, undefined, 99, 130];

export function utilityFixture(withUtility) {
  const history = UTILITY_VALUES.map((utility, index) => ({
    sequence: index + 1,
    capturedAt: UTILITY_BASE + (index + 1) * 1000,
    cpu: 10 + index * 10,
    usedMemory: 30e9,
    totalMemory: 64e9,
    readBytesPerSec: index * 200,
    writtenBytesPerSec: index * 100,
    logicalCpuUsage: [20 + index, 30 + index],
    capturedMonoMs: (index + 1) * 900,
    reducedCadence: index === 2,
    ...(withUtility && typeof utility === "number"
      ? {cpuUtilityPercent: utility}
      : {}),
  }));
  const snapshot = {
    sequence: 6,
    capturedAt: UTILITY_BASE + 6000,
    capturedMonoMs: 5400,
    durationMs: 900,
    reducedCadence: false,
    totalMemory: 64e9,
    usedMemory: 31e9,
    cpu: 60,
    logicalCpus: 2,
    logicalCpuUsage: [30, 45],
    cpuUtilityPercent: withUtility ? 130 : null,
    processCount: 1,
    reportedCpuMhz: 4200,
    cpuBrand: "Simulated bundle acceptance CPU",
    cpuSampleSource: "nt-kernel",
    cpuSampleIntervalMs: 900,
    readBytesPerSec: 1000,
    writtenBytesPerSec: 400,
    rows: [{
      pid: 3000,
      parentPid: null,
      startedAt: 1760000000,
      creationTicks: "134379700000000000",
      name: "fixture.exe",
      executable: "C:\\fixture.exe",
      cpu: 1,
      cpuReady: true,
      memory: 1024,
      workingSet: 2048,
      virtualMemory: 4096,
      readBytesPerSec: 0,
      writtenBytesPerSec: 0,
      readBytesTotal: 0,
      writtenBytesTotal: 0,
    }],
  };
  return {history, snapshot};
}

export function measuredUtilityValues(withUtility) {
  return utilityFixture(withUtility).history
    .map(frame => frame.cpuUtilityPercent)
    .filter(value => typeof value === "number" && Number.isFinite(value));
}

const EMBEDDED_ASSET_PATTERN = /\/assets\/[A-Za-z0-9._@%+-]+\.(?:js|css)\b/g;

export function extractEmbeddedAssetPaths(buffer) {
  const paths = new Set();
  for (const text of [buffer.toString("latin1"), buffer.toString("utf16le")]) {
    for (const match of text.matchAll(EMBEDDED_ASSET_PATTERN)) paths.add(match[0]);
  }
  return [...paths].sort();
}

export function currentAssetPaths(distDir) {
  const assetsDir = join(distDir, "assets");
  if (!existsSync(assetsDir)) return [];
  return readdirSync(assetsDir)
    .filter(name => name.endsWith(".js") || name.endsWith(".css"))
    .sort()
    .map(name => "/assets/" + name);
}

export function inspectNativeExecutable(file, root) {
  const buffer = readFileSync(file);
  const embeddedAssets = extractEmbeddedAssetPaths(buffer);
  return {
    path: resolve(file).startsWith(resolve(root))
      ? relative(root, resolve(file)).split(sep).join("/")
      : resolve(file),
    absolutePath: resolve(file),
    size: buffer.length,
    sha256: createHash("sha256").update(buffer).digest("hex"),
    mtime: statSync(file).mtime.toISOString(),
    embeddedAssets,
    embeddedAssetCount: embeddedAssets.length,
    embeddedEntryScripts: embeddedAssets.filter(asset =>
      /^\/assets\/index-[^/]+\.js$/.test(asset)),
    embeddedStyles: embeddedAssets.filter(asset => asset.endsWith(".css")),
  };
}

export function discoverNativeExecutables(root, explicit = []) {
  const defaults = [
    "src-tauri/target/release/task.exe",
    "src-tauri/target/release/Task.exe",
    "src-tauri/target/a-isolated-test/release/task.exe",
    "src-tauri/target/a-isolated-test/release/Task.exe",
  ];
  const requested = explicit.length
    ? explicit.map(path => resolve(root, path))
    : (process.env.TASK_NATIVE_EXE ? [resolve(root, process.env.TASK_NATIVE_EXE)] : [])
      .concat(defaults.map(path => resolve(root, path)));
  const paths = [];
  for (const path of requested) {
    if (existsSync(path)) {
      paths.push(realpathSync(path));
    } else if (explicit.length) {
      throw new Error(`Native executable not found: ${path}`);
    }
  }
  const canonical = [...new Set(paths.map(path =>
    process.platform === "win32" ? path.toLowerCase() : path))];
  const byCanonical = new Map(paths.map(path => [
    process.platform === "win32" ? path.toLowerCase() : path, path,
  ]));
  return {
    source: explicit.length ? "explicit" : process.env.TASK_NATIVE_EXE ? "environment" : "auto",
    paths: canonical.map(path => byCanonical.get(path)).sort(),
  };
}

export function compareAssetIdentity(currentAssets, native) {
  const embedded = new Set(native.embeddedAssets);
  const current = new Set(currentAssets);
  const missingFromExe = currentAssets.filter(asset => !embedded.has(asset));
  const staleInExe = native.embeddedAssets.filter(asset => !current.has(asset));
  const embeddedEntries = native.embeddedEntryScripts;
  const currentEntry = currentAssets.find(asset => /^\/assets\/index-[^/]+\.js$/.test(asset)) ?? null;
  return {
    currentEntry,
    currentEntryPresent: currentEntry ? embedded.has(currentEntry) : false,
    embeddedEntryScripts: embeddedEntries,
    staleEmbeddedEntries: embeddedEntries.filter(asset => asset !== currentEntry),
    missingFromExe,
    staleInExe,
    match: missingFromExe.length === 0 && staleInExe.length === 0,
  };
}

export function inspectTauriBuildConfig(root) {
  const paths = [
    "src-tauri/tauri.conf.json",
    "src-tauri/tauri.isolated-test.conf.json",
    "src-tauri/tauri.release.conf.json",
  ];
  return paths.map(path => {
    const absolute = resolve(root, path);
    if (!existsSync(absolute)) return null;
    try {
      const config = JSON.parse(readFileSync(absolute, "utf8"));
      return {
        path,
        beforeBuildCommand: config.build?.beforeBuildCommand ?? null,
        frontendDist: config.build?.frontendDist ?? null,
        bundleActive: config.bundle?.active ?? null,
      };
    } catch (error) {
      return {path, error: error.message};
    }
  }).filter(Boolean);
}

export function verificationStatement(result) {
  const bundle = result.dist?.stale ? "stale dist served and checked" :
    result.dist?.built ? "fresh production dist built and checked" :
      "existing production dist checked";
  const native = result.native?.skew
    ? "Discovered native executable embeds different frontend assets (release artifact skew)."
    : result.native?.inspected
      ? "Discovered native executable asset identity matches the checked dist."
      : "No native executable asset identity was available.";
  return [
    `Bundle/browser: ${bundle} (${bundle === "stale dist served and checked" ? "NOT current-source verified" : "static artifact verified"}).`,
    native,
    "Installed Tauri/WebView2: NOT TESTED.",
    "Signed native package: NOT TESTED.",
  ].join(" ");
}
