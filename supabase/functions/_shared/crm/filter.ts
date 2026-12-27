// ============================================================
// KANBO CRM — reading a column, filtering, sorting, grouping and
// calculating over rows (a record, and its entry in a list). The table,
// boards, reports, rules and workflows all go through here, so a view
// and an automation can never read the same filter two ways.
//
// How it stays quick on 20,000 rows: a column or a filter is compiled
// once (what it reads, the folded search words, the day bounds as
// numbers) and remembered against its context, and sorting works out
// every key before it compares anything.
//
// What filters mean:
//  · an unfinished condition (no value yet) is left out, and an empty
//    group matches everything; a condition on an attribute that no longer
//    exists matches nothing, so an automation can't widen by accident.
//  · through a relationship, a condition holds when any linked record has
//    it; "is not", "doesn't contain" and "none of" when no linked one does.
//  · text ignores case and accents. Days are the person's own.
// ============================================================
import { OPTION_COLORS, STRENGTH_LABELS, sinceOf } from "./types.ts";
import type { AttrConfig, Attribute, AttrType, Calc, ColumnFormat, ColumnRef, CommsPoint, Condition, FilterGroup, FilterOp, Id, IsoDate, LocationValue, NameValue, PseudoAttr, RelativeRange, Row, Sort, Value } from "./types.ts";
import type { ColumnInfo, ColumnType, EvalCtx, RowGroup } from "./evalTypes.ts";
import { countryCode, findOption, fold, formatLocation, formatNumber, formatValue, isEmpty, normalizeValue, parseDomain, parseEmail, parseNumber, parsePhone, readWhen, sortKey, sortText, withFormat } from "./values.ts";
import { addDays, bucketLabel, dayNumber, dayStart, formatDay, isDay, localDay, rangeDays, startOfBucket, validDay } from "./time.ts";
import type { AnyRange } from "./time.ts";
import { evaluateFormula, formulaOutput } from "./formula.ts";

export type { ColumnInfo, ColumnType, EvalCtx, RowGroup };

// ---------- columns ----------
const PSEUDO_COLS: Record<PseudoAttr, { type: ColumnType; title: string; readOnly: boolean; multi?: boolean }> = {
  $name: { type: "text", title: "Name", readOnly: false },
  $created_at: { type: "timestamp", title: "Created", readOnly: true },
  $created_by: { type: "user", title: "Created by", readOnly: true },
  $updated_at: { type: "timestamp", title: "Updated", readOnly: true },
  $record_id: { type: "id", title: "Record ID", readOnly: true },
  $next_task: { type: "tasks", title: "Next task", readOnly: true },   // the day it's due, or its title when it has none
  $lists: { type: "lists", title: "Lists", readOnly: true, multi: true },
  $entry_created_at: { type: "timestamp", title: "Added to list", readOnly: true },
  $entry_created_by: { type: "user", title: "Added to list by", readOnly: true },
};
const fakes = new Map<string, Attribute>();
/** pseudo columns behave as attributes of these types when formatting and sorting */
function pseudoAttribute(id: PseudoAttr): Attribute {
  let a = fakes.get(id);
  if (!a) {
    const p = PSEUDO_COLS[id], type: AttrType = p.type === "tasks" ? "date" : p.type === "id" || p.type === "lists" ? "text" : p.type;
    a = { id, workspaceId: "", objectId: null, listId: null, slug: id, title: p.title, description: "", type, config: {}, multi: !!p.multi, required: false, unique: false, system: true, archived: false, defaultValue: null, position: 0 };
    fakes.set(id, a);
  }
  return a;
}
const isPseudo = (id: string): id is PseudoAttr => id in PSEUDO_COLS;
/** "$since:<status attribute>": how long a row has been in the stage it's in, a number of days nobody types. */
const sinceCols = new WeakMap<Attribute, Attribute>();
function sinceAttribute(status: Attribute): Attribute {
  let a = sinceCols.get(status);
  if (!a) {
    a = { ...status, id: `$since:${status.id}`, slug: `$since:${status.id}`, title: `Time in ${/^\p{Lu}\p{Ll}/u.test(status.title) ? status.title[0].toLowerCase() + status.title.slice(1) : status.title}`, description: "", type: "number", config: {}, multi: false, required: false, unique: false, defaultValue: null };
    sinceCols.set(status, a);
  }
  return a;
}
const daysWords = (n: number): string => { const r = Math.round(n * 10) / 10; return `${formatNumber(r)} day${r === 1 ? "" : "s"}`; };
/** On one row it's whole days, as people count them. */
const stayWords = (n: number): string => (n < 1 ? "Under a day" : daysWords(Math.floor(n)));

/** How a column's values compare, once formulas and Kanbo-written ones are seen through. */
type Kind = "text" | "number" | "checkbox" | "date" | "timestamp" | "option" | "user" | "record" | "name" | "email" | "phone" | "domain" | "location" | "strength" | "lists";
interface Column {
  ref: ColumnRef; info: ColumnInfo; attr: Attribute; kind: Kind; via: Attribute[] | null;
  /** counted in days and never typed: time in a stage */
  days?: boolean;
  /** the attribute's value on this very row (no relationships) */
  leaf(row: Row): Value | null;
  /** each value reached; one per linked record when there's a relationship on the way */
  all(row: Row): Value[];
  /** the cell */
  get(row: Row): Value | null;
}

const kindOf = (attr: Attribute, type: ColumnType, ctx: EvalCtx): Kind => {
  switch (type) {
    case "number": case "currency": case "rating": return "number";
    case "checkbox": case "date": case "timestamp": case "user": case "record": case "name": case "email": case "phone": case "domain": case "location": case "lists": return type;
    case "select": case "status": return "option";
    case "interaction": return "timestamp";
    case "tasks": return "date";
    case "strength": return attr.config.comms === "strongest" ? "user" : "strength";
    case "formula": { const o = formulaOutput(attr, ctx); return o === "currency" ? "number" : o ?? "text"; }
    default: return "text";
  }
};

function leafReader(attr: Attribute, ctx: EvalCtx): (row: Row) => Value | null {
  const id = attr.id, status = sinceOf(id);
  if (status) return (r) => {
    if (blank(attr.listId ? r.entry?.values[status] : r.record.values[status])) return null;
    const at = Date.parse(ctx.stageSince?.(r, status) ?? "");
    return at === at ? Math.max(0, Math.floor((ctx.now.getTime() - at) / 8_640_000) / 10) : null;       // null while its history is on the way
  };
  if (isPseudo(id)) switch (id) {
    case "$name": return (r) => r.record.name || null;
    case "$created_at": return (r) => r.record.createdAt || null;
    case "$created_by": return (r) => r.record.createdBy;
    case "$updated_at": return (r) => r.record.updatedAt || null;
    case "$record_id": return (r) => r.record.id;
    case "$next_task": return (r) => ctx.nextTask?.(r.record.id) || null;
    case "$lists": return (r) => { const l = ctx.listIdsOf?.(r.record.id); return l && l.length ? l : null; };
    case "$entry_created_at": return (r) => r.entry?.createdAt || null;
    case "$entry_created_by": return (r) => r.entry?.createdBy ?? null;
  }
  switch (attr.type) {
    case "formula": return (r) => evaluateFormula(attr, r, ctx);
    case "interaction": { const k = attr.config.comms ?? "last"; return (r) => (r.record.comms?.[k] as CommsPoint | undefined)?.at ?? null; }
    case "strength": return attr.config.comms === "strongest" ? (r) => r.record.comms?.strongest ?? null : (r) => r.record.comms?.strength ?? null;
  }
  return attr.listId ? (r) => r.entry?.values[id] ?? null : (r) => r.record.values[id] ?? null;
}
const blank = (v: Value | null | undefined): v is null | undefined => v === null || v === undefined || v === "" || (typeof v === "object" && isEmpty(v));

