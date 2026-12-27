/* What's exported comes back exactly as it was: no value changes, nothing is added, nothing is lost. */
import { beforeEach, describe, expect, it } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Id } from "../../../../supabase/functions/_shared/crm/types";
import type { Crm } from "../../contracts";
import { useCrm } from "../../data/store";
import { makeTestCrm, type TestCrm } from "../../data/testkit";
import { crmPath, useCrmRoute } from "../../router";
import { entryRows, exportColumns, reach, tableFile } from "../settings/exportData";
import { ImportPage } from "./ImportPage";
import { clearImport } from "./job";
import { check, guessColumns, ImportControl, lookupOf, lookupsNeeded, planOf, run, type ImportEnv, type ImportOptions, type Known } from "./engine";
import { openFile, tableOf } from "./source";

let t: TestCrm, crm: Crm;
function Grab() { crm = useCrm(); return null; }
beforeEach(async () => { t = makeTestCrm(); render(<t.Wrapper><Grab /></t.Wrapper>); await waitFor(() => expect(crm).toBeTruthy()); });

const envOf = (slug: string): ImportEnv => {
  const boot = t.backend.bootSync(t.workspaceId), of = (id: Id) => boot.attributes.filter((a) => a.objectId === id && !a.archived), object = boot.objects.find((o) => o.slug === slug)!;
  return { object, listId: null, attrs: of(object.id), listAttrs: [], attrsOf: of, objectOf: (id) => boot.objects.find((o) => o.id === id), members: boot.members, me: boot.me.id, currency: boot.settings.currency, tz: crm.evalCtx().tz };
};
async function exported(slug: string, format: "csv" | "xlsx"): Promise<File> {
  const rows = (await t.backend.records(t.object(slug).id)).map((record) => ({ record, entry: null })), cols = exportColumns(crm, { objectId: t.object(slug).id });
  const f = await tableFile({ title: slug, rows, cols, ctx: await reach(crm, t.backend, rows, cols), format, day: "2026-12-26" });
  return new File([f.data as BlobPart], f.name);
}
async function brought(file: File, slug: string, more: Partial<ImportOptions> = {}) {
  const e = envOf(slug), table = tableOf(await openFile(file)), columns = guessColumns(table, e, { idsAreOurs: true });
  const options: ImportOptions = { match: "$record_id", mode: "both", createLinks: {}, onBad: "blank", emptyCells: "keep", fixed: {}, fixedEntry: {}, already: "update", ...more };
  const plan = planOf(table, columns, options, e), need = lookupsNeeded(plan, options, e);
  const known: Known = { own: lookupOf(await t.backend.records(e.object.id), need.uniques), links: new Map() };
  for (const l of need.links) known.links.set(l.objectId, lookupOf(await t.backend.records(l.objectId), l.uniques));
  return { e, table, columns, options, plan, checked: await check(table, plan, options, known, e) };
}
/** what differs, in words, so a failure says which value and how */
function differences(p: Awaited<ReturnType<typeof brought>>, before: Map<Id, Record<string, unknown>>) {
  return p.checked.rows.filter((r) => !r.same).flatMap((r) => [
    ...Object.entries(r.values).filter(([id, v]) => JSON.stringify(v) !== JSON.stringify(before.get(r.recordId ?? "")?.[id])).map(([id, v]) => `${p.e.attrs.find((a) => a.id === id)?.title}: ${JSON.stringify(before.get(r.recordId ?? "")?.[id])} -> ${JSON.stringify(v)}`),
    ...r.problems.map((x) => x.message)]);
}

