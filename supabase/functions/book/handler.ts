// ============================================================
// KANBO — booking links: what the `book` function does, without Deno or the
// network in it (index.ts hands those in), so the tests run every path against
// the real database files and a pretend Google (handler.test.ts).
//
//   GET  ?ping                         → { ok: true }   (the website shows nothing of booking links until this answers)
//   GET  ?code=<code>                  → { page }
//   GET  ?code=<code>&from&to&length   → { page, times: [ISO] }   what begins between two moments, at most 45 days
//   GET  ?photo=<code> or ?photo_of=<booking>    → the picture of whoever's link it is (one of Kanbo's own: its address has their account in it)
//   POST { action: "book", code, start, length, name, email, note, answer, zone, key } → { token, email, booked }
//        key: 32 characters the page makes up. Sent again with the same one (the answer was lost), it's the same booking
//   POST { action: "see", token [, from, to] }   → { booked, page, times }     somebody's own booking, and where it could move to
//   POST { action: "move", token, start, zone }  → { booked }
//   POST { action: "cancel", token, reason }     → { booked }
//   POST { action: "drop", id, reason }  (signed in: the owner)   → { ok: true }
//   POST { action: "check" }             (signed in: the owner)   → { ok: true, changed }   looks up in their calendar what's been moved or deleted there
//   Refused: { reason, error [, fields] }, the reasons of BookFailure.
//
// Nobody is signed in on the page, so: the free times are worked out here from
// the owner's calendars at that moment, and again when one is taken; a calendar
// that can't be read is never taken for a free one; the database holds the time
// for whoever is first and keeps the limits that count (0070); what the calendar says of a
// meeting goes before what was booked, since its owner may move or delete it there; a guest's own link
// comes in the body, not the address, so it's in no log. What's logged is codes:
// never a name, an address, a token or what somebody wrote.
// ============================================================
import {
  checkGuest, cleanReason, dayOf, eventText, freeTimes, inReach, isCode, isToken, noLinks, pageOf, rangeOf, SAYS, without,
  type BookFailure, type Booked, type LinkRow, type Span,
} from "../_shared/booking.ts";
import { dayAt, instantOf, isZone } from "../_shared/bookingDays.ts";
import type { Account } from "../_shared/calAccounts.ts";
import type { EventInput, How, Written } from "../_shared/calWrite.ts";
import { network } from "../_shared/limits.ts";

const MIN = 60_000;
export interface BookRequest { method: string; query: URLSearchParams; body: string | null; ip: string }
/** picture: one of Kanbo's own, to be handed out instead of `body` */
export interface BookResponse { status: number; body: Record<string, unknown>; picture?: string }
export interface BookDeps {
  /** one of 0070's functions, with the service key. Throws when the database does */
  rpc(fn: string, args: Record<string, unknown>): Promise<unknown>;
  hit(key: string, opts: { windowSec: number; max: number }): Promise<{ allowed: boolean; retryAfter: number }>;
  hash(v: string): Promise<string>;
  /** 32 characters, a–z and 0–9 */
  token(): string;
  now(): number;
  /** who's signed in, for the owner's own "drop" and "check" */
  user(): Promise<string | null>;
  site: string;
  /** where this project's storage and functions are */
  home: string;
  account(userId: string, connectionId: string): Promise<Account>;
  /** tz: whose midnight a whole day begins at, where a provider doesn't say */
  busyTimes(a: Account, who: string[], from: string, to: string, tz: string): Promise<{ id: string; shown: boolean; busy: Span[] }[]>;
  createEvent(a: Account, calendarId: string, e: EventInput, how: How): Promise<Written>;
  changeEvent(a: Account, calendarId: string, ref: string, patch: Partial<EventInput>, how: How): Promise<Written>;
  removeEvent(a: Account, calendarId: string, ref: string, how: How): Promise<void>;
  /** codes only */
  log(what: string, code?: string): void;
}

