/* The import's newer pages: values put right, drafts and history, notes and tasks. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { CrmError } from "../../data/backend";
import { makeTestCrm, type TestCrm } from "../../data/testkit";
import { crmPath, useCrmRoute } from "../../router";
import type { CrmRoute } from "../../contracts";
import type { Attribute } from "../../../../supabase/functions/_shared/crm/types";
import { exactly } from "./amounts";
import { addedIn, planFor } from "./drafts";
import { passer } from "./engine";
import { ImportPage } from "./ImportPage";
import { clearImport } from "./job";
import { gapsOf } from "./RunStep";

let crm: TestCrm;
function At() { const r = useCrmRoute(); return r.page === "import" ? <ImportPage route={r} /> : <h1>Elsewhere: {r.page}</h1>; }
const at = (r: CrmRoute) => act(() => { window.history.pushState({}, "", crmPath(r)); window.dispatchEvent(new PopStateEvent("popstate")); });
function open(r: CrmRoute, before?: (c: TestCrm) => void) {
  window.history.replaceState({}, "", crmPath(r));
  crm = makeTestCrm();
  before?.(crm);
  return render(<crm.Wrapper><At /></crm.Wrapper>);
}
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const pressed = async (name: string | RegExp) => fireEvent.click(await screen.findByRole("button", { name }));
async function paste(text: string) {
  await pressed("Paste rows");
  fireEvent.change(await screen.findByLabelText(/Paste rows/), { target: { value: text } });
  press("Use these rows");
  await screen.findByText("Which row has the column names?");
}
beforeEach(() => { localStorage.clear(); clearImport(); });
afterEach(() => { clearImport(); vi.restoreAllMocks(); });

describe("putting a value right", () => {
  it("from the check: once, for every row, without reading the CRM again", async () => {
    open({ page: "import", objectSlug: "people" });
    await paste("Name,Email\nZed Quill,zed at gmail\nUna Reed,una@gmail.com\nIda Moss,zed at gmail\nAl Fox,al@gmail.com\nBo Fox,bo@gmail.com");
    press("Next: columns"); await screen.findByRole("list", { name: "Columns" });
    press("Next: matching"); press("Next: check");
    await screen.findByRole("table", { name: "Rows as they'll be saved" });
    const read = vi.spyOn(crm.backend, "records");
    press("Fix the values in Email");
    const sheet = await screen.findByRole("dialog", { name: "Values in Email" }), box = within(sheet).getByLabelText("What zed at gmail should be");
    expect(within(sheet).getByText("2 rows")).toBeTruthy();
    fireEvent.change(box, { target: { value: "still wrong" } });
    expect(within(sheet).getByRole("alert").textContent).toMatch(/isn.t an email address/);
    expect((within(sheet).getByRole("button", { name: "Done" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(box, { target: { value: "zed@gmail.com" } });
    fireEvent.click(within(sheet).getByRole("button", { name: "Cancel" }));      // typed work isn't lost by a slip
    fireEvent.click(await screen.findByRole("button", { name: "Keep editing" }));
    fireEvent.click(within(sheet).getByRole("button", { name: "Done" }));
    await waitFor(() => expect(screen.queryByText(/left empty/)).toBeNull());
    await screen.findByRole("table", { name: "Rows as they'll be saved" });
    expect(read).not.toHaveBeenCalled();
    expect(within(screen.getByRole("table")).getAllByText("zed@gmail.com")).toHaveLength(2);
  }, 20_000);

  it("in the columns: an option that isn't there becomes one that is", async () => {
    open({ page: "import", objectSlug: "companies" });
    await paste("Name,Employee range\nA One,tiny\nB Two,tiny");
    press("Next: columns"); await screen.findByRole("list", { name: "Columns" });
    press("Values in Employee range");
    const sheet = await screen.findByRole("dialog", { name: "Values in Employee range" });
    fireEvent.click(within(sheet).getByRole("button", { name: /^What tiny should be: \w/ }));
    fireEvent.click(await screen.findByRole("option", { name: /^1-10/ }));
    expect(within(sheet).getByRole("button", { name: "What tiny should be: 1-10" })).toBeTruthy();       // what's chosen is read out too
    fireEvent.click(within(sheet).getByRole("button", { name: "Done" }));
    expect((await screen.findByRole("button", { name: "Values in Employee range" })).textContent).toBe("Values, 1 changed");
    press("Next: matching"); press("Next: check");
    expect(within(await screen.findByRole("table")).getAllByText("1-10")).toHaveLength(2);
    expect(screen.queryByText(/new option/)).toBeNull();
  }, 20_000);
});

describe("the IDs records had before", () => {
  it("are kept, and found again by the next file", async () => {
    open({ page: "import", objectSlug: "companies" });
    await paste("Record ID,Name\n90071,Quillworks");
    press("Next: columns"); await screen.findByRole("list", { name: "Columns" });
    expect(screen.getByDisplayValue("Old ID")).toBeTruthy();
    press("Next: matching"); press("Next: check"); await pressed("Import 1 row");
    await screen.findByText("It's all in");
    at({ page: "import", tab: "notes" });
    await paste("Associated company ID,Note body\n90071,Hello there");
    press("Next: columns");
    expect(((await screen.findByLabelText("What Associated company ID is")) as HTMLSelectElement).selectedOptions[0].textContent).toBe("Company, by old ID");
    press("Next: check"); await pressed("Import 1 note"); await screen.findByText("It's all in");
    const { id } = crm.backend.recordByName("Quillworks");
    expect((await crm.backend.notes({ recordId: id })).map((n) => n.text)).toEqual(["Hello there"]);
  }, 20_000);
});

describe("the company beside the person", () => {
  it("has a tab of its own in the check, and says where rows disagree", async () => {
    open({ page: "import", objectSlug: "people" });
    await paste("Name,Company,Company description\nZed Quill,Quillworks,Pens\nUna Reed,Quillworks,Ink");
    press("Next: columns"); await screen.findByRole("list", { name: "Columns" });
    expect(screen.getByRole("button", { name: "Company description goes to: Company › Description" })).toBeTruthy();
    press("Next: matching"); press("Next: check");
    expect(await screen.findByText(/Rows disagree about Quillworks/)).toBeTruthy();
    fireEvent.click(screen.getByText("Companies 1"));
    const t = await screen.findByRole("table", { name: "Companies these rows link to" });
    expect(within(t).getByText("Quillworks")).toBeTruthy();
    expect(within(t).getByText(/Description: row 3 says “Ink”\. “Pens” came first/)).toBeTruthy();
  }, 20_000);
});

describe("drafts and history", () => {
  const file = "Name,Email,Nickname\nZed Quill,zed@gmail.com,Z";
  it("a half-done import is kept, and goes on from there with its file", async () => {
    open({ page: "import", objectSlug: "people" });
    await paste(file);
    press("Next: columns"); await screen.findByRole("list", { name: "Columns" });
    press("Make an attribute for it");
    press("Next: matching");
    fireEvent.click(await screen.findByRole("radio", { name: /Only add new ones/ }));
    await waitFor(async () => expect((await crm.backend.imports())[0]).toMatchObject({ status: "draft", plan: { step: 2, options: { mode: "create" } } }), { timeout: 3000 });
    fireEvent.click(screen.getByRole("link", { name: "Data" }));      // nothing to ask: it's kept
    expect(await screen.findByText("Elsewhere: settings")).toBeTruthy();
    expect(await screen.findByText(/is kept in Import history/)).toBeTruthy();
    at({ page: "import", tab: "history" });
    expect((await screen.findByText("Draft")).closest("li")!.textContent).toMatch(/Pasted rows.*People.*1 row/);
    fireEvent.click(screen.getByRole("link", { name: "Continue Pasted rows" }));
    expect(await screen.findByText(/Choose “Pasted rows” again to carry on/)).toBeTruthy();
    await paste(file);
    expect(screen.getByText(/That's the one/)).toBeTruthy();
    press("Next: columns");
    await screen.findByRole("heading", { name: "Which records are already here?" });
    expect((screen.getByRole("radio", { name: /Only add new ones/ }) as HTMLInputElement).checked).toBe(true);
    press("Next: check"); await pressed("Import 1 row");
    await screen.findByText("It's all in");
    expect(await crm.backend.imports()).toHaveLength(1);
    expect((await crm.backend.imports())[0]).toMatchObject({ status: "done", counts: { rows: 1, created: 1 } });
  }, 20_000);

  it("one cut off with rows on their way is counted right, before it's carried on and after", async () => {
    const names = ["Ann", "Bea", "Cat", "Dee", "Eve", "Flo"], text = `Name,Email\n${names.map((n) => `${n} Quill,${n.toLowerCase()}@gmail.com`).join("\n")}`;
    open({ page: "import", tab: "history" });
    const o = crm.object("people"), a = (slug: string) => crm.attr("people", slug).id;
    const [headers, ...rows] = text.split("\n").map((l) => l.split(","));
    const plan = planFor({ name: "x", headers, rows }, { step: 3, through: 1, options: { match: a("email_addresses"), mode: "both", already: "skip", fixed: {}, fixedEntry: {}, twins: false }, columns: [{ target: { kind: "attr", scope: "object", attr: a("name") } }, { target: { kind: "attr", scope: "object", attr: a("email_addresses") } }] });
    const { id } = await crm.backend.saveImport({ kind: "records", name: "Pasted rows", objectId: o.id, status: "running" });
    // four went in; the page had heard about two of them when it closed
    await crm.backend.upsertRecords(o.id, a("email_addresses"), "both", rows.slice(0, 4).map(([n, e]) => ({ matchValue: e, values: { [a("name")]: { first: n.split(" ")[0], last: "Quill", full: n }, [a("email_addresses")]: [e] } })), "import", id);
    await crm.backend.saveImport({ id, counts: { rows: 6, created: 2, updated: 0, skipped: 0, failed: 0 }, plan });
    at({ page: "import" }); at({ page: "import", tab: "history" });
    await waitFor(() => expect(screen.getByText("Stopped part way").closest("li")!.textContent).toMatch(/4 new, 0 updated, 4 of 6 rows done/));
    expect(screen.getByRole("button", { name: "Delete what Pasted rows added" }).textContent).toBe("Delete what it added (4)");
    fireEvent.click(screen.getByRole("link", { name: "Continue Pasted rows" }));
    await screen.findByText(/again to carry on/);
    await paste(text); press("Next: columns"); await pressed("Import 2 rows");
    await screen.findByText("It's all in");
    const said = document.querySelector(".kcx-counts")!.textContent;
    expect(said).toBe("New people6Updated0Skipped0Not imported0");
    expect(screen.getByText("These numbers are for the whole file, with what went in before you carried on")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Delete what it added (6)" })).toBeTruthy();
    expect((await crm.backend.imports())[0]).toMatchObject({ status: "done", counts: { rows: 6, created: 6, updated: 0, skipped: 0, failed: 0 }, made: { [o.id]: 6 } });
  }, 20_000);

  it("what the database added counts, and the rest of what the page told it stays", () => {
    const i = { kind: "records" as const, objectId: "people" };
    expect(addedIn(i, { created: 600, links: 3 })).toEqual({ created: 600, links: 3 });                                          // nothing counted there
    expect(addedIn({ ...i, made: { people: 1197, companies: 40 } }, { created: 600, links: 40 })).toEqual({ created: 1197, links: 40 });
    expect(addedIn({ ...i, made: { companies: 200 } }, { created: 0, links: 0 })).toEqual({ created: 0, links: 200 });            // closed before the first row
    expect(addedIn({ ...i, made: { people: 12 } }, { created: 10, links: 2 })).toEqual({ created: 10, links: 2 });                // two of them made to link to
    expect(addedIn({ kind: "notes", objectId: null, made: { notes: 9 } }, { created: 5, links: 0 })).toEqual({ created: 9, links: 0 });
  });

  it("rows it skips or can't save are counted as it gets past them", () => {
    const pass = passer([{ n: 0, outcome: "skip" }, { n: 1, outcome: "create" }, { n: 2, outcome: "problem" }, { n: 3, outcome: "skip" }]);
    expect([pass(1), pass(2), pass(2), pass(Infinity)]).toEqual([{ skipped: 1, failed: 0 }, { skipped: 0, failed: 1 }, { skipped: 0, failed: 0 }, { skipped: 1, failed: 0 }]);
  });

  it("every row to look at is in one count: left empty, or given what was chosen", () => {
    const f = (n: number, more: object) => ({ n, col: 0, message: "x", ...more });
    expect(gapsOf([f(0, { leftOut: true }), f(0, { leftOut: true, stoodIn: true }), f(1, { leftOut: true, stoodIn: true }), f(2, {}), f(2, { leftOut: true })])).toEqual({ empty: 1, stood: 1 });
  });

  it("the check shows what will be saved, pence and all", () => {
    const money = { type: "currency", config: { currency: "GBP", display: "symbol", decimals: 0 } } as unknown as Attribute, of = (config: object) => ({ type: "number", config }) as unknown as Attribute;
    expect([1234.56, 1234.5, 2000, 0.5, -12.345].map((n) => exactly(money, n, {}))).toEqual(["£1,234.56", "£1,234.50", "£2,000", "£0.50", "-£12.345"]);
    expect([exactly(of({ decimals: 0 }), 12.5, {}), exactly(of({ decimals: 0, percent: true }), 0.125, {}), exactly(of({}), 1.2345, {}), exactly(of({ decimals: 2 }), 3, {})]).toEqual(["12.5", "12.5%", "1.2345", "3.00"]);
  });

  it("what an import added is deleted from the list, and it says how much", async () => {
    open({ page: "import", objectSlug: "people" });
    await paste("Name,Email\nZed Quill,zed@gmail.com\nUna Reed,una@gmail.com");
    press("Next: columns"); await screen.findByRole("list", { name: "Columns" }); press("Next: matching"); press("Next: check"); await pressed("Import 2 rows");
    await screen.findByText("It's all in");
    at({ page: "import", tab: "history" });
    fireEvent.click(await screen.findByRole("button", { name: "Delete what Pasted rows added" }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete them" }));
    expect(await screen.findByText("2 people deleted")).toBeTruthy();
    expect(await screen.findByText("Deleted")).toBeTruthy();
    expect(() => crm.backend.recordByName("Zed Quill")).toThrow();
  }, 20_000);

  it("carries on one that stopped part way, without sending the first rows twice", async () => {
    open({ page: "import", objectSlug: "people" });
    const rows = `Name,Email\n${Array.from({ length: 300 }, (_, i) => `P ${i},p${i}@gmail.com`).join("\n")}`;
    await paste(rows);
    press("Next: columns"); await screen.findByRole("list", { name: "Columns" }); press("Next: matching"); press("Next: check");
    const upsert = crm.backend.upsertRecords.bind(crm.backend);
    let batches = 0, free: () => void = () => {};
    const held = new Promise<void>((ok) => { free = ok; });
    crm.backend.upsertRecords = async (...a) => { if (++batches === 1) await held; return upsert(...a); };
    await pressed("Import 300 rows");
    await screen.findByText(/0 of 300 rows/);
    press("Stop"); await pressed("Stop the import"); free();
    await screen.findByText("You stopped the import");
    const [imp] = await crm.backend.imports();
    expect(imp).toMatchObject({ status: "running", plan: { through: 199 }, counts: { rows: 300, created: 200 } });
    act(() => clearImport());
    at({ page: "import", tab: "history" });
    expect(await screen.findByText(/200 of 300 rows done/)).toBeTruthy();
    fireEvent.click(screen.getByRole("link", { name: "Continue Pasted rows" }));
    await paste(rows);
    expect(screen.getByText(/carries on from row 201/)).toBeTruthy();
    press("Next: columns");
    await pressed("Import 100 rows");
    await screen.findByText("It's all in");
    expect((await crm.backend.imports()).map((i) => [i.status, i.counts.created])).toEqual([["done", 300]]);
  }, 20_000);

  it("asking for another kind of import puts the last one's result away", async () => {
    open({ page: "import", objectSlug: "people" });
    await paste("Name,Email\nZed Quill,zed@gmail.com");
    press("Next: columns"); await screen.findByRole("list", { name: "Columns" }); press("Next: matching"); press("Next: check"); await pressed("Import 1 row");
    await screen.findByText("It's all in");
    at({ page: "import", tab: "notes" });
    expect(await screen.findByRole("heading", { name: "Choose a file" })).toBeTruthy();
    expect(screen.queryByText("It's all in")).toBeNull();
  }, 20_000);

  it("says so when there's nothing, and when it can't be read", async () => {
    open({ page: "import", tab: "history" }, (c) => { c.backend.failNext("imports", new CrmError("OFFLINE", "You're offline.")); });
    expect((await screen.findByRole("alert")).textContent).toContain("You're offline.");
    press("Try again");
    expect(await screen.findByText("No imports yet")).toBeTruthy();
  });

  it("an address with an import that's gone says so, and starts afresh", async () => {
    open({ page: "import", objectSlug: "people", draftId: "11111111-1111-4111-8111-111111111111" });
    expect(await screen.findByText(/isn't here any more/)).toBeTruthy();
    press("Start a new import");
    expect(await screen.findByRole("heading", { name: "Choose a file" })).toBeTruthy();
  });

  it("still imports when it can't be kept in the list", async () => {
    open({ page: "import", objectSlug: "people" }, (c) => { c.backend.saveImport = () => Promise.reject(new CrmError("NOT_READY", "Not ready yet")); });
    await paste("Name,Email\nZed Quill,zed@gmail.com");
    press("Next: columns"); await screen.findByRole("list", { name: "Columns" }); press("Next: matching"); press("Next: check"); await pressed("Import 1 row");
    await screen.findByText("It's all in");
    press("Delete what it added (1)"); await pressed("Delete them");
    await waitFor(() => expect(() => crm.backend.recordByName("Zed Quill")).toThrow());
  }, 20_000);
});

describe("notes and tasks", () => {
  it("brings notes in from file to record", async () => {
    open({ page: "import", tab: "notes" });
    const [co] = await crm.backend.records(crm.object("companies").id);
    await paste(`Company,Note body,Created at\n${co.name},Rang about the lease,2024-03-01\nNobody Ltd,Hello,2024-03-01`);
    press("Next: columns");
    expect(((await screen.findByLabelText("What Company is")) as HTMLSelectElement).selectedOptions[0].textContent).toBe("Company, by name");
    press("Next: check");
    expect(await screen.findByText(/No company here is called “Nobody Ltd”/, { selector: ".kcx-also *" })).toBeTruthy();
    press("Import 1 note");
    expect(await screen.findByText("Imported, apart from 1 row")).toBeTruthy();
    expect((await crm.backend.notes({ recordId: co.id })).find((n) => n.text === "Rang about the lease")?.createdAt.slice(0, 10)).toBe("2024-03-01");
    press("Import another file");
    await paste(`Company,Note body,Created at\n${co.name},Rang about the lease,2024-03-01\nNobody Ltd,Hello,2024-03-01`);
    press("Next: columns");
    expect(await screen.findByText(/Importing it again puts its notes in twice/)).toBeTruthy();
  }, 20_000);

  it("says why when it can't start, and keeps everything", async () => {
    open({ page: "import", tab: "tasks" }, (c) => { c.backend.saveImport = () => Promise.reject(new CrmError("NOT_READY", "Importing tasks isn't ready yet.")); });
    await paste("Task\nPost the letter");
    press("Next: columns"); await screen.findByText(/they come in without a record/);
    press("Next: check"); await pressed("Import 1 task");
    expect((await screen.findByRole("alert")).textContent).toMatch(/Nothing has gone in\. Importing tasks isn't ready yet\./);
    expect(screen.getByText("Post the letter")).toBeTruthy();
  }, 20_000);

  it("shows the order to move in, ticked as it's done", async () => {
    open({ page: "import" }, (c) => { const { id } = c.object("companies"); void c.backend.saveImport({ kind: "records", name: "x", objectId: id, status: "done", counts: { rows: 5, created: 5, updated: 0, skipped: 0, failed: 0 } }); });
    const guide = await screen.findByRole("region", { name: "Moving from another CRM" });
    expect(within(guide).getAllByRole("link").map((a) => a.querySelector("strong")?.textContent)).toEqual(["Companies", "People", "Deals", "Notes", "Tasks"]);
    expect(await within(guide).findByText("5 rows in")).toBeTruthy();
  });
});

describe("what Check says before anything is saved", () => {
  const toCheck = async (object: string, text: string) => {
    open({ page: "import", objectSlug: object });
    await paste(text);
    press("Next: columns"); await screen.findByRole("list", { name: "Columns" });
    press("Next: matching"); press("Next: check");
    await screen.findByRole("table", { name: "Rows as they'll be saved" });
  };
  const lines = () => [...document.querySelectorAll(".kcx-also li")].map((l) => l.textContent);

  it("counts dollars in a column of pounds, and does what's chosen with them", async () => {
    open({ page: "import", objectSlug: "deals" });
    await paste("Deal name,Deal value\nD0,£1000\nD1,$2500\nD2,$500");
    press("Next: columns"); await screen.findByRole("list", { name: "Columns" });
    expect(screen.getByText(/2 amounts are in US dollars/)).toBeTruthy();
    press("Next: matching"); press("Next: check");
    expect((await screen.findByText(/Deal value: 2 amounts in US dollars are left empty, because Value is in British pounds/)).getAttribute("data-tone")).toBe("warn");
    press("Choose what to do with the US dollars in Deal value");
    const sheet = await screen.findByRole("dialog");
    fireEvent.change(within(sheet).getByRole("combobox"), { target: { value: "rate" } });
    fireEvent.change(within(sheet).getByRole("textbox"), { target: { value: "0.8" } });
    fireEvent.click(within(sheet).getByRole("button", { name: "Done" }));
    expect(await screen.findByText(/2 amounts in US dollars become British pounds at 0.8/)).toBeTruthy();
    await pressed("Import 3 rows"); await screen.findByText("Import finished");
    expect(["D0", "D1", "D2"].map((n) => crm.backend.recordByName(n).values[crm.attr("deals", "value").id])).toEqual([1000, 2000, 400]);
  }, 20_000);
  it("says which days could be read either way round, and which numbers go in as a size", async () => {
    await toCheck("companies", "Name,Employees,Foundation date\nA One,32,03/04/2016\nB Two,40,05/06/2017\nC Three,,2014");
    expect(lines()).toEqual(expect.arrayContaining([expect.stringMatching(/^Employees: 2 numbers go in as the size they fit, such as “32” in “11-50”$/), expect.stringMatching(/^Foundation date: 2 dates could be read either way round\. “03\/04\/2016” goes in as 3 Apr 2016\./), "Foundation date: 1 value is just a number, not a full date. “2014” goes in as 1 Jan 2014"]));
  }, 20_000);
  it("says who the rows without an owner go to, and lets that be someone else", async () => {
    await toCheck("deals", "Deal name,Deal owner\nD0,\nD1,kate@elsewhere.test");
    expect(lines()).toContain("Owner: 2 new deals go to you, because the file names nobody on your team Change");
    expect(screen.getByText(/, so it goes to you/)).toBeTruthy();
    press("Change what new deals get for Owner");
    expect(await screen.findByRole("heading", { name: "Which records are already here?" })).toBeTruthy();
    expect(screen.getByText("When a new row doesn't say")).toBeTruthy();
  }, 20_000);
  it("counts the companies people's addresses bring, and can leave them out", async () => {
    await toCheck("people", "Name,Email\nUna Birch,una@birch-foods.test\nIvo Birch,ivo@birch-foods.test");
    expect(lines()).toContain("1 new company the file doesn't mention, from people's email addresses, such as birch-foods.test Don't make it");
    press("Don't make it");
    expect(await screen.findByText(/No companies are made from people's email addresses/)).toBeTruthy();
    await pressed("Import 2 rows"); await screen.findByText("It's all in");
    expect(() => crm.backend.recordByName("Birch Foods")).toThrow();
  }, 20_000);
  it("says which rows are the same, and can bring them in", async () => {
    await toCheck("deals", "Deal name,Deal value\nOrbit renewal,£2000\nOrbit renewal,£2000");
    expect(lines()).toContain("1 row is the same as one higher up, word for word, so it's skipped Import it too");
    expect(screen.getByRole("button", { name: "Import 1 row" })).toBeTruthy();
    press("Import it too");
    expect(await screen.findByRole("button", { name: "Import 2 rows" })).toBeTruthy();
  }, 20_000);
  it("doesn't offer to bring a row in twice when its ID says it's the same deal", async () => {
    await toCheck("deals", "Record ID,Deal name,Deal value\nd-000000000001,Orbit renewal,£2000\nd-000000000001,Orbit renewal,£2000");
    expect(lines()).toContain("1 row is the same as one higher up, word for word, so it's skipped");
    expect(screen.queryByRole("button", { name: "Import it too" })).toBeNull();
  }, 20_000);
});

describe("choosing what the rows are", () => {
  const into = () => screen.getByLabelText("Import into") as HTMLSelectElement;
  const choose = (v: string) => { into().focus(); fireEvent.change(into(), { target: { value: v } }); };
  it("keeps what's been pasted, and the keyboard where it was", async () => {
    open({ page: "import" });
    fireEvent.click(await screen.findByRole("button", { name: "Paste rows" }));
    fireEvent.change(await screen.findByLabelText(/Paste rows/), { target: { value: "Name,Email\nZed Quill,zed@gmail.com" } });
    choose("o:people");
    expect(((await screen.findByLabelText(/Paste rows/)) as HTMLTextAreaElement).value).toContain("Zed Quill");
    expect(document.activeElement).toBe(into());
    choose("t:notes");
    expect(await screen.findByRole("heading", { name: "Import notes" })).toBeTruthy();
    expect((screen.getByLabelText(/Paste rows/) as HTMLTextAreaElement).value).toContain("Zed Quill");
    expect(document.activeElement).toBe(into());
    choose("o:companies"); await screen.findByRole("heading", { name: "Import companies" });
    choose("o:people"); await screen.findByRole("heading", { name: "Import people" });
    press("Use these rows"); await screen.findByText("Which row has the column names?");
    press("Next: columns"); await screen.findByRole("list", { name: "Columns" });
    press("Next: matching"); press("Next: check"); await pressed("Import 1 row"); await screen.findByText("It's all in");
    expect(crm.backend.recordByName("Zed Quill").values[crm.attr("people", "email_addresses").id]).toEqual(["zed@gmail.com"]);
  }, 20_000);
});
