// ============================================================
// KANBO — how an event repeats, on the server: a rule (RRULE, RFC 5545) read,
// written, counted out, moved to another day, and turned into Outlook's way of
// saying it and back. Only the days are worked out here; the clock time of a
// series is its first one's. Pure. Days are "YYYY-MM-DD", weekdays 0 = Sunday.
// ============================================================
import { addDays, addMonths, dayNumber, localDay, localTime, validDay, zonedTime } from "./crm/time.ts";

export interface Rule {
  freq: "DAILY" | "WEEKLY" | "MONTHLY" | "YEARLY";
  interval: number;
  count?: number;
  /** the last day it may fall on */
  until?: string;
  byDay?: { nth?: number; day: number }[];
  /** negative: from the month's end */
  byMonthDay?: number[];
  byMonth?: number[];
  bySetPos?: number;
  wkst?: number;
}
const CODES = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
const KNOWN = new Set(["FREQ", "INTERVAL", "COUNT", "UNTIL", "BYDAY", "BYMONTHDAY", "BYMONTH", "BYSETPOS", "WKST"]);
const whole = (s: string | undefined, lo: number, hi: number): number | null => { const n = /^[+-]?\d{1,6}$/.test(s ?? "") ? +s! : NaN; return n >= lo && n <= hi && n !== 0 ? n : null; };
/** 0 = Sunday */
export const weekdayOf = (day: string): number => (((dayNumber(day) + 4) % 7) + 7) % 7;
const domOf = (day: string) => +day.slice(8, 10), monthOf = (day: string) => +day.slice(5, 7), yearOf = (day: string) => +day.slice(0, 4);
const first = (y: number, m: number) => addMonths("2000-01-01", (y - 2000) * 12 + m - 1);
const lengthOf = (y: number, m: number) => domOf(addDays(addMonths(first(y, m), 1), -1));

/** null: a rule Kanbo doesn't work with (by the hour, by the week of the year, …). `tz`: the series' own zone, for the day UNTIL means; `clock`:
 *  when in the day it is ("09:00"), since an UNTIL just before that time leaves that day out. */
export function parseRule(text: unknown, tz: string, clock = "00:00"): Rule | null {
  if (typeof text !== "string" || text.length > 500) return null;
  const p: Record<string, string> = {};
  for (const part of text.trim().replace(/^RRULE:/i, "").split(";").filter(Boolean)) {
    const at = part.indexOf("="), k = part.slice(0, at).toUpperCase();
    if (at < 1 || !KNOWN.has(k) || k in p) return null;
    p[k] = part.slice(at + 1).toUpperCase();
  }
  const freq = p.FREQ as Rule["freq"];
  if (!["DAILY", "WEEKLY", "MONTHLY", "YEARLY"].includes(freq)) return null;
  const out: Rule = { freq, interval: 1 };
  if (p.INTERVAL) { const n = whole(p.INTERVAL, 1, 999); if (!n) return null; out.interval = n; }
  if (p.COUNT && p.UNTIL) return null;
  if (p.COUNT) { const n = whole(p.COUNT, 1, 9999); if (!n) return null; out.count = n; }
  if (p.UNTIL) {
    const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z?))?$/.exec(p.UNTIL);
    if (!m) return null;
    const day = `${m[1]}-${m[2]}-${m[3]}`;
    if (!validDay(day)) return null;
    const at = m[7] ? Date.parse(`${day}T${m[4]}:${m[5]}:${m[6]}Z`) : NaN;
    out.until = m[7] ? localDay(at, tz) : day;
    if (!out.until) return null;
    if ((m[7] ? localTime(at, tz) : m[4] ? `${m[4]}:${m[5]}` : clock) < clock) out.until = addDays(out.until, -1);
  }
  if (p.BYDAY) {
    out.byDay = [];
    for (const x of p.BYDAY.split(",")) {
      const m = /^([+-]?\d{1,2})?(SU|MO|TU|WE|TH|FR|SA)$/.exec(x), nth = m?.[1] ? whole(m[1], -5, 5) : undefined;
      if (!m || nth === null) return null;
      out.byDay.push({ ...(nth ? { nth } : {}), day: CODES.indexOf(m[2]) });
    }
  }
  if (p.BYMONTHDAY) { const all = p.BYMONTHDAY.split(",").map((x) => whole(x, -31, 31)); if (all.includes(null)) return null; out.byMonthDay = all as number[]; }
  if (p.BYMONTH) { const all = p.BYMONTH.split(",").map((x) => whole(x, 1, 12)); if (all.includes(null)) return null; out.byMonth = all as number[]; }
  if (p.BYSETPOS) { const n = whole(p.BYSETPOS, -5, 5); if (!n) return null; out.bySetPos = n; }
  if (p.WKST) { const d = CODES.indexOf(p.WKST); if (d < 0) return null; out.wkst = d; }
  const nths = (out.byDay ?? []).some((d) => d.nth);
  if (freq === "WEEKLY" && (nths || out.byMonthDay || out.byMonth || out.bySetPos)) return null;
  if (freq === "DAILY" && (nths || out.bySetPos)) return null;
  if (freq === "YEARLY" && !out.byMonth && (out.byDay || out.byMonthDay)) return null;   // (the twentieth Monday of a year)
  return out;
}

