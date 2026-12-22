/**
 * Task Workbench v2 primitives. Presentation only: no fetching, no telemetry
 * ownership. Styles live in src/workbench.css; see docs/ui-workbench-v2.md.
 *
 * Every Processes / Performance / Hardware surface composes these so the three
 * tabs read as one product: 32px pane headers, 22px group headers, 26px rows,
 * 24px controls, 24px footers, hairlines, tabular numerals.
 */
import { useSuggestions, type CompletionProps } from "./use-suggestions";
import { Fragment, useRef, type ButtonHTMLAttributes, type CSSProperties, type KeyboardEvent, type ReactNode, type Ref } from "react";
import { ChevronRight, Copy, Cpu, Gpu, HardDrive, MemoryStick, Microchip, Network, Search, X } from "lucide-react";
import { cn } from "../../lib/utils";

export type WbTone = "neutral" | "ok" | "warn" | "danger" | "info";
export type WbResourceTone = "cpu" | "memory" | "disk" | "network" | "gpu";

/* ---------------- Pane chrome ---------------- */

export function PaneHeader({ title, count, children, className, titleId }: {
  title?: ReactNode; count?: ReactNode; children?: ReactNode; className?: string; titleId?: string;
}) {
  return <div className={cn("wb-pane-header", className)}>
    {title != null && <h2 className="wb-pane-title" id={titleId}>
      <span>{title}</span>{count != null && <span className="wb-count">{count}</span>}
    </h2>}
    {children}
  </div>;
}

export function PaneFooter({ children, end, className }: {
  children?: ReactNode; end?: ReactNode; className?: string;
}) {
  return <footer className={cn("wb-pane-footer", className)}>
    {children}
    {end != null && <span className="wb-footer-end">{end}</span>}
  </footer>;
}

/** Joins footer/meta fragments with a faint middle dot. Falsy parts are skipped. */
export function DotList({ parts }: { parts: readonly ReactNode[] }) {
  const shown = parts.filter(part => part !== null && part !== undefined && part !== false && part !== "");
  return <>{shown.map((part, index) => <Fragment key={index}>
    {index > 0 && <span className="wb-dot-sep" aria-hidden="true"/>}
    <span>{part}</span>
  </Fragment>)}</>;
}

export function ToolbarSeparator() {
  return <span className="wb-sep" role="separator" aria-orientation="vertical"/>;
}

/* ---------------- Group header ---------------- */

/** 22px run header. Pass onToggle to make it a disclosure (aria-expanded). */
export function GroupHeader({ label, count, expanded, onToggle, controls, actions, className, flush }: {
  label: ReactNode; count?: ReactNode;
  expanded?: boolean; onToggle?: () => void; controls?: string;
  actions?: ReactNode; className?: string; flush?: boolean;
}) {
  const body = <>
    {onToggle && <ChevronRight className="wb-chevron" aria-hidden="true"/>}
    <span className="wb-group-label">{label}</span>
    {count != null && <span className="wb-count">{count}</span>}
  </>;
  return <div className={cn("wb-group", flush && "is-flush", className)}>
    {onToggle
      ? <button type="button" className="wb-group-toggle" aria-expanded={!!expanded}
          aria-controls={controls} onClick={onToggle}>{body}</button>
      : body}
    {actions != null && <span className="wb-group-actions">{actions}</span>}
  </div>;
}

/* ---------------- Property rows ---------------- */

export function PropertyRow({ label, children, meta, copy, onCopy, stacked, action, title, className, style }: {
  label: ReactNode; children: ReactNode; meta?: ReactNode;
  /** Text copied by the hover/focus copy action. */
  copy?: string; onCopy?: (value: string) => void;
  /** Label above value, full width (paths, hashes, command lines). */
  stacked?: boolean; action?: ReactNode; title?: string; className?: string; style?: CSSProperties;
}) {
  const labelText = typeof label === "string" ? label : "value";
  return <div className={cn("wb-prop", stacked && "is-stacked", className)} title={title} style={style}>
    <span className="wb-prop-label">{label}</span>
    <span className="wb-prop-value">{children}{meta != null && <small className="wb-prop-meta">{meta}</small>}</span>
    {(action != null || (copy != null && onCopy)) && <span className="wb-prop-action">
      {action}
      {copy != null && onCopy && <IconButton size="sm" label={"Copy " + labelText.toLowerCase()}
        onClick={() => onCopy(copy)}><Copy aria-hidden="true"/></IconButton>}
    </span>}
  </div>;
}

