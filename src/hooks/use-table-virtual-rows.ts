import {useCallback, useEffect, type RefObject} from "react";
import {useVirtualizer} from "@tanstack/react-virtual";

/**
 * One TanStack Virtual adapter for the Processes and Services grids.
 * Native ScrollView owns the scrollbar/viewport, TanStack owns the window.
 * Keys track domain identity (not index) through sort/filter changes.
 */
export function useTableVirtualRows<T, K extends string | number>({
  rows, viewportRef, pitch, getKey, itemKeys, overscan = 6,
}: {
  rows: readonly T[];
  viewportRef: RefObject<HTMLDivElement | null>;
  pitch: number;
  getKey: (item: T) => K;
  /** Stable identity order independent of new metric row references. */
  itemKeys?: readonly K[];
  overscan?: number;
}) {
  const getScrollElement = useCallback(() => viewportRef.current, [viewportRef]);
  const estimateSize = useCallback(() => pitch, [pitch]);
  const keySource= itemKeys??rows;
  const getItemKey = useCallback((index: number) => itemKeys?itemKeys[index]:getKey((keySource as readonly T[])[index]), [getKey,keySource,itemKeys]);
  const virtual = useVirtualizer({
    count: rows.length, getScrollElement, estimateSize, getItemKey, overscan,
  });
  useEffect(() => {
    virtual.measure();
  }, [pitch, virtual]);
  return virtual;
}
