import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { CrmView, Row } from "../../../../supabase/functions/_shared/crm/types";
import { COUNTRIES, countryCode, countryName } from "../../../../supabase/functions/_shared/crm/values";
import type { Crm } from "../../contracts";
import { CrmError } from "../../data/backend";
import { useCrm } from "../../data/store";
import { makeTestCrm, type TestCrm } from "../../data/testkit";
import * as csv from "../../lib/csv";
import * as xlsx from "../../lib/xlsx";
import { fullBackup } from "./backup";
import { ExportDialog } from "./ExportDialog";
import { activityKey, guessActivity } from "../import/activity";
import type { FileTable } from "../import/engine";
import { readDate, wallToIso } from "../import/read";
import { cellOf, columnsIn, entryRows, exportColumns, reach, tableFile, type ExportColumn } from "./exportData";

let t: TestCrm, crm: Crm;
function Grab() { crm = useCrm(); return null; }
const saved: { name: string; data: unknown }[] = [];
beforeEach(async () => {
  t = makeTestCrm(); saved.length = 0;
  vi.spyOn(csv, "download").mockImplementation((name, data) => { saved.push({ name, data }); });
  render(<t.Wrapper><Grab /></t.Wrapper>);
  await waitFor(() => expect(crm).toBeTruthy());
});
afterEach(() => { vi.restoreAllMocks(); });
const rowsOf = async (slug: string) => (await t.backend.records(t.object(slug).id)).map((record) => ({ record, entry: null }));

describe("a file of records", () => {
  it("writes names for links and people, guards formulas, and has the ID that brings it back", async () => {
    const people = t.object("people"), title = t.attr("people", "job_title");
    const [one] = await t.backend.records(people.id);
    await t.backend.saveRecords(people.id, [{ id: one.id, values: { [title.id]: "=HYPERLINK(\"http://x\")" } }]);
    const rows = await rowsOf("people"), cols = exportColumns(crm, { objectId: people.id }, null, { ids: true });
    const file = await tableFile({ title: "People", rows, cols, ctx: await reach(crm, t.backend, rows, cols), format: "csv", day: "2026-12-26" });
    const [head, ...lines] = csv.parseCsv(String(file.data));
    expect(file.name).toMatch(/^People.*\.csv$/);
    const id = head.indexOf("Record ID");
    expect(id).toBeGreaterThanOrEqual(0);
    expect(lines).toHaveLength(rows.length);
    const at = lines.find((l) => l[id] === one.id)!;
    expect(at[head.indexOf(title.title)]).toBe("'=HYPERLINK(\"http://x\")");
    const company = (one.values[t.attr("people", "company").id] as string[])[0], name = (await t.backend.recordsById([company]))[0].name;
    expect(at[head.indexOf("Company")]).toBe(name);
    // which one that is, right beside its name: names repeat
    expect(head[head.indexOf("Company") + 1]).toBe("Company > Record ID");
    expect(at[head.indexOf("Company > Record ID")]).toBe(company);
    // otherwise ids of people, options and records don't reach the file as ids
    for (const [i, c] of at.entries()) if (!/(?:^| > )Record ID$/.test(head[i])) expect(c, head[i]).not.toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-/);
  });
  it("gives each part of an address a column of its own, through a relationship too, and leaves every ID out when asked", async () => {
    const deals = t.object("deals"), companies = t.object("companies"), place = t.attr("companies", "primary_location"), link = t.attr("deals", "associated_company");
    const deal = (await t.backend.records(deals.id)).find((r) => (r.values[link.id] as string[] | undefined)?.length)!, company = (deal.values[link.id] as string[])[0];
    await t.backend.saveRecords(companies.id, [{ id: company, values: { [place.id]: { line1: "84 High Street, Unit 2", city: "São Paulo", region: "SP", postcode: "01310-100", country: "BR" } } }]);
    const parts = ["Street", "City", "Region", "Postcode", "Country"], says = ["84 High Street, Unit 2", "São Paulo", "SP", "01310-100", "Brazil"];
    const file = async (rows: Row[], cols: ExportColumn[]) => csv.parseCsv(String((await tableFile({ title: "x", rows, cols, ctx: await reach(crm, t.backend, rows, cols), format: "csv", day: "2026-12-26" })).data).slice(1));
    const [own] = await t.backend.recordsById([company]), whole = await file([{ record: own, entry: null }], exportColumns(crm, { objectId: companies.id }, null, { ids: false }));
    expect(parts.map((x) => whole[1][whole[0].indexOf(`${place.title} > ${x}`)])).toEqual(says);
    expect(whole[0].filter((h) => /Record ID/.test(h))).toEqual([]);
    const cols = exportColumns(crm, { objectId: deals.id }, { config: { columns: [{ col: { attr: "$name" } }, { col: { attr: place.id, via: [link.id] } }] } } as unknown as CrmView);
    expect(cols.map((c) => c.title)).toEqual(["Name", ...parts.map((x) => `${link.title} > ${place.title} > ${x}`), "Record ID"]);
    expect(columnsIn(cols)).toBe(3);                    // an address is one of the columns they chose
    expect((await file([{ record: deal, entry: null }], cols))[1].slice(1, 6)).toEqual(says);
  });
  it("writes every country so that it reads back as the same one", () => {
    for (const { code } of COUNTRIES) expect(countryCode(countryName(code)), code).toBe(code);
  });
  it("writes times on this person's clock, and they import back as the same moment", () => {
    const ctx = { ...crm.evalCtx(), tz: "Europe/London" }, col = exportColumns(crm, { objectId: t.object("people").id }).find((c) => c.col.attr === "$created_at")!;
    for (const [iso, wall] of [["2026-07-01T08:05:00.000Z", "2026-07-01 09:05"], ["2026-12-31T23:30:00.000Z", "2026-12-31 23:30"]]) {
      expect(cellOf(col, iso, ctx)).toBe(wall);
      const read = readDate(wall)!;
      expect(wallToIso(read.day, read.time!, ctx.tz)).toBe(iso);
    }
  });
  it("keeps a list's own values beside each record", async () => {
    const list = crm.lists[0], entries = await t.backend.entries(list.id), records = new Map((await t.backend.recordsById(entries.map((e) => e.recordId))).map((r) => [r.id, r]));
    const rows = entryRows(entries, (id) => records.get(id)), cols = exportColumns(crm, { listId: list.id });
    const file = await tableFile({ title: list.name, rows, cols, ctx: await reach(crm, t.backend, rows, cols), format: "csv", day: "2026-12-26" });
    const [head, ...lines] = csv.parseCsv(String(file.data));
    for (const a of crm.attrsOf({ listId: list.id })) expect(head).toContain(a.title);
    expect(lines).toHaveLength(entries.length);
  });
});

