/* Moving a card by keyboard: seen where it's going at once, saved once, where it stops. A column it only passed through never hears of it. */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Attribute, CrmView, Id, Row, ViewConfig } from "../../../../supabase/functions/_shared/crm/types";
import type { CrmRoute } from "../../contracts";
import { makeTestCrm, type TestCrm } from "../../data/testkit";
import { clearUndo } from "../../../lib/undoStack";
import { go, useCrmRoute } from "../../router";
import { OverlaysProvider } from "../../shell/overlays";
import { withCarried, type BoardColumn } from "./boardModel";
import { CollectionPage } from "./CollectionPage";
import { resetDrafts } from "./viewDraft";

function Page() {
  const route = useCrmRoute();
  return route.page === "object" || route.page === "list" ? <CollectionPage route={route as Extract<CrmRoute, { page: "object" | "list" }>} /> : <p>Elsewhere: {route.page}</p>;
}
const card = (id: Id) => document.querySelector<HTMLElement>(`[data-card="${id}"]`)!;
const columnOf = (id: Id) => card(id)?.closest<HTMLElement>("[data-colkey]")?.dataset.colkey;
const inColumn = (key: string) => [...document.querySelectorAll<HTMLElement>(`[data-colkey="${key}"] [data-card]`)];
const settle = async (t: TestCrm) => { await act(async () => { await t.flush(); }); };
/** Shift and an arrow, as fingers do it: Shift is let go between presses */
const shift = (key: string) => { const on = document.activeElement!; fireEvent.keyDown(on, { key: "Shift", shiftKey: true }); fireEvent.keyDown(on, { key, shiftKey: true }); fireEvent.keyUp(document.activeElement ?? window, { key: "Shift" }); };

/** a board of deals by stage, with the keyboard on the first card of its first stage */
async function start(t: TestCrm) {
  const stage = t.attr("deals", "stage"), stages = stage.config.options!.filter((o) => !o.archived).map((o) => o.id);
  go({ page: "object", slug: "deals" }, { replace: true });
  render(<t.Wrapper><OverlaysProvider idle={false}><Page /></OverlaysProvider></t.Wrapper>);
  const v = await t.backend.saveView({ objectId: t.object("deals").id, listId: null, name: "Mine", kind: "board", personal: false, position: 0.5, config: { columns: [{ col: { attr: "$name" } }], filter: null, sorts: [], groupBy: { attr: stage.id } } as ViewConfig } as Partial<CrmView>);
  await act(async () => { await t.engine().reloadModel(); });
  act(() => go({ page: "object", slug: "deals", view: v.id }, { replace: true }));
  const first = await waitFor(() => { const el = inColumn(stages[0])[0]; expect(el).toBeTruthy(); return el; });
  act(() => first.focus());
  return { stage, stages, id: first.dataset.card!, save: vi.spyOn(t.backend, "saveRecords") };
}
const stageOf = async (t: TestCrm, id: Id, stage: Attribute) => (await t.backend.recordsById([id]))[0].values[stage.id];
/** what the record's history says about its stage, oldest first */
const moves = async (t: TestCrm, id: Id, stage: Attribute, before: number) => (await t.backend.changes({ recordId: id, attributeId: stage.id })).slice().sort((a, b) => a.id - b.id).slice(before).map((c) => [c.old, c.new]);
const past = async (t: TestCrm, id: Id, stage: Attribute) => (await t.backend.changes({ recordId: id, attributeId: stage.id })).length;

beforeEach(() => { resetDrafts(); clearUndo(); localStorage.clear(); });
afterEach(() => { go({ page: "home" }, { replace: true }); });

