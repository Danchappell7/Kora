import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { LIST_TEMPLATES } from "../../../../supabase/functions/_shared/crm/listTemplates";
import { CrmError } from "../../data/backend";
import { makeTestCrm, type TestCrm } from "../../data/testkit";
import { AddToList } from "./AddToList";
import { copyForm } from "./makeList";
import { CreateList } from "./CreateList";
import { DuplicateList } from "./ListSettings";

let crm: TestCrm;
const onClose = vi.fn();
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
beforeEach(() => { crm = makeTestCrm(); onClose.mockClear(); });
afterEach(() => { window.history.replaceState({}, "", "/"); });

describe("a new list", () => {
  const open = async () => { render(<crm.Wrapper><CreateList onClose={onClose} /></crm.Wrapper>); await screen.findByRole("button", { name: /Start from scratch/ }); };

  it.each(LIST_TEMPLATES.map((t) => [t.name, t] as const))("%s comes with its details, stages and views", async (_n, t) => {
    await open();
    fireEvent.click(screen.getByRole("button", { name: `${t.name}: ${t.blurb}` }));
    press("Create list");
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const boot = await crm.backend.boot(crm.workspaceId);
    const list = boot.lists.find((l) => l.name === t.name && window.location.pathname.includes(l.id))!;
    expect(list, "it opens").toBeTruthy();
    const attrs = boot.attributes.filter((a) => a.listId === list.id), ids = new Set(attrs.map((a) => a.id));
    expect(attrs.map((a) => a.slug)).toEqual(expect.arrayContaining(t.attributes.map((a) => a.slug)));
    const views = boot.views.filter((v) => v.listId === list.id);
    expect(views.map((v) => v.name)).toEqual(t.views.map((v) => v.name));
    const board = views.find((v) => v.kind === "board")!;
    expect(ids.has(board.config.groupBy!.attr)).toBe(true);
  });

  it("asks for a name before anything is made, and keeps what's typed when saving fails", async () => {
    await open();
    press(/Start from scratch/);
    press("Create list");
    expect(await screen.findByText("Give the list a name.")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Autumn launch" } });
    crm.backend.failNext("saveList", new CrmError("OFFLINE", "You're offline. Try again when you're back."));
    press("Create list");
    expect(await screen.findByText(/You're offline/)).toBeTruthy();
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Autumn launch");
    expect(onClose).not.toHaveBeenCalled();
    press("Create list");
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });
});

describe("a copy of a list", () => {
  it("can take its entries along, each with what was filled in", async () => {
    const b = crm.backend, boot = await b.boot(crm.workspaceId), list = boot.lists.find((l) => l.name === "New business")!;
    const was = await b.entries(list.id), stage = boot.attributes.find((a) => a.listId === list.id && a.type === "status")!;
    render(<crm.Wrapper><DuplicateList list={list} onClose={onClose} /></crm.Wrapper>);
    fireEvent.click(await screen.findByRole("checkbox", { name: /Put the same/ }));
    press("Duplicate");
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const now = await b.boot(crm.workspaceId), copy = now.lists.find((l) => l.name === "New business copy")!, there = now.attributes.find((a) => a.listId === copy.id && a.slug === stage.slug)!;
    const by = (xs: typeof was, id: string) => Object.fromEntries(xs.map((e) => [e.recordId, e.values[id] ?? null]));
    expect(by(await b.entries(copy.id), there.id)).toEqual(by(was, stage.id));
  });
});

describe("adding to a list", () => {
  it("adds them once, and says who's there already", async () => {
    const people = crm.object("people"), records = (await crm.backend.records(people.id)).slice(0, 2);
    const list = await crm.backend.saveList({ objectId: people.id, name: "Spring dinner" });
    await crm.backend.saveEntries(list.id, [{ recordId: records[0].id, values: {} }]);
    render(<crm.Wrapper><AddToList recordIds={records.map((r) => r.id)} objectId={people.id} onClose={onClose} /></crm.Wrapper>);
    await act(() => crm.engine().reloadModel());
    fireEvent.click(within(await screen.findByRole("listbox")).getByText("Spring dinner"));
    // one of the two is in: it says so, and only the other goes in
    expect(await screen.findByText(/1 of these is already in Spring dinner/)).toBeTruthy();
    press("Add");
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const entries = await crm.backend.entries(list.id);
    expect(entries.map((e) => e.recordId).sort()).toEqual(records.map((r) => r.id).sort());
  });
  it("asks what the list says to ask, in its order, with the rest one click away", async () => {
    const b = await crm.backend.boot(crm.workspaceId), list = b.lists.find((l) => l.name === "New business")!;
    const mine = b.attributes.filter((a) => a.listId === list.id && !a.archived && !a.required && !["formula", "interaction", "strength"].includes(a.type));
    const [one, two, ...more] = [...mine].reverse();
    await crm.backend.saveList({ id: list.id, form: { attrs: [{ id: one!.id }, { id: two!.id, hidden: true }] } });
    const taken = new Set((await crm.backend.entries(list.id)).map((e) => e.recordId)), free = (await crm.backend.records(list.objectId)).find((r) => !taken.has(r.id))!;
    render(<crm.Wrapper><AddToList recordIds={[free.id]} objectId={list.objectId} onClose={onClose} /></crm.Wrapper>);
    await act(() => crm.engine().reloadModel());
    fireEvent.click(within(await screen.findByRole("listbox")).getByText("New business"));
    const label = (t: string) => screen.queryAllByText(t, { selector: "label, legend, span, .kcx-label" }).length > 0;
    await waitFor(() => expect(label(one!.title)).toBe(true));
    expect(label(two!.title)).toBe(false);
    if (more.length) { expect(label(more[0]!.title)).toBe(false); press(/^Show \d+ more detail/); expect(label(more[0]!.title)).toBe(true); }
  });
  it("goes at the first Escape while nothing is filled in, and adds with Enter alone", async () => {
    const list = (await crm.backend.boot(crm.workspaceId)).lists.find((l) => l.name === "New business")!, taken = new Set((await crm.backend.entries(list.id)).map((e) => e.recordId));
    const free = (await crm.backend.records(list.objectId)).find((r) => !taken.has(r.id))!;
    render(<crm.Wrapper><AddToList recordIds={[free.id]} objectId={list.objectId} onClose={onClose} /></crm.Wrapper>);
    fireEvent.click(within(await screen.findByRole("listbox")).getByText("New business"));
    const form = await waitFor(() => { const f = document.querySelector<HTMLElement>("form.kcx-start"); expect(f).toBeTruthy(); return f!; });
    await waitFor(() => expect((screen.getByRole("button", { name: "Add" }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.keyDown(form, { key: "Escape" });
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    fireEvent.keyDown(form, { key: "Enter" });
    await waitFor(async () => expect((await crm.backend.entries(list.id)).some((e) => e.recordId === free.id)).toBe(true));
  });
  it("a copy asks for the same things", async () => {
    const b = crm.backend, was = await b.boot(crm.workspaceId), list = was.lists.find((l) => l.name === "New business")!, [one, two] = was.attributes.filter((a) => a.listId === list.id);
    const from = await b.saveList({ id: list.id, form: { attrs: [{ id: two!.id }, { id: one!.id, hidden: true }] } }), copy = await b.duplicateList(list.id, "Copy");
    await copyForm(b, from, copy);
    const now = await b.boot(crm.workspaceId), slug = (id: string) => now.attributes.find((a) => a.id === id && a.listId === copy.id)?.slug;
    expect(now.lists.find((l) => l.id === copy.id)!.form!.attrs.map((x) => [slug(x.id), !!x.hidden])).toEqual([[two!.slug, false], [one!.slug, true]]);
  });
  it("offers to make a list when there's none for this object", async () => {
    const deals = crm.object("deals"), one = (await crm.backend.records(deals.id))[0];
    for (const l of (await crm.backend.boot(crm.workspaceId)).lists.filter((x) => x.objectId === deals.id)) await crm.backend.deleteList(l.id);
    render(<crm.Wrapper><AddToList recordIds={[one.id]} objectId={deals.id} onClose={onClose} /></crm.Wrapper>);
    await act(() => crm.engine().reloadModel());
    expect(await screen.findByText("No lists of deals yet")).toBeTruthy();
    press("New list");
    expect(await screen.findByRole("button", { name: /Start from scratch/ })).toBeTruthy();
  });
});
