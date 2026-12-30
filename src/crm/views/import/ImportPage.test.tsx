import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import * as csv from "../../lib/csv";
import { xlsx, zip } from "../../lib/xlsx";
import { crmPath, useCrmRoute } from "../../router";
import { makeTestCrm, type TestCrm } from "../../data/testkit";
import { ImportPage } from "./ImportPage";
import { clearImport } from "./job";
import { asBefore, keepChoices, lastChoices, openText, tableOf } from "./source";

/** As much of IndexedDB as the import uses: jsdom has none. */
function fakeIndexedDb() {
  const kept = new Map<string, unknown>();
  const db = { close() {}, createObjectStore() {}, transaction() {
    const t: Record<string, unknown> = { objectStore: () => ({ put: (v: unknown, k: string) => { kept.set(k, structuredClone(v)); }, get: (k: string) => ({ result: kept.get(k) }), delete: (k: string) => { kept.delete(k); } }) };
    setTimeout(() => (t.oncomplete as () => void)());
    return t;
  } };
  return { open: () => { const r: Record<string, unknown> = { result: db }; setTimeout(() => (r.onsuccess as () => void)()); return r; } };
}

let crm: TestCrm;
const saved: { name: string; data: string }[] = [];
function At() { const r = useCrmRoute(); return r.page === "import" ? <ImportPage route={r} /> : <h1>Elsewhere: {r.page}</h1>; }
async function open(objectSlug = "people") {
  window.history.replaceState({}, "", crmPath({ page: "import", objectSlug }));
  crm = makeTestCrm();
  render(<crm.Wrapper><At /></crm.Wrapper>);
  await screen.findByRole("heading", { name: "Choose a file" });
}
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
async function paste(text: string) {
  press("Paste rows");
  fireEvent.change(await screen.findByLabelText(/Paste rows/), { target: { value: text } });
  press("Use these rows");
  await screen.findByText("Which row has the column names?");
}
beforeEach(() => { clearImport(); localStorage.clear(); saved.length = 0; vi.spyOn(csv, "download").mockImplementation((name, data) => { saved.push({ name, data: String(data) }); }); });
afterEach(() => { vi.restoreAllMocks(); window.history.replaceState({}, "", "/"); });

