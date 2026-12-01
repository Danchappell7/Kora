// ============================================================
// KANBO — 0060, email in Kanbo, attacked on the real migrations (PGlite).
//
// emailSuite(pg, files, t) runs on a database built from `files`. When 0060
// isn't among them it applies 0060 itself, first snapshotting every policy,
// trigger, grant and function body that was already there, and checks 0060
// changed none of them. It makes its own small world (a business with an
// owner, an admin, a member, a guest, a suspended member, a person who left,
// an outsider with a business of their own) and checks the gate, settings,
// extra addresses, the place for forwarded mail, the business switch, the
// outbound rules and caps, the Reply-To address, who reads a thread (RLS),
// recording and idempotency, held mail, held replies, deleting, the Inbox
// notices, the bin and housekeeping. With 0058 in, it checks the email
// person checks equal 0058's own with the switch off and on. Last, the undo
// file removes exactly 0060, and 0060 goes back in.
// ============================================================
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { applyFile, asPerson, makeUser, migrationSql, type Pg } from "./harness.ts";
import type { Checks } from "./projectAccess.ts";

type Row = Record<string, unknown>;
const EMAIL_TABLES = ["email_config", "email_workspace_settings", "email_prefs", "email_tokens", "email_senders",
  "email_conversations", "task_emails", "email_inbound_log", "email_suppressions"];
const DOMAIN = "reply.kanbo.co.uk";

export interface EmailWorld {
  O: string; A: string; M: string; G: string; S: string; R: string; X: string;
  W: string; W2: string; W3: string; PW: string; TW: string; TP: string; TX: string; TB: string;
}

/** A small world for the email suites (used by emailFunctions.ts too). */
export async function emailWorld(pg: Pg, tag: string): Promise<EmailWorld> {
  const one = async (sql: string, p: unknown[] = []) => (await pg.query<{ id: string }>(sql, p)).rows[0].id;
  const person = async (k: string, first: string) => {
    const id = await makeUser(pg, `${k}.${tag}@example.org`, first);
    await pg.query(`update public.profiles set approved = true, first_name = $2 where id = $1::uuid`, [id, first]);
    await pg.query(`update auth.users set email_confirmed_at = now() where id = $1::uuid`, [id]);
    return id;
  };
  const O = await person("o", "Oona"), A = await person("a", "Ari"), M = await person("m", "Meg"), G = await person("g", "Gail");
  const S = await person("s", "Sid"), R = await person("r", "Rex"), X = await person("x", "Xan");
  const ws = (name: string, owner: string, days: number) =>
    one(`insert into public.workspaces (name, owner_id, created_at) values ($1, $2::uuid, now() - make_interval(days => $3)) returning id::text as id`, [name, owner, days]);
  const W = await ws(`Mailers ${tag}`, O, 10), W2 = await ws(`Yonder ${tag}`, X, 10), W3 = await ws(`Fresh ${tag}`, O, 1);
  // (as if each business had been made that many days ago: 0060 notes the day itself, not created_at)
  await pg.query(`update public.email_workspace_settings s set first_seen_at = w.created_at from public.workspaces w
                   where w.id = s.workspace_id and w.id in ($1::uuid, $2::uuid, $3::uuid)`, [W, W2, W3]);
  const member = (w: string, u: string, role: string) => pg.query(
    `insert into public.workspace_members (workspace_id, user_id, email, name, role, status) values ($1::uuid, $2::uuid, $3, 'x', $4, 'active')`,
    [w, u, `${u.slice(0, 8)}@example.org`, role]);
  await member(W, O, "owner"); await member(W, A, "admin"); await member(W, M, "member"); await member(W, G, "guest"); await member(W, S, "member");
  await member(W2, X, "owner"); await member(W3, O, "owner");
  await pg.query(`update public.profiles set suspended = true where id = $1::uuid`, [S]);
  const PW = await one(`insert into public.projects (user_id, owner_id, name, workspace_id) values ($1::uuid, $1::uuid, 'Mail project', $2::uuid) returning id::text as id`, [O, W]);
  const task = (by: string, title: string, project: string, assignee: string, w: string | null) =>
    one(`insert into public.tasks (user_id, title, status, priority, project_id, assignee_id, workspace_id) values ($1::uuid, $2, 'todo', 'medium', $3, $4, $5::uuid) returning id::text as id`,
      [by, title, project, assignee, w]);
  const TW = await task(O, "Mail task", PW, M, W);
  const TB = await task(O, "Bin task", PW, M, W);
  const TP = await task(O, "Own task", "p-personal", O, null);
  const PX = await one(`insert into public.projects (user_id, owner_id, name, workspace_id) values ($1::uuid, $1::uuid, 'Theirs', $2::uuid) returning id::text as id`, [X, W2]);
  const TX = await task(X, "Their task", PX, X, W2);
  return { O, A, M, G, S, R, X, W, W2, W3, PW, TW, TP, TX, TB };
}

