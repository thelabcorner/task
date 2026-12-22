import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { ProcessRow, Snapshot } from "../lib/processes";
import { applyProcessEnvelope, busyProcessSnapshot, classifyProcessDeltaFailure, type ProcessEnvelope } from "../lib/process-delta";
import { isTaskSuspended, subscribeTaskActivity } from "../lib/window-activity";
import { EMPTY_MONITOR_GRAPH_HISTORY, mergeMonitorGraphHistory, type MetricFrame, type MonitorGraphHistory } from "../lib/monitor-graph-hydration";
import { useActivityPolling } from "./use-activity-polling";

export const nativeRuntime = "__TAURI_INTERNALS__" in window;
const CAPACITY = 90;

export interface MonitorHistory extends MonitorGraphHistory {
  /** Optional combined I/O channel for older recorded frames. */
  ioBytesPerSec?: number[];
}

function samplePreview(): Snapshot {
  const now = Date.now();
  // Browser-only stress fixtures: ?processes=20000. Never used by native mode.
  const params=new URLSearchParams(location.search);
  const requested = Number(params.get("processes"));
  const coresParam=Number(params.get("cores"));
  const coreCount=Number.isInteger(coresParam)&&coresParam>=1&&coresParam<=256
    ?coresParam:24;
  const count = Number.isFinite(requested) && requested > 0
    ? Math.min(50_000, Math.floor(requested)) : 240;
  const names = ["explorer.exe", "chrome.exe", "WebStorm64.exe", "dwm.exe", "svchost.exe",
    "Code.exe", "SearchHost.exe", "SystemSettings.exe", "Discord.exe", "OneDrive.exe",
    "Steam.exe", "RuntimeBroker.exe", "conhost.exe", "audiodg.exe", "pwsh.exe"];
  const rows: ProcessRow[] = Array.from({ length: count }, (_, i) => ({
    pid: 620 + 13 * i, parentPid: i % 4 ? 620 : null, startedAt: 1760000000 + i * 5,
    name: names[i % names.length],
    executable: "C:\\Windows\\System32\\" + names[i % names.length],
    cpu: Math.max(0, (14 - (i % 200) * 0.07) * (0.48 + 0.18 * Math.sin(now / 6000 + i))),
    memory: Math.floor((35 + ((count - i) % 240) * 2.9) * 1048576),
    virtualMemory: 1024 * 1024 * 1024,
    readBytesPerSec: i % 6 ? (i * 841) % 3600000 : 0,
    writtenBytesPerSec: i % 4 ? i * 138 : 0,
    readBytesTotal: i * 1_029_311,
    writtenBytesTotal: i * 437_119,
  }));
  return {
    sequence: Math.floor(now / 1000), capturedAt: now, durationMs: 6,
    logicalCpus: coreCount, cpu: 14.3 + Math.sin(now / 5100) * 6,
    logicalCpuUsage: Array.from({length:coreCount},(_,i) =>
      Math.max(0, Math.min(100, 14.3 + 18 * Math.sin(now / 4000 + i * 0.8)))),
    cpuBrand: "Preview CPU · simulated telemetry", reportedCpuMhz: 0,
    physicalCores: Math.ceil(coreCount/2), uptimeSeconds: 0,
    totalMemory: 128 * 1024 ** 3, usedMemory: 23.4 * 1024 ** 3,
    processCount: rows.length, rows, readBytesPerSec: 8400000,
    writtenBytesPerSec: 2100000,
  };
}

