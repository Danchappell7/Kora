/* ============================================================
   KANBO — Calendar: your booking links: what one is made of, a new
   one, what's wrong with one before it's saved, and its words (in the
   list, and as text to put in a message). Pure; desk.ts keeps them.
   The database has the last word on all of it (0070_booking.sql).
   ============================================================ */
import type { BusyCal, LinkRow, When, Wish } from "../../../../supabase/functions/_shared/booking.ts";
import { bookUrl, cityOf, lengthWords } from "../../../lib/booking";
import { addDays, clock, dayAt, dayShort, instantOf, minuteAt } from "../../../lib/cal/days";
import type { Cal, CalAccount, Spot } from "../../../lib/cal/types";

export type Kind = When["kind"];
export interface LinkDraft extends Omit<LinkRow, "id" | "user_id" | "state" | "owner" | "trouble"> { id: string | null; is_on: boolean }
export interface Link extends LinkDraft { id: string; trouble: "calendar" | "gone" | "reconnect" | "writing" | "call" | null; /** since when an event was refused there ('writing', 'call') */ trouble_at?: string | null; created_at: string }
export interface Booking {
  id: string; link_id: string | null; state: "booked" | "cancelled" | "held"; title: string; starts_at: string; ends_at: string;
  guest_name: string; guest_email: string; note: string; question: string; answer: string; place: string; join_url: string; moved: number;
  /** it can't be found in the calendar any more; its guest asked to cancel it, and that couldn't be done from there; who cancelled it, while it
   *  isn't out of the calendar for certain; and its event repeats now: this is one day of it */
  unseen?: boolean; wants_out?: string | null; leaving?: Wish | null; series?: "first" | "day" | null;
}
/** Whose wish to cancel it there is: its guest's, also when that's theirs to do now, and their own. */
export const wishOf = (b: Booking): { guest: boolean; owner: boolean } => ({ guest: !!b.wants_out || b.leaving === "guest" || b.leaving === "both", owner: b.leaving === "owner" || b.leaving === "both" });
/** to write to them: an address may have signs in it that mean something in a link ("gus&cc=…@people.example") */
export const mailTo = (email: string): string => `mailto:${encodeURIComponent(email).replace("%40", "@")}`;
export const LINK_COLS = "id, code, kind, title, note, is_on, zone, lengths, hours, offers, notice, ahead, gap_before, gap_after, day_max, busy, connection_id, calendar_id, place_kind, place, question, question_must, until, one_use, trouble, trouble_at, created_at";
export const BOOKING_COLS = "id, link_id, state, title, starts_at, ends_at, guest_name, guest_email, note, question, answer, place, join_url, moved, unseen, wants_out, leaving, series";

/* ---------------- a new one ---------------- */

const busyOf = (c: Cal): BusyCal => ({ connection: c.connectionId, calendar: c.calendarId });
export const calOf = (d: Pick<LinkDraft, "connection_id" | "calendar_id">, cals: Cal[]): Cal | undefined => cals.find((c) => c.connectionId === d.connection_id && c.calendarId === d.calendar_id);
export const isBusy = (d: Pick<LinkDraft, "busy">, c: Cal): boolean => d.busy.some((b) => b.connection === c.connectionId && b.calendar === c.calendarId);
/** What counts as busy, seen from the accounts that are here: an account that was connected again is the same one (by its address, as 0070 has
 *  it); and the calendars that aren't there any more, which the form names. Without accounts nothing is said of any. */
export function busyNow(busy: BusyCal[], accounts: CalAccount[]): { busy: BusyCal[]; lost: BusyCal[] } {
  if (!accounts.length) return { busy, lost: [] };
  const lost: BusyCal[] = [], all = busy.map((b) => {
    const a = accounts.find((x) => x.id === b.connection) ?? accounts.find((x) => !!b.email && x.provider === b.provider && x.email.toLowerCase() === b.email.toLowerCase());
    if (!a || (b.missing && a.calendars.length > 0 && !a.calendars.some((c) => c.calendarId === b.calendar))) lost.push(b);
    return a && a.id !== b.connection ? { ...b, connection: a.id } : b;
  });
  return { busy: all, lost };
}
/** "a, b and c" */
export const listed = (all: string[]): string => (all.length < 2 ? all.join() : `${all.slice(0, -1).join(", ")} and ${all[all.length - 1]}`);
export const nameOfBusy = (b: BusyCal): string => (b.name && b.email && b.name.toLowerCase() !== b.email.toLowerCase() ? `${b.name} (${b.email})` : b.name || b.email || "A calendar");
export function fresh(kind: Kind, zone: string, cals: Cal[], home: Cal | undefined): LinkDraft {
  return {
    id: null, kind, code: "", title: "Meeting", note: "", is_on: true, zone, lengths: [30],
    hours: kind === "weekly" ? { 1: [[540, 1020]], 2: [[540, 1020]], 3: [[540, 1020]], 4: [[540, 1020]], 5: [[540, 1020]] } : {}, offers: [],
    // (times somebody drew themselves are meant, also the one in an hour; and for one person)
    notice: kind === "once" ? 0 : 240, ahead: 60, gap_before: 0, gap_after: 0, day_max: null, busy: cals.map(busyOf),
    connection_id: home?.connectionId ?? null, calendar_id: home?.calendarId ?? null, place_kind: "video", place: "", question: "", question_must: false, until: null, one_use: kind === "once",
  };
}
export const withHome = (d: LinkDraft, c: Cal): LinkDraft => ({ ...d, connection_id: c.connectionId, calendar_id: c.calendarId, busy: isBusy(d, c) ? d.busy : [...d.busy, busyOf(c)] });
export const withBusy = (d: LinkDraft, c: Cal, on: boolean): LinkDraft => ({ ...d, busy: on ? (isBusy(d, c) ? d.busy : [...d.busy, busyOf(c)]) : d.busy.filter((b) => !(b.connection === c.connectionId && b.calendar === c.calendarId)) });

