// ============================================================
// KANBO CRM — formulas. A tokenizer, a precedence parser and a type
// checker that turn "if({value} > 1000, "Big", "Small")" into plain
// functions. Nothing is ever eval'd: a formula can only read this row
// (and what it links to) and call the functions listed below.
//
// The language, loosest first:
//   or · and · not · = != < <= > >= · & (joins text) · + - · * / · - (minus) · ^ · % · ?? (if empty, use…)
//   {slug} an attribute · {company.domains} through a relationship · {$created_at} and the other built-ins
//   "text" · 12.5 · 20% · true · false · empty
// "??" belongs to the value beside it: {value} + {extra} ?? 0 is {value} + ({extra} ?? 0).
// Empty in means empty out for arithmetic; sum(), & and the like skip empties. Text compares without case or accents.
// Dates: adding a number adds days; one date minus another is days.
// Formulas may use other formulas, three deep, and never in a circle.
// ============================================================
import type { AttrConfig, Attribute, CommsPoint, Id, LocationValue, NameValue, Row, Value } from "./types.ts";
import type { EvalCtx } from "./evalTypes.ts";
import { fold, formatLocation, formatMoney, formatNumber, parseNumber, sortText } from "./values.ts";
import { addDays, addTime, dayNumber, dayStart, formatDateTime, formatDay, isDay, localDay, localTime, parseWhen, shiftDay, startOfBucket, timeUnit, weekday } from "./time.ts";
import type { Bucket, TimeUnit } from "./time.ts";

export type FormulaOutput = NonNullable<AttrConfig["output"]>;
export type FormulaCheck = { ok: true; output: AttrConfig["output"] } | { ok: false; error: string; at?: number };
export const MAX_DEPTH = 3;

class FormulaError extends Error { constructor(message: string, public at: number) { super(message); } }
const fail = (message: string, at: number): never => { throw new FormulaError(message, at); };

// ---------- tokens ----------
type Tok = { k: "num" | "str" | "ref" | "id" | "op" | "end"; v: string; at: number };
const SAME: Record<string, string> = { "==": "=", "<>": "!=", "≠": "!=", "≤": "<=", "≥": ">=", "&&": "and", "||": "or", "!": "not", "×": "*", "÷": "/", "−": "-", "–": "-", ";": "," };
const CLOSE: Record<string, string> = { "\"": "\"", "'": "'", "“": "”", "‘": "’" };
function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) { i++; continue; }
    const at = i;
    if (/\d/.test(c) || (c === "." && /\d/.test(src[i + 1] ?? ""))) {
      const m = /^(?:\d+(?:\.\d+)?|\.\d+)/.exec(src.slice(i))!;
      i += m[0].length;
      if (/[A-Za-z_]/.test(src[i] ?? "")) fail(`“${/^[\w.]+/.exec(src.slice(at))![0]}” isn’t a number.`, at);
      out.push({ k: "num", v: m[0], at });
    } else if (CLOSE[c]) {
      const end = CLOSE[c];
      let s = "", done = false;
      for (i++; i < src.length; i++) {
        if (src[i] === "\\" && i + 1 < src.length) { i++; s += src[i] === "n" ? "\n" : src[i]; }
        else if (src[i] === end || (end === "”" && src[i] === "\"")) { done = true; i++; break; }
        else s += src[i];
      }
      if (!done) fail("This text has no closing quote.", at);
      out.push({ k: "str", v: s, at });
    } else if (c === "{") {
      const end = src.indexOf("}", i);
      if (end < 0) fail("This attribute has no closing }.", at);
      const v = src.slice(i + 1, end).trim();
      if (!v) fail("Put an attribute’s name between the { and }.", at);
      out.push({ k: "ref", v, at }); i = end + 1;
    } else if (/[A-Za-z_]/.test(c)) {
      const m = /^[A-Za-z_]\w*/.exec(src.slice(i))!;
      i += m[0].length;
      const low = m[0].toLowerCase();
      out.push(low === "and" || low === "or" || low === "not" ? { k: "op", v: low, at } : { k: "id", v: m[0], at });
    } else {
      const two = src.slice(i, i + 2), op = ["==", "!=", "<>", "<=", ">=", "??", "&&", "||"].includes(two) ? two : c;
      if (!"+-*/^&=<>(),%!".includes(op[0]) && !SAME[op] && op !== "??") fail(c === "}" ? "This } has no { before it." : `“${c}” doesn’t mean anything here.`, at);
      i += op.length;
      out.push({ k: "op", v: SAME[op] ?? op, at });
    }
  }
  out.push({ k: "end", v: "", at: src.length });
  return out;
}

// ---------- compiled pieces ----------
type T = FormulaOutput | "none";
type RV = string | number | boolean | null | RV[];
interface Env { row: Row; ctx: EvalCtx }
type Ev = (e: Env) => RV;
interface Node {
  t: T; list: boolean; at: number; ev: Ev;
  lit?: string;                                   // a plain piece of text, for checks while typing
  ref?: { name: string; attr: Attribute | null; via: Attribute[] };
  cur?: string;                                   // the currency an amount is in
}
interface Compiled { node: Node; depth: number }
interface Scope { find(slug: string): Attribute | undefined; all: Attribute[] }

const isNum = (t: T) => t === "number" || t === "currency";
const isDate = (t: T) => t === "date" || t === "timestamp";
const KIND: Record<T, string> = { text: "text", number: "a number", currency: "an amount", checkbox: "a yes or no", date: "a date", timestamp: "a date and time", none: "empty" };
const said = (n: Node) => (n.ref ? `{${n.ref.name}}` : n.lit !== undefined ? `“${n.lit}”` : "This");
const clean = (n: number): number | null => (!Number.isFinite(n) ? null : Number.isInteger(n) ? n : Number(n.toPrecision(14)));
const flat = (v: RV): RV[] => (Array.isArray(v) ? v.flatMap(flat) : v === null || v === "" ? [] : [v]);
const truthy = (v: RV): boolean => (Array.isArray(v) ? v.length > 0 : v !== null && v !== false && v !== "" && v !== 0);

/** a value as words. `nice` writes amounts and numbers as screens do ("£1,200"); joining with & keeps plain figures */
function words(v: RV, t: T, ctx: EvalCtx, nice = false, cur?: string): string {
  if (v === null) return "";
  if (Array.isArray(v)) return v.map((x) => words(x, t, ctx, nice, cur)).filter(Boolean).join(", ");
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (typeof v === "number") return nice ? (t === "currency" ? formatMoney(v, cur ?? ctx.currency) : formatNumber(v)) : String(clean(v) ?? "");
  return t === "date" ? formatDay(v) : t === "timestamp" ? formatDateTime(v, ctx.tz) : v;
}
const asText = (n: Node, nice = false): ((e: Env) => string) => (n.t === "text" && !n.list ? (e) => (n.ev(e) as string | null) ?? "" : (e) => words(n.ev(e), n.t, e.ctx, nice, n.cur));
function single(n: Node): Node {
  if (n.list) fail(`${said(n)} can hold several values. ${isNum(n.t) ? "Wrap it in sum(), avg(), min() or max()" : "Wrap it in first(), count() or join()"}.`, n.at);
  return n;
}
function asNumber(n: Node, what: string): (e: Env) => number | null {
  single(n);
  if (n.t === "text") fail(`${said(n)} is text, so it can’t be used ${what}. Use number() to read a number from it.`, n.at);
  if (isDate(n.t)) fail(`${said(n)} is a date, so it can’t be used ${what}.`, n.at);
  return (e) => { const v = n.ev(e); return typeof v === "number" ? v : typeof v === "boolean" ? Number(v) : null; };
}
/** a date argument as a day in the person's zone; text is read as a date */
function asDay(n: Node): (e: Env) => string | null {
  single(n);
  if (isNum(n.t) || n.t === "checkbox") fail(`${said(n)} is ${KIND[n.t]}, not a date.`, n.at);
  if (n.lit !== undefined && !parseWhen(n.lit, new Date(), "UTC")) fail(`“${n.lit}” isn’t a date. Try "2026-04-03".`, n.at);
  return (e) => {
    const v = n.ev(e);
    if (typeof v !== "string" || !v) return null;
    if (n.t !== "text") return localDay(v, e.ctx.tz) || null;
    const w = parseWhen(v, e.ctx.now, e.ctx.tz);
    return w ? w.date ?? localDay(w.at!, e.ctx.tz) : null;
  };
}
/** a date argument as a moment (a plain day is its start) */
function asMoment(n: Node): (e: Env) => number | null {
  const day = asDay(n);
  return (e) => {
    const v = n.ev(e);
    if (typeof v !== "string" || !v) return null;
    let ms = NaN;
    if (n.t === "timestamp") ms = Date.parse(v);
    else if (n.t === "text") { const w = parseWhen(v, e.ctx.now, e.ctx.tz); if (w?.at) ms = Date.parse(w.at); }
    if (ms === ms) return ms;
    const d = day(e);
    return d ? dayStart(d, e.ctx.tz).getTime() : null;
  };
}
/** the kind two results share: an amount if either is, a time if either is, otherwise words */
const unify = (a: T, b: T): T => (a === b || b === "none" ? a : a === "none" ? b : isNum(a) && isNum(b) ? "currency" : isDate(a) && isDate(b) ? "timestamp" : "text");
function as(n: Node, t: T): Ev {
  if (n.list) { const s = asText(n); return isNum(n.t) ? single(n).ev : (e) => s(e) || null; }
  if (n.t === t || n.t === "none" || (isNum(n.t) && isNum(t))) return n.ev;
  if (t === "text") { const s = asText(n, true); return (e) => s(e) || null; }
  if (t === "timestamp" && n.t === "date") return (e) => { const v = n.ev(e); return typeof v === "string" ? dayStart(v, e.ctx.tz).toISOString() : null; };
  return n.ev;
}

