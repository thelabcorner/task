# Dash native history

## Ownership and lifecycle

The native process history worker retains the compact metric projection used by Performance and the Flight Recorder's live history. Its metric capacity is 1,200 frames; the existing 360-frame graph API remains unchanged. The dashboard API returns shared immutable metric frames, including exact memory bytes, commitment and per-logical-CPU values.

Disk, network, WDDM, NVML and OHM publish through a bounded projected snapshot ring. The existing full-snapshot capacity is unchanged. A compact dashboard projection is retained for 15 minutes (hard cap 1,200 source generations), at the original source sequence and acquisition clocks. Flight Recorder and the dashboard observe the same source publications; the dashboard does not infer a primary interface or thermal sensor from the recorder's ranked evidence subset.

The dashboard's single visible-only history poll uses independent cursors and the recorder runtime epoch. Restoring a minimized window replays retained observations rather than refreshing only the latest snapshots. The renderer performs no history polling while hidden, discards replies crossing a suspend/restore boundary, and advances cursors only after successful reconciliation. Failed reads retain the previous valid history.

The native graph path supersedes the legacy renderer history path on first successful replay. Browser preview and older runtimes retain explicit compatibility behavior. Live process snapshots still supply current process lists and alerts; process lifecycle events are not reconstructed at fabricated times across a hidden interval.

## Measurement semantics

CPU Time is not Processor Utility. Memory uses historical used/total bytes. Disk is the busiest physical disk's measured active percent. Network uses the highest cumulative-traffic adapter, never a sum of virtual interfaces. GPU uses the same unique-name WDDM/NVML matching policy as live tiles, with WDDM busiest-engine precedence. OHM CPU package, GPU core, hottest drive and board fallback are independent thermal slots; valid NVML temperature takes GPU precedence.

Missing readings remain gaps, not measured zeros. Native declared sampling intervals allow actual observations at intentional reduced cadence to be connected without creating synthetic samples. Real outages and explicitly unavailable measurements remain discontinuities. Heatmap cells average only valid measurements for that logical processor.

Continuous native sampling is now the default; the existing saved minimized-efficiency preference is respected. The WebView remains idle in either mode.

## Scope and validation

This is current-runtime dashboard history, not a query into prior Pcodec recording sessions. Performance's detailed per-device/engine history and the Flight Recorder's archived evidence contracts remain separate projections; this change does not claim to backfill every detailed Performance chart.

Tests cover full-window retention, independent cursors, source arrival ordering, duplicate replay, epoch reset, missing values, reduced cadence and source matching. Native WebView2 minimize/restore visual validation is still required on a rebuilt native executable. No local browser test was launched.
