/* A view that two people change at once: what one saved isn't lost when the other saves. */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CrmView, ViewColumn, ViewConfig } from "../../../../supabase/functions/_shared/crm/types";
import type { CrmRoute } from "../../contracts";
import { makeTestCrm, type TestCrm } from "../../data/testkit";
import { go, useCrmRoute } from "../../router";
import { OverlaysProvider } from "../../shell/overlays";
import { CollectionPage } from "./CollectionPage";
import type { BoardConfig } from "./boardModel";
import { onTop, resetDrafts } from "./viewDraft";

const col = (attr: string, more: Partial<ViewColumn> = {}): ViewColumn => ({ col: { attr }, ...more });
const cfg = (more: Partial<BoardConfig> = {}): BoardConfig => ({ columns: [col("$name"), col("a"), col("b")], filter: null, sorts: [], groupBy: null, ...more });
const sort = (attr: string) => ({ col: { attr }, dir: "asc" as const });
const names = (c: BoardConfig) => c.columns.map((x) => x.col.attr).join(" ");

describe("your changes, on top of what's saved now", () => {
  it("keep what somebody else saved that you didn't touch", () => {
    const was = cfg({ sorts: [sort("a")] });
    expect(onTop(was, { ...was, groupBy: { attr: "b" } }, { ...was, sorts: [sort("a"), sort("b")] })).toEqual({ config: { ...was, sorts: [sort("a"), sort("b")], groupBy: { attr: "b" } }, both: [] });
    // what was taken away stays away, whoever took it
    const more = cfg({ sorts: [sort("a")], timeInStage: true });
    expect(onTop(more, { ...more, sorts: [] }, { ...more, timeInStage: undefined }).config).toMatchObject({ sorts: [], timeInStage: undefined });
  });
  it("win where you've both changed the same thing, and that's said", () => {
    const was = cfg({ sorts: [sort("a")] });
    expect(onTop(was, { ...was, sorts: [sort("b")], groupBy: { attr: "a" } }, { ...was, sorts: [], groupBy: { attr: "b" } })).toMatchObject({ config: { sorts: [sort("b")], groupBy: { attr: "a" } }, both: ["the sort", "the grouping"] });
    expect(onTop(was, { ...was, sorts: [] }, { ...was, sorts: [] }).both).toEqual([]);
  });
  it("go column by column: yours wider, theirs added and taken out, in the order of whoever moved them", () => {
    const was = cfg(), mine = { ...was, columns: [col("$name"), col("a", { width: 300 }), col("b"), col("mine")] }, theirs = { ...was, columns: [col("$name"), col("theirs"), col("a", { label: "Who" })] };
    const both = onTop(was, mine, theirs).config;
    expect(names(both)).toBe("$name theirs a mine");
    expect(both.columns[2]).toEqual(col("a", { width: 300, label: "Who" }));
    expect(names(onTop(was, { ...was, columns: [col("$name"), col("b"), col("a")] }, { ...was, columns: [col("$name"), col("a"), col("new"), col("b")] }).config)).toBe("$name b a new");
    // no commas is an answer, not the same as nothing said
    expect(onTop(was, { ...was, columns: [col("$name"), col("a", { format: { commas: false } as never }), col("b")] }, { ...was, columns: [col("$name"), col("a", { width: 90 }), col("b")] }).config.columns[1]).toEqual(col("a", { format: { commas: false } as never, width: 90 }));
  });
  it("leave a grouping whole: another one brings its own folded and hidden groups", () => {
    const was = cfg({ groupBy: { attr: "a" }, hiddenGroups: ["x"] });
    expect(onTop(was, { ...was, groupBy: { attr: "b" }, hiddenGroups: undefined }, { ...was, hiddenGroups: ["x", "y"] }).config).toMatchObject({ groupBy: { attr: "b" }, hiddenGroups: undefined });
    expect(onTop(was, { ...was, collapsedGroups: ["z"] }, { ...was, groupBy: { attr: "b" }, hiddenGroups: undefined }).config).toMatchObject({ groupBy: { attr: "b" }, hiddenGroups: undefined, collapsedGroups: undefined });
  });
});

