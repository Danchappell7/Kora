/* ⌘Z in a table and on a board: it takes back the change that was made last, whether or not the server has answered yet. */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CrmView, Id, ViewConfig } from "../../../../supabase/functions/_shared/crm/types";
import type { CrmRoute } from "../../contracts";
import { CrmError } from "../../data/backend";
import { makeTestCrm, type TestCrm } from "../../data/testkit";
import { clearUndo } from "../../../lib/undoStack";
import { go, useCrmRoute } from "../../router";
import { OverlaysProvider } from "../../shell/overlays";
import { CollectionPage } from "./CollectionPage";
import { resetDrafts } from "./viewDraft";

function Page() {
  const route = useCrmRoute();
  return route.page === "object" || route.page === "list" ? <CollectionPage route={route as Extract<CrmRoute, { page: "object" | "list" }>} /> : <p>Elsewhere: {route.page}</p>;
}
const settle = async (t: TestCrm) => { await act(async () => { await t.flush(); }); };
const press = (el: HTMLElement) => { fireEvent.pointerDown(el, { button: 0, pointerType: "mouse", pointerId: 1 }); fireEvent.pointerUp(window, { pointerId: 1 }); fireEvent.click(el); };
const undo = () => { fireEvent.keyDown(document.activeElement!, { key: "z", metaKey: true }); };
async function start(t: TestCrm, slug: string, view: Partial<CrmView> & { config: ViewConfig }) {
  go({ page: "object", slug }, { replace: true });
  render(<t.Wrapper><OverlaysProvider idle={false}><Page /></OverlaysProvider></t.Wrapper>);
  const v = await t.backend.saveView({ objectId: t.object(slug).id, listId: null, name: "Mine", kind: "table", personal: false, position: 0.5, ...view });
  await act(async () => { await t.engine().reloadModel(); });
  act(() => go({ page: "object", slug, view: v.id }, { replace: true }));
}
const config = (more: Partial<ViewConfig>): ViewConfig => ({ columns: [{ col: { attr: "$name" } }], filter: null, sorts: [], groupBy: null, ...more });

beforeEach(() => { resetDrafts(); clearUndo(); localStorage.clear(); });
afterEach(() => { go({ page: "home" }, { replace: true }); });