// ---------- operators ----------
function arithmetic(op: string, a: Node, b: Node, at: number): Node {
  if (op === "+" || op === "-") {
    const da = isDate(a.t), db = isDate(b.t);
    if (da && db) {
      if (op === "+") fail("Two dates can’t be added. Use - for the days between them.", at);
      single(a); single(b);
      if (a.t === "date" && b.t === "date") { const x = asDay(a), y = asDay(b); return { t: "number", list: false, at, ev: (e) => { const p = x(e), q = y(e); return p && q ? dayNumber(p) - dayNumber(q) : null; } }; }
      const x = asMoment(a), y = asMoment(b);
      return { t: "number", list: false, at, ev: (e) => { const p = x(e), q = y(e); return p === null || q === null ? null : (p - q) / 86_400_000; } };
    }
    if (da || db) {
      if (db && op === "-") fail("A date can’t be taken away from a number.", at);
      const d = single(da ? a : b), n = da ? b : a;
      if (n.t !== "text") {
        const days = asNumber(n, `with ${op}`), sign = op === "-" ? -1 : 1;
        return { t: d.t, list: false, at, ev: (e) => { const v = d.ev(e), k = days(e); return typeof v !== "string" || k === null ? null : addTime(v, sign * k, "day", e.ctx.tz); } };
      }
    }
    if (op === "+" && (a.t === "text" || b.t === "text")) { const x = asText(a), y = asText(b); return { t: "text", list: false, at, ev: (e) => x(e) + y(e) || null }; }
  }
  const x = asNumber(a, `with ${op}`), y = asNumber(b, `with ${op}`);
  // money times or over a plain number is money; money over money is a ratio
  const money = op === "/" ? a.t === "currency" && b.t !== "currency" : op === "^" ? false : a.t === "currency" || b.t === "currency";
  const run = (p: number, q: number): number | null => {
    switch (op) { case "+": return p + q; case "-": return p - q; case "*": return p * q; case "/": return q === 0 ? null : p / q; }
    return p ** q;
  };
  return { t: money ? "currency" : "number", list: false, at, cur: money ? a.cur ?? b.cur : undefined, ev: (e) => { const p = x(e), q = y(e); if (p === null || q === null) return null; const r = run(p, q); return r === null ? null : clean(r); } };
}
function compare(op: string, a: Node, b: Node, at: number): Node {
  const test = (n: number) => (op === "=" ? n === 0 : op === "!=" ? n !== 0 : op === "<" ? n < 0 : op === "<=" ? n <= 0 : op === ">" ? n > 0 : n >= 0);
  const make = (x: Ev, y: Ev, cmp: (p: string | number, q: string | number) => number): Node => ({
    t: "checkbox", list: false, at, ev: (e) => {
      let p = x(e), q = y(e);
      if (p === "") p = null;
      if (q === "") q = null;
      if (p === null || q === null) return op === "=" ? p === q : op === "!=" ? p !== q : false;      // empty is only like empty
      return test(cmp(p as string | number, q as string | number));
    },
  });
  for (const n of [a, b]) if (n.list) { if (isNum(n.t)) single(n); const o = n === a ? b : a; fail(`${said(n)} can hold several values. Use contains(${said(n) === "This" ? "…" : said(n)}, ${o.lit !== undefined ? `"${o.lit}"` : "…"}).`, n.at); }
  const lt = (p: string | number, q: string | number) => (p < q ? -1 : p > q ? 1 : 0);
  if (a.t === "none" || b.t === "none") return make(a.ev, b.ev, lt);
  if (isDate(a.t) || isDate(b.t)) {
    if (a.t === "timestamp" && b.t === "timestamp") return make(asMoment(a), asMoment(b), lt);
    return make(asDay(a), asDay(b), lt);                                                                // days when either is a plain day
  }
  if (a.t === "text" || b.t === "text") {
    if (a.t !== b.t) {
      const [s, n] = a.t === "text" ? [a, b] : [b, a];
      if (n.t === "checkbox" && s.lit !== undefined && /^(yes|no|true|false)$/i.test(s.lit)) { const want = /^(yes|true)$/i.test(s.lit); return make((e) => (truthy(n.ev(e)) ? 1 : 0), () => (want ? 1 : 0), lt); }
      fail(`${said(s)} is text and ${said(n) === "This" ? "the other side" : said(n)} is ${KIND[n.t]}, so they can’t be compared.`, s.at);
    }
    const eq = op === "=" || op === "!=";
    return make(a.ev, b.ev, eq ? (p, q) => lt(fold(String(p)).trim(), fold(String(q)).trim()) : (p, q) => lt(sortText(String(p)), sortText(String(q))));
  }
  if (a.t === "checkbox" && b.t === "checkbox") return make((e) => (truthy(a.ev(e)) ? 1 : 0), (e) => (truthy(b.ev(e)) ? 1 : 0), lt);   // an unticked box may be stored as nothing
  return make(asNumber(a, "here"), asNumber(b, "here"), (p, q) => (Math.abs((p as number) - (q as number)) < 1e-9 * Math.max(1, Math.abs(p as number)) ? 0 : lt(p, q)));
}

