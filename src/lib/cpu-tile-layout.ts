/**
 * Dense logical CPU matrix geometry. The MATRIX is square (NxN), not the
 * individual traces. Every row and column consumes the entire usable viewport.
 *
 * Width and height are independent live measurements from ResizeObserver.
 * There are NO maximum tile dimensions or centered thumbnail-sized islands.
 * Only genuinely dense counts (not enough vertical pixels to plot a reading)
 * use bounded vertical overflow in Task's existing ScrollView.
 */
export type CpuTileLayout = {
  columns: number;
  rows: number;
  cellWidth: number;
  cellHeight: number;
  gap: number;
  inset: number;
  offsetX: number;
  width: number;
  height: number;
};
export type CpuTile = { index: number; x: number; y: number; width: number; height: number };

/** Bounded New York corner geometry for native Canvas CPU instruments.
 * Tiny tiles cannot retain a fixed radius without swallowing their plot. */
export function cpuTileCornerRadius(width: number, height: number): number {
  if (!Number.isFinite(width) || !Number.isFinite(height) ||
    width <= 0 || height <= 0) return 0;
  return Math.min(6, width / 4, height / 4);
}

const MATRIX_INSET = 4;
const MATRIX_GAP = 4;
const MIN_USEFUL_CELL_HEIGHT = 62;

export function cpuTileLayout(
  count: number,
  width: number,
  viewportHeight: number,
  requestedGap = MATRIX_GAP,
  requestedInset = MATRIX_INSET,
): CpuTileLayout {
  const cpus = Number.isFinite(count) ? Math.max(1, Math.floor(count)) : 1;
  const side = Math.ceil(Math.sqrt(cpus));
  const availableWidth = Number.isFinite(width) ? Math.max(1, width) : 1;
  const availableHeight = Number.isFinite(viewportHeight) ? Math.max(1, viewportHeight) : 1;
  const inset = Math.min(
    Number.isFinite(requestedInset) ? Math.max(0, requestedInset) : MATRIX_INSET,
    availableWidth / 8, availableHeight / 8,
  );
  // At extreme CPU counts a 4px gap could consume the whole viewport.
  // Preserve at least one display pixel per column rather than overflow X.
  const maximumGap = side > 1
    ? Math.max(0, (availableWidth - 2 * inset - side) / (side - 1)) : 0;
  const gap = Math.min(
    Number.isFinite(requestedGap) ? Math.max(0, requestedGap) : MATRIX_GAP,
    maximumGap,
  );

  // Subpixel cells are preferable to horizontal overflow at pathological
  // viewport widths / processor counts. Normal cells remain full CSS pixels.
  const cellWidth = (availableWidth - 2 * inset - (side - 1) * gap) / side;
  const fittedHeight = (availableHeight - 2 * inset - (side - 1) * gap) / side;
  const cellHeight = Math.max(MIN_USEFUL_CELL_HEIGHT, fittedHeight);
  const height = 2 * inset + side * cellHeight + (side - 1) * gap;

  return {
    columns: side, rows: side, cellWidth, cellHeight, gap, inset,
    // Tiles fill from inset to inset. No max-width and no centering voids.
    offsetX: inset,
    width: 2 * inset + side * cellWidth + (side - 1) * gap,
    height,
  };
}

export function cpuTileRect(layout: CpuTileLayout, index: number): CpuTile {
  return {
    index,
    x: layout.offsetX + (index % layout.columns) * (layout.cellWidth + layout.gap),
    y: layout.inset + Math.floor(index / layout.columns) * (layout.cellHeight + layout.gap),
    width: layout.cellWidth,
    height: layout.cellHeight,
  };
}

export function hitCpuTile(
  layout: CpuTileLayout, x: number, y: number, count: number,
): CpuTile | null {
  if (!Number.isFinite(x) || !Number.isFinite(y)
    || x < layout.offsetX || y < layout.inset) return null;
  const dx = x - layout.offsetX, dy = y - layout.inset;
  const col = Math.floor(dx / (layout.cellWidth + layout.gap));
  const row = Math.floor(dy / (layout.cellHeight + layout.gap));
  if (col < 0 || row < 0 || col >= layout.columns || row >= layout.rows) return null;
  const index = row * layout.columns + col;
  if (index >= count) return null;
  const tile = cpuTileRect(layout, index);
  if (x >= tile.x + tile.width || y >= tile.y + tile.height) return null;
  return tile;
}