describe("⌘Z before a save has come back", () => {
  it("in a table, brings back the cell that was cleared last, and then the one before it", async () => {
    const t = makeTestCrm(), title = t.attr("people", "job_title");
    await start(t, "people", { config: config({ columns: [{ col: { attr: "$name" } }, { col: { attr: title.id } }] }) });
    const cell = (r: number) => document.querySelector<HTMLElement>(`.kct-body [data-r="${r}"][data-c="1"]`)!;
    await waitFor(() => expect(cell(5)?.textContent).toBeTruthy());
    const text = (r: number) => cell(r).textContent, was = [text(2), text(3)];
    const saved = async () => { const all = await t.backend.records(t.object("people").id); return was.map((w) => all.filter((r) => r.values[title.id] === w).length); }, had = await saved();
    expect(was.every(Boolean)).toBe(true);
    press(cell(2));
    fireEvent.keyDown(document.activeElement!, { key: "Delete" });
    await settle(t);
    expect(text(2)).not.toBe(was[0]);
    const gate = t.backend.hold("saveRecords");
    press(cell(3));
    fireEvent.keyDown(document.activeElement!, { key: "Delete" });
    await waitFor(() => expect(text(3)).not.toBe(was[1]));
    undo();
    await waitFor(() => expect(text(3)).toBe(was[1]));
    expect(text(2)).not.toBe(was[0]);
    undo();
    await waitFor(() => expect(text(2)).toBe(was[0]));
    gate.release();
    await settle(t);
    expect([text(2), text(3)]).toEqual(was);
    expect(await saved()).toEqual(had);
  });

  const board = async (t: TestCrm) => {
    const stage = t.attr("deals", "stage"), stages = stage.config.options!.filter((o) => !o.archived).map((o) => o.id);
    await start(t, "deals", { kind: "board", config: config({ groupBy: { attr: stage.id } }) });
    const inFirst = () => [...document.querySelectorAll<HTMLElement>(`[data-colkey="${stages[0]}"] [data-card]`)];
    await waitFor(() => expect(inFirst().length).toBeGreaterThan(1));
    const [a, b] = inFirst().map((el) => el.dataset.card!);
    const at = (id: Id) => document.querySelector<HTMLElement>(`[data-card="${id}"]`)?.closest<HTMLElement>("[data-colkey]")?.dataset.colkey;
    /** Shift and →, and Shift let go: saved half a second later, or at once by the next key */
    const move = (id: Id) => { act(() => document.querySelector<HTMLElement>(`[data-card="${id}"]`)!.focus()); const on = document.activeElement!; fireEvent.keyDown(on, { key: "Shift", shiftKey: true }); fireEvent.keyDown(on, { key: "ArrowRight", shiftKey: true }); fireEvent.keyUp(document.activeElement ?? window, { key: "Shift" }); act(() => { window.dispatchEvent(new Event("blur")); }); };
    const stored = async () => (await t.backend.recordsById([a!, b!])).map((r) => r.values[stage.id]);
    return { stage, stages, a: a!, b: b!, at, move, stored };
  };
  it("on a board, puts back the card that was moved last, and then the one before it", async () => {
    const t = makeTestCrm(), { stages, a, b, at, move, stored } = await board(t);
    move(a);
    await waitFor(() => expect(at(a)).toBe(stages[1]));
    await settle(t);
    const gate = t.backend.hold("saveRecords");
    move(b);
    await waitFor(() => expect(at(b)).toBe(stages[1]));
    undo();
    await waitFor(() => expect(at(b)).toBe(stages[0]));
    expect(at(a)).toBe(stages[1]);
    undo();
    await waitFor(() => expect(at(a)).toBe(stages[0]));
    gate.release();
    await settle(t);
    expect([at(a), at(b)]).toEqual([stages[0], stages[0]]);
    expect(await stored()).toEqual([stages[0], stages[0]]);
  });
  it("on a board, a move that couldn't be saved isn't what ⌘Z takes back: the one before it is", async () => {
    const t = makeTestCrm(), { stages, a, b, at, move, stored } = await board(t);
    move(a);
    await settle(t);
    t.backend.failNext("saveRecords", new CrmError("CRM_INVALID", "Not today."));
    move(b);
    await settle(t);
    await waitFor(() => expect(at(b)).toBe(stages[0]));
    expect(at(a)).toBe(stages[1]);
    act(() => document.querySelector<HTMLElement>(`[data-card="${b}"]`)!.focus());
    undo();
    await waitFor(() => expect(at(a)).toBe(stages[0]));
    await settle(t);
    expect(await stored()).toEqual([stages[0], stages[0]]);
  });
  it("on a board, leaves a card where a teammate has moved it since, and says so", async () => {
    const t = makeTestCrm(), { stage, stages, a, at, move, stored } = await board(t);
    move(a);
    await waitFor(() => expect(at(a)).toBe(stages[1]));
    await settle(t);
    await act(async () => { await t.backend.saveRecords(t.object("deals").id, [{ id: a, values: { [stage.id]: stages[3]! } }]); });
    await waitFor(() => expect(at(a)).toBe(stages[3]));
    act(() => document.querySelector<HTMLElement>(`[data-card="${a}"]`)!.focus());
    undo();
    expect(await screen.findByText(/has changed since, so it was left alone\./)).toBeInTheDocument();
    await settle(t);
    expect(at(a)).toBe(stages[3]);
    expect((await stored())[0]).toBe(stages[3]);
  });
  it("on a board, Undo for several cards at once leaves the one a teammate has moved on since", async () => {
    const t = makeTestCrm(), { stage, stages, a, b, at, stored } = await board(t);
    for (const id of [a, b]) { act(() => document.querySelector<HTMLElement>(`[data-card="${id}"]`)!.focus()); fireEvent.keyDown(document.activeElement!, { key: "x" }); }
    fireEvent.keyDown(document.activeElement!, { key: "ArrowRight", shiftKey: true });
    act(() => { window.dispatchEvent(new Event("blur")); });
    await settle(t);
    expect(await stored()).toEqual([stages[1], stages[1]]);
    await act(async () => { await t.backend.saveRecords(t.object("deals").id, [{ id: a, values: { [stage.id]: stages[3]! } }]); });
    await waitFor(() => expect(at(a)).toBe(stages[3]));
    fireEvent.click(await screen.findByRole("button", { name: /^Undo/ }));
    await waitFor(() => expect(at(b)).toBe(stages[0]));
    await settle(t);
    expect(at(a)).toBe(stages[3]);
    expect(await stored()).toEqual([stages[3], stages[0]]);
  });
});
