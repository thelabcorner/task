import type { NvidiaGpu } from "../hooks/use-nvidia-monitor";
import type { WddmAdapter } from "../hooks/use-wddm-gpu-monitor";

/** Never pair GPUs by ordinal, memory usage or guessed PCI location. */
const normalize = (name: string) => name.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
type WindowsIdentity = Pick<WddmAdapter,"name">;
type NvidiaIdentity = Pick<NvidiaGpu,"name"|"uuid"|"index">;
export type ResolvedGpuAdapter<W extends WindowsIdentity = WddmAdapter, N extends NvidiaIdentity = NvidiaGpu> = {wddm: W; nvidia: N | null};
export function resolveGpuAdapters<W extends WindowsIdentity,N extends NvidiaIdentity>(
  windows: readonly W[],
  vendors: readonly N[],
): {resolved:ResolvedGpuAdapter<W,N>[]; unmatchedNvidia:N[]} {
  const countWindows = new Map<string,number>(), countNvidia = new Map<string,number>();
  for(const adapter of windows) if(adapter.name) {
    const name=normalize(adapter.name);
    countWindows.set(name,(countWindows.get(name)??0)+1);
  }
  for(const gpu of vendors) {
    const name=normalize(gpu.name);
    countNvidia.set(name,(countNvidia.get(name)??0)+1);
  }
  const attached = new Set<string>();
  const resolved=windows.map(wddm => {
    const name = wddm.name ? normalize(wddm.name) : "";
    const nvidia = name && countWindows.get(name)===1 && countNvidia.get(name)===1
      ? vendors.find(device=>normalize(device.name)===name)??null : null;
    if(nvidia) attached.add(nvidia.uuid??"index:"+nvidia.index);
    return {wddm,nvidia};
  });
  return {resolved,unmatchedNvidia:vendors.filter(device=>
    !attached.has(device.uuid??"index:"+device.index))};
}
