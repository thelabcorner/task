/**
 * Task Manager-compatible physical-disk chart semantics.
 *
 * Disk active time (%) and disk transfer (bytes/second) are independent
 * Windows counters. A missing active-time rate is NOT replaced by throughput,
 * a missing rate is NOT zero, and only the native source's actual capture time
 * is appended. This module performs no polling or OS access.
 */
export type DiskGraphSample = {
  instance: string;
  activePercent: number | null;
  readBytesPerSec: number | null;
  writeBytesPerSec: number | null;
};
export type DiskGraphSeries = Record<string, number[]>;

const finiteNonnegative = (v: number | null) =>
  v !== null && Number.isFinite(v) && v >= 0;
const observed = (v: number | null) => finiteNonnegative(v) ? v! : Number.NaN;

export function appendPhysicalDiskGraphSample(
  previous: Readonly<DiskGraphSeries>,
  disk: DiskGraphSample,
  capturedAt: number,
  capacity = 90,
): DiskGraphSeries {
  if (!Number.isSafeInteger(capacity) || capacity < 1 || capacity > 360)
    throw new RangeError("Invalid physical disk history capacity");
  if (!disk.instance || disk.instance.length > 192 || /[\u0000-\u001f]/.test(disk.instance) ||
      !Number.isSafeInteger(capturedAt) || capturedAt <= 0) return {...previous};

  const active = finiteNonnegative(disk.activePercent) ? disk.activePercent! : Number.NaN;
  const read = observed(disk.readBytesPerSec);
  const write = observed(disk.writeBytesPerSec);
  const clock = "time:disk:" + disk.instance;
  const priorTimes = previous[clock] ?? [];
  // Once the physical disk has been observed, a complete counter outage is
  // a genuine unavailable acquisition and must introduce a NaN gap.
  // Before any valid counter exists, do not invent a phantom disk history.
  if (![active, read, write].some(Number.isFinite) && !priorTimes.length)
    return {...previous};
  // Reused acquisition clocks are one observation, never extra graph points.
  if (priorTimes.length && capturedAt <= priorTimes[priorTimes.length - 1]) {
    return {...previous};
  }

  const append = (key: string, value: number): number[] =>
    [...(previous[key] ?? []).slice(-(capacity - 1)), value];
  return {
    ...previous,
    ["disk:" + disk.instance]: append("disk:" + disk.instance, active),
    ["disk:read:" + disk.instance]: append("disk:read:" + disk.instance, read),
    ["disk:write:" + disk.instance]: append("disk:write:" + disk.instance, write),
    [clock]: append(clock, capturedAt),
  };
}
