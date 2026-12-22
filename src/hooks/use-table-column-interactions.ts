import { useCallback, useEffect, useRef, type KeyboardEvent, type MouseEvent, type PointerEvent, type RefObject } from "react";
import { columnInsertionIndex, moveTableColumn } from "../lib/table-columns";

type Layout = { tracks: string; minWidth: number | string };
type Options<K extends string> = {
  gridRef: RefObject<HTMLElement | null>;
  headerSelector: string;
  columns: readonly K[];
  widths: Partial<Record<K, number>>;
  onChangeColumns: (columns: K[]) => void;
  onChangeWidths: (widths: Partial<Record<K, number>>) => void;
  onOpenMenu: (x: number, y: number, key?: K) => void;
  onSort: (key: K) => void;
  clampWidth: (key: K, width: number) => number;
  /** Processes uses independently resizable CSS var tracks; Services uses
   * direct px tracks. Both use the same pointer/keyboard and rAF state machine. */
  cssColumnVariables?: boolean;
  /** Must return the same CSS grid used in the header and body. */
  layoutFor: (cols: readonly K[], widths: Partial<Record<K, number>>) => Layout;
};

/**
 * Shared desktop table interaction controller for Processes and Services.
 *
 * - Native pointer scrolling / TanStack row virtualization stay untouched.
 * - One document listener set per active drag/resize (never per row).
 * - Drag does one cached geometry read, then one compositor-only rAF write.
 * - Resize previews only CSS variables/grid tracks in rAF; React + storage
 *   update exactly once on commit, never for intermediate pointer positions.
 * - Keyboard drag, resizer keyboard, context menu on header gutters all agree.
 * - Cancel, lost window focus, and component unmount restore styles/listeners.
 */