describe("import, start to finish", () => {
  it("takes pasted rows to saved people, with a file of what didn't go in", async () => {
    await open();
    await paste("Name\tEmail\tCompany\tTier\nZed Quill\tzed@quillworks.test\tQuillworks\tGold\nUna Reed\tnot an email\tQuillworks\tSilver\nIvo Marsh\tivo@marsh.test\t\tGold");
    press("Next: columns");

    await screen.findByRole("heading", { name: "Where does each column go?" });
    expect(screen.getByText(/matched 3 of 4 columns/)).toBeTruthy();
    press("Make an attribute for it");
    expect((screen.getByLabelText("Name of the new attribute") as HTMLInputElement).value).toBe("Tier");
    press("Next: matching");

    await screen.findByRole("heading", { name: "Which records are already here?" });
    expect((screen.getByRole("radio", { name: /Email addresses/ }) as HTMLInputElement).checked).toBe(true);
    press("Next: check");

    const rows = await screen.findByRole("table", { name: "Rows as they'll be saved" });
    expect(within(rows).getByText(/isn.t an email address, left empty/)).toBeTruthy();
    expect(within(rows).getAllByText("New")).toHaveLength(3);
    expect(screen.getByText("1 new attribute: Tier")).toBeTruthy();
    expect(screen.getByText("1 new company to link to")).toBeTruthy();
    press("Import 3 rows");

    await screen.findByRole("heading", { name: "Import finished" });
    expect(await screen.findByText("Imported, with some gaps")).toBeTruthy();
    const zed = crm.backend.recordByName("Zed Quill");
    expect(zed.values[crm.attr("people", "company").id]).toEqual([crm.backend.recordByName("Quillworks").id]);
    press("Download 1 row");
    expect(saved[0].name).toMatch(/not imported\.csv$/);
    expect(saved[0].data).toContain("Una Reed");
    expect(saved[0].data).toMatch(/isn.t an email address/);
    expect(saved[0].data).not.toContain("Zed");
  }, 20_000);

  it("only deletes what it made, and only once you've said so", async () => {
    await open();
    await paste("Name,Email\nZed Quill,zed@gmail.com");
    press("Next: columns"); press("Next: matching"); press("Next: check");
    fireEvent.click(await screen.findByRole("button", { name: "Import 1 row" }));
    await screen.findByText("It's all in");
    press("Delete what it added (1)");
    fireEvent.click(await screen.findByRole("button", { name: "Delete them" }));
    await waitFor(() => expect(() => crm.backend.recordByName("Zed Quill")).toThrow());
  }, 20_000);

  it("asks before a half-done import is left behind, when its choices can't be kept", async () => {
    await open();
    crm.backend.saveImport = () => Promise.reject(new Error("Not ready"));
    await paste("Name,Email\nZed Quill,zed@quill.test");
    press("Next: columns");
    await screen.findByRole("heading", { name: "Where does each column go?" });
    fireEvent.click(screen.getByRole("link", { name: "Data" }));
    fireEvent.click(await screen.findByRole("button", { name: "Stay" }));
    expect(screen.getByRole("heading", { name: "Where does each column go?" })).toBeTruthy();
    fireEvent.click(screen.getByRole("link", { name: "Data" }));
    fireEvent.click(await screen.findByRole("button", { name: "Leave" }));
    expect(await screen.findByText("Elsewhere: settings")).toBeTruthy();
  }, 20_000);

  it("won't go on with nothing in the file, and says so", async () => {
    await open();
    await paste("Name,Email");
    expect((screen.getByRole("button", { name: "Next: columns" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/no rows under/)).toBeTruthy();
  });

  it("opens an Excel file, and says what its rows look like", async () => {
    await open();
    const data = await xlsx([{ name: "Accounts", columns: [{ title: "Company name", kind: "text" }, { title: "Website", kind: "text" }, { title: "Won?", kind: "percent" }], rows: [["Quillworks", "quillworks.test", 0.01]] }]);
    fireEvent.change(screen.getByLabelText("Choose a CSV or Excel file"), { target: { files: [new File([data as BlobPart], "Accounts.xlsx")] } });
    await screen.findByText("Which row has the column names?");
    expect(screen.getByText("1%")).toBeTruthy();
    // this was opened to import people
    fireEvent.click(await screen.findByRole("button", { name: "Import into companies" }));
    expect(await screen.findByRole("heading", { name: "Import companies" })).toBeTruthy();
  });

  it("says what Excel hides in a workbook: a sheet it hasn't read, and the rows that come in all the same", async () => {
    await open();
    const line = (n: number, name: string, more = "") => `<row r="${n}"${more}><c r="A${n}" t="inlineStr"><is><t>${name}</t></is></c><c r="B${n}" t="inlineStr"><is><t>Quillworks</t></is></c></row>`;
    const book = async (more: string, state: string) => [new File([await zip([
      { name: "xl/workbook.xml", data: `<workbook><sheets><sheet name="People" r:id="r1"/><sheet name="Left last year"${state} r:id="r2"/></sheets></workbook>` },
      { name: "xl/_rels/workbook.xml.rels", data: '<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/><Relationship Id="r2" Target="worksheets/sheet2.xml"/></Relationships>' },
      { name: "xl/worksheets/sheet1.xml", data: `<worksheet><sheetData>${line(1, "Name") + line(2, "Zed Quill") + line(3, "Una Reed", more) + line(4, "Ivo Marsh", more)}</sheetData></worksheet>` },
      { name: "xl/worksheets/sheet2.xml", data: `<worksheet><sheetData>${line(1, "Name") + line(2, "Al Gone")}</sheetData></worksheet>` },
    ]) as BlobPart], "People.xlsx")];
    const choose = async (files: File[]) => { fireEvent.change(screen.getByLabelText("Choose a CSV or Excel file"), { target: { files } }); await screen.findByText("Which row has the column names?"); };
    await choose(await book(' hidden="1"', ' state="hidden"'));
    expect(screen.getByText(/^Excel hides a sheet in this workbook, “Left last year”, so Kanbo hasn't read it\./)).toBeTruthy();
    expect(screen.getByText(/^Excel hides 2 of these rows/)).toBeTruthy();
    press("Choose another file");
    await choose(await book("", ""));
    expect(screen.getByRole("combobox", { name: "Sheet" })).toBeTruthy();
    expect(screen.queryByText(/Excel hides/)).toBeNull();
  });

  it("goes on when you leave, and is still there when you come back", async () => {
    await open();
    await paste(`Name,Email\n${Array.from({ length: 900 }, (_, i) => `P ${i},p${i}@gmail.com`).join("\n")}`);
    press("Next: columns"); await screen.findByRole("heading", { name: "Where does each column go?" });
    press("Next: matching"); press("Next: check");
    const upsert = crm.backend.upsertRecords.bind(crm.backend);
    let free: () => void = () => {}; const held = new Promise<void>((ok) => { free = ok; });
    let batches = 0;
    crm.backend.upsertRecords = async (...a) => { if (++batches === 3) await held; return upsert(...a); };
    fireEvent.click(await screen.findByRole("button", { name: "Import 900 rows" }));
    await screen.findByRole("heading", { name: "Importing" });
    fireEvent.click(screen.getByRole("link", { name: "Data" }));
    expect(await screen.findByText("Elsewhere: settings")).toBeTruthy();
    act(() => { window.history.pushState({}, "", crmPath({ page: "import" })); window.dispatchEvent(new PopStateEvent("popstate")); });
    expect(await screen.findByText(/400 of 900 rows/)).toBeTruthy();
    free();
    expect(await screen.findByText("It's all in", {}, { timeout: 8000 })).toBeTruthy();
    expect(crm.backend.recordByName("P 899")).toBeTruthy();
  }, 20_000);

  it("stops, and carries on from there with the same choices", async () => {
    vi.stubGlobal("indexedDB", fakeIndexedDb());
    await open();
    await paste(`Name,Email\n${Array.from({ length: 700 }, (_, i) => `P ${i},p${i}@gmail.com`).join("\n")}`);
    press("Next: columns"); await screen.findByRole("heading", { name: "Where does each column go?" });
    press("Next: matching"); press("Next: check");
    const upsert = crm.backend.upsertRecords.bind(crm.backend);
    let free: () => void = () => {}; const held = new Promise<void>((ok) => { free = ok; });
    let batches = 0;
    crm.backend.upsertRecords = async (...a) => { if (++batches === 2) await held; return upsert(...a); };
    fireEvent.click(await screen.findByRole("button", { name: "Import 700 rows" }));
    await screen.findByText(/200 of 700 rows/);
    press("Stop"); fireEvent.click(await screen.findByRole("button", { name: "Stop the import" })); free();
    await screen.findByText("You stopped the import");
    press("Import another file");
    expect(await screen.findByText(/stopped with 300 rows of 700 still to go into people/)).toBeTruthy();
    press("Carry on");
    fireEvent.click(await screen.findByRole("button", { name: "Import 300 rows" }));
    expect(await screen.findByText("It's all in", {}, { timeout: 8000 })).toBeTruthy();
    expect((await crm.backend.records(crm.object("people").id)).filter((r) => /^P \d+$/.test(r.name))).toHaveLength(700);
    vi.unstubAllGlobals();
  }, 20_000);

  it("says before importing which rows a rule would refuse", async () => {
    await open("deals");
    await paste("Name,Stage,Value\nFit-out,Won,\nRefit,Won,2000");
    press("Next: columns"); await screen.findByRole("heading", { name: "Where does each column go?" });
    press("Next: matching"); press("Next: check");
    const rows = await screen.findByRole("table", { name: "Rows as they'll be saved" });
    expect(within(rows).getByText(/Value: needs a value \(Won deals need a value\)/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Import 1 row" })).toBeTruthy();
  }, 20_000);

  it("shows an update as it was and as it will be", async () => {
    await open();
    const [who] = await crm.backend.records(crm.object("people").id), title = crm.attr("people", "job_title"), email = (who.values[crm.attr("people", "email_addresses").id] as string[])[0];
    await crm.backend.saveRecords(who.objectId, [{ id: who.id, values: { [title.id]: "Baker" } }]);
    await paste(`Email,Job title\n${email},Head baker`);
    press("Next: columns"); await screen.findByRole("heading", { name: "Where does each column go?" });
    press("Next: matching"); press("Next: check");
    const rows = await screen.findByRole("table", { name: "Rows as they'll be saved" });
    expect(within(rows).getByText("Baker").tagName).toBe("S");
    expect(within(rows).getByText(/Head baker/)).toBeTruthy();
  }, 20_000);

  it("turns down a spreadsheet it can't open, and says what to do", async () => {
    await open();
    const file = new File([new Uint8Array([0xd0, 0xcf, 0x11, 0xe0])], "People.xls");
    fireEvent.change(screen.getByLabelText("Choose a CSV or Excel file"), { target: { files: [file] } });
    expect(await screen.findByText(/CSV/, { selector: ".kcx-note *" })).toBeTruthy();
  });
});

describe("remembering a file's columns", () => {
  it("brings the choices back, with new attributes as the ones they became", async () => {
    const t = tableOf(await openText("Name,Tier\nZed,Gold", {}));
    expect(t.headers).toEqual(["Name", "Tier"]);
    crm = makeTestCrm();
    const boot = crm.backend.bootSync(crm.workspaceId), object = crm.object("people"), attrs = boot.attributes.filter((a) => a.objectId === object.id);
    const name = attrs.find((a) => a.slug === "name")!, title = attrs.find((a) => a.slug === "job_title")!;
    const how = { order: "dmy" as const, orderSure: true, decimal: "." as const, addOptions: true };
    keepChoices(object.id, t.headers, [{ ...how, target: { kind: "attr", scope: "object", attr: name.id, part: "full" } }, { ...how, target: { kind: "new", scope: "object", title: "Tier", type: "text", multi: false } }], new Map([["new:1", title.id]]), { match: null, mode: "both" });
    const env = { object, listId: null, attrs, listAttrs: [], attrsOf: () => attrs, objectOf: () => undefined, members: [], me: "", currency: "GBP", tz: "UTC" };
    expect(lastChoices(object.id, ["Name", "Tier"], env)?.targets[1]).toMatchObject({ kind: "attr", attr: title.id });
    expect(lastChoices(object.id, ["Name", "Other"], env)).toBeNull();
    // ...and what was answered about them, for a file that doesn't say it either
    const said = { ...how, order: "mdy" as const, orderSure: false, currencies: { USD: 0.79 }, bare: "USD", decimal: undefined, target: { kind: "attr" as const, scope: "object" as const, attr: title.id } };
    keepChoices(object.id, ["Name", "Day"], [{ ...how, target: { kind: "id" } }, said], new Map(), { match: null, mode: "both" });
    const kept = lastChoices(object.id, ["Name", "Day"], env)!, day = (...rows: string[]) => ({ name: "t.csv", headers: ["Name", "Day"], rows: rows.map((x) => ["Zed", x]) }), fresh = { target: { kind: "skip" as const }, order: "dmy" as const, addOptions: true };
    expect(kept.how![0]).toBeNull();
    expect(asBefore({ ...fresh, orderSure: false }, kept.how![1], day("03/04/2026"), 1)).toMatchObject({ order: "mdy", currencies: { USD: 0.79 }, bare: "USD" });
    expect(asBefore({ ...fresh, orderSure: true }, kept.how![1], day("13/04/2026"), 1).order).toBe("dmy");
    // an attribute archived since then isn't offered
    expect(lastChoices(object.id, ["Name", "Tier"], { ...env, attrs: attrs.filter((a) => a.id !== title.id), attrsOf: () => [] })?.targets.map((x) => x.kind)).toEqual(["attr", "skip"]);
  });
});
