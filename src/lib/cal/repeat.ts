/* ============================================================
   KANBO — Calendar: how something repeats (pure). Both providers'
   rules come as an RRULE: read into what the form can change, said in
   words, and written back. A rule the form has no fields for is said
   as well as it can be and left as it is (`fixed`).
   ============================================================ */
import { addDays, addMonths, dayAt, instantOf, isDay, isWeekend, monthOf, weekdayOf } from "./days";

export interface Repeat {
  every: "day" | "week" | "month" | "year";
  /** every so many of them */
  n: number;
  /** week: the days (0 = Sunday) */
  on?: number[];
  /** month: a day of it (-1: its last), or the nth of a weekday (-1: the last) */
  by?: { day: number } | { nth: number; weekday: number };
  until?: string; count?: number;
  /** the day a week starts on, where the rule says so */
  wkst?: number;
  /** there are words for it, but no fields: it can be replaced, not adjusted */
  fixed?: true;
  /** those words, without "Every month" before them */
  said?: string;
}
const CODES = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
const NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const FREQ: Record<string, Repeat["every"]> = { DAILY: "day", WEEKLY: "week", MONTHLY: "month", YEARLY: "year" };
const KNOWN = new Set(["FREQ", "INTERVAL", "BYDAY", "BYMONTHDAY", "BYMONTH", "BYSETPOS", "UNTIL", "COUNT", "WKST"]);

