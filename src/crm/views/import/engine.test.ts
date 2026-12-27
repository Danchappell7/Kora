import { beforeEach, describe, expect, it } from "vitest";
import type { Attribute, Id } from "../../../../supabase/functions/_shared/crm/types";
import { CrmError } from "../../data/backend";
import { toError } from "../../data/remoteRows";
import { makeTestCrm, type TestCrm } from "../../data/testkit";
import { namesIts } from "./guess";
import {
  check, guessColumns, guessObject, sameKind, valuesOf, ImportControl, lookupOf, lookupsNeeded, matchChoices, planOf, problemRows, run, suggestNew,
  type ColumnPlan, type FileTable, type ImportEnv, type ImportOptions, type Known, type Plan, type RunProgress,
} from "./engine";

let crm: TestCrm;
let attrs: Attribute[];
const load = async () => { attrs = (await crm.backend.boot(crm.workspaceId)).attributes; };
const env = (slug: string, listId: Id | null = null): ImportEnv => {
  const boot = crm.backend.bootSync(crm.workspaceId), of = (id: Id) => attrs.filter((a) => a.objectId === id && !a.archived);
  const object = boot.objects.find((o) => o.slug === slug)!;
  return { object, listId, attrs: of(object.id), listAttrs: attrs.filter((a) => a.listId === listId && listId), attrsOf: of, objectOf: (id) => boot.objects.find((o) => o.id === id), members: boot.members, me: boot.me.id, currency: "GBP", tz: "Europe/London" };
};
const table = (headers: string[], ...rows: string[][]): FileTable => ({ name: "t.csv", headers, rows });
const OPT: ImportOptions = { match: null, mode: "both", createLinks: {}, onBad: "blank", emptyCells: "keep", fixed: {}, fixedEntry: {}, already: "update" };
const a = (slug: string, object = "people") => crm.attr(object, slug);
async function known(plan: Plan, o: ImportOptions, e: ImportEnv): Promise<Known> {
  const need = lookupsNeeded(plan, o, e), out: Known = { own: lookupOf(await crm.backend.records(e.object.id), need.uniques), links: new Map() };
  for (const l of need.links) out.links.set(l.objectId, lookupOf(await crm.backend.records(l.objectId), l.uniques));
  return out;
}
async function prepare(t: FileTable, e: ImportEnv, o: Partial<ImportOptions> = {}, columns: ColumnPlan[] = guessColumns(t, e)) {
  const options = { ...OPT, ...o }, plan = planOf(t, columns, options, e);
  return { plan, options, columns, checked: await check(t, plan, options, await known(plan, options, e), e) };
}
const go = async (t: FileTable, e: ImportEnv, o: Partial<ImportOptions> = {}, columns?: ColumnPlan[], control = new ImportControl(), onProgress: (p: RunProgress) => void = () => {}) => {
  const p = await prepare(t, e, o, columns);
  return { ...p, result: await run({ backend: crm.backend, env: e, plan: p.plan, checked: p.checked, options: p.options, control, model: (fn) => fn(crm.backend), onProgress }) };
};
beforeEach(async () => { crm = makeTestCrm(); await load(); });