// ---------- functions ----------
export interface FormulaDoc { name: string; signature: string; description: string; example: string; group: "Logic" | "Numbers" | "Text" | "Dates" | "Lists" | "CRM" }
interface Fn extends FormulaDoc { min: number; max: number; also?: string[]; make(a: Node[], at: number): Node }
const node = (t: T, at: number, ev: Ev, more?: Partial<Node>): Node => ({ t, list: false, at, ev, ...more });
const UNITS = "\"minutes\", \"hours\", \"days\", \"weeks\", \"months\", \"quarters\" or \"years\"";
function unitArg(n: Node | undefined, fallback: TimeUnit): { fixed: TimeUnit | null; get: (e: Env) => TimeUnit } {
  if (!n) return { fixed: fallback, get: () => fallback };
  if (n.lit !== undefined) { const u = timeUnit(n.lit); if (!u) fail(`“${n.lit}” isn’t a unit. Use ${UNITS}.`, n.at); return { fixed: u, get: () => u! }; }
  if (n.t !== "text") fail(`The unit is text: ${UNITS}.`, n.at);
  return { fixed: null, get: (e) => timeUnit(String(n.ev(e) ?? "")) ?? fallback };
}
const numbersOf = (a: Node[], what: string) => {
  const parts = a.map((n) => { if (n.t === "text" || isDate(n.t)) fail(`${said(n)} is ${KIND[n.t]}, so ${what}() can’t use it.`, n.at); return n.ev; });
  return (e: Env): number[] => parts.flatMap((p) => flat(p(e))).map((v) => (typeof v === "boolean" ? Number(v) : v)).filter((v): v is number => typeof v === "number");
};
const moneyIn = (a: Node[]): Partial<Node> => { const m = a.find((n) => n.t === "currency"); return m ? { t: "currency", cur: m.cur } : {}; };
function extreme(name: "min" | "max") {
  return (a: Node[], at: number): Node => {
    const sign = name === "min" ? 1 : -1;
    if (a.some((n) => isDate(n.t))) {
      const t = a.every((n) => n.t === "date" || n.t === "none") ? "date" : "timestamp";
      for (const n of a) if (!isDate(n.t) && n.t !== "none") fail(`${said(n)} is ${KIND[n.t]}, and the others are dates.`, n.at);
      const parts = a.map((n) => n.ev);
      const ms = (v: string, e: Env) => (isDay(v) ? dayStart(v, e.ctx.tz).getTime() : Date.parse(v));
      return node(t, at, (e) => {
        let best: string | null = null;
        for (const v of parts.flatMap((p) => flat(p(e))) as string[]) if (best === null || sign * (ms(v, e) - ms(best, e)) < 0) best = v;
        return best && t === "timestamp" && isDay(best) ? dayStart(best, e.ctx.tz).toISOString() : best;
      });
    }
    const ns = numbersOf(a, name);
    return node("number", at, (e) => { const v = ns(e); return v.length ? v.reduce((x, y) => (sign * (y - x) < 0 ? y : x)) : null; }, moneyIn(a));
  };
}
const rounder = (f: (n: number) => number) => (a: Node[], at: number): Node => {
  const x = asNumber(a[0], "here"), p = a[1] ? asNumber(a[1], "here") : null;
  return node("number", at, (e) => {
    const n = x(e), d = p ? p(e) ?? 0 : 0;
    if (n === null) return null;
    const k = 10 ** Math.max(-12, Math.min(12, Math.trunc(d)));
    return clean(f(Number((n * k).toPrecision(14))) / k);
  }, moneyIn([a[0]]));
};
const textFn = (f: (s: string) => string) => (a: Node[], at: number): Node => { const s = asText(a[0]); return node("text", at, (e) => f(s(e)) || null); };
const datePart = (f: (day: string) => number) => (a: Node[], at: number): Node => { const d = asDay(a[0]); return node("number", at, (e) => { const v = d(e); return v ? f(v) : null; }); };
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
function dateWords(day: string, time: string, pattern: string): string {
  const y = day.slice(0, 4), m = +day.slice(5, 7), d = +day.slice(8), h = +time.slice(0, 2), mi = time.slice(3, 5), h12 = h % 12 || 12, z = (n: number) => String(n).padStart(2, "0");
  const map: Record<string, string> = { YYYY: y, YY: y.slice(2), MMMM: MONTHS[m - 1], MMM: MONTHS[m - 1].slice(0, 3), MM: z(m), M: String(m), dddd: DAYS[weekday(day)], ddd: DAYS[weekday(day)].slice(0, 3), DD: z(d), D: String(d), HH: z(h), H: String(h), hh: z(h12), h: String(h12), mm: mi, a: h < 12 ? "am" : "pm", A: h < 12 ? "AM" : "PM", Q: String(Math.floor((m - 1) / 3) + 1) };
  return pattern.replace(/\[([^\]]*)\]|YYYY|YY|MMMM|MMM|MM|M|dddd|ddd|DD|D|HH|H|hh|h|mm|\ba\b|\bA\b|Q/g, (t, raw) => (raw !== undefined ? raw : map[t] ?? t));
}
const monthsBetween = (a: string, b: string): number => {
  let n = (+b.slice(0, 4) - +a.slice(0, 4)) * 12 + (+b.slice(5, 7) - +a.slice(5, 7));
  if (n > 0 && shiftDay(a, n, "month") > b) n--;
  if (n < 0 && shiftDay(a, n, "month") < b) n++;
  return n;
};
function between(a: Node, b: Node, unit: Node | undefined, at: number): Node {
  const u = unitArg(unit, "day"), d1 = asDay(a), d2 = asDay(b), m1 = asMoment(a), m2 = asMoment(b);
  return node("number", at, (e) => {
    const k = u.get(e);
    if (k === "minute" || k === "hour") { const p = m1(e), q = m2(e); return p === null || q === null ? null : Math.trunc((q - p) / (k === "hour" ? 3_600_000 : 60_000)); }
    const p = d1(e), q = d2(e);
    if (!p || !q) return null;
    if (k === "day") return dayNumber(q) - dayNumber(p);
    if (k === "week") return Math.trunc((dayNumber(q) - dayNumber(p)) / 7);
    return Math.trunc(monthsBetween(p, q) / (k === "quarter" ? 3 : k === "year" ? 12 : 1));
  });
}
const TODAY = (at: number): Node => node("date", at, (e) => localDay(e.ctx.now, e.ctx.tz));
/** results that may differ in kind: one shared kind for all of them */
function shared(ns: Node[]): { t: T; evs: Ev[]; cur?: string } {
  const t = ns.reduce<T>((k, n) => unify(k, n.list && !isNum(n.t) ? "text" : n.t), "none");
  return { t, evs: ns.map((n) => as(n, t)), cur: ns.find((n) => n.cur)?.cur };
}
/** the options a status argument names, checked against the attribute while typing */
function stageArgs(name: string, a: Node[]): { attr: Attribute; ids: string[]; via: Attribute[] } {
  const r = a[0].ref;
  if (!r?.attr || (r.attr.type !== "status" && r.attr.type !== "select")) fail(`${name}() starts with a stage, like ${name}({stage}${a.length > 1 ? ", \"Won\"" : ""}).`, a[0].at);
  const attr = r!.attr!, ids: string[] = [];
  for (const n of a.slice(1)) {
    if (n.lit === undefined) fail("Write the stage’s name in quotes.", n.at);
    const o = (attr.config.options ?? []).find((x) => fold(x.title).trim() === fold(n.lit!).trim() || x.id === n.lit);
    if (!o) fail(`“${n.lit}” isn’t one of the options for ${attr.title}.${near(n.lit!, (attr.config.options ?? []).map((x) => x.title), (s) => ` Did you mean “${s}”?`)}`, n.at);
    ids.push(o!.id);
  }
  return { attr, ids, via: r!.via };
}
const through = (row: Row, via: Attribute[], ctx: EvalCtx): Row[] => {
  let at: Row[] = [row];
  for (const v of via) {
    const next: Row[] = [];
    for (const r of at) { const ids = (v.listId ? r.entry?.values : r.record.values)?.[v.id]; if (Array.isArray(ids)) for (const id of ids) { const rec = ctx.record(id); if (rec) next.push({ record: rec, entry: null }); } }
    at = next;
  }
  return at;
};

