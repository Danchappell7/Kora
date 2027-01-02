// KANBO — a meeting somebody booked (0070) that the Calendar page puts in
// another calendar by copying it: the copy has an id of its own, so the booking
// is told of it, after the copy is there and before the old one is deleted.
// Otherwise the old one's end would be taken for a cancellation. Best effort:
// if it doesn't work, or there are no booking links here, nothing else changes.
//
// The page reads Outlook's ordinary ids, and a booking keeps the ones that last
// (Account.lasting): learn.microsoft.com/en-us/graph/api/user-translateexchangeids.
import type { Account } from "./calAccounts.ts";
import { call } from "./calEvent.ts";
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
interface Kept { id: string; event_ref: string | null; calendar_id: string; starts_at: string; series: "first" | "day" | null; day_at: string | null; zone: string }
/** Is the day of a series that's being copied the one that was booked? All of it may have been put at another time since Kanbo looked last, so
 *  that's asked now; when that can't be said, as it was. At another hour it's the same day. */
async function same(a: Account, calendar: string, b: Kept, was: Raw, fetch?: typeof globalThis.fetch): Promise<boolean> {
  const kept = b.day_at ?? b.starts_at, now = await lookUp({ ...a, lasting: true }, b.event_ref!, [calendar], { fetch, day: { at: kept, zone: b.zone, first: b.series !== "day" } }).catch(() => null);
  const day = localDay(Date.parse((now && typeof now === "object" && now.series) || kept), b.zone), it = began(was);
  return ("day" in it ? it.day : localDay(it.at, b.zone)) === day;
}

/** For moveRaw: what's done with (the old one, its copy), for this person's own bookings. Gives back the way back, for an old one that wouldn't go. */
// deno-lint-ignore no-explicit-any
export const follow = (admin: any, userId: string, from: Account, calendar: string, to: { account: Account; calendarId: string }, fetch?: typeof globalThis.fetch) => async (was: Raw, made: Raw): Promise<(() => Promise<void>) | void> => {
  // (most events are nobody's booking: then nothing is asked of Outlook)
  const { data } = await admin.from("bookings").select("id, event_ref, calendar_id, starts_at, series, day_at, zone").eq("user_id", userId).eq("connection_id", from.connectionId).eq("state", "booked").gt("ends_at", new Date(Date.now() - 7 * 86_400_000).toISOString()).limit(1000);
  const all = (Array.isArray(data) ? data : []) as Kept[]; if (!all.length) return;
  const whole = series(was), [old] = await lasting(from, [whole ?? String(was.id)], fetch), b = old ? all.find((x) => x.event_ref === old) : undefined;
  if (!b || (whole && !await same(from, calendar, b, was, fetch))) return;
  const [now] = await lasting(to.account, [series(made) ?? String(made.id)], fetch);
  const tell = async (args: Record<string, unknown>) => { const { error } = await admin.rpc("book_follow", { p_user: userId, p_booking: b.id, ...args }); if (error) throw error; };
  // (one day that's copied is a meeting by itself)
  await tell({ p_ref: old, p_to_connection: to.account.connectionId, p_to_calendar: to.calendarId, p_to_ref: now, p_join: written(to.account, made).join?.url ?? "", ...(whole ? { p_series: "" } : {}) });
  return () => tell({ p_ref: now, p_to_connection: from.connectionId, p_to_calendar: calendar, p_to_ref: old, p_join: written(from, was).join?.url ?? "", p_series: b.series ?? "", p_day: b.day_at });
};
