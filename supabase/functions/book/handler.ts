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
//        key: 32 characters the page makes up. Sent again with the same one (the answer was lost), it's the same booking.
//        Refused as "unsure": the calendar didn't answer, so the event may be there. Asked again with the same key, it's looked up
//   POST { action: "see", token [, from, to] }   → { booked, page, times }     somebody's own booking, and where it could move to
//   POST { action: "move", token, start, zone }  → { booked }
//   POST { action: "cancel", token, reason }     → { booked }
//        Refused as "later": it isn't out of the calendar for certain, so it stays booked; it's tried again with the next look.
//        With a refusal of these two comes `booked` too: what has become of it
//   POST { action: "keep", token }               → { booked, page }   they want to keep it after all, while it isn't out of the calendar
//   POST { action: "keep", id }          (signed in: the owner, of their own wish)   → { ok: true, leaving }   whose wish to cancel it still stands
//   POST { action: "drop", id, reason }  (signed in: the owner)   → { ok: true }   (refused: with `leaving`, as above)
//   POST { action: "check" }             (signed in: the owner)   → { ok: true, changed }   looks up in their calendar what's been moved or deleted there
//   Refused: { reason, error [, fields] }, the reasons of BookFailure.
//
// Nobody is signed in on the page, so: the free times are worked out here from
// the owner's calendars at that moment, and again when one is taken; a calendar
// that can't be read is never taken for a free one; the database holds the time
// for whoever is first and keeps the limits that count (0070); what the calendar says of a
// meeting goes before what was booked, since its owner may move or delete it there, or make it repeat: then it's
// the one day it was booked for, and nothing of it is changed from here; a guest's own link
// comes in the body, not the address, so it's in no log. What's logged is codes:
// never a name, an address, a token or what somebody wrote.
// ============================================================
import {
  addDays, checkGuest, cleanReason, dayOf, eventText, freeTimes, inReach, isCode, isToken, noLinks, pageOf, plainName, rangeOf, roomIn, SAYS, without,
  type BookFailure, type Booked, type LinkRow, type Span, type Wish,
} from "../_shared/booking.ts";
import { dayAt, instantOf, isZone, weekdayOf } from "../_shared/bookingDays.ts";
import type { Account } from "../_shared/calAccounts.ts";
import type { Day, Found } from "../_shared/calFind.ts";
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
  /** where an event is now, or that it was deleted, or can't be found (_shared/calFind.ts) */
  lookUp(a: Account, ref: string, known: string[], how: { day: Day }): Promise<Found>;
  /** one that may have been made under this key. Null: it wasn't */
  findNew(a: Account, calendarId: string, key: string, since: number): Promise<Written | null>;
  /** codes only */
  log(what: string, code?: string): void;
}

const STATUS: Record<BookFailure, number> = {
  not_found: 404, off: 410, ended: 410, used: 410, taken: 409, invalid: 400, many: 429, rate_limited: 429, busy: 409, unavailable: 503, over: 409, cancelled: 409, unsure: 503, cant: 409, later: 503, network: 503,
};
class No extends Error { constructor(public why: BookFailure, public more: Record<string, unknown> = {}) { super(why); } }
/** what went wrong at Google or Outlook (WriteError, AccountError), by its reason */
const reasonOf = (e: unknown): string => String((e as { reason?: unknown } | null)?.reason ?? "error");

/** no answer came at all: it may still be done after this */
const silent = (e: unknown): boolean => (e as { silent?: unknown } | null)?.silent === true;

