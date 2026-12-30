/* ============================================================
   KANBO — brand marks
   KanboLogo: the mark, in the brand's one flat purple with nothing around
   it. White on a purple square is for the browser tab and the phones
   (public/favicon.svg, public/icon.svg).
   KanboGlyph: the same mark, small and in the text colour, for what Kanbo
   itself writes and does (AiMark, the history); never a generic sparkle.
   ============================================================ */
import type { CSSProperties } from "react";
import { kanboMark } from "./kanboMark";

/** `size` is its height in px, a whole number; the width follows. */
export function KanboLogo({ size = 28, style }: { size?: number; style?: CSSProperties }) {
  const { width, d } = kanboMark(size);
  return (
    <svg width={width} height={size} viewBox={`0 0 ${width} ${size}`} xmlns="http://www.w3.org/2000/svg" aria-label="KANBO" role="img"
      style={{ display: "block", flexShrink: 0, ...style }}>
      <path d={d} fill="#7655F8" />
    </svg>
  );
}

/** The mark in the text colour, in a square box with a pixel of air. `thinking`
 *  dims its three parts in turn (only while a request is in flight; kanbo.css
 *  holds it still under reduced motion). Decorative unless `title` names it. */
export function KanboGlyph({ size = 16, thinking, title, className, style }: {
  size?: number;
  thinking?: boolean;
  title?: string;
  className?: string;
  style?: CSSProperties;
}) {
  const { width, parts } = kanboMark(size - 2);
  return (
    <svg className={"kaimark" + (className ? ` ${className}` : "")} data-thinking={thinking || undefined}
      width={size} height={size} viewBox={`${-Math.floor((size - width) / 2)} -1 ${size} ${size}`} focusable="false" style={style}
      {...(title ? { role: "img", "aria-label": title } : { "aria-hidden": true as const })}>
      {parts.map((d) => <path key={d} d={d} fill="currentColor" />)}
    </svg>
  );
}
