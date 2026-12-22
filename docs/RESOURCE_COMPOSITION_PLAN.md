# TASK Resource Composition — Implementation Plan

> Status: **IN PROGRESS — CPU and memory implemented locally; dormant disk trace correlation and interval pipeline compiled; live disk/network unavailable** · Authored: 2026-12-01  
> Repository: `C:\Users\slooshied\WebstormProjects\task`  
> Companion: [Resource Composition Style Specification](RESOURCE_COMPOSITION_STYLE_SPEC.md) and [Disk/Network Trace Evidence](RESOURCE_COMPOSITION_TRACE_EVIDENCE.md)  
> Governing product contract: [../STYLE_GUIDE.md](../STYLE_GUIDE.md)  
> Scope: CPU, physical memory, disk, and Ethernet/network contribution timelines integrated into TASK Performance and Flight Recorder.  
> This document does **not** authorize installation, IFEO changes, production ETW sessions, release signing, installer rebuilds, repo resets, commits, or work on unrelated features.

## Implementation checkpoint — 2026-12-01

This is a factual progress ledger, not a claim that the complete CPU/memory/disk/network specification is shipped.

| Phase | Verified / implemented so far | Remaining |
| --- | --- | --- |
| P0 | Read original TASK style contract, native sampler, Flight Recorder, Canvas Performance chart and preference APIs; recorded baseline constraints. Native diagnostic-only WebView2 acceptance passed with live telemetry and actual renderer timing (see section 13). | Installed-app parity and sustained full-window/GPU performance |
| P1 | Native CPU Time + resident private-memory source contracts, exact process-generation IDs, process CPU readiness, system-CPU provenance. **Idle PID 0 correction across the shared pipeline:** both native and portable monitor loops exclude the idle pseudo-process from the canonical busy-process roster before metadata, rates, counts, tree and history projections. Retain real System (PID 4); leave raw NT diagnostics intact. Older host process snapshots are filtered only after decoding, preserving the unmodified sparse-delta baseline. Composition, Flight Recorder leaderboards and legacy history presentation have defensive PID 0 guards. Independent global CPU counter failures and topology changes invalidate the baseline; recovery must establish a new sample before aligned attribution. | Extended physical-disk / interface source contracts |
| P2 | Bounded 360-frame full-roster numerical history; §get_process_attribution_since§; self-contained incremental query replies. **Native identity/retention correction (2026-12-01):** only canonical positive exact Windows creation FILETIME is used for stable PID continuity. Missing or malformed creation tokens now receive **a different, explicitly unverified identity for every source observation**, avoiding false cross-snapshot joins under PID reuse. Historical identity entries are immediately pruned with their last sample, estimated identity/index/name allocation is included in the 24 MiB retention budget, and disproportionate HashMap bucket capacity is reclaimed after severe churn. Full-ring queries reuse the reference-counted identity dictionary instead of rescanning every sample ID. The newest complete frame remains retained if it alone exceeds the configured estimate, an explicit exception (not an absolute resident-heap cap). | Native/IPC/renderer p95/p99, actual retained allocator capacity and query serialization profiling, long-run churn/soak |
| P3 | §ResourceCompositionChart§ with Total/Composition/Relative, native source reference line, partial-data status, stable contributors, pinning, selection, CSV, shared context menu, metric-specific rankings, persistent validated choices and gap-free batched Canvas painting. **CPU partial-roster correction (2026-12-01):** one process without a measured CPU baseline now breaks only that process's layer, NOT the entire stacked composition; other observed CPU and unassigned/system residual remain drawable, with provenance ticks. A focused visual correction uses a neutral hatch only for the affected unknown wedge and partial residual, leaves known peer layers clear, and never paints across a missing native generation. Light and dark categorical palettes now share the allocator's ordered hue slots and use matched perceptual weight within each theme. Opaque area painting prevents background-colored Canvas seams; selected layers recede in a second pass. Added a pixel-level seam regression to the Windows UI acceptance script. A post-HMR screenshot of the already-running native WebView2 now shows the brighter palette and filled stack; only the neutral hatches for unknown CPU intervals remain visible. **CPU conservation display:** for one exact native frame, show Total, Assigned and Unassigned together with the source timestamp. Independently polled CPU tile comparisons explicitly report different sample timestamps; same-timestamp disagreement is flagged as invalid. The table distinguishes Current from Peak (history), retains peak source time, and calls the residual *Unassigned CPU (not System process)*. Three grouping modes: Processes (native generation); Reported name (case-insensitive source names); Parent trees (qualified same-frame Windows-reported parent links). Neither group certifies application ownership, executable path or actual process creator. | True capture-time Windows App/owner/package grouping, full process-lifetime lineage, verified executable path grouping; **real WebView2 frame p95/p99 and GPU cost** |
| P4 | Pure bounded temporal camera with cursor-anchored zoom, pan, interval selection, Home/End/keyboard controls; focused tests | ZoomPort comparison spike, native browser/Wheel/High-DPI QA |
| P5 | Interval change attribution and exact-identity/timestamp handoff into Flight Recorder. Reported-name and parent-roster group expansion allow individual member inspection only with verified-format creation FILETIME; aggregate layers never expose direct process actions. Process→name preserves compatible selection; Process→Parent tree maps only through one actual visible recorded frame; group→process cannot guess one PID. Unavailable Application grouping explains missing historical ownership evidence. | Certified application membership, actual process-creator evidence, full-lifetime lineage, long-window cross-resource comparisons |
| P6–P8 | Dormant Rust modules resource_trace_correlation.rs and resource_trace_pipeline.rs compiled but **not activated**: exact generation identities, verified physical-device generations, read/write byte-rate intervals, bounded event/IRP/history caches, explicit unknown/loss quality, hotplug and NIC-unverified gate. **2026-12-01 critical correction:** async disk ownership is now captured at a verified DiskIo **ReadInit/WriteInit** (IRP + issuing TID), held across issuing-thread exit/reuse, then matched with completion. Completion-time TID lookup alone has been removed. Missing, conflicting, reused or pre-device-generation initiation is unattributed. SourceEvidence requires independent confirmation of both initiation and completion event schemas. **44 focused offline native tests pass**. See RESOURCE_COMPOSITION_TRACE_EVIDENCE.md. No live disk, interface, active-time or archival process attribution claimed. | Native ETW initiation/completion schema and privilege qualification, explicit logger ownership, independently verifiable physical-disk fingerprint, loss telemetry, real test-owned async workload with TID reuse, runtime/chart integration, optional LOD/archive |
| P9 | After the exhaustive shared idle-PID and native counter recovery audit: full frontend §pnpm test§ **738 passed, 0 failed, 3 skipped** (741 total); production §pnpm build§ passed across 38 chunks (existing chunk/dynamic-import warnings); TypeScript passed. Full Rust library §cargo test --lib§ **368 passed, 0 failed, 34 ignored**; §cargo check§ passed (pre-existing TaskManagerBridge dead-code warning), Rustfmt passed. The opt-in read-only three-interval live diagnostic passed separately. The actual Windows monitor smoke test verifies PID 0 excluded, PID 4 retained, and roster count consistent. Legacy sparse-delta, Flight Recorder, renderer sequence continuity and independent processor counter recovery regressions passed. No installed executable, archive records or registry were modified. | Installed WebView2 QA, native owner/creator and application provenance, verified ETW source/device acceptance, allocator-level memory profiling, sampler/renderer p95/p99, 24/72-hour soak |

Synthetic Node microbenchmark (§node scripts/bench-resource-composition.mjs§): median full-360-frame CPU projection decreased from 32.1 to 14.8 ms at 533 processes and 143.7 to 36.6 ms at 2,000 processes. Memory decreased from 31.0 to 9.0 ms and 133.1 to 32.5 ms respectively. These are same-workload local projection timings, not in-app FPS and not end-to-end native collector overhead. The 5-minute / 2,000-process case still requires additional performance work. No user process was terminated, no ETW trace was started, and no installer was built.

**2026-12-01 renderer benchmark addition:** With 360 fully observed aligned frames and 11 displayed layers, the Canvas painter now requires **11 fills rather than 3,949** in absolute mode, and **10 rather than 3,590** in relative mode. The new §prepareCompositionPaint§ preprocessing measured approximately **0.07–0.13 ms median** across the tested 533/2,000-process synthetic workloads. CPU/memory projection still does the full process-roster ranking, which measured approximately 9–40 ms median depending on metric/roster in this rerun. The benchmark measures *drawing call count and offline geometry calculation*, **not** actual WebView2 paint/GPU time or user-perceived responsiveness. Full native 2,000-process long-window profiling remains necessary.

**2026-12-01 incremental projection benchmark:** §node scripts/bench-resource-composition.mjs 2000 360 12§ now measures both cold and cached updates on the **same synthetic rolling frame sequence** and compares every produced point and contributor order against a cold recomputation. Median cold→cached CPU: **32.47→1.54 ms** (p95: 48.98→3.46 ms); memory: **32.45→3.79 ms** (p95: 48.11→4.80 ms). The smaller 533-process, 360-frame run measured CPU 12.62→1.11 ms and memory 7.35→0.64 ms median. These are local Node.js projection timings, **not** native WebView2 paint FPS or sampler overhead. This is a warm-cache, ordinary rolling-update optimization; cold zoom/backfill/source-change queries still require a full, truthful scan. Rebase every 256 incremental updates prevents long-term floating-point drift. Both short-window and long-window acceptance still require real WebView2 and native-host measurement.

**2026-12-01 reported-name grouping benchmark:** §node scripts/bench-resource-composition-grouping.mjs 2000 360 10§ explicitly compares cold and cached **grouped** projections, using 2,000 source processes across 360 native-aligned synthetic frames. The reported-image-name dictionary is resolved once per native process generation and derived frame and CPU-readiness coverage are cached only while original frames remain retained. Median cold→cached CPU **34.66→2.18 ms** (p95 36.43→2.33 ms); memory **32.71→2.04 ms** (p95 34.26→3.11 ms). Each rolling calculation is checked against a cold grouped projection. These numbers measure JavaScript grouping/projection only; they are **not** real WebView2 FPS, renderer memory, native sampler overhead, verified Windows application ownership or installed-app QA.

**2026-12-01 in-roster parent grouping benchmark:** §node scripts/bench-resource-composition-tree.mjs 2000 360 12§ compares cold and incremental calculations over the same 2,000-process, 360-observation synthetic history, asserting exact contributor ordering, sample values, source totals and coverage against an uncached baseline on every update. After deduplicating immutable roster topology across unchanged frames, median cold→cached **CPU 57.50→4.89 ms** (p95 69.36→6.70 ms) and **memory 52.39→3.87 ms** (p95 75.70→6.03 ms). Before topology reuse, cold tree grouping was approximately 150 ms in the same class of synthetic workload; this is a targeted processing improvement, not a general native-host latency claim. Topology reuse checks exact process-generation order and source identity signatures and fails closed across clock regressions, metadata updates, roster churn and future-birth boundaries. **No installed WebView2 paint, FPS, GPU or native sampler timings were measured.** Cold 2k-process zoom/backfill remains an optimization target.

**2026-12-01 native identity and retention hardening:** Characterization first reproduced a false process-lifetime join when the native process creation token was missing and a PID recurred. The corrected recorder now canonicalizes unsigned 64-bit decimal creation FILETIME; only a canonical token can form an inter-frame identity. Missing/invalid tokens produce a fresh, deliberately unverified ID **for every measured observation**, and frontend IPC validation refuses malformed non-null birth tokens. Invalid negative/nonfinite per-process CPU counters remain explicitly unready. Metadata/reference/hash-index allocation estimates now count against the same 24 MiB retention budget as frame rows, with immediate last-reference pruning and severe-churn bucket compaction; **a single complete newest frame can still exceed the estimate**, so this is not a proof of exact allocator-level hard bounds. Queries covering the complete retained ring use the already reference-counted identity dictionary rather than rehashing every process ID across all frames. Focused tests cover unknown-birth PID reuse, untrusted tokens, CPU readiness, repeated high-churn samples, exception handling, metadata expiration, full vs partial query identity scope and hash-capacity release. No additional process enumeration or telemetry source was introduced.

**2026-12-01 CPU discrepancy investigation:** NT §SystemProcessInformation§ can report the special **PID 0** System Idle Process; its cumulative CPU time is *idle* time, not busy utilization. The native CPU composition recorder previously treated this as an ordinary process row. A 73% idle row can therefore appear alongside roughly 20% total busy CPU, creating a false apparent System consumer. The native recorder now excludes PID 0 entirely from process CPU/private resident composition, retaining the real Windows **System PID 4**. A separate backwards-compatible frontend boundary explicitly permits the old PID 0 creation token `"0"` and strips the idle row from all source histories before projecting process/name/tree groups, preventing old installed native hosts from injecting idle CPU into the busy attribution. Independent red→green Rust and frontend regressions confirm this, including 73% idle, 20% total CPU, 2% real PID 4 and 5% user CPU: the correct unassigned CPU is 13%, not 73%. The UI independently labels **Unassigned CPU (not System process)** and **Peak (history)** and displays Total, Assigned, Unassigned and the native capture timestamp together. When the asynchronously updated CPU tile has a different capture timestamp, the chart explicitly reports the two observation times rather than claiming identical samples; if totals disagree at the exact same timestamp, it flags an accounting conflict. These changes still need real installed WebView2 observation and release validation.

**2026-12-01 exhaustive shared CPU-accounting audit:** The Processes screenshot showed PID 0 at 73.7% and total busy CPU at 25.9%; this was not PID 4 or the unassigned composition category. The primary native monitor previously converted every NT entry's cumulative time to a busy rate, inadvertently including idle. The corrected native monitor excludes PID 0 before publishing any busy-process snapshot; an actual Windows sampler regression verifies PID 0 absent, PID 4 retained and process count matching the roster. Portable fallback follows the same rule. Native history top-three selection defends against legacy idle entries. On legacy-host frontend hot reload, the visible roster strips idle after full/delta decoding, while the original raw count/order/row remains in the transport baseline; a regression exercises an idle metric update and subsequent removal. Existing archived records are not rewritten: renderer views exclude PID 0 from historical leaders and preserve the raw captured process count, with explicit legacy/incomplete provenance and the `legacyIdleExcluded` export field. Any genuine contributor displaced from an old top-K list cannot be reconstructed.

**Live read-only source confirmation:** `cargo test --lib diagnose_raw_idle_vs_busy_cpu -- --ignored --nocapture` measured three independent adjacent NT process/processor intervals on the 24-logical-CPU host (539, 539, 540 raw rows). Idle/busy/non-idle-ready-subtotal percentages: **59.14/40.46/35.35**, **66.75/33.33/27.78**, **74.92/25.07/19.32**. Idle plus busy was 99.59%, 100.08%, 100.00%; the residual between busy and the ready non-idle process subtotal remains unattributed. These are sequential NT reads, not atomic or installed-WebView2 parity; no artificial workload, privilege change or ETW session. Native processor-counter recovery tests reproduce then prevent stale-baseline reuse and impossible idle/kernel relationships. Missing source generations split both composition polygons and the reference line even when their timestamps are close. Partial process readiness splits only the affected layer, not otherwise observed peers; unknown layer values export as blank cells and cannot be selected as zero-height measured slices.

