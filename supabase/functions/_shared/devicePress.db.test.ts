// @vitest-environment node
// "Approve", "Add to Today" and a reply in the CRM, pressed under a phone's notice: on the real database files, for each
// kind of person, with the notices as the server writes them (only Apple, Google and the email service are stand-ins).
// Skipped where PGlite isn't installed (supabase/tests/pglite/README.md).
import { existsSync } from "node:fs";
import { generateKeyPairSync } from "node:crypto";
import { Buffer } from "node:buffer";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { asPerson, asSession, freshDatabase, makeUser, migrationFiles, pglitePath, signIn, type Pg } from "../../tests/pglite/harness.ts";
import { userDb } from "./api/crmTestkit.ts";
import { sendApprovalNotice } from "./approvalSend.ts";
import { client } from "./crm/serverTestkit.ts";
import { handleDeviceRequest, type DeviceDeps } from "./device.ts";
import { drainQueue, supabaseDrainDeps, type ServiceDb } from "./notifyQueue.ts";
import { sendersFromEnv } from "./phonepush.ts";
import { sendTaskNotice } from "./taskNotices.ts";

// deno-lint-ignore no-explicit-any
type Any = any;
type Who = "ada" | "tom" | "lee" | "gus" | "sana";
const PEOPLE = ["ada", "tom", "lee", "gus", "sana"] as const, APP = "https://www.kanbo.test", CHANGED = "It has changed since you were asked, so it wasn't approved. Open Kanbo to look at it again.";
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10), until = (f: string) => f.slice(0, 4);
const pem = (k: { privateKey: { export(o: Any): Any } }) => String(k.privateKey.export({ type: "pkcs8", format: "pem" })), b64 = (x: string) => Buffer.from(x).toString("base64");
const SECRETS: Record<string, string> = {
  APPLE_PUSH_KEY: `KEYID67890.${b64(pem(generateKeyPairSync("ec", { namedCurve: "prime256v1" })))}`,
  FCM_SERVICE_ACCOUNT: JSON.stringify({ project_id: "kanbo-app", client_email: "push@kanbo-app.example", private_key: pem(generateKeyPairSync("rsa", { modulusLength: 2048 })) }),
};