describe("a card carried through several stages", () => {
  it("is saved once, from the first to the last, after Shift is let go", async () => {
    const t = makeTestCrm(), { stage, stages, id, save } = await start(t), had = await past(t, id, stage);
    for (const to of stages.slice(1, 4)) { shift("ArrowRight"); await waitFor(() => expect(columnOf(id)).toBe(to)); expect(card(id)).toHaveFocus(); }
    expect(save).not.toHaveBeenCalled();
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1), { timeout: 3000 });
    await settle(t);
    expect(columnOf(id)).toBe(stages[3]);
    expect(await moves(t, id, stage, had)).toEqual([[stages[0], stages[3]]]);
    expect(card(id)).toHaveFocus();
  });

  it("waits while Shift is held, and a pause ends it", async () => {
    const t = makeTestCrm(), { stages, id, save } = await start(t);
    fireEvent.keyDown(document.activeElement!, { key: "ArrowRight", shiftKey: true });
    await waitFor(() => expect(columnOf(id)).toBe(stages[1]));
    await act(async () => { await new Promise((r) => setTimeout(r, 1200)); });
    expect(save).not.toHaveBeenCalled();
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1), { timeout: 3000 });
  });

  const ends: [string, (id: Id) => void][] = [
    ["moving on to another card", () => { fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" }); }],
    ["the search box", () => { screen.getByRole("textbox", { name: "Find in this view" }).focus(); }],
    ["pressing somewhere", () => { fireEvent.pointerDown(document.body, { button: 0, pointerId: 1, pointerType: "mouse" }); }],
    ["leaving the page", () => { go({ page: "home" }); }],
    ["closing the tab", () => { window.dispatchEvent(new Event("pagehide")); }],
    ["another window", () => { window.dispatchEvent(new Event("blur")); }],
  ];
  it.each(ends)("is saved at once by %s", async (_, end) => {
    const t = makeTestCrm(), { stage, stages, id, save } = await start(t), had = await past(t, id, stage);
    shift("ArrowRight"); shift("ArrowRight");
    await waitFor(() => expect(columnOf(id)).toBe(stages[2]));
    expect(save).not.toHaveBeenCalled();
    act(() => end(id));
    expect(save).toHaveBeenCalledTimes(1);
    await settle(t);
    expect(await moves(t, id, stage, had)).toEqual([[stages[0], stages[2]]]);
  });

  it("goes on moving the keyboard from where the card was left", async () => {
    const t = makeTestCrm(), { stages, id } = await start(t);
    shift("ArrowRight");
    await waitFor(() => expect(columnOf(id)).toBe(stages[1]));
    const next = inColumn(stages[1])[inColumn(stages[1]).indexOf(card(id)) + 1];
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    await waitFor(() => expect(card(next.dataset.card!)).toHaveFocus());
    await settle(t);
    expect(columnOf(id)).toBe(stages[1]);
  });

  it.each([["Escape", { key: "Escape" }], ["⌘Z", { key: "z", metaKey: true }]])("goes back with %s, and nothing was ever saved", async (_, press) => {
    const t = makeTestCrm(), { stages, id, save } = await start(t);
    shift("ArrowRight"); shift("ArrowRight");
    await waitFor(() => expect(columnOf(id)).toBe(stages[2]));
    fireEvent.keyDown(document.activeElement!, press);
    await waitFor(() => expect(columnOf(id)).toBe(stages[0]));
    expect(card(id)).toHaveFocus();
    await act(async () => { await new Promise((r) => setTimeout(r, 1100)); });
    expect(save).not.toHaveBeenCalled();
  });

  it("carried back to where it began is no change at all", async () => {
    const t = makeTestCrm(), { stages, id, save } = await start(t);
    shift("ArrowRight"); shift("ArrowLeft");
    await waitFor(() => expect(columnOf(id)).toBe(stages[0]));
    act(() => { window.dispatchEvent(new Event("blur")); });
    await settle(t);
    expect(save).not.toHaveBeenCalled();
  });

  it("is taken back to the first stage by one ⌘Z once it's saved", async () => {
    const t = makeTestCrm(), { stage, stages, id } = await start(t);
    shift("ArrowRight"); shift("ArrowRight"); shift("ArrowRight");
    act(() => { window.dispatchEvent(new Event("blur")); });
    await settle(t);
    expect(await stageOf(t, id, stage)).toBe(stages[3]);
    fireEvent.keyDown(document.activeElement!, { key: "z", metaKey: true });
    await settle(t);
    expect(await stageOf(t, id, stage)).toBe(stages[0]);
  });

  it("says where it is on the way, and where it went at the end", async () => {
    const t = makeTestCrm(), { stage, stages, id } = await start(t), title = (k: string) => stage.config.options!.find((o) => o.id === k)!.title;
    shift("ArrowRight");
    expect(await screen.findByText(new RegExp(`^\\d+ of \\d+ in ${title(stages[1])}$`))).toHaveAttribute("role", "status");
    act(() => { window.dispatchEvent(new Event("blur")); });
    await settle(t);
    expect(screen.getByText(`Moved ${(await t.backend.recordsById([id]))[0].name} to ${title(stages[1])}`)).toHaveAttribute("role", "status");
  });
});

