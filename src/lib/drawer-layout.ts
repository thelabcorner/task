export const DRAWER_MIN = 140;
export const DRAWER_MAX = 500;
export const DRAWER_DEFAULT = 230;
export function clampDrawerHeight(value: number): number {
  if (!Number.isFinite(value)) return DRAWER_DEFAULT;
  return Math.max(DRAWER_MIN, Math.min(DRAWER_MAX, Math.round(value)));
}
export function readDrawerHeight(): number {
  try {
    const raw = localStorage.getItem("task.drawerHeight");
    if (!raw) return DRAWER_DEFAULT;
    const value = Number(raw);
    return value >= DRAWER_MIN && value <= DRAWER_MAX ? Math.round(value) : DRAWER_DEFAULT;
  } catch { return DRAWER_DEFAULT; }
}
