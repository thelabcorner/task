import test from "node:test";
import assert from "node:assert/strict";
import { suggest } from "../src/lib/search-suggestions.ts";

const row = {name:"PowerToys.exe", pid:312, executable:"C:\\Apps\\PowerToys.exe",
  cpu:2, cpuReady:true, memory:1024};
const second = {...row, pid:500, cpu:3, memory:2048};
const lookup = (text, rows) => suggest(text, text.length, undefined, rows);

test("suggestions aggregate exact executable names and leave source rows untouched", () => {
  const rows = [Object.freeze(row), Object.freeze(second), {...row,name:"PowerToys.Run.exe",pid:600}];
  const results = lookup("po", rows);
  assert.equal(results.length, 2);
  assert.equal(results[0].summary.count, 2);
  assert.equal(results[0].summary.cpu, 5);
  assert.equal(results[0].summary.memory, 3072);
  assert.equal(results[0].summary.executable, row.executable);
  assert.equal(results[1].summary.count, 1);
  assert.equal(lookup("pid:5", rows)[0].summary.pid, 500);
});

test("unavailable metrics and mixed paths stay explicit", () => {
  const rows = [row, {...second, executable:"D:\\Other\\PowerToys.exe", cpuReady:false, memory:NaN}];
  const {summary} = lookup("name:pow", rows)[0];
  assert.equal(summary.mixed, true);
  assert.equal(summary.executable, null);
  assert(Number.isNaN(summary.cpu));
  assert(Number.isNaN(summary.memory));
  assert.equal(lookup("path:C", rows)[0].summary.count, 1);
});

test("owner icon metadata and filter expressions stay independent", () => {
  const [owner] = suggest("pow", 3, offer => offer(row.name, "App", "Startup", row.executable));
  assert.equal(owner.executable, row.executable);
  assert.equal(owner.value, row.name);
  assert.equal(owner.summary, undefined);
  assert.equal(lookup("cpu>", [row])[0].summary, undefined);
  assert.equal(lookup("cpu>10% -po", [row])[0].value, "cpu>10% -PowerToys.exe");
});