/** Path rendered mono: directory muted, basename in base ink, breaks only after separators. */
export function PathValue({ path, className }: { path: string; className?: string }) {
  const cut = Math.max(path.lastIndexOf("\\"), path.lastIndexOf("/"));
  const dir = cut >= 0 ? path.slice(0, cut + 1) : "";
  const base = cut >= 0 ? path.slice(cut + 1) : path;
  const segments = dir.split(/(?<=[\\/])/);
  return <span className={cn("wb-path", className)} title={path}>
    {dir && <span className="wb-path-dir">{segments.map((segment, index) =>
      <Fragment key={index}>{segment}<wbr/></Fragment>)}</span>}
    <span className="wb-path-base">{base}</span>
  </span>;
}

/* ---------------- Stats ---------------- */

export type StatItem = { label: ReactNode; value: ReactNode; meta?: ReactNode; tone?: WbResourceTone; title?: string };

export function StatStrip({ items, label, className, plain, minWidth }: {
  items: readonly StatItem[]; label?: string; className?: string; plain?: boolean; minWidth?: number;
}) {
  return <div className={cn("wb-stats", plain && "is-plain", className)} role="group" aria-label={label}
    style={minWidth ? { "--wb-stat-min": minWidth + "px" } as CSSProperties : undefined}>
    {items.map((item, index) => <div className="wb-stat" key={index} title={item.title}>
      <span className="wb-stat-label">{item.tone && <span className="wb-swatch" data-tone={item.tone} aria-hidden="true"/>}{item.label}</span>
      <strong className="wb-stat-value">{item.value}</strong>
      {item.meta != null && <span className="wb-stat-meta">{item.meta}</span>}
    </div>)}
  </div>;
}

/* ---------------- Small atoms ---------------- */

/** One glyph per resource kind, shared by every rail and list (13px, muted). */
export function ResourceIcon({ kind, size = 13 }: { kind: WbResourceTone | "board"; size?: number }) {
  const Icon = kind === "cpu" ? Cpu : kind === "memory" ? MemoryStick : kind === "disk" ? HardDrive
    : kind === "network" ? Network : kind === "gpu" ? Gpu : Microchip;
  return <Icon className="wb-resource-icon" size={size} strokeWidth={1.7} aria-hidden="true"/>;
}

export function Chip({ tone = "neutral", children, title, icon }: {
  tone?: WbTone; children: ReactNode; title?: string; icon?: ReactNode;
}) {
  return <span className="wb-chip" data-tone={tone} title={title}>{icon}<span>{children}</span></span>;
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="wb-kbd">{children}</kbd>;
}

/** Decorative inline bar. The adjacent number stays the authoritative reading. */
export function Meter({ value, max = 100, tone, width, title }: {
  value: number | null | undefined; max?: number; tone?: WbResourceTone | "warn" | "danger";
  width?: number | string; title?: string;
}) {
  const ratio = value == null || !Number.isFinite(value) || max <= 0 ? 0 : Math.max(0, Math.min(1, value / max));
  return <span className="wb-meter" data-tone={tone} aria-hidden="true" title={title}
    style={{ "--wb-meter": (ratio * 100).toFixed(2) + "%",
      ...(width != null ? { "--wb-meter-width": typeof width === "number" ? width + "px" : width } : {}) } as CSSProperties}>
    <i/>
  </span>;
}

export function IconButton({ label, size, pressed, className, children, ref, ...props }: {
  label: string; size?: "sm"; pressed?: boolean; ref?: Ref<HTMLButtonElement>;
} & Omit<ButtonHTMLAttributes<HTMLButtonElement>, "aria-label">) {
  return <button ref={ref} type="button" className={cn("wb-icon-btn", size === "sm" && "is-sm", className)}
    aria-label={label} title={props.title ?? label} aria-pressed={pressed} {...props}>{children}</button>;
}

export function WbButton({ variant, size, className, children, ref, ...props }: {
  variant?: "ghost" | "outline" | "primary" | "danger"; size?: "sm"; ref?: Ref<HTMLButtonElement>;
} & ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button ref={ref} type="button" className={cn("wb-btn",
    variant && variant !== "ghost" && "is-" + variant, size === "sm" && "is-sm", className)} {...props}>{children}</button>;
}

/* ---------------- Inputs ---------------- */

