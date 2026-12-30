/* ============================================================
   KANBO CRM — the charts, drawn as our own SVG at their real size.
   Bars (across or up), stacked bars, lines, a donut, a funnel, a number
   and a table. One Tab stop per chart: arrows move between values, the
   tooltip follows focus as it follows the pointer, Enter opens the
   records behind a value. Every chart has the same table behind it.
   ============================================================ */
import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import type { ActivityPick, ReportConfig } from "../../../../supabase/functions/_shared/crm/types";
import { CLICK_LIMIT } from "../../../../supabase/functions/_shared/crm/report";
import { Icon } from "../../../components/primitives/Icon";
import { change, DAY_MS, formatNumber, plural, type CardFormat } from "./format";
import {
  arcs, barPath, categoryTotal, clip, flag, foldCategories, foldSegments, idsBehind, labelsThatFit, niceTicks, NONE, optionPaint, paints, textWidth,
  type CardResult,
} from "./chartMath";
import "./charts.css";

export type ChartKind = ReportConfig["chart"];
/** activity: ids are nothing here, and the records those emails, meetings and calls were with are asked for */
export interface PickedValue { label: string; value: string; ids: string[]; activity?: ActivityPick }
export interface ChartProps {
  data: CardResult; chart: ChartKind;
  /** the chart's accessible name: the report's title */
  title: string;
  height?: number;
  target?: number | null;
  asTable?: boolean;
  /** what the numbers are: "Deals", "Total value" */
  measure?: string;
  /** what the "before" figures are: "the month before" */
  before?: string;
  /** what records are called here, for "4 deals". Null: emails, meetings and calls, which aren't records but were with some */
  noun?: [one: string, many: string] | null;
  /** which way is good, for the colour of a change: up unless told */
  goodDir?: "up" | "down";
  big?: boolean;
  empty?: ReactNode;
  onPick?(p: PickedValue): void;
}

/** axes of time step in round days, not round milliseconds */
const unitOf = (f: CardFormat) => (f.type === "duration" ? DAY_MS : 1);
const LINE = "var(--hairline)";
const INK = "var(--ink)", INK2 = "var(--ink-2)", INK3 = "var(--ink-3)";
const shortOf = (x: { key: string; label: string; short?: string }) => x.short ?? labelOf(x);
const labelOf = (x: { key: string; label: string }) => x.label || (x.key === NONE ? "Nothing set" : x.key);

/* ---------------- width ---------------- */
function useWidth(): [(el: HTMLDivElement | null) => void, number] {
  const [width, setWidth] = useState(0);
  const obs = useRef<ResizeObserver | null>(null);
  const ref = useCallback((el: HTMLDivElement | null) => {
    obs.current?.disconnect(); obs.current = null;
    if (!el) return;
    setWidth(Math.round(el.clientWidth) || 480);
    if (typeof ResizeObserver === "undefined") return;
    obs.current = new ResizeObserver(() => { const w = Math.round(el.clientWidth); if (w) setWidth((x) => (Math.abs(x - w) > 1 ? w : x)); });
    obs.current.observe(el);
  }, []);
  useEffect(() => () => obs.current?.disconnect(), []);
  return [ref, width];
}

/* ---------------- moving between values ---------------- */
interface At { c: number; s: number | null; x: number; y: number }
interface NavArgs {
  n: number; segs: number[]; across: boolean;
  spot(c: number, s: number | null): { x: number; y: number };
  /** which segment is under this point of the plot */
  hit?(c: number, x: number, y: number): number | null;
  describe(c: number, s: number | null): string;
  pick?(c: number, s: number | null): void;
}
const byKeyboard = (el: Element) => { try { return el.matches(":focus-visible"); } catch { return true; } };
function useNav({ n, segs, across, spot, hit, describe, pick }: NavArgs) {
  const [at, setAt] = useState<At | null>(null);
  const [tab, setTab] = useState(0);
  const els = useRef<(SVGElement | null)[]>([]);
  const focused = useRef(false);
  const stop = Math.min(tab, Math.max(0, n - 1));
  const put = (c: number, s: number | null) => setAt({ c, s, ...spot(c, s) });
  const go = (c: number) => { const to = Math.max(0, Math.min(n - 1, c)); setTab(to); els.current[to]?.focus({ preventScroll: false }); };
  const bind = (c: number) => ({
    ref: (el: SVGElement | null) => { els.current[c] = el; },
    role: "button" as const,
    tabIndex: c === stop ? 0 : -1,
    "aria-label": describe(c, at?.c === c ? at.s : null),
    // focus that came from the keyboard shows the value; a click already has it under the pointer
    onFocus: (e: { currentTarget: SVGElement }) => { setTab(c); if (byKeyboard(e.currentTarget)) { focused.current = true; put(c, null); } },
    onBlur: () => { focused.current = false; setAt(null); },
    onPointerMove: (e: PointerEvent<SVGElement>) => {
      const box = e.currentTarget.ownerSVGElement?.getBoundingClientRect();
      const s = box && hit ? hit(c, e.clientX - box.left, e.clientY - box.top) : null;
      if (at?.c !== c || at.s !== s) put(c, s);
    },
    onPointerLeave: () => { if (!focused.current) setAt(null); },
    onClick: (e: { clientX: number; clientY: number; currentTarget: SVGElement; detail: number }) => {
      const box = e.currentTarget.ownerSVGElement?.getBoundingClientRect();
      pick?.(c, e.detail && box && hit ? hit(c, e.clientX - box.left, e.clientY - box.top) : at?.c === c ? at.s : null);
    },
    onKeyDown: (e: KeyboardEvent<SVGElement>) => {
      const next = across ? "ArrowDown" : "ArrowRight", prev = across ? "ArrowUp" : "ArrowLeft";
      const more = across ? "ArrowRight" : "ArrowUp", less = across ? "ArrowLeft" : "ArrowDown";
      if (e.key === next) go(c + 1);
      else if (e.key === prev) go(c - 1);
      else if (e.key === "Home") go(0);
      else if (e.key === "End") go(n - 1);
      else if ((e.key === more || e.key === less) && segs.length > 1) {
        const i = at?.s == null ? -1 : segs.indexOf(at.s);
        const to = e.key === more ? i + 1 : i < 0 ? segs.length - 1 : i - 1;
        put(c, to < 0 || to >= segs.length ? null : segs[to]);
      } else if (e.key === "Enter" || e.key === " ") pick?.(c, at?.c === c ? at.s : null);
      else if (e.key === "Escape" && at) { setAt(null); e.stopPropagation(); return; }
      else return;
      e.preventDefault();
    },
  });
  return { at, bind };
}