function linkedRows(row: Row, via: Attribute[], ctx: EvalCtx): Row[] {
  // (nearly always one step to one record, asked for every row of a table: nothing to sort out)
  if (via.length === 1) {
    const a = via[0], ids = a.listId ? row.entry?.values[a.id] : row.record.values[a.id];
    if (!Array.isArray(ids) || !ids.length) return [];
    if (ids.length === 1) { const rec = ctx.record(ids[0]); return rec ? [{ record: rec, entry: null }] : []; }
  }
  let at: Row[] = [row];
  for (const a of via) {
    const next: Row[] = [], seen = new Set<Id>();
    for (const r of at) {
      const ids = a.listId ? r.entry?.values[a.id] : r.record.values[a.id];
      if (Array.isArray(ids)) for (const id of ids) if (!seen.has(id)) { seen.add(id); const rec = ctx.record(id); if (rec) next.push({ record: rec, entry: null }); }
    }
    at = next;
    if (!at.length) break;
  }
  return at;
}

/** One cell from several linked records: amounts add up, dates give the latest, the rest list every value once. */
function rollUp(kind: Kind, attr: Attribute, vs: Value[]): Value | null {
  if (!vs.length) return null;
  if (vs.length === 1) return vs[0];
  switch (kind) {
    case "number": { if (sinceOf(attr.id)) return Math.max(...vs.map(Number));          // days in a stage don't add up: the longest
      let s = 0, n = 0; for (const v of vs) if (typeof v === "number") { s += v; n++; } return !n ? null : attr.type === "rating" || attr.config.percent ? s / n : Math.round(s * 1e8) / 1e8; }
    case "strength": return Math.max(...vs.map((v) => (typeof v === "number" ? v : 0)));
    case "date": { const d = vs.map(String).sort(); return d[attr.id === "$next_task" ? 0 : d.length - 1]; }          // the next of all their tasks
    case "timestamp": return vs.map(String).reduce((a, b) => (Date.parse(b) > Date.parse(a) ? b : a));
    case "checkbox": return vs.some((v) => v === true);
    case "name": { const full = [...new Set(vs.map((v) => (v as NameValue).full))].join(", "); return { first: "", last: "", full }; }
    case "location": return vs[0];
    case "text": return attr.type === "url" ? vs[0] : [...new Set(vs.map(String))].join(", ");
  }
  const out: string[] = [];
  for (const v of vs) for (const s of Array.isArray(v) ? v : [String(v)]) if (!out.includes(s)) out.push(s);
  return out;
}

const columnCache = new WeakMap<EvalCtx, WeakMap<ColumnRef, Column>>();
function column(ref: ColumnRef, ctx: EvalCtx): Column | null {
  let forCtx = columnCache.get(ctx);
  if (!forCtx) { forCtx = new WeakMap(); columnCache.set(ctx, forCtx); }
  const pseudo = isPseudo(ref.attr), timed = sinceOf(ref.attr);
  const status = timed ? ctx.attrs.get(timed) : undefined;
  const attr = pseudo ? pseudoAttribute(ref.attr as PseudoAttr) : timed ? (status?.type === "status" ? sinceAttribute(status) : undefined) : ctx.attrs.get(ref.attr);
  if (!attr) return null;
  const had = forCtx.get(ref);
  if (had && had.attr === attr) return had;
  let via: Attribute[] | null = null;
  if (ref.via?.length) {
    via = [];
    for (const id of ref.via) { const a = ctx.attrs.get(id); if (!a || a.type !== "record") return null; via.push(a); }
  }
  if (ctx.view && isArchived(ref, ctx)) return null;
  const type: ColumnType = pseudo ? PSEUDO_COLS[ref.attr as PseudoAttr].type : attr.type;
  const kind = kindOf(attr, type, ctx), leaf = leafReader(attr, ctx);
  const titles = [...(via ?? []).map((a) => a.title), attr.title];
  const fixed = !!timed || (pseudo ? PSEUDO_COLS[ref.attr as PseudoAttr].readOnly : attr.type === "formula" || attr.type === "interaction" || attr.type === "strength");
  const info: ColumnInfo = {
    type, title: titles.join(" › "), attr: pseudo || timed ? null : attr, multi: attr.multi || !!via?.some((a) => a.multi),
    readOnly: !!via || fixed, ...(via && !fixed && !attr.listId ? { viaTarget: true as const } : {}),
    ...(status && timed && status.config.options?.some((o) => o.targetDays) ? { timed: true as const } : {}),
  };
  const path = via;
  const all = path
    ? (row: Row) => { const out: Value[] = []; for (const r of linkedRows(row, path, ctx)) { const v = leaf(r); if (!blank(v)) out.push(v); } return out; }
    : (row: Row) => { const v = leaf(row); return blank(v) ? [] : [v]; };
  const get = path ? (row: Row) => rollUp(kind, attr, all(row)) : (row: Row) => { const v = leaf(row); return blank(v) ? null : v; };
  const c: Column = { ref, info, attr, kind, via, leaf, all, get, ...(timed ? { days: true } : {}) };
  forCtx.set(ref, c);
  return c;
}

/** On an attribute that's been archived, or reached through one. */
export const isArchived = (col: ColumnRef, ctx: EvalCtx): boolean => !!ctx.attrs.get(sinceOf(col.attr) ?? col.attr)?.archived || !!col.via?.some((id) => ctx.attrs.get(id)?.archived);
/** What a view leaves out of its filter: a condition on an archived attribute, and a group of nothing else. */
export const isShelved = (x: Condition | FilterGroup, ctx: EvalCtx): boolean => (isGroup(x) ? !!x.items.length && x.items.every((y) => isShelved(y, ctx)) : isArchived(x.col, ctx));
const viewCtxs = new WeakMap<EvalCtx, EvalCtx>();
/** The same, for drawing a view with. Archiving an attribute takes its columns, filters, sorts and groups out of every table and board; the
 *  view goes on keeping them, so restoring the attribute brings them back. Formulas, rules, workflows and reports go on reading it. */
export function forView(ctx: EvalCtx): EvalCtx {
  if (ctx.view) return ctx;
  let v = viewCtxs.get(ctx);
  if (!v) { v = [...ctx.attrs.values()].some((a) => a.archived) ? { ...ctx, view: true } : ctx; viewCtxs.set(ctx, v); }
  return v;
}

/** What a cell holds. Through a relationship to several records: amounts are added up, dates give the latest,
 *  ids, options, emails and so on are listed together. */
export function resolve(row: Row, col: ColumnRef, ctx: EvalCtx): Value | null {
  return column(col, ctx)?.get(row) ?? null;
}
/** Each value on its own: one per linked record. */
export function resolveAll(row: Row, col: ColumnRef, ctx: EvalCtx): Value[] {
  return column(col, ctx)?.all(row) ?? [];
}
/** What a column is; null when its attribute (or one on the way to it) no longer exists. Pseudo columns have no `attr`. */
export function columnInfo(col: ColumnRef, ctx: EvalCtx): ColumnInfo | null {
  return column(col, ctx)?.info ?? null;
}
/** Where a linked column's value is kept for this row: the one record at the end of the link and its attribute, or why it
 *  can't be changed from here. Exactly one record has to be linked at each step. Whether the person may write there is
 *  the caller's to ask (`crm.level` on the record's object, or the save itself). */
