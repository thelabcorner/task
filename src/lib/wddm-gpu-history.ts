import type { WddmAdapter, WddmEngine } from "../hooks/use-wddm-gpu-monitor";
import { GPU_HISTORY_LIMIT } from "./gpu-performance-history.ts";

export type WddmSeries = Record<string, number[]>;
/** Per-device engine groups are not interchangeable with vendor-level GPU utilization. */
export const WDDM_ENGINE_KINDS = ["3D", "Copy", "VideoEncode", "VideoDecode"] as const;
export type WddmEngineKind = typeof WDDM_ENGINE_KINDS[number];
const validKind = (kind: string) => /^(?:3D|[A-Za-z][A-Za-z0-9 _-]{0,48})$/.test(kind);
/** Separate real GPU nodes; a Copy node 4 is NOT the same as Copy node 9. */
export function engineNodeHistoryKey(id: string, engine: Pick<WddmEngine, "index"|"kind">): string {
  return `wddm:node:${engine.index}:${engine.kind}:${id}`;
}
/** Keep nodes discovered in the bounded history so intermittently idle engines
 * do not make tiles flicker or reshuffle when PDH suppresses their instances. */
export function engineNodeInventory(
  adapter: Pick<WddmAdapter, "id"|"engines">,
  history: Readonly<Record<string, readonly number[]>>,
): Pick<WddmEngine, "index"|"kind">[] {
  const found = new Map<string, Pick<WddmEngine, "index"|"kind">>();
  const add = (engine: Pick<WddmEngine, "index"|"kind">) => {
    if (!Number.isInteger(engine.index) || engine.index < 0 || engine.index > 128 ||
        !validKind(engine.kind)) return;
    found.set(engine.index + ":" + engine.kind, {index:engine.index, kind:engine.kind});
  };
  for (const engine of adapter.engines) add(engine);
  const suffix = ":" + adapter.id;
  for (const key of Object.keys(history)) {
    if (!key.startsWith("wddm:node:") || !key.endsWith(suffix)) continue;
    const middle=key.slice("wddm:node:".length,-suffix.length);
    const split=middle.indexOf(":");
    if (split<1) continue;
    const index=Number(middle.slice(0,split));
    if (!Number.isInteger(index) || String(index)!==middle.slice(0,split)) continue;
    add({index,kind:middle.slice(split+1)});
  }
  return [...found.values()].sort((a,b)=>a.index-b.index || a.kind.localeCompare(b.kind));
}
export function wddmResourceId(adapter: Pick<WddmAdapter, "id">): string {
  return "gpu:wddm:" + adapter.id;
}
/** Busiest physical GPU engine node of a given type; do not sum different nodes. */
export function engineUtilization(adapter: WddmAdapter, kind: string): number | null {
  const normalize = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, "");
  const candidates = adapter.engines.filter(engine =>
    normalize(engine.kind) === normalize(kind) &&
    Number.isFinite(engine.utilizationPercent) && engine.utilizationPercent >= 0);
  if (!candidates.length) return null;
  return Math.min(100, Math.max(...candidates.map(engine => engine.utilizationPercent)));
}
/** Windows Task Manager-style fallback: busiest physical WDDM engine node.
 * NOT a sum, mean, or exact cross-engine silicon-busy fraction. */
