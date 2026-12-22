// Lane-D evidence helper: compare two UIA text snapshots of the same window and
// reconstruct rendered rows from element geometry, so "the values changed" is a
// measurement with timestamps rather than an impression.
//
// Usage: node scripts/lane-d-uia-diff.mjs <sampleA.json> <sampleB.json> [outPrefix]
//
// Row reconstruction: text elements are grouped by vertical position (within a
// small tolerance) and ordered by x. A "row" is therefore what a human sees on one
// visual line, independent of DOM structure or role names.
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const [fileA, fileB, outPrefix] = process.argv.slice(2);
if (!fileA || !fileB) {
  console.error("usage: node scripts/lane-d-uia-diff.mjs <sampleA.json> <sampleB.json> [outPrefix]");
  process.exit(2);
}

const load = path => {
  const raw = JSON.parse(readFileSync(resolve(path), "utf8"));
  const texts = (raw.records ?? [])
    .filter(record => record.type === "ControlType.Text" && typeof record.name === "string" && record.name.trim().length)
    .filter(record => record.rect && !record.offscreen)
    .map(record => ({ text: record.name.trim(), x: record.rect.x, y: record.rect.y, w: record.rect.w, h: record.rect.h }));
  return { raw, texts };
};

function buildRows(texts, tolerance = 7) {
  const sorted = [...texts].sort((a, b) => a.y - b.y || a.x - b.x);
  const rows = [];
  for (const item of sorted) {
    const row = rows.find(candidate => Math.abs(candidate.y - item.y) <= tolerance);
    if (row) row.cells.push(item);
    else rows.push({ y: item.y, cells: [item] });
  }
  return rows.map(row => ({
    y: row.y,
    text: row.cells.sort((a, b) => a.x - b.x).map(cell => cell.text).join(" | "),
    cells: row.cells.sort((a, b) => a.x - b.x).map(cell => cell.text),
  }));
}

const numericPattern = /\d[\d,.]*\s?(?:%|MB|GB|KB|B\/s|KB\/s|MB\/s|ms|s|°C|MHz|GB\/s|MB\/s)/g;
const extractNumbers = text => (text.match(numericPattern) ?? []).map(value => value.trim());

const A = load(fileA);
const B = load(fileB);
const rowsA = buildRows(A.texts);
const rowsB = buildRows(B.texts);

// Pair rows by exact text of their first cell (e.g. a process name) where possible.
const keyOf = row => row.cells[0] ?? "";
const byKeyB = new Map();
for (const row of rowsB) if (!byKeyB.has(keyOf(row))) byKeyB.set(keyOf(row), row);

const comparisons = [];
for (const row of rowsA) {
  const partner = byKeyB.get(keyOf(row));
  if (!partner) continue;
  const numbersA = extractNumbers(row.text);
  const numbersB = extractNumbers(partner.text);
  if (!numbersA.length && !numbersB.length) continue;
  const changed = numbersA.slice(0, 8).join(",") !== numbersB.slice(0, 8).join(",");
  comparisons.push({
    key: keyOf(row),
    aText: row.text,
    bText: partner.text,
    aNumbers: numbersA,
    bNumbers: numbersB,
    changed,
  });
}

const changedRows = comparisons.filter(row => row.changed);
const allTextA = A.texts.map(item => item.text);
const allTextB = B.texts.map(item => item.text);
const onlyInA = allTextA.filter(text => !allTextB.includes(text));
const onlyInB = allTextB.filter(text => !allTextA.includes(text));

const summary = {
  kind: "lane-d-uia-diff",
  sampleA: {
    file: resolve(fileA),
    label: A.raw.label,
    observedAt: A.raw.observedAt,
    windowTitle: A.raw.process?.title,
    pid: A.raw.process?.pid,
    appNodes: A.raw.summary?.appNodes,
    textNodes: A.texts.length,
    rows: rowsA.length,
  },
  sampleB: {
    file: resolve(fileB),
    label: B.raw.label,
    observedAt: B.raw.observedAt,
    windowTitle: B.raw.process?.title,
    pid: B.raw.process?.pid,
    appNodes: B.raw.summary?.appNodes,
    textNodes: B.texts.length,
    rows: rowsB.length,
  },
  pairedNumericRows: comparisons.length,
  changedNumericRows: changedRows.length,
  changedRows: changedRows.slice(0, 40),
  onlyInA: onlyInA.slice(0, 60),
  onlyInB: onlyInB.slice(0, 60),
  rowsA: rowsA.map(row => row.text).slice(0, 200),
  rowsB: rowsB.map(row => row.text).slice(0, 200),
};

const lines = [];
lines.push(`# UIA rendered-value comparison (${A.raw.label} vs ${B.raw.label})`);
lines.push("");
lines.push(`- A: ${A.raw.observedAt} | pid ${A.raw.process?.pid} | ${A.raw.summary?.appNodes} app nodes | ${A.texts.length} visible text nodes | ${rowsA.length} visual rows`);
lines.push(`- B: ${B.raw.observedAt} | pid ${B.raw.process?.pid} | ${B.raw.summary?.appNodes} app nodes | ${B.texts.length} visible text nodes | ${rowsB.length} visual rows`);
lines.push(`- Numeric rows paired by leading cell: ${comparisons.length}; of those, changed between samples: **${changedRows.length}**`);
lines.push("");
if (changedRows.length) {
  lines.push("| Leading cell | Sample A values | Sample B values |");
  lines.push("|---|---|---|");
  for (const row of changedRows.slice(0, 25)) {
    const clean = value => String(value).replace(/\|/g, "\\|");
    lines.push(`| ${clean(row.key)} | ${clean(row.aNumbers.join(" "))} | ${clean(row.bNumbers.join(" "))} |`);
  }
  lines.push("");
}
lines.push("<details><summary>Reconstructed rows, sample A</summary>");
lines.push("");
for (const text of summary.rowsA) lines.push(`- ${text}`);
lines.push("</details>");
lines.push("");
lines.push("<details><summary>Reconstructed rows, sample B</summary>");
lines.push("");
for (const text of summary.rowsB) lines.push(`- ${text}`);
lines.push("</details>");

const prefix = outPrefix ?? "native-runtime-uia-diff";
writeFileSync(`${prefix}.json`, JSON.stringify(summary, null, 2) + "\n", "utf8");
writeFileSync(`${prefix}.md`, lines.join("\n") + "\n", "utf8");
console.log(`WROTE ${prefix}.json and ${prefix}.md`);
console.log(`paired=${comparisons.length} changed=${changedRows.length} textA=${A.texts.length} textB=${B.texts.length}`);
