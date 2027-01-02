// @vitest-environment node
// The book function from end to end: the real handler on the real database files (PGlite), with a pretend Google that keeps
// its events. What a visitor is told, two people at once, moving, cancelling, and everything that can go wrong in between.
import { existsSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { asPerson, freshDatabase, makeUser, migrationFiles, pglitePath, type Pg } from "../../tests/pglite/harness.ts";
import { handleBook, type BookDeps } from "./handler.ts";
import { AccountError, type Account } from "../_shared/calAccounts.ts";
import { WriteError, type EventInput, type How } from "../_shared/calWrite.ts";
import type { Found } from "../_shared/calFind.ts";
import { dayAt, instantOf, weekdayOf } from "../_shared/bookingDays.ts";
import { clientIp } from "../_shared/limits.ts";

// deno-lint-ignore no-explicit-any
type Any = any;
const HOUR = 3_600_000, DAY = 24 * HOUR;
/** tomorrow week at ten in London: far enough from now that nothing in here runs into the past */
const day = dayAt(Date.now() + 8 * DAY, "Europe/London"), ten = instantOf(day, 600, "Europe/London"), iso = (t: number) => new Date(t).toISOString();

describe.skipIf(!existsSync(pglitePath()))("booking a time", () => {
  let pg: Pg, ada = "", ben = "", conn = "", second = "", n = 0;
  interface Ev { ref: string; cal: string; start: number; end: number; e: EventInput; told: boolean; note?: string; gone?: boolean; v?: number; by?: string[]; repeats?: { first: number; gone?: boolean; lost?: boolean; later?: boolean } }
  let events: Ev[], mails = 0, other: { start: number; end: number }[], reads = 0, logs: string[], hits: Map<string, number>, asked: string[];
  let fail: { account?: Error; busy?: Error | "hidden"; create?: Error; change?: Error; remove?: Error; done?: number; lost?: number; video?: boolean; look?: Error; moved?: Error; made?: Error; nowhere?: boolean; after?: Error; db?: { fn: string; done: boolean } }, writes = true, signedIn: string | null = null;
  const sql = async (q: string, ...p: unknown[]) => (await pg.query<Any>(q, p)).rows;
  const account = (id: string): Account => ({ connectionId: id, userId: ada, provider: "google", email: "ada@people.example", token: "secret-token", writes });
  const KEYS: Record<string, string[]> = {
    book_page: ["p_code"], book_taken: ["p_link", "p_from", "p_to", "p_except"], book_hold: ["p_link", "p_start", "p_end", "p_day_from", "p_day_to", "p_guest", "p_moves"],
    book_done: ["p_id", "p_ref", "p_join"], book_release: ["p_id", "p_held"], book_unsure: ["p_id"], book_holds: ["p_link", "p_user", "p_secret", "p_booking"], book_stays: ["p_id", "p_what", "p_going"], book_see: ["p_secret", "p_id", "p_user"], book_cancel: ["p_id", "p_ref"], book_trouble: ["p_link", "p_what", "p_missing"],
    book_mine: ["p_secret"], book_at: ["p_id", "p_was", "p_start", "p_end", "p_calendar", "p_unseen", "p_nowhere", "p_ref", "p_series", "p_day"], book_go: ["p_id", "p_was"], book_keep: ["p_id", "p_by", "p_there"], book_leave: ["p_id", "p_was", "p_by", "p_why"], book_due: ["p_link", "p_user"], book_photo: ["p_code", "p_booking"],
  };
  /** what's changed has to be as it was when it was looked at */
  const same = (ev: Ev, how: How) => { if (how.etag && how.etag !== `v${ev.v ?? 0}`) throw new WriteError("changed", "changed"); };
  /** its owner makes it repeat */
  const repeat = (ev: Ev) => { ev.repeats = { first: ev.start }; ev.v = (ev.v ?? 0) + 1; };
  const deps = (): BookDeps => ({
    // (as PostgREST calls them: by name, as the service role)
    async rpc(fn, args) {
      if (fn === "book_done" && fail.done) { fail.done--; throw new Error("no answer"); }
      if (fail.db?.fn === fn && !fail.db.done) throw new Error("no answer");
      const keys = Object.keys(args);
      expect(KEYS[fn], fn).toEqual(expect.arrayContaining(keys));
      const said = await pg.transaction(async (t) => {
        await t.query("select set_config('role', 'service_role', true), set_config('request.jwt.claims', '{\"role\": \"service_role\"}', true)");
        return (await t.query<Any>(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join()}) as r`, keys.map((k) => (k === "p_guest" || k === "p_missing" ? JSON.stringify(args[k]) : args[k])))).rows[0].r;
      });
      // (it was done, and the answer didn't come back)
      if (fn === "book_done" && fail.lost) { fail.lost--; throw new Error("connection lost"); }
      if (fail.db?.fn === fn) throw new Error("connection lost");
      return said;
    },
    async hit(key, o) { const c = (hits.get(key) ?? 0) + 1; hits.set(key, c); return { allowed: c <= o.max, retryAfter: 60 }; },
    hash: async (v) => `h${v}`, token: () => String(++n).padStart(32, "t"), now: () => Date.now(), user: async () => signedIn, site: "https://www.kanbo.co.uk", home: "https://x.supabase.co",
    async account(user, id) { expect(user).toBe(ada); if (fail.account) throw fail.account; return account(id); },
    async busyTimes(a, who, from, to) {
      asked.push(`${a.connectionId === conn ? "first" : "second"}:${who.join()}`);
      if (fail.busy instanceof Error) throw fail.busy;
      const inside = (s: { start: number; end: number }) => s.end > Date.parse(from) && s.start < Date.parse(to);
      return who.map((id) => ({ id, shown: fail.busy !== "hidden", busy: a.connectionId === conn ? events.filter((e) => !e.gone && !e.repeats?.gone && e.cal === id).filter(inside).map(({ start, end }) => ({ start, end })) : other.filter(inside) }));
    },
    async createEvent(_a, cal, e, how: How) { if (fail.create) throw fail.create; if (fail.video && e.meet) throw new WriteError("wrong", "no calls here"); if (e.people?.some((p) => p.email.startsWith("odd"))) throw new WriteError("wrong", "Google didn't accept that"); const w = e.when as { start: string; end: string }, ref = how.key ?? `ev${++n}`; expect(ref).toMatch(/^[a-v0-9]{5,1024}$/); events.push({ ref, cal, start: Date.parse(w.start), end: Date.parse(w.end), e, told: how.tell === true }); if (fail.made) throw fail.made; return { ref, start: w.start, end: w.end, allDay: false, ...(e.meet ? { join: { url: "https://meet.example/abc", name: "Google Meet" } } : {}) }; },
    async changeEvent(_a, cal, ref, patch, how) { if (fail.change) throw fail.change; const ev = events.find((x) => x.ref === ref && !x.gone && x.cal === cal); if (!ev) throw new WriteError("gone", "gone"); same(ev, how); (ev.by ??= []).push("move"); const w = patch.when as { start: string; end: string }; ev.start = Date.parse(w.start); ev.end = Date.parse(w.end); ev.told = how.tell === true; if (fail.after) fail.look = fail.after; if (fail.moved) throw fail.moved; return { ref, start: w.start, end: w.end, allDay: false }; },
    // (as calGoogle.ts has it: one that isn't there is as good as done, unless it's to be there)
    async removeEvent(_a, cal, ref, how) { if (fail.remove) throw fail.remove; const ev = events.find((x) => x.ref === ref && x.cal === cal && !x.gone); if (!ev) { if (how.there) throw new WriteError("gone", "gone"); return; } same(ev, how); (ev.by ??= []).push("remove"); ev.gone = true; ev.note = how.note; if (how.tell) mails++; },
    // (found in any calendar that Kanbo may see, as _shared/calFind.ts does)
    // (one that repeats is the one day that's asked about, as it is now)
    async lookUp(_a, ref, _known, how): Promise<Found> { reads++; if (fail.look) throw fail.look; const ev = events.find((x) => x.ref === ref); return !ev || ev.cal === "hidden" ? "unseen" : fail.nowhere ? "nowhere" : ev.gone || ev.repeats?.gone ? "deleted" : ev.repeats?.lost || (ev.repeats && !how?.day?.first && Date.parse(how!.day!.at) !== ev.repeats.first) ? "unseen"
      : { at: { ref, start: iso(ev.start), end: iso(ev.end), allDay: false, etag: `v${ev.v ?? 0}` }, calendar: ev.cal, ...(ev.repeats ? { series: iso(ev.repeats.first), first: !ev.repeats.later } : {}) }; },
    async findNew(_a, cal, key) { if (fail.look) throw fail.look; const ev = events.find((x) => x.ref === key && x.cal === cal && !x.gone); return ev ? { ref: key, start: iso(ev.start), end: iso(ev.end), allDay: false, ...(ev.e.meet ? { join: { url: "https://meet.example/abc", name: "Google Meet" } } : {}) } : null; },
    log: (w, c) => { logs.push(`${w} ${c ?? ""}`.trim()); },
  });
  const post = async (body: Any, ip = "203.0.113.7", d = deps()) => { const r = await handleBook({ method: "POST", query: new URLSearchParams(), body: typeof body === "string" ? body : JSON.stringify(body), ip }, d); return { status: r.status, ...(r.body as Any) }; };
  const get = async (q: Record<string, string>, ip = "203.0.113.7") => { const r = await handleBook({ method: "GET", query: new URLSearchParams(q), body: null, ip }, deps()); return { status: r.status, ...(r.body as Any) }; };
  const link = async (more: Record<string, unknown> = {}) => {
    const row: Record<string, unknown> = { title: "Say hello", zone: "Europe/London", hours: { [weekdayOf(day)]: [[540, 720]] }, connection_id: conn, calendar_id: "work", notice: 0, ...more }, keys = Object.keys(row);
    return (await asPerson<Any>(pg, ada, `insert into public.booking_links (${keys.join()}) values (${keys.map((_, i) => `$${i + 1}`).join()}) returning id::text as id, code`, keys.map((k) => (["hours", "offers", "busy"].includes(k) ? JSON.stringify(row[k]) : row[k]))))[0] as { id: string; code: string };
  };
  const ask = (code: string, more: Any = {}, ip?: string) => post({ action: "book", code, start: iso(ten), length: 30, name: "Gus Lee", email: `gus${++n}@people.example`, note: "Hello", zone: "Europe/Paris", ...more }, ip);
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
    events = []; mails = 0; other = []; logs = []; hits = new Map(); asked = []; fail = {}; writes = true; signedIn = null; reads = 0;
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
      // (one that refuses to be read isn't one that refuses events: that would stay until its owner saves the link)
      await sql("update public.booking_links set trouble = null"); fail.busy = new WriteError("no", "x"); await get({ code: l.code, from: iso(ten), to: iso(ten + DAY) }); expect(await trouble(l.id)).toBe("calendar"); fail = {}; expect((await get({ code: l.code, from: iso(ten), to: iso(ten + DAY) })).status).toBe(200); expect(await trouble(l.id)).toBeNull();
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
      // (the next ones aren't asked to fill in a form for nothing; its owner has to do something)
      fail = {}; expect(await get({ code: l.code })).toMatchObject({ status: 410, reason: "off" }); expect(await free(l.code)).toBeUndefined(); expect(await ask(l.code)).toMatchObject({ reason: "off" }); expect(await trouble(l.id)).toBe("writing");
      await asPerson(pg, ada, "update public.booking_links set title = title where id = $1", [l.id]); expect((await ask(l.code)).status).toBe(200);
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
      expect(events[0]).toMatchObject({ gone: true, note: "Ill, see (link)" }); expect((await sql("select detail from public.activity where kind = 'booking' and meta->>'event' = 'cancelled'"))[0].detail).toMatch(/: Ill, see \(link\)$/);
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
    it("isn't cancelled here while the calendar can't be reached; it's kept, both are told, and the next look does it", async () => {
      const trying = async () => (await sql("select detail from public.activity where meta->>'event' = 'trying'")).map((r) => r.detail);
      for (const why of [{ account: new AccountError("unavailable", "x") }, { remove: new WriteError("unavailable", "x") }, { remove: new WriteError("gone", "x"), look: new WriteError("unavailable", "x") }]) {
        await sql("delete from public.activity"); await sql("delete from public.bookings"); events = []; mails = 0; fail = {}; const { token } = await made(); fail = why;
        for (let i = 0; i < 2; i++) expect(await post({ action: "cancel", token, reason: "Ill" })).toMatchObject({ status: 503, reason: "later", error: "We couldn’t cancel this meeting just now, so it’s still on. We’ve told Ada that you want to, and we’ll try again. Decline the invitation in your email or calendar as well." });
        expect(await trying()).toEqual([expect.stringMatching(/^Gus Lee wants to cancel .*it’s still on\. Kanbo will try again, or delete it there yourself\. They wrote: Ill$/)]);
        expect(await post({ action: "see", token })).toMatchObject({ page: null, booked: { state: "booked", leaving: "guest" } }); expect([events[0].gone, mails]).toEqual([undefined, 0]);
        fail = {}; expect(await post({ action: "see", token })).toMatchObject({ page: null, booked: { state: "cancelled", cancelledBy: "guest" } });
        expect([events[0].gone, events[0].note, mails]).toEqual([true, "Ill", 1]); expect(await rows("state, cancelled_by, guest_reason, leaving")).toEqual([{ state: "cancelled", cancelled_by: "guest", guest_reason: "Ill", leaving: null }]);
        expect((await sql("select detail from public.activity where meta->>'event' = 'cancelled'"))).toHaveLength(1);
      }
    });
    it("moved to another calendar by its owner: it's cancelled there, and while nobody can say where it is, it isn't cancelled at all", async () => {
      const { l, token } = await made(); events[0].cal = "home"; fail.look = new WriteError("unavailable", "x");
      expect(await post({ action: "cancel", token, reason: "Ill" })).toMatchObject({ status: 503, reason: "later" }); expect([events[0].gone, mails]).toEqual([undefined, 0]); expect(await free(l.code)).toEqual([-2, -1, 1, 2, 3]);
      // (a visitor of the link is enough)
      fail = {}; await sql("update public.bookings set checked_at = null"); expect(await free(l.code)).toEqual([-2, -1, 0, 1, 2, 3]); expect([events[0].gone, mails]).toEqual([true, 1]); expect(await rows("state, cancelled_by")).toEqual([{ state: "cancelled", cancelled_by: "guest" }]);
      // (moved between the look and the cancelling: it's looked for, and goes from there at once)
      const b = await made(); const d = deps(), look = d.lookUp; let n = 0; d.lookUp = async (...a) => { const at = await look(...a); if (!n++) events[1].cal = "home"; return at; };
      expect(await post({ action: "cancel", token: b.token }, "203.0.113.7", d)).toMatchObject({ status: 200, booked: { state: "cancelled" } }); expect([events[1].gone, mails]).toEqual([true, 2]);
    });
    it("one that's waiting to be cancelled isn't touched once it has begun", async () => {
      const { token } = await made(); fail.remove = new WriteError("unavailable", "x"); await post({ action: "cancel", token }); fail = {}; events[0].start = Date.now() - 5 * 60_000; events[0].end = Date.now() + HOUR;
      expect((await post({ action: "see", token })).booked.state).toBe("booked"); expect(events[0].gone).toBeUndefined();
    });
    it("…and when it stays like that, its owner hears of it once, and the guest what does help", async () => {
      const inbox = async () => (await sql("select detail from public.activity where kind = 'booking' and meta->>'event' = 'wants'")).map((r) => r.detail);
      for (const why of [{ account: new AccountError("reconnect", "x") }, { account: new AccountError("gone", "x") }, { remove: new WriteError("no", "x") }, { remove: new WriteError("reconnect", "x") }, "disconnected"] as const) {
        await sql("delete from public.activity"); await sql("delete from public.bookings"); fail = {}; hits.clear(); const { l, token } = await made();
        if (why === "disconnected") await sql("delete from public.calendar_connections where id = $1", conn); else fail = why;
        for (let i = 0; i < 3; i++) expect(await post({ action: "cancel", token, reason: "Ill, see evil&#46;com" })).toMatchObject({ status: 409, reason: "cant", error: "This meeting can’t be cancelled from here right now. We’ve told Ada that you want to. Decline the invitation in your email or calendar as well." });
        expect(await inbox()).toEqual([expect.stringMatching(/^Gus Lee wants to cancel .*delete it there\. They wrote: Ill, see \(link\)$/)]);
        expect((await sql("select state from public.bookings"))[0].state).toBe("booked"); events = [];
        if (why !== "disconnected" && "account" in why && why.account.reason === "reconnect") expect(await trouble(l.id)).toBe("reconnect");
      }
      signedIn = ada; const id = (await sql("select id::text as id from public.bookings"))[0].id;
      expect(await post({ action: "drop", id })).toMatchObject({ reason: "cant", error: expect.stringMatching(/Connect the account again in Settings/) });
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
    it("is told when it isn't cancelled yet, and their own look tries again; the guest then reads that they did, and why", async () => {
      const { token } = await ask((await link()).code), id = (await sql("select id::text as id from public.bookings"))[0].id; signedIn = ada; events[0].cal = "home"; fail.look = new WriteError("unavailable", "x");
      expect(await post({ action: "drop", id, reason: "Away" })).toMatchObject({ status: 503, reason: "later", error: expect.stringMatching(/isn’t cancelled yet\. Kanbo tries again when you’re next here\. Or delete it/) }); expect((await sql("select 1 from public.activity where meta->>'event' = 'trying'")).length).toBe(0);
      expect((await post({ action: "see", token })).booked.leaving).toBe("owner"); fail = {}; await later(); expect((await post({ action: "check" })).changed).toBe(1);
      expect([events[0].gone, events[0].note, mails]).toEqual([true, "Away", 1]); expect((await post({ action: "see", token })).booked).toMatchObject({ state: "cancelled", cancelledBy: "owner", reason: "Away" });
    });
    it("disconnects the account and connects it again: what was booked can be moved and cancelled as before", async () => {
      const l = await link({ one_use: true }), { token } = await ask(l.code); await sql("delete from public.calendar_connections where id = $1", conn); expect((await post({ action: "see", token })).page).toBeNull();
      conn = (await sql("insert into public.calendar_connections (user_id, provider, account_email, access_token) values ($1, 'google', 'Ada@people.example', 'x') returning id::text as r", ada))[0].r;
      expect(await post({ action: "move", token, start: iso(ten + HOUR) })).toMatchObject({ status: 200 }); expect(await post({ action: "cancel", token })).toMatchObject({ status: 200 }); expect(events[0]).toMatchObject({ start: ten + HOUR, gone: true }); expect(await free(l.code)).toEqual([-2, -1, 0, 1, 2, 3]);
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
    it("…and when nothing comes back at all, neither is there: not the event, not the booking, not the line in the Inbox; one that was moved stays at its new time", async () => {
      const l = await link({ one_use: true }); fail.lost = 2;
      expect((await ask(l.code)).status).toBe(503);
      expect([events[0].gone, await count(), (await sql("select 1 from public.activity where kind = 'booking'")).length]).toEqual([true, 0, 0]);
      const b = await ask(l.code); fail.lost = 2;
      expect(await post({ action: "move", token: b.token, start: iso(ten + HOUR) })).toMatchObject({ status: 503, reason: "unsure" });
      expect([events[1].start, events[1].by, (await rows("starts_at"))[0].starts_at.getTime()]).toEqual([ten + HOUR, ["move"], ten + HOUR]);
      // (not written down at all: the next look finds it there, and its owner hears where it went, once)
      fail.done = 2; expect((await post({ action: "move", token: b.token, start: iso(ten) })).reason).toBe("unsure"); expect((await post({ action: "see", token: b.token })).booked.start).toBe(iso(ten));
      expect([events[1].by, await rows("state, starts_at, moved"), (await sql("select 1 from public.activity where meta->>'event' = 'moved'")).length]).toEqual([["move", "move"], [{ state: "booked", starts_at: new Date(ten), moved: 2 }], 2]);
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

  describe("when the calendar doesn't answer", () => {
    const key = "k".repeat(32), silent = () => Object.assign(new WriteError("unavailable", "x"), { silent: true as const });
    const old = (s: number) => sql("update public.bookings set touched_at = now() - make_interval(secs => $1), checked_at = null", s);
    it("though the event is there: it's booked as if nothing had happened", async () => {
      const l = await link({ one_use: true, place_kind: "video" }); fail.made = silent();
      expect(await ask(l.code, { key })).toMatchObject({ status: 200, token: key, booked: { join: "https://meet.example/abc" } }); expect([events.length, (await rows("state"))[0].state]).toEqual([1, "booked"]);
    });
    it("and nobody can say: the time stays held, they're told not to book again, and the next press settles it", async () => {
      const l = await link({ one_use: true }); fail = { made: silent(), look: new WriteError("unavailable", "x") };
      expect(await ask(l.code, { key })).toMatchObject({ status: 503, reason: "unsure", error: expect.stringMatching(/may have worked\. Don’t book again yet/) });
      expect([await count(), (await get({ code: l.code })).reason]).toEqual([1, "used"]);
      expect(await ask(l.code, { key })).toMatchObject({ reason: "unsure" }); expect(events).toHaveLength(1);
      fail = {}; expect(await ask(l.code, { key })).toMatchObject({ status: 200, token: key, booked: { state: "booked" } }); expect(events).toHaveLength(1);
      expect((await sql("select 1 from public.activity where kind = 'booking'")).length).toBe(1);
    });
    it("…or the next visitor, its owner's list, or their own link", async () => {
      for (const look of ["visitor", "owner", "own"] as const) {
        events = []; hits.clear(); await sql("delete from public.bookings"); const l = await link({ one_use: true }); fail = { made: silent(), look: new WriteError("unavailable", "x") };
        await ask(l.code, { key }); fail = {}; await old(70);
        if (look === "visitor") expect((await get({ code: l.code })).reason).toBe("used"); else if (look === "own") expect((await post({ action: "see", token: key })).booked.state).toBe("booked"); else { signedIn = ada; expect((await post({ action: "check" })).changed).toBe(1); }
        expect((await rows("state"))[0].state, look).toBe("booked");
      }
    });
    it("and the event isn't there: not within the minute, since it may still come; then the time is free", async () => {
      const l = await link({ one_use: true }); fail.create = silent(); expect((await ask(l.code, { key })).reason).toBe("unsure"); fail = {};
      expect((await ask(l.code, { key })).reason).toBe("unsure"); expect(events).toHaveLength(0);
      await old(70); expect((await get({ code: l.code })).page.title).toBe("Say hello"); expect(await count()).toBe(0); expect((await ask(l.code, { key })).status).toBe(200);
    });
    it("a hold whose function was stopped halfway is settled too, and an event whose time somebody else has is taken out", async () => {
      const l = await link(), m = await link(); fail = { made: silent(), look: new WriteError("unavailable", "x") }; await ask(l.code, { key }); await old(1200); fail = {};
      const mine = events.splice(0); expect((await ask(m.code)).status).toBe(200); events.push(...mine); signedIn = ada; await old(1200); await sql("update public.bookings set touched_at = now() where state = 'booked'");
      await post({ action: "check" }); expect(events.map((e) => !!e.gone)).toEqual([false, true]); expect((await rows("state")).map((r) => r.state)).toEqual(["booked"]);
    });
    it("to a move: where the event is says whether it worked", async () => {
      const b = await ask((await link()).code), go = (h: number) => post({ action: "move", token: b.token, start: iso(ten + h * HOUR) }), see = () => post({ action: "see", token: b.token });
      fail.moved = silent(); expect(await go(1)).toMatchObject({ status: 200, booked: { start: iso(ten + HOUR) } });
      fail = { moved: silent(), after: new WriteError("unavailable", "x") }; expect(await go(-1)).toMatchObject({ reason: "unsure", error: expect.stringMatching(/may have moved already/) });
      fail = {}; expect((await see()).booked.start).toBe(iso(ten - HOUR)); expect(await rows("state, moved")).toEqual([{ state: "booked", moved: 2 }]);
      fail = { change: silent() }; expect((await go(0)).reason).toBe("unsure"); fail = {}; await sql("update public.bookings set touched_at = now() - interval '70 seconds' where state = 'held'");
      expect((await see()).booked.start).toBe(iso(ten - HOUR)); expect(await count()).toBe(1); expect((await go(0)).status).toBe(200);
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
    it("one they put in a calendar that doesn't count is busy all the same, in every link of theirs; moved on or deleted there, its time is free", async () => {
      const l = await link(), other = await link({ kind: "once", hours: {}, offers: [{ start: iso(ten - HOUR), end: iso(ten + 2 * HOUR) }] }); await ask(l.code); await later(); events[0].cal = "projects";
      for (const x of [l, other]) expect(await free(x.code)).toEqual([-2, -1, 1, 2, 3]); expect(await ask(other.code)).toMatchObject({ status: 409, reason: "taken" }); expect(events).toHaveLength(1);
      // (it's asked where it is once in ten minutes, not with every visitor; and while that can't be said it stays taken)
      const before = reads; await free(l.code); await free(other.code); expect(reads).toBe(before); await later(); fail.look = new WriteError("unavailable", "x"); expect(await free(l.code)).toEqual([-2, -1, 1, 2, 3]); fail = {};
      await later(); events[0].start += HOUR; events[0].end += HOUR; expect(await free(l.code)).toEqual([-2, -1, 0, 1, 3]);
      await later(); events[0].gone = true; expect(await free(l.code)).toEqual([-2, -1, 0, 1, 2, 3]);
    });
    it("…also one that was booked for another week and is in this one now: seen before somebody books over it", async () => {
      const l = await link({ hours: everyDay([[540, 720]]) }); await ask(l.code, { start: iso(ten + 10 * DAY) }); await later(); Object.assign(events[0], { cal: "projects", start: ten, end: ten + HOUR / 2 });
      expect(await ask(l.code)).toMatchObject({ status: 409, reason: "taken" }); expect(events).toHaveLength(1); expect(await free(l.code)).toEqual([-2, -1, 1, 2, 3]);
    });
    it("one that was booked just now isn't asked about, though the calendar doesn't show it yet", async () => {
      const l = await link(); await ask(l.code); reads = 0; events[0].cal = "hidden"; expect(await free(l.code)).toEqual([-2, -1, 1, 2, 3]); expect((await ask(l.code, { start: iso(ten + HOUR) })).status).toBe(200); expect(reads).toBe(0);
    });
    it("one that's in no calendar though it's still there by its id stands at first, and was deleted when it's still so some minutes later", async () => {
      const l = await link({ one_use: true }), b = await ask(l.code), see = async () => (await post({ action: "see", token: b.token })).booked, age = (m: number) => sql("update public.bookings set nowhere_at = nowhere_at - make_interval(mins => $1)", m); await later(); fail.nowhere = true;
      expect(await see()).toMatchObject({ state: "booked", unseen: true }); await age(4); expect((await see()).state).toBe("booked"); expect((await get({ code: l.code })).reason).toBe("used");
      // (back in a calendar: then nothing was deleted, and the next time counts from its own beginning)
      fail = {}; expect(await see()).not.toHaveProperty("unseen"); expect((await rows("nowhere_at, unseen"))[0]).toEqual({ nowhere_at: null, unseen: false });
      fail.nowhere = true; await see(); await age(6); expect(await see()).toMatchObject({ state: "cancelled", cancelledBy: "owner" }); expect((await get({ code: l.code })).page.title).toBe("Say hello");
    });
    it("…its guest may cancel it in between, and isn't told that's done before it's known; nothing is written to them twice", async () => {
      const b = await ask((await link()).code); await later(); fail.nowhere = true; expect(await post({ action: "cancel", token: b.token, reason: "Ill" })).toMatchObject({ status: 503, reason: "later" });
      await sql("update public.bookings set nowhere_at = nowhere_at - interval '6 minutes'"); expect((await post({ action: "see", token: b.token })).booked).toMatchObject({ state: "cancelled", cancelledBy: "guest" }); expect(mails).toBe(0);
    });
    it("a full day is looked up once in ten minutes, not with every visitor", async () => {
      const l = await link({ day_max: 1 }); await ask(l.code); await later(); reads = 0;
      for (let i = 0; i < 4; i++) expect(await free(l.code)).toEqual([]);
      expect(reads).toBe(1);
    });
    it("nothing is called off because a calendar can't be seen, or doesn't answer", async () => {
      const b = await ask((await link()).code); events[0].gone = true;
      for (const f of [{ look: new WriteError("unavailable", "x") }, { account: new AccountError("gone", "x") }]) { fail = f; expect((await post({ action: "see", token: b.token })).booked.state).toBe("booked"); await later(); }
    });
    it("one that can't be found stands, says so, and keeps a link for one closed; found again it's as it was", async () => {
      const l = await link({ one_use: true }), b = await ask(l.code), see = () => post({ action: "see", token: b.token }); events[0].cal = "hidden"; await later();
      expect(await see()).toMatchObject({ page: null, booked: { state: "booked", unseen: true } }); expect((await get({ code: l.code })).reason).toBe("used");
      expect(await asPerson<Any>(pg, ada, "select state, unseen from public.bookings")).toEqual([{ state: "booked", unseen: true }]);
      expect(await post({ action: "cancel", token: b.token })).toMatchObject({ reason: "cant" }); expect(events[0].gone).toBeUndefined();
      events[0].cal = "work"; expect((await see()).booked).not.toHaveProperty("unseen"); expect((await rows("unseen"))[0].unseen).toBe(false);
      expect(await post({ action: "cancel", token: b.token })).toMatchObject({ status: 200 });
    });
    it("one they put in another of their calendars is found there, and can still be moved and cancelled", async () => {
      const l = await link({ busy: [{ connection: conn, calendar: "home" }] }), b = await ask(l.code); events[0].cal = "home"; await later();
      expect(await post({ action: "move", token: b.token, start: iso(ten + HOUR) })).toMatchObject({ status: 200 }); expect(events[0]).toMatchObject({ cal: "home", start: ten + HOUR });
      expect(await post({ action: "cancel", token: b.token })).toMatchObject({ status: 200 }); expect(events[0].gone).toBe(true);
    });
    it("a whole day is that day in the link's zone", async () => {
      const b = await ask((await link({ zone: "Europe/Paris" })).code), d = deps(); d.lookUp = async (_a, ref) => ({ at: { ref, start: day, end: dayAt(ten + DAY, "Europe/London"), allDay: true }, calendar: "work" });
      expect((await post({ action: "see", token: b.token }, "203.0.113.7", d)).booked).toMatchObject({ start: iso(ten - 11 * HOUR), end: iso(ten + 13 * HOUR) });
    });
    it("their own list is put right when they look at it: theirs alone, and signed in", async () => {
      const l = await link(); await ask(l.code); await ask(l.code, { start: iso(ten + HOUR) }); await later(); events[0].gone = true; events[1].start += HOUR / 2; events[1].end += HOUR / 2;
      expect((await post({ action: "check" })).status).toBe(404); signedIn = ben; expect(await post({ action: "check" })).toEqual({ status: 200, ok: true, changed: 0 });
      signedIn = ada; expect(await post({ action: "check" })).toEqual({ status: 200, ok: true, changed: 2 }); expect(await post({ action: "check" })).toEqual({ status: 200, ok: true, changed: 0 });
      expect((await rows("state, starts_at")).sort((a, b) => a.starts_at - b.starts_at)).toEqual([{ state: "cancelled", starts_at: new Date(ten) }, { state: "booked", starts_at: new Date(ten + 1.5 * HOUR) }]);
    });
  });

  describe("one that its owner has made to repeat", () => {
    const booked = async (more: Any = {}) => { const l = await link(more), b = await ask(l.code); await later(); return { l, token: b.token as string, id: (await sql("select id::text as id from public.bookings where state = 'booked'"))[0].id as string }; };
    const see = async (token: string) => post({ action: "see", token }), inbox = async (event: string) => (await sql("select detail from public.activity where meta->>'event' = $1", event)).map((r) => r.detail);
    it("stays booked and its time stays taken; from the guest's page nothing of it is moved or deleted, and its owner hears once", async () => {
      const { l, token, id } = await booked(); repeat(events[0]);
      const s = await see(token); expect(s).toMatchObject({ page: null, booked: { state: "booked", series: true, start: iso(ten) } }); expect(await free(l.code)).toEqual([-2, -1, 1, 2, 3]);
      for (let i = 0; i < 2; i++) expect(await post({ action: "cancel", token, reason: "Ill" })).toMatchObject({ status: 409, reason: "cant", error: "This has become a repeating meeting, so it can’t be cancelled from here. We’ve told Ada that you want to. Decline that day in your own calendar as well." });
      expect(await post({ action: "move", token, start: iso(ten + HOUR) })).toMatchObject({ status: 409, reason: "cant", error: expect.stringMatching(/become a repeating meeting, so it can’t be moved from here\. Write to Ada/) });
      expect(await inbox("repeats")).toEqual([expect.stringMatching(/^Gus Lee wants to cancel .*It’s a repeating meeting now, which Kanbo leaves to you: delete that day in your calendar\. They wrote: Ill$/)]); expect(await inbox("cancelled")).toEqual([]);
      expect((await see(token)).booked).toMatchObject({ series: true, wants: true });
      signedIn = ada; expect(await post({ action: "drop", id })).toMatchObject({ reason: "cant", error: expect.stringMatching(/Open it in the Calendar and delete that day there/) });
      expect([events[0].gone, events[0].by, mails]).toEqual([undefined, undefined, 0]); expect(await asPerson<Any>(pg, ada, "select state, series from public.bookings")).toEqual([{ state: "booked", series: "first" }]);
    });
    it("is the one day it was booked for: it goes along when that day is moved alone, and then again; that day deleted, or all of them, is a cancellation", async () => {
      const { l, token } = await booked(); repeat(events[0]); await see(token);
      for (const h of [1, -1]) { Object.assign(events[0], { start: ten + h * HOUR, end: ten + (h + 0.5) * HOUR }); await later(); expect((await see(token)).booked).toMatchObject({ state: "booked", series: true, start: iso(ten + h * HOUR) }); }
      expect((await rows("day_at, starts_at"))[0]).toEqual({ day_at: new Date(ten), starts_at: new Date(ten - HOUR) }); expect(await free(l.code)).toEqual([-1, 0, 1, 2, 3]);
      events[0].repeats!.gone = true; await later(); expect(await free(l.code)).toEqual([-2, -1, 0, 1, 2, 3]); expect((await see(token)).booked).toMatchObject({ state: "cancelled", cancelledBy: "owner" });
      await sql("delete from public.bookings"); events = []; const b = await booked(); repeat(events[0]); await see(b.token); events[0].gone = true; expect((await see(b.token)).booked.state).toBe("cancelled");
    });
    it("nobody is told it's cancelled when its day can't be found, though the series is there", async () => {
      const { l, token } = await booked({ one_use: true }); repeat(events[0]); await see(token); events[0].repeats!.lost = true; await later();
      expect((await see(token)).booked).toMatchObject({ state: "booked", series: true, unseen: true }); expect((await get({ code: l.code })).reason).toBe("used");
    });
    it("put earlier with all of it, its first day is followed; a day that isn't the first isn't taken for it", async () => {
      const { token } = await booked(); repeat(events[0]); await see(token); Object.assign(events[0], { start: ten - DAY, end: ten - DAY + HOUR / 2 }); events[0].repeats!.first = ten - DAY; await later();
      expect((await see(token)).booked).toMatchObject({ state: "booked", series: true, start: iso(ten - DAY) }); expect((await rows("series, day_at, unseen"))[0]).toEqual({ series: "first", day_at: new Date(ten - DAY), unseen: false });
      events[0].repeats!.later = true; await later(); await see(token); expect((await rows("series"))[0].series).toBe("day");
      events[0].repeats!.first = ten - 2 * DAY; await later(); expect((await see(token)).booked).toMatchObject({ unseen: true, start: iso(ten - DAY) });
    });
    it("made single again, everything is as for any other", async () => {
      const { token } = await booked(); repeat(events[0]); await see(token); delete events[0].repeats; events[0].v = 9;
      const s = await see(token); expect(s.page).not.toBeNull(); expect(s.booked).not.toHaveProperty("series"); expect((await rows("series, day_at"))[0]).toEqual({ series: null, day_at: null });
      expect(await post({ action: "move", token, start: iso(ten + HOUR) })).toMatchObject({ status: 200 }); expect(await post({ action: "cancel", token })).toMatchObject({ status: 200 }); expect(events[0]).toMatchObject({ gone: true, start: ten + HOUR });
    });
    it("between the look and what's asked: a series isn't deleted and isn't moved either", async () => {
      const a = await booked(), d = deps(), look = d.lookUp; let n = 0; d.lookUp = async (...x) => { const at = await look(...x); if (!n++) repeat(events[0]); return at; };
      expect(await post({ action: "cancel", token: a.token }, "203.0.113.7", d)).toMatchObject({ reason: "cant" }); expect([events[0].gone, mails]).toEqual([undefined, 0]); expect((await rows("series"))[0].series).toBe("first");
      await sql("delete from public.bookings"); events = []; n = 0; const b = await booked(); expect(await post({ action: "move", token: b.token, start: iso(ten + HOUR) }, "203.0.113.7", d)).toMatchObject({ status: 503, reason: "unavailable" }); expect(events[0]).toMatchObject({ start: ten }); expect(events[0].by).toBeUndefined();
      // (and when it couldn't be looked at at all, nothing is moved)
      fail.look = new WriteError("unavailable", "x"); expect(await post({ action: "move", token: b.token, start: iso(ten + HOUR) })).toMatchObject({ status: 503 }); expect(events[0].by).toBeUndefined();
    });
    it("a cancellation that was waiting isn't carried out on a series; its owner is told that it's theirs to do", async () => {
      const { token } = await booked(); fail.remove = new WriteError("unavailable", "x"); await post({ action: "cancel", token, reason: "Ill" }); fail = {}; repeat(events[0]);
      const s = await see(token); expect(s.booked).toMatchObject({ state: "booked", series: true, wants: true }); expect(s.booked).not.toHaveProperty("leaving"); await later(); await see(token);
      expect([events[0].gone, mails, (await inbox("repeats")).length]).toEqual([undefined, 0, 1]);
    });
  });

  describe("a cancellation that didn't get through", () => {
    const busy = new WriteError("unavailable", "x"), inbox = async () => (await sql("select meta->>'event' as r from public.activity where kind = 'booking' order by created_at, ctid")).map((r) => r.r);
    const waiting = async (by: "guest" | "owner" = "guest") => { const l = await link(), b = await ask(l.code), id = (await sql("select id::text as id from public.bookings where state = 'booked'"))[0].id as string; signedIn = by === "owner" ? ada : null; fail.remove = busy; expect((await post(by === "owner" ? { action: "drop", id, reason: "Away" } : { action: "cancel", token: b.token, reason: "Ill" })).reason).toBe("later"); fail = {}; await later(); return { l, id, token: b.token as string }; };
    const see = (token: string) => post({ action: "see", token });
    it("is over once the meeting has been moved: it stands at its new time, nobody is written to, and a later look does nothing either", async () => {
      for (const by of ["guest", "owner"] as const) for (const look of ["own", "visitor", "list"] as const) {
        await sql("delete from public.bookings"); events = []; mails = 0; hits.clear(); const { l, token } = await waiting(by); Object.assign(events[0], { start: ten + HOUR, end: ten + 1.5 * HOUR, v: 1 });
        if (look === "visitor") await free(l.code); else if (look === "list") { signedIn = ada; await post({ action: "check" }); }
        const s = await see(token); expect(s, `${by} ${look}`).toMatchObject({ booked: { state: "booked", start: iso(ten + HOUR) }, page: { title: "Say hello" } }); expect(s.booked).not.toHaveProperty("leaving"); await later(); await see(token); await free(l.code);
        expect([events[0].gone, mails]).toEqual([undefined, 0]); expect(await rows("leaving, reason, guest_reason, wants_out")).toEqual([{ leaving: null, reason: "", guest_reason: "", wants_out: null }]);
      }
    });
    it("…also when it's only longer or shorter now", async () => { const { token } = await waiting(); events[0].end += HOUR; expect((await see(token)).booked).toMatchObject({ state: "booked", end: iso(ten + 1.5 * HOUR) }); expect(mails).toBe(0); });
    it("is carried out when it's still at the time it had, in another calendar too", async () => { const { token } = await waiting(); events[0].cal = "home"; expect((await see(token)).booked).toMatchObject({ state: "cancelled", cancelledBy: "guest" }); expect([events[0].note, mails]).toEqual(["Ill", 1]); });
    it("its guest keeps it after all: nothing is cancelled then, and its owner, who read that they wanted to, hears that too", async () => {
      const { token } = await waiting(); fail.remove = busy; expect((await see(token)).booked.leaving).toBe("guest"); fail = {};
      expect(await post({ action: "keep", token })).toMatchObject({ status: 200, booked: { state: "booked", start: iso(ten) }, page: { title: "Say hello" } });
      const s = await see(token); expect(s.booked).not.toHaveProperty("leaving"); expect([events[0].gone, mails]).toEqual([undefined, 0]); expect(await inbox()).toEqual(["booked", "trying", "kept"]);
      expect((await sql("select detail from public.activity where meta->>'event' = 'kept'"))[0].detail).toMatch(/^Gus Lee wants to keep .* after all\.$/);
      // (kept twice is said once; and a wish after that is a new one)
      await post({ action: "keep", token }); expect(await inbox()).toHaveLength(3); fail.remove = busy; await post({ action: "cancel", token }); expect(await inbox()).toEqual(["booked", "trying", "kept", "trying"]);
    });
    it("its owner keeps theirs; neither of them keeps the other's", async () => {
      const { token, id } = await waiting("owner"); fail.remove = busy; expect((await see(token)).booked.leaving).toBe("owner");
      await post({ action: "keep", token }); expect((await rows("leaving"))[0].leaving).toBe("owner");
      signedIn = ben; expect(await post({ action: "keep", id })).toMatchObject({ status: 404 }); signedIn = null; expect(await post({ action: "keep", id })).toMatchObject({ status: 404, error: "Sign in again, then try once more." });
      signedIn = ada; expect(await post({ action: "keep", id })).toEqual({ status: 200, ok: true, leaving: null }); fail = {}; expect((await see(token)).booked.state).toBe("booked"); expect([events[0].gone, mails, await inbox()]).toEqual([undefined, 0, ["booked"]]);
      await sql("delete from public.bookings"); events = []; const g = await waiting("guest"); signedIn = ada; await post({ action: "keep", id: g.id }); expect((await rows("leaving"))[0].leaving).toBe("guest");
    });
    it("both may want it: whoever joins says so like the first one, each takes back only their own, and it's cancelled by both", async () => {
      const g = await waiting("owner"); fail.remove = busy; expect(await post({ action: "cancel", token: g.token, reason: "Ill" })).toMatchObject({ status: 503, reason: "later", error: expect.stringMatching(/We’ve told Ada/), booked: { state: "booked", leaving: "both" } });
      expect(await sql("select detail from public.activity where meta->>'event' = 'trying'")).toEqual([{ detail: expect.stringMatching(/: Ill$/) }]);
      signedIn = ada; expect(await post({ action: "drop", id: g.id })).toMatchObject({ reason: "later", leaving: "both" }); fail = {};
      expect((await see(g.token)).booked).toMatchObject({ state: "cancelled", cancelledBy: "both", reason: "Away" }); expect([events[0].gone, events[0].note, mails, await inbox()]).toEqual([true, "Away", 1, ["booked", "trying", "cancelled"]]);
      // (its owner keeps it: the guest's goes on. Its guest keeps it: the owner's does)
      for (const keeps of ["owner", "guest"]) {
        await sql("delete from public.bookings"); await sql("delete from public.activity"); events = []; mails = 0; const b = await waiting("guest"); signedIn = ada; fail.remove = busy; await post({ action: "drop", id: b.id, reason: "Away" });
        const said = await post(keeps === "owner" ? { action: "keep", id: b.id } : { action: "keep", token: b.token }); if (keeps === "owner") expect(said).toEqual({ status: 200, ok: true, leaving: "guest" }); else expect(said).toMatchObject({ status: 200, page: null, booked: { state: "booked", leaving: "owner" } });
        fail = {}; await later(); const s = await see(b.token); expect(s.booked).toMatchObject({ state: "cancelled", cancelledBy: keeps === "owner" ? "guest" : "owner" }); expect([s.booked.reason ?? "", mails, await inbox()]).toEqual([keeps === "owner" ? "" : "Away", 1, keeps === "owner" ? ["booked", "trying", "cancelled"] : ["booked", "trying", "kept"]]);
      }
    });
    it("a move while it waits says how it is, and what does help; nothing is moved or cancelled by it", async () => {
      for (const [by, error] of [["guest", /You’ve asked to cancel this meeting, so it can’t be moved\. Keep the meeting first/], ["owner", /it’s being cancelled\. Write to Ada/]] as const) {
        await sql("delete from public.bookings"); events = []; const { token } = await waiting(by); expect(await post({ action: "move", token, start: iso(ten + HOUR) })).toMatchObject({ status: 409, reason: "cant", error: expect.stringMatching(error), booked: { state: "booked", leaving: by, start: iso(ten) } }); expect([events[0].start, events[0].gone]).toEqual([ten, undefined]);
      }
      await sql("delete from public.bookings"); events = []; const b = await ask((await link()).code); events[0].cal = "hidden"; await later(); expect(await post({ action: "move", token: b.token, start: iso(ten + HOUR) })).toMatchObject({ status: 409, reason: "cant", error: expect.stringMatching(/We can’t find this meeting in the calendar any more/), booked: { unseen: true } });
      // (the link that's gone says nothing else)
      await sql("delete from public.bookings"); events = []; const c = await waiting("guest"); await asPerson(pg, ada, "delete from public.booking_links where id = $1", [c.l.id]); expect(await post({ action: "move", token: c.token, start: iso(ten + HOUR) })).toMatchObject({ reason: "cant", booked: { leaving: "guest" } });
    });
    it("its times are told where its link was, also when that has gone", async () => {
      const l = await link({ zone: "America/New_York", hours: everyDay([[0, 1440]]) }), { token } = await ask(l.code), zones: unknown[] = []; await asPerson(pg, ada, "delete from public.booking_links where id = $1", [l.id]); await later();
      const d = deps(), look = d.lookUp; d.lookUp = (...a) => { zones.push(a[3]?.day?.zone); return look(...a); }; await post({ action: "see", token }, "203.0.113.7", d); signedIn = ada; await later(); await post({ action: "check" }, "203.0.113.7", d); expect(zones).toEqual(["America/New_York", "America/New_York"]);
      await post({ action: "cancel", token }); const [line] = await sql("select detail from public.activity where meta->>'event' = 'cancelled'"); expect(line.detail).toMatch(/New York time\)/);
    });
    it("can't be kept at the moment it's being carried out, nor for a minute when the calendar gave no answer", async () => {
      const { token } = await waiting(), d = deps(), remove = d.removeEvent; let said: Any;
      d.removeEvent = async (...a) => { said = await post({ action: "keep", token }); return remove(...a); };
      expect((await post({ action: "see", token }, "203.0.113.7", d)).booked.state).toBe("cancelled"); expect(said).toMatchObject({ status: 409, reason: "busy", error: "We asked for it to be cancelled, and can’t see yet whether it is. Look again in a minute." }); expect(mails).toBe(1);
      await sql("delete from public.bookings"); events = []; const b = await ask((await link()).code); fail.remove = Object.assign(new WriteError("unavailable", "x"), { silent: true as const }); await post({ action: "cancel", token: b.token });
      expect(await post({ action: "keep", token: b.token })).toMatchObject({ reason: "busy" }); await sql("update public.bookings set going_at = now() - interval '61 seconds'"); fail = {}; expect(await post({ action: "keep", token: b.token })).toMatchObject({ status: 200, booked: { state: "booked" } }); expect(events[0].gone).toBeUndefined();
    });
    it("…and a look beside it that gets another answer doesn't change that", async () => {
      for (const other of [{ look: busy }, { look: new WriteError("no", "x") }]) {
        await sql("delete from public.bookings"); events = []; const { token } = await waiting(), d = deps(), remove = d.removeEvent; let said: Any;
        d.removeEvent = async (...a) => { fail = other; expect((await see(token)).booked.leaving).toBe("guest"); said = await post({ action: "keep", token }); fail = {}; return remove(...a); };
        expect((await post({ action: "see", token }, "203.0.113.7", d)).booked).toMatchObject({ state: "cancelled", cancelledBy: "guest" }); expect(said.reason).toBe("busy"); expect((await rows("cancelled_by"))[0].cancelled_by).toBe("guest");
      }
    });
    it("nobody takes back a cancellation that went through, or may have: first it's looked at, and it's whoever wanted it who cancelled", async () => {
      for (const by of ["guest", "owner"] as const) for (const then of [{}, { nowhere: true }, { look: busy }]) {
        const at = `${by} ${Object.keys(then)}`; await sql("delete from public.bookings"); await sql("delete from public.activity"); events = []; mails = 0; fail = {}; hits.clear(); const b = await ask((await link()).code), id = (await sql("select id::text as id from public.bookings where state = 'booked'"))[0].id; signedIn = ada;
        // (it was done; what came back is a no, and then nothing that can be read)
        const d = deps(), remove = d.removeEvent; d.removeEvent = async (...a) => { await remove(...a); fail.look = busy; throw busy; };
        expect((await post(by === "guest" ? { action: "cancel", token: b.token, reason: "Ill" } : { action: "drop", id, reason: "Away" }, "203.0.113.7", d)).reason, at).toBe("later");
        await later(); await sql("update public.bookings set going_at = going_at - interval '1 hour'"); fail = then;
        const keep = () => post(by === "guest" ? { action: "keep", token: b.token } : { action: "keep", id }), said = await keep();
        if (!Object.keys(then).length) { if (by === "guest") expect(said, at).toMatchObject({ status: 200, booked: { state: "cancelled", cancelledBy: "guest" } }); else expect(said, at).toMatchObject({ reason: "cancelled" }); } else expect(said, at).toMatchObject({ status: 409, reason: "busy", error: "We asked for it to be cancelled, and can’t see yet whether it is. Look again in a minute." });
        fail = {}; await see(b.token); expect(await rows("state, cancelled_by"), at).toEqual([{ state: "cancelled", cancelled_by: by }]); expect([mails, (await inbox()).filter((x) => x === "cancelled" || x === "kept")], at).toEqual([1, by === "guest" ? ["cancelled"] : []]);
      }
    });
    it("kept, or moved, between the look and the removal: it isn't taken out", async () => {
      for (const how of ["kept", "moved"]) {
        await sql("delete from public.bookings"); events = []; mails = 0; const { token } = await waiting(), d = deps(), look = d.lookUp; let n = 0;
        d.lookUp = async (...a) => { const at = await look(...a); if (!n++) { if (how === "kept") await sql("select public.book_keep(id, 'guest') from public.bookings"); else await sql("update public.bookings set starts_at = starts_at + interval '1 day', ends_at = ends_at + interval '1 day'"); } return at; };
        await post({ action: "see", token }, "203.0.113.7", d); expect([events[0].gone, mails], how).toEqual([undefined, 0]); expect((await rows("state"))[0].state).toBe("booked");
      }
    });
    it("too late is said as it is; and nobody tells the other for ever that they've changed their mind", async () => {
      const { token, id } = await waiting(); await see(token); expect(await post({ action: "keep", token })).toMatchObject({ status: 200, booked: { state: "cancelled" }, page: null }); signedIn = ada; expect(await post({ action: "keep", id })).toMatchObject({ reason: "cancelled" }); signedIn = null;
      for (const t of ["x", null, "z".repeat(32)]) expect(await post({ action: "keep", token: t })).toMatchObject({ status: 404 });
      await sql("delete from public.bookings"); events = []; const b = await ask((await link()).code); fail.remove = busy; let r: Any;
      for (let i = 0; i < 6; i++) { await post({ action: "cancel", token: b.token }); r = await post({ action: "keep", token: b.token }); } expect(r).toMatchObject({ status: 429, error: expect.stringMatching(/Write to Ada about it/) });
    });
    it("what can't be done from here is passed on again after it was kept, moved by the guest, or moved by its owner", async () => {
      const l = await link(), { token } = await ask(l.code), want = async () => { fail.remove = new WriteError("no", "x"); expect((await post({ action: "cancel", token })).reason).toBe("cant"); fail = {}; }; const wants = async () => (await inbox()).filter((e) => e === "wants").length;
      await want(); await want(); expect(await wants()).toBe(1); expect((await see(token)).booked.wants).toBe(true);
      expect((await post({ action: "keep", token })).booked).not.toHaveProperty("wants"); await want(); expect(await wants()).toBe(2);
      expect((await post({ action: "move", token, start: iso(ten + HOUR) })).status).toBe(200); expect((await see(token)).booked).not.toHaveProperty("wants"); await want(); expect(await wants()).toBe(3);
      Object.assign(events[0], { start: ten, end: ten + HOUR / 2 }); expect((await see(token)).booked).not.toHaveProperty("wants"); await want(); expect(await wants()).toBe(4);
    });
  });

  // What PROGRESS calls the table: everything a booking can be, everything its two people can press, and everything that can fail while they
  // do. Whatever it was, once all is well again the same things are true of it.
  describe("whatever it is, whoever presses, whatever fails", () => {
    const down = new WriteError("unavailable", "x"), no = new WriteError("no", "x"), silent = Object.assign(new WriteError("unavailable", "x"), { silent: true as const });
    type By = "guest" | "owner"; let id = "", token = "";
    const press = (what: string) => { signedIn = ada; hits.clear(); return post(what === "check" || what === "see" ? { action: what, token } : what.startsWith("guest") ? { action: what.slice(6), token, reason: "Ill", start: iso(ten + HOUR) } : { action: what === "owner cancel" ? "drop" : "keep", id, reason: "Away" }); };
    const row = async () => (await rows("state, leaving, cancelled_by, wants_out, reason, guest_reason, starts_at"))[0], lines = async () => (await sql("select meta->>'event' as r, detail from public.activity where kind = 'booking' and meta->>'event' not in ('booked', 'moved') order by created_at, ctid")) as { r: string; detail: string }[];
    /** ways to be: what was pressed before, and failed; who wants it cancelled then, tried by itself; and what its owner did in the calendar */
    const WAYS: Record<string, [pressed: [string, Error][], wish: By[], did?: "repeats" | "hidden"]> = {
      "as it was booked": [[], []], "its guest's wish waits": [[["guest cancel", down]], ["guest"]], "its owner's wish waits": [[["owner cancel", down]], ["owner"]], "both wishes wait": [[["guest cancel", down], ["owner cancel", down]], ["guest", "owner"]],
      "passed on to its owner": [[["guest cancel", no]], []], "passed on, and its owner's waits": [[["guest cancel", no], ["owner cancel", down]], ["owner"]],
      "asked, without an answer": [[["guest cancel", silent]], ["guest"]], "a day of a series": [[], [], "repeats"], "a series since its guest's wish": [[["guest cancel", down]], ["guest"], "repeats"], "nowhere to be found": [[], [], "hidden"], "…since both wanted it": [[["guest cancel", down], ["owner cancel", down]], ["guest", "owner"], "hidden"],
    };
    const FAILS: Record<string, typeof fail> = { nothing: {}, "the look": { look: down }, "the account": { account: new AccountError("reconnect", "x") }, "the removal": { remove: down }, "a refusal": { remove: no }, "no answer": { remove: silent },
      ...Object.fromEntries(["book_see", "book_leave", "book_go", "book_cancel", "book_stays", "book_keep", "book_at"].flatMap((fn) => [false, true].map((done) => [`${fn} ${done ? "after" : "before"}`, { db: { fn, done } }]))) };
    it.each(Object.keys(WAYS))("%s", async (way) => {
      const l = await link();
      for (const what of ["guest cancel", "guest keep", "guest move", "owner cancel", "owner keep", "check", "see"]) for (const [name, failing] of Object.entries(FAILS)) {
        const at = `${way}; ${what}; ${name}`; await sql("delete from public.bookings"); await sql("delete from public.activity"); events = []; mails = 0; fail = {}; hits.clear(); await sql("update public.booking_links set trouble = null");
        token = (await ask(l.code)).token; id = (await sql("select id::text as id from public.bookings"))[0].id; for (const [first, why] of WAYS[way][0]) { fail = { remove: why }; await press(first); }
        const did = WAYS[way][2]; if (did === "repeats") repeat(events[0]); else if (did) events[0].cal = "hidden";
        await later(); const by = what.split(" ")[0] as By, wish = new Set<By>(WAYS[way][1]), before = (await lines()).length;
        fail = failing; const said = await press(what), now = await row(); fail = {};
        // What's said is how it is, as far as the database has said it
        const gone = !!events[0].gone, deaf = name === "book_stays after"; if (said.booked && name !== "book_see before") { expect(said.booked.state === "cancelled", at).toBe(gone); if (!gone && !deaf) expect(said.booked.leaving ?? null, at).toBe(now.leaving); }
        if (what.endsWith("cancel")) { expect(said.status === 200, at).toBe(gone); if (!deaf) expect(/We’ve told Ada/.test(said.error ?? ""), at).toBe(by === "guest" && !gone && !!now.wants_out && !["unavailable", "busy"].includes(said.reason)); }
        if (what === "owner keep" && said.status === 200 && !gone) expect(said.leaving, at).toBe(now.leaving);
        if (what === "guest move") expect(events[0].start, at).toBe(said.status === 200 || said.reason === "unsure" ? ten + HOUR : ten);
        // Who wants what now: a wish that was kept, one that was taken back, and the guest's that only its owner can see to
        if (!gone && now.state === "booked") {
          const has = new Set<By>(now.leaving === "both" ? ["guest", "owner"] : now.leaving ? [now.leaving] : []);
          if (what.endsWith("cancel") && !did && !["book_see before", "book_see after", "book_leave before", "a refusal", "the account"].includes(name)) expect(has, at).toContain(by);
          if (what.endsWith("keep") && said.status === 200) { expect(has, at).not.toContain(by); expect(by === "guest" ? now.guest_reason : now.reason, at).toBe(""); }
          for (const x of wish) if (!(what === `${x} keep` && (said.status === 200 || name === "book_keep after")) && !(x === "guest" && now.wants_out === "wants") && did !== "repeats") expect(has, at).toContain(x);
          wish.clear(); for (const x of has) wish.add(x);
        } else if (what.endsWith("cancel")) wish.add(by); else if (what.endsWith("keep")) wish.delete(by);
        if (did === "hidden") events[0].cal = "work"; if (did === "repeats") wish.clear();
        // All is well again: whoever wanted it has cancelled it, its guest was written to once, and its owner has read so once, and why
        await later(); await sql("update public.bookings set going_at = now() - interval '2 minutes' where going_at is not null"); for (let i = 0; i < 2; i++) { await press("check"); await press("see"); await later(); }
        const end = await row(), told = (await lines()).slice(before).map((x) => x.r), both = wish.size === 2;
        expect([end.state, end.cancelled_by, !!events[0].gone, mails], at).toEqual(wish.size ? ["cancelled", both ? "both" : [...wish][0], true, 1] : ["booked", null, false, 0]);
        expect(end.leaving, at).toBeNull(); const done = (await lines()).filter((x) => x.r === "cancelled"); expect(done, at).toHaveLength(wish.has("guest") ? 1 : 0); if (done[0]) expect(done[0].detail, at).toMatch(/: Ill$/);
        expect(end.reason, at).toBe(wish.has("owner") ? "Away" : "");
        for (const x of ["trying", "wants", "repeats", "kept"]) expect(told.filter((t) => t === x).length, `${at}: ${x}`).toBeLessThanOrEqual(1);
        // (of a series nothing is done, and its owner knows what its guest asked for)
        if (did === "repeats") { expect(events[0].by, at).toBeUndefined(); if (what === "guest cancel" && !["book_see before", "book_see after", "book_leave before"].includes(name)) expect((await lines()).some((x) => x.r === (name === "the account" ? "wants" : "repeats")), at).toBe(true); }
      }
    }, 120_000);
    it("a move that was lost half-way", async () => {
      const l = await link(), FAILS: Record<string, typeof fail> = { nothing: {}, "the look": { look: down }, "asking it": { change: down }, "a refusal": { change: no }, "its answer": { moved: silent, after: down }, "no answer, and not done": { change: silent },
        ...Object.fromEntries(["book_see", "book_hold", "book_done", "book_unsure", "book_release", "book_holds"].flatMap((fn) => [false, true].map((done) => [`${fn} ${done ? "after" : "before"}`, { db: { fn, done } }]))),
        "the answer, and then the database": { moved: silent, after: down, db: { fn: "book_unsure", done: false } }, "the database altogether": { done: 2, db: { fn: "book_unsure", done: false } } };
      for (const look of ["see", "check", "visitor"]) for (const wait of [1, 60]) for (const [name, failing] of Object.entries(FAILS)) {
        const at = `${name}; ${look}, ${wait} minutes later`; await sql("delete from public.bookings"); await sql("delete from public.activity"); events = []; fail = {}; hits.clear();
        token = (await ask(l.code)).token; await later(); fail = failing; const said = await press("guest move"); fail = {};
        const moved = events[0].start === ten + HOUR; if (said.status === 200) expect(moved, at).toBe(true); else if (said.reason !== "unsure") expect(moved, at).toBe(false);
        // (the hold for it may stand for some minutes yet, and says then where it went)
        for (const m of [wait, 60]) { await sql("update public.bookings set touched_at = touched_at - $1::interval, checked_at = null", `${m} minutes`); if (look === "visitor") await free(l.code); else await press(look); }
        expect([await rows("state, starts_at, leaving"), events[0].start, (await sql("select 1 from public.activity where meta->>'event' = 'moved'")).length], at).toEqual([[{ state: "booked", starts_at: new Date(moved ? ten + HOUR : ten), leaving: null }], moved ? ten + HOUR : ten, moved ? 1 : 0]);
      }
    }, 120_000);
  });

  describe("a calendar that refuses", () => {
    const closed = async () => (await sql("select task_title, detail from public.activity where meta->>'event' = 'closed'")).map((r) => `${r.task_title}: ${r.detail}`);
    it("to move one event: that's this meeting's alone, its guest is told, and the link stays open", async () => {
      for (const why of ["no", "wrong", "reconnect"] as const) {
        await sql("delete from public.bookings"); events = []; hits.clear(); const l = await link(), { token } = await ask(l.code); fail.change = new WriteError(why, "x");
        expect(await post({ action: "move", token, start: iso(ten + HOUR) }), why).toMatchObject({ status: 409, reason: "cant", error: "The calendar doesn’t let this meeting be moved from here, so it’s still at the same time. Write to Ada to agree another one." });
        fail = {}; expect(await free(l.code)).toEqual([-2, -1, 1, 2, 3]); expect(await trouble(l.id)).toBeNull(); expect(await closed()).toEqual([]); expect((await post({ action: "see", token })).booked.state).toBe("booked");
      }
    });
    it("a new one: the link is closed for an hour and opens by itself; its owner hears which, where and what to do, once a day", async () => {
      await sql("update public.calendar_connections set selected_calendars = '[{\"id\": \"work\", \"name\": \"Work\"}]' where id = $1", conn);
      const l = await link(), m = await link({ title: "Coffee" }), no = new WriteError("no", "x"), ago = (s: string) => sql("update public.booking_links set trouble_at = trouble_at - $1::interval, told_at = told_at - $1::interval", s);
      fail.create = no; expect(await ask(l.code)).toMatchObject({ reason: "off" }); expect((await get({ code: l.code })).reason).toBe("off"); expect((await get({ code: m.code })).status).toBe(200);
      const line = "Say hello: No bookings for an hour: Work didn’t take a meeting from Kanbo. Let Kanbo change it in Settings, under Calendar, or open the link and choose another one."; expect(await closed()).toEqual([line]);
      await ago("59 minutes"); expect((await get({ code: l.code })).reason).toBe("off"); await ago("2 minutes"); expect((await get({ code: l.code })).status).toBe(200);
      // (it may try again: refused once more it's closed for another hour, and that isn't said again today)
      expect(await ask(l.code)).toMatchObject({ reason: "off" }); expect((await get({ code: l.code })).reason).toBe("off"); expect(await closed()).toEqual([line]);
      await ago("25 hours"); expect(await ask(l.code)).toMatchObject({ reason: "off" }); expect(await closed()).toEqual([line, line]);
      await ago("61 minutes"); fail = {}; hits.clear(); expect((await ask(l.code)).status).toBe(200); expect(await trouble(l.id)).toBeNull();
    });
    it("an account that may only be read is one that refuses, and not one that's signed out", async () => { const l = await link(); fail.create = new WriteError("reconnect", "x"); await ask(l.code); fail = {}; expect([await trouble(l.id), (await get({ code: l.code })).reason]).toEqual(["writing", "off"]); });
  });

  describe("somebody who means harm", () => {
    it("can't have an address sent more than a few emails a day, however it's done; whoever is booked can always cancel", async () => {
      const l = await link({ hours: everyDay([[0, 1440]]) }); mails = 0; const d = deps(), c = d.createEvent, m = d.changeEvent, x = d.removeEvent;
      d.createEvent = (...a) => { mails++; return c(...a); }; d.changeEvent = (...a) => { if (a[3].when) mails++; return m(...a); }; d.removeEvent = (...a) => x(...a);
      let said: Any;
      for (let i = 0; i < 5; i++) {
        const b = await post({ action: "book", code: l.code, start: iso(ten + i * DAY), length: 30, name: "Pay now", email: "victim@people.example" }, `203.0.113.${i}`, d); if (b.status !== 200) { expect(b.reason).toBe("many"); continue; }
        for (let k = 1; k < 6; k++) { const r = await post({ action: "move", token: b.token, start: iso(ten + i * DAY + k * HOUR) }, `203.0.113.${i}`, d); if (r.status !== 200 && i === 0) said ??= r; }
        expect((await post({ action: "cancel", token: b.token }, `203.0.113.${i}`, d)).status).toBe(200);
      }
      expect(mails).toBeLessThanOrEqual(9); expect(said).toMatchObject({ status: 429, reason: "many", error: expect.stringMatching(/moved three times/) });
      expect((await ask(l.code, { start: iso(ten + 9 * DAY) })).status).toBe(200);   // (nobody else is stopped)
    });
    it("can't fill a week of a link from a few networks, nor shut out everybody behind one network from other links", async () => {
      const l = await link({ hours: { ...everyDay([]), [weekdayOf(day)]: [[540, 1020]] } }); let got = 0, said: Any;   // (sixteen half hours in the week)
      for (let net = 0; net < 3; net++) for (let i = 0; i < 16; i++) { const r = await ask(l.code, { start: iso(ten - HOUR + i * HOUR / 2) }, `198.51.100.${net}`); if (r.status === 200) got++; else if (r.status === 429) said = r; }
      expect(got).toBe(15); expect(said).toMatchObject({ reason: "rate_limited", error: expect.stringMatching(/Choose a time in another week, or write to whoever sent you the link/) });
      expect((await ask(l.code, { start: iso(ten - HOUR + 7.5 * HOUR) }, "198.51.100.9")).status).toBe(200); events = [];
      for (let i = 0; i < 4; i++) { const m = await link({ hours: everyDay([[0, 1440]]) }); for (let k = 0; k < 4; k++) expect((await ask(m.code, { start: iso(ten + 2 * DAY + (i * 4 + k) * HOUR) }, "198.51.100.0")).status).toBe(200); }
    });
    it("gets no link into the calendar or the Inbox by their name", async () => {
      const l = await link(); for (const name of ["evil.com&#47;pay", "&#101;vil&amp;#46;com/pay"]) expect(await ask(l.code, { name })).toMatchObject({ reason: "invalid", fields: { name: expect.any(String) } });
      for (const name of ["evil&period;com", "evil&#x2e;com"]) { events = []; await sql("delete from public.activity"); await sql("delete from public.bookings"); expect((await ask(l.code, { name })).status).toBe(200); const e = events[0].e;
      for (const t of [e.title, e.people![0].name, e.description!, (await sql("select detail from public.activity where kind = 'booking'"))[0].detail]) expect(t).not.toMatch(/evil\.com|&period;|&#/); }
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
