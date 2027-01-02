/* ============================================================
   KANBO — booking links, as the page of one sees them: the calls to
   the `book` function (supabase/functions/book/handler.ts says what's
   asked and answered), the words for a time, and the file for
   somebody's own calendar. Plain fetch, without cookies or a session,
   and nothing from the app: whoever opens a link downloads this page
   only. Without a backend (the demo) the answers are made up here,
   with the same sums the server does.
   ============================================================ */
import { checkGuest, freeTimes, LIMITS, pageOf, SAYS, type Booked, type BookFailure, type BookingPage, type GuestField, type LinkRow, type Span } from "../../supabase/functions/_shared/booking.ts";
import { addDays, clock, dayAt, dayFull, instantOf, isZone, minuteAt, weekdayOf } from "./cal/days";
import { twelveHours } from "./bookingNotice";
import { siteOrigin } from "./native";

export { LIMITS, SAYS, twelveHours };
export type { Booked, BookFailure, BookingPage, GuestField };

/** booked: what has become of the booking, where the server says that with its no */
export type Failed = { ok: false; reason: BookFailure; message: string; fields?: Partial<Record<GuestField, string>>; unsure?: "slow" | "quick"; booked?: Booked };
export type Answer<T> = ({ ok: true } & T) | Failed;
export interface Guest { name: string; email: string; note: string; answer: string; website: string }

/** kanbo.co.uk/book/<code>, as it's given to somebody */
export const bookUrl = (code: string): string => `${siteOrigin().replace(/\/+$/, "")}/book/${code}`;

const base = (): string => ((import.meta.env?.VITE_SUPABASE_URL as string | undefined) ?? "").trim().replace(/\/+$/, "");
export const bookEndpoint = (): string => `${base()}/functions/v1/book`;
/** The preview, at /book/demo and /booking/demo; without a backend every address is one. */
export const isDemoBooking = (what: string): boolean => what === "demo" || !base();

/** 32 characters that the page makes up once: whoever asks again with it, because no answer came, gets the same booking. It's their own link then. */
export const newKey = (): string => { let out = ""; while (out.length < 32) for (const b of crypto.getRandomValues(new Uint8Array(40))) if (b < 252 && out.length < 32) out += "abcdefghijklmnopqrstuvwxyz0123456789"[b % 36]; return out; };

