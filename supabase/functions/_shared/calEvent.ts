// ============================================================
// KANBO — what an event is made of when Kanbo makes or changes one, and the
// checks on it, before anything is sent to Google or Outlook. Pure.
// (calWrite.ts hands these on: import them from there.)
// ============================================================
import type { Account } from "./calAccounts.ts";
import { addDays, localDay, localTime, validDay } from "./crm/time.ts";
import { isTimeZone } from "./zone.ts";
import { parseRule, type Rule } from "./calRepeat.ts";

/** As EventInput in src/lib/cal/types.ts (that file says what each field means). */
export interface EventInput {
  title: string;
  when: { start: string; end: string; tz: string } | { day: string; endDay: string };
  location?: string; description?: string;
  people?: { email: string; name?: string; optional?: boolean }[];
  meet?: boolean; repeat?: string | null; free?: boolean; privacy?: "default" | "public" | "private";
  reminders?: number[] | null; kind?: "event" | "focus" | "away"; color?: string | null;
}
export type Which = "this" | "following" | "all";
/** tell: the guests hear of it from the provider; for an answer it's whoever asked, and they do unless it's false. key: the page's own id for
 *  something new, the same one when it asks again because no answer came: what's there under it already is the answer. */
export interface How { which?: Which; tell?: boolean; note?: string; etag?: string; key?: string; fetch?: typeof fetch }
/** What a copy of an event has beyond what somebody can ask for: the provider's own fields, and the days its series leaves out. */
export interface Copy { more?: Record<string, unknown>; gone?: string[] }
/** What the provider made of it. */
export interface Written { ref: string; series?: string; etag?: string; start: string; end: string; allDay: boolean; link?: string; join?: { url: string; name: string } }
/** Refused: `changed` = somebody else changed it in the meantime, `gone` = it isn't there any more, `no` = the calendar doesn't allow it */
export class WriteError extends Error {
  constructor(public reason: "changed" | "gone" | "no" | "reconnect" | "unavailable" | "wrong", message: string) { super(message); this.name = "WriteError"; }
}
export const wrong = (message: string): never => { throw new WriteError("wrong", message); };

/** What one event may have. (Google: 300 guests, five reminders, four weeks ahead; Outlook: 500 guests. Kanbo stops earlier: a list this
 *  long is a mailing, and that isn't what a calendar is for.) */
export const LIMITS = { title: 500, location: 500, description: 8000, people: 100, name: 120, note: 1000, days: 366, reminders: 5, minutes: 40_320 };
const EMAIL = /^[^\s@<>()",;:\\[\]]+@[^\s@<>()",;:\\[\]]+\.[^\s@<>()",;:\\[\]]+$/;
const DAY = 86_400_000;
// control characters mean nothing in a calendar; notes keep their lines
const line = (v: string) => v.replace(/[\u0000-\u001f\u007f\s]+/g, " ").trim(), lines = (v: string) => v.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f]+/g, "");

/** An event's time as the page and booking links say it, checked: days as they are, an instant as an instant. */
export type When = { allDay: true; day: string; endDay: string } | { allDay: false; start: number; end: number; tz: string };
function checkWhen(v: unknown): When {
  const w = (v ?? {}) as Record<string, unknown>;
  if ("day" in w || "endDay" in w) {
    const day = w.day, endDay = w.endDay ?? w.day;
    if (!validDay(day) || !validDay(endDay)) return wrong("That isn't a day Kanbo can use.");
    if (String(endDay) < String(day)) return wrong("It ends before it starts.");
    if (Date.parse(String(endDay)) - Date.parse(String(day)) > LIMITS.days * DAY) return wrong("That's longer than a year. Make it shorter.");
    return { allDay: true, day: String(day), endDay: String(endDay) };
  }
  const at = (x: unknown) => (typeof x === "string" && /^\d{4}-\d{2}-\d{2}T[\d:.]+(Z|[+-]\d{2}:\d{2})$/.test(x) ? Date.parse(x) : NaN);
  const start = at(w.start), end = at(w.end);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < Date.UTC(1970, 0, 2) || end > Date.UTC(2200, 0, 1)) return wrong("That isn't a time Kanbo can use.");
  if (end <= start) return wrong(end === start ? "It has no length. Give it an end after its start." : "It ends before it starts.");
  if (end - start > LIMITS.days * DAY) return wrong("That's longer than a year. Make it shorter.");
  if (!isTimeZone(w.tz)) return wrong("Kanbo doesn't know that time zone.");
  return { allDay: false, start, end, tz: w.tz };
}