export function targetOf(row: Row, col: ColumnRef, ctx: EvalCtx): { recordId: Id; attributeId: Id } | { why: string } {
  const c = column(col, ctx);
  if (!c?.via || !c.info.viaTarget) return { why: "This can’t be changed from here." };
  let at: Row = row;
  for (const a of c.via) {
    const v = a.listId ? at.entry?.values[a.id] : at.record.values[a.id], ids = Array.isArray(v) ? [...new Set(v)] : [];
    const to = a.config.objects?.length === 1 ? ctx.objects.get(a.config.objects[0]) : undefined, many = to?.plural.toLowerCase() ?? "records", one = to?.singular.toLowerCase() ?? "record";
    if (!ids.length) return { why: `Nothing is linked under ${a.title} yet, so link a ${one} first.` };
    if (ids.length > 1) return { why: `Linked to ${ids.length} ${many}, so open one to change it.` };
    const rec = ctx.record(ids[0]);
    if (!rec) return { why: `You can’t open the linked ${one}.` };
    at = { record: rec, entry: null };
  }
  let attr: Attribute | undefined = c.attr;
  if (col.attr === "$name") {
    const mine = [...ctx.attrs.values()].filter((a) => a.objectId === at.record.objectId && !a.archived), by = ctx.objects.get(at.record.objectId)?.nameAttribute;
    attr = mine.find((a) => a.id === by) ?? mine.find((a) => a.type === "name") ?? mine.find((a) => a.slug === "name");
  }
  // a link may lead to several kinds of record, and the attribute belongs to one of them
  return attr && attr.objectId === at.record.objectId ? { recordId: at.record.id, attributeId: attr.id } : { why: "The linked record doesn’t have this attribute." };
}
/** The attribute to format a column's values with: its own, or a stand-in for a pseudo column. */
export function columnAttribute(col: ColumnRef, ctx: EvalCtx): Attribute | null {
  return column(col, ctx)?.attr ?? null;
}
const listNames = (v: Value | null, ctx: EvalCtx) => (Array.isArray(v) ? v.map((id) => ctx.listName?.(id)).filter(Boolean).join(", ") || `${v.length} list${v.length === 1 ? "" : "s"}` : "");
/** A cell in words, for exports, copying and the quick filter. */
export function cellText(row: Row, col: ColumnRef, ctx: EvalCtx): string {
  const c = column(col, ctx);
  if (!c) return "";
  const v = c.get(row);
  return c.kind === "lists" ? listNames(v, ctx) : c.days && typeof v === "number" ? stayWords(v) : wordsOf(c, v, ctx);
}
function wordsOf(c: Column, v: Value | null, ctx: EvalCtx): string {
  if (v === null) return "";
  if (c.days) return typeof v === "number" ? daysWords(v) : "";
  if (c.attr.type === "formula" && !c.attr.config.output) return formatValue({ ...c.attr, config: { ...c.attr.config, output: formulaOutput(c.attr, ctx) } }, v, ctx);
  return formatValue(c.attr, v, ctx);
}

// ---------- filters ----------
type Pred = (row: Row) => boolean;
const never: Pred = () => false;
const listOf = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === null || v === undefined || v === "" ? [] : [v]).filter((x) => x !== null && x !== undefined && x !== "");
const ordered = (a: number, b: number): [number, number] => (a > b ? [b, a] : [a, b]);

/** something true of any value reached (never of an empty one) */
function anyOf(c: Column, test: (v: string | number | boolean | NameValue | LocationValue) => boolean): Pred {
  const hit = (v: Value): boolean => {
    if (!Array.isArray(v)) return test(v);
    for (let i = 0; i < v.length; i++) if (test(v[i])) return true;
    return false;
  };
  if (!c.via) { const { leaf } = c; return (row) => { const v = leaf(row); return !blank(v) && hit(v); }; }
  return (row) => { for (const v of c.all(row)) if (hit(v)) return true; return false; };
}
const not = (p: Pred): Pred => (row) => !p(row);

/** the words a value is searched by */
function haystack(c: Column, ctx: EvalCtx): (v: unknown) => string {
  switch (c.kind) {
    case "name": return (v) => fold((v as NameValue).full || `${(v as NameValue).first} ${(v as NameValue).last}`);
    case "location": return (v) => fold(typeof v === "object" ? formatLocation(v as LocationValue) : String(v));
    case "option": { const m = new Map((c.attr.config.options ?? []).map((o) => [o.id, fold(o.title)])); return (v) => m.get(String(v)) ?? ""; }
    case "user": return (v) => fold(ctx.memberName(String(v)) ?? "");
    case "record": return (v) => fold(ctx.record(String(v))?.name ?? "");
    case "lists": return (v) => fold(ctx.listName?.(String(v)) ?? "");
    case "number": case "strength": return (v) => String(v);
    default: return (v) => fold(String(v));
  }
}
/** what was typed, in the shape the values are stored in, so "is" finds "https://www.acme.com" in a domain column */
function needle(c: Column, raw: unknown, whole: boolean): string {
  const s = String(raw).trim();
  if (c.kind === "domain") return fold((/[/@]/.test(s) || whole ? parseDomain(s) : null) ?? s.replace(/^www\./i, ""));
  if (c.kind === "email" && whole) return parseEmail(s)?.email ?? fold(s);
  if (c.attr.type === "url") return whole ? fold(s.replace(/^https?:\/\/(?:www\.)?/i, "").replace(/\/$/, "")) : fold(s.replace(/^https?:\/\/(?:www\.)?/i, ""));
  return fold(s);
}

function textPred(c: Column, op: FilterOp, value: unknown, ctx: EvalCtx): Pred | null {
  const raw = listOf(value).map(String).filter((s) => s.trim());
  if (!raw.length) return null;
  const whole = op === "is" || op === "is_not" || op === "any_of" || op === "none_of" || op === "all_of";
  if (c.kind === "phone") {
    const full = new Set(raw.map((s) => parsePhone(s) ?? s.replace(/[^\d+]/g, "")));
    if (whole) { const p = anyOf(c, (v) => full.has(String(v))); return op === "is_not" || op === "none_of" ? not(p) : p; }
    // "07700" and "+44 7700" both find +447700…
    const digits = raw.map((s) => (/^\s*\+/.test(s) ? { d: s.replace(/\D/g, ""), start: true } : { d: s.replace(/\D/g, "").replace(/^0+/, ""), start: false })).filter((x) => x.d);
    if (!digits.length) return op === "not_contains" ? () => true : never;
    const p = anyOf(c, (v) => { const s = String(v).slice(1); return digits.some(({ d, start }) => (op === "ends_with" ? s.endsWith(d) : op === "starts_with" ? s.startsWith(d) || (!start && s.startsWith(`44${d}`)) : s.includes(d))); });
    return op === "not_contains" ? not(p) : p;
  }
  const hay = haystack(c, ctx), words = raw.map((s) => needle(c, s, whole)).filter(Boolean);
  if (!words.length) return null;
  const read = c.attr.type === "url" ? (v: unknown) => fold(String(v)).replace(/^https?:\/\/(?:www\.)?/, "") : hay;
  if (whole) {
    const set = new Set(words);
    if (op === "all_of") return (row) => { const have = new Set<string>(); for (const v of c.all(row)) for (const x of Array.isArray(v) ? v : [v]) have.add(read(x)); for (const w of set) if (!have.has(w)) return false; return true; };
    const places = c.kind === "location" ? new Set(raw.map(countryCode).filter(Boolean)) : null;
    const p = anyOf(c, (v) => set.has(read(v).trim()) || (!!places?.size && places.has((v as LocationValue).country ?? "")) || (c.kind === "location" && set.has(fold((v as LocationValue).city ?? ""))));
    return op === "is_not" || op === "none_of" ? not(p) : p;
  }
  const w0 = words[0], single = words.length === 1;
  if (op === "starts_with") return anyOf(c, (v) => { const s = read(v); return words.some((w) => s.startsWith(w)); });
  if (op === "ends_with") return anyOf(c, (v) => { const s = read(v); return words.some((w) => s.endsWith(w)); });
  if (op !== "contains" && op !== "not_contains") return never;
  const places = c.kind === "location" ? raw.map(countryCode).filter(Boolean) : [];
  const p = places.length ? anyOf(c, (v) => places.includes((v as LocationValue).country ?? "") || words.some((w) => read(v).includes(w)))
    : single ? anyOf(c, (v) => read(v).includes(w0)) : anyOf(c, (v) => { const s = read(v); return words.some((w) => s.includes(w)); });
  return op === "not_contains" ? not(p) : p;
}

