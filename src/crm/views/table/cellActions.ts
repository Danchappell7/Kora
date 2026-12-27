/* ============================================================
   KANBO CRM tables: what copy, paste, fill, clear and bulk edits do to
   the data. The sums are in clipboard.ts and edits.ts; this reads the
   cells, asks the attribute's own rules what a text means, saves once
   and offers one Undo for the lot.
   ============================================================ */
import type { Attribute, CrmRecord, Id, Row, Value } from "../../../../supabase/functions/_shared/crm/types";
import { resolve } from "../../../../supabase/functions/_shared/crm/filter";
import { isEmpty, normalizeValue, splitMulti } from "../../../../supabase/functions/_shared/crm/values";
import type { RecordPatch } from "../../data/backend";
import type { Crm, EvalCtx } from "../../contracts";
import { mayBringBack, newAddresses } from "../../kit/addBack";
import type { GridColumn } from "./GridParts";
import type { GridShape, Rect } from "./selection";
import { rowLinesIn } from "./selection";
import { canCarry, parseTsv, planFill, planPaste, recallCopy, rememberCopy, toHtml, toTsv, type Copied, type CopiedCell, type PasteCell } from "./clipboard";
import { clipText } from "./cellText";
import { planEdits, reportText, type Edit, type EditPlan } from "./edits";
import { rowBehind, valueIn } from "./links";
import type { RuleAskProps } from "./RuleAsk";
import { askTitle, needed, type Change } from "./missing";

const rowAt = (g: GridShape, r: number): Row | null => { const l = g.lines[r]; return l?.kind === "row" ? l.row : null; };

/* ---------------- reading ---------------- */
export function copyCells(g: GridShape, columns: GridColumn[], rect: Rect, ctx: EvalCtx): { text: string; html: string; copied: Copied; count: number } | null {
  const lines = rowLinesIn(g, rect), cols = columns.slice(rect.c0, rect.c1 + 1);
  if (!lines.length || !cols.length) return null;
  const texts: string[][] = [], values: CopiedCell[][] = [];
  for (const r of lines) {
    const row = rowAt(g, r)!;
    texts.push(cols.map((c) => clipText(row, c.col, c.info, ctx)));
    values.push(cols.map((c) => c.attr ? { type: c.attr.type, attr: c.attr.id, value: valueIn(row, c, ctx) } : { type: c.info?.type ?? "text", attr: null, value: c.col.attr === "$name" ? row.record.name : resolve(row, c.col, ctx) }));
  }
  const text = toTsv(texts), copied: Copied = { text, cells: values };
  rememberCopy(copied);
  return { text, html: toHtml(texts), copied, count: lines.length * cols.length };
}

/* ---------------- what a pasted text means ---------------- */
/** Names typed or pasted into a relationship: the records they mean, looked up together before the save. */
export async function lookUpNames(crm: Pick<Crm, "backend">, wanted: { text: string; attr: Attribute }[]): Promise<(text: string, objectIds: Id[]) => Id | null> {
  const found = new Map<string, Id>(), asks = new Map<string, { q: string; objectIds: Id[] }>();
  const keyOf = (q: string, objectIds: Id[]) => `${[...objectIds].sort().join(",")}|${q.trim().toLowerCase()}`;
  for (const { text, attr } of wanted) {
    const objectIds = attr.config.objects ?? [];
    for (const q of [text, ...splitMulti(attr, text)]) if (q.trim() && asks.size < 400) asks.set(keyOf(q, objectIds), { q: q.trim(), objectIds });
  }
  const list = [...asks];
  const says = (r: CrmRecord, q: string) => r.name.trim().toLowerCase() === q || Object.values(r.values).some((v) => (typeof v === "string" ? v.toLowerCase() === q : Array.isArray(v) && v.some((x) => typeof x === "string" && x.toLowerCase() === q)));
  for (let i = 0; i < list.length; i += 8) {
    await Promise.all(list.slice(i, i + 8).map(async ([key, { q, objectIds }]) => {
      try {
        const hits = await crm.backend.search(q, { ...(objectIds.length ? { objectIds } : {}), limit: 8 });
        const hit = hits.find((r) => says(r, q.toLowerCase()));
        if (hit) found.set(key, hit.id);
      } catch { /* that cell is reported as unread */ }
    }));
  }
  return (text, objectIds) => found.get(keyOf(text, objectIds)) ?? null;
}