describe("out and back in", () => {
  for (const slug of ["companies", "people", "deals"]) for (const format of ["csv", "xlsx"] as const) {
    it(`leaves ${slug} exactly as they were, from ${format === "csv" ? "a CSV" : "an Excel file"}`, async () => {
      const before = new Map((await t.backend.records(t.object(slug).id)).map((r) => [r.id, r.values as Record<string, unknown>]));
      for (const emptyCells of ["keep", "clear"] as const) {
        const p = await brought(await exported(slug, format), slug, { emptyCells });
        expect(differences(p, before)).toEqual([]);
        expect(p.checked.counts).toMatchObject({ create: 0, update: 0, problem: 0, blanked: 0, same: before.size });
        expect(p.checked.newLinks.size).toBe(0);
      }
    });
  }
  it("keeps the awkward ones: a percentage, a formula, names that are the same, a full address", async () => {
    const co = t.object("companies"), people = t.object("people");
    await crm.act.model((b) => b.saveAttribute({ objectId: co.id, title: "Share", type: "number", config: { percent: true } }));
    await waitFor(() => expect(crm.attributes.some((x) => x.title === "Share")).toBe(true));
    const pct = crm.attributes.find((x) => x.title === "Share")!;
    const [a, b] = await t.backend.records(co.id);
    const at = (s: string) => t.attr("companies", s).id;
    await t.backend.saveRecords(co.id, [
      { id: a.id, values: { [pct.id]: 0.01, [at("name")]: "Same Name Ltd", [at("description")]: "=2+2\n\"quoted\", and; more", [at("primary_location")]: { line1: "1 High Street", city: "Leeds", region: null, postcode: "LS1 4AP", country: "GB" } as never } },
      { id: b.id, values: { [pct.id]: 1, [at("name")]: "Same Name Ltd", [at("description")]: "'=not mine" } }]);
    const [p1, p2] = await t.backend.records(people.id), link = t.attr("people", "company").id;
    await t.backend.saveRecords(people.id, [{ id: p1.id, values: { [link]: [b.id] } }, { id: p2.id, values: { [link]: [a.id] } }]);
    for (const slug of ["companies", "people"]) for (const format of ["csv", "xlsx"] as const) {
      const before = new Map((await t.backend.records(t.object(slug).id)).map((r) => [r.id, r.values as Record<string, unknown>]));
      const p = await brought(await exported(slug, format), slug);
      expect(differences(p, before)).toEqual([]);
      expect(p.checked.counts.same).toBe(before.size);
    }
  });
  /** saves one value on a record, straight to the backend */
  const put = (slug: string, id: Id, values: Record<string, unknown>) => t.backend.saveRecords(t.object(slug).id, [{ id, values: Object.fromEntries(Object.entries(values).map(([s, v]) => [crm.attributes.find((a) => a.objectId === t.object(slug).id && a.slug === s)!.id, v])) as never }]);
  const unchanged = async (slug: string, format: "csv" | "xlsx", more: Partial<ImportOptions> = {}) => {
    const before = new Map((await t.backend.records(t.object(slug).id)).map((r) => [r.id, r.values as Record<string, unknown>])), p = await brought(await exported(slug, format), slug, more);
    expect(differences(p, before)).toEqual([]);
    expect(p.checked.counts).toMatchObject({ create: 0, update: 0, problem: 0, blanked: 0, same: before.size });
    expect(p.checked.newLinks.size).toBe(0);
    expect([...p.plan.lanes].flatMap((l) => [...l.newOptions.values()])).toEqual([]);
    return p;
  };
  it("keeps an address anywhere in the world, part by part", async () => {
    const some = await t.backend.records(t.object("companies").id);
    await put("companies", some[0].id, { primary_location: { line1: "84 High Street, Unit 2", city: "São Paulo", region: "SP", postcode: "01310-100", country: "BR" } });
    await put("companies", some[1].id, { primary_location: { city: "Dublin 2", region: "County Dublin" } });
    await put("companies", some[2].id, { primary_location: { line1: "Marienplatz 1", city: "München", postcode: "80331", country: "DE" } });
    await put("companies", some[3].id, { primary_location: { country: "SG" } });
    for (const format of ["csv", "xlsx"] as const) for (const emptyCells of ["keep", "clear"] as const) await unchanged("companies", format, { emptyCells });
  });
  it("keeps every link when names repeat: two deals of one company, two people on one deal", async () => {
    const [a, b] = await t.backend.records(t.object("companies").id), deals = (await t.backend.records(t.object("deals").id)).slice(0, 4), people = (await t.backend.records(t.object("people").id)).slice(0, 3);
    for (const [i, d] of deals.entries()) await put("deals", d.id, { name: "Renewal", associated_company: [i < 2 ? a.id : b.id] });
    for (const x of people) await put("people", x.id, { name: { first: "Tom", last: "Smith", full: "Tom Smith" } });
    await put("deals", deals[0].id, { associated_people: [people[2].id, people[1].id] });
    await put("companies", a.id, { name: "Smith, Jones; Sons" }); await put("companies", b.id, { name: "Smith, Jones; Sons" });
    for (const slug of ["companies", "people", "deals"]) for (const format of ["csv", "xlsx"] as const) await unchanged(slug, format);
  });
  it("keeps what a cell can't say: where a name splits, the seconds, a bracket every option ends with", async () => {
    const co = t.object("companies"), people = t.object("people"), [p1] = await t.backend.records(people.id), [a, b] = await t.backend.records(co.id);
    await put("people", p1.id, { name: { first: "María", last: "García López", full: "María García López" } });
    await crm.act.model((x) => x.saveAttribute({ objectId: co.id, title: "Patch", type: "select", config: { options: [{ id: "n", title: "North (UK)", color: "blue" }, { id: "s", title: "South (UK)", color: "red" }] } }));
    await crm.act.model((x) => x.saveAttribute({ objectId: co.id, title: "Seen", type: "timestamp", config: {} }));
    await waitFor(() => expect(crm.attributes.filter((x) => ["Patch", "Seen"].includes(x.title))).toHaveLength(2));
    const slug = (title: string) => crm.attributes.find((x) => x.title === title)!.slug, [n, s] = crm.attributes.find((x) => x.title === "Patch")!.config.options!;
    await put("companies", a.id, { [slug("Patch")]: n.id, [slug("Seen")]: "2026-07-01T08:05:33.120Z" }); await put("companies", b.id, { [slug("Patch")]: s.id, [slug("Seen")]: "2026-12-31T23:30:59.000Z" });
    for (const slug of ["people", "companies"]) for (const format of ["csv", "xlsx"] as const) await unchanged(slug, format);
  });
  it("links by the ID beside a name, unless somebody changed the name", async () => {
    const [a, b, c] = await t.backend.records(t.object("companies").id), deals = (await t.backend.records(t.object("deals").id)).slice(0, 4), link = t.attr("deals", "associated_company"), rid = `${link.title} > Record ID`;
    await put("companies", a.id, { name: "Acme" }); await put("companies", b.id, { name: "Acme" });
    for (const d of deals) await put("deals", d.id, { associated_company: [b.id] });
    const s = await openFile(await exported("deals", "csv")), head = s.rows[0], q = (x: string) => `"${x.replace(/"/g, '""')}"`;
    const own = head.indexOf("Record ID"), name = head.indexOf(link.title), id = head.indexOf(rid), lines = deals.map((d) => s.rows.find((r) => r[own] === d.id)!);
    expect(lines.map((l) => l[id])).toEqual([b.id, b.id, b.id, b.id]);
    lines[0][name] = c.name;                    // another company, by its name
    lines[2][own] = "";                         // a new deal like it
    lines[3][own] = ""; lines[3][name] = "";    // ...by the ID alone
    const file = () => new File([s.rows.map((r) => r.map(q).join(",")).join("\n")], "deals.csv");
    for (const emptyCells of ["keep", "clear"] as const) for (const none of ["", "none"]) {
      lines[1][name] = none;
      const p = await brought(file(), "deals", { emptyCells }), row = (i: number) => p.checked.rows.find((r) => r.recordId === deals[i].id)!;
      expect(row(0).values[link.id]).toEqual([c.id]);
      if (emptyCells === "clear") expect(row(1).values[link.id]).toBeNull(); else expect(row(1).same).toBe(true);
      expect(p.checked.rows.filter((r) => r.outcome === "create").map((r) => r.values[link.id])).toEqual([[b.id], [b.id]]);
      expect(p.checked.newLinks.size).toBe(0);
    }
  });
  it("puts back records that were deleted, each linked to the right one of two of the same name", async () => {
    const [a, b] = await t.backend.records(t.object("companies").id), deals = (await t.backend.records(t.object("deals").id)).slice(0, 2), link = t.attr("deals", "associated_company").id;
    for (const c of [a, b]) await put("companies", c.id, { name: "Acme" });
    await put("deals", deals[0].id, { associated_company: [b.id] }); await put("deals", deals[1].id, { associated_company: [a.id] });
    const file = await exported("deals", "csv");
    await t.backend.deleteRecords(deals.map((d) => d.id));
    const p = await brought(file, "deals"), back = p.checked.rows.filter((r) => r.outcome === "create");
    expect(p.checked.counts).toMatchObject({ create: 2, update: 0 });
    expect(new Map(back.map((r) => [r.label, r.values[link]]))).toEqual(new Map([[deals[0].name, [b.id]], [deals[1].name, [a.id]]]));
  });
  it("leaves a teammate alone when two have the same name", async () => {
    const [one, two] = t.backend.space.members, deals = await t.backend.records(t.object("deals").id);
    t.backend.space.members = t.backend.space.members.map((m) => (m.id === two.id ? { ...m, name: one.name } : m));
    t.backend.emitLive({ type: "schema" });
    await waitFor(() => expect(crm.members.filter((m) => m.name === one.name)).toHaveLength(2));
    await put("deals", deals[0].id, { owner: two.id }); await put("deals", deals[1].id, { owner: one.id });
    await unchanged("deals", "csv");
  });
  it("leaves a list as it was: who's in it, and what it says about each", async () => {
    const list = crm.lists.find((l) => crm.attrsOf({ listId: l.id }).length > 1)!, object = crm.object(list.objectId)!, entries = await t.backend.entries(list.id), records = new Map((await t.backend.recordsById(entries.map((e) => e.recordId))).map((r) => [r.id, r]));
    const rows = entryRows(entries, (id) => records.get(id)), cols = exportColumns(crm, { listId: list.id });
    const f = await tableFile({ title: list.name, rows, cols, ctx: await reach(crm, t.backend, rows, cols), format: "csv", day: "2026-12-26" });
    const e: ImportEnv = { ...envOf(object.slug), listId: list.id, listAttrs: crm.attrsOf({ listId: list.id }) }, table = tableOf(await openFile(new File([f.data as BlobPart], f.name)));
    const options: ImportOptions = { match: "$record_id", mode: "both", createLinks: {}, onBad: "blank", emptyCells: "clear", fixed: {}, fixedEntry: {}, already: "update" }, plan = planOf(table, guessColumns(table, e, { idsAreOurs: true }), options, e), need = lookupsNeeded(plan, options, e);
    const known: Known = { own: lookupOf(await t.backend.records(object.id), need.uniques), links: new Map(), entries: new Map() };
    for (const l of need.links) known.links.set(l.objectId, lookupOf(await t.backend.records(l.objectId), l.uniques));
    for (const x of entries) known.entries!.set(x.recordId, [...(known.entries!.get(x.recordId) ?? []), x.values]);
    const { rows: got, counts } = await check(table, plan, options, known, e);
    expect(got.filter((r) => !r.same).map((r) => [r.label, r.values, r.entry, r.problems.map((x) => x.message)])).toEqual([]);
    expect(counts).toMatchObject({ create: 0, update: 0, problem: 0, blanked: 0, same: entries.length });
  });
  it("changes only the cell that was edited, by record ID", async () => {
    const file = await exported("people", "csv"), who = (await t.backend.records(t.object("people").id))[0], title = t.attr("people", "job_title");
    const s = await openFile(file), head = s.rows[0], row = s.rows.find((r) => r[head.indexOf("Record ID")] === who.id)!;
    row[head.indexOf(title.title)] = "Chief baker";
    const q = (c: string) => `"${c.replace(/"/g, '""')}"`;
    const p = await brought(new File([s.rows.map((r) => r.map(q).join(",")).join("\n")], "people.csv"), "people");
    expect(p.checked.counts).toMatchObject({ create: 0, update: 1 });
    const r = await run({ backend: t.backend, env: p.e, plan: p.plan, checked: p.checked, options: p.options, control: new ImportControl(), model: (fn) => fn(t.backend), onProgress: () => {} });
    expect(r).toMatchObject({ fatal: null, failures: [], created: [] });
    const after = (await t.backend.recordsById([who.id]))[0];
    expect(after.values).toEqual({ ...who.values, [title.id]: "Chief baker" });
  });
});