/** The guests a change to the list leaves alone: those Kanbo doesn't show (a room, an address that isn't one) can't have been taken off on
 *  purpose. And with more people than it shows (attendees.ts; whoever made the event is one of them), it can't know whom somebody meant to
 *  leave off. */
export const SHOWN = 50;
export const shownAddress = (v: unknown): boolean => EMAIL.test(typeof v === "string" ? v.trim().toLowerCase() : "");
export function notTooMany(had: number, who: string): void {
  if (had > SHOWN) throw new WriteError("no", `This has more than ${SHOWN} people in it, and Kanbo only shows that many. Change who's invited in ${who}.`);
}

/** What's asked for, checked and tidied. A field nobody sent isn't there: a change leaves it as it is. */
export interface Wanted {
  title?: string; when?: When; location?: string; description?: string;
  people?: { email: string; name: string; optional: boolean }[];
  meet?: boolean; repeat?: Rule | null; free?: boolean; privacy?: "default" | "public" | "private";
  reminders?: number[] | null; kind?: "event" | "focus" | "away"; color?: string | null;
  /** `repeat` as it was said, when no time came with it: which day it ends on is only known beside the event (repeatAt) */
  said?: string;
}
/** How it repeats, read where the event is and at its hour: the end of 16 July in New York is the 17th in London. */
export function repeatAt(text: unknown, when: When): Rule {
  return (when.allDay ? parseRule(text, "UTC") : parseRule(text, when.tz, localTime(when.start, when.tz))) ?? wrong("Kanbo can't make an event repeat like that.");
}
/** …of a change to an event that is at `was` */
export const placed = (w: Wanted, was: When): Wanted => (w.said === undefined ? w : { ...w, repeat: repeatAt(w.said, was) });
const text = (v: unknown, max: number, what: string, tidy: (v: string) => string): string => {
  if (typeof v !== "string") return wrong(`Kanbo couldn't read ${what}.`);
  const t = tidy(v);
  return t.length > max ? wrong(`${what[0].toUpperCase()}${what.slice(1)} can be up to ${max.toLocaleString("en-GB")} characters long.`) : t;
};
const flag = (v: unknown): boolean => (typeof v === "boolean" ? v : wrong("Kanbo couldn't read that event."));
const oneOf = <T extends string>(v: unknown, all: readonly T[]): T => (all.includes(v as T) ? v as T : wrong("Kanbo couldn't read that event."));

/** `whole`: for a new one, which needs a time. */
export function checkEvent(raw: unknown, whole: boolean): Wanted {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return wrong("Kanbo couldn't read that event.");
  const e = raw as Record<string, unknown>, out: Wanted = {};
  if (e.title !== undefined) out.title = text(e.title, LIMITS.title, "the title", line);
  if (e.when !== undefined || whole) out.when = checkWhen(e.when);
  if (e.location !== undefined) out.location = text(e.location, LIMITS.location, "the place", line);
  if (e.description !== undefined) out.description = text(e.description, LIMITS.description, "the notes", lines);
  if (e.people !== undefined) {
    if (!Array.isArray(e.people)) return wrong("Kanbo couldn't read the guests.");
    if (e.people.length > LIMITS.people) return wrong(`Up to ${LIMITS.people} people can be invited from Kanbo.`);
    const by = new Map<string, { email: string; name: string; optional: boolean }>();
    for (const p of e.people as Record<string, unknown>[]) {
      const email = typeof p?.email === "string" ? p.email.trim().toLowerCase() : "";
      if (email.length > 254 || !EMAIL.test(email)) return wrong(email ? `“${email.slice(0, 80)}” isn't an email address.` : "One of the guests has no email address.");
      if (!by.has(email)) by.set(email, { email, name: typeof p.name === "string" ? line(p.name).slice(0, LIMITS.name) : "", optional: p.optional === true });
    }
    out.people = [...by.values()];
  }
  if (e.meet !== undefined) out.meet = flag(e.meet);
  if (e.free !== undefined) out.free = flag(e.free);
  if (e.privacy !== undefined) out.privacy = oneOf(e.privacy, ["default", "public", "private"] as const);
  if (e.kind !== undefined) out.kind = oneOf(e.kind, ["event", "focus", "away"] as const);
  if (e.reminders !== undefined) {
    if (e.reminders !== null && (!Array.isArray(e.reminders) || e.reminders.some((m) => !Number.isInteger(m) || (m as number) < 0 || (m as number) > LIMITS.minutes))) return wrong("A reminder can come up to four weeks before.");
    out.reminders = e.reminders === null ? null : [...new Set(e.reminders as number[])].sort((a, b) => a - b);
    if (out.reminders && out.reminders.length > LIMITS.reminders) return wrong(`An event can have up to ${LIMITS.reminders} reminders.`);
  }
  if (e.color !== undefined) out.color = e.color === null ? null : typeof e.color === "string" && /^#[0-9a-f]{6}$/i.test(e.color) ? e.color.toLowerCase() : wrong("Kanbo couldn't read that colour.");
  if (e.repeat !== undefined) {
    out.repeat = e.repeat === null ? null : repeatAt(e.repeat, out.when ?? { allDay: true, day: "", endDay: "" });
    if (e.repeat !== null && !out.when) out.said = e.repeat as string;
  }
  if ((out.kind === "focus" || out.kind === "away")) {
    const what = out.kind === "focus" ? "Focus time" : "Time away";
    if (out.when?.allDay) return wrong(`${what} needs a start and an end.`);
    if (out.people?.length) return wrong(`${what} can't have guests.`);
  }
  return out;
}

