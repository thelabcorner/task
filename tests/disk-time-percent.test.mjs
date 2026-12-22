/**
 * Disk P3 — legacy PDH `% Disk Time` is surfaced with its own label.
 *
 * `% Disk Time` is queue-derived and can exceed 100%; Task Manager's Active
 * time is 100 - `% Idle Time`. Task now displays the legacy value only under
 * its own "Disk time" label, never as Active time and never as a percentage of
 * an Active-time series.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { DISK_TIME_LABEL, formatDiskTime } from "../src/lib/disk-time.ts";

const ROOT = join(fileURLToPath(import.meta.url), "..", "..");
const read = (relative) => readFileSync(join(ROOT, relative), "utf8");

test("absent or invalid disk-time readings render nothing, never a zero", () => {
  for (const value of [null, undefined, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.equal(formatDiskTime(value), "", `${String(value)} must not produce a reading`);
  }
});

test("a measured zero remains a measured zero", () => {
  assert.equal(formatDiskTime(0), "Disk time 0%");
});

test("queue-derived disk time may exceed 100 and keeps its own label", () => {
  assert.equal(DISK_TIME_LABEL, "Disk time");
  assert.equal(formatDiskTime(250), "Disk time 250%");
  assert.equal(formatDiskTime(5.974), "Disk time 6%");
  assert.equal(/active/i.test(formatDiskTime(250)), false);
});

test("the panel and the disk types wire the legacy value without relabelling Active time", () => {
  const panel = read("src/components/physical-disk-panel.tsx");
  // The legacy value is rendered from its own field and helper.
  assert.match(panel, /formatDiskTime\(disk\.diskTimePercent\)/);
  // Its tooltip names the real metric and warns it is not Active time.
  assert.match(panel, /PDH % Disk Time \(queue-derived; may exceed 100% and is not Active time\)/);
  // The Active cell still renders activePercent, not diskTimePercent, and it
  // must render it EXACTLY ONCE. A presence-only match cannot fail on a
  // duplicated element, which is how a second identical <strong> shipped and
  // made every row read "11.4% 11.4%" in the accessibility tree.
  const activeCells = [
    ...panel.matchAll(/<strong>\{number\(disk\.activePercent, "%"\)\}<\/strong>/g),
  ];
  assert.equal(
    activeCells.length,
    1,
    "the Active cell must render the measured percentage exactly once, never duplicated",
  );

  const hook = read("src/hooks/use-physical-disks.ts");
  const declarations = [...hook.matchAll(/diskTimePercent\?: number \| null;/g)];
  assert.equal(declarations.length, 2, "both PhysicalDisk and LogicalDiskVolume must type the field");
});
