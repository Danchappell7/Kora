/* What a person notices: where the keyboard is after each thing, and that nothing is lost on the way. */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CrmView, Id, ViewConfig } from "../../../../supabase/functions/_shared/crm/types";
import type { CrmRoute } from "../../contracts";
import { makeTestCrm, type TestCrm } from "../../data/testkit";
import { go, useCrmRoute } from "../../router";
import { OverlaysProvider } from "../../shell/overlays";
import type { BoardConfig } from "./boardModel";
import { rememberCopy } from "./clipboard";
import { CollectionPage } from "./CollectionPage";
import { optionId } from "./StagePop";
import { resetDrafts } from "./viewDraft";

function Page() {
  const route = useCrmRoute();
  return route.page === "object" || route.page === "list" ? <CollectionPage route={route as Extract<CrmRoute, { page: "object" | "list" }>} /> : <p>Elsewhere: {route.page}</p>;
}
const cell = (r: number, c: number) => document.querySelector<HTMLElement>(`.kct-body [data-r="${r}"][data-c="${c}"]`)!;
const names = () => screen.getAllByRole("rowheader").map((c) => within(c).getByRole("link").textContent);
const press = (el: HTMLElement) => { fireEvent.pointerDown(el, { button: 0, pointerType: "mouse", pointerId: 1 }); fireEvent.pointerUp(window, { pointerId: 1 }); fireEvent.click(el); };
const key = (k: string, more = {}) => fireEvent.keyDown(document.activeElement!, { key: k, ...more });
async function show(t: TestCrm, slug: string, more: Omit<Partial<CrmView>, "config"> & { config: Partial<BoardConfig> }): Promise<Id> {
  go({ page: "object", slug }, { replace: true });
  render(<t.Wrapper><OverlaysProvider idle={false}><Page /></OverlaysProvider></t.Wrapper>);
  const v = await t.backend.saveView({ objectId: t.object(slug).id, listId: null, name: "Mine", kind: "table", personal: false, position: 0.5, ...more, config: { columns: [{ col: { attr: "$name" } }], filter: null, sorts: [], groupBy: null, ...more.config } as ViewConfig });
  await act(async () => { await t.engine().reloadModel(); });
  act(() => go({ page: "object", slug, view: v.id }, { replace: true }));
  await screen.findByRole("button", { name: "Options for Mine" });
  return v.id;
}
const stageNow = async (t: TestCrm) => (await t.backend.boot(t.workspaceId)).attributes.find((a) => a.id === t.attr("deals", "stage").id)!.config.options!;
beforeEach(() => { resetDrafts(); rememberCopy(null); localStorage.clear(); });
afterEach(() => { go({ page: "home" }, { replace: true }); });

describe("the keyboard in a table", () => {
  it("follows the button that opens a record beside, and the box that ticks a row", async () => {
    const t = makeTestCrm();
    await show(t, "people", { config: {} });
    await waitFor(() => expect(names().length).toBeGreaterThan(3));
    press(cell(0, 0));
    fireEvent.click(within(cell(2, 0)).getByRole("button", { name: /beside/i }));
    await waitFor(() => expect(cell(2, 0)).toHaveAttribute("tabindex", "0"));
    fireEvent.click(within(document.querySelector<HTMLElement>(".kct-body")!).getAllByRole("checkbox")[1]);
    await waitFor(() => expect(cell(1, 0)).toHaveAttribute("tabindex", "0"));
  });

  it("clears one cell without a fuss, and brings it back", async () => {
    const t = makeTestCrm(), title = t.attr("people", "job_title");
    await show(t, "people", { config: { columns: [{ col: { attr: "$name" } }, { col: { attr: title.id } }] } });
    await waitFor(() => expect(names().length).toBeGreaterThan(3));
    const r = names().findIndex((_, i) => !!cell(i, 1).textContent), was = cell(r, 1).textContent;
    press(cell(r, 1)); key("Backspace");
    await waitFor(() => expect(cell(r, 1).textContent).toBe(""));
    expect(screen.queryByText(/Cleared/)).toBeNull();
    key("z", { metaKey: true });
    await waitFor(() => expect(cell(r, 1).textContent).toBe(was));
  });

  it("goes on to fill in a row that's just been named, with Tab", async () => {
    const t = makeTestCrm(), title = t.attr("people", "job_title");
    await show(t, "people", { config: { columns: [{ col: { attr: "$name" } }, { col: { attr: title.id } }] } });
    await waitFor(() => expect(names().length).toBeGreaterThan(3));
    const g = screen.getByRole("grid");
    act(() => { g.scrollTop = 1e6; fireEvent.scroll(g); });
    fireEvent.click(document.querySelector<HTMLElement>(".kct-newbtn")!);
    const input = await screen.findByRole("textbox", { name: "Person name" });
    act(() => input.focus());
    fireEvent.change(input, { target: { value: "Ada Newton" } });
    fireEvent.keyDown(input, { key: "Tab" });
    await waitFor(() => expect(document.activeElement).toHaveAttribute("data-c", "1"));
    expect(cell(Number((document.activeElement as HTMLElement).dataset.r), 0).textContent).toContain("Ada Newton");
  });
});

