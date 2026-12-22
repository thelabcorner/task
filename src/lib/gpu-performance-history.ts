import type { NvidiaGpu } from "../hooks/use-nvidia-monitor";

export const GPU_HISTORY_LIMIT = 90;
export type GpuHistorySeries = Record<string, number[]>;

/** User selection follows a physical GPU across NVML enumeration reordering. */
export function gpuResourceId(device: Pick<NvidiaGpu, "uuid" | "index">): string {
  return "gpu:" + (device.uuid ?? device.index);
}
/** Stable adapter key: NVML enumeration index alone can be reused after a driver reset. */
export function gpuIdentity(device: NvidiaGpu): string {
  return (device.uuid || device.name) + "#" + device.index;
}
function sample(history: readonly number[] | undefined, value: number | null, limit: number): number[] {
  // Keep absence as a nonfinite gap, never a fabricated 0% or reused prior value.
  return [...(history ?? []).slice(-(limit - 1)),
    value !== null && Number.isFinite(value) && value >= 0 ? value : NaN];
}
export function appendGpuHistory(
  previous: Readonly<GpuHistorySeries>,
  observation: { capturedAt: number; devices: readonly NvidiaGpu[] },
  priorIdentities: ReadonlyMap<number, string>,
  limit = GPU_HISTORY_LIMIT,
): GpuHistorySeries {
  if (!Number.isFinite(observation.capturedAt) || observation.capturedAt <= 0) return { ...previous };
  const next: GpuHistorySeries = { ...previous };
  const living = new Set<string>();
  for (const gpu of observation.devices) {
    if (!Number.isSafeInteger(gpu.index) || gpu.index < 0) continue;
    const suffix = ":" + gpu.index;
    living.add(suffix);
    const clock = "time:gpu" + suffix;
    const oldTime = previous[clock];
    const lastTime = oldTime?.at(-1);
    const sameGeneration = priorIdentities.get(gpu.index) === gpuIdentity(gpu)
      && (lastTime === undefined || lastTime < observation.capturedAt);
    const existing = (key: string) => sameGeneration ? previous[key] : EMPTY;
    const pairs: readonly [string, number | null][] = [
      ["gpu" + suffix, gpu.utilizationPercent],
      ["gpu:memory" + suffix, gpu.memoryControllerPercent],
      ["gpu:encode" + suffix, gpu.encoderPercent],
      ["gpu:decode" + suffix, gpu.decoderPercent],
      ["gpu:used" + suffix, gpu.memoryUsedBytes],
    ];
    for (const [key, value] of pairs) next[key] = sample(existing(key), value, limit);
    next[clock] = sample(existing(clock), observation.capturedAt, limit);
  }
  // Remove all metrics for physically absent devices, including their time axis.
  for (const key of Object.keys(next)) {
    if (key.startsWith("gpu:") || key.startsWith("time:gpu:")) {
      const suffix = ":" + key.slice(key.lastIndexOf(":") + 1);
      if (!living.has(suffix)) delete next[key];
    }
  }
  return next;
}
const EMPTY: readonly number[] = [];
