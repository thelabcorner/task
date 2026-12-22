# Merge backup manifest — 2026-11-01 16:12

The unified staging patch declares **14 files**. Seven existed before the merge and were
copied here; the other seven were **new files created by the patch**, so there was no prior
content to back up. Both sets are listed so the backup cannot be mistaken for incomplete.

## Pre-existing files backed up (7)

| File | SHA-256 prefix at backup |
|---|---|
| `src-tauri/src/flight_archive.rs` | 39C2BA0D0366 |
| `src-tauri/src/lib.rs` | 317AFA3526DD |
| `src-tauri/src/monitor_history.rs` | 11EAA8891835 |
| `src-tauri/src/monitor.rs` | D214F7032A3E |
| `src/components/performance-telemetry-keeper.tsx` | 8E1980FC5390 |
| `src/lib/monitor-graph-hydration.ts` | 916B8A8C2FDC |
| `tests/monitor-graph-hydration.test.mjs` | 6E74821E8A7E |

Backups are stored in this directory with `/` flattened to `__`.

## New files created by the merge (no backup possible)

- `scripts/ui-graph-history-parity.mjs`
- `src/lib/native-evidence-hydration.ts`
- `src/lib/native-evidence-replay.ts`
- `src/lib/physical-disk-graph-parity.ts`
- `tests/native-evidence-hydration.test.mjs`
- `tests/native-evidence-replay.test.mjs`
- `tests/physical-disk-graph-parity.test.mjs`

## Restoration note

`performance-telemetry-keeper.tsx` was **excluded** from the apply on purpose: the working
copy already carried the newer disk-unit fix. Its backup is retained only as the pre-merge
reference; do not restore it over the current file.
