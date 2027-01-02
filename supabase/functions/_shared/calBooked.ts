// KANBO — a meeting somebody booked (0070) that the Calendar page puts in
// another calendar by copying it: the copy has an id of its own, so the booking
// is told of it, after the copy is there and before the old one is deleted.
// Otherwise the old one's end would be taken for a cancellation.
//
// While that goes on nobody else touches it. Before the copy is made the
// booking is taken the way a look takes it that's about to cancel it
// (`going_at`, 0070's book_go: nobody else may for a minute). So:
//   - somebody who cancels it meanwhile only leaves their wish (`leaving`), and
//     whoever moves it carries that out at the end, in the new calendar;
//   - a guest who moves it holds the new time first and looks then whether it's
//     taken (book/handler.ts: move). Here it's taken first, and then it's looked
//     whether there's such a hold: one of the two always sees the other.
// Should it take longer than that minute, the booking says so (take), and the
// copy goes again. A database that doesn't answer is asked again, twice; if it
// still doesn't, nothing is moved. Where there are no booking links, nothing
// else changes.
//
// What somebody wanted before that, and the calendar didn't take then, is only
// carried out if the meeting still is the one they meant: at another time it's
// a new one, and what has begun stays (0070's book_at; book/handler.ts: looked).
//
// A Google calendar can be shared between two accounts of one person. It's the
// same calendar with the same events then, whichever of the two it's seen
// through: so a booking there is found by its calendar too, not only by the
// account it's kept under, and goes along also when Google moves the event
// within the other account (along).
//
// The page reads Outlook's ordinary ids, and a booking keeps the ones that last
// (Account.lasting): learn.microsoft.com/en-us/graph/api/user-translateexchangeids.
import type { Account } from "./calAccounts.ts";
import { noLinks } from "./booking.ts";
import { call, WriteError, type How } from "./calEvent.ts";
import { lookUp } from "./calFind.ts";
import type { Raw } from "./calRead.ts";
import { written } from "./calWrite.ts";
import { localDay } from "./crm/time.ts";

/** The ids a booking would have kept for these events. */
async function lasting(a: Account, ids: string[], fetch?: typeof globalThis.fetch): Promise<string[]> {
  if (a.provider === "google") return ids;
  const d = await call("Outlook", { a, fetch, method: "POST", silent: 8_000, url: "https://graph.microsoft.com/v1.0/me/translateExchangeIds", body: { inputIds: ids, sourceIdType: "restId", targetIdType: "restImmutableEntryId" } });
  const got = new Map((Array.isArray(d.value) ? d.value as Raw[] : []).map((x) => [x.sourceId, x.targetId]));
  return ids.map((id) => String(got.get(id) ?? ""));
}
/** the series an event is a day of */
const series = (e: Raw): string | undefined => e.recurringEventId ?? e.seriesMasterId;
/** when a day of a series began at first: a moment, or a day when it takes whole ones */
function began(e: Raw): { at: number } | { day: string } {
  const o = e.originalStartTime;
  if (o?.date || e.isAllDay) return { day: o?.date ?? String(e.originalStart ?? e.start?.dateTime).slice(0, 10) };
  const t = o?.dateTime ?? e.originalStart ?? e.start?.dateTime;
  return { at: Date.parse(/[zZ]$|[+-]\d\d:\d\d$/.test(t) ? t : `${t}Z`) };
}
interface Kept {
  id: string; state: "booked" | "cancelled"; event_ref: string | null; connection_id: string | null; calendar_id: string; starts_at: string; ends_at: string; series: "first" | "day" | null; day_at: string | null; zone: string; guest_email: string;
  /** since when somebody is at it; who wants it cancelled, and why */
  going_at: string | null; leaving: string | null; reason: string; guest_reason: string;
}
const KEPT = "id, state, event_ref, connection_id, calendar_id, starts_at, ends_at, series, day_at, zone, guest_email, going_at, leaving, reason, guest_reason";
/** Is the day of a series that's being copied the one that was booked? All of it may have been put at another time since Kanbo looked last, so
 *  that's asked now; when that can't be said, as it was. At another hour it's the same day. */
async function same(a: Account, calendar: string, b: Kept, was: Raw, fetch?: typeof globalThis.fetch): Promise<boolean> {
  const kept = b.day_at ?? b.starts_at, now = await lookUp({ ...a, lasting: true }, b.event_ref!, [calendar], { fetch, day: { at: kept, zone: b.zone, first: b.series !== "day" } }).catch(() => null);
  const day = localDay(Date.parse((now && typeof now === "object" && now.series) || kept), b.zone), it = began(was);
  return ("day" in it ? it.day : localDay(it.at, b.zone)) === day;
}

