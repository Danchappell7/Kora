import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useState } from "react";
import { describeCondition, filterRows, isComplete } from "../../../supabase/functions/_shared/crm/filter";
import type { Condition, FilterGroup, Row, Sort } from "../../../supabase/functions/_shared/crm/types";
import { makeTestCrm, type TestCrm } from "../data/testkit";
import { normalizeValue } from "../../../supabase/functions/_shared/crm/values";
import { sinceAttr } from "../../../supabase/functions/_shared/crm/types";
import { readAmount, readRange } from "./filterParts";
import { FilterChips, FilterEditor, SortEditor } from "./index";

afterEach(cleanup);
const type = (el: Element, value: string) => fireEvent.change(el, { target: { value } });
let now: FilterGroup | null = null;
let sorts: Sort[] = [];
function setup(start: FilterGroup | null, kind: "editor" | "chips" = "editor", slug = "deals"): TestCrm {
  const t = makeTestCrm();
  now = start;
  function Host() {
    const [f, set] = useState(start);
    const src = { objectId: t.object(slug).id }, on = (x: FilterGroup | null) => { now = x; set(x); };
    return kind === "editor" ? <FilterEditor src={src} value={f} onChange={on} matches={12} /> : <FilterChips src={src} value={f} onChange={on} matches={12} />;
  }
  render(<Host />, { wrapper: t.Wrapper });
  return t;
}
const rows = async (t: TestCrm, slug: string): Promise<Row[]> => (await t.backend.records(t.object(slug).id)).map((record) => ({ record, entry: null }));
const choose = async (name: RegExp) => fireEvent.click(await screen.findByRole("option", { name }));