describe("withCarried", () => {
  const row = (id: string): Row => ({ record: { id, name: id, values: {} } as never, entry: null });
  const col = (key: string, ids: string[], more: Partial<BoardColumn> = {}): BoardColumn => ({ key, option: null, title: key, rows: ids.map(row), collapsed: false, hidden: false, ...more });
  const cols = [col("a", ["1", "2", "3"]), col("b", ["4"], { collapsed: true }), col("c", [])], all = cols.flatMap((k) => k.rows), rank = (r: Row) => Number(r.record.id);
  const say = (ks: BoardColumn[]) => ks.map((k) => k.rows.map((r) => r.record.id).join(""));
  it("puts a card at a place, or where the rows' own order has it", () => {
    expect(say(withCarried(cols, [all[1]], "b", 0, rank))).toEqual(["13", "24", ""]);
    expect(say(withCarried(cols, [all[1]], "b", 9, rank))).toEqual(["13", "42", ""]);
    expect(say(withCarried(cols, [all[1]], "b", null, rank))).toEqual(["13", "24", ""]);
    expect(say(withCarried(cols, [all[0], all[3]], "c", 0, rank))).toEqual(["23", "", "14"]);
  });
  it("opens a folded column while a card is passing through, and leaves the rest as they are", () => {
    const out = withCarried(cols, [all[1]], "b", 0, rank);
    expect(out[1].collapsed).toBe(false);
    expect(out[2]).toBe(cols[2]);
    expect(withCarried(cols, [], "b", 0, rank)).toBe(cols);
    expect(withCarried(cols, [all[1]], "gone", 0, rank)).toBe(cols);
  });
});

describe("a card held by a finger", () => {
  /** (the tests' own browser has no pointer events, so what a finger says is written on by hand) */
  const finger = (type: string, on: EventTarget) => act(() => { on.dispatchEvent(Object.assign(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: 40, clientY: 40 }), { pointerId: 7, pointerType: "touch" })); });
  /** a touch belongs to what it began on: take that out of the page and the browser calls the whole drag off */
  const lift = async (el: HTMLElement) => {
    finger("pointerdown", el);
    await waitFor(() => expect(document.querySelector(".kct-ghost")).toBeTruthy(), { timeout: 2000 });
  };
  const scrollAway = () => { const b = document.querySelector<HTMLElement>(".kct-board")!; act(() => { b.scrollLeft = 3000; fireEvent.scroll(b); }); };

  it("stays in the page while the board scrolls on under it, though its column is out of sight", async () => {
    const t = makeTestCrm(), { stages, id } = await start(t), other = inColumn(stages[1])[0];
    act(() => other.focus());                              // (the keyboard is somewhere else: that alone kept a column)
    const held = card(id);
    await lift(held); scrollAway();
    await waitFor(() => expect(document.querySelector<HTMLElement>(".kct-board")!.scrollLeft).toBe(3000));
    await act(async () => { await new Promise((r) => setTimeout(r, 60)); });
    expect(held.isConnected).toBe(true);
    finger("pointerup", window);
    await waitFor(() => expect(document.querySelector(".kct-ghost")).toBeNull());
  });

  it("stays in the page in a list's own order too, where the others close up over it", async () => {
    const t = makeTestCrm(), boot = await t.backend.boot(t.workspaceId), stage = boot.attributes.find((a) => a.listId && a.type === "status")!, list = boot.lists.find((l) => l.id === stage.listId)!;
    const v = await t.backend.saveView({ objectId: null, listId: list.id, name: "Mine", kind: "board", personal: false, position: 0.5, config: { columns: [{ col: { attr: "$name" } }], filter: null, sorts: [], groupBy: { attr: stage.id } } as ViewConfig } as Partial<CrmView>);
    go({ page: "list", id: list.id, view: v.id }, { replace: true });
    render(<t.Wrapper><OverlaysProvider idle={false}><Page /></OverlaysProvider></t.Wrapper>);
    const held = await waitFor(() => { const el = document.querySelector<HTMLElement>("[data-card]"); expect(el).toBeTruthy(); return el!; });
    const col = held.closest<HTMLElement>("[data-colkey]")!, before = col.querySelectorAll("[data-card]").length;
    await lift(held);
    expect(held.isConnected).toBe(true);
    expect(held.closest("li")).toHaveAttribute("data-unseen");
    expect(col.querySelectorAll("li:not([data-unseen]) [data-card]")).toHaveLength(before - 1);
    scrollAway();
    await act(async () => { await new Promise((r) => setTimeout(r, 60)); });
    expect(held.isConnected).toBe(true);
    finger("pointercancel", window);
    await waitFor(() => expect(col.isConnected && held.closest("li")!.hasAttribute("data-unseen")).toBe(false));
  });
});