const FUNCTIONS: Fn[] = [
  // logic
  { name: "if", group: "Logic", signature: "if(condition, then, otherwise)", description: "One result when the condition holds, another when it doesn’t. Leave out the last for empty.", example: "if({value} > 10000, \"Large\", \"Small\")", min: 2, max: 3, make: (a, at) => {
    const s = shared(a.slice(1)), c = a[0].ev, [yes, no] = s.evs;
    return node(s.t, at, (e) => (truthy(c(e)) ? yes(e) : no ? no(e) : null), { cur: s.cur });
  } },
  { name: "ifs", group: "Logic", signature: "ifs(condition, result, condition, result, …, otherwise)", description: "The result beside the first condition that holds.", example: "ifs({value} > 50000, \"A\", {value} > 10000, \"B\", \"C\")", min: 2, max: 60, make: (a, at) => {
    const odd = a.length % 2, res = a.filter((_, i) => (i % 2 === 1) || (odd && i === a.length - 1)), s = shared(res), cs = a.filter((_, i) => i % 2 === 0 && !(odd && i === a.length - 1)).map((n) => n.ev);
    return node(s.t, at, (e) => { for (let i = 0; i < cs.length; i++) if (truthy(cs[i](e))) return s.evs[i](e); return odd ? s.evs[cs.length](e) : null; }, { cur: s.cur });
  } },
  { name: "switch", group: "Logic", signature: "switch(value, match, result, …, otherwise)", description: "The result beside the first match for the value.", example: "switch({stage}, \"Lead\", 10%, \"In progress\", 50%, \"Won\", 100%, 0)", min: 3, max: 60, make: (a, at) => {
    const rest = a.slice(1), odd = rest.length % 2, res = rest.filter((_, i) => (i % 2 === 1) || (odd && i === rest.length - 1)), s = shared(res);
    const ms = rest.filter((_, i) => i % 2 === 0 && !(odd && i === rest.length - 1)).map((n) => compare("=", a[0], n, n.at).ev);
    return node(s.t, at, (e) => { for (let i = 0; i < ms.length; i++) if (ms[i](e)) return s.evs[i](e); return odd ? s.evs[ms.length](e) : null; }, { cur: s.cur });
  } },
  { name: "and", group: "Logic", signature: "and(a, b, …)", description: "True when every condition holds. You can also write a and b.", example: "{value} > 1000 and {owner} = \"Ana Silva\"", min: 1, max: 60, make: (a, at) => { const evs = a.map((n) => n.ev); return node("checkbox", at, (e) => evs.every((f) => truthy(f(e)))); } },
  { name: "or", group: "Logic", signature: "or(a, b, …)", description: "True when any condition holds. You can also write a or b.", example: "{stage} = \"Won\" or {stage} = \"Lost\"", min: 1, max: 60, make: (a, at) => { const evs = a.map((n) => n.ev); return node("checkbox", at, (e) => evs.some((f) => truthy(f(e)))); } },
  { name: "not", group: "Logic", signature: "not(condition)", description: "Turns true into false and false into true.", example: "not {vip}", min: 1, max: 1, make: (a, at) => { const f = a[0].ev; return node("checkbox", at, (e) => !truthy(f(e))); } },
  { name: "isEmpty", also: ["empty", "isblank", "blank"], group: "Logic", signature: "isEmpty(value)", description: "True when there’s nothing there.", example: "if(isEmpty({close_date}), \"No date\", \"Dated\")", min: 1, max: 1, make: (a, at) => { const f = a[0].ev; return node("checkbox", at, (e) => flat(f(e)).length === 0); } },
  { name: "coalesce", also: ["ifempty", "default"], group: "Logic", signature: "coalesce(a, b, …)", description: "The first that isn’t empty. You can also write a ?? b.", example: "{value} ?? 0", min: 1, max: 60, make: (a, at) => coalesce(a, at) },
  // numbers
  { name: "sum", group: "Numbers", signature: "sum(a, b, …)", description: "Adds up, skipping empties. Works on linked records too.", example: "sum({associated_deals.value})", min: 1, max: 60, make: (a, at) => { const ns = numbersOf(a, "sum"); return node("number", at, (e) => clean(ns(e).reduce((x, y) => x + y, 0)), moneyIn(a)); } },
  { name: "avg", also: ["average", "mean"], group: "Numbers", signature: "avg(a, b, …)", description: "The average, skipping empties.", example: "avg({associated_deals.value})", min: 1, max: 60, make: (a, at) => { const ns = numbersOf(a, "avg"); return node("number", at, (e) => { const v = ns(e); return v.length ? clean(v.reduce((x, y) => x + y, 0) / v.length) : null; }, moneyIn(a)); } },
  { name: "min", group: "Numbers", signature: "min(a, b, …)", description: "The smallest number, or the earliest date.", example: "min({value}, 5000)", min: 1, max: 60, make: extreme("min") },
  { name: "max", group: "Numbers", signature: "max(a, b, …)", description: "The largest number, or the latest date.", example: "max({value} - 1000, 0)", min: 1, max: 60, make: extreme("max") },
  { name: "round", group: "Numbers", signature: "round(number, places)", description: "Rounds to a number of decimal places (none unless you say). Halves round away from zero.", example: "round({value} / 12, 2)", min: 1, max: 2, make: rounder((n) => Math.sign(n) * Math.round(Math.abs(n))) },
  { name: "floor", also: ["rounddown", "int"], group: "Numbers", signature: "floor(number, places)", description: "Rounds down.", example: "floor({value} / 1000)", min: 1, max: 2, make: rounder(Math.floor) },
  { name: "ceil", also: ["ceiling", "roundup"], group: "Numbers", signature: "ceil(number, places)", description: "Rounds up.", example: "ceil({seats} / 10)", min: 1, max: 2, make: rounder(Math.ceil) },
  { name: "abs", group: "Numbers", signature: "abs(number)", description: "The number without its minus sign.", example: "abs({change})", min: 1, max: 1, make: (a, at) => { const x = asNumber(a[0], "here"); return node("number", at, (e) => { const n = x(e); return n === null ? null : Math.abs(n); }, moneyIn(a)); } },
  { name: "mod", group: "Numbers", signature: "mod(number, by)", description: "What’s left over after dividing.", example: "mod({seats}, 10)", min: 2, max: 2, make: (a, at) => { const x = asNumber(a[0], "here"), y = asNumber(a[1], "here"); return node("number", at, (e) => { const n = x(e), d = y(e); return n === null || !d ? null : clean(n - d * Math.floor(n / d)); }); } },
  { name: "power", also: ["pow"], group: "Numbers", signature: "power(number, exponent)", description: "Raises to a power. You can also write a ^ b.", example: "{value} * 1.05 ^ 3", min: 2, max: 2, make: (a, at) => arithmetic("^", a[0], a[1], at) },
  { name: "sqrt", group: "Numbers", signature: "sqrt(number)", description: "The square root.", example: "sqrt({area})", min: 1, max: 1, make: (a, at) => { const x = asNumber(a[0], "here"); return node("number", at, (e) => { const n = x(e); return n === null ? null : clean(Math.sqrt(n)); }); } },
  { name: "number", also: ["value"], group: "Numbers", signature: "number(text)", description: "Reads a number from text, like “£1,200” or “1.2m”.", example: "number({budget_note})", min: 1, max: 1, make: (a, at) => { const n = a[0], s = asText(n); return n.t === "text" || n.t === "none" ? node("number", at, (e) => { const p = parseNumber(s(e)); return !p ? null : p.percent ? clean(p.n / 100) : p.n; }) : node("number", at, asNumber(n, "here")); } },
  // text
  { name: "concat", also: ["concatenate"], group: "Text", signature: "concat(a, b, …)", description: "Joins text. You can also write a & b.", example: "{name} & \" (\" & {stage} & \")\"", min: 1, max: 60, make: (a, at) => { const ss = a.map((n) => asText(n)); return node("text", at, (e) => ss.map((s) => s(e)).join("") || null); } },
  { name: "upper", group: "Text", signature: "upper(text)", description: "In capitals.", example: "upper({name})", min: 1, max: 1, make: textFn((s) => s.toUpperCase()) },
  { name: "lower", group: "Text", signature: "lower(text)", description: "In small letters.", example: "lower({name})", min: 1, max: 1, make: textFn((s) => s.toLowerCase()) },
  { name: "proper", also: ["title", "capitalize", "capitalise"], group: "Text", signature: "proper(text)", description: "A capital at the start of each word.", example: "proper({city})", min: 1, max: 1, make: textFn((s) => s.toLowerCase().replace(/(^|[\s\-(])(\p{L})/gu, (_, a, b) => a + b.toUpperCase())) },
  { name: "trim", group: "Text", signature: "trim(text)", description: "Takes off spaces at the ends and doubles in between.", example: "trim({name})", min: 1, max: 1, make: textFn((s) => s.replace(/\s+/g, " ").trim()) },
  { name: "length", also: ["len"], group: "Text", signature: "length(text)", description: "How many characters.", example: "length({description})", min: 1, max: 1, make: (a, at) => { const s = asText(a[0]); return node("number", at, (e) => [...s(e)].length); } },
  { name: "left", group: "Text", signature: "left(text, n)", description: "The first characters.", example: "left({name}, 3)", min: 1, max: 2, make: (a, at) => { const s = asText(a[0]), n = a[1] ? asNumber(a[1], "here") : null; return node("text", at, (e) => [...s(e)].slice(0, Math.max(0, n ? n(e) ?? 0 : 1)).join("") || null); } },
  { name: "right", group: "Text", signature: "right(text, n)", description: "The last characters.", example: "right({postcode}, 3)", min: 1, max: 2, make: (a, at) => { const s = asText(a[0]), n = a[1] ? asNumber(a[1], "here") : null; return node("text", at, (e) => { const c = [...s(e)], k = Math.max(0, n ? n(e) ?? 0 : 1); return (k ? c.slice(-k) : []).join("") || null; }); } },
  { name: "mid", also: ["substring"], group: "Text", signature: "mid(text, start, n)", description: "Characters from the middle. The first is 1.", example: "mid({code}, 3, 4)", min: 2, max: 3, make: (a, at) => { const s = asText(a[0]), f = asNumber(a[1], "here"), n = a[2] ? asNumber(a[2], "here") : null; return node("text", at, (e) => { const i = Math.max(0, (f(e) ?? 1) - 1); return [...s(e)].slice(i, n ? i + Math.max(0, n(e) ?? 0) : undefined).join("") || null; }); } },
  { name: "replace", also: ["substitute"], group: "Text", signature: "replace(text, find, with)", description: "Swaps every match for something else.", example: "replace({name}, \"Ltd\", \"\")", min: 2, max: 3, make: (a, at) => { const s = asText(a[0]), f = asText(a[1]), w = a[2] ? asText(a[2]) : () => ""; return node("text", at, (e) => { const x = f(e); return (x ? s(e).split(x).join(w(e)).slice(0, 20_000) : s(e)) || null; }); } },
  { name: "split", group: "Text", signature: "split(text, separator, n)", description: "The nth piece of text cut at a separator. -1 is the last.", example: "split({email}, \"@\", 2)", min: 3, max: 3, make: (a, at) => { const s = asText(a[0]), sep = asText(a[1]), n = asNumber(a[2], "here"); return node("text", at, (e) => { const x = sep(e), p = x ? s(e).split(x) : [s(e)], i = n(e) ?? 1; return (i < 0 ? p[p.length + i] : p[i - 1])?.trim() || null; }); } },
  { name: "contains", also: ["includes"], group: "Text", signature: "contains(text, find)", description: "True when the text, or any of several values, has this in it.", example: "contains({categories}, \"Retail\")", min: 2, max: 2, make: (a, at) => { const h = a[0], f = asText(a[1]); return node("checkbox", at, (e) => { const w = fold(f(e)).trim(); return !!w && flat(h.ev(e)).some((v) => fold(words(v, h.t, e.ctx)).includes(w)); }); } },
  { name: "startsWith", group: "Text", signature: "startsWith(text, start)", description: "True when the text begins with this.", example: "startsWith({phone}, \"+44\")", min: 2, max: 2, make: (a, at) => { const h = a[0], f = asText(a[1]); return node("checkbox", at, (e) => { const w = fold(f(e)); return !!w && flat(h.ev(e)).some((v) => fold(words(v, h.t, e.ctx)).startsWith(w)); }); } },
  { name: "endsWith", group: "Text", signature: "endsWith(text, end)", description: "True when the text ends with this.", example: "endsWith({email}, \".ac.uk\")", min: 2, max: 2, make: (a, at) => { const h = a[0], f = asText(a[1]); return node("checkbox", at, (e) => { const w = fold(f(e)); return !!w && flat(h.ev(e)).some((v) => fold(words(v, h.t, e.ctx)).endsWith(w)); }); } },
  { name: "text", also: ["totext"], group: "Text", signature: "text(value)", description: "Writes a number, amount or date as it shows on screen.", example: "\"Worth \" & text({value})", min: 1, max: 1, make: (a, at) => { const s = asText(a[0], true); return node("text", at, (e) => s(e) || null); } },
  // dates
  { name: "today", group: "Dates", signature: "today()", description: "Today’s date.", example: "{close_date} < today()", min: 0, max: 0, make: (_, at) => TODAY(at) },
  { name: "now", group: "Dates", signature: "now()", description: "The date and time now.", example: "now() - {$created_at}", min: 0, max: 0, make: (_, at) => node("timestamp", at, (e) => e.ctx.now.toISOString()) },
  { name: "date", group: "Dates", signature: "date(year, month, day)", description: "A date from its parts, or from text.", example: "date(2026, 4, 3)", min: 1, max: 3, make: (a, at) => {
    if (a.length === 1) { const d = asDay(a[0]); return node("date", at, d); }
    const [y, m, d] = [asNumber(a[0], "here"), asNumber(a[1], "here"), a[2] ? asNumber(a[2], "here") : () => 1];
    return node("date", at, (e) => { const p = [y(e), m(e), d(e)]; if (p.some((x) => x === null)) return null; const t = Date.UTC(p[0]!, p[1]! - 1, p[2]!), s = Number.isFinite(t) ? new Date(t).toISOString() : ""; return /^\d{4}-/.test(s) ? s.slice(0, 10) : null; });
  } },
  { name: "dateAdd", group: "Dates", signature: "dateAdd(date, n, \"days\")", description: `Moves a date by ${UNITS}. Use a minus to go back.`, example: "dateAdd({close_date}, 2, \"weeks\")", min: 2, max: 3, make: (a, at) => {
    const u = unitArg(a[2], "day"), n = asNumber(a[1], "here"), fine = u.fixed === "hour" || u.fixed === "minute", t: T = a[0].t === "timestamp" || fine ? "timestamp" : "date";
    const day = asDay(a[0]), ms = asMoment(a[0]);
    return node(t, at, (e) => { const k = n(e); if (k === null) return null; if (t === "date") { const d = day(e); return d ? addTime(d, k, u.get(e), e.ctx.tz) : null; } const m = ms(e); return m === null ? null : addTime(new Date(m).toISOString(), k, u.get(e), e.ctx.tz); });
  } },
  { name: "dateDiff", also: ["datebetween"], group: "Dates", signature: "dateDiff(from, to, \"days\")", description: `Whole ${UNITS.replace(/"/g, "").replace(" or ", " or ")} from one date to another. Minus when the second is earlier.`, example: "dateDiff({$created_at}, {close_date}, \"weeks\")", min: 2, max: 3, make: (a, at) => between(a[0], a[1], a[2], at) },
  { name: "daysUntil", group: "Dates", signature: "daysUntil(date)", description: "Days from today to a date. Minus once it’s past.", example: "daysUntil({close_date})", min: 1, max: 1, make: (a, at) => between(TODAY(at), a[0], undefined, at) },
  { name: "daysSince", group: "Dates", signature: "daysSince(date)", description: "Days from a date to today.", example: "daysSince({last_interaction})", min: 1, max: 1, make: (a, at) => between(a[0], TODAY(at), undefined, at) },
  { name: "workdays", also: ["networkdays"], group: "Dates", signature: "workdays(from, to)", description: "Weekdays from one date to another, counting both.", example: "workdays(today(), {close_date})", min: 2, max: 2, make: (a, at) => { const x = asDay(a[0]), y = asDay(a[1]); return node("number", at, (e) => { const p = x(e), q = y(e); if (!p || !q) return null; const [lo, hi, s] = p <= q ? [p, q, 1] : [q, p, -1], n = dayNumber(hi) - dayNumber(lo) + 1, w = Math.floor(n / 7); let c = w * 5; for (let i = w * 7; i < n; i++) if (weekday(addDays(lo, i)) < 5) c++; return s * c || 0; }); } },
  { name: "year", group: "Dates", signature: "year(date)", description: "The year.", example: "year({close_date})", min: 1, max: 1, make: datePart((d) => +d.slice(0, 4)) },
  { name: "quarter", group: "Dates", signature: "quarter(date)", description: "The quarter, 1 to 4.", example: "\"Q\" & quarter({close_date})", min: 1, max: 1, make: datePart((d) => Math.floor((+d.slice(5, 7) - 1) / 3) + 1) },
  { name: "month", group: "Dates", signature: "month(date)", description: "The month, 1 to 12.", example: "month({close_date})", min: 1, max: 1, make: datePart((d) => +d.slice(5, 7)) },
  { name: "day", group: "Dates", signature: "day(date)", description: "The day of the month.", example: "day({close_date})", min: 1, max: 1, make: datePart((d) => +d.slice(8, 10)) },
  { name: "weekday", group: "Dates", signature: "weekday(date)", description: "The day of the week: Monday is 1, Sunday is 7.", example: "weekday({close_date}) > 5", min: 1, max: 1, make: datePart((d) => weekday(d) + 1) },
  { name: "hour", group: "Dates", signature: "hour(time)", description: "The hour, 0 to 23.", example: "hour({$created_at})", min: 1, max: 1, make: (a, at) => { const m = asMoment(a[0]); return node("number", at, (e) => { const t = m(e); return t === null ? null : +localTime(t, e.ctx.tz).slice(0, 2); }); } },
  { name: "startOf", group: "Dates", signature: "startOf(date, \"month\")", description: "The first day of the date’s week, month, quarter or year.", example: "startOf({close_date}, \"quarter\")", min: 2, max: 2, make: (a, at) => { const d = asDay(a[0]), u = unitArg(a[1], "month"); return node("date", at, (e) => { const v = d(e), k = u.get(e); return !v ? null : k === "hour" || k === "minute" ? v : startOfBucket(v, k as Bucket); }); } },
  { name: "endOf", group: "Dates", signature: "endOf(date, \"month\")", description: "The last day of the date’s week, month, quarter or year.", example: "endOf(today(), \"month\")", min: 2, max: 2, make: (a, at) => { const d = asDay(a[0]), u = unitArg(a[1], "month"); return node("date", at, (e) => { const v = d(e), k = u.get(e); return !v ? null : k === "hour" || k === "minute" ? v : addDays(shiftDay(startOfBucket(v, k as Bucket), 1, k as Bucket), -1); }); } },
  { name: "formatDate", group: "Dates", signature: "formatDate(date, \"D MMM YYYY\")", description: "Writes a date your way. YYYY, MMMM, MMM, MM, dddd, ddd, DD, D, HH, h, mm, a, Q; words go in [brackets].", example: "formatDate({close_date}, \"MMM YYYY\")", min: 1, max: 2, make: (a, at) => { const d = asDay(a[0]), m = asMoment(a[0]), p = a[1] ? asText(a[1]) : () => "D MMM YYYY"; return node("text", at, (e) => { const v = d(e), t = m(e); return v && t !== null ? dateWords(v, localTime(t, e.ctx.tz), p(e)) || null : null; }); } },
  // lists
  { name: "count", group: "Lists", signature: "count(values)", description: "How many values there are, like linked records.", example: "count({associated_deals})", min: 1, max: 60, make: (a, at) => { const evs = a.map((n) => n.ev); return node("number", at, (e) => evs.reduce((n, f) => { const v = f(e); return n + (Array.isArray(v) ? v.filter((x) => x !== null).length : v === null || v === "" ? 0 : 1); }, 0)); } },
  { name: "first", group: "Lists", signature: "first(values)", description: "The first of several values.", example: "first({email_addresses})", min: 1, max: 1, make: (a, at) => { const f = a[0].ev; return node(a[0].t, at, (e) => flat(f(e))[0] ?? null, { cur: a[0].cur }); } },
  { name: "last", group: "Lists", signature: "last(values)", description: "The last of several values.", example: "last({email_addresses})", min: 1, max: 1, make: (a, at) => { const f = a[0].ev; return node(a[0].t, at, (e) => { const v = flat(f(e)); return v[v.length - 1] ?? null; }, { cur: a[0].cur }); } },
  { name: "join", group: "Lists", signature: "join(values, separator)", description: "Several values as one piece of text.", example: "join({categories}, \" / \")", min: 1, max: 2, make: (a, at) => { const h = a[0], s = a[1] ? asText(a[1]) : () => ", "; return node("text", at, (e) => flat(h.ev(e)).map((v) => words(v, h.t, e.ctx, true, h.cur)).filter(Boolean).join(s(e)) || null); } },
  // CRM
  { name: "timeSpentIn", group: "CRM", signature: "timeSpentIn({stage}, \"Won\")", description: "Days spent in a stage in all, including now if it’s there. Name several stages to add them up.", example: "timeSpentIn({stage}, \"In progress\")", min: 2, max: 20, make: (a, at) => {
    const { attr, ids, via } = stageArgs("timeSpentIn", a);
    return node("number", at, (e) => {
      const r = through(e.row, via, e.ctx)[0];
      if (!r) return null;
      const known = e.ctx.stageTime?.(r, attr.id, ids);
      if (typeof known === "number") return Math.round((known / 86_400_000) * 10) / 10;
      // without the history, only the stage it's in now can be timed
      const v = (attr.listId ? r.entry?.values : r.record.values)?.[attr.id];
      if (typeof v !== "string" || !ids.includes(v)) return null;
      const since = Date.parse(e.ctx.stageSince?.(r, attr.id) ?? (attr.listId ? r.entry?.createdAt : r.record.createdAt) ?? "");
      return since === since ? Math.max(0, Math.round(((e.ctx.now.getTime() - since) / 86_400_000) * 10) / 10) : null;
    });
  } },
  { name: "stageSince", group: "CRM", signature: "stageSince({stage})", description: "When the record reached the stage it’s in now.", example: "daysSince(stageSince({stage}))", min: 1, max: 1, make: (a, at) => { const { attr, via } = stageArgs("stageSince", a); return node("timestamp", at, (e) => { const r = through(e.row, via, e.ctx)[0]; if (!r || !(attr.listId ? r.entry?.values : r.record.values)?.[attr.id]) return null; return e.ctx.stageSince?.(r, attr.id) ?? (attr.listId ? r.entry?.createdAt : r.record.createdAt) ?? null; }); } },
  { name: "me", also: ["currentuser"], group: "CRM", signature: "me()", description: "The name of whoever is looking.", example: "if({owner} = me(), \"Mine\", \"\")", min: 0, max: 0, make: (_, at) => node("text", at, (e) => (e.ctx.me ? e.ctx.memberName(e.ctx.me) ?? null : null)) },
];
function coalesce(a: Node[], at: number): Node {
  if (a.length > 1 && a[0].list && a.every((n) => n.list || n.t === "none")) { const evs = a.map((n) => n.ev); return node(a[0].t, at, (e) => { for (const f of evs) { const v = f(e); if (flat(v).length) return v; } return null; }, { list: true, cur: a[0].cur }); }
  const s = shared(a);
  return node(s.t, at, (e) => { for (const f of s.evs) { const v = f(e); if (v !== null && v !== "") return v; } return null; }, { cur: s.cur });
}
const byName = new Map<string, Fn>();
for (const f of FUNCTIONS) { byName.set(f.name.toLowerCase(), f); for (const n of f.also ?? []) byName.set(n, f); }
/** Every function, for the editor's list and its hints. */
export const FORMULA_DOCS: FormulaDoc[] = FUNCTIONS.map(({ name, signature, description, example, group }) => ({ name, signature, description, example, group }));

// ---------- suggestions ----------
function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) { const next = [i]; for (let j = 1; j <= b.length; j++) next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); row = next; }
  return row[b.length];
}
function near(s: string, among: string[], say: (hit: string) => string): string {
  const k = fold(s);
  let best = "", d = Math.max(2, Math.floor(k.length / 3)) + 1;
  for (const c of among) { const f = fold(c), n = f.startsWith(k) && k.length > 2 ? 1 : distance(k, f); if (n < d) { d = n; best = c; } }
  return best ? say(best) : "";
}

