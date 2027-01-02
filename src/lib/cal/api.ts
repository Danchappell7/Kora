/* ============================================================
   KANBO — Calendar: what the page asks of the `calendar` function
   (supabase/functions/_shared/calActions.ts answers), or of the demo.
   ============================================================ */
import { CalendarError, cleanEvent, store } from "../../data/store";
import type { CalendarWarning, EventAnswer, ExternalEvent } from "../../data/types";
import { takeConnectFrom } from "../mail/connectFrom";
import { leaveFor } from "../native";
import type { Cal, EventInput, SendHow } from "./types";

export interface Changed { event: ExternalEvent; /** more than this one is different now */ series: boolean }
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
const at = (e: ExternalEvent): Body => ({ connection: e.connectionId, calendar: e.calendarId ?? "primary", ref: e.ref, etag: e.etag });
const event = (b: Body): ExternalEvent => {
  const e = b.event as ExternalEvent | undefined;
  if (!e || typeof e.id !== "string") throw new CalendarError("Kanbo couldn't read the answer. Look at the event again before you change it.", 0, "unavailable");
  return cleanEvent(e);
};
/** (an answer without `tell` is left to the server: whoever asked hears it) */
const how = (h: (SendHow & { note?: string }) | undefined): Body => ({ which: h?.which ?? "this", tell: h?.tell === true, ...(h?.note ? { note: h.note } : {}) });
const send: Send = async (action, body) => { try { return await (await store.calendarSender())(action, body); } catch (e) { throw said(e); } };

export const calApi = {
  read: (from: string, to: string): Promise<{ events: ExternalEvent[]; warnings: CalendarWarning[] }> => store.calendarEvents(from, to),
  /** key: an id of the page's own for it. Asked for again under the same one, it isn't made twice */
  async create(cal: Cal, e: EventInput, h?: SendHow, key?: string): Promise<ExternalEvent> { return event(await send("create", { connection: cal.connectionId, calendar: cal.calendarId, event: e, tell: h?.tell === true, ...(key ? { key } : {}) })); },
  async change(e: ExternalEvent, patch: Partial<EventInput>, h?: SendHow): Promise<Changed> { const b = await send("change", { ...at(e), event: patch, ...how(h) }); return { event: event(b), series: b.series === true }; },
  async move(e: ExternalEvent, to: Cal, h?: SendHow): Promise<Changed> { const b = await send("move", { ...at(e), to: { connection: to.connectionId, calendar: to.calendarId }, ...how(h) }); return { event: event(b), series: b.series === true }; },
  async answer(e: ExternalEvent, a: Exclude<EventAnswer, "asked">, h?: SendHow & { note?: string }): Promise<ExternalEvent> { return event(await send("answer", { ...at(e), answer: a, ...how(h), tell: h?.tell })); },
  async one(e: ExternalEvent): Promise<ExternalEvent> { return event(await send("event", at(e))); },
  /** what a deletion is, and ready to send it while the page is closing */
  removal: (e: ExternalEvent, h?: SendHow & { note?: string }): Body => ({ ...at(e), ...how(h) }),
  sender: (): Promise<Send> => store.calendarSender(),
  async busy(connection: string, emails: string[], from: string, to: string): Promise<{ email: string; shown: boolean; busy: { start: number; end: number; title?: string }[] }[]> {
    const b = await send("busy", { connection, emails, from, to });
    return (Array.isArray(b.people) ? b.people : []) as { email: string; shown: boolean; busy: { start: number; end: number; title?: string }[] }[];
  },
  /** off to Google or Outlook for more than reading. True: there was nowhere to go (the demo), and it's allowed */
  async allow(account: { id: string; provider: string }): Promise<boolean> {
    if (store.allowDemoCalendar(account.id)) return true;
    takeConnectFrom(undefined, "calendar");   // (this trip starts here, not in the CRM)
    try { await leaveFor(await store.getCalendarAuthUrl(account.provider === "microsoft" ? "microsoft" : "google", { finishInApp: true, upgrade: account.id })); } catch (e) { throw said(e); }
    return false;
  },
};
