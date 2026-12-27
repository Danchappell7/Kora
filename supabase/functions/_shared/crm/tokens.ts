// ============================================================
// KANBO CRM — {{tokens}} in emails, sequences and workflows. Pure.
//
//   {{first_name|there}}       the person's first name, or "there"
//   {{company.name}}           through a relationship
//   {{sender.first_name}}      who's sending
// A token is attribute slugs joined by dots, then an optional "|fallback".
// Shortcuts that work on any record with the matching attribute:
// first_name, last_name, full_name, email, phone, domain, id, url,
// created_at, updated_at. A list of values gives its first one in text.
//
//   {{close_date | date:long}}  a way to write it: date, date:long, number:2,
//   {{value | currency:GBP}}    currency:GBP, upper, lower, default:"soon"
// Several can follow one another. Anything else after "|" is the fallback.
// ============================================================
import { resolve } from "./filter.ts";
import { cleanMailHtml, decodeHtml, escapeHtml } from "./mailHtml.ts";
import type { Attribute, CrmEntry, CrmRecord, Id, NameValue, Row } from "./types.ts";
import type { EvalCtx } from "./evalTypes.ts";
import { CURRENCIES, formatMoney, formatNumber, formatValue, isEmpty } from "./values.ts";
import { formatDateTime, formatDay, isDay, localDay, validDay } from "./time.ts";

/** What values are read and written with: the evaluation context (contracts.ts EvalCtx). */
export type TokenCtx = EvalCtx & { entry?(id: Id): CrmEntry | undefined };
const memberEmail = (ctx: TokenCtx, id: Id): string | undefined => { for (const m of ctx.members ?? []) if (m.id === id) return m.email; return undefined; };

/** A record or an entry inside a workflow's values: only the reference is kept, never a copy of the record. */
export interface RecordRef { $record: Id; objectId?: Id; name?: string }
export interface EntryRef { $entry: Id; $record: Id; listId?: Id; name?: string }
export const isRecordRef = (v: unknown): v is RecordRef => !!v && typeof v === "object" && typeof (v as RecordRef).$record === "string" && !("$entry" in (v as object));
export const isEntryRef = (v: unknown): v is EntryRef => !!v && typeof v === "object" && typeof (v as EntryRef).$entry === "string";
export const recordRef = (r: Pick<CrmRecord, "id" | "objectId" | "name">): RecordRef => ({ $record: r.id, objectId: r.objectId, name: r.name });
export const entryRef = (e: Pick<CrmEntry, "id" | "recordId" | "listId">, name?: string): EntryRef => ({ $entry: e.id, $record: e.recordId, listId: e.listId, ...(name ? { name } : {}) });

const TOKEN = /\{\{\s*([^{}|]+?)\s*(?:\|([^{}]*))?\}\}/g;
const WHOLE = /^\s*\{\{\s*([^{}|]+?)\s*(?:\|([^{}]*))?\}\}\s*$/;

/** A way to write a value: { name: "currency", arg: "GBP" }. */
export interface TokenFormat { name: "date" | "number" | "currency" | "upper" | "lower"; arg: string }
export interface Token { path: string; fallback: string | null; /** only when it has some */ formats?: TokenFormat[] }
/** What's offered after "|", for a menu. */
export const TOKEN_FORMATS: { value: string; label: string; example: string }[] = [
  { value: "date", label: "Short date", example: "5 Jan 2027" }, { value: "date:long", label: "Long date", example: "Tuesday 5 January 2027" },
  { value: "number:0", label: "Whole number", example: "1,250" }, { value: "number:2", label: "Two decimals", example: "1,250.00" },
  { value: "currency:GBP", label: "Money", example: "£1,250" }, { value: "upper", label: "Capitals", example: "ACME" }, { value: "lower", label: "Small letters", example: "acme" },
];
const readFormat = (s: string): TokenFormat | null => {
  const [, name, arg = ""] = /^([a-z]+)(?::\s*(\w*))?$/i.exec(s) ?? [];
  const n = name?.toLowerCase();
  if ((n === "upper" || n === "lower") && !arg) return { name: n, arg };
  if (n === "date" && /^(long|short)?$/i.test(arg)) return { name: n, arg: arg.toLowerCase() };
  if (n === "number" && /^\d?$/.test(arg)) return { name: n, arg };
  if (n === "currency" && (!arg || CURRENCIES.includes(arg.toUpperCase()))) return { name: n, arg: arg.toUpperCase() };
  return null;
};
/** What follows the first "|". */
function readToken(path: string, more: string | undefined): Token {
  if (more === undefined) return { path, fallback: null };
  const formats: TokenFormat[] = [];
  let fallback: string | null = null;
  // (a "|" inside quotes is part of the words)
  for (const raw of more.match(/(?:"[^"]*"|[^|"]|")+/g) ?? [""]) {
    const s = raw.trim(), said = /^default:\s*(.*)$/is.exec(s), format = said ? null : readFormat(s);
    if (format) formats.push(format);
    else fallback = said ? said[1].replace(/^"([\s\S]*)"$/, "$1") : fallback === null ? s : `${fallback}|${raw.trimEnd()}`;
  }
  return { path, fallback, ...(formats.length ? { formats } : {}) };
}
/** Every token in a text, in order. */
export function listTokens(text: string): Token[] {
  return [...String(text ?? "").matchAll(TOKEN)].map((m) => readToken(m[1], m[2]));
}
/** The token a text consists of entirely ("{{trigger.record}}"), or null. */
export function wholeToken(text: unknown): Token | null {
  const m = typeof text === "string" ? WHOLE.exec(text) : null;
  return m ? readToken(m[1], m[2]) : null;
}
export const splitPath = (path: string): string[] => path.split(".").map((s) => s.trim()).filter(Boolean);