// ---------- attributes ----------
const BUILT_IN: Record<string, { t: T; ev: Ev }> = {
  $name: { t: "text", ev: (e) => e.row.record.name || null },
  $created_at: { t: "timestamp", ev: (e) => e.row.record.createdAt || null },
  $updated_at: { t: "timestamp", ev: (e) => e.row.record.updatedAt || null },
  $created_by: { t: "text", ev: (e) => (e.row.record.createdBy ? e.ctx.memberName(e.row.record.createdBy) ?? null : null) },
  $record_id: { t: "text", ev: (e) => e.row.record.id },
  $next_task: { t: "text", ev: (e) => e.ctx.nextTask?.(e.row.record.id) || null },
  $entry_created_at: { t: "timestamp", ev: (e) => e.row.entry?.createdAt || null },
  $entry_created_by: { t: "text", ev: (e) => (e.row.entry?.createdBy ? e.ctx.memberName(e.row.entry.createdBy) ?? null : null) },
};
/** What an attribute is inside a formula: options and people by name, links by the record's name. */
function readAttribute(attr: Attribute): { t: T; list: boolean; cur?: string; ev: Ev } {
  const id = attr.id, raw = attr.listId ? (e: Env) => e.row.entry?.values[id] ?? null : (e: Env) => e.row.record.values[id] ?? null;
  const many = (t: T, one: (s: string, ctx: EvalCtx) => string | null) => (attr.multi && attr.type !== "status"
    ? { t, list: true, ev: (e: Env): RV => { const v = raw(e); return Array.isArray(v) ? v.map((s) => one(s, e.ctx) ?? "") : typeof v === "string" ? [one(v, e.ctx) ?? ""] : null; } }
    : { t, list: false, ev: (e: Env): RV => { const v = raw(e), s = Array.isArray(v) ? v[0] : v; return typeof s === "string" ? one(s, e.ctx) || null : null; } });
  switch (attr.type) {
    case "number": case "rating": case "currency": return { t: attr.type === "currency" ? "currency" : "number", list: false, cur: attr.type === "currency" ? attr.config.currency : undefined, ev: (e) => { const v = raw(e); return typeof v === "number" ? v : null; } };
    case "checkbox": return { t: "checkbox", list: false, ev: (e) => raw(e) === true };
    case "date": case "timestamp": return { t: attr.type, list: false, ev: (e) => { const v = raw(e); return typeof v === "string" ? v : null; } };
    case "select": case "status": { const titles = new Map((attr.config.options ?? []).map((o) => [o.id, o.title])); return many("text", (s) => titles.get(s) ?? null); }
    case "user": return many("text", (s, c) => c.memberName(s) ?? null);
    case "record": return many("text", (s, c) => c.record(s)?.name ?? null);
    case "name": return { t: "text", list: false, ev: (e) => { const v = raw(e) as NameValue | null; return v?.full || null; } };
    case "location": return { t: "text", list: false, ev: (e) => { const v = raw(e) as LocationValue | null; return v && typeof v === "object" ? formatLocation(v) || null : null; } };
    case "interaction": { const k = attr.config.comms ?? "last"; return { t: "timestamp", list: false, ev: (e) => (e.row.record.comms?.[k] as CommsPoint | undefined)?.at ?? null }; }
    case "strength": return attr.config.comms === "strongest" ? { t: "text", list: false, ev: (e) => { const u = e.row.record.comms?.strongest; return u ? e.ctx.memberName(u) ?? null : null; } } : { t: "number", list: false, ev: (e) => e.row.record.comms?.strength ?? null };
  }
  return many("text", (s) => s);
}

