// ============================================================
// KANBO — days, minutes and time zones, for booking links on the server.
// The same as src/lib/cal/days.ts, which is where it's explained and kept: a
// function is deployed with what's under supabase/functions and nothing else.
// bookingDays.test.ts holds the two together. Pure.
// ============================================================
const MIN = 60_000, DAY_MIN = 24 * 60;

export const isZone = (z: unknown): z is string => {
  if (typeof z !== "string" || !z || z.length > 64) return false;
  try { new Intl.DateTimeFormat("en-GB", { timeZone: z }); return true; } catch { return false; }
};
const formats = new Map<string, Intl.DateTimeFormat>(), offsets = new Map<string, number>();
const format = (zone: string) => {
  let f = formats.get(zone);
  if (!f) { f = new Intl.DateTimeFormat("en-GB", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }); formats.set(zone, f); }
  return f;
};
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
export const dayAt = (ms: number, zone: string): string => dayFrom(ms + offsetAt(ms, zone) * MIN);
export const minuteAt = (ms: number, zone: string): number => { const m = Math.floor((ms + offsetAt(ms, zone) * MIN) / MIN); return ((m % DAY_MIN) + DAY_MIN) % DAY_MIN; };
export const addDays = (day: string, n: number): string => dayFrom(utcOf(day) + n * DAY_MIN * MIN);
export const daysFrom = (a: string, b: string): number => Math.round((utcOf(b) - utcOf(a)) / (DAY_MIN * MIN));
/** 0 = Sunday */
export const weekdayOf = (day: string): number => new Date(utcOf(day)).getUTCDay();

export function instantOf(day: string, minute: number, zone: string): number {
  const wall = utcOf(day) + minute * MIN;
  const a = offsetAt(wall, zone), first = wall - a * MIN, b = offsetAt(first, zone);
  if (a === b) { const before = offsetAt(first - 3 * 60 * MIN, zone); const early = wall - before * MIN; return before > a && offsetAt(early, zone) === before ? early : first; }
  const second = wall - b * MIN;
  if (offsetAt(second, zone) === b) return second;
  return wall - Math.min(a, b) * MIN;
}
