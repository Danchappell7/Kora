// @vitest-environment node
/* The CRM's API under attack, on the real migrations in PGlite: odd input, what somebody can't see, and what
   an answer must never do quietly (lose text, drop links, page twice). */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { team } from "../crm/serverTestkit.ts";
import { type Answer, caller, crmDatabase, hasPglite, keyFor, type Pg, query, userDb } from "./crmTestkit.ts";

const NUL = "\u0000", HALF = "\ud83d";
const fields = (a: Answer): Record<string, string> => a.body.error?.details?.fields ?? {};

describe.skipIf(!hasPglite)("the CRM's API, attacked", () => {
  let pg: Pg, t: Awaited<ReturnType<typeof team>>, ann: ReturnType<typeof caller>, bob: ReturnType<typeof caller>;
  const as = (who: string, o: Parameters<typeof keyFor>[1] = {}) => caller(userDb(pg), keyFor(t.people[who], o));
  const make = async (object: string, values: Record<string, unknown>) => { const r = await ann("POST", `/crm/objects/${object}/records`, { values }); if (r.status !== 201) throw new Error(JSON.stringify(r.body)); return r.body; };
  const list = (who: typeof ann, object: string, o: Record<string, unknown>) => who("GET", `/crm/objects/${object}/records${query(o)}`);

  beforeAll(async () => {
    pg = await crmDatabase();
    t = await team(pg, { ann: "owner", bob: "member", lee: "member" });
    [ann, bob] = [as("ann"), as("bob")];
    // Bob: people and companies, no deals, and not the "Board" list
    await pg.query("update public.crm_objects set access = $2::jsonb where id = $1::uuid", [t.object("deals"), JSON.stringify({ workspace: 0, members: {} })]);
    await userDb(pg).withUser({ userId: t.people.ann }, async (tx) => {
      for (const [name, object, level] of [["Board", "people", 0], ["Pipeline", "deals", 2], ["Open", "people", 2]] as const) await tx.query("select public.crm_save_list($1::uuid, $2::jsonb)", [t.ws, JSON.stringify({ objectId: t.object(object), name, slug: name.toLowerCase(), access: { workspace: level, members: {} } })]);
    });
    await pg.query("update public.crm_lists set access = '{\"workspace\": 0, \"members\": {}}' where slug = 'board'");
  }, 120_000);
  afterAll(async () => { await pg?.close(); });

  it("characters Postgres can't keep never reach it", async () => {
    const r = await make("people", { name: { first: `Zo${NUL}ë`, last: "Quinn" }, job_title: `Buy${NUL}er ${HALF} \u{1F600}`, primary_location: { city: `Le${NUL}eds` } });
    expect(r.values).toMatchObject({ name: { full: "Zoë Quinn" }, job_title: "Buyer \ufffd \u{1F600}", primary_location: { city: "Leeds" } });
    const n = await ann("POST", `/crm/records/${r.id}/notes`, { title: `T${NUL}`, text: `a${NUL}b ${HALF} c` });
    expect([n.status, n.body.title, n.body.text]).toEqual([201, "T", "ab \ufffd c"]);
    for (const [p, status] of [["/crm/lists/%00", 404], ["/crm/lists/a%00/entries", 404], ["/crm/objects/%00/records", 404], [`/crm/objects/people/records${query({ filter: { $list: NUL } })}`, 400], [`/crm/objects/people/records${query({ filter: { company: `a${NUL}` } })}`, 400], [`/crm/objects/people/records${query({ filter: { job_title: { contains: HALF } } })}`, 200]] as const) expect([p, (await ann("GET", p)).status]).toEqual([p, status]);
    const logo = await ann("POST", "/crm/objects/people/records", { values: { name: "L" }, logoUrl: `https://x.example/${NUL}` });
    expect([logo.status, Object.keys(fields(logo))]).toEqual([422, ["logoUrl"]]);
    expect(Object.keys(fields(await ann("POST", "/crm/objects/people/records", { values: { name: "L" }, logoUrl: "https://localhost/x.png" })))).toEqual(["logoUrl"]);
  });

  it("odd shapes are refused by name", async () => {
    const send = async (values: unknown) => fields(await ann("POST", "/crm/objects/people/records", { values }));
    expect((await send({ name: "A", job_title: "x".repeat(50_100) }))["values.job_title"]).toBe("Job title is too long. Keep it under 50,000 characters.");
    let deep: unknown = "x"; for (let i = 0; i < 1000; i++) deep = [deep];
    expect((await send({ name: "A", job_title: deep }))["values.job_title"]).toContain("nested too deep");
    expect(await send(JSON.parse("{\"__proto__\": 1, \"constructor\": 1}"))).toMatchObject({ "values.constructor": expect.stringContaining("no attribute called") });
    expect((await ann("POST", "/crm/objects/deals/records", { values: { name: "Big", stage: "Lead", owner: "me", value: 1e300 } })).body.error.details.fields["values.value"]).toBe("Value is too large a number.");
    for (const filter of ["null", "[]", "1", "{bad", "\"x\""]) expect([filter, (await list(ann, "people", { filter })).status]).toEqual([filter, 400]);
    for (const limit of ["0", "101", "-1", "1e2", "99999999999999999999"]) expect([limit, (await list(ann, "people", { limit })).status]).toEqual([limit, 400]);
    for (const evil of ["'; drop table public.crm_records; --", "\\", "%", "_", "$1", "a' or '1'='1"]) {
      for (const o of [{ q: evil }, { filter: { $name: { contains: evil } } }, { filter: { job_title: { starts_with: evil } } }, { filter: { job_title: evil } }]) expect([evil, (await list(ann, "people", o)).body.data]).toEqual([evil, []]);
      expect([evil, (await list(ann, "people", { sort: evil })).status]).toEqual([evil, 400]);
      expect((await ann("GET", `/crm/search${query({ q: evil })}`)).status).toBe(200);
    }
  });

  it("a cursor survives any name, and a made-up one is refused", async () => {
    for (let i = 0; i < 3; i++) await make("companies", { name: "\u{1F600}".repeat(70) + i });
    const seen: string[] = [];
    let cursor: string | null = null;
    do { const p: Answer = await list(ann, "companies", { sort: "-$name", limit: 1, ...(cursor ? { cursor } : {}) }); expect(p.status).toBe(200); seen.push(...p.body.data.map((r: { id: string }) => r.id)); cursor = p.body.nextCursor; } while (cursor && seen.length < 10);
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen).toHaveLength((await list(ann, "companies", {})).body.data.length);
    const real = JSON.parse(atob((await list(ann, "companies", { limit: 1 })).body.nextCursor.replace(/-/g, "+").replace(/_/g, "/")));
    const forge = (o: object) => btoa(JSON.stringify({ ...real, ...o })).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    for (const c of ["x", "a".repeat(5000), forge({ k: "'; drop" }), forge({ k: null }), forge({ i: "1" }), forge({ s: "$name" }), forge({ f: "0" })]) expect((await list(ann, "companies", { limit: 1, cursor: c })).status).toBe(400);
  });

  it("hidden records, lists and fields say nothing: filters, sorts, words, links, activity, errors", async () => {
    const p = await make("people", { name: "Shared Person", email_addresses: ["shared@x.example"] });
    const d = await make("deals", { name: "Hush hush", stage: "Lead", owner: "me", value: 98765.25, associated_people: [p.id] });
    for (const l of ["board", "open"]) expect((await ann("POST", `/crm/lists/${l}/entries`, { recordId: p.id })).status).toBe(201);
    const inPipeline = (await ann("POST", "/crm/lists/pipeline/entries", { recordId: d.id })).body, inBoard = (await ann("GET", `/crm/records/${p.id}/entries`)).body.data.find((e: { listSlug: string }) => e.listSlug === "board");
    // the same answer as for things that don't exist
    const none = "0e0e0e0e-0e0e-4e0e-8e0e-0e0e0e0e0e0e", same = async (path: (x: string) => string, hidden: string, made: string, method = "GET", body?: unknown) => {
      const strip = (a: Answer, x: string) => JSON.stringify([a.status, { ...a.body?.error, requestId: null }]).split(x).join("X");
      expect(strip(await bob(method, path(hidden), body), hidden)).toBe(strip(await bob(method, path(made), body), made));
    };
    await same((x) => `/crm/records/${x}`, d.id, none);
    await same((x) => `/crm/records/${x}`, d.id, none, "PATCH", { values: { name: "Mine" } });
    await same((x) => `/crm/entries/${x}`, inPipeline.id, none);
    await same((x) => `/crm/entries/${x}`, inBoard.id, none, "DELETE");
    await same((x) => `/crm/lists/${x}`, "board", "nolist");
    await same((x) => `/crm/lists/${x}/entries`, "pipeline", "nolist");
    await same((x) => `/crm/lists/${x}/entries`, "board", "nolist", "POST", { recordId: p.id });
    await same((x) => `/crm/objects/${x}/records`, "deals", "nokind");
    await same((x) => `/crm/objects/people/records${query({ filter: { $list: x } })}`, "board", "nolist");
    await same((x) => `/crm/objects/people/records${query({ filter: { associated_deals: x } })}`, d.id, none);
    const through = async (p: string) => { const r = await list(bob, "people", { filter: { [p]: "Lead" } }); return JSON.stringify([r.status, r.body.error.details]).split(p).join("X"); };
    expect(await through("associated_deals.stage")).toBe(await through("associated_deals.nothing"));
    expect((await list(bob, "people", { filter: { "associated_deals.value": 98765.25 } })).status).toBe(400);
    const all = JSON.stringify([(await bob("GET", "/crm/lists?include=attributes")).body, (await bob("GET", "/crm/objects?include=attributes")).body, (await bob("GET", `/crm/records/${p.id}/entries`)).body, (await bob("GET", `/crm/records/${p.id}/activity`)).body, (await bob("GET", `/crm/records/${p.id}`)).body, (await bob("GET", `/crm/search${query({ q: "hush" })}`)).body, (await list(bob, "people", { q: "hush" })).body]);
    for (const secret of ["Hush", "98765.25", "Board", "Pipeline", inBoard.id, inPipeline.id]) expect([secret, all.includes(secret)]).toEqual([secret, false]);
    expect((await bob("GET", "/crm/lists")).body.data.map((l: { slug: string }) => l.slug)).toEqual(["open"]);
  });

  it("what GET shows can go straight back: a link you can't see, a teammate who left", async () => {
    const p = await make("people", { name: "Round Trip", owner: t.people.lee });
    const d = await make("deals", { name: "Unseen", stage: "Lead", owner: "me", associated_people: [p.id] });
    await pg.query("delete from public.workspace_members where workspace_id = $1::uuid and user_id = $2::uuid", [t.ws, t.people.lee]);
    const objs = (await bob("GET", "/crm/objects/people")).body.attributes.filter((a: { readOnly: boolean }) => !a.readOnly).map((a: { slug: string }) => a.slug);
    const g = await bob("GET", `/crm/records/${p.id}`), back = Object.fromEntries(Object.entries(g.body.values).filter(([k]) => objs.includes(k)));
    expect(back).toMatchObject({ associated_deals: [{ id: d.id, name: null }], owner: { id: t.people.lee, name: null } });
    const r = await bob("PATCH", `/crm/records/${p.id}`, { values: back });
    expect([r.status, r.body]).toEqual([200, g.body]);
    // but neither can be newly chosen
    const other = await make("people", { name: "Another" });
    expect(Object.keys(fields(await bob("PATCH", `/crm/records/${other.id}`, { values: { associated_deals: [d.id], owner: t.people.lee } }))).sort()).toEqual(["values.associated_deals", "values.owner"]);
  });

  it("a long note keeps every line, in the editor's own document too", async () => {
    const p = await make("people", { name: "Long Note" }), text = Array.from({ length: 5000 }, (_, i) => `l${i}`).join("\n");
    const n = await ann("POST", `/crm/records/${p.id}/notes`, { text });
    expect([n.status, n.body.text]).toEqual([201, text]);
    const { rows: [{ body }] } = await pg.query<{ body: { spans: { text: string }[] }[] }>("select body from public.crm_notes where id = $1::uuid", [n.body.id]);
    expect(body.map((b) => b.spans.map((s) => s.text).join("")).join("\n")).toBe(text);
  });

  it("one save is one line of activity, however long it took, and pages don't split or repeat it", async () => {
    const p = await make("people", { name: "Line By Line" });
    for (let i = 0; i < 3; i++) await ann("PATCH", `/crm/records/${p.id}`, { values: { job_title: `Job ${i}`, description: `About ${i}`, linkedin: `https://linkedin.com/in/x${i}` } });
    // apart in time, as on a busy server
    await pg.query("update public.crm_changes c set at = c.at + (x.n % 3) * interval '7 microseconds' from (select id, row_number() over (order by id) as n from public.crm_changes where record_id = $1::uuid) x where x.id = c.id", [p.id]);
    const all = (await ann("GET", `/crm/records/${p.id}/activity`)).body.data as { type: string; id: string; changes: unknown[] }[];
    expect(all.filter((x) => x.type === "changed").reduce((n, x) => n + x.changes.length, 0)).toBe(10);
    const seen: unknown[] = [];
    let cursor: string | null = null;
    do { const r: Answer = await ann("GET", `/crm/records/${p.id}/activity${query({ limit: 1, ...(cursor ? { cursor } : {}) })}`); seen.push(...r.body.data); cursor = r.body.nextCursor; } while (cursor && seen.length < 50);
    expect(seen).toEqual(all);
  });

  it("a long list of links says what changed, not who stayed", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 12; i++) ids.push((await make("people", { name: `Crew ${i}` })).id);
    const c = await make("companies", { name: "Crew Co", team: ids.slice(0, 11) });
    await ann("PATCH", `/crm/records/${c.id}`, { values: { team: { add: [ids[11]], remove: [ids[0]] } } });
    const [last] = (await ann("GET", `/crm/records/${c.id}/activity${query({ limit: 1 })}`)).body.data;
    expect(last.changes).toMatchObject([{ attribute: "team", from: [{ name: "Crew 0" }], to: [{ name: "Crew 11" }] }]);
  });

  it("two at once: one record, one entry, one winner", async () => {
    const up = () => ann("POST", "/crm/objects/people/records/upsert", { match: "email_addresses", values: { email_addresses: "twice@x.example", name: "Twice" } });
    const [a, b] = await Promise.all([up(), up()]);
    expect([a.body.id === b.body.id, [a.status, b.status].sort()]).toEqual([true, [200, 201]]);
    const once = () => ann("POST", "/crm/lists/open/entries", { recordId: a.body.id, once: true });
    const [c, d] = await Promise.all([once(), once()]);
    expect([c.body.id === d.body.id, [c.status, d.status].sort()]).toEqual([true, [200, 201]]);
    const tag = (await ann("GET", `/crm/records/${a.body.id}`)).headers.get("etag")!, edit = (x: string) => ann("PATCH", `/crm/records/${a.body.id}`, { values: { job_title: x } }, { "If-Match": tag });
    expect((await Promise.all([edit("One"), edit("Two")])).map((r) => r.status).sort()).toEqual([200, 412]);
  });

  it("no write gets past a read-only key, a read-only member, or a key for another workspace", async () => {
    const p = await make("people", { name: "Guarded", job_title: "Before", email_addresses: ["guard@x.example"] });
    const { rows: [{ id: openId }] } = await pg.query<{ id: string }>("select id::text as id from public.crm_lists where slug = 'open' and workspace_id = $1::uuid", [t.ws]);
    await userDb(pg).withUser({ userId: t.people.ann }, async (tx) => { await tx.query("select public.crm_save_attribute($1::uuid, $2::jsonb)", [t.ws, JSON.stringify({ listId: openId, title: "Why", slug: "why", type: "text" })]); });
    const e = (await ann("POST", "/crm/lists/open/entries", { recordId: p.id, values: { why: "Before" } })).body;
    expect(e.values).toEqual({ why: "Before" });
    const writes: [string, string, unknown?][] = [
      ["POST", "/crm/objects/people/records", { values: { name: "Sneaked" } }],
      ["POST", "/crm/objects/people/records/upsert", { match: "email_addresses", values: { email_addresses: "guard@x.example", job_title: "Sneaked" } }],
      ["PATCH", `/crm/records/${p.id}`, { values: { job_title: "Sneaked" } }],
      ["POST", `/crm/records/${p.id}/notes`, { text: "Sneaked" }],
      ["POST", "/crm/lists/open/entries", { recordId: p.id }],
      ["PATCH", `/crm/entries/${e.id}`, { values: { why: "Sneaked" } }],
      ["DELETE", `/crm/entries/${e.id}`],
      ["DELETE", `/crm/records/${p.id}`],
    ];
    const state = async () => JSON.stringify((await pg.query(`select (select count(*) from public.crm_records) r, (select count(*) from public.crm_entries) e, (select count(*) from public.crm_notes) n, (select count(*) from public.crm_changes) c, (select "values"::text || updated_at from public.crm_records where id = '${p.id}') v, (select "values"::text from public.crm_entries where id = '${e.id}') w`)).rows);
    const other = await team(pg, { zed: "owner" });
    await pg.query("insert into public.workspace_members (workspace_id, user_id, email, name, role, status) select $1::uuid, $2::uuid, email, 'Ann Test', 'member', 'active' from public.profiles where id = $2::uuid", [other.ws, t.people.ann]);
    const zed = caller(userDb(pg), keyFor(other.people.zed)), pinned = as("ann", { workspaceId: other.ws }), before = await state();
    for (const [m, path, body] of writes) {
      expect([m, path, (await as("ann", { access: "read" })(m, path, body)).status]).toEqual([m, path, 403]);
      // by id: not there at all for somebody outside, nor for Ann's own key when it's for another workspace
      if (path.includes(p.id) || path.includes(e.id)) for (const who of [zed, pinned]) expect([m, path, (await who(m, path, body)).status]).toEqual([m, path, 404]);
    }
    expect((await zed("POST", "/crm/objects/people/records", { values: { name: "Z", company: p.id } })).status).toBe(422);
    for (const path of [`/crm/records/${p.id}`, `/crm/records/${p.id}/activity`, `/crm/records/${p.id}/notes`, `/crm/records/${p.id}/tasks`, `/crm/records/${p.id}/entries`, `/crm/entries/${e.id}`, `/crm/lists/${e.listId}`]) for (const who of [zed, pinned]) expect([path, (await who("GET", path)).status]).toEqual([path, 404]);
    for (const who of [zed, pinned]) expect((await who("GET", `/crm/search${query({ q: "guarded" })}`)).body.data).toEqual([]);
    expect(await state()).toBe(before);
    // and a member who may only read people and the list
    await pg.query("update public.crm_objects set access = '{\"workspace\": 1, \"members\": {}}' where id = $1::uuid", [t.object("people")]);
    await pg.query("update public.crm_lists set access = '{\"workspace\": 1, \"members\": {}}' where slug = 'open'");
    try {
      expect((await bob("GET", `/crm/records/${p.id}`)).status).toBe(200);
      for (const [m, path, body] of writes) expect([m, path, (await bob(m, path, body)).status]).toEqual([m, path, 403]);
      expect(await state()).toBe(before);
    } finally {
      await pg.query("update public.crm_objects set access = '{\"workspace\": 2, \"members\": {}}' where id = $1::uuid", [t.object("people")]);
      await pg.query("update public.crm_lists set access = '{\"workspace\": 2, \"members\": {}}' where slug = 'open'");
    }
  });

  it("an Idempotency-Key: a refused try leaves nothing, a different body is refused, one key isn't another's", async () => {
    const id = async () => { const { rows: [k] } = await pg.query<{ id: string }>("select gen_random_uuid()::text as id"); await pg.query("insert into public.api_keys (id, user_id, name, prefix, key_hash, access) values ($1::uuid, $2::uuid, 'k', 'kanbo_sk_test', md5($1::text) || md5($1::text), 'write')", [k.id, t.people.ann]); return caller(userDb(pg), { keyId: k.id, userId: t.people.ann, workspaceId: t.ws, access: "write" }); };
    const [one, two] = [await id(), await id()], send = (c: typeof ann, values: object) => c("POST", "/crm/objects/companies/records", { values }, { "Idempotency-Key": "same" });
    const a = await send(one, { name: "Keyed Co" });
    expect(a.status).toBe(201);
    expect((await send(one, { name: "Keyed Co 2" })).status).toBe(422);
    const again = await send(one, { name: "Keyed Co" });
    expect([again.body.id, again.headers.get("location")]).toEqual([a.body.id, a.headers.get("location")]);
    expect((await send(two, { name: "Keyed Co" })).body.id).not.toBe(a.body.id);
    expect((await list(as("ann", { workspaceId: t.ws }), "companies", { q: "keyed co" })).body.data).toHaveLength(2);
    // a refused one makes nothing, says the same again, and holds its key like the rest of the API
    const bad = (values: object) => one("POST", "/crm/objects/companies/records", { values }, { "Idempotency-Key": "bad" });
    for (let i = 0; i < 2; i++) expect(fields(await bad({ name: "Mended Co", nope: 1 }))).toHaveProperty(["values.nope"]);
    expect((await bad({ name: "Mended Co" })).body.error.code).toBe("idempotency_mismatch");
    expect((await list(as("ann", { workspaceId: t.ws }), "companies", { q: "mended" })).body.data).toEqual([]);
  });
});