References: [Microsoft PID 0 versus PID 4](https://learn.microsoft.com/en-us/windows-hardware/drivers/debugger/finding-the-process-id); [GetSystemTimes idle/kernel semantics](https://learn.microsoft.com/en-us/windows/win32/api/processthreadsapi/nf-processthreadsapi-getsystemtimes).

**2026-12-01 isolated production-renderer acceptance:** Added `scripts/ui-resource-composition.mjs` and `pnpm test:composition:ui`. The harness serves freshly built production assets on an isolated loopback port and exercises the real React/Canvas UI with synthetic, native-shaped IPC: 533 non-idle rows plus a legacy idle row; partial CPU readiness in every frame, a missing native generation, and an incompatible CPU-total source. It first reproduced a stale canvas on a paused theme change. Composition now observes root theme ID/mode/token changes, uses CSS-variable swatches, coalesces redraws, and cancels pending drawing while TASK is suspended, using the existing activity lifecycle. The corrected production-browser run passed at **1440x900 DPR 1, 1050x760 DPR 1.5, and 850x650 DPR 2**, both dark and light. Actual Canvas pixel assertions confirmed observed stack ink and a background-only missing-generation gap, immediate frozen-chart recoloring, accurate 25.90% CPU total with idle excluded, blank CSV fields for unmeasured values, no fabricated missing row, selection/pinning, zoom/return, relative and name/tree grouping, memory and Total transition, and no composition polling after deactivation. No page errors or horizontal document overflow. Evidence: `artifacts/resource-composition-browser/report.json` and six captured PNGs. This is **isolated Chromium acceptance with synthetic IPC**, not real Windows DPI/WebView2 timing, installed-app validation, or ETW qualification. The existing native-focus probe only isolates its browser profile, not TASK's own archive and window-state files; it was deliberately not used to launch a second native instance.

**2026-12-02 partial-coverage graph and light-palette correction:** The user's live light-mode screenshot showed that missing CPU wedges still read as empty and the layer colors looked muddy. The renderer now ignores stale/nonfinite payloads for unready cells, preserves measured peers, and paints a clipped neutral hatch only across the affected unknown-process wedge and a genuinely partial unassigned residual on consecutive native observations. Known peer bands stay unhatched; missing native generations remain plain background gaps. Contributor colors retain identity while visible, use a bounded 512-entry recent-identity cache, allocate collision-free palette slots with neighbor hue separation, and use a brighter, evenly chromatic light palette while keeping dark tokens separately tuned. Focused graph/color regressions: **17 passed**. Full frontend `pnpm test`: **885 passed, 0 failed, 3 skipped**. Production `pnpm build` and `pnpm exec tsc --noEmit`: passed; production React runtime verified across **38 JavaScript chunks** (existing chunk-size and ineffective-dynamic-import warnings remain). The isolated Chromium acceptance script now checks partial-hatch pixels, tooltip meaning, light-palette brightness/chroma, and color uniqueness, but was **not run** under the repository's browser-testing policy. A read-only UI Automation snapshot of the already-running WebView2 after Vite HMR showed the updated hatch caption, live CPU values, and 99 measured composition observations over two minutes. That confirms live frontend reload and native sample delivery in this process, not the hatch pixels. No fresh pixel screenshot, true paint timing, sampler timing, or dedicated native timing metrics were collected; those remain visual/runtime acceptance evidence.

## 1. Purpose and intent

TASK is a developer-oriented Windows Task Manager replacement. Add a precise, interactive "layer cake" / stacked-area **Resource Composition** view inside the existing Performance workspace. The user must be able to understand (1) what proportion of measured usage belongs to which processes, (2) which processes explain a change, (3) how contributions evolve over time, and (4) what corroborating evidence exists in the existing Flight Recorder.

The feature is an **investigation workflow**, not merely an attractive graph. Preserve familiar total-utilization graphs as the default until the new mode meets its correctness and performance gates. No second dashboards, separate task manager, duplicated process collector, or always-running chart renderer.

### Jobs-to-be-done

| Trigger | User's question | Observable outcome |
| --- | --- | --- |
| CPU spike or sustained load | Which application and process used the CPU, and when? | Select spike; see accurate contributors; inspect process |
| Memory growth or degradation | What grew between reference time and now? | Compare two measured endpoints; distinguish largest grower from largest resident |
| Disk appears saturated | Which processes generated activity on *this device*? | Physical-disk-scoped attributed throughput; active-time semantics stay honest |
| Ethernet throughput rises | Who generated traffic on *this interface*? | Process breakdown **only if interface attribution is verified** |
| Application restart relieves a stall | What changed before and after? | Preserve comparison interval, process identities, and evidence |
| Process exited | Can I inspect its historical contribution? | Read historical evidence; never act on a PID-reused live process |
| System is overloaded | Can I investigate without making it worse? | Bounded collection, render-on-invalidation, no native sampler regression |

### Audience and priorities

Primary: developers, power users, performance investigators. Secondary: ordinary Windows users, for whom Total mode must remain immediately understandable. Expert features are progressively disclosed; the first interaction must be discoverable without documentation. User interviews have **not** been run; these are design hypotheses grounded in stated user intent and existing TASK interfaces.

## 2. Evidence baseline — existing code, not a greenfield rewrite

Read-only source inspection on 2026-12-01 established:

| Existing source | Observed responsibility | Constraint |
| --- | --- | --- |
| `src-tauri/src/monitor.rs` | Windows native process sampler; ~900ms foreground / ~8s minimized; immutable snapshots; exact process creation identity; CPU time and private memory; existing optional-history channel | Do not add another always-on process enumeration loop |
| `src-tauri/src/native_process_list.rs` | Working set, private working set, CPU time/cycles, cumulative process I/O | Process I/O is *not* physical-disk attribution |
| `src-tauri/src/monitor_history.rs` | 360-frame bounded Flight Recorder; top-8 CPU/IO/memory leaders per frame; correlated independently timestamped evidence | Top-K frames cannot reconstruct full process stacks |
| `src-tauri/src/snapshot_ring.rs` | Arc-backed bounded replay | Preserve capacity and snapshot lifetime discipline |
| `src-tauri/src/flight_archive.rs` | Existing optional archival implementation | Assess compatibility before proposing additional persisted format |
| `src/components/performance-chart.tsx` | Canvas-based chart, CPU matrix, tooltip, UI controls and cleanup | Extend rather than replace without benchmarks |
| `src/components/performance-workspace.tsx` | Resource selection; CPU Time vs Utility; existing Total/Logical layout | Presentation is orthogonal to metric and logical-core layout |
| `src/components/performance-telemetry-keeper.tsx` | 90-entry device series; reduced off-tab cadence; observation-only gaps | Do not fabricate intermediate points or duplicate samples |
| `src/lib/performance-timeline.ts` | Timestamp mapping, gap semantics, binary-search hit testing | Reuse time-domain invariants |
| `src/lib/performance-telemetry-store.ts` | Renderless external store | Do not push huge chart matrices into global React subscribers |
| `src/lib/flight-recorder-navigation.ts` | Time-window/sequence navigation using consistent monotonic clock domain | Avoid cross-session monotonic-clock joins |
| `src/lib/flight-recorder-process-focus.ts` | PID + creation-time historical focus | Do not cross-link on PID alone |
| `src/lib/workspace-preferences.ts` | Persisted Performance resource, CPU modes, span, grid | Add validated/migrated preferences, not accidental enum overload |
| `src/styles.css`, `src/desktop.css`, `src/performance.css` | TASK light/dark semantic tokens, density and plot geometry | Follow TASK, not a transplanted design system |
| `STYLE_GUIDE.md` | Governing shell, New York/zinc, data honesty and performance requirements | This plan is subordinate |

The existing History worker receives immutable snapshots over a **nonblocking single-slot channel** (`monitor.rs`). It must continue protecting the primary sampler under overload. Current Flight Recorder history retains *top eight per metric at each sample*, not all processes; absence from top eight means unknown, not zero. Existing Performance CPU Time and PDH Utility have different provenance.

### Baseline to record before any feature changes

- Exact worktree inventory and concurrent file ownership, without cleaning or resetting files.
- Existing Node/TypeScript/Rust test outcomes and current native sampler benchmark p50/p95/p99.
- Native memory/handles/threads and CPU costs with 100, ~533, and 2,000 processes.
- Chart frame times and allocations in the actual WebView2 runtime at 100/150/200% scaling.
- Release/installer source freeze and hashes: this work must not invalidate an active frozen release without explicit scheduling.

## 3. Decisions and alternatives

| Decision | Selected direction | Rejected alternative / reconsideration trigger |
| --- | --- | --- |
| Placement | Integrated visualization inside Performance; Flight Recorder drill-down | A separate Composition workspace duplicates navigation |
| Native acquisition | Derive CPU and memory from **existing** native process snapshots | Second concurrent process scanner |
| History | Compact full-roster numeric attribution projection with bounded dictionary; reuse existing optional work pathway only if latency safe | Inflate every forensic HistoryFrame into a full roster |
| Rendering | Extend TASK's Canvas 2D architecture and benchmark against alternatives | React/SVG element per process/time sample |
| Camera | Trial ZoomPort core and small horizontal-only adapter, compared with existing navigation | Unconditional full ZoomPort React wrapper or new dependency without proof |
| Layering | Stable top contributors over visible interval, pinned items + Other + reconciled system/unattributed | Re-rank/redistribute every frame |
| Disk | Physical read/write throughput attribution after native provider verification | Mislabel process I/O transfer counters as physical bytes |
| Network | Per-interface process traffic only if correlated to that adapter; otherwise separately label system-wide process traffic | Distribute one system-wide process counter across interfaces |
| Active time | Keep aggregate disk busy-time view until a well-defined model is validated | Add overlapping process I/O durations as percentages |
| Quality | Explicit unavailable/partial/gap states and provenance | Silently zero-fill or proportionally force sums to match |
| Retention | 5 minutes full-res as first experiment, hard byte cap; optional long-term rollups later | Unbounded per-process history or automatic persistence |
| UI defaults | Existing Total view; advanced Composition opt-in with persisted preference | Surprise changes to current Performance behavior |

## 4. Data contracts and accounting

### 4.1 Process and resource identity

- Process key: `(pid, exact Windows creation FILETIME token)` **only when the token is valid and available**; preserve it as lossless decimal text across JS IPC. If exact creation FILETIME is missing, zero, malformed or noncanonical, **no continuity is inferred between snapshots, even at the same PID**: give each observation its own bounded ephemeral identity and display `identity unverified`. CPU/memory measurements remain usable for that single source observation, not as one lifetime curve. Such a process cannot authorize Flight Recorder exact identity actions or verified parent links. The limited native retention budget accounts for increased per-frame identity churn. Never use approximate `startedAt` seconds or process names as a fallback identity key.
- Application grouping uses TASK's validated application ownership rules, not executable-name guesses. Preserve group membership *as observed at time of capture* if historical groups are claimed.
- **Reported-name grouping**: match the native first-observed process name case-insensitively, only at the original observation timestamps; isolate missing/unknown names by native history ID. This does **not** prove one executable path, HWND owner, AppUserModelID, Windows Apps classification or package.
- **In-roster Parent tree grouping**: within EACH immutable native process snapshot, join a child to its Windows-reported parent PID only if the parent itself appears in that frame with unique, exact, strictly older, unsigned 64-bit creation FILETIME. No link when birth is absent/invalid, parent PID is ambiguous/recycled, creation ordering conflicts, or a reported parent is absent. A child whose root disappears becomes a separate observed root. No interpolation/persistent grouping across absent ancestors; cycle-safe, iterative root discovery and retention-bounded caches. Microsoft notes parent PIDs may point to terminated/recycled processes, and CreateProcess can explicitly designate another process as the parent; this is **reported parent affiliation**, not independently verified creator lineage or Windows App ownership. References: [Win32_Process parent PID](https://learn.microsoft.com/en-us/windows/win32/cimwin32prov/win32-process), [PROC_THREAD_ATTRIBUTE_PARENT_PROCESS](https://learn.microsoft.com/en-us/windows/win32/api/processthreadsapi/nf-processthreadsapi-updateprocthreadattribute).
- **Certified Windows Application grouping remains disabled**: the existing §application-membership-evidence.ts§ reports candidate partitions, expressly not certified Apps, and no capture-time HWND/package/owner membership is attached to the historical composition frames. Do not promote reported-name or qualified parent links into App ownership.
- Resource key: CPU metric/source; physical memory source; disk stable physical-device identity; network adapter stable identity; source generation. Drive letters and adapter display names are labels, not guaranteed identities.
- Sample includes source sequence, wall-clock timestamp for display, monotonic timestamp/epoch for ordering when valid, actual elapsed interval, metric unit, validity/provenance and reduced-cadence metadata.
- For CPU, per-process data is an interval rate (not an instantaneous state). Memory is an observed point-in-time gauge. Disk/network byte rates are from measured intervals. The query API must reflect these distinctions.
- Missing, stale, unsupported, uninitialized, out-of-order, dropped and permission-denied values are not valid zeroes.

### 4.2 Metric capability matrix

| Total metric | Composition candidate | Validity prerequisite |
| --- | --- | --- |
| CPU Time (%) | Process CPU-time shares of machine logical capacity | Same clock/normalization interval; `cpu_ready` observed |
| CPU Utility (PDH) | **Unavailable in initial release** | Matching per-process utility semantics required |
| Per-logical CPU | **Unavailable in initial release** | Actual per-thread/core attribution required |
| Physical used memory (GiB / %) | Private resident process contributions plus measured/rest-of-system context | Separate nonadditive shared/system categories; no double counting |
| Physical-disk throughput (MiB/s) | Per-process read and write bytes attributable to selected physical device | Validate source event correlation, device identity and rate reconciliation |
| Disk active time (%) | Aggregate only initially | Busy intervals overlap; explicit busy-time allocation model required |
| Logical-volume throughput | Not in initial release | Verified volume association; no proportional projection of physical disk |
| Network interface receive/transmit (MiB/s) | Per-process send/receive attributable to selected interface | Interface-specific correlation proved; handle tunnels/virtual adapters |
| System-wide process network traffic | Potential separate scope | Distinct source and labeling, never silently substituted for adapter scope |

### 4.3 Conservation and residuals

For compatible, aligned metrics:

`Total = visible_processes + other_known_processes + separately_measured_system + unattributed`

- "Other processes": observed known process contributions not currently drawn separately.
- "System / shared": separately measured categories with compatible nonoverlapping semantics, **if available**.
- "Unattributed": compatible measured total not confidently attributed.
- If categories are incompatible or reported sums exceed total, show **Accounting mismatch / Partial attribution**; do **not** truncate, reweight or disguise a negative residual.
- Show measured-total silhouette/reference when honest; show contributor-only composition distinctly when not reconcilable.
- Absolute mode uses actual units/whole-machine scale; relative mode explicitly states its denominator (e.g., share of *attributed* usage, not installed capacity). Never display percentages without denominator.
- Process shares are selected by identity and source, never by a name heuristic.

### 4.4 Historical projection sketch (candidate, not implemented)

```ts
type ResourceKind = "cpu-time" | "private-resident-memory" |
  "physical-disk-read" | "physical-disk-write" |
  "network-send" | "network-receive";
type AttributionQuality =
  | "measured" | "partial" | "missing" | "stale"
  | "unavailable" | "permission-denied" | "unsupported";

type AttributionPoint = {
  sourceSequence: number;
  capturedAtMs: number;
  capturedMonoMs?: number;
  sampleIntervalMs?: number;
  processKeyId: number;            // local dictionary ID; never PID alone
  value: number;                   // unit specified by ResourceKind
  quality: AttributionQuality;
};

type CompositionQuery = {
  metric: ResourceKind;
  resourceId?: string;             // required for physical disk or interface
  startMs: number;
  endMs: number;
  targetPixels: number;
  groupBy: "process" | "application" | "executable" | "tree";
  rankBy: "average" | "peak" | "current" | "growth" | "cumulative";
  pinnedKeys: string[];
};
```

The actual wire format should use compact arrays/typed buffers and versioned IPC responses **after benchmarking**. Do not serialize the above object per process per point as a presumed efficient implementation. All async query results must carry request/generation IDs; stale viewport results must never overwrite a newer resource selection.

### 4.5 Time and aggregation

- Native sampling epochs may differ among CPU, physical disks and adapters; preserve each source's time and sequence. Display temporal correlation with measured skew, never fabricate synchronous exact simultaneity.
- A sample loss is a gap, not 0%. On sleep/resume or minimized cadence, annotate reduced coverage.
- Use common aligned buckets for all contributors. For mean stacks, compute interval-weighted means using measured coverage; separately display coverage.
- Peak view: select the single observed instant of peak total and its *same-time contributor vector*. Never stack each process's independent maximum from the bucket (fictional super-peak).
- Preserve short spikes through appropriate min/max/representative envelope, but label envelope separately from compositional mean.
- Time zoom may not imply extra measurement precision when raw samples have expired.

## 5. Proposed native pipeline

`Existing Windows sampler (~900 ms) -> immutable Snapshot
    -> existing essential UI publication (unchanged)
    -> optional bounded history admission
         -> existing Flight Recorder leaders/evidence (unchanged)
         -> compact full-roster attribution projection (new, budgeted)
              -> process identity dictionary
              -> bounded sample ring / optional aligned LOD
              -> bounded range query API
                    -> frontend visible-domain cache -> Canvas`

**Critical admission rule:** if adding composition projection increases optional worker latency, do not allow it to starve or backpressure the essential sampler or degrade forensic recording. Profile the path. Split into independently bounded optional queues only if measured contention warrants it. Every queue needs capacity, drop policy, counters and shutdown semantics.

### Storage and pruning

- Candidate 5-minute full-resolution history; measure 15-minute option before committing to it.
- Default byte ceiling covers numerical ring, metadata dictionary, indexes, retention structures and any frontend cache; define ceiling from actual profiling.
- Dictionary entries are retained while referenced by buffered or pinned recorded evidence, then evicted. Guard against short-lived process churn.
- Avoid copying executable strings or full `ProcessRow` structures for every historical point.
- Historical rollups beyond the full-resolution ring are a separate opt-in milestone, with explicit resolution and quality semantics.
- Never silently persist process-name/network metadata beyond user-approved retention.
- Existing archives lacking full attribution remain readable and are labeled "leaderboard-only evidence."

### Extended tracing policy

- CPU/memory: no ETW dependency, no new privileged collection by default.
- Disk: assess supported ETW disk I/O provider/event coverage, issuing process/thread, device correlation, partial/missed events, lifetime and overhead. Process `read_bytes_per_sec`/`written_bytes_per_sec` are **all process I/O**, not physical disk.
- Network: assess supported TCP/IP events and whether interface correlation is actually possible; virtual adapters/VPN/loopback/retransmits require source-specific validation. No packet payload capture by default.
- ETW controller/consumer owns only its own session. No stopping or modifying foreign sessions; handle permission denied, unsupported OS/provider, exhausted sessions, lost events and unexpected shutdown.
- Never auto-elevate when user selects Composition. Extended mode requires explicit user action and a verified permission UX; degrade to existing aggregate graph when unavailable.
- Existing `src-tauri/src/sigcheck_etw.rs` demonstrates a separate ETW usage; inspect architecture/lifecycle and do not assume its provider is suitable for always-on attribution.

## 6. Visualization and interaction contracts

See [STYLE_SPEC](RESOURCE_COMPOSITION_STYLE_SPEC.md) for normative layout and UI behavior.

### Mode and metric separation

- Metric = CPU Time vs Utility, disk read/write, network receive/send, etc.
- Presentation = Total / Composition / Relative Composition. Persist separately from CPU Overall/Logical layout.
- Scope = physical disk/volume/adapter vs system-wide traffic, prominently named.
- Grouping = process / application / executable / tree, subject to available evidence.
- Time range = current 60s/90s plus bounded history/zoom; do not overwrite existing preference semantics.

### Layer selection

- Default 8-12 individually visible contributors after benchmark; additional known processes in a neutral Other layer.
- Rank over *selected visible interval*, not current tick; support Average, Peak, Current, Growth, Cumulative as applicable.
- Stable stack order and identity-based color; apply hysteresis to automatic promotions; pinning overrides automatic ranks.
- Selection highlights; pinning guarantees display; hiding never removes measured usage from total. Explicit analysis exclusions change the denominator with an equally explicit label.
- A process disappearing from current top-K is not a measured zero; new full-roster attribution must solve this before claiming per-process continuity.

### Timeline / camera

- Separate horizontal time-domain transform from vertical value-domain scale. Do not uniformly scale the chart image.
- Native wheel scroll continues scrolling the Performance page; Ctrl+wheel zooms around cursor when graph focused. Plain drag selects interval; Space+drag or middle drag pans; keyboard +/- zoom, arrows sample-step, Home fit, End return live, Esc cancel transient action.
- Live-follow, historical inspection, interval selection, process focus, and native collection are independent states. Historical inspection does **not** pause native collection. Reconcile existing "Pause history" behavior with explicit migrations and tests.
- Zoom/pan should not make other resources lose selected time; move to Flight Recorder with exact interval/process identity.
- On expiry, show clear warning and nearest retained interval; never silently jump to live.

### Investigation tools

- Hover: measured timestamp, contributor and system context, units/provenance, gap/quality state.
- Contributor explorer: dense sortable table with current, peak, interval average and delta; keyboard navigation and accessible identities.
- Set reference time + select comparison time: attribute change, not only instantaneous consumption; distinct cumulative CPU/disk/network integrals vs memory endpoint delta.
- Process exit remains historically inspectable. Live inspection/action must revalidate exact live creation identity.
- No inference of "memory leak" solely from upward slope; labels describe observed trend rather than diagnosis.

## 7. Delivery plan and dependency gates

Each milestone is an independent reviewable increment. Do **not** perform implementation work during an active source-frozen installer release unless the release owner explicitly schedules a new branch/phase. No external workers may write shared integration files without designated ownership.

| Phase | Objective | Representative files / ownership | Exit evidence |
| --- | --- | --- | --- |
| P0 — Archaeology and baseline | Trace native history, UI state, archive, grouping, process safeguards; capture performance baseline | `monitor.rs`, `monitor_history.rs`, `performance-chart.tsx`, `STYLE_GUIDE.md` | Baseline test record, invariants, ownership plan and benchmark numbers |
| P1 — Typed attribution core | Identity dictionary, metric/quality/source contracts; projection from snapshots; unit tests | New narrow native modules adjacent to monitor history; no UI contract change | PID reuse, missing baselines, process exit, residual and source semantics tests |
| P2 — Bounded history + queries | Full-roster numeric ring with strict byte and time caps; request/generation-safe query API; optional worker isolation if needed | New bounded native store + Tauri command registration by one integrator | 500/2,000 process and churn tests; sampler p95/p99 unchanged within agreed budget |
| P3 — CPU and memory composition | Canvas stack, baseline line, legend/table, stable promotion, Other/unattributed | `performance-chart.tsx` and targeted new components; CSS adjacent to Performance | Real native measurements; reconciliation and missing-data UI tests |
| P4 — Navigation / ZoomPort spike | Compare small camera adapter vs existing renderer; zoom, pan, interval selection, live return | New pure timeline adapter; optional ZoomPort integration | WebView2 geometry/DPI/gesture/performance evidence; reject if regression |
| P5 — Investigate and cross-link | Reference/delta mode, grouping, pin/isolate, Flight Recorder deep link | Existing Flight Recorder navigation/focus APIs; prefs validation | Real keyboard/mouse navigation and PID-identity safety tests |
| P6 — Disk throughput | Opt-in bounded trace, physical device binding, read/write rates, partial-event accounting | New native disk attribution module; existing disk view | Real disk-specific validation vs measured total and synthetic loss tests |
| P7 — Network attribution | Source/provider qualification, system-wide process network vs verified interface-scoped contribution | New native network module; existing network view | Multi-adapter/VPN/virtual/loopback tests; unavailable scope UI |
| P8 — Historical depth | Optional aligned LOD, archive compatibility and correlated plots | Recorder/archive integration by single owner | Rollup conservation, old archive fallback, retention limits |
| P9 — Release gate | 24/72h soak, native WebView2 QA, both themes, accessibility, install compatibility | Tests and release QA artifacts | Signed-off measurable acceptance ledger; no premature release claim |

Do not gate all useful CPU/memory capability on uncertain ETW viability. Conversely, do not declare the overall project complete until disk and Ethernet either meet their full planned acceptance criteria or a specific technical impossibility is documented and explicitly accepted as a scope change.

### Suggested first implementation slice

1. Characterization tests on existing sampling/historical semantics; no refactor combined with new behavior.
2. Pure compact projection of existing `ProcessRow` entries, with source/provenance and exact process key.
3. Byte-bounded ring plus query fixture that reconstructs all contributors across 5 minutes, even if never top eight.
4. Read-only CPU and memory composition behind a gated UI presentation preference; unchanged Total default.
5. Hover, stable contributor table and explicit residual/coverage; verify live sample correctness before zoom.
6. Camera evaluation + zoom/selection experiments in an isolated surface, with measured WebView2 evidence.
7. Integrate reference comparison and Flight Recorder context after safety and history tests pass.

## 8. Acceptance criteria

- [ ] AC-01 — Existing Total CPU/memory/disk/network views, logical CPU view and CPU Utility provenance remain correct and reachable.
- [ ] AC-02 — Only one essential process sampler; no duplicated continuous native scans.
- [ ] AC-03 — 533-process CPU and memory stacks reconstruct from full-roster history; never-top-eight process remains observable.
- [ ] AC-04 — PID + exact creation identity preserved; process exit and reuse never misroute historical inspection or live actions.
- [ ] AC-05 — Independent total, known Other, system/shared and unattributed states are truthful; no denominator mistakes or fabricated balancing.
- [ ] AC-06 — Real gaps, dropped generations, reduced sampling, data age and unsupported sources are visible, not zero-filled.
- [ ] AC-07 — Auto layer membership is stable while interacting; pinning/selection survive updates.
- [ ] AC-08 — Zoom is time-axis-only and cursor anchored; no unintended scroll hijack; tested in WebView2 at high DPI.
- [ ] AC-09 — Historical viewport is independent of live collection; one-action return to live.
- [ ] AC-10 — Reference/delta and selected-range statistics use compatible aligned observations and correct rate/gauge semantics.
- [ ] AC-11 — Disk per-process throughput is physical-device-scoped with measured source and event-loss policy, or marked unavailable (not substituted with process I/O).
- [ ] AC-12 — Network per-process interface attribution is proven or separate system-wide process network scope is honestly labeled.
- [ ] AC-13 — ETW permissions, session ownership, cleanup, backpressure and privacy constraints demonstrably respected.
- [ ] AC-14 — Native sampler latency and app resource budgets profiled before/after; no unbounded memory, threads, timers, handles, or event queues.
- [ ] AC-15 — Both themes, keyboard/pointer/assistive states, narrow widths and reduced motion verified in real Windows WebView2.
- [ ] AC-16 — Flight Recorder existing archive and UI behavior remain compatible; historical selection transfers without misidentification.
- [ ] AC-17 — No Taskmgr IFEO, registry/UAC, installer, signing, or production changes under this project without a separate authorization and release plan.

### Proposed measurable budgets (targets, not established measurements)

- Chart pointer/drag at p95 <= 16.7ms frame time on agreed reference machine; measure p99, not only average FPS.
- Incremental CPU+memory attribution overhead target <1% whole-system CPU at ordinary sampling; validate under idle and resource saturation.
- Native histories and frontend chart caches each have explicit configured memory byte limits; no unbounded accumulation.
- No continuous RAF while hidden/minimized or when graph contents are unchanged.
- At least 100, ~533 and 2,000-process benchmark fixtures; rapid PID churn and 24h/72h soak.
- Native sampler p95/p99, missed generations, history drops, memory, handles, threads, IPC bytes and UI frame timings reported together.
- If new overhead violates the baseline target, revert/gate the optional collector; never degrade essential Task Manager responsiveness merely to achieve richer graphs.

## 9. Experiment ledger / unresolved decisions

| Unknown | Discriminating experiment | Decision gate |
| --- | --- | --- |
| Full-roster numeric storage overhead | 100/533/2,000 process synthetic + native data, 5/15min, 16/24/32-byte candidates | Choose real byte ceiling, representation, retention |
| History worker contention | Measure queue drops / sampler p99 with and without projection | Share optional worker or split bounded optional paths |
| Grouped historical identity | Kill/restart test-owned child apps and nested processes | Version historical membership, avoid executable-name grouping errors |
| CPU process vs system normalization | Compare same-time CPU-time readings and residual through idle, busy and core-count changes | Enable reconciled or contributor-only presentation |
| Memory taxonomy residual | Compare private WS, actual used bytes and native categories | Choose truthful partition labels |
| Disk ETW scope | Test-owned disk workload, device-specific read/write totals and lost events | Enable physical throughput grouping or explicit unsupported |
| Network interface binding | Multiple adapters, VPN, loopback, virtual switches, TCP+UDP traffic | Only enable interface composition when verified |
| ZoomPort camera integration | Spike horizontal-only with nested scroll and high-DPI pointer anchoring | Adopt minimal core or keep TASK-native navigation |
| LOD | Construct out-of-phase per-process peaks and missed samples | Only ship rollups preserving aligned semantics |
| Archive compatibility | Load pre-feature archive and new archive with attribution flag | Old archives readable and correctly labeled |
| Release interference | Check current release source freeze and concurrent ownership before writes | Feature implementation scheduled separately |

## 10. Validation plan

**Pure/domain tests:** identity and PID reuse; process never entering top-K; per-metric units; accounting mismatch; gap semantics; 0 versus unavailable; monotonic ordering; interval-weighted rollups; ranking hysteresis; reference delta; stable sort; byte-budget eviction; source changes; stale query rejection.

**Native tests:** benchmark sampling and projection with process churn; forced trace-event drops; Windows disk and adapter correlation using test-owned workloads; ETW permission denial; collector stop/restart/shutdown; session namespace collision; unexpected consumer death; no orphan tracing session.

**Frontend tests:** modes and metric incompatibilities; pointer/middle/Space drag; nested scroll; click/hover/scrub; time selection; zoom anchored cursor; keyboard; focus; Tab and Escape; hidden/minimized; teardown; switch resource, tab and theme during active interaction; chart resize; invalid/out-of-order IPC; large contributor set; narrow viewport.

**Visual QA:** comparison to existing Performance screen in both themes (actual native WebView2 where authorized), no new chrome, 28px chart icon control vocabulary, baseline visibility, readable layer boundaries, solid tooltips, precise axes, high DPI, reduced motion.

**Release boundary:** obey existing `STYLE_GUIDE.md` validation and existing installer/IFEO safety rules. Preserve source-frozen release until feature work is separately integrated and certified.

## 11. Risks and mitigations

| Risk | Consequence | Mitigation |
| --- | --- | --- |
| Sum of processes misrepresented as entire used RAM | False diagnosis | Explicit memory taxonomy, quality/residual logic |
| Process I/O mislabeled physical disk | Misleading disk chart | Separate ETW-based verified device attribution |
| Network event PID mistaken for interface attribution | Wrong adapter conclusion | Interface binding gate; system-wide fallback clearly scoped |
| Multiple sources use different timestamps | False correlations | Source time, skew/coverage and cautious joins |
| Top-K-only history | Flickering or missing layers | Compact full-roster projection, not historical leaderboard reuse |
| Cost of high-frequency process history | Task Manager slows | Byte budget, native projection, nonblocking optional path |
| Zoom camera conflicts with scroll | Impossible navigation | Limited adapter, normal wheel pass-through, gesture tests |
| Layer membership changes under pointer | Selection errors | Pinned identities, hysteresis and stable ordering |
| ETW session contention or leak | Interferes with other tools | Single owner, guarded lifetime and explicit shutdown |
| Concurrent installer readiness work | Invalidates verified build | Preserve existing worktree, do not sign/install/bundle or mutate Task Manager registration without separate release approval |

## 12. References and review checklist

- TASK governing product/UI contract: `STYLE_GUIDE.md`
- TASK existing source: `monitor.rs`, `monitor_history.rs`, `native_process_list.rs`, `performance-chart.tsx`, `performance-workspace.tsx`, `flight-recorder-navigation.ts`
- ZoomPort camera reference: https://github.com/thelabcorner/zoomport — experimental pre-release, not presumed certified in WebView2.
- Microsoft ETW overview: https://learn.microsoft.com/en-us/windows/win32/etw/about-event-tracing
- Microsoft session lifecycle: https://learn.microsoft.com/en-us/windows/win32/etw/configuring-and-starting-an-event-tracing-session
- Microsoft DiskIo event family: https://learn.microsoft.com/en-us/windows/desktop/ETW/diskio
- Microsoft process working set: https://learn.microsoft.com/en-us/windows/win32/procthread/process-working-set

## 13. Native WebView2 diagnostic acceptance (2026-12-01)

The developer-only **task-composition-probe** target (requires Cargo feature
`diagnostics`) hosts the actual production frontend in Windows WebView2 and
uses the real native Monitor/read-only attribution command. It does not start
the normal app setup, recorder archive, geometry persistence, ready marker,
agent pipe, device collectors, ETW session or mutation handlers. A distinct
Tauri identifier/config directory and fresh temporary profile are mandatory.
The loopback-only diagnostic connection checks the application identifier and
exact child PID before interaction; it closes only the verified test host and
removes the test-owned profile. No installer or installed executable changes.

Reproduce on Windows with cached Rust dependencies:

```text
pnpm test:composition:native
```

The test requires **24 rendered, compatible native CPU observations**, then
checks visible CPU reconciliation against actual native samples, no idle PID
0, private-memory source, paused dark/light repaint, relative and parent-tree
grouping, disabled uncertified application grouping, pointer-driven Canvas
painting, stopped attribution polling after switching to Total, and zero
horizontal overflow. It fails on uncaught renderer errors. The diagnostics
adapter delegates to the real production attribution handler and retains only
bounded aggregate evidence; it never modifies the immutable production
JavaScript IPC bridge.

**Verified run, 2026-12-01 21:51:31–21:51:59 UTC:** 1360 × 850 viewport at DPR
1.5, 24 compatible rendered observations (27 total native observations by
completion), maximum 577 native rows, 572 rows / 561 ready at the matched
CPU sample (sequence 25). Displayed values 79.9% total, 72.2% assigned,
7.6% unassigned, independently rounded. Profile cleanup succeeded.

| Measurement | Samples | p50 ms | p95 ms | p99 ms | Max ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| Synchronous Canvas paint to microtask | 48 | 0.9 | 1.3 | 1.5 | 1.5 |
| Renderer requestAnimationFrame interval | 89 | 16.7 | 16.8 | 17.0 | 50.0 |
| Native attribution handler, before serialization | 16 | 0.908 | 1.172 | 1.172 | 1.481 |

Evidence: `artifacts/resource-composition-native/report.json`,
`cpu-composition-dark.png`, `cpu-composition-light.png` and
`memory-composition.png`. These are real live diagnostic-host measurements,
not release-build or installed-app acceptance. The short history, small
handler sample, debug Rust build, and noncontrolled desktop workload limit
interpretation. Paint callback time excludes GPU presentation; handler time
excludes IPC serialization, delivery and React. A 50 ms renderer interval
occurred. Full 360-frame/2,000-process, actual allocator/GPU costs and 24/72-hour
soak remain open. The earlier isolated Chromium multi-DPR tests remain
separate synthetic evidence.

## 14. Full-window WebView2 synthetic workload (2026-12-01)

`pnpm test:composition:full-window` builds the production frontend and the
diagnostics-only host, then selects its explicit synthetic mode. The mode
creates a real in-memory Monitor and AttributionStore with no sampler thread,
archive or optional collectors. All 2,000 process identities and CPU/memory
values are deterministic fixtures, not observations of the user's system.
The app identifier, child PID and synthetic scope are verified before
interaction. Normal live diagnostic mode remains distinct. Only the test
fixture can be advanced by its diagnostic command; live mode refuses it.

**Passed 2026-12-01 22:03:34–22:04:05 UTC.** Native history retained 360
frames / 720,000 process observations, estimated 17,916,080 bytes, and 2,000
identities. The actual five-minute viewport rendered 334 observations.
Twelve incremental fixture generations advanced the ring to sequences
13–372 with no increase in estimated native retention. Measured foreground
transition to the default window was 597.57 ms; three zoom-out actions plus
backfill/React/render completion took 2,856.61 ms. Each includes UI polling
latency and is not isolated projection time.

| Measurement | Samples | p50 ms | p95 ms | p99 ms | Max ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| Full-window frozen Canvas callback to microtask | 74 | 0.8 | 1.4 | 1.7 | 2.0 |
| Renderer requestAnimationFrame intervals | 119 | 16.7 | 16.8 | 16.9 | 33.4 |
| Native incremental query before serialization | 12 | 2.086 | 2.916 | 2.916 | 3.063 |
| Fixture advance to visible updated total | 12 | 1523.018 | 1545.746 | 1545.746 | 1548.098 |

Direct IPC after deactivation, with no concurrent chart polling: 360 frames
and 18,925,743 reserialized UTF-8 JSON bytes materialized in 1,136.1 ms.
Five one-frame requests were 19.4–24.7 ms each, with 320,839 reserialized bytes
per packet. These byte counts are the materialized packet JSON, not a
transport-layer capture. The native query-only backfill calls measured
51.891 and 126.624 ms; the two samples are not a reliable percentile sample.

Post-GC JS heap used bytes (CDP Runtime.getHeapUsage): before composition
5,467,112; full-window 62,515,200; after 12 updates 65,665,072; after
returning to Total 51,575,708; after direct requests 51,582,628.
This characterizes renderer JS heap, **not GPU memory, native allocator
usage or total WebView2 process memory**. Substantial retained history
remains after deactivation even though polling correctly stops. Future
optimization should target compact wire encoding and frontend retention,
not sacrifice source-qualified samples to make an apparent FPS metric
better. No installed executable or archives changed.

Evidence: `artifacts/resource-composition-full-window/report.json` and
`cpu-full-window.png`. No page errors, horizontal document overflow or
profile-cleanup failure. Debug Rust build, synthetic roster, short
incremental run and uncontrolled concurrent desktop load limit these
findings. This completes the targeted full-window workload, not a live
five-minute 2,000-process acquisition test, installed-app qualification,
GPU cost measurement, or long-run soak.

## 15. Active-surface ownership and renderer history release (2026-12-01)

The previous full-window probe isolated a frontend lifetime defect: the
Performance workspace retained attribution state after the chart disappeared.
The optional reader now belongs to the mounted ResourceCompositionSurface,
which is shared by CPU/memory and grouping changes while Composition/Relative
is active. Total, unsupported resources and workspace exit unmount the owner,
release its raw history and derived caches, and stop polling. Native recording
continues independently. A fresh surface obtains a bounded native backfill;
small camera/selection settings survive separately, never raw measurements.
Restoring a detached camera requests the full 360-frame source horizon, so
an available historical interval is not silently replaced by live data.
Ordinary pause in an already loaded viewport does not force that full query;
an older detached range can request the horizon once. Expired source data
cannot be reconstructed from a discarded frontend cache. A request lifetime
guard rejects late responses (including effect teardown/replay) before
validation or state mutation. Empty incremental packets with unchanged
quality metadata preserve the existing history object; changed dropped
counts, metadata corrections, truncation and capacity reductions still
receive their appropriate handling.

**Verified full-window WebView2 run 22:10:04–22:10:38 UTC:**

| Post-GC renderer JS heap | Previous bytes | Corrected bytes |
| --- | ---: | ---: |
| Before Composition | 5,467,112 | 4,409,300 |
| Full five-minute view | 62,515,200 | 58,027,460 |
| After 12 incremental updates | 65,665,072 | 61,917,456 |
| After switching to Total | 51,575,708 | 8,738,032 |

Inactive heap fell 83.1% versus the previous run. A second activation and
deactivation retained 8,833,652 bytes, with no attribution polling while
inactive. The same deterministic native store retained 360 frames, 2,000
identities and estimated 17,916,080 bytes. A paused five-minute viewport
survived deactivation and advancement to sequence 373: reentry rendered
334 observations ending at the original 44.4% sample, then resume showed
44.6% live. Rehydration took 1,510.33 ms. The regression checks that both
deactivations release over half the added JS heap and that the restored
detached view requested the full native ring. No document overflow or
uncaught renderer errors; diagnostic profile cleanup succeeded.

Three isolated Chromium viewport/DPR runs also passed a deliberately delayed
old-owner IPC response across deactivation/reentry; stale measurement data
did not overwrite the replacement owner. The empty-packet regression
checks immutable reference reuse, loss-counter changes, capacity reduction,
metadata corrections and truncation. Full frontend tests: 739 passed,
0 failed, 3 skipped; focused composition tests: 60 passed. Production
frontend build and ordinary Rust check passed; diagnostic target rebuilt.

**Not a wire-encoding improvement:** full-window zoom/backfill took
2,959.07 ms, direct full JSON materialization 1,358.3 ms for 18,925,747
reserialized UTF-8 bytes. One-frame materialization remained 23.2–30.9 ms.
Canvas callback p95 was 1.7 ms; RAF interval p95 16.8 ms. These are
individual debug diagnostic runs under uncontrolled desktop load, not
production latency guarantees. Active history still consumes substantial
JS heap; compact/binary transport and storage remain a separate
optimization gate. GPU/native allocator and sustained live-soak evidence
remain open.

Evidence: refreshed `artifacts/resource-composition-full-window/report.json`
and `artifacts/resource-composition-browser/report.json`.
No installer, production archive, registry or ETW changes.

## 16. Versioned packed attribution IPC (2026-12-01)

The expensive JSON row stream is now replaced, on compatible native hosts,
by the read-only `get_process_attribution_packed_since` command. The existing
JSON command remains available for old frontends. New frontends negotiate
the legacy command only when the packed command is missing; corrupt packets
and transient command failures are not silently converted to another source.
The wire format is `TAC1`, a little-endian 32-bit JSON metadata byte count,
UTF-8 identity/frame metadata, and 16 bytes per observation: dictionary
index with high-bit readiness, exact native f32 CPU, and little-endian u64
memory bytes. Identity IDs retain safe-integer checks and creation FILETIME
remains a decimal string. The decoder rejects invalid envelopes, versions,
lengths, counts, duplicate rows, unknown dictionary indices, invalid numeric
samples, and values outside JavaScript's exact integer domain. The wire
budget is 64 MiB; existing roster and frame limits still apply. No archive,
collector, sampling policy or attribution semantics changed. This transport
decodes to the existing tuple-based history representation, so active-history
heap compaction remains separate work.

**Paired real WebView2 IPC comparison, synthetic 2,000-process fixture,
2026-12-01 22:20:52–22:21:26 UTC:**

| Measurement | Legacy JSON | Packed TAC1 |
| --- | ---: | ---: |
| Full 360-frame / 720,000-row payload bytes | 18,925,747 | 11,890,719 |
| Direct native IPC round trip | 1,181.1 ms | 439.2 ms |
| One-frame / 2,000-row payload bytes | 320,839 | 301,246 |
| One-frame IPC, five requests | 24.1–33.1 ms | 22.7–30.3 ms |

The full response was 37.2% smaller; paired IPC materialization was 62.8%
faster. The comparison checks every packed observation and all identity and
frame metadata against the original JSON, comparing CPU at its original f32
precision. The production chart used the packed path throughout the test,
rendered 334 observations, processed all 12 advances, recovered a detached
historical viewport, returned live, stopped inactive polling and released
history on repeated deactivation. No uncaught page errors or horizontal
overflow; the isolated profile was removed.

Compared with section 15, initial Composition became 314.85 ms (was 424.29),
five-minute zoom/backfill 2,129.72 ms (was 2,959.07), and paused rehydration
645.19 ms (was 1,510.33). The paired direct packed timing excludes decoding
and React. UI transition timings include polling and rendering and are
uncontrolled single-run comparisons rather than latency guarantees.
Post-GC JS heap at full window remained 58,043,048 bytes (62,029,044 after
updates); inactive heap was 8,742,844 bytes (8,834,952 after second exit).
The active tuple representation and repeated per-packet identity dictionary
are the remaining measured storage/steady-state IPC targets. The same native
retention estimate of 17,916,080 bytes and 360 frames remained bounded.

Evidence: refreshed `artifacts/resource-composition-full-window/report.json`.
The three focused frontend codec tests, native source-row codec regression,
TypeScript, production frontend build, and full frontend suite (742 passed,
0 failed, 3 skipped) passed. Full Rust library suite: 369 passed, 0 failed,
34 ignored. All three isolated Chromium legacy-host fallback configurations
passed, including delayed unmounted responses. The separate real live
WebView2 diagnostic passed at 1360x850 DPR 1.5 (up to 589 process rows):
24 compatible observations, matched CPU accounting at sequence 25
(69.6% total, 51.7% assigned, 17.9% unassigned), no idle PID 0, private
memory, grouping, pause/theme and inactive-polling checks. Both diagnostic
profiles cleaned successfully. A first diagnostics build exhausted a Rust
compiler allocation; rebuilding with one Cargo job succeeded. No installer,
registry, installed executable, production archive or ETW session was changed.

## 17. Packed active-history representation (2026-12-01)

The earlier TAC1 improvement reduced transport bytes but eagerly expanded
each four-field sample into a retained JavaScript array. The chart now
retains each source frame in an immutable `PackedAttributionRows` view:
16 bytes per native sample, owned by its own frame-local Uint8Array, with
dictionary identity IDs shared across frames of the same response. The
iterator and indexed accessor yield original `[id,cpu,memory,ready]`
values on demand. This changes no backend sampling, attribution, native
identity, CPU readiness, original f32 precision, or source provenance.
Legacy JSON arrays remain valid. Group/name/tree and process rendering
work against the same finite iterable contract. The decoder validates
every index, readiness flag, byte count, numeric bound and duplicate
identity *before* publishing a compact frame. Per-frame buffer ownership
prevents one surviving rolling frame from pinning an evicted multi-frame
IPC allocation. All large buffers release with the active Composition
surface.

**Diagnostic asset freshness correction:** Tauri embeds the production
frontend into the diagnostic executable at compile time. A preliminary
measurement after only rebuilding Vite was therefore stale and is not
used as optimization evidence. The diagnostics-only executable now
depends explicitly on the built `dist/index.html`; its identity
command reports the SHA-256 of that embedded index. Both Windows
WebView2 harnesses verify it against the current built asset before
interpreting any screenshots, IPC or memory data. The reproducible
diagnostic build uses a single Cargo job after an earlier rustc
allocation failure.

**Verified packed-row WebView2 full-window run, 2026-12-01
22:30:54–22:31:26 UTC**, 2,000 synthetic process generations,
360 retained source frames, 334 rendered five-minute observations,
12 incremental ring-eviction updates; source retention remained
17,916,080 estimated native bytes.

| CDP post-GC renderer accounting | Previous eager arrays | Frame-owned packed rows |
| --- | ---: | ---: |
| Full-window JS used heap | 58,043,048 B | 8,103,852 B |
| Full-window backing storage | 890,848 B | 14,235,625 B |
| Sum of used heap + backing storage | 58,933,896 B | 22,339,477 B |
| After 12 updates, JS used heap | 62,029,044 B | 10,427,976 B |
| After 12 updates, backing storage | ~938,600 B | 14,667,285 B |

The representative full-window result is **62.1% less combined heap
and backing storage** and **86.0% less ordinary JS heap**. These are
specific CDP metrics, **not** the total process memory, committed
allocator bytes or GPU allocations. It is misleading to report the
JS-heap reduction alone without the increased external backing bytes.
The active footprint (usedSize + backingStorageSize) after 12 updates
was 25,095,261 B, falling to 9,556,472 B after switching to Total:
15,538,789 B released. A second deactivation also passed. The
benchmark assertions now account for both storage classes.

The full-history IPC still carries **11,890,719 bytes** and all 2,000
identities; no new wire compression or metadata-cursor policy was
introduced. Direct packed IPC was 414.6 ms in this run versus 1,093.5
ms for the legacy JSON command, with full 720,000-sample source parity.
Zoom/backfill completed in 2,102.67 ms; paused rehydration in 618.5
ms. Canvas paint callback p95 was 1.2 ms and RAF-interval p95
16.8 ms, not GPU presentation latency.

**Verification:** 743 frontend tests passed, zero failures,
3 skipped; targeted packed-row tests and process/name/tree parity
passed. Production frontend build and TypeScript check passed.
All three legacy-JSON Chromium viewport/DPR acceptances passed,
including sparse loss and late unmounted IPC safety. The updated
real native WebView2 acceptance passed with 532 live process rows,
CPU 19.3% total / 11.2% assigned / 8.1% unassigned at one exact
native sample, no PID 0, compatible sources, private memory,
relative/tree grouping, paused theme repaint and no inactive polling.
Both diagnostic profiles cleaned successfully.

Evidence: updated `artifacts/resource-composition-full-window/report.json`
and `artifacts/resource-composition-native/report.json`. The
repeated per-increment identity dictionary and controlled long-duration
GPU/allocator soak remain distinct future optimization/acceptance gates.
No installation, production archive, registry or ETW changes.

## 18. Restart-safe incremental attribution metadata (2026-12-01)

The remaining steady-state IPC bottleneck in section 16 was the repeated
full 2,000-entry identity dictionary attached to every small update.
**TAC2** is now the preferred read-only attribution transport. It uses
the immutable 31-bit native process-generation ID directly in the sample
header (high bit still indicates CPU readiness), instead of a local
dictionary index. The other 12 bytes retain exact native f32 CPU and
u64 memory. Each recorder store receives a newly generated Windows OS
GUID epoch; IDs never recycle *within* that store. The client sends its
last accepted epoch and monotonic identity watermark. The native query
atomically captures matching frames, current epoch and unacknowledged
identities; no per-client server subscription or archive is added.
After a valid ACK only newly minted identity metadata is serialized.

**Full snapshot and restart safety:** First contact, changed epoch and
an impossible future watermark all return a reset header and **all
currently retained metadata**, including identities absent from a narrow
visible window. A later zoom-out can then resolve older processes below
the watermark. On every incremental query the server supplies every
still-retained identity newer than the acknowledged watermark, even
when it does not appear in that particular process frame. Retired
native identities never reappear with their old numeric ID.
Malformed data, unknown IDs, changed epochs without a reset, duplicate
rows, unsafe memory counters and invalid frame metadata fail closed.
Dictionary state commits only after full-packet validation; a missing
identity discards the acknowledgment and requests a fresh native
handshake instead of inventing measurements. A changed recorder epoch
clears the old chart history, resets the native sequence cursor and
requests bounded source rehydration. Every 64 incremental responses
or at 40,000 cached identities the client requests a new full retained
dictionary and prunes expired entries.

**Backward compatibility:** New clients try TAC2, then self-contained
TAC1, then the original JSON command, falling back only on a *missing
command*. Other errors do not downgrade the provenance or source.
Should an exceptionally long-lived native recorder exceed 31-bit
identity IDs, **or Windows fail to generate a new OS GUID**, the TAC2
command returns a self-contained TAC1 response, never truncated,
recycled or timestamp-assumed IDs; a client leaving a synchronized
generation clears its history before using that fallback. Installed
older native hosts need no changes to answer a new client's fallback
request. The archive format and five-minute sampler remain unchanged.

**Real Windows WebView2 acceptance, 2026-12-01 22:50:05–22:50:40 UTC,
2,000 synthetic processes and a 360-frame retained native history:**

| IPC command | One 2,000-process update | Median direct IPC (five reads) | Identity metadata |
| --- | ---: | ---: | ---: |
| Legacy JSON | 320,839 bytes | 20.1 ms | 2,000 entries |
| TAC1 self-contained binary | 301,246 bytes | 19.3 ms | 2,000 entries |
| TAC2 acknowledged binary | **32,437 bytes** | **4.6 ms** | **0 entries** |

The new steady-state payload is 89.2% smaller than TAC1 (89.9%
smaller than JSON). Direct IPC median decreased about 76% versus TAC1.
The one-time TAC2 full dictionary handshake was 11,890,799 bytes
for 720,000 samples, 2,000 identities and 360 frames; its native IPC
took 263.5 ms in this diagnostic run. A no-repeat-identity backfill of
360 frames was 11,621,910 bytes, 243 ms. The direct full-history JSON
and TAC1 transfers took 1,073.6 and 390.4 ms respectively. All
720,000 CPU/memory/readiness values and source/frame metadata matched
the independently queried JSON samples. Wrong epoch and impossible
watermark requests both returned all 2,000 retained identities with a
reset flag rather than a guessed delta.

The real chart used TAC2 for every attribution query: it displayed 334
observations in the five-minute viewport, accepted twelve incremental
updates, preserved a detached historical viewport across native
advancement, resumed live, and released active history twice on return
to Total. No page errors or overflow; the isolated profile was cleaned.
Five-minute zoom/backfill was 1,987.21 ms, and paused rehydration
464.13 ms. These UI times include polling/rendering and vary with
desktop workload. Uncontrolled one-run direct timings are *not*
production latency commitments. JS heap and backing buffer ownership
remain bounded by the active Composition surface; GPU/native allocator
and long-run soak costs remain unmeasured.

**Validation evidence:** native synchronized-dictionary unit tests
cover narrow initial windows, old-identity backfill, new process
generations, eviction, stale/future cursor and OS GUID restart; JS
tests cover valid deltas, omitted acknowledgments, corrupted packets,
metadata pruning, PID reuse on a changed epoch, and TAC1 overflow
fallback. Full Rust library suite: 370 passed, zero failures, 34
ignored. Final frontend suite: **748 passed, zero failures,
3 skipped** (751 total); TypeScript and production
build passed. All three synthetic Chromium legacy-IPC viewports
passed; real read-only Windows WebView2 passed with 521 live process
rows, matched 31.5% total / 20.8% assigned / 10.7% unassigned CPU,
no PID 0, private memory, history/theme interactions and stopped
inactive polling.

Evidence: refreshed `artifacts/resource-composition-full-window/report.json`
and `artifacts/resource-composition-native/report.json`. No installed
executable, installer, production archive, registry or ETW session
was changed. Diagnostic artifacts are separate from TASK's installed
runtime and explicitly identify synthetic versus live sources.

## 19. Bounded rolling-churn and exact-generation Windows process-family census (2026-12-01)

The next evidence gap was **native/Chromium process-memory behavior** during
repeated process-generation churn. The earlier short tests measured the
renderer JavaScript heap and backing buffers, but not the TASK host's
private commit or the individual WebView2 subprocesses. The new
`pnpm test:composition:soak` performs a bounded additional workload
inside the same distinct, diagnostics-only executable (never Task.exe):

- The real native AttributionStore starts with 360 x 2,000 static
  synthetic samples. After the existing full-window regression, an
  idempotent diagnostic-only switch rotates the last 100 process
  generations of each subsequent sample, with unique exact birth tokens
  and source-qualified parent data. A bounded 1–12-frame batch command
  advances the source without modifying the production sampler. Repeated
  arming cannot recycle an existing PID/birth generation. Churn is
  artificially accelerated and **is not** a simulation of real 24h/72h
  elapsed capture time.
- `scripts/audit-composition-probe-memory.ps1` reuses the existing
  read-only `task-footprint-native.cs` Toolhelp32/GetProcessTimes/
  GetProcessMemoryInfo collector. It refuses any root other than the exact
  newly launched repository debug probe executable and checks original
  PID + 100ns process creation FILETIME on **every** sample. Recycled,
  denied, exited or orphaned descendants are excluded, never guessed
  from names. Role discovery uses Win32_Process command lines only
  **outside** the sample loop and only for observed candidate WebView2
  process IDs; role labels are accepted only after a cross-check against
  the exact native process birth (CIM microsecond rounding <10 ticks).
  Unknown subprocess roles remain explicit unknowns.
- The UI keeps polling through native ring eviction, then deactivates;
  diagnostics verify history byte budget, last source sequence,
  native-process census, no live-owner query after leaving Composition,
  renderer JS+backing release, and bounded diagnostic cleanup. The
  process-family observer is a separately owned, test-only PowerShell
  child, closed on failure. It never touches registry, IFEO, installed
  TASK, ETW, production archives or existing user profiles.

**First verified run, 2026-12-01 23:03:25–23:04:37 UTC:**
72 exact-generation native family samples over 71.008 seconds, at 1,000ms
cadence. The active synthetic phase advanced 288 source records from
sequence 374 through 661, creating 28,800 new process identities over
55.8 seconds of wall time. This corresponds to 259.2 seconds of
synthetic source chronology, **not** 259 seconds of real collection.
The native estimated retention grew from 17,916,080 bytes (360 frames,
2,000 identities) to **25,160,752 bytes (334 frames, 30,800
identities)**, remaining 5,072 bytes below the strict 24MiB ceiling
(25,165,824 bytes). Oldest/newest retained sequences were 328/661:
the shorter retained window is intentional budget eviction, **not**
a fabricated missing interval. All 2,000 source process rows were
observed at each captured generation. There were no WebView2 page
errors, PID/birth guard rejects, unknown WebView2 roles or abandoned
profiles. The sampled process family included one diagnostic native
host, one WebView2 renderer, one WebView2 GPU process, one browser
process, two utilities, crashpad and a console host.

| Measured process memory or behavior | Pre-churn inactive median | Active-churn median | Post-churn inactive median |
| --- | ---: | ---: | ---: |
| Exact descendant family private commit | 631.95 MiB | 669.04 MiB | 721.47 MiB |
| Family resident working sets (summed) | 602.63 MiB | 671.07 MiB | 707.56 MiB |
| Native diagnostic host private commit | 28.54 MiB | 35.25 MiB | 40.67 MiB |
| WebView2 renderer private commit | 221.34 MiB | 284.71 MiB | 316.04 MiB |
| WebView2 GPU-*process* private commit | 312.77 MiB | 279.40 MiB | 299.05 MiB |
| Native host handle count | 319 | 316 | 316 |
| Native host thread count | 33 | 31 | 31 |

Five pre-churn, 56 active-churn and eleven post-churn native samples
supported those phase medians. Whole-machine-normalized CPU use by
the diagnostic process family during deliberately accelerated churn
had p50 1.235%, p95 2.071%, maximum 4.04%. That includes actual
diagnostic fixture-generation work and Chromium, **not** ordinary
900ms acquisition overhead; it cannot qualify or refute the
<1% ordinary-sampling budget.

CDP *post-GC* renderer `usedSize + backingStorageSize` was 9.71MB
before this phase, reached 39.04MB with active churn and fell to
9.89MB after returning to Total, releasing 29.15MB of measured
frontend memory. Native/WebView2 **process-family private commit did
not immediately return to its preceding level**: post-churn median
exceeded pre-churn by ~89.52MiB, concentrated in the renderer and
native host rather than a monotonic growth of GPU-process private
commit. Such a short high-watermark run cannot distinguish an
allocator/cache plateau from a genuine long-duration process leak;
the measurement is left **open**, not declared fixed or leaked.
The GPU-process's Windows private/working set counters are **not
GPU VRAM, D3D resident allocations, compositor surfacing or GPU
device-memory telemetry**. A real source-qualified GPU-memory
measurement and controlled baseline/repeated-activation/long-idle
trends remain separate qualification gates.

**Reproducibility confirmation on the final code**, through the actual
`pnpm test:composition:soak` command, 2026-12-01
23:11:37–23:13:26 UTC: **PASS** after rebuilding the production frontend
and the isolated native executable. The second run again generated
288 churn samples/28,800 new generations, retained exactly 334 source
frames and 30,800 identities at 25,160,752 estimated native bytes,
verified a full-width source requery, and completed 72 process-family
samples over 71.005 seconds with **zero** identity rejects, unknown
WebView2 roles, page errors or profile-cleanup failures.
The JS+backing measured total was 9.70MB inactive before, 38.94MB
active, and 9.89MB inactive afterward. The exact process-family
private median was 628.01MiB before and 723.58MiB after;
renderer private commit was 219.66 → 315.39MiB, whereas GPU-process
private commit was 309.18 → 300.88MiB. The active-phase normalized
whole-machine CPU median was 1.171%, p95 1.823%, under the
artificially accelerated test workload. Native host handles were
318 before and 316 afterward.
Two separate runs thus found similar post-churn renderer private
high-watermarks, but **different within-active family trends**
(+44.30 versus +15.49MiB by the first/last ten active-sample medians).
That variance argues for a controlled repeated-activation/long-idle
baseline experiment before calling the residual a leak or an ordinary
sampling regression. The initial run and final reproduction used the
same numeric fixture/IPC behavior; an intervening hardening change
made churn rearming idempotent and prevents birth-token reuse even
after many waves. Its diagnostics-enabled Rust unit test passed.

Evidence:
`artifacts/resource-composition-soak/report.json`,
`artifacts/resource-composition-soak/process-family.json` and
`artifacts/resource-composition-soak/cpu-full-window.png`.
The read-only PowerShell classifier/self-test, final isolated
diagnostic build, TypeScript/Node syntax checks and production Vite
build passed. Frontend suite: 748 passed, 0 failed, 3 skipped.
Rust library suite with diagnostics: **371 passed, 0 failed,
34 ignored**. The separate final read-only live native WebView2
acceptance passed with 523 roster rows (matched CPU 16.4% total /
15.9% assigned / 0.5% unassigned) and confirmed that both synthetic
churn/fixture commands explicitly reject use in live mode. The code
intentionally keeps the normal full-window/live/legacy transport tests
separate and preserves their existing acceptance criteria. Only the
test-only native host, observer script, optional npm command and
documentation/evidence changed in this increment.

## 20. Matched no-churn controls, repeated activation, and extended Windows private-memory recovery (2026-12-01)

The short section 19 workload left a measured renderer private-commit
high-watermark whose cause remained ambiguous. Instead of assuming a
leak or immediately changing the production renderer, the dedicated
`pnpm test:composition:retention-cycles` diagnostic now compares
several **sequential phases within the same isolated Windows WebView2
runtime**, while the source qualifier and exact process birth remain
unchanged:

- Idle baseline, then two Composition activations with **no new source
  frames or process generations**, separated by inactive recovery periods.
  The test asserts that native source retention is unchanged in controls,
  attribution polling resumes only when active, and stops on every
  return to Total.
- Two further active Composition periods with **180 synthetic
  2,000-process frames each**, rotating 100 exact generations per frame
  (36,000 newly generated native source identities in total). Both
  waves require the latest actual source observation to appear in the
  production chart, and repeatedly check the strict native 24MiB
  retention budget.
- An intermediate inactive period of 26 seconds and a final inactive
  recovery period of **66 seconds**, with post-GC renderer
  `usedSize + backingStorageSize` recorded every ten seconds. A
  separately owned read-only Win32 process-family observer captures
  CPU, native host handles/threads and per-process private/working
  memory at one-second cadence across all phases. Each member is
  keyed by exact PID + creation FILETIME; any unknown WebView2 role
  remains unknown rather than being counted as GPU or renderer.

**Verified first complete run, 2026-12-01
23:42:45–23:47:21 UTC:** the isolated executable matched the current
frontend build, and the diagnostic passed. All 235 native family
samples were collected over 234.001s, with zero identity/ancestry
rejections. The final native ring retained 316 frames/33,500
identities at **25,090,948 estimated bytes**, below the 25,165,824
byte cap. The test profile was removed; no uncaught WebView2 errors
or inactive attribution polling were observed.

| Process-family phase median | Initial inactive | After 2 no-churn activations, inactive | After 2 churn waves, 66s inactive |
| --- | ---: | ---: | ---: |
| All exact process-family private commit | 617.18 MiB | 642.63 MiB | 653.69 MiB |
| WebView2 renderer private commit | 216.77 MiB | 246.15 MiB | 249.13 MiB |
| Native diagnostic host private commit | 28.69 MiB | 29.40 MiB | 37.30 MiB |
| WebView2 GPU-*process* private commit | 302.05 MiB | 300.93 MiB | 299.79 MiB |
| Native host handles | 319 | 316 | 312 |

The matched **no-churn** activations alone accounted for ~29.38 MiB
of the renderer's eventual ~32.35 MiB inactive private-commit rise.
After the additional 36,000 process generations, the long-idle renderer
median was just **2.98 MiB** above the preceding no-churn control.
The native host retained an additional **7.90 MiB** versus that
control. Thus the previous hypothesis of endlessly accumulating
renderer attribution arrays is not supported by this observation,
though neither a 24/72-hour leak nor Chromium allocator behavior has
been established. During the 66s final idle, the first versus last
twelve native samples showed median changes of **+0.82 MiB renderer,
+1.83 MiB family, 0.00 MiB host**; handle count remained 312.
This is a near-plateau over one short idle, **not** a zero-growth
guarantee.

The post-GC JavaScript heap + backing measurement was **9,671,117 B**
initially, **38,739,999 B** in the second active churn wave, and
**10,044,835 B** after deactivation and extended idle. These
figures exclude Win32 native allocator accounting and GPU device
memory, which are reported separately. Native family CPU during the
two deliberately accelerated waves had measured p95 values of
1.918% and 2.643% of logical-machine capacity. This workload is not
an unbiased test of the proposed <1% *ordinary* sampler overhead.

One short-lived msedgewebview2.exe process was seen for a **single
native sample** (58.68MiB private commit), but exited before its
exact-birth-qualified command-line role could be established.
Its bytes remain included in family totals but **excluded from all
role-specific GPU/renderer estimates**. This is a source-qualification
limit, not a reason to guess the process category. The GPU-*process*
private counters throughout this section are **not GPU VRAM or
compositor allocation measurements**.

**Engineering decision:** Preserve the bounded TAC2/ring/history
implementation; there is no source-proven accumulating frontend
retention defect requiring a speculative production fix. Keep the
installed-app and real GPU-device-memory qualifications, controlled
long-duration baseline, disk/network source gates and explicit
release authorization OPEN. The experiment cannot determine whether
Chromium high-watermark memory is reusable or eventually decommitted.

Evidence:
`artifacts/resource-composition-retention-cycles/report.json`,
`artifacts/resource-composition-retention-cycles/process-family.json`.
The test-only runner is
`scripts/composition-retention-cycles.mjs`, invoked through the
existing identity-verified diagnostic WebView2 host with the explicit
`--full-window --retention-cycles` flags. Three offline tests also
guard exact PID+FILETIME role resolution, process-family byte
reconciliation and unknown-versus-zero role semantics. The
experiment made no installer, production app/profile, archive,
registry, IFEO, ETW or privileged collector changes.

**Final test results after adding the offline role/byte guards:**
the three targeted tests passed; the complete frontend/Node suite
reported **751 passed, 0 failed, 3 skipped (754 total)**.
`pnpm exec tsc --noEmit` passed. The full production frontend build
and diagnostics-only native build succeeded within the actual
`test:composition:retention-cycles` invocation. No Rust source was
modified during this follow-up; the preceding diagnostics-enabled
Rust suite remained **371 passed, 0 failed, 34 ignored**. The
role-specific summary also preserves the one transient unknown
WebView2 process rather than converting its memory to a measured GPU
or renderer role.

**Remaining release gates:** Review native sampler ownership; Performance renderer; Flight Recorder/archive integration; release readiness ownership. Independently validate installed-app and sustained WebView2/GPU performance, capture-time app ownership, ETW source and device scope, long-run memory/CPU budgets and permission/session-lifetime behavior. Documented test results represent only the specific modules and dates stated; they do not imply release sign-off.

## 21. Ordinary native sampling overhead and matched Total/Composition controls (2026-12-01)

**Scope and acquisition:** `pnpm test:composition:normal-sampling`
rebuilt production frontend assets and the distinct diagnostics-only
`task-composition-probe.exe`, then launched a fresh, isolated WebView2
profile with the **real read-only Windows Monitor**, without archive,
ETW, production TASK launch, synthetic process fixtures or process
control. Its native monitor remained enabled throughout every phase,
so this is **not** a sampler-on versus sampler-off experiment.
A separate test-owned Win32 observer took 132 exact-generation
process-family samples at one-second intervals on a 24-logical-CPU
Windows host. In each of two Total controls and two Composition
activations, the test excluded transition/backfill time and then
observed 23 seconds at normal native cadence. Each of the four windows
produced 22 qualified per-process CPU intervals, with zero PID/birth
rejections, zero unresolved subprocess roles and no source-family
CPU reconciliation mismatch beyond 0.001 percentage points.

The diagnostic-only `composition_probe_sampler_tick` IPC reads
published `Monitor::snapshot_since` metadata (sequence, native
sampler tick wall duration, process count, cadence and CPU provenance)
without a second process enumeration or transferring a full roster.
The read-only Win32 family observer now includes per-member
`GetProcessTimes` CPU100ns as **lossless decimal strings**.
The analysis joins consecutive samples by exact PID + creation
FILETIME and normalizes the nonnegative differences to *whole-machine*
logical CPU capacity. Missing generation baselines are reported as
incomplete, **never counted as a measured zero**. Unknown WebView2
roles are never assigned to renderer or GPU. The family summed
CPU measure independently reconciles with the native Win32 observer.

| Phase, 23s measured | Total A | Composition A | Composition B | Total B |
| --- | ---: | ---: | ---: | ---: |
| Real sampler process-count median | 535 | 524 | 525 | 525 |
| Real sampler tick duration median / p95 (ms) | 13 / 19 | 14 / 17 | 14 / 18 | 13 / 14 |
| Diagnostic host process CPU median / p95 (% machine) | 0.130 / 0.260 | 0.194 / 0.260 | 0.130 / 0.324 | 0.130 / 0.196 |
| WebView2 renderer process CPU median / p95 (% machine) | 0.132 / 0.329 | 0.194 / 0.456 | 0.259 / 0.389 | 0.132 / 0.260 |
| WebView2 GPU-*process* CPU median / p95 (% machine) | 0.196 / 0.388 | 0.259 / 0.329 | 0.259 / 0.326 | 0.196 / 0.329 |
| Whole diagnostic WebView2 family CPU median / p95 (% machine) | 0.577 / 0.784 | 0.712 / 0.843 | 0.649 / 0.923 | 0.524 / 0.725 |
| Native Composition history IPC calls during phase | 0 | 15 | 16 | 0 |

The **native host's entire measured process CPU** was below 1%
whole-machine capacity even at phase p95 (largest: 0.324%).
Because it includes unrelated native-host work, this is a conservative
short-run ceiling on the sampler's CPU contribution, **not a measured
isolated sampler cost**. WebView2-family CPU occasionally exceeded 1%
in individual active samples (max 1.052% and 1.231%); no 24/72-hour
budget acceptance is claimed. Native tick wall duration is not
thread CPU time, and this observational ABBA comparison cannot
exclude external workload, Chromium scheduling, warm caches or
time-order effects. The observer itself runs outside the diagnostic
process family; there was no randomized cross-machine control.

The native renderer **private-commit** median was 79.695 MiB in the
first inactive control and 102.168 MiB in the final inactive control
after two activations (+22.473 MiB). The diagnostic host rose from
14.840 to 16.520 MiB and the GPU-*process* from 274.426 to
279.328 MiB over those controls. These are Win32 process memory
counters, **not GPU device VRAM**, and neither this short run
nor a private-commit high-watermark proves accumulating allocations.
Section 20 independently verifies post-GC JavaScript history release.

**Reproducibility:** The completed workflow returned success,
cleaned its unique test profile, and produced
`artifacts/resource-composition-normal-sampling/report.json` and
`artifacts/resource-composition-normal-sampling/process-family.json`.
Seven targeted Node regressions and the role/birth PowerShell
self-test passed. In particular, recycled PID CPU is never joined
to its former generation, a new process with no prior baseline
remains incomplete, and unexpected CPU accounting fails closed.
The probe remains a diagnostics-only target; no installed TASK
executable, production archive/profile, registry, IFEO, ETW
session, release artifact or privileged collector was modified.

**Decision:** Retain the existing shared native sampler and bounded
Composition representation. This specific workload does not
justify speculative CPU or retention rewrites. Before release, test
installed WebView2 under diverse process counts, idle/saturation and
long-duration 24/72-hour stability, independently qualify GPU device
memory, actual app ownership and disk/network ETW provenance, and
obtain explicit release-owner sign-off. The proposed <1% incremental
attribution target is not certified by host-total measurements alone.

**Post-run regression validation:** The full frontend/Node suite passed
**755 tests, 0 failures, 3 skipped (758 total)**. TypeScript
`pnpm exec tsc --noEmit` passed. The diagnostics-enabled Rust
library suite passed **371 tests, 0 failures, 34 ignored**. The
production frontend and diagnostics-only Rust build passed in the
same end-to-end command that produced the Windows evidence.
`rustfmt --edition 2024 --check src-tauri/src/composition_webview_probe.rs`
passed. The repository-wide `cargo fmt -- --check` did not pass;
its reported formatting differences include unrelated
`process_wait_chain.rs`. No bulk format rewrite was performed.

## 22. Isolated WDDM GPU process-memory qualification (2026-12-01)

**Purpose.** Sections 19-21 measured WebView2 GPU-*process* private commit,
not real graphics allocation counters. The test-only
pnpm test:composition:gpu-memory workflow now collects Windows perflib
GPU Process Memory Dedicated Usage / Shared Usage for the isolated
diagnostic WebView2 family. It rebuilds the production frontend and
identity-checked diagnostics-only task-composition-probe.exe, with its
own disposable profile, and does not launch the installed TASK app.

**Source and safety.** An explicit -GpuMemoryCounters switch extends
the existing read-only Win32 process-family observer, avoiding another
native production collector. GPU counters are polled at most once every
two seconds, and only records belonging to native-observed diagnostic
family PIDs are retained. Each PID is independently checked against
its native process creation FILETIME before associating counter values.
Perflib's PID-only instances must never inherit a recycled process's
identity. Adapter LUID/physical-index qualifiers remain separate;
invalid/incomplete/duplicated values are not converted to zero.
No other processes' GPU counter values are persisted.

**Completed run.** The full workflow rebuilt frontend and diagnostic Rust
targets, then acquired 132 exact-generation Win32 family samples during
two Total controls and two Composition windows. All four 23-second
windows had 12 qualified GPU observations (48 total). Reported GPU
counter failures: **0 unavailable polls, 0 missing-family polls, 0
incomplete cells, 0 counter requalification failures and 0 unknown GPU
role cells**. Native process birth sampling had 0 rejections. The
separate process-role census included one short-lived WebView2
unknown-role entry, which was not assigned to the renderer or GPU role.

| Measured phase | Total A | Composition A | Composition B | Total B |
| --- | ---: | ---: | ---: | ---: |
| Qualified WDDM polls | 12 | 12 | 12 | 12 |
| GPU subprocess WDDM Dedicated Usage p50 (MiB) | 195.934 | 195.059 | 191.270 | 194.578 |
| GPU subprocess WDDM Shared Usage p50 (MiB) | 3.426 | 2.691 | 2.879 | 3.457 |
| Renderer Win32 private-commit p50 (MiB; different source) | 80.055 | 90.172 | 103.094 | 102.402 |

Every qualified graphics counter in this run belonged to the verified
WebView2 GPU-process role on instance
0x00000000_0x00012441/phys_0. Absence of a separate renderer or
host GPU counter is **not a measured zero**. Dedicated Usage did not
grow monotonically through this short activation sequence. This
does not establish a memory plateau, causality, device-wide GPU
cost or installed-app behavior.

**Interpretation boundary.** These are per-process WDDM allocation
usage counters, not physical-VRAM residency, verified total adapter
consumption, or compositor/GPU presentation time. Cross-process
shared allocations can cause double counting when process values
are summed; the report expressly names its arithmetic sum
reportedProcessAllocationSubtotalMiB, not physical allocated bytes.
No physical GPU naming from LUID, D3DKMT budget/segment checks,
independent adapter residency or hardware counter cross-validation
was performed. Microsoft source:
https://devblogs.microsoft.com/directx/gpus-in-the-task-manager/
Performance counters are suited to diagnostics, not high-frequency
profiling:
https://learn.microsoft.com/en-us/windows/win32/perfctrs/about-performance-counters

**Evidence and validation.** Reproduce with
pnpm test:composition:gpu-memory. Evidence files:
artifacts/resource-composition-gpu-memory/report.json and
artifacts/resource-composition-gpu-memory/process-family.json.
The diagnostic collector is scripts/audit-composition-probe-memory.ps1;
its bounded phase analysis is scripts/composition-gpu-memory.mjs.
Its source parser self-test and 14 targeted JavaScript regressions
passed, including generation reuse, unknown source values, invalid
metrics, duplicate instances and adapter separation. The production
frontend and diagnostics-only Rust executable built and the isolated
test profile was cleaned. Post-run validation: full frontend/Node suite 762 passed, 0 failed,
3 skipped (765 total). TypeScript pnpm exec tsc --noEmit passed.
The diagnostics-only Rust executable rebuilt successfully; no Rust
source change was required for the opt-in WDDM observer.

**Engineering decision.** Preserve existing TAC2/ring/source and
Composition UI. This test supplies real Windows GPU-process allocation
measurements but **does not close** the physical GPU device-memory
qualification or the 24/72-hour stability gate. Adapter memory
residency, verified LUID/device mapping, installed-app testing,
capture-time Windows application membership, ETW disk/network source
qualification and release authorization remain OPEN. No installer,
production archive, production TASK executable/profile, registry, IFEO,
ETW session or privileged collector was modified.



## 23. Bookended DXGI adapter-LUID identity qualification (2026-12-01)

**Purpose and scope.** Section 22's WDDM GPU Process Memory readings
contained adapter LUIDs but had no independently verified hardware-adapter
identity. The opt-in `pnpm test:composition:gpu-adapter-map` workflow now
rebuilds the existing production frontend and diagnostics-only Rust probe
and runs the same real native monitor / WebView2 Total–Composition controls
with one **read-only DXGI 1.1 census before** the measured phases and a
second **after** the measured phases. This is a *test-only* extension:
there is no new production collector, IPC command, renderer feature,
archive writing, ETW session, registry edit, installation or elevation.

`scripts/composition-dxgi-adapters.ps1` enumerates
`IDXGIFactory1::EnumAdapters1` and `IDXGIAdapter1::GetDesc1` through
bounded, explicitly released COM interfaces. The source returns each
`DXGI_ADAPTER_DESC1.AdapterLuid` as the exact unsigned high/low 32-bit
hexadecimal pair, a unique ordinal, vendor/device identifiers, adapter
flags and **advertised memory capacities as lossless decimal u64 strings**.
No graphics device or GPU workload is created; no process is controlled.
The source rejects duplicate LUIDs, a non-64-bit host and abnormal
enumeration. The adapter's description alone is **never** a join key.

`scripts/composition-gpu-adapter-mapping.mjs` independently validates
the two source schemas, timestamps, exact 64-bit capacity strings,
LUID format, unique sequential DXGI ordinals, stable adapter identity
and advertised capacity across both bookends. It then requires every
observed WDDM per-counter adapter LUID to match an independently enumerated
DXGI adapter. The initial DXGI census must precede every qualified
WDDM phase; the final census must follow them. Missing/duplicate,
changed, malformed or temporally unbracketed identities reject
qualification instead of guessing from vendor/model names. The
WDDM `phys_N` qualifier remains a *counter instance qualifier*; it
is **not** certified as a DXGI enumeration index, physical node number
or GPU video-memory residency measurement. The previous observer's
exact PID + creation-FILETIME guard still separately qualifies *process*
identity for every GPU memory counter.

**Observed live Windows run (2026-12-01, CST):** The rebuilt isolated
diagnostic host completed, with 132 one-second Windows process-family
samples, 47 exact-generation GPU allocation observations across
four measured phases, zero process-identity sampling rejections and zero
unqualified WebView2 roles. Two independent DXGI adapter censuses
matched in identity and capacity across the experiment. Three DXGI
adapters were independently identified:

| DXGI ordinal | Exact adapter LUID | DXGI adapter description | Advertised dedicated video capacity |
| --- | --- | --- | ---: |
| 0 | `0x00000000_0x00012441` | NVIDIA GeForce RTX 2060 | 6,244,270,080 bytes |
| 1 | `0x00000000_0x0001c475` | NVIDIA GeForce RTX 2060 | 6,244,270,080 bytes |
| 2 | `0x00000000_0x0001340a` | Microsoft Basic Render Driver | 0 bytes |

The 47 qualified observed WDDM process-memory readings were all on
`0x00000000_0x00012441/phys_0`, now joined to **DXGI ordinal 0** by
its *exact LUID*. The second RTX 2060 remains a separate DXGI adapter;
absence of counters for it is **unmeasured**, not zero GPU usage.
The WebView2 GPU-process WDDM Dedicated Usage p50 across Total A,
Composition A, Composition B and Total B was **193.008, 184.574,
201.699 and 193.957 MiB**, respectively (11, 12, 12 and 12 polls).
There is no monotonic rise across this short sequence. No evidence
here establishes physical VRAM residency, system-wide physical-adapter
allocations, rendering GPU cost or long-term stability.

**Reproduction and evidence.** Run
`pnpm test:composition:gpu-adapter-map` and inspect
`artifacts/resource-composition-gpu-adapter-map/report.json`,
`process-family.json`, `dxgi-before.json` and `dxgi-after.json`.
The user-independent offline tests in
`tests/resource-composition-gpu-adapter-mapping.test.mjs`
cover exact joins for same-model GPUs, unknown LUID rejection,
duplicate/changed adapter rejection, bracketing, exact u64 values,
unmeasured adapters, and refusal to equate `phys_N` with DXGI ordinal.
The new tests and the preceding GPU-memory tests passed **16/16**;
the PowerShell source's LUID-format self-test passed. The production frontend build and diagnostics-only Rust build passed;
the live workflow returned `passed: true`, cleaned its unique test
profile and left no diagnostic-host processes. Post-run full
frontend/Node validation passed **771 tests, 0 failures, 3 skipped
(774 total)**, and `pnpm exec tsc --noEmit` passed. The exact
validation logs are `artifacts/resource-composition-gpu-adapter-map/frontend-tests.log`
and `typescript.log`. Existing Rust library regressions are not
claimed as newly executed during this script-only follow-up.

**Engineering decision.** The device-identity correlation gap for the
diagnostic *WDDM per-process allocation* source is narrowed. Preserve
existing production TAC2 history, bounded sampler and UI behavior;
do not enable a production GPU source on this diagnostic alone.
Independent physical VRAM residency and per-node topology, installed
app qualification, 24/72-hour stability, capture-time Windows app
membership, disk/network ETW provider/device proof and explicit release
authorization remain OPEN. The experiment made no installed TASK,
installer, production profile, privileged collector or registry changes.

Windows API reference:
https://learn.microsoft.com/en-us/windows/win32/api/dxgi/ns-dxgi-dxgi_adapter_desc1
and https://learn.microsoft.com/en-us/windows/win32/api/dxgi/nf-dxgi-idxgifactory1-enumadapters1.

## 24. Isolated WDDM GPU-engine execution diagnostics (2026-12-01)

**Goal and permission boundary.** GPU-*process* Win32 private commit and
WDDM GPU Process Memory Dedicated/Shared Usage (Sections 19-23) do
not measure how much GPU work Composition schedules. The new opt-in
`pnpm test:composition:gpu-engines` acceptance workflow now measures
WDDM **GPU Engine / Utilization Percentage** for the exact test-owned
Windows WebView2 process family. It rebuilds the production React frontend
and diagnostics-only Rust executable, uses a new disposable diagnostic
profile, exercises real Windows Monitor + WebView2 CPU Total/Composition
controls, and takes before/after read-only DXGI adapter censuses. It
does not launch installed TASK, enable ETW, or change the production
sampler, archive, registry, IFEO, installation or release artifacts.

**Source meaning and process safety.** Each WDDM counter instance
identifies a PID, adapter LUID, `phys_N` qualifier, engine index
and engine type. Its cooked utilization percentage describes activity
at that **particular per-process GPU engine instance**, not additive
GPU capacity, physical memory residency, compositor frame presentation
or direct rendering latency. The parser validates finite 0-100%
values, exact LUID format, index and engine-type syntax. Each
counter PID is independently requalified against the same native
exact-creation FILETIME observed in the diagnostic process family:
PID alone never authorizes an association. Unknown and transient
WebView2 roles are kept separate. Distinct engine counters, parallel
engines, distinct GPUs and absent counters are not silently merged or
converted to zero. The analysis reports the maximum measured
*per-process engine* utilization per role/adapter in each poll, never
a sum of the percentages. The exact WDDM LUID must independently join
the stable bookended `IDXGIAdapter1::GetDesc1` adapter identity;
`phys_N` is **not** asserted to be a DXGI ordinal or hardware node.

**Acquisition architecture after controlled red/green failures.**
The first diagnostic run discovered that a UI control could be named
`total-control-a` without first positively establishing Total
selection: 14 unexpected Composition IPC calls invalidated it. The
harness now explicitly sets Total before every control, verifies
`aria-pressed`/canvas visibility both before and after phase
acquisition, and refuses changes that contaminate a control. A
second run queried all ~997 machine GPU Engine counter instances
inside the *same* one-second CPU-family observer, stretching 132
observations over **353.844s** and producing **33 gaps longer than
5 seconds**. This evidence was rejected. Filtering the WDDM path
enumeration to the exact test-family PIDs reduced source load, but
a third run still produced two 60-80ms catch-up intervals whose
millisecond-rounded time source distorted CPU reconciliation.
The CPU analyzer now excludes sub-500ms catch-up intervals as
invalid coverage (it does **not** relax its reconciliation tolerance),
and the native observer carries six-decimal second timestamps.

**Final design:** The essential diagnostic **1Hz CPU observer always
runs without GPU Engine counters**. A separate, bounded test-only
PowerShell observer samples the same *verified diagnostic host* at
2-second cadence, querying GPU Engine counters on every fourth pass.
Its counter-path enumeration is filtered to those PIDs that belong to
the exact-birth-verified test family; numeric engine counters for
unrelated processes are no longer acquired. The separate observer
uses a file independent from the CPU observer and both are checked
for completion and matching host identity before their results are
joined by exact PID+FILETIME and source time. This adds **no new TASK
production observer/collector**; both diagnostic observers terminate
with the test. Regressions assert that the CPU observer command line
cannot accidentally enable the GPU Engine counters. The discarded
run outcomes are preserved as a bounded evidence ledger in
`artifacts/resource-composition-gpu-engines/rejected-runs.json`;
their overwritten raw reports are not represented as retained.

**Accepted live run:** `pnpm test:composition:gpu-engines` returned
`passed: true`. The final isolated WebView2 test had **132 exact
Win32 process-family samples** at 1-second cadence, **67 independent
GPU diagnostic-family samples** at 2-second cadence, and **17 measured
GPU Engine polls**, with no GPU counter availability failures in any
measured window, no duplicated engine cells, no unqualified GPU counter
births and zero rejected native process identities. One WebView2
process retained an unknown role; it was *not* attributed to GPU or
renderer without evidence. Each of the four 23-second measured windows
had **three** qualified GPU Engine polls. The exact WDDM adapter LUID
`0x00000000_0x00012441/phys_0` matched DXGI ordinal 0,
NVIDIA GeForce RTX 2060. The second same-model RTX 2060 was
not assigned these measurements. No process-engine counters for
renderer were observed (unknown source coverage, **not zero GPU use**).

| 23-second measured phase | Total A | Composition A | Composition B | Total B |
| --- | ---: | ---: | ---: | ---: |
| Qualified one-second exact-generation CPU intervals | 22 | 22 | 22 | 23 |
| Invalid CPU intervals in phase | 0 | 0 | 0 | 0 |
| Native sampler tick duration p95 (ms) | 16 | 18 | 22 | 19 |
| Native diagnostic host whole-machine CPU p95 (%) | 0.263 | 0.259 | 0.322 | 0.196 |
| Measured GPU Engine polls | 3 | 3 | 3 | 3 |
| GPU subprocess busiest per-process engine p50 (%) | 1.040 | 0.584 | 0.567 | 1.118 |

Only **three GPU measurements per phase** were obtained, so
their empirical p95/p99 are not credible sustained performance
qualification and their temporal coverage is sparse. This small
run does not show monotonic GPU-engine usage growth during
Composition, but it also does **not** prove a lack of GPU jank,
total adapter utilization, frame presentation latency or device
memory residency. Optional observer CPU overhead is outside the
measured diagnostic WebView2 process family, and phase comparisons
remain observational rather than randomized. The native host's
whole-process CPU cannot isolate incremental sampler CPU.

**Evidence and validation.** Reproduce using
`pnpm test:composition:gpu-engines`. The independently verified
report and sources are
`artifacts/resource-composition-gpu-engines/report.json`,
`process-family.json`, `gpu-engine-process-family.json`,
`dxgi-before.json` and `dxgi-after.json`. The full frontend/Node
suite passed **784 tests, 0 failures, 3 skipped (787 total)**.
TypeScript `pnpm exec tsc --noEmit` passed; the production
frontend and diagnostics-only Rust executable rebuilt and the
source's PowerShell role/birth parser self-test passed.
The 33 targeted CPU/GPU JavaScript tests passed. See
`frontend-tests.log`, `typescript.log`, and
`counter-selftest.log` in the same evidence directory. The
disposable test profile was cleaned and zero diagnostic-host
processes remained afterward. No Rust implementation code changed
in this increment; the existing Rust library test count is **not**
claimed as re-executed.

**Engineering decision:** Keep the existing production TAC2,
native monitor, bounded Composition history and renderer unchanged.
A defensible **opt-in per-process WDDM GPU-engine execution-cost
source** is now measurable in the diagnostic runtime. Genuine
WebView2 p95/p99 *presented frame time*, physical GPU residency,
sustained 24/72-hour stability, installed-app QA, certified
capture-time application ownership, verified disk/network provider
scopes and release authorization remain OPEN. An adapter's memory
capacity, a process allocation counter, a per-engine utilization
percentage and a frame-present measurement are distinct quantities.

Windows source references:
https://devblogs.microsoft.com/directx/gpus-in-the-task-manager/
and
https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.diagnostics/get-counter.

## 25. Real WebView2 compositor submit-to-presentation feedback (2026-12-01)

**Scope and measurement contract.** The previous GPU Engine and WDDM
memory diagnostics could not measure the time between compositor frame
submission and presentation feedback. The new opt-in
`pnpm test:composition:presentation` builds the production frontend and
isolated diagnostics-only Rust probe, then measures the actual Windows
WebView2 Chromium compositor in four matched test windows:
`total-control-a`, `composition-a`, `composition-b`, and
`total-control-b`. The test uses **240 CDP pointer moves across the
real TASK Canvas in each window**, an explicit selected-state check,
and independently confirms that native attribution is polled only
while Composition is active. It does not launch the installed app or
touch its profile, registry, IFEO, archive or live ETW sessions. No
production renderer or native sampler code changed in this increment.

**Rejected measurement and corrected source.** The first diagnostic
attempt enabled Chromium `cc,benchmark` tracing and looked for the
`FramePresented` marker, which the installed Edge 158 WebView2 build
did **not** emit. It was correctly rejected (not reported as 0 ms).
Independent source discovery showed a supported, more directly useful
`CompositorFrameReporter` span named
`SubmitCompositorFrameToPresentationCompositorFrame` under Chromium
`benchmark,viz` categories. Chromium documents this stage as the
duration from renderer compositor frame submission to display compositor
presentation feedback. Here the source emits asynchronous trace phase
`b` / `e` records, which **must be paired using their exact
`id2.local` or `id2.global` identity**, not by subtracting neighboring
trace events. The new pure validator rejects ambiguous overlapping
identities, malformed times, swapped source roles, missing
`b`/`e` records and incomplete source coverage. No JS
`requestAnimationFrame` timestamp, Canvas paint callback or WebView2
GPU-process Win32 private memory is misrepresented as presentation.

**Identity and privacy invariants.** The runner connects through a
loopback CDP endpoint belonging to the exact native diagnostic PID,
verifies its independent app identifier and built `index.html`
SHA-256, then uses the CDP browser's
`SystemInfo.getProcessInfo` for renderer/browser roles. A separate
read-only one-shot Windows `Get-Process` check validates image
`msedgewebview2.exe` and canonical process-creation FILETIME **before
and after each trace**. The accepted series must use one renderer
PID *and compositor thread* throughout, with identical birth FILETIME
in all four windows: a recycled PID may never join the distributions.
Trace streams are read with a **24 MiB returned-stream cap**;
the full trace (which could contain private metadata) is never
persisted, only bounded, source-specific event identities/timestamps,
compositor stage durations and safe trace-category/event-name counts.
The cap applies to returned bytes, **not** proof of a bounded Chromium
internal trace buffer. Every run creates and cleans its own disposable
WebView2 profile. All observed runs cleaned up fully and left zero
diagnostic host processes. Even the unsupported initial
`FramePresented` attempt retained its fail-closed status rather than
fabricating a frame-presentation measurement.

**Precisely what p95/p99 mean.** These are the p50, p95 and p99 of
**paired compositor frame submission-to-reported-presentation-feedback
durations** from one Chromium renderer's timeline. They are not
input-to-display latency, exact physical scanout/photons, active GPU
shader execution time, all scheduled frames, or proof of application-
only paint costs. The compositor can update surfaces independently of
the TASK chart, and the trace observer itself adds overhead. On some
platforms Chromium may estimate presentation timestamps. There is
still no independently validated video-memory residency or physical
monitor refresh/vblank provenance.

**Three accepted, independently restarted native WebView2 runs.**
Each run returned `passed:true`, with zero unmatched b/e events on
the selected stream and zero unqualified PID generations. Windows
Edge/Chromium 158, observed device-pixel ratio 1.5. Runs used
different new process generations and cannot merge their raw frame
series. Combined: **12 matched windows, 6,068 paired submission-to-
presentation spans**. Each measured window contained at least
333 qualified frames.

| Run | Metric | Total A | Composition A | Composition B | Total B |
| --- | --- | ---: | ---: | ---: | ---: |
| 1 | Frames | 350 | 620 | 666 | 394 |
| 1 | p95 (ms) | 16.449 | 15.821 | 28.459 | 16.476 |
| 1 | p99 (ms) | 16.548 | 16.011 | 31.856 | 17.856 |
| 2 | Frames | 333 | 698 | 658 | 382 |
| 2 | p95 (ms) | 16.373 | 16.272 | 15.454 | 16.362 |
| 2 | p99 (ms) | 31.816 | 18.382 | 16.512 | 17.119 |
| 3 | Frames | 375 | 623 | 631 | 338 |
| 3 | p95 (ms) | 49.561 | 27.955 | 15.656 | 15.836 |
| 3 | p99 (ms) | 74.996 | 31.957 | 19.119 | 16.254 |

**Tail interpretation.** The first run had **40 Composition B
presentations over 25 ms**, concentrated in the final quarter of that
window; the second had **no Composition frames above 25 ms**;
the third recorded **150 Total A and 37 Composition A frames over
25 ms**, mostly in the earlier portions of those windows, while
Composition B returned near its normal p95. The p95/p99 spikes are
real *reported* compositor timing samples but do not consistently
follow Composition activation. This source evidence does **not**
justify claiming a persistent incremental Composition renderer
regression, attributing delay to TASK, or making a speculative
production Canvas/sampler rewrite. It also does **not** certify that
the original p95 16.7ms *interaction/frame* target is met: that budget
requires a separately defined and measured interaction-to-visible-
frame contract plus controlled reference-system conditions.

**Reproducibility and regression evidence.** Re-run
`pnpm test:composition:presentation`, which builds Vite and Rust
diagnostics before acquiring real WebView2 feedback. The latest
`artifacts/resource-composition-presentation/report.json` and four
`trace-*.json` files are the latest accepted run; preserved `run-01/`,
`run-02/` and `run-03/` directories hold all three independent
accepted evidence sets so subsequent reruns cannot erase them. Run
`node scripts/summarize-composition-presentation.mjs` to validate
all three reports and regenerate `qualification-summary.json`,
including the actual quantiles, high-tail frame counts and location
within each phase. This independent comparison also replays each saved
window's before/after Windows FILETIME identity evidence: **all three
runs independently requalified one exact renderer generation throughout
their four stages**. Earlier reports remain immutable and are not
silently upgraded; the derived qualification summary records this
validation separately. Pure source regressions in
`tests/resource-composition-submit-presentation.test.mjs` verify
correct nested asynchronous pairing, recycled-PID/source rejection,
unknown coverage, timestamp/quantile integrity, upper tails, and
exact FILETIME across windows; comparison regressions in
`tests/resource-composition-presentation-comparison.test.mjs`
enforce stage alignment, unchanged renderer stream and source
quantiles. The final full validation passed:
`pnpm test`: **801 passed, 0 failed, 3 skipped** (804 total),
including the new parser/comparison regressions;
`pnpm exec tsc --noEmit`: passed;
`cargo test --offline --jobs 1 --manifest-path src-tauri/Cargo.toml
--features diagnostics --lib`: **371 passed, 0 failed,
34 ignored**; and the end-to-end native workflow passed.
The independently executed 17 new focused parser/comparator tests passed.
Validation logs are in the same artifact directory. The full suite,
TypeScript check and three-run evidence comparator were re-executed
after the final regression-test additions, all without failures.

**Decision / unclosed gates.** Preserve production
TAC2, native sampler, Canvas implementation and existing archive.
The targeted **real Windows WebView2 compositor submit-to-feedback
measurement increment is implemented and repeatable**. The full
installed-app release budget, true input-to-visible-frame p95/p99
under reference-system load, actual GPU residency, other DPI
settings, high-process-count live interactivity, 24/72-hour stability,
certified application grouping, disk/network provider qualification,
and separate release authorization remain OPEN.

Primary source references:
[Chromium Life of a Frame](https://chromium.googlesource.com/chromium/src.git/+/refs/heads/main/docs/life_of_a_frame.md)
and [Chromium compositor latency metric description](https://chromium.googlesource.com/chromium/src/+/refs/heads/main/base/tracing/stdlib/chrome/event_latency_description.sql).

## 26. Chromium EventLatency input to actual compositor feedback (2026-12-01)

**Unfinished gate addressed.** Section 25 measured *compositor frame
submission -> presentation feedback*, not whether a user input caused
the displayed frame. This opt-in increment adds
`pnpm test:composition:input-latency` using the existing diagnostics-
only Tauri/Rust host and production React frontend. The live source
is Chromium's `EventLatency` track in the test-owned Windows Edge
158 WebView2 renderer, captured from the CDP
`benchmark,viz,input,input.scrolling,latencyInfo` categories.
It exercises 240 real CDP-injected pointer moves over the displayed
TASK Canvas in each of four explicitly selected Total/Composition
windows, without modifying the production chart, history or sampler.
No installed TASK executable, real user profile, application archive,
privileged ETW provider, registry or installer is touched.

**Why event-identity correlation matters.** Chromium emits the
`EventLatency` source with `MOUSE_MOVED_EVENT` metadata and
nestable asynchronous begin/end records. Some input roots end at
`RendererMainFinishedToTermination` (input handled, no proven
presented frame) or lack an associated frame-feedback stage.
Such events are **not 0-ms visual frames**. The new
`scripts/composition-event-to-presentation.mjs` parser requires
the input event's exact renderer PID, thread ID and asynchronous
`id2.local`/`id2.global` identity; for a **presented** event
it must contain a properly paired, nested
`SubmitCompositorFrameToPresentationCompositorFrame` (or qualified
display-tree equivalent) stage. The frame-feedback stage end must
agree with the parent EventLatency termination, and nested stage
boundaries must be ordered. The same asynchronous identifier may
be reused *serially*, but overlapping reuse, malformed timestamps,
unknown process owners, contradictory termination/presentation,
negative durations and source-identity changes are rejected.

The browser source's EventLatency metadata is only accepted for
`MOUSE_MOVED_EVENT`; click, scroll or keyboard events cannot silently
enter the same distribution. Source data is stored only as
whitelisted event names, exact-generation process identities and
numeric monotonic microsecond timestamps: no screenshot, pixels,
web URLs, pointer coordinates or full Chromium trace payload is
persisted. CDP trace streams have the same 24-MiB returned-stream
limit as Section 25. Before and after each window, an independent
read-only Windows exact-creation FILETIME census validates the
same test-owned renderer process, and the selected input thread
must remain the same across both active Composition phases.

**A control comparison that must fail closed.** The first exploratory
ABBA run attempted to require 60 input-caused presentation spans
from the *same renderer thread* in Total A, Composition A,
Composition B and Total B. It correctly failed. Total's
pointer events largely ran on a **different renderer thread**
and terminated without associated frame feedback. The original
`passed:false` report and four sanitized `trace-*.json` files
are retained intact under
`artifacts/resource-composition-input-latency/rejected-four-way/`.
This is a real source-coverage distinction, not an implementation
reason to count missing events as fast frames.

The corrected source qualification still runs all four windows:
it requires at least **60 event-associated compositor presentations
on one exact renderer PID/thread in each active Composition phase**,
explicitly verifies the Total/Composition control state and native
attribution-call differences, and preserves all source disposition
counts. It separately exposes
`matchedControlPresentationSourceQualified:false` and
`matchedControlEffectQualified:false`. Where a Total window lacks
sufficient feedback, its input-to-visual p50/p95/p99 are **NULL**,
never zero, and **no Total-vs-Composition causal latency delta is
calculated**. A successful diagnostic source measurement is *not*
a passed application interaction performance or release gate.

**Two fully accepted, independently restarted real Windows runs.**
Both `pnpm test:composition:input-latency` runs completed with
`passed:true`, positive exact application/frontend identity, unique
disposable profile cleanup and zero remaining diagnostic-host
processes. The four phases per run used the same exact renderer
generation. Across both runs, the source recorded **957
Composition mouse events with 957 nested, identity-qualified
compositor presentation-feedback stages**; not a single missing
feedback event was turned into a zero latency observation.

| Run | Phase | Input events | Presented | Input -> feedback p50 | p95 | p99 |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| 1 | Total A | 240 | 1 | unavailable | unavailable | unavailable |
| 1 | Composition A | 239 | 239 | 21.114 ms | 30.865 ms | 32.875 ms |
| 1 | Composition B | 239 | 239 | 20.770 ms | 31.961 ms | 37.290 ms |
| 1 | Total B | 240 | 2 | unavailable | unavailable | unavailable |
| 2 | Total A | 240 | 3 | unavailable | unavailable | unavailable |
| 2 | Composition A | 239 | 239 | 21.198 ms | 35.013 ms | 47.053 ms |
| 2 | Composition B | 240 | 240 | 21.002 ms | 32.727 ms | 46.667 ms |
| 2 | Total B | 240 | 1 | unavailable | unavailable | unavailable |

**An exact boundary-level decomposition (second run).**
For each presented input, the same renderer-thread asynchronous
identity provides the input-generated timestamp, start of its
compositor-frame submission stage, end of that presentation-feedback
stage and the parent EventLatency termination. These timestamp
boundaries must reconcile within 0.003 ms. Thus, the
`input -> submission` and `submission -> feedback` intervals
are measured on the **same event**, rather than subtracting
percentiles from unrelated independent streams:

| Active phase | Input -> submit p95 | Submit -> feedback p95 | Entire event -> feedback p95 |
| --- | ---: | ---: | ---: |
| Composition A | 19.924 ms | 15.989 ms | 35.013 ms |
| Composition B | 20.862 ms | 13.857 ms | 32.727 ms |

**Do not add those p95 values**: their 95th-percentile samples need
not occur on the same event. The earlier accepted Run 1 saved
complete per-event end-to-end latencies but preceded the optional
boundary decomposition; that stage breakdown is **unavailable**
for Run 1, not imputed. The visible result is that the provisional
16.7-ms interaction p95 target is **not met** by this injected-input
EventLatency-to-feedback source on either active phase in either
run. That alone does *not* imply a TASK-specific renderer bug or
a verified physical input-to-pixel regression: the time includes
browser input dispatch, compositor scheduling, frame submission,
swap and presentation feedback, and depends on monitor refresh,
system load and Chromium tracer overhead.

**Reproducibility, strict evidence and limits.**
`scripts/composition-webview2-presentation.mjs` now exposes
a separate opt-in input-source acquisition path. The existing
`--presentation` path retains its independent Section 25
frame-submission test behavior. The pure
`tests/resource-composition-event-to-presentation.test.mjs`
covers exact asynchronous/creation identity, terminated and unknown
input states, true nested presentation, invalid cross-thread pooling,
stage boundary reconciliation, percentiles and missing-control
nulls. The independent
`scripts/summarize-composition-input-latency.mjs`
replays the two immutable accepted evidence sets from
`run-01/` and `run-02/`, rechecks exact Windows renderer
births, all per-event timestamps and percentiles, control
source-state truth, and (where available) the submitted-frame
boundary decomposition. Its regression tests are in
`tests/resource-composition-input-latency-comparison.test.mjs`.
Reproduce the native test with
`pnpm test:composition:input-latency`; compare the two preserved
runs with `node scripts/summarize-composition-input-latency.mjs`.
The derived `qualification-summary.json` has the two-run source
comparison. **Do not confuse the preserved rejected four-way
comparator with accepted source-qualified Composition-only runs.**

**Final validation after all code and regression edits.**
`pnpm test` passed **822 tests, 0 failures, 3 skipped**
(825 total). `pnpm exec tsc --noEmit` passed with no
diagnostics. The live `pnpm test:composition:input-latency`
workflow rebuilt the production Vite frontend and the
diagnostics-only Rust executable before both accepted Windows
WebView2 runs. The separate Rust library test command
`cargo test --offline --jobs 1 --manifest-path src-tauri/Cargo.toml
--features diagnostics --lib` passed **371 tests, 0 failures,
34 ignored**. The independent two-run source comparator returned
957 exact matched Composition event-to-feedback observations.
Saved logs: `artifacts/resource-composition-input-latency/frontend-tests.log`,
`typescript.log`, `rust-tests.log` and `reconciliation.log`.
Final read-only process inspection found **zero
task-composition-probe.exe processes**. The disposable WebView2
profiles were cleaned by the accepted runs.

**Engineering decision.** The next distinct original-goal gap
is now narrowed from generic compositor presentation timing to
**event-caused, nested compositor presentation feedback for
Composition mouse movement**. The source's p95 exceeds the
provisional target, so performance acceptance remains OPEN.
There is still no qualified Total-mode causal comparison and no
proof of TASK tooltip pixels becoming physically visible. No
speculative production renderer/native rewrite is authorized by
these measurements. Remaining gates: reference-system independent
physical input-to-visible-frame timing, actual monitor presentation
and GPU residency, reproducible attribution of bottlenecks under
controlled load, multi-DPI and high-process-count installed-app QA,
24/72-hour stability, capture-time application group ownership,
disk/network provider scope and formal release authorization.

Source reference: Chromium `cc/metrics/event_latency_tracing_recorder.cc`
(https://chromium.googlesource.com/chromium/src/+/HEAD/cc/metrics/event_latency_tracing_recorder.cc)
and Chromium's event-to-presentation pipeline description
(https://chromium.googlesource.com/chromium/src/+/HEAD/base/tracing/stdlib/chrome/event_latency_description.sql).

## 27. Chromium EventLatency stage-level exclusive timing attribution (2026-12-01, local)

**Unfinished gate pursued.** Section 26 established that real WebView2
Composition pointer inputs exceed a provisional 16.7-ms
input-to-reported-presentation p95 in two independent Windows runs.
However, its input-to-compositor-submission partition was still opaque:
it could have represented browser dispatch, the renderer waiting to
receive a main-thread input, chart JavaScript/layout, waiting for a
BeginFrame, commit or GPU presentation scheduling. No safe production
rewrite was justified by that aggregate. The opt-in diagnostic
`pnpm test:composition:input-stages` now resolves exactly paired
Chromium `EventLatency` sub-stages per mouse event, *without* adding
production instrumentation.

**Source selection and identity.** The same isolated Tauri diagnostic
host and actual Windows WebView2 perform a matched Total A ->
Composition A -> Composition B -> Total B experiment with real CDP
pointer movement across the TASK Canvas. The renderer's CDP process
roster is checked against live `msedgewebview2.exe` PID +
Windows process-creation FILETIME before and after every trace.
Each event stage must match the parent `MOUSE_MOVED_EVENT`'s
**renderer PID, thread ID and asynchronous Chromium trace ID**.
The stage source is a bounded whitelist of recognized
`EventLatency` stages: browser-to-renderer dispatch,
renderer compositor scheduling, main-thread handling and wait,
commit/activation, compositor-frame submission, swap and
presentation-feedback stages. Both the ordinary compositor-frame
and the supported display-tree outer-presentation stage are
recognized. A skipped/unknown/overlapping inner span cannot be
silently classified as a complete stage chain. The source captures
only whitelisted exact numeric timestamps, stage labels,
input generations and quantile evidence, not page content, pixels,
mouse coordinates or the full Chromium trace.

**Exclusive timing semantics.** The pipeline is replayed as the
ordered union of **non-overlapping inner stage intervals**;
the outer `SubmitCompositorFrameToPresentationCompositorFrame`
span overlaps its own Viz sub-stages and is therefore excluded
from the exclusive sum. The parent event is split at the exact
compositor-frame submission timestamp. Complete attribution
requires every included span to be within its parent boundary,
zero overlap and at most 200 microseconds of uncovered
parent-stage time. Gaps, overlapping stages, duplicate names,
malformed timestamps, a mismatched external process or insufficient
samples result in `partial`, `ambiguous` or explicit test
failure, **never** invented zero-time stages. The 200-us allowance
is a conservative timestamp/trace-gap budget and is reported as
nonzero uncovered time when present; it is not an implication of
TASK processor activity. Per-event intervals are retained so
reported stage percentiles can be independently reconstructed.
Separate stage p95 values are **not additive** because their
95th-percentile observations can occur on different frames.

**Two fully accepted, independent native Windows runs.** Both
isolated host instances rebuilt the production Vite frontend
and diagnostics-only Rust probe and returned `passed: true`.
Run 1 recorded 240 and 239 active Composition mouse inputs with
presentation feedback; Run 2 recorded 239 and 239. The stage
parser fully reconstructed **957 of 957** active input-to-
presentation events, with **zero partial or missing stage paths**,
and matched source identity across both active Composition
windows in each separately restarted test host. Exactly
`957` per-event stage chains are independently reproduced
from saved timestamps by
`scripts/summarize-composition-input-stages.mjs`.
No comparable Total-mode feedback distribution was present:
Total's pointers generally terminated on a different renderer
thread without a matched presentation stage. Total p50/p95/p99
are unavailable, **not 0 ms**, and the matched Total-to-Composition
causal effect remains explicitly **unqualified**.

| Run / active phase | Whole input -> feedback p95 | Renderer compositor -> main p95 | Renderer main processing p95 | Main finished -> commit p95 | Swap end -> feedback p95 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1, Composition A (240) | 32.100 ms | 14.566 ms | 0.890 ms | 3.424 ms | 12.888 ms |
| 1, Composition B (239) | 33.215 ms | 14.930 ms | 0.902 ms | 3.504 ms | 13.127 ms |
| 2, Composition A (239) | 31.465 ms | 14.527 ms | 0.763 ms | 3.091 ms | 13.084 ms |
| 2, Composition B (239) | 32.213 ms | 15.351 ms | 1.092 ms | 3.815 ms | 12.846 ms |

Here `RendererCompositorToMain` is Chromium's time between the
renderer compositor finishing its input handling and renderer
main-thread input processing starting. The trace's
`RendererMainProcessing` is Chromium's renderer main input
processing interval, *not* a targeted TASK JavaScript CPU
profile. `RendererMainFinishedToCommit` is a **post-processing
wait before committing**, not further proof of TASK JavaScript
execution. `SwapEndToPresentationCompositorFrame` is the
presentation-feedback interval after the compositor swap, **not**
a measured physical photon/scanout timestamp. These meanings
are independently documented in Chromium's
`event_latency_description.sql` and UKM metric descriptors.
See source references at the end of this section.

**Tail-conditional co-occurrence, not causal attribution.**
The independent comparator also examines the exact same events
that exceeded 25 ms overall. The combined per-event time of
`RendererCompositorToMain` and
`SwapEndToPresentationCompositorFrame` has a **median share**
of **82.6%, 82.0%, 83.6%, 79.2%**, respectively, across the
four active-phase above-25-ms cohorts. This is evidence of
co-occurrence in those measured events; it does *not* mean
eliminating either wait would improve total time by the same
proportion. The smaller top-5%-slowest cohorts vary more, and
occasional activation-to-submission or start-draw-to-swap
outliers also occur. There is **no proof** of one deterministic
bottleneck, CPU hardware utilization limit, installed-app
regression or TASK JavaScript-specific fault.

**Reproduction and independently checked evidence.**
Run `pnpm test:composition:input-stages` to rebuild and execute
the test-only Windows WebView2 source; it requires at least
60 **fully resolved** stage paths in both active Composition
windows and fails closed otherwise. Accepted artifact sets are
preserved separately in
`artifacts/resource-composition-input-stages/run-01/` and
`run-02/`. Each includes a source-qualified `report.json`
and four bounded sanitized `trace-*.json` files.
`artifacts/resource-composition-input-stages/qualification-summary.json`
is independently regenerated by
`node scripts/summarize-composition-input-stages.mjs`,
which checks each recorded monotonic timestamp, each inner-stage
boundary, source-to-summary percentiles and renderer birth
generation and refuses tampered evidence or a fabricated Total
comparison. Deterministic regressions
`tests/resource-composition-input-stage-attribution.test.mjs`
and `tests/resource-composition-input-stage-comparison.test.mjs`
test real source patterns, outer nested interval accounting,
partial gaps, overlaps, unknown labels, alternative display-tree
stage, independent replay and tamper detection. The isolated
`artifacts/resource-composition-input-stage-probe/` is a
probe-only source-discovery record, not a qualified performance
result. No installed TASK, production profile, ETW session,
release artifact or privileged collector was altered.

**Final regression validation.**
The full `pnpm test` suite passed **839 tests, 0 failures,
3 skipped** (842 total). `pnpm exec tsc --noEmit`
passed with no output. The Rust library test command
`cargo test --offline --jobs 1 --manifest-path src-tauri/Cargo.toml
--features diagnostics --lib` passed **371, failed 0,
ignored 34**. The two live `pnpm test:composition:input-stages`
workflows rebuilt production Vite frontend and diagnostics-only
Rust binaries before acquiring read-only Windows evidence, each
passed and cleaned its disposable profile. The independent
two-run replay returned **957** exact stage-complete input paths
with `matchedTotalEffect: false`. Targeted parser, stage-source
and comparison regressions passed **31/31** in the final
post-source-change check. Validation artifacts reside in
`artifacts/resource-composition-input-stages/frontend-tests.log`,
`typescript.log`, `rust-tests.log`,
`qualification-replay.log`; all were checked before recording
these results. An independent process check found **zero**
`task-composition-probe.exe` instances after the experiment.

**Engineering decision and remaining gates.** The original
performance evidence now discriminates Chromium renderer input
processing from renderer compositor-to-main scheduling and
post-swap presentation feedback, with **957 complete traced
events** across two runs. The small measured
`RendererMainProcessing` p95 (0.763-1.092 ms) does *not*
justify rewriting TASK's Canvas or sampler to explain the
entire 31-33ms input-to-feedback p95, but it cannot by itself
certify TASK's JS callback cost or missing visible updates.
The target 16.7-ms provisional p95 is **not met by this
Chromium tracer metric**, and it must **not** be promoted
to an installed-app input-to-pixel release result. Separate
qualified Total controls, no-trace vs trace-overhead controls,
actual tooltip-pixel presentation, other DPI/refresh modes,
reference-system load, 24/72-hour installed-app stability,
GPU residency, application-membership ownership, disk/network
provenance and release authorization are still OPEN.

**Upstream stage definitions:**
https://chromium.googlesource.com/chromium/src/+/HEAD/cc/metrics/event_latency_tracing_recorder.cc
https://chromium.googlesource.com/chromium/src/+/HEAD/base/tracing/stdlib/chrome/event_latency_description.sql
https://chromium.googlesource.com/chromium/src/+/HEAD/tools/metrics/ukm/ukm.xml

## 28. Actual TASK tooltip DOM response, WebView2 screenshot witness and tracing-on/off control (2026-12-01 local)

**Original-goal gap pursued.** Sections 25–27 measured Chromium's
compositor submission, event-to-presentation and exclusive
`EventLatency` stage timelines. Those pipelines do not establish
whether TASK's hover tooltip itself responds promptly, and their
trace-heavy instrumentation may perturb Chromium frame timing.
The new **diagnostic-only** `pnpm test:composition:tooltip-response`
command rebuilds the production Vite frontend and isolated Rust
WebView2 diagnostic host, verifies the exact test app identity and
frontend content hash, then performs **four Composition-active
windows** in this fixed order: **untraced A → traced A → traced B
→ untraced B**. Each window delivers 240 CDP-injected mouse
moves over the real Resource Composition Canvas using the same
22-ms inter-move delay and pointer path. The existing production
sampler and UI source are unchanged.

**Real tooltip source and three distinct clocks.** The test installs
temporary **test-only** pointer listeners directly on the Canvas
(capture) and on `document` (bubble, after React's synthetic
handler at the root). It synchronously checks the *actual*
`.performance-composition-plot .performance-plot-tooltip` element
for visibility and changes to its text or position; it records
only numeric event timing, boolean state and a sequence ID, **not**
the displayed process names, mouse coordinates or tooltip text.
It also records the first post-event `requestAnimationFrame`
callback. The exact, noninterchangeable sources are:

- **Browser event time → tooltip DOM (ms):** `PointerEvent.timeStamp`
  to the document-bubble check. This includes browser-to-renderer
  dispatch and callback processing; the event timestamp is not the
  physical mouse-device interrupt.
- **Canvas capture → tooltip DOM (ms):** capture listener to
  document bubble, including the React pointer handler's synchronous
  DOM update and other bubble-stage dispatch. This is **not**
  TASK-only JavaScript CPU or Canvas paint duration.
- **Canvas capture → next rAF (ms):** browser animation callback
  following input, **before** actual browser paint and never a
  GPU presentation timestamp or monitor scanout result.

Every observed unhandled/hidden/unchanged pointer would be
counted separately, never assigned a 0-ms successful tooltip
response. Strict source qualification requires 190+ real
Canvas-targeted pointer events, 190+ visible tooltip updates,
185+ text/position changes, 180+ next-rAF callbacks and 190+
valid Chromium event timestamps per window. Traced windows
must contain real bounded CDP tracing data (24-MiB maximum
returned trace stream); untraced windows **must not** acquire
a trace. Both conditions execute the same user-input path and
temporary browser listeners. The ABBA contrast is an
**observational** difference between the mean p95 of the two
traced windows and the mean p95 of the two untraced windows.
This nonrandomized, short-session comparison can reveal
suspected interference, but **cannot** certify the causal
cost of Chromium tracing.

**Three accepted, independently restarted real Windows runs.**
All three diagnostics returned `passed: true`, cleaned their
disposable WebView2 profiles and left zero diagnostic-host
processes. Each accepted run captured **960 of 960** Canvas
pointer events, with **960 visible tooltip updates**, 960
text/position changes, 960 valid event timestamps and 960
next-rAF callbacks. Across all three accepted runs:
**2,880 real test-owned Windows WebView2 pointer events**, no
missing tooltip DOM updates, no imputed zero latency.

| Run | Window | Browser event -> tooltip DOM p95 | Capture -> DOM p95 | Capture -> next rAF p95 |
| --- | --- | ---: | ---: | ---: |
| 1 | Untraced A | 14.2 ms | 0.4 ms | 2.1 ms |
| 1 | Traced A | 15.6 ms | 0.3 ms | 2.1 ms |
| 1 | Traced B | 15.2 ms | 0.4 ms | 2.0 ms |
| 1 | Untraced B | 15.5 ms | 0.5 ms | 1.7 ms |
| 2 | Untraced A | 14.7 ms | 0.2 ms | 1.6 ms |
| 2 | Traced A | 14.4 ms | 0.3 ms | 1.5 ms |
| 2 | Traced B | 14.5 ms | 0.2 ms | 1.6 ms |
| 2 | Untraced B | 15.8 ms | 0.3 ms | 2.7 ms |
| 3 | Untraced A | 15.2 ms | 0.3 ms | 1.8 ms |
| 3 | Traced A | 15.4 ms | 0.2 ms | 1.6 ms |
| 3 | Traced B | 14.0 ms | 0.3 ms | 2.0 ms |
| 3 | Untraced B | 14.5 ms | 0.3 ms | 1.9 ms |

The observed tracing-minus-untraced difference in the **mean
window p95** of the browser event-to-tooltip DOM metric was
**+0.55 ms, −0.80 ms, −0.15 ms** across runs 1–3.
The sign changed. There is therefore **no consistent trace
penalty established** in these particular short measurements,
and it is unsound to claim tracing is free. The same
instrumentation is present in both conditions, but CDP input
delivery, observer overhead, background machine activity,
window order and the browser's frame cadence remain possible
confounders. Four p95 values from one ABBA run are **not**
four independent randomized experiments.

**Actual rendered-tooltip pixel witness, with strict boundary.**
After the third ABBA experiment finished (so image capture did
not perturb its timing), the test sampled up to 20 predetermined
positions over the real Canvas and captured the tooltip element
through the verified test-owned WebView2's
`Playwright locator.screenshot` CDP path. It found **two
different tooltip contents and two different compositor-
rendered PNG image checksums within 10 candidate positions**.
The screenshot bytes and any process-name text were compared
**in memory only and were not saved**. The accepted report
retains only the bounded outcome, capture count and source
limits. Because the screenshot pixel buffers were deliberately
not persisted, this visual witness is **repeatable**, but cannot
be independently replayed from the numeric artifact alone.
It shows that Chromium rendered distinguishable tooltip
images after different pointer positions, not that physical
display hardware scanned them out or that an installed TASK
build had identical latency.

**Rejected acquisition: do not erase or normalize.**
A separate attempted repetition had a complete untraced
control but fewer than 190 Canvas pointer events in a
traced window. The run's `report.json` was `passed:false`;
its original failure and completed untraced control are
preserved under
`artifacts/resource-composition-tooltip-response/rejected-run-03/`.
This absence of source coverage was **not** converted into
fast zero-latency tooltip responses, nor merged with accepted
controls. The instrumentation now emits a bounded, numeric
`rejected-tooltip-<phase>-coverage.json` if a subsequent
acquisition misses the source threshold.

**Evidence, regression and original-goal constraints.**
All three accepted runs are preserved, separately and without
replacement, in
`artifacts/resource-composition-tooltip-response/run-01/`,
`run-02/` and `run-03/`. Each holds a test-owned
`report.json` and four `tooltip-*.json` numeric evidence
windows. The standalone
`node scripts/summarize-composition-tooltip-response.mjs`
replays the 2,880 raw pointer-event timestamps, independently
recomputes source coverage, p50/p95/p99, validates trace
conditions and rejects tampered/private payloads. Its
`qualification-summary.json` reports three ABBA contrasts
and records the separate, non-replayable pixel witness
without promoting it to physical presentation.
`tests/resource-composition-tooltip-response.test.mjs`
and `tests/resource-composition-tooltip-reconciliation.test.mjs`
exercise the source semantics, failed input coverage,
cross-run replay, changed/hidden tooltip accounting,
timestamps, privacy constraints, tracer contamination
and screenshot-witness boundaries. No installed TASK
executable, production sampler, registry setting, privilege,
ETW provider, application archive or release artifact was
modified by this increment.

**Engineering decision.** The actual Composition tooltip
**DOM responsiveness** is now independently observed: in
these test-host windows, the event-handler-entry-to-DOM
p95 was 0.2–0.5 ms and **all delivered pointer events
updated a visible tooltip**. This rules out a consistent
30-ms synchronous tooltip-handler delay in the measured
samples, but does **not** establish sub-frame physical
display responsiveness or a safe 16.7-ms release pass.
The screenshot witness narrows the remaining gap to
actual monitor presentation and independent hardware
input-to-visible-frame timing. The complete user goal still
requires installed-app/multi-DPI and hardware-loaded
reference-system QA, 24/72-hour stability, GPU physical
residency, true application-membership attribution,
verified disk/network provider boundaries and explicit
release authorization. Do **not** initiate privileged ETW
or mutate installed TASK without owner approval.

**Final regression and native validation (post-implementation).**
The full `pnpm test` suite completed with **857 passed,
0 failures and 3 skipped** (860 total). `pnpm exec tsc --noEmit`
passed with an empty diagnostic log. The offline Rust library
tests `cargo test --offline --jobs 1 --manifest-path
src-tauri/Cargo.toml --features diagnostics --lib` completed
with **371 passed, 0 failed and 34 ignored**. The original
`pnpm test:composition:tooltip-response` rebuilt both the
production Vite frontend and diagnostics-only Rust probe; its
native run passed, and two subsequent independent, freshly
spawned real Windows WebView2 host runs also passed. All
**18 focused tooltip response and independent comparator
regressions** passed after the final code edits. The
independent three-run evidence replay passed with **2,880**
numeric Canvas pointer events, observed p95 deltas
**[+0.55, −0.80, −0.15] ms**, and an explicit **false**
physical-presentation gate. Validated logs:
`artifacts/resource-composition-tooltip-response/frontend-tests.log`,
`typescript.log`, `rust-tests.log`, `reconciliation.log`.
Final read-only process inspection found **zero**
`task-composition-probe.exe` instances; disposable profiles
were cleaned.

## 29. Matched Total/Composition tooltip DOM responsiveness (2026-12-01)

This diagnostic addresses a remaining limitation of Sections 26-28: Total-mode Chromium events did not consistently have nested compositor-presentation feedback, so an actual Total-versus-Composition presentation-latency contrast was not justified. The new opt-in `pnpm test:composition:mode-response` instead compares a narrower, observable source: real WebView2 pointer events reaching each chart's visible DOM tooltip. It uses the production frontend in a verified, disposable diagnostics-only Windows host, with no changes to the production renderer, sampler, app installation or archive.

**Calibrated source.** Total legitimately avoids refreshing the tooltip when the selected historical point is unchanged. The experiment alternates between two different, actually measured sample labels in each chart instead of calling repeated unchanged points zero-latency updates. An initial exploratory probe aimed at mid-height of the Composition plot, outside the colored area when system CPU occupancy was around 11%. It consequently displayed an unavailable-layer explanation even though 19 compatible native samples were present and the newest was less than a second old. This was a diagnostic geometry error, not a native sampler failure. The corrected pointer path lies 29 CSS pixels above the Canvas bottom, inside the stacked plot baseline. A pilot with different horizontal positions in each mode is preserved but excluded from the matched comparison.

Each accepted run uses one common, independently calibrated horizontal pair in both modes and all four windows. All accepted runs chose X fractions **0.88 and 0.975**. The sequence is **Total A, Composition A, Composition B, Total B**, with 240 injected pointer moves per window at 22-ms intervals. Each window explicitly reselects Total first, then activates Composition if needed, avoiding stale chart context. The test verifies real tooltip-content changes, the distinct mode state, live native attribution calls only in Composition, and two different WebView2 tooltip screenshots compared in memory for each phase. Neither screenshot pixels nor tooltip/process strings are persisted.

**Source boundaries.** A Canvas capture listener timestamps handler entry; a document bubble listener reads the actual tooltip DOM after the native Total or React Composition pointer handler. The result retains browser event-timestamp-to-DOM, capture-to-DOM and capture-to-next-animation-callback timing, with distinct clocks. The last is not a presented frame. These measurements cannot prove monitor scanout, device input-to-photon latency, or the isolated causal incremental cost of Composition because the two chart handlers implement different work.

| Run | Phase | Browser event to DOM p95 | Handler capture to DOM p95 | Visible changed responses |
| --- | --- | ---: | ---: | ---: |
| 1 | Total A | 14.2 ms | 0.3 ms | 240 |
| 1 | Composition A | 16.0 ms | 0.7 ms | 240 |
| 1 | Composition B | 16.1 ms | 0.7 ms | 240 |
| 1 | Total B | 14.9 ms | 0.3 ms | 240 |
| 2 | Total A | 14.4 ms | 0.2 ms | 240 |
| 2 | Composition A | 14.5 ms | 0.6 ms | 240 |
| 2 | Composition B | 14.1 ms | 0.5 ms | 240 |
| 2 | Total B | 16.0 ms | 0.3 ms | 240 |
| 3 | Total A | 15.5 ms | 0.2 ms | 240 |
| 3 | Composition A | 15.6 ms | 0.7 ms | 240 |
| 3 | Composition B | 16.3 ms | 0.7 ms | 240 |
| 3 | Total B | 15.7 ms | 0.2 ms | 240 |

The observed difference between the mean of each run's Composition-window p95s and the mean of its Total-window p95s is **+1.50, -0.90, +0.35 ms** for browser-event-to-DOM, and **+0.40, +0.30, +0.50 ms** for capture-to-DOM. The former changes sign across runs. Neither is a causal overhead measurement.

**Preserved source and independent checks.** Accepted report-and-event sets are in
`artifacts/resource-composition-mode-response/run-01/`,
`run-02/` and `run-03/`. The exploratory
`pilot-01-unmatched-positions/` remains separate and excluded
from the matching calculation. The `rejected-01/` through
`rejected-03/` directories preserve earlier source-coverage
failures without pretending they were 0-ms responses. Each accepted
run has one `report.json` and four `mode-*.json` files, storing
only bounded numeric event timestamps, boolean tooltip states,
normalized stimulus fractions and the in-memory screenshot-witness
counts; no tooltip strings, private process data, input screen
coordinates or screenshot bytes are persisted.

`scripts/summarize-composition-mode-response.mjs`
independently replays the original source rows, recalculates the
percentiles and changed-event counts, checks exact mode order and
normalized X fractions, and refuses false source summaries,
private fields, dirty profiles, incorrect attribution-call counts
or pixel-witness claims of physical presentation. Its
`qualification-summary.json` records three run-specific
observational differences, **2,880 delivered and changed
tooltip events**, and explicit
`causalIncrementQualified:false` and
`realMonitorPresentationQualified:false`.
Focused regression coverage is provided by
`tests/resource-composition-mode-response.test.mjs`
and `tests/resource-composition-mode-response-replay.test.mjs`,
including low-occupancy stack geometry, real sample switching,
misaligned inputs, source tampering, privacy and threshold failures.

**Validation.** The packaged
`pnpm test:composition:mode-response` production Vite and
diagnostics-only Rust build-and-run command passed in a
fresh real Windows WebView2 host. The full `pnpm test`
completed with **874 passed, zero failed, three skipped**;
`pnpm exec tsc --noEmit` passed; the offline diagnostics
Rust library suite passed **371, failed zero, ignored 34**.
The independent three-run source reconciliation passed.
Saved logs under
`artifacts/resource-composition-mode-response/`:
`frontend-tests.log`, `typescript.log`,
`rust-tests.log`, `qualification-replay.log`.
The accepted diagnostic host profiles were cleaned, and a
read-only native process-family check found **zero**
remaining `task-composition-probe.exe` processes.

**Acceptance decision.** The matched-input DOM response increment
is complete. A consistently slow synchronous Composition
hover handler was **not** observed; the short positive
handler-to-DOM differences are not a causal cost estimate.
This is **not** proof of a 16.7-ms end-to-end input-to-display
budget. Physical monitor presentation, installed-app
representativeness, multi-DPI / real-workload runs,
24/72-hour stability, GPU residency, certified application
grouping and physical disk/network provider provenance
remain open and must not be silently marked accepted.


## 13. Composition chart seam and palette follow-up — 2026-12-02

The latest user-provided light-theme screenshot still showed triangular plot-background wedges and muddy contributor fills. Source review found the area paths were painted at 82% alpha, allowing Canvas edge coverage to expose the background at shared stack boundaries. It also found that dark-theme CSS hue slots did not match the hue model used by stable identity allocation.

The chart now paints its base stack opaquely and applies selection dimming as a second surface-color pass. Both theme palettes now use aligned hue slots with matched OKLab lightness/chroma within each theme; the light palette is brighter and the quality hatch is softer. Added a deterministic pixel-column regression that rejects background-colored pixels inside a fully observed stack, plus palette regressions for perceptual weight and allocator/hue agreement.

**Verification status (2026-12-02):** focused composition geometry/color tests pass (17/17), `pnpm test` passes (885 passed, 0 failed, 3 skipped), `pnpm exec tsc --noEmit` passes, `pnpm build` passes, and the updated UI acceptance script passes `node --check`. A read-only capture of the existing `task.exe` (PID 16424) after Vite HMR shows the brighter light palette and continuous filled bands; diagonal neutral hatching remains only in the visibly uncertain/unassigned CPU wedges. Native UI Automation finds the updated provenance caption and live Composition canvas (100 observations over 2 minutes at capture). This is a visual spot check, not pixel-level proof across every seam or state. The new exact pixel assertion is in the hosted Windows UI acceptance script; it was not run locally, in keeping with STYLE_GUIDE.md.

## 14. Composition subpixel seam follow-up — 2026-12-03

Section 13 removed translucent base fills, but opaque polygons can still leave a one-pixel background sliver where Canvas antialiases independently rasterized shared edges. The base stack is now painted bottom-up; each upper band extends over its predecessor by at most one backing-store pixel (with a 0.35 CSS-pixel floor), capped before it can cross its own upper boundary. This only covers raster seams: projected observations, hit-testing, tooltip ownership and exported values keep their exact measured geometry. The selection dim pass uses the same paint geometry. The partial-coverage hatch received a modest visibility increase while remaining a neutral source-quality treatment.

The isolated Windows UI acceptance assertion now scans the whole connected observed interval (sequences 107–120, at 1.25 CSS-pixel horizontal steps), rather than a single vertical column, and fails if chart-surface pixels appear inside the stacked area. This is a stronger regression, but it has NOT been executed locally: STYLE_GUIDE.md reserves browser UI acceptance for hosted Windows Actions. Its script passes node --check. No fresh native WebView2 screenshot was captured after this paint change, so visual confirmation of the current build remains open.

**Validation:** focused geometry/color tests passed (17/17); the full pnpm test now passes with **885 passed, 0 failed, 3 skipped**. The first full run exposed one stale source-pattern assertion in cpu-utility-toggle.test.mjs: it expected mutable number[][], while the implemented frozen snapshot correctly uses nested readonly arrays. The assertion was updated to the actual immutable type, its focused suite passed (12/12), and the full suite passed on rerun. pnpm exec tsc --noEmit and pnpm build passed after the chart/CSS change; the UI script syntax check passes. These checks do not substitute for a post-change WebView2 pixel review.


## 15. Unknown CPU interval wedge and light palette follow-up — 2026-12-04

A new light-theme screenshot still made partially attributed CPU intervals read as black triangular cutouts, while the contributor colors looked too dark and disconnected. The triangles are the chart's quality treatment for process CPU intervals that lack a measured baseline. They are not observed zeroes, and the renderer must continue to distinguish them from missing native sequence ranges. The visual weight came from the combination of a gray quality fill, a strong outline, and dense diagonal hatching over the contributor stack.

The quality wedge now has no outline, uses a low-opacity neutral fill, and uses thinner, more widely spaced hatching in both themes. The light contributor palette was raised in perceptual lightness and chroma while retaining the allocator's 12 stable hue slots. This changes only presentation: CPU attribution, exact sample boundaries, missingness, and source provenance remain unchanged. The separate Flight Recorder history path remains outside Resource Composition; no disk, Ethernet, or GPU process attribution was added or implied.

**Verification (2026-12-04):** The six focused color regressions pass, including a color-compositing check across all 12 contributor slots and both residual colors in both themes; `pnpm test` passes with **886 passed, 0 failed, and 3 skipped**. `pnpm exec tsc --noEmit` and `pnpm build` pass; the production build verifies the React runtime across 38 JavaScript chunks. Existing build warnings remain for a >500 kB chunk and an ineffective dynamic import. `node --check scripts/ui-resource-composition.mjs` passes. The hosted WebView2 acceptance now checks the light-theme pixels for both unknown process and unassigned residual wedges and rejects near-black rendering, but it was not run locally, consistent with `STYLE_GUIDE.md`. No fresh WebView2 pixel capture was made after the paint change, so rendered visual confirmation still needs that hosted acceptance run.


## 16. Relative-mode blank-stack regression — 2026-12-04

The user's latest screenshot showed a fully blank Relative plot with 67 measured observations; only the axes and partial-coverage ticks remained. This was a renderer regression, not missing native samples or a relative-normalization failure. The raster-seam patch in Section 14 had used `min(upperY, lowerY + overlap)`. Canvas Y decreases as values rise, so that expression always selected `upperY` and collapsed every band polygon to a line.

The renderer now uses a tested seam helper that moves the lower screen edge upward by at most the overlap and clamps at the upper screen edge. This covers antialiasing seams while preserving the area of normal bands and preventing thin bands from inverting. The hosted pixel acceptance now switches to Relative and verifies non-background stack ink at a measured timestamp, in addition to its existing light-theme uncertainty-pixel checks.

**Verification (2026-12-04):** the focused render suite passes **13/13**, including normal, zero-overlap, thin-band and negative-overlap cases. `pnpm test` passes with **887 passed, 0 failed, and 3 skipped**; `pnpm exec tsc --noEmit` and `pnpm build` pass. The production build still reports the existing large-chunk and ineffective dynamic-import warnings. `node --check scripts/ui-resource-composition.mjs` passes. No hosted browser acceptance or fresh WebView2 screenshot was captured in this pass, so the fix has source/unit/build verification but still needs rendered pixel confirmation.
