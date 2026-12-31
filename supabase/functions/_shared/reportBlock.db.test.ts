// @vitest-environment node
// 0064 (report and block) on the real database files: once on what the live database has, once with every other
// update in it as well. Skipped where PGlite isn't installed (supabase/tests/pglite/README.md).
import { existsSync, readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyFile, asPerson, freshDatabase, makeUser, migrationFiles, pglitePath, type Pg } from "../../tests/pglite/harness.ts";

const live = (f: string) => f.slice(0, 4) <= "0050" || /^006[124]/.test(f);
const FILE = "0064_report_block.sql", UNDO = new URL("../../rollback/0064_report_block_undo.sql", import.meta.url);
// deno-lint-ignore no-explicit-any
type Any = any;

describe.skipIf(!existsSync(pglitePath())).each([["on what the live database has", live], ["with every update in it", () => true]])("report and block, %s", (_name, take) => {
  let pg: Pg, ws = "", project = "";
  const who = {} as Record<"olive" | "adam" | "ada" | "tom" | "sana" | "gus" | "stranger" | "boss", string>;
  const sql = async (q: string, ...p: unknown[]) => (await pg.query<Any>(q, p)).rows;
  const as = (name: keyof typeof who, q: string, ...p: unknown[]) => asPerson<Any>(pg, who[name], q, p);
  const refused = async (p: Promise<unknown>) => { try { await p; } catch (e) { return String((e as Error).message); } return "it worked"; };
  const task = async (by: keyof typeof who, more: Record<string, unknown> = {}) => {
    const row = { user_id: who[by], title: "Order the new sign", workspace_id: ws, project_id: project, status: "todo", priority: "medium", assignee_id: who[by], ...more };
    return (await sql(`insert into public.tasks (${Object.keys(row).join(",")}) values (${Object.keys(row).map((_, i) => `$${i + 1}`).join(",")}) returning id::text as id`, ...Object.values(row)))[0].id as string;
  };
  const comment = async (by: keyof typeof who, on: string, body = "Hello", mentions: string[] = []) =>
    (await as(by, "insert into public.comments (task_id, user_id, author_name, body, mentions) values ($1, $2, '', $3, $4::uuid[]) returning id::text as id", on, who[by], body, `{${mentions.join(",")}}`))[0].id as string;
  const inbox = async (name: keyof typeof who, on?: string) => (await sql("select kind from public.activity where user_id = $1 and ($2::uuid is null or task_id = $2) order by created_at, kind", who[name], on ?? null)).map((r) => r.kind);
  type More = { reason?: string; note?: string | null; only?: boolean; text?: string | null; ws?: string | null };
  const sent = async (by: keyof typeof who, type: string, id: string | null, more: More = {}) =>
    (await as(by, "select public.report_content($1, $2::uuid, $3, $4, $5, $6::uuid, $7) as r", type, id, more.reason ?? "rude", more.note ?? null, more.only ?? false, more.ws === undefined ? ws : more.ws, more.text ?? null))[0].r as { id: string; team: number };
  const report = async (...a: Parameters<typeof sent>) => (await sent(...a)).id;
  const mails = async (to: keyof typeof who) => (await sql("select payload -> 'email' ->> 'text' as t from public.notify_queue where user_id = $1 and event_key like 'report:%' order by id", who[to])).map((x) => x.t as string);
  const quiet = async () => { await sql("delete from public.activity"); await sql("delete from public.notify_queue"); };
  const row = async (id: string) => (await sql("select * from public.content_reports where id = $1", id))[0];

  beforeAll(async () => {
    pg = await freshDatabase(migrationFiles().filter(take as (f: string) => boolean));
    for (const n of ["olive", "adam", "ada", "tom", "sana", "gus", "stranger", "boss"] as const) who[n] = await makeUser(pg, `${n}@people.example`, n[0].toUpperCase() + n.slice(1));
    await sql("update public.profiles p set approved = true, suspended = false, first_name = initcap(split_part(u.email, '@', 1)) from auth.users u where u.id = p.id");
    await sql("update public.profiles set is_admin = (id = $1)", who.boss);
    ws = (await sql("insert into public.workspaces (name, owner_id) values ('Northwind <Studio>', $1) returning id::text as id", who.olive))[0].id;
    for (const [n, role] of [["olive", "owner"], ["adam", "admin"], ["ada", "member"], ["tom", "member"], ["sana", "member"], ["gus", "guest"]] as const) {
      await sql("delete from public.workspace_members where workspace_id = $1 and user_id = $2", ws, who[n]);
      await sql("insert into public.workspace_members (workspace_id, user_id, email, name, role, status) values ($1, $2, $3, $4, $5, 'active')", ws, who[n], `${n}@people.example`, n, role);
    }
    project = (await sql("insert into public.projects (workspace_id, user_id, name, owner_id) values ($1, $2, 'Shop refit', $2) returning id::text as id", ws, who.olive))[0].id;
  }, 120_000);
  afterAll(async () => { await pg?.close(); });

  describe("blocking", () => {
    it("is for people you work with, in your own name, and nobody else can see it", async () => {
      expect(await refused(as("ada", "insert into public.user_blocks (blocked_id) values ($1)", who.stranger))).toMatch(/row-level security/);
      expect(await refused(as("ada", "insert into public.user_blocks (blocked_id) values ($1)", who.ada))).toMatch(/row-level security|not_yourself/);
      expect(await refused(as("ada", "insert into public.user_blocks (blocker_id, blocked_id) values ($1, $2)", who.sana, who.tom))).toMatch(/permission denied/);
      await as("ada", "insert into public.user_blocks (blocked_id) values ($1)", who.tom);
      expect((await as("ada", "select blocked_id::text as id from public.user_blocks")).map((r) => r.id)).toEqual([who.tom]);
      for (const n of ["tom", "olive", "boss"] as const) expect(await as(n, "select * from public.user_blocks")).toEqual([]);
      expect(await as("tom", "delete from public.user_blocks returning blocked_id")).toEqual([]);
      expect(await refused(as("tom", "select public.has_blocked($1, $2)", who.ada, who.tom))).toMatch(/permission denied/);
    });

    it("stops their comments, mentions and kudos, and only for whoever blocked them", async () => {
      const t = await task("ada", { followers: `{${who.sana}}` });
      const c = await comment("tom", t, "@Ada @Sana look", [who.ada, who.sana]);
      await comment("tom", t, "And another");
      expect(await inbox("ada", t)).toEqual([]);
      expect((await inbox("sana", t)).sort()).toEqual(["comment", "mention"]);
      expect((await as("ada", "select body from public.comments where id = $1", c))[0].body).toBe("@Ada @Sana look");   // (it's there all the same)
      await comment("sana", t, "Mine arrives");
      expect(await inbox("ada", t)).toEqual(["comment"]);
      // kudos
      const done = await task("olive", { status: "done", assignee_id: who.ada, completed_at: new Date().toISOString() });
      await sql("delete from public.activity where user_id = $1", who.ada);
      expect(await refused(as("tom", "select public.give_kudos($1::uuid, '👏', 'Well done', $2::uuid)", done, who.ada))).toBe("it worked");
      expect(await inbox("ada", done)).toEqual([]);
      expect(await refused(as("sana", "select public.give_kudos($1::uuid, '👏', 'Well done', $2::uuid)", done, who.ada))).toBe("it worked");
      expect(await inbox("ada", done)).toEqual(["kudos"]);
    });

    it("lets work through: what they assign to you, and what they ask you to approve", async () => {
      const t = await task("tom");
      await as("tom", "update public.tasks set assignee_id = $1 where id = $2", who.ada, t);
      await as("tom", "select public.request_approval($1::uuid, $2::uuid[])", t, `{${who.ada}}`);
      expect(await inbox("ada", t)).toEqual(expect.arrayContaining(["assigned", "approval"]));
    });

    it("knows whose comment it is when the server writes it (a reply by email, or from Slack), one by one", async () => {
      const t = await task("ada");
      await sql("insert into public.comments (task_id, user_id, author_name, body) values ($1, $2, '', 'by email')", t, who.tom);
      expect(await inbox("ada", t)).toEqual([]);
      await sql("insert into public.comments (task_id, user_id, author_name, body) values ($1, $2, '', 'one'), ($1, $3, '', 'two'), ($1, $2, '', 'three')", t, who.tom, who.sana);
      expect(await inbox("ada", t)).toEqual(["comment"]);
    });

    it("holds for email and push: the row the function writes first isn't written, and what was waiting is taken back", async () => {
      const put = (user: string, actor: string, kind: string, key: string) => sql(
        `insert into public.notify_queue (user_id, channel, kind, event_key, bundle_key, actor_id) values ($1, 'push', $3, $4, 'b', $2) on conflict (user_id, channel, event_key) do nothing returning id`, user, actor, kind, key);
      for (const k of ["comment", "mention", "kudos"]) expect(await put(who.ada, who.tom, k, `x:${k}`)).toEqual([]);
      for (const k of ["assigned", "approval"]) expect(await put(who.ada, who.tom, k, `x:${k}`)).toHaveLength(1);
      expect(await put(who.sana, who.tom, "comment", "x:s")).toHaveLength(1);
      expect(await put(who.ada, who.sana, "comment", "x:from-sana")).toHaveLength(1);
      await as("ada", "insert into public.user_blocks (blocked_id) values ($1)", who.sana);
      expect((await sql("select event_key from public.notify_queue where user_id = $1 order by 1", who.ada)).map((r) => r.event_key)).toEqual(["x:approval", "x:assigned"]);
      await as("ada", "delete from public.user_blocks where blocked_id = $1", who.sana);
    });

    it("takes back what the CRM was still going to send, and what they said before counts as read", async () => {
      await quiet(); await sql("delete from public.crm_notices");
      const t = await task("ada");
      for (const by of ["tom", "sana"] as const) {
        await sql("insert into public.crm_notices (workspace_id, user_id, kind, title, body, actor) values ($1, $2, 'mention', 'x', 'Their words', $3)", ws, who.ada, who[by]);
      }
      await as("ada", "delete from public.user_blocks"); await sql("delete from public.crm_notices"); await quiet();
      for (const by of ["tom", "sana"] as const) {
        await sql("insert into public.crm_notices (workspace_id, user_id, kind, title, body, actor) values ($1, $2, 'mention', 'x', 'Their words', $3)", ws, who.ada, who[by]);
        await comment(by, t, "Before the block");
      }
      expect(await sql("select 1 from public.notify_queue where user_id = $1 and event_key like 'crm:%'", who.ada)).toHaveLength(4);
      await as("ada", "insert into public.user_blocks (blocked_id) values ($1)", who.tom);
      const unread = await sql("select n.actor, n.id from public.crm_notices n where n.user_id = $1 and n.read_at is null", who.ada);
      expect(unread.map((x) => x.actor)).toEqual([who.sana]);
      // (what the sender asks for as it goes: only what's still unread)
      const goes = (await sql("select public.crm_svc_notices_out($1, null, now() - interval '1 day') as j", who.ada))[0].j as Any[];
      expect(goes.map((x) => x.id)).not.toContain((await sql("select id from public.crm_notices where actor = $1", who.tom))[0].id);
      expect(await sql("select detail from public.activity where user_id = $1 and task_id = $2 and read_at is null", who.ada, t)).toEqual([{ detail: "Sana" }]);
    });

    it("holds under a project's updates: a reply there, and being mentioned in one (0054)", async () => {
      if (!(await sql("select to_regclass('public.status_update_comments') as t"))[0].t) return;
      await quiet();
      const up = (await sql("insert into public.status_updates (user_id, author_id, workspace_id, project_id, summary) values ($1, $1, $2, $3, 'Mine') returning id::text as id", who.ada, ws, project))[0].id;
      await quiet();
      const say = (by: keyof typeof who) => as(by, "insert into public.status_update_comments (update_id, workspace_id, user_id, author_name, body, mentions) values ($1, $2, $3, $4, 'Well?', $5::uuid[])", up, ws, who[by], by, `{${who.ada}}`);
      await say("tom"); expect(await sql("select detail from public.activity where user_id = $1", who.ada)).toEqual([]);
      await say("sana"); expect(await sql("select kind from public.activity where user_id = $1", who.ada)).toEqual([{ kind: "update" }]);
    });

    it("holds in the CRM: mentions and replies", async () => {
      await sql("delete from public.crm_notices");
      const say = (by: keyof typeof who, kind: string) => as(by, "select 1 from (select set_config('x.y', '', true)) s").then(() =>
        sql("insert into public.crm_notices (workspace_id, user_id, kind, title, actor) values ($1, $2, $3, 'x', $4) returning id", ws, who.ada, kind, who[by]));
      expect(await say("tom", "mention")).toEqual([]); expect(await say("tom", "reply")).toEqual([]);
      expect(await say("tom", "assigned")).toHaveLength(1); expect(await say("sana", "mention")).toHaveLength(1);
    });

    it("ends when it's taken back", async () => {
      await as("ada", "delete from public.user_blocks where blocked_id = $1", who.tom);
      const t = await task("ada");
      await comment("tom", t, "Hello again");
      expect(await inbox("ada", t)).toEqual(["comment"]);
    });
  });

  describe("reporting", () => {
    beforeAll(async () => { await sql("delete from public.activity"); await sql("delete from public.notify_queue"); });

    it("keeps what a comment said, whose it was and where, whatever happens to it afterwards", async () => {
      const t = await task("ada"), c = await comment("tom", t, "Something nasty");
      const id = await report("ada", "comment", c, { note: "  Not the first time  " });
      await as("tom", "delete from public.comments where id = $1", c);
      expect(await row(id)).toMatchObject({ project_id: project, workspace_id: ws, workspace_name: "Northwind <Studio>", reporter_id: who.ada, subject_type: "comment", subject_user: who.tom, subject_name: "Tom",
        title: "Order the new sign", excerpt: "Something nasty", link: `/?task=${t}`, reason: "rude", note: "Not the first time", only_kanbo: false });
      const [seen] = await as("olive", "select * from public.workspace_reports($1)", ws);
      expect(seen).toMatchObject({ id, excerpt: "Something nasty", reporter_name: "Ada", still_there: false, done_at: null });
    });

    it("tells the owner and admins in the Inbox and by email, and Kanbo's own admins by email, without the words", async () => {
      expect(await sql("select user_id, kind, task_title, detail, task_id from public.activity where kind = 'report' order by user_id")).toEqual(
        [who.olive, who.adam].sort().map((user_id) => ({ user_id, kind: "report", task_title: "A comment", detail: "Rude, hateful or bullying", task_id: null })));
      const all = await sql("select user_id, channel, kind, payload, sent_at from public.notify_queue where event_key like 'report:%'");
      expect(all.map((m) => m.user_id).sort()).toEqual([who.olive, who.adam, who.boss].sort());
      for (const m of all) {
        expect(m).toMatchObject({ channel: "email", kind: "digest", sent_at: null });
        expect(JSON.stringify(m.payload)).not.toMatch(/nasty|Tom|Ada/);
        expect(m.payload.email.html).toContain("Northwind &lt;Studio&gt;"); expect(m.payload.email.html).not.toContain("<Studio>");
        expect(m.payload.email.subject).toContain("Northwind <Studio>");
      }
      expect(all.find((m) => m.user_id === who.olive)!.payload.email.text).toContain(`https://www.kanbo.co.uk/today?settings=reports&ws=${ws}`);
      expect(all.find((m) => m.user_id === who.boss)!.payload.email.text).toContain("https://www.kanbo.co.uk/admin#reports");
      expect((await mails("boss"))[0]).toContain("The workspace's admins have it too.");
    });

    it("never tells the person it's about, admin or not, nor shows it to them", async () => {
      await sql("delete from public.activity"); await sql("delete from public.notify_queue");
      const t = await task("ada"), c = await comment("adam", t, "An admin's own words"), { id, team } = await sent("ada", "comment", c);
      expect(team).toBe(1);
      expect((await sql("select user_id from public.activity where kind = 'report'")).map((r) => r.user_id)).toEqual([who.olive]);
      expect((await sql("select user_id from public.notify_queue")).map((r) => r.user_id)).not.toContain(who.adam);
      expect((await as("adam", "select id from public.workspace_reports($1)", ws)).map((r) => r.id)).not.toContain(id);
      expect((await as("olive", "select id from public.workspace_reports($1)", ws)).map((r) => r.id)).toContain(id);
      expect(await refused(as("adam", "select public.workspace_report_done($1)", id))).toMatch(/not found/);
    });

    it("can go to Kanbo only", async () => {
      await quiet();
      const { id, team } = await sent("ada", "person", who.olive, { only: true, reason: "threat" });
      expect(team).toBe(0); expect((await mails("boss"))[0]).toContain("Sent to Kanbo only");
      expect(await row(id)).toMatchObject({ subject_type: "person", subject_user: who.olive, subject_name: "Olive", only_kanbo: true, workspace_id: ws });
      expect(await sql("select 1 from public.activity")).toEqual([]);
      expect((await sql("select user_id from public.notify_queue")).map((r) => r.user_id)).toEqual([who.boss]);
      for (const n of ["olive", "adam"] as const) expect((await as(n, "select id from public.workspace_reports($1)", ws)).map((r) => r.id)).not.toContain(id);
      const all = (await as("boss", "select public.admin_reports() as j"))[0].j as Any[];
      expect(all.find((r) => r.id === id)).toMatchObject({ reason: "threat", only_kanbo: true, reporter_email: "ada@people.example", subject_email: "olive@people.example" });
    });

    it("says who has it, and never more than is so: about the only person who runs a workspace, by them, and for AI's words", async () => {
      const solo = (await sql("insert into public.workspaces (name, owner_id) values ('Solo', $1) returning id::text as id", who.olive))[0].id;
      await sql("delete from public.workspace_members where workspace_id = $1", solo);
      for (const [n, role] of [["olive", "owner"], ["ada", "member"]] as const) await sql("insert into public.workspace_members (workspace_id, user_id, email, name, role, status) values ($1, $2, $3, $4, $5, 'active')", solo, who[n], `${n}@people.example`, n, role);
      const theirs = await task("olive", { workspace_id: solo, project_id: "", title: "The owner's" }), hers = await task("ada", { workspace_id: solo, project_id: "", title: "Ada's" });
      await quiet(); expect((await sent("ada", "task", theirs, { ws: solo })).team).toBe(0);
      expect(await mails("olive")).toEqual([]); expect(await mails("boss")).toEqual([expect.stringContaining("Nobody else has it: it's about the only person who runs the workspace.")]);
      await quiet(); expect((await sent("olive", "task", hers, { ws: solo })).team).toBe(0);
      expect((await mails("boss"))[0]).toContain("It comes from the person who runs the workspace.");
      await quiet(); expect((await sent("ada", "ai_answer", null, { ws: null, text: "The moon is a cheese" })).team).toBe(0);
      expect((await mails("boss"))[0]).toContain("Only Kanbo has it."); expect((await mails("boss"))[0]).not.toMatch(/admins/);
      await sql("delete from public.workspaces where id = $1", solo);
    });

    it("about somebody who looks after Kanbo itself: it goes to the other one, and only reaches them if there's no other", async () => {
      await sql("insert into public.workspace_members (workspace_id, user_id, email, name, role, status) values ($1, $2, 'boss@people.example', 'boss', 'member', 'active') on conflict do nothing", ws, who.boss);
      const t = await task("ada"), reaches = async (by: keyof typeof who, about: keyof typeof who) => (await as(by, "select public.report_reaches($1) as r", who[about]))[0].r;
      expect(await reaches("ada", "boss")).toBe(true); expect(await reaches("ada", "tom")).toBe(false); expect(await reaches("stranger", "boss")).toBe(false);
      await quiet(); const alone = await report("ada", "comment", await comment("boss", t, "Said by boss"), { only: true });
      expect(await mails("boss")).toHaveLength(1);
      const list = async (n: keyof typeof who) => ((await as(n, "select public.admin_reports() as j"))[0].j as Any[]).map((x) => x.id);
      expect(await list("boss")).toContain(alone);
      await sql("update public.profiles set is_admin = true where id = $1", who.sana);
      expect(await reaches("ada", "boss")).toBe(false);
      await quiet(); const id = await report("ada", "comment", await comment("boss", t, "Said again"), { only: true });
      expect(await mails("boss")).toEqual([]); expect(await mails("sana")).toHaveLength(1);
      expect(await list("boss")).not.toContain(id); expect(await list("sana")).toContain(id);
      expect(await refused(as("boss", "select public.admin_report_done($1)", id))).toMatch(/not found/);
      await sql("update public.profiles set is_admin = false where id = $1", who.sana);
      await sql("delete from public.workspace_members where workspace_id = $1 and user_id = $2", ws, who.boss);
    });

    it("takes a task, a file, a note and a comment in the CRM, an AI answer and anything else", async () => {
      const t = await task("tom", { title: "A title", description: "Words" });
      expect(await row(await report("ada", "task", t))).toMatchObject({ excerpt: "A title\n\nWords", subject_user: who.tom, title: "A title" });
      const f = (await as("tom", "insert into public.attachments (task_id, user_id, name, size, mime, path) values ($1, $2, 'photo.png', 1, 'image/png', $3) returning id::text as id", t, who.tom, `${who.tom}/${t}/photo.png`))[0].id;
      expect(await row(await report("ada", "file", f, { reason: "sexual" }))).toMatchObject({ excerpt: "photo.png", subject_user: who.tom });
      // a project, its documents and its updates (0054's comments on them too, where that's in)
      expect(await row(await report("ada", "project", project, { reason: "sexual" }))).toMatchObject({ excerpt: "Shop refit", subject_user: who.olive, title: "Shop refit", link: `/p/${project}` });
      const doc = (await sql("insert into public.project_docs (project_id, workspace_id, title, body, created_by) values ($1, $2, 'Plan', $3::jsonb, $4) returning id::text as id",
        project, ws, JSON.stringify([{ id: "a", type: "p", text: [{ t: "Words in a document" }] }]), who.tom))[0].id;
      expect(await row(await report("ada", "doc", doc))).toMatchObject({ title: "Plan", subject_user: who.tom, link: `/p/${project}/docs/${doc}`, workspace_id: ws });
      expect((await row(await report("ada", "doc", doc))).excerpt).toMatch(/^Plan/);
      const up = (await sql("insert into public.status_updates (user_id, workspace_id, project_id, summary) values ($1, $2, $3, 'How it went') returning id::text as id", who.tom, ws, project))[0].id;
      expect(await row(await report("ada", "update", up))).toMatchObject({ excerpt: "How it went", title: "Shop refit", subject_user: who.tom, link: `/p/${project}/updates` });
      if ((await sql("select to_regclass('public.status_update_comments') as t"))[0].t) {
        const uc = (await sql("insert into public.status_update_comments (update_id, workspace_id, user_id, author_name, body) values ($1, $2, $3, 'Tom', 'Under an update') returning id::text as id", up, ws, who.tom))[0].id;
        expect(await row(await report("ada", "update_comment", uc))).toMatchObject({ excerpt: "Under an update", title: "Shop refit", subject_user: who.tom });
      } else expect(await refused(report("ada", "update_comment", up))).toMatch(/not found/);
      for (const [type, id] of [["project", project], ["doc", doc], ["update", up]]) expect(await refused(as("stranger", "select public.report_content($1, $2::uuid, 'rude')", type, id))).toMatch(/not found/);
      await as("olive", "select public.crm_start($1)", ws);
      const obj = (await sql("select id from public.crm_objects where workspace_id = $1 order by created_at limit 1", ws))[0]?.id;
      expect(obj).toBeTruthy();
      {
        const rec = (await sql("insert into public.crm_records (workspace_id, object_id, name) values ($1, $2, 'Harbour & Vale') returning id::text as id", ws, obj))[0].id;
        expect(await row(await report("ada", "crm_record", rec))).toMatchObject({ excerpt: "Harbour & Vale", title: "Harbour & Vale" });
        const cc = (await sql("insert into public.crm_comments (workspace_id, record_id, body, created_by) values ($1, $2, 'In the CRM', $3) returning id::text as id", ws, rec, who.tom))[0].id;
        expect(await row(await report("ada", "crm_comment", cc))).toMatchObject({ excerpt: "In the CRM", title: "Harbour & Vale", subject_user: who.tom });
        const n = (await sql("insert into public.crm_notes (workspace_id, record_id, title, text, created_by) values ($1, $2, 'Call', 'What was said', $3) returning id::text as id", ws, rec, who.tom))[0].id;
        expect(await row(await report("ada", "crm_note", n, { reason: "private" }))).toMatchObject({ excerpt: "Call\n\nWhat was said", link: `/crm/notes/${n}` });
        const cf = (await sql("insert into public.crm_files (workspace_id, record_id, name, url, created_by) values ($1, $2, 'Price list', 'https://people.example/list', $3) returning id::text as id", ws, rec, who.tom))[0].id;
        const about = await report("ada", "crm_file", cf);
        expect(await row(about)).toMatchObject({ excerpt: "Price list\nhttps://people.example/list", title: "Harbour & Vale", subject_user: who.tom });
        expect((await row(about)).link).toMatch(new RegExp(`^/crm/o/.+/${rec}/files$`));
        for (const type of ["crm_comment", "crm_file"]) expect(await refused(report("gus", type, type === "crm_file" ? cf : cc))).toMatch(/not found/);      // a guest isn't in the CRM
        const there = async () => (await as("olive", "select still_there from public.workspace_reports($1) where id = $2", ws, about))[0].still_there;
        expect(await there()).toBe(true);
        await sql("delete from public.crm_files where id = $1", cf);
        expect(await there()).toBe(false);
      }
      expect(await row(await report("ada", "ai_answer", null, { reason: "wrong", text: "The moon is a cheese" }))).toMatchObject({ excerpt: "The moon is a cheese", subject_user: null, workspace_id: ws });
      expect(await refused(report("ada", "other", null))).toMatch(/say what it is/);
      expect(await row(await report("ada", "other", null, { note: "A project's name" }))).toMatchObject({ note: "A project's name" });
    });

    it("is only for what you can see, and never for your own words", async () => {
      const t = await task("ada"), c = await comment("ada", t, "Mine");
      expect(await refused(report("ada", "comment", c))).toMatch(/your own/);
      expect(await refused(report("ada", "person", who.ada))).toMatch(/not found/);
      for (const [type, id] of [["comment", c], ["task", t], ["person", who.ada]]) expect(await refused(as("stranger", "select public.report_content($1, $2::uuid, 'rude')", type, id))).toMatch(/not found/);
      expect(await refused(as("stranger", "select public.report_content('other', null, 'rude', 'x', false, $1::uuid)", ws))).toMatch(/not found/);
      expect(await refused(report("ada", "planet", c))).toMatch(/unknown kind/);
      expect(await refused(report("sana", "comment", c, { reason: "because" }))).toMatch(/content_reports_shape/);
      await sql("update public.profiles set suspended = true where id = $1", who.sana);
      expect(await refused(report("sana", "comment", c))).toMatch(/not authorized/);
      await sql("update public.profiles set suspended = false where id = $1", who.sana);
      const none = await pg.transaction(async (x) => { await x.query("select set_config('role', 'anon', true)"); return refused(x.query("select public.report_content('other', null, 'rude', 'x')")); });
      expect(none).toMatch(/permission denied/);
    });

    it("pressed twice it's one report; anything new about it is a report of its own, for the people it was sent to", async () => {
      const t = await task("ada"), c = await comment("tom", t, "Again"); await quiet();
      const seen = async (n: "olive" | "adam", w = ws) => (await as(n, "select id, note, reason, excerpt from public.workspace_reports($1)", w));
      const first = await report("sana", "comment", c, { note: "Once" });
      expect(await report("sana", "comment", c, { note: "Once" })).toBe(first); expect(await report("sana", "comment", c)).toBe(first);
      expect(await mails("olive")).toHaveLength(1);
      // a note for Kanbo's eyes only is never shown to the workspace's admins, in either order
      const secret = await report("sana", "comment", c, { only: true, note: "Olive told him to. Please don't let her know" });
      expect(secret).not.toBe(first); expect(JSON.stringify(await seen("olive"))).not.toMatch(/Please don't/);
      expect((await seen("olive")).find((x) => x.id === first)!.note).toBe("Once");
      const other = await comment("tom", t, "The other way round"), kept = await report("sana", "comment", other, { only: true, note: "Private" }); await quiet();
      const { id: open, team } = await sent("sana", "comment", other, { reason: "threat" });
      expect(open).not.toBe(kept); expect(team).toBe(2); expect(await mails("olive")).toHaveLength(1); expect(await inbox("olive")).toEqual(["report"]);
      expect((await seen("olive")).find((x) => x.id === open)!.note).toBeNull(); expect(JSON.stringify(await seen("olive"))).not.toMatch(/Private/);
      // it says something else by now
      await as("tom", "update public.comments set body = 'I know where you live' where id = $1", c);
      expect((await row(await report("sana", "comment", c, { note: "Once" }))).excerpt).toBe("I know where you live"); expect((await row(first)).excerpt).toBe("Again");
      // the same person, from another workspace: its own admins hear of it, and nobody else's
      const bakery = (await sql("insert into public.workspaces (name, owner_id) values ('Bakery', $1) returning id::text as id", who.gus))[0].id;
      await sql("delete from public.workspace_members where workspace_id = $1", bakery);
      for (const [n, role] of [["gus", "owner"], ["ada", "member"], ["tom", "member"]] as const) await sql("insert into public.workspace_members (workspace_id, user_id, email, name, role, status) values ($1, $2, $3, $4, $5, 'active')", bakery, who[n], `${n}@people.example`, n, role);
      const here = await report("ada", "person", who.tom, { note: "Here" }), there = await report("ada", "person", who.tom, { note: "Steals from the till", ws: bakery });
      expect(there).not.toBe(here); expect(JSON.stringify(await seen("olive"))).not.toMatch(/till/);
      expect((await as("gus", "select note from public.workspace_reports($1)", bakery))).toEqual([{ note: "Steals from the till" }]);
      await sql("delete from public.workspaces where id = $1", bakery);
    });

    it("thirty a day are enough; nobody gets thirty emails for it, and nobody's own ten keep a real one quiet", async () => {
      await sql("delete from public.content_reports where reporter_id = $1", who.gus); await quiet();
      let last = "";
      for (let i = 0; i < 31 && !last; i++) { const r = await refused(report("gus", "other", null, { note: `n${i}` })); if (r !== "it worked") last = r; }
      expect(last).toMatch(/too many reports/);
      expect((await sql("select count(*)::int as n from public.content_reports where reporter_id = $1", who.gus))[0].n).toBe(30);
      const got = await sql("select event_key, title, deliver_after > now() + interval '50 minutes' as later from public.notify_queue where user_id = $1 order by id", who.boss);
      expect(got).toHaveLength(11); expect(got[10]).toMatchObject({ title: "More reports are waiting", later: true }); expect(got.slice(0, 10).every((x) => !x.later)).toBe(true);
      const c = await comment("tom", await task("ada"), "Watch out"); await report("ada", "comment", c, { reason: "threat", only: true });
      expect((await mails("boss")).filter((m) => /A threat, or someone could get hurt/.test(m))).toHaveLength(1);        // (a threat always goes)
    });

    it("in a project an admin may not open: what was sent to them, but no way there (0058)", async () => {
      if (!(await sql("select to_regprocedure('public.pa_on(uuid)') as f"))[0].f) return;
      const c = await comment("tom", await task("ada"), "Secret salary words"), id = await report("ada", "comment", c, { reason: "private", note: "Look at this" });
      const mine = async () => (await as("adam", "select * from public.workspace_reports($1) where id = $2", ws, id))[0];
      expect(await mine()).toMatchObject({ shut: false, excerpt: "Secret salary words", link: expect.stringMatching(/task=/) });
      const was = (await sql("select pg_get_functiondef('public.can_see_project(uuid)'::regprocedure) as f"))[0].f;
      await pg.exec("create or replace function public.can_see_project(p_project uuid) returns boolean language sql security definer stable set search_path = public as $b$ select false $b$");
      expect(await mine()).toMatchObject({ shut: true, link: null, excerpt: "Secret salary words", reason: "private", note: "Look at this", subject_name: "Tom" });
      await pg.exec(was); expect(await mine()).toMatchObject({ shut: false });
    });

    it("is read and dealt with by whoever it's for, and nobody can go round the functions", async () => {
      const t = await task("ada"), c = await comment("tom", t, "To deal with"), id = await report("ada", "comment", c);
      for (const n of ["ada", "tom", "gus", "stranger"] as const) {
        expect(await refused(as(n, "select * from public.workspace_reports($1)", ws))).toMatch(/not authorized/);
        expect(await refused(as(n, "select public.workspace_report_done($1)", id))).toMatch(/not found/);
      }
      for (const n of ["olive", "ada"] as const) {
        expect(await refused(as(n, "select public.admin_reports()"))).toMatch(/not authorized/);
        expect(await refused(as(n, "select public.admin_report_done($1)", id))).toMatch(/not authorized/);
        expect(await refused(as(n, "select * from public.content_reports"))).toMatch(/permission denied/);
      }
      await as("adam", "select public.workspace_report_done($1)", id);
      const [r] = await as("olive", "select * from public.workspace_reports($1) where id = $2", ws, id);
      expect(r).toMatchObject({ done_by: "Adam", still_there: true }); expect(r.done_at).toBeTruthy();
      expect((await row(id)).kanbo_done_at).toBeNull();          // (Kanbo still looks for itself)
      await as("boss", "select public.admin_report_done($1)", id);
      expect((await row(id)).kanbo_done_by).toBe(who.boss);
      await as("adam", "select public.workspace_report_done($1, false)", id);
      expect((await row(id)).team_done_at).toBeNull();
    });

    it("outlives the reporter's account", async () => {
      const gone = await makeUser(pg, "gone@people.example", "Gone"), t = await task("ada");
      await sql("update public.profiles set approved = true where id = $1", gone);
      await sql("insert into public.workspace_members (workspace_id, user_id, email, name, role, status) values ($1, $2, 'gone@people.example', 'Gone', 'member', 'active')", ws, gone);
      const id = (await asPerson<Any>(pg, gone, "select public.report_content('task', $1::uuid, 'spam') ->> 'id' as id", [t]))[0].id;
      await sql("delete from auth.users where id = $1", gone);
      expect(await row(id)).toMatchObject({ reporter_id: null, reason: "spam" });
    });
  });

  describe("what an owner or an admin can take away", () => {
    const history = async () => (await sql("select actor_name, action, target_title, detail from public.audit_events where action in ('comment.removed', 'file.removed') order by created_at"));

    it("somebody else's comment or file on a task of theirs; a member or a guest can't", async () => {
      const t = await task("ada"), c = await comment("tom", t, "Out"), mine = await comment("tom", t, "My own to take back");
      const f = (await as("tom", "insert into public.attachments (task_id, user_id, name, size, mime, path) values ($1, $2, 'x.png', 1, 'image/png', $3) returning id::text as id", t, who.tom, `${who.tom}/${t}/x.png`))[0].id;
      for (const n of ["sana", "gus", "stranger", "ada"] as const) {
        expect(await as(n, "delete from public.comments where id = $1 returning id", c)).toEqual([]);
        expect(await as(n, "delete from public.attachments where id = $1 returning id", f)).toEqual([]);
      }
      expect(await as("tom", "delete from public.comments where id = $1 returning id", mine)).toHaveLength(1);
      expect(await history()).toEqual([]);
      expect(await as("adam", "delete from public.comments where id = $1 returning id", c)).toHaveLength(1);
      expect(await as("olive", "delete from public.attachments where id = $1 returning id", f)).toHaveLength(1);
      expect(await history()).toEqual([
        { actor_name: "Adam", action: "comment.removed", target_title: "Order the new sign", detail: { whose: "Tom" } },
        { actor_name: "Olive", action: "file.removed", target_title: "Order the new sign", detail: { whose: "Tom" } }]);
    });

    it("a file that came with an email from outside was never a teammate's (0060)", async () => {
      if (!(await sql("select to_regclass('public.task_emails') as t"))[0].t) return;
      const t = await task("ada"), before = (await history()).length;
      const f = (await sql("insert into public.attachments (task_id, user_id, name, size, mime, path) values ($1, $2, 'invoice.pdf', 1, 'application/pdf', $3) returning id::text as id", t, who.tom, `${who.tom}/${t}/invoice.pdf`))[0].id;
      const columns = (await sql("select column_name as c, is_nullable, column_default, data_type, udt_name from information_schema.columns where table_schema = 'public' and table_name = 'task_emails'"));
      expect(columns.some((x) => x.c === "attachment_ids")).toBe(true);
      await pg.exec("set session_replication_role = replica");
      const need = columns.filter((x) => x.is_nullable === "NO" && x.column_default === null && !["task_id", "attachment_ids"].includes(x.c));
      const value = (x: Any) => (x.udt_name === "uuid" ? "gen_random_uuid()" : /timestamp/.test(x.data_type) ? "now()" : x.udt_name === "bool" ? "false" : /int|numeric/.test(x.udt_name) ? "0" : x.c === "kind" ? "'inbound'" : x.c === "status" ? "'shown'" : x.udt_name.startsWith("_") ? "'{}'" : x.udt_name === "jsonb" ? "'{}'::jsonb" : "'x'");
      const put = await refused(sql(`insert into public.task_emails (task_id, attachment_ids${need.map((x) => `, ${x.c}`).join("")}) values ($1, array[$2::uuid]${need.map((x) => `, ${value(x)}`).join("")})`, t, f));
      await pg.exec("set session_replication_role = origin");
      expect(put).toBe("it worked");
      expect(await as("adam", "delete from public.attachments where id = $1 returning id", f)).toHaveLength(1);
      expect((await history()).length).toBe(before);
    });

    it("not in somebody's own space, and a deleted task doesn't fill the history with its comments", async () => {
      const own = (await sql("insert into public.tasks (user_id, title, status, priority, project_id, assignee_id) values ($1, 'Private', 'todo', 'medium', '', $2) returning id::text as id", who.ada, who.ada))[0].id;
      const c = await comment("ada", own, "Mine alone");
      for (const n of ["olive", "adam", "boss"] as const) expect(await as(n, "delete from public.comments where id = $1 returning id", c)).toEqual([]);
      const t = await task("ada"); await comment("tom", t, "Goes along"); const before = (await history()).length;
      await as("olive", "delete from public.tasks where id = $1", t);
      expect((await history()).length).toBe(before);
    });
  });

  it("keeps when someone agreed, only through the function that dates it, and shows it to nobody else", async () => {
    const mine = async (n: keyof typeof who = "ada") => as(n, "select what, version, agreed_at from public.user_agreements where user_id = $1 order by what desc", who.ada);
    for (const q of ["insert into public.user_agreements (user_id, what, version) values ($1, 'terms', '2020-01-01')", "update public.user_agreements set version = '2020-01-01' where user_id = $1", "delete from public.user_agreements where user_id = $1"])
      expect(await refused(as("ada", q, who.ada))).toMatch(/permission denied/);
    expect(await mine()).toEqual([]);
    await as("ada", "select public.agree_to('terms', '2026-12-31')");
    const agreed = await mine(); expect(agreed).toMatchObject([{ what: "terms", version: "2026-12-31" }]); expect(agreed[0].agreed_at).toBeTruthy();
    await as("ada", "select public.agree_to('terms', '2026-12-31')"); expect(await mine()).toEqual(agreed);                         // (the first time counts)
    await as("ada", "select public.agree_to('ai', '2026-12-31')"); expect(await mine()).toHaveLength(2);
    for (const n of ["tom", "olive", "boss"] as const) expect(await mine(n)).toEqual([]);
    await as("ada", "select public.agree_to('ai', null)"); expect(await mine()).toEqual(agreed);
    for (const bad of ["'terms', null", "'cookies', '2026-12-31'", "'terms', 'yes'", "null, '2026-12-31'"]) expect(await refused(as("ada", `select public.agree_to(${bad})`))).toMatch(/unknown/);
  });

  it("its own check says yes to everything; it can run twice, be undone, and run again", async () => {
    const file = readFileSync(new URL(`../../migrations/${FILE}`, import.meta.url), "utf8"), check = file.slice(file.indexOf("-- VERIFY")).split("\n").slice(1).map((l) => l.replace(/^--\s?/, "")).join("\n");
    const all = async () => Object.entries((await sql(check))[0]).filter(([, v]) => v !== true);
    expect(await all()).toEqual([]);
    const n = (await sql("select count(*)::int as n from public.content_reports"))[0].n;
    await applyFile(pg, FILE); expect(await all()).toEqual([]);
    expect((await sql("select count(*)::int as n from public.content_reports"))[0].n).toBe(n);
    await pg.exec(readFileSync(UNDO, "utf8"));
    expect((await sql("select to_regclass('public.content_reports') as a, to_regclass('public.user_blocks') as b, to_regclass('public.user_agreements') as c"))[0]).toEqual({ a: null, b: null, c: null });
    expect(await sql("select p.proname from pg_proc p where p.pronamespace = 'public'::regnamespace and (p.proname like 'rb\\_%' or p.proname in ('has_blocked', 'report_content', 'report_reaches', 'agree_to'))")).toEqual([]);
    const t = await task("ada"); await comment("tom", t, "As before"); expect(await inbox("ada", t)).toEqual(["comment"]);
    // the owner's paste, run as one like the dashboard does: its last answer is the row they look at
    const paste = readFileSync(new URL("../../deploy/0064-0064_one_paste.sql", import.meta.url), "utf8");
    const answers = ((await (pg as Any).exec(`begin;\n${paste}\ncommit;`)) as { rows: Any[] }[]).filter((r) => r.rows.length);
    expect(answers[answers.length - 1].rows).toEqual([{ "0064": true, "not true": "none" }]);
    expect(await all()).toEqual([]);
  });
});