describe("where columns go", () => {
  it("matches names, other words for them, and what's in them", () => {
    const e = env("people");
    const t = table(["First Name", "Surname", "Work email", "Mobile", "Job title", "Company", "Company website", "Favourite biscuit"], ["Zed", "Quill", "zed@quillworks.test", "07700 900123", "Head of ops", "Quillworks", "quillworks.test", "Hobnob"]);
    const g = guessColumns(t, e).map((c) => c.target);
    expect(g[0]).toMatchObject({ kind: "attr", attr: a("name").id, part: "first" });
    expect(g[1]).toMatchObject({ part: "last" });
    expect(g[2]).toMatchObject({ kind: "attr", attr: a("email_addresses").id });
    expect(g[3]).toMatchObject({ kind: "attr", attr: a("phone_numbers").id });
    expect(g[4]).toMatchObject({ kind: "attr", attr: a("job_title").id });
    expect(g[5]).toMatchObject({ kind: "link", attr: a("company").id, by: "$name" });
    expect(g[6]).toMatchObject({ kind: "link", attr: a("company").id, by: a("domains", "companies").id });
    expect(g[7]).toEqual({ kind: "skip" });
  });
  it("gives one attribute to one column, unless it holds several", () => {
    const at = (h: string[], r: string[], slug: string) => guessColumns(table(h, r), env("people")).filter((c) => c.target.kind === "attr" && c.target.attr === a(slug).id).length;
    expect(at(["Job title", "Role"], ["Baker", "Cook"], "job_title")).toBe(1);
    expect(at(["Email", "Home email"], ["a@x.test", "b@x.test"], "email_addresses")).toBe(2);
  });
  it("doesn't take a company's LinkedIn for the person's own", () => {
    const e = env("people"), t = table(["Name", "Company", "Company LinkedIn"], ["Zed Quill", "Quillworks", "https://linkedin.com/company/quillworks"]);
    const at = (more = {}) => guessColumns(t, e, more)[2].target;
    expect(at()).toMatchObject({ kind: "through", attr: a("linkedin", "companies").id });
    // with nobody allowed to add companies, it's left out rather than put on the person
    expect(at({ leaveLinks: new Map([[a("company").id, "None are here"]]) })).toEqual({ kind: "skip" });
  });
  it("knows a list's stages whatever they're called, and that a file of companies can go in it", async () => {
    const list = await crm.backend.saveList({ objectId: crm.object("companies").id, name: "Partners" }, [{ title: "Progress", type: "status", config: { options: [{ id: "o1", title: "Interviewing", color: "blue" }] } }]);
    await load();
    const e = env("companies", list.id), t = table(["Company", "Website", "Stage"], ["Zed Works", "zed.example", "Interviewing"]);
    expect(guessColumns(t, e)[2].target).toMatchObject({ kind: "attr", scope: "list", attr: attrs.find((x) => x.title === "Progress")!.id });
    expect(namesIts(t, e)).toBe(true);
    expect(namesIts(table(["Amount", "Colour"], ["5", "Red"]), e)).toBe(false);
  });
  it("offers email before anything else to recognise people by", async () => {
    const { plan } = await prepare(table(["Name", "Email"], ["Zed", "z@x.test"]), env("people"));
    expect(matchChoices(plan).map((m) => (typeof m === "string" ? m : m.slug))[0]).toBe("email_addresses");
  });
});

const where = (t: FileTable, slug: string) => {
  const e = env(slug);
  return Object.fromEntries(guessColumns(t, e, { idsAreOurs: false }).map((c, i) => {
    const x = c.target, at = "attr" in x ? [...e.attrs, ...e.listAttrs].find((y) => y.id === x.attr)!.slug : "";
    return [t.headers[i], x.kind === "attr" ? at + (x.part && x.part !== "full" ? `:${x.part}` : "") : x.kind === "link" ? `${at} by ${x.by === "$name" ? "name" : attrs.find((y) => y.id === x.by)!.slug}` : x.kind];
  }));
};
describe("files from other CRMs", () => {
  it("finds a place for what Attio writes", () => {
    expect(where(table(["Record ID", "Record", "Domains", "Team", "Primary location > Locality", "Primary location > Country code", "Last interaction", "Created at"], ["a1b20001-9c1e-4b1a-8d21-0f4e9a770001", "Quillworks", "quillworks.test, quill.test", "Una Reed, Ivo Marsh", "Leeds", "GB", "2026-11-20T09:14:00.000Z", "2025-01-14T10:02:11.000Z"]), "companies"))
      .toEqual({ "Record ID": "new", Record: "name", Domains: "domains", Team: "team by name", "Primary location > Locality": "primary_location:city", "Primary location > Country code": "primary_location:country", "Last interaction": "skip", "Created at": "new" });
  });
  it("finds a place for what HubSpot writes", () => {
    expect(where(table(["First Name", "Last Name", "Email", "Phone Number", "Mobile Phone Number", "Contact owner", "Associated Company", "Website URL", "City", "Country/Region", "Number of times contacted"], ["Una", "Reed", "una@quill.test", "020 7946 0018", "07700 900321", "Someone", "Quillworks", "quillworks.test", "Leeds", "United Kingdom", "4"]), "people"))
      .toEqual({ "First Name": "name:first", "Last Name": "name:last", Email: "email_addresses", "Phone Number": "phone_numbers", "Mobile Phone Number": "phone_numbers", "Contact owner": "owner", "Associated Company": "company by name", "Website URL": "company by domains", City: "primary_location:city", "Country/Region": "primary_location:country", "Number of times contacted": "skip" });
  });
  it("finds a place for what Pipedrive writes", () => {
    expect(where(table(["Deal - ID", "Deal - Title", "Deal - Value", "Deal - Organization", "Deal - Contact person", "Deal - Stage", "Deal - Status", "Deal - Expected close date", "Deal - Owner"], ["1", "Fit-out", "18000", "Kestrel", "Bea Lind", "Qualified", "Open", "2027-01-15", "Someone"]), "deals"))
      .toEqual({ "Deal - ID": "skip", "Deal - Title": "name", "Deal - Value": "value", "Deal - Organization": "associated_company by name", "Deal - Contact person": "associated_people by name", "Deal - Stage": "stage", "Deal - Status": "stage:outcome", "Deal - Expected close date": expect.any(String), "Deal - Owner": "owner" });
  });
  it("reads stages as their CRM writes them, and only makes the ones that are new, before won and lost", async () => {
    const e = env("deals"), me = e.me, stage = a("stage", "deals"), t = table(["Deal Name", "Deal Stage", "Amount"], ["One", "Contract Sent (Sales Pipeline)", "1"], ["Two", "Closed Won (Sales Pipeline)", "2"], ["Three", "closed lost (Sales Pipeline)", "3"], ["Four", "In Progress (Sales Pipeline)", "4"]);
    const { result, checked } = await go(t, e, { match: "$name", fixed: { [a("owner", "deals").id]: me } });
    expect(result).toMatchObject({ failures: [], fatal: null });
    expect(checked.counts.create).toBe(4);
    await load();
    const options = attrs.find((x) => x.id === stage.id)!.config.options!;
    expect(options.length).toBe(stage.config.options!.length + 1);
    expect(options.findIndex((o) => o.title === "Contract Sent")).toBeLessThan(options.findIndex((o) => o.title === "Won"));
    const of = (n: string) => options.find((o) => o.id === crm.backend.recordByName(n).values[stage.id])!.title;
    expect(["One", "Two", "Three", "Four"].map(of)).toEqual(["Contract Sent", "Won", "Lost", "In progress"]);
  });
  it("links every person in a cell, by name and by email", async () => {
    const e = env("deals"), t = table(["Name", "Associated people"], ["One", "Una Reed (una@quill.test);Ivo Marsh (ivo@quill.test)"], ["Two", "Una Reed (una@quill.test)"]);
    const { result } = await go(t, e, { match: "$name", createLinks: { [a("associated_people", "deals").id]: true }, fixed: { [a("owner", "deals").id]: e.me, [a("stage", "deals").id]: a("stage", "deals").config.options![0].id } });
    // both people, and the company their addresses are at
    expect(result).toMatchObject({ failures: [], linksCreated: 3 });
    const una = crm.backend.recordByName("Una Reed");
    expect(una.values[a("email_addresses").id]).toEqual(["una@quill.test"]);
    expect((crm.backend.recordByName("One").values[a("associated_people", "deals").id] as string[]).length).toBe(2);
  });
});