/** The rule as both Google and the app have it, without "RRULE:". When it ends has to be said in the event's own way: a day for a whole-day
 *  one, an instant for one with a time (the end of that day where the series is). */
export function writeRule(r: Rule, at: { allDay: boolean; tz: string }): string {
  const until = r.until && (at.allDay ? r.until.replace(/-/g, "") : zonedTime(r.until, "23:59:59", at.tz).toISOString().replace(/[-:]|\.\d+/g, ""));
  return [
    `FREQ=${r.freq}`, r.interval > 1 && `INTERVAL=${r.interval}`, r.wkst !== undefined && `WKST=${CODES[r.wkst]}`,
    r.byMonth?.length && `BYMONTH=${r.byMonth.join()}`, r.byMonthDay?.length && `BYMONTHDAY=${r.byMonthDay.join()}`,
    r.byDay?.length && `BYDAY=${r.byDay.map((d) => `${d.nth ?? ""}${CODES[d.day]}`).join()}`, r.bySetPos && `BYSETPOS=${r.bySetPos}`,
    until ? `UNTIL=${until}` : r.count && `COUNT=${r.count}`,
  ].filter(Boolean).join(";");
}

/** The days of a month a monthly or yearly rule falls on. `start` gives the day where the rule doesn't. */
function inMonth(r: Rule, y: number, m: number, start: string): string[] {
  const len = lengthOf(y, m), one = first(y, m), all = new Set<number>();
  const dates = r.byMonthDay?.map((d) => (d < 0 ? len + d + 1 : d)).filter((d) => d >= 1 && d <= len);
  if (r.byDay?.length) {
    for (const { nth, day } of r.byDay) {
      const at = 1 + ((day - weekdayOf(one) + 7) % 7), these: number[] = [];
      for (let d = at; d <= len; d += 7) these.push(d);
      for (const d of nth ? [these[nth > 0 ? nth - 1 : these.length + nth]] : these) if (d && (!dates || dates.includes(d))) all.add(d);
    }
  } else for (const d of dates ?? (domOf(start) <= len ? [domOf(start)] : [])) all.add(d);
  const sorted = [...all].sort((a, b) => a - b), pos = r.bySetPos;
  return (pos ? [sorted[pos > 0 ? pos - 1 : sorted.length + pos]].filter((d) => d !== undefined) : sorted).map((d) => addDays(one, d - 1));
}

/** The days it falls on, in order, from its first one; ends by itself when the rule does, or after `last`. */
export function* days(r: Rule, start: string, last = "2200-01-01"): Generator<string> {
  let n = 0;
  const end = r.until && r.until < last ? r.until : last, week = addDays(start, -((weekdayOf(start) - (r.wkst ?? 1) + 7) % 7));
  for (let k = 0; k < 80_000; k++) {
    let now: string[], from: string;
    if (r.freq === "DAILY") { from = addDays(start, k * r.interval); now = [from].filter((d) => (!r.byDay || r.byDay.some((x) => x.day === weekdayOf(d))) && (!r.byMonth || r.byMonth.includes(monthOf(d))) && (!r.byMonthDay || inMonth({ ...r, byDay: undefined }, yearOf(d), monthOf(d), d).includes(d))); }
    else if (r.freq === "WEEKLY") { from = addDays(week, k * 7 * r.interval); now = [...new Set((r.byDay ?? [{ day: weekdayOf(start) }]).map((x) => addDays(from, (x.day - (r.wkst ?? 1) + 7) % 7)))].sort(); }
    else if (r.freq === "MONTHLY") { from = addMonths(start.slice(0, 8) + "01", k * r.interval); now = !r.byMonth || r.byMonth.includes(monthOf(from)) ? inMonth(r, yearOf(from), monthOf(from), start) : []; }
    else { const y = yearOf(start) + k * r.interval; from = first(y, 1); now = [...new Set(r.byMonth ?? [monthOf(start)])].sort((a, b) => a - b).flatMap((m) => inMonth(r, y, m, start)); }
    if (from > end) return;
    for (const d of now) {
      if (d < start) continue;
      if (d > end) return;
      yield d;
      if (r.count && ++n >= r.count) return;
    }
  }
}
/** A rule by its days, to tell whether two of them are the same one: as many as tell any two apart, and where it ends if that's later. */
export function daysInWords(r: Rule, start: string): string {
  const list: string[] = [];
  for (const d of days(r, start)) { if (list.length === 400) return `${list.join()} ${r.until ?? r.count ?? ""}`; list.push(d); }
  return list.join();
}
/** The day a monthly or yearly rule has in one month. */
export const dayIn = (r: Rule, month: string, start: string): string | undefined => inMonth(r, yearOf(month), monthOf(month), start)[0];
/** How many of them come before a day. */
export function countBefore(r: Rule, start: string, day: string): number { let n = 0; for (const d of days(r, start, addDays(day, -1))) if (d) n++; return n; }