describe("FilterEditor", () => {
  it("builds a stage condition from nothing, and it filters", async () => {
    const t = setup(null);
    fireEvent.click(screen.getByRole("button", { name: "Add condition" }));
    await choose(/^Stage/);
    // the value's own list opens straight away
    await choose(/^Won/);
    expect(now).toEqual({ join: "and", items: [{ col: { attr: t.attr("deals", "stage").id }, op: "any_of", value: ["won"] }] });
    const all = await rows(t, "deals"), hit = filterRows(all, now, t.engine().crm().evalCtx());
    expect(hit.length).toBeGreaterThan(0); expect(hit.length).toBeLessThan(all.length);
    expect(hit.every((r) => r.record.values[t.attr("deals", "stage").id] === "won")).toBe(true);
    expect(screen.getByText("Matches 12")).toBeTruthy();
  });
  it("sends an amount as a number, and flags what isn't one", async () => {
    const t0 = makeTestCrm(), col = { attr: t0.attr("deals", "value").id };
    const t = setup({ join: "and", items: [{ col, op: "gte" }] });
    const f = screen.getByRole("textbox");
    type(f, "£10k"); fireEvent.blur(f);
    expect((now!.items[0] as Condition).value).toBe(10000);
    expect(isComplete(now!.items[0] as Condition, t.engine().crm().evalCtx())).toBe(true);
    type(f, "ten"); fireEvent.blur(f);
    expect(f.getAttribute("aria-invalid")).toBe("true");
    expect((now!.items[0] as Condition).value).toBe(10000);
  });
  it("changes the comparison and keeps what still fits", async () => {
    const id = makeTestCrm().attr("deals", "value").id;
    setup({ join: "and", items: [{ col: { attr: id }, op: "gt", value: 500 }] });
    fireEvent.click(screen.getByRole("button", { name: /How .* compares/ }));
    await choose(/^is between/);
    expect(now!.items[0]).toEqual({ col: { attr: id }, op: "between", value: [500, null] });
    const to = screen.getByLabelText(/ to$/);
    type(to, "900"); fireEvent.blur(to);
    expect((now!.items[0] as Condition).value).toEqual([500, 900]);
    fireEvent.click(screen.getByRole("button", { name: /How .* compares/ }));
    await choose(/^is empty/);
    expect(now!.items[0]).toEqual({ col: { attr: id }, op: "empty" });
    expect(screen.queryByRole("textbox")).toBeNull();
  });
  it("dates: a range that moves with today", async () => {
    const id = makeTestCrm().attr("deals", "close_date").id;
    setup({ join: "and", items: [{ col: { attr: id }, op: "within", range: { unit: "day", n: 30, dir: "last" } }] });
    const n = screen.getByLabelText("How many");
    type(n, "2"); fireEvent.blur(n);
    fireEvent.click(screen.getByRole("button", { name: /^Unit/ })); await choose(/^weeks/);
    fireEvent.click(screen.getByRole("button", { name: /^Direction/ })); await choose(/^the next/);
    expect((now!.items[0] as Condition).range).toEqual({ unit: "week", n: 2, dir: "next" });
    type(n, "0"); fireEvent.blur(n);
    expect(n.getAttribute("aria-invalid")).toBe("true");
  });
  it("dates: the whole range can be typed where its number goes", () => {
    const t = makeTestCrm(), id = t.attr("companies", "foundation_date").id;
    setup({ join: "and", items: [{ col: { attr: id }, op: "within", range: { unit: "day", n: 30, dir: "last" } }] }, "editor", "companies");
    const say = (x: string) => { const f = screen.getByRole("textbox", { name: "How many" }); f.focus(); fireEvent.change(f, { target: { value: x } }); fireEvent.keyDown(f, { key: "Enter" }); return (now!.items[0] as Condition).range; };
    expect(say("14")).toEqual({ unit: "day", n: 14, dir: "last" });
    expect(say("6w")).toEqual({ unit: "week", n: 6, dir: "last" });
    expect(say("next 2 quarters")).toEqual({ unit: "quarter", n: 2, dir: "next" });
    expect(say("soon")).toEqual({ unit: "quarter", n: 2, dir: "next" });
    expect(say("this month")).toEqual({ unit: "month", n: 1, dir: "this" });
    expect(screen.queryByRole("textbox", { name: "How many" })).toBeNull();
    expect((document.activeElement as HTMLElement).getAttribute("aria-label")).toMatch(/^Unit/);
  });
  it("dates: the whole month, quarter or year before this one, picked or typed", async () => {
    const id = makeTestCrm().attr("deals", "close_date").id;
    const t = setup({ join: "and", items: [{ col: { attr: id }, op: "within", range: { unit: "month", n: 3, dir: "last" } }] });
    fireEvent.click(screen.getByRole("button", { name: /^Direction/ })); await choose(/^all of last/);
    expect((now!.items[0] as Condition).range).toEqual({ unit: "month", n: 1, dir: "previous" });
    expect(screen.queryByRole("textbox", { name: "How many" })).toBeNull();
    expect(describeCondition(now!.items[0] as Condition, t.engine().crm().evalCtx())).toBe("Expected close is last month");
    expect(isComplete(now!.items[0] as Condition, t.engine().crm().evalCtx())).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: /^Unit/ })); await choose(/^quarter/);
    expect((now!.items[0] as Condition).range).toEqual({ unit: "quarter", n: 1, dir: "previous" });
    fireEvent.click(screen.getByRole("button", { name: /^Direction/ })); await choose(/^the last/);
    const n = screen.getByRole("textbox", { name: "How many" });
    fireEvent.change(n, { target: { value: "last year" } }); fireEvent.keyDown(n, { key: "Enter" });
    expect((now!.items[0] as Condition).range).toEqual({ unit: "year", n: 1, dir: "previous" });
  });
  it("reads a range from words, and waits for one that isn't finished", () => {
    const was = { unit: "week", n: 3, dir: "last" } as const;
    expect(["in 7 days", "past year", "month", "3", "next", "next m", "0", "last 99999 days", ""].map((x) => readRange(x, was))).toEqual([{ dir: "next", n: 7, unit: "day" }, { dir: "last", n: 1, unit: "year" }, { dir: "this", n: 1, unit: "month" }, { dir: "last", n: 3, unit: "week" }, null, null, null, null, null]);
    // the whole one before this, and one counted back from today
    expect(["last month", "previous quarter", "previous 2 months", "in the last month", "the last month", "last 1 month"].map((x) => { const r = readRange(x, was)!; return `${r.dir} ${r.n} ${r.unit}`; })).toEqual(["previous 1 month", "previous 1 quarter", "previous 2 month", "last 1 month", "last 1 month", "last 1 month"]);
  });
  it("a group nobody gave a condition leaves the cursor on the button that asked for it", async () => {
    setup(null);
    fireEvent.click(screen.getByRole("button", { name: "Add group" }));
    const s = await screen.findByRole("combobox");
    fireEvent.keyDown(s, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("combobox")).toBeNull());
    await waitFor(() => expect(document.activeElement?.textContent).toBe("Add group"));
  });
  it("dates: a day typed in words is kept when you click away", async () => {
    const id = makeTestCrm().attr("deals", "close_date").id;
    setup({ join: "and", items: [{ col: { attr: id }, op: "before" }] });
    fireEvent.click(screen.getByRole("button", { name: /choose a day/ }));
    type(await screen.findByLabelText(/in words/), "3 April 2027");
    fireEvent.click(document.querySelector("[data-kpop]")!);
    expect((now!.items[0] as Condition).value).toBe("2027-04-03");
  });
  it("was: a stage it has been in, at any time or lately", async () => {
    const t = setup(null), id = t.attr("deals", "stage").id;
    fireEvent.click(screen.getByRole("button", { name: "Add condition" })); await choose(/^Stage/); await choose(/^Lead/);
    fireEvent.click(document.querySelector("[data-kpop]")!);
    fireEvent.click(screen.getByRole("button", { name: /How .* compares/ })); await choose(/^was ever/);
    expect(now!.items[0]).toEqual({ col: { attr: id }, op: "was", value: ["lead"] });
    const ctx = t.engine().crm().evalCtx();
    expect(isComplete(now!.items[0] as Condition, ctx)).toBe(true);
    // deals that have moved on from Lead are found too, which "is any of" can't do
    const all = await rows(t, "deals"), is = filterRows(all, { join: "and", items: [{ col: { attr: id }, op: "any_of", value: ["lead"] }] }, ctx);
    expect(filterRows(all, now, { ...ctx, was: () => true })).toHaveLength(all.length); expect(is.length).toBeLessThan(all.length);
    fireEvent.click(screen.getByRole("button", { name: /^When/ })); await choose(/^within/);
    expect((now!.items[0] as Condition).range).toMatchObject({ dir: "last" });
    expect(describeCondition(now!.items[0] as Condition, ctx)).toMatch(/^Stage was ever Lead .*last/);
  });
  it("people: the current user is whoever is looking", async () => {
    const id = makeTestCrm().attr("deals", "owner").id;
    setup({ join: "and", items: [{ col: { attr: id }, op: "any_of" }] });
    fireEvent.click(screen.getByRole("button", { name: /choose$/ }));
    await choose(/Current user/);
    expect((now!.items[0] as Condition).value).toEqual(["$me"]);
  });
  it("and becomes or; conditions duplicate, group, ungroup and go", async () => {
    const id = makeTestCrm().attr("deals", "name").id;
    const a: Condition = { col: { attr: id }, op: "contains", value: "a" }, b: Condition = { col: { attr: id }, op: "contains", value: "b" };
    setup({ join: "and", items: [a, b] });
    fireEvent.click(screen.getByRole("button", { name: /How conditions join/ })); await choose(/^Or/);
    expect(now!.join).toBe("or");
    fireEvent.click(screen.getAllByLabelText("More for this condition")[1]);
    fireEvent.click(await screen.findByRole("menuitem", { name: /Turn into a group/ }));
    expect(now!.items[1]).toEqual({ join: "and", items: [b] });
    fireEvent.click(screen.getByLabelText("More for this group"));
    fireEvent.click(await screen.findByRole("menuitem", { name: /Take out of the group/ }));
    expect(now!.items).toEqual([a, b]);
    fireEvent.click(screen.getAllByLabelText("Remove this condition")[0]);
    expect(now!.items).toEqual([b]);
    fireEvent.click(screen.getByRole("button", { name: "Clear all" }));
    expect(now).toBeNull();
  });
  it("a group begins with its first condition, and groups stop at three deep", async () => {
    const id = makeTestCrm().attr("deals", "name").id, c = (v: string): Condition => ({ col: { attr: id }, op: "contains", value: v });
    setup({ join: "and", items: [c("a"), { join: "or", items: [c("b"), { join: "and", items: [c("c")] }] }] });
    expect(screen.getAllByRole("button", { name: "Add group" })).toHaveLength(2);
    const top = screen.getAllByRole("button", { name: "Add group" });
    fireEvent.click(top[top.length - 1]);
    await choose(/^Stage/);
    expect(now!.items[2]).toMatchObject({ join: "or", items: [{ op: "any_of" }] });
  });
});