function numberOf(c: Column, raw: unknown): number | null {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : null;
  if (typeof raw !== "string" || !raw.trim()) return null;
  if (c.kind === "strength") { const i = STRENGTH_LABELS.findIndex((l) => l.toLowerCase() === raw.trim().toLowerCase()); if (i >= 0) return i; }
  if (c.attr.type === "number" && !c.days) { const r = normalizeValue(c.attr, raw); return r.ok && typeof r.value === "number" ? r.value : null; }
  const p = parseNumber(c.days ? raw.replace(/\s*days?\s*$/i, "") : raw);
  return !p ? null : c.attr.type === "formula" && c.attr.config.percent && p.percent ? p.n / 100 : p.n;
}
/** the two ends of "between": [a, b], or { from, to } or { min, max }; either may be missing */
function pairOf(value: unknown): [unknown, unknown] {
  if (Array.isArray(value)) return [value[0], value[1]];
  if (value && typeof value === "object") { const o = value as Record<string, unknown>; return [o.from ?? o.min, o.to ?? o.max]; }
  return [value, undefined];
}
const same = (a: number, b: number) => a === b || Math.abs(a - b) < 1e-9 * Math.max(1, Math.abs(a));

function numberPred(c: Column, op: FilterOp, value: unknown): Pred | null {
  const test = (f: (n: number) => boolean): Pred => {
    if (c.kind !== "strength") return anyOf(c, (v) => typeof v === "number" && f(v));
    const zero = f(0);                                               // nobody in touch is "No connection", not missing
    return (row) => { const vs = c.all(row); return vs.length ? vs.some((v) => typeof v === "number" && f(v)) : zero; };
  };
  if (op === "between") {
    const [a, b] = pairOf(value).map((x) => numberOf(c, x));
    if (a === null && b === null) return null;
    const [lo, hi] = a !== null && b !== null ? ordered(a, b) : [a ?? -Infinity, b ?? Infinity];
    return test((n) => n >= lo && n <= hi);
  }
  const ns = listOf(value).map((x) => numberOf(c, x)).filter((n): n is number => n !== null);
  if (!ns.length) return null;
  const n0 = ns[0];
  // "30 days" in a stage is any time on the thirtieth day
  const is = (n: number, x: number) => same(n, x) || (!!c.days && Number.isInteger(x) && Math.floor(n) === x);
  switch (op) {
    case "is": case "any_of": case "all_of": case "on": return test((n) => ns.some((x) => is(n, x)));
    case "is_not": case "none_of": return not(test((n) => ns.some((x) => is(n, x))));
    case "gt": case "after": return test((n) => n > n0 && !same(n, n0));
    case "gte": return test((n) => n >= n0 || same(n, n0));
    case "lt": case "before": return test((n) => n < n0 && !same(n, n0));
    case "lte": return test((n) => n <= n0 || same(n, n0));
    case "contains": return test((n) => ns.some((x) => String(n).includes(String(x))));
    case "not_contains": return not(test((n) => ns.some((x) => String(n).includes(String(x)))));
  }
  return never;
}

const isRange = (r: unknown): r is AnyRange => !!r && typeof r === "object" && !Array.isArray(r) && ("unit" in r || !!(r as { from?: string }).from || !!(r as { to?: string }).to);
/** a day or an exact moment someone typed or picked: from ≤ t < to, as days since 1970 or ms */
function dateSpan(raw: unknown, days: boolean, ctx: EvalCtx): [number, number] | null {
  let s: string;
  if (raw && typeof raw === "object" && (raw as { token?: string }).token === "today") s = "today";
  else if (typeof raw === "string" && raw.trim()) s = raw.trim(); else return null;
  const w = validDay(s) ? { date: s } : readWhen(s.replace(/^\$/, ""), ctx.now, ctx.tz);
  if (!w) return null;
  const at = "at" in w ? w.at : undefined;
  if (at && !days) { const t = Date.parse(at); return [t, t + 60_000]; }
  const day = w.date ?? localDay(at!, ctx.tz);
  return days ? [dayNumber(day), dayNumber(day) + 1] : [dayStart(day, ctx.tz).getTime(), dayStart(addDays(day, 1), ctx.tz).getTime()];
}
function rangeSpan(range: AnyRange, days: boolean, ctx: EvalCtx): [number, number] {
  const r = rangeDays(range, ctx.now, ctx.tz), end = r.to ? addDays(r.to, 1) : null;
  const at = (d: IsoDate) => (days ? dayNumber(d) : dayStart(d, ctx.tz).getTime());
  return [r.from ? at(r.from) : -Infinity, end ? at(end) : Infinity];
}
function datePred(c: Column, op: FilterOp, cond: Condition, ctx: EvalCtx): Pred | null {
  const days = c.kind === "date";
  const read = days ? (v: unknown) => (isDay(v) ? dayNumber(v as string) : NaN) : (v: unknown) => (typeof v === "string" ? Date.parse(v) : NaN);
  const within = (lo: number, hi: number) => anyOf(c, (v) => { const t = read(v); return t >= lo && t < hi; });
  if (op === "within" || op === "between") {
    const r = isRange(cond.range) ? cond.range : isRange(cond.value) ? cond.value : null;
    if (r) { const [lo, hi] = rangeSpan(r, days, ctx); return within(lo, hi); }
    if (op === "within") return null;
    const [a, b] = pairOf(cond.value).map((x) => dateSpan(x, days, ctx));
    if (!a && !b) return null;
    return a && b && a[0] > b[0] ? within(b[0], a[1]) : within(a?.[0] ?? -Infinity, b?.[1] ?? Infinity);
  }
  const span = dateSpan(Array.isArray(cond.value) ? cond.value[0] : cond.value, days, ctx);
  if (!span) return isRange(cond.range) && op === "on" ? datePred(c, "within", cond, ctx) : null;
  const [lo, hi] = span;
  switch (op) {
    case "on": case "is": case "any_of": return within(lo, hi);
    case "is_not": case "none_of": return not(within(lo, hi));
    case "before": case "lt": return within(-Infinity, lo);
    case "after": case "gt": return within(hi, Infinity);
    case "gte": return within(lo, Infinity);
    case "lte": return within(-Infinity, hi);
  }
  return never;
}

