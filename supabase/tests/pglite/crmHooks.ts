// ============================================================
// KANBO — 0062's webhooks (section 15b) against the real migrations (PGlite),
// with the real dispatcher (webhookDispatch.ts) doing the sending: which events
// a change makes, once for each save; ids only; the filters; what an endpoint's
// owner can't open never reaches it, nor what they've lost since; tasks about
// records; deleting, merging, workspaces; nothing slower with
// nobody listening; the undo and back. Mode 0062w.
// ============================================================
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runDispatch } from "../../functions/_shared/api/webhookDispatch.ts";
import { ALL_WEBHOOK_EVENTS, CRM_WEBHOOK_EVENTS, WEBHOOK_EVENTS } from "../../functions/_shared/api/webhooks.ts";
import { applyFile, asPerson as asPersonRaw, makeUser, type Pg } from "./harness.ts";
import type { Checks } from "./projectAccess.ts";

type Row = Record<string, any>; // deno-lint-ignore-line no-explicit-any
const FILE = "0062_crm.sql";
const HOOKED = "https://hooks.example.com/";

export async function crmHooksSuite(pg: Pg, t: Checks, label = "", undo = false): Promise<void> {
  const { ok } = t;
  let clean = async () => {};
  const test = (name: string, fn: () => Promise<void>) => t.test(name, async () => { await clean(); await fn(); });
  const sorted = (x: any): any => Array.isArray(x) ? x.map(sorted) : x && typeof x === "object" && !(x instanceof Date) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, sorted(x[k])])) : x; // deno-lint-ignore-line no-explicit-any
  const eq = (a: unknown, b: unknown, what?: string) => t.eq(sorted(a), sorted(b), what);
  const tag = `${label ? `${label} ` : ""}0062w`;
  const all = async <T = Row>(sql: string, p: unknown[] = []) => (await pg.query<T>(sql, p)).rows;
  const one = async <T = Row>(sql: string, p: unknown[] = []) => (await all<T>(sql, p))[0];
  const num = async (sql: string, p: unknown[] = []) => Number((await one<{ n: number }>(`select (${sql})::int as n`, p)).n);
  const as = <T = Row>(who: string, sql: string, p: unknown[] = []) => asPersonRaw<T>(pg, who, sql, p);
  const err = async (pr: Promise<unknown>): Promise<string> => { try { await pr; return "ok"; } catch (e) { return String((e as Error).message); } };
  const said = async (pr: Promise<unknown>, re: RegExp, what: string) => { const m = await err(pr); ok(re.test(m), `${what}: wanted ${re}, got "${m}"`); };
  const js = JSON.stringify;

  if (!(await one<{ ok: boolean }>(`select to_regclass('public.crm_records') is not null as ok`)).ok) {
    eq((await one<{ x: string[] }>(`select public.webhook_event_names() as x`)).x.some((e) => (CRM_WEBHOOK_EVENTS as readonly string[]).includes(e)), false, "none of them before 0062");
    await applyFile(pg, FILE);
  }

  // ---------- the people ----------
  const stamp = `${Date.now() % 1e6}${label.replace(/\W/g, "")}`;
  const person = async (n: string) => { const u = await makeUser(pg, `hook.${n}.${stamp}@example.org`.toLowerCase(), n); await pg.query(`update public.profiles set approved = true, suspended = false, first_name = $2 where id = $1::uuid`, [u, n]); return u; };
  const O = await person("Olive"), A = await person("Ada"), M = await person("Max"), N = await person("Nia"), G = await person("Gus"), X = await person("Xan");
  const space = async (owner: string, name: string) => (await one<{ id: string }>(`insert into public.workspaces (name, owner_id) values ($2, $1::uuid) returning id::text as id`, [owner, `${name} ${stamp}`])).id;
  const W = await space(O, "Hooks"), W2 = await space(X, "Others");
  const join_ = async (ws: string, u: string, r: string) => {
    await pg.query(`delete from public.workspace_members where workspace_id = $1::uuid and user_id = $2::uuid`, [ws, u]);
    await pg.query(`insert into public.workspace_members (workspace_id, user_id, email, name, role, status) select $1::uuid, $2::uuid, p.email, p.first_name, $3, 'active' from public.profiles p where p.id = $2::uuid`, [ws, u, r]);
  };
  await join_(W, O, "owner"); await join_(W, A, "admin"); await join_(W, M, "member"); await join_(W, N, "member"); await join_(W, G, "guest"); await join_(W2, X, "owner");
  await as(M, `select public.crm_start($1::uuid)`, [W]); await as(X, `select public.crm_start($1::uuid)`, [W2]);
  const obj = async (ws: string, slug: string) => (await one<{ id: string }>(`select id::text as id from public.crm_objects where workspace_id = $1::uuid and slug = $2`, [ws, slug])).id;
  const attr = async (o: string, slug: string) => (await one<{ id: string }>(`select id::text as id from public.crm_attributes where object_id = $1::uuid and slug = $2`, [o, slug])).id;
  const people = await obj(W, "people"), companies = await obj(W, "companies"), pName = await attr(people, "name"), pJob = await attr(people, "job_title"), pCompany = await attr(people, "company"), cName = await attr(companies, "name");
  const save = async (who: string, o: string, rows: Row[], ws = W): Promise<string[]> => (await as<{ r: Row }>(who, `select public.crm_save_records($1::uuid, $2::uuid, $3::jsonb) as r`, [ws, o, js(rows)]))[0].r.saved.map((x: Row) => x.id);
  const del = (who: string, ids: string[]) => as(who, `select public.crm_delete_records($1::uuid, $2::uuid[])`, [W, ids]);
  const saveList = async (who: string, l: Row) => (await as<{ r: Row }>(who, `select public.crm_save_list($1::uuid, $2::jsonb) as r`, [W, js(l)]))[0].r;
  const entries = async (who: string, l: string, rows: Row[]) => (await as<{ r: Row }>(who, `select public.crm_save_entries($1::uuid, $2::jsonb) as r`, [l, js(rows)]))[0].r;
  const task = async (who: string, x: Row) => (await as<{ r: Row }>(who, `select public.crm_save_task($1::uuid, $2::jsonb) as r`, [W, js(x)]))[0].r.id as string;
  const hook = async (who: string, x: Row, ws = W): Promise<Row> => (await as<{ r: Row }>(who, `select public.crm_save_webhook($1::uuid, $2::jsonb) as r`, [ws, js(x)]))[0].r;
  const forget = clean = async () => { await pg.exec(`delete from public.crm_webhook_queue; delete from public.webhook_outbox; delete from public.webhooks;`); };

  // ---------- the dispatcher, its post kept here instead of sent ----------
  type Sent = { to: string; type: string; workspaceId: string; data: Row; raw: string };
  const service = { query: async <T,>(sql: string, p: readonly unknown[] = []) => (await pg.query<T>(sql, p as unknown[])).rows };
  const dispatch = async (status = 200): Promise<Sent[]> => {
    const out: Sent[] = []; const lines: string[] = [];
    await runDispatch({ service, resolve: async () => ["93.184.216.34"], log: (l) => lines.push(l), send: async (target, _h, body) => { const e = JSON.parse(body); out.push({ to: target.path.slice(1), type: e.type, workspaceId: e.workspaceId, data: e.data, raw: body }); return { status, reason: "" }; } }, { concurrency: 2 });
    eq(lines.filter((l) => /held|failed:|holding|couldn't/.test(l)), [], "the dispatcher had no trouble");
    return out;
  };
  const got = (s: Sent[], to: string) => s.filter((x) => x.to === to).map((x) => x.type).sort();
  await forget();

  // ---------- what an endpoint may ask for ----------
  await test(`${tag}: an endpoint can listen for the CRM's events, with the rest or alone; the app's list is the database's`, async () => {
    const names = (await one<{ x: string[] }>(`select public.webhook_event_names() as x`)).x;
    eq([...names].sort(), [...ALL_WEBHOOK_EVENTS].sort(), "all of them, each once");
    eq((await one<{ x: string[] }>(`select public.crm_webhook_names() as x`)).x, [...CRM_WEBHOOK_EVENTS], "the CRM's");
    const h = await hook(M, { url: `${HOOKED}all`, events: [...ALL_WEBHOOK_EVENTS], description: "Everything", objectIds: [people], listIds: [] });
    ok(/^whsec_/.test(h.secret), "its secret, once"); eq([h.events.length, h.object_ids, h.list_ids, h.can_manage], [19, [people], [], true], "as saved");
    const again = await hook(M, { id: h.id, description: "Still everything" });
    eq([again.description, again.object_ids, again.events.length, "secret" in again], ["Still everything", [people], 19, false], "what isn't sent stays, and no secret");
    eq((await hook(M, { id: h.id, objectIds: [] })).object_ids, [], "all of them again"); eq(await num(`select count(*) from public.crm_webhook_filters`), 0, "nothing kept for that");
    await said(as(M, `select public.create_webhook(null, '${HOOKED}me', array['record.created'])`), /webhooks_shape/, "a personal endpoint");
    await said(hook(M, { url: "http://nope", events: ["record.created"] }), /^invalid url/, "a bad address"); await said(hook(M, { url: `${HOOKED}x`, events: [] }), /^invalid events/, "no events"); await said(hook(M, { url: `${HOOKED}x`, events: ["record.exploded"] }), /^invalid events/, "an unknown event");
    await forget();
  });
  await test(`${tag}: who may add, change and read one: the team its own, admins all, nobody else any`, async () => {
    const h = await hook(M, { url: `${HOOKED}mine`, events: ["record.created"], objectIds: [people] });
    for (const u of [G, X]) { await said(hook(u, { url: `${HOOKED}x`, events: ["record.created"] }), /^CRM_FORBIDDEN /, "outsiders adding"); await said(as(u, `select public.crm_webhook_filters_of($1::uuid)`, [W]), /^CRM_FORBIDDEN /, "outsiders reading"); }
    await said(hook(N, { id: h.id, objectIds: [] }), /^CRM_NOT_FOUND /, "a teammate's"); await said(hook(X, { id: h.id, objectIds: [] }, W2), /^CRM_NOT_FOUND /, "another workspace's");
    const read = async (u: string) => (await as<{ r: Row[] }>(u, `select public.crm_webhook_filters_of($1::uuid) as r`, [W]))[0].r;
    eq([await read(M), await read(N)], [[{ webhook_id: h.id, object_ids: [people], list_ids: [] }], []], "whose filters you see"); eq((await read(A)).length, 1, "an admin");
    eq((await hook(A, { id: h.id, objectIds: [companies] })).object_ids, [companies], "an admin changing it");
    const theirs = await obj(W2, "people"); await said(hook(M, { id: h.id, objectIds: [theirs] }), /^CRM_NOT_FOUND /, "another workspace's object"); await said(hook(M, { id: h.id, objectIds: Array.from({ length: 101 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`) }), /^CRM_LIMIT /, "too many");
    for (const q of [`select * from public.crm_webhook_filters`, `select * from public.crm_webhook_queue`, `insert into public.crm_webhook_queue default values`, `select public.crm_webhook_feed(1)`, `select * from public.crm_webhook_check('{}')`, `select public.crm_webhook_put('${W}', 'record.created', '${people}', '${people}', '${people}', null, null, null, 'x')`, `select public.crm_webhook_wanted('${W}')`, `select public.crm_webhook_may('${O}', '${W}', 'record.deleted', '{}')`]) {
      await said(as(O, q), /permission denied/, `the owner: ${q}`);
    }
    await forget();
  });

  // ---------- what a change makes ----------
  await test(`${tag}: adding, changing, deleting, lists and notes: one event for each save, ids only`, async () => {
    await hook(M, { url: `${HOOKED}max`, events: [...CRM_WEBHOOK_EVENTS] });
    const [c] = await save(M, companies, [{ values: { [cName]: "Zebra Holdings" } }]);
    const [p] = await save(M, people, [{ values: { [pName]: "Quentin Secretive", [pJob]: "Buyer", [pCompany]: [c] } }]);
    let s = await dispatch();
    eq(s.map((x) => [x.type, x.data.id]).filter(([k]) => k === "record.created").map((x) => x[1]).sort(), [c, p].sort(), "both, once each");
    ok(s.every((x) => x.workspaceId === W && x.data.changedBy === M && x.data.source === "person"), "who and where");
    const back = s.filter((x) => x.type === "record.updated"); ok(back.length === 1 && back[0].data.id === c && back[0].data.attributeIds.length === 1, `the company's own list of people moved with it: ${js(back)}`);
    await save(M, people, [{ id: p, values: { [pName]: "Quentin Altered", [pJob]: "Head Buyer" } }]);
    s = await dispatch();
    eq(s.map((x) => ({ ...x.data, attributeIds: [...x.data.attributeIds].sort() })), [{ object: "crm_record", id: p, objectId: people, attributeIds: [pName, pJob].sort(), changedBy: M, source: "person" }], "two values, one event");
    await save(M, people, [{ id: p, values: { [pJob]: "Head Buyer" } }]); eq((await dispatch()).length, 0, "the same again is no change");
    const l = await saveList(M, { name: "Hush pipeline", objectId: people }); const stage = await rowOf(l.id);
    const e = (await entries(M, l.id, [{ recordId: p, values: {} }]))[0].id;
    s = await dispatch(); eq(s.map((x) => [x.type, x.data]), [["entry.added", { object: "crm_entry", id: e, objectId: people, recordId: p, listId: l.id, changedBy: M, source: "person" }]], "added to a list");
    await entries(M, l.id, [{ id: e, values: { [stage]: "Warm words" } }]); s = await dispatch(); eq(s.map((x) => [x.type, x.data.id, x.data.attributeIds]), [["entry.updated", e, [stage]]], "its own value");
    await as(M, `select public.crm_delete_entries($1::uuid, $2::uuid[])`, [l.id, [e]]); s = await dispatch(); eq(s.map((x) => [x.type, x.data.id, x.data.recordId]), [["entry.removed", e, p]], "taken off");
    const note = (await as<{ id: string }>(M, `insert into public.crm_notes (workspace_id, record_id, title, text) values ($1::uuid, $2::uuid, 'Whispered title', 'Whispered words') returning id::text as id`, [W, p]))[0].id;
    s = await dispatch(); eq(s.map((x) => [x.type, x.data]), [["note.created", { object: "crm_note", id: note, objectId: people, recordId: p, changedBy: M, source: "person" }]], "a note");
    await as(M, `insert into public.crm_notes (workspace_id, title) values ($1::uuid, 'About nobody')`, [W]); eq((await dispatch()).length, 0, "a note about no record");
    await del(M, [p]); s = await dispatch(); eq(s.filter((x) => x.type === "record.deleted").map((x) => x.data), [{ object: "crm_record", id: p, objectId: people, changedBy: M, source: "person" }], "gone");
    const kept = (await all<{ x: string }>(`select payload::text as x from public.webhook_outbox`)).map((r) => r.x).join("\n");
    for (const word of ["Quentin", "Zebra", "Buyer", "Hush", "Warm", "Whispered"]) ok(!kept.includes(word), `"${word}" isn't kept anywhere`);
    eq(await num(`select count(*) from public.crm_webhook_queue`), 0, "nothing left waiting"); await forget();
  });
  async function rowOf(list: string) {
    return (await as<{ r: Row[] }>(M, `select public.crm_save_attribute($1::uuid, $2::jsonb) as r`, [W, js({ listId: list, title: "Mood", type: "text" })]))[0].r[0].id as string;
  }
  await test(`${tag}: one that listens only for edits isn't told of a new record's first values; events it didn't choose don't come`, async () => {
    await hook(M, { url: `${HOOKED}edits`, events: ["record.updated", "entry.updated"] });
    const l = await saveList(M, { name: "Edits", objectId: people }), mood = await rowOf(l.id);
    const [p] = await save(M, people, [{ values: { [pName]: "New" } }]); const e = (await entries(M, l.id, [{ recordId: p, values: { [mood]: "Fine" } }]))[0].id;
    eq((await dispatch()).length, 0, "nothing for the adding");
    await save(M, people, [{ id: p, values: { [pName]: "Newer" } }]); await entries(M, l.id, [{ id: e, values: { [mood]: "Better" } }]); await del(M, [p]);
    // (deleted before anything went: there's nothing to read any more, so nothing is said of it)
    eq((await dispatch()).length, 0, "an edit to what's gone since"); await forget();
  });
  await test(`${tag}: merging: the one that stays has changed, the one that went is deleted, and says into which`, async () => {
    const [a, b] = await save(M, people, [{ values: { [pName]: "Keep" } }, { values: { [pName]: "Drop", [pJob]: "Chef" } }]);
    await hook(M, { url: `${HOOKED}merge`, events: ["record.updated", "record.deleted"] });
    await as(M, `select public.crm_merge_records($1::uuid, $2::uuid, '{}'::jsonb)`, [a, b]);
    const s = await dispatch(); eq(s.map((x) => [x.type, x.data.id, x.data.mergedInto ?? null]).sort(), [["record.deleted", b, a], ["record.updated", a, null]], "both"); await del(M, [a]); await forget();
  });
  await test(`${tag}: filters: only these objects' records and notes, only these lists' entries; what they name going never opens it to all`, async () => {
    const l1 = await saveList(M, { name: "One", objectId: people }), l2 = await saveList(M, { name: "Two", objectId: people });
    const h = await hook(M, { url: `${HOOKED}some`, events: ["record.created", "entry.added", "note.created"], objectIds: [companies], listIds: [l1.id] });
    const [p] = await save(M, people, [{ values: { [pName]: "P" } }]), [c] = await save(M, companies, [{ values: { [cName]: "C" } }]);
    for (const r of [p, c]) await as(M, `insert into public.crm_notes (workspace_id, record_id, title) values ($1::uuid, $2::uuid, 'n')`, [W, r]);
    for (const l of [l1, l2]) await entries(M, l.id, [{ recordId: p, values: {} }]);
    const s = await dispatch(); eq(s.map((x) => [x.type, x.data.listId ?? x.data.recordId ?? x.data.id]).sort(), [["entry.added", l1.id], ["note.created", c], ["record.created", c]], "only what was asked for");
    await as(M, `select public.crm_delete_list($1::uuid)`, [l1.id]); await entries(M, l2.id, [{ recordId: (await save(M, people, [{ values: { [pName]: "Q" } }]))[0], values: {} }]);
    eq((await dispatch()).length, 0, "its only list has gone"); eq((await hook(M, { id: h.id, description: "x", listIds: [l1.id] })).list_ids, [l1.id], "and saving the form as it was keeps it");
    await forget();
  });

  // ---------- who may know ----------
  await test(`${tag}: what an endpoint's owner can't open never reaches it, is never kept for it, and stops the moment they lose it`, async () => {
    const secret = (await as<{ r: Row }>(A, `select public.crm_save_object($1::uuid, $2::jsonb) as r`, [W, js({ singular: "Offer", plural: "Offers", access: { workspace: 0, members: { [N]: 1 } } })]))[0].r.id, sName = await attr(secret, "name");
    const shut = await saveList(A, { name: "Board only", objectId: people, access: { workspace: 0, members: {} } }), ofSecret = await saveList(A, { name: "Offers list", objectId: secret, access: { workspace: 3 } });
    const mh = await hook(M, { url: `${HOOKED}max`, events: [...CRM_WEBHOOK_EVENTS] }), nh = await hook(N, { url: `${HOOKED}nia`, events: [...CRM_WEBHOOK_EVENTS] }); await hook(A, { url: `${HOOKED}ada`, events: [...CRM_WEBHOOK_EVENTS] });
    await said(hook(M, { id: mh.id, objectIds: [secret] }), /^CRM_NOT_FOUND /, "naming it in a filter"); await said(hook(M, { id: mh.id, listIds: [shut.id] }), /^CRM_NOT_FOUND /, "or the list");
    const [r] = await save(A, secret, [{ values: { [sName]: "Buy them" } }]), [p] = await save(A, people, [{ values: { [pName]: "Open" } }]);
    await entries(A, shut.id, [{ recordId: p, values: {} }]); await entries(A, ofSecret.id, [{ recordId: r, values: {} }]); await as(A, `insert into public.crm_notes (workspace_id, record_id, title) values ($1::uuid, $2::uuid, 'n')`, [W, r]);
    let s = await dispatch();
    eq([got(s, "max"), got(s, "nia"), got(s, "ada")], [["record.created"], ["entry.added", "note.created", "record.created", "record.created"], ["entry.added", "entry.added", "note.created", "record.created", "record.created"]], "each what they can open");
    eq(await num(`select count(*) from public.webhook_outbox o where o.webhook_id = $1::uuid and o.payload::text like $2`, [mh.id, `%${secret}%`]), 0, "Max's log has nothing of it");
    // handed on, not sent yet: then Nia loses the object
    await save(A, secret, [{ id: r, values: { [sName]: "Buy them now" } }]); await pg.query(`select public.crm_webhook_feed(500)`); await pg.query(`select public.webhook_claim_outbox(500)`);
    await as(A, `select public.crm_save_object($1::uuid, $2::jsonb)`, [W, js({ id: secret, access: { workspace: 0, members: {} } })]);
    s = await dispatch(); eq([got(s, "nia"), got(s, "ada")], [[], ["record.updated"]], "asked again at the door");
    eq(await one(`select d.state, d.error from public.webhook_deliveries d where d.webhook_id = $1::uuid and d.event = 'record.updated'`, [nh.id]), { state: "failed", error: "not sent: no longer visible" }, "and the log says so");
    eq(await one(`select active, failure_count from public.webhooks where id = $1::uuid`, [nh.id]), { active: true, failure_count: 0 }, "not counted against it");
    // and a retry: the first try failed, access went, the second doesn't go
    await save(M, people, [{ id: p, values: { [pJob]: "x" } }]); eq(got(await dispatch(500), "nia"), ["record.updated"], "tried once");
    await as(A, `select public.crm_save_object($1::uuid, $2::jsonb)`, [W, js({ id: people, access: { workspace: 0, members: { [M]: 3 } } })]); await pg.query(`update public.webhook_deliveries set next_attempt_at = now() where state = 'pending'`);
    s = await dispatch(); eq([got(s, "nia"), got(s, "max")], [[], ["record.updated"]], "a retry asks too");
    await del(A, [r]); s = await dispatch(); eq([got(s, "max"), got(s, "nia"), got(s, "ada").includes("record.deleted")], [[], [], true], "nor its going");
    await as(A, `select public.crm_save_object($1::uuid, $2::jsonb)`, [W, js({ id: people, access: { workspace: 3, members: {} } })]); await forget();
  });
  await test(`${tag}: someone who's made a guest, or leaves, hears nothing more; another workspace never does`, async () => {
    const T_ = await person("Tam"); await join_(W, T_, "member");
    await hook(T_, { url: `${HOOKED}tam`, events: ["record.created"] }); await hook(X, { url: `${HOOKED}xan`, events: ["record.created"] }, W2);
    await save(M, people, [{ values: { [pName]: "One" } }]); let s = await dispatch(); eq([got(s, "tam"), got(s, "xan")], [["record.created"], []], "while they're here");
    await save(M, people, [{ values: { [pName]: "Two" } }]); await join_(W, T_, "guest"); s = await dispatch(); eq(s, [], "a guest"); await forget();
  });
  await test(`${tag}: a task about records is an ordinary task: the whole team's endpoints hear of it, and none hears which records they are`, async () => {
    const secret = (await as<{ r: Row }>(A, `select public.crm_save_object($1::uuid, $2::jsonb) as r`, [W, js({ singular: "Case", plural: "Cases", access: { workspace: 0, members: {} } })]))[0].r.id, name = await attr(secret, "name");
    const [r] = await save(A, secret, [{ values: { [name]: "The case" } }]), evs = ["task.created", "task.updated", "task.deleted", "comment.created"];
    for (const [who, to] of [[M, "max"], [A, "ada"]]) await as(who, `select public.create_webhook($1::uuid, $2, $3::text[])`, [W, `${HOOKED}${to}`, evs]);
    const id = await task(A, { title: "Ring them", recordIds: [r] }); let s = await dispatch(); const ids = (to: string, type: string) => s.filter((x) => x.to === to && x.type === type).map((x) => x.data.id);
    eq([ids("max", "task.created"), ids("ada", "task.created")], [[id], [id]], "created"); eq([js(s).includes(r), js(s).includes("The case")], [false, false], "nor its record");
    await as(A, `insert into public.comments (task_id, user_id, author_name, body) values ($1::uuid, $2::uuid, 'Ada', 'Well?')`, [id, A]); s = await dispatch(); eq([got(s, "max").includes("comment.created"), got(s, "ada").includes("comment.created")], [true, true], "a comment on it");
    await as(A, `select public.crm_delete_task($1::uuid, $2::uuid)`, [W, id]); s = await dispatch(); eq([got(s, "max"), got(s, "ada")], [["task.deleted"], ["task.deleted"]], "its going"); await forget();
  });

  // ---------- nobody listening, and a lot at once ----------
  await test(`${tag}: nobody listening: nothing is kept, and one look per save however big it is`, async () => {
    const plan = async () => {
      const t0 = Date.now(); await save(M, people, Array.from({ length: 200 }, (_, i) => ({ values: { [pName]: `Fast ${i}`, [pJob]: "x" } }))); return Date.now() - t0;
    };
    await plan(); eq(await num(`select count(*) from public.crm_webhook_queue`), 0, "nothing kept");
    await as(M, `select public.create_webhook($1::uuid, $2, array['task.created'])`, [W, `${HOOKED}tasks`]); const off = await hook(M, { url: `${HOOKED}off`, events: ["record.created"] }); await hook(M, { id: off.id, active: false });
    await plan(); eq(await num(`select count(*) from public.crm_webhook_queue`), 0, "nor for endpoints that chose something else, or are off");
    ok(/current_setting\('kanbo.crm_webhooks'/.test((await one(`select pg_get_triggerdef(oid) as d from pg_trigger where tgname = 'crm_w_change'`)).d), "the rest of the save doesn't even call it");
    await forget();
  });
  await test(`${tag}: hundreds at once: one event each, in order, within the time a save has; a bad moment in the queue never stops a save`, async () => {
    await hook(M, { url: `${HOOKED}bulk`, events: [...CRM_WEBHOOK_EVENTS] });
    const t0 = Date.now(); const ids = await save(M, people, Array.from({ length: 200 }, (_, i) => ({ values: { [pName]: `Bulk ${i}`, [pJob]: "x" } }))); ok(Date.now() - t0 < 15000, `took ${Date.now() - t0} ms`);
    const queued = await all<{ e: string; s: string }>(`select event as e, subject::text as s from public.crm_webhook_queue order by id`); eq([queued.length, queued.every((q) => q.e === "record.created"), queued.map((q) => q.s)], [200, true, ids], "one each");
    eq(await num(`select public.crm_webhook_feed(150)`), 150, "a page at a time"); eq(await num(`select public.crm_webhook_feed(150)`), 50, "the rest"); eq(await num(`select public.crm_webhook_feed(150)`), 0, "and no more");
    eq((await one(`select count(*)::int as n, bool_and(o.created_at >= p) as x from (select o.created_at, lag(o.created_at, 1, '-infinity') over (order by d.next_attempt_at, d.id) as p from public.webhook_deliveries d join public.webhook_outbox o on o.id = d.outbox_id where d.state = 'pending') o`)), { n: 200, x: true }, "handed on, due in the order they happened");
    eq(await num(`select count(*) from public.webhook_outbox where processed_at is null`), 0, "without a place in the queue Kanbo's own events wait in"); await pg.exec(`delete from public.webhook_outbox`);
    await pg.exec(`alter table public.crm_webhook_queue add constraint broken check (false) not valid`);
    try { eq((await save(M, people, [{ values: { [pName]: "Saved anyway" } }])).length, 1, "saved"); } finally { await pg.exec(`alter table public.crm_webhook_queue drop constraint broken`); }
    await forget();
  });
  await test(`${tag}: twenty thousand waiting for one endpoint is the most: the rest isn't kept, and others still get theirs`, async () => {
    const h = await hook(M, { url: `${HOOKED}full`, events: ["record.created"] }); const h2 = await hook(A, { url: `${HOOKED}fine`, events: ["record.created"] });
    await pg.query(`with o as (insert into public.webhook_outbox (workspace_id, webhook_id, event, payload, processed_at) select $1::uuid, $2::uuid, 'record.created', '{}'::jsonb, now() from generate_series(1, 20000) returning id) insert into public.webhook_deliveries (webhook_id, outbox_id, event) select $2::uuid, id, 'record.created' from o`, [W, h.id]);
    await save(M, people, [{ values: { [pName]: "One more" } }]); await pg.query(`select public.crm_webhook_feed(500)`);
    eq((await all(`select d.webhook_id::text as w from public.webhook_deliveries d join public.webhook_outbox o on o.id = d.outbox_id where o.payload <> '{}'::jsonb`)).map((x) => x.w), [h2.id], "only the other's"); await forget();
  });
  await test(`${tag}: a page of changes nobody may hear of doesn't hold up what comes after it`, async () => {
    await hook(M, { url: `${HOOKED}firms`, events: ["record.created"], objectIds: [companies] });
    await pg.query(`insert into public.crm_webhook_queue (workspace_id, tx, event, subject, object_id, record_id) select $1::uuid, -n, 'record.created', gen_random_uuid(), $2::uuid, gen_random_uuid() from generate_series(1, 1600) n`, [W, people]);
    const [c] = await save(M, companies, [{ values: { [cName]: "Acme" } }]);
    const s = await dispatch(); eq([s.map((x) => x.data.id), await num(`select count(*) from public.crm_webhook_queue`)], [[c], 0], "sent in the same minute"); await forget();
  });
  await test(`${tag}: an endpoint switched off with events on their way hears none of them when it's back on`, async () => {
    const h = await hook(M, { url: `${HOOKED}pause`, events: ["record.created"] });
    await save(M, people, [{ values: { [pName]: "Before" } }]); await pg.query(`select public.crm_webhook_feed(500)`);
    await hook(M, { id: h.id, active: false }); await save(M, people, [{ values: { [pName]: "While off" } }]); eq(await dispatch(), [], "off");
    await hook(M, { id: h.id, active: true }); eq(await dispatch(), [], "back on: nothing old"); const [r] = await save(M, people, [{ values: { [pName]: "After" } }]);
    eq((await dispatch()).map((x) => x.data.id), [r], "what's new"); await forget();
  });
  await test(`${tag}: the delivery log of an endpoint that listens for the CRM is only for whoever manages it; the others' as before`, async () => {
    const h = await hook(M, { url: `${HOOKED}log`, events: ["record.created", "task.created"] }); const plain = (await as<{ r: Row }>(M, `select public.create_webhook($1::uuid, $2, array['task.created']) as r`, [W, `${HOOKED}plain`]))[0].r;
    await save(M, people, [{ values: { [pName]: "Logged" } }]); await as(M, `insert into public.tasks (user_id, title, project_id, assignee_id, workspace_id) values ($1::uuid, 'Logged', 'none', '', $2::uuid)`, [M, W]); eq((await dispatch()).length, 3, "sent");
    const log = async (u: string, id: string) => (await as<{ r: Row[] }>(u, `select public.list_webhook_deliveries($1::uuid, 25) as r`, [id]))[0].r.map((x) => x.event).sort();
    for (const u of [M, A]) eq(await log(u, h.id), ["record.created", "task.created"], "Max's own, and an admin");
    eq(await log(N, plain.id), ["task.created"], "somebody else on the team"); await said(log(N, h.id), /webhook not found/, "its log to them");
    await as(M, `select public.update_webhook($1::uuid, null, array['task.created'])`, [h.id]); await said(log(N, h.id), /webhook not found/, "nor once it has stopped listening, while they're in its log");
    await pg.query(`delete from public.webhook_deliveries where event = 'record.created'`); eq(await log(N, h.id), ["task.created"], "then it's like any other");
    for (const u of [G, X]) await said(log(u, plain.id), /webhook not found/, "outsiders"); await forget();
  });
  await test(`${tag}: deleting a workspace takes its filters and what's waiting with it`, async () => {
    const W3 = await space(O, "Closing"); await join_(W3, O, "owner"); await as(O, `select public.crm_start($1::uuid)`, [W3]); const o = await obj(W3, "people");
    await hook(O, { url: `${HOOKED}closing`, events: ["record.created", "record.deleted"], objectIds: [o] }, W3); await save(O, o, [{ values: { [await attr(o, "name")]: "Last" } }], W3);
    eq(await num(`select count(*) from public.crm_webhook_queue where workspace_id = $1::uuid`, [W3]), 1, "waiting");
    await pg.query(`delete from public.workspaces where id = $1::uuid`, [W3]);
    eq(await num(`select (select count(*) from public.crm_webhook_queue where workspace_id = $1::uuid) + (select count(*) from public.crm_webhook_filters where workspace_id = $1::uuid) + (select count(*) from public.webhooks where workspace_id = $1::uuid)`, [W3]), 0, "nothing left"); eq((await dispatch()).length, 0, "nothing sent");
  });

  if (!undo) return;
  await test(`${tag}: the undo: Kanbo's own webhooks and their list are as they were, and putting it back is clean`, async () => {
    const mixed = await hook(M, { url: `${HOOKED}mixed`, events: ["task.created", "record.created"], objectIds: [people] }), only = await hook(M, { url: `${HOOKED}only`, events: ["note.created"] });
    await save(M, people, [{ values: { [pName]: "Waiting" } }]); await pg.query(`select public.crm_webhook_feed(500)`); await pg.query(`select public.webhook_claim_outbox(500)`);
    const logSql = async () => (await one<{ x: string }>(`select prosrc as x from pg_proc where oid = 'public.webhook_can_see(public.webhooks)'::regprocedure`)).x; const logged = await logSql();
    await pg.exec(readFileSync(join(process.cwd(), "supabase", "rollback", "0062_crm_undo.sql"), "utf8"));
    eq([/crm_/.test(logged), /crm_/.test(await logSql())], [true, false], "who opens a log is Kanbo's own rule again");
    eq([...(await one<{ x: string[] }>(`select public.webhook_event_names() as x`)).x].sort(), [...WEBHOOK_EVENTS].sort(), "the list");
    eq(await all(`select id::text as id, events from public.webhooks where id = any ($1::uuid[])`, [[mixed.id, only.id]]), [{ id: mixed.id, events: ["task.created"] }], "one keeps the rest, one had nothing else");
    ok(/>= 1\) AND \(cardinality\(events\) <= 16\)/.test((await one(`select pg_get_constraintdef(oid) as d from pg_constraint where conname = 'webhooks_shape'`)).d), "as many as before");
    eq(await num(`select count(*) from public.webhook_outbox where event like 'record.%' or event like 'entry.%' or event like 'note.%'`), 0, "nothing left to send");
    await said(as(M, `select public.create_webhook($1::uuid, '${HOOKED}late', array['record.created'])`, [W]), /^invalid events/, "and can't be chosen");
    await as(M, `insert into public.tasks (user_id, title, project_id, assignee_id, workspace_id) values ($1::uuid, 'After', 'none', '', $2::uuid)`, [M, W]); eq((await dispatch()).map((x) => x.type), ["task.created"], "the dispatcher goes on without it");
    await applyFile(pg, FILE); await applyFile(pg, FILE); eq((await one<{ x: string[] }>(`select public.webhook_event_names() as x`)).x.length, 19, "and back"); eq(await logSql(), logged, "that rule too");
  });
}
