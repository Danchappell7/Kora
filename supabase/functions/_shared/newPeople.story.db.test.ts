// @vitest-environment node
// With the switch off, 0068 (new people) changes nothing for anybody the admin knows, invites or refuses: one long story is
// told on a database with it and on one without, and every answer, every refusal and every row is the same. What 0068 does
// change with the switch off is a list of its own: what somebody writes who waits or is suspended.
import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { applyFile, asPerson, freshDatabase, makeUser, migrationFiles, pglitePath, type Pg } from "../../tests/pglite/harness.ts";

const FILE = "0068_new_people.sql";
const step30 = (f: string) => f.slice(0, 4) <= "0050" || /^006[1245678]/.test(f);
// deno-lint-ignore no-explicit-any
type Any = any;
const TABLES = ["profiles", "workspaces", "workspace_members", "access_requests", "approved_domains", "projects", "tasks", "comments", "attachments", "activity", "task_events", "saved_searches", "sessions", "notify_queue", "admin_audit",
  "user_agreements", "user_blocks", "invite_claims", "content_reports", "goals", "crm_records", "subtasks"];

async function story(pg: Pg) {
  const said: string[] = [], seen = new Map<string, string>();
  /** the same words on both: ids by the order they turned up in, and no times */
  const plain = (x: unknown) => JSON.stringify(x ?? null).replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (id) => { if (!seen.has(id)) seen.set(id, `#${seen.size}`); return seen.get(id)!; })
    .replace(/\d{4}-\d\d-\d\dT[\d:.]+Z?(\+00:00)?/g, "then").replace(/"(position|seq|id)":[\d.]+/g, '"$1":0');
  const note = async (what: string, go: () => Promise<unknown>) => { try { const r = await go(); said.push(`${what}: ${plain(Array.isArray(r) ? r : r ?? "")}`); return r as Any; } catch (e) { said.push(`${what}: NO ${plain(String((e as Error).message))}`); return null; } };
  const sql = async (q: string, ...p: unknown[]) => (await pg.query<Any>(q, p)).rows;
  const as = (id: string, q: string, ...p: unknown[]) => asPerson<Any>(pg, id, q, p);
  const comes = async (email: string) => { const id = await makeUser(pg, email, email.split(/[@+]/)[0]); await sql("update auth.users set email_confirmed_at = now() where id = $1", id); plain(id); return id; };
  const inNow = (who: Record<string, string>) => note("who is in", () => sql("select p.email, p.approved, p.suspended from public.profiles p where p.id = any ($1::uuid[]) order by p.email", Object.values(who)));
  const invite = (by: string, w: string, email: string, role = "member") => note(`invite ${email}`, () => as(by, "select id, status, role from public.invite_member($1::uuid, $2, 'Somebody', $3)", w, email, role)).then((r) => r?.[0]?.id as string);

  const boss = await comes("boss@people.example"), olive = await comes("olive@people.example"), p: Record<string, string> = { boss, olive };
  await sql("update public.profiles set approved = true, is_admin = (id = $1)", boss);
  const ws = (await note("a workspace", () => as(olive, "insert into public.workspaces (name, owner_id) values ('Northwind Studio', $1) returning id", olive)))[0].id;
  await note("her place in it", () => as(olive, "insert into public.workspace_members (workspace_id, user_id, email, name, role, status) values ($1, $2, 'olive@people.example', 'Olive', 'owner', 'active') returning role, status", ws, olive));
  // a stranger waits, asks, is approved; another is declined, asks again and is let in after all
  for (const n of ["ada", "ben", "cat"]) p[n] = await comes(`${n}@people.example`);
  await inNow(p);
  for (const n of ["ada", "ben", "cat"]) await note(`${n} asks`, () => as(p[n], "insert into public.access_requests (name, email) values ($1, $2)", n, `${n}@people.example`));
  await note("approve ada", async () => as(boss, "select public.approve_access_request($1::uuid)", (await sql("select id from public.access_requests where email = 'ada@people.example'"))[0].id));
  await note("decline ben", () => as(boss, "update public.access_requests set status = 'declined' where email = 'ben@people.example' returning status"));
  await note("approve cat from Accounts", () => as(boss, "select public.admin_set_approved($1, true)", p.cat));
  await inNow(p);
  await note("approve ben after all", () => as(boss, "select public.admin_set_approved($1, true)", p.ben));
  // approved beforehand, by address and by domain
  await note("a request approved early", () => sql("insert into public.access_requests (name, email, status) values ('Dee', 'dee@people.example', 'approved')"));
  await note("a domain", () => as(boss, "insert into public.approved_domains (domain) values ('firm.example') returning domain"));
  p.dee = await comes("dee@people.example"); p.eli = await comes("eli@firm.example"); await inNow(p);
  // invitations: a member, a guest, an admin, with a plus; to somebody here already; asked for twice; taken back
  for (const [n, r] of [["fay", "member"], ["gus", "guest"], ["hal+work", "admin"], ["ada", "member"]]) await invite(olive, ws, `${n}@people.example`, r);
  await invite(olive, ws, "fay@people.example", "admin");
  const gone = await invite(olive, ws, "ivy@people.example");
  await note("taken back", () => as(olive, "delete from public.workspace_members where id = $1 returning email", gone));
  for (const n of ["fay", "gus", "hal+work", "ivy"]) { p[n] = await comes(`${n}@people.example`); await note(`${n} claims`, () => as(p[n], "select public.claim_invites() as n")); }
  await note("ada claims", () => as(p.ada, "select public.claim_invites() as n"));
  await inNow(p);
  await note("hal invites, as an admin", () => invite(p["hal+work"], ws, "jo@people.example"));
  await note("gus can't", () => as(p.gus, "select id from public.invite_member($1::uuid, 'x@people.example', '', 'member')", ws));
  // by the link, with another account
  const member = await invite(olive, ws, "kim@people.example"), token = "k".repeat(43);
  await sql("insert into public.invite_claims (member_id, token_hash) values ($1, encode(sha256(convert_to($2, 'UTF8')), 'hex'))", member, token);
  await note("the link says", () => as(p.cat, "select public.invite_claim_info($1) as r", token));
  await note("cat joins by it", () => as(p.cat, "select public.claim_invite($1) as r", token));
  // work
  for (const n of ["olive", "ada", "cat", "gus"]) {
    const id = p[n];
    await note(`${n}: own space`, () => as(id, "insert into public.workspaces (name, owner_id) values ('Mine', $1) returning name", id));
    const pr = await note(`${n}: project`, () => as(id, "insert into public.projects (user_id, owner_id, workspace_id, name) values ($1, $1, $2, 'P') returning id", id, ws));
    const t = await note(`${n}: task`, () => as(id, "insert into public.tasks (user_id, workspace_id, title, status, priority, project_id, assignee_id) values ($1::uuid, $2, 'T', 'todo', 'medium', coalesce($3, 'p-personal'), $4) returning id", id, ws, pr?.[0]?.id ?? null, olive));
    if (t) for (const q of ["insert into public.comments (task_id, user_id, author_name, body) values ($1, $2, 'A', 'Hello') returning body", "update public.comments set body = 'Hello again' where task_id = $1 and user_id = $2 returning body",
      "insert into public.subtasks (task_id, title) select $1, 'S' where $2::uuid is not null returning title", "update public.tasks set status = 'done', title = repeat('long ', 60000) where id = $1 and user_id = $2 returning status",
      "insert into public.attachments (task_id, user_id, name, path) values ($1::uuid, $2::uuid, 'f', $2::text || '/' || $1::text || '/f') returning name"]) await note(`${n}: ${q.slice(0, 32)}`, () => as(id, q, t[0].id, id));
    for (const q of ["insert into public.activity (user_id, kind, task_title) values ($1, 'created', 'x') returning kind", "update public.activity set task_title = 'y' where user_id = $1 and kind = 'created' returning 1", "insert into public.saved_searches (user_id, name, query) values ($1, 'x', '{}') returning name", "update public.saved_searches set name = 'y' where user_id = $1 returning name",
      "insert into public.sessions (user_id) values ($1) returning 1", "update public.sessions set last_seen_at = now() where user_id = $1 returning 1", "update public.workspaces set name = 'Ours' where owner_id = $1 and name = 'Mine' returning name", "insert into public.goals (user_id, name) values ($1, 'G') returning name",
      "update public.profiles set first_name = 'Zoë' where id = $1 returning first_name", "insert into public.tasks (user_id, title, status, priority, project_id, assignee_id) select $1::uuid, 'T' || i, 'todo', 'medium', 'p-personal', $1::uuid::text from generate_series(1, 300) i returning 1"]) await note(`${n}: ${q.slice(0, 40)}`, async () => (await as(id, q, id)).length);
    await note(`${n}: terms`, () => as(id, "select public.agree_to('terms', '2026-12-31') is not null as ok"));
    await note(`${n}: files`, async () => { await sql("insert into storage.objects (bucket_id, name, owner_id, metadata) select 'task-files', $1 || '/' || i, $1, '{\"size\": 99999999}' from generate_series(1, 9) i", id); return (await as(id, "insert into storage.objects (bucket_id, name, owner) values ('task-files', $1::uuid || '/' || $2 || '/x', $1::uuid) returning 1", id, t?.[0]?.id ?? "")).length; });
    await note(`${n}: notices`, async () => (await sql("insert into public.notify_queue (user_id, channel, kind, event_key, bundle_key, actor_id) select $1, c, 'assigned', 'k' || $2::text || i, 'b', $2::uuid from generate_series(1, 40) i, unnest(array['email', 'push']) c returning 1", boss, id)).length);
    await note(`${n}: key, hook, mailbox`, async () => { await as(id, "select public.create_api_key('Mine')"); await as(id, "select public.create_webhook(null, 'https://hooks.example.com/a', array['task.created'])"); return (await sql("insert into public.oauth_states (state, user_id, provider) values ($1::text, $2::uuid, 'google') returning provider", n, id)); });
  }
  await note("no owner's file", () => sql("insert into storage.objects (bucket_id, name, metadata) values ('task-files', 'the-server', '{\"size\": 999999999}') returning name"));
  // blocks, and an invitation from somebody they've blocked
  await note("cat blocks olive", () => as(p.cat, "insert into public.user_blocks (blocked_id) values ($1)", olive));
  const ws2 = (await as(olive, "insert into public.workspaces (name, owner_id) values ('Second', $1) returning id", olive))[0].id;
  await invite(olive, ws2, "cat@people.example"); await note("cat claims", () => as(p.cat, "select public.claim_invites() as n"));
  await note("a report", () => as(p.ada, "select public.report_content('person', $1::uuid, 'threat', null, true, $2::uuid) is not null as ok", olive, ws));
  // the owner suspended: what they invited, and what they may
  await note("suspend olive", () => as(boss, "select public.admin_set_suspended($1, true)", olive));
  p.jo = await comes("jo@people.example"); await note("jo claims", () => as(p.jo, "select public.claim_invites() as n")); await inNow(p);
  await note("olive invites", () => as(olive, "select id from public.invite_member($1::uuid, 'lea@people.example', '', 'member')", ws));
  await note("and back", () => as(boss, "select public.admin_set_suspended($1, false)", olive));
  // revoked, suspended; asking again changes nothing; then back
  await note("revoke dee", () => as(boss, "select public.admin_set_approved($1, false)", p.dee)); await note("suspend eli", () => as(boss, "select public.admin_set_suspended($1, true)", p.eli));
  await note("dee asks", () => as(p.dee, "insert into public.access_requests (name, email) values ('Dee', 'dee@people.example')")); await inNow(p);
  await note("dee is back", () => as(boss, "select public.admin_set_approved($1, true)", p.dee));
  // handing over, leaving, deleting
  const adas = (await sql("select id from public.workspace_members where workspace_id = $1 and user_id = $2", ws, p.ada))[0]?.id;
  await note("handed over", () => as(olive, "select public.transfer_ownership($1::uuid, $2::uuid)", ws, adas));
  await note("fay leaves", () => as(p.fay, "delete from public.workspace_members where user_id = $1 returning status", p.fay));
  for (const n of ["gus", "ben"]) await note(`${n} is deleted`, () => sql("delete from auth.users where id = $1 returning email", p[n]));
  p.ben = await comes("ben@people.example"); await inNow(p);
  for (const f of ["admin_accounts", "admin_workspaces", "admin_billing"]) await note(f, async () => (await as(boss, `select to_jsonb(x) as r from public.${f}() x`)).map((r) => plain(r)).sort());
  const rows: Record<string, string[]> = {};
  for (const t of TABLES) rows[t] = (await sql(`select to_jsonb(x) as r from public.${t} x`)).map((r) => plain(r).replace(/"(token_hash|key_hash|secret)":"[^"]*"/g, '"$1":""').replace(/#\d+/g, "#").slice(0, 900)).sort();
  return { said: said.map((s) => s.slice(0, 1500)), rows };
}

