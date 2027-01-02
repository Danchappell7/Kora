// @vitest-environment node
// The Calendar page puts a booked meeting in another account, and at the same moment its guest or its owner cancels it, or the guest moves it. The
// real moveRaw and the real booking links (book/handler.ts) over one pretend Google and Outlook that write emails, and the real database (0070 on
// PGlite). One of the two is stopped before each of its calls in turn, to the calendars and to the database, until the other has finished, or has
// gone on as far as each of its own.
import { existsSync } from "node:fs";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { freshDatabase, makeUser, migrationFiles, pglitePath, type Pg } from "../../tests/pglite/harness.ts";
import { handleBook, type BookDeps } from "../book/handler.ts";
import type { Account } from "./calAccounts.ts";
import { along, booked } from "./calBooked.ts";
import { findNew, lookUp } from "./calFind.ts";
import type { Raw } from "./calRead.ts";
import { busyTimes, changeEvent, createEvent, moveRaw, removeEvent, WriteError } from "./calWrite.ts";

// deno-lint-ignore no-explicit-any
type Any = any;
type Side = "page" | "guest";
const HALF = 1_800_000, DAY = 86_400_000, TEN = Date.parse(`${new Date(Date.now() + 8 * DAY).toISOString().slice(0, 10)}T10:00:00Z`), TOKEN = "t".repeat(32), GUS = "gus@people.example", iso = (t: number) => new Date(t).toISOString();
const PLACES = { work: ["google", "ada@people.example", "work"], home: ["google", "ada@gantry.example", "home"], team: ["microsoft", "ada@northwind.example", "team"], side: ["microsoft", "ada@northwind.example", "side"] } as const;
type Place = keyof typeof PLACES;