export function SearchField({
  value, onChange, placeholder, label, inputRef, shortcut, onKeyDown, className,
  suggestions, processes, clearLabel = "Clear search", children, invalid, describedBy, count, searchType = "text",
}: {
  value: string; onChange: (value: string) => void; placeholder: string; label: string;
  inputRef?: Ref<HTMLInputElement>; shortcut?: ReactNode;
  onKeyDown?: (event: KeyboardEvent<HTMLInputElement>) => void; className?: string;
  clearLabel?: string; children?: ReactNode; invalid?: boolean; describedBy?: string;
  count?: number; searchType?: "text" | "search";
} & CompletionProps) {
  const field = useRef<HTMLDivElement>(null);
  const completion = useSuggestions(field, value, onChange, { suggestions, processes }, label);
  const focus = () => field.current?.querySelector("input")?.focus({ preventScroll: true });
  return <div ref={field} className={cn("wb-search", className)}
    data-filled={value.length > 0 || undefined}
    onMouseDown={event => {
      if (event.button !== 0 || (event.target as Element).closest("input,button")) return;
      event.preventDefault();
      focus();
    }}>
    <Search aria-hidden="true"/>
    <input ref={inputRef} type={searchType} aria-label={label} placeholder={placeholder} value={value}
      aria-invalid={invalid || undefined} aria-describedby={describedBy}
      autoComplete="off" spellCheck={false} autoCapitalize="off"
      {...completion.props}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
          event.stopPropagation();
          return;
        }
        if (completion.keys(event)) return;
        onKeyDown?.(event);
        if (event.defaultPrevented) return;
        if (event.key === "Escape") {
          event.stopPropagation();
          event.preventDefault();
          if (value) onChange("");
          else event.currentTarget.blur();
        }
      }}/>
    {value && count != null && !invalid && <span className="wb-search-count"
      title={count === 1 ? "1 match" : count.toLocaleString() + " matches"}>{count.toLocaleString()}</span>}
    {value
      ? <IconButton size="sm" label={clearLabel} title="Clear search (Esc)"
          onMouseDown={event => event.preventDefault()}
          onClick={() => { completion.close(); focus(); onChange(""); }}><X aria-hidden="true"/></IconButton>
      : shortcut != null ? <Kbd>{shortcut}</Kbd> : null}
    {completion.popup}
    {children}
  </div>;
}

export type SegmentOption<T extends string | number> = { value: T; label: ReactNode; title?: string; disabled?: boolean };

export function Segmented<T extends string | number>({ value, options, onChange, label, className }: {
  value: T; options: readonly SegmentOption<T>[]; onChange: (value: T) => void; label: string; className?: string;
}) {
  return <div className={cn("wb-seg", className)} role="group" aria-label={label}>
    {options.map(option => <button key={String(option.value)} type="button"
      aria-pressed={option.value === value} title={option.title} disabled={option.disabled}
      onClick={() => onChange(option.value)}>{option.label}</button>)}
  </div>;
}

/* ---------------- Empty states ---------------- */

/** Utility states collapse to one 28px row. */
export function EmptyRow({ icon, children, role = "status" }: { icon?: ReactNode; children: ReactNode; role?: string }) {
  return <div className="wb-empty-row" role={role}>{icon}<span>{children}</span></div>;
}

/** Compact blank pane: small glyph, one title line, one body line, optional key legend. */
export function EmptyState({ icon, title, children, keys }: {
  icon?: ReactNode; title: ReactNode; children?: ReactNode;
  keys?: readonly (readonly [ReactNode, ReactNode])[];
}) {
  return <div className="wb-empty">
    {icon}
    <strong className="wb-empty-title">{title}</strong>
    {children != null && <p>{children}</p>}
    {keys && keys.length > 0 && <div className="wb-keys">
      {keys.map(([key, text], index) => <Fragment key={index}><span>{key}</span><span>{text}</span></Fragment>)}
    </div>}
  </div>;
}

/* ---------------- Loading (§9) ----------------
   Spinner      inline, short work at the point of action
   BusyLabel    spinner + verb phrase ("Checking signature"), role=status
   Skeleton     one placeholder block; SkeletonRows mirrors a table/list
   ProgressLine background refresh of a surface that already shows data
   SurfaceLoading Suspense / first-load placeholder for a whole surface
   WarmingLabel sampler warming (needs a 2nd sample): breathing dot + text
   Never spin a semantic icon (RefreshCw etc.); swap it for <Spinner/>. */

/** Fluent-style progress ring. Decorative: pair it with visible text. */
export function Spinner({ size, className }: { size?: number; className?: string }) {
  return <svg className={cn("wb-spinner", className)} viewBox="0 0 16 16" aria-hidden="true" focusable="false"
    style={size != null ? { "--wb-spinner-size": size + "px" } as CSSProperties : undefined}>
    <circle className="wb-spinner-track" cx="8" cy="8" r="6.25"/>
    <circle className="wb-spinner-arc" cx="8" cy="8" r="6.25" pathLength={100} transform="rotate(-90 8 8)"/>
  </svg>;
}

