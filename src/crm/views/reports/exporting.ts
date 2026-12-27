/* A chart out of the app: the numbers as CSV, the picture as PNG. */
import { flag, idsBehind, NONE, optionPaint, paints, foldCategories, foldSegments, textWidth, clip, type CardResult } from "./chartMath";
import { DAY_MS, formatNumber } from "./format";
import type { ChartKind } from "./charts";

const labelOf = (x: { key: string; label: string }) => x.label || (x.key === NONE ? "Nothing set" : x.key);

/** One cell, safe to open in a spreadsheet: quoted when needed, and never read as a formula. */
export function csvCell(v: string | number | null | undefined): string {
  if (v == null) return "";
  if (typeof v === "number") return Number.isFinite(v) ? String(Math.round(v * 1e6) / 1e6) : "";
  const s = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
export const toCsv = (rows: (string | number | null | undefined)[][]) => rows.map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";

export function resultRows(r: CardResult, measure: string): (string | number | null)[][] {
  const unit = r.format.type === "currency" ? ` (${r.format.currency ?? "GBP"})` : r.format.type === "duration" ? " (days)" : r.format.type === "percent" ? " (%)" : "";
  const num = (v: number | null | undefined) => (v == null ? null : r.format.type === "duration" ? Math.round((v / DAY_MS) * 100) / 100 : r.format.type === "percent" ? Math.round(v * 100) / 100 : v);
  if (!r.categories.length) return [[`${measure}${unit}`], [num(r.total)], ...(r.previousTotal !== undefined ? [["Before"], [num(r.previousTotal)]] : [])];
  const many = r.segments.length > 1;
  const head = ["Group", ...(many ? r.segments.map((s) => `${labelOf(s)}${unit}`) : [`${measure}${unit}`]), ...(many && r.additive ? [`Total${unit}`] : []), "Records",
    ...(r.previous ? [`Before${unit}`] : []), ...(r.conversion ? ["Of first (%)", "Of the stage before (%)"] : [])];
  return [head, ...r.categories.map((c, i) => [
    labelOf(c), ...r.values.map((row) => num(row[i])),
    ...(many && r.additive ? [num(r.values.reduce<number>((n, row) => n + (row[i] ?? 0), 0))] : []),
    idsBehind(r, i, null).length,
    ...(r.previous ? [num(r.previous[i])] : []),
    ...(r.conversion ? [Math.round((r.conversion[i]?.ofFirst ?? 0) * 100), i ? Math.round((r.conversion[i]?.ofPrevious ?? 0) * 100) : null] : []),
  ])];
}

export const fileName = (s: string, ext: string) => `${(s || "Report").replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) || "Report"}.${ext}`;
export function download(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
/** The byte-order mark keeps £ and accents right in Excel. */
export const downloadCsv = (rows: (string | number | null | undefined)[][], name: string) => download(new Blob(["\ufeff" + toCsv(rows)], { type: "text/csv;charset=utf-8" }), fileName(name, "csv"));

/* ---------------- the picture ---------------- */
const NS = "http://www.w3.org/2000/svg";
const COPY = ["fill", "fill-opacity", "stroke", "stroke-width", "stroke-dasharray", "stroke-linecap", "stroke-linejoin", "opacity", "font-family", "font-size", "font-weight", "letter-spacing", "text-anchor", "paint-order"] as const;

/** A drawn chart with every colour and font written out, so it looks the same outside the page. */
function frozen(svg: SVGSVGElement): SVGSVGElement {
  const copy = svg.cloneNode(true) as SVGSVGElement;
  const from = [svg, ...svg.querySelectorAll("*")], to = [copy, ...copy.querySelectorAll("*")];
  from.forEach((el, i) => {
    const cs = getComputedStyle(el), out = to[i] as SVGElement;
    for (const p of COPY) { const v = cs.getPropertyValue(p); if (v) out.setAttribute(p, p === "fill" && /^url/.test(v) ? el.getAttribute("fill") ?? v : v); }
    for (const a of ["class", "style", "tabindex", "role", "aria-label"]) out.removeAttribute(a);
  });
  copy.querySelectorAll("[data-hit], .kcg-band").forEach((n) => n.remove());
  return copy;
}
const el = (name: string, attrs: Record<string, string | number>, text?: string) => {
  const n = document.createElementNS(NS, name);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
  if (text != null) n.textContent = text;
  return n;
};

export interface Picture { host: HTMLElement; title: string; subtitle: string; result: CardResult; chart: ChartKind; measure: string }
/** The whole card as one SVG: title, legend, and the chart (or its numbers, for a number and a table). */
export function pictureOf({ host, title, subtitle, result, chart, measure }: Picture): SVGSVGElement {
  const probe = (v: string) => { const s = document.createElement("i"); s.style.color = v; host.appendChild(s); const c = getComputedStyle(s).color; s.remove(); return c || "#000"; };
  const ink = probe("var(--ink)"), quiet = probe("var(--ink-3)"), paper = probe("var(--surface)"), line = probe("var(--hairline)");
  const font = "system-ui, -apple-system, 'Segoe UI', Helvetica, Arial, sans-serif";
  const M = 24;
  const svg = host.querySelector<SVGSVGElement>("svg[data-plot]");
  const plot = svg && chart !== "table" ? frozen(svg) : null;
  const w = Math.max(360, svg ? Number(svg.getAttribute("width")) || 0 : 0, chart === "table" ? 480 : 0);
  const out = el("svg", { xmlns: NS }) as SVGSVGElement;
  const body: Node[] = [];
  let y = M + 14;
  const text = (s: string, x: number, at: number, size: number, fill: string, weight = 500, anchor = "start") => body.push(el("text", { x, y: at, "font-family": font, "font-size": size, "font-weight": weight, fill, "text-anchor": anchor }, s));
  text(clip(title, w, 16), M, y, 16, ink, 600); y += 20;
  text(clip(subtitle, w, 12), M, y, 12, quiet); y += 18;
  if (plot) {
    const pie = chart === "pie";
    const shownR = pie ? foldCategories(result) : foldSegments(result).result;
    const items = pie ? shownR.categories : shownR.segments;
    if (items.length > 1 && chart !== "funnel") {
      const colours = paints(items, chart === "pie"); let x = M;
      items.forEach((s, i) => {
        const name = `${labelOf(s)}${pie ? `  ${formatNumber(shownR.values[0][i], result.format, "short")}` : ""}`, wide = textWidth(name, 12) + 30;
        if (x + wide > M + w && x > M) { x = M; y += 18; }
        body.push(el("rect", { x, y: y - 9, width: 9, height: 9, rx: 2, fill: probe(colours[i]) }));
        text(name, x + 14, y, 12, quiet); x += wide;
      });
      y += 14;
    }
    plot.setAttribute("x", String(M + Math.max(0, (w - Number(plot.getAttribute("width"))) / 2))); plot.setAttribute("y", String(y));
    body.push(plot);
    y += Number(plot.getAttribute("height")) || 0;
  } else if (chart === "number" || !result.categories.length) {
    text(formatNumber(result.total, result.format), M, y + 40, 44, ink, 600); y += 56;
    if (result.previousTotal !== undefined) { text(`${formatNumber(result.previousTotal, result.format)} the period before`, M, y + 8, 12, quiet); y += 16; }
  } else {
    const rows = result.categories.slice(0, 40), many = result.segments.length > 1, segs = many ? result.segments.slice(0, 6) : result.segments;
    const colW = Math.min(110, (w * 0.62) / segs.length);
    segs.forEach((s, i) => text(clip(many ? labelOf(s) : measure, colW - 8), M + w - colW * (segs.length - 1 - i), y + 6, 11, quiet, 500, "end")); y += 14;
    rows.forEach((c, r) => {
      body.push(el("line", { x1: M, x2: M + w, y1: y, y2: y, stroke: line }));
      const dot = optionPaint(c.color);
      if (dot) body.push(el("circle", { cx: M + 4, cy: y + 14, r: 4, fill: probe(dot) }));
      text(clip(`${chart === "map" ? `${flag(c.key)} ` : ""}${labelOf(c)}`, w - colW * segs.length - 16, 12), M + (dot ? 14 : 0), y + 18, 12, ink);
      segs.forEach((_, i) => text(formatNumber(result.values[i][r], result.format), M + w - colW * (segs.length - 1 - i), y + 18, 12, ink, 500, "end"));
      y += 28;
    });
    if (result.categories.length > rows.length) { text(`and ${result.categories.length - rows.length} more`, M, y + 14, 12, quiet); y += 20; }
  }
  const W = w + M * 2, H = Math.ceil(y + M);
  out.setAttribute("width", String(W)); out.setAttribute("height", String(H)); out.setAttribute("viewBox", `0 0 ${W} ${H}`);
  out.append(el("rect", { width: W, height: H, fill: paper }), ...body);
  return out;
}

export async function downloadPng(p: Picture): Promise<void> {
  const svg = pictureOf(p);
  const w = Number(svg.getAttribute("width")), h = Number(svg.getAttribute("height"));
  const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(svg)], { type: "image/svg+xml;charset=utf-8" }));
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const scale = 2, canvas = document.createElement("canvas");
    canvas.width = w * scale; canvas.height = h * scale;
    const g = canvas.getContext("2d");
    if (!g) throw new Error("no canvas");
    g.scale(scale, scale); g.drawImage(img, 0, 0, w, h);
    const blob = await new Promise<Blob | null>((ok) => canvas.toBlob(ok, "image/png"));
    if (!blob) throw new Error("no picture");
    download(blob, fileName(p.title, "png"));
  } finally { URL.revokeObjectURL(url); }
}
