// KANBO — adding, changing and answering events in Google Calendar and
// Outlook, said once for both. Everything here is pure apart from `fetch`,
// which can be handed in for tests. What's asked for is checked first
// (calEvent.ts); calGoogle.ts and calGraph.ts know each provider.
import type { Account } from "./calAccounts.ts";
import type { Moving } from "./calBooked.ts";
import { askFirst, away, checkBack, checkEvent, firstDay, isMain, LIMITS, shownAddress, wrong, WriteError, type Copy, type EventInput, type How, type Wanted, type When, type Written } from "./calEvent.ts";
import { writeRule } from "./calRepeat.ts";
import * as google from "./calGoogle.ts";
import * as graph from "./calGraph.ts";
import { details, notesOf, startOf, type Raw } from "./calRead.ts";
import { onDay } from "./calSeries.ts";

export { WriteError, type EventInput, type How, type Which, type Written } from "./calEvent.ts";

const DAY = 86_400_000;
const by = (a: Account) => {
  if (!a.writes) throw new WriteError("reconnect", "Kanbo may only read this account. Let it change your calendars in Settings › Calendar.");
  return a.provider === "google" ? google : graph;
};
export function written(a: Account, e: Raw): Written {
  const d = details(a.provider, e, { writes: true, email: a.email, main: true });
  return { ref: d.ref, ...(d.series ? { series: d.series } : {}), ...(d.etag ? { etag: d.etag } : {}), ...startOf(a.provider, e), ...(d.link ? { link: d.link } : {}), ...(d.join ? { join: d.join } : {}) };
}

/* ---- as the provider has it afterwards (the `calendar` function reads the rest of an event from that) ---- */
export const createRaw = async (a: Account, calendarId: string, e: EventInput, how: How = {}): Promise<Raw> => by(a).create(a, calendarId, checkEvent(e, true) as Wanted & { when: When }, how);
/** Something new that was sent before under `how.key` and got no answer, asked for again in other words or for another calendar. `tried`: where
 *  it was sent. What was made there becomes what's asked for now, every field of it, so there's one in the end and its guests are asked once. */
export async function createAgain(a: Account, calendarId: string, e: EventInput, how: How & { key: string }, tried: { account: Account; calendarId: string }[]): Promise<Raw> {
  const w = checkEvent(e, true) as Wanted & { when: When }, now = { fetch: how.fetch, tell: how.tell }, here = (t: { account: Account; calendarId: string }) => t.account.connectionId === a.connectionId && t.calendarId === calendarId;
  const none: Wanted = { title: "", location: "", description: "", people: [], meet: false, repeat: null, free: false, privacy: "default", reminders: null, kind: "event", color: null };
  const become = (was: Raw) => by(a).change(a, calendarId, String(was.id), { ...none, ...w }, { ...now, which: "all", anyway: true });
  for (const t of [...tried].sort((x, y) => Number(here(y)) - Number(here(x)))) {
    const from = by(t.account), was = await from.made(t.account, t.calendarId, how.key, now); if (!was) continue;
    if (here(t)) return become(was);
    const moved = a.provider === "google" && t.account.connectionId === a.connectionId ? await google.move(a, t.calendarId, String(was.id), calendarId, now) : null;
    if (moved) return become(moved);
    if (!(await away(() => from.remove(t.account, t.calendarId, String(was.id), now), () => from.read(t.account, t.calendarId, String(was.id), now))).done) throw new WriteError("unavailable", "This is in the calendar you chose before, and there was no answer when Kanbo took it out of there. Look at it before you add it again.");
  }
  return by(a).create(a, calendarId, w, { ...how, had: become });
}
/** What's there under the page's own id, in the calendars it was sent to. null: it's in none of them. */
export async function madeRaw(key: string, tried: { account: Account; calendarId: string }[], how: Pick<How, "fetch"> = {}): Promise<{ account: Account; calendarId: string; event: Raw } | null> {
  for (const t of tried) { const event = await by(t.account).made(t.account, t.calendarId, key, how); if (event) return { ...t, event }; }
  return null;
}
export async function changeRaw(a: Account, calendarId: string, ref: string, patch: Partial<EventInput>, how: How = {}): Promise<Raw> {
  // (an Undo says who was asked, and when it was, so that one can be shown; the rest goes back as the provider had it, also what Kanbo wouldn't take)
  if (how.back) { const back = checkBack(how.back, a.provider === "google" ? google.TOUCHED : graph.TOUCHED), w = checkEvent({ people: patch.people }, false); try { w.when = checkEvent({ when: patch.when }, false).when; } catch { /* (the first one is shown) */ } return by(a).change(a, calendarId, ref, w, { ...how, back }); }
  const w = checkEvent(patch, false);
  return Object.keys(w).length ? by(a).change(a, calendarId, ref, w, how) : by(a).read(a, calendarId, ref, how);
}
export const answerRaw = async (a: Account, calendarId: string, ref: string, said: "yes" | "no" | "maybe", how: How = {}): Promise<Raw> =>
  how.which === "following" ? wrong("Answer this one, or all of them.") : by(a).answer(a, calendarId, ref, said, how);