/** A value found by a token: as stored (`raw`) and as people read it (`text`). */
export interface Found { raw: unknown; text: string; attr?: Attribute }

const own = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

/** Any value as text. */
export function plainText(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "string") return v;
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : "";
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (isEntryRef(v) || isRecordRef(v)) return v.name ?? "";
  if (Array.isArray(v)) return v.map(plainText).filter(Boolean).join(", ");
  if (typeof (v as NameValue).full === "string") return (v as NameValue).full;
  // a person: an answer to "who?"
  const { id, name, ...more } = v as { id?: unknown; name?: unknown };
  if (typeof id === "string" && typeof name === "string" && !Object.keys(more).length) return name;
  try { return JSON.stringify(v); } catch { return ""; }
}

const SHORT: Record<string, { type: Attribute["type"]; part?: "first" | "last" | "full" }> = {
  first_name: { type: "name", part: "first" }, last_name: { type: "name", part: "last" }, full_name: { type: "name", part: "full" },
  email: { type: "email" }, phone: { type: "phone" }, domain: { type: "domain" },
};

function attrsOf(ctx: TokenCtx, where: { objectId?: Id | null; listId?: Id | null }): Attribute[] {
  const out: Attribute[] = [];
  for (const a of ctx.attrs.values()) if (!a.archived && (where.objectId ? a.objectId === where.objectId : a.listId === where.listId)) out.push(a);
  return out.sort((x, y) => x.position - y.position);
}

/** An attribute's value on a row, then the rest of the path. */
function fromAttr(row: Row, attr: Attribute, rest: string[], ctx: TokenCtx): Found | undefined {
  const value = resolve(row, { attr: attr.id }, ctx);
  if (isEmpty(value)) return undefined;
  if (attr.type === "record") {
    const ids = Array.isArray(value) ? value as string[] : [];
    const refs = ids.map((id): RecordRef => { const r = ctx.record(id); return r ? recordRef(r) : { $record: id }; });
    if (rest.length) return attr.multi && /^(count|length|first|\d+)$/.test(rest[0]) ? walk(refs, rest, ctx) : walk(refs[0], rest, ctx);
    return { raw: attr.multi ? refs : refs[0], text: refs.map((r) => r.name ?? "").filter(Boolean).join(", "), attr };
  }
  if (attr.type === "user") {
    const id = Array.isArray(value) ? String(value[0]) : String(value);
    if (rest[0] === "email") { const email = memberEmail(ctx, id); return email ? { raw: email, text: email } : undefined; }
    if (rest[0] === "first_name") { const name = ctx.memberName(id)?.split(/\s+/)[0]; return name ? { raw: name, text: name } : undefined; }
    if (rest.length && rest[0] !== "name") return undefined;
    return { raw: value, text: formatValue(attr, value, ctx), attr };
  }
  if (rest.length) {
    if (value && typeof value === "object") return walk(value, rest, ctx);
    return undefined;
  }
  // several addresses: an email is written to one, so text is the first
  if (Array.isArray(value) && (attr.type === "email" || attr.type === "phone" || attr.type === "domain")) return { raw: value, text: String(value[0]), attr };
  return { raw: value, text: formatValue(attr, value, ctx), attr };
}

