// ============================================================
// KANBO — what the Calendar page asks to be done to events, and answers:
// the `calendar` function's POST actions. Each is somebody's own, on an account
// of their own; every refusal comes in words, with a `reason` the page can use
// (changed, gone, no, reconnect, unavailable, wrong, changed_days).
//   { action:"create", connection, calendar, event, tell, key, tried:[{connection, calendar}] } -> { event }
//   { action:"made",   connection, key, tried:[{connection, calendar}] }   -> { event } (null: it isn't there)
//   { action:"change", connection, calendar, ref, etag, event, which, tell, anyway, back } -> { event, series, before }
//   { action:"move",   connection, calendar, ref, etag, to:{connection, calendar}, which, tell, anyway } -> { event, series }
//   { action:"delete", connection, calendar, ref, etag, which, tell, note }  -> { ok }
//   { action:"answer", connection, calendar, ref, answer, which, tell, note } -> { ok, event }
//   { action:"event",  connection, calendar, ref }                         -> { event }
//   { action:"busy",   connection, emails, from, to }                      -> { people }
// `key`: the page's own id for something new: asked for again under it, it's the one that's there. `tried`: in other words this time, or for
// another calendar, and these are the ones it was sent to before. changed_days: nothing was done yet, since `count` days of the series that
// were changed by themselves would lose that; asked for again with anyway:true, they do. `before`: what a change wrote over, as the provider
// had it, and what it left; sent again as `back`, an Undo puts exactly that back, if what it left is still there (calEvent.ts: Before). Without
// it the change can't be taken back. An answer reaches whoever asked unless
// tell is false. `maybe`, with a refusal: nobody can tell whether it was done. `series`: more than this one was changed, so the page reads its days again.
// ============================================================
import { AccountError, accountFor, type Account } from "./calAccounts.ts";
import { along, booked } from "./calBooked.ts";
import { eventId } from "./calendars.ts";
import { isMain, LIMITS, shownAddress, wrong, type Before, type Which } from "./calEvent.ts";
import { details, startOf, type Raw } from "./calRead.ts";
import { answerRaw, busyTimes, changeRaw, createAgain, createRaw, madeRaw, moveRaw, readRaw, deleteRaw, WriteError, type EventInput, type How } from "./calWrite.ts";
import { closedFor } from "./door.ts";

export const ACTIONS = ["create", "made", "change", "move", "delete", "answer", "event", "busy"];
const STATUS: Record<string, number> = { changed: 409, changed_days: 409, gone: 404, no: 403, reconnect: 409, unavailable: 502, wrong: 400, not_yet: 403 };
const MAX_ID = 1024, MAX_BUSY = 20, MAX_DAYS = 62, MAX_TRIED = 8;

// (an address made with "." or ".." is another one: the calendar's own, in place of an event's)
const id = (v: unknown, what: string): string => (typeof v === "string" && v && v.length <= MAX_ID && !/^\.\.?$/.test(v) ? v : wrong(`Which ${what}?`));
const which = (v: unknown): Which => (v === undefined || v === null ? "this" : v === "this" || v === "following" || v === "all" ? v : wrong("This one, the ones after it too, or all of them?"));

/** An event as the page has it (ExternalEvent). Its calendar's name and colour are the page's to add. */
/** the series itself. It comes back where none of its days is at the time that was asked for (its first one is left out of it), or none could be
 *  looked up: what's done to that one is done to all of them, so the page has to know */
const whole = (e: Raw): boolean => !e.recurringEventId && !e.seriesMasterId && (Array.isArray(e.recurrence) ? e.recurrence.length > 0 : !!e.recurrence);
export function eventFrom(a: Account, calendar: string, e: Raw, repeat?: string | null) {
  return {
    id: eventId(a.provider, a.connectionId, calendar, String(e.id)), title: String(e.summary ?? e.subject ?? "") || "(no title)", ...startOf(a.provider, e), provider: a.provider,
    connectionId: a.connectionId, calendarId: calendar, ...details(a.provider, e, { writes: a.writes, email: a.email, all: true, main: isMain(a, calendar) }), ...(whole(e) ? { whole: true as const } : {}), ...(repeat === undefined ? {} : { repeat }),
  };
}