const failed = (reason: BookFailure, message: string = SAYS[reason], fields?: Failed["fields"]): Failed => ({ ok: false, reason, message, ...(fields ? { fields } : {}) });
async function call<T>(query: Record<string, string> | null, body?: Record<string, unknown>): Promise<Answer<T>> {
  const stop = new AbortController(), timer = setTimeout(() => stop.abort(), 25_000);
  try {
    const res = await fetch(bookEndpoint() + (query ? `?${new URLSearchParams(query)}` : ""), {
      ...(body ? { method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" } } : {}), credentials: "omit", cache: "no-store", signal: stop.signal,
    });
    const b = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (res.ok && b) return { ok: true, ...(b as T) };
    const reason = typeof b?.reason === "string" && Object.keys(SAYS).includes(b.reason) ? (b.reason as BookFailure) : res.status === 429 ? "rate_limited" : "unavailable";
    // (no reason in it: that wasn't the function but something on the way, which gave up waiting for it)
    return { ...failed(reason, typeof b?.error === "string" ? b.error : undefined, b?.fields as Failed["fields"]), ...(b?.booked ? { booked: b.booked as Booked } : {}), ...(!b?.reason && res.status >= 500 ? { unsure: "quick" } : reason === "busy" ? { unsure: "slow" } : {}) };
  } catch { return typeof navigator !== "undefined" && navigator.onLine === false ? failed("network") : { ...failed("unavailable"), unsure: stop.signal.aborted ? "slow" : "quick" }; } finally { clearTimeout(timer); }
}
/** The key of a booking that was asked for, until its answer is there, also when the page is loaded again meanwhile: it may have worked, and
 *  asking with the same one finds out. In this tab only. */
const keptAs = (code: string) => `kanbo:booking:${code}`;
export function keptKey(code: string): string | null { try { const k = sessionStorage.getItem(keptAs(code)); return k && /^[a-z0-9]{32}$/.test(k) ? k : null; } catch { return null; } }
export function keepKey(code: string, key: string | null): void { try { if (key && !isDemoBooking(code)) sessionStorage.setItem(keptAs(code), key); else sessionStorage.removeItem(keptAs(code)); } catch { /* not kept: the page still has it */ } }
/** how long is waited between two goes, and how long altogether: after one that was being dealt with, or after one that went nowhere */
export const patience = { pause: 3000, slow: 60_000, quick: 12_000 };
const UNSURE = "No answer came back, so we can’t say whether that went through. Try again in a minute: nothing is done twice.";
/** No answer doesn't mean it wasn't done, and by then somebody may have an invitation. So it's asked again until there is one: the server
 *  does none of these twice. */
async function surely<T>(body: Record<string, unknown>): Promise<Answer<T>> {
  for (const began = performance.now(); ;) {
    const r = await call<T>(null, body);
    if (r.ok || !r.unsure) return r;
    if (performance.now() - began + patience.pause > patience[r.unsure]) return r.reason === "unavailable" ? { ...r, message: UNSURE } : r;
    await new Promise((go) => setTimeout(go, patience.pause));
  }
}
const span = (s: Span) => ({ from: new Date(s.start).toISOString(), to: new Date(s.end).toISOString() });

/** A link and what's free between two moments. */
export function loadTimes(code: string, s: Span, length?: number): Promise<Answer<{ page: BookingPage; length: number; times: string[] }>> {
  return isDemoBooking(code) ? demo(() => ({ page: pageOf(DEMO, Date.now()), length: length ?? 30, times: demoTimes(length ?? 30, s) })) : call({ code, ...span(s), ...(length ? { length: String(length) } : {}) });
}
export function book(code: string, start: string, length: number, zone: string, g: Guest, key = newKey()): Promise<Answer<{ token: string; email?: string; booked: Booked }>> {
  if (!isDemoBooking(code)) return surely({ action: "book", code, start, length, zone, ...g, key });
  const r = checkGuest({ ...g }, DEMO);
  if (!r.ok) return Promise.resolve(failed("invalid", undefined, r.errors));
  demoBooked = { ...demoBooked, state: "booked", cancelledBy: null, name: r.guest.name, start, end: new Date(Date.parse(start) + length * 60_000).toISOString() };
  return demo(() => ({ token: "demo", booked: demoBooked }));
}
/** One booking, by its own link; with the times it could move to. page: null when it can't move */
export function loadBooked(token: string, s?: Span): Promise<Answer<{ booked: Booked; page: BookingPage | null; times?: string[] }>> {
  if (!isDemoBooking(token)) return call(null, { action: "see", token, ...(s ? span(s) : {}) });
  return demo(() => ({ booked: demoBooked, page: demoBooked.state === "booked" ? { ...pageOf(DEMO, Date.now()), lengths: [30] } : null, times: s ? demoTimes(30, s) : undefined }));
}
export function moveBooked(token: string, start: string, zone: string): Promise<Answer<{ booked: Booked }>> {
  if (!isDemoBooking(token)) return surely({ action: "move", token, start, zone });
  demoBooked = { ...demoBooked, start, end: new Date(Date.parse(start) + 30 * 60_000).toISOString() };
  return demo(() => ({ booked: demoBooked }));
}
export function cancelBooked(token: string, reason: string): Promise<Answer<{ booked: Booked }>> {
  if (!isDemoBooking(token)) return surely({ action: "cancel", token, reason });
  demoBooked = { ...demoBooked, state: "cancelled", cancelledBy: "guest" };
  return demo(() => ({ booked: demoBooked }));
}
/** They want to keep it after all, while it isn't out of the calendar. page: null when it can't move */
export function keepBooked(token: string): Promise<Answer<{ booked: Booked; page: BookingPage | null }>> {
  return isDemoBooking(token) ? demo(() => ({ booked: demoBooked, page: null })) : surely({ action: "keep", token });
}

/* ---------------- a time, in words ---------------- */

/** "10:00 to 10:30" */
export const hoursOf = (start: number, end: number, zone: string, twelve = false): string => `${clock(minuteAt(start, zone), twelve)} to ${clock(minuteAt(end, zone), twelve)}`;
/** "Tuesday 5 January 2027" */
export const dayLong = (day: string): string => `${dayFull(day)} ${day.slice(0, 4)}`;
/** "45 minutes" · "1 hour" · "1 hour 30 minutes" */
export function lengthWords(m: number): string {
  const h = Math.floor(m / 60), r = m % 60, hours = h ? `${h} hour${h === 1 ? "" : "s"}` : "", mins = r ? `${r} minute${r === 1 ? "" : "s"}` : "";
  return [hours, mins].filter(Boolean).join(" ");
}

/** "Europe/London" → "London"; "Etc/GMT+5" → "UTC−5" (those names count the other way round) */
export const cityOf = (zone: string): string => (/^(Etc\/)?(UTC|GMT)$/.test(zone) ? "UTC" : /^Etc\/GMT[+-]\d+$/.test(zone) ? `UTC${zone[7] === "+" ? "−" : "+"}${zone.slice(8)}` : (zone.split("/").pop() ?? zone).replace(/_/g, " "));
/** every zone there is to choose, by its city, with the time it is there now */
export function zoneChoices(twelve: boolean, ...also: string[]): { id: string; label: string }[] {
  let all: string[] = [];
  try { all = (Intl as unknown as { supportedValuesOf?(k: string): string[] }).supportedValuesOf?.("timeZone") ?? []; } catch { /* an older browser */ }
  if (!all.length) all = ["Europe/London", "Europe/Paris", "Europe/Athens", "Africa/Lagos", "Africa/Johannesburg", "Asia/Dubai", "Asia/Kolkata", "Asia/Singapore", "Asia/Tokyo", "Australia/Sydney", "Pacific/Auckland", "America/Sao_Paulo", "America/New_York", "America/Chicago", "America/Denver", "America/Los_Angeles"];
  const now = Date.now();
  return [...new Set([...all, ...also, "UTC"])].filter(isZone).map((id) => ({ id, label: `${cityOf(id)} (${clock(minuteAt(now, id), twelve)})` })).sort((a, b) => a.label.localeCompare(b.label));
}
/** the week begins on a Sunday for some, on a Monday for most */
export function weekBegins(): number {
  try { const l = new Intl.Locale(navigator.language) as Intl.Locale & { getWeekInfo?(): { firstDay: number }; weekInfo?: { firstDay: number } }; return ((l.getWeekInfo?.() ?? l.weekInfo)?.firstDay ?? 1) % 7; } catch { return 1; }
}

/* ---------------- for their own calendar ---------------- */

const stamp = (iso: string) => new Date(iso).toISOString().replace(/[-:]|\.\d{3}/g, "");
const calText = (s: string) => s.replace(/\\/g, "\\\\").replace(/\r?\n/g, "\\n").replace(/([,;])/g, "\\$1");
/** a line of at most 75 bytes, and the rest of it on the next after a space */
function fold(line: string): string {
  const out: string[] = []; let cur = "", size = 0;
  for (const c of line) { const n = new TextEncoder().encode(c).length; if (size + n > (out.length ? 74 : 75)) { out.push(cur); cur = ""; size = 0; } cur += c; size += n; }
  return [...out, cur].join("\r\n ");
}
const whereOf = (b: Booked) => b.join || b.place;
/** what it's called for whoever booked it: the link's name, and who it's with */
export const titleFor = (b: Booked): string => (b.owner.name ? `${b.title} with ${b.owner.name}` : b.title);
export function calendarFile(b: Booked, ownLink: string): string {
  return ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Kanbo//Booking//EN", "BEGIN:VEVENT", `UID:${stamp(b.start)}-${stamp(b.end)}-booking@kanbo.co.uk`, `DTSTAMP:${stamp(new Date().toISOString())}`, `DTSTART:${stamp(b.start)}`, `DTEND:${stamp(b.end)}`,
    `SUMMARY:${calText(titleFor(b))}`, ...(whereOf(b) ? [`LOCATION:${calText(whereOf(b))}`] : []), `DESCRIPTION:${calText(`Move or cancel it: ${ownLink}`)}`, "END:VEVENT", "END:VCALENDAR"].map(fold).join("\r\n") + "\r\n";
}
export const googleCalendarUrl = (b: Booked, ownLink: string): string => `https://calendar.google.com/calendar/render?${new URLSearchParams({
  action: "TEMPLATE", text: titleFor(b), dates: `${stamp(b.start)}/${stamp(b.end)}`, details: `Move or cancel it: ${ownLink}`, ...(whereOf(b) ? { location: whereOf(b) } : {}) })}`;

/* ---------------- the preview ---------------- */

const DEMO: LinkRow = {
  id: "demo", user_id: "demo", code: "demo", title: "A first chat", note: "Half an hour to hear what you’re working on, and whether we can help.", lengths: [30, 45, 60], is_on: true,
  kind: "weekly", zone: "Europe/London", hours: { 1: [[570, 720], [810, 1020]], 2: [[570, 1020]], 3: [[570, 720]], 4: [[570, 720], [810, 1020]], 5: [[600, 900]] }, offers: [],
  notice: 240, ahead: 45, gap_before: 0, gap_after: 15, day_max: null, until: null, busy: [], connection_id: null, calendar_id: null, place_kind: "video", place: "",
  question: "What would you like to talk about?", question_must: false, one_use: false, trouble: null, state: "ok", owner: { name: "Ada", photo: null },
} as LinkRow & { is_on: boolean };
function demoTimes(length: number, s: Span): string[] {
  const busy: Span[] = [];
  for (let day = addDays(dayAt(s.start, DEMO.zone), -1), i = 0; i < 48; day = addDays(day, 1), i++) { const k = Number(day.slice(8)) + weekdayOf(day), at = (m: number) => instantOf(day, m, DEMO.zone); busy.push({ start: at(570 + (k % 4) * 45), end: at(660 + (k % 4) * 45) }, { start: at(870 + (k % 3) * 30), end: at(960 + (k % 3) * 30) }); if (k % 9 === 4) busy.push({ start: at(0), end: at(1440) }); }
  return freeTimes(DEMO, length, s.start, s.end, Date.now(), { busy, taken: [] }).map((t) => new Date(t).toISOString());
}
const nextTime = (): string => demoTimes(30, { start: Date.now() + 2 * 86_400_000, end: Date.now() + 20 * 86_400_000 })[0];
let demoBooked: Booked = (() => { const start = nextTime(); return { title: DEMO.title, start, end: new Date(Date.parse(start) + 30 * 60_000).toISOString(), state: "booked", cancelledBy: null, name: "Gus Lee", placeKind: "video", place: "", join: "", owner: DEMO.owner }; })();
const demo = <T,>(make: () => T): Promise<Answer<T>> => new Promise((r) => setTimeout(() => r({ ok: true, ...make() }), 250));
