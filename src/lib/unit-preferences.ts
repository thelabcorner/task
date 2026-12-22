import { useSyncExternalStore } from "react";

export type SizeMode = "iec" | "si" | "MiB" | "MB" | "GiB" | "GB";
export type RateMode = "iec-bytes" | "si-bytes" | "si-bits" | "MiBps" | "MBps" | "Mbps";
export type TemperatureMode = "c" | "f" | "both";
export type UnitPreferences = { size: SizeMode; rate: RateMode; temperature: TemperatureMode };
export const DEFAULT_UNITS: UnitPreferences = { size: "iec", rate: "iec-bytes", temperature: "c" };
export const SIZE_MODES: readonly SizeMode[] = ["iec","si","MiB","MB","GiB","GB"];
export const RATE_MODES: readonly RateMode[] = ["iec-bytes","si-bytes","si-bits","MiBps","MBps","Mbps"];
export const TEMPERATURE_MODES: readonly TemperatureMode[] = ["c","f","both"];
const KEY = "task.units.v1";

export function parseUnitPreferences(json: string | null): UnitPreferences {
  try {
    if (!json || json.length > 300) return DEFAULT_UNITS;
    const parsed: unknown = JSON.parse(json);
    if (!parsed || typeof parsed !== "object") return DEFAULT_UNITS;
    const p = parsed as Record<string, unknown>;
    return {
      size: SIZE_MODES.includes(p.size as SizeMode) ? p.size as SizeMode : DEFAULT_UNITS.size,
      rate: RATE_MODES.includes(p.rate as RateMode) ? p.rate as RateMode : DEFAULT_UNITS.rate,
      temperature: TEMPERATURE_MODES.includes(p.temperature as TemperatureMode)
        ? p.temperature as TemperatureMode : DEFAULT_UNITS.temperature,
    };
  } catch { return DEFAULT_UNITS; }
}
let current: UnitPreferences | null = null;
const listeners = new Set<() => void>();
export function getUnitPreferences(): UnitPreferences {
  if (!current) {
    try { current = parseUnitPreferences(localStorage.getItem(KEY)); }
    catch { current = DEFAULT_UNITS; }
  }
  return current;
}
export function useUnits(): UnitPreferences {
  return useSyncExternalStore(cb => { listeners.add(cb); return () => { listeners.delete(cb); }; },
    getUnitPreferences, () => DEFAULT_UNITS);
}
export function setUnits(changes: Partial<UnitPreferences>): void {
  const now = getUnitPreferences();
  const next = { ...now, ...changes };
  const result = parseUnitPreferences(JSON.stringify(next));
  if (JSON.stringify(result) === JSON.stringify(now)) return;
  current = result;
  try { localStorage.setItem(KEY, JSON.stringify(result)); } catch { /* session only */ }
  listeners.forEach(listener => listener());
}
// Thousands of numeric cells can be formatted every snapshot tick. Calling
// Number#toLocaleString with freshly allocated options repeatedly constructs
// locale formatters in V8. There are only three valid precision combinations;
// reuse their immutable Intl formatters while preserving the exact presentation.
const integerFormatter = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 0, minimumFractionDigits: 0,
});
const optionalTenthFormatter = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 1, minimumFractionDigits: 0,
});
const mandatoryTenthFormatter = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 1, minimumFractionDigits: 1,
});
function fixed(value: number, units = false): string {
  if (Math.abs(value) >= 100) return integerFormatter.format(value);
  return (units ? mandatoryTenthFormatter : optionalTenthFormatter).format(value);
}
function magnitude(value: number, base: number, units: readonly string[]): string {
  let amount = value, index = 0;
  while (amount >= base && index < units.length - 1) { amount /= base; index++; }
  return fixed(amount, index !== 0) + " " + units[index];
}
export function formatSize(value: number, mode: SizeMode = "iec"): string {
  if (!Number.isFinite(value) || value < 0) return "—";
  if (mode === "iec") return magnitude(value, 1024, ["B","KiB","MiB","GiB","TiB","PiB"]);
  if (mode === "si") return magnitude(value, 1000, ["B","kB","MB","GB","TB","PB"]);
  const factor = mode === "MiB" ? 1024 ** 2 : mode === "GiB" ? 1024 ** 3
    : mode === "MB" ? 1e6 : 1e9;
  return fixed(value / factor) + " " + mode;
}
export function formatRate(value: number, mode: RateMode = "iec-bytes"): string {
  if (!Number.isFinite(value) || value < 0) return "—";
  if (mode === "iec-bytes") return formatSize(value, "iec") + "/s";
  if (mode === "si-bytes") return formatSize(value, "si") + "/s";
  if (mode === "si-bits") return magnitude(value * 8, 1000,
    ["bps","kbps","Mbps","Gbps","Tbps"]);
  const factor = mode === "MiBps" ? 1024 ** 2 : mode === "MBps" ? 1e6 : 1e6 / 8;
  return fixed(value / factor) + " " + (mode === "MiBps" ? "MiB/s" : mode === "MBps" ? "MB/s" : "Mbps");
}
export function formatTemperature(celsius: number | null | undefined, mode: TemperatureMode = "c"): string {
  if (celsius == null || !Number.isFinite(celsius) || celsius < -273.15) return "—";
  const c = fixed(celsius) + " °C";
  const f = fixed(celsius * 9 / 5 + 32) + " °F";
  return mode === "c" ? c : mode === "f" ? f : c + " / " + f;
}
