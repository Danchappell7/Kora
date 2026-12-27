// ============================================================
// KANBO — 0062 the CRM, first half: email
// and protected addresses, meetings, notes, comments, files, tasks, search,
// notices, chats and kinds of activity, against the real migrations (PGlite).
// Its tables and columns too, for both halves. Mode 0062a.
// ============================================================
import { applyFile, asPerson as asPersonRaw, makeUser, migrationSql, type Pg } from "./harness.ts";
import type { Checks } from "./projectAccess.ts";
import { slips } from "../../../src/crm/data/near.ts";

type Row = Record<string, any>; // deno-lint-ignore-line no-explicit-any
const FILE = "0062_crm.sql";

export async function crmSuiteA(pg: Pg, t: Checks, label = ""): Promise<void> {
  const { test, ok } = t;
  const sorted = (x: any): any => Array.isArray(x) ? x.map(sorted) : x && typeof x === "object" && !(x instanceof Date) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, sorted(x[k])])) : x; // deno-lint-ignore-line no-explicit-any
  const eq = (a: unknown, b: unknown, what?: string) => t.eq(sorted(a), sorted(b), what);
  const tag = `${label ? `${label} ` : ""}0062a`;
  const all = async <T = Row>(sql: string, p: unknown[] = []) => (await pg.query<T>(sql, p)).rows;
  const one = async <T = Row>(sql: string, p: unknown[] = []) => (await all<T>(sql, p))[0];
  const num = async (sql: string, p: unknown[] = []) => Number((await one<{ n: number }>(`select (${sql})::int as n`, p)).n);
  const as = <T = Row>(who: string, sql: string, p: unknown[] = []) => asPersonRaw<T>(pg, who, sql, p);
  const err = async (pr: Promise<unknown>): Promise<string> => { try { await pr; return "ok"; } catch (e) { return String((e as Error).message); } };
  const said = async (pr: Promise<unknown>, code: string, what: string) => { const m = await err(pr); ok(m.startsWith(`${code} `), `${what}: wanted ${code}, got "${m}"`); return m; };
  const refused = async (pr: Promise<unknown>, what: string) => { const m = await err(pr); ok(/permission denied|row-level security|^CRM_(FORBIDDEN|NOT_FOUND) /.test(m), `${what}: wanted a refusal, got "${m}"`); };

  if (!(await one<{ ok: boolean }>(`select to_regclass('public.crm_records') is not null as ok`)).ok) {
    try { await applyFile(pg, FILE); } catch (e) { throw new Error(`0062 didn't apply: ${(e as Error).message}`); }
  }
  // each argument's type comes from the function itself, so a call can name them
  const types = new Map<string, Record<string, string>>();
  const load = async () => {
    types.clear();
    for (const r of await all(`select p.proname as f, p.proargnames[1:p.pronargs] as n, array(select format_type(x, null) from unnest(p.proargtypes) with ordinality u(x, i) order by i) as t from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'crm\\_%'`)) {
      types.set(r.f, Object.fromEntries((r.n ?? []).map((k: string, i: number) => [k, r.t[i]])));
    }
  };
  await load();
  const call = (fn: string, args: Row): [string, unknown[]] => {
    const ty = types.get(fn); if (!ty) throw new Error(`no ${fn}`);
    return [`select * from public.${fn}(${Object.keys(args).map((k, i) => `${k} => $${i + 1}::${ty[k]}`).join(", ")})`, Object.entries(args).map(([k, v]) => v == null ? null : ty[k] === "jsonb" ? JSON.stringify(v) : v)];
  };
  const unwrap = (fn: string, rows: Row[]) => (rows.length === 1 && Object.keys(rows[0]).length === 1 && fn in rows[0] ? rows[0][fn] : rows);
  const rpc = async (who: string, fn: string, args: Row) => unwrap(fn, await as(who, ...call(fn, args)));
  const role = <T = Row>(r: "service_role" | "anon", sql: string, p: unknown[] = []) => pg.transaction(async (x) => {
    await x.query(`select set_config('role', $1, true), set_config('request.jwt.claims', $2, true)`, [r, JSON.stringify({ role: r })]);
    return (await x.query<T>(sql, p)).rows;
  }) as Promise<T[]>;
  const svc = async (fn: string, args: Row) => unwrap(fn, await role("service_role", ...call(fn, args)));

  const verify = (() => {
    const src = migrationSql(FILE);
    const m = src.slice(src.lastIndexOf("-- VERIFY")).match(/\n(-- select\n(?:--[^\n]*\n)*?--[^\n]*;)\n?/);
    if (!m) throw new Error("no VERIFY block in 0062");
    return m[1].split("\n").map((l) => l.replace(/^-- ?/, "")).join("\n");
  })();
  const allTrue = async (what: string) => eq(Object.entries(await one(verify) ?? {}).filter(([, v]) => v !== true).map(([k]) => k), [], what);
  await test(`${tag}: VERIFY is all true, twice over, and no column gained a second check`, async () => {
    await allTrue("VERIFY");
    const n = () => num(`select count(*) from pg_constraint where connamespace = 'public'::regnamespace and conrelid::regclass::text like '%crm\\_%'`);
    const before = await n(); await applyFile(pg, FILE); await allTrue("VERIFY again"); eq(await n(), before, "constraints");
  });

  // ---------- the people ----------
  // O owns, A is an admin, B M N are members, G is a guest, X is somewhere else
  const stamp = `${Date.now() % 1e6}${label.replace(/\W/g, "")}`;
  const person = async (n: string) => { const id = await makeUser(pg, `crma.${n}.${stamp}@example.org`.toLowerCase(), n); await pg.query(`update public.profiles set approved = true, suspended = false, first_name = $2, last_name = '' where id = $1::uuid`, [id, n]); return id; };
  const O = await person("Olive"), A = await person("Ada"), B = await person("Bob"), M = await person("Max"), N = await person("Nia"), G = await person("Gus"), X = await person("Xan");
  const space = async (n: string, u: string) => (await one<{ id: string }>(`insert into public.workspaces (name, owner_id) values ($1, $2::uuid) returning id::text as id`, [`${n} ${stamp}`, u])).id;
  const W = await space("Ay", O), W2 = await space("Other", X);
  const join = async (ws: string, u: string, r: string) => {
    await pg.query(`delete from public.workspace_members where workspace_id = $1::uuid and user_id = $2::uuid`, [ws, u]);
    await pg.query(`insert into public.workspace_members (workspace_id, user_id, email, name, role, status) select $1::uuid, $2::uuid, p.email, p.first_name, $3, 'active' from public.profiles p where p.id = $2::uuid`, [ws, u, r]);
  };
  for (const [u, r] of [[O, "owner"], [A, "admin"], [B, "member"], [M, "member"], [N, "member"], [G, "guest"]]) await join(W, u, r);
  await join(W2, X, "owner");
  await rpc(O, "crm_start", { p_ws: W }); await rpc(X, "crm_start", { p_ws: W2 });
  const objects: Row = Object.fromEntries((await all(`select * from public.crm_objects where workspace_id = $1::uuid`, [W])).map((o) => [o.slug, o]));
  const attr: Record<string, Row> = Object.fromEntries((await all(`select a.*, o.slug as parent from public.crm_attributes a join public.crm_objects o on o.id = a.object_id where a.workspace_id = $1::uuid`, [W])).map((a) => [`${a.parent}.${a.slug}`, a]));
  /** a record by its attributes' slugs; its id */
  const add = async (who: string, slug: string, values: Row): Promise<string> => (await rpc(who, "crm_save_records", { p_ws: W, p_object: objects[slug].id, p_rows: [{ values: Object.fromEntries(Object.entries(values).map(([k, v]) => [attr[`${slug}.${k}`].id, v])) }] })).saved[0].id;
  /** who may do what with an object */
  const share = (slug: string, access: Row) => pg.query(`update public.crm_objects set access = $2::jsonb where id = $1::uuid`, [objects[slug].id, JSON.stringify(access)]);
  const notices = (u: string) => all(`select * from public.crm_notices where user_id = $1::uuid and workspace_id = $2::uuid order by created_at, id`, [u, W]);
  const uid = () => crypto.randomUUID();

  // ---------- the tables ----------
  await test(`${tag}: chats and "about you" are their own person's, admins included; prompts are shared if you say so`, async () => {
    const chat = (await as(B, `insert into public.crm_chats (workspace_id, title, turns) values ($1::uuid, 'Mine', '[]') returning id, user_id`, [W]))[0];
    eq(chat.user_id, B, "it's whoever asked's");
    for (const [who, u] of Object.entries({ owner: O, admin: A, member: M, guest: G })) eq((await as(u, `select id from public.crm_chats`)).length, 0, `${who} can't see it`);
    eq((await as(O, `delete from public.crm_chats where id = $1::uuid returning id`, [chat.id])).length, 0, "nor delete it");
    await refused(as(G, `insert into public.crm_chats (workspace_id) values ($1::uuid)`, [W]), "a guest"); await refused(as(X, `insert into public.crm_chats (workspace_id) values ($1::uuid)`, [W]), "an outsider");
    eq((await as(M, `insert into public.crm_chats (workspace_id, user_id) values ($1::uuid, $2::uuid) returning user_id`, [W, B]))[0].user_id, M, "nobody makes one for someone else");
    await as(B, `insert into public.crm_ai_profiles (workspace_id, user_id, text) values ($1::uuid, $2::uuid, 'I sell') on conflict (workspace_id, user_id) do update set workspace_id = excluded.workspace_id, user_id = excluded.user_id, text = excluded.text`, [W, B]);
    eq([(await as(B, `select text from public.crm_ai_profiles`))[0].text, (await as(A, `select text from public.crm_ai_profiles`)).length], ["I sell", 0], "about you");
    const p = (await as(B, `insert into public.crm_prompts (workspace_id, title, text) values ($1::uuid, 'P', 'x') returning id`, [W]))[0].id;
    eq((await as(A, `select id from public.crm_prompts`)).length, 0, "a private prompt"); await as(B, `update public.crm_prompts set shared = true where id = $1::uuid`, [p]);
    eq((await as(M, `select id from public.crm_prompts`)).length, 1, "a shared one"); eq((await as(M, `update public.crm_prompts set text = 'no' where id = $1::uuid returning id`, [p])).length, 0, "someone else can't change it");
    eq((await as(A, `update public.crm_prompts set text = 'yes' where id = $1::uuid returning id`, [p])).length, 1, "an admin can");
    eq((await as(G, `select id from public.crm_prompts`)).length, 0, "guests see none");
  });

  await test(`${tag}: a person keeps their last 500 chats, and nobody else's go with them`, async () => {
    await pg.query(`insert into public.crm_chats (workspace_id, user_id, title, updated_at) select $1::uuid, $2::uuid, 'c' || g, now() - g * interval '1 minute' from generate_series(1, 500) g`, [W, N]);
    const mine = await num(`select count(*) from public.crm_chats where user_id <> $1::uuid`, [N]);
    await as(N, `insert into public.crm_chats (workspace_id, title) values ($1::uuid, 'newest')`, [W]);
    eq([await num(`select count(*) from public.crm_chats where user_id = $1::uuid`, [N]), await num(`select count(*) from public.crm_chats where user_id = $1::uuid and title = 'newest'`, [N]), await num(`select count(*) from public.crm_chats where user_id <> $1::uuid`, [N])], [500, 1, mine], "the oldest went");
  });

  await test(`${tag}: what only Kanbo reads: workflow secrets, a mailbox's keep-out list, when a company was looked up`, async () => {
    for (const x of ["crm_workflow_secrets", "crm_import_items", "crm_not_duplicates", "crm_summaries", "crm_forgotten", "crm_forget_keys", "crm_research", "crm_enrich_state"]) for (const v of ["select * from", "delete from"]) ok(/permission denied/.test(await err(as(O, `${v} public.${x}`))), `${v} ${x}`);
    for (const c of ["block_list", "signature", "signatures", "default_signature", "send_as", "older_to", "error"]) for (const who of [O, M]) ok(/permission denied/.test(await err(as(who, `select ${c} from public.crm_mailboxes`))), `a mailbox's ${c}`);
    // its owner gets the rest from a function of their own, and somebody it's lent to the signature it sends with
    const box = (await one(`insert into public.crm_mailboxes (workspace_id, user_id, address, signature, signatures, default_signature, send_as, older_to, error, senders) values ($1::uuid, $2::uuid, 'own@private.example', 'Bob', '[{"id":"a","name":"Usual","html":"<p>Bob</p>"},{"id":"b","name":"Home","html":"<p>Home</p>"}]', 'a', '[{"address":"b@home.example","name":""}]', '2024-01-01', 'No way in', $3::uuid[]) returning id`, [W, B, [N]]))!.id;
    const got = async (who: string) => ((await rpc(who, "crm_my_mailboxes", { p_ws: W })) as Row[]).filter((x) => x.id === box);
    eq(await got(B), [{ id: box, signature: "Bob", signatures: [{ id: "a", name: "Usual", html: "<p>Bob</p>" }, { id: "b", name: "Home", html: "<p>Home</p>" }], default_signature: "a", send_as: [{ address: "b@home.example", name: "" }], older_to: "2024-01-01", error: "No way in" }], "its owner");
    eq([await got(N), await got(O), await got(M)], [[{ id: box, signature: "Bob", signatures: [{ id: "a", name: "Usual", html: "<p>Bob</p>" }], default_signature: "a" }], [], []], "lent to one, and nothing for the workspace's owner or anyone else");
    for (const who of [G, X]) await said(rpc(who, "crm_my_mailboxes", { p_ws: W }), "CRM_FORBIDDEN", "a guest, or somebody from another workspace"); await pg.query(`delete from public.crm_mailboxes where id = $1::uuid`, [box]);
    const wf = (await as(B, `insert into public.crm_workflows (workspace_id, name) values ($1::uuid, 'W') returning id, access`, [W]))[0]; eq(wf.access, { workspace: 2, members: { [B]: 3 } }, "whoever makes a workflow has full access");
    await pg.query(`insert into public.crm_workflow_secrets (workflow_id, workspace_id, block, name, value, host) values ($1::uuid, $2::uuid, 'b1', 'x-key', 's', 'api.example.com')`, [wf.id, W]);
    await as(B, `delete from public.crm_workflows where id = $1::uuid`, [wf.id]); eq(await num(`select count(*) from public.crm_workflow_secrets where workflow_id = $1::uuid`, [wf.id]), 0, "it goes with the workflow");
  });

  await test(`${tag}: a workflow's access: hidden, seen, changed, deleted`, async () => {
    const wf = (await as(B, `insert into public.crm_workflows (workspace_id, name, access) values ($1::uuid, 'Quiet', $2::jsonb) returning id`, [W, JSON.stringify({ workspace: 0, members: { [M]: 1, [N]: 2 } })]))[0].id;
    await pg.query(`insert into public.crm_workflow_versions (workflow_id, version, workspace_id, graph) values ($1::uuid, 1, $2::uuid, '{}')`, [wf, W]);
    const T = await person("Tia"); await join(W, T, "member");
    for (const [u, see] of [[B, 1], [M, 1], [N, 1], [A, 1], [T, 0], [G, 0], [X, 0]] as [string, number][]) eq([(await as(u, `select id from public.crm_workflows where id = $1::uuid`, [wf])).length, (await as(u, `select version from public.crm_workflow_versions where workflow_id = $1::uuid`, [wf])).length], [see, see], "read");
    eq((await as(M, `update public.crm_workflows set name = 'x' where id = $1::uuid returning id`, [wf])).length, 0, "reading isn't changing");
    eq((await as(N, `update public.crm_workflows set name = 'x' where id = $1::uuid returning id`, [wf])).length, 1, "changing"); await said(as(N, `update public.crm_workflows set access = '{"workspace": 3}' where id = $1::uuid`, [wf]), "CRM_FORBIDDEN", "but not who can see it");
    eq((await as(N, `delete from public.crm_workflows where id = $1::uuid returning id`, [wf])).length, 0, "nor deleting"); eq((await as(A, `delete from public.crm_workflows where id = $1::uuid returning id`, [wf])).length, 1, "an admin");
    ok((await notices(M)).some((n) => n.link === `/crm/workflows/${wf}`), "they're told"); await pg.query(`delete from public.workspace_members where user_id = $1::uuid`, [T]);
  });

  await test(`${tag}: files kept for an email are its own person's: nobody else opens, adds or removes them`, async () => {
    const at = (ws: string, u: string) => `${ws}/${u}/${uid()}-a.pdf`, put = (u: string, name: string) => as(u, `insert into storage.objects (bucket_id, name) values ('crm-mail', $1) returning name`, [name]);
    const mine = at(W, B); await put(B, mine);
    for (const [who, u] of Object.entries({ owner: O, admin: A, member: M, guest: G })) eq([(await as(u, `select name from storage.objects where bucket_id = 'crm-mail'`)).length, (await as(u, `delete from storage.objects where name = $1 returning name`, [mine])).length], [0, 0], who);
    await refused(put(M, at(W, B)), "in someone else's folder"); await refused(put(G, at(W, G)), "a guest"); await refused(put(X, at(W, X)), "an outsider"); await refused(put(B, at(W2, B)), "another workspace"); await refused(put(B, `${W}/${B}/x.pdf`), "a name of their own");
    eq((await as(B, `delete from storage.objects where name = $1 returning name`, [mine])).length, 1, "their own");
  });

  // ---------- email, meetings and what's logged ----------
  /** an email or meeting as the sync files it */
  const mailbox = async (u: string, address: string, shareAs = "full") => (await one(`insert into public.crm_mailboxes (workspace_id, user_id, address, share) values ($1::uuid, $2::uuid, $3, $4) returning id::text as id`, [W, u, address, shareAs])).id as string;
  const synced = async (u: string, box: string, o: Row): Promise<string> => {
    const id = (await one(`insert into public.crm_interactions (workspace_id, kind, at, ends_at, title, user_id, mailbox_id, share, external_id, participants, join_url, place) values ($1::uuid, $2, $3::timestamptz, $4::timestamptz, $5, $6::uuid, $7::uuid, $8, $9, $10::jsonb, $11, $12) returning id::text as id`,
      [W, o.kind ?? "email", o.at ?? "2026-11-02T10:00:00Z", o.ends ?? null, o.title, u, box, o.share ?? "full", `${box}:${uid()}`, JSON.stringify(((o.with ?? []) as string[]).map((email) => ({ email }))), o.join ?? null, o.place ?? null])).id as string;
    for (const r of (o.on ?? []) as string[]) await pg.query(`insert into public.crm_interaction_records (interaction_id, record_id) values ($1::uuid, $2::uuid)`, [id, r]);
    return id;
  };
  const list = async (u: string, record: string): Promise<Row[]> => await rpc(u, "crm_interactions", { p_ws: W, p_records: [record] });
  const box = await mailbox(B, "bob@ay.example");
  const events = async (type: string) => (await all(`select payload from public.crm_events where workspace_id = $1::uuid and type = $2 order by id`, [W, type])).map((e) => e.payload as Row);

  await test(`${tag}: 1 an email with a protected address is who and when to everyone but its owner, admins included, and the list works both ways`, async () => {
    const jane = await add(B, "people", { name: { first: "Jane", last: "Doe" }, email_addresses: ["jane@law.example"] });
    const before = await synced(B, box, { title: "Before the list", with: ["Jane@Law.example", "bob@ay.example"], on: [jane] }), plain = await synced(B, box, { title: "Nothing special", with: ["sam@shop.example"], on: [jane] });
    const seen = async (u: string) => Object.fromEntries((await list(u, jane)).map((i) => [i.id, [i.share, i.title, i.protected]]));
    eq((await seen(M))[before], ["full", "Before the list", false], "nothing is protected yet");
    await as(A, `update public.crm_settings set protected_list = array['@law.example', 'https://www.bank.example/x', '*.gov.example', 'one@shop.example'] where workspace_id = $1::uuid`, [W]);
    const after = await synced(B, box, { title: "After the list", with: ["x@sub.law.example"], on: [jane] }), meet = await synced(B, box, { kind: "meeting", title: "Bank", with: ["a@bank.example"], on: [jane], join: "https://meet.example/x", place: "Room 1" }), gov = await synced(B, box, { title: "Tax", with: ["t@hm.gov.example"], on: [jane] });
    await pg.query(`update public.crm_interactions set share_with = array[$2::uuid] where id = $1::uuid`, [before, M]); await pg.query(`update public.crm_mailboxes set share_with = array[$2::uuid] where id = $1::uuid`, [box, N]);
    for (const u of [M, N, A, O]) for (const i of [before, after, meet, gov]) eq((await seen(u))[i], ["metadata", null, true], "who and when only");
    const m = (await list(A, jane)).find((i) => i.id === meet)!; eq([m.place, m.join_url, m.participants.length], [null, null, 1], "nor where, nor the link"); eq((await seen(A))[plain], ["full", "Nothing special", false], "sam@ isn't one@");
    eq((await seen(B))[after], ["full", "After the list", true], "its owner reads it");
    eq(await rpc(A, "crm_search_activity", { p_ws: W, p_q: "after the list" }), [], "and nobody finds it"); eq((await rpc(B, "crm_search_activity", { p_ws: W, p_q: "after the list" })).length, 1, "but its owner");
    eq((await svc("crm_svc_interactions", { p_ws: W, p_records: [jane], p_actor: A })).find((i: Row) => i.id === after)?.title ?? null, null, "nor a workflow, an admin's or anyone's");
    // someone added to an email afterwards
    await pg.query(`update public.crm_interactions set participants = '[{"email": "c@law.example"}]' where id = $1::uuid`, [plain]); eq((await seen(M))[plain][0], "metadata", "someone was added to it");
    await as(A, `update public.crm_settings set protected_list = '{}' where workspace_id = $1::uuid`, [W]); eq((await seen(M))[before], ["full", "Before the list", false], "taken off the list, it's as it was");
    await pg.query(`update public.crm_mailboxes set share_with = '{}' where id = $1::uuid`, [box]);
  });

  await test(`${tag}: 1 an email waiting to go to a protected address is its sender's, and a sent one tells nobody what it said`, async () => {
    const out = async (to: string, status = "queued") => (await one(`insert into public.crm_outbox (workspace_id, user_id, mailbox_id, subject, body, to_addrs, status) values ($1::uuid, $2::uuid, $3::uuid, 'Secret', 'words', array[$4], $5) returning id::text as id, protected`, [W, B, box, to, status]));
    await pg.query(`update public.crm_settings set protected_list = array['law.example'] where workspace_id = $1::uuid`, [W]);
    const hid = await out("Jane Doe <jane@law.example>"), open = await out("sam@shop.example"), gone = await out("sam@shop.example", "sent"); eq([hid.protected, open.protected], [true, false], "marked as it's put there");
    const see = async (u: string) => (await as(u, `select id from public.crm_outbox where id = any ($1::uuid[])`, [[hid.id, open.id, gone.id]])).map((r) => r.id).sort();
    eq(await see(B), [hid.id, open.id, gone.id].sort(), "the sender sees all of theirs"); for (const u of [M, A, O]) eq(await see(u), [open.id], "the team, only what waits to go and isn't protected"); eq(await see(G), [], "a guest, none");
    await pg.query(`update public.crm_outbox set to_addrs = array['z@law.example'] where id = $1::uuid`, [open.id]); eq(await see(A), [], "changed to a protected address");
    await pg.query(`update public.crm_settings set protected_list = '{}' where workspace_id = $1::uuid`, [W]); eq(await see(M), [hid.id, open.id].sort(), "off the list"); await pg.query(`delete from public.crm_outbox where workspace_id = $1::uuid`, [W]);
  });

  await test(`${tag}: 19 opening one: only on a record you can read; its links by hand stay, both ways`, async () => {
    const p = await add(B, "people", { name: { first: "Link", last: "Me" } }), d = await add(B, "deals", { name: "Hidden deal", stage: "lead" });
    const i = await synced(B, box, { kind: "meeting", title: "Kick off", at: "2026-10-01T09:00:00Z", ends: "2026-10-01T10:00:00Z", on: [p, d], join: "https://meet.example/k", place: "HQ" });
    const got = await rpc(M, "crm_interaction", { p_ws: W, p_id: i }); eq([got.title, got.place, got.join_url, got.record_ids.length, got.manual_ids, "share_with" in got], ["Kick off", "HQ", "https://meet.example/k", 2, [], false], "a teammate"); eq((await rpc(B, "crm_interaction", { p_ws: W, p_id: i })).share_with, [], "its owner is told who has it");
    await share("deals", { workspace: 0, members: { [A]: 3 } });
    eq((await rpc(M, "crm_interaction", { p_ws: W, p_id: i })).record_ids, [p], "a record they can't read isn't named");
    await said(rpc(M, "crm_link_interaction", { p_ws: W, p_id: i, p_add: [d], p_remove: [] }), "CRM_NOT_FOUND", "nor linked"); await said(rpc(M, "crm_link_interaction", { p_ws: W, p_id: i, p_add: [], p_remove: [d] }), "CRM_NOT_FOUND", "nor taken off");
    eq((await rpc(A, "crm_link_interaction", { p_ws: W, p_id: i, p_add: [], p_remove: [p] })).record_ids, [d], "off one"); await said(rpc(M, "crm_interaction", { p_ws: W, p_id: i }), "CRM_NOT_FOUND", "it's on nothing they can read now"); eq(await list(M, p), [], "nor on the record");
    eq((await as(M, `select comms from public.crm_records where id = $1::uuid`, [p]))[0].comms, null, "and it isn't its last contact");
    // the sync comes by again
    await pg.query(`insert into public.crm_interaction_records (interaction_id, record_id) values ($1::uuid, $2::uuid) on conflict do nothing`, [i, p]); eq((await list(M, p)).length, 0, "it stays off");
    const back = await rpc(B, "crm_link_interaction", { p_ws: W, p_id: i, p_add: [p], p_remove: [] }); eq([back.record_ids, back.manual_ids], [[p], [p]], "put back by hand"); eq((await as(M, `select comms from public.crm_records where id = $1::uuid`, [p]))[0].comms.lastMeeting.at.slice(0, 10), "2026-10-01", "last meeting");
    for (const [u, code] of [[G, "CRM_FORBIDDEN"], [X, "CRM_FORBIDDEN"]]) await said(rpc(u, "crm_interaction", { p_ws: W, p_id: i }), code, "outsiders");
    await share("people", { workspace: 1 }); await said(rpc(M, "crm_link_interaction", { p_ws: W, p_id: i, p_add: [p], p_remove: [] }), "CRM_FORBIDDEN", "only reading"); await share("people", { workspace: 3 }); await share("deals", { workspace: 3 });
    const kept = await add(B, "people", { name: { first: "Kept", last: "One" } }); await rpc(B, "crm_link_interaction", { p_ws: W, p_id: i, p_add: [], p_remove: [p] }); await rpc(B, "crm_merge_records", { p_keep: kept, p_drop: p, p_values: {} }); eq(await list(B, kept), [], "a merge doesn't bring back what was taken off");
  });

  await test(`${tag}: 20 a meeting or anything else, logged, changed and deleted by whoever logged it or an admin`, async () => {
    const p = await add(B, "people", { name: { first: "Log", last: "Me" } }), log = (o: Row, u = B) => rpc(u, "crm_log_activity", { p_ws: W, p_activity: { kind: "meeting", title: "Lunch", at: "2026-11-05T12:00:00Z", recordIds: [p], ...o } });
    const i = await log({ endsAt: "2026-11-05T13:00:00Z", place: "Cafe", body: "Talked", participantIds: [M, B] });
    eq([i.kind, i.place, i.participants.map((x: Row) => x.name).sort(), i.manual_ids], ["meeting", "Cafe", ["Bob", "Max"], [p]], "all of it"); ok(i.participants.every((x: Row) => String(x.email).includes("@example.org")), "with their addresses");
    await said(log({ endsAt: "2026-11-05T11:00:00Z" }), "CRM_INVALID", "ends before it starts"); await said(log({ participantIds: [G] }), "CRM_INVALID", "not on the team"); await said(log({ kind: "email" }), "CRM_INVALID", "an email"); await said(log({}, G), "CRM_FORBIDDEN", "a guest");
    const at = async () => (await as(M, `select comms from public.crm_records where id = $1::uuid`, [p]))[0].comms?.lastMeeting?.at?.slice(0, 10) ?? null; eq(await at(), "2026-11-05", "last meeting");
    await said(rpc(M, "crm_save_activity", { p_ws: W, p_id: i.id, p_patch: { title: "x" } }), "CRM_FORBIDDEN", "someone else"); await said(rpc(M, "crm_delete_activity", { p_ws: W, p_id: i.id }), "CRM_FORBIDDEN", "nor deletes it");
    const moved = await rpc(B, "crm_save_activity", { p_ws: W, p_id: i.id, p_patch: { at: "2026-10-05T12:00:00Z", title: "Long lunch" } }); eq([moved.title, new Date(moved.ends_at).toISOString(), moved.place], ["Long lunch", "2026-10-05T13:00:00.000Z", "Cafe"], "moved whole, the rest as it was"); eq(await at(), "2026-10-05", "and the record knows");
    await said(rpc(B, "crm_save_activity", { p_ws: W, p_id: i.id, p_patch: { title: " " } }), "CRM_REQUIRED", "no title");
    const there = async (ids: string[]) => (await rpc(B, "crm_save_activity", { p_ws: W, p_id: i.id, p_patch: { participantIds: ids } })).participants.map((x: Row) => x.name).sort(); eq([await there([N, B]), await there([])], [["Bob", "Nia"], []], "who was there, afterwards"); await said(there([G]), "CRM_INVALID", "not a guest");
    const real = await synced(B, box, { kind: "meeting", title: "Calendar", on: [p] }); await said(rpc(B, "crm_save_activity", { p_ws: W, p_id: real, p_patch: { title: "x" } }), "CRM_READONLY", "from a calendar"); await said(rpc(O, "crm_delete_activity", { p_ws: W, p_id: real }), "CRM_READONLY", "nor deleted"); await pg.query(`delete from public.crm_interactions where id = $1::uuid`, [real]);
    // a call on the Calls page keeps its title and time the same
    const c = await rpc(B, "crm_log_activity", { p_ws: W, p_activity: { kind: "call", title: "Ring", at: "2026-11-01T10:00:00Z", recordIds: [p] } }); await as(B, `insert into public.crm_calls (workspace_id, title, at, record_ids, interaction_id) values ($1::uuid, 'Ring', '2026-11-01T10:00:00Z', array[$2::uuid], $3::uuid)`, [W, p, c.id]);
    await rpc(A, "crm_save_activity", { p_ws: W, p_id: c.id, p_patch: { title: "Rang", at: "2026-11-02T10:00:00Z", endsAt: "2026-11-02T10:30:00Z" } }); const call = await one(`select title, at, duration_min from public.crm_calls where interaction_id = $1::uuid`, [c.id]); eq([call.title, new Date(call.at).toISOString(), call.duration_min], ["Rang", "2026-11-02T10:00:00.000Z", 30], "the call follows");
    await rpc(B, "crm_delete_activity", { p_ws: W, p_id: c.id }); eq(await num(`select count(*) from public.crm_calls where title = 'Rang'`), 0, "and goes with it");
    await rpc(B, "crm_delete_activity", { p_ws: W, p_id: i.id }); eq(await at(), null, "gone from the record"); await said(rpc(B, "crm_interaction", { p_ws: W, p_id: i.id }), "CRM_NOT_FOUND", "gone");
    // what was typed about something Max can't open: tying a call of his own to it, by its id, tells him nothing
    const shut = await rpc(O, "crm_save_object", { p_ws: W, p_object: { singular: "Bid", plural: "Bids", access: { workspace: 0, members: { [O]: 3 } } } }), bid = (await rpc(O, "crm_save_records", { p_ws: W, p_object: shut.id, p_rows: [{ values: {} }] })).saved[0].id;
    const priced = await rpc(O, "crm_log_activity", { p_ws: W, p_activity: { kind: "call", title: "Price", body: "Nine million", recordIds: [bid] } });
    const tied = async (u: string, more = "") => (await as(u, `insert into public.crm_calls (workspace_id, title, record_ids, interaction_id) values ($1::uuid, 'Tied', array[$2::uuid], ${more || "null"}) returning id, notes, interaction_id`, [W, p]))[0];
    const his = await tied(M, `'${priced.id}'::uuid`), plain = await tied(M), after = (await as(M, `update public.crm_calls set interaction_id = '${priced.id}'::uuid where id = $1::uuid returning notes, interaction_id`, [plain.id]))[0], hers = await tied(O, `'${priced.id}'::uuid`);
    eq([his.notes, his.interaction_id, after.notes, after.interaction_id, hers.notes], ["", null, "", null, "Nine million"], "only for whoever can open it");
    const kept = (await as(M, `update public.crm_calls set title = 'Tied twice' where id = $1::uuid returning notes, interaction_id`, [hers.id]))[0]; eq([kept.notes, kept.interaction_id], ["Nine million", priced.id], "one that's tied already stays tied, whoever changes it");
    await pg.query(`delete from public.crm_calls where title like 'Tied%'`); await rpc(O, "crm_delete_object", { p_id: shut.id });
  });

  await test(`${tag}: 63 a workspace's own kinds of activity: an admin's to make, checked when used, put away once used, and a workflow's trigger`, async () => {
    const p = await add(B, "people", { name: { first: "Kind", last: "One" } });
    const fields = [{ id: "who", title: "Who came", type: "text", required: true }, { id: "n", title: "How many", type: "number" }, { id: "s", title: "Mood", type: "select", options: [{ id: "good", title: "Good" }] }];
    await said(rpc(M, "crm_save_activity_kind", { p_ws: W, p_kind: { name: "x" } }), "CRM_FORBIDDEN", "a member"); const k = await rpc(A, "crm_save_activity_kind", { p_ws: W, p_kind: { name: "Site visit", icon: "map-pin", color: "green", attributes: fields } }); eq([k.name, k.attributes.length, k.attributes[0].required], ["Site visit", 3, true], "made");
    await said(rpc(A, "crm_save_activity_kind", { p_ws: W, p_kind: { name: "SITE visit" } }), "CRM_UNIQUE", "the same name"); await said(rpc(A, "crm_save_activity_kind", { p_ws: W, p_kind: { name: "Y", attributes: [{ title: "t", type: "json" }] } }), "CRM_INVALID", "a type there isn't"); await said(rpc(X, "crm_save_activity_kind", { p_ws: W2, p_kind: { id: k.id, name: "Mine" } }), "CRM_NOT_FOUND", "another workspace's");
    const wf = (await as(B, `insert into public.crm_workflows (workspace_id, name, enabled, published, draft) values ($1::uuid, 'Visits', true, $2::jsonb, $2::jsonb) returning id`, [W, JSON.stringify({ trigger: { type: "activity_logged", config: { kindId: k.id } }, blocks: [] })]).catch((e) => { throw e; }))[0]; void wf;
    const log = (kindValues: Row, kindId = k.id) => rpc(B, "crm_log_activity", { p_ws: W, p_activity: { kind: "other", title: "Visit", recordIds: [p], kindId, kindValues } });
    await said(log({}), "CRM_REQUIRED", "one that's needed"); await said(log({ who: "Us", n: "many" }), "CRM_INVALID", "not a number"); await said(log({ who: "Us", s: "bad" }), "CRM_INVALID", "not a choice"); await said(log({ who: "Us" }, uid()), "CRM_NOT_FOUND", "not a kind");
    const i = await log({ who: "Us", n: "3", s: "good", other: "x" }); eq([i.kind_id, i.kind_values], [k.id, { who: "Us", n: 3, s: "good" }], "kept as it should be");
    await rpc(A, "crm_save_activity_kind", { p_ws: W, p_kind: { id: k.id, attributes: fields.slice(0, 1) } }); eq((await rpc(B, "crm_save_activity", { p_ws: W, p_id: i.id, p_patch: { kindValues: { who: "Them" } } })).kind_values, { who: "Them", n: 3, s: "good" }, "what a field that's gone held stays");
    await rpc(A, "crm_delete_activity_kind", { p_ws: W, p_id: k.id }); eq((await as(M, `select archived from public.crm_activity_kinds where id = $1::uuid`, [k.id]))[0].archived, true, "put away"); await said(log({ who: "Us" }), "CRM_NOT_FOUND", "not for new ones");
    const free = await rpc(A, "crm_save_activity_kind", { p_ws: W, p_kind: { name: "Unused" } }); await rpc(A, "crm_delete_activity_kind", { p_ws: W, p_id: free.id }); eq(await num(`select count(*) from public.crm_activity_kinds where id = $1::uuid`, [free.id]), 0, "never used, so gone");
  });

  await test(`${tag}: 40 yes or no to someone who asked to read an email, from the notice`, async () => {
    const p = await add(B, "people", { name: { first: "Ask", last: "Me" } }), i = await synced(B, box, { title: "Terms", share: "metadata", on: [p] });
    const ask = async (who: string, id = i) => (await one(`insert into public.crm_notices (workspace_id, user_id, kind, title, actor, action) values ($1::uuid, $2::uuid, 'email_request', 'asked', $3::uuid, $4::jsonb) returning id::text as id`, [W, B, who, JSON.stringify({ kind: "email_access", interactionId: id, userId: who, state: "open" })])).id as string;
    const n = await ask(M); await said(rpc(M, "crm_answer_access", { p_notice: n, p_allow: true }), "CRM_NOT_FOUND", "whoever asked can't answer"); await said(rpc(A, "crm_answer_access", { p_notice: n, p_allow: true }), "CRM_NOT_FOUND", "nor an admin");
    eq((await rpc(M, "crm_interaction", { p_ws: W, p_id: i })).title, null, "not yet"); const done = await rpc(B, "crm_answer_access", { p_notice: n, p_allow: true }); eq([done.action.state, !!done.read_at], ["allowed", true], "answered");
    eq((await rpc(M, "crm_interaction", { p_ws: W, p_id: i })).title, "Terms", "they can read it"); eq((await rpc(N, "crm_interaction", { p_ws: W, p_id: i })).title, null, "nobody else can"); eq((await notices(M)).filter((x) => x.link === `/crm/emails?open=${i}`).length, 1, "and are told once");
    await rpc(B, "crm_answer_access", { p_notice: n, p_allow: false }); eq((await rpc(M, "crm_interaction", { p_ws: W, p_id: i })).title, "Terms", "answering twice does nothing");
    const told = (await notices(N)).length, no = await ask(N); eq((await rpc(B, "crm_answer_access", { p_notice: no, p_allow: false })).action.state, "declined", "no"); eq([(await notices(N)).length, (await rpc(N, "crm_interaction", { p_ws: W, p_id: i })).title], [told, null], "nobody is told, nothing opens");
    const theirs = await ask(N, await synced(M, await mailbox(M, "max@ay.example"), { title: "Max's", share: "metadata", on: [p] })); await said(rpc(B, "crm_answer_access", { p_notice: theirs, p_allow: true }), "CRM_NOT_FOUND", "someone else's email, however the notice reads");
    await pg.query(`update public.crm_interactions set protected = true where id = $1::uuid`, [i]); await said(rpc(B, "crm_answer_access", { p_notice: await ask(N), p_allow: true }), "CRM_FORBIDDEN", "a protected one");
  });

  // ---------- notes, comments, files, tasks, notices ----------
  const mention = (...ids: string[]) => JSON.stringify([{ type: "paragraph", spans: [{ text: "Hi " }, ...ids.map((x) => ({ text: "@x", mention: x }))] }]);
  await test(`${tag}: 4 someone mentioned in a note is told once, if they can read what it's on`, async () => {
    await share("deals", { workspace: 0, members: { [M]: 1 } });
    const d = await add(A, "deals", { name: "Quiet", stage: "lead" }), had = async (u: string, id: string) => (await notices(u)).filter((n) => n.link === `/crm/notes/${id}` && n.kind === "mention").length;
    const note = async (u: string, body: string, record: string | null) => (await as(u, `insert into public.crm_notes (workspace_id, record_id, title, text, body) values ($1::uuid, $2::uuid, 'N', 'Hi', $3::jsonb) returning id`, [W, record, body]))[0].id as string;
    const a = await note(A, mention(M, N, G, X, A), d); eq([await had(M, a), await had(N, a), await had(G, a), await had(X, a), await had(A, a)], [1, 0, 0, 0, 0], "only who can open it, never yourself");
    await as(A, `update public.crm_notes set body = $2::jsonb, text = 'Hi again' where id = $1::uuid`, [a, mention(M, O)]); await as(A, `update public.crm_notes set body = $2::jsonb where id = $1::uuid`, [a, mention(O)]); await as(A, `update public.crm_notes set body = $2::jsonb where id = $1::uuid`, [a, mention(M, O)]);
    eq([await had(M, a), await had(O, a)], [1, 1], "saved again and again, told once"); const b = await note(M, mention(B, G), null); eq([await had(B, b), await had(G, b)], [1, 0], "on nothing: the team, no guest"); await share("deals", { workspace: 3 });
  });

  await test(`${tag}: a record named in a note is told by its name only to whoever may open it: the notice, the search and the API`, async () => {
    const p = await add(B, "people", { name: { first: "About", last: "Them" } }), d = await add(A, "deals", { name: "Hush hush", stage: "lead" }), c = await add(B, "companies", { name: "Open Ltd" }), old = await add(B, "companies", { name: "Was Open" });
    const link = (o: string, r: string) => ({ text: "a record", href: `/crm/o/${o}/${r}` }), kept = "With a record on a record\nMax and Nia";
    const body = [{ id: "b1", type: "p", spans: [{ text: "With " }, link("companies", old), { text: "  on " }, link("deals", d)] }, { id: "b2", type: "divider" }, { id: "b3", type: "p", spans: [{ text: "@Max", mention: M }, { text: " and " }, { text: "@Nia", mention: N }] }];
    await rpc(B, "crm_merge_records", { p_keep: c, p_drop: old, p_values: {} }); await share("deals", { workspace: 0, members: { [N]: 1 } });
    const put = async (u: string, text: string, b: unknown) => (await as(u, `insert into public.crm_notes (workspace_id, record_id, title, text, body) values ($1::uuid, $2::uuid, 'Named', $3, $4::jsonb) returning id`, [W, p, text, JSON.stringify(b)]))[0].id as string, n = await put(A, kept, body);
    const reads = async (u: string) => (await as(u, `select text, public.crm_note_said(workspace_id, body, text) as said from public.crm_notes where id = $1::uuid`, [n]))[0], [max, nia] = ["With Open Ltd on a record\nMax and Nia", "With Open Ltd on Hush hush\nMax and Nia"];
    eq([await reads(M), await reads(N)], [{ text: kept, said: max }, { text: kept, said: nia }], "as the API reads it");
    const told = async (u: string) => (await notices(u)).filter((x) => x.link === `/crm/notes/${n}`).map((x) => x.body); eq([await told(M), await told(N)], [[max], [nia]], "each notice");
    const find = async (u: string, q: string) => (await rpc(u, "crm_search_activity", { p_ws: W, p_q: q })).map((h: Row) => [h.id, h.snippet]);
    eq([await find(M, "open ltd"), await find(M, "hush"), await find(N, "with HUSH"), await find(M, "was open")], [[[n, max]], [], [[n, nia]], []], "found by a name only by whoever may know it");
    await refused(as(M, `select public.crm_note_says($1::uuid, $2::uuid, body, text) from public.crm_notes where id = $3::uuid`, [W, N, n]), "nobody asks what it says to somebody else");
    // whatever else a body holds, nothing falls over
    for (const [i, odd] of [{ href: "/crm/o/x/y" }, ["/crm/o/"], [{ spans: "/crm/o/" }], [{ spans: [{ href: ["/crm/o/x/y"], text: 3 }, null, "x"] }], [{ spans: [{ href: "/crm/o/x/y" }] }]].entries()) eq([await find(M, `odd${i}`), (await put(M, `odd${i}`, odd)) !== "", (await rpc(M, "crm_search_activity", { p_ws: W, p_q: "with open" })).length], [[], true, 1], `an odd one, ${i}`);
    await share("deals", { workspace: 3 });
  });

  await test(`${tag}: 50 a comment on a list's entry is for people who can see the list, even once the entry is gone, and the counts say so`, async () => {
    const p = await add(B, "people", { name: { first: "Com", last: "Ment" } }), l = await rpc(B, "crm_save_list", { p_ws: W, p_list: { name: "Private hires", objectId: objects.people.id, access: { workspace: 0, members: { [B]: 3, [N]: 2 } } } });
    const e = (await rpc(B, "crm_save_entries", { p_list: l.id, p_rows: [{ recordId: p }] }))[0].id;
    const say = async (u: string, o: Row) => (await as(u, `insert into public.crm_comments (workspace_id, record_id, entry_id, thread_id, body, mentions) values ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, $6::uuid[]) returning id, entry_id, list_id`, [W, p, o.entry ?? null, o.thread ?? null, o.body, o.mentions ?? []]))[0];
    const open = await say(B, { body: "For everyone" }), quiet = await say(B, { body: "Offer salary band", entry: e, mentions: [M, N] });
    const seen = async (u: string) => (await as(u, `select id from public.crm_comments where record_id = $1::uuid`, [p])).length; eq([await seen(B), await seen(N), await seen(M)], [2, 2, 1], "who sees it"); eq([(await notices(M)).some((n) => n.body.includes("salary")), (await notices(N)).some((n) => n.body.includes("salary") && n.link.endsWith(`#${quiet.id}`))], [false, true], "and who's told, with the way to it");
    await said(say(M, { body: "x", thread: quiet.id }), "CRM_NOT_FOUND", "nor answers one they can't see"); await say(N, { body: "Agreed", thread: quiet.id });
    const counts = (u: string, o: Row) => rpc(u, "crm_comment_counts", { p_ws: W, ...o }); eq([await counts(M, { p_object: objects.people.id }), await counts(N, { p_object: objects.people.id }), await counts(N, { p_list: l.id })].map((c, i) => c[i === 2 ? e : p]), [1, 3, 2], "counts"); await said(counts(M, { p_list: l.id }), "CRM_NOT_FOUND", "a list they can't see"); await said(counts(G, { p_object: objects.people.id }), "CRM_FORBIDDEN", "a guest");
    eq(await rpc(M, "crm_search_activity", { p_ws: W, p_q: "salary" }), [], "nor by searching"); eq((await rpc(N, "crm_search_activity", { p_ws: W, p_q: "salary" })).map((h: Row) => [h.what, h.title]), [["comment", "Comment on Com Ment"]], "who can see it finds it");
    await as(B, `update public.crm_comments set resolved_at = now() where id = $1::uuid`, [quiet.id]); eq((await counts(N, { p_list: l.id }))[e] ?? 0, 0, "a resolved thread doesn't count, replies and all");
    await rpc(B, "crm_delete_entries", { p_list: l.id, p_ids: [e] }); eq([await seen(M), await seen(N)], [1, 3], "off the list, it's still private"); void open;
    await refused(as(N, `update public.crm_comments set list_id = null where id = $1::uuid returning list_id`, [quiet.id]).then((r) => { if (r[0]?.list_id === l.id) throw new Error("permission denied: it stays"); }), "nobody moves it into the open");
    const pub = await rpc(B, "crm_save_list", { p_ws: W, p_list: { name: "Open list", objectId: objects.people.id } }), pe = (await rpc(B, "crm_save_entries", { p_list: pub.id, p_rows: [{ recordId: p }] }))[0].id; await say(B, { body: "Seen by all", entry: pe });
    await rpc(B, "crm_delete_list", { p_id: l.id }); await rpc(B, "crm_delete_list", { p_id: pub.id }); eq((await as(M, `select body from public.crm_comments where record_id = $1::uuid order by body`, [p])).map((r) => r.body), ["For everyone", "Seen by all"], "the lists go: an open one's comments stay, a private one's don't");
  });

  await test(`${tag}: 38, 49 links, names and pictures: a link is a safe address, a picture is on a note of the same record`, async () => {
    const p = await add(B, "people", { name: { first: "File", last: "One" } }), q = await add(B, "people", { name: { first: "File", last: "Two" } });
    const put = (u: string, o: Row) => as(u, `insert into public.crm_files (workspace_id, record_id, name, url, path, note_id, mime, size) values ($1::uuid, $2::uuid, $3, $4, $5, $6::uuid, $7, $8) returning id, url, path, size`, [W, o.record ?? p, o.name ?? "Doc", o.url ?? null, o.path ?? "", o.note ?? null, o.mime ?? "", o.size ?? 5]);
    const f = (await put(B, { url: "https://docs.example/a b".replace(" ", "%20") }))[0]; eq([f.url, f.path, Number(f.size)], ["https://docs.example/a%20b", "", 0], "a link"); await put(B, { url: "https://docs.example/a%20b" });
    for (const url of ["http://docs.example/a", "javascript:alert(1)", "docs.example", "https://"]) { const m = await err(put(B, { url })); ok(/^CRM_INVALID |check constraint/.test(m), `${url}: ${m}`); }
    ok((await err(put(B, {}))) !== "ok", "neither a file nor a link"); eq((await as(M, `update public.crm_files set name = 'Contract' where id = $1::uuid returning name`, [f.id]))[0].name, "Contract", "renamed"); await said(as(M, `update public.crm_files set name = '  ' where id = $1::uuid`, [f.id]), "CRM_REQUIRED", "to nothing"); await refused(as(M, `update public.crm_files set url = 'https://evil.example' where id = $1::uuid`, [f.id]), "its address");
    await share("people", { workspace: 1 }); eq((await as(M, `update public.crm_files set name = 'x' where id = $1::uuid returning 1`, [f.id])).length, 0, "only reading"); await share("people", { workspace: 3 });
    const n = (await as(B, `insert into public.crm_notes (workspace_id, record_id, title) values ($1::uuid, $2::uuid, 'Pic') returning id`, [W, p]))[0].id, path = (r: string) => `${W}/${r}/${uid()}-a.png`;
    await put(B, { note: n, path: path(p), mime: "image/png" }); await said(put(B, { note: n, path: path(p), mime: "image/svg+xml" }), "CRM_INVALID", "an SVG"); await said(put(B, { note: n, path: path(p), mime: "image/png", size: 11 * 1048576 }), "CRM_LIMIT", "too big"); await said(put(B, { record: q, note: n, path: path(q), mime: "image/png" }), "CRM_NOT_FOUND", "another record's note");
    const bin = await num(`select count(*) from public.storage_cleanup where bucket = 'crm-files'`); await as(B, `delete from public.crm_files where id = $1::uuid`, [f.id]); eq(await num(`select count(*) from public.storage_cleanup where bucket = 'crm-files'`), bin, "a link leaves nothing to tidy");
  });

  await test(`${tag}: 43 tasks by whose and when they're due, and how often they repeat`, async () => {
    const day = async (n: number) => (await one(`select to_char(public.crm_today($1::uuid) + $2::int, 'YYYY-MM-DD') as d`, [B, n])).d as string, mk = async (title: string, o: Row) => rpc(B, "crm_save_task", { p_ws: W, p_task: { title, ...o } });
    await mk("late", { dueDate: await day(-1), assigneeId: M }); await mk("now", { dueDate: await day(0), assigneeId: B }); await mk("soon", { dueDate: await day(7), assigneeId: M }); await mk("far", { dueDate: await day(8), assigneeId: B }); const never = await mk("never", { dueDate: null, assigneeId: M });
    const got = async (o: Row) => (await rpc(B, "crm_tasks", { p_ws: W, ...o })).map((x: Row) => x.title).sort();
    eq([await got({ p_due: "overdue" }), await got({ p_due: "today" }), await got({ p_due: "week" }), await got({ p_due: "none" }), await got({ p_assignee: M }), await got({ p_assignee: M, p_due: "week" })], [["late"], ["now"], ["now", "soon"], ["never"], ["late", "never", "soon"], ["soon"]], "each"); await said(got({ p_due: "someday" }), "CRM_INVALID", "not a time");
    eq(never.recurrence, "none", "once"); eq((await mk("never", { id: never.id, recurrence: "weekly" })).recurrence, "weekly", "every week"); eq((await mk("never", { id: never.id, title: "never" })).recurrence, "weekly", "and stays so"); await said(mk("x", { recurrence: "hourly" }), "CRM_INVALID", "not one of them");
    await pg.query(`update public.profiles set notify_prefs = coalesce(notify_prefs, '{}') || '{"timezone": "Pacific/Kiritimati"}' where id = $1::uuid`, [N]); eq(await num(`select (public.crm_today($1::uuid) = (now() at time zone 'Pacific/Kiritimati')::date)::int`, [N]), 1, "their own day"); await pg.query(`update public.profiles set notify_prefs = '{"timezone": "Nowhere/Land"}' where id = $1::uuid`, [N]); ok((await got({})).length === 5 && !!(await rpc(N, "crm_tasks", { p_ws: W, p_due: "today" })), "a place there isn't");
  });

  await test(`${tag}: 14 notices are read, marked unread and removed by whoever they're for, and nobody else`, async () => {
    const id = (await one(`insert into public.crm_notices (workspace_id, user_id, kind, title) values ($1::uuid, $2::uuid, 'mention', 'x') returning id::text as id`, [W, M])).id;
    for (const u of [B, A, O, G, X]) eq([(await as(u, `update public.crm_notices set read_at = now() where id = $1::uuid returning id`, [id])).length, (await as(u, `delete from public.crm_notices where id = $1::uuid returning id`, [id])).length], [0, 0], "someone else's");
    ok((await as(M, `update public.crm_notices set read_at = now() where id = $1::uuid returning read_at`, [id]))[0].read_at, "read"); eq((await as(M, `update public.crm_notices set read_at = null where id = $1::uuid returning read_at`, [id]))[0].read_at, null, "unread again"); await refused(as(M, `update public.crm_notices set title = 'y' where id = $1::uuid`, [id]), "its words"); eq((await as(M, `delete from public.crm_notices where id = $1::uuid returning id`, [id])).length, 1, "removed");
  });

  // ---------- tasks: the team's, never a guest's ----------
  await test(`${tag}: a CRM task is everyone's on the team, whatever it's about, and never a guest's: approvals, kudos, sub-tasks, the bin; what it's about is told only to those who can open it`, async () => {
    await share("deals", { workspace: 0, members: { [N]: 3 } });
    const d = await add(N, "deals", { name: "Shut", stage: "lead" }), t1 = await rpc(N, "crm_save_task", { p_ws: W, p_task: { title: "Ring them", recordIds: [d] , dueDate: "2026-12-30" } });
    const sub = (await one(`insert into public.tasks (user_id, title, workspace_id, project_id, parent_id, assignee_id) select $1::uuid, 'Find the number', workspace_id, project_id, id, assignee_id from public.tasks where id = $2::uuid returning id::text as id`, [N, t1.id])).id;
    const appr = (await one(`insert into public.approvals (task_id, workspace_id, requested_by, title, note) values ($1::uuid, $2::uuid, $3::uuid, 'Ring them', 'why') returning id::text as id`, [t1.id, W, N])).id; await pg.query(`insert into public.approval_reviewers (approval_id, user_id) values ($1::uuid, $2::uuid)`, [appr, M]); await pg.query(`insert into public.kudos (task_id, workspace_id, from_user, to_user) values ($1::uuid, $2::uuid, $3::uuid, $4::uuid)`, [t1.id, W, M, N]);
    const sees = async (u: string) => Object.values((await as(u, `select (select count(*) from public.tasks where id = any ($1::uuid[]))::int as tasks, (select count(*) from public.approvals where id = $2::uuid)::int as approvals, (select count(*) from public.approval_reviewers where approval_id = $2::uuid)::int as reviewers, (select count(*) from public.kudos where task_id = $3::uuid)::int as kudos`, [[t1.id, sub], appr, t1.id]))[0]);
    eq([await sees(N), await sees(M), await sees(O), await sees(G), await sees(X)], [[2, 1, 1, 1], [2, 1, 1, 1], [2, 1, 1, 1], [0, 0, 0, 0], [0, 0, 0, 0]], "who sees what");
    const inCrm = async (u: string) => (await rpc(u, "crm_tasks", { p_ws: W })).filter((x: Row) => x.id === t1.id).map((x: Row) => x.record_ids); eq([await inCrm(N), await inCrm(M)], [[[d]], [[]]], "what it's about");
    eq((await as(M, `select record_id from public.crm_task_links where task_id = $1::uuid`, [t1.id])).length, 0, "nor in the table"); eq((await rpc(M, "crm_search_activity", { p_ws: W, p_q: "ring them" })).map((h: Row) => [h.id, h.record_ids]), [[t1.id, []]], "nor in what's found");
    await rpc(M, "crm_save_task", { p_ws: W, p_task: { id: t1.id, recordIds: [], dueDate: "2026-12-31" } }); eq((await all(`select record_id::text as r from public.crm_task_links where task_id = $1::uuid`, [t1.id])).map((x) => x.r), [d], "a teammate may change it, but not take off what they can't see");
    eq(await all(`select user_id::text as u, hidden from public.crm_svc_tasks_for($1::uuid[], $2::uuid[]) order by hidden, user_id::text`, [[M, G], [t1.id]]), [{ u: M, hidden: false }, { u: G, hidden: true }], "Kanbo's emails about it");
    await rpc(M, "crm_delete_task", { p_ws: W, p_id: t1.id }); const bin = async (u: string) => (await as(u, `select id from public.trash where item_id = $1::uuid`, [t1.id])).length; eq([await bin(M), await bin(N), await bin(G)], [1, 1, 0], "in the bin");
    await share("deals", { workspace: 3 });
    // approvals and kudos of a team's own projects, guests' included, are where they were
    const plain = (await one(`insert into public.tasks (user_id, title, workspace_id, project_id, assignee_id) values ($1::uuid, 'Client work', $2::uuid, 'none', '') returning id::text as id`, [O, W])).id; await pg.query(`insert into public.kudos (task_id, workspace_id, from_user, to_user) values ($1::uuid, $2::uuid, $3::uuid, $4::uuid)`, [plain, W, M, N]);
    const own = async (u: string) => [(await as(u, `select id from public.tasks where id = $1::uuid`, [plain])).length, (await as(u, `select id from public.kudos where task_id = $1::uuid`, [plain])).length]; eq(await own(M), [1, 1], "a teammate"); const g = await own(G); eq(g[0], g[1], "a guest: as the task");
    // a repeating task's next one has its checklist too, unticked
    const rep = await rpc(N, "crm_save_task", { p_ws: W, p_task: { title: "Every week", recordIds: [], dueDate: "2026-12-30", recurrence: "weekly" } }); await pg.query(`insert into public.subtasks (task_id, title, done, position) values ($1::uuid, 'Ring', true, 3)`, [rep.id]); await rpc(N, "crm_save_task", { p_ws: W, p_task: { id: rep.id, done: true } });
    eq(await all(`select s.title, s.done, s.position from public.subtasks s join public.tasks t on t.id = s.task_id where t.title = 'Every week' and t.id <> $1::uuid`, [rep.id]), [{ title: "Ring", done: false, position: 3 }], "its checklist, to do again");
    await pg.query(`delete from public.tasks where workspace_id = $1::uuid`, [W]);
  });

  // ---------- what one person can learn, or spoil, for the others ----------
  await test(`${tag}: words shared by their subject alone are neither found nor quoted in a search; whoever has them in full still finds them`, async () => {
    const p = await add(B, "people", { name: { first: "Low", last: "Voice" } }), i = await rpc(B, "crm_log_activity", { p_ws: W, p_activity: { kind: "other", title: "Quick chat", body: "the salary is umbrella 90k", recordIds: [p] } });
    await role("service_role", `update public.crm_interactions set share = 'subject', share_with = array[$2::uuid] where id = $1::uuid`, [i.id, N]);
    const find = async (u: string, q: string): Promise<Row[]> => (await rpc(u, "crm_search_activity", { p_ws: W, p_q: q })).map((h: Row) => h.snippet);
    eq([await find(M, "umbrella"), await find(M, "quick umbrella"), await find(M, "quick chat")], [[], [], [""]], "Max knows its title"); eq([await find(B, "umbrella"), await find(N, "umbrella")], [["the salary is umbrella 90k"], ["the salary is umbrella 90k"]], "who wrote it, and who it's shared with");
    await role("service_role", `update public.crm_interactions set share = 'full' where id = $1::uuid`, [i.id]); eq((await find(M, "umbrella")).length, 1, "shared in full");
  });
  await test(`${tag}: a teammate's edit doesn't take off a note what they can't see is on it`, async () => {
    await share("deals", { workspace: 0, members: { [N]: 3 } }); const p = await add(B, "people", { name: { first: "Linked", last: "Note" } }), d = await add(N, "deals", { name: "Hush", stage: "lead" }), p2 = await add(B, "people", { name: { first: "Also", last: "On" } });
    const n = (await as(N, `insert into public.crm_notes (workspace_id, record_id, title, linked_ids) values ($1::uuid, $2::uuid, 'n', array[$3::uuid, $4::uuid]) returning id`, [W, p, d, p2]))[0].id, on = async () => (await one(`select linked_ids::text[] as x from public.crm_notes where id = $1::uuid`, [n])).x.sort();
    await as(M, `update public.crm_notes set linked_ids = '{}' where id = $1::uuid`, [n]); eq(await on(), [d], "Max took off the one he can see"); await as(N, `update public.crm_notes set linked_ids = '{}' where id = $1::uuid`, [n]); eq(await on(), [], "Nia took off both"); await share("deals", { workspace: 3 });
  });
  await test(`${tag}: whoever made a sequence, workflow or dashboard stops seeing it once it's shut to them`, async () => {
    for (const [tb, path] of [["crm_sequences", "sequences"], ["crm_workflows", "workflows"], ["crm_dashboards", "reports"]]) {
      const x = (await as(M, `insert into public.${tb} (workspace_id, name, access) values ($1::uuid, 'Mine', '{"workspace": 0}') returning id, access`, [W]))[0], sees = async (u: string) => (await as(u, `select id from public.${tb} where id = $1::uuid`, [x.id])).length, opens = async (u: string) => { await pg.query(`delete from public.crm_notices where link = $1`, [`/crm/${path}/${x.id}`]); const id = (await one(`insert into public.crm_notices (workspace_id, user_id, kind, title, link) values ($1::uuid, $2::uuid, 'shared', 'x', $3) returning id`, [W, u, `/crm/${path}/${x.id}`])).id; return (await svc("crm_svc_notices_out", { p_user: u, p_ids: [id] })).length; };
      eq([x.access.members, await sees(M), await sees(B), await opens(M)], [{ [M]: 3 }, 1, 0, 1], `${path}: its maker's from the first moment`);
      await as(A, `update public.${tb} set access = '{"workspace": 0, "members": {}}' where id = $1::uuid`, [x.id]); eq([await sees(M), await sees(A), await opens(M)], [0, 1, 0], `${path}: an admin shut it`);
      await pg.query(`delete from public.${tb} where id = $1::uuid`, [x.id]);
    }
    await pg.query(`delete from public.crm_notices where workspace_id = $1::uuid and title = 'x'`, [W]);
  });
  await test(`${tag}: nobody uses up everybody's prompts, views, templates or sequences: so many each`, async () => {
    const fill = (tb: string, n: number, cols = "name", vals = "'x'") => pg.query(`insert into public.${tb} (workspace_id, created_by, ${cols}) select $1::uuid, $2::uuid, ${vals} from generate_series(1, ${n})`, [W, M]);
    await pg.query(`delete from public.crm_prompts where workspace_id = $1::uuid`, [W]); await fill("crm_prompts", 200, "title, text", "'x', 'y'");
    await said(as(M, `insert into public.crm_prompts (workspace_id, title, text) values ($1::uuid, 'x', 'y')`, [W]), "CRM_LIMIT", "Max's 201st prompt"); eq(await err(as(B, `insert into public.crm_prompts (workspace_id, title, text) values ($1::uuid, 'x', 'y')`, [W])), "ok", "Bob's first");
    await fill("crm_sequences", 200); await said(as(M, `insert into public.crm_sequences (workspace_id, name) values ($1::uuid, 'x')`, [W]), "CRM_LIMIT", "Max's 201st sequence"); eq(await err(as(B, `insert into public.crm_sequences (workspace_id, name) values ($1::uuid, 'x')`, [W])), "ok", "Bob's first");
    eq(await all(`select tgrelid::regclass::text as t from pg_trigger where tgname = 'crm_b_few' order by 1`).then((r) => r.map((x) => x.t)), ["crm_call_templates", "crm_dashboards", "crm_email_templates", "crm_note_templates", "crm_prompts", "crm_sequences", "crm_views", "crm_workflows"], "what's counted");
    eq(await num(`select count(*) from (select 1 from public.crm_prompts where workspace_id = $1::uuid and created_by is null) x`, [W]), 0, "nobody's"); for (const tb of ["crm_prompts", "crm_sequences"]) await pg.query(`delete from public.${tb} where workspace_id = $1::uuid`, [W]);
  });

  // ---------- finding things ----------
  await test(`${tag}: 5 records by web address, job title, town and their own id`, async () => {
    const has = (k: string) => ok(!!attr[k], `there's a ${k}`); has("people.job_title"); has("companies.domains");
    const sites = Object.values(attr).filter((a) => a.type === "url"), where = Object.values(attr).find((a) => a.type === "location" && a.parent === "companies"), linked = sites.find((a) => a.parent === "people");
    const who = (await rpc(B, "crm_save_records", { p_ws: W, p_object: objects.people.id, p_rows: [{ values: { [attr["people.name"].id]: { first: "Zoë", last: "Quill" }, [attr["people.job_title"].id]: "Chief Astronomer", ...(linked ? { [linked.id]: "https://www.linkedin.com/in/zoequill" } : {}) } }] })).saved[0].id;
    const other = (await rpc(B, "crm_save_records", { p_ws: W, p_object: objects.people.id, p_rows: [{ values: { [attr["people.name"].id]: { first: "Yan", last: "Quell" }, ...(linked ? { [linked.id]: "https://www.linkedin.com/in/yan" } : {}) } }] })).saved[0].id;
    const co = await add(B, "companies", { name: "Observatory", domains: ["starry.example"], ...(where ? { [where.slug]: { city: "Reykjavik", country: "IS" } } : {}) });
    const find = async (q: string, u = M) => (await rpc(u, "crm_search", { p_ws: W, p_q: q })).map((r: Row) => r.id);
    eq([await find("astronomer"), await find("zoe chief"), await find(who), await find(`  ${co} `)], [[who], [who], [who], [co]], "job title, and with a name, and ids"); eq([await find("https://www.starry.example/about?x=1"), await find("starry.example"), await find("http://starry.example/")], [[co], [co], [co]], "a pasted address");
    if (linked) { eq(await find("https://linkedin.com/in/zoequill/"), [who], "one person's page"); eq(await find("www.linkedin.com/in/yan?trk=1"), [other], "never everyone on that site"); } if (where) eq(await find("reykjavik"), [co], "a town");
    await share("companies", { workspace: 0 }); eq([await find("starry.example"), await find(co), await find("reykjavik")], [[], [], []], "not what they can't open"); await share("companies", { workspace: 3 });
    await rpc(B, "crm_save_records", { p_ws: W, p_object: objects.people.id, p_rows: [{ id: who, values: { [attr["people.job_title"].id]: "Baker" } }] }); eq([await find("astronomer"), await find("baker")], [[], [who]], "it follows a change");
  });

  await test(`${tag}: a match in a record's own name before one in an address, whatever kind of record: full, how it starts, inside; "&" is "and"`, async () => {
    const who = async (first: string, last: string, email: string) => (await rpc(B, "crm_save_records", { p_ws: W, p_object: objects.people.id, p_rows: [{ values: { [attr["people.name"].id]: first ? { first, last } : null, [attr["people.email_addresses"].id]: [email] } }] })).saved[0];
    await add(B, "companies", { name: "Wharf & Moss", domains: ["wharfandmoss.example"] }); await who("Bo", "Li", "bo@wharfandmoss.example"); await who("", "", "post@wharfandmoss.example"); await add(B, "deals", { name: "Wharf and Moss fit-out", stage: "lead" }); await add(B, "companies", { name: "Old Wharf Mossley" }); await add(B, "companies", { name: "Å&Z Tïles" });
    const find = async (q: string) => (await rpc(M, "crm_search", { p_ws: W, p_q: q })).map((r: Row) => r.name);
    const co = "Wharf & Moss", deal = "Wharf and Moss fit-out", old = "Old Wharf Mossley", bo = "Bo Li", post = "post@wharfandmoss.example";
    eq(await find("wha mos"), [co, old, deal, bo, post], "two half words");
    eq([await find("Wharf & Moss"), await find("wharf and moss")], [[co, deal], [co, deal, bo, post]], "the whole name, either way");
    eq([await find("wharf"), (await find("moss")).slice(3)], [[co, deal, old, bo, post], [bo, post]], "one word");
    eq([(await find("wharfandmoss.example"))[0], await find("bo@wharfandmoss.example"), await find("post@wharfandmoss.example")], [co, [bo], [post]], "a website is the company, a whole address the person");
    eq([await find("a and z"), await find("a&z"), await find("a & z tiles")].map((x) => x[0]), ["Å&Z Tïles", "Å&Z Tïles", "Å&Z Tïles"], "with and without accents, and spaces");
    eq([await find("w&m"), await find("&&&")], [[co, deal], []], "initials; nothing to look for");
  });

  await test(`${tag}: names a slip or two from what was typed, when asked: closest first, none that's found anyway, only what they can open`, async () => {
    for (const name of ["Thistledown Foods", "Thistledwon & Sons", "Whistledown Dental", "Thistle Row"]) await add(B, "companies", { name });
    const near = async (q: string, u = M, o: Row = {}) => (await rpc(u, "crm_search", { p_ws: W, p_q: q, p_near: true, ...o })).map((r: Row) => r.name);
    eq(await near("thistledonw"), ["Thistledown Foods", "Thistledwon & Sons", "Whistledown Dental"], "two swapped, then two slips, then a wrong first letter too");
    eq([(await rpc(M, "crm_search", { p_ws: W, p_q: "thistledown" })).map((r: Row) => r.name), await near("Thistledown")], [["Thistledown Foods"], ["Thistledwon & Sons", "Whistledown Dental"]], "what the search finds isn't offered again");
    eq([await near("Sons, Thistledown"), await near("thistledown bakery"), await near("thistledown", M, { p_limit: 1 }), await near("thistledown", M, { p_objects: [objects.people.id] })], [["Thistledwon & Sons"], [], ["Thistledwon & Sons"], []], "every word, as many as asked for, where asked");
    eq([await near(""), await near("sno"), await near("%%%%%"), await near("🙂🙂🙂🙂🙂")], [[], [], [], []], "nothing to guess from");
    await share("companies", { workspace: 0 }); eq(await near("thistledonw"), [], "not what they can't open"); await share("companies", { workspace: 3 });
    // the same rule on both sides, and the letters it looks at first never rule out a name it would have offered
    let seed = 7; const pick = (n: number) => { seed = (seed + 0x6d2b79f5) | 0; let x = Math.imul(seed ^ (seed >>> 15), 1 | seed); x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x; return ((x ^ (x >>> 14)) >>> 0) % n; }, letter = () => "abcde"[pick(5)];
    const pairs = Array.from({ length: 1500 }, () => {
      const word = Array.from({ length: 3 + pick(14) }, letter), typed = [...word];
      for (let k = pick(4); k > 0; k--) { const at = pick(typed.length + 1), what = pick(4); if (what === 0) typed.splice(at, 0, letter()); else if (what === 1) typed.splice(at, 1); else if (what === 2) typed.splice(at, 1, letter()); else if (at > 0 && at < typed.length) [typed[at - 1], typed[at]] = [typed[at], typed[at - 1]]; }
      return [typed.slice(0, pick(3) ? 99 : 6).join(""), word.join("")] as const;
    }).filter(([typed]) => typed);
    const got = await one<{ far: (number | null)[]; kept: boolean }>(`select array_agg(s.far order by x.n) as far, bool_and(s.far is null or length(translate(x.a, x.b, '')) <= case when length(x.a) < 4 then 0 when length(x.a) < 8 then 1 else 2 end) as kept
      from unnest($1::text[], $2::text[]) with ordinality x(a, b, n) cross join lateral (select public.crm_slips(x.a, x.b) as far) s`, [pairs.map((x) => x[0]), pairs.map((x) => x[1])]);
    const want = pairs.map(([a, b]) => slips(a, b)); eq(got.far.map((n, i) => (n === want[i] ? null : [...pairs[i], n, want[i]])).filter(Boolean), [], "the app's own rule says the same"); ok(got.kept, "no letter ruled one out"); const many = [0, 1, 2, null].map((n) => want.filter((x) => x === n).length); ok(many.every((n) => n > 100), `some of each: ${many}`);
    await pg.query(`delete from public.crm_records where workspace_id = $1::uuid and name = any ($2::text[])`, [W, ["Thistledown Foods", "Thistledwon & Sons", "Whistledown Dental", "Thistle Row"]]);
  });

  await test(`${tag}: 23 searching what was written: notes, comments, tasks, calls, activity, and titles of email they may know`, async () => {
    const p = await add(B, "people", { name: { first: "Find", last: "Me" } }), d = await add(A, "deals", { name: "Shut", stage: "lead" });
    await as(B, `insert into public.crm_notes (workspace_id, record_id, title, text) values ($1::uuid, $2::uuid, 'Plan', 'the zebra crossing is 100% done_here')`, [W, p]); await as(A, `insert into public.crm_notes (workspace_id, record_id, title, text) values ($1::uuid, $2::uuid, 'Shut', 'zebra too')`, [W, d]);
    await rpc(B, "crm_save_task", { p_ws: W, p_task: { title: "Feed the zebra", recordIds: [p] } }); await rpc(B, "crm_log_activity", { p_ws: W, p_activity: { kind: "other", title: "Zoo", body: "saw a zebra", recordIds: [p] } });
    const ring = await rpc(B, "crm_log_activity", { p_ws: W, p_activity: { kind: "call", title: "Zebra call", recordIds: [p] } }); const page = (await as(B, `insert into public.crm_calls (workspace_id, title, transcript, record_ids, interaction_id) values ($1::uuid, 'Zebra call', 'stripes', array[$2::uuid], $3::uuid) returning id`, [W, p, ring.id]))[0].id;
    const shown = await synced(B, box, { title: "Zebra order", share: "subject", on: [p] }), hid = await synced(B, box, { title: "Zebra secret", share: "metadata", on: [p] });
    const find = async (u: string, q: string, o: Row = {}): Promise<Row[]> => await rpc(u, "crm_search_activity", { p_ws: W, p_q: q, ...o }), kinds = (h: Row[]) => h.map((x) => x.what).sort();
    await share("deals", { workspace: 0, members: { [A]: 3 } }); eq(kinds(await find(M, "zebra")), ["activity", "call", "email", "note", "task"], "one of each"); eq(kinds(await find(A, "ZEBRA")), ["activity", "call", "email", "note", "note", "task"], "an admin of the deal, its note too, and no hidden subject"); await share("deals", { workspace: 3 });
    eq((await find(M, "zebra", { p_what: ["email"] })).map((h) => h.id), [shown], "the subject they may know"); eq((await find(B, "secret")).map((h) => h.id), [hid], "its owner finds it"); eq((await find(M, "stripes")).map((h) => [h.what, h.id]), [["call", page]], "what was said in a call");
    eq([(await find(M, "100%")).length, (await find(M, "10_%")).length, (await find(M, "done_here")).length, (await find(M, "zebra crossing")).length, (await find(M, " ")).length, (await find(M, "zebra", { p_limit: 2 })).length, (await find(M, "zebra", { p_record: p, p_what: ["note"] })).length], [1, 0, 1, 1, 0, 2, 1], "signs, words and limits");
    const hit = (await find(M, "crossing"))[0]; eq([hit.title, hit.snippet, hit.record_ids, hit.user_id], ["Plan", "the zebra crossing is 100% done_here", [p], B], "what it says"); for (const u of [G, X]) await said(find(u, "zebra"), "CRM_FORBIDDEN", "outsiders");
  });
}