const STATUS: Record<BookFailure, number> = {
  not_found: 404, off: 410, ended: 410, used: 410, taken: 409, invalid: 400, many: 429, rate_limited: 429, busy: 409, unavailable: 503, over: 409, cancelled: 409, network: 503,
};
class No extends Error { constructor(public why: BookFailure, public more: Record<string, unknown> = {}) { super(why); } }
/** what went wrong at Google or Outlook (WriteError, AccountError), by its reason */
const reasonOf = (e: unknown): string => String((e as { reason?: unknown } | null)?.reason ?? "error");

/** A booking as book_see gives it. */
interface Row {
  id: string; user_id: string; state: "booked" | "cancelled"; title: string; starts_at: string; ends_at: string; guest_name: string; place: string; join_url: string;
  connection_id: string | null; calendar_id: string | null; event_ref: string | null; cancelled_by: "guest" | "owner" | null; reason: string;
  guest_email: string; checked_at: string | null; cals: string[];
  link: LinkRow | null; owner: { name: string; photo: string | null };
}

export async function handleBook(req: BookRequest, d: BookDeps): Promise<BookResponse> {
  try {
    if (req.method === "GET" && req.query.has("ping")) return { status: 200, body: { ok: true } };
    if (req.method === "GET" && (req.query.has("photo") || req.query.has("photo_of"))) return { status: 200, body: {}, picture: await photo(req, d) };
    if (req.method === "GET") return { status: 200, body: await look(req, d) };
    if (req.method !== "POST") return { status: 405, body: { reason: "invalid", error: SAYS.invalid } };
    let b: Record<string, unknown>;
    try { b = JSON.parse(req.body ?? ""); if (!b || typeof b !== "object" || Array.isArray(b)) throw new Error(); } catch { throw new No("invalid"); }
    switch (b.action) {
      case "book": return { status: 200, body: await book(b, req.ip, d) };
      case "see": return { status: 200, body: await see(b, req.ip, d) };
      case "move": return { status: 200, body: await move(b, req.ip, d) };
      case "cancel": return { status: 200, body: await cancel(b, req.ip, d) };
      case "drop": return { status: 200, body: await drop(b, d) };
      case "check": return { status: 200, body: await check(d) };
      default: throw new No("invalid");
    }
  } catch (e) {
    const no = e instanceof No ? e : null;
    if (!no) d.log("book: failed", String((e as { code?: unknown } | null)?.code ?? (e as Error | null)?.name ?? "error"));
    const why = no?.why ?? "unavailable";
    return { status: STATUS[why], body: { reason: why, error: SAYS[why], ...no?.more } };
  }
}

/* ---------------- limits, and what the database says ---------------- */

/** So many in so many minutes, for one of these (as a hash). The ones that send email are counted in the database too. */
async function slow(d: BookDeps, what: string, who: string, max: number, minutes: number): Promise<void> {
  if (!who) return;
  const r = await d.hit(`kanbo:book:${what}:${await d.hash(who)}`, { windowSec: minutes * 60, max });
  if (!r.allowed) throw new No("rate_limited", { retryAfter: r.retryAfter });
}
/** …for one network: a line at home, and eight times as much for the block it's in, where there is one. */
async function slowly(d: BookDeps, what: string, ip: string, max: number, minutes: number): Promise<void> {
  const { line, block } = network(ip);
  await slow(d, what, line, max, minutes);
  if (block) await slow(d, what, block, max * 8, minutes);
}
/** A picture of Kanbo's own is under its owner's account, so the page gets it from here; any other only if the account isn't in it. */
const face = (d: BookDeps, photo: string | null, user: string, by: string): string | null =>
  !photo ? null : photo.startsWith(`${d.home}${FACES}`) ? `${d.home}/functions/v1/book?${by}` : photo.includes(user) ? null : photo;
