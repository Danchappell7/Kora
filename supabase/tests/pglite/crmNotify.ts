// ============================================================
// KANBO — 0062: the CRM's notices by email and push,
// against the real migrations (PGlite) and the real drain (notifyQueue.ts):
// only the sending itself is a stand-in. Mode 0062n.
//
// What waits (which notice, never its words), for how long, and what still
// goes when its time comes: not one that's read, deleted, answered, or shut to
// them by then. Also the CRM's tasks in Kanbo's own emails, and that none of it
// needs the queue, stops the queue's own migrations, or outlives the undo.
// ============================================================
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { handleFeedRequest, type FeedDb } from "../../functions/_shared/icsFeed.ts";
import { crmNoticesOut, crmTasksKeptFrom, noticeAccess } from "../../functions/_shared/notifyCrm.ts";
import type { Composed } from "../../functions/_shared/notifyCompose.ts";
import { drainQueue, rescheduleHeld, supabaseDrainDeps, type ServiceDb } from "../../functions/_shared/notifyQueue.ts";
import { resolveNotifyPrefs } from "../../functions/_shared/notifyTiming.ts";
import { applyFile, asPerson, makeUser, migrationSql, type Pg } from "./harness.ts";
import type { Checks } from "./projectAccess.ts";

type Row = Record<string, any>; // deno-lint-ignore-line no-explicit-any
const FILE = "0062_crm.sql";

/** The slice of supabase-js the drain uses, over the real database as the service role. */
export function serviceDb(pg: Pg): ServiceDb {
  const run = async (sql: string, p: unknown[]) => {
    try {
      const rows = await pg.transaction(async (x) => {
        await x.query(`select set_config('role', 'service_role', true), set_config('request.jwt.claims', '{"role":"service_role"}', true)`);
        return (await x.query<Row>(sql, p)).rows;
      });
      return { data: rows as Row[], error: null };
    } catch (e) { return { data: null, error: { code: String((e as { code?: string }).code ?? ""), message: String((e as Error).message) } }; }
  };
  const plain = (v: unknown) => (v instanceof Date ? v.toISOString() : v);
  return {
    from(table: string) {
      let head = "select *", one = false, tail = "";
      const p: unknown[] = [], where: string[] = [];
      const cond = (sql: (n: string) => string, v: unknown) => { p.push(v); where.push(sql(`$${p.length}`)); return q; };
      const q: Row = {
        select: () => q, limit: () => q, order: (c: string) => { tail = ` order by ${c}`; return q; }, range: () => q,
        eq: (c: string, v: unknown) => cond((n) => `${c}::text = ${n}::text`, String(v)),
        gt: (c: string, v: unknown) => cond((n) => `${c} > ${n}::timestamptz`, v), gte: (c: string, v: unknown) => cond((n) => `${c} >= ${n}::timestamptz`, v),
        in: (c: string, v: unknown[]) => cond((n) => `${c}::text = any (${n}::text[])`, v.map(String)),
        is: (c: string, v: null) => { if (v === null) where.push(`${c} is null`); return q; },
        update: (set: Row) => { head = `update public.${table} set ${Object.entries(set).map(([k, v]) => { p.push(v); return `${k} = $${p.length}`; }).join(", ")}`; return q; },
        maybeSingle: () => { one = true; return q; },
        then: (yes: (r: unknown) => unknown, no?: (e: unknown) => unknown) => {
          const w = where.length ? ` where ${where.join(" and ")}` : "";
          return run(head.startsWith("select") ? `${head} from public.${table}${w}${tail}` : `${head}${w} returning *`, p)
            .then((r) => (r.data ? { data: ((rows) => (one ? rows[0] ?? null : rows))(r.data.map((x) => Object.fromEntries(Object.entries(x).map(([k, v]) => [k, plain(v)])))), error: null } : r)).then(yes, no);
        },
      };
      return q;
    },
    async rpc(fn: string, args: Row = {}) {
      const f = (await pg.query<{ n: string[]; t: string[]; s: boolean }>(`select p.proargnames[1:p.pronargs] as n, p.proretset as s,
        array(select format_type(x, null) from unnest(p.proargtypes) with ordinality u(x, i) order by i) as t from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = $1`, [fn])).rows[0];
      if (!f) return { data: null, error: { code: "PGRST202", message: `no function ${fn}` } };
      const ks = Object.keys(args), r = await run(`select * from public.${fn}(${ks.map((k, i) => `${k} => $${i + 1}::${f.t[f.n.indexOf(k)]}`).join(", ")})`, ks.map((k) => args[k]));
      return r.data && !f.s ? { data: r.data[0]?.[fn] ?? null, error: null } : r;
    },
  };
}

