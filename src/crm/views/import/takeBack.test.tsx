/* Deleting what an import added: the question says what goes, what that takes apart and what stays, in numbers. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { CrmImport, Values } from "../../../../supabase/functions/_shared/crm/types";
import { CrmError } from "../../data/backend";
import { makeTestCrm, type TestCrm } from "../../data/testkit";
import { crmPath, useCrmRoute } from "../../router";
import type { CrmRoute } from "../../contracts";
import { ImportPage } from "./ImportPage";
import { planFor } from "./drafts";
import { clearImport } from "./job";

let crm: TestCrm;
function At() { const r = useCrmRoute(); return r.page === "import" ? <ImportPage route={r} /> : <h1>Elsewhere: {r.page}</h1>; }
const show = (r: CrmRoute) => { window.history.replaceState({}, "", crmPath(r)); return render(<crm.Wrapper><At /></crm.Wrapper>); };
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const pressed = async (name: string | RegExp) => fireEvent.click(await screen.findByRole("button", { name }));
const asked = async () => (await screen.findByRole("dialog", { name: /^Delete / })).textContent!;
const table = { name: "Old CRM.csv", headers: ["Name"], rows: [["Una"]] };
const person = (first: string, more: Values = {}): Values => ({ [crm.attr("people", "name").id]: { first, last: "Quill", full: `${first} Quill` }, ...more });

/** People from a file, the first two at a company that was here already. Somebody has written about the first since. */
async function past(more: Partial<CrmImport> = {}, plan: { links?: number; made?: { attributes: number; options: number } } = {}) {
  const o = crm.object("people"), [co] = await crm.backend.records(crm.object("companies").id), at = { [crm.attr("people", "company").id]: [co.id] };
  const i = await crm.backend.saveImport({ kind: "records", name: "Old CRM.csv", objectId: o.id, status: "running" });
  const ids = (await crm.backend.upsertRecords(o.id, null, "create", [person("Una", at), person("Zed", at), person("Ida")].map((values) => ({ values })), "import", i.id)).map((r) => r.id!);
  await crm.backend.saveImport({ id: i.id, status: "done", counts: { rows: 5, created: 3, updated: 2, skipped: 0, failed: 0 }, plan: planFor(table, { step: 3, columns: [{}], options: {}, ...plan }), ...more });
  await crm.backend.saveNote({ recordId: ids[0], title: "Rang her", text: "" });
  return { id: i.id, ids, co };
}

beforeEach(() => { localStorage.clear(); clearImport(); crm = makeTestCrm(); });
afterEach(() => { clearImport(); vi.restoreAllMocks(); });

describe("from the past imports", () => {
  it("says how many go, who's linked to them, and everything that stays", async () => {
    const { ids } = await past({}, { made: { attributes: 1, options: 4 } });
    show({ page: "import", tab: "history" });
    await pressed("Delete what Old CRM.csv added");
    const words = await asked();
    expect(words).toContain("Delete 2 of the 3 people “Old CRM.csv” added?");
    expect(words).toContain("1 company is linked to them, and stays without that link.");
    expect(words).toContain("1 has been changed or used since, so it stays.");
    expect(words).toContain("The 2 it updated stay as they are now.");
    expect(words).toContain("The 1 attribute and 4 options it made stay too.");
    expect(await crm.backend.recordsById(ids)).toHaveLength(3); // nothing until it's said
    press("Delete them");
    expect(await screen.findByText("2 people deleted. 1 has been changed or used since, and stayed")).toBeTruthy();
    expect((await crm.backend.recordsById(ids)).map((r) => r.id)).toEqual([ids[0]]);
    await waitFor(() => expect(screen.queryByRole("button", { name: "Delete what Old CRM.csv added" })).toBeNull());
  });

  it("without the numbers when they can't be counted, and not at all when it can't be undone", async () => {
    await past({ name: "Old CRM.csv" }, { links: 1 });
    crm.backend.failNext("wouldUndo", new CrmError("UNKNOWN", "That took too long."));
    show({ page: "import", tab: "history" });
    await pressed("Delete what Old CRM.csv added");
    const words = await asked();
    expect(words).toContain("Delete the 4 records “Old CRM.csv” added?"); // some of them made to link to: not only people
    expect(words).toContain("That's 3 from its rows and 1 made to link to.");
    expect(words).toContain("Anything linked to them stays, without that link. So does anything someone has changed or used since.");
    expect(words).not.toMatch(/it made stay/);
    press("Cancel");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    crm.backend.failNext("wouldUndo", new CrmError("CRM_INVALID", "This import is over 90 days old, so it can't be undone."));
    press("Delete what Old CRM.csv added");
    expect(await screen.findByText("This import is over 90 days old, so it can't be undone.")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("says so when everything it added has been used since: there's nothing to ask", async () => {
    const { ids } = await past();
    for (const id of ids.slice(1)) await crm.backend.saveNote({ recordId: id, title: "Rang", text: "" });
    const undo = vi.spyOn(crm.backend, "undoImport");
    show({ page: "import", tab: "history" });
    await pressed("Delete what Old CRM.csv added");
    expect(await screen.findByText("Nothing to delete: all 3 have been changed or used since.")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(undo).not.toHaveBeenCalled();
  });
});

describe("after a run", () => {
  it("asks in the same words, with the attributes and options it made", async () => {
    const [co] = await crm.backend.records(crm.object("companies").id);
    show({ page: "import", objectSlug: "people" });
    await pressed("Paste rows");
    fireEvent.change(await screen.findByLabelText(/Paste rows/), { target: { value: `Name,Email,Company,Tier\nZed Quill,zed@quill.test,${co.name},Gold\nUna Quill,una@quill.test,${co.name},Silver` } });
    press("Use these rows"); await screen.findByText("Which row has the column names?");
    press("Next: columns"); await screen.findByRole("list", { name: "Columns" });
    press("Make an attribute for it");
    press("Next: matching"); press("Next: check"); await pressed("Import 2 rows");
    await screen.findByText("It's all in");
    press("Delete what it added (2)");
    const words = await asked();
    expect(words).toMatch(/Delete the 2 people “.+” added\?/);
    expect(words).toContain("1 company is linked to them, and stays without that link.");
    expect(words).toContain("The 1 attribute it made stays too.");
    // the past imports know it as well
    expect((await crm.backend.imports())[0].plan).toMatchObject({ made: { attributes: 1, options: 0 } });
    await act(async () => { press("Delete them"); });
    await waitFor(() => expect(() => crm.backend.recordByName("Zed Quill")).toThrow());
    expect(within(document.body).getByText("2 people deleted")).toBeTruthy();
    // and the page no longer says it's all in, or that it can still be deleted
    expect(screen.queryByText("It's all in")).toBeNull();
    expect(screen.queryByText(/where you can delete what it added/)).toBeNull();
    expect(screen.getByText("You deleted what it added")).toBeTruthy();
  }, 20_000);
});
