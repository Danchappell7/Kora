// ============================================================
// KANBO — public API v1: CRM filters, sorts and pages, as SQL (0062).
//
//   filter   {"stage":"Lead","value":{"gte":1000},"$or":[{…},{…}]}
//   sort     "-value"  ·  "close_date"  ·  "-$created_at" (the default)
//
// An object can hold 50,000 records, so everything here becomes part of the
// one statement that reads a page: nothing is filtered in the function.
// Slugs and operators are looked up in tables, and every value a caller sends
// is a bound parameter, so none of it is ever SQL text.
//
// Pages are keyset pages: the last row's sort key and id go in the cursor.
// Pure apart from the lookups: crmFilter.test.ts, crm.db.test.ts.
// ============================================================
import { Sql } from "./core.ts";
import { parseDomain, parseEmail, parsePhone, findOption } from "../crm/values.ts";
import type { Attribute } from "../crm/types.ts";
import { isList, optionTitles, type Lookups } from "./crmValues.ts";
import { cleanText, cursorKeySql, escapeLike, isRealDate, isUuid, parseTimestamp, type FieldErrors } from "./validate.ts";

export const MAX_CONDITIONS = 20;
export const MAX_IN = 50;
const MAX_DEPTH = 3;

const OPS = ["eq", "not", "in", "not_in", "gt", "gte", "lt", "lte", "contains", "starts_with", "empty"] as const;
export type Op = (typeof OPS)[number];
const EQ: Op[] = ["eq", "not", "in", "not_in", "empty"], RANGE: Op[] = ["gt", "gte", "lt", "lte"];

type Kind = "text" | "place" | "number" | "checkbox" | "date" | "time" | "option" | "person" | "record" | "address" | "list" | "id";
const TAKES_OPS: Record<Kind, readonly Op[]> = {
  text: [...EQ, "contains", "starts_with"], place: ["contains", "empty"], number: [...EQ, ...RANGE], checkbox: ["eq", "not"],
  date: [...EQ, ...RANGE], time: ["eq", ...RANGE, "empty"], option: EQ, person: EQ, record: EQ, address: [...EQ, "contains"],
  list: ["eq", "not", "in", "not_in"], id: ["eq", "not", "in", "not_in"],
};

/** Something a filter or a sort can name: an attribute, or one of the built-in $ fields. */
export interface Field {
  name: string; title: string; kind: Kind; attr: Attribute | null;
  /** the row's jsonb of values, "r.values" or "e.values" (trusted text) */
  from?: string;
  /** a trusted SQL expression, for the built-in ones: text, timestamptz or uuid by kind */
  expr?: string;
}

const KINDS: Partial<Record<Attribute["type"], Kind>> = {
  text: "text", url: "text", name: "text", location: "place", number: "number", currency: "number", rating: "number", checkbox: "checkbox",
  date: "date", timestamp: "time", interaction: "time", strength: "number", select: "option", status: "option", user: "person", record: "record",
  email: "address", phone: "address", domain: "address",
};
export function attrField(a: Attribute, name: string, from: string): Field | null {
  if (a.type === "strength" && a.config.comms === "strongest") return { name, title: a.title, kind: "id", attr: a, expr: "(r.comms ->> 'strongest')::uuid" };
  const kind = KINDS[a.type];
  return kind ? { name, title: a.title, kind, attr: a, from } : null;
}
export const RECORD_FIELDS: readonly Field[] = [
  { name: "$name", title: "Name", kind: "text", attr: null, expr: "r.name" },
  { name: "$id", title: "Id", kind: "id", attr: null, expr: "r.id" },
  { name: "$created_at", title: "Created", kind: "time", attr: null, expr: "r.created_at" },
  { name: "$updated_at", title: "Changed", kind: "time", attr: null, expr: "r.updated_at" },
  { name: "$created_by", title: "Created by", kind: "person", attr: null, expr: "r.created_by" },
  { name: "$list", title: "List", kind: "list", attr: null },
];
export const ENTRY_FIELDS: readonly Field[] = [
  { name: "$name", title: "Name", kind: "text", attr: null, expr: "r.name" },
  { name: "$record_id", title: "Record", kind: "id", attr: null, expr: "e.record_id" },
  { name: "$created_at", title: "Added", kind: "time", attr: null, expr: "e.created_at" },
  { name: "$updated_at", title: "Changed", kind: "time", attr: null, expr: "e.updated_at" },
  { name: "$created_by", title: "Added by", kind: "person", attr: null, expr: "e.created_by" },
];