function setPred(c: Column, op: FilterOp, cond: Condition, ctx: EvalCtx): Pred | null {
  const ids = new Set<string>();
  for (const x of listOf(cond.value)) {
    const s = typeof x === "object" ? ((x as { token?: string }).token === "me" ? "$me" : String((x as { id?: string }).id ?? "")) : String(x);
    if (c.kind === "user" && (s === "$me" || s === "me")) ids.add(ctx.me ?? "\u0000nobody");
    else if (c.kind === "option") ids.add(findOption(c.attr, s)?.id ?? s);
    else if (s) ids.add(s);
  }
  if (op === "was") {
    if (!ids.size) return null;
    const list = [...ids], id = c.attr.id;
    let from: Date | null = null, to: Date | null = null;
    if (isRange(cond.range)) { const [a, b] = rangeSpan(cond.range, false, ctx); from = a > -Infinity ? new Date(a) : null; to = b < Infinity ? new Date(b) : null; }
    const now = anyOf(c, (v) => ids.has(String(v)));
    const was = ctx.was?.bind(ctx);
    if (!was) return now;                                            // no history to hand: what it is now is all that's known
    return c.via ? (row) => linkedRows(row, c.via!, ctx).some((r) => was(r, id, list, from, to)) : (row) => was(row, id, list, from, to);
  }
  if (!ids.size) return null;
  if (op === "all_of") return (row) => { const have = new Set<string>(); for (const v of c.all(row)) for (const x of Array.isArray(v) ? v : [String(v)]) have.add(x); for (const id of ids) if (!have.has(id)) return false; return true; };
  const only = ids.size === 1 ? [...ids][0] : null;
  const p = only !== null ? anyOf(c, (v) => v === only) : anyOf(c, (v) => ids.has(v as string));
  switch (op) {
    case "is": case "any_of": case "in_list": return p;
    case "is_not": case "none_of": case "not_in_list": return not(p);
  }
  return never;
}

/** In its stage for longer than that stage's own target, counted in whole days as the board and Home count them: day 30 of 30
 *  isn't late yet. The target is read from the stage, so changing it there changes every view that asks. */
function overTarget(c: Column, ctx: EvalCtx): Pred {
  const id = sinceOf(c.attr.id) ?? "", targets = new Map((ctx.attrs.get(id)?.config.options ?? []).map((o) => [o.id, o.targetDays ?? 0]));
  const late = (r: Row): boolean => {
    const target = targets.get(String((c.attr.listId ? r.entry?.values : r.record.values)?.[id] ?? ""));
    if (!target) return false;
    return Math.floor((ctx.now.getTime() - Date.parse(ctx.stageSince?.(r, id) ?? "")) / 86_400_000) > target;       // (not known yet is NaN, which isn't over anything)
  };
  return c.via ? (row) => linkedRows(row, c.via!, ctx).some(late) : late;
}

/** One condition as a test. Null when it isn't finished, so it counts for nothing. */
function compileCondition(cond: Condition, ctx: EvalCtx): Pred | null {
  const c = cond.col ? column(cond.col, ctx) : null;
  if (!c) return ctx.view && cond.col && isArchived(cond.col, ctx) ? null : never;
  const { op } = cond;
  if (op === "empty" || op === "not_empty") {
    const empty: Pred = c.kind === "checkbox" || c.kind === "strength" ? (row) => !c.all(row).some((v) => !!v) : c.via ? (row) => c.all(row).length === 0 : (row) => blank(c.leaf(row));
    return op === "empty" ? empty : not(empty);
  }
  if (op === "over_target") return c.days ? overTarget(c, ctx) : never;
  switch (c.kind) {
    case "number": case "strength": return numberPred(c, op, cond.value);
    case "date": case "timestamp": return datePred(c, op, cond, ctx);
    case "checkbox": {
      const v = Array.isArray(cond.value) ? cond.value[0] : cond.value;
      if (v === null || v === undefined || v === "") return null;
      const want = (v === true || /^(true|yes|1|on)$/i.test(String(v))) !== (op === "is_not" || op === "none_of");
      const ticked = (row: Row) => c.all(row).some((x) => x === true);
      return (row) => ticked(row) === want;
    }
    case "option": case "user": case "record": case "lists":
      return op === "contains" || op === "not_contains" || op === "starts_with" || op === "ends_with" ? textPred(c, op, cond.value, ctx) : setPred(c, op, cond, ctx);
  }
  return op === "gt" || op === "gte" || op === "lt" || op === "lte" || op === "between" ? never : textPred(c, op, cond.value, ctx);
}
const isGroup = (x: Condition | FilterGroup): x is FilterGroup => "items" in x;
function compileGroup(g: FilterGroup, ctx: EvalCtx): Pred | null {
  const ps: Pred[] = [];
  for (const it of g.items ?? []) { const p = isGroup(it) ? compileGroup(it, ctx) : compileCondition(it, ctx); if (p) ps.push(p); }
  if (!ps.length) return null;
  if (ps.length === 1) return ps[0];
  const n = ps.length;
  return g.join === "or" ? (row) => { for (let i = 0; i < n; i++) if (ps[i](row)) return true; return false; } : (row) => { for (let i = 0; i < n; i++) if (!ps[i](row)) return false; return true; };
}

interface CachedFilter { pred: Pred; now: number; me: Id | null; tz: string; attrs: EvalCtx["attrs"] }
const filterCache = new WeakMap<EvalCtx, WeakMap<FilterGroup, CachedFilter>>();
/** The filter as one function, for a loop. Null or empty: everything matches. */
export function compileFilter(filter: FilterGroup | null | undefined, ctx: EvalCtx): (row: Row) => boolean {
  if (!filter) return () => true;
  let m = filterCache.get(ctx);
  if (!m) { m = new WeakMap(); filterCache.set(ctx, m); }
  const had = m.get(filter), now = ctx.now.getTime();
  if (had && had.attrs === ctx.attrs && had.me === ctx.me && had.tz === ctx.tz && Math.abs(had.now - now) < 30_000) return had.pred;
  const pred = compileGroup(filter, ctx) ?? (() => true);
  m.set(filter, { pred, now, me: ctx.me, tz: ctx.tz, attrs: ctx.attrs });
  return pred;
}
/** Does this row match? Safe in a loop: the filter is worked out once per context. */
export function matches(row: Row, filter: FilterGroup | null | undefined, ctx: EvalCtx): boolean {
  return compileFilter(filter, ctx)(row);
}
/** The rows that match; the same array back when there's nothing to filter by. */
export function filterRows(rows: Row[], filter: FilterGroup | null | undefined, ctx: EvalCtx): Row[] {
  return filter && filter.items?.length ? rows.filter(compileFilter(filter, ctx)) : rows;
}
/** Has the condition everything it needs? Unfinished ones are ignored when filtering. */
export function isComplete(cond: Condition, ctx: EvalCtx): boolean {
  return !!columnInfo(cond.col, ctx) && compileCondition(cond, ctx) !== null;
}
/** How many finished conditions a filter holds, for its button. */
export function countConditions(filter: FilterGroup | null | undefined, ctx: EvalCtx): number {
  return (filter?.items ?? []).reduce((n, it) => n + (isGroup(it) ? countConditions(it, ctx) : isComplete(it, ctx) ? 1 : 0), 0);
}