/* ---------------- tooltip ---------------- */
interface TipProps { at: At | null; data: CardResult; shown: number[]; paint: string[]; width: number; p: ChartProps; line?: boolean }
function Tip({ at, data, shown, paint, width, p, line }: TipProps) {
  if (!at || !data.categories[at.c]) return null;
  const many = data.segments.length > 1;
  const f = data.format;
  const total = categoryTotal(data, at.c, shown);
  const prev = data.previous?.[at.c];
  const count = idsBehind(data, at.c, at.s).length;
  const delta = prev !== undefined ? change(total, prev, f) : null;
  const right = at.x > width / 2;
  return (
    <div className="kcg-tip" aria-hidden="true" style={right ? { right: Math.max(0, width - at.x + 12), top: Math.max(0, at.y - 16) } : { left: at.x + 12, top: Math.max(0, at.y - 16) }}>
      <p className="kcg-tip-head">{labelOf(data.categories[at.c])}{data.incompleteLast && at.c === data.categories.length - 1 ? <span> · not finished</span> : null}</p>
      {many ? (
        <ul className="kcg-tip-rows">
          {shown.filter((s) => data.values[s][at.c] != null && (data.values[s][at.c] !== 0 || at.s === s || shown.length <= 4)).map((s) => (
            <li key={data.segments[s].key} data-on={at.s === s || undefined} data-off={(at.s != null && at.s !== s) || undefined}>
              <i data-line={line || undefined} style={{ background: paint[s] }} /><b>{formatNumber(data.values[s][at.c], f)}</b><span>{labelOf(data.segments[s])}</span>
            </li>
          ))}
          {data.additive && shown.length > 1 && <li className="kcg-tip-total"><i /><b>{formatNumber(total, f)}</b><span>Total</span></li>}
        </ul>
      ) : <p className="kcg-tip-value">{formatNumber(total, f)}{p.measure ? <span> {p.measure}</span> : null}</p>}
      {prev !== undefined && <p className="kcg-tip-more">{formatNumber(prev, f)} {p.before ?? "the period before"}{delta && delta.dir !== "same" ? ` (${delta.text})` : ""}</p>}
      {data.marks?.[at.c] != null && <p className="kcg-tip-more">Target {formatNumber(data.marks[at.c], f)}</p>}
      {p.target != null && <p className="kcg-tip-more">Target {formatNumber(p.target, f)}</p>}
      {p.onPick && count > 0 && <p className="kcg-tip-hint">{p.noun === null ? "Click to see who they were with." : `${howMany(count, p)}. Click to see ${count === 1 ? "it" : "them"}.`}</p>}
    </div>
  );
}

/** "4 deals". One value opens so many at most, and says when there are more. */
const howMany = (n: number, p: ChartProps): string => { const [one, many] = p.noun ?? ["record", "records"]; return n >= CLICK_LIMIT ? `The first ${plural(n, one, many)}` : plural(n, one, many); };

function useDescribe(data: CardResult, shown: number[], p: ChartProps) {
  return (c: number, s: number | null): string => {
    const f = data.format, cat = labelOf(data.categories[c]);
    const n = p.noun === null ? 0 : idsBehind(data, c, s).length;
    const tail = [
      s == null && data.previous?.[c] !== undefined ? `${formatNumber(data.previous![c], f)} ${p.before ?? "the period before"}` : "",
      data.incompleteLast && c === data.categories.length - 1 ? "not finished yet" : "",
      n && n < CLICK_LIMIT ? howMany(n, p) : "",
    ].filter(Boolean).join(", ");
    const main = s != null ? `${labelOf(data.segments[s])}, ${cat}: ${formatNumber(data.values[s][c], f)}`
      : data.segments.length > 1 && !data.additive ? `${cat}: ${shown.map((i) => `${labelOf(data.segments[i])} ${formatNumber(data.values[i][c], f)}`).join(", ")}`
      : `${cat}: ${formatNumber(categoryTotal(data, c, shown), f)}`;
    return tail ? `${main}. ${tail}` : main;
  };
}
const picker = (data: CardResult, shown: number[], p: ChartProps) => p.onPick && ((c: number, s: number | null) => {
  const ids = s != null || shown.length === data.segments.length ? idsBehind(data, c, s) : [...new Set(shown.flatMap((i) => idsBehind(data, c, i)))];
  if (!ids.length) return;
  p.onPick!({
    label: s != null && data.segments.length > 1 ? `${labelOf(data.segments[s])} · ${labelOf(data.categories[c])}` : labelOf(data.categories[c]),
    value: formatNumber(s != null ? data.values[s][c] : categoryTotal(data, c, shown), data.format), ids,
  });
});

/* ---------------- axis pieces ---------------- */
function TargetLine({ x1, x2, y1, y2, label, up }: { x1: number; x2: number; y1: number; y2: number; label: string; up: boolean }) {
  return (
    <g pointerEvents="none">
      <line x1={x1} x2={x2} y1={y1} y2={y2} stroke={INK2} strokeWidth={1.5} strokeDasharray="6 4" />
      {up ? <text className="kcg-t" x={x2} y={y1 - 5} textAnchor="end" fill={INK2} fontWeight={600}>{label}</text>
        : <text className="kcg-t" x={Math.max(textWidth(label) / 2, x1)} y={y1 - 4} textAnchor="middle" fill={INK2} fontWeight={600}>{label}</text>}
    </g>
  );
}

interface PlotProps { data: CardResult; shown: number[]; paint: string[]; width: number; height: number; p: ChartProps }