const FACES = "/storage/v1/object/public/avatars/";
async function photo(req: BookRequest, d: BookDeps): Promise<string> {
  await slowly(d, "photo", req.ip, 150, 10);
  const code = req.query.get("photo"), id = req.query.get("photo_of");
  const url = isCode(code) ? await d.rpc("book_photo", { p_code: code }) : isId(id) ? await d.rpc("book_photo", { p_booking: id }) : null;
  if (typeof url !== "string" || !url.startsWith(`${d.home}${FACES}`) || url.includes("..")) throw new No("not_found");
  return url;
}
const isId = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(v);

async function linkBy(d: BookDeps, code: unknown): Promise<LinkRow> {
  if (!isCode(code)) throw new No("not_found");
  const ask = async () => await d.rpc("book_page", { p_code: code }) as LinkRow | null;
  let l = await ask();
  // (used, unless that one meeting isn't in the calendar any more)
  if (l?.state === "used" && await recheck(d, { p_link: l.id }, 3)) l = await ask();
  if (!l) throw new No("not_found");
  if (l.state !== "ok") throw new No(l.state);
  return { ...l, owner: { ...l.owner, photo: face(d, l.owner.photo, l.user_id, `photo=${l.code}`) } };
}
async function rowBy(d: BookDeps, token: unknown): Promise<Row> {
  if (!isToken(token)) throw new No("not_found");
  const b = await d.rpc("book_see", { p_secret: await d.hash(token) }) as Row | null;
  if (!b) throw new No("not_found");
  return await asItIs(d, b);
}
/** why book_hold didn't: its words, or that it can't be said */
const WHY: Record<string, BookFailure> = { off: "off", ended: "ended", used: "used", taken: "taken", full: "taken", many: "many", often: "many", busy: "busy", mine: "busy", gone: "cancelled" };
const MORE: Record<string, { error: string }> = {
  often: { error: "This meeting has been moved three times, and that’s as often as it goes from here. Cancel it and book another time, or write to each other." },
  mine: { error: "Your booking is still being made. Look again in a minute." },
};

/* ---------------- the calendar ---------------- */

/** Why a link takes no bookings, written down for its owner (null: it does again). Never stops anything. */
async function trouble(d: BookDeps, l: LinkRow, what: "calendar" | "reconnect" | "writing" | "call" | null): Promise<void> {
  if (l.trouble === what) return;
  try { await d.rpc("book_trouble", { p_link: l.id, p_what: what }); } catch { d.log("book: trouble not noted"); }
}
/** The account bookings go in. */
async function home(d: BookDeps, l: LinkRow): Promise<Account> {
  let a: Account;
  try { a = await d.account(l.user_id, l.connection_id!); } catch (e) { throw await unread(d, l, e); }
  if (!a.writes) { await trouble(d, l, "writing"); throw new No("off"); }
  return a;
}
/** The account or a calendar didn't answer: for good (its owner has to do something) or for now. */
async function unread(d: BookDeps, l: LinkRow, e: unknown): Promise<No> {
  if (e instanceof No) return e;
  const why = reasonOf(e);
  d.log("book: calendar", why);
  if (why !== "gone" && why !== "reconnect" && why !== "no") return new No("unavailable");
  await trouble(d, l, why === "no" ? "writing" : "reconnect");
  return new No("off");
}

