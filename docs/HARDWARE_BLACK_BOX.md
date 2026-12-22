# Task hardware black-box recording

Implemented December 11, 2026.

## Recording architecture

Existing OpenHardwareMonitor WMI (3-second polling, up to 600 sensors) and NVIDIA NVML (1.5-second polling) native collectors remain the only hardware polling mechanisms. In `monitor_history.rs`, `HistorySources::capture_hardware` reads their immutable published snapshots, preserves source generations, original wall/monotonic timestamps, source status and nullable measurements, and does not duplicate the same generation in successive process samples. This is separate from the pre-existing 40-entry ranked diagnostic `evidence` field.

The new optional `HistoryFrame.hardware_snapshots` serializes through the same versioned Pcodec RAM/disk archive and old archives continue to decode. Each `RecordedHardwareSnapshot` has `sequence`, `capturedAt`, `capturedMonoMs`, `source`, `status`, `message`, and `sensors[]` containing `id`, `parent`, `name`, `kind`, `unit`, and nullable `value`. Sensor identities are OHM IDs prefixed with `ohm:` or UUID-based NVML IDs; NVML fallback includes enumeration index to disambiguate otherwise identical GPUs.

The Flight Recorder inspector's **Hardware** tab uses this native historical data only (with explicit legacy-evidence fallback for older archives). Search/filter, numerical values, timestamps, source health and gaps are shown without interpolation, zero substitution or borrowing from currently visible Hardware-tab caches.

## Configurable recording timeline (December 12, 2026)

The timeline supports System (six original lanes), Hardware (up to twelve sensor lanes), and Combined (up to eighteen total lanes). Channels opens the Hardware inspector. Automatic selection chooses up to six measured sensors; a custom list can be reordered, removed, or reset to automatic. Search by sensor name or identity, filter by device or measurement kind, and add/remove directly from the inventory. The mode and custom ordered keys persist locally; a pinned sensor absent from a particular window remains a blank channel rather than changing identity.

The timeline uses one shared Canvas and one process-clock domain for every lane. Hardware observations are positioned by native acquisition time, not the process frame that carried them. The bounded loaded history is indexed before clipping by acquisition time to recover late source publications at window boundaries. The inspector preview shares the same plotting model and cursor domain. Each hardware lane has an independent scale, preserves signed and zero values, and breaks paths at null observations, source-generation gaps, long intervals, or recording-session boundaries. Selection still resolves to an actual recorded process frame; a nearby hardware reading is explicitly associated with its own observation timestamp.

The native history worker now drains retained OHM and NVML generations in chronological order, processing at most two OHM and four NVML generations per frame. It does not advance the cursor beyond that batch. The existing bounded source rings, reduced-cadence settings, Pcodec limits and backpressure behavior remain intact; capture is not guaranteed lossless under prolonged overload.

## Bounds and known limitations

Pcodec retains its 256 KiB raw frame admission limit, compressed block limits, bounded RAM and opt-in SQLite disk retention. If a provider exposes unusually verbose sensor metadata that exceeds frame capacity, the recorder retains the entire process frame and reports omitted complete hardware generations in status; it does not silently truncate individual sensor arrays.

The optional process history worker remains the recording handoff. **When Task is minimized with efficiency enabled**, the process history worker uses approximately eight-second cadence and the source collectors themselves use reduced acquisition cadences. The bounded replay now recovers intermediate published generations where possible, but it cannot manufacture unsampled measurements, recover evicted generations, or guarantee full-rate recording while minimized. Full-rate background recording would require a separate policy and independently bounded archival stream. Task cannot record while its process is terminated. Hardware data availability depends on the underlying provider; hotspot, junction, NVMe SMART and other hardware-specific metrics are recorded only if actually exposed.

## Verification

```powershell
pnpm exec tsc --noEmit
pnpm build
node --experimental-strip-types --test tests/flight-recorder-*.test.mjs
cd src-tauri
cargo check
cargo test --lib
```

New Rust tests cover all-600-sensor Pcodec roundtrip, 60-frame compressed blocks, and preservation of process history on hardware-frame overflow. New frontend tests cover 600-sensor indexing, zero/null/gap semantics, source-generation deduplication and legacy compatibility.