describe("FilterChips", () => {
  it("says the filter in words, edits it from the chip and drops it", async () => {
    const id = makeTestCrm().attr("deals", "stage").id;
    setup({ join: "and", items: [{ col: { attr: id }, op: "any_of", value: ["won"] }] }, "chips");
    fireEvent.click(screen.getByRole("button", { name: /^Stage is Won$/ }));
    const pop = await screen.findByRole("dialog");
    fireEvent.click(within(pop).getByRole("button", { name: /Stage: Won/ }));
    await choose(/^Lead/);
    expect((now!.items[0] as Condition).value).toEqual(["won", "lead"]);
    fireEvent.click(screen.getByLabelText(/^Remove filter/));
    expect(now).toBeNull();
  });
  it("a filter that was never finished doesn't stay", async () => {
    setup(null, "chips");
    fireEvent.click(screen.getByRole("button", { name: "Filter" }));
    await choose(/^Value/);
    await waitFor(() => expect(now?.items).toHaveLength(1));
    fireEvent.click(document.querySelector("[data-kpop]")!);
    await waitFor(() => expect(now).toBeNull());
  });
  it("switches every to any", () => {
    const id = makeTestCrm().attr("deals", "name").id, c = (v: string): Condition => ({ col: { attr: id }, op: "contains", value: v });
    setup({ join: "and", items: [c("a"), c("b")] }, "chips");
    fireEvent.click(screen.getByRole("button", { name: /Change to or/ }));
    expect(now!.join).toBe("or");
  });
});

