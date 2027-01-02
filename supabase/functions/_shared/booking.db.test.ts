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
      for (const f of ["book_page('x')", "book_taken(null, now(), now())", "book_hold(null, now(), now(), now(), now(), '{}')", "book_done(null, '')", "book_release(null)", "book_see('x')", "book_cancel(null, 'guest')", "book_trouble(null, null)", "book_code()", "book_address('x')"]) {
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
    it("after ten minutes the calendar is asked instead, so an event deleted there gives the time back", async () => {
      const l = await add(ada); await book(l.id);
      const taken = () => one("select public.book_taken($1, $2, $3) as r", l.id, at(40), at(60));
      expect((await taken()).fresh).toHaveLength(1);
      await sql("update public.bookings set touched_at = now() - interval '11 minutes'");
      expect(await taken()).toMatchObject({ fresh: [], taken: [expect.any(String)] });
      expect((await hold(l.id)).id).toBeTruthy();
    });
    it("no more than so many on a day, and once only for a link that's for one", async () => {
      const l = await add(ada, { day_max: 1 }); const first = await book(l.id);
      expect((await hold(l.id, at(50), at(51))).no).toBe("full");
      await sql("select public.book_cancel($1, 'guest', 'ill')", first);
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
      await sql("select public.book_cancel($1, 'guest', 'ill')", c);
      expect((await hold(k.id, at(72), at(73), {}, c)).no).toBe("gone");
      expect(await as(ada, "select state, cancelled_by, reason from public.bookings where id = $1", c)).toEqual([{ state: "cancelled", cancelled_by: "guest", reason: "ill" }]);
    });
  });

  describe("not a way to send strangers email", () => {
    it("three a day for one mailbox, over everybody's links, however it's spelt and also when they're cancelled", async () => {
      const l = await add(ada), m = await add(ben);
      const b = await book(l.id, at(41), at(42), guest("ada@gmail.com")); await sql("select public.book_cancel($1, 'guest')", b);
      await book(m.id, at(43), at(44), guest("a.d.a+1@gmail.com")); await book(l.id, at(45), at(46), guest("ADA@googlemail.com"));
      expect((await hold(l.id, at(50), at(51), guest("a.da@gmail.com"))).no).toBe("many");
      expect((await hold(l.id, at(50), at(51), guest("bo@gmail.com"))).id).toBeTruthy();
    });
    it("fifty a day for one link, three moves for one booking, and six emails for one address", async () => {
      const l = await add(ada);
      await sql("insert into public.bookings (user_id, link_id, state, title, starts_at, ends_at, guest_key, touched_at) select $1, $2, 'cancelled', 'x', now(), now() + interval '1 hour', i::text, now() from generate_series(1, 50) i", ada, l.id);
      expect((await hold(l.id)).no).toBe("many");
      const m = await add(ada), b = await book(m.id);
      await sql("update public.bookings set moved = 3 where id = $1", b);
      expect((await hold(m.id, at(50), at(51), {}, b)).no).toBe("often");
      const g = guest("Ada+1@people.example"), c = await book(m.id, at(52), at(53), g); await sql("update public.bookings set mails = array_fill(now(), array[6]) where id = $1", c);
      expect((await hold(m.id, at(54), at(55), {}, c)).no).toBe("many"); expect((await hold(m.id, at(54), at(55), guest("ada@people.example"))).no).toBe("many");
      await sql("update public.bookings set mails = array_fill(now() - interval '25 hours', array[6]) where id = $1", c); expect((await hold(m.id, at(54), at(55), {}, c)).id).toBeTruthy();
    });
  });

  it("its owner hears of it in the Inbox, in the link's own time, and not of what they did themselves", async () => {
    const l = await add(ada), b = await book(l.id, "2099-07-07T09:00:00Z", "2099-07-07T09:30:00Z");
    const h = await hold(l.id, "2099-07-08T09:00:00Z", "2099-07-08T09:30:00Z", {}, b); await one("select public.book_done($1, '', '') as r", h.id);
    await sql("select public.book_cancel($1, 'guest', 'I’m ill')", b); await sql("select public.book_cancel($1, 'guest', 'again')", b);
    const c = await book(l.id, "2099-07-09T09:00:00Z", "2099-07-09T09:30:00Z"); await sql("select public.book_cancel($1, 'owner')", c);
    expect((await as(ada, "select task_title, detail from public.activity where kind = 'booking' order by created_at")).map((r) => `${r.task_title}: ${r.detail}`)).toEqual([
      "Say hello: Gus booked Tue 7 Jul, 10:00", "Say hello: Gus moved it to Wed 8 Jul, 10:00", "Say hello: Gus cancelled Wed 8 Jul, 10:00: I’m ill", "Say hello: Gus booked Thu 9 Jul, 10:00"]);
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
  it("saving a link lets go of the calendars of an account that isn't there any more, and of no other", async () => {
    const other = await calendar(ada), busy = [conn, other].map((connection) => ({ connection, calendar: "primary" })), l = await add(ada, { busy });
    const now = async () => (await one("select busy as r from public.booking_links where id = $1", l.id)).map((b: Any) => b.connection);
    expect(await now()).toEqual([conn, other]); await sql("delete from public.calendar_connections where id = $1", other); expect(await now()).toEqual([conn, other]);
    await as(ada, "update public.booking_links set title = 'Hello' where id = $1", l.id); expect(await now()).toEqual([conn]);
    expect((await one("select busy as r from public.booking_links where id = $1", (await add(ada, { busy: [{ connection: bens, calendar: "primary" }] })).id))).toEqual([]);   // (nor somebody else's)
  });
  it("what the calendar said isn't written over a move that came in between; and a move on its way isn't in its own way", async () => {
    const l = await add(ada), b = await book(l.id), start = async () => one("select starts_at as r from public.bookings where id = $1", b);
    await sql("select public.book_at($1, $2, $3, $4)", b, at(40), at(42), at(43)); expect((await start()).toISOString()).toBe(at(48));
    await sql("select public.book_at($1, $2, $3, $4)", b, at(48), at(42), at(43)); expect((await start()).toISOString()).toBe(at(42));
    await hold(l.id, at(50), at(51), {}, b); const fresh = async (except: string | null) => (await one("select public.book_taken($1, $2, $3, $4) as r", l.id, at(36), at(60), except)).fresh.length;
    expect([await fresh(b), await fresh(null)]).toEqual([0, 2]);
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
});

it.skipIf(!existsSync(pglitePath()))("the one paste says true, twice; it needs its tables; and its undo leaves nothing", async () => {
  const paste = readFileSync(new URL("../../deploy/0070-0070_one_paste.sql", import.meta.url), "utf8");
  const early = await freshDatabase(migrationFiles().filter((f) => f.slice(0, 4) <= "0044"));
  await expect(early.exec(paste)).rejects.toThrow(/^0070 needs 0011, 0041, 0045 and 0047 first\. Nothing has changed\.$/);
  await early.close();
  const pg = await freshDatabase(migrationFiles().filter((f) => f !== FILE && live(f)));
  const all = async () => (await pg.query(`select 'f ' || p.oid::regprocedure as r from pg_proc p where p.pronamespace = 'public'::regnamespace union all select 'c ' || relname from pg_class where relnamespace = 'public'::regnamespace
    union all select 'v ' || version from public.schema_migrations union all select 'p ' || policyname from pg_policies order by 1`)).rows;
  const before = await all();
  for (let i = 0; i < 2; i++) {
    await pg.exec("begin"); const out = await pg.exec(paste) as { rows: unknown[] }[]; await pg.exec("commit");
    expect(out[out.length - 1].rows).toEqual([{ "0070": true, "not true": "none" }]);
  }
  for (let i = 0; i < 2; i++) await pg.exec(readFileSync(UNDO, "utf8"));
  expect(await all()).toEqual(before);
  await pg.close();
}, 120_000);
