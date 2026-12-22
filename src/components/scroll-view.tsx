import { useCallback, useEffect, useId, useLayoutEffect, useRef, type AriaRole, type HTMLAttributes, type ReactNode, type Ref } from "react";
import { cn } from "../lib/utils";
import { scrollbarGeometry, scrollFromThumbPointer, type ScrollGeometry } from "../lib/scroll-metrics";

export type ScrollAxis = "vertical" | "horizontal";

type Props = Pick<HTMLAttributes<HTMLDivElement>, "onPointerEnter" | "onPointerLeave" | "onFocus" | "onBlur" | "onContextMenu"> & {
  children: ReactNode;
  axis?: ScrollAxis;
  className?: string;
  viewportClassName?: string;
  viewportRef?: Ref<HTMLDivElement>;
  label: string;
  /** Optional sizing hint for virtualized content whose height changes without
   * normal DOM subtree insertion. Never consulted during scroll events. */
  contentSizeKey?: number;
  viewportTabIndex?: number;
  viewportRole?: AriaRole;
  viewportMultiSelectable?: boolean;
  viewportActiveDescendant?: string;
  viewportOnKeyDown?: HTMLAttributes<HTMLDivElement>["onKeyDown"];
};

const IDLE_MS = 850;

/**
 * Task's React port of OpenFork @opencode-ai/ui/scroll-view's overlay model.
 * The viewport remains a NATIVE scroll container so it retains GPU/OS wheel
 * scrolling, precision trackpads, inertial touch and TanStack Virtual's
 * DOM observer. Only the scrollbar *presentation* is custom.
 *
 * Thumb updates are rAF-batched imperative CSS transforms, not React state.
 * One stable ResizeObserver watches the viewport and its first content child.
 */