/** All of a series goes with one of its days: somebody moved Wednesday's to Thursday and said "all of them". The rule and the first day it
 *  then has, and where each of its days goes, or null when there's no such rule (every weekday, one of them moved by a week). */
export interface Moved { rule: Rule; start: string; goes: (day: string) => string | undefined }
export function moveRule(r: Rule, start: string, from: string, to: string): Moved | null {
  const by = dayNumber(to) - dayNumber(from), along = (d: string) => addDays(d, by);
  if (!by) return { rule: r, start, goes: along };
  const until = r.until ? { until: along(r.until) } : {};
  if (r.freq === "DAILY") return r.byDay || r.byMonth || r.byMonthDay ? null : { rule: { ...r, ...until }, start: along(start), goes: along };
  if (r.freq === "WEEKLY") {
    const was = [...new Set((r.byDay ?? [{ day: weekdayOf(start) }]).map((d) => d.day))], gone = weekdayOf(from), now = weekdayOf(to);
    if (!was.includes(gone)) return null;
    if (was.length === 1) return { rule: { ...r, ...until, byDay: [{ day: now }] }, start: along(start), goes: along };
    const wkst = r.wkst ?? 1, place = (d: number) => (d - wkst + 7) % 7;
    if (place(gone) + by < 0 || place(gone) + by > 6) return null;   // (out of its week: the others would have to go too)
    const next = [...new Set(was.map((d) => (d === gone ? now : d)))].sort((a, b) => place(a) - place(b));
    const goes = (d: string) => (weekdayOf(d) === gone ? along(d) : d), ends = r.until || r.count ? undefined : addDays(start, 6 - place(weekdayOf(start)) + 7 * r.interval);
    const all = [...new Set([...days(r, start, ends)].map(goes))].sort(), last = all[all.length - 1], rule = { ...r, byDay: next.map((day) => ({ day })), ...(r.until ? { until: last } : r.count ? { count: all.length } : {}) };
    // (in its first week or its last it may have days now that there were none for: no rule says that)
    return last && [...days(rule, all[0], last)].join() === all.join() ? { rule, start: all[0], goes } : null;
  }
  const months = (yearOf(to) - yearOf(from)) * 12 + monthOf(to) - monthOf(from), later = (d: string) => addMonths(d.slice(0, 8) + "01", months);
  // (each in its own month. An end goes with the last one: the second Tuesday and the third Thursday aren't always as far apart)
  const begin = (rule: Rule): Moved | null => {
    const goes = (d: string) => dayIn(rule, later(d), to); let last = ""; if (r.until) for (const d of days(r, start)) last = d;
    for (const d of days({ ...rule, count: undefined, until: undefined }, later(start), addDays(later(start), 366 * 9))) return { rule: last ? { ...rule, until: goes(last) ?? along(r.until!) } : rule, start: d, goes };
    return null;
  };
  if (r.freq === "MONTHLY" && r.byMonth) return null;
  if (r.freq === "YEARLY" && ((r.byMonth?.length ?? 1) > 1 || r.interval > 1 && yearOf(to) !== yearOf(from))) return null;
  const month = r.byMonth ? { byMonth: [monthOf(to)] } : {};
  if (r.byDay) {
    if (r.byDay.length > 1 || r.byMonthDay || !(r.byDay[0].nth ?? r.bySetPos)) return null;
    const week = Math.ceil(domOf(to) / 7), last = domOf(to) + 7 > lengthOf(yearOf(to), monthOf(to));
    const nth = ((r.byDay[0].nth ?? r.bySetPos)! < 0 && last) || week === 5 ? -1 : week;
    return begin({ ...r, ...month, bySetPos: undefined, byDay: [{ nth, day: weekdayOf(to) }] });
  }
  if ((r.byMonthDay?.length ?? 1) > 1 || r.bySetPos) return null;
  const end = (r.byMonthDay?.[0] ?? 1) < 0 && domOf(to) === lengthOf(yearOf(to), monthOf(to));
  return begin({ ...r, ...(r.freq === "YEARLY" ? { byMonth: [monthOf(to)] } : {}), byMonthDay: [end ? -1 : domOf(to)] });
}

