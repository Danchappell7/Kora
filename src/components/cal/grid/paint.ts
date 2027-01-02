/* ============================================================
   KANBO — Calendar: a block's colours from its calendar's or its
   project's (pure). The hue is theirs; how light and how strong is
   Kanbo's, for each theme, so the words on it can always be read.
   ============================================================ */
import type { CSSProperties } from "react";
import { toOklch } from "../../../lib/contrast";

/** How light a chosen block is: white reads on it in every hue (paint.test.ts). */
export const FULL_L = 0.52;
const cache = new Map<string, CSSProperties>();

/** --kcb the bar and, thinned in grid.css, the tint · --kcb-ink the words · --kcb-full a chosen one, under white */
export function paint(color: string): CSSProperties {
  const had = cache.get(color);
  if (had) return had;
  let out: Record<string, string>;
  if (color.startsWith("var(--accent")) out = { "--kcb": "var(--accent)", "--kcb-ink": "var(--accent-text)", "--kcb-full": "var(--accent)" };
  else {
    // (a project's colour comes as an expression that follows the theme: its hue is the last number in it)
    const made = /^oklch\(var\(.*\*\s*([\d.]+)\)\s+([\d.]+)\)$/.exec(color), o = made ? { c: 0.16 * +made[1], h: +made[2] } : toOklch(color) ?? { c: 0.12, h: 268 };
    const grey = o.c < 0.03, h = +(o.h % 360).toFixed(1), strong = grey ? o.c : Math.min(0.16, Math.max(0.08, o.c));
    const c = (most: number) => +Math.min(strong, most).toFixed(3);
    out = {
      "--kcb": `oklch(var(--spec-fill-l, 0.62) ${c(0.16)} ${h})`,
      "--kcb-ink": `oklch(var(--spec-ink-l, 0.41) ${grey ? c(0.02) : `min(var(--spec-ink-c, 0.12), ${c(0.12)})`} ${h})`,
      "--kcb-full": `oklch(${FULL_L} ${c(0.15)} ${h})`,
    };
  }
  if (cache.size > 500) cache.clear();
  cache.set(color, out as CSSProperties);
  return out as CSSProperties;
}