/* ---------------- bars, up or across ---------------- */
interface Mark { c: number; s: number; from: number; to: number; at: number; thick: number; end: boolean }
function BarPlot({ data, shown, paint, width, height, p, stacked, across }: PlotProps & { stacked: boolean; across: boolean }) {
  const hatch = useId().replace(/:/g, "");
  const { categories, format: f } = data;
  const n = categories.length, segs = stacked ? 1 : Math.max(1, shown.length);
  const px = p.big ? 13 : 11;
  const cells = shown.flatMap((s) => data.values[s]).filter((v): v is number => v != null);
  const extra = [...(p.target != null ? [p.target] : []), ...(data.previous ?? []), ...(data.marks ?? [])].filter((v): v is number => v != null);
  let lo = Math.min(0, ...extra), hi = Math.max(0, ...extra);
  if (stacked) for (let c = 0; c < n; c++) {
    let up = 0, down = 0;
    for (const s of shown) { const v = data.values[s][c] ?? 0; if (v > 0) up += v; else down += v; }
    hi = Math.max(hi, up); lo = Math.min(lo, down);
  } else { hi = Math.max(hi, ...cells); lo = Math.min(lo, ...cells); }

  const labels = categories.map((c) => { const fl = p.chart === "map" ? flag(c.key) : ""; return fl ? `${fl} ${labelOf(c)}` : shortOf(c); });
  const labelled = across ? stacked || shown.length <= 1 : (stacked || shown.length <= 1) && n <= 6;
  const total = (c: number) => (stacked ? categoryTotal(data, c, shown) : data.values[shown[0]]?.[c] ?? null);
  const tipText = (c: number) => (total(c) == null ? "" : formatNumber(total(c), f, "short"));
  const dots = categories.map((c) => (shown.length <= 1 ? optionPaint(c.color) : undefined));
  const hasDots = dots.some(Boolean);

  // where the plot sits
  const ticks = niceTicks(lo, hi, across ? Math.max(2, Math.floor(width / 110)) : Math.max(2, Math.floor(height / 60)), f.type === "number" && data.additive, unitOf(f));
  lo = ticks[0]; hi = ticks[ticks.length - 1];
  const gutter = across
    ? Math.min(Math.max(56, Math.max(...labels.map((l) => textWidth(l, px + 1))) + (hasDots ? 14 : 0) + 12), width * 0.45, 220)
    : Math.max(...ticks.map((t) => textWidth(formatNumber(t, f, "short"), px))) + 12;
  const pad = across
    ? { top: p.target != null ? 20 : 4, right: labelled ? Math.max(24, ...categories.map((_, c) => textWidth(tipText(c), px))) + 12 : 12, bottom: labelled ? 4 : 22, left: gutter }
    : { top: p.target != null || labelled ? 22 : 8, right: 4, bottom: p.big ? 30 : 24, left: gutter };
  const band = across ? Math.max(p.big ? 40 : 28, segs * 12 + 12, (height - pad.top - pad.bottom) / Math.max(n, 5)) : (width - pad.left - pad.right) / Math.max(1, n);
  const bandH = across ? Math.min(band, p.big ? 56 : 44) : band;
  const H = across ? Math.ceil(pad.top + pad.bottom + n * bandH) : height;
  const len = across ? width - pad.left - pad.right : H - pad.top - pad.bottom;
  const scale = (v: number) => (across ? pad.left + ((v - lo) / (hi - lo)) * len : pad.top + len - ((v - lo) / (hi - lo)) * len);
  const start = (c: number) => (across ? pad.top : pad.left) + c * bandH;
  const gap = 2;
  const thick = Math.max(2, Math.min(p.big ? 40 : 24, (bandH * (across ? 0.62 : 0.68) - gap * (segs - 1)) / segs));
  const groupW = thick * segs + gap * (segs - 1);

  const marks = useMemo<Mark[]>(() => {
    const out: Mark[] = [];
    for (let c = 0; c < n; c++) {
      const base = start(c) + (bandH - groupW) / 2;
      if (stacked) {
        let up = 0, down = 0;
        const ups = shown.filter((s) => (data.values[s][c] ?? 0) > 0), downs = shown.filter((s) => (data.values[s][c] ?? 0) < 0);
        ups.forEach((s, i) => { const v = data.values[s][c]!; out.push({ c, s, from: up, to: up + v, at: base, thick, end: i === ups.length - 1 }); up += v; });
        downs.forEach((s, i) => { const v = data.values[s][c]!; out.push({ c, s, from: down, to: down + v, at: base, thick, end: i === downs.length - 1 }); down += v; });
      } else shown.forEach((s, i) => { const v = data.values[s][c]; if (v) out.push({ c, s, from: 0, to: v, at: base + i * (thick + gap), thick, end: true }); });
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, shown, width, height, stacked, across, bandH, thick]);

  const box = (m: Mark) => {
    const a = scale(m.from), b = scale(m.to);
    // a 2px gap of surface between stacked parts, taken from the far side of all but the first
    const cut = stacked && m.from !== 0 ? Math.min(gap, Math.abs(b - a) / 2) : 0;
    const p0 = b > a ? a + cut : a - cut;
    const lo2 = Math.min(p0, b), size = Math.max(Math.abs(b - p0), 1);
    return across ? { x: lo2, y: m.at, w: size, h: m.thick } : { x: m.at, y: lo2, w: m.thick, h: size };
  };
  const tipOf = (c: number) => scale(Math.max(0, ...marks.filter((m) => m.c === c).map((m) => m.to)));
  const nav = useNav({
    n, segs: shown, across, describe: useDescribe(data, shown, p), pick: picker(data, shown, p),
    spot: (c, s) => {
      const m = s == null ? null : marks.find((x) => x.c === c && x.s === s);
      if (m) { const b = box(m); return { x: across ? Math.min(b.x + b.w, width - 60) : b.x + b.w, y: b.y }; }
      return across ? { x: Math.min(tipOf(c), width - 60), y: start(c) } : { x: start(c) + bandH / 2 + groupW / 2, y: Math.min(tipOf(c), H - 80) };
    },
    hit: shown.length < 2 ? undefined : (c, x, y) => marks.find((m) => {
      if (m.c !== c) return false;
      const b = box(m);
      return across ? x >= b.x - 2 && x <= b.x + b.w && y >= b.y - 3 && y <= b.y + b.h + 3 : y >= b.y - 1 && y <= b.y + b.h + 1 && x >= b.x - 2 && x <= b.x + b.w + 2;
    })?.s ?? null,
  });
  const most = Math.max(90, bandH - 6) - (hasDots ? 14 : 0);
  const show = across ? categories.map(() => true) : labelsThatFit(labels.map((l) => clip(l, most, px)), bandH, px);
  // a label may run over the bars beside it whose own labels were left out
  const last = show.lastIndexOf(true), step = Math.max(1, last - show.lastIndexOf(true, last - 1)), room = Math.max(24, show.every(Boolean) ? most : Math.min(90, bandH * step - 6));
  const zero = scale(0);
  const unfinished = (c: number) => !!data.incompleteLast && c === n - 1;

  return (
    <div className="kcg-plot" data-scroll={(across && H > height) || undefined} style={across && H > height ? { maxHeight: height } : undefined}>
      <svg data-plot="" width={width} height={H} role="group" aria-label={`${p.title}. Chart with ${plural(n, "value")}. Use the arrow keys to move between them.`}>
        <defs>
          <pattern id={hatch} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="3" height="6" fill="var(--kcg-surface)" opacity="0.55" /></pattern>
        </defs>
        {!(across && labelled) && ticks.map((t) => across ? (
          <g key={t}><line x1={scale(t)} x2={scale(t)} y1={pad.top} y2={H - pad.bottom} stroke={LINE} /><text className="kcg-t kcg-num" x={scale(t)} y={H - 6} textAnchor="middle" fill={INK3} fontSize={px}>{formatNumber(t, f, "short")}</text></g>
        ) : (
          <g key={t}><line x1={pad.left} x2={width - pad.right} y1={scale(t)} y2={scale(t)} stroke={LINE} /><text className="kcg-t kcg-num" x={pad.left - 8} y={scale(t) + 4} textAnchor="end" fill={INK3} fontSize={px}>{formatNumber(t, f, "short")}</text></g>
        ))}
        {nav.at && <rect pointerEvents="none" className="kcg-band" {...(across ? { x: 0, y: start(nav.at.c), width, height: bandH } : { x: start(nav.at.c), y: pad.top, width: bandH, height: len })} rx={4} />}
        {marks.map((m) => {
          const b = box(m);
          const d = barPath(b.x, b.y, b.w, b.h, !m.end ? "none" : across ? (m.to >= m.from ? "right" : "left") : m.to >= m.from ? "top" : "bottom");
          const dim = nav.at && nav.at.c === m.c && nav.at.s != null && nav.at.s !== m.s;
          return (
            <g key={`${m.c}:${m.s}`} pointerEvents="none" opacity={dim ? 0.45 : 1} className="kcg-mark">
              <path d={d} fill={shown.length > 1 || data.segments.length > 1 ? paint[m.s] : "var(--kcg-one)"} />
              {unfinished(m.c) && <path d={d} fill={`url(#${hatch})`} />}
            </g>
          );
        })}
        <line {...(across ? { x1: zero, x2: zero, y1: pad.top, y2: H - pad.bottom } : { x1: pad.left, x2: width - pad.right, y1: zero, y2: zero })} stroke="var(--hairline-strong)" />
        {data.previous?.map((v, c) => v == null ? null : (
          <line key={c} pointerEvents="none" stroke={INK3} strokeWidth={2} strokeLinecap="round"
            {...(across ? { x1: scale(v), x2: scale(v), y1: start(c) + (bandH - groupW) / 2 - 3, y2: start(c) + (bandH + groupW) / 2 + 3 } : { x1: start(c) + (bandH - groupW) / 2 - 3, x2: start(c) + (bandH + groupW) / 2 + 3, y1: scale(v), y2: scale(v) })} />
        ))}
        {data.marks?.map((v, c) => v == null ? null : (
          <line key={c} pointerEvents="none" stroke={INK2} strokeWidth={1.5} strokeDasharray="4 3"
            {...(across ? { x1: scale(v), x2: scale(v), y1: start(c) + 3, y2: start(c) + bandH - 3 } : { x1: start(c) + 3, x2: start(c) + bandH - 3, y1: scale(v), y2: scale(v) })} />
        ))}
        {categories.map((_, c) => {
          const dot = dots[c];
          const mid = start(c) + bandH / 2;
          if (!show[c]) return null;
          return across ? (
            <g key={c} pointerEvents="none">
              {dot && <circle cx={5} cy={mid} r={4} fill={dot} />}
              <text className="kcg-t" x={hasDots ? 14 : 0} y={mid + 4} fill={INK2} fontSize={px + 1}>{clip(labels[c], gutter - (hasDots ? 14 : 0) - 10, px + 1)}</text>
              {labelled && tipText(c) && <text className="kcg-t kcg-num" x={(total(c) ?? 0) < 0 ? zero + 6 : tipOf(c) + 6} y={mid + 4} fill={INK} fontSize={px}>{tipText(c)}</text>}
            </g>
          ) : (
            <g key={c} pointerEvents="none">
              <text className="kcg-t" x={mid + (dot ? 6 : 0)} y={H - (p.big ? 10 : 7)} textAnchor="middle" fill={INK3} fontSize={px}>{clip(labels[c], room, px)}</text>
              {dot && <circle cx={mid - textWidth(clip(labels[c], room, px), px) / 2 - 2} cy={H - (p.big ? 14 : 11)} r={3.5} fill={dot} />}
              {labelled && tipText(c) && <text className="kcg-t kcg-num" x={mid} y={((total(c) ?? 0) < 0 ? zero : tipOf(c)) - 6} textAnchor="middle" fill={INK} fontSize={px}>{tipText(c)}</text>}
            </g>
          );
        })}
        {p.target != null && (across
          ? <TargetLine up={false} x1={scale(p.target)} x2={scale(p.target)} y1={pad.top - 2} y2={H - pad.bottom} label={`Target ${formatNumber(p.target, f, "short")}`} />
          : <TargetLine up x1={pad.left} x2={width - pad.right} y1={scale(p.target)} y2={scale(p.target)} label={`Target ${formatNumber(p.target, f, "short")}`} />)}
        {categories.map((c, i) => (
          <rect key={c.key || "$none"} data-hit="" className="kcg-hit" fill="transparent" {...(across ? { x: 0, y: start(i), width, height: bandH } : { x: start(i), y: 0, width: bandH, height: H })} rx={4} {...nav.bind(i)} />
        ))}
      </svg>
      {across && !labelled && H > height && (   // more bars than fit: the scale stays in view under them, over the drawing's own
        <svg className="kcg-axis" aria-hidden="true" width={width} height={pad.bottom} style={{ marginTop: -pad.bottom }}>
          {ticks.map((t) => <text key={t} className="kcg-t kcg-num" x={scale(t)} y={pad.bottom - 6} textAnchor="middle" fill={INK3} fontSize={px}>{formatNumber(t, f, "short")}</text>)}
        </svg>
      )}
      <Tip at={nav.at} data={data} shown={shown} paint={paint} width={width} p={p} />
    </div>
  );
}

/* ---------------- lines ---------------- */
function LinePlot({ data, shown, paint, width, height, p }: PlotProps) {
  const { categories, format: f } = data;
  const n = categories.length, px = p.big ? 13 : 11;
  const all = [...shown.flatMap((s) => data.values[s]), ...(data.previous ?? []), p.target ?? null].filter((v): v is number => v != null);
  const ticks = niceTicks(Math.min(0, ...all), Math.max(0, ...all), Math.max(2, Math.floor(height / 60)), f.type === "number" && data.additive, unitOf(f));
  const lo = ticks[0], hi = ticks[ticks.length - 1];
  const single = data.segments.length === 1;
  const last = single ? data.values[0]?.[n - 1] ?? null : null;
  const pad = {
    top: p.target != null ? 22 : 10, bottom: p.big ? 30 : 24,
    left: Math.max(...ticks.map((t) => textWidth(formatNumber(t, f, "short"), px))) + 12,
    right: last != null ? Math.max(16, textWidth(formatNumber(last, f, "short"), px) + 14) : 12,
  };
  const len = height - pad.top - pad.bottom, span = width - pad.left - pad.right;
  const x = (c: number) => (n === 1 ? pad.left + span / 2 : pad.left + (c / (n - 1)) * span);
  const y = (v: number) => pad.top + len - ((v - lo) / (hi - lo)) * len;
  const slot = n === 1 ? span : span / (n - 1);
  const path = (row: (number | null)[], from: number, to: number) => {
    let d = "", pen = false;
    for (let c = from; c <= to; c++) { const v = row[c]; if (v == null) { pen = false; continue; } d += `${pen ? "L" : "M"}${x(c).toFixed(1)} ${y(v).toFixed(1)}`; pen = true; }
    return d;
  };
  const solidTo = data.incompleteLast && n > 1 ? n - 2 : n - 1;
  const color = (s: number) => (single ? "var(--kcg-one)" : paint[s]);
  const nav = useNav({
    n, segs: shown, across: false, describe: useDescribe(data, shown, p), pick: picker(data, shown, p),
    spot: (c, s) => { const vs = (s == null ? shown : [s]).map((i) => data.values[i][c]).filter((v): v is number => v != null); return { x: x(c), y: vs.length ? y(Math.max(...vs)) : pad.top }; },
    hit: shown.length < 2 ? undefined : (c, _x, py) => {
      let best: number | null = null, d = 14;
      for (const s of shown) { const v = data.values[s][c]; if (v == null) continue; const far = Math.abs(y(v) - py); if (far < d) { d = far; best = s; } }
      return best;
    },
  });
  const show = labelsThatFit(categories.map(shortOf), slot, px, pad.left, pad.right);
  return (
    <div className="kcg-plot">
      <svg data-plot="" width={width} height={height} role="group" aria-label={`${p.title}. Line chart with ${plural(n, "point")}. Use the arrow keys to move between them.`}>
        {ticks.map((t) => <g key={t}><line x1={pad.left} x2={width - pad.right} y1={y(t)} y2={y(t)} stroke={t === 0 ? "var(--hairline-strong)" : LINE} /><text className="kcg-t kcg-num" x={pad.left - 8} y={y(t) + 4} textAnchor="end" fill={INK3} fontSize={px}>{formatNumber(t, f, "short")}</text></g>)}
        {categories.map((c, i) => {
          if (!show[i]) return null;
          // centred on its point, unless that would run off either end
          const half = textWidth(shortOf(c), px) / 2, at = x(i), side = at - half < 0 ? "start" : at + half > width ? "end" : "middle";
          return <text key={i} className="kcg-t" x={side === "start" ? 0 : side === "end" ? width : at} y={height - (p.big ? 10 : 7)} textAnchor={side} fill={INK3} fontSize={px}>{shortOf(c)}</text>;
        })}
        {single && solidTo > 0 && data.values[0].every((v, i) => i > solidTo || v != null) && (
          <path d={`${path(data.values[0], 0, solidTo)}L${x(solidTo).toFixed(1)} ${y(0).toFixed(1)}L${x(0).toFixed(1)} ${y(0).toFixed(1)}z`} fill="var(--kcg-one)" opacity={0.1} pointerEvents="none" />
        )}
        {data.previous && <path d={path(data.previous, 0, n - 1)} fill="none" stroke="var(--kcg-none)" strokeWidth={1.5} strokeLinejoin="round" strokeLinecap="round" pointerEvents="none" />}
        {p.target != null && <TargetLine up x1={pad.left} x2={width - pad.right} y1={y(p.target)} y2={y(p.target)} label={`Target ${formatNumber(p.target, f, "short")}`} />}
        {nav.at && <line x1={x(nav.at.c)} x2={x(nav.at.c)} y1={pad.top} y2={height - pad.bottom} stroke="var(--hairline-strong)" pointerEvents="none" />}
        {shown.map((s) => {
          const dim = nav.at?.s != null && nav.at.s !== s;
          const row = data.values[s];
          return (
            <g key={data.segments[s].key || "$none"} pointerEvents="none" opacity={dim ? 0.4 : 1} className="kcg-mark">
              <path d={path(row, 0, solidTo)} fill="none" stroke={color(s)} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
              {solidTo < n - 1 && <path d={path(row, solidTo, n - 1)} fill="none" stroke={color(s)} strokeWidth={2} strokeDasharray="2 5" strokeLinecap="round" />}
              {row.map((v, c) => v != null && (c === n - 1 || nav.at?.c === c || (row[c - 1] == null && row[c + 1] == null)) && (
                <circle key={c} cx={x(c)} cy={y(v)} r={4} fill={c === n - 1 && data.incompleteLast ? "var(--kcg-surface)" : color(s)} stroke={c === n - 1 && data.incompleteLast ? color(s) : "var(--kcg-surface)"} strokeWidth={2} />
              ))}
            </g>
          );
        })}
        {last != null && <text className="kcg-t kcg-num" x={x(n - 1) + 9} y={y(last) + 4} fill={INK} fontSize={px}>{formatNumber(last, f, "short")}</text>}
        {categories.map((c, i) => <rect key={c.key} data-hit="" className="kcg-hit" fill="transparent" x={Math.max(0, x(i) - slot / 2)} y={0} width={slot} height={height} rx={4} {...nav.bind(i)} />)}
      </svg>
      <Tip at={nav.at} data={data} shown={shown} paint={paint} width={width} p={p} line />
    </div>
  );
}

/* ---------------- donut ---------------- */
function DonutPlot({ data, paint, width, height, p, hidden }: Omit<PlotProps, "shown"> & { hidden: ReadonlySet<string> }) {
  const f = data.format, px = p.big ? 13 : 11;
  const vals = data.categories.map((c, i) => (hidden.has(c.key) ? 0 : data.values[0]?.[i] ?? 0));
  const total = vals.reduce((n, v) => n + v, 0);
  const size = Math.min(height, width), r = size / 2 - 4, mid = size / 2;
  const paths = arcs(vals, mid, mid, r, r * 0.64);
  let turn = -Math.PI / 2;
  const mids = vals.map((v) => { const a = turn + (total ? (v / total) * Math.PI : 0); turn += total ? (v / total) * Math.PI * 2 : 0; return a; });
  const describe0 = useDescribe(data, [0], p);
  const share = (c: number) => (total ? `${Math.round((vals[c] / total) * 100)}%` : "0%");
  const nav = useNav({
    n: data.categories.length, segs: [0], across: false, describe: (c) => `${describe0(c, null)}, ${share(c)}`, pick: picker(data, [0], p),
    spot: (c) => ({ x: mid + r * 0.8 * Math.cos(mids[c]), y: mid + r * 0.8 * Math.sin(mids[c]) }),
  });
  return (
    <div className="kcg-plot kcg-plot-donut" style={{ width: size }}>
      <svg data-plot="" width={size} height={size} role="group" aria-label={`${p.title}. Donut chart with ${plural(data.categories.length, "part")}. Use the arrow keys to move between them.`}>
        {paths.map((d, i) => d && (
          <path key={data.categories[i].key} d={d} fill={paint[i]} stroke="var(--kcg-surface)" strokeWidth={2} className="kcg-slice" opacity={nav.at && nav.at.c !== i ? 0.45 : 1} {...nav.bind(i)} />
        ))}
        <text className="kcg-t kcg-big" x={mid} y={mid + (p.big ? 4 : 2)} textAnchor="middle" fill={INK} fontSize={Math.min(p.big ? 34 : 22, r * 0.36)} fontWeight={600} pointerEvents="none">{nav.at ? share(nav.at.c) : formatNumber(data.overlap && !hidden.size ? data.total : total, f, "short")}</text>
        <text className="kcg-t" x={mid} y={mid + (p.big ? 24 : 18)} textAnchor="middle" fill={INK3} fontSize={px} pointerEvents="none">{clip(nav.at ? labelOf(data.categories[nav.at.c]) : p.measure ?? "Total", r * 1.1, px)}</text>
      </svg>
      <Tip at={nav.at} data={data} shown={[0]} paint={paint} width={size} p={p} />
    </div>
  );
}

/* ---------------- funnel ---------------- */
function FunnelPlot({ data, shown, paint, width, height, p }: PlotProps) {
  const f = data.format, n = data.categories.length, px = p.big ? 13 : 11;
  const many = data.segments.length > 1, whole = shown.length === data.segments.length;
  const all = data.categories.map((_, c) => categoryTotal(data, c) ?? 0), vals = whole ? all : data.categories.map((_, c) => categoryTotal(data, c, shown) ?? 0);
  // with some parts hidden, the shares are of what's left; "step" is against the same stage as before (never a lost one)
  const conversion = whole ? data.conversion : data.conversion?.map((x, i) => {
    let from = i - 1;
    while (from > 0 && Math.abs(all[i] - x.ofPrevious * all[from]) > 1e-6 * Math.max(1, all[i])) from--;
    return { ofFirst: vals[0] ? vals[i] / vals[0] : 0, ofPrevious: from >= 0 && vals[from] ? vals[i] / vals[from] : 0 };
  });
  const top = Math.max(1, ...vals);
  const cols = width > 360 ? 64 : 52;
  // on a phone each stage's name goes over its bar, so the bar gets the whole width
  const slim = width < 420 && !p.big;
  const head = 20, row = Math.max(slim ? 40 : 34, Math.min(p.big ? 72 : slim ? 46 : 52, (height - head) / Math.max(1, n)));
  const H = head + n * row;
  const gutter = slim ? 0 : Math.min(width * 0.3, 180, Math.max(48, ...data.categories.map((c) => textWidth(labelOf(c), px + 1) + 24)));
  // the period before gets its own column when there is one
  const beside = width - cols * (data.previous ? 3 : 2) - 8, right = slim ? width : beside;
  const room = Math.max(24, right - gutter - Math.max(...vals.map((v) => textWidth(formatNumber(v, f, "short"), px))) - 10);
  const pct = (v: number | undefined) => (v == null || !Number.isFinite(v) ? "" : `${Math.round(v <= 1.0001 ? v * 100 : v)}%`);
  const w = (v: number) => Math.max(v > 0 ? 3 : 0, (v / top) * room);
  const describe0 = useDescribe(data, shown, p);
  const nav = useNav({
    n, segs: shown, across: true, pick: picker(data, shown, p),
    describe: (c, s) => s != null && many ? describe0(c, s) : `${describe0(c, null)}${conversion?.[c] ? `. ${pct(conversion[c].ofFirst)} of the first stage${c ? `, ${pct(conversion[c].ofPrevious)} of the stage before` : ""}` : ""}`,
    spot: (c) => ({ x: Math.min(gutter + w(vals[c]), width - 80), y: head + c * row }),
    hit: many ? (c, x) => parts(c).find((m) => x >= m.x - 1 && x <= m.x + m.w + 1)?.s ?? null : undefined,
  });
  const thick = slim ? 14 : Math.min(p.big ? 36 : 24, row * 0.6);
  /** a stage's parts side by side, scaled to the stage's own length (something in two parts is in both) */
  function parts(c: number): { s: number; x: number; w: number; end: boolean }[] {
    const on = shown.filter((s) => (data.values[s][c] ?? 0) > 0), sum = on.reduce((t, s) => t + (data.values[s][c] ?? 0), 0);
    let x = gutter;
    return on.map((s, i) => { const long = ((data.values[s][c] ?? 0) / (sum || 1)) * w(vals[c]), cut = i && long > 4 ? 2 : 0, m = { s, x: x + cut, w: Math.max(1, long - cut), end: i === on.length - 1 }; x += long; return m; });
  }
  return (
    <div className="kcg-plot" data-scroll={H > height || undefined} style={H > height ? { maxHeight: height } : undefined}>
      <svg data-plot="" width={width} height={H} role="group" aria-label={`${p.title}. Funnel with ${plural(n, "stage")}. Use the arrow keys to move between them.`}>
        {data.previous && <text className="kcg-t" x={width - cols * 2 - 8} y={12} textAnchor="end" fill={INK3} fontSize={11}>Before</text>}
        <text className="kcg-t" x={width - cols - 8} y={12} textAnchor="end" fill={INK3} fontSize={11}>Of first</text>
        <text className="kcg-t" x={width - 4} y={12} textAnchor="end" fill={INK3} fontSize={11}>Step</text>
        {nav.at && <rect className="kcg-band" x={0} y={head + nav.at.c * row} width={width} height={row} rx={4} pointerEvents="none" />}
        {data.categories.map((c, i) => {
          const y = head + i * row, mid = slim ? y + 28 : y + row / 2, line = slim ? y + 15 : mid + 4, dot = optionPaint(c.color), next = slim ? null : vals[i + 1];
          return (
            <g key={c.key} pointerEvents="none">
              {next != null && <path d={`M${gutter} ${mid + thick / 2}H${gutter + w(vals[i])}L${gutter + w(next)} ${mid + row - thick / 2}H${gutter}z`} fill={many ? "var(--kcg-none)" : "var(--kcg-one)"} opacity={0.1} />}
              {i > 0 && <line x1={0} x2={width} y1={y} y2={y} stroke={LINE} />}
              {dot && <circle cx={5} cy={line - 4} r={4} fill={dot} />}
              <text className="kcg-t" x={dot ? 14 : 0} y={line} fill={INK2} fontSize={px + 1}>{clip(labelOf(c), (slim ? beside : gutter) - (dot ? 14 : 0) - 8, px + 1)}</text>
              {many ? parts(i).map((m) => <path key={m.s} className="kcg-mark" d={barPath(m.x, mid - thick / 2, m.w, thick, m.end ? "right" : "none")} fill={paint[m.s]} opacity={nav.at?.c === i && nav.at.s != null && nav.at.s !== m.s ? 0.45 : 1} />)
                : <path d={barPath(gutter, mid - thick / 2, w(vals[i]), thick, "right")} fill="var(--kcg-one)" />}
              <text className="kcg-t kcg-num" x={gutter + w(vals[i]) + 8} y={mid + 4} fill={INK} fontSize={px}>{formatNumber(vals[i], f, "short")}</text>
              {data.previous && <text className="kcg-t kcg-num" x={width - cols * 2 - 8} y={line} textAnchor="end" fill={INK3} fontSize={px}>{formatNumber(data.previous[i], f, "short")}</text>}
              <text className="kcg-t kcg-num" x={width - cols - 8} y={line} textAnchor="end" fill={INK2} fontSize={px}>{pct(conversion?.[i]?.ofFirst)}</text>
              <text className="kcg-t kcg-num" x={width - 4} y={line} textAnchor="end" fill={INK2} fontSize={px}>{i ? pct(conversion?.[i]?.ofPrevious) : ""}</text>
            </g>
          );
        })}
        {data.categories.map((c, i) => <rect key={c.key} data-hit="" className="kcg-hit" fill="transparent" x={0} y={head + i * row} width={width} height={row} rx={4} {...nav.bind(i)} />)}
      </svg>
      <Tip at={nav.at} data={data} shown={shown} paint={paint} width={width} p={p} />
    </div>
  );
}

/* ---------------- a number ---------------- */
export function NumberView({ data, p }: { data: CardResult; p: ChartProps }) {
  const f = data.format, v = data.total;
  const delta = data.previousTotal !== undefined ? change(v, data.previousTotal, f) : null;
  const good = delta && delta.dir !== "same" ? (delta.dir === (p.goodDir ?? "up") ? "good" : "bad") : undefined;
  const ids = [...new Set(data.recordIds.flat(2))];
  const of = p.target && v != null ? Math.round((v / p.target) * 100) : null;
  const text = formatNumber(v, f, v != null && Math.abs(v) >= 1e7 ? "short" : "full");
  return (
    <div className="kcg-number" data-big={p.big || undefined}>
      {p.onPick && ids.length ? (
        <button type="button" className="kcg-number-value" aria-label={`${text}${p.measure ? `, ${p.measure}` : ""}. See ${p.noun === null ? "who they were with" : ids.length < CLICK_LIMIT ? `the ${howMany(ids.length, p)}` : howMany(ids.length, p).toLowerCase()}`}
          onClick={() => p.onPick!({ label: p.title, value: text, ids })}>{text}</button>
      ) : <p className="kcg-number-value">{text}</p>}
      {delta && (
        <p className="kcg-delta" data-tone={good}>
          {delta.dir !== "same" && <Icon name={delta.dir === "up" ? "arrowUpRight" : "arrowUpRight"} size={14} sw={2} style={delta.dir === "down" ? { transform: "rotate(90deg)" } : undefined} />}
          <b>{delta.text}</b> <span>from {formatNumber(data.previousTotal, f, "short")} in {p.before ?? "the period before"}</span>
        </p>
      )}
      {of != null && (
        <div className="kcg-goal">
          <span className="kcg-goal-track" role="meter" aria-label="Share of target" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, Math.max(0, of))}><i style={{ width: `${Math.min(100, Math.max(0, of))}%` }} /></span>
          <span>{of}% of {formatNumber(p.target, f, "short")}</span>
        </div>
      )}
    </div>
  );
}