interface Maker { attrs: Map<Id, Attribute>; scope: Scope; compiled(attr: Attribute, objectId: Id | null, stack: Id[]): Compiled; objectScope(id: Id): Scope; stack: Id[]; self?: string }
function reference(name: string, at: number, m: Maker): { node: Node; depth: number } {
  const path = name.split(/\s*(?:\.|›)\s*/);
  let scope = m.scope, via: Attribute[] = [], objectId: Id | null = null;
  for (let i = 0; i < path.length - 1; i++) {
    const a = scope.find(path[i]);
    if (!a) return fail(unknown(path[i], scope), at);
    if (a.type !== "record") fail(`{${path[i]}} doesn’t link to records, so it can’t be followed to {${path[i + 1]}}.`, at);
    const targets = a.config.objects ?? [];
    if (!targets.length) fail(`{${path[i]}} can link to anything, so it can’t be followed.`, at);
    objectId = targets.find((o) => m.objectScope(o).find(path[i + 1])) ?? targets[0];
    scope = m.objectScope(objectId); via = [...via, a];
  }
  const last = path[path.length - 1], attr = scope.find(last), key = last.toLowerCase(), builtin = BUILT_IN[key] ?? (attr ? undefined : BUILT_IN[`$${key}`]);
  if (!attr && !builtin) return fail(unknown(last, scope), at);
  let piece: { t: T; list: boolean; cur?: string; ev: Ev }, depth = 0;
  if (attr?.type === "formula") {
    if (attr.id === m.stack[0] || attr.id === m.self || attr.slug === m.self) fail(m.stack.length > 1 ? `{${last}} comes back round to this formula.` : "A formula can’t use itself.", at);
    if (m.stack.includes(attr.id)) fail(`{${last}} goes round in a circle.`, at);
    let c: Compiled;
    try { c = m.compiled(attr, objectId, m.stack); } catch (err) { if (!(err instanceof FormulaError)) throw err; return fail(/circle|comes back round|use itself|deep/.test(err.message) ? err.message : `{${last}} has a mistake of its own: ${err.message}`, at); }
    depth = c.depth;
    const out = attr.config.output, n = c.node;
    piece = { t: out && n.t !== out ? out : n.t, list: false, cur: attr.config.currency ?? n.cur, ev: (e) => finish(n, out, e) as RV };
  } else piece = attr ? readAttribute(attr) : { ...builtin!, list: false };
  if (!via.length) return { node: { ...piece, at, ref: { name, attr: attr ?? null, via } }, depth };
  const path2 = via, many = via.some((v) => v.multi), inner = piece.ev;
  const ev: Ev = many || piece.list
    ? (e) => { const out: RV[] = []; for (const r of through(e.row, path2, e.ctx)) for (const v of flat(inner({ row: r, ctx: e.ctx }))) out.push(v); return out; }
    : (e) => { const r = through(e.row, path2, e.ctx)[0]; return r ? inner({ row: r, ctx: e.ctx }) : null; };
  return { node: { ...piece, list: many || piece.list, ev, at, ref: { name, attr: attr ?? null, via } }, depth };
}
const unknown = (slug: string, scope: Scope): string => `There’s no attribute called {${slug}}.${near(slug, scope.all.filter((a) => !a.archived).map((a) => a.slug), (s) => ` Did you mean {${s}}?`)}`;

