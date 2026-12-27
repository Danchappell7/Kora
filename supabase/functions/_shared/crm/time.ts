// ============================================================
// KANBO CRM — days, times and ranges in a person's own time zone.
// Pure: Intl does the zones, nothing reads the machine's own zone.
// A plain date ("2026-04-03") is a calendar day and never shifts; a
// moment (an ISO time) becomes a day only through a zone. Weeks start
// on Monday; numeric dates are read day first.
// ============================================================
import type { IsoDate, IsoTime, RelativeRange } from "./types.ts";
import { parseDateText } from "../nlp.ts";

export type AnyRange = RelativeRange | { from?: IsoDate; to?: IsoDate };
export type Bucket = "day" | "week" | "month" | "quarter" | "year";
export type TimeUnit = "minute" | "hour" | Bucket;

const MIN = 60_000, HOUR = 3_600_000, DAY = 86_400_000;
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const MON = MONTHS.map((m) => m.slice(0, 3));
const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const pad = (n: number, w = 2) => String(n).padStart(w, "0");

// ---------- calendar days (no zone) ----------
const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
export const isDay = (s: unknown): boolean => typeof s === "string" && DAY_RE.test(s);
/** days since 1970-01-01 */
export const dayNumber = (day: IsoDate): number => Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10)) / DAY;
export const dayFromNumber = (n: number): IsoDate => new Date(n * DAY).toISOString().slice(0, 10);
const makeDay = (y: number, m: number, d: number): IsoDate | null => {
  if (y < 1000 || y > 9999 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? `${pad(y, 4)}-${pad(m)}-${pad(d)}` : null;
};
/** A real day: "2026-02-31" isn't one. */
export const validDay = (s: unknown): boolean => {
  const m = typeof s === "string" ? DAY_RE.exec(s) : null;
  return !!m && makeDay(+m[1], +m[2], +m[3]) !== null;
};
/** 0 Monday … 6 Sunday */
export const weekday = (day: IsoDate): number => (((dayNumber(day) + 3) % 7) + 7) % 7;
export const addDays = (day: IsoDate, n: number): IsoDate => dayFromNumber(dayNumber(day) + n);
/** the same day of the month n months on, or the month's last day (31 Jan + 1 → 28 Feb) */
export function addMonths(day: IsoDate, n: number): IsoDate {
  const total = +day.slice(0, 4) * 12 + (+day.slice(5, 7) - 1) + n;
  const y = Math.floor(total / 12), m = total - y * 12;
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return `${pad(y, 4)}-${pad(m + 1)}-${pad(Math.min(+day.slice(8, 10), last))}`;
}
/** The first day of the day's week, month, quarter or year. */
export function startOfBucket(day: IsoDate, bucket: Bucket): IsoDate {
  switch (bucket) {
    case "day": return day;
    case "week": return addDays(day, -weekday(day));
    case "month": return day.slice(0, 8) + "01";
    case "quarter": return `${day.slice(0, 5)}${pad(Math.floor((+day.slice(5, 7) - 1) / 3) * 3 + 1)}-01`;
    case "year": return day.slice(0, 5) + "01-01";
  }
}
/** A day moved by whole units; n may be negative. */
export function shiftDay(day: IsoDate, n: number, unit: Bucket): IsoDate {
  switch (unit) {
    case "day": return addDays(day, n);
    case "week": return addDays(day, n * 7);
    case "month": return addMonths(day, n);
    case "quarter": return addMonths(day, n * 3);
    case "year": return addMonths(day, n * 12);
  }
}

// ---------- zones ----------
const formatters = new Map<string, Intl.DateTimeFormat>();
function zoneFormatter(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (!f) {
    const o: Intl.DateTimeFormatOptions = { hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric", era: "short" };
    try { f = new Intl.DateTimeFormat("en-US", { ...o, timeZone: tz || "UTC" }); }
    catch { f = new Intl.DateTimeFormat("en-US", { ...o, timeZone: "UTC" }); }   // a zone this machine doesn't know
    formatters.set(tz, f);
  }
  return f;
}
export const validZone = (tz: string): boolean => {
  try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return !!tz; } catch { return false; }
};
/** Local clock minus UTC at this moment, asked of Intl. */
function exactOffset(ms: number, tz: string): number {
  let y = 0, mo = 0, d = 0, h = 0, mi = 0, s = 0, bc = false;
  for (const p of zoneFormatter(tz).formatToParts(ms)) {
    switch (p.type) {
      case "year": y = +p.value; break;
      case "month": mo = +p.value; break;
      case "day": d = +p.value; break;
      case "hour": h = +p.value % 24; break;
      case "minute": mi = +p.value; break;
      case "second": s = +p.value; break;
      case "era": bc = p.value.startsWith("B"); break;
    }
  }
  const t = new Date(0); t.setUTCFullYear(bc ? 1 - y : y, mo - 1, d); t.setUTCHours(h, mi, s);
  return t.getTime() - Math.floor(ms / 1000) * 1000;
}
// Asking Intl costs microseconds; a table asks 20,000 times. An eight-day stretch that starts and
// ends on the same offset has no change in it, so most answers come from two numbers.
const SPAN = 8 * DAY;
const spans = new Map<string, Map<number, number>>();   // zone → span → offset, or NaN when it changes inside
export function zoneOffset(ms: number, tz: string): number {
  if (tz === "UTC") return 0;
  let z = spans.get(tz);
  if (!z) { z = new Map(); spans.set(tz, z); }
  const k = Math.floor(ms / SPAN);
  let off = z.get(k);
  if (off === undefined) {
    const a = exactOffset(k * SPAN, tz), b = exactOffset((k + 1) * SPAN, tz);
    off = a === b ? a : NaN;
    z.set(k, off);
  }
  return off === off ? off : exactOffset(ms, tz);
}
const msOf = (t: string | Date | number): number => (typeof t === "number" ? t : typeof t === "string" ? Date.parse(t) : t.getTime());

/** The calendar day a moment falls on in this zone. A plain date stays as it is. */
export function localDay(iso: string | Date | number, tz: string): IsoDate {
  if (typeof iso === "string" && iso.length === 10) return iso;
  const ms = msOf(iso);
  if (ms !== ms) return "";
  return new Date(ms + zoneOffset(ms, tz)).toISOString().slice(0, 10);
}
/** The clock in this zone: "14:05". */
export function localTime(iso: string | Date | number, tz: string): string {
  const ms = msOf(iso);
  return ms !== ms ? "" : new Date(ms + zoneOffset(ms, tz)).toISOString().slice(11, 16);
}
/** A day and a clock time in a zone → the moment. A time the clocks skip (spring forward) moves on by the
 *  gap; a time that happens twice (autumn) is the first of the two. */
export function zonedTime(day: IsoDate, time: string, tz: string): Date {
  const [h, m, s] = time.split(":");
  const wall = dayNumber(day) * DAY + (+h || 0) * HOUR + (+m || 0) * MIN + (parseFloat(s) || 0) * 1000;
  const before = zoneOffset(wall - DAY, tz), after = zoneOffset(wall + DAY, tz);
  const a = wall - before, b = wall - after;
  const okA = zoneOffset(a, tz) === before, okB = zoneOffset(b, tz) === after;
  if (okA && okB) return new Date(Math.min(a, b));
  if (okB) return new Date(b);
  return new Date(a);
}
/** The first moment of a day in a zone (midnight, or just after when midnight is skipped). */
export const dayStart = (day: IsoDate, tz: string): Date => zonedTime(day, "00:00", tz);

// ---------- ranges ----------
const FIRST_DAY = "1000-01-01", LAST_DAY = "9999-12-30";
export const isRelative = (r: AnyRange): r is RelativeRange => "unit" in r && !!r.unit;
/** this month, last month: whole ones, from their first day to their last */
export const isWhole = (r: AnyRange): r is RelativeRange => isRelative(r) && (r.dir === "this" || r.dir === "previous");
/** Are they the same period, however it was chosen? */
export const samePeriod = (a: AnyRange, b: AnyRange): boolean => (isRelative(a) ? isRelative(b) && a.unit === b.unit && a.dir === b.dir && (a.dir === "this" || a.n === b.n) : !isRelative(b) && a.from === b.from && a.to === b.to);
/** how many of a period's unit: a whole number, and at least one where none would mean nothing */
const howMany = (range: RelativeRange, least = 0) => Math.max(least, Math.min(10_000, Math.round(Number(range.n) || 0)));
/** A range as calendar days, both ends included. "last 7 days" is the seven days before today and today; "next 7 days" is
 *  today and the seven after; "this week" is the whole Monday to Sunday, and "previous" the whole one before it, or the
 *  last few. Open ends stay null. */
export function rangeDays(range: AnyRange, now: Date, tz: string): { from: IsoDate | null; to: IsoDate | null } {
  if (!isRelative(range)) {
    const from = validDay(range.from) ? range.from! : null, to = validDay(range.to) ? range.to! : null;
    return from && to && from > to ? { from: to, to: from } : { from, to };
  }
  const today = localDay(now, tz);
  if (range.dir === "last") return { from: shiftDay(today, -howMany(range), range.unit), to: today };
  if (range.dir === "next") return { from: today, to: shiftDay(today, howMany(range), range.unit) };
  const from = startOfBucket(today, range.unit);
  if (range.dir === "previous") return { from: shiftDay(from, -howMany(range, 1), range.unit), to: addDays(from, -1) };
  return { from, to: addDays(shiftDay(from, 1, range.unit), -1) };
}
/** The range as moments: from ≤ t < to. */
export function rangeBounds(range: AnyRange, now: Date, tz: string): { from: Date; to: Date } {
  const d = rangeDays(range, now, tz);
  return { from: dayStart(d.from ?? FIRST_DAY, tz), to: dayStart(d.to ? addDays(d.to, 1) : LAST_DAY, tz) };
}
/** The same length of time just before the range, for comparisons. Null when it has an open end. */
export function previousRange(range: AnyRange, now: Date, tz: string): { from: IsoDate; to: IsoDate } | null {
  const d = rangeDays(range, now, tz);
  if (!d.from || !d.to) return null;
  if (isWhole(range)) return { from: shiftDay(d.from, range.dir === "this" ? -1 : -howMany(range, 1), range.unit), to: addDays(d.from, -1) };
  const length = dayNumber(d.to) - dayNumber(d.from) + 1;
  return { from: addDays(d.from, -length), to: addDays(d.from, -1) };
}

// ---------- buckets ----------
/** The first day of the bucket a moment falls in. */
export const bucketStart = (iso: string | Date | number, bucket: Bucket, tz: string): IsoDate => {
  const day = localDay(iso, tz);
  return day ? startOfBucket(day, bucket) : "";
};
export const nextBucket = (start: IsoDate, bucket: Bucket): IsoDate => shiftDay(start, 1, bucket);
/** "26 Dec", "Week of 21 Dec", "Dec 2026", "Q4 2026", "2026" */
export function bucketLabel(start: IsoDate, bucket: Bucket, now?: Date): string {
  if (!isDay(start)) return "";
  const y = start.slice(0, 4), m = +start.slice(5, 7), d = +start.slice(8, 10);
  const year = now && String(now.getUTCFullYear()) !== y ? ` ${y}` : "";
  switch (bucket) {
    case "day": return `${d} ${MON[m - 1]}${year}`;
    case "week": return `Week of ${d} ${MON[m - 1]}${year}`;
    case "month": return `${MON[m - 1]} ${y}`;
    case "quarter": return `Q${Math.floor((m - 1) / 3) + 1} ${y}`;
    case "year": return y;
  }
}
const PER: Partial<Record<Bucket, Partial<Record<Bucket, number>>>> = {
  year: { year: 1, quarter: 4, month: 12 }, quarter: { quarter: 1, month: 3 }, month: { month: 1 }, week: { week: 1 },
};
/** Is the period made of whole ones of these ("last 12 months" by month, "next 2 quarters" by month; not "last 30 days" by month)? */
export const fitsWhole = (range: AnyRange, bucket: Bucket): range is RelativeRange => isRelative(range) && !!PER[range.unit]?.[bucket];
/** The buckets a chart over this range shows, first days in order. "Last 12 months" by month is twelve
 *  buckets ending with this one, not thirteen with a sliver at the start. By day it's every day of the range, so
 *  "last 7 days" is today and the seven before. An open start or end shows twelve buckets. */
export function bucketsIn(range: AnyRange, bucket: Bucket, now: Date, tz: string, limit = 400): IsoDate[] {
  const days = rangeDays(range, now, tz), today = localDay(now, tz);
  const last = days.to ?? (days.from && days.from > today ? shiftDay(days.from, 11, bucket) : today);
  let from = startOfBucket(days.from ?? shiftDay(last, -11, bucket), bucket);
  let to = startOfBucket(last, bucket);
  if (fitsWhole(range, bucket)) {
    const n = howMany(range, 1) * PER[range.unit]![bucket]!;
    if (range.dir === "last") from = shiftDay(to, 1 - n, bucket);
    if (range.dir === "next") to = shiftDay(from, n - 1, bucket);
  }
  const out: IsoDate[] = [];
  for (let b = to; b >= from && out.length < limit; b = shiftDay(b, -1, bucket)) out.push(b);   // newest first, so a long range keeps its recent end
  return out.reverse();
}
const DAYS: Record<Bucket, number> = { day: 1, week: 7, month: 30, quarter: 91, year: 365 };
/** A bucket that gives a readable number of points for the period: the chart's `own` while that's three to thirty-one of
 *  them and the period isn't cut across (weeks may be), so months stay months over a quarter. */
export function bucketFor(range: AnyRange | null | undefined, own?: Bucket): Bucket {
  if (!range) return own ?? "month";
  const days = isRelative(range) ? (range.dir === "this" ? 1 : howMany(range, 1)) * DAYS[range.unit] : range.from && range.to ? Math.abs(dayNumber(range.to) - dayNumber(range.from)) + 1 : 365;
  const n = own ? Math.round(days / DAYS[own]) : 0;
  if (own && n >= 3 && n <= 31 && (own === "day" || own === "week" || fitsWhole(range, own))) return own;
  return days <= 31 ? "day" : days <= 100 ? "week" : days <= 800 ? "month" : "quarter";
}

// ---------- arithmetic ----------
const UNIT_WORDS: Record<string, TimeUnit | "fortnight"> = {
  m: "minute", min: "minute", mins: "minute", minute: "minute", minutes: "minute", h: "hour", hr: "hour", hrs: "hour", hour: "hour", hours: "hour",
  d: "day", day: "day", days: "day", w: "week", wk: "week", wks: "week", week: "week", weeks: "week", fortnight: "fortnight", fortnights: "fortnight",
  mo: "month", mos: "month", month: "month", months: "month", q: "quarter", quarter: "quarter", quarters: "quarter", y: "year", yr: "year", yrs: "year", year: "year", years: "year",
};
/** "days" → "day", "hrs" → "hour"; null for anything else */
export const timeUnit = (s: string): TimeUnit | null => {
  const u = UNIT_WORDS[s.trim().toLowerCase()];
  return !u || u === "fortnight" ? null : u;
};
/** Moves a date or a moment. Days and longer keep the clock time in the zone across clock changes; a plain
 *  date stays a plain date (hours and minutes added to one round down to whole days). */
export function addTime(iso: string, n: number, unit: TimeUnit | string, tz: string): string {
  const u = timeUnit(unit) ?? "day";
  if (!Number.isFinite(n)) return iso;
  if (isDay(iso)) {
    if (u === "minute") return addDays(iso, Math.trunc((n * MIN) / DAY));
    if (u === "hour") return addDays(iso, Math.trunc((n * HOUR) / DAY));
    return shiftDay(iso, Math.trunc(n), u);
  }
  const ms = Date.parse(iso);
  if (ms !== ms) return iso;
  if (u === "minute") return new Date(ms + n * MIN).toISOString();
  if (u === "hour") return new Date(ms + n * HOUR).toISOString();
  const whole = Math.trunc(n), wall = new Date(ms + zoneOffset(ms, tz)).toISOString();
  const moved = zonedTime(shiftDay(wall.slice(0, 10), whole, u), wall.slice(11, 23), tz).getTime();
  // part of a day or week is exact time; part of a month has no fixed length, so it's left off
  const rest = u === "day" ? (n - whole) * DAY : u === "week" ? (n - whole) * 7 * DAY : 0;
  return new Date(moved + rest).toISOString();
}

// ---------- a value's history ----------
const TAKEN_BACK = 2 * MIN;
const alike = (a: unknown, b: unknown) => a === b || JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
/** Adds a change to one value's history, oldest first. One that takes the last straight back (an Undo, or a slip put right
 *  within two minutes) leaves neither: the value has been what it is since it first was, not since the slip. Everything that
 *  reads when a stage changed goes through this: reports, filters, the table, workflows and Ask. */
export function addMove<T extends { at: IsoTime; old: unknown; new: unknown }>(past: T[], m: T): void {
  const last = past[past.length - 1];
  if (last && alike(last.old, m.new) && alike(last.new, m.old) && Date.parse(m.at) - Date.parse(last.at) <= TAKEN_BACK) past.pop();
  else past.push(m);
}

// ---------- words ----------
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
/** "just now", "5 minutes ago", "in 3 hours", "yesterday", "in 3 days". Once it's on another day it goes by the calendar of whoever
    reads it, in `tz`: on a Saturday, Tuesday is "in 3 days" at whatever hour, and yesterday evening is "yesterday". (Only a few
    hours off, it says the hours, past midnight too.) A plain date is always by the calendar. A time less than a minute ahead has
    just happened too: the server's clock runs a little before the page's own. */
export function ago(iso: string, now: Date, tz: string): string {
  const day = isDay(iso) ? iso : localDay(Date.parse(iso), tz);
  if (!day) return "";
  const d = dayNumber(day) - dayNumber(localDay(now, tz)), said = (s: string, before: boolean) => (before ? `${s} ago` : `in ${s}`);
  if (day !== iso) {
    const ms = Date.parse(iso) - now.getTime(), n = Math.abs(ms);
    if (n < MIN) return "just now";
    if (n < HOUR) return said(plural(Math.floor(n / MIN), "minute"), ms < 0);
    if (d === 0 || n < 6 * HOUR) return said(plural(Math.floor(n / HOUR), "hour"), ms < 0);
  }
  if (Math.abs(d) < 2) return d < 0 ? "yesterday" : d ? "tomorrow" : "today";
  const n = Math.abs(d);
  return said(n < 14 ? plural(n, "day") : n < 60 ? plural(Math.floor(n / 7), "week") : n < 365 ? plural(Math.floor(n / 30.44), "month") : plural(Math.floor(n / 365.25) || 1, "year"), d < 0);
}
/** "3 Apr 2026" */
export function formatDay(day: IsoDate): string {
  return isDay(day) ? `${+day.slice(8, 10)} ${MON[+day.slice(5, 7) - 1]} ${day.slice(0, 4)}` : "";
}
/** "3 Apr 2026, 14:05" in the zone */
export function formatDateTime(iso: string, tz: string): string {
  const day = localDay(iso, tz);
  return day ? `${formatDay(day)}, ${localTime(iso, tz)}` : "";
}
/** A length of time: "45 min", "3.5 hours", "12 days", "4.2 months" → the one unit that reads best. */
export function formatDuration(ms: number): string {
  const n = Math.abs(ms), one = (v: number, w: string) => { const r = v < 10 ? Math.round(v * 10) / 10 : Math.round(v); return `${ms < 0 ? "-" : ""}${r} ${w}${r === 1 ? "" : "s"}`; };
  if (!(n >= MIN)) return n > 0 ? "under a minute" : "0 days";
  if (n < HOUR) return `${ms < 0 ? "-" : ""}${Math.round(n / MIN)} min`;
  if (n < DAY) return one(n / HOUR, "hour");
  return one(n / DAY, "day");
}

// ---------- reading what people type ----------
const MONTH_NO: Record<string, number> = {};
MONTHS.forEach((m, i) => { MONTH_NO[m.toLowerCase()] = i + 1; MONTH_NO[m.slice(0, 3).toLowerCase()] = i + 1; });
MONTH_NO.sept = 9;
const WD_NO: Record<string, number> = { tues: 1, weds: 2, thur: 3, thurs: 3 };
WEEKDAYS.forEach((w, i) => { WD_NO[w.toLowerCase()] = i; WD_NO[w.slice(0, 3).toLowerCase()] = i; });
const WD_LEAD = /^(?:mon|tues?|weds?|wednes|thur?s?|fri|satur|sat|sun)(?:day)?,?\s+(?=.*\d)/;
const WORD_NO: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12 };

