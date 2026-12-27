/* The files Attio writes, with its own column titles and options (read from Attio itself; the people and companies are made up). */
import { beforeEach, describe, expect, it } from "vitest";
import type { Attribute, Id } from "../../../../supabase/functions/_shared/crm/types";
import { makeTestCrm, type TestCrm } from "../../data/testkit";
import { check, guessColumns, guessObject, ImportControl, inPlaces, lookupOf, lookupsNeeded, matchChoices, namesIn, planOf, run, usualValue, type ColumnPlan, type FileTable, type ImportEnv, type ImportOptions, type Known } from "./engine";
import { fromList } from "./guess";
import { listFor, listNameOf } from "./lists";
import { tableOf } from "./source";

let crm: TestCrm;
let attrs: Attribute[];
const load = async () => { attrs = (await crm.backend.boot(crm.workspaceId)).attributes; };
const env = (slug: string, listId: Id | null = null): ImportEnv => {
  const boot = crm.backend.bootSync(crm.workspaceId), of = (id: Id) => attrs.filter((a) => a.objectId === id && !a.archived);
  const object = boot.objects.find((o) => o.slug === slug)!;
  return { object, listId, attrs: of(object.id), listAttrs: attrs.filter((a) => a.listId === listId && listId), attrsOf: of, objectOf: (id) => boot.objects.find((o) => o.id === id), members: boot.members, me: boot.me.id, currency: "GBP", tz: "Europe/London" };
};
beforeEach(async () => { crm = makeTestCrm(); await load(); });

const ID = (n: number) => `${n.toString(16).padStart(8, "0")}-aaaa-4bbb-8ccc-ddddeeeeffff`;
const AUTO = ["First calendar interaction", "Last calendar interaction", "Next calendar interaction", "First email interaction", "Last email interaction", "First interaction", "Last interaction", "Next interaction"];
const CONNECTION = ["Connection strength (legacy)", "Connection strength", "Strongest connection"];
const autos = ["2025-03-01T10:00:00.000Z", "2026-11-02T10:00:00.000Z", "", "2025-03-01T09:00:00.000Z", "2026-11-20T09:30:00.000Z", "2025-03-01T09:00:00.000Z", "2026-11-20T09:30:00.000Z", ""];
export const COMPANIES: FileTable = {
  name: "Companies - All Companies.csv",
  headers: ["Record ID", "Name", "Domains", "Description", "Team", "Categories", "Primary location", "Logo URL", "AngelList", "Facebook", "Instagram", "LinkedIn", "Twitter", "Twitter follower count", "Estimated ARR", "Funding raised", "Foundation date", "Employee range", ...AUTO, ...CONNECTION, "Associated deals", "Created at", "Created by"],
  rows: [
    [ID(1), "Orbit Works", "orbit-works.test, orbitworks.test", "Rockets, mostly", "Una Vale, Ivo Marsh", "Aerospace, Import & Export", "Leeds, West Yorkshire, United Kingdom", "https://logos.test/orbit.png", "", "https://facebook.com/orbitworks", "", "https://linkedin.com/company/orbitworks", "orbitworks", "1204", "$1M-$10M", "2500000", "2014-05-01", "11-50", ...autos, "62.5", "Strong", "Dana Whitfield", "Orbit pilot, Orbit renewal", "2025-02-28T16:20:00.000Z", "Dana Whitfield"],
    [ID(2), "Birch Foods", "birch-foods.test", "", "", "Construction Contractors & Services, Sports & Fitness", "Bath, United Kingdom", "", "", "", "", "", "", "", "<$1M", "", "", "10K-50K", ...autos.map(() => ""), "0", "Very weak", "", "", "2025-06-01T08:00:00.000Z", "Dana Whitfield"],
    [ID(3), "Nova Freight", "nova-freight.test", "Lorries", "", "Import & Export", "", "", "", "", "", "", "", "", "$1B-$10B", "120000000", "1999-01-01", "100K+", ...autos.map(() => ""), "0", "Very weak", "", "", "2025-06-01T08:00:00.000Z", "Dana Whitfield"],
  ],
};
export const PEOPLE: FileTable = {
  name: "People - All People.csv",
  headers: ["Record ID", "Name", "Email addresses", "Description", "Company", "Job title", "Avatar URL", "Phone numbers", "Primary location", "AngelList", "Facebook", "Instagram", "LinkedIn", "Twitter", "Twitter follower count", ...AUTO, ...CONNECTION, "Associated deals", "Created at", "Created by"],
  rows: [
    [ID(11), "Una Vale", "una@orbit-works.test, una.vale@gmail.com", "Met at the fair", "Orbit Works", "Head of Buying", "https://faces.test/una.png", "+44 20 7946 0011, +44 7700 900123", "Leeds, United Kingdom", "", "", "", "https://linkedin.com/in/unavale", "unavale", "88", ...autos, "62.5", "Strong", "Dana Whitfield", "Orbit pilot", "2025-02-28T16:20:00.000Z", "Dana Whitfield"],
    [ID(12), "Ivo Marsh", "", "", "Orbit Works", "", "", "", "", "", "", "", "", "", "", ...autos.map(() => ""), "0", "Very weak", "", "", "2025-06-01T08:00:00.000Z", "Dana Whitfield"],
  ],
};
export const DEALS: FileTable = {
  name: "Deals - All Deals.csv",
  headers: ["Record ID", "Deal name", "Deal stage", "Deal owner", "Deal value", "Associated people", "Associated company", "Created at", "Created by"],
  rows: [
    [ID(21), "Orbit pilot", "Won 🎉", "Dana Whitfield", "12000", "Una Vale, Ivo Marsh", "Orbit Works", "2025-02-28T16:20:00.000Z", "Dana Whitfield"],
    [ID(22), "Orbit renewal", "In Progress", "Dana Whitfield", "18500.50", "Una Vale", "Orbit Works", "2025-09-01T08:00:00.000Z", "Dana Whitfield"],
    [ID(23), "Birch trial", "Lead", "", "", "", "Birch Foods", "2025-09-01T08:00:00.000Z", "Dana Whitfield"],
    [ID(24), "Nova routes", "Lost", "Dana Whitfield", "900", "", "Nova Freight", "2025-09-01T08:00:00.000Z", "Dana Whitfield"],
  ],
};
export const LIST: FileTable = {
  name: "Investor outreach - All.csv",
  headers: ["Record ID", "Entry ID", "Record", "Email addresses", "Role", "Added to list at", "Added to list by"],
  rows: [
    [ID(11), ID(91), "Una Vale", "una@orbit-works.test", "Founder", "2026-01-05T10:00:00.000Z", "Dana Whitfield"],
    [ID(12), ID(92), "Ivo Marsh", "", "Investor", "2026-01-06T10:00:00.000Z", "Dana Whitfield"],
    [ID(11), ID(93), "Una Vale", "una@orbit-works.test", "Investor", "2026-02-05T10:00:00.000Z", "Dana Whitfield"],
  ],
};

