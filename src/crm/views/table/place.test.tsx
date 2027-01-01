/* Keeping your place: what Back gives you back, what's drawn and said when finding leaves few rows or none, and which cell a press by another one's corner means. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CrmView, Id, ViewConfig } from "../../../../supabase/functions/_shared/crm/types";
import { installPointerEvent } from "../../../components/phone/testPointer";
import type { CrmRoute } from "../../contracts";
import { makeTestCrm, type TestCrm } from "../../data/testkit";
import { go, useCrmRoute } from "../../router";
import { OverlaysProvider } from "../../shell/overlays";
import type { BoardConfig } from "./boardModel";
import { CollectionPage } from "./CollectionPage";
import { Progress } from "./GridParts";
import { rememberView, resetDrafts } from "./viewDraft";

installPointerEvent();
function Page() {
  const route = useCrmRoute();
  return route.page === "object" || route.page === "list" ? <CollectionPage route={route as Extract<CrmRoute, { page: "object" | "list" }>} /> : <p>Elsewhere: {route.page}</p>;
}
const cell = (r: number, c: number) => document.querySelector<HTMLElement>(`.kct-body [data-r="${r}"][data-c="${c}"]`)!;
const names = () => screen.queryAllByRole("rowheader").map((c) => within(c).getByRole("link").textContent!);
const press = (el: HTMLElement) => { fireEvent.pointerDown(el, { button: 0, pointerType: "mouse", pointerId: 1 }); fireEvent.pointerUp(window, { pointerId: 1 }); fireEvent.click(el); };
const key = (k: string, more = {}) => fireEvent.keyDown(document.activeElement!, { key: k, ...more });
const find = () => screen.getByRole<HTMLInputElement>("textbox", { name: "Find in this view" });
const type = (text: string) => { fireEvent.change(find(), { target: { value: text } }); };
const name = { col: { attr: "$name" } };
async function show(t: TestCrm, slug: string, more: Omit<Partial<CrmView>, "config"> & { config: Partial<BoardConfig> }): Promise<Id> {
  go({ page: "object", slug }, { replace: true });
  render(<t.Wrapper><OverlaysProvider idle={false}><Page /></OverlaysProvider></t.Wrapper>);
  const v = await t.backend.saveView({ objectId: t.object(slug).id, listId: null, name: "Mine", kind: "table", personal: false, position: 0.5, ...more, config: { columns: [name], filter: null, sorts: [], groupBy: null, ...more.config } as ViewConfig });
  await act(async () => { await t.engine().reloadModel(); });
  act(() => go({ page: "object", slug, view: v.id }, { replace: true }));
  await screen.findByRole("button", { name: "Options for Mine" });
  return v.id;
}
/** the browser's own Back, once it has got there */
const back = () => act(async () => { const there = new Promise((r) => window.addEventListener("popstate", r, { once: true })); window.history.back(); await there; });
const away = () => screen.findByText("Elsewhere: record");
beforeEach(() => { resetDrafts(); localStorage.clear(); });
afterEach(() => { go({ page: "home" }, { replace: true }); });

describe("in the app, when the phone has shut Kanbo meanwhile", () => {
  const w = window as { Capacitor?: unknown }; let state: DocumentVisibilityState = "visible";
  beforeEach(() => { state = "visible"; Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state }); });
  afterEach(() => { delete w.Capacitor; delete (document as { visibilityState?: unknown }).visibilityState; sessionStorage.clear(); });
  const hide = () => act(() => { state = "hidden"; document.dispatchEvent(new Event("visibilitychange", { bubbles: true })); state = "visible"; });
  const places = () => Object.entries(sessionStorage).filter(([k]) => k.startsWith("kanbo-crm-table:"));
  /** The table of an app that has just been started: another name, so nothing of it is in memory, with what was kept under that name. */
  it("a table is as far down and across as it was, once its rows are there", async () => {
    w.Capacitor = { isNativePlatform: () => true, getPlatform: () => "ios" };
    const t = makeTestCrm(); await show(t, "people", { config: {} }); await waitFor(() => expect(names().length).toBeGreaterThan(8));
    const g = screen.getByRole("grid"); act(() => { g.scrollTop = 132; g.scrollLeft = 40; fireEvent.scroll(g); }); hide();
    expect(places().map(([, v]) => v)).toEqual(["[132,40]"]); cleanup();
    const t2 = makeTestCrm(); go({ page: "object", slug: "people" }, { replace: true });
    const v = await t2.backend.saveView({ objectId: t2.object("people").id, listId: null, name: "Later", kind: "table", personal: false, position: 0.4, config: { columns: [name], filter: null, sorts: [], groupBy: null } as ViewConfig });
    sessionStorage.clear(); sessionStorage.setItem(`kanbo-crm-table:o:${t2.object("people").id}:${v.id}`, "[132,40]");
    render(<t2.Wrapper><OverlaysProvider idle={false}><Page /></OverlaysProvider></t2.Wrapper>); await act(async () => { await t2.engine().reloadModel(); }); act(() => go({ page: "object", slug: "people", view: v.id }, { replace: true }));
    await waitFor(() => expect(names().length).toBeGreaterThan(8)); await waitFor(() => expect(screen.getByRole("grid").scrollTop).toBe(132)); expect(screen.getByRole("grid").scrollLeft).toBe(40);
    expect(places()).toEqual([]);                       // (used once)
  });
  it("the website writes nothing down", async () => {
    const t = makeTestCrm(); await show(t, "people", { config: {} }); await waitFor(() => expect(names().length).toBeGreaterThan(8)); const g = screen.getByRole("grid"); act(() => { g.scrollTop = 132; fireEvent.scroll(g); }); hide(); expect(places()).toEqual([]);
  });
});

