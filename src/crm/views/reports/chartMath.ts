/* The sums behind the charts: scales, colours, folding a long tail. Pure. */
import type { ActivityPick, ColumnRef } from "../../../../supabase/functions/_shared/crm/types";
import type { ReportResult } from "../../contracts";
import type { CardFormat } from "./format";

export interface CardResult extends Omit<ReportResult, "format" | "categories" | "segments"> {
  format: CardFormat;
  /** short: the name on a crowded time axis ("Dec" for "Dec 2026") */
  categories: { key: string; label: string; color?: string; short?: string; slot?: number }[];
  /** slot: a teammate's own colour, the same in every report */
  segments: { key: string; label: string; color?: string; slot?: number }[];
  /** the period before's total, for "number with change" */
  previousTotal?: number | null;
  /** can parts be added up? (counts and sums yes; averages, lowest and highest no) */
  additive: boolean;
  /** time in stage: each stage's own target, in milliseconds */
  marks?: (number | null)[];
  /** the figure for each category whatever the split: only when something is in more than one part, so the parts add up to more */
  totals?: (number | null)[];
  /** something is in more than one of the groups or parts, so they add up to more than the total */
  overlap?: "groups" | "parts";
  /** something to say under the chart ("Showing the first 50,000 changes") */
  note?: string | null;
  /** emails, meetings and calls: recordIds aren't records here, and this says which of them they stand for */
  behind?(ids: string[]): ActivityPick;
  /** nothing to draw: how many records there are, how many the filter lets in, and the column (its date, or its amount) none of those has a value in */
  bare?: { rows: number; matched: number; lacks: ColumnRef | null };
}

export const NONE = "";

/* ---------------- scales ---------------- */
/** Round numbers from 0 (or below) to past the top: 0, 5,000, 10,000. Counts never get a fraction. */
export function niceTicks(min: number, max: number, want = 4, whole = false, unit = 1): number[] {
  if (unit !== 1) return niceTicks(min / unit, max / unit, want, whole).map((t) => t * unit);
  let lo = Math.min(0, min), hi = Math.max(0, max);
  if (lo === hi) hi = lo + 1;
  const raw = (hi - lo) / Math.max(1, want);
  const pow = 10 ** Math.floor(Math.log10(raw));
  const lead = raw / pow;
  let step = (lead <= 1 ? 1 : lead <= 2 ? 2 : lead <= 2.5 ? 2.5 : lead <= 5 ? 5 : 10) * pow;
  if (whole) step = Math.max(1, Math.ceil(step));
  lo = Math.floor(lo / step + 1e-9) * step; hi = Math.ceil(hi / step - 1e-9) * step;
  const out: number[] = [];
  for (let i = 0; i <= Math.round((hi - lo) / step); i++) out.push(Number((lo + i * step).toPrecision(12)));
  return out;
}

