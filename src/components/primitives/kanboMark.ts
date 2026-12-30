/** Kanbo's mark: a stem and two cards, each card with a corner cut, which together read as a K.
 *  8 units high and 7 wide: a stem of 2, gaps of 1, cards 4 wide by 3 and 4 high, and corners of 2 cut off. It is drawn afresh for
 *  every height, with each upright and level edge on a whole pixel, so it's sharp at any size. From 32px its corners are a touch round.
 *  `d` is the whole of it; `parts` the stem, the top card and the bottom one. */
export function kanboMark(height: number): { width: number; d: string; parts: string[] } {
  const u = height / 8, stem = Math.round(2 * u), gap = Math.max(1, Math.ceil(u - 0.5)), top = Math.round(3 * u), cut = Math.round(2 * u);
  const x = stem + gap, width = x + Math.round(4 * u), y = top + gap, r = height < 32 ? 0 : height / 32;
  const parts = [
    [[0, 0], [stem, 0], [stem, height], [0, height]],
    [[x, 0], [width, 0], [width, top - cut], [width - cut, top], [x, top]],
    [[x, y], [width - cut, y], [width, y + cut], [width, height], [x, height]],
  ].map((points) => outline(points, r));
  return { width, d: parts.join(""), parts };
}

const n = (v: number) => String(Math.round(v * 1000) / 1000);
/** The outline through these points, clockwise, its corners rounded by r. */
function outline(points: number[][], r: number): string {
  if (!r) return `M${points.map((p) => p.map(n).join(" ")).join("L")}Z`;
  return points.map((p, i) => {
    const a = points[(i + points.length - 1) % points.length], b = points[(i + 1) % points.length];
    const into = Math.atan2(p[1] - a[1], p[0] - a[0]), out = Math.atan2(b[1] - p[1], b[0] - p[0]);
    const back = r * Math.tan(((out - into + 2 * Math.PI) % (2 * Math.PI)) / 2);
    const at = (angle: number, by: number) => `${n(p[0] + Math.cos(angle) * by)} ${n(p[1] + Math.sin(angle) * by)}`;
    return `${i ? "L" : "M"}${at(into, -back)}A${n(r)} ${n(r)} 0 0 1 ${at(out, back)}`;
  }).join("") + "Z";
}