export function useTableColumnInteractions<K extends string>({
  gridRef, headerSelector, columns, widths, onChangeColumns, onChangeWidths,
  onOpenMenu, onSort, clampWidth, layoutFor,
  cssColumnVariables = true,
}: Options<K>) {
  const dragCancelRef = useRef<(() => void) | null>(null);
  const resizeCancelRef = useRef<(() => void) | null>(null);
  const suppressSort = useRef<{key: K; until: number} | null>(null);
  const latestWidths = useRef(widths);
  latestWidths.current = widths;

  const preview = useCallback((key: K, value: number | undefined,
    pending: Partial<Record<K, number>>) => {
    const grid = gridRef.current;
    if (!grid) return;
    const property = "--task-column-" + key;
    if (cssColumnVariables) {
      if (value === undefined) grid.style.removeProperty(property);
      else grid.style.setProperty(property, value + "px");
    }
    const layout = layoutFor(columns, pending);
    grid.style.setProperty("--task-grid-columns", layout.tracks);
    grid.style.minWidth = typeof layout.minWidth === "number"
      ? layout.minWidth + "px" : layout.minWidth;
  }, [gridRef, columns, layoutFor, cssColumnVariables]);

  const restoreWidth = useCallback((key: K, width: number | null) => {
    resizeCancelRef.current?.();
    const next = {...latestWidths.current};
    if (width === null) delete next[key];
    else next[key] = clampWidth(key, width);
    latestWidths.current = next;
    preview(key, next[key], next);
    onChangeWidths(next);
  }, [clampWidth, onChangeWidths, preview]);

  const beginResize = useCallback((event: PointerEvent<HTMLElement>, key: K) => {
    if (event.button !== 0 || dragCancelRef.current) return;
    const header = event.currentTarget.closest<HTMLElement>('[role="columnheader"]');
    if (!header) return;
    event.preventDefault();
    event.stopPropagation();
    resizeCancelRef.current?.();
    const id = event.pointerId;
    const startX = event.clientX;
    const initialWidth = header.getBoundingClientRect().width;
    const oldCursor = document.body.style.cursor;
    const oldSelect = document.body.style.userSelect;
    const initial = latestWidths.current[key];
    let current = initialWidth;
    let frame = 0;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    const paint = () => {
      frame = 0;
      const pending = {...latestWidths.current,[key]:current};
      preview(key, current, pending);
    };
    const move = (e: globalThis.PointerEvent) => {
      if (e.pointerId !== id) return;
      current = clampWidth(key, initialWidth + e.clientX - startX);
      if (!frame) frame = requestAnimationFrame(paint);
    };
    const cleanup = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("blur", cancel);
      window.removeEventListener("keydown", escape, true);
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      document.body.style.cursor = oldCursor;
      document.body.style.userSelect = oldSelect;
      resizeCancelRef.current = null;
    };
    const cancel = () => {
      cleanup();
      preview(key, initial, latestWidths.current);
    };
    const escape = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault(); e.stopPropagation(); cancel();
    };
    const finish = (e: globalThis.PointerEvent) => {
      if (e.pointerId !== id) return;
      move(e);
      cleanup();
      restoreWidth(key, current);
    };
    resizeCancelRef.current = cancel;
    window.addEventListener("pointermove", move, {passive: true});
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("blur", cancel);
    window.addEventListener("keydown", escape, true);
  }, [clampWidth, preview, restoreWidth]);

  const resizeByKey = useCallback((event: KeyboardEvent<HTMLElement>, key: K) => {
    if (event.key === "Home") {
      event.preventDefault(); event.stopPropagation();
      restoreWidth(key, null);
      return;
    }
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
    event.preventDefault(); event.stopPropagation();
    const current = latestWidths.current[key] ??
      event.currentTarget.closest<HTMLElement>('[role="columnheader"]')?.getBoundingClientRect().width ?? 100;
    restoreWidth(key, current + (event.key === "ArrowRight" ? 1 : -1) * (event.shiftKey ? 24 : 8));
  }, [restoreWidth]);

  const sortClick = useCallback((key: K) => {
    if (suppressSort.current?.key === key && performance.now() < suppressSort.current.until) {
      suppressSort.current = null;
      return;
    }
    onSort(key);
  }, [onSort]);

  const columnKeyDown = useCallback((event: KeyboardEvent<HTMLElement>, key: K) => {
    if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
      event.preventDefault(); event.stopPropagation();
      const bounds = event.currentTarget.getBoundingClientRect();
      onOpenMenu(bounds.left + Math.min(70, bounds.width / 2), bounds.bottom, key);
      return;
    }
    if (!(event.altKey && event.shiftKey) ||
      !["ArrowLeft","ArrowRight"].includes(event.key)) return;
    event.preventDefault(); event.stopPropagation();
    const index = columns.indexOf(key);
    if (index < 0) return;
    const next = Math.max(0, Math.min(columns.length - 1,
      index + (event.key === "ArrowLeft" ? -1 : 1)));
    if (index !== next) onChangeColumns(moveTableColumn(columns, key, next));
  }, [columns, onChangeColumns, onOpenMenu]);

  const beginDrag = useCallback((event: PointerEvent<HTMLElement>, key: K) => {
    if (event.button !== 0 || event.pointerType === "touch" ||
      dragCancelRef.current || resizeCancelRef.current) return;
    const cell = event.currentTarget.closest<HTMLElement>("[data-column-key]");
    const header = cell?.parentElement;
    if (!cell || !header) return;
    const nodes = Array.from(header.querySelectorAll<HTMLElement>("[data-column-key]"));
    const source = columns.indexOf(key);
    if (source < 0 || nodes.length !== columns.length) return;
    const rectangles = nodes.map(node => node.getBoundingClientRect());
    const centers = rectangles.map(rect => rect.left + rect.width / 2);
    const remaining = rectangles.filter((_, index) => index !== source);
    const headerLeft = header.getBoundingClientRect().left;
    const initialX = event.clientX, initialY = event.clientY, pointerId = event.pointerId;
    const oldCursor = document.body.style.cursor, oldSelect = document.body.style.userSelect;
    let pointerX = initialX, active = false, target = source, frame = 0;
    const paint = () => {
      frame = 0;
      if (!active) return;
      cell.style.transform = "translate3d(" + (pointerX - initialX) + "px,0,0)";
      const edge = target >= remaining.length ?
        remaining.at(-1)?.right ?? rectangles[source].right : remaining[target].left;
      header.style.setProperty("--task-column-drop-x", (edge - headerLeft) + "px");
    };
    const move = (e: globalThis.PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      pointerX = e.clientX;
      if (!active) {
        if (Math.hypot(pointerX - initialX, e.clientY - initialY) < 5) return;
        active = true;
        cell.classList.add("is-dragging");
        header.dataset.reordering = "true";
        document.body.style.userSelect = "none";
        document.body.style.cursor = "grabbing";
      }
      e.preventDefault();
      target = columnInsertionIndex(source, centers, pointerX);
      if (!frame) frame = requestAnimationFrame(paint);
    };
    const cleanup = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("blur", cancel);
      window.removeEventListener("keydown", escape, true);
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      cell.style.removeProperty("transform");
      cell.classList.remove("is-dragging");
      header.removeAttribute("data-reordering");
      header.style.removeProperty("--task-column-drop-x");
      document.body.style.cursor = oldCursor;
      document.body.style.userSelect = oldSelect;
      dragCancelRef.current = null;
    };
    const finish = (e: globalThis.PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      if (active) {
        e.preventDefault();
        suppressSort.current = {key, until:performance.now()+400};
      }
      cleanup();
      if (active && source !== target) onChangeColumns(moveTableColumn(columns,key,target));
    };
    const cancel = () => {
      if (active) suppressSort.current = {key, until:performance.now()+400};
      cleanup();
    };
    const escape = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault(); e.stopPropagation(); cancel();
    };
    dragCancelRef.current = cancel;
    window.addEventListener("pointermove", move, {passive:false});
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("blur", cancel);
    window.addEventListener("keydown", escape, true);
  }, [columns, onChangeColumns]);

  const headerContextMenu = useCallback((event: MouseEvent<HTMLDivElement>) => {
    if (event.defaultPrevented) return;
    const header = gridRef.current?.querySelector<HTMLElement>(headerSelector);
    if (!header) return;
    const strip = header.getBoundingClientRect();
    const viewport = event.currentTarget.getBoundingClientRect();
    if (event.clientY < strip.top || event.clientY >= strip.bottom ||
      event.clientX < viewport.left || event.clientX >= viewport.right) return;
    const cell = event.target instanceof Element
      ? event.target.closest<HTMLElement>("[data-column-key]") : null;
    const key = cell && header.contains(cell) ? cell.dataset.columnKey as K : undefined;
    event.preventDefault(); event.stopPropagation();
    onOpenMenu(event.clientX, event.clientY, key);
  }, [gridRef, headerSelector, onOpenMenu]);

  useEffect(() => () => {
    dragCancelRef.current?.();
    resizeCancelRef.current?.();
  }, []);
  return {
    beginDrag, beginResize, resizeByKey, restoreWidth,
    columnKeyDown, sortClick, headerContextMenu,
  };
}
