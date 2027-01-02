// @vitest-environment node
// 0068 (new people) on the real database files: on what the live database has once Step 30 is done, and with every other
// update in it as well; and that it stops, changing nothing, where Step 30 isn't done. Each rule as the person it's about: a stranger, somebody invited, refused, suspended, the admin, and a visitor
// who isn't signed in. Skipped where PGlite isn't installed (supabase/tests/pglite/README.md).
import { existsSync, readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { applyFile, asPerson, freshDatabase, makeUser, migrationFiles, pglitePath, type Pg } from "../../tests/pglite/harness.ts";
import { sendTaskNotice } from "./taskNotices.ts";

const live = (f: string) => f.slice(0, 4) <= "0050" || /^006[128]/.test(f);
const FILE = "0068_new_people.sql", UNDO = new URL("../../rollback/0068_new_people_undo.sql", import.meta.url);
const ASK = " You can ask for that in Settings, under Account.";
// deno-lint-ignore no-explicit-any
type Any = any;
/** What somebody who waits may write: the waiting page's. (crm_comments asks through the record it's on, whose rule asks.) */
const WAITING = ["access_requests", "crm_comments", "profiles"];

it.skipIf(!existsSync(pglitePath()))("where Step 30 isn't done, whole or in part, it stops with one sentence and changes nothing", async () => {
  for (const has of [[], ["0064", "0065", "0066"], ["0064", "0065", "0067"], ["0065", "0066", "0067"]]) {
    const pg = await freshDatabase(migrationFiles().filter((f) => f !== FILE && (live(f) || has.includes(f.slice(0, 4)))));
    const all = async () => JSON.stringify((await pg.query(`select 'f ' || p.oid::regprocedure || md5(p.prosrc) as r from pg_proc p where p.pronamespace = 'public'::regnamespace
      union all select 'c ' || c.relname from pg_class c where c.relnamespace = 'public'::regnamespace union all select 't ' || t.tgname || t.tgrelid::regclass from pg_trigger t
      union all select 'p ' || policyname || tablename from pg_policies union all select 'v ' || version from public.schema_migrations order by 1`)).rows);
    const before = await all();
    await expect(pg.exec(readFileSync(new URL(`../../migrations/${FILE}`, import.meta.url), "utf8")), has.join()).rejects.toThrow(/^Do Step 30 first\. Nothing has changed\.$/);
    await pg.exec("rollback");
    expect(await all()).toBe(before);
    await pg.close();
  }
}, 120_000);

describe.skipIf(!existsSync(pglitePath())).each([["on what the live database has after Step 30", (f: string) => live(f) || /^006[4567]/.test(f)], ["with every update in it", () => true]])("new people, %s", (name, take) => {
  const everything = name === "with every update in it";
  let pg: Pg, boss = "", olive = "", ws = "", was: Any[] = [];
  const sql = async (q: string, ...p: unknown[]) => (await pg.query<Any>(q, p)).rows;
  const one = async (q: string, ...p: unknown[]) => (await sql(q, ...p))[0]?.r;
  const as = (id: string, q: string, ...p: unknown[]) => asPerson<Any>(pg, id, q, p);
  const says = async (p: Promise<unknown>) => { try { await p; } catch (e) { return String((e as Error).message); } return "it worked"; };
  const visitor = (q: string) => pg.transaction(async (t) => {
    await t.query("select set_config('role', 'anon', true), set_config('request.jwt.claims', $1, true)", [JSON.stringify({ role: "anon" })]);
    return (await t.query<Any>(q)).rows;
  });
  const turn = (open: boolean | null, limit: number | null = null) => as(boss, "select public.admin_door_set($1, $2) as r", open, limit).then((r) => r[0].r);
  const state = () => as(boss, "select public.admin_door() as r").then((r) => r[0].r);
  const confirm = (id: string) => sql("update auth.users set email_confirmed_at = now() where id = $1", id);
  /** (this database counts in whole milliseconds, and what's older matters here) */
  const later = <T,>(x: T) => new Promise<T>((ok) => setTimeout(() => ok(x), 3));
  /** Somebody makes an account and presses the link in the email. */
  const comes = async (email: string) => { const id = await makeUser(pg, email, email[0].toUpperCase() + email.slice(1).split("@")[0]); await confirm(id); return later(id); };
  /** The account an invitation's email made (Supabase writes down that it did), once its button is pressed. */
  const comesByEmail = async (email: string) => { const id = await one("insert into auth.users (email, invited_at) values ($1, now()) returning id::text as r", email); await confirm(id); return later(id as string); };
  const isIn = (id: string) => one("select approved as r from public.profiles where id = $1", id);
  const marked = (id: string) => one("select public.door_newcomer($1) as r", id);
  const knock = (id: string) => as(id, "select public.door_knock() as r").then((r) => r[0].r);
  const space = async (id: string, called = "Gantry Works") => {
    const w = (await as(id, "insert into public.workspaces (name, owner_id) values ($1, $2) returning id::text as id", called, id))[0].id as string;
    await sql("insert into public.workspace_members (workspace_id, user_id, email, role, status) select $1, $2, email, 'owner', 'active' from auth.users where id = $2 on conflict do nothing", w, id);
    return w;
  };
  const invite = (id: string, w: string, email: string, role = "member") => as(id, "select id::text as id from public.invite_member($1::uuid, $2, '', $3)", w, email, role).then((r) => later(r[0].id as string));
  const claims = (id: string) => as(id, "select public.claim_invites() as r").then((r) => r[0].r);
  /** The link in the email of an invitation: what invite-member writes down before it sends one. */
  const link = async (member: string) => { const t = `${member}${member}`.slice(0, 43).replace(/[^a-z0-9]/g, "x"); await sql("insert into public.invite_claims (member_id, token_hash) values ($1, encode(sha256(convert_to($2, 'UTF8')), 'hex')) on conflict do nothing", member, t); return t; };
  const opens = (id: string, t: string) => as(id, "select public.claim_invite($1) as r", t).then((r) => r[0].r.status as string);
  const isMember = async (id: string, w: string) => (await sql("select 1 from public.workspace_members where workspace_id = $1 and user_id = $2 and status = 'active'", w, id)).length === 1;
  /** What invite-member asks before it sends the email. */
  const mail = (id: string, member: string) => one("select public.door_invite_mail($1, $2) as r", id, member);

  beforeAll(async () => {
    pg = await freshDatabase(migrationFiles().filter((f) => f !== FILE && take(f)));
    was = await sql("select md5(string_agg(p.prosrc, '' order by p.oid::regprocedure::text)) as r from pg_proc p where p.pronamespace = 'public'::regnamespace");
    await applyFile(pg, FILE);
    await sql("alter table storage.objects add column if not exists owner_id text");             // (as it is at Supabase)
    await sql("alter table auth.users add column if not exists invited_at timestamptz");          // (and this)
  }, 120_000);
  afterAll(async () => { await pg?.close(); });
  beforeEach(async () => {
    for (const t of ["webhook_outbox", "webhooks", "audit_events", "admin_audit", "access_requests", "approved_domains", "door_people", "door_came", "door_invited", "door_mails", "door_notices", "door_written", "content_reports"]) await sql(`delete from public.${t}`);
    await sql("delete from storage.objects"); await sql("delete from public.workspaces"); await sql("delete from auth.users"); await sql("delete from public.door_refused");
    await sql("update public.door set open = false, daily_limit = 100");
    boss = await comes("boss@people.example"); olive = await comes("olive@people.example");
    await sql("update public.profiles set approved = true, is_admin = (id = $1)", boss);
    ws = await space(olive, "Northwind Studio");
  });

  describe("off, as it arrives", () => {
    it("a new account waits, an invited one comes in, and knocking changes nothing", async () => {
      expect((await visitor("select public.door_open() as r"))[0].r).toBe(false);
      const ada = await comes("ada@people.example");
      expect([await isIn(ada), await knock(ada), await isIn(ada)]).toEqual([false, false, false]);
      await invite(olive, ws, "ana@people.example");
      const ana = await comes("ana@people.example");
      expect([await isIn(ana), await marked(ana)]).toEqual([true, false]);
      expect(await sql("select * from public.door_people")).toEqual([]);
      expect(await sql("select * from public.door_came")).toEqual([]);
    });
  });

  describe("the switch", () => {
    it("is the admin's alone, and written in their log", async () => {
      const ada = await comes("ada@people.example");
      for (const id of [olive, ada]) {
        expect(await says(as(id, "select public.admin_door_set(true, null)"))).toBe("not authorized");
        expect(await says(as(id, "select public.admin_door()"))).toBe("not authorized");
      }
      expect(await says(visitor("select public.admin_door_set(true, null)"))).toMatch(/permission denied/);
      expect(await one("select open as r from public.door")).toBe(false);
      expect(await turn(true)).toMatchObject({ open: true, limit: 100, today: 0, full: false, people: [] });
      expect(await turn(null, 40)).toMatchObject({ open: true, limit: 40 });
      expect(await sql("select detail from public.admin_audit where action = 'new_people' order by created_at")).toEqual([{ detail: "Start straight away, at most 100 a day" }, { detail: "Start straight away, at most 40 a day" }]);
      for (const n of [0, 10_001]) expect(await says(turn(null, n))).toBe("Choose a number between 1 and 10,000.");
    });

    it("the tables and what only the server may ask are closed to everybody else", async () => {
      await turn(true);
      const ada = await comes("ada@people.example");
      for (const t of ["door", "door_people", "door_came", "door_invited", "door_mails", "door_notices", "door_written", "door_refused"]) {
        for (const id of [ada, olive, boss]) expect(await says(as(id, `select * from public.${t}`)), t).toMatch(/permission denied/);
        expect(await says(visitor(`select * from public.${t}`)), t).toMatch(/permission denied/);
      }
      for (const f of ["door_approve(auth.uid())", "door_let_in(auth.uid())", "door_stop(auth.uid(), 'ai')", "door_invite_mail(auth.uid(), auth.uid())", "door_newcomer(auth.uid())", "door_count('a@people.example', true)", "door_was_refused('a@people.example')", "door_attach()"]) {
        expect(await says(as(ada, `select public.${f}`)), f).toMatch(/permission denied/);
      }
      expect(await says(visitor("select public.door_knock()"))).toMatch(/permission denied/);
      expect(await says(visitor("select public.my_door()"))).toMatch(/permission denied/);
    });
  });

  describe("on", () => {
    it("a stranger is in as soon as the address is confirmed, not before, with a space of their own", async () => {
      await turn(true);
      expect((await visitor("select public.door_open() as r"))[0].r).toBe(true);
      const ada = await makeUser(pg, "ada@people.example", "Ada");
      expect([await isIn(ada), await knock(ada)]).toEqual([false, false]);
      await confirm(ada);
      expect([await isIn(ada), await marked(ada)]).toEqual([true, true]);
      expect((await as(ada, "select public.my_door() as r"))[0].r).toEqual({ new: true, asked: false });
      await as(ada, "insert into public.tasks (user_id, title, status, priority, project_id, assignee_id) values ($1::uuid, 'Order the paint', 'todo', 'medium', 'p-personal', $1::uuid::text)", ada);
      const w = await space(ada);
      const p = (await as(ada, "insert into public.projects (user_id, owner_id, workspace_id, name) values ($1, $1, $2, 'Shop') returning id::text as id", ada, w))[0].id;
      await as(ada, "insert into public.tasks (user_id, workspace_id, title, status, priority, project_id, assignee_id) values ($1::uuid, $2, 'For the team', 'todo', 'medium', $3, $1::uuid::text)", ada, w, p);
      expect((await as(ada, "select title from public.tasks order by title")).map((t) => t.title)).toEqual(["For the team", "Order the paint"]);
    });

    it("an account that comes confirmed (Google, Apple) is in at once", async () => {
      await turn(true);
      const id = await one("insert into auth.users (email, email_confirmed_at) values ('gus@people.example', now()) returning id::text as r");
      expect([await isIn(id), await marked(id)]).toEqual([true, true]);
    });

    it("whoever waited from before comes in when they next look", async () => {
      const ada = await comes("ada@people.example");
      await turn(true);
      expect(await isIn(ada)).toBe(false);
      expect([await knock(ada), await isIn(ada), await marked(ada)]).toEqual([true, true, true]);
      expect([await knock(ada), (await state()).today]).toEqual([true, 1]);
    });

    it("turned off again, whoever is in stays in, and the next one waits", async () => {
      await turn(true);
      const ada = await comes("ada@people.example");
      await turn(false);
      const ben = await comes("ben@people.example");
      expect([await isIn(ada), await isIn(ben), await knock(ben)]).toEqual([true, false, false]);
    });

    it("the admin and somebody from an approved domain never get the mark", async () => {
      await turn(true);
      await sql("insert into public.approved_domains (domain) values ('northwind.example')");
      const dee = await comes("dee@northwind.example");
      expect([await isIn(dee), await marked(dee), await marked(boss), (await as(olive, "select public.my_door() as r"))[0].r]).toEqual([true, false, false, { new: false, asked: false }]);
    });
  });

  describe("somebody refused, or suspended", () => {
    it("suspended stays suspended, whatever they try", async () => {
      await turn(true);
      const ada = await comes("ada@people.example");
      await as(boss, "select public.admin_set_suspended($1, true)", ada);
      expect(await knock(ada)).toBe(false);
      expect(await one("select suspended as r from public.profiles where id = $1", ada)).toBe(true);
      expect((await as(ada, "select public.can_act() as r"))[0].r).toBe(false);
      expect((await state()).people).toEqual([]);
    });

    it("a new account on the address of one that was suspended waits, however it's spelt, until the admin lets that address go", async () => {
      await turn(true);
      const ada = await comes("ada.b@gmail.com");
      await as(boss, "select public.admin_set_suspended($1, true)", ada);
      await sql("delete from auth.users where id = $1", ada);
      for (const email of ["ada.b@gmail.com", "ADAB+new@googlemail.com"]) {
        const id = await comes(email);
        expect([await isIn(id), await knock(id)], email).toEqual([false, false]);
      }
      expect(await isIn(await comes("adab@people.example"))).toBe(true);
      // (nothing that's kept says who it was)
      expect(JSON.stringify(await sql("select * from public.door_refused"))).not.toMatch(/ada|gmail/);
    });

    it("so does one whose access was taken away, and one whose request was declined, also when they ask again", async () => {
      await turn(true);
      const ada = await comes("ada@people.example");
      await as(boss, "select public.admin_set_approved($1, false)", ada);
      expect([await knock(ada), await isIn(ada)]).toEqual([false, false]);
      await turn(false);
      const first = await comes("ben@people.example");
      await visitor("insert into public.access_requests (name, email) values ('Ben', 'Ben@people.example')");
      await as(boss, "update public.access_requests set status = 'declined' where email = 'ben@people.example'");
      await turn(true);
      expect([await isIn(first), await knock(first)]).toEqual([false, false]);
      // (0067 takes the request along with the account; what was said no to stays)
      await sql("delete from auth.users where id = $1", first);
      expect(await sql("select 1 from public.access_requests")).toEqual([]);
      await visitor("insert into public.access_requests (name, email) values ('Ben', 'ben+2@people.example')");
      const ben = await comes("ben+2@people.example");
      expect([await isIn(ben), await knock(ben)]).toEqual([false, false]);
      // approved after all
      await as(boss, "select public.admin_set_approved($1, true)", ben);
      expect([await isIn(ben), await marked(ben)]).toEqual([true, false]);
    });

    it("a request somebody files for a stranger's address, and the admin declines, shuts nobody out", async () => {
      await turn(true);
      const no = async (email: string) => { await visitor(`insert into public.access_requests (name, email) values ('Sam', '${email}')`); await as(boss, "update public.access_requests set status = 'declined' where status = 'pending'"); };
      await no("vera@people.example");                                        // (nobody has it yet)
      const waits = await makeUser(pg, "wim@people.example", "Wim");           // (not confirmed: whose it is isn't known)
      await no("wim@people.example");
      await turn(false); const plus = await comes("xan+work@people.example"); await turn(true);
      await no("xan@people.example");                                         // (their mailbox, another address)
      await no("olive@people.example");                                       // (in already, and known)
      expect(await sql("select 1 from public.door_refused")).toEqual([]);
      await confirm(waits);
      expect([await isIn(await comes("vera@people.example")), await isIn(waits), await knock(plus), await isIn(olive)]).toEqual([true, true, true, true]);
    });

    describe.each([[true], [false]])("suspended or taken out, the account deleted and made again; the switch is on: %s", (open) => {
      const WAYS: [string, () => Promise<unknown>][] = [
        ["their company's domain is approved", () => sql("insert into public.approved_domains (domain) values ('northwind.example')")],
        ["their request was approved long ago", () => sql("insert into public.access_requests (name, email, status) values ('Sam', 'sam@northwind.example', 'approved')")],
        ["a team had invited them before", () => invite(olive, ws, "sam@northwind.example")],
      ];
      it.each(WAYS.flatMap(([w, go]) => [["suspend", w, go], ["revoke", w, go]] as const))("%s, and %s: still out, until the admin approves them", async (how, _w, before) => {
        await turn(open);
        const row = async () => { await before(); };
        await row();
        const sam = await comes("sam@northwind.example");
        await sql("update public.profiles set approved = true where id = $1", sam);
        await as(boss, how === "suspend" ? "select public.admin_set_suspended($1, true)" : "select public.admin_set_approved($1, false)", sam);
        // (0067 takes the request along with the account: put back, as on a database without it)
        const asked = await sql("select name, email, status, created_at from public.access_requests");
        await sql("delete from auth.users where id = $1", sam);
        await sql("delete from public.access_requests where status = 'approved'");
        await sql("alter table public.access_requests disable trigger trg_door_request");
        for (const r of asked) await sql("insert into public.access_requests (name, email, status, created_at) values ($1, $2, $3, $4)", r.name, r.email, r.status, r.created_at);
        await sql("alter table public.access_requests enable trigger trg_door_request");
        const again = await comes("sam@northwind.example");
        await claims(again);
        expect([await isIn(again), await knock(again), await isIn(again)]).toEqual([false, false, false]);
        await as(boss, "select public.admin_set_approved($1, true)", again);
        expect([await isIn(again), await marked(again)]).toEqual([true, false]);
        // lifted for good
        await sql("delete from auth.users where id = $1", again);
        expect(await one("select count(*)::int as r from public.door_refused")).toBe(0);
      });

      it("the admin approves their new request instead, from the list or by the function that emails them", async () => {
        await turn(open);
        for (const way of ["list", "function"]) {
          const sam = await comes(`${way}@northwind.example`);
          await sql("update public.profiles set approved = true where id = $1", sam);
          await as(boss, "select public.admin_set_suspended($1, true)", sam);
          await sql("delete from auth.users where id = $1", sam);
          const again = await comes(`${way}@northwind.example`);
          await as(again, "insert into public.access_requests (name, email) values ('Sam', $1)", `${way}@northwind.example`);
          expect(await isIn(again)).toBe(false);
          const id = await one("select id::text as r from public.access_requests where email = $1", `${way}@northwind.example`);
          if (way === "list") await as(boss, "select public.approve_access_request($1::uuid)", id);
          else { await sql("update public.access_requests set status = 'approved' where id = $1", id); await sql("update public.profiles set approved = true where id = $1", again); }
          expect([await isIn(again), await marked(again)], way).toEqual([true, false]);
        }
      });

      it("a team the admin knows lifts it with an invitation made since; somebody with the mark doesn't", async () => {
        await turn(true);
        const ada = await comes("ada@people.example"), w = await space(ada);
        await turn(open);
        const sam = await comes("sam@northwind.example");
        await sql("update public.profiles set approved = true where id = $1", sam);
        await as(boss, "select public.admin_set_suspended($1, true)", sam);
        await sql("delete from auth.users where id = $1", sam);
        await turn(false); const ben = await comes("ben@firm.example");
        await sql("insert into public.access_requests (name, email, status) values ('Ben', 'ben@firm.example', 'declined')");
        await sql("delete from auth.users where id = $1", ben); await turn(open);
        await invite(ada, w, "sam@northwind.example"); await invite(ada, w, "ben@firm.example");
        for (const e of ["sam@northwind.example", "ben@firm.example"]) {
          const id = await comes(e);
          await claims(id);
          expect([await isIn(id), await knock(id)], e).toEqual([false, false]);
          await invite(olive, ws, e); await claims(id);
          expect([await isIn(id), await marked(id)], e).toEqual([true, false]);
        }
      });
    });

    it("approved by hand in the SQL editor, they're in as well", async () => {
      await turn(true);
      const sam = await comes("sam@people.example");
      await as(boss, "select public.admin_set_approved($1, false)", sam);
      await sql("update public.profiles set approved = true where id = $1", sam);
      expect([await isIn(sam), await one("select count(*)::int as r from public.door_refused")]).toEqual([true, 0]);
      // and put back to waiting by hand isn't a refusal: only the admin page's "Revoke access" and "Suspend" are
      await sql("update public.profiles set approved = false where id = $1", sam);
      expect([await isIn(sam), await one("select count(*)::int as r from public.door_refused")]).toEqual([false, 0]);
    });

    it("a request approved for somebody who's still suspended leaves them known", async () => {
      await turn(true);
      const sam = await comes("sam@people.example");
      await as(boss, "select public.admin_set_suspended($1, true)", sam);
      await sql("insert into public.access_requests (name, email, status) values ('Sam', 'sam@people.example', 'approved')");
      expect(await isIn(await comes("sam+2@people.example"))).toBe(false);
    });

    describe("refused before this update, and invited by a team since", () => {
      const log = (action: string, who: string, detail: string, days: number) => sql("insert into public.admin_audit (actor_id, actor_email, action, target, detail, created_at) values ($1, 'boss@people.example', $2, $3, $4, now() - make_interval(days => $5))", boss, action, who, detail, days);
      const invited = async (email: string, days: number) => { const id = await invite(olive, ws, email); await sql("update public.workspace_members set created_at = now() - make_interval(days => $1) where id = $2", days, id); };
      /** the day 0068 is pasted, on a database that knows nothing of it */
      const paste = async () => { await sql("delete from public.door_refused"); await sql("delete from public.schema_migrations where version = '0068'"); await applyFile(pg, FILE); };

      it("suspended and gone: the invitation made since brings them in, as it would have; an older one doesn't", async () => {
        await log("suspend", "zed@people.example", "Suspended", 30); await log("suspend", "yan@people.example", "Suspended", 30);
        await invited("zed@people.example", 20); await invited("yan@people.example", 40);
        await paste();
        expect([await isIn(await comes("zed@people.example")), await isIn(await comes("yan@people.example"))]).toEqual([true, false]);
      }, 60_000);

      it("still there: each refusal has the time it was made, by the log or by the request", async () => {
        const ada = await comes("ada@people.example"), rita = await comes("rita@people.example"), dee = await comes("dee@people.example"), sam = await comes("sam@people.example");
        await sql("alter table public.profiles disable trigger trg_door_suspended");
        await sql("update public.profiles set suspended = true where id = any ($1::uuid[])", [ada, sam]);
        await sql("alter table public.profiles enable trigger trg_door_suspended");
        await log("suspend", "Ada@people.example", "Suspended", 30); await log("suspend", "ada@people.example", "Suspended", 35); await log("approve", rita, "Revoked access", 25);
        await sql("insert into public.access_requests (name, email, status, created_at) values ('D', 'dee@people.example', 'declined', now() - interval '20 days')");
        await paste();
        const days = async (e: string) => one("select round(extract(epoch from now() - at) / 86400)::int as r from public.door_refused where address = public.door_key($1)", e);
        expect([await days("ada@people.example"), await days("rita@people.example"), await days("dee@people.example"), await days("sam@people.example")]).toEqual([30, 25, 20, 0]);      // (sam's was by hand: nothing says when)
        // dee's team invited her since, and she opens Kanbo now
        await invited("dee@people.example", 10);
        expect([await claims(dee), await isIn(dee)]).toEqual([1, true]);
      }, 60_000);
    });

    it("an account from before this update that was refused is known about", async () => {
      const ada = await comes("ada@people.example"), rita = await comes("rita@people.example");
      await sql("update public.profiles set suspended = true where id = $1", ada);
      await sql("insert into public.admin_audit (actor_id, actor_email, action, target, detail) values ($1, 'boss@people.example', 'approve', 'rita@people.example', 'Revoked access')", boss);
      // declined with an account of that very address; for a stranger's; and approved since
      const dee = await comes("dee@people.example"); await comes("eli+2@people.example"); const fay = await comes("fay@people.example");
      await sql("insert into public.access_requests (name, email, status, created_at) values ('D', 'Dee@people.example', 'declined', now()), ('E', 'eli@people.example', 'declined', now()), ('G', 'gil@people.example', 'declined', now()), ('F', 'fay@people.example', 'declined', now() - interval '2 days'), ('F', 'fay@people.example', 'approved', now())");
      // suspended and deleted: only the admin's log knows. One let go again, and one approved since, aren't
      const log = (action: string, who: string, detail: string, ago: number) => sql("insert into public.admin_audit (actor_id, actor_email, action, target, detail, created_at) values ($1, 'boss@people.example', $2, $3, $4, now() - make_interval(hours => $5))", boss, action, who, detail, ago);
      await log("suspend", "hal@people.example", "Suspended", 9); await log("suspend", "ivy@people.example", "Suspended", 9); await log("suspend", "ivy@people.example", "Unsuspended", 8);
      await log("suspend", "jo@people.example", "Suspended", 9); await log("approve", "jo@people.example", "Approved access", 8);
      await sql("delete from public.door_refused"); await sql("delete from public.schema_migrations where version = '0068'");
      await applyFile(pg, FILE);
      await turn(true);
      expect([await knock(rita), await knock(dee), await knock(fay)]).toEqual([false, false, true]);
      await sql("delete from auth.users where id in ($1, $2, $3)", ada, rita, dee);
      for (const e of ["ada@people.example", "rita@people.example", "dee@people.example", "hal@people.example"]) expect(await isIn(await comes(e)), e).toBe(false);
      for (const e of ["eli@people.example", "gil@people.example", "ivy@people.example", "jo@people.example"]) expect(await isIn(await comes(e)), e).toBe(true);
      // once: run again later, it adds nobody
      await sql("delete from public.door_refused");
      await applyFile(pg, FILE);
      expect(await sql("select 1 from public.door_refused")).toEqual([]);
    }, 60_000);
  });

  describe("invited", () => {
    it("by a team the admin knows: as today, and that lifts the mark of somebody who came by themselves", async () => {
      await turn(true);
      await invite(olive, ws, "ana@people.example");
      const ana = await comes("ana@people.example");
      expect([await isIn(ana), await marked(ana), await claims(ana)]).toEqual([true, false, 1]);
      const ada = await comes("ada@people.example");
      await invite(olive, ws, "ada@people.example");
      expect(await marked(ada)).toBe(true);
      expect([await claims(ada), await marked(ada)]).toEqual([1, false]);
    });

    it("by somebody who came by themselves: in, with the mark, counted, and unable to bring the next one", async () => {
      await turn(true);
      const ada = await comes("ada@people.example"), w = await space(ada);
      await invite(ada, w, "ben@people.example", "admin");
      const ben = await comesByEmail("ben@people.example");
      expect([await isIn(ben), await marked(ben), await claims(ben)]).toEqual([true, true, 1]);
      expect((await state()).people.map((p: Any) => [p.email, p.how, p.via])).toEqual(expect.arrayContaining([["ada@people.example", "self", null], ["ben@people.example", "invited", "ada@people.example"]]));
      expect((await state()).today).toBe(2);
      expect(await says(invite(ben, w, "cat@people.example"))).toBe("You can invite people once we’ve approved your account." + ASK);
      // the switch is off now: nobody new comes in by it, and in the admin's list she has brought one
      await turn(false);
      await invite(ada, w, "dan@people.example");
      const dan = await comes("dan@people.example");
      expect([await isIn(dan), await knock(dan)]).toEqual([false, false]);
      await turn(true);
      expect([await knock(dan), await marked(dan)]).toEqual([true, true]);
      expect((await state()).people.map((p: Any) => [p.email, p.brought]).sort()).toEqual([["ada@people.example", 1], ["ben@people.example", 0], ["dan@people.example", 0]]);
      await sql("update public.door_people set via = $1 where user_id = $2", ada, dan);
      // approving who brought them approves them all
      await as(boss, "select public.admin_set_approved($1, true)", ada);
      expect([await marked(ada), await marked(ben), await marked(dan)]).toEqual([false, false, false]);
    });

    it("invited by a newcomer, and here by themselves: as anybody who comes by themselves, and may invite", async () => {
      await turn(true, 4);
      const ada = await comes("ada@people.example"), w = await space(ada);
      for (const n of ["dee@firm.example", "eli@crowd.example", "fay@shop.example"]) await invite(ada, w, n);
      const dee = await comes("dee@firm.example"), own = await space(dee);
      expect([await isIn(dee), await marked(dee), await one("select how as r from public.door_people where user_id = $1", dee), (await state()).today]).toEqual([true, true, "self", 2]);
      expect(await says(invite(dee, own, "gil@people.example"))).toBe("it worked");
      // whose account the invitation's email made can't; nor can one the day had no more room for: it's in by the invitation alone
      const eli = await comesByEmail("eli@crowd.example"), w2 = await space(eli);
      expect(await says(invite(eli, w2, "hal@people.example"))).toMatch(/^You can invite people once we’ve approved your account\./);
      await comes("ivy@northwind.example"); expect(await state()).toMatchObject({ today: 4, full: true });
      const fay = await comes("fay@shop.example"), w3 = await space(fay);
      expect([await isIn(fay), await says(invite(fay, w3, "jo@people.example"))]).toEqual([true, expect.stringMatching(/^You can invite people once/)]);
    });

    it("handing the workspace to somebody the admin knows doesn't make its invitations an approval", async () => {
      await turn(true);
      const ada = await comes("ada@people.example"), w = await space(ada);
      await invite(ada, w, "ben@people.example"); await invite(ada, w, "olive@people.example", "admin");
      await claims(olive);
      expect(await isMember(olive, w)).toBe(false);
      expect(await opens(olive, await link(await one("select id::text as r from public.workspace_members where workspace_id = $1 and email = 'olive@people.example'", w)))).toBe("joined");
      const o = await one("select id::text as r from public.workspace_members where workspace_id = $1 and user_id = $2", w, olive);
      await as(ada, "select public.transfer_ownership($1::uuid, $2::uuid)", w, o);
      expect(await one("select owner_id::text as r from public.workspaces where id = $1", w)).toBe(olive);
      expect(await marked(ada)).toBe(true);
      const ben = await comes("ben@people.example");
      await claims(ben);
      expect([await isIn(ben), await marked(ben)]).toEqual([true, true]);
      // nor does deleting the account that made them
      await invite(ada, w, "cat@people.example");
      await sql("delete from auth.users where id = $1", ada);
      const cat = await comes("cat@people.example");
      await claims(cat);
      expect([await isIn(cat), await marked(cat), await marked(ben)]).toEqual([true, true, true]);     // (by herself: the switch is on)
      await turn(false);
      expect(await marked(cat)).toBe(true);
    });

    it("whoever made it is suspended, taken out or gone: it lets nobody in, with the switch on or off", async () => {
      await turn(true, 1);                                                        // (one a day: nobody else comes in by themselves)
      for (const how of ["suspended", "taken out", "gone", "off"]) {
        await sql("delete from public.door_came");
        const ada = await comes(`ada.${how.replace(" ", "")}@people.example`), w = await space(ada), email = `ben.${how.replace(" ", "")}@people.example`;
        expect(await isIn(ada)).toBe(true);
        await sql("insert into public.workspace_members (workspace_id, user_id, email, role, status) values ($1, $2, 'boss@people.example', 'owner', 'active')", w, boss);
        const id = await invite(ada, w, email);
        // (hers to somebody the admin knows since: the invitation is still the one she made)
        if (how !== "off") await sql("update public.workspaces set owner_id = $1 where id = $2", boss, w);
        if (how === "suspended") await as(boss, "select public.admin_set_suspended($1, true)", ada);
        else if (how === "taken out") await as(boss, "select public.admin_set_approved($1, false)", ada);
        else if (how === "gone") await sql("delete from auth.users where id = $1", ada);
        else await turn(false);
        expect((await sql("select 1 from public.workspace_members where id = $1", id)).length, how).toBe(1);
        const ben = await comes(email); await claims(ben);
        expect([await isIn(ben), await knock(ben)], how).toEqual([false, false]);
      }
      // and a team the admin knows brings them in still, its owner suspended or not
      const sam = "sam@people.example"; await invite(olive, ws, sam);
      expect(await isIn(await comes(sam))).toBe(true);
    });

    describe("somebody who uses Kanbo already", () => {
      it("isn't put in a newcomer's team: it waits for the link in the email, which asks", async () => {
        await turn(true);
        const ada = await comes("ada@people.example"), w = await space(ada, "Billing"), id = await invite(ada, w, "olive@people.example");
        expect([await claims(olive), await isMember(olive, w)]).toEqual([0, false]);
        expect(await one("select status as r from public.workspace_members where id = $1", id)).toBe("invited");
        // nothing of that team is hers to see, and nothing in Kanbo says she's in it
        expect((await as(olive, "select name from public.workspaces")).map((r) => r.name)).toEqual(["Northwind Studio"]);
        const t = await link(id);
        expect((await as(olive, "select public.invite_claim_info($1) as r", t))[0].r).toMatchObject({ status: "open", mine: true, workspace: "Billing" });
        expect([await opens(olive, t), await isMember(olive, w), await marked(olive)]).toEqual(["joined", true, false]);
      });

      it("somebody the admin knows invites as always", async () => {
        await turn(true);
        const cat = await comes("cat@people.example"); await as(boss, "select public.admin_set_approved($1, true)", cat);
        await invite(olive, ws, "cat@people.example");
        expect([await claims(cat), await isMember(cat, ws)]).toEqual([1, true]);
        // once the admin has approved who made it, it's as good as anybody's
        const ada = await comes("ada@people.example"), w = await space(ada);
        await invite(ada, w, "olive@people.example");
        expect(await claims(olive)).toBe(0);
        await as(boss, "select public.admin_set_approved($1, true)", ada);
        expect([await claims(olive), await isMember(olive, w)]).toEqual([1, true]);
      });

      it("nobody has approved them either: asked all the same, and again when they've left and are invited again", async () => {
        await turn(true);
        const ada = await comes("ada@people.example"), w = await space(ada), ben = await comes("ben@people.example");
        await as(ada, "insert into public.tasks (user_id, workspace_id, title, status, priority, project_id, assignee_id) values ($1::uuid, $2, 'Hers', 'todo', 'medium', 'p-personal', $1::uuid::text)", ada, w);
        for (let i = 0; i < 2; i++) {
          const id = await invite(ada, w, "ben@people.example");
          expect([await claims(ben), await isMember(ben, w), await as(ben, "select title from public.tasks")]).toEqual([0, false, []]);
          // (nothing tells her that he has an account)
          expect(await as(ada, "select status, user_id from public.workspace_members where id = $1", id)).toEqual([{ status: "invited", user_id: null }]);
          const t = await link(id);
          expect((await as(ben, "select public.invite_claim_info($1) as r", t))[0].r).toMatchObject({ status: "open", mine: true });
          expect([await opens(ben, t), await isMember(ben, w), await marked(ben)]).toEqual(["joined", true, true]);
          await as(ben, "delete from public.workspace_members where user_id = $1", ben);
          expect(await isMember(ben, w)).toBe(false);
        }
      });

      it.each([[true], [false]])("waiting from before the switch: asked as well, and still once they're approved; the switch is on: %s", async (open) => {
        const cat = await comes("cat@people.example");
        await turn(true);
        const ada = await comes("ada@people.example"), w = await space(ada), id = await invite(ada, w, "cat@people.example");
        await turn(open);
        expect([await claims(cat), await isMember(cat, w), await isIn(cat)]).toEqual([0, false, false]);
        await as(boss, "select public.admin_set_approved($1, true)", cat);
        expect([await claims(cat), await isMember(cat, w)]).toEqual([0, false]);
        expect([await opens(cat, await link(id)), await isMember(cat, w), await marked(cat)]).toEqual(["joined", true, false]);
      });

      it("their yes lets somebody in who waits while the switch is on; with it off they wait on", async () => {
        const cat = await comes("cat@people.example"), dee = await comes("dee@people.example");
        await turn(true);
        const ada = await comes("ada@people.example"), w = await space(ada), ids = [await invite(ada, w, "cat@people.example"), await invite(ada, w, "dee@people.example")];
        expect([await opens(cat, await link(ids[0])), await isIn(cat), await marked(cat)]).toEqual(["joined", true, true]);
        await turn(false);
        expect([await opens(dee, await link(ids[1])), await isIn(dee)]).toEqual(["joined", false]);
      });

      it("an account made after the invitation joins by itself: by the email's button, or made by hand. Not one the admin knows", async () => {
        await turn(true);
        const ada = await comes("ada@people.example"), w = await space(ada);
        await sql("insert into public.approved_domains (domain) values ('northwind.example')");
        for (const e of ["ben@people.example", "cat@people.example", "dee@northwind.example"]) await invite(ada, w, e);
        const ben = await comesByEmail("ben@people.example"), cat = await comes("cat@people.example"), dee = await comesByEmail("dee@northwind.example");
        expect([await claims(ben), await claims(cat), await claims(dee)]).toEqual([1, 1, 0]);
        expect([await isMember(ben, w), await isMember(cat, w), await isMember(dee, w)]).toEqual([true, true, false]);
      });

      it("one from a newcomer they've blocked is never taken by itself, whoever they are", async () => {
        await turn(true);
        const ada = await comes("ada@people.example"), w = await space(ada);
        for (const e of ["ben", "cat"]) await invite(ada, w, `${e}@people.example`);
        const ben = await comes("ben@people.example"), cat = await comes("cat@people.example");
        await sql("insert into public.user_blocks (blocker_id, blocked_id) values ($1, $2)", ben, ada);
        expect([await claims(ben), await isMember(ben, w), await claims(cat)]).toEqual([0, false, 1]);
        expect(await opens(ben, await link(await one("select id::text as r from public.workspace_members where workspace_id = $1 and email = 'ben@people.example'", w)))).toBe("joined");
        // (from somebody the admin knows: as today)
        await sql("insert into public.user_blocks (blocker_id, blocked_id) values ($1, $2)", cat, olive);
        await invite(olive, ws, "cat@people.example");
        expect(await claims(cat)).toBe(1);
      });

      it("nobody is made the owner by a newcomer, or while nobody has approved them: everybody else as today", async () => {
        await turn(true);
        const ada = await comes("ada@people.example"), w = await space(ada);
        await invite(ada, w, "ben@people.example", "admin");
        const ben = await comes("ben@people.example"); await claims(ben);
        const row = (ws_: string, who: string) => one("select id::text as r from public.workspace_members where workspace_id = $1 and user_id = $2", ws_, who);
        const give = async (by: string, ws_: string, to: string) => says(as(by, "select public.transfer_ownership($1::uuid, $2::uuid)", ws_, await row(ws_, to)));
        const NO = "They can be made the owner once we’ve approved their account. They can ask for that in Settings, under Account.";
        expect([await give(ada, w, ben), await one("select owner_id::text as r from public.workspaces where id = $1", w), await one("select role as r from public.workspace_members where user_id = $1", ben)]).toEqual([NO, ada, "admin"]);
        // somebody in her team who waits, and hasn't got the mark
        await turn(false); const cat = await comes("cat@people.example"); await turn(true, 1);
        await opens(cat, await link(await invite(ada, w, "cat@people.example"))); await sql("update public.profiles set approved = false where id = $1", cat); await sql("delete from public.door_people where user_id = $1", cat);
        expect([await isMember(cat, w), await isIn(cat), await marked(cat), await give(ada, w, cat)]).toEqual([true, false, false, NO]);
        // a team the admin knows, and somebody with the mark in it
        await sql("insert into public.workspace_members (workspace_id, user_id, email, role, status) values ($1, $2, 'ben@people.example', 'member', 'active')", ws, ben);
        expect(await give(olive, ws, ben)).toBe(NO);
        await as(boss, "select public.admin_set_approved($1, true)", ben);
        expect([await give(ada, w, ben), await give(olive, ws, ben)]).toEqual(["it worked", "it worked"]);
      });

      it("handing over as always where nobody has the mark, also to somebody who waits; and when an account goes, its team goes to the next", async () => {
        const row = async (w: string, id: string) => { await sql("insert into public.workspace_members (workspace_id, user_id, email, role, status) select $1, id, email, 'member', 'active' from auth.users where id = $2", w, id); return one("select id::text as r from public.workspace_members where workspace_id = $1 and user_id = $2", w, id); };
        const cat = await comes("cat@people.example"), m = await row(ws, cat);
        expect([await isIn(cat), await says(as(olive, "select public.transfer_ownership($1::uuid, $2::uuid)", ws, m))]).toEqual([false, "it worked"]);
        // by themselves, or by the admin from /admin
        await turn(true);
        for (const go of [(id: string) => sql("delete from auth.users where id = $1", id), (id: string) => as(boss, "select public.admin_delete_user($1)", id)]) {
          const ada = await comes("ada@people.example"), w = await space(ada), ben = await comes("ben@firm.example"); await row(w, ben);
          expect(await says(go(ada))).toBe("it worked");
          expect(await one("select owner_id::text as r from public.workspaces where id = $1", w)).toBe(ben);
          await sql("delete from auth.users where id = $1", ben);
        }
      });

      it("goes wrong inside: they join, as before", async () => {
        await turn(true);
        const ada = await comes("ada@people.example"), w = await space(ada);
        await invite(ada, w, "olive@people.example");
        await sql("alter function public.door_known(uuid) rename to door_known_gone");
        try { expect(await claims(olive)).toBe(1); } finally { await sql("alter function public.door_known_gone(uuid) rename to door_known"); }
      });
    });

    it("what invite-member asks: a team whose owner is suspended goes on inviting; a newcomer's invitation is no approval", async () => {
      const known = (id: string) => one("select public.door_invite_known($1) as r", id);
      await sql("insert into public.workspace_members (workspace_id, user_id, email, role, status) values ($1, $2, 'boss@people.example', 'admin', 'active')", ws, boss);
      const id = await invite(boss, ws, "ana@people.example");
      await as(boss, "select public.admin_set_suspended($1, true)", olive);
      expect([await known(id), await one("select public.door_invite_stands($1) as r", id)]).toEqual([true, false]);
      await turn(true);
      const ada = await comes("ada@people.example"), w = await space(ada), hers = await invite(ada, w, "ben@people.example");
      expect(await known(hers)).toBe(false);
      await sql("update public.workspaces set owner_id = $1 where id = $2", boss, w);
      expect(await known(hers)).toBe(false);
      await as(boss, "select public.admin_set_approved($1, true)", ada);
      expect(await known(hers)).toBe(true);
    });

    it("the link in an invitation that was meant for somebody suspended lifts nothing", async () => {
      await turn(true);
      const sam = await comes("sam@people.example");
      const id = await invite(olive, ws, "sam@people.example");
      await as(boss, "select public.admin_set_suspended($1, true)", sam);
      const ada = await comes("ada@people.example"), token = "x".repeat(43);
      await sql("insert into public.invite_claims (member_id, token_hash) values ($1, encode(sha256(convert_to($2, 'UTF8')), 'hex'))", id, token);
      expect((await as(ada, "select public.claim_invite($1) as r", token))[0].r.status).toBe("joined");
      expect(await marked(ada)).toBe(true);
    });

    it("five a day, and the emails: ten a day, two a month to one address whoever asks, and two hundred for all of them", async () => {
      await turn(true);
      const ada = await comes("ada@people.example"), w = await space(ada), made: string[] = [];
      for (let i = 0; i < 5; i++) made.push(await invite(ada, w, `p${i}@people.example`));
      // (asking for one that's there already isn't another)
      expect(await invite(ada, w, "p0@people.example", "guest")).toBe(made[0]);
      expect(await says(invite(ada, w, "p5@people.example"))).toMatch(/^A new account can invite 5 people a day\..* under Account\.$/);
      // taking one away makes no room
      await sql("delete from public.workspace_members where id = $1", made[4]);
      expect(await says(invite(ada, w, "p4@people.example"))).toMatch(/^A new account can invite 5 people a day\./);
      await sql("update public.door_invited set at = at - interval '25 hours'");
      expect(await invite(ada, w, "p5@people.example")).toBeTruthy();

      expect([await mail(ada, made[0]), await mail(ada, made[0])]).toEqual([null, null]);
      expect(await mail(ada, made[0])).toMatch(/^We’ve sent that address two invitations this month/);
      const cat = await comes("cat@people.example"), w2 = await space(cat), same = await invite(cat, w2, "P0+x@people.example");
      expect(await mail(cat, same)).toMatch(/^We’ve sent that address two invitations this month/);
      await sql("insert into public.door_mails (address, who) select 'a' || i, address from public.door_people, generate_series(1, 8) i where user_id = $1", ada);
      expect(await mail(ada, made[1])).toMatch(/^A new account can send 10 invitation emails a day/);
      await sql("insert into public.door_mails (address, who) select 'b' || i, 'them' from generate_series(1, 200) i");
      const q = await invite(cat, w2, "q@people.example");
      expect(await mail(cat, q)).toMatch(/^Kanbo has sent as many invitations for new accounts as it may today/);
      // (the team page's link puts nobody in who had an account before: what they say to do is true for both)
      for (const w of ["mail_day", "mail_address", "mail_all"]) expect(await one("select public.door_say($1) as r", w), w).toMatch(/If they haven’t got a Kanbo account yet, (you can also )?copy the link from the team page and send it yourself\./);
      // nobody else is held to any of it
      for (let i = 0; i < 7; i++) expect(await mail(olive, await invite(olive, ws, `o${i}@people.example`))).toBeNull();
      expect(JSON.stringify(await sql("select * from public.door_mails"))).not.toContain("people.example");
    });
  });

  describe("until they're approved", () => {
    const CLOSED: [string, string, (id: string, w: string) => Promise<unknown>, boolean][] = [
      ["Google's page, before it opens", "mailbox", (id) => sql("insert into public.oauth_states (state, user_id, provider) values ('s1', $1, 'google')", id), true],
      ["Gmail's page", "mailbox", (id) => sql("insert into public.oauth_states (state, user_id, provider) values ('s2', $1, 'mail:google')", id), true],
      ["a calendar", "mailbox", (id) => sql("insert into public.calendar_connections (user_id, provider, access_token) values ($1, 'google', 't')", id), true],
      ["a mailbox", "mailbox", (id) => sql("insert into public.mail_accounts (user_id, provider, account_email, access_token) values ($1, 'google', 'a@people.example', 't')", id), true],
      ["an API key", "apps", (id) => as(id, "select public.create_api_key('Mine')"), true],
      ["a webhook", "apps", (id) => as(id, "select public.create_webhook(null, 'https://hooks.example.com/a', array['task.created'])"), true],
      ["Slack", "apps", (id, w) => as(id, "select public.slack_connect($1::uuid, 'https://hooks.slack.com/services/T0001/B0001/abcdefghijklmnopqrstuvwx', 'general')", w), true],
      ["Notion", "apps", (_id, w) => asNotion(w, _id), true],
      ["a public form", "form", async (id, w) => { const p = (await as(id, "insert into public.projects (user_id, owner_id, workspace_id, name) values ($1, $1, $2, 'P') returning id::text as id", id, w))[0].id; await as(id, "insert into public.forms (user_id, workspace_id, project_id, name, public_enabled) values ($1, $2, $3, 'F', true)", id, w, p); }, true],
      ["email from a task", "send", (id) => sql("insert into public.email_senders (user_id, address) values ($1, 'a@people.example')", id), false],
      ["email from a team's tasks", "send", (id, w) => asEmail(w, id), false],
    ];
    const asNotion = (w: string, id: string) => as(id, "select set_config('role', 'postgres', true)").then(() => pg.transaction(async (t) => {
      await t.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: id, role: "authenticated" })]);
      await t.query("insert into public.workspace_integrations (workspace_id, notion_token) values ($1, $2) on conflict (workspace_id) do update set notion_token = excluded.notion_token", [w, `ntn_${"a".repeat(40)}`]);
    }));
    const asEmail = (w: string, id: string) => pg.transaction(async (t) => {
      await t.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: id, role: "authenticated" })]);
      await t.query("insert into public.email_workspace_settings (workspace_id, outbound_on) values ($1, true) on conflict (workspace_id) do update set outbound_on = true", [w]);
    });

    it.each(CLOSED.map((c) => [c[0], c] as const))("%s is closed, with what to do; open once approved, and never closed for anybody else", async (_n, [, what, go, always]) => {
      if (!always && !everything) return;                            // (0060 isn't in the live database)
      await turn(true);
      const ada = await comes("ada@people.example"), w = await space(ada);
      const sentence = await one("select public.door_say($1) as r", what);
      expect(sentence).toMatch(/opens? once we’ve approved your account\. You can ask for that in Settings, under Account\.$/);
      expect(await says(go(ada, w))).toBe(sentence);
      expect(await says(go(olive, ws))).toBe("it worked");
      await sql("delete from public.oauth_states"); await sql("delete from public.mail_accounts");
      await as(boss, "select public.admin_set_approved($1, true)", ada);
      expect(await says(go(ada, w))).toBe("it worked");
    });

    it("what the functions ask: a sentence for somebody with the mark, nothing for anybody else", async () => {
      await turn(true);
      const ada = await comes("ada@people.example");
      expect(await one("select public.door_stop($1, 'ai') as r", ada)).toBe("Kanbo’s AI opens once we’ve approved your account." + ASK);
      for (const id of [olive, boss, null]) expect(await one("select public.door_stop($1, 'ai') as r", id)).toBeNull();
    });

    it("a picture from LinkedIn isn't a mailbox, and Slack's own settings stay usable", async () => {
      await turn(true);
      const ada = await comes("ada@people.example"), w = await space(ada);
      expect(await says(sql("insert into public.oauth_states (state, user_id, provider) values ('p1', $1, 'photo:linkedin')", ada))).toBe("it worked");
      expect(await says(sql("insert into public.workspace_integrations (workspace_id) values ($1)", w))).toBe("it worked");
    });

    it.skipIf(!everything)("Campaigns can't be switched on for a workspace of somebody who isn't approved", async () => {
      await turn(true);
      const ada = await comes("ada@people.example"), w = await space(ada);
      expect(await says(as(boss, "select public.mkt_admin_set($1::uuid, true, 10, 10)", w))).toBe("This workspace’s owner came by themselves. Approve them first, under New people.");
      expect(await says(as(boss, "select public.mkt_admin_set($1::uuid, true, 10, 10)", ws))).toBe("it worked");
    });

    describe("files: 200 MB in all", () => {
      const MB = 1048576;
      const put = (id: string, n: string) => as(id, "insert into storage.objects (bucket_id, name, owner, owner_id) values ('task-files', $1, $2::uuid, $2::uuid::text)", `${id}/${n}`, id);
      /** Storage itself, writing what came by a signed upload link: nobody is signed in, the row says whose it is. */
      const signed = (id: string | null, n: string, metadata: object | null, bucket = "task-files") => sql(
        "insert into storage.objects (bucket_id, name, owner_id, metadata) values ($1, $2, $3, $4::jsonb)", bucket, n, id, metadata && JSON.stringify(metadata));
      const REFUSED = /^new row violates row-level security policy: a new account can keep 200 MB of files$/;

      it("for them and nobody else, from the page", async () => {
        await turn(true);
        const ada = await comes("ada@people.example");
        expect(await says(put(ada, "a.txt"))).toBe("it worked");
        await signed(ada, "big", { size: 200 * MB }); await signed(olive, "olives", { size: 900 * MB });
        expect(await says(put(ada, "b.txt"))).toMatch(/row-level security/);
        expect(await says(put(olive, "b.txt"))).toBe("it worked");
        await as(boss, "select public.admin_set_approved($1, true)", ada);
        expect(await says(put(ada, "c.txt"))).toBe("it worked");
      });

      it("also by signed upload links made while there was room: by the size it will have, and the size it has", async () => {
        await turn(true);
        const ada = await comes("ada@people.example");
        expect(await says(signed(ada, "1", { size: 150 * MB }))).toBe("it worked");
        expect(await says(signed(ada, "2", { contentLength: 51 * MB }))).toMatch(REFUSED);
        expect(await says(signed(ada, "2", { size: 51 * MB }))).toMatch(REFUSED);
        expect(await says(signed(ada, "me.png", { size: 51 * MB }, "avatars"))).toMatch(REFUSED);
        expect(await says(signed(ada, "2", { size: 50 * MB }))).toBe("it worked");
        expect(await says(signed(ada, "3", null))).toMatch(REFUSED);
        // the older column alone says whose it is too
        expect(await says(sql("insert into storage.objects (bucket_id, name, owner) values ('task-files', '4', $1)", ada))).toMatch(REFUSED);
        // renamed, or looked at: nothing more than there was. Made bigger: refused. Smaller: fine
        expect(await says(sql("update storage.objects set name = '1b' where name = '1'"))).toBe("it worked");
        expect(await says(sql("update storage.objects set metadata = '{\"size\": 157286401}' where name = '1b'"))).toMatch(REFUSED);
        expect(await says(sql("update storage.objects set metadata = '{\"size\": 10}' where name = '1b'"))).toBe("it worked");
        expect(await says(signed(ada, "5", { size: 149 * MB }))).toBe("it worked");
        // another in the place of one counts instead of it, not on top (Storage writes the new row first)
        await sql("delete from storage.objects");
        await signed(ada, "r", { size: 150 * MB });
        expect(await says(signed(ada, "r", { size: 160 * MB }))).toBe("it worked");
        await sql("delete from storage.objects");
        // somebody over it already (they had files before) can still tidy up
        await sql("alter table storage.objects disable trigger trg_door_file");
        await signed(ada, "old", { size: 900 * MB }); await signed(ada, "small", { size: 10 });
        await sql("alter table storage.objects enable trigger trg_door_file");
        expect(await says(sql("update storage.objects set name = 'small2' where name = 'small'"))).toBe("it worked");
        expect(await says(sql("delete from storage.objects where name = 'old'"))).toBe("it worked");
        expect(await says(signed(ada, "5b", { size: 150 * MB }))).toBe("it worked");
        // somebody else's file can't be made theirs either
        await signed(olive, "o", { size: 100 * MB });
        expect(await says(sql("update storage.objects set owner_id = $1 where name = 'o'", ada))).toMatch(REFUSED);
      });

      it("and fewer than 2,000", async () => {
        await turn(true);
        const ada = await comes("ada@people.example");
        await sql("insert into storage.objects (bucket_id, name, owner_id) select 'task-files', 'f' || i, $1 from generate_series(1, 1999) i", olive);
        await sql("alter table storage.objects disable trigger trg_door_file"); await sql("update storage.objects set owner_id = $1", ada); await sql("alter table storage.objects enable trigger trg_door_file");
        expect(await says(signed(ada, "x", { size: 1 }))).toBe("it worked");
        expect(await says(signed(ada, "y", { size: 1 }))).toMatch(REFUSED);
      });

      it("never stops anybody else, nor anything when the question itself goes wrong", async () => {
        await turn(true);
        const ada = await comes("ada@people.example");
        for (const who of [olive, boss, null]) expect(await says(signed(who, `${who}`, { size: 900 * MB })), String(who)).toBe("it worked");
        await signed(ada, "1", { size: 200 * MB });
        await sql("alter function public.door_files_over(uuid, text, text, numeric) rename to door_files_gone");
        try { expect(await says(signed(ada, "2", { size: 900 * MB }))).toBe("it worked"); }
        finally { await sql("alter function public.door_files_gone(uuid, text, text, numeric) rename to door_files_over"); }
        expect(await says(signed(ada, "3", { size: 1 }))).toMatch(REFUSED);
      });
    });

    describe("files of everybody else who isn't known", () => {
      const MB = 1048576, put = (id: string, n: string, size: number) => sql("insert into storage.objects (bucket_id, name, owner_id, metadata) values ('task-files', $1, $2, $3::jsonb)", n, id, JSON.stringify({ size }));
      it.each([[true], [false]])("waiting, suspended or taken out: 200 MB as well; an account that's gone: nothing. The switch is on: %s", async (open) => {
        await turn(false);
        const ada = await comes("ada@people.example"), ben = await comes("ben@people.example"), cat = await comes("cat@people.example");
        await sql("update public.profiles set approved = true where id = any ($1::uuid[])", [ben, cat]);
        await as(boss, "select public.admin_set_suspended($1, true)", ben); await as(boss, "select public.admin_set_approved($1, false)", cat);
        await turn(open);
        for (const id of [ada, ben, cat]) {
          expect(await says(put(id, `${id}/1`, 150 * MB))).toBe("it worked");
          expect(await says(put(id, `${id}/2`, 60 * MB))).toMatch(/can keep 200 MB of files$/);
          expect((await as(id, "select public.door_files_ok() as r"))[0].r).toBe(true);
          await put(id, `${id}/3`, 50 * MB);
          expect((await as(id, "select public.door_files_ok() as r"))[0].r).toBe(false);
          await sql("delete from auth.users where id = $1", id);
          expect(await says(put(id, `${id}/4`, 1))).toMatch(/^new row violates row-level security policy: that account is gone$/);
          expect((await as(id, "select public.door_files_ok() as r"))[0].r).toBe(false);
          // (what was there can still be looked at, renamed and cleared away)
          expect(await says(sql("update storage.objects set name = name || 'x' where owner_id = $1", id))).toBe("it worked");
          expect(await says(sql("delete from storage.objects where owner_id = $1", id))).toBe("it worked");
          expect((await as(id, "select public.door_files_ok() as r"))[0].r).toBe(false);          // (with nothing kept either)
        }
        for (const id of [olive, boss]) { expect(await says(put(id, `${id}/1`, 900 * MB))).toBe("it worked"); expect((await as(id, "select public.door_files_ok() as r"))[0].r).toBe(true); }
      });
      it("an account whose profile can't be found is held to it, and not shut out", async () => {
        await sql("delete from public.profiles where id = $1", olive);
        expect([await says(put(olive, "1", 199 * MB)), await says(put(olive, "2", 9 * MB))]).toEqual(["it worked", expect.stringMatching(/200 MB/)]);
      });
    });

    describe("how much they write", () => {
      const tasks = (id: string, n: number, title = "'T' || i") => as(id, `insert into public.tasks (user_id, title, status, priority, project_id, assignee_id) select $1::uuid, ${title}, 'todo', 'medium', 'p-personal', $1::uuid::text from generate_series(1, $2::int) i`, id, n);
      const BIG = /^That’s more than a new account can save in one place\./, DAY = /^That’s as much as a new account can add in a day\./;
      const wrote = () => sql("select n, bytes::int as bytes from public.door_written").then((r) => r[0]);

      it("an import of 2,000 tasks goes through, 200 at a time, and 5,000 rows is a day; tomorrow again; nobody else is held to it", async () => {
        await turn(true);
        const ada = await comes("ada@people.example");
        for (let i = 0; i < 10; i++) expect(await says(tasks(ada, 200))).toBe("it worked");
        expect((await wrote()).n).toBe(2000);                                  // (a task's history and the like aren't rows of hers)
        // given to somebody else, each puts a line in their Inbox: the database writes those
        const w = await space(ada); await sql("insert into public.workspace_members (workspace_id, user_id, email, role, status) values ($1, $2, 'olive@people.example', 'member', 'active')", w, olive);
        const was = (await wrote()).n;
        await as(ada, "insert into public.tasks (user_id, workspace_id, title, status, priority, project_id, assignee_id) select $1::uuid, $2::uuid, 'For you', 'todo', 'medium', 'p-personal', $3 from generate_series(1, 10)", ada, w, olive);
        expect((await sql("select 1 from public.activity where user_id = $1", olive)).length).toBe(10);
        expect((await wrote()).n - was).toBe(10);
        await tasks(ada, 2500 - (await wrote()).n);
        for (let i = 0; i < 5; i++) await tasks(ada, 500);
        expect(await says(tasks(ada, 1))).toMatch(DAY);
        expect(await says(as(ada, "insert into public.activity (user_id, kind, task_title) values ($1, 'created', 'x')", ada))).toMatch(DAY);
        // what's there can be worked on, and deleted
        expect(await says(as(ada, "update public.tasks set status = 'done' where title = 'T1'"))).toBe("it worked");
        expect(await says(as(ada, "delete from public.tasks where title = 'T2'"))).toBe("it worked");
        expect(await says(tasks(olive, 6000))).toBe("it worked");
        // deleted and made again it's the same mailbox
        await sql("delete from auth.users where id = $1", ada);
        const again = await comes("ada+2@people.example");
        expect(await says(tasks(again, 1))).toMatch(DAY);
        await sql("update public.door_written set day = day - 1");
        expect(await says(tasks(again, 1))).toBe("it worked");
        await sql("update public.door_written set n = 5000");
        await as(boss, "select public.admin_set_approved($1, true)", again);
        expect(await says(tasks(again, 600))).toBe("it worked");
      }, 60_000);

      it("no row over 200 KB, new or grown, and 50 MB a day", async () => {
        await turn(true);
        const ada = await comes("ada@people.example");
        expect(await says(tasks(ada, 1, "string_agg(md5(i::text || j), '')").catch(() => tasks(ada, 1, "(select string_agg(md5(j::text), '') from generate_series(1, 7000) j)")))).toMatch(BIG);
        await tasks(ada, 1);
        expect(await says(as(ada, "update public.tasks set title = repeat('a', 210000)"))).toMatch(BIG);
        expect(await says(as(ada, "update public.tasks set title = repeat('a', 190000)"))).toBe("it worked");
        // (one that was bigger before can be made smaller)
        await sql("update public.tasks set title = repeat('a', 900000)");
        expect(await says(as(ada, "update public.tasks set title = repeat('a', 300000)"))).toBe("it worked");
        // what was there already isn't counted again
        const before = (await wrote()).bytes;
        await as(ada, "update public.tasks set status = 'done', description = 'Nearly there'");
        expect((await wrote()).bytes - before).toBeLessThan(2000);
        await sql("update public.door_written set bytes = 50 * 1048576 - 1000");
        expect(await says(tasks(ada, 1))).toBe("it worked");
        expect(await says(tasks(ada, 5))).toMatch(DAY);
        expect(await says(as(ada, "update public.tasks set title = 'short' where title like 'aaa%'"))).toBe("it worked");
        expect(await says(tasks(olive, 1, "repeat('a', 900000)"))).toBe("it worked");
      });

      it("documents, comments and the CRM too, and the older versions of a document count in bytes", async () => {
        await turn(true);
        const ada = await comes("ada@people.example"), w = await space(ada);
        const p = (await as(ada, "insert into public.projects (user_id, owner_id, workspace_id, name) values ($1, $1, $2, 'P') returning id::text as id", ada, w))[0].id;
        const doc = crypto.randomUUID(); let at: string | null = null;
        const save = async (n: number, c: string) => { const r = (await as(ada, `select public.save_project_doc($1::uuid, $2::uuid, 'D', jsonb_build_array(repeat('${c}', $3)), p_base_updated_at => $4::timestamptz, p_checkpoint => true) as r`, doc, p, n, at))[0].r; expect(r.status).not.toBe("conflict"); at = (r.doc ?? r).updated_at; };
        await save(1000, "a");
        expect(await says(save(300_000, "b"))).toMatch(BIG);
        const before = await wrote();
        await save(150_000, "c"); await save(150_000, "d");
        const after = await wrote();
        expect(after.n).toBe(before.n);
        expect((await sql("select 1 from public.project_doc_versions")).length).toBe(3);
        expect(after.bytes - before.bytes).toBeGreaterThan(440_000);              // (149,000 more, and two whole versions)
        const held = (await sql("select count(distinct tgrelid)::int as n from pg_trigger where tgname = 'trg_door_rows'"))[0].n;
        expect(held).toBe((await sql("select count(*)::int as n from public.door_tables() where to_regclass('public.' || tbl) is not null"))[0].n);
        expect(held).toBeGreaterThan(everything ? 50 : 45);
      });

      it("whatever goes wrong inside, they write; and for somebody known it writes nothing and waits for nobody", async () => {
        await turn(true);
        const ada = await comes("ada@people.example");
        await tasks(olive, 3);
        expect(await sql("select * from public.door_written")).toEqual([]);
        await sql("alter table public.door_written rename to door_gone");
        try { expect(await says(tasks(ada, 1))).toBe("it worked"); } finally { await sql("alter table public.door_gone rename to door_written"); }
        await sql("alter table public.door_people rename to door_lost");
        try { expect(await says(tasks(olive, 1))).toBe("it worked"); } finally { await sql("alter table public.door_lost rename to door_people"); }
      });
    });

    describe("emails about what they do", () => {
      let n = 0;
      beforeEach(async () => { await sql("delete from public.notify_queue"); });
      /** What every function does first: written in the queue, or not sent (notifyQueue.ts, deliverNotice). */
      const tell = async (by: string | null, to: string, more: { channel?: string; key?: string; bundle?: string; task?: string | null; kind?: string } = {}) => (await sql(
        `insert into public.notify_queue (user_id, channel, kind, event_key, bundle_key, task_id, actor_id) values ($1, $2, $3, $4, $5, $6, $7)
         on conflict (user_id, channel, event_key) do nothing returning id`, to, more.channel ?? "email", more.kind ?? "assigned", more.key ?? `k${++n}`, more.bundle ?? "b", more.task ?? null, by)).length === 1;
      const times = async (k: number, go: () => Promise<boolean>) => { let sent = 0; for (let i = 0; i < k; i++) if (await go()) sent++; return sent; };
      const crowd = async (k: number) => (await sql("insert into auth.users (email) select 'c' || i || '@crowd.example' from generate_series(1, $1::int) i returning id::text as id", k)).map((r) => r.id as string);

      it("five a day to one person; tomorrow again; and nobody else is held to it", async () => {
        await turn(true);
        const ada = await comes("ada@people.example");
        expect([await tell(ada, olive, { key: "first" }), await times(20, () => tell(ada, olive))]).toEqual([true, 4]);
        // (one that was counted may be written again: an older queue is swept)
        await sql("delete from public.notify_queue");
        expect(await tell(ada, olive, { key: "first" })).toBe(true);
        expect(await times(40, () => tell(olive, boss))).toBe(40);
        expect(await times(8, () => tell(null, olive))).toBe(8);              // (a reminder)
        expect(await times(8, () => tell(ada, ada))).toBe(8);
        // the same mailbox with a new account is the same person
        await sql("delete from auth.users where id = $1", ada);
        const again = await comes("ada+2@people.example");
        expect([await isIn(again), await marked(again), await tell(again, olive)]).toEqual([true, true, false]);
        await sql("update public.door_notices set at = at - interval '25 hours'");
        expect(await tell(again, olive)).toBe(true);
        await as(boss, "select public.admin_set_approved($1, true)", again);
        expect(await times(20, () => tell(again, olive))).toBe(20);
      });

      it("on the phone: thirty a day to one person, unless that person knows them; the rest is in the Inbox", async () => {
        await turn(true);
        const ada = await comes("ada@people.example"), push = { channel: "push" };
        expect([await times(40, () => tell(ada, olive, push)), await times(40, () => tell(ada, boss, push))]).toEqual([30, 30]);
        expect(await tell(ada, olive)).toBe(true);                                      // (emails are counted on their own)
        const task = await one("insert into public.tasks (user_id, workspace_id, title, status, priority, project_id, assignee_id) values ($1::uuid, $2, 'T', 'todo', 'medium', 'p-personal', $1::uuid::text) returning id::text as r", olive, ws);
        expect(await times(9, () => tell(ada, olive, { ...push, task }))).toBe(9);       // (the owner of a team the admin knows, about its own work)
        expect(await times(40, () => tell(olive, boss, push))).toBe(40);
      });

      it("what they report: a Kanbo admin hears of every one, a team's owner of as many as of anything; a threat doesn't get round ten an hour", async () => {
        await turn(true);
        const ada = await comes("ada@people.example"), w = await space(olive, "Other");
        /** a report of hers, as the database writes it, and the email about it to somebody */
        const report = async (to: string, by = ada, reason = "threat") => {
          const id = await one("insert into public.content_reports (reporter_id, workspace_id, subject_type, reason, subject_name) values ($1, $2, 'person', $3, 'X') returning id::text as r", by, w, reason);
          await sql("select public.rb_mail($1, $2::uuid, 'Something was reported', '{}', 'Look', '/x', $3)", to, id, reason === "threat");
        };
        const got = (to: string, more = false) => one(`select count(*)::int as r from public.notify_queue where user_id = $1 and channel = 'email' and event_key ${more ? "" : "not"} like 'report:more:%'`, to);
        const [cat, dan] = await crowd(2);
        for (let i = 0; i < 25; i++) { await report(boss); await report(olive); await report(dan, ada, "spam"); }
        expect([await got(boss), await got(boss, true), await got(olive), await got(dan)]).toEqual([10, 1, 10, 5]);      // (olive owns that team, and is known)
        await sql("update public.notify_queue set created_at = created_at - interval '2 hours'");
        for (let i = 0; i < 5; i++) await report(boss);
        expect(await got(boss)).toBe(15);
        // somebody the admin knows: a threat always goes
        for (let i = 0; i < 14; i++) await report(cat, boss);
        expect(await got(cat)).toBe(14);
      });

      it("thirty a day in all, of every kind, and one event asked about twice counts once", async () => {
        await turn(true);
        const ada = await comes("ada@people.example"), to = await crowd(12), kinds = ["assigned", "mention", "comment", "approval", "kudos"];
        for (let i = 0; i < 4; i++) await tell(ada, to[0], { key: "same" });
        expect((await sql("select 1 from public.door_notices")).length).toBe(1);
        let i = 0;
        expect(await times(45, () => tell(ada, to[1 + (i % 11)], { kind: kinds[i++ % 5] }))).toBe(29);
        expect(await tell(ada, to[0])).toBe(false);
      });

      it("somebody who was in a team the admin knows from before gets them; the thirty still hold", async () => {
        await turn(true);
        await sql("insert into public.workspace_members (workspace_id, user_id, email, role, status, created_at) values ($1, $2, 'boss@people.example', 'member', 'active', now() - interval '1 day')", ws, boss);
        const ada = await comes("ada@people.example"), late = await comes("late@crowd.example"), w = await space(ada);
        await sql("insert into public.workspace_members (workspace_id, user_id, email, role, status, created_at) values ($1, $2, 'late@crowd.example', 'member', 'active', now()), ($3, $4, 'olive@people.example', 'member', 'active', now() - interval '1 day')", ws, late, w, olive);
        const task = (at: string) => one("insert into public.tasks (user_id, workspace_id, title, status, priority, project_id, assignee_id) values ($1::uuid, $2, 'T', 'todo', 'medium', 'p-personal', $1::uuid::text) returning id::text as r", olive, at);
        const theirs = await task(ws), adas = await task(w);
        expect(await times(12, () => tell(ada, boss, { task: theirs }))).toBe(12);
        expect(await times(12, () => tell(ada, late, { task: theirs }))).toBe(5);      // (came since)
        expect(await times(12, () => tell(ada, olive, { task: adas }))).toBe(5);       // (her own workspace: whoever she invited)
        expect(await times(12, () => tell(ada, olive, { task: theirs }))).toBe(8);     // (the owner: as far as the thirty go)
      });

      it("the CRM's too, which don't say who in the queue", async () => {
        await turn(true);
        const ada = await comes("ada@people.example"), w = await space(ada);
        const say = (actor: string | null) => sql("insert into public.crm_notices (workspace_id, user_id, kind, title, body, actor) values ($1, $2, 'mention', 'x', 'Pay here', $3)", w, olive, actor);
        for (let i = 0; i < 9; i++) await say(i % 2 ? ada : null);            // (null: a workflow of hers)
        expect((await sql("select channel, count(*)::int as n from public.notify_queue where user_id = $1 group by 1 order by 1", olive))).toEqual([{ channel: "email", n: 5 }, { channel: "push", n: 9 }]);
        const w2 = ws; await sql("delete from public.notify_queue");
        for (let i = 0; i < 9; i++) await sql("insert into public.crm_notices (workspace_id, user_id, kind, title, body, actor) values ($1, $2, 'mention', 'x', 'Hello', $3)", w2, boss, olive);
        expect((await sql("select 1 from public.notify_queue where channel = 'email'")).length).toBe(9);
      });

      it("through the real code that tells people about a task: twenty tasks given to them, five emails, and the same answer each time", async () => {
        await turn(true);
        const ada = await comes("ada@people.example"), w = await space(ada, "Billing");
        await sql("insert into public.workspace_members (workspace_id, user_id, email, role, status) values ($1, $2, 'olive@people.example', 'member', 'active')", w, olive);
        const mails: string[] = [];
        vi.stubGlobal("fetch", async (_u: string, o: { body: string }) => { mails.push(JSON.parse(o.body).subject); return Response.json({ id: "1" }); });
        /** as much of Supabase's client as that code uses */
        const supa = {
          auth: { admin: { getUserById: async (id: string) => ({ data: { user: { email: await one("select email as r from auth.users where id = $1", id) } } }) } },
          rpc: async (fn: string, a: Any = {}) => {
            const k = Object.keys(a);
            try {
              const call = `public.${fn}(${k.map((x, i) => `${x} => $${i + 1}`).join(", ")})`, rows = await one("select bool_or(proretset) as r from pg_proc where proname = $1", fn);
              const got = await sql(rows ? `select * from ${call}` : `select ${call} as r`, ...k.map((x) => a[x]));
              return { data: rows ? got : got[0]?.r ?? null, error: null };
            }
            catch (e) { return { data: null, error: { code: (e as Any).code, message: String(e) } }; }
          },
          from: (table: string) => {
            const at: string[] = [], given: unknown[] = []; let row: Any = null;
            const where = (c: string, op: string, v: unknown) => { given.push(v); at.push(`${c}::text ${op} $${given.length}::text`); return q; };
            const run = async () => {
              if (!row) return sql(`select * from public.${table}${at.length ? ` where ${at.join(" and ")}` : ""}`, ...given);
              const k = Object.keys(row);
              return sql(`insert into public.${table} (${k.join(", ")}) values (${k.map((_, i) => `$${i + 1}`).join(", ")}) on conflict do nothing returning *`, ...k.map((x) => (x === "payload" ? JSON.stringify(row[x]) : row[x])));
            };
            const answer = async (single: boolean) => { try { const d = await run(); return { data: single ? d[0] ?? null : d, error: null }; } catch (e) { return { data: null, error: { code: (e as Any).code, message: String(e) } }; } };
            const q: Any = { select: () => q, order: () => q, limit: () => q, gte: () => q, eq: (c: string, v: unknown) => where(c, "=", v), upsert: (r: Any) => { row = r; return q; },
              maybeSingle: () => answer(true), then: (ok: Any, no: Any) => answer(false).then(ok, no) };
            return q;
          },
        };
        try {
          const env = { resendKey: "k", from: "Kanbo <hello@kanbo.example>", appUrl: "https://kanbo.example", senders: null };
          for (let i = 0; i < 20; i++) {
            const t = (await as(ada, "insert into public.tasks (user_id, workspace_id, title, status, priority, project_id, assignee_id) values ($1, $2, $3, 'todo', 'medium', 'p-personal', $4) returning id::text as r", ada, w, `Pay now ${i}`, olive))[0].r;
            expect(await sendTaskNotice(supa, env, { actorId: ada, actorName: "Kanbo Billing", ev: "assigned", taskId: t })).toEqual({ told: true });
          }
          expect(mails).toHaveLength(5);
          expect((await sql("select 1 from public.activity where user_id = $1 and kind = 'assigned'", olive)).length).toBe(20);      // (the Inbox has them all)
          const t = await one("insert into public.tasks (user_id, workspace_id, title, status, priority, project_id, assignee_id) values ($1, $2, 'Ours', 'todo', 'medium', 'p-personal', $3) returning id::text as r", olive, w, ada);
          expect(await sendTaskNotice(supa, env, { actorId: olive, actorName: "Olive", ev: "assigned", taskId: t })).toEqual({ told: true });
          expect(mails).toHaveLength(6);
        } finally { vi.unstubAllGlobals(); }
      });

      it("whatever goes wrong in the question, the email goes", async () => {
        await turn(true);
        const ada = await comes("ada@people.example");
        await sql("alter table public.door_notices rename to door_gone");
        try { expect(await times(9, () => tell(ada, olive))).toBe(9); } finally { await sql("alter table public.door_gone rename to door_notices"); }
        expect(await tell(ada, olive, { bundle: "crm:x" })).toBe(true);
      });
    });
  });

  describe("somebody who waits, or is suspended", () => {
    const put = (w: string): [string, (id: string) => Promise<unknown>][] => [
      ["a workspace", (id) => as(id, "insert into public.workspaces (name, owner_id) values ('W', $1)", id)],
      ["themselves in a team", (id) => as(id, "insert into public.workspace_members (workspace_id, user_id, email, role, status) select $2, $1::uuid, 'x@people.example', 'owner', 'active'", id, w)],
      ["the news", (id) => as(id, "insert into public.activity (user_id, kind, task_title) values ($1, 'created', 'x')", id)],
      ["a search", (id) => as(id, "insert into public.saved_searches (user_id, name, query) values ($1, 'x', '{}')", id)],
      ["a device", (id) => as(id, "insert into public.sessions (user_id) values ($1)", id)],
    ];

    it.each([[true], [false]])("writes nothing but what the waiting page needs; the switch is on: %s", async (open) => {
      await turn(false);
      const ada = await comes("ada@people.example"), ben = await comes("ben@people.example");
      await sql("update public.profiles set approved = true where id = $1", ben);
      const w = await space(ben, "Ben's"), p = (await as(ben, "insert into public.projects (user_id, owner_id, workspace_id, name) values ($1, $1, $2, 'P') returning id::text as id", ben, w))[0].id;
      const t = (await as(ben, "insert into public.tasks (user_id, workspace_id, title, status, priority, project_id, assignee_id) values ($1::uuid, $2, 'T', 'todo', 'medium', $3, $1::uuid::text) returning id::text as id", ben, w, p))[0].id;
      await as(ben, "insert into public.comments (task_id, user_id, author_name, body) values ($1, $2, 'Ben', 'Hello')", t, ben);
      for (const [n, go] of put(w).slice(2)) await sql(`delete from public.${({ "the news": "activity", "a search": "saved_searches", "a device": "sessions" } as Any)[n]}`).then(() => go(ben));
      await as(boss, "select public.admin_set_suspended($1, true)", ben);
      await turn(open);
      for (const [n, go] of put(w)) for (const id of [ada, ben]) expect(await says(go(id)), n).toMatch(/row-level security/);
      const tried = async (q: string) => { try { return (await as(ben, `${q} returning 1 as r`)).length; } catch (e) { expect(String(e)).toMatch(/row-level security/); return 0; } };
      for (const q of ["update public.comments set body = repeat('a', 9000)", "update public.workspaces set name = 'x'", "update public.activity set task_title = 'x'", "update public.saved_searches set name = 'x'", "update public.sessions set last_seen_at = now()", "update public.tasks set title = 'x'"]) expect(await tried(q), q).toBe(0);
      // the waiting page's own: their name, a request, their yes to the Terms, and the door; not a store of 200 KB and more
      for (const id of [ada, ben]) {
        expect(await says(as(id, "update public.profiles set first_name = 'Ada' where id = $1", id))).toBe("it worked");
        expect(await says(as(id, "insert into public.access_requests (name, email) select 'Ada', email from public.profiles where id = $1", id))).toBe("it worked");
        expect(await says(as(id, "select public.agree_to('terms', '2026-12-31')"))).toBe("it worked");
        await knock(id);
        expect(await says(as(id, "update public.profiles set avatar_url = (select string_agg(md5(i::text), '') from generate_series(1, 9000) i) where id = $1", id))).toMatch(/^That’s more than a new account can save/);
      }
      expect(await says(as(olive, "update public.profiles set avatar_url = (select string_agg(md5(i::text), '') from generate_series(1, 9000) i) where id = $1", olive))).toBe("it worked");
    });

    it("whoever is approved, with the mark or without, notices nothing of that; nor does the server", async () => {
      await turn(true);
      const ada = await comes("ada@people.example");
      for (const id of [olive, ada]) {
        const w = (await as(id, "insert into public.workspaces (name, owner_id) values ('Mine', $1) returning id::text as id", id))[0].id;
        for (const [n, go] of put(w)) expect(await says(go(id)), n).toBe("it worked");
        const t = (await as(id, "insert into public.tasks (user_id, title, status, priority, project_id, assignee_id) values ($1::uuid, 'T', 'todo', 'medium', 'p-personal', $1::uuid::text) returning id::text as id", id))[0].id;
        for (const q of ["insert into public.comments (task_id, user_id, author_name, body) values ($1, $2, 'A', 'x') returning 1", "insert into public.attachments (task_id, user_id, name, path) values ($1::uuid, $2::uuid, 'f', $2::text || '/' || $1::text || '/f') returning 1"]) expect((await as(id, q, t, id)).length, q).toBe(1);
        for (const t2 of ["comments set body = 'y'", "workspaces set name = 'Ours'", "activity set task_title = 'y'", "saved_searches set name = 'y'", "sessions set last_seen_at = now()"]) expect((await as(id, `update public.${t2} returning 1`)).length, t2).toBeGreaterThan(0);
      }
      expect(await says(sql("insert into public.activity (user_id, kind, task_title) values ($1, 'created', 'x')", olive))).toBe("it worked");
    });

    it("every table asks who is let in, for a new row and a changed one, or is one of the waiting page's own", async () => {
      const rows = await sql(`select p.tablename as t, p.cmd, case when p.cmd = 'UPDATE' then concat(p.qual, ' ', p.with_check) else coalesce(p.with_check, p.qual, '') end as rule from pg_policies p where p.schemaname = 'public' and p.permissive = 'PERMISSIVE' and p.cmd in ('ALL', 'INSERT', 'UPDATE') and p.roles && array['authenticated', 'public']::name[]
         and not exists (select 1 from pg_policies r where r.schemaname = 'public' and r.tablename = p.tablename and r.permissive = 'RESTRICTIVE' and r.policyname = 'new people: change')`);
      const asks = /can_act\(|is_member\(|can_write\(|can_write_portfolio\(|ws_role\(|goal_editable\(|is_admin\(|crm_\w+_(objects|workspaces)|crm_dashboards_at|can_(see|edit)_task\(|can_see_status_update\(|pa_|^false$/;
      expect([...new Set(rows.filter((r) => !asks.test(r.rule)).map((r) => r.t))].sort()).toEqual(WAITING);
    });
  });

  describe("the brake", () => {
    it("after the day's number the waiting room is back, says so, and is gone tomorrow", async () => {
      await turn(true, 2);
      const [ada, ben] = [await comes("ada@people.example"), await comes("ben@firm.example")];
      expect([await isIn(ada), await isIn(ben)]).toEqual([true, true]);
      expect(await state()).toMatchObject({ open: true, full: true, today: 2, limit: 2 });
      expect((await visitor("select public.door_open() as r"))[0].r).toBe(false);
      const cat = await comes("cat@people.example");
      expect([await isIn(cat), await knock(cat), (await state()).today, (await state()).waiting]).toEqual([false, false, 2, 1]);
      // somebody the admin's teams invite isn't held up, and deleting an account makes no room
      await invite(olive, ws, "ana@people.example");
      expect(await isIn(await comes("ana@people.example"))).toBe(true);
      await sql("delete from auth.users where id = $1", ada);
      expect(await knock(cat)).toBe(false);
      await sql("update public.door_came set day = day - 1");
      expect((await visitor("select public.door_open() as r"))[0].r).toBe(true);
      expect(await knock(cat)).toBe(true);
    });
  });

  describe("one mailbox", () => {
    it("counts once a day, and its second account waits until the first is approved", async () => {
      await turn(true);
      const first = await comes("ada@people.example");
      const more: string[] = [];
      for (let i = 0; i < 110; i++) more.push(await comes(`ada+${i}@people.example`));
      expect([await isIn(first), (await state()).today, (await sql("select 1 from public.door_people")).length]).toEqual([true, 1, 1]);
      expect(await knock(more[0])).toBe(false);
      expect(await isIn(await comes("honest@firm.example"))).toBe(true);
      await as(boss, "select public.admin_set_approved($1, true)", first);
      expect([await knock(more[0]), await knock(more[1]), (await state()).today]).toEqual([true, false, 2]);
    }, 60_000);

    it("made and deleted over and over it's still one, and its five invitations a day too", async () => {
      await turn(true, 4);
      for (let i = 0; i < 12; i++) {
        const id = await comes("ada@people.example");
        expect(await isIn(id)).toBe(true);
        const w = await space(id), got = await says(invite(id, w, `p${i}@firm.example`));
        if (i < 5) expect(got).toBe("it worked"); else expect(got).toMatch(/^A new account can invite 5 people a day/);
        await sql("delete from auth.users where id = $1", id);
      }
      expect(await state()).toMatchObject({ today: 1, full: false });
      expect(await isIn(await comes("honest@firm.example"))).toBe(true);
      // another day it counts again
      await sql("update public.door_came set day = day - 1");
      await comes("ada@people.example");
      expect((await state()).today).toBe(1);
    });

    it("nor by an invitation from somebody with the mark; from a team the admin knows it may", async () => {
      await turn(true);
      const ada = await comes("ada@people.example"), w = await space(ada);
      await invite(ada, w, "ada+2@people.example"); await invite(olive, ws, "ada+3@people.example");
      const two = await comes("ada+2@people.example"), three = await comes("ada+3@people.example");
      await claims(two); await claims(three);
      expect([await isIn(two), await knock(two), await isIn(three), await marked(three)]).toEqual([false, false, true, false]);
      expect((await state()).today).toBe(1);
    });

    it("one company's domain takes a quarter of the day at most, whatever it puts in front; Gmail isn't a company", async () => {
      await turn(true, 8);
      const from = async (...emails: string[]) => { const r: boolean[] = []; for (const e of emails) r.push(await isIn(await comes(e))); return r; };
      expect(await from("a@evil.example", "b@x1.evil.example", "c@x2.evil.example", "d@evil.example")).toEqual([true, true, false, false]);
      expect(await from("a@gmail.com", "b@gmail.com", "c@googlemail.com", "d@gmail.com", "e@firm.example")).toEqual([true, true, true, true, true]);
      // (somebody a team knows is never held up by it)
      await invite(olive, ws, "e@evil.example");
      expect(await from("e@evil.example")).toEqual([true]);
      const house = (e: string) => one("select public.door_house($1) as r", e);
      for (const e of ["a@hotmail.co.uk", "a@yahoo.com", "a@yahoo.com.br", "a@privaterelay.appleid.com", "a@web.de", "a@icloud.com", "", "nonsense"]) expect(await house(e), e).toBeNull();
      for (const e of ["a@btinternet.it", "a@outlook.xyz", "a@gmail.shop", "a@mygmail.com", "a@firm.example"]) expect(await house(e), e).not.toBeNull();
      // (a short name in front of an ordinary ending isn't a country's own)
      for (const d of ["abc.io", "co.studio", "ab.example", "com.example"]) expect(await house(`a@s1.${d}`), d).toBe(await house(`a@s2.${d}`));
      for (const d of ["com.au", "org.uk", "co.nz", "com.br", "co.jp"]) expect(await house(`a@one.${d}`), d).not.toBe(await house(`a@two.${d}`));
      expect(await house("a@one.co.uk")).not.toBe(await house("a@two.co.uk"));
      expect(await house("a@mail.one.co.uk")).toBe(await house("a@ONE.co.uk"));
    });
  });

  describe("the admin's list", () => {
    it("who came by themselves, those who asked first; approved or suspended, they leave it", async () => {
      await turn(true);
      const ada = await comes("ada@people.example"), ben = await comes("ben@people.example"), cat = await comes("cat@people.example");
      await sql("update public.door_people set came_at = now() - interval '2 hours' where user_id = $1", ada);
      await as(ada, "insert into public.access_requests (name, email) values ('Ada', 'ada@people.example')");
      expect((await as(ada, "select public.my_door() as r"))[0].r).toEqual({ new: true, asked: true });
      const s = await state();
      expect(s.total).toBe(3);
      expect(s.people.map((p: Any) => [p.email, p.asked])).toEqual([["ada@people.example", true], expect.anything(), expect.anything()]);
      await as(boss, "select public.admin_set_approved($1, true)", ben); await as(boss, "select public.admin_set_suspended($1, true)", cat);
      expect((await state()).people.map((p: Any) => p.email)).toEqual(["ada@people.example"]);
      // suspended and back: still not approved
      await as(boss, "select public.admin_set_suspended($1, false)", cat);
      expect([await marked(cat), (await state()).total]).toEqual([true, 2]);
    });

    it("a name as long as a book is cut, when it's written and wherever the admin reads it", async () => {
      await turn(true);
      const ada = await comes("ada@people.example");
      await as(ada, "update public.profiles set first_name = repeat('a', 9000000), last_name = repeat('b', 300)");
      expect((await sql("select length(first_name) as a, length(last_name) as b from public.profiles where id = $1", ada))[0]).toEqual({ a: 120, b: 120 });
      const gus = await one("insert into auth.users (email, email_confirmed_at, raw_user_meta_data) values ('gus@people.example', now(), jsonb_build_object('first_name', repeat('g', 500), 'full_name', repeat('g', 500))) returning id::text as r");
      expect(await one("select greatest(length(first_name), length(last_name)) <= 120 as r from public.profiles where id = $1", gus)).toBe(true);
      // one from before stays until it's written again, and can't fill the lists
      await space(ada);
      await sql("alter table public.profiles disable trigger trg_door_name"); await sql("update public.profiles set first_name = repeat('a', 2000000), last_name = repeat('b', 2000000) where id = $1", ada); await sql("alter table public.profiles enable trigger trg_door_name");
      await sql("insert into public.content_reports (reporter_id, subject_type, reason, subject_name, only_kanbo) values ($1, 'person', 'spam', 'X', true)", ada);
      const size = async (q: string, ...p: unknown[]) => JSON.stringify(await as(boss, q, ...p)).length;
      expect((await state()).people.find((p: Any) => p.id === ada).name).toHaveLength(241);
      for (const q of ["select public.admin_door()", "select * from public.admin_accounts()", "select * from public.admin_billing()", "select * from public.admin_workspaces()", "select * from public.admin_reports()"]) expect(await size(q), q).toBeLessThan(9000);
      expect(await size("select public.admin_account_detail($1)", ada)).toBeLessThan(9000);
      // (the rest of it can still be written by somebody who has one from before)
      await as(boss, "select public.admin_set_approved($1, true)", ada);
      expect(await says(as(ada, "update public.profiles set avatar_url = 'x'"))).toBe("it worked");
    });

    it("the switch can be turned off whatever is wrong with the list, and the page is told", async () => {
      await turn(true);
      await comes("ada@people.example");
      await sql("alter table public.access_requests rename to requests_gone");
      try {
        expect(await state()).toMatchObject({ open: true, limit: 100, today: 1, no_list: true, people: [] });
        expect(await turn(false)).toMatchObject({ open: false, no_list: true });
        expect(await one("select open as r from public.door")).toBe(false);
        await sql("alter function public.admin_door() rename to admin_door_gone");
        expect(await turn(true, 9)).toMatchObject({ open: true, limit: 9, no_list: true });
        await sql("alter function public.admin_door_gone() rename to admin_door");
      } finally { await sql("alter table public.requests_gone rename to access_requests"); }
      expect(await one("select open as r from public.door")).toBe(true);
      expect((await state()).no_list).toBeUndefined();
    });

    it.each(["the admin's list of requests", "the function that emails them"])("approving a request through %s lifts the mark", async (way) => {
      await turn(true);
      const ada = await comes("ada@people.example");
      await as(ada, "insert into public.access_requests (name, email) values ('Ada', 'ada@people.example')");
      const id = await one("select id::text as r from public.access_requests");
      if (way.startsWith("the admin")) await as(boss, "select public.approve_access_request($1::uuid)", id);
      else await sql("update public.access_requests set status = 'approved' where id = $1", id);
      expect(await marked(ada)).toBe(false);
    });

    it("and so does approving their company's domain", async () => {
      await turn(true);
      const dee = await comes("dee@northwind.example"), ada = await comes("ada@people.example");
      await as(boss, "insert into public.approved_domains (domain) values ('northwind.example')");
      expect([await marked(dee), await marked(ada)]).toEqual([false, true]);
    });
  });

  describe("the file itself", () => {
    it("names nobody's address", () => {
      const text = readFileSync(new URL(`../../migrations/${FILE}`, import.meta.url), "utf8") + readFileSync(UNDO, "utf8");
      expect(text.match(/[a-z0-9._-]+@[a-z0-9-]+\.[a-z]{2,}/gi) ?? []).toEqual([]);
    });

    it("every line of VERIFY is true; twice, and after 0026, 0041 and 0042 again, it all still holds and nobody's place changes", async () => {
      const sel = readFileSync(new URL(`../../migrations/${FILE}`, import.meta.url), "utf8").split("-- VERIFY")[1].split("\n").slice(1).map((l) => l.replace(/^-- ?/, "")).join("\n");
      const right = async () => { const r = (await sql(sel))[0]; expect(Object.entries(r).filter(([, v]) => v !== true)).toEqual([]); expect(Object.keys(r).length).toBe(12); };
      await right();
      await turn(true, 7);
      const ada = await comes("ada@people.example");
      for (const f of [FILE, "0026_access_requests.sql", "0041_security_hardening_2.sql", "0042_rollout_hardening.sql", "0066_getting_in.sql", "0067_leaving.sql"]) await applyFile(pg, f);
      await right();
      expect(await state()).toMatchObject({ open: true, limit: 7, today: 1 });
      expect([await isIn(ada), await marked(ada)]).toEqual([true, true]);
      expect(await isIn(await comes("ben@people.example"))).toBe(true);
      expect(await says(as(ada, "select public.create_api_key('Mine')"))).toMatch(/^Connecting other apps opens/);
    }, 60_000);

    it("a table that comes with a later update is caught up with when the admin looks", async () => {
      await sql("drop trigger trg_door_guard on public.api_keys");
      await state();
      expect(await one("select count(*)::int as r from pg_trigger where tgname = 'trg_door_guard' and tgrelid = 'public.api_keys'::regclass")).toBe(1);
    });

    it("where the files' table takes no trigger, all the rest goes in and VERIFY says which line isn't true", async () => {
      const text = readFileSync(new URL(`../../migrations/${FILE}`, import.meta.url), "utf8"), line = "create trigger trg_door_file before";
      await sql("drop trigger trg_door_file on storage.objects");
      expect(text.split(line)).toHaveLength(2);
      await pg.exec(text.replace(line, `raise insufficient_privilege; ${line}`));
      const sel = text.split("-- VERIFY")[1].split("\n").slice(1).map((l) => l.replace(/^-- ?/, "")).join("\n");
      expect(Object.entries((await sql(sel))[0]).filter(([, v]) => v !== true)).toEqual([["every_upload", false]]);
      await applyFile(pg, FILE);
      expect(Object.values((await sql(sel))[0]).every((v) => v === true)).toBe(true);
    }, 60_000);

    it("the undo goes through where Supabase keeps the files' trigger: it stays and does nothing", async () => {
      await turn(true);
      const ada = await comes("ada@people.example");
      const undo = readFileSync(UNDO, "utf8"), line = "drop trigger if exists trg_door_file on storage.objects;";
      expect(undo.split(line)).toHaveLength(2);
      await pg.exec(undo.replace(line, "raise insufficient_privilege;"));
      expect(await says(sql("insert into storage.objects (bucket_id, name, owner_id, metadata) values ('task-files', 'x', $1, '{\"size\": 999999999}')", ada))).toBe("it worked");
      expect(await sql("select proname from pg_proc where pronamespace = 'public'::regnamespace and proname like 'door\\_%'")).toEqual([{ proname: "door_on_file" }]);
      await applyFile(pg, FILE);
      await turn(true);
      expect(await knock(ada)).toBe(true);
      expect(await says(sql("insert into storage.objects (bucket_id, name, owner_id, metadata) values ('task-files', 'y', $1, '{\"size\": 1}')", ada))).toMatch(/row-level security/);
    }, 60_000);

    it("the undo leaves no trace, and puts back in the waiting room only those nobody approved", async () => {
      await turn(true);
      const ada = await comes("ada@people.example"), ben = await comes("ben@people.example");
      await as(boss, "select public.admin_set_approved($1, true)", ben);
      await pg.exec(readFileSync(UNDO, "utf8"));
      expect([await isIn(ada), await isIn(ben), await isIn(olive)]).toEqual([false, true, true]);
      expect(await sql("select proname from pg_proc where pronamespace = 'public'::regnamespace and proname ~ '^(door_|my_door|admin_door)'")).toEqual([]);
      expect(await sql("select relname from pg_class where relnamespace = 'public'::regnamespace and relname like 'door%'")).toEqual([]);
      expect(await sql("select tablename from pg_policies where policyname like 'new people%'")).toEqual([]);
      expect(await sql("select md5(string_agg(p.prosrc, '' order by p.oid::regprocedure::text)) as r from pg_proc p where p.pronamespace = 'public'::regnamespace")).toEqual(was);
      expect(await sql("select tgname from pg_trigger where tgname ~ '^trg_(z_)?door|^trg_profile_door' or tgname = 'on_auth_user_new_people'")).toEqual([]);
      expect(await isIn(await comes("cat@people.example"))).toBe(false);
      await pg.exec(readFileSync(UNDO, "utf8"));
      await applyFile(pg, FILE);
      expect(await one("select open as r from public.door")).toBe(false);
    }, 60_000);
  });
});
