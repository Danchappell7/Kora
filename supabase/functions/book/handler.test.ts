// @vitest-environment node
// The book function from end to end: the real handler on the real database files (PGlite), with a pretend Google that keeps
// its events. What a visitor is told, two people at once, moving, cancelling, and everything that can go wrong in between.
import { existsSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { asPerson, freshDatabase, makeUser, migrationFiles, pglitePath, type Pg } from "../../tests/pglite/harness.ts";
import { handleBook, type BookDeps } from "./handler.ts";
import { AccountError, type Account } from "../_shared/calAccounts.ts";
import { WriteError, type EventInput, type How } from "../_shared/calWrite.ts";
import { dayAt, instantOf, weekdayOf } from "../_shared/bookingDays.ts";
import { clientIp } from "../_shared/limits.ts";

// deno-lint-ignore no-explicit-any
type Any = any;
const HOUR = 3_600_000, DAY = 24 * HOUR;
/** tomorrow week at ten in London: far enough from now that nothing in here runs into the past */
const day = dayAt(Date.now() + 8 * DAY, "Europe/London"), ten = instantOf(day, 600, "Europe/London"), iso = (t: number) => new Date(t).toISOString();

describe.skipIf(!existsSync(pglitePath()))("booking a time", () => {
  let pg: Pg, ada = "", ben = "", conn = "", second = "", n = 0;
  interface Ev { ref: string; cal: string; start: number; end: number; e: EventInput; told: boolean; note?: string; gone?: boolean }
  let events: Ev[], other: { start: number; end: number }[], reads = 0, logs: string[], hits: Map<string, number>, asked: string[];
  let fail: { account?: Error; busy?: Error | "hidden"; create?: Error; change?: Error; remove?: Error; done?: number; lost?: number; video?: boolean }, writes = true, signedIn: string | null = null;
  const sql = async (q: string, ...p: unknown[]) => (await pg.query<Any>(q, p)).rows;
  const account = (id: string): Account => ({ connectionId: id, userId: ada, provider: "google", email: "ada@people.example", token: "secret-token", writes });
  const KEYS: Record<string, string[]> = {
    book_page: ["p_code"], book_taken: ["p_link", "p_from", "p_to", "p_except"], book_hold: ["p_link", "p_start", "p_end", "p_day_from", "p_day_to", "p_guest", "p_moves"],
    book_done: ["p_id", "p_ref", "p_join"], book_release: ["p_id"], book_see: ["p_secret", "p_id", "p_user"], book_cancel: ["p_id", "p_by", "p_reason"], book_trouble: ["p_link", "p_what"],
    book_mine: ["p_secret"], book_at: ["p_id", "p_was", "p_start", "p_end", "p_calendar"], book_due: ["p_link", "p_user"], book_photo: ["p_code", "p_booking"],
  };
  const deps = (): BookDeps => ({
    // (as PostgREST calls them: by name, as the service role)
    async rpc(fn, args) {
      if (fn === "book_done" && fail.done) { fail.done--; throw new Error("no answer"); }
      const keys = Object.keys(args);
      expect(KEYS[fn], fn).toEqual(expect.arrayContaining(keys));
      const said = await pg.transaction(async (t) => {
        await t.query("select set_config('role', 'service_role', true), set_config('request.jwt.claims', '{\"role\": \"service_role\"}', true)");
        return (await t.query<Any>(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join()}) as r`, keys.map((k) => (k === "p_guest" ? JSON.stringify(args[k]) : args[k])))).rows[0].r;
      });
      // (it was done, and the answer didn't come back)
      if (fn === "book_done" && fail.lost) { fail.lost--; throw new Error("connection lost"); }
      return said;
    },
    async hit(key, o) { const c = (hits.get(key) ?? 0) + 1; hits.set(key, c); return { allowed: c <= o.max, retryAfter: 60 }; },
    hash: async (v) => `h${v}`, token: () => String(++n).padStart(32, "t"), now: () => Date.now(), user: async () => signedIn, site: "https://www.kanbo.co.uk", home: "https://x.supabase.co",
    async account(user, id) { expect(user).toBe(ada); if (fail.account) throw fail.account; return account(id); },
    async busyTimes(a, who, from, to) {
      asked.push(`${a.connectionId === conn ? "first" : "second"}:${who.join()}`);
      if (fail.busy instanceof Error) throw fail.busy;
      const inside = (s: { start: number; end: number }) => s.end > Date.parse(from) && s.start < Date.parse(to);
      return who.map((id) => ({ id, shown: fail.busy !== "hidden", busy: a.connectionId === conn ? events.filter((e) => !e.gone && e.cal === id).filter(inside).map(({ start, end }) => ({ start, end })) : other.filter(inside) }));
    },
    async createEvent(_a, cal, e, how: How) { if (fail.create) throw fail.create; if (fail.video && e.meet) throw new WriteError("wrong", "no calls here"); if (e.people?.some((p) => p.email.startsWith("odd"))) throw new WriteError("wrong", "Google didn't accept that"); const w = e.when as { start: string; end: string }, ref = `ev${++n}`; events.push({ ref, cal, start: Date.parse(w.start), end: Date.parse(w.end), e, told: how.tell === true }); return { ref, start: w.start, end: w.end, allDay: false, ...(e.meet ? { join: { url: "https://meet.example/abc", name: "Google Meet" } } : {}) }; },
    async changeEvent(_a, cal, ref, patch, how) { if (!patch.when) reads++; if (fail.change) throw fail.change; const ev = events.find((x) => x.ref === ref && !x.gone && x.cal === cal); if (!ev) throw new WriteError("gone", "gone"); if (!patch.when) return { ref, start: iso(ev.start), end: iso(ev.end), allDay: false }; const w = patch.when as { start: string; end: string }; ev.start = Date.parse(w.start); ev.end = Date.parse(w.end); ev.told = how.tell === true; return { ref, start: w.start, end: w.end, allDay: false }; },
    async removeEvent(_a, _cal, ref, how) { if (fail.remove) throw fail.remove; const ev = events.find((x) => x.ref === ref && !x.gone); if (!ev) throw new WriteError("gone", "gone"); ev.gone = true; ev.note = how.note; },
    log: (w, c) => { logs.push(`${w} ${c ?? ""}`.trim()); },
  });
  const post = async (body: Any, ip = "203.0.113.7", d = deps()) => { const r = await handleBook({ method: "POST", query: new URLSearchParams(), body: typeof body === "string" ? body : JSON.stringify(body), ip }, d); return { status: r.status, ...(r.body as Any) }; };
  const get = async (q: Record<string, string>, ip = "203.0.113.7") => { const r = await handleBook({ method: "GET", query: new URLSearchParams(q), body: null, ip }, deps()); return { status: r.status, ...(r.body as Any) }; };
  const link = async (more: Record<string, unknown> = {}) => {
    const row: Record<string, unknown> = { title: "Say hello", zone: "Europe/London", hours: { [weekdayOf(day)]: [[540, 720]] }, connection_id: conn, calendar_id: "work", notice: 0, ...more }, keys = Object.keys(row);
    return (await asPerson<Any>(pg, ada, `insert into public.booking_links (${keys.join()}) values (${keys.map((_, i) => `$${i + 1}`).join()}) returning id::text as id, code`, keys.map((k) => (["hours", "offers", "busy"].includes(k) ? JSON.stringify(row[k]) : row[k]))))[0] as { id: string; code: string };
  };
  const ask = (code: string, more: Any = {}) => post({ action: "book", code, start: iso(ten), length: 30, name: "Gus Lee", email: `gus${++n}@people.example`, note: "Hello", zone: "Europe/Paris", ...more });
  const free = async (code: string) => (await get({ code, from: iso(ten - 10 * HOUR), to: iso(ten + 14 * HOUR), length: "30" })).times?.map((t: string) => (Date.parse(t) - ten) / (HOUR / 2));
  const trouble = async (id: string) => (await sql("select trouble as r from public.booking_links where id = $1", id))[0].r;
  const count = async () => (await sql("select count(*)::int as r from public.bookings"))[0].r;

  beforeAll(async () => { pg = await freshDatabase(migrationFiles()); }, 120_000);
  afterAll(async () => { await pg?.close(); });
  beforeEach(async () => {
    await sql("delete from auth.users");
    const person = async (e: string, first: string) => { const id = await makeUser(pg, e, first); await sql("update auth.users set email_confirmed_at = now() where id = $1", id); await sql("update public.profiles set approved = true, first_name = $2, last_name = 'Lee', avatar_url = 'https://pictures.example/a.png' where id = $1", id, first); return id; };
    ada = await person("ada@people.example", "Ada"); ben = await person("ben@people.example", "Ben");
    const calendar = async (e: string) => (await sql("insert into public.calendar_connections (user_id, provider, account_email, access_token) values ($1, 'google', $2, 'x') returning id::text as r", ada, e))[0].r;
    conn = await calendar("ada@people.example"); second = await calendar("ada@gantry.example");
    events = []; other = []; logs = []; hits = new Map(); asked = []; fail = {}; writes = true; signedIn = null; reads = 0;
  });
  const everyDay = (s: [number, number][]) => Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => [d, s]));
  const later = () => sql("update public.bookings set touched_at = now() - interval '1 hour', created_at = now() - interval '1 hour', checked_at = null");
  const rows = (what: string) => sql(`select ${what} from public.bookings order by created_at, starts_at`);

  describe("the page", () => {
    it("says whose it is and what's free, and nothing else about them", async () => {
      const l = await link({ note: "A quick word.", question: "Which shop?" });
      events.push({ ref: "private", cal: "work", start: ten, end: ten + HOUR, e: { title: "Dentist" } as Any, told: false });
      const r = await get({ code: l.code.toUpperCase(), from: iso(ten - 10 * HOUR), to: iso(ten + 14 * HOUR) });
      expect(r).toMatchObject({ status: 200, length: 30, page: { title: "Say hello", note: "A quick word.", zone: "Europe/London", owner: { name: "Ada", photo: "https://pictures.example/a.png" }, question: "Which shop?", questionMust: false } });
      expect(r.times.map((t: string) => (Date.parse(t) - ten) / (HOUR / 2))).toEqual([-2, -1, 2, 3]);
      const said = JSON.stringify(r);
      for (const x of ["Dentist", "private", "ada@people", "Lee", ada, conn, l.id, "540", "secret"]) expect(said).not.toContain(x);
    });
    it("without the days it asks no calendar at all, and nor for days it can't offer", async () => {
      const l = await link({ ahead: 3 });
      expect((await get({ code: l.code })).page.title).toBe("Say hello");
      expect((await get({ code: l.code, from: iso(ten), to: iso(ten + DAY) })).times).toEqual([]);
      expect((await get({ code: l.code, from: "x", to: "y" })).times).toEqual([]);
      expect(asked).toEqual([]);
    });
    it("looks at every calendar that counts, and always at the one it goes in", async () => {
      const l = await link({ busy: [{ connection: conn, calendar: "home" }, { connection: second, calendar: "primary" }] });
      other = [{ start: ten, end: ten + HOUR }];
      expect(await free(l.code)).toEqual([-2, -1, 2, 3]);
      expect(asked.sort()).toEqual(["first:work,home", "second:primary"]);
    });
    it("one sentence for a wrong address, one that's off, over, or used", async () => {
      expect(await get({ code: "nothing-here" })).toMatchObject({ status: 404, reason: "not_found" });
      expect(await get({ code: "../etc" })).toMatchObject({ status: 404, reason: "not_found" });
      expect(await get({ code: (await link({ is_on: false })).code })).toMatchObject({ status: 410, reason: "off", error: "No times can be booked here right now. Ask whoever sent you the link for another one." });
      expect(await get({ code: (await link({ until: dayAt(Date.now() - 2 * DAY, "UTC") })).code })).toMatchObject({ reason: "ended" });
      const o = await link({ one_use: true });
      expect((await ask(o.code)).status).toBe(200);
      expect(await get({ code: o.code })).toMatchObject({ status: 410, reason: "used" });
    });
    it("a calendar that can't be read is never taken for a free one, and its owner is told why", async () => {
      const l = await link();
      fail.busy = "hidden"; expect(await get({ code: l.code, from: iso(ten), to: iso(ten + DAY) })).toMatchObject({ status: 410, reason: "off" }); expect(await trouble(l.id)).toBe("calendar");
      expect(await ask(l.code)).toMatchObject({ reason: "off" });
      fail = { account: new AccountError("reconnect", "x") }; await free(l.code); expect(await trouble(l.id)).toBe("reconnect");
      // (only for a moment: nobody has to do anything)
      fail = {}; await free(l.code); expect(await trouble(l.id)).toBeNull();
      fail = { busy: new Error("timeout") }; expect(await get({ code: l.code, from: iso(ten), to: iso(ten + DAY) })).toMatchObject({ status: 503, reason: "unavailable" }); expect(await trouble(l.id)).toBeNull();
      fail = {}; writes = false; expect(await free(l.code)).toBeUndefined(); expect(await trouble(l.id)).toBe("writing");
    });
    it("answers a ping, and nothing it doesn't know", async () => {
      expect(await get({ ping: "" })).toEqual({ status: 200, ok: true });
      for (const b of ["", "x", "[]", "null", {}, { action: "steal" }]) expect(await post(b)).toMatchObject({ status: 400, reason: "invalid" });
      expect((await handleBook({ method: "DELETE", query: new URLSearchParams(), body: null, ip: "" }, deps())).status).toBe(405);
    });
  });

  describe("booking", () => {
    it("puts it in the owner's calendar, with the guest invited, and a link of their own", async () => {
      const l = await link({ note: "See you.", place_kind: "place", place: "1 High Street" }), r = await ask(l.code, { email: " Gus@People.example " });
      expect(r).toMatchObject({ status: 200, booked: { title: "Say hello", start: iso(ten), end: iso(ten + HOUR / 2), state: "booked", name: "Gus Lee", place: "1 High Street", placeKind: "place", owner: { name: "Ada" } } });
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({ cal: "work", start: ten, told: true, e: { title: "Say hello: Gus Lee", location: "1 High Street", people: [{ email: "Gus@People.example", name: "Gus Lee" }], when: { tz: "Europe/London" } } });
      expect(events[0].e.description).toBe(`See you.\n\nFrom Gus Lee:\nHello\n\nNeed another time, or can’t make it?\nhttps://www.kanbo.co.uk/booking/${r.token}`);
      expect(events[0].e).not.toHaveProperty("meet");
      expect(await free(l.code)).toEqual([-2, -1, 1, 2, 3]);
      expect(await asPerson<Any>(pg, ada, "select guest_name, guest_email, guest_zone, note, state, title from public.bookings")).toEqual([{ guest_name: "Gus Lee", guest_email: "gus@people.example", guest_zone: "Europe/Paris", note: "Hello", state: "booked", title: "Say hello" }]);
      // (its secret is kept as a hash only)
      expect((await sql("select secret from public.bookings"))[0].secret).toBe(`h${r.token}`);
    });
    it("with a video call when the link says so", async () => {
      const r = await ask((await link({ place_kind: "video" })).code);
      expect(events[0].e.meet).toBe(true);
      expect(r.booked).toMatchObject({ placeKind: "video", join: "https://meet.example/abc" });
    });
    it("two at the same moment: one gets it, one is told, one event", async () => {
      const l = await link(), m = await link();
      const all = await Promise.all([ask(l.code), ask(l.code), ask(m.code)]);
      expect(all.map((x) => x.status).sort()).toEqual([200, 409, 409]);
      expect(all.find((x) => x.status === 409)).toMatchObject({ reason: "taken", error: "Somebody else has just taken that time. Choose another one." });
      expect(events).toHaveLength(1); expect(await count()).toBe(1);
    });
    it("only a time that's on offer, free at that moment, of a length there is", async () => {
      const l = await link();
      for (const more of [{ start: iso(ten + 5 * 60_000) }, { start: iso(ten + 5 * HOUR) }, { start: iso(ten - 8 * DAY - 2 * HOUR) }, { start: "x" }, { length: 60 }, { length: "x" }, { start: iso(ten + 1.5 * HOUR + 15 * 60_000) }]) expect(await ask(l.code, more), JSON.stringify(more)).toMatchObject({ status: 409, reason: "taken" });
      other = []; events.push({ ref: "new", cal: "work", start: ten, end: ten + HOUR, e: {} as Any, told: false });
      expect(await ask(l.code)).toMatchObject({ reason: "taken" });
      expect(await count()).toBe(0);
    });
    it("says what's wrong with each field, before anybody's calendar is asked", async () => {
      const l = await link({ question: "Which shop?", question_must: true });
      expect(await ask(l.code, { name: "", email: "x", answer: " " })).toMatchObject({ status: 400, reason: "invalid", fields: { name: "Write your name.", email: "That doesn’t look like an email address.", answer: "This needs an answer." } });
      expect(asked).toEqual([]);
    });
    it("a robot that fills in everything books nothing", async () => {
      expect((await ask((await link()).code, { website: "https://x.example" })).status).toBe(503);
      expect([events.length, await count()]).toEqual([0, 0]);
    });
    it("when the event can't be made, the time is free again and nobody is told they're booked", async () => {
      const l = await link();
      fail.create = new WriteError("unavailable", "x"); expect(await ask(l.code)).toMatchObject({ status: 503, reason: "unavailable" }); expect(await count()).toBe(0); expect(await trouble(l.id)).toBeNull();
      fail.create = new WriteError("no", "x"); expect(await ask(l.code)).toMatchObject({ status: 410, reason: "off" }); expect(await trouble(l.id)).toBe("writing");
      fail = {}; expect((await ask(l.code)).status).toBe(200);
    });
    it("when it can't be written down it's tried twice, then the event is taken back", async () => {
      const l = await link();
      fail.done = 1; expect((await ask(l.code)).status).toBe(200);
      events = []; await sql("delete from public.bookings");
      fail.done = 2; expect((await ask(l.code)).status).toBe(503);
      expect([events[0].gone, await count()]).toEqual([true, 0]);
    });
    it("so many from one network, and for one address", async () => {
      const l = await link({ hours: Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => [d, [[0, 1440]]])), ahead: 60 });
      for (let i = 0; i < 3; i++) expect((await ask(l.code, { email: "one@people.example", start: iso(ten + i * HOUR) })).status).toBe(200);
      expect(await ask(l.code, { email: "one@people.example", start: iso(ten + 4 * HOUR) })).toMatchObject({ status: 429, reason: "many" });
      for (let i = 5; i < 11; i++) expect((await ask(l.code, { start: iso(ten + i * HOUR) })).status).toBe(200);
      expect(await ask(l.code, { start: iso(ten + 12 * HOUR) })).toMatchObject({ status: 429, reason: "rate_limited", retryAfter: 60 });
      expect([...hits.keys()].every((k) => k.startsWith("kanbo:book:"))).toBe(true);
    });
  });

  describe("their own link", () => {
    const made = async (more: Any = {}) => { const l = await link(more), r = await ask(l.code); return { l, token: r.token as string }; };
    it("shows the booking and where it could go: its own time and what touches it too", async () => {
      const { token } = await made();
      const r = await post({ action: "see", token, from: iso(ten - 10 * HOUR), to: iso(ten + 14 * HOUR) });
      expect(r).toMatchObject({ status: 200, booked: { title: "Say hello", state: "booked" }, page: { lengths: [30] } });
      expect(r.times.map((t: string) => (Date.parse(t) - ten) / (HOUR / 2))).toEqual([-2, -1, 0, 1, 2, 3]);
      for (const x of ["gus", "h" + token, conn]) expect(JSON.stringify(r)).not.toContain(x);
      for (const t of ["x".repeat(32), "", null, "' or 1=1"]) expect(await post({ action: "see", token: t })).toMatchObject({ status: 404, reason: "not_found" });
    });
    it("moves it, tells them, and gives the old time back", async () => {
      const { l, token } = await made();
      expect(await post({ action: "move", token, start: iso(ten + HOUR), zone: "UTC" })).toMatchObject({ status: 200, booked: { start: iso(ten + HOUR) } });
      expect(events).toHaveLength(1); expect(events[0]).toMatchObject({ start: ten + HOUR, end: ten + 1.5 * HOUR, told: true });
      expect(await free(l.code)).toEqual([-2, -1, 0, 1, 3]);
      expect(await post({ action: "move", token, start: iso(ten + 9 * HOUR) })).toMatchObject({ status: 409, reason: "taken" });
      expect(await post({ action: "move", token, start: iso(ten + HOUR) })).toMatchObject({ status: 200 });   // (where it is)
      expect((await sql("select moved from public.bookings"))[0].moved).toBe(1);
    });
    it("a move that fails leaves everything where it was", async () => {
      const { l, token } = await made();
      fail.change = new WriteError("unavailable", "x");
      expect(await post({ action: "move", token, start: iso(ten + HOUR) })).toMatchObject({ status: 503 });
      fail = {};
      expect(await count()).toBe(1); expect(await free(l.code)).toEqual([-2, -1, 1, 2, 3]);
      expect((await post({ action: "see", token })).booked.start).toBe(iso(ten));
    });
    it("cancels it with a reason, once, and the time is free", async () => {
      const { l, token } = await made();
      expect(await post({ action: "cancel", token, reason: "Ill, see https://x.example/y" })).toMatchObject({ status: 200, booked: { state: "cancelled", cancelledBy: "guest" } });
      expect(events[0]).toMatchObject({ gone: true, note: "Ill, see (link)" });
      expect(await post({ action: "cancel", token })).toMatchObject({ status: 200, booked: { state: "cancelled" } });
      expect(await post({ action: "move", token, start: iso(ten + HOUR) })).toMatchObject({ status: 409, reason: "cancelled" });
      expect(await post({ action: "see", token })).toMatchObject({ page: null });
      expect(await free(l.code)).toEqual([-2, -1, 0, 1, 2, 3]);
    });
    it("one its owner deleted in the calendar is cancelled, whoever finds out", async () => {
      const a = await made(); events[0].gone = true;
      expect(await post({ action: "move", token: a.token, start: iso(ten + HOUR) })).toMatchObject({ status: 409, reason: "cancelled" });
      expect((await sql("select state, cancelled_by from public.bookings"))).toEqual([{ state: "cancelled", cancelled_by: "owner" }]);
      const b = await made(); events[1].gone = true;
      expect(await post({ action: "cancel", token: b.token })).toMatchObject({ status: 200 });
    });
    it("isn't cancelled here while the calendar can't be reached", async () => {
      const { token } = await made();
      for (const e of [new AccountError("gone", "x"), new AccountError("unavailable", "x")]) { fail = { account: e }; expect(await post({ action: "cancel", token })).toMatchObject({ status: 503 }); }
      fail = { remove: new WriteError("unavailable", "x") }; expect(await post({ action: "cancel", token })).toMatchObject({ status: 503 });
      expect((await sql("select state from public.bookings"))[0].state).toBe("booked");
      await sql("delete from public.calendar_connections where id = $1", conn);
      expect((await post({ action: "cancel", token })).error).toMatch(/isn’t connected to Kanbo any more/);
    });
    it("not once it has begun; and with its link off or gone it can be cancelled but not moved", async () => {
      const { l, token } = await made();
      await asPerson(pg, ada, "update public.booking_links set is_on = false where id = $1", [l.id]);
      expect(await post({ action: "see", token })).toMatchObject({ booked: { state: "booked" }, page: null });
      expect(await post({ action: "move", token, start: iso(ten + HOUR) })).toMatchObject({ status: 410, reason: "off" });
      events[0].start = Date.now() - 5 * 60_000;
      for (const action of ["move", "cancel"]) expect(await post({ action, token, start: iso(ten + HOUR) })).toMatchObject({ status: 409, reason: "over" });
    });
  });

  describe("the owner", () => {
    it("cancels one of their own, signed in; nobody else's, and not signed out", async () => {
      await ask((await link()).code); const id = (await sql("select id::text as id from public.bookings"))[0].id;
      expect(await post({ action: "drop", id })).toMatchObject({ status: 404, error: "Sign in again, then try once more." });
      signedIn = ben; expect(await post({ action: "drop", id })).toMatchObject({ status: 404, reason: "not_found" });
      signedIn = ada; expect(await post({ action: "drop", id, reason: "Away" })).toEqual({ status: 200, ok: true });
      expect(events[0]).toMatchObject({ gone: true, note: "Away" });
      expect((await sql("select cancelled_by from public.bookings"))[0].cancelled_by).toBe("owner");
      await sql("update public.bookings set secret = $1", await deps().hash("a".repeat(32)));
      expect((await post({ action: "see", token: "a".repeat(32) })).booked).toMatchObject({ state: "cancelled", cancelledBy: "owner", reason: "Away" });
      expect(await post({ action: "drop", id: "x" })).toMatchObject({ status: 404 });
    });
  });

  describe("when something is lost on the way", () => {
    const key = "k".repeat(32);
    it("a booking that was written down stays, when only the answer about it was lost; a move too", async () => {
      const l = await link({ one_use: true }); fail.lost = 1;
      const b = await ask(l.code); expect(b.status).toBe(200); expect(events[0].gone).toBeUndefined();
      fail.lost = 1; expect(await post({ action: "move", token: b.token, start: iso(ten + HOUR) })).toMatchObject({ status: 200 });
      expect(events[0].start).toBe(ten + HOUR); expect((await rows("starts_at, moved"))[0]).toEqual({ starts_at: new Date(ten + HOUR), moved: 1 });
    });
    it("…and when nothing comes back at all, neither is there: not the event, not the booking, not the line in the Inbox", async () => {
      const l = await link({ one_use: true }); fail.lost = 2;
      expect((await ask(l.code)).status).toBe(503);
      expect([events[0].gone, await count(), (await sql("select 1 from public.activity where kind = 'booking'")).length]).toEqual([true, 0, 0]);
      const b = await ask(l.code); fail.lost = 2;
      expect((await post({ action: "move", token: b.token, start: iso(ten + HOUR) })).status).toBe(503);
      expect([events[1].start, (await rows("starts_at"))[0].starts_at.getTime()]).toEqual([ten, ten]);
    });
    it("asked again with the same key it's the same booking, also at another time; while the first is at work it says so", async () => {
      const l = await link({ lengths: [30] }), d = deps(), make = d.createEvent; let go = () => {}, begun = () => {};
      const waits = new Promise<void>((r) => { go = r; }), there = new Promise<void>((r) => { begun = r; });
      d.createEvent = async (...a) => { begun(); await waits; return make(...a); };
      const body = { action: "book", code: l.code, start: iso(ten), length: 30, name: "Gus Lee", email: "gus@people.example", key }, first = post(body, "203.0.113.7", d); await there;
      expect(await post(body)).toMatchObject({ status: 409, reason: "busy", error: expect.stringMatching(/still being made/) });
      go(); expect(await first).toMatchObject({ status: 200, token: key });
      for (const more of [{}, { start: iso(ten + HOUR), email: "other@people.example" }]) expect(await post({ ...body, ...more })).toMatchObject({ status: 200, token: key, email: "gus@people.example", booked: { start: iso(ten), state: "booked" } });
      expect([events.length, await count()]).toEqual([1, 1]);
      // (a key that's no key is none: the server makes one)
      expect((await post({ ...body, key: "short", start: iso(ten + HOUR) })).token).toMatch(/^t+\d+$/);
    });
    it("…also when the second is asked while the first is still looking at the calendar; and a move that's asked for twice is one", async () => {
      const l = await link({ one_use: true }), d = deps(), look = d.busyTimes, make = d.createEvent, body = { action: "book", code: l.code, start: iso(ten), length: 30, name: "Gus Lee", email: "gus@people.example", key }; let go = () => {}, there = () => {}; const waits = new Promise<void>((r) => { go = r; }), late = new Promise<void>((r) => { there = r; });
      const slowly = deps(); d.createEvent = async (...a) => { there(); await waits; return make(...a); };
      let first: Promise<Any> | null = null; slowly.busyTimes = async (...a) => { first ??= post(body, "203.0.113.7", d); await late; return look(...a); };
      const ask_ = slowly.rpc; slowly.rpc = async (fn, a) => { if (fn === "book_taken") await late; return ask_(fn, a); };
      expect(await post(body, "203.0.113.8", slowly)).toMatchObject({ status: 409, reason: "busy" }); go(); expect((await first!).status).toBe(200);
      const two = await Promise.all([1, 2].map(() => post({ action: "move", token: key, start: iso(ten + HOUR) }))); expect(two.map((x) => x.status).sort()).toEqual([200, 409]); expect(two.find((x) => x.status === 409)?.reason).toBe("busy");
      expect(await post({ action: "move", token: key, start: iso(ten + HOUR) })).toMatchObject({ status: 200, booked: { start: iso(ten + HOUR) } }); expect((await rows("moved"))[0].moved).toBe(1);
    });
    it("two at the same moment with one key are one booking", async () => {
      const l = await link(), all = await Promise.all([0, 30].map((m) => ask(l.code, { key, start: iso(ten + m * 60_000) })));
      expect(all.map((x) => x.status).sort()).toEqual([200, 409]); expect(all.find((x) => x.status === 409)?.reason).toBe("busy"); expect(events).toHaveLength(1);
    });
  });

  it("a link for one booking isn't booked twice by two people who choose different times at the same moment", async () => {
    const l = await link({ one_use: true }), all = await Promise.all([ask(l.code), ask(l.code, { start: iso(ten + HOUR) })]);
    expect(all.map((x) => x.status).sort()).toEqual([200, 410]); expect(all.find((x) => x.status === 410)?.reason).toBe("used"); expect(events).toHaveLength(1);
  });

  describe("what the owner does in their own calendar", () => {
    const long = { lengths: [60], hours: { [weekdayOf(day)]: [[540, 1020]] as [number, number][] } };
    const times = (r: Any) => r.times.map((t: string) => (Date.parse(t) - ten) / (HOUR / 2));
    const day24 = { from: iso(ten - 10 * HOUR), to: iso(ten + 14 * HOUR) };
    it("an event they moved is where they moved it to, for the guest and in Kanbo; what they put in its place isn't booked over", async () => {
      const l = await link(long), b = await ask(l.code, { length: 60 }); await later();
      events[0].start = ten + 4 * HOUR; events[0].end = ten + 5 * HOUR; events.push({ ref: "dentist", cal: "work", start: ten, end: ten + HOUR, e: {} as Any, told: false });
      expect((await post({ action: "move", token: b.token, start: iso(ten + HOUR / 2) }))).toMatchObject({ status: 409, reason: "taken" });
      const s = await post({ action: "see", token: b.token, ...day24 });
      expect(s.booked).toMatchObject({ start: iso(ten + 4 * HOUR), end: iso(ten + 5 * HOUR), state: "booked" }); expect((await rows("starts_at"))[0].starts_at.getTime()).toBe(ten + 4 * HOUR);
      expect(times(s)).toEqual([-2, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
      expect(await post({ action: "move", token: b.token, start: iso(ten + HOUR) })).toMatchObject({ status: 200 }); expect(events[0].start).toBe(ten + HOUR);
    });
    it("its time is free for the one who moves it in the calendar it's in, and in no other", async () => {
      const l = await link({ ...long, busy: [{ connection: second, calendar: "primary" }, { connection: conn, calendar: "home" }] }), b = await ask(l.code, { length: 60 }); other = [{ start: ten, end: ten + HOUR }];
      const free = async () => times(await post({ action: "see", token: b.token, ...day24 })), without = [-2, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
      expect(await free()).toEqual(without); other = []; expect(await free()).toEqual([-2, -1, 0, 1, ...without.slice(1)]);
      events.push({ ref: "school", cal: "home", start: ten, end: ten + HOUR, e: {} as Any, told: false }); expect(await free()).toEqual(without);
    });
    it("one they deleted is cancelled: the guest sees it, a link for one is open again, and a day isn't full", async () => {
      const l = await link({ one_use: true }), b = await ask(l.code); expect((await get({ code: l.code })).reason).toBe("used"); await later(); events[0].gone = true;
      expect((await get({ code: l.code })).page.title).toBe("Say hello");
      expect(await post({ action: "see", token: b.token })).toMatchObject({ booked: { state: "cancelled", cancelledBy: "owner" }, page: null });
      const m = await link({ day_max: 1 }); await ask(m.code); expect(await free(m.code)).toEqual([]); await later(); events[1].gone = true;
      expect(await free(m.code)).toEqual([-2, -1, 0, 1, 2, 3]);
    });
    it("a full day is looked up once in ten minutes, not with every visitor", async () => {
      const l = await link({ day_max: 1 }); await ask(l.code); await later(); reads = 0;
      for (let i = 0; i < 4; i++) expect(await free(l.code)).toEqual([]);
      expect(reads).toBe(1);
    });
    it("nothing is called off because a calendar can't be seen, or doesn't answer", async () => {
      const b = await ask((await link()).code); events[0].gone = true;
      for (const f of [{ busy: "hidden" as const }, { change: new WriteError("unavailable", "x") }, { account: new AccountError("gone", "x") }]) { fail = f; expect((await post({ action: "see", token: b.token })).booked.state).toBe("booked"); await later(); }
    });
    it("one they put in another of their calendars is found there, and can still be moved and cancelled", async () => {
      const l = await link({ busy: [{ connection: conn, calendar: "home" }] }), b = await ask(l.code); events[0].cal = "home"; await later();
      expect(await post({ action: "move", token: b.token, start: iso(ten + HOUR) })).toMatchObject({ status: 200 }); expect(events[0]).toMatchObject({ cal: "home", start: ten + HOUR });
      expect(await post({ action: "cancel", token: b.token })).toMatchObject({ status: 200 }); expect(events[0].gone).toBe(true);
    });
    it("a whole day is that day in the link's zone", async () => {
      const b = await ask((await link({ zone: "Europe/Paris" })).code), d = deps(); d.changeEvent = async (_a, _c, ref) => ({ ref, start: day, end: dayAt(ten + DAY, "Europe/London"), allDay: true });
      expect((await post({ action: "see", token: b.token }, "203.0.113.7", d)).booked).toMatchObject({ start: iso(ten - 11 * HOUR), end: iso(ten + 13 * HOUR) });
    });
    it("their own list is put right when they look at it: theirs alone, and signed in", async () => {
      const l = await link(); await ask(l.code); await ask(l.code, { start: iso(ten + HOUR) }); await later(); events[0].gone = true; events[1].start += HOUR / 2; events[1].end += HOUR / 2;
      expect((await post({ action: "check" })).status).toBe(404); signedIn = ben; expect(await post({ action: "check" })).toEqual({ status: 200, ok: true, changed: 0 });
      signedIn = ada; expect(await post({ action: "check" })).toEqual({ status: 200, ok: true, changed: 2 }); expect(await post({ action: "check" })).toEqual({ status: 200, ok: true, changed: 0 });
      expect((await rows("state, starts_at")).sort((a, b) => a.starts_at - b.starts_at)).toEqual([{ state: "cancelled", starts_at: new Date(ten) }, { state: "booked", starts_at: new Date(ten + 1.5 * HOUR) }]);
    });
  });

  describe("somebody who means harm", () => {
    it("can't have an address sent more than a few emails a day, however it's done; whoever is booked can always cancel", async () => {
      const l = await link({ hours: everyDay([[0, 1440]]) }); let mails = 0; const d = deps(), c = d.createEvent, m = d.changeEvent, x = d.removeEvent;
      d.createEvent = (...a) => { mails++; return c(...a); }; d.changeEvent = (...a) => { if (a[3].when) mails++; return m(...a); }; d.removeEvent = (...a) => { mails++; return x(...a); };
      let said: Any;
      for (let i = 0; i < 5; i++) {
        const b = await post({ action: "book", code: l.code, start: iso(ten + i * DAY), length: 30, name: "Pay now", email: "victim@people.example" }, `203.0.113.${i}`, d); if (b.status !== 200) { expect(b.reason).toBe("many"); continue; }
        for (let k = 1; k < 6; k++) { const r = await post({ action: "move", token: b.token, start: iso(ten + i * DAY + k * HOUR) }, `203.0.113.${i}`, d); if (r.status !== 200 && i === 0) said ??= r; }
        expect((await post({ action: "cancel", token: b.token }, `203.0.113.${i}`, d)).status).toBe(200);
      }
      expect(mails).toBeLessThanOrEqual(9); expect(said).toMatchObject({ status: 429, reason: "many", error: expect.stringMatching(/moved three times/) });
      expect((await ask(l.code, { start: iso(ten + 9 * DAY) })).status).toBe(200);   // (nobody else is stopped)
    });
    it("with one IPv6 line is one network, and with a whole block of them not much more", async () => {
      const l = await link({ hours: everyDay([[0, 1440]]) }), from = async (ip: (i: number) => string, n: number) => { let ok = 0; for (let i = 0; i < n; i++) if ((await post({ action: "book", code: l.code, start: iso(ten + (i + n) * HOUR), length: 30, name: "Prize", email: `s${n}-${i}@people.example` }, clientIp(new Headers({ "cf-connecting-ip": ip(i) })))).status === 200) ok++; return ok; };
      expect(await from((i) => `2001:db8:1:1::${(i + 1).toString(16)}`, 14)).toBe(10);
      expect((await post({ action: "book", code: l.code, start: iso(ten), length: 30, name: "Gus", email: "gus@people.example" }, "2001:db8:1:2:0:0:0:1")).status).toBe(200);
      for (let i = 0; i < 1300; i++) hits.set("x", 0);
      for (let i = 0; i < 1210; i++) await get({ code: "nobody-here" }, `2001:db8:7:${i.toString(16)}::1`);
      expect(await get({ code: l.code }, "2001:db8:7:ffff::1")).toMatchObject({ status: 429, reason: "rate_limited" }); expect((await get({ code: l.code }, "2001:db8:8::1")).status).toBe(200);
    });
    it("gets no account id from the picture, which comes by the link instead; one from somewhere else is as it is", async () => {
      const url = `https://x.supabase.co/storage/v1/object/public/avatars/${ada}/avatar-1.png`; await sql("update public.profiles set avatar_url = $1 where id = $2", url, ada);
      const l = await link(), b = await ask(l.code), page = await get({ code: l.code }), own = await post({ action: "see", token: b.token });
      for (const r of [b, page, own]) { expect(JSON.stringify(r)).not.toContain(ada); expect(JSON.stringify(r)).not.toContain(`photo=${b.token}`); }
      expect(page.page.owner.photo).toBe(`https://x.supabase.co/functions/v1/book?photo=${l.code}`);
      const picture = async (u: string) => (await handleBook({ method: "GET", query: new URL(u).searchParams, body: null, ip: "203.0.113.7" }, deps())) as Any;
      expect((await picture(page.page.owner.photo)).picture).toBe(url); expect((await picture(own.booked.owner.photo)).picture).toBe(url); expect(own.page.owner.photo).toBe(own.booked.owner.photo);
      for (const u of ["https://x/?photo=nobody-here", "https://x/?photo=", "https://x/?photo_of=x", `https://x/?photo_of=${ada}`]) expect((await picture(u)).status).toBe(404);
      // (never anything but a picture of Kanbo's own: this function fetches nothing else)
      await sql("update public.profiles set avatar_url = 'https://pictures.example/a.png' where id = $1", ada); expect((await picture(`https://x/?photo=${l.code}`)).status).toBe(404);
      await sql("update public.profiles set avatar_url = $1 where id = $2", `https://elsewhere.example/${ada}.png`, ada); expect((await get({ code: l.code })).page.owner.photo).toBeNull();
    });
    it("a time that can't be one of its own is taken, and no calendar is asked about it", async () => {
      const l = await link(), b = await ask(l.code); asked = [];
      for (const start of ["9999-12-31T23:00:00Z", "+275760-09-13T00:00:00.000Z", "1970-01-01T00:00:00Z", iso(ten + 400 * DAY), "x"]) {
        expect(await ask(l.code, { start }), start).toMatchObject({ status: 409, reason: "taken" }); expect(await post({ action: "move", token: b.token, start }), start).toMatchObject({ status: 409, reason: "taken" });
      }
      expect(asked).toEqual([]);
    });
    it("a zone that is none changes nothing", async () => {
      const b = await ask((await link()).code); for (const zone of ["\u0000", "<b>", "x".repeat(64)]) expect((await post({ action: "move", token: b.token, start: iso(ten + HOUR), zone })).status).toBe(200);
      expect((await rows("guest_zone"))[0].guest_zone).toBe("Europe/Paris");
    });
  });

  describe("when the calendar won't have the event", () => {
    it("because it can't make a video call: the page closes, its owner is told which it is, and saving the link opens it", async () => {
      const l = await link({ place_kind: "video" }); fail.video = true;
      expect(await ask(l.code)).toMatchObject({ status: 410, reason: "off" }); expect([await trouble(l.id), await count(), events.filter((e) => !e.gone).length]).toEqual(["call", 0, 0]);
      expect((await get({ code: l.code })).reason).toBe("off"); fail = {};
      await asPerson(pg, ada, "update public.booking_links set place_kind = 'none' where id = $1", [l.id]); expect(await trouble(l.id)).toBeNull(); expect((await ask(l.code)).status).toBe(200);
    });
    it("because of the guest's address: they're told at the field, and nobody can close a link that way", async () => {
      const l = await link({ place_kind: "video" }), r = await ask(l.code, { email: "odd@people.example" });
      expect(r).toMatchObject({ status: 400, reason: "invalid", fields: { email: expect.stringMatching(/didn’t take this address/) } });
      expect([await trouble(l.id), events.filter((e) => !e.gone).length, events.some((e) => e.told)]).toEqual([null, 0, false]); expect((await ask(l.code)).status).toBe(200);
    });
  });
  it("any hour of the day and a length that doesn't divide it: what's offered can be booked", async () => {
    const l = await link({ hours: everyDay([[0, 1440]]), lengths: [25] }), all = (await get({ code: l.code, from: iso(ten - 6 * DAY), to: iso(ten + 20 * DAY), length: "25" })).times;
    for (const start of [all[7], all[200], all[901]]) expect((await ask(l.code, { start, length: 25 })).status).toBe(200);
  });

  it("nothing of anybody is in what's logged", async () => {
    const l = await link(); fail.create = new WriteError("unavailable", "gus@people.example"); await ask(l.code, { name: "Gus Lee", note: "Private" });
    fail = { account: new AccountError("reconnect", "ada@people.example") }; await ask(l.code);
    fail = { busy: new Error("secret-token") }; await ask(l.code);
    expect(logs.length).toBeGreaterThan(2);
    for (const x of ["Gus", "gus", "Private", "people", "secret", l.code]) expect(logs.join(" ")).not.toContain(x);
  });
});
