// ============================================================
// KANBO — booking links: when somebody is free, what a guest may send, and
// what goes in the calendar. Pure (no Deno, no fetch), and shared with the
// website, so both say the same (src/lib/booking.ts). The database keeps the
// links and holds the times (0070_booking.sql).
// ============================================================
import { addDays, dayAt, daysFrom, instantOf, isZone, weekdayOf } from "./bookingDays.ts";

const MIN = 60_000, DAY = 24 * 60 * MIN;
export interface Span { start: number; end: number }
export type PlaceKind = "video" | "place" | "none";
export interface BusyCal { connection: string; calendar: string }
/** what of a link decides when it's free */
export interface When {
  kind: "weekly" | "once";
  zone: string;
  /** weekly: weekday (0 = Sunday) to stretches of minutes from midnight */
  hours: Record<string, [number, number][]>;
  offers: { start: string; end: string }[];
  /** minutes · days · minutes */
  notice: number; ahead: number; gap_before: number; gap_after: number;
  day_max: number | null;
  /** its last day, in its zone */
  until: string | null;
}
export type LinkState = "ok" | "off" | "ended" | "used";
/** a link as book_page gives it to the server */
export interface LinkRow extends When {
  id: string; user_id: string; code: string; title: string; note: string; lengths: number[];
  busy: BusyCal[]; connection_id: string | null; calendar_id: string | null;
  place_kind: PlaceKind; place: string; question: string; question_must: boolean; one_use: boolean;
  trouble: string | null; state: LinkState; owner: { name: string; photo: string | null };
}
/** …and as anybody with the link sees it: nothing about calendars, hours or who else has booked */
export interface BookingPage {
  title: string; note: string; lengths: number[]; zone: string;
  placeKind: PlaceKind; place: string; question: string; questionMust: boolean;
  owner: { name: string; photo: string | null };
  /** the days there can be anything free on, in the link's zone */
  first: string; last: string;
}
/** what somebody who booked sees of it */
export interface Booked {
  title: string; start: string; end: string; state: "booked" | "cancelled"; cancelledBy: "guest" | "owner" | null;
  /** what its owner wrote when they cancelled it */
  reason?: string;
  name: string; placeKind: PlaceKind; place: string; join: string; owner: { name: string; photo: string | null };
}

export const LIMITS = { name: 80, email: 254, note: 1000, answer: 1000, reason: 500, body: 12_000, range: 45 } as const;

/** Why not, in words for whoever is on the page. */
export type BookFailure = "not_found" | "off" | "ended" | "used" | "taken" | "invalid" | "many" | "rate_limited" | "busy" | "unavailable" | "over" | "cancelled" | "network";
export const SAYS: Record<BookFailure, string> = {
  not_found: "This link isn’t right, or it’s gone. Check it with whoever sent it to you.",
  off: "No times can be booked here right now. Ask whoever sent you the link for another one.",
  ended: "The times offered here are over. Ask whoever sent you the link for another one.",
  used: "This link was for one booking, and it’s been used. Ask whoever sent it to you for another one.",
  taken: "Somebody else has just taken that time. Choose another one.",
  invalid: "Something here needs another look.",
  many: "That’s as many bookings as we can take today. Try again tomorrow, or write to whoever sent you the link.",
  rate_limited: "That was a lot in a short time. Wait a few minutes, then try again.",
  busy: "This booking is being changed already. Look again in a minute.",
  unavailable: "We couldn’t reach the calendar just now. Try again in a minute.",
  over: "This meeting has begun already, so it can’t be changed here.",
  cancelled: "This meeting has been cancelled.",
  network: "You seem to be offline. Check your connection, then try again.",
};

/* ---------------- when it's free ---------------- */

