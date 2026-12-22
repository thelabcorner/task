import { test } from "node:test";
import assert from "node:assert/strict";
import { matchCommands, matchProcesses } from "../src/lib/command-registry.ts";
import { portsForProcess } from "../src/lib/port-association.ts";
import { clampDrawerHeight } from "../src/lib/drawer-layout.ts";

const row = (pid, name, startedAt) => ({
  pid, name, startedAt, parentPid: null, executable: "C:\\Apps\\" + name,
  cpu: 0, memory: 1_048_576, virtualMemory: 0, readBytesPerSec: 0, writtenBytesPerSec: 0,
});
test("DevTools command registry supports direct labels and shorthand queries", () => {
  assert.equal(matchCommands("ports")[0].command.id, "ports");
  assert.equal(matchCommands("live sort")[0].command.id, "live");
  assert.equal(matchCommands("settings")[0].command.id, "settings");
  assert(matchCommands("nonexistent-command-1000").length === 0);
  assert(matchCommands("").length <= 10);
});
test("Quick Open ranks PID matches and preserves process instance identity", () => {
  const rows = [row(100, "WebStorm64.exe", 1000), row(12345, "chrome.exe", 2000), row(345, "node.exe", 3000)];
  assert.equal(matchProcesses("@12345", rows)[0].row.name, "chrome.exe");
  assert.equal(matchProcesses("@WebStorm", rows)[0].key, "100:1000");
  assert.equal(matchProcesses("@", rows).length, 0);
  assert.equal(matchProcesses("@zzzzzzzz", rows).length, 0);
});
test("port-to-process joins require matching creation time; reused PID is never enough", () => {
  const first = row(1234, "node.exe", 2000);
  const listening = [{ pid: 1234, port: 5173, startedAt: 2000, bindings: ["127.0.0.1"], http: null },
    { pid: 1234, port: 5174, startedAt: 2001, bindings: ["0.0.0.0"], http: null }];
  assert.deepEqual(portsForProcess(listening, first).map(port => port.port), [5173]);
  assert.deepEqual(portsForProcess(listening, row(1234, "new-process.exe", 5000)), []);
});
test("bottom activity drawer bounds malformed values", () => {
  assert.equal(clampDrawerHeight(NaN), 230);
  assert.equal(clampDrawerHeight(-1), 140);
  assert.equal(clampDrawerHeight(9999), 500);
  assert.equal(clampDrawerHeight(234.7), 235);
});
