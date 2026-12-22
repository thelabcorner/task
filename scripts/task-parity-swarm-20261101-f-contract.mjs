#!/usr/bin/env node
/**
 * F — independent cross-language contract verifier for Task's sparse
 * process-delta IPC.
 *
 * WHY THIS EXISTS
 * The 900 ms native sampler publishes immutable full snapshots and, between
 * them, a *sparse* delta whose wire format is an ordered positional array:
 * `[pid, changed-field mask, ...changed-values]`. The bit number of every
 * metric lives in `src-tauri/src/process_delta.rs` and is decoded by an
 * independently hand-maintained ordered list in `src/lib/process-delta.ts`.
 * Nothing in either test suite compares the two lists: the Rust test asserts
 * masks, and the TypeScript test hardcodes its own field list. If one side
 * gains, loses or reorders a metric, the other side still reports green while
 * the UI silently assigns, say, cumulative CPU milliseconds to one of Task's
 * older compatibility layers, or mislabels thread counts as handle counts.
 *
 * This module is the missing independent check. It never imports the decoder
 * and never trusts either side; it parses both source files and compares the
 * three things that must agree:
 *   1. ordered field names (snake_case -> camelCase),
 *   2. which positions are optional (Rust `Option<T>` vs TS nullable bits),
 *   3. the delta schema version the producer emits vs the versions the
 *      consumer accepts.
 *
 * It is deliberately a plain parser over source text. It is not a type checker
 * and it is not a substitute for `cargo test` / `node --test`; it is a
 * contract-drift alarm that the existing suites structurally cannot raise.
 *
 * USAGE
 *   node scripts/task-parity-swarm-20261101-f-contract.mjs          # human
 *   node scripts/task-parity-swarm-20261101-f-contract.mjs --json   # machine
 * Exit code 0 = contracts agree, 1 = drift/malformed source, 2 = usage error.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "..");

export const RUST_SOURCES = {
  delta: "src-tauri/src/process_delta.rs",
  monitor: "src-tauri/src/monitor.rs",
};

/**
 * Identity columns are deliberately never sparse: `same_identity()` compares
 * them, and a difference is transported as remove+add (a new row), because
 * silently patching a PID's identity would fabricate continuity. They may be
 * `Option` in ProcessRow without owning a metric bit.
 */
export const IDENTITY_FIELDS = [
  "pid",
  "parent_pid",
  "started_at",
  "creation_ticks",
  "name",
  "executable",
];
export const TS_DELTA_SOURCE = "src/lib/process-delta.ts";

/** `cpu_time_ms` -> `cpuTimeMs`, exactly as the repo's camelCase serde does. */
export function snakeToCamel(name) {
  return name.replace(/_([a-z0-9])/g, (_, c) => c.toUpperCase());
}

/**
 * Ordered sparse field declarations: `changed!(bit, field);`.
 * Only the producer body uses this macro; the test module asserts masks
 * numerically, so it never re-introduces call sites.
 */
export function parseRustSparseFields(source) {
  const fields = [];
  const pattern = /changed!\(\s*(\d+)\s*,\s*([A-Za-z_][A-Za-z0-9_]*)\s*\)/g;
  for (const match of source.matchAll(pattern)) {
    fields.push({ bit: Number(match[1]), field: match[2] });
  }
  return fields;
}

export function parseRustSchemaVersion(source) {
  const matches = [...source.matchAll(/schema_version:\s*(\d+)\b/g)];
  if (matches.length !== 1) return null;
  return Number(matches[0][1]);
}

/**
 * ProcessRow field -> Rust type, so optionality is derived from the source of
 * truth rather than from a duplicated list.
 */
export function parseRustProcessRow(source) {
  const start = source.indexOf("pub struct ProcessRow {");
  if (start < 0) return null;
  const end = source.indexOf("\n}", start);
  if (end < 0) return null;
  const body = source.slice(start, end);
  const fields = new Map();
  for (const match of body.matchAll(/^\s*pub\s+([a-z0-9_]+)\s*:\s*([^,\n]+),/gm)) {
    fields.set(match[1], match[2].trim());
  }
  return fields;
}

/** Evaluate a `(1 << 2) | (0x7f << 10)` style mask without eval. */
export function parseBitmaskExpression(expression) {
  const terms = expression.split("|").map((term) => term.trim()).filter(Boolean);
  let mask = 0;
  for (const term of terms) {
    const shifted = term.match(/^\(\s*(0x[0-9a-fA-F]+|\d+)\s*<<\s*(\d+)\s*\)$/);
    if (shifted) {
      mask |= Number(shifted[1]) << Number(shifted[2]);
      continue;
    }
    const plain = term.match(/^(0x[0-9a-fA-F]+|\d+)$/);
    if (plain) {
      mask |= Number(plain[1]);
      continue;
    }
    return null;
  }
  return mask;
}