export interface FilterLookups extends Lookups {
  /** a list by id or slug */
  list(ref: string): Promise<{ id: string } | null>;
}

const say = (v: unknown) => { const s = JSON.stringify(v) ?? "nothing"; return s.length > 60 ? `${s.slice(0, 59)}…` : s; };
class Bad extends Error {}

/* ------------------------------------------------------------ expressions */

const raw = (q: Sql, f: Field) => `(${f.from} -> ${q.p(f.attr!.id)}::text)`;
const txt = (q: Sql, f: Field) => `(${f.from} ->> ${q.p(f.attr!.id)}::text)`;
const inComms = (q: Sql, f: Field) => `(r.comms -> ${q.p(f.attr!.config.comms ?? "")}::text)`;
/** When a first, last or next one was. What was planned and has begun isn't next any more, as in the app (commsPoint, ../crm/values.ts). */
function commsAt(q: Sql, f: Field): string {
  const at = `(${inComms(q, f)} ->> 'at')`, key = f.attr!.config.comms;
  return key === "next" || key === "nextMeeting" ? `(case when ${at} collate "C" >= ${q.p(new Date().toISOString())}::text then ${at} end)` : at;
}

function textOf(q: Sql, f: Field): string {
  if (f.expr) return f.expr;
  return f.attr!.type === "name" ? `(${raw(q, f)} ->> 'full')` : txt(q, f);
}
function numberOf(q: Sql, f: Field): string {
  if (f.attr!.type === "strength") return `(case when jsonb_typeof(r.comms -> 'strength') = 'number' then (r.comms ->> 'strength')::numeric end)`;
  const id = `${q.p(f.attr!.id)}::text`;
  return `(case when jsonb_typeof(${f.from} -> ${id}) = 'number' then (${f.from} ->> ${id})::numeric end)`;
}
/** ISO times are stored as UTC text to the millisecond, so they compare as text; the row's own are timestamptz. */
function timeOf(q: Sql, f: Field): { sql: string; bind: (iso: string) => string } {
  if (f.expr) return { sql: f.expr, bind: (iso) => `${q.p(iso)}::text::timestamptz` };
  const sql = f.attr!.type === "interaction" ? commsAt(q, f) : txt(q, f);
  return { sql: `(${sql} collate "C")`, bind: (iso) => `${q.p(iso)}::text` };
}
const placeOf = (q: Sql, f: Field) => {
  const v = raw(q, f);
  return `concat_ws(', ', ${["line1", "city", "region", "postcode", "country"].map((k) => `${v} ->> '${k}'`).join(", ")})`;
};
function emptySql(q: Sql, f: Field): string {
  if (f.attr?.type === "strength") return `coalesce(${numberOf(q, f)}, 0) = 0`;
  if (f.attr?.type === "interaction") return `${commsAt(q, f)} is null`;
  if (f.expr) return f.kind === "text" ? `coalesce(${f.expr}, '') = ''` : `${f.expr} is null`;
  return `coalesce(${raw(q, f)}, 'null'::jsonb) in ('null'::jsonb, '[]'::jsonb, '""'::jsonb)`;
}

/* ------------------------------------------------------------ values */

const nextDay = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString();

/** The value to look for, checked and in its stored form. */
async function operand(f: Field, v: unknown, look: FilterLookups): Promise<string | number | boolean> {
  const bad = (takes: string) => new Bad(`${f.title} takes ${takes}, not ${say(v)}.`);
  switch (f.kind) {
    case "text": case "place":
      if (typeof v !== "string" && typeof v !== "number") throw bad("text");
      if (String(v).length > 200) throw new Bad(`Keep what you look for in ${f.title} under 200 characters.`);
      return cleanText(String(v));
    case "number": if (typeof v !== "number" || !Number.isFinite(v)) throw bad("a number"); return v;
    case "checkbox": if (typeof v !== "boolean") throw bad("true or false"); return v;
    case "date": if (!isRealDate(v)) throw bad("a date, like \"2026-12-31\""); return v;
    case "time": if (!isRealDate(v) && !parseTimestamp(v)) throw bad("a date or a time with its zone, like \"2026-12-31T09:00:00Z\""); return v as string;
    case "option": {
      const o = typeof v === "string" ? findOption(f.attr!, v) : null;
      if (!o) { const t = optionTitles(f.attr!); throw new Bad(`${say(v)} isn't one of the ${f.attr!.type === "status" ? "stages" : "options"} for ${f.title}.${t ? ` Use one of: ${t}.` : ""}`); }
      return o.id;
    }
    case "person": {
      const p = typeof v === "string" ? await look.person(v.trim()) : null;
      if (!p) { if (isUuid(v)) return v.toLowerCase(); throw new Bad(`Nobody in this workspace matches ${say(v)}. Use an email address, an id or "me".`); }
      return p.id;
    }
    case "record": {
      if (typeof v !== "string") throw bad("a record's id or a unique value of it");
      const r = await look.record(v.trim(), f.attr!);
      if ("error" in r) throw new Bad(r.error);
      return r.id;
    }
    case "address": {
      if (typeof v !== "string") throw bad("text");
      const t = f.attr!.type, x = t === "email" ? parseEmail(v)?.email : t === "phone" ? parsePhone(v) : parseDomain(v);
      if (!x) throw bad(t === "email" ? "an email address" : t === "phone" ? "a phone number, like \"+447700900123\"" : "a website domain, like \"acme.com\"");
      return x;
    }
    case "list": {
      const l = typeof v === "string" ? await look.list(v.trim()) : null;
      if (!l) throw new Bad(`There's no list called ${say(v)}. Use a list's id or slug.`);
      return l.id;
    }
    case "id": if (!isUuid(v)) throw bad("an id"); return v.toLowerCase();
  }
}

