// @vitest-environment node
// 0069 (the CRM is the paid part) on the real database files: the contract the pages are written against, every refusal,
// and what a team's sequences, workflows, mailboxes, campaigns and tasks do while its CRM is closed and once it's opened
// again. With a pretend Google and Amazon. Skipped where PGlite isn't installed (supabase/tests/pglite/README.md).
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { applyFile, asPerson, makeUser, migrationFiles, migrationSql, type Pg } from "../../tests/pglite/harness.ts";
import { CRM_CLOSED, CRM_GUESTS } from "./api/crmHandlers.ts";
import { caller, keyFor, query, userDb } from "./api/crmTestkit.ts";
import { tick as campaignsTick } from "./campaigns/send.ts";
import { CampaignsWorld, studio } from "./campaigns/testkit.ts";
import { act, hook, problem, tick, unsubscribe } from "./crm/serverActions.ts";
import { NOT_ON, unsubscribeToken } from "./crm/server.ts";
import { client, connect, crmDatabase, hasPglite, team, World, type Team } from "./crm/serverTestkit.ts";
import { crmReady } from "./mcp/crmTools.ts";

// deno-lint-ignore no-explicit-any
type Any = any;
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const FILE = migrationFiles().find((f) => f.startsWith("0069"))!, UNDO = new URL("../../rollback/0069_crm_paid_undo.sql", import.meta.url);
const ALL_DAY = { from: "00:00", to: "24:00", timezone: "Europe/London", businessDays: false, exitOnMeeting: true };
const day = (n = 0) => new Date(Date.now() + n * DAY).toISOString().slice(0, 10);