export function busiestGpuEngine(adapter: Pick<WddmAdapter,"engines">):number|null{
  const samples=adapter.engines.map(e=>e.utilizationPercent)
    .filter(v=>Number.isFinite(v)&&v>=0);
  return samples.length?Math.min(100,Math.max(...samples)):null;
}
function append(values: readonly number[] | undefined, value: number | null, limit: number): number[] {
  return [...(values ?? []).slice(-limit + 1),
    value !== null && Number.isFinite(value) && value >= 0 ? value : NaN];
}
export function appendWddmHistory(
  old: Readonly<WddmSeries>,
  capture: {capturedAt: number; adapters: readonly WddmAdapter[]},
  limit = GPU_HISTORY_LIMIT,
): WddmSeries {
  if (!Number.isFinite(capture.capturedAt) || capture.capturedAt <= 0) return {...old};
  const output: WddmSeries = {...old}, live = new Set<string>();
  for (const adapter of capture.adapters) {
    if (!adapter.id || adapter.id.length > 128) continue;
    live.add(adapter.id);
    const timeKey = "time:wddm:" + adapter.id;
    const previousTime = old[timeKey]?.at(-1);
    const continuous = previousTime === undefined || previousTime < capture.capturedAt;
    const existing = (key: string) => previousTime === undefined ||
      previousTime < capture.capturedAt ? old[key] : undefined;
    if (!continuous) {
      // A driver reset, timestamp rollback or duplicate capture must never
      // leave orphaned physical nodes from the previous GPU generation.
      for (const key of Object.keys(output)) {
        if (key.startsWith("wddm:") && key.endsWith(":" + adapter.id))
          delete output[key];
      }
    }
    output[timeKey] = append(existing(timeKey), capture.capturedAt, limit);
    output["wddm:overall-proxy:"+adapter.id] =
      append(existing("wddm:overall-proxy:"+adapter.id),busiestGpuEngine(adapter),limit);
    const currentNodes = new Map<string, number>();
    for (const engine of adapter.engines) {
      if (!Number.isInteger(engine.index) || engine.index < 0 || engine.index > 128 ||
          !validKind(engine.kind)) continue;
      currentNodes.set(engineNodeHistoryKey(adapter.id,engine),engine.utilizationPercent);
    }
    const previousNodes = continuous ? Object.keys(old).filter(key =>
      key.startsWith("wddm:node:") && key.endsWith(":" + adapter.id)) : [];
    const priorLength = continuous ? (old[timeKey]?.length ?? 0) : 0;
    for (const key of new Set([...previousNodes, ...currentNodes.keys()])) {
      const prior = continuous ? old[key] : undefined;
      const aligned = prior && prior.length===priorLength ? prior :
        [...Array(Math.max(0,priorLength-(prior?.length??0))).fill(NaN),...(prior??[])];
      const next = append(aligned,currentNodes.get(key)??null,limit);
      // An engine no longer observed in the complete history has expired.
      if (next.some(Number.isFinite)) output[key]=next;
      else delete output[key];
    }
    const historicalKinds = continuous ? Object.keys(old).flatMap(key => {
      if (!key.startsWith("wddm:") || key.startsWith("wddm:node:") ||
          !key.endsWith(":" + adapter.id)) return [];
      const kind=key.slice("wddm:".length,-(":" + adapter.id).length);
      return validKind(kind)&&!["dedicated","shared","committed","overall-proxy"].includes(kind)?[kind]:[];
    }) : [];
    const kinds = [...new Set([...WDDM_ENGINE_KINDS,
      ...adapter.engines.map(engine => engine.kind).filter(validKind),
      ...historicalKinds])].slice(0,64);
    for (const kind of kinds) {
      const key = "wddm:" + kind + ":" + adapter.id;
      const prior=existing(key);
      const aligned=prior&&prior.length===priorLength?prior:
        [...Array(Math.max(0,priorLength-(prior?.length??0))).fill(NaN),...(prior??[])];
      output[key]=append(aligned,engineUtilization(adapter,kind),limit);
    }
    for (const [kind, value] of [
      ["dedicated",adapter.dedicatedUsedBytes],
      ["shared",adapter.sharedUsedBytes],
      ["committed",adapter.committedBytes],
    ] as const) {
      const key="wddm:" + kind + ":" + adapter.id;
      output[key]=append(existing(key),value,limit);
    }
  }
  for (const key of Object.keys(output)) {
    if (key.startsWith("wddm:") || key.startsWith("time:wddm:")) {
      if (![...live].some(id => key === "time:wddm:" + id || key.endsWith(":" + id)))
        delete output[key];
    }
  }
  return output;
}