/** SQL that is true when the field is this value. Never null, so `not` can wrap it. */
function equals(q: Sql, f: Field, v: string | number | boolean): string {
  switch (f.kind) {
    case "text": return `lower(coalesce(${textOf(q, f)}, '')) = lower(${q.p(v)}::text)`;
    case "number": return `coalesce(${numberOf(q, f)} = ${q.p(String(v))}::text::numeric, false)`;
    case "checkbox": return `coalesce(${raw(q, f)} = 'true'::jsonb, false) = ${v ? "true" : "false"}`;
    case "date": return `coalesce(${txt(q, f)} = ${q.p(v)}::text, false)`;
    case "list": return `exists (select 1 from public.crm_entries le where le.record_id = r.id and le.list_id = ${q.p(v)}::uuid)`;
    case "id": return `coalesce(${f.expr} = ${q.p(v)}::uuid, false)`;
    default: {
      if (f.expr) return `coalesce(${f.expr} = ${q.p(v)}::uuid, false)`;
      // containment, so the values index answers it
      const many = f.attr!.type === "record" || isList(f.attr!);
      return `${f.from} @> ${q.p(JSON.stringify({ [f.attr!.id]: many ? [v] : v }))}::jsonb`;
    }
  }
}

async function condition(q: Sql, f: Field, op: Op, v: unknown, look: FilterLookups): Promise<string> {
  const can = TAKES_OPS[f.kind];
  if (!can.includes(op)) throw new Bad(`${f.title} can't be filtered with ${op}. Use one of: ${can.join(", ")}.`);
  if (op === "empty") {
    if (typeof v !== "boolean") throw new Bad(`empty takes true or false, not ${say(v)}.`);
    return v ? emptySql(q, f) : `not (${emptySql(q, f)})`;
  }
  if (op === "in" || op === "not_in") {
    if (!Array.isArray(v) || !v.length) throw new Bad(`${op} takes a list, like ["a", "b"].`);
    if (v.length > MAX_IN) throw new Bad(`${op} takes up to ${MAX_IN} values.`);
    const any: string[] = [];
    for (const x of v) any.push(equals(q, f, await operand(f, x, look)));
    return `${op === "in" ? "" : "not "}(${any.join(" or ")})`;
  }
  if ((op === "eq" || op === "not") && v === null) {
    if (!can.includes("empty")) throw new Bad(`${f.title} is never empty.`);
    return op === "eq" ? emptySql(q, f) : `not (${emptySql(q, f)})`;
  }
  // addresses can be looked for by a part of them ("acme")
  const x = op === "contains" && f.kind === "address"
    ? (typeof v === "string" && v.trim() && v.length <= 200 ? cleanText(v.trim()) : (() => { throw new Bad(`contains takes some text, not ${say(v)}.`); })())
    : await operand(f, v, look);
  if (op === "contains" || op === "starts_with") {
    const t = f.kind === "address" ? txt(q, f) : f.kind === "place" ? placeOf(q, f) : textOf(q, f);
    return `coalesce(${t} ilike ${q.p(`${op === "contains" ? "%" : ""}${escapeLike(String(x))}%`)}::text, false)`;
  }
  if (f.kind === "time") {
    const s = String(x), day = isRealDate(s), at = day ? `${s}T00:00:00.000Z` : parseTimestamp(s)!, t = timeOf(q, f);
    const cmp = (o: string, iso: string) => `coalesce(${t.sql} ${o} ${t.bind(iso)}, false)`;
    if (day) {
      const end = nextDay(s);
      if (op === "eq") return `(${cmp(">=", at)} and ${cmp("<", end)})`;
      return op === "gte" ? cmp(">=", at) : op === "gt" ? cmp(">=", end) : op === "lt" ? cmp("<", at) : cmp("<", end);
    }
    return cmp(op === "eq" ? "=" : op === "gte" ? ">=" : op === "gt" ? ">" : op === "lt" ? "<" : "<=", at);
  }
  if (op === "eq") return equals(q, f, x);
  if (op === "not") return `not (${equals(q, f, x)})`;
  const o = op === "gte" ? ">=" : op === "gt" ? ">" : op === "lt" ? "<" : "<=";
  if (f.kind === "number") return `coalesce(${numberOf(q, f)} ${o} ${q.p(String(x))}::text::numeric, false)`;
  return `coalesce((${txt(q, f)} collate "C") ${o} ${q.p(x)}::text, false)`;
}

