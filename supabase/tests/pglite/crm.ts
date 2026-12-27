// ============================================================
// KANBO — 0062 the CRM against the real migrations (PGlite).
// Every promise the file makes: canonical values, unique, required and
// rules; relationships of all four shapes in step on both sides; history;
// who can see and do what, table by table and function by function;
// interactions' privacy; lists, merging, deleting; tasks that are Kanbo's;
// notices; workflow events; what guests and people without access to an
// object find in Kanbo itself; seeding twice; undo and redo.
// ============================================================
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { matches, opsFor, type EvalCtx } from "../../functions/_shared/crm/filter.ts";
import { COLS } from "../../../src/crm/data/remoteRows.ts";
import { SEED, seedViewConfig } from "../../functions/_shared/crm/seed.ts";
import { addDays, bucketStart, localDay, rangeDays, type Bucket } from "../../functions/_shared/crm/time.ts";
import { applyFile, asPerson as asPersonRaw, makeUser, migrationSql, type Pg } from "./harness.ts";
import type { Checks } from "./projectAccess.ts";

type Row = Record<string, any>; // deno-lint-ignore-line no-explicit-any
const asPerson = <T = Row>(pg: Pg, who: string, sql: string, params: unknown[] = []): Promise<T[]> => asPersonRaw<T>(pg, who, sql, params);
const FILE = "0062_crm.sql";
const NIL = "00000000-0000-4000-8000-000000000000";

/** each argument's type, so a call can name them */
const TYPES: Record<string, string> = {
  p_ws: "uuid", p_object: "uuid", p_rows: "jsonb", p_source: "text", p_match: "text", p_mode: "text", p_ids: "uuid[]", p_keep: "uuid", p_drop: "uuid", p_values: "jsonb", p_list: "uuid", p_id: "uuid",
  p_attribute: "jsonb", p_inverse: "jsonb", p_attributes: "jsonb", p_name: "text", p_q: "text", p_objects: "uuid[]", p_limit: "integer", p_records: "uuid[]", p_kinds: "text[]", p_before: "timestamptz",
  p_activity: "jsonb", p_record: "uuid", p_mine: "boolean", p_done: "boolean", p_task: "jsonb", p_actor: "uuid", p_depth: "integer", p_run: "uuid", p_note: "jsonb", p_from: "uuid", p_to: "uuid",
  p_import: "uuid", p_kind: "text", p_version: "integer", p_a: "uuid", p_b: "uuid", p_emails: "text[]", p_email: "text", p_user: "uuid", p_what: "text[]",
  p_add: "uuid[]", p_remove: "uuid[]", p_patch: "jsonb", p_notice: "uuid", p_allow: "boolean",
  p_by: "text[]", p_since: "date", p_until: "date", p_zone: "text", p_users: "text[]", p_directions: "text[]", p_near: "boolean",
};
const typeOf = (fn: string, k: string) => (/^crm_(svc_)?save_import$/.test(fn) && k === "p_import") || (/^crm_(svc_)?save_activity_kind$/.test(fn) && k === "p_kind") || ((fn === "crm_save_object" || fn === "crm_svc_save_object") && k === "p_object") || ((fn === "crm_save_list" || fn === "crm_svc_save_list") && k === "p_list") ? "jsonb" : TYPES[k];