/** What's busy between two moments in every calendar that counts, with whatever was booked just now. One that can't be read stops it. */
async function known(d: BookDeps, l: LinkRow, a: Account, r: Span, except: Row | null): Promise<{ busy: Span[]; taken: number[] }> {
  const wide = { start: r.start - 2 * 86_400_000, end: r.end + 2 * 86_400_000 }, from = new Date(wide.start).toISOString(), to = new Date(wide.end).toISOString();
  const by = new Map<string, Set<string>>([[l.connection_id!, new Set([l.calendar_id!])]]);
  for (const b of l.busy) by.set(b.connection, (by.get(b.connection) ?? new Set()).add(b.calendar));
  const ours = async () => await d.rpc("book_taken", { p_link: l.id, p_from: from, p_to: to, p_except: except?.id ?? null }) as { fresh: { start: string; end: string }[]; taken: string[] };
  const mine = ours();
  let busy: Span[];
  try {
    busy = (await Promise.all([...by].map(async ([connection, ids]) => {
      const acc = connection === l.connection_id ? a : await d.account(l.user_id, connection), got = await d.busyTimes(acc, [...ids], from, to, l.zone);
      const seen = new Map(got.map((g) => [g.id, g]));
      if ([...ids].some((id) => !seen.get(id)?.shown)) { await trouble(d, l, "calendar"); throw new No("off"); }
      // (the meeting that's being moved doesn't stand in its own way, in the calendar it's in. In another something else may be at that time)
      const own = except && connection === except.connection_id ? { start: Date.parse(except.starts_at), end: Date.parse(except.ends_at) } : null;
      return got.flatMap((g) => (own && g.id === except!.calendar_id ? without(g.busy, own) : g.busy));
    }))).flat();
  } catch (e) { mine.catch(() => undefined); throw await unread(d, l, e); }
  if (l.trouble !== "call") await trouble(d, l, null);                     // (that one is over when its owner has changed the link)
  let m = await mine;
  // (a day that's full may have a meeting in it that isn't there any more)
  if (l.day_max && full(l, m.taken) && await recheck(d, { p_link: l.id }, 12)) m = await ours();
  return { busy: [...busy, ...m.fresh.map((f) => ({ start: Date.parse(f.start), end: Date.parse(f.end) }))], taken: m.taken.map((t) => Date.parse(t)) };
}
function full(l: LinkRow, taken: string[]): boolean {
  const days = new Map<string, number>();
  for (const t of taken) { const day = dayAt(Date.parse(t), l.zone); days.set(day, (days.get(day) ?? 0) + 1); }
  return [...days.values()].some((n) => n >= l.day_max!);
}