describe("Back, from a record", () => {
  it("gives a table back the words in Find and the cell you were on", async () => {
    const t = makeTestCrm();
    await show(t, "people", { config: {} });
    await waitFor(() => expect(names().length).toBeGreaterThan(8));
    const all = names().length;
    type("an");
    await waitFor(() => expect(names().length).toBeLessThan(all));
    const left = names();
    expect(left.length).toBeGreaterThan(3);
    press(cell(1, 0)); key("ArrowDown"); key("Enter");
    await away();
    await back();
    expect(find()).toHaveValue("an");
    expect(names()).toEqual(left);
    expect(cell(2, 0)).toHaveFocus();
    key("ArrowDown");
    expect(cell(3, 0)).toHaveFocus();
  });

  it("starts afresh when the table is opened again from somewhere else, or on another view", async () => {
    const t = makeTestCrm(), v = await show(t, "people", { config: {} });
    await waitFor(() => expect(names().length).toBeGreaterThan(8));
    type("an"); press(cell(1, 0)); key("Enter");
    await away();
    act(() => go({ page: "object", slug: "people", view: v }));
    await waitFor(() => expect(names().length).toBeGreaterThan(8));
    expect(find()).toHaveValue("");
    expect(document.body).toHaveFocus();
    // the first visit still has its own
    await back(); await back();
    expect(find()).toHaveValue("an");
    // an address that names no view opens the one you were on last, and that can change on the way
    act(() => go({ page: "object", slug: "people" }, { replace: true }));
    expect(find()).toHaveValue("an");
    act(() => go({ page: "record", slug: "people", id: t.record(names()[0]).id }));
    rememberView(`o:${t.object("people").id}`, t.engine().crm().viewsOf({ objectId: t.object("people").id }).find((x) => x.id !== v)!.id);
    await back();
    expect(find()).toHaveValue("");
  });

  it.each(["table", "board"] as const)("waits for a long search to get as far as that, on a %s", async (kind) => {
    const t = makeTestCrm(), stage = t.attr("deals", "stage"), deals = t.object("deals").id;
    await t.backend.saveRecords(deals, Array.from({ length: 200 }, (_, i) => ({ id: crypto.randomUUID(), create: true, values: { [t.attr("deals", "name").id]: `${i % 20 ? "Plain" : "Orange"} ${i}`, [stage.id]: stage.config.options![1].id } })));
    await show(t, "deals", { kind, config: { groupBy: kind === "board" ? { attr: stage.id } : null } });
    const rows = () => [...document.querySelectorAll<HTMLElement>(kind === "board" ? "[data-card]" : '.kct-body [role="rowheader"]')];
    await waitFor(() => expect(rows().length).toBeGreaterThan(8));
    type("orange");
    await waitFor(() => expect(rows()).toHaveLength(10));
    const last = rows()[9], who = last.textContent;
    act(() => last.focus());
    key("Enter");
    await away();
    // reading takes so long now that there's only time for a few rows in one go
    let now = Date.now();
    const clock = vi.spyOn(Date, "now").mockImplementation(() => (now += 60));
    await back();
    expect(rows().length).toBeLessThan(10);
    expect(document.body).toHaveFocus();
    await waitFor(() => expect(rows()).toHaveLength(10));
    clock.mockRestore();
    expect(document.activeElement!.textContent).toBe(who);
  });

  it("goes to whatever has taken its place when the record isn't in the view any more", async () => {
    const t = makeTestCrm(), stage = t.attr("deals", "stage"), [from, to] = stage.config.options!;
    await show(t, "deals", { config: { filter: { join: "and", items: [{ col: { attr: stage.id }, op: "is_not", value: [to.id] } as never] } } });
    await waitFor(() => expect(names().length).toBeGreaterThan(5));
    press(cell(3, 0)); key("ArrowRight"); key("Home");
    const [who, next] = names().slice(3, 5), id = t.record(who).id;
    expect(from.id).not.toBe(to.id);
    key("Enter");
    await away();
    await act(async () => { await t.engine().crm().act.saveRecords(t.object("deals").id, [{ id, values: { [stage.id]: to.id } }]); await t.flush(); });
    await back();
    expect(names()).not.toContain(who);
    expect(cell(3, 0)).toHaveFocus();
    expect(cell(3, 0)).toHaveTextContent(next);
  });

  it("leaves the keyboard alone when it's already somewhere", async () => {
    const t = makeTestCrm();
    await show(t, "people", { config: {} });
    await waitFor(() => expect(names().length).toBeGreaterThan(3));
    press(cell(1, 0)); key("Enter");
    await away();
    const other = document.body.appendChild(document.createElement("input"));
    act(() => other.focus());
    await back();
    expect(names().length).toBeGreaterThan(3);
    expect(other).toHaveFocus();
    other.remove();
  });

  it("puts a board's keyboard on the card you opened", async () => {
    const t = makeTestCrm(), stage = t.attr("deals", "stage");
    await show(t, "deals", { kind: "board", config: { groupBy: { attr: stage.id } } });
    const card = await waitFor(() => { const el = document.querySelectorAll<HTMLElement>("[data-card]")[4]; expect(el).toBeTruthy(); return el; }), id = card.dataset.card!;
    act(() => card.focus());
    key("Enter");
    await away();
    await back();
    expect(document.querySelector(`[data-card="${id}"]`)).toHaveFocus();
  });
});

