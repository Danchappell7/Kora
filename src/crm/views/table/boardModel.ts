/* ============================================================
   KANBO CRM boards: which columns there are, what's on a card and how
   tall it is, and what a drop changes. Pure.
   ============================================================ */
import type { Attribute, AttrOption, Row, Value, ViewConfig } from "../../../../supabase/functions/_shared/crm/types";
import type { EntryPatch } from "../../data/backend";
import { positionsBetween, renumber } from "./dragMath";
import { rowId } from "./lines";
import { stored } from "./edits";

/** The view's own column order travels with it (an optional field beside ViewConfig's). */
export type BoardConfig = ViewConfig & { groupOrder?: string[] };
/** The key of the column for records with nothing set. */
export const NONE = "";

export interface BoardColumn { key: string; option: AttrOption | null; title: string; rows: Row[]; collapsed: boolean; hidden: boolean }

/** Can a board (or a stage move) be built on this? A status, or a select that holds one. */
export const canBoard = (a: Attribute | null | undefined): a is Attribute => !!a && !a.archived && !a.multi && (a.type === "status" || (a.type === "select" && !a.config.ai));

/** Every column in the view's order. An archived option's column shows only while something's still in it. */
export function boardColumns(attr: Attribute, rows: Row[], cfg: BoardConfig): BoardColumn[] {
  const options = attr.config.options ?? [], byKey = new Map<string, Row[]>(options.map((o) => [o.id, []]));
  const none: Row[] = [];
  for (const r of rows) {
    const v = stored(r, attr);
    const bucket = typeof v === "string" ? byKey.get(v) : undefined;
    (bucket ?? none).push(r);
  }
  const hidden = new Set(cfg.hiddenGroups ?? []), collapsed = new Set(cfg.collapsedGroups ?? []);
  const col = (key: string, option: AttrOption | null, title: string, list: Row[]): BoardColumn => ({
    key, option, title, rows: list, collapsed: collapsed.has(key), hidden: hidden.has(key) || (!!cfg.hideEmptyGroups && !list.length),
  });
  const out: BoardColumn[] = [];
  if (none.length || !attr.required) out.push(col(NONE, null, `No ${attr.title.toLowerCase()}`, none));
  for (const o of options) { const list = byKey.get(o.id)!; if (!o.archived || list.length) out.push(col(o.id, o, o.title, list)); }
  return orderGroups(out, cfg.groupOrder);
}
/** Ones the order names come in that order; ones it doesn't know keep their place after the one they normally follow. */
export function orderGroups<T extends { key: string }>(cols: T[], order: string[] | undefined): T[] {
  if (!order?.length) return cols;
  const known = order.filter((k) => cols.some((c) => c.key === k));
  const out = known.map((k) => cols.find((c) => c.key === k)!);
  cols.forEach((c, i) => {
    if (known.includes(c.key)) return;
    const prev = cols.slice(0, i).reverse().find((p) => out.includes(p));
    out.splice(prev ? out.indexOf(prev) + 1 : 0, 0, c);
  });
  return out;
}
/** The order after moving one column beside another (all columns named, so it holds when options are added later). */
export function moveGroup(cols: { key: string }[], key: string, to: number): string[] {
  const keys = cols.map((c) => c.key), from = keys.indexOf(key);
  if (from < 0) return keys;
  const before = keys[to];
  if (before === key) return keys;
  const rest = keys.filter((k) => k !== key);
  rest.splice(before == null ? rest.length : rest.indexOf(before), 0, key);
  return rest;
}