/** A day and the minute of it, where the event is. */
export const clockOf = (ms: number, tz: string) => ({ day: localDay(ms, tz), time: localTime(ms, tz) });
/** The first day of an event, and how the providers say its end when it takes whole days: the day after. */
export const firstDay = (w: When): string => (w.allDay ? w.day : localDay(w.start, w.tz));
export const dayAfter = (w: When & { allDay: true }): string => addDays(w.endDay, 1);

/** Kanbo's own copy of a provider's refusal, by what it means. `who`: the provider, in words. */
export function refused(status: number, why: string, who: string): WriteError {
  if (status === 401) return new WriteError("reconnect", `${who} doesn't let Kanbo in any more. Connect the account again in Settings › Calendar.`);
  if (status === 404 || status === 410) return new WriteError("gone", "That event isn't there any more.");
  if (status === 409 || status === 412) return new WriteError("changed", "Somebody changed this event in the meantime. Look at it again before you change it.");
  if (status === 429 || status >= 500 || /rate|quota|usageLimits|busy|throttl/i.test(why)) return new WriteError("unavailable", `${who} is busy just now. Try again in a minute.`);
  if (/insufficient.*(permission|scope)|scope.*insufficient/i.test(why)) return new WriteError("reconnect", "Kanbo may only read this account. Let it change your calendars in Settings › Calendar.");
  if (/nonorganizer/i.test(why)) return new WriteError("no", "Only whoever made this event can change that.");
  if (status === 403) return new WriteError("no", `${who} doesn't let you change that in this calendar.`);
  if (/OccurrenceCrossingBoundary/i.test(why)) return new WriteError("wrong", "One of a series can't be moved past the one before or after it. Change all of them instead.");
  return new WriteError("wrong", `${who} didn't accept that. Nothing was changed.`);
}

/** One call to a provider, with an account: its answer, or a WriteError. `silent`: how long to wait before saying it didn't answer. */
export async function call(who: string, o: { a: Account; fetch?: typeof fetch; method?: string; url: URL | string; body?: unknown; headers?: Record<string, string>; silent?: number }): Promise<Record<string, any>> {
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), o.silent ?? 20_000), method = o.method ?? "GET";
  try {
    const ask = () => (o.fetch ?? fetch)(o.url, {
      method, signal: ctl.signal, headers: { Authorization: `Bearer ${o.a.token}`, ...(o.body === undefined ? {} : { "Content-Type": "application/json" }), ...o.headers },
      ...(o.body === undefined ? {} : { body: JSON.stringify(o.body) }),
    });
    let r = await ask();
    // (nothing was done: a token can be refused before its time, so it's asked once more with a new one)
    if (r.status === 401 && o.a.renew) {
      const came = await o.a.renew();
      if (came === "silent") throw new WriteError("unavailable", `${who} didn't answer. Try again in a moment.`);
      if (came === "ok") { await r.body?.cancel().catch(() => {}); r = await ask(); }
    }
    const text = await r.text();
    let data: Record<string, any> = {};
    try { data = text ? JSON.parse(text) : {}; } catch { /* (an error page) */ }
    if (r.ok) return data;
    const e = data?.error ?? {}, why = [e.code, e.status, e.message, ...(Array.isArray(e.errors) ? e.errors : []).map((x: { reason?: string }) => x?.reason)].filter((x) => typeof x === "string").join(" ");
    throw refused(r.status, why, who);
  } catch (e) {
    if (e instanceof WriteError) throw e;
    throw new WriteError("unavailable", method === "GET" ? `${who} didn't answer. Try again in a moment.` : `${who} didn't answer, so Kanbo can't tell whether that was done. Look at your calendar before you try again.`);
  } finally { clearTimeout(timer); }
}