/** overlapping or touching stretches as one, in order */
export function joined(spans: Span[]): Span[] {
  const out: Span[] = [];
  for (const s of spans.filter((x) => x.end > x.start).sort((a, b) => a.start - b.start)) {
    const last = out[out.length - 1];
    if (last && s.start <= last.end) last.end = Math.max(last.end, s.end); else out.push({ ...s });
  }
  return out;
}
/** `spans` without `hole`: a booking that's being moved doesn't stand in its own way */
export const without = (spans: Span[], hole: Span): Span[] =>
  spans.flatMap((s) => (s.end <= hole.start || s.start >= hole.end ? [s] : [{ start: s.start, end: hole.start }, { start: hole.end, end: s.end }].filter((x) => x.end > x.start)));

/** how far apart the times offered begin: a short meeting after another, a longer one on the half hour */
export const stepFor = (length: number): number => Math.min(length, 30);

/** The stretches on offer between two instants, before anything in the calendar is looked at. Times are counted from the start of each, so a
 *  stretch never depends on what was asked: a day's hours are its own, and only a meeting's end may run into the next day's (`reach`). */
function offered(w: When, from: number, to: number): (Span & { reach: number })[] {
  if (w.kind === "once") return joined(w.offers.map((o) => ({ start: Date.parse(o.start), end: Date.parse(o.end) }))).filter((s) => s.end > from && s.start < to).map((s) => ({ ...s, reach: s.end }));
  const on = (day: string) => joined((w.hours[String(weekdayOf(day))] ?? []).map(([a, b]) => ({ start: instantOf(day, a, w.zone), end: instantOf(day, b, w.zone) })));
  const out: (Span & { reach: number })[] = [];
  for (let day = addDays(dayAt(from, w.zone), -1), last = dayAt(to, w.zone), own = on(day); day <= last; day = addDays(day, 1)) {
    const next = on(addDays(day, 1));
    for (const s of own) out.push({ ...s, reach: next[0]?.start === s.end ? next[0].end : s.end });
    own = next;
  }
  return out;
}

/** the first and last day there can be anything on, in the link's zone */
export function daysOn(w: When, now: number): { first: string; last: string } {
  const today = dayAt(now + w.notice * MIN, w.zone);
  if (w.kind === "once") {
    const starts = w.offers.map((o) => ({ start: Date.parse(o.start), end: Date.parse(o.end) })).filter((s) => s.end > now + w.notice * MIN).sort((a, b) => a.start - b.start);
    const first = starts.length ? dayAt(starts[0].start, w.zone) : today, last = starts.length ? dayAt(Math.max(...starts.map((s) => s.end - 1)), w.zone) : today;
    return { first: first < today ? today : first, last: w.until && w.until < last ? w.until : last };
  }
  const end = addDays(dayAt(now, w.zone), w.ahead);
  return { first: today, last: w.until && w.until < end ? w.until : end };
}

/** What's known of the owner's time. `taken`: when this link's bookings are (for so many a day). */
export interface Known { busy: Span[]; taken: number[] }

/** When something of `length` minutes can begin, from `from` up to (not including) `to`: inside what's offered, clear of everything
 *  busy with the time kept free around it, not too soon, not too far ahead, on a day that isn't full. */
export function freeTimes(w: When, length: number, from: number, to: number, now: number, known: Known): number[] {
  const len = length * MIN, step = stepFor(length) * MIN, soonest = now + w.notice * MIN, { last } = daysOn(w, now);
  // (the time kept free is added to what's busy: then each start is one look)
  const busy = joined(known.busy.map((b) => ({ start: b.start - w.gap_after * MIN, end: b.end + w.gap_before * MIN })));
  const full = new Map<string, number>();
  if (w.day_max != null) for (const t of known.taken) { const d = dayAt(t, w.zone); full.set(d, (full.get(d) ?? 0) + 1); }
  const out: number[] = [];
  let i = 0;
  for (const s of offered(w, from, to)) {
    for (let t = s.start; t < s.end && t + len <= s.reach; t += step) {
      if (t < from || t < soonest) continue;
      if (t >= to) break;
      while (i < busy.length && busy[i].end <= t) i++;
      if (i < busy.length && busy[i].start < t + len) continue;
      const day = dayAt(t, w.zone);
      if (day > last || (w.day_max != null && (full.get(day) ?? 0) >= w.day_max)) continue;
      out.push(t);
    }
  }
  return out;
}
/** the day a time is on for its owner, from midnight to midnight (23 or 25 hours when the clocks change) */
export const dayOf = (t: number, zone: string): Span => { const d = dayAt(t, zone); return { start: instantOf(d, 0, zone), end: instantOf(addDays(d, 1), 0, zone) }; };