function fromRow(row: Row, path: string[], ctx: TokenCtx): Found | undefined {
  const [head, ...rest] = path;
  if (row.entry) {
    if (head === "record" || head === "parent") return walk(recordRef(row.record), rest, ctx);
    const la = attrsOf(ctx, { listId: row.entry.listId }).find((a) => a.slug === head);
    if (la) return fromAttr(row, la, rest, ctx);
    if (head === "entry_id") return { raw: row.entry.id, text: row.entry.id };
  }
  const r = row.record;
  const attrs = attrsOf(ctx, { objectId: r.objectId });
  const a = attrs.find((x) => x.slug === head);
  if (a) return fromAttr(row, a, rest, ctx);
  const short = own(SHORT, head) ? SHORT[head] : undefined;
  if (short) {
    const sa = attrs.find((x) => x.type === short.type);
    if (sa) return fromAttr(row, sa, short.part ? [short.part, ...rest] : rest, ctx);
  }
  if (rest.length) return undefined;
  if (head === "name" || head === "full_name") return r.name ? { raw: r.name, text: r.name } : undefined;
  if (head === "id" || head === "record_id") return { raw: r.id, text: r.id };
  if (head === "url") { const o = ctx.objects.get(r.objectId); const p = `/crm/o/${o?.slug ?? "record"}/${r.id}`; return { raw: p, text: p }; }
  if (head === "created_at") return { raw: r.createdAt, text: r.createdAt };
  if (head === "updated_at") return { raw: r.updatedAt, text: r.updatedAt };
  return undefined;
}

/** Follow a path from any value: records, entries, lists, and plain JSON (a webhook's body). Undefined when there's nothing there. */
export function walk(start: unknown, path: string[], ctx: TokenCtx): Found | undefined {
  if (start === null || start === undefined) return undefined;
  if (!path.length) {
    if (isRecordRef(start) && !start.name) { const r = ctx.record(start.$record); if (r) return { raw: recordRef(r), text: r.name }; }
    if (typeof start === "string" && start === "") return undefined;
    if (Array.isArray(start) && !start.length) return undefined;
    return { raw: start, text: plainText(start) };
  }
  const [head, ...rest] = path;
  if (isEntryRef(start)) {
    const record = ctx.record(start.$record), entry = ctx.entry?.(start.$entry);
    if (!record) return undefined;
    return fromRow({ record, entry: entry ?? null }, path, ctx);
  }
  if (isRecordRef(start)) {
    const record = ctx.record(start.$record);
    return record ? fromRow({ record, entry: null }, path, ctx) : undefined;
  }
  if (Array.isArray(start)) {
    if (/^\d+$/.test(head)) return walk(start[Number(head)], rest, ctx);
    if (head === "count" || head === "length") return { raw: start.length, text: String(start.length) };
    if (head === "first") return walk(start[0], rest, ctx);
    if (head === "last") return walk(start[start.length - 1], rest, ctx);
    return walk(start[0], path, ctx);
  }
  if (typeof start === "object") return own(start as object, head) ? walk((start as Record<string, unknown>)[head], rest, ctx) : undefined;
  return undefined;
}

export interface TokenScope {
  ctx: TokenCtx;
  /** the record (and its entry) tokens read from when nothing in `vars` has that name */
  row?: Row | null;
  /** named values: sender, trigger, steps… */
  vars?: Record<string, unknown>;
  /** people read what's being written, so a date from a step or the trigger goes in as "3 Apr 2026", as a record's own does. Not for
   *  what another service or a setting reads. */
  spoken?: boolean;
}
/** One token's value in a scope. */
export function lookup(path: string, scope: TokenScope): Found | undefined {
  const parts = splitPath(path);
  if (!parts.length) return undefined;
  if (scope.vars && own(scope.vars, parts[0])) return walk(scope.vars[parts[0]], parts.slice(1), scope.ctx);
  if (scope.row) {
    if (parts[0] === "record") return walk(recordRef(scope.row.record), parts.slice(1), scope.ctx);
    return fromRow(scope.row, parts, scope.ctx);
  }
  return undefined;
}

const LONG = new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const MOMENT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/;
/** A day or a moment that isn't a record's own value (those are written out already), as people read it. Null for anything else. */
const saidDate = ({ raw, attr }: Found, tz: string): string | null =>
  attr || typeof raw !== "string" || !validDay(raw.slice(0, 10)) ? null : raw.length === 10 ? formatDay(raw) : MOMENT.test(raw) ? formatDateTime(raw, tz) || null : null;