describe("groups in a table", () => {
  it("folds them all, moves one, hides one and brings it back", async () => {
    const t = makeTestCrm(), stage = t.attr("deals", "stage");
    await show(t, "deals", { config: { groupBy: { attr: stage.id } } });
    const heads = () => [...document.querySelectorAll<HTMLElement>(".kct-gmore")].map((b) => b.getAttribute("aria-label")!.replace("Options for ", ""));
    await waitFor(() => expect(heads().length).toBeGreaterThan(1));
    const pick = async (group: string, item: string) => { fireEvent.click(screen.getByRole("button", { name: `Options for ${group}` })); fireEvent.click(await screen.findByRole("menuitem", { name: item })); };
    await pick(heads()[0], "Fold every group");
    await waitFor(() => expect(document.querySelectorAll('.kct-body [role="rowheader"] a')).toHaveLength(0));
    const [a, b] = heads();
    await pick(a, "Move down");
    await waitFor(() => expect(heads().slice(0, 2)).toEqual([b, a]));
    await pick(b, "Hide this group");
    await waitFor(() => expect(heads()).not.toContain(b));
    fireEvent.click(screen.getByRole("button", { name: /^Grouped by/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Show 1 hidden" }));
    await waitFor(() => expect(heads()[0]).toBe(b));
  });
});

describe("views", () => {
  it("keeps the order of the columns when a view is copied", async () => {
    const t = makeTestCrm(), stage = t.attr("deals", "stage"), order = stage.config.options!.map((o) => o.id).reverse();
    await show(t, "deals", { kind: "board", config: { groupBy: { attr: stage.id }, groupOrder: order } });
    fireEvent.click(screen.getByRole("button", { name: "Options for Mine" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Duplicate" }));
    await screen.findByRole("button", { name: /Options for Mine copy/ });
    const made = (await t.backend.boot(t.workspaceId)).views.find((v) => /Mine copy/.test(v.name))!;
    expect((made.config as BoardConfig).groupOrder).toEqual(order);
    const keys = [...document.querySelectorAll<HTMLElement>("[data-colkey]")].map((c) => c.dataset.colkey).filter((k) => order.includes(k!));
    expect(keys).toEqual(order.filter((k) => keys.includes(k)));
  });
});

describe("a board's columns", () => {
  it("renames a stage from its heading, for everyone", async () => {
    const t = makeTestCrm(), stage = t.attr("deals", "stage"), o = stage.config.options![0];
    await show(t, "deals", { kind: "board", config: { groupBy: { attr: stage.id } } });
    fireEvent.click(await screen.findByRole("button", { name: `${o.title} column` }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Name, colour and target" }));
    const box = await screen.findByRole("dialog", { name: `Edit ${o.title}` });
    fireEvent.change(within(box).getByRole("textbox", { name: "Name" }), { target: { value: "Fresh" } });
    fireEvent.click(within(box).getByRole("button", { name: "Save" }));
    await screen.findByRole("button", { name: "Fresh column" });
    expect((await stageNow(t)).find((x) => x.id === o.id)).toMatchObject({ title: "Fresh" });
  });

  it("adds a stage, and won't have two with the same name", async () => {
    const t = makeTestCrm(), stage = t.attr("deals", "stage"), n = stage.config.options!.length;
    await show(t, "deals", { kind: "board", config: { groupBy: { attr: stage.id } } });
    fireEvent.click(await screen.findByRole("button", { name: "Add stage" }));
    const box = await screen.findByRole("dialog", { name: "New stage" }), name = within(box).getByRole("textbox", { name: "Name" });
    fireEvent.change(name, { target: { value: stage.config.options![0].title.toUpperCase() } });
    expect(within(box).getByRole("alert")).toHaveTextContent("already one with that name");
    fireEvent.change(name, { target: { value: "On hold" } });
    fireEvent.click(within(box).getByRole("button", { name: "Add stage" }));
    await screen.findByRole("button", { name: "On hold column" });
    expect(await stageNow(t)).toHaveLength(n + 1);
  });

  it("lets a card be dragged by a link on it", async () => {
    const t = makeTestCrm(), stage = t.attr("deals", "stage");
    await show(t, "deals", { kind: "board", config: { groupBy: { attr: stage.id } } });
    await waitFor(() => expect(document.querySelector("[data-card] a")).toBeTruthy());
    expect(fireEvent.dragStart(document.querySelector("[data-card] a")!)).toBe(false);
  });

  it("gives each new option its own id", () => {
    expect(optionId("In review", [])).toBe("in_review");
    expect(optionId("In review", ["in_review", "in_review_2"])).toBe("in_review_3");
    expect(optionId("Café 100%", [])).toBe("cafe_100");
    expect(optionId("保留", [])).toBe("option");
  });
});