describe("an amount, and how it compares", () => {
  const id = makeTestCrm().attr("deals", "value").id;
  const read = (t: string) => { const r = normalizeValue(makeTestCrm().attr("deals", "value"), t.trim() ? t : null, {}); return r.ok ? r.value as number | null : undefined; };
  /** typed, then left for a moment or finished with Enter */
  const typed = async (el: Element, words: string, how: "pause" | "enter") => { type(el, words); if (how === "enter") fireEvent.keyDown(el, { key: "Enter" }); else await new Promise((r) => setTimeout(r, 260)); };
  const at = () => now!.items[0] as Condition;
  it("reads the sign and the range people type", () => {
    const got = Object.fromEntries(["50k", ">50k", "> £50,000", ">= 5m", "=>5m", "≥5m", "<10k", "<=10k", "≤ 10k", "=250", "50k+", "10k-50k", "10-50k", "10k – 50k", "50k-10k", "1,200-5,000", "-5", ""].map((t) => [t, readAmount(t, read)]));
    expect(got).toEqual({
      "50k": { value: 50_000 }, ">50k": { op: "gt", value: 50_000 }, "> £50,000": { op: "gt", value: 50_000 }, ">= 5m": { op: "gte", value: 5_000_000 }, "=>5m": { op: "gte", value: 5_000_000 }, "≥5m": { op: "gte", value: 5_000_000 },
      "<10k": { op: "lt", value: 10_000 }, "<=10k": { op: "lte", value: 10_000 }, "≤ 10k": { op: "lte", value: 10_000 }, "=250": { op: "is", value: 250 }, "50k+": { op: "gte", value: 50_000 },
      "10k-50k": { op: "between", value: [10_000, 50_000] }, "10-50k": { op: "between", value: [10_000, 50_000] }, "10k – 50k": { op: "between", value: [10_000, 50_000] }, "50k-10k": { op: "between", value: [10_000, 50_000] }, "1,200-5,000": { op: "between", value: [1200, 5000] },
      "-5": { value: -5 }, "": { value: null },
    });
    for (const t of [">", ">=", "<", "£", ">£", "10k-", "1,200 – "]) expect([t, readAmount(t, read)]).toEqual([t, "more"]);        // still being typed
    for (const t of ["ten", ">ten", "10k-ten", "a-b"]) expect([t, readAmount(t, read)]).toEqual([t, null]);
  });
  it("a new filter on money starts at “is at least”", async () => {
    const t = setup(null);
    fireEvent.click(screen.getByRole("button", { name: "Add condition" }));
    await choose(/^Value/);
    expect(now).toEqual({ join: "and", items: [{ col: { attr: t.attr("deals", "value").id }, op: "gte" }] });
    expect(screen.getByRole("button", { name: /How .* compares/ }).textContent).toBe("is at least");
  });
  it("a sign sets the comparison as it's typed, and the cursor stays where it is", async () => {
    setup({ join: "and", items: [{ col: { attr: id }, op: "gte" }] });
    const f = screen.getByRole("textbox"); f.focus();
    await typed(f, ">", "pause");
    expect([at().op, at().value, f.getAttribute("aria-invalid")]).toEqual(["gte", undefined, null]);       // nothing wrong with it yet
    await typed(f, ">5", "pause");
    expect([at().op, at().value]).toEqual(["gt", 5]);
    await typed(f, ">50k", "pause");
    expect([at().op, at().value]).toEqual(["gt", 50_000]);
    expect(document.activeElement).toBe(f); expect((f as HTMLInputElement).value).toBe(">50k");
    expect(screen.getByRole("button", { name: /How .* compares/ }).textContent).toBe("is more than");
    // it settles into the amount once it's left: the sign is in the comparison now
    fireEvent.blur(f); f.blur();
    await waitFor(() => expect((screen.getByRole("textbox") as HTMLInputElement).value).toMatch(/^50,?000$/));
    // and typed over with a plain amount, the comparison stays
    await typed(screen.getByRole("textbox"), "60k", "enter");
    expect([at().op, at().value]).toEqual(["gt", 60_000]);
  });
  it("a range makes two boxes when it's finished, not while it's typed", async () => {
    setup({ join: "and", items: [{ col: { attr: id }, op: "gte" }] });
    const f = screen.getByRole("textbox"); f.focus();
    await typed(f, "10k-50k", "pause");
    expect([at().op, document.activeElement === f]).toEqual(["gte", true]);
    await typed(f, "10k-50k", "enter");
    expect(at()).toEqual({ col: { attr: id }, op: "between", value: [10_000, 50_000] });
    const to = screen.getByLabelText(/ to$/) as HTMLInputElement;
    expect([(screen.getByLabelText(/ from$/) as HTMLInputElement).value, to.value].map((x) => x.replace(/,/g, ""))).toEqual(["10000", "50000"]);
    expect(document.activeElement).toBe(to);
    // and back to one from either box
    await typed(to, "<20k", "enter");
    expect(at()).toEqual({ col: { attr: id }, op: "lt", value: 20_000 });
  });
  it("one it can't read is named in the box's own description", async () => {
    setup({ join: "and", items: [{ col: { attr: id }, op: "gte" }] });
    const f = screen.getByRole("textbox");
    await typed(f, ">ten", "enter");
    expect([at().op, at().value, f.getAttribute("aria-invalid")]).toEqual(["gte", undefined, "true"]);
    expect(document.getElementById(f.getAttribute("aria-describedby")!)!.textContent).toContain("can’t read “>ten” as a number");
  });
  it("over its target: offered for a stage with targets, with nothing to fill in", async () => {
    const t = makeTestCrm(), stage = t.attr("deals", "stage"), col = { attr: sinceAttr(stage.id) };
    const timed = { ...stage, config: { ...stage.config, options: stage.config.options!.map((o, i) => (i ? o : { ...o, targetDays: 14 })) } };
    const attr = t.backend.bootSync(t.workspaceId).attributes.find((a) => a.id === stage.id)!;
    let cond: Condition = { col, op: "gte" };
    function Host() { const [f, set] = useState<FilterGroup | null>({ join: "and", items: [cond] }); return <FilterEditor src={{ objectId: t.object("deals").id }} value={f} since onChange={(x) => { cond = x!.items[0] as Condition; set(x); }} />; }
    await t.backend.saveAttribute({ id: attr.id, config: timed.config } as never);
    render(<Host />, { wrapper: t.Wrapper });
    fireEvent.click(await screen.findByRole("button", { name: /How .* compares/ }));
    await choose(/^is over its target/);
    expect(cond).toEqual({ col, op: "over_target" });
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(isComplete(cond, t.engine().crm().evalCtx())).toBe(true);
  });
});

