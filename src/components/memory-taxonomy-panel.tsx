import { nativeRuntime } from "../hooks/use-monitor";
import { GroupHeader } from "./ui/workbench";
import { useSystemMemory } from "../hooks/use-system-memory";
import type { Snapshot } from "../lib/processes";
import {
  MEMORY_GROUP_NOTES,
  MEMORY_GROUP_TITLES,
  MEMORY_TAXONOMY_LIMITATION,
  memorySnapshotAgeMs,
  memoryTaxonomyRows,
  memoryTaxonomyState,
  type MemoryRowGroup,
  type MemoryTaxonomyRow,
  type MemoryTaxonomyState,
} from "../lib/memory-taxonomy";

const STATE_LABEL: Record<MemoryTaxonomyState, string> = {
  waiting: "Measuring",
  ready: "Ready",
  partial: "Partial measurement",
  unavailable: "Unavailable",
  stale: "Stale measurement",
};

const GROUPS: readonly MemoryRowGroup[] = [
  "physical",
  "pageLists",
  "cacheCommit",
];

function MemoryField({ row }: { row: MemoryTaxonomyRow }) {
  return (
    <div className="performance-data-field" title={row.note}>
      <span>{row.label}</span>
      <strong data-measured={row.value === null ? "unavailable" : row.kind}>
        {row.formatted}
      </strong>
    </div>
  );
}

export function MemoryTaxonomyPanel({ snapshot }: { snapshot: Snapshot | null }) {
  const { snapshot: measured, error } = useSystemMemory();
  const state: MemoryTaxonomyState = nativeRuntime
    ? memoryTaxonomyState(measured, error)
    : "unavailable";
  // A failed or unavailable read never leaves stale numbers looking current.
  const display = state === "unavailable" ? null : measured;
  const rows = memoryTaxonomyRows(
    display,
    state === "unavailable" ? null : snapshot?.cachedBytes,
  );
  const age = memorySnapshotAgeMs(measured);
  const message = !nativeRuntime
    ? "Windows memory counters require the native runtime; browser preview has no measured taxonomy."
    : error
      ? "Latest memory counter update failed: " + error
      : state === "waiting"
        ? "Reading the first measured Windows memory sample."
        : state === "stale"
          ? "Last measured sample is " + Math.round((age ?? 0) / 1000) + " s old."
          : measured?.message ?? null;
  const failureNote = state !== "unavailable" && measured && measured.counterFailures.length > 0
    ? "Counter failures: " + measured.counterFailures
      .map((failure) => failure.name + " (" + failure.stage + ")")
      .join(", ") + "."
    : null;

  return (
    <section className="memory-taxonomy" aria-label="Measured Windows memory taxonomy">
      <GroupHeader label="Memory breakdown" actions={
        <span className="wb-count" role="status" data-memory-state={state} hidden={state==="ready"}>
          {state==="waiting"&&<span className="wb-live-dot is-warming" aria-hidden="true"/>}
          {STATE_LABEL[state]}
        </span>}/>
      {GROUPS.map((group) => (
        <section key={group} aria-label={MEMORY_GROUP_TITLES[group]}>
          <GroupHeader className="performance-subgroup" label={MEMORY_GROUP_TITLES[group]}/>
          <div className="performance-stats" data-memory-group={group}>
            {rows
              .filter((row) => row.group === group)
              .map((row) => (
                <MemoryField key={row.key} row={row} />
              ))}
          </div>
        </section>
      ))}
      {(message || failureNote) && <p className="performance-volume-source">{[message,failureNote].filter(Boolean).join(" ")}</p>}
      <details className="performance-counter-note">
        <summary>About memory counters</summary>
        {GROUPS.map(group=><p key={group}><strong>{MEMORY_GROUP_TITLES[group]}</strong> · {MEMORY_GROUP_NOTES[group]}</p>)}
        <p>{MEMORY_TAXONOMY_LIMITATION}</p>
      </details>
    </section>
  );
}