/** Where each column goes, in words. */
function where(t: FileTable, e: ImportEnv, columns: ColumnPlan[] = guessColumns(t, e, { idsAreOurs: false })): Record<string, string> {
  const title = (id: Id) => [...e.attrs, ...e.listAttrs].find((a) => a.id === id)?.title ?? id;
  return Object.fromEntries(columns.map((c, i) => { const x = c.target; return [t.headers[i], x.kind === "skip" ? `- ${c.why ?? ""}` : x.kind === "new" ? `new ${x.scope === "list" ? "in the list, " : ""}${x.title}: ${x.type}` : x.kind === "attr" ? `${title(x.attr)}${x.scope === "list" ? " (list)" : ""}` : x.kind === "link" ? `${title(x.attr)}, by ${x.by === "$name" ? "name" : "ID"}` : x.kind]; }));
}
const OPT: ImportOptions = { match: null, mode: "both", createLinks: {}, onBad: "blank", emptyCells: "keep", fixed: {}, fixedEntry: {}, already: "update" };
/** As the page does it: what it suggests, taken as it is. */
async function bring(t: FileTable, slug: string, listId: Id | null = null, o: Partial<ImportOptions> = {}) {
  await load();
  const e = env(slug, listId), columns = guessColumns(t, e, { idsAreOurs: false }), first = planOf(t, columns, { match: null }, e), can = matchChoices(first)[0];
  const usual = (list: Attribute[]) => Object.fromEntries(list.flatMap((a) => { const v = usualValue(a, e); return v === undefined ? [] : [[a.id, v]]; }));
  const options: ImportOptions = { ...OPT, match: can ? (typeof can === "string" ? can : can.id) : null, fixed: usual(e.attrs), fixedEntry: usual(e.listAttrs), createLinks: Object.fromEntries(e.attrs.filter((a) => a.type === "record").map((a) => [a.id, e.objectOf(a.config.objects?.[0] ?? "")?.slug !== "deals"])), ...o };
  const plan = planOf(t, columns, options, e), need = lookupsNeeded(plan, options, e);
  const known: Known = { own: lookupOf(await crm.backend.records(e.object.id), need.uniques), links: new Map(), ...(listId ? { entries: new Map([...inPlaces(await crm.backend.entries(listId))].map(([id, all]) => [id, all.map((x) => x.values)])) } : {}) };
  for (const l of need.links) known.links.set(l.objectId, lookupOf(await crm.backend.records(l.objectId), l.uniques));
  const checked = await check(t, plan, options, known, e);
  const result = await run({ backend: crm.backend, env: e, plan, checked, options, control: new ImportControl(), model: (fn) => fn(crm.backend), onProgress: () => {} });
  await load();
  return { e, plan, checked, result };
}
const attr = (object: string, title: string) => { const boot = crm.backend.bootSync(crm.workspaceId), id = boot.objects.find((o) => o.slug === object)!.id; return attrs.find((a) => a.objectId === id && a.title === title)!; };
const option = (a: Attribute, id: unknown) => a.config.options?.find((o) => o.id === id)?.title;
const makeList = async (name: string) => { const e = env("people"), l = await listFor(crm.backend, [], e.object, name); await load(); return l.id; };

