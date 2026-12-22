# OEM Task Manager launch routing

## Problem

The settings action always spawned the sibling TaskManagerBridge.exe in OEM mode. The elevated debug application was correctly refused permission to execute a sibling in its user-writable development directory, even though both registry views had no Task Manager IFEO key and the Windows system executable was present.

## Current contract

- Read both HKLM IFEO registry views. Missing keys or missing Debugger values without filtered configuration are disabled. A nonzero or malformed UseFilter value or any subkey is conservatively treated as a conflict; read errors are unknown, never disabled. An alternate-view-only registration is not adopted. The native 64-bit ownership rule remains the authority for writes.
- When disabled, launch the absolute GetSystemDirectoryW Taskmgr.exe path with ordinary process creation and CREATE_SUSPENDED. Compare the actual image through the returned process handle against the canonical system executable; resume only on successful verification. On failure discard only the newly created child through that handle. The direct path performs no debug attach, registry mutation, shell command, or elevation.
- Windows error 740 is surfaced explicitly. The direct route does not retry via an unverified ShellExecute elevation path.
- When Task owns the registration, use its existing standalone OEM bridge and protected-helper policy. Foreign, filtered, or unknown status is rejected. Do not weaken the protected per-machine enable gate or change the ownership-aware recovery tools.
- Serialize launches and toggles within Task's native runtime. A separate external administrator can still change the registry; direct process identity is verified before execution rather than trusting only the earlier registry snapshot.
- Settings preflight reports enable/disable eligibility, installation failures and OEM route separately. An already-owned registration remains eligible for a disable attempt even if its installation fails protection checks; the existing verified recovery checks remain authoritative.
- Native outcome includes route, optional direct PID, and optional bridge exit code. A confirmed launch is not a guarantee that an OEM window remains visible or responsive. No automatic privilege elevation.

## Verification

Default Rust tests exercise routing, alternate registry view conflicts, ownership and status presentation without modifying the registry. The frontend regression suite checks the new routing and settings contracts. The explicitly ignored live direct launch test reads both IFEO views and opens a verified OEM process only when disabled, leaving it open. Protected-installation, enabled-interception and foreign/filtered machine-state integration tests belong in a disposable Windows environment, not the active workstation.