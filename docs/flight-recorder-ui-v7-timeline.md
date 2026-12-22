# Flight Recorder V7 — synchronized history timeline

Status: implemented frontend changes (2026-10-14). Replaces the V6 timeline presentation. Sampling, native storage, archive, process identity, and export protocols are unchanged.

## User goal

When an event occurs, a user can observe CPU, physical memory, process I/O, disk active time, network throughput, and GPU utilization together without switching chart groups. Selecting any measured instant synchronizes the inspector, track legends, and cursor. The recorder remains live unless the user expressly opens a historical view; selecting history never pauses native collection.

## Layout contract

- Fixed action header and 29px session ribbon, followed by the same left Signals / center Timeline / right Inspector dock composition.
- **All six channels always rendered.** Each has a concise title, precise unit, selected-frame value and shared timestamp ruler. Each plot retains its own range: fixed 0–100 for percentages; observed-window maxima for byte-rate series.
- The full-buffer navigator is a single two-level time model, not an uncoordinated HTML range. A viewport brush outlines the selected 1/3/6 minute window. Click/drag directly to an actual observed frame anywhere in the buffer; the upper chart follows the selected time range.
- Zoom 1/3/full preserves the selected frame, including a timestamp not at the live edge. Live is a separate action that restores following newest sample. Keyboard: arrows move one frame, Shift+arrow ten, PageUp/PageDown thirty, Home/End first/last measured frame.
- Signal Explorer, center content, and Inspector each use the project's **shared ScrollView** overlay component with native compositor scrolling. The horizontal evidence comparison also uses the shared ScrollView. Header, ribbon, tab controls, and footer remain visible independent of their contents.
- Light and dark appearance use Task's existing zinc tokens. No gradients, blur, dashboard tiles, or dedicated new app sidebar. Compact widths use independently scrolling vertical panes instead of viewport-level scrolling.

## Measurement honesty

The six tracks are time-aligned to captured source timestamps, **not interpolated into every process frame**. Device samples are deduplicated by source acquisition time. Missing, non-finite, stale, or differently identified resource values do not form continuous fabricated device curves; device changes break lines. CPU and memory are distinct from process I/O; process I/O is not physical disk throughput. NVML/WDDM GPU data is device/source dependent and should not be described as a summed total when it is a busiest-engine proxy.

Frame seek and navigation operate on the monotonic clock when supported consistently by the buffer, otherwise the wall clock. Selection is by recorded sequence, with no silent substitution when a frame rolls out of the bounded native RAM ring. All samples in the navigator are actual observed frames. The 360-frame count is the native RAM **capacity**, not a synthetic duration. Device evidence and matching resource identities remain inspectable in the Devices tab.

## Files

- `src/components/flight-recorder-workspace.tsx`: chart, navigator interaction, six lanes, dock integration.
- `src/lib/flight-recorder-navigation.ts`: tested time-domain seek, selected-window geometry and frame-snap helpers.
- `src/flight-recorder-workbench.css`: dense six-channel instrument and responsive ScrollView geometry.
- `src/components/flight-recorder-comparison.tsx`: horizontal comparison scroller.
- `tests/flight-recorder-navigation.test.mjs`: six new deterministic tests.
- `scripts/ui-flight-recorder.mjs`: updated hosted-only browser scenario, not locally executed under project policy.

## Validation and remaining checks

- Ran TypeScript `pnpm exec tsc --noEmit`, Node `pnpm test` (252/252), and native `cargo check --manifest-path src-tauri/Cargo.toml`; successful during this implementation.
- `pnpm build` passed following the original timeline conversion; during a later concurrent modification to the unrelated Performance resource rail it briefly failed due to an undefined `ResourceItem` symbol in `performance-resource-rail.tsx` (not changed by this lane). Recheck with other lane stable.
- Hosted browser scenario updated but **not executed** locally under established project preference. Visual and behavior acceptance in the installed Windows WebView remains pending. Verify both themes, short/long sample buffers, missing GPU/network, source-generation discontinuities, narrow panes and CPU-constrained display.

## Follow-on improvements

A future enhancement could support persisted custom lane visibility/order, individually selected GPU engines/adapters, explicit zoom-by-wheel, timeline bookmarks and true multi-day level-of-detail tiles. None should imply new native sensors or data not captured by the recorder.