/* ---- where a booking is now, which its owner's calendar knows best ---- */
type Kept = Pick<Row, "id" | "user_id" | "starts_at" | "ends_at" | "connection_id" | "calendar_id" | "event_ref" | "cals">;
type Place = { start: string; end: string; calendar: string };
/** "gone" only when the calendar it was in can be seen, and no other one of that account has it. Null: that can't be said now. */
async function whereIs(d: BookDeps, b: Kept, zone: string): Promise<Place | "gone" | null> {
  if (!b.connection_id || !b.calendar_id || !b.event_ref) return null;
  try {
    const a = await d.account(b.user_id, b.connection_id);
    for (const calendar of [b.calendar_id, ...b.cals.filter((c) => c !== b.calendar_id).slice(0, 20)]) {
      try {
        const e = await d.changeEvent(a, calendar, b.event_ref, {}, {});
        // (a whole day has no time of its own: it's that day where the link is)
        const [start, end] = [e.start, e.end].map((t) => (e.allDay ? instantOf(t.slice(0, 10), 0, zone) : Date.parse(t)));
        return Number.isFinite(start) && end > start ? { start: new Date(start).toISOString(), end: new Date(end).toISOString(), calendar } : null;
      } catch (e) { if (reasonOf(e) !== "gone") throw e; }
    }
    const [seen] = await d.busyTimes(a, [b.calendar_id], new Date(Date.parse(b.starts_at)).toISOString(), new Date(Date.parse(b.ends_at)).toISOString(), zone);
    return seen?.shown ? "gone" : null;
  } catch (e) { d.log("book: not looked up", reasonOf(e)); return null; }
}
/** …and into the database with it. True: it's somewhere else now, or gone. */
async function noted(d: BookDeps, b: Kept, now: Place | "gone" | null): Promise<boolean> {
  // (one that's over and has been tidied away was still held)
  if (now === "gone" && Date.parse(b.ends_at) > d.now()) { await d.rpc("book_cancel", { p_id: b.id, p_by: "owner", p_reason: "" }); return true; }
  const to = now && now !== "gone" ? now : null;
  await d.rpc("book_at", { p_id: b.id, p_was: b.starts_at, p_start: to?.start ?? b.starts_at, p_end: to?.end ?? b.ends_at, p_calendar: to?.calendar ?? b.calendar_id });
  return !!to && (Date.parse(to.start) !== Date.parse(b.starts_at) || Date.parse(to.end) !== Date.parse(b.ends_at));
}
/** A guest's booking as the calendar has it. When that can't be read, as it was booked. */
async function asItIs(d: BookDeps, row: Row): Promise<Row> {
  const pic = face(d, row.owner.photo, row.user_id, `photo_of=${row.id}`), b: Row = { ...row, owner: { ...row.owner, photo: pic }, link: row.link && { ...row.link, owner: { ...row.link.owner, photo: pic } } };
  // (an hour that's past may have been moved to another week)
  if (b.state !== "booked" || Date.parse(b.ends_at) < d.now() - 7 * 86_400_000) return b;
  await slow(d, "own", b.id, 120, 10);
  const now = await whereIs(d, b, b.link?.zone ?? "UTC");
  const changed = now && (now === "gone" || now.calendar !== b.calendar_id || Date.parse(now.start) !== Date.parse(b.starts_at) || Date.parse(now.end) !== Date.parse(b.ends_at));
  if (!changed && b.checked_at && Date.parse(b.checked_at) > d.now() - 5 * MIN) return b;
  await quietly(d, "book: not noted", () => noted(d, b, now));
  if (now === "gone") return Date.parse(b.ends_at) > d.now() ? { ...b, state: "cancelled", cancelled_by: "owner", reason: "" } : b;
  return now ? { ...b, starts_at: now.start, ends_at: now.end, calendar_id: now.calendar } : b;
}
/** Looks up the bookings that nobody has asked the calendar about for a while, the next ones first. How many were somewhere else, or gone. */
async function recheck(d: BookDeps, whose: { p_link: string } | { p_user: string }, most: number): Promise<number> {
  let changed = 0;
  await quietly(d, "book: not checked", async () => {
    const due = (await d.rpc("book_due", whose) as (Kept & { zone: string })[]).slice(0, most);
    for (let i = 0; i < due.length; i += 6) await Promise.all(due.slice(i, i + 6).map(async (b) => { if (await noted(d, b, await whereIs(d, b, b.zone))) changed++; }));
  });
  return changed;
}
async function timesIn(d: BookDeps, l: LinkRow, length: number, r: Span | null, except: Row | null = null): Promise<string[]> {
  if (!r || !inReach(l, r, d.now())) return [];
  return freeTimes(l, length, r.start, r.end, d.now(), await known(d, l, await home(d, l), r, except)).map((t) => new Date(t).toISOString());
}

/* ---------------- what's asked ---------------- */

async function look(req: BookRequest, d: BookDeps): Promise<Record<string, unknown>> {
  await slowly(d, "look", req.ip, 150, 10);
  const q = req.query, l = await linkBy(d, q.get("code")), page = pageOf(l, d.now());
  if (!q.has("from")) return { page };
  await slow(d, "link", l.id, 900, 10);                                    // (each of these asks somebody's Google)
  const length = l.lengths.includes(Number(q.get("length"))) ? Number(q.get("length")) : l.lengths[0];
  return { page, length, times: await timesIn(d, l, length, rangeOf(q.get("from"), q.get("to"), d.now())) };
}

const bookedOf = (b: Row, start = b.starts_at, end = b.ends_at): Booked => ({
  title: b.title, start: new Date(start).toISOString(), end: new Date(end).toISOString(), state: b.state, cancelledBy: b.cancelled_by, name: b.guest_name,
  placeKind: b.join_url || (!b.place && b.link?.place_kind === "video") ? "video" : b.place ? "place" : "none", place: b.place, join: b.join_url, owner: b.owner,
  // (Google sends no words with a cancellation: here the guest finds them)
  ...(b.cancelled_by === "owner" && b.reason ? { reason: b.reason } : {}),
});

