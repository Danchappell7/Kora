/* ============================================================
   KANBO CRM tables: what the grid draws, top to bottom, and which of
   it is on screen. Pure. A line is a group's heading, a row, or the
   "new" line at the end of a group (or of the table). Every line has
   the same height, so finding one is a multiplication, at any size.
   ============================================================ */
import type { Row } from "../../../../supabase/functions/_shared/crm/types";

export interface ArrangedGroup { key: string; label: string; color?: string; rows: Row[] }
export interface Arranged { groups: ArrangedGroup[] | null; rows: Row[] }

export type Line =
  | { kind: "group"; key: string; group: ArrangedGroup; collapsed: boolean }
  | { kind: "row"; key: string; row: Row; id: string; n: number; group?: string }
  | { kind: "new"; key: string; group?: string };

/** A row's identity on screen: its entry in a list (a record can be there twice), else its record. */
export const rowId = (r: Row): string => r.entry?.id ?? r.record.id;

export function buildLines(a: Arranged, opts: { collapsed?: ReadonlySet<string>; canAdd?: boolean } = {}): Line[] {
  const out: Line[] = [];
  let n = 0;
  const push = (rows: Row[], group?: string) => {
    const pre = group == null ? "" : `${group}|`;
    for (const row of rows) { const id = rowId(row); out.push({ kind: "row", key: pre + id, row, id, n: ++n, group }); }
  };
  if (!a.groups) {
    push(a.rows);
    if (opts.canAdd) out.push({ kind: "new", key: "$new" });
    return out;
  }
  for (const g of a.groups) {
    const collapsed = !!opts.collapsed?.has(g.key);
    out.push({ kind: "group", key: `$group:${g.key}`, group: g, collapsed });
    if (collapsed) { n += g.rows.length; continue; }
    push(g.rows, g.key);
    if (opts.canAdd) out.push({ kind: "new", key: `$new:${g.key}`, group: g.key });
  }
  return out;
}

/** The lines on screen as [from, to). Scrolled past the end (the table has just got shorter), it's the last screenful. */
export function lineWindow(count: number, lineH: number, scrollTop: number, viewport: number, overscan = 8): [number, number] {
  const fits = Math.ceil(viewport / lineH), first = Math.min(Math.floor(scrollTop / lineH), Math.max(0, count - fits));
  return [Math.max(0, first - overscan), Math.min(count, first + fits + 1 + overscan)];
}

/** The scroll position that shows [start, end), moving as little as possible. `lead` and `trail` are covered by pinned things. */
export function scrollToShow(scroll: number, viewport: number, start: number, end: number, lead: number, trail: number): number {
  if (start < scroll + lead) return Math.max(0, start - lead);
  if (end > scroll + viewport - trail) return Math.max(0, Math.min(end - viewport + trail, start - lead));
  return scroll;
}

/* ---------------- holding still ----------------
   A row that's just been edited stays where it is, even when the edit
   means it now sorts elsewhere or no longer matches the filter: the
   table only re-sorts once the person has moved on to another row. */

export interface Held { groups: { key: string; label: string; color?: string; ids: string[] }[] | null; ids: string[]; known: Set<string>; /** made here since: shown whatever the filter says, in this group */ mine: Map<string, string | null> }

export function hold(a: Arranged): Held {
  const ids = a.rows.map(rowId);
  return { ids, known: new Set(ids), mine: new Map(), groups: a.groups?.map((g) => ({ key: g.key, label: g.label, color: g.color, ids: g.rows.map(rowId) })) ?? null };
}

/** The held order over today's rows: edited rows in place, deleted ones gone, new ones at the end. `fresh` arranges the newcomers. */
export function applyHold(h: Held, rows: Row[], everKnown: ReadonlySet<string>, fresh: (rows: Row[]) => Arranged): Arranged {
  const byId = new Map<string, Row>();
  const mine: Row[] = [], others: Row[] = [];
  for (const r of rows) {
    const id = rowId(r);
    byId.set(id, r);
    if (h.known.has(id)) continue;
    if (h.mine.has(id)) mine.push(r);
    else if (!everKnown.has(id)) others.push(r);
  }
  const pick = (ids: string[]) => { const out: Row[] = []; for (const id of ids) { const r = byId.get(id); if (r) out.push(r); } return out; };
  const added = others.length ? fresh(others) : { groups: null, rows: [] };
  if (!h.groups) return { groups: null, rows: [...pick(h.ids), ...added.rows, ...mine] };
  const groups: ArrangedGroup[] = h.groups.map((g) => ({
    key: g.key, label: g.label, color: g.color,
    rows: [...pick(g.ids), ...(added.groups?.find((x) => x.key === g.key)?.rows ?? []), ...mine.filter((r) => h.mine.get(rowId(r)) === g.key)],
  }));
  for (const g of added.groups ?? []) if (!h.groups.some((x) => x.key === g.key)) groups.push(g);
  const placed = new Set(groups.flatMap((g) => g.rows.map(rowId)));
  const stray = mine.filter((r) => !placed.has(rowId(r)));
  if (stray.length && groups.length) groups[groups.length - 1] = { ...groups[groups.length - 1], rows: [...groups[groups.length - 1].rows, ...stray] };
  const seen = new Set<string>(), all: Row[] = [];
  for (const g of groups) for (const r of g.rows) { const id = rowId(r); if (!seen.has(id)) { seen.add(id); all.push(r); } }
  return { groups, rows: all };
}
