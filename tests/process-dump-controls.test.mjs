import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";

const root = new URL("../", import.meta.url);
const rust = readFileSync(new URL("src-tauri/src/process_dump.rs", root), "utf8");
const component = readFileSync(new URL("src/components/process-dump-controls.tsx", root), "utf8");
const inspector = readFileSync(new URL("src/components/process-inspector-tabs.tsx", root), "utf8");

test("lane E constants match between Rust and the React confirmation copy", () => {
  assert.match(rust, /MAX_DUMP_FILE_BYTES: u64 = 256 \* 1024 \* 1024;/);
  assert.match(rust, /MAX_DUMP_DIR_BYTES: u64 = 1024 \* 1024 \* 1024;/);
  assert.match(rust, /MIN_FREE_BYTES: u64 = 512 \* 1024 \* 1024;/);
  assert.match(rust, /DUMP_TYPE_NORMAL: u32 = 0x0000_0000;/);
  assert.match(rust, /DUMP_TYPE_LABEL: &str = "MiniDumpNormal";/);
  assert.match(rust, /MAX_TARGET_THREADS: usize = 4096;/);
  assert.match(rust, /MAX_TARGET_MODULES: usize = 8192;/);
  assert.match(component, /DUMP_MAX_FILE_BYTES=256\*1024\*1024;/);
  assert.match(component, /DUMP_MAX_DIR_BYTES=1024\*1024\*1024;/);
  assert.match(component, /DUMP_MIN_FREE_BYTES=512\*1024\*1024;/);
  assert.match(component, /DUMP_REQUIRED_FREE_BYTES=2\*DUMP_MAX_FILE_BYTES\+DUMP_MIN_FREE_BYTES;/);
});

test("dump output is bounded at the write callback, not after publication", () => {
  assert.match(rust, /#\[repr\(C, packed\(4\)\)\]/);
  assert.match(rust, /offset_of!\(MinidumpCallbackInput, callback_type\) == 12/);
  assert.match(rust, /offset_of!\(MinidumpCallbackInput, io\) == 16/);
  assert.match(rust, /IO_START_CALLBACK/);
  assert.match(rust, /IO_WRITE_ALL_CALLBACK/);
  assert.match(rust, /let end = io\.offset\.saturating_add\(bytes\);/);
  assert.match(rust, /if end > context\.limit \{/);
  assert.match(rust, /CallbackFailure::SizeCap/);
  assert.match(rust, /dbghelp did not use the bounded alternate-I\/O callback/);
  assert.match(rust, /\.saturating_mul\(2\)\s*\.saturating_add\(self\.min_free_bytes\)/);
  assert.match(rust, /cleanup_stale_partials/);
  assert.match(rust, /PARTIAL_PREFIX: &str = "task-dump-";/);
  assert.doesNotMatch(rust, /MiniDumpWithFullMemory\s*\|/);
  assert.doesNotMatch(rust, /std::thread::spawn|thread::spawn|set_interval/);
});

test("dump creation uses exact identity, critical/PPL refusal, fixed path and atomic cleanup", () => {
  assert.match(rust, /PROCESS_QUERY_INFORMATION \| PROCESS_QUERY_LIMITED_INFORMATION \| PROCESS_VM_READ/);
  assert.match(rust, /crate::process_mutation_safety::require_unprotected_process\(process\.0\)/);
  assert.match(rust, /is_reserved_image\(&image\)/);
  assert.match(rust, /Taskmgr\.exe/);
  assert.match(rust, /require_unprotected_process\(process\.0\)/);
  assert.match(rust, /verify_exact\(process\.0, expected_ticks\)/);
  assert.match(rust, /target_exited_during_dump/);
  assert.match(rust, /\.create_new\(true\)/);
  assert.match(rust, /GetFinalPathNameByHandleW/);
  assert.match(rust, /FILE_ATTRIBUTE_REPARSE_POINT/);
  assert.match(rust, /MoveFileExW/);
  assert.match(rust, /MOVEFILE_WRITE_THROUGH/);
  assert.match(rust, /restrict_dump_acl\(&canonical, true\)/);
  assert.match(rust, /restrict_dump_acl\(&temp_path, false\)/);
  assert.match(rust, /PROTECTED_DACL_SECURITY_INFORMATION/);
  assert.match(rust, /SetNamedSecurityInfoW/);
  assert.match(rust, /b"MDMP"/);
  assert.match(rust, /fail_after_temp/);
  assert.match(rust, /fn default_output_dir\(\)/);
  assert.match(rust, /join\("Task"\)\.join\("ProcessDumps"\)/);
  assert.match(rust, /pub fn create_default\(/);
  assert.match(rust, /pub fn create_with_limits\(/);
  assert.doesNotMatch(rust, /output_dir.*invoke|invoke.*output_dir/);
});

test("React control is explicit, on-demand, path-free and not a Details tab", () => {
  assert.match(component, /export function ProcessDumpControls\(/);
  assert.match(component, /invoke<DumpOutcome>\("create_process_dump",\{/);
  assert.match(component, /pid:row\.pid,creationTicks:row\.creationTicks,consent:true,/);
  assert.match(component, /I understand this dump may contain sensitive memory/);
  assert.match(component, /setAcknowledged\(event\.currentTarget\.checked\)/);
  assert.match(component, /targetExitedDuringDump/);
  assert.doesNotMatch(component, /outputDir|output_dir|type="file"|<details/i);
  assert.doesNotMatch(component, /setInterval|setTimeout|get_process_dump|listen\(/);
  assert.doesNotMatch(component, /useEffect\([^)]*invoke|invoke[^;]*useEffect/s);
  assert.doesNotMatch(inspector, /\["dump"|"Dump"/);
});
