/* ============================================================
   KANBO — before a meeting, on the website: the rules, with nothing of
   a browser in them. Which meetings, when something is said of one, and
   the words. Which ones count is as in the phone app (beforeMeeting.ts
   meetingsIn), less the calendars hidden on this device.
   ============================================================ */
import { meetingsIn, sameMeeting } from "./beforeMeeting";
import { eventCalendarKey, shownCalendar } from "./calendars";
import { clock, dayAt, minuteAt } from "./cal/days";
import type { CalendarWarning, ExternalEvent } from "../data/types";

export const MIN = 60_000;
/** Minutes before; 0 is never. */
export const SOON_LEADS = [0, 1, 5, 10, 15];
/** Until somebody chooses. */
export const USUAL = 5;
/** One that began longer ago than this isn't said any more, and its card goes. */
export const LATE = 10 * MIN;
/** From here on the sidebar says what's next. */
const SIGHT = 30 * MIN;
const DAY = 24 * 60 * MIN;
/** A tab that isn't in front is let look at the clock once a minute: half of that early rather than all of it late. */
export const HALF = 30_000;

/** What's kept of an event: no more than is shown. */
export type SoonEvent = Pick<ExternalEvent, "id" | "title" | "start" | "end" | "allDay" | "provider" | "connectionId" | "calendarId" | "calendarName" | "also" | "joinUrl" | "location">;
/** `at`: when the calendars were last read, or tried. `has`: there's a calendar in Kanbo (absent: nobody knows yet). */
export interface SoonKept { at: number; has?: boolean; all: SoonEvent[] }
/** `ids`: its own, and those of the copies of it in other calendars that are folded into it. */
export interface SoonMeeting { id: string; ids: string[]; event: string; title: string; starts: number; ends: number; calendar: string; place?: string; join?: string }

const https = (u: string | undefined): string | undefined => (u && /^https:\/\/[^\s/]/i.test(u) ? u : undefined);

/** The next day's, of what was read; and of a calendar that couldn't be read, what was known before. */
export function keepOf(events: ExternalEvent[], warnings: CalendarWarning[], was: SoonEvent[], now: number): SoonEvent[] {
  const missed = (e: SoonEvent) => warnings.some((w) => !w.cut && w.connectionId === (e.connectionId ?? "") && (!w.calendarId || w.calendarId === (e.calendarId ?? "")));
  const there = (e: SoonEvent) => Date.parse(e.end) > now && Date.parse(e.start) < now + DAY;
  const fresh = events.filter((e) => !e.allDay && e.remind !== false && e.mine !== "no" && there(e)).map((e): SoonEvent => ({
    id: e.id, title: e.title, start: e.start, end: e.end, allDay: false, provider: e.provider, connectionId: e.connectionId, calendarId: e.calendarId, calendarName: e.calendarName, ...(e.also ? { also: e.also } : {}),
    joinUrl: https(e.joinUrl) ?? https(e.join?.url), location: e.location?.slice(0, 200) }));
  const ids = new Set(events.map((e) => e.id)), order = new Map(was.map((e, i) => [e.id, i])), nth = (e: SoonEvent) => order.get(e.id) ?? was.length;
  // (in the order they were: of a meeting in two calendars the first is the one that's shown, and that one stays)
  return [...fresh, ...was.filter((e) => !ids.has(e.id) && there(e) && missed(e))].sort((a, b) => nth(a) - nth(b));
}

/** Soonest first. A moved one is another one (its id has its time in it), and one in two calendars is there once. */
export function soonIn(all: SoonEvent[], hidden: ReadonlySet<string>, now: number): SoonMeeting[] {
  // (one that came once for several calendars is there as long as one of those is shown)
  const seen = all.filter((e) => shownCalendar(e, hidden)), of = new Map(seen.map((e) => [`${e.id}@${Date.parse(e.start)}`, e]));
  const found = meetingsIn(seen, now), ids = new Map(found.map((m) => [m.id, [] as string[]]));
  for (const c of seen.flatMap((e) => meetingsIn([e], now))) ids.get(found.find((m) => sameMeeting(m, c))?.id ?? "")?.push(c.id);
  return found.map((m) => {
    const e = of.get(m.id)!, place = e.location?.trim();
    // (the call's own address isn't a place to go to)
    return { id: m.id, ids: ids.get(m.id)!, event: e.id, title: m.title || "A meeting", starts: m.starts, ends: m.ends, calendar: hidden.has(eventCalendarKey(e)) ? "" : e.calendarName ?? "", ...(place && !/^https?:/i.test(place) ? { place } : {}), ...(m.join ? { join: m.join } : {}) };
  });
}

/** What was said of a meeting, by id: the tab that has its card, "notice", or "closed". */
export type Said = Record<string, string>;
/** Said of any copy of it: which one is shown changes when a calendar can't be read for once, or is hidden. Closed is closed. */
export const saidOf = (m: SoonMeeting, was: Said): string | undefined => { const all = m.ids.map((id) => was[id]).filter(Boolean); return all.includes("closed") ? "closed" : all[0]; };

/** Is it time to say it? `early`: how much sooner, for a tab that's seldom let look. */
export const isDue = (m: SoonMeeting, lead: number, now: number, early = 0): boolean => lead > 0 && now >= m.starts - lead * MIN - early && now < m.starts + LATE;
/** Its card is there till ten minutes after the beginning. */
export const isOn = (m: SoonMeeting, now: number): boolean => now < m.starts + LATE;

const minutes = (n: number) => `${n} minute${n === 1 ? "" : "s"}`;
/** "in 5 minutes" · "now" · "began 3 minutes ago" */
export function inWords(starts: number, now: number): string {
  if (starts > now) return `in ${minutes(Math.ceil((starts - now) / MIN))}`;
  const ago = Math.floor((now - starts) / MIN);
  return ago ? `began ${minutes(ago)} ago` : "now";
}
/** What's next, for the sidebar: "in 12 min", "now" for the first ten minutes, null when there's nothing within half an hour. */
export function lineOf(all: SoonMeeting[], now: number): string | null {
  const m = all.find((x) => isOn(x, now));
  return !m || m.starts - now > SIGHT ? null : m.starts > now ? `in ${Math.ceil((m.starts - now) / MIN)} min` : "now";
}

export const timeOf = (m: SoonMeeting, zone: string, twelve: boolean): string => clock(minuteAt(m.starts, zone), twelve);
/** The Calendar at that event. */
export const pathOf = (m: SoonMeeting, zone: string): string => `/calendar?${new URLSearchParams({ event: m.event, day: dayAt(m.starts, zone) })}`;
/** The computer's notice. (Said half a minute early it's still "5 minutes": what they chose.) */
export function noticeOf(m: SoonMeeting, lead: number, now: number, zone: string, twelve: boolean): { title: string; body: string; url: string; join?: string } {
  const when = inWords(m.starts, Math.max(now, m.starts - lead * MIN)), at = timeOf(m, zone, twelve);
  const said = when === "now" ? `Now, at ${at}` : `${when[0].toUpperCase()}${when.slice(1)}, at ${at}`;
  return { title: m.title, body: m.calendar ? `${said}\n${m.calendar}` : said, url: pathOf(m, zone), ...(m.join ? { join: m.join } : {}) };
}
/** What a screen reader is told, once. */
export const spoken = (m: SoonMeeting, now: number, zone: string, twelve: boolean): string => `${m.title}, ${inWords(m.starts, now)}, at ${timeOf(m, zone, twelve)}${m.place ? `, ${m.place}` : ""}.`;