/* ---------------- times that are drawn ---------------- */

const spotStart = (s: Spot, zone: string) => instantOf(s.day, s.minute ?? 0, zone);
export const offersOf = (spots: Spot[], zone: string): LinkDraft["offers"] => spots.filter((s) => s.minute != null).map((s) => ({ start: spotStart(s, zone), end: spotStart(s, zone) + s.length * 60_000 }))
  .sort((a, b) => a.start - b.start).map((s) => ({ start: new Date(s.start).toISOString(), end: new Date(s.end).toISOString() }));
/** …and back on the calendar; what's over stays away */
export const spotsOf = (offers: LinkDraft["offers"], zone: string, now: number): Spot[] => offers.map((o) => ({ start: Date.parse(o.start), end: Date.parse(o.end) })).filter((o) => o.end > now)
  .map((o) => ({ day: dayAt(o.start, zone), minute: minuteAt(o.start, zone), length: Math.round((o.end - o.start) / 60_000) }));

/** the same stretch as somebody in another zone says it. One over midnight is longer than its day */
export const inZone = (s: Spot, from: string, to: string): Spot => { if (from === to) return s; const t = spotStart(s, from); return { ...s, day: dayAt(t, to), minute: minuteAt(t, to) }; };

/* ---------------- what's wrong with it ---------------- */

