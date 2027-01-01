// @vitest-environment node
// 0067 (leaving) on the real database files: once on what the live database has, once with every other update in it
// as well. Accounts are deleted as Supabase does it: the row goes from auth.users, with nobody signed in.
// Skipped where PGlite isn't installed (supabase/tests/pglite/README.md).
import { existsSync, readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { applyFile, asPerson, freshDatabase, makeUser, migrationFiles, pglitePath, type Pg } from "../../tests/pglite/harness.ts";
import { composeGroup, type QueueRow } from "./notifyQueue.ts";

const live = (f: string) => f.slice(0, 4) <= "0050" || /^006[127]/.test(f);
const FILE = "0067_leaving.sql", UNDO = new URL("../../rollback/0067_leaving_undo.sql", import.meta.url);
const FORMER = "Former member";
// deno-lint-ignore no-explicit-any
type Any = any;

describe.skipIf(!existsSync(pglitePath())).each([["on what the live database has", live], ["with every update in it", () => true]])("leaving, %s", (name, take) => {
  const everything = name !== "on what the live database has";
  let pg: Pg, ws = "", project = "", object = "", record = "";
  type Who = "olive" | "ada" | "tom" | "zoe";
  const who = {} as Record<Who, string>;
  const sql = async (q: string, ...p: unknown[]) => (await pg.query<Any>(q, p)).rows;
  const one = async (q: string, ...p: unknown[]) => (await sql(q, ...p))[0];
  const as = (n: Who, q: string, ...p: unknown[]) => asPerson<Any>(pg, who[n], q, p);
  const person = async (n: string, first: string, last = "") => {
    const id = await makeUser(pg, `${n}@people.example`, first);
    await sql("update auth.users set email_confirmed_at = now() where id = $1", id);
    await sql("update public.profiles set approved = true, first_name = $2, last_name = $3 where id = $1", id, first, last);
    return id;
  };
  const join = (w: string, id: string, email: string, role = "member") => sql("insert into public.workspace_members (workspace_id, user_id, email, name, role, status) values ($1, $2, $3, '', $4, 'active')", w, id, email, role);
  const team = async (title: string, owner: string) => {
    const id = (await one("insert into public.workspaces (name, owner_id) values ($1, $2) returning id::text as id", title, owner)).id;
    await sql("delete from public.workspace_members where workspace_id = $1", id);
    return id as string;
  };
  const task = async (by: string, title: string, w: string | null = ws) => (await one("insert into public.tasks (user_id, workspace_id, project_id, title, status, priority, assignee_id) values ($1, $2, $3, $4, 'todo', 'medium', '') returning id::text as id", by, w, w === ws ? project : "p-personal", title)).id as string;
  const comment = async (by: Who, t: string, body: string, parent: string | null = null) => (await as(by, "insert into public.comments (task_id, user_id, body, parent_id) values ($1, $2, $3, $4) returning id::text as id", t, who[by], body, parent))[0].id as string;
  let n = 0;
  /** a file on a task: in storage, with its row */
  const file = async (by: string, t: string, path = `${by}/${t}/${++n}_plan.pdf`) => {
    await sql("insert into storage.objects (bucket_id, name) values ('task-files', $1)", path);
    return { path, id: (await one("insert into public.attachments (task_id, user_id, name, path) values ($1, $2, 'plan.pdf', $3) returning id::text as id", t, by, path)).id as string };
  };
  const tick = (id: string, content = true) => sql("insert into public.account_leaving (user_id, content) values ($1, $2)", id, content);
  const leave = (id = who.ada) => sql("delete from auth.users where id = $1", id);
  const queue = async () => (await sql("select path from public.storage_cleanup where reason in ('account', 'crm') order by path")).map((r) => r.path);
  const next = async () => (await sql("select path from public.storage_cleanup_next(500) order by path")).map((r) => r.path);
  const refused = async (p: Promise<unknown>) => { try { await p; } catch (e) { return String((e as Error).message); } return "it worked"; };
  const inbox = (id: string) => sql("select kind, detail from public.activity where user_id = $1 and kind in ('assigned', 'mention', 'comment', 'approval', 'doc_mention', 'kudos', 'update', 'meeting') order by created_at, kind", id);
  const crmComment = async (by: string, body: string, thread: string | null = null) => (await one("insert into public.crm_comments (workspace_id, record_id, body, created_by, thread_id, created_at) values ($1, $2, $3, $4, $5, now() + make_interval(secs => $6)) returning id::text as id", ws, record, body, by, thread, ++n)).id as string;
  const crmFile = async (by: string, w = ws, r = record) => { const path = `${w}/${r}/${crypto.randomUUID()}-quote.pdf`; await sql("insert into storage.objects (bucket_id, name) values ('crm-files', $1)", path); await sql("insert into public.crm_files (workspace_id, record_id, name, path, created_by) values ($1, $2, 'quote.pdf', $3, $4)", w, r, path, by); return path; };

  beforeAll(async () => { pg = await freshDatabase(migrationFiles().filter(take as (f: string) => boolean)); }, 120_000);
  afterAll(async () => { await pg?.close(); });
  beforeEach(async () => {
    await sql("delete from public.workspaces"); await sql("delete from auth.users");
    for (const t of ["webhook_outbox", "webhooks", "admin_audit", "access_requests", "storage_cleanup", "trash", "leaving_names", "slack_link_requests"]) await sql(`delete from public.${t}`);
    await sql("delete from storage.objects");
    who.olive = await person("olive", "Olive", "Ek"); who.ada = await person("ada", "Ada", "Lee"); who.tom = await person("tom", "Tom", "Ray"); who.zoe = await person("zoe", "Zoe");
    ws = await team("Northwind Studio", who.olive);
    await join(ws, who.olive, "olive@people.example", "owner"); await join(ws, who.ada, "ada@people.example"); await join(ws, who.tom, "tom@people.example");
    project = (await one("insert into public.projects (user_id, owner_id, workspace_id, name) values ($1, $1, $2, 'Launch') returning id::text as id", who.olive, ws)).id;
    object = (await one("insert into public.crm_objects (workspace_id, slug, singular, plural) values ($1, 'widgets', 'Widget', 'Widgets') returning id::text as id", ws)).id;
    record = (await one("insert into public.crm_records (workspace_id, object_id, name) values ($1, $2, 'Fabrikam') returning id::text as id", ws, object)).id;
    await sql("delete from public.audit_events"); await sql("delete from public.activity");
  });

  describe("the name", () => {
    it("goes from comments and from the history, the bin and what it says about them; what they made stays, and nobody else is touched", async () => {
      const t = await task(who.olive, "Ask Ada Lee");
      await comment("ada", t, "Mine"); await comment("tom", t, "Ada Lee said so");
      await as("ada", "update public.tasks set status = 'progress' where id = $1", t);
      await as("tom", "update public.tasks set priority = 'high' where id = $1", t);
      const mine = await task(who.ada, "Made by Ada"), binned = await task(who.olive, "Binned");
      await comment("ada", binned, "In the bin"); await comment("tom", binned, "So am I");
      await as("ada", "delete from public.tasks where id = $1", binned);
      await as("olive", "select public.set_member_role((select id from public.workspace_members where user_id = $1), 'admin')", who.ada).catch(() => sql("update public.workspace_members set role = 'admin' where user_id = $1", who.ada));
      await sql("insert into public.audit_events (workspace_id, actor_id, actor_name, action, target_kind, target_id, target_title, detail) values ($1, $2, 'Olive Ek', 'member.invited', 'member', gen_random_uuid()::text, 'Ada', '{\"email\": \"Ada@people.example\", \"role\": \"member\"}')", ws, who.olive);
      await sql("insert into public.admin_audit (actor_id, actor_email, action, target) values ($1, 'ada@people.example', 'banner', 'all users'), ($2, 'tom@people.example', 'banner', 'all users')", who.ada, who.tom);
      await sql("insert into public.access_requests (name, email) values ('Ada', 'ADA@people.example'), ('Tom', 'tom@people.example')");
      await leave();

      expect(await sql("select author_name, user_id::text as user_id, body from public.comments where task_id = $1 order by created_at", t)).toEqual([{ author_name: FORMER, user_id: null, body: "Mine" }, { author_name: "Tom Ray", user_id: who.tom, body: "Ada Lee said so" }]);
      expect((await one("select title from public.tasks where id = $1", t)).title).toBe("Ask Ada Lee");
      expect((await one("select user_id::text as u from public.tasks where id = $1", mine)).u).toBe(who.olive);
      expect((await sql("select actor_name from public.task_events where task_id = $1 order by actor_name", t)).map((r) => r.actor_name)).toEqual([FORMER, "Tom Ray"]);
      expect(await one("select deleted_by_name, deleted_by from public.trash where item_id = $1", binned)).toEqual({ deleted_by_name: FORMER, deleted_by: null });
      const about = await sql("select action, actor_name, target_title, detail from public.audit_events where target_kind = 'member' order by action");
      expect(about.map((r) => [r.action, r.target_title, "email" in r.detail])).toEqual([["member.invited", FORMER, false], ["member.removed", FORMER, false], ["role.changed", FORMER, false]]);
      expect(about[1].detail).toMatchObject({ account_deleted: true });
      const past = JSON.stringify([await sql("select * from public.audit_events"), await sql("select * from public.trash"), await sql("select * from public.admin_audit"), await sql("select * from public.access_requests")]);
      expect(past).not.toMatch(/Ada Lee|ada@people/i); expect(past).toContain("Olive Ek"); expect(past).toContain("tom@people.example");
      expect(await sql("select actor_name from public.audit_events where action = 'task.deleted'")).toEqual([{ actor_name: FORMER }]);

      // and it comes back from the bin like that
      await as("olive", "select public.restore_from_trash((select id from public.trash where item_id = $1))", binned);
      expect(await sql("select author_name, user_id::text as user_id from public.comments where task_id = $1 order by created_at", binned)).toEqual([{ author_name: FORMER, user_id: null }, { author_name: "Tom Ray", user_id: who.tom }]);
    });

    it("goes from other people's Inbox where it can only be theirs", async () => {
      const t = await task(who.olive, "Plan");
      await as("ada", "update public.tasks set assignee_id = $2 where id = $1", t, who.tom);
      await comment("ada", t, "Look at this");
      await sql("insert into public.activity (user_id, kind, detail, task_title) values ($1, 'created', 'Ada Lee', 'Ada Lee'), ($1, 'mention', 'Tom Ray', 'x'), ($1, 'mention', 'Ada Lee-Smith', 'x')", who.olive);
      await leave();
      const all = [...await inbox(who.olive), ...await inbox(who.tom)].map((r) => r.detail).sort();
      expect(all).toEqual(["Ada Lee-Smith", FORMER, FORMER, FORMER, "Tom Ray"].sort());
      expect(await one("select detail, task_title from public.activity where kind = 'created' and user_id = $1", who.olive)).toEqual({ detail: "Ada Lee", task_title: "Ada Lee" });     // (their own history: what they did)
    });

    it("two people with one name: the other one keeps it, in every inbox in a workspace of theirs", async () => {
      const other = await person("ada2", "Ada", "Lee"), t = await task(who.olive, "Plan");
      const w2 = await team("Fabrikam", other); await join(w2, other, "ada2@people.example", "owner"); await join(w2, who.tom, "tom@people.example");
      // olive only knows the one that goes; tom knows both
      for (const u of [who.olive, who.tom]) await sql("insert into public.activity (user_id, task_id, kind, detail) values ($1, $2, 'comment', 'Ada Lee')", u, t);
      await sql("insert into public.audit_events (workspace_id, actor_name, action, detail) values ($1, 'Olive Ek', 'comment.removed', '{\"whose\": \"Ada Lee\"}'), ($2, 'Tom Ray', 'comment.removed', '{\"whose\": \"Ada Lee\"}')", ws, w2);
      await sql("insert into public.comments (task_id, user_id, author_name, body) values ($1, $2, 'Ada Lee', 'the other one')", await task(other, "Theirs", w2), other);
      await sql("delete from public.activity where task_id <> $1", t);
      await leave();
      expect((await inbox(who.olive)).map((r) => r.detail)).toEqual([FORMER]);
      expect((await inbox(who.tom)).map((r) => r.detail)).toEqual(["Ada Lee"]);
      expect((await sql("select detail ->> 'whose' as w from public.audit_events where action = 'comment.removed' order by 1")).map((r) => r.w)).toEqual(["Ada Lee", FORMER]);
      expect((await sql("select author_name from public.comments")).map((r) => r.author_name)).toEqual(["Ada Lee"]);
    });

    it("somebody of that name who has left the team keeps it too, if anything there is theirs; and a name they had before goes with them", async () => {
      const other = await person("ada2", "Ada", "Lee");
      await sql("insert into public.audit_events (workspace_id, actor_id, actor_name, action) values ($1, $2, 'Ada Lee', 'workspace.renamed'), ($1, $3, 'Ada Kos', 'workspace.renamed')", ws, other, who.ada);
      for (const d of ["Ada Lee", "Ada Kos"]) await sql("insert into public.activity (user_id, kind, detail) values ($1, 'comment', $2)", who.olive, d);
      await leave();
      expect((await inbox(who.olive)).map((r) => r.detail).sort()).toEqual(["Ada Lee", FORMER]);
      expect((await sql("select actor_name from public.audit_events where action = 'workspace.renamed' order by 1")).map((r) => r.actor_name)).toEqual(["Ada Lee", FORMER]);
      // a comment is enough
      const tess = await person("tess", "Tom", "Ray");
      await sql("insert into public.comments (task_id, user_id, body) values ($1, $2, 'Hi')", await task(who.olive, "Plan"), tess); await sql("delete from public.activity");
      await sql("insert into public.activity (user_id, kind, detail) values ($1, 'comment', 'Tom Ray')", who.olive);
      await leave(who.tom); expect((await inbox(who.olive)).map((r) => r.detail)).toEqual(["Tom Ray"]);
    });

    it("an invitation they took up that was sent to somebody else's address: that person isn't renamed", async () => {
      await sql("update public.workspace_members set email = 'ana@acme.example' where user_id = $1", who.ada);
      await sql("insert into public.audit_events (workspace_id, actor_name, action, target_kind, target_id, target_title, detail) select workspace_id, 'Olive Ek', 'member.invited', 'member', id::text, 'Ana Kay', '{\"email\": \"ana@acme.example\"}' from public.workspace_members where user_id = $1", who.ada);
      await leave();
      expect((await one("select target_title from public.audit_events where action = 'member.invited'")).target_title).toBe("Ana Kay");
      expect(await one("select target_title, detail ->> 'email' as email from public.audit_events where action = 'member.removed'")).toEqual({ target_title: FORMER, email: null });
    });

    it("goes from what is still to be sent, and that reads well", async () => {
      const t = await task(who.olive, "Ada Lee's plan"), push = { title: "Ada Lee mentioned you", body: "x" };
      const add = (key: string, sent: boolean, actor: string, says: string) => sql(`insert into public.notify_queue (user_id, channel, kind, event_key, bundle_key, task_id, actor_id, actor_name, title, payload, sent_at)
        values ($1, 'push', 'mention', $2, 'task:x', $3, $4, $5, 'Ada Lee''s plan', $6::jsonb, case when $7 then now() end)`, who.olive, key, t, actor, says, JSON.stringify({ v: 1, line: `${says} mentioned you`, url: "/?task=1", push: { ...push, title: `${says} mentioned you` } }), sent);
      await add("a", false, who.ada, "Ada Lee"); await add("b", true, who.ada, "Ada Lee"); await add("c", false, who.tom, "Tom Ray");
      await leave();
      const [a, b, c] = await sql("select * from public.notify_queue order by event_key") as QueueRow[];
      expect([a.actor_name, a.payload]).toEqual([FORMER, { v: 1, url: "/?task=1", line: "Former member mentioned you" }]);
      expect([b.actor_name, b.payload]).toEqual([FORMER, {}]);
      expect(c.payload.push!.title).toBe("Tom Ray mentioned you");
      const said = composeGroup([{ ...a, created_at: "2026-12-01" }], "https://www.kanbo.example");
      expect(said.email!.html).toContain("Former member mentioned you"); expect(JSON.stringify(said)).not.toMatch(/Ada Lee (?!)/);
      expect(said.push!.title).toBe("1 mention on Ada Lee's plan");
    });

    it("goes from the CRM: notices, workflow runs, and the emails and meetings they were on", async () => {
      await sql("insert into public.crm_notices (workspace_id, user_id, kind, title, actor) values ($1, $2, 'mention', 'Ada Lee mentioned you on Fabrikam', $3), ($1, $2, 'reply', 'Ada Kos replied on Fabrikam', $3), ($1, $2, 'mention', 'Tom Ray mentioned you on Ada Lee', $4), ($1, $2, 'assigned', 'Tom Ray handed Ada Lee’s work over to you', $4)", ws, who.olive, who.ada, who.tom);
      const flow = (await one("insert into public.crm_workflows (workspace_id, name) values ($1, 'Flow') returning id", ws)).id;
      await sql("insert into public.crm_workflow_runs (workspace_id, workflow_id, trigger) values ($1, $2, $3::jsonb)", ws, flow, JSON.stringify({ type: "manual", actor: { id: who.ada, name: "Ada Lee", email: "ada@people.example" } }));
      const met = (p: unknown[], hush = false) => sql("insert into public.crm_interactions (workspace_id, kind, at, participants, protected) values ($1, 'email', now(), $2::jsonb, $3)", ws, JSON.stringify(p), hush);
      const cara = { email: "cara@fabrikam.example", name: "Ada Lee", role: "to" };
      await met([{ email: "Ada@people.example", name: "Ada Lee", role: "from" }, cara]); await met([{ email: "ada@people.example", name: "Ada Lee" }], true); await met([cara]);
      await leave();
      expect((await sql("select title from public.crm_notices order by title")).map((r) => r.title)).toEqual(["Former member mentioned you on Fabrikam", "Former member replied on Fabrikam", "Tom Ray handed Former member’s work over to you", "Tom Ray mentioned you on Ada Lee"]);
      expect((await one("select trigger from public.crm_workflow_runs")).trigger.actor).toEqual({ id: who.ada, name: FORMER, email: "" });
      expect((await sql("select participants as p from public.crm_interactions order by jsonb_array_length(participants) desc, protected desc")).map((r) => r.p)).toEqual([
        [{ email: "", name: FORMER, role: "from" }, cara], [{ email: "ada@people.example", name: FORMER }], [cara]]);
      expect(await sql("select * from public.leaving_names")).toEqual([]);
    });

    it("the CRM's emails are done a part at a time, and not where a teammate has the address too", async () => {
      await sql("insert into public.crm_mailboxes (workspace_id, user_id, address) values ($1, $2, 'hello@northwind.example'), ($1, $3, 'hello@northwind.example'), ($1, $2, 'ada.work@northwind.example')", ws, who.ada, who.tom);
      for (const e of ["hello@northwind.example", "ada.work@northwind.example", "ada@people.example", "ada@people.example"]) await sql("insert into public.crm_interactions (workspace_id, kind, at, participants) values ($1, 'meeting', now(), $2::jsonb)", ws, JSON.stringify([{ email: e, name: "Ada Lee" }]));
      const names = async () => (await sql("select participants -> 0 ->> 'name' as n from public.crm_interactions order by 1")).map((r) => r.n);
      const copy = await sql("select id, participants from public.crm_interactions");
      await leave();
      expect(await names()).toEqual(["Ada Lee", FORMER, FORMER, FORMER]);
      // the same again, one row at a time
      for (const r of copy) await sql("update public.crm_interactions set participants = $2::jsonb where id = $1", r.id, JSON.stringify(r.participants));
      await sql("insert into public.leaving_names (person, addresses, workspaces) values ($1, '{ada.work@northwind.example,ada@people.example}', array[$2::uuid])", who.ada, ws);
      let turns = 0; while ((await one("select public.leaving_names_next(1) as more")).more) turns++;
      expect(turns).toBe(4); expect(await names()).toEqual(["Ada Lee", FORMER, FORMER, FORMER]);
      expect((await one("select public.leaving_names_next() as more")).more).toBe(false);
    });

    it("goes from webhooks that wait, and from Slack's requests to connect", async () => {
      const add = (p: unknown) => sql("insert into public.webhook_outbox (workspace_id, event, payload) values ($1, 'x', $2::jsonb)", ws, JSON.stringify(p));
      await add({ comment: { user_id: who.ada, author_name: "Ada Lee", body: "Hello" } }); await add({ comment: { user_id: who.tom, author_name: "Tom Ray", mentions: [who.ada] } });
      await add({ kudos: { from_user: who.tom, to_user: who.ada }, from_name: "Tom Ray", to_name: "Ada Lee" }); await add({ status_update: { author_id: who.ada, user_id: who.olive }, author_name: "Ada Lee" });
      await add({ member: { user_id: who.ada, email: "ada@people.example", name: "Ada", role: "member" } });
      await sql("insert into public.slack_link_requests (token_hash, team_id, slack_user_id, slack_user_name, slack_email, used_by) values ($1, 'T01', 'U01', 'ada.lee', 'ada@people.example', $2)", "a".repeat(64), who.ada);
      await leave();
      expect((await sql("select payload from public.webhook_outbox where event = 'x' order by id")).map((r) => r.payload)).toEqual([
        { comment: { user_id: who.ada, author_name: FORMER, body: "Hello" } }, { comment: { user_id: who.tom, author_name: "Tom Ray", mentions: [who.ada] } },
        { kudos: { from_user: who.tom, to_user: who.ada }, from_name: "Tom Ray", to_name: FORMER }, { status_update: { author_id: who.ada, user_id: who.olive }, author_name: FORMER },
        { member: { user_id: who.ada, name: FORMER, role: "member" } }]);
      expect(await one("select slack_user_name as n, slack_email as e from public.slack_link_requests")).toEqual({ n: null, e: null });
    });

    it.runIf(everything)("goes from comments on updates, email on tasks and meetings", async () => {
      const up = (await one("insert into public.status_updates (user_id, workspace_id, project_id, summary, status) values ($1, $2, $3, 'Fine', 'on_track') returning id", who.olive, ws, project)).id;
      await as("ada", "insert into public.status_update_comments (update_id, user_id, body) values ($1, $2, 'Good')", up, who.ada);
      const t = await task(who.olive, "Plan");
      await sql("insert into public.task_emails (task_id, kind, status, from_address, from_name, sender_user_id) values ($1, 'original', 'shown', 'ada@people.example', 'Ada Lee', $2), ($1, 'outbound', 'sent', 'conv-1@kanbo.example', 'Ada Lee', $2), ($1, 'inbound', 'shown', 'cara@fabrikam.example', 'Cara', null)", t, who.ada);
      await sql("delete from public.activity"); await sql("insert into public.activity (user_id, kind, detail, meta) values ($1, 'email', 'Ada Lee', '{\"from\": \"ada@people.example\"}'), ($1, 'email', 'Cara', '{\"from\": \"cara@fabrikam.example\"}')", who.olive);
      await sql("insert into public.workspace_handovers (workspace_id, email, done_at) values ($1, 'ada@people.example', now())", ws);
      const risks = [{ id: "1", title: "Ada Lee is over capacity", memberId: who.ada }, { id: "2", title: "Ada Lee is blocked", memberId: who.ada }, { id: "3", title: "Tom Ray is over capacity", memberId: who.tom }];
      await sql("insert into public.meetings (workspace_id, workspace_ids, preset, title, agenda) values ($1, array[$1::uuid], 'team', 'Monday', $2::jsonb)", ws, JSON.stringify([{ key: "wrap", kind: "wrap", title: "Wrap up" }, { key: "p", kind: "person", personId: who.ada, title: "Ada Lee" }, { key: "q", kind: "person", personId: who.tom, title: "Tom Ray" }, { key: "risks", kind: "risks", title: "Risks", risks }]));
      await leave();
      expect(await one("select author_name, user_id, body from public.status_update_comments")).toEqual({ author_name: FORMER, user_id: null, body: "Good" });
      expect((await sql("select from_name as n, from_address as a from public.task_emails order by kind")).map((r) => [r.n, r.a])).toEqual([["Cara", "cara@fabrikam.example"], [FORMER, null], [FORMER, "conv-1@kanbo.example"]]);
      expect((await sql("select detail, meta ->> 'from' as f from public.activity where kind = 'email' order by detail")).map((r) => [r.detail, r.f])).toEqual([["Cara", "cara@fabrikam.example"], [FORMER, null]]);
      expect((await one("select email from public.workspace_handovers")).email).toBe("former.member@account.invalid");
      const agenda = (await one("select agenda from public.meetings")).agenda;
      expect(agenda.map((a: Any) => a.title)).toEqual(["Wrap up", FORMER, "Tom Ray", "Risks"]);
      expect(agenda[3].risks.map((r: Any) => r.title)).toEqual(["Former member is over capacity", "Ada Lee is blocked", "Tom Ray is over capacity"]);     // (the second is a task called that)
    });

    it("no name of theirs is left in any column of any table", async () => {
      const t = await task(who.olive, "Plan");
      await comment("ada", t, "Hello", await comment("tom", t, "Hi")); await as("ada", "update public.tasks set assignee_id = $2 where id = $1", t, who.tom);
      await sql("insert into public.webhooks (workspace_id, created_by, url, events, secret) values ($1, $2, 'https://hooks.example.com/x', '{comment.created,kudos.given}', $3)", ws, who.olive, `whsec_${"a".repeat(43)}`);
      await comment("ada", t, "Once more");
      await as("ada", "select public.request_approval($1, array[$2::uuid], 'Ready?')", t, who.tom); await as("ada", "select public.cancel_approval((select id from public.approvals))");
      await sql("update public.tasks set status = 'done' where id = $1", t); await as("ada", "select public.give_kudos($1, '🎉', 'Well done')", t);
      const p = (await as("ada", "insert into public.projects (user_id, owner_id, workspace_id, name) values ($1, $1, $2, 'Hers') returning id", who.ada, ws))[0].id;
      await as("ada", "select public.save_project_doc(gen_random_uuid(), $1, 'Notes', '[]'::jsonb, null, null, array[$2::uuid], false)", p, who.tom);
      await as("ada", "delete from public.projects where id = $1", p);
      const says = async () => {
        const out: string[] = [];
        for (const { c, t: tbl } of await sql("select column_name as c, table_name as t from information_schema.columns join information_schema.tables using (table_schema, table_name) where table_schema = 'public' and table_type = 'BASE TABLE' and data_type in ('text', 'jsonb', 'ARRAY')")) {
          if ((await sql(`select 1 from public."${tbl}" where "${c}"::text ~* 'Ada Lee|ada@people' limit 1`)).length) out.push(`${tbl}.${c}`);
        }
        return out.sort();
      };
      expect(await says()).toEqual(expect.arrayContaining(["activity.detail", "audit_events.actor_name", "comments.author_name", "task_events.actor_name", "trash.deleted_by_name", "webhook_outbox.payload", "workspace_members.email"]));
      expect((await sql("select distinct kind from public.activity where detail = 'Ada Lee' order by 1")).map((r) => r.kind)).toEqual(["approval", "assigned", "comment", "doc_mention", "kudos"]);
      await leave();
      expect(await says()).toEqual([]);
    });
  });

  describe("what two reviewers found", () => {
    const email = async (w: string, who_: { name: string; email: string }, title = "Our contract", owner = who.olive) => (await one(`insert into public.crm_interactions (workspace_id, kind, at, title, user_id, participants)
      values ($1, 'email', now(), $2, $3, $4::jsonb) returning id::text as id`, w, title, owner, JSON.stringify([{ ...who_, role: "from" }, { name: "Tom Ray", email: "tom@people.example", role: "to" }]))).id as string;
    const from = async (id: string) => { const p = (await one("select participants -> 0 as p from public.crm_interactions where id = $1", id)).p; return [p.name, p.email]; };
    const ada = { name: "Ada Lee", email: "Ada@people.example" };

    it("somebody who had left the team before: their name goes from there as well", async () => {
      const t = await task(who.olive, "Plan");
      await comment("ada", t, "Mine"); await as("ada", "update public.tasks set assignee_id = $2 where id = $1", t, who.tom);
      const mail = await email(ws, ada), other = await team("Fabrikam", who.zoe); await join(other, who.zoe, "zoe@people.example", "owner");
      const elsewhere = await email(other, ada);
      await as("olive", "select public.remove_member((select id from public.workspace_members where user_id = $1))", who.ada);
      await leave();
      for (const q of ["activity where user_id <> $1", "audit_events where $1::uuid is not null", "comments where user_id is distinct from $1"]) expect(JSON.stringify(await sql(`select * from public.${q}`, who.ada)), q).not.toMatch(/Ada Lee|ada@people/i);
      expect(await from(mail)).toEqual([FORMER, ""]);
      expect(await from(elsewhere)).toEqual(["Ada Lee", "Ada@people.example"]);     // (a team she was never in)
    });

    it("a guest, a client say, is the team's contact: its emails with them stay as they are, before and after they were let go", async () => {
      await sql("update public.workspace_members set role = 'guest' where user_id = $1", who.ada); const mail = await email(ws, ada);
      await leave(); expect(await from(mail)).toEqual(["Ada Lee", "Ada@people.example"]);
      await sql("update public.workspace_members set role = 'guest' where user_id = $1", who.tom); const second = await email(ws, { name: "Tom Ray", email: "tom@people.example" });
      await as("olive", "select public.remove_member((select id from public.workspace_members where user_id = $1))", who.tom);
      await leave(who.tom); expect(await from(second)).toEqual(["Tom Ray", "tom@people.example"]);
    });

    it("a teammate the CRM has as a contact too keeps their place there", async () => {
      const attribute = (await one("insert into public.crm_attributes (workspace_id, object_id, slug, title, type) values ($1, $2, 'mail', 'Email', 'email') returning id::text as id", ws, object)).id;
      await sql("insert into public.crm_unique (attribute_id, value, record_id, workspace_id) values ($1, 'ada@people.example', $2, $3)", attribute, record, ws);
      const mail = await email(ws, ada); await leave(); expect(await from(mail)).toEqual(["Ada Lee", "Ada@people.example"]);
      expect(await sql("select * from public.leaving_names")).toEqual([]);
    });

    it("the rest is done days later: not what came after it, and nothing once somebody else has the address", async () => {
      const ids = []; for (let i = 0; i < 3; i++) ids.push(await email(ws, ada, `no ${i}`));
      await sql("insert into public.leaving_names (person, addresses, workspaces, asked_at) values (gen_random_uuid(), '{ada@people.example}', array[$1::uuid], now() - interval '1 hour')", ws);
      await sql("delete from auth.users where id = $1", who.zoe); await sql("update auth.users set email = 'gone@people.example' where id = $1", who.ada);
      while ((await one("select public.leaving_names_next(2) as more")).more) { /* part by part */ }
      for (const id of ids) expect(await from(id)).toEqual(["Ada Lee", "Ada@people.example"]);     // (written since)
      await sql("update public.crm_interactions set created_at = now() - interval '2 hours'");
      await sql("insert into public.leaving_names (person, addresses, workspaces) values (gen_random_uuid(), '{ada@people.example}', array[$1::uuid])", ws);
      await person("ada3", "New", "Here"); await sql("update auth.users set email = 'ada@people.example' where email = 'ada3@people.example'");
      expect((await one("select public.leaving_names_next(2) as more")).more).toBe(false);
      for (const id of ids) expect(await from(id)).toEqual(["Ada Lee", "Ada@people.example"]);
      await sql("update auth.users set email = 'other@people.example' where email = 'ada@people.example'");
      await sql("insert into public.leaving_names (person, addresses, workspaces) values (gen_random_uuid(), '{ada@people.example}', array[$1::uuid])", ws);
      while ((await one("select public.leaving_names_next(2) as more")).more) { /* part by part */ }
      for (const id of ids) expect(await from(id)).toEqual([FORMER, ""]);
    });

    it("a reaction leaves a comment its writer's name, and one that had lost it gets it back", async () => {
      const t = await task(who.olive, "Plan"), c = await comment("tom", t, "Mine");
      await as("ada", "select public.toggle_comment_reaction($1, '👍')", c);
      const name_ = async () => (await one("select author_name from public.comments where id = $1", c)).author_name;
      expect(await name_()).toBe("Tom Ray");
      await sql("update public.comments set author_name = 'Ada Lee' where id = $1", c);     // (as it was until now)
      await applyFile(pg, FILE); expect(await name_()).toBe("Tom Ray");
      await sql("update public.comments set author_name = 'Ada Lee' where id = $1", c); await leave(); expect(await name_()).toBe("Tom Ray");
      // their own edit still takes their name of today
      await sql("update public.profiles set last_name = 'Rae' where id = $1", who.tom); await as("tom", "update public.comments set body = 'Mine!' where id = $1", c); expect(await name_()).toBe("Tom Rae");
    });

    it("a project update isn't shown as the owner's, who has the row now", async () => {
      await sql("insert into public.status_updates (user_id, workspace_id, project_id, summary, status) values ($1, $2, $3, 'We are late', 'at_risk'), ($4, $2, $3, 'Fine', 'on_track')", who.ada, ws, project, who.olive);
      await leave();
      expect(await sql("select summary, user_id::text as u, author_gone from public.status_updates order by summary")).toEqual([{ summary: "Fine", u: who.olive, author_gone: false }, { summary: "We are late", u: who.olive, author_gone: true }]);
    });

    it("a teammate who had their address before isn't renamed; a name they only ever had on comments goes too", async () => {
      await sql("insert into public.audit_events (workspace_id, actor_name, action, target_kind, target_id, target_title, detail) values ($1, 'Olive Ek', 'member.joined', 'member', $2, 'Tom Ray', '{\"email\": \"ada@people.example\"}')", ws, who.tom);
      const t = await task(who.olive, "Plan");
      await sql("insert into public.comments (task_id, user_id, author_name, body) values ($1, $2, 'Ada Kos', 'Before')", t, who.ada); await sql("delete from public.activity");
      await sql("insert into public.activity (user_id, kind, detail) values ($1, 'comment', 'Ada Kos')", who.tom);
      await leave();
      expect(await one("select target_title, detail ->> 'email' as email from public.audit_events where target_id = $1", who.tom)).toEqual({ target_title: "Tom Ray", email: "ada@people.example" });
      expect((await inbox(who.tom)).map((r) => r.detail)).toEqual([FORMER]);
    });

    it("what a workspace that goes still had to send goes with it", async () => {
      const own = await team("Ada's own", who.ada); await join(own, who.ada, "ada@people.example", "owner");
      await sql("insert into public.webhooks (workspace_id, url, events, secret, created_by) values ($1, 'https://hooks.example.com/x', '{comment.created}', $3, $2)", own, who.ada, `whsec_${"x".repeat(43)}`);
      await comment("ada", await task(who.ada, "Private", own), "secret");
      expect(await sql("select 1 from public.webhook_outbox where workspace_id = $1", own)).toHaveLength(1);
      await leave(); expect(await sql("select 1 from public.webhook_outbox where workspace_id = $1", own)).toEqual([]);
    });

    it.runIf(everything)("a report goes a year after it was dealt with, by either; one that's open stays, with the name", async () => {
      const made = async (team_: string | null, kanbo: string | null) => (await one("insert into public.content_reports (workspace_id, subject_type, subject_name, reason, team_done_at, kanbo_done_at) values ($1, 'person', 'Ada Lee', 'rude', now() - $2::interval, now() - $3::interval) returning id::text as id", ws, team_, kanbo)).id;
      const old = [await made("13 months", null), await made(null, "13 months")], stay = [await made("13 months", "2 months"), await made("11 months", null), await made(null, null)];
      for (const id of [old[0], stay[2]]) await sql("insert into public.activity (user_id, kind, detail, task_title, meta) values ($1, 'report', 'Rude', 'Ada Lee', jsonb_build_object('report_id', $2::text))", who.olive, id);
      expect((await one("select public.leaving_reports() as n")).n).toBe(2);
      expect((await sql("select id::text as id from public.content_reports")).map((r) => r.id).sort()).toEqual([...stay].sort());
      expect(await sql("select meta ->> 'report_id' as id from public.activity where kind = 'report'")).toEqual([{ id: stay[2] }]);
    });
    it.runIf(!everything)("without reports (0064) there's nothing to do", async () => { expect((await one("select public.leaving_reports() as n")).n).toBe(0); });
  });

  describe("with the tick", () => {
    it("their comments and files go; what others wrote stays, and so do the tasks", async () => {
      const t = await task(who.olive, "Plan"), hers = await task(who.ada, "Hers"), head = await comment("ada", t, "First"), reply = await comment("tom", t, "Answer", head);
      await comment("ada", t, "Again", reply); await sql("update public.tasks set comments = 3 where id = $1", t);
      const a = await file(who.ada, t), b = await file(who.tom, t), c = await file(who.ada, hers), left = await file(who.ada, t, `${who.zoe}/${t}/old_brief.pdf`);
      await sql("update public.attachments set mime = 'image/png'"); await sql("update public.tasks set cover_attachment_id = $2 where id = $1", t, a.id);
      await tick(who.ada); await leave();
      expect(await sql("select id::text as id, parent_id, author_name from public.comments")).toEqual([{ id: reply, parent_id: null, author_name: "Tom Ray" }]);
      expect(await one("select comments, cover_attachment_id from public.tasks where id = $1", t)).toEqual({ comments: 1, cover_attachment_id: null });
      expect((await one("select user_id::text as u from public.tasks where id = $1", hers)).u).toBe(who.olive);
      // (the brief was left to her when Zoe went: it isn't hers)
      expect((await sql("select path from public.attachments order by path")).map((r) => r.path)).toEqual([b.path, left.path].sort());
      expect(await queue()).toEqual([a.path, c.path].sort());
      expect(await sql("select * from public.account_leaving")).toEqual([]);
    });

    it("in the CRM others' replies stay, under the first of them", async () => {
      const head = await crmComment(who.ada, "First"), r1 = await crmComment(who.tom, "One", head), r2 = await crmComment(who.olive, "Two", head); await crmComment(who.ada, "Three", head);
      const alone = await crmComment(who.tom, "Alone"); await crmComment(who.ada, "Hm", alone);
      await sql("update public.crm_comments set resolved_at = '2026-10-01' where id = $1", head);
      const mine = await crmFile(who.ada), toms = await crmFile(who.tom);
      await sql("insert into public.crm_files (workspace_id, record_id, name, url, created_by) values ($1, $2, 'A link', 'https://fabrikam.example/x', $3)", ws, record, who.ada);
      await tick(who.ada); await leave();
      expect(await sql("select id::text as id, thread_id::text as thread, resolved_at is not null as resolved from public.crm_comments order by created_at")).toEqual([{ id: r1, thread: null, resolved: true }, { id: r2, thread: r1, resolved: false }, { id: alone, thread: null, resolved: false }]);
      expect((await sql("select path from public.crm_files")).map((r) => r.path)).toEqual([toms]);
      expect(await queue()).toEqual([mine]); expect(await next()).toEqual([mine]);
    });

    it("without it the CRM's stay, with nobody's name", async () => {
      const head = await crmComment(who.ada, "First"); await crmComment(who.tom, "One", head); await crmFile(who.ada);
      await tick(who.ada, false); await leave();
      expect(await sql("select created_by::text as by, thread_id is null as top from public.crm_comments order by created_at")).toEqual([{ by: null, top: true }, { by: who.tom, top: false }]);
      expect(await sql("select created_by from public.crm_files")).toEqual([{ created_by: null }]); expect(await queue()).toEqual([]);
    });

    it("from the bin too, and what's in there still comes back", async () => {
      const t = await task(who.olive, "Binned"), head = await comment("ada", t, "First"); await comment("tom", t, "Answer", head); await sql("update public.tasks set comments = 2 where id = $1", t);
      const a = await file(who.ada, t), b = await file(who.tom, t);
      await sql("update public.attachments set mime = 'image/png'"); await sql("update public.tasks set cover_attachment_id = $2 where id = $1", t, a.id);
      await as("olive", "delete from public.tasks where id = $1", t);
      await tick(who.ada); await leave();
      expect((await one("select summary -> 'counts' as c from public.trash")).c).toMatchObject({ comments: 1, attachments: 1 });
      expect(await queue()).toEqual([a.path]);
      await as("olive", "select public.restore_from_trash((select id from public.trash))");
      expect(await sql("select body, parent_id, author_name from public.comments")).toEqual([{ body: "Answer", parent_id: null, author_name: "Tom Ray" }]);
      expect((await sql("select path from public.attachments")).map((r) => r.path)).toEqual([b.path]);
      expect(await one("select comments, cover_attachment_id from public.tasks")).toEqual({ comments: 1, cover_attachment_id: null });
    });

    it("if it can't be done nobody goes and nothing has changed; it can say that this was why", async () => {
      const t = await task(who.olive, "Plan"); await comment("ada", t, "Mine"); await file(who.ada, t);
      await pg.exec("create function public.no() returns trigger language plpgsql as $$ begin raise exception 'not now'; end $$; create trigger no before delete on public.comments for each row execute function public.no()");
      try {
        await tick(who.ada);
        expect(await refused(leave())).toContain("not now");
        expect(await sql("select author_name from public.comments")).toEqual([{ author_name: "Ada Lee" }]); expect(await queue()).toEqual([]);
        expect(await sql("select 1 from public.attachments")).toHaveLength(1); expect(await sql("select 1 from auth.users where id = $1", who.ada)).toHaveLength(1);
        expect((await one("select public.leaving_content_ok($1) as ok", who.ada)).ok).toBe(false);
        // and without the tick it goes
        await sql("update public.account_leaving set content = false"); await leave();
        expect(await sql("select author_name from public.comments")).toEqual([{ author_name: FORMER }]);
      } finally { await pg.exec("drop trigger no on public.comments; drop function public.no()"); }
      const other = await comment("tom", t, "Fine");
      expect((await one("select public.leaving_content_ok($1) as ok", who.tom)).ok).toBe(true);
      expect((await sql("select id::text as id from public.comments where user_id = $1", who.tom)).map((r) => r.id)).toEqual([other]);     // (it only tried)
    });

    it("a tick from a while ago, from a time it didn't work, counts for nothing", async () => {
      const t = await task(who.olive, "Plan"); await comment("ada", t, "Mine");
      await tick(who.ada); await sql("update public.account_leaving set asked_at = now() - interval '11 minutes'");
      await leave();
      expect(await sql("select author_name from public.comments")).toEqual([{ author_name: FORMER }]);
    });

    it.runIf(everything)("comments on updates go too; a file that came by email from outside stays, under whoever's name it was", async () => {
      const up = (await one("insert into public.status_updates (user_id, workspace_id, project_id, summary, status) values ($1, $2, $3, 'Fine', 'on_track') returning id", who.olive, ws, project)).id;
      for (const u of ["ada", "tom"] as const) await as(u, "insert into public.status_update_comments (update_id, user_id, body) values ($1, $2, 'Good')", up, who[u]);
      const t = await task(who.ada, "Post"), a = await file(who.ada, t), sent = await file(who.ada, t);
      await sql("insert into public.task_emails (task_id, kind, status, from_address, attachment_ids, attachment_paths) values ($1, 'inbound', 'shown', 'cara@fabrikam.example', array[$2::uuid], array[$3])", t, a.id, a.path);
      await tick(who.ada); await leave();
      expect((await sql("select author_name from public.status_update_comments")).map((r) => r.author_name)).toEqual(["Tom Ray"]);
      expect((await sql("select path from public.attachments")).map((r) => r.path)).toEqual([a.path]); expect(await queue()).toEqual([sent.path]);
    });
  });

  describe("files", () => {
    it("of personal tasks go, live or in the bin, and what storage had left over; a team's stay, and so do those in its bin", async () => {
      const own = await task(who.ada, "Own", null), ownBin = await task(who.ada, "Own, binned", null), t = await task(who.olive, "Team"), bin = await task(who.olive, "Team, binned"), hers = await task(who.ada, "Team, hers");
      const go = [await file(who.ada, own), await file(who.ada, ownBin)], stay = [await file(who.ada, t), await file(who.ada, bin), await file(who.ada, hers), await file(who.tom, t)];
      // somebody else's row for the very same file
      const shared = await file(who.ada, own); await file(who.tom, t, shared.path);
      await as("ada", "delete from public.tasks where id = $1", ownBin); await as("olive", "delete from public.tasks where id = $1", bin);
      const orphan = `${who.ada}/${t}/99_gone.pdf`, unsent = `${ws}/${who.ada}/${crypto.randomUUID()}-draft.pdf`, toms = `${ws}/${who.tom}/${crypto.randomUUID()}-draft.pdf`;
      await sql("insert into storage.objects (bucket_id, name) values ('task-files', $1), ('crm-mail', $2), ('crm-mail', $3), ('avatars', $4)", orphan, unsent, toms, `${who.ada}/wslogo-1.png`);
      await leave();
      const want = [...go.map((f) => f.path), orphan, unsent].sort();
      expect(await queue()).toEqual(want); expect(await next()).toEqual(want);
      expect((await sql("select user_id::text as u from public.attachments where path = $1", stay[0].path))[0].u).toBe(who.olive);
      // purged from the bin later: now it's nobody's
      const row = (await one("select id from public.trash where item_id = $1", bin)).id;
      expect(await next()).toEqual([]);
      await as("olive", "select public.purge_trash($1)", row);
      expect(await next()).toEqual([stay[1].path]);
    });

    it("of a workspace that goes with them go, and nobody else's", async () => {
      const solo = await team("Solo", who.ada); await join(solo, who.ada, "ada@people.example", "owner"); await join(solo, who.zoe, "zoe@people.example", "guest");
      const t = await task(who.ada, "Solo's", solo), a = await file(who.ada, t), z = await file(who.zoe, t);
      const o2 = (await one("insert into public.crm_objects (workspace_id, slug, singular, plural) values ($1, 'widgets', 'Widget', 'Widgets') returning id::text as id", solo)).id, r2 = (await one("insert into public.crm_records (workspace_id, object_id, name) values ($1, $2, 'Acme') returning id::text as id", solo, o2)).id;
      const c = await crmFile(who.zoe, solo, r2), kept = await crmFile(who.ada);
      const pics = [solo, ws].map((w) => `${w}/${crypto.randomUUID()}.png`);
      for (const p of pics) await sql("insert into storage.objects (bucket_id, name) values ('campaign-images', $1)", p);
      await leave();
      expect(await sql("select name from public.workspaces")).toEqual([{ name: "Northwind Studio" }]);
      const want = [a.path, z.path, c, pics[0]].sort();
      expect(await queue()).toEqual(want); expect(await next()).toEqual(want); expect(want).not.toContain(kept);
    });

    it("a workspace that passes to a teammate keeps everything", async () => {
      const w = await team("Passed on", who.ada); await join(w, who.ada, "ada@people.example", "owner"); await join(w, who.tom, "tom@people.example");
      const f = await file(who.ada, await task(who.ada, "Shared", w)); await sql("insert into storage.objects (bucket_id, name) values ('campaign-images', $1)", `${w}/x.png`);
      await leave();
      expect((await one("select owner_id::text as o from public.workspaces where id = $1", w)).o).toBe(who.tom);
      expect(await queue()).toEqual([]); expect((await sql("select path from public.attachments")).map((r) => r.path)).toEqual([f.path]);
    });

    it("each is looked at again before it's handed out; ten tries, an hour apart, and then it's said out loud", async () => {
      const t = await task(who.olive, "Plan"), f = await file(who.tom, t), bin = await task(who.olive, "Binned"), g = await file(who.tom, bin);
      await as("olive", "delete from public.tasks where id = $1", bin);
      await sql("insert into public.storage_cleanup (bucket, path, reason, attempts) values ('task-files', $1, 'bin', 0), ('task-files', $2, 'bin', 0), ('task-files', 'x/new', 'bin', 0), ('task-files', 'x/old', 'account', 9), ('task-files', 'x/mail', 'email', 0), ('other', 'x/other', 'bin', 0)", f.path, g.path);
      expect((await sql("select bucket, path from public.storage_cleanup_next(4)"))).toEqual([{ bucket: "task-files", path: "x/new" }, { bucket: "task-files", path: "x/old" }]);
      expect(await next()).toEqual([]);     // (not twice within the hour)
      expect((await one("select public.storage_cleanup_done('task-files', '{x/new}') as n")).n).toBe(1);
      expect((await one("select public.storage_cleanup_done('task-files', '{x/old}', 'no answer') as n")).n).toBe(1);
      await sql("update public.storage_cleanup set tried_at = now() - interval '2 hours'"); expect(await next()).toEqual([]);
      expect(await sql("select path, attempts, last_error from public.storage_cleanup order by path")).toEqual([{ path: "x/mail", attempts: 0, last_error: null }, { path: "x/old", attempts: 10, last_error: "no answer" }, { path: "x/other", attempts: 0, last_error: null }]);
    });

    it("the least tried come first, then the oldest", async () => {
      await sql("insert into public.storage_cleanup (bucket, path, attempts, queued_at) values ('task-files', 'c', 1, '2026-01-01'), ('task-files', 'b', 0, '2026-03-01'), ('task-files', 'a', 0, '2026-02-01')");
      const got: string[] = []; for (let i = 0; i < 3; i++) got.push(...(await sql("select path from public.storage_cleanup_next(1)")).map((r) => r.path));
      expect(got).toEqual(["a", "b", "c"]);
    });
  });

  describe("nothing stops a deletion", () => {
    it("somebody with nothing, and somebody whose address was never confirmed: that address's own request stays", async () => {
      await leave(who.zoe);
      const bo = await makeUser(pg, "bo@people.example", "Bo"); await sql("insert into public.access_requests (name, email) values ('The real Bo', 'bo@people.example')");
      await sql("update auth.users set email_confirmed_at = null where id = $1", bo); await leave(bo);
      expect(await sql("select name from public.access_requests")).toEqual([{ name: "The real Bo" }]);
      expect(await queue()).toEqual([]);
    });

    it("one part that fails leaves the others done", async () => {
      const t = await task(who.olive, "Plan"); await comment("ada", t, "Mine"); await as("ada", "update public.tasks set status = 'progress' where id = $1", t);
      await sql("insert into public.activity (user_id, kind, detail) values ($1, 'mention', 'Ada Lee')", who.olive);
      const f = await file(who.ada, await task(who.ada, "Own", null));
      await pg.exec("create function public.no() returns trigger language plpgsql as $$ begin raise exception 'not now'; end $$; create trigger no before update of actor_name on public.task_events for each row execute function public.no()");
      try { await leave(); } finally { await pg.exec("drop trigger no on public.task_events; drop function public.no()"); }
      expect(await sql("select 1 from auth.users where id = $1", who.ada)).toEqual([]);
      expect(await sql("select actor_name from public.task_events where field = 'status'")).toEqual([{ actor_name: "Ada Lee" }]);
      expect(await sql("select author_name from public.comments")).toEqual([{ author_name: FORMER }]);
      expect((await inbox(who.olive)).filter((r) => r.kind === "mention")).toEqual([{ kind: "mention", detail: FORMER }]); expect(await queue()).toEqual([f.path]);
    });

    it("tables that aren't there, the queue among them", async () => {
      const t = await task(who.olive, "Plan"); await comment("ada", t, "Mine"); await file(who.ada, t);
      await pg.exec("alter table public.notify_queue rename to nq; alter table public.storage_cleanup rename to sc; alter table public.crm_interactions rename to ci");
      try { await leave(); } finally { await pg.exec("alter table public.nq rename to notify_queue; alter table public.sc rename to storage_cleanup; alter table public.ci rename to crm_interactions"); }
      expect(await sql("select author_name from public.comments")).toEqual([{ author_name: FORMER }]);
    });

    it.each([["as it was made", false], ["the workspace last", true]])("somebody on their own, with everything there is in their workspace, whichever foreign key comes first: %s", async (_n, last) => {
      const solo = await team("Solo", who.ada), all = async () => {
        await join(solo, who.ada, "ada@people.example", "owner"); await join(solo, who.zoe, "zoe@people.example", "guest");
        const t = await task(who.ada, "Solo's", solo), bin = await task(who.ada, "Binned", solo), back = await task(who.ada, "Back", solo), own = await task(who.ada, "Own", null);
        for (const x of [t, bin, back, own]) { const c = await comment("ada", x, "Mine"); await as("ada", "update public.tasks set status = 'progress' where id = $1", x); if (x !== own) await comment("zoe", x, "Hers", c); await file(who.ada, x); const f = await file(who.ada, x, `${who.zoe}/${x}/old.png`); await sql("update public.attachments set mime = 'image/png' where id = $1", f.id); await sql("update public.tasks set cover_attachment_id = $2, comments = 2 where id = $1", x, f.id); }
        await as("ada", "delete from public.tasks where id = any (array[$1::uuid, $2::uuid])", bin, back);
        await as("ada", "select public.restore_from_trash((select id from public.trash where item_id = $1))", back);
        await as("ada", "select public.request_approval($1, array[$2::uuid], 'Ready?')", t, who.zoe).catch(() => null);
        await sql("insert into public.audit_events (workspace_id, actor_id, actor_name, action, target_kind, target_id, target_title) values ($1, $2, 'Ada Lee', 'role.changed', 'member', $2::uuid::text, 'Ada Lee')", solo, who.ada);
        await sql("insert into public.notify_queue (user_id, channel, kind, event_key, bundle_key, actor_id, actor_name) values ($1, 'push', 'mention', 'k', 'k', $2, 'Ada Lee')", who.zoe, who.ada);
        const o = (await one("insert into public.crm_objects (workspace_id, slug, singular, plural) values ($1, 'widgets', 'Widget', 'Widgets') returning id", solo)).id, r = (await one("insert into public.crm_records (workspace_id, object_id, name, created_by) values ($1, $2, 'Acme', $3) returning id", solo, o, who.ada)).id;
        const l = (await one("insert into public.crm_lists (workspace_id, object_id, name, slug, created_by) values ($1, $2, 'L', 'l', $3) returning id", solo, o, who.ada)).id, e = (await one("insert into public.crm_entries (workspace_id, list_id, record_id, created_by) values ($1, $2, $3, $4) returning id", solo, l, r, who.ada)).id;
        const h = (await one("insert into public.crm_comments (workspace_id, record_id, entry_id, body, created_by) values ($1, $2, $3, 'First', $4) returning id", solo, r, e, who.ada)).id;
        await sql("insert into public.crm_comments (workspace_id, record_id, entry_id, body, created_by, thread_id) values ($1, $2, $3, 'Hers', $4, $5)", solo, r, e, who.zoe, h); await crmFile(who.ada, solo, r);
        await sql("insert into public.crm_interactions (workspace_id, kind, at, user_id, participants) values ($1, 'email', now(), $2, '[{\"email\": \"ada@people.example\", \"name\": \"Ada Lee\"}]')", solo, who.ada);
        await sql("insert into public.crm_notes (workspace_id, record_id, title, created_by, interaction_id) values ($1, $2, 'N', $3, (select id from public.crm_interactions limit 1))", solo, r, who.ada);
        const p = (await one("insert into public.projects (user_id, owner_id, workspace_id, name) values ($1, $1, $2, 'Hers') returning id", who.ada, solo)).id;
        await sql("insert into public.project_docs (project_id, workspace_id, title, created_by, updated_by) values ($1, $2, 'Doc', $3, $3)", p, solo, who.ada);
        if (everything) {
          await sql("insert into public.meetings (workspace_id, workspace_ids, preset, title, started_by, presenter_id, agenda) values ($1, array[$1::uuid], 'team', 'Monday', $2, $2, $3::jsonb)", solo, who.ada, JSON.stringify([{ key: "p", kind: "person", personId: who.ada, title: "Ada Lee" }]));
          await sql("insert into public.workspace_handovers (workspace_id, email, done_at, new_owner, provisioned_by) values ($1, 'ada@people.example', now(), $2, $2)", solo, who.ada);
          const up = (await one("insert into public.status_updates (user_id, author_id, workspace_id, project_id, summary, status) values ($1, $1, $2, 'p', 'Fine', 'on_track') returning id", who.ada, solo)).id;
          await sql("insert into public.status_update_comments (update_id, user_id, body) values ($1, $2, 'Good'), ($1, $3, 'Yes')", up, who.ada, who.zoe);
        }
      };
      if (last) for (const tbl of ["workspaces", "tasks", "projects"]) for (const f of await sql("select conname as c, pg_get_constraintdef(oid) as d from pg_constraint where conrelid = $1::regclass and contype = 'f' and confrelid = 'auth.users'::regclass", `public.${tbl}`)) await pg.exec(`alter table public.${tbl} drop constraint ${f.c}; alter table public.${tbl} add constraint ${f.c} ${f.d}`);
      await all();
      for (const content of [true, false]) {
        await pg.exec("begin");
        try {
          if (content) await tick(who.ada);
          expect(await refused(leave()), String(content)).toBe("it worked"); await pg.exec("set constraints all immediate");
          expect(await sql("select name from public.workspaces")).toEqual([{ name: "Northwind Studio" }]); expect(await sql("select 1 from public.tasks")).toEqual([]);
        } finally { await pg.exec("rollback"); }
      }
    });

    it("a Kanbo admin deletes them while signed in: the same, and the admin's name isn't on anything", async () => {
      await sql("update public.profiles set is_admin = true where id = $1", who.zoe);
      const t = await task(who.olive, "Plan"); await comment("ada", t, "Mine");
      await as("zoe", "select public.admin_delete_user($1)", who.ada);
      expect(await sql("select author_name, user_id from public.comments")).toEqual([{ author_name: FORMER, user_id: null }]);
      expect(await one("select actor_name, target_title from public.audit_events where action = 'member.removed'")).toEqual({ actor_name: "Zoe", target_title: FORMER });
    });

    it("somebody taken off a team by hand keeps their name in its history", async () => {
      await as("olive", "select public.remove_member((select id from public.workspace_members where user_id = $1))", who.tom);
      expect(await one("select target_title, detail ->> 'email' as email from public.audit_events where action = 'member.removed'")).toEqual({ target_title: "tom@people.example", email: "tom@people.example" });
    });
  });

  describe("the file", () => {
    it("nobody signed in reads or calls any of it", async () => {
      for (const q of ["select * from public.account_leaving", "select * from public.leaving_names", "select * from public.storage_cleanup_next(1)", "select public.storage_cleanup_done('x', '{}')", "select public.leaving_names_next(1)", "select public.leaving_content_ok(gen_random_uuid())", "select public.leaving_content(gen_random_uuid())", "insert into public.account_leaving (user_id, content) values (gen_random_uuid(), true)"]) expect(await refused(as("ada", q)), q).toMatch(/permission denied/);
    });

    it("can run again; its check is all true; its undo takes it out, and deleting an account works as before", async () => {
      await applyFile(pg, FILE);
      const text = readFileSync(new URL(`../../migrations/${FILE}`, import.meta.url), "utf8");
      const check = text.slice(text.indexOf("-- VERIFY")).split("\n").slice(1).map((l) => l.replace(/^--\s?/, "")).join("\n");
      expect(Object.entries(await one(check.trim().replace(/;$/, ""))).filter(([, v]) => v !== true)).toEqual([]);
      const t = await task(who.olive, "Plan"); await comment("ada", t, "Mine"); await comment("tom", t, "His");
      await pg.exec(readFileSync(UNDO, "utf8")); await pg.exec(readFileSync(UNDO, "utf8"));
      expect(await sql("select proname from pg_proc where pronamespace = 'public'::regnamespace and (proname like 'leaving%' or proname like 'storage\\_%' or proname like '%\\_0067')")).toEqual([]);
      expect(await sql("select 1 from public.schema_migrations where version = '0067'")).toEqual([]);
      await leave();
      expect((await sql("select author_name from public.comments order by 1")).map((r) => r.author_name)).toEqual(["Ada Lee", "Tom Ray"]);
      await applyFile(pg, FILE); await leave(who.tom);
      expect((await sql("select author_name from public.comments order by 1")).map((r) => r.author_name)).toEqual(["Ada Lee", FORMER]);
    });
  });
});