describe("SortEditor", () => {
  it("adds, turns round, reorders by key and removes", async () => {
    const t = makeTestCrm();
    sorts = [];
    function Host() { const [v, set] = useState<Sort[]>([]); return <SortEditor src={{ objectId: t.object("deals").id }} value={v} onChange={(s) => { sorts = s; set(s); }} />; }
    render(<Host />, { wrapper: t.Wrapper });
    fireEvent.click(screen.getByRole("button", { name: "Add sort" })); await choose(/^Value/);
    expect(sorts).toEqual([{ col: { attr: t.attr("deals", "value").id }, dir: "desc" }]);
    fireEvent.click(screen.getByRole("button", { name: "Then by" })); await choose(/^Name/);
    expect(sorts[1].dir).toBe("asc");
    fireEvent.click(screen.getByRole("button", { name: "Order: A to Z" })); await choose(/^Z to A/);
    expect(sorts[1].dir).toBe("desc");
    fireEvent.keyDown(screen.getByRole("button", { name: "Sort by: Name" }), { key: "ArrowUp", altKey: true });
    expect(sorts.map((s) => s.col.attr)).toEqual(["$name", t.attr("deals", "value").id]);
    // and by hand: the first line pulled below the second
    const pull = (el: Element | Window, kind: string, clientY: number) => fireEvent(el, new MouseEvent(kind, { bubbles: true, cancelable: true, clientY }));
    pull(document.querySelector(".kck-grip")!, "pointerdown", 50); pull(window, "pointermove", 84); pull(window, "pointerup", 84);
    expect(sorts.map((s) => s.col.attr)).toEqual([t.attr("deals", "value").id, "$name"]);
    fireEvent.click(screen.getByLabelText("Stop sorting by Name"));
    expect(sorts).toHaveLength(1);
  });
});

