import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";

const source = file => readFileSync(new URL("../src-tauri/src/"+file,import.meta.url),"utf8");

test("Startup inventory and scheduled mutation never spawn console processes",()=>{
  const management=source("startup_management.rs");
  const scheduler=source("startup_scheduler.rs");
  for (const [name,code] of [["startup management",management],["Task Scheduler",scheduler]]) {
    assert.doesNotMatch(code,/Command::new\s*\(/,name+" must not spawn a child process");
    assert.doesNotMatch(code,/\.spawn\s*\(/,name+" must not create any shell process");
  }
  assert.match(scheduler,/CoCreateInstance\(&TaskScheduler/);
  assert.match(scheduler,/\.GetTasks\(TASK_ENUM_HIDDEN\.0\)/);
  assert.match(scheduler,/\.SetEnabled\(VARIANT_BOOL/);
  assert.match(scheduler,/expected_command/);
  assert.match(scheduler,/expected_enabled/);
});
test("UI inventory hook coalesces redundant refreshes; backend rechecks after gate",()=>{
  const hook=readFileSync(new URL("../src/hooks/use-system-inventory.ts",import.meta.url),"utf8");
  const backend=source("system_inventory.rs");
  assert.match(hook,/existing\.promise/);
  assert.match(hook,/existing\.promise\.catch\(\(\) => undefined\)\.then/);
  assert.match(backend,/let requested_at = Instant::now\(\)/);
  assert.match(backend,/\*stamp >= requested_at/);
  assert.match(backend,/simultaneous_forced_startup_requests_share_one_snapshot/);
});
test("scheduled changes use one native COM connection and revalidate live state",()=>{
  const native=source("startup_scheduler.rs");
  const inventory=source("system_inventory.rs");
  assert.match(inventory,/SchedulerSession::new/);
  assert.match(inventory,/scheduled_session\.as_ref\(\)/);
  assert.match(inventory,/session\.set_enabled\(&row\.id/);
  assert.match(native,/task\.Enabled\(\)/);
  assert.match(native,/action_command/);
  assert.match(native,/has_logon_or_boot/);
  assert.match(native,/starts_with\("\\\\microsoft\\\\windows\\\\"\)/);
});
