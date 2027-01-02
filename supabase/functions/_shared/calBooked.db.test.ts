// @vitest-environment node
// A booked meeting that the Calendar page moves by copying keeps its booking: the real calWrite.ts against a pretend Google and Outlook that keep
// their events, and the booking in the real database (0070, on PGlite). And a database that has never heard of bookings, where nothing changes.
import { existsSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { freshDatabase, makeUser, migrationFiles, pglitePath, type Pg } from "../../tests/pglite/harness.ts";
import type { Account } from "./calAccounts.ts";
import { booked } from "./calBooked.ts";
import { moveRaw, type How } from "./calWrite.ts";
import type { Raw } from "./calRead.ts";

// deno-lint-ignore no-explicit-any
type Any = any;
const HALF = 1_800_000, MON = Date.parse("2099-07-06T08:00:00Z"), DAY = 86_400_000, iso = (t: number) => new Date(t).toISOString();

describe.skipIf(!existsSync(pglitePath()))("a booked meeting that's copied to another calendar", () => {
  let pg: Pg, ada = "", ben = "", ids: Record<"google" | "home" | "outlook" | "bens", string>, link = "", old = false;
  const sql = async (q: string, ...p: unknown[]) => (await pg.query<Any>(q, p)).rows;
  /** as supabase-js asks: the service role, one table or one function */
  const admin = {
    from: (table: string) => { const where: [string, string, unknown][] = []; let put: Record<string, unknown> | null = null; const and = (o: string) => (c: string, v: unknown) => { where.push([c, o, v]); return q; };
      const run = async () => {
        if (old) return { data: null, error: { code: "42P01" } };
        const p: unknown[] = [], at = (v: unknown) => `$${p.push(v)}`, set = put && Object.entries(put).map(([c, v]) => `${c} = ${at(v)}`).join(), its = where.map(([c, o, v]) => (v === null ? `${c} is null` : `${c} ${o} ${at(v)}`)).join(" and ");
        const text = put ? `update public.${table} set ${set} where ${its} returning *` : `select * from public.${table} where ${its}`; said.push(put ? "update" : "select");
        try { return { data: JSON.parse(JSON.stringify(await pg.transaction(async (t) => { await t.query("select set_config('role', 'service_role', true)"); return (await t.query<Any>(text, p)).rows; }))), error: null }; } catch (error) { return { data: null, error }; }
      };
      const q: Any = { select: () => q, update: (x: Record<string, unknown>) => { put = x; return q; }, eq: and("="), is: and("is"), gt: and(">"), limit: () => q, then: (a: Any, b: Any) => run().then(a, b) }; return q; },
    rpc: async (fn: string, args: Record<string, unknown>) => { said.push(fn); const k = Object.keys(args); try { return { data: (await pg.transaction(async (t) => { await t.query("select set_config('role', 'service_role', true)"); return (await t.query<Any>(`select public.${fn}(${k.map((x, i) => `${x} => $${i + 1}`).join()}) as r`, k.map((x) => args[x]))).rows[0].r; })), error: null }; } catch (error) { return { data: null, error }; } },
  };
  let events: Record<string, Raw>, calls: string[], said: string[], refuse: RegExp | null, n: number;
  const how = { tell: true, fetch: (async (url: string | URL, init: RequestInit = {}) => {
    const u = new URL(String(url)), m = init.method ?? "GET", body = init.body ? JSON.parse(String(init.body)) as Raw : {}, google = u.host === "www.googleapis.com", path = decodeURIComponent(u.pathname); calls.push(`${m} ${path}`);
    if (refuse?.test(`${m} ${path}`)) return Response.json({ error: { message: "Forbidden" } }, { status: 403 });
    if (path.endsWith("/translateExchangeIds")) return Response.json({ value: body.inputIds.map((id: string) => ({ sourceId: id, targetId: `L-${id}` })) });
    // (everything that isn't Google's is in the one calendar)
    if (path.endsWith("/calendarView")) return Response.json({ value: Object.values(events).flatMap((e) => (e.days ?? [e]) as Raw[]).map(({ id, seriesMasterId }) => ({ id, seriesMasterId })) });
    const x = /\/events(?:\/([^/]+))?(?:\/(\w+))?$/.exec(path); if (!x) return Response.json({});
    if (m === "POST" && !x[1]) { const e: Raw = { isOrganizer: true, organizer: { self: true }, ...body, id: `new${++n}`, ...(google ? {} : { type: body.recurrence ? "seriesMaster" : "singleInstance" }) }; events[e.id] = e; return Response.json(e); }
    const e = events[x[1]] ?? (x[1].startsWith("L-") ? events[x[1].slice(2)] : undefined); if (!e) return Response.json({ error: { message: "notFound" } }, { status: 404 });
    if (x[2]) { const q = u.searchParams, in_ = (d: Raw) => Date.parse(`${d.start.dateTime}Z`) < Date.parse(q.get("endDateTime")!) && Date.parse(`${d.end.dateTime}Z`) > Date.parse(q.get("startDateTime")!); return Response.json(google ? { items: [] } : { value: (e.days ?? []).filter(in_) }); }
    if (m === "DELETE") { calls.push(`then ${await at()}`); delete events[x[1]]; return new Response(null, { status: 204 }); }
    return Response.json(e);
  }) as typeof fetch } satisfies How;
  /** where the booking is */
  const at = async () => (await sql("select event_ref, calendar_id, connection_id::text as c from public.bookings where guest_name = 'Gus'")).map((b) => `${b.event_ref} ${b.calendar_id} ${Object.entries(ids).find(([, v]) => v === b.c)?.[0]}`).join();
  const account = (which: "google" | "home" | "outlook", user = ada): Account => ({ connectionId: ids[which], userId: user, provider: which === "outlook" ? "microsoft" : "google", email: "ada@people.example", token: "t", writes: true });
  const book = async (ref: string, conn = ids.outlook, who = ada, day: number | null = null, name = "Gus", start = MON) => { await sql(`insert into public.bookings (user_id, link_id, state, title, zone, connection_id, calendar_id, event_ref, secret, starts_at, ends_at, guest_name, guest_email, series, day_at, join_url) values ($1, $2, 'booked', 'Hello', 'Europe/London', $3, 'primary', $4, $5, $6, $7, $8, 'gus@people.example', $9, $10, 'https://old.example')`, who, who === ada ? link : null, conn, ref, `s${ref}${name}`, iso(start), iso(start + HALF), name, day === null ? null : day === MON ? "first" : "day", day === null ? null : iso(day)); };
  const move = (from: Account, ref: string, to: Account, cal: string, which: How["which"] = "this", out = "primary") => moveRaw(from, out, ref, { account: to, calendarId: cal, booked: booked(admin, ada, from, out, { account: to, calendarId: cal }, how.fetch) }, { ...how, which });
  const time = (s: number, tz?: string) => ({ start: { dateTime: iso(s).slice(0, 19) + (tz ? "Z" : ""), timeZone: tz ?? "UTC" }, end: { dateTime: iso(s + HALF).slice(0, 19) + (tz ? "Z" : ""), timeZone: tz ?? "UTC" } });
  const m = (id: string, s = MON, more: Raw = {}): Raw => ({ id, subject: "Hello", isOrganizer: true, type: "singleInstance", ...time(s), originalStartTimeZone: "GMT Standard Time", ...more });
  const g = (id: string, s = MON, more: Raw = {}): Raw => ({ id, summary: "Hello", organizer: { self: true }, ...time(s, "Europe/London"), ...more });
  const weekly = { pattern: { type: "weekly", interval: 1, daysOfWeek: ["monday"], firstDayOfWeek: "monday" }, range: { type: "noEnd", startDate: "2099-07-06" } };

  beforeAll(async () => { pg = await freshDatabase(migrationFiles()); }, 120_000);
  afterAll(async () => { await pg?.close(); });
  beforeEach(async () => {
    await sql("delete from auth.users"); events = {}; calls = []; said = []; refuse = null; n = 0; old = false;
    ada = await makeUser(pg, "ada@people.example", "Ada"); ben = await makeUser(pg, "ben@people.example", "Ben");
    const add = async (who: string, p: string, e: string) => (await sql("insert into public.calendar_connections (user_id, provider, account_email, access_token) values ($1, $2, $3, 'x') returning id::text as r", who, p, e))[0].r as string;
    ids = { google: await add(ada, "google", "ada@people.example"), home: await add(ada, "google", "ada@gantry.example"), outlook: await add(ada, "microsoft", "ada@people.example"), bens: await add(ben, "microsoft", "ben@people.example") };
    link = (await sql("insert into public.booking_links (user_id, title, zone, hours, connection_id, calendar_id) values ($1, 'Hello', 'Europe/London', '{\"1\": [[540, 1020]]}', $2, 'primary') returning id::text as r", ada, ids.google))[0].r;
  });

  it("goes along to another Outlook calendar under the id that lasts, before the old one is deleted; and back again with Undo", async () => {
    events.ev = m("ev"); await book("L-ev"); const made = await move(account("outlook"), "ev", account("outlook"), "team"); expect(made.id).toBe("new1");
    expect(calls.slice(-2)).toEqual(["DELETE /v1.0/me/events/ev", "then L-new1 team outlook"]); expect(Object.keys(events)).toEqual(["new1"]);
    await move(account("outlook"), "new1", account("outlook"), "primary", "this", "team"); expect(await at()).toBe("L-new2 primary outlook");
  });
  it("to another account of theirs, with the copy's own call", async () => {
    events.ev = g("ev"); await book("ev", ids.google); await move(account("google"), "ev", account("home"), "primary"); expect(await at()).toBe("new1 primary home");
    events.ev2 = m("ev2"); await sql("delete from public.bookings"); await book("L-ev2"); await move(account("outlook"), "ev2", account("google"), "work"); expect(await at()).toBe("new2 work google");
    // (a new call comes with it, where there is one; an account nobody disconnected isn't kept by its address)
    const follow_ = (join: string) => sql("select public.book_follow($1, (select id from public.bookings), 'new2', $2, 'work', 'new2', $3) as r", ada, ids.google, join); await follow_("https://new.example"); await follow_("");
    expect(await sql("select join_url, account_email from public.bookings")).toEqual([{ join_url: "https://new.example", account_email: null }]);
  });
  it("one day of a series, moved alone: only the booking for that day, which is a single meeting then; the whole series keeps its day", async () => {
    const tue = MON + 7 * DAY, day = (id: string, s: number, first: number) => m(id, s, { type: "exception", seriesMasterId: "S", originalStart: iso(first) }); events.S = m("S", MON, { type: "seriesMaster", recurrence: weekly, cancelledOccurrences: [], exceptionOccurrences: [] });
    await book("L-S", ids.outlook, ada, tue, "Gus", tue + DAY); events.a = day("a", MON, MON); await move(account("outlook"), "a", account("google"), "work"); expect(await at()).toBe("L-S primary outlook");
    events.b = day("b", tue + DAY, tue); await move(account("outlook"), "b", account("google"), "work"); expect(await at()).toBe("new2 work google"); expect(await sql("select series, day_at from public.bookings")).toEqual([{ series: null, day_at: null }]);
    await sql("delete from public.bookings"); await book("L-S", ids.outlook, ada, tue); await move(account("outlook"), "S", account("outlook"), "team", "all"); expect(await at()).toBe("L-new3 team outlook"); expect(await sql("select series, day_at from public.bookings")).toEqual([{ series: "day", day_at: new Date(tue) }]);
  });
  it("…also when its hour was changed for all of them since Kanbo looked, in summer and in winter, and where the link is another day than in UTC; another day stays", async () => {
    const days = (...first: number[]) => first.map((f) => m(`i${f}`, f, { type: "occurrence", seriesMasterId: "S" })), tue = MON + 7 * DAY, hour = 3_600_000;
    for (const [was, now, zone] of [[tue, tue + 5 * hour, "Europe/London"], [Date.parse("2099-11-02T09:00:00Z"), Date.parse("2099-11-02T16:00:00Z"), "Europe/London"], [Date.parse("2099-07-14T03:30:00Z"), Date.parse("2099-07-13T20:00:00Z"), "America/New_York"]] as const) {
      await sql("delete from public.bookings"); events = {}; events.S = m("S", MON, { type: "seriesMaster", recurrence: weekly, cancelledOccurrences: [], exceptionOccurrences: [], days: days(now) });
      await book("L-S", ids.outlook, ada, was, "Gus", was); await sql("update public.bookings set zone = $1", zone);
      events.w = m("w", now + 7 * DAY, { type: "occurrence", seriesMasterId: "S" }); await move(account("outlook"), "w", account("google"), "work"); expect(await at(), zone).toBe("L-S primary outlook");
      events.o = m("o", now, { type: "occurrence", seriesMasterId: "S" }); await move(account("outlook"), "o", account("google"), "work"); expect(await at(), zone).toMatch(/^new\d+ work google$/); expect(await sql("select series from public.bookings")).toEqual([{ series: null }]);
    }
  });
  it("…and when it's the first day, and all of it was put on another weekday: the first day it has now", async () => {
    for (const to of [MON + 2 * DAY, MON - 3 * DAY]) {
      await sql("delete from public.bookings"); events = {}; events.S = m("S", to, { type: "seriesMaster", recurrence: weekly, cancelledOccurrences: [], exceptionOccurrences: [], days: [m("i", to, { type: "occurrence", seriesMasterId: "S" })] }); await book("L-S", ids.outlook, ada, MON);
      events.o = m("o", to, { type: "occurrence", seriesMasterId: "S" }); await move(account("outlook"), "o", account("google"), "work"); expect(await at()).toMatch(/^new\d+ work google$/);
    }
  });
  it("…a whole day too, by its date where the link is", async () => {
    events.a = { id: "a_1", recurringEventId: "S", summary: "Hello", organizer: { self: true }, start: { date: "2099-07-07" }, end: { date: "2099-07-08" }, originalStartTime: { date: "2099-07-07" } }; const midnight = Date.parse("2099-07-06T23:00:00Z");
    await book("S", ids.google, ada, midnight + DAY); await move(account("google"), "a", account("home"), "primary"); expect(await at()).toBe("S primary google");
    await sql("update public.bookings set day_at = $1", iso(midnight)); await move(account("google"), "a", account("home"), "primary"); expect(await at()).toBe("new2 primary home");
  });
  it("when the old one won't go, the copy is taken away again and the booking is as it was", async () => {
    const tue = MON + 7 * DAY; refuse = /^DELETE .*\/events\/(ev|a)$/;
    events.ev = m("ev"); await book("L-ev"); await expect(move(account("outlook"), "ev", account("outlook"), "team")).rejects.toThrow(); expect(Object.keys(events)).toEqual(["ev"]); expect(await at()).toBe("L-ev primary outlook");
    await sql("delete from public.bookings"); await book("L-S", ids.outlook, ada, tue, "Gus", tue + DAY); events.a = m("a", tue + DAY, { type: "exception", seriesMasterId: "S", originalStart: iso(tue) });
    await expect(move(account("outlook"), "a", account("google"), "work")).rejects.toThrow(); expect(await at()).toBe("L-S primary outlook"); expect(await sql("select series, day_at from public.bookings")).toEqual([{ series: "day", day_at: new Date(tue) }]);
  });
  it("nobody else's booking, and none into somebody else's account", async () => {
    await book("L-ev", ids.bens, ben, null, "Theirs"); events.ev = m("ev"); await move(account("outlook"), "ev", account("outlook"), "team"); expect((await sql("select event_ref from public.bookings"))[0].event_ref).toBe("L-ev");
    await book("x", ids.google); const go = (who: string, ref: string, to: string) => sql("select public.book_follow($1, (select id from public.bookings where event_ref = 'x'), $2, $3, 'c', 'y') as r", who, ref, to);
    for (const [who, ref, to] of [[ben, "x", ids.bens], [ben, "x", ids.google], [ada, "x", ids.bens], [ada, "z", ids.home]]) expect((await go(who, ref, to))[0].r).toBe(false); expect(await at()).toBe("x primary google");
  });
  it("asks Outlook nothing more when nobody booked anything there; and without booking links, or when Outlook can’t say and nobody who booked is asked to it, the move is as it ever was", async () => {
    events.ev = m("ev"); await move(account("outlook"), "ev", account("outlook"), "team"); expect([calls.some((c) => c.includes("translate")), said]).toEqual([false, ["select"]]);
    await book("L-ev2"); events.ev2 = m("ev2"); old = true; expect((await move(account("outlook"), "ev2", account("outlook"), "team")).id).toBe("new2"); expect(events.ev2).toBeUndefined();
    old = false; await sql("update public.bookings set event_ref = 'L-ev3'"); events.ev3 = m("ev3"); refuse = /translateExchangeIds$/; expect((await move(account("outlook"), "ev3", account("outlook"), "team")).id).toBe("new3"); expect([events.ev3, await at()]).toEqual([undefined, "L-ev3 primary outlook"]);
  });
});