describe("on an attribute that's been archived", () => {
  const shut = async (t: TestCrm, slug: string) => { const a = t.attr("deals", slug); await act(async () => { await t.engine().act.model((b) => b.saveAttribute({ id: a.id, archived: true })); }); return a; };
  it("a view's conditions aren't drawn, and are still there after a change to the others; anywhere else they are drawn", async () => {
    const t0 = makeTestCrm(), value = { attr: t0.attr("deals", "value").id }, stage = { attr: t0.attr("deals", "stage").id };
    const start: FilterGroup = { join: "and", items: [{ col: value, op: "gt", value: 5 }, { col: stage, op: "any_of", value: ["won"] }, { join: "or", items: [{ col: value, op: "empty" }] }] };
    const t = makeTestCrm();
    now = start;
    function Host({ view }: { view?: boolean }) { const [f, set] = useState<FilterGroup | null>(start); return <FilterEditor src={{ objectId: t.object("deals").id }} view={view} value={f} onChange={(x) => { now = x; set(x); }} matches={12} />; }
    const { rerender } = render(<Host view />, { wrapper: t.Wrapper });
    await shut(t, "value");
    expect(screen.getAllByRole("group", { name: /^(Condition|Group of)/ }).map((g) => g.getAttribute("aria-label"))).toEqual(["Condition 1"]);
    expect(screen.getByText("Where")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Won/ })); await choose(/^Lost/);
    expect(now!.items[0]).toEqual(start.items[0]); expect(now!.items[2]).toEqual(start.items[2]);
    expect((now!.items[1] as Condition).value).toEqual(["won", "lost"]);
    rerender(<Host />);
    expect(screen.getAllByRole("group", { name: /^(Condition|Group of)/ }).length).toBeGreaterThan(2);
  });
  it("as chips and as sorts, too", async () => {
    const t0 = makeTestCrm(), value = { attr: t0.attr("deals", "value").id }, stage = { attr: t0.attr("deals", "stage").id };
    const t = setup({ join: "and", items: [{ col: value, op: "gt", value: 5 }, { col: stage, op: "any_of", value: ["won"] }] }, "chips");
    await shut(t, "value");
    expect(document.querySelectorAll(".kck-fchip-wrap")).toHaveLength(1);
    expect(document.querySelector(".kck-fjoin")).toBeNull();
    fireEvent.click(screen.getByLabelText(/^Remove/));
    expect(now!.items).toEqual([{ col: value, op: "gt", value: 5 }]);
    expect([screen.getByRole("button", { name: "Filter" }), screen.queryByText(/Matches/)].map(Boolean)).toEqual([true, false]);
    cleanup();
    const u = makeTestCrm(), name = { attr: "$name" };
    sorts = [{ col: value, dir: "desc" }, { col: name, dir: "asc" }, { col: stage, dir: "asc" }];
    function Host() { const [v, set] = useState<Sort[]>(sorts); return <SortEditor src={{ objectId: u.object("deals").id }} value={v} onChange={(s) => { sorts = s; set(s); }} />; }
    render(<Host />, { wrapper: u.Wrapper });
    await shut(u, "value");
    expect(screen.getAllByRole("button", { name: /^Sort by:/ }).map((b) => b.getAttribute("aria-label"))).toEqual(["Sort by: Name", "Sort by: Stage"]);
    fireEvent.keyDown(screen.getByRole("button", { name: "Sort by: Stage" }), { key: "ArrowUp", altKey: true });
    expect(sorts.map((s) => s.col.attr)).toEqual([value.attr, stage.attr, "$name"]);
  });
});