const longYear = (y: string) => (y.length > 2 ? +y : +y < 70 ? 2000 + +y : 1900 + +y);

/** A clock time on its own: "2pm", "14:05", "9.30am", "14:05:22", "noon" → "HH:MM[:SS]". */
function parseClock(s: string): string | null {
  const t = s.replace(/^at\s+/, "").trim();
  if (t === "noon" || t === "midday") return "12:00";
  if (t === "midnight") return "00:00";
  let m = /^(\d{1,2})(?:[:.](\d{2}))?(?::(\d{2}))?\s*(am|pm|a\.m\.?|p\.m\.?)$/.exec(t);
  if (m) {
    let h = +m[1];
    if (h < 1 || h > 12 || +(m[2] ?? 0) > 59 || +(m[3] ?? 0) > 59) return null;
    h = (h % 12) + (m[4][0] === "p" ? 12 : 0);
    return `${pad(h)}:${m[2] ?? "00"}${m[3] ? `:${m[3]}` : ""}`;
  }
  m = /^(\d{1,2}):(\d{2})(?::(\d{2})(\.\d+)?)?$/.exec(t);
  if (m && +m[1] < 24 && +m[2] < 60 && +(m[3] ?? 0) < 60) return `${pad(+m[1])}:${m[2]}${m[3] ? `:${m[3]}` : ""}`;
  return null;
}

