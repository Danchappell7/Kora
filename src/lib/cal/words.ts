/* ============================================================
   KANBO — Calendar: times in words, and words read as times (pure).
   ============================================================ */
import { parseTask, tidyTitle } from "../nlp";
import { clock, dayAt, daysFrom, dayShort, minuteAt, offsetAt } from "./days";

/** "Today", "Tue 5 Jan", "Wed 5 Jan 2028" */
export function dayWords(day: string, today: string): string {
  const n = daysFrom(today, day);
  return n === 0 ? "Today" : n === 1 ? "Tomorrow" : n === -1 ? "Yesterday" : day.slice(0, 4) === today.slice(0, 4) ? dayShort(day) : `${dayShort(day)} ${day.slice(0, 4)}`;
}
interface Span { start: number; end: number }
/** "10:00 to 11:00" */
export const timeWords = (start: number, end: number, zone: string, twelve = false): string => {
  const a = clock(minuteAt(start, zone), twelve);
  return end > start ? `${a} to ${clock(minuteAt(end, zone), twelve)}` : a;
};
/** "Today, 10:00 to 11:00" · "Tue 5 Jan, all day" · "Tue 5 Jan to Thu 7 Jan" */
export function whenWords(b: Span & { allDay: boolean }, zone: string, o: { today: string; twelve?: boolean }): string {
  const first = dayAt(b.start, zone), last = dayAt(Math.max(b.start, b.end - 1), zone), d = dayWords(first, o.today);
  if (b.allDay) return first === last ? `${d}, all day` : `${d} to ${dayWords(last, o.today)}`;
  if (first === last) return `${d}, ${timeWords(b.start, b.end, zone, o.twelve)}`;
  return `${d}, ${clock(minuteAt(b.start, zone), o.twelve)} to ${dayWords(dayAt(b.end, zone), o.today)}, ${clock(minuteAt(b.end, zone), o.twelve)}`;
}
/** "1 hr 30 min" */
export function lengthWords(min: number): string {
  const d = Math.floor(min / 1440), h = Math.floor((min % 1440) / 60), m = Math.round(min % 60);
  return [d ? `${d} day${d === 1 ? "" : "s"}` : "", h ? `${h} hr` : "", m ? `${m} min` : ""].filter(Boolean).join(" ") || "0 min";
}
/** "In 5 min" · "Now, until 11:00" */
export function soonWords(b: Span, now: number, zone: string, twelve = false): string {
  if (b.end <= now) return "Over";
  return b.start <= now ? `Now, until ${clock(minuteAt(b.end, zone), twelve)}` : `In ${lengthWords(Math.ceil((b.start - now) / 60_000))}`;
}
/** from ten minutes before until it's over */
export const mayJoin = (b: Span, now: number): boolean => now >= b.start - 600_000 && now < b.end;

/** "9", "930", "14:30", "2.15pm", "noon": its minute, or null */
export function readClock(text: string): number | null {
  const s = text.trim().toLowerCase().replace(/^at\s+/, "");
  if (s === "noon" || s === "midday") return 720;
  if (s === "midnight") return 0;
  // ("half 2", "quarter to 3pm")
  const part = /^(half|quarter)\s*(past|to)?\s+(\d{1,2})\s*(a|p|am|pm)?$/.exec(s);
  if (part && (part[1] === "half" ? part[2] !== "to" : part[2])) { const at = readClock(part[3] + (part[4] ?? "")); return at === null ? null : (at + (part[1] === "half" ? 30 : part[2] === "to" ? 1425 : 15)) % 1440; }
  const m = /^(\d{1,2})(?:[:.h]?(\d{2}))?\s*(a|p|am|pm)?$/.exec(s); if (!m) return null;
  let h = +m[1]; const min = m[2] ? +m[2] : 0;
  if (min > 59) return null;
  if (m[3]) { if (h < 1 || h > 12) return null; h = (h % 12) + (m[3][0] === "p" ? 12 : 0); }
  return h > 23 ? null : h * 60 + min;
}
/** The same as it's typed into a box, where "2" has no am or pm: one to six is the afternoon, as it is in a title, and an end (after: where it
 *  starts) is the next such time. "02:00" and "2am" are what they say */