/** A booking as book_see gives it. */
interface Row {
  id: string; user_id: string; state: "booked" | "cancelled"; title: string; starts_at: string; ends_at: string; guest_name: string; place: string; join_url: string;
  connection_id: string | null; calendar_id: string | null; event_ref: string | null; cancelled_by: Wish | null;
  guest_email: string; checked_at: string | null; cals: string[]; unseen: boolean;
  /** where its times are told in, also when its link has gone */
  zone: string;
  /** since when it's been there by its id and in no calendar; who wants it cancelled, while it isn't out of the calendar for certain; and why, each of them */
  nowhere_at: string | null; leaving: Wish | null; reason: string; guest_reason: string;
  /** since when somebody is taking it out of the calendar, or Kanbo's own page is putting it in another one */
  going_at: string | null;
  /** its event repeats, and this is the day of it that began then, the first of them or another; and what its owner was told of its guest wanting to cancel it */
  series: "first" | "day" | null; day_at: string | null; wants_out: "trying" | "wants" | "repeats" | null;
  /** what the calendar said of it just now (asItIs) */
  now?: Where;
  /** …and why it's still there, though somebody wants it cancelled */
  no?: Stuck;
  /** there's a move of it that nobody knows the end of */
  open: boolean;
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
      case "keep": return { status: 200, body: await keep(b, req.ip, d) };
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
async function slow(d: BookDeps, what: string, who: string, max: number, minutes: number, error?: string): Promise<void> {
  if (!who) return;
  const r = await d.hit(`kanbo:book:${what}:${await d.hash(who)}`, { windowSec: minutes * 60, max });
  if (!r.allowed) throw new No("rate_limited", { retryAfter: r.retryAfter, ...(error ? { error } : {}) });
}
/** …for one network: a line at home, and eight times as much for the block it's in, where there is one. */
async function slowly(d: BookDeps, what: string, ip: string, max: number, minutes: number): Promise<void> {
  const { line, block } = network(ip);
  await slow(d, what, line, max, minutes);
  if (block) await slow(d, what, block, max * 8, minutes);
}
/** How many bookings one network can make. People in one office, or behind one phone company, share one: so the ten a day are for each link,
 *  and over everybody's links it's a hundred. And so that nobody takes a whole week of a link: of any one week a network gets a fifth, in
 *  six days; where few meetings fit, up to five, though not more than a third, and three at the least (a try that fails counts too). So a
 *  week of 25 meetings or more takes five networks to fill, one of seven to fourteen at least three, and only one of three or fewer can go to one. A link takes
 *  fifty bookings a day from everybody together, and three from one address (0070). A block of IPv6 lines counts double. (Six days: the
 *  counts are swept after seven.) */
async function enough(d: BookDeps, l: LinkRow, ip: string, start: number, length: number): Promise<void> {
  const { line, block } = network(ip), today = "That’s a lot of bookings from your network today. Try again tomorrow, or write to whoever sent you the link.";
  const day = dayAt(start, l.zone), monday = addDays(day, -((weekdayOf(day) + 6) % 7)), from = instantOf(monday, 0, l.zone), room = roomIn(l, length, from, instantOf(addDays(monday, 7), 0, l.zone)), share = Math.max(3, Math.min(5, Math.ceil(room / 3)), Math.floor(room / 5));
  for (const [who, times] of [[line, 1], [block, 2]] as const) {
    if (!who) continue;
    await slow(d, "week", `${l.id} ${monday} ${who}`, share * times, 6 * 24 * 60, "That’s a lot of bookings in this week from your network. Choose a time in another week, or write to whoever sent you the link.");
    await slow(d, "book", `${l.id} ${who}`, 10 * times, 24 * 60, today);
    await slow(d, "books", who, 100 * times, 24 * 60, today);
  }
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
  const ask = async () => await d.rpc("book_page", { p_code: code }) as LinkRow & { open?: boolean } | null;
  let l = await ask();
  // (before anything is said of it: a booking nobody knows the end of)
  if (l?.open && await settle(d, { p_link: l.id })) l = await ask();
  // (used, unless that one meeting isn't in the calendar any more)
  if (l?.state === "used" && await recheck(d, { p_link: l.id }, 3)) l = await ask();
  if (!l) throw new No("not_found");
  if (l.state !== "ok") throw new No(l.state);
  return { ...l, owner: { ...l.owner, photo: face(d, l.owner.photo, l.user_id, `photo=${l.code}`) } };
}
async function rowBy(d: BookDeps, token: unknown, more?: Look): Promise<Row> {
  if (!isToken(token)) throw new No("not_found");
  const secret = { p_secret: await d.hash(token) }, ask = async () => await d.rpc("book_see", secret) as Row | null;
  let b = await ask();
  if (!b) {
    const is = await mine(d, secret);
    if (is === "held") throw new No("busy", MORE.mine);
    if (is === "unsure") throw new No("unsure", MORE.unmade);
    if (is) b = await ask();
  }
  if (b?.open && await settle(d, { p_booking: b.id })) b = await ask();
  if (!b) throw new No("not_found");
  return await asItIs(d, b, more);
}
/** How a booking went, by the guest's own key. One nobody knows about is looked up. */
async function mine(d: BookDeps, secret: { p_secret: string }): Promise<string | null> {
  const ask = async () => await d.rpc("book_mine", secret) as string | null, is = await ask();
  return is === "unsure" && await settle(d, secret) ? await ask() : is;
}
/** why book_hold didn't: its words, or that it can't be said */
const WHY: Record<string, BookFailure> = { off: "off", ended: "ended", used: "used", taken: "taken", full: "taken", many: "many", often: "many", busy: "busy", mine: "busy", gone: "cancelled" };
const MORE: Record<string, { error: string }> = {
  often: { error: "This meeting has been moved three times, and that’s as often as it goes from here. Cancel it and book another time, or write to each other." },
  mine: { error: "Your booking is still being made. Look again in a minute." },
  unmade: { error: "We still can’t tell whether this booking worked. Look again in a minute, and don’t book another time until then." },
  unmoved: { error: "The calendar didn’t answer, so your meeting may have moved already. Load this page again in a minute to see where it is." },
};

/* ---------------- the calendar ---------------- */

/** Why a link takes no bookings, written down for its owner (null: it does again). Never stops anything. */
async function trouble(d: BookDeps, l: LinkRow, what: "calendar" | "gone" | "reconnect" | "writing" | "call" | null, missing: { connection: string; calendar: string }[] = []): Promise<void> {
  const same = l.busy.every((b) => !!b.missing === missing.some((m) => m.connection === b.connection && m.calendar === b.calendar));
  // (that an event was refused is said each time: the hour it closes the link for begins again)
  if (l.trouble === what && same && what !== "writing" && what !== "call") return;
  try { await d.rpc("book_trouble", { p_link: l.id, p_what: what, p_missing: missing }); } catch { d.log("book: trouble not noted"); }
}
/** The account bookings go in. */
async function home(d: BookDeps, l: LinkRow): Promise<Account> {
  let a: Account;
  try { a = await d.account(l.user_id, l.connection_id!); } catch (e) { throw await unread(d, l, e); }
  if (!a.writes) { await trouble(d, l, "writing"); throw new No("off"); }
  return a;
}
/** The account or a calendar didn't answer: for good (its owner has to do something) or for now. `reading`: it was only asked when it's busy. */
async function unread(d: BookDeps, l: LinkRow, e: unknown, reading = false): Promise<No> {
  if (e instanceof No) return e;
  const why = reasonOf(e);
  d.log("book: calendar", why);
  if (why !== "gone" && why !== "reconnect" && why !== "no") return new No("unavailable");
  // (gone: its owner took the account out of Kanbo, or deleted the calendar. Only the other one is being signed out)
  const account = (e as Error).name === "AccountError";
  await trouble(d, l, !reading && !account && (why === "no" || why === "reconnect") ? "writing" : why === "reconnect" ? "reconnect" : account ? "gone" : "calendar");
  return new No("off");
}

/** What's busy between two moments in every calendar that counts, and every meeting of its owner's where it was last seen, which may be in a
 *  calendar that doesn't count. One that can't be read stops it. */
async function known(d: BookDeps, l: LinkRow, a: Account, r: Span, except: Row | null): Promise<{ busy: Span[]; taken: number[] }> {
  const wide = { start: r.start - 2 * 86_400_000, end: r.end + 2 * 86_400_000 }, from = new Date(wide.start).toISOString(), to = new Date(wide.end).toISOString();
  const by = new Map<string, Set<string>>([[l.connection_id!, new Set([l.calendar_id!])]]);
  for (const b of l.busy) by.set(b.connection, (by.get(b.connection) ?? new Set()).add(b.calendar));
  const ours = async () => await d.rpc("book_taken", { p_link: l.id, p_from: from, p_to: to, p_except: except?.id ?? null }) as { live: Live[]; taken: string[] };
  const now = ours();
  let busy: Span[];
  try {
    busy = (await Promise.all([...by].map(async ([connection, ids]) => {
      const acc = connection === l.connection_id ? a : await d.account(l.user_id, connection), got = await d.busyTimes(acc, [...ids], from, to, l.zone);
      const seen = new Map(got.map((g) => [g.id, g]));
      const hidden = [...ids].filter((id) => !seen.get(id)?.shown);
      if (hidden.length) { await trouble(d, l, "calendar", hidden.map((calendar) => ({ connection, calendar }))); throw new No("off"); }
      // (the meeting that's being moved doesn't stand in its own way, in the calendar it's in. In another something else may be at that time)
      const own = except && connection === except.connection_id ? { start: Date.parse(except.starts_at), end: Date.parse(except.ends_at) } : null;
      return got.flatMap((g) => (own && g.id === except!.calendar_id ? without(g.busy, own) : g.busy));
    }))).flat();
  } catch (e) { now.catch(() => undefined); throw await unread(d, l, e, true); }
  // (that an event was refused there isn't over because it can be read: book_trouble keeps that for its hour)
  await trouble(d, l, null);
  let m = await now;
  // (one that none of them shows was moved or deleted there, or is in another: that's asked first. Not of one made just now, which a calendar may not show yet)
  const lost = new Set(m.live.filter((x) => x.leaving || (!x.fresh && !busy.some((s) => s.start <= Date.parse(x.start) && s.end >= Date.parse(x.end)))).map((x) => x.id));
  if (lost.size && await recheck(d, { p_user: l.user_id }, 12, (b) => lost.has(b.id))) m = await ours();
  // (a day that's full may have a meeting in it that isn't there any more)
  if (l.day_max && full(l, m.taken) && await recheck(d, { p_link: l.id }, 12)) m = await ours();
  return { busy: [...busy, ...m.live.map((f) => ({ start: Date.parse(f.start), end: Date.parse(f.end) }))], taken: m.taken.map((t) => Date.parse(t)) };
}
/** as book_taken gives one; a hold is one too */
interface Live { id: string; start: string; end: string; fresh: boolean; leaving: boolean }
function full(l: LinkRow, taken: string[]): boolean {
  const days = new Map<string, number>();
  for (const t of taken) { const day = dayAt(Date.parse(t), l.zone); days.set(day, (days.get(day) ?? 0) + 1); }
  return [...days.values()].some((n) => n >= l.day_max!);
}

/* ---- where a booking is now, which its owner's calendar knows best ---- */
type Kept = Pick<Row, "id" | "user_id" | "starts_at" | "ends_at" | "connection_id" | "calendar_id" | "event_ref" | "cals" | "unseen" | "nowhere_at" | "leaving" | "reason" | "guest_reason" | "series" | "day_at" | "zone"> & { link?: LinkRow | null };
/** series: it's one day of one, and began then before it was moved by itself; first: the first day of it */
type Place = { start: string; end: string; calendar: string; series: string | null; first: boolean };
type Where = (Place & { at: Written }) | "gone" | "nowhere" | "unseen" | null;
/** One that's there by its id and in no calendar is looked at again after this long: if it's still so, it was deleted. */
const AGAIN = 5 * MIN;
/** "gone": it was deleted. "nowhere": it may have been. "unseen": it can't be found, which may mean many things. With both of these the booking
 *  stands. Null: that can't be said now. */
type Sought = Pick<Kept, "user_id" | "connection_id" | "calendar_id" | "event_ref" | "cals" | "starts_at" | "series" | "day_at" | "zone"> & { nowhere_at?: string | null };
async function whereIs(d: BookDeps, b: Sought): Promise<Where> {
  try { return await find(d, b); } catch (e) { d.log("book: not looked up", reasonOf(e)); return null; }
}
/** …and why not, thrown */
async function find(d: BookDeps, b: Sought): Promise<Where> {
  if (!b.connection_id || !b.calendar_id || !b.event_ref) return null;
  const f = await d.lookUp(await d.account(b.user_id, b.connection_id), b.event_ref, [b.calendar_id, ...b.cals.filter((c) => c !== b.calendar_id).slice(0, 20)], { day: { at: b.day_at ?? b.starts_at, zone: b.zone, first: b.series !== "day" } });
  if (f === "deleted") return "gone";
  if (f === "nowhere" && b.nowhere_at && Date.parse(b.nowhere_at) <= d.now() - AGAIN) return "gone";
  if (f === "unseen" || f === "nowhere") return f;
  // (a whole day has no time of its own: it's that day where the link was)
  const [start, end] = [f.at.start, f.at.end].map((t) => (f.at.allDay ? instantOf(t.slice(0, 10), 0, b.zone) : Date.parse(t)));
  return Number.isFinite(start) && end > start ? { start: new Date(start).toISOString(), end: new Date(end).toISOString(), calendar: f.calendar, at: f.at, series: f.series ?? null, first: f.first === true } : null;
}
const elsewhere = (b: Pick<Kept, "starts_at" | "ends_at">, to: Pick<Place, "start" | "end">) => Date.parse(to.start) !== Date.parse(b.starts_at) || Date.parse(to.end) !== Date.parse(b.ends_at);
const there = (now: Where | undefined): now is Place & { at: Written } => !!now && typeof now === "object";
const dayOfIt = (now: Place): Row["series"] => (now.series ? (now.first ? "first" : "day") : null);
const wants = (b: Pick<Kept, "leaving">, by: "guest" | "owner"): boolean => b.leaving === by || b.leaving === "both";
/** An answer that won't be another one by itself: its owner has to do something. */
const shut = (e: unknown): boolean => { const why = reasonOf(e); return why === "reconnect" || why === "no" || (why === "gone" && (e as Error).name === "AccountError"); };
/** "later": it's tried again with the next look. "cant": not from here. "busy": another look is at it, or it was kept or moved this moment */
type Stuck = "later" | "cant" | "busy";
/** seen: where it is, if that's been asked just now. hold: only look, and leave it where it is. after: it was looked for where it isn't any more,
 *  and this is where it is */
interface Look { seen?: Where; hold?: boolean; after?: boolean }
/** Where it is now. And if somebody wants it cancelled it's taken out of there, which the calendar tells the guest: the one place where that's
 *  done, whether they've asked this moment or it didn't get through before. Only out of where it was seen, and as it was then. Not when it's at
 *  another time than they saw (noted: their wish is over), nor once it has begun, nor when they've thought better of it (book_go); and of a
 *  series nothing is. Otherwise: why it's still there, and what its wishes are since (book_stays). */
async function looked<B extends Kept>(d: BookDeps, b: B, { seen = null, hold }: Look = {}): Promise<{ now: Where; b: B; no?: Stuck }> {
  // (unsure: it was asked of the calendar just now, and it may have been done, or be yet. null: it wasn't asked)
  let now = seen, why: unknown = null, unsure: boolean | null = null;
  if (!now) try { now = await find(d, b); } catch (e) { why = e; d.log("book: not looked up", reasonOf(e)); }
  if (!b.leaving || hold) return { now, b };
  const stays = async (what: "trying" | "wants" | "repeats", e: unknown = null) => {
    if (reasonOf(e) === "reconnect" && b.link) await trouble(d, b.link, "reconnect");
    const no: Stuck = what === "trying" ? "later" : "cant";
    try { return { now, no, b: { ...b, ...await d.rpc("book_stays", { p_id: b.id, p_what: what, p_going: unsure }) as Partial<B> } }; } catch { d.log("book: not passed on"); return { now, no, b }; }
  };
  for (let tries = 0; ; tries++) {
    if (now === "gone" || (there(now) && (elsewhere(b, now) || Date.parse(now.start) <= d.now()))) return { now, b };
    if (there(now) && now.series) return await stays("repeats");
    if (now === "unseen") return await stays("wants");
    if (!there(now)) return await stays(!b.connection_id || !b.event_ref || shut(why) ? "wants" : "trying", why);
    const from = now;
    if (!tries) {
      let may: unknown = null; try { may = await d.rpc("book_go", { p_id: b.id, p_was: b.starts_at }); } catch { d.log("book: not begun"); }
      if (may !== true) return { now, b, no: may === false ? "busy" : "later" };
      unsure = false;
    }
    try { await d.removeEvent(await d.account(b.user_id, b.connection_id!), from.calendar, b.event_ref!, outOf(b.reason || b.guest_reason, from.at)); return { now: "gone", b }; } catch (e) {
      const no = reasonOf(e); d.log("book: cancel", no);
      if (shut(e)) return await stays("wants", e);
      const at = await whereIs(d, b); unsure = silent(e) || !there(at); now = at ?? from;
      // (somewhere else, or changed by somebody a moment ago: once more)
      const again = there(now) ? now !== from && (!!now.series || elsewhere(b, now) || (!tries && (no === "changed" || (no === "gone" && now.calendar !== from.calendar)))) : now !== "nowhere";
      if (!again) return await stays("trying", e);
    }
  }
}
/** Out of the calendar, which writes to the guest. It has to be there for that, and as it was when it was looked at: one that was made to
 *  repeat since then would go with all its days. */
const outOf = (reason: string, seen: Written): How => ({ tell: true, there: true, ...(seen.etag ? { etag: seen.etag } : {}), ...(reason ? { note: noLinks(reason) } : {}) });
/** …and into the database with it. True: it's somewhere else now, or gone, or can't be found any more. */
async function noted(d: BookDeps, b: Kept, now: Where): Promise<boolean> {
  // (one that's over and has been tidied away was still held)
  if (now === "gone" && Date.parse(b.ends_at) > d.now()) return await d.rpc("book_cancel", { p_id: b.id, p_ref: b.event_ref }) !== false;
  const lost = now === "unseen" || now === "nowhere";
  const to = there(now) ? now : null;
  await d.rpc("book_at", { p_id: b.id, p_was: b.starts_at, p_start: to?.start ?? b.starts_at, p_end: to?.end ?? b.ends_at, p_calendar: to?.calendar ?? b.calendar_id, p_unseen: to ? false : lost ? true : null, p_nowhere: now === "nowhere",
    p_ref: b.event_ref, p_series: to ? dayOfIt(to) ?? "" : null, p_day: to?.series ?? null });
  return to ? b.unseen || b.series !== dayOfIt(to) || elsewhere(b, to) : lost && !b.unseen;
}

/* ---- a hold that nobody knows the end of ---- */
/** The event gets its id before it's asked for: the hold's own, which Google takes as the event's and Outlook as the transaction's. */
const keyOf = (hold: string): string => hold.replace(/-/g, "");
/** as book_holds gives one. `age`: seconds since the calendar was asked. `moving`: it's for a booking that's moved, `moves` (null: that's gone) */
interface Held { id: string; user_id: string; starts_at: string; ends_at: string; connection_id: string; calendar_id: string; age: number; moving: boolean; moves: Omit<Sought, "user_id"> | null }
/** What was asked for and never answered may still be done, for about a minute: until then "not there" means nothing. */
const LATE = 60;
/** Looks for the events of holds nobody knows about: there, it's booked as if nothing had happened; not there, the time is free again. True: one was settled. */
async function settle(d: BookDeps, whose: { p_link: string } | { p_user: string } | { p_secret: string } | { p_booking: string }): Promise<number> {
  let n = 0;
  await quietly(d, "book: not settled", async () => {
    await Promise.all((await d.rpc("book_holds", whose) as Held[]).map((h) => quietly(d, "book: not settled", async () => { if (await settled(d, h)) n++; })));
  });
  return n;
}
async function settled(d: BookDeps, h: Held): Promise<boolean> {
  const letGo = async () => { if (h.age < LATE) return false; await d.rpc("book_release", { p_id: h.id, p_held: true }); return true; };
  if (h.moving) {
    const now = h.moves && await whereIs(d, { ...h.moves, user_id: h.user_id });
    if (h.moves && !now) return false;
    return now && typeof now === "object" && !elsewhere(h, now) ? await done(d, h.id, now.at) : await letGo();
  }
  const a = await d.account(h.user_id, h.connection_id), made = await d.findNew(a, h.calendar_id, keyOf(h.id), d.now() - h.age * 1000);
  if (!made) return await letGo();
  if (await done(d, h.id, made)) return true;
  // (somebody else has had the time since: this one goes, and its guest hears of it from the calendar)
  await d.removeEvent(a, h.calendar_id, made.ref, { tell: true });
  await d.rpc("book_release", { p_id: h.id, p_held: true });
  return true;
}
/** A booking as the calendar has it, and with what anybody wants of it done (looked). When that can't be read, as it was booked. */
async function asItIs(d: BookDeps, row: Row, more?: Look): Promise<Row> {
  const pic = face(d, row.owner.photo, row.user_id, `photo_of=${row.id}`), was: Row = { ...row, owner: { ...row.owner, photo: pic }, link: row.link && { ...row.link, owner: { ...row.link.owner, photo: pic } } };
  // (an hour that's past may have been moved to another week)
  if (was.state !== "booked" || Date.parse(was.ends_at) < d.now() - 7 * 86_400_000) return was;
  await slow(d, "own", was.id, 120, 10);
  const { now, b, no } = await looked(d, was, more);
  const changed = now && (now === "gone" || (!there(now) ? !b.unseen || (now === "nowhere") !== !!b.nowhere_at : b.unseen || now.calendar !== b.calendar_id || elsewhere(b, now) || b.series !== dayOfIt(now)));
  if (!changed && b.checked_at && Date.parse(b.checked_at) > d.now() - 5 * MIN) return { ...b, no, now };
  let stands = false, unsaid = true;
  await quietly(d, "book: not noted", async () => { const is = await noted(d, b, now); stands = now === "gone" && !is; unsaid = false; });
  // (is it another event by now, since Kanbo's own page has put it in another calendar? Then it's looked at there, and what's wanted of it goes along)
  if (stands || (unsaid && now === "gone") || now === "nowhere" || now === "unseen") {
    let at: Row | null = null;
    if (!more?.after || unsaid) await quietly(d, "book: not read again", async () => { at = await d.rpc("book_see", { p_id: b.id, p_user: b.user_id }) as Row | null; });
    const other = !!at && (at as Row).event_ref !== b.event_ref;
    if (at && other && !more?.after) return await asItIs(d, at, { hold: more?.hold, after: true });
    if (stands) throw new No("busy");
    // (that it's gone isn't written down, and perhaps it's only gone from there: then nobody hears that it's cancelled)
    if (now === "gone" && unsaid && (!at || other)) throw new No("unavailable");
  }
  if (now === "gone") {
    if (Date.parse(b.ends_at) <= d.now()) return b;
    return { ...b, state: "cancelled", cancelled_by: b.leaving ?? "owner" };
  }
  if (!there(now)) return { ...b, no, now, ...(now ? { unseen: true, nowhere_at: now === "nowhere" ? b.nowhere_at ?? new Date(d.now()).toISOString() : null } : {}) };
  return { ...b, no, now, starts_at: now.start, ends_at: now.end, calendar_id: now.calendar, unseen: false, nowhere_at: null, series: dayOfIt(now), day_at: now.series,
    ...(elsewhere(b, now) ? { leaving: null, reason: "", guest_reason: "", wants_out: null } : {}) };
}
type Due = Kept & { fresh: boolean };
/** Looks up the bookings that nobody has asked the calendar about for a while, those that are to go and then the next ones first. How many were
 *  somewhere else, or gone. */
async function recheck(d: BookDeps, whose: { p_link: string } | { p_user: string }, most: number, which: (b: Due) => boolean = () => true): Promise<number> {
  let changed = 0;
  await quietly(d, "book: not checked", async () => {
    const due = (await d.rpc("book_due", whose) as Due[]).filter(which).slice(0, most);
    for (let i = 0; i < due.length; i += 6) await Promise.all(due.slice(i, i + 6).map(async (b) => { const l = await looked(d, b); if (await noted(d, l.b, l.now)) changed++; }));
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
  ...((b.cancelled_by === "owner" || b.cancelled_by === "both") && b.reason ? { reason: b.reason } : {}),
  ...(b.state === "booked" && b.unseen ? { unseen: true as const } : {}), ...(b.state === "booked" && b.leaving ? { leaving: b.leaving } : {}),
  ...(b.state === "booked" && b.wants_out && !wants(b, "guest") ? { wants: true as const } : {}), ...(b.state === "booked" && b.series ? { series: true as const } : {}),
});

/** Is it free now, at this very moment? */
async function still(d: BookDeps, l: LinkRow, a: Account, start: number, length: number, except: Row | null = null): Promise<void> {
  const r = { start, end: start + 1 };
  // (a day it can't be on needs no calendar; and some dates nothing can reckon with)
  if (Math.abs(start - d.now()) > 20 * 366 * 86_400_000 || !inReach(l, r, d.now())) throw new No("taken");
  // (all of its owner's, since one that's booked for another week may have been moved into this one; not with every visitor)
  await recheck(d, { p_user: l.user_id }, 60, (b) => (!b.fresh || !!b.leaving) && b.id !== except?.id);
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
async function refused(d: BookDeps, l: LinkRow, a: Account, when: EventInput["when"], hold: string): Promise<No> {
  const key = `${keyOf(hold)}0`;
  let w: Written;
  try { w = await d.createEvent(a, l.calendar_id!, { title: l.title, when, ...(l.place_kind === "video" ? { meet: true } : {}) }, { tell: false, key }); } catch (e) {
    // (no answer: should it be there after all, it goes)
    if (reasonOf(e) === "unavailable") await quietly(d, "book: take back", async () => { const left = await d.findNew(a, l.calendar_id!, key, d.now() - 60_000); if (left) await d.removeEvent(a, l.calendar_id!, left.ref, { tell: false }); });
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
  const before = await mine(d, { p_secret: await d.hash(key) });
  if (before === "held") throw new No("busy", MORE.mine);
  if (before === "unsure") throw new No("unsure", MORE.unmade);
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
  await enough(d, l, ip, start, length);
  // (from here on the name is one that no mail program makes a link of, wherever it's read)
  const guest = { ...g.guest, name: plainName(g.guest.name) };
  const token = key ?? d.token(), id = await hold(d, l, start, length, { ...guest, secret: await d.hash(token) });
  const text = eventText(l, guest, `${d.site}/booking/${token}`);
  let made: Written;
  try {
    made = await d.createEvent(a, l.calendar_id!, {
      title: text.title, description: text.description, when: at(start, length, l.zone), people: [{ email: guest.email, name: guest.name }],
      ...(l.place_kind === "video" ? { meet: true } : l.place ? { location: l.place } : {}),
    }, { tell: true, key: keyOf(id) });
  } catch (e) { made = await unclear(d, l, a, id, at(start, length, l.zone), e); }
  let ok = false;
  try { ok = await done(d, id, made); } catch (e) { d.log("book: not written down", reasonOf(e)); }
  if (!ok) {
    // (one that can't be taken out again is still there, and so is the booking if it was written down)
    await quietly(d, "book: take back", async () => { await d.removeEvent(a, l.calendar_id!, made.ref, { tell: true }); await d.rpc("book_release", { p_id: id }); });
    throw new No("unavailable");
  }
  return { token, email: guest.email, booked: {
    title: l.title, start: new Date(start).toISOString(), end: new Date(start + length * MIN).toISOString(), state: "booked", cancelledBy: null, name: guest.name,
    placeKind: l.place_kind, place: l.place, join: made.join?.url ?? "", owner: l.owner,
  } satisfies Booked };
}

/** The calendar said no, or nothing. Is the event there all the same? Then it's booked. Certainly not: the time is free again, and this says
 *  why. When that can't be told the time stays held, and whoever looks next finds out (settle). */
async function unclear(d: BookDeps, l: LinkRow, a: Account, id: string, when: EventInput["when"], e: unknown): Promise<Written> {
  const why = reasonOf(e), free = () => quietly(d, "book: release", () => d.rpc("book_release", { p_id: id, p_held: true }));
  if (why === "wrong") { await free(); throw await refused(d, l, a, when, id); }
  let there: Written | null | undefined;
  try { there = await d.findNew(a, l.calendar_id!, keyOf(id), d.now() - 120_000); } catch (x) { d.log("book: not looked up", reasonOf(x)); }
  if (there) return there;
  const no = why === "no" || why === "gone" || why === "reconnect";
  if (!silent(e) && (no || there === null)) { await free(); throw await unread(d, l, e); }
  d.log("book: unsure", why);
  await quietly(d, "book: unsure", () => d.rpc("book_unsure", { p_id: id }));
  throw new No("unsure");
}

const lengthOf = (b: Row) => Math.round((Date.parse(b.ends_at) - Date.parse(b.starts_at)) / MIN);
/** can it go somewhere else? Its link has to be there and open */
const canMove = (b: Row, now: number): b is Row & { link: LinkRow } => b.state === "booked" && Date.parse(b.starts_at) > now && !b.unseen && !b.leaving && !b.series && b.link?.state === "ok" && !!b.connection_id && b.connection_id === b.link.connection_id;

/** where it could go, or null when it can't */
const pageFor = (b: Row, now: number) => (canMove(b, now) ? { ...pageOf(b.link, now), lengths: [lengthOf(b)] } : null);

async function see(b: Record<string, unknown>, ip: string, d: BookDeps): Promise<Record<string, unknown>> {
  await slowly(d, "look", ip, 150, 10);
  const row = await rowBy(d, b.token), now = d.now();
  const page = pageFor(row, now);
  if (!canMove(row, now) || b.from === undefined) return { booked: bookedOf(row), page };
  await slow(d, "link", row.link.id, 900, 10);
  return { booked: bookedOf(row), page, times: await timesIn(d, row.link, lengthOf(row), rangeOf(b.from, b.to, now), row) };
}

function open(row: Row, now: number): void {
  if (row.state === "cancelled") throw new No("cancelled", { booked: bookedOf(row) });
  if (Date.parse(row.starts_at) <= now) throw new No("over", { booked: bookedOf(row) });
}

async function move(b: Record<string, unknown>, ip: string, d: BookDeps): Promise<Record<string, unknown>> {
  await slowly(d, "try", ip, 40, 10);
  const row = await rowBy(d, b.token, { hold: true }), now = d.now(), start = typeof b.start === "string" ? Date.parse(b.start) : NaN, length = lengthOf(row);
  open(row, now);
  if (!canMove(row, now)) throw unmovable(row);
  if (!Number.isFinite(start)) throw new No("taken");
  if (start === Date.parse(row.starts_at)) return { booked: bookedOf(row) };
  const l = row.link, a = await home(d, l), seen = row.now;
  // (not one that couldn't be looked at: it may be a series by now, and all of it would move)
  if (!there(seen)) throw new No("unavailable");
  await still(d, l, a, start, length, row);
  const id = await hold(d, l, start, length, { zone: isZone(b.zone) ? b.zone : "" }, row.id);
  // (is Kanbo's own page putting it in another calendar at this moment, or has it since? It looks for this hold once it has begun, and this looks
  //  for that now: so of the two one goes on at the most)
  let free = false;
  try { const at = await d.rpc("book_see", { p_id: row.id, p_user: row.user_id }) as Row | null; free = at?.event_ref === row.event_ref && !(at.going_at && Date.parse(at.going_at) > d.now() - MIN); }
  finally { if (!free) await quietly(d, "book: release", () => d.rpc("book_release", { p_id: id, p_held: true })); }
  if (!free) throw new No("busy");
  let made: Written;
  try { made = await d.changeEvent(a, row.calendar_id!, row.event_ref!, { when: at(start, length, l.zone) }, { tell: true, ...(seen.at.etag ? { etag: seen.at.etag } : {}) }); } catch (e) {
    const why = reasonOf(e), now = why === "gone" || why === "unavailable" ? await whereIs(d, row) : null;
    // (no answer, and it's where it was asked to go: it worked)
    if (there(now) && Date.parse(now.start) === start) made = now.at;
    else if (why === "unavailable" && (!now || silent(e))) { await quietly(d, "book: unsure", () => d.rpc("book_unsure", { p_id: id })); throw new No("unsure", MORE.unmoved); }
    else {
      await quietly(d, "book: release", () => d.rpc("book_release", { p_id: id, p_held: true }));
      if (now) await quietly(d, "book: not noted", () => noted(d, row, now));
      if (now === "gone") throw new No("cancelled");
      if (why === "gone" || why === "changed" || (e as Error).name === "AccountError") throw why === "gone" || why === "changed" ? new No("unavailable") : await unread(d, l, e);
      // (this one meeting can't be moved, which says nothing about new ones: its link stays as it is)
      d.log("book: move", why); if (why === "reconnect") await trouble(d, l, "reconnect");
      throw why === "unavailable" ? new No("unavailable") : new No("cant", { error: `The calendar doesn’t let this meeting be moved from here, so it’s still at the same time. Write to ${whoOf(row)} to agree another one.` });
    }
  }
  // (the database is away: it has moved, and what's held for it says so to the next look, as when the calendar doesn't answer: settle)
  const ok = await done(d, id, made).catch(async (e) => { d.log("book: not written down", reasonOf(e)); await quietly(d, "book: unsure", () => d.rpc("book_unsure", { p_id: id })); throw new No("unsure", MORE.unmoved); });
  if (!ok) {
    // (cancelled, or three minutes over, in the meantime: back to where it was, and the database with it)
    await quietly(d, "book: move back", async () => {
      await d.changeEvent(a, row.calendar_id!, row.event_ref!, { when: at(Date.parse(row.starts_at), length, l.zone) }, { tell: true, ...(made.etag ? { etag: made.etag } : {}) });
      await d.rpc("book_release", { p_id: id });
      await d.rpc("book_at", { p_id: row.id, p_was: new Date(start).toISOString(), p_start: row.starts_at, p_end: row.ends_at });
    });
    throw new No("unavailable");
  }
  return { booked: bookedOf({ ...row, join_url: made.join?.url || row.join_url }, new Date(start).toISOString(), new Date(start + length * MIN).toISOString()) };
}

/** whoever it's with, by name */
const whoOf = (row: Row): string => row.owner.name || "whoever it’s with";
/** Why it can't be moved, when that's to do with the meeting itself and not with its link. */
function unmovable(row: Row): No {
  const who = whoOf(row), error = row.series ? `This has become a repeating meeting, so it can’t be moved from here. Write to ${who} to agree another time.`
    : wants(row, "guest") ? "You’ve asked to cancel this meeting, so it can’t be moved. Keep the meeting first if you’d like another time." : row.leaving ? `This meeting can’t be moved: it’s being cancelled. Write to ${who} if you’d still like to meet.`
    : row.unseen ? `We can’t find this meeting in the calendar any more, so it can’t be moved from here. Write to ${who} about it.` : null;
  return error ? new No("cant", { error, booked: bookedOf(row) }) : new No("off");
}

/** The one way to cancel: what they want is kept, and then it's an ordinary look that carries it out (looked). So whatever fails after the
 *  first step, the next look goes on from there. Nothing has been asked of the calendar when that first step fails. */
async function takeOut(d: BookDeps, row: Row, by: "guest" | "owner", reason: string): Promise<Row> {
  let kept: Partial<Row> | null;
  try { kept = await d.rpc("book_leave", { p_id: row.id, p_was: row.starts_at, p_by: by, p_why: by === "guest" ? noLinks(reason) : reason }) as Partial<Row> | null; } catch { d.log("book: not kept"); throw new No("unavailable"); }
  if (!kept) throw new No("busy");
  const b = await asItIs(d, { ...row, ...kept }, { seen: row.now });
  if (b.state === "cancelled") return b;
  open(b, d.now());
  throw stuck(b, by);
}
/** It's still there: why, what comes of it, and what does help, for whoever pressed. */
function stuck(b: Row, by: "guest" | "owner"): No {
  const own = by === "owner", who = whoOf(b), say = (why: BookFailure, error?: string) => new No(why, { ...(error ? { error } : {}), ...(own ? { leaving: b.leaving } : { booked: bookedOf(b) }) });
  // (somebody has moved it between their look and this one)
  if (!b.no) return say("cant", "This meeting has just been moved, so it isn’t cancelled. Look at its new time: you can still cancel it.");
  if (b.no === "busy") return say("busy");
  if (own) return b.no === "later" ? say("later", "Your calendar didn’t say that this meeting is gone, so it isn’t cancelled yet. Kanbo tries again when you’re next here. Or delete it in the calendar itself: that tells your guest too.")
    : say("cant", b.series ? "This has become a repeating meeting. Open it in the Calendar and delete that day there: that tells your guest too."
      : b.unseen ? "Kanbo can’t find this meeting in your calendar, so it isn’t cancelled yet. If it’s still there, delete it in the calendar itself: that tells your guest too."
      : "Kanbo can’t change this calendar any more, so this meeting isn’t cancelled yet. Connect the account again in Settings, under Calendar, and Kanbo tries again. Or delete it in the calendar itself: that tells your guest too.");
  const told = !!b.wants_out, decline = `Decline ${b.series ? "that day in your own calendar" : "the invitation in your email or calendar"} as well${told ? "" : `, and write to ${who}`}.`;
  if (b.no === "later") return say("later", `We couldn’t cancel this meeting just now, so it’s still on. ${told ? `We’ve told ${who} that you want to, and we’ll try again.` : "We’ll try again."} ${decline}`);
  return say("cant", `${b.series ? "This has become a repeating meeting, so it can’t be cancelled from here." : "This meeting can’t be cancelled from here right now."}${told ? ` We’ve told ${who} that you want to.` : ""} ${decline}`);
}
/** They want to keep it after all. Read as it's kept, and not as the calendar has it: that look would carry out what they're taking back. */
async function keep(b: Record<string, unknown>, ip: string, d: BookDeps): Promise<Record<string, unknown>> {
  await slowly(d, "try", ip, 40, 10);
  const own = b.id !== undefined, me = own ? await d.user() : null, by = own ? "owner" : "guest";
  if (own && !me) throw new No("not_found", { error: "Sign in again, then try once more." });
  if (own ? !isId(b.id) : !isToken(b.token)) throw new No("not_found");
  const was = await d.rpc("book_see", own ? { p_id: b.id, p_user: me } : { p_secret: await d.hash(String(b.token)) }) as Row | null;
  if (!was) throw new No("not_found");
  // (it may be gone already, and its answer didn't come back)
  const row = await asItIs(d, was, { hold: true });
  if (row.state === "booked" && (wants(row, by) || (!own && row.wants_out))) {
    await slow(d, "keep", `${row.id} ${by}`, 5, 24 * 60, own ? "You’ve kept this meeting a few times today already. Move or delete it in the calendar itself." : `You’ve changed your mind about this meeting a few times today. Write to ${whoOf(row)} about it.`);
    if (await d.rpc("book_keep", { p_id: row.id, p_by: by, p_there: there(row.now) }) !== true) throw new No("busy", { error: "We asked for it to be cancelled, and can’t see yet whether it is. Look again in a minute." });
  }
  // (the other one's wish isn't theirs to take back: it goes on being tried)
  if (own) { if (row.state === "cancelled") throw new No("cancelled"); return { ok: true, leaving: wants(row, "guest") ? "guest" : null }; }
  const now = await asItIs(d, await d.rpc("book_see", { p_id: row.id, p_user: row.user_id }) as Row, { seen: row.now });
  return { booked: bookedOf(now), page: pageFor(now, d.now()) };
}
async function cancel(b: Record<string, unknown>, ip: string, d: BookDeps): Promise<Record<string, unknown>> {
  await slowly(d, "try", ip, 40, 10);
  const row = await rowBy(d, b.token, { hold: true });
  if (row.state !== "booked") return { booked: bookedOf(row) };
  open(row, d.now());
  return { booked: bookedOf(await takeOut(d, row, "guest", cleanReason(b.reason))) };
}
async function drop(b: Record<string, unknown>, d: BookDeps): Promise<Record<string, unknown>> {
  const me = await d.user();
  if (!me) throw new No("not_found", { error: "Sign in again, then try once more." });
  if (!isId(b.id)) throw new No("not_found");
  const was = await d.rpc("book_see", { p_id: b.id, p_user: me }) as Row | null;
  if (!was) throw new No("not_found");
  const row = await asItIs(d, was, { hold: true });
  if (row.state === "booked") { open(row, d.now()); await takeOut(d, row, "owner", cleanReason(b.reason)); }
  return { ok: true };
}
/** What's been moved or deleted in the calendar itself: asked when its owner opens their list. */
async function check(d: BookDeps): Promise<Record<string, unknown>> {
  const me = await d.user();
  if (!me) throw new No("not_found", { error: "Sign in again, then try once more." });
  await slow(d, "check", me, 30, 10);
  return { ok: true, changed: await settle(d, { p_user: me }) + await recheck(d, { p_user: me }, 60) };
}