describe("percentages", () => {
  const read = async (...cells: string[]) => {
    const t = table(["Name", "Win probability"], ...cells.map((c, i) => [`Co ${i}`, c])), e = env("companies"), columns = guessColumns(t, e);
    columns[1] = { ...columns[1], target: suggestNew(t, 1, "object") };
    const { checked, plan } = await prepare(t, e, {}, columns), lane = plan.lanes.find((l) => l.isNew)!;
    expect(lane.attr.config.percent).toBe(true);
    return checked.rows.map((r) => r.values[lane.attr.id]);
  };
  it("takes 1 as 1%, as typing it does", async () => { expect(await read("1", "50", "100")).toEqual([0.01, 0.5, 1]); });
  it("takes 1 as 100% when the rest of the column is parts of one", async () => { expect(await read("0.9", "1", "0.2", "0")).toEqual([0.9, 1, 0.2, 0]); });
  it("always takes a % sign at its word", async () => { expect(await read("1%", "0.5%", "50%")).toEqual([0.01, 0.005, 0.5]); });
});

describe("importing the same thing again", () => {
  it("finds deals by name, and has nothing to do when nothing has changed", async () => {
    const e = env("deals"), fixed = { [a("owner", "deals").id]: e.me, [a("stage", "deals").id]: a("stage", "deals").config.options![0].id }, t = table(["Name", "Value"], ["Fit-out", "18000"], ["Refit", "200"]);
    await go(t, e, { match: "$name", fixed });
    const again = await prepare({ ...t, rows: [["Fit-out", "18000"], ["refit", "300"]] }, e, { match: "$name", fixed });
    expect(again.checked.counts).toMatchObject({ create: 0, update: 1, skip: 1, same: 1 });
  });
  it("takes back the file of what didn't go in, once it's fixed", async () => {
    const e = env("people"), match = a("email_addresses").id, t = table(["Name", "Email", "Job title"], ["Zed Quill", "zed@quill", "Baker"], ["Una Reed", "una@quill.test", "Cook"]);
    const first = await go(t, e, { match });
    const [headers, ...rows] = problemRows(t, first.result.failures);
    expect(rows).toHaveLength(1);
    rows[0][1] = "zed@quill.test";
    const again = await go({ ...t, headers, rows }, e, { match });
    expect(again.columns[3].target.kind).toBe("skip");
    expect(again.result).toMatchObject({ created: [], failures: [] });
    expect(crm.backend.recordByName("Zed Quill").values).toMatchObject({ [match]: ["zed@quill.test"], [a("job_title").id]: "Baker" });
  });
  it("gives the email to the person who was added by name only", async () => {
    const e = env("people"), match = a("email_addresses").id;
    await go(table(["Name"], ["Zed Quill"]), e);
    const { result } = await go(table(["Name", "Email"], ["Zed Quill", "zed@quill.test"]), e, { match });
    expect(result).toMatchObject({ created: [] });
    expect(crm.backend.recordByName("Zed Quill").values[match]).toEqual(["zed@quill.test"]);
  });
  it("adds to several values, or puts the file's in their place", async () => {
    const e = env("people"), match = a("email_addresses").id, phones = a("phone_numbers").id, t = (p: string) => table(["Name", "Email", "Phone"], ["Zed Quill", "zed@quill.test", p]);
    await go(t("07700 900123"), e, { match });
    await go(t("07700 900456"), e, { match });
    expect(crm.backend.recordByName("Zed Quill").values[phones]).toEqual(["+447700900123", "+447700900456"]);
    await go(t("07700 900789"), e, { match, several: "replace" });
    expect(crm.backend.recordByName("Zed Quill").values[phones]).toEqual(["+447700900789"]);
  });
  it("uses the stage and owner chosen for rows that don't say, and never over what's there", async () => {
    const e = env("deals"), stage = a("stage", "deals"), [first, second] = stage.config.options!, fixed = { [a("owner", "deals").id]: e.me, [stage.id]: first.id };
    await go(table(["Name", "Stage"], ["Fit-out", second.title], ["Refit", ""]), e, { match: "$name", fixed });
    expect(["Fit-out", "Refit"].map((n) => crm.backend.recordByName(n).values[stage.id])).toEqual([second.id, first.id]);
    await go(table(["Name", "Stage"], ["Fit-out", ""]), e, { match: "$name", fixed });
    expect(crm.backend.recordByName("Fit-out").values[stage.id]).toBe(second.id);
  });
});

