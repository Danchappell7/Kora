/* ============================================================
   KANBO CRM tables: column maths. Pure (no React): which columns a
   view shows and how wide, where each one sits, which are on screen,
   and every change a person can make to them. The name column is
   always there, always first and always pinned.
   ============================================================ */
import type { Calc, ColumnFormat, ColumnRef, ViewColumn } from "../../../../supabase/functions/_shared/crm/types";
import type { ColumnInfo } from "../../contracts";

export const NAME: ColumnRef = { attr: "$name" };
export const MIN_WIDTH = 80, MAX_WIDTH = 720;
/** on a phone the pinned name column never takes more than this share of the table */
export const NAME_SHARE = 0.46;

/** One string per column: "attr", or "via>attr" for one reached through a relationship. */
export const colKey = (c: ColumnRef): string => (c.via?.length ? `${c.via.join(">")}>${c.attr}` : c.attr);
export const isName = (c: ColumnRef): boolean => c.attr === "$name" && !c.via?.length;

const WIDTHS: Partial<Record<ColumnInfo["type"], number>> = {
  name: 200, text: 220, email: 220, url: 180, domain: 180, phone: 160, location: 180, number: 120, currency: 130, rating: 120,
  checkbox: 100, date: 130, timestamp: 150, select: 170, status: 150, user: 160, record: 200, formula: 140, interaction: 160, strength: 150,
  id: 260, tasks: 280, lists: 200,
};
export const defaultWidth = (type: ColumnInfo["type"] | undefined, name = false): number => (name ? 260 : (type && WIDTHS[type]) || 170);
export const clampWidth = (w: number): number => Math.round(Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, w)));

/** The columns as stored, with the name column put back at the front if it's missing or has moved. Same array when nothing needs doing. */
export function withName(columns: ViewColumn[]): ViewColumn[] {
  if (columns.length && isName(columns[0].col) && !columns[0].hidden) return columns;
  const own = columns.find((c) => isName(c.col));
  return [{ ...(own ?? { col: NAME }), hidden: undefined }, ...columns.filter((c) => !isName(c.col))];
}
export const visibleColumns = (columns: ViewColumn[]): ViewColumn[] => withName(columns).filter((c) => !c.hidden);
export const hasColumn = (columns: ViewColumn[], col: ColumnRef): boolean => { const k = colKey(col); return columns.some((c) => colKey(c.col) === k && !c.hidden); };

const patch = (columns: ViewColumn[], key: string, p: Partial<ViewColumn>): ViewColumn[] =>
  withName(columns).map((c) => (colKey(c.col) === key ? clean({ ...c, ...p }) : c));
/** drop undefined and default fields, so an undone change compares equal to the saved view */
function clean(c: ViewColumn): ViewColumn {
  const out: ViewColumn = { col: c.col };
  if (c.width != null) out.width = c.width;
  if (c.label) out.label = c.label;
  if (c.calc && c.calc !== "none") out.calc = c.calc;
  else if (c.calc === "none" && isName(c.col)) out.calc = "none"; // the name column counts by default, so "none" is a choice there
  if (c.hidden) out.hidden = true;
  if (c.format && Object.keys(c.format).length) out.format = c.format;
  return out;
}

