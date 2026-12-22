/**
 * Time-axis ticks for the scrollable telemetry graphs.
 *
 * Live: relative labels at equal divisions ("−60s … now"), as before.
 * History: wall-clock aligned ticks that scroll with the data; the step is the
 * smallest "nice" interval whose pixel pitch is at least `minPitchPx`. Clock
 * text follows the user's locale (12 h or 24 h).
 */
const NICE_STEPS_MS = [
  1_000, 2_000, 5_000, 10_000, 15_000, 30_000,
  60_000, 120_000, 300_000, 600_000, 900_000, 1_800_000,
  3_600_000, 7_200_000, 10_800_000, 21_600_000,
];
const MONTHS = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];

export type AxisTick = { at: number; x: number; label: string; emphasis: boolean };

export function niceStep(spanMs: number, widthPx: number, minPitchPx = 72): number {
  if (!(spanMs > 0) || !(widthPx > 0)) return NICE_STEPS_MS[NICE_STEPS_MS.length - 1];
  const minStep = spanMs * minPitchPx / widthPx;
  return NICE_STEPS_MS.find(step => step >= minStep) ?? NICE_STEPS_MS[NICE_STEPS_MS.length - 1];
}

// The user's locale decides 12 h vs 24 h, matching every other time in the app
// ("Last sample 8:49:45 PM"). Formatters are created once; formatting is hot.
const TICK_SECONDS = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit", second: "2-digit" });
const TICK_MINUTES = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const FULL_CLOCK = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit", second: "2-digit" });

/**
 * Axis tick clock in the user's locale, without the AM/PM marker (ticks are
 * dense; the reading's "as of" and tooltips carry the full time). Seconds only
 * when the step is finer than a minute.
 */
export function clockLabel(at: number, stepMs: number): string {
  const format = stepMs < 60_000 ? TICK_SECONDS : TICK_MINUTES;
  return format.formatToParts(at)
    .filter(part => part.type !== "dayPeriod")
    .map(part => part.value).join("").trim();
}

export const dateLabel = (at: number): string => {
  const d = new Date(at);
  return MONTHS[d.getMonth()] + " " + d.getDate();
};

/** Absolute wall-clock ticks for the window ending at `endAt`. Local midnight shows the date. */
export function absoluteTicks(endAt: number, spanMs: number, widthPx: number, minPitchPx = 72): AxisTick[] {
  const step = niceStep(spanMs, widthPx, minPitchPx);
  const start = endAt - spanMs;
  // Align to the local clock (timezone offset), not to UTC epoch multiples.
  const offset = new Date(start).getTimezoneOffset() * 60_000;
  const first = Math.ceil((start - offset) / step) * step + offset;
  const ticks: AxisTick[] = [];
  for (let at = first; at <= endAt; at += step) {
    const d = new Date(at);
    const midnight = d.getHours() === 0 && d.getMinutes() === 0 && d.getSeconds() === 0;
    ticks.push({
      at, x: (at - start) * widthPx / spanMs,
      label: midnight ? dateLabel(at) : clockLabel(at, step),
      emphasis: midnight,
    });
  }
  return ticks;
}

/** Relative labels while live: left, middle and "now". */
export function relativeLabels(spanMs: number): [string, string, string] {
  const fmt = (ms: number) => {
    const s = Math.round(ms / 1000);
    if (s < 120) return "−" + s + "s";
    const m = Math.round(s / 60);
    if (m < 120) return "−" + m + "m";
    return "−" + Math.round(m / 60) + "h";
  };
  return [fmt(spanMs), fmt(spanMs / 2), "now"];
}

/** Hover / tooltip / "as of" time in the user's locale (date prefix if not today). */
export function pointTimeLabel(at: number, now = Date.now()): string {
  const d = new Date(at), today = new Date(now);
  const clock = FULL_CLOCK.format(at);
  return d.toDateString() === today.toDateString() ? clock : dateLabel(at) + " " + clock;
}
