/* ============================================================
   KANBO — Calendar: times in words, and words read as times (pure).
   ============================================================ */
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

/** what a title says of when: a reader of its own */
export { titleWhen as quickWhen } from "./titleWhen";

/** what else is on between two moments */
export function clashWords(start: number, end: number, busy: (Span & { title: string })[]): string {
  const hit = busy.filter((b) => b.start < end && b.end > start).map((b) => b.title);
  return !hit.length ? "" : `At the same time as ${hit[0]}${hit.length === 2 ? ` and ${hit[1]}` : hit.length > 2 ? ` and ${hit.length - 1} others` : ""}`;
}
/** a name inside a sentence: a long one ends after a word, so the sentence can still be read to its end */
export const inShort = (title: string, most = 48): string => { const t = title.trim() || "No title"; if (t.length <= most) return t; const cut = t.slice(0, most + 1), at = cut.lastIndexOf(" "); return `${(at > most / 2 ? cut.slice(0, at) : t.slice(0, most)).replace(/[\s,;:.–-]+$/, "")}…`; };