const FROM_MAIL = "- Kanbo works this out for itself, from your email and calendar.", BY = "- Kanbo keeps this itself. Here it's whoever brings them in.", PICTURE = "- A link to a picture where the file came from. It may stop working once you leave there.", COUNT = "- It was counted where the file came from. Nothing here would keep it up to date.";
const LEFT = Object.fromEntries([...AUTO, ...CONNECTION].map((h) => [h, FROM_MAIL]));

describe("where Attio's columns go", () => {
  it("puts every one of a company's on ours, and leaves out what Attio filled in, saying why", () => {
    expect(where(COMPANIES, env("companies"))).toEqual({
      "Record ID": "new Old ID: text", Name: "Name", Domains: "Domains", Description: "Description", Team: "Team, by name", Categories: "Categories", "Primary location": "Primary location", "Logo URL": PICTURE, AngelList: "- ",
      Facebook: "Facebook", Instagram: "Instagram", LinkedIn: "LinkedIn", Twitter: "X (Twitter)", "Twitter follower count": COUNT, "Estimated ARR": "Estimated revenue", "Funding raised": "Funding raised", "Foundation date": "Foundation date", "Employee range": "Employee range",
      ...LEFT, "Associated deals": "Associated deals, by name", "Created at": "new First created: date", "Created by": BY,
    });
  });
  it("and a person's and a deal's", () => {
    expect(where(PEOPLE, env("people"))).toEqual({
      "Record ID": "new Old ID: text", Name: "Name", "Email addresses": "Email addresses", Description: "Description", Company: "Company, by name", "Job title": "Job title", "Avatar URL": PICTURE, "Phone numbers": "Phone numbers", "Primary location": "Primary location", AngelList: "- ",
      Facebook: "Facebook", Instagram: "Instagram", LinkedIn: "LinkedIn", Twitter: "X (Twitter)", "Twitter follower count": COUNT, ...LEFT, "Associated deals": "Associated deals, by name", "Created at": "new First created: date", "Created by": BY,
    });
    expect(where(DEALS, env("deals"))).toEqual({
      "Record ID": "new Old ID: text", "Deal name": "Name", "Deal stage": "Stage", "Deal owner": "Owner", "Deal value": "Value", "Associated people": "Associated people, by name", "Associated company": "Associated company, by name", "Created at": "new First created: date", "Created by": BY,
    });
  });
  it("knows what each file is full of", () => {
    const boot = crm.backend.bootSync(crm.workspaceId), of = (t: FileTable) => guessObject(t, boot.objects.filter((o) => o.enabled), (o) => env(o.slug))?.slug;
    expect([COMPANIES, PEOPLE, DEALS, LIST].map(of)).toEqual(["companies", "people", "deals", "people"]);
    expect([fromList(LIST.headers), fromList(PEOPLE.headers)]).toEqual([true, false]);
  });
  it("keeps what a list says about each place in the list itself", async () => {
    expect(where(LIST, env("people"))).toMatchObject({ "Entry ID": "- An ID for a place in a list, where the file came from. It means nothing here.", "Added to list at": "- The day it was put in a list. To keep it, import this file into a list.", "Added to list by": BY });
    const id = await makeList("Investor outreach");
    expect(where(LIST, env("people", id))).toEqual({ "Record ID": "new Old ID: text", "Entry ID": "new in the list, Old ID: text", Record: "Name", "Email addresses": "Email addresses", Role: "new in the list, Role: select", "Added to list at": "new in the list, First added: date", "Added to list by": BY });
    // a list of deals: "Stage" is the list's, "Deal stage" is the deal's
    const deals = (await listFor(crm.backend, [], env("deals").object, "Renewals")).id;
    await load();
    expect(where({ name: "Renewals.csv", headers: ["Record ID", "Entry ID", "Deal name", "Deal stage", "Stage", "Owner"], rows: [[ID(21), ID(95), "Orbit pilot", "Lead", "Quoted", "Dana Whitfield"]] }, env("deals", deals))).toMatchObject({ "Deal stage": "Stage", Stage: "new in the list, Stage: status", Owner: "new in the list, Owner: text" });
  });
});