const MIN = 60_000, PAUSES = [250, 1_000], ms = (t: string | null | undefined): number => (t ? Date.parse(t) : NaN);
const no = (reason: "gone" | "changed" | "unavailable", words: string) => new WriteError(reason, words);
const away = () => no("unavailable", "Kanbo couldn't move this just now, and nothing has changed. Try again in a moment.");
const cancelled = () => no("gone", "This meeting was cancelled in the meantime, so it isn't in your calendar any more.");
/** there are no booking links here (0070 hasn't been run) */
const missing = (e: unknown): boolean => ["42P01", "PGRST205"].includes(String((e as { code?: unknown } | null)?.code));
/** Asked three times at the most. Then it's said that nothing was moved: so until then nothing is, or it can be put back. */
async function again<T>(ask: () => Promise<T>): Promise<T> {
  for (let i = 0; ; i++) {
    try { return await ask(); } catch (e) {
      if (missing(e)) throw e;
      if (i >= PAUSES.length) { console.warn("calendar: a booking can't be asked about"); throw away(); }
      await new Promise((r) => setTimeout(r, PAUSES[i]));
    }
  }
}
const got = async <T>(q: PromiseLike<{ data: unknown; error: unknown }>): Promise<T> => { const { data, error } = await q; if (error) throw error; return data as T; };

/** A booked meeting on its way to another calendar (moveRaw). What's thrown is a WriteError, in words. */
export interface Moving {
  /** the copy is there, and is the booking from now on. Thrown: it isn't, so the copy has to go and the old one stays */
  follow(made: Raw): Promise<void>;
  /** the old one wouldn't go: it's the booking again, and the copy can go. Thrown: nobody knows, so the copy has to stay */
  back(): Promise<void>;
  /** The old one is gone. Whoever wanted it cancelled in the meantime gets that now: `drop` takes the copy out, and says whether it's gone.
   *  Null: it's moved. Otherwise why it isn't, in words: it's cancelled. */
  end(drop: (how: How) => Promise<boolean>): Promise<WriteError | null>;
  /** it isn't moved after all, or nobody can say: others may see to it again */
  letGo(): Promise<void>;
  /** somebody wanted it cancelled when it was looked at last: then the guest hears of the old one's end whatever was said */
  wanted: boolean;
}
/** Their bookings that may be events of this calendar, as this account shows it. */
// deno-lint-ignore no-explicit-any
async function there(admin: any, userId: string, a: Account, calendar: string): Promise<Kept[]> {
  const all = await again(() => got<Kept[] | null>(admin.from("bookings").select(KEPT).eq("user_id", userId).eq("state", "booked").gt("ends_at", new Date(Date.now() - 7 * 86_400_000).toISOString()).limit(1000)))
    .catch((e) => { if (missing(e)) return []; throw e; }) ?? [];
  // (one that's kept here may have been put in another calendar of this account since. Outlook calls the same event something else in each account)
  return all.filter((b) => b.connection_id === a.connectionId || (a.provider === "google" && b.calendar_id === calendar));
}
/** For moveRaw: this person's own bookings there, asked before the event is read, so that one that's cancelled after that is noticed. Gives back
 *  what takes the one that's this event, just before it's copied. Null: it's nobody's booking. */
// deno-lint-ignore no-explicit-any
export const booked = (admin: any, userId: string, from: Account, calendar: string, to: { account: Account; calendarId: string }, fetch?: typeof globalThis.fetch) => async (): Promise<(was: Raw) => Promise<Moving | null>> => {
  const all = await there(admin, userId, from, calendar);
  return async (was) => {
    // (most events are nobody's booking: then nothing is asked of Outlook)
    if (!all.length) return null;
    // (Outlook doesn't answer that: one whose guest isn't a guest's who booked goes all the same)
    const whole = series(was), ids = () => lasting(from, [whole ?? String(was.id)], fetch), asked = new Set(((Array.isArray(was.attendees) ? was.attendees : []) as Raw[]).map((p) => String(p.email ?? p.emailAddress?.address ?? "").toLowerCase()));
    const [old] = await (all.some((x) => asked.has(x.guest_email)) ? again(ids) : ids().catch(() => [""])), b = old ? all.find((x) => x.event_ref === old) : undefined;
    return b && (!whole || await same(from, calendar, b, was, fetch)) ? await taken(admin, userId, b, was, { account: from, calendarId: calendar }, to, fetch) : null;
  };
};

/** For moveRaw, after Google has moved an event within one account. It keeps its id, but the booking is told where it is now: one that's kept under
 *  another account of theirs may not see it there; and seen through another account from now on, it's found by its calendar (there). (Not noted
 *  after three tries: one that's kept here looks for it, and of the others it's said that it can't be found.) */
// deno-lint-ignore no-explicit-any
export const along = (admin: any, userId: string, a: Account, calendar: string, to: string) => async (e: Raw): Promise<void> => {
  const ref = series(e) ?? String(e.id), b = (await there(admin, userId, a, calendar).catch(() => [])).find((x) => x.event_ref === ref);
  if (b) await again(() => got(admin.rpc("book_follow", { p_user: userId, p_booking: b.id, p_ref: ref, p_to_connection: a.connectionId, p_to_calendar: to, p_to_ref: ref }))).catch(() => undefined);
};

