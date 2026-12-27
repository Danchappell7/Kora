import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CrmView, Id, ViewConfig } from "../../../../supabase/functions/_shared/crm/types";
import type { CrmRoute } from "../../contracts";
import { CrmError } from "../../data/backend";
import { wave3State } from "../../data/demoWave3";
import { makeTestCrm, type TestCrm } from "../../data/testkit";
import { go, useCrmRoute } from "../../router";
import { OverlaysProvider } from "../../shell/overlays";
import { CollectionPage } from "./CollectionPage";
import { rememberCopy } from "./clipboard";
import { resetDrafts } from "./viewDraft";

function Page() {
  const route = useCrmRoute();
  return route.page === "object" || route.page === "list" ? <CollectionPage route={route as Extract<CrmRoute, { page: "object" | "list" }>} /> : <p>Elsewhere: {route.page}</p>;
}
function open(t: TestCrm, route: CrmRoute) {
  go(route, { replace: true });
  return render(<t.Wrapper><OverlaysProvider idle={false}><Page /></OverlaysProvider></t.Wrapper>);
}
const config = (more: Partial<ViewConfig> = {}): ViewConfig => ({ columns: [{ col: { attr: "$name" } }], filter: null, sorts: [], groupBy: null, ...more });
const grid = () => screen.findByRole("grid");
const names = () => screen.getAllByRole("rowheader").map((c) => within(c).getByRole("link").textContent);
const cell = (r: number, c: number) => document.querySelector<HTMLElement>(`.kct-body [data-r="${r}"][data-c="${c}"]`)!;
/** the line for a new row is after the last one, which may be off screen */
const toEnd = () => { const g = screen.getByRole("grid"); act(() => { g.scrollTop = 1e6; fireEvent.scroll(g); }); };
const type = (el: HTMLElement, value: string) => { act(() => el.focus()); fireEvent.change(el, { target: { value } }); };
const key = (el: HTMLElement, k: string) => fireEvent.keyDown(el, { key: k });
const press = (el: HTMLElement) => { fireEvent.pointerDown(el, { button: 0, pointerType: "mouse", pointerId: 1 }); fireEvent.pointerUp(window, { pointerId: 1 }); fireEvent.click(el); };
async function viewOn(t: TestCrm, slug: string, more: Partial<CrmView> & { config: ViewConfig }): Promise<Id> {
  const v = await t.backend.saveView({ objectId: t.object(slug).id, listId: null, name: "Test view", kind: "table", personal: false, position: 0.5, ...more });
  return v.id;
}
/** a view made before anything rendered isn't in the boot: ask the engine to read the model again */
const reload = async (t: TestCrm) => { await act(async () => { await t.engine().reloadModel(); }); };

beforeEach(() => { resetDrafts(); rememberCopy(null); localStorage.clear(); });
afterEach(() => { go({ page: "home" }, { replace: true }); });

