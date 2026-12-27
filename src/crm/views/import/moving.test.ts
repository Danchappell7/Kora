/* What someone moving in from another CRM brings, and what must never be saved wrong without the page saying so first. */
import { beforeEach, describe, expect, it } from "vitest";
import type { Attribute, Id } from "../../../../supabase/functions/_shared/crm/types";
import { makeTestCrm, type TestCrm } from "../../data/testkit";
import {
  check, guessColumns, ImportControl, lookupOf, lookupsNeeded, planOf, run, valuesOf,
  type ColumnPlan, type FileTable, type ImportEnv, type ImportOptions, type Known, type Plan,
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
async function prepare(t: FileTable, e: ImportEnv, o: Partial<ImportOptions> = {}, change: (c: ColumnPlan, i: number) => ColumnPlan = (c) => c) {
  const options = { ...OPT, ...o }, columns = guessColumns(t, e, { idsAreOurs: false }).map(change), plan = planOf(t, columns, options, e);
  return { plan, options, columns, checked: await check(t, plan, options, await known(plan, options, e), e) };
}
const go = async (t: FileTable, e: ImportEnv, o: Partial<ImportOptions> = {}, change?: (c: ColumnPlan, i: number) => ColumnPlan) => {
  const p = await prepare(t, e, o, change);
  return { ...p, result: await run({ backend: crm.backend, env: e, plan: p.plan, checked: p.checked, options: p.options, control: new ImportControl(), model: (fn) => fn(crm.backend), onProgress: () => {} }) };
};
beforeEach(async () => { crm = makeTestCrm(); await load(); });

describe("amounts", () => {
  const AMOUNTS = ["£1,000", "$25,000", "€9.500,00", "£2,000", "£2,000"];
  const deals = () => table(["Deal name", "Deal value"], ...AMOUNTS.map((v, i) => [`D${i}`, v]));
  const saved = async () => { const value = a("value", "deals").id; return AMOUNTS.map((_, i) => crm.backend.recordByName(`D${i}`).values[value] ?? null); };

  it("never makes an amount smaller, and never takes dollars for pounds without a word", async () => {
    const e = env("deals"), { plan, checked, result } = await go(deals(), e);
    expect(plan.lanes.find((l) => l.attr.slug === "value")!.cols[0].money).toEqual({ own: "GBP", other: [{ code: "USD", n: 1, eg: "$25,000" }, { code: "EUR", n: 1, eg: "€9.500,00" }] });
    expect(checked.rows.flatMap((r) => r.problems.map((p) => [r.n, p.foreign, p.message, p.fatal]))).toEqual([[1, "USD", "“$25,000” is in US dollars, not British pounds", false], [2, "EUR", "“€9.500,00” is in euros, not British pounds", false]]);
    expect(result.failures).toHaveLength(2);
    expect(await saved()).toEqual([1000, null, null, 2000, 2000]);
  });
  it("keeps the row, whatever is done with values that can't be read", async () => {
    const { checked } = await prepare(deals(), env("deals"), { onBad: "row" });
    expect(checked.counts).toMatchObject({ create: 5, problem: 0 });
  });
  it("brings other currencies in as they are, or at a rate, when someone says so", async () => {
    await go(deals(), env("deals"), {}, (c, i) => (i === 1 ? { ...c, currencies: { USD: 0.79, EUR: "same" } } : c));
    expect(await saved()).toEqual([1000, 19750, 9500, 2000, 2000]);
  });
  it("doesn't take a percentage for an amount", async () => {
    expect((await prepare(table(["Deal name", "Deal value"], ["D0", "12%"]), env("deals"))).checked.rows[0].problems.map((p) => p.message)).toEqual(["“12%” is a percentage, not an amount"]);
  });
  it("says when nothing says which currency amounts are in, and takes someone's word for it", async () => {
    const t = table(["Deal name", "Deal value"], ["D0", "1000"], ["D1", "25000"], ["D2", "£30"], ["D3", "0"]), value = a("value", "deals").id, e = env("deals");
    expect((await prepare(t, e)).plan.lanes.find((l) => l.attr.id === value)!.cols[0].money).toEqual({ own: "GBP", other: [], unsaid: 2 });
    const usd = (c: ColumnPlan, i: number): ColumnPlan => (i === 1 ? { ...c, bare: "USD" } : c), left = await prepare(t, e, {}, usd);
    expect(left.checked.rows.map((r) => r.values[value])).toEqual([undefined, undefined, 30, undefined]);
    const rated = await prepare(t, e, {}, (c, i) => (i === 1 ? { ...usd(c, i), currencies: { USD: 0.8 } } : c));
    expect(rated.checked.rows.map((r) => r.values[value])).toEqual([800, 20000, 30, 0]);
  });
  it("goes by a column that says the currency, when the amounts don't", async () => {
    const t = table(["Deal name", "Deal value", "Deal value currency"], ["D0", "1000", "GBP"], ["D1", "25000", "USD"]);
    const { checked, plan } = await prepare(t, env("deals"));
    expect(plan.lanes.find((l) => l.attr.slug === "value")!.cols[0].money!.other).toEqual([{ code: "USD", n: 1, eg: "25000 USD" }]);
    expect(checked.rows.map((r) => r.values[a("value", "deals").id])).toEqual([1000, undefined]);
  });
  it("makes a new attribute in the currency most of the column is in", async () => {
    const t = table(["Name", "Annual spend"], ["Zed Works", "$18,000"], ["Yard", "$2,500"], ["Quill", "£900"]);
    const e = env("companies"), p = await prepare(t, e, {}, (c, i) => (i === 1 ? { ...c, target: { kind: "new", scope: "object", title: "Annual spend", type: "currency", multi: false } } : c));
    expect(p.plan.lanes[1].attr.config.currency).toBe("USD");
    expect(p.checked.rows.map((r) => r.values["new:1"])).toEqual([18000, 2500, undefined]);
  });
  it("says which numbers could be read two ways, and goes by the answer", async () => {
    const t = table(["Deal name", "Deal value"], ["D0", "1.234"], ["D1", "5.678"]), e = env("deals"), value = a("value", "deals").id;
    const { plan, checked } = await prepare(t, e), lane = plan.lanes.find((l) => l.attr.slug === "value")!;
    expect(lane.cols[0].plan.marks).toEqual({ ".": { decimal: false, sure: false, n: 2, eg: "1.234" } });
    expect(valuesOf(t, 1, lane, e).every((v) => v.doubt)).toBe(true);
    expect(checked.rows.map((r) => r.values[value])).toEqual([1234, 5678]);
    const said = await prepare(t, e, {}, (c, i) => (i === 1 ? { ...c, decimal: "." } : c));
    expect(said.checked.rows.map((r) => r.values[value])).toEqual([1.234, 5.678]);
    expect(valuesOf(t, 1, said.plan.lanes.find((l) => l.attr.slug === "value")!, e).some((v) => v.doubt)).toBe(false);
  });
  it("says nothing of dollars where a range in them is an option as it stands, as in Kanbo's own export", async () => {
    const e = env("companies"), arr = a("estimated_arr", "companies"), own = { ...arr, config: { ...arr.config, options: [...arr.config.options!, { id: "usd", title: "$1M-$10M", color: "grey" as const }] } };
    const { plan, checked } = await prepare(table(["Name", "Estimated ARR"], ["Zed Works", "$1M-$10M"], ["Yard", "£10M-£50M"]), { ...e, attrs: e.attrs.map((x) => (x.id === arr.id ? own : x)) });
    expect(plan.lanes.find((l) => l.attr.id === arr.id)!.cols[0].money).toBeUndefined();
    expect(checked.rows[0].values[arr.id]).toBe("usd");
  });
  it("puts a range in dollars in the same one in pounds by its numbers, and says so", async () => {
    const t = table(["Name", "Estimated ARR"], ["Zed Works", "$1M-$10M"], ["Yard", "$1B-$10B"], ["Quill", "$10B+"], ["Hart", "£10M-£50M"]), arr = a("estimated_arr", "companies");
    const { plan, checked } = await prepare(t, env("companies"));
    const lane = plan.lanes.find((l) => l.attr.id === arr.id)!;
    expect(lane.newOptions.size).toBe(0);
    expect(lane.cols[0].money).toMatchObject({ own: "GBP", ranges: true, other: [{ code: "USD", n: 3 }] });
    expect(checked.rows.map((r) => arr.config.options!.find((o) => o.id === r.values[arr.id])?.title)).toEqual(["£1M-£10M", "£1B-£10B", "£10B+", "£10M-£50M"]);
    expect(checked.rows.flatMap((r) => r.problems)).toEqual([]);
  });
});

const people = (...rows: string[][]) => table(["Name", "Email addresses", "Company"], ...rows);
const byName = (n: string) => crm.backend.recordByName(n);
const all = async (slug: string) => crm.backend.records(crm.object(slug).id);
const called = async (slug: string, name: string) => (await all(slug)).filter((r) => r.name === name);
const company = (r: { values: Record<string, unknown> }) => (r.values[a("company").id] as Id[] | undefined)?.[0] ?? null;

describe("two people of one name", () => {
  beforeEach(async () => {
    await go(table(["Name", "Domains"], ["Zeta Ltd", "zeta.test"], ["Acme Works", "acme-works.test"]), env("companies"), { match: a("domains", "companies").id });
    await go(people(["Tom Quill", "tom@zeta.test", "Zeta Ltd"], ["Tom Quill", "tom@acme-works.test", "Acme Works"]), env("people"), { match: a("email_addresses").id });
  });
  const deals = (...rows: string[][]) => table(["Deal name", "Deal owner", "Associated company", "Associated people"], ...rows);
  const linked = (n: string) => (byName(n).values[a("associated_people", "deals").id] as Id[] | undefined) ?? [];

  it("goes by the company on the row", async () => {
    const [zeta, acme] = await Promise.all(["Zeta Ltd", "Acme Works"].map(async (c) => (await called("people", "Tom Quill")).find((p) => company(p) === byName(c).id)!.id));
    const { result } = await go(deals(["Acme pilot", "", "Acme Works", "Tom Quill"], ["Zeta pilot", "", "Zeta Ltd", "Tom Quill"]), env("deals"), { match: "$name" });
    expect(result.failures).toEqual([]);
    expect([linked("Acme pilot"), linked("Zeta pilot")]).toEqual([[acme], [zeta]]);
  });
  it("links nobody when the row doesn't say which, and says so", async () => {
    const { checked } = await go(deals(["Lone pilot", "", "", "Tom Quill"]), env("deals"), { match: "$name" });
    expect(checked.rows[0].problems).toEqual([{ col: 3, message: "2 people are called “Tom Quill”, so Kanbo can't tell which one this is", fatal: false, text: "Tom Quill" }]);
    expect(linked("Lone pilot")).toEqual([]);
  });
  it("keeps to the one it's linked to already", async () => {
    await go(deals(["Acme pilot", "", "Acme Works", "Tom Quill"]), env("deals"), { match: "$name" });
    const before = linked("Acme pilot"), again = await go(deals(["Acme pilot", "", "", "Tom Quill"]), env("deals"), { match: "$name" });
    expect(again.checked.rows[0].problems).toEqual([]);
    expect(linked("Acme pilot")).toEqual(before);
  });
  it("goes by a person's own address when it's the company that two share", async () => {
    await go(table(["Name", "Domains"], ["Nova", "nova-one.test"], ["Nova", "nova-two.test"]), env("companies"), { match: a("domains", "companies").id });
    await go(people(["Una Hart", "una@nova-two.test", "Nova"], ["Ivo Hart", "ivo@gmail.com", "Nova"]), env("people"), { match: a("email_addresses").id });
    const two = (await called("companies", "Nova")).find((c) => (c.values[a("domains", "companies").id] as string[]).includes("nova-two.test"))!;
    expect(company(byName("Una Hart"))).toBe(two.id);
    expect(company(byName("Ivo Hart"))).toBeNull();
  });
});

const ID = (n: number) => `${n.toString(16).padStart(8, "0")}-1111-4222-8333-444455556666`;
const oldAttr = (object: string) => attrs.find((x) => x.title === "Old ID" && x.objectId === crm.object(object).id)!;
describe("the same file again", () => {
  const file = () => table(["Record ID", "Name", "Email addresses", "Company"], [ID(1), "Pat Quinn", "", "Orbit Labs"], [ID(2), "Pat Quinn", "", "Orbit Labs"], [ID(3), "Jo Reid", "jo@gmail.com", "Orbit Labs"]);
  it("finds the ones it made by the IDs they had, and makes nobody twice", async () => {
    const first = await go(file(), env("people"), { match: a("email_addresses").id }); await load();
    expect(first.checked.counts).toMatchObject({ create: 3 });
    expect(first.checked.namesakes).toBe(1);
    expect((await called("people", "Pat Quinn")).map((r) => r.values[oldAttr("people").id]).sort()).toEqual([ID(1), ID(2)]);
    const again = await go(file(), env("people"), { match: a("email_addresses").id });
    expect(again.checked.counts).toMatchObject({ create: 0, update: 0, skip: 3, same: 3 });
    expect(await called("people", "Pat Quinn")).toHaveLength(2);
  });
  it("finds a renamed one by its old ID, and changes its name", async () => {
    await go(file(), env("people"), { match: a("email_addresses").id }); await load();
    const { checked } = await go(table(["Record ID", "Name"], [ID(1), "Patricia Quinn"]), env("people"), { match: "$name" });
    expect(checked.counts).toMatchObject({ create: 0, update: 1 });
    expect((await called("people", "Pat Quinn"))).toHaveLength(1);
    expect(byName("Patricia Quinn").values[oldAttr("people").id]).toBe(ID(1));
  });
  it("doesn't take a short ID's word for it alone", async () => {
    const t = (name: string) => table(["Contact ID", "Name", "Email addresses"], ["12", name, `${name.split(" ")[0].toLowerCase()}@gmail.com`]);
    const keep = (c: ColumnPlan, i: number): ColumnPlan => (i === 0 && c.target.kind === "skip" ? { ...c, target: { kind: "new", scope: "object", title: "Old ID", type: "text", multi: false } } : c);
    await go(t("Zed Marsh"), env("people"), { match: a("email_addresses").id }, keep); await load();
    const { checked } = await go(t("Una Marsh"), env("people"), { match: a("email_addresses").id });
    expect(checked.counts).toMatchObject({ create: 1, update: 0 });
    expect(byName("Zed Marsh").values[oldAttr("people").id]).toBe("12");
  });
  it("leaves people without an email alone when it can't tell which is which", async () => {
    const t = people(["Kit Vale", "", ""], ["Kit Vale", "", "Orbit Labs"]);
    await go(t, env("people"), { match: a("email_addresses").id });
    expect(await called("people", "Kit Vale")).toHaveLength(2);
    const again = await go(t, env("people"), { match: a("email_addresses").id });
    expect(again.checked.counts).toMatchObject({ create: 0 });
    expect(await called("people", "Kit Vale")).toHaveLength(2);
    const one = await prepare(people(["Kit Vale", "", ""]), env("people"), { match: a("email_addresses").id });
    expect(one.checked.rows[0]).toMatchObject({ outcome: "problem", problems: [{ message: "2 people are called “Kit Vale”, so Kanbo can't tell which one this is", fatal: true }] });
  });
});

describe("rows about the same record", () => {
  const companies = () => table(["Record ID", "Name", "Domains", "Description"], [ID(10), "Orbit Works Ltd", "orbit-works.test", ""], [ID(11), "ORBIT WORKS", "www.orbit-works.test", "Rockets"]);
  it("keep the first one's name, everything either says, and both old IDs", async () => {
    const { checked, result } = await go(companies(), env("companies"), { match: a("domains", "companies").id }); await load();
    expect(checked.repeats).toBe(1);
    expect(result.failures).toEqual([]);
    const it_ = byName("Orbit Works Ltd");
    expect(it_.values[oldAttr("companies").id]).toBe(`${ID(10)}; ${ID(11)}`);
    expect(it_.values[a("description", "companies").id]).toBe("Rockets");
    expect(await called("companies", "ORBIT WORKS")).toHaveLength(0);
  });
  it("...so a later file finds it by either name or ID", async () => {
    await go(companies(), env("companies"), { match: a("domains", "companies").id }); await load();
    const it_ = byName("Orbit Works Ltd"), n = (await all("companies")).length;
    await go(people(["Una Vale", "una@orbit-works.test", "ORBIT WORKS"], ["Ivo Vale", "ivo@gmail.com", "Orbit Works Ltd"]), env("people"), { match: a("email_addresses").id });
    expect([byName("Una Vale"), byName("Ivo Vale")].map(company)).toEqual([it_.id, it_.id]);
    expect(await all("companies")).toHaveLength(n);
    const again = await prepare(companies(), env("companies"), { match: a("domains", "companies").id });
    expect(again.checked.counts).toMatchObject({ create: 0, update: 0, skip: 2 });
  });
  it("go in once when they're word for word the same, unless someone says otherwise", async () => {
    const t = table(["Deal name", "Deal value"], ["Orbit renewal", "£2,000"], ["Orbit renewal", "£2,000"], ["Orbit renewal", "£3,000"]);
    const { checked } = await prepare(t, env("deals"), { match: null });
    expect(checked).toMatchObject({ twins: 1, namesakes: 1, counts: { create: 2, skip: 1 } });
    expect(checked.rows.map((r) => !!r.twin)).toEqual([false, true, false]);
    await go(t, env("deals"), { match: null, twins: true });
    expect(await called("deals", "Orbit renewal")).toHaveLength(3);
  });
});

describe("companies nobody mentions", () => {
  const t = () => people(["Una Birch", "una@birch-foods.test", ""], ["Ivo Birch", "ivo@birch-foods.test", ""], ["Jo Birch", "jo@gmail.com", ""]);
  it("are counted before, made with the import, and joined", async () => {
    const n = (await all("companies")).length, { checked, result } = await go(t(), env("people"), { match: a("email_addresses").id });
    expect([...checked.newLinks.values()]).toMatchObject([{ label: "Birch Foods", byAddress: true, rows: 2 }]);
    expect(result.linksCreated).toBe(1);
    expect(await all("companies")).toHaveLength(n + 1);
    expect(["Una Birch", "Ivo Birch", "Jo Birch"].map((x) => company(byName(x)))).toEqual([byName("Birch Foods").id, byName("Birch Foods").id, null]);
  });
  it("aren't made when someone says so", async () => {
    const n = (await all("companies")).length, { checked } = await go(t(), env("people"), { match: a("email_addresses").id, fromAddress: false });
    expect(checked.newLinks.size).toBe(0);
    expect(await all("companies")).toHaveLength(n);
    expect(company(byName("Una Birch"))).toBeNull();
  });
  it("aren't made where the workspace doesn't, or for a domain it keeps out", async () => {
    for (const addresses of [{ make: false, keepOut: [] }, { make: true, keepOut: ["birch-foods.test"] }]) expect((await prepare(t(), { ...env("people"), addresses }, { match: a("email_addresses").id })).checked.newLinks.size).toBe(0);
  });
  it("are the one a row names, when another row names it", async () => {
    const { checked } = await prepare(people(["Una Birch", "una@birch-foods.test", ""], ["Ivo Birch", "ivo@gmail.com", "Birch Foods"]), env("people"), { match: a("email_addresses").id, createLinks: { [a("company").id]: true } });
    expect([...checked.newLinks.values()].map((l) => [l.label, l.rows])).toEqual([["Birch Foods", 2]]);
  });
});

describe("rows that say nothing", () => {
  it("don't become a record without a name", async () => {
    const { checked } = await prepare(people(["Una Birch", "una@gmail.com", ""], ["", "Total 1", ""]), env("people"), { match: a("email_addresses").id });
    expect(checked.rows.map((r) => r.outcome)).toEqual(["create", "problem"]);
    expect(checked.rows[1].problems.map((p) => p.message)).toContain("There's nothing in this row to make a person from");
  });
});

describe("an option with a comma of its own", () => {
  const T = (...cells: string[]) => table(["Name", "Categories"], ...cells.map((c, i) => [`C${i}`, c]));
  const id = () => a("categories", "companies").id;
  const titles = (p: { plan: Plan }) => [...p.plan.lanes.find((l) => l.attr.id === id())!.newOptions.values()].map((o) => o.title);

  it("stays one, on its own and among others, and is found again", async () => {
    const t = T("Food, drink & hospitality", "Robots, Food, drink & hospitality", "Robots, Bikes", "Food, drink & hospitality, Bikes");
    const p = await go(t, env("companies"));
    expect(titles(p)).toEqual(["Food, drink & hospitality", "Robots", "Bikes"]);
    expect(valuesOf(t, 1, p.plan.lanes.find((l) => l.attr.id === id())!, env("companies")).map((v) => [v.text, v.count])).toEqual([["Food, drink & hospitality", 3], ["Bikes", 2], ["Robots", 2]]);
    await load();
    const again = await prepare(T("Bikes, Food, drink & hospitality"), env("companies")), of = (n: string) => attrs.find((x) => x.id === id())!.config.options!.find((o) => o.title === n)!.id;
    expect(titles(again)).toEqual([]);
    expect(again.checked.rows[0].values[id()]).toEqual([of("Bikes"), of("Food, drink & hospitality")]);
  });
  it("doesn't join two that are options in their own right", async () => {
    expect(titles(await prepare(T("Food, drink"), env("companies")))).toEqual(["Food", "drink"]);
    expect(titles(await prepare(T("robots, bikes", "robots, bikes"), env("companies")))).toEqual(["robots", "bikes"]);
    expect(titles(await prepare(T("Robots, Bikes", "Robots, Bikes"), env("companies")))).toEqual(["Robots", "Bikes"]);
  });
});

describe("what a column says far down, or only roughly", () => {
  it("finds an option called something with commas among others", async () => {
    const e = env("companies"), cats = a("categories", "companies"), own = { ...cats, config: { ...cats.config, options: [{ id: "fdh", title: "Food, Drink & Hospitality", color: "grey" as const }] } };
    const { plan } = await prepare(table(["Name", "Categories"], ["A", "Retail, Food, Drink & Hospitality, Bikes"], ["B", "Software, iOS & Android"]), { ...e, attrs: e.attrs.map((x) => (x.id === cats.id ? own : x)) });
    expect([...plan.lanes.find((l) => l.attr.id === cats.id)!.newOptions.values()].map((o) => o.title)).toEqual(["Retail", "Bikes", "Software", "iOS & Android"]);
  });
  it("goes by the whole column for the order of its days and for its shares", () => {
    const rows = [...Array.from({ length: 600 }, (_, i) => [`D${i}`, "03/04/2026", "0.5"]), ["Last", "04/25/2026", "45"]], columns = guessColumns(table(["Deal name", "Close date", "Probability"], ...rows), env("deals"), { idsAreOurs: false });
    expect(columns[1]).toMatchObject({ order: "mdy", orderSure: true });
    expect(columns[2].share).toBe(false);
  });
  it("counts the numbers that go in as a size", async () => {
    const { plan } = await prepare(table(["Name", "Employees"], ["A", "32"], ["B", "11-50"], ["C", "700"]), env("companies"));
    expect(plan.lanes.find((l) => l.attr.slug === "employee_range")!.cols[0].sized).toEqual({ n: 2, eg: "32", as: "11-50" });
  });
  it("doesn't move somebody to another company because one is called just what the file says by now", async () => {
    const t = people(["Una", "una@acme.test", "ACME"]), acme = (await crm.backend.saveRecords(crm.object("companies").id, [{ values: { [a("name", "companies").id]: "Acme Ltd", [a("domains", "companies").id]: ["acme.test"] } }])).saved[0].id, match = { match: a("email_addresses").id };
    await go(t, env("people"), match);
    expect(company(byName("Una"))).toBe(acme);
    await crm.backend.saveRecords(crm.object("companies").id, [{ values: { [a("name", "companies").id]: "ACME" } }]);
    expect((await prepare(t, env("people"), match)).checked.counts).toMatchObject({ update: 0, same: 1 });
  });
});

describe("who owns the rows that don't say", () => {
  it("is counted, and nobody when that's chosen", async () => {
    const t = table(["Deal name", "Deal owner"], ["D0", ""], ["D1", "kate@elsewhere.test"]), e = env("deals"), owner = a("owner", "deals").id;
    const { checked } = await prepare(t, e, { match: "$name", fixed: { [owner]: e.me } });
    expect(checked.stood.get(owner)).toBe(2);
    expect(checked.rows[1].problems[0].stoodIn).toBe(true);
    const none = await prepare(t, e, { match: "$name", fixed: { [owner]: null } });
    expect(none.checked.rows.map((r) => r.outcome)).toEqual(["problem", "problem"]);      // a deal needs one
  });
});