/** Is it free now, at this very moment? */
async function still(d: BookDeps, l: LinkRow, a: Account, start: number, length: number, except: Row | null = null): Promise<void> {
  const r = { start, end: start + 1 };
  // (a day it can't be on needs no calendar; and some dates nothing can reckon with)
  if (Math.abs(start - d.now()) > 20 * 366 * 86_400_000 || !inReach(l, r, d.now())) throw new No("taken");
  if (!freeTimes(l, length, r.start, r.end, d.now(), await known(d, l, a, r, except)).length) throw new No("taken");
}
async function hold(d: BookDeps, l: LinkRow, start: number, length: number, guest: Record<string, unknown>, moves: string | null = null): Promise<string> {
  const day = dayOf(start, l.zone), iso = (t: number) => new Date(t).toISOString();
  const r = await d.rpc("book_hold", { p_link: l.id, p_start: iso(start), p_end: iso(start + length * MIN), p_day_from: iso(day.start), p_day_to: iso(day.end), p_guest: guest, p_moves: moves }) as { id?: string; no?: string };
  if (!r?.id) throw new No(WHY[r?.no ?? ""] ?? "unavailable", MORE[r?.no ?? ""]);
  return r.id;
}
/** The event is there: say so in the database. Twice, because by now somebody has been invited. */
async function done(d: BookDeps, id: string, w: Written): Promise<boolean> {
  const args = { p_id: id, p_ref: w.ref, p_join: w.join?.url ?? "" };
  try { return await d.rpc("book_done", args) === true; } catch { return await d.rpc("book_done", args) === true; }
}
const quietly = async (d: BookDeps, what: string, p: () => Promise<unknown>): Promise<void> => { try { await p(); } catch (e) { d.log(what, reasonOf(e)); } };
const at = (start: number, length: number, tz: string) => ({ start: new Date(start).toISOString(), end: new Date(start + length * MIN).toISOString(), tz });

/** The calendar didn't take the event, and wouldn't tomorrow either. Is that the guest's address, or the link? The same event without
 *  anybody in it says, which nobody is written to about and which goes again at once. */
async function refused(d: BookDeps, l: LinkRow, a: Account, when: EventInput["when"]): Promise<No> {
  let w: Written;
  try { w = await d.createEvent(a, l.calendar_id!, { title: l.title, when, ...(l.place_kind === "video" ? { meet: true } : {}) }, { tell: false }); } catch (e) {
    if (reasonOf(e) !== "wrong") return await unread(d, l, e);
    d.log("book: calendar", "wrong");
    await trouble(d, l, l.place_kind === "video" ? "call" : "writing");
    return new No("off");
  }
  await quietly(d, "book: take back", () => d.removeEvent(a, l.calendar_id!, w.ref, { tell: false }));
  return new No("invalid", { fields: { email: "The calendar didn’t take this address. Look at it once more, or use another one." } });
}

