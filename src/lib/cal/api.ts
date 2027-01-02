/* ============================================================
   KANBO — Calendar: what the page asks of the `calendar` function
   (supabase/functions/_shared/calActions.ts answers), or of the demo.
   ============================================================ */
import { CalendarError, cleanEvent, store } from "../../data/store";
import type { CalendarWarning, EventAnswer, ExternalEvent } from "../../data/types";
import { takeConnectFrom } from "../mail/connectFrom";
import { leaveFor } from "../native";
import type { Before, Cal, EventInput, SendHow } from "./types";

/** a calendar something was sent to. (It may not be among the ones on the page any more) */
export type Where = Pick<Cal, "key" | "connectionId" | "calendarId">;

export interface Answered { event: ExternalEvent; /** more than this one is different now */ series: boolean; before?: Before }
type Body = Record<string, unknown>;
/** sends one thing, at once; `leaving`: also when the page is closed under it */
export type Send = (action: string, body: Body, leaving?: boolean) => Promise<Body>;

/** the reasons an answer comes with */
export const reasonOf = (e: unknown): string | undefined => (e instanceof CalendarError ? e.reason : undefined);
/** words for somebody: the server's own, or that it couldn't be reached */
export function said(e: unknown): Error {
  if (e instanceof CalendarError) return /^(unknown action|not found)/i.test(e.message) ? new CalendarError("Kanbo can only read your calendars for now.", e.status, e.reason) : e;
  return new CalendarError("Couldn't reach your calendar. Check your connection and try again.", 0, "unavailable");
}
/** …and where something was to be changed: no answer, or one of 500 and more that isn't Kanbo's own, says nothing about whether it was done */
export function came(e: unknown): Error {
  return e instanceof CalendarError && (e.status < 500 || e.reason) ? said(e) : new CalendarError("No answer came, so Kanbo can't tell whether that was done. Look at your calendar before you try again.", e instanceof CalendarError ? e.status : 0, "unavailable", true);
}
/** it may have been done, or not */
export const maybe = (e: unknown): boolean => e instanceof CalendarError && e.maybe;
/** nothing went out at all */
export const unsent = (e: unknown): boolean => e instanceof CalendarError && !e.status && !e.maybe;
/** the browser knows that there's no connection: nothing is sent, so nothing can have been done */
export function online(): void { if (typeof navigator !== "undefined" && navigator.onLine === false) throw said(null); }
const at = (e: ExternalEvent): Body => ({ connection: e.connectionId, calendar: e.calendarId ?? "primary", ref: e.ref, etag: e.etag });
const event = (b: Body): ExternalEvent => {
  const e = b.event as ExternalEvent | undefined;
  if (!e || typeof e.id !== "string") throw new CalendarError("Kanbo couldn't read the answer. Look at the event again before you change it.", 0, "unavailable", true);
  return cleanEvent(e);
};
/** (an answer without `tell` is left to the server: whoever asked hears it. An empty note is one too: it takes away the one that's there) */
const how = (h: (SendHow & { note?: string }) | undefined): Body => ({ which: h?.which ?? "this", tell: h?.tell === true, ...(h?.note !== undefined ? { note: h.note } : {}), ...(h?.anyway ? { anyway: true } : {}), ...(h?.back ? { back: h.back } : {}) });
const send: Send = async (action, body) => { const s = await store.calendarSender().catch((e) => { throw said(e); }); try { return await s(action, body); } catch (e) { throw said(e); } };
/** the same for what changes something */
const write: Send = async (action, body) => { online(); const s = await store.calendarSender().catch((e) => { throw said(e); }); try { return await s(action, body); } catch (e) { throw came(e); } };

export const calApi = {
  read: (from: string, to: string): Promise<{ events: ExternalEvent[]; warnings: CalendarWarning[] }> => store.calendarEvents(from, to),
  /** key: an id of the page's own for it. Asked for again under the same one, it isn't made twice; `tried`: where it may be already, in other words */
  async create(cal: Cal, e: EventInput, h?: SendHow, key?: string, tried?: Where[]): Promise<ExternalEvent> { return event(await write("create", { connection: cal.connectionId, calendar: cal.calendarId, event: e, tell: h?.tell === true, ...(key ? { key } : {}), ...(tried?.length ? { tried: tried.map((c) => ({ connection: c.connectionId, calendar: c.calendarId })) } : {}) })); },
  async change(e: ExternalEvent, patch: Partial<EventInput>, h?: SendHow): Promise<Answered> { const b = await write("change", { ...at(e), event: patch, ...how(h) }); return { event: event(b), series: b.series === true, ...(b.before ? { before: b.before as Before } : {}) }; },
  /** what's there under an id of the page's own, in the calendars it was sent to */
  async made(key: string, tried: Where[]): Promise<ExternalEvent | null> { const b = await send("made", { connection: tried[0].connectionId, key, tried: tried.map((c) => ({ connection: c.connectionId, calendar: c.calendarId })) }); return b.event === null ? null : event(b); },
  async move(e: ExternalEvent, to: Cal, h?: SendHow): Promise<Answered> { const b = await write("move", { ...at(e), to: { connection: to.connectionId, calendar: to.calendarId }, ...how(h) }); return { event: event(b), series: b.series === true }; },
  async answer(e: ExternalEvent, a: Exclude<EventAnswer, "asked">, h?: SendHow & { note?: string }): Promise<ExternalEvent> { return event(await write("answer", { ...at(e), answer: a, ...how(h), tell: h?.tell })); },
  async one(e: ExternalEvent): Promise<ExternalEvent> { return event(await send("event", at(e))); },
  /** what a deletion is, and ready to send it while the page is closing */
  removal: (e: ExternalEvent, h?: SendHow & { note?: string }): Body => ({ ...at(e), ...how(h) }),
  sender: (): Promise<Send> => store.calendarSender(),
  /** the events that say these words, a year back and ahead (find.ts). null: a calendar function that can't look yet */
  async find(q: string, /** the date here */ today: string): Promise<{ events: ExternalEvent[]; warnings: CalendarWarning[]; more: boolean } | null> {
    try {
      const b = await (await store.calendarSender())("find", { q, today });
      return { events: ((Array.isArray(b.events) ? b.events : []) as ExternalEvent[]).map(cleanEvent), warnings: (Array.isArray(b.warnings) ? b.warnings : []) as CalendarWarning[], more: b.more === true };
    } catch (e) { if (e instanceof CalendarError && e.status === 400 && /^unknown action/i.test(e.message)) return null; throw said(e); }
  },
  async busy(connection: string, emails: string[], from: string, to: string): Promise<{ email: string; shown: boolean; busy: { start: number; end: number; title?: string }[] }[]> {
    const b = await send("busy", { connection, emails, from, to });
    return (Array.isArray(b.people) ? b.people : []) as { email: string; shown: boolean; busy: { start: number; end: number; title?: string }[] }[];
  },
  /** off to Google or Outlook for more than reading. True: there was nowhere to go (the demo), and it's allowed */
  async allow(account: { id: string; provider: string }): Promise<boolean> {
    if (store.allowDemoCalendar(account.id)) return true;
    takeConnectFrom(undefined, "calendar");   // (this trip starts here, not in the CRM)
    try { await leaveFor(await store.getCalendarAuthUrl(account.provider === "microsoft" ? "microsoft" : "google", { finishInApp: true, upgrade: account.id, more: true })); } catch (e) { throw said(e); }
    return false;
  },
};