/** A close guess at a label's width without touching the page. */
export function textWidth(s: string, px = 11): number {
  let w = 0;
  for (const c of s) w += /[ilj.,:;'|! ]/.test(c) ? 0.3 : /[mwMW%@]/.test(c) ? 0.9 : /[A-Z£€$0-9]/.test(c) ? 0.64 : c > "\u2000" ? 1.1 : 0.55;
  return w * px;
}
export function clip(s: string, maxPx: number, px = 11): string {
  if (textWidth(s, px) <= maxPx) return s;
  let cut = s;
  while (cut.length > 1 && textWidth(cut + "…", px) > maxPx) cut = cut.slice(0, -1);
  return cut.trimEnd() + "…";
}
/** Which labels to draw along an axis so none touch: every k-th, counted back from the newest. `left` and `right`: the room beyond the first and
 *  the last point, in a chart that moves a label in where it would run off the edge. */
export function labelsThatFit(labels: string[], slot: number, px = 11, left = Infinity, right = Infinity): boolean[] {
  const n = labels.length, end = (n - 1) * slot + right;
  const at = labels.map((l, i) => { const w = textWidth(l, px), x = i * slot - w / 2, from = x < -left ? -left : x + w > end ? end - w : x; return { from, to: from + w }; });
  const clear = (k: number) => { for (let i = n - 1; i - k >= 0; i -= k) if (at[i - k].to + 10 > at[i].from) return false; return true; };
  let k = 1;
  while (k < n && !clear(k)) k++;
  return labels.map((_, i) => (n - 1 - i) % k === 0);
}

/** A bar with 4px corners at its data end only. */
export function barPath(x: number, y: number, w: number, h: number, end: "top" | "bottom" | "right" | "left" | "none", radius = 4): string {
  if (w <= 0 || h <= 0) return "";
  const r = end === "none" ? 0 : Math.min(radius, end === "top" || end === "bottom" ? w / 2 : h / 2, end === "top" || end === "bottom" ? h : w);
  if (r <= 0) return `M${x} ${y}h${w}v${h}h${-w}z`;
  const a = (dx: number, dy: number) => `a${r} ${r} 0 0 1 ${dx} ${dy}`;
  switch (end) {
    case "top": return `M${x} ${y + h}v${-(h - r)}${a(r, -r)}h${w - 2 * r}${a(r, r)}v${h - r}z`;
    case "bottom": return `M${x + w} ${y}v${h - r}${a(-r, r)}h${-(w - 2 * r)}${a(-r, -r)}v${-(h - r)}z`;
    case "right": return `M${x} ${y}h${w - r}${a(r, r)}v${h - 2 * r}${a(-r, r)}h${-(w - r)}z`;
    case "left": return `M${x + w} ${y + h}h${-(w - r)}${a(-r, -r)}v${-(h - 2 * r)}${a(r, -r)}h${w - r}z`;
    default: return "";
  }
}

/** Donut slices as paths, from twelve o'clock, clockwise. */
export function arcs(values: number[], cx: number, cy: number, outer: number, inner: number): string[] {
  const total = values.reduce((n, v) => n + Math.max(0, v), 0);
  if (total <= 0) return values.map(() => "");
  let at = -Math.PI / 2;
  const p = (r: number, a: number) => `${(cx + r * Math.cos(a)).toFixed(2)} ${(cy + r * Math.sin(a)).toFixed(2)}`;
  return values.map((v) => {
    const share = Math.max(0, v) / total;
    if (!share) return "";
    const from = at, to = (at += share * Math.PI * 2);
    if (share > 0.9999) {
      const mid = from + Math.PI;
      return `M${p(outer, from)}A${outer} ${outer} 0 1 1 ${p(outer, mid)}A${outer} ${outer} 0 1 1 ${p(outer, from)}M${p(inner, from)}A${inner} ${inner} 0 1 0 ${p(inner, mid)}A${inner} ${inner} 0 1 0 ${p(inner, from)}z`;
    }
    const big = share > 0.5 ? 1 : 0;
    return `M${p(outer, from)}A${outer} ${outer} 0 ${big} 1 ${p(outer, to)}L${p(inner, to)}A${inner} ${inner} 0 ${big} 0 ${p(inner, from)}z`;
  });
}

/* ---------------- colour ---------------- */
const OPTION_PAINT: Record<string, string> = {
  grey: "var(--kcg-none)", blue: "var(--kcg-blue)", teal: "var(--kcg-aqua)", green: "var(--kcg-green)", yellow: "var(--kcg-yellow)",
  orange: "var(--kcg-orange)", red: "var(--kcg-red)", pink: "var(--kcg-magenta)", violet: "var(--kcg-violet)",
};
/** The fixed order: checked for colour blindness between neighbours, in both themes. Never cycled. */
const SLOTS = ["violet", "orange", "aqua", "yellow", "magenta", "green", "blue", "red"].map((n) => `var(--kcg-${n})`);
export const MAX_SERIES = SLOTS.length;
export const optionPaint = (color: string | undefined) => (color ? OPTION_PAINT[color] : undefined);

/** Pairs of the eight too close to sit side by side: to some colour-blind eyes, or (orange and yellow, violet and blue) to anyone's.
 *  Worked out for both themes. In the fixed order above no two of these are neighbours. */
const CLOSE = new Set(["violet-blue", "orange-yellow", "orange-magenta", "orange-green", "orange-red", "aqua-magenta", "aqua-green", "yellow-green", "yellow-red", "magenta-red", "green-red"]
  .flatMap((p) => { const [a, b] = p.split("-").map((n) => `var(--kcg-${n})`); return [`${a}${b}`, `${b}${a}`]; }));

/** Teammates get their place in the team as their colour, so someone is the same colour on every report. */
export function inRosterOrder(r: CardResult, roster: string[]): CardResult {
  const at = new Map(roster.map((id, i) => [id, i])), mark = <T extends { key: string }>(x: T) => (at.has(x.key) ? { ...x, slot: at.get(x.key)! } : x);
  if (!r.segments.some((s) => at.has(s.key)) && !r.categories.some((c) => at.has(c.key))) return r;
  // parts of a bar run in the team's order too, which also keeps like colours apart
  const last = roster.length, rank = (s: { key: string }) => at.get(s.key) ?? (s.key === NONE ? last + 2 : s.key === OTHER ? last + 1 : last);
  const order = r.segments.map((_, i) => i).sort((a, b) => rank(r.segments[a]) - rank(r.segments[b]) || a - b);
  return { ...r, categories: r.categories.map(mark), segments: order.map((i) => mark(r.segments[i])), values: order.map((i) => r.values[i]), recordIds: order.map((i) => r.recordIds[i]) };
}

/** One colour per item, following the thing itself: options keep their own colour when those tell each other apart, and
 *  teammates theirs unless two too alike would touch (round: a donut's last slice touches its first). */
export function paints(items: { key: string; color?: string; slot?: number }[], round = false): string[] {
  const named = items.filter((i) => i.key !== NONE && i.key !== OTHER);
  const own = named.map((i) => optionPaint(i.color));
  if (named.length && own.every(Boolean) && new Set(own).size === own.length) {
    return items.map((i) => (i.key === NONE || i.key === OTHER ? "var(--kcg-none)" : optionPaint(i.color)!));
  }
  if (named.length && named.every((i) => i.slot != null && i.slot < SLOTS.length)) {
    const mine = items.map((i) => (i.key === NONE || i.key === OTHER ? "var(--kcg-none)" : SLOTS[i.slot!]));
    if (!mine.some((p, i) => CLOSE.has(p + (mine[i + 1] ?? (round ? mine[0] : ""))))) return mine;
  }
  let n = 0;
  return items.map((i) => (i.key === NONE || i.key === OTHER ? "var(--kcg-none)" : SLOTS[n++] ?? "var(--kcg-none)"));
}

/* ---------------- the long tail ---------------- */
export const OTHER = "$other";
const add = (a: number | null, b: number | null) => (a == null ? b : b == null ? a : a + b);
const sumOf = (row: (number | null)[]) => row.reduce<number>((n, v) => n + (v ?? 0), 0);

const otherOf = (gone: { key: string; label: string }[]) => ({ key: OTHER, label: gone.find((g) => g.key === OTHER)?.label ?? `Other (${gone.length})` });

/** At most `max` segments: the largest keep their place and colour, the rest become "Other" (or, for averages, are left to the table). */
export function foldSegments(r: CardResult, max = MAX_SERIES): { result: CardResult; left: number } {
  if (r.segments.length <= max) return { result: r, left: 0 };
  const size = r.values.map((row, i) => (r.additive ? Math.abs(sumOf(row)) : r.recordIds[i]?.reduce((n, ids) => n + ids.length, 0) ?? 0));
  const keepN = r.additive ? max - 1 : max;
  // the figures may arrive with their own "Other": there's only ever one, so it joins the rest
  const keep = new Set([...size.keys()].filter((i) => !r.additive || r.segments[i].key !== OTHER).sort((a, b) => size[b] - size[a]).slice(0, keepN));
  const kept = r.segments.map((_, i) => i).filter((i) => keep.has(i));
  const rest = r.segments.map((_, i) => i).filter((i) => !keep.has(i));
  const segments = kept.map((i) => r.segments[i]), values = kept.map((i) => r.values[i]), recordIds = kept.map((i) => r.recordIds[i]);
  if (!r.additive) return { result: { ...r, segments, values, recordIds }, left: rest.length };
  segments.push(otherOf(rest.map((i) => r.segments[i])));
  values.push(r.categories.map((_, c) => rest.reduce<number | null>((n, s) => add(n, r.values[s][c]), null)));
  recordIds.push(r.categories.map((_, c) => [...new Set(rest.flatMap((s) => r.recordIds[s]?.[c] ?? []))]));
  return { result: { ...r, segments, values, recordIds }, left: 0 };
}

/** At most `max` slices of a donut, largest first; the rest become "Other". One segment in, one out. */
export function foldCategories(r: CardResult, max = 6): CardResult {
  const totals = r.categories.map((_, c) => r.values.reduce<number | null>((n, row) => add(n, row[c]), null));
  const ids = r.categories.map((_, c) => [...new Set(r.recordIds.flatMap((s) => s[c] ?? []))]);
  const order = [...totals.keys()].filter((c) => (totals[c] ?? 0) > 0).sort((a, b) => (totals[b] ?? 0) - (totals[a] ?? 0));
  const keep = order.length > max ? order.filter((c) => r.categories[c].key !== OTHER).slice(0, max - 1) : order;
  const rest = order.filter((c) => !keep.includes(c));
  const categories = keep.map((c) => r.categories[c]), values = keep.map((c) => totals[c]), recordIds = keep.map((c) => ids[c]);
  if (rest.length) {
    categories.push(otherOf(rest.map((c) => r.categories[c])));
    values.push(rest.reduce<number | null>((n, c) => add(n, totals[c]), null));
    recordIds.push([...new Set(rest.flatMap((c) => ids[c]))]);
  }
  return { ...r, segments: [{ key: NONE, label: "" }], categories, values: [values], recordIds: [recordIds], previous: null };
}

/** The records behind a value; with no segment, behind the whole category. */
export function idsBehind(r: Pick<CardResult, "recordIds">, category: number, segment: number | null): string[] {
  if (segment != null) return r.recordIds[segment]?.[category] ?? [];
  return [...new Set(r.recordIds.flatMap((s) => s[category] ?? []))];
}
export const categoryTotal = (r: Pick<CardResult, "values" | "totals">, c: number, shown?: number[]) =>
  r.totals && (!shown || shown.length === r.values.length) ? r.totals[c] ?? null : (shown ?? r.values.map((_, i) => i)).reduce<number | null>((n, s) => add(n, r.values[s]?.[c] ?? null), null);

/** 🇬🇧 from "GB"; nothing from anything else. */
export function flag(code: string): string {
  return /^[A-Za-z]{2}$/.test(code) ? String.fromCodePoint(...[...code.toUpperCase()].map((c) => 0x1f1a5 + c.charCodeAt(0))) : "";
}
