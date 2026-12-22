/** Shared ScrollView geometry adapted from OpenFork's @opencode-ai/ui/scroll-view.
 * Retain browser-native momentum/trackpad scrolling; customize only the chrome.
 * All geometry is pure and safe for 20,000+ virtualized rows. */
export const SCROLL_TRACK_PADDING = 8;
export const SCROLL_MIN_THUMB = 32;

export type ScrollGeometry = {
  visible: boolean;
  thumbSize: number;
  thumbStart: number;
  maximumScroll: number;
  maximumThumbTravel: number;
  trackStart: number;
};
export function scrollbarGeometry(
  clientSize: number,
  scrollSize: number,
  scrollOffset: number,
  trackSize: number,
  padding = SCROLL_TRACK_PADDING,
  minimumThumb = SCROLL_MIN_THUMB,
): ScrollGeometry {
  const hidden = { visible: false, thumbSize: 0, thumbStart: 0,
    maximumScroll: 0, maximumThumbTravel: 0, trackStart: padding };
  if (![clientSize, scrollSize, scrollOffset, trackSize, padding, minimumThumb].every(Number.isFinite)
    || clientSize <= 0 || trackSize <= 0 || scrollSize <= clientSize || padding < 0) return hidden;
  const usable = Math.max(0, trackSize - padding * 2);
  if (usable <= 0) return hidden;
  const maximumScroll = scrollSize - clientSize;
  const thumbSize = Math.min(usable, Math.max(minimumThumb, usable * clientSize / scrollSize));
  const maximumThumbTravel = Math.max(0, usable - thumbSize);
  const progress = Math.max(0, Math.min(1, scrollOffset / maximumScroll));
  return {
    visible: maximumThumbTravel > 0,
    thumbSize,
    thumbStart: padding + progress * maximumThumbTravel,
    maximumScroll,
    maximumThumbTravel,
    trackStart: padding,
  };
}
/** Pointer position in scroll-track-local CSS px, offset within grabbed thumb. */
export function scrollFromThumbPointer(
  pointer: number, grabOffset: number, geometry: ScrollGeometry,
): number {
  if (!geometry.visible || !Number.isFinite(pointer) || !Number.isFinite(grabOffset)) return 0;
  const delta = Math.min(geometry.maximumThumbTravel, Math.max(0,
    pointer - geometry.trackStart - grabOffset));
  return geometry.maximumThumbTravel > 0
    ? delta / geometry.maximumThumbTravel * geometry.maximumScroll : 0;
}