describe.skipIf(!existsSync(pglitePath()))("the switch off: the same story with 0068 and without", () => {
  const AGAIN = ["0026", "0029", "0032", "0041", "0042", "0064", "0065", "0066", "0067"];
  it.each([["the live database after Step 30", step30, [] as string[]], ["every update", () => true, []], ["the earlier files pasted again after it", step30, AGAIN]] as const)("%s", async (_n, take, again) => {
    const told: Any[] = [];
    for (const withIt of [false, true]) {
      const files = migrationFiles().filter((f) => (take as (f: string) => boolean)(f));
      const pg = await freshDatabase(files.filter((f) => f !== FILE));
      await pg.exec("alter table storage.objects add column if not exists owner_id text");
      if (withIt) await applyFile(pg, FILE);
      for (const v of again) await applyFile(pg, files.find((f) => f.startsWith(v))!);
      told.push(await story(pg));
      await pg.close();
    }
    const [without, has] = told;
    expect(has.said).toEqual(without.said);
    expect(has.rows).toEqual(without.rows);
    // (it isn't the same because nothing happened)
    expect(without.said.filter((s: string) => /: NO /.test(s)).length).toBeGreaterThan(3);
    expect(without.said.filter((s: string) => !/: NO /.test(s)).length).toBeGreaterThan(120);
  }, 120_000);
});