export type DraftField = "title" | "code" | "times" | "hours" | "lengths" | "place" | "home" | "until";
/** What stands in the way of saving it: the first of them, and where. */
export function wrongWith(d: LinkDraft, now: number): { at: DraftField; say: string } | null {
  if (!d.title.trim()) return { at: "title", say: "Give it a name: it’s the first thing people read." };
  if (!d.lengths.length) return { at: "lengths", say: "Choose how long it takes." };
  const shortest = Math.min(...d.lengths);
  if (d.kind === "once") {
    if (!d.offers.length) return { at: "times", say: "Add at least one time." };
    if (!d.offers.some((o) => Date.parse(o.end) > now)) return { at: "times", say: "These times are over. Add one that’s still to come." };
    if (!d.offers.some((o) => Date.parse(o.end) - Date.parse(o.start) >= shortest * 60_000)) return { at: "times", say: `None of these is long enough for ${lengthWords(shortest)}.` };
  } else {
    const all = Object.values(d.hours).flat();
    if (!all.length) return { at: "hours", say: "Choose at least one day." };
    if (all.some(([a, b]) => b <= a)) return { at: "hours", say: "One of these ends before it begins." };
    if (!all.some(([a, b]) => b - a >= shortest)) return { at: "hours", say: `None of these is long enough for ${lengthWords(shortest)}.` };
  }
  if (d.place_kind === "place" && !d.place.trim()) return { at: "place", say: "Say where it is, or choose “No place”." };
  if (d.code && !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(d.code)) return { at: "code", say: "An address has letters, numbers and dashes, and nothing else." };
  if (d.code && (d.code.length < 3 || d.code.length > 40)) return { at: "code", say: "An address has 3 to 40 letters, numbers and dashes." };
  if (!d.connection_id) return { at: "home", say: "Choose the calendar that bookings go in." };
  if (d.until && d.until < dayAt(now, d.zone)) return { at: "until", say: "That day has passed already." };
  return null;
}
/** an address as it's typed: "Ada’s coffee" → "adas-coffee" */
export const codeFrom = (typed: string): string => typed.normalize("NFD").replace(/[\u0300-\u036f'’]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-/, "").slice(0, 40);

/* ---------------- its words ---------------- */

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"], ORDER = [1, 2, 3, 4, 5, 6, 0];
/** "Mon to Fri" · "Tue and Thu" · "every day" */
export function daysWords(hours: When["hours"]): string {
  const on = ORDER.filter((d) => hours[String(d)]?.length), at = on.map((d) => ORDER.indexOf(d)), run = at.every((x, i) => !i || x === at[i - 1] + 1);
  if (on.length === 7) return "every day";
  const names = on.map((d) => DAYS[d]);
  if (run && on.length > 2) return `${names[0]} to ${names[names.length - 1]}`;
  return listed(names);
}
export type Standing = "on" | "off" | "over" | "used" | "trouble";
/** An event that was refused closes the link for an hour (0070, book_state); anything else until it's put right. */
const shut = (l: Link, now: number): boolean => !!l.trouble && (!(l.trouble === "writing" || l.trouble === "call") || Date.parse(l.trouble_at ?? "") > now - 3_600_000);
/** Is it taking bookings, as far as can be seen from here? */
export function standing(l: Link, bookings: Booking[], now: number): Standing {
  if (!l.is_on) return "off";
  if (!l.connection_id || shut(l, now)) return "trouble";
  if (l.one_use && bookings.some((b) => b.link_id === l.id && b.state === "booked")) return "used";
  if ((l.until && l.until < dayAt(now, l.zone)) || (l.kind === "once" && !l.offers.some((o) => Date.parse(o.end) > now))) return "over";
  return "on";
}
export function lineOf(l: Link, s: Standing): string {
  const what = l.kind === "once" ? `${l.offers.length} time${l.offers.length === 1 ? "" : "s"}` : daysWords(l.hours), said = { off: "Off", over: "Over", used: "Booked", trouble: "Not taking bookings", on: "" }[s];
  return [said, what[0].toUpperCase() + what.slice(1), l.lengths.length > 1 ? `${l.lengths.length} lengths` : `${l.lengths[0]} min`].filter(Boolean).join(" · ");
}
export const TROUBLE: Record<NonNullable<Link["trouble"]>, string> = {
  calendar: "One of the calendars that count as busy can’t be read. Look at which ones are ticked.", gone: "An account this link looks in isn’t connected to Kanbo any more. Connect it again, or open the link to go on without it.",
  reconnect: "Google or Outlook has signed Kanbo out. Connect the account again in Settings.", writing: "The calendar this goes in didn’t take a meeting from Kanbo, so nobody can book for an hour. Let Kanbo change that calendar in Settings, or open this link and choose another one: saving it opens it at once.",
  call: "The calendar this goes in can’t make a video call, so nobody can book for an hour. Open this link and choose a place, or none: saving it opens it at once.",
};

/** For a message: the times in words, in the link's own zone, and the link under them. Taken or past ones are left out. */
export function asText(l: Pick<Link, "id" | "kind" | "title" | "code" | "offers" | "lengths" | "zone">, twelve: boolean, now: number, bookings: Pick<Booking, "state" | "starts_at" | "ends_at">[] = []): string {
  const zone = l.zone, url = bookUrl(l.code), long = l.lengths.map((m) => lengthWords(m)), how = long.length > 1 ? `${long.slice(0, -1).join(", ")} or ${long[long.length - 1]}` : long[0];
  if (l.kind === "weekly") return `${l.title}: choose a time that suits you (${how}).\n${url}`;
  const taken = bookings.filter((b) => b.state === "booked").map((b) => ({ start: Date.parse(b.starts_at), end: Date.parse(b.ends_at) })), days = new Map<string, string[]>();
  for (const o of l.offers) {
    const start = Date.parse(o.start), end = Date.parse(o.end);
    if (end <= now || taken.some((t) => t.start < end && t.end > start)) continue;
    const day = dayAt(start, zone); days.set(day, [...(days.get(day) ?? []), `${clock(minuteAt(start, zone), twelve)} to ${clock(minuteAt(end, zone), twelve)}`]);
  }
  return `Would any of these suit you, for ${how}? (${cityOf(zone)} time)\n\n${[...days].map(([d, t]) => `${dayShort(d)}: ${t.join(", ")}`).join("\n")}\n\nChoose one here: ${url}`;
}
/** "Tue 5 Jan, 10:00" (and "today" or "tomorrow" where it is) */
export function whenOf(iso: string, zone: string, today: string, twelve: boolean): string {
  const t = Date.parse(iso), d = dayAt(t, zone);
  return `${d === today ? "Today" : d === addDays(today, 1) ? "Tomorrow" : dayShort(d)}, ${clock(minuteAt(t, zone), twelve)}`;
}