/* ---------------- the table behind every chart ---------------- */
export function ChartTable({ data, p }: { data: CardResult; p: ChartProps }) {
  const f = data.format, many = data.segments.length > 1;
  const all = data.segments.map((_, i) => i);
  const pick = picker(data, all, p);
  const cell = (c: number, s: number | null) => {
    const text = formatNumber(s == null ? categoryTotal(data, c) : data.values[s][c], f);
    const ids = idsBehind(data, c, s);
    return pick && ids.length ? <button type="button" onClick={() => pick(c, s)} aria-label={`${text}, ${labelOf(data.categories[c])}${s != null && many ? `, ${labelOf(data.segments[s])}` : ""}: see the records`}>{text}</button> : text;
  };
  if (!data.categories.length) {
    return <table className="kcg-table"><tbody><tr><th scope="row">{p.measure ?? "Total"}</th><td>{formatNumber(data.total, f)}</td></tr></tbody></table>;
  }
  return (
    <div className="kcg-table-wrap" tabIndex={0} role="region" aria-label={`${p.title}, as a table`}>
      <table className="kcg-table">
        <thead><tr>
          <th scope="col"><span className="kcg-sr">Group</span></th>
          {many ? data.segments.map((s) => <th key={s.key} scope="col">{labelOf(s)}</th>) : <th scope="col">{p.measure ?? "Value"}</th>}
          {many && data.additive && <th scope="col">Total</th>}
          {data.previous && <th scope="col">Before</th>}
          {data.marks && <th scope="col">Target</th>}
          {data.conversion && <><th scope="col">Of first</th><th scope="col">Step</th></>}
        </tr></thead>
        <tbody>
          {data.categories.map((c, i) => (
            <tr key={c.key || "$none"}>
              <th scope="row">{p.chart === "map" && flag(c.key) ? <span aria-hidden="true">{flag(c.key)} </span> : optionPaint(c.color) ? <i className="kcg-dot" style={{ background: optionPaint(c.color) }} /> : null}{labelOf(c)}{data.incompleteLast && i === data.categories.length - 1 && <em> not finished</em>}</th>
              {many ? all.map((s) => <td key={s}>{cell(i, s)}</td>) : <td>{cell(i, data.segments.length ? 0 : null)}</td>}
              {many && data.additive && <td>{cell(i, null)}</td>}
              {data.previous && <td>{formatNumber(data.previous[i], f)}</td>}
              {data.marks && <td>{data.marks[i] == null ? "" : formatNumber(data.marks[i], f)}</td>}
              {data.conversion && <><td>{Math.round((data.conversion[i]?.ofFirst ?? 0) * 100)}%</td><td>{i ? `${Math.round((data.conversion[i]?.ofPrevious ?? 0) * 100)}%` : ""}</td></>}
            </tr>
          ))}
        </tbody>
        {data.additive && data.kind !== "funnel" && data.categories.length > 1 && data.total != null && (
          <tfoot><tr><th scope="row">Total</th>{many && data.segments.map((s, i) => <td key={s.key || "$none"}>{formatNumber(data.values[i].reduce<number>((n, v) => n + (v ?? 0), 0), f)}</td>)}<td>{formatNumber(data.total, f)}</td>
            {data.previous && <td>{formatNumber(data.previousTotal ?? data.previous.reduce<number>((n, v) => n + (v ?? 0), 0), f)}</td>}{data.marks && <td />}</tr></tfoot>
        )}
      </table>
    </div>
  );
}