/** Inline busy state: spinner + a verb phrase naming the work. Announced politely once. */
export function BusyLabel({ children, className, title, reveal }: {
  children: ReactNode; className?: string; title?: string; reveal?: boolean;
}) {
  return <span className={cn("wb-busy", reveal && "wb-reveal", className)} role="status" title={title}>
    <Spinner size={12}/><span>{children}</span>
  </span>;
}

export function Skeleton({ width, height, round, className }: {
  width?: number | string; height?: number | string; round?: boolean; className?: string;
}) {
  const unit = (value: number | string) => typeof value === "number" ? value + "px" : value;
  return <span aria-hidden="true" className={cn("wb-skel", round && "is-round", className)}
    style={{ ...(width != null ? { "--wb-skel-w": unit(width) } : {}),
      ...(height != null ? { "--wb-skel-h": unit(height) } : {}) } as CSSProperties}/>;
}

// Deterministic widths (no Math.random): placeholders never jitter between renders.
const SKELETON_SPREAD = [0.86, 0.62, 0.74, 0.55, 0.92, 0.68, 0.8, 0.58, 0.71, 0.64, 0.88, 0.6];

/**
 * Placeholder rows that mirror the final grid. columns is a CSS
 * grid-template-columns value; the first cell is the label column (varied
 * width), later cells are numeric (short, right-aligned).
 */
export function SkeletonRows({ rows = 8, columns = "minmax(0,1fr) 56px 56px", rowHeight, label, className, left }: {
  rows?: number; columns?: string; rowHeight?: number; label: string; className?: string; left?: boolean;
}) {
  const count = Math.max(1, columns.trim().split(/\s+(?![^(]*\))/).length);
  return <div className={cn("wb-skel-rows wb-reveal", className)} role="status" aria-busy="true" aria-label={label}
    style={{ "--wb-skel-cols": columns, ...(rowHeight ? { "--wb-skel-row": rowHeight + "px" } : {}) } as CSSProperties}>
    {Array.from({ length: rows }, (_, row) => <div key={row} className={cn("wb-skel-row", left && "is-left")}>
      {Array.from({ length: count }, (_, cell) => <Skeleton key={cell}
        width={cell === 0 ? Math.round(SKELETON_SPREAD[row % SKELETON_SPREAD.length] * 100) + "%"
          : Math.round(22 + SKELETON_SPREAD[(row + cell * 5) % SKELETON_SPREAD.length] * 22) + "px"}/>)}
    </div>)}
  </div>;
}

/** Indeterminate hairline unless alue (0–100) is given. */
export function ProgressLine({ value, label, overlay, className }: {
  value?: number; label: string; overlay?: boolean; className?: string;
}) {
  const determinate = value != null && Number.isFinite(value);
  const clamped = determinate ? Math.max(0, Math.min(100, value)) : undefined;
  return <span role="progressbar" aria-label={label}
    aria-valuemin={determinate ? 0 : undefined} aria-valuemax={determinate ? 100 : undefined}
    aria-valuenow={clamped != null ? Math.round(clamped) : undefined}
    className={cn("wb-progress", determinate && "is-determinate", overlay && "is-overlay", className)}
    style={clamped != null ? { "--wb-progress-value": clamped + "%" } as CSSProperties : undefined}/>;
}

/**
 * Whole-surface placeholder for Suspense fallbacks and first loads. Title is a
 * verb phrase ("Opening Flight Recorder"), detail says what is being waited on.
 * Reveals after --wb-reveal-delay so fast chunk loads never flash.
 */
export function SurfaceLoading({ title, children, center, className }: {
  title: ReactNode; children?: ReactNode; center?: boolean; className?: string;
}) {
  return <div className={cn("wb-loading wb-reveal", center && "is-center", className)} role="status" aria-live="polite" aria-busy="true">
    <strong className="wb-loading-title"><Spinner/>{title}</strong>
    {children != null && <p>{children}</p>}
  </div>;
}

/**
 * Sampler warming (a rate needs a second sample): breathing accent dot + text.
 * Never a spinner, never 0. `live` makes the text a polite status region; omit
 * it when an ancestor already is one or the label sits inside a button.
 */
export function WarmingLabel({ children, live, className, title }: {
  children: ReactNode; live?: boolean; className?: string; title?: string;
}) {
  return <span className={cn("wb-warming", className)} role={live ? "status" : undefined} title={title}>
    <span className="wb-live-dot is-warming" aria-hidden="true"/><span>{children}</span>
  </span>;
}
