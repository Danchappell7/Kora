// @vitest-environment node
/* The CRM's API against the repo's real migrations in PGlite: every request goes through the whole
   pipeline and runs as the key's person under row-level security. */
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { team } from "../crm/serverTestkit.ts";
import { API, APP, type Answer, caller, crmDatabase, hasPglite, keyFor, oldDatabase, makeUser, type Pg, query, userDb } from "./crmTestkit.ts";
import { OUTSIDE_WORKSPACE } from "./core.ts";
import { CRM_GUESTS, CRM_NOT_STARTED, CRM_OFF } from "./crmHandlers.ts";

type T = Awaited<ReturnType<typeof team>>;
type Call = ReturnType<typeof caller>;
const fields = (a: Answer) => a.body.error?.details?.fields ?? {};

describe.skipIf(!hasPglite)("the CRM's API", () => {
  let pg: Pg, t: T, other: T, ann: Call, log: string[] = [];
  const as = (who: string, o: Parameters<typeof keyFor>[1] = {}) => caller(userDb(pg, log), keyFor(t.people[who], o));
  const make = async (object: string, values: Record<string, unknown>) => { const r = await ann("POST", `/crm/objects/${object}/records`, { values }); if (r.status !== 201) throw new Error(JSON.stringify(r.body)); return r.body; };

  beforeAll(async () => {
    pg = await crmDatabase();
    t = await team(pg, { ann: "owner", bob: "member", ro: "member", gus: "guest" });
    other = await team(pg, { zed: "owner" });
    ann = as("ann");
    // Bob can't see deals; Ro can see everything and change nothing
    await pg.query("update public.crm_objects set access = $2::jsonb where id = $1::uuid", [t.object("deals"), JSON.stringify({ workspace: 0, members: { [t.people.ro]: 1 } })]);
    for (const o of ["people", "companies"]) await pg.query("update public.crm_objects set access = $2::jsonb where id = $1::uuid", [t.object(o), JSON.stringify({ workspace: 1, members: { [t.people.bob]: 2 } })]);
  }, 120_000);
  afterAll(async () => { await pg?.close(); });

  it("says what kinds of record there are, with their attributes", async () => {
    const all = await ann("GET", "/crm/objects");
    expect(all.body.data.map((o: { slug: string }) => o.slug)).toEqual(["companies", "people", "deals"]);
    expect(all.body.data[2]).toMatchObject({ object: "crm_object", singular: "Deal", access: "write", url: `${APP}/crm/o/deals` });
    const deal = await ann("GET", "/crm/objects/deals");
    const stage = deal.body.attributes.find((a: { slug: string }) => a.slug === "stage");
    expect(stage).toMatchObject({ type: "status", required: true, multi: false, readOnly: false });
    expect(stage.options.map((o: { title: string }) => o.title)).toEqual(["Lead", "In progress", "Won", "Lost"]);
    expect(stage.options[2].outcome).toBe("won");
    expect(deal.body.attributes.find((a: { slug: string }) => a.slug === "associated_company").objects).toEqual(["companies"]);
    expect((await ann("GET", `/crm/objects/${t.object("people")}`)).body.slug).toBe("people");
    const none = await ann("GET", "/crm/objects/poeple");
    expect(none.status).toBe(404);
    expect(none.body.error.message).toBe('There\'s no kind of record called "poeple" here. Use one of: companies, people, deals.');
  });

  it("creates, reads, changes and deletes a record, by slug", async () => {
    const acme = await make("companies", { name: "Acme", domains: ["https://www.acme.com/about"], categories: [] });
    const r = await ann("POST", "/crm/objects/people/records", { values: { name: "Jane Smith", email_addresses: "Jane@Acme.com", company: "acme.com", owner: "bob@studio1.test".replace("1", /\d+/.exec((await pg.query<{ name: string }>("select name from public.workspaces where id = $1::uuid", [t.ws])).rows[0].name)![0]), phone_numbers: ["07700 900123"] } });
    expect(r.status).toBe(201);
    expect(r.headers.get("location")).toBe(`${API}/crm/records/${r.body.id}`);
    expect(r.body).toMatchObject({
      object: "crm_record", objectSlug: "people", name: "Jane Smith", createdBy: t.people.ann, createdSource: "api", url: `${APP}/crm/o/people/${r.body.id}`,
      values: { name: { first: "Jane", last: "Smith", full: "Jane Smith" }, email_addresses: ["jane@acme.com"], company: { id: acme.id, objectSlug: "companies", name: "Acme" }, phone_numbers: ["+447700900123"], owner: { id: t.people.bob, name: "Bob Test" }, job_title: null, associated_deals: [], last_interaction: null },
    });
    expect(Object.keys(r.body.values)).toHaveLength((await ann("GET", "/crm/objects/people")).body.attributes.length);
    // the link shows from the other side
    expect((await ann("GET", `/crm/records/${acme.id}`)).body.values.team).toEqual([{ id: r.body.id, objectSlug: "people", name: "Jane Smith" }]);

    const p = await ann("PATCH", `/crm/records/${r.body.id}`, { values: { job_title: "Head of Studio", email_addresses: { add: ["jane@home.org"] }, owner: null } });
    expect(p.status).toBe(200);
    expect(p.body.values).toMatchObject({ job_title: "Head of Studio", email_addresses: ["jane@acme.com", "jane@home.org"], owner: null, company: { id: acme.id } });
    expect((await ann("PATCH", `/crm/records/${r.body.id}`, { values: { email_addresses: { remove: ["JANE@acme.com"] } } })).body.values.email_addresses).toEqual(["jane@home.org"]);

    // what GET gives can come straight back
    const g = await ann("GET", `/crm/records/${r.body.id}`);
    expect((await ann("PATCH", `/crm/records/${r.body.id}`, { values: { company: g.body.values.company, name: g.body.values.name } })).body.values).toEqual(g.body.values);

    expect((await ann("DELETE", `/crm/records/${r.body.id}`)).status).toBe(204);
    expect((await ann("GET", `/crm/records/${r.body.id}`)).status).toBe(404);
    expect((await ann("DELETE", `/crm/records/${r.body.id}`)).status).toBe(404);
  });

  it("names the field and says what's allowed", async () => {
    const r = await ann("POST", "/crm/objects/deals/records", { values: { name: "Big one", stage: "Maybe", owner: "nobody@else.com", value: "lots", close_date: "soon", colour: "red", associated_company: "nowhere.com", associated_people: [t.ws] } });
    expect(r.status).toBe(422);
    expect(r.body.error.code).toBe("validation_failed");
    expect(fields(r)["values.stage"]).toBe('"Maybe" isn\'t one of the stages for Stage. Use one of: Lead, In progress, Won, Lost.');
    expect(fields(r)["values.owner"]).toBe('Nobody in this workspace matches "nobody@else.com". Use a teammate\'s email address or id, or "me".');
    expect(fields(r)["values.value"]).toBe('Value takes a number, like 1200.50. "lots" isn\'t one.');
    expect(fields(r)["values.close_date"]).toContain("Expected close takes a date");
    expect(fields(r)["values.colour"]).toContain('This deal has no attribute called "colour". It has: name, stage');
    expect(fields(r)["values.associated_company"]).toBe('Associated company: nothing in Companies matches "nowhere.com". Use a record\'s id or its domains. If it\'s new, create it first, or leave this out.');
    expect(fields(r)["values.associated_people"]).toContain("there's no record with the id");
    // the database's own rules, named the same way
    const need = await ann("POST", "/crm/objects/deals/records", { values: { name: "No owner", stage: "Lead", owner: null } });
    expect(need.status).toBe(422);
    expect(Object.keys(fields(need))).toEqual(["values.owner"]);
    expect((await ann("POST", "/crm/objects/people/records", { values: {} })).status).toBe(422);
    expect(fields(await ann("POST", "/crm/objects/people/records", { name: "Jane" })).name).toContain("Attributes go inside values");
    expect(fields(await ann("POST", "/crm/objects/people/records", { values: { last_interaction: "2026-01-01" } }))["values.last_interaction"]).toContain("worked out by Kanbo");
  });

  it("keeps unique values unique, and says who has it", async () => {
    const a = await make("companies", { name: "Unique Ltd", domains: ["unique.example"] });
    const r = await ann("POST", "/crm/objects/companies/records", { values: { name: "Copy", domains: ["unique.example"] } });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe("conflict");
    expect(r.body.error.details.recordId).toBe(a.id);
    expect(Object.keys(fields(r))).toEqual(["values.domains"]);
  });

  it("creates or updates on a unique attribute", async () => {
    const send = (values: Record<string, unknown>, match = "email_addresses") => ann("POST", "/crm/objects/people/records/upsert", { match, values });
    const one = await send({ email_addresses: ["sam@form.example"], name: "Sam Lee" });
    expect([one.status, one.body.outcome]).toEqual([201, "created"]);
    const two = await send({ email_addresses: ["SAM@form.example", "sam@second.example"], job_title: "Buyer" });
    expect([two.status, two.body.outcome, two.body.id]).toEqual([200, "updated", one.body.id]);
    expect(two.body.values).toMatchObject({ name: { full: "Sam Lee" }, job_title: "Buyer", email_addresses: ["sam@form.example", "sam@second.example"] });
    // without its tag, the same as GET: so If-Match works straight away
    expect(two.headers.get("etag")).toBe((await ann("GET", `/crm/records/${one.body.id}`)).headers.get("etag"));
    expect(fields(await send({ name: "Sam" }))["values.email_addresses"]).toContain("what this is matched on");
    expect(fields(await send({ name: "Sam" }, "job_title")).match).toBe('"job_title" isn\'t an attribute with unique values. Use one of: email_addresses.');
    const bad = await ann("POST", "/crm/objects/people/records/upsert", { match: "email_addresses", values: { email_addresses: ["x@y.example"], company: "nope.example" } });
    expect(bad.status).toBe(422);
    // one address each of two people: the second is taken
    await send({ email_addresses: ["kim@form.example"], name: "Kim" });
    const clash = await send({ email_addresses: ["sam@form.example", "kim@form.example"] });
    expect(clash.status).toBe(409);
    expect(Object.keys(fields(clash))).toEqual(["values.email_addresses"]);
  });

  it("an Idempotency-Key makes one record", async () => {
    // begin and finish are the pipeline's own; here the whole route runs under them
    const { rows: [k] } = await pg.query<{ id: string }>("select gen_random_uuid()::text as id");
    await pg.query("insert into public.api_keys (id, user_id, name, prefix, key_hash, access) values ($1::uuid, $2::uuid, 'k', 'kanbo_sk_test', $3, 'write')", [k.id, t.people.ann, "a".repeat(64)]);
    const call = caller(userDb(pg), { keyId: k.id, userId: t.people.ann, workspaceId: null, access: "write" });
    const go = () => call("POST", "/crm/objects/companies/records", { values: { name: "Once Only" } }, { "Idempotency-Key": "abc" });
    const a = await go(), b = await go();
    expect(a.status).toBe(201);
    expect(b.headers.get("idempotent-replayed")).toBe("true");
    expect(b.body.id).toBe(a.body.id);
    expect((await ann("GET", `/crm/objects/companies/records${query({ q: "once only" })}`)).body.data).toHaveLength(1);
  });

  it("If-Match stops a change over somebody else's", async () => {
    const r = await make("companies", { name: "Etag Co" }), tag = (await ann("GET", `/crm/records/${r.id}`)).headers.get("etag")!;
    const first = await ann("PATCH", `/crm/records/${r.id}`, { values: { description: "One" } }, { "If-Match": tag });
    expect(first.status).toBe(200);
    expect((await ann("PATCH", `/crm/records/${r.id}`, { values: { description: "Two" } }, { "If-Match": tag })).status).toBe(412);
    expect((await ann("DELETE", `/crm/records/${r.id}`, undefined, { "If-Match": tag })).status).toBe(412);
    expect((await ann("DELETE", `/crm/records/${r.id}`, undefined, { "If-Match": first.headers.get("etag")! })).status).toBe(204);
  });

  describe("listing", () => {
    const names = (a: Answer) => a.body.data.map((r: { name: string }) => r.name);
    const deals = (o: Record<string, unknown>) => ann("GET", `/crm/objects/deals/records${query(o)}`);
    let acme: { id: string };
    beforeAll(async () => {
      if (!hasPglite) return;
      acme = await make("companies", { name: "Filter Co", domains: ["filter.example"], primary_location: { city: "Leeds", country: "GB" }, categories: [] });
      const rows: [string, string, number | null, string | null][] = [["Alpha", "Lead", 500, "2026-03-01"], ["Bravo", "Won", 1500, "2026-04-01"], ["Charlie", "Lead", 1500, null], ["Delta", "Lost", null, "2026-05-01"], ["Echo 100%", "In progress", 9000.5, "2026-06-01"]];
      for (const [name, stage, value, close_date] of rows) await make("deals", { name, stage, value, close_date, owner: name === "Alpha" ? t.people.bob : "me", associated_company: name < "C" ? acme.id : null });
    }, 120_000);

    it("filters by every kind of value, in the database", async () => {
      const f = async (filter: unknown) => names(await deals({ filter, sort: "$name" }));
      expect(await f({ stage: "lead" })).toEqual(["Alpha", "Charlie"]);
      expect(await f({ stage: ["Lead", "Won"] })).toEqual(["Alpha", "Bravo", "Charlie"]);
      expect(await f({ stage: { not: "Lead" }, value: { gte: 1500 } })).toEqual(["Bravo", "Echo 100%"]);
      expect(await f({ value: null })).toEqual(["Delta"]);
      expect(await f({ value: { empty: false, lt: 1000 } })).toEqual(["Alpha"]);
      expect(await f({ close_date: { gt: "2026-04-01" } })).toEqual(["Delta", "Echo 100%"]);
      expect(await f({ $or: [{ close_date: { empty: true } }, { owner: t.people.bob }] })).toEqual(["Alpha", "Charlie"]);
      expect(await f({ owner: "me", $name: { contains: "100%" } })).toEqual(["Echo 100%"]);
      expect(await f({ $name: { starts_with: "b" } })).toEqual(["Bravo"]);
      expect(await f({ associated_company: "filter.example" })).toEqual(["Alpha", "Bravo"]);
      expect(await f({ associated_company: { not_in: [acme.id] } })).toEqual(["Charlie", "Delta", "Echo 100%"]);
      expect(await f({ $created_at: { gte: new Date().toISOString().slice(0, 10) } })).toHaveLength(5);
      expect(await f({ $created_at: { lt: "2020-01-01" } })).toEqual([]);
      expect(await f({ $created_by: "me" })).toHaveLength(5);
      expect(names(await ann("GET", `/crm/objects/companies/records${query({ filter: { primary_location: { contains: "leeds" }, domains: "https://filter.example" } })}`))).toEqual(["Filter Co"]);
      expect(names(await ann("GET", `/crm/objects/companies/records${query({ filter: { domains: { contains: "filter" }, last_interaction: null, connection_strength: { empty: true } } })}`))).toEqual(["Filter Co"]);
      expect(names(await ann("GET", `/crm/objects/companies/records${query({ q: "filt co" })}`))).toEqual(["Filter Co"]);
    });

    it("a meeting that was to come and has begun isn't the next one any more: not in the answer, a filter or a sort", async () => {
      const at = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString(), made: Record<string, { id: string }> = {};
      for (const [name, next, last] of [["Began Ltd", -1, -3], ["Soon Ltd", 2, -2], ["Later Ltd", 9, null], ["Never Ltd", null, null]] as const) {
        made[name] = await make("companies", { name, domains: [`${name.slice(0, 5).trim().toLowerCase()}.next.example`] });
        const point = (d: number | null) => (d === null ? null : { at: at(d), kind: "meeting", userId: t.people.bob });
        await pg.query("update public.crm_records set comms = $2::jsonb where id = $1::uuid", [made[name].id, JSON.stringify(Object.fromEntries(Object.entries({ next: point(next), nextMeeting: point(next), last: point(last) }).filter(([, x]) => x)))]);
      }
      const f = async (filter: Record<string, unknown>, sort?: string) => names(await ann("GET", `/crm/objects/companies/records${query({ filter: { $name: { contains: " Ltd" }, ...filter }, ...(sort ? { sort } : {}) })}`)).filter((n) => n in made);
      const values = (await ann("GET", `/crm/records/${made["Began Ltd"].id}`)).body.values;
      expect([values.next_interaction, values.next_meeting]).toEqual([null, null]); expect(values.last_interaction).toMatchObject({ kind: "meeting", person: { id: t.people.bob } });
      expect((await ann("GET", `/crm/records/${made["Soon Ltd"].id}`)).body.values.next_meeting).toMatchObject({ kind: "meeting" });
      expect((await f({ next_meeting: null })).sort()).toEqual(["Began Ltd", "Never Ltd"]);
      expect((await f({ next_interaction: { empty: false } })).sort()).toEqual(["Later Ltd", "Soon Ltd"]);
      expect(await f({ next_meeting: { lt: at(5) } })).toEqual(["Soon Ltd"]);
      expect((await f({ last_interaction: { lt: at(0) } })).sort()).toEqual(["Began Ltd", "Soon Ltd"]);   // (what has been stays as it was)
      expect((await f({}, "next_meeting")).slice(0, 2)).toEqual(["Soon Ltd", "Later Ltd"]);
    });

    it("says what's wrong with a filter or a sort", async () => {
      const bad = async (o: Record<string, unknown>) => { const r = await deals(o); expect(r.status).toBe(400); return fields(r); };
      expect((await bad({ filter: { stage: "Nope" } }))["filter.stage"]).toContain("Use one of: Lead, In progress, Won, Lost.");
      expect((await bad({ filter: { stage: { gt: 1 } } }))["filter.stage"]).toBe("Stage can't be filtered with gt. Use one of: eq, not, in, not_in, empty.");
      expect((await bad({ filter: { stage: { like: "x" } } }))["filter.stage"]).toContain('There\'s no "like"');
      expect((await bad({ filter: { nope: 1 } }))["filter.nope"]).toContain('nothing called "nope"');
      expect((await bad({ filter: "{oops" })).filter).toContain("JSON");
      expect((await bad({ sort: "owner" })).sort).toContain("can't be sorted by Owner");
      expect((await bad({ colour: "red" })).colour).toBe("Unknown query parameter.");
      expect((await bad({ filter: { $and: Array.from({ length: 21 }, () => ({ value: 1 })) } }))).not.toEqual({});
      // a value is only ever a value
      expect((await deals({ filter: { $name: "' or 1=1 --" } })).body.data).toEqual([]);
      expect((await bad({ filter: { "name' or '1'='1": "x" } }))).not.toEqual({});
    });

    it("pages through every order without losing or repeating one", async () => {
      for (const sort of ["-$created_at", "$created_at", "value", "-value", "close_date", "-close_date", "stage", "-stage", "$name", "-name", "$updated_at"]) {
        const seen: string[] = [];
        let cursor: string | null = null, first: string[] = [];
        do {
          const r: Answer = await deals({ sort, limit: 2, ...(cursor ? { cursor } : {}) });
          expect(r.status).toBe(200);
          seen.push(...names(r)); cursor = r.body.nextCursor;
          expect(r.body.hasMore).toBe(cursor !== null);
        } while (cursor && seen.length < 20);
        first = names(await deals({ sort, limit: 100 }));
        expect(seen).toEqual(first);
        expect(new Set(seen).size).toBe(5);
        if (sort === "-value") expect(seen).toEqual(["Echo 100%", ...["Bravo", "Charlie"].sort((a, b) => seen.indexOf(a) - seen.indexOf(b)), "Alpha", "Delta"]);
        if (sort === "stage") expect(seen.at(-1)).toBe("Delta");
      }
      const page = await deals({ sort: "value", limit: 2 });
      expect((await deals({ sort: "-value", limit: 2, cursor: page.body.nextCursor })).status).toBe(400);
      expect((await deals({ cursor: "rubbish" })).status).toBe(400);
    });

    it("reads one page from the database, however many there are", async () => {
      log.length = 0;
      await deals({ filter: { value: { gt: 1 } }, limit: 2 });
      const reads = log.filter((s) => s.includes("crm_records r") && s.includes("order by"));
      expect(reads).toHaveLength(1);
      expect(reads[0]).toMatch(/limit \$\d+::int$/);
    });

    it("searches across kinds, best first, without what the person can't see", async () => {
      const r = await ann("GET", `/crm/search${query({ q: "alpha" })}`);
      expect(r.body.data.map((x: { objectSlug: string; name: string }) => [x.objectSlug, x.name])).toEqual([["deals", "Alpha"]]);
      expect((await as("bob")("GET", `/crm/search${query({ q: "alpha" })}`)).body.data).toEqual([]);
      expect(names(await ann("GET", `/crm/search${query({ q: "filter", objects: "companies" })}`))).toEqual(["Filter Co"]);
      expect((await ann("GET", "/crm/search")).status).toBe(400);
    });
  });

  it("works out formulas, through links too, and leaves out nothing it can't", async () => {
    const add = async (object: string, slug: string, expr: string, output: string) => pg.query("insert into public.crm_attributes (workspace_id, object_id, slug, title, type, config, position) values ($1::uuid, $2::uuid, $3, $3, 'formula', $4::jsonb, 99)", [t.ws, t.object(object), slug, JSON.stringify({ expr, output })]);
    await add("deals", "doubled", "{value} * 2", "number");
    await add("companies", "pipeline", "sum({associated_deals.value})", "number");
    const c = await make("companies", { name: "Formula Co" });
    await make("deals", { name: "F1", stage: "Lead", value: 10, owner: "me", associated_company: c.id });
    const d = await make("deals", { name: "F2", stage: "Lead", value: 32, owner: "me", associated_company: c.id });
    expect(d.values.doubled).toBe(64);
    expect((await ann("GET", `/crm/records/${c.id}`)).body.values.pipeline).toBe(42);
    expect((await ann("GET", `/crm/objects/deals/records${query({ filter: { doubled: 64 } })}`)).status).toBe(400);
  });

  describe("lists", () => {
    let list: string, person: { id: string };
    beforeAll(async () => {
      if (!hasPglite) return;
      const db = userDb(pg);
      list = await db.withUser({ userId: t.people.ann }, async (tx) => (await tx.query<{ id: string }>("select (public.crm_save_list($1::uuid, $2::jsonb) ->> 'id') as id", [t.ws, JSON.stringify({ objectId: t.object("people"), name: "Newsletter", slug: "newsletter" })]))[0].id);
      await pg.query("insert into public.crm_attributes (workspace_id, list_id, slug, title, type, config, position) values ($1::uuid, $2::uuid, 'step', 'Step', 'status', $3::jsonb, 0) on conflict do nothing", [t.ws, list, JSON.stringify({ options: [{ id: "new", title: "New", color: "blue" }, { id: "hot", title: "Hot", color: "red" }] })]);
      person = await make("people", { name: "Lista Jones", email_addresses: ["lista@form.example"], job_title: "Buyer" });
    }, 120_000);

    it("puts a record in a list, once, moves it and takes it out", async () => {
      const all = await ann("GET", "/crm/lists");
      expect(all.body.data).toMatchObject([{ object: "crm_list", slug: "newsletter", objectSlug: "people", access: "write", entryCount: 0 }]);
      expect((await ann("GET", "/crm/lists/newsletter")).body.attributes.map((a: { slug: string }) => a.slug)).toContain("step");
      const add = (b: Record<string, unknown>) => ann("POST", "/crm/lists/newsletter/entries", b);
      const a = await add({ recordId: person.id, values: { step: "New" }, once: true });
      expect([a.status, a.body.outcome]).toEqual([201, "created"]);
      expect(a.body).toMatchObject({ object: "crm_entry", listSlug: "newsletter", record: { id: person.id, name: "Lista Jones", objectSlug: "people" }, values: { step: { id: "new", title: "New" } } });
      const b = await add({ recordId: person.id, values: { step: "Hot" }, once: true });
      expect([b.status, b.body.outcome, b.body.id]).toEqual([200, "updated", a.body.id]);
      expect((await ann("PATCH", `/crm/entries/${a.body.id}`, { values: { step: "New" } })).body.values.step.title).toBe("New");
      expect(fields(await ann("PATCH", `/crm/entries/${a.body.id}`, { values: { step: "Cold" } }))["values.step"]).toContain("Use one of: New, Hot.");
      const found = await ann("GET", `/crm/lists/${list}/entries${query({ filter: { step: "New", "record.job_title": "buyer" }, sort: "step" })}`);
      expect(found.body.data.map((e: { id: string }) => e.id)).toEqual([a.body.id]);
      expect((await ann("GET", `/crm/records/${person.id}/entries`)).body.data[0]).toMatchObject({ listName: "Newsletter" });
      expect((await ann("GET", `/crm/objects/people/records${query({ filter: { $list: "newsletter" } })}`)).body.data).toHaveLength(1);
      const wrong = await add({ recordId: (await make("companies", { name: "Not a person" })).id });
      expect(fields(wrong).recordId).toContain("in People");
      expect((await ann("DELETE", `/crm/entries/${a.body.id}`)).status).toBe(204);
      expect((await ann("GET", `/crm/entries/${a.body.id}`)).status).toBe(404);
      expect((await ann("GET", `/crm/records/${person.id}`)).status).toBe(200);
    });
  });

  it("adds notes, and tells a record's story newest first", async () => {
    const r = await make("people", { name: "Story Person", job_title: "One" });
    const n = await ann("POST", `/crm/records/${r.id}/notes`, { title: "Call", text: "Keen.\nCall back Friday." });
    expect(n.status).toBe(201);
    expect(n.body).toMatchObject({ object: "crm_note", recordId: r.id, title: "Call", text: "Keen.\nCall back Friday.", createdBy: t.people.ann });
    expect((await pg.query<{ body: unknown[] }>("select body from public.crm_notes where id = $1::uuid", [n.body.id])).rows[0].body).toHaveLength(2);
    expect((await ann("POST", `/crm/records/${r.id}/notes`, {})).status).toBe(422);
    await ann("PATCH", `/crm/records/${r.id}`, { values: { job_title: "Two", description: "Tall" } });
    await userDb(pg).withUser({ userId: t.people.ann }, (tx) => tx.query("select public.crm_log_activity($1::uuid, $2::jsonb)", [t.ws, JSON.stringify({ kind: "call", at: new Date().toISOString(), title: "Rang", body: "No answer", outcome: "No answer", recordIds: [r.id] })]));
    expect((await ann("GET", `/crm/records/${r.id}/notes`)).body.data.map((x: { id: string }) => x.id)).toEqual([n.body.id]);
    // a record mentioned in one: its name for a key whose owner may open it, wherever a note is read
    const co = await make("companies", { name: "Mentioned Ltd" }), says = (o: string, id: string) => JSON.stringify([{ id: "b1", type: "p", spans: [{ text: "Ask " }, { text: "a record", href: `/crm/o/${o}/${id}` }] }]);
    const put = (o: string, id: string) => pg.query("update public.crm_notes set text = 'Ask a record', body = $2::jsonb where id = $1::uuid", [n.body.id, says(o, id)]);
    const texts = async () => [(await ann("GET", `/crm/notes/${n.body.id}`)).body.text, (await ann("GET", `/crm/records/${r.id}/notes`)).body.data[0].text, (await ann("GET", `/crm/records/${r.id}/activity`)).body.data.find((x: { type: string }) => x.type === "note").text];
    await put("companies", co.id); expect(await texts()).toEqual(Array(3).fill("Ask Mentioned Ltd"));
    await put("companies", crypto.randomUUID()); expect(await texts()).toEqual(Array(3).fill("Ask a record"));
    const all = await ann("GET", `/crm/records/${r.id}/activity`), types = all.body.data.map((x: { type: string }) => x.type);
    expect(types).toEqual(["call", "changed", "note", ...types.slice(3)]);
    expect(types).toContain("created");
    expect(all.body.data[1]).toMatchObject({ by: { name: "Ann Test" }, source: "api" });
    expect(all.body.data[1].changes).toEqual(expect.arrayContaining([{ attribute: "job_title", title: "Job title", from: "One", to: "Two" }, { attribute: "description", title: "Description", from: null, to: "Tall" }]));
    // in pages: the same, in the same order
    const seen: unknown[] = [];
    let cursor: string | null = null;
    do { const p: Answer = await ann("GET", `/crm/records/${r.id}/activity${query({ limit: 1, ...(cursor ? { cursor } : {}) })}`); seen.push(...p.body.data); cursor = p.body.nextCursor; } while (cursor && seen.length < 50);
    expect(seen).toEqual(all.body.data);
  });

  it("the website form in docs/api/README.md works as written", async () => {
    const [, guide] = readFileSync("docs/api/README.md", "utf8").split("### Example: a website form"), steps = [...guide.split("### Values")[0].matchAll(/POST "\$BASE(\S+)"[\s\S]*?-d '(.+)'/g)];
    expect(steps).toHaveLength(3);
    await userDb(pg).withUser({ userId: t.people.ann }, async (tx) => { await tx.query("select public.crm_save_list($1::uuid, $2::jsonb)", [t.ws, JSON.stringify({ objectId: t.object("people"), name: "Web enquiries", slug: "web_enquiries" })]); });
    await pg.query("insert into public.crm_attributes (workspace_id, list_id, slug, title, type, config, position) select l.workspace_id, l.id, 'step', 'Step', 'status', $2::jsonb, 0 from public.crm_lists l where l.workspace_id = $1::uuid and l.slug = 'web_enquiries'", [t.ws, JSON.stringify({ options: [{ id: "new", title: "New", color: "blue" }] })]);
    let id = "";
    const go = async (i: number) => { const put = (x: string) => x.replace("4a5b6c7d-…", id); return await ann("POST", put(steps[i][1]), JSON.parse(put(steps[i][2]))); };
    const one = await go(0);
    expect([one.status, one.body.outcome]).toEqual([201, "created"]);
    id = one.body.id;
    expect([(await go(1)).status, (await go(2)).status]).toEqual([201, 201]);
    // the same form again
    const again = await go(0);
    expect([again.status, again.body.id, again.body.outcome]).toEqual([200, id, "updated"]);
    expect((await go(1)).body.outcome).toBe("updated");
    expect((await ann("GET", "/crm/lists/web_enquiries/entries")).body.data).toHaveLength(1);
    const deals = guide.match(/--data-urlencode 'filter=(.+)'/)![1];
    expect((await ann("GET", `/crm/objects/deals/records${query({ filter: JSON.parse(deals), sort: "-value" })}`)).status).toBe(200);
    // include=attributes is the one-kind and one-list answer, for all of them
    const all = await ann("GET", "/crm/objects?include=attributes");
    expect(all.body.data.find((o: { slug: string }) => o.slug === "people")).toEqual((await ann("GET", "/crm/objects/people")).body);
    expect((await ann("GET", "/crm/lists?include=attributes")).body.data.find((l: { slug: string }) => l.slug === "web_enquiries").attributes).toMatchObject([{ slug: "step" }]);
    expect((await ann("GET", "/crm/lists?include=everything")).status).toBe(400);
  });

  it("shows a record's tasks", async () => {
    const r = await make("people", { name: "Busy Person" });
    await userDb(pg).withUser({ userId: t.people.ann }, (tx) => tx.query("select public.crm_save_task($1::uuid, $2::jsonb)", [t.ws, JSON.stringify({ title: "Send the quote", dueDate: "2027-01-05", recordIds: [r.id], assigneeId: t.people.ann })]));
    expect((await ann("GET", `/crm/records/${r.id}/tasks`)).body.data).toMatchObject([{ object: "crm_task", title: "Send the quote", done: false, dueDate: "2027-01-05", assignee: { name: "Ann Test" } }]);
  });

  it("doesn't give a task in the CRM's own project to a guest, who'd never see it; one of the team's own, as ever", async () => {
    await userDb(pg).withUser({ userId: t.people.ann }, (tx) => tx.query("select public.crm_save_task($1::uuid, $2::jsonb)", [t.ws, JSON.stringify({ title: "Makes the project", recordIds: [] })]));
    const [{ p: crm }] = (await pg.query("select tasks_project_id::text as p from public.crm_settings where workspace_id = $1::uuid", [t.ws])).rows as { p: string }[];
    const own = await ann("POST", "/projects", { name: "Website", workspaceId: t.ws });
    const give = (projectId: string, who: string) => ann("POST", "/tasks", { title: "Call them", projectId, assigneeId: t.people[who] });
    const no = await give(crm, "gus");
    expect([no.status, fields(no).assigneeId]).toEqual([422, "That person can't see this project."]);
    const bobs = await give(crm, "bob"), theirs = await give(own.body.id, "gus");
    expect([bobs.status, theirs.status]).toEqual([201, 201]);
    // nor handed on, or moved in with him still on it
    expect((await ann("PATCH", `/tasks/${bobs.body.id}`, { assigneeId: t.people.gus })).status).toBe(422);
    expect((await ann("PATCH", `/tasks/${theirs.body.id}`, { projectId: crm })).body.assignee?.id ?? null).not.toBe(t.people.gus);
  });

  describe("who sees and changes what", () => {
    let deal: { id: string }, person: { id: string };
    beforeAll(async () => {
      if (!hasPglite) return;
      person = await make("people", { name: "Perm Person" });
      deal = await make("deals", { name: "Secret deal", stage: "Lead", owner: "me", associated_people: [person.id] });
    }, 120_000);

    it("a member with no access to an object doesn't find it anywhere", async () => {
      const bob = as("bob");
      expect((await bob("GET", "/crm/objects")).body.data.map((o: { slug: string }) => o.slug)).toEqual(["companies", "people"]);
      expect((await bob("GET", "/crm/objects/deals")).status).toBe(404);
      expect((await bob("GET", `/crm/objects/${t.object("deals")}`)).status).toBe(404);
      expect((await bob("GET", "/crm/objects/deals/records")).status).toBe(404);
      for (const [m, p, b] of [["GET", ""], ["PATCH", "", { values: { name: "Mine" } }], ["DELETE", ""], ["GET", "/notes"], ["GET", "/activity"], ["GET", "/tasks"], ["GET", "/entries"], ["POST", "/notes", { text: "Hi" }]] as [string, string, unknown?][]) {
        expect([m, p, (await bob(m, `/crm/records/${deal.id}${p}`, b)).status]).toEqual([m, p, 404]);
      }
      const seen = await bob("GET", `/crm/records/${person.id}`);
      expect(seen.body.values.associated_deals).toEqual([{ id: deal.id, objectSlug: null, name: null }]);
      expect(JSON.stringify(seen.body)).not.toContain("Secret");
      expect(JSON.stringify((await bob("GET", `/crm/records/${person.id}/activity`)).body)).not.toContain("Secret");
      expect((await bob("PATCH", `/crm/records/${person.id}`, { values: { job_title: "Chosen by Bob" } })).status).toBe(200);
    });

    it("a member who can only read can't change", async () => {
      const ro = as("ro");
      expect((await ro("GET", "/crm/objects/deals")).body.access).toBe("read");
      expect((await ro("GET", `/crm/records/${deal.id}`)).body.name).toBe("Secret deal");
      for (const [m, p, b] of [["PATCH", `/crm/records/${deal.id}`, { values: { name: "Mine" } }], ["DELETE", `/crm/records/${deal.id}`], ["POST", `/crm/records/${deal.id}/notes`, { text: "Hi" }],
        ["POST", "/crm/objects/people/records", { values: { name: "New" } }], ["POST", "/crm/objects/people/records/upsert", { match: "email_addresses", values: { email_addresses: "a@b.example" } }]] as [string, string, unknown?][]) {
        const r = await ro(m, p, b);
        expect([p, r.status, r.body.error.code]).toEqual([p, 403, "forbidden"]);
      }
      expect((await ann("GET", `/crm/records/${deal.id}`)).body.name).toBe("Secret deal");
    });

    it("a guest gets nothing", async () => {
      const gus = as("gus");
      for (const p of ["/crm/objects", `/crm/objects${query({ workspace: t.ws })}`, `/crm/records/${person.id}`, "/crm/lists", `/crm/search${query({ q: "a" })}`]) {
        const r = await gus("GET", p);
        expect([p, r.status, r.body.error.message]).toEqual([p, 403, CRM_GUESTS]);
      }
    });

    it("a read-only key can't write, whoever it belongs to", async () => {
      const ro = as("ann", { access: "read" });
      expect((await ro("GET", `/crm/records/${deal.id}`)).status).toBe(200);
      expect((await ro("GET", `/crm/objects/deals/records${query({ filter: { stage: "Lead" } })}`)).status).toBe(200);
      for (const [m, p] of [["POST", "/crm/objects/people/records"], ["PATCH", `/crm/records/${deal.id}`], ["DELETE", `/crm/records/${deal.id}`]]) expect((await ro(m, p, m === "DELETE" ? undefined : { values: { name: "x" } })).status).toBe(403);
    });

    it("a key pinned to one workspace stays in it", async () => {
      // Ann joins the other workspace too: her own key reaches both, a pinned one only its own
      await pg.query("insert into public.workspace_members (workspace_id, user_id, email, name, role, status) values ($1::uuid, $2::uuid, 'ann2@x.test', 'Ann', 'admin', 'active')", [other.ws, t.people.ann]);
      const zed = caller(userDb(pg), keyFor(other.people.zed));
      const theirs = (await zed("POST", "/crm/objects/companies/records", { values: { name: "Theirs" } })).body;
      expect((await ann("GET", `/crm/records/${theirs.id}`)).status).toBe(200);
      const which = await ann("GET", "/crm/objects");
      expect(which.status).toBe(400);
      expect(fields(which).workspace).toContain(other.ws);
      const pin = as("ann", { workspaceId: t.ws });
      expect((await pin("GET", "/crm/objects")).body.data[0].workspaceId).toBe(t.ws);
      expect((await pin("GET", `/crm/records/${theirs.id}`)).status).toBe(404);
      expect((await pin("PATCH", `/crm/records/${theirs.id}`, { values: { name: "Mine" } })).status).toBe(404);
      expect((await pin("DELETE", `/crm/records/${theirs.id}`)).status).toBe(404);
      const out = await pin("GET", `/crm/objects${query({ workspace: other.ws })}`);
      expect([out.status, out.body.error.message]).toEqual([403, OUTSIDE_WORKSPACE]);
      expect((await pin("GET", `/crm/objects/${other.object("people")}`)).status).toBe(404);
      expect((await as("bob")("GET", `/crm/objects${query({ workspace: other.ws })}`)).status).toBe(404);
      await pg.query("delete from public.workspace_members where workspace_id = $1::uuid and user_id = $2::uuid", [other.ws, t.people.ann]);
    });

    it("a workspace whose CRM was never opened says so", async () => {
      const id = await makeUser(pg, "new@solo.test", "New");
      await pg.query("update public.profiles set approved = true, suspended = false where id = $1::uuid", [id]);
      const { rows: [w] } = await pg.query<{ id: string }>("insert into public.workspaces (name, owner_id) values ('Solo', $1::uuid) returning id::text as id", [id]);
      const r = await caller(userDb(pg), keyFor(id))("GET", `/crm/objects${query({ workspace: w.id })}`);
      expect([r.status, r.body.error.message]).toEqual([404, CRM_NOT_STARTED]);
    });
  });
});

describe.skipIf(!hasPglite)("before migration 0062", () => {
  it("answers a plain 404, and the rest of the API is as it was", async () => {
    const pg = await oldDatabase();
    try {
      const id = await makeUser(pg, "ann@old.test", "Ann");
      await pg.query("update public.profiles set approved = true, suspended = false where id = $1::uuid", [id]);
      const call = caller(userDb(pg), keyFor(id));
      for (const [m, p, b] of [["GET", "/crm/objects"], ["GET", `/crm/records/${id}`], ["POST", "/crm/objects/people/records", { values: { name: "A" } }], ["DELETE", `/crm/entries/${id}`], ["GET", "/crm/lists"]] as [string, string, unknown?][]) {
        const r = await call(m, p, b);
        expect([p, r.status, r.body.error.code, r.body.error.message]).toEqual([p, 404, "not_found", CRM_OFF]);
      }
      expect((await call("GET", "/me")).status).toBe(200);
      expect((await call("GET", "/tasks")).status).toBe(200);
    } finally { await pg.close(); }
  }, 120_000);
});