async function book(b: Record<string, unknown>, ip: string, d: BookDeps): Promise<Record<string, unknown>> {
  await slowly(d, "try", ip, 40, 10);
  const key = isToken(b.key) ? b.key : null, before = key && await again(d, key);
  if (before) return before;
  try { return await make(b, key, ip, d); } catch (e) {
    // (taken, or used: by themselves, a moment ago)
    const mine = key && e instanceof No && (e.why === "taken" || e.why === "used" || e.why === "many") && await again(d, key);
    if (mine) return mine;
    throw e;
  }
}
/** A booking that was asked for before with the same key: as it is, or that it's on its way. */
async function again(d: BookDeps, key: string): Promise<Record<string, unknown> | null> {
  const before = await d.rpc("book_mine", { p_secret: await d.hash(key) });
  if (before === "held") throw new No("busy", MORE.mine);
  if (!before) return null;
  const row = await rowBy(d, key);
  return { token: key, email: row.guest_email, booked: bookedOf(row) };
}
async function make(b: Record<string, unknown>, key: string | null, ip: string, d: BookDeps): Promise<Record<string, unknown>> {
  const l = await linkBy(d, b.code), start = typeof b.start === "string" ? Date.parse(b.start) : NaN, length = Number(b.length);
  // (a field nobody sees. Should a browser have filled it in for a person, they mustn't think they're booked)
  if (typeof b.website === "string" && b.website.trim()) throw new No("unavailable");
  const g = checkGuest(b, l);
  if (!g.ok) throw new No("invalid", { fields: g.errors });
  if (!Number.isFinite(start) || !l.lengths.includes(length)) throw new No("taken");
  const a = await home(d, l);
  await still(d, l, a, start, length);
  await slowly(d, "book", ip, 10, 24 * 60);
  const token = key ?? d.token(), id = await hold(d, l, start, length, { ...g.guest, secret: await d.hash(token) });
  const text = eventText(l, g.guest, `${d.site}/booking/${token}`);
  let made: Written;
  try {
    made = await d.createEvent(a, l.calendar_id!, {
      title: text.title, description: text.description, when: at(start, length, l.zone), people: [{ email: g.guest.email, name: g.guest.name }],
      ...(l.place_kind === "video" ? { meet: true } : l.place ? { location: l.place } : {}),
    }, { tell: true });
  } catch (e) {
    await quietly(d, "book: release", () => d.rpc("book_release", { p_id: id }));
    throw reasonOf(e) === "wrong" ? await refused(d, l, a, at(start, length, l.zone)) : await unread(d, l, e);
  }
  let ok = false;
  try { ok = await done(d, id, made); } catch (e) { d.log("book: not written down", reasonOf(e)); }
  if (!ok) {
    // (one that can't be taken out again is still there, and so is the booking if it was written down)
    await quietly(d, "book: take back", async () => { await d.removeEvent(a, l.calendar_id!, made.ref, { tell: true }); await d.rpc("book_release", { p_id: id }); });
    throw new No("unavailable");
  }
  return { token, email: g.guest.email, booked: {
    title: l.title, start: new Date(start).toISOString(), end: new Date(start + length * MIN).toISOString(), state: "booked", cancelledBy: null, name: g.guest.name,
    placeKind: l.place_kind, place: l.place, join: made.join?.url ?? "", owner: l.owner,
  } satisfies Booked };
}

const lengthOf = (b: Row) => Math.round((Date.parse(b.ends_at) - Date.parse(b.starts_at)) / MIN);
/** can it go somewhere else? Its link has to be there and open */
const canMove = (b: Row, now: number): b is Row & { link: LinkRow } => b.state === "booked" && Date.parse(b.starts_at) > now && b.link?.state === "ok" && !!b.connection_id && b.connection_id === b.link.connection_id;

async function see(b: Record<string, unknown>, ip: string, d: BookDeps): Promise<Record<string, unknown>> {
  await slowly(d, "look", ip, 150, 10);
  const row = await rowBy(d, b.token), now = d.now();
  if (!canMove(row, now)) return { booked: bookedOf(row), page: null };
  const page = { ...pageOf(row.link, now), lengths: [lengthOf(row)] };
  if (b.from === undefined) return { booked: bookedOf(row), page };
  await slow(d, "link", row.link.id, 900, 10);
  return { booked: bookedOf(row), page, times: await timesIn(d, row.link, lengthOf(row), rangeOf(b.from, b.to, now), row) };
}

/** It isn't in the calendar any more: its owner deleted it there, and Google or Outlook has told the guest. */
async function gone(d: BookDeps, row: Row): Promise<void> { await quietly(d, "book: cancel", () => d.rpc("book_cancel", { p_id: row.id, p_by: "owner", p_reason: "" })); }
function open(row: Row, now: number): void {
  if (row.state === "cancelled") throw new No("cancelled");
  if (Date.parse(row.starts_at) <= now) throw new No("over");
}

