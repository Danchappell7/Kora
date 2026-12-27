/* A rule that needs more before a change can be saved: a small form asks for exactly that, and the change and the details go together. */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Attribute, CrmView, FilterGroup, Id, Rule, ViewConfig } from "../../../../supabase/functions/_shared/crm/types";
import type { CrmRoute } from "../../contracts";
import { makeTestCrm, type TestCrm } from "../../data/testkit";
import { clearUndo } from "../../../lib/undoStack";
import { go, useCrmRoute } from "../../router";
import { OverlaysProvider } from "../../shell/overlays";
import { RecordPage } from "../record/RecordPage";
import { CollectionPage } from "./CollectionPage";
import { completed, needed, unanswered } from "./missing";
import { resetDrafts } from "./viewDraft";

function Page() {
  const route = useCrmRoute();
  return route.page === "object" || route.page === "list" ? <CollectionPage route={route as Extract<CrmRoute, { page: "object" | "list" }>} /> : route.page === "record" ? <RecordPage route={route} /> : <p>Elsewhere: {route.page}</p>;
}
const settle = async (t: TestCrm) => { await act(async () => { await t.flush(); }); };
const card = (id: Id) => document.querySelector<HTMLElement>(`[data-card="${id}"]`)!;
const columnOf = (id: Id) => card(id)?.closest<HTMLElement>("[data-colkey]")?.dataset.colkey;
const names = () => screen.getAllByRole("rowheader").map((c) => within(c).getByRole("link").textContent);
const cell = (r: number, c: number) => document.querySelector<HTMLElement>(`.kct-body [data-r="${r}"][data-c="${c}"]`)!;

/** Deals with a "Lost reason", and the rule that a lost one says why */
async function why(t: TestCrm) {
  const deals = t.object("deals").id, stage = t.attr("deals", "stage");
  const [reason] = await t.backend.saveAttribute({ objectId: deals, title: "Lost reason", type: "select", config: { options: [{ id: "price", title: "Price", color: "slate" }, { id: "timing", title: "Timing", color: "slate" }, { id: "other", title: "Other", color: "slate" }] } } as unknown as Partial<Attribute>);
  const when = (value: string, attr = stage.id): FilterGroup => ({ join: "and", items: [{ col: { attr }, op: "any_of", value: [value] }] });
  await t.backend.saveRule({ objectId: deals, name: "Say why it was lost", enabled: true, when: when("lost"), attributeId: reason.id, must: "filled", values: [] });
  return { deals, stage, reason, when };
}
async function show(t: TestCrm, view: Partial<CrmView> & { config: ViewConfig }) {
  go({ page: "object", slug: "deals" }, { replace: true });
  render(<t.Wrapper><OverlaysProvider idle={false}><Page /></OverlaysProvider></t.Wrapper>);
  const v = await t.backend.saveView({ objectId: t.object("deals").id, listId: null, name: "Mine", kind: "table", personal: false, position: 0.5, ...view });
  await act(async () => { await t.engine().reloadModel(); });
  act(() => go({ page: "object", slug: "deals", view: v.id }, { replace: true }));
  await screen.findByRole("button", { name: "Options for Mine" });
}
const config = (more: Partial<ViewConfig>): ViewConfig => ({ columns: [{ col: { attr: "$name" } }], filter: null, sorts: [], groupBy: null, ...more });
/** pick an option in the form's own field */
async function choose(dialog: HTMLElement, field: RegExp, option: string) {
  fireEvent.click(within(dialog).getByRole("button", { name: field }));
  fireEvent.click(await screen.findByRole("option", { name: new RegExp(option) }));
}
const record = async (t: TestCrm, id: Id) => (await t.backend.recordsById([id]))[0];

beforeEach(() => { resetDrafts(); clearUndo(); localStorage.clear(); });
afterEach(() => { go({ page: "home" }, { replace: true }); });