describe.skipIf(!existsSync(pglitePath()))("a booked meeting that's put in another account while somebody else changes it", () => {
  let pg: Pg, ada = "", ids: Record<string, string>, link = "", booking = "", made = "", n = 0;
  /** every event there ever was, by its id; what the guest was written, in order; and which call the database or a calendar leaves out */
  let events: Record<string, Raw & { at: Place; gone?: boolean }>, mails: { id: string; what: "invited" | "cancelled" | "changed"; why?: string }[], fail: (what: string, side: Side) => "no" | "lost" | Response | null, calls: Record<Side, string[]>;
  /** a calendar that one account (its address) doesn't see */
  let hides: (who: string, cal: string) => boolean;
  /** called before each call of one side: it may keep it waiting */
  let before: (side: Side, what: string) => Promise<void> | void;
  const sql = async (q: string, ...p: unknown[]) => (await pg.query<Any>(q, p)).rows;
  const call = async <T>(side: Side, what: string, run: () => Promise<T>): Promise<T> => {
    calls[side].push(what); await before(side, what);
    const f = fail(what, side); if (f === "no") throw new Error("away"); if (f instanceof Response) return f as T;
    const got = await run(); if (f === "lost") throw new Error("connection lost"); return got;
  };
  const asServer = (q: string, p: unknown[]) => pg.transaction(async (t) => { await t.query("select set_config('role', 'service_role', true), set_config('request.jwt.claims', '{\"role\": \"service_role\"}', true)"); return JSON.parse(JSON.stringify((await t.query<Any>(q, p)).rows)) as Any[]; });
  const rpc = (side: Side) => (fn: string, args: Record<string, unknown>) => call(side, fn, async () => { const k = Object.keys(args); return (await asServer(`select public.${fn}(${k.map((x, i) => `${x} => $${i + 1}`).join()}) as r`, k.map((x) => (x === "p_guest" || x === "p_missing" ? JSON.stringify(args[x]) : args[x]))))[0].r; });
  const answered = async (p: Promise<unknown>) => { try { return { data: await p, error: null }; } catch (error) { return { data: null, error }; } };
  /** supabase-js, as far as it's used here */
  const admin = {
    rpc: (fn: string, args: Record<string, unknown>) => answered(rpc("page")(fn, args)),
    from: (table: string) => { const where: [string, string, unknown][] = []; let put: Record<string, unknown> | null = null; const and = (o: string) => (c: string, v: unknown) => { where.push([c, o, v]); return q; };
      const run = () => { const p: unknown[] = [], at = (v: unknown) => `$${p.push(v)}`, set = put && Object.entries(put).map(([c, v]) => `${c} = ${at(v)}`).join(), its = where.map(([c, o, v]) => (v === null ? `${c} is null` : `${c} ${o} ${at(v)}`)).join(" and ");
        return answered(call("page", put ? "update" : "select", () => asServer(put ? `update public.${table} set ${set} where ${its} returning *` : `select * from public.${table} where ${its}`, p))); };
      const q: Any = { select: () => q, update: (x: Record<string, unknown>) => { put = x; return q; }, eq: and("="), is: and("is"), gt: and(">"), limit: () => q, then: (a: Any, b: Any) => run().then(a, b) }; return q; },
  };
  const J = (b: unknown, status = 200) => new Response(status === 204 ? null : JSON.stringify(b), { status }), ms = (t: Raw) => Date.parse(/Z$/.test(t.dateTime) ? t.dateTime : `${t.dateTime}Z`);
  const fetchOf = (side: Side) => (async (url: string | URL, init: RequestInit = {}) => {
    const u = new URL(String(url)), m = init.method ?? "GET", path = decodeURIComponent(u.pathname), body = init.body ? JSON.parse(String(init.body)) as Raw : {}, google = u.host === "www.googleapis.com", who = String((init.headers as Raw)?.Authorization ?? "").slice(7);
    return await call(side, `${m} ${path.replace(/^\/(calendar\/v3|v1\.0\/me)/, "")}`, async () => {
      const mail = (id: string, what: "invited" | "cancelled" | "changed") => { if (!google || u.searchParams.get("sendUpdates") === "all") mails.push({ id, what }); };
      if (path.endsWith("/calendarList")) return J({ items: [{ id: "work" }, { id: "home" }].filter((c) => !hides(who, c.id)) });
      if (path.endsWith("/calendars")) return J({ value: [{ id: "team" }, { id: "side" }] });
      if (path.endsWith("/translateExchangeIds")) return J({ value: body.inputIds.map((id: string) => ({ sourceId: id, targetId: id })) });
      const all = (cal: string) => Object.values(events).filter((e) => e.at === cal && !e.gone);
      if (path.endsWith("/freeBusy")) return J({ calendars: Object.fromEntries(body.items.map(({ id }: { id: string }) => [id, { busy: all(id).map((e) => ({ start: iso(ms(e.start)), end: iso(ms(e.end)) })) }])) });
      const [, cal, what, id, more] = /(?:\/calendars\/([^/]+))?(?:\/(events|calendarView)(?:\/([^/]+))?(?:\/(\w+))?)?$/.exec(path) ?? []; if (cal && hides(who, cal)) return J({ error: {} }, 404); if (!what) return J({ id: cal });
      if (what === "calendarView") return J({ value: all(cal).map((e) => ({ showAs: "busy", ...e })) });
      if (m === "POST" && !id) { const e = { ...body, id: body.id ?? `new${++n}`, at: cal as Place, organizer: { self: true }, isOrganizer: true, type: "singleInstance", etag: `"${++n}"` } as Any; events[e.id] = e; mail(e.id, "invited"); return J(e); }
      const e = events[id]; if (!e || (cal && e.at !== cal) || (e.gone && !google)) return J({ error: {} }, 404);
      if (m === "DELETE" || more === "cancel") { if (e.gone) return J({ error: {} }, 410); if (google && (init.headers as Raw)["If-Match"] && (init.headers as Raw)["If-Match"] !== e.etag) return J({ error: {} }, 412); e.gone = true; mail(id, "cancelled"); if (body.comment) mails[mails.length - 1].why = body.comment; return J(null, 204); }
      if (more === "move") { e.at = u.searchParams.get("destination") as Place; mail(id, "changed"); return J(e); }
      if (m === "PATCH") { if (e.gone) return J({ error: {} }, 404); Object.assign(e, body, { etag: `"${++n}"` }); mail(id, "changed"); return J(e); }
      return J(e.gone ? { ...e, status: "cancelled" } : e);
    });
  }) as typeof fetch;
  const account = (p: Place, more: Partial<Account> = {}): Account => ({ connectionId: ids[PLACES[p][1]], userId: ada, provider: PLACES[p][0], email: PLACES[p][1], token: PLACES[p][1], writes: true, ...more });
  const byId = (id: string) => account((Object.keys(PLACES) as Place[]).find((p) => ids[PLACES[p][1]] === id)!, { lasting: true });
  const deps = (): BookDeps => { const how = { fetch: fetchOf("guest") }; return {
    rpc: rpc("guest"), hit: async () => ({ allowed: true, retryAfter: 0 }), hash: async (v) => `h${v}`, token: () => TOKEN, now: () => Date.now(), user: async () => ada, site: "https://www.kanbo.co.uk", home: "https://x.supabase.co", account: async (_u, id) => byId(id),
    busyTimes: (a, who, from, to, tz) => busyTimes(a, who, from, to, { ...how, tz }), createEvent: (a, c, e, h) => createEvent(a, c, e, { ...h, ...how }), changeEvent: (a, c, r, e, h) => changeEvent(a, c, r, e, { ...h, ...how }), removeEvent: (a, c, r, h) => removeEvent(a, c, r, { ...h, ...how }),
    lookUp: (a, r, k, h) => lookUp(a, r, k, { ...h, ...how }), findNew: (a, c, k, since) => findNew(a, c, k, since, how), log: () => undefined,
  }; };
  const post = async (body: Any) => { const r = await handleBook({ method: "POST", query: new URLSearchParams(), body: JSON.stringify(body), ip: "203.0.113.7" }, deps()); return { status: r.status, ...(r.body as Any) }; };
  /** the page: "moved", or why not. a: the account it's seen through */
  const move = (to: Place, from: Place = "work", tell = true, a = account(from)) => moveRaw(a, from, "old", { account: account(to), calendarId: to, booked: booked(admin, ada, a, from, { account: account(to), calendarId: to }, fetchOf("page")), moved: along(admin, ada, a, from, to) }, { tell, fetch: fetchOf("page") })
    .then(() => "moved", (e) => { if (!(e instanceof WriteError)) throw e; return `${e.reason}: ${e.message}`; });
  const acts = { cancel: () => post({ action: "cancel", token: TOKEN, reason: "I’m ill" }), drop: () => post({ action: "drop", id: booking, reason: "I’m ill" }), move: () => post({ action: "move", token: TOKEN, start: iso(TEN + 3 * HALF) }) };
  const row = async () => (await sql("select state, cancelled_by, event_ref, starts_at, leaving, going_at, connection_id::text as conn, calendar_id from public.bookings where id = $1", booking))[0];
  const live = () => Object.values(events).filter((e) => !e.gone);

  beforeAll(async () => { pg = await freshDatabase(migrationFiles()); }, 120_000);
  afterAll(async () => { await pg?.close(); });
  const fresh = async (from: Place = "work") => {
    before = () => undefined; fail = () => null; hides = () => false; calls = { page: [], guest: [] }; n = 0;
    await sql("delete from public.bookings"); await sql("delete from public.activity");
    if (made !== from) { await sql("delete from auth.users"); ada = await makeUser(pg, "ada@people.example", "Ada"); await sql("update public.profiles set approved = true where id = $1", ada); ids = {};
    for (const [provider, email] of new Set(Object.values(PLACES))) ids[email] ??= (await sql("insert into public.calendar_connections (user_id, provider, account_email, access_token) values ($1, $2, $3, 'x') returning id::text as r", ada, provider, email))[0].r;
    link = (await sql("insert into public.booking_links (user_id, title, zone, hours, notice, connection_id, calendar_id) values ($1, 'Hello', 'UTC', $2, 0, $3, $4) returning id::text as r", ada, JSON.stringify(Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => [d, [[540, 1020]]]))), ids[PLACES[from][1]], from))[0].r; made = from; }
    booking = (await sql("insert into public.bookings (user_id, link_id, state, title, zone, connection_id, calendar_id, event_ref, secret, starts_at, ends_at, guest_name, guest_email, touched_at) values ($1, $2, 'booked', 'Hello', 'UTC', $3, $4, 'old', $5, $6, $7, 'Gus', $8, now() - interval '1 hour') returning id::text as r", ada, link, ids[PLACES[from][1]], from, `h${TOKEN}`, iso(TEN), iso(TEN + HALF), GUS))[0].r;
    const google = PLACES[from][0] === "google", at = (t: number) => ({ dateTime: google ? iso(t) : iso(t).slice(0, 19), timeZone: "UTC" });
    events = { old: { id: "old", at: from, etag: '"0"', summary: "Hello", subject: "Hello", start: at(TEN), end: at(TEN + HALF), type: "singleInstance", isOrganizer: true, organizer: { self: true }, attendees: [google ? { email: GUS } : { emailAddress: { address: GUS }, type: "required" }] } }; mails = [{ id: "old", what: "invited" }];
  };
  beforeEach(async () => { vi.spyOn(console, "warn").mockImplementation(() => undefined); await fresh(); });

  /** One side stops before its `k`-th call until the other has come to its `j`-th, or to its end; then that one waits until the first has finished.
   *  Null: it hasn't that many calls. */
  async function orders(first: Side, k: number, j: number, other: () => Promise<Any>, page: () => Promise<string>) {
    const second: Side = first === "page" ? "guest" : "page", gate = () => { let open!: () => void; const shut = new Promise<void>((r) => { open = r; }); return { shut, open }; }, one = gate(), two = gate(), there = gate(), half = gate(); let a = 0, b = 0;
    before = (side) => { if (side === first) { if (++a === k) { there.open(); return one.shut; } } else if (side === second && ++b === j) { half.open(); return two.shut; } };
    const run = { page, guest: other }, p1 = run[first](); await Promise.race([there.shut, p1]); if (a < k) return null;
    const p2 = run[second](); await Promise.race([half.shut, p2]); const all = b < j; one.open(); await p1; two.open(); await p2; before = () => undefined;
    return { said: await (first === "guest" ? p1 : p2) as Any, page: await (first === "page" ? p1 : p2) as string, all };
  }
  /** Whatever was said is so, now and after two more looks; and the guest has an invitation to the meeting there is, and to no other. */
  async function right(act: keyof typeof acts, said: Any, page: string, at: string, tell = true) {
    const now = await row(), told = said.status === 200;
    if (told && act !== "move") expect(now.state, at).toBe("cancelled");
    if (told && act === "move") expect(now.starts_at, at).toEqual(new Date(TEN + 3 * HALF));
    if (!told) expect([409, 410], `${at} ${said.error}`).toContain(said.status);
    if (now.state === "cancelled") expect(live(), at).toEqual([]);
    if (/cancelled in the meantime/.test(page)) expect(now.state, at).toBe("cancelled");
    if (page === "moved" && !now.leaving) expect(now.state === "cancelled" || now.event_ref !== "old", at).toBe(true);
    const waits = now.state === "booked" && !!now.leaving;
    await sql("update public.bookings set touched_at = now() - interval '1 hour', checked_at = null, going_at = going_at - interval '1 hour'");
    for (let i = 0; i < 2; i++) { await post({ action: "see", token: TOKEN }); await post({ action: "check" }); }
    const end = await row(); expect([end.leaving, (await sql("select count(*)::int as r from public.bookings where state = 'held'"))[0].r], at).toEqual([null, 0]);
    // (a wish that was heard is carried out; and nobody cancels what nobody wanted cancelled)
    if (act === "move") expect([end.state, end.starts_at], at).toEqual(["booked", new Date(told ? TEN + 3 * HALF : TEN)]); else if (waits || told) expect(end, at).toMatchObject({ state: "cancelled", cancelled_by: act === "drop" ? "owner" : "guest" });
    expect(live().map((e) => [e.id, ms(e.start)]), at).toEqual(end.state === "booked" ? [[end.event_ref, end.starts_at.getTime()]] : []);
    const asked = new Map(mails.filter((m) => m.what !== "changed").map((m) => [m.id, m.what])), open = [...asked].filter(([, w]) => w === "invited").map(([id]) => id);
    if (tell) expect(open, at).toEqual(live().map((e) => e.id));
    // (its owner wanted no emails: the old one goes without a word, as it ever did. That it's cancelled is said all the same, of the copy)
    else if (end.state === "cancelled") expect(mails.map((m) => m.what), at).toContain("cancelled");
  }
  const MOVES: [Place, Place][] = [["work", "home"], ["work", "team"], ["team", "home"], ["team", "side"]];

  /** every order with one stop, or with two: then the other one stops before each of its calls as well, until the first has finished */
  async function every(act: keyof typeof acts, from: Place, to: Place, twice: boolean, tell = true) {
    let many = 0;
    for (const first of ["page", "guest"] as const) for (let k = 1, more = true; more; k++) for (let j = twice ? 1 : Infinity, last = false; !last; j++) {
      await fresh(from); const r = await orders(first, k, j, acts[act], () => move(to, from, tell)); if (!r) { more = false; break; }
      const at = `${first} waits before its ${k}. call, ${calls[first][k - 1]}${twice ? `, and the other before its ${j}.` : ""}: “${r.page}”, ${r.said.status} ${r.said.reason ?? ""}`;
      await right(act, r.said, r.page, at, tell);
      many++; last = !twice || r.all;
    }
    expect(many).toBeGreaterThan(twice ? 100 : 17);
  }
  for (const act of ["cancel", "drop", "move"] as const) for (const [from, to] of MOVES) it(`${act}, while it goes from ${from} to ${to}: every order of the two`, () => every(act, from, to, false), 60_000);
  for (const act of ["cancel", "drop"] as const) it(`${act}, while it's moved without an email: it's said that it's cancelled all the same`, () => every(act, "work", "home", false, false), 60_000);
  it("with the reason that was given for it", async () => {
    before = async (_s, x) => { if (x === "DELETE /calendars/work/events/old") { before = () => undefined; await acts.cancel(); } };
    expect(await move("team")).toMatch(/^gone: This meeting was cancelled in the meantime/); expect(mails[mails.length - 1]).toEqual({ id: expect.stringMatching(/^new/), what: "cancelled", why: "I’m ill" });
  });
  it("…and of the old one too, when that was known before it went", async () => {
    before = async (_s, x) => { if (x === "POST /calendars/home/events") { before = () => undefined; await acts.cancel(); } };
    expect(await move("home", "work", false)).toMatch(/^gone: This meeting was cancelled in the meantime/); expect(live()).toEqual([]); expect(mails.filter((m) => m.id === "old").map((m) => m.what)).toEqual(["invited", "cancelled"]);
  });
  it("while somebody is just cancelling it, it isn't copied: that's said. A look that broke off holds it up for a minute and no longer", async () => {
    let said = ""; before = async (side, x) => { if (side === "guest" && x === "DELETE /calendars/work/events/old") { before = () => undefined; said = await move("home"); } };
    expect(await acts.cancel()).toMatchObject({ status: 200 }); expect(said).toBe("changed: This meeting is just being changed or cancelled. Look at it again in a minute.");
    expect(calls.page.some((c) => c.startsWith("POST"))).toBe(false); expect(live()).toEqual([]);
    await fresh(); await sql("update public.bookings set going_at = now() - interval '50 seconds'"); expect(await move("home")).toMatch(/^changed: /);
    await sql("update public.bookings set going_at = now() - interval '70 seconds'"); expect(await move("home")).toBe("moved");
  });

  describe("somebody wanted it cancelled before, and the calendar didn't take that", () => {
    /** the wish waits; `more`: what its owner has done with the event since then */
    const waiting = async (from: Place, more: () => void) => {
      await fresh(from); fail = (x, side) => (side === "guest" && (x.startsWith("DELETE") || x.endsWith("/cancel")) ? J({ error: {} }, 503) as Response : null);
      expect((await acts.cancel()).status, from).toBe(503); expect((await row()).leaving).toBe("guest"); fail = () => null; await sql("update public.bookings set going_at = null"); more();
    };
    const put = (from: Place, t: number) => { const at = (x: number) => ({ dateTime: PLACES[from][0] === "google" ? iso(x) : iso(x).slice(0, 19), timeZone: "UTC" }); Object.assign(events.old, { start: at(t), end: at(t + HALF), etag: '"later"' }); };
    const mailed = () => mails.filter((m) => m.what === "cancelled").map((m) => m.id);

    for (const [from, to] of MOVES) it(`at another time since then it's a new meeting: from ${from} to ${to} it's moved, and stays`, async () => {
      await waiting(from, () => put(from, TEN + DAY)); expect(await move(to, from)).toBe("moved");
      expect(live().map((e) => [e.at, ms(e.start)])).toEqual([[to, TEN + DAY]]); expect(mailed()).toEqual(["old"]);
      await sql("update public.bookings set checked_at = null"); expect(await post({ action: "see", token: TOKEN })).toMatchObject({ status: 200, booked: { state: "booked" } });
      expect(await row()).toMatchObject({ state: "booked", leaving: null, starts_at: new Date(TEN + DAY), calendar_id: to, going_at: null }); expect(live()).toHaveLength(1);
    });
    it("…also when only its end, or only its beginning, is another one", async () => {
      for (const [what, t] of [["end", TEN + 2 * HALF], ["start", TEN - HALF]] as const) { await waiting("work", () => { events.old[what] = { dateTime: iso(t), timeZone: "UTC" }; }); expect(await move("team"), what).toBe("moved"); expect(live(), what).toHaveLength(1); }
    });
    it("one that has begun, or is over, isn't taken out any more either", async () => {
      for (const ago of [900_000, 3 * 3_600_000]) { const then = Date.now() - ago; await waiting("work", () => put("work", then)); await sql("update public.bookings set starts_at = $1, ends_at = $2", iso(then), iso(then + HALF)); expect(await move("home"), String(ago)).toBe("moved"); expect(live().map((e) => e.at)).toEqual(["home"]); expect((await row()).going_at).toBeNull(); }
    });
    it("its owner wants no emails: then nobody hears of the old one's end, because nothing is cancelled", async () => { await waiting("work", () => put("work", TEN + DAY)); expect(await move("home", "work", false)).toBe("moved"); expect(mailed()).toEqual([]); });
    it("at the same time it's still wanted, and carried out", async () => { await waiting("work", () => undefined); expect(await move("home")).toMatch(/^gone: This meeting was cancelled in the meantime/); expect(live()).toEqual([]); expect(await row()).toMatchObject({ state: "cancelled", cancelled_by: "guest" }); });
  });

  describe("a calendar that another account of its owner's may write in too", () => {
    const people = "ada@people.example";
    /** "work" is the first account's, and is shared with the second one. What's only the second one's the first doesn't see */
    beforeEach(() => { hides = (who, cal) => who === people && cal === "home"; });
    const again = async () => { await sql("update public.bookings set checked_at = null, touched_at = now() - interval '1 hour'"); const r = await post({ action: "see", token: TOKEN }); return [r.status, r.booked?.state, !!r.booked?.unseen]; };

    for (const to of ["team", "side", "home"] as const) it(`moved through that one, to ${to}: the booking goes along, and its guest can still cancel it`, async () => {
      expect(await move(to, "work", true, account("home"))).toBe("moved"); expect(live().map((e) => e.at)).toEqual([to]);
      expect(await row()).toMatchObject({ state: "booked", conn: ids[PLACES[to][1]], calendar_id: to, event_ref: live()[0].id, going_at: null });
      for (let i = 0; i < 2; i++) expect(await again()).toEqual([200, "booked", false]);
      expect(await acts.cancel()).toMatchObject({ status: 200 }); expect(live()).toEqual([]); expect((await row()).cancelled_by).toBe("guest");
    });
    it("put into the shared one by the account it's kept with, and moved on from there through the other", async () => {
      // (only "home" is shared here: what's in "work" the second account never sees)
      hides = (who, cal) => who !== people && cal === "work"; const a = account("work"), how = { tell: true, fetch: fetchOf("page") };
      await moveRaw(a, "work", "old", { account: a, calendarId: "home", booked: booked(admin, ada, a, "work", { account: a, calendarId: "home" }, how.fetch), moved: along(admin, ada, a, "work", "home") }, how);
      expect(await row()).toMatchObject({ state: "booked", conn: ids[people], calendar_id: "home", event_ref: "old" });
      expect(await move("team", "home", true, account("home"))).toBe("moved"); expect(await row()).toMatchObject({ state: "booked", conn: ids[PLACES.team[1]], calendar_id: "team", event_ref: live()[0].id });
      expect(await again()).toEqual([200, "booked", false]); expect(await acts.cancel()).toMatchObject({ status: 200 }); expect(live()).toEqual([]); expect((await row()).cancelled_by).toBe("guest");
    });
    it("cancelled while it goes: every order of the two", async () => {
      for (const to of ["team", "home"] as const) for (const first of ["page", "guest"] as const) for (let k = 1; ; k++) {
        await fresh(); hides = (who, cal) => who === people && cal === "home"; const r = await orders(first, k, Infinity, acts.cancel, () => move(to, "work", true, account("home"))); if (!r) break;
        const at = `${to}: ${first} waits before its ${k}. call, ${calls[first][k - 1]}: “${r.page}”, ${r.said.status} ${r.said.reason ?? ""}`;
        if (to === "team") { await right("cancel", r.said, r.page, at); continue; }
        // (Google moves it itself, and it keeps its id. For the moment until the booking is told, it can't be found: then the guest hears so, and can cancel it after that)
        if (r.said.status !== 200) { expect([409, 503], at).toContain(r.said.status); expect(live(), at).toHaveLength(1); await sql("update public.bookings set touched_at = now() - interval '1 hour', checked_at = null, going_at = null"); expect((await acts.cancel()).status, at).toBe(200); }
        expect(await row(), at).toMatchObject({ state: "cancelled", cancelled_by: "guest" }); expect(live(), at).toEqual([]);
      }
    }, 60_000);
    it("the old one won't go: the booking is where it was again, under the account it's kept with", async () => {
      fail = (x) => (x.startsWith("DELETE /calendars/work") ? J({ error: {} }, 403) as Response : null); expect(await move("team", "work", true, account("home"))).not.toBe("moved");
      expect(live().map((e) => e.id)).toEqual(["old"]); expect(await row()).toMatchObject({ state: "booked", conn: ids[people], calendar_id: "work", event_ref: "old", going_at: null });
    });
    it("the database misses it once: it's asked again. For good: it's moved all the same, and nobody is told otherwise", async () => {
      let left = 1; fail = (x, side) => (side === "page" && x === "book_follow" && left-- > 0 ? "no" : null); expect(await move("home", "work", true, account("home"))).toBe("moved"); expect((await row()).calendar_id).toBe("home");
      await fresh(); fail = (x, side) => (side === "page" && x === "book_follow" ? "no" : null); expect(await move("home", "work", true, account("home"))).toBe("moved"); expect(live().map((e) => e.at)).toEqual(["home"]);
    }, 20_000);
    it("an event of the same name in another calendar isn't it: an invitation has its organiser's id", async () => {
      await sql("update public.bookings set calendar_id = 'elsewhere'"); expect(await move("team", "work", true, account("home"))).toBe("moved"); expect(await row()).toMatchObject({ event_ref: "old", calendar_id: "elsewhere", conn: ids[people], going_at: null });
    });
    it("one that's kept in no account any more is found through this one, and has one again", async () => {
      await sql("update public.bookings set connection_id = null"); expect(await move("team", "work", true, account("home"))).toBe("moved"); expect(await row()).toMatchObject({ conn: ids[PLACES.team[1]], calendar_id: "team" });
    });
  });

  for (const how of ["no", "lost"] as const) it(`the move ends while a guest's cancellation is looking, and the database ${how === "no" ? "doesn't take it down" : "does, and nobody hears"}: it isn't called cancelled as long as it stands`, async () => {
    for (const to of ["home", "team"] as const) for (const act of ["cancel", "drop", "see"] as const) {
      await fresh(); let page = "", left = 1; fail = (x, side) => (side === "guest" && x === "book_cancel" && left-- > 0 ? how : null);
      before = async (side, x) => { if (side === "guest" && x === "GET /calendars/work/events/old") { before = () => undefined; page = await move(to); } };
      const said = act === "see" ? await (async () => { await sql("update public.bookings set checked_at = null"); return post({ action: "see", token: TOKEN }); })() : await acts[act](), at = `${to} ${act}: ${said.status} ${said.reason ?? ""} ${said.booked?.state ?? ""}`;
      expect(page, at).toBe("moved"); expect(left, at).toBeLessThan(1);
      if (act === "see") { expect([said.status, said.booked?.state], at).toEqual([200, "booked"]); expect(live(), at).toHaveLength(1); } else await right(act, said, page, at);
    }
  });
  it("…and when the booking can't be read again either, nothing is said about it", async () => {
    let page = ""; fail = (x, side) => (side === "guest" && (x === "book_cancel" || (x === "book_see" && page)) ? "no" : null);
    before = async (side, x) => { if (side === "guest" && x === "GET /calendars/work/events/old") { before = () => undefined; page = await move("home"); } };
    expect((await acts.cancel()).status).toBe(503); expect(page).toBe("moved"); expect(live()).toHaveLength(1);
  });
  for (const act of ["cancel", "move"] as const) it(`${act}: every order in which they take turns twice`, () => every(act, "work", "home", true), 90_000);

  describe("the database doesn't answer", () => {
    const real = globalThis.setTimeout, STILL = "unavailable: Kanbo couldn't move this just now, and nothing has changed. Try again in a moment.";
    let pauses: number[];
    beforeEach(() => { pauses = []; vi.stubGlobal("setTimeout", (f: () => void, t = 0) => { if (t < 2_000) pauses.push(t); return real(f, t < 2_000 ? 0 : t); }); });
    afterEach(() => { vi.unstubAllGlobals(); });
    /** so many times (the first ones of that name) it isn't done, or it's done and nobody hears */
    const deaf = (what: string, times: number, how: "no" | "lost") => { let left = times; fail = (x, side) => (side === "page" && x === what && left-- > 0 ? how : null); };
    const see = async () => { fail = () => null; await sql("update public.bookings set checked_at = null, going_at = going_at - interval '1 hour'"); const r = await post({ action: "see", token: TOKEN }); return [r.status, r.booked?.state]; };

    it("the move can't be noted: it's asked again, twice at most, with short pauses; then the copy goes, and the old one is as it was", async () => {
      for (const [times, how] of [[1, "no"], [2, "no"], [1, "lost"], [2, "lost"]] as const) {
        await fresh(); pauses = []; deaf("book_follow", times, how); expect(await move("home"), `${times} ${how}`).toBe("moved"); expect(pauses).toEqual([250, 1_000].slice(0, times));
        const b = await row(); expect(live().map((e) => e.id)).toEqual([b.event_ref]); expect([b.calendar_id, b.going_at]).toEqual(["home", null]); expect(await see()).toEqual([200, "booked"]);
      }
      for (const to of ["home", "team"] as const) for (const how of ["no", "lost"] as const) {
        await fresh(); deaf("book_follow", 99, how); expect(await move(to), how).toBe(STILL);
        expect(live().map((e) => e.id), how).toEqual(["old"]); expect(await row()).toMatchObject({ state: "booked", event_ref: "old", calendar_id: "work", going_at: null }); expect(await see()).toEqual([200, "booked"]);
        // (the guest had an invitation to the copy, and hears that that one is off)
        expect(mails.map((m) => m.what)).toEqual(["invited", "invited", "cancelled"]);
      }
    });
    it("…and when the copy can't be taken away either, that's said: it's in both", async () => {
      deaf("book_follow", 99, "no"); const was = fail; fail = (x, side) => was(x, side) ?? (x.startsWith("DELETE") ? J({ error: {} }, 403) as Response : null);
      expect(await move("home")).toBe("unavailable: Kanbo couldn't move this, and couldn't take the copy away again: it's in both calendars now. Delete the new one.");
      expect(live()).toHaveLength(2); expect(await see()).toEqual([200, "booked"]); expect((await row()).event_ref).toBe("old");
      // (no answer to that one: it may be)
      await fresh(); deaf("book_follow", 99, "no"); const again = fail; fail = (x, side) => again(x, side) ?? (x.startsWith("DELETE") ? "no" : null); expect(await move("home")).toMatch(/may be in both calendars now/);
    });
    it("the old one won't go, and that can't be noted: the copy is the booking, and stays", async () => {
      let asked = 0; fail = (x) => (x.startsWith("DELETE") ? J({ error: {} }, 403) as Response : x === "book_follow" && ++asked > 1 ? "no" : null);
      expect(await move("home")).toBe("unavailable: Kanbo couldn't finish moving this: it's in both calendars now. Delete the old one."); expect(live()).toHaveLength(2);
      expect(await see()).toEqual([200, "booked"]); expect((await row()).calendar_id).toBe("home");
    });
    it("whichever call it is, once or always, done or not: it's in one calendar, which is the booking's, and what's said is so", async () => {
      await move("home"); const asks = [...new Set(calls.page.filter((c) => !c.includes(" ")))]; expect(asks).toEqual(["select", "update", "book_follow"]);
      for (const what of asks) for (const how of ["no", "lost"] as const) for (const skip of [0, 1, 2, 3, 4]) for (const times of [1, 99]) {
        await fresh(); let before_ = skip, left = times; fail = (x, side) => (side === "page" && x === what && before_-- <= 0 && left-- > 0 ? how : null);
        const at = `${what} ${how} ${times}x after ${skip}`, said = await move("home"); expect(said === "moved" || said === STILL, `${at}: ${said}`).toBe(true); if (times === 1) expect(said, at).toBe("moved");
        const b = await row(); expect(live().map((e) => e.id), at).toEqual([b.event_ref]); expect(b.calendar_id, at).toBe(said === "moved" ? "home" : "work"); expect(await see(), at).toEqual([200, "booked"]);
      }
    });
    it("the guest's new time is let go when the booking can't be read again, and nothing is moved", async () => {
      let n = 0; fail = (x, side) => (side === "guest" && x === "book_see" && ++n === 2 ? "no" : null);
      expect(await acts.move()).toMatchObject({ status: 503 }); expect(n).toBe(2); expect((await sql("select count(*)::int as r from public.bookings where state = 'held'"))[0].r).toBe(0);
      expect(live().map((e) => ms(e.start))).toEqual([TEN]); expect(await move("home")).toBe("moved");
    });
    it("a wish that can't be written down as carried out is found so by the next look", async () => {
      before = async (_s, x) => { if (x === "DELETE /calendars/work/events/old") { before = () => undefined; expect(await acts.cancel()).toMatchObject({ status: 409, reason: "busy", booked: { leaving: "guest" } }); } };
      deaf("book_cancel", 99, "no"); expect(await move("home")).toMatch(/^gone: This meeting was cancelled in the meantime/); expect(live()).toEqual([]); expect((await row()).state).toBe("booked");
      expect(await see()).toEqual([200, "cancelled"]); expect((await row()).cancelled_by).toBe("guest");
    });
  });
  it("no links here: it's moved as it ever was. Outlook doesn't say which event it is: one that's somebody's booking stays, any other goes", async () => {
    await sql("alter table public.bookings rename to bookings_"); try { expect(await move("home")).toBe("moved"); } finally { await sql("alter table public.bookings_ rename to bookings"); }
    await fresh("team"); fail = (x) => (x.includes("translate") ? J({ error: {} }, 403) as Response : null); expect(await move("home", "team")).toMatch(/nothing has changed/); expect(live().map((e) => e.id)).toEqual(["old"]);
    events.old.attendees = []; expect(await move("home", "team")).toBe("moved");
  });
  it("a whole series that's moved isn't taken out for somebody who wants one day of it cancelled: the wish waits, and the next look says so", async () => {
    Object.assign(events.old, { recurrence: ["RRULE:FREQ=WEEKLY"] });
    before = async (_s, x) => { if (x === "DELETE /calendars/work/events/old") { before = () => undefined; await sql("update public.bookings set leaving = 'guest'"); } };
    expect(await move("home")).toBe("moved"); expect(live()).toHaveLength(1); expect(await row()).toMatchObject({ state: "booked", leaving: "guest", going_at: null, calendar_id: "home" });
  });
});