/** One event, with how its series repeats. */
export async function readRaw(a: Account, calendarId: string, ref: string, how: Pick<How, "fetch"> = {}): Promise<{ event: Raw; repeat: string | null }> {
  const p = a.provider === "google" ? google : graph, event = await p.read(a, calendarId, ref, how), master = event.recurringEventId ?? event.seriesMasterId;
  const from = master ? await p.read(a, calendarId, master, how).catch(() => null) : event;
  return { event, repeat: from ? ruleOf(a, from) : null };
}
function ruleOf(a: Account, e: Raw): string | null {
  if (a.provider === "google") return (Array.isArray(e.recurrence) ? e.recurrence as string[] : []).find((l) => /^RRULE:/i.test(l))?.slice(6) ?? null;
  const s = graph.seriesOf(e);
  return s.rule ? writeRule(s.rule, { allDay: s.first.allDay, tz: s.first.allDay ? "UTC" : s.first.tz }) : null;
}

/** Whom a copy has to ask, all of them (the page is shown fifty), or why there can't be one: what would be left behind is gone with the old one. */
function takenAlong(a: Account, e: Raw): { email: string; name: string; optional: boolean }[] {
  const google_ = a.provider === "google", who = google_ ? "Google Calendar" : "Outlook", all = (Array.isArray(e.attendees) ? e.attendees : []) as Raw[];
  const no = (why: string): never => { throw new WriteError("no", why); }, mail = (v: unknown) => (typeof v === "string" ? v.trim().toLowerCase() : "");
  if (all.some((p) => (google_ ? p.resource === true : p.type === "resource"))) return no(`A room is booked for this event, and Kanbo can't take it along. Take the room off in ${who} first.`);
  const own = new Set(google_ ? [] : [mail(a.email), mail(e.organizer?.emailAddress?.address)]), out = new Map<string, { email: string; name: string; optional: boolean }>();
  for (const p of all) {
    const email = mail(google_ ? p.email : p.emailAddress?.address); if (google_ ? p.self || p.organizer : own.has(email)) continue;
    if (!shownAddress(email)) return no(`Kanbo can't see the address of one of the guests, so they'd be left out. Move it in ${who}.`);
    if (!out.has(email)) out.set(email, { email, name: String((google_ ? p.displayName : p.emailAddress?.name) ?? ""), optional: google_ ? p.optional === true : p.type === "optional" });
  }
  return e.attendeesOmitted ? no(`Kanbo can't see the address of one of the guests, so they'd be left out. Move it in ${who}.`) : [...out.values()];
}
/** …and what else goes with it. Guests who couldn't see each other still can't, in the other one's words if need be. */
function keptAlong(a: Account, e: Raw, to: Account): Raw {
  const google_ = a.provider === "google", same = to.provider === a.provider, hidden = google_ ? e.guestsCanSeeOtherGuests === false : e.hideAttendees === true, files = google_ ? e.attachments?.length > 0 : e.hasAttachments === true;
  if (files && !(same && google_)) throw new WriteError("no", `This event has files with it, and Kanbo can't take them along. Take them off in ${google_ ? "Google Calendar" : "Outlook"} first.`);
  if (same) return google_ ? Object.fromEntries(["guestsCanSeeOtherGuests", "guestsCanInviteOthers", "guestsCanModify", "attachments"].filter((k) => e[k] !== undefined).map((k) => [k, e[k]])) : graph.keptOf(e);
  return !hidden ? {} : google_ ? { hideAttendees: true } : { guestsCanSeeOtherGuests: false };
}

