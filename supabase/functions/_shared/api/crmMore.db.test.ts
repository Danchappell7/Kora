// @vitest-environment node
/* The rest of the CRM's API (crmMore.ts) against the repo's real migrations in PGlite: every request goes
   through the whole pipeline and runs as the key's person under row-level security. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { team } from "../crm/serverTestkit.ts";
import { type Answer, APP, caller, crmDatabase, hasPglite, keyFor, oldDatabase, makeUser, type Pg, query, userDb } from "./crmTestkit.ts";
import { CRM_OFF } from "./crmHandlers.ts";
import { crmRoutes } from "./crmRoutes.ts";

type T = Awaited<ReturnType<typeof team>>;
type Call = ReturnType<typeof caller>;
type Any = Record<string, never>;
const fields = (a: Answer) => a.body.error?.details?.fields ?? {};

describe.skipIf(!hasPglite)("the rest of the CRM's API", () => {
  let pg: Pg, t: T, other: T, ann: Call, bob: Call, ro: Call;
  const log: string[] = [];
  const as = (who: string, o: Parameters<typeof keyFor>[1] = {}) => caller(userDb(pg, log), keyFor(t.people[who], o));
  const must = async (a: Promise<Answer>, status = 201) => { const r = await a; if (r.status !== status) throw new Error(`${r.status} ${JSON.stringify(r.body)}`); return r.body; };
  const make = (object: string, values: Record<string, unknown>) => must(ann("POST", `/crm/objects/${object}/records`, { values }));

  beforeAll(async () => {
    pg = await crmDatabase();
    t = await team(pg, { ann: "owner", bob: "member", ro: "member", gus: "guest" });
    other = await team(pg, { zed: "owner" });
    ann = as("ann"); bob = as("bob"); ro = as("ro");
    // Bob can't see deals and can edit people; Ro can see everything and change nothing
    await pg.query("update public.crm_objects set access = $2::jsonb where id = $1::uuid", [t.object("deals"), JSON.stringify({ workspace: 0, members: { [t.people.ro]: 1 } })]);
    for (const o of ["people", "companies"]) await pg.query("update public.crm_objects set access = $2::jsonb where id = $1::uuid", [t.object(o), JSON.stringify({ workspace: 1, members: { [t.people.bob]: 2 } })]);
  }, 120_000);
  afterAll(async () => { await pg?.close(); });

  it("lists every note, one at a time or in pages, and deletes one", async () => {
    const jo = await make("people", { name: "Jo Note" }), deal = await make("deals", { name: "Hush hush", stage: "Lead", owner: "me" });
    const ids: string[] = [];
    for (const [r, n] of [[jo, "One"], [deal, "Secret"], [jo, "Two"]] as const) ids.push((await must(ann("POST", `/crm/records/${r.id}/notes`, { title: n, text: `${n} text` }))).id);
    const first = await ann("GET", "/crm/notes?limit=2");
    expect(first.body.data.map((n: Any) => n.title)).toEqual(["Two", "Secret"]);
    const rest = await ann("GET", `/crm/notes?limit=2&cursor=${first.body.nextCursor}`);
    expect([rest.body.data.map((n: Any) => n.title), rest.body.nextCursor]).toEqual([["One"], null]);
    expect((await bob("GET", `/crm/notes?cursor=${first.body.nextCursor}x`)).status).toBe(400);
    expect((await ann("GET", `/crm/notes/${ids[0]}`)).body).toMatchObject({ object: "crm_note", title: "One", text: "One text", recordId: jo.id });
    // a note on a deal isn't there for somebody who can't see deals
    expect((await bob("GET", "/crm/notes")).body.data.map((n: Any) => n.title)).toEqual(["Two", "One"]);
    for (const m of ["GET", "DELETE"]) expect((await bob(m, `/crm/notes/${ids[1]}`)).status).toBe(404);
    // somebody who can only read can't delete, and hears why
    expect((await ro("GET", `/crm/notes/${ids[0]}`)).status).toBe(200);
    expect((await ro("DELETE", `/crm/notes/${ids[0]}`)).status).toBe(403);
    expect((await bob("DELETE", `/crm/notes/${ids[0]}`)).status).toBe(204);
    expect((await ann("GET", `/crm/notes/${ids[0]}`)).status).toBe(404);
    expect((await ann("DELETE", `/crm/notes/${ids[0]}`)).status).toBe(404);
  });

  it("writes, answers, lists and deletes comments, and says who's told", async () => {
    const jo = await make("people", { name: "Jo Comment" }), l = await must(ann("POST", "/crm/lists", { name: "Quiet list", object: "people" }));
    await pg.query("update public.crm_lists set access = $2::jsonb where id = $1::uuid", [l.id, JSON.stringify({ workspace: 0, members: { [t.people.ann]: 3 } })]);
    const e = await must(ann("POST", `/crm/lists/${l.id}/entries`, { recordId: jo.id }));
    const c = await must(ann("POST", `/crm/records/${jo.id}/comments`, { text: "  Ring first ", mentions: [t.people.bob, t.people.bob] }));
    expect(c).toMatchObject({ object: "crm_comment", recordId: jo.id, text: "Ring first", mentions: [t.people.bob], entryId: null, threadId: null, createdBy: t.people.ann, resolvedAt: null });
    const answer = await must(bob("POST", `/crm/records/${jo.id}/comments`, { text: "Will do", replyTo: c.id }));
    expect(answer.threadId).toBe(c.id);
    const quiet = await must(ann("POST", `/crm/records/${jo.id}/comments`, { text: "Only for the list", entryId: e.id }));
    expect((await ann("GET", `/crm/records/${jo.id}/comments`)).body.data.map((x: Any) => x.text)).toEqual(["Only for the list", "Will do", "Ring first"]);
    const page = await ann("GET", `/crm/records/${jo.id}/comments?limit=1`);
    expect((await ann("GET", `/crm/records/${jo.id}/comments?limit=5&cursor=${page.body.nextCursor}`)).body.data).toHaveLength(2);
    // the list isn't Bob's to see, nor what's written on it, nor can he write on it
    expect((await bob("GET", `/crm/records/${jo.id}/comments`)).body.data.map((x: Any) => x.text)).toEqual(["Will do", "Ring first"]);
    expect((await bob("DELETE", `/crm/comments/${quiet.id}`)).status).toBe(404);
    expect([400, 403, 404, 422]).toContain((await bob("POST", `/crm/records/${jo.id}/comments`, { text: "Hello?", entryId: e.id })).status);
    expect([400, 403, 404, 422]).toContain((await bob("POST", `/crm/records/${jo.id}/comments`, { text: "Hello?", replyTo: quiet.id })).status);
    // somebody else's isn't Bob's to delete
    expect((await bob("DELETE", `/crm/comments/${c.id}`)).status).toBe(403);
    expect((await bob("DELETE", `/crm/comments/${answer.id}`)).status).toBe(204);
    expect((await ann("DELETE", `/crm/comments/${c.id}`)).status).toBe(204);
    for (const [body, k] of [[{ text: " " }, "text"], [{ text: "x".repeat(20_001) }, "text"], [{ text: "Hi", mentions: ["kim@nowhere.test"] }, "mentions.0"], [{ text: "Hi", replyTo: "no" }, "replyTo"], [{ text: "Hi", to: "Bob" }, "to"]] as const) {
      const r = await ann("POST", `/crm/records/${jo.id}/comments`, body);
      expect([r.status, Object.keys(fields(r))], JSON.stringify(k)).toEqual([422, [k]]);
    }
  });

  it("shows what an attribute was, and who changed it", async () => {
    const acme = await make("companies", { name: "History Ltd" }), jo = await make("people", { name: "Jo Past", job_title: "Buyer", company: acme.id });
    await must(ann("PATCH", `/crm/records/${jo.id}`, { values: { job_title: "Head of buying" } }), 200);
    await must(bob("PATCH", `/crm/records/${jo.id}`, { values: { job_title: null, company: null } }), 200);
    const h = await ann("GET", `/crm/records/${jo.id}/values/job_title`);
    expect(h.body.data.map((c: Any) => [c.from, c.to, (c.by as Any).id])).toEqual([["Head of buying", null, t.people.bob], ["Buyer", "Head of buying", t.people.ann], [null, "Buyer", t.people.ann]]);
    expect(h.body.data[0]).toMatchObject({ object: "crm_value_change", attribute: "job_title" });
    const one = await ann("GET", `/crm/records/${jo.id}/values/job_title?limit=1`), two = await ann("GET", `/crm/records/${jo.id}/values/job_title?limit=5&cursor=${one.body.nextCursor}`);
    expect([one.body.data[0].id, ...two.body.data.map((c: Any) => c.id)]).toEqual(h.body.data.map((c: Any) => c.id));
    expect((await ann("GET", `/crm/records/${jo.id}/values/company?cursor=${one.body.nextCursor}`)).status).toBe(400);
    expect((await ann("GET", `/crm/records/${jo.id}/values/company`)).body.data[0].from).toEqual({ id: acme.id, objectSlug: "companies", name: "History Ltd" });
    const no = await ann("GET", `/crm/records/${jo.id}/values/jobtitle`);
    expect(no.status).toBe(404);
    expect(no.body.error.message).toMatch(/There's no attribute called "jobtitle" here\. Use one of: .*job_title/);
    expect((await ann("GET", `/crm/records/${jo.id}/values/last_interaction`)).body.error.message).toMatch(/no history/);
    // a deal's history, and the name of a deal in somebody else's, stay with those who can see deals
    const deal = await make("deals", { name: "Under wraps", stage: "Lead", owner: "me", associated_people: [jo.id] });
    expect((await bob("GET", `/crm/records/${deal.id}/values/stage`)).status).toBe(404);
    const links = await bob("GET", `/crm/records/${jo.id}/values/associated_deals`);
    expect(links.status).toBe(200);
    expect(JSON.stringify(links.body)).not.toContain("Under wraps");
    // a list's own
    const l = await must(ann("POST", "/crm/lists", { name: "Steps", object: "people", attributes: [{ title: "Step", type: "status", options: ["New", "Called"] }] }));
    const e = await must(ann("POST", `/crm/lists/${l.id}/entries`, { recordId: jo.id, values: { step: "New" } }));
    await must(ann("PATCH", `/crm/entries/${e.id}`, { values: { step: "Called" } }), 200);
    const steps = await ann("GET", `/crm/entries/${e.id}/values/step`);
    expect(steps.body.data.map((c: Any) => [(c.from as Any)?.title ?? null, (c.to as Any).title])).toEqual([["New", "Called"], [null, "New"]]);
  });

  describe("setting it up", () => {
    it("adds attributes of each kind to an object, and says what's wrong with one", async () => {
      const at = "/crm/objects/people/attributes";
      const date = await must(ann("POST", at, { title: "Renewal date", type: "date", description: "When it runs out" }));
      expect(date).toMatchObject({ object: "crm_attribute", slug: "renewal_date", type: "date", description: "When it runs out", objectSlug: "people", listId: null, archived: false, options: null });
      const tier = await must(ann("POST", at, { title: "Tier", slug: "tier", type: "select", multi: true, options: ["Gold", { title: "Silver", color: "blue" }] }));
      expect(tier.options.map((o: Any) => [o.title, o.color, o.archived])).toEqual([["Gold", "grey", false], ["Silver", "blue", false]]);
      const fee = await must(ann("POST", at, { title: "Fee", type: "currency", currency: "eur" })), share = await must(ann("POST", at, { title: "Share", type: "number", percent: true }));
      expect([fee.currency, share.percent]).toEqual(["EUR", true]);
      // two ways round, and it shows from the other side
      await must(ann("POST", at, { title: "Referred by", type: "record", objects: ["companies"], inverse: { title: "Referrals", multi: true } }));
      const far = (await ann("GET", "/crm/objects/companies")).body.attributes.find((a: Any) => (a.title as string) === "Referrals");
      expect(far).toMatchObject({ type: "record", multi: true, objects: ["people"] });
      // it works at once
      const jo = await make("people", { name: "Jo Tier", tier: ["Silver"], renewal_date: "2027-03-01" });
      expect([jo.values.tier[0].title, jo.values.renewal_date]).toEqual(["Silver", "2027-03-01"]);
      for (const [body, k] of [
        [{ title: "X", type: "colour" }, "type"], [{ title: "X", type: "formula" }, "type"], [{ type: "text" }, "title"], [{ title: "X", type: "status" }, "options"], [{ title: "X", type: "record" }, "objects"], [{ title: "X", type: "record", objects: ["venues"] }, "objects"],
        [{ title: "X", type: "text", options: ["A"] }, "options"], [{ title: "X", type: "select", options: ["A", { title: "B", color: "mauve" }] }, "options.1.color"], [{ title: "X", type: "select", options: [{ title: "A", outcome: "won" }] }, "options.0.outcome"],
        [{ title: "X", type: "text", slug: "Not A Slug" }, "slug"], [{ title: "X", type: "text", required: "yes" }, "required"], [{ title: "X", type: "text", colour: "red" }, "colour"],
      ] as const) { const r = await ann("POST", at, body); expect([r.status, Object.keys(fields(r))], JSON.stringify(body)).toEqual([422, [k]]); }
    });
    it("renames, archives and changes an attribute, its options and its stages, losing nothing", async () => {
      const a = await must(ann("POST", "/crm/objects/companies/attributes", { title: "Rating band", type: "status", options: ["Low", { title: "High", outcome: "won" }] })), at = `/crm/attributes/${a.id}`;
      // (what only Kanbo's own screens set has to come through a change made here)
      await pg.query(`update public.crm_attributes set config = jsonb_set(config, '{options,0,targetDays}', '5') where id = $1::uuid`, [a.id]);
      const co = await make("companies", { name: "Band Ltd", rating_band: "Low" });
      const more = await must(ann("POST", `${at}/options`, { title: "Middling", color: "yellow" }));
      expect(more.options.map((o: Any) => o.title)).toEqual(["Low", "High", "Middling"]);
      const low = a.options[0].id, done = await must(ann("PATCH", `${at}/options/${low}`, { title: "Poor", outcome: "lost" }), 200);
      expect(done.options[0]).toMatchObject({ id: low, title: "Poor", outcome: "lost", archived: false });
      expect((await pg.query<{ d: number }>("select (config #>> '{options,0,targetDays}')::int as d from public.crm_attributes where id = $1::uuid", [a.id])).rows[0].d).toBe(5);
      expect((await ann("GET", `/crm/records/${co.id}`)).body.values.rating_band).toMatchObject({ id: low, title: "Poor" });
      await must(ann("PATCH", `${at}/options/${low}`, { archived: true }), 200);
      expect((await ann("GET", `/crm/records/${co.id}`)).body.values.rating_band.title).toBe("Poor");
      expect((await ann("PATCH", `/crm/records/${(await make("companies", { name: "Later Ltd" })).id}`, { values: { rating_band: "Poor" } })).status).toBe(422);
      const back = await must(ann("PATCH", at, { title: "Band", archived: true }), 200);
      expect(back).toMatchObject({ title: "Band", slug: "rating_band", archived: true });
      expect((await ann("GET", at)).body.archived).toBe(true);
      expect((await must(ann("PATCH", at, { archived: false }), 200)).options).toHaveLength(3);
      expect(fields(await ann("PATCH", at, { currency: "GBP" })).currency).toMatch(/Only for currency/);
      expect((await ann("PATCH", at, {})).status).toBe(422);
      expect((await ann("PATCH", at, { type: "text" })).status).toBe(422);
      expect((await ann("PATCH", `${at}/options/nope`, { title: "X" })).status).toBe(404);
      expect((await ann("POST", `${at}/options`, { title: "high" })).status).toBe(422);
      const name = (await ann("GET", "/crm/objects/companies")).body.attributes.find((x: Any) => (x.slug as string) === "name");
      expect((await ann("PATCH", `/crm/attributes/${name.id}`, { archived: true })).status).toBe(422);
      expect(fields(await ann("POST", `/crm/attributes/${name.id}/options`, { title: "X" })).title).toMatch(/isn't a select or status/);
    });
    it("options added at the same moment both stay", async () => {
      const a = await must(ann("POST", "/crm/objects/companies/attributes", { title: "Region", type: "select", options: ["North"] }));
      await Promise.all(["South", "East", "West"].map((title) => ann("POST", `/crm/attributes/${a.id}/options`, { title })));
      expect((await ann("GET", `/crm/attributes/${a.id}`)).body.options.map((o: Any) => o.title).sort()).toEqual(["East", "North", "South", "West"]);
    });
    it("creates a kind of record and a list, ready to use", async () => {
      const o = await must(ann("POST", "/crm/objects", { singular: "Venue", plural: "Venues" }, { "Idempotency-Key": "venues-1" }));
      expect(o).toMatchObject({ object: "crm_object", slug: "venues", singular: "Venue", kind: "custom", access: "write", url: `${APP}/crm/o/venues` });
      expect(o.attributes.map((a: Any) => a.slug)).toContain("name");
      expect((await must(ann("POST", "/crm/objects", { singular: "Venue", plural: "Venues" }, { "Idempotency-Key": "venues-1" }))).id).toBe(o.id);
      const v = await make("venues", { name: "The Hall" }), l = await must(ann("POST", "/crm/lists", { name: "Site visits", object: "venues", attributes: [{ title: "Visited", type: "checkbox" }] }));
      expect(l).toMatchObject({ object: "crm_list", slug: "site_visits", objectSlug: "venues", access: "write", entryCount: 0 });
      expect(l.attributes.map((a: Any) => a.slug)).toEqual(["visited"]);
      // add or update: once
      const one = await ann("POST", "/crm/lists/site_visits/entries", { recordId: v.id, values: { visited: false }, once: true }), two = await ann("POST", "/crm/lists/site_visits/entries", { recordId: v.id, values: { visited: true }, once: true });
      expect([one.status, two.status, one.body.id === two.body.id, two.body.values.visited, two.body.outcome]).toEqual([201, 200, true, true, "updated"]);
      expect(fields(await ann("POST", "/crm/lists", { name: "X", object: "venues", attributes: [{ title: "A", type: "text" }, { type: "text" }] }))).toEqual({ "attributes.1.title": "Give it a name." });
      expect((await ann("POST", "/crm/lists", { name: "X", object: "nothing" })).status).toBe(404);
      expect((await ann("GET", "/crm/lists")).body.data.map((x: Any) => x.name)).not.toContain("X");
    });
    it("only for people who may: an edit isn't full access, and an object is an admin's to make", async () => {
      const a = (await ann("GET", "/crm/objects/people")).body.attributes.find((x: Any) => (x.slug as string) === "tier"), secret = (await ann("GET", "/crm/objects/deals")).body.attributes.find((x: Any) => (x.slug as string) === "stage");
      expect((await bob("POST", "/crm/objects", { singular: "Venue", plural: "Venues" })).status).toBe(403);
      expect((await bob("POST", "/crm/objects/people/attributes", { title: "Mine", type: "text" })).status).toBe(403);
      expect((await bob("PATCH", `/crm/attributes/${a.id}`, { title: "Mine" })).status).toBe(403);
      expect((await bob("POST", `/crm/attributes/${a.id}/options`, { title: "Bronze" })).status).toBe(403);
      expect((await ro("POST", "/crm/lists", { name: "Ro's", object: "people" })).status).toBe(403);
      // (deals: not even that there's something there)
      for (const [m, p, b] of [["GET", `/crm/attributes/${secret.id}`], ["PATCH", `/crm/attributes/${secret.id}`, { title: "Mine" }], ["POST", `/crm/attributes/${secret.id}/options`, { title: "X" }], ["POST", "/crm/objects/deals/attributes", { title: "X", type: "text" }], ["POST", "/crm/lists", { name: "X", object: "deals" }]] as const) {
        const r = await bob(m, p, b); expect(r.status, `${m} ${p}`).toBe(404); expect(JSON.stringify(r.body)).not.toMatch(/Stage|Deal\b/);
      }
      expect((await bob("GET", `/crm/attributes/${a.id}`)).body.slug).toBe("tier");
    });
  });

  it("creates tasks about records and lists them, by record, person and date", async () => {
    const jo = await make("people", { name: "Jo Task" }), deal = await make("deals", { name: "Private deal", stage: "Lead", owner: "me" });
    const mine = await must(ann("POST", "/crm/tasks", { title: "Send the quote", dueDate: "2020-01-05", recordIds: [jo.id, deal.id], assignee: "me" }));
    expect(mine).toMatchObject({ object: "crm_task", title: "Send the quote", done: false, dueDate: "2020-01-05", assignee: { id: t.people.ann }, url: `${APP}/?task=${mine.id}` });
    expect(mine.records.map((r: Any) => r.name).sort()).toEqual(["Jo Task", "Private deal"]);
    const bobs = await must(ann("POST", "/crm/tasks", { title: "Ring Jo", assignee: t.people.bob, recordIds: [jo.id] })), nobodys = await must(ann("POST", "/crm/tasks", { title: "Whoever", assignee: null, recordIds: [jo.id] }));
    expect([bobs.assignee.id, nobodys.assignee, (await must(ann("POST", "/crm/tasks", { title: "Mine then", recordIds: [jo.id] }))).assignee.id]).toEqual([t.people.bob, null, t.people.ann]);
    const titles = async (call: Call, q: string) => (await call("GET", `/crm/tasks${q}`)).body.data.map((x: Any) => x.title).sort();
    expect(await titles(ann, `?record=${jo.id}`)).toEqual(["Mine then", "Ring Jo", "Send the quote", "Whoever"]);
    expect(await titles(ann, `?record=${jo.id}&assignee=${t.people.bob}`)).toEqual(["Ring Jo"]);
    expect(await titles(ann, "?assignee=me&due=overdue")).toEqual(["Send the quote"]);
    // the first endpoint for a record's tasks answers as it did
    const old = (await ann("GET", `/crm/records/${jo.id}/tasks`)).body.data;
    expect(old).toHaveLength(4);
    expect(Object.keys(old[0]).sort()).toEqual(["assignee", "done", "dueDate", "id", "object", "projectId", "title", "url"]);
    // a deal Bob can't see isn't named to him
    expect(JSON.stringify((await bob("GET", "/crm/tasks")).body)).not.toContain("Private deal");
    expect((await bob("GET", `/crm/tasks?record=${deal.id}`)).status).toBe(404);
    expect([403, 404, 422]).toContain((await bob("POST", "/crm/tasks", { title: "Peek", recordIds: [deal.id] })).status);
    for (const [body, k] of [[{ title: "" }, "title"], [{ title: "X", dueDate: "tomorrow" }, "dueDate"], [{ title: "X", assignee: "kim@nowhere.test" }, "assignee"], [{ title: "X", recordIds: ["x"] }, "recordIds"], [{ title: "X", record: jo.id }, "record"]] as const) {
      const r = await ann("POST", "/crm/tasks", body); expect([r.status, Object.keys(fields(r))], k).toEqual([422, [k]]);
    }
    expect((await ann("GET", "/crm/tasks?due=soon")).status).toBe(400);
  });

  it("a repeating task ticked through /tasks makes its next one about the same records, whoever ticks it", async () => {
    const jo = await make("people", { name: "Jo Weekly" }), deal = await make("deals", { name: "Weekly deal", stage: "Lead", owner: "me" });
    const about = async (id: string) => (await pg.query<{ r: string }>("select record_id::text as r from public.crm_task_links where task_id = $1::uuid order by 1", [id])).rows.map((x) => x.r);
    const weekly = async (title: string) => { const x = await must(ann("POST", "/crm/tasks", { title, dueDate: "2027-01-04", recordIds: [jo.id, deal.id] })); await pg.query("update public.tasks set recurrence = 'weekly' where id = $1::uuid", [x.id]); return x.id as string; };
    const both = [jo.id, deal.id].sort(), next = (await must(ann("POST", `/tasks/${await weekly("Check in")}/complete`), 200)).nextOccurrence;
    expect(await about(next.id)).toEqual(both);
    // Bob can't see deals: the link he can't see comes along, and he isn't told of it
    const bobs = await must(bob("PATCH", `/tasks/${next.id}`, { status: "done" }), 200);
    expect(await about(bobs.nextOccurrence.id)).toEqual(both);
    expect(JSON.stringify(bobs)).not.toContain(deal.id);
    // whatever the CRM says, the tick stands
    const last = await weekly("Look back");
    await pg.exec("alter function public.crm_carry_links(uuid, uuid, uuid) rename to crm_carry_links_kept; create function public.crm_carry_links(uuid, uuid, uuid) returns void language plpgsql as $$ begin raise exception 'CRM_FORBIDDEN no'; end $$");
    try {
      const done = await must(ann("POST", `/tasks/${last}/complete`), 200);
      expect([done.status, await about(done.nextOccurrence.id)]).toEqual(["done", []]);
    } finally { await pg.exec("drop function public.crm_carry_links(uuid, uuid, uuid); alter function public.crm_carry_links_kept(uuid, uuid, uuid) rename to crm_carry_links"); }
  });

  it("finds what was written about somebody, and only what the person can see", async () => {
    const jo = await make("people", { name: "Jo Search" }), deal = await make("deals", { name: "Zebra deal", stage: "Lead", owner: "me" });
    await must(ann("POST", `/crm/records/${jo.id}/notes`, { title: "First call", text: "She asked about the zebra crossing" }));
    await must(ann("POST", `/crm/records/${jo.id}/comments`, { text: "Zebra again" }));
    await must(ann("POST", `/crm/records/${deal.id}/notes`, { title: "Hidden zebra", text: "Not for Bob" }));
    const all = await ann("GET", "/crm/search/activity?q=zebra");
    expect(all.body.data.map((h: Any) => h.type).sort()).toEqual(["comment", "note", "note"]);
    const note = all.body.data.find((h: Any) => (h.title as string) === "First call");
    expect(note).toMatchObject({ object: "crm_activity_match", by: { id: t.people.ann }, records: [{ id: jo.id, name: "Jo Search", objectSlug: "people", url: `${APP}/crm/o/people/${jo.id}` }] });
    expect(note.snippet).toContain("zebra");
    expect((await ann("GET", `/crm/search/activity?q=zebra&types=comment&record=${jo.id}`)).body.data).toHaveLength(1);
    const his = await bob("GET", "/crm/search/activity?q=zebra");
    expect(his.body.data).toHaveLength(2);
    expect(JSON.stringify(his.body)).not.toContain("Hidden");
    expect((await bob("GET", `/crm/search/activity?q=zebra&record=${deal.id}`)).status).toBe(404);
    expect(fields(await ann("GET", "/crm/search/activity"))).toHaveProperty("q");
    expect(fields(await ann("GET", "/crm/search/activity?q=x&types=text"))).toHaveProperty("types");
  });

  describe("figures", () => {
    let acme: Any;
    beforeAll(async () => {
      acme = await make("companies", { name: "Figures Ltd" });
      for (const [name, stage, value, c] of [["F1", "Lead", 100, acme.id], ["F2", "Lead", 250, acme.id], ["F3", "Won", 1000, null], ["F4", "Lost", null, null]] as const) await make("deals", { name, stage, owner: "me", value, associated_company: c });
    });
    const figures = async (o: Record<string, unknown>, who = ann) => (await who("GET", `/crm/report${query(o)}`));
    const only = { $name: { in: ["F1", "F2", "F3", "F4"] } };
    it("counts, adds up and averages, in all and for each of something", async () => {
      expect((await figures({ object: "deals", filter: only })).body).toMatchObject({ object: "crm_report", measure: "count", total: 4, rows: 4, groups: [], currency: null });
      const sum = (await figures({ object: "deals", measure: "sum", of: "value", by: "stage", filter: only })).body;
      expect([sum.total, sum.currency]).toEqual([1350, "GBP"]);
      expect(Object.fromEntries(sum.groups.map((g: Any) => [g.label, g.value]))).toMatchObject({ Lead: 350, Won: 1000 });
      expect((await figures({ object: "deals", measure: "avg", of: "value", filter: only })).body.total).toBe(450);
      expect((await figures({ object: "deals", measure: "max", of: "value", filter: { ...only, stage: "Lead" } })).body.total).toBe(250);
      const by = (await figures({ object: "deals", by: "associated_company", filter: only })).body.groups;
      expect(by.find((g: Any) => (g.key as string) === acme.id)).toMatchObject({ label: "Figures Ltd", value: 2 });
      const month = (await figures({ object: "deals", by: "$created_at", every: "month", filter: only })).body;
      expect([month.every, month.groups.at(-1).value]).toEqual(["month", 4]);
      expect((await figures({ object: "deals", by: "owner", filter: only })).body.groups).toMatchObject([{ label: "Ann Test", value: 4 }]);
    });
    it("a list's own attributes and its records'", async () => {
      const l = await must(ann("POST", "/crm/lists", { name: "Pledges", object: "companies", attributes: [{ title: "Pledge", type: "number" }, { title: "Step", type: "status", options: ["A", "B"] }] }));
      for (const [n, pledge, step] of [["P1", 5, "A"], ["P2", 7, "B"], ["P3", 9, "B"]] as const) await must(ann("POST", `/crm/lists/${l.id}/entries`, { recordId: (await make("companies", { name: n })).id, values: { pledge, step } }));
      const r = (await figures({ list: "pledges", measure: "sum", of: "pledge", by: "step" })).body;
      expect([r.total, r.listSlug, r.objectSlug, r.groups.map((g: Any) => [g.label, g.value])]).toEqual([21, "pledges", "companies", expect.arrayContaining([["A", 5], ["B", 16]])]);
      expect((await figures({ list: "pledges", filter: { "record.name": { eq: "P2" } } })).body.total).toBe(1);
    });
    it("reads only what it needs, and says what's wrong", async () => {
      log.length = 0;
      await figures({ object: "deals", measure: "sum", of: "value" });
      expect(log.some((s) => /select r\.id::text as id, r\.created_at/.test(s) && !/r\."values"(?! ->)/.test(s))).toBe(true);
      for (const [o, k] of [[{}, "object"], [{ object: "deals", list: "x" }, "object"], [{ object: "deals", measure: "median" }, "measure"], [{ object: "deals", measure: "sum" }, "of"], [{ object: "deals", of: "value" }, "of"], [{ object: "deals", measure: "sum", of: "name" }, "of"],
        [{ object: "deals", measure: "sum", of: "amount" }, "of"], [{ object: "deals", by: "nothing" }, "by"], [{ object: "deals", by: "stage", every: "week" }, "every"], [{ object: "deals", filter: { stage: "Leed" } }, "filter.stage"], [{ object: "companies", by: "last_interaction" }, "by"]] as const) {
        const r = await figures(o as Record<string, unknown>); expect([r.status, Object.keys(fields(r))], JSON.stringify(o)).toEqual([400, [k]]);
      }
    });
    it("counts nothing somebody can't see, and names no deal to them", async () => {
      expect((await figures({ object: "deals" }, bob)).status).toBe(404);
      const by = await figures({ object: "companies", by: "associated_deals" }, bob);
      expect(JSON.stringify(by.body)).not.toMatch(/F1|F2|Zebra|Private/);
    });
  });

  it("guests, other workspaces, read keys and workspace keys: nobody gets past here either", async () => {
    const jo = await make("people", { name: "Jo Fence" }), n = await must(ann("POST", `/crm/records/${jo.id}/notes`, { title: "Fence" })), c = await must(ann("POST", `/crm/records/${jo.id}/comments`, { text: "Fence" })), a = (await ann("GET", "/crm/objects/people")).body.attributes[0].id, l = await must(ann("POST", "/crm/lists", { name: "Fence", object: "people" })), e = await must(ann("POST", `/crm/lists/${l.id}/entries`, { recordId: jo.id }));
    const gus = as("gus"), zed = caller(userDb(pg), keyFor(other.people.zed)), read = as("ann", { access: "read" }), elsewhere = as("ann", { workspaceId: other.ws });
    const all: [string, string, unknown?][] = [
      ["GET", `/crm/notes/${n.id}`], ["DELETE", `/crm/notes/${n.id}`], ["GET", `/crm/records/${jo.id}/comments`], ["POST", `/crm/records/${jo.id}/comments`, { text: "In" }], ["DELETE", `/crm/comments/${c.id}`],
      ["GET", `/crm/records/${jo.id}/values/name`], ["GET", `/crm/entries/${e.id}/values/x`], ["GET", `/crm/attributes/${a}`], ["PATCH", `/crm/attributes/${a}`, { title: "In" }], ["POST", `/crm/attributes/${a}/options`, { title: "In" }], ["PATCH", `/crm/attributes/${a}/options/x`, { title: "In" }],
      ["POST", `/crm/objects/${t.object("people")}/attributes`, { title: "In", type: "text" }], ["POST", `/crm/lists/${l.id}/attributes`, { title: "In", type: "text" }], ["POST", "/crm/tasks", { title: "In", recordIds: [jo.id] }], ["GET", `/crm/tasks?record=${jo.id}`], ["GET", `/crm/search/activity?q=fence&record=${jo.id}`], ["GET", `/crm/report?object=${t.object("people")}`],
    ];
    const news: [string, string, unknown?][] = [["POST", "/crm/objects", { singular: "In", plural: "Ins" }], ["POST", "/crm/lists", { name: "In", object: "people" }], ["GET", "/crm/notes"], ["GET", "/crm/tasks"], ["GET", "/crm/search/activity?q=fence"], ["GET", "/crm/report?object=people"]];
    for (const [m, p, b] of all) for (const [who, call] of [["gus", gus], ["zed", zed], ["elsewhere", elsewhere]] as const) expect([403, 404], `${who} ${m} ${p}`).toContain((await call(m, p, b)).status);
    for (const [m, p, b] of news) expect([403, 404], `gus ${m} ${p}`).toContain((await gus(m, p, b)).status);
    expect(JSON.stringify((await zed("GET", "/crm/notes")).body) + JSON.stringify((await zed("GET", "/crm/search/activity?q=fence")).body)).not.toContain("Fence");
    for (const [m, p, b] of [...all, ...news].filter(([m]) => m !== "GET")) expect((await read(m, p, b)).status, `read key ${m} ${p}`).toBe(403);
    expect((await read("GET", `/crm/notes/${n.id}`)).status).toBe(200);
    // everything's still as it was
    expect((await ann("GET", `/crm/notes/${n.id}`)).status).toBe(200);
    expect((await ann("GET", `/crm/records/${jo.id}/comments`)).body.data).toHaveLength(1);
  });

  it("without the CRM's migration, every one of them says it isn't switched on", async () => {
    const old = await oldDatabase();
    try {
      const u = await makeUser(old, "ann@older.test", "Ann"), me = caller(userDb(old), keyFor(u));
      await old.query("update public.profiles set approved = true, suspended = false where id = $1::uuid", [u]);
      const id = "4a5b6c7d-8e9f-4a0b-b1c2-d3e4f5061728", bodies: Record<string, unknown> = { "/crm/objects": { singular: "A", plural: "As" }, "/crm/lists": { name: "A", object: "people" }, options: { title: "A" }, comments: { text: "A" }, attributes: { title: "A", type: "text" }, "/crm/tasks": { title: "A" } };
      for (const r of crmRoutes.slice(crmRoutes.findIndex((x) => x.method === "POST" && x.path === "/crm/objects"))) {
        const path = r.path.replace(/:(id|option|attribute|object|list)/g, id) + (r.path === "/crm/search/activity" ? "?q=x" : r.path === "/crm/report" ? "?object=people" : "");
        const a = await me(r.method, path, r.method === "GET" || r.method === "DELETE" ? undefined : bodies[r.path] ?? bodies[r.path.split("/").at(-1)!] ?? { title: "A" });
        expect([a.status, a.body.error.message], `${r.method} ${r.path}`).toEqual([404, CRM_OFF]);
      }
      // a repeating task still makes its next one
      const x = await must(me("POST", "/tasks", { title: "Bins", dueDate: "2027-01-04" })); await old.query("update public.tasks set recurrence = 'weekly' where id = $1::uuid", [x.id]);
      expect((await must(me("POST", `/tasks/${x.id}/complete`), 200)).nextOccurrence.dueDate).toBe("2027-01-11");
    } finally { await old.close(); }
  }, 60_000);
});
