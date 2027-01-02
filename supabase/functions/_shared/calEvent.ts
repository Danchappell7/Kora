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
 *  something new, the same one when it asks again because no answer came: what's there under it already is the answer, or, when it's asked for
 *  in other words by then, goes to `had`. anyway: somebody knows that days changed by themselves go back to the series' own time and words.
 *  wrote: hears how a change can be taken back, where it can; back: that, for an Undo of it.
 *  there: one that's to be taken away and isn't there is refused ("gone"), where that's good enough otherwise: it may be in another calendar. */
export interface How { wrote?: (b: Before) => void; back?: Before; which?: Which; tell?: boolean; note?: string; etag?: string; key?: string; had?: (e: Record<string, any>) => Promise<Record<string, any>>; anyway?: boolean; there?: boolean; fetch?: typeof fetch }
/** What a change wrote over (in the event or series `id`), in the provider's own words: an Undo writes it back as it is, however long it is, and
 *  with what Kanbo has no word for (a reminder by email, "tentative", the very same call). `left`: what the change left in the same fields, as
 *  the provider then had them, in words that can be compared: one of them differs, and the Undo writes nothing. */
export interface Before { id: string; put: Record<string, any>; left: Record<string, string> }
const TEXTS = ["summary", "subject", "description", "transparency", "visibility", "showAs", "sensitivity"], THINGS = ["start", "end", "reminders", "body", "location"];
/** …as the page sends it: only the fields a change can touch. */
export function checkBack(v: unknown, own: readonly string[]): Before {
  const b = (v && typeof v === "object" ? v : {}) as { id?: unknown; put?: Record<string, unknown>; left?: Record<string, unknown> }, put = b.put, thing = (x: unknown) => !!x && typeof x === "object" && !Array.isArray(x);
  const fine = thing(put) && Object.entries(put!).every(([k, x]) => own.includes(k) && (TEXTS.includes(k) || (k === "location" && !own.includes("subject")) ? typeof x === "string" : THINGS.includes(k) ? thing(x) : k !== "recurrence" || x === null || thing(x) || (Array.isArray(x) && x.every((l) => typeof l === "string"))))
    && ("start" in put!) === ("end" in put!) && typeof b.id === "string" && b.id.length > 0 && b.id.length <= 1024 && !/^\.\.?$/.test(b.id) && thing(b.left) && JSON.stringify(v).length <= 1_000_000;
  return fine ? { id: b.id as string, put: put!, left: b.left as Record<string, string> } : wrong("Kanbo couldn't read what was there before, so nothing was changed.");
}
/** What a copy of an event has beyond what somebody can ask for: the provider's own fields, and the days its series leaves out. */
export interface Copy { more?: Record<string, unknown>; gone?: string[] }
/** the fields an Undo would write over: with a time also how it repeats, which it may not have done before */
const over = (put: Before["put"], people: boolean) => [...new Set([...Object.keys(put), ...("start" in put ? ["recurrence"] : []), ...(people ? ["people"] : [])])];
/** `now`: the event as the provider has it after the change, field by field, in words. */
export const wayBack = (id: unknown, put: Before["put"], now: Record<string, string>, people: boolean): Before => ({ id: String(id), put, left: Object.fromEntries(over(put, people).map((k) => [k, now[k]])) });
/** …and whether it still says what the change left there. What belongs to one day alone counts with the time and the rule (`own`): another
 *  time would take it along. */
export function stillThere(b: Before, now: Record<string, string>, people: boolean, own: OwnDays | null): void {
  if (over(b.put, people).some((k) => b.left[k] !== now[k]) || (own && !none(own))) throw new WriteError("changed", "It has been changed since, so Kanbo left it as it is.");
}
/** What the provider made of it. */
export interface Written { ref: string; series?: string; etag?: string; start: string; end: string; allDay: boolean; link?: string; join?: { url: string; name: string } }
/** Refused: `changed` = somebody else changed it in the meantime, `gone` = it isn't there any more, `no` = the calendar doesn't allow it,
 *  `changed_days` = `count` days of a series would lose what was changed about them by themselves (ownDays).
 *  maybe: something new may have been made all the same, and nobody can tell. Without it, it certainly wasn't.
 *  lost: what was to be done was sent, and no answer came: that can't be told either (calActions.ts says so to the page for both).
 *  silent: no answer came at all, so what was asked for may still be done after this (a booking waits for that: book/handler.ts) */
export class WriteError extends Error {
  silent?: true; lost?: true;
  constructor(public reason: "changed" | "gone" | "no" | "reconnect" | "unavailable" | "wrong" | "changed_days", message: string, public count?: number, public maybe = false) { super(message); this.name = "WriteError"; }
}
/** What's said after a second try, when the first got no answer: that one may still be done. */
export const after = <T>(first: unknown, x: T): T => (first instanceof WriteError && first.silent && x instanceof WriteError ? Object.assign(x, { silent: true as const }) : x);
export const wrong = (message: string): never => { throw new WriteError("wrong", message); };
const where = (who: string) => (who === "Google" ? "Google Calendar" : who);
export const unsure = (who: string) => new WriteError("unavailable", `${who} didn't answer, so that may be in your calendar already. Look at ${where(who)} before you add it again.`, undefined, true);
export const notDone = (who: string) => new WriteError("unavailable", `${who} didn't answer, and it wasn't done. Try again in a moment.`);