// deno-lint-ignore no-explicit-any
async function taken(admin: any, userId: string, b: Kept, was: Raw, from: { account: Account; calendarId: string }, to: { account: Account; calendarId: string }, fetch?: typeof globalThis.fetch): Promise<Moving> {
  const old = b.event_ref!, is = written(from.account, was);
  let mine = NaN, now = "";   // since when it's ours, and the copy's id
  /** …and is that still to be done? (of a series nothing is taken out from here: the next look says so to both of them) */
  const wants = (at: Kept): boolean => !!at.leaving && !was.recurrence && ms(is.start) === ms(at.starts_at) && ms(is.end) === ms(at.ends_at) && ms(is.start) > Date.now();
  const stands = async (): Promise<Kept | undefined> => (await again(() => got<Kept[] | null>(admin.from("bookings").select(KEPT).eq("id", b.id).limit(1))))?.[0];
  const going = (at: string | null) => admin.from("bookings").update({ going_at: at }).eq("id", b.id).eq("state", "booked");
  const letGo = async () => { await again(() => got(going(null).eq("going_at", new Date(mine).toISOString()).select("id"))).catch(() => undefined); };
  const take = async () => {
    const at = await stands(), busy = no("changed", "This meeting is just being changed or cancelled. Look at it again in a minute.");
    if (at?.state !== "booked") throw cancelled();
    if (at.event_ref !== old || ms(at.starts_at) !== ms(b.starts_at)) throw no("changed", "This meeting was moved in the meantime. Look at it again before you move it.");
    if (at.going_at && ms(at.going_at) !== mine && ms(at.going_at) > Date.now() - MIN) throw busy;
    const next = Date.now(), its = (await again(() => { const q = going(new Date(next).toISOString()).eq("event_ref", old); return got<unknown[]>((at.going_at ? q.eq("going_at", at.going_at) : q.is("going_at", null)).select("id")); })).length > 0;
    // (somebody else was faster; or only the answer to the first try was lost)
    if (!its) { const since = await stands(); if (ms(since?.going_at) !== next) throw since?.state === "booked" ? busy : cancelled(); }
    mine = next; moving.wanted = wants(at);
    const held = await again(() => got<{ touched_at: string; unsure: boolean }[] | null>(admin.from("bookings").select("touched_at, unsure").eq("moves", b.id).eq("state", "held").limit(20))).catch(async (e) => { await letGo(); throw e; });
    // (as long as 0070's book_live has it)
    if (!held?.some((h) => ms(h.touched_at) > Date.now() - (h.unsure ? 10 : 3) * MIN)) return;
    await letGo(); throw no("changed", "Your guest is moving this meeting to another time just now. Look at it again in a minute.");
  };
  const tell = (args: Record<string, unknown>) => got<boolean>(admin.rpc("book_follow", { p_user: userId, p_booking: b.id, ...args }));
  const moving: Moving = {
    wanted: false, letGo,
    async follow(made) {
      await take();
      [now] = await again(() => lasting(to.account, [series(made) ?? String(made.id)], fetch));
      // (one day that's copied is a meeting by itself)
      const args = { p_ref: old, p_to_connection: to.account.connectionId, p_to_calendar: to.calendarId, p_to_ref: now, p_join: written(to.account, made).join?.url ?? "", ...(series(was) ? { p_series: "" } : {}) };
      // (not answered at all: should it be done all the same, it's put back)
      const done = await again(() => tell(args)).catch(async (e) => { await moving.back().catch(() => undefined); throw e; });
      if (done) return;
      const at = await stands(); if (at?.event_ref !== now) throw at?.state === "booked" ? away() : cancelled();
    },
    async back() { await again(() => tell({ p_ref: now, p_to_connection: b.connection_id ?? from.account.connectionId, p_to_calendar: from.calendarId, p_to_ref: old, p_join: written(from.account, was).join?.url ?? "", p_series: b.series ?? "", p_day: b.day_at })); },
    async end(drop) {
      try {
        // (in one step: a wish that comes after this finds it free)
        if ((await again(() => got<unknown[]>(going(null).eq("going_at", new Date(mine).toISOString()).is("leaving", null).select("id")))).length) return null;
        const at = await stands();
        if (at?.state === "cancelled") { await drop({ tell: true }); return cancelled(); }
        if (!at?.leaving || ms(at.going_at) !== mine) return null;
        const why = at.reason || at.guest_reason; if (!wants(at) || !await drop({ tell: true, ...(why ? { note: noLinks(why) } : {}) })) { await letGo(); return null; }
        // (not written down: the next look finds it gone, and whose wish it was)
        await again(() => got(admin.rpc("book_cancel", { p_id: b.id, p_ref: now }))).catch(() => undefined);
        return cancelled();
      } catch { return null; }   // (it's moved all the same. It's free again in a minute, and a wish is seen to with the next look)
    },
  };
  await take();
  return moving;
}