describe("the IDs beside linked records, on the page", () => {
  function At() { const r = useCrmRoute(); return r.page === "import" ? <ImportPage route={r} /> : null; }
  const press = async (name: string) => fireEvent.click(await screen.findByRole("button", { name }));
  const goes = (header: string) => screen.getByRole("button", { name: new RegExp(`^${header} goes to: `) }).getAttribute("aria-label")!.split(" goes to: ")[1];
  /** people, pasted, as far as their columns */
  async function columns(text: string) {
    localStorage.clear(); clearImport();
    window.history.replaceState({}, "", crmPath({ page: "import", objectSlug: "people" }));
    render(<t.Wrapper><At /></t.Wrapper>);
    await press("Paste rows"); fireEvent.change(await screen.findByLabelText(/Paste rows/), { target: { value: text } });
    await press("Use these rows"); await screen.findByText("Which row has the column names?");
    await press("Next: columns"); await screen.findByRole("list", { name: "Columns" });
  }
  async function linked(): Promise<unknown> {
    await press("Next: matching"); await press("Next: check"); await press("Import 1 row"); await screen.findByText("It's all in");
    return t.backend.recordByName("Zed Quill").values[t.attr("people", "company").id];
  }
  it("another workspace's are left out, and the names do it", async () => {
    const co = (await t.backend.records(t.object("companies").id)).find((c) => /^[\w ]+$/.test(c.name))!;
    await columns(`Name,Company,Company > Record ID\nZed Quill,${co.name},11111111-1111-4111-8111-111111111111`);
    expect([goes("Company"), goes("Company > Record ID")]).toEqual(["Company, by name", "Left out"]);
    expect(await linked()).toEqual([co.id]);
  }, 20_000);
  it("ours do it alone, even for companies this file couldn't have made", async () => {
    const o = t.object("companies"), [co] = await t.backend.records(o.id);
    await crm.act.model((b) => b.saveAttribute({ objectId: o.id, title: "Account number", type: "text", required: true }));
    await waitFor(() => expect(crm.attributes.some((a) => a.title === "Account number")).toBe(true));
    await columns(`Name,Company,Company > Record ID\nZed Quill,,${co.id}`);
    expect(goes("Company > Record ID")).toBe("Company, by record ID");
    expect(await linked()).toEqual([co.id]);
  }, 20_000);
});
