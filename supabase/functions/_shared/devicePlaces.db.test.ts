// @vitest-environment node
// "When" and "Where" in the phone's own window, on the real database files: which projects a phone learns
// of (those its person may add tasks to, and no others), and what becomes of a task whose project has gone.
// Skipped where PGlite isn't installed (supabase/tests/pglite/README.md).
import { existsSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { asSession, freshDatabase, makeUser, migrationFiles, pglitePath, signIn, type Pg } from "../../tests/pglite/harness.ts";
import { userDb } from "./api/crmTestkit.ts";
import { handleDeviceRequest, type DeviceDeps } from "./device.ts";

// deno-lint-ignore no-explicit-any
type Any = any;
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const PEOPLE = ["ada", "max", "gus", "vic", "sue", "lee", "oda"] as const;
type Who = (typeof PEOPLE)[number];

describe.skipIf(!existsSync(pglitePath())).each([["on what the live database has", false], ["with every update in it", true]] as [string, boolean][])("where a phone's task can go, %s", (_name, all) => {
  let pg: Pg, ws = "", other = "", d: DeviceDeps, n = 0;
  const who = {} as Record<Who, string>, keys = {} as Record<Who, string>, tell = vi.fn();
  const sql = async (q: string, ...p: unknown[]) => (await pg.query<Any>(q, p)).rows;
  const call = async (by: Who, method: string, path: string, body?: unknown, once = `press-${++n}-0000`) => {
    const r = await handleDeviceRequest(new Request(`https://x.test/functions/v1/device${path}`, { method, headers: { Authorization: `Bearer ${keys[by]}`, ...(method === "POST" ? { "Idempotency-Key": once } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), d);
    return { status: r.status, body: await r.json() as Any };
  };
  const project = async (by: Who, name: string, w: string | null = ws) =>
    (await sql("insert into public.projects (workspace_id, user_id, name, owner_id, created_at) values ($1, $2, $3, $2, '2026-01-01'::timestamptz + $4 * interval '1 minute') returning id::text as id", w, who[by], name, ++n))[0].id as string;
  const places = async (by: Who, first = "") => { const r = await call(by, "GET", `/places?first=${first}`); expect(r.status).toBe(200); return r.body.projects as { id: string; name: string; team?: string }[]; };
  const names = async (by: Who, first = "") => (await places(by, first)).map((p) => p.name);
  const row = async (id: string) => (await sql("select title, due_date::text as due, due_time as time, start_date::text as start, assignee_id as of, project_id as project, workspace_id::text as ws from public.tasks where id = $1", id))[0];
  const count = async () => (await sql("select count(*)::int as n from public.tasks"))[0].n;

  beforeAll(async () => {
    pg = await freshDatabase(migrationFiles().filter((f) => all || f.slice(0, 4) <= "0050" || /^006[125]/.test(f)));
    for (const p of PEOPLE) who[p] = await makeUser(pg, `${p}@people.example`, p);
    await sql("update public.profiles set approved = true, notify_prefs = '{\"timezone\":\"UTC\"}'::jsonb");
    ws = (await sql("insert into public.workspaces (name, owner_id) values ('Northwind Studio', $1) returning id::text as id", who.ada))[0].id;
    other = (await sql("insert into public.workspaces (name, owner_id) values ('Gantry Works', $1) returning id::text as id", who.oda))[0].id;
    for (const [p, w, role] of [["ada", ws, "owner"], ["max", ws, "member"], ["gus", ws, "guest"], ["vic", ws, "member"], ["sue", ws, "member"], ["lee", ws, "member"], ["oda", other, "owner"], ["max", other, "member"]] as const) {
      await sql("delete from public.workspace_members where workspace_id = $1 and user_id = $2", w, who[p]);
      await sql("insert into public.workspace_members (workspace_id, user_id, email, name, role, status) values ($1, $2, $3, $4, $5, 'active')", w, who[p], `${p}@people.example`, p, role);
    }
    for (const [i, p] of PEOPLE.entries()) {
      const session = await signIn(pg, who[p]);
      const id = (await asSession<Any>(pg, who[p], session, "select public.save_app_device($1, 'ios')::text as id", [`00000000-0000-4000-8000-00000000000${i}`]))[0].id;
      keys[p] = (await asSession<Any>(pg, who[p], session, "select public.app_device_key($1) as k", [id]))[0].k;
    }
    // (sue's account is suspended below, in her test; lee has left the workspace, and his phone is still signed in)
    await sql("delete from public.workspace_members where workspace_id = $1 and user_id = $2", ws, who.lee);
    const base = userDb(pg);
    d = { db: base, service: base.service, appUrl: "https://www.kanbo.test", apiBase: "https://api.test/v1", rate: { max: 100_000 }, tell, decided: () => {}, remind: async () => true, log: vi.fn() };
  }, 120_000);
  beforeEach(async () => { vi.clearAllMocks(); await sql("delete from public.tasks"); await sql("delete from public.projects"); await sql("delete from public.rate_limits"); });
  afterAll(async () => { await pg?.close(); });

  it("the owner and a member: every project of their workspaces and their own; nothing but ids and names; the last workspace's first", async () => {
    const shop = await project("ada", "Shop refit"), fair = await project("ada", "Spring\n fair"), crane = await project("oda", "Crane", other), mine = await project("max", "Moving house", null);
    await project("ada", "Ada's own", null);
    expect(await places("max", ws)).toEqual([{ id: shop, name: "Shop refit", team: "Northwind Studio" }, { id: fair, name: "Spring fair", team: "Northwind Studio" }, { id: crane, name: "Crane", team: "Gantry Works" }, { id: mine, name: "Moving house", team: "Personal" }]);
    expect(await names("max", other.toUpperCase())).toEqual(["Crane", "Shop refit", "Spring fair", "Moving house"]);
    expect(await names("max", "personal")).toEqual(["Moving house", "Crane", "Shop refit", "Spring fair"]);
    expect(await names("max", "'; drop table projects")).toEqual(["Crane", "Shop refit", "Spring fair", "Moving house"]);
    // one workspace: its name isn't needed
    expect(await places("oda")).toEqual([{ id: crane, name: "Crane" }]);
    expect((await call("max", "GET", "/places")).body.v).toBe(1);
  });
  it("archived ones are left out, and there are 200 at most, the last workspace's among them", async () => {
    const old = await project("ada", "Last year"); await sql("update public.projects set archived_at = now() where id = $1", old);
    await project("oda", "Crane", other); expect(await names("max")).toEqual(["Crane"]);
    await sql("insert into public.projects (workspace_id, user_id, name, owner_id) select $1::uuid, $2::uuid, 'Crane ' || i, $2::uuid from generate_series(1, 230) i", other, who.oda);
    await project("ada", "Shop refit");
    const long = await names("max", ws); expect(long).toHaveLength(200); expect(long[0]).toBe("Shop refit");
  });
  it("a guest adds nowhere in the workspace; who left it, or never was in it, learns of nothing there", async () => {
    await project("ada", "Shop refit"); await project("gus", "Gus's own", null);
    expect(await names("gus", ws)).toEqual(["Gus's own"]);
    for (const by of ["lee", "oda"] as const) expect(await places(by, ws)).toEqual([]);
  });
  it("somebody suspended: signed out, and not a name is said", async () => {
    await project("ada", "Shop refit"); expect(await names("sue")).toEqual(["Shop refit"]);
    await sql("update public.profiles set suspended = true where id = $1", who.sue);
    const r = await call("sue", "GET", "/places"); await sql("update public.profiles set suspended = false");
    expect([r.status, r.body.error, JSON.stringify(r.body).includes("Shop")]).toEqual([401, "signed_out", false]);
    await sql("update public.workspace_members set status = 'suspended' where workspace_id = $1 and user_id = $2", ws, who.sue).catch(() => sql("update public.workspace_members set status = 'invited' where workspace_id = $1 and user_id = $2", ws, who.sue));
    expect(await places("sue")).toEqual([]); await sql("update public.workspace_members set status = 'active' where user_id = $1", who.sue);
  });
  it.skipIf(!all)("with Project access on: only where they may edit. A viewer's and a commenter's aren't there, nor one that's closed to them", async () => {
    await project("ada", "Shop refit"); const look = await project("ada", "To look at"), talk = await project("ada", "To talk about"), edit = await project("ada", "To work on"), secret = await project("ada", "Secret");
    await sql("update public.projects set visibility = 'members' where id = any($1::uuid[])", [look, talk, edit]); await sql("update public.projects set visibility = 'private' where id = $1", secret);
    for (const [p, role] of [[look, "viewer"], [talk, "commenter"], [edit, "editor"]]) for (const by of ["vic", "gus"] as const) await sql("insert into public.project_members (project_id, workspace_id, user_id, role) values ($1, $2, $3, $4) on conflict (project_id, user_id) do update set role = excluded.role", p, ws, who[by], role);
    expect(await names("vic")).toEqual(["Shop refit", "To look at", "To talk about", "To work on", "Secret"]);   // (the switch is off: as it always was)
    await sql("update public.workspaces set project_access = true where id = $1", ws);
    try {
      expect(await names("vic")).toEqual(["Shop refit", "To work on"]); expect(await names("gus")).toEqual([]); expect(await names("ada")).toEqual(["Shop refit", "To look at", "To talk about", "To work on", "Secret"]);
      // one they only look at can be named; of a private one not even that it exists
      const a = await call("vic", "POST", "/task", { title: "Order the sign", projectId: look }), b = await call("vic", "POST", "/task", { title: "Order the lamp", projectId: secret });
      expect([a.status, a.body.instead, b.status, b.body.instead]).toEqual([201, "You can't add tasks to “To look at”, so the task is in Personal.", 201, "That project isn't there any more, so the task is in Personal."]);
      for (const r of [a, b]) expect(await row(r.body.id)).toMatchObject({ ws: null, of: who.vic });
      // the owner of a project that somebody can't see any more isn't given its tasks
      const c = await call("vic", "POST", "/task", { title: "Paint the door", projectId: edit }); expect(c.body.instead).toBeUndefined(); expect(await row(c.body.id)).toMatchObject({ project: edit, of: who.ada });
    } finally { await sql("update public.workspaces set project_access = false where id = $1", ws); }
  });
  it("what was chosen wins over what was typed, and a time of day that was typed stays", async () => {
    const shop = await project("ada", "Shop refit"); await project("ada", "Fair");
    const a = await call("max", "POST", "/task", { text: "Call Ana in 3 days 3pm #fair", date: day(1), projectId: shop, timezone: "UTC" });
    expect(a.status).toBe(201); expect(a.body).toMatchObject({ title: "Call Ana", date: day(1), time: "15:00" }); expect(a.body.instead).toBeUndefined();
    expect(await row(a.body.id)).toMatchObject({ due: day(1), time: "15:00", project: shop, ws, of: who.ada });
    expect(a.body.said.join()).not.toMatch(/as due|as project/); expect(a.body.said.join()).toMatch(/at /);
    // nothing chosen: the words, as always
    const b = await call("max", "POST", "/task", { text: "Call Ana in 3 days 3pm #fair", timezone: "UTC" }); expect(b.body).toMatchObject({ date: day(3) }); expect(b.body.said.join()).toMatch(/as project Fair/);
    for (const date of ["tomorrow", "2026-02-31", 5]) expect((await call("max", "POST", "/task", { text: "Call Ana in 3 days", date, timezone: "UTC" })).body.date).toBe(day(3));
  });
  it("the project was archived, or closed to them, before it got through: it's added without it, and says so; sent again, it's the same task", async () => {
    const shop = await project("ada", "Shop refit"); await sql("update public.projects set archived_at = now() where id = $1", shop);
    const body = { text: "Order the sign", date: day(1), projectId: shop, timezone: "UTC" }, a = await call("max", "POST", "/task", body, "a-late-wish"), b = await call("max", "POST", "/task", body, "a-late-wish");
    expect(a).toMatchObject({ status: 201, body: { date: day(1), instead: "“Shop refit” is archived, so the task is in Personal." } }); expect([b.status, b.body.id]).toEqual([201, a.body.id]);
    // (the first answer may have been lost: the second says it as well)
    expect(b.body.instead).toBe(a.body.instead);
    // the words name another: there, then
    await project("ada", "Fair"); const fair = { ...body, text: "Order the lamp #fair" }; for (let i = 0; i < 2; i++) expect((await call("max", "POST", "/task", fair, "to-the-fair")).body.instead).toBe("“Shop refit” is archived, so the task is in “Fair”.");
    expect(await count()).toBe(2);
    // it went in while the project was open, its answer was lost, and the project closed: in once, and nothing untrue about it
    await sql("update public.projects set archived_at = null where id = $1", shop); const d1 = await call("max", "POST", "/task", body, "a-lost-answer");
    await sql("update public.projects set archived_at = now() where id = $1", shop); const d2 = await call("max", "POST", "/task", body, "a-lost-answer");
    expect([d1.status, d2.status, d2.body.id, d2.body.instead]).toEqual([201, 201, d1.body.id, undefined]); expect(await count()).toBe(3);
  });
  it("it closes between the look and the writing: a second try without it, once, however often it's sent", async () => {
    const shop = await project("ada", "Shop refit"), real = d.db;
    // the moment the task is written, they're a guest
    const shutting: DeviceDeps = { ...d, db: { withUser: async (scope, fn) => { if (!scope.readOnly) await sql("update public.workspace_members set role = 'guest' where workspace_id = $1 and user_id = $2", ws, who.max); return await real.withUser(scope, fn); } } };
    const was = d; d = shutting;
    const body = { title: "Order the sign", projectId: shop };
    try {
      const a = await call("max", "POST", "/task", body, "shut-meanwhile"), b = await call("max", "POST", "/task", body, "shut-meanwhile");
      expect(a).toMatchObject({ status: 201, body: { title: "Order the sign", instead: "You can't add tasks to “Shop refit”, so the task is in Personal." } });
      expect([b.status, b.body.id]).toEqual([201, a.body.id]); expect(await row(a.body.id)).toMatchObject({ ws: null, of: who.max }); expect(await count()).toBe(1);
    } finally { d = was; await sql("update public.workspace_members set role = 'member' where workspace_id = $1 and user_id = $2", ws, who.max); }
  });
  /** As if it happened while the task was on its way: at the moment it's written, `q` has become true. */
  const meanwhile = async <T>(q: string, p: unknown[], run: () => Promise<T>): Promise<T> => {
    const was = d, real = d.db; d = { ...d, db: { withUser: async (scope, fn) => { if (!scope.readOnly) await sql(q, ...p); return await real.withUser(scope, fn); } } };
    try { return await run(); } finally { d = was; }
  };
  it("the words name somebody who can't be given it there any more: it isn't lost, the name stays in the title, it's theirs, and it says so", async () => {
    const shop = await project("ada", "Shop refit"), leaves = "delete from public.workspace_members where workspace_id = $1 and user_id = $2";
    const back = (p: Who) => sql("insert into public.workspace_members (workspace_id, user_id, email, name, role, status) values ($1, $2, $3, $4, 'member', 'active')", ws, who[p], `${p}@people.example`, p);
    for (const body of [{ text: "Call the printer @vic tomorrow", projectId: shop, timezone: "UTC" }, { text: "Call the printer @vic tomorrow #shop", timezone: "UTC" }]) {
      const r = await meanwhile(leaves, [ws, who.vic], () => call("max", "POST", "/task", body)); await back("vic");
      expect(r).toMatchObject({ status: 201, body: { title: "Call the printer @vic", date: day(1), instead: "vic can't see that project, so the task is yours." } });
      expect(await row(r.body.id)).toMatchObject({ project: shop, ws, of: who.max });
    }
    // it's nobody's they named, only the project's owner who left: theirs, and nothing to say about it
    const other = await project("sue", "Fair"), r = await meanwhile(leaves, [ws, who.sue], () => call("max", "POST", "/task", { title: "Order the sign", projectId: other })); await back("sue");
    expect([r.status, r.body.instead]).toEqual([201, undefined]); expect(await row(r.body.id)).toMatchObject({ project: other, of: who.max }); expect(await count()).toBe(3);
    // while they're there, it's theirs
    const ok = await call("max", "POST", "/task", { text: "Call the printer @vic", projectId: shop, timezone: "UTC" }); expect(ok.body).toMatchObject({ title: "Call the printer" }); expect(ok.body.instead).toBeUndefined(); expect(await row(ok.body.id)).toMatchObject({ of: who.vic });
  });
  it("the words name a project they can only look at: in Personal, the name stays in the title, and it says so", async () => {
    await project("ada", "Shop refit");
    const r = await call("gus", "POST", "/task", { text: "Order the sign tomorrow #shop @vic", timezone: "UTC" });
    expect(r).toMatchObject({ status: 201, body: { title: "Order the sign #shop @vic", date: day(1), instead: "You can't add tasks to “Shop refit”, so the task is in Personal." } });
    expect(await row(r.body.id)).toMatchObject({ ws: null, of: who.gus }); expect(await count()).toBe(1);
    // the one they chose has gone, and the one in the words closes as well: still one task, and it's the first that's spoken of
    const old = await project("ada", "Last year"); await sql("update public.projects set archived_at = now() where id = $1", old);
    const both = await meanwhile("update public.workspace_members set role = 'guest' where workspace_id = $1 and user_id = $2", [ws, who.max], () => call("max", "POST", "/task", { text: "Order the lamp #shop", projectId: old, timezone: "UTC" }));
    await sql("update public.workspace_members set role = 'member' where workspace_id = $1 and user_id = $2", ws, who.max);
    expect(both).toMatchObject({ status: 201, body: { title: "Order the lamp #shop", instead: "“Last year” is archived, so the task is in Personal." } }); expect(await count()).toBe(2);
  });
  it("whoever is named is found, also when they chose one of very many projects", async () => {
    await sql("insert into public.projects (workspace_id, user_id, name, owner_id, created_at) select $1::uuid, $2::uuid, 'Crane ' || i, $2::uuid, now() + i * interval '1 second' from generate_series(1, 120) i", ws, who.ada);
    for (const [i, { id }] of (await sql("select id::text as id from public.projects order by created_at")).entries()) if (i === 0 || i === 119) {
      const r = await call("max", "POST", "/task", { text: "Call the printer @vic", projectId: id, timezone: "UTC" }); expect(r.body.title).toBe("Call the printer"); expect(await row(r.body.id)).toMatchObject({ project: id, of: who.vic });
    }
    // in their own list there's nobody else
    const mine = await project("max", "Moving house", null), r = await call("max", "POST", "/task", { text: "Call the printer @vic", projectId: mine, timezone: "UTC" }); expect(r.body).toMatchObject({ title: "Call the printer @vic" }); expect(r.body.instead).toBeUndefined(); expect(await row(r.body.id)).toMatchObject({ project: mine, of: who.max });
  });
  it("the project's owner has left the workspace: the task is their own, not refused", async () => {
    const shop = await project("lee", "Shop refit");
    const r = await call("max", "POST", "/task", { title: "Order the sign", projectId: shop }); expect(r.status).toBe(201); expect(await row(r.body.id)).toMatchObject({ project: shop, of: who.max });
  });
  it("one of them by its id is no address of the phone's, and its key opens the list for nobody else", async () => {
    const shop = await project("ada", "Shop refit");
    expect((await call("ada", "GET", `/places/${shop}`)).status).toBe(404); expect((await call("ada", "POST", "/places", {})).status).toBe(404);
  });
});