async function move(b: Record<string, unknown>, ip: string, d: BookDeps): Promise<Record<string, unknown>> {
  await slowly(d, "try", ip, 40, 10);
  const row = await rowBy(d, b.token), now = d.now(), start = typeof b.start === "string" ? Date.parse(b.start) : NaN, length = lengthOf(row);
  open(row, now);
  if (!canMove(row, now)) throw new No("off");
  if (!Number.isFinite(start)) throw new No("taken");
  if (start === Date.parse(row.starts_at)) return { booked: bookedOf(row) };
  const l = row.link, a = await home(d, l);
  await still(d, l, a, start, length, row);
  const id = await hold(d, l, start, length, { zone: isZone(b.zone) ? b.zone : "" }, row.id);
  let made: Written;
  try { made = await d.changeEvent(a, row.calendar_id!, row.event_ref!, { when: at(start, length, l.zone) }, { tell: true }); } catch (e) {
    await quietly(d, "book: release", () => d.rpc("book_release", { p_id: id }));
    if (reasonOf(e) === "gone") { await gone(d, row); throw new No("cancelled"); }
    throw await unread(d, l, e);
  }
  let ok = false;
  try { ok = await done(d, id, made); } catch (e) { d.log("book: not written down", reasonOf(e)); }
  if (!ok) {
    // (cancelled, or three minutes over, in the meantime, or the database is away: back to where it was, and the database with it)
    await quietly(d, "book: move back", async () => {
      await d.changeEvent(a, row.calendar_id!, row.event_ref!, { when: at(Date.parse(row.starts_at), length, l.zone) }, { tell: true });
      await d.rpc("book_release", { p_id: id });
      await d.rpc("book_at", { p_id: row.id, p_was: new Date(start).toISOString(), p_start: row.starts_at, p_end: row.ends_at });
    });
    throw new No("unavailable");
  }
  return { booked: bookedOf({ ...row, join_url: made.join?.url || row.join_url }, new Date(start).toISOString(), new Date(start + length * MIN).toISOString()) };
}

/** Out of the calendar, which writes to the guest. What's gone already is as good. */
async function takeOut(d: BookDeps, row: Row, by: "guest" | "owner", reason: string): Promise<void> {
  if (!row.connection_id || !row.event_ref) throw new No("unavailable", { error: "The calendar this is in isn’t connected to Kanbo any more, so it can’t be cancelled from here. Write to each other instead." });
  try {
    await d.removeEvent(await d.account(row.user_id, row.connection_id), row.calendar_id!, row.event_ref, { tell: true, ...(reason ? { note: noLinks(reason) } : {}) });
  } catch (e) {
    if (reasonOf(e) !== "gone" || (e as Error).name === "AccountError") { d.log("book: cancel", reasonOf(e)); throw new No("unavailable"); }
  }
  await d.rpc("book_cancel", { p_id: row.id, p_by: by, p_reason: reason });
}
async function cancel(b: Record<string, unknown>, ip: string, d: BookDeps): Promise<Record<string, unknown>> {
  await slowly(d, "try", ip, 40, 10);
  const row = await rowBy(d, b.token);
  if (row.state === "booked") { open(row, d.now()); await takeOut(d, row, "guest", cleanReason(b.reason)); return { booked: { ...bookedOf(row), state: "cancelled", cancelledBy: "guest" } }; }
  return { booked: bookedOf(row) };
}
async function drop(b: Record<string, unknown>, d: BookDeps): Promise<Record<string, unknown>> {
  const me = await d.user();
  if (!me) throw new No("not_found", { error: "Sign in again, then try once more." });
  if (!isId(b.id)) throw new No("not_found");
  const was = await d.rpc("book_see", { p_id: b.id, p_user: me }) as Row | null;
  if (!was) throw new No("not_found");
  const row = await asItIs(d, was);
  if (row.state === "booked") { open(row, d.now()); await takeOut(d, row, "owner", cleanReason(b.reason)); }
  return { ok: true };
}
/** What's been moved or deleted in the calendar itself: asked when its owner opens their list. */
async function check(d: BookDeps): Promise<Record<string, unknown>> {
  const me = await d.user();
  if (!me) throw new No("not_found", { error: "Sign in again, then try once more." });
  await slow(d, "check", me, 30, 10);
  return { ok: true, changed: await recheck(d, { p_user: me }, 60) };
}
