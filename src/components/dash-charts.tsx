/**
 * Dash charts: one trend chart (1–4 series, one axis, crosshair + tooltip,
 * keyboard cursor) and the per-logical-CPU heatmap. Canvas for the marks, DOM
 * for text. Colours resolve from theme tokens at paint time, so every built-in
 * and custom theme applies. Marks follow docs/ui-workbench-v2.md §10.2.5.
 */
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type RefObject } from "react";
import { seriesGapAt, seriesGapMs, windowOf, type DashSeries } from "../lib/dash-model";
import { buildHeatmapGrid } from "../lib/dash-heatmap";
import type { DashLogical } from "../lib/dash-history";
import type { WbResourceTone } from "./ui/workbench";

export type TrendSeries = { id: string; label: string; tone: WbResourceTone; series: DashSeries; detail?: string };

const clockFormat = new Intl.DateTimeFormat(undefined,{hour:"2-digit",minute:"2-digit",second:"2-digit",hour12:false});
const clock = (ms:number) => clockFormat.format(ms);

/** Repaint when the theme changes (tokens are inline styles on <html>). */
function useThemeVersion(): number {
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const observer = new MutationObserver(() => setVersion(value => value + 1));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "data-theme-id", "style"] });
    return () => observer.disconnect();
  }, []);
  return version;
}

/** Resolve a CSS colour expression (var(), color-mix()) to a canvas-safe rgb() string. */
function useInk(host: RefObject<HTMLElement | null>, theme: number) {
  return useMemo(() => {
    const cache = new Map<string, string>();
    return (expression: string): string => {
      const element = host.current;
      if (!element) return "#888";
      const hit = cache.get(expression);
      if (hit) return hit;
      const probe = document.createElement("span");
      probe.style.cssText = "position:absolute;visibility:hidden;color:" + expression;
      element.appendChild(probe);
      const value = getComputedStyle(probe).color || "#888";
      probe.remove();
      cache.set(expression, value);
      return value;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [host, theme]);
}

function useCanvasSize(host: RefObject<HTMLElement | null>) {
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const element = host.current;
    if (!element) return;
    const measure = () => {
      const rect = element.getBoundingClientRect();
      setSize(previous => previous.width === Math.round(rect.width) && previous.height === Math.round(rect.height)
        ? previous : { width: Math.round(rect.width), height: Math.round(rect.height) });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [host]);
  return size;
}

function prepare(canvas: HTMLCanvasElement | null, width: number, height: number): CanvasRenderingContext2D | null {
  if (!canvas || width <= 0 || height <= 0) return null;
  const dpr = Math.max(1, window.devicePixelRatio || 1);
  const pixelWidth = Math.round(width * dpr), pixelHeight = Math.round(height * dpr);
  if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) { canvas.width = pixelWidth; canvas.height = pixelHeight; }
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);
  return ctx;
}

const toneInk = (tone: WbResourceTone) => "var(--wb-tone-" + tone + ")";

// All dashboard history timestamps are immutable and the system projection
// shares them across CPU and memory. Calculate the median cadence once per
// timestamp array, not once per chart/clock render.
const gapCache=new WeakMap<readonly number[],number>();
function cachedGap(series:DashSeries):number {
  let gap=gapCache.get(series.at);
  if(gap===undefined){gap=seriesGapMs(series);gapCache.set(series.at,gap);}
  return gap;
}

