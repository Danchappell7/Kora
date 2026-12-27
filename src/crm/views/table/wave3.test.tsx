/* Changing things where they're shown: linked records, cards, formats, history, comments, sharing, and a table inside another page. */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CrmView, Id, Row, ViewConfig } from "../../../../supabase/functions/_shared/crm/types";
import type { CrmRoute } from "../../contracts";
import { CrmError } from "../../data/backend";
import { useCrm } from "../../data/store";
import { makeTestCrm, type TestCrm } from "../../data/testkit";
import { go, useCrmRoute } from "../../router";
import { OverlaysProvider } from "../../shell/overlays";
import { cardLines, type BoardConfig } from "./boardModel";
import { fillAtOnce, filledText, lookedUpText, stillToFill } from "./BulkBar";
import { rememberCopy } from "./clipboard";
import { formatMenu } from "./formats";
import { CollectionPage } from "./CollectionPage";
import { addOption } from "./StagePop";
import { TableView } from "./TableView";
import { draftsOf, getDraft, resetDrafts, sameConfig, setDraft } from "./viewDraft";

function Page() {
  const route = useCrmRoute();
  return route.page === "object" || route.page === "list" ? <CollectionPage route={route as Extract<CrmRoute, { page: "object" | "list" }>} /> : <p>Elsewhere: {route.page}</p>;
}
const cell = (r: number, c: number) => document.querySelector<HTMLElement>(`.kct-body [data-r="${r}"][data-c="${c}"]`)!;
const names = () => screen.getAllByRole("rowheader").map((c) => within(c).getByRole("link").textContent!);
const press = (el: HTMLElement) => { fireEvent.pointerDown(el, { button: 0, pointerType: "mouse", pointerId: 1 }); fireEvent.pointerUp(window, { pointerId: 1 }); fireEvent.click(el); };
const key = (k: string, more = {}) => fireEvent.keyDown(document.activeElement!, { key: k, ...more });
const editor = () => waitFor(() => { const el = document.querySelector<HTMLInputElement>("[data-kct-editor] input,[data-kct-editor] textarea"); expect(el).toBeTruthy(); return el!; });
const settle = async (t: TestCrm) => { await act(async () => { await t.flush(); }); };
async function show(t: TestCrm, slug: string, more: Omit<Partial<CrmView>, "config"> & { config: Partial<BoardConfig> }): Promise<Id> {
  go({ page: "object", slug }, { replace: true });
  render(<t.Wrapper><OverlaysProvider idle={false}><Page /></OverlaysProvider></t.Wrapper>);
  const v = await t.backend.saveView({ objectId: t.object(slug).id, listId: null, name: "Mine", kind: "table", personal: false, position: 0.5, ...more, config: { columns: [{ col: { attr: "$name" } }], filter: null, sorts: [], groupBy: null, ...more.config } });
  await act(async () => { await t.engine().reloadModel(); });
  act(() => go({ page: "object", slug, view: v.id }, { replace: true }));
  await screen.findByRole("button", { name: "Options for Mine" });
  return v.id;
}
/** the first use of a sheet or a panel waits for its code */
const slow = { timeout: 6000 };
const name = { col: { attr: "$name" } };
beforeEach(() => { resetDrafts(); rememberCopy(null); localStorage.clear(); });
afterEach(() => { go({ page: "home" }, { replace: true }); });