describe("finding", () => {
  const groups = () => [...document.querySelectorAll(".kct-gbtn")].map((x) => x.textContent), lines = () => document.querySelectorAll(".kct-new");
  it("leaves out the empty groups when nothing matches, but not the line for a new one", async () => {
    const t = makeTestCrm(), stage = t.attr("deals", "stage");
    await show(t, "deals", { config: { groupBy: { attr: stage.id } } });
    await waitFor(() => expect(groups().length).toBeGreaterThan(2));
    const was = groups();
    type("zzzz");
    await screen.findByText("Nothing matches");
    expect(groups()).toEqual([]);
    expect(lines()).toHaveLength(1);
    // one made from there is seen, in the group it went to
    fireEvent.click(document.querySelector<HTMLElement>(".kct-newbtn")!);
    const box = await screen.findByRole("textbox", { name: "Deal name" });
    fireEvent.change(box, { target: { value: "Brand new thing" } }); fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() => expect(names()).toEqual(["Brand new thing"]));
    expect(screen.queryByText("Nothing matches")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    await waitFor(() => expect(groups()).toHaveLength(was.length));
  });

  it("says how many are left once the typing stops, and when there are none", async () => {
    const t = makeTestCrm(), all = (await t.backend.records(t.object("people").id)).length;
    await show(t, "people", { config: {} });
    await waitFor(() => expect(names().length).toBeGreaterThan(8));
    const said = () => [...document.querySelectorAll('[role="status"]')].map((x) => x.textContent).filter(Boolean), soon = { timeout: 3000 };
    await act(async () => { await new Promise((r) => setTimeout(r, 1000)); });
    expect(said()).toEqual([]);
    type("a"); type("an");
    expect(said()).toEqual([]);
    await waitFor(() => expect(said()).toEqual([`${names().length} of ${all} people`]), soon);
    type("zzzz");
    await waitFor(() => expect(said()).toEqual(["Nothing matches"]), soon);
    type("");
    await waitFor(() => expect(said()).toEqual([`${all} people`]), soon);
  });

  it("says it's loading only when that takes a while, not for the moment a long search reads on", async () => {
    const t = makeTestCrm(), heard = new Set<string>();
    await show(t, "people", { config: {} });
    await waitFor(() => expect(names().length).toBeGreaterThan(8));
    const listen = new MutationObserver(() => { for (const x of document.querySelectorAll('[role="status"]')) if (x.textContent) heard.add(x.textContent); });
    listen.observe(document.body, { childList: true, characterData: true, subtree: true });
    let now = Date.now();
    const clock = vi.spyOn(Date, "now").mockImplementation(() => (now += 60));
    type("an");
    expect(document.querySelector(".kct-progress")).toBeInTheDocument();
    await waitFor(() => expect([...heard].join()).toMatch(/^\d+ of \d+ people$/), { timeout: 3000 });
    clock.mockRestore(); listen.disconnect(); cleanup();
    render(<Progress sofar={1200} />);
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
    expect(await screen.findByText("Loading. 1,200 so far.", {}, { timeout: 2000 })).toBeInTheDocument();
  });

  it("says it when a filter changes the rows too, and not again when only the sort does", async () => {
    const t = makeTestCrm(), title = t.attr("people", "job_title"), v = await show(t, "people", { config: {} });
    await waitFor(() => expect(names().length).toBeGreaterThan(8));
    const said = () => [...document.querySelectorAll('[role="status"]')].map((x) => x.textContent).filter(Boolean);
    const { setDraft } = await import("./viewDraft"), config = { columns: [name], sorts: [], groupBy: null, filter: { join: "and" as const, items: [{ col: { attr: title.id }, op: "empty" } as never] } };
    act(() => setDraft(v, { config }));
    await waitFor(() => expect(said().join()).toMatch(/^(\d+ of \d+ people|Nothing matches)$/), { timeout: 3000 });
    const status = [...document.querySelectorAll('[role="status"]')].find((x) => x.textContent)!, seen: (string | null)[] = [];
    const watch = new MutationObserver(() => seen.push(status.textContent));
    watch.observe(status, { childList: true, characterData: true, subtree: true });
    act(() => setDraft(v, { config: { ...config, sorts: [{ col: { attr: title.id }, dir: "asc" }] } }));
    await act(async () => { await new Promise((r) => setTimeout(r, 1000)); });
    watch.disconnect();
    expect(seen).toEqual([]);
    // somebody adds one: it isn't true any more, so it's not left there to be read
    await act(async () => { await t.backend.saveRecords(t.object("people").id, [{ id: crypto.randomUUID(), create: true, values: { [t.attr("people", "name").id]: { first: "Zed", last: "Newcomer", full: "Zed Newcomer" } } }]); });
    await waitFor(() => expect(said()).toEqual([]));
  });
});