describe("what the file is", () => {
  it("takes one impossible day, and one odd price, for what they are", () => {
    const t = table(["Born", "Spend"], ["13/04/1988", "£1,250.50"], ["04/05/1975", "£ 980"], ["31/02/1990", "about 20"], ["25/12/1991", "£12,000"]);
    expect(suggestNew(t, 0, "object").type).toBe("date");
    expect(suggestNew(t, 1, "object").type).toBe("currency");
  });
  it("knows people from companies from deals by their columns", () => {
    const boot = crm.backend.bootSync(crm.workspaceId), g = (h: string[], r: string[], name = "export.csv") => guessObject({ ...table(h, r), name }, boot.objects.filter((o) => ["companies", "people", "deals"].includes(o.slug)), (o) => env(o.slug))?.slug;
    expect(g(["First name", "Last name", "Email"], ["Una", "Reed", "u@x.test"])).toBe("people");
    expect(g(["Company name", "Website", "Employees"], ["Quillworks", "quillworks.test", "11-50"])).toBe("companies");
    expect(g(["Deal Name", "Deal Stage", "Amount"], ["One", "Won", "200"])).toBe("deals");
  });
});

describe("checking", () => {
  it("knows who's already here, who's twice in the file, and what can't be read", async () => {
    const there = (await crm.backend.records(crm.object("people").id)).find((r) => (r.values[a("email_addresses").id] as string[] | undefined)?.length)!;
    const email = (there.values[a("email_addresses").id] as string[])[0];
    const t = table(["Name", "Email"], ["Someone", email.toUpperCase()], ["Zed Quill", "zed@quill.test"], ["Zed Q", "zed@quill.test"], ["Nobody", "not an email"]);
    const { checked } = await prepare(t, env("people"), { match: a("email_addresses").id });
    // the third says nothing the second doesn't, but a name: the first one stays
    expect(checked.rows.map((r) => r.outcome)).toEqual(["update", "create", "skip", "create"]);
    expect(checked.rows[0].recordId).toBe(there.id);
    expect(checked.repeats).toBe(1);
    expect(checked.rows[3].problems).toHaveLength(1);
    expect(checked.rows[3].problems[0]).toMatchObject({ col: 1, fatal: false, message: "“not an email” isn’t an email address" });
    expect((await prepare(t, env("people"), { match: a("email_addresses").id, onBad: "row" })).checked.rows[3].outcome).toBe("problem");
  });
  it("skips what the mode leaves out", async () => {
    const t = table(["Name", "Email"], ["Zed Quill", "zed@quill.test"]);
    expect((await prepare(t, env("people"), { match: a("email_addresses").id, mode: "update" })).checked.counts).toMatchObject({ create: 0, skip: 1 });
  });
  it("undoes the guard an export put on a cell", async () => {
    const { checked } = await prepare(table(["Name", "Description"], ["Zed Ltd", "'=not a formula"]), env("companies"));
    expect(checked.rows[0].values[a("description", "companies").id]).toBe("=not a formula");
  });
  it("checks 50,000 rows without holding the page", async () => {
    const t = table(["Name", "Email"], ...Array.from({ length: 50_000 }, (_, i) => [`P ${i}`, `p${i}@bulk.test`]));
    let told = 0;
    const e = env("people"), plan = planOf(t, guessColumns(t, e), OPT, e);
    const c = await check(t, plan, { ...OPT, match: a("email_addresses").id }, { own: lookupOf([], [a("email_addresses").id]), links: new Map() }, e, { onProgress: () => { told++; } });
    expect(c.counts.create).toBe(50_000);
    expect(told).toBeGreaterThan(2);
  }, 30_000);
});