describe("a linked record's value in the table", () => {
  /** People with their company's description beside them, only those with a company */
  const open = async (t: TestCrm) => {
    const to = t.attr("people", "company"), about = t.attr("companies", "description");
    await show(t, "people", { config: { columns: [name, { col: { attr: about.id, via: [to.id] } }], filter: { join: "and", items: [{ col: { attr: to.id }, op: "not_empty" } as never] } } });
    await waitFor(() => expect(names().length).toBeGreaterThan(3));
    const companyOf = (who: string) => (t.record(who).values[to.id] as Id[])[0];
    return { about, companyOf, value: async (id: Id) => (await t.backend.records(t.object("companies").id)).find((x) => x.id === id)!.values[about.id] ?? null };
  };
  it("is changed on that record, and undone there", async () => {
    const t = makeTestCrm(), { companyOf, value } = await open(t), id = companyOf(names()[0]), was = await value(id);
    press(cell(0, 1));
    key("N");
    fireEvent.change(await editor(), { target: { value: "Now does tables" } }); key("Enter");
    await waitFor(() => expect(cell(0, 1)).toHaveTextContent("Now does tables"));
    await settle(t);
    expect(await value(id)).toBe("Now does tables");
    key("z", { metaKey: true });
    await settle(t);
    await waitFor(async () => expect(await value(id)).toBe(was));
  });
  it("takes a paste, one save for the companies", async () => {
    const t = makeTestCrm(), { companyOf, value } = await open(t), [a, b] = names(), save = vi.spyOn(t.backend, "saveRecords");
    press(cell(0, 1));
    await act(async () => { fireEvent.paste(document.activeElement!, { clipboardData: { getData: () => "First\nSecond" } }); });
    await settle(t);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0]).toContain(t.object("companies").id);
    expect(await value(companyOf(b))).toBe("Second");
    if (companyOf(a) !== companyOf(b)) expect(await value(companyOf(a))).toBe("First");
  });
  it("says why when it's linked to several", async () => {
    const t = makeTestCrm(), team = t.attr("companies", "team"), job = t.attr("people", "job_title");
    await show(t, "companies", { config: { columns: [name, { col: { attr: job.id, via: [team.id] } }] } });
    await waitFor(() => expect(names().length).toBeGreaterThan(3));
    const people = names().map((n) => ((t.record(n).values[team.id] ?? []) as Id[]).length), r = people.findIndex((n) => n > 1);
    expect(r).toBeGreaterThanOrEqual(0);
    press(cell(r, 1)); key("Enter");
    expect(await screen.findByText(new RegExp(`^Linked to ${people[r]} people, so open one`))).toBeInTheDocument();
    expect(document.querySelector("[data-kct-editor]")).toBeNull();
  });
});