/** the stretch somebody asks about: real instants, at most 45 days, never the past */
export function rangeOf(from: unknown, to: unknown, now: number): Span | null {
  const a = typeof from === "string" ? Date.parse(from) : NaN, b = typeof to === "string" ? Date.parse(to) : NaN;
  if (!Number.isFinite(a) || !Number.isFinite(b) || b <= a) return null;
  const start = Math.max(a, now - DAY), end = Math.min(b, a + LIMITS.range * DAY);
  return end > start ? { start, end } : null;
}
/** is there any sense in asking the calendar about it? */
export const inReach = (w: When, s: Span, now: number): boolean => { const { first, last } = daysOn(w, now); return dayAt(s.end, w.zone) >= first && dayAt(s.start, w.zone) <= last; };

export function pageOf(l: LinkRow, now: number): BookingPage {
  return { title: l.title, note: l.note, lengths: l.lengths, zone: l.zone, placeKind: l.place_kind, place: l.place, question: l.question, questionMust: l.question_must, owner: l.owner, ...daysOn(l, now) };
}

/* ---------------- what a guest sends ---------------- */

// what nobody sees: marks that turn the text round, blanks that count as letters, half a character. (Joiners stay where some scripts and emoji need them)
const TURNS = /[\u00ad\u200b\u2060-\u2064\u202a-\u202e\u2066-\u206f\ufeff]|\p{Cs}/gu, UNSEEN = /[\p{Cf}\p{Cs}\u2800\u3164\u115f\u1160\uffa0\u034f]/gu;
const seen = (s: string): string => { const all = [...s]; return all.map((c, i) => (/[\u200c\u200d]/.test(c) && /[^\x00-\x7f]/.test(all[i - 1] ?? "") && /[^\x00-\x7f]/.test(all[i + 1] ?? "") && !(all[i - 1] + all[i + 1]).match(UNSEEN) ? c : c.replace(UNSEEN, ""))).join(""); };
const oneLine = (v: unknown, max: number): string => (typeof v === "string" ? seen(v.slice(0, 2000).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ")).replace(/ {2,}/g, " ").trim().slice(0, max) : "");
const lines = (v: unknown, max: number): string => (typeof v === "string" ? v.replace(TURNS, "").replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000b-\u001f\u007f]+/g, " ").trim().slice(0, max).replace(/\p{Cs}/gu, "") : "");

const CHAIN = /[\p{L}\p{M}\p{N}_-]+(?:\.[\p{L}\p{M}\p{N}_-]+)+/gu;
/** Would a mail program make a link of this word, or a person go there? "sure": it has the marks of one (://, www., name@, a slash after the
 *  dots). "maybe": words with a dot between them, which is an address these days whatever it ends in. */