/** To another calendar: in one account Google moves it; otherwise it's made there and then taken away here, and the guests (who are asked
 *  again) have to have been yours to ask. booked: what knows of the meetings somebody booked (calBooked.ts). One of those is taken just before
 *  it's copied, and is the copy before the old one goes: otherwise it isn't moved. moved: hears of what Google moved itself. */
export async function moveRaw(a: Account, calendarId: string, ref: string, to: { account: Account; calendarId: string; booked?: () => Promise<(was: Raw) => Promise<Moving | null>>; moved?: (e: Raw) => Promise<void> }, how: How = {}): Promise<Raw> {
  const from = by(a), into = by(to.account), which = how.which ?? "this";
  if (which === "following") return wrong("Move this one, or all of them.");
  if (to.account.connectionId === a.connectionId) {
    if (to.calendarId === calendarId) return wrong("It's already in that calendar.");
    const moved = a.provider === "google" ? await google.move(a, calendarId, ref, to.calendarId, how) : null;
    if (moved) { await to.moved?.(moved); return moved; }
  }
  const mine = await to.booked?.(), one = await from.read(a, calendarId, ref, how), master = one.recurringEventId ?? one.seriesMasterId;
  const e = which === "all" && master ? await from.read(a, calendarId, master, { fetch: how.fetch }) : one;
  const d = details(a.provider, e, { writes: true, email: a.email, all: true, main: isMain(a, calendarId) });
  if (!(a.provider === "google" ? !e.organizer || e.organizer.self === true : e.isOrganizer !== false) || !d.canEdit) throw new WriteError("no", "Only whoever made this event can move it to another calendar.");
  const p = a.provider === "google" ? google : graph, when = p.whenOf(e), s = (e.recurrence ? p.seriesOf(e) : null);
  if (s && !s.rule) throw new WriteError("no", "This repeats in a way Kanbo can't copy. Move it in its own calendar.");
  const guests = takenAlong(a, e), description = notesOf(a.provider, e), copy: Copy = { more: keptAlong(a, e, to.account) };
  if (a.provider !== "google" && to.account.provider === "google" && description.length > LIMITS.description) throw new WriteError("no", "Its notes are longer than Google Calendar takes. Make them shorter first.");
  if (s) { const own = await p.ownDays(a, calendarId, e, s, firstDay(s.first), how); askFirst(own, how); copy.gone = own.gone; }
  const same = to.account.provider === a.provider, call = !!(e.hangoutLink || e.conferenceData || e.isOnlineMeeting);
  const both = new WriteError("unavailable", "There was no answer halfway, so it may be in both calendars now. Look at them before you move it again.", undefined, true);
  const its = await mine?.(e) ?? null;
  const made = await into.create(to.account, to.calendarId, {
    title: e.summary ?? e.subject ?? "", when, location: d.location ?? "", description, ...(guests.length ? { people: guests } : {}),
    ...(s ? { repeat: s.rule } : {}), ...(d.free ? { free: true } : {}), ...(d.privacy ? { privacy: d.privacy } : {}), ...(d.kind === "focus" || d.kind === "away" ? { kind: d.kind } : {}), ...(call ? { meet: true } : {}),
    ...(d.reminders && (to.account.provider === "google" || d.reminders.length < 2) ? { reminders: d.reminders } : {}), ...(same && d.ownColor && d.color ? { color: d.color } : {}),
  }, how, copy).catch(async (x) => { await its?.letGo(); throw x instanceof WriteError && x.maybe ? both : x; });
  const id = String(e.id), now = { fetch: how.fetch }, copied = String(made.recurringEventId ?? made.seriesMasterId ?? made.id);
  const unmake = (by: How) => away(() => into.remove(to.account, to.calendarId, copied, { ...by, ...now }), () => into.read(to.account, to.calendarId, copied, now));
  /** the copy goes again, and then it's said why. It won't: they're both there */
  const stays = async (why: WriteError): Promise<never> => {
    const left = await unmake({ tell: how.tell }); await its?.letGo();
    throw left.done ? why : its && left.why?.reason !== "unavailable" ? new WriteError("unavailable", "Kanbo couldn't move this, and couldn't take the copy away again: it's in both calendars now. Delete the new one.") : both;
  };
  /** What's there now: of a whole series the day that was pressed, since that's the one the page has (the copy came back as its first). One that
   *  stood at a time of its own is at the series' again */
  const there = async (): Promise<Raw> => { if (!s || one === e) return made; const day = await into.instanceAt(to.account, to.calendarId, { id: copied }, onDay(s.first, p.spotOf(one, s).day), now); return day.start ? day : made; };
  try { await its?.follow(made); } catch (x) { return await stays(x as WriteError); }
  // The copy only goes again when the old one is certainly still there: two of it are better than none
  const left = await away(() => from.remove(a, calendarId, id, { ...now, tell: how.tell || its?.wanted }), () => from.read(a, calendarId, id, now));
  if (left.done) { const over = await its?.end(async (by) => (await unmake(by)).done === true); if (over) throw over; return await there(); }
  if (left.done === null) { await its?.letGo(); throw both; }
  try { await its?.back(); } catch { await its?.letGo(); throw new WriteError("unavailable", "Kanbo couldn't finish moving this: it's in both calendars now. Delete the old one."); }
  return await stays(left.why!.reason === "unavailable" ? new WriteError("unavailable", `${a.provider === "google" ? "Google Calendar" : "Outlook"} didn't let it go, so it's still where it was. Try again in a moment.`) : left.why!);
}