/* ------------------------------------------------------------ the filter */

/** The filter as SQL ("" for none). Problems go in `fields`, named `filter.<slug>`. */
export async function filterSql(q: Sql, input: unknown, find: (name: string) => Field | string, look: FilterLookups, fields: FieldErrors): Promise<string> {
  let n = 0;
  const group = async (node: unknown, depth: number, at: string): Promise<string> => {
    if (!node || typeof node !== "object" || Array.isArray(node)) { fields[at] = "Use an object, like {\"stage\": \"Lead\"}."; return "false"; }
    if (depth > MAX_DEPTH) { fields[at] = `Nest $and and $or up to ${MAX_DEPTH} deep.`; return "false"; }
    const all: string[] = [];
    for (const [key, v] of Object.entries(node as Record<string, unknown>)) {
      const name = `${at}.${key}`;
      if (key === "$and" || key === "$or") {
        if (!Array.isArray(v) || !v.length) { fields[name] = `${key} takes a list of filters.`; continue; }
        const some: string[] = [];
        for (const x of v.slice(0, MAX_CONDITIONS + 1)) some.push(await group(x, depth + 1, name));
        all.push(`(${some.join(key === "$or" ? " or " : " and ")})`);
        continue;
      }
      const f = find(key);
      if (typeof f === "string") { fields[name] = f; continue; }
      const ops: [Op, unknown][] = [];
      if (v && typeof v === "object" && !Array.isArray(v)) {
        const keys = Object.keys(v as object), wrong = keys.filter((k) => !(OPS as readonly string[]).includes(k));
        if (wrong.length || !keys.length) { fields[name] = `${wrong.length ? `There's no ${say(wrong[0])}. ` : ""}Use one of: ${TAKES_OPS[f.kind].join(", ")}.`; continue; }
        for (const k of keys) ops.push([k as Op, (v as Record<string, unknown>)[k]]);
      } else ops.push([Array.isArray(v) ? "in" : "eq", v]);
      for (const [op, x] of ops) {
        if (++n > MAX_CONDITIONS) { fields[at] = `Use up to ${MAX_CONDITIONS} conditions.`; return "false"; }
        try { all.push(await condition(q, f, op, x, look)); }
        catch (e) { if (!(e instanceof Bad)) throw e; fields[name] = e.message; }
      }
    }
    return all.length ? `(${all.join(" and ")})` : "true";
  };
  if (input === undefined || input === null) return "";
  return group(input, 1, "filter");
}

/** Every word is somewhere in the name, an email address, a phone number, a domain or another unique value. */
export function wordsSql(q: Sql, words: string, attrs: Attribute[]): string {
  const look = attrs.filter((a) => !a.archived && !!a.objectId && (a.unique || ["email", "phone", "domain"].includes(a.type)));
  const list = words.trim().split(/\s+/).filter(Boolean).slice(0, 8);
  return list.map((w) => {
    const p = `${q.p(`%${escapeLike(w)}%`)}::text`;
    return `(${["r.name", ...look.map((a) => `r."values" ->> ${q.p(a.id)}::text`)].map((e) => `${e} ilike ${p}`).join(" or ")})`;
  }).join(" and ");
}

/* ------------------------------------------------------------ sort and pages */

export interface Sort { field: Field; desc: boolean; key: string }
const SORTABLE: readonly Kind[] = ["text", "place", "number", "checkbox", "date", "time", "option", "address"];

export function parseSort(s: string, find: (name: string) => Field | string): Sort | string {
  const desc = s.startsWith("-"), name = s.replace(/^[-+]/, ""), f = find(name);
  if (typeof f === "string") return f;
  if (!SORTABLE.includes(f.kind)) return `Records can't be sorted by ${f.title}. Sort by a value that has an order, like a date, a number, text or a stage.`;
  return { field: f, desc, key: `${desc ? "-" : ""}${name}` };
}

type KeyType = "text" | "numeric" | "timestamptz";
/** The sort key of a row: the first 60 characters of text, so the cursor stays small (the id settles the rest). */
function sortExpr(q: Sql, f: Field): { sql: string; type: KeyType; full: boolean } {
  const clip = (t: string) => `nullif(left(lower(${t}), 60), '') collate "C"`;
  switch (f.kind) {
    case "number": return { sql: numberOf(q, f), type: "numeric", full: false };
    case "checkbox": return { sql: `(case when ${raw(q, f)} = 'true'::jsonb then 1 else 0 end)::numeric`, type: "numeric", full: true };
    case "time": return f.expr ? { sql: f.expr, type: "timestamptz", full: true } : { sql: timeOf(q, f).sql, type: "text", full: false };
    case "date": return { sql: `(${txt(q, f)} collate "C")`, type: "text", full: false };
    case "option": {
      const first = isList(f.attr!) ? `(${raw(q, f)} ->> 0)` : txt(q, f);
      return { sql: `(select o.n from jsonb_array_elements_text(${q.p(JSON.stringify((f.attr!.config.options ?? []).map((o) => o.id)))}::text::jsonb) with ordinality o(id, n) where o.id = ${first})::numeric`, type: "numeric", full: false };
    }
    case "address": return { sql: clip(isList(f.attr!) ? `(${raw(q, f)} ->> 0)` : txt(q, f)), type: "text", full: false };
    case "place": return { sql: clip(placeOf(q, f)), type: "text", full: false };
    default: return { sql: clip(textOf(q, f)), type: "text", full: false };
  }
}

export interface PageCursor { s: string; k: string | null; i: string; f: string }
/** 60 characters of a sort key, every one an emoji, come to about 1,100. */
export const CURSOR_MAX = 2000;
export function encodePage(c: PageCursor): string {
  const s = JSON.stringify({ v: 2, ...c }).replace(/[^\x20-\x7e]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
export function decodePage(s: string): PageCursor | null {
  if (s.length > CURSOR_MAX || !/^[A-Za-z0-9_-]+$/.test(s)) return null;
  try {
    const o = JSON.parse(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4))) as Record<string, unknown>;
    if (o.v !== 2 || typeof o.s !== "string" || !(o.k === null || typeof o.k === "string") || !isUuid(o.i) || typeof o.f !== "string") return null;
    return { s: o.s, k: o.k as string | null, i: o.i, f: o.f };
  } catch { return null; }
}

/**
 * The parts of a page's statement: the key to select as `_sk`, where to start after a cursor, and the order.
 * Empty values come last either way. null: the cursor's key doesn't fit this sort.
 */
export function pageSql(q: Sql, sort: Sort, id: string, cur: PageCursor | null): { select: string; after: string; order: string } | null {
  const { sql, type, full } = sortExpr(q, sort.field), dir = sort.desc ? "desc" : "asc", past = sort.desc ? "<" : ">";
  const select = `${type === "timestamptz" ? cursorKeySql(sql) : `(${sql})::text`} as _sk`;
  const order = `${full ? `${sql} ${dir}` : `${sql} ${dir} nulls last`}, ${id} ${dir}`;
  if (!cur) return { select, after: "", order };
  if (cur.k !== null && type === "numeric" && !/^-?\d{1,20}(\.\d{1,30})?$/.test(cur.k)) return null;
  if (cur.k !== null && type === "timestamptz" && !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,6})?$/.test(cur.k)) return null;
  if (cur.k === null) return full ? null : { select, after: ` and ${sql} is null and ${id} ${past} ${q.p(cur.i)}::uuid`, order };
  const k = type === "text" ? `(${q.p(cur.k)}::text collate "C")` : type === "numeric" ? `${q.p(cur.k)}::text::numeric` : `(${q.p(cur.k)}::text || 'Z')::timestamptz`, i = `${q.p(cur.i)}::uuid`;
  if (full) return { select, after: ` and (${sql}, ${id}) ${past} (${k}, ${i})`, order };
  return { select, after: ` and (${sql} ${past} ${k} or (${sql} = ${k} and ${id} ${past} ${i}) or ${sql} is null)`, order };
}
