/* ============================================================
   KANBO CRM boards and column headers: the sums behind a drag. Pure.
   ============================================================ */
/** px the pointer moves before a press becomes a drag; how long a finger holds; how near an edge scrolls */
export const DRAG_START = 4, HOLD_MS = 280, TOUCH_SLOP = 8, EDGE = 56, MAX_SPEED = 18;

/** px per frame to scroll when the pointer is near (or past) an edge of [lo, hi]: gentle at first, fast at the edge itself. */
export function autoscroll(at: number, lo: number, hi: number, edge = EDGE, max = MAX_SPEED): number {
  const e = Math.min(edge, (hi - lo) / 3);
  if (e <= 0) return 0;
  const into = at < lo + e ? lo + e - at : at > hi - e ? hi - e - at : 0;
  if (!into) return 0;
  const k = Math.min(1, Math.abs(into) / e);
  return Math.sign(-into) * Math.max(1, Math.round(max * k * k));
}

/** Offsets of stacked things: tops[i] is where i starts; tops[n] is the total. */
export function stack(heights: number[], gap: number): number[] {
  const tops = new Array<number>(heights.length + 1);
  let y = 0;
  for (let i = 0; i < heights.length; i++) { tops[i] = y; y += heights[i] + gap; }
  tops[heights.length] = y;
  return tops;
}
/** The stacked things on screen as [from, to). */
export function stackWindow(tops: number[], scrollTop: number, viewport: number, overscan = 400): [number, number] {
  const n = tops.length - 1;
  if (n <= 0) return [0, 0];
  const lo = scrollTop - overscan, hi = scrollTop + viewport + overscan;
  let a = 0, b = n;                                       // first i whose end is past lo
  while (a < b) { const m = (a + b) >> 1; if (tops[m + 1] <= lo) a = m + 1; else b = m; }
  let to = a;
  while (to < n && tops[to] < hi) to++;
  return [a, to];
}
/** Where in a stack a card held at `y` (its middle) would land: the index it goes before. */
export function dropIndex(tops: number[], heights: number[], y: number): number {
  let i = 0;
  while (i < heights.length && y > tops[i] + heights[i] / 2) i++;
  return i;
}

const STEP = 1024;
/** Positions for `count` cards dropped between two others. null: there's no room left between them, renumber the column. */
export function positionsBetween(before: number | null, after: number | null, count: number): number[] | null {
  if (count <= 0) return [];
  if (before == null && after == null) return Array.from({ length: count }, (_, i) => (i + 1) * STEP);
  if (before == null) return Array.from({ length: count }, (_, i) => after! - (count - i) * STEP);
  if (after == null) return Array.from({ length: count }, (_, i) => before + (i + 1) * STEP);
  const gap = (after - before) / (count + 1);
  if (!(gap > 1e-6 * Math.max(1, Math.abs(before), Math.abs(after)))) return null;
  return Array.from({ length: count }, (_, i) => before + gap * (i + 1));
}
export const renumber = (n: number): number[] => Array.from({ length: n }, (_, i) => (i + 1) * STEP);