/** The slice the calendar feed uses: the same, with its filters. */
function feedDb(pg: Pg): FeedDb {
  const base = serviceDb(pg);
  return {
    from: (t: string) => { const q = (base as Row).from(t); for (const m of ["lte", "gte", "not"]) q[m] = () => q; const run = q.then; q.then = (yes: (r: unknown) => unknown, no?: (e: unknown) => unknown) => run((r: Row) => yes(Array.isArray(r.data) ? { ...r, data: r.data.map((x: Row) => ({ ...x, ...(x.plan_day ? { plan_day: x.plan_day.slice(0, 10) } : {}) })) } : r), no); return q; },
    rpc: (fn: string, args?: Row) => {
      if (fn !== "tasks_visible_to") return (base as Row).rpc(fn, args);
      let ids: string[] | null = null;
      const q: Row = { in: (_: string, v: string[]) => { ids = v; return q; }, then: (yes: (r: unknown) => unknown, no?: (e: unknown) => unknown) => (base as Row).rpc(fn, args)
        .then((r: Row) => (r.data ? { ...r, data: r.data.filter((x: Row) => x.status !== "done" && !x.archived_at && (!ids || ids.includes(x.id))).map((x: Row) => ({ ...x, due_date: x.due_date instanceof Date ? x.due_date.toISOString().slice(0, 10) : x.due_date })) } : r)).then(yes, no) };
      for (const m of ["select", "neq", "is", "or", "order", "range"]) q[m] = () => q;
      return q;
    },
  };
}