describe("bringing Attio's files in", () => {
  it("brings companies, people and deals in as they were, and the same files again change nothing", async () => {
    const first = [await bring(COMPANIES, "companies"), await bring(PEOPLE, "people"), await bring(DEALS, "deals")];
    expect(first.map((x) => [x.result.created.length, x.result.fatal])).toEqual([[3, null], [0, null], [4, null]]);       // (the people were made with their company, by name, and their own file fills them in)
    const orbit = crm.backend.recordByName("Orbit Works"), birch = crm.backend.recordByName("Birch Foods"), nova = crm.backend.recordByName("Nova Freight");
    const arr = attr("companies", "Estimated revenue"), size = attr("companies", "Employee range");
    expect([orbit, birch, nova].map((r) => [option(arr, r.values[arr.id]), option(size, r.values[size.id])])).toEqual([["£1M-£10M", "11-50"], ["Under £1M", "10K-50K"], ["£1B-£10B", "100K+"]]);
    expect(first[0].plan.lanes.filter((l) => l.newOptions.size).map((l) => l.attr.title)).toEqual(["Categories"]);          // no second range, only the kinds of business we don't have
    const kinds = attr("companies", "Categories");
    expect([orbit, birch].map((r) => (r.values[kinds.id] as string[]).map((x) => option(kinds, x)))).toEqual([["Aerospace", "Import & Export"], ["Construction Contractors & Services", "Sports & Fitness"]]);
    expect(orbit.values[attr("companies", "First created").id]).toBe("2025-02-28");
    expect(orbit.values[attr("companies", "Old ID").id]).toBe(ID(1));
    const stage = attr("deals", "Stage"), deal = (n: string) => crm.backend.recordByName(n).values;
    expect(["Orbit pilot", "Orbit renewal", "Birch trial", "Nova routes"].map((n) => option(stage, deal(n)[stage.id]))).toEqual(["Won", "In progress", "Lead", "Lost"]);
    expect(first[2].plan.lanes.find((l) => l.attr.id === stage.id)!.newOptions.size).toBe(0);
    expect(deal("Orbit renewal")).toMatchObject({ [attr("deals", "Value").id]: 18500.5, [attr("deals", "Associated company").id]: [orbit.id], [attr("deals", "First created").id]: "2025-09-01" });
    expect(crm.backend.recordByName("Una Vale").values).toMatchObject({ [attr("people", "Company").id]: [orbit.id], [attr("people", "Email addresses").id]: ["una@orbit-works.test", "una.vale@gmail.com"] });
    const all = async () => Promise.all(["companies", "people", "deals"].map(async (s) => (await crm.backend.records(env(s).object.id)).length)), before = await all();
    const again = [await bring(COMPANIES, "companies"), await bring(PEOPLE, "people"), await bring(DEALS, "deals")];
    expect(again.map((x) => [x.result.created.length, x.result.linksCreated, x.checked.newLinks.size])).toEqual([[0, 0, 0], [0, 0, 0], [0, 0, 0]]);
    expect(await all()).toEqual(before);
  });

  it("puts somebody who's in the list twice in it twice, and finds each place again", async () => {
    await bring(PEOPLE, "people");
    const id = await makeList("Investor outreach"), first = await bring(LIST, "people", id), una = crm.backend.recordByName("Una Vale").id;
    expect(first.checked).toMatchObject({ again: 1, repeats: 0 });
    const role = () => attrs.find((a) => a.listId === id && a.title === "Role")!, added = () => attrs.find((a) => a.listId === id && a.title === "First added")!;
    const said = async () => (await crm.backend.entries(id)).map((e) => [e.recordId === una, option(role(), e.values[role().id]), e.values[added().id]]);
    expect(await said()).toEqual([[true, "Founder", "2026-01-05"], [false, "Investor", "2026-01-06"], [true, "Investor", "2026-02-05"]]);
    // its table shows them, without anyone having to look for the columns
    const views = (await crm.backend.boot(crm.workspaceId)).views.filter((v) => v.listId === id);
    expect(views.map((v) => v.config.columns.map((c) => c.col.attr))).toEqual([["$name", role().id, added().id]]);
    const second = await bring({ ...LIST, rows: LIST.rows.map((r, i) => (i === 2 ? r.map((c) => (c === "Investor" ? "Adviser" : c)) : r)) }, "people", id);
    expect(second.checked.counts).toMatchObject({ create: 0, update: 1, skip: 2 });
    expect(await said()).toEqual([[true, "Founder", "2026-01-05"], [false, "Investor", "2026-01-06"], [true, "Adviser", "2026-02-05"]]);
  });

  it("takes a place somebody was given by hand as the first of the file's", async () => {
    await bring(PEOPLE, "people");
    const id = await makeList("Investor outreach"), una = crm.backend.recordByName("Una Vale").id;
    await crm.backend.saveEntries(id, [{ recordId: una, values: {} }]);
    await bring(LIST, "people", id);
    expect((await crm.backend.entries(id)).filter((e) => e.recordId === una)).toHaveLength(2);
  });

  it("only gives a place in a list what new ones get when it's new", async () => {
    await bring(PEOPLE, "people");
    const e = env("people"), list = await crm.backend.saveList({ objectId: e.object.id, name: "Calls" }, [{ title: "Step", type: "select", config: { options: [{ id: "a", title: "To call", color: "grey" }, { id: "b", title: "Called", color: "green" }] }, defaultValue: "a" } as Partial<Attribute>]);
    await load();
    const step = attrs.find((a) => a.listId === list.id)!, now = async () => (await crm.backend.entries(list.id)).map((x) => option(step, x.values[step.id]));
    const t = (...rows: string[][]): FileTable => ({ name: "Calls.csv", headers: ["Name", "Email addresses", "Step"], rows });
    // the second row about Una says what the first left open
    await bring(t(["Una Vale", "una@orbit-works.test", ""], ["Una Vale", "una@orbit-works.test", "Called"], ["Ivo Marsh", "ivo@orbit-works.test", ""]), "people", list.id);
    expect(await now()).toEqual(["Called", "To call"]);
    // and a file that says nothing of it later leaves it
    await bring(t(["Una Vale", "una@orbit-works.test", ""], ["Ivo Marsh", "ivo@orbit-works.test", "Called"]), "people", list.id);
    expect(await now()).toEqual(["Called", "Called"]);
  });
});

