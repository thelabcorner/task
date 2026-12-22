import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useActivityPolling } from "./use-activity-polling";
import { isTaskSuspended } from "../lib/window-activity";
import {
  AttributionDictionaryMismatch, attributionCommandMissing, attributionSyncNeedsRefresh,
  createAttributionDictionarySync, decodeAttributionWire, decodeSyncedAttributionWire,
} from "../lib/resource-attribution-wire";
import {
  EMPTY_ATTRIBUTION, isAttributionPacket, mergeAttributionHistory,
  type AttributionHistory, type AttributionPacket,
} from "../lib/resource-composition";

const NATIVE = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/** Optional composition reader. Sampling remains owned by TASK's native monitor.
 * Only an active Composition view polls; hidden/minimized surfaces perform no IPC. */
export function useProcessAttribution(enabled: boolean, windowMs: number) {
  const [history, setHistory] = useState<AttributionHistory>(EMPTY_ATTRIBUTION);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const latest = useRef(0);
  const busy = useRef(false);
  const alive = useRef(true);
  const lifetime = useRef(0);
  const unsupported = useRef(false);
  const syncedUnavailable=useRef(false);
  const dictionary=useRef(createAttributionDictionarySync());
  const legacyTransport=useRef(false);
  const forceBackfill = useRef(true);
  const lastRequestedWindow = useRef(0);
  const capture = useRef({ enabled, windowMs });
  capture.current = { enabled, windowMs };
  if (windowMs > lastRequestedWindow.current) forceBackfill.current = true;
  lastRequestedWindow.current = windowMs;

  useEffect(() => {
    alive.current = true;
    lifetime.current++;
    return () => { alive.current = false; lifetime.current++; };
  }, []);

  const refresh = useCallback(async () => {
    if (!NATIVE || !capture.current.enabled || isTaskSuspended()
      || busy.current || unsupported.current) return;
    busy.current = true;
    const requestLifetime=lifetime.current;
    const isCurrent=()=>alive.current&&requestLifetime===lifetime.current;
    if (alive.current) setPending(true);
    try {
      // A range-proportional cap prevents needless 5-minute full-history IPC
      // on the default 60-second view. Native query is incremental thereafter.
      const requestedWindowMs = capture.current.windowMs;
      const limit = Math.max(20, Math.min(360, Math.ceil(requestedWindowMs / 900) + 8));
      const backfill = forceBackfill.current;
      const args={sequence:backfill?0:latest.current,limit};
      let unknown:unknown;
      let transport:"synced"|"packed"|"json"="json";
      if(!syncedUnavailable.current){
        const cache=dictionary.current;
        const refreshDictionary=attributionSyncNeedsRefresh(cache);
        try{
          unknown=await invoke("get_process_attribution_synced_since",{
            ...args,
            epoch:refreshDictionary?null:cache.epoch,
            knownThrough:refreshDictionary?null:cache.epoch?cache.knownThrough:null,
          });
          transport="synced";
        }catch(cause){
          if(!isCurrent()||!capture.current.enabled||isTaskSuspended())return;
          if(!attributionCommandMissing(cause))throw cause;
          syncedUnavailable.current=true;
        }
      }
      if(transport==="json"&&!legacyTransport.current){
        try{
          unknown=await invoke("get_process_attribution_packed_since",args);
          transport="packed";
        }catch(cause){
          if(!isCurrent()||!capture.current.enabled||isTaskSuspended())return;
          if(!attributionCommandMissing(cause))throw cause;
          legacyTransport.current=true;
        }
      }
      if(legacyTransport.current)unknown=await invoke<AttributionPacket>("get_process_attribution_since",args);
      // A response from an unmounted surface (including effect teardown and
      // replay) must neither validate/merge a large history nor change state.
      if (!isCurrent() || !capture.current.enabled || isTaskSuspended()) return;
      let packet:AttributionPacket;
      let changedEpoch=false;
      if(transport==="synced"){
        const decoded=decodeSyncedAttributionWire(unknown,dictionary.current);
        packet=decoded.packet;
        changedEpoch=decoded.changedEpoch;
      }else if(transport==="packed")packet=decodeAttributionWire(unknown);
      else{
        if(!isAttributionPacket(unknown))throw new Error("Invalid native attribution packet");
        packet=unknown;
      }
      // A stale result is not allowed to move the cursor backward.
      if (!changedEpoch && !backfill && packet.frames.length
        && packet.frames.at(-1)!.sequence <= latest.current) return;
      setHistory(previous => mergeAttributionHistory(
        changedEpoch?EMPTY_ATTRIBUTION:previous, packet, 360,
      ));
      latest.current = changedEpoch ? packet.frames.at(-1)?.sequence??0
        : Math.max(latest.current,packet.frames.at(-1)?.sequence??0);
      // A zoom-out can arrive while IPC is in flight. It still needs its own
      // wider history query instead of being cleared by a stale smaller one.
      forceBackfill.current = changedEpoch||capture.current.windowMs > requestedWindowMs;
      setError(null);
    } catch (cause) {
      if(!isCurrent())return;
      if(cause instanceof AttributionDictionaryMismatch){
        // A dropped reset, missing metadata, or a restarted recorder is
        // never treated as a zero sample. Discard the ACK and explicitly
        // request a self-contained retained-dictionary resynchronization.
        dictionary.current=createAttributionDictionarySync();
        forceBackfill.current=true;
      }
      if (legacyTransport.current && attributionCommandMissing(cause)) {
        unsupported.current = true;
      }
      if (alive.current && capture.current.enabled && !isTaskSuspended())
        setError(unsupported.current
          ? "This installed TASK runtime does not yet support process composition. Rebuild and relaunch TASK to enable it."
          : String(cause));
    } finally {
      busy.current = false;
      if (isCurrent()) setPending(false);
    }
  }, []);

  useActivityPolling(enabled && NATIVE, refresh, 1500);
  return {
    history,
    error: !NATIVE ? "Process composition requires TASK's Windows native sampler." : error,
    pending,
  };
}
