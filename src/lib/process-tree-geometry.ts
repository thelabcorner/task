import { outlineGuideSegments, type TreeGuide } from "./process-tree.ts";

/** One coordinate system for every row of the virtualized process tree.
 * Absolute rows share an integer height, so these open-ended SVG paths meet
 * exactly at virtual row boundaries without reliance on CSS pseudo-elements.
 */
export const TREE_INDENT = 12;
// Compact solid-zinc disclosure box. Keep branch connectors precisely aligned
// with the control's center; icon spacing is handled separately in CSS.
export const TREE_DISCLOSURE = 14;
export const TREE_MAX_VISIBLE_DEPTH = 10;
// Place the 1px SVG rail on the same optical center as the disclosure.
const MID = TREE_DISCLOSURE / 2 + 0.5;

export type TreeRailGeometry = {
  width: number;
  disclosureX: number;
  path: string;
  clipped: boolean;
};

/** SVG path notation is in CSS px. The coordinates remain invariant for
 *  headerless dense (30px) and standard (36px) table rows. */
export function treeRailGeometry(
  depth: number,
  guides: TreeGuide | null,
  lastSibling: boolean,
  hasChildren: boolean,
  expanded: boolean,
  height: number,
): TreeRailGeometry {
  const actual = Number.isFinite(depth) ? Math.max(0, Math.trunc(depth)) : 0;
  const visible = Math.min(actual, TREE_MAX_VISIBLE_DEPTH);
  const rowHeight = Number.isFinite(height) ? Math.max(1, height) : 30;
  const middle = rowHeight / 2;
  const parts: string[] = [];
  const line = (x: number, from: number, to: number) => {
    parts.push(`M${x} ${from}V${to}`);
  };

  // Keep only nearest ancestors in a deep hierarchy; never create thousands
  // of DOM elements or exceed the name column's useful display area.
  const ancestorSlots = visible > 0 ? visible - 1 : 0;
  const ancestor = outlineGuideSegments(guides, ancestorSlots);
  for (let index = 0; index < ancestor.length; index++) {
    if (ancestor[index]) line(MID + index * TREE_INDENT, 0, rowHeight);
  }

  if (visible > 0) {
    const branchX = MID + (visible - 1) * TREE_INDENT;
    line(branchX, 0, lastSibling ? middle : rowHeight);
    parts.push(`M${branchX} ${middle}H${visible * TREE_INDENT + TREE_DISCLOSURE / 2}`);
  }

  if (hasChildren && expanded && actual < TREE_MAX_VISIBLE_DEPTH) {
    // Critical: parent-to-first-child continuity starts at the parent's
    // midpoint, including a root process with no visible ancestry guides.
    line(MID + visible * TREE_INDENT, middle, rowHeight);
  }

  return {
    width: visible * TREE_INDENT + TREE_DISCLOSURE,
    disclosureX: visible * TREE_INDENT,
    path: parts.join(" "),
    clipped: actual > TREE_MAX_VISIBLE_DEPTH,
  };
}