describe.skipIf(!hasPglite)("the CRM as the paid part", () => {
  let pg: Pg, boss = "";
  const rows = async (q: string, ...p: unknown[]) => (await pg.query<Any>(q, p)).rows;
  const one = async (q: string, ...p: unknown[]) => (await rows(q, ...p))[0]?.r;
  const as = async (id: string, q: string, ...p: unknown[]) => (await asPerson<Any>(pg, id, q, p))[0]?.r;
  const says = async (p: Promise<unknown>) => { try { await p; } catch (e) { return `${(e as Any).code}: ${(e as Error).message}`; } return "it worked"; };
  const visitor = (q: string) => pg.transaction(async (t) => {
    await t.query("select set_config('role', 'anon', true), set_config('request.jwt.claims', '{\"role\": \"anon\"}', true)");
    return (await t.query<Any>(q)).rows;
  });
  const turn = (on: boolean) => as(boss, "select public.admin_crm_paid($1) as r", on);
  const decide = (ws: string, state: string, until: string | null = null, note: string | null = null) => as(boss, "select public.admin_crm_team($1, $2, $3, $4) as r", ws, state, until, note);
  const mine = (id: string) => as(id, "select public.my_crm() as r");
  const ask = (id: string, ws: string, words = "") => as(id, "select public.crm_ask($1, $2) as r", ws, words);
  const isOpen = (ws: string) => one("select public.crm_is_open($1) as r", ws);
  const listed = async (ws: string) => (await as(boss, "select public.admin_crm() as r")).teams.find((t: Any) => t.id === ws);
  /** As if it had been closed this long ago. */
  const closedFor = async (ws: string, ms: number) => { await rows("update public.paid_crm set since = now() - interval '1 year'"); await rows("update public.paid_crm_teams set closed_at = now() - $2::interval where workspace_id = $1", ws, `${ms / 1000} seconds`); };
  const person = async (name: string, more = "approved = true") => { const id = await makeUser(pg, `${name}-${crypto.randomUUID().slice(0, 6)}@people.example`, name[0].toUpperCase() + name.slice(1)); await rows(`update public.profiles set ${more} where id = $1`, id); return id; };
  /** A team that has never opened the CRM. */
  const plain = async (owner: string, name = "Gantry Works") => {
    const ws = await one("insert into public.workspaces (name, owner_id) values ($1, $2) returning id::text as r", name, owner);
    await rows("insert into public.workspace_members (workspace_id, user_id, email, role, status) select $1, $2, email, 'owner', 'active' from auth.users where id = $2 on conflict do nothing", ws, owner);
    return ws as string;
  };
  const join = (ws: string, id: string, role: string, status = "active") => rows("insert into public.workspace_members (workspace_id, user_id, email, role, status) select $1, $2, email, $3, $4 from auth.users where id = $2", ws, id, role, status);
  const everything = async () => JSON.stringify(await rows(`select 'f ' || p.oid::regprocedure || md5(pg_get_functiondef(p.oid)) || coalesce(p.proacl::text, '') as r from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prokind = 'f'
    union all select 'c ' || c.relname || coalesce(c.relacl::text, '') from pg_class c where c.relnamespace = 'public'::regnamespace union all select 't ' || t.tgname || t.tgrelid::regclass from pg_trigger t where not t.tgisinternal
    union all select 'p ' || policyname || tablename || coalesce(qual, '') || coalesce(with_check, '') from pg_policies union all select 'v ' || version from public.schema_migrations order by 1`));
  let before = "", roleBefore = "";

  beforeAll(async () => {
    pg = await crmDatabase();
    for (const f of migrationFiles()) if (/^006[45678]/.test(f)) await applyFile(pg, f);
    before = await everything(); roleBefore = await one("select prosrc as r from pg_proc where oid = 'public.crm_role_of(uuid,uuid)'::regprocedure");
    await applyFile(pg, FILE);
  }, 120_000);
  afterAll(async () => { await pg?.close(); });
  beforeEach(async () => {
    await rows("update public.paid_crm set paid = false, since = null, first_on = null");
    for (const t of ["notify_queue", "admin_audit", "rate_limits"]) await rows(`delete from public.${t}`);
    await rows("delete from public.workspaces"); await rows("delete from auth.users");
    boss = await person("boss", "approved = true, is_admin = true");
  });

  describe("off, as it arrives", () => {
    it("changes one line of who may use a CRM, and every team has it", async () => {
      expect(await one("select prosrc as r from pg_proc where oid = 'public.crm_role_of(uuid,uuid)'::regprocedure")).toBe(roleBefore.replace(/;\n$/, "\n     and public.crm_is_open(p_ws);\n"));
      expect(await one("select prosrc as r from pg_proc where oid = 'public.crm_team_role(uuid,uuid)'::regprocedure")).toBe(roleBefore);
      const t = await team(pg, { ann: "owner", bob: "member", gus: "guest" });
      expect(await mine(t.people.ann)).toEqual({ paid: false, teams: [{ id: t.ws, open: true, until: null, asked: null }] });
      expect(await mine(t.people.gus)).toEqual({ paid: false, teams: [] });
      expect(await as(boss, "select public.admin_crm() as r")).toMatchObject({ paid: false, since: null, holds: true, teams: [{ id: t.ws, state: "none", until: null, note: "", asked: null, asked_by: null, words: "", set_at: null }] });
      expect(await one("select public.paid_crm_from('crm_outbox') as r")).toBe("crm_outbox");       // (and the minute's work is looked for where it always was)
      expect(await says(ask(t.people.ann, t.ws))).toBe("KB068: Your team has the CRM already.");
    });
    it("running it again changes nothing, and its undo leaves the database as it was", async () => {
      const now = await everything();
      await applyFile(pg, FILE); expect(await everything()).toBe(now);
      const undo = readFileSync(UNDO, "utf8");
      await pg.exec(undo); expect(await everything()).toBe(before);
      await pg.exec(undo); expect(await everything()).toBe(before);
      await applyFile(pg, FILE); const had = new Set(JSON.parse(now).map((x: Any) => x.r)); expect(JSON.parse(await everything()).map((x: Any) => x.r).filter((x: string) => !had.has(x))).toEqual([]);
    });
    it("stops, changing nothing, where 0068 isn't in", async () => {
      await rows("delete from public.schema_migrations where version = '0068'");
      const now = await everything();
      try { expect(await says(applyFile(pg, FILE))).toBe("P0001: Run 0068 (new people) first. Nothing has changed."); await pg.exec("rollback"); expect(await everything()).toBe(now); }
      finally { await rows("insert into public.schema_migrations (version) values ('0068')"); }
    });
  });

  describe("who may see and change it", () => {
    it("nobody reads the two tables, whoever they are, and visitors can ask nothing", async () => {
      const t = await team(pg, { ann: "owner" });
      for (const table of ["paid_crm", "paid_crm_teams"]) for (const verb of [`select * from public.${table}`, `delete from public.${table}`, `insert into public.${table} default values`]) {
        for (const id of [t.people.ann, boss]) expect(await says(as(id, verb))).toMatch(/^42501: permission denied/);
        expect(await says(visitor(verb))).toMatch(/^42501: permission denied/);
      }
      for (const q of ["my_crm()", `crm_ask('${t.ws}', '')`, "admin_crm()", "admin_crm_paid(true)", `admin_crm_team('${t.ws}', 'on')`, `crm_is_open('${t.ws}')`, "paid_crm_from('crm_outbox')"]) expect(await says(visitor(`select public.${q}`)), q).toMatch(/^42501: permission denied/);
      for (const q of [`crm_is_open('${t.ws}')`, `crm_team_role('${t.people.ann}', '${t.ws}')`, "paid_crm_from('crm_outbox')", "paid_crm_park()", "paid_crm_having()", "paid_crm_wake_all()", `paid_crm_wake('${t.ws}', now())`, "paid_crm_attach()", `paid_crm_mail('${boss}', null, 'x', 'x', '{}')`]) expect(await says(as(t.people.ann, `select public.${q}`)), q).toMatch(/^42501: permission denied/);
    });
    it("the switch and the teams are Kanbo's admin's alone", async () => {
      const t = await team(pg, { ann: "owner", cat: "admin" });
      for (const id of [t.people.ann, t.people.cat]) for (const q of ["admin_crm()", "admin_crm_paid(true)", "admin_crm_paid(null)", `admin_crm_team('${t.ws}', 'on')`, `admin_crm_team('${t.ws}', 'free')`]) expect(await says(as(id, `select public.${q}`))).toBe("P0001: not authorized");
      expect(await one("select paid as r from public.paid_crm")).toBe(false);
    });
  });

  describe("the switch", () => {
    it("on: a team with a CRM keeps it, one without hasn't got it, and a decision made before stands; off: everybody has it, and the decisions stay", async () => {
      const t = await team(pg, { ann: "owner", bob: "member" }), u = await team(pg, { una: "owner" }), ada = await person("ada"), ws = await plain(ada);
      await decide(u.ws, "off", null, "They left us");
      expect(await isOpen(u.ws)).toBe(true);                                         // (nothing yet: the switch is off)
      const out = await turn(true);
      expect(out).toMatchObject({ paid: true, holds: true, since: expect.any(String), total: 3 });
      expect(await listed(t.ws)).toMatchObject({ state: "on", note: "Had it before it was paid", people: 2, records: 0, name: expect.stringMatching(/^Studio/), owner: expect.stringMatching(/^ann@/), set_at: expect.any(String) });
      expect(await listed(u.ws)).toMatchObject({ state: "off", note: "They left us" });
      expect(await listed(ws)).toMatchObject({ state: "none", note: "", set_at: null, people: 1 });
      expect([await isOpen(t.ws), await isOpen(u.ws), await isOpen(ws)]).toEqual([true, false, false]);
      expect(await mine(ada)).toEqual({ paid: true, teams: [{ id: ws, open: false, until: null, asked: null }] });
      expect(await says(as(ada, "select public.crm_start($1) as r", ws))).toMatch(/CRM_FORBIDDEN/);
      const since = out.since;
      expect((await turn(true)).since).toBe(since);                                  // (pressed twice: nothing new)
      expect(await turn(false)).toMatchObject({ paid: false, since: null });
      expect([await isOpen(t.ws), await isOpen(u.ws), await isOpen(ws)]).toEqual([true, true, true]);
      expect((await mine(ada)).teams[0]).toMatchObject({ open: true });
      await turn(true);
      expect([await listed(t.ws), await listed(u.ws), await listed(ws)].map((x) => x.state)).toEqual(["on", "off", "none"]);
    });
    it("on: a team that has Campaigns and never opened the CRM keeps it too; one that had them and hasn't now doesn't", async () => {
      const ada = await person("ada"), [ws, had] = [await plain(ada, "Gantry Works"), await plain(ada, "Before")];
      for (const x of [ws, had]) await as(boss, "select public.mkt_admin_set($1, true, 1000, 1000) as r", x);
      await as(boss, "select public.mkt_admin_set($1, false, 1000, 1000) as r", had);
      expect(await rows("select 1 from public.crm_objects")).toEqual([]);
      await turn(true);
      expect([await isOpen(ws), await isOpen(had), (await listed(ws)).state]).toEqual([true, false, "on"]);
      expect(await says(as(ada, "select public.mkt_setup($1) as r", ws))).toBe("it worked");
      await decide(ws, "off"); await turn(false); expect(await isOpen(ws)).toBe(true);
    });
    it("off and on again: only teams with a record of their own are added to those that have it, and each note is true", async () => {
      const ada = await person("ada"), was = await plain(ada, "Before"), looked = await plain(ada, "Sol & Co"), uses = await plain(ada, "Neo & Co"), sends = await plain(ada, "Fabrikam"), t = await team(pg, { ann: "owner" });
      await as(boss, "select public.mkt_admin_set($1, true, 1000, 1000) as r", was); await turn(true); await ask(ada, looked);
      expect([await listed(was), await listed(t.ws)].map((x) => x.note)).toEqual(["Had Campaigns before the CRM was paid", "Had it before it was paid"]);
      await turn(false);                                                             // for a moment: their tabs open by themselves, and an empty CRM is begun
      for (const ws of [looked, uses]) await as(ada, "select public.crm_start($1) as r", ws);
      await rows("insert into public.crm_records (workspace_id, object_id, name) select workspace_id, id, 'Acme' from public.crm_objects where workspace_id = $1 and slug = 'companies'", uses);
      await as(boss, "select public.mkt_admin_set($1, true, 1000, 1000) as r", sends);
      await turn(true);
      expect(await listed(looked)).toMatchObject({ state: "none", note: "", waiting: true, records: 0 }); expect(await isOpen(looked)).toBe(false);
      expect(await listed(uses)).toMatchObject({ state: "on", note: "Had records in it when the switch was turned on" }); expect(await listed(sends)).toMatchObject({ state: "on", note: "Had Campaigns when the switch was turned on" });
      expect([await isOpen(was), await isOpen(t.ws), await isOpen(uses), await isOpen(sends)]).toEqual([true, true, true, true]); expect((await listed(t.ws)).note).toBe("Had it before it was paid");
    });
    it("the admin's page is told whether the switch has been on before", async () => {
      expect((await as(boss, "select public.admin_crm() as r")).before).toBe(false); expect((await turn(true)).before).toBe(true); expect((await turn(false)).before).toBe(true);
    });
    it("the places only the server looks in show what their tables do, and nobody else reads them", async () => {
      const columns = async (x: string) => (await rows("select a.attname as r from pg_attribute a where a.attrelid = $1::regclass and a.attnum > 0 and not a.attisdropped order by a.attnum", `public.${x}`)).map((c) => c.r);
      for (const x of ["crm_enrollments", "mkt_campaigns", "mkt_domains"]) expect(await columns(`paid_${x}`), x).toEqual(await columns(x));
      const t = await team(pg, { ann: "owner" }), views = (await rows("select c.relname as r from pg_class c where c.relkind = 'v' and c.relname like 'paid\\_%'")).map((c) => c.r);
      expect(views).toHaveLength(11);
      for (const x of views) { expect(await says(as(t.people.ann, `select 1 as r from public.${x}`)), x).toMatch(/^42501/); expect(await says(visitor(`select 1 from public.${x}`)), x).toMatch(/^42501/); }
    });
    it("everything the admin does is in their log", async () => {
      const t = await team(pg, { ann: "owner" }), name = await one("select name as r from public.workspaces where id = $1", t.ws);
      await turn(true); await turn(true); await decide(t.ws, "trial", day(14), "Until we agree a price"); await decide(t.ws, "off"); await decide(t.ws, "on"); await turn(false);
      expect(await rows("select action, target, detail from public.admin_audit order by created_at, id")).toEqual(expect.arrayContaining([
        { action: "crm_paid", target: "the CRM", detail: "Only teams it's opened for" }, { action: "crm_team", target: name, detail: `CRM on trial until ${day(14)}` },
        { action: "crm_team", target: name, detail: "CRM off" }, { action: "crm_team", target: name, detail: "CRM on" }, { action: "crm_paid", target: "the CRM", detail: "Every team has it" }]));
      expect(await one("select count(*)::int as r from public.admin_audit")).toBe(5);              // (on twice is once)
    });
    it("says no to what makes no sense, in a sentence", async () => {
      const t = await team(pg, { ann: "owner" });
      for (const [state, until, want] of [["trial", null, /^KB068: Choose the last day/], ["trial", day(-1), /^KB068: Choose the last day/], ["trial", "infinity", /^KB068: Choose the last day/], ["free", null, /^KB068: Choose On/], ["none", null, /^KB068: Choose On/]] as const) expect(await says(decide(t.ws, state, until)), `${state} ${until}`).toMatch(want);
      expect(await says(decide(t.ws, "on", null, "x".repeat(501)))).toMatch(/^KB068: A note/);
      expect(await says(decide(crypto.randomUUID(), "on"))).toBe("KB068: That team isn’t here any more.");
      expect(await says(as(boss, "select public.admin_crm_paid(null)"))).toBe("KB068: Say on or off.");
      expect(await rows("select * from public.paid_crm_teams")).toEqual([]);
      await decide(t.ws, "trial", day(), "First"); await decide(t.ws, "on");
      expect(await listed(t.ws)).toMatchObject({ state: "on", until: null, note: "First" });
      await decide(t.ws, "on", null, ""); expect((await listed(t.ws)).note).toBe("");
    });
  });

  describe("a closed team", () => {
    it("has no CRM for anybody on it, keeps every row, and has all of it back", async () => {
      const t = await team(pg, { ann: "owner", cat: "admin", bob: "member", gus: "guest" });
      const db = (who: string) => client(pg, t.people[who]);
      const save = (who: string) => db(who).rpc("crm_save_records", { p_ws: t.ws, p_object: t.object("companies"), p_rows: [{ values: { [t.attr("companies", "name")]: "Fabrikam" } }], p_source: "person" });
      expect((await save("bob")).error).toBeNull();
      await turn(true);
      expect((await db("bob").from("crm_records").select("id")).data).toHaveLength(1);
      const held = await one("select count(*)::int as r from public.crm_records");
      await decide(t.ws, "off");
      for (const who of ["ann", "cat", "bob", "gus"]) {
        for (const table of ["crm_records", "crm_objects", "crm_attributes", "crm_settings", "crm_lists", "crm_views"]) expect((await db(who).from(table).select("*")).data, `${who} ${table}`).toEqual([]);
        expect((await save(who)).error?.message, who).toMatch(/CRM_FORBIDDEN/);
      }
      expect(await mine(t.people.ann)).toEqual({ paid: true, teams: [{ id: t.ws, open: false, until: null, asked: null }] });
      expect(await one("select count(*)::int as r from public.crm_records")).toBe(held);
      expect(await as(t.people.ann, "select count(*)::int as r from public.crm_my_workspaces()")).toBe(0);
      await decide(t.ws, "on");
      expect((await db("bob").from("crm_records").select("id")).data).toHaveLength(1);
      expect((await save("bob")).error).toBeNull();
    });
    it("one team closed leaves somebody's other team alone", async () => {
      const t = await team(pg, { ann: "owner" }), u = await team(pg, { una: "owner" });
      await join(u.ws, t.people.ann, "member");
      await turn(true); await decide(t.ws, "off");
      expect((await mine(t.people.ann)).teams.map((x: Any) => [x.id, x.open])).toEqual([[t.ws, false], [u.ws, true]]);
      expect((await client(pg, t.people.ann).from("crm_objects").select("workspace_id")).data.map((r: Any) => r.workspace_id)).toEqual(Array(5).fill(u.ws));
    });
    it("a trial is open to the end of its last day, UTC, and closed after it", async () => {
      const t = await team(pg, { ann: "owner" });
      await turn(true); await decide(t.ws, "trial", day());
      expect(await mine(t.people.ann)).toMatchObject({ teams: [{ open: true, until: day() }] });
      // whatever the database's own clock is set to
      for (const tz of ["Pacific/Kiritimati", "Pacific/Pago_Pago", "UTC"]) { await pg.exec(`set timezone = '${tz}'`); expect(await isOpen(t.ws), tz).toBe(true); }
      await pg.exec("reset timezone");
      await rows("update public.paid_crm_teams set until = until - 1");
      expect(await mine(t.people.ann)).toMatchObject({ teams: [{ open: false, until: day(-1) }] });
      await rows("update public.paid_crm set since = now() - interval '30 days'");
      expect(await one("select (public.paid_crm_closed_since($1) at time zone 'UTC')::text as r", t.ws)).toBe(`${day()} 00:00:00`);
      await decide(t.ws, "trial", day(3)); expect(await isOpen(t.ws)).toBe(true);
    });
    it("keeps what's Kanbo's: its tasks and their reminders, and can be left, emptied and deleted", async () => {
      const t = await team(pg, { ann: "owner", bob: "member", gus: "guest" });
      const made = await client(pg, t.people.ann).rpc("crm_save_task", { p_ws: t.ws, p_task: { title: "Call Fabrikam", assigneeIds: [t.people.bob] } });
      expect(made.error).toBeNull();
      const [{ id }] = await rows("select id::text as id from public.tasks where title = 'Call Fabrikam'");
      const who = [t.people.bob, t.people.gus], seen = () => client(pg, null).rpc("crm_svc_tasks_for", { p_users: who, p_tasks: [id] }).then((r) => r.data);
      const open = await seen();
      const guest = () => as(t.people.gus, "select count(*)::int as r from public.tasks where id = $1", id);
      expect(await guest()).toBe(0);
      await turn(true); await decide(t.ws, "off");
      expect(await as(t.people.bob, "select title as r from public.tasks where id = $1", id)).toBe("Call Fabrikam");
      expect(await guest()).toBe(0);
      expect(await seen()).toEqual(open);                                            // (the team still hears of it, a guest still doesn't)
      await as(t.people.bob, "update public.tasks set title = 'Call Fabrikam today' where id = $1 returning 1 as r", id);
      const on = (id_: string) => one("select id::text as r from public.workspace_members where workspace_id = $1 and user_id = $2", t.ws, id_);
      await as(t.people.ann, "select public.remove_member($1) as r", await on(t.people.bob)); await as(t.people.gus, "select public.remove_member($1) as r", await on(t.people.gus));
      expect(await one("select count(*)::int as r from public.workspace_members where workspace_id = $1", t.ws)).toBe(1);
      await rows("delete from auth.users where id = $1", t.people.gus);
      await as(t.people.ann, "delete from public.workspaces where id = $1 returning 1 as r", t.ws);
      expect(await rows("select workspace_id from public.crm_objects union all select workspace_id from public.paid_crm_teams")).toEqual([]);
    });
    it("its unread CRM notices aren't counted on the app's icon", async () => {
      const t = await team(pg, { ann: "owner" });
      await rows("insert into public.crm_notices (workspace_id, user_id, kind, title) values ($1, $2, 'mention', 'Ada mentioned you')", t.ws, t.people.ann);
      const n = () => one("select public.inbox_unread_for($1) as r", t.people.ann);
      await turn(true); expect(await n()).toBe(1); await decide(t.ws, "off"); expect(await n()).toBe(0);
    });
    it("the crm function says so, and somebody can still unsubscribe", async () => {
      const t = await team(pg, { ann: "owner" }), w = new World(), d = w.deps(pg), go = () => act(d, { userId: t.people.ann, db: client(pg, t.people.ann) }, { action: "mailAccounts", workspaceId: t.ws });
      expect(await go()).toEqual([]);
      await turn(true); await decide(t.ws, "off");
      expect(await go().catch((e) => problem(e))).toMatchObject({ status: 403, body: { error: "CRM_FORBIDDEN", message: NOT_ON } });
      await unsubscribe(d, await unsubscribeToken(d, t.ws, "jane@acme.example"));
      expect(await rows("select email, reason from public.crm_unsubscribes")).toEqual([{ email: "jane@acme.example", reason: "link" }]);
      // whatever else goes wrong with the question isn't a yes
      await pg.exec("alter function public.crm_is_open(uuid) rename to crm_is_open_x");
      try { expect(await go().catch((e) => problem(e))).toEqual(expect.any(Object)); } finally { await pg.exec("alter function public.crm_is_open_x(uuid) rename to crm_is_open"); }
      const busy = { ...d, admin: { ...d.admin, rpc: async () => ({ data: null, error: { code: "57014", message: "canceling statement" } }) } } as Any;
      await expect(tick(busy)).rejects.toThrow("The CRM can't be reached just now.");
    });
  });

  it("the API says why, and the connector offers no CRM tools", async () => {
    const t = await team(pg, { ann: "owner", gus: "guest" }), u = await team(pg, { una: "owner" }), db = userDb(pg), ann = keyFor(t.people.ann), gus = caller(db, keyFor(t.people.gus));
    const rec = (await client(pg, t.people.ann).rpc("crm_save_records", { p_ws: t.ws, p_object: t.object("companies"), p_rows: [{ values: { [t.attr("companies", "name")]: "Fabrikam" } }], p_source: "person" })).data.saved[0].id;
    const at = ["/crm/objects", `/crm/objects${query({ workspace: t.ws })}`, `/crm/records/${rec}`], say = async (c: ReturnType<typeof caller>, p: string) => { const r = await c("GET", p); return [r.status, r.body.error?.message]; };
    expect([await say(caller(db, ann), at[2]), await crmReady(db, ann)]).toEqual([[200, undefined], true]);
    await turn(true); await decide(t.ws, "off");
    for (const p of at) { expect(await say(caller(db, ann), p), p).toEqual([403, CRM_CLOSED]); expect(await say(gus, p), p).toEqual([403, CRM_GUESTS]); }
    expect(await crmReady(db, ann)).toBe(false);
    // one of two closed: the open one answers, and the other still says why
    await join(u.ws, t.people.ann, "member");
    expect([await say(caller(db, ann), at[0]), await say(caller(db, ann), at[1]), (await say(caller(db, ann), at[2]))[0]]).toEqual([[200, undefined], [403, CRM_CLOSED], 404]);
  });

  describe("asking for it", () => {
    it("an owner or admin of a closed team, and nobody else", async () => {
      const t = await team(pg, { ann: "owner", cat: "admin", bob: "member", gus: "guest" }), other = await team(pg, { una: "owner", ian: "admin" });
      await turn(true); await decide(t.ws, "off");
      const NO = "KB068: Only an owner or admin of the team can ask for the CRM.";
      for (const id of [t.people.bob, t.people.gus, other.people.una, other.people.ian]) expect(await says(ask(id, t.ws))).toBe(NO);
      expect(await says(ask(other.people.una, other.ws))).toBe("KB068: Your team has the CRM already.");
      expect(await says(ask(t.people.ann, crypto.randomUUID()))).toBe(NO);
      expect(await says(ask(t.people.ann, t.ws, "x".repeat(501)))).toBe("KB068: Say it in 500 characters or fewer.");
      await rows("update public.workspace_members set status = 'invited' where user_id = $1", t.people.cat); expect(await says(ask(t.people.cat, t.ws))).toBe(NO);
      await rows("update public.workspace_members set status = 'active' where user_id = $1", t.people.cat);
      for (const off of ["approved = false", "approved = true, suspended = true"]) {
        await rows(`update public.profiles set ${off} where id = $1`, t.people.ann);
        expect(await says(ask(t.people.ann, t.ws)), off).toBe(NO);
        expect(await mine(t.people.ann), off).toEqual({ paid: true, teams: [] });
      }
      expect(await rows("select 1 from public.notify_queue where event_key like 'crm-ask%'")).toEqual([]);
      expect(await ask(t.people.cat, t.ws, "  For our leads  ")).toEqual({ ok: true, asked: day() });
      expect((await mine(t.people.bob)).teams[0].asked).toBe(day());
      expect(await listed(t.ws)).toMatchObject({ state: "off", asked: day(), asked_by: expect.stringMatching(/^cat@/), words: "For our leads" });
    });
    it("somebody who came by themselves may ask for their own team, and it stays closed until it's opened", async () => {
      await turn(true);
      const ada = await person("ada"), ws = await plain(ada);
      await rows("insert into public.door_people (user_id, address, how) values ($1, 'x', 'self')", ada);
      expect(await mine(ada)).toEqual({ paid: true, teams: [{ id: ws, open: false, until: null, asked: null }] });
      expect(await ask(ada, ws, "We sell coffee")).toEqual({ ok: true, asked: day() });
      expect(await rows("select 1 from public.notify_queue where event_key like 'crm-ask%'")).toHaveLength(1);
      expect(await says(as(ada, "select public.crm_start($1) as r", ws))).toMatch(/CRM_FORBIDDEN/);
      await decide(ws, "trial", day(14)); expect(await as(ada, "select public.crm_start($1) as r", ws)).toBe(true);
    });
    it("somebody new who has used up their emails for the day is still heard, for each of their teams, and nothing else of theirs is", async () => {
      await turn(true);
      const ada = await person("ada"), asks = () => rows("select user_id::text as who from public.notify_queue where event_key like 'crm-ask%'");
      await rows("insert into public.door_people (user_id, address, how) values ($1, 'ada', 'self')", ada);
      await rows("insert into public.door_notices (who, to_user, channel, what) select 'ada', $1, 'email', 'x' || i from generate_series(1, 30) i", boss);
      for (let i = 0; i < 7; i++) expect(await ask(ada, await plain(ada, `Team ${i}`))).toEqual({ ok: true, asked: day() });
      expect(await asks()).toEqual(Array(7).fill({ who: boss }));
      const other = (to: string, key: string) => rows("insert into public.notify_queue (user_id, actor_id, channel, kind, event_key, bundle_key, title, payload) values ($1, $2, 'email', 'digest', $3, $3, 'x', '{}') returning id", to, ada, key);
      expect(await other(boss, "task:1")).toEqual([]); expect(await other(await person("ben"), "crm-ask:1")).toEqual([]);      // (only to Kanbo's admins)
    });
    it("tells each of Kanbo's admins once a day, with the words in the email and never in its subject", async () => {
      const t = await team(pg, { ann: "owner", cat: "admin" }), ben = await person("ben", "approved = true, is_admin = true"), sid = await person("sid", "approved = true, is_admin = true, suspended = true");
      await rows("update public.workspaces set name = 'Gantry & <Works>' where id = $1", t.ws);
      await turn(true); await decide(t.ws, "off");
      await ask(t.people.ann, t.ws, "Our <b>leads</b>"); await ask(t.people.cat, t.ws, "And our quotes");
      const got = await rows("select user_id::text as who, channel, event_key, payload from public.notify_queue where event_key like 'crm-ask%'");
      expect(got.map((r) => r.who).sort()).toEqual([boss, ben].sort()); expect(got.map((r) => r.who)).not.toContain(sid);
      const { email, url } = got[0].payload;
      expect([got[0].channel, url, email.subject]).toEqual(["email", "/admin", "Gantry & <Works> asked for the CRM"]);
      expect(email.text).toMatch(/^Gantry & <Works> asked for the CRM\n\nAsked by Ann Test, ann@\S+\nWhat it’s for: Our <b>leads<\/b>\n\nOpen the list: https:\/\/www\.kanbo\.co\.uk\/admin$/);
      expect(email.html).toContain("Our &lt;b&gt;leads&lt;/b&gt;"); expect(email.html).toContain("Gantry &amp; &lt;Works&gt;"); expect(email.html).not.toContain("<b>");
      expect(await listed(t.ws)).toMatchObject({ words: "And our quotes", asked_by: expect.stringMatching(/^cat@/) });
      // tomorrow is another day
      await rows("update public.paid_crm_teams set asked = asked - 1"); await rows("update public.notify_queue set event_key = event_key || 'y'");
      await ask(t.people.ann, t.ws); expect(await rows("select 1 from public.notify_queue where event_key like 'crm-ask%'")).toHaveLength(4);
      expect((await rows("select payload -> 'email' ->> 'text' as r from public.notify_queue where event_key like 'crm-ask%' and event_key not like '%y' limit 1"))[0].r).not.toContain("What it’s for");
    });
    it("ten in an hour, then one more that says others are waiting; and an email that fails loses no ask", async () => {
      await turn(true);
      const ada = await person("ada");
      for (let i = 0; i < 13; i++) await ask(ada, await plain(ada, `Team ${i}`));
      const subjects = (await rows("select title as r from public.notify_queue where event_key like 'crm-ask%' order by id")).map((x) => x.r);
      expect(subjects).toHaveLength(11); expect(subjects).toContain("More teams asked for the CRM");
      const ws = await plain(ada, "Last");
      await pg.exec("alter table public.notify_queue rename to nq");
      try { expect(await ask(ada, ws)).toEqual({ ok: true, asked: day() }); } finally { await pg.exec("alter table public.nq rename to notify_queue"); }
      expect((await listed(ws)).asked).toBe(day());
    });
    it("who's waiting for an answer comes first, then those with a CRM, then the rest", async () => {
      const t = await team(pg, { ann: "owner" }), ada = await person("ada"), [a, b, c] = [await plain(ada, "A"), await plain(ada, "B"), await plain(ada, "C")];
      await turn(true); await ask(ada, a); await ask(ada, c);
      const order = async () => (await as(boss, "select public.admin_crm() as r")).teams.map((x: Any) => x.id);
      expect(await order()).toEqual([c, a, t.ws, b]);
      await decide(c, "off");                                                         // (answered)
      expect((await order()).slice(0, 2)).toEqual([a, t.ws]);
    });
    it("of more than 500 teams the first 500 come, with how many there are, and any of them by its name", async () => {
      const ada = await person("ada"), find = (q: string | null) => as(boss, "select public.admin_crm($1) as r", q); await rows("insert into public.workspaces (name, owner_id, created_at) select 'Team ' || i, $1, now() - make_interval(mins => i) from generate_series(1, 519) i", ada);
      const far = await plain(ada, "50% Off & Söhne"); await rows("update public.workspaces set created_at = now() - interval '9 years' where id = $1", far);
      const all = await find(null); expect([all.total, all.teams.length, all.teams.some((x: Any) => x.id === far)]).toEqual([520, 500, false]); expect(await as(boss, "select public.admin_crm() as r")).toEqual(all);
      for (const q of ["50% off", " söhne ", "&"]) expect(await find(q), q).toMatchObject({ total: 1, teams: [{ id: far, name: "50% Off & Söhne", state: "none" }] });
      expect(await find("team 51")).toMatchObject({ total: 11 }); expect(await find("no such team")).toMatchObject({ total: 0, teams: [], paid: false, holds: true }); expect((await find("  ")).total).toBe(520);
      expect(await says(as(ada, "select public.admin_crm('team') as r"))).toBe("P0001: not authorized");
    });
    it("a request waits until something is decided about that team, whatever it is; asked again, it waits again", async () => {
      const ada = await person("ada"), ws = await plain(ada), both = async () => [(await mine(ada)).teams[0].asked, (await listed(ws)).waiting, (await listed(ws)).asked];
      await turn(true); expect(await both()).toEqual([null, false, null]);
      await ask(ada, ws); expect(await both()).toEqual([day(), true, day()]);
      for (const [state, until] of [["off", null], ["trial", day(3)], ["on", null], ["off", null]] as const) { await decide(ws, state, until); expect(await both(), state).toEqual([null, false, day()]); }
      await ask(ada, ws, "Once more"); expect(await both()).toEqual([day(), true, day()]);
    });
    it("what somebody wrote, their name and their address go with their account; that the team asked stays", async () => {
      const t = await team(pg, { ann: "owner", cat: "admin" }); await turn(true); await decide(t.ws, "off");
      await rows("update public.profiles set first_name = 'Cat', last_name = 'Lovelace' where id = $1", t.people.cat);
      await ask(t.people.cat, t.ws, "Ring Cat Lovelace on 01632 960000");
      const held = async () => JSON.stringify(await rows("select to_jsonb(x) as r from public.paid_crm_teams x union all select to_jsonb(q) from public.notify_queue q where q.event_key like 'crm-ask%'"));
      expect(await held()).toMatch(/Lovelace/);
      await rows("insert into public.account_leaving (user_id, content) values ($1, true)", t.people.cat); await rows("delete from auth.users where id = $1", t.people.cat);
      expect(await held()).not.toMatch(/Lovelace|01632|cat@|cat-/i);
      expect(await rows("select title from public.notify_queue where event_key like 'crm-ask%'")).toEqual([{ title: expect.stringMatching(/asked for the CRM$/) }]);
      expect(await listed(t.ws)).toMatchObject({ waiting: true, asked: day(), asked_by: null, words: "" });
    });
  });

  describe("somebody who deletes their account", () => {
    it("goes from a closed team's CRM as they do from an open one's: also from what was under way as it closed", async () => {
      const shut: Record<string, unknown> = {};
      for (const state of ["on", "off"]) {
        await turn(false);
        const t = await team(pg, { ann: "owner", ada: "member", bob: "member" }), { ann, ada, bob } = t.people, mail = (await one("select email as r from auth.users where id = $1", ada)) as string;
        await rows("update public.profiles set first_name = 'Ada', last_name = 'Lovelace' where id = $1", ada);
        const company = await one("insert into public.crm_records (workspace_id, object_id, name, created_by) select workspace_id, id, 'Acme', $2 from public.crm_objects where workspace_id = $1 and slug = 'companies' returning id::text as r", t.ws, ada);
        const f = await one("insert into public.crm_workflows (workspace_id, name, draft, published, enabled, version, created_by, published_by) values ($1, 'F', '{}', '{}', true, 1, $2, $2) returning id::text as r", t.ws, ann), box = async (who: string) => await one("insert into public.crm_mailboxes (workspace_id, user_id, address, enabled) select $1, id, email, true from auth.users where id = $2 returning id::text as r", t.ws, who), anns = await box(ann), adas = await box(ada);
        for (const s of ["queued", "running", "waiting", "done", "failed"]) await rows("insert into public.crm_workflow_runs (workspace_id, workflow_id, version, status, trigger, claimed_at) values ($1, $2, 1, $3, $4, now())", t.ws, f, s, JSON.stringify({ type: "manual", actor: { type: "user", id: ada, name: "Ada Lovelace", email: mail } }));
        for (const s of ["queued", "sending", "sent", "failed"]) for (const [who, m] of [[ann, anns], [ada, adas]]) await rows("insert into public.crm_outbox (workspace_id, user_id, mailbox_id, kind, status, record_id, claimed_at, subject, body, to_addrs, send_at) values ($1, $2, $3, 'single', $4, $5, now(), 'Hello', 'x', '{sue@acme.example}', now() + interval '1 day')", t.ws, who, m, s, company);
        await rows("insert into public.crm_interactions (workspace_id, kind, at, title, user_id, participants) values ($1, 'email', now(), 'Our contract', $2, $3::jsonb)", t.ws, ann, JSON.stringify([{ name: "Ada Lovelace", email: mail, role: "from" }]));
        await rows("insert into public.crm_notes (workspace_id, record_id, title, created_by) values ($1, $2, 'Hers', $3)", t.ws, company, ada); await rows("insert into public.crm_notices (workspace_id, user_id, kind, title, link, actor) values ($1, $2, 'shared', 'Ada Lovelace shared a list with you', '/crm', $3)", t.ws, bob, ada);
        await rows("insert into public.crm_events (workspace_id, workflow_id, type, record_id, actor) values ($1, $2, 'record_created', $3, $4)", t.ws, f, company, ada);
        await turn(true); await decide(t.ws, state);
        // (their name, their address and, where a column points at somebody, they themselves)
        const left = async (what: string) => {
          const out: string[] = [];
          for (const { c, x } of await rows("select column_name as c, table_name as x from information_schema.columns join information_schema.tables using (table_schema, table_name) where table_schema = 'public' and table_type = 'BASE TABLE' and data_type in ('text', 'jsonb', 'ARRAY', 'uuid')")) {
            const n = (await rows(`select count(*)::int as n from public."${x}" where "${c}"::text ~* $1`, what))[0].n; if (n) out.push(`${x}.${c} ${n}`);
          }
          return out.sort();
        };
        expect(await left(`Ada Lovelace|${mail}`)).toEqual(expect.arrayContaining(["crm_interactions.participants 1", "crm_notices.title 1", "crm_workflow_runs.trigger 5"]));
        await rows("delete from auth.users where id = $1", ada); while ((await one("select public.leaving_names_next(50) as r")).more) { /* part by part */ }
        expect(await left(`Ada Lovelace|${mail}`), state).toEqual([]);
        const them = await left(ada);
        // and a record that's deleted isn't pointed at any more (its deletion is asked by the server: nobody gets into a closed CRM)
        await rows("delete from public.crm_records where id = $1", company); shut[state] = { them, record: await left(company) };
        expect((await rows("select status from public.crm_workflow_runs union all select status from public.crm_outbox order by 1")).map((r) => r.status), state).toEqual(["done", "failed", "failed", "queued", "queued", "running", "sending", "sent", "waiting"]);
        await rows("delete from public.workspaces where id = $1", t.ws);
      }
      expect(shut.off).toEqual(shut.on);
    }, 60_000);
    it("and nothing else gets past: a closed team's run or email isn't taken with a change of its own beside it", async () => {
      const t = await team(pg, { ann: "owner" }); await turn(true);
      const f = await one("insert into public.crm_workflows (workspace_id, name, draft, published, enabled, version, created_by, published_by) values ($1, 'F', '{}', '{}', true, 1, $2, $2) returning id::text as r", t.ws, t.people.ann);
      await rows("insert into public.crm_workflow_runs (workspace_id, workflow_id, version, status, trigger) values ($1, $2, 1, 'queued', '{}'), ($1, $2, 1, 'running', '{}')", t.ws, f); await decide(t.ws, "off");
      expect(await rows("update public.crm_workflow_runs set status = 'running', trigger = '{\"type\": \"manual\"}' where status = 'queued' returning 1")).toEqual([]);
      expect(await rows("update public.crm_workflow_runs set steps = '[{}]', trigger = '{}' where status = 'running' returning 1")).toEqual([]);
      expect(await rows("update public.crm_workflow_runs set trigger = '{\"type\": \"manual\"}' where status = 'running' returning 1")).toHaveLength(1);
    });
  });

  describe("what works by itself", () => {
    const minute = async (w: World, d: ReturnType<World["deps"]>, n = 1) => { for (let i = 0; i < n; i++) { w.pass(MIN); await tick(d); await w.settle(); } };
    async function busy() {
      const t = await team(pg, { ann: "owner", bob: "member" }), w = new World(), d = w.deps(pg); w.time = Date.now();
      d.sleep = async (ms) => { w.time += ms; };
      await rows("update public.crm_settings set look_ups = false");
      const go = (action: string, args: object = {}) => act(d, { userId: t.people.ann, db: client(pg, t.people.ann) }, { ...args, action, workspaceId: t.ws }) as Promise<Any>;
      const box = w.box(`ann.${t.ws.slice(0, 8)}@studio.test`), account = await connect(pg, t.people.ann, box), m = await go("saveMailbox", { mailAccountId: account, share: "subject" }); await w.settle();
      const people = (await client(pg, t.people.ann).rpc("crm_save_records", { p_ws: t.ws, p_object: t.object("people"), p_rows: ["Jane", "Tom"].map((n) => ({ values: { [t.attr("people", "name")]: { first: n, last: "", full: n }, [t.attr("people", "email_addresses")]: [`${n.toLowerCase()}@acme.com`] } })), p_source: "person" })).data.saved.map((r: Any) => r.id);
      const sent = () => box.mails.filter((x) => x.labels.includes("SENT")).map((x) => x.headers.Subject);
      return { t, w, d, go, box, m, people, sent };
    }
    const flow = async (t: Team, graph: object) => await one("insert into public.crm_workflows (workspace_id, name, draft, published, enabled, version, created_by, published_by) values ($1, 'Flow', $2::jsonb, $2::jsonb, true, 1, $3, $3) returning id::text as r", t.ws, JSON.stringify(graph), t.people.ann) as string;
    const notify = (to: string) => ({ id: "b", type: "notify", config: { to: [to], title: "Look", body: "" }, next: {} });

    it("a sequence, emails, a workflow and a mailbox stand still while it's closed, and nobody is marked as having left", async () => {
      const { t, w, d, go, box, m, people, sent } = await busy();
      const seq = (await client(pg, t.people.ann).from("crm_sequences").insert({ workspace_id: t.ws, name: "Welcome", steps: [{ id: "a", delayDays: 0, subject: "First", body: "Hi", reply: false }, { id: "b", delayDays: 3, subject: "Second", body: "Again", reply: false }], settings: ALL_DAY, enabled: true, created_by: t.people.ann, access: { workspace: 2, members: {} } }).select("*").single()).data.id;
      expect((await client(pg, t.people.ann).rpc("crm_publish_sequence", { p_id: seq })).error).toBeNull();
      await go("enroll", { sequenceId: seq, recordIds: people, mailboxId: m.id });
      await minute(w, d); await minute(w, d, 7);
      expect(sent()).toEqual(["First", "First"]);
      const slow = await flow(t, { trigger: { type: "manual", config: {} }, first: "a", blocks: { a: { id: "a", type: "delay", config: { amount: 2, unit: "day" }, next: { next: "b" } }, b: notify(t.people.bob) } });
      await go("runWorkflow", { id: slow, on: {} }); await w.settle();
      const clock = await flow(t, { trigger: { type: "schedule", config: { every: "hour", time: "00:00", timezone: "UTC" } }, first: "b", blocks: { b: notify(t.people.bob) } });
      await go("sendEmail", { mailboxId: m.id, to: ["sue@acme.com"], subject: "Tomorrow", body: "x", sendAt: new Date(w.time + DAY).toISOString() });
      await go("sendEmail", { mailboxId: m.id, to: ["sue@acme.com"], subject: "In ten days", body: "x", sendAt: new Date(w.time + 10 * DAY).toISOString() });
      await w.settle();

      await turn(true); await decide(t.ws, "off");
      const state = async () => JSON.stringify(await rows(`select to_jsonb(x) as r from public.crm_enrollments x union all select to_jsonb(x) from public.crm_outbox x union all select to_jsonb(x) from public.crm_workflow_runs x
        union all select to_jsonb(x) from public.crm_workflows x union all select to_jsonb(x) from public.crm_mailboxes x union all select to_jsonb(x) from public.crm_mailbox_state x union all select to_jsonb(x) from public.crm_sequences x union all select to_jsonb(x) from public.crm_notices x`));
      const was = await state(), asked = w.requests.length, went = sent().length;
      await rows("delete from public.rate_limits");                                  // (so that the hourly tidying has its turn)
      for (let i = 0; i < 10; i++) { w.pass(DAY / 2); await tick(d); await w.settle(); }
      expect(JSON.parse(await state())).toEqual(JSON.parse(was));
      expect(await rows("select * from public.crm_svc_lost_workflows(100)")).toEqual([]);
      expect([w.requests.length, sent().length]).toEqual([asked, went]);
      expect((await hook(d, "x".repeat(40), { body: "{}", type: "application/json", query: {} })).status).toBe(404);

      // opened again after five days: as far off as they were
      await closedFor(t.ws, 5 * DAY); await rows("update public.crm_enrollments set next_at = next_at - interval '5 days'"); await rows("update public.crm_workflow_runs set resume_at = resume_at - interval '5 days' where resume_at is not null"); await rows("update public.crm_outbox set send_at = send_at - interval '5 days' where status = 'queued'");
      const due = async () => (await rows("select extract(epoch from next_at - now()) / 86400 as r from public.crm_enrollments union all select extract(epoch from resume_at - now()) / 86400 from public.crm_workflow_runs where status = 'waiting'")).map((x) => Math.round(Number(x.r)));
      expect(await due()).toEqual([-2, -2, -3]);
      await decide(t.ws, "on"); w.time = Date.now();
      expect(await due()).toEqual([3, 3, 2]);
      expect(await rows("select subject, status, body, error from public.crm_outbox where kind = 'single' order by send_at")).toEqual([
        { subject: "Tomorrow", status: "failed", body: "x", error: expect.stringMatching(/^This was to go while your team’s CRM was closed/) }, { subject: "In ten days", status: "queued", body: "x", error: null }]);
      await minute(w, d, 10);
      expect(sent()).toHaveLength(2);
      expect(await rows("select distinct status, error from public.crm_enrollments")).toEqual([{ status: "active", error: null }]);
      expect(await one("select bool_and(enabled) as r from public.crm_workflows where id = any ($1::uuid[])", `{${slow},${clock}}`)).toBe(true);
      // one by one, a few minutes apart, on the day it's their turn
      w.pass(3 * DAY); await minute(w, d, 12);
      expect(sent()).toEqual(["First", "First", "Second", "Second"]);
      expect(await one("select status as r from public.crm_workflow_runs where workflow_id = $1", slow)).toBe("done");
      const [late] = await rows("select id::text as id from public.crm_outbox where subject = 'Tomorrow'");
      await go("retryEmail", { id: late.id }); await w.settle(); await minute(w, d, 3);
      expect(sent()).toContain("Tomorrow");
      expect(box.sends).toBe(5);
    }, 120_000);

    it("what was cut off halfway, what a mailbox still has in line and a meeting that has been wait too", async () => {
      const { t, w, d, people, m } = await busy(), past = "now() - interval '20 minutes'";
      const seq = await one("insert into public.crm_sequences (workspace_id, name, steps, enabled, created_by) values ($1, 'S', '[{\"id\": \"a\", \"delayDays\": 0, \"subject\": \"First\", \"body\": \"Hi\"}]', true, $2) returning id::text as r", t.ws, t.people.ann);
      await rows("insert into public.crm_enrollments (workspace_id, sequence_id, record_id, email, user_id, mailbox_id, status, next_at) values ($1, $2, $3, 'jane@acme.com', $4, $5, 'active', null)", t.ws, seq, people[0], t.people.ann, m.id);
      for (const [kind, status] of [["single", "sending"], ["mass", "queued"]]) await rows(`insert into public.crm_outbox (workspace_id, user_id, mailbox_id, kind, to_addrs, subject, body, status, send_at, claimed_at) values ($1, $2, $3, $4, array['sue@acme.com'], 'Half', 'x', $5, ${past}, case when $5 = 'sending' then ${past} end)`, t.ws, t.people.ann, m.id, kind, status);
      await rows(`update public.crm_records set comms = jsonb_build_object('next', jsonb_build_object('at', ${past})) where id = $1`, people[1]);
      const state = async () => (await rows(`select to_jsonb(x) as r from public.crm_outbox x union all select to_jsonb(x) from public.crm_enrollments x union all select to_jsonb(x) from public.crm_records x union all select to_jsonb(x) from public.crm_mailbox_state x`));
      await turn(true); await decide(t.ws, "off");
      const was = await state(), asked = w.requests.length;
      await minute(w, d, 2); expect(await state()).toEqual(was);
      expect(w.requests.length).toBe(asked);
      await decide(t.ws, "on"); await minute(w, d, 2);
      expect(await state()).not.toEqual(was);
    }, 60_000);

    it("a step that was written and hadn't gone is written again; closed for a few minutes, it just goes on", async () => {
      const { t, people, m } = await busy();
      const seq = await one("insert into public.crm_sequences (workspace_id, name, created_by) values ($1, 'S', $2) returning id::text as r", t.ws, t.people.ann);
      const enrol = async (record: string) => { const e = await one("insert into public.crm_enrollments (workspace_id, sequence_id, record_id, email, user_id, mailbox_id) values ($1, $2, $3, 'jane@acme.com', $4, $5) returning id::text as r", t.ws, seq, record, t.people.ann, m.id); await rows("insert into public.crm_outbox (workspace_id, user_id, mailbox_id, kind, enrollment_id, body) values ($1, $2, $3, 'sequence', $4, 'old words')", t.ws, t.people.ann, m.id, e); return e; };
      const mail = (kind: string) => rows("insert into public.crm_outbox (workspace_id, user_id, mailbox_id, kind, body) values ($1, $2, $3, $4, 'x')", t.ws, t.people.ann, m.id, kind);
      await enrol(people[0]); await mail("single"); await mail("mass");
      await turn(true); await decide(t.ws, "off"); await closedFor(t.ws, 50 * MIN); await decide(t.ws, "on");
      expect((await rows("select kind || ' ' || status as r from public.crm_outbox order by 1")).map((x) => x.r)).toEqual(["mass queued", "sequence queued", "single queued"]);
      await decide(t.ws, "off"); await closedFor(t.ws, 2 * HOUR); await rows("update public.crm_outbox set send_at = now() - interval '1 hour'");
      await turn(false);                                                             // (the switch opens them the same way)
      expect((await rows("select kind || ' ' || status as r from public.crm_outbox order by 1")).map((x) => x.r)).toEqual(["mass failed", "single failed"]);
      expect(await rows("select status, next_at <= now() as due from public.crm_enrollments")).toEqual([{ status: "active", due: true }]);
    }, 60_000);

    it("a team that's open goes on as ever beside one that's closed; off, nothing is looked for anywhere new", async () => {
      const a = await busy(), b = await busy();
      for (const x of [a, b]) await rows("insert into public.crm_outbox (workspace_id, user_id, mailbox_id, to_addrs, subject, body, send_at) values ($1, $2, $3, array['sue@acme.com'], 'Due', 'x', now() - interval '1 minute')", x.t.ws, x.t.people.ann, x.m.id);
      await turn(true); await decide(b.t.ws, "off");
      for (const [token, box] of b.w.boxes) a.w.boxes.set(token, box);
      await minute(a.w, a.d); expect([a.sent(), b.sent()]).toEqual([["Due"], []]);
      expect(await one("select status as r from public.crm_outbox where workspace_id = $1", b.t.ws)).toBe("queued");
      const looked = new Set<string>(), d = { ...a.d, admin: { ...a.d.admin, from: (x: string) => { looked.add(x); return a.d.admin.from(x); }, rpc: a.d.admin.rpc.bind(a.d.admin) } } as typeof a.d;
      await minute(a.w, d); expect([...looked].filter((x) => x.startsWith("paid_")).sort()).toEqual(["crm_enrollments", "crm_events", "crm_mailbox_state", "crm_mailboxes", "crm_outbox", "crm_records", "crm_workflow_runs", "crm_workflows"].map((x) => `paid_${x}`));
      await turn(false); looked.clear(); await minute(a.w, d); expect([...looked].filter((x) => x.startsWith("paid_"))).toEqual([]);
    }, 60_000);

    it("a webhook address takes nothing in, and a team's own webhooks wait", async () => {
      const { t, w, d, go } = await busy();
      const id = await flow(t, { trigger: { type: "webhook", config: {} }, first: "b", blocks: { b: notify(t.people.bob) } });
      const secret = String(await go("webhookUrl", { workflowId: id })).split("/").pop()!, post = () => hook(d, secret, { body: '{"a": 1}', type: "application/json", query: {} });
      expect((await post()).status).toBe(202); await w.settle();
      const hookId = await one("insert into public.webhooks (workspace_id, created_by, url, events, active, secret) values ($1, $2, 'https://hooks.acme.com/x', array['record.created'], true, 'whsec_' || repeat('a', 43)) returning id::text as r", t.ws, t.people.ann).catch((e) => { throw new Error(`webhook: ${e.message}`); });
      const save = (name: string) => client(pg, t.people.ann).rpc("crm_save_records", { p_ws: t.ws, p_object: t.object("companies"), p_rows: [{ values: { [t.attr("companies", "name")]: name } }], p_source: "person" });
      await save("One"); expect(await one("select public.crm_webhook_feed(500) as r")).toBe(1); await save("Two");
      await turn(true); await decide(t.ws, "off");
      const runs = await one("select count(*)::int as r from public.crm_workflow_runs");
      expect(await post()).toMatchObject({ status: 409, body: { message: "This workflow isn't switched on." } });
      expect(await one("select count(*)::int as r from public.crm_workflow_runs")).toBe(runs);
      expect(await one("select public.crm_webhook_feed(500) as r")).toBe(0);
      expect(await one("select count(*)::int as r from public.crm_webhook_queue")).toBe(1);
      const [due] = await rows("select id::text as id from public.webhook_deliveries where webhook_id = $1", hookId);
      expect(await rows("select * from public.crm_webhook_check(array[$1::uuid])", due.id)).toEqual([]);
      expect(await rows("select state, error, attempt, next_attempt_at > now() as later from public.webhook_deliveries")).toEqual([{ state: "pending", error: null, attempt: 0, later: true }]);
      await decide(t.ws, "on");
      expect(await one("select public.crm_webhook_feed(500) as r")).toBe(1);
      expect(await rows("select * from public.crm_webhook_check(array[$1::uuid])", due.id)).toHaveLength(1);
    }, 60_000);

    it("companies aren't looked up", async () => {
      const t = await team(pg, { ann: "owner" });
      await client(pg, t.people.ann).rpc("crm_save_records", { p_ws: t.ws, p_object: t.object("companies"), p_rows: [{ values: { [t.attr("companies", "name")]: "Acme", [t.attr("companies", "domains")]: ["acme.example"] } }], p_source: "person" });
      const n = async () => (await rows("select * from public.crm_svc_to_look_up()")).length;
      await turn(true); expect(await n()).toBe(1); await decide(t.ws, "off"); expect(await n()).toBe(0); await decide(t.ws, "on"); expect(await n()).toBe(1);
    });

    it("campaigns stop where they are; one that was half out waits for a person, and a no still counts", async () => {
      const w = new CampaignsWorld(new Date().toISOString()), t = await studio(pg, w), d = w.campaigns(pg), ids = await t.bring(120);
      const half = await t.campaign(), soon = await t.campaign({ sendAt: new Date(w.time + HOUR).toISOString() });
      await campaignsTick(d, { most: 2 });
      const went = w.amazon.sent.length; expect(went).toBeGreaterThan(0); expect(went).toBeLessThan(120);
      const secret = "ab".repeat(32); await t.rows("insert into mkt_sources (workspace_id, brand_id, kind, name, secret_hash) values ($1, $2, 'door', 'Door', $3)", t.ws, t.brand, secret).catch((e) => { throw new Error(`door: ${e.message}`); });
      const door = (x: object) => client(pg, null).rpc("mkt_svc_door", { p_secret_hash: secret, p_rows: [x], p_now: new Date(w.time).toISOString() });
      await rows("insert into public.mkt_canva (user_id, workspace_id, refresh_token) values ($1, $2, 'x')", t.people.ann, t.ws).catch((e) => { throw new Error(`canva: ${e.message}`); });
      await turn(true); await decide(t.ws, "off");
      w.pass(2 * HOUR); await campaignsTick(d); w.pass(MIN); await campaignsTick(d);
      expect([w.amazon.sent.length, (await t.row(half)).status, (await t.row(soon)).status]).toEqual([went, "sending", "scheduled"]);
      expect((await client(pg, t.people.ann).rpc("mkt_setup", { p_ws: t.ws })).data ?? null).not.toMatchObject({ enabled: true });
      await client(pg, null).rpc("mkt_svc_unsubscribe", { p_campaign: half, p_contact: ids[119], p_scope: "brand" });
      expect(await t.rows("select status from mkt_consents where contact_id = $1", ids[119])).toEqual([{ status: "unsubscribed" }]);
      const people = async () => (await t.rows("select count(*)::int as n from mkt_contacts where workspace_id = $1", t.ws))[0].n;
      await door({ email: "new@acme.example" }); expect(await people()).toBe(120);
      await client(pg, null).rpc("mkt_svc_clean"); expect(await rows("select 1 from public.mkt_canva")).toHaveLength(1);
      // each of them by itself: nothing's due, nothing's made ready, nobody's handed out, and nobody's told that something stopped
      const svc = async (fn: string, args: object = {}) => (await client(pg, null).rpc(fn, args)).data, at = { p_now: new Date(w.time).toISOString() }, p_token = crypto.randomUUID();
      expect(await svc("mkt_svc_tick", at)).toEqual({ due: [], open: false });
      expect(await svc("mkt_svc_prepare", { p_campaign: soon, ...at })).toBeNull();
      expect(await svc("mkt_svc_lease", { p_token, p_seconds: 60, ...at })).toBe(true);
      expect(await svc("mkt_svc_claim", { p_token, p_batch: crypto.randomUUID(), p_limit: 10, ...at })).toEqual({ mine: true, done: true });
      await svc("mkt_svc_lease", { p_token, p_seconds: 0, ...at });
      const shaky = await t.campaign(); await rows("update public.mkt_campaigns set status = 'paused', paused_why = 'BOUNCES' where id = $1", shaky);
      expect(await svc("mkt_svc_stopped")).toEqual([]);
      w.time = Date.now(); await rows("update public.mkt_campaigns set send_at = now() - interval '30 minutes' where id = $1", soon);
      await closedFor(t.ws, 3 * HOUR); await decide(t.ws, "on");
      await campaignsTick(d);
      expect(w.emails.map((e) => e.subject).join()).toMatch(/News/);                 // (now they hear of the one that stopped)
      for (const c of [half, soon]) expect([(await t.row(c)).status, (await t.row(c)).paused_why]).toEqual(["paused", "LATE"]);
      expect(w.amazon.sent.length).toBe(went);
      expect((await client(pg, t.people.ann).rpc("mkt_stop", { p_ws: t.ws, p_id: half, p_do: "go" })).error).toBeNull();
      w.pass(MIN); await campaignsTick(d);
      expect(await t.statuses(half)).toEqual({ sent: 119, skipped: 1 });                                          // (everybody but the one who said no)
      await door({ email: "new@acme.example" }); expect(await people()).toBe(121);
    }, 60_000);
  });

  describe("other updates run again", () => {
    it("0062 after it takes the lock out and /admin says so; this one again puts it back", async () => {
      const t = await team(pg, { ann: "owner", bob: "member" });
      await turn(true); await decide(t.ws, "off");
      await applyFile(pg, migrationFiles().find((f) => f.startsWith("0062"))!);
      expect((await as(boss, "select public.admin_crm() as r")).holds).toBe(false);
      expect((await client(pg, t.people.bob).from("crm_objects").select("id")).data).not.toEqual([]);
      await applyFile(pg, FILE);
      expect(await as(boss, "select public.admin_crm() as r")).toMatchObject({ paid: true, holds: true });
      expect((await listed(t.ws)).state).toBe("off");
      expect((await client(pg, t.people.bob).from("crm_objects").select("id")).data).toEqual([]);
      expect(await ask(t.people.ann, t.ws)).toMatchObject({ ok: true });
      expect(await rows("select fn from public.paid_crm_places() x where public.paid_crm_place_ok(x.fn, x.becomes) is distinct from true")).toEqual([]);
    }, 60_000);
    it("0063 and 0065 after it: caught up with when /admin is opened", async () => {
      const off = () => rows("select fn from public.paid_crm_places() x where public.paid_crm_place_ok(x.fn, x.becomes) is false");
      for (const v of ["0063", "0065"]) { await applyFile(pg, migrationFiles().find((f) => f.startsWith(v))!); expect((await off()).length, v).toBeGreaterThan(0); await as(boss, "select public.admin_crm() as r"); expect(await off(), v).toEqual([]); }
    }, 60_000);
    it("its own check, and 0062's, are all true", async () => {
      const check = (f: string) => { const sql = migrationSql(f), at = sql.indexOf("-- VERIFY"); return sql.slice(at).split("\n").slice(1).map((l) => l.replace(/^--\s?/, "")).join("\n"); };
      for (const f of [FILE, migrationFiles().find((x) => x.startsWith("0062"))!]) { const [r] = await rows(check(f)); expect(Object.entries(r).filter(([, v]) => v !== true), f).toEqual([]); }
    });
  });
});