/** Coalesce high-rate pointer input to a display frame and read layout once. */
function useFramePointer(onPoint:(x:number,y:number,width:number)=>void) {
  const callback=useRef(onPoint);
  useLayoutEffect(()=>{callback.current=onPoint;},[onPoint]);
  const pending=useRef<{host:HTMLDivElement;x:number;y:number}|null>(null);
  const frame=useRef(0);
  const cancel=useCallback(()=>{
    if(frame.current) cancelAnimationFrame(frame.current);
    frame.current=0;pending.current=null;
  },[]);
  useEffect(()=>cancel,[cancel]);
  const move=useCallback((event:PointerEvent<HTMLDivElement>)=>{
    pending.current={host:event.currentTarget,x:event.clientX,y:event.clientY};
    if(frame.current) return;
    frame.current=requestAnimationFrame(()=>{
      frame.current=0;
      const point=pending.current;pending.current=null;
      if(!point||!point.host.isConnected) return;
      const rect=point.host.getBoundingClientRect();
      callback.current(point.x-rect.left,point.y-rect.top,rect.width);
    });
  },[]);
  return {move,cancel};
}

function useChartVisibility(host:RefObject<HTMLElement|null>):boolean {
  const [visible,setVisible]=useState(true);
  useEffect(()=>{
    const element=host.current;
    if(!element||typeof IntersectionObserver==="undefined") return;
    const observer=new IntersectionObserver(entries=>setVisible(entries[0]?.isIntersecting??true));
    observer.observe(element);
    return ()=>observer.disconnect();
  },[host]);
  return visible;
}

function nearestIndex(at: readonly number[], time: number): number {
  if (!at.length) return -1;
  let low = 0, high = at.length - 1;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (at[middle] < time) low = middle + 1; else high = middle;
  }
  return low > 0 && Math.abs(at[low - 1] - time) <= Math.abs(at[low] - time) ? low - 1 : low;
}

/* ---------------- Trend chart ---------------- */

