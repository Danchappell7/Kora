// ============================================================
// KANBO — looking for one event of Kanbo's own in Google Calendar or Outlook:
// is it there, and where? Was it really deleted, or can it just not be found?
// And one that was asked for and no answer came: was it made? For booking links
// (book/handler.ts), where a wrong "deleted" gives somebody's time away.
// Pure apart from `fetch`.
//
// Google: a deleted event goes on answering with status "cancelled". But one
// that was put in another calendar leaves such a one behind too, with little
// more than its id (developers.google.com/…/v3/reference/events, `status`). So
// it's looked for in every calendar of the account before it counts as deleted.
// Outlook: with lasting ids (Account.lasting) an event is found by its id
// wherever it is in the mailbox. Microsoft says that a cancelled event goes to
// Deleted Items, and that a lasting id stays the same in another folder
// (learn.microsoft.com/en-us/graph/api/event-cancel, …/outlook-immutable-id),
// but not whether it's still given out from there. So the calendar it's in is
// looked up as well, and one that's in none of them is said to be "nowhere".
// A calendar that refuses to show single events (403) isn't where it is, unless
// it's the one it was in last.
// One that was made to repeat keeps its id in both, and is the whole series
// from then on: Google says so with `recurrence`, Outlook with `type`. What's
// wanted then is one day of it (How.day), wherever that is now. Google has a
// day that was deleted alone among the series' instances as "cancelled", if
// asked for those too, and any day by when it began at first
// (`originalStartTime`); Outlook names the deleted ones (`cancelledOccurrences`)
// and the changed ones (`exceptionOccurrences`). A day that isn't there though
// the series is, and wasn't deleted either, can't be found: somebody may have
// cut the series in two.
// ============================================================
import type { Account } from "./calAccounts.ts";
import { instantOf } from "./bookingDays.ts";
import { call, firstDay, WriteError, type How, type When } from "./calEvent.ts";
import * as google from "./calGoogle.ts";
import { idIn, seriesOf, whenOf } from "./calGraph.ts";
import { GRAPH_SELECT, graphTime, startOf, type Raw } from "./calRead.ts";
import { written, type Written } from "./calWrite.ts";
import { addDays, localDay } from "./crm/time.ts";

/** There, in this calendar; deleted; in no calendar of the account, though it's there by its id (Outlook: it may have been deleted this minute,
 *  or be on its way to another one); or not to be found, which says nothing. series: it repeats, and this is its one day, which began then before it
 *  was moved by itself; first: it's the first of them. */
export type Found = { at: Written; calendar: string; series?: string; first?: boolean } | "deleted" | "nowhere" | "unseen";
/** Which day of it, if it repeats: the one that began `at`, in a `zone` of its own where the series has none. first: that was the series' first
 *  day when it was last seen, or the meeting didn't repeat yet. */
export interface Day { at: string; zone: string; first?: boolean }
type Asking = Pick<How, "fetch"> & { day?: Day };
/** …that day: where it is, and when it began at first */
type OneDay = { id: string; start: string; end: string; allDay: boolean; began: string } | "deleted" | "unseen";

const GOOGLE = "https://www.googleapis.com/calendar/v3", GRAPH = "https://graph.microsoft.com/v1.0/me", UTC = { Prefer: 'outlook.timezone="UTC"' };
const graphAt = (cal: string) => (cal === "primary" ? GRAPH : `${GRAPH}/calendars/${encodeURIComponent(cal)}`);
/** null: it isn't there (404, 410). Anything else that goes wrong is thrown. */
const one = async (p: Promise<Raw>): Promise<Raw | null> => { try { return await p; } catch (e) { if (e instanceof WriteError && e.reason === "gone") return null; throw e; } };
/** …and a calendar that won't show what's in it hasn't got it, except the one it was in last (`home`) */
const shy = async <T>(cal: string, home: string, p: Promise<T | null>): Promise<T | null> => { try { return await p; } catch (e) { if (cal !== home && e instanceof WriteError && e.reason === "no") return null; throw e; } };
const googleEvent = (a: Account, cal: string, id: string, how: Asking) => one(call("Google", { a, fetch: how.fetch, url: `${GOOGLE}/calendars/${encodeURIComponent(cal)}/events/${encodeURIComponent(id)}` }));
const listOf = (d: Raw | null): Raw[] => (Array.isArray(d?.value ?? d?.items) ? (d!.value ?? d!.items) as Raw[] : []);