export async function emailSuite(pg: Pg, files: string[], t: Checks): Promise<void> {
  const { test, ok } = t;
  // (objects compared with their keys in order: jsonb doesn't keep the order they were written in)
  const canon = (v: unknown): unknown => Array.isArray(v) ? v.map(canon)
    : v && typeof v === "object" ? Object.fromEntries(Object.keys(v as Row).sort().map((k) => [k, canon((v as Row)[k])])) : v;
  const eq = (a: unknown, b: unknown, what?: string) => t.eq(canon(a), canon(b), what);
  const q = async <T = Row>(sql: string, p: unknown[] = []) => (await pg.query<T>(sql, p)).rows;
  const one = async <T = Row>(sql: string, p: unknown[] = []) => (await pg.query<T>(sql, p)).rows[0];
  const as = <T = Row>(who: string, sql: string, p: unknown[] = []) => asPerson<T>(pg, who, sql, p);
  const rpc = async (who: string, sql: string, p: unknown[] = []) => (await as<{ r: Record<string, unknown> }>(who, `select ${sql} as r`, p))[0].r;
  const err = async (pr: Promise<unknown>): Promise<string> => { try { await pr; return "ok"; } catch (e) { return String((e as Error).message); } };
  const anon = (sql: string) => err(pg.transaction(async (tx) => { await tx.query(`set local role anon`); await tx.query(sql); }));
  const clearRates = () => pg.query(`delete from public.rate_limits where key like 'kanbo:email:%'`);
  const has0058 = (await one<{ ok: boolean }>(`select to_regprocedure('public.user_can_see_task(uuid,uuid)') is not null as ok`))!.ok;
  const verifySql = (file: string, dir = "migrations") => {
    const src = dir === "migrations" ? migrationSql(file) : readRollback(file);
    const m = src.slice(src.lastIndexOf("-- VERIFY")).match(/\n(-- select\n(?:--[^\n]*\n)*?--[^\n]*;)\n/);
    if (!m) throw new Error(`no VERIFY block in ${file}`);
    return m[1].split("\n").map((l) => l.replace(/^-- ?/, "")).join("\n");
  };

  async function snapshot() {
    const notOurs = `not in (${EMAIL_TABLES.map((x) => `'${x}'`).join(", ")})`;
    const col = async (sql: string) => (await q<{ k: string }>(sql)).map((r) => r.k);
    return {
      policies: await col(`select concat_ws(' | ', tablename, policyname, cmd, roles::text, qual, with_check) as k from pg_policies where schemaname = 'public' and tablename ${notOurs} order by 1`),
      // (0060's one trigger on a table it didn't make, trg_email_workspace_since, is checked on its own)
      triggers: await col(`select concat_ws(' | ', c.relname, t.tgname, pg_get_triggerdef(t.oid)) as k from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace
                            where not t.tgisinternal and n.nspname in ('public', 'auth') and c.relname ${notOurs} and t.tgname <> 'trg_email_workspace_since' order by 1`),
      grants: await col(`select concat_ws(' | ', table_name, grantee, privilege_type) as k from information_schema.role_table_grants where table_schema = 'public' and table_name ${notOurs} order by 1`),
      functions: await col(`select p.proname || '(' || oidvectortypes(p.proargtypes) || ') ' || md5(p.prosrc) || ' ' || coalesce(p.proacl::text, '') as k
                             from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname not like 'email\\_%' order by 1`),
      publication: await col(`select tablename as k from pg_publication_tables where pubname = 'supabase_realtime' and tablename ${notOurs} order by 1`),
    };
  }
  const sameAs = async (before: Awaited<ReturnType<typeof snapshot>>, what: string) => {
    const now = await snapshot();
    for (const k of Object.keys(before) as (keyof typeof before)[]) {
      const d = [...before[k].filter((x) => !now[k].includes(x)).map((x) => `- ${x}`), ...now[k].filter((x) => !before[k].includes(x)).map((x) => `+ ${x}`)];
      if (d.length) throw new Error(`${what}: ${k} changed: ${d.slice(0, 4).join(" ; ")}`);
    }
  };

  // ------------------------------------------------------------ install
  let before: Awaited<ReturnType<typeof snapshot>> | null = null;
  if (!files.some((f) => f.startsWith("0060"))) {
    before = await snapshot();
    // (outside test(): nothing after this means anything if it doesn't go in)
    try { await applyFile(pg, "0060_email.sql"); } catch (e) { throw new Error(`0060 didn't apply: ${(e as Error).message}`); }
    await test("0060: installs on a database without it, and changes nothing that was already there", async () => {
      await sameAs(before!, "after 0060");
      const extra = await q<{ k: string }>(`select c.relname || ' ' || t.tgname as k from pg_trigger t join pg_class c on c.oid = t.tgrelid
                                             where not t.tgisinternal and t.tgname like '%email%' and c.relname not like 'email\\_%' and c.relname <> 'task_emails'`);
      eq(extra.map((r) => r.k), ["workspaces trg_email_workspace_since"], "its one trigger on another table: after a business is made");
      eq((await one<{ n: number }>(`select count(*)::int as n from public.workspaces w left join public.email_workspace_settings s on s.workspace_id = w.id where s.first_seen_at is null`))!.n, 0,
        "every business already there has its day noted");
    });
  }
  const verify = verifySql("0060_email.sql");
  const allTrue = async (sql: string, what: string) => {
    const r = await one<Row>(sql);
    const bad = Object.entries(r ?? {}).filter(([, v]) => v !== true).map(([k]) => k);
    eq(bad, [], what);
  };
  await test("0060: VERIFY is all true, run twice", async () => {
    await allTrue(verify, "VERIFY");
    const s1 = await snapshot();
    await applyFile(pg, "0060_email.sql");
    await applyFile(pg, "0060_email.sql");
    await sameAs(s1, "0060 twice");
    await allTrue(verify, "VERIFY again");
    eq((await one<{ n: number }>(`select count(*)::int as n from public.schema_migrations where version = '0060'`))!.n, 1, "recorded once");
  });
  await test("0060: a business that was already there counts from its created date, never before its owner's account was made", async () => {
    const tag = Date.now().toString(36);
    const fresh = await makeUser(pg, `fresh.${tag}@example.org`, "Fay");
    const old = await makeUser(pg, `old.${tag}@example.org`, "Oli");
    await q(`update auth.users set created_at = now() - interval '60 days' where id = $1::uuid`, [old]);
    const ws = async (owner: string, days: number) => (await one<{ id: string }>(
      `insert into public.workspaces (name, owner_id, created_at) values ('Before ${tag}', $1::uuid, now() - make_interval(days => $2)) returning id::text as id`, [owner, days]))!.id;
    const backdated = await ws(fresh, 400), real = await ws(old, 20), future = await ws(old, -30);
    // as if they were made before 0060 went in
    await q(`delete from public.email_workspace_settings where workspace_id in ($1::uuid, $2::uuid, $3::uuid)`, [backdated, real, future]);
    await applyFile(pg, "0060_email.sql");
    const age = async (id: string) => (await one<{ d: number }>(`select round(extract(epoch from now() - first_seen_at) / 86400)::int as d from public.email_workspace_settings where workspace_id = $1::uuid`, [id]))!.d;
    eq(await age(backdated), 0, "backdated by its new owner: from the owner's account, so still new");
    eq(await age(real), 20, "an older owner's business: its own created date");
    eq(await age(future), 0, "never after now");
    eq((await one<{ b: Row }>(`select public.email_business_json($1::uuid) as b`, [backdated]))!.b.oldEnough, false, "the 7-day rule still holds");
    await q(`update public.email_workspace_settings set first_seen_at = now() - interval '3 days' where workspace_id = $1::uuid`, [backdated]);
    await applyFile(pg, "0060_email.sql");
    eq(await age(backdated), 3, "running it again keeps a day already noted");
    await q(`delete from public.workspaces where id in ($1::uuid, $2::uuid, $3::uuid)`, [backdated, real, future]);
  });
  // a clean start (the suite may run more than once on one database)
  await pg.query(`update public.email_config set enabled = true, outbound_enabled = true, ready_at = null, daily_send_cap = 90`);
  await clearRates();
  const w = await emailWorld(pg, `e${Date.now().toString(36)}`);

  // ------------------------------------------------------------ the gate
  await test("0060 gate: off until the hello@ test marks the right domain ready; off again with the switch, and for a suspended person; not for anon", async () => {
    eq((await rpc(w.M, `public.email_status()`)).on, false, "before the test email");
    eq(await err(as(w.M, `select public.email_my_settings()`)), "email is off", "settings refused while off");
    await q(`select public.email_mark_ready('evil.example.org')`);
    eq((await rpc(w.M, `public.email_status()`)).ready, false, "the wrong domain changes nothing");
    const r = await one<{ r: Row }>(`select public.email_mark_ready($1) as r`, [DOMAIN.toUpperCase()]);
    eq(r!.r.on, true, "the right domain");
    eq((await rpc(w.M, `public.email_status()`)).on, true, "on");
    eq((await rpc(w.S, `public.email_status()`)).on, false, "suspended");
    await q(`update public.email_config set enabled = false`);
    eq((await rpc(w.M, `public.email_status()`)).on, false, "switched off");
    eq(await err(as(w.M, `select public.email_my_settings()`)), "email is off", "settings refused");
    await q(`update public.email_config set enabled = true`);
    ok(/permission denied/.test(await anon(`select public.email_status()`)), "anon can't ask");
    ok(/permission denied/.test(await anon(`select public.email_my_settings()`)), "anon can't read settings");
  });

  // ------------------------------------------------------------ settings
  await test("0060 settings: one private address each, made on first use; regenerating revokes the old one (10 a day); nobody reads tokens", async () => {
    const s1 = await rpc(w.M, `public.email_my_settings()`);
    ok(new RegExp(`^task-[0-9a-f]{32}@${DOMAIN.replace(/\./g, "\\.")}$`).test(String(s1.address)), "address shape");
    eq((await rpc(w.M, `public.email_my_settings()`)).address, s1.address, "stable");
    const o = await rpc(w.O, `public.email_my_settings()`);
    ok(o.address !== s1.address, "each person their own");
    eq(s1.place, { workspaceId: null, projectId: "p-personal" }, "Personal by default");
    eq(s1.placeOk, true, "Personal takes tasks");
    const s2 = await rpc(w.M, `public.email_regenerate_address()`);
    ok(s2.address !== s1.address, "a new address");
    const oldTok = String(s1.address).slice(5, 37);
    eq(((await one<{ r: Row }>(`select public.email_resolve($1) as r`, [oldTok]))!.r).revoked, true, "the old one is revoked");
    for (let i = 0; i < 9; i++) await as(w.M, `select public.email_regenerate_address()`);
    eq(await err(as(w.M, `select public.email_regenerate_address()`)), "too many", "the 11th in a day");
    for (const tb of ["email_tokens", "email_prefs", "email_senders", "email_inbound_log", "email_config", "email_suppressions", "email_workspace_settings"]) {
      ok(/permission denied/.test(await err(as(w.M, `select * from public.${tb}`))), `${tb} unreadable`);
    }
    ok(/permission denied/.test(await err(as(w.M, `select public.email_resolve($1)`, [oldTok]))), "service functions refused");
  });

  await test("0060 extra addresses: never another account's login or another person's verified address; one link a day per address across accounts; links expire", async () => {
    await clearRates();
    eq(await err(q(`select public.email_add_sender($1::uuid, $2)`, [w.M, "not-an-address"])), "email: invalid", "not an address");
    const login = (await one<{ e: string }>(`select email as e from auth.users where id = $1::uuid`, [w.O]))!.e;
    eq(await err(q(`select public.email_add_sender($1::uuid, $2)`, [w.M, login])), "email: already", "another account's login");
    const addr = `meg.alt.${w.W.slice(0, 6)}@example.net`;
    const r = (await one<{ r: Row }>(`select public.email_add_sender($1::uuid, $2) as r`, [w.M, addr]))!.r;
    ok(/^[0-9a-f]{32}$/.test(String(r.token)), "a token to email");
    eq((await one<{ h: string }>(`select verify_hash as h from public.email_senders where id = $1::uuid`, [r.id]))!.h.length, 64, "only its hash kept");
    eq(await err(q(`select public.email_add_sender($1::uuid, $2)`, [w.A, addr])), "email: rate_limited", "one link a day per address");
    eq(await err(as(w.M, `select public.email_confirm_sender($1)`, ["f".repeat(32)])), "link not valid", "a wrong token");
    eq(await err(as(w.A, `select public.email_confirm_sender($1)`, [r.token])), "link not valid", "someone else's token");
    eq((await rpc(w.M, `public.email_confirm_sender($1)`, [r.token])).address, addr, "confirmed");
    await clearRates();
    eq(await err(q(`select public.email_add_sender($1::uuid, $2)`, [w.A, addr])), "email: already", "verified by someone else");
    const res = (await one<{ r: Row }>(`select public.email_resolve($1) as r`, [String((await rpc(w.M, `public.email_my_settings()`)).address).slice(5, 37)]))!.r;
    ok((res.addresses as string[]).includes(addr), "the address counts as Meg's");
    const late = (await one<{ r: Row }>(`select public.email_add_sender($1::uuid, $2) as r`, [w.M, `late.${w.W.slice(0, 6)}@example.net`]))!.r;
    await q(`update public.email_senders set verify_sent_at = now() - interval '25 hours' where id = $1::uuid`, [late.id]);
    eq(await err(as(w.M, `select public.email_confirm_sender($1)`, [late.token])), "link expired", "expired");
    eq(((await rpc(w.M, `public.email_remove_sender($1::uuid)`, [late.id])).senders as unknown[]).length, 1, "removed");
    eq(await err(as(w.A, `select public.email_remove_sender($1::uuid)`, [r.id])), "not found", "only your own");
  });

  await test("0060 place: a project you can edit in your business; guests, outsiders, suspended people and other businesses' projects refused", async () => {
    eq((await rpc(w.M, `public.email_set_place($1::uuid, $2)`, [w.W, w.PW])).placeOk, true, "a member");
    eq(await err(as(w.G, `select public.email_set_place($1::uuid, $2)`, [w.W, w.PW])), "not authorized", "a guest");
    eq(await err(as(w.X, `select public.email_set_place($1::uuid, $2)`, [w.W, w.PW])), "project not found", "an outsider");
    eq(await err(as(w.R, `select public.email_set_place($1::uuid, $2)`, [w.W, w.PW])), "project not found", "someone not in it");
    eq(await err(as(w.S, `select public.email_set_place($1::uuid, $2)`, [w.W, w.PW])), "not authorized", "suspended");
    eq(await err(as(w.M, `select public.email_set_place($1::uuid, $2)`, [w.W2, w.TX])), "project not found", "another business");
    eq(await err(as(w.M, `select public.email_set_place(null, $1)`, [w.PW])), "project not found", "a project without its business");
    eq(await err(as(w.M, `select public.email_set_place($1::uuid, null)`, [w.W])), "project not found", "no project");
    await q(`update public.projects set archived_at = now() where id = $1::uuid`, [w.PW]);
    eq((await rpc(w.M, `public.email_my_settings()`)).placeOk, false, "an archived project takes no tasks");
    await q(`update public.projects set archived_at = null where id = $1::uuid`, [w.PW]);
    eq((await rpc(w.M, `public.email_set_place(null, 'p-personal')`)).place, { workspaceId: null, projectId: "p-personal" }, "back to Personal");
  });

  // ------------------------------------------------------------ the business switch
  await test("0060 business switch: only the owner; off with no row; too new under 7 days; blocked; send_block says why", async () => {
    const blk = async (u: string, task: string) => (await one<{ b: string | null }>(`select public.email_send_block($1::uuid, $2::uuid) as b`, [u, task]))!.b;
    eq(await blk(w.M, w.TW), "business_off", "no row = off");
    eq(await blk(w.O, w.TP), "personal", "a Personal task");
    eq((await rpc(w.M, `public.email_business_settings($1::uuid)`, [w.W])).outboundOn, false, "a member reads it");
    eq(await err(as(w.G, `select public.email_business_settings($1::uuid)`, [w.W])), "not authorized", "a guest doesn't (guests never send)");
    eq(await err(as(w.X, `select public.email_business_settings($1::uuid)`, [w.W])), "not authorized", "an outsider doesn't");
    for (const who of [w.A, w.M, w.G, w.X]) eq(await err(as(who, `select public.email_set_outbound($1::uuid, true)`, [w.W])), "not authorized", "not the owner");
    eq(await err(as(w.O, `select public.email_set_outbound($1::uuid, true)`, [w.W3])), "too new", "a new business");
    // created_at is the owner's to write: backdating it, or making a business "9 days old", changes nothing
    await as(w.O, `update public.workspaces set created_at = now() - interval '30 days' where id = $1::uuid`, [w.W3]);
    eq((await one<{ c: boolean }>(`select created_at < now() - interval '29 days' as c from public.workspaces where id = $1::uuid`, [w.W3]))!.c, true, "(the owner could backdate it)");
    eq(await err(as(w.O, `select public.email_set_outbound($1::uuid, true)`, [w.W3])), "too new", "a backdated business is still new");
    eq((await rpc(w.O, `public.email_business_settings($1::uuid)`, [w.W3])).oldEnough, false, "and says so");
    const W4 = (await as<{ id: string }>(w.O, `insert into public.workspaces (name, owner_id, created_at) values ('Old-looking', $1::uuid, now() - interval '9 days') returning id::text as id`, [w.O]))[0].id;
    eq(await err(as(w.O, `select public.email_set_outbound($1::uuid, true)`, [W4])), "too new", "a business made just now, dated 9 days ago");
    await q(`delete from public.workspaces where id = $1::uuid`, [W4]);
    const on = await rpc(w.O, `public.email_set_outbound($1::uuid, true)`, [w.W]);
    eq([on.outboundOn, on.canChange, on.oldEnough], [true, true, true], "on");
    eq(await blk(w.M, w.TW), null, "a member may now");
    eq(await blk(w.G, w.TW), "not_allowed", "a guest never");
    eq(await blk(w.X, w.TW), "not_allowed", "an outsider never");
    eq(await blk(w.S, w.TW), "not_allowed", "a suspended member never");
    await q(`update public.email_config set outbound_enabled = false`);
    eq(await blk(w.M, w.TW), "off", "the platform's outbound switch");
    await q(`update public.email_config set outbound_enabled = true`);
    await q(`update public.email_workspace_settings set blocked = true where workspace_id = $1::uuid`, [w.W]);
    eq(await blk(w.M, w.TW), "business_off", "blocked");
    eq(await err(as(w.O, `select public.email_set_outbound($1::uuid, true)`, [w.W])), "blocked", "can't switch a blocked business on");
    eq((await rpc(w.O, `public.email_set_outbound($1::uuid, false)`, [w.W])).outboundOn, false, "off is always allowed");
    await q(`update public.email_workspace_settings set blocked = false where workspace_id = $1::uuid`, [w.W]);
    await as(w.O, `select public.email_set_outbound($1::uuid, true)`, [w.W]);
  });

  await test("0060 task rights: the server's answer for each person", async () => {
    const r = async (u: string, task: string) => rpc(u, `public.email_task_rights($1::uuid)`, [task]);
    eq(await r(w.M, w.TW), { canRead: true, canSend: true, sendBlock: null, canDecideHeld: true, canDeleteAny: false, isBusinessOwner: false }, "member");
    eq(await r(w.O, w.TW), { canRead: true, canSend: true, sendBlock: null, canDecideHeld: true, canDeleteAny: true, isBusinessOwner: true }, "owner");
    eq((await r(w.G, w.TW)).sendBlock, "not_allowed", "guest");
    eq(await r(w.X, w.TW), { canRead: false, canSend: false, sendBlock: "not_allowed", canDecideHeld: false, canDeleteAny: false, isBusinessOwner: false }, "outsider");
    eq((await r(w.S, w.TW)).sendBlock, "off", "suspended");
    eq((await r(w.O, w.TP)).sendBlock, "personal", "a Personal task");
    eq((await r(w.O, w.TP)).canDeleteAny, true, "its owner deletes its mail");
  });

  await test("0060 Reply-To: only when on, opted in and able to comment; stable per task and person; not for signed-in callers", async () => {
    const ra = async (u: string, task: string) => (await one<{ a: string | null }>(`select public.email_reply_address($1::uuid, $2::uuid) as a`, [u, task]))!.a;
    const m1 = await ra(w.M, w.TW);
    ok(/^re-[0-9a-f]{32}@reply\.kanbo\.co\.uk$/.test(String(m1)), "shape");
    eq(await ra(w.M, w.TW), m1, "stable");
    ok((await ra(w.O, w.TW)) !== m1, "per person");
    ok((await ra(w.M, w.TB)) !== m1, "per task");
    eq(await ra(w.X, w.TW), null, "can't see");
    eq(await ra(w.R, w.TW), null, "not in the business");
    eq(await ra(w.S, w.TW), null, "suspended");
    ok((await ra(w.G, w.TW)) !== null, "a guest comments on what they see (switch off)");
    await as(w.M, `select public.email_set_replies(false)`);
    eq(await ra(w.M, w.TW), null, "opted out");
    await as(w.M, `select public.email_set_replies(true)`);
    await q(`update public.email_config set enabled = false`);
    eq(await ra(w.M, w.TW), null, "switched off");
    await q(`update public.email_config set enabled = true`);
    ok(/permission denied/.test(await err(as(w.M, `select public.email_reply_address($1::uuid, $2::uuid)`, [w.M, w.TW]))), "not callable signed in");
  });

  // ------------------------------------------------------------ recording, RLS
  const record = async (p: Row) => (await one<{ id: string }>(`select public.email_record_message($1::jsonb)::text as id`, [JSON.stringify(p)]))!.id;
  let conv = "";
  await test("0060 sending: every refusal, the caps' order of business, idempotency on the request id, names cleaned", async () => {
    await clearRates();
    const send = (u: string, task: string, c: string | null, to: string[], cc: string[], subj: string | null, body: string, req: string) =>
      one<{ r: Row }>(`select public.email_prepare_send($1::uuid, $2::uuid, $3::uuid, $4::text[], $5::text[], $6, $7, $8::uuid) as r`, [u, task, c, to, cc, subj, body, req]);
    const req = () => crypto.randomUUID();
    eq(await err(send(w.O, w.TP, null, ["a@example.com"], [], "Hi", "Hello", req())), "email: not_allowed", "a Personal task");
    eq(await err(send(w.O, w.TX, null, ["a@example.com"], [], "Hi", "Hello", req())), "email: business_off", "a business that's off");
    eq(await err(send(w.G, w.TW, null, ["a@example.com"], [], "Hi", "Hello", req())), "email: not_allowed", "a guest");
    eq(await err(send(w.X, w.TW, null, ["a@example.com"], [], "Hi", "Hello", req())), "email: not_allowed", "an outsider");
    for (const bad of ["a@x.com,b", "\"x\"@y.com", "a<b@c.com", "a;b@c.com", "nobody", `z@${DOMAIN}`]) {
      eq(await err(send(w.M, w.TW, null, [bad], [], "Hi", "Hello", req())), "email: invalid", `refused: ${bad}`);
    }
    const xLogin = (await one<{ e: string }>(`select email as e from auth.users where id = $1::uuid`, [w.X]))!.e;
    try { await send(w.M, w.TW, null, [xLogin], [], "Hi", "Hello", req()); ok(false, "sent to a Kanbo account that can't see it"); }
    catch (e) { ok(/can't see this task/.test(String((e as { detail?: string }).detail ?? "")), "says why"); }
    await q(`insert into public.email_suppressions (address, reason) values ('gone@example.com', 'bounced') on conflict do nothing`);
    eq(await err(send(w.M, w.TW, null, ["gone@example.com"], [], "Hi", "Hello", req())), "email: suppressed", "suppressed");
    eq(await err(send(w.M, w.TW, null, ["a@example.com"], [], "", "Hello", req())), "email: invalid", "a new conversation needs a subject");
    eq(await err(send(w.M, w.TW, null, ["a@example.com"], [], "Hi", "   ", req())), "email: invalid", "a body");
    eq(await err(send(w.M, w.TW, null, Array.from({ length: 11 }, (_, i) => `p${i}@example.com`), [], "Hi", "Hello", req())), "email: invalid", "at most 10");
    // the name: from the profile, never the email, cleaned
    await q(`update public.profiles set first_name = $2, last_name = '' where id = $1::uuid`, [w.M, "Meg‮ <x@evil.com> via www.evil.com"]);
    const r1 = req();
    const a = (await send(w.M, w.TW, null, ["Client@Example.com"], ["boss@example.com"], "Quote\r\nBcc: x@y.com", "Hello there", r1))!.r;
    eq(a.fromName, "Meg x evil.com evil.com", "name cleaned");
    eq(a.subject, "Quote Bcc: x@y.com", "control characters stripped");
    eq([a.to, a.cc, a.status, a.replay], [["client@example.com"], ["boss@example.com"], "sending", false], "recorded");
    ok(/^conv-[0-9a-f]{32}@reply\.kanbo\.co\.uk$/.test(String(a.fromAddress)), "from the conversation's address");
    eq(a.workspaceName, (await one<{ n: string }>(`select name as n from public.workspaces where id = $1::uuid`, [w.W]))!.n, "the business's name");
    conv = String(a.conversationId);
    eq(await err(send(w.M, w.TW, null, ["client@example.com"], [], "Again", "x", r1)), "email: busy", "the same draft while it's sending");
    await q(`select public.email_finish_send($1::uuid, 'rs_1', true, null)`, [a.messageId]);
    eq(((await send(w.M, w.TW, null, ["client@example.com"], [], "Again", "x", r1))!.r).replay, true, "sent: a replay, not a second email");
    const r2 = req();
    const b = (await send(w.M, w.TW, conv, ["client@example.com"], [], null, "Second", r2))!.r;
    eq(b.subject, "Re: Quote Bcc: x@y.com", "a reply's subject");
    await q(`select public.email_finish_send($1::uuid, null, false, 'resend 500')`, [b.messageId]);
    eq((await one<{ k: string }>(`select meta ->> 'failure' as k from public.activity where user_id = $1::uuid and kind = 'email_failed' order by created_at desc limit 1`, [w.M]))!.k, "send_failed", "an Inbox note");
    const retry = (await send(w.M, w.TW, conv, ["other@example.com"], [], null, "Changed", r2))!.r;
    eq([retry.messageId, retry.body, retry.to, retry.status], [b.messageId, "Second", ["client@example.com"], "sending"], "a retry sends what was stored");
    await q(`select public.email_finish_send($1::uuid, 'rs_2', true, null)`, [b.messageId]);
    eq(await err(send(w.M, w.TW, w.TW, ["a@example.com"], [], null, "x", req())), "email: not_found", "a conversation of another task");
    // the person's 10 per 10 minutes
    await clearRates();
    let refused = "";
    for (let i = 0; i < 11 && !refused; i++) {
      const out = await err(send(w.M, w.TW, conv, ["client@example.com"], [], null, `n${i}`, req()));
      if (out !== "ok") refused = `${i}:${out}`;
    }
    eq(refused, "10:email: rate_limited", "the 11th in 10 minutes");
    await clearRates();
    await q(`update public.email_config set daily_send_cap = 0`);
    eq(await err(send(w.M, w.TW, conv, ["client@example.com"], [], null, "capped", req())), "email: rate_limited", "the platform's cap");
    await q(`update public.email_config set daily_send_cap = 90`);
    await q(`update public.task_emails set status = 'sent' where status = 'sending'`);
    await q(`update public.profiles set first_name = 'Meg' where id = $1::uuid`, [w.M]);
    await clearRates();
  });

  await test("0060 recording: once per Resend id and task; a forged sender adds nobody; bad Message-IDs stored as null", async () => {
    const base = { kind: "inbound", status: "shown", taskId: w.TW, conversationId: conv, fromAddress: "client@example.com", fromName: "Cli", bodyText: "Hi", subject: "Re: Quote" };
    const a = await record({ ...base, resendId: "rx1", to: [`conv-x@${DOMAIN}`], cc: ["friend@example.com"], verified: false, messageId: "<bad id>" });
    eq(await record({ ...base, resendId: "rx1", verified: false }), a, "the same delivery again");
    ok((await record({ ...base, kind: "original", taskId: w.TB, conversationId: null, resendId: "rx1" })) !== a, "the same email on another task");
    let c = await one<{ a: string[] }>(`select auto_participants as a from public.email_conversations where id = $1::uuid`, [conv]);
    eq(c!.a, [], "unconfirmed: nobody joins");
    eq((await one<{ m: string | null }>(`select message_id as m from public.task_emails where id = $1::uuid`, [a]))!.m, null, "bad Message-ID");
    await record({ ...base, resendId: "rx2", to: [`conv-x@${DOMAIN}`], cc: ["friend@example.com", "boss@example.com"], verified: true, messageId: "<ok.1@mail.example.com>" });
    c = await one<{ a: string[] }>(`select auto_participants as a from public.email_conversations where id = $1::uuid`, [conv]);
    eq(c!.a, ["friend@example.com"], "confirmed: a new outsider on cc joins (not our address, not one already there)");
    // our own addresses are never kept in To and Cc: a task- or re- address is one person's private address
    const p = await record({ ...base, kind: "original", conversationId: null, resendId: "rx3", verified: true,
      to: [`Task-${"a".repeat(32)}@${DOMAIN}`, "ann@example.com"], cc: [`re-${"b".repeat(32)}@${DOMAIN}`, `x@sub.${DOMAIN}`, "cc@example.com"] });
    eq(await one(`select to_addresses as t, cc_addresses as c from public.task_emails where id = $1::uuid`, [p]), { t: ["ann@example.com"], c: ["cc@example.com"] }, "only outside addresses kept");
  });

  let held = "", heldReply = "";
  await test("0060 who reads a thread: whoever can see the task; a held reply only its author; nobody writes", async () => {
    held = await record({ kind: "inbound", status: "held", heldReason: "stranger", taskId: w.TW, conversationId: conv, fromAddress: "stranger@example.org", bodyText: "Buy now", resendId: "rx3", attachmentsPending: true });
    heldReply = await record({ kind: "reply", status: "held", heldReason: "unconfirmed", taskId: w.TW, senderUserId: w.M, fromAddress: "m@example.org", bodyText: "My reply", resendId: "rx4" });
    const n = async (u: string, id: string) => (await as<{ n: number }>(u, `select count(*)::int as n from public.task_emails where id = $1::uuid`, [id]))[0].n;
    eq([await n(w.M, held), await n(w.O, held), await n(w.G, held), await n(w.X, held), await n(w.R, held), await n(w.S, held)], [1, 1, 1, 0, 0, 0], "a held inbound message: the task's audience");
    eq([await n(w.M, heldReply), await n(w.O, heldReply), await n(w.A, heldReply)], [1, 0, 0], "a held reply: its author alone");
    eq((await as<{ n: number }>(w.X, `select count(*)::int as n from public.email_conversations where id = $1::uuid`, [conv]))[0].n, 0, "an outsider sees no conversation");
    eq((await as<{ n: number }>(w.G, `select count(*)::int as n from public.email_conversations where id = $1::uuid`, [conv]))[0].n, 1, "a guest who sees the task does");
    for (const sql of [`insert into public.task_emails (task_id, kind, status) values ('${w.TW}', 'inbound', 'shown')`,
                       `update public.task_emails set body_text = 'x' where id = '${held}'`, `delete from public.task_emails where id = '${held}'`,
                       `update public.email_conversations set participants = '{}' where id = '${conv}'`]) {
      ok(/permission denied/.test(await err(as(w.O, sql))), `refused: ${sql.slice(0, 30)}`);
    }
    // the notices
    const notes = await q<{ u: string; k: string; t: string }>(`select user_id::text as u, kind as k, task_title as t from public.activity where meta ->> 'email_message_id' in ($1, $2) order by kind`, [held, heldReply]);
    eq(notes.map((x) => [x.u === w.M ? "M" : x.u === w.O ? "O" : "?", x.k, x.t]), [["M", "email_held", "Mail task"], ["M", "email_reply_held", "Mail task"]], "held: the conversation's starter; a held reply: its author");
    const shown = await q<{ u: string }>(`select user_id::text as u from public.activity where kind = 'email' and meta ->> 'conversation_id' = $1`, [conv]);
    ok(shown.some((x) => x.u === w.O) && shown.some((x) => x.u === w.M), "shown mail: the task's creator, assignee and starter");
  });

  await test("0060 held mail: anyone who can comment accepts or deletes it; the sender joins; files wait for the app", async () => {
    eq(await err(as(w.X, `select public.email_decide_held($1::uuid, true)`, [held])), "not found", "an outsider");
    eq(await err(as(w.M, `select public.email_decide_held($1::uuid, true)`, [heldReply])), "not held", "not inbound mail");
    const r = await rpc(w.G, `public.email_decide_held($1::uuid, true)`, [held]);
    eq([r.status, r.attachmentsPending], ["shown", true], "a guest who can comment accepts it");
    ok(((await one<{ p: string[] }>(`select participants as p from public.email_conversations where id = $1::uuid`, [conv]))!.p).includes("stranger@example.org"), "the sender joins");
    eq((await one<{ j: Row }>(`select public.email_take_pending($1::uuid, $2::uuid) as j`, [w.G, held]))!.j.uploaderId, w.M, "files go up as the conversation's starter");
    eq((await one<{ j: Row | null }>(`select public.email_take_pending($1::uuid, $2::uuid) as j`, [w.X, held]))!.j, null, "never for an outsider");
    eq(await err(as(w.O, `select public.email_decide_held($1::uuid, false)`, [held])), "not held", "already decided");
    const h2 = await record({ kind: "inbound", status: "held", heldReason: "stranger", taskId: w.TW, conversationId: conv, fromAddress: "spam@example.org", bodyText: "x", resendId: "rx5" });
    eq((await rpc(w.O, `public.email_decide_held($1::uuid, false)`, [h2])).status, "deleted", "deleted");
  });

  await test("0060 held replies: only the author posts (as an ordinary comment) or discards; refused after losing the right to comment", async () => {
    eq(await err(as(w.O, `select public.email_decide_reply($1::uuid, true)`, [heldReply])), "not found", "not the author");
    const r = await rpc(w.M, `public.email_decide_reply($1::uuid, true)`, [heldReply]);
    eq(r.status, "posted", "posted");
    const c = await one<{ b: string; u: string; a: string }>(`select body as b, user_id::text as u, author_name as a from public.comments where id = $1::uuid`, [r.commentId]);
    eq([c!.b, c!.u, c!.a], ["My reply", w.M, "Meg"], "a comment by Meg");
    const row = await one<{ s: string; b: string | null; c: string }>(`select status as s, body_text as b, comment_id::text as c from public.task_emails where id = $1::uuid`, [heldReply]);
    eq([row!.s, row!.b, row!.c], ["shown", null, r.commentId], "the row says 'via email'");
    ok((await one<{ r: string | null }>(`select read_at::text as r from public.activity where kind = 'email_reply_held' and meta ->> 'email_message_id' = $1`, [heldReply]))!.r !== null, "its Inbox note is read");
    const h2 = await record({ kind: "reply", status: "held", heldReason: "unconfirmed", taskId: w.TW, senderUserId: w.M, bodyText: "Other", resendId: "rx6" });
    await q(`update public.profiles set suspended = true where id = $1::uuid`, [w.M]);
    eq(await err(as(w.M, `select public.email_decide_reply($1::uuid, true)`, [h2])), "not authorized", "suspended");
    await q(`update public.profiles set suspended = false where id = $1::uuid`, [w.M]);
    eq((await rpc(w.M, `public.email_decide_reply($1::uuid, false)`, [h2])).status, "discarded", "discarded");
    eq((await one<{ n: number }>(`select count(*)::int as n from public.task_emails where id = $1::uuid`, [h2]))!.n, 0, "gone");
  });

  await test("0060 deleting mail: the business's owners and admins, a Personal task's owner, your own sent mail; its files go too", async () => {
    const att = (await one<{ id: string }>(`insert into public.attachments (task_id, user_id, name, path) values ($1::uuid, $2::uuid, 'f.pdf', $3) returning id::text as id`,
      [w.TW, w.M, `${w.M}/${w.TW}/x_f.pdf`]))!.id;
    const m = await record({ kind: "inbound", status: "shown", taskId: w.TW, conversationId: conv, fromAddress: "client@example.com", bodyText: "file", resendId: "rx7" });
    await q(`select public.email_set_attachments($1::uuid, array[$2::uuid], array[$3], '[]'::jsonb)`, [m, att, `${w.M}/${w.TW}/x_f.pdf`]);
    eq(await err(as(w.M, `select public.email_delete_message($1::uuid)`, [m])), "not authorized", "a member, someone else's mail");
    eq(await err(as(w.M, `select public.email_delete_message($1::uuid)`, [heldReply])), "not authorized", "an emailed comment: delete the comment");
    eq((await rpc(w.A, `public.email_delete_message($1::uuid)`, [m])).ok, true, "an admin");
    eq((await one<{ n: number }>(`select count(*)::int as n from public.attachments where id = $1::uuid`, [att]))!.n, 0, "the file's row");
    eq((await one<{ r: string }>(`select reason as r from public.storage_cleanup where path = $1`, [`${w.M}/${w.TW}/x_f.pdf`]))!.r, "email", "the object queued");
    const mine = (await one<{ id: string }>(`select id::text as id from public.task_emails where kind = 'outbound' and sender_user_id = $1::uuid and status = 'sent' limit 1`, [w.M]))!.id;
    eq((await rpc(w.M, `public.email_delete_message($1::uuid)`, [mine])).ok, true, "your own sent mail");
    const orig = await record({ kind: "original", taskId: w.TP, senderUserId: w.O, fromAddress: "o@example.org", bodyText: "fwd", resendId: "rx8" });
    eq((await rpc(w.O, `public.email_delete_message($1::uuid)`, [orig])).ok, true, "a Personal task's owner");
  });

  await test("0060 retrying a failed send checks its people again: someone who left, or an address that complained since, is refused", async () => {
    await clearRates();
    const send = (u: string, to: string[], body: string, req: string) =>
      one<{ r: Row }>(`select public.email_prepare_send($1::uuid, $2::uuid, $3::uuid, $4::text[], '{}', null, $5, $6::uuid) as r`, [u, w.TW, conv, to, body, req]);
    const k = await makeUser(pg, `k${Date.now().toString(36)}@example.org`, "Kit");
    await q(`update public.profiles set approved = true where id = $1::uuid`, [k]);
    await q(`update auth.users set email_confirmed_at = now() where id = $1::uuid`, [k]);
    const kLogin = (await one<{ e: string }>(`select email as e from auth.users where id = $1::uuid`, [k]))!.e.toLowerCase();
    await q(`insert into public.workspace_members (workspace_id, user_id, email, name, role, status) values ($1::uuid, $2::uuid, $3, 'Kit', 'member', 'active')`, [w.W, k, kLogin]);
    const r1 = crypto.randomUUID();
    const a = (await send(w.M, ["retry.client@example.com", kLogin], "Secret plan", r1))!.r;
    await q(`select public.email_finish_send($1::uuid, null, false, 'resend 500')`, [a.messageId]);
    await q(`delete from public.workspace_members where workspace_id = $1::uuid and user_id = $2::uuid`, [w.W, k]);
    let why = "";
    try { await send(w.M, [], "", r1); } catch (e) { why = `${(e as Error).message} ${String((e as { detail?: string }).detail ?? "")}`; }
    ok(/^email: invalid .*can't see this task/.test(why), `a teammate who left isn't sent the stored email (${why})`);
    eq((await one<{ s: string }>(`select status as s from public.task_emails where id = $1::uuid`, [a.messageId]))!.s, "failed", "it stays failed");
    // and an address that was reported as spam after the failure
    const r2 = crypto.randomUUID();
    const b = (await send(w.M, ["later.complains@example.com"], "Hello", r2))!.r;
    await q(`select public.email_finish_send($1::uuid, null, false, 'resend 500')`, [b.messageId]);
    await q(`insert into public.email_suppressions (address, reason) values ('later.complains@example.com', 'complained') on conflict do nothing`);
    eq(await err(send(w.M, [], "", r2)), "email: suppressed", "not to an address that complained since");
    // a stuck send (sending for over 2 minutes) is the same
    await q(`delete from public.email_suppressions where address = 'later.complains@example.com'`);
    await q(`update public.task_emails set status = 'sending', attempt_at = now() - interval '5 minutes' where id = $1::uuid`, [b.messageId]);
    await q(`insert into public.email_suppressions (address, reason) values ('later.complains@example.com', 'complained') on conflict do nothing`);
    eq(await err(send(w.M, [], "", r2)), "email: suppressed", "nor when a stuck send is tried again");
    await q(`delete from public.email_suppressions where address = 'later.complains@example.com'`);
    eq(((await send(w.M, [], "", r2))!.r).to, ["later.complains@example.com"], "once nothing stands in the way, the stored email goes");
    await q(`update public.task_emails set status = 'sent' where id in ($1::uuid, $2::uuid)`, [a.messageId, b.messageId]);
    await clearRates();
  });

  await test("0060 inbound bookkeeping: claim new, busy, done; a failed one is claimed again; bounces suppress", async () => {
    const claim = async () => (await one<{ c: string }>(`select public.email_claim_inbound('rb1', 'Task-x@reply.kanbo.co.uk') as c`))!.c;
    eq(await claim(), "new", "new");
    eq(await claim(), "busy", "busy");
    await q(`select public.email_finish_inbound('rb1', 'task-x@reply.kanbo.co.uk', 'failed', 'resend 500', null, null, null)`);
    eq(await claim(), "retry", "after a failure");
    await q(`select public.email_finish_inbound('rb1', 'task-x@reply.kanbo.co.uk', 'done', null, null, null, null)`);
    eq(await claim(), "done", "done");
    await q(`update public.email_inbound_log set status = 'claimed', claimed_at = now() - interval '6 minutes' where resend_email_id = 'rb1'`);
    eq(await claim(), "retry", "a claim left behind");
    // bounces
    const r = (await one<{ r: Row }>(`select public.email_prepare_send($1::uuid, $2::uuid, $3::uuid, array['solo@example.com'], '{}', null, 'b', gen_random_uuid()) as r`, [w.M, w.TW, conv]))!.r;
    await q(`select public.email_finish_send($1::uuid, 'rs_b', true, null)`, [r.messageId]);
    eq((await one<{ b: boolean }>(`select public.email_mark_bounced('rs_unknown', 'bounced', 'x', true, null) as b`))!.b, false, "a notice's bounce is ignored");
    eq((await one<{ b: boolean }>(`select public.email_mark_bounced('rs_b', 'bounced', 'mailbox full', false, null) as b`))!.b, true, "a soft bounce");
    eq((await one<{ n: number }>(`select count(*)::int as n from public.email_suppressions where address = 'solo@example.com'`))!.n, 0, "a soft bounce suppresses nobody");
    await q(`select public.email_mark_bounced('rs_b', 'bounced', 'no such user', true, null)`);
    eq((await one<{ n: number }>(`select count(*)::int as n from public.email_suppressions where address = 'solo@example.com'`))!.n, 1, "a hard bounce suppresses its one recipient");
    eq((await one<{ s: string }>(`select status as s from public.task_emails where id = $1::uuid`, [r.messageId]))!.s, "bounced", "marked");
    // an email to two people: a bounce that names nobody suppresses nobody; one that names people suppresses
    // only those the email went to
    const two = (await one<{ r: Row }>(`select public.email_prepare_send($1::uuid, $2::uuid, $3::uuid, array['good.client@example.com', 'typo@nonexistent.example'], '{}', null, 'b2', gen_random_uuid()) as r`, [w.M, w.TW, conv]))!.r;
    await q(`select public.email_finish_send($1::uuid, 'rs_b2', true, null)`, [two.messageId]);
    const sup = async () => (await q<{ a: string }>(`select address as a from public.email_suppressions where address in ('good.client@example.com', 'typo@nonexistent.example', 'bystander@example.com') order by 1`)).map((x) => x.a);
    await q(`select public.email_mark_bounced('rs_b2', 'bounced', '550 typo@nonexistent.example: no such user', true, null)`);
    eq(await sup(), [], "two recipients and no list: nobody");
    await q(`select public.email_mark_bounced('rs_b2', 'bounced', 'x', true, array['TYPO@nonexistent.example', 'bystander@example.com'])`);
    eq(await sup(), ["typo@nonexistent.example"], "only the named recipient of this email");
    await q(`delete from public.email_suppressions where address in ('typo@nonexistent.example', 'solo@example.com')`);
    // a spam complaint follows the same rule: never every To and Cc of the email
    const three = (await one<{ r: Row }>(`select public.email_prepare_send($1::uuid, $2::uuid, $3::uuid, array['keen.client@example.com', 'grumpy@example.com'], array['cc.client@example.com'], null, 'c3', gen_random_uuid()) as r`, [w.M, w.TW, conv]))!.r;
    await q(`select public.email_finish_send($1::uuid, 'rs_c3', true, null)`, [three.messageId]);
    const csup = async () => (await q<{ a: string }>(`select address as a from public.email_suppressions where address in ('keen.client@example.com', 'grumpy@example.com', 'cc.client@example.com', 'bystander@example.com') order by 1`)).map((x) => x.a);
    await q(`select public.email_mark_bounced('rs_c3', 'complained', 'abuse', true, null)`);
    eq(await csup(), [], "a complaint that names nobody, on an email to three: nobody");
    eq((await one<{ s: string }>(`select status as s from public.task_emails where id = $1::uuid`, [three.messageId]))!.s, "bounced", "still marked");
    await q(`select public.email_mark_bounced('rs_c3', 'complained', 'abuse', true, array['Grumpy@example.com', 'bystander@example.com'])`);
    eq(await csup(), ["grumpy@example.com"], "only the named complainer who was sent it");
    const solo = (await one<{ r: Row }>(`select public.email_prepare_send($1::uuid, $2::uuid, $3::uuid, array['solo.complainer@example.com'], '{}', null, 'c1', gen_random_uuid()) as r`, [w.M, w.TW, conv]))!.r;
    await q(`select public.email_finish_send($1::uuid, 'rs_c1', true, null)`, [solo.messageId]);
    await q(`select public.email_mark_bounced('rs_c1', 'complained', '', true, null)`);
    eq((await one<{ a: string }>(`select reason as a from public.email_suppressions where address = 'solo.complainer@example.com'`))?.a, "complained", "an email's only recipient");
    await q(`delete from public.email_suppressions where address in ('grumpy@example.com', 'solo.complainer@example.com')`);
    await clearRates();
  });

  await test("0060 the bin: a binned task hides its thread and a restore brings it back; housekeeping keeps it while binned and removes it once purged", async () => {
    const tb = w.TB;
    const msg = await record({ kind: "original", taskId: tb, senderUserId: w.M, fromAddress: "m@example.org", bodyText: "keep me", resendId: "rbin" });
    const seen = async () => (await as<{ n: number }>(w.M, `select count(*)::int as n from public.task_emails where id = $1::uuid`, [msg]))[0].n;
    eq(await seen(), 1, "visible");
    await as(w.O, `delete from public.tasks where id = $1::uuid`, [tb]);
    eq(await seen(), 0, "hidden in the bin");
    await q(`select public.email_housekeeping()`);
    eq((await one<{ n: number }>(`select count(*)::int as n from public.task_emails where id = $1::uuid`, [msg]))!.n, 1, "kept while binned");
    const bin = (await one<{ id: string }>(`select id::text as id from public.trash where item_id = $1::uuid and restored_at is null`, [tb]))!.id;
    await as(w.O, `select public.restore_from_trash($1::uuid)`, [bin]);
    eq(await seen(), 1, "back after a restore");
    await as(w.O, `delete from public.tasks where id = $1::uuid`, [tb]);
    const bin2 = (await one<{ id: string }>(`select id::text as id from public.trash where item_id = $1::uuid and restored_at is null`, [tb]))!.id;
    // (deleted for good: the bin row goes, as purge_trash does, without leaving a history row other suites count)
    await q(`delete from public.trash where id = $1::uuid`, [bin2]);
    await q(`select public.email_housekeeping()`);
    eq((await one<{ n: number }>(`select count(*)::int as n from public.task_emails where id = $1::uuid`, [msg]))!.n, 0, "gone once purged");
  });

  await test("0060 housekeeping: a send stuck for an hour fails with an Inbox note; old held mail goes", async () => {
    const r = (await one<{ r: Row }>(`select public.email_prepare_send($1::uuid, $2::uuid, $3::uuid, array['client@example.com'], '{}', null, 'stuck', gen_random_uuid()) as r`, [w.M, w.TW, conv]))!.r;
    await q(`update public.task_emails set attempt_at = now() - interval '2 hours' where id = $1::uuid`, [r.messageId]);
    const h = await record({ kind: "inbound", status: "held", heldReason: "stranger", taskId: w.TW, conversationId: conv, fromAddress: "late@example.org", bodyText: "x", resendId: "rx9", heldUntil: new Date(Date.now() - 1000).toISOString() });
    const out = (await one<{ r: Row }>(`select public.email_housekeeping() as r`))!.r;
    ok(Number(out.stuck) >= 1 && Number(out.held) >= 1, "counted");
    eq((await one<{ s: string }>(`select status as s from public.task_emails where id = $1::uuid`, [r.messageId]))!.s, "failed", "failed");
    eq((await one<{ k: string }>(`select meta ->> 'failure' as k from public.activity where meta ->> 'email_message_id' = $1 and kind = 'email_failed'`, [r.messageId]))!.k, "stuck", "noted");
    eq((await one<{ n: number }>(`select count(*)::int as n from public.task_emails where id = $1::uuid`, [h]))!.n, 0, "held mail past its 14 days");
    await clearRates();
  });

  await test("0060 the email person checks equal the app's own rules, switch off" + (has0058 ? " and on (0058)" : " (0043's rule, before 0058)"), async () => {
    const people = [w.O, w.A, w.M, w.G, w.S, w.R, w.X];
    const tasks = [w.TW, w.TP, w.TX];
    const compare = async (what: string) => {
      const bad: string[] = [];
      for (const u of people) for (const tk of tasks) {
        const mine = (await one<{ s: boolean; c: boolean }>(`select public.email_user_can_see_task($1::uuid, $2::uuid) as s, public.email_user_can_comment($1::uuid, $2::uuid) as c`, [u, tk]))!;
        const app = (await as<{ s: boolean; c: boolean }>(u, `select public.can_see_task($1::uuid) as s, ${has0058 ? "public.can_comment_task($1::uuid)" : "public.can_see_task($1::uuid)"} as c`, [tk]))[0];
        if (mine.s !== app.s || mine.c !== app.c) bad.push(`${u.slice(0, 4)}/${tk.slice(0, 4)}: ${JSON.stringify(mine)} vs ${JSON.stringify(app)}`);
      }
      eq(bad, [], what);
    };
    await compare("switch off");
    if (has0058) {
      await q(`update public.workspaces set project_access = true where id = $1::uuid`, [w.W]);
      await q(`update public.projects set visibility = 'members' where id = $1::uuid`, [w.PW]);
      await q(`insert into public.project_members (project_id, workspace_id, user_id, role) values ($1::uuid, $2::uuid, $3::uuid, 'viewer'), ($1::uuid, $2::uuid, $4::uuid, 'commenter')
               on conflict (project_id, user_id) do update set role = excluded.role`, [w.PW, w.W, w.M, w.G]);
      await compare("switch on");
      eq((await one<{ a: string | null }>(`select public.email_reply_address($1::uuid, $2::uuid) as a`, [w.M, w.TW]))!.a, null, "a viewer gets no Reply-To");
      eq((await one<{ b: string | null }>(`select public.email_send_block($1::uuid, $2::uuid) as b`, [w.M, w.TW]))!.b, "not_allowed", "nor sends");
      eq(await err(as(w.M, `select public.email_set_place($1::uuid, $2)`, [w.W, w.PW])), "not authorized", "nor files mail into it");
      eq((await as<{ n: number }>(w.A, `select count(*)::int as n from public.task_emails where task_id = $1::uuid`, [w.TW]))[0].n > 0, true, "an admin still reads the thread");
      await q(`update public.workspaces set project_access = false where id = $1::uuid`, [w.W]);
      await compare("switch off again");
    }
  });

  // ------------------------------------------------------------ the undo
  await test("0060 undo: removes exactly 0060, and 0060 goes back in", async () => {
    const undo = readRollback("0060_email_undo.sql");
    try {
      await pg.exec(undo);
      await allTrue(verifySql("0060_email_undo.sql", "rollback"), "the undo's VERIFY");
      if (before) await sameAs(before, "after the undo");
      await pg.exec(undo);   // twice
    } finally {
      await applyFile(pg, "0060_email.sql");
    }
    await allTrue(verify, "VERIFY after putting it back");
  });
}

function readRollback(file: string): string {
  return readFileSync(join(process.cwd(), "supabase", "rollback", file), "utf8");
}
