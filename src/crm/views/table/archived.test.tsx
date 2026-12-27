/* Archiving an attribute takes it out of every table and board; the views keep what they said about it, so restoring it brings that back. */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Attribute, CrmView, ViewConfig } from "../../../../supabase/functions/_shared/crm/types";
import type { CrmRoute } from "../../contracts";
import { makeTestCrm, type TestCrm } from "../../data/testkit";
import { go, useCrmRoute } from "../../router";
import { OverlaysProvider } from "../../shell/overlays";
import { CollectionPage } from "./CollectionPage";
import { resetDrafts } from "./viewDraft";

function Page() {
  const route = useCrmRoute();
  return route.page === "object" || route.page === "list" ? <CollectionPage route={route as Extract<CrmRoute, { page: "object" | "list" }>} /> : <p>Elsewhere: {route.page}</p>;
}
const settle = async (t: TestCrm) => { await act(async () => { await t.flush(); }); };
async function start(t: TestCrm, slug: string, view: Partial<CrmView> & { config: ViewConfig }): Promise<CrmView> {
  go({ page: "object", slug }, { replace: true });
  render(<t.Wrapper><OverlaysProvider idle={false}><Page /></OverlaysProvider></t.Wrapper>);
  const v = await t.backend.saveView({ objectId: t.object(slug).id, listId: null, name: "Mine", kind: "table", personal: false, position: 0.5, ...view });
  await act(async () => { await t.engine().reloadModel(); });
  act(() => go({ page: "object", slug, view: v.id }, { replace: true }));
  return v;
}
const archive = async (t: TestCrm, a: Attribute, archived: boolean) => { await act(async () => { await t.engine().act.model((b) => b.saveAttribute({ id: a.id, archived })); }); await settle(t); };
const heads = () => [...document.querySelectorAll<HTMLElement>('[role="columnheader"]')].map((h) => h.textContent ?? "");
const stored = async (t: TestCrm, id: string) => (await t.backend.boot(t.engine().crm().workspaceId)).views.find((v) => v.id === id)!.config;

beforeEach(() => { resetDrafts(); localStorage.clear(); });
afterEach(() => { go({ page: "home" }, { replace: true }); });

describe("an archived attribute", () => {
  it("goes from a table's columns, filter, sort and groups, and all of it comes back when it's restored", async () => {
    const t = makeTestCrm(), cats = t.attr("companies", "categories"), revenue = t.attr("companies", "estimated_arr"), size = t.attr("companies", "employee_range");
    const some = cats.config.options!.find((o) => !o.archived)!, all = (await t.backend.records(t.object("companies").id)).length;
    const config: ViewConfig = {
      columns: [{ col: { attr: "$name" } }, { col: { attr: cats.id }, width: 210 }, { col: { attr: size.id } }, { col: { attr: revenue.id } }],
      filter: { join: "and", items: [{ col: { attr: cats.id }, op: "any_of", value: [some.id] }] }, sorts: [{ col: { attr: cats.id }, dir: "asc" }], groupBy: { attr: cats.id },
    };
    const v = await start(t, "companies", { config });
    await waitFor(() => expect(heads().some((h) => h.includes(cats.title))).toBe(true));
    const chips = () => within(screen.getByRole("group", { name: "Filters" }));
    expect(chips().getByRole("button", { name: new RegExp(`^${cats.title}`) })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: `Grouped by ${cats.title.toLowerCase()}` })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: `Sorted by ${cats.title}` })).toBeInTheDocument();

    await archive(t, cats, true);
    await waitFor(() => expect(heads().some((h) => h.includes(cats.title))).toBe(false));
    expect(heads().some((h) => h.includes(size.title))).toBe(true);
    expect(chips().queryByRole("button", { name: new RegExp(cats.title) })).toBeNull();
    expect([screen.getByRole("button", { name: "Sort" }), screen.getByRole("button", { name: "Group" }), chips().getByRole("button", { name: "Filter" })].every(Boolean)).toBe(true);
    expect(document.querySelector("[data-group]")).toBeNull();
    // every company is in it again, not the ones the filter let through
    await waitFor(() => expect(screen.getByRole("grid").getAttribute("aria-rowcount")).toBe(String(all + 3)));   // (with the headings, the line that adds one, and the sums)

    // a column moved and the view saved: what it said about the archived one is still there
    fireEvent.click(screen.getByRole("button", { name: "Columns" }));
    fireEvent.click(await screen.findByRole("button", { name: `Move ${revenue.title} up` }));
    fireEvent.click(await screen.findByRole("button", { name: "Save for everyone" }));
    await settle(t);
    const now = await stored(t, v.id);
    expect(now.columns.map((x) => x.col.attr)).toEqual(["$name", cats.id, revenue.id, size.id]);
    expect([now.columns[1].width, now.filter, now.sorts, now.groupBy]).toEqual([210, config.filter, config.sorts, config.groupBy]);

    await archive(t, cats, false);
    await waitFor(() => expect(heads().some((h) => h.includes(cats.title))).toBe(true));
    expect(screen.getByRole("button", { name: `Grouped by ${cats.title.toLowerCase()}` })).toBeInTheDocument();
    expect(chips().getByRole("button", { name: new RegExp(`^${cats.title}`) })).toBeInTheDocument();
  });

  it("goes from a board: the cards, the sum above each column, and the sort that kept them from being dragged", async () => {
    const t = makeTestCrm(), stage = t.attr("deals", "stage"), value = t.attr("deals", "value");
    await start(t, "deals", { kind: "board", config: { columns: [{ col: { attr: "$name" } }, { col: { attr: value.id } }], filter: null, sorts: [], groupBy: { attr: stage.id }, boardLabels: true, boardCalc: { col: { attr: value.id }, calc: "sum" } } as ViewConfig });
    await waitFor(() => expect(document.querySelectorAll("[data-card]").length).toBeGreaterThan(2));
    expect(document.querySelector("[data-colkey]")!.textContent).toMatch(/£/);
    await archive(t, value, true);
    await waitFor(() => expect(document.querySelector("[data-colkey]")!.textContent).not.toMatch(/£/));
    expect([...document.querySelectorAll("[data-card]")].some((k) => k.textContent!.includes(value.title))).toBe(false);
    // the board's own attribute: it asks what the columns should be
    await archive(t, stage, true);
    expect(await screen.findByText(/What should the columns be/)).toBeInTheDocument();
    await archive(t, stage, false);
    await waitFor(() => expect(document.querySelectorAll("[data-card]").length).toBeGreaterThan(2));
  });
});