describe("by keyboard", () => {
  it("a new filter goes from the attribute to its value to the chip", async () => {
    setup(null, "chips");
    fireEvent.click(screen.getByRole("button", { name: /Filter/ }));
    fireEvent.change(await screen.findByRole("combobox"), { target: { value: "stage" } });
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
    const find = await screen.findByRole("combobox", { name: "Find an option" });
    await waitFor(() => expect(document.activeElement).toBe(find));
    fireEvent.change(find, { target: { value: "won" } }); fireEvent.keyDown(find, { key: "Enter" });
    expect((now!.items[0] as Condition).value).toEqual(["won"]);
  });
  it("an amount: the cursor is in it, and Enter closes the chip", async () => {
    setup(null, "chips");
    fireEvent.click(screen.getByRole("button", { name: /Filter/ }));
    await choose(/^Value/);
    const f = await screen.findByRole("textbox");
    await waitFor(() => expect(document.activeElement).toBe(f));
    type(f, "£5k"); fireEvent.keyDown(f, { key: "Enter" });
    await waitFor(() => expect(screen.queryByRole("textbox")).toBeNull());
    expect((now!.items[0] as Condition).value).toBe(5000);
  });
  it("typing in a short list goes to the word, and one with nothing to compare then asks for it", async () => {
    const id = makeTestCrm().attr("deals", "stage").id;
    setup({ join: "and", items: [{ col: { attr: id }, op: "empty" }] });
    fireEvent.click(screen.getByRole("button", { name: /How .* compares/ }));
    const list = await screen.findByRole("listbox");
    for (const k of "was") fireEvent.keyDown(list, { key: k });
    fireEvent.keyDown(list, { key: "Enter" });
    expect((now!.items[0] as Condition).op).toBe("was");
    expect(await screen.findByRole("combobox", { name: "Find an option" })).toBeTruthy();
  });
  it("words that move with today are kept as words", async () => {
    const id = makeTestCrm().attr("deals", "close_date").id;
    setup({ join: "and", items: [{ col: { attr: id }, op: "before" }] });
    fireEvent.click(screen.getByRole("button", { name: /choose/ }));
    const f = await screen.findByRole("textbox", { name: /in words/ });
    type(f, "45 days ago"); fireEvent.keyDown(f, { key: "Enter" });
    expect((now!.items[0] as Condition).value).toBe("45 days ago");
  });
});