export function typedClock(text: string, after?: number): number | null {
  const m = readClock(text), s = text.trim().toLowerCase().replace(/^at\s+/, "");
  if (m === null || m < 60 || m >= 780 || /^0|[ap]m?$|noon|midday/.test(s)) return m;
  if (after === undefined) return m < 420 ? m + 720 : m;
  const early = m % 720; return early > after ? early : early + 720 > after ? early + 720 : early;
}

/* ---- zones ---- */
// (the towns people look for, where the zone is called after another one)
const ALSO: Record<string, string> = {
  "Asia/Kolkata": "Mumbai Bombay Delhi Bangalore India", "America/Los_Angeles": "San Francisco Seattle Pacific", "America/New_York": "Boston Washington Miami Eastern", "America/Chicago": "Texas Dallas Austin Central",
  "America/Denver": "Mountain", "Asia/Shanghai": "Beijing China", "Asia/Dubai": "Abu Dhabi UAE", "Europe/London": "UK England Britain", "Australia/Sydney": "Canberra", "Asia/Tokyo": "Japan", "America/Toronto": "Ottawa Montreal", "Europe/Zurich": "Geneva", "Africa/Johannesburg": "Cape Town", "Asia/Jerusalem": "Tel Aviv", "Asia/Ho_Chi_Minh": "Hanoi Saigon",
};
const SAME: Record<string, string> = { "Asia/Calcutta": "Asia/Kolkata", "Asia/Saigon": "Asia/Ho_Chi_Minh", "America/Buenos_Aires": "America/Argentina/Buenos_Aires", "Asia/Katmandu": "Asia/Kathmandu", "Europe/Kiev": "Europe/Kyiv", "Asia/Rangoon": "Asia/Yangon" };
export const zoneName = (z: string): string => (SAME[z] ?? z).split("/").pop()!.replace(/_/g, " ");
export function zoneOffset(z: string, at: number): string {
  const o = offsetAt(at, z), a = Math.abs(o);
  return o ? `GMT${o < 0 ? "-" : "+"}${Math.floor(a / 60)}${a % 60 ? `:${String(a % 60).padStart(2, "0")}` : ""}` : "GMT";
}
export const zoneWords = (z: string, at: number): string => `${zoneName(z)}, ${zoneOffset(z, at)}`;
let every: string[] | null = null;
function allZones(): string[] {
  if (every) return every;
  const ask = (Intl as unknown as { supportedValuesOf?(k: string): string[] }).supportedValuesOf;
  let some: string[] = [];
  try { some = ask?.("timeZone") ?? []; } catch { /* an old browser: the ones people look for */ }
  if (!some.length) some = [...Object.keys(ALSO), "Europe/Paris", "Europe/Berlin", "Europe/Madrid", "Europe/Lisbon", "Europe/Dublin", "Europe/Athens", "Asia/Singapore", "Asia/Hong_Kong", "Pacific/Auckland"];
  return (every = [...new Set(["UTC", ...some.filter((z) => z.includes("/") && !z.startsWith("Etc/")).map((z) => SAME[z] ?? z)])].sort((a, b) => zoneName(a).localeCompare(zoneName(b))));
}
export function zoneChoices(q: string, at: number): { zone: string; name: string; offset: string }[] {
  const plain = (s: string) => s.toLowerCase().replace(/[_/]/g, " "), want = plain(q.trim());
  return allZones().map((zone) => ({ zone, name: zoneName(zone), offset: zoneOffset(zone, at) }))
    .map((z) => ({ z, rank: !want ? 1 : plain(z.name).startsWith(want) ? 3 : plain(`${z.zone} ${ALSO[z.zone] ?? ""}`).includes(want) ? 2 : z.offset.toLowerCase() === want.replace(/\s/g, "") || z.offset.toLowerCase() === `gmt${want}` ? 1 : 0 }))
    .filter((x) => x.rank).sort((a, b) => b.rank - a.rank).map((x) => x.z);
}

