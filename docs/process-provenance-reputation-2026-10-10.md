# Task · Process provenance, lifetime & VirusTotal campaign

**Date:** 2026-10-10  
**Workspace:** `C:\Users\slooshied\WebstormProjects\task`  
**Scope:** Existing Windows Task Tauri + Rust + React application. No unapproved service/process actions, executable uploads or configuration resets.

## Selection rationale and reconciliation

The existing checkout *already* includes a Windows Service Control Manager backed Services view, Windows startup inventory, GPU NVML and OHM hardware readings, disks and network adapters, a Process Explorer-style process inspector, and an optimized native-shell-icon process tree. Reimplementing any of these would create competing collectors and increase startup risk.

The most valuable missing investigation workflow was **process longevity + executable provenance + optional file reputation**. The selected feature enriches the existing inspector without introducing work into the 900ms process sampler.

## Implemented

### Live process uptime

- `src/lib/process-uptime.ts`: deterministic wall-clock, overflow/future-time-aware elapsed time and compact seconds/minutes/hours/days formatting.
- `src/components/process-inspector-tabs.tsx`: one-second uptime update inside a dedicated small component. Does **not** install a one-second timer in the application shell or force the 20,000-row process table to reconcile each second.
- `src/components/process-table.tsx`: an extra **Uptime** column in Power/Details view. Refreshes naturally on incoming process snapshots; sortable by creation time with stable identity tie-breaking.
- `src/lib/column-layout.ts` and `src/desktop.css`: resize/persist numeric Uptime column alongside existing columns; does not crowd the default Task Manager-style four-column Processes view.

### Native image metadata, command line and company/version fields

- `src-tauri/src/process_metadata.rs`: opens the selected PID with query-only rights; validates Windows process FILETIME against the captured sample start time; resolves the executable image through the SAME kernel process handle.
- Lazily queries Windows `Win32_Process.CommandLine` by PID and reads `VERSIONINFO` from the executable. Checks bounded input and output lengths, UTF-8 truncation, version-resource pointer ranges, string-table language translations, and process liveness again after slow WMI/file I/O.
- On-demand and bounded: command line max 32 KiB, version resource max 1 MiB, local executable image path max 4096.
- Returns explicit unknown/unavailable values. Does not claim signed publisher verification: resource `CompanyName` is unverified and can be forged.
- The native `get_process_metadata` command runs on a separate blocking worker with a concurrency permit. UI is **lazy-loaded** under **Image** so the process table's cold-start bundle is unaffected.
- Exposes a read-only `observe_creation_ticks` API for provenance/hash. Crucially, existing termination-oriented `process_control` still refuses to target the Task process itself.

### VirusTotal (deliberate per-process, opt-in)

- `src-tauri/src/process_reputation.rs`: **only when requested**, hash executable bytes via SHA-256 in 64 KiB blocks, cap image size at 512 MiB, verify file size/modification timestamp before/after reading and verify process creation identity again. This is a **disk-file hash**, not an in-memory process scan.
- A `VirusTotal` inspector tab computes hash locally when clicked. Optional `GET https://www.virustotal.com/api/v3/files/{sha256}` with `x-apikey` only after a **second, explicit action**. The API key is transient UI/process memory and not saved to localStorage/disk or included in URL.
- A separate **View report in browser** action constructs a fixed approved `virustotal.com/gui/file/{sha256}` URL in Rust after validating a 64-character hex hash; no user-controlled external URL.
- HTTPS-only client, connect timeout 3 s, total timeout 9 s, response capped 256 KiB, bounded concurrency 1, local 21-second cooldown and 480 requests/day app-local guard (below VirusTotal's published public 4/min and 500/day limits). Shared-key/global quotas may be lower.
- Explicit display of malicious, suspicious, harmless, undetected and full analyzed-engine count. Unknown report is **not** displayed as clean. No auto-batch lookup, no background submission and **no file upload endpoint**.
- **License constraint:** VirusTotal's public API is restricted to noncommercial use. A commercial Task release must negotiate the appropriate licensed arrangement. A user's private key alone does not override the provider's commercial-use terms.

### UI

- Resizable, horizontally scrollable but chrome-hidden inspector tabs: Overview, Threads, DLLs, Ports, Image, VirusTotal.
- Dense JetBrains/DevTools-like field-value inspector, keyboard-accessible copy actions, locally bundled Inter, readable long command lines/paths, optional API key form and explicit status/cooldowns.
- Selection changes discard old metadata/report results. Async responses are tied to PID/start-time selection and cannot overwrite a different selected process.
- Uptime values use local epoch time, zero treatment and deterministic number formatting; process table sorting does not depend on wall-clock changes.

## Verification (run from this checkout)

- `pnpm build`: passed, including strict TypeScript checking. Image/VirusTotal UI is a separately loaded ~10.5 kB JS chunk (~2.9 kB gzip).
- `pnpm test`: **65 passing frontend tests** including the new uptime format/order coverage.
- `pnpm test:ui`: browser smoke with mock native IPC, real canvas/icons/layout and VirusTotal interaction checks. No actual VirusTotal requests are made. The mock explicitly ensures the initial tab and local hashing do NOT call VirusTotal; a lookup occurs only on deliberate submit.
- Rust `cargo test --lib`: unit coverage for metadata, hash syntax and actual SHA-256 of the running Windows test executable; existing monitor and SCM tests remain.
- Rust `cargo clippy --all-targets -- -D warnings`: enforced, preserving no-warning policy.
- **No actual VirusTotal API key was available**. Live reputation API results and the commercial licensing handshake are not claimed to have been independently verified.
- A fully rebuilt native Windows WebView2 GUI/installer and stress comparison with Task Manager under memory/CPU/DPC saturation remain separate release gates.

## Known limitations / follow-ups

1. **Verified Authenticode signature:** `CompanyName` from file resources is not a trust assertion. Implement WinVerifyTrust and signer chain inspection separately, with offline and revocation statuses distinguished; never equate company text to identity.
2. **Full-resolution birth identity in the sampler:** process list keys use seconds from sysinfo; if PID reuse happens inside the same second, UI identity could be ambiguous before the on-demand full-resolution HANDLE validation.
3. **Commercial VirusTotal agreement** before making inline lookups broadly available to customers; use licensed API and quota scopes appropriately.
4. No automatic per-process scans: mass reputation lookups would exhaust API quotas and disclose many file hashes. A future explicit consent-based, provider-licensed opt-in batch mode could be designed separately.
5. WMI command-line access may be denied or delayed, especially for protected processes. The pane surfaces unavailable rather than guessing.
6. Reports are advisory; no remote reputation signal should automatically terminate a process.
7. Source image files can be mutated or remapped by a privileged adversary; pre/post file metadata checks reduce but do not eliminate TOCTOU risk. File hash is not proof of the resident process image.
8. Memory caches of keys/reports are not persisted; configuration and credential manager integration would require separate reviewed security design.

## Developer commands

```powershell
cd C:\Users\slooshied\WebstormProjects\task
pnpm test
pnpm build
pnpm test:ui
cd src-tauri
cargo fmt --all -- --check
cargo test --lib
cargo clippy --all-targets -- -D warnings
```
