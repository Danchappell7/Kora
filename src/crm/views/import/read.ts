/* ============================================================
   KANBO CRM — reading what's in a file's cells: dates in any order,
   numbers with either decimal mark, yes and no, and what kind of thing
   a column holds. Pure; engine.ts turns these into attribute values.
   ============================================================ */
import { zonedTime } from "../../../../supabase/functions/_shared/crm/time";
import { CURRENCIES, formatMoney } from "../../../../supabase/functions/_shared/crm/values";
import type { AttrType } from "../../../../supabase/functions/_shared/crm/types";

export type DateOrder = "dmy" | "mdy" | "ymd";
export type Decimal = "." | ",";

/** What people type for "nothing". Text columns keep them; everything else reads them as empty. */
const NOTHING = /^(?:n\/?a|#n\/a|null|none|nil|undefined|-{1,3}|—|–|\?)$/i;
export const isNothing = (t: string): boolean => NOTHING.test(t.trim());

/* ------------------------------------------------------------------ dates */

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const monthOf = (t: string): number => MONTHS.indexOf(t.slice(0, 3).toLowerCase()) + 1;
const year = (t: string): number => (t.length <= 2 ? (+t < 70 ? 2000 : 1900) + +t : +t);
const pad = (n: number, w = 2) => String(n).padStart(w, "0");
const realDay = (y: number, m: number, d: number) => m >= 1 && m <= 12 && d >= 1 && y >= 1000 && y <= 9999 && d <= new Date(Date.UTC(y, m, 0)).getUTCDate();

const TIME = String.raw`(?:[T ,]+(?:at )?(\d{1,2})[:.](\d{2})(?:[:.](\d{2})(?:\.\d+)?)?\s*([ap]\.?m\.?)?\s*(Z|UTC|GMT|[+-]\d{2}:?\d{2})?)?`;
const ISO = new RegExp(String.raw`^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})${TIME}$`, "i");
const NUMERIC = new RegExp(String.raw`^(\d{1,2})[-/. ](\d{1,2})[-/. ](\d{4}|\d{2})${TIME}$`, "i");
const DAY_FIRST = new RegExp(String.raw`^(?:[a-z]{3,9},? )?(\d{1,2})(?:st|nd|rd|th)?[ -]+(?:of )?([a-z]{3,9})\.?,?[ -]+(\d{4}|\d{2})${TIME}$`, "i");
const MONTH_FIRST = new RegExp(String.raw`^(?:[a-z]{3,9},? )?([a-z]{3,9})\.?[ -]+(\d{1,2})(?:st|nd|rd|th)?,?[ -]+(\d{4}|\d{2})${TIME}$`, "i");

export interface ReadDate { /** "YYYY-MM-DD" */ day: string; /** "HH:MM" wall time, when the cell had one */ time: string | null; /** "Z" or "+01:00", when the cell said */ zone: string | null }

export function readDate(text: string, order: DateOrder = "dmy"): ReadDate | null {
  const t = text.trim();
  let y = 0, m = 0, d = 0, clock: (string | undefined)[] = [];
  let hit = ISO.exec(t);
  if (hit) { y = +hit[1]; m = +hit[2]; d = +hit[3]; clock = hit.slice(4); }
  else if ((hit = NUMERIC.exec(t))) {
    const a = +hit[1], b = +hit[2];
    y = year(hit[3]);
    [d, m] = order === "mdy" ? [b, a] : [a, b];
    clock = hit.slice(4);
  } else if ((hit = DAY_FIRST.exec(t)) && monthOf(hit[2])) { d = +hit[1]; m = monthOf(hit[2]); y = year(hit[3]); clock = hit.slice(4); }
  else if ((hit = MONTH_FIRST.exec(t)) && monthOf(hit[1])) { m = monthOf(hit[1]); d = +hit[2]; y = year(hit[3]); clock = hit.slice(4); }
  else return null;
  if (!realDay(y, m, d)) return null;
  let time: string | null = null;
  if (clock[0] !== undefined) {
    let h = +clock[0];
    const pm = /^p/i.test(clock[3] ?? ""), am = /^a/i.test(clock[3] ?? "");
    if (pm && h < 12) h += 12;
    if (am && h === 12) h = 0;
    if (h > 23 || +clock[1]! > 59) return null;
    time = `${pad(h)}:${clock[1]}`;
  }
  const z = clock[4]?.toUpperCase();
  const zone = !z ? null : z === "Z" || z === "UTC" || z === "GMT" ? "Z" : z.length === 5 ? `${z.slice(0, 3)}:${z.slice(3)}` : z;
  return { day: `${pad(y, 4)}-${pad(m)}-${pad(d)}`, time, zone };
}

/** A spreadsheet's day number ("45292" is 1 Jan 2024), when a date column holds bare numbers. */
export function readSerial(text: string): ReadDate | null {
  if (!/^\d{5}(?:\.\d+)?$/.test(text.trim())) return null;
  const n = +text;
  if (n < 20000 || n > 80000) return null;
  const at = new Date(Date.UTC(1899, 11, 30) + Math.round(n * 1440) * 60000).toISOString();
  return { day: at.slice(0, 10), time: n % 1 ? at.slice(11, 16) : null, zone: null };
}

/** Which way round a column writes its dates. `sure` is false when every date could be read both ways (03/04/2026). */
export function dateOrder(values: readonly string[], fallback: DateOrder = "dmy"): { order: DateOrder; sure: boolean } {
  let first = false, second = false, numeric = false;
  for (const v of values) {
    const m = NUMERIC.exec(v.trim());
    if (!m) continue;
    numeric = true;
    if (+m[1] > 12) first = true;
    if (+m[2] > 12) second = true;
  }
  if (!numeric) return { order: fallback, sure: true };
  if (first && !second) return { order: "dmy", sure: true };
  if (second && !first) return { order: "mdy", sure: true };
  return { order: fallback, sure: false };
}

/** A wall-clock time somewhere, as an instant. */
export const wallToIso = (day: string, time: string, tz: string): string => zonedTime(day, time, tz).toISOString();

/* ------------------------------------------------- numbers and currencies */

/** Written in full, a dollar says whose it is. */
const WHOSE: Record<string, string> = { us: "USD", a: "AUD", au: "AUD", c: "CAD", ca: "CAD", nz: "NZD", hk: "HKD", s: "SGD", sg: "SGD", r: "BRL", mx: "MXN", nt: "TWD", cn: "CNY", jp: "JPY" };
const SIGN: Record<string, string> = { "£": "GBP", "€": "EUR", "₹": "INR", "₩": "KRW", "₽": "RUB", "₺": "TRY", "₪": "ILS", "฿": "THB", "₫": "VND", "₱": "PHP", "₦": "NGN", "₴": "UAH" };
const DOLLARS = new Set(["USD", "AUD", "CAD", "NZD", "HKD", "SGD", "TWD", "MXN", "ARS", "CLP", "COP", "UYU"]);
const CODE = new RegExp(`(?<![a-z])(?:${CURRENCIES.join("|")})(?![a-z])`, "i");
const SIGNED = new RegExp(`(?:(?<![a-z])(${Object.keys(WHOSE).sort((a, b) => b.length - a.length).join("|")}))?([$¥])|[${Object.keys(SIGN).join("")}]`, "i");
const MONEY = new RegExp(`${CODE.source}|${SIGNED.source}`, "gi");
/** The currency an amount says it's in. A bare $ or ¥ is the one it can be of `own`, so "$5" is no stranger to an attribute in Canadian dollars. */
export function currencyIn(text: string, own?: string): string | null {
  const code = CODE.exec(text)?.[0];
  if (code) return code.toUpperCase();
  const m = SIGNED.exec(text);
  if (!m) return null;
  if (!m[2]) return SIGN[m[0]];
  return m[1] ? WHOSE[m[1].toLowerCase()] : m[2] === "$" ? (own && DOLLARS.has(own) ? own : "USD") : own === "CNY" ? own : "JPY";
}
/** The currency a column is mostly in, from its symbols or codes. */
export function currencyOf(values: Iterable<string>): string | null {
  const count = new Map<string, number>();
  for (const v of values) { const c = currencyIn(v); if (c) count.set(c, (count.get(c) ?? 0) + 1); }
  return [...count].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

const SCALE: Record<string, number> = { k: 1e3, thousand: 1e3, m: 1e6, mn: 1e6, mm: 1e6, mil: 1e6, million: 1e6, b: 1e9, bn: 1e9, billion: 1e9 };
const GROUPED: Record<Decimal, RegExp> = { ",": /^\d{1,3}(?:,\d{3})+$|^\d{1,2}(?:,\d{2})+,\d{3}$/, ".": /^\d{1,3}(?:\.\d{3})+$/ };
interface Amount { n: number; /** the marks it shows it uses */ point?: Decimal; group?: Decimal; /** figures after the point */ places?: number; /** "1.234" may be either: `n` has them as thousands, `small` as a decimal */ open?: { mark: Decimal; small: number } }
/** A number by its own shape. Both marks: the last one is the decimal. One of them repeated: thousands. One before exactly three figures: it can't say. */
function amountIn(text: string): Amount | null {
  let t = text.replace(MONEY, " ").trim();
  const inside = /^\((.*)\)$/.exec(t)?.[1];
  if (inside !== undefined) t = inside.trim();
  const minus = inside !== undefined || /^[-−–]/.test(t) || /\d\s*-$/.test(t);
  t = t.replace(/^[-−–+]+\s*|\s*-$/g, "");
  const percent = /%$/.test(t);
  if (percent) t = t.slice(0, -1).trim();
  const word = /[\d.,]\s*([a-z]+)$/i.exec(t)?.[1], scale = word ? SCALE[word.toLowerCase()] : 1;
  if (!scale) return null;
  if (word) t = t.slice(0, -word.length).trim();
  // a space (or an apostrophe) between figures only ever sets off three of them
  // ("1,000 000" sets them off in two ways: it says nothing sure)
  if (/\d[\s'’](?!\d{3}(?!\d))\d/.test(t) || /[.,]\d+[\s'’]\d/.test(t)) return null;
  t = t.replace(/[\s'’]/g, "");
  if (!/^[\d.,]+$/.test(t) || !/\d/.test(t)) return null;
  const is = (n: number): number => { const v = scale === 1 ? n : Number((n * scale).toPrecision(15)); return minus && v ? -v : v; };
  const commas = t.split(",").length - 1, dots = t.split(".").length - 1;
  if (!commas && !dots) return { n: is(+t) };
  if (commas && dots) {
    const point: Decimal = t.lastIndexOf(",") > t.lastIndexOf(".") ? "," : ".", group: Decimal = point === "," ? "." : ",", at = t.lastIndexOf(point), head = t.slice(0, at), tail = t.slice(at + 1);
    return (point === "," ? commas : dots) === 1 && GROUPED[group].test(head) ? { n: is(+`${head.split(group).join("")}.${tail || "0"}`), point, group, places: tail.length } : null;
  }
  const mark: Decimal = commas ? "," : ".";
  if (commas + dots > 1) return GROUPED[mark].test(t) ? { n: is(+t.split(mark).join("")), group: mark } : null;
  const [head, tail] = t.split(mark), small = +`${head || "0"}.${tail || "0"}`;
  if (tail.length !== 3 || !/^[1-9]\d{0,2}$/.test(head)) return { n: is(small), ...(tail ? { point: mark, places: tail.length } : {}) };
  // "12.500%" and "1.250k" aren't thousands of anything
  if (mark === "." && (percent || word)) return { n: is(small), point: mark, places: 3 };
  return { n: is(+(head + tail)), open: { mark, small: is(small) } };
}

/** How a column writes the numbers that can't say it themselves ("1.234"), by currency and mark ("EUR."): "£1,000" and "€9.500,00" can share a column. */
export type Marks = Record<string, { /** the mark is a decimal one; otherwise it sets off thousands */ decimal: boolean; /** nothing else in the column says otherwise */ sure: boolean; /** how many cells it's about, and one of them */ n: number; eg: string }>;
/** Money written with a dot between its thousands, or that has no smaller part. */
const DOTTED = new Set(["EUR", "BRL", "DKK", "TRY", "IDR", "VND", "ARS", "CLP", "COP", "UYU", "JPY", "KRW", "ISK", "HUF"]);
const THREE_PLACES = new Set(["BHD", "JOD", "KWD", "OMR", "TND"]);
const middle = (list: number[]): number => list.sort((a, b) => a - b)[list.length >> 1] ?? 0;
/** What the rest of the column says about them. `values`: what its cells say, and how many say it. */
export function marksOf(values: Iterable<readonly [string, number]>, money = false): Marks {
  interface Seen { point: Set<Decimal>; group: Set<Decimal>; /** a point with three figures or more after it */ long: Set<Decimal>; sizes: number[]; open: Map<Decimal, { n: number; eg: string; sizes: number[] }> }
  const by = new Map<string, Seen>();
  for (const [text, n] of values) {
    const a = amountIn(text);
    if (!a) continue;
    const c = currencyIn(text) ?? "", s: Seen = by.get(c) ?? { point: new Set(), group: new Set(), long: new Set(), sizes: [], open: new Map() };
    by.set(c, s);
    if (a.open) { const o = s.open.get(a.open.mark) ?? { n: 0, eg: text, sizes: [] }; o.n += n; o.sizes.push(Math.abs(a.n)); s.open.set(a.open.mark, o); continue; }
    if (a.point) { s.point.add(a.point); if (a.places! > 2) s.long.add(a.point); }
    if (a.group) s.group.add(a.group);
    if (a.n) s.sizes.push(Math.abs(a.n));
  }
  const out: Marks = {};
  for (const [c, s] of by) for (const [mark, o] of s.open) {
    const other: Decimal = mark === "." ? "," : ".", small = s.point.has(mark), big = s.group.has(mark) || s.point.has(other);
    let decimal = false, sure = true;
    if (mark === "." && THREE_PLACES.has(c)) decimal = true;
    // money has two places: a third says more than that the point is a point
    else if (small && !big && (s.long.has(mark) || !(money || c))) decimal = true;
    else if (!small && (big || mark === "," || DOTTED.has(c))) decimal = false;
    // it could be either: whichever is nearer the size of the others, and the page says so
    else { sure = false; decimal = s.sizes.length > 0 && middle(o.sizes) > middle(s.sizes) * Math.sqrt(1000); }
    out[c + mark] = { decimal, sure, n: o.n, eg: o.eg };
  }
  return out;
}
/** For "1.234": what its column says (`marks`), then which mark someone said is the decimal one ("none": neither). Nobody said: thousands. */
export function readNumber(text: string, said?: Decimal | "none" | null, marks?: Marks): number | null {
  const a = amountIn(text);
  if (!a || !Number.isFinite(a.n)) return null;
  if (!a.open) return a.n;
  const column = marks?.[(currencyIn(text) ?? "") + a.open.mark];
  return (column && (column.sure || !said) ? column.decimal : said === a.open.mark) ? a.open.small : a.n;
}
/** A number nothing in its column settles, and nobody has. */
export const inDoubt = (text: string, said: Decimal | "none" | null | undefined, marks: Marks | undefined): boolean => { const a = !said && marks ? amountIn(text) : null; return !!a?.open && marks![(currencyIn(text) ?? "") + a.open.mark]?.sure === false; };
/** "$1M-$10M" → "1M-10M" */
export const withoutMoney = (text: string): string => text.replace(MONEY, "").trim();
/** "US dollars", "British pounds", "euros" */
export const moneyName = (code: string): string => formatMoney(2, code, "name", 0).replace(/^[\d\s]+/, "");

/* -------------------------------------------------------------- yes or no */

const YES = /^(?:yes|y|true|t|1|x|✓|✔|on|checked|ticked)$/i;
const NO = /^(?:no|n|false|f|0|off|unchecked|unticked)$/i;
export const readBool = (t: string): boolean | null => (YES.test(t.trim()) ? true : NO.test(t.trim()) ? false : null);

/* ----------------------------------------------------- what a column holds */

const EMAIL = /^[^\s@<>,;]+@[^\s@<>,;]+\.[a-z]{2,}$/i;
const URL_LIKE = /^(?:https?:\/\/|www\.)\S+$/i;
const DOMAIN = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,24}$/i;
const PHONE = /^(?:\+|00)?[\d\s().\-/]{8,22}(?:\s*(?:x|ext\.?)\s*\d+)?$/i;

/** written like a date, whether or not there is such a day (31/02/1990) */
const DATE_SHAPE = /^\d{1,4}[-/.]\d{1,2}[-/.]\d{1,4}(?:[T ,].*)?$/;

export function detectType(values: readonly string[]): { type: AttrType; multi: boolean } {
  const seen = values.map((v) => v.trim()).filter((v) => v && !isNothing(v)).slice(0, 500);
  const one = (type: AttrType, multi = false) => ({ type, multi });
  if (!seen.length) return one("text");
  const share = (test: (v: string) => boolean) => seen.reduce((n, v) => n + (test(v) ? 1 : 0), 0) / seen.length;
  const parts = (v: string) => v.split(/[;,|\n]/).map((p) => p.trim()).filter(Boolean);
  const many = seen.some((v) => parts(v).length > 1);
  if (share((v) => parts(v).every((p) => EMAIL.test(p))) >= 0.9) return one("email", many);
  if (share((v) => URL_LIKE.test(v)) >= 0.8) return one("url");
  if (share((v) => DOMAIN.test(v)) >= 0.9) return one("domain");
  if (share((v) => readBool(v) !== null) === 1 && seen.some((v) => !/^[01]$/.test(v))) return one("checkbox");
  const days = share((v) => !!readDate(v) || !!readDate(v, "mdy"));
  // one cell saying "soon", or a day that never was, doesn't make them anything else
  if (days >= 0.8 || (days >= 0.5 && share((v) => DATE_SHAPE.test(v)) === 1)) return one(share((v) => !!(readDate(v) ?? readDate(v, "mdy"))?.time) >= 0.5 ? "timestamp" : "date");
  if (share((v) => readNumber(v) !== null) >= (currencyOf(seen) ? 0.75 : 0.95)) {
    if (currencyOf(seen)) return one("currency");
    // long runs of digits with a leading + or 0 are telephone numbers, not amounts
    if (share((v) => PHONE.test(v) && /^(?:\+|0)/.test(v) && v.replace(/\D/g, "").length >= 9) >= 0.8) return one("phone");
    return one("number");
  }
  if (share((v) => PHONE.test(v) && !DATE_SHAPE.test(v) && v.replace(/\D/g, "").length >= 7) >= 0.9) return one("phone", false);
  if (seen.length >= 6) {
    const distinct = new Set(seen.map((v) => v.toLowerCase())).size;
    if (distinct <= 30 && distinct <= seen.length / 2 && seen.every((v) => v.length <= 40)) return one("select");
    const tags = new Set(seen.flatMap((v) => v.split(/[;|]/)).map((p) => p.trim().toLowerCase()).filter(Boolean));
    if (seen.some((v) => /[;|]/.test(v)) && tags.size <= 40 && tags.size <= seen.length && [...tags].every((t) => t.length <= 40)) return one("select", true);
  }
  return one("text");
}

/** The row that holds the column names: the first full one that reads like names, not data. -1: there isn't one. */
export function headerRow(rows: readonly string[][]): number {
  const head = rows.slice(0, 10);
  const filled = head.map((r) => r.filter((c) => c.trim()).length);
  const most = Math.max(0, ...filled);
  for (let i = 0; i < head.length; i++) {
    if (filled[i] < Math.max(1, most * 0.6)) continue;
    const cells = head[i].map((c) => c.trim()).filter(Boolean);
    const data = cells.filter((c) => EMAIL.test(c) || URL_LIKE.test(c) || readNumber(c) !== null || !!readDate(c) || c.length > 80).length;
    const distinct = new Set(cells.map((c) => c.toLowerCase())).size;
    return data === 0 && distinct >= cells.length * 0.7 ? i : -1;
  }
  return rows.length ? 0 : -1;
}