describe("importing", () => {
  it("makes new attributes, options and companies, links them, and saves every row", async () => {
    const e = env("people");
    const t = table(["Name", "Email", "Company", "Company website", "Tier"], ["Zed Quill", "zed@quillworks.test", "Quillworks", "quillworks.test", "Gold"], ["Una Reed", "una@quillworks.test", "Quillworks", "www.quillworks.test", "Silver"]);
    const columns = guessColumns(t, e);
    columns[4] = { ...columns[4], target: { kind: "new", scope: "object", title: "Tier", type: "select", multi: false } };
    const { result, checked } = await go(t, e, { match: a("email_addresses").id, createLinks: { [a("company").id]: true } }, columns);
    expect(checked.newLinks.size).toBe(1);
    expect(result).toMatchObject({ linksCreated: 1, fatal: null, failures: [], left: 0 });
    expect(result.created).toHaveLength(2);
    const zed = crm.backend.recordByName("Zed Quill"), una = crm.backend.recordByName("Una Reed"), co = crm.backend.recordByName("Quillworks");
    expect(zed.values[a("company").id]).toEqual([co.id]);
    expect(una.values[a("company").id]).toEqual([co.id]);
    await load();
    const tier = attrs.find((x) => x.title === "Tier")!;
    expect(tier).toMatchObject({ type: "select", objectId: e.object.id });
    expect(tier.slug).toBeTruthy();
    expect(tier.config.options!.map((o) => o.title)).toEqual(["Gold", "Silver"]);
    expect(zed.values[tier.id]).toBe(tier.config.options![0].id);
    expect(result.made.get("new:4")).toBe(tier.id);
  });
  it("fills an empty cell with nothing: what was there stays, unless asked to clear it", async () => {
    const e = env("people"), title = a("job_title").id, match = a("email_addresses").id;
    await go(table(["Name", "Email", "Job title"], ["Zed Quill", "zed@quill.test", "Baker"]), e, { match });
    const again = table(["Email", "Job title"], ["zed@quill.test", ""]);
    await go(again, e, { match });
    expect(crm.backend.recordByName("Zed Quill").values[title]).toBe("Baker");
    await go(again, e, { match, emptyCells: "clear" });
    expect(crm.backend.recordByName("Zed Quill").values[title]).toBeUndefined();
  });
  it("puts people in a list once, with the list's own values, however often it's run", async () => {
    const list = await crm.backend.saveList({ objectId: crm.object("people").id, name: "Hiring" }, [{ title: "Round", type: "text" }]);
    await load();
    const e = env("people", list.id), t = table(["Name", "Email", "Round"], ["Zed Quill", "zed@quill.test", "One"]);
    const match = a("email_addresses").id;
    expect((await go(t, e, { match })).result.entries).toBe(1);
    await go({ ...t, rows: [["Zed Quill", "zed@quill.test", "Two"]] }, e, { match });
    const entries = await crm.backend.entries(list.id);
    expect(entries).toHaveLength(1);
    expect(Object.values(entries[0].values)).toContain("Two");
  });
  it("waits when the connection drops, then carries on with the same rows", async () => {
    crm.backend.failNext("upsertRecords", new CrmError("OFFLINE", "You're offline."));
    const control = new ImportControl(), said: (string | null)[] = [];
    const t = table(["Name", "Email"], ["Zed Quill", "zed@quill.test"]);
    const { result } = await go(t, env("people"), { match: a("email_addresses").id }, undefined, control, (p) => { said.push(p.trouble); if (p.trouble) setTimeout(() => control.resume(), 5); });
    expect(said.some((s) => s?.includes("offline"))).toBe(true);
    expect(result.created).toHaveLength(1);
    expect(result.failures).toEqual([]);
  });
  it("sends fewer rows at a time when that's more than the database can do in one go", async () => {
    const send = crm.backend.upsertRecords.bind(crm.backend), sizes: number[] = [], said: (string | null)[] = [];
    crm.backend.upsertRecords = async (...q: Parameters<typeof send>) => { sizes.push(q[3].length); if (q[3].length > 60) throw toError({ code: "57014", message: "canceling statement due to statement timeout" }); return send(...q); };
    const t = table(["Name", "Email", "Company"], ...Array.from({ length: 250 }, (_, i) => [`P ${i}`, `p${i}@bulk.test`, `Slow Co ${i % 90}`]));
    const { result } = await go(t, env("people"), { match: a("email_addresses").id, createLinks: { [a("company").id]: true } }, undefined, undefined, (p) => said.push(p.trouble));
    expect([result.created.length, result.linksCreated, result.left, result.failures.length]).toEqual([250, 90, 0, 0]);
    expect(sizes.filter((n) => n > 60).length).toBeLessThanOrEqual(3);
    expect(said.every((x) => x === null)).toBe(true);
  });
  it("stops where it's told and says how many rows are left", async () => {
    const control = new ImportControl();
    const t = table(["Name", "Email"], ...Array.from({ length: 450 }, (_, i) => [`P ${i}`, `p${i}@bulk.test`]));
    const { result } = await go(t, env("people"), { match: a("email_addresses").id }, undefined, control, (p) => { if (p.phase === "rows" && p.done >= 200) control.stop(); });
    expect(result).toMatchObject({ stopped: true, left: 250 });
    expect(result.created).toHaveLength(200);
  });
  it("only counts what's wrong with the rows it got to", async () => {
    const control = new ImportControl();
    const t = table(["Name", "Email"], ...Array.from({ length: 450 }, (_, i) => [`P ${i}`, i % 100 === 7 ? "broken@" : `p${i}@bulk.test`]));
    const { result } = await go(t, env("people"), { match: a("email_addresses").id }, undefined, control, (p) => { if (p.phase === "rows" && p.done >= 200) control.stop(); });
    expect(result.failures.map((f) => f.n)).toEqual([7, 107]);
  });
  it("stops at once when every row would be refused", async () => {
    crm.backend.failNext("upsertRecords", new CrmError("CRM_FORBIDDEN", "You can't add people."));
    const { result } = await go(table(["Name"], ["Zed"], ["Una"]), env("people"));
    expect(result).toMatchObject({ fatal: "You can't add people.", left: 2 });
  });
  it("gives back the rows that didn't go in, as they were, with the reason", () => {
    const t = table(["Name", "Email"], ["Zed", "x"], ["Una", "u@x.test"]);
    expect(problemRows(t, [{ n: 0, col: 1, message: "“x” isn't an email address", leftOut: true }])).toEqual([["Name", "Email", "Problem"], ["Zed", "x", "Email: “x” isn't an email address (left empty)"]]);
  });
  it("names a new attribute after its column and guesses its type", () => { expect(suggestNew(table(["start_date"], ["12/01/2026"], ["25/01/2026"]), 0, "object")).toMatchObject({ title: "Start date", type: "date" }); });
});

