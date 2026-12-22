# Task Startup apps — source-aware management (2026-10-11)

## Scope and philosophy

Task's Startup apps tab is a **Windows startup registration manager**, not a WMI report or a second Processes tab. It reports what each source actually knows, performs writes only where supported by that source, and never executes a startup command as a side effect of enumeration or editing.

Windows has multiple incompatible autostart mechanisms. A list cannot legitimately claim universal coverage merely because `Win32_StartupCommand` returned successfully. This implementation inventories recognizable Run/RunOnce keys (both WOW64 views), policy Run locations, currently loaded user hives, Windows Startup folders, Task Scheduler boot/logon triggers, packaged startup approval registrations where exposed, and the WMI fallback.

## Native source contracts

| Source | Discovery | Create | Update | Enable/disable | Delete |
|---|---|---|---|---|---|
| HKCU Run/RunOnce (64/32) | Registry API | Yes | Yes | Run | Yes |
| HKLM Run/RunOnce (64/32) | Registry API | With admin rights | With admin rights | Run, with admin rights | With admin rights |
| Loaded other-user HKU Run/RunOnce | Registry API | No | No | No | No |
| Policy-controlled Explorer Run | Registry API | No | No | No | No |
| Current/common Startup folders | Directory API + StartupApproved | No | No | For supported links | Yes |
| Other-user Startup folders | Directory API | No | No | No | No |
| Scheduled tasks with logon/boot triggers | PowerShell ScheduledTasks read / schtasks change | No | No | Third-party entries only | No |
| Packaged startup registrations | StartupApproved StartupTask metadata | No | No | No, app-specific WinRT controls | No |
| WMI-only discoveries | Win32_StartupCommand | No | No | No | No |

The **Add startup** dialog supports current-user and all-users Run/RunOnce creation in both 64-bit and 32-bit registry views. Enabling/disabling Run items uses Windows' StartupApproved binary state; approved states are treated as an undocumented Windows implementation detail, not a portable public API. Disabled timestamps are Windows FILETIME values.

A registry mutation is limited to an enumerated, allowlisted location. The client passes the selected source identity, prior command, and state; the backend compares the current source before touching it. Rename preserves the prior value type, migrates startup state, and rolls back a partially failed value rename. A delete confirmation is required in the UI. Machine-wide operations obey native ACL/UAC rules; Task never pretends elevation was granted.

Folder operations reject paths outside the recognized Startup folders and never execute links. Scheduled-task writes are bounded, isolated OS subprocesses; protected Microsoft Windows tasks are intentionally not toggleable. Packaged startup registrations require their own WinRT/app policy semantics; it would be incorrect to treat them as registry Run entries.

No scheduler, WMI, registry mutation, or icon discovery work has been introduced into the one-second CPU/process sampler.

## Evidence

The user's Windows host returned the following read-only enumeration:

- Registry: **51**
- Startup folders: **4**
- Boot/logon scheduled tasks: **58**
- Additional WMI-only discoveries: **11**
- **Total: 124 entries**; **916 ms** on the sampled machine, versus the 42 entries shown in the old WMI-only page.

This is a single measurement, not a p95 timing guarantee or a claim of every autostart mechanism supported by Windows. Further restricted/packaged locations may remain inaccessible; collector failures now surface as explicit partial-inventory warnings.

Chromium tests exercise the 42-entry and 20,000-entry datasets, full header/cell geometry, sorting, search, source filtering, row virtualization, keyboard navigation, context menus, selection, and UI CRUD with mocked native responses. The 20,000-row test mounted 24 rows on entry and 28 after scrolling; 5 header tracks aligned precisely with 5 cell tracks. The native startup management unit tests validate binary status encoding and command-name constraints. A separate opt-in test exercises a temporary **non-startup** HKCU key and deletes it immediately afterward, leaving real startup sources untouched.

## Commands

```bash
npm run build
node --test tests/startup-inventory.test.mjs
npm run test:startup
npm run test:startup:stress
cd src-tauri && cargo check
cd src-tauri && cargo test startup_management::tests
cd src-tauri && cargo test startup_management::tests::native_readonly_census -- --ignored --nocapture
cd src-tauri && cargo test startup_management::native::isolated_registry_io_roundtrip -- --ignored --nocapture
```

## Explicit follow-on candidates

1. WinRT package StartupTask enumeration and source-specific state changes (not blanket registry edits).
2. Native Shell Link COM parser/editor for full read/update/create parity in Startup folders, with preservation of icon, working directory, arguments, and link metadata.
3. Task Scheduler COM query/action types instead of the bounded PowerShell compatibility adapter; batched consistency checks and explicit permissions.
4. Accurate startup-impact attribution (Windows boot ETW or measured CPU/disk cost); never derive this from current process CPU usage.
5. Enumeration through profile redirection APIs for offline/inaccessible user hives with clear authorization; preserve gaps rather than claiming complete machine coverage.

## 2026-10-14 — duplicate identity correction (verified on Windows)

The 124-entry figure above is the **historical pre-fix baseline**, not the current
expected total. Read-only native enumeration after this correction returned **100
entries** in **1.77 s** on the same development machine:

| Source | Before | After | Explanation |
|---|---:|---:|---|
| Run/RunOnce/policy registry | 51 | 29 | Shared WOW64 views enumerated only once |
| Startup folders | 4 | 4 | Shortcut registrations retained |
| Logon/boot scheduled tasks | 58 | 58 | Independently identified tasks retained |
| Additional WMI discovery | 11 | 9 | Folder overlaps and Local System hive aliases reconciled, distinct service-account registrations preserved |
| **Total** | **124** | **100** | **24 duplicate rows eliminated (19.4%)** |

Source identity rules, applied at native enumeration rather than by application
name in React:

1. HKCU and HKU user SOFTWARE keys have a **single shared** 32/64-bit registry
   view. HKLM SOFTWARE Run/RunOnce is redirected and must retain two physical
   views; HKLM's policy subtree is shared. This fixes duplicate iCloudServices,
   Parsec and Signal rows confirmed through independent 32/64-bit registry reads.
2. HKCU aliases the currently logged-in HKU account. Resolve the **exact process
   token SID** with the native Windows security APIs. Never suppress another
   user's registry value merely because name/command match.
3. WMI names this same HKCU source as HKU\\<SID>. Normalize it for comparison
   with source identity, command, and name; do not globally merge apps.
4. WMI's Startup/Common Startup discoveries use abstract locations and commands
   unlike the actual shortcut paths. Reconcile them only against native folder
   entries of the **same account scope and filename/name**.
5. HKU\\.DEFAULT and HKU\\S-1-5-18 identify the same Local System hive.
   Prefer the explicitly SID-named entry when both are returned. HKU S-1-5-19
   (Local Service), S-1-5-20 (Network Service), and real user SIDs remain
   separate registrations.
6. The frontend also rejects repeated **identical native IDs** so React cannot
   render or act on two rows with the same source identity. It preserves all
   distinct IDs. The Source column now includes native registry view information.
7. Current-user 32-bit Run/RunOnce creation choices were removed because they
   target the same physical location as the normal current-user choice. Older
   IPC aliases are mapped to the canonical shared view.

The real HKCU StartupApproved Run state (not an invented Run32 state) reports
iCloudServices disabled and Parsec/Signal enabled. The mismatch in the original
screenshot came from reading a nonexistent independent HKCU Run32 status.

**Validation:** native registry view, SID/WMI alias, folder-scope and approval
encoding tests pass (5 active, 2 intentionally ignored); the explicit
read-only Windows census passes with unique native IDs; six frontend unit tests
and the Chromium UI smoke tests for both 42 and 20,000 rows pass; TypeScript
typecheck passes. UI stress mounted only 28 rows after scrolling through a
20,000-entry fixture. The ~1.77 s read-only census is one sample, not proof of
a throughput improvement versus the earlier 916 ms sample. No real startup
registration was mutated during these validations.

References: Microsoft [registry keys affected by WOW64](https://learn.microsoft.com/en-us/windows/win32/winprog64/shared-registry-keys);
Raymond Chen [the .DEFAULT account and its SYSTEM SID alias](https://devblogs.microsoft.com/oldnewthing/20070302-00/?p=27783).

## 2026-10-14 — application-name hierarchy (UI projection)

Startup Apps now defaults to the **grouped** treegrid, following the same
SVG disclosure rails and bounded virtual rows as the Processes tree. The
existing native registration census and IDs remain authoritative.

- Only repeated normalized display names create a parent. Singletons remain
  regular rows; multiple identical names are **not considered redundant**.
  The parent summarizes independent registrations and is never a native
  registration ID or a mutation target. Enable/disable/edit/delete remain
  individually permission-gated on the child registrations.
- Parent statuses are **All enabled / All disabled / Mixed / Unknown**, with
  unknown child status never silently treated as enabled. Group source,
  account, and command summaries avoid claiming shared provenance where
  values differ. Context menus offer expand/collapse/copy properties, not
  unvalidated bulk mutation.
- A saved group/flat layout preference, expand/collapse-all actions, keyboard
  Left/Right navigation, selection promotion when collapsing, and
  filter-time auto-expansion preserve accessible navigation. Explicit
  filtered collapse is transient and reset when filters change.
- A group header selects a representative local, absolute .exe path from its
  real children **independently of the parent command summary**. Prefer a
  basename matching the displayed app, then native-source confidence and
  prevalence. It uses the existing shared bounded ProcessIcon cache and
  native disk cache (no second cache or off-viewport icon prefetch).
  Shortcuts/scripts with no verified exe retain a neutral icon instead of
  guessing a brand from a matching name.

Tests: `node --test tests/startup-tree.test.mjs tests/startup-inventory.test.mjs`,
`npm run test:startup`, and `npm run test:startup:stress`. Chromium tests
include synthetic Local/Network Service OneDrive registrations, safe group
menus, tree navigation, and an independently mocked executable icon returned
through the real ProcessIcon IPC/caching path. The 20,000-registration stress
mode retains row virtualization and never mounts the entire tree.