// ---------- sorting ----------
type Key = number | string | null;
function keyReader(c: Column, ctx: EvalCtx): (row: Row) => Key {
  const { get, attr } = c;
  const memo = (id: string, m: Map<string, Key>, make: (id: string) => Key): Key => { let k = m.get(id); if (k === undefined) { k = make(id); m.set(id, k); } return k; };
  switch (c.kind) {
    case "text": return (r) => { const v = get(r); return v === null ? null : sortText(String(v)); };
    case "number": case "strength": return (r) => { const v = get(r); return typeof v === "number" ? v : null; };
    case "checkbox": return (r) => (get(r) ? 1 : 0);
    case "date": return (r) => { const v = get(r); return isDay(v) ? dayNumber(v as string) : null; };
    case "timestamp": return (r) => { const v = get(r), t = typeof v === "string" ? Date.parse(v) : NaN; return t === t ? t : null; };
    case "option": {
      const order = new Map((attr.config.options ?? []).map((o, i) => [o.id, i]));
      return (r) => { const v = get(r); if (v === null) return null; if (!Array.isArray(v)) return order.get(v as string) ?? null; let best: number | null = null; for (const id of v) { const i = order.get(id); if (i !== undefined && (best === null || i < best)) best = i; } return best; };
    }
    case "user": { const m = new Map<string, Key>(); return (r) => { const v = get(r), id = Array.isArray(v) ? v[0] : (v as string | null); return id ? memo(id, m, (x) => sortText(ctx.memberName(x) ?? "\uffff")) : null; }; }
    case "record": {
      const m = new Map<string, Key>();
      return (r) => { const v = get(r); if (!Array.isArray(v)) return null; for (const id of v) { const k = memo(id, m, (x) => { const rec = ctx.record(x); return rec ? sortText(rec.name) : ""; }); if (k !== "") return k; } return "\uffff"; };
    }
    case "lists": return (r) => { const v = get(r); return Array.isArray(v) ? v.length : null; };
    default: return (r) => sortKey(attr, get(r), ctx);
  }
}
/** In order, by each sort in turn. Rows that tie keep the order they came in; empty cells come last either way.
 *  Returns a new array, or the same one when there's nothing to sort by. */
export function sortRows(rows: Row[], sorts: Sort[] | null | undefined, ctx: EvalCtx): Row[] {
  const by = (sorts ?? []).map((s) => ({ c: s.col ? column(s.col, ctx) : null, d: s.dir === "desc" ? -1 : 1 })).filter((s) => s.c);
  const n = rows.length, k = by.length;
  if (!k || n < 2) return rows;
  const keys: Key[][] = by.map((s) => { const read = keyReader(s.c!, ctx), out = new Array<Key>(n); for (let i = 0; i < n; i++) out[i] = read(rows[i]); return out; });
  const dirs = by.map((s) => s.d);
  const order = new Array<number>(n);
  for (let i = 0; i < n; i++) order[i] = i;
  order.sort((i, j) => {
    for (let s = 0; s < k; s++) {
      const a = keys[s][i], b = keys[s][j];
      if (a === b) continue;
      if (a === null) return 1;
      if (b === null) return -1;
      return a < b ? -dirs[s] : dirs[s];
    }
    return i - j;
  });
  const out = new Array<Row>(n);
  for (let i = 0; i < n; i++) out[i] = rows[order[i]];
  return out;
}

// ---------- grouping ----------
/** a group a row belongs to; `order` sorts groups naturally */
export interface GroupKey { key: string; label: string; color?: string; order: number | string }
/** the group of everything linked to records this person can't open, all of them together */
export const CLOSED = "$closed";
/** Which groups a row is in, by any column: none, one, or several for a multi value. Null when the column is gone.
 *  The same group always comes back as the same object. Dates group by month, places by country. */
export function groupReader(col: ColumnRef, ctx: EvalCtx): ((row: Row) => GroupKey[]) | null {
  const c = column(col, ctx);
  if (!c) return null;
  const seen = new Map<string, GroupKey>(), NONE: GroupKey[] = [];
  const get = (key: string, label: () => string, order: (label: string) => number | string, color?: string): GroupKey => {
    let g = seen.get(key);
    if (!g) { const l = label(); g = { key, label: l, order: order(l), ...(color ? { color } : {}) }; seen.set(key, g); }
    return g;
  };
  const options = new Map((c.attr.config.options ?? []).map((o, i) => [o.id, { ...o, i }]));
  const one = (x: string | number | boolean | NameValue | LocationValue): GroupKey | null => {
    switch (c.kind) {
      case "option": { const o = options.get(String(x)); return o ? get(o.id, () => o.title, () => o.i, o.color) : null; }
      case "user": { const n = ctx.memberName(String(x)); return get(String(x), () => n ?? "Former member", (l) => (n ? sortText(l) : "\uffff")); }
      case "record": { const r = ctx.record(String(x)), n = r?.name; if (!r && ctx.closed?.(String(x))) return get(CLOSED, () => "Not shared with you", () => "\uffff\uffff"); return get(String(x), () => n || "Unnamed", (l) => (n ? sortText(l) : "\uffff")); }
      case "lists": { const n = ctx.listName?.(String(x)); return get(String(x), () => n ?? "List", (l) => (n ? sortText(l) : "\uffff")); }
      case "date": case "timestamp": { if (c.info.type === "tasks" && !isDay(x)) return get("$undated", () => "No due date", () => "9999"); const m = startOfBucket(localDay(String(x), ctx.tz), "month"); return m ? get(m, () => bucketLabel(m, "month"), () => m) : null; }
      case "location": { const l = x as LocationValue; return get(l.country ?? fold(l.city ?? formatLocation(l)), () => (l.country ? formatLocation({ country: l.country }) : l.city ?? formatLocation(l)), sortText); }
      case "number": return get(String(x), () => wordsOf(c, x as number, ctx), () => x as number);
      case "name": { const f = (x as NameValue).full; return get(fold(f), () => f, sortText); }
    }
    const s = String(x);
    return get(fold(s).trim(), () => wordsOf(c, s, ctx), sortText);
  };
  if (c.kind === "checkbox") return (row) => { const v = c.all(row).some((x) => x === true); return [get(String(v), () => (v ? "Yes" : "No"), () => (v ? 0 : 1))]; };
  if (c.kind === "strength") return (row) => { const v = Number(c.get(row) ?? 0); return [get(String(v), () => STRENGTH_LABELS[v] ?? String(v), () => 5 - v)]; };
  return (row) => {
    let out = NONE;
    for (const v of c.all(row)) for (const x of Array.isArray(v) ? v : [v]) {
      const g = one(x);
      if (g && !out.includes(g)) { if (out === NONE) out = []; out.push(g); }
    }
    return out;
  };
}
/** The live options of a select or status, as groups in their order; null for any other column. */
export function optionGroups(col: ColumnRef, ctx: EvalCtx): GroupKey[] | null {
  const c = column(col, ctx);
  return c?.kind === "option" ? (c.attr.config.options ?? []).map((o, i) => ({ o, i })).filter(({ o }) => !o.archived).map(({ o, i }) => ({ key: o.id, label: o.title, color: o.color, order: i })) : null;
}
/** What the group without a value is called: "No stage". */
export const noneLabel = (col: ColumnRef, ctx: EvalCtx): string => { const c = column(col, ctx); return c ? `No ${(c.kind === "option" && !c.via ? c.attr.title : c.info.title).toLowerCase()}` : ""; };
export const compareGroups = (a: GroupKey, b: GroupKey): number => (a.order === b.order ? 0 : typeof a.order === typeof b.order ? (a.order < b.order ? -1 : 1) : typeof a.order === "number" ? -1 : 1);
/** Groups in their natural order. A select or status gives a group for every live option (empty ones too, so a board has
 *  all its columns) and always ends with the "" group; others only the groups that have rows. A row with several
 *  values is in each. */