describe("a table", () => {
  it("shows the object's records with the cell under the keyboard, and opens one", async () => {
    const t = makeTestCrm();
    open(t, { page: "object", slug: "companies" });
    const g = await grid();
    await waitFor(() => expect(names().length).toBeGreaterThan(3));
    expect(g).toHaveAttribute("aria-multiselectable", "true");
    const first = cell(0, 0);
    act(() => first.focus());
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(cell(1, 0));
    fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
    expect(document.activeElement).toBe(cell(1, 1));
    fireEvent.keyDown(document.activeElement!, { key: "ArrowLeft" });
    fireEvent.keyDown(document.activeElement!, { key: "Enter" });
    expect(window.location.pathname).toMatch(/^\/crm\/o\/companies\/.+/);
  });

  it("types into a cell, saves with Enter and moves down", async () => {
    const t = makeTestCrm(), title = t.attr("people", "job_title");
    open(t, { page: "object", slug: "people" });
    const id = await viewOn(t, "people", { config: config({ columns: [{ col: { attr: "$name" } }, { col: { attr: title.id } }] }) });
    await reload(t);
    act(() => go({ page: "object", slug: "people", view: id }, { replace: true }));
    await waitFor(() => expect(names().length).toBeGreaterThan(2));
    press(cell(0, 1));
    const who = names()[0];
    fireEvent.keyDown(document.activeElement!, { key: "H" });
    const input = await waitFor(() => { const el = document.querySelector<HTMLInputElement>("[data-kct-editor] input,[data-kct-editor] textarea"); expect(el).toBeTruthy(); return el!; });
    fireEvent.change(input, { target: { value: "Head of delivery" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(cell(0, 1).textContent).toContain("Head of delivery"));
    await waitFor(() => expect(document.activeElement).toBe(cell(1, 1)));
    await act(async () => { await t.flush(); });
    expect(t.record(who!).values[title.id]).toBe("Head of delivery");
  });

  it("pastes a block in one save, says which cells it couldn't read, and undoes the lot", async () => {
    const t = makeTestCrm(), title = t.attr("people", "job_title"), mail = t.attr("people", "email_addresses");
    open(t, { page: "object", slug: "people" });
    const id = await viewOn(t, "people", { config: config({ columns: [{ col: { attr: "$name" } }, { col: { attr: title.id } }, { col: { attr: mail.id } }] }) });
    await reload(t);
    act(() => go({ page: "object", slug: "people", view: id }, { replace: true }));
    await waitFor(() => expect(names().length).toBeGreaterThan(2));
    const [a, b] = names(), was = t.record(a!).values[title.id];
    const save = vi.spyOn(t.backend, "saveRecords");
    press(cell(0, 1));
    const data = { getData: () => "Chair\tnot an email\nTreasurer\tnew.person@example.com" };
    await act(async () => { fireEvent.paste(document.activeElement!, { clipboardData: data }); });
    await screen.findByText(/Pasted 3 cells\. 1 cell couldn't take it/);
    await act(async () => { await t.flush(); });
    expect(save).toHaveBeenCalledTimes(1);
    expect(t.record(a!).values[title.id]).toBe("Chair");
    expect(t.record(b!).values[mail.id]).toEqual(["new.person@example.com"]);
    fireEvent.click(screen.getByRole("button", { name: /Undo/ }));
    await act(async () => { await t.flush(); });
    expect(t.record(a!).values[title.id] ?? null).toBe(was ?? null);
  });

  it("copies a range as tab-separated text", async () => {
    const t = makeTestCrm();
    open(t, { page: "object", slug: "people" });
    await waitFor(() => expect(names().length).toBeGreaterThan(2));
    press(cell(0, 0));
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown", shiftKey: true });
    fireEvent.keyDown(document.activeElement!, { key: "ArrowRight", shiftKey: true });
    const setData = vi.fn();
    fireEvent.copy(document.activeElement!, { clipboardData: { setData } });
    const text = setData.mock.calls.find((x) => x[0] === "text/plain")![1] as string;
    expect(text.split("\n")).toHaveLength(2);
    expect(text.split("\n")[0].split("\t")[0]).toBe(names()[0]);
  });

  it("ticks rows with the keyboard and shift, and offers what to do with them", async () => {
    const t = makeTestCrm();
    open(t, { page: "object", slug: "people" });
    await waitFor(() => expect(names().length).toBeGreaterThan(3));
    const ticks = () => within(document.querySelector<HTMLElement>(".kct-body")!).getAllByRole("checkbox");
    fireEvent.click(ticks()[0]);
    fireEvent.click(ticks()[2], { shiftKey: true });
    const bar = await screen.findByRole("toolbar", { name: "3 selected" });
    fireEvent.click(within(bar).getByRole("button", { name: "More" }));
    expect(await screen.findByRole("menuitem", { name: /Enrol in a sequence/ })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: /Delete 3 people/ })).toBeInTheDocument();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    press(cell(0, 0));
    fireEvent.keyDown(document.activeElement!, { key: "a", metaKey: true });
    expect(await screen.findByRole("toolbar", { name: /\d+ selected/ })).toHaveTextContent("(all)");
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("toolbar", { name: /selected/ })).toBeNull());
  });

  it("deletes the ticked rows and brings them back", async () => {
    const t = makeTestCrm();
    open(t, { page: "object", slug: "people" });
    await waitFor(() => expect(names().length).toBeGreaterThan(3));
    const before = names();
    fireEvent.click(within(document.querySelector<HTMLElement>(".kct-body")!).getAllByRole("checkbox")[0]);
    fireEvent.click(within(await screen.findByRole("toolbar", { name: "1 selected" })).getByRole("button", { name: "More" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete person" }));
    await waitFor(() => expect(names()).not.toContain(before[0]));
    fireEvent.click(await screen.findByRole("button", { name: /Undo/ }));
    await waitFor(() => expect(names()[0]).toBe(before[0]));
  });

  it("keeps a filter to yourself until it's saved, and can drop it", async () => {
    const t = makeTestCrm();
    open(t, { page: "object", slug: "companies" });
    await waitFor(() => expect(names().length).toBeGreaterThan(3));
    const save = vi.spyOn(t.backend, "saveView");
    // sorting from a heading
    fireEvent.click(screen.getAllByRole("columnheader")[0].querySelector("button")!);
    fireEvent.click(await screen.findByRole("menuitemradio", { name: /Z to A/ }).catch(() => screen.findByRole("menuitemcheckbox", { name: /Z to A/ })).catch(() => screen.findByText("Z to A")));
    const changes = await screen.findByRole("group", { name: "Unsaved changes to this view" });
    const sorted = names();
    expect([...sorted].sort((x, y) => y!.localeCompare(x!, "en", { sensitivity: "base" }))).toEqual(sorted);
    expect(save).not.toHaveBeenCalled();
    fireEvent.click(within(changes).getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(screen.queryByRole("group", { name: "Unsaved changes to this view" })).toBeNull());
  });

  it("filters from a heading, ready to be filled in", async () => {
    const t = makeTestCrm();
    open(t, { page: "object", slug: "people" });
    await waitFor(() => expect(names().length).toBeGreaterThan(3));
    const h = screen.getAllByRole("columnheader").find((x) => /Job title/.test(x.textContent!))!;
    fireEvent.click(h.querySelector("button")!);
    fireEvent.click(await screen.findByRole("menuitem", { name: /Filter by this/ }));
    const box = await screen.findByRole("dialog", { name: /Filter: Job title/ });
    const input = await waitFor(() => { const el = box.querySelector("input"); expect(el).toHaveFocus(); return el!; });
    const all = Number(screen.getByRole("grid").getAttribute("aria-rowcount"));
    fireEvent.change(input, { target: { value: "founder" } });
    await waitFor(() => expect(Number(screen.getByRole("grid").getAttribute("aria-rowcount"))).toBeLessThan(all));
  });

  it("deletes a view and brings it back as it was", async () => {
    const t = makeTestCrm();
    open(t, { page: "object", slug: "people" });
    const id = await viewOn(t, "people", { name: "Spare", config: config({ hideEmptyGroups: true }) });
    await reload(t);
    act(() => go({ page: "object", slug: "people", view: id }, { replace: true }));
    fireEvent.click(await screen.findByRole("button", { name: "Options for Spare" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete" }));
    fireEvent.click(within(await screen.findByRole("alertdialog").catch(() => screen.findByRole("dialog"))).getByRole("button", { name: /Delete/ }));
    await waitFor(() => expect(screen.queryByRole("link", { name: /Spare/ })).toBeNull());
    fireEvent.click(await screen.findByRole("button", { name: /Undo/ }));
    expect(await screen.findByRole("link", { name: /Spare/ })).toBeInTheDocument();
  });

  it("saves for everyone, and as a new view", async () => {
    const t = makeTestCrm();
    open(t, { page: "object", slug: "companies" });
    await waitFor(() => expect(names().length).toBeGreaterThan(3));
    const widen = () => { act(() => screen.getAllByRole("columnheader")[1].querySelector("button")!.focus()); fireEvent.keyDown(document.activeElement!, { key: "ArrowRight", shiftKey: true }); };
    widen();
    fireEvent.click(await screen.findByRole("button", { name: "Save for everyone" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Save for everyone" })).toBeNull());
    widen();
    fireEvent.click(await screen.findByRole("button", { name: "Save as new view" }));
    const box = await screen.findByRole("dialog", { name: "Save as new view" });
    fireEvent.change(within(box).getByRole("textbox"), { target: { value: "Wide" } });
    fireEvent.click(within(box).getByRole("button", { name: "Save view" }));
    await waitFor(() => expect(screen.getByRole("link", { name: /Wide/ })).toHaveAttribute("aria-current", "page"));
  });

  it("finds in the view, says when nothing matches, and gets back", async () => {
    const t = makeTestCrm();
    open(t, { page: "object", slug: "people" });
    await waitFor(() => expect(names().length).toBeGreaterThan(3));
    const who = names()[1]!;
    const box = screen.getByRole("textbox", { name: "Find in this view" });
    type(box, who.toLowerCase());
    await waitFor(() => expect(names()).toContain(who));
    type(box, "zzqqxx");
    expect(await screen.findByText("Nothing matches")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Clear the search" }));
    await waitFor(() => expect(names().length).toBeGreaterThan(3));
  });

  it("finds people by their company, and by its new name as soon as a teammate has renamed it", async () => {
    const t = makeTestCrm(), company = t.attr("people", "company").id;
    const all = await t.backend.records(t.object("people").id), at = (all.find((p) => (p.values[company] as string[] | null)?.length)!.values[company] as string[])[0]!;
    const c = (await t.backend.recordsById([at]))[0]!, theirs = all.filter((p) => (p.values[company] as string[] | null)?.includes(at)).map((p) => p.name).sort();
    open(t, { page: "object", slug: "people" });
    await waitFor(() => expect(names().length).toBeGreaterThan(3));
    const box = screen.getByRole("textbox", { name: "Find in this view" });
    type(box, c.name.toLowerCase());
    await waitFor(() => expect([...names()].sort()).toEqual(theirs));
    act(() => t.engine().receive({ type: "records", objectId: c.objectId, upserted: [{ ...c, name: "Zanzibar Works", updatedAt: new Date(Date.now() + 1000).toISOString() }], deleted: [] }));
    expect(await screen.findByText("Nothing matches")).toBeInTheDocument();
    type(box, "zanzibar");
    await waitFor(() => expect([...names()].sort()).toEqual(theirs));
  });

  it("until the companies its filter goes by are here, says it's loading and lets nothing act on all of it", async () => {
    const t = makeTestCrm(), via = [t.attr("people", "company").id], people = await t.backend.records(t.object("people").id);
    const right = people.filter((p) => /a/i.test(p.name) || (p.values[via[0]!] as string[] | null)?.length).length, first = people.filter((p) => /a/i.test(p.name)).length;
    expect(right).toBeGreaterThan(first);
    const id = await viewOn(t, "people", { config: config({ filter: { join: "or", items: [{ col: { attr: "$name" }, op: "contains", value: "a" }, { col: { attr: t.attr("companies", "name").id, via }, op: "not_empty" }] } }) });
    const gate = t.backend.hold("recordsById");
    open(t, { page: "object", slug: "people" });
    await reload(t);
    act(() => go({ page: "object", slug: "people", view: id }, { replace: true }));
    expect(await screen.findByText(`Loading… ${first} so far`)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: "Select every row" }));
    expect(await screen.findByText("Not everything has loaded yet. Try again in a moment.")).toBeInTheDocument();
    act(() => cell(0, 0).focus());
    fireEvent.keyDown(document.activeElement!, { key: "a", metaKey: true });
    expect(screen.queryByRole("toolbar", { name: /selected$/ })).toBeNull();
    await act(async () => { gate.release(); });
    expect(await screen.findByText(`Matches ${right}`)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: "Select every row" }));
    expect(await screen.findByRole("toolbar", { name: `${right} selected` })).toBeInTheDocument();
  });

  it("adds a row in place, ready for the next", async () => {
    const t = makeTestCrm();
    open(t, { page: "object", slug: "companies" });
    await waitFor(() => expect(names().length).toBeGreaterThan(1));
    toEnd();
    fireEvent.click(document.querySelector<HTMLElement>(".kct-newbtn")!);
    const input = await screen.findByRole("textbox", { name: "Company name" });
    type(input, "Marmalade Works"); key(input, "Enter");
    await waitFor(() => expect(names()).toContain("Marmalade Works"));
    expect(screen.getByRole("textbox", { name: "Company name" })).toHaveFocus();
    type(input, "Teapot Ltd"); key(input, "Enter");
    await waitFor(() => expect(names()).toContain("Teapot Ltd"));
    key(screen.getByRole("textbox", { name: "Company name" }), "Escape");
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "Company name" })).toBeNull());
  });

  it("asks before a new row adds back somebody who asked to be forgotten", async () => {
    const t = makeTestCrm(), mail = "wren@abara.example", there = async () => (await t.backend.records(t.object("people").id)).filter((r) => JSON.stringify(r.values).includes(mail)).length;
    wave3State(t.backend.space).forgotten.add(mail);
    open(t, { page: "object", slug: "people" });
    await waitFor(() => expect(names().length).toBeGreaterThan(1));
    toEnd();
    fireEvent.click(document.querySelector<HTMLElement>(".kct-newbtn")!);
    const box = () => screen.getByRole("textbox", { name: "Person name" });
    type(await screen.findByRole("textbox", { name: "Person name" }), mail); key(box(), "Enter");
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Add them back?" })).getByRole("button", { name: "Don't add them" }));
    await waitFor(() => expect(box()).toHaveValue(mail)); expect(await there()).toBe(0);
    key(box(), "Enter");
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Add them back?" })).getByRole("button", { name: "Add them back" }));
    await waitFor(async () => expect(await there()).toBe(1));
  });

  it("gives back what was typed when a new row can't be saved", async () => {
    const t = makeTestCrm();
    open(t, { page: "object", slug: "companies" });
    await waitFor(() => expect(names().length).toBeGreaterThan(1));
    toEnd();
    fireEvent.click(document.querySelector<HTMLElement>(".kct-newbtn")!);
    t.backend.failNext("saveRecords", new CrmError("CRM_INVALID", "That couldn't be saved."));
    const input = await screen.findByRole("textbox", { name: "Company name" });
    type(input, "Lost Property"); key(input, "Enter");
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Company name" })).toHaveValue("Lost Property"));
  });

  it("makes one record when the answer to a new row is lost and it's added again", async () => {
    const t = makeTestCrm();
    open(t, { page: "object", slug: "companies" });
    await waitFor(() => expect(names().length).toBeGreaterThan(1));
    toEnd();
    fireEvent.click(document.querySelector<HTMLElement>(".kct-newbtn")!);
    const really = t.backend.saveRecords.bind(t.backend), sent: Id[] = [];
    // in, but nobody hears about it; the real back end then finds the one that's there
    vi.spyOn(t.backend, "saveRecords").mockImplementation(async (o, rows, source) => {
      const id = rows[0].id!, there = await t.backend.recordsById([id]); sent.push(id);
      if (there.length) return { saved: there, related: [] };
      const made = await really(o, rows, source);
      if (sent.length === 1) throw new CrmError("OFFLINE", "No connection.");
      return made;
    });
    const input = await screen.findByRole("textbox", { name: "Company name" });
    type(input, "Twice Ltd"); key(input, "Enter");
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Company name" })).toHaveValue("Twice Ltd"));
    key(screen.getByRole("textbox", { name: "Company name" }), "Enter");
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[0]).toBeTruthy(); expect(sent[1]).toBe(sent[0]);
    expect((await t.backend.records(t.object("companies").id)).filter((r) => r.name === "Twice Ltd")).toHaveLength(1);
    // the same name again, on purpose, is another one
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Company name" })).toHaveValue(""));
    type(screen.getByRole("textbox", { name: "Company name" }), "Twice Ltd"); key(screen.getByRole("textbox", { name: "Company name" }), "Enter");
    await waitFor(() => expect(sent).toHaveLength(3)); expect(sent[2]).not.toBe(sent[0]);
  });

  it("draws only what's on screen with twenty thousand rows", async () => {
    const t = makeTestCrm({ data: "empty" }), o = t.object("companies"), name = t.attr("companies", "name");
    const at = new Date().toISOString();
    vi.spyOn(t.backend, "records").mockImplementation(async (objectId) => (objectId !== o.id ? [] : Array.from({ length: 20_000 }, (_, i) => ({
      id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`, workspaceId: t.workspaceId, objectId: o.id, name: `Company ${i}`, values: { [name.id]: `Company ${i}` }, logoUrl: null, createdAt: at, createdBy: null, updatedAt: at, source: "manual",
    }) as never)));
    open(t, { page: "object", slug: "companies" });
    const g = await waitFor(() => { const el = screen.getByRole("grid"); expect(Number(el.getAttribute("aria-rowcount"))).toBeGreaterThan(20_000); return el; }, { timeout: 5000 });
    expect(document.querySelectorAll(".kct-row").length).toBeLessThan(60);
    act(() => { g.scrollTop = 360_000; fireEvent.scroll(g); });
    expect(document.querySelectorAll(".kct-row").length).toBeLessThan(60);
    expect(Number(document.querySelector<HTMLElement>(".kct-row .kct-n")!.textContent)).toBeGreaterThan(9_900);
  }, 20_000);

  it("says so when the rows don't load, and tries again", async () => {
    const t = makeTestCrm();
    t.backend.failNext("records", new CrmError("NETWORK" as never, "No connection."));
    open(t, { page: "object", slug: "people" });
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    await waitFor(() => expect(names().length).toBeGreaterThan(2));
  });

  it("invites the first record into an empty object", async () => {
    const t = makeTestCrm({ data: "empty" });
    open(t, { page: "object", slug: "people" });
    expect(await screen.findByText("No people yet")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Import a spreadsheet" })).toBeInTheDocument();
  });
});

describe("a board", () => {
  async function board(t: TestCrm) {
    open(t, { page: "object", slug: "deals" });
    const stage = t.attr("deals", "stage"), value = t.attr("deals", "value");
    const id = await viewOn(t, "deals", { kind: "board", name: "Board", config: config({ columns: [{ col: { attr: "$name" } }, ...(value ? [{ col: { attr: value.id } }] : [])], groupBy: { attr: stage.id }, timeInStage: true }) });
    await reload(t);
    act(() => go({ page: "object", slug: "deals", view: id }, { replace: true }));
    await waitFor(() => expect(document.querySelectorAll("[data-card]").length).toBeGreaterThan(1));
    return stage;
  }
  const cardIn = (key: string) => document.querySelector<HTMLElement>(`[data-colkey="${key}"] [data-card]`);
  it("has a column for each stage and moves a card with Shift and an arrow", async () => {
    const t = makeTestCrm(), stage = await board(t);
    const opts = stage.config.options!.filter((o) => !o.archived);
    expect(document.querySelectorAll("[data-colkey]").length).toBeGreaterThanOrEqual(opts.length);
    const from = opts.findIndex((o, i) => i < opts.length - 1 && cardIn(o.id)), card = cardIn(opts[from].id)!, id = card.dataset.card!;
    act(() => card.focus());
    fireEvent.keyDown(card, { key: "ArrowRight", shiftKey: true });
    await waitFor(() => expect(document.querySelector(`[data-colkey="${opts[from + 1].id}"] [data-card="${id}"]`)).toBeTruthy());
    await waitFor(() => expect((document.activeElement as HTMLElement).dataset.card).toBe(id));
    act(() => { window.dispatchEvent(new Event("blur")); });        // (it's saved where it stops: carry.test.tsx)
    await act(async () => { await t.flush(); });
    const [saved] = await t.backend.recordsById([id]);
    expect(saved.values[stage.id]).toBe(opts[from + 1].id);
    fireEvent.keyDown(document.activeElement!, { key: "z", metaKey: true });
    await waitFor(() => expect(document.querySelector(`[data-colkey="${opts[from].id}"] [data-card="${id}"]`)).toBeTruthy());
  });
  it("folds, hides and brings back a column", async () => {
    const t = makeTestCrm(), stage = await board(t), o = stage.config.options![0];
    const menu = () => fireEvent.click(screen.getByRole("button", { name: `${o.title} column` }));
    menu();
    fireEvent.click(await screen.findByRole("menuitem", { name: /Fold up/ }));
    await waitFor(() => expect(document.querySelector(`[data-colkey="${o.id}"]`)).toHaveAttribute("data-collapsed"));
    fireEvent.click(screen.getByRole("button", { name: new RegExp(`^Open ${o.title}`) }));
    menu();
    fireEvent.click(await screen.findByRole("menuitem", { name: /Hide column/ }));
    await waitFor(() => expect(document.querySelector(`[data-colkey="${o.id}"]`)).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: /1 hidden/ }));
    fireEvent.click(await screen.findByRole("menuitem", { name: new RegExp(`Show ${o.title}`) }));
    await waitFor(() => expect(document.querySelector(`[data-colkey="${o.id}"]`)).toBeTruthy());
  });
});