export const DashTrendChart = memo(function DashTrendChart({ series, now, windowMs, domain, format, formatTip, height, label }: {
  series: readonly TrendSeries[];
  now: number; windowMs: number;
  domain: readonly [number, number];
  /** Axis tick text. */
  format: (value: number) => string;
  /** Tooltip value text (defaults to format). */
  formatTip?: (value: number) => string;
  /** CSS px; omit to fill the parent's height. */
  height?: number;
  /** Accessible summary, e.g. "CPU, last 5 minutes: now 23%, peak 71%". */
  label: string;
}) {
  const host = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const tip = useRef<HTMLDivElement>(null);
  const live = useRef<HTMLSpanElement>(null);
  const overlay = useRef<HTMLCanvasElement>(null);
  const theme = useThemeVersion();
  const ink = useInk(host, theme);
  const { width, height: measured } = useCanvasSize(host);
  const [cursor, setCursor] = useState<number | null>(null);
  const keyboard = useRef(false);
  const visible=useChartVisibility(host);
  const [low,high]=domain;
  const view = useMemo(() => series.map(item => ({ ...item, data: windowOf(item.series, now, windowMs), gap: cachedGap(item.series) })),
    [series, now, windowMs]);
  const primary = view.find(item => item.data.at.length) ?? null;

  useEffect(() => {
    if(!visible) return;
    const ctx = prepare(canvas.current, width, measured);
    if (!ctx) return;
    const top = 13, bottom = measured - 1, plot = Math.max(1, bottom - top);
    const start = now - windowMs;
    const x = (time: number) => (time - start) / windowMs * width;
    const y = (value: number) => bottom - (Math.min(high, Math.max(low, value)) - low) / (high - low || 1) * plot;
    // Recessive furniture: three solid hairlines, tick text sitting on each.
    ctx.lineWidth = 1;
    ctx.strokeStyle = ink("var(--wb-line-soft)");
    ctx.fillStyle = ink("var(--wb-fg-muted)");
    ctx.font = "10.5px " + getComputedStyle(host.current!).fontFamily;
    ctx.textBaseline = "bottom";
    for (const value of [low, (low + high) / 2, high]) {
      const row = Math.round(y(value)) + .5;
      ctx.beginPath(); ctx.moveTo(0, row); ctx.lineTo(width, row); ctx.stroke();
      ctx.fillText(format(value), 2, row - 2);
    }
    const thin = view.length >= 3;
    for (const item of view) {
      const color = ink(toneInk(item.tone));
      const { at, values } = item.data;
      ctx.strokeStyle = color; ctx.fillStyle = color;
      ctx.lineJoin = "round"; ctx.lineCap = "round";
      ctx.lineWidth = thin ? 1.5 : 1.75;
      let runStart = -1;
      const flush = (end: number) => {
        if (runStart < 0) return;
        if (end === runStart) {
          ctx.globalAlpha = 1;
          ctx.beginPath(); ctx.arc(x(at[runStart]), y(values[runStart]), 1.5, 0, Math.PI * 2); ctx.fill();
        } else {
          if (view.length === 1) {
            ctx.globalAlpha = .1;
            ctx.beginPath(); ctx.moveTo(x(at[runStart]), bottom);
            for (let i = runStart; i <= end; i++) ctx.lineTo(x(at[i]), y(values[i]));
            ctx.lineTo(x(at[end]), bottom); ctx.closePath(); ctx.fill();
          }
          ctx.globalAlpha = 1;
          ctx.beginPath(); ctx.moveTo(x(at[runStart]), y(values[runStart]));
          for (let i = runStart + 1; i <= end; i++) ctx.lineTo(x(at[i]), y(values[i]));
          ctx.stroke();
        }
        runStart = -1;
      };
      for (let i = 0; i < at.length; i++) {
        const value = values[i];
        if (!Number.isFinite(value)) { flush(i - 1); continue; }
        if (runStart >= 0 && at[i] - at[i - 1] > seriesGapAt(item.data,i,item.gap)) flush(i - 1);
        if (runStart < 0) runStart = i;
      }
      flush(at.length - 1);
    }
    ctx.globalAlpha = 1;
  }, [view, width, measured, low,high, now, windowMs, ink, format,visible]);

  // Pointer/keyboard inspection must not replay the retained trend geometry.
  // The transparent overlay owns only the end markers and crosshair.
  useEffect(() => {
    if(!visible) return;
    const ctx = prepare(overlay.current, width, measured);
    if (!ctx) return;
    const top = 13, bottom = measured - 1, plot = Math.max(1, bottom - top);
    const start = now - windowMs;
    const x = (time: number) => (time - start) / windowMs * width;
    const y = (value: number) => bottom - (Math.min(high, Math.max(low, value)) - low) / (high - low || 1) * plot;
    const surface = ink("var(--wb-surface)");
    for (const item of view) {
      const { at, values } = item.data;
      const color = ink(toneInk(item.tone));
      // Live end marker: only when the newest reading is current.
      const last = at.length - 1;
      if (last >= 0 && Number.isFinite(values[last]) && now - at[last] <= seriesGapAt(item.data,last,item.gap) && cursor === null) {
        ctx.globalAlpha = 1;
        ctx.fillStyle = surface; ctx.beginPath(); ctx.arc(x(at[last]), y(values[last]), 4.5, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = color; ctx.beginPath(); ctx.arc(x(at[last]), y(values[last]), 2.75, 0, Math.PI * 2); ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
    const tipElement = tip.current;
    if (cursor === null || !tipElement) { if (tipElement) tipElement.hidden = true; return; }
    const cursorX = Math.round(x(cursor)) + .5;
    ctx.strokeStyle = ink("var(--wb-fg-muted)"); ctx.globalAlpha = .55; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(cursorX, top - 4); ctx.lineTo(cursorX, bottom); ctx.stroke();
    ctx.globalAlpha = 1;
    // Tooltip: values lead, names follow, line keys. textContent only.
    tipElement.replaceChildren();
    const time = document.createElement("time");
    time.textContent = clock(cursor);
    tipElement.append(time);
    const spoken: string[] = [clock(cursor)];
    for (const item of view) {
      const index = nearestIndex(item.data.at, cursor);
      const value = index >= 0 && Math.abs(item.data.at[index] - cursor) <= item.gap ? item.data.values[index] : Number.NaN;
      const row = document.createElement("div");
      row.className = "dash-tip-row";
      const key = document.createElement("i");
      key.style.color = toneInk(item.tone);
      const strong = document.createElement("strong");
      strong.textContent = Number.isFinite(value) ? (formatTip ?? format)(value) : "—";
      const name = document.createElement("span");
      name.textContent = item.label;
      row.append(key, strong, name);
      tipElement.append(row);
      spoken.push(item.label + " " + strong.textContent);
      if (Number.isFinite(value)) {
        const color = ink(toneInk(item.tone));
        ctx.fillStyle = surface; ctx.beginPath(); ctx.arc(x(item.data.at[index]), y(value), 4.5, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = color; ctx.beginPath(); ctx.arc(x(item.data.at[index]), y(value), 2.75, 0, Math.PI * 2); ctx.fill();
      }
    }
    tipElement.hidden = false;
    const tipWidth = tipElement.offsetWidth, tipHeight = tipElement.offsetHeight;
    const left = cursorX + 12 + tipWidth > width ? cursorX - 12 - tipWidth : cursorX + 12;
    tipElement.style.left = Math.max(0, left) + "px";
    tipElement.style.top = Math.max(0, Math.min(measured - tipHeight, top)) + "px";
    if (keyboard.current && live.current) live.current.textContent = spoken.join(", ");
  }, [view, width, measured, low,high, now, windowMs, cursor, ink, format, formatTip,visible]);

  const pointer=useFramePointer((x,_y,width)=>{
    keyboard.current = false;
    const time = now - windowMs + x / Math.max(1,width) * windowMs;
    if (!primary) { setCursor(null); return; }
    const index = nearestIndex(primary.data.at, time);
    setCursor(index >= 0 && Math.abs(primary.data.at[index] - time) <= primary.gap ? primary.data.at[index] : time);
  });
  const clearCursor=()=>{pointer.cancel();setCursor(null);};

  const onKeyDown = useCallback((event: KeyboardEvent<HTMLDivElement>) => {
    if (!primary) return;
    const times = primary.data.at;
    const current = cursor === null ? times.length : nearestIndex(times, cursor);
    let next: number | null = null;
    if (event.key === "ArrowLeft") next = Math.max(0, current - 1);
    else if (event.key === "ArrowRight") next = Math.min(times.length - 1, current + 1);
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = times.length - 1;
    else if (event.key === "Escape" && cursor !== null) { event.preventDefault(); event.stopPropagation(); pointer.cancel();setCursor(null); return; }
    else return;
    event.preventDefault();
    pointer.cancel();
    keyboard.current = true;
    setCursor(times[next] ?? null);
  }, [primary, cursor,pointer.cancel]);

  return <div ref={host} className="dash-chart" role="img" aria-label={label} tabIndex={0}
    style={height != null ? { height } as CSSProperties : undefined}
    onPointerMove={pointer.move} onPointerLeave={clearCursor} onBlur={clearCursor} onKeyDown={onKeyDown}>
    <canvas ref={canvas} aria-hidden="true"/>
    <canvas ref={overlay} aria-hidden="true" style={{ pointerEvents: "none" }}/>
    <div ref={tip} className="dash-tip" hidden aria-hidden="true"/>
    <span ref={live} className="wb-sr" aria-live="polite"/>
  </div>;
});

/* ---------------- Per-logical-CPU heatmap ---------------- */

/**
 * Rows are logical processors (0 at the top), columns are equal-time buckets
 * across the window, ink is the CPU tone on a single-hue opacity ramp
 * (sequential: more is darker on light themes, brighter on dark). Empty
 * buckets stay the inset colour: no sample is never 0 %.
 */
export const CoreHeatmap = memo(function CoreHeatmap({ logical, now, windowMs, maxHeight = 104, label }: {
  logical: DashLogical; now: number; windowMs: number; maxHeight?: number; label: string;
}) {
  const host = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const tip = useRef<HTMLDivElement>(null);
  const theme = useThemeVersion();
  const ink = useInk(host, theme);
  const { width } = useCanvasSize(host);
  const [hover, setHover] = useState<{ x: number; y: number } | null>(null);
  const visible=useChartVisibility(host);
  const pointer=useFramePointer((x,y)=>setHover({x,y}));
  const cores = logical.frames.length ? logical.frames[logical.frames.length - 1].length : 0;
  // Whole-pixel rows up to 6px; many-core machines fall back to fractional rows within maxHeight.
  const fit = cores ? maxHeight / cores : 0;
  const rowHeight = fit >= 2 ? Math.min(6, Math.floor(fit)) : fit;
  const height = Math.round(rowHeight * cores);
  const COLUMN = 3;
  const grid = useMemo(() => {
    const columns = Math.max(1, Math.floor(width / COLUMN));
    if(!visible||!width||!cores) return null;
    return buildHeatmapGrid(logical,now,windowMs,columns,cores);
  }, [logical, now, windowMs, width, cores,visible]);

  useEffect(() => {
    if(!visible||!grid) return;
    const ctx = prepare(canvas.current, width, height);
    if (!ctx || !cores) return;
    ctx.fillStyle = ink("var(--wb-tone-cpu)");
    const gap = rowHeight >= 4 ? 1 : 0;
    for (let slot=0;slot<grid.occupied.length;slot++) {
      const column=grid.occupied[slot];
      for (let core = 0; core < cores; core++) {
        const cell=slot*cores+core, count=grid.counts[cell];
        if (!count) continue;
        const value = grid.sums[cell] / count;
        ctx.globalAlpha = .07 + .93 * Math.pow(value / 100, .75);
        ctx.fillRect(column * COLUMN, core * rowHeight, COLUMN - .5, rowHeight - gap);
      }
    }
    ctx.globalAlpha = 1;
  }, [grid, width, height, rowHeight, cores, ink,visible]);

  useEffect(() => {
    const element = tip.current;
    if (!element) return;
    if (!visible || !hover || !cores || !grid) { element.hidden = true; return; }
    const column = Math.min(grid.columns - 1, Math.floor(hover.x / COLUMN));
    const core = Math.min(cores - 1, Math.floor(hover.y / Math.max(1, rowHeight)));
    const slot=grid.slots[column];
    if(slot===undefined||slot<0||core<0){element.hidden=true;return;}
    const cell=slot*cores+core;
    const count = grid.counts[cell];
    if (!count) { element.hidden = true; return; }
    element.replaceChildren();
    const time = document.createElement("time");
    time.textContent = clock(grid.ends[cell]);
    const row = document.createElement("div");
    row.className = "dash-tip-row";
    const key = document.createElement("i");
    key.style.color = toneInk("cpu");
    const strong = document.createElement("strong");
    strong.textContent = Math.round(grid.sums[cell] / count) + "%";
    const name = document.createElement("span");
    name.textContent = "CPU " + core;
    row.append(key, strong, name);
    element.append(time, row);
    element.hidden = false;
    const left = hover.x + 12 + element.offsetWidth > width ? hover.x - 12 - element.offsetWidth : hover.x + 12;
    element.style.left = Math.max(0, left) + "px";
    element.style.top = Math.max(0, Math.min(height - element.offsetHeight, hover.y - 10)) + "px";
  }, [hover, grid, cores, rowHeight, width, height,visible]);

  if (!cores) return null;
  return <div ref={host} className="dash-heatmap" role="img" aria-label={label} style={{ height }}
    onPointerMove={pointer.move}
    onPointerLeave={()=>{pointer.cancel();setHover(null);}}>
    <canvas ref={canvas} aria-hidden="true"/>
    <div ref={tip} className="dash-tip" hidden aria-hidden="true"/>
  </div>;
});
