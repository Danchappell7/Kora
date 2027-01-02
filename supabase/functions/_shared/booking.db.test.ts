// @vitest-environment node
// 0070 (booking links) on the real database files: on what the live database has once Step 31 is done, and with every
// other update in it. Who sees and changes what, what a link may say, two people at the same moment, the limits, leaving,
// and undone. Skipped where PGlite isn't installed (supabase/tests/pglite/README.md).
import { existsSync, readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { applyFile, asPerson, freshDatabase, makeUser, migrationFiles, pglitePath, type Pg } from "../../tests/pglite/harness.ts";

const FILE = "0070_booking.sql", UNDO = new URL("../../rollback/0070_booking_undo.sql", import.meta.url);
const live = (f: string) => f.slice(0, 4) <= "0050" || /^006[1245678]/.test(f);
const HOUR = 3_600_000;
// deno-lint-ignore no-explicit-any
type Any = any;

describe.skipIf(!existsSync(pglitePath())).each([["on what the live database has", live], ["with every update in it", () => true]])("booking links, %s", (_name, take) => {
  let pg: Pg, ada = "", ben = "", conn = "", bens = "", n = 0;
  const sql = async (q: string, ...p: unknown[]) => (await pg.query<Any>(q, p)).rows;
  const one = async (q: string, ...p: unknown[]) => (await sql(q, ...p))[0]?.r;
  const as = (id: string, q: string, ...p: unknown[]) => asPerson<Any>(pg, id, q, p);
  const says = async (p: Promise<unknown>) => { try { await p; } catch (e) { return String((e as Error).message); } return "it worked"; };
  const visitor = (q: string) => pg.transaction(async (t) => {
    await t.query("select set_config('role', 'anon', true), set_config('request.jwt.claims', $1, true)", [JSON.stringify({ role: "anon" })]);
    return (await t.query<Any>(q)).rows;
  });
  const person = async (email: string) => { const id = await makeUser(pg, email, email[0].toUpperCase() + email.slice(1).split("@")[0]); await sql("update auth.users set email_confirmed_at = now() where id = $1", id); await sql("update public.profiles set approved = true, first_name = $2 where id = $1", id, email[0].toUpperCase() + email.slice(1).split("@")[0]); return id; };
  const calendar = async (id: string) => one("insert into public.calendar_connections (user_id, provider, account_email, access_token) values ($1, 'google', $2, 'x') returning id::text as r", id, `${++n}@people.example`);
  const BASE = { title: "Say hello", zone: "Europe/London", lengths: [30], hours: { 1: [[540, 1020]] }, kind: "weekly", calendar_id: "primary" };
  const add = async (id: string, more: Record<string, unknown> = {}) => {
    const row: Record<string, unknown> = { ...BASE, connection_id: id === ada ? conn : bens, ...more }, keys = Object.keys(row);
    return (await as(id, `insert into public.booking_links (${keys.join()}) values (${keys.map((_, i) => `$${i + 1}`).join()}) returning id::text as id, code`, ...keys.map((k) => (["hours", "offers", "busy"].includes(k) ? JSON.stringify(row[k]) : row[k]))))[0] as { id: string; code: string };
  };
  const at = (h: number) => new Date(Math.floor(Date.now() / HOUR) * HOUR + h * HOUR).toISOString();
  const guest = (email = `g${++n}@people.example`) => ({ name: "Gus", email, secret: `s${++n}`, note: "", answer: "", zone: "Europe/Paris" });
  const hold = async (link: string, from = at(48), to = at(49), g: Any = guest(), moves: string | null = null) =>
    one("select public.book_hold($1, $2, $3, $4, $5, $6, $7) as r", link, from, to, at(36), at(60), JSON.stringify(g), moves) as Promise<{ id?: string; no?: string }>;
  const book = async (link: string, ...rest: Any[]) => { const h = await hold(link, ...rest as []); await one("select public.book_done($1, 'ev1', '') as r", h.id); return h.id!; };
  const page = (code: string) => one("select public.book_page($1) as r", code);

  beforeAll(async () => {
    pg = await freshDatabase(migrationFiles().filter((f) => f !== FILE && (take as (f: string) => boolean)(f)));
    await applyFile(pg, FILE); await applyFile(pg, FILE);
  }, 120_000);
  afterAll(async () => { await pg?.close(); });
  beforeEach(async () => {
    await sql("delete from auth.users");
    ada = await person("ada@people.example"); ben = await person("ben@people.example"); conn = await calendar(ada); bens = await calendar(ben);
  });

  describe("whose they are", () => {
    it("each sees and changes only their own, a visitor nothing at all", async () => {
      const l = await add(ada);
      expect(l.code).toMatch(/^[a-hjkmnp-z02-9]{14}$/);
      expect((await as(ada, "select code from public.booking_links")).map((r) => r.code)).toEqual([l.code]);
      expect(await as(ben, "select code from public.booking_links")).toEqual([]);
      expect(await as(ben, "update public.booking_links set title = 'x' returning id")).toEqual([]);
      expect(await as(ben, "delete from public.booking_links returning id")).toEqual([]);
      for (const t of ["booking_links", "bookings"]) expect(await says(visitor(`select * from public.${t}`))).toMatch(/permission denied/);
    });
    it("nobody makes one for somebody else, hands one over, or uses somebody else's calendar", async () => {
      const mine = await add(ada, { user_id: ben });
      expect(await one("select user_id::text as r from public.booking_links where id = $1", mine.id)).toBe(ada);
      await as(ada, "update public.booking_links set user_id = $1 where id = $2", ben, mine.id);
      expect(await one("select user_id::text as r from public.booking_links where id = $1", mine.id)).toBe(ada);
      expect(await says(add(ada, { connection_id: bens }))).toBe("Choose the calendar that bookings go in.");
      expect(await says(add(ada, { connection_id: null }))).toBe("Choose the calendar that bookings go in.");
    });
    it("who booked: read by its owner, written by the server alone, and the guest's own link isn't shown", async () => {
      const l = await add(ada); await book(l.id);
      expect(await as(ada, "select guest_name from public.bookings")).toEqual([{ guest_name: "Gus" }]);
      expect(await as(ben, "select guest_name from public.bookings")).toEqual([]);
      expect(await says(as(ada, "select secret from public.bookings"))).toMatch(/permission denied/);
      for (const q of ["update public.bookings set title = 'x'", "delete from public.bookings", `insert into public.bookings (user_id, title, starts_at, ends_at) values ('${ada}', 'x', now(), now() + interval '1 hour')`]) expect(await says(as(ada, q)), q).toMatch(/permission denied/);
    });
    it("what the server asks is closed to everybody else", async () => {
      for (const f of ["book_page('x')", "book_taken(null, now(), now())", "book_hold(null, now(), now(), now(), now(), '{}')", "book_done(null, '')", "book_release(null)", "book_see('x')", "book_cancel(null)", "book_leave(null, null, null)", "book_stays(null, null)", "book_go(null, null)", "book_keep(null, null)", "book_trouble(null, null)", "book_code()", "book_address('x')"]) {
        expect(await says(as(ada, `select public.${f}`)), f).toMatch(/permission denied/);
        expect(await says(visitor(`select public.${f}`)), f).toMatch(/permission denied/);
      }
    });
    it("somebody who waits, or is suspended, can't make one; and theirs takes no bookings", async () => {
      const l = await add(ada);
      expect((await page(l.code)).state).toBe("ok");
      await sql("update public.profiles set suspended = true where id = $1", ada);
      expect(await says(add(ada))).toMatch(/row-level security/);
      expect((await page(l.code)).state).toBe("off");
      expect(await hold(l.id)).toEqual({ no: "off" });
      await sql("update public.profiles set suspended = false, approved = false where id = $1", ada);
      expect(await says(add(ada))).toMatch(/row-level security/);
    });
    it("somebody who came by themselves is told why not, and theirs is shut", async () => {
      const l = await add(ada);
      await sql("insert into public.door_people (user_id, address, how) values ($1, 'x', 'self')", ada);
      expect(await says(add(ada))).toBe("Booking links open once we’ve approved your account. You can ask for that in Settings, under Account.");
      await expect(add(ada)).rejects.toMatchObject({ code: "KB068" });                   // (the website shows the words of this code)
      expect((await page(l.code)).state).toBe("off");
      expect(await says(as(ada, "update public.booking_links set is_on = false where id = $1", l.id))).toBe("it worked");
    });
  });

  describe("what a link may say", () => {
    it("an address: made here, or chosen when it's free", async () => {
      expect((await add(ada, { code: " Ada-Hello " })).code).toBe("ada-hello");
      expect(await says(add(ben, { code: "ada-hello" }))).toMatch(/booking_links_code_key/);
      for (const code of ["ab", "a_b", "-ada", "ada-", "a--b", "a/b", "x".repeat(41), "é12"]) expect(await says(add(ada, { code })), code).toBe("An address has 3 to 40 letters, numbers and dashes.");
      expect(await says(add(ada, { code: "demo" }))).toBe("That address is taken. Try another one.");
    });
    it("hours, times, lengths and a zone that can be", async () => {
      for (const hours of [{}, { 1: [] }, { 7: [[1, 2]] }, { 1: [[600, 540]] }, { 1: [[0, 1441]] }, { 1: [["a", 5]] }, { 1: "x" }, [], { 1: [[1]] }]) expect(await says(add(ada, { hours })), JSON.stringify(hours)).toMatch(/Choose at least one day|Those hours don’t work/);
      for (const offers of [[], {}, [{ start: "x", end: "y" }], [{ start: at(2), end: at(1) }], [{}], [{ start: at(1), end: at(30) }]]) expect(await says(add(ada, { kind: "once", offers })), JSON.stringify(offers)).toMatch(/Choose at least one time|Those times don’t work/);
      for (const lengths of ["{}", "{4}", "{721}", "{5,5,5,5,5,5,5}", "{null}"]) expect(await says(add(ada, { lengths })), lengths).toMatch(/Choose how long/);
      for (const zone of ["Nowhere/Here", "", "UTC+3; drop", "x".repeat(70)]) expect(await says(add(ada, { zone })), zone).toBe("Choose a time zone.");
      expect(await says(add(ada, { place_kind: "place", place: "  " }))).toMatch(/Say where it is/);
      expect(await says(add(ada, { busy: [{ connection: "x", calendar: "y" }] }))).toMatch(/count as busy/);
      expect(await says(add(ada, { kind: "once", offers: [{ start: at(48), end: at(50) }], hours: { 1: [[1, 2]] } }))).toBe("it worked");
    });
    it("fifty for one person", async () => {
      await sql("insert into public.booking_links (user_id, title, zone, hours, connection_id, calendar_id) select $1, 'x', 'UTC', '{\"1\": [[1, 2]]}', $2, 'primary' from generate_series(1, 50)", ada, conn);
      expect(await says(add(ada))).toMatch(/50 booking links/);
      expect(await says(add(ben))).toBe("it worked");
    });
    it("the server's note of a trouble stays until its owner saves the link, who can't write one", async () => {
      const l = await add(ada, { trouble: "calendar" }), trouble = () => one("select coalesce(trouble, 'none') as r from public.booking_links where id = $1", l.id);
      expect(await trouble()).toBe("none");
      await sql("select public.book_trouble($1, 'reconnect')", l.id);
      expect(await trouble()).toBe("reconnect");
      await as(ada, "update public.booking_links set title = 'Hello' where id = $1", l.id);
      expect(await trouble()).toBe("none");
    });
    it("a calendar that's disconnected shuts it, and it opens with another one", async () => {
      const l = await add(ada); await book(l.id);
      await sql("delete from public.calendar_connections where id = $1", conn);
      expect((await page(l.code)).state).toBe("off");
      expect(await one("select count(*)::int as r from public.bookings where state = 'booked'")).toBe(1);
      const other = await calendar(ada);
      await as(ada, "update public.booking_links set connection_id = $1 where id = $2", other, l.id);
      expect((await page(l.code)).state).toBe("ok");
    });
    it("that no event can be made closes it, for who has booked already not; it isn't forgotten by the server's other notes, but by its owner saving", async () => {
      const l = await add(ada), b = await book(l.id), trouble = () => one("select coalesce(trouble, 'none') as r from public.booking_links where id = $1", l.id), notes = (w: string | null) => sql("select public.book_trouble($1, $2)", l.id, w);
      for (const what of ["writing", "call"]) {
        await notes(what); expect((await page(l.code)).state).toBe("off"); expect((await hold(l.id, at(50), at(51))).no).toBe("off"); expect((await one("select public.book_see(null, $1, $2) as r", b, ada)).link.state).toBe("ok");
        for (const w of [null, "calendar", null, "reconnect", null]) { await notes(w); expect(await trouble()).toBe(what); }
        await as(ada, "update public.booking_links set title = title where id = $1", l.id); expect([await trouble(), (await page(l.code)).state]).toEqual(["none", "ok"]);
      }
    });
    it("…or when an event has really been made in that calendar, or its owner has said anew what Kanbo may do; reading it again isn't that", async () => {
      const l = await add(ada), other = await add(ada, { calendar_id: "team" }), trouble = async () => (await sql("select coalesce(trouble, 'none') as r from public.booking_links where id = any($1) order by calendar_id", [l.id, other.id])).map((r) => r.r), h = await hold(l.id);
      const shut = () => sql("select public.book_trouble(id, 'writing') from public.booking_links"); await shut();
      expect(await one("select public.book_done($1, 'ev1', '') as r", h.id)).toBe(true); expect(await trouble()).toEqual(["none", "writing"]);
      await shut(); await sql("update public.calendar_connections set access_token = 'y', expires_at = now() where id = $1", conn); expect(await trouble()).toEqual(["writing", "writing"]);
      await sql("update public.calendar_connections set scope = 'more' where id = $1", bens); expect(await trouble()).toEqual(["writing", "writing"]);
      await sql("update public.calendar_connections set scope = 'more' where id = $1", conn); expect(await trouble()).toEqual(["none", "none"]);
    });
  });

  describe("its account, disconnected and connected again", () => {
    const connect = (id: string, email: string, provider = "google") => one("insert into public.calendar_connections (user_id, provider, account_email, access_token) values ($1, $2, $3, 'x') returning id::text as r", id, provider, email);
    const where = async (table: string) => (await sql(`select connection_id::text as r from public.${table}`)).map((r) => r.r);
    it("by the same person: the link takes bookings and the ones there are can be changed, without saving anything", async () => {
      const email = await one("select account_email as r from public.calendar_connections where id = $1", conn), l = await add(ada, { busy: [{ connection: conn, calendar: "primary" }] }), b = await book(l.id); await hold(l.id, at(55), at(56));
      await sql("delete from public.calendar_connections where id = $1", conn); expect([await where("booking_links"), await where("bookings"), (await page(l.code)).state]).toEqual([[null], [null, null], "off"]);
      // (not another account of theirs, nor the same address at the other provider, nor somebody else's)
      await connect(ada, "other@people.example"); await connect(ada, email, "microsoft"); await connect(ben, email); expect([await where("booking_links"), await where("bookings")]).toEqual([[null], [null, null]]);
      const again = await connect(ada, email.toUpperCase()); expect([await where("booking_links"), await where("bookings"), (await page(l.code)).state]).toEqual([[again], [again, again], "ok"]);
      expect(await one("select count(*)::int as r from public.bookings where account_email is not null or account_provider is not null")).toBe(0);
      expect((await one("select public.book_due($1) as r", l.id)).map((x: Any) => [x.id, x.connection_id])).toEqual([[b, again]]);
    });
    it("a link that was given another calendar meanwhile keeps that; its old bookings are the old account's again", async () => {
      const email = await one("select account_email as r from public.calendar_connections where id = $1", conn), l = await add(ada), other = await calendar(ada); await book(l.id);
      await sql("delete from public.calendar_connections where id = $1", conn); await as(ada, "update public.booking_links set connection_id = $1 where id = $2", other, l.id);
      const again = await connect(ada, email); expect([await where("booking_links"), await where("bookings")]).toEqual([[other], [again]]);
    });
    it("an account Kanbo has no address of is nobody's to find again, and nobody writes the address themselves", async () => {
      const l = await add(ada, { account_provider: "google", account_email: "ben@people.example" }); await book(l.id); await sql("update public.calendar_connections set account_email = '' where id = $1", conn);
      await as(ada, "update public.booking_links set account_provider = 'google', account_email = 'ben@people.example' where id = $1", l.id); expect(await sql("select account_provider as p, account_email as e from public.booking_links")).toEqual([{ p: null, e: null }]);
      await sql("delete from public.calendar_connections where id = $1", conn); await connect(ada, ""); await connect(ada, "ben@people.example"); expect([await where("booking_links"), await where("bookings")]).toEqual([[null], [null]]);
    });
  });

  describe("taking a time", () => {
    it("is held, then theirs; with nothing of the owner's but a name and a picture", async () => {
      const l = await add(ada), h = await hold(l.id);
      expect(h.id).toBeTruthy();
      expect(await one("select public.book_done($1, 'ev1', 'https://meet.example/x') as r", h.id)).toBe(true);
      expect(await sql("select state, event_ref, join_url, connection_id::text as c from public.bookings")).toEqual([{ state: "booked", event_ref: "ev1", join_url: "https://meet.example/x", c: conn }]);
      expect((await page(l.code.toUpperCase())).owner).toEqual({ name: "Ada", photo: null });
      expect(await page("nobody")).toBeNull();
    });
    it("two at once: one gets it, over all of somebody's links, with the time kept free around it", async () => {
      const l = await add(ada, { gap_before: 15, gap_after: 15 }), other = await add(ada), bensOwn = await add(ben);
      const all = await Promise.all([hold(l.id), hold(l.id), hold(other.id), hold(l.id)]);
      expect(all.filter((x) => x.id)).toHaveLength(1);
      expect(all.filter((x) => x.no === "taken")).toHaveLength(3);
      expect((await hold(l.id, at(49), at(50))).no).toBe("taken");        // (a quarter of an hour kept free)
      expect((await hold(other.id, at(49), at(50))).id).toBeTruthy();     // (none for this one: they touch)
      expect((await hold(bensOwn.id)).id).toBeTruthy();
    });
    it("one that was never finished is free again after three minutes, and can't be finished then", async () => {
      const l = await add(ada), h = await hold(l.id);
      await sql("update public.bookings set touched_at = now() - interval '4 minutes'");
      expect((await hold(l.id)).id).toBeTruthy();
      expect(await one("select public.book_done($1, 'late', '') as r", h.id)).toBe(false);
    });
    it("one whose event couldn't be made is free at once", async () => {
      const l = await add(ada), h = await hold(l.id);
      await sql("select public.book_release($1)", h.id);
      expect((await hold(l.id)).id).toBeTruthy();
    });
    it("every meeting to come stays taken where it was last seen, over all of their links, however long ago it was booked", async () => {
      const l = await add(ada), other = await add(ada), b = await book(l.id), live = async (link: string) => (await one("select public.book_taken($1, $2, $3) as r", link, at(40), at(60))).live;
      expect(await live(other.id)).toMatchObject([{ id: b, fresh: true, leaving: false }]);
      await sql("update public.bookings set touched_at = now() - interval '11 minutes'");
      expect(await live(other.id)).toMatchObject([{ id: b, fresh: false }]); expect((await hold(other.id)).no).toBe("taken");
      // (found somewhere else, it's there that counts; cancelled, nowhere)
      await sql("select public.book_at($1, $2, $3, $4)", b, at(48), at(55), at(56)); expect((await hold(other.id)).id).toBeTruthy(); expect((await hold(other.id, at(55), at(56))).no).toBe("taken");
      await sql("select public.book_cancel($1)", b); expect((await hold(other.id, at(55), at(56))).id).toBeTruthy();
    });
    it("no more than so many on a day, and once only for a link that's for one", async () => {
      const l = await add(ada, { day_max: 1 }); const first = await book(l.id);
      expect((await hold(l.id, at(50), at(51))).no).toBe("full");
      await sql("select public.book_cancel($1)", first);
      expect((await hold(l.id, at(50), at(51))).id).toBeTruthy();
      const o = await add(ada, { one_use: true }), b = await book(o.id, at(52), at(53));
      expect((await page(o.code)).state).toBe("used");
      expect((await hold(o.id, at(54), at(55))).no).toBe("used");
      expect((await hold(o.id, at(54), at(55), { zone: "UTC" }, b)).id).toBeTruthy();       // (moving it is no second one)
      // (two at the same moment, at times that don't touch)
      const p = await add(ada, { one_use: true }); expect((await hold(p.id, at(40), at(41))).id).toBeTruthy(); expect((await hold(p.id, at(45), at(46))).no).toBe("used");
    });
    it("not before now, not when it's off or over", async () => {
      const l = await add(ada);
      expect((await hold(l.id, at(-2), at(-1))).no).toBe("taken");
      await as(ada, "update public.booking_links set until = current_date - 2 where id = $1", l.id);
      expect((await hold(l.id)).no).toBe("ended");
      await as(ada, "update public.booking_links set until = null, is_on = false where id = $1", l.id);
      expect((await hold(l.id)).no).toBe("off");
      const o = await add(ada, { kind: "once", offers: [{ start: at(-5), end: at(-4) }] });
      expect((await page(o.code)).state).toBe("ended");
    });
  });

  describe("moving and cancelling", () => {
    it("moves in place, keeps its own link, and its old time is free", async () => {
      const l = await add(ada), b = await book(l.id, at(48), at(49), { ...guest(), secret: "mine" });
      expect((await hold(l.id, at(48.5), at(49.5))).no).toBe("taken");
      const h = await hold(l.id, at(48.5), at(49.5), { zone: "UTC" }, b);
      expect((await hold(l.id, at(53), at(54), {}, b)).no).toBe("busy");
      expect(await one("select public.book_done($1, '', '') as r", h.id)).toBe(true);
      expect(await sql("select id::text as id, state, moved, guest_name, event_ref from public.bookings")).toEqual([{ id: b, state: "booked", moved: 1, guest_name: "Gus", event_ref: "ev1" }]);
      const seen = await one("select public.book_see('mine') as r");
      expect(new Date(seen.starts_at).toISOString()).toBe(at(48.5));
      expect(seen).not.toHaveProperty("secret"); expect(seen).not.toHaveProperty("guest_key");
      expect(seen.link.code).toBe(l.code);
    });
    it("is found by the guest's own link, or its owner; not by anybody else, nor while it's only held", async () => {
      const l = await add(ada), h = await hold(l.id, at(48), at(49), { ...guest(), secret: "mine" });
      expect(await one("select public.book_see('mine') as r")).toBeNull();
      await sql("select public.book_done($1, 'e', '')", h.id);
      expect(await one("select public.book_see(null, $1, $2) as r", h.id, ada)).toBeTruthy();
      expect(await one("select public.book_see(null, $1, $2) as r", h.id, ben)).toBeNull();
      expect(await one("select public.book_see(null, null, $1) as r", ada)).toBeNull();
      expect(await one("select public.book_see('theirs') as r")).toBeNull();
    });
    it("a cancelled one can't be moved, and the meeting outlives its link", async () => {
      const l = await add(ada), b = await book(l.id);
      await as(ada, "delete from public.booking_links where id = $1", l.id);
      const seen = await one("select public.book_see(null, $1, $2) as r", b, ada);
      expect([seen.title, seen.link]).toEqual(["Say hello", null]);
      const k = await add(ada), c = await book(k.id, at(70), at(71));
      await sql("select public.book_leave($1, $2, 'guest', 'ill')", c, at(70)); await sql("select public.book_cancel($1)", c);
      expect((await hold(k.id, at(72), at(73), {}, c)).no).toBe("gone");
      expect(await as(ada, "select state, cancelled_by, guest_reason from public.bookings where id = $1", c)).toEqual([{ state: "cancelled", cancelled_by: "guest", guest_reason: "ill" }]);
    });
  });

  describe("not a way to send strangers email", () => {
    it("three a day for one mailbox, over everybody's links, however it's spelt and also when they're cancelled", async () => {
      const l = await add(ada), m = await add(ben);
      const b = await book(l.id, at(41), at(42), guest("ada@gmail.com")); await sql("select public.book_cancel($1)", b);
      await book(m.id, at(43), at(44), guest("a.d.a+1@gmail.com")); await book(l.id, at(45), at(46), guest("ADA@googlemail.com"));
      expect((await hold(l.id, at(50), at(51), guest("a.da@gmail.com"))).no).toBe("many");
      expect((await hold(l.id, at(50), at(51), guest("bo@gmail.com"))).id).toBeTruthy();
    });
    it("fifty a day for one link, three moves for one booking, and six emails for one address", async () => {
      const l = await add(ada);
      await sql("insert into public.bookings (user_id, link_id, state, title, zone, starts_at, ends_at, guest_key, touched_at) select $1, $2, 'cancelled', 'x', 'UTC', now(), now() + interval '1 hour', i::text, now() from generate_series(1, 50) i", ada, l.id);
      expect((await hold(l.id)).no).toBe("many");
      const m = await add(ada), b = await book(m.id);
      await sql("update public.bookings set moved = 3 where id = $1", b);
      expect((await hold(m.id, at(50), at(51), {}, b)).no).toBe("often");
      const g = guest("Ada+1@people.example"), c = await book(m.id, at(52), at(53), g); await sql("update public.bookings set mails = array_fill(now(), array[6]) where id = $1", c);
      expect((await hold(m.id, at(54), at(55), {}, c)).no).toBe("many"); expect((await hold(m.id, at(54), at(55), guest("ada@people.example"))).no).toBe("many");
      await sql("update public.bookings set mails = array_fill(now() - interval '25 hours', array[6]) where id = $1", c); expect((await hold(m.id, at(54), at(55), {}, c)).id).toBeTruthy();
    });
  });

  const told = async () => (await as(ada, "select task_title, detail from public.activity where kind = 'booking' order by created_at, ctid")).map((r) => `${r.task_title}: ${r.detail}`);
  it("its owner hears of it in the Inbox, and not of what they did themselves", async () => {
    await sql("update public.profiles set notify_prefs = '{\"timezone\": \"Europe/London\"}' where id = $1", ada);
    const l = await add(ada), b = await book(l.id, "2099-07-07T09:00:00Z", "2099-07-07T09:30:00Z");
    const h = await hold(l.id, "2099-07-08T09:00:00Z", "2099-07-08T09:30:00Z", {}, b); await one("select public.book_done($1, '', '') as r", h.id);
    await sql("select public.book_leave($1, '2099-07-08T09:00:00Z', 'guest', 'I’m ill')", b); await sql("select public.book_cancel($1)", b); await sql("select public.book_cancel($1)", b);
    const c = await book(l.id, "2099-07-09T09:00:00Z", "2099-07-09T09:30:00Z"); await sql("select public.book_cancel($1)", c);
    expect(await told()).toEqual(["Say hello: Gus booked Tue 7 Jul, 10:00", "Say hello: Gus moved it to Wed 8 Jul, 10:00", "Say hello: Gus cancelled Wed 8 Jul, 10:00: I’m ill", "Say hello: Gus booked Thu 9 Jul, 10:00"]);
    expect((await sql("select meta from public.activity where detail like '%cancelled%'"))[0].meta).toEqual({ booking_id: b, event: "cancelled", at: "2099-07-08T09:00:00Z", who: "Gus", why: "I’m ill" });
  });
  it("the zone is named when it isn't known to be its owner's, and a long name is cut", async () => {
    await book((await add(ada)).id, "2099-07-07T09:00:00Z", "2099-07-07T09:30:00Z");
    await sql("update public.profiles set notify_prefs = '{\"timezone\": \"Europe/London\"}' where id = $1", ada);
    await book((await add(ada, { zone: "Asia/Tokyo" })).id, "2099-07-08T09:00:00Z", "2099-07-08T09:30:00Z"); await book((await add(ada, { zone: "Etc/GMT+5" })).id, "2099-07-09T09:00:00Z", "2099-07-09T09:30:00Z");
    await book((await add(ada, { zone: "America/New_York" })).id, "2099-07-10T09:00:00Z", "2099-07-10T09:30:00Z", { ...guest(), name: "x".repeat(80) });
    expect(await told()).toEqual(["Say hello: Gus booked Tue 7 Jul, 10:00 (London time)", "Say hello: Gus booked Wed 8 Jul, 18:00 (Tokyo time)", "Say hello: Gus booked Thu 9 Jul, 04:00 (UTC−5)", `Say hello: ${"x".repeat(39)}… booked Fri 10 Jul, 05:00 (New York time)`]);
  });
  it("whoever wants to cancel is kept quietly; its owner hears of a guest's once, when it's still there, and again only when there's more to know", async () => {
    const l = await add(ada, { zone: "UTC" }), T = "2099-07-07T09:00:00Z", b = await book(l.id, T, "2099-07-07T09:30:00Z"), leave = (by: string, why = "") => one("select public.book_leave($1, $2, $3, $4) as r", b, T, by, why), stays = (what: string) => one("select public.book_stays($1, $2) as r", b, what), line = (s: string) => `Say hello: Gus wants to cancel Tue 7 Jul, 09:00 (UTC). ${s} They wrote: I’m ill`;
    expect(await leave("guest", "I’m ill")).toEqual({ leaving: "guest", wants_out: null, reason: "", guest_reason: "I’m ill" }); await leave("guest"); expect(await told()).toHaveLength(1);
    for (let i = 0; i < 2; i++) expect(await stays("trying")).toMatchObject({ leaving: "guest", wants_out: "trying" }); expect((await told()).slice(1)).toEqual([line("Your calendar didn’t say that it’s gone, so it’s still on. Kanbo will try again, or delete it there yourself.")]);
    for (let i = 0; i < 2; i++) expect(await stays("wants")).toMatchObject({ leaving: null, wants_out: "wants" }); expect((await told()).slice(2)).toEqual([line("Kanbo can’t change your calendar just now: delete it there.")]);
    // (tried again and no better: that was said)
    await leave("guest"); await stays("trying"); await stays("wants"); expect(await told()).toHaveLength(3);
    await leave("guest"); await stays("repeats"); expect((await told()).slice(3)).toEqual([line("It’s a repeating meeting now, which Kanbo leaves to you: delete that day in your calendar.")]); expect(await as(ada, "select state, leaving, wants_out, guest_reason from public.bookings")).toEqual([{ state: "booked", leaving: null, wants_out: "repeats", guest_reason: "I’m ill" }]);
    // (its owner's own is nobody's news; not at another time than they saw, and not when it's cancelled)
    await leave("owner", "Away"); await stays("trying"); expect(await told()).toHaveLength(4); expect(await one("select public.book_leave($1, $2, 'guest', '') as r", b, at(70))).toBeNull(); await sql("select public.book_cancel($1)", b); expect(await leave("guest")).toBeNull(); expect(await stays("trying")).toEqual({});
  });
  it("both may want it, each for themselves and with their own words; it's cancelled by whoever wanted it", async () => {
    const l = await add(ada), b = await book(l.id), leave = (by: string, why = "") => sql("select public.book_leave($1, $2, $3, $4)", b, at(48), by, why), keep = (by: string) => one("select public.book_keep($1, $2) as r", b, by), is = async () => (await sql("select leaving, reason, guest_reason from public.bookings where id = $1", b))[0];
    for (const [first, then] of [["guest", "owner"], ["owner", "guest"]]) { await leave(first, first); await leave(then, then); expect(await is()).toEqual({ leaving: "both", reason: "owner", guest_reason: "guest" }); await keep(then); expect(await is()).toEqual({ leaving: first, reason: first === "owner" ? "owner" : "", guest_reason: first === "guest" ? "guest" : "" }); await keep(first); expect((await is()).leaving).toBeNull(); }
    expect(await told()).toHaveLength(1); await leave("guest", "Ill"); await leave("owner", "Away"); await sql("select public.book_stays($1, 'wants')", b); expect((await is()).leaving).toBe("owner"); expect(await keep("guest")).toBe(true); expect(await is()).toEqual({ leaving: "owner", reason: "Away", guest_reason: "" }); expect((await told()).slice(2)).toEqual([expect.stringMatching(/wants to keep/)]);
    await leave("guest", "Ill"); await sql("select public.book_cancel($1)", b); await sql("select public.book_cancel($1)", b); expect(await as(ada, "select state, cancelled_by, leaving, reason, guest_reason from public.bookings")).toEqual([{ state: "cancelled", cancelled_by: "both", leaving: null, reason: "Away", guest_reason: "Ill" }]); expect((await told()).slice(3)).toEqual([expect.stringMatching(/cancelled .*: Ill$/)]);
  });
  it("keeps the time zone its times were told in when its link goes, and takes that of the link when it's moved", async () => {
    await sql("update public.profiles set notify_prefs = '{\"timezone\": \"Europe/London\"}' where id = $1", ada); const l = await add(ada, { zone: "America/New_York" }), b = await book(l.id, "2099-07-07T09:00:00Z", "2099-07-07T09:30:00Z"), zone = () => one("select zone as r from public.bookings where id = $1", b);
    expect(await zone()).toBe("America/New_York"); await as(ada, "update public.booking_links set zone = 'Asia/Tokyo' where id = $1", l.id); expect(await zone()).toBe("America/New_York");
    const h = await hold(l.id, "2099-07-08T09:00:00Z", "2099-07-08T09:30:00Z", {}, b); await one("select public.book_done($1, '', '') as r", h.id); expect(await zone()).toBe("Asia/Tokyo");
    await as(ada, "delete from public.booking_links where id = $1", l.id); expect((await one("select public.book_see(null, $1, $2) as r", b, ada)).zone).toBe("Asia/Tokyo"); expect(((await one("select public.book_due(null, $1) as r", ada)) as { zone: string }[])[0].zone).toBe("Asia/Tokyo");
    await sql("select public.book_leave($1, '2099-07-08T09:00:00Z', 'guest', '')", b); await sql("select public.book_cancel($1)", b); expect((await told()).pop()).toBe("Say hello: Gus cancelled Wed 8 Jul, 18:00 (Tokyo time)");
  });
  describe("one that's waiting to be cancelled", () => {
    const row = async () => (await sql("select leaving, guest_reason, wants_out, going_at is not null as going from public.bookings"))[0], ok = async (q: string, ...p: unknown[]) => one(`select public.${q} as r`, ...p), NONE = { leaving: null, guest_reason: "", wants_out: null, going: false };
    it("may be taken out while it's at the time it had, by one look at a time; not once it's been kept", async () => {
      const b = await book((await add(ada)).id), T = at(48), leave = (by: string) => sql("select public.book_leave($1, $2, $3, 'Ill')", b, T, by); expect(await ok("book_go($1, $2)", b, T)).toBe(false);
      await leave("guest"); expect(await ok("book_go($1, $2)", b, at(50))).toBe(false); expect(await ok("book_go($1, $2)", b, T)).toBe(true); expect(await ok("book_go($1, $2)", b, T)).toBe(false);
      // (while it's being done nobody can take it back; once the calendar has said no, they can)
      expect(await ok("book_keep($1, 'guest')", b)).toBe(false); await ok("book_stays($1, 'trying')", b); expect(await ok("book_keep($1, 'guest')", b)).toBe(false); await ok("book_stays($1, 'trying', false)", b); expect(await ok("book_keep($1, 'owner')", b)).toBe(true); expect((await row()).leaving).toBe("guest");
      expect(await ok("book_keep($1, 'guest')", b)).toBe(true); expect(await row()).toEqual(NONE); expect(await ok("book_go($1, $2)", b, T)).toBe(false);
      expect((await told()).slice(1)).toEqual([expect.stringMatching(/Your calendar didn’t say that it’s gone/), expect.stringMatching(/^Say hello: Gus wants to keep .* after all\.$/)]);
      // (no answer came: it may still be done, for a minute)
      await leave("owner"); await ok("book_stays($1, 'trying', true)", b); expect(await ok("book_keep($1, 'owner')", b)).toBe(false); await sql("update public.bookings set going_at = now() - interval '61 seconds'"); expect(await ok("book_keep($1, 'owner')", b)).toBe(false);
      // (the guest's too stays theirs until that's known: it's seen there, and then it can be taken back)
      await leave("guest"); await ok("book_stays($1, 'wants')", b); expect(await row()).toMatchObject({ leaving: "both", wants_out: "wants", going: true }); for (const by of ["guest", "owner"]) expect(await ok("book_keep($1, $2, true)", b, by)).toBe(true); expect(await row()).toEqual(NONE);
    });
    it("the wish goes with the time: another start or end ends it, the same time doesn't, and moving it here does", async () => {
      const b = await book((await add(ada)).id), look = (s: number, e: number, was = s) => sql("select public.book_at($1, $2, $3, $4, null, false)", b, at(was), at(s), at(e)), want = async (s = 48, what = "trying") => { await sql("select public.book_leave($1, $2, 'guest', 'Ill')", b, at(s)); await sql("select public.book_stays($1, $2)", b, what); };
      await want(); await look(48, 49); expect(await row()).toMatchObject({ leaving: "guest", guest_reason: "Ill", wants_out: "trying" }); await look(48, 50); expect(await row()).toEqual(NONE);
      await want(48, "wants"); await look(51, 52, 48); expect(await row()).toEqual(NONE); await want(51, "wants"); expect((await told()).filter((x) => x.includes("Kanbo can’t change"))).toHaveLength(2);
      const l = (await sql("select link_id from public.bookings where id = $1", b))[0].link_id, h = await hold(l, at(54), at(55), {}, b); await one("select public.book_done($1, '', '') as r", h.id); expect(await row()).toEqual(NONE);
      // (one that somebody has cancelled isn't moved)
      await sql("select public.book_leave($1, $2, 'owner', '')", b, at(54)); expect((await hold(l, at(57), at(58), {}, b)).no).toBe("busy");
    });
    it("that it repeats, which day of it this is and whether that's the first are kept until it's single again; its owner sees that it does", async () => {
      const b = await book((await add(ada, { zone: "UTC" })).id), kept = async () => (await sql("select series, day_at from public.bookings"))[0], look = (series: string | null, day: string | null) => sql("select public.book_at($1, $2, $2, $3, null, false, false, 'ev1', $4, $5)", b, at(48), at(49), series, day);
      await look("first", at(24)); expect(await kept()).toEqual({ series: "first", day_at: new Date(at(24)) }); await look(null, null); expect((await kept()).series).toBe("first"); await look("day", at(24)); expect((await kept()).series).toBe("day");
      expect(await as(ada, "select series from public.bookings")).toEqual([{ series: "day" }]); expect(await says(as(ada, "select day_at from public.bookings"))).toMatch(/permission denied/);
      await look("", null); expect(await kept()).toEqual({ series: null, day_at: null });
    });
    it("what was seen of the event it was before says nothing of the one it is now", async () => {
      const b = await book((await add(ada)).id); await sql("update public.bookings set event_ref = 'ev2'"); expect(await ok("book_cancel($1, 'ev1')", b)).toBe(false); await sql("select public.book_at($1, $2, $3, $3::timestamptz + interval '1 hour', 'old', true, true, 'ev1')", b, at(48), at(70));
      expect((await sql("select state, unseen, calendar_id from public.bookings"))[0]).toEqual({ state: "booked", unseen: false, calendar_id: "primary" }); expect(await ok("book_cancel($1, 'ev2')", b)).toBe(true); expect(await ok("book_cancel($1)", b)).toBe(true);
      expect((await sql("select cancelled_by from public.bookings"))[0].cancelled_by).toBe("owner"); expect(await told()).toHaveLength(1);
    });
  });
  it("a link that's been refused an event is closed for an hour; its owner hears once a day, for each link, and can't set the clock themselves", async () => {
    const l = await add(ada), m = await add(ada, { title: "Coffee", calendar_id: "team" }), shut = (id: string, w = "writing") => sql("select public.book_trouble($1, $2)", id, w), back = (s: string) => sql("update public.booking_links set trouble_at = trouble_at - $1::interval", s), state = async () => (await page(l.code)).state;
    await shut(l.id); await shut(l.id); await shut(m.id, "call"); expect(await told()).toEqual(["Say hello: No bookings for an hour: 1@people.example didn’t take a meeting from Kanbo. Let Kanbo change it in Settings, under Calendar, or open the link and choose another one.".replace("1@", `${(await sql("select account_email as r from public.calendar_connections where id = $1", conn))[0].r.split("@")[0]}@`), "Coffee: No bookings for an hour: " + `${(await sql("select account_email as r from public.calendar_connections where id = $1", conn))[0].r} can’t make a video call. Open the link and choose a place, or none.`]);
    await back("59 minutes"); expect(await state()).toBe("off"); await back("1 minute"); expect(await state()).toBe("ok"); await shut(l.id); expect(await state()).toBe("off");
    // (saving opens it; what was told stays told; and neither is theirs to write)
    await as(ada, "update public.booking_links set title = 'Hi', trouble_at = '2099-01-01', told_at = null where id = $1", l.id); expect((await sql("select trouble, trouble_at, told_at is not null as told from public.booking_links where id = $1", l.id))[0]).toEqual({ trouble: null, trouble_at: null, told: true }); expect(await state()).toBe("ok");
    await shut(l.id); expect(await told()).toHaveLength(2); await sql("update public.booking_links set told_at = told_at - interval '25 hours'"); await shut(l.id); expect(await told()).toHaveLength(3);
    expect((await sql("select trouble_at, told_at from public.booking_links where id = $1", (await add(ada, { trouble_at: "2099-01-01", told_at: "2099-01-01" })).id))[0]).toEqual({ trouble_at: null, told_at: null });
  });
  it("since when one is there and in no calendar is kept from the first time, until it's seen again", async () => {
    const l = await add(ada), b = await book(l.id), since = async () => (await sql("select nowhere_at as r, unseen from public.bookings"))[0], look = (unseen: boolean | null, nowhere = false) => sql("select public.book_at($1, $2, $2, $3, null, $4, $5)", b, at(48), at(49), unseen, nowhere);
    await look(true, true); await sql("update public.bookings set nowhere_at = now() - interval '6 minutes'"); const first = (await since()).r; await look(true, true); await look(null); expect(await since()).toEqual({ r: first, unseen: true });
    await look(true); expect((await since()).r).toBeNull(); await look(true, true); await look(false); expect(await since()).toEqual({ r: null, unseen: false });
  });
  it("the count of the Inbox has bookings in it, until they're read", async () => {
    if (!(await one("select to_regprocedure('public.inbox_unread_for(uuid)') is not null as r"))) throw new Error("0065 is in both sets");
    await book((await add(ada)).id); const n = () => one("select public.inbox_unread_for($1) as r", ada);
    expect(await n()).toBe(1); await sql("update public.activity set read_at = now()"); expect(await n()).toBe(0);
  });
  it("what the guest said goes half a year after the meeting; the count stays", async () => {
    const l = await add(ada, { one_use: true }); await book(l.id);
    await sql("update public.bookings set starts_at = now() - interval '200 days', ends_at = now() - interval '199 days', note = 'hello'");
    await hold((await add(ada)).id);
    expect(await sql("select guest_name, guest_email, guest_key, note, state from public.bookings where link_id = $1", l.id)).toEqual([{ guest_name: "", guest_email: "", guest_key: "", note: "", state: "booked" }]);
    expect((await page(l.code)).state).toBe("used");
  });
  it("…for somebody nobody books any more too, and with it what the Inbox says of them", async () => {
    await book((await add(ada)).id); await book((await add(ben)).id);
    await sql("update public.bookings set starts_at = now() - interval '200 days', ends_at = now() - interval '199 days' where user_id = $1", ada);
    await sql("insert into public.activity (user_id, task_title, kind, detail) values ($1, 'x', 'comment', 'stays')", ada);
    expect(await one("select public.book_forget() as r")).toBe(1); expect(await one("select public.book_forget() as r")).toBe(0);
    expect(await sql("select distinct user_id::text as u, kind from public.activity where user_id in ($1, $2) order by kind", ada, ben)).toEqual([{ u: ben, kind: "booking" }, { u: ada, kind: "comment" }]);
    expect((await sql("select guest_name from public.bookings order by starts_at")).map((r) => r.guest_name)).toEqual(["", "Gus"]);
  });
  describe("a calendar that counts as busy", () => {
    const named = async (email: string) => one("insert into public.calendar_connections (user_id, provider, account_email, access_token, selected_calendars) values ($1, 'google', $2, 'x', '[{\"id\": \"fam\", \"name\": \"Family\"}]') returning id::text as r", ada, email);
    const now = async (id: string) => (await sql("select busy, trouble from public.booking_links where id = $1", id))[0], state = async (code: string) => (await page(code)).state;
    it("whose account is disconnected closes the link, and opens it when the same account comes back", async () => {
      const home = await named("home@people.example"), l = await add(ada, { busy: [{ connection: conn, calendar: "primary" }, { connection: home, calendar: "fam" }] });
      expect((await now(l.id)).busy[1]).toEqual({ connection: home, calendar: "fam", provider: "google", email: "home@people.example", name: "Family" });
      await sql("delete from public.calendar_connections where id = $1", home);
      expect([(await now(l.id)).trouble, await state(l.code), (await hold(l.id)).no]).toEqual(["gone", "off", "off"]);
      await named("other@people.example"); expect(await state(l.code)).toBe("off");
      const again = await named("Home@People.example"); expect(again).not.toBe(home);
      expect(await state(l.code)).toBe("ok"); expect(await now(l.id)).toMatchObject({ trouble: null, busy: [{ connection: conn }, { connection: again, calendar: "fam" }] });
    });
    it("is never dropped by saving something else; leaving it out is what opens the link", async () => {
      const home = await named("home@people.example"), l = await add(ada, { busy: [{ connection: home, calendar: "fam" }] }); await sql("delete from public.calendar_connections where id = $1", home);
      await as(ada, "update public.booking_links set title = 'Hello', busy = busy where id = $1", l.id); await as(ada, "update public.booking_links set is_on = true where id = $1", l.id);
      expect(await now(l.id)).toMatchObject({ trouble: "gone", busy: [{ connection: home, name: "Family" }] }); expect(await state(l.code)).toBe("off");
      // (nor does the server's own note take its place)
      await sql("select public.book_trouble($1, null)", l.id); expect((await now(l.id)).trouble).toBe("gone");
      await as(ada, "update public.booking_links set busy = '[]' where id = $1", l.id); expect([(await now(l.id)).trouble, await state(l.code)]).toEqual([null, "ok"]);
    });
    it("has to be one of their own", async () => {
      expect(await says(add(ada, { busy: [{ connection: bens, calendar: "primary" }] }))).toBe("Choose again which calendars count as busy.");
      expect(await says(add(ada, { busy: [{ connection: bens, calendar: "primary", provider: "google", email: "nobody@people.example" }] }))).toMatch(/isn’t connected any more/);
    });
    it("that can't be seen in its account is marked, and isn't any more once it can", async () => {
      const home = await named("home@people.example"), l = await add(ada, { busy: [{ connection: conn, calendar: "primary" }, { connection: home, calendar: "fam" }] });
      await sql("select public.book_trouble($1, 'calendar', $2)", l.id, JSON.stringify([{ connection: home, calendar: "fam" }]));
      expect((await now(l.id)).busy.map((b: Any) => b.missing ?? false)).toEqual([false, true]);
      await as(ada, "update public.booking_links set title = 'Hello' where id = $1", l.id); expect((await now(l.id)).trouble).toBe("calendar"); expect(await state(l.code)).toBe("ok");   // (the server looks again)
      await sql("select public.book_trouble($1, null)", l.id); expect((await now(l.id)).busy[1]).not.toHaveProperty("missing");
    });
    it("is known again in every link, and a link that was off for something else stays as it was", async () => {
      const home = await named("home@people.example"), busy = [{ connection: home, calendar: "fam" }], a = await add(ada, { busy }), b = await add(ada, { busy, is_on: false });
      await sql("delete from public.calendar_connections where id = $1", home); await named("home@people.example"); expect([await state(a.code), await state(b.code)]).toEqual(["ok", "off"]);
    });
  });
  describe("a hold whose event may be there", () => {
    const holds = (p: string, v: string) => one(`select public.book_holds(${p} => $1) as r`, v);
    it("keeps the time for ten minutes, and is handed out to be looked up, not with every visitor", async () => {
      const l = await add(ada, { one_use: true }), h = await hold(l.id, at(48), at(49), { ...guest(), secret: "mine" });
      expect([await holds("p_link", l.id), await one("select public.book_mine('mine') as r")]).toEqual([[], "held"]);
      await sql("select public.book_unsure($1)", h.id); expect(await one("select public.book_mine('mine') as r")).toBe("unsure");
      expect(await holds("p_link", l.id)).toEqual([]); await sql("update public.bookings set checked_at = now() - interval '1 minute', touched_at = now() - interval '5 minutes'");
      expect([(await page(l.code)).state, (await page(l.code)).open]).toEqual(["used", true]);
      expect(await holds("p_link", l.id)).toMatchObject([{ id: h.id, moving: false, age: 300 }]); expect(await holds("p_link", l.id)).toEqual([]); expect((await page(l.code)).open).toBe(false);
      expect(await holds("p_secret", "mine")).toHaveLength(1);   // (whose own it is isn't kept waiting)
      await sql("update public.bookings set touched_at = now() - interval '11 minutes'"); expect((await page(l.code)).state).toBe("ok");
    });
    it("…as is one that was never finished; nobody else's is, and none without its calendar", async () => {
      const l = await add(ada); await hold(l.id); await sql("update public.bookings set touched_at = now() - interval '4 minutes'");
      expect(await holds("p_user", ben)).toEqual([]); expect(await holds("p_user", ada)).toHaveLength(1);
      await hold(l.id, at(55), at(56)); expect((await sql("select 1 from public.bookings")).length).toBe(2);   // (nobody takes it away unlooked at)
      await sql("update public.bookings set checked_at = null, connection_id = null, touched_at = now() - interval '11 minutes'"); expect(await holds("p_user", ada)).toEqual([]);
      await hold(l.id, at(57), at(58)); expect((await sql("select 1 from public.bookings")).length).toBe(1);
    });
    it("can be finished late, unless somebody has the time by then", async () => {
      const l = await add(ada), a = await hold(l.id); await sql("update public.bookings set touched_at = now() - interval '20 minutes'");
      expect(await one("select public.book_done($1, 'late', '') as r", a.id)).toBe(true);
      const o = await add(ada, { one_use: true }), b = await hold(o.id, at(60), at(61)); await sql("update public.bookings set touched_at = now() - interval '20 minutes' where id = $1", b.id);
      await book(o.id, at(65), at(66)); expect(await one("select public.book_done($1, 'late', '') as r", b.id)).toBe(false);
    });
    it("letting one go never takes a booking away", async () => {
      const l = await add(ada), b = await book(l.id); await sql("select public.book_release($1, true)", b); expect((await sql("select 1 from public.bookings")).length).toBe(1);
      await sql("select public.book_release($1)", b); expect((await sql("select 1 from public.bookings")).length).toBe(0);
    });
  });
  it("what the calendar said isn't written over a move that came in between; and a move on its way isn't in its own way", async () => {
    const l = await add(ada), b = await book(l.id), start = async () => one("select starts_at as r from public.bookings where id = $1", b);
    await sql("select public.book_at($1, $2, $3, $4)", b, at(40), at(42), at(43)); expect((await start()).toISOString()).toBe(at(48));
    await sql("select public.book_at($1, $2, $3, $4)", b, at(48), at(42), at(43)); expect((await start()).toISOString()).toBe(at(42));
    await hold(l.id, at(50), at(51), {}, b); const live = async (except: string | null) => (await one("select public.book_taken($1, $2, $3, $4) as r", l.id, at(36), at(60), except)).live.length;
    expect([await live(b), await live(null)]).toEqual([0, 2]);
  });
  it("taking a booking back is for one that was made this minute", async () => {
    const l = await add(ada), a = await book(l.id), b = await book(l.id, at(50), at(51)); await sql("update public.bookings set created_at = now() - interval '1 hour' where id = $1", a);
    for (const id of [a, b]) await sql("select public.book_release($1)", id);
    expect((await sql("select id::text as id from public.bookings")).map((r) => r.id)).toEqual([a]);
  });
  it("deleting the account takes all of it along", async () => {
    await book((await add(ada)).id);
    await sql("delete from auth.users where id = $1", ada);
    expect(await sql("select 1 from public.booking_links union all select 1 from public.bookings")).toEqual([]);
  });
  it("…also when somebody who runs Kanbo deletes it, signed in as themselves", async () => {
    await book((await add(ada)).id); await sql("update public.profiles set is_admin = true where id = $1", ben);
    expect(await says(as(ben, "select public.admin_delete_user($1)", ada))).toBe("it worked"); expect(await sql("select 1 from public.booking_links union all select 1 from public.bookings")).toEqual([]);
    // (whichever of her things goes first: her calendar may go before the link that looks in it)
    const cleo = await person("cleo@people.example"), c = await calendar(cleo); await sql("insert into public.booking_links (user_id, title, zone, hours, connection_id, calendar_id) values ($1, 'x', 'UTC', '{\"1\": [[1, 2]]}', $2, 'primary')", cleo, c);
    expect(await says(pg.transaction(async (q) => { await q.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: ben, role: "authenticated" })]); await q.query("delete from public.calendar_connections where id = $1", [c]); }))).toBe("it worked");
  });
});

