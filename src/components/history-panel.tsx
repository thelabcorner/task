import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Clock3, History, Info } from "lucide-react";
import { Badge } from "./ui/badge";
import { SurfaceLoading } from "./ui/workbench";
import { bytes, percent, rate, systemCpuValue } from "../lib/processes";
import { nativeRuntime } from "../hooks/use-monitor";
import { isTaskSuspended, subscribeTaskActivity } from "../lib/window-activity";

interface HistoricalProcess {
  pid: number;
  startedAt: number;
  name: string;
  cpu: number;
  memory: number;
  ioBytesPerSec: number;
}
interface HistoryFrame {
  sequence: number;
  capturedAt: number;
  cpu: number;
  systemCpuReady?: boolean|null;
  usedMemory: number;
  totalMemory: number;
  processCount: number;
  durationMs: number;
  totalIoBytesPerSec: number;
  topCpu: HistoricalProcess[];
  topIo: HistoricalProcess[];
}
function Leaderboard({ title, rows, metric }: { title: string; rows: HistoricalProcess[]; metric: "cpu" | "io" }) {
  const busyRows=rows.filter(row=>row.pid!==0);
  return <div className="history-leaders">
    <div className="panel-section-heading">{title}</div>
    {busyRows.length !== rows.length && <div className="history-empty">Legacy idle row excluded; the original top contributors may be incomplete.</div>}
    {busyRows.length === 0 && <div className="history-empty">No nonzero activity recorded in this sample.</div>}
    {busyRows.map((row, i) => <div key={row.pid + ":" + row.startedAt} className="history-leader">
      <span className="history-rank">{i + 1}</span>
      <span className="history-process"><strong title={row.name}>{row.name}</strong><small>PID {row.pid}</small></span>
      <span className="history-leader-value">{metric === "cpu" ? percent(row.cpu) : rate(row.ioBytesPerSec)}</span>
    </div>)}
  </div>;
}

export function HistoryPanel() {
  const [frames, setFrames] = useState<HistoryFrame[]>([]);
  const [selectedSequence, setSelectedSequence] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const lastSequence = useRef(0);

  useEffect(() => {
    if (!nativeRuntime) return;
    let alive = true;
    let handle: number | undefined;
    let busy=false,generation=0,needsRead=false;
    const read = async () => {
      if(!alive||isTaskSuspended())return;
      if(busy){needsRead=true;return;}
      const observed=generation;
      busy=true;
      try {
        const result = await invoke<HistoryFrame[]>("get_history_since", {
          sequence: lastSequence.current, limit: 360,
        });
        if (alive && !isTaskSuspended()) {
          if (result.length) {
            lastSequence.current = result[result.length - 1].sequence;
            setFrames(previous => {
              const kept = previous.filter(frame => frame.sequence < result[0].sequence);
              return [...kept, ...result].slice(-360);
            });
          }
          setError(null);
        }
      } catch (cause) {
        if (alive && !isTaskSuspended()) setError(String(cause));
      } finally {
        busy=false;
        if(needsRead&&alive&&!isTaskSuspended()){
          needsRead=false;
          void read();
        }else if (alive && observed===generation && !isTaskSuspended())
          handle = window.setTimeout(read,4_500);
      }
    };
    const unsubscribe=subscribeTaskActivity(()=>{
      generation++;
      window.clearTimeout(handle);
      if(!isTaskSuspended())void read();
      else needsRead=false;
    });
    void read();
    return () => { alive = false; generation++;unsubscribe();window.clearTimeout(handle); };
  }, []);

  const index = useMemo(() => {
    if (selectedSequence == null) return frames.length - 1;
    const actual = frames.findIndex(frame => frame.sequence === selectedSequence);
    return actual === -1 ? frames.length - 1 : actual;
  }, [frames, selectedSequence]);
  const selected = index >= 0 ? frames[index] : null;
  const oldest = frames[0]?.capturedAt ?? 0;
  const newest = frames[frames.length - 1]?.capturedAt ?? 0;

  return <section className="history-panel detail-panel" aria-label="Telemetry history">
    <div className="history-title">
      <div><div className="history-section-label"><History size={15}/><h2>Flight recorder</h2><Badge>Native</Badge></div>
        <p>Bounded in-memory samples with top CPU and I/O consumers. Recorded only while Task is running.</p>
      </div>
      <div className="history-frame-count"><Clock3 size={13}/>{frames.length} / 360 samples</div>
    </div>
    {!nativeRuntime
      ? <div className="history-empty" data-testid="history-native-only"><Info size={16}/> Process history requires the native Tauri application. Browser data is a synthetic UI preview.</div>
      : error ? <div className="history-empty" role="alert">History unavailable: {error}</div>
      : selected ? <>
        <div className="history-scrubber">
          <input type="range" aria-label="Historical sample" min={0} max={frames.length - 1}
            value={index} onChange={event => setSelectedSequence(frames[Number(event.target.value)]?.sequence ?? null)}/>
          <div className="history-time-labels">
            <span>{new Date(oldest).toLocaleTimeString()}</span>
            <strong>{new Date(selected.capturedAt).toLocaleString()} {index === frames.length - 1 && "· Latest"}</strong>
            <span>{new Date(newest).toLocaleTimeString()}</span>
          </div>
        </div>
        <div className="history-summary">
          <div><span>CPU</span><strong>{percent(systemCpuValue(selected))}</strong></div>
          <div><span>Memory</span><strong>{bytes(selected.usedMemory)}</strong></div>
          <div><span>Processes</span><strong>{selected.processCount}</strong></div>
          <div><span>Process I/O</span><strong>{rate(selected.totalIoBytesPerSec)}</strong></div>
          <div><span>Sample cost</span><strong>{selected.durationMs} ms</strong></div>
        </div>
        <div className="history-leader-grid">
          <Leaderboard title="Top CPU consumers" rows={selected.topCpu} metric="cpu"/>
          <Leaderboard title="Top process I/O" rows={selected.topIo} metric="io"/>
        </div>
      </> : <SurfaceLoading title="Collecting history">Waiting for the first native sample frame.</SurfaceLoading>}
  </section>;
}