export async function crmNotifySuite(pg: Pg, t: Checks, label = "", o: { rerun?: string[]; undo?: boolean } = {}): Promise<void> {
  const { test, ok, eq } = t;
  const tag = `${label ? `${label} ` : ""}0062n`;
  const all = async <T = Row>(sql: string, p: unknown[] = []) => (await pg.query<T>(sql, p)).rows;
  const one = async <T = Row>(sql: string, p: unknown[] = []) => (await all<T>(sql, p))[0];
  const as = <T = Row>(who: string, sql: string, p: unknown[] = []) => asPerson<T>(pg, who, sql, p);
  const db = serviceDb(pg);
  if (!(await one<{ ok: boolean }>(`select to_regclass('public.crm_records') is not null as ok`)).ok) await applyFile(pg, FILE);

  // O owns, M and N are members, G is a guest; W2 is N's own
  const stamp = `${Date.now() % 1e6}${label.replace(/\W/g, "")}`;
  const person = async (n: string) => { const id = await makeUser(pg, `crmn.${n}.${stamp}@example.org`.toLowerCase(), n); await pg.query(`update public.profiles set approved = true, suspended = false, first_name = $2, last_name = '' where id = $1::uuid`, [id, n]); return id; };
  const O = await person("Olive"), M = await person("Max"), N = await person("Nia"), G = await person("Gus");
  const space = async (n: string, u: string) => (await one<{ id: string }>(`insert into public.workspaces (name, owner_id) values ($1, $2::uuid) returning id::text as id`, [n, u])).id;
  const W = await space("Ay Ltd", O), W2 = await space("Bee Ltd", N);
  const join_ = async (ws: string, u: string, r: string) => {
    await pg.query(`delete from public.workspace_members where workspace_id = $1::uuid and user_id = $2::uuid`, [ws, u]);
    await pg.query(`insert into public.workspace_members (workspace_id, user_id, email, name, role, status) select $1::uuid, $2::uuid, p.email, p.first_name, $3, 'active' from public.profiles p where p.id = $2::uuid`, [ws, u, r]);
  };
  for (const [u, r] of [[O, "owner"], [M, "member"], [N, "member"], [G, "guest"]]) await join_(W, u, r);
  await join_(W2, N, "owner"); await join_(W2, M, "member");
  for (const [u, w] of [[O, W], [N, W2]]) await as(u, `select public.crm_start(p_ws => $1::uuid)`, [w]);
  const objects: Row = Object.fromEntries((await all(`select * from public.crm_objects where workspace_id = $1::uuid`, [W])).map((x) => [x.slug, x]));
  const nameAttr = async (slug: string) => (await one<{ id: string }>(`select id from public.crm_attributes where object_id = $1::uuid and slug = 'name'`, [objects[slug].id])).id;
  const co = await nameAttr("companies");
  const company = async (name: string) => (await as<Row>(O, `select public.crm_save_records(p_ws => $1::uuid, p_object => $2::uuid, p_rows => $3::jsonb) as r`, [W, objects.companies.id, JSON.stringify([{ values: { [co]: name } }])]))[0].r.saved[0].id as string;
  const share = (slug: string, access: Row) => pg.query(`update public.crm_objects set access = $2::jsonb where id = $1::uuid`, [objects[slug].id, JSON.stringify(access)]);
  const open = objects.companies.access;

  const tell = async (u: string, n: Row = {}) => (await one<{ id: string }>(`insert into public.crm_notices (workspace_id, user_id, kind, title, body, link, actor, action, read_at) values ($1::uuid, $2::uuid, $3, $4, $5, $6, $7::uuid, $8::jsonb, $9::timestamptz) returning id::text as id`,
    [n.ws ?? W, u, n.kind ?? "assigned", n.title ?? "Olive gave you a task", n.body ?? "Ring Acme", n.link ?? "/crm/tasks", n.actor ?? O, n.action ? JSON.stringify(n.action) : null, n.read ?? null])).id;
  const queued = (u: string, way?: string) => all(`select *, extract(epoch from deliver_after - now())::int as wait from public.notify_queue where user_id = $1::uuid and bundle_key like 'crm:%' and sent_at is null and ($2::text is null or channel = $2) order by id`, [u, way ?? null]);
  const clear = () => pg.query(`delete from public.notify_queue`).then(() => pg.query(`delete from public.crm_notices`));
  const prefs = (u: string, p: Row) => pg.query(`update public.profiles set notify_prefs = $2::jsonb where id = $1::uuid`, [u, JSON.stringify(p)]);
  /** the wait is over: everything goes through the real drain; what was sent, as "Max email: …" */
  const names: Row = { [O]: "Olive", [M]: "Max", [N]: "Nia", [G]: "Gus" };
  const drain = async () => {
    await pg.query(`update public.notify_queue set deliver_after = now() - interval '1 second' where sent_at is null`);
    const sent: { to: string; way: string; msg: Composed }[] = [];
    const report = await drainQueue({ ...supabaseDrainDeps(db, { appUrl: "https://k.test", vapid: null }), send: async (u, way, msg) => { sent.push({ to: u, way, msg }); return "sent"; } });
    const said = sent.map((s) => `${names[s.to]} ${s.way}: ${s.way === "push" ? `${s.msg.push?.title}|${s.msg.push?.body}` : s.msg.email?.subject}`).sort();
    return { said, sent, report, words: JSON.stringify(sent) };
  };

  await test(`${tag}: a notice waits as which one it is and never its words: 2 minutes for push, 10 for email`, async () => {
    await clear();
    const id = await tell(M, { title: "Secret deal", body: "Very secret" }), q = await queued(M);
    eq(q.map((r) => [r.channel, r.event_key, r.bundle_key, r.task_id, r.title, r.payload.crm.noticeId, r.payload.url]), ["push", "email"].map((c) => [c, `crm:${id}`, `crm:${W}`, null, "your CRM", id, "/crm/notifications"]), "one each");
    ok(Math.abs(q[0].wait - 120) < 5 && Math.abs(q[1].wait - 600) < 5, `waits ${q.map((r) => r.wait)}`);
    ok(!/secret/i.test(JSON.stringify(q)), "none of its words are in the queue");
    // a stream joins what's already going soon, so it's one message
    await pg.query(`update public.notify_queue set deliver_after = now() + interval '60 seconds'`); await tell(M);
    ok((await queued(M)).every((r) => Math.abs(r.wait - 60) < 5), "it joins them");
    await pg.query(`update public.notify_queue set deliver_after = now() + interval '3 hours'`); await tell(M);
    eq((await queued(M, "push")).map((r) => r.wait < 200), [false, false, true], "but not ones held for quiet hours");
    await clear(); await tell(M, { read: new Date().toISOString() }); eq((await queued(M)).length, 0, "one that starts out read");
    await pg.query(`insert into public.crm_notices (workspace_id, user_id, kind, title) select $1::uuid, $2::uuid, 'import', 'n' || g from generate_series(1, 70) g`, [W, M]);
    eq([(await queued(M, "push")).length, (await queued(M, "email")).length], [50, 50], "fifty waiting is enough");
  });

  await test(`${tag}: read before the wait is over, nothing is sent; unread, it is; nobody's told twice`, async () => {
    await clear();
    const id = await tell(M);
    await as(M, `update public.crm_notices set read_at = now() where id = $1::uuid`, [id]);
    let d = await drain(); eq([d.said, d.report.dropped], [[], 2], "read");
    await tell(M); d = await drain();
    eq(d.said, ["Max email: Olive gave you a task", "Max push: Olive gave you a task|Ring Acme"], "unread");
    eq(d.sent.find((s) => s.way === "push")!.msg.push!.url, `/crm/tasks?ws=${W}`, "it opens where the notice does");
    eq((await drain()).said, [], "once");
    // deleted, answered, and put back unread
    const gone = await tell(M); await as(M, `delete from public.crm_notices where id = $1::uuid`, [gone]); eq((await drain()).said, [], "deleted");
    await tell(M, { kind: "workflow", title: "May it go?", action: { kind: "approval", state: "approved" } }); eq((await drain()).said, [], "answered");
    await tell(M, { kind: "workflow", title: "May it go?", body: "", action: { kind: "approval", state: "open" } }); eq((await drain()).said.length, 2, "waiting for an answer");
  });

  await test(`${tag}: several go as one, and each CRM by itself`, async () => {
    await clear(); const acme = await company("Acme");
    await tell(M); await tell(M, { kind: "mention", title: "Nia mentioned you on Acme", body: "@Max look", link: `/crm/o/companies/${acme}`, actor: N }); await tell(M); const read = await tell(M); await tell(M, { ws: W2, title: "Nia shared a list with you", kind: "shared", body: "" });
    await pg.query(`update public.crm_notices set read_at = now() where id = $1::uuid`, [read]);
    const d = await drain();
    eq(d.said, ["Max email: 3 things in your CRM", "Max email: Nia shared a list with you", "Max push: 3 things in your CRM|Nia mentioned you on Acme · Olive gave you a task · Olive gave you a task", "Max push: Nia shared a list with you|"], "the one that's read isn't counted");
    ok(d.words.includes(`https://k.test/crm/o/companies/${acme}/comments?ws=${W}`), "a mention opens the comments");
  });

  await test(`${tag}: nothing about what they can't open by then, sent or in their list: records, lists, notes, calls, sequences, workflows, dashboards, emails, or the CRM itself`, async () => {
    await clear(); const zed = await company("Zed");
    const made: Row = {};
    const mk = async (k: string, sql: string, p: unknown[]) => { made[k] = (await one<{ id: string }>(sql, p)).id; };
    const shut = JSON.stringify({ workspace: 0, members: {} });
    await mk("list", `insert into public.crm_lists (workspace_id, object_id, name, slug, access) values ($1::uuid, $2::uuid, 'L', 'l_note', '{"workspace":2,"members":{}}') returning id`, [W, objects.companies.id]);
    await mk("note", `insert into public.crm_notes (workspace_id, record_id, title, created_by) values ($1::uuid, $2::uuid, 'n', $3::uuid) returning id`, [W, zed, O]);
    await mk("call", `insert into public.crm_calls (workspace_id, title, record_ids, created_by) values ($1::uuid, 'c', array[$2::uuid], $3::uuid) returning id`, [W, zed, O]);
    for (const k of ["sequence", "workflow", "dashboard"]) await mk(k, `insert into public.crm_${k}s (workspace_id, name, created_by, access) values ($1::uuid, 'x', $2::uuid, '{"workspace":2,"members":{}}') returning id`, [W, O]);
    await mk("mail", `insert into public.crm_interactions (workspace_id, user_id, kind, title, at) values ($1::uuid, $2::uuid, 'email', 'Private subject', now()) returning id`, [W, O]);
    await pg.query(`insert into public.crm_interaction_records (interaction_id, record_id) values ($1::uuid, $2::uuid)`, [made.mail, zed]);
    await pg.query(`delete from public.notify_queue`); await pg.query(`delete from public.crm_notices`);
    const links: Row = { record: `/crm/o/companies/${zed}`, tab: `/crm/o/companies/${zed}/emails?x=1#y`, object: "/crm/o/companies", list: `/crm/l/${made.list}`, note: `/crm/notes/${made.note}`, call: `/crm/calls/${made.call}`, sequence: `/crm/sequences/${made.sequence}/people`,
      workflow: `/crm/workflows/${made.workflow}/runs?run=1`, dashboard: `/crm/reports/${made.dashboard}`, mail: `/crm/emails?open=${made.mail}`, tasks: "/crm/tasks", outbox: "/crm/emails/outbox" };
    for (const [k, link] of Object.entries(links)) await tell(M, { title: `about ${k}`, body: "", link });
    // what may go out, and what Notifications and Home show: the same ones, and the same number on the bell
    const titles = async (u = M) => {
      const out = (await crmNoticesOut(db, u, { since: "2020-01-01" })).map((n) => n.title?.replace("about ", "") ?? "?").sort();
      eq((await as<Row>(u, `select title from public.crm_notices where workspace_id = $1::uuid`, [W])).map((n) => n.title.replace("about ", "")).sort(), out, "their own list");
      eq((await as<Row>(u, `select count(*)::int as n from public.crm_notices where workspace_id = $1::uuid and read_at is null`, [W]))[0].n, out.length, "and how many are new"); return out;
    };
    eq(await titles(), Object.keys(links).sort(), "all of it, while they can open it");
    await share("companies", { workspace: 0, members: {} });
    eq(await titles(), ["dashboard", "outbox", "sequence", "tasks", "workflow"], "the object's shut to them: its records, its lists and all that's only about them");
    for (const k of ["sequence", "workflow", "dashboard"]) await pg.query(`update public.crm_${k}s set access = $2::jsonb where id = $1::uuid`, [made[k], shut]);
    eq(await titles(), ["outbox", "tasks"], "and what carries its own access");
    await share("companies", open); await pg.query(`update public.crm_lists set access = $2::jsonb where id = $1::uuid`, [made.list, shut]); eq((await titles()).includes("list"), false, "a list of its own"); await share("companies", { workspace: 0, members: {} });
    // it comes back with their access; and nobody marks, or takes away, one that isn't showing
    eq((await as(M, `update public.crm_notices set read_at = now() where title = 'about record' returning id`)).length + (await as(M, `delete from public.crm_notices where title = 'about record' returning id`)).length, 0, "not showing");
    // a question about something they can't open: that there is one, not what it says
    await tell(M, { title: "about Zed", body: "Zed", link: links.record, action: { kind: "approval", state: "open" } }); await tell(M, { title: "about something new", link: "/crm/unheard-of/x" });
    eq((await crmNoticesOut(db, M, { since: "2020-01-01" })).slice(-2).map((n) => [n.title, n.body, n.link]), [[null, "", "/crm/notifications"], [null, "", "/crm/notifications"]], "neither its words nor its address");
    const d = await drain(); ok(!/Zed|unheard|about (record|note|call|mail|list)/.test(d.words) && /something new in your CRM/.test(d.words), "nor in what's sent");
    // (it was put to them, so it's in their list to answer; once somebody has, it goes with the rest)
    const asked = async () => (await as<Row>(M, `select title from public.crm_notices where title = 'about Zed'`)).length;
    eq(await asked(), 1, "waiting for an answer"); await pg.query(`update public.crm_notices set action = '{"kind": "approval", "state": "answered"}' where title = 'about Zed'`); eq(await asked(), 0, "answered");
    // merged into another record, which they can open: it goes on being about that one; deleted: nothing's left to say
    await clear(); await share("companies", open); const [one_, two, three] = [await company("Merged one"), await company("Merged two"), await company("Merged three")];
    for (const x of [one_, three]) await tell(M, { title: x, link: `/crm/o/companies/${x}/notes` });
    await as(O, `select public.crm_merge_records(p_keep => $1::uuid, p_drop => $2::uuid)`, [two, one_]); await as(O, `select public.crm_delete_records(p_ws => $1::uuid, p_ids => array[$2::uuid])`, [W, three]);
    eq((await as<Row>(M, `select title, link from public.crm_notices`)).map((n) => [n.title, n.link]), [[one_, `/crm/o/companies/${two}/notes`]], "merged and deleted"); eq(await titles(), [one_], "and what goes out");
    // the link says one place, and the notice belongs to another CRM
    await clear(); await tell(M, { ws: W2, title: "about Zed", link: links.outbox.replace("outbox", "") + `?open=${made.mail}` }); await share("companies", open); eq(await titles(), [], "another workspace's email isn't this one's");
    await clear(); await tell(M); await pg.query(`update public.workspace_members set role = 'guest' where workspace_id = $1::uuid and user_id = $2::uuid`, [W, M]); eq((await drain()).said, [], "a guest now");
    await tell(M); await pg.query(`delete from public.workspace_members where workspace_id = $1::uuid and user_id = $2::uuid`, [W, M]); eq((await drain()).said, [], "or gone");
    await join_(W, M, "member"); await tell(M); await pg.query(`update public.profiles set suspended = true where id = $1::uuid`, [M]); eq((await drain()).said, [], "or suspended"); await pg.query(`update public.profiles set suspended = false where id = $1::uuid`, [M]);
    eq(await crmNoticesOut(db, N, { ids: (await all(`select id::text as id from public.crm_notices where user_id = $1::uuid`, [M])).map((x) => x.id) }), [], "someone else's are nobody's");
  });

  const email = async (who: string) => (await one<{ id: string }>(`insert into public.crm_interactions (workspace_id, user_id, kind, title, at) values ($1::uuid, $2::uuid, 'email', 'Pay rise for Bob', now()) returning id`, [W, who])).id;
  await test(`${tag}: someone asking to read an email is named, and nothing else is; and not if the email's gone`, async () => {
    const mail = await email(M), ask = () => tell(M, { kind: "email_request", title: "Nia asked to read Pay rise for Bob", body: "\"Pay rise for Bob\". Open it", link: "/crm/emails", actor: N, action: { kind: "email_access", state: "open", interactionId: mail, subject: "Pay rise for Bob" } });
    await clear(); await ask();
    const d = await drain(); eq(d.sent.find((s) => s.way === "push")!.msg.push!.url, `/crm/emails?open=${mail}&ws=${W}`, "it opens that email"); eq(d.said, ["Max email: Nia asked to read one of your emails", "Max push: Nia asked to read one of your emails|Open it in the CRM and choose what they can see."]); ok(!/Pay rise/.test(d.words), "no subject");
    await clear(); await ask(); await pg.query(`delete from public.crm_interactions where id = $1::uuid`, [mail]); eq((await drain()).said, [], "there's nothing left to answer");
  });

  await test(`${tag}: a mention says what the comment says now: not one that's deleted, that no longer mentions them, or on a list that's shut to them`, async () => {
    await clear(); const rec = await company("Quill");
    const list = (await one<{ id: string }>(`insert into public.crm_lists (workspace_id, object_id, name, slug, access) values ($1::uuid, $2::uuid, 'Q', 'q_list', '{"workspace":2,"members":{}}') returning id`, [W, objects.companies.id])).id;
    const entry = (await as<Row>(O, `select public.crm_save_entries(p_list => $1::uuid, p_rows => $2::jsonb) as r`, [list, JSON.stringify([{ recordId: rec, values: {} }])])) && (await one<{ id: string }>(`select id from public.crm_entries where list_id = $1::uuid`, [list])).id;
    const say = async (body: string, onList = false) => { await clear(); const id = (await as<Row>(N, `insert into public.crm_comments (workspace_id, record_id, body, mentions, created_by, entry_id) values ($1::uuid, $2::uuid, $3, array[$4::uuid], $5::uuid, $6::uuid) returning id`, [W, rec, body, M, N, onList ? entry : null]))[0].id; eq((await queued(M)).length, 2, "it waits"); return id; };
    let c = await say("the first words"); eq((await drain()).said, ["Max email: Nia mentioned you on Quill", "Max push: Nia mentioned you on Quill|the first words"], "as it stands");
    c = await say("a salary, by mistake"); await as(N, `update public.crm_comments set body = 'put right' where id = $1::uuid`, [c]); let d = await drain();
    ok(!/salary/.test(d.words) && /put right/.test(d.words), `changed before it went: ${d.said}`);
    c = await say("a salary, by mistake"); await as(N, `update public.crm_comments set mentions = '{}' where id = $1::uuid`, [c]); eq((await drain()).said, [], "it was somebody else they meant");
    c = await say("a salary, by mistake"); await as(N, `delete from public.crm_comments where id = $1::uuid`, [c]); d = await drain(); eq(d.said, [], "deleted");
    await say("about the list", true); eq((await drain()).said.length, 2, "on a list they can see");
    await say("about the list", true); await pg.query(`update public.crm_lists set access = '{"workspace":0,"members":{}}' where id = $1::uuid`, [list]); eq((await drain()).said, [], "shut to them since");
  });

  await test(`${tag}: their settings: off by push or email, off by kind, quiet hours, and the daily digest`, async () => {
    const go = async (p: Row, n: Row = {}) => { await clear(); await prefs(M, p); await tell(M, n); return (await drain()).said.map((s) => s.split(":")[0]); };
    eq(await go({ crm_push: false }), ["Max email"], "push off"); eq(await go({ crm_email: false }), ["Max push"], "email off");
    eq(await go({ crm_off: ["assigned"] }), [], "that kind off"); eq((await go({ crm_off: ["workflow"] })).length, 2, "another kind off");
    eq((await go({ comment_push: false, comment_email: false, comment: false })).length, 2, "Kanbo's comments off says nothing about the CRM");
    eq(await go({ delivery: "digest" }), [], "on the digest it waits for it"); eq(await go({ delivery: "digest" }, { kind: "mention", title: "x" }), ["Max push"], "but a mention is pushed");
    await prefs(M, { comment_email: false }); await as(M, `select public.merge_notify_prefs(p_patch => '{"crm_off": ["workflow"], "crm_push": false}'::jsonb)`);
    eq((await one(`select notify_prefs as p from public.profiles where id = $1::uuid`, [M])).p, { crm_off: ["workflow"], crm_push: false, comment_email: false }, "Settings can save them");
    const h = new Date().getUTCHours(), at = (n: number) => `${String((h + n + 24) % 24).padStart(2, "0")}:00`, quiet = { quiet_hours: { start: at(-1), end: at(3), days: [1, 2, 3, 4, 5, 6, 7] }, timezone: "UTC" };
    eq(await go(quiet), [], "held for quiet hours"); eq((await queued(M)).map((r) => [r.attempts, r.wait > 3600]), [[0, true], [0, true]], "and still waiting");
    eq(await rescheduleHeld(db, M, resolveNotifyPrefs({}), new Date()), 2, "quiet hours switched off: they come forward"); await prefs(M, {}); eq((await drain()).said.length, 2, "and go");
  });

  await test(`${tag}: the CRM's tasks in Kanbo's own emails and calendar feed: for everyone on the team, never for a guest or someone who's left`, async () => {
    await share("companies", open); const vex = await company("Vex");
    const task = async (title: string, who: string, records: string[]) => (await as<Row>(O, `select public.crm_save_task(p_ws => $1::uuid, p_task => $2::jsonb) ->> 'id' as id`, [W, JSON.stringify({ title, assigneeId: who, recordIds: records })]))[0].id as string;
    const a = await task("Vex renewal", O, [vex]), b = await task("Vex for Max", M, [vex]), c = await task("No record", O, []);
    const plain = (await one<{ id: string }>(`insert into public.tasks (user_id, workspace_id, project_id, title, assignee_id) values ($1::uuid, $2::uuid, 'p-x', 'Ordinary', $3) returning id::text as id`, [O, W, M])).id, four = [a, b, c, plain];
    const see = async (u: string) => { const x = noticeAccess(db); const s = await x.visibleTaskIds(u, four), own = await x.crmTasks(u, s); return four.map((id, i) => (s.includes(id) ? "abcp"[i] + (own.has(id) ? "+" : "") : "")).join(" ").trim(); };
    const kept = async (u: string) => { const k = await crmTasksKeptFrom(db, u, four); return four.map((id, i) => (k.has(id) ? "abcp"[i] : "")).join(""); };
    eq([await see(O), await see(M), await see(G)], ["a+ b+ c+ p", "a+ b+ c+ p", "p"], "a guest hears of none of them");
    await share("companies", { workspace: 0, members: {} });
    eq([await see(M), await see(G)], ["a+ b+ c+ p", "p"], "a record that's shut to them keeps no task from anyone on the team"); await share("companies", open);
    eq([await kept(O), await kept(M), await kept(G)], ["", "", "abc"], "nor in the calendar feed");
    eq(await noticeAccess(db).usersWhoCanSeeTask(a, [M, O, G]), [M, O], "who may be told of it"); eq(await noticeAccess(db).usersWhoCanSeeTask(plain, [M, O, G]), [M, O, G], "an ordinary task's");
    // one waiting while they become a guest; and the CRM's project as it was before it was changed
    await clear(); const wait_ = () => pg.query(`insert into public.notify_queue (user_id, channel, kind, event_key, bundle_key, task_id, title, payload, deliver_after) select $1::uuid, 'push', 'comment', 'k' || x, 'task:' || x, x::uuid, 'T', '{"v":1,"line":"l","url":"/","push":{"title":"T","body":"","url":"/"}}', now() from unnest($2::text[]) x`, [M, [a, plain]]);
    await wait_(); eq((await drain()).said, ["Max push: T|", "Max push: T|"], "both, for someone on the team");
    await pg.query(`update public.workspace_members set role = 'guest' where workspace_id = $1::uuid and user_id = $2::uuid`, [W, M]); await clear(); await wait_(); eq((await drain()).said, ["Max push: T|"], "a guest now: only the ordinary one");
    const was = (await one(`select tasks_project_id::text as p, past_project_ids::text as past from public.crm_settings where workspace_id = $1::uuid`, [W]));
    await pg.query(`update public.crm_settings set tasks_project_id = null, past_project_ids = array[$2::uuid] where workspace_id = $1::uuid`, [W, was.p]); eq(await kept(G), "abc", "a project it used to be in too");
    await pg.query(`update public.crm_settings set tasks_project_id = $2, past_project_ids = $3::uuid[] where workspace_id = $1::uuid`, [W, was.p, was.past]);
    await pg.query(`delete from public.workspace_members where workspace_id = $1::uuid and user_id = $2::uuid`, [W, M]); eq(await kept(M), "abc", "gone"); await join_(W, M, "member");
    // another workspace's guest is nobody's business here
    await join_(W2, M, "guest"); eq(await kept(M), "", "a guest somewhere else"); await join_(W2, M, "member");
  });

  await test(`${tag}: the calendar feed: a guest who's put the CRM's tasks in their day gets their own and not those`, async () => {
    const day = new Date().toISOString().slice(0, 10), rows = await all(`select id::text as id, title from public.tasks where workspace_id = $1::uuid`, [W]);
    await pg.query(`update public.tasks set due_date = $2::date, collaborators = case when title in ('No record', 'Ordinary') then array[$3, $4] else collaborators end where workspace_id = $1::uuid`, [W, day, M, G]);
    const feed = async (u: string) => {
      const token = u.replace(/-/g, "");
      await pg.query(`insert into public.calendar_feed_tokens (user_id, token, include_due) values ($1::uuid, $2, true) on conflict (user_id) do update set token = excluded.token, include_due = true`, [u, token]);
      const r = await handleFeedRequest(new Request(`https://x.test/ics-feed?t=${token}`), { db: feedDb(pg), appUrl: "https://k.test", limit: async () => ({ allowed: true, retryAfter: 0 }) });
      eq(r.status, 200, "it answers"); const text = (await r.text()).replace(/\r\n /g, ""); return ["Vex renewal", "Vex for Max", "No record", "Ordinary"].filter((x) => text.includes(x));
    };
    ok(rows.length >= 4, "the tasks are there");
    eq([await feed(M), await feed(G)], [["Vex for Max", "No record", "Ordinary"], ["Ordinary"]], "what they're on that's due");
    // and one of them in their day from before
    await pg.query(`insert into public.task_user_state (user_id, task_id, plan_today, plan_day, scheduled) select $1::uuid, t.id, true, $2::date, 600 from public.tasks t where t.title = 'Vex renewal' and t.workspace_id = $3::uuid on conflict (user_id, task_id) do update set plan_today = true, plan_day = excluded.plan_day, scheduled = 600`, [G, day, W]);
    eq(await feed(G), ["Ordinary"], "nor a plan of one");
    await pg.query(`insert into public.task_user_state (user_id, task_id, plan_today, plan_day, scheduled) select $1::uuid, t.id, true, $2::date, 600 from public.tasks t where t.title = 'Vex renewal' and t.workspace_id = $3::uuid on conflict (user_id, task_id) do update set plan_today = true, plan_day = excluded.plan_day, scheduled = 600`, [M, day, W]);
    eq(await feed(M), ["Vex renewal", "Vex for Max", "No record", "Ordinary"], "someone on the team does have it");
  });

  await test(`${tag}: only Kanbo's own server asks; and every crm_ function of these is locked`, async () => {
    for (const [who, r] of [["a person", "authenticated"], ["nobody", "anon"]]) for (const f of ["crm_svc_notices_out(uuid,uuid[],timestamptz)", "crm_svc_tasks_for(uuid[],uuid[])", "crm_trg_notice_out()"])
      eq((await one<{ x: boolean }>(`select has_function_privilege($1, 'public.' || $2, 'execute') as x`, [r, f])).x, false, `${who}: ${f}`);
  });

  await test(`${tag}: a notice never fails for the queue: one that refuses it, or none at all`, async () => {
    await clear(); await pg.query(`alter table public.notify_queue add constraint shut check (false) not valid`); await tell(M); await pg.query(`alter table public.notify_queue drop constraint shut`);
    await pg.query(`alter table public.notify_queue rename to notify_queue_away`); await tell(M); await pg.query(`alter table public.notify_queue_away rename to notify_queue`);
    eq([(await all(`select id from public.crm_notices`)).length, (await queued(M)).length], [2, 0], "both are in the CRM");
  });

  if (o.rerun?.length) await test(`${tag}: ${o.rerun.map((f) => f.slice(0, 4)).join(", ")} run with the CRM's notices waiting and sent, and theirs still go`, async () => {
    await clear(); await tell(M); await drain(); await tell(M);
    for (const f of o.rerun!) await applyFile(pg, f);
    await tell(M); eq((await drain()).said, ["Max email: 3 things in your CRM", "Max push: 3 things in your CRM|Olive gave you a task · Olive gave you a task · Olive gave you a task"].map((s) => s.replace("3 things", "2 things").replace(" · Olive gave you a task · Olive gave you a task", " · Olive gave you a task")), "nothing was lost");
  });

  if (o.undo) await test(`${tag}: twice over is once; the undo takes what was waiting with it and leaves Kanbo's; everything answers without it; and it goes back`, async () => {
    await clear(); await applyFile(pg, FILE); await tell(M); eq((await queued(M)).length, 2, "one trigger, not two");
    await pg.query(`insert into public.notify_queue (user_id, channel, kind, event_key, bundle_key, title, payload) values ($1::uuid, 'push', 'comment', 'c:1', 'task:1', 'T', '{"v":1,"line":"l","url":"/","push":{"title":"T","body":"","url":"/"}}')`, [M]);
    const shape = () => one<{ d: string }>(`select pg_get_constraintdef(oid) as d from pg_constraint where conname = 'notify_queue_shape'`); const was = await shape();
    await pg.exec(readFileSync(join(process.cwd(), "supabase", "rollback", "0062_crm_undo.sql"), "utf8"));
    eq((await all(`select event_key from public.notify_queue`)).map((r) => r.event_key), ["c:1"], "Kanbo's stays"); eq(await shape(), was, "and the queue is as it was");
    eq([await crmNoticesOut(db, M, { since: "2020-01-01" }), await noticeAccess(db).usersWhoCanSeeTask("00000000-0000-4000-8000-000000000001", [M].filter(() => false))], [[], []], "asked without 0062: nothing");
    eq((await drain()).said, ["Max push: T|"], "Kanbo's own goes as ever");
    await applyFile(pg, FILE); ok(migrationSql(FILE).includes("crm_c_out"), "back");
  });
}