describe("a column of links", () => {
  it("to what you can't open isn't drawn, and the view's filter still gives you everyone's rows; to what's switched off it goes as an archived one does", async () => {
    const t = makeTestCrm({ role: "member" }), link = t.attr("companies", "associated_deals"), size = t.attr("companies", "employee_range"), value = t.attr("deals", "value"), deals = () => t.backend.space.objects.get(t.object("deals").id)!;
    const every = await t.backend.records(t.object("companies").id), linked = every.filter((r) => (r.values[link.id] as string[] | undefined)?.length).length;
    expect(linked).toBeGreaterThan(0); expect(linked).toBeLessThan(every.length);
    await start(t, "companies", { config: { columns: [{ col: { attr: "$name" } }, { col: { attr: link.id } }, { col: { via: [link.id], attr: value.id } }, { col: { attr: size.id } }], filter: { join: "and", items: [{ col: { attr: link.id }, op: "not_empty" }] }, sorts: [], groupBy: null } });
    const has = (words: string) => heads().some((h) => h.includes(words)), rows = () => Number(screen.getByRole("grid").getAttribute("aria-rowcount")) - 3;
    const model = async () => { await act(async () => { await t.engine().reloadModel(); }); await settle(t); };
    await waitFor(() => expect(has(link.title)).toBe(true)); await waitFor(() => expect(rows()).toBe(linked));
    deals().access = { workspace: 0, members: {} }; await model();
    await waitFor(() => expect(has(link.title)).toBe(false)); expect(has(size.title)).toBe(true); expect(rows()).toBe(linked);
    fireEvent.click(screen.getByRole("button", { name: "Columns" }));
    expect(await screen.findByRole("button", { name: `Hide ${size.title}` })).toBeInTheDocument(); expect(screen.queryByRole("button", { name: new RegExp(`(Hide|Show) ${link.title}`) })).toBeNull();
    deals().access = { workspace: 2, members: {} }; deals().enabled = false; await model();
    await waitFor(() => expect(rows()).toBe(every.length)); expect(has(link.title)).toBe(false);
    deals().enabled = true; await model();
    await waitFor(() => expect(has(link.title)).toBe(true)); expect(rows()).toBe(linked);
  });
});