/* ---- for a function that only wants to know what came of it ---- */
export const createEvent = async (a: Account, calendarId: string, e: EventInput, how: How = {}): Promise<Written> => written(a, await createRaw(a, calendarId, e, how));
export const changeEvent = async (a: Account, calendarId: string, ref: string, patch: Partial<EventInput>, how: How = {}): Promise<Written> => written(a, await changeRaw(a, calendarId, ref, patch, how));
/** One that's gone already counts as taken away (unless it's to be there: How.there). */
export const removeEvent = async (a: Account, calendarId: string, ref: string, how: How = {}): Promise<void> => by(a).remove(a, calendarId, ref, how);
/** For the page, which may have read it a while ago: one that's gone is only taken away if it was deleted. Otherwise nothing was, and it's said. */
export async function deleteRaw(a: Account, calendarId: string, ref: string, how: How = {}): Promise<void> {
  try { await by(a).remove(a, calendarId, ref, { ...how, there: true }); } catch (x) {
    if (!(x instanceof WriteError) || x.reason !== "gone") throw x;
    if (!await by(a).deleted(a, calendarId, ref, how)) throw new WriteError("changed", "It was changed or moved in the meantime, so nothing was deleted. Look at it again.");
  }
}

/** When calendars (ids of this account's own, or other people's addresses) are busy. shown false: it isn't shown to this account. `tz`: whose
 *  midnight a whole day in Outlook begins at. (title: as far as somebody shows it, and only from Outlook.) */
export async function busyTimes(a: Account, who: string[], from: string, to: string, how: Pick<How, "fetch"> & { tz?: string } = {}): Promise<{ id: string; shown: boolean; busy: { start: number; end: number; title?: string }[] }[]> {
  const s = Date.parse(from), e = Date.parse(to);
  if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s) return wrong("Those aren't days Kanbo can look at.");
  const all = [...new Set(who)], got = new Map<string, { start: number; end: number; title?: string }[] | null>(), p = a.provider === "google" ? google : graph;
  // (Outlook answers for less than 62 days at a time)
  if (all.length) for (let t = s; t < e; t += 60 * DAY) {
    const some = await p.busy(a, all, new Date(t).toISOString(), new Date(Math.min(e, t + 60 * DAY)).toISOString(), how);
    for (const id of all) { const had = got.get(id), now = some.get(id) ?? null; got.set(id, had === null || !now ? null : [...had ?? [], ...now]); }
  }
  return who.map((id) => { const busy = got.get(id) ?? null; return { id, shown: busy !== null, busy: busy ?? [] }; });
}