describe("cells", () => {
  it("say so when what was typed can't be kept, rather than letting it go", async () => {
    const t = makeTestCrm(), value = t.attr("deals", "value");
    await show(t, "deals", { config: { columns: [name, { col: { attr: value.id } }] } });
    await waitFor(() => expect(names().length).toBeGreaterThan(3));
    const was = cell(0, 1).textContent;
    press(cell(0, 1)); key("a");
    fireEvent.change(await editor(), { target: { value: "about ten" } });
    press(cell(2, 0));
    expect(await screen.findByText("“about ten” isn't something Value can hold, so it stays as it was.")).toBeInTheDocument();
    expect(document.querySelector("[data-kct-editor]")).toBeNull();
    expect(cell(0, 1).textContent).toBe(was);
  });
  it("tick and untick a box with Space", async () => {
    const t = makeTestCrm(), boot = await t.backend.boot(t.workspaceId), box = boot.attributes.find((a) => a.listId && a.type === "checkbox")!, list = boot.lists.find((l) => l.id === box.listId)!;
    go({ page: "list", id: list.id }, { replace: true });
    render(<t.Wrapper><OverlaysProvider idle={false}><Page /></OverlaysProvider></t.Wrapper>);
    const v = await t.backend.saveView({ objectId: null, listId: list.id, name: "Mine", kind: "table", personal: false, position: 9, config: { columns: [name, { col: { attr: box.id } }], filter: null, sorts: [], groupBy: null } });
    await act(async () => { await t.engine().reloadModel(); });
    act(() => go({ page: "list", id: list.id, view: v.id }, { replace: true }));
    await screen.findByRole("button", { name: "Options for Mine" });
    await waitFor(() => expect(names().length).toBeGreaterThan(2));
    const save = vi.spyOn(t.backend, "saveEntries");
    press(cell(0, 0)); key("ArrowRight"); expect(document.activeElement).toBe(cell(0, 1));
    key(" "); await settle(t);
    expect(save).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(cell(0, 1));
  });
  it("show what they've been, and give the keyboard back", async () => {
    const t = makeTestCrm(), title = t.attr("people", "job_title");
    await show(t, "people", { config: { columns: [name, { col: { attr: title.id } }] } });
    await waitFor(() => expect(names().length).toBeGreaterThan(3));
    press(cell(0, 1)); fireEvent.contextMenu(cell(0, 1));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Show history" }));
    const past = await screen.findByRole("dialog", { name: `History of ${title.title}` });
    await waitFor(() => expect(past).toHaveTextContent(title.title));
    // it takes the keyboard, so the arrows read down it and leave the table alone
    const list = within(past).getByRole("group", { name: `What ${title.title} has been` });
    await waitFor(() => expect(document.activeElement).toBe(list));
    key("ArrowDown"); expect(document.activeElement).toBe(list);
    fireEvent.keyDown(past, { key: "Escape" });
    await waitFor(() => expect(document.activeElement).toBe(cell(0, 1)));
  });
  it("say once why they can't be changed, however often you ask", async () => {
    const t = makeTestCrm();
    await show(t, "deals", { config: { columns: [name, { col: { attr: "$created_at" } }] } });
    await waitFor(() => expect(names().length).toBeGreaterThan(3));
    press(cell(0, 1)); key("Enter"); key("Enter"); key("Enter");
    const says = () => [...document.querySelectorAll(".ktoast")].map((x) => x.textContent);
    await waitFor(() => expect(says()).toHaveLength(1));
  });
  it("keep a linked column's own name in sight when its heading is too narrow for all of it", async () => {
    const t = makeTestCrm(), to = t.attr("people", "company"), about = t.attr("companies", "description");
    await show(t, "people", { config: { columns: [name, { col: { attr: about.id, via: [to.id] } }] } });
    const head = await screen.findByRole("button", { name: `${to.title} › ${about.title}` });
    expect(head.querySelector(".kct-hlast")).toHaveTextContent(about.title);
  });
  it("are filled by AI a lot at a time, and carry on with the ones that weren't reached", async () => {
    const t = makeTestCrm(), rows: Row[] = (await t.backend.records(t.object("deals").id)).slice(0, 3).map((record) => ({ record, entry: null })), a = { id: "x", listId: null, config: { ai: { kind: "prompt" } } } as never;
    expect([fillAtOnce(a), fillAtOnce({ config: { ai: { kind: "research" } } } as never)]).toEqual([200, 40]);
    const now = (id: Id) => (id === rows[1].record.id ? { ...rows[1].record, values: { ...rows[1].record.values, x: "Filled" } } : rows.find((r) => r.record.id === id)!.record);
    expect(stillToFill(rows, a, now).map((r) => r.record.id)).toEqual([rows[0].record.id, rows[2].record.id]);
  });
  it("look up more than the server takes at once, one lot after another", async () => {
    const t = makeTestCrm(), all = await t.backend.records(t.object("companies").id), more = Array.from({ length: 60 }, (_, i) => ({ values: { [t.attr("companies", "name").id]: `Extra ${i}` } }));
    await t.backend.saveRecords(t.object("companies").id, more as never);
    await show(t, "companies", { config: {} });
    const enrich = vi.spyOn(t.backend, "enrich").mockResolvedValueOnce({ done: 50, skipped: 0 }).mockResolvedValue({ done: 1, skipped: 0, left: 3, why: "allowance" });
    fireEvent.click(screen.getByRole("checkbox", { name: "Select every row" }));
    await waitFor(() => expect(document.querySelector(".kct-bulkmore")).toBeTruthy());
    fireEvent.click(document.querySelector<HTMLElement>(".kct-bulkmore")!);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Look up missing details" }));
    await waitFor(() => expect(enrich).toHaveBeenCalledTimes(2));
    expect(enrich.mock.calls.every(([ids]) => ids.length <= 50)).toBe(true);
    expect(all.length + 60).toBeGreaterThan(50);
    expect(await screen.findByText(/^Filled in details on 51 companies\. Today's look-ups are used, so \d+ are left\.$/)).toBeInTheDocument();
    expect(lookedUpText("no companies", 0, 0)).toBe("Nothing new found.");
  });
  it("can be narrowed by the time in a stage from the Advanced panel too", async () => {
    const t = makeTestCrm(), value = t.attr("deals", "value");
    await show(t, "deals", { config: { filter: { join: "and", items: [{ col: { attr: value.id }, op: "not_empty" } as never] } } });
    fireEvent.click(await screen.findByRole("button", { name: /^Advanced/ }));
    fireEvent.click((await screen.findAllByRole("button", { name: "Add condition" }))[0]);
    expect(await screen.findByRole("option", { name: /Time in stage/ })).toBeInTheDocument();
  });
  it("are shown the way this view says, without changing what they hold", async () => {
    const t = makeTestCrm(), value = t.attr("deals", "value");
    await show(t, "deals", { config: { columns: [name, { col: { attr: value.id } }] } });
    await waitFor(() => expect(names().length).toBeGreaterThan(3));
    const r = names().findIndex((n) => Number(t.record(n).values[value.id]) >= 1000 && Number(t.record(n).values[value.id]) % 1000 !== 0), n = names()[r];
    fireEvent.click(screen.getByRole("button", { name: /^Value/ }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Format" }));
    fireEvent.click(await screen.findByRole("menuitemcheckbox", { name: /^Shortened/ }, slow));
    await waitFor(() => expect(cell(r, 1).textContent).toMatch(/K$/i));
    expect(typeof t.record(n).values[value.id]).toBe("number");
    expect(await screen.findByRole("button", { name: "Save for everyone" })).toBeInTheDocument();
  });
  it("offer the short symbol only where it's another one", async () => {
    const t = makeTestCrm(); await show(t, "deals", { config: {} });
    const value = t.attr("deals", "value"), said = (code: string) => {
      const now = t.engine().crm().evalCtx(), at = { ...value, config: { ...value.config, currency: code } } as typeof value, ctx = { ...now, attrs: new Map([...now.attrs, [value.id, at]]) };
      return formatMenu({ attr: value.id }, undefined, ctx, () => {}).map((m) => m.label);
    };
    expect(said("GBP").filter((x) => /symbol/i.test(x))).toEqual(["Symbol, £1,200"]);
    expect(said("USD").filter((x) => /symbol/i.test(x))).toEqual(["Symbol, US$1,200", "Short symbol, $1,200"]);
  });
  it("write to the address in a cell, from its menu", async () => {
    const t = makeTestCrm(), mail = t.attr("people", "email_addresses");
    await show(t, "people", { config: { columns: [name, { col: { attr: mail.id } }], filter: { join: "and", items: [{ col: { attr: mail.id }, op: "not_empty" } as never] } } });
    await waitFor(() => expect(names().length).toBeGreaterThan(3));
    const to = (t.record(names()[0]).values[mail.id] as string[])[0];
    press(cell(0, 1)); fireEvent.contextMenu(cell(0, 1));
    fireEvent.click(await screen.findByRole("menuitem", { name: `Write to ${to}` }));
    expect(await screen.findByRole("textbox", { name: "Subject" }, slow)).toBeInTheDocument();
  });
  it("count comments beside the name, and open them", async () => {
    const t = makeTestCrm(), counts = await t.backend.commentCounts({ objectId: t.object("deals").id }), id = Object.keys(counts)[0];
    expect(id).toBeTruthy();
    await show(t, "deals", { config: {} });
    const b = await screen.findAllByRole("button", { name: /^\d+ comments? on / });
    fireEvent.click(b[0]);
    await waitFor(() => expect(document.querySelector(".kct-row[data-peeked]")).toContainElement(b[0]));      // the panel itself is the shell's
  });
});

describe("a card", () => {
  const board = async (t: TestCrm, more: Partial<BoardConfig> = {}) => {
    const stage = t.attr("deals", "stage"), value = t.attr("deals", "value"), close = t.attr("deals", "expected_close") ?? t.attr("deals", "close_date");
    await show(t, "deals", { kind: "board", config: { columns: [name, { col: { attr: value.id } }, ...(close ? [{ col: { attr: close.id } }] : [])], groupBy: { attr: stage.id }, ...more } });
    await waitFor(() => expect(document.querySelectorAll(".kct-card").length).toBeGreaterThan(3));
    return { stage, value };
  };
  const cards = () => [...document.querySelectorAll<HTMLElement>(".kct-card")], title = (c: HTMLElement) => c.querySelector(".kct-cardname")!.textContent!;
  it("has its values changed where they are, and stays put when it's sorted by them", async () => {
    const t = makeTestCrm(), value = t.attr("deals", "value"), order = (t2 = cards()) => t2.slice(0, 3).map(title);
    await board(t, { sorts: [{ col: { attr: value.id }, dir: "desc" }] });
    const before = order(), n = title(cards()[0]);
    fireEvent.click(cards()[0].querySelector(".kct-cardline")!);
    fireEvent.change(await editor(), { target: { value: "1" } });
    let during: string[] = []; const real = t.backend.saveRecords.bind(t.backend);
    vi.spyOn(t.backend, "saveRecords").mockImplementation(async (...a: Parameters<typeof real>) => { during = order(); return real(...a); });
    key("Enter");
    await settle(t);
    expect(during).toEqual(before);
    expect(t.record(n).values[value.id]).toBe(1);
    await waitFor(() => expect(order()).not.toEqual(before));
    await waitFor(() => expect(document.activeElement?.className).toBe("kct-card"));
  });
  it("puts a value back when it can't be saved", async () => {
    const t = makeTestCrm();
    await board(t);
    const line = () => cards()[0].querySelector(".kct-cardline")!, was = line().textContent;
    t.backend.failNext("saveRecords", new CrmError("OFFLINE", "You're offline."));
    fireEvent.click(line());
    fireEvent.change(await editor(), { target: { value: "77" } }); key("Enter");
    await settle(t);
    await waitFor(() => expect(line().textContent).toBe(was));
  });
  it("is worked by keyboard: F2, Tab to the next detail, Escape back", async () => {
    const t = makeTestCrm();
    await board(t);
    act(() => cards()[0].focus()); key("F2");
    const first = await editor(); expect(first).toHaveAccessibleName("Value");
    fireEvent.keyDown(first, { key: "Escape" });
    await waitFor(() => expect(document.activeElement).toBe(cards()[0]));
  });
  it("offers a note, a task and a comment, and shows how many there are", async () => {
    const t = makeTestCrm();
    await board(t);
    const n = title(cards()[0]);
    expect(screen.getByRole("button", { name: `Write a note on ${n}` })).toHaveAttribute("tabindex", "0");
    expect(screen.getByRole("button", { name: `Add a task for ${n}` })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: `Comment on ${n}` })).toBeInTheDocument();
    expect((await screen.findAllByRole("button", { name: /^\d+ comments? on / })).length).toBeGreaterThan(0);
  });
  it("counts what's been said about a company on its card in a list too", async () => {
    const t = makeTestCrm(), boot = await t.backend.boot(t.workspaceId), list = boot.lists.find((l) => l.objectId === t.object("companies").id && !l.archived)!;
    const e = (await t.backend.entries(list.id))[0], who = (await t.backend.recordsById([e.recordId]))[0];
    await t.backend.saveComment({ recordId: who.id, body: "On the company itself" });
    const n = (await t.backend.commentCounts({ objectId: who.objectId }))[who.id];
    go({ page: "list", id: list.id }, { replace: true });
    render(<t.Wrapper><OverlaysProvider idle={false}><Page /></OverlaysProvider></t.Wrapper>);
    expect((await screen.findAllByRole("button", { name: `${n} ${n === 1 ? "comment" : "comments"} on ${who.name}` }))[0]).toBeInTheDocument();
  });
  it("shows labels, empty details, or just one line", async () => {
    const t = makeTestCrm();
    await board(t, { boardLabels: true, boardCompact: true });
    expect(cards()[0].querySelectorAll(".kct-cardline")).toHaveLength(1);
    expect(cards()[0].querySelector(".kct-cardlabel")).toHaveTextContent("Value");
    const f = (x: number) => x > 1;
    expect([cardLines([1, 2, 3], f, {}), cardLines([1, 2, 3], f, { boardEmpty: true }), cardLines([1, 2, 3], f, { boardCompact: true }), cardLines([1], f, { boardCompact: true }), cardLines([1, 2, 3], f, {}, (x) => x === 1)]).toEqual([[2, 3], [1, 2, 3], [2], [], [1, 2, 3]]);
  });
  it("folds every column at once, and opens them again", async () => {
    const t = makeTestCrm();
    await board(t);
    fireEvent.click(screen.getAllByRole("button", { name: / column$/ })[0]);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Fold all" }));
    await waitFor(() => expect(cards()).toHaveLength(0));
    fireEvent.click(screen.getByRole("button", { name: /Columns by/ }));
    fireEvent.click(await screen.findByRole("button", { name: /^Unfold \d+ columns/ }));
    await waitFor(() => expect(cards().length).toBeGreaterThan(3));
  });
  it("gets a new stage ahead of Won and Lost", () => {
    const o = (id: string, outcome?: "won" | "lost") => ({ id, title: id, color: "grey" as const, outcome });
    expect(addOption([o("lead"), o("won", "won"), o("lost", "lost")], o("new")).map((x) => x.id)).toEqual(["lead", "new", "won", "lost"]);
    expect(addOption([o("lead")], o("new")).map((x) => x.id)).toEqual(["lead", "new"]);
  });
});

describe("the page", () => {
  it("shares an object: who can see it, and a link to this view", async () => {
    const t = makeTestCrm(), write = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText: write }, configurable: true });
    const id = await show(t, "deals", { config: {} });
    fireEvent.click(screen.getByRole("button", { name: "Share" }));
    const sheet = await screen.findByRole("dialog", { name: "Share Deals" }, slow);
    fireEvent.click(within(sheet).getByRole("button", { name: "Copy link" }));
    expect(write).toHaveBeenCalledWith(expect.stringMatching(new RegExp(`/crm/o/deals.*${id}`)));
    expect(within(sheet).getByText(/Everyone in the workspace/)).toBeInTheDocument();
  });
  it("only lets people look at the sharing they can't change", async () => {
    const t = makeTestCrm({ role: "member" });
    const id = await show(t, "deals", { config: {} }); expect(id).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Share" }));
    const sheet = await screen.findByRole("dialog", { name: "Share Deals" }, slow);
    expect(within(sheet).getByText(/Only people with full access can change this/)).toBeInTheDocument();
  });
  it("looks for duplicates of an object, not of a list", async () => {
    const t = makeTestCrm();
    await show(t, "people", { config: {} });
    fireEvent.click(screen.getByRole("button", { name: "More for People" }));
    expect(await screen.findByRole("menuitem", { name: "Find duplicates" })).toBeInTheDocument();
  });
  it("starts an empty workspace off: email for people and companies, the stages for deals", async () => {
    const t = makeTestCrm({ data: "empty" });
    go({ page: "object", slug: "people" }, { replace: true });
    render(<t.Wrapper><OverlaysProvider idle={false}><Page /></OverlaysProvider></t.Wrapper>);
    await screen.findByText("No people yet");
    const mine = t.engine().crm().mailboxes.length > 0;
    if (!mine && t.engine().crm().functions) { fireEvent.click(screen.getByRole("button", { name: "Connect email" })); expect(await screen.findByText("Elsewhere: settings")).toBeInTheDocument(); }
    act(() => go({ page: "object", slug: "deals" }, { replace: true }));
    const board = await screen.findByRole("region", { name: /^Board by stage/ });
    expect(within(board).getAllByRole("button", { name: "New deal" }).length).toBeGreaterThan(2);
  });
  it("keeps one person's unsaved views from the next", () => {
    const config: BoardConfig = { columns: [], filter: null, sorts: [], groupBy: null };
    draftsOf("a"); setDraft("v", { config });
    draftsOf("b"); expect(getDraft("v")).toBeUndefined();
    draftsOf("a"); expect(getDraft("v")).toBeTruthy(); draftsOf("");
    expect(sameConfig({ ...config, columns: [{ ...name, format: { commas: false } as never }] }, { ...config, columns: [name] })).toBe(false);
  });
  it("says what's left when many are filled at once", () => {
    expect(filledText({ done: 16, failed: 0, left: 184, why: "allowance" })).toBe("Filled 16. You've used today's AI allowance, so 184 are left.");
    expect(filledText({ done: 3, failed: 1 })).toBe("Filled 3. 1 couldn't be filled: there wasn't enough to go on.");
    expect(filledText({ done: 0, failed: 0, left: 1, why: "busy" })).toBe("Nothing was filled yet. Kanbo AI is busy, so 1 is left.");
  });
});

