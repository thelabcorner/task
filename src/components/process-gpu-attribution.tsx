import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { AlertCircle, Gauge } from "lucide-react";
import {BusyLabel} from "./ui/workbench";
import { nativeRuntime } from "../hooks/use-monitor";
import { bytes, type ProcessRow } from "../lib/processes";
import { DetailField } from "./process-detail-field";
import { Button } from "./ui/button";

export type ProcessGpuEngine = {
  adapterLuid: string;
  physicalIndex: number;
  engineIndex: number;
  engineType: string;
  utilizationPercent: number | null;
  adapterName: string | null;
};

export type ProcessGpuMemory = {
  adapterLuid: string;
  physicalIndex: number;
  dedicatedBytes: number | null;
  sharedBytes: number | null;
  committedBytes: number | null;
  adapterName: string | null;
};

export type ProcessGpuAttribution = {
  pid: number;
  creationTicks: string;
  status: "ready" | "no_gpu_activity" | "provider_unavailable" | "sample_unavailable";
  source: string;
  scope: string;
  aggregation: string;
  counterPaths: string[];
  globalAdapterMetricsUsed: boolean;
  identityVerified: boolean;
  capturedAt: number;
  sampleIntervalMs: number;
  sampleDurationMs: number;
  engineCounterAvailable: boolean;
  memoryCounterAvailable: boolean;
  gpuUtilizationPercent: number | null;
  busiestEngine: ProcessGpuEngine | null;
  engines: ProcessGpuEngine[];
  memory: ProcessGpuMemory[];
  dedicatedBytes: number | null;
  sharedBytes: number | null;
  committedBytes: number | null;
  adapterCount: number;
  message: string | null;
};

type Current = {
  identity: string;
  status: "loading" | "ready" | "error";
  value?: ProcessGpuAttribution;
  error?: string;
};

const ENGINE_LABELS: Record<string, string> = {
  "3d": "3D",
  copy: "Copy",
  videodecode: "Video decode",
  videoencode: "Video encode",
  videoprocessing: "Video processing",
  compute: "Compute",
  security: "Security",
  legacyoverlay: "Legacy overlay",
  vr: "VR",
};

function engineLabel(type: string): string {
  return ENGINE_LABELS[type.toLowerCase()] ?? type;
}

function adapterLabel(row: { adapterName: string | null; adapterLuid: string }): string {
  const name = row.adapterName?.trim();
  return name && name.length > 0 ? name : "LUID " + row.adapterLuid;
}

function percentLabel(value: number | null): string {
  return value == null ? "Unknown" : value.toFixed(1) + "%";
}

function byteLabel(value: number | null): string {
  return value == null ? "Unknown" : bytes(value);
}

/**
 * On-demand, per-PID WDDM attribution. There is deliberately no interval,
 * polling effect or ambient query: the native command performs one bounded
 * counter read only when the user asks for this selected process.
 */
