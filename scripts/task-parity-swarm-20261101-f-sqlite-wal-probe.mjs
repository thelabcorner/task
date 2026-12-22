#!/usr/bin/env node
/**
 * F — SQLite WAL read-only startup probe (evidence for the archive lifecycle v2 claim).
 *
 * Question under review: `enabled_on_disk()` now reads the persisted opt-in flag
 * through a SQLITE_OPEN_READ_ONLY connection. Could that startup read create a
 * `-shm` sidecar when a `-wal` already exists, and could it corrupt data?
 *
 * This probe is deliberately independent of the Rust process. It uses Node's
 * built-in SQLite binding, so it exercises the same on-disk format and WAL
 * protocol, then reports exactly which files appear and whether the database
 * bytes changed. It never touches a real Task archive: every path is created
 * under the OS temp directory and removed afterwards.
 *
 * Scenarios:
 *   A. normal: writer still connected, so `-shm` already exists.
 *   B. pathological: `-wal` present, `-shm` absent (crash / deleted sidecar).
 *   C. no WAL at all: plain rollback-journal database.
 *
 * LIMITS: Node's SQLite build is not rusqlite's bundled build; both are modern
 * SQLite 3.4x/3.5x and share the WAL file protocol, so this proves the
 * mechanism, not byte-identical library behaviour. Directory-ACL denial is not
 * simulated here.
 */
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const hash = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");
const sidecars = (path) => ({
  wal: existsSync(`${path}-wal`),
  shm: existsSync(`${path}-shm`),
  size: existsSync(path) ? statSync(path).size : null,
  sha256: existsSync(path) ? hash(path) : null,
});

function seedWal(path, enabled) {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;");
  db.exec("CREATE TABLE settings(name TEXT PRIMARY KEY, value TEXT NOT NULL);");
  db.prepare("INSERT INTO settings(name,value) VALUES('enabled',?)").run(enabled);
  return db; // keep the writer open so the WAL is genuinely uncheckpointed
}

function readEnabledReadOnly(path) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const row = db.prepare("SELECT value FROM settings WHERE name='enabled'").get();
    return row ? String(row.value) : null;
  } finally {
    db.close();
  }
}

const root = mkdtempSync(join(tmpdir(), "f-wal-probe-"));
const report = { type: "f-sqlite-wal-probe", scenarios: {} };

try {
  {
    const db = new DatabaseSync(join(root, "version.sqlite"));
    report.sqliteVersion = db.prepare("SELECT sqlite_version() AS v").get().v;
    db.close();
  }

  // A — writer connected, so the -shm already exists.
  {
    const dir = join(root, "a");
    mkdirSync(dir, { recursive: true });
    const path = join(dir, "flight.sqlite");
    const writer = seedWal(path, "1");
    const before = sidecars(path);
    const value = readEnabledReadOnly(path);
    const after = sidecars(path);
    report.scenarios.normalExistingShm = {
      value,
      shmPresentBefore: before.shm,
      walPresentBefore: before.wal,
      shmCreatedByReader: !before.shm && after.shm,
      databaseBytesChanged: before.sha256 !== after.sha256,
    };
    writer.close();
  }

  // B — -wal present, -shm absent: copy only db + wal into a clean directory.
  {
    const sourceDir = join(root, "b-src");
    mkdirSync(sourceDir, { recursive: true });
    const source = join(sourceDir, "flight.sqlite");
    const writer = seedWal(source, "1");

    const targetDir = join(root, "b");
    mkdirSync(targetDir, { recursive: true });
    const target = join(targetDir, "flight.sqlite");
    copyFileSync(source, target);
    copyFileSync(`${source}-wal`, `${target}-wal`);

    const before = sidecars(target);
    const value = readEnabledReadOnly(target);
    const after = sidecars(target);
    report.scenarios.walWithoutShm = {
      value,
      shmPresentBefore: before.shm,
      walPresentBefore: before.wal,
      shmCreatedByReader: !before.shm && after.shm,
      databaseBytesChanged: before.sha256 !== after.sha256,
      fileCountAfter: [target, `${target}-wal`, `${target}-shm`].filter((p) => existsSync(p)).length,
    };
    writer.close();
  }

  // C — no WAL: plain rollback-journal database.
  {
    const dir = join(root, "c");
    mkdirSync(dir, { recursive: true });
    const path = join(dir, "flight.sqlite");
    const db = new DatabaseSync(path);
    db.exec("CREATE TABLE settings(name TEXT PRIMARY KEY, value TEXT NOT NULL);");
    db.prepare("INSERT INTO settings(name,value) VALUES('enabled','0')").run();
    db.close();
    const before = sidecars(path);
    const value = readEnabledReadOnly(path);
    const after = sidecars(path);
    report.scenarios.noWal = {
      value,
      shmPresentBefore: before.shm,
      walPresentBefore: before.wal,
      shmCreatedByReader: !before.shm && after.shm,
      databaseBytesChanged: before.sha256 !== after.sha256,
    };
  }

  report.verdict = {
    readOnlyCanCreateShm: Object.values(report.scenarios).some((s) => s.shmCreatedByReader),
    databaseBytesEverChanged: Object.values(report.scenarios).some((s) => s.databaseBytesChanged),
    note: "A -shm sidecar is a WAL index, not database content: it is recreated on demand and carries no user rows.",
  };
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
} finally {
  // Windows keeps a brief handle on WAL/shm files after close; cleanup is
  // best-effort and must never turn a successful probe into a failure. Only
  // synthetic temp files are removed - never a user profile path.
  for (const path of [
    join(root, "a", "flight.sqlite"),
    join(root, "a", "flight.sqlite-wal"),
    join(root, "a", "flight.sqlite-shm"),
    join(root, "b", "flight.sqlite"),
    join(root, "b", "flight.sqlite-wal"),
    join(root, "b", "flight.sqlite-shm"),
    join(root, "b-src", "flight.sqlite"),
    join(root, "b-src", "flight.sqlite-wal"),
    join(root, "b-src", "flight.sqlite-shm"),
    join(root, "c", "flight.sqlite"),
    join(root, "c", "flight.sqlite-wal"),
    join(root, "c", "flight.sqlite-shm"),
    join(root, "version.sqlite"),
  ]) {
    try {
      rmSync(path, { force: true, maxRetries: 5, retryDelay: 50 });
    } catch { /* a lingering Windows handle is not a probe failure */ }
  }
  try {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  } catch {
    process.stderr.write(`probe temp dir retained (Windows handle): ${root}\n`);
  }
}