/* ---------- a value put right once ---------- */
describe("values put right", () => {
  const swap = (cols: ColumnPlan[], col: number, replacements: ColumnPlan["replacements"]) => cols.map((c, i) => (i === col ? { ...c, replacements } : c));
  it("goes into every row that says it: a value, an option there is, a new one, nothing", async () => {
    const e = env("companies"), t = table(["Name", "Website", "Employee range", "Foundation date"], ["A1", "a1.test", "tiny", "soon"], ["B1", "b1.test", "tiny", "3 May 2019"], ["C1", "c1.test", "huge", "soon"], ["D1", "d1.test", "??", "soon"]);
    const size = a("employee_range", "companies"), born = a("foundation_date", "companies"), first = size.config.options![0];
    let cols = guessColumns(t, e).map((c, i): ColumnPlan => ({ ...c, addOptions: false, ...(i === 3 ? { target: { kind: "attr", scope: "object", attr: a("foundation_date", "companies").id } } : {}) }));
    expect((await prepare(t, e, {}, cols)).checked.counts.blanked).toBe(7);
    cols = swap(swap(cols, 2, { tiny: { value: first.id }, huge: { option: { title: "Enormous", color: "teal" } }, "??": { value: null } }), 3, { soon: { value: "2027-01-31" } });
    const { result } = await go(t, e, {}, cols);
    expect(result.failures).toEqual([]);
    const [a1, b1, c1, d1] = ["A1", "B1", "C1", "D1"].map((n) => crm.backend.recordByName(n).values);
    expect([a1[size.id], b1[size.id], d1[size.id] ?? null]).toEqual([first.id, first.id, null]);
    expect([a1[born.id], b1[born.id], c1[born.id]]).toEqual(["2027-01-31", "2019-05-03", "2027-01-31"]);
    await load();
    expect(attrs.find((x) => x.id === size.id)!.config.options!.find((o) => o.id === c1[size.id])).toMatchObject({ title: "Enormous", color: "teal" });
  });
  it("asks about a size that isn't one, and doesn't make it an option", async () => {
    const e = env("companies"), size = a("employee_range", "companies"), t = table(["Name", "Employee range"], ["A1", "soon"], ["B1", size.config.options![1].title], ["C1", "tiny"]);
    const { checked, plan } = await prepare(t, e, {}, swap(guessColumns(t, e), 1, { tiny: { option: { title: "Tiny", color: "red" } } })), lane = plan.lanes.find((l) => l.attr.id === size.id)!;
    expect([...lane.newOptions.values()].map((o) => o.title)).toEqual(["Tiny"]);
    expect(checked.rows.map((r) => r.values[size.id] ?? null)).toEqual([null, size.config.options![1].id, [...lane.newOptions.values()][0].id]);
    expect(checked.counts.blanked).toBe(1);
  });
  it("two spellings can become one new option", async () => {
    const e = env("companies"), t = table(["Name", "Categories"], ["A1", "Cafe"], ["B1", "Coffee shop; Cafe"]);
    const at = guessColumns(t, e), replacements = { Cafe: { option: { title: "Coffee shop", color: "red" as const } } };
    const { plan, checked } = await prepare(t, e, {}, swap(at, 1, replacements)), id = a("categories", "companies").id;
    expect([...plan.lanes.find((l) => l.attr.id === id)!.newOptions.values()].map((o) => o.title)).toEqual(["Coffee shop"]);
    expect(checked.rows.map((r) => (r.values[id] as string[]).length)).toEqual([1, 1]);
  });
  it("one that's gone since counts as not chosen", async () => {
    const e = env("companies"), t = table(["Name", "Employee range"], ["A1", "tiny"]);
    const { checked } = await prepare(t, e, {}, guessColumns(t, e).map((c) => ({ ...c, addOptions: false, replacements: { tiny: { value: "no-such-option" } } })));
    expect(checked.rows[0].problems[0].message).toBe("“tiny” isn't an option in Employee range");
  });
  it("links a name the CRM doesn't know to a record that's here", async () => {
    const e = env("people"), [co] = await crm.backend.records(crm.object("companies").id), t = table(["Name", "Company"], ["Zed Quill", "That place"]);
    const cols = guessColumns(t, e).map((c, i) => (i === 1 ? { ...c, replacements: { "That place": { value: [co.id] } } } : c));
    await go(t, e, {}, cols);
    expect(crm.backend.recordByName("Zed Quill").values[a("company").id]).toEqual([co.id]);
  });
  it("lists what a column says: what can't be used first, then what's said most", () => {
    const e = env("companies"), t = table(["Name", "Foundation date"], ["A", "2019-01-02"], ["B", "2019-01-02"], ["C", "soon"], ["D", "2020-01-02"], ["E", "2019-01-02"]), plan = planOf(t, guessColumns(t, e), OPT, e);
    expect(valuesOf(t, 1, plan.lanes.find((l) => l.attr.slug === "foundation_date")!, e).map((v) => [v.text, v.count, !!v.error])).toEqual([["soon", 1, true], ["2019-01-02", 3, false], ["2020-01-02", 1, false]]);
  });
  it("someone who can't add options leaves them out, and the import still goes through", async () => {
    const e: ImportEnv = { ...env("companies"), levelOf: () => 2 }, t = table(["Name", "Employee range"], ["A1", "tiny"]);
    const { plan, result } = await go(t, e, {}, guessColumns(t, e).map((c) => ({ ...c, addOptions: true, replacements: { tiny: { option: { title: "New one", color: "red" as const } } } })));
    expect(plan.lanes.every((l) => !l.newOptions.size)).toBe(true);
    expect(result).toMatchObject({ fatal: null, created: [expect.any(String)] });
  });
  it("only stays while the column goes to the same place", () => {
    expect(sameKind({ kind: "attr", scope: "object", attr: "x" }, { kind: "attr", scope: "object", attr: "x" })).toBe(true);
    expect(sameKind({ kind: "attr", scope: "object", attr: "x" }, { kind: "attr", scope: "object", attr: "y" })).toBe(false);
    expect(sameKind({ kind: "new", scope: "object", title: "A", type: "text", multi: false }, { kind: "new", scope: "object", title: "B", type: "text", multi: false })).toBe(true);
  });
});

