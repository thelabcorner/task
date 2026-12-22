export const DEFAULT_INSPECTOR_WIDTH = 266;
export const MIN_INSPECTOR_WIDTH = 218;
export const MAX_INSPECTOR_WIDTH = 460;
export const MIN_INSPECTOR_TABLE_WIDTH = 700;

/** Protect the Processes work surface instead of keying the dock solely to
 * viewport width. Wider inspector choices switch to an overlay sooner.
 * A pure calculation prevents resize-observer layout feedback loops.
 */
export function shouldOverlayInspector(
  windowWidth: number, inspectorWidth: number,
  sidebarWidth = 46,
  minimumTableWidth = MIN_INSPECTOR_TABLE_WIDTH,
): boolean {
  if (!Number.isFinite(windowWidth) || windowWidth <= 0) return false;
  return windowWidth - sidebarWidth - clampInspectorWidth(inspectorWidth) < minimumTableWidth;
}

/** Deliberately bounded even for corrupted preference values. */
export function clampInspectorWidth(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_INSPECTOR_WIDTH;
  return Math.max(MIN_INSPECTOR_WIDTH, Math.min(MAX_INSPECTOR_WIDTH, Math.round(value)));
}

export function readInspectorWidth(storage?: Pick<Storage, "getItem">): number {
  try {
    const stored = (storage ?? localStorage).getItem("task.inspectorWidth");
    return stored ? clampInspectorWidth(Number(stored)) : DEFAULT_INSPECTOR_WIDTH;
  } catch { return DEFAULT_INSPECTOR_WIDTH; }
}