/** The first of them that has it, six at a time. */
async function first<T>(all: string[], ask: (cal: string) => Promise<T | null>): Promise<{ cal: string; got: T } | null> {
  for (let i = 0; i < all.length; i += 6) {
    const some = all.slice(i, i + 6), got = await Promise.all(some.map(ask)), at = got.findIndex((g) => g !== null);
    if (at >= 0) return { cal: some[at], got: got[at]! };
  }
  return null;
}
const MOST = 48, MANY = 250;

const iso = (ms: number) => new Date(ms).toISOString(), startsAt = (w: When, zone: string) => (w.allDay ? instantOf(w.day, 0, zone) : w.start);
/** The day somebody means: what it's called where the series is, and, should there be none of that name, whether it's the series' first: then
 *  all of it was put earlier or later, and its first day is the one. */
function meant(first: When, want: Day | undefined): { at: number; day: string; zone: string; first: boolean } {
  const zone = first.allDay ? want?.zone ?? "UTC" : first.tz, at = want ? Date.parse(want.at) : startsAt(first, zone);
  return { at, day: localDay(at, zone), zone, first: !want || !!want.first };
}
async function googleDay(a: Account, cal: string, e: Raw, how: Asking): Promise<OneDay> {
  const s = google.seriesOf(e), want = meant(s.first, how.day);
  const was = (x: Raw) => (x.originalStartTime?.date ? instantOf(x.originalStartTime.date, 0, want.zone) : Date.parse(x.originalStartTime?.dateTime));
  const is = (x: Raw): OneDay => (x.status === "cancelled" ? "deleted" : { id: String(x.id), ...startOf("google", x), began: iso(was(x)) });
  const ask = (q: Record<string, string>) => call("Google", { a, fetch: how.fetch, url: `${GOOGLE}/calendars/${encodeURIComponent(cal)}/events/${encodeURIComponent(String(e.id))}/instances?${new URLSearchParams({ showDeleted: "true", fields: "nextPageToken,items(id,status,originalStartTime,start,end)", ...q })}` });
  // (by itself first. Google doesn't say in which form it takes that, so a refusal of it is no answer)
  if (!s.first.allDay) { const d = await ask({ originalStart: iso(want.at), maxResults: "10" }).catch((x) => { if (x instanceof WriteError && (x.reason === "wrong" || x.reason === "gone")) return null; throw x; }), x = listOf(d).find((i) => i.status !== "cancelled" && was(i) === want.at); if (x) return is(x); }
  let gone = false, begins: Raw | null = null, page: unknown = "";
  for (let i = 0; i < 4 && typeof page === "string"; i++) {
    const d: Raw = await ask({ maxResults: "2500", ...(page ? { pageToken: page } : {}) });
    for (const x of listOf(d)) {
      if (!Number.isFinite(was(x))) continue;
      if (localDay(was(x), want.zone) === want.day) { if (x.status !== "cancelled") return is(x); gone = true; }
      if (!begins || was(x) < was(begins)) begins = x;
    }
    page = d.nextPageToken;
  }
  // (another calendar program may have written a day it left out in the series' own lines)
  if (gone || (await google.ownDays(a, cal, e, s, want.day, how)).gone.includes(want.day)) return "deleted";
  return want.first && begins ? is(begins) : "unseen";
}
async function outlookDay(a: Account, cal: string, e: Raw, how: Asking): Promise<OneDay> {
  const s = seriesOf(e), want = meant(s.first, how.day), at = `${graphAt(cal)}/events/${encodeURIComponent(String(e.id))}`, ask = (url: string) => call("Outlook", { a, fetch: how.fetch, headers: UTC, url });
  const is = (x: Raw, first: number): OneDay => (x.isCancelled ? "deleted" : { id: String(x.id), ...startOf("microsoft", x), began: iso(first) }), dayOf = (x: unknown) => /\.(\d{4}-\d\d-\d\d)$/.exec(String(x))?.[1];
  const own = await ask(`${at}?$select=cancelledOccurrences,exceptionOccurrences&$expand=exceptionOccurrences`), gone = (Array.isArray(own.cancelledOccurrences) ? own.cancelledOccurrences as unknown[] : []).map(dayOf);
  const changed = (Array.isArray(own.exceptionOccurrences) ? own.exceptionOccurrences as Raw[] : []).map((x) => ({ x, first: typeof x.originalStart === "string" ? Date.parse(graphTime({ dateTime: x.originalStart })) : NaN, day: dayOf(x.occurrenceId) }));
  const look = async (day: string, ms: number): Promise<OneDay | null> => {
    const own = changed.find((c) => c.day === day || c.first === ms); if (own) return is(own.x, Number.isFinite(own.first) ? own.first : ms);
    const some = listOf(await ask(`${at}/instances?startDateTime=${addDays(day, -1)}T00:00:00Z&endDateTime=${addDays(day, 2)}T00:00:00Z&$top=50&$select=id,type,start,end,isAllDay,isCancelled,originalStartTimeZone`));
    // (one that stands on this day because it was moved there is another one)
    const x = some.find((o) => o.type !== "exception" && firstDay(whenOf(o)) === day);
    return x ? is(x, startsAt(whenOf(x), want.zone)) : gone.includes(day) ? "deleted" : null;
  };
  return await look(want.day, want.at) ?? (want.first ? await look(firstDay(s.first), startsAt(s.first, want.zone)) : null) ?? "unseen";
}