/** A day written in figures or with a month's name. Day first (3/4 is 3 April) unless only month-first works. */
function parseDayText(s: string, today: IsoDate): IsoDate | null {
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(s);
  if (m) return makeDay(+m[1], +m[2], +m[3]);
  m = /^(\d{4})(\d{2})(\d{2})$/.exec(s);
  if (m && +m[1] >= 1900 && +m[1] <= 2100) return makeDay(+m[1], +m[2], +m[3]);
  // a date with no year is the nearest one: more than a month back means next year's
  const near = (mo: number, d: number): IsoDate | null => {
    const y = +today.slice(0, 4), x = makeDay(y, mo, d) ?? makeDay(y + 1, mo, d);
    return x && dayNumber(today) - dayNumber(x) > 31 ? makeDay(y + 1, mo, d) ?? x : x;
  };
  m = /^(\d{1,2})[-/. ](\d{1,2})[-/. ](\d{4}|\d{2})$/.exec(s);
  if (m) return makeDay(longYear(m[3]), +m[2], +m[1]) ?? makeDay(longYear(m[3]), +m[1], +m[2]);
  m = /^(\d{1,2})\/(\d{1,2})$/.exec(s);
  if (m) return near(+m[2], +m[1]) ?? near(+m[1], +m[2]);
  m = /^(\d{1,2})(?:st|nd|rd|th)?[\s-]*(?:of\s+)?([a-z]+)\.?[\s,-]*(?:'?(\d{4}|\d{2}))?$/.exec(s);
  if (m && MONTH_NO[m[2]]) return m[3] ? makeDay(longYear(m[3]), MONTH_NO[m[2]], +m[1]) : near(MONTH_NO[m[2]], +m[1]);
  m = /^([a-z]+)\.?[\s-]*(\d{1,2})(?:st|nd|rd|th)?(?:(?:,\s*|\s+|-)'?(\d{4}|\d{2}))?$/.exec(s);
  if (m && MONTH_NO[m[1]]) return m[3] ? makeDay(longYear(m[3]), MONTH_NO[m[1]], +m[2]) : near(MONTH_NO[m[1]], +m[2]);
  m = /^([a-z]+)\.?[\s,-]+(\d{4})$/.exec(s);
  if (m && MONTH_NO[m[1]]) return makeDay(+m[2], MONTH_NO[m[1]], 1);
  m = /^q([1-4])[\s-]*(\d{4})$/.exec(s);
  if (m) return makeDay(+m[2], (+m[1] - 1) * 3 + 1, 1);
  m = /^(\d{4})$/.exec(s);
  if (m && +m[1] >= 1700 && +m[1] <= 2200) return makeDay(+m[1], 1, 1);
  return null;
}

/** A day in words, counted from today. */
function parseRelativeDay(s: string, today: IsoDate): IsoDate | null {
  if (s === "today" || s === "now") return today;
  if (s === "yesterday") return addDays(today, -1);
  if (s === "tomorrow") return addDays(today, 1);
  if (s === "day before yesterday" || s === "the day before yesterday") return addDays(today, -2);
  let m = /^(?:(\d{1,4}|[a-z]+)\s*([a-z]+)\s+(ago|from now|from today|time)|in\s+(\d{1,4}|[a-z]+)\s*([a-z]+)(?:'?\s*time)?)$/.exec(s);
  if (m) {
    const word = m[1] ?? m[4], back = m[3] === "ago";
    const n = /^\d/.test(word) ? +word : WORD_NO[word], u = UNIT_WORDS[m[2] ?? m[5]];
    if (n !== undefined && u && u !== "minute" && u !== "hour") return u === "fortnight" ? addDays(today, (back ? -14 : 14) * n) : shiftDay(today, back ? -n : n, u);
  }
  m = /^(last|next|this|past)\s+(week|month|quarter|year)$/.exec(s);
  if (m) {
    const u = m[2] as Bucket;
    if (m[1] === "this") return startOfBucket(today, u);
    if (m[1] === "next") return u === "week" || u === "quarter" ? shiftDay(startOfBucket(today, u), 1, u) : shiftDay(today, 1, u);
    return shiftDay(today, -1, u);
  }
  m = /^(start|beginning|end)\s+of\s+(?:(the|this|next|last)\s+)?(week|month|quarter|year)$/.exec(s) ?? /^(eo)()(q|y)$/.exec(s);
  if (m) {
    const u = (m[3] === "q" ? "quarter" : m[3] === "y" ? "year" : m[3]) as Bucket;
    const from = shiftDay(startOfBucket(today, u), m[2] === "next" ? 1 : m[2] === "last" ? -1 : 0, u);
    if (m[1] === "start" || m[1] === "beginning") return from;
    if (u !== "week") return addDays(shiftDay(from, 1, u), -1);
  }
  m = /^last\s+([a-z]+)$/.exec(s);
  if (m && m[1] in WD_NO) { const back = (weekday(today) - WD_NO[m[1]] + 7) % 7 || 7; return addDays(today, -back); }
  return null;
}

/**
 * What a person typed or a file holds → a day, or a moment when there's a clock time in it. Null when it's
 * anything else. Reads ISO, "03/04/2026" (3 April), "3 Apr 26", "April 3, 2026", "Fri 3 April at 2pm",
 * "tomorrow", "next friday" (next week's), "3 days ago", "in 2 hours", "end of quarter", "2015".
 */
export function parseWhen(text: string, now: Date, tz: string): { date?: IsoDate; at?: IsoTime } | null {
  const raw = text.trim();
  if (!raw || raw.length > 60) return null;
  // with a zone it's already a moment
  if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:[.,]\d+)?)?\s*(?:Z|UTC|GMT|[+-]\d{2}(?::?\d{2})?)$/i.test(raw)) {
    if (!validDay(raw.slice(0, 10))) return null;
    const ms = Date.parse(raw.replace(" ", "T").replace(",", ".").replace(/\s*(?:UTC|GMT)$/i, "Z").replace(/\s+/g, "").replace(/([+-]\d{2})$/, "$1:00").replace(/([+-]\d{2})(\d{2})$/, "$1:$2"));
    return ms === ms ? { at: new Date(ms).toISOString() } : null;
  }
  const s = raw.toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, " ").replace(/^(?:on|by|due)\s+/, "");
  const today = localDay(now, tz);
  if (s === "now") return { at: now.toISOString() };
  const hm = /^(?:in\s+)?(\d{1,4}(?:\.\d+)?|an?|one|half an)\s*([a-z]+)(\s+ago)?$/.exec(s);
  if (hm && (s.startsWith("in ") || hm[3])) {
    const u = UNIT_WORDS[hm[2]], n = hm[1] === "half an" ? 0.5 : WORD_NO[hm[1]] ?? +hm[1];
    if (u === "minute" || u === "hour") return { at: new Date(now.getTime() + (hm[3] ? -1 : 1) * n * (u === "hour" ? HOUR : MIN)).toISOString() };
  }
  const clockOnly = parseClock(s);
  if (clockOnly) return { at: zonedTime(today, clockOnly, tz).toISOString() };

  const dayOf = (d: string): IsoDate | null => {
    const t = d.replace(/[\s,]+$/, "").replace(/^[\s,]+/, "");
    return parseDayText(t, today) ?? parseDayText(t.replace(WD_LEAD, ""), today) ?? parseRelativeDay(t, today);
  };
  const whole = dayOf(s);
  if (whole) return { date: whole };
  // "<day> [at] <time>" and "<time> [on] <day>"
  const tail = /^(.+?)(?:,\s*|\s+at\s+|\s+|t)((?:at\s+)?(?:\d{1,2}(?:[:.]\d{2})?(?::\d{2}(?:\.\d+)?)?\s*(?:am|pm|a\.m\.?|p\.m\.?)|\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?|noon|midday|midnight))$/.exec(s);
  if (tail) { const d = dayOf(tail[1]), c = parseClock(tail[2]); if (d && c) return { at: zonedTime(d, c, tz).toISOString() }; }
  const head = /^(\d{1,2}(?:[:.]\d{2})?\s*(?:am|pm)|\d{1,2}:\d{2}|noon|midday)\s*,?\s+(?:on\s+)?(.+)$/.exec(s);
  if (head) { const d = dayOf(head[2]), c = parseClock(head[1]); if (d && c) return { at: zonedTime(d, c, tz).toISOString() }; }
  // everything else ("next friday", "this weekend", "eom") reads as it does in the rest of Kanbo
  const p = parseDateText(s, new Date(+today.slice(0, 4), +today.slice(5, 7) - 1, +today.slice(8, 10)));
  if (!p) return null;
  const day = p.date ?? today;
  return p.time ? { at: zonedTime(day, p.time, tz).toISOString() } : { date: day };
}