it.skipIf(!existsSync(pglitePath())).each([["the live set", live], ["the whole set", () => true]])("the one paste says true, twice; it needs its tables; its undo leaves nothing, twice; and then again, on %s", async (_name, take) => {
  const paste = readFileSync(new URL("../../deploy/0070-0070_one_paste.sql", import.meta.url), "utf8");
  const early = await freshDatabase(migrationFiles().filter((f) => f.slice(0, 4) <= "0044"));
  await expect(early.exec(paste)).rejects.toThrow(/^0070 needs 0011, 0041, 0045 and 0047 first\. Nothing has changed\.$/);
  await early.close();
  const pg = await freshDatabase(migrationFiles().filter((f) => f !== FILE && (take as (f: string) => boolean)(f)));
  // (with what's in them: the undo puts back the Inbox's count as 0065 has it)
  const all = async () => (await pg.query(`select 'f ' || p.oid::regprocedure || md5(p.prosrc) || coalesce(p.proacl::text, '') as r from pg_proc p where p.pronamespace = 'public'::regnamespace union all select 'c ' || relname from pg_class where relnamespace = 'public'::regnamespace union all select 't ' || tgname from pg_trigger
    union all select 'v ' || version from public.schema_migrations union all select 'p ' || policyname from pg_policies order by 1`)).rows;
  const before = await all();
  const run = async () => { for (let i = 0; i < 2; i++) {
    await pg.exec("begin"); const out = await pg.exec(paste) as { rows: unknown[] }[]; await pg.exec("commit");
    expect(out[out.length - 1].rows).toEqual([{ "0070": true, "not true": "none" }]);
  } };
  await run();
  for (let i = 0; i < 2; i++) await pg.exec(readFileSync(UNDO, "utf8"));
  expect(await all()).toEqual(before);
  await run();
  // 0065 pasted again after it takes bookings out of the count; the check says so, and this paste puts them in again
  await applyFile(pg, "0065_phone_app.sql"); const src = async () => String((await pg.query<Any>("select prosrc from pg_proc where oid = 'public.inbox_unread_for(uuid)'::regprocedure")).rows[0].prosrc);
  expect(await src()).not.toContain("'booking'"); await run(); expect(await src()).toContain("'booking'");
  await pg.close();
}, 120_000);
