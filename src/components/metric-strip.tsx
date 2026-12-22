import { Activity, ArrowDownUp, Cpu, MemoryStick, Workflow } from "lucide-react";
import { bytes, percent, rate, systemCpuValue, type Snapshot } from "../lib/processes";
import { historyX } from "../lib/chart-points";
import { WarmingLabel } from "./ui/workbench";

export function MiniTrend({ values, tone }: { values: number[]; tone: "cpu" | "memory" }) {
  const points = values.map((value, index) => [
    historyX(index, values.length, 112).toFixed(2),
    (30 - Math.max(0, Math.min(100, value)) * 0.29).toFixed(2),
  ].join(",")).join(" ");
  return <svg viewBox="0 0 112 30" preserveAspectRatio="none" aria-hidden="true" className={"metric-spark " + tone}><polyline points={points} /></svg>;
}
export function MetricStrip({ snapshot, history }: {
  snapshot: Snapshot | null;
  history: { cpu: number[]; memory: number[] };
}) {
  const used = snapshot?.usedMemory ?? 0;
  const total = snapshot?.totalMemory ?? 0;
  const memoryPercent = total ? used / total * 100 : 0;
  return (
    <section className="metric-strip" aria-label="System summary">
      <article className="metric-item">
        <div className="metric-caption"><Cpu size={14}/><span>CPU</span></div>
        <div className="metric-body"><strong>{percent(systemCpuValue(snapshot))}</strong><MiniTrend tone="cpu" values={history.cpu} /></div>
        <div className="metric-foot">{snapshot ? snapshot.logicalCpus + " logical processors" : <WarmingLabel live>Waiting for sampler</WarmingLabel>}</div>
      </article>
      <article className="metric-item">
        <div className="metric-caption"><MemoryStick size={14}/><span>Memory</span></div>
        <div className="metric-body"><strong>{snapshot ? bytes(used) : "—"}</strong><MiniTrend tone="memory" values={history.memory}/></div>
        <div className="metric-foot">{snapshot ? percent(memoryPercent) + " of " + bytes(total) : <WarmingLabel live>Waiting for sampler</WarmingLabel>}</div>
      </article>
      <article className="metric-item">
        <div className="metric-caption"><Workflow size={14}/><span>Processes</span></div>
        <div className="metric-body"><strong>{snapshot?.processCount.toLocaleString() ?? "—"}</strong><Activity size={19} className="metric-side-icon"/></div>
        <div className="metric-foot">Running system-wide</div>
      </article>
      <article className="metric-item">
        <div className="metric-caption"><ArrowDownUp size={14}/><span>Process I/O</span></div>
        <div className="metric-body"><strong className="metric-smaller">{snapshot ? rate(snapshot.readBytesPerSec + snapshot.writtenBytesPerSec) : "—"}</strong></div>
        <div className="metric-foot">Read + write · all I/O</div>
      </article>
    </section>
  );
}