describe("what a change still needs", () => {
  const set = async (extra: Partial<Rule>[] = []) => {
    const t = makeTestCrm(), w = await why(t);
    for (const r of extra) await t.backend.saveRule({ objectId: w.deals, name: "", enabled: true, when: null, must: "filled", values: [], attributeId: w.reason.id, ...r });
    render(<t.Wrapper><p /></t.Wrapper>); await act(async () => { await t.engine().reloadModel(); });
    const crm = t.engine().crm(), all = await t.backend.records(w.deals), row = (s: string, more = {}) => { const r = all.find((x) => x.values[w.stage.id] === s)!; return { record: { ...r, values: { ...r.values, ...more } }, entry: null }; };
    return { t, ...w, crm, ctx: crm.evalCtx(), row };
  };

  it("is nothing when the rule is kept, or isn't about this", async () => {
    const { crm, ctx, row, stage, reason } = await set();
    expect(needed([{ row: row("lead"), values: { [stage.id]: "in-progress" } }], crm, ctx)).toEqual([]);
    expect(needed([{ row: row("lead", { [reason.id]: "price" }), values: { [stage.id]: "lost" } }], crm, ctx)).toEqual([]);
    // it was lost before there was a rule, and this is about something else
    expect(needed([{ row: row("lost"), values: { [crm.attrsOf({ objectId: row("lost").record.objectId }).find((a) => a.slug === "value")!.id]: 5 } }], crm, ctx)).toEqual([]);
  });

  it("is the detail itself, for the ones without it, and goes with the change", async () => {
    const { crm, ctx, row, stage, reason } = await set();
    const a = row("lead"), b = row("in-progress", { [reason.id]: "price" }), changes = [a, b].map((r) => ({ row: r, values: { [stage.id]: "lost" } }));
    const needs = needed(changes, crm, ctx);
    expect(needs).toMatchObject([{ attr: { title: "Lost reason" }, must: "filled", why: ["Say why it was lost"], ids: [a.record.id] }]);
    expect(unanswered(needs, {})).toHaveLength(1);
    expect(unanswered(needs, { [reason.id]: "timing" })).toHaveLength(0);
    expect(completed(changes, needs, { [reason.id]: "timing" })).toEqual([{ id: a.record.id, values: { [stage.id]: "lost", [reason.id]: "timing" } }, { id: b.record.id, values: { [stage.id]: "lost" } }]);
  });

  it("grows when an answer sets off another rule, and keeps to what every rule allows", async () => {
    const { t, crm, ctx, row, stage, reason } = await set(), owner = t.attr("deals", "owner"), extra = (r: Partial<Rule>): Rule => ({ id: "x", workspaceId: "w", objectId: reason.objectId!, name: "", enabled: true, when: null, attributeId: reason.id, must: "filled", values: [], ...r });
    const changes = [{ row: row("lead", { [owner.id]: null }), values: { [stage.id]: "lost" } }];
    const chain = { attr: crm.attr, rules: [...crm.rules, extra({ name: "Who says so", when: { join: "and", items: [{ col: { attr: reason.id }, op: "any_of", value: ["other"] }] }, attributeId: owner.id })] };
    expect(needed(changes, chain, ctx, { [reason.id]: "price" }).map((n) => n.attr.slug)).toEqual(["lost_reason"]);
    expect(needed(changes, chain, ctx, { [reason.id]: "other" }).map((n) => n.attr.slug)).toEqual(["lost_reason", "owner"]);
    const narrow = { attr: crm.attr, rules: [...crm.rules, extra({ must: "one_of", values: ["price", "timing"] })] };
    expect(needed(changes, narrow, ctx)).toMatchObject([{ options: ["price", "timing"] }]);
    expect(unanswered(needed(changes, narrow, ctx), { [reason.id]: "other" })).toHaveLength(1);
  });

  it("is left to the database where no form can help: the rule is about the very thing that's being changed", async () => {
    const { crm, ctx, row, stage, reason } = await set(), rule: Rule = { id: "x", workspaceId: "w", objectId: reason.objectId!, name: "", enabled: true, when: null, attributeId: stage.id, must: "one_of", values: ["lead", "in-progress"] };
    expect(needed([{ row: row("lead"), values: { [stage.id]: "lost" } }], { attr: crm.attr, rules: [...crm.rules, rule] }, ctx)).toEqual([]);
  });

  it("can be that something is cleared", async () => {
    const { t, crm, ctx, row, stage, reason } = await set(), value = t.attr("deals", "value"), rule: Rule = { id: "x", workspaceId: "w", objectId: reason.objectId!, name: "Lost is worth nothing", enabled: true, when: { join: "and", items: [{ col: { attr: stage.id }, op: "any_of", value: ["lost"] }] }, attributeId: value.id, must: "empty", values: [] };
    const changes = [{ row: row("lead", { [value.id]: 500 }), values: { [stage.id]: "lost" } }], needs = needed(changes, { attr: crm.attr, rules: [rule] }, ctx);
    expect(unanswered(needs, {})).toHaveLength(0);
    expect(completed(changes, needs, {})[0].values).toEqual({ [stage.id]: "lost", [value.id]: null });
  });
});