export function ScrollView({
  children, axis = "vertical", className, viewportClassName,
  viewportRef, label, contentSizeKey, viewportTabIndex = -1, viewportRole, viewportOnKeyDown, viewportMultiSelectable, viewportActiveDescendant,
  onPointerEnter, onPointerLeave, onFocus, onBlur, onContextMenu,
}: Props) {
  const id = useId().replaceAll(":", "");
  const root = useRef<HTMLDivElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const thumb = useRef<HTMLDivElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const frame = useRef<number>(0);
  const idleTimer = useRef<number>(0);
  const lastScroll = useRef(0);
  const hovered = useRef(false);
  const scrolling = useRef(false);
  const dragging = useRef<{ pointerId: number; grabOffset: number } | null>(null);
  const geometry = useRef<ScrollGeometry | null>(null);

  const assignViewport = useCallback((element: HTMLDivElement | null) => {
    viewport.current = element;
    if (typeof viewportRef === "function") viewportRef(element);
    else if (viewportRef) (viewportRef as { current: HTMLDivElement | null }).current = element;
  }, [viewportRef]);

  const reveal = useCallback(() => {
    if (!thumb.current || !root.current) return;
    const focused = document.activeElement === thumb.current;
    const visible = String(Boolean(geometry.current?.visible) &&
      (hovered.current || focused || scrolling.current || dragging.current !== null));
    if (thumb.current.dataset.visible !== visible) thumb.current.dataset.visible = visible;
  }, []);

  const sync = useCallback(() => {
    const view = viewport.current;
    const surface = root.current;
    const handle = thumb.current;
    if (!view || !surface || !handle) return;
    const vertical = axis === "vertical";
    const clientSize = vertical ? view.clientHeight : view.clientWidth;
    const scrollSize = vertical ? view.scrollHeight : view.scrollWidth;
    const offset = vertical ? view.scrollTop : view.scrollLeft;
    const trackSize = vertical ? surface.clientHeight : surface.clientWidth;
    const calculated = scrollbarGeometry(clientSize, scrollSize, offset, trackSize);
    geometry.current = calculated;
    const overflow = String(calculated.visible);
    if (surface.dataset.overflow !== overflow) surface.dataset.overflow = overflow;
    const size = calculated.thumbSize + "px";
    if (vertical) {
      if (handle.style.height !== size) handle.style.height = size;
    } else if (handle.style.width !== size) handle.style.width = size;
    const transform = vertical
      ? `translate3d(0, ${calculated.thumbStart}px, 0)`
      : `translate3d(${calculated.thumbStart}px, 0, 0)`;
    if (handle.style.transform !== transform) handle.style.transform = transform;
    const tab = calculated.visible ? 0 : -1;
    if (handle.tabIndex !== tab) handle.tabIndex = tab;
    const percentage = calculated.maximumScroll
      ? String(Math.round(100 * Math.max(0, Math.min(1, offset / calculated.maximumScroll)))) : "0";
    if (handle.getAttribute("aria-valuenow") !== percentage) handle.setAttribute("aria-valuenow", percentage);
    reveal();
  }, [axis, reveal]);

  const scheduleSync = useCallback(() => {
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      sync();
    });
  }, [sync]);

  const markScroll = useCallback(() => {
    scrolling.current = true;
    lastScroll.current = performance.now();
    reveal();
    if (idleTimer.current) return;
    const checkIdle = () => {
      const remaining = IDLE_MS - (performance.now() - lastScroll.current);
      if (remaining > 1) idleTimer.current = window.setTimeout(checkIdle, remaining);
      else {
        idleTimer.current = 0;
        scrolling.current = false;
        reveal();
      }
    };
    idleTimer.current = window.setTimeout(checkIdle, IDLE_MS);
  }, [reveal]);

  useEffect(() => {
    const view = viewport.current;
    if (!view) return;
    let observedChild: Element | null = null;
    const observer = new ResizeObserver(scheduleSync);
    observer.observe(view);
    if (root.current) observer.observe(root.current);
    const observeChild = () => {
      const next = view.firstElementChild;
      if (observedChild === next) return;
      if (observedChild) observer.unobserve(observedChild);
      observedChild = next;
      if (observedChild) observer.observe(observedChild);
      scheduleSync();
    };
    observeChild();
    const mutations = new MutationObserver(observeChild);
    mutations.observe(view, { childList: true });
    const focusChange = () => reveal();
    document.addEventListener("focusin", focusChange);
    document.addEventListener("focusout", focusChange);
    scheduleSync();
    return () => {
      observer.disconnect();
      mutations.disconnect();
      document.removeEventListener("focusin", focusChange);
      document.removeEventListener("focusout", focusChange);
      if (frame.current) cancelAnimationFrame(frame.current);
      window.clearTimeout(idleTimer.current);
      frame.current = 0;
      idleTimer.current = 0;
    };
  }, [scheduleSync, reveal]);

  useLayoutEffect(() => {
    scheduleSync();
  }, [contentSizeKey, axis, scheduleSync]);

  const setScroll = (position: number) => {
    const view = viewport.current;
    if (!view || !Number.isFinite(position)) return;
    if (axis === "vertical") view.scrollTop = position;
    else view.scrollLeft = position;
    scheduleSync();
  };

  const onThumbDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !geometry.current?.visible) return;
    event.preventDefault();
    event.stopPropagation();
    const bounds = event.currentTarget.getBoundingClientRect();
    dragging.current = {
      pointerId: event.pointerId,
      grabOffset: axis === "vertical" ? event.clientY - bounds.top : event.clientX - bounds.left,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
    event.currentTarget.dataset.dragging = "true";
    reveal();
  };
  const onThumbMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (dragging.current?.pointerId !== event.pointerId || !geometry.current) return;
    const bounds = root.current?.getBoundingClientRect();
    if (!bounds) return;
    const local = axis === "vertical" ? event.clientY - bounds.top : event.clientX - bounds.left;
    setScroll(scrollFromThumbPointer(local, dragging.current.grabOffset, geometry.current));
  };
  const onThumbEnd = (event: React.PointerEvent<HTMLDivElement>) => {
    if (dragging.current?.pointerId !== event.pointerId) return;
    dragging.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    event.currentTarget.dataset.dragging = "false";
    reveal();
  };
  const onCaptureLost = (event: React.PointerEvent<HTMLDivElement>) => {
    // Window deactivation, nested dialogs or OS intervention can cancel
    // capture without sending a matching up/cancel to the thumb.
    if (dragging.current?.pointerId !== event.pointerId) return;
    dragging.current = null;
    event.currentTarget.dataset.dragging = "false";
    reveal();
  };
  const onTrackDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !geometry.current?.visible || event.target !== event.currentTarget) return;
    event.preventDefault();
    event.stopPropagation();
    const bounds = root.current?.getBoundingClientRect();
    if (!bounds) return;
    const pointer = axis === "vertical" ? event.clientY - bounds.top : event.clientX - bounds.left;
    setScroll(scrollFromThumbPointer(pointer, geometry.current.thumbSize / 2, geometry.current));
    markScroll();
  };
  const onThumbKey = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const view = viewport.current;
    if (!view || !geometry.current?.visible) return;
    const vertical = axis === "vertical";
    const key = event.key;
    const delta = key === (vertical ? "ArrowDown" : "ArrowRight") ? 40
      : key === (vertical ? "ArrowUp" : "ArrowLeft") ? -40
      : key === "PageDown" ? (vertical ? view.clientHeight : view.clientWidth) * .8
      : key === "PageUp" ? -(vertical ? view.clientHeight : view.clientWidth) * .8
      : null;
    if (delta === null && key !== "Home" && key !== "End") return;
    event.preventDefault();
    event.stopPropagation();
    const target = key === "Home" ? 0 : key === "End" ? geometry.current.maximumScroll
      : (vertical ? view.scrollTop : view.scrollLeft) + (delta ?? 0);
    setScroll(Math.min(geometry.current.maximumScroll, Math.max(0, target)));
    markScroll();
  };

  return <div ref={root} className={cn("task-scroll-view", className)}
    data-axis={axis} data-overflow="false" data-scrollable
    onPointerEnter={event => { hovered.current = true; reveal(); onPointerEnter?.(event); }}
    onPointerLeave={event => { hovered.current = false; reveal(); onPointerLeave?.(event); }}
    onFocus={onFocus} onBlur={onBlur} onContextMenu={onContextMenu}>
    <div id={id} ref={assignViewport} className={cn("task-scroll-viewport", viewportClassName)}
      tabIndex={viewportTabIndex} role={viewportRole} aria-multiselectable={viewportMultiSelectable} aria-activedescendant={viewportActiveDescendant} onKeyDown={viewportOnKeyDown} onScroll={() => { markScroll(); scheduleSync(); }}>
      {children}
    </div>
    <div ref={track} className="task-scroll-track" aria-hidden="false"
      onPointerDown={onTrackDown}>
      <div ref={thumb} className="task-scroll-thumb" role="scrollbar"
        aria-label={label} aria-orientation={axis}
        aria-controls={id} aria-valuemin={0} aria-valuemax={100}
        aria-valuenow={0} data-visible="false" data-dragging="false"
        tabIndex={-1} onPointerDown={onThumbDown} onPointerMove={onThumbMove}
        onPointerUp={onThumbEnd} onPointerCancel={onThumbEnd}
        onLostPointerCapture={onCaptureLost} onKeyDown={onThumbKey}/>
    </div>
  </div>;
}
