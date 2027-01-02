/* ============================================================
   KANBO — Calendar: days, minutes and time zones (pure).
   A day is "YYYY-MM-DD", a minute counts from that day's midnight,
   and both mean something only in a zone. An instant is ms.
   The clock going forward or back is handled here and nowhere else:
   a minute that doesn't exist becomes the one after the gap, and one
   that comes twice is the first of the two.
   ============================================================ */

const MIN = 60_000;
export const DAY_MIN = 24 * 60;

export const localZone = (): string => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; } catch { return "UTC"; } };
export const isZone = (z: unknown): z is string => { if (typeof z !== "string" || !z) return false; try { new Intl.DateTimeFormat("en-GB", { timeZone: z }); return true; } catch { return false; } };

const formats = new Map<string, Intl.DateTimeFormat>();
const format = (zone: string) => {
  let f = formats.get(zone);
  if (!f) { f = new Intl.DateTimeFormat("en-GB", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }); formats.set(zone, f); }
  return f;
};
// (zones only change their clocks on a quarter hour, so the quarter's answer is good for all of it)
const offsets = new Map<string, number>();
/** minutes east of Greenwich in a zone at an instant (London in July: 60) */
export function offsetAt(ms: number, zone: string): number {
  const quarter = Math.floor(ms / (15 * MIN)), key = zone + quarter, had = offsets.get(key);
  if (had !== undefined) return had;
  const at = quarter * 15 * MIN, p: Record<string, number> = {};
  for (const x of format(zone).formatToParts(at)) if (x.type !== "literal") p[x.type] = +x.value;
  const off = Math.round((Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - at) / MIN);
  if (offsets.size > 20_000) offsets.clear();
  offsets.set(key, off);
  return off;
}

const pad = (n: number) => String(n).padStart(2, "0");
const utcOf = (day: string) => Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10));
const dayFrom = (utc: number) => { const d = new Date(utc); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`; };
export const isDay = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && dayFrom(utcOf(s)) === s;

/** the day an instant falls on, and its minute */
export const dayAt = (ms: number, zone: string): string => dayFrom(ms + offsetAt(ms, zone) * MIN);
export const minuteAt = (ms: number, zone: string): number => { const m = Math.floor((ms + offsetAt(ms, zone) * MIN) / MIN); return ((m % DAY_MIN) + DAY_MIN) % DAY_MIN; };

/** the instant of a minute on a day (minutes past midnight's end run into the next day) */
export function instantOf(day: string, minute: number, zone: string): number {
  const wall = utcOf(day) + minute * MIN;
  const a = offsetAt(wall, zone), first = wall - a * MIN, b = offsetAt(first, zone);
  if (a === b) { const before = offsetAt(first - 3 * 60 * MIN, zone); const early = wall - before * MIN; return before > a && offsetAt(early, zone) === before ? early : first; }
  const second = wall - b * MIN;
  if (offsetAt(second, zone) === b) return second;
  return wall - Math.min(a, b) * MIN;   // (the clock went over it: as far after the gap as it is into it)
}

export const addDays = (day: string, n: number): string => dayFrom(utcOf(day) + n * DAY_MIN * MIN);
export const daysFrom = (a: string, b: string): number => Math.round((utcOf(b) - utcOf(a)) / (DAY_MIN * MIN));
/** 0 = Sunday */
export const weekdayOf = (day: string): number => new Date(utcOf(day)).getUTCDay();
export const isWeekend = (day: string): boolean => { const d = weekdayOf(day); return d === 0 || d === 6; };
export const weekStartOf = (day: string, startsOn = 1): string => addDays(day, -((weekdayOf(day) - startsOn + 7) % 7));
/** ISO week number (the week a year's first Thursday is in is 1) */
export function weekNumber(day: string): number {
  const thursday = addDays(weekStartOf(day, 1), 3);
  return 1 + Math.floor(daysFrom(`${thursday.slice(0, 4)}-01-01`, thursday) / 7);
}
/** the number for a row of days: its Thursday's, also when weeks begin on a Saturday or a Sunday */
export const weekOfDays = (days: string[]): number => weekNumber(days.find((d) => weekdayOf(d) === 4) ?? days[0]);
/** so many days on or back, weekends not counted */
export function addWorkdays(day: string, n: number): string { let d = day; for (let left = Math.abs(n); left > 0;) { d = addDays(d, Math.sign(n)); if (!isWeekend(d)) left--; } return d; }
export const monthOf = (day: string): string => day.slice(0, 7);
export const addMonths = (day: string, n: number): string => {
  const d = new Date(Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1 + n, 1)), last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(Math.min(+day.slice(8, 10), last))}`;
};
/** the whole weeks a month is drawn with */
export function monthGrid(day: string, startsOn = 1): string[] {
  const first = weekStartOf(monthOf(day) + "-01", startsOn), last = addDays(addMonths(monthOf(day) + "-01", 1), -1);
  const n = Math.ceil((daysFrom(first, last) + 1) / 7) * 7;
  return Array.from({ length: n }, (_, i) => addDays(first, i));
}

const WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"], WD_LONG = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MON_LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export const weekdayShort = (day: string) => WD[weekdayOf(day)];
/** "Fri 1 Jan" · "Friday 1 January" · "January 2027" */
export const dayShort = (day: string) => `${WD[weekdayOf(day)]} ${+day.slice(8, 10)} ${MON[+day.slice(5, 7) - 1]}`;
export const dayFull = (day: string) => `${WD_LONG[weekdayOf(day)]} ${+day.slice(8, 10)} ${MON_LONG[+day.slice(5, 7) - 1]}`;
export const monthFull = (day: string) => `${MON_LONG[+day.slice(5, 7) - 1]} ${day.slice(0, 4)}`;
/** the month some days are in: "January 2027", or "Dec – Jan 2027" when they're in two */
export const monthsFull = (first: string, last: string) => (first.slice(0, 7) === last.slice(0, 7) ? monthFull(first) : `${MON[+first.slice(5, 7) - 1]} – ${MON[+last.slice(5, 7) - 1]} ${last.slice(0, 4)}`);
/** The same on a phone, where there's room for some ten letters: "January", "Dec – Jan". With a year only where it isn't this one, "Jan 2028" */
export function monthsShort(first: string, last: string, today: string): string {
  const mon = (d: string) => MON[+d.slice(5, 7) - 1], now = (d: string) => d.slice(0, 4) === today.slice(0, 4);
  return first.slice(0, 7) !== last.slice(0, 7) && (now(first) || now(last)) ? `${mon(first)} – ${mon(last)}` : now(first) ? MON_LONG[+first.slice(5, 7) - 1] : `${mon(first)} ${first.slice(0, 4)}`;
}

/** And in three, where even that is too much: the month the days begin in */
export const monthsLeast = (first: string) => MON[+first.slice(5, 7) - 1];

/** "09:30", or "9:30 AM" (and "9 AM") with twelve hours */
export function clock(minute: number, twelve = false): string {
  const m = ((Math.round(minute) % DAY_MIN) + DAY_MIN) % DAY_MIN, h = Math.floor(m / 60), r = m % 60;
  return twelve ? `${h % 12 || 12}${r ? ":" + pad(r) : ""} ${h < 12 ? "AM" : "PM"}` : `${pad(h)}:${pad(r)}`;
}