describe("the corner you drag to fill", () => {
  /** People with their job titles, on the first one's title */
  async function open() {
    const t = makeTestCrm(), title = t.attr("people", "job_title");
    await show(t, "people", { config: { columns: [name, { col: { attr: title.id } }] } });
    await waitFor(() => expect(names().length).toBeGreaterThan(3));
    const save = vi.spyOn(t.backend, "saveRecords");
    press(cell(0, 1));
    return { t, save, corner: await waitFor(() => { const el = cell(0, 1).querySelector<HTMLElement>(".kct-handle"); expect(el).toBeTruthy(); return el!; }) };
  }
  /** a point in a cell, so far from its right edge and its top (there's no layout in a test: lines are 36 high, under a heading of the same) */
  const at = (r: number, c: number, right: number, top: number) => { const s = cell(r, c).style; return { button: 0, pointerType: "mouse", pointerId: 1, clientX: parseFloat(s.left) + parseFloat(s.width) - right, clientY: 36 * (r + 1) + top }; };

  it("reaches over the next cell, and a press there that isn't a drag means that cell", async () => {
    const { save, corner } = await open(), was = cell(0, 1).textContent;
    fireEvent.pointerDown(corner, at(1, 1, 10, 8)); fireEvent.pointerUp(window, at(1, 1, 10, 8));
    expect(cell(1, 1)).toHaveFocus();
    expect(cell(1, 1)).toHaveAttribute("data-active");
    // and so what's typed next goes there
    key("Q");
    await waitFor(() => expect(cell(1, 1).querySelector("[data-kct-editor]")).toBeTruthy());
    expect(cell(0, 1).textContent).toBe(was);
    expect(save).not.toHaveBeenCalled();
  });

  it("doesn't fill for a hand that shakes, and stretches the range with Shift", async () => {
    const { t, save, corner } = await open(), was = cell(1, 1).textContent;
    fireEvent.pointerDown(corner, { ...at(1, 1, 9, 6), shiftKey: true }); fireEvent.pointerMove(window, at(1, 1, 8, 8)); fireEvent.pointerUp(window, at(1, 1, 8, 8));
    await act(async () => { await t.flush(); });
    expect(save).not.toHaveBeenCalled();
    expect(cell(1, 1).textContent).toBe(was);
    expect([0, 1, 2].map((r) => cell(r, 1).hasAttribute("data-sel"))).toEqual([true, true, false]);
  });

  it("leaves the selection be when it's pressed on its own cell, and fills when it's dragged", async () => {
    const { t, save, corner } = await open(), from = cell(0, 1).textContent!.trim();
    fireEvent.pointerDown(corner, at(0, 1, 3, 33)); fireEvent.pointerUp(window, at(0, 1, 3, 33));
    expect(cell(0, 1)).toHaveFocus();
    expect(save).not.toHaveBeenCalled();
    fireEvent.pointerDown(corner, at(0, 1, 3, 33)); fireEvent.pointerMove(window, at(1, 1, 3, 20)); fireEvent.pointerMove(window, at(2, 1, 3, 20)); fireEvent.pointerUp(window, at(2, 1, 3, 20));
    await waitFor(() => expect(save).toHaveBeenCalled());
    await act(async () => { await t.flush(); });
    expect([1, 2].map((r) => cell(r, 1).textContent!.trim())).toEqual([from, from]);
  });
});