/* ---------------- cards ---------------- */
export const CARD = { pad: 10, name: 22, line: 24, foot: 24, gap: 8 } as const;
/** The details a card shows: the filled ones, or all of them; one when cards are compact (the first that says something). */
export function cardLines<T>(cols: T[], filled: (c: T) => boolean, cfg: Pick<ViewConfig, "boardEmpty" | "boardCompact">, also?: (c: T) => boolean): T[] {
  const some = cols.filter(filled), base = cfg.boardCompact ? (some.length ? some.slice(0, 1) : cfg.boardEmpty ? cols.slice(0, 1) : []) : cfg.boardEmpty ? cols : some;
  return also ? cols.filter((c) => base.includes(c) || also(c)) : base;
}
/** A card's exact height, so a column of thousands knows where each one sits without drawing it. */
export const cardHeight = (lines: number, foot: boolean): number => CARD.pad * 2 + CARD.name + lines * CARD.line + (foot ? CARD.foot : 0);

export function daysSince(iso: string | null | undefined, now: Date): number | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : Math.max(0, Math.floor((now.getTime() - t) / 86_400_000));
}
export const stageAge = (days: number): string => (days < 1 ? "Today" : days < 60 ? `${days}d` : days < 730 ? `${Math.floor(days / 30.4)}mo` : `${Math.floor(days / 365)}y`);
export const isOverdue = (days: number | null, option: AttrOption | null): boolean => days != null && !!option?.targetDays && days > option.targetDays;

/* ---------------- on the way ---------------- */
/** The columns as they'd be with these cards in one of them, before anything is saved. `index` counts that column's other cards;
 *  null: they go where the rows' own order (`rank`) has them. A folded column is open while a card is in it. */
export function withCarried(cols: BoardColumn[], moving: Row[], to: string, index: number | null, rank: (r: Row) => number): BoardColumn[] {
  if (!moving.length || !cols.some((k) => k.key === to)) return cols;
  const ids = new Set(moving.map(rowId));
  return cols.map((k) => {
    const rest = k.rows.some((r) => ids.has(rowId(r))) ? k.rows.filter((r) => !ids.has(rowId(r))) : k.rows;
    if (k.key !== to) return rest === k.rows ? k : { ...k, rows: rest };
    const at = Math.min(index ?? 0, rest.length);
    return { ...k, collapsed: false, rows: index == null ? [...rest, ...moving].sort((a, b) => rank(a) - rank(b)) : [...rest.slice(0, at), ...moving, ...rest.slice(at)] };
  });
}

/* ---------------- a drop ---------------- */
export interface Drop { /** the column's cards as they stand, the moving ones included if they're there */ column: Row[]; /** where they'd go, counted without the moving ones */ index: number }

/** Entry patches that put the moving entries at a place in a column (list boards in their own order). Renumbers the column when it's run out of room. */
export function placeEntries(moving: Row[], drop: Drop): EntryPatch[] {
  const ids = new Set(moving.map(rowId)), rest = drop.column.filter((r) => !ids.has(rowId(r)) && r.entry);
  const at = Math.max(0, Math.min(drop.index, rest.length));
  const before = rest[at - 1]?.entry?.position ?? null, after = rest[at]?.entry?.position ?? null;
  const slots = positionsBetween(before, after, moving.length);
  if (slots) return moving.map((r, i) => ({ id: r.entry!.id, position: slots[i] }));
  const all = [...rest.slice(0, at), ...moving, ...rest.slice(at)], nums = renumber(all.length);
  return all.map((r, i) => ({ id: r.entry!.id, position: nums[i] })).filter((p, i) => ids.has(p.id) || all[i].entry!.position !== p.position);
}
/** Would letting go here change anything? */
export function isSamePlace(moving: Row[], drop: Drop): boolean {
  const ids = new Set(moving.map(rowId)), first = drop.column.findIndex((r) => ids.has(rowId(r)));
  if (first < 0 || moving.length !== drop.column.filter((r) => ids.has(rowId(r))).length) return false;
  const together = moving.every((m, i) => drop.column[first + i] && rowId(drop.column[first + i]) === rowId(m));
  return together && drop.index === first;
}
export const columnValue = (key: string): Value | null => (key === NONE ? null : key);