describe.skipIf(!existsSync(pglitePath())).each([
  ["on what the live database has", (f: string) => until(f) <= "0050" || /^006[125]/.test(f)],
  ["with the phone's updates in it", (f: string) => until(f) <= "0050" || /^006[1-9]/.test(f)],
  ["with every update in it", () => true],
] as [string, (f: string) => boolean][])("pressed under a notice, %s", (name, take) => {
  const every = name.includes("every");
  let pg: Pg, ws = "", project = "", record = "", d: DeviceDeps, supa: Any;
  const who = {} as Record<Who, string>, keys = {} as Record<Who, string>;
  const tell = vi.fn(), decided = vi.fn(), sent: { to: string; data: Any }[] = [], mails: string[] = [];
  const sql = async (q: string, ...p: unknown[]) => (await pg.query<Any>(q, p)).rows;
  const as = (p: Who, q: string, ...v: unknown[]) => asPerson<Any>(pg, who[p], q, v);
  let n = 0;
  const press = async (by: Who, path: string, body: unknown, o: { once?: string | null; key?: string } = {}) => {
    const once = o.once === undefined ? `press-${++n}-0000` : o.once;
    const r = await handleDeviceRequest(new Request(`https://x.test/functions/v1/device${path}`, { method: "POST", headers: { Authorization: `Bearer ${o.key ?? keys[by]}`, ...(once ? { "Idempotency-Key": once } : {}) }, body: JSON.stringify(body) }), d);
    return { status: r.status, body: JSON.parse(await r.text()) };
  };
  const senders = () => sendersFromEnv((k) => SECRETS[k], { team: "ABCDE12345", bundle: "app.example" });
  const env = () => ({ resendKey: "a key", from: "Kanbo <hello@kanbo.test>", appUrl: APP, senders: senders() });
  const task = async (o: { by?: Who; of?: Who | null; title?: string; personal?: boolean; status?: string } = {}) =>
    (await sql("insert into public.tasks (user_id, title, workspace_id, assignee_id, status, priority, project_id, due_date) values ($1::uuid, $2, $3::uuid, $4, $5, 'medium', $6, $7::date) returning id::text as id",
      who[o.by ?? "ada"], o.title ?? "Order the new sign", o.personal ? null : ws, o.of === null ? "" : who[o.of ?? "tom"], o.status ?? "todo", o.personal ? "" : project, day(3)))[0].id as string;
  const phone = async (p: Who, o: { version?: string; details?: boolean; platform?: "ios" | "android" } = {}) => {
    const ios = o.platform !== "android", i = PEOPLE.indexOf(p), s = await signIn(pg, who[p]);
    const id = (await asSession<Any>(pg, who[p], s, "select public.save_app_device($1, $2, 'A phone', $3, $4, $5, 'production', $6)::text as id",
      [`00000000-0000-4000-8000-00000000000${i}`, ios ? "ios" : "android", o.version ?? "1.1+press", ios ? `${i}a`.repeat(32) : `fid-000000000${i}`, ios ? "apns" : "fid", o.details ?? true]))[0].id;
    keys[p] = (await asSession<Any>(pg, who[p], s, "select public.app_device_key($1) as k", [id]))[0].k;
  };
  /** Ada asks for approval, as the page does: the request first, then the notice. What their phones were sent. */
  const ask = async (id: string, of: Who[] = ["tom"], rule = "any") => {
    sent.length = 0;
    const a = (await as("ada", "select public.request_approval($1::uuid, $2::uuid[], 'Is the size right?', $3) as a", id, `{${of.map((p) => who[p]).join(",")}}`, rule))[0].a.id as string;
    expect((await sendApprovalNotice(supa, env(), { actorId: who.ada, actorName: "Ada", approvalId: a })).status).toBe(200);
    return { id: a, said: sent[0]?.data };
  };
  const row = async (a: string) => (await sql("select a.status, (select jsonb_object_agg(p.first_name, r.decision) from public.approval_reviewers r join public.profiles p on p.id = r.user_id where r.approval_id = a.id) as by from public.approvals a where a.id = $1", a))[0];

  beforeAll(async () => {
    pg = await freshDatabase(migrationFiles().filter(take));
    for (const p of PEOPLE) who[p] = await makeUser(pg, `${p}@people.example`, p[0].toUpperCase() + p.slice(1));
    await sql("update public.profiles p set approved = true, first_name = initcap(split_part(u.email, '@', 1)), last_name = '', notify_prefs = '{\"timezone\":\"UTC\"}'::jsonb from auth.users u where u.id = p.id");
    ws = (await sql("insert into public.workspaces (name, owner_id) values ('Northwind Studio', $1) returning id::text as id", who.ada))[0].id;
    project = (await sql("insert into public.projects (workspace_id, user_id, name, owner_id) values ($1, $2, 'Shop refit', $2) returning id::text as id", ws, who.ada))[0].id;
    await sql("delete from public.workspace_members");
    await team();
    await as("ada", "select public.crm_start($1)", ws);
    record = (await sql("insert into public.crm_records (workspace_id, object_id, name) select workspace_id, id, 'Gantry Works' from public.crm_objects where workspace_id = $1 order by created_at limit 1 returning id::text as id", ws))[0].id;
    const base = userDb(pg);
    d = { db: base, service: base.service, appUrl: APP, apiBase: "https://api.test/v1", rate: { max: 100_000 }, tell, decided, remind: async () => true, log: (l, m, o) => { if (l === "error") console.error(m, o); } };
    supa = { ...client(pg, null), auth: { admin: { getUserById: async (id: string) => ({ data: { user: { id, email: `${id.slice(0, 8)}@people.example` } } }) } } };
  }, 120_000);
  const team = async () => {
    for (const [p, role] of [["ada", "owner"], ["tom", "member"], ["lee", "admin"], ["gus", "guest"]] as const) {
      await sql("delete from public.workspace_members where workspace_id = $1 and user_id = $2", ws, who[p]);
      await sql("insert into public.workspace_members (workspace_id, user_id, email, name, role, status) values ($1, $2, $3, $4, $5, 'active')", ws, who[p], `${p}@people.example`, p, role);
    }
  };
  beforeEach(async () => {
    vi.clearAllMocks(); sent.length = 0; mails.length = 0;
    vi.stubGlobal("fetch", async (url: string, o: { body: string }) => {
      if (url.startsWith("https://oauth2.")) return Response.json({ access_token: "ya29.x", expires_in: 3599 });
      const b = url.includes("push.apple") || url.includes("fcm.") ? JSON.parse(o.body) : null;
      if (b) sent.push({ to: url.includes("apple") ? url.split("/").pop()! : b.message.fid, data: b.message?.data ?? b }); else mails.push(o.body);
      return new Response("{}", { status: 200 });
    });
    for (const t of ["notify_queue", "activity", "crm_comments", "crm_notices", "tasks", "rate_limits", "app_devices"]) await sql(`delete from public.${t}`);
    await sql("delete from auth.sessions"); await sql("update public.profiles set suspended = false"); await team();
    for (const p of PEOPLE) await phone(p);
  });
  afterEach(() => { vi.unstubAllGlobals(); });
  afterAll(async () => { await pg?.close(); });

  describe("Approve", () => {
    it("the notice has the button and what was asked; pressed, it's approved as in Kanbo, and whoever asked hears of it once", async () => {
      const t = await task(), { id, said } = await ask(t);
      expect(said).toMatchObject({ aps: { category: "approve", alert: { title: "Ada asked for your approval", body: "Order the new sign" } }, kind: "approval", task: t, approval: id }); expect(said.asked).toMatch(/^[0-9a-f]{32}$/);
      expect(JSON.stringify(said)).not.toContain("size right");                             // (her own words stay out of it, as ever)
      const r = await press("tom", `/approval/${id}/approve`, { asked: said.asked }, { once: "the-same-press" });
      expect(r).toEqual({ status: 200, body: { id } }); expect(await row(id)).toEqual({ status: "approved", by: { Tom: "approved" } });
      expect((await sql("select kind, detail, meta ->> 'event' as event from public.activity where user_id = $1", who.ada))).toEqual([{ kind: "approval", detail: "Tom", event: "approved" }]);
      expect(decided.mock.calls).toEqual([[who.tom, id]]);
      // asked again, with the same number or another: still once
      for (const once of ["the-same-press", undefined]) expect((await press("tom", `/approval/${id}/approve`, { asked: said.asked }, { once })).status).toBe(200);
      expect((await sql("select count(*)::int as n from public.activity where user_id = $1", who.ada))[0].n).toBe(1);
      sent.length = 0;
      for (let i = 0; i < 2; i++) await sendApprovalNotice(supa, env(), { actorId: who.tom, actorName: "Tom", approvalId: id });
      expect(sent.map((x) => [x.data.aps.alert.title, x.data.aps.category, x.data.approval])).toEqual([["Tom approved it", undefined, undefined]]);
    });
    it("everybody has to approve it: one press is one of them", async () => {
      const { id, said } = await ask(await task(), ["tom", "lee"], "all");
      await press("tom", `/approval/${id}/approve`, { asked: said.asked }); expect(await row(id)).toEqual({ status: "pending", by: { Tom: "approved", Lee: null } });
      await press("lee", `/approval/${id}/approve`, { asked: said.asked }); expect((await row(id)).status).toBe("approved");
    });
    it("anything about what was asked has changed since: nothing is approved, and it says so", async () => {
      const t = await task(), part = (await sql("insert into public.tasks (user_id, title, workspace_id, assignee_id, project_id, parent_id) values ($1::uuid, 'Measure it', $2, $3, $4, $5) returning id::text as id", who.ada, ws, who.ada, project, t))[0].id;
      const { id, said } = await ask(t), no = { status: 422, body: { error: "refused", message: CHANGED } };
      for (const [change, back] of [
        ["update public.tasks set title = 'Order two signs' where id = $1", "update public.tasks set title = 'Order the new sign' where id = $1"],
        ["update public.tasks set description = 'For 900 more' where id = $1", "update public.tasks set description = '' where id = $1"],
        [`update public.tasks set due_date = '${day(9)}' where id = $1`, `update public.tasks set due_date = '${day(3)}' where id = $1`],
        [`update public.tasks set custom = '{"cost": 900}' where id = $1`, `update public.tasks set custom = '{}' where id = $1`],
        ["insert into public.attachments (task_id, user_id, name, path, size) select id, user_id, 'sign-2.pdf', 'x/y', 9 from public.tasks where id = $1", "delete from public.attachments where task_id = $1"],
        ["update public.approvals set note = 'And the lamps' where task_id = $1", "update public.approvals set note = 'Is the size right?' where task_id = $1"],
      ]) {
        await sql(change, t); expect(await press("tom", `/approval/${id}/approve`, { asked: said.asked }), change).toEqual(no);
        expect(await row(id)).toEqual({ status: "pending", by: { Tom: null } }); await sql(back, t);
      }
      await sql("update public.tasks set title = 'Measure both' where id = $1", part); expect(await press("tom", `/approval/${id}/approve`, { asked: said.asked })).toEqual(no); await sql("update public.tasks set title = 'Measure it' where id = $1", part);
      for (const asked of [undefined, "", "0".repeat(32)]) expect(await press("tom", `/approval/${id}/approve`, { asked })).toEqual(no);
      expect((await sql("select count(*)::int as n from public.activity where kind = 'approval' and user_id = $1", who.ada))[0].n).toBe(0); expect(decided).not.toHaveBeenCalled();
      // how it's getting on isn't what was asked
      await sql("update public.tasks set status = 'progress', priority = 'high', assignee_id = $2, position = 7 where id = $1", t, who.ada);
      expect((await press("tom", `/approval/${id}/approve`, { asked: said.asked })).status).toBe(200);
    });
    it("somebody who wasn't asked, or isn't there any more: a plain no", async () => {
      const { id, said } = await ask(await task(), ["tom", "gus"]), body = { asked: said.asked }, no = "You can't approve this any more.";
      for (const p of ["ada", "lee", "sana"] as const) expect(await press(p, `/approval/${id}/approve`, body)).toEqual({ status: 404, body: { error: "gone", message: no } });
      await sql("delete from public.workspace_members where user_id = $1", who.tom);
      expect(await press("tom", `/approval/${id}/approve`, body)).toMatchObject({ status: 404, body: { message: no } });
      await team(); await sql("update public.profiles set suspended = true where id = $1", who.tom);
      expect((await press("tom", `/approval/${id}/approve`, body)).status).toBe(401);
      expect(await row(id)).toMatchObject({ status: "pending" });
      expect(await press("gus", `/approval/${id}/approve`, body, { once: null })).toMatchObject({ status: 400 }); expect(await row(id)).toMatchObject({ status: "pending" });   // (without a number it could be done twice)
      expect((await press("gus", `/approval/${id}/approve`, body)).status).toBe(200);      // (a guest who was asked may: that's what approvals by clients are)
      for (const bad of ["x", "00000000-0000-4000-8000-0000000000ff"]) expect((await press("tom", `/approval/${bad}/approve`, body)).status).not.toBe(200);
    });
    it("decided by somebody else, called off, or they've said something else since: it's told, and nothing is undone", async () => {
      const one = await ask(await task(), ["tom", "lee"]); await as("lee", "select public.decide_approval($1, 'approved')", one.id);
      expect((await press("tom", `/approval/${one.id}/approve`, { asked: one.said.asked })).body.message).toBe("This has already been decided. Open Kanbo to see it.");
      const two = await ask(await task()); await as("ada", "select public.cancel_approval($1)", two.id);
      expect((await press("tom", `/approval/${two.id}/approve`, { asked: two.said.asked })).body.message).toBe("Nobody needs your approval for this any more.");
      const three = await ask(await task(), ["tom", "lee"], "all"); await as("tom", "select public.decide_approval($1, 'changes_requested', 'Bigger')", three.id);
      expect((await press("tom", `/approval/${three.id}/approve`, { asked: three.said.asked })).body.message).toBe("You've already asked for changes on this. Open Kanbo to see it.");
      expect((await row(three.id)).by).toMatchObject({ Tom: "changes_requested" });
    });
    it("an app that doesn't know the button gets the notice it always got; and so does one with names and titles off", async () => {
      for (const o of [{ version: "1.0" }, { version: "1.0", platform: "android" }, { details: false }, { version: "1.1+pressed" }] as const) {
        await phone("tom", o); const { said } = await ask(await task());
        for (const k of ["approval", "asked", "buttons"]) expect(said, k).not.toHaveProperty(k);
        expect(said.aps?.category).toBeUndefined(); expect(said.kind).toBe("approval");
      }
      await phone("tom", { platform: "android" }); const a = await ask(await task()); expect(a.said).toMatchObject({ buttons: "approve", approval: a.id, channel: "people" });
    });
    it.skipIf(!every)("with Project access on: only who may still comment there", async () => {
      await as("ada", "select public.set_project_access($1, true)", ws); const { id, said } = await ask(await task()), body = { asked: said.asked };
      await as("ada", "select public.set_project_visibility($1, 'private')", project);
      expect(await press("tom", `/approval/${id}/approve`, body)).toMatchObject({ status: 404 }); expect((await row(id)).status).toBe("pending");
      await as("ada", "select public.set_project_visibility($1, 'workspace')", project); await as("ada", "select public.set_project_access($1, false)", ws);
      expect((await press("tom", `/approval/${id}/approve`, body)).status).toBe(200);
    });
  });

  describe("Add to Today", () => {
    const plan = async (t: string, p: Who) => [(await sql("select plan_today as on from public.tasks where id = $1", t))[0].on, ...(await sql("select plan_today as on, plan_day::text as day, scheduled from public.task_user_state where task_id = $1 and user_id = $2", t, who[p]))];
    const body = { date: day(0), timezone: "UTC" };
    it("the notice about a task they're given has it, where the app knows it", async () => {
      const t = await task({ of: null }); await as("ada", "update public.tasks set assignee_id = $2 where id = $1", t, who.tom);
      const given = () => sendTaskNotice(supa, env(), { actorId: who.ada, actorName: "Ada", ev: "assigned", taskId: t });
      await given(); expect(sent[0].data).toMatchObject({ aps: { category: "today" }, task: t });
      await sql("delete from public.notify_queue"); await sql("delete from public.rate_limits"); await phone("tom", { version: "1.0" }); sent.length = 0;
      await given(); expect(sent[0].data).toMatchObject({ aps: { category: "given" }, task: t });
    });
    it("their own task: on today, as the Inbox puts it there; pressed twice it's the same", async () => {
      const t = await task();
      expect(await press("tom", `/task/${t}/today`, body, { once: "one-press-only" })).toEqual({ status: 200, body: { id: t, title: "Order the new sign", date: day(0) } });
      expect(await plan(t, "tom")).toEqual([true, { on: true, day: day(0), scheduled: null }]);
      await sql("update public.task_user_state set scheduled = 600"); expect((await press("tom", `/task/${t}/today`, body)).status).toBe(200);
      expect(await plan(t, "tom")).toEqual([true, { on: true, day: day(0), scheduled: 600 }]);    // (planned at ten today already: it stays at ten)
      await sql("update public.task_user_state set plan_day = plan_day - 1"); await press("tom", `/task/${t}/today`, body);
      expect((await plan(t, "tom"))[1]).toEqual({ on: true, day: day(0), scheduled: null });       // (yesterday's ten o'clock isn't today's)
      const mine = await task({ by: "sana", of: "sana", personal: true }); expect((await press("sana", `/task/${mine}/today`, body)).status).toBe(200); expect((await plan(mine, "sana"))[0]).toBe(true);
    });
    it("given to somebody else meanwhile: on their own day only, never on the other's", async () => {
      const t = await task({ of: "lee" }); expect((await press("tom", `/task/${t}/today`, body)).status).toBe(200);
      expect(await plan(t, "tom")).toEqual([false, { on: true, day: day(0), scheduled: null }]); expect(await plan(t, "lee")).toEqual([false]);
    });
    it("a guest, a stranger, somebody who has left or is suspended: a plain no, and nothing is written", async () => {
      const t = await task({ of: "gus" }), none = async () => expect((await sql("select count(*)::int as n from public.task_user_state where task_id = $1", t))[0].n).toBe(0);
      expect(await press("gus", `/task/${t}/today`, body)).toEqual({ status: 403, body: { error: "not_allowed", message: "Guests can't plan their day in this workspace." } });
      expect(await press("sana", `/task/${t}/today`, body)).toEqual({ status: 404, body: { error: "gone", message: "That task isn't there any more." } });
      await sql("delete from public.workspace_members where user_id = $1", who.tom); expect((await press("tom", `/task/${t}/today`, body)).status).toBe(404);
      await team(); await sql("update public.profiles set suspended = true where id = $1", who.tom); expect((await press("tom", `/task/${t}/today`, body)).status).toBe(401);
      await none(); expect((await plan(t, "gus"))[0]).toBe(false);
    });
    it("a day late it isn't put on another day; done or gone, it's told", async () => {
      const t = await task(), said = async (id: string, b: unknown) => { const r = await press("tom", `/task/${id}/today`, b); return [r.status, r.body.message]; };
      expect(await said(t, { date: day(-1), timezone: "UTC" })).toEqual([422, "That day is over, so it isn't on Today. Open Kanbo to add it."]);
      for (const date of [undefined, "today", "2026-02-31"]) expect((await said(t, { date }))[0]).toBe(400);
      expect(await plan(t, "tom")).toEqual([false]);
      expect(await said(await task({ status: "done" }), body)).toEqual([422, "That task is already done."]);
      await sql("update public.tasks set archived_at = now() where id = $1", t); expect(await said(t, body)).toEqual([422, "That task is in the archive."]);
      await sql("delete from public.tasks"); expect((await said(t, body))[0]).toBe(404);
      expect((await press("tom", `/task/${t}/today`, body, { once: null })).status).toBe(400);
    });
    it.skipIf(!every)("with Project access on: not one they can only look at, and not one they can't see", async () => {
      const t = await task(); await as("ada", "select public.set_project_access($1, true)", ws);
      await as("ada", "select public.set_project_visibility($1, 'members')", project); await as("ada", "select public.set_project_member($1, $2, 'viewer')", project, who.tom);
      expect(await press("tom", `/task/${t}/today`, body)).toMatchObject({ status: 403, body: { message: "You can't change that task." } }); expect(await plan(t, "tom")).toEqual([false]);
      await as("ada", "select public.set_project_member($1, $2, null)", project, who.tom).catch(() => sql("delete from public.project_members where user_id = $1", who.tom));
      expect((await press("tom", `/task/${t}/today`, body)).status).toBe(404);
      await as("ada", "select public.set_project_visibility($1, 'workspace')", project); await as("ada", "select public.set_project_access($1, false)", ws);
    });
  });

  describe("a reply in the CRM", () => {
    const says = async (p: Who, body: string, o: { to?: string; mentions?: Who[] } = {}) =>
      (await as(p, "insert into public.crm_comments (workspace_id, record_id, thread_id, body, mentions, created_by) values ($1, $2, $3, $4, $5::uuid[], $6) returning id::text as id", ws, record, o.to ?? null, body, `{${(o.mentions ?? []).map((m) => who[m]).join(",")}}`, who[p]))[0].id as string;
    const go = async () => { sent.length = 0; await sql("update public.notify_queue set deliver_after = now() - interval '1 second' where sent_at is null"); await drainQueue(supabaseDrainDeps(supa as ServiceDb, { ...env(), limit: 50 })); return sent.map((x) => x.data); };
    const all = async () => await sql("select body, thread_id::text as thread, mentions::text[] as mentions, created_by::text as by from public.crm_comments order by created_at");
    it("the notice names the comment; the answer joins its thread, and whoever wrote it and whoever it names are told", async () => {
      const c = await says("ada", "Tom, did they ring?", { mentions: ["tom"] }), [said] = await go();
      expect(said).toMatchObject({ aps: { category: "answer", alert: { title: "Ada mentioned you on Gantry Works", body: "Open the CRM to see it." } }, crm: c }); expect(said).not.toHaveProperty("task"); expect(JSON.stringify(said)).not.toContain("did they ring");
      const r = await press("tom", `/crm/${c}/reply`, { body: "They did. @Lee has the notes" }, { once: "one-reply-only" });
      expect(r.status).toBe(201); expect((await press("tom", `/crm/${c}/reply`, { body: "They did. @Lee has the notes" }, { once: "one-reply-only" })).body).toEqual(r.body);
      expect((await all()).slice(1)).toEqual([{ body: "They did. @Lee has the notes", thread: c, mentions: [who.lee], by: who.tom }]);
      expect((await sql("select n.kind, p.first_name as to from public.crm_notices n join public.profiles p on p.id = n.user_id where n.actor = $1 order by 2", who.tom))).toEqual([{ kind: "reply", to: "Ada" }, { kind: "mention", to: "Lee" }]);
      // and hers to his: a reply's own notice can be answered too, and joins the same thread
      await sql("delete from public.notify_queue"); await sql("update public.crm_notices set read_at = now()"); const back = await says("ada", "Good", { to: c }), [next] = await go(); expect(next).toMatchObject({ aps: { category: "answer" }, crm: back });
      await press("tom", `/crm/${back}/reply`, { body: "Yes" }); expect((await all()).map((x) => x.thread)).toEqual([null, c, c, c]);
    });
    it("an older app gets what it always got; several at once have no reply", async () => {
      await phone("tom", { version: "1.0" }); await says("ada", "Tom?", { mentions: ["tom"] }); const [old] = await go(); expect(old.aps.category).toBeUndefined(); expect(old).not.toHaveProperty("crm");
      await sql("delete from public.notify_queue"); await phone("tom"); await says("ada", "Tom!", { mentions: ["tom"] }); await says("lee", "Tom!!", { mentions: ["tom"] }); const [two] = await go();
      expect(two.aps.alert.title).toBe("2 things in your CRM"); expect(two.aps.category).toBeUndefined();
    });
    it("gone, or not theirs to see: a plain no, and it's never said anywhere else", async () => {
      const c = await says("ada", "Tom?", { mentions: ["tom"] }), no = { status: 404, body: { error: "gone", message: "That comment isn't there any more." } };
      expect((await press("gus", `/crm/${c}/reply`, { body: "Hello" })).status).toBe(403); expect((await press("sana", `/crm/${c}/reply`, { body: "Hello" })).status).toBe(403);
      await sql("delete from public.workspace_members where user_id = $1", who.tom); expect([403, 404]).toContain((await press("tom", `/crm/${c}/reply`, { body: "Hello" })).status); await team();
      await sql("update public.profiles set suspended = true where id = $1", who.tom); expect((await press("tom", `/crm/${c}/reply`, { body: "Hello" })).status).toBe(401); await sql("update public.profiles set suspended = false");
      expect(await press("tom", `/crm/${c}/reply`, { body: "  " })).toMatchObject({ status: 422, body: { error: "empty" } });
      await sql("delete from public.crm_comments where id = $1", c); expect(await press("tom", `/crm/${c}/reply`, { body: "Hello" })).toEqual(no); expect(await all()).toEqual([]);
    });
    it("as long as a comment in the CRM can be; longer, and it's refused in words, never cut", async () => {
      const c = await says("ada", "Tom?", { mentions: ["tom"] }), most = "x".repeat(20_000), no = { status: 413, body: { error: "too_long", message: "That's too long for a comment: Kanbo takes 20,000 characters." } };
      for (const body of [`${most}y`, "x".repeat(70_000)]) expect(await press("tom", `/crm/${c}/reply`, { body })).toEqual(no);
      expect(await all()).toHaveLength(1); expect((await press("tom", `/crm/${c}/reply`, { body: most })).status).toBe(201); expect((await all())[1].body).toBe(most);
    });
    it("somebody who has blocked them isn't told of the answer, and that isn't said", async (t) => {
      if (!(await sql("select to_regclass('public.user_blocks') as t"))[0].t) return t.skip();
      const c = await says("ada", "Tom?", { mentions: ["tom"] }); await sql("insert into public.user_blocks (blocker_id, blocked_id) values ($1, $2)", who.ada, who.tom);
      expect((await press("tom", `/crm/${c}/reply`, { body: "Hello" })).status).toBe(201); expect(await sql("select 1 from public.crm_notices where user_id = $1", who.ada)).toEqual([]);
      await sql("delete from public.user_blocks");
    });
  });
});
