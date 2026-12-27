// ============================================================
// KANBO — 0062 the CRM, second half:
// what New record asks, what records are called by, opt-outs, imports and
// undoing them, duplicates, workflows' access, versions and secrets, handing
// over, forgetting a person, and the seed, against the real migrations
// (PGlite). Mode 0062b.
// ============================================================
import { applyFile, asPerson as asPersonRaw, makeUser, type Pg } from "./harness.ts";
import type { Checks } from "./projectAccess.ts";
import { stableId } from "../../functions/_shared/crm/serverDb.ts";
import { bareName } from "../../../src/crm/views/record/duplicates.ts";

type Row = Record<string, any>; // deno-lint-ignore-line no-explicit-any
const FILE = "0062_crm.sql";

export async function crmSuiteB(pg: Pg, t: Checks, label = ""): Promise<void> {
  const { test, ok } = t;
  const sorted = (x: any): any => Array.isArray(x) ? x.map(sorted) : x && typeof x === "object" && !(x instanceof Date) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, sorted(x[k])])) : x; // deno-lint-ignore-line no-explicit-any
  const eq = (a: unknown, b: unknown, what?: string) => t.eq(sorted(a), sorted(b), what);
  const tag = `${label ? `${label} ` : ""}0062b`;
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

  // ---------- the people ----------
  // O owns, A is an admin, B M N are members, G is a guest, X is somewhere else
  const stamp = `${Date.now() % 1e6}${label.replace(/\W/g, "")}`;
  const person = async (n: string) => { const id = await makeUser(pg, `crmb.${n}.${stamp}@example.org`.toLowerCase(), n); await pg.query(`update public.profiles set approved = true, suspended = false, first_name = $2, last_name = '' where id = $1::uuid`, [id, n]); return id; };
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

  const id = (path: string) => { const a = attr[path]; if (!a) throw new Error(`no attribute ${path}`); return a.id as string; };
  const vals = (slug: string, v: Row) => Object.fromEntries(Object.entries(v).map(([k, x]) => [id(`${slug}.${k}`), x]));
  const save = (who: string, slug: string, rows: Row[], source?: string) => rpc(who, "crm_save_records", { p_ws: W, p_object: objects[slug].id, p_rows: rows.map((r) => ({ ...r, values: vals(slug, r.values ?? {}) })), ...(source ? { p_source: source } : {}) });
  const detail = async (pr: Promise<unknown>): Promise<Row> => { try { await pr; return { none: true }; } catch (e) { const m = String((e as Error).message); return { message: m, code: m.split(" ")[0], ...JSON.parse((e as { detail?: string }).detail || "{}") }; } };
  const rec = (rid: string) => one(`select * from public.crm_records where id = $1::uuid`, [rid]);
  const make = async (table: string, who: string, cols: Row) => (await as(who, `insert into public.${table} (workspace_id, ${Object.keys(cols).join(", ")}) values ($1::uuid, ${Object.keys(cols).map((_, i) => `$${i + 2}`).join(", ")}) returning *`, [W, ...Object.values(cols).map((v) => v && typeof v === "object" ? JSON.stringify(v) : v)]))[0];
  const newObject = async (name: string, access?: Row) => { const o = await rpc(O, "crm_save_object", { p_ws: W, p_object: { singular: name, plural: `${name}s`, ...(access ? { access } : {}) } }); objects[o.slug] = o; attr[`${o.slug}.name`] = await one(`select * from public.crm_attributes where object_id = $1::uuid and slug = 'name'`, [o.id]) as Row; return o; };
  const newAttr = async (o: Row, p: Row, inverse?: Row) => { const got = await rpc(O, "crm_save_attribute", { p_ws: W, p_attribute: { objectId: o.id, ...p }, ...(inverse ? { p_inverse: inverse } : {}) }); attr[`${o.slug}.${got[0].slug}`] = got[0]; return got; };
  /** three calls in one: outside the team, the wrong team, nobody */
  const teamOnly = async (fn: string, args: Row) => { for (const [n, u] of [["guest", G], ["elsewhere", X]]) await said(rpc(u, fn, args), "CRM_FORBIDDEN", `${fn} as ${n}`); ok(/permission denied/.test(await err(role("anon", ...call(fn, args)))), `${fn} as anon`); };

  // ---------- the seed, and what others asked ----------
  await test(`${tag}: a new deal starts as a lead of whoever makes it`, async () => {
    const d = await rec(await add(M, "deals", { name: "Only a name" }));
    eq([d!.values[id("deals.stage")], d!.values[id("deals.owner")]], ["lead", M], "stage and owner");
  });

  await test(`${tag}: a row that fails says which attribute is to blame`, async () => {
    await add(M, "people", { name: { first: "Ann", last: "One", full: "Ann One" }, email_addresses: ["ann.one@blame.example"] });
    const up = (rows: Row[]) => rpc(M, "crm_upsert_records", { p_ws: W, p_object: objects.people.id, p_match: null, p_mode: "create", p_rows: rows.map((v) => ({ values: vals("people", v) })) });
    const got = await up([{ name: { first: "Ok", last: "", full: "Ok" } }, { email_addresses: ["not an address"] }, { email_addresses: ["ann.one@blame.example"] }]);
    eq(got.map((r: Row) => [r.outcome, r.attributeId ?? null]), [["created", null], ["failed", id("people.email_addresses")], ["failed", id("people.email_addresses")]], "rows");
  });

  await test(`${tag}: links to records you can't open: you can't take them off, and breaking one that's needed says no more than that`, async () => {
    const hidden = await newObject("Dossier", { workspace: 0, members: {} }), open = await newObject("Site"), name = attr["dossiers.name"].id;
    const [files] = await newAttr(open, { title: "Files kept", type: "record", config: { objects: [hidden.id] }, multi: true }, { objectId: hidden.id, title: "Secret place", multi: false });
    const [main, back] = await newAttr(open, { title: "Main file", type: "record", config: { objects: [hidden.id] }, multi: false }, { objectId: hidden.id, title: "Secret homes", multi: true });
    const site = (await save(O, "sites", [{ values: { name: "Depot" } }])).saved[0].id, put = (who: string, a: Row, v: unknown, o = open, rid = site) => rpc(who, "crm_save_records", { p_ws: W, p_object: o.id, p_rows: [{ id: rid, values: { [a.id]: v } }] });
    const [fox, owl] = (await rpc(O, "crm_save_records", { p_ws: W, p_object: hidden.id, p_rows: ["Operation Fox", "Operation Owl"].map((n) => ({ values: { [name]: n } })) })).saved.map((r: Row) => r.id);
    const value = async (rid: string, a: Row) => (await rec(rid))!.values[a.id] ?? null, far = files.config.inverse ?? (await one(`select config from public.crm_attributes where id = $1::uuid`, [files.id]))!.config.inverse;
    await put(O, files, [fox, owl]);
    for (const v of [[], null, ""]) { await put(M, files, v); eq([await value(site, files), await value(fox, { id: far })], [[fox, owl], [site]], `sent ${JSON.stringify(v)}: both ends stay`); }
    await put(O, files, [owl]); eq([await value(site, files), await value(fox, { id: far })], [[owl], null], "someone who can open them takes one off");
    // a list's own link does the same
    const l = await rpc(O, "crm_save_list", { p_ws: W, p_list: { name: "Sites", objectId: open.id }, p_attributes: [{ title: "About", type: "record", multi: true, config: { objects: [] } }] }), about = (await one(`select id from public.crm_attributes where list_id = $1::uuid`, [l.id]))!.id;
    const [en] = await rpc(O, "crm_save_entries", { p_list: l.id, p_rows: [{ recordId: site, values: { [about]: [fox, site] } }] });
    await rpc(M, "crm_save_entries", { p_list: l.id, p_rows: [{ id: en.id, values: { [about]: [] } }] });
    eq((await one(`select "values" -> $2 as v from public.crm_entries where id = $1::uuid`, [en.id, about]))!.v, [fox], "only the one they could see goes");
    // one that's needed at the other end
    await put(O, main, fox); await rpc(O, "crm_save_attribute", { p_ws: W, p_attribute: { id: back.id, required: true } });
    const m = await detail(put(M, main, null));
    eq(m.code, "CRM_RULE", `refused as a rule: ${JSON.stringify(m)}`);
    for (const x of ["Secret", "Fox", "Dossier", fox, back.id]) ok(!JSON.stringify(m).includes(x), `says nothing about it: ${JSON.stringify(m)}`);
    const told = await detail(put(O, main, null)); eq([told.code, told.attributeId], ["CRM_REQUIRED", back.id], "someone who can open it is told which");
  });

  await test(`${tag}: a link to what's switched off isn't asked for, by itself, by a rule or in a list, until that's switched on again`, async () => {
    const off = await newObject("Depot"), o = await newObject("Van"), on = (enabled: boolean) => rpc(O, "crm_save_object", { p_ws: W, p_object: { id: off.id, enabled } });
    const [at] = await newAttr(o, { title: "Kept at", type: "record", multi: false, required: true, config: { objects: [off.id] } }), [both] = await newAttr(o, { title: "Seen by", type: "record", config: { objects: [off.id, objects.people.id] } });
    const rule = await make("crm_rules", O, { object_id: o.id, attribute_id: at.id, must: "filled" }), van = () => detail(add(M, "vans", { name: "White van" }));
    const l = await rpc(O, "crm_save_list", { p_ws: W, p_list: { name: "On the road", objectId: o.id }, p_attributes: [{ title: "Back to", type: "record", required: true, config: { objects: [off.id] } }] });
    eq((await van()).code, "CRM_REQUIRED", "while it's on"); await rpc(O, "crm_save_attribute", { p_ws: W, p_attribute: { id: at.id, required: false } }); eq((await van()).code, "CRM_RULE", "and by the rule");
    await on(false); eq(await van(), { none: true }, "off: the rule lets it be"); await rpc(O, "crm_save_attribute", { p_ws: W, p_attribute: { id: at.id, required: true } }); const id1 = await add(M, "vans", { name: "Red van" });
    ok((await rpc(M, "crm_save_entries", { p_list: l.id, p_rows: [{ recordId: id1 }] }))[0]?.id, "into the list too");
    await rpc(O, "crm_save_attribute", { p_ws: W, p_attribute: { id: both.id, required: true } }); eq((await van()).attributeId, both.id, "one that can lead somewhere else is still needed"); await rpc(O, "crm_save_attribute", { p_ws: W, p_attribute: { id: both.id, required: false } });
    await on(true); eq([(await van()).code, (await detail(rpc(M, "crm_save_entries", { p_list: l.id, p_rows: [{ recordId: id1 }] }))).code], ["CRM_REQUIRED", "CRM_REQUIRED"], "on again");
    await pg.query(`delete from public.crm_rules where id = $1::uuid`, [rule.id]); await rpc(O, "crm_delete_list", { p_id: l.id }); await rpc(O, "crm_delete_object", { p_id: o.id }); await rpc(O, "crm_delete_object", { p_id: off.id });
  });

  await test(`${tag}: nothing waits for the workflows of someone who's left`, async () => {
    const L = await person("Una"); await join(W, L, "member");
    const w = await make("crm_workflows", L, { name: "Una's", draft: { trigger: { type: "record_created", config: { objectId: objects.companies.id } }, first: "a", blocks: { a: { id: "a", type: "delay", title: "Wait here", config: { minutes: 1 }, next: { next: null } } } } });
    await rpc(L, "crm_publish_workflow", { p_id: w.id }); const waiting = () => num(`select count(*) from public.crm_events where workflow_id = '${w.id}'`);
    await add(M, "companies", { name: "Here" }); eq(await waiting(), 1, "while she's here");
    await pg.query(`delete from public.workspace_members where workspace_id = $1::uuid and user_id = $2::uuid`, [W, L]);
    await add(M, "companies", { name: "Gone" }); eq(await waiting(), 1, "and once she isn't");
  });

  await test(`${tag}: publishing a sequence moves on the publisher's own people only: a colleague's keep the version they agreed to`, async () => {
    const settings = { timezone: "Europe/London", days: [1, 2, 3, 4, 5], from: "09:00", to: "17:00" }, step = (n: string, body: string) => ({ id: n, subject: "Hi", body, delayDays: 0, reply: false });
    const s = await make("crm_sequences", B, { name: "Two senders", steps: [step("s1", "One")], settings });
    eq((await rpc(B, "crm_publish_sequence", { p_id: s.id })).published.version, 1, "first");
    const people = [await add(B, "people", { name: { first: "P", last: "1", full: "P 1" } }), await add(B, "people", { name: { first: "P", last: "2", full: "P 2" } })];
    for (const [i, u] of [B, M].entries()) {
      const box = (await one(`insert into public.crm_mailboxes (workspace_id, user_id, address) values ($1::uuid, $2::uuid, $3) returning id`, [W, u, `${i}.${stamp}@own.example`]))!.id;
      await pg.query(`insert into public.crm_enrollments (workspace_id, sequence_id, record_id, email, user_id, mailbox_id, version) values ($1::uuid, $2::uuid, $3::uuid, $4, $5::uuid, $6::uuid, 1)`, [W, s.id, people[i], `p${i}@out.example`, u, box]);
    }
    await as(B, `update public.crm_sequences set steps = $2::jsonb where id = $1::uuid`, [s.id, JSON.stringify([step("s1", "Other words")])]);
    await rpc(B, "crm_publish_sequence", { p_id: s.id });
    eq((await all(`select user_id, version from public.crm_enrollments where sequence_id = $1::uuid order by email`, [s.id])).map((e) => [e.user_id === B, e.version]), [[true, 2], [false, 1]], "versions");
  });

  await test(`${tag}: emails moved, added, taken out or rewritten: nobody gets one twice, and nobody who's had none misses one`, async () => {
    const settings = { timezone: "Europe/London", days: [1, 2, 3, 4, 5], from: "09:00", to: "17:00" }, steps = (ids: string) => [...ids].map((x) => ({ id: x, subject: "Hi", body: `Email ${x}`, delayDays: 1, reply: false }));
    const box = (await one(`select id from public.crm_mailboxes where user_id = $1::uuid and workspace_id = $2::uuid`, [B, W]))!.id;
    /** what everyone gets in all, by how many they'd had when it changed: the server sends what they're at, unless it's in the outbox as sent */
    const after = async (was: string, now_: string): Promise<string[]> => {
      const s = await make("crm_sequences", B, { name: `${was} to ${now_}`, steps: steps(was), settings }); await rpc(B, "crm_publish_sequence", { p_id: s.id });
      for (let n = 0; n <= was.length; n++) await pg.query(`insert into public.crm_enrollments (workspace_id, sequence_id, record_id, email, user_id, mailbox_id, version, step, status, next_at) values ($1::uuid, $2::uuid, $3::uuid, $4, $5::uuid, $6::uuid, 1, $7, 'active', now())`,
        [W, s.id, await add(B, "people", { name: { first: "S", last: String(n), full: `S ${n}` } }), `s${n}@out.example`, B, box, n]);
      const at = async () => await all(`select id::text as id, step from public.crm_enrollments where sequence_id = $1::uuid order by email`, [s.id]);
      // (their outbox rows have the id the server gives them, so the two have to agree on it)
      for (const e of await at()) for (const x of was.slice(0, e.step)) await pg.query(`insert into public.crm_outbox (id, workspace_id, user_id, mailbox_id, kind, enrollment_id, status, sent_at) values ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'sequence', $5::uuid, 'sent', now())`, [await stableId("sequence-step", e.id, x), W, B, box, e.id]);
      await as(B, `update public.crm_sequences set steps = $2::jsonb where id = $1::uuid`, [s.id, JSON.stringify(steps(now_))]); await rpc(B, "crm_publish_sequence", { p_id: s.id });
      return (await at()).map((e, n) => was.slice(0, n) + [...now_.slice(e.step)].filter((x) => !was.slice(0, n).includes(x)).join(""));
    };
    for (const [was, now_, got] of [["abcd", "bacd", ["bacd", "abcd", "abcd", "abcd", "abcd"]], ["abc", "cab", ["cab", "acb", "abc", "abc"]], ["abc", "acb", ["acb", "acb", "abc", "abc"]], ["abc", "xy", ["xy", "ay", "ab", "abc"]], ["abc", "axbc", ["axbc", "abc", "abc", "abc"]], ["abc", "ac", ["ac", "ac", "abc", "abc"]], ["ab", "abc", ["abc", "abc", "abc"]]] as [string, string, string[]][]) {
      const g = await after(was, now_);
      eq(g[0], now_, `${was} to ${now_}: someone who's had none gets them all`);
      for (const [n, x] of g.entries()) {
        eq(new Set(x).size, x.length, `${was} to ${now_}: none twice after ${n}: ${x}`);
        if (n < was.length) eq([...was].filter((y) => now_.includes(y) && !x.includes(y)), [], `${was} to ${now_}: none missed after ${n}: ${x}`);
      }
      eq(g, got, `${was} to ${now_}`);
    }
    // the same email there twice could only ever go once
    const s = await make("crm_sequences", B, { name: "Twice", steps: steps("aba"), settings }); await said(rpc(B, "crm_publish_sequence", { p_id: s.id }), "CRM_INVALID", "one email twice");
  });

  // ---------- 53, 54: workflows ----------
  const graph = (config: Row = {}, block: Row = {}) => ({ trigger: { type: "manual", config }, first: "a", blocks: { a: { id: "a", type: "delay", title: "Wait here", config: { minutes: 1, ...block }, next: { next: null } } } });
  await test(`${tag}: what a workflow reaches has to be chosen: no working out an object, list, attribute, mailbox or sequence, nor writing one another way`, async () => {
    const w = await make("crm_workflows", B, { name: "Ids", draft: graph() });
    const draft = async (g: Row) => { await as(B, `update public.crm_workflows set draft = $2::jsonb where id = $1::uuid`, [w.id, JSON.stringify(g)]); return rpc(B, "crm_publish_workflow", { p_id: w.id }); };
    const project = (await one(`insert into public.projects (user_id, owner_id, name, workspace_id) values ($1::uuid, $1::uuid, 'For tasks', $2::uuid) returning id::text as id`, [B, W]))!.id as string;
    for (const k of ["objectId", "listId", "attributeId", "matchId", "mailboxId", "sequenceId", "projectId"]) {
      for (const v of ["{{trigger.body.x}}", objects.people.id.replace(/-/g, ""), `{${objects.people.id}}`, 7, [objects.people.id]]) {
        await said(draft(graph({}, { [k]: v })), "CRM_INVALID", `${k} in a step: ${JSON.stringify(v)}`);
        await said(draft(graph({ [k]: v })), "CRM_INVALID", `${k} in what starts it: ${JSON.stringify(v)}`);
      }
      for (const v of [null, "", k === "projectId" ? project : objects.people.id]) ok((await draft(graph({}, { [k]: v }))).enabled, `${k}: ${v} is fine`);
    }
    await said(draft(graph({}, { projectId: objects.people.id })), "CRM_INVALID", "a project there isn't");
    await pg.query(`update public.projects set archived_at = now() where id = $1::uuid`, [project]); await said(draft(graph({}, { projectId: project })), "CRM_INVALID", "one that's been archived since");
    ok((await draft(graph({}, { matchId: "$record_id" }))).enabled, "an upsert may match on the record's own id");
  });

  await test(`${tag}: a workflow's access: 1 sees it, 2 changes and publishes it, 3 shares it; without any it isn't there`, async () => {
    const w = await make("crm_workflows", B, { name: "Shared out", draft: graph() });
    await as(B, `update public.crm_workflows set access = $2::jsonb where id = $1::uuid`, [w.id, JSON.stringify({ workspace: 0, members: { [B]: 3, [M]: 1 } })]);
    await said(rpc(N, "crm_publish_workflow", { p_id: w.id }), "CRM_NOT_FOUND", "no access");
    await said(rpc(M, "crm_publish_workflow", { p_id: w.id }), "CRM_FORBIDDEN", "read only");
    await said(rpc(N, "crm_restore_version", { p_id: w.id, p_version: 1 }), "CRM_NOT_FOUND", "no access, versions");
    await said(rpc(M, "crm_restore_version", { p_id: w.id, p_version: 1 }), "CRM_FORBIDDEN", "read only, versions");
    ok((await rpc(A, "crm_publish_workflow", { p_id: w.id })).enabled, "an admin can");
    ok(/^CRM_NOT_FOUND/.test(await err(as(N, `insert into public.crm_favorites (workspace_id, kind, ref_id) values ($1::uuid, 'workflow', $2::uuid)`, [W, w.id]))), "nor a favourite of what you can't see");
    eq((await as(N, `select version from public.crm_workflow_versions where workflow_id = $1::uuid`, [w.id])).length, 0, "nor its versions");
    eq((await as(M, `select version from public.crm_workflow_versions where workflow_id = $1::uuid`, [w.id])).length, 1, "who can read it reads them");
  });

  await test(`${tag}: every version published is kept, the last hundred; one can go back in the draft, and nothing live changes`, async () => {
    const w = await make("crm_workflows", B, { name: "Versions", draft: graph({}, { minutes: 1 }) });
    await rpc(B, "crm_publish_workflow", { p_id: w.id });
    await as(M, `update public.crm_workflows set draft = $2::jsonb where id = $1::uuid`, [w.id, JSON.stringify(graph({}, { minutes: 2 }))]);
    await rpc(M, "crm_publish_workflow", { p_id: w.id });
    eq((await as(N, `select version, published_by, graph #>> '{blocks,a,config,minutes}' as m from public.crm_workflow_versions where workflow_id = $1::uuid order by version`, [w.id])).map((v) => [v.version, v.published_by, v.m]), [[1, B, "1"], [2, M, "2"]], "both");
    const back = await rpc(N, "crm_restore_version", { p_id: w.id, p_version: 1 });
    eq([back.draft.blocks.a.config.minutes, back.published.blocks.a.config.minutes, back.version], [1, 2, 2], "draft, live, version");
    await said(rpc(N, "crm_restore_version", { p_id: w.id, p_version: 9 }), "CRM_NOT_FOUND", "one that never was");
    await pg.query(`update public.crm_workflows set version = 100 where id = $1::uuid`, [w.id]);
    await rpc(B, "crm_publish_workflow", { p_id: w.id });
    eq((await all(`select version from public.crm_workflow_versions where workflow_id = $1::uuid order by version`, [w.id])).map((v) => v.version), [2, 101], "the 101st takes the first away");
    ok(/permission denied/.test(await err(as(O, `delete from public.crm_workflow_versions`))), "nobody edits them");
  });

  await test(`${tag}: what a webhook sent isn't kept long once its run is over, unless the run failed and may be carried on`, async () => {
    const w = await make("crm_workflows", B, { name: "Bodies", draft: graph() }); await rpc(B, "crm_publish_workflow", { p_id: w.id });
    const kept = async (status: string, size: number) => {
      const text = Array.from({ length: size / 8 }, () => Math.random().toString(16).slice(2, 10).padEnd(8, "0")).join("");
      const r = (await one(`insert into public.crm_workflow_runs (workspace_id, workflow_id, version, trigger, status) values ($1::uuid, $2::uuid, 1, $3::jsonb, 'running') returning id`, [W, w.id, JSON.stringify({ body: { text } })]))!.id;
      await pg.query(`update public.crm_workflow_runs set status = $2 where id = $1::uuid`, [r, status]); return (await one(`select trigger -> 'body' -> 'text' is not null as x from public.crm_workflow_runs where id = $1::uuid`, [r]))!.x;
    };
    eq([await kept("done", 1000), await kept("done", 16000), await kept("failed", 16000), await kept("failed", 64000)], [true, false, true, false], "small, long, failed, failed and far too long");
  });

  await test(`${tag}: a header's value typed into a step isn't in any version kept, nor in one put back`, async () => {
    const w = await make("crm_workflows", B, { name: "Keys", draft: { trigger: { type: "manual", config: {} }, first: "a", blocks: { a: { id: "a", type: "http_request", title: "Ask", config: { url: "https://api.example.com/x", method: "GET", headers: [{ key: "Authorization", value: "Bearer s3cret" }] }, next: { next: null } } } } });
    await rpc(B, "crm_publish_workflow", { p_id: w.id }); const back = await rpc(M, "crm_restore_version", { p_id: w.id, p_version: 1 });
    ok(!JSON.stringify([back, await all(`select * from public.crm_workflow_versions where workflow_id = $1::uuid`, [w.id])]).includes("s3cret"), "nowhere anybody reads");
    ok((await rpc(M, "crm_publish_workflow", { p_id: w.id })).enabled, "and it still publishes: the value was kept for that address");
  });

  // ---------- 21, 35, 48: forms, views, names ----------
  await test(`${tag}: what New record asks: this object's own live, writable attributes, once each; a required one shows; one that goes leaves the form`, async () => {
    const o = await newObject("Venue"), [size] = await newAttr(o, { title: "Size", type: "number" }), [town] = await newAttr(o, { title: "Town", type: "text", required: true }), [old] = await newAttr(o, { title: "Old", type: "text" });
    const [sum] = await newAttr(o, { title: "Twice", type: "formula", config: { expr: "1 + 1", output: "number" } });
    await rpc(O, "crm_save_attribute", { p_ws: W, p_attribute: { id: old.id, archived: true } });
    const form = (attrs: unknown) => rpc(O, "crm_save_object", { p_ws: W, p_object: { id: o.id, form: attrs === null ? null : { attrs } } });
    eq((await form([{ id: size.id, hidden: true, junk: 1 }, { id: town.id, hidden: true }, { id: size.id }, { id: old.id }, { id: sum.id }, { id: id("people.name") }, { id: "x" }])).form, { attrs: [{ id: size.id, hidden: true }, { id: town.id }] }, "kept");
    await said(form(Array.from({ length: 201 }, () => ({ id: size.id }))), "CRM_LIMIT", "200 at most"); eq((await form(Array.from({ length: 200 }, (_, i) => ({ id: i ? size.id : town.id })))).form.attrs.length, 2, "as many as there can be"); await form([{ id: size.id, hidden: true }, { id: town.id }]); await said(form("x"), "CRM_INVALID", "not a form");
    await rpc(O, "crm_save_object", { p_ws: W, p_object: { id: o.id, color: "red" } });
    eq((await one(`select form from public.crm_objects where id = $1::uuid`, [o.id]))!.form.attrs.length, 2, "another change leaves it");
    await rpc(O, "crm_delete_attribute", { p_id: size.id });
    eq((await one(`select form from public.crm_objects where id = $1::uuid`, [o.id]))!.form, { attrs: [{ id: town.id }] }, "a deleted attribute");
    eq((await form(null)).form, null, "back to usual");
    await said(rpc(M, "crm_save_object", { p_ws: W, p_object: { id: o.id, form: null } }), "CRM_FORBIDDEN", "not without full access");
    // a list's, and a copy of it
    const l = await rpc(O, "crm_save_list", { p_ws: W, p_list: { name: "Shortlist", objectId: o.id }, p_attributes: [{ title: "Fee", type: "number" }] }), fee = (await one(`select id from public.crm_attributes where list_id = $1::uuid`, [l.id]))!.id;
    eq((await rpc(O, "crm_save_list", { p_ws: W, p_list: { id: l.id, form: { attrs: [{ id: town.id }, { id: fee }] } } })).form, { attrs: [{ id: fee }] }, "a list asks only its own");
    const copy = await rpc(O, "crm_duplicate_list", { p_id: l.id, p_name: "Copy" }), theirs = (await one(`select id from public.crm_attributes where list_id = $1::uuid`, [copy.id]))!.id;
    eq(copy.form, { attrs: [{ id: theirs }] }, "a copy asks its own");
  });

  await test(`${tag}: a view keeps what a screen puts in it: labels, empty details, folded columns`, async () => {
    const config = { columns: [], sorts: [], filter: null, groupBy: null, labels: true, hideEmpty: true, density: "compact", collapsed: ["lead", "won"], formats: { a: { style: "short" } } };
    const v = await make("crm_views", B, { object_id: objects.deals.id, name: "Kept", kind: "board", config });
    eq((await as(B, `select config from public.crm_views where id = $1::uuid`, [v.id]))[0].config, config, "all of it");
  });

  await test(`${tag}: what your own records are called by: chosen, changed, renamed together, quietly; the usual when it's empty or gone`, async () => {
    const o = await newObject("Asset"), [code] = await newAttr(o, { title: "Code", type: "text" }), [kind] = await newAttr(o, { title: "Kind", type: "select", config: { options: [{ title: "Van" }, { title: "Lorry" }] } });
    const [many] = await newAttr(o, { title: "Mails", type: "email", multi: true }), [link] = await newAttr(o, { title: "Photo", type: "url" }), [num_] = await newAttr(o, { title: "Number", type: "number" });
    const van = kind.config.options[0].id, set = (p: Row, who = O) => rpc(who, "crm_save_object", { p_ws: W, p_object: { id: o.id, ...p } });
    const rows = (await save(M, "assets", [{ values: { name: "First", code: "AÉ-1", kind: van } }, { values: { name: "Second" } }])).saved.map((r: Row) => r.id);
    const names = async () => (await all(`select r.name, s.name as folded from public.crm_records r join public.crm_search_index s on s.record_id = r.id where r.object_id = $1::uuid order by r.id = $2::uuid desc`, [o.id, rows[0]])).map((r) => [r.name, r.folded]);
    const lines = await num(`select count(*) from public.crm_changes where object_id = '${o.id}'`);
    eq((await set({ nameAttribute: code.id })).name_attribute, code.id, "chosen");
    eq(await names(), [["AÉ-1", "ae-1"], ["Second", "second"]], "renamed, and found by it; one without keeps its Name");
    eq(await num(`select count(*) from public.crm_changes where object_id = '${o.id}'`), lines, "nothing in the history");
    await save(M, "assets", [{ id: rows[1], values: { code: "B-2" } }]); eq((await rec(rows[1]))!.name, "B-2", "an edit follows it");
    await set({ nameAttribute: kind.id }); eq((await rec(rows[0]))!.name, "Van", "a select says its option");
    await rpc(O, "crm_save_attribute", { p_ws: W, p_attribute: { id: kind.id, config: { options: [{ ...kind.config.options[0], title: "Small van" }, kind.config.options[1]] } } });
    eq((await rec(rows[0]))!.name, "Small van", "renaming the option renames them");
    for (const [a, what] of [[many, "several values"], [num_, "a number"], [link, "a link"], [{ id: id("people.job_title") }, "another object's"], [{ id: "x" }, "nothing at all"]] as [Row, string][]) await said(set({ nameAttribute: a.id }), "CRM_INVALID", what);
    await said(rpc(O, "crm_save_object", { p_ws: W, p_object: { id: objects.people.id, nameAttribute: id("people.job_title") } }), "CRM_INVALID", "people keep their names");
    await said(set({ nameAttribute: code.id }, M), "CRM_FORBIDDEN", "not without full access");
    await rpc(O, "crm_delete_attribute", { p_id: kind.id });
    eq([(await one(`select name_attribute from public.crm_objects where id = $1::uuid`, [o.id]))!.name_attribute, (await rec(rows[0]))!.name], [null, "First"], "deleted: back to the Name");
    await set({ nameAttribute: code.id }); await rpc(O, "crm_save_attribute", { p_ws: W, p_attribute: { id: code.id, archived: true } });
    eq((await rec(rows[0]))!.name, "First", "archived too");
    // the picture
    eq((await set({ pictureAttribute: link.id })).picture_attribute, link.id, "a picture"); await said(set({ pictureAttribute: num_.id }), "CRM_INVALID", "not a number");
    await rpc(O, "crm_delete_attribute", { p_id: link.id });
    eq((await one(`select picture_attribute from public.crm_objects where id = $1::uuid`, [o.id]))!.picture_attribute, null, "goes with its attribute");
  });

  // ---------- 41, 42: imports ----------
  const imports = (who: string, p: Row) => rpc(who, "crm_save_import", { p_ws: W, p_import: p });
  const undo = (who: string, i: string) => rpc(who, "crm_undo_import", { p_ws: W, p_id: i });
  await test(`${tag}: an import is its own person's: drafts for them alone, the rest for admins too; it only moves on`, async () => {
    await teamOnly("crm_save_import", { p_ws: W, p_import: { name: "x" } }); await teamOnly("crm_delete_import", { p_ws: W, p_id: uid() }); await teamOnly("crm_undo_import", { p_ws: W, p_id: uid() });
    await teamOnly("crm_import_activity", { p_ws: W, p_import: uid(), p_kind: "notes", p_rows: [] });
    const i = await imports(B, { kind: "records", name: " People  from Attio ", objectId: objects.people.id, plan: { columns: [1] }, counts: { rows: 3, junk: 1, created: "x" } });
    eq([i.name, i.status, i.counts, i.plan, i.created_by], ["People from Attio", "draft", { rows: 3 }, { columns: [1] }, B], "a draft");
    eq([(await as(A, `select id from public.crm_imports where id = $1::uuid`, [i.id])).length, (await as(B, `select id from public.crm_imports where id = $1::uuid`, [i.id])).length], [0, 1], "a draft is only yours");
    await said(imports(A, { id: i.id, name: "Mine" }), "CRM_NOT_FOUND", "an admin on someone's draft"); await said(imports(M, { id: i.id, name: "Mine" }), "CRM_NOT_FOUND", "a colleague");
    await imports(B, { id: i.id, status: "running" }); await said(imports(B, { id: i.id, status: "draft" }), "CRM_INVALID", "not back");
    await said(imports(A, { id: i.id, name: "Mine" }), "CRM_FORBIDDEN", "an admin sees it now, but it isn't theirs"); await said(imports(M, { id: i.id }), "CRM_NOT_FOUND", "a colleague still doesn't");
    ok((await imports(B, { id: i.id, status: "done" })).finished_at, "finished");
    await said(rpc(B, "crm_delete_import", { p_ws: W, p_id: i.id }), "CRM_INVALID", "only a draft is deleted");
    const d = await imports(B, { name: "Oops" }); await said(rpc(M, "crm_delete_import", { p_ws: W, p_id: d.id }), "CRM_NOT_FOUND", "someone else's"); await rpc(B, "crm_delete_import", { p_ws: W, p_id: d.id });
    await said(imports(B, { name: "x", objectId: (await one(`select id from public.crm_objects where workspace_id = $1::uuid limit 1`, [W2]))!.id }), "CRM_NOT_FOUND", "another workspace's object");
    await said(imports(B, { name: "x", plan: { a: "é".repeat(300000).split("").map((c, n) => c + (n % 97)).join("") } }), "CRM_LIMIT", "a plan with the file in it");
    ok(/permission denied/.test(await err(as(O, `update public.crm_imports set status = 'draft'`))), "only through the functions");
  });

  await test(`${tag}: undoing an import: what it made and nobody touched goes; what someone touched, or it only updated, stays`, async () => {
    const mine = await add(B, "companies", { name: "Here before", domains: ["before.example"] });
    const i = await imports(B, { kind: "records", name: "Companies", objectId: objects.companies.id, status: "running" });
    const up = (who: string, imp: string | null, rows: Row[], object = "companies", match = "domains") => rpc(who, "crm_upsert_records", { p_ws: W, p_object: objects[object].id, p_match: id(`${object}.${match}`), p_mode: "both", p_rows: rows.map((v) => ({ values: vals(object, v) })), p_import: imp });
    await said(up(M, i.id, [{ name: "x" }]), "CRM_NOT_FOUND", "into someone else's import");
    const made = (await up(B, i.id, [{ name: "Plain", domains: ["plain.example"] }, { name: "Edited", domains: ["edited.example"] }, { name: "Noted", domains: ["noted.example"] }, { name: "Before, renamed", domains: ["before.example"] }, { name: "Commented", domains: ["comm.example"] }, { name: "Gone already", domains: ["gone.example"] }, { name: "Tasked", domains: ["task.example"] }])).map((r: Row) => r.id);
    eq((await all(`select ref_id from public.crm_import_items where import_id = $1::uuid`, [i.id])).length, 6, "only what it made is written down");
    await said(undo(M, i.id), "CRM_NOT_FOUND", "not a colleague");
    await imports(B, { id: i.id, status: "done" });
    await said(up(B, i.id, [{ name: "Late" }]), "CRM_INVALID", "nothing more goes in once it's over");
    await save(M, "companies", [{ id: made[1], values: { name: "Edited by hand" } }]);
    await as(M, `insert into public.crm_notes (workspace_id, record_id, text) values ($1::uuid, $2::uuid, 'Rang them')`, [W, made[2]]);
    await as(M, `insert into public.crm_comments (workspace_id, record_id, body) values ($1::uuid, $2::uuid, 'Hm')`, [W, made[4]]);
    await rpc(M, "crm_delete_records", { p_ws: W, p_ids: [made[5]] }); await rpc(M, "crm_save_task", { p_ws: W, p_task: { title: "Ring", recordIds: [made[6]] } });
    // a later import that updates one of them is somebody's change too
    const later = await imports(M, { kind: "records", name: "Later", status: "running" }); void later;
    eq(await undo(A, i.id), { removed: 1, kept: 4, left: 0 }, "an admin undoes it");
    eq([!!(await rec(made[0])), ...await Promise.all([1, 2, 4, 6].map(async (n) => !!(await rec(made[n]))))], [false, true, true, true, true], "which went");
    eq((await rec(mine))!.name, "Before, renamed", "what it updated stays updated");
    eq([(await one(`select status, undone_at is not null as at from public.crm_imports where id = $1::uuid`, [i.id])), await undo(B, i.id)], [{ status: "undone", at: true }, { removed: 0, kept: 4, left: 0 }], "undone, and again does nothing");
    await said(imports(B, { id: i.id, name: "again" }), "CRM_INVALID", "it doesn't start again");
  });

  await test(`${tag}: ... a company made for a new person's address goes too; one another import changed stays; over 90 days it's too late; big ones go 500 at a time`, async () => {
    const i = await imports(B, { kind: "records", name: "People", status: "running" });
    const got = await rpc(B, "crm_upsert_records", { p_ws: W, p_object: objects.people.id, p_match: null, p_mode: "create", p_rows: [{ values: vals("people", { name: { first: "Una", last: "New", full: "Una New" }, email_addresses: [`una@brandnew${stamp}.example`] }) }, { values: vals("people", { name: { first: "Two", last: "Tone", full: "Two Tone" }, email_addresses: [`two@brandnew${stamp}.example`] }) }], p_import: i.id });
    eq(await num(`select count(*) from public.crm_import_items where import_id = '${i.id}'`), 3, "two people and their company");
    await imports(B, { id: i.id, status: "done" });
    const again = await imports(M, { kind: "records", name: "Again", status: "running" });
    await rpc(M, "crm_upsert_records", { p_ws: W, p_object: objects.people.id, p_match: id("people.email_addresses"), p_mode: "update", p_rows: [{ values: vals("people", { email_addresses: [`una@brandnew${stamp}.example`], job_title: "Boss" }) }], p_import: again.id });
    eq(await undo(B, i.id), { removed: 2, kept: 1, left: 0 }, "the one updated since stays"); ok(await rec(got[0].id), "Una");
    const old = await imports(B, { kind: "records", name: "Old", status: "done" }); await pg.query(`update public.crm_imports set finished_at = now() - interval '91 days' where id = $1::uuid`, [old.id]);
    await said(undo(B, old.id), "CRM_INVALID", "91 days on");
    const big = await imports(B, { kind: "records", name: "Big", status: "running" });
    for (let n = 0; n < 4; n++) await rpc(B, "crm_upsert_records", { p_ws: W, p_object: objects.companies.id, p_match: null, p_mode: "create", p_rows: Array.from({ length: 150 }, (_, k) => ({ values: vals("companies", { name: `Bulk ${n}-${k}` }) })), p_import: big.id });
    eq([await undo(B, big.id), await undo(B, big.id)], [{ removed: 500, kept: 0, left: 100 }, { removed: 100, kept: 0, left: 0 }], "in two goes, though it never finished");
  });

  await test(`${tag}: before an import is undone: how much would go and stay, what else is linked to it and which emails go with it, all counted and nothing changed`, async () => {
    const look = (who: string, i: string) => rpc(who, "crm_undo_import", { p_ws: W, p_id: i, p_look: true }), tell = (r: Row) => ({ ...r, linked: Object.fromEntries(r.linked.map((x: Row) => [x.object_id, x.count])) });
    const co = await add(B, "companies", { name: "Here all along" }), box = await newObject("Locker", { workspace: 0, members: { [M]: 2 } });
    // one-way links to people, who don't hear of them: a deal's, a list's, and one of an object Bob can't open
    await newAttr(objects.deals, { title: "Met by", type: "record", multi: true, config: { objects: [objects.people.id] } }); await newAttr(box, { title: "Key with", type: "record", config: { objects: [objects.people.id] } });
    const l = await rpc(O, "crm_save_list", { p_ws: W, p_list: { name: "Visits", objectId: objects.companies.id }, p_attributes: [{ title: "Shown round by", type: "record", config: { objects: [objects.people.id] } }] }), by = (await one(`select id from public.crm_attributes where list_id = $1::uuid`, [l.id]))!.id;
    const i = await imports(B, { kind: "records", name: "Look first", objectId: objects.people.id, status: "running" }), called = (first: string) => ({ name: { first, last: "Look", full: `${first} Look` } });
    const [goes, noted, too] = (await rpc(B, "crm_upsert_records", { p_ws: W, p_object: objects.people.id, p_match: null, p_mode: "create", p_rows: [{ ...called("Goes"), company: [co] }, { ...called("Noted"), company: [co] }, called("Too")].map((v) => ({ values: vals("people", v) })), p_import: i.id })).map((r: Row) => r.id);
    eq((await look(B, i.id)).removed, 3, "one still running"); eq((await one(`select status from public.crm_imports where id = $1::uuid`, [i.id]))!.status, "running", "and it still is");
    await imports(B, { id: i.id, status: "done" });
    await as(M, `insert into public.crm_notes (workspace_id, record_id, text) values ($1::uuid, $2::uuid, 'Rang them')`, [W, noted]);
    const deals = [await add(M, "deals", { name: "One", met_by: [goes] }), await add(M, "deals", { name: "Two", met_by: [noted, goes] }), await add(M, "deals", { name: "Three", met_by: [noted] })], key = await add(M, "lockers", { name: "Nine", key_with: [too] });
    const entry = (await rpc(M, "crm_save_entries", { p_list: l.id, p_rows: [{ recordId: co, values: { [by]: [goes] } }] }))[0].id;
    const mail: string[] = [];
    for (const to of [[goes], [goes, co], [goes, too]]) { mail.push((await one(`insert into public.crm_interactions (workspace_id, kind, at, title, user_id, participants, external_id) values ($1::uuid, 'email', now(), 'Hi', $2::uuid, '[]', $3) returning id::text as id`, [W, M, `look-${mail.length}-${stamp}`]))!.id); for (const r of to) await pg.query(`insert into public.crm_interaction_records (interaction_id, record_id) values ($1::uuid, $2::uuid)`, [mail.at(-1), r]); }
    const state = async () => [await one(`select status, finished_at from public.crm_imports where id = $1::uuid`, [i.id]), await all(`select ref_id, kept from public.crm_import_items where import_id = $1::uuid order by 1`, [i.id]), await num(`select count(*) from public.crm_changes where workspace_id = '${W}'`)], before = await state();
    eq(tell(await look(B, i.id)), { removed: 2, kept: 1, linked: { [objects.deals.id]: 2, [objects.companies.id]: 1 }, entries: 1, activity: 2 }, "what Bob is told: nothing of the lockers");
    eq(tell(await look(A, i.id)).linked, { [objects.deals.id]: 2, [objects.companies.id]: 1, [box.id]: 1 }, "an admin hears of those too");
    eq(await state(), before, "looking changes nothing");
    await said(look(M, i.id), "CRM_NOT_FOUND", "a colleague"); await teamOnly("crm_undo_import", { p_ws: W, p_id: i.id, p_look: true });
    await said(look(B, (await imports(B, { name: "Not yet" })).id), "CRM_INVALID", "a draft");
    // and that's what happens
    eq(await undo(B, i.id), { removed: 2, kept: 1, left: 0 }, "undone");
    const at = async (rid: string, a: string) => (await rec(rid))!.values[id(a)] ?? null;
    eq([await at(deals[0], "deals.met_by"), await at(deals[1], "deals.met_by"), await at(deals[2], "deals.met_by"), await at(co, "companies.team"), await at(key, "lockers.key_with"), (await one(`select "values" from public.crm_entries where id = $1::uuid`, [entry]))!.values], [null, [noted], [noted], [noted], null, {}], "they stay, without the link");
    eq((await all(`select id::text as id from public.crm_interactions where id = any ($1::uuid[])`, [mail])).map((x) => x.id), [mail[1]], "the email with somebody else in it stays");
    eq((({ removed, kept }) => [removed, kept])(await look(B, i.id)), [0, 1], "asked again afterwards");
    const n = await imports(B, { kind: "notes", name: "Notes" }); await rpc(B, "crm_import_activity", { p_ws: W, p_import: n.id, p_kind: "notes", p_rows: [{ recordId: co, title: "Old", text: "x" }] });
    eq(await look(B, n.id), { removed: 1, kept: 0, linked: [], entries: 0, activity: 0 }, "notes");
  });

  await test(`${tag}: notes and tasks from another CRM: their dates and authors, on records you can change, and nobody's told`, async () => {
    const r = await add(B, "companies", { name: "Moved" }), hush = await newObject("Vault", { workspace: 0, members: { [M]: 1 } });
    const shut = (await rpc(O, "crm_save_records", { p_ws: W, p_object: hush.id, p_rows: [{ values: { [attr["vaults.name"].id]: "Shut" } }] })).saved[0].id;
    const wf = await make("crm_workflows", O, { name: "On a note", draft: { trigger: { type: "note_created", config: {} }, first: "a", blocks: graph().blocks } }); await rpc(O, "crm_publish_workflow", { p_id: wf.id });
    const wt = await make("crm_workflows", O, { name: "On a task", draft: { trigger: { type: "task_created", config: {} }, first: "a", blocks: graph().blocks } }); await rpc(O, "crm_publish_workflow", { p_id: wt.id });
    const quiet = async () => [await num(`select count(*) from public.crm_events where workspace_id = '${W}'`), await num(`select count(*) from public.crm_notices where workspace_id = '${W}'`), await num(`select count(*) from public.activity where user_id in ('${M}', '${N}', '${B}', '${O}')`)];
    const before = await quiet();
    const inn = await imports(A, { kind: "notes", name: "Notes" }), go = (who: string, i: Row, rows: Row[]) => rpc(who, "crm_import_activity", { p_ws: W, p_import: i.id, p_kind: i.kind, p_rows: rows });
    const at = "2023-04-05T09:30:00Z", tomorrow = new Date(Date.now() + 864e5).toISOString();
    const notes = await go(A, inn, [{ recordId: r, title: "Call", text: "They said yes", at, authorId: M }, { recordId: r, title: "", text: "" }, { recordId: r, title: "x", text: "", at: tomorrow }, { recordId: uid(), title: "x", text: "" }, { recordId: r, title: "x", text: "y", authorId: X }, { recordId: r, title: "x", text: "y", at: "last week" }]);
    eq(notes.map((n: Row) => n.outcome), ["created", "failed", "failed", "failed", "failed", "failed"], "notes, row by row");
    const n = await one(`select * from public.crm_notes where id = $1::uuid`, [notes[0].id]);
    eq([n!.created_by, new Date(n!.created_at).toISOString(), new Date(n!.updated_at).toISOString(), n!.text, (await one(`select status from public.crm_imports where id = $1::uuid`, [inn.id]))!.status], [M, "2023-04-05T09:30:00.000Z", "2023-04-05T09:30:00.000Z", "They said yes", "running"], "whose and when: a list by when they were last changed has it where it was");
    // moved by a merge, or losing a link, it's as old as it was; changed by somebody, it's new
    const [to, gone_] = [await add(M, "companies", { name: "Merged into" }), await add(M, "companies", { name: "Merged away" })], then_ = async (x: string) => new Date((await one(`select updated_at from public.crm_notes where id = $1::uuid`, [x]))!.updated_at).toISOString() === "2023-04-05T09:30:00.000Z";
    const [mv] = await go(A, inn, [{ recordId: gone_, title: "Old", text: "words", at, authorId: M }]); await pg.query(`update public.crm_notes set linked_ids = array[$2::uuid] where id = $1::uuid`, [n!.id, gone_]);
    await rpc(M, "crm_merge_records", { p_keep: to, p_drop: gone_, p_values: {} }); eq([await then_(mv.id), await then_(n!.id), (await one(`select record_id, (select linked_ids from public.crm_notes where id = $2::uuid) as l from public.crm_notes where id = $1::uuid`, [mv.id, n!.id]))], [true, true, { record_id: to, l: [to] }], "after a merge");
    await rpc(M, "crm_delete_records", { p_ws: W, p_ids: [to] }); eq([await then_(n!.id), (await one(`select linked_ids as l from public.crm_notes where id = $1::uuid`, [n!.id]))!.l], [true, []], "after what it named was deleted");
    await as(M, `update public.crm_notes set text = 'They said yes, twice' where id = $1::uuid`, [n!.id]); eq(await then_(n!.id), false, "edited"); await pg.query(`delete from public.crm_events where workspace_id = $1::uuid`, [W]); before.splice(0, 3, ...await quiet());
    const own = await imports(M, { kind: "notes", name: "Mine" });
    const [a, b, c] = await go(M, own, [{ recordId: r, title: "By Max", text: "x", authorId: O }, { recordId: shut, title: "x", text: "y" }, { recordId: r, title: "z", text: "" }]);
    eq([(await one(`select created_by from public.crm_notes where id = $1::uuid`, [a.id]))!.created_by, b.outcome, /but not add to it/.test(b.error)], [M, "failed", true], "only an admin writes in someone else's name; a record you can only read is refused");
    const noSee = (await go(N, await imports(N, { kind: "notes", name: "Nia's" }), [{ recordId: shut, title: "x", text: "y" }, { recordId: uid(), title: "x", text: "y" }])).map((x: Row) => x.error);
    eq(noSee[0], noSee[1], "one you can't see is as if it weren't there");
    await said(go(M, inn, []), "CRM_NOT_FOUND", "someone else's import"); await said(rpc(M, "crm_import_activity", { p_ws: W, p_import: own.id, p_kind: "tasks", p_rows: [] }), "CRM_NOT_FOUND", "notes aren't tasks");
    await said(go(M, own, Array.from({ length: 201 }, () => ({}))), "CRM_LIMIT", "200 at a time");
    const it = await imports(A, { kind: "tasks", name: "Tasks" });
    const tasks = await go(A, it, [{ recordIds: [r], title: "Send the terms", dueDate: "2023-05-01", done: true, assigneeId: N, at, authorId: M }, { recordIds: [r], title: "Ring them", assigneeId: N, dueDate: "2027-01-31" }, { recordIds: [r], title: " " }, { recordIds: [r], title: "x", assigneeId: X }, { recordIds: ["nope"], title: "x" }]);
    eq(tasks.map((x: Row) => x.outcome), ["created", "created", "failed", "failed", "failed"], "tasks, row by row");
    const t1 = await one(`select user_id, assignee_id, status, created_at, due_date::text as due, project_id = (select tasks_project_id::text from public.crm_settings where workspace_id = $2::uuid) as crm from public.tasks where id = $1::uuid`, [tasks[0].id, W]);
    eq([t1!.user_id, t1!.assignee_id, t1!.status, new Date(t1!.created_at).toISOString(), t1!.due, t1!.crm], [M, N, "done", "2023-04-05T09:30:00.000Z", "2023-05-01", true], "a done one");
    eq(await quiet(), before, "no workflow started, no notice, nothing in Kanbo's own");
    await as(M, `insert into public.crm_notes (workspace_id, record_id, text) values ($1::uuid, $2::uuid, 'By hand')`, [W, r]); eq((await quiet())[0], before[0] + 1, "by hand it does start one");
    // and back
    await as(M, `update public.crm_notes set text = 'Edited' where id = $1::uuid`, [a.id]);
    eq(await undo(M, own.id), { removed: 1, kept: 1, left: 0 }, "the note edited since stays"); eq([!!(await one(`select 1 from public.crm_notes where id = $1::uuid`, [a.id])), !!(await one(`select 1 from public.crm_notes where id = $1::uuid`, [c.id]))], [true, false], "which");
    await rpc(N, "crm_save_task", { p_ws: W, p_task: { id: tasks[1].id, done: true } });
    eq(await undo(O, it.id), { removed: 1, kept: 1, left: 0 }, "the task done since stays");
    for (const w of [wf, wt]) await as(O, `delete from public.crm_workflows where id = $1::uuid`, [w.id]);
  });

  // ---------- 45: duplicates ----------
  await test(`${tag}: a name is the same without its accents, punctuation and company endings, as in the app`, async () => {
    const names = ["Harbour & Vale", "The Harbour and Vale Ltd.", "harbour-and-vale limited", "HarbourAndVale", "The Group", "The Company Ltd", "Acme Holdings, Inc.", "Acme", "José's Café S.A.", "Joses Cafe", "Société Générale SA", "Привет Группа", "Привет", "株式会社", "株式", "!!!", "???", "",
      "  ", "Cooper & Sons", "Cooper and Sons LLP", "Corporate Co", "Corp Corp", "Zoë", "Ｗｉｄｅ", "wide", "Łódź", "3 & 4 plc", "3 and 4", "a_b", "a b"];
    const got = (await all(`select public.crm_bare(x) as b from unnest($1::text[]) with ordinality u(x, i) order by i`, [names])).map((x) => x.b), said_ = names.map((n) => bareName(n).replace(/ /g, "") || n.trim().toLowerCase());
    eq(got, said_, "the same as the app has it"); eq([got[0], got[1], got[4], got[17]], ["harbourandvale", "harbourandvale", "thegroup", ""], "and what was meant");
  });

  await test(`${tag}: a unique value is told apart whatever its case, and kept as it was typed`, async () => {
    const o = await newObject("Contract"), [ref] = await newAttr(o, { title: "Ref", type: "text", unique: true }), nm = attr["contracts.name"].id;
    const a = await add(M, "contracts", { name: "First", ref: "AB-1" }), m = await said(add(M, "contracts", { name: "Second", ref: " ab-1" }), "CRM_UNIQUE", "the same in small letters"); ok(/“ab-1” is already used by First/.test(m), `in the words of whoever typed it: ${m}`);
    eq((await all(`select value from public.crm_unique where attribute_id = $1::uuid`, [ref.id])).map((x) => x.value), ["ab-1"], "one key"); eq((await one(`select "values" ->> $2 as v from public.crm_records where id = $1::uuid`, [a, ref.id]))!.v, "AB-1", "as typed");
    eq((await rpc(M, "crm_upsert_records", { p_ws: W, p_object: o.id, p_match: ref.id, p_mode: "both", p_rows: [{ values: { [ref.id]: "Ab-1", [nm]: "Renamed" } }] }))[0].id, a, "an import finds it");
    await rpc(M, "crm_save_records", { p_ws: W, p_object: o.id, p_rows: [{ id: a, values: { [ref.id]: "ab-1" } }] }); eq(await num(`select count(*) from public.crm_unique where attribute_id = '${ref.id}'`), 1, "written another way, it's still the one key");
    await rpc(M, "crm_save_records", { p_ws: W, p_object: o.id, p_rows: [{ id: a, values: { [ref.id]: null } }] }); await add(M, "contracts", { name: "Second", ref: "AB-1" });
    // switching it on where two are the same but for their case
    const [code] = await newAttr(o, { title: "Code", type: "text" }); await add(M, "contracts", { name: "One", code: "X9" }); await add(M, "contracts", { name: "Two", code: "x9" });
    const no = await said(rpc(O, "crm_save_attribute", { p_ws: W, p_attribute: { id: code.id, unique: true } }), "CRM_UNIQUE", "two alike"); ok(/“[xX]9” is on more than one record \(“One” and “Two”\)/.test(no), no);
  });

  await test(`${tag}: ... more than 500 of people and their companies: taking the first away isn't somebody touching the rest; another import still going keeps what it filled in`, async () => {
    const i = await imports(B, { kind: "records", name: "Linked", status: "running" }), dom = (n: number) => `linked${n}x${stamp}.example`;
    for (let n = 0; n < 2; n++) await rpc(B, "crm_upsert_records", { p_ws: W, p_object: objects.people.id, p_match: null, p_mode: "create", p_rows: Array.from({ length: 200 }, (_, k) => ({ values: vals("people", { name: { first: "L", last: `${n}-${k}`, full: `L ${n}-${k}` }, email_addresses: [`l${n}.${k}@${dom(k)}`] }) })), p_import: i.id });
    await imports(B, { id: i.id, status: "done" });
    eq(await num(`select count(*) from public.crm_import_items where import_id = '${i.id}'`), 600, "400 people, 200 companies");
    eq([await undo(B, i.id), await undo(B, i.id)], [{ removed: 500, kept: 0, left: 100 }, { removed: 100, kept: 0, left: 0 }], "all of it goes");
    // two at once: Max's finds a company Bob's has just made, and fills it in
    const one_ = await imports(B, { kind: "records", name: "One", status: "running" }), two = await imports(M, { kind: "records", name: "Two", status: "running" });
    const up = (who: string, imp: string, v: Row) => rpc(who, "crm_upsert_records", { p_ws: W, p_object: objects.companies.id, p_match: id("companies.domains"), p_mode: "both", p_rows: [{ values: vals("companies", v) }], p_import: imp });
    await up(B, one_.id, { name: "Shared", domains: [`shared${stamp}.example`] }); await up(B, one_.id, { name: "Alone", domains: [`alone${stamp}.example`] }); await up(M, two.id, { domains: [`shared${stamp}.example`], description: "Max's words" });
    await imports(B, { id: one_.id, status: "done" }); eq(await undo(B, one_.id), { removed: 1, kept: 1, left: 0 }, "the one with Max's words in it stays");
    // a task somebody put something on
    const co = await add(M, "companies", { name: "Has tasks" }), t = await imports(A, { kind: "tasks", name: "Tasks" });
    const got = await rpc(A, "crm_import_activity", { p_ws: W, p_import: t.id, p_kind: "tasks", p_rows: ["Plain", "Listed"].map((title) => ({ recordIds: [co], title })) }); await pg.query(`insert into public.subtasks (task_id, title) values ($1::uuid, 'First')`, [got[1].id]);
    await imports(A, { id: t.id, status: "done" }); eq(await undo(A, t.id), { removed: 1, kept: 1, left: 0 }, "the task with a checklist stays");
  });

  await test(`${tag}: duplicates: the same address, website, phone or name, the older first; not a mail provider's, nor a pair somebody ruled out`, async () => {
    const o = await newObject("Lead"), [mail] = await newAttr(o, { title: "Mail", type: "email" }), [other] = await newAttr(o, { title: "Other mail", type: "email", multi: true }), [site] = await newAttr(o, { title: "Site", type: "domain" }), [tel] = await newAttr(o, { title: "Tel", type: "phone" });
    void [mail, other, site, tel];
    const ids: string[] = []; for (const v of [{ name: "José", mail: "jo@x.example" }, { name: "Jose" }, { name: "Someone", other_mail: ["b@x.example", "jo@x.example"] }, { name: "G one", site: "gmail.com" }, { name: "G two", site: "gmail.com" }, { name: "S one", site: "same.example" }, { name: "S two", site: "same.example" }, { name: "T one", tel: "+447700900123" }, { name: "T two", tel: "+447700900123" }, {}, {}]) ids.push(await add(M, "leads", v));
    const find = (who = M, more: Row = {}) => rpc(who, "crm_find_duplicates", { p_ws: W, p_object: o.id, ...more });
    const pairs = (x: Row[]) => x.map((p) => [ids.indexOf(p.a), ids.indexOf(p.b), p.why, p.value]);
    eq(pairs(await find()), [[0, 2, "email", "jo@x.example"], [5, 6, "domain", "same.example"], [7, 8, "phone", "+447700900123"], [0, 1, "name", "José"]], "all of them, surest first");
    eq(pairs(await find(M, { p_record: ids[2] })), [[2, 0, "email", "jo@x.example"]], "one record's"); eq(pairs(await find(M, { p_record: ids[1] })), [[1, 0, "name", "José"]], "by name, accents aside"); eq(await find(M, { p_record: ids[3] }), [], "nobody's the same for sharing gmail");
    eq((await find(M, { p_limit: 2 })).length, 2, "as many as asked for");
    await rpc(M, "crm_not_duplicates", { p_ws: W, p_a: ids[6], p_b: ids[5] });
    eq([pairs(await find()).length, await find(M, { p_record: ids[5] })], [3, []], "a pair ruled out, either way round");
    // three the same, and the first is neither of the others: those two are still asked about
    const three: string[] = []; for (let n = 0; n < 3; n++) three.push(await add(M, "leads", { name: "Same Three" })); for (const n of [1, 2]) await rpc(M, "crm_not_duplicates", { p_ws: W, p_a: three[0], p_b: three[n] });
    eq((await find()).filter((p: Row) => p.value === "Same Three").map((p: Row) => [three.indexOf(p.a), three.indexOf(p.b)]), [[1, 2]], "the second and third"); await rpc(M, "crm_not_duplicates", { p_ws: W, p_a: three[1], p_b: three[2] });
    eq((await find()).length, 3, "until that's ruled out too"); await rpc(M, "crm_delete_records", { p_ws: W, p_ids: three });
    await said(rpc(M, "crm_not_duplicates", { p_ws: W, p_a: ids[0], p_b: ids[0] }), "CRM_NOT_FOUND", "one record"); await said(rpc(M, "crm_not_duplicates", { p_ws: W, p_a: ids[0], p_b: await add(M, "deals", { name: "d" }) }), "CRM_INVALID", "two kinds");
    await teamOnly("crm_find_duplicates", { p_ws: W, p_object: o.id }); await teamOnly("crm_not_duplicates", { p_ws: W, p_a: ids[0], p_b: ids[1] });
    await share("leads", { workspace: 1, members: {} }); eq((await find(N)).length, 3, "reading is enough to look"); await said(rpc(N, "crm_not_duplicates", { p_ws: W, p_a: ids[0], p_b: ids[1] }), "CRM_FORBIDDEN", "but not to rule out");
    await share("leads", { workspace: 0, members: {} }); await said(find(N), "CRM_NOT_FOUND", "an object you can't open"); await said(rpc(N, "crm_not_duplicates", { p_ws: W, p_a: ids[0], p_b: ids[1] }), "CRM_NOT_FOUND", "nor its records");
  });

  await test(`${tag}: a record merged away: its old id leads to the one that was kept, through a second merge too, for those who can open that one; deleting it ends the trail`, async () => {
    const o = await newObject("Trail"), at = o.slug as string, into = (who: string, ids: string[]) => rpc(who, "crm_merged_into", { p_ws: W, p_ids: ids });
    const [a, b, c, bin] = [await add(M, at, { name: "A" }), await add(M, at, { name: "B" }), await add(M, at, { name: "C" }), await add(M, at, { name: "Bin" })];
    eq(await into(M, [a, b]), {}, "nothing's been merged");
    await rpc(M, "crm_merge_records", { p_keep: b, p_drop: a, p_values: {} }); eq(await into(N, [a, b, bin, W]), { [a]: b }, "one that was, and only that");
    await rpc(M, "crm_merge_records", { p_keep: c, p_drop: b, p_values: {} }); eq(await into(N, [a, b]), { [a]: c, [b]: c }, "both to the last one, in one step");
    const opens = async (u: string, link: string) => { await pg.query(`delete from public.crm_notices where link = $1`, [link]); await pg.query(`insert into public.crm_notices (workspace_id, user_id, kind, title, link) values ($1::uuid, $2::uuid, 'assigned', 'n', $3)`, [W, u, link]); return ((await svc("crm_svc_notices_out", { p_user: u, p_since: "2020-01-01" })) as Row[]).some((n) => n.link === link); };
    eq(await opens(N, `/crm/o/${at}/${a}`), true, "so a notice with the old address is still sent");
    await teamOnly("crm_merged_into", { p_ws: W, p_ids: [a] });
    eq(await rpc(X, "crm_merged_into", { p_ws: W2, p_ids: [a] }), {}, "another workspace asking about it");
    await share(at, { workspace: 0, members: { [M]: 2 } }); eq([await into(M, [a]), await into(N, [a]), await opens(N, `/crm/o/${at}/${a}`)], [{ [a]: c }, {}, false], "to someone who can't open the kept one, it's as if it had never been"); await share(at, { workspace: 2, members: {} });
    await said(into(M, Array.from({ length: 501 }, () => a)), "CRM_LIMIT", "501 at once");
    await rpc(M, "crm_delete_records", { p_ws: W, p_ids: [c, bin] }); eq([await into(M, [a, b, bin]), await num(`select count(*) from public.crm_merged where id = any ($1::uuid[])`, [[a, b]])], [{}, 0], "the kept one deleted");
    await rpc(O, "crm_delete_object", { p_id: o.id });
  });

  // ---------- 32: opt-outs ----------
  await test(`${tag}: people who opted out: the team sees and adds, what they're in stops; only admins take one off, never one who asked themselves`, async () => {
    const list = (who: string, more: Row = {}) => rpc(who, "crm_opt_outs", { p_ws: W, ...more }), put = (who: string, emails: string[]) => rpc(who, "crm_add_opt_outs", { p_ws: W, p_emails: emails });
    await teamOnly("crm_opt_outs", { p_ws: W }); await teamOnly("crm_add_opt_outs", { p_ws: W, p_emails: ["a@b.example"] }); await teamOnly("crm_remove_opt_out", { p_ws: W, p_email: "a@b.example" });
    await pg.query(`insert into public.crm_unsubscribes (workspace_id, email, reason, at) values ($1::uuid, 'asked@out.example', 'unsubscribed', now() - interval '2 days'), ($1::uuid, 'bounce@out.example', 'bounced', now() - interval '3 days'), ($1::uuid, 'older@out.example', null, now() - interval '4 days')`, [W]);
    const s = await make("crm_sequences", B, { name: "Stops", steps: [{ id: "s", subject: "Hi", body: "x", delayDays: 0 }] }), p = await add(B, "people", { name: { first: "In", last: "It", full: "In It" }, email_addresses: ["init@out.example"] });
    const box = (await one(`select id from public.crm_mailboxes where user_id = $1::uuid and workspace_id = $2::uuid`, [B, W]))!.id;
    const e = (await one(`insert into public.crm_enrollments (workspace_id, sequence_id, record_id, email, user_id, mailbox_id, next_at) values ($1::uuid, $2::uuid, $3::uuid, 'init@out.example', $4::uuid, $5::uuid, now()) returning id`, [W, s.id, p, B, box]))!.id;
    const q = (await one(`insert into public.crm_outbox (workspace_id, user_id, mailbox_id, kind, to_addrs, subject, body, enrollment_id) values ($1::uuid, $2::uuid, $3::uuid, 'sequence', '{init@out.example}', 'Hi', 'Private words', $4::uuid) returning id`, [W, B, box, e]))!.id;
    eq(await put(M, [" InIt@out.example ", "init@out.example", "bounce@out.example", "new@out.example", ""]), 2, "two weren't there");
    eq([(await one(`select status, next_at from public.crm_enrollments where id = $1::uuid`, [e])), (await one(`select status, body from public.crm_outbox where id = $1::uuid`, [q]))], [{ status: "unsubscribed", next_at: null }, { status: "cancelled", body: "" }], "out of the sequence, and its waiting email with it");
    const got = (await list(N)).map((o: Row) => [o.email, o.reason, o.by]);
    eq([got.slice(0, 3).sort(), got.slice(3)], [[["bounce@out.example", "hand", M], ["init@out.example", "hand", M], ["new@out.example", "hand", M]], [["asked@out.example", "link", null], ["older@out.example", "link", null]]], "the list, newest first");
    eq((await list(N, { p_q: "ASKED" })).map((o: Row) => o.reason), ["link"], "search");
    const seen: string[] = []; for (let before: string | null = null; ;) { const page = await list(N, { p_limit: 2, p_before: before }); if (!page.length) break; seen.push(...page.map((o: Row) => o.email)); before = page.at(-1).at; }
    eq([seen.length, new Set(seen).size], [5, 5], "page by page, each once");
    await said(put(M, ["no"]), "CRM_INVALID", "not an address"); await said(put(M, Array.from({ length: 1001 }, (_, n) => `a${n}@b.example`)), "CRM_LIMIT", "a thousand at once");
    await said(rpc(M, "crm_remove_opt_out", { p_ws: W, p_email: "new@out.example" }), "CRM_FORBIDDEN", "a member"); await rpc(A, "crm_remove_opt_out", { p_ws: W, p_email: "New@out.example" });
    for (const x of ["asked@out.example", "older@out.example"]) await said(rpc(O, "crm_remove_opt_out", { p_ws: W, p_email: x }), "CRM_FORBIDDEN", `${x}: only they can`);
    eq((await list(O)).length, 4, "one fewer");
  });

  // ---------- 59: handing over ----------
  await test(`${tag}: handing over: every place a person is named goes to another, once each in the history, with one notice; what sent as them stops`, async () => {
    const L = await person("Lee"); await join(W, L, "member");
    const [helpers] = await newAttr(objects.deals, { title: "Helpers", type: "user", multi: true });
    const d1 = await add(L, "deals", { name: "D1", owner: L, helpers: [N, L, M] }), d2 = await add(L, "deals", { name: "D2", owner: N, helpers: [L] }); await add(L, "deals", { name: "D3", owner: N });
    const l = await rpc(L, "crm_save_list", { p_ws: W, p_list: { name: "Lee's", objectId: objects.deals.id, access: { workspace: 0, members: {} } }, p_attributes: [{ title: "Who", type: "user" }] }), who = (await one(`select id from public.crm_attributes where list_id = $1::uuid`, [l.id]))!.id;
    const [en] = await rpc(L, "crm_save_entries", { p_list: l.id, p_rows: [{ recordId: d2, values: { [who]: L } }] });
    const open = await rpc(L, "crm_save_task", { p_ws: W, p_task: { title: "Open", recordIds: [d1] } }), shut = await rpc(L, "crm_save_task", { p_ws: W, p_task: { title: "Shut", done: true } });
    const w = await make("crm_workflows", L, { name: "Runs as Lee", draft: graph(), access: { workspace: 1, members: {} } }), wn = await make("crm_workflows", N, { name: "Nia's, published by Lee", draft: graph() });
    await rpc(L, "crm_publish_workflow", { p_id: w.id }); await rpc(L, "crm_publish_workflow", { p_id: wn.id });
    const s = await make("crm_sequences", L, { name: "Lee's emails", steps: [{ id: "s", subject: "Hi", body: "x", delayDays: 0 }], access: { workspace: 0, members: {} } }), dash = await make("crm_dashboards", N, { name: "Shared with Lee", access: { workspace: 0, members: { [L]: 2 } } });
    const box = (await one(`insert into public.crm_mailboxes (workspace_id, user_id, address) values ($1::uuid, $2::uuid, $3) returning id`, [W, L, `lee.${stamp}@own.example`]))!.id;
    const p = await add(L, "people", { name: { first: "Se", last: "Quence", full: "Se Quence" } });
    await pg.query(`insert into public.crm_enrollments (workspace_id, sequence_id, record_id, email, user_id, mailbox_id, next_at) values ($1::uuid, $2::uuid, $3::uuid, 'sq@out.example', $4::uuid, $5::uuid, now())`, [W, s.id, p, L, box]);
    const args = (more: Row = {}) => ({ p_ws: W, p_from: L, p_to: M, p_what: ["records", "entries", "tasks", "workflows", "sequences", "enrollments", "lists", "dashboards"], ...more });
    await teamOnly("crm_owned_by", { p_ws: W, p_user: L }); await teamOnly("crm_hand_over", args());
    await said(rpc(M, "crm_owned_by", { p_ws: W, p_user: L }), "CRM_FORBIDDEN", "a member asks"); await said(rpc(M, "crm_hand_over", args()), "CRM_FORBIDDEN", "a member does");
    for (const [x, what] of [[G, "a guest"], [X, "an outsider"], [L, "themselves"]]) await said(rpc(A, "crm_hand_over", args({ p_to: x })), "CRM_INVALID", what as string);
    await said(rpc(A, "crm_hand_over", args({ p_what: ["everything"] })), "CRM_INVALID", "what isn't one of them");
    await pg.query(`delete from public.workspace_members where workspace_id = $1::uuid and user_id = $2::uuid`, [W, L]);            // they've left already
    const owned = async () => Object.fromEntries((await rpc(A, "crm_owned_by", { p_ws: W, p_user: L })).map((x: Row) => [x.what, x.count]));
    eq(await owned(), { records: 2, entries: 1, tasks: 1, workflows: 2, sequences: 1, enrollments: 1, lists: 1, dashboards: 1, names: 0 }, "what they look after");
    const told = await num(`select count(*) from public.crm_notices where user_id = '${M}'`), kanbo = await num(`select count(*) from public.activity where user_id = '${M}'`);
    eq(await rpc(A, "crm_hand_over", args()), { moved: 10, left: 0 }, "all of it");
    eq(await owned(), { records: 0, entries: 0, tasks: 0, workflows: 0, sequences: 0, enrollments: 0, lists: 0, dashboards: 0, names: 0 }, "nothing left");
    eq([(await rec(d1))!.values[id("deals.owner")], (await rec(d1))!.values[helpers.id], (await rec(d2))!.values[helpers.id]], [M, [N, M], [M]], "in the values, never twice");
    eq(await all(`select attribute_id, source, actor from public.crm_changes where record_id = $1::uuid and source = 'system' order by id`, [d1]), [{ attribute_id: id("deals.owner"), source: "system", actor: A }, { attribute_id: helpers.id, source: "system", actor: A }].sort(() => 0), "a line for each");
    eq([(await one(`select "values" -> $2 as v from public.crm_entries where id = $1::uuid`, [en.id, who]))!.v, (await one(`select assignee_id from public.tasks where id = $1::uuid`, [open.id]))!.assignee_id, (await one(`select assignee_id from public.tasks where id = $1::uuid`, [shut.id]))!.assignee_id], [M, M, L], "the entry, the open task, not the done one");
    eq((await all(`select name, created_by, enabled, published_by, access -> 'members' as m from public.crm_workflows where id = any ($1::uuid[]) order by name`, [[w.id, wn.id]])).map((x) => [x.created_by, x.enabled, x.published_by, x.m[M] ?? null, x.m[L] ?? null]), [[N, false, null, null, null], [M, false, null, 3, null]], "workflows");
    ok(/^CRM_INVALID .*Publish it again/.test(await err(as(M, `update public.crm_workflows set enabled = true where id = $1::uuid`, [w.id]))), "it isn't switched on as nobody"); ok((await rpc(M, "crm_publish_workflow", { p_id: w.id })).enabled, "publishing it does");
    eq((await as(M, `select access -> 'members' -> $2::text as l from public.crm_dashboards where id = $1::uuid`, [dash.id, M]))[0].l, 2, "a place in what others made"); ok((await as(M, `select 1 from public.crm_lists where id = $1::uuid`, [l.id])).length, "they can open Lee's own list now");
    eq(await one(`select status, next_at from public.crm_enrollments where sequence_id = $1::uuid`, [s.id]), { status: "paused", next_at: null }, "the emails wait");
    eq([await num(`select count(*) from public.crm_notices where user_id = '${M}'`) - told, await num(`select count(*) from public.activity where user_id = '${M}'`) - kanbo], [1, 0], "one notice in all");
  });

  await test(`${tag}: ... and where they're only named: steps, a run that's waiting, starting values, rules, and what views and reports show`, async () => {
    const L = await person("Mia"); await join(W, L, "member");
    const steps = (to: unknown, more: Row = {}) => ({ trigger: { type: "manual", config: {} }, first: "a", blocks: { a: { id: "a", type: "notify", config: { to, title: "Big deal" }, next: { next: "b" } }, b: { id: "b", type: "find_records", config: { objectId: objects.deals.id, filter: { join: "and", items: [{ col: { attr: id("deals.owner") }, op: "none_of", value: [L] }] } }, next: {} }, ...more } });
    const w = await make("crm_workflows", N, { name: "Big deal alert", draft: steps([L, M]) }), quiet = await make("crm_workflows", N, { name: "Only keeps them out", draft: steps([M]) });
    await rpc(N, "crm_publish_workflow", { p_id: w.id });
    const run = (await one(`insert into public.crm_workflow_runs (workspace_id, workflow_id, version, status, resume_at, trigger, state) values ($1::uuid, $2::uuid, 1, 'waiting', now() + interval '9 days', $3::jsonb, $4::jsonb) returning id`, [W, w.id, JSON.stringify({ actor: { id: L } }), JSON.stringify({ graph: steps([L]), by: N })]))!.id;
    const [lead] = await newAttr(objects.companies, { title: "Account lead", type: "user", defaultValue: L }), [crew] = await newAttr(objects.companies, { title: "Crew", type: "user", multi: true, defaultValue: [M, L] });
    const f = (op: string, value: unknown) => ({ join: "and", items: [{ join: "or", items: [{ col: { attr: id("deals.owner") }, op, value }] }] });
    const v = await make("crm_views", N, { name: "Mia's deals", object_id: objects.deals.id, config: { columns: [], sorts: [], filter: f("any_of", [L]), hiddenGroups: [L] } }), own = await make("crm_views", N, { name: "Nia's own", object_id: objects.deals.id, personal: true, config: { columns: [], sorts: [], filter: f("any_of", [L]) } });
    const dash = await make("crm_dashboards", N, { name: "Numbers" }), rep = await make("crm_reports", N, { name: "Mia's month", dashboard_id: dash.id, type: "insight", config: { filter: f("is", L) } });
    const rule = (await as(O, `insert into public.crm_rules (workspace_id, object_id, attribute_id, must, "values") values ($1::uuid, $2::uuid, $3::uuid, 'one_of', $4::text[]) returning id`, [W, objects.companies.id, lead.id, [L, M, N]]))[0];
    await pg.query(`delete from public.workspace_members where workspace_id = $1::uuid and user_id = $2::uuid`, [W, L]);
    const names = async () => (await rpc(A, "crm_owned_by", { p_ws: W, p_user: L })).find((x: Row) => x.what === "names");
    eq(await names(), { what: "names", count: 6, places: [["workflow", w.id, "Big deal alert", null], ["default", lead.id, "Account lead", objects.companies.id], ["default", crew.id, "Crew", objects.companies.id], ["rule", rule.id, "", objects.companies.id], ["view", v.id, "Mia's deals", objects.deals.id], ["report", rep.id, "Mia's month", dash.id]].map(([kind, i, name, of]) => ({ kind, id: i, name, of })) }, "each place, with what it's on");
    eq(await rpc(A, "crm_hand_over", { p_ws: W, p_from: L, p_to: M, p_what: ["names"] }), { moved: 6, left: 0 }, "all six");
    const now = (await one(`select draft, published, enabled, published_by, version from public.crm_workflows where id = $1::uuid`, [w.id]))!;
    eq([now.draft, now.published, now.enabled, now.published_by, now.version], [steps([M]), steps([M]), true, N, 1], "still on, still Nia's, the same version, and M once");
    eq([(await one(`select graph from public.crm_workflow_versions where workflow_id = $1::uuid and version = 1`, [w.id]))!.graph, await one(`select state, trigger, status from public.crm_workflow_runs where id = $1::uuid`, [run])], [steps([M]), { state: { graph: steps([M]), by: N }, trigger: { actor: { id: L } }, status: "waiting" }], "what it was is what it runs, and who began it is still who began it");
    eq(await all(`select default_value as d from public.crm_attributes where id = any ($1::uuid[]) order by title`, [[lead.id, crew.id]]), [{ d: M }, { d: [M] }], "starting values");
    eq((await one(`select "values" as v from public.crm_rules where id = $1::uuid`, [rule.id]))!.v, [M, N], "the rule");
    eq((await one(`select config from public.crm_views where id = $1::uuid`, [v.id]))!.config, { columns: [], sorts: [], filter: f("any_of", [M]), hiddenGroups: [L] }, "the view shows whoever has them now");
    eq([(await one(`select config from public.crm_views where id = $1::uuid`, [own.id]))!.config.filter, (await one(`select draft from public.crm_workflows where id = $1::uuid`, [quiet.id]))!.draft, (await one(`select config from public.crm_reports where id = $1::uuid`, [rep.id]))!.config.filter], [f("any_of", [L]), steps([M]), f("is", M)], "Nia's own view is hers, and 'isn't any of' stays");
    eq(await names(), { what: "names", count: 0, places: [] }, "named nowhere");
    ok((await rpc(N, "crm_publish_workflow", { p_id: w.id })).version === 2, "and it can be published again");
    await pg.query(`delete from public.crm_rules where id = $1::uuid`, [rule.id]); await pg.query(`update public.crm_attributes set default_value = null, archived = true where id = any ($1::uuid[])`, [[lead.id, crew.id]]);
  });

  await test(`${tag}: ... 500 at a time, and it picks up where it stopped`, async () => {
    const L = await person("Lou"); await join(W, L, "member");
    for (let n = 0; n < 3; n++) await save(B, "deals", Array.from({ length: 200 }, (_, k) => ({ values: { name: `H ${n} ${k}`, owner: L } })));
    const go = () => rpc(O, "crm_hand_over", { p_ws: W, p_from: L, p_to: N, p_what: ["records"] }), before = (await notices(N)).length;
    eq([await go(), (await notices(N)).length - before, await go(), (await notices(N)).length - before], [{ moved: 500, left: 100 }, 0, { moved: 100, left: 0 }, 1], "two goes, one notice at the end");
  });

  await test(`${tag}: what Kanbo's own pages are asked about the CRM looks as cheap to Postgres as it is, or it reads every task for a page of comments`, async () => {
    eq(await one(`select prorows::int as rows, procost::int as cost from pg_proc where oid = 'public.crm_guest_hidden_projects()'::regprocedure`), { rows: 1, cost: 1 }, "its guess");
  });

  // ---------- what the AI wrote about a record ----------
  await test(`${tag}: a record's summary is only for who can still open everything it was made from`, async () => {
    const co = await add(M, "companies", { name: "Oakline" }), deal = await add(M, "deals", { name: "ZEBRA takeover", associated_company: [co] }), at = () => new Date().toISOString();
    const talk = async (share: string) => { const i = (await one(`insert into public.crm_interactions (workspace_id, kind, at, title, user_id, share, participants) values ($1::uuid, 'email', now(), 'ZEBRA price', $2::uuid, $3, '[]') returning id`, [W, M, share]))!.id as string; await pg.query(`insert into public.crm_interaction_records (interaction_id, record_id) values ($1::uuid, $2::uuid)`, [i, co]); return i; };
    const list = await rpc(O, "crm_save_list", { p_ws: W, p_list: { name: "Sold to", objectId: objects.companies.id } }), mail = await talk("subject"), quiet = await talk("metadata");
    const note = (await as(M, `insert into public.crm_notes (workspace_id, record_id, text) values ($1::uuid, $2::uuid, 'ZEBRA') returning id`, [W, co]))[0].id, task = (await rpc(M, "crm_save_task", { p_ws: W, p_task: { title: "Ring ZEBRA", recordIds: [co] } })).id;
    const keep = (from: Row | null, when = at()) => svc("crm_save_summary", { p_record: co, p_text: "A ZEBRA deal is open.", p_from: from, p_at: when });
    const reads = async (...who: string[]) => { const got: boolean[] = []; for (const u of who) got.push((await rpc(u, "crm_summary", { p_record: co }))?.text === "A ZEBRA deal is open."); return got; };
    const all_ = { objects: [objects.deals.id], records: [deal], lists: [list.id], notes: [note], tasks: [task], metadata: [quiet], subject: [mail], full: [] };

    await keep(all_); eq(await reads(M, N, A, G, X), [true, true, true, false, false], "the team, while all of it is open to them");
    await refused(as(N, `select * from public.crm_summaries`), "nobody reads the table"); ok(/permission denied/.test(await err(rpc(O, "crm_save_summary", { p_record: co, p_text: "x", p_from: {}, p_at: at() }))), "or writes it");
    /** each way something stops being open: what's done, what undoes it, and who may still read it meanwhile (M whose email it is, N, A an admin) */
    const closes = async (what: string, shut: () => Promise<unknown>, open: () => Promise<unknown>, still: boolean[]) => { await shut(); eq(await reads(M, N, A), still, `${what}, shut`); await open(); eq(await reads(M, N, A), [true, true, true], `${what}, open again`); };
    const q = (sql: string, ...p: unknown[]) => () => pg.query(sql, p);
    await closes("deals", () => share("deals", { workspace: 0, members: {} }), () => share("deals", { workspace: 2, members: {} }), [false, false, true]);
    await closes("deals for one", () => share("deals", { workspace: 0, members: { [N]: 1 } }), () => share("deals", { workspace: 2, members: {} }), [false, true, true]);
    await closes("a list", q(`update public.crm_lists set access = '{"workspace":0,"members":{}}' where id = $1::uuid`, list.id), q(`update public.crm_lists set access = '{"workspace":2,"members":{}}' where id = $1::uuid`, list.id), [false, false, true]);
    await closes("what a mailbox shares", q(`update public.crm_interactions set share = 'metadata' where id = $1::uuid`, mail), q(`update public.crm_interactions set share = 'subject' where id = $1::uuid`, mail), [true, false, false]);
    await closes("a protected address", q(`update public.crm_interactions set protected = true where id = $1::uuid`, mail), q(`update public.crm_interactions set protected = false where id = $1::uuid`, mail), [true, false, false]);
    await closes("an email taken off the record", q(`update public.crm_interaction_records set removed = true where interaction_id = $1::uuid`, mail), q(`update public.crm_interaction_records set removed = false where interaction_id = $1::uuid`, mail), [false, false, false]);
    await closes("someone's role", q(`update public.workspace_members set role = 'guest' where workspace_id = $1::uuid and user_id = $2::uuid`, W, N), q(`update public.workspace_members set role = 'member' where workspace_id = $1::uuid and user_id = $2::uuid`, W, N), [true, false, true]);
    // what has gone is something nobody can open
    for (const [what, sql, ref] of [["a note", "delete from public.crm_notes where id = $1::uuid", note], ["a task", "update public.tasks set archived_at = now() where id = $1::uuid", task], ["an email", "delete from public.crm_interactions where id = $1::uuid", quiet]] as const) {
      await keep({ ...all_ }); eq(await reads(N), [true], `${what} there`); await pg.query(sql, [ref]); eq(await reads(M, N, A), [false, false, false], `${what} gone`);
      for (const k of ["notes", "tasks", "metadata"] as const) (all_ as Row)[k] = (all_ as Row)[k].filter((x: string) => x !== ref);
    }
    // written from something that went while the AI was writing: not kept, and nor is the one before
    await keep(all_); await rpc(M, "crm_delete_records", { p_ws: W, p_ids: [deal] }); eq(await reads(M, N, A), [false, false, false], "a deal deleted"); await keep(all_); eq(await num(`select count(*) from public.crm_summaries where record_id = '${co}'`), 0, "nothing's stored");
    await keep({}); eq(await reads(N), [true], "one of its own details alone"); await keep(null); eq(await reads(N), [false], "one that doesn't say what from");
  });

  // ---------- 60: forgetting ----------
  await test(`${tag}: forgetting a person takes everything of theirs, and their address stays only as a code nobody can read`, async () => {
    const mail = `Jane.Doe${stamp}@forget.example`.toLowerCase(), other = `kim${stamp}@forget.example`;
    const jane = await add(M, "people", { name: { first: "Jane", last: "Doe", full: "Jane Doe" }, email_addresses: [mail] }), kim = await add(M, "people", { name: { first: "Kim", last: "Lee", full: "Kim Lee" }, email_addresses: [other] }), co = (await rec(jane))!.values[id("people.company")][0];
    const deal = await add(M, "deals", { name: "With Jane", associated_people: [jane, kim] });
    const talk = async (kind: string, people: string[], links: string[]) => { const i = (await one(`insert into public.crm_interactions (workspace_id, kind, at, title, user_id, participants) values ($1::uuid, $2, now(), 'About it', $3::uuid, $4::jsonb) returning id`, [W, kind, M, JSON.stringify(people.map((email) => ({ email, name: email.split("@")[0] })))]))!.id; for (const r of links) await pg.query(`insert into public.crm_interaction_records (interaction_id, record_id) values ($1::uuid, $2::uuid)`, [i, r]); return i; };
    const max = (await one(`select email from public.profiles where id = $1::uuid`, [M]))!.email;
    const alone = await talk("email", [max, mail], [jane, co]), both = await talk("meeting", [max, mail, other], [jane, kim, co]), copied = await talk("email", [mail, other], [kim]), theirs = await talk("email", [max, other], [kim]);
    const note = (await as(M, `insert into public.crm_notes (workspace_id, record_id, text) values ($1::uuid, $2::uuid, 'Private') returning id`, [W, jane]))[0].id, linked = (await as(M, `insert into public.crm_notes (workspace_id, record_id, linked_ids, text) values ($1::uuid, $2::uuid, array[$3::uuid], 'Theirs') returning id`, [W, co, jane]))[0].id;
    await as(M, `insert into public.crm_comments (workspace_id, record_id, body) values ($1::uuid, $2::uuid, 'Hm')`, [W, jane]);
    const path = `${W}/${jane}/${uid()}-cv.pdf`; await as(M, `insert into public.crm_files (workspace_id, record_id, name, path, size) values ($1::uuid, $2::uuid, 'cv.pdf', $3, 10)`, [W, jane, path]);
    const call1 = (await as(M, `insert into public.crm_calls (workspace_id, title, record_ids, transcript) values ($1::uuid, 'Jane', array[$2::uuid, $3::uuid], 'words') returning id`, [W, jane, co]))[0].id, call2 = (await as(M, `insert into public.crm_calls (workspace_id, title, record_ids) values ($1::uuid, 'Both', array[$2::uuid, $3::uuid]) returning id`, [W, jane, kim]))[0].id;
    const box = (await one(`select id from public.crm_mailboxes where user_id = $1::uuid and workspace_id = $2::uuid`, [M, W]))!.id;
    const post = (to: string[], r: string | null) => pg.query(`insert into public.crm_outbox (workspace_id, user_id, mailbox_id, to_addrs, subject, body, record_id) values ($1::uuid, $2::uuid, $3::uuid, $4::text[], 'Hello', 'x', $5::uuid)`, [W, M, box, to, r]); await post([mail], jane); await post([mail], null); await post([mail, other], null);
    const w = await make("crm_workflows", M, { name: "Ran on her", draft: graph() }); await pg.query(`insert into public.crm_workflow_runs (workspace_id, workflow_id, trigger, status) values ($1::uuid, $2::uuid, $3::jsonb, 'done'), ($1::uuid, $2::uuid, '{}', 'done')`, [W, w.id, JSON.stringify({ recordId: jane })]);
    await pg.query(`insert into public.crm_notices (workspace_id, user_id, kind, title, link) values ($1::uuid, $2::uuid, 'mention', 'Bob mentioned you on Jane Doe', $3)`, [W, N, `/crm/o/people/${jane}`]);
    await as(N, `insert into public.crm_favorites (workspace_id, kind, ref_id) values ($1::uuid, 'record', $2::uuid)`, [W, jane]);
    await pg.query(`insert into public.crm_unsubscribes (workspace_id, email, reason) values ($1::uuid, $2, 'link')`, [W, mail]);
    await pg.query(`update public.crm_mailboxes set block_list = array[$2, 'keep.example'] where id = $1::uuid`, [box, mail]); await pg.query(`update public.crm_settings set protected_list = array[$2, 'keep.example'], block_list = array[$2] where workspace_id = $1::uuid`, [W, mail]);
    const forget = (actor: string, more: Row = {}) => svc("crm_forget", { p_ws: W, p_record: jane, p_typed: " jane doe ", p_actor: actor, ...more });
    // where Kanbo itself wrote or copied her name: titles, summaries, what the AI filled in, chats, history, a link in a note
    const called = async (i: string, title: string, more: Row = {}) => { await pg.query(`update public.crm_interactions set title = $2, place = $3, outcome = $4, body = $5 where id = $1::uuid`, [i, title, more.place ?? null, more.outcome ?? null, more.body ?? null]); return i; };
    await called(both, "Coffee with Jane Doe, then Kim (Doe & Co?)", { place: "Jane’s office", outcome: "jane  doe agreed", body: `Janet and ${mail.toUpperCase()} spoke` }); await called(copied, "Intro: Jane <> Kim"); await called(theirs, "Kim on Doe Street");
    const prep = await called(await talk("meeting", [max, `z${stamp}@else.example`], [co]), "Prep for JANE DOE"), about = async (r: string, text: string, from: Row = {}) => pg.query(`insert into public.crm_summaries (record_id, text, made_from) values ($1::uuid, $2, $3::jsonb)`, [r, text, JSON.stringify(from)]);
    const far = await add(M, "companies", { name: "Far away", description: "Jane Doe rang them once" }), near = await add(M, "companies", { name: "Nothing to do with it" }), old = await add(M, "companies", { name: "Was hers" });
    await about(co, "Their main contact likes tea."); await about(kim, "Met over coffee."); await about(deal, "Nearly there."); await about(far, "Jane Doe rang."); await about(old, "Someone rang.", { records: [jane] }); await about(near, "Janet Doerr rang.");
    const [says] = await newAttr(objects.companies, { title: "Who matters", type: "text", config: { ai: { kind: "prompt", prompt: "Who?", inputs: [] } } });
    await pg.query(`update public.crm_records set "values" = "values" || jsonb_build_object($2::text, 'Jane Doe runs it') where id = any ($1::uuid[])`, [[co, far], says.id]); await pg.query(`update public.crm_search_index set more = 'jane doe runs it' where record_id = $1::uuid`, [co]);
    await save(M, "companies", [{ id: near, values: { description: "Ask Jane Doe" } }]); await save(M, "companies", [{ id: near, values: { description: "Ask Kim" } }]);
    const chat = async (u: string, turns: unknown) => (await as(u, `insert into public.crm_chats (workspace_id, title, turns) values ($1::uuid, 'A chat', $2::jsonb) returning id`, [W, JSON.stringify(turns)]))[0].id; const chats = [await chat(N, [{ role: "user", text: "Who’s the CFO?" }, { role: "assistant", text: "That’s\nJane Doe." }]), await chat(N, [{ role: "assistant", text: "Someone", records: [jane] }]), await chat(N, [{ role: "assistant", text: "Janet Doerr." }])];
    const chip = (await as(M, `insert into public.crm_notes (workspace_id, record_id, body, text) values ($1::uuid, $2::uuid, $3::jsonb, $4) returning id`, [W, co, JSON.stringify([{ type: "p", spans: [{ text: "Ask " }, { text: "Jane Doe", href: `/crm/o/people/${jane}` }, { text: ` or Jane, on ${mail}. ` }, { text: "Kim Lee", href: `/crm/o/people/${kim}` }] }]), `Ask Jane Doe or Jane, on ${mail}. Kim Lee`]))[0].id;
    const said_ = (await as(M, `insert into public.crm_comments (workspace_id, record_id, body) values ($1::uuid, $2::uuid, $3) returning id`, [W, co, `Jane is on ${mail}`]))[0].id;
    await pg.query(`update public.crm_calls set title = 'Jane Doe and Kim', transcript = 'Jane: hello. Kim: hello Jane Doe.', summary = 'Jane will send it.', actions = array['Jane to send it'] where id = $1::uuid`, [call2]);
    await pg.query(`insert into public.crm_workflow_runs (workspace_id, workflow_id, trigger, status) values ($1::uuid, $2::uuid, $3::jsonb, 'done')`, [W, w.id, JSON.stringify({ body: { note: "From\nJane Doe" } })]);
    await pg.query(`insert into public.crm_notices (workspace_id, user_id, kind, title, body, link) values ($1::uuid, $2::uuid, 'mention', 'Bob mentioned you', 'Jane Doe rang', '/crm/tasks'), ($1::uuid, $2::uuid, 'mention', 'Bob mentioned you', 'Janet Doerr rang', '/crm/tasks')`, [W, N]);

    ok(/permission denied/.test(await err(rpc(O, "crm_forget", { p_ws: W, p_record: jane, p_typed: "Jane Doe", p_actor: O }))), "nobody calls it themselves");
    for (const u of [M, G, X]) await said(forget(u), "CRM_FORBIDDEN", "only an admin"); await said(forget(A, { p_typed: "Jane" }), "CRM_INVALID", "the wrong name"); await said(forget(A, { p_record: co, p_typed: (await rec(co))!.name }), "CRM_INVALID", "a company"); await said(forget(X, { p_ws: W2 }), "CRM_NOT_FOUND", "from another workspace");
    eq(await forget(A), { emails: 3, notes: 1, files: 1, paths: [path] }, "what went");

    const text = async (table: string, i: string, ...cols: string[]) => { const r = await one(`select * from public.${table} where id = $1::uuid`, [i]); return cols.map((c) => r![c]); }, no = "(name removed)";
    eq([await text("crm_interactions", both, "title", "place", "outcome", "body"), await text("crm_interactions", copied, "title"), await text("crm_interactions", theirs, "title"), await text("crm_interactions", prep, "title")],
      [[`Coffee with ${no}, then Kim (${no} & Co?)`, `${no}’s office`, `${no} agreed`, `Janet and ${no} spoke`], [`Intro: ${no} <> Kim`], ["Kim on Doe Street"], [`Prep for ${no}`]], "titles and words of what others were on");
    eq(await text("crm_calls", call2, "title", "transcript", "summary", "actions"), [`${no} and Kim`, `${no}: hello. Kim: hello ${no}.`, `${no} will send it.`, [`${no} to send it`]], "a call with somebody else");
    eq((await all(`select record_id from public.crm_summaries where record_id = any ($1::uuid[])`, [[co, kim, deal, far, old, near]])).map((x) => x.record_id), [near], "the summaries of what she was linked to, on something with, or named in");
    eq([(await rec(co))!.values[says.id], (await rec(far))!.values[says.id], (await one(`select more from public.crm_search_index where record_id = $1::uuid`, [co]))!.more.includes("jane")], [`${no} runs it`, `${no} runs it`, false], "what the AI filled in");
    eq([(await rec(far))!.values[id("companies.description")], (await all(`select old_value, new_value from public.crm_changes where record_id = $1::uuid and attribute_id = $2::uuid order by id`, [near, id("companies.description")]))], ["Jane Doe rang them once", [{ old_value: null, new_value: `Ask ${no}` }, { old_value: `Ask ${no}`, new_value: "Ask Kim" }]], "the team's own words stay, their history doesn't name her");
    eq((await all(`select id from public.crm_chats where id = any ($1::uuid[])`, [chats])).map((x) => x.id), [chats[2]], "chats about her");
    const [body, plain] = await text("crm_notes", chip, "body", "text"); eq([body[0].spans, plain], [[{ text: "Ask " }, { text: no }, { text: ` or Jane, on ${no}. ` }, { text: "Kim Lee", href: `/crm/o/people/${kim}` }], `Ask ${no} or Jane, on ${no}. Kim Lee`], "a link to her in another record's note"); eq(await text("crm_comments", said_, "body"), [`Jane is on ${no}`], "her address in a comment");
    eq((await notices(N)).filter((n) => n.body.includes("rang")).map((n) => n.body), ["Janet Doerr rang"], "notices");
    // her name's nowhere but where somebody wrote it themselves; and not a trace of her address, id aside, in any table of the CRM's
    for (const { t: table } of await all(`select c.relname as t from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relname like 'crm\\_%' and c.relname not in ('crm_records', 'crm_search_index')`)) eq(await num(`select count(*) from public.${table} x where x::text ilike '%jane doe%'`), 0, `her name in ${table}`);
    for (const { t: table } of await all(`select c.relname as t from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relname like 'crm\\_%'`)) eq(await num(`select count(*) from public.${table} x where position($1 in lower(x::text)) > 0`, [mail]), 0, `her address in ${table}`);
    for (const table of ["crm_records", "crm_notes", "crm_comments", "crm_files", "crm_calls", "crm_entries", "crm_outbox", "crm_notices", "crm_favorites", "crm_summaries", "crm_interaction_records", "crm_workflow_runs", "crm_search_index", "crm_unique"]) eq(await num(`select count(*) from public.${table} x where position($1 in x::text) > 0`, [jane]), 0, `her record in ${table}`);
    eq((await all(`select kind, old_value from public.crm_changes where record_id = $1::uuid`, [jane])), [{ kind: "deleted", old_value: null }], "one line, without her name");
    eq((await all(`select id from public.crm_interactions where id = any ($1::uuid[]) order by id`, [[alone, both, copied, theirs]])).map((x) => x.id), [both, copied, theirs].sort(), "what others were on stays"); eq(await num(`select count(*) from public.crm_workflow_runs where workflow_id = '${w.id}' and trigger::text like '%Doe%'`), 0, "nor a run that says her name");
    eq((await one(`select participants from public.crm_interactions where id = $1::uuid`, [both]))!.participants.map((p: Row) => p.email), [max, other], "without her");
    eq([!!(await one(`select 1 from public.crm_calls where id = $1::uuid`, [call1])), (await one(`select record_ids from public.crm_calls where id = $1::uuid`, [call2]))!.record_ids, !!(await one(`select 1 from public.crm_notes where id = $1::uuid`, [note])), (await one(`select linked_ids from public.crm_notes where id = $1::uuid`, [linked]))!.linked_ids], [false, [kim], false, []], "calls and notes");
    eq((await rec(deal))!.values[id("deals.associated_people")], [kim], "off her deals"); eq(await num(`select count(*) from public.crm_workflow_runs where workflow_id = '${w.id}'`), 1, "the runs on her");

    eq([(await one(`select block_list from public.crm_mailboxes where id = $1::uuid`, [box]))!.block_list, (await one(`select protected_list from public.crm_settings where workspace_id = $1::uuid`, [W]))!.protected_list], [["keep.example"], ["keep.example"]], "the lists keep the rest");

    // kept away
    eq((await svc("crm_svc_forgotten", { p_ws: W, p_emails: [` ${mail.toUpperCase()}`, other] })), [{ email: mail, opted_out: true }], "the server knows her address when it sees it"); eq(await svc("crm_svc_forgotten", { p_ws: W2, p_emails: [mail] }), [], "nobody else's workspace does");
    const bring = (source: string) => save(M, "people", [{ values: { name: { first: "J", last: "D", full: "J D" }, email_addresses: [mail] } }], source); for (const s of ["import", "api", "ai"]) await said(bring(s), "CRM_RULE", s);
    const back = (await bring("person")).saved[0].id; ok(back, "by hand she can come back"); eq(await svc("crm_svc_forgotten", { p_ws: W, p_emails: [mail] }), [], "and isn't kept away any more");
    eq((await one(`select reason from public.crm_unsubscribes where workspace_id = $1::uuid and email = $2`, [W, mail]))!.reason, "link", "but she'd asked not to be emailed, and that holds");
  });
  await test(`${tag}: ... only theirs: not what names a longer address, not a teammate's own, and with it the address they had before`, async () => {
    const ann = `ann${stamp}@acme.example`, was = `old.ann${stamp}@acme.example`, near = [`jo${ann}`, `${ann}.au`], max = (await one(`select email from public.profiles where id = $1::uuid`, [M]))!.email as string;
    const a = await add(M, "people", { name: { first: "Ann", last: "Lee", full: "Ann Lee" }, email_addresses: [was] }); await save(M, "people", [{ id: a, values: { email_addresses: [ann] } }]);
    const w = await make("crm_workflows", M, { name: "Says who", draft: graph() }), about = await add(M, "companies", { name: "Client" });
    for (const e of [ann, ...near]) { await pg.query(`insert into public.crm_workflow_runs (workspace_id, workflow_id, trigger, status) values ($1::uuid, $2::uuid, $3::jsonb, 'done')`, [W, w.id, JSON.stringify({ email: e })]); await pg.query(`insert into public.crm_notices (workspace_id, user_id, kind, title, body, link) values ($1::uuid, $2::uuid, 'workflow', 'An email', $3, '/crm/emails')`, [W, N, `${e} replied.`]); }
    const mails = async (...to: string[][]) => { const ids: string[] = []; for (const p of to) ids.push((await one(`insert into public.crm_interactions (workspace_id, kind, at, title, user_id, participants) values ($1::uuid, 'email', now(), 'Hi', $2::uuid, $3::jsonb) returning id::text as id`, [W, M, JSON.stringify(p.map((email) => ({ email })))]))!.id); for (const i of ids) await pg.query(`insert into public.crm_interaction_records (interaction_id, record_id) values ($1::uuid, $2::uuid)`, [i, about]); return ids; };
    const [old] = await mails([was, max, `x${stamp}@client.example`]);
    await svc("crm_forget", { p_ws: W, p_record: a, p_typed: "Ann Lee", p_actor: A });
    eq((await all(`select trigger ->> 'email' as e from public.crm_workflow_runs where workflow_id = $1::uuid order by 1`, [w.id])).map((x) => x.e), [...near].sort(), "runs about other people stay");
    eq(await num(`select count(*) from public.crm_notices where user_id = '${N}' and body like '%${ann}%'`), 2, "so do notices");
    eq((await one(`select participants from public.crm_interactions where id = $1::uuid`, [old]))!.participants.length, 2, "off an email to the address before"); eq((await svc("crm_svc_forgotten", { p_ws: W, p_emails: [was, ann, near[0]] })).map((x: Row) => x.email).sort(), [ann, was].sort(), "neither comes back by itself");
    // a record somebody made of Max himself
    const self = await add(A, "people", { name: { first: "Max", last: "Again", full: "Max Again" }, email_addresses: [max] }); const [his] = await mails([max, `y${stamp}@client.example`]);
    await svc("crm_forget", { p_ws: W, p_record: self, p_typed: "Max Again", p_actor: A });
    eq((await one(`select participants from public.crm_interactions where id = $1::uuid`, [his]))!.participants.length, 2, "his emails are still his"); eq(await svc("crm_svc_forgotten", { p_ws: W, p_emails: [max] }), [], "and still come in");
  });

  await test(`${tag}: looking things up on the web is counted before it's done, and stops at the day's limit`, async () => {
    const use = () => svc("crm_use_research", { p_ws: W });
    eq(await use(), null, "off until an admin says so"); await as(A, `update public.crm_settings set ai_web = true, ai_web_daily = 2 where workspace_id = $1::uuid`, [W]);
    eq([await use(), await use(), await use(), await use()], [1, 0, null, null], "two a day"); eq((await one(`select used from public.crm_research where workspace_id = $1::uuid`, [W]))!.used, 2, "counted no further");
    ok(/permission denied/.test(await err(rpc(O, "crm_use_research", { p_ws: W }))), "the server's own");
  });

  // ---------- speed ----------
  await test(`${tag}: twenty thousand records: renaming them all, and looking for duplicates in them, are a few seconds; for one, a blink`, async () => {
    const o = await newObject("Unit"), [code] = await newAttr(o, { title: "Code", type: "text" }), [mail] = await newAttr(o, { title: "Mail", type: "email", multi: true });
    await pg.query(`with r as (insert into public.crm_records (workspace_id, object_id, name, "values") select $1::uuid, $2::uuid, 'Unit ' || g, jsonb_build_object($3::text, 'Unit ' || g, $4::text, 'C' || g, $5::text, jsonb_build_array('u' || (g % 19000) || '@big.example')) from generate_series(1, 20000) g returning id, name)
      insert into public.crm_search_index (record_id, workspace_id, object_id, name) select id, $1::uuid, $2::uuid, lower(name) from r`, [W, o.id, attr["units.name"].id, code.id, mail.id]);
    await pg.query(`analyze public.crm_records`); await pg.query(`analyze public.crm_search_index`);
    const timed = async (what: string, most: number, f: () => Promise<unknown>) => { const t0 = Date.now(), got = await f(), ms = Date.now() - t0; ok(ms < most, `${what}: ${ms} ms, wanted under ${most}`); console.log(`    ${what}: ${ms} ms`); return got; };
    const found = await timed("duplicates of all", 15000, () => rpc(M, "crm_find_duplicates", { p_ws: W, p_object: o.id, p_limit: 500 })) as Row[]; eq(found.length, 500, "found");
    const one_ = found[0].b; eq((await timed("duplicates of one", 1500, () => rpc(M, "crm_find_duplicates", { p_ws: W, p_object: o.id, p_record: one_ })) as Row[]).length, 1, "its other");
    await timed("renaming all", 30000, () => rpc(O, "crm_save_object", { p_ws: W, p_object: { id: o.id, nameAttribute: code.id } }));
    eq(await num(`select count(*) from public.crm_records r join public.crm_search_index s on s.record_id = r.id where r.object_id = '${o.id}' and r.name like 'C%' and s.name like 'c%'`), 20000, "all of them");
    await rpc(O, "crm_delete_object", { p_id: o.id });
  });
}