/* ---- on the page ---- */
function Page() {
  const route = useCrmRoute();
  return route.page === "object" || route.page === "list" ? <CollectionPage route={route as Extract<CrmRoute, { page: "object" | "list" }>} /> : null;
}
/** a view for everyone, sorted one way, open in front of me */
async function open(t: TestCrm) {
  const a = t.attr("companies", "foundation_date"), b = t.attr("companies", "owner"), config = { columns: [col("$name")], filter: null, sorts: [sort(a.id)], groupBy: null } as ViewConfig;
  go({ page: "object", slug: "companies" }, { replace: true });
  render(<t.Wrapper><OverlaysProvider idle={false}><Page /></OverlaysProvider></t.Wrapper>);
  const v = await t.backend.saveView({ objectId: t.object("companies").id, listId: null, name: "Mine", kind: "table", personal: false, position: 0.5, config } as Partial<CrmView>);
  await act(async () => { await t.engine().reloadModel(); });
  act(() => go({ page: "object", slug: "companies", view: v.id }, { replace: true }));
  await screen.findByRole("button", { name: "Options for Mine" });
  await waitFor(() => expect(screen.getAllByRole("rowheader").length).toBeGreaterThan(5));
  const saved = async () => (await t.backend.boot(v.workspaceId)).views.find((x) => x.id === v.id)!.config as BoardConfig;
  /** a teammate saves it */
  const theirs = (p: Partial<BoardConfig>) => t.backend.saveView({ id: v.id, config: { ...config, ...p } });
  const mine = async () => {                                                      // my own change: a sort on the name, from its heading
    fireEvent.click(screen.getAllByRole("columnheader")[0].querySelector("button")!);
    fireEvent.click(await screen.findByRole("menuitemcheckbox", { name: "A to Z" }));
    await screen.findByRole("group", { name: "Unsaved changes to this view" });
  };
  return { v, a, b, saved, theirs, mine };
}
beforeEach(() => { resetDrafts(); localStorage.clear(); });
afterEach(() => { go({ page: "home" }, { replace: true }); });

describe("saving a view for everyone", () => {
  it("keeps what a teammate saved a moment earlier, though this page hasn't heard of it yet", async () => {
    const t = makeTestCrm(), { b, saved, theirs, mine } = await open(t), reload = vi.spyOn(t.engine(), "reloadModel");
    await mine();
    await theirs({ groupBy: { attr: b.id } });
    expect(reload).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Save for everyone" }));
    expect(await screen.findByText("View saved for everyone.")).toBeInTheDocument();
    expect(await saved()).toMatchObject({ groupBy: { attr: b.id }, sorts: [{ col: { attr: "$name" }, dir: "asc" }] });
    await waitFor(() => expect(screen.queryByRole("group", { name: "Unsaved changes to this view" })).toBeNull());
  });
  it("shows it with yours as soon as it's heard, and says when it was the same thing you'd changed", async () => {
    const t = makeTestCrm(), { a, b, saved, theirs, mine } = await open(t);
    await mine();
    await theirs({ sorts: [sort(a.id), sort(b.id)], columns: [col("$name"), col(b.id)] });
    await act(async () => { await t.engine().reloadModel(); });
    expect(await screen.findByRole("columnheader", { name: new RegExp(`^${b.title}`) })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Save for everyone" }));
    expect(await screen.findByText("View saved for everyone. A teammate had changed the sort too, and yours was kept.")).toBeInTheDocument();
    const now = await saved();
    expect(now.sorts).toEqual([{ col: { attr: "$name" }, dir: "asc" }]);
    expect(names(now)).toBe(`$name ${b.id}`);
  });
});
