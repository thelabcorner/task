import { test } from "node:test";
import assert from "node:assert/strict";
import {
  RUN_TASK_COMMAND,
  buildRunTaskRequest,
  formatLaunchNotice,
} from "../src/lib/run-task-request.ts";

const base = {
  executable: "  notepad.exe  ",
  arguments: '  --flag "two words"  ',
  workingDirectory: "   ",
  elevated: false,
};

test("Run new task uses one named native command and normalizes only the executable boundary", () => {
  assert.equal(RUN_TASK_COMMAND, "run_new_task_ex");
  assert.deepEqual(buildRunTaskRequest(base), {
    executable: "notepad.exe",
    // Native task_launch.rs trims the raw command line; the UI must not split,
    // reorder or re-quote the user's argument text.
    arguments: '  --flag "two words"  ',
    workingDirectory: null,
    elevated: false,
  });
});

test("empty or whitespace-only application never produces a launch request", () => {
  for (const executable of ["", "   ", "\t\n"]) {
    assert.equal(buildRunTaskRequest({ ...base, executable }), null);
  }
});

test("working directory is omitted when blank and preserved when explicit", () => {
  assert.equal(buildRunTaskRequest({ ...base, workingDirectory: "" }).workingDirectory, null);
  assert.equal(buildRunTaskRequest({ ...base, workingDirectory: "\t" }).workingDirectory, null);
  assert.equal(
    buildRunTaskRequest({ ...base, workingDirectory: "  C:\\Temp\\task  " }).workingDirectory,
    "C:\\Temp\\task",
  );
});

test("elevation is an explicit boolean, never inferred from executable text", () => {
  assert.equal(buildRunTaskRequest({ ...base, elevated: false }).elevated, false);
  assert.equal(buildRunTaskRequest({ ...base, elevated: true }).elevated, true);
  assert.equal(
    buildRunTaskRequest({ ...base, executable: "runas.exe", elevated: false }).elevated,
    false,
  );
});

test("success receipt distinguishes direct and elevated launches and only shows a real PID", () => {
  const request = { executable: "notepad.exe" };
  assert.equal(
    formatLaunchNotice(request, { pid: 4321, elevated: false }),
    "Started: notepad.exe · PID 4321",
  );
  assert.equal(
    formatLaunchNotice(request, { pid: 4321, elevated: true }),
    "Elevated task started: notepad.exe · PID 4321",
  );
  assert.equal(
    formatLaunchNotice(request, { pid: null, elevated: true }),
    "Elevated task started: notepad.exe",
  );
  for (const pid of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.equal(
      formatLaunchNotice(request, { pid, elevated: false }),
      "Started: notepad.exe",
      `invalid PID ${pid} must not be displayed as a process identity`,
    );
  }
});

import {
  RUN_TASK_HISTORY_LIMIT,
  filterRunHistory,
  loadRunHistory,
  normalizeRunHistory,
  pushRunHistory,
  removeRunHistory,
  saveRunHistory,
  loadAdvancedOpen,
  saveAdvancedOpen,
} from "../src/lib/run-task-history.ts";
import {
  isWorkingDirectoryError,
  runTaskExecutableHint,
  runTaskWorkingDirectoryHint,
} from "../src/lib/run-task-request.ts";

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => void map.set(key, String(value)),
  };
}

test("MRU history is most-recent-first, case-insensitively unique and bounded", () => {
  let history = [];
  history = pushRunHistory(history, "notepad.exe");
  history = pushRunHistory(history, "calc.exe");
  history = pushRunHistory(history, "  NOTEPAD.exe ");
  assert.deepEqual(history, ["NOTEPAD.exe", "calc.exe"]);
  for (let index = 0; index < RUN_TASK_HISTORY_LIMIT + 5; index++) {
    history = pushRunHistory(history, `app${index}.exe`);
  }
  assert.equal(history.length, RUN_TASK_HISTORY_LIMIT);
  assert.equal(history[0], `app${RUN_TASK_HISTORY_LIMIT + 4}.exe`);
  assert.deepEqual(pushRunHistory(["a.exe"], "   "), ["a.exe"]);
});

test("MRU history rejects corrupt storage and supports forget and filtering", () => {
  assert.deepEqual(normalizeRunHistory({ not: "an array" }), []);
  assert.deepEqual(normalizeRunHistory([1, null, "", "x.exe", "X.EXE"]), ["x.exe"]);
  const store = memoryStorage({ "task.runTask.history": "{not json" });
  assert.deepEqual(loadRunHistory(store), []);
  saveRunHistory(["b.exe", "a.exe"], store);
  assert.deepEqual(loadRunHistory(store), ["b.exe", "a.exe"]);
  assert.deepEqual(removeRunHistory(["b.exe", "a.exe"], " B.EXE "), ["a.exe"]);
  const all = ["C:\\Tools\\code.exe", "cmd.exe", "notepad.exe"];
  assert.deepEqual(filterRunHistory(all, ""), all);
  assert.deepEqual(filterRunHistory(all, "c"), ["C:\\Tools\\code.exe", "cmd.exe"]);
  assert.deepEqual(filterRunHistory(all, "tools"), ["C:\\Tools\\code.exe"]);
  assert.deepEqual(filterRunHistory(all, "notepad.exe"), [], "an exact match is not re-suggested");
});

test("advanced disclosure preference persists as a boolean", () => {
  const store = memoryStorage();
  assert.equal(loadAdvancedOpen(store), false);
  saveAdvancedOpen(true, store);
  assert.equal(loadAdvancedOpen(store), true);
  saveAdvancedOpen(false, store);
  assert.equal(loadAdvancedOpen(store), false);
});

test("client hints mirror native validation without replacing it", () => {
  assert.equal(runTaskWorkingDirectoryHint(""), null);
  assert.equal(runTaskWorkingDirectoryHint("C:\\Temp"), null);
  assert.equal(runTaskWorkingDirectoryHint("\\\\server\\share"), null);
  assert.match(runTaskWorkingDirectoryHint("relative\\dir"), /absolute/);
  assert.equal(runTaskExecutableHint('"C:\\Program Files\\a.exe"'), null);
  assert.match(runTaskExecutableHint('a.exe --flag "x"'), /arguments/i);
  assert.equal(isWorkingDirectoryError("The working directory is not a folder."), true);
  assert.equal(isWorkingDirectoryError("Elevation was cancelled."), false);
});
