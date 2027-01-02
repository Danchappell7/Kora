// ============================================================
// KANBO — what the Calendar page asks to be done to events, and answers:
// the `calendar` function's POST actions. Each is somebody's own, on an account
// of their own; every refusal comes in words, with a `reason` the page can use
// (changed, gone, no, reconnect, unavailable, wrong).
//   { action:"create", connection, calendar, event, tell, key }            -> { event }
//   { action:"change", connection, calendar, ref, etag, event, which, tell } -> { event, series }
//   { action:"move",   connection, calendar, ref, etag, to:{connection, calendar}, which, tell } -> { event, series }
//   { action:"delete", connection, calendar, ref, etag, which, tell, note }  -> { ok }
//   { action:"answer", connection, calendar, ref, answer, which, tell, note } -> { ok, event }
//   { action:"event",  connection, calendar, ref }                         -> { event }
//   { action:"busy",   connection, emails, from, to }                      -> { people }
// `key`: the page's own id for something new: asked for again under it, it's the one that's there. An answer reaches whoever asked unless
// tell is false. `series`: more than this one was changed, so the page reads its days again.
// ============================================================
import { AccountError, accountFor, type Account } from "./calAccounts.ts";
import { eventId } from "./calendars.ts";
import { LIMITS, shownAddress, wrong, type Which } from "./calEvent.ts";
import { details, startOf, type Raw } from "./calRead.ts";
import { answerRaw, busyTimes, changeRaw, createRaw, moveRaw, readRaw, removeEvent, WriteError, type EventInput, type How } from "./calWrite.ts";
import { closedFor } from "./door.ts";

export const ACTIONS = ["create", "change", "move", "delete", "answer", "event", "busy"];
const STATUS: Record<string, number> = { changed: 409, gone: 404, no: 403, reconnect: 409, unavailable: 502, wrong: 400, not_yet: 403 };
const MAX_ID = 1024, MAX_BUSY = 20, MAX_DAYS = 62;

// (an address made with "." or ".." is another one: the calendar's own, in place of an event's)
const id = (v: unknown, what: string): string => (typeof v === "string" && v && v.length <= MAX_ID && !/^\.\.?$/.test(v) ? v : wrong(`Which ${what}?`));
const which = (v: unknown): Which => (v === undefined || v === null ? "this" : v === "this" || v === "following" || v === "all" ? v : wrong("This one, the ones after it too, or all of them?"));

/** An event as the page has it (ExternalEvent). Its calendar's name and colour are the page's to add. */
export function eventFrom(a: Account, calendar: string, e: Raw, repeat?: string | null) {
  return {
    id: eventId(a.provider, a.connectionId, calendar, String(e.id)), title: String(e.summary ?? e.subject ?? "") || "(no title)", ...startOf(a.provider, e), provider: a.provider,
    connectionId: a.connectionId, calendarId: calendar, ...details(a.provider, e, { writes: a.writes, email: a.email, all: true }), ...(repeat === undefined ? {} : { repeat }),
  };
}

/** One of ACTIONS, for the person who's signed in. `admin`: a client with the service key. */
// deno-lint-ignore no-explicit-any
export async function calendarAction(admin: any, userId: string, action: string, b: Record<string, unknown>): Promise<{ status: number; body: Record<string, unknown> }> {
  const ok = (body: Record<string, unknown>) => ({ status: 200, body });
  try {
    if (action !== "event" && action !== "busy") {
      const closed = await closedFor(admin, userId, "mailbox");
      if (closed) return { status: STATUS.not_yet, body: { error: closed, reason: "not_yet" } };
    }
    const a = await accountFor(admin, userId, String(b.connection ?? ""));
    if (action === "busy") {
      const all = Array.isArray(b.emails) ? b.emails as unknown[] : [], emails = [...new Set(all.map((e) => (typeof e === "string" ? e.trim().toLowerCase() : "")))];
      if (!emails.length || emails.length > MAX_BUSY) return wrong(`Choose up to ${MAX_BUSY} people.`);
      if (!emails.every((e) => e.length <= 254 && shownAddress(e))) return wrong("One of those isn't an email address.");
      const from = String(b.from ?? ""), to = String(b.to ?? "");
      if (Date.parse(to) - Date.parse(from) > MAX_DAYS * 86_400_000) return wrong("Choose two months at most.");
      return ok({ people: (await busyTimes(a, emails, from, to)).map(({ id: email, ...r }) => ({ email, ...r })) });
    }
    const calendar = id(b.calendar, "calendar"), how: How = { tell: b.tell === true };
    if (action === "create" && typeof b.key === "string" && /^[a-v0-9]{16,64}$/.test(b.key)) how.key = b.key;
    if (action === "answer" && typeof b.tell !== "boolean") delete how.tell;
    if (action === "create") return ok({ event: eventFrom(a, calendar, await createRaw(a, calendar, b.event as EventInput, how)) });
    const ref = id(b.ref, "event");
    if (action === "event") { const { event, repeat } = await readRaw(a, calendar, ref); return ok({ event: eventFrom(a, calendar, event, repeat) }); }
    how.which = which(b.which);
    if (typeof b.etag === "string" && b.etag) how.etag = b.etag.slice(0, 500);
    if (b.note !== undefined && b.note !== null) {
      if (typeof b.note !== "string") return wrong("Kanbo couldn't read that note.");
      how.note = b.note.replace(/[\u0000-\u0008\u000b-\u001f\u007f]+/g, "").trim();
      if (how.note.length > LIMITS.note) return wrong(`A note can be up to ${LIMITS.note.toLocaleString("en-GB")} characters long.`);
    }
    const more = (e: Raw) => how.which !== "this" || !!e.recurrence;
    if (action === "change") { const e = await changeRaw(a, calendar, ref, b.event as Partial<EventInput>, how); return ok({ event: eventFrom(a, calendar, e), series: more(e) }); }
    if (action === "move") {
      const t = (b.to ?? {}) as Record<string, unknown>, into = t.connection === a.connectionId ? a : await accountFor(admin, userId, String(t.connection ?? "")), cal = id(t.calendar, "calendar");
      const e = await moveRaw(a, calendar, ref, { account: into, calendarId: cal }, how);
      return ok({ event: eventFrom(into, cal, e), series: more(e) });
    }
    if (action === "delete") { await removeEvent(a, calendar, ref, how); return ok({ ok: true }); }
    const said = b.answer;
    if (said !== "yes" && said !== "no" && said !== "maybe") return wrong("Yes, no or maybe?");
    return ok({ ok: true, event: eventFrom(a, calendar, await answerRaw(a, calendar, ref, said, how)) });
  } catch (e) {
    if (e instanceof WriteError || e instanceof AccountError) {
      // (what was refused and why it was, never whose or what)
      if (e.reason === "unavailable") console.warn("calendar:", action, e.reason);
      return { status: STATUS[e.reason] ?? 500, body: { error: e.message, reason: e.reason } };
    }
    throw e;
  }
}
