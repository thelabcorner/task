// Runtime icon is derived from the actual product mark, not a second palette.
// Work only on theme changes; never on the monitor/render sampling path.
import { invoke } from "@tauri-apps/api/core";

export const TASK_ICON_SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256] as const;
type Frame = { size: number; png: string };
type Mark = { background: string; border: string; ink: string; paths: string[]; lineWidth: number };

function readMark(): Mark | undefined {
  const mark = document.querySelector<HTMLElement>(".product-mark");
  const svg = mark?.querySelector("svg");
  if (!mark || !svg) return;
  const paths = Array.from(svg.querySelectorAll("path"), path => path.getAttribute("d") ?? "");
  if (!paths.length || paths.some(path => !path)) return;
  const style = getComputedStyle(mark);
  return {
    background: style.backgroundColor,
    border: style.borderTopColor,
    ink: getComputedStyle(svg).color,
    paths,
    lineWidth: Number(svg.getAttribute("stroke-width")) || 1.8,
  };
}

function rasterize(mark: Mark, size: number): Frame {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Task icon canvas unavailable");
  // A touch of transparent breathing room makes the rounded tile work on
  // either Windows taskbar color. Preserve its proportions at larger sizes;
  // compensate optically for the tiny 16–24px shell renditions.
  const inset = Math.max(0.5, size * 0.045);
  const side = size - 2 * inset;
  const radius = side * 0.2;
  ctx.beginPath();
  ctx.roundRect(inset, inset, side, side, radius);
  ctx.fillStyle = mark.background;
  ctx.fill();
  const borderWidth = Math.max(0.8, side / 25);
  ctx.beginPath();
  ctx.roundRect(inset + borderWidth / 2, inset + borderWidth / 2,
    side - borderWidth, side - borderWidth, Math.max(0, radius - borderWidth / 2));
  ctx.strokeStyle = mark.border;
  ctx.lineWidth = borderWidth;
  ctx.stroke();
  const glyphSize = side * (size <= 24 ? 0.80 : 17 / 25);
  const scale = glyphSize / 24;
  ctx.translate((size - glyphSize) / 2, (size - glyphSize) / 2);
  ctx.scale(scale, scale);
  ctx.strokeStyle = mark.ink;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.lineWidth = Math.max(mark.lineWidth, 1.1 / scale);
  for (const path of mark.paths) ctx.stroke(new Path2D(path));
  return { size, png: canvas.toDataURL("image/png").split(",")[1] };
}

let timer: ReturnType<typeof setTimeout> | undefined;
let pending: { preview: boolean } | undefined;
let running = false;
let lastApplied = "";
let lastPersisted = "";

async function drain(): Promise<void> {
  if (running || !pending) return;
  const { preview } = pending;
  pending = undefined;
  running = true;
  try {
    const mark = readMark();
    if (!mark) return;
    const key = JSON.stringify(mark);
    if (key === lastApplied && (preview || key === lastPersisted)) return;
    const frames = TASK_ICON_SIZES.map(size => rasterize(mark, size));
    await invoke("set_task_window_icon", { frames, persist: !preview });
    lastApplied = key;
    if (!preview) lastPersisted = key;
  } catch (error) {
    // Optional cosmetics must never compromise the process-monitor rescue path.
    console.warn("Task window icon update failed", error);
  } finally {
    running = false;
    if (pending && timer === undefined) void drain();
  }
}

/** Coalesce color-picker drags and serialize native updates (last theme wins). */
export function scheduleTaskWindowIcon(preview = false): void {
  if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) return;
  if (timer !== undefined) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = undefined;
    pending = { preview };
    void drain();
  }, preview ? 160 : 40);
}