/** Ordered decoder contract declared by the TypeScript consumer. */
export function parseTsContract(source) {
  const listMatch = source.match(/const METRIC_FIELDS = \[([\s\S]*?)\]\s*as const;/);
  const legacyMatch = source.match(/const LEGACY_SPARSE_FIELD_COUNT = (\d+);/);
  const optionalMatch = source.match(/const OPTIONAL_METRICS = ([^;]+);/);
  const acceptedVersions = new Set(
    [...source.matchAll(/version !== (\d+)/g)].map((match) => Number(match[1])),
  );
  const fields = listMatch
    ? [...listMatch[1].matchAll(/"([A-Za-z0-9_]+)"/g)].map((match) => match[1])
    : null;
  return {
    fields,
    legacySparseFieldCount: legacyMatch ? Number(legacyMatch[1]) : null,
    optionalMask: optionalMatch ? parseBitmaskExpression(optionalMatch[1]) : null,
    optionalExpression: optionalMatch ? optionalMatch[1].trim() : null,
    acceptedVersions: [...acceptedVersions].sort((a, b) => a - b),
  };
}

export function readContractSources(root = REPO_ROOT) {
  const read = (relative) => readFileSync(join(root, relative), "utf8");
  return {
    root,
    delta: read(RUST_SOURCES.delta),
    monitor: read(RUST_SOURCES.monitor),
    ts: read(TS_DELTA_SOURCE),
  };
}

/**
 * Compare the two declarations. Returns `{ ok, failures, contract }` with
 * human-readable failure lines naming the exact position, so a peer receiving
 * a reproducer knows where to look without re-deriving anything.
 */
