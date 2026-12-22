/**
 * Pure presentation helpers for the Hardware tab: sensor grouping, threshold
 * ink, trend-meter scales, watchlist pinning and provider status. No sampling,
 * no stores, no React; everything here is unit-tested in
 * tests/hardware-presentation.test.mjs.
 */

export const HARDWARE_PIN_LIMIT = 12;

export type SensorGroupId =
  "temperature" | "load" | "clock" | "power" | "fan" | "voltage" | "data" | "other";

/** Display order of sensor groups in the table. */
export const SENSOR_GROUPS: readonly { id: SensorGroupId; label: string }[] = [
  { id: "temperature", label: "Temperature" },
  { id: "load", label: "Load" },
  { id: "clock", label: "Clock" },
  { id: "power", label: "Power" },
  { id: "fan", label: "Fan / control" },
  { id: "voltage", label: "Voltage" },
  { id: "data", label: "Data / throughput" },
  { id: "other", label: "Other" },
];

export function sensorGroupId(kind: string): SensorGroupId {
  switch (kind) {
    case "Temperature": return "temperature";
    case "Load": return "load";
    case "Clock": case "Frequency": return "clock";
    case "Power": case "Current": return "power";
    case "Fan": case "Control": return "fan";
    case "Voltage": return "voltage";
    case "Data": case "SmallData": case "Throughput": return "data";
    default: return "other";
  }
}

export type SensorGroup<T> = { id: SensorGroupId; label: string; sensors: T[] };

/** Group in display order; empty groups are omitted, sensor order is stable within a group. */
export function groupSensors<T extends { kind: string }>(sensors: readonly T[]): SensorGroup<T>[] {
  const buckets = new Map<SensorGroupId, T[]>();
  for (const sensor of sensors) {
    const id = sensorGroupId(sensor.kind);
    const list = buckets.get(id);
    if (list) list.push(sensor); else buckets.set(id, [sensor]);
  }
  return SENSOR_GROUPS.flatMap(group => {
    const list = buckets.get(group.id);
    return list ? [{ id: group.id, label: group.label, sensors: list }] : [];
  });
}

export type ThresholdLevel = "normal" | "warn" | "danger";
export type Threshold = { level: ThresholdLevel; label: string };

const NORMAL: Threshold = { level: "normal", label: "" };

/**
 * Threshold ink. Temperature is read in degrees Celsius (the native unit);
 * Load in percent. The label is always shown as a title/icon so colour is never
 * the only signal.
 */
export function sensorThreshold(kind: string, value: number | null | undefined,
  unit = ""): Threshold {
  if (value === null || value === undefined || !Number.isFinite(value)) return NORMAL;
  if (kind === "Temperature" && (unit === "" || unit === "°C" || unit === "C")) {
    if (value >= 95) return { level: "danger", label: "Critical temperature (95 °C or higher)" };
    if (value >= 85) return { level: "warn", label: "High temperature (85 °C or higher)" };
  }
  if (kind === "Load" && (unit === "" || unit === "%") && value >= 95)
    return { level: "warn", label: "Saturated (95 % or higher)" };
  return NORMAL;
}

/** Trend meter scale: Load %, Control % and Temperature on a 0-100 °C scale only. */
export function sensorMeter(kind: string, value: number | null | undefined,
  unit = ""): { value: number; max: number } | null {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  if (kind === "Load" || kind === "Control") {
    if (unit !== "" && unit !== "%") return null;
    return { value, max: 100 };
  }
  if (kind === "Temperature") {
    if (unit !== "" && unit !== "°C" && unit !== "C") return null;
    return { value, max: 100 };
  }
  return null;
}

export function sensorHasMeter(kind: string): boolean {
  return kind === "Load" || kind === "Control" || kind === "Temperature";
}

/** Pin or unpin an id, preserving order. Returns the same array when the cap blocks a pin. */
export function togglePinned(pinned: readonly string[], id: string,
  limit = HARDWARE_PIN_LIMIT): readonly string[] {
  if (pinned.includes(id)) return pinned.filter(item => item !== id);
  if (pinned.length >= limit) return pinned;
  return [...pinned, id];
}

export function canPin(pinned: readonly string[], id: string, limit = HARDWARE_PIN_LIMIT): boolean {
  return pinned.includes(id) || pinned.length < limit;
}

/** Index after a roving-focus key, or -1 when the key is not a navigation key. */
export function nextSensorIndex(key: string, index: number, count: number): number {
  if (count <= 0) return -1;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  const from = index < 0 ? 0 : index;
  if (key === "ArrowDown") return Math.min(count - 1, index < 0 ? 0 : from + 1);
  if (key === "ArrowUp") return Math.max(0, from - 1);
  return -1;
}

export type ProviderStatus = { tone: "ok" | "warn" | "neutral"; label: string; live: boolean };

export function providerStatus(input: { providers: number; connecting: boolean; native: boolean }): ProviderStatus {
  if (input.providers > 0)
    return { tone: "ok", live: true,
      label: "Live · " + input.providers + (input.providers === 1 ? " provider" : " providers") };
  if (!input.native) return { tone: "neutral", live: false, label: "Native telemetry only" };
  if (input.connecting) return { tone: "neutral", live: false, label: "Connecting" };
  return { tone: "warn", live: false, label: "Providers unavailable" };
}

/** Provider-qualified, human-readable hardware id (drops the internal store prefix). */
export function displayHardwareId(id: string): string {
  return id.replace(/^ohm:|^lhm:|^nvml:/, "");
}