describe("the dialog", () => {
  it("exports what's on screen or everything, and says how many", async () => {
    const src = { objectId: t.object("deals").id }, rows = (await rowsOf("deals")), onClose = vi.fn();
    render(<t.Wrapper><ExportDialog src={src} rows={rows.slice(0, 2)} onClose={onClose} /></t.Wrapper>);
    await screen.findByRole("button", { name: "Export 2 deals" });
    fireEvent.click(screen.getByRole("radio", { name: /All deals/ }));
    fireEvent.click(await screen.findByRole("button", { name: `Export ${rows.length} deals` }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(csv.parseCsv(String(saved[0].data))).toHaveLength(rows.length + 1);
  });
  it("waits for the rest of what's on screen, and says so when some of it didn't come", async () => {
    const src = { objectId: t.object("deals").id }, rows = await rowsOf("deals"), again = vi.fn(), noop = () => {};
    const box = (more: Partial<Parameters<typeof ExportDialog>[0]>) => <t.Wrapper><ExportDialog src={src} rows={rows.slice(0, 2)} onClose={noop} {...more} /></t.Wrapper>;
    const { rerender } = render(box({ loading: true }));
    expect(await screen.findByRole("button", { name: "Export" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: /Export 2/ })).toBeNull();
    rerender(box({ missing: again }));
    expect(await screen.findByText(/Some of these didn't load/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Export/ })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(again).toHaveBeenCalled();
    rerender(box({}));
    expect(await screen.findByRole("button", { name: "Export 2 deals" })).toBeEnabled();
  });
});

describe("a full backup", () => {
  it("has every object, list and note, and the model, without a single missed part", async () => {
    const steps: string[] = [];
    let b!: Awaited<ReturnType<typeof fullBackup>>;
    await act(async () => { b = await fullBackup(crm, { day: "2026-12-26", around: true, onProgress: (p) => { steps.push(p.step); expect(p.done).toBeLessThanOrEqual(p.total); } }); });
    expect(b.missed).toEqual([]);
    const names = new TextDecoder("latin1").decode(b.data);
    for (const f of ["Read me.txt", "Settings.json", "Notes.csv", "Tasks.csv", "Records/Companies.csv", "Records/People.csv", ...crm.lists.map((l) => `Lists/${l.name}.csv`)]) expect(names, f).toContain(f);
    expect(b.records).toBeGreaterThan(50);
    expect(steps.length).toBeGreaterThan(5);
  });
  /** the files a backup makes, by name, as rows */
  const backup = async (opts: Partial<Parameters<typeof fullBackup>[1]> = {}) => {
    const zipped = vi.spyOn(xlsx, "zip"), b = await fullBackup(crm, { day: "2026-12-26", around: true, onProgress: () => {}, ...opts });
    const files = new Map(zipped.mock.calls[zipped.mock.calls.length - 1][0].map((f): [string, string] => [f.name, typeof f.data === "string" ? f.data : new TextDecoder().decode(f.data)]));
    zipped.mockRestore();
    const table = (name: string) => { const [head, ...rows] = csv.parseCsv(files.get(name)!.replace(/^\ufeff/, "")); return rows.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ""]))); };
    return { ...b, files, table };
  };
  it("holds every note, finished task, comment and file, however many, without a question for each record", async () => {
    const companies = t.object("companies").id, [co, other] = await t.backend.records(companies), [i, j] = [await t.backend.saveImport({ kind: "notes", name: "n", status: "running" }), await t.backend.saveImport({ kind: "tasks", name: "t", status: "running" })];
    for (let k = 0; k < 2100; k += 200) {
      const some = Array.from({ length: Math.min(200, 2100 - k) }, (_, x) => k + x);
      await t.backend.importNotes(i.id, some.map((n) => ({ recordId: n % 2 ? co.id : other.id, title: `Old note ${n}`, text: "x", at: null, authorId: null })));
      await t.backend.importTasks(j.id, some.map((n) => ({ recordIds: [co.id], title: `Old task ${n}`, done: true })));
    }
    await t.backend.saveNote({ title: "On no record at all", text: "x" });
    await t.backend.saveComment({ recordId: other.id, body: "Ring them first" });
    await t.backend.addFileLink(co.id, { name: "Plan", url: "https://files.example/plan" });
    const twin = { name: crm.lists[0].name.toUpperCase() };
    await act(async () => { await crm.act.model((x) => x.saveList({ objectId: companies, ...twin }, [])); });
    // as the real database is asked: these stop at their newest, or answer for one record
    const asked = (["notes", "tasks", "comments", "files", "calls", "interactions"] as const).map((m) => vi.spyOn(t.backend, m));
    const b = await backup();
    expect(b.missed).toEqual([]);
    expect(asked.map((m) => m.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0]);
    expect(new Set(b.table("Notes.csv").map((r) => r.Title).filter((x) => /^Old note \d+$/.test(x))).size).toBe(2100);
    expect(b.table("Notes.csv").filter((r) => r.Title === "On no record at all")).toHaveLength(1);
    const tasks = b.table("Tasks.csv").filter((r) => /^Old task \d+$/.test(r.Task));
    expect(new Set(tasks.map((r) => r.Task)).size).toBe(2100);
    expect(tasks[0]).toMatchObject({ Done: "Yes", Records: co.name, "Record IDs": co.id });
    expect(b.table("Comments.csv").filter((r) => r.Comment === "Ring them first")).toMatchObject([{ Record: other.name, "Record ID": other.id, By: crm.me.name }]);
    expect(b.table("Files.csv").filter((r) => r.File === "Plan")).toMatchObject([{ Record: co.name, "Record ID": co.id, Link: "https://files.example/plan" }]);
    expect(b.files.has(`Lists/${twin.name} (2).csv`)).toBe(true);
    // and the notes and tasks can come back: what the import makes of the columns
    const objects = crm.objects.filter((o) => o.enabled), env = { objects, attrsOf: (objectId: string) => crm.attrsOf({ objectId }) };
    const says = (name: string, kind: "notes" | "tasks") => { const [headers, ...rows] = csv.parseCsv(b.files.get(name)!.replace(/^\ufeff/, "")); return Object.fromEntries(guessActivity({ headers, rows } as FileTable, kind, env).map((c, n) => [headers[n], activityKey(c.target)])); };
    expect(says("Notes.csv", "notes")).toMatchObject({ Title: "field/title", Text: "field/text", "Record ID": "record//$record_id", "Written by": "field/author", Created: "field/at" });
    expect(says("Tasks.csv", "tasks")).toMatchObject({ Task: "field/title", Done: "field/done", Due: "field/due", "Assigned to": "field/assignee", "Record IDs": "record//$record_id" });
  });
  it("holds who opted out, who's in sequences, and the workspace's own kinds of activity, and names what it leaves out", async () => {
    await t.backend.addOptOuts(["gone@out.example"]);
    const kind = await t.backend.saveActivityKind({ name: "Tasting", icon: "flag", color: "teal", attributes: [{ id: "a1", title: "Attendees", type: "number" }, { id: "a2", title: "Stage", type: "select", options: [{ id: "o1", title: "Second visit" }] }] });
    const [co] = await t.backend.records(t.object("companies").id);
    await t.backend.logActivity({ kind: "other", at: "2026-12-01T10:00:00.000Z", title: "Went round", body: "All fine", outcome: null, recordIds: [co.id], kindId: kind.id, kindValues: { a1: 5, a2: "o1" } });
    const b = await backup(), people = await t.backend.enrollments({}), settings = JSON.parse(b.files.get("Settings.json")!) as Record<string, { id: string }[]>, readMe = b.files.get("Read me.txt")!;
    expect(b.table("People who opted out.csv").filter((r) => r.Email === "gone@out.example")).toMatchObject([{ Why: "Added by hand", "Added by": crm.me.name }]);
    expect(people.length).toBeGreaterThan(0);
    expect(b.table("People in sequences.csv").map((r) => `${r["Record ID"]} ${r.Email}`).sort()).toEqual(people.map((e) => `${e.recordId} ${e.email}`).sort());
    expect(b.table("People in sequences.csv")[0].Sequence).not.toBe("");
    expect(b.table("Email and meetings.csv").filter((r) => r.Title === "Went round")).toMatchObject([{ Kind: "Tasting", Details: "Attendees: 5; Stage: Second visit", "Record IDs": co.id }]);
    for (const [k, all] of Object.entries({ activityKinds: await t.backend.activityKinds(), callTemplates: await t.backend.callTemplates(), prompts: await t.backend.prompts() })) expect(settings[k].map((x) => x.id), k).toEqual(all.map((x) => x.id));
    // every file is explained, and so is what isn't there
    for (const f of b.files.keys()) if (f !== "Read me.txt") expect(readMe).toContain(f.includes("/") ? f.slice(0, f.indexOf("/") + 1) : f.replace(/\.csv$/, ""));
    for (const x of ["What emails say", "Attached files themselves", "The history of changes"]) expect(readMe).toContain(x);
    const less = await backup({ around: false });
    expect([less.files.has("Comments.csv"), less.files.has("Files.csv"), less.files.get("Read me.txt")!.includes("Comments and the names of attached files")]).toEqual([false, false, true]);
  });
  it("carries on without a part that won't load, and names it", async () => {
    t.backend.failNext("everything", new CrmError("OFFLINE", "x"));
    const b = await backup({ around: false });
    expect(b.missed).toEqual(["Notes"]);
    expect(b.files.get("Read me.txt")).toContain("Couldn't be read this time: Notes");
  });
  it("stops part-way through a long read", async () => {
    const c = new AbortController(), said: string[] = [];
    await expect(backup({ signal: c.signal, onProgress: (p) => { said.push(p.step); if (/^Reading People: /.test(p.step)) c.abort(); } })).rejects.toMatchObject({ name: "AbortError" });
    expect(said[said.length - 1]).toMatch(/^Reading People: \d+ so far$/);
  });
  it("stops when it's told to", async () => {
    const c = new AbortController(); c.abort();
    await expect(fullBackup(crm, { day: "2026-12-26", around: false, onProgress: () => {}, signal: c.signal })).rejects.toMatchObject({ name: "AbortError" });
  });
});