const numberIn = (raw: unknown): number => { const one = Array.isArray(raw) ? raw[0] : raw; return typeof one === "number" ? one : typeof one === "string" && /^\s*-?\d+(\.\d+)?\s*$/.test(one) ? Number(one) : NaN; };
/** What a token found, written the way it asks. A format that doesn't fit the value leaves it as it is. */
export function written(found: Found, formats: TokenFormat[] | undefined, ctx: Pick<TokenCtx, "tz" | "currency">, spoken = false): string {
  let text = (spoken && saidDate(found, ctx.tz)) || found.text;
  const one = Array.isArray(found.raw) ? found.raw[0] : found.raw;
  for (const { name, arg } of formats ?? []) {
    if (name === "upper") text = text.toUpperCase();
    else if (name === "lower") text = text.toLowerCase();
    else if (name === "date") {
      const s = typeof one === "string" ? one.trim() : "";
      const day = isDay(s) ? s : /^\d{4}-\d{2}-\d{2}T/.test(s) && !Number.isNaN(Date.parse(s)) ? localDay(s, ctx.tz) : null;
      if (day) text = arg === "long" ? LONG.format(new Date(`${day}T00:00:00Z`)).replace(",", "") : formatDay(day);
    } else {
      const n = numberIn(one);
      if (Number.isFinite(n)) text = name === "currency" ? formatMoney(n, arg || found.attr?.config.currency || ctx.currency) : formatNumber(n, { decimals: arg === "" ? undefined : Number(arg) });
    }
  }
  return text;
}

/** One token as it's written, "{{x | date}}", in a scope: from the record, from its own fallback, or missing. A preview draws with it too. */
export function fillToken(source: string, scope: TokenScope, fallbacks?: Record<string, string>): { kind: "filled" | "fallback" | "missing"; text: string; path: string } {
  const [t] = listTokens(source);
  if (!t) return { kind: "fallback", text: source, path: "" };
  const path = t.path.trim(), got = lookup(path, scope), found = got && written(got, t.formats, scope.ctx, scope.spoken).trim();
  if (found) return { kind: "filled", text: found, path };
  if (t.fallback !== null) return { kind: "fallback", text: t.fallback, path };
  const fb = fallbacks && own(fallbacks, path) ? fallbacks[path] : undefined;
  return fb ? { kind: "fallback", text: fb, path } : { kind: "missing", text: "", path };
}
/** Text with its {{tokens}} filled in. `missing` lists the ones with no value and no fallback (they become nothing). */
export function renderTokens(text: string, scope: TokenScope, opts: { fallbacks?: Record<string, string> } = {}): { text: string; missing: string[] } {
  const missing: string[] = [];
  const out = String(text ?? "").replace(TOKEN, (all) => {
    const got = fillToken(all, scope, opts.fallbacks);
    if (got.kind === "missing" && !missing.includes(got.path)) missing.push(got.path);
    return got.text;
  });
  return { text: out, missing };
}
/** What's stored for these means nothing outside Kanbo (an option's id, a person's), so JSON gets their names. */
const NAMED = new Set<Attribute["type"]>(["select", "status", "user", "record", "name", "location", "strength"]);
/** A token on its own in JSON: what it found, as data. */
function dataOf(source: string, scope: TokenScope): unknown {
  const [t] = listTokens(source), said = fillToken(source, scope);
  if (said.kind === "missing") return null;
  if (said.kind === "fallback") try { return JSON.parse(said.text); } catch { return said.text; }          // {{x|0}} is a number, {{x|nobody}} is words
  let { raw, attr } = lookup(t.path, scope)!;
  // "Value now" and "Value before" are kept in words, for messages, with the value itself beside them
  const was = /^trigger\.(new|old)$/.exec(said.path)?.[1], trigger = scope.vars?.trigger as Record<string, unknown> | undefined, about = was && trigger ? scope.ctx.attrs.get(String(trigger.attributeId)) : undefined;
  if (about && !isEmpty(trigger![`${was}Value`])) { attr = about; raw = trigger![`${was}Value`]; }
  const how = t.formats?.[t.formats.length - 1], n = numberIn(raw);
  if (how) return how.name === "number" && Number.isFinite(n) ? (how.arg ? Number(n.toFixed(Number(how.arg))) : n) : said.text;
  if (!attr) return raw;
  const name = (v: unknown) => (isRecordRef(v) ? plainText(v) : formatValue(attr!, [v].flat() as never, scope.ctx));
  if (NAMED.has(attr.type)) return attr.multi && Array.isArray(raw) ? raw.map(name).filter(Boolean) : said.text;
  return !attr.multi && Array.isArray(raw) ? raw[0] : raw;
}
/** JSON with its {{tokens}} filled in, and still JSON whatever they hold. Inside quotes a value is its words, escaped; on its own it's
 *  data: a number, true or false, null, a list, or words in quotes. A text that's one value, and JSON already, goes as it is. Null
 *  when it isn't JSON however it's filled in. */
