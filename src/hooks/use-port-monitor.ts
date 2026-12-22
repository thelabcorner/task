import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { nativeRuntime } from "./use-monitor";
import { useActivityPolling } from "./use-activity-polling";
import { isTaskSuspended } from "../lib/window-activity";
import { EMPTY_PORTS,indexPorts,reconcilePorts } from "../lib/ports-model";

export type HttpIdentity = {
  state: "html" | "http" | "no-response" | "not-checked";
  url: string;
  status: number | null;
  contentType: string | null;
  title: string | null;
};
export type ListeningPort = {
  pid: number;
  port: number;
  startedAt: number | null;
  bindings: string[];
  http: HttpIdentity | null;
};
export type PortSnapshot = {
  sequence: number;
  contentSequence?: number;
  capturedAt: number;
  durationMs: number;
  entries: ListeningPort[];
  error: string | null;
};
type PortUpdate=Omit<PortSnapshot,"entries"|"contentSequence">&{contentSequence:number;entries:ListeningPort[]|null};
export function usePortMonitor(enabled: boolean) {
  const [data,setData]=useState<{snapshot:PortSnapshot|null;byPid:Map<number,ListeningPort[]>}>(()=>({snapshot:null,byPid:new Map()}));
  const [error, setError] = useState<string | null>(null);
  const cursor = useRef(0);
  const contentCursor=useRef(0);
  const mounted=useRef(false);
  const busy=useRef(false);
  useEffect(() => {
    mounted.current=true;
    return ()=>{mounted.current=false;};
  },[]);
  const poll=useCallback(async()=>{
      if (!enabled || !nativeRuntime || busy.current || isTaskSuspended()) return;
      busy.current = true;
      try {
        const result = await invoke<PortUpdate | null>("get_port_snapshot_update", {
          sequence: cursor.current,knownContent:contentCursor.current,
        });
        if (!mounted.current || isTaskSuspended()) return;
        setError(null);
        if (result && result.sequence !== cursor.current) {
          if(result.entries===null&&result.contentSequence!==contentCursor.current){cursor.current=0;contentCursor.current=0;return;}
          cursor.current = result.sequence;
          contentCursor.current=result.contentSequence;
          setData(previous=>{
            const prior=previous.snapshot?.entries??EMPTY_PORTS;
            const entries=result.entries===null?prior:reconcilePorts(prior,result.entries);
            return {snapshot:{...result,entries},byPid:entries===previous.snapshot?.entries?previous.byPid:indexPorts(entries,previous.byPid)};
          });
        }
      } catch (err) {
        if (mounted.current && !isTaskSuspended()) setError(String(err));
      } finally {
        busy.current = false;
      }
  },[enabled]);
  useActivityPolling(enabled && nativeRuntime,poll,2200);
  return { snapshot:data.snapshot, byPid:data.byPid, error };
}