/** Was it done? An answer can get lost on its way back, so then it's looked at: true, false (with why), or null, when that can't be told either. */
export async function sure(act: () => Promise<unknown>, look: () => Promise<boolean>): Promise<{ done: boolean | null; why?: WriteError }> {
  try { await act(); return { done: true }; }
  catch (x) {
    if (!(x instanceof WriteError)) throw x;
    if (x.reason !== "unavailable") return { done: false, why: x };
    try { return { done: await look(), why: x }; } catch { return { done: null, why: x }; }
  }
}
/** …taken away, for which being gone already is enough */
export function away(drop: () => Promise<unknown>, read: () => Promise<unknown>): ReturnType<typeof sure> {
  const gone = (x: unknown) => { if (x instanceof WriteError && x.reason === "gone") return true; throw x; };
  return sure(() => drop().catch(gone), () => read().then(() => false, gone));
}

/** What a series' days have of their own, from one on: those that were taken out, and how many were changed by themselves (an answer is no
 *  change). all: every one of them was looked at. */
export interface OwnDays { gone: string[]; changed: number; all: boolean }
export const none = (d: OwnDays): boolean => d.all && !d.changed && !d.gone.length;
/** A series that's made anew, or goes to another time, has its rule and the days it leaves out, and nothing else: whoever asks for that has to
 *  know what goes. */
export function askFirst(d: OwnDays, how: How): void {
  if (how.anyway || (d.all && !d.changed)) return;
  const n = d.changed, one = n === 1;
  throw new WriteError("changed_days", !n ? "Kanbo can't see whether some days of this series were changed or deleted by themselves. If you go on, those go back to the series' own time and words."
    : `${d.all ? "" : "At least "}${n} ${one ? "day" : "days"} of this series ${one ? "was" : "were"} changed by ${one ? "itself" : "themselves"}. If you go on, ${one ? "it goes" : "they go"} back to the series' own time and words.`, n);
}
/** A series was cut in two, and nobody knows whether its second half was made: putting the first one back could make two of each. */
export const halfway = (who: string) => new WriteError("unavailable", `${who} stopped answering halfway. The ones before this day are as they were. The ones from this day on may be there with your change, or missing: look at ${where(who)} before you try again.`, undefined, true);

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
  if (status === 429 || status >= 500 || /rate|quota|usageLimits|limit ?exceeded|busy|throttl/i.test(why)) return new WriteError("unavailable", `${who} is busy just now. Try again in a minute.`);
  if (/insufficient.*(permission|scope)|scope.*insufficient/i.test(why)) return new WriteError("reconnect", "Kanbo may only read this account. Let it change your calendars in Settings › Calendar.");
  if (/nonorganizer/i.test(why)) return new WriteError("no", "Only whoever made this event can change that.");
  if (status === 403) return new WriteError("no", `${who} doesn't let you change that in this calendar.`);
  if (/OccurrenceCrossingBoundary/i.test(why)) return new WriteError("wrong", "One of a series can't be moved past the one before or after it. Change all of them instead.");
  return new WriteError("wrong", `${who} didn't accept that. Nothing was changed.`);
}

/** The account's main calendar: what's asked there is asked of its owner. Anywhere else a guest is you only under your own address. */
export const isMain = (a: Account, cal: string): boolean => cal === "primary" || (!!a.main && cal === a.main) || (a.provider === "google" && !!a.email && cal.toLowerCase() === a.email.toLowerCase());
export const notYours = (): never => { throw new WriteError("no", "Nobody has asked you to answer that event: it's in somebody else's calendar."); };
/** Cut short, a series ends for everybody in it; the rest of it would then be somebody else's. */
export const notToCut = (does: "change" | "delete"): never => { throw new WriteError("no", does === "delete" ? "Only whoever made this meeting can end it from a day on. Delete this one, or all of them." : "Only whoever made this meeting can change it from a day on. Change this one, or all of them."); };

/** One call to a provider, with an account: its answer, or a WriteError. `silent`: how long to wait before saying it didn't answer. */
export async function call(who: string, o: { a: Account; fetch?: typeof fetch; method?: string; url: URL | string; body?: unknown; headers?: Record<string, string>; silent?: number }): Promise<Record<string, any>> {
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), o.silent ?? 20_000), method = o.method ?? "GET";
  try {
    // (one header may say several preferences: RFC 7240)
    const lasting: Record<string, string> = o.a.lasting ? { Prefer: [o.headers?.Prefer, 'IdType="ImmutableId"'].filter(Boolean).join(", ") } : {};
    const ask = () => (o.fetch ?? fetch)(o.url, {
      method, signal: ctl.signal, headers: { Authorization: `Bearer ${o.a.token}`, ...(o.body === undefined ? {} : { "Content-Type": "application/json" }), ...o.headers, ...lasting },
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
    throw Object.assign(new WriteError("unavailable", method === "GET" ? `${who} didn't answer. Try again in a moment.` : `${who} didn't answer, so Kanbo can't tell whether that was done. Look at your calendar before you try again.`), { silent: true }, method === "GET" ? {} : { lost: true });
  } finally { clearTimeout(timer); }
}