/* ---------- the company, from the same file ---------- */
describe("filling linked records from the same file", () => {
  const HEAD = ["Name", "Company", "Company website", "Company description", "Company employee range", "Company city"];
  const size = () => a("employee_range", "companies");
  it("knows columns that are about the company, and only when there's one that says which", () => {
    const e = env("people"), g = guessColumns(table(HEAD, ["Zed Quill", "Quillworks", "quillworks.test", "Pens", "11-50", "Leeds"]), e).map((c) => c.target);
    expect(g[3]).toEqual({ kind: "through", via: a("company").id, attr: a("description", "companies").id });
    expect(g[4]).toMatchObject({ kind: "through", attr: size().id });
    expect(g[5]).toMatchObject({ kind: "through", attr: a("primary_location", "companies").id, part: "city" });
    expect(guessColumns(table(["Name", "Company description"], ["Zed", "Pens"]), e)[1].target.kind).not.toBe("through");
  });
  it("makes one company of its rows, fills it, says where they disagree, and links them", async () => {
    const t = table(HEAD, ["Zed Quill", "Quillworks", "quillworks.test", "", "11-50", "Leeds"], ["Una Reed", "Quillworks Ltd", "www.quillworks.test", "Pens", "51-200", ""], ["Ida Moss", "Quillworks", "", "Ink", "", ""]);
    const { checked, result } = await go(t, env("people"), { createLinks: { [a("company").id]: true } });
    expect(checked.newLinks.size).toBe(1);
    const link = [...checked.newLinks.values()][0];
    expect(link.rows).toBe(3);
    expect(link.clashes.map((c) => [c.attr, c.n])).toEqual(expect.arrayContaining([[size().id, 1], [a("description", "companies").id, 2]]));
    expect(result).toMatchObject({ linksCreated: 1, failures: [] });
    const co = crm.backend.recordByName("Quillworks"), v = co.values;
    expect(v[a("description", "companies").id]).toBe("Pens");
    expect(size().config.options!.find((o) => o.id === v[size().id])?.title.replace(/\D+/g, "-")).toBe("11-50");
    expect(v[a("primary_location", "companies").id]).toMatchObject({ city: "Leeds" });
    for (const n of ["Zed Quill", "Una Reed", "Ida Moss"]) expect(crm.backend.recordByName(n).values[a("company").id]).toEqual([co.id]);
  });
  it("fills in only what a company that's here doesn't have, unless told to replace or leave it", async () => {
    const o = crm.object("companies").id, [site, about, born] = ["domains", "description", "foundation_date"].map((x) => a(x, "companies").id);
    const { saved: [{ id }] } = await crm.backend.saveRecords(o, [{ values: { [a("name", "companies").id]: "Here Ltd", [site]: ["here.test"], [about]: "Ours" } }]);
    const t = table(["Name", "Company website", "Company description", "Company foundation date"], ["Zed Quill", "here.test", "Theirs", "2001-02-03"]), now = async () => (await crm.backend.recordsById([id]))[0].values;
    const left = await go(t, env("people"), { linked: "leave" });
    expect([left.checked.fills.size, (await now())[born] ?? null]).toEqual([0, null]);
    const filled = await go(t, env("people"));
    expect(filled.checked.fills.get(id)).toMatchObject({ values: { [born]: "2001-02-03" }, differs: [about] });
    expect(filled.result.linksUpdated).toBe(1);
    expect(await now()).toMatchObject({ [about]: "Ours", [born]: "2001-02-03" });
    await go(t, env("people"), { linked: "replace" });
    expect((await now())[about]).toBe("Theirs");
  });
  it("says so when a row's company can't be told, or a column has no company to go with", async () => {
    const t = table(["Name", "Company", "Company description"], ["Zed Quill", "", "Pens"]), e = env("people");
    const cols = guessColumns(t, e).map((c, i): ColumnPlan => (i === 1 ? { ...c, target: { kind: "link", scope: "object", attr: a("company").id, by: "$name" } } : i === 2 ? { ...c, target: { kind: "through", via: a("company").id, attr: a("description", "companies").id } } : c));
    expect((await prepare(t, e, {}, cols)).checked.rows[0].problems[0].message).toMatch(/doesn't say which company/);
    expect(planOf(t, cols.map((c, i) => (i === 1 ? { ...c, target: { kind: "skip" as const } } : c)), OPT, e).problems[0]).toMatch(/needs a column that says which company/);
  });
  it("marks what it makes with the import, so both can be taken back out", async () => {
    const t = table(["Name", "Company", "Company description"], ["Zed Quill", "Quillworks", "Pens"]), e = env("people"), i = await crm.backend.saveImport({ kind: "records", name: "x", status: "running" });
    const p = await prepare(t, e, { createLinks: { [a("company").id]: true } });
    await run({ backend: crm.backend, env: e, plan: p.plan, checked: p.checked, options: p.options, control: new ImportControl(), importId: i.id, model: (fn) => fn(crm.backend), onProgress: () => {} });
    await crm.backend.saveImport({ id: i.id, status: "done" });
    expect(await crm.backend.undoImport(i.id)).toEqual({ removed: 2, kept: 0 });
  });
});