export async function crmSuite(pg: Pg, t: Checks, label = ""): Promise<void> {
  const { test, ok } = t;
  // jsonb keeps an object's keys in its own order: compare without it
  const sorted = (x: any): any => Array.isArray(x) ? x.map(sorted) : x && typeof x === "object" && !(x instanceof Date) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, sorted(x[k])])) : x; // deno-lint-ignore-line no-explicit-any
  const eq = (a: unknown, b: unknown, what?: string) => t.eq(sorted(a), sorted(b), what);
  const tag = `${label ? `${label} ` : ""}0062`;
  const all = async <T = Row>(sql: string, p: unknown[] = []) => (await pg.query<T>(sql, p)).rows;
  const one = async <T = Row>(sql: string, p: unknown[] = []) => (await all<T>(sql, p))[0];
  const num = async (sql: string, p: unknown[] = []) => Number((await one<{ n: number }>(`select (${sql})::int as n`, p)).n);
  const err = async (pr: Promise<unknown>): Promise<string> => { try { await pr; return "ok"; } catch (e) { return String((e as Error).message); } };
  const detail = async (pr: Promise<unknown>): Promise<Row> => { try { await pr; return { none: true }; } catch (e) { return { code: String((e as Error).message).split(" ")[0], ...JSON.parse((e as { detail?: string }).detail || "{}") }; } };
  const said = async (pr: Promise<unknown>, code: string, what: string) => { const m = await err(pr); ok(m.startsWith(`${code} `), `${what}: wanted ${code}, got "${m}"`); return m; };
  const refused = async (pr: Promise<unknown>, what: string) => { const m = await err(pr); ok(/permission denied|row-level security|^CRM_(FORBIDDEN|NOT_FOUND) /.test(m), `${what}: wanted a refusal, got "${m}"`); };

  const sqlFor = (fn: string, args: Row) => `select * from public.${fn}(${Object.keys(args).map((k, i) => `${k} => $${i + 1}::${typeOf(fn, k)}`).join(", ")})`;
  const params = (fn: string, args: Row) => Object.entries(args).map(([k, v]) => v == null ? null : typeOf(fn, k) === "jsonb" ? JSON.stringify(v) : v);
  const unwrap = (fn: string, rows: Row[]) => (rows.length === 1 && Object.keys(rows[0]).length === 1 && fn in rows[0] ? rows[0][fn] : rows);
  const rpc = async (who: string, fn: string, args: Row) => unwrap(fn, await asPerson<Row>(pg, who, sqlFor(fn, args), params(fn, args)));
  const role = <T = Row>(r: "service_role" | "anon", sql: string, p: unknown[] = []) => pg.transaction(async (x) => {
    await x.query(`select set_config('role', $1, true), set_config('request.jwt.claims', $2, true)`, [r, JSON.stringify({ role: r })]);
    return (await x.query<T>(sql, p)).rows;
  }) as Promise<T[]>;
  const svc = async (fn: string, args: Row) => unwrap(fn, await role("service_role", sqlFor(fn, args), params(fn, args)));

  const verify = (() => {
    const src = migrationSql(FILE);
    const m = src.slice(src.lastIndexOf("-- VERIFY")).match(/\n(-- select\n(?:--[^\n]*\n)*?--[^\n]*;)\n?/);
    if (!m) throw new Error("no VERIFY block in 0062");
    return m[1].split("\n").map((l) => l.replace(/^-- ?/, "")).join("\n");
  })();
  const allTrue = async (what: string) => eq(Object.entries(await one(verify) ?? {}).filter(([, v]) => v !== true).map(([k]) => k), [], what);

  if (!(await one<{ ok: boolean }>(`select to_regclass('public.crm_records') is not null as ok`)).ok) {
    try { await applyFile(pg, FILE); } catch (e) { throw new Error(`0062 didn't apply: ${(e as Error).message}`); }
  }
  await test(`${tag}: VERIFY is all true, and stays so run twice (recorded once)`, async () => {
    await allTrue("VERIFY");
    await applyFile(pg, FILE);
    await allTrue("VERIFY again");
    eq(await num(`select count(*) from public.schema_migrations where version = '0062'`), 1, "recorded once");
  });
  await test(`${tag}: run again while everyone's working: it touches nothing that's as it should be, and when something isn't, it takes everything at once before it changes any of it`, async () => {
    const file = migrationSql(FILE).replace(/^(begin|commit)\s*;[^\n]*$/gim, "");
    /** the tables somebody reading or saving would have to wait for, once the file has run */
    const held = async (sql = file) => { await pg.exec("begin"); try { await pg.exec(sql); return (await all(`select distinct l.relation::regclass::text as t from pg_locks l join pg_class c on c.oid = l.relation
      where l.pid = pg_backend_pid() and c.relkind = 'r' and c.relnamespace in ('public'::regnamespace, 'storage'::regnamespace) and l.mode in ('ShareLock', 'ShareRowExclusiveLock', 'ExclusiveLock', 'AccessExclusiveLock')`)).map((x) => x.t); } finally { await pg.exec("commit"); } };
    const everything = (await all(`select 'tasks' as t union all select 'projects' union all select 'storage.objects' union all select relname from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r' and relname like 'crm\\_%'`)).map((x) => x.t);
    eq(await held(), [], "nothing");
    for (const [gone, back] of [[`drop policy "crm read" on public.crm_notes`, `select count(*) from pg_policies where tablename = 'crm_notes' and policyname = 'crm read'`], [`drop trigger crm_a_pin on public.crm_views`, `select count(*) from pg_trigger where tgname = 'crm_a_pin' and tgrelid = 'public.crm_views'::regclass`],
      [`drop index public.crm_notices_user_idx`, `select count(*) from pg_class where relname = 'crm_notices_user_idx'`], [`grant select on public.crm_unique to authenticated`, `select count(*) where not has_table_privilege('authenticated', 'public.crm_unique', 'select')`],
      [`drop policy "crm project: who may see it" on public.tasks`, `select count(*) from pg_policies where tablename = 'tasks' and policyname like 'crm project%'`], [`drop policy "crm files read" on storage.objects`, `select count(*) from pg_policies where tablename = 'objects' and policyname = 'crm files read' and qual like '%crm_file_level%'`]]) {
      await pg.exec(gone); const h = await held(); eq([everything.filter((x) => !h.includes(x)), await num(back)], [[], 1], gone); eq(await held(), [], `after ${gone}`);
    }
    // a newer file, with one part changed
    const newer = file.replace("select pg_temp.crm_once('triggers', $part$", "$&\ncreate or replace trigger crm_z_new before update on public.crm_views for each row when (false) execute function public.crm_trg_pin();"); ok(newer !== file, "changed");
    const h = await held(newer); eq([everything.filter((x) => !h.includes(x)), await num(`select count(*) from pg_trigger where tgname = 'crm_z_new'`)], [[], 1], "the change is made"); eq(await held(newer), [], "once");
    await pg.exec(`drop trigger crm_z_new on public.crm_views`); await applyFile(pg, FILE); await allTrue("VERIFY at the end");
    ok(!(await num(`select count(*) from pg_proc where pronamespace = pg_my_temp_schema() and proname like 'crm%'`)), "none of its own helpers are left");
  });

  // ---------- the people ----------
  const stamp = `${Date.now() % 1e6}${label.replace(/\W/g, "")}`;
  const person = (n: string) => makeUser(pg, `crm.${n}.${stamp}@example.org`.toLowerCase(), n);
  const O = await person("Olive"), A = await person("Ada"), M = await person("Max"), N = await person("Nia"), G = await person("Gus"), S = await person("Sid"), X = await person("Xan"), P = await person("Pip");
  for (const [u, first] of Object.entries({ [O]: "Olive", [A]: "Ada", [M]: "Max", [N]: "Nia", [G]: "Gus", [S]: "Sid", [X]: "Xan", [P]: "Pip" })) await pg.query(`update public.profiles set approved = true, suspended = false, first_name = $2 where id = $1::uuid`, [u, first]);
  const W = (await one<{ id: string }>(`insert into public.workspaces (name, owner_id) values ('CRM ${stamp}', $1::uuid) returning id::text as id`, [O])).id;
  const W2 = (await one<{ id: string }>(`insert into public.workspaces (name, owner_id) values ('Other ${stamp}', $1::uuid) returning id::text as id`, [X])).id;
  const join_ = async (ws: string, u: string, r: string, status = "active") => {
    await pg.query(`delete from public.workspace_members where workspace_id = $1::uuid and user_id = $2::uuid`, [ws, u]);
    await pg.query(`insert into public.workspace_members (workspace_id, user_id, email, name, role, status) select $1::uuid, $2::uuid, p.email, p.first_name, $3, $4 from public.profiles p where p.id = $2::uuid`, [ws, u, r, status]);
  };
  await join_(W, O, "owner"); await join_(W, A, "admin"); await join_(W, M, "member"); await join_(W, N, "member"); await join_(W, G, "guest"); await join_(W, S, "member"); await join_(W, P, "member", "invited"); await join_(W2, X, "owner");
  await pg.query(`update public.profiles set suspended = true where id = $1::uuid`, [S]);
  const INSIDE = { owner: O, admin: A, member: M }, OUTSIDE = { guest: G, suspended: S, outsider: X, invited: P };

  // ---------- seeding ----------
  await test(`${tag}: opening it sets it up once, whoever's first; twice changes nothing; guests and outsiders can't`, async () => {
    for (const [who, id] of Object.entries(OUTSIDE)) await said(rpc(id, "crm_start", { p_ws: W }), "CRM_FORBIDDEN", who);
    ok(/permission denied/.test(await err(role("anon", `select public.crm_start('${W}')`))), "anon");
    eq(await rpc(M, "crm_start", { p_ws: W }), true, "the first");
    const count = () => one(`select (select count(*)::int from public.crm_objects where workspace_id = $1::uuid) as o, (select count(*)::int from public.crm_attributes where workspace_id = $1::uuid) as a, (select count(*)::int from public.crm_views where workspace_id = $1::uuid) as v, (select count(*)::int from public.crm_settings where workspace_id = $1::uuid) as s`, [W]);
    const want = { o: SEED.length, a: SEED.flatMap((x) => x.attributes).length, v: SEED.flatMap((x) => x.views).length, s: 1 };
    eq(await count(), want, "what's there");
    eq(await rpc(O, "crm_start", { p_ws: W }), false, "again");
    eq(await count(), want, "and nothing more");
    // two at the same moment: PGlite is one connection, so what's checked is that the second waits its turn on the same lock
    ok(/crm_lock\(p_ws\);\s*if exists/.test((await one(`select pg_get_functiondef('public.crm_start(uuid)'::regprocedure) as d`)).d), "looks again once it has the lock");
    eq(await rpc(X, "crm_start", { p_ws: W2 }), true, "the other workspace");
  });

  // ---------- the model by slug ----------
  let objects: Row = {}, attrs: Record<string, Row> = {}, theirs: Record<string, Row> = {};
  const load = async () => {
    objects = Object.fromEntries((await all(`select * from public.crm_objects where workspace_id = $1::uuid`, [W])).map((o) => [o.slug, o]));
    attrs = Object.fromEntries((await all(`select a.*, coalesce(o.slug, l.slug) as parent from public.crm_attributes a left join public.crm_objects o on o.id = a.object_id left join public.crm_lists l on l.id = a.list_id where a.workspace_id = $1::uuid`, [W])).map((a) => [`${a.parent}.${a.slug}`, a]));
    theirs = Object.fromEntries((await all(`select o.* from public.crm_objects o where workspace_id = $1::uuid`, [W2])).map((o) => [o.slug, o]));
  };
  await load();
  const id = (path: string) => { const a = attrs[path]; if (!a) throw new Error(`no attribute ${path}`); return a.id as string; };
  /** values by slug → by id */
  const vals = (object: string, v: Row) => Object.fromEntries(Object.entries(v).map(([k, x]) => [id(`${object}.${k}`), x]));
  const save = async (who: string, object: string, rows: Row[], source?: string) => await rpc(who, "crm_save_records", { p_ws: W, p_object: objects[object].id, p_rows: rows.map((r) => ({ ...r, values: vals(object, r.values ?? {}) })), ...(source ? { p_source: source } : {}) });
  const add = async (object: string, v: Row, who = M): Promise<string> => (await save(who, object, [{ values: v }])).saved[0].id;
  const edit = (object: string, rid: string, v: Row, who = M) => save(who, object, [{ id: rid, values: v }]);
  const rec = (rid: string) => one(`select * from public.crm_records where id = $1::uuid`, [rid]);
  const get = async (rid: string, path: string) => (await rec(rid))?.values?.[id(path)] ?? null;
  const hist = (rid: string) => all(`select h.kind, a.slug, h.old_value as o, h.new_value as n, h.actor, h.source from public.crm_changes h left join public.crm_attributes a on a.id = h.attribute_id where h.record_id = $1::uuid order by h.id`, [rid]);

  await test(`${tag}: the seed is the app's: links know each other, first views read as the demo's do`, async () => {
    for (const o of SEED) for (const a of o.attributes) {
      const got = attrs[`${o.slug}.${a.slug}`];
      eq([got.type, got.multi, got.required, got.unique, got.system, got.default_value], [a.type, !!a.multi, !!a.required, !!a.unique, true, a.default ?? null], `${o.slug}.${a.slug}`);
      if (a.type === "record") eq(got.config, { objects: (a.config?.objects ?? []).map((s) => objects[s].id), inverse: a.config?.inverse ? id(a.config.inverse) : null }, `${o.slug}.${a.slug} config`);
      else eq(got.config, JSON.parse(JSON.stringify(a.config ?? {})), `${o.slug}.${a.slug} config`);
    }
    for (const o of SEED) for (const v of o.views) {
      const got = await one(`select config, kind from public.crm_views where object_id = $1::uuid and name = $2`, [objects[o.slug].id, v.name]);
      eq([got.kind, got.config], [v.kind, seedViewConfig(v, (s) => id(`${o.slug}.${s}`))], `${o.slug}: ${v.name}`);
    }
  });

  // ---------- values ----------
  // an object with one attribute of every type
  const kinds = ["text", "number", "currency", "checkbox", "date", "timestamp", "rating", "select", "status", "name", "email", "phone", "domain", "url", "location", "user", "record"];
  await test(`${tag}: an object of your own, with every kind of attribute`, async () => {
    const o = await rpc(A, "crm_save_object", { p_ws: W, p_object: { singular: "Thing", plural: "Things", icon: "cube", color: "pink" } });
    eq([o.slug, o.kind, o.color, o.enabled], ["things", "custom", "pink", true], "the object");
    await load();
    eq([attrs["things.name"].type, attrs["things.name"].system], ["text", true], "its name attribute");
    eq((await all(`select name, kind from public.crm_views where object_id = $1::uuid`, [o.id])).map((v) => [v.name, v.kind]), [["All things", "table"]], "its first view");
    const opts = { options: [{ id: "red", title: "Red", color: "red" }, { title: "Deep Blue", color: "nope" }, { id: "old", title: "Old", color: "grey", archived: true }] };
    for (const k of kinds) await rpc(A, "crm_save_attribute", { p_ws: W, p_attribute: { objectId: o.id, title: `A ${k}`, type: k, config: k === "select" || k === "status" ? opts : k === "record" ? { objects: [objects.companies.id] } : {} } });
    await rpc(A, "crm_save_attribute", { p_ws: W, p_attribute: { objectId: o.id, title: "Tags", type: "select", multi: true, config: opts } });
    await load();
    eq(attrs["things.a_select"].config.options.map((x: Row) => [x.id, x.color]), [["red", "red"], ["deep-blue", "grey"], ["old", "grey"]], "options get ids and real colours");
    eq(attrs["things.a_currency"].config.currency, "GBP", "the workspace's currency");
  });

  const one_ = await add("things", { name: "One" });
  const acme = await add("companies", { name: "Acme", domains: ["acme.com"] });
  const good: [string, unknown, unknown][] = [
    ["a_text", "  Hello\r\nthere  ", "Hello\nthere"], ["a_text", 12, "12"], ["a_text", "   ", null], ["a_text", ["x"], "x"],
    ["a_number", "12.50", 12.5], ["a_number", -0.1, -0.1], ["a_number", "1e3", 1000], ["a_number", 0, 0], ["a_number", "", null], ["a_currency", 1999.999, 1999.999],
    ["a_checkbox", true, true], ["a_checkbox", "false", false], ["a_date", "2026-04-03", "2026-04-03"], ["a_date", "2028-02-29", "2028-02-29"], ["a_date", "2026-04-03T10:00:00Z", "2026-04-03"],
    ["a_timestamp", "2026-04-03T10:00:00+02:00", "2026-04-03T08:00:00.000Z"], ["a_timestamp", "2026-04-03T10:00:00.123Z", "2026-04-03T10:00:00.123Z"],
    ["a_rating", 4, 4], ["a_rating", "5", 5], ["a_rating", 0, null], ["a_select", "red", "red"], ["a_select", ["red"], "red"], ["a_status", "deep-blue", "deep-blue"], ["tags", ["red", "deep-blue", "red"], ["red", "deep-blue"]], ["tags", "red", ["red"]], ["tags", [], null],
    ["a_name", "Anne Marie Smith", { full: "Anne Marie Smith", first: "Anne Marie", last: "Smith" }], ["a_name", { first: " Jo ", last: "Bloggs" }, { full: "Jo Bloggs", first: "Jo", last: "Bloggs" }], ["a_name", { full: "Cher" }, { full: "Cher", last: "", first: "Cher" }], ["a_name", { first: "", last: "" }, null],
    ["a_email", " MAILTO:Jo@Example.ORG ", "jo@example.org"], ["a_phone", "+44 (0)20 7946 0000", "+442079460000"], ["a_phone", "0044 20 7946 0000", "+442079460000"],
    ["a_domain", "https://www.Acme.co.uk/about?x=1", "acme.co.uk"], ["a_domain", "jo@acme.co.uk", "acme.co.uk"], ["a_url", "Acme.com/", "https://acme.com"], ["a_url", "HTTP://Acme.com/A?b=C#d", "http://acme.com/A?b=C#d"],
    ["a_location", { city: " London ", country: "gb", x: 1 }, { city: "London", country: "GB" }], ["a_location", { city: "" }, null], ["a_user", M.toUpperCase(), M], ["a_record", acme, [acme]], ["a_record", [acme.toUpperCase(), acme], [acme]], ["a_record", [], null],
  ];
  await test(`${tag}: every type is kept in one form, whatever it's given`, async () => {
    for (const [slug, raw, want] of good) {
      const r = (await edit("things", one_, { [slug]: raw })).saved[0];
      eq(r.values[id(`things.${slug}`)] ?? null, want, `${slug} ← ${JSON.stringify(raw)}`);
    }
    eq(await get(one_, "things.a_record"), null, "an empty value isn't kept at all");
    ok(!(id("things.a_record") in (await rec(one_)).values), "no key for it");
  });
  await test(`${tag}: what doesn't fit is refused, saying which attribute and row, and nothing in the call is saved`, async () => {
    const other = (await rpc(X, "crm_save_records", { p_ws: W2, p_object: theirs.companies.id, p_rows: [{ values: {} }] })).saved[0].id;
    const jo = await add("people", { name: "Jo Bad" });
    const bad: [string, unknown][] = [
      ["a_text", { a: 1 }], ["a_text", "x".repeat(50001)], ["a_text", ["a", "b"]], ["a_number", "12 apples"], ["a_number", true], ["a_number", "NaN"], ["a_number", 1e16], ["a_currency", "£12"], ["a_checkbox", "maybe"], ["a_checkbox", 1],
      ["a_date", "2026-02-30"], ["a_date", "03/04/2026"], ["a_date", "2026-13-01"], ["a_timestamp", "tomorrow"], ["a_timestamp", "2026-02-30T10:00:00Z"], ["a_rating", 6], ["a_rating", 2.5], ["a_select", "Red"], ["a_select", "old"], ["a_select", ["red", "deep-blue"]], ["a_status", ["red", "deep-blue"]], ["tags", ["red", 4]],
      ["a_name", 5], ["a_email", "jo@"], ["a_email", "jo smith@x.com"], ["a_email", ["a@b.com", "c@d.com"]], ["a_phone", "020 7946 0000"], ["a_phone", "+44"], ["a_domain", "not a site"], ["a_domain", "localhost"], ["a_url", "javascript:alert(1)"], ["a_url", "http://user:pw@x.com"], ["a_url", "data:text/html,x"], ["a_url", "https://x.com/<script>"],
      ["a_location", "London"], ["a_location", { country: "Britain" }], ["a_user", X], ["a_user", G], ["a_user", S], ["a_user", P], ["a_user", NIL], ["a_user", "jo"], ["a_record", NIL], ["a_record", [jo]], ["a_record", other], ["a_record", "x"],
    ];
    for (const [slug, raw] of bad) {
      const d = await detail(edit("things", one_, { [slug]: raw }));
      eq([d.code, d.attributeId, d.recordId, d.row], ["CRM_INVALID", id(`things.${slug}`), one_, 0], `${slug} ← ${JSON.stringify(raw).slice(0, 60)}`);
    }
    const before = await num(`select count(*) from public.crm_records where workspace_id = $1::uuid`, [W]);
    const d = await detail(save(M, "things", [{ values: { name: "Fine" } }, { values: { a_number: "x" } }]));
    eq([d.code, d.row], ["CRM_INVALID", 1], "the second row");
    eq(await num(`select count(*) from public.crm_records where workspace_id = $1::uuid`, [W]), before, "and the first isn't there");
    await said(rpc(M, "crm_save_records", { p_ws: W, p_object: objects.things.id, p_rows: [{ values: { [id("people.job_title")]: "x" } }] }), "CRM_INVALID", "another object's attribute");
    await said(rpc(M, "crm_save_records", { p_ws: W, p_object: objects.people.id, p_rows: [{ values: { [id("people.last_email")]: "2026-01-01" } }] }), "CRM_READONLY", "a value Kanbo works out");
    await said(rpc(M, "crm_save_records", { p_ws: W, p_object: objects.people.id, p_rows: [{ id: acme, values: {} }] }), "CRM_NOT_FOUND", "a company saved as a person");
    await said(rpc(M, "crm_save_records", { p_ws: W, p_object: theirs.people.id, p_rows: [{ values: {} }] }), "CRM_NOT_FOUND", "another workspace's object");
    await said(rpc(M, "crm_save_records", { p_ws: W, p_object: objects.things.id, p_rows: Array.from({ length: 501 }, () => ({ values: {} })) }), "CRM_LIMIT", "501 rows");
    await said(rpc(M, "crm_save_records", { p_ws: W, p_object: objects.things.id, p_rows: { a: 1 } }), "CRM_INVALID", "not a list");
    for (const url of ["http://x.com/a.png", "javascript:alert(1)", "x"]) await said(save(M, "things", [{ id: one_, logoUrl: url }]), "CRM_INVALID", `logo ${url}`);
    eq((await save(M, "things", [{ id: one_, logoUrl: "https://x.com/a.png" }])).saved[0].logo_url, "https://x.com/a.png", "a logo");
  });

  await test(`${tag}: a picked option, person or link that has since gone may stay, but not be newly chosen`, async () => {
    const t1 = await add("things", { name: "Kept", tags: ["red", "deep-blue"] });
    const a = attrs["things.tags"];
    const now = await rpc(A, "crm_save_attribute", { p_ws: W, p_attribute: { id: a.id, config: { options: [{ id: "deep-blue", title: "Deep Blue", color: "blue" }, { id: "green", title: "Green", color: "green" }] } } });
    eq(now[0].config.options.map((x: Row) => [x.id, !!x.archived]), [["deep-blue", false], ["green", false], ["red", true]], "an option in use is archived, not lost; an unused one goes");
    eq((await edit("things", t1, { tags: ["red", "green"] })).saved[0].values[a.id], ["red", "green"], "kept");
    await said(add("things", { tags: ["red"] }), "CRM_INVALID", "newly chosen");
  });

  await test(`${tag}: names, and what stands in for one`, async () => {
    const p = await add("people", { name: "Sarah Jane Lee", email_addresses: ["sj@nowhere-special.io"] });
    eq((await rec(p)).name, "Sarah Jane Lee", "a person's name");
    eq((await edit("people", p, { name: null })).saved[0].name, "sj@nowhere-special.io", "their address without one");
    eq((await rec(await add("companies", { domains: ["just-a-site.com"] }))).name, "just-a-site.com", "a website");
    eq((await rec(await add("things", {}))).name, "", "nothing at all");
  });

  // ---------- unique ----------
  await test(`${tag}: a unique value belongs to one record: any of several, any spelling, and it can move within one call`, async () => {
    const a = await add("people", { name: "Uni A", email_addresses: ["a@uni.example", "a2@uni.example"] });
    const d = await detail(add("people", { name: "Uni B", email_addresses: ["b@uni.example", "A2@UNI.example"] }));
    eq([d.code, d.attributeId, d.recordId, d.row], ["CRM_UNIQUE", id("people.email_addresses"), a, 0], "taken, and by whom");
    ok((await err(add("people", { email_addresses: ["a@uni.example"] }))).includes("already used by Uni A"), "says who has it");
    const two = await detail(save(M, "people", [{ values: { email_addresses: ["same@uni.example"] } }, { values: { email_addresses: ["same@uni.example"] } }]));
    eq([two.code, two.row], ["CRM_UNIQUE", 1], "twice in one call");
    const b = await add("people", { name: "Uni B", email_addresses: ["b@uni.example"] });
    await save(M, "people", [{ id: a, values: { email_addresses: ["b@uni.example"] } }, { id: b, values: { email_addresses: ["a@uni.example"] } }]);
    eq([await get(a, "people.email_addresses"), await get(b, "people.email_addresses")], [["b@uni.example"], ["a@uni.example"]], "swapped");
    eq(await add("people", { name: "Uni C", email_addresses: ["a2@uni.example"] }).then(() => "ok"), "ok", "a value let go is free again");
    eq((await all(`select value from public.crm_unique where record_id = $1::uuid`, [a])).map((x) => x.value), ["b@uni.example"], "the index follows");
    ok(/duplicate key/.test(await err(pg.query(`insert into public.crm_unique (attribute_id, value, record_id, workspace_id) values ($1::uuid, 'a@uni.example', $2::uuid, $3::uuid)`, [id("people.email_addresses"), a, W]))), "the index itself refuses a second holder");
  });
  await test(`${tag}: one save at a time in a workspace: every writer takes its lock first`, async () => {
    const held = await pg.transaction(async (x) => {
      await x.query(`select set_config('role', 'authenticated', true), set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: M, role: "authenticated" })]);
      await x.query(sqlFor("crm_save_records", { p_ws: W, p_object: objects.things.id, p_rows: [{ values: {} }] }), params("crm_save_records", { p_ws: W, p_object: objects.things.id, p_rows: [{ values: {} }] }));
      await x.query(`select set_config('role', 'postgres', true)`);
      return Number((await x.query<{ n: number }>(`select count(*)::int as n from pg_locks where locktype = 'advisory' and granted`)).rows[0].n);
    });
    ok(held >= 1, "held to the end of the transaction");
    for (const f of ["crm_apply", "crm_save_entries", "crm_delete_records", "crm_merge_records", "crm_delete_entries", "crm_save_attribute", "crm_delete_attribute", "crm_save_object", "crm_delete_object", "crm_save_list", "crm_delete_list", "crm_save_task", "crm_log_activity"]) {
      ok((await one(`select string_agg(prosrc, '') as s from pg_proc where proname = $1`, [f])).s.includes("crm_lock("), `${f} takes it`);
    }
  });

  // ---------- required and rules ----------
  await test(`${tag}: required attributes: needed on a new record, never emptied, but old gaps don't block other edits`, async () => {
    const d = await detail(add("deals", { name: "No owner", owner: null }));
    eq([d.code, d.attributeId], ["CRM_REQUIRED", id("deals.owner")], "a new deal without an owner");
    const deal = await add("deals", { name: "Big one", stage: "lead", owner: M });
    eq((await detail(edit("deals", deal, { owner: null }))).code, "CRM_REQUIRED", "emptying it");
    await rpc(A, "crm_save_attribute", { p_ws: W, p_attribute: { id: id("deals.close_date"), required: true } });
    eq((await edit("deals", deal, { value: 10 })).saved[0].values[id("deals.value")], 10, "a gap from before doesn't stop an edit elsewhere");
    eq((await detail(add("deals", { name: "x", stage: "lead", owner: M }))).code, "CRM_REQUIRED", "but a new one needs it");
    eq((await svc("crm_svc_save_records", { p_ws: W, p_object: objects.deals.id, p_rows: [{ values: {} }], p_source: "email" })).saved.length, 1, "Kanbo filing an email isn't held to it");
    eq((await detail(svc("crm_svc_save_records", { p_ws: W, p_object: objects.deals.id, p_rows: [{ values: {} }], p_source: "workflow", p_depth: 1 }))).code, "CRM_REQUIRED", "a workflow is");
    await rpc(A, "crm_save_attribute", { p_ws: W, p_attribute: { id: id("deals.close_date"), required: false } });
  });
  await test(`${tag}: rules: "when this, that must be", with and/or inside each other, checked on every save`, async () => {
    const c = (slug: string, op: string, value?: unknown) => ({ col: { attr: id(`deals.${slug}`) }, op, value });
    const rule = (when: unknown, attribute: string, must: string, values: string[] = []) => asPerson<{ id: string }>(pg, A, `insert into public.crm_rules (workspace_id, object_id, name, when_filter, attribute_id, must, "values") values ($1::uuid, $2::uuid, 'Won needs a date', $3::jsonb, $4::uuid, $5, $6::text[]) returning id::text as id`, [W, objects.deals.id, JSON.stringify(when), id(`deals.${attribute}`), must, values]);
    const [r1] = await rule({ join: "and", items: [c("stage", "is", "won")] }, "close_date", "filled");
    const deal = await add("deals", { name: "Ruled", stage: "lead", owner: M });
    const d = await detail(edit("deals", deal, { stage: "won" }));
    eq([d.code, d.attributeId, d.recordId], ["CRM_RULE", id("deals.close_date"), deal], "won without a date");
    await edit("deals", deal, { stage: "won", close_date: "2026-05-01" });
    eq((await detail(edit("deals", deal, { close_date: null }))).code, "CRM_RULE", "nor emptied after");
    await pg.query(`update public.crm_rules set enabled = false where id = $1::uuid`, [r1.id]);
    await edit("deals", deal, { close_date: null });
    await pg.query(`update public.crm_rules set enabled = true where id = $1::uuid`, [r1.id]);
    eq((await edit("deals", deal, { value: 5 })).saved.length, 1, "already broken before the rule: other edits go through");
    for (const attr of [`$since:${id("deals.stage")}`, "$created_at"]) eq((await detail(rule({ join: "and", items: [{ join: "or", items: [{ col: { attr }, op: "gt", value: 30 }] }] }, "close_date", "filled"))).code, "CRM_INVALID", `${attr}: said, not silently never true`);
    const [named] = await rule({ join: "and", items: [{ col: { attr: "$name" }, op: "is", value: "Nobody" }] }, "close_date", "filled"); await pg.query(`delete from public.crm_rules where id = $1::uuid`, [named.id]);
    await rule({ join: "or", items: [{ join: "and", items: [c("value", "gt", 100), c("value", "lte", "500")] }, c("name", "contains", "VIP")] }, "owner", "one_of", [O]);
    eq((await detail(add("deals", { name: "a", stage: "lead", owner: M, value: 101 }))).code, "CRM_RULE", "the nested side");
    eq((await detail(add("deals", { name: "vip", stage: "lead", owner: M }))).code, "CRM_RULE", "the other side, any case");
    await add("deals", { name: "a", stage: "lead", owner: M, value: 501 });
    await add("deals", { name: "vip", stage: "lead", owner: O });
    await rule({ join: "and", items: [c("stage", "is", "lost")] }, "value", "empty");
    eq((await detail(add("deals", { name: "a", stage: "lost", owner: M, value: 1 }))).code, "CRM_RULE", "must be empty");
    await rule({ join: "and", items: [c("name", "sounds_like", "x")] }, "close_date", "filled");
    await rule({ join: "and", items: [{ col: { attr: id("companies.name"), via: [id("deals.associated_company")] }, op: "is", value: "x" }] }, "close_date", "filled");
    await add("deals", { name: "x", stage: "lead", owner: M });     // an operator nobody knows, or a value reached through a link, matches nothing
    await pg.query(`delete from public.crm_rules where workspace_id = $1::uuid`, [W]);
  });
  await test(`${tag}: a rule's filter means in the database what it means on screen: every type, every operator, set and empty`, async () => {
    const T = objects.things.id, full: Row = { a_text: "Crème Brûlée, twice", a_number: 12.5, a_currency: 1000, a_checkbox: true, a_date: "2026-04-03", a_timestamp: "2026-04-03T09:30:00Z", a_rating: 4, a_select: "red", a_status: "deep-blue", a_name: "José Álvarez", a_email: "jo@acme.com", a_phone: "+447700900123", a_domain: "acme.co.uk", a_url: "https://www.acme.com/about", a_location: { city: "London", country: "GB" }, a_user: M, a_record: [acme] };
    const now = new Date(), day = (n: number) => new Date(now.getTime() + n * 864e5).toISOString().slice(0, 10);
    const words = ["creme", "BRÛLÉE", "Crème Brûlée, twice", "twice", "zzz", "jo", "acme", "acme.com", "https://acme.co.uk/", "www.acme.com/about", "07700", "+44 7700 900123", "london", "red", "Deep Blue", "Alvarez", "", "  "];
    const give: Row = {
      number: [12.5, "12.5", 0, 4, 1000, "1,000", 1000.01, -3, "", null], currency: [1000, 12.5, 4, null], rating: [4, 3, 5, 12.5, null], checkbox: [true, false, "true", "", null],
      date: ["2026-04-03", "2026-04-02", "2026-04-04", day(0), "today", "", null], timestamp: ["2026-04-03", "2026-04-02", "2026-04-04", day(0), "today", "", null], select: ["red", ["red", "deep-blue"], "Deep Blue", ["old"], [], null], status: ["deep-blue", ["red", "deep-blue"], "Red", [], null],
      user: [M, "$me", [O], [M, O], { token: "me" }, [], null], record: [acme, [acme, one_], [one_], "Acme", "zzz", [], null],
    };
    const ranges = [{ unit: "day", n: 7, dir: "last" }, { unit: "week", n: 1, dir: "this" }, { unit: "month", n: 1, dir: "next" }, { unit: "quarter", n: 2, dir: "last" }, { unit: "year", n: 1, dir: "this" }, { unit: "week", n: 1, dir: "previous" }, { unit: "month", n: 12, dir: "previous" }, { from: "2026-04-01", to: "2026-04-30" }, { from: "2026-04-04" }, { to: "2026-04-03" }, { from: "2026-05-01", to: "2026-04-01" }];
    const mine = (await all(`select * from public.crm_attributes where object_id = $1::uuid and slug like 'a\\_%'`, [T])).map((a) => ({ id: a.id, workspaceId: W, objectId: T, listId: null, slug: a.slug, title: a.title, description: "", type: a.type, config: a.config, multi: a.multi, required: false, unique: false, system: false, archived: false, defaultValue: null, position: a.position }));
    const recs: Row[] = [];
    for (const v of [full, { ...full, a_date: day(0), a_timestamp: `${day(0)}T10:00:00Z`, a_checkbox: false, a_number: 0 }, { ...full, a_date: day(-6), a_timestamp: `${day(20)}T10:00:00Z` }, {}]) recs.push((await rec(await add("things", { name: "Cmp", ...v })))!);
    const names: Row = { [M]: "Max", [O]: "Olive", [A]: "Ada", [N]: "Nia" };
    const ctx = { attrs: new Map(mine.map((a) => [a.id, a])), objects: new Map(), me: M, now, tz: "UTC", currency: "GBP", members: [], memberName: (u: string) => names[u], record: (r: string) => (r === acme ? { id: acme, name: "Acme", values: {} } : undefined), listName: () => undefined } as unknown as EvalCtx;
    const asks: { a: Row; cond: Row }[] = [];
    for (const a of mine) for (const op of new Set([...opsFor(a.type as never, null), "is", "is_not", "any_of", "none_of", "contains", "not_contains", "starts_with", "gt", "gte", "lt", "lte", "before", "after", "empty", "not_empty"])) {
      if (a.type === "phone" && (op === "before" || op === "after")) continue;      // no screen offers it
      const col = { attr: a.id };
      if (op === "empty" || op === "not_empty") { asks.push({ a, cond: { col, op } }); continue; }
      if (op === "within") { for (const range of ranges) asks.push({ a, cond: { col, op, range } }); continue; }
      if (op === "between") { for (const value of a.type === "date" || a.type === "timestamp" ? [["2026-04-01", "2026-04-03"], ["2026-04-04", null], [null, null]] : [[1, 12.5], [2000, 5], [null, 4], [null, null]]) asks.push({ a, cond: { col, op, value } }); continue; }
      for (const value of give[a.type] ?? words) asks.push({ a, cond: { col, op, value } });
    }
    const wrong: string[] = []; let n = 0;
    const got = await all<{ i: number; r: number; y: boolean }>(`select c.n::int as i, r.n::int as r, coalesce(public.crm_match(c.x, r.x -> 'values', r.x ->> 'name', $3::uuid), true) as y from jsonb_array_elements($1::jsonb) with ordinality c(x, n), jsonb_array_elements($2::jsonb) with ordinality r(x, n)`, [JSON.stringify(asks.map((x) => x.cond)), JSON.stringify(recs.map((r) => ({ name: r.name, values: r.values }))), M]);
    for (const g of got) {
      const { a, cond } = asks[g.i - 1], r = recs[g.r - 1];
      const want = matches({ record: { id: r.id, workspaceId: W, objectId: T, name: r.name, values: r.values, comms: null, logoUrl: null, createdAt: "", createdBy: null, createdSource: "person", updatedAt: "" }, entry: null } as never, { join: "and", items: [cond] } as never, ctx);
      n++; if (want !== g.y) wrong.push(`${a.slug} ${cond.op} ${JSON.stringify(cond.value ?? cond.range ?? null)} on ${JSON.stringify(r.values[a.id] ?? null)}: screen ${want}, database ${g.y}`);
    }
    ok(n > 3000, `${n} answers compared`); eq([...new Set(wrong)].slice(0, 25), [], `${wrong.length} of ${n} differ`);
    // whole periods gone by, to the day at both ends
    const off: string[] = [];
    for (const unit of ["day", "week", "month", "quarter", "year"] as const) for (const count of [0, 1, 2]) {
      const range = { unit, n: count, dir: "previous" as const }, d = rangeDays(range, now, "UTC"), of = id("things.a_date");
      for (const [at, want] of [[addDays(d.from!, -1), false], [d.from!, true], [d.to!, true], [addDays(d.to!, 1), false]] as const) {
        const got = (await one<{ y: boolean | null }>(`select public.crm_match($1::jsonb, $2::jsonb, 'x', $3::uuid) as y`, [JSON.stringify({ join: "and", items: [{ col: { attr: of }, op: "within", range }] }), JSON.stringify({ [of]: at }), M])).y;
        if (got !== want) off.push(`${count} ${unit}: ${at} ${got}`);
      }
    }
    eq(off, [], "the last whole day, week, month, quarter and year");
    // and what only the database decides
    const m = async (f: unknown) => (await one<{ y: boolean | null }>(`select public.crm_match($1::jsonb, $2::jsonb, 'The Name', $3::uuid) as y`, [JSON.stringify(f), JSON.stringify(recs[0].values), M])).y;
    const num = { col: { attr: id("things.a_number") }, op: "gt", value: 5 }, no = { ...num, value: 50 }, un = { ...num, value: null };
    eq([await m(null), await m({ join: "and", items: [] }), await m({ join: "or", items: [un] }), await m({ join: "or", items: [un, no] }), await m({ join: "and", items: [un, num] }), await m({ join: "or", items: [no, { join: "and", items: [num, num] }] }), await m({ join: "and", items: [num, { join: "or", items: [no, no] }] })], [null, null, null, false, true, true, false], "groups, unfinished conditions");
    for (const bad of [{ ...num, op: "constructor" }, { ...num, op: "sounds_like" }, { ...num, col: { attr: NIL } }, { ...num, col: { attr: "x'); drop table" } }, { ...num, col: { attr: "$lists" } }, { ...num, col: { attr: id("companies.name"), via: [id("things.a_record")] } }, { ...num, col: "x" }, { op: "is" }, [num], "x"]) eq(await m({ join: "and", items: [bad] }), false, `matches nothing: ${JSON.stringify(bad)}`);
    eq(await m({ join: "and", items: [{ col: { attr: "$name" }, op: "contains", value: "NAME" }] }), true, "the record's name");
    let deep: Row = num; for (let i = 0; i < 40; i++) deep = { join: "and", items: [deep] }; eq(await m(deep), false, "forty groups deep is nobody's filter");
    await rpc(M, "crm_delete_records", { p_ws: W, p_ids: recs.map((r) => r.id) });
  });

  // ---------- relationships ----------
  await test(`${tag}: one-to-many (company and team) agrees from either side, and "one" moves`, async () => {
    const c1 = await add("companies", { name: "C1" }), c2 = await add("companies", { name: "C2" });
    const p1 = await add("people", { name: "P One", company: c1 }), p2 = await add("people", { name: "P Two" });
    eq(await get(c1, "companies.team"), [p1], "set on the person, there on the company");
    const r = await edit("companies", c1, { team: [p1, p2] });
    eq([await get(p2, "people.company"), r.related.map((x: Row) => x.id)], [[c1], [p2]], "set on the company, there on the person, who comes back as related");
    const moved = await edit("companies", c2, { team: [p2] });
    eq([await get(c1, "companies.team"), await get(p2, "people.company")], [[p1], [c2]], "moved, not doubled");
    eq(moved.related.map((x: Row) => x.id).sort(), [c1, p2].sort(), "both changed records come back");
    await edit("people", p1, { company: c2 });
    eq([await get(c1, "companies.team"), await get(c2, "companies.team")], [null, [p2, p1]], "moved from the person's side");
    await edit("people", p2, { company: null });
    eq(await get(c2, "companies.team"), [p1], "cleared");
    // both companies claim the same person in one call: the last one has them
    await save(M, "companies", [{ id: c1, values: { team: [p1, p2] } }, { id: c2, values: { team: [p2] } }]);
    eq([await get(c1, "companies.team"), await get(c2, "companies.team"), await get(p1, "people.company"), await get(p2, "people.company")], [[p1], [p2], [c1], [c2]], "one call, two claims");
    // many people joining one company in one call
    const many = (await save(M, "people", Array.from({ length: 60 }, (_, i) => ({ values: { name: `Bulk ${i}`, company: c1 } })))).saved.map((x: Row) => x.id);
    eq((await get(c1, "companies.team")).length, 61, "all of them, once each");
    eq(await num(`select count(*) from public.crm_changes where record_id = $1::uuid and attribute_id = $2::uuid and new_value @> to_jsonb($3::text)`, [c1, id("companies.team"), many[59]]), 1, "and one line of history on the company, not sixty");
    eq((await hist(p1)).filter((h) => h.slug === "company").map((h) => [h.o, h.n]).slice(-1), [[[c2], [c1]]], "the other side's history too");
  });
  await test(`${tag}: many-to-many (deals and people)`, async () => {
    const d1 = await add("deals", { name: "D1", stage: "lead", owner: M }), d2 = await add("deals", { name: "D2", stage: "lead", owner: M });
    const p1 = await add("people", { name: "Q One", associated_deals: [d1, d2] }), p2 = await add("people", { name: "Q Two" });
    eq([await get(d1, "deals.associated_people"), await get(d2, "deals.associated_people")], [[p1], [p1]], "from the person");
    await edit("deals", d1, { associated_people: [p2, p1] });
    eq([await get(p2, "people.associated_deals"), await get(p1, "people.associated_deals")], [[d1], [d1, d2]], "from the deal");
    await edit("deals", d1, { associated_people: null });
    eq([await get(p1, "people.associated_deals"), await get(p2, "people.associated_deals")], [[d2], null], "cleared");
  });
  let oneOne: [string, string] = ["", ""];
  await test(`${tag}: one-to-one, and an object linked to itself (manager and reports, spouse)`, async () => {
    const pair = await rpc(A, "crm_save_attribute", { p_ws: W, p_attribute: { objectId: objects.things.id, title: "Seat", type: "record", config: { objects: [objects.people.id] } }, p_inverse: { objectId: objects.people.id, title: "Thing", multi: false } });
    oneOne = [pair[0].id, pair[1].id];
    eq([pair[0].config, pair[1].config], [{ objects: [objects.people.id], inverse: pair[1].id }, { objects: [objects.things.id], inverse: pair[0].id }], "both ends know each other");
    const mr = await rpc(A, "crm_save_attribute", { p_ws: W, p_attribute: { objectId: objects.people.id, title: "Manager", type: "record", config: { objects: [objects.people.id] } }, p_inverse: { objectId: objects.people.id, title: "Reports", multi: true } });
    eq(mr.map((a: Row) => [a.slug, a.multi]), [["manager", false], ["reports", true]], "within one object");
    await load();
    const t1 = await add("things", { name: "T1" }), t2 = await add("things", { name: "T2" }), a = await add("people", { name: "Ann A" }), b = await add("people", { name: "Bob B" });
    await edit("things", t1, { seat: a }); await edit("things", t2, { seat: b });
    await edit("things", t1, { seat: b });
    eq([await get(t1, "things.seat"), await get(t2, "things.seat"), await get(a, "people.thing"), await get(b, "people.thing")], [[b], null, null, [t1]], "the old holders on both sides let go");
    await edit("people", a, { thing: t1 });
    eq([await get(t1, "things.seat"), await get(b, "people.thing")], [[a], null], "from the other side");
    const boss = await add("people", { name: "Boss" });
    await save(M, "people", [{ id: a, values: { manager: boss } }, { id: boss, values: { reports: [a, b] } }, { id: b, values: { manager: a } }]);
    eq([await get(boss, "people.reports"), await get(a, "people.reports"), await get(b, "people.manager"), await get(a, "people.manager")], [[a], [b], [a], [boss]], "both sides edited in one call: the last word holds, and both sides agree");
  });
  const agree = async (what: string) => {
    // every two-way link in the workspace, checked from both sides at once
    const bad = await all(`with l as (select a.id, a.config ->> 'inverse' as inv, r.id::text as rec, y.id as far, a.multi from public.crm_attributes a join public.crm_records r on r.object_id = a.object_id cross join lateral jsonb_array_elements_text(r."values" -> a.id::text) y(id)
        where a.workspace_id = $1::uuid and a.type = 'record' and a.config ->> 'inverse' is not null)
      select x.* from l x where not exists (select 1 from l z where z.id::text = x.inv and z.rec = x.far and z.far = x.rec)`, [W]);
    eq(bad, [], `${what}: both sides agree everywhere`);
    eq(await num(`select count(*) from public.crm_attributes a join public.crm_records r on r.object_id = a.object_id where a.workspace_id = $1::uuid and a.type = 'record' and not a.multi and jsonb_array_length(r."values" -> a.id::text) > 1`, [W]), 0, `${what}: no "one" side holds two`);
  };
  await test(`${tag}: relationships survive a few hundred random edits, from every side`, async () => {
    let seed = 7; const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
    const ps = (await save(M, "people", Array.from({ length: 8 }, (_, i) => ({ values: { name: `Rnd P${i}` } })))).saved.map((r: Row) => r.id), cs = (await save(M, "companies", Array.from({ length: 5 }, (_, i) => ({ values: { name: `Rnd C${i}` } })))).saved.map((r: Row) => r.id);
    const ds = (await save(M, "deals", Array.from({ length: 5 }, (_, i) => ({ values: { name: `Rnd D${i}`, stage: "lead", owner: M } })))).saved.map((r: Row) => r.id), ts = (await save(M, "things", Array.from({ length: 5 }, () => ({ values: {} })))).saved.map((r: Row) => r.id);
    const some = (xs: string[], n: number) => Array.from({ length: rnd(n + 1) }, () => xs[rnd(xs.length)]);
    const moves: (() => [string, Row[]])[] = [
      () => ["people", [0, 1].map(() => ({ id: ps[rnd(8)], values: { company: some(cs, 1), associated_deals: some(ds, 3), manager: some(ps, 1), thing: some(ts, 1) } }))],
      () => ["companies", [0, 1].map(() => ({ id: cs[rnd(5)], values: { team: some(ps, 4), associated_deals: some(ds, 3) } }))],
      () => ["deals", [0, 1].map(() => ({ id: ds[rnd(5)], values: { associated_company: some(cs, 1), associated_people: some(ps, 4) } }))],
      () => ["things", [0, 1].map(() => ({ id: ts[rnd(5)], values: { seat: some(ps, 1) } }))],
      () => ["people", [{ id: ps[rnd(8)], values: { reports: some(ps, 3) } }, { id: ps[rnd(8)], values: { manager: some(ps, 1), reports: some(ps, 2) } }]],
    ];
    for (let i = 0; i < 240; i++) { const [o, rows] = moves[rnd(moves.length)](); await save(M, o, rows); if (i % 40 === 39) await agree(`after ${i + 1}`); }
    await rpc(M, "crm_merge_records", { p_keep: ps[0], p_drop: ps[1], p_values: {} }); await agree("after a merge");
    await rpc(M, "crm_merge_records", { p_keep: cs[0], p_drop: cs[1], p_values: {} }); await agree("after merging companies");
    await rpc(M, "crm_delete_records", { p_ws: W, p_ids: [ps[2], cs[2], ds[2], ts[2]] }); await agree("after deleting");
    eq(await num(`select count(*) from public.crm_records r, unnest($2::text[]) d(id) where r.workspace_id = $1::uuid and r."values"::text like '%' || d.id || '%'`, [W, [ps[1], ps[2], cs[1], cs[2], ds[2], ts[2]]]), 0, "nothing points at what's gone");
  });
  await test(`${tag}: a one-way link made two-way later gets its other side filled in; not if the other side can only hold one`, async () => {
    const l = (await rpc(A, "crm_save_attribute", { p_ws: W, p_attribute: { objectId: objects.things.id, title: "Backers", type: "record", multi: true, config: { objects: [objects.companies.id] } } }))[0];
    await load();
    const c = await add("companies", { name: "Backer" }), t1 = await add("things", { name: "b1", backers: [c] }), t2 = await add("things", { name: "b2", backers: [c, acme] });
    await said(rpc(A, "crm_save_attribute", { p_ws: W, p_attribute: { id: l.id }, p_inverse: { objectId: objects.companies.id, title: "Backs", multi: false } }), "CRM_INVALID", "one can't hold two");
    await rpc(A, "crm_save_attribute", { p_ws: W, p_attribute: { id: l.id }, p_inverse: { objectId: objects.companies.id, title: "Backs", multi: true } });
    await load();
    eq([await get(c, "companies.backs"), await get(acme, "companies.backs")], [[t1, t2], [t2]], "filled in");
    await agree("after pairing");
    await said(rpc(A, "crm_save_attribute", { p_ws: W, p_attribute: { objectId: objects.things.id, title: "x", type: "record", config: { objects: [objects.people.id] } }, p_inverse: { objectId: theirs.people.id, title: "y", multi: true } }), "CRM_NOT_FOUND", "with another workspace's object");
    await rpc(A, "crm_delete_attribute", { p_id: l.id }); await load();
    ok(!attrs["companies.backs"] && !attrs["things.backers"], "deleting one end deletes both");
    ok(!JSON.stringify((await rec(c)).values).includes(t1), "and the values");
  });

  // ---------- people and their companies ----------
  await test(`${tag}: a new person is put at the company their email is from, made if need be, never for a mail provider`, async () => {
    const p1 = await save(M, "people", [{ values: { name: "At Acme", email_addresses: ["x@acme.com"] } }]);
    eq([p1.saved[0].values[id("people.company")], p1.related.map((r: Row) => r.id)], [[acme], [acme]], "the company with that domain");
    eq(await get(await add("people", { email_addresses: ["x@mail.acme.com"] }), "people.company"), [acme], "or a part of it");
    const p2 = await save(M, "people", [{ values: { name: "New Co", email_addresses: ["x@blue-river.co.uk"] } }, { values: { name: "Same Co", email_addresses: ["y@blue-river.co.uk"] } }]);
    const co = p2.related.find((r: Row) => r.object_id === objects.companies.id);
    eq([co?.name, co?.values[id("companies.domains")], co?.values[id("companies.team")].length], ["Blue River", ["blue-river.co.uk"], 2], "a new company, once, with both people");
    eq(await get(await add("people", { email_addresses: ["someone.new@gmail.com"] }), "people.company"), null, "not Gmail");
    eq(await get(await add("people", { email_addresses: ["z@acme.com"], company: null }), "people.company"), null, "nor when they said none");
    await pg.query(`update public.crm_settings set create_companies = false where workspace_id = $1::uuid`, [W]);
    eq(await get(await add("people", { email_addresses: ["x@not-made.example"] }), "people.company"), null, "nor when it's switched off");
    await pg.query(`update public.crm_settings set create_companies = true, block_list = '{blocked.example}' where workspace_id = $1::uuid`, [W]);
    eq(await get(await add("people", { email_addresses: ["x@blocked.example"] }), "people.company"), null, "nor for a blocked domain");
  });

  // ---------- history ----------
  await test(`${tag}: every change is written down: what, from, to, who, and where it came from`, async () => {
    const r = await add("things", { name: "Hist", a_number: 1 });
    await edit("things", r, { a_number: 2, a_text: "x" }, O); await edit("things", r, { a_number: 2 }); await edit("things", r, { a_number: null });
    eq((await hist(r)).map((h) => [h.kind, h.slug, h.o, h.n, h.actor]), [["created", null, null, null, M], ["value", "name", null, "Hist", M], ["value", "a_number", null, 1, M], ["value", "a_text", null, "x", O], ["value", "a_number", 1, 2, O], ["value", "a_number", 2, null, M]].sort((x, y) => 0), "the lot, and nothing for a save that changes nothing");
    for (const [asked, kept] of [["system", "person"], ["workflow", "person"], ["email", "person"], ["merge", "person"], ["nonsense", "person"], ["import", "import"], ["ai", "ai"], ["api", "api"]]) {
      const x = (await save(M, "things", [{ values: {} }], asked)).saved[0];
      eq([x.created_source, (await hist(x.id))[0].source], [kept, kept], `a person claiming "${asked}"`);
    }
    const s = (await svc("crm_svc_save_records", { p_ws: W, p_object: objects.things.id, p_rows: [{ values: {} }], p_source: "workflow", p_actor: null, p_depth: 1 })).saved[0];
    eq([s.created_source, s.created_by], ["workflow", null], "Kanbo itself may");
    const wide = (await rec(r)).id;
    const people = (await save(M, "people", Array.from({ length: 130 }, (_, i) => ({ values: { name: `Wide ${i}` } })))).saved.map((x: Row) => x.id);
    const big = await add("companies", { name: "Big", team: people });
    await edit("companies", big, { team: people.slice(1) });
    const last = (await hist(big)).filter((h) => h.slug === "team").pop()!;
    eq([last.o, last.n], [[people[0]], null], "a very long list of links keeps only what left and what joined");
    ok(wide, "");
  });

  // ---------- upsert ----------
  await test(`${tag}: import: find by a unique value, create, update or both; each row on its own`, async () => {
    const up = (rows: Row[], mode = "both", match: string | null = id("people.email_addresses")) => rpc(M, "crm_upsert_records", { p_ws: W, p_object: objects.people.id, p_match: match, p_mode: mode, p_rows: rows.map((r) => ({ ...r, values: vals("people", r.values ?? {}) })), p_source: "import" });
    const a = await add("people", { name: "Imp A", email_addresses: ["imp.a@x.example"] });
    const res = await up([{ values: { job_title: "Boss" }, matchValue: "IMP.A@x.example" }, { values: { name: "Imp B", email_addresses: ["imp.b@x.example"] } }, { values: { name: "Bad", phone_numbers: ["123"] } }, { values: { name: "Dup", email_addresses: ["imp.c@x.example"], job_title: "1" } }, { values: { email_addresses: ["imp.c@x.example"], job_title: "2" } }]);
    eq(res.map((r: Row) => [r.row, r.outcome]), [[0, "updated"], [1, "created"], [2, "failed"], [3, "created"], [4, "updated"]], "outcomes");
    ok(res[2].error.includes("isn’t a phone number") && !res[2].error.startsWith("CRM_"), `a sentence for people: ${res[2].error}`);
    eq([await get(a, "people.job_title"), await get(res[4].id, "people.job_title")], ["Boss", "2"], "values");
    const more = await up([{ values: { email_addresses: ["imp.a@x.example", "imp.a2@x.example"] } }]);
    eq([more[0].id, await get(a, "people.email_addresses")], [a, ["imp.a@x.example", "imp.a2@x.example"]], "a second address is added, the first kept");
    eq((await up([{ values: { email_addresses: ["nobody@x.example"] } }, { values: { email_addresses: ["imp.a@x.example"], job_title: "Z" } }], "update")).map((r: Row) => r.outcome), ["skipped", "updated"], "update only");
    eq((await up([{ values: { email_addresses: ["imp.a@x.example"] } }], "create"))[0].outcome, "skipped", "create only");
    eq((await up([{ values: { job_title: "By id" }, matchValue: a }], "both", "$record_id"))[0], { row: 0, id: a, outcome: "updated" }, "by record id");
    eq((await up([{ values: { name: "Always" } }], "both", null))[0].outcome, "created", "without matching");
    await said(up([], "both", id("people.job_title")), "CRM_INVALID", "matching on something that isn't unique");
    await said(up(Array.from({ length: 201 }, () => ({ values: {} }))), "CRM_LIMIT", "201 rows");
    eq((await up([{ matchValue: acme, values: {} }], "update", "$record_id"))[0].outcome, "skipped", "a company's id among people");
  });

  // ---------- access ----------
  const secret = (await rpc(A, "crm_save_object", { p_ws: W, p_object: { singular: "Secret", plural: "Secrets", access: { workspace: 0, members: { [N]: 1 } } } })).id;
  const hush = (await rpc(A, "crm_save_records", { p_ws: W, p_object: secret, p_rows: [{ values: {} }] })).saved[0].id;
  const list = await rpc(M, "crm_save_list", { p_ws: W, p_list: { name: "Pipeline", objectId: objects.companies.id, icon: "list" }, p_attributes: [{ title: "Stage", type: "status", required: true, config: { options: [{ id: "new", title: "New" }, { id: "done", title: "Done" }] }, defaultValue: "new" }, { title: "Lead", type: "user", defaultValue: { token: "me" } }] });
  const entry = (await rpc(M, "crm_save_entries", { p_list: list.id, p_rows: [{ recordId: acme }] }))[0];
  await load();
  await test(`${tag}: levels: the most generous of workspace and own; owners and admins always full; nobody else at all`, async () => {
    const lvl = async (u: string, access: Row) => (await one<{ n: number }>(`select public.crm_level_of($1::uuid, $2::uuid, $3::jsonb) as n`, [u, W, JSON.stringify(access)])).n;
    eq([await lvl(M, { workspace: 0, members: {} }), await lvl(M, { workspace: 1, members: { [M]: 3 } }), await lvl(M, { workspace: 2, members: { [M]: 1 } }), await lvl(M, {}), await lvl(M, { workspace: 9 }), await lvl(M, { workspace: "x", members: 4 })], [0, 3, 2, 0, 0, 0], "a member");
    for (const u of [O, A]) eq(await lvl(u, { workspace: 0, members: {} }), 3, "owner, admin");
    for (const [w, u] of Object.entries(OUTSIDE)) eq(await lvl(u, { workspace: 3, members: { [u]: 3 } }), 0, `${w}, even when named`);
  });
  const TABLES = (await all<{ t: string }>(`select c.relname as t from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relname like 'crm\\_%' order by 1`)).map((r) => r.t);
  const SERVICE = ["crm_unique", "crm_search_index", "crm_interactions", "crm_interaction_records", "crm_mailbox_state", "crm_events", "crm_hooks",
    "crm_workflow_secrets", "crm_import_items", "crm_not_duplicates", "crm_merged", "crm_summaries", "crm_forgotten", "crm_forget_keys", "crm_research", "crm_enrich_state", "crm_webhook_filters", "crm_webhook_queue"];
  // one row in every table, so "nothing" means refused, not empty
  const box = (await one(`insert into public.crm_mailboxes (workspace_id, user_id, address) values ($1::uuid, $2::uuid, 'max@acme.com') returning id::text as id`, [W, M])).id;
  await pg.query(`insert into public.crm_mailbox_state (mailbox_id) values ($1::uuid)`, [box]);
  const dash = (await asPerson(pg, M, `insert into public.crm_dashboards (workspace_id, name) values ($1::uuid, 'Sales') returning *`, [W]))[0];
  const report = (await asPerson(pg, M, `insert into public.crm_reports (workspace_id, dashboard_id, name, type) values ($1::uuid, $2::uuid, 'Won', 'insight') returning *`, [W, dash.id]))[0];
  const step = { id: "s1", delayDays: 0, subject: "Hi", body: "Hello", reply: false };
  const seq = (await asPerson(pg, M, `insert into public.crm_sequences (workspace_id, name, steps) values ($1::uuid, 'Intro', $2::jsonb) returning *`, [W, JSON.stringify([step])]))[0];
  const flow = (await asPerson(pg, M, `insert into public.crm_workflows (workspace_id, name) values ($1::uuid, 'Flow') returning *`, [W]))[0];
  const note = (await asPerson(pg, M, `insert into public.crm_notes (workspace_id, record_id, title, text) values ($1::uuid, $2::uuid, 'Note', 'words') returning *`, [W, acme]))[0];
  const comment = (await asPerson(pg, M, `insert into public.crm_comments (workspace_id, record_id, body) values ($1::uuid, $2::uuid, 'First') returning *`, [W, acme]))[0];
  const filePath = `${W}/${acme}/11111111-1111-4111-8111-111111111111-plan.pdf`;
  await asPerson(pg, M, `insert into public.crm_files (workspace_id, record_id, name, path, size) values ($1::uuid, $2::uuid, 'plan.pdf', $3, 10)`, [W, acme, filePath]);
  await asPerson(pg, M, `insert into public.crm_calls (workspace_id, title, record_ids) values ($1::uuid, 'Call', array[$2::uuid])`, [W, acme]);
  await asPerson(pg, M, `insert into public.crm_email_templates (workspace_id, name) values ($1::uuid, 'T')`, [W]);
  await asPerson(pg, M, `insert into public.crm_note_templates (workspace_id, name) values ($1::uuid, 'T')`, [W]);
  await asPerson(pg, M, `insert into public.crm_favorites (workspace_id, kind, ref_id) values ($1::uuid, 'record', $2::uuid)`, [W, acme]);
  await pg.query(`insert into public.crm_enrollments (workspace_id, sequence_id, record_id, email, user_id, mailbox_id) values ($1::uuid, $2::uuid, $3::uuid, 'a@b.co', $4::uuid, $5::uuid)`, [W, seq.id, acme, M, box]);
  await pg.query(`insert into public.crm_outbox (workspace_id, user_id, mailbox_id) values ($1::uuid, $2::uuid, $3::uuid)`, [W, M, box]);
  await pg.query(`insert into public.crm_workflow_runs (workspace_id, workflow_id) values ($1::uuid, $2::uuid)`, [W, flow.id]);
  await pg.query(`insert into public.crm_events (workspace_id, workflow_id, type) values ($1::uuid, $2::uuid, 'manual')`, [W, flow.id]);
  await pg.query(`insert into public.crm_hooks (workspace_id, workflow_id, secret) values ($1::uuid, $2::uuid, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')`, [W, flow.id]);
  await pg.query(`insert into public.crm_summaries (record_id, text) values ($1::uuid, 'sum')`, [acme]);
  await pg.query(`insert into public.crm_unsubscribes (workspace_id, email) values ($1::uuid, 'no@more.example')`, [W]);
  await pg.query(`insert into public.crm_notices (workspace_id, user_id, kind, title) select $1::uuid, u, 'workflow', 'n' from unnest($2::uuid[]) u`, [W, [O, A, M, G, S, X]]);
  // (the last wave's tables: crmA.ts and crmB.ts look closer)
  for (const u of [M, A]) {
    await asPerson(pg, u, `insert into public.crm_chats (workspace_id, title) values ($1::uuid, 'Chat')`, [W]);
    await asPerson(pg, u, `insert into public.crm_ai_profiles (workspace_id, text) values ($1::uuid, 'Me')`, [W]);
  }
  await asPerson(pg, M, `insert into public.crm_prompts (workspace_id, title, text, shared) values ($1::uuid, 'P', 'x', true)`, [W]);
  await asPerson(pg, M, `insert into public.crm_call_templates (workspace_id, name) values ($1::uuid, 'T')`, [W]);
  await pg.query(`insert into public.crm_activity_kinds (workspace_id, name) values ($1::uuid, 'Site visit')`, [W]);
  const imp = (await one(`insert into public.crm_imports (workspace_id, name, status, created_by) values ($1::uuid, 'people.csv', 'done', $2::uuid) returning id::text as id`, [W, M])).id;
  await pg.query(`insert into public.crm_import_items (import_id, workspace_id, what, ref_id) values ($1::uuid, $2::uuid, 'record', $3::uuid)`, [imp, W, acme]);
  await pg.query(`insert into public.crm_not_duplicates (workspace_id, a, b) values ($1::uuid, least($2::uuid, $3::uuid), greatest($2::uuid, $3::uuid))`, [W, acme, hush]);
  await pg.query(`insert into public.crm_merged (workspace_id, id, into_id) values ($1::uuid, gen_random_uuid(), $2::uuid)`, [W, acme]);
  await pg.query(`insert into public.crm_workflow_versions (workflow_id, version, workspace_id, graph) values ($1::uuid, 1, $2::uuid, '{}')`, [flow.id, W]);
  await pg.query(`insert into public.crm_workflow_secrets (workflow_id, workspace_id, block, name, value) values ($1::uuid, $2::uuid, 'b', 'x-key', 's')`, [flow.id, W]);
  await pg.query(`insert into public.crm_forgotten (workspace_id, code) values ($1::uuid, repeat('a', 64))`, [W]);
  await pg.query(`insert into public.crm_forget_keys (workspace_id, secret) values ($1::uuid, repeat('b', 64)) on conflict do nothing`, [W]);
  await pg.query(`insert into public.crm_research (workspace_id, day, used) values ($1::uuid, current_date, 1)`, [W]);
  await pg.query(`insert into public.crm_enrich_state (workspace_id, record_id) values ($1::uuid, $2::uuid)`, [W, acme]);
  const off = (await asPerson(pg, M, `select public.crm_save_webhook($1::uuid, $2::jsonb) as w`, [W, JSON.stringify({ url: "https://hooks.example.com/x", events: ["record.created"], objectIds: [objects.people.id] })]))[0].w;
  await asPerson(pg, M, `select public.crm_save_webhook($1::uuid, $2::jsonb)`, [W, JSON.stringify({ id: off.id, active: false })]);
  await pg.query(`insert into public.crm_webhook_queue (workspace_id, tx, event, subject, object_id, record_id) values ($1::uuid, 1, 'record.created', $2::uuid, $3::uuid, $2::uuid)`, [W, acme, objects.companies.id]);
  const task1 = await rpc(M, "crm_save_task", { p_ws: W, p_task: { title: "Ring Acme", recordIds: [acme] } });
  await rpc(M, "crm_log_activity", { p_ws: W, p_activity: { kind: "call", at: "2026-01-05T10:00:00Z", title: "Intro call", body: "Went well", outcome: "Connected", recordIds: [acme] } });
  await rpc(A, "crm_save_records", { p_ws: W, p_object: objects.companies.id, p_rows: [{ values: {} }] });
  await asPerson(pg, A, `insert into public.crm_rules (workspace_id, object_id, name, enabled, attribute_id) values ($1::uuid, $2::uuid, 'Off', false, $3::uuid)`, [W, objects.deals.id, id("deals.value")]);

  await test(`${tag}: every table, for everyone: the team reads, guests, suspended, invited and other workspaces' people read nothing, anon is refused`, async () => {
    for (const x of TABLES) {
      const total = await num(`select count(*) from public.${x}`);
      ok(total > 0, `${x} has something in it to hide`);
      ok(/permission denied/.test(await err(role("anon", `select 1 from public.${x} limit 1`))), `anon ${x}`);
      // (what's refused by a grant is refused to everybody alike: one role. And each refusal costs PGlite a little stack for good, so it's tried once)
      if (SERVICE.includes(x)) { ok(/permission denied/.test(await err(asPerson(pg, O, `select 1 from public.${x} limit 1`))), `owner ${x}`); eq(await one(`select has_table_privilege('authenticated', $1, 'select') or has_any_column_privilege('authenticated', $1, 'select') as may`, [`public.${x}`]), { may: false }, `everyone ${x}`); continue; }
      for (const [w, u] of Object.entries(OUTSIDE)) {
        const where = x === "crm_task_links" ? `record_id in ('${acme}')` : `workspace_id = '${W}'`;
        eq((await asPerson<{ n: number }>(pg, u, `select count(*)::int as n from public.${x} where ${where}`))[0].n, 0, `${w} reading ${x}`);
      }
      ok((await asPerson<{ n: number }>(pg, x === "crm_favorites" || x === "crm_outbox" ? M : A, `select count(*)::int as n from public.${x}`))[0].n > 0, `the team reads ${x}`);
    }
  });
  await test(`${tag}: nobody writes a table directly but the ones meant for it, and outsiders none`, async () => {
    const OPEN = ["crm_views", "crm_rules", "crm_notes", "crm_comments", "crm_files", "crm_calls", "crm_email_templates", "crm_note_templates", "crm_sequences", "crm_workflows", "crm_dashboards", "crm_reports", "crm_favorites", "crm_settings", "crm_notices",
      "crm_chats", "crm_prompts", "crm_ai_profiles", "crm_call_templates"];
    const COLUMN: Row = { crm_chats: "title", crm_prompts: "title", crm_ai_profiles: "text", crm_notices: "read_at", crm_files: "name", crm_calls: "title", crm_favorites: "folder", crm_settings: "postal_address", crm_comments: "resolved_at", crm_notes: "title" };
    for (const x of TABLES) for (const [w, u] of Object.entries({ ...INSIDE, ...OUTSIDE })) {
      const inside = u in { [O]: 1, [A]: 1, [M]: 1 };
      if (!OPEN.includes(x)) {
        if (u !== O) continue;                    // a grant, so the same for everybody: tried once, and asked about below
        eq(await one(`select has_table_privilege('authenticated', $1, 'insert, update, delete, truncate') or has_any_column_privilege('authenticated', $1, 'insert, update') as may`, [`public.${x}`]), { may: false }, `everyone writing ${x}`);
        for (const q of [`delete from public.${x}`, `insert into public.${x} default values`]) ok(/permission denied/.test(await err(asPerson(pg, u, q))), `${w}: ${q}`);
        ok(/permission denied/.test(await err(asPerson(pg, u, `update public.${x} set ${(await one(`select column_name as c from information_schema.columns where table_schema = 'public' and table_name = $1 and is_updatable = 'YES' and is_identity = 'NO' and is_generated = 'NEVER' order by ordinal_position desc limit 1`, [x])).c} = null`))), `${w} updating ${x}`);
      } else if (!inside) {
        const c = COLUMN[x] ?? "name";
        eq((await asPerson(pg, u, `update public.${x} set ${c} = ${c} where workspace_id = '${W}' returning 1 as n`)).length, 0, `${w} updating ${x}`);
        if (x !== "crm_notices" && x !== "crm_settings") eq((await asPerson(pg, u, `delete from public.${x} where workspace_id = '${W}' returning 1 as n`)).length, 0, `${w} deleting ${x}`);
      }
    }
    for (const [w, u] of Object.entries(OUTSIDE)) {
      const tries: Row = {
        view: [`insert into public.crm_views (workspace_id, object_id, name, personal) values ($1::uuid, $2::uuid, 'x', true)`, [W, objects.people.id]], rule: [`insert into public.crm_rules (workspace_id, object_id, attribute_id) values ($1::uuid, $2::uuid, $3::uuid)`, [W, objects.deals.id, id("deals.value")]],
        note: [`insert into public.crm_notes (workspace_id, record_id, title) values ($1::uuid, $2::uuid, 'x')`, [W, acme]], "standalone note": [`insert into public.crm_notes (workspace_id, title) values ($1::uuid, 'x')`, [W]], comment: [`insert into public.crm_comments (workspace_id, record_id, body) values ($1::uuid, $2::uuid, 'x')`, [W, acme]],
        file: [`insert into public.crm_files (workspace_id, record_id, name, path) values ($1::uuid, $2::uuid, 'x', $3)`, [W, acme, `${W}/${acme}/22222222-2222-4222-8222-222222222222-x`]], call: [`insert into public.crm_calls (workspace_id, title) values ($1::uuid, 'x')`, [W]],
        template: [`insert into public.crm_email_templates (workspace_id, name) values ($1::uuid, 'x')`, [W]], "note template": [`insert into public.crm_note_templates (workspace_id, name) values ($1::uuid, 'x')`, [W]], sequence: [`insert into public.crm_sequences (workspace_id, name) values ($1::uuid, 'x')`, [W]],
        workflow: [`insert into public.crm_workflows (workspace_id, name) values ($1::uuid, 'x')`, [W]], dashboard: [`insert into public.crm_dashboards (workspace_id, name) values ($1::uuid, 'x')`, [W]], report: [`insert into public.crm_reports (workspace_id, dashboard_id, name, type) values ($1::uuid, $2::uuid, 'x', 'insight')`, [W, dash.id]],
        favourite: [`insert into public.crm_favorites (workspace_id, kind, ref_id) values ($1::uuid, 'record', $2::uuid)`, [W, acme]], settings: [`insert into public.crm_settings (workspace_id) values ($1::uuid)`, [W]], notice: [`insert into public.crm_notices (workspace_id, user_id, kind, title) values ($1::uuid, $2::uuid, 'mention', 'x')`, [W, M]],
      };
      for (const [what, [sql, p]] of Object.entries(tries)) await refused(asPerson(pg, u, sql, p), `${w} adding a ${what}`);
    }
  });
  await test(`${tag}: every function, for everyone: outsiders are refused, anon can't even call, nobody but Kanbo reaches a twin or a helper`, async () => {
    const talk = (await one(`select id::text as id from public.crm_interactions where workspace_id = $1::uuid and title = 'Intro call'`, [W])).id, kind = (await one(`select id::text as id from public.crm_activity_kinds where workspace_id = $1::uuid`, [W])).id;
    const asked = (await one(`select id::text as id from public.crm_notices where workspace_id = $1::uuid and user_id = $2::uuid limit 1`, [W, M])).id;
    const calls: Record<string, Row> = {
      crm_start: { p_ws: W }, crm_save_records: { p_ws: W, p_object: objects.people.id, p_rows: [{ values: {} }] }, crm_upsert_records: { p_ws: W, p_object: objects.people.id, p_match: null, p_mode: "both", p_rows: [{ values: {} }] }, crm_delete_records: { p_ws: W, p_ids: [acme] },
      crm_merge_records: { p_keep: acme, p_drop: hush, p_values: {} }, crm_save_entries: { p_list: list.id, p_rows: [{ recordId: acme }] }, crm_delete_entries: { p_list: list.id, p_ids: [entry.id] }, crm_save_object: { p_ws: W, p_object: { id: objects.people.id, singular: "Hacked" } }, crm_delete_object: { p_id: objects.things.id },
      crm_save_attribute: { p_ws: W, p_attribute: { objectId: objects.people.id, title: "x", type: "text" } }, crm_delete_attribute: { p_id: id("things.a_text") }, crm_reorder_attributes: { p_ids: [id("people.name")] }, crm_save_list: { p_ws: W, p_list: { name: "x", objectId: objects.people.id } }, crm_duplicate_list: { p_id: list.id, p_name: "x" }, crm_delete_list: { p_id: list.id },
      crm_search: { p_ws: W, p_q: "a" }, crm_interactions: { p_ws: W }, crm_activity_counts: { p_ws: W }, crm_activity_records: { p_ws: W }, crm_log_activity: { p_ws: W, p_activity: { kind: "call", title: "x", recordIds: [acme] } }, crm_tasks: { p_ws: W }, crm_save_task: { p_ws: W, p_task: { title: "x" } }, crm_carry_links: { p_ws: W, p_from: task1.id, p_to: task1.id }, crm_delete_task: { p_ws: W, p_id: task1.id }, crm_publish_sequence: { p_id: seq.id }, crm_publish_workflow: { p_id: flow.id },
      // (the last wave's second half: more of each in crmB.ts)
      crm_restore_version: { p_id: flow.id, p_version: 1 }, crm_save_import: { p_ws: W, p_import: { name: "x" } }, crm_delete_import: { p_ws: W, p_id: NIL }, crm_undo_import: { p_ws: W, p_id: NIL }, crm_import_activity: { p_ws: W, p_import: NIL, p_kind: "notes", p_rows: [] },
      crm_find_duplicates: { p_ws: W, p_object: objects.people.id }, crm_not_duplicates: { p_ws: W, p_a: acme, p_b: hush }, crm_opt_outs: { p_ws: W }, crm_add_opt_outs: { p_ws: W, p_emails: ["a@b.com"] }, crm_remove_opt_out: { p_ws: W, p_email: "a@b.com" },
      crm_owned_by: { p_ws: W, p_user: M }, crm_hand_over: { p_ws: W, p_from: M, p_to: O, p_what: ["tasks"] },
      crm_interaction: { p_ws: W, p_id: talk }, crm_link_interaction: { p_ws: W, p_id: talk, p_add: [acme], p_remove: [] }, crm_save_activity: { p_ws: W, p_id: talk, p_patch: { title: "x" } }, crm_delete_activity: { p_ws: W, p_id: talk },
      crm_answer_access: { p_notice: asked, p_allow: true }, crm_search_activity: { p_ws: W, p_q: "acme" }, crm_comment_counts: { p_ws: W, p_object: objects.people.id }, crm_save_activity_kind: { p_ws: W, p_kind: { name: "x" } }, crm_delete_activity_kind: { p_ws: W, p_id: kind },
    };
    eq(Object.keys(calls).sort(), [...(await one<{ x: string[] }>(`select public.crm_rpcs() as x`)).x].sort(), "all of them are here");
    for (const [fn, args] of Object.entries(calls)) {
      for (const [w, u] of Object.entries(OUTSIDE)) await refused(rpc(u, fn, args), `${w} calling ${fn}`);
      ok(/permission denied/.test(await err(role("anon", sqlFor(fn, args), params(fn, args)))), `anon calling ${fn}`);
      const twin = fn.replace("crm_", "crm_svc_");
      for (const u of [O, M, X]) ok(/permission denied/.test(await err(rpc(u, twin, { ...args, p_actor: O, p_depth: 1 }))), `${twin} from a browser`);
      // a twin acting for one of them by hand has their access, not Kanbo's
      if (fn !== "crm_start") for (const u of [G, S, X]) await refused(svc(twin, { ...args, p_actor: u, p_depth: 0 }), `${twin} for someone without access`);
    }
    for (const h of [`crm_apply('${W}', '${objects.people.id}', '[]', 'person', true, null)`, `crm_ctx_open(null, 0, 'system')`, `crm_level_of('${O}', '${W}', '{}')`, `crm_role_of('${O}', '${W}')`, `crm_notify('${W}', '${O}', 'mention', 'x', '', '/crm')`, `crm_record_level_of('${O}', '${acme}')`, `crm_emit('${W}', 'manual', null, null, null, null, null, '{}', 'x')`, `crm_svc_save_note('${W}', '{}')`, `crm_svc_set_comms('${W}', '[]')`, `crm_set_link('${acme}', null, '{}', 'x', false)`, `crm_unlink('${W}', '{}', null, 'x')`, `crm_task_project('${W}')`, `crm_next_due(current_date, 'daily')`]) {
      ok(/permission denied/.test(await err(asPerson(pg, O, `select public.${h}`))), `the owner calling ${h.split("(")[0]}`);
    }
    // naming yourself Kanbo through the setting gets you nowhere: a browser can't set it, and here it's shown the calls don't depend on hiding that
    eq((await asPerson(pg, M, `select r.id from public.crm_records r where r.object_id = $1::uuid`, [secret])).length, 0, "hidden from a member");
  });
  await test(`${tag}: an object people can't see: not its records, name, history, lists, links, tasks or search; readable means readable only`, async () => {
    const see = async (u: string) => (await asPerson<{ n: number }>(pg, u, `select (select count(*) from public.crm_objects where id = $1::uuid)::int + (select count(*) from public.crm_records where object_id = $1::uuid)::int * 10 + (select count(*) from public.crm_changes where object_id = $1::uuid)::int * 100 as n`, [secret]))[0].n;
    eq([await see(M), await see(N) > 100, await see(A) > 100], [0, true, true], "member, named reader, admin");
    await said(rpc(M, "crm_save_records", { p_ws: W, p_object: secret, p_rows: [{ values: {} }] }), "CRM_NOT_FOUND", "a member writing there");
    await said(rpc(N, "crm_save_records", { p_ws: W, p_object: secret, p_rows: [{ id: hush, values: {} }] }), "CRM_FORBIDDEN", "a reader writing there");
    await said(rpc(N, "crm_delete_records", { p_ws: W, p_ids: [hush] }), "CRM_FORBIDDEN", "a reader deleting");
    await rpc(M, "crm_delete_records", { p_ws: W, p_ids: [hush] }); eq((await rec(hush))?.id, hush, "a member's delete finds nothing");
    await said(rpc(N, "crm_save_object", { p_ws: W, p_object: { id: secret, plural: "x" } }), "CRM_FORBIDDEN", "a reader renaming it");
    await said(rpc(M, "crm_save_list", { p_ws: W, p_list: { name: "x", objectId: secret } }), "CRM_NOT_FOUND", "a list of it");
    const sname = (await one(`select id::text as id from public.crm_attributes where object_id = $1::uuid and slug = 'name'`, [secret])).id;
    await rpc(A, "crm_save_records", { p_ws: W, p_object: secret, p_rows: [{ id: hush, values: { [sname]: "Zebra plan" } }] });
    eq([(await rpc(M, "crm_search", { p_ws: W, p_q: "zebra" })).length, (await rpc(N, "crm_search", { p_ws: W, p_q: "zebra" })).length], [0, 1], "search");
    await said(asPerson(pg, M, `insert into public.crm_notes (workspace_id, record_id, title) values ($1::uuid, $2::uuid, 'x')`, [W, hush]), "CRM_NOT_FOUND", "a note on it");
    await said(asPerson(pg, N, `insert into public.crm_notes (workspace_id, record_id, title) values ($1::uuid, $2::uuid, 'x')`, [W, hush]), "CRM_FORBIDDEN", "a reader's note");
    await said(asPerson(pg, M, `insert into public.crm_favorites (workspace_id, kind, ref_id) values ($1::uuid, 'record', $2::uuid)`, [W, hush]), "CRM_NOT_FOUND", "a favourite");
    const l = await rpc(A, "crm_save_list", { p_ws: W, p_list: { name: "Hidden things", objectId: secret, access: { workspace: 3 } } });
    await rpc(A, "crm_save_entries", { p_list: l.id, p_rows: [{ recordId: hush }] });
    eq((await asPerson(pg, M, `select id from public.crm_lists where id = $1::uuid union all select id from public.crm_entries where list_id = $1::uuid`, [l.id])).length, 0, "an open list of a closed object stays closed");
    eq((await asPerson(pg, N, `select id from public.crm_entries where list_id = $1::uuid`, [l.id])).length, 1, "but not to its readers");
    await rpc(A, "crm_save_list", { p_ws: W, p_list: { id: list.id, access: { workspace: 0, members: {} } } });
    eq([(await asPerson(pg, M, `select id from public.crm_entries where list_id = $1::uuid`, [list.id])).length, (await asPerson(pg, M, `select id from public.crm_changes where list_id = $1::uuid`, [list.id])).length, (await asPerson(pg, M, `select id from public.crm_changes where record_id = $1::uuid and entry_id is not null`, [acme])).length], [0, 0, 0], "a closed list's entries and their history, on a record they can read");
    await said(rpc(M, "crm_save_entries", { p_list: list.id, p_rows: [{ id: entry.id, values: {} }] }), "CRM_NOT_FOUND", "nor written");
    await rpc(A, "crm_save_list", { p_ws: W, p_list: { id: list.id, access: { workspace: 1, members: { [M]: 3 } } } });
    await said(rpc(N, "crm_save_entries", { p_list: list.id, p_rows: [{ id: entry.id, values: {} }] }), "CRM_FORBIDDEN", "a list's reader");
    // linking to what you can't see, and keeping a link you can't see
    const link = (await rpc(A, "crm_save_attribute", { p_ws: W, p_attribute: { objectId: objects.things.id, title: "Plan", type: "record", multi: true, config: { objects: [secret, objects.companies.id] } } }))[0]; await load();
    await said(edit("things", one_, { plan: [hush] }), "CRM_INVALID", "linking to it");
    await edit("things", one_, { plan: [hush] }, A);
    eq((await edit("things", one_, { plan: [hush, acme] })).saved[0].values[link.id], [hush, acme], "keeping it is fine");
    // moving a two-way link's far side in an object the caller can only read still keeps both sides in step
    await agree("access");
  });
  await test(`${tag}: a far side breaking its own required attribute stops the change that would break it`, async () => {
    await rpc(A, "crm_save_attribute", { p_ws: W, p_attribute: { id: oneOne[1], required: true } });
    const p = await add("people", { name: "Seated", thing: await add("things", { name: "Chair" }) }), chair = (await get(p, "people.thing"))[0];
    const d = await detail(edit("things", chair, { seat: null }));
    eq([d.code, d.recordId, d.attributeId], ["CRM_REQUIRED", p, oneOne[1]], "says whose");
    await rpc(A, "crm_save_attribute", { p_ws: W, p_attribute: { id: oneOne[1], required: false } });
  });
  await test(`${tag}: changing the model: full access for attributes, admins for objects`, async () => {
    await said(rpc(M, "crm_save_object", { p_ws: W, p_object: { singular: "x", plural: "xs" } }), "CRM_FORBIDDEN", "a member making an object");
    await said(rpc(M, "crm_save_attribute", { p_ws: W, p_attribute: { objectId: objects.people.id, title: "x", type: "text" } }), "CRM_FORBIDDEN", "a member (level 2) adding an attribute");
    await said(rpc(A, "crm_delete_object", { p_id: objects.people.id }), "CRM_INVALID", "deleting People");
    await said(rpc(A, "crm_delete_attribute", { p_id: id("people.name") }), "CRM_INVALID", "deleting the name");
    await said(rpc(A, "crm_save_attribute", { p_ws: W, p_attribute: { id: id("people.name"), archived: true } }), "CRM_INVALID", "archiving the name");
    await said(rpc(A, "crm_save_attribute", { p_ws: W, p_attribute: { objectId: theirs.people.id, title: "x", type: "text" } }), "CRM_NOT_FOUND", "another workspace's object");
    await said(rpc(X, "crm_save_attribute", { p_ws: W2, p_attribute: { id: id("people.job_title"), title: "x" } }), "CRM_NOT_FOUND", "from another workspace");
    await said(rpc(A, "crm_save_attribute", { p_ws: W, p_attribute: { objectId: objects.people.id, title: "x", type: "interaction" } }), "CRM_INVALID", "a type only Kanbo makes");
    await said(rpc(A, "crm_save_attribute", { p_ws: W, p_attribute: { id: id("things.name"), type: "number" } }), "CRM_INVALID", "changing the type with values in it");
    await said(rpc(A, "crm_save_attribute", { p_ws: W, p_attribute: { objectId: objects.things.id, title: "Too many", type: "select", config: { options: Array.from({ length: 5001 }, (_, i) => ({ title: `o${i}` })) } } }), "CRM_LIMIT", "5,001 options");
    await rpc(A, "crm_save_object", { p_ws: W, p_object: { id: objects.things.id, access: { workspace: 2, members: { [M]: 3, [G]: 3, [X]: 3 } } } });
    eq((await one(`select access from public.crm_objects where id = $1::uuid`, [objects.things.id])).access, { members: { [M]: 3 }, workspace: 2 }, "only the team can be named");
    ok((await all(`select title from public.crm_notices where user_id = $1::uuid and kind = 'shared'`, [M])).some((n) => n.title.includes("shared Things with you")), "and is told");
    const x = (await rpc(M, "crm_save_attribute", { p_ws: W, p_attribute: { objectId: objects.things.id, title: "Code", type: "text" } }))[0]; await load();
    eq([x.slug, (await rpc(M, "crm_save_attribute", { p_ws: W, p_attribute: { objectId: objects.things.id, title: "Code", type: "text" } }))[0].slug], ["code", "code_2"], "slugs don't clash");
    await add("things", { code: "same" }); const two = await add("things", { code: "same" });
    await said(rpc(M, "crm_save_attribute", { p_ws: W, p_attribute: { id: x.id, unique: true } }), "CRM_UNIQUE", "unique with two the same");
    await edit("things", two, { code: "different" });
    await rpc(M, "crm_save_attribute", { p_ws: W, p_attribute: { id: x.id, unique: true } });
    eq((await detail(add("things", { code: "same" }))).code, "CRM_UNIQUE", "and then it holds");
    await rpc(M, "crm_save_attribute", { p_ws: W, p_attribute: { id: x.id, unique: false } }); await add("things", { code: "same" });
    // one ↔ several
    const tg = attrs["things.a_select"].id; const s1 = await add("things", { a_select: "red" });
    await rpc(M, "crm_save_attribute", { p_ws: W, p_attribute: { id: tg, multi: true } });
    eq((await rec(s1)).values[tg], ["red"], "one becomes several"); await edit("things", s1, { a_select: ["red", "deep-blue"] });
    await said(rpc(M, "crm_save_attribute", { p_ws: W, p_attribute: { id: tg, multi: false } }), "CRM_INVALID", "not back while something has two");
    await edit("things", s1, { a_select: ["red"] }); await rpc(M, "crm_save_attribute", { p_ws: W, p_attribute: { id: tg, multi: false } });
    eq((await rec(s1)).values[tg], "red", "and back");
    await rpc(M, "crm_reorder_attributes", { p_ids: [x.id, tg] });
    eq((await all(`select id::text as id from public.crm_attributes where object_id = $1::uuid order by position limit 2`, [objects.things.id])).map((a) => a.id), [x.id, tg], "reordered");
    await rpc(M, "crm_save_attribute", { p_ws: W, p_attribute: { id: x.id, archived: true } });
    eq((await detail(add("things", { code: "new" }))).code, "CRM_READONLY", "an archived attribute takes no values");
    await rpc(M, "crm_delete_attribute", { p_id: x.id }); await load();
    eq(await num(`select count(*) from public.crm_records where object_id = $1::uuid and "values" ? $2`, [objects.things.id, x.id]), 0, "deleting one takes its values");
    const forged = (await rpc(M, "crm_save_attribute", { p_ws: W, p_attribute: { objectId: objects.things.id, title: "Forged", type: "record", system: true, config: { objects: [objects.people.id], inverse: id("people.company") } } }))[0];
    eq([forged.config.inverse, forged.system], [null, false], "an app can't say who the other side is, or that it's Kanbo's own");
  });
  await test(`${tag}: starting values: a fixed one, "me", "today"; one that no longer fits is skipped`, async () => {
    const at = (title: string, type: string, defaultValue: unknown, config: Row = {}) => rpc(M, "crm_save_attribute", { p_ws: W, p_attribute: { objectId: objects.things.id, title, type, defaultValue, config } });
    await at("Def num", "number", "5"); await at("Def me", "user", { token: "me" }); await at("Def day", "date", { token: "today" }); await at("Def opt", "select", "a", { options: [{ id: "a", title: "A" }] }); await load();
    await said(at("x", "date", { token: "me" }), "CRM_INVALID", "me on a date"); await said(at("x", "number", "abc"), "CRM_INVALID", "a wrong one");
    const v = (await rec(await add("things", {}))).values;
    eq([v[id("things.def_num")], v[id("things.def_me")], /^\d{4}-\d\d-\d\d$/.test(v[id("things.def_day")]), v[id("things.def_opt")]], [5, M, true, "a"], "filled in");
    eq(await get(await add("things", { def_num: null }), "things.def_num"), null, "unless told otherwise");
    await rpc(M, "crm_save_attribute", { p_ws: W, p_attribute: { id: id("things.def_opt"), config: { options: [{ id: "a", title: "A", archived: true }] } } });
    eq(await get(await add("things", {}), "things.def_opt"), null, "its option was archived");
  });

  // ---------- lists ----------
  await test(`${tag}: lists: first views, entries with defaults, order, notices, the record's own history`, async () => {
    eq((await all(`select name, kind, config -> 'groupBy' ->> 'attr' as g from public.crm_views where list_id = $1::uuid order by position`, [list.id])).map((v) => [v.name, v.kind, v.g]), [["Board", "board", id("pipeline.stage")], ["Table", "table", null]], "a board and a table");
    eq([entry.values[id("pipeline.stage")], entry.values[id("pipeline.lead")], entry.record_id], ["new", M, acme], "defaults");
    const c2 = await add("companies", { name: "In list" });
    const [e2, e3] = await rpc(M, "crm_save_entries", { p_list: list.id, p_rows: [{ recordId: c2, values: { [id("pipeline.lead")]: N } }, { recordId: c2 }] });
    ok(e2.position > entry.position && e3.position > e2.position, "at the end, and a record can be in twice");
    ok((await all(`select title, link from public.crm_notices where user_id = $1::uuid and kind = 'assigned'`, [N])).some((n) => n.title.includes("assigned In list to you") && n.link === `/crm/l/${list.id}`), "the new lead is told");
    const [moved] = await rpc(M, "crm_save_entries", { p_list: list.id, p_rows: [{ id: e2.id, values: { [id("pipeline.stage")]: "done" }, position: 5 }] });
    eq([moved.values[id("pipeline.stage")], moved.position], ["done", 5], "moved on the board");
    eq((await all(`select kind, new_value as n from public.crm_changes where entry_id = $1::uuid and (attribute_id = $2::uuid or attribute_id is null) order by id`, [e2.id, id("pipeline.stage")])).map((h) => [h.kind, h.n]), [["entry_added", null], ["value", "new"], ["value", "done"]], "its history");
    eq((await detail(rpc(M, "crm_save_entries", { p_list: list.id, p_rows: [{ id: e2.id, values: { [id("pipeline.stage")]: null } }] }))).code, "CRM_REQUIRED", "required in the list");
    const jo = await add("people", { name: "Not a company" });
    await said(rpc(M, "crm_save_entries", { p_list: list.id, p_rows: [{ recordId: jo }] }), "CRM_NOT_FOUND", "a person in a list of companies");
    await said(rpc(M, "crm_save_entries", { p_list: list.id, p_rows: [{ recordId: c2, values: { [id("companies.name")]: "x" } }] }), "CRM_INVALID", "the record's own attribute");
    await said(rpc(X, "crm_save_entries", { p_list: list.id, p_rows: [{ recordId: c2 }] }), "CRM_NOT_FOUND", "from another workspace");
    await rpc(M, "crm_delete_entries", { p_list: list.id, p_ids: [e3.id] });
    eq((await all(`select kind from public.crm_changes where entry_id = $1::uuid order by id`, [e3.id])).pop()!.kind, "entry_removed", "taken out, and written down");
    eq((await rec(c2)).name, "In list", "the record stays");
    const copy = await rpc(M, "crm_duplicate_list", { p_id: list.id, p_name: "Pipeline 2027" });
    const theirViews = await all(`select config::text as c from public.crm_views where list_id = $1::uuid`, [copy.id]);
    eq([theirViews.length, theirViews.some((v) => v.c.includes(id("pipeline.stage"))), await num(`select count(*) from public.crm_entries where list_id = $1::uuid`, [copy.id])], [2, false, 0], "a copy has its own attributes and views, and nothing in it");
    await rpc(M, "crm_delete_list", { p_id: copy.id });
    eq(await num(`select count(*) from public.crm_attributes where list_id = $1::uuid`, [copy.id]), 0, "deleted with its attributes");
  });

  // ---------- merge, delete ----------
  await test(`${tag}: merging: your choices, then what's kept, then what's dropped; everything around it moves; one line says so`, async () => {
    const keep = await add("people", { name: "Keep Me", email_addresses: ["keep@m.example"], job_title: "Kept" }), drop = await add("people", { name: "Drop Me", email_addresses: ["drop@m.example"], job_title: "Dropped", description: "Only here" });
    const d1 = await add("deals", { name: "MD", stage: "lead", owner: M, associated_people: [drop] });
    const l = await rpc(M, "crm_save_list", { p_ws: W, p_list: { name: "M list", objectId: objects.people.id }, p_attributes: [{ title: "Friend", type: "record", multi: true, config: { objects: [objects.people.id] } }] });
    const other = await add("people", { name: "Other" }), friend = (await one(`select id::text as id from public.crm_attributes where list_id = $1::uuid`, [l.id])).id;
    const [e] = await rpc(M, "crm_save_entries", { p_list: l.id, p_rows: [{ recordId: drop }, { recordId: other, values: { [friend]: [drop, keep] } }] });
    await asPerson(pg, M, `insert into public.crm_notes (workspace_id, record_id, title) values ($1::uuid, $2::uuid, 'on drop')`, [W, drop]);
    await asPerson(pg, M, `insert into public.crm_comments (workspace_id, record_id, body) values ($1::uuid, $2::uuid, 'on drop')`, [W, drop]);
    const path = `${W}/${drop}/33333333-3333-4333-8333-333333333333-a.txt`; await asPerson(pg, M, `insert into public.crm_files (workspace_id, record_id, name, path) values ($1::uuid, $2::uuid, 'a.txt', $3)`, [W, drop, path]);
    const tk = await rpc(M, "crm_save_task", { p_ws: W, p_task: { title: "Merge task", recordIds: [drop] } });
    await rpc(M, "crm_log_activity", { p_ws: W, p_activity: { kind: "call", at: "2026-02-01T10:00:00Z", title: "Merge call", body: "", outcome: null, recordIds: [drop] } });
    await said(rpc(M, "crm_merge_records", { p_keep: keep, p_drop: acme, p_values: {} }), "CRM_INVALID", "a person with a company");
    await said(rpc(M, "crm_merge_records", { p_keep: keep, p_drop: keep, p_values: {} }), "CRM_INVALID", "with itself");
    const r = await rpc(M, "crm_merge_records", { p_keep: keep, p_drop: drop, p_values: { [id("people.name")]: { full: "Chosen Name" } } });
    eq([r.id, r.name, r.values[id("people.job_title")], r.values[id("people.description")], r.values[id("people.email_addresses")], r.values[id("people.associated_deals")]], [keep, "Chosen Name", "Kept", "Only here", ["keep@m.example", "drop@m.example"], [d1]], "values");
    eq([await rec(drop), await get(d1, "deals.associated_people"), r.comms?.last?.kind], [undefined, [keep], "call"], "the other is gone, its links moved, its last contact came too");
    eq(await one(`select (select record_id::text from public.crm_entries where id = $2::uuid) as e, (select count(*)::int from public.crm_notes where record_id = $1::uuid) as n, (select count(*)::int from public.crm_comments where record_id = $1::uuid) as c, (select count(*)::int from public.crm_files where record_id = $1::uuid) as f, (select count(*)::int from public.crm_task_links where record_id = $1::uuid and task_id = $3::uuid) as t, (select count(*)::int from public.crm_interaction_records where record_id = $1::uuid) as i`, [keep, e.id, tk.id]), { e: keep, n: 1, c: 1, f: 1, t: 1, i: 1 }, "list entry, note, comment, file, task, call");
    eq((await one(`select "values" as v from public.crm_entries where list_id = $1::uuid and record_id = $2::uuid`, [l.id, other])).v[friend], [keep], "a list's own link, once");
    eq((await hist(keep)).filter((h) => h.kind === "merged").map((h) => [h.o, h.n]), [["Drop Me", "Chosen Name"]], "one line of history");
    eq((await asPerson<{ n: number }>(pg, M, `select public.crm_file_level($1) as n`, [path]))[0].n, 2, "its file still opens, from its old place");
    await add("people", { email_addresses: ["free@m.example"] });
    eq((await detail(add("people", { email_addresses: ["drop@m.example"] }))).recordId, keep, "the address is now the kept one's");
    await agree("merge");
  });
  await test(`${tag}: deleting: everything about it goes, links to it too, one line stays; its tasks stay in Kanbo; it can be brought back by id`, async () => {
    const c = await add("companies", { name: "Doomed", domains: ["doomed.example"] }), p = await add("people", { name: "Survivor", company: c });
    const lone = await add("things", { name: "Points", a_record: c });
    await asPerson(pg, M, `insert into public.crm_notes (workspace_id, record_id, title, linked_ids) values ($1::uuid, $2::uuid, 'n', array[$3::uuid])`, [W, p, c]);
    const tk = await rpc(M, "crm_save_task", { p_ws: W, p_task: { title: "About Doomed", recordIds: [c] } });
    const path = `${W}/${c}/44444444-4444-4444-8444-444444444444-a.txt`; await asPerson(pg, M, `insert into public.crm_files (workspace_id, record_id, name, path) values ($1::uuid, $2::uuid, 'a.txt', $3)`, [W, c, path]);
    await rpc(M, "crm_log_activity", { p_ws: W, p_activity: { kind: "other", at: "2026-02-01T10:00:00Z", title: "Only on it", body: "", outcome: null, recordIds: [c] } });
    await rpc(M, "crm_delete_records", { p_ws: W, p_ids: [c, NIL, c] });
    eq([await rec(c), await get(p, "people.company"), await get(lone, "things.a_record")], [undefined, null, null], "gone from both kinds of link");
    eq((await hist(c)).map((h) => [h.kind, h.o, h.actor]), [["deleted", "Doomed", M]], "one line");
    eq((await hist(p)).slice(-1).map((h) => [h.slug, h.o, h.n]), [["company", [c], null]], "and one on what it was linked to");
    eq(await one(`select (select linked_ids from public.crm_notes where record_id = $2::uuid) as l, (select count(*)::int from public.crm_interactions where workspace_id = $1::uuid and title = 'Only on it') as i, (select title from public.tasks where id = $3::uuid) as t, (select count(*)::int from public.storage_cleanup where bucket = 'crm-files' and path = $4) as f, (select count(*)::int from public.crm_unique where value = 'doomed.example') as u`, [W, p, tk.id, path]), { l: [], i: 0, t: "About Doomed", f: 1, u: 0 }, "note link, interaction, task, stored file queued, unique value");
    const back = (await rpc(M, "crm_save_records", { p_ws: W, p_object: objects.companies.id, p_rows: [{ id: c, create: true, values: vals("companies", { name: "Doomed", domains: ["doomed.example"] }) }] })).saved[0];
    eq([back.id, (await hist(c)).map((h) => h.kind).slice(0, 2)], [c, ["deleted", "restored"]], "back under its own id");
    await said(rpc(M, "crm_save_records", { p_ws: W, p_object: objects.companies.id, p_rows: [{ id: c, create: true, values: {} }] }), "CRM_INVALID", "but not over one that's there");
    await said(rpc(X, "crm_save_records", { p_ws: W2, p_object: theirs.companies.id, p_rows: [{ id: acme, create: true, values: {} }] }), "CRM_INVALID", "nor another workspace's");
  });
  await test(`${tag}: deleting an object takes its records, its lists and the links to it`, async () => {
    const o = (await rpc(A, "crm_save_object", { p_ws: W, p_object: { singular: "Temp", plural: "Temps" } })).id;
    const a = (await rpc(A, "crm_save_attribute", { p_ws: W, p_attribute: { objectId: objects.people.id, title: "Temp", type: "record", config: { objects: [o] } }, p_inverse: { objectId: o, title: "People", multi: true } }))[0];
    const w = (await rpc(A, "crm_save_attribute", { p_ws: W, p_attribute: { objectId: objects.people.id, title: "Either", type: "record", multi: true, config: { objects: [o, objects.companies.id] } } }))[0]; await load();
    const r = (await rpc(M, "crm_save_records", { p_ws: W, p_object: o, p_rows: [{ values: {} }] })).saved[0].id, p = await add("people", { name: "Tempted", temp: r, either: [r, acme] });
    await said(rpc(M, "crm_delete_object", { p_id: o }), "CRM_FORBIDDEN", "a member");
    await rpc(A, "crm_delete_object", { p_id: o }); await load();
    const v = (await rec(p)).values;
    eq([a.id in v, v[w.id], attrs["people.temp"], attrs["people.either"].config.objects], [false, [acme], undefined, [objects.companies.id]], "no trace");
  });

  // ---------- interactions ----------
  await test(`${tag}: interactions: who, when and with whom for everyone; the title from "subject", the words only in full; owners and people they chose see all`, async () => {
    const mk = async (share: string, title: string, recs: string[], extra = "") => {
      const i = (await one(`insert into public.crm_interactions (workspace_id, kind, direction, at, title, body, user_id, share, mailbox_id, external_id, participants) values ($1::uuid, 'email', 'in', '2026-03-01T10:00:00Z'::timestamptz ${extra}, $2, 'hidden words', $3::uuid, $4, $5::uuid, $2, '[{"email":"x@y.z","name":"X"}]') returning id::text as id`, [W, title, M, share, box])).id;
      for (const r of recs) await pg.query(`insert into public.crm_interaction_records values ($1::uuid, $2::uuid)`, [i, r]);
      return i;
    };
    const target = await add("companies", { name: "Talked to" });
    const a = await mk("metadata", "Secret salary", [target, hush]), b = await mk("subject", "Lunch", [target], "+ interval '1 day'"), c = await mk("full", "Open", [target], "+ interval '2 days'"), only = await mk("full", "Hidden only", [hush]);
    const see = async (u: string, args: Row = { p_records: [target] }) => (await rpc(u, "crm_interactions", { p_ws: W, ...args })).map((i: Row) => [i.id, i.title, i.body, i.share]);
    eq(await see(N), [[c, "Open", "hidden words", "full"], [b, "Lunch", null, "subject"], [a, null, null, "metadata"]], "a teammate");
    eq(await see(O), await see(N), "being the owner of the workspace changes nothing");
    eq((await see(M)).map((x: unknown[]) => x[1]), ["Open", "Lunch", "Secret salary"], "whose they are");
    eq((await rpc(M, "crm_interactions", { p_ws: W, p_records: [target] })).map((i: Row) => i.share), ["full", "subject", "metadata"], "and they see how each is shared");
    await pg.query(`update public.crm_mailboxes set share_with = array[$2::uuid] where id = $1::uuid`, [box, N]);
    eq((await see(N)).map((x: unknown[]) => x[1]), ["Open", "Lunch", "Secret salary"], "someone they gave full access");
    await pg.query(`update public.crm_mailboxes set share_with = '{}' where id = $1::uuid`, [box]);
    const seen = (await rpc(M, "crm_interactions", { p_ws: W, p_records: [target] })).find((i: Row) => i.id === a);
    eq(seen.record_ids, [target], "a record they can't see isn't named, even to its owner");
    eq([(await rpc(M, "crm_interactions", { p_ws: W, p_records: [hush] })).length, (await rpc(M, "crm_interactions", { p_ws: W, p_limit: 500 })).some((i: Row) => i.id === only), (await rpc(N, "crm_interactions", { p_ws: W, p_limit: 500 })).some((i: Row) => i.id === only)], [0, false, true], "one that's only about a hidden record");
    eq((await see(N, { p_records: [target], p_before: "2026-03-02T10:00:00Z" })).length, 1, "older than"); eq((await see(N, { p_records: [target], p_kinds: ["meeting"] })).length, 0, "of a kind"); eq((await see(N, { p_records: [target], p_limit: 1 })).length, 1, "a page");
    const where = await all<{ t: string }>(`select c.relname as t from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relname like 'crm\\_%'`);
    for (const { t: x } of where) if (!SERVICE.includes(x)) eq((await asPerson(pg, N, `select 1 as n from public.${x} z where ${x === "crm_mailboxes" ? "z.address" : "to_jsonb(z)::text"} like '%Secret salary%'`)).length, 0, `the title isn't in ${x}`);
    ok(!("external_id" in seen), "nor the sync's own keys");
  });
  await test(`${tag}: activity counted: what counting one by one gives, whoever asks; a page of the timeline never loses any that share a moment`, async () => {
    const co = await add("companies", { name: "Counted" }), who = await add("people", { name: "Counted too" }), zone = "Europe/London";
    // 900, more than a page holds: every 9 hours back from tomorrow (so some are still to come), and 130 at one moment
    await pg.query(`insert into public.crm_interactions (workspace_id, kind, direction, at, title, user_id, external_id)
      select $1::uuid, (array['email', 'email', 'meeting', 'call', 'other'])[1 + g % 5], case when g % 5 < 2 then (array['in', 'out'])[1 + g % 2] end,
        case when g > 770 then '2026-06-30T23:30:00Z'::timestamptz else date_trunc('hour', now()) + interval '1 day' - make_interval(hours => g * 9) end, 'n' || g, (array[$2, $3, null])[1 + g % 3]::uuid, 'count-' || g
        from generate_series(1, 900) g`, [W, O, M]);
    // on one or two records; some only on one that members can't open, some taken off by hand
    await pg.query(`insert into public.crm_interaction_records (interaction_id, record_id, removed) select x.id, r.id, g % 11 = 0 from (select id, substr(external_id, 7)::int as g from public.crm_interactions where workspace_id = $1::uuid and external_id like 'count-%') x
      join lateral (values ($2::uuid, x.g % 13 <> 0), ($3::uuid, x.g % 13 <> 0 and x.g % 2 = 0), ($4::uuid, x.g % 13 = 0)) r(id, here) on r.here`, [W, co, who, hush]);
    const raw = await all<{ id: string; at: Date; kind: string; direction: string | null; user_id: string | null; ids: string[]; open: string[] }>(`select x.id::text as id, x.at, x.kind, x.direction, x.user_id::text as user_id, array_agg(r.id::text) as ids, array_agg(r.id::text) filter (where r.object_id <> $2::uuid) as open
      from public.crm_interactions x join public.crm_interaction_records l on l.interaction_id = x.id and not l.removed join public.crm_records r on r.id = l.record_id where x.workspace_id = $1::uuid and x.at < now() group by x.id`, [W, secret]);
    ok(raw.length > 700, `enough of them: ${raw.length}`);
    /** counted one by one: each under the first day of its day, week or month, as the app has it */
    const byHand = (u: string, by: string[], q: { from?: string; to?: string; tz?: string; users?: string[] } = {}) => {
      const out = new Map<string, number>(), tz = q.tz ?? zone, part = by.find((b) => /^(day|week|month|quarter|year)$/.test(b)) as Bucket | undefined;
      for (const i of raw) {
        const day = localDay(i.at, tz);
        if ((u === M && !i.open) || (q.from && day < q.from) || (q.to && day > q.to) || (q.users && !q.users.includes(i.user_id ?? ""))) continue;
        const k = JSON.stringify([part ? bucketStart(i.at, part, tz) : null, by.includes("user") ? i.user_id : null, by.includes("kind") ? i.kind : null, by.includes("direction") ? i.direction : null]);
        out.set(k, (out.get(k) ?? 0) + 1);
      }
      return [...out].sort(([a], [b]) => (a < b ? -1 : 1));
    };
    const counted = async (u: string, by: string[], more: Row = {}) => ((await rpc(u, "crm_activity_counts", { p_ws: W, p_by: by, p_zone: zone, ...more })) as Row[]).map((r): [string, number] => [JSON.stringify([r.day, r.user_id, r.kind, r.direction]), r.n]).sort(([a], [b]) => (a < b ? -1 : 1));
    for (const [w, u] of [["a member", M], ["someone who can open the hidden object", N]] as const) {
      for (const by of [[], ["kind"], ["user", "kind"], ["day"], ["week", "user"], ["month", "kind"], ["quarter", "direction"], ["year"]]) eq(await counted(u, by), byHand(u, by), `${w}, all time by ${by.join(" and ") || "nothing"}`);
      eq(await counted(u, ["day", "kind"], { p_since: "2026-06-30", p_until: "2026-07-01" }), byHand(u, ["day", "kind"], { from: "2026-06-30", to: "2026-07-01" }), `${w}, two days`);
    }
    ok((await counted(N, []))[0][1] > (await counted(M, []))[0][1], "a member's leaves out what's only about a hidden record");
    // half past midnight in London is still the day before in UTC
    eq([(await counted(M, ["day"], { p_since: "2026-07-01", p_until: "2026-07-01" }))[0][1] >= 100, await counted(M, ["day"], { p_since: "2026-06-30", p_until: "2026-07-01", p_zone: "Nowhere/Atall" })], [true, byHand(M, ["day"], { from: "2026-06-30", to: "2026-07-01", tz: "UTC" })], "days are the person's own; a place there isn't is UTC");
    eq(await counted(M, ["user"], { p_users: [O, ""] }), byHand(M, ["user"], { users: [O, ""] }), "for some people, and nobody");
    // the records behind them, the latest first
    const behind = (keep: (i: typeof raw[number]) => boolean, u = M) => { const last = new Map<string, number>(); for (const i of raw) if (keep(i)) for (const r of (u === M ? i.open : i.ids) ?? []) last.set(r, Math.max(last.get(r) ?? 0, i.at.getTime())); return [...last].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([r]) => r); };
    eq(await rpc(M, "crm_activity_records", { p_ws: W }), behind(() => true), "everything"); eq(await rpc(N, "crm_activity_records", { p_ws: W }), behind(() => true, N), "with the hidden one, for who can open it");
    eq(await rpc(M, "crm_activity_records", { p_ws: W, p_since: "2026-07-01", p_until: "2026-07-01", p_zone: zone, p_users: [M], p_kinds: ["email"], p_directions: ["out", ""] }), behind((i) => localDay(i.at, zone) === "2026-07-01" && i.user_id === M && i.kind === "email" && i.direction !== "in"), "one bar's part");
    eq((await rpc(M, "crm_activity_records", { p_ws: W, p_limit: 1 })).length, 1, "so many at most");
    // the timeline, a page at a time from the last one's moment, has each of them once
    const seen: string[] = []; for (let before: string | null = new Date().toISOString(); before;) { const page: Row[] = await rpc(M, "crm_interactions", { p_ws: W, p_before: before, p_limit: 100 }); seen.push(...page.map((i) => i.id)); before = page.length ? page[page.length - 1].at : null; }
    eq([seen.length, new Set(seen).size], [raw.filter((i) => i.open).length, raw.filter((i) => i.open).length], "page by page");
    await pg.query(`delete from public.crm_interactions where workspace_id = $1::uuid and external_id like 'count-%'`, [W]);
  });
  await test(`${tag}: a logged call: on the timeline, the person's company too, first and last contact, and who can log one`, async () => {
    const c = await add("companies", { name: "Called Co" }), p = await add("people", { name: "Called", company: c });
    const i = await rpc(M, "crm_log_activity", { p_ws: W, p_activity: { kind: "call", at: "2026-01-05T10:00:00Z", title: " First ", body: "b", outcome: "Connected", recordIds: [p] } });
    eq([i.title, i.outcome, i.share, i.user_id, i.record_ids.sort()], ["First", "Connected", "full", M, [p, c].sort()], "what comes back");
    await rpc(M, "crm_log_activity", { p_ws: W, p_activity: { kind: "other", at: "2026-01-07T10:00:00Z", title: "Later", body: "", outcome: null, recordIds: [p] } });
    const k = (await rec(p)).comms; eq([k.first.at, k.first.kind, k.last.at, k.last.userId], ["2026-01-05T10:00:00.000Z", "call", "2026-01-07T10:00:00.000Z", M], "contact");
    await said(rpc(M, "crm_log_activity", { p_ws: W, p_activity: { kind: "email", title: "x", recordIds: [p] } }), "CRM_INVALID", "an email can't be made up");
    await said(rpc(M, "crm_log_activity", { p_ws: W, p_activity: { kind: "call", title: "x", recordIds: [hush] } }), "CRM_NOT_FOUND", "on a hidden record"); await said(rpc(N, "crm_log_activity", { p_ws: W, p_activity: { kind: "call", title: "x", recordIds: [hush] } }), "CRM_FORBIDDEN", "with read access");
    eq(await svc("crm_svc_set_comms", { p_ws: W, p_rows: [{ recordId: p, comms: { strength: 4 } }] }).then(async () => (await rec(p)).comms), { strength: 4 }, "the sync sets the lot");
  });
  await test(`${tag}: search: name, part of a word, email, website, phone; no accents needed; best first; only what you can read`, async () => {
    const a = await add("people", { name: "José Álvarez", email_addresses: ["jose@findme.example"], phone_numbers: ["+44 20 7946 0999"], company: null }), b = await add("companies", { name: "Findme Ltd", domains: ["findme-now.example"] });
    const find = async (q: string, args: Row = {}) => (await rpc(M, "crm_search", { p_ws: W, p_q: q, ...args })).map((r: Row) => r.id);
    eq([(await find("jose alv"))[0], (await find("ÁLVAREZ jo"))[0], (await find("jose@find"))[0], (await find("020 7946 0999"))[0], (await find("findme"))[0], (await find("findme-now.ex"))[0]], [a, a, a, a, b, b], "found");
    eq([await find("100%"), await find("_"), (await find("findme", { p_objects: [objects.people.id] })).includes(b)], [[], [], false], "odd characters, one object");
    ok((await find("", { p_limit: 3 })).length === 3, "nothing typed: the latest");
    eq((await rpc(X, "crm_search", { p_ws: W2, p_q: "findme" })).length, 0, "another workspace");
  });

  // ---------- tasks ----------
  await test(`${tag}: CRM tasks are Kanbo's: in an ordinary shared "CRM tasks" project made once, in My tasks, done and undone both ways`, async () => {
    const proj = await one(`select p.* from public.projects p join public.crm_settings s on s.tasks_project_id = p.id where s.workspace_id = $1::uuid`, [W]);
    eq([proj.name, proj.workspace_id, proj.owner_id, "visibility" in proj ? proj.visibility : "workspace"], ["CRM tasks", W, O, "workspace"], "the project");
    if ("update_rhythm" in proj) {
      const rhythm = async () => (await one(`select update_rhythm as r from public.projects where id = $1::uuid`, [proj.id])).r;
      eq(await rhythm(), { cadence: "never", weekday: 5 }, "nobody's asked for an update on it");
      // one that was there before 0053 gets it when 0062 is run again; a day somebody has chosen stays
      await pg.query(`update public.projects set update_rhythm = null where id = $1::uuid`, [proj.id]); await applyFile(pg, FILE); eq(await rhythm(), { cadence: "never", weekday: 5 }, "made before 0053");
      await pg.query(`update public.projects set update_rhythm = '{"cadence": "monthly", "weekday": 1}' where id = $1::uuid`, [proj.id]); await applyFile(pg, FILE); eq(await rhythm(), { cadence: "monthly", weekday: 1 }, "chosen");
      eq(await num(`select count(*) from public.projects where workspace_id = $1::uuid and id <> $2::uuid and update_rhythm is not null`, [W, proj.id]), 0, "nor any other project's");
    }
    const row = await one(`select * from public.tasks where id = $1::uuid`, [task1.id]);
    eq([row.title, row.project_id, row.assignee_id, row.user_id, row.workspace_id, row.status], ["Ring Acme", proj.id, M, M, W, "todo"], "the task");
    eq((await asPerson(pg, N, `select id from public.tasks where id = $1::uuid`, [task1.id])).length, 1, "a teammate sees it in Kanbo");
    for (const [w, u] of Object.entries({ guest: G, outsider: X, suspended: S, invited: P })) eq((await asPerson(pg, u, `select id from public.tasks where id = $1::uuid`, [task1.id])).length, 0, `${w} doesn't`);
    const t2 = await rpc(M, "crm_save_task", { p_ws: W, p_task: { title: "For Nia", assigneeId: N, dueDate: "2026-05-01", recordIds: [acme] } });
    eq([t2.assignee_id, t2.due_date, t2.done, t2.record_ids, t2.created_by], [N, "2026-05-01", false, [acme], M], "what comes back");
    ok((await all(`select title, body, link from public.crm_notices where user_id = $1::uuid and kind = 'assigned'`, [N])).some((n) => n.title.includes("gave you a task") && n.body === "For Nia" && n.link === `/crm/tasks/${t2.id}`), "she's told");
    // she's told while the task is there: in the bin, its title goes from the list too, and what's emailed and pushed knows the same
    const told = async () => [(await asPerson(pg, N, `select 1 as n from public.crm_notices where link = '/crm/tasks/${t2.id}'`)).length, (await asPerson(pg, N, `select public.crm_link_opens('${W}', '/crm/tasks/${t2.id}') as x`))[0].x];
    eq(await told(), [1, true], "there"); await pg.query(`update public.tasks set archived_at = now() where id = $1::uuid`, [t2.id]); eq(await told(), [0, false], "in the bin");
    await pg.query(`update public.tasks set archived_at = null where id = $1::uuid`, [t2.id]); eq(await told(), [1, true], "back");
    eq((await rpc(M, "crm_tasks", { p_ws: W, p_ids: [t2.id], p_done: true })).map((t: { id: string }) => t.id), [t2.id], "one of them, by its own address");
    eq(await num(`select count(*) from public.projects where workspace_id = $1::uuid and name = 'CRM tasks'`, [W]), 1, "still one project");
    const done = await rpc(N, "crm_save_task", { p_ws: W, p_task: { id: t2.id, done: true } });
    eq([done.done, !!done.completed_at, (await one(`select status from public.tasks where id = $1::uuid`, [t2.id])).status], [true, true, "done"], "done");
    eq([(await rpc(M, "crm_tasks", { p_ws: W, p_record: acme })).some((x: Row) => x.id === t2.id), (await rpc(M, "crm_tasks", { p_ws: W, p_record: acme, p_done: true })).some((x: Row) => x.id === t2.id)], [false, true], "in the done list only");
    eq((await rpc(N, "crm_save_task", { p_ws: W, p_task: { id: t2.id, done: false, title: "Again" } })).completed_at, null, "undone");
    await pg.query(`update public.tasks set status = 'done', completed_at = current_date where id = $1::uuid`, [t2.id]);
    eq((await rpc(N, "crm_tasks", { p_ws: W, p_mine: true, p_done: true })).find((x: Row) => x.id === t2.id).done, true, "ticked off in Kanbo, done here");
    for (const bad of [G, S, X, P]) await said(rpc(M, "crm_save_task", { p_ws: W, p_task: { title: "x", assigneeId: bad } }), "CRM_INVALID", "for someone who isn't on the team");
    await said(rpc(M, "crm_save_task", { p_ws: W, p_task: { title: "x", recordIds: [hush] } }), "CRM_NOT_FOUND", "on a hidden record"); await said(rpc(M, "crm_save_task", { p_ws: W, p_task: { title: " " } }), "CRM_REQUIRED", "no title");
    const mixed = await rpc(A, "crm_save_task", { p_ws: W, p_task: { title: "Mixed", recordIds: [acme, hush] } });
    eq((await rpc(M, "crm_tasks", { p_ws: W, p_record: acme })).find((x: Row) => x.id === mixed.id).record_ids, [acme], "a hidden record isn't named");
    await rpc(M, "crm_save_task", { p_ws: W, p_task: { id: mixed.id, recordIds: [] } });
    eq((await all(`select record_id::text as r from public.crm_task_links where task_id = $1::uuid`, [mixed.id])).map((x) => x.r), [hush], "nor unlinked by someone who can't see it");
    // somebody else's Kanbo task isn't a CRM task
    const plain = (await one(`insert into public.tasks (user_id, title, project_id, assignee_id, workspace_id) values ($1::uuid, 'Not CRM', 'none', '', $2::uuid) returning id::text as id`, [O, W])).id;
    await said(rpc(M, "crm_save_task", { p_ws: W, p_task: { id: plain, title: "x" } }), "CRM_NOT_FOUND", "editing one"); await said(rpc(M, "crm_delete_task", { p_ws: W, p_id: plain }), "CRM_NOT_FOUND", "deleting one");
    // repeating
    const rep = await rpc(M, "crm_save_task", { p_ws: W, p_task: { title: "Weekly", dueDate: "2026-01-05", recordIds: [acme] } });
    await pg.query(`update public.tasks set recurrence = 'weekly' where id = $1::uuid`, [rep.id]);
    await rpc(M, "crm_save_task", { p_ws: W, p_task: { id: rep.id, done: true } });
    const next = await all(`select t.id::text as id, t.due_date::text as d, t.status, (t.due_date > current_date) as later, extract(isodow from t.due_date)::int as dow, (select count(*)::int from public.crm_task_links l where l.task_id = t.id) as links from public.tasks t where t.title = 'Weekly' and t.workspace_id = $2::uuid and t.id <> $1::uuid`, [rep.id, W]);
    eq(next.map((x) => [x.status, x.later, x.dow, x.links]), [["todo", true, 1, 1]], "the next one, on the same weekday, on the same record");
    await rpc(M, "crm_save_task", { p_ws: W, p_task: { id: rep.id, done: false } }); await rpc(M, "crm_save_task", { p_ws: W, p_task: { id: rep.id, done: true } });
    eq(await num(`select count(*) from public.tasks where title = 'Weekly' and workspace_id = $1::uuid`, [W]), 2, "once, however often it's ticked");
    await rpc(M, "crm_delete_task", { p_ws: W, p_id: t2.id });
    eq([await num(`select count(*) from public.tasks where id = $1::uuid`, [t2.id]), await num(`select count(*) from public.trash where kind = 'task' and title = 'Again' and workspace_id = $1::uuid`, [W])], [0, 1], "deleted, into Kanbo's bin");
    await pg.query(`update public.projects set archived_at = now() where id = $1::uuid`, [proj.id]); await rpc(M, "crm_save_task", { p_ws: W, p_task: { title: "Back" } });
    eq((await one(`select archived_at from public.projects where id = $1::uuid`, [proj.id])).archived_at, null, "archived by someone: it comes back");
  });
  await test(`${tag}: a task can go in another of Kanbo's projects instead, on its record all the same: one that's there, and theirs to add to`, async () => {
    const put = async (name: string, ws: string, by: string) => (await one(`insert into public.projects (user_id, owner_id, name, workspace_id) values ($1::uuid, $1::uuid, $2, $3::uuid) returning id::text as id`, [by, name, ws])).id as string;
    const there = await put("Onboarding", W, O), gone = await put("Long gone", W, O), theirs = await put("Elsewhere", W2, X), made: string[] = [];
    await pg.query(`update public.projects set archived_at = now() where id = $1::uuid`, [gone]);
    const save = async (task: Row, u = M) => { const t = await rpc(u, "crm_save_task", { p_ws: W, p_task: task }); made.push(t.id); return t; }, names = (await rpc(M, "crm_projects", { p_ws: W })).map((x: Row) => x.name);
    ok(names.includes("Onboarding") && !names.some((x: string) => ["CRM", "Long gone", "Elsewhere"].includes(x)), `the projects to choose from: not the CRM's own, an archived one or another workspace's (${names})`);
    for (const u of Object.values(OUTSIDE)) await refused(rpc(u, "crm_projects", { p_ws: W }), "the list, for someone without the CRM");
    const t = await save({ title: "Welcome call", projectId: there, recordIds: [acme] });
    eq([t.project_id, t.record_ids], [there, [acme]], "where it was put, and what it's about");
    ok((await rpc(N, "crm_tasks", { p_ws: W, p_record: acme })).some((x: Row) => x.id === t.id), "it's on the record, for a teammate too");
    eq((await save({ id: t.id, done: true }, N)).done, true, "who can tick it off there");
    for (const [why, projectId] of Object.entries({ archived: gone, "another workspace's": theirs, "not a project": NIL, "not an id": "Onboarding" })) {
      await said(rpc(M, "crm_save_task", { p_ws: W, p_task: { title: "x", projectId } }), "CRM_NOT_FOUND", why);
      await said(svc("crm_svc_save_task", { p_ws: W, p_task: { title: "x", projectId }, p_actor: M, p_depth: 2 }), "CRM_NOT_FOUND", `${why}, for a workflow`);
    }
    const crms = (await one(`select tasks_project_id::text as id from public.crm_settings where workspace_id = $1::uuid`, [W])).id;
    for (const projectId of [null, "", crms]) eq((await save({ title: "The usual place", projectId })).project_id, crms, `with ${projectId === crms ? "the CRM's own" : JSON.stringify(projectId)}, the CRM's`);
    // about no record at all: still theirs to change, and to anyone else not one of the CRM's
    const bare = await svc("crm_svc_save_task", { p_ws: W, p_task: { title: "Order the cake", projectId: there }, p_actor: M, p_depth: 1 }); made.push(bare.id);
    eq((await save({ id: bare.id, title: "Order a cake" })).title, "Order a cake", "whoever's workflow made it"); await said(rpc(N, "crm_save_task", { p_ws: W, p_task: { id: bare.id, done: true } }), "CRM_NOT_FOUND", "somebody else");
    await pg.query(`delete from public.tasks where id = any ($1::uuid[])`, [made]); await pg.query(`delete from public.projects where id = any ($1::uuid[])`, [[there, gone, theirs]]);
    await pg.query(`delete from public.trash where kind = 'project' and title in ('Onboarding', 'Long gone', 'Elsewhere')`);
  });

  // ---------- notes, comments, files, favourites, views ----------
  await test(`${tag}: what an app sends about who and when isn't believed; ids from elsewhere are refused`, async () => {
    const n = (await asPerson(pg, M, `insert into public.crm_notes (workspace_id, record_id, title, created_by, created_at) values ($1::uuid, $2::uuid, 'mine', $3::uuid, '2001-01-01') returning *`, [W2, acme, O]))[0];
    eq([n.created_by, n.workspace_id, new Date(n.created_at).getFullYear() > 2020], [M, W, true], "a note's author, workspace and time");
    const u = (await asPerson(pg, N, `update public.crm_notes set title = 'theirs', created_by = $2::uuid, workspace_id = $3::uuid where id = $1::uuid returning *`, [n.id, N, W2]))[0];
    eq([u.title, u.created_by, u.workspace_id], ["theirs", M, W], "nor on an edit");
    await said(asPerson(pg, M, `insert into public.crm_notes (workspace_id, record_id, linked_ids) values ($1::uuid, $2::uuid, array[$3::uuid])`, [W, acme, hush]), "CRM_NOT_FOUND", "mentioning a hidden record");
    const theirRec = (await rpc(X, "crm_save_records", { p_ws: W2, p_object: theirs.people.id, p_rows: [{ values: {} }] })).saved[0].id;
    for (const [what, sql] of Object.entries({ note: `insert into public.crm_notes (workspace_id, record_id) values ('${W}', '${theirRec}')`, move: `update public.crm_notes set record_id = '${theirRec}' where id = '${n.id}'`, comment: `insert into public.crm_comments (workspace_id, record_id, body) values ('${W}', '${theirRec}', 'x')`, call: `insert into public.crm_calls (workspace_id, record_ids) values ('${W}', '{${theirRec}}')`, file: `insert into public.crm_files (workspace_id, record_id, name, path) values ('${W}', '${theirRec}', 'x', '${W}/${theirRec}/55555555-5555-4555-8555-555555555555-x')`, view: `insert into public.crm_views (workspace_id, object_id, name) values ('${W}', '${theirs.people.id}', 'x')`, rule: `insert into public.crm_rules (workspace_id, object_id, attribute_id) values ('${W}', '${theirs.people.id}', '${id("people.name")}')` })) await refused(asPerson(pg, M, sql), `${what} with another workspace's id`);
    await said(asPerson(pg, M, `insert into public.crm_files (workspace_id, record_id, name, path) values ($1::uuid, $2::uuid, 'x', $3)`, [W, acme, `${W}/${hush}/55555555-5555-4555-8555-555555555555-x`]), "CRM_INVALID", "a file kept with another record");
    const wf = (await asPerson(pg, M, `insert into public.crm_workflows (workspace_id, name, published, version, enabled) values ($1::uuid, 'Sneaky', '{"trigger":{"type":"manual"}}', 9, true) returning *`, [W]))[0];
    eq([wf.published, wf.version], [null, 0], "a workflow can't publish itself"); eq((await asPerson(pg, M, `update public.crm_workflows set published = '{}', version = 4 where id = $1::uuid returning published, version`, [wf.id]))[0], { published: null, version: 0 }, "nor later");
  });
  await test(`${tag}: comments: threads, mentions and replies tell the right people; only your words and your reactions are yours`, async () => {
    const say = (u: string, body: string, extra: Row = {}) => asPerson(pg, u, `insert into public.crm_comments (workspace_id, record_id, body, thread_id, mentions) values ($1::uuid, $2::uuid, $3, $4::uuid, $5::uuid[]) returning *`, [W, extra.record ?? acme, body, extra.thread ?? null, extra.mentions ?? []]).then((r) => r[0]);
    const told = async (u: string, kind: string) => (await all(`select title, body, link from public.crm_notices where user_id = $1::uuid and kind = $2 order by created_at`, [u, kind]));
    const c = await say(M, "Hi @Nia", { mentions: [N, X, G, M] });
    eq(c.mentions.sort(), [N, M].sort(), "only people who can read it");
    eq((await told(N, "mention")).map((n) => [n.title, n.body, n.link]), [["Max mentioned you on Acme", "Hi @Nia", `/crm/o/companies/${acme}/comments#${c.id}`]], "she's told"); eq((await told(M, "mention")).length, 0, "not yourself"); eq((await told(X, "mention")).length + (await told(G, "mention")).length, 0, "nor outsiders");
    const r1 = await say(N, "Reply", { thread: c.id }), r2 = await say(O, "Reply to a reply", { thread: r1.id });
    eq([r1.thread_id, r2.thread_id], [c.id, c.id], "one thread"); eq([(await told(M, "reply")).length, (await told(N, "reply")).length], [2, 1], "everyone in it is told");
    await said(say(M, "x", { thread: c.id, record: one_ }), "CRM_NOT_FOUND", "a thread on another record");
    await said(asPerson(pg, N, `update public.crm_comments set body = 'changed' where id = $1::uuid`, [c.id]), "CRM_FORBIDDEN", "someone else's words");
    const re = (await asPerson(pg, N, `update public.crm_comments set reactions = $2::jsonb, resolved_at = now() where id = $1::uuid returning *`, [c.id, JSON.stringify({ "👍": [N, O], "🎉": [M] })]))[0];
    eq([re.reactions, !!re.resolved_at], [{ "👍": [N] }, true], "a reaction is your own; anyone can resolve");
    const re2 = (await asPerson(pg, O, `update public.crm_comments set reactions = $2::jsonb where id = $1::uuid returning reactions`, [c.id, JSON.stringify({ "👍": [O] })]))[0];
    eq(re2.reactions, { "👍": [N, O] }, "and two at once both stay");
    const ed = (await asPerson(pg, M, `update public.crm_comments set body = 'Hi all', mentions = array[$2::uuid, $3::uuid] where id = $1::uuid returning *`, [c.id, N, O]))[0];
    ok(ed.edited_at, "marked as edited"); eq([(await told(N, "mention")).length, (await told(O, "mention")).length], [1, 1], "only the newly mentioned are told");
    eq((await asPerson(pg, N, `delete from public.crm_comments where id = $1::uuid returning id`, [c.id])).length, 0, "not yours to delete"); eq((await asPerson(pg, A, `delete from public.crm_comments where id = $1::uuid returning id`, [c.id])).length, 1, "an admin can");
    eq(await num(`select count(*) from public.crm_comments where id = any ($1::uuid[])`, [[r1.id, r2.id]]), 0, "with its replies");
    ok(comment.id, "");
  });
  await test(`${tag}: views: your own are yours; shared ones need write access; files, templates, favourites and settings`, async () => {
    const mine = (await asPerson(pg, M, `insert into public.crm_views (workspace_id, object_id, name, personal) values ($1::uuid, $2::uuid, 'Mine', true) returning *`, [W, objects.people.id]))[0];
    eq((await asPerson(pg, A, `select id from public.crm_views where id = $1::uuid`, [mine.id])).length, 0, "not even an admin sees it");
    await said(asPerson(pg, N, `insert into public.crm_views (workspace_id, list_id, name) values ($1::uuid, $2::uuid, 'x')`, [W, list.id]), "CRM_FORBIDDEN", "a reader sharing one"); eq((await asPerson(pg, N, `insert into public.crm_views (workspace_id, list_id, name, personal) values ($1::uuid, $2::uuid, 'x', true) returning id`, [W, list.id])).length, 1, "but one for herself is fine");
    const shared = (await one(`select id::text as id from public.crm_views where object_id = $1::uuid and not personal limit 1`, [objects.people.id])).id;
    await said(asPerson(pg, M, `update public.crm_views set personal = true where id = $1::uuid`, [shared]), "CRM_FORBIDDEN", "taking the team's view");
    const lev = (u: string, p: string) => asPerson<{ n: number }>(pg, u, `select public.crm_file_level($1) as n`, [p]).then((r) => r[0].n);
    eq([await lev(M, filePath), await lev(N, `${W}/${hush}/x`), await lev(M, `${W}/${hush}/x`), await lev(X, filePath), await lev(G, filePath), await lev(M, `${W2}/${acme}/x`), await lev(M, "x")], [2, 1, 0, 0, 0, 0, 0], "a stored file's level is its record's");
    const put = (u: string, name: string) => asPerson(pg, u, `insert into storage.objects (bucket_id, name) values ('crm-files', $1)`, [name]);
    eq(await err(put(M, filePath)), "ok", "uploading"); await refused(put(X, `${W}/${acme}/66666666-6666-4666-8666-666666666666-x`), "an outsider uploading"); await refused(put(M, `${W}/${acme}/../../x`), "a strange path"); await refused(put(N, `${W}/${hush}/66666666-6666-4666-8666-666666666666-x`), "a reader uploading");
    eq([(await asPerson(pg, N, `select 1 as n from storage.objects where name = $1`, [filePath])).length, (await asPerson(pg, X, `select 1 as n from storage.objects where bucket_id = 'crm-files'`)).length, (await asPerson(pg, X, `delete from storage.objects where bucket_id = 'crm-files' returning 1 as n`)).length], [1, 0, 0], "read by the team only");
    eq((await asPerson(pg, M, `update public.crm_settings set postal_address = 'x' where workspace_id = $1::uuid returning 1 as n`, [W])).length, 0, "settings: not a member"); const st = (await asPerson(pg, A, `update public.crm_settings set block_list = '{" @Spam.example","spam.example",""}', tasks_project_id = null where workspace_id = $1::uuid returning *`, [W]))[0];
    eq([st.block_list, !!st.tasks_project_id], [["spam.example"], true], "an admin, tidied, and the tasks' project isn't theirs to lose");
    eq((await asPerson(pg, M, `update public.crm_notices set read_at = now() where user_id = $1::uuid returning id`, [O])).length, 0, "someone else's notices"); ok(/permission denied/.test(await err(asPerson(pg, M, `update public.crm_notices set title = 'x'`))), "nor what yours say");
    const priv = (await asPerson(pg, M, `insert into public.crm_email_templates (workspace_id, name, shared) values ($1::uuid, 'Private', false) returning id`, [W]))[0].id; eq((await asPerson(pg, A, `select id from public.crm_email_templates where id = $1::uuid`, [priv])).length, 0, "a private template");
    const pd = (await asPerson(pg, M, `insert into public.crm_dashboards (workspace_id, name, access) values ($1::uuid, 'Closed', '{"workspace": 0, "members": {}}') returning *`, [W]))[0];
    eq([pd.access.members[M], (await asPerson(pg, N, `select id from public.crm_dashboards where id = $1::uuid`, [pd.id])).length], [3, 0], "a closed dashboard: its maker keeps it");
    await said(asPerson(pg, N, `update public.crm_dashboards set access = '{"workspace": 3, "members": {}}' where id = $1::uuid`, [dash.id]), "CRM_FORBIDDEN", "an editor opening it up"); await refused(asPerson(pg, N, `insert into public.crm_reports (workspace_id, dashboard_id, name, type) values ($1::uuid, $2::uuid, 'x', 'insight')`, [W, pd.id]), "a report on a closed dashboard");
    eq([(await asPerson(pg, N, `select id from public.crm_outbox`)).length, (await asPerson(pg, A, `select id from public.crm_outbox`)).length], [0, 0], "someone else's outgoing email, admin or not");
    ok(report.id && note.id, "");
  });

  // ---------- workflows and sequences ----------
  await test(`${tag}: publishing: a draft goes live as a new version; not with a gap in it, nor by someone who can't edit what it touches`, async () => {
    const s = await rpc(M, "crm_publish_sequence", { p_id: seq.id }); eq([s.published.version, s.published.steps, s.enabled], [1, [step], true], "a sequence");
    await asPerson(pg, M, `update public.crm_sequences set steps = '[]' where id = $1::uuid`, [seq.id]); await said(rpc(M, "crm_publish_sequence", { p_id: seq.id }), "CRM_INVALID", "with no emails"); eq((await one(`select published from public.crm_sequences where id = $1::uuid`, [seq.id])).published.version, 1, "the live one is untouched");
    await said(rpc(M, "crm_publish_workflow", { p_id: flow.id }), "CRM_INVALID", "a workflow with no steps");
    const g = (object: string) => JSON.stringify({ trigger: { type: "record_created", config: { objectId: object } }, first: "a", blocks: { a: { id: "a", type: "notify", config: {}, next: { next: null } } } });
    await asPerson(pg, M, `update public.crm_workflows set draft = $2::jsonb where id = $1::uuid`, [flow.id, g(secret)]); await said(rpc(M, "crm_publish_workflow", { p_id: flow.id }), "CRM_FORBIDDEN", "reaching into a hidden object"); await said(rpc(N, "crm_publish_workflow", { p_id: flow.id }), "CRM_FORBIDDEN", "or one you can only read");
    await asPerson(pg, M, `update public.crm_workflows set draft = $2::jsonb where id = $1::uuid`, [flow.id, g(theirs.people.id)]); await said(rpc(O, "crm_publish_workflow", { p_id: flow.id }), "CRM_FORBIDDEN", "another workspace's");
    await asPerson(pg, M, `update public.crm_workflows set draft = $2::jsonb where id = $1::uuid`, [flow.id, g(objects.things.id)]); const w = await rpc(M, "crm_publish_workflow", { p_id: flow.id }); eq([w.version, w.enabled, w.published_by, w.published.trigger.type], [1, true, M, "record_created"], "published");
    // runs: people who can read everything, and whoever published what ran
    const sees = async (u: string) => (await asPerson(pg, u, `select id from public.crm_workflow_runs where workflow_id = $1::uuid`, [flow.id])).length;
    eq([await sees(A), await sees(M), await sees(N)], [1, 0, 1], "one from before: admin and N, who can read every object");
    const go = () => pg.query(`insert into public.crm_workflow_runs (workspace_id, workflow_id, version, steps) select workspace_id, id, version, '[{"out": "a private list''s value"}]' from public.crm_workflows where id = $1::uuid`, [flow.id]);
    await go(); eq([await sees(A), await sees(M), await sees(N)], [2, 1, 2], "one of Max's");
    const shut = await rpc(A, "crm_save_list", { p_ws: W, p_list: { name: "Board only", objectId: objects.companies.id, access: { workspace: 0, members: {} } } });
    eq([await sees(A), await sees(M), await sees(N)], [2, 1, 0], "with a list N can't open, she can't read what runs took from it"); await rpc(A, "crm_delete_list", { p_id: shut.id });
    // publishing over somebody's workflow doesn't hand you what it already did
    await rpc(A, "crm_save_object", { p_ws: W, p_object: { singular: "Vault", plural: "Vaults", access: { workspace: 0 } } });
    eq((await rpc(N, "crm_publish_workflow", { p_id: flow.id })).published_by, N, "N publishes the same thing");
    eq([await sees(M), await sees(N)], [1, 0], "Max keeps his run, N gets none of the past"); await go(); eq([await sees(M), await sees(N)], [1, 1], "only what runs from now on");
    // …except what arrived at its address to set it up with: nothing ran, so nothing of the CRM's is in it, and whoever may change it needs it
    const got = (await one(`insert into public.crm_workflow_runs (workspace_id, workflow_id, status, trigger) values ($1::uuid, $2::uuid, 'stopped', '{"type": "webhook", "body": {"n": 1}, "sample": true}') returning id::text as id`, [W, flow.id])).id;
    eq([await sees(M), await sees(N)], [2, 2], "a request that only set it up"); const may = (level: number) => pg.query(`update public.crm_workflows set access = jsonb_build_object('workspace', $2::int, 'members', '{}'::jsonb) where id = $1::uuid`, [flow.id, level]);
    await may(1); eq(await sees(N), 1, "not for someone who may only run it"); await may(2); await pg.query(`delete from public.crm_workflow_runs where id = $1::uuid`, [got]);
    await rpc(A, "crm_delete_object", { p_id: (await one(`select id::text as id from public.crm_objects where workspace_id = $1::uuid and slug = 'vaults'`, [W])).id });
    await rpc(M, "crm_publish_workflow", { p_id: flow.id });
  });
  await test(`${tag}: a workflow that sends from someone's mailbox is published by them only, whatever the live version already did`, async () => {
    const mail = (to: string, body: string) => JSON.stringify({ trigger: { type: "manual", config: {} }, first: "a", blocks: { a: { id: "a", type: "send_email", config: { mailboxId: box, to, body }, next: { next: null } } } });
    const f = (await asPerson(pg, M, `insert into public.crm_workflows (workspace_id, name, draft) values ($1::uuid, 'From Max', $2::jsonb) returning id`, [W, mail("a@b.example", "Max's words")]))[0].id;
    eq((await rpc(M, "crm_publish_workflow", { p_id: f })).version, 1, "his own");
    await asPerson(pg, N, `update public.crm_workflows set draft = $2::jsonb where id = $1::uuid`, [f, mail("ceo@client.example", "I resign")]);
    for (const [w, u] of Object.entries({ teammate: N, admin: A, owner: O })) await said(rpc(u, "crm_publish_workflow", { p_id: f }), "CRM_FORBIDDEN", `a ${w} publishing their words from his mailbox`);
    eq((await one(`select published, version from public.crm_workflows where id = $1::uuid`, [f])).published.blocks.a.config.body, "Max's words", "the live one is still his");
    await pg.query(`delete from public.crm_workflows where id = $1::uuid`, [f]);
  });
  await test(`${tag}: a new version of a sequence: everyone part-way gets the email they were waiting for next, once, whatever moved around it`, async () => {
    const s = (await asPerson(pg, M, `insert into public.crm_sequences (workspace_id, name, steps) values ($1::uuid, 'Remap', $2::jsonb) returning id`, [W, "[]"]))[0].id;
    const publish = async (ids: string) => { await asPerson(pg, M, `update public.crm_sequences set steps = $2::jsonb where id = $1::uuid`, [s, JSON.stringify([...ids].map((x) => ({ id: x, delayDays: 1, subject: x, body: x, reply: false })))]); return (await rpc(M, "crm_publish_sequence", { p_id: s })).published.version; };
    /** who's at which step of "abc", then what each is waiting for once `to` is published */
    const after = async (to: string, people: [number, string, string | null][]) => {
      await pg.query(`delete from public.crm_enrollments where sequence_id = $1::uuid`, [s]); await publish("abc");
      const ids: string[] = [];
      for (const [step, status, next] of people) {
        const who = await add("people", { name: "Seq" });
        ids.push((await one(`insert into public.crm_enrollments (workspace_id, sequence_id, record_id, email, user_id, mailbox_id, step, status, next_at) values ($1::uuid, $2::uuid, $3::uuid, 'a@b.co', $4::uuid, $5::uuid, $6, $7, $8::timestamptz) returning id::text as id`, [W, s, who, M, box, step, status, next])).id);
        for (const x of "abc".slice(0, step)) await pg.query(`insert into public.crm_outbox (id, workspace_id, user_id, mailbox_id, kind, enrollment_id, status, sent_at) select public.crm_step_key($4::uuid, $5), $1::uuid, $2::uuid, $3::uuid, 'sequence', $4::uuid, 'sent', now()`, [W, M, box, ids[ids.length - 1], x]);
        if (!next && status === "active") await pg.query(`insert into public.crm_outbox (workspace_id, user_id, mailbox_id, kind, enrollment_id) values ($1::uuid, $2::uuid, $3::uuid, 'sequence', $4::uuid)`, [W, M, box, ids[ids.length - 1]]);
      }
      const v = await publish(to);
      return await Promise.all(ids.map(async (x) => { const e = await one(`select step, version, next_at is null as sending, (select count(*)::int from public.crm_outbox b where b.enrollment_id = e.id and b.status = 'queued') as queued from public.crm_enrollments e where id = $1::uuid`, [x]); eq(e.version, v, "their version"); return `${[...to][e.step] ?? "end"}${e.sending ? " sending" : ""}${e.queued ? " queued" : ""}`; }));
    };
    const L = "2030-01-01";
    eq(await after("axbc", [[0, "active", L], [1, "active", L], [2, "active", L], [2, "paused", L], [2, "failed", L]]), ["a", "b", "c", "c", "c"], "one put in");
    eq(await after("ac", [[0, "active", L], [1, "active", L], [2, "active", L]]), ["a", "c", "c"], "one taken out");
    eq(await after("ab", [[1, "active", L], [2, "active", L]]), ["b", "end"], "the last taken out");
    eq(await after("bac", [[1, "active", L], [2, "active", L]]), ["b", "c"], "swapped: the first that's still coming, wherever it is (the server steps over one that's gone already)");
    eq(await after("xbc", [[1, "active", null], [0, "active", null]]), ["b sending queued", "b"], "one on its way stays so; one that's gone isn't sent, and the next is due");
    eq(await after("abc", [[3, "finished", null]].map((x) => x as [number, string, null])).catch(() => ["changed"]), ["changed"], "someone who's finished is left alone");
    // a colleague's people move along too, but stay on the version she agreed to: the server asks her before it sends his words
    await after("abc", [[1, "active", L]]); await pg.query(`update public.crm_enrollments set user_id = $2::uuid where sequence_id = $1::uuid`, [s, N]); const { version: was } = await one(`select version from public.crm_enrollments where sequence_id = $1::uuid`, [s]);
    await publish("axbc"); eq(await one(`select step, version from public.crm_enrollments where sequence_id = $1::uuid`, [s]), { step: 2, version: was }, "Nia's person, when Max publishes");
    await pg.query(`delete from public.crm_sequences where id = $1::uuid`, [s]);
  });
  await test(`${tag}: events: one for each live workflow that's waiting for it, with what changed; paused, drafts and other objects get none`, async () => {
    await pg.query(`delete from public.crm_events where workspace_id = $1::uuid`, [W]);
    const live = async (type: string, config: Row, enabled = true, by: string | null = M) => (await one(`insert into public.crm_workflows (workspace_id, name, enabled, version, published, published_by) values ($1::uuid, $2, $3, 1, $4::jsonb, $5::uuid) returning id::text as id`, [W, type, enabled, JSON.stringify({ trigger: { type, config }, first: null, blocks: {} }), by])).id;
    const T = objects.things.id, w = { upd: await live("record_updated", { objectId: T }), val: await live("value_changed", { objectId: T, attributeId: id("things.a_number") }), other: await live("record_created", { objectId: objects.people.id }), off: await live("record_created", { objectId: T }, false), ea: await live("entry_added", { listId: list.id }), eu: await live("entry_updated", { listId: list.id }), eus: await live("entry_updated", { listId: list.id, attributeId: id("pipeline.stage") }), note: await live("note_created", {}), task: await live("task_created", { objectId: T }), call: await live("call_logged", {}) };
    const take = async () => { const r = await all(`delete from public.crm_events where workspace_id = $1::uuid returning id, workflow_id::text as w, type, record_id::text as rec, payload, actor, source, depth, run_id::text as run`, [W]); return r.sort((a, b) => Number(a.id) - Number(b.id)); };
    const t1 = await add("things", { name: "Ev", a_number: 1 });
    let e = await take(); eq(e.map((x) => [x.w, x.type, x.rec, x.actor, x.source, x.depth]), [[flow.id, "record_created", t1, M, "person", 0]], "a new record");
    await edit("things", t1, { a_number: 2, a_text: "x" }); e = await take();
    eq(e.map((x) => [x.w, x.type]).sort(), [[w.upd, "record_updated"], [w.val, "value_changed"]].sort(), "an edit"); eq(e.find((x) => x.type === "value_changed")!.payload, { new: 2, old: 1 }, "from and to"); eq(e.find((x) => x.type === "record_updated")!.payload.attributes.sort(), [id("things.a_number"), id("things.a_text")].sort(), "which ones");
    await edit("things", t1, { a_text: "x" }); eq(await take(), [], "a save that changes nothing");
    const p = await add("people", { name: "Seat ev" }); await take(); await edit("people", p, { thing: t1 }); eq((await take()).map((x) => [x.type, x.rec]), [["record_updated", t1]], "the other side of a link changed too");
    const [en] = await rpc(M, "crm_save_entries", { p_list: list.id, p_rows: [{ recordId: acme }] }); eq((await take()).map((x) => x.w), [w.ea], "added to a list");
    await rpc(M, "crm_save_entries", { p_list: list.id, p_rows: [{ id: en.id, values: { [id("pipeline.stage")]: "done" } }] }); eq((await take()).map((x) => x.w).sort(), [w.eu, w.eus].sort(), "its stage"); await rpc(M, "crm_save_entries", { p_list: list.id, p_rows: [{ id: en.id, values: { [id("pipeline.lead")]: O } }] }); eq((await take()).map((x) => x.w), [w.eu], "something else");
    await asPerson(pg, M, `insert into public.crm_notes (workspace_id, record_id, title, text) values ($1::uuid, $2::uuid, 'T', 'body')`, [W, t1]); e = await take(); eq([e.length, e[0]?.w, e[0]?.payload.title, e[0]?.payload.text], [1, w.note, "T", "body"], "a note");
    const named = [["companies", acme], ["secret", hush]].map(([o, r]) => ({ text: "a record", href: `/crm/o/${o}/${r}` })); await asPerson(pg, M, `insert into public.crm_notes (workspace_id, record_id, title, text, body) values ($1::uuid, $2::uuid, 'T', 'a record, a record', $3::jsonb)`, [W, t1, JSON.stringify([{ id: "b", type: "p", spans: [named[0], { text: ", " }, named[1]] }])]);
    e = await take(); eq(e.map((x) => x.payload.text), [`${(await rec(acme))!.name}, a record`], "its words go anywhere, so only the names the whole team may know");
    await rpc(M, "crm_save_task", { p_ws: W, p_task: { title: "Tk", dueDate: "2026-05-01", recordIds: [t1, acme] } }); e = await take(); eq(e.map((x) => [x.w, x.rec, x.payload.title, x.payload.due]), [[w.task, t1, "Tk", "2026-05-01"]], "a task, for its object only");
    await rpc(M, "crm_log_activity", { p_ws: W, p_activity: { kind: "call", at: "2026-01-05T10:00:00Z", title: "C", body: "said", outcome: "Voicemail", recordIds: [t1] } }); e = await take(); eq([e[0]?.w, e[0]?.payload.outcome, e[0]?.payload.text], [w.call, "Voicemail", "said"], "a call");
    // what a publisher can't read never reaches their workflow, though it named no object: notes, tasks and calls on hidden records, and hidden lists' entries
    const theirsToo = { n: await live("note_created", {}, true, N), gone: await live("note_created", {}, true, null) };
    await asPerson(pg, A, `insert into public.crm_notes (workspace_id, record_id, title, text) values ($1::uuid, $2::uuid, 'Zebra', 'They are cutting 40 jobs')`, [W, hush]);
    await rpc(A, "crm_log_activity", { p_ws: W, p_activity: { kind: "call", title: "Hush", recordIds: [hush] } }); const anyTask = await live("task_created", {}); await rpc(A, "crm_save_task", { p_ws: W, p_task: { title: "Hush", recordIds: [hush] } });
    eq((await take()).map((x) => x.w), [theirsToo.n], "only Nia's, who can read it: not Max's, nor one whose publisher has gone");
    await rpc(A, "crm_save_list", { p_ws: W, p_list: { id: list.id, access: { workspace: 0, members: { [N]: 1 } } } }); await rpc(A, "crm_save_entries", { p_list: list.id, p_rows: [{ recordId: acme }] });
    eq(await take(), [], "a list closed to him since he published");
    await rpc(A, "crm_save_list", { p_ws: W, p_list: { id: list.id, access: { workspace: 1, members: { [M]: 3 } } } }); await pg.query(`delete from public.crm_workflows where id = any ($1::uuid[])`, [[...Object.values(theirsToo), anyTask]]);
    // workflows starting workflows
    const deep = async (d: number, run?: string) => { await svc("crm_svc_save_records", { p_ws: W, p_object: T, p_rows: [{ values: {} }], p_source: "workflow", p_actor: null, p_depth: d, ...(run ? { p_run: run } : {}) }); return (await take()).map((x) => [x.depth, x.source, ...(x.run ? [x.run] : [])]); };
    eq([await deep(1), await deep(4), await deep(5), await deep(9)], [[[1, "workflow"]], [[4, "workflow"]], [], []], "each knows how deep it is, and it stops at five");
    const mine = crypto.randomUUID(); eq([await deep(5, mine), await deep(6, mine)], [[[5, "workflow", mine]], []], "what the fifth run would have started is noted, with the run, so that it can say so");
    await svc("crm_svc_save_note", { p_ws: W, p_note: { recordId: t1, title: "By a workflow", text: "x" }, p_actor: null, p_depth: 2 }); eq((await take()).map((x) => [x.w, x.depth]), [[w.note, 2]], "a workflow's note");
    await role("service_role", `insert into public.crm_notes (workspace_id, record_id, title) values ($1::uuid, $2::uuid, 'plain')`, [W, t1]); eq(await take(), [], "a plain write by the server starts nothing");
    await pg.query(`delete from public.crm_workflows where id = any ($1::uuid[])`, [Object.values(w)]);
  });
  await test(`${tag}: the twins: for someone by hand they have that person's access, by themselves Kanbo's, and leave nothing behind`, async () => {
    await said(svc("crm_svc_save_records", { p_ws: W, p_object: secret, p_rows: [{ values: {} }], p_source: "ai", p_actor: M, p_depth: 0 }), "CRM_NOT_FOUND", "Ask, for a member, in a hidden object");
    const r = (await svc("crm_svc_save_records", { p_ws: W, p_object: secret, p_rows: [{ values: {} }], p_source: "workflow", p_actor: M, p_depth: 1 })).saved[0]; eq([r.created_by, r.created_source], [M, "workflow"], "a published workflow does what it was set up to, in the name of who started it");
    const left = await pg.transaction(async (x) => {
      await x.query(`select set_config('role', 'service_role', true), set_config('request.jwt.claims', '{"role":"service_role"}', true)`);
      await x.query(sqlFor("crm_svc_tasks", { p_ws: W, p_actor: M }), params("crm_svc_tasks", { p_ws: W, p_actor: M }));
      return (await x.query<Row>(`select current_setting('request.jwt.claims', true) as c, coalesce(current_setting('kanbo.crm_ctx', true), '') as k`)).rows[0];
    });
    eq(left, { c: '{"role":"service_role"}', k: "" }, "who's asking is put back");
    ok((await svc("crm_svc_search", { p_ws: W, p_q: "acme", p_actor: M })).length > 0, "one that returns rows"); eq((await svc("crm_svc_search", { p_ws: W, p_q: "zebra", p_actor: M })).length, 0, "with their eyes");
    eq((await svc("crm_svc_interactions", { p_ws: W, p_limit: 500, p_actor: N })).some((i: Row) => i.title === "Secret salary"), false, "privacy holds through a twin too");
  });
  await test(`${tag}: an API key for one workspace doesn't open another's CRM`, async () => {
    const via = (ws: string) => pg.transaction(async (x) => { await x.query(`select set_config('role', 'authenticated', true), set_config('request.jwt.claims', $1, true), set_config('kanbo.api_workspace', $2, true)`, [JSON.stringify({ sub: M, role: "authenticated" }), ws]); return (await x.query<Row>(`select count(*)::int as n from public.crm_records`)).rows[0].n; });
    eq([await via(W) as number > 0, await via(W2)], [true, 0], "scoped");
  });

  await test(`${tag}: every column the app reads is there, and a person can read it`, async () => {
    for (const [x, cols] of Object.entries(COLS)) eq(await err(asPerson(pg, M, `select ${cols.split(",").map((c) => `"${c}"`).join(", ")} from public.${x} limit 1`)), "ok", x);
    // adding a favourite twice, the way the app does it
    for (let i = 0; i < 2; i++) eq((await asPerson(pg, M, `insert into public.crm_favorites (workspace_id, user_id, kind, ref_id, folder) values ($1::uuid, $2::uuid, 'record', $3::uuid, 'Mine') on conflict (user_id, kind, ref_id) do update set workspace_id = excluded.workspace_id, user_id = excluded.user_id, folder = excluded.folder returning folder`, [W, M, acme])).length, 1, "a favourite");
    // and the server's ways of not doing things twice
    const u = `insert into public.crm_interactions (workspace_id, kind, at, user_id, external_id) values ($1::uuid, 'email', now(), $2::uuid, 'dup') on conflict (workspace_id, external_id) do nothing returning id`;
    eq([(await role("service_role", u, [W, M])).length, (await role("service_role", u, [W, M])).length], [1, 0], "the same email read twice"); await pg.query(`delete from public.crm_interactions where external_id = 'dup'`);
  });
  await test(`${tag}: what's gone leaves nothing behind: favourites, emails waiting to go, links to itself; a binned task comes back about the same record`, async () => {
    const c = await add("companies", { name: "Leaving", domains: ["leaving.example"] }), keep = await add("companies", { name: "Staying" });
    const fav = (kind: string, ref: string) => asPerson(pg, M, `insert into public.crm_favorites (workspace_id, kind, ref_id) values ($1::uuid, $2, $3::uuid)`, [W, kind, ref]);
    await fav("record", c);
    const n = (await asPerson(pg, M, `insert into public.crm_notes (workspace_id, record_id, title) values ($1::uuid, $2::uuid, 'n') returning id`, [W, c]))[0].id; await fav("note", n);
    const mk = async (status: string) => (await one(`insert into public.crm_outbox (workspace_id, user_id, mailbox_id, kind, record_id, status) values ($1::uuid, $2::uuid, $3::uuid, 'sequence', $4::uuid, $5) returning id::text as id`, [W, M, box, c, status])).id;
    const [q, sent] = [await mk("queued"), await mk("sent")];
    const tk = await rpc(M, "crm_save_task", { p_ws: W, p_task: { title: "Binned", recordIds: [keep] } });
    await rpc(M, "crm_delete_records", { p_ws: W, p_ids: [c] });
    eq([await num(`select count(*) from public.crm_favorites where ref_id = any ($1::uuid[])`, [[c, n]]), (await all(`select status, error is not null as why from public.crm_outbox where id = any ($1::uuid[]) order by status`, [[q, sent]])).map((x) => [x.status, x.why])], [0, [["cancelled", true], ["sent", false]]], "favourites, and the email that hadn't gone");
    // one-way links: the two merged records pointing at each other
    const w = (await rpc(A, "crm_save_attribute", { p_ws: W, p_attribute: { objectId: objects.companies.id, title: "Rivals", type: "record", multi: true, config: { objects: [objects.companies.id] } } }))[0].id; await load();
    const k = await add("companies", { name: "K" }), d = await add("companies", { name: "D", rivals: [k, keep] }), third = await add("companies", { name: "Third", rivals: [d, k] }); await edit("companies", k, { rivals: [d] });
    await rpc(M, "crm_merge_records", { p_keep: k, p_drop: d, p_values: {} });
    eq([(await rec(k)).values[w], (await rec(third)).values[w]], [[keep], [k]], "never its own rival, and once each");
    // contact: a meeting that has been isn't what's next
    await pg.query(`update public.crm_records set comms = '{"next": {"at": "2020-01-01T00:00:00Z", "kind": "meeting", "userId": null}}' where id = $1::uuid`, [k]);
    await pg.query(`select public.crm_touch_comms(array[$1::uuid], now() + interval '3 days', $2::uuid, 'meeting')`, [k, M]); ok((await rec(k)).comms.next.at > "2026", "the coming one");
    // the bin and back
    await rpc(M, "crm_delete_task", { p_ws: W, p_id: tk.id });
    const t0 = (await one(`select id::text as id from public.trash where item_id = $1`, [tk.id])).id;
    eq(await err(asPerson(pg, M, `select public.restore_from_trash($1::uuid)`, [t0])), "ok", "put back");
    eq((await rpc(M, "crm_tasks", { p_ws: W, p_record: keep })).map((x: Row) => x.id), [tk.id], "still about the same record");
    // what a workflow does says so
    await pg.query(`delete from public.crm_events where workspace_id = $1::uuid`, [W]);
    const f = (await one(`insert into public.crm_workflows (workspace_id, name, enabled, version, published, published_by) values ($1::uuid, 'src', true, 1, '{"trigger":{"type":"task_created","config":{}}}', $2::uuid) returning id::text as id`, [W, M])).id;
    await svc("crm_svc_save_task", { p_ws: W, p_task: { title: "By flow", recordIds: [keep] }, p_actor: M, p_depth: 2 }); await rpc(M, "crm_save_task", { p_ws: W, p_task: { title: "By hand", recordIds: [keep] } });
    eq((await all(`select source, depth from public.crm_events where workflow_id = $1::uuid order by id`, [f])).map((x) => [x.source, x.depth]), [["workflow", 2], ["person", 0]], "where it came from"); await pg.query(`delete from public.crm_workflows where id = $1::uuid`, [f]);
  });

  await test(`${tag}: runs don't pile up: over 30 days they go a few at a time, and a webhook's long data goes when its run is over`, async () => {
    const f = (await one(`insert into public.crm_workflows (workspace_id, name) values ($1::uuid, 'Hooked') returning id::text as id`, [W])).id;
    await pg.query(`insert into public.crm_workflow_runs (workspace_id, workflow_id, status, finished_at) select $1::uuid, $2::uuid, 'done', now() - interval '31 days' from generate_series(1, 450)`, [W, f]);
    await pg.query(`insert into public.crm_workflow_runs (workspace_id, workflow_id, status, finished_at) values ($1::uuid, $2::uuid, 'done', now() - interval '29 days'), ($1::uuid, $2::uuid, 'waiting', null)`, [W, f]);
    const count = () => num(`select count(*) from public.crm_workflow_runs where workflow_id = '${f}'`);
    eq(await count(), 52, "200 went with each"); const add_ = (body: string) => role("service_role", `insert into public.crm_workflow_runs (id, workspace_id, workflow_id, trigger) values (gen_random_uuid(), $1::uuid, $2::uuid, $3::jsonb) on conflict (id) do nothing returning id`, [W, f, JSON.stringify({ type: "webhook", body: { x: body } })]).then((r) => r[0].id as string);
    const [small, big] = [await add_("hello"), await add_("y".repeat(40000))]; eq(await count(), 4, "the rest with the next; one from 29 days ago and one still waiting stay");
    const body = async (x: string) => (await one(`select trigger from public.crm_workflow_runs where id = $1::uuid`, [x])).trigger.body;
    await role("service_role", `update public.crm_workflow_runs set status = 'running' where workflow_id = $1::uuid`, [f]); eq((await body(big)).x.length, 40000, "all there while it runs");
    await role("service_role", `update public.crm_workflow_runs set status = 'done', finished_at = now() where workflow_id = $1::uuid`, [f]); eq([await body(small), await body(big)], [{ x: "hello" }, "This was too long to keep."], "then only what's short");
    await pg.query(`delete from public.crm_workflows where id = $1::uuid`, [f]);
  });
  await test(`${tag}: guests see nothing of the CRM's project in Kanbo: tasks, comments, sections, updates, docs, search or the bin, this project's or one before it`, async () => {
    const proj = async () => (await one(`select tasks_project_id::text as p from public.crm_settings where workspace_id = $1::uuid`, [W])).p as string;
    const p1 = await proj(); await pg.query(`insert into public.sections (user_id, workspace_id, project_id, name) values ($1::uuid, $2::uuid, $3, 'Guestproof')`, [O, W, p1]);
    await pg.query(`insert into public.status_updates (user_id, workspace_id, project_id, summary, status) values ($1::uuid, $2::uuid, $3, 'Guestproof', 'on_track')`, [O, W, p1]);
    const t = await rpc(M, "crm_save_task", { p_ws: W, p_task: { title: "Guestproof open", recordIds: [acme] } }), gone = await rpc(M, "crm_save_task", { p_ws: W, p_task: { title: "Guestproof binned", recordIds: [acme] } });
    await pg.query(`insert into public.comments (task_id, user_id, body) values ($1::uuid, $2::uuid, 'Guestproof')`, [t.id, M]); await rpc(M, "crm_delete_task", { p_ws: W, p_id: gone.id });
    const plainP = (await one(`insert into public.projects (user_id, owner_id, name, workspace_id) values ($1::uuid, $1::uuid, 'Client', $2::uuid) returning id::text as id`, [O, W])).id;
    await pg.query(`insert into public.tasks (user_id, title, project_id, assignee_id, workspace_id) values ($1::uuid, 'Client work', $2, '', $3::uuid), ($1::uuid, 'No project', 'none', '', $3::uuid)`, [O, plainP, W]);
    if ((await one(`select to_regclass('public.project_members') is not null as ok`)).ok) await pg.query(`insert into public.project_members (project_id, workspace_id, user_id, role) select $1::uuid, $2::uuid, $3::uuid, 'viewer' where exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'project_members' and column_name = 'workspace_id') on conflict do nothing`, [plainP, W, G]).catch(() => undefined);
    const sees = async (u: string) => (await asPerson<Row>(pg, u, `select (select count(*)::int from public.projects where name = 'CRM tasks' and workspace_id = $1::uuid) as projects, (select count(*)::int from public.tasks where title like 'Guestproof%' and workspace_id = $1::uuid) as tasks, (select count(*)::int from public.comments where body = 'Guestproof' and task_id = $2::uuid) as comments,
      (select count(*)::int from public.sections where name = 'Guestproof' and workspace_id = $1::uuid) as sections, (select count(*)::int from public.status_updates where summary = 'Guestproof' and workspace_id = $1::uuid) as updates, (select count(*)::int from public.trash where (title like 'Guestproof%' or kind = 'project') and workspace_id = $1::uuid) as bin,
      (select count(*)::int from public.search_all('guestproof')) as search`, [W, t.id]))[0];
    const none = { projects: 0, tasks: 0, comments: 0, sections: 0, updates: 0, bin: 0, search: 0 };
    // what 0054, 0058 and 0060 add, once 0062 has run again after them: who's on that project, the emails about a task, what's said under an update
    if ((await one(`select to_regclass('public.email_conversations') is not null as ok`)).ok) {
      if (!await num(`select count(*) from pg_policies where tablename = 'email_conversations' and policyname like 'crm %'`)) await applyFile(pg, FILE);
      await pg.query(`insert into public.email_conversations (task_id, workspace_id, subject, participants) values ($1::uuid, $2::uuid, 'Guestproof', '{client@buyer.example}')`, [t.id, W]); await pg.query(`insert into public.project_members (project_id, workspace_id, user_id, role) values ($1::uuid, $2::uuid, $3::uuid, 'viewer') on conflict do nothing`, [p1, W, M]);
      await pg.query(`insert into public.status_update_comments (update_id, workspace_id, user_id, body) select id, workspace_id, $2::uuid, 'Guestproof' from public.status_updates where project_id = $1`, [p1, M]);
      const later = async (u: string) => Object.values((await asPerson<Row>(pg, u, `select (select count(*)::int from public.email_conversations where subject = 'Guestproof') as emails, (select count(*)::int from public.project_members where project_id::text = $1) as people, (select count(*)::int from public.status_update_comments where body = 'Guestproof') as said`, [p1]))[0]);
      const team = await later(M); eq([await later(G), team[0], Number(team[1]) > 0, team[2]], [[0, 0, 0], 1, true, 1], "a guest and Max, in 0051-0060's own tables");
    }
    eq(await sees(G), none, "a guest"); const m = await sees(M); eq([m.projects, m.tasks, m.comments, m.sections, m.updates, m.bin], [1, 1, 1, 1, 1, 1], "the team"); ok(m.search > 0, "and their search");
    ok((await asPerson(pg, G, `select 1 as n from public.tasks where title in ('Client work', 'No project') and workspace_id = $1::uuid`, [W])).length >= 1, "the guest's own work is where it was");
    // the project deleted, and a new one made: the old one's things are still the CRM's
    await asPerson(pg, O, `delete from public.projects where id = $1::uuid`, [p1]); eq(await sees(G), none, "in the bin");
    await rpc(M, "crm_save_task", { p_ws: W, p_task: { title: "Guestproof again" } }); const p2 = await proj(); ok(p2 !== p1, "a new project"); eq(await sees(G), none, "and once there's a new project"); ok((await sees(M)).bin >= 1, "the team still finds it");
    await asPerson(pg, A, `update public.crm_settings set past_project_ids = '{}' where workspace_id = $1::uuid`, [W]); eq((await one(`select past_project_ids as x from public.crm_settings where workspace_id = $1::uuid`, [W])).x, [p1], "nor can an app forget it");
    await pg.query(`delete from public.projects where id = $1::uuid`, [plainP]);
  });
  await test(`${tag}: a task about records someone can't see is still the team's, in the CRM, in Kanbo and in the bin; the records aren't named to them`, async () => {
    const mk = (title: string, recordIds: string[], assigneeId: string | null = null) => rpc(A, "crm_save_task", { p_ws: W, p_task: { title, recordIds, assigneeId } });
    const [only, both, bare] = [await mk("Hid only", [hush]), await mk("Hid both", [hush, acme]), await mk("Hid none", [])], every = ["both", "none", "only"];
    const kanbo = async (u: string) => (await asPerson(pg, u, `select title from public.tasks where title like 'Hid %' and workspace_id = $1::uuid order by title`, [W])).map((x) => x.title.slice(4)), crm = async (u: string) => (await rpc(u, "crm_tasks", { p_ws: W })).filter((x: Row) => x.title.startsWith("Hid ")).map((x: Row) => [x.title.slice(4), x.record_ids.length]).sort();
    eq([await kanbo(M), await kanbo(N), await kanbo(G)], [every, every, []], "in Kanbo: Max, Nia who can read it, a guest"); eq([await crm(M), await crm(N)], [[["both", 1], ["none", 0], ["only", 0]], [["both", 2], ["none", 0], ["only", 1]]], "in the CRM, with the records each can open");
    await rpc(A, "crm_delete_task", { p_ws: W, p_id: only.id }); eq((await asPerson(pg, M, `select title from public.trash where title like 'Hid %' and workspace_id = $1::uuid`, [W])).length, 1, "in the bin");
    for (const x of [both, bare]) await rpc(M, "crm_delete_task", { p_ws: W, p_id: x.id });
  });
  if ((await one(`select to_regprocedure('public.pa_rank(uuid,text)') is not null as ok`)).ok) await test(`${tag}: a workflow's tasks go only in a project whoever published it can add to (0058): asked when it's published, and each time it runs`, async () => {
    const p = (await one(`insert into public.projects (user_id, owner_id, name, workspace_id, visibility) values ($1::uuid, $1::uuid, 'Board papers', $2::uuid, 'private') returning id::text as id`, [O, W])).id;
    const flow = (await asPerson(pg, M, `insert into public.crm_workflows (workspace_id, name, draft, created_by) values ($1::uuid, 'Papers', $2::jsonb, $3::uuid) returning id::text as id`, [W, JSON.stringify({ trigger: { type: "manual", config: {} }, first: "a", blocks: { a: { id: "a", type: "create_task", config: { title: "x", projectId: p }, next: { next: null } } } }), M]))[0].id;
    const lists = async () => (await rpc(M, "crm_projects", { p_ws: W })).some((x: Row) => x.id === p), publish = () => rpc(M, "crm_publish_workflow", { p_id: flow });
    const run = () => svc("crm_svc_save_task", { p_ws: W, p_task: { title: "Print them", projectId: p, recordIds: [acme] }, p_actor: M, p_depth: 2 }), role_ = (r: string) => pg.query(`insert into public.project_members (workspace_id, project_id, user_id, role) values ($1::uuid, $2::uuid, $3::uuid, $4) on conflict (project_id, user_id) do update set role = excluded.role`, [W, p, M, r]);
    await asPerson(pg, O, `select public.set_project_access($1::uuid, true)`, [W]);
    try {
      eq(await lists(), false, "private, and she isn't on it"); await said(publish(), "CRM_INVALID", "nor told it's there"); await said(run(), "CRM_NOT_FOUND", "nor while it runs");
      for (const r of ["viewer", "commenter"]) { await role_(r); eq(await lists(), false, `a ${r}`); await said(publish(), "CRM_FORBIDDEN", `a ${r} publishing`); ok(/can’t add tasks to that project any more/.test(await err(run())), `a ${r}'s workflow running`); }
      await role_("editor"); eq(await lists(), true, "an editor"); ok((await publish()).enabled, "an editor publishing"); const t = await run(); eq([t.project_id, t.record_ids], [p, [acme]], "an editor's workflow running");
      ok(!(await rpc(N, "crm_tasks", { p_ws: W, p_record: acme })).some((x: Row) => x.id === t.id) && (await rpc(M, "crm_tasks", { p_ws: W, p_record: acme })).some((x: Row) => x.id === t.id), "on the record for those on the project, and no one else");
      await pg.query(`delete from public.project_members where project_id = $1::uuid`, [p]); await said(run(), "CRM_NOT_FOUND", "taken off it since");
    } finally { await asPerson(pg, O, `select public.set_project_access($1::uuid, false)`, [W]); await pg.query(`delete from public.tasks where project_id = $1`, [p]); await pg.query(`delete from public.projects where id = $1::uuid`, [p]); await pg.query(`delete from public.crm_workflows where id = $1::uuid`, [flow]); }
  });
  if ((await one(`select to_regprocedure('public.pa_rank(uuid,text)') is not null as ok`)).ok) await test(`${tag}: once the CRM's project is made private (0058), its tasks are only for those on it, in the CRM's list and its search too`, async () => {
    const t = await rpc(M, "crm_save_task", { p_ws: W, p_task: { title: "Privately held", recordIds: [acme] } }), mine = `select project_id as p from public.tasks where id = $1::uuid`, p = (await one(mine, [t.id])).p;
    const sees = async (u: string) => [(await rpc(u, "crm_tasks", { p_ws: W })).some((x: Row) => x.id === t.id), (await rpc(u, "crm_tasks", { p_ws: W, p_record: acme })).some((x: Row) => x.id === t.id), (await rpc(u, "crm_search_activity", { p_ws: W, p_q: "privately held" })).length, (await asPerson(pg, u, mine, [t.id])).length];
    eq([await sees(M), await sees(O)], [[true, true, 1, 1], [true, true, 1, 1]], "while everyone may open the project");
    await pg.query(`delete from public.project_members where project_id::text = $1`, [p]); await pg.query(`update public.projects set visibility = 'private' where id::text = $1`, [p]); await asPerson(pg, O, `select public.set_project_access($1::uuid, true)`, [W]);
    try { eq([await sees(M), await sees(O)], [[false, false, 0, 0], [true, true, 1, 1]], "private: someone who isn't on it, and its owner"); await said(rpc(M, "crm_save_task", { p_ws: W, p_task: { id: t.id, done: true } }), "CRM_NOT_FOUND", "ticking it off unseen"); }
    finally { await asPerson(pg, O, `select public.set_project_access($1::uuid, false)`, [W]); await pg.query(`update public.projects set visibility = 'workspace' where id::text = $1`, [p]); }
    await rpc(M, "crm_delete_task", { p_ws: W, p_id: t.id });
  });
  await test(`${tag}: a monthly task keeps its day, its sub-tasks and its records; ticked off in Kanbo, the next one's records are carried over`, async () => {
    const t = await rpc(M, "crm_save_task", { p_ws: W, p_task: { title: "Month end", dueDate: "2031-01-31", recordIds: [acme] } });
    await pg.query(`update public.tasks set recurrence = 'monthly', start_date = '2031-01-30' where id = $1::uuid`, [t.id]);
    const sub = (title: string, parent: string, extra = "'none'", archived = "null") => one(`insert into public.tasks (user_id, title, project_id, assignee_id, workspace_id, parent_id, due_date, recurrence, archived_at, status) select $1::uuid, $2, project_id, '', workspace_id, id, due_date - 1, ${extra}, ${archived}, 'done' from public.tasks where id = $3::uuid returning id::text as id`, [M, title, parent]).then((r) => r.id as string);
    const s1 = await sub("Sub", t.id); await sub("Sub sub", s1); await sub("Sub repeats", t.id, "'weekly'"); await sub("Sub archived", t.id, "'none'", "now()");
    let cur = t.id as string; const seen: string[] = [];
    for (let i = 0; i < 4; i++) {
      await rpc(M, "crm_save_task", { p_ws: W, p_task: { id: cur, done: true } });
      const n = await one(`select id::text as id, due_date::text as d, start_date::text as s from public.tasks where title = 'Month end' and status <> 'done' and workspace_id = $1::uuid`, [W]); cur = n.id; seen.push(n.d); if (!i) eq(n.s, "2031-02-27", "its start moves with it");
      eq((await all(`select k.title, k.status, (p.due_date - k.due_date) as before from public.tasks k join public.tasks p on p.id = k.parent_id where p.id = $1::uuid or p.parent_id = $1::uuid order by k.title`, [cur])).map((x) => [x.title, x.status, x.before]), [["Sub", "todo", 1], ["Sub sub", "todo", 1]], "its sub-tasks, to do again");
      eq((await rpc(M, "crm_tasks", { p_ws: W, p_record: acme })).filter((x: Row) => x.title === "Month end").map((x: Row) => x.id), [cur], "still about the same company");
    }
    eq(seen, ["2031-02-28", "2031-03-31", "2031-04-30", "2031-05-31"], "the 31st, or the month's last day");
    await rpc(M, "crm_save_task", { p_ws: W, p_task: { id: cur, dueDate: "2031-05-15" } }); await rpc(M, "crm_save_task", { p_ws: W, p_task: { id: cur, done: true } });
    const moved = await one(`select id::text as id, due_date::text as d from public.tasks where title = 'Month end' and status <> 'done' and workspace_id = $1::uuid`, [W]); eq(moved.d, "2031-06-15", "a day somebody moved it to is the new day");
    // as Kanbo does it: the done one, and a new row it made itself
    const made = (await asPerson(pg, M, `insert into public.tasks (user_id, title, project_id, assignee_id, workspace_id, due_date, recurrence) select $1::uuid, title, project_id, assignee_id, workspace_id, '2031-07-15', recurrence from public.tasks where id = $2::uuid returning id::text as id`, [M, moved.id]))[0].id;
    const carry = (u: string, from: string, to: string) => rpc(u, "crm_carry_links", { p_ws: W, p_from: from, p_to: to });
    await said(carry(G, moved.id, made), "CRM_FORBIDDEN", "a guest"); await said(carry(M, moved.id, (await rpc(M, "crm_save_task", { p_ws: W, p_task: { title: "Another" } })).id), "CRM_INVALID", "to another task"); await said(carry(M, moved.id, NIL), "CRM_NOT_FOUND", "to nothing");
    for (let i = 0; i < 2; i++) await carry(M, moved.id, made); eq((await rpc(M, "crm_tasks", { p_ws: W, p_record: acme })).filter((x: Row) => x.id === made).map((x: Row) => x.record_ids), [[acme]], "its records follow, once");
  });
  await test(`${tag}: a comment about a list entry doesn't stop the entry, or its list, being deleted`, async () => {
    const l = await rpc(M, "crm_save_list", { p_ws: W, p_list: { name: "Talked about", objectId: objects.companies.id } }); const [e1, e2] = await rpc(M, "crm_save_entries", { p_list: l.id, p_rows: [{ recordId: acme }, { recordId: await add("companies", { name: "Second" }) }] });
    const c = (await asPerson(pg, M, `insert into public.crm_comments (workspace_id, record_id, entry_id, body) values ($1::uuid, $2::uuid, $3::uuid, 'on it'), ($1::uuid, $4::uuid, $5::uuid, 'on it') returning id`, [W, acme, e1.id, e2.record_id, e2.id])).map((x) => x.id);
    await said(asPerson(pg, M, `update public.crm_comments set entry_id = null where id = $1::uuid`, [c[0]]), "CRM_READONLY", "a person can't move it");
    await rpc(M, "crm_delete_entries", { p_list: l.id, p_ids: [e1.id] }); await rpc(M, "crm_delete_list", { p_id: l.id });
    eq((await all(`select entry_id from public.crm_comments where id = any ($1::uuid[])`, [c])).map((x) => x.entry_id), [null, null], "both comments stay on their records");
  });
  await test(`${tag}: Kanbo's admins can still delete an account that used the CRM; what they made stays`, async () => {
    const T_ = await makeUser(pg, `crm.closing.${stamp}@example.org`, "Tess"); await pg.query(`update public.profiles set approved = true where id = $1::uuid`, [T_]); await join_(W, T_, "member");
    const boss = await makeUser(pg, `crm.boss.${stamp}@example.org`, "Boss"); await pg.query(`update public.profiles set approved = true, is_admin = true where id = $1::uuid`, [boss]);
    const put = (sql: string, p: unknown[]) => asPerson(pg, T_, sql, p).then((r) => r[0].id as string);
    const made = { crm_views: await put(`insert into public.crm_views (workspace_id, object_id, name) values ($1::uuid, $2::uuid, 'Hers') returning id`, [W, objects.people.id]), crm_calls: await put(`insert into public.crm_calls (workspace_id, title, record_ids) values ($1::uuid, 'Hers', array[$2::uuid]) returning id`, [W, acme]),
      crm_notes: await put(`insert into public.crm_notes (workspace_id, record_id, title) values ($1::uuid, $2::uuid, 'Hers') returning id`, [W, acme]), crm_comments: await put(`insert into public.crm_comments (workspace_id, record_id, body) values ($1::uuid, $2::uuid, 'Hers') returning id`, [W, acme]),
      crm_files: await put(`insert into public.crm_files (workspace_id, record_id, name, path) values ($1::uuid, $2::uuid, 'Hers', $3) returning id`, [W, acme, `${W}/${acme}/88888888-8888-4888-8888-888888888888-x`]), crm_sequences: await put(`insert into public.crm_sequences (workspace_id, name) values ($1::uuid, 'Hers') returning id`, [W]), crm_dashboards: await put(`insert into public.crm_dashboards (workspace_id, name) values ($1::uuid, 'Hers') returning id`, [W]) };
    eq(await err(asPerson(pg, boss, `select public.admin_delete_user($1::uuid)`, [T_])), "ok", "deleted"); eq(await num(`select count(*) from auth.users where id = '${T_}'`), 0, "gone");
    for (const [x, i] of Object.entries(made)) eq((await one(`select created_by from public.${x} where id = $1::uuid`, [i]))?.created_by, null, x);
  });
  await test(`${tag}: a note, or a note template, has a limit, and says so`, async () => {
    const doc = JSON.stringify({ type: "doc", text: "x".repeat(1_100_000) }), fine = JSON.stringify({ type: "doc", text: "x".repeat(900_000) });
    for (const x of ["crm_notes", "crm_note_templates"]) {
      const m = await said(asPerson(pg, M, `insert into public.${x} (workspace_id, body${x === "crm_notes" ? "" : ", name"}) values ($1::uuid, $2::jsonb${x === "crm_notes" ? "" : ", 'x'"})`, [W, doc]), "CRM_LIMIT", x); eq(m, "CRM_LIMIT This note is too long.", "in words");
      const i = (await asPerson(pg, M, `insert into public.${x} (workspace_id, body${x === "crm_notes" ? "" : ", name"}) values ($1::uuid, $2::jsonb${x === "crm_notes" ? "" : ", 'x'"}) returning id`, [W, fine]))[0].id; await said(asPerson(pg, M, `update public.${x} set body = $2::jsonb where id = $1::uuid`, [i, doc]), "CRM_LIMIT", "nor made so later"); await pg.query(`delete from public.${x} where id = $1::uuid`, [i]);
    }
  });
  await test(`${tag}: two changes at once to an object or a list both hold: each looks again once it has the lock; and the file never waits long for one`, async () => {
    for (const [f, table] of [["crm_save_object(uuid,jsonb)", "crm_objects"], ["crm_save_list(uuid,jsonb,jsonb)", "crm_lists"]]) {
      const d = (await one(`select pg_get_functiondef('public.${f}'::regprocedure) as d`)).d as string; ok(new RegExp(`crm_lock\\(p_ws\\);\\s*select x\\.\\* into old from public\\.${table}`).test(d), f);
    }
    // (and what they may do is asked again too: access taken away while a save waited its turn stops that save)
    for (const f of ["crm_save_object(uuid,jsonb)", "crm_save_list(uuid,jsonb,jsonb)"]) ok(/crm_lock\(p_ws\);\s*select x\.\* into old[^\n]*\n[^\n]*CRM_NOT_FOUND[^\n]*\n[^\n]*< 3 then perform public\.crm_fail\('CRM_FORBIDDEN'/.test((await one(`select pg_get_functiondef('public.${f}'::regprocedure) as d`)).d as string), `${f} asks again`);
    for (const sql of [migrationSql(FILE), readFileSync(join(process.cwd(), "supabase", "rollback", "0062_crm_undo.sql"), "utf8")]) ok(/\nbegin;\n(--[^\n]*\n)*set local lock_timeout = '2s';/.test(sql), "gives up a lock it can't have, so sign-ins don't queue behind it");
    // Kanbo's own tables: last, all at once or not at all
    const file = migrationSql(FILE), out = readFileSync(join(process.cwd(), "supabase", "rollback", "0062_crm_undo.sql"), "utf8");
    for (const [sql, at] of [[file, file.indexOf("pg_temp.crm_once('kanbo'")], [out, out.lastIndexOf("in access exclusive mode nowait")]] as [string, number][]) {
      ok(at > 0 && !/(policy|trigger)[^;]* on public\.(tasks|projects|sections|status_updates|trash|forms|goals|kudos|approvals|%I[^;]*crm project)\b/.test(sql.slice(0, at)), "nothing holds Kanbo's tasks before that"); ok(!/create table|pg_temp\.crm_once\('(?!kanbo')/.test(sql.slice(at, sql.indexOf("\ncommit;", at))), "and little comes after");
    }
  });

  // ---------- speed ----------
  await test(`${tag}: speed where it adds up: a big company's team, options taken out, emails deleted, and Kanbo's own task list`, async () => {
    const ms = async (f: () => Promise<unknown>) => { const t0 = Date.now(); await f(); return Date.now() - t0; };
    // 3,000 people at one company, and 100 more
    const co = await add("companies", { name: "Huge" }), team = id("companies.team"), comp = id("people.company");
    await pg.query(`with p as (insert into public.crm_records (workspace_id, object_id, name, "values") select $1::uuid, $2::uuid, 'Staff', jsonb_build_object($3::text, jsonb_build_array($4::text)) from generate_series(1, 3000) returning id) update public.crm_records set "values" = "values" || jsonb_build_object($5::text, (select jsonb_agg(id) from p)) where id = $4::uuid`, [W, objects.people.id, comp, co, team]);
    await rpc(M, "crm_upsert_records", { p_ws: W, p_object: objects.people.id, p_match: null, p_mode: "create", p_rows: Array.from({ length: 5 }, () => ({ values: { [comp]: [co] } })) });
    const h = (await hist(co)).filter((x) => x.slug === "team"); eq([h.length, h.every((x) => (x.o ?? []).length === 0 && x.n.length === 1)], [5, true], "history says who came, not everyone");
    const line = await ms(() => pg.query(`select public.crm_log($1::uuid, $2::uuid, $3::uuid, null, null, $4::uuid, 'value', v, v || '["new"]'::jsonb, 'person') from (select "values" -> $4::text as v from public.crm_records where id = $3::uuid) q, generate_series(1, 10)`, [W, objects.companies.id, co, team])); ok(line < 1500, `ten lines of history about 3,000 people took ${line} ms`);
    // 300 options out at once, one in use
    await pg.query(`insert into public.crm_records (workspace_id, object_id, name) select $1::uuid, $2::uuid, 'Row' from generate_series(1, 10000)`, [W, objects.things.id]);
    const a = (await rpc(A, "crm_save_attribute", { p_ws: W, p_attribute: { objectId: objects.things.id, title: "Many", type: "select", multi: true, config: { options: Array.from({ length: 301 }, (_, i) => ({ id: `o${i}`, title: `O ${i}` })) } } }))[0]; await load();
    await pg.query(`update public.crm_records set "values" = "values" || jsonb_build_object($2::text, '["o7", "o0"]'::jsonb) where object_id = $1::uuid`, [objects.things.id, a.id]);
    let kept: Row[] = []; const took = await ms(async () => { kept = (await rpc(A, "crm_save_attribute", { p_ws: W, p_attribute: { id: a.id, config: { options: [{ id: "o0", title: "O 0" }] } } }))[0].config.options; }); eq(kept.map((o) => [o.id, !!o.archived]), [["o0", false], ["o7", true]], "the one in use is kept"); ok(took < 2500, `taking 300 options out took ${took} ms`);
    // every foreign key that a delete follows has an index to follow it by
    const bare = await all(`select c.conrelid::regclass::text || '.' || a.attname as k from pg_constraint c join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
      where c.contype = 'f' and c.conrelid::regclass::text like 'crm\\_%' and c.confrelid <> 'auth.users'::regclass and not exists (select 1 from pg_index i where i.indrelid = c.conrelid and i.indkey[0] = c.conkey[1])`); eq(bare.map((x) => x.k), [], "foreign keys without one");
    // Kanbo's lists: 20,000 tasks, 2,000 of them the CRM's, and the rule asked once
    const proj = (await one(`select tasks_project_id::text as p from public.crm_settings where workspace_id = $1::uuid`, [W])).p;
    await pg.query(`insert into public.tasks (user_id, title, project_id, assignee_id, workspace_id) select $1::uuid, 'Bulk', case when g <= 2000 then $2 else 'none' end, '', $3::uuid from generate_series(1, 20000) g`, [O, proj, W]);
    await pg.query(`insert into public.crm_task_links select id, $1::uuid from (select id from public.tasks where title = 'Bulk' and project_id = $2 and workspace_id = $3::uuid limit 1000) x`, [hush, proj, W]); await pg.exec(`analyze public.tasks; analyze public.crm_task_links; analyze public.crm_records`);
    for (const [who, u, n] of [["a guest", G, 18000], ["Max", M, 20000], ["the owner", O, 20000]] as [string, string, number][]) {
      const plan = (await asPerson<Row>(pg, u, `explain (analyze, format json) select * from public.tasks where title = 'Bulk' and workspace_id = '${W}'`))[0]["QUERY PLAN"][0]; const walk = (x: Row): Row[] => [x, ...(x.Plans ?? []).flatMap(walk)];
      ok(walk(plan.Plan).filter((x) => JSON.stringify(x).includes("crm_") || x["Node Type"] === "ProjectSet").every((x) => x["Actual Loops"] <= 1), `${who}: asked once`); ok(plan["Execution Time"] < 4000, `${who}: ${plan["Execution Time"]} ms`);
      const got = (await asPerson<{ n: number }>(pg, u, `select count(*)::int as n from public.tasks where title = 'Bulk' and workspace_id = '${W}'`))[0].n; ok(got === n || (u === G && got < n), `${who} has ${got}`);
    }
    await pg.query(`delete from public.crm_task_links where record_id = $1::uuid`, [hush]); await pg.exec(`select set_config('kanbo.trash_bypass', 'on', false)`); await pg.query(`delete from public.tasks where title = 'Bulk'`); await pg.exec(`select set_config('kanbo.trash_bypass', '', false)`);
    await pg.query(`delete from public.crm_records where object_id = $1::uuid and name in ('Row', 'Staff')`, [objects.things.id]); await rpc(A, "crm_delete_attribute", { p_id: a.id }); await load();
  });
  await test(`${tag}: twenty thousand records: read under the policy in one go, the question of access asked once`, async () => {
    const big = (await rpc(A, "crm_save_object", { p_ws: W, p_object: { singular: "Row", plural: "Rows" } })).id, at = (await one(`select id::text as id from public.crm_attributes where object_id = $1::uuid`, [big])).id;
    await pg.query(`insert into public.crm_records (workspace_id, object_id, name, "values") select $1::uuid, $2::uuid, 'Row ' || g, jsonb_build_object($3::text, 'Row ' || g) from generate_series(1, 20000) g`, [W, big, at]);
    await pg.query(`insert into public.crm_search_index select id, workspace_id, object_id, lower(name), '' from public.crm_records where object_id = $1::uuid`, [big]);
    await pg.exec(`analyze public.crm_records; analyze public.crm_search_index;`);
    const plan = (await asPerson<Row>(pg, M, `explain (analyze, format json) select * from public.crm_records where object_id = '${big}'`))[0]["QUERY PLAN"][0];
    const walk = (n: Row): Row[] => [n, ...(n.Plans ?? []).flatMap(walk)]; const nodes = walk(plan.Plan);
    ok(nodes.filter((n) => n["Parent Relationship"] === "SubPlan" || n["Parent Relationship"] === "InitPlan").every((n) => n["Actual Loops"] === 1), `the helper runs once: ${JSON.stringify(nodes.map((n) => [n["Node Type"], n["Actual Loops"]]))}`);
    ok(plan["Execution Time"] < 2000, `${plan["Execution Time"]} ms`);
    const page = (await asPerson<Row>(pg, M, `explain (analyze, format json) select * from public.crm_records where object_id = '${big}' order by id limit 1000`))[0]["QUERY PLAN"][0];
    ok(JSON.stringify(page).includes("Index Scan"), "a page comes off the index");
    const t0 = Date.now(); eq((await rpc(M, "crm_search", { p_ws: W, p_q: "row 1999" })).length > 0, true, "search"); ok(Date.now() - t0 < 1500, `search took ${Date.now() - t0} ms`);
    // the worst case for names a slip away: twenty thousand different words, most of them with nearly all its letters
    const t9 = Date.now(), near = await rpc(M, "crm_search", { p_ws: W, p_q: "rwo 1x999", p_near: true, p_objects: [big] }), t8 = Date.now(), nearer = await rpc(M, "crm_search", { p_ws: W, p_q: "rows 1x999", p_near: true, p_objects: [big] });
    eq([near.length, nearer.length, nearer[0].name], [0, 20, "Row 1999"], "names a slip away"); ok(Date.now() - t9 < 3000, `names a slip away took ${t8 - t9} and ${Date.now() - t8} ms`);
    const t1 = Date.now(); await save(M, "people", Array.from({ length: 200 }, (_, i) => ({ values: { name: `Fast ${i}`, email_addresses: [`fast${i}@acme.com`] } }))); ok(Date.now() - t1 < 15000, `200 people with emails and a company took ${Date.now() - t1} ms`);
    // the limits: 50,000 records and 200 attributes in an object
    await pg.query(`insert into public.crm_records (workspace_id, object_id, name) select $1::uuid, $2::uuid, 'More ' || g from generate_series(20001, 50000) g`, [W, big]);
    await said(rpc(A, "crm_save_records", { p_ws: W, p_object: big, p_rows: [{ values: {} }] }), "CRM_LIMIT", "record 50,001");
    const last = (await one(`select id::text as id from public.crm_records where object_id = $1::uuid limit 1`, [big])).id;
    eq((await rpc(A, "crm_save_records", { p_ws: W, p_object: big, p_rows: [{ id: last, values: { [at]: "Edited" } }] })).saved[0].name, "Edited", "what's there can still be edited");
    await pg.query(`insert into public.crm_attributes (workspace_id, object_id, slug, title, type) select $1::uuid, $2::uuid, 'x' || g, 'x' || g, 'text' from generate_series(2, 200) g`, [W, big]);
    await said(rpc(A, "crm_save_attribute", { p_ws: W, p_attribute: { objectId: big, title: "One too many", type: "text" } }), "CRM_LIMIT", "attribute 201");
    await rpc(A, "crm_delete_object", { p_id: big });
  });

  // ---------- leaving ----------
  await test(`${tag}: someone who leaves keeps nothing, their name stays on what they did; a closed account leaves the records`, async () => {
    const T_ = await makeUser(pg, `crm.temp.${stamp}@example.org`, "Tam"); await pg.query(`update public.profiles set approved = true where id = $1::uuid`, [T_]); await join_(W, T_, "member");
    const mine = await add("things", { name: "Tam's", a_user: T_ }, T_);
    ok((await asPerson(pg, T_, `select id from public.crm_records limit 1`)).length === 1, "in");
    await pg.query(`delete from public.workspace_members where user_id = $1::uuid`, [T_]);
    eq((await asPerson(pg, T_, `select id from public.crm_records limit 1`)).length, 0, "out");
    eq((await edit("things", mine, { a_text: "still editable" })).saved[0].values[id("things.a_user")], T_, "a teammate who's left may stay in a value");
    await pg.query(`delete from auth.users where id = $1::uuid`, [T_]);
    eq([(await rec(mine)).created_by, (await hist(mine))[0].actor], [null, T_], "the record stays");
  });

  await test(`${tag}: deleting a whole workspace takes its CRM with it, every row, and nobody else's`, async () => {
    const W3 = (await one(`insert into public.workspaces (name, owner_id) values ('Closing', $1::uuid) returning id::text as id`, [O])).id; await join_(W3, O, "owner"); await join_(W3, M, "member"); await rpc(O, "crm_start", { p_ws: W3 });
    const at = async (o: string, a: string) => (await one(`select a.id::text as id, a.object_id::text as o from public.crm_attributes a join public.crm_objects o on o.id = a.object_id where o.workspace_id = $1::uuid and o.slug = $2 and a.slug = $3`, [W3, o, a]));
    const cn = await at("companies", "name"), pc = await at("people", "company"), pe = await at("people", "email_addresses");
    const c = (await rpc(M, "crm_save_records", { p_ws: W3, p_object: cn.o, p_rows: [{ values: { [cn.id]: "Last" } }] })).saved[0].id, p = (await rpc(M, "crm_save_records", { p_ws: W3, p_object: pc.o, p_rows: [{ values: { [pc.id]: [c], [pe.id]: ["last@last.example"] } }] })).saved[0].id;
    const l = await rpc(M, "crm_save_list", { p_ws: W3, p_list: { name: "L", objectId: cn.o } }); await rpc(M, "crm_save_entries", { p_list: l.id, p_rows: [{ recordId: c }] });
    const n = (await asPerson(pg, M, `insert into public.crm_notes (workspace_id, record_id, title, linked_ids) values ($1::uuid, $2::uuid, 'n', array[$3::uuid]) returning id`, [W3, c, p]))[0].id;
    for (const [kind, ref] of [["record", c], ["note", n], ["list", l.id]]) await asPerson(pg, M, `insert into public.crm_favorites (workspace_id, kind, ref_id) values ($1::uuid, $2, $3::uuid)`, [W3, kind, ref]);
    await asPerson(pg, O, `insert into public.crm_comments (workspace_id, record_id, body, mentions) values ($1::uuid, $2::uuid, 'x', array[$3::uuid])`, [W3, c, M]);
    await asPerson(pg, M, `insert into public.crm_files (workspace_id, record_id, name, path) values ($1::uuid, $2::uuid, 'a', $3)`, [W3, c, `${W3}/${c}/77777777-7777-4777-8777-777777777777-a`]);
    await rpc(M, "crm_save_task", { p_ws: W3, p_task: { title: "t", recordIds: [c] } }); await rpc(M, "crm_log_activity", { p_ws: W3, p_activity: { kind: "call", title: "c", recordIds: [p] } });
    const others = await num(`select count(*) from public.crm_records where workspace_id <> $1::uuid`, [W3]);
    await pg.query(`delete from public.workspaces where id = $1::uuid`, [W3]);
    const left: string[] = [];
    for (const x of TABLES) if (await num(`select count(*) from public.${x} z where to_jsonb(z)::text like any ($1::text[])`, [[W3, c, p].map((v) => `%${v}%`)])) left.push(x);
    eq(left, [], "nothing left"); eq(await num(`select count(*) from public.crm_records`), others, "the others' records"); ok(await num(`select count(*) from public.storage_cleanup where bucket = 'crm-files' and path like $1`, [`${W3}/%`]) === 1, "its stored file is queued to be removed");
  });

  // ---------- undo ----------
  await test(`${tag}: once the CRM is switched off, and on again, its project and what's in it still aren't for guests, however often`, async () => {
    const undo = () => pg.exec(readFileSync(join(process.cwd(), "supabase", "rollback", "0062_crm_undo.sql"), "utf8"));
    const project = async (w: string) => (await one(`select tasks_project_id::text as p from public.crm_settings where workspace_id = $1::uuid`, [w])).p as string;
    const save = (title: string) => rpc(M, "crm_save_task", { p_ws: W, p_task: { title } });
    const t = await save("Chase the late payment"), p1 = await project(W);
    await pg.query(`insert into public.status_updates (user_id, workspace_id, project_id, summary, status) values ($1::uuid, $2::uuid, $3, 'Late payers', 'on_track')`, [O, W, p1]);
    await pg.query(`insert into public.comments (task_id, user_id, body) values ($1::uuid, $2::uuid, 'Late payers')`, [t.id, M]);
    const sees = async (u: string, ...ps: string[]) => Object.values((await asPerson<Row>(pg, u, `select (select count(*)::int from public.projects where id::text = any ($1::text[])) as projects, (select count(*) > 0 from public.tasks where project_id = any ($1::text[])) as tasks,
      (select count(*) > 0 from public.status_updates where summary = 'Late payers') as updates, (select count(*) > 0 from public.comments where body = 'Late payers') as comments, (select count(*) > 0 from public.tasks where title in ('Client work', 'No project')) as own`, [ps]))[0]);
    const now = async (what: string, ...ps: string[]) => { eq(await sees(G, ...ps), [0, false, false, false, true], `a guest, ${what}`); eq(await sees(M, ...ps), [ps.length, true, true, true, true], `Max, ${what}`); };
    await now("with the CRM on", p1);
    await undo(); await now("switched off", p1);
    await undo(); await now("the undo run twice", p1);
    await applyFile(pg, FILE); await now("the update run again", p1);
    await rpc(M, "crm_start", { p_ws: W }); await save("A new one"); const p2 = await project(W); ok(p2 !== p1, "a new project"); await now("on again", p1, p2);
    await undo(); await now("off again", p1, p2);
    await applyFile(pg, FILE); await rpc(M, "crm_start", { p_ws: W });
  });
  await test(`${tag}: the undo takes away everything and only that; putting it back is clean`, async () => {
    const tasks = await num(`select count(*) from public.tasks where workspace_id = $1::uuid`, [W]);
    const others = () => all(`select p.oid::regprocedure::text as f from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname not like 'crm\\_%' order by 1`).then((r) => r.length);
    const before = await others();
    await pg.exec(`delete from cron.job where jobname in ('kanbo-crm', 'kanbo-other'); select cron.schedule('kanbo-crm', '* * * * *', 'select 1'); select cron.schedule('kanbo-other', '* * * * *', 'select 1')`);
    await pg.exec(readFileSync(join(process.cwd(), "supabase", "rollback", "0062_crm_undo.sql"), "utf8"));
    eq((await all(`select jobname from cron.job where jobname in ('kanbo-crm', 'kanbo-other')`)).map((j) => j.jobname), ["kanbo-other"], "its job of every minute stops, nobody else's"); await pg.exec(`select cron.unschedule('kanbo-other')`);
    eq(await one(`select (select count(*)::int from pg_class where relnamespace = 'public'::regnamespace and relname like 'crm\\_%') as t, (select count(*)::int from pg_proc where pronamespace = 'public'::regnamespace and proname like 'crm\\_%') as f, (select count(*)::int from pg_policies where policyname like 'crm %') as p, (select count(*)::int from pg_publication_tables where tablename like 'crm\\_%') as r, (select count(*)::int from public.schema_migrations where version = '0062') as m`), { t: 0, f: 0, p: 0, r: 0, m: 0 }, "all gone");
    eq([await num(`select count(*) from public.tasks where workspace_id = $1::uuid`, [W]), await others()], [tasks, before], "the tasks and everyone else's functions stay");
    await applyFile(pg, FILE); await allTrue("VERIFY after putting it back"); eq(await rpc(M, "crm_start", { p_ws: W }), true, "and it starts afresh");
  });
}