describe("a deal moved to Lost, and no reason yet", () => {
  it("on the board: the card waits there while the form asks, and both are saved together, once, with one Undo", async () => {
    const t = makeTestCrm(), { stage, reason } = await why(t);
    await show(t, { kind: "board", config: config({ groupBy: { attr: stage.id } }) });
    const first = await waitFor(() => { const el = document.querySelector<HTMLElement>('[data-colkey="lead"] [data-card]'); expect(el).toBeTruthy(); return el!; }), id = first.dataset.card!, name = (await record(t, id)).name;
    act(() => first.focus());
    const save = vi.spyOn(t.backend, "saveRecords");
    for (let i = 0; i < 3; i++) fireEvent.keyDown(document.activeElement!, { key: "ArrowRight", shiftKey: true });
    await waitFor(() => expect(columnOf(id)).toBe("lost"));
    act(() => { window.dispatchEvent(new Event("blur")); });
    const form = await screen.findByRole("dialog", { name: `Move ${name} to Lost` });
    expect(columnOf(id)).toBe("lost");
    expect(save).not.toHaveBeenCalled();
    expect(within(form).getByText("Say why it was lost")).toBeInTheDocument();
    fireEvent.click(within(form).getByRole("button", { name: /^Save/ }));
    expect(await within(form).findByRole("alert")).toHaveTextContent("Fill this in first.");
    await choose(form, /Lost reason/, "Price");
    fireEvent.click(within(form).getByRole("button", { name: /^Save/ }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: /Move/ })).toBeNull());
    expect(save).toHaveBeenCalledTimes(1);
    expect((await record(t, id)).values).toMatchObject({ [stage.id]: "lost", [reason.id]: "price" });
    expect(columnOf(id)).toBe("lost");
    await waitFor(() => expect(card(id)).toHaveFocus());
    fireEvent.keyDown(document.activeElement!, { key: "z", metaKey: true });
    await settle(t);
    const back = (await record(t, id)).values;
    expect([back[stage.id], back[reason.id] ?? null]).toEqual(["lead", null]);
  });

  it("on the board: goes back when they think better of it, and the keyboard with it", async () => {
    const t = makeTestCrm(), { stage } = await why(t);
    await show(t, { kind: "board", config: config({ groupBy: { attr: stage.id } }) });
    const first = await waitFor(() => { const el = document.querySelector<HTMLElement>('[data-colkey="lead"] [data-card]'); expect(el).toBeTruthy(); return el!; }), id = first.dataset.card!;
    act(() => first.focus());
    const save = vi.spyOn(t.backend, "saveRecords");
    for (let i = 0; i < 3; i++) fireEvent.keyDown(document.activeElement!, { key: "ArrowRight", shiftKey: true });
    act(() => { window.dispatchEvent(new Event("blur")); });
    const form = await screen.findByRole("dialog", { name: /^Move/ });
    fireEvent.click(within(form).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(columnOf(id)).toBe("lead"));
    await waitFor(() => expect(card(id)).toHaveFocus());
    expect(save).not.toHaveBeenCalled();
    expect((await record(t, id)).values[stage.id]).toBe("lead");
  });

  const table = async (t: TestCrm, stage: Attribute) => {
    await show(t, { config: config({ columns: [{ col: { attr: "$name" } }, { col: { attr: stage.id } }], filter: { join: "and", items: [{ col: { attr: stage.id }, op: "any_of", value: ["lead"] }] } }) });
    await waitFor(() => expect(names().length).toBeGreaterThan(2));
  };
  it("in the table, from the cell", async () => {
    const t = makeTestCrm(), { stage, reason } = await why(t);
    await table(t, stage);
    const name = names()[0]!, id = (await t.backend.records(t.object("deals").id)).find((r) => r.name === name)!.id;
    act(() => cell(0, 1).focus());
    fireEvent.keyDown(cell(0, 1), { key: "Enter" });
    fireEvent.click(await screen.findByRole("option", { name: /Lost/ }));
    const form = await screen.findByRole("dialog", { name: `Move ${name} to Lost` });
    await choose(form, /Lost reason/, "Timing");
    fireEvent.keyDown(within(form).getByRole("button", { name: /Lost reason/ }), { key: "Enter", metaKey: true });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: /Move/ })).toBeNull());
    expect((await record(t, id)).values).toMatchObject({ [stage.id]: "lost", [reason.id]: "timing" });
  });

  it("in a change to several: asked once, for all of them", async () => {
    const t = makeTestCrm(), { stage, reason } = await why(t);
    await table(t, stage);
    const two = names().slice(0, 2), all = await t.backend.records(t.object("deals").id), ids = two.map((n) => all.find((r) => r.name === n)!.id);
    const boxes = within(document.querySelector<HTMLElement>(".kct-body")!).getAllByRole("checkbox");
    fireEvent.click(boxes[0]); fireEvent.click(boxes[1]);
    fireEvent.click(within(await screen.findByRole("toolbar", { name: "2 selected" })).getByRole("button", { name: "Edit" }));
    fireEvent.click(await screen.findByRole("option", { name: /^Stage/ }));
    const edit = await screen.findByRole("dialog", { name: /Edit 2 deals/ });
    await choose(edit, /Stage/, "Lost");
    fireEvent.click(within(edit).getByRole("button", { name: "Change on 2" }));
    const form = await screen.findByRole("dialog", { name: "Change 2 deals" });
    expect(within(form).getByText(/For both/)).toBeInTheDocument();
    await choose(form, /Lost reason/, "Price");
    const save = vi.spyOn(t.backend, "saveRecords");
    fireEvent.click(within(form).getByRole("button", { name: /^Save/ }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(save).toHaveBeenCalledTimes(1);
    for (const id of ids) expect((await record(t, id)).values).toMatchObject({ [stage.id]: "lost", [reason.id]: "price" });
  });

  it("one that's new in that column gets the whole form, with the column filled in", async () => {
    const t = makeTestCrm(), { stage } = await why(t);
    await show(t, { kind: "board", config: config({ groupBy: { attr: stage.id } }) });
    const save = vi.spyOn(t.backend, "saveRecords"), lost = await waitFor(() => { const el = document.querySelector<HTMLElement>('[data-colkey="lost"]'); expect(el).toBeTruthy(); return el!; });
    fireEvent.click(within(lost).getAllByRole("button", { name: /New deal/ })[0]);
    const input = await screen.findByRole("textbox", { name: "Deal name" });
    fireEvent.change(input, { target: { value: "Never to be" } }); fireEvent.keyDown(input, { key: "Enter" });
    const form = await screen.findByRole("dialog", { name: "New deal" });
    expect(within(form).getByDisplayValue("Never to be")).toBeInTheDocument();
    expect(within(form).getByRole("button", { name: /^Stage: Lost/ })).toBeInTheDocument();
    expect(save).not.toHaveBeenCalled();
  });

  it("on its own page, from the stage control", async () => {
    const t = makeTestCrm(), { stage, reason, deals } = await why(t), deal = (await t.backend.records(deals)).find((r) => r.values[stage.id] === "lead")!;
    go({ page: "record", slug: "deals", id: deal.id }, { replace: true });
    render(<t.Wrapper><OverlaysProvider idle={false}><Page /></OverlaysProvider></t.Wrapper>);
    await act(async () => { await t.engine().reloadModel(); });
    fireEvent.click((await screen.findAllByRole("button", { name: /^Edit Stage/ }))[0]);
    fireEvent.click(await screen.findByRole("option", { name: /Lost/ }));
    const form = await screen.findByRole("dialog", { name: `Move ${deal.name} to Lost` });
    await choose(form, /Lost reason/, "Price");
    fireEvent.click(within(form).getByRole("button", { name: /^Save/ }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: /Move/ })).toBeNull());
    expect((await record(t, deal.id)).values).toMatchObject({ [stage.id]: "lost", [reason.id]: "price" });
  });

  it("keeps the form and what's in it when the save is refused", async () => {
    const t = makeTestCrm(), { stage } = await why(t), { CrmError } = await import("../../data/backend");
    await table(t, stage);
    act(() => cell(0, 1).focus());
    fireEvent.keyDown(cell(0, 1), { key: "Enter" });
    fireEvent.click(await screen.findByRole("option", { name: /Lost/ }));
    const form = await screen.findByRole("dialog", { name: /^Move/ });
    await choose(form, /Lost reason/, "Timing");
    t.backend.failNext("saveRecords", new CrmError("CRM_INVALID", "Not today."));
    fireEvent.click(within(form).getByRole("button", { name: /^Save/ }));
    expect(await screen.findByText("Not today.")).toBeInTheDocument();
    expect(within(form).getByRole("button", { name: /Lost reason: Timing/ })).toBeInTheDocument();
    fireEvent.click(within(form).getByRole("button", { name: /^Save/ }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: /Move/ })).toBeNull());
  });
});
