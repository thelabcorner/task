# Task — Windows process security and exact-identity parity slice

**Date:** November 1, 2026. **Checkout:** C:\Users\slooshied\WebstormProjects\task.

## Recalled product direction and lane boundaries

Task intentionally exposes one unified Processes workspace, including the advanced 19-column layout and its preexisting Overview / Threads / DLLs / Ports / Image / VirusTotal inspector. The abandoned separate Details workspace is forbidden. The native sampler, historical recorder, and MCP bridge must share facts without duplicate scanners. Current Windows Task Manager grouping (Windows UIA and package/AUMID experiments), agent grants/actions, IFEO recovery, Windows release packaging, and independent CPU/PDH comparison are separately owned and were not changed.

## What was verified before editing

- The main Processes roster already records native exact creation time (FILETIME decimal string) and cumulative kernel/user CPU time. The native process-control actions already enforce exact PID+creation identity and guarded permission boundaries.
- Task's Image inspector already retrieves process command line through Windows WMI Win32_Process and company/version metadata from VERSIONINFO resources, **off the hot sampler**. Reimplementing these in the 900-ms monitoring loop would create unnecessary cost and security ambiguity.
- The existing diagnostic Threads/DLL and Image providers used startedAt in whole seconds for identity matching; the React inspectors also keyed some state by PID + whole-second start time, unlike Task's exact process selection identity.
- Windows process Session ID is not an account principal. Task needs access-token TokenUser and the actual SID to know account ownership.

## Implemented: on-demand Windows security tokens

- New `src-tauri/src/process_security.rs`: opens only the selected process with PROCESS_QUERY_LIMITED_INFORMATION and its token with TOKEN_QUERY. Uses GetProcessTimes to match the full expected FILETIME string **before** and after inspection. Closes Windows handles through RAII. No SeDebugPrivilege, process memory reading, token mutation, or handles held in the native sampler.
- Reads TokenUser with bounded, aligned GetTokenInformation buffers. Formats the SID as canonical S-1-… text using ConvertSidToStringSidW and LocalFree. Attempts LookupAccountSidW with bounded UTF-16 buffers only after an explicit request; unavailable name leaves the SID visible with an explanatory note. A bounded TOKEN_ELEVATION/TokenElevationType read distinguishes elevated status from linked UAC token classification; default does not falsely imply elevation.
- Rejects PID zero, malformed decimal creation tokens, recycled same-second PID, process exit, unreadable tokens, and abnormal token allocation sizes. Never treats a failed lookup as an unknown zero or fabricates a username.
- New async Tauri command `get_process_security` in `src-tauri/src/lib.rs` dispatches via spawn_blocking with a semaphore of 2; does not block the process sampler, never changes the monitored process, and is not added to the MCP mutation API.
- New `src/components/process-security-fields.tsx` renders the Windows security owner/elevation section in the **existing Processes > Overview inspector**. User must click “Inspect owner and elevation”; there is no ambient querying of every visible row, no second roster and no new tab. Data is keyed to PID + full creation token. Late responses from a previously selected process are dropped; access-denied displays an error and Retry rather than a guessed owner.

## Implemented: exact process identity throughout existing diagnostic inspection

- `src-tauri/src/process_inspect.rs` now accepts optional exact FILETIME alongside the older seconds field, checking both. This prevents same-second PID recycling from returning Threads/DLLs from a different process.
- `src-tauri/src/process_metadata.rs` also accepts an optional full creation token for command-line/WMI/version queries; checks it before beginning expensive optional queries. Its existing exit and pinned handle checks remain intact.
- The Tauri commands remain compatible with older callers that omit creationTicks; current React callers always send the exact token when the native snapshot provides one.
- `ProcessInspectorTabs` and `ProcessImageDetails` use the exact `processKey` identity and verify the returned native creation token before presenting results. Selection-change cleanup prevents a late response from being displayed against another process. This is an identity correction, not a process information duplication.

## Verification

- Full Windows Rust library suite: **186 passed; 32 ignored; 0 failed** (218 total). Includes real current-process TokenUser and same-second invalid identity checks, real current-process Threads/DLL diagnostics and forged exact-token rejection, and image-metadata early rejection of same-second identity mismatch before Windows WMI.
- Full TypeScript check: passed.
- Complete frontend Node suite: **461 passed; 3 intentionally skipped; 0 failed** (464 total).
- New `node scripts/ui-process-security.mjs`: passed in a simulated-native browser with exactly three user-initiated token requests; verifies zero token reads at startup and on selection alone, exact native identity arguments, successful SID/account display, stale response suppression, and access-denied with no invented account; zero browser exceptions.
- Original `node scripts/ui-processes.mjs`: passed. `node scripts/ui-processes-advanced-highload.mjs`: 20,000 synthetic process rows, 19 advanced columns, only 31 DOM rows initially and 37 after scroll, approximately 5.4s first ready in that dev host fixture, no errors.
- Existing `node scripts/ui-graph-hydration.mjs`: passed, 54 native-style measured samples displayed before first Performance visit, compact native IPC only, 0 forensic replay requests and 0 browser exceptions.

## References

- Process/query and protected process access rules: https://learn.microsoft.com/en-us/windows/win32/procthread/process-security-and-access-rights
- OpenProcessToken: https://learn.microsoft.com/en-us/windows/win32/api/processthreadsapi/nf-processthreadsapi-openprocesstoken
- TOKEN_INFORMATION_CLASS: https://learn.microsoft.com/windows/win32/api/winnt/ne-winnt-token_information_class
- ConvertSidToStringSidW and LocalFree: https://learn.microsoft.com/en-us/windows/win32/api/sddl/nf-sddl-convertsidtostringsidw
- LookupAccountSidW: https://learn.microsoft.com/windows/win32/api/winbase/nf-winbase-lookupaccountsidw

## Outstanding parity / caution

This implementation provides **explicit selected-process** ownership and elevation facts, not a continuously computed User Name column. Querying tokens and resolving network-domain principals for every process every 900ms would be a serious performance regression; if a global owner column is eventually desired, design a bounded opt-in cache and independent worker, explicit privacy limits and throughput tests. Access-denied/protected processes may legitimately lack token information.

Release is **not** re-certified. A freshly built and launched native WebView2 desktop package, actual Windows Taskmgr UI comparator across 23H2/24H2/25H2, native permission error UX, installed lifecycle, agent mutation receipts and reversible IFEO takeover are still separate acceptance gates. Windows Taskmgr.exe and the user's running Task were not terminated/restarted, registry unchanged. This file is a precise handoff, not a claim of full parity.