export function useMonitor(intervalMs: number) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [history, setHistory] = useState<MonitorHistory>(EMPTY_MONITOR_GRAPH_HISTORY);
  const lastSequence = useRef(0);
  const lastSnapshot = useRef<Snapshot | null>(null);
  const deltaSupported = useRef(true);
  // Keep delta failures across intervening successful full resyncs; one good
  // incremental packet resets this counter. Never mistake a bad full packet
  // or a failed native command for an ordinary delta resync.
  const deltaDecodeFailures = useRef(0);
  const busy = useRef(false);
  const alive = useRef(true);
  const firstAttempt = useRef<number | null>(null);

  const refresh = useCallback(async () => {
    if (busy.current || isTaskSuspended()) return;
    busy.current = true;
    firstAttempt.current ??= performance.now();
    try {
      let envelope: ProcessEnvelope | null;
      if (!nativeRuntime) {
        envelope = { kind: "full", data: samplePreview() };
      } else {
        if (deltaSupported.current) {
          try {
            envelope = await invoke<ProcessEnvelope | null>("get_process_snapshot_delta",
              { sequence: lastSequence.current });
          } catch (cause) {
            // An updated web asset can reload against a still-running older
            // native Tauri binary. Only an unsupported-command error opts
            // out, once; actual sampler failures still surface normally.
            if (!/(?:unknown|unrecognized|not found|not registered).*command|command.*(?:unknown|unrecognized|not found|not registered)/i.test(String(cause)))
              throw cause;
            deltaSupported.current = false;
            envelope = null;
          }
        } else {
          envelope = null;
        }
        if (!deltaSupported.current) {
          const full = await invoke<Snapshot | null>("get_snapshot_since",
            { sequence: lastSequence.current });
          envelope = full ? { kind: "full", data: full } : null;
        }
      }
      // A command issued before minimize can complete after it. Do not
      // deserialize it into new React state or advance the sequence cursor:
      // restore must fetch the latest snapshot instead.
      if (!alive.current || isTaskSuspended()) return;
      setError(null);
      if (envelope) {
        // The Rust producer only supports its previous generation. A missed
        // tick or invalid patch forces a full native resync on the next poll.
        let result: Snapshot;
        try {
          result = applyProcessEnvelope(lastSnapshot.current, envelope);
        } catch (cause) {
          lastSequence.current = 0;
          // A stale/corrupt incremental packet is a recoverable generation
          // mismatch, not evidence that the native sampler stopped. The next
          // poll fetches a full snapshot. Malformed full snapshots and other
          // failures still surface through the outer error handler.
          const recovery = envelope.kind === "delta"
            ? classifyProcessDeltaFailure(cause, deltaDecodeFailures.current)
            : null;
          if (recovery) {
            deltaDecodeFailures.current = recovery.failures;
            if (recovery.fallbackToFull) deltaSupported.current = false;
            return;
          }
          throw cause;
        }
        if (envelope.kind === "delta") deltaDecodeFailures.current = 0;
        if (result.sequence === 0 || result.sequence === lastSequence.current) return;
        lastSnapshot.current = result;
        lastSequence.current = result.sequence;
        const visible = busyProcessSnapshot(result);
        setSnapshot(visible);
        setHistory(previous => mergeMonitorGraphHistory(previous, [visible], CAPACITY));
      }
    } catch (cause) {
      if (alive.current && !isTaskSuspended()) setError(String(cause));
    } finally {
      busy.current = false;
    }
  }, []);

  useEffect(() => {
    alive.current = true;
    return () => { alive.current=false; };
  }, []);
  // Rust's separate history worker continues recording before Performance is
  // visited and while the UI is minimized. Hydrate the chart from that single
  // native history instead of fabricating data or starting a second sampler.
  const hydrateBusy = useRef(false);
  const metricOnlySupported = useRef(true);
  const hydrateHistory = useCallback(async () => {
    if (!nativeRuntime || isTaskSuspended() || hydrateBusy.current) return;
    hydrateBusy.current = true;
    try {
      let frames: MetricFrame[];
      if (metricOnlySupported.current) {
        try {
          // New native runtime: no forensic top-K, process names, or hardware
          // evidence transferred for graphs. The native ring stays the owner.
          frames = await invoke<MetricFrame[]>("get_graph_history_since", {
            sequence: 0, limit: CAPACITY,
          });
        } catch (error) {
          // HMR can connect newer UI assets to an older still-running Rust
          // binary. Retry legacy once only for a genuinely missing command.
          if (!/(?:unknown|unrecognized|not found|not registered).*command|command.*(?:unknown|unrecognized|not found|not registered)/i.test(String(error))
            && !/unknown ipc command/i.test(String(error))) throw error;
          metricOnlySupported.current = false;
          frames = await invoke<MetricFrame[]>("get_history_since", {
            sequence: 0, limit: CAPACITY,
          });
        }
      } else {
        frames = await invoke<MetricFrame[]>("get_history_since", {
          sequence: 0, limit: CAPACITY,
        });
      }
      if (alive.current && !isTaskSuspended() && frames.length)
        setHistory(previous => mergeMonitorGraphHistory(previous, frames, CAPACITY));
    } catch {
      // A temporary recorder failure does not prevent new live samples.
    } finally {
      hydrateBusy.current = false;
    }
  }, []);
  useEffect(() => {
    if (!nativeRuntime) return;
    const stop = subscribeTaskActivity(() => {
      if (!isTaskSuspended()) void hydrateHistory();
    });
    void hydrateHistory();
    return stop;
  }, [hydrateHistory]);
  // A first IPC read can beat the native sampler. Do not leave the initial
  // process list blank for the full user-selected steady-state poll interval.
  // Cap the accelerated phase so a failed sampler cannot cause endless churn.
  const nextDelay = useCallback(() => nativeRuntime && !lastSnapshot.current &&
    firstAttempt.current !== null && performance.now() - firstAttempt.current < 5000
    ? Math.min(intervalMs, 100) : intervalMs, [intervalMs]);
  useActivityPolling(true,refresh,intervalMs,nextDelay);
  return { snapshot, error, history, refresh };
}