/* ---------------- legend ---------------- */
interface LegendItem { key: string; label: string; paint: string; value?: string }
function Legend({ items, hidden, onToggle, line, side, extra }: { items: LegendItem[]; hidden: ReadonlySet<string>; onToggle(key: string, only: boolean): void; line?: boolean; side?: boolean; extra?: ReactNode }) {
  return (
    <ul className="kcg-legend" data-side={side || undefined} aria-label="Show or hide">
      {items.map((i) => (
        <li key={i.key || "$none"}>
          <button type="button" aria-pressed={!hidden.has(i.key)} title={`${hidden.has(i.key) ? "Show" : "Hide"} ${i.label}. Double-click to show only this.`}
            onClick={(e) => { if (e.detail < 2) onToggle(i.key, false); }} onDoubleClick={() => onToggle(i.key, true)}>
            <i data-line={line || undefined} style={{ background: i.paint }} /><span>{i.label}</span>{i.value != null && <b>{i.value}</b>}
          </button>
        </li>
      ))}
      {extra && <li className="kcg-legend-extra">{extra}</li>}
    </ul>
  );
}

/** two tags on one company: it's in both bars, and once in the total */
const Shared = ({ data, p }: { data: CardResult; p: ChartProps }) => <p className="kcg-foot-note">Some {p.noun?.[1] ?? "records"} are in more than one {data.overlap === "parts" ? "part" : "group"}. Totals count each one once.</p>;