// ---------- Outlook ----------
const NAMES = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"], INDEX = ["first", "second", "third", "fourth"];
/** learn.microsoft.com/graph/api/resources/patternedrecurrence. null: Outlook has no such rule. */
export function toGraph(r: Rule, start: string): { pattern: Record<string, unknown>; range: Record<string, unknown> } | null {
  const range = r.until ? { type: "endDate", startDate: start, endDate: r.until } : r.count ? { type: "numbered", startDate: start, numberOfOccurrences: r.count } : { type: "noEnd", startDate: start };
  const interval = r.interval, week = { firstDayOfWeek: NAMES[r.wkst ?? 1] };
  if (r.freq === "DAILY") return r.byMonth || r.byMonthDay || (r.byDay && interval > 1) ? null : { pattern: r.byDay ? { type: "weekly", interval: 1, daysOfWeek: r.byDay.map((d) => NAMES[d.day]), ...week } : { type: "daily", interval }, range };
  if (r.freq === "WEEKLY") return { pattern: { type: "weekly", interval, daysOfWeek: (r.byDay ?? [{ day: weekdayOf(start) }]).map((d) => NAMES[d.day]), ...week }, range };
  if ((r.byMonth?.length ?? 1) > 1 || (r.freq === "MONTHLY" && r.byMonth)) return null;
  const kind = r.freq === "MONTHLY" ? "Monthly" : "Yearly", month = r.freq === "YEARLY" ? { month: r.byMonth?.[0] ?? monthOf(start) } : {};
  if (r.byDay) {
    const nth = r.bySetPos ?? (r.byDay.length === 1 ? r.byDay[0].nth : undefined);
    if (r.byMonthDay || !nth || nth > 4 || nth < -1 || (r.bySetPos && r.byDay.some((d) => d.nth))) return null;
    return { pattern: { type: `relative${kind}`, interval, daysOfWeek: r.byDay.map((d) => NAMES[d.day]), index: nth === -1 ? "last" : INDEX[nth - 1], ...month }, range };
  }
  const date = r.byMonthDay?.[0] ?? domOf(start);
  if ((r.byMonthDay?.length ?? 1) > 1 || r.bySetPos || date < -1) return null;
  return { pattern: { type: `absolute${kind}`, interval, dayOfMonth: date === -1 ? 31 : date, ...month }, range };   // (Outlook takes the last day where there's no 31st)
}
export function fromGraph(raw: unknown): { rule: Rule; start: string } | null {
  const g = raw as { pattern?: Record<string, unknown>; range?: Record<string, unknown> } | null, p = g?.pattern, e = g?.range;
  if (!p || !e || !validDay(e.startDate)) return null;
  const on = (Array.isArray(p.daysOfWeek) ? p.daysOfWeek : []).map((d) => NAMES.indexOf(String(d).toLowerCase())).filter((d) => d >= 0);
  const interval = Number(p.interval) || 1, wk = NAMES.indexOf(String(p.firstDayOfWeek ?? "").toLowerCase()), type = String(p.type);
  let rule: Rule;
  const nth = p.index === "last" ? -1 : INDEX.indexOf(String(p.index ?? "first")) + 1, which = on.length === 1 ? { byDay: [{ nth, day: on[0] }] } : { byDay: on.map((day) => ({ day })), bySetPos: nth };
  const date = { byMonthDay: [Number(p.dayOfMonth) === 31 && type === "absoluteMonthly" ? -1 : Number(p.dayOfMonth) || domOf(String(e.startDate))] }, month = { byMonth: [Number(p.month) || monthOf(String(e.startDate))] };
  if (type === "daily") rule = { freq: "DAILY", interval };
  else if (type === "weekly" && on.length) rule = { freq: "WEEKLY", interval, byDay: on.map((day) => ({ day })), ...(wk >= 0 ? { wkst: wk } : {}) };
  else if (type === "absoluteMonthly") rule = { freq: "MONTHLY", interval, ...date };
  else if (type === "relativeMonthly" && on.length && nth) rule = { freq: "MONTHLY", interval, ...which };
  else if (type === "absoluteYearly") rule = { freq: "YEARLY", interval, ...month, ...date };
  else if (type === "relativeYearly" && on.length && nth) rule = { freq: "YEARLY", interval, ...month, ...which };
  else return null;
  if (e.type === "endDate" && validDay(e.endDate)) rule.until = String(e.endDate);
  if (e.type === "numbered" && Number(e.numberOfOccurrences) > 0) rule.count = Number(e.numberOfOccurrences);
  return { rule, start: String(e.startDate) };
}