describe("a table inside another page", () => {
  function Inside({ rows, start, bulk, seen }: { rows: Row[]; start: ViewConfig; bulk(rows: Row[]): void; seen(c: ViewConfig): void }) {
    const crm = useCrm(), people = crm.objects.find((o) => o.slug === "people")!;
    return <TableView embedded rows={rows} src={{ objectId: people.id }} config={start} onConfig={seen} label="People at Acme" bulk={(of) => [{ id: "unlink", label: "Unlink", icon: "x", onSelect: () => bulk(of) }]} />;
  }
  it("shows the rows it's given with nothing around them, edits them, and offers the page's own action", async () => {
    const t = makeTestCrm(), title = t.attr("people", "job_title"), all = (await t.backend.records(t.object("people").id)).slice(0, 3), rows: Row[] = all.map((record) => ({ record, entry: null }));
    const bulk = vi.fn(), seen = vi.fn();
    render(<t.Wrapper><OverlaysProvider idle={false}><Inside rows={rows} start={{ columns: [name, { col: { attr: title.id } }], filter: null, sorts: [], groupBy: null }} bulk={bulk} seen={seen} /></OverlaysProvider></t.Wrapper>);
    expect(await screen.findByRole("grid", { name: "People at Acme, 3 rows" })).toBeInTheDocument();
    expect(names()).toEqual(all.map((r) => r.name));
    expect(screen.queryByText(/New person/)).toBeNull();
    fireEvent.click(within(document.querySelector<HTMLElement>(".kct-body")!).getAllByRole("checkbox")[1]);
    fireEvent.click(await screen.findByRole("button", { name: "Unlink" }));
    expect(bulk.mock.calls[0][0].map((r: Row) => r.record.id)).toEqual([all[1].id]);
    fireEvent.click(screen.getByRole("button", { name: new RegExp(`^${title.title}`) }));
    const items = (await screen.findAllByRole("menuitem")).map((x) => x.textContent);
    expect(items.join()).not.toMatch(/Filter by|Group by/);
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "A to Z" }));
    await waitFor(() => expect(seen.mock.calls[seen.mock.calls.length - 1][0].sorts).toHaveLength(1));
  });
});