async function inGoogle(a: Account, ref: string, known: string[], how: Asking): Promise<Found> {
  let whole = false;
  const look = async (cal: string) => {
    const e = await shy(cal, known[0], googleEvent(a, cal, ref, how));
    if (e?.status !== "cancelled") return e;
    // (one that was deleted keeps its words and its time; what a move leaves behind has neither)
    whole ||= !!(e.start || e.summary);
    return null;
  };
  const at = async (e: { cal: string; got: Raw }): Promise<Found> => {
    if (!Array.isArray(e.got.recurrence) || !e.got.recurrence.length) return { at: written(a, e.got), calendar: e.cal };
    const day = await googleDay(a, e.cal, e.got, how); return typeof day === "string" ? day : theDay(ref, day, e.cal, google.seriesOf(e.got).first, how);
  };
  for (const cal of known) { const e = await look(cal); if (e) return await at({ cal, got: e }); }
  const all = listOf(await call("Google", { a, fetch: how.fetch, url: `${GOOGLE}/users/me/calendarList?maxResults=250&minAccessRole=writer&fields=items(id,primary)` }));
  const rest = all.filter((c) => !(c.primary && known.includes("primary"))).map((c) => String(c.id)).filter((id) => !known.includes(id)).slice(0, MOST);
  const there = await first(rest, look);
  return there ? await at(there) : whole ? "deleted" : "unseen";
}

/** (under the id of the series: that's what a booking keeps) */
const theDay = (ref: string, { start, end, allDay, began }: Exclude<OneDay, string>, calendar: string, first: When, how: Asking): Found => {
  const zone = first.allDay ? how.day?.zone ?? "UTC" : first.tz;
  return { at: { ref, start, end, allDay }, calendar, series: began, first: localDay(Date.parse(began), zone) === localDay(startsAt(first, zone), zone) };
};