export function groupRows(rows: Row[], col: ColumnRef, ctx: EvalCtx): RowGroup[] {
  const read = groupReader(col, ctx);
  if (!read) return [{ key: "", label: "", rows }];
  const groups = new Map<string, { g: GroupKey; rows: Row[] }>(), none: Row[] = [], options = optionGroups(col, ctx);
  for (const g of options ?? []) groups.set(g.key, { g, rows: [] });
  for (const row of rows) {
    const gs = read(row);
    if (!gs.length) none.push(row);
    for (const g of gs) { const had = groups.get(g.key); if (had) had.rows.push(row); else groups.set(g.key, { g, rows: [row] }); }
  }
  const out: RowGroup[] = [...groups.values()].sort((a, b) => compareGroups(a.g, b.g)).map(({ g, rows: rs }) => ({ key: g.key, label: g.label, ...(g.color ? { color: g.color } : {}), rows: rs }));
  if (none.length || options) out.push({ key: "", label: noneLabel(col, ctx), rows: none });
  return out;
}

// ---------- calculations ----------
const BASE: Calc[] = ["none", "count", "filled", "empty", "percent_filled", "unique"];
/** What can be worked out under a column of this type. Pass the column too, so a formula offers what its result allows. */
export function calcsFor(type: ColumnType, col?: Pick<ColumnInfo, "attr"> | null): Calc[] {
  const t = type === "formula" ? col?.attr?.config.output ?? "text" : type;
  switch (t) {
    case "number": case "currency": return [...BASE, "sum", "avg", "median", "min", "max", "range"];
    case "rating": return [...BASE, "avg", "median", "min", "max"];
    case "strength": return col?.attr?.config.comms === "strongest" ? BASE : [...BASE, "avg", "min", "max"];
    case "date": case "timestamp": case "interaction": case "tasks": return [...BASE, "earliest", "latest", "range"];
    case "checkbox": return ["none", "count", "checked", "unchecked", "percent_filled"];
    case "id": return ["none", "count"];
  }
  return BASE;
}
export const CALC_LABELS: Record<Calc, string> = {
  none: "None", count: "Count", empty: "Empty", filled: "Filled", percent_filled: "Percent filled", unique: "Unique", sum: "Sum", avg: "Average", median: "Median",
  min: "Smallest", max: "Largest", range: "Range", earliest: "Earliest", latest: "Latest", checked: "Ticked", unchecked: "Not ticked",
};
const distinct = (v: unknown): string => (typeof v === "string" ? fold(v).trim() : typeof v === "object" ? fold(JSON.stringify(v)) : String(v));
/** The figure under a column. percent_filled is a fraction (0.82); a range of dates is in days. Null when there's nothing to go on. */
export function calculate(rows: Row[], col: ColumnRef, calc: Calc, ctx: EvalCtx): Value | null {
  if (calc === "none") return null;
  if (calc === "count") return rows.length;
  const c = column(col, ctx);
  if (!c) return null;
  if (calc === "checked" || calc === "unchecked") { let n = 0; for (const r of rows) if (c.get(r) === true) n++; return calc === "checked" ? n : rows.length - n; }
  if (calc === "filled" || calc === "empty" || calc === "percent_filled") {
    let n = 0;
    for (const r of rows) { const v = c.get(r); if (v !== null && !((c.kind === "checkbox" || c.kind === "strength") && !v)) n++; }
    return calc === "filled" ? n : calc === "empty" ? rows.length - n : rows.length ? n / rows.length : null;
  }
  if (calc === "unique") { const s = new Set<string>(); for (const r of rows) for (const v of c.all(r)) for (const x of Array.isArray(v) ? v : [v]) s.add(distinct(x)); return s.size; }
  if (c.kind === "date" || c.kind === "timestamp") {
    let lo: string | null = null, hi: string | null = null, a = Infinity, b = -Infinity;
    for (const r of rows) for (const v of c.all(r)) { const s = String(v); if (c.kind === "date" && !isDay(s)) continue; const t = c.kind === "date" ? dayNumber(s) : Date.parse(s); if (t < a) { a = t; lo = s; } if (t > b) { b = t; hi = s; } }
    if (lo === null || hi === null) return null;
    return calc === "earliest" || calc === "min" ? lo : calc === "latest" || calc === "max" ? hi : calc === "range" ? dayNumber(localDay(hi, ctx.tz)) - dayNumber(localDay(lo, ctx.tz)) : null;
  }
  const ns: number[] = [];
  for (const r of rows) { const v = c.get(r); if (typeof v === "number" && !(c.kind === "strength" && v === 0)) ns.push(v); }
  if (calc === "sum") return tidyNumber(ns.reduce((s, n) => s + n, 0));
  if (!ns.length) return null;
  switch (calc) {
    case "avg": return tidyNumber(ns.reduce((s, n) => s + n, 0) / ns.length);
    case "median": { ns.sort((x, y) => x - y); const m = ns.length >> 1; return ns.length % 2 ? ns[m] : tidyNumber((ns[m - 1] + ns[m]) / 2); }
    case "min": case "max": case "range": { let a = Infinity, b = -Infinity; for (const n of ns) { if (n < a) a = n; if (n > b) b = n; } return calc === "min" ? a : calc === "max" ? b : tidyNumber(b - a); }
  }
  return null;
}
/** without the noise of binary fractions: 0.1 + 0.2 is 0.3 */
const tidyNumber = (n: number) => (Number.isFinite(n) ? Number(n.toPrecision(14)) : 0);
/** The figure in words: "£12,400", "82%", "3 Apr 2026", "14 days". "" when there's none. `format` is the view's own style
 *  for the column, so the figure reads as the cells above it do. */
export function formatCalc(col: ColumnRef, calc: Calc, v: Value | null | undefined, ctx: EvalCtx, format?: ColumnFormat | null): string {
  if (v === null || v === undefined) return "";
  switch (calc) {
    case "none": return "";
    case "count": case "empty": case "filled": case "unique": case "checked": case "unchecked": return formatNumber(Number(v), { decimals: 0 });
    case "percent_filled": return `${Math.round(Number(v) * 100)}%`;
  }
  const c = column(col, ctx);
  if (!c) return String(v);
  if (c.kind === "date" || c.kind === "timestamp") {
    if (calc === "range") return `${formatNumber(Number(v))} day${Number(v) === 1 ? "" : "s"}`;
    const day = localDay(String(v), ctx.tz);
    return format?.date ? formatValue(withFormat({ ...pseudoAttribute("$next_task") }, { date: format.date }), day, ctx) : formatDay(day);
  }
  if (c.kind === "strength" || c.attr.type === "rating") return formatNumber(Math.round(Number(v) * 10) / 10);
  return wordsOf(format && !c.days ? { ...c, attr: withFormat(c.attr.type === "formula" ? { ...c.attr, config: { ...c.attr.config, output: formulaOutput(c.attr, ctx) } } : c.attr, format) } : c, v, ctx);
}

