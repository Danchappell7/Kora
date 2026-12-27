/* ============================================================
   KANBO CRM tables: the active cell, the selected range and the ticked
   rows. Pure. A place is a line's key and a column's key, so it stays
   on the same record when the table re-sorts under it; indexes are
   worked out from the lines and columns on the day.
   ============================================================ */
import type { Line } from "./lines";

export const HEAD = "$head", FOOT = "$foot";
export interface Place { line: string; col: string }
export interface CellSel { anchor: Place; focus: Place }
/** r: -1 is the header, lines.length the calculations. c counts visible columns, the name first. */
export interface Cell { r: number; c: number }
export interface Rect { r0: number; r1: number; c0: number; c1: number }

export interface GridShape { lines: Line[]; index: Map<string, number>; cols: string[]; colIndex: Map<string, number> }
export function gridShape(lines: Line[], cols: string[]): GridShape {
  const index = new Map<string, number>();
  lines.forEach((l, i) => index.set(l.key, i));
  return { lines, index, cols, colIndex: new Map(cols.map((c, i) => [c, i])) };
}

export const placeAt = (g: GridShape, c: Cell): Place => ({
  line: c.r < 0 ? HEAD : c.r >= g.lines.length ? FOOT : g.lines[c.r].key,
  col: g.cols[Math.max(0, Math.min(c.c, g.cols.length - 1))] ?? "$name",
});
/** null when the line or column isn't there any more */
export function cellAt(g: GridShape, p: Place | null | undefined): Cell | null {
  if (!p) return null;
  const c = g.colIndex.get(p.col);
  if (c == null) return null;
  if (p.line === HEAD) return { r: -1, c };
  if (p.line === FOOT) return { r: g.lines.length, c };
  const r = g.index.get(p.line);
  return r == null ? null : { r, c };
}

export function rectOf(g: GridShape, s: CellSel | null): Rect | null {
  const a = cellAt(g, s?.anchor), b = cellAt(g, s?.focus);
  if (!b) return null;
  const f = a ?? b;
  return { r0: Math.min(f.r, b.r), r1: Math.max(f.r, b.r), c0: Math.min(f.c, b.c), c1: Math.max(f.c, b.c) };
}
export const isSingle = (r: Rect | null): boolean => !!r && r.r0 === r.r1 && r.c0 === r.c1;

export type Move = "up" | "down" | "left" | "right" | "home" | "end" | "top" | "bottom" | "pageup" | "pagedown";
/** Where a key takes you. The header (-1) and the calculations (n) are reachable one step at a time, never by a jump. */
export function moveCell(g: GridShape, from: Cell, move: Move, opts: { jump?: boolean; page?: number; within?: boolean } = {}): Cell {
  const n = g.lines.length, last = g.cols.length - 1;
  const loR = opts.within ? 0 : -1, hiR = opts.within ? n - 1 : n;
  const clampR = (r: number) => Math.max(Math.min(loR, hiR), Math.min(hiR, r)), clampC = (c: number) => Math.max(0, Math.min(last, c));
  const firstRow = () => { const i = g.lines.findIndex((l) => l.kind === "row"); return i < 0 ? 0 : i; };
  const lastRow = () => { for (let i = n - 1; i >= 0; i--) if (g.lines[i].kind === "row") return i; return Math.max(0, n - 1); };
  switch (move) {
    case "up": return { r: opts.jump ? Math.min(firstRow(), from.r < 0 ? from.r : n) : clampR(from.r - 1), c: from.c };
    case "down": return { r: opts.jump ? lastRow() : clampR(from.r + 1), c: from.c };
    case "left": return { r: from.r, c: opts.jump ? 0 : clampC(from.c - 1) };
    case "right": return { r: from.r, c: opts.jump ? last : clampC(from.c + 1) };
    case "home": return { r: from.r, c: 0 };
    case "end": return { r: from.r, c: last };
    case "top": return { r: firstRow(), c: 0 };
    case "bottom": return { r: lastRow(), c: last };
    case "pageup": return { r: Math.max(0, Math.min(from.r, n - 1) - (opts.page ?? 10)), c: from.c };
    case "pagedown": return { r: Math.min(n - 1, Math.max(0, from.r) + (opts.page ?? 10)), c: from.c };
  }
}

/** Tab: along the row, then on to the next one. */
export function tabCell(g: GridShape, from: Cell, back: boolean): Cell | null {
  const last = g.cols.length - 1;
  if (back ? from.c > 0 : from.c < last) return { r: from.r, c: from.c + (back ? -1 : 1) };
  for (let r = from.r + (back ? -1 : 1); r >= 0 && r < g.lines.length; r += back ? -1 : 1) if (g.lines[r].kind === "row") return { r, c: back ? last : 0 };
  return null;
}

/** The row lines inside a range, top to bottom. */
export function rowLinesIn(g: GridShape, rect: Rect): number[] {
  const out: number[] = [];
  for (let r = Math.max(0, rect.r0); r <= Math.min(rect.r1, g.lines.length - 1); r++) if (g.lines[r].kind === "row") out.push(r);
  return out;
}

/* ---------------- ticked rows ---------------- */

/** Ticks or unticks one row; with shift, everything between it and the last one touched goes the same way. */
export function toggleRows(selected: ReadonlySet<string>, order: string[], id: string, last: string | null, shift: boolean): Set<string> {
  const next = new Set(selected), on = !selected.has(id);
  const set = (x: string) => { if (on) next.add(x); else next.delete(x); };
  const a = shift && last != null ? order.indexOf(last) : -1, b = order.indexOf(id);
  if (a < 0 || b < 0) set(id);
  else for (let i = Math.min(a, b); i <= Math.max(a, b); i++) set(order[i]);
  return next;
}
export const toggleAll = (selected: ReadonlySet<string>, order: string[]): Set<string> =>
  (order.length > 0 && order.every((id) => selected.has(id)) ? new Set<string>() : new Set(order));
/** Keeps only the ones still in view. The same set when nothing has gone. */
export function pruneSelected(selected: ReadonlySet<string>, order: string[]): ReadonlySet<string> {
  if (!selected.size) return selected;
  const here = new Set(order), next = [...selected].filter((id) => here.has(id));
  return next.length === selected.size ? selected : new Set(next);
}