/* ---------------- the one to use ---------------- */
export function Chart(p: ChartProps) {
  const { data, chart, height = 220 } = p;
  const [ref, width] = useWidth();
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set());
  const pie = chart === "pie";
  const { result, left } = useMemo(() => {
    if (pie) return { result: foldCategories(data), left: 0 };
    const f = foldSegments(data);
    // the period before is one figure per bar: beside several bars or lines it would belong to none of them
    return f.result.segments.length > 1 && chart !== "stacked" && chart !== "funnel" ? { ...f, result: { ...f.result, previous: null } } : f;
  }, [data, pie, chart]);
  const legendItems = pie ? result.categories : result.segments;
  const paint = useMemo(() => paints(legendItems, pie), [legendItems, pie]);
  const live = useMemo(() => new Set([...hidden].filter((k) => legendItems.some((s) => s.key === k))), [hidden, legendItems]);
  const shown = useMemo(() => result.segments.map((_, i) => i).filter((i) => pie || !live.has(result.segments[i].key)), [result, live, pie]);
  const toggle = (key: string, only: boolean) => setHidden((h) => {
    const others = legendItems.filter((s) => s.key !== key).map((s) => s.key);
    if (only) return others.every((k) => h.has(k)) ? new Set() : new Set(others);
    const next = new Set(h);
    if (next.has(key)) next.delete(key); else next.add(key);
    // hiding the last one would leave an empty box: show everything again instead
    return legendItems.every((s) => next.has(s.key)) ? new Set() : next;
  });

  const nothing = chart === "number" ? data.total == null && !data.recordIds.flat(2).length
    : !data.categories.length || !data.values.some((r) => r.some((v) => v != null && (v !== 0 || data.kind === "series")));
  const allZero = !nothing && data.kind === "series" && !data.values.some((r) => r.some((v) => !!v)) && !data.previous?.some((v) => !!v);
  if (nothing || (allZero && chart !== "table" && !p.asTable)) {
    return <div className="kcg-empty" ref={ref} style={{ minHeight: chart === "number" ? 72 : Math.min(height, 160) }}>{p.empty ?? <p>Nothing to show for this period yet.</p>}</div>;
  }
  if (p.asTable || chart === "table") return <div className="kcg-chart" ref={ref} style={{ maxHeight: height }}><ChartTable data={data} p={p} />{data.overlap && <Shared data={data} p={p} />}</div>;
  if (chart === "number") return <div className="kcg-chart" ref={ref}><NumberView data={data} p={p} /></div>;

  const many = result.segments.length > 1;
  const legend = pie || many;
  const side = pie && width > 380;
  const roomy = Math.max(120, height - (legend && !side ? (width < 420 && legendItems.length > 3 ? 56 : 30) : 0));
  const px = p.big ? 13 : 11;
  const slot = (width - 60) / Math.max(1, result.categories.length);
  const across = chart === "map" || (data.kind !== "series" && (result.categories.length > 12
    || result.categories.some((c) => textWidth(labelOf(c), px) + (c.color ? 14 : 0) > slot - 8)));
  const plot = { data: result, shown, paint, width, height: roomy, p };
  const before = result.previous && chart !== "funnel" ? <span className="kcg-before"><i /> {p.before ? p.before.charAt(0).toUpperCase() + p.before.slice(1) : "The period before"}</span> : null;
  return (
    <div className="kcg-chart" ref={ref} data-side={side || undefined}>
      {width > 0 && (pie ? <DonutPlot data={result} paint={paint} hidden={live} width={side ? Math.min(width * 0.5, 320) : width} height={side ? height : Math.min(roomy, 200)} p={p} />
        : chart === "funnel" ? <FunnelPlot {...plot} />
        : chart === "line" ? <LinePlot {...plot} />
        : <BarPlot {...plot} stacked={chart === "stacked" || (chart === "map" && many)} across={across} />)}
      {legend && <Legend items={legendItems.map((s, i) => ({ key: s.key, label: labelOf(s), paint: paint[i], value: pie ? formatNumber(result.values[0][i], data.format, "short") : undefined }))}
        hidden={live} onToggle={toggle} line={chart === "line"} side={side} extra={!pie ? before : null} />}
      {!legend && before && <div className="kcg-legend kcg-legend-lone">{before}</div>}
      {data.marks && <p className="kcg-foot-note">Dashed lines are each stage's target.</p>}
      {data.overlap && (pie || many) && <Shared data={data} p={p} />}
      {left > 0 && <p className="kcg-foot-note">The {result.segments.length} largest of {data.segments.length}. The table shows them all.</p>}
    </div>
  );
}