async function inOutlook(a: Account, ref: string, known: string[], how: Asking): Promise<Found> {
  const get = (url: string) => one(call("Outlook", { a, fetch: how.fetch, headers: UTC, url }));
  const by = await first([...new Set(["primary", ...known])], (cal) => shy(cal, known[0], get(`${graphAt(cal)}/events/${encodeURIComponent(ref)}?$select=${GRAPH_SELECT},recurrence`))), e = by?.got;
  if (!by || !e) return (await get(`${known[0] === "primary" ? `${GRAPH}/calendar` : graphAt(known[0])}?$select=id`)) ? "deleted" : "unseen";
  if (e.isCancelled) return "deleted";
  // (a calendar shows the days of a series and never the series. That it's there at all is seen in its first weeks)
  const day = e.type === "seriesMaster" ? await outlookDay(a, by.cal, e, how) : null; if (day === "deleted") return day;
  const at = day && day !== "unseen" ? day : startOf("microsoft", e), wide = at.allDay ? 86_400_000 : 0, when = (t: string, more: number) => encodeURIComponent(iso(Date.parse(t) + more));
  let whole = true;   // was every calendar looked at, and everything in it?
  const has = async (cal: string) => {
    const some = listOf(await shy(cal, known[0], get(`${graphAt(cal)}/calendarView?startDateTime=${when(at.start, -wide)}&endDateTime=${when(at.end, day === "unseen" ? 40 * 86_400_000 : wide)}&$select=id,seriesMasterId&$top=${MANY}`)));
    if (some.length >= MANY) whole = false;
    return some.some((x) => x.id === e.id || (!!day && (x.seriesMasterId === e.id || (day !== "unseen" && x.id === day.id)))) ? true : null;
  };
  let there = await first(known.slice(0, 1), has) ?? await first(known.slice(1), has);
  if (!there) {
    const all = listOf(await call("Outlook", { a, fetch: how.fetch, url: `${GRAPH}/calendars?$top=100&$select=id,isDefaultCalendar` }));
    const rest = all.filter((c) => !(c.isDefaultCalendar && known.includes("primary"))).map((c) => String(c.id)).filter((id) => !known.includes(id));
    if (rest.length > MOST || all.length >= 100) whole = false;
    there = await first(rest.slice(0, MOST), has);
  }
  return !there ? (whole ? "nowhere" : "unseen") : !day ? { at: written(a, e), calendar: there.cal } : day === "unseen" ? day : theDay(ref, day, there.cal, seriesOf(e).first, how);
}

/** One event, by the id Kanbo kept: `known` are the calendars it may be in, the one it was in first; how.day: which day it is, should it repeat. */
export async function lookUp(a: Account, ref: string, known: string[], how: Asking = {}): Promise<Found> {
  if (a.provider === "google") return await inGoogle(a, ref, known, how);
  const f = await inOutlook(a, ref, known, how);
  // (put at another time between the questions, it was looked for where it isn't any more: so that's only said after a second look)
  return f === "nowhere" ? await inOutlook(a, ref, known, how) : f;
}

/** An event that was asked for under this key (How.key) and may have been made, at the earliest at `since`. Null: it hasn't been, or is gone
 *  again. Thrown when that can't be told. */
export async function findNew(a: Account, cal: string, key: string, since: number, how: Asking = {}): Promise<Written | null> {
  if (a.provider === "google") { const e = await googleEvent(a, cal, key, how); return e && e.status !== "cancelled" ? written(a, e) : null; }
  const few = 50, all = listOf(await call("Outlook", { a, fetch: how.fetch, headers: UTC, url: `${graphAt(cal)}/events?$select=${GRAPH_SELECT},transactionId,createdDateTime&$orderby=${encodeURIComponent("createdDateTime desc")}&$top=${few}` }));
  const own = idIn(cal, key), e = all.find((x) => x.transactionId === own);
  if (e) return e.isCancelled ? null : written(a, e);
  // (so many new ones since that it may be further down)
  if (all.length >= few && all.every((x) => !(Date.parse(String(x.createdDateTime)) < since - 120_000))) throw new WriteError("unavailable", "Outlook has too many new events to find this one.");
  return null;
}
