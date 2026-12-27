/* A list with nothing in it yet, and what adding to one starts with: somebody you have already, before a second copy of them. */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CrmView, ViewConfig } from "../../../../supabase/functions/_shared/crm/types";
import type { CrmRoute } from "../../contracts";
import { makeTestCrm, type TestCrm } from "../../data/testkit";
import { go, useCrmRoute } from "../../router";
import { OverlaysProvider, useOverlays } from "../../shell/overlays";
import { CollectionPage } from "./CollectionPage";
import { resetDrafts } from "./viewDraft";

let overlays: ReturnType<typeof useOverlays>;
function Page() {
  const route = useCrmRoute();
  overlays = useOverlays();
  return route.page === "object" || route.page === "list" ? <CollectionPage route={route as Extract<CrmRoute, { page: "object" | "list" }>} /> : null;
}
const slow = { timeout: 5000 };
/** a new list of these, on a table or on a board by its own stage */
async function list(t: TestCrm, slug: string, kind: "table" | "board", more: Partial<ViewConfig> = {}) {
  const made = await t.backend.saveList({ objectId: t.object(slug).id, name: "Welcome" });
  const [step] = await t.backend.saveAttribute({ listId: made.id, title: "Step", type: "status", config: { options: [{ id: "first", title: "First", color: "blue" }, { id: "second", title: "Second", color: "green" }] } });
  const v = await t.backend.saveView({ listId: made.id, objectId: null, name: "Mine", kind, personal: false, position: 0.5, config: { columns: [{ col: { attr: "$name" } }], filter: null, sorts: [], groupBy: kind === "board" ? { attr: step.id } : null, ...more } as ViewConfig } as Partial<CrmView>);
  go({ page: "list", id: made.id, view: v.id }, { replace: true });
  render(<t.Wrapper><OverlaysProvider idle={false}><Page /></OverlaysProvider></t.Wrapper>);
  await act(async () => { await t.engine().reloadModel(); });
  await screen.findByRole("button", { name: "Options for Mine" });
  return { made, saveRecords: vi.spyOn(t.backend, "saveRecords"), inList: async () => (await t.backend.entries(made.id)).map((r) => r.recordId) };
}
/** finds one in the picker by its name, and takes it */
const choose = async (name: string) => {
  fireEvent.change(await screen.findByRole("combobox", {}, slow), { target: { value: name } });
  expect(await screen.findByRole("option", { name: new RegExp(`^Create company “${name}”`) }, slow)).toBeInTheDocument();      // …and making a new one is in the same place
  fireEvent.click(await screen.findByRole("option", { name: new RegExp(`^(?!Create).*${name}`) }, slow));
};
const anyCompany = (t: TestCrm) => [...t.backend.space.records.values()].find((r) => r.objectId === t.object("companies").id && r.name.length > 6)!;
beforeEach(() => { resetDrafts(); localStorage.clear(); });
afterEach(() => { go({ page: "home" }, { replace: true }); });

describe("adding to a list", () => {
  it.each(["board", "table"] as const)("starts with finding one you have, on an empty %s", async (kind) => {
    const t = makeTestCrm(), one = anyCompany(t), { saveRecords, inList } = await list(t, "companies", kind);
    fireEvent.click(screen.getAllByRole("button", { name: "Add a company" })[0]);
    await choose(one.name);
    await waitFor(async () => expect(await inList()).toEqual([one.id]));
    expect(saveRecords).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog", { name: "New company" })).toBeNull();
  });
  it("does so under the button when the board has no place for one, and says it went in", async () => {
    const t = makeTestCrm(), one = anyCompany(t), { inList } = await list(t, "companies", "board", { collapsedGroups: ["first", "second"] });
    fireEvent.click(screen.getAllByRole("button", { name: "Add a company" })[0]);
    await choose(one.name);
    expect(await screen.findByText(`${one.name} added to Welcome`)).toBeInTheDocument();
    expect(await inList()).toEqual([one.id]);
  });
  it.each([["on the board", "board", {}], ["in the table", "table", {}], ["under the button", "board", { collapsedGroups: ["first", "second"] }]] as const)("says when it's there already, %s, and puts it in again only when that's asked", async (_, kind, more) => {
    const t = makeTestCrm(), one = anyCompany(t), { made, inList } = await list(t, "companies", kind, more as Partial<ViewConfig>);
    await act(async () => { await t.engine().act.saveEntries(made.id, [{ recordId: one.id }]); });
    fireEvent.click(screen.getAllByRole("button", { name: "Add a company" })[0]);
    await choose(one.name);
    expect(await screen.findByText(`${one.name} is in Welcome already.`)).toBeInTheDocument();
    expect(await inList()).toEqual([one.id]);
    fireEvent.click(screen.getByRole("button", { name: "Add it again" }));
    await waitFor(async () => expect(await inList()).toEqual([one.id, one.id]));
  });
  it("puts the one you have in the list from the form too, and makes no second one", async () => {
    const t = makeTestCrm(), one = anyCompany(t), { made, saveRecords, inList } = await list(t, "companies", "table");
    act(() => overlays.createRecord({ listId: made.id }));
    const form = await screen.findByRole("dialog", { name: "New company" }, slow);
    fireEvent.change(within(form).getAllByRole("textbox")[0], { target: { value: one.name } });
    fireEvent.click(await within(form).findByRole("button", { name: `Add ${one.name} to Welcome` }, slow));
    expect(await screen.findByText(`${one.name} added to Welcome`)).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "New company" })).toBeNull());
    expect(await inList()).toEqual([one.id]);
    expect(saveRecords).not.toHaveBeenCalled();
    // it's there already now: said, and not put in twice
    act(() => overlays.createRecord({ listId: made.id }));
    const again = await screen.findByRole("dialog", { name: "New company" }, slow);
    fireEvent.change(within(again).getAllByRole("textbox")[0], { target: { value: one.name } });
    fireEvent.click(await within(again).findByRole("button", { name: `Add ${one.name} to Welcome` }, slow));
    expect(await within(again).findByText(`${one.name} is in Welcome already.`)).toBeInTheDocument();
    expect(await inList()).toEqual([one.id]);
  });
  it("offers that only where there's a list to add to", async () => {
    const t = makeTestCrm(), one = anyCompany(t);
    await list(t, "companies", "table");
    act(() => overlays.createRecord({ objectId: t.object("companies").id }));
    const form = await screen.findByRole("dialog", { name: "New company" }, slow);
    fireEvent.change(within(form).getAllByRole("textbox")[0], { target: { value: one.name } });
    expect(await within(form).findByText(one.name, {}, slow)).toBeInTheDocument();
    expect(within(form).queryByRole("button", { name: /^Add .* to / })).toBeNull();
  });
});

it.each([["people", "Nobody is in Welcome yet"], ["companies", "No companies in Welcome yet"]])("an empty list of %s reads as a sentence", async (slug, said) => {
  await list(makeTestCrm(), slug, "table");
  expect(await screen.findByText(said)).toBeInTheDocument();
});
