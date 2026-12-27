/* What a cell says as text: for the clipboard (as a spreadsheet wants it), the quick filter and fitting a column. */
import type { Attribute, ColumnFormat, ColumnRef, Row, Value } from "../../../../supabase/functions/_shared/crm/types";
import { STRENGTH_LABELS, sinceOf } from "../../../../supabase/functions/_shared/crm/types";
import { cellText, columnInfo, resolve } from "../../../../supabase/functions/_shared/crm/filter";
import { fold, formatValue, isEmpty, withFormat } from "../../../../supabase/functions/_shared/crm/values";
import { formatDateTime, formatDay, localDay } from "../../../../supabase/functions/_shared/crm/time";
import type { ColumnInfo, EvalCtx } from "../../contracts";

const plainNumber = (n: number): string => String(Math.round(n * 1e6) / 1e6);

/** The words on screen. */
export function displayText(row: Row, col: ColumnRef, info: ColumnInfo | null, ctx: EvalCtx, format?: ColumnFormat): string {
  if (col.attr === "$name" && !col.via?.length) return row.record.name;
  if (sinceOf(col.attr)) return cellText(row, col, ctx);
  if (info?.type === "tasks" && !col.via?.length) { const t = ctx.nextTaskOf?.(row.record.id); if (t) return t.dueDate ? `${t.title} ${formatDay(t.dueDate)}` : t.title; }
  return textOf(resolve(row, col, ctx), info, ctx, false, format);
}
/** The words for a spreadsheet: numbers without a currency sign, dates it can read, TRUE and FALSE. */
export function clipText(row: Row, col: ColumnRef, info: ColumnInfo | null, ctx: EvalCtx): string {
  if (col.attr === "$name" && !col.via?.length) return row.record.name;
  return textOf(resolve(row, col, ctx), info, ctx, true);
}

function textOf(v: Value | null, info: ColumnInfo | null, ctx: EvalCtx, clip: boolean, format?: ColumnFormat): string {
  if (isEmpty(v) || v == null) return "";
  const type = info?.type;
  const list = Array.isArray(v) ? v : null;
  switch (type) {
    case "id": return String(v);
    case "lists": return (list ?? [String(v)]).map((id) => listName(ctx, id)).filter(Boolean).join(", ");
    case "tasks": return String(v);
    case "user": return (list ?? [String(v)]).map((id) => ctx.memberName(id) ?? "").filter(Boolean).join(", ");
    case "record": return (list ?? [String(v)]).map((id) => ctx.record(id)?.name ?? "").filter(Boolean).join(", ");
    case "strength": return typeof v === "number" ? STRENGTH_LABELS[v as 0] ?? "" : (ctx.memberName(String(v)) ?? "");
    case "interaction": return typeof v === "string" ? when(v, ctx, clip) : "";
    default: break;
  }
  if (clip) {
    if (typeof v === "number") return plainNumber(v);
    if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
    if (type === "date" && typeof v === "string") return v;
    if (type === "timestamp" && typeof v === "string") return when(v, ctx, true);
  }
  if (info?.attr) return formatValue(withFormat(info.attr, format), v, ctx);
  if (type === "timestamp" && typeof v === "string") return when(v, ctx, clip);
  return list ? list.join(", ") : typeof v === "object" ? String((v as { full?: string }).full ?? "") : String(v);
}
function when(iso: string, ctx: EvalCtx, clip: boolean): string {
  if (!clip) return formatDateTime(iso, ctx.tz);
  const t = new Intl.DateTimeFormat("en-GB", { timeZone: ctx.tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : `${localDay(iso, ctx.tz)} ${t.format(d)}`;
}
const listName = (ctx: EvalCtx, id: string): string => (ctx as EvalCtx & { listName?(id: string): string | undefined }).listName?.(id) ?? "";

/* ---------------- the quick filter ---------------- */
export interface QuickFilter {
  (rows: Row[], text: string, cols: ColumnRef[], ctx: EvalCtx, ms?: number): Row[];
  /** false when `ms` ran out before every row was read: ask again and it goes on from there. Until then this is only part of the answer. */
  done: boolean;
}
/** Does what this column says follow more than the row itself: a linked record's name, a formula, its tasks and lists, the days in a stage? */
const follows = (col: ColumnRef, info: ColumnInfo | null): boolean => !!col.via?.length || !!sinceOf(col.attr) || ["record", "formula", "lists", "tasks"].includes(info?.type ?? "");
/** Rows that have every word typed, somewhere in the columns shown. What a row says is worked out once and kept with it; what it says about
 *  anything else is worked out again as soon as one of those has arrived or changed: that's a new `ctx`. */
export function makeQuickFilter(): QuickFilter {
  let said = new WeakMap<Row, { own: string; others: string; from: EvalCtx }>(), sig: unknown[] = [];
  const find = ((rows, text, cols, ctx, ms = Infinity) => {
    find.done = true;
    const words = fold(text.trim()).split(/\s+/).filter(Boolean);
    if (!words.length) return rows;
    const infos = cols.map((c) => columnInfo(c, ctx)), now = [JSON.stringify(cols), ctx.tz, ctx.currency, (ctx as { members?: unknown }).members, ...infos.map((i) => i?.attr?.config)];
    if (now.length !== sig.length || now.some((x, i) => x !== sig[i])) { sig = now; said = new WeakMap(); }
    const which = (moves: boolean) => cols.flatMap((c, i) => (follows(c, infos[i]) === moves ? [i] : [])), own = which(false), others = which(true);
    const read = (r: Row, of: number[]) => fold(of.map((i) => displayText(r, cols[i], infos[i], ctx)).join("\n"));
    const until = Date.now() + ms;
    let n = 0;
    return rows.filter((r) => {
      let s = said.get(r);
      if (!s || (s.from !== ctx && others.length)) {
        if (++n % 64 === 0 && Date.now() > until) find.done = false;
        if (find.done) {
          if (!s) said.set(r, s = { own: `${fold(r.record.name)}\n${read(r, own)}`, others: "", from: ctx });
          s.others = read(r, others); s.from = ctx;
        }
      }
      return !!s && words.every((w) => s!.own.includes(w) || s!.others.includes(w));
    });
  }) as QuickFilter;
  find.done = true;
  return find;
}

/** The attribute a column edits, if it does: its own, or the name attribute behind the name column. Never one reached through a link. */
export function editableAttr(col: ColumnRef, info: ColumnInfo | null, nameAttr: Attribute | null): Attribute | null {
  if (col.via?.length) return null;
  if (col.attr === "$name") return nameAttr;
  return info && !info.readOnly ? info.attr : null;
}