// ---------- operators ----------
/** The comparisons a column offers, best first. `col` lets a formula offer what its result allows, and several values "all of". */
export function opsFor(type: ColumnType, col?: Pick<ColumnInfo, "attr"> & Partial<ColumnInfo> | null): FilterOp[] {
  const t = type === "formula" ? col?.attr?.config.output ?? "text" : type === "strength" && col?.attr?.config.comms === "strongest" ? "user" : type;
  const all: FilterOp[] = col?.multi ? ["all_of"] : [], late: FilterOp[] = col?.timed ? ["over_target"] : [];
  switch (t) {
    case "number": case "currency": case "rating": return [...late, "is", "is_not", "gt", "gte", "lt", "lte", "between", "empty", "not_empty"];
    case "strength": return ["gte", "lte", "is", "is_not", "empty", "not_empty"];
    case "checkbox": return ["is"];
    case "date": case "timestamp": case "interaction": case "tasks": return ["within", "on", "before", "after", "between", "empty", "not_empty"];
    case "status": return ["any_of", "none_of", "was", "empty", "not_empty"];
    case "select": case "user": return ["any_of", "none_of", ...all, "empty", "not_empty"];
    case "record": return ["any_of", "none_of", ...all, "contains", "not_contains", "empty", "not_empty"];
    case "lists": return ["in_list", "not_in_list", "empty", "not_empty"];
    case "location": return ["contains", "not_contains", "is", "is_not", "empty", "not_empty"];
    case "id": return ["is", "is_not"];
  }
  return ["contains", "not_contains", "is", "is_not", "starts_with", "ends_with", "empty", "not_empty"];
}
export const OP_LABELS: Record<FilterOp, string> = {
  is: "is", is_not: "is not", contains: "contains", not_contains: "doesn’t contain", starts_with: "starts with", ends_with: "ends with",
  gt: "is more than", gte: "is at least", lt: "is less than", lte: "is at most", between: "is between",
  before: "is before", after: "is after", on: "is on", within: "is within",
  any_of: "is any of", none_of: "is none of", all_of: "has all of", empty: "is empty", not_empty: "is not empty",
  was: "was ever", in_list: "is in", not_in_list: "is not in", over_target: "is over its target",
};
/** "in the last 7 days", "this quarter", "last month" (the whole one before this), "from 1 Jan 2026 to 31 Mar 2026" */
export function describeRange(r: RelativeRange | { from?: IsoDate; to?: IsoDate }): string {
  if ("unit" in r && r.dir === "previous") return r.n > 1 ? `in the ${r.n} ${r.unit}s before ${r.unit === "day" ? "today" : `this ${r.unit}`}` : r.unit === "day" ? "yesterday" : `last ${r.unit}`;
  if ("unit" in r) return r.dir === "this" ? (r.unit === "day" ? "today" : `this ${r.unit}`) : `in the ${r.dir} ${r.n === 1 ? r.unit : `${r.n} ${r.unit}s`}`;
  if (r.from && r.to) return r.from === r.to ? `on ${formatDay(r.from)}` : `from ${formatDay(r.from)} to ${formatDay(r.to)}`;
  return r.from ? `from ${formatDay(r.from)}` : r.to ? `up to ${formatDay(r.to)}` : "at any time";
}
const either = (a: string[], word: string) => (a.length < 2 ? a[0] ?? "…" : a.length > 4 ? `${a.slice(0, 3).join(", ")} ${word} ${a.length - 3} more` : `${a.slice(0, -1).join(", ")} ${word} ${a[a.length - 1]}`);
/** A condition in words: "Stage is Lead or In progress", "Owner is me", "Created in the last 7 days". */
export function describeCondition(cond: Condition, ctx: EvalCtx): string {
  const c = cond.col ? column(cond.col, ctx) : null;
  if (!c) return "A deleted attribute";
  const t = c.info.title, { op } = cond;
  if (op === "empty" || op === "not_empty" || op === "over_target") return `${t} ${OP_LABELS[op]}`;
  const range = isRange(cond.range) ? cond.range : isRange(cond.value) ? cond.value : null;
  if (c.kind === "date" || c.kind === "timestamp") {
    if ((op === "within" || op === "between") && range) return `${t} is ${describeRange(range)}`;
    const say = (x: unknown) => { const s = typeof x === "string" ? x : ""; return !s ? "…" : validDay(s) ? formatDay(s) : /^\d/.test(s) && Date.parse(s) === Date.parse(s) ? formatValue(c.attr.type === "date" ? { ...c.attr, type: "timestamp" } : c.attr, s, { ...ctx, now: undefined }) : s; };
    if (op === "between") { const [a, b] = pairOf(cond.value); return `${t} is between ${say(a)} and ${say(b)}`; }
    if (op === "within") return `${t} is within …`;
    return `${t} ${OP_LABELS[op] ?? op} ${say(Array.isArray(cond.value) ? cond.value[0] : cond.value)}`;
  }
  if (c.kind === "checkbox") { const v = Array.isArray(cond.value) ? cond.value[0] : cond.value; return v === undefined || v === null || v === "" ? `${t} is …` : `${t} is ${(v === true || /^(true|yes|1|on)$/i.test(String(v))) !== (op === "is_not") ? "ticked" : "not ticked"}`; }
  const words = listOf(cond.value).map((x) => {
    const s = String(x);
    switch (c.kind) {
      case "option": return findOption(c.attr, s)?.title ?? "a deleted option";
      case "user": return s === "$me" || s === "me" ? "me" : ctx.memberName(s) ?? "a former member";
      case "record": return op === "contains" || op === "not_contains" ? `“${s}”` : ctx.record(s)?.name ?? "a record";
      case "lists": return ctx.listName?.(s) ?? "a list";
      case "strength": return STRENGTH_LABELS[numberOf(c, x) ?? 0];
      case "number": { const n = numberOf(c, x); return n === null ? s : wordsOf(c, n, ctx); }
    }
    return `“${s}”`;
  });
  if (op === "between") { const [a, b] = pairOf(cond.value).map((x) => { const n = numberOf(c, x); return n === null ? "…" : wordsOf(c, n, ctx); }); return `${t} is between ${a} and ${b}`; }
  if (op === "any_of" || (op === "is" && words.length > 1)) return `${t} is ${either(words, "or")}`;
  if (op === "none_of" || (op === "is_not" && words.length > 1)) return `${t} is not ${either(words, "or")}`;
  if (op === "all_of") return `${t} includes ${either(words, "and")}`;
  if (op === "was") return `${t} was ever ${either(words, "or")}${range ? ` ${describeRange(range)}` : ""}`;
  if (op === "in_list" || op === "not_in_list") return `${op === "in_list" ? "In" : "Not in"} ${either(words, "or")}`;
  return `${t} ${OP_LABELS[op] ?? op} ${either(words, "or")}`;
}
/** A whole filter in words, joined with "and" / "or". */
export function describeFilter(f: FilterGroup | null | undefined, ctx: EvalCtx): string {
  return (f?.items ?? []).filter((it) => !ctx.view || !isShelved(it, ctx)).map((it) => (isGroup(it) ? `(${describeFilter(it, ctx)})` : describeCondition(it, ctx))).filter((s) => s !== "()").join(f?.join === "or" ? " or " : " and ");
}

/** a steady colour for groups that have none of their own (people, places), for charts */
export const colorFor = (i: number): string => OPTION_COLORS[1 + (i % (OPTION_COLORS.length - 1))];
export type { AttrConfig };
