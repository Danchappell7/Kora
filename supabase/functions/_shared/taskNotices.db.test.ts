// @vitest-environment node
// Somebody comments on a task: where the email and the notice about it open, on the real database files (only the sending is a stand-in).
// Skipped where PGlite isn't installed (supabase/tests/pglite/README.md).
import { existsSync } from "node:fs";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { asPerson, freshDatabase, makeUser, migrationFiles, pglitePath, type Pg } from "../../tests/pglite/harness.ts";
import { client } from "./crm/serverTestkit.ts";
import { drainQueue, supabaseDrainDeps, type ServiceDb } from "./notifyQueue.ts";
import type { Composed } from "./notifyCompose.ts";
import { sendTaskNotice } from "./taskNotices.ts";

// deno-lint-ignore no-explicit-any
type Any = any;
const APP = "https://www.kanbo.test";

describe.skipIf(!existsSync(pglitePath())).each([["on what the live database has", (f: string) => f.slice(0, 4) <= "0050" || /^006[125]/.test(f)], ["with every update in it", () => true]] as [string, (f: string) => boolean][])("a notice about a comment, %s", (_name, take) => {
  let pg: Pg, db: Any, ws = "", ada = "", tom = "", task = "";
  const sql = async (q: string, ...p: unknown[]) => (await pg.query<Any>(q, p)).rows;
  const mails: { to: string; html: string }[] = [];
  const env = { resendKey: "a key", from: "Kanbo <hello@kanbo.test>", appUrl: APP, senders: null };
  /** Tom writes on Ada's task, as the website does it: the comment first, then the notice. */
  const says = async (body: string, mentions: string[] = []) => {
    const [c] = await asPerson<{ id: string }>(pg, tom, "insert into public.comments (task_id, user_id, author_name, body, mentions) values ($1, $2, 'Tom', $3, $4::uuid[]) returning id::text as id", [task, tom, body, mentions]);
    return { id: c.id, told: await sendTaskNotice(db, env, { actorId: tom, actorName: "Tom", ev: mentions.length ? "mention" : "comment", taskId: task }) };
  };

  beforeAll(async () => {
    pg = await freshDatabase(migrationFiles().filter(take));
    ada = await makeUser(pg, "ada@people.example", "Ada"); tom = await makeUser(pg, "tom@people.example", "Tom");
    db = { ...client(pg, null), auth: { admin: { getUserById: async (id: string) => ({ data: { user: { id, email: id === ada ? "ada@people.example" : "tom@people.example" } } }) } } };
    ws = (await sql("insert into public.workspaces (name, owner_id) values ('Northwind Studio', $1) returning id::text as id", ada))[0].id;
    for (const [who, role] of [[ada, "owner"], [tom, "member"]]) {
      await sql("delete from public.workspace_members where workspace_id = $1 and user_id = $2", ws, who);
      await sql("insert into public.workspace_members (workspace_id, user_id, email, name, role, status) values ($1, $2, $3, 'x', $4, 'active')", ws, who, `${role}@people.example`, role);
    }
    await sql("update public.profiles set approved = true, notify_prefs = '{\"timezone\":\"UTC\"}'::jsonb");
  }, 120_000);
  beforeEach(async () => {
    mails.length = 0;
    vi.stubGlobal("fetch", async (_url: string, o: { body: string }) => { const m = JSON.parse(o.body); mails.push({ to: String(m.to), html: m.html }); return new Response("{}", { status: 200 }); });
    for (const t of ["notify_queue", "activity", "comments", "tasks", "rate_limits"]) await sql(`delete from public.${t}`);
    task = (await sql("insert into public.tasks (user_id, title, workspace_id, assignee_id, status, priority, project_id) values ($1::uuid, 'Order the new sign', $2::uuid, $3, 'todo', 'medium', '') returning id::text as id", ada, ws, ada))[0].id;
  });
  afterEach(() => { vi.unstubAllGlobals(); });
  afterAll(async () => { await pg?.close(); });

  it("the email's link opens the task at that comment; several that had to wait go as one, which opens at the one that names her", async () => {
    const one = await says("Which size do we need?");
    expect(one.told).toEqual({ told: true }); expect(mails).toHaveLength(1); expect(mails[0].to).toBe("ada@people.example");
    expect(mails[0].html).toContain(`href="${APP}/?task=${task}&amp;comment=${one.id}"`);
    const two = await says("And which colour?"), three = await says("Ada, can you say?", [ada]);
    expect(two.id).not.toBe(three.id); expect(mails).toHaveLength(1);           // (they wait, to go together)
    await sql("update public.notify_queue set deliver_after = now() - interval '1 second' where sent_at is null");
    const sent: Composed[] = [];
    await drainQueue({ ...supabaseDrainDeps(db as ServiceDb, { senders: null, appUrl: APP }), send: async (_to, _channel, msg) => { sent.push(msg); return "sent"; } });
    expect(sent.map((m) => /comment=([\w-]+)/.exec(m.email?.html ?? "")?.[1])).toEqual([three.id]);   // (one email, at the comment that names her)
  });
  it("the Inbox's line about it has the very time of the comment, to the microsecond: that's how the app finds it", async () => {
    await says("Which size do we need?"); await says("Ada, can you say?", [ada]);
    const rows = await sql("select a.kind, a.created_at::text as at, c.id is not null as same from public.activity a left join public.comments c on c.task_id = a.task_id and c.created_at = a.created_at where a.user_id = $1 order by a.created_at", ada);
    expect(rows.map((r) => [r.kind, r.same])).toEqual([["comment", true], ["mention", true]]);
  });
  it("one about the task itself opens the task", async () => {
    await sql("update public.tasks set assignee_id = $2 where id = $1", task, tom);
    await sendTaskNotice(db, env, { actorId: tom, actorName: "Tom", ev: "assigned", taskId: task, recipientIds: [ada] });
    expect(mails.map((m) => /href="([^"]+)"/.exec(m.html)?.[1])).toEqual([`${APP}/?task=${task}`]);
  });
});