export function ProcessGpuAttributionFields({ row }: { row: ProcessRow }) {
  const identity = row.pid + ":" + (row.creationTicks ?? row.startedAt);
  const creationTicks = row.creationTicks ?? null;
  const allowed = nativeRuntime && !!creationTicks;
  const [current, setCurrent] = useState<Current | null>(null);
  const epoch = useRef(0);

  useEffect(() => {
    ++epoch.current;
    setCurrent(null);
    return () => {
      ++epoch.current;
    };
  }, [identity]);

  const state = current?.identity === identity ? current : null;

  const inspect = () => {
    if (!nativeRuntime || !creationTicks || state?.status === "loading") return;
    const request = ++epoch.current;
    setCurrent({ identity, status: "loading" });
    void invoke<ProcessGpuAttribution>("get_process_gpu_attribution", {
      pid: row.pid,
      creationTicks,
    })
      .then(result => {
        if (request !== epoch.current) return;
        if (
          !result ||
          result.pid !== row.pid ||
          result.creationTicks !== creationTicks
        ) {
          throw new Error("Windows returned a different process creation identity");
        }
        setCurrent({ identity, status: "ready", value: result });
      })
      .catch(cause => {
        if (request === epoch.current) {
          setCurrent({ identity, status: "error", error: String(cause) });
        }
      });
  };

  const value = state?.status === "ready" ? state.value ?? null : null;

  return <section aria-label="Windows per-process GPU attribution" className="inspector-gpu-attribution">
    <div className="inspector-label section-spaced">
      <Gauge size={12} aria-hidden="true"/> WDDM per-process GPU
    </div>
    {!state && <>
      <Button variant="outline" size="sm" disabled={!allowed} onClick={inspect}
        aria-label="Inspect per-process GPU attribution">Inspect GPU attribution</Button>
      <p className="inspector-data-notice">
        On demand: one bounded WDDM GPU Engine / GPU Process Memory read for this
        selected process. No background GPU sampler and no global GPU value is
        substituted for a process reading.
      </p>
    </>}
    {!nativeRuntime && <p className="inspector-data-notice">
      Native Tauri runtime required for WDDM GPU attribution.
    </p>}
    {nativeRuntime && !creationTicks && <p className="inspector-data-notice">
      Exact process creation identity unavailable; per-PID GPU attribution is disabled.
    </p>}
    {state?.status === "loading" && <BusyLabel reveal title="Reading WDDM per-process GPU counters. GPU Engine utilization needs a bounded one-second rate interval.">Sampling GPU counters</BusyLabel>}
    {state?.status === "error" && <div className="inspector-diagnostics-error" role="alert">
      <AlertCircle size={12} aria-hidden="true"/>{state.error}
      <Button variant="ghost" size="sm" onClick={inspect} disabled={!allowed}>Retry</Button>
    </div>}
    {value && <>
      <DetailField label="GPU">{percentLabel(value.gpuUtilizationPercent)}</DetailField>
      <DetailField label="Busiest engine">{value.busiestEngine
        ? engineLabel(value.busiestEngine.engineType) + " · " +
          adapterLabel(value.busiestEngine) + " · phys " + value.busiestEngine.physicalIndex
        : "No engine instance observed"}</DetailField>
      <DetailField label="Dedicated GPU memory">{byteLabel(value.dedicatedBytes)}</DetailField>
      <DetailField label="Shared GPU memory">{byteLabel(value.sharedBytes)}</DetailField>
      <DetailField label="Total committed">{byteLabel(value.committedBytes)}</DetailField>
      <DetailField label="Adapters">{value.adapterCount.toLocaleString()}</DetailField>
      {value.status !== "ready" && <p className="inspector-data-notice" role="status">
        {value.message ?? "Per-PID GPU metrics are unavailable for this sample."}
      </p>}
      {value.engines.length > 0 && <div className="inspector-data-view">
        <div className="inspector-data-summary">
          <span>{value.engines.length.toLocaleString()} per-PID engine instance{value.engines.length === 1 ? "" : "s"}</span>
          <small>Busiest first · adapter LUID + phys retained</small>
        </div>
        <div className="inspector-data-head"><span>Engine</span><span>Utilization</span></div>
        {value.engines.map(engine => <div className="inspector-data-row"
          key={engine.adapterLuid + ":" + engine.physicalIndex + ":" + engine.engineIndex + ":" + engine.engineType}
          title={adapterLabel(engine) + " · LUID " + engine.adapterLuid +
            " · physical " + engine.physicalIndex + " · engine " + engine.engineIndex}>
          <span>{engineLabel(engine.engineType)}
            <small>{adapterLabel(engine)} · phys {engine.physicalIndex}</small></span>
          <span className="tabular-nums">{engine.utilizationPercent == null
            ? "—" : engine.utilizationPercent.toFixed(1) + "%"}</span>
        </div>)}
      </div>}
      {value.memory.length > 0 && <div className="inspector-data-view">
        <div className="inspector-data-summary">
          <span>{value.memory.length.toLocaleString()} per-PID adapter memory row{value.memory.length === 1 ? "" : "s"}</span>
          <small>Dedicated / shared bytes · exact LUID join</small>
        </div>
        <div className="inspector-data-head"><span>Adapter</span><span>Dedicated / shared</span></div>
        {value.memory.map(memory => <div className="inspector-data-row"
          key={memory.adapterLuid + ":" + memory.physicalIndex}
          title={adapterLabel(memory) + " · LUID " + memory.adapterLuid +
            " · committed " + byteLabel(memory.committedBytes)}>
          <span>{adapterLabel(memory)}
            <small>phys {memory.physicalIndex} · LUID {memory.adapterLuid}</small></span>
          <span className="tabular-nums">{byteLabel(memory.dedicatedBytes)} / {byteLabel(memory.sharedBytes)}</span>
        </div>)}
      </div>}
      <p className="inspector-data-notice">
        {value.message ?? (value.status === "no_gpu_activity"
          ? "No WDDM per-process GPU instance was observed for this exact PID; unknown is not zero."
          : "Windows WDDM per-process counters; busiest engine follows Task Manager's process GPU semantics, not a sum.")}
      </p>
      <p className="inspector-data-notice">
        {value.source} · {value.aggregation}. Shared GPU memory includes
        cross-process shared allocations and is not additive across processes.
        Identity: exact PID + creation FILETIME verified before and after sampling.
      </p>
      <Button variant="ghost" size="sm" onClick={inspect}>Refresh GPU attribution</Button>
    </>}
  </section>;
}