type Ctx = EvalCtx & { findRecord?(text: string, objectIds: Id[]): Id | null | undefined };
function read(attr: Attribute, text: string, from: CopiedCell | null, ctx: Ctx): Edit["next"] {
  if (from && !isEmpty(from.value) && (canCarry(from, attr) || fits(from, attr, ctx))) {
    const v = from.value;
    // one value into many, or many into one: people and addresses carry over either way
    if (attr.multi && !Array.isArray(v)) return ok([v as string]);
    if (!attr.multi && attr.type !== "record" && Array.isArray(v)) return ok(v[0] ?? null);
    if (!attr.multi && attr.type === "record" && Array.isArray(v)) return ok(v.slice(0, 1));
    return ok(v);
  }
  if (!text.trim()) return ok(null);
  return normalizeValue(attr, text, ctx) as Edit["next"];
}
const ok = (value: Value | null): Edit["next"] => ({ ok: true, value });
/** Links from another relationship fit when every record is of a kind this one takes. */
function fits(from: CopiedCell, attr: Attribute, ctx: Ctx): boolean {
  if (from.type !== "record" || attr.type !== "record" || !Array.isArray(from.value)) return false;
  const kinds = attr.config.objects ?? [];
  return from.value.every((id) => { const o = ctx.record(id)?.objectId; return !!o && (!kinds.length || kinds.includes(o)); });
}

export interface Prepared { plan: EditPlan; rect: Rect | null; left: { rows?: number; cols?: number; readOnly?: number } }

export async function preparePaste(crm: Pick<Crm, "backend">, g: GridShape, columns: GridColumn[], rect: Rect, text: string, ctx: Ctx): Promise<Prepared> {
  const carried = recallCopy(text), cells = parseTsv(text);
  const rowLines: number[] = [];
  g.lines.forEach((l, i) => { if (l.kind === "row") rowLines.push(i); });
  const laid = planPaste({ rows: cells.length, cols: cells[0]?.length ?? 0 }, rect, rowLines, columns.length);
  const from = (c: PasteCell) => carried?.cells[c.sr]?.[c.sc] ?? null;
  const names = laid.cells.flatMap((c) => {
    const attr = columns[c.c].editable ? columns[c.c].attr : null, t = cells[c.sr][c.sc], had = from(c);
    return attr?.type === "record" && t.trim() && !(had && (canCarry(had, attr) || fits(had, attr, ctx))) ? [{ text: t, attr }] : [];
  });
  const findRecord = names.length ? await lookUpNames(crm, names) : ctx.findRecord;
  const full: Ctx = { ...ctx, findRecord };
  let readOnly = 0;
  const edits: Edit[] = [];
  for (const c of laid.cells) {
    const column = columns[c.c], row = rowAt(g, c.r), t = cells[c.sr][c.sc];
    if (!row) continue;
    if (!column.editable || !column.attr) { if (t !== clipText(row, column.col, column.info, ctx)) readOnly++; continue; }
    const at = rowBehind(row, column, ctx);
    if ("why" in at) { if (t !== clipText(row, column.col, column.info, ctx)) readOnly++; continue; }
    edits.push({ row: at.row, attr: column.attr, text: t, next: read(column.attr, t, from(c), full) });
  }
  return { plan: planEdits(edits), rect: laid.rect, left: { rows: laid.droppedRows, cols: laid.droppedCols, readOnly } };
}

export function prepareFill(g: GridShape, columns: GridColumn[], rect: Rect, to: number, ctx: EvalCtx): Prepared {
  const rowLines: number[] = [];
  g.lines.forEach((l, i) => { if (l.kind === "row") rowLines.push(i); });
  const src = rowLines.filter((r) => r >= rect.r0 && r <= rect.r1);
  const edits: Edit[] = [];
  let readOnly = 0, linked = 0;
  for (const c of planFill(rect, to, rowLines)) {
    const column = columns[c.c], row = rowAt(g, c.r), source = rowAt(g, src[c.sr]);
    if (!row || !source) continue;
    if (!column.editable || !column.attr) { readOnly++; continue; }
    const at = rowBehind(row, column, ctx);
    if ("why" in at) { linked++; continue; }
    edits.push({ row: at.row, attr: column.attr, next: ok(valueIn(source, column, ctx)) });
  }
  return { plan: planEdits(edits), rect: null, left: { readOnly: linked + (edits.length ? 0 : readOnly) } };
}