it("drops the mark a file can have in front of every word, against sums in a spreadsheet", () => {
  const t = tableOf({ name: "t.csv", header: 0, rows: [["'Name", "'Phone numbers", "Notes"], ["'Una Vale", "'+44 20 7946 0011", "'Tis fine"], ["'Ivo Marsh", "", "Fine"]] });
  expect(t.headers).toEqual(["Name", "Phone numbers", "Notes"]);
  expect(t.rows).toEqual([["Una Vale", "'+44 20 7946 0011", "'Tis fine"], ["Ivo Marsh", "", "Fine"]]);       // (a lone "'+44" loses it when it's read)
});
it("doesn't split a name at its own comma", () => {
  const here = (n: string) => n === "Birch, Oak and Ash";
  expect(namesIn("Birch, Oak and Ash, Orbit Works", false, here)).toEqual(["Birch, Oak and Ash", "Orbit Works"]);
  expect(namesIn("Birch, Oak and Ash", false, here)).toEqual(["Birch, Oak and Ash"]);
});
it("calls the list what the file is called", () => {
  expect(["Investor outreach - All.csv", "Investor outreach.csv", "investors_2026-12-27.csv", "Seed round export (1).csv", "export.csv"].map(listNameOf)).toEqual(["Investor outreach", "Investor outreach", "Investors", "Seed round", "Imported list"]);
});