export function compareContracts({ delta, monitor, ts }) {
  const failures = [];
  const rustFields = parseRustSparseFields(delta);
  const rustSchemaVersion = parseRustSchemaVersion(delta);
  const rustRow = parseRustProcessRow(monitor);
  const tsContract = parseTsContract(ts);
  const tsFields = tsContract.fields;
  const rustOptional = new Set();
  if (rustRow) {
    for (const [name, type] of rustRow) {
      if (/^Option</.test(type)) rustOptional.add(name);
    }
  }

  if (rustFields.length === 0) failures.push("rust: no changed!(bit, field) declarations found");
  if (!tsFields || tsFields.length === 0) failures.push("ts: METRIC_FIELDS not found or empty");
  if (!rustRow) failures.push("rust: ProcessRow struct not found in monitor.rs");
  if (rustSchemaVersion === null) failures.push("rust: exactly one schema_version:N expected in process_delta.rs");
  if (tsContract.acceptedVersions.length === 0) failures.push("ts: no accepted schema versions found");
  if (tsContract.optionalMask === null) failures.push("ts: OPTIONAL_METRICS could not be evaluated");

  // 1. Bit numbers must be a dense 0..n-1 sequence, in declaration order.
  rustFields.forEach((entry, index) => {
    if (entry.bit !== index) {
      failures.push(
        `rust: bit sequence broken at declaration ${index}: expected bit ${index}, found ${entry.bit} (${entry.field})`,
      );
    }
  });
  const seenBits = new Set();
  for (const entry of rustFields) {
    if (seenBits.has(entry.bit)) failures.push(`rust: duplicate bit ${entry.bit} (${entry.field})`);
    seenBits.add(entry.bit);
  }

  // 2. Every sparse metric must be a real ProcessRow field, or the producer
  //    cannot serialize it at all.
  if (rustRow) {
    for (const entry of rustFields) {
      if (!rustRow.has(entry.field)) {
        failures.push(`rust: sparse field ${entry.field} is not a ProcessRow field`);
      }
    }
  }

  // 3. Ordered name agreement.
  if (tsFields) {
    if (rustFields.length !== tsFields.length) {
      failures.push(
        `field-count: rust declares ${rustFields.length} sparse metrics, ts decodes ${tsFields.length}`,
      );
    }
    const length = Math.min(rustFields.length, tsFields.length);
    for (let index = 0; index < length; index += 1) {
      const expected = snakeToCamel(rustFields[index].field);
      const actual = tsFields[index];
      if (expected !== actual) {
        failures.push(
          `field-order: bit ${index} rust=${rustFields[index].field} (${expected}) ts=${actual}`,
        );
      }
    }
  }

  // 4. Optionality agreement: a field that can be absent on the wire must be
  //    nullable in the decoder, and a measured field must not be.
  if (tsContract.optionalMask !== null && rustRow) {
    for (const entry of rustFields) {
      const tsOptional = (tsContract.optionalMask & (1 << entry.bit)) !== 0;
      const rustIsOptional = rustOptional.has(entry.field);
      if (tsOptional !== rustIsOptional) {
        failures.push(
          `optionality: bit ${entry.bit} ${entry.field} rust=${rustIsOptional ? "Option" : "measured"
          } ts=${tsOptional ? "nullable" : "required"}`,
        );
      }
      if (
        tsContract.optionalMask & (1 << entry.bit)
          ? false
          : !rustRow.has(entry.field)
      ) {
        // already reported above; kept for readability of the mask mapping
      }
    }
    for (const [name, type] of rustRow) {
      if (!/^Option</.test(type)) continue;
      if (IDENTITY_FIELDS.includes(name)) continue;
      const declared = rustFields.find((entry) => entry.field === name);
      if (!declared) {
        failures.push(`optionality: ProcessRow ${name} is Option but has no sparse bit`);
      }
    }
  }

  // 5. Schema agreement: the consumer must accept exactly the emitted version
  //    (older accepted versions are allowed only for documented compatibility).
  if (rustSchemaVersion !== null && tsContract.acceptedVersions.length > 0) {
    if (!tsContract.acceptedVersions.includes(rustSchemaVersion)) {
      failures.push(
        `schema: producer emits v${rustSchemaVersion}, decoder accepts [${tsContract.acceptedVersions.join(", ")}]`,
      );
    }
    const newest = tsContract.acceptedVersions[tsContract.acceptedVersions.length - 1];
    if (rustSchemaVersion !== newest) {
      failures.push(
        `schema: producer emits v${rustSchemaVersion} but decoder accepts a newer v${newest}; stale producer`,
      );
    }
  }

  // 6. The legacy compatibility branch must describe the pre-v3 width.
  if (
    tsContract.legacySparseFieldCount !== null
    && tsFields
    && tsContract.legacySparseFieldCount >= tsFields.length
  ) {
    failures.push(
      `legacy: LEGACY_SPARSE_FIELD_COUNT=${tsContract.legacySparseFieldCount} must be smaller than the current ${tsFields.length}`,
    );
  }

  return {
    ok: failures.length === 0,
    failures,
    contract: {
      rustSparseFieldCount: rustFields.length,
      rustSchemaVersion,
      rustOptionalFields: [...rustOptional].sort(),
      tsFieldCount: tsFields ? tsFields.length : 0,
      tsLegacySparseFieldCount: tsContract.legacySparseFieldCount,
      tsOptionalExpression: tsContract.optionalExpression,
      tsAcceptedVersions: tsContract.acceptedVersions,
      bitOrder: rustFields.map((entry) => ({
        bit: entry.bit,
        rust: entry.field,
        ts: snakeToCamel(entry.field),
      })),
    },
  };
}

export function verifyContract(root = REPO_ROOT) {
  let sources;
  try {
    sources = readContractSources(root);
  } catch (error) {
    return { ok: false, failures: [`source-read: ${error.message}`], contract: null };
  }
  const result = compareContracts(sources);
  return { ...result, root };
}

function main(argv) {
  const json = argv.includes("--json");
  if (argv.some((arg) => arg !== "--json")) {
    process.stderr.write("usage: node scripts/task-parity-swarm-20261101-f-contract.mjs [--json]\n");
    process.exitCode = 2;
    return;
  }
  const result = verifyContract();
  if (json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    const contract = result.contract;
    if (contract) {
      process.stdout.write(
        `F sparse-delta contract: rust ${contract.rustSparseFieldCount} fields v${contract.rustSchemaVersion} `
        + `(optional: ${contract.rustOptionalFields.join(",")})\n`
        + `                       ts   ${contract.tsFieldCount} fields, legacy ${contract.tsLegacySparseFieldCount}, `
        + `optional mask ${contract.tsOptionalExpression}, accepts v${contract.tsAcceptedVersions.join("/v")}\n`,
      );
    }
    if (result.ok) {
      process.stdout.write("PASS: producer and decoder agree on order, optionality and schema.\n");
    } else {
      process.stdout.write("FAIL: contract drift detected\n");
      for (const failure of result.failures) process.stdout.write(`  - ${failure}\n`);
    }
  }
  process.exitCode = result.ok ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  main(process.argv.slice(2));
}