const mondayFirst = (a: number, b: number) => ((a + 6) % 7) - ((b + 6) % 7);
export const ordinal = (n: number): string => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] ?? "th"}`;
const nthWords = (n: number) => (n === -1 ? "last" : n < 0 ? `${ordinal(-n)} last` : ordinal(n));
const list = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
const isSet = (xs: number[], want: number[]) => xs.length === want.length && want.every((d) => xs.includes(d));
const WEEKDAYS = [1, 2, 3, 4, 5];
export const longDay = (day: string) => `${+day.slice(8, 10)} ${MONTHS[+day.slice(5, 7) - 1]}`;

/** null: there's nothing here Kanbo has words for */
export function parseRepeat(rule: string | null | undefined, day: string, zone: string): Repeat | null {
  // (Google sends the lines of a series as they are: the rule, and the days left out of it)
  const lines = (rule ?? "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean), rules = lines.filter((l) => !/^(EXDATE|DTSTART)/i.test(l));
  if (rules.length !== 1 || /^(RDATE|EXRULE)/i.test(rules[0])) return null;
  const p: Record<string, string> = {};
  for (const part of rules[0].replace(/^RRULE:/i, "").split(";").filter(Boolean)) { const [k, v] = part.split("="); if (!v || !KNOWN.has(k.toUpperCase())) return null; p[k.toUpperCase()] = v.toUpperCase(); }
  const every = FREQ[p.FREQ], n = p.INTERVAL ? +p.INTERVAL : 1;
  if (!every || !Number.isInteger(n) || n < 1) return null;
  const out: Repeat = { every, n };
  if (p.WKST) { const w = CODES.indexOf(p.WKST); if (w >= 0) out.wkst = w; }
  if (p.COUNT) { const c = +p.COUNT; if (!Number.isInteger(c) || c < 1) return null; out.count = c; }
  if (p.UNTIL) {
    const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z?))?$/.exec(p.UNTIL); if (!m) return null;
    out.until = m[7] ? dayAt(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]), zone) : `${m[1]}-${m[2]}-${m[3]}`;
    if (!isDay(out.until)) return null;
  }
  const days: { n: number; d: number }[] = [];
  for (const x of p.BYDAY?.split(",") ?? []) { const m = /^([+-]?\d{1,2})?(SU|MO|TU|WE|TH|FR|SA)$/.exec(x); if (!m) return null; days.push({ n: m[1] ? +m[1] : 0, d: CODES.indexOf(m[2]) }); }
  const on = [...new Set(days.map((x) => x.d))].sort(mondayFirst), dates = p.BYMONTHDAY?.split(",").map(Number) ?? [];
  if (dates.some((d) => !Number.isInteger(d) || !d || Math.abs(d) > 31)) return null;
  const pos = p.BYSETPOS ? +p.BYSETPOS : 0, month = p.BYMONTH ? +p.BYMONTH : 0;
  if (!Number.isInteger(pos) || !Number.isInteger(month) || month < 0 || month > 12) return null;
  const dateWords = () => `on the ${list(dates.map((d) => (d === -1 ? "last day" : nthWords(d))))}`;

  if (every === "day" || every === "week") {
    if (dates.length || month || pos || days.some((x) => x.n)) return null;
    if (every === "day" && on.length) { if (n !== 1) return null; out.every = "week"; }   // (every day, but only these: every week on them)
    if (out.every === "week") out.on = on.length ? on : [weekdayOf(day)];
    return out;
  }
  if (every === "month") {
    if (month || (dates.length && days.length)) return null;
    if (dates.length > 1) return { ...out, fixed: true, said: dateWords() };
    if (!days.length) return pos ? null : { ...out, by: { day: dates[0] ?? +day.slice(8, 10) } };
    if (days.length === 1) { const nth = days[0].n || pos; return !nth || (days[0].n && pos) ? null : { ...out, by: { nth, weekday: days[0].d } }; }
    if (!pos || days.some((x) => x.n)) return null;
    const what = isSet(on, WEEKDAYS) ? "weekday" : isSet(on, [0, 6]) ? "weekend day" : on.length === 7 ? "day" : null;
    return what ? { ...out, fixed: true, said: `on the ${nthWords(pos)} ${what}` } : null;
  }
  const its = MONTHS[(month || +day.slice(5, 7)) - 1];
  if (days.length) { const nth = days[0].n || pos; return days.length > 1 || dates.length || !nth || !month ? null : { ...out, fixed: true, said: `on the ${nthWords(nth)} ${NAMES[days[0].d]} of ${its}` }; }
  if (dates.length > 1 || pos) return null;
  const date = dates[0] ?? +day.slice(8, 10);
  return month && (month !== +day.slice(5, 7) || date !== +day.slice(8, 10)) ? { ...out, fixed: true, said: date > 0 ? `on ${date} ${its}` : `on the last day of ${its}` } : out;
}

/** "Every 2 weeks on Monday and Thursday, until 3 March 2027" */
export function sayRepeat(r: Repeat, day: string): string {
  const some = (one: string) => (r.n === 1 ? `Every ${one}` : `Every ${r.n} ${one}s`);
  let s: string;
  if (r.said) s = `${some(r.every)} ${r.said}`;
  else if (r.every === "day") s = some("day");
  else if (r.every === "week") { const on = [...(r.on ?? [weekdayOf(day)])].sort(mondayFirst); s = r.n === 1 && isSet(on, WEEKDAYS) ? "Every weekday" : r.n === 1 && on.length === 7 ? "Every day" : `${some("week")} on ${list(on.map((d) => NAMES[d]))}`; }
  else if (r.every === "month") { const by = r.by ?? { day: +day.slice(8, 10) }; s = `${some("month")} on the ${"day" in by ? (by.day === -1 ? "last day" : nthWords(by.day)) : `${nthWords(by.nth)} ${NAMES[by.weekday]}`}`; }
  else s = `${some("year")} on ${longDay(day)}`;
  return s + (r.until ? `, until ${longDay(r.until)} ${r.until.slice(0, 4)}` : r.count ? `, ${r.count === 1 ? "once" : `${r.count} times`}` : "");
}
export function repeatWords(rule: string | null | undefined, day: string, zone: string): string {
  if (!rule?.trim()) return "Doesn't repeat";
  const r = parseRepeat(rule, day, zone);
  return r ? sayRepeat(r, day) : "Repeats in its own way";
}

export function buildRepeat(r: Repeat, zone: string, allDay = false): string {
  const out = [`FREQ=${Object.keys(FREQ).find((k) => FREQ[k] === r.every)!}`];
  if (r.wkst !== undefined) out.push(`WKST=${CODES[r.wkst]}`);
  if (r.n > 1) out.push(`INTERVAL=${r.n}`);
  if (r.every === "week" && r.on?.length) out.push(`BYDAY=${[...r.on].sort(mondayFirst).map((d) => CODES[d]).join(",")}`);
  if (r.every === "month" && r.by) out.push("day" in r.by ? `BYMONTHDAY=${r.by.day}` : `BYDAY=${r.by.nth}${CODES[r.by.weekday]}`);
  // (the last moment of that day where it happens, said in Greenwich's time, as the standard has it)
  if (r.until) out.push(`UNTIL=${allDay ? r.until.replace(/-/g, "") : new Date(instantOf(addDays(r.until, 1), 0, zone) - 1000).toISOString().replace(/[-:]|\.\d+/g, "")}`);
  else if (r.count) out.push(`COUNT=${r.count}`);
  return out.join(";");
}

/** which of its weekday in the month a day is: the 1st to the 4th, or the last */
export function nthOf(day: string): { nth: number; weekday: number } {
  const last = monthOf(addDays(day, 7)) !== monthOf(day), nth = Math.ceil(+day.slice(8, 10) / 7);
  return { nth: last && nth > 4 ? -1 : nth, weekday: weekdayOf(day) };
}
const isLastDay = (day: string) => addDays(day, 1) === addMonths(monthOf(day) + "-01", 1);

export function commonRepeats(day: string): { label: string; rule: string | null }[] {
  const wd = weekdayOf(day), last = isLastDay(day);
  const some: Repeat[] = [
    { every: "day", n: 1 }, ...(isWeekend(day) ? [] : [{ every: "week" as const, n: 1, on: WEEKDAYS }]),
    { every: "week", n: 1, on: [wd] }, { every: "week", n: 2, on: [wd] },
    { every: "month", n: 1, by: { day: last ? -1 : +day.slice(8, 10) } }, { every: "month", n: 1, by: nthOf(day) }, { every: "year", n: 1 },
  ];
  return [{ label: "Doesn't repeat", rule: null }, ...some.map((r) => ({ label: sayRepeat(r, day), rule: buildRepeat(r, "UTC") }))];
}

/** the first day a rule has, from this one on: "every week on Tuesday", begun on a Monday, begins on the Tuesday (as the server would have it) */
export function firstOn(rule: string | null | undefined, day: string, zone: string): string {
  const r = parseRepeat(rule, day, zone); if (!r || r.fixed) return day;
  const has = (d: string): boolean => {
    if (r.every === "week") return !r.on?.length || r.on.includes(weekdayOf(d));
    if (r.every !== "month" || !r.by) return true;
    if ("day" in r.by) return r.by.day === -1 ? isLastDay(d) : +d.slice(8, 10) === r.by.day;
    return weekdayOf(d) === r.by.weekday && (r.by.nth === -1 ? monthOf(addDays(d, 7)) !== monthOf(d) : Math.ceil(+d.slice(8, 10) / 7) === r.by.nth);
  };
  for (let i = 0, d = day; i < 366 && !(r.until && d > r.until); i++, d = addDays(d, 1)) if (has(d)) return d;
  return day;
}

/** something that repeats goes to another day before it's made: "every week on Friday" goes with it */
export function followDay(rule: string | null | undefined, from: string, to: string, zone: string, allDay = false): string | null {
  if (!rule) return null;
  const r = parseRepeat(rule, from, zone);
  if (!r || r.fixed || from === to) return rule;
  if (r.every === "week" && r.on && !isSet(r.on, WEEKDAYS) && r.on.length < 7) r.on = [...new Set(r.on.map((d) => (d === weekdayOf(from) ? weekdayOf(to) : d)))];
  else if (r.every === "month" && r.by) r.by = "day" in r.by ? { day: isLastDay(to) && r.by.day === -1 ? -1 : +to.slice(8, 10) } : nthOf(to);
  else return rule;
  return buildRepeat(r, zone, allDay);
}