const CLOCK = String.raw`(noon|midday|midnight|\d{1,2}(?:[:.]\d{2})?\s*(?:am|pm|a\.m\.|p\.m\.)?)`;
const RANGE = new RegExp(String.raw`(^|[\s(,])((?:at|from)\s+)?${CLOCK}\s*(?:-|–|—|to(?=\s)|till?(?=\s)|until(?=\s))\s*${CLOCK}(?![\p{L}\p{N}_'’:.-]*[\p{L}\p{N}])`, "giu");
/** one end of it. sure: it says which half of the day it's in */
function endOf(words: string): { at: number; twelve: boolean; sure: boolean } | null {
  const w = words.toLowerCase().trim(); if (w === "noon" || w === "midday") return { at: 720, twelve: true, sure: true }; if (w === "midnight") return { at: 0, twelve: true, sure: true };
  const [, h, m, half] = /^(\d{1,2})(?:[:.](\d{2}))?\s*([ap])?/.exec(w)!, hour = +h, min = +(m ?? 0); if (min > 59 || hour > 23 || (half && (hour < 1 || hour > 12))) return null;
  return half ? { at: (hour % 12) * 60 + min + (half === "p" ? 720 : 0), twelve: true, sure: true } : { at: hour * 60 + min, twelve: hour >= 1 && hour <= 12, sure: false };
}
/** "2-4pm", "7pm to 11pm", "10am to noon", "at 2-4", "14:00-15:30". Two numbers that say nothing of a time ("rooms 2-4") are left alone */
function rangeIn(title: string): { said: string; from: number; to: number; minute: number; length: number } | null {
  for (const m of title.matchAll(RANGE)) {
    const a = endOf(m[3]), b = endOf(m[4]), at = /^at/i.test(m[2] ?? ""); if (!a || !b || !(a.sure || b.sure || at || /\d:\d/.test(m[0]))) continue;
    let start = a.at, end = b.at;
    // (the one that doesn't say takes the other's half of the day, if that leaves them in order)
    if (!a.sure && b.sure && a.twelve) { const last = end || 1440, near = (start % 720) + (last > 720 || end === 720 ? 720 : 0); start = near < last ? near : near % 720; }
    else if (!a.sure && !b.sure && at && !/[:.]/.test(m[3]) && start >= 60 && start <= 360) start += 720;   // ("at 2" is the afternoon: lib/nlp)
    if (!b.sure && b.twelve) { const near = (end % 720) + (start >= 720 ? 720 : 0); end = !a.sure && end > start ? end : near > start ? near : (near + 720) % 1440; }
    const length = end > start ? end - start : end - start + 1440, from = m.index! + m[1].length; if (length > 16 * 60) continue;
    return { said: m[0].slice(m[1].length).trim(), from, to: m.index! + m[0].length, minute: start, length };
  }
  return null;
}

/** "lunch with Ada 1pm": what Kanbo's own reader of quick words (lib/nlp) finds of a day, a time and a length. null: nothing, or
 *  nothing but that. */
export function quickWhen(title: string, today: string): { title: string; day?: string; minute?: number; length?: number; said: string[] } | null {
  if (!title.trim()) return null;
  // (that reader counts from a Date at this device's midnight: only its day is read)
  const day = new Date(+today.slice(0, 4), +today.slice(5, 7) - 1, +today.slice(8, 10)), range = rangeIn(title);
  if (range) {
    const rest = tidyTitle(`${title.slice(0, range.from)} ${title.slice(range.to)}`.replace(/\(\s*\)/g, " ")), d = parseTask(rest, { kinds: ["date"], today: day }), on = d.spans.filter((s) => s.kind === "date");
    if (!d.title.trim()) return null;
    return { title: on.length ? d.title : rest, ...(on.length && d.dueDate ? { day: d.dueDate.slice(0, 10) } : {}), minute: range.minute, length: range.length, said: [range.said, ...on.map((s) => rest.slice(s.start, s.end).trim())] };
  }
  const p = parseTask(title, { kinds: ["date", "time", "duration"], today: day });
  const said = p.spans.filter((s) => s.kind === "date" || s.kind === "time" || s.kind === "duration"), minute = p.dueTime ? readClock(p.dueTime) : null;
  if (!said.length || !p.title.trim()) return null;
  const date = said.some((s) => s.kind === "date");
  return { title: p.title, ...(date && p.dueDate ? { day: p.dueDate.slice(0, 10) } : {}), ...(minute != null ? { minute } : {}), ...(p.focusMin ? { length: p.focusMin } : {}), said: said.map((s) => title.slice(s.start, s.end).trim()) };
}

/** what else is on between two moments */
export function clashWords(start: number, end: number, busy: (Span & { title: string })[]): string {
  const hit = busy.filter((b) => b.start < end && b.end > start).map((b) => b.title);
  return !hit.length ? "" : `At the same time as ${hit[0]}${hit.length === 2 ? ` and ${hit[1]}` : hit.length > 2 ? ` and ${hit.length - 1} others` : ""}`;
}