export function renderTokensJson(text: string, scope: TokenScope): string | null {
  const read = (s: string): unknown => { try { return JSON.parse(s); } catch { return undefined; } };
  const whole = wholeToken(text), ready = whole && typeof lookup(whole.path, scope)?.raw === "string" ? fillToken(text, scope).text : "", parsed = read(ready);
  if (parsed && typeof parsed === "object") return ready;
  let out = "", at = 0, quoted = false;
  const keep = (s: string) => { for (const m of s.matchAll(/\\[\s\S]|"/g)) if (m[0] === '"') quoted = !quoted; out += s; };
  for (const m of text.matchAll(TOKEN)) {
    keep(text.slice(at, m.index));
    out += quoted ? JSON.stringify(fillToken(m[0], scope).text).slice(1, -1) : JSON.stringify(dataOf(m[0], scope), (_k, v) => (isRecordRef(v) || isEntryRef(v) ? plainText(v) : v)) ?? "null";
    at = m.index! + m[0].length;
  }
  keep(text.slice(at));
  return read(out) === undefined ? null : out;
}
/** A token for another service to read, as JSON would have it: 42000.5 and 2027-01-20, not "£42,001" and "20 Jan 2027". */
const forService = (t: string, scope: TokenScope): string => {
  const said = fillToken(t, scope), data = said.kind === "filled" ? dataOf(t, scope) : null;
  return typeof data === "number" || typeof data === "boolean" || typeof data === "string" ? String(data) : said.text;
};
/** A web address with its {{tokens}} filled in. An answer in its question ("?q={{name}}") stays one answer: "Oak & Ash" isn't two. */
export const renderTokensUrl = (text: string, scope: TokenScope): string => text.replace(TOKEN, (t, _path, _more, at: number) => {
  const v = forService(t, scope);
  return /\?[^#]*=[^&#]*$/.test(text.slice(0, at)) ? encodeURIComponent(v) : v;
});
/** A web form's body ("name={{name}}&amount={{value}}") with its {{tokens}} filled in, each still one answer whatever it holds.
 *  A body that's one token is a form already made. */
export const renderTokensForm = (text: string, scope: TokenScope): string =>
  wholeToken(text) ? fillToken(text, scope).text : text.replace(TOKEN, (t) => encodeURIComponent(forService(t, scope)));
/** An email's HTML with its {{tokens}} filled in. Every value goes in as words: nothing in a record can become a tag, and a
 *  link that a value has turned into something else goes, leaving its words. */
export function renderTokensHtml(html: string, scope: TokenScope): { html: string; missing: string[] } {
  const missing: string[] = [];
  const fill = (source: string) => {
    const got = fillToken(decodeHtml(source), scope);
    if (got.kind === "missing" && !missing.includes(got.path)) missing.push(got.path);
    return got.text;
  };
  const out = cleanMailHtml(html).replace(/<a href="([^"]*)">|\{\{[^{}]*\}\}/g, (all, href: string | undefined) => {
    if (href === undefined) return listTokens(all).length ? escapeHtml(fill(all)).replace(/\r?\n/g, "<br>") : all;
    // the whole address from a value goes in as it is (and is checked below); part of one can't add to the rest of it
    return `<a href="${href.replace(TOKEN, (t, _p, _f, at: number) => { const v = fill(t.replace(/%20/g, " ")); return escapeHtml(at === 0 ? v : encodeURIComponent(v).replace(/%40/g, "@")); })}">`;
  });
  return { html: cleanMailHtml(out), missing };
}

/** The sender's own tokens: {{sender.name}}, {{sender.first_name}}, {{sender.email}}. */
export function senderVars(sender: { name: string; email: string }): Record<string, unknown> {
  const name = sender.name.trim();
  return { sender: { name, first_name: name.split(/\s+/)[0] ?? "", email: sender.email } };
}