// ---------- parser ----------
function parse(src: string, m: Maker): Compiled {
  if (src.length > 5000) fail("This formula is too long.", 5000);
  const toks = tokenize(src);
  let i = 0, depth = 0, nested = 0;
  const peek = () => toks[i], isOp = (v: string) => toks[i].k === "op" && toks[i].v === v;
  const expect = (v: string, message: string) => { if (!isOp(v)) fail(message, toks[i].at); i++; };
  const startsValue = (t: Tok) => t.k === "num" || t.k === "str" || t.k === "ref" || t.k === "id" || (t.k === "op" && t.v === "(");

  function or(): Node {
    if (++nested > 60) fail("This formula has too many brackets inside one another.", peek().at);
    let a = and();
    while (isOp("or")) { const at = toks[i++].at, b = and(), x = a.ev, y = b.ev; a = node("checkbox", at, (e) => truthy(x(e)) || truthy(y(e))); }
    nested--;
    return a;
  }
  function and(): Node {
    let a = no();
    while (isOp("and")) { const at = toks[i++].at, b = no(), x = a.ev, y = b.ev; a = node("checkbox", at, (e) => truthy(x(e)) && truthy(y(e))); }
    return a;
  }
  function no(): Node {
    if (!isOp("not")) return comparison();
    const at = toks[i++].at, f = no().ev;
    return node("checkbox", at, (e) => !truthy(f(e)));
  }
  function comparison(): Node {
    const a = joined(), t = peek();
    if (t.k !== "op" || !["=", "!=", "<", "<=", ">", ">="].includes(t.v)) return a;
    i++;
    const r = compare(t.v, a, joined(), t.at), n = peek();
    if (n.k === "op" && ["=", "!=", "<", "<=", ">", ">="].includes(n.v)) fail("Compare two things at a time, and join the comparisons with and.", n.at);
    return r;
  }
  function joined(): Node {
    let a = additive();
    while (isOp("&")) { const at = toks[i++].at, x = asText(a), y = asText(additive()); a = node("text", at, (e) => x(e) + y(e) || null); }
    return a;
  }
  function additive(): Node {
    let a = times();
    while (isOp("+") || isOp("-")) { const t = toks[i++]; a = arithmetic(t.v, a, times(), t.at); }
    return a;
  }
  function times(): Node {
    let a = minus();
    while (isOp("*") || isOp("/")) { const t = toks[i++]; a = arithmetic(t.v, a, minus(), t.at); }
    return a;
  }
  function minus(): Node {
    if (isOp("+")) { i++; return minus(); }
    if (!isOp("-")) return power();
    const at = toks[i++].at, n = minus(), x = asNumber(n, "with a minus");
    return node(n.t === "currency" ? "currency" : "number", at, (e) => { const v = x(e); return v === null ? null : -v || 0; }, { cur: n.cur });
  }
  function power(): Node {
    const a = percent();
    if (!isOp("^")) return a;
    const at = toks[i++].at;
    return arithmetic("^", a, minus(), at);
  }
  function percent(): Node {
    let a = fallback();
    while (isOp("%")) {
      const at = toks[i++].at;
      if (startsValue(peek())) fail("% makes a percentage, like 20%. For the remainder after dividing, use mod(a, b).", at);
      const x = asNumber(a, "with %");
      a = node("number", a.at, (e) => { const v = x(e); return v === null ? null : clean(v / 100); });
    }
    return a;
  }
  function fallback(): Node {
    let a = primary();
    while (isOp("??")) { const at = toks[i++].at; a = coalesce([a, isOp("-") ? minus() : primary()], at); }
    return a;
  }
  function primary(): Node {
    const t = toks[i++];
    switch (t.k) {
      case "num": { const v = Number(t.v); return node("number", t.at, () => v); }
      case "str": { const v = t.v || null; return node("text", t.at, () => v, { lit: t.v }); }
      case "ref": { const r = reference(t.v, t.at, m); depth = Math.max(depth, r.depth); return r.node; }
      case "end": return fail(i > 1 ? "The formula stops too soon: something is missing at the end." : "Write a formula first.", t.at);
      case "op": {
        if (t.v === "(") { const n = or(); expect(")", "This bracket isn’t closed."); return n; }
        if ((t.v === "and" || t.v === "or") && isOp("(")) return call(t);
        if (t.v === ")") return fail("There’s a ) with nothing before it.", t.at);
        return fail(`Something is missing before “${t.v}”.`, t.at);
      }
    }
    if (isOp("(")) return call(t);
    const low = t.v.toLowerCase();
    if (low === "true" || low === "false") { const v = low === "true"; return node("checkbox", t.at, () => v); }
    if (low === "null" || low === "empty" || low === "blank") return node("none", t.at, () => null);
    if (byName.has(low) && !m.scope.find(t.v)) return fail(`${byName.get(low)!.name} is a function, so it needs brackets: ${byName.get(low)!.signature}`, t.at);
    return fail(m.scope.find(t.v) || BUILT_IN[`$${low}`] ? `Put attributes in curly brackets: {${t.v}}` : `“${t.v}” isn’t an attribute or a function. Put attributes in {curly brackets} and text in "quotes".`, t.at);
  }
  function call(t: Tok): Node {
    i++;                                                   // the (
    const f = byName.get(t.v.toLowerCase()), args: Node[] = [];
    if (!f) fail(`There’s no function called ${t.v}().${near(t.v, FUNCTIONS.map((x) => x.name), (s) => ` Did you mean ${s}()?`)}`, t.at);
    if (!isOp(")")) for (;;) {
      if (isOp(",") || isOp(")")) fail("Something is missing here.", peek().at);
      args.push(or());
      if (!isOp(",")) break;
      i++;
    }
    expect(")", peek().k === "end" ? `${f!.name}( isn’t closed.` : `There’s a comma or a ) missing in ${f!.name}().`);
    if (args.length < f!.min || args.length > f!.max) fail(`${f!.name}() is written ${f!.signature}`, t.at);
    return f!.make(args, t.at);
  }

  const root = or();
  const rest = peek();
  if (rest.k !== "end") fail(rest.v === ")" ? "There’s one ) too many." : "There’s something missing between these two, like + or &.", rest.at);
  if (depth + 1 > MAX_DEPTH) fail(`Formulas can use other formulas up to ${MAX_DEPTH} deep, and this goes further.`, 0);
  return { node: root, depth: depth + 1 };
}