export function prepareClear(g: GridShape, columns: GridColumn[], rect: Rect, ctx: EvalCtx): Prepared {
  const edits: Edit[] = [];
  let readOnly = 0, linked = 0;
  for (const r of rowLinesIn(g, rect)) {
    const row = rowAt(g, r)!;
    for (let c = rect.c0; c <= rect.c1; c++) {
      const column = columns[c];
      if (!column?.editable || !column.attr) { if (column) readOnly++; continue; }
      const at = rowBehind(row, column, ctx);
      if ("why" in at) { linked++; continue; }
      const now = valueIn(row, column, ctx);
      edits.push({ row: at.row, attr: column.attr, next: ok(column.attr.type === "checkbox" ? (now === true ? false : now) : null) });
    }
  }
  return { plan: planEdits(edits), rect: null, left: { readOnly: linked + (edits.length ? 0 : readOnly) } };
}

/* ---------------- saving ---------------- */
export interface SaveTools {
  crm: Crm; objectId: Id; listId: Id | null;
  toast: { toast(m: string): void; action(m: string, label: string, run: () => void, place: number): void };
  celebrate(): void;
  /** rows hold still while the save lands */
  hold(): void;
  /** a rule needs more first: the form that asks for it */
  askDetails(q: Omit<RuleAskProps, "onClose">): void;
}
const UNDO_MS = 300_000;
/** One message at a time: a newer one takes the last one's place, so what it says about cells it couldn't read is never left waiting its turn. */
export const CELLS_TOAST = { key: "kct-cells" };
/** One save, one message, one Undo. Resolves false when nothing was saved (the store has said why). */
export async function applyPlan(t: SaveTools, prep: Prepared, verb: string): Promise<boolean> {
  const { plan, left } = prep, { crm } = t;
  if (!plan.changed) { t.toast.toast(reportText(verb, plan, left)); return false; }
  const changes = plan.records.flatMap((x): Change[] => { const record = x.id ? crm.peek(x.id) : undefined; return record ? [{ row: { record, entry: null }, values: x.values }] : []; });
  const typed = newAddresses(crm, plan.records.map((x) => { const r = x.id ? crm.peek(x.id) : undefined; return { objectId: r?.objectId ?? t.objectId, was: r?.values, values: x.values }; }));
  if (typed.length && !(await mayBringBack(crm, typed))) return false;
  if (!needed(changes, crm, crm.evalCtx()).length) return put(t, prep, verb, plan.records);
  return new Promise<boolean>((done) => t.askDetails({ title: askTitle(crm, changes), changes, onSave: async (rows) => { const saved = await put(t, prep, verb, rows); if (saved) done(true); return saved; }, onCancel: () => done(false) }));
}
async function put(t: SaveTools, { plan, left }: Prepared, verb: string, records: RecordPatch[]): Promise<boolean> {
  const { crm } = t;
  t.hold();
  // one save for each kind of record: a cell can belong to a linked one
  const by = new Map<Id, RecordPatch[]>();
  for (const x of records) { const o = (x.id && crm.peek(x.id)?.objectId) || t.objectId; by.set(o, [...(by.get(o) ?? []), x]); }
  const message = reportText(verb, plan, left);
  // ⌘Z takes it back from the moment it shows, and reaches back past the message, which only ever speaks for the newest change
  const { saved, undo, place } = crm.act.asOne(message, { records: [...by].map(([objectId, rows]) => ({ objectId, rows })), entries: t.listId ? [{ listId: t.listId, rows: plan.entries }] : [] }, UNDO_MS);
  const done = await saved;
  if (done === "none" || done === "undone") return false;
  if (plan.celebrate) t.celebrate();
  const plain = plan.changed === 1 && !plan.failed.length && !left.rows && !left.cols && !left.readOnly;
  if (!plain) t.toast.action(message, "Undo", undo, place);      // one cell says it all by itself, as typing in it does
  return true;
}