function addressIn(word: string): "sure" | "maybe" | null {
  // (a browser takes the wide full stops for dots too; in Chinese and Japanese they end a sentence)
  const w = word.replace(UNSEEN, "").replace(/([a-z0-9])[\u3002\uff0e\uff61](?=[a-z0-9])/gi, "$1.");
  if (/:\/\//.test(w) || /(?:^|[^\p{L}\p{N}])www\./iu.test(w)) return "sure";
  let maybe = false;
  for (const m of w.matchAll(CHAIN)) {
    const parts = m[0].split("."), before = w[m.index! - 1], after = w.slice(m.index! + m[0].length, m.index! + m[0].length + 2);
    if (parts.every((p) => /^\d+$/.test(p))) { if (parts.length === 4 && after[0] === "/") return "sure"; continue; }   // (10.30/11.30 is a time)
    if (before === "@" || (/^[/?#]/.test(after) && parts[parts.length - 1].length > 1) || /^:\d/.test(after)) return "sure";
    // (one that begins with a capital is the next sentence: apart() sees to it)
    maybe ||= parts.slice(1).some((p) => /^xn--/i.test(p) || (/^[\p{L}\p{M}]{2,}$/u.test(p) && !/^\p{Lu}[\p{Ll}\p{M}]+$/u.test(p)));
  }
  return maybe ? "maybe" : null;
}
/** a space after a full stop inside a word: what's left can't be taken for an address */
const apart = (s: string): string => s.replace(/\.(?=\p{L}{2})/gu, ". ");
/** The invitation goes to an address nobody has checked, with what was typed in it. So no links in there: whoever's calendar it is
 *  has the words as they were typed in Kanbo, under Booking links. */
export const noLinks = (s: string): string => s.replace(/\S+/g, (w) => (addressIn(w) ? "(link)" : apart(w))).replace(/[<>]/g, "");

export const isEmail = (s: string): boolean => s.length <= LIMITS.email && /^[^\s@<>()[\],;:"\\]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i.test(s) && s.split("@")[0].length <= 64;

export interface GuestInput { name: string; email: string; note: string; answer: string; zone: string }
export type GuestField = "name" | "email" | "note" | "answer";
export function checkGuest(raw: Record<string, unknown>, l: Pick<LinkRow, "question" | "question_must" | "zone">): { ok: true; guest: GuestInput } | { ok: false; errors: Partial<Record<GuestField, string>> } {
  const guest: GuestInput = {
    name: oneLine(raw.name, LIMITS.name + 1), email: oneLine(raw.email, LIMITS.email + 1), note: lines(raw.note, LIMITS.note + 1), answer: l.question ? lines(raw.answer, LIMITS.answer + 1) : "",
    zone: isZone(raw.zone) ? raw.zone : l.zone,
  }, errors: Partial<Record<GuestField, string>> = {};
  if (!guest.name) errors.name = "Write your name.";
  else if (guest.name.length > LIMITS.name) errors.name = `Keep your name to ${LIMITS.name} characters.`;
  else if (/[<>]/.test(guest.name) || guest.name.split(" ").some((w) => addressIn(w) === "sure")) errors.name = "Write your name, without a web address.";
  if (!guest.email) errors.email = "Write your email address: the invitation goes there.";
  else if (!isEmail(guest.email)) errors.email = "That doesn’t look like an email address.";
  if (guest.note.length > LIMITS.note) errors.note = `Keep this to ${LIMITS.note} characters.`;
  if (guest.answer.length > LIMITS.answer) errors.answer = `Keep this to ${LIMITS.answer} characters.`;
  else if (l.question_must && !guest.answer) errors.answer = "This needs an answer.";
  return Object.keys(errors).length ? { ok: false, errors } : { ok: true, guest };
}
export const cleanReason = (v: unknown): string => lines(v, LIMITS.reason);

/** 32 characters nobody guesses: the end of a guest's own link */
export const isToken = (s: unknown): s is string => typeof s === "string" && /^[a-z0-9]{32}$/.test(s);
export const isCode = (s: unknown): s is string => typeof s === "string" && /^[a-z0-9](?:[a-z0-9-]{1,38})[a-z0-9]$/i.test(s);

/* ---------------- what goes in the calendar ---------------- */

/** a guest's name where a mail program reads it: never a link */
export const plainName = (name: string): string => apart(name);
/** The event's words: both of them read these, in their calendar and in the invitation. */
export function eventText(l: Pick<LinkRow, "title" | "note" | "question">, g: GuestInput, ownLink: string): { title: string; description: string } {
  const parts = [l.note, g.note && `From ${plainName(g.name)}:\n${noLinks(g.note)}`, l.question && g.answer && `${l.question}\n${noLinks(g.answer)}`, `Need another time, or can’t make it?\n${ownLink}`];
  return { title: `${l.title}: ${plainName(g.name)}`, description: parts.filter(Boolean).join("\n\n") };
}
export { addDays, dayAt, daysFrom };