// ---------- the result ----------
/** a result as its output type is stored: text, a finite number, true or false, "YYYY-MM-DD" or an ISO time */
function finish(n: Node, output: FormulaOutput | undefined, e: Env): Value | null {
  let v = n.ev(e);
  const want: T = output ?? (n.t === "none" ? "text" : n.t);
  if (Array.isArray(v)) {
    if (isNum(want) && isNum(n.t)) v = clean(flat(v).reduce<number>((s, x) => s + (typeof x === "number" ? x : 0), 0));
    else if (want === "text") v = words(v, n.t, e.ctx, true, n.cur);
    else v = flat(v)[0] ?? null;
  }
  if (v === null || v === "") return want === "checkbox" ? false : null;
  switch (want) {
    case "text": return typeof v === "string" && n.t === "text" ? v.slice(0, 20_000) : words(v as RV, n.t, e.ctx, true, n.cur) || null;
    case "checkbox": return truthy(v as RV);
    case "number": case "currency": {
      if (typeof v === "number") return clean(v);
      if (typeof v === "boolean") return Number(v);
      const p = n.t === "text" ? parseNumber(String(v)) : null;
      return p ? (p.percent ? clean(p.n / 100) : p.n) : null;
    }
    case "date": case "timestamp": {
      if (typeof v !== "string") return null;
      let s: string | null = v;
      if (n.t === "text") { const w = parseWhen(v, e.ctx.now, e.ctx.tz); s = w ? w.at ?? w.date! : null; }
      if (!s) return null;
      if (want === "date") return localDay(s, e.ctx.tz) || null;
      return isDay(s) ? dayStart(s, e.ctx.tz).toISOString() : new Date(s).toISOString();
    }
  }
  return null;
}

// ---------- compiling, once per model ----------
interface Memo { size: number; scopes: Map<string, Scope>; done: Map<string, { attr: Attribute; result: Compiled | FormulaError }> }
const memos = new WeakMap<Map<Id, Attribute>, Memo>();
const makeScope = (all: Attribute[]): Scope => {
  const bySlug = new Map<string, Attribute>(), byTitle = new Map<string, Attribute>();
  for (const a of all) { const s = a.slug.toLowerCase(), t = fold(a.title).trim(); if (!bySlug.has(s) || bySlug.get(s)!.archived) bySlug.set(s, a); if (!byTitle.has(t)) byTitle.set(t, a); }
  return { all, find: (slug) => bySlug.get(slug.toLowerCase()) ?? byTitle.get(fold(slug).trim()) };
};
function memoOf(attrs: Map<Id, Attribute>): Memo {
  let m = memos.get(attrs);
  if (!m || m.size !== attrs.size) { m = { size: attrs.size, scopes: new Map(), done: new Map() }; memos.set(attrs, m); }
  return m;
}
function objectScope(attrs: Map<Id, Attribute>, id: Id): Scope {
  const m = memoOf(attrs);
  let s = m.scopes.get(id);
  if (!s) { s = makeScope([...attrs.values()].filter((a) => a.objectId === id)); m.scopes.set(id, s); }
  return s;
}
/** a list's formula sees the list's attributes first, then the record's */
function listScope(attrs: Map<Id, Attribute>, listId: Id, objectId: Id | null): Scope {
  const m = memoOf(attrs), k = `${listId}|${objectId}`;
  let s = m.scopes.get(k);
  if (!s) { const all = [...attrs.values()]; s = makeScope([...all.filter((a) => a.listId === listId), ...(objectId ? all.filter((a) => a.objectId === objectId) : [])]); m.scopes.set(k, s); }
  return s;
}
function maker(attrs: Map<Id, Attribute>, scope: Scope, stack: Id[], self?: string): Maker {
  return { attrs, scope, stack, self, objectScope: (id) => objectScope(attrs, id), compiled: (a, objectId, st) => compileAttribute(a, attrs, a.listId ? objectId : a.objectId, st, self) };
}
function compileAttribute(attr: Attribute, attrs: Map<Id, Attribute>, objectId: Id | null, stack: Id[], self?: string): Compiled {
  const memo = memoOf(attrs), k = `${attr.id}|${objectId ?? ""}`, had = self ? undefined : memo.done.get(k);
  if (had && had.attr === attr) { if (had.result instanceof FormulaError) throw had.result; return had.result; }
  const scope = attr.listId ? listScope(attrs, attr.listId, objectId) : objectScope(attrs, attr.objectId ?? "");
  try {
    const result = parse(attr.config.expr ?? "", maker(attrs, scope, [...stack, attr.id], self));
    if (!self) memo.done.set(k, { attr, result });
    return result;
  } catch (err) {
    if (!(err instanceof FormulaError)) throw err;
    if (!self && !stack.length) memo.done.set(k, { attr, result: err });
    throw err;
  }
}

/** What a formula attribute works out to on this row. A formula with a mistake in it is simply empty. */
export function evaluateFormula(attr: Attribute, row: Row, ctx: EvalCtx): Value | null {
  try { return finish(compileAttribute(attr, ctx.attrs, row.record.objectId, []).node, attr.config.output, { row, ctx }); }
  catch (err) { if (err instanceof FormulaError || err instanceof RangeError) return null; throw err; }
}
/** The kind of value a formula gives: what it was saved with, or what its expression says. */
export function formulaOutput(attr: Attribute, ctx: Pick<EvalCtx, "attrs">): FormulaOutput | undefined {
  if (attr.config.output) return attr.config.output;
  try { const t = compileAttribute(attr, ctx.attrs, attr.objectId, []).node.t; return t === "none" ? "text" : t; } catch { return undefined; }
}
/**
 * Checks a formula as it's typed. `attrs` are the attributes it may name: the object's, or for a list's formula the
 * list's and the object's together. `self` (the id or slug of the attribute being edited) also catches a formula that
 * would come back round to itself. `at` is the position of the mistake.
 */
export function checkFormula(expr: string, attrs: Attribute[], ctx?: Pick<EvalCtx, "attrs">, self?: string): FormulaCheck {
  const all = new Map<Id, Attribute>(ctx?.attrs ?? []);
  for (const a of attrs) all.set(a.id, a);
  const scope = makeScope([...attrs].sort((a, b) => Number(!!b.listId) - Number(!!a.listId)));
  try {
    const { node: n } = parse(expr, maker(all, scope, [self ?? "\u0000new"], self));
    if (n.list && isNum(n.t)) single(n);
    return { ok: true, output: n.t === "none" || (n.list && !isNum(n.t)) ? "text" : n.t };
  } catch (err) {
    if (err instanceof FormulaError) return { ok: false, error: err.message, at: err.at };
    if (err instanceof RangeError) return { ok: false, error: "This formula is too complicated." };
    throw err;
  }
}
/** The slugs a formula names, for finding what depends on an attribute before deleting it. */
export function formulaReferences(expr: string): string[] {
  try { return [...new Set(tokenize(expr).filter((t) => t.k === "ref").flatMap((t) => t.v.split(/\s*(?:\.|›)\s*/)))]; } catch { return []; }
}