/** One of ACTIONS, for the person who's signed in. `admin`: a client with the service key. */
// deno-lint-ignore no-explicit-any
export async function calendarAction(admin: any, userId: string, action: string, b: Record<string, unknown>): Promise<{ status: number; body: Record<string, unknown> }> {
  const ok = (body: Record<string, unknown>) => ({ status: 200, body });
  try {
    if (action !== "event" && action !== "busy" && action !== "made") {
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
    const key = typeof b.key === "string" && /^[a-v0-9]{16,64}$/.test(b.key) ? b.key : undefined, tried: { account: Account; calendarId: string }[] = [];
    if ((action === "create" || action === "made") && key && Array.isArray(b.tried)) {
      if (b.tried.length > MAX_TRIED) return wrong("Close this one and begin again.");
      for (const t of b.tried as Record<string, unknown>[]) {
        // (an account that was disconnected since can't be asked, and has nothing Kanbo could change)
        const its = t?.connection === a.connectionId ? a : await accountFor(admin, userId, String(t?.connection ?? "")).catch((x) => { if (x instanceof AccountError && x.reason === "gone") return null; throw x; });
        if (its) tried.push({ account: its, calendarId: id(t?.calendar, "calendar") });
      }
    }
    if (action === "made") {
      if (!key || !tried.length) return wrong("Which event?");
      const it = await madeRaw(key, tried); return ok({ event: it && eventFrom(it.account, it.calendarId, it.event) });
    }
    const calendar = id(b.calendar, "calendar"), how: How = { tell: b.tell === true };
    if (action === "create" && key) how.key = key;
    if (action === "answer" && typeof b.tell !== "boolean") delete how.tell;
    if (action === "create" && how.key && tried.length) {
      return ok({ event: eventFrom(a, calendar, await createAgain(a, calendar, b.event as EventInput, { ...how, key: how.key }, tried)) });
    }
    if (action === "create") return ok({ event: eventFrom(a, calendar, await createRaw(a, calendar, b.event as EventInput, how)) });
    const ref = id(b.ref, "event");
    if (action === "event") { const { event, repeat } = await readRaw(a, calendar, ref); return ok({ event: eventFrom(a, calendar, event, repeat) }); }
    how.which = which(b.which); how.anyway = b.anyway === true;
    if (typeof b.etag === "string" && b.etag) how.etag = b.etag.slice(0, 500);
    if (b.note !== undefined && b.note !== null) {
      if (typeof b.note !== "string") return wrong("Kanbo couldn't read that note.");
      how.note = b.note.replace(/[\u0000-\u0008\u000b-\u001f\u007f]+/g, "").trim();
      if (how.note.length > LIMITS.note) return wrong(`A note can be up to ${LIMITS.note.toLocaleString("en-GB")} characters long.`);
    }
    const more = (e: Raw) => how.which !== "this" || !!e.recurrence;
    if (action === "change") {
      let before: Before | undefined; how.wrote = (x) => { before = x; }; if (b.back !== undefined && b.back !== null) how.back = b.back as Before;   // (looked at in changeRaw)
      const e = await changeRaw(a, calendar, ref, b.event as Partial<EventInput>, how); return ok({ event: eventFrom(a, calendar, e), series: more(e), ...(before ? { before } : {}) });
    }
    if (action === "move") {
      const t = (b.to ?? {}) as Record<string, unknown>, into = t.connection === a.connectionId ? a : await accountFor(admin, userId, String(t.connection ?? "")), cal = id(t.calendar, "calendar");
      const e = await moveRaw(a, calendar, ref, { account: into, calendarId: cal, booked: booked(admin, userId, a, calendar, { account: into, calendarId: cal }), moved: along(admin, userId, a, calendar, cal) }, how);
      return ok({ event: eventFrom(into, cal, e), series: more(e) });
    }
    if (action === "delete") { await deleteRaw(a, calendar, ref, how); return ok({ ok: true }); }
    const said = b.answer;
    if (said !== "yes" && said !== "no" && said !== "maybe") return wrong("Yes, no or maybe?");
    return ok({ ok: true, event: eventFrom(a, calendar, await answerRaw(a, calendar, ref, said, how)) });
  } catch (e) {
    if (e instanceof WriteError || e instanceof AccountError) {
      // (what was refused and why it was, never whose or what)
      if (e.reason === "unavailable") console.warn("calendar:", action, e.reason);
      return { status: STATUS[e.reason] ?? 500, body: { error: e.message, reason: e.reason, ...(e instanceof WriteError && e.count !== undefined ? { count: e.count } : {}), ...(e instanceof WriteError && (e.maybe || e.lost) ? { maybe: true } : {}) } };
    }
    throw e;
  }
}