export const setWidth = (columns: ViewColumn[], key: string, width: number): ViewColumn[] => patch(columns, key, { width: clampWidth(width) });
export const setLabel = (columns: ViewColumn[], key: string, label: string): ViewColumn[] => patch(columns, key, { label: label.trim() || undefined });
export const setCalc = (columns: ViewColumn[], key: string, calc: Calc): ViewColumn[] => patch(columns, key, { calc });
/** How this view shows its numbers or dates; undefined: as the attribute says. */
export const setFormat = (columns: ViewColumn[], key: string, format: ColumnFormat | undefined): ViewColumn[] => patch(columns, key, { format });
export const hideColumn = (columns: ViewColumn[], key: string): ViewColumn[] => (key === "$name" ? columns : patch(columns, key, { hidden: true }));
/** Shows a column: one that's hidden comes back where it was; a new one goes beside `near` (or at the end). */
export function addColumn(columns: ViewColumn[], col: ColumnRef, near?: { key: string; side: "left" | "right" }): ViewColumn[] {
  const key = colKey(col), all = withName(columns);
  const existing = all.find((c) => colKey(c.col) === key);
  if (existing && !existing.hidden && !near) return all;
  const next = existing ? clean({ ...existing, hidden: undefined }) : { col: cleanRef(col) };
  if (!near) return existing ? all.map((c) => (c === existing ? next : c)) : [...all, next];
  const rest = all.filter((c) => c !== existing);
  let at = rest.findIndex((c) => colKey(c.col) === near.key);
  if (at < 0) return [...rest, next];
  if (near.side === "right") at += 1;
  at = Math.max(1, at); // nothing goes before the name
  return [...rest.slice(0, at), next, ...rest.slice(at)];
}
const cleanRef = (c: ColumnRef): ColumnRef => (c.via?.length ? { attr: c.attr, via: c.via } : { attr: c.attr });
export const removeColumn = (columns: ViewColumn[], key: string): ViewColumn[] => (key === "$name" ? columns : withName(columns).filter((c) => colKey(c.col) !== key));

/** Moves a visible column so it sits before the visible column now at `to` (the count of visible columns = the end). `gone`: one that isn't
 *  drawn because its attribute was archived or deleted, so it doesn't count. */
export function moveColumn(columns: ViewColumn[], key: string, to: number, gone?: (col: ColumnRef) => boolean): ViewColumn[] {
  const all = withName(columns), shown = all.filter((c) => !c.hidden && (isName(c.col) || !gone?.(c.col)));
  const from = shown.findIndex((c) => colKey(c.col) === key);
  if (from <= 0) return all;
  const target = Math.max(1, Math.min(to, shown.length));
  if (target === from || target === from + 1) return all;
  const moving = shown[from], before = shown[target];
  const rest = all.filter((c) => c !== moving);
  const at = before ? rest.indexOf(before) : rest.indexOf(shown.filter((c) => c !== moving).slice(-1)[0]) + 1;
  return [...rest.slice(0, at), moving, ...rest.slice(at)];
}

/* ---------------- where they sit ---------------- */

export interface ColBox { key: string; x: number; w: number }
export interface ColLayout { boxes: ColBox[]; /** the pinned name column's width, its checkbox gutter included */ pinned: number; total: number }

/** `x` is from the table's left edge. boxes[0] is the name column (its own width, without the gutter). */
export function layoutColumns(cols: { key: string; width: number }[], gutter: number, viewport: number): ColLayout {
  const boxes: ColBox[] = [];
  let x = gutter;
  cols.forEach((c, i) => {
    const w = i === 0 && viewport > 0 ? Math.min(c.width, Math.max(MIN_WIDTH + 24, Math.floor(viewport * NAME_SHARE) - gutter)) : c.width;
    boxes.push({ key: c.key, x, w });
    x += w;
  });
  return { boxes, pinned: gutter + (boxes[0]?.w ?? 0), total: x };
}

/** The columns on screen as [from, to), never counting the pinned one (index 0). */
export function columnWindow(l: ColLayout, scrollLeft: number, viewport: number, overscan = 240): [number, number] {
  const lo = scrollLeft + l.pinned - overscan, hi = scrollLeft + viewport + overscan;
  let from = 1;
  while (from < l.boxes.length && l.boxes[from].x + l.boxes[from].w < lo) from++;
  let to = from;
  while (to < l.boxes.length && l.boxes[to].x < hi) to++;
  return [Math.min(from, l.boxes.length), to];
}

/** Where a dragged column would go: the visible index it would sit before. `x` is in table coordinates. */
export function columnDropIndex(l: ColLayout, x: number): number {
  for (let i = 1; i < l.boxes.length; i++) if (x < l.boxes[i].x + l.boxes[i].w / 2) return i;
  return l.boxes.length;
}

/** A width that fits the widest of these texts (13px Manrope averages about 7px a letter). */
export function fitWidth(texts: string[], extra = 36): number {
  let max = 0;
  for (const t of texts) max = Math.max(max, Math.min(80, t.length));
  return clampWidth(max * 7.2 + extra);
}
