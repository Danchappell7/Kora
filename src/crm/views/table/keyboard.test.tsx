/* Getting about without a mouse: out of a table, to the bar for ticked rows, into the record beside and back. Tab here goes where a browser's would. */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CrmView, Id, ViewConfig } from "../../../../supabase/functions/_shared/crm/types";
import { clearUndo } from "../../../lib/undoStack";
import type { CrmRoute } from "../../contracts";
import { useCrm } from "../../data/store";
import { makeTestCrm, type TestCrm } from "../../data/testkit";
import { go, useCrmRoute } from "../../router";
import { useShellKeys } from "../../shell/keys";
import { KEYS } from "../../shell/nav";
import { OverlaysProvider, PeekSlot, useOverlays } from "../../shell/overlays";
import { CollectionPage } from "./CollectionPage";
import { resetDrafts } from "./viewDraft";

/** the page and the record beside it, as the shell has them, with a button on either side */
function Page() {
  const route = useCrmRoute(), crm = useCrm(), overlays = useOverlays();
  useShellKeys({ crm, overlays, route, toggleSidebar() {}, leave() {}, toast() {} });
  return (
    <>
      <button>Before</button>
      <main id="main" tabIndex={-1}>{route.page === "object" || route.page === "list" ? <CollectionPage route={route as Extract<CrmRoute, { page: "object" | "list" }>} /> : <p>Elsewhere: {route.page}</p>}</main>
      <PeekSlot />
      <button>After</button>
    </>
  );
}
const slow = { timeout: 5000 };
const cell = (r: number, c: number) => document.querySelector<HTMLElement>(`.kct-body [data-r="${r}"][data-c="${c}"]`)!;
const card = (id: Id) => document.querySelector<HTMLElement>(`[data-card="${id}"]`)!;
const inColumn = (key: string) => [...document.querySelectorAll<HTMLElement>(`[data-colkey="${key}"] [data-card]`)];
const names = () => screen.queryAllByRole("rowheader").map((c) => within(c).getByRole("link").textContent!);
const bar = () => screen.queryByRole("toolbar", { name: /selected$/ });
const panel = () => document.querySelector<HTMLElement>(".kcr-peek");
const reading = (name: string) => screen.findByRole("complementary", { name: `${name}, beside the list` }, slow);
const key = (k: string, more = {}) => fireEvent.keyDown(document.activeElement!, { key: k, ...more });
/** Tab, and what a browser does with it unless somebody has taken it: the next stop on the page */
const tab = (back = false) => {
  const from = document.activeElement!;
  if (!fireEvent.keyDown(from, { key: "Tab", shiftKey: back })) return;
  const all = [...document.querySelectorAll<HTMLElement>("a[href],button,input,select,textarea,[tabindex]")].filter((el) => el === from || (el.tabIndex >= 0 && !el.matches(":disabled")));
  act(() => all[(all.indexOf(from as HTMLElement) + (back ? all.length - 1 : 1)) % all.length].focus());
};
const settle = async (t: TestCrm) => { await act(async () => { await t.flush(); }); };

async function show(t: TestCrm, slug: string, config: Partial<ViewConfig>, kind: "table" | "board" = "table"): Promise<void> {
  go({ page: "object", slug }, { replace: true });
  render(<t.Wrapper><OverlaysProvider idle={false}><Page /></OverlaysProvider></t.Wrapper>);
  const v = await t.backend.saveView({ objectId: t.object(slug).id, listId: null, name: "Mine", kind, personal: false, position: 0.5, config: { columns: [{ col: { attr: "$name" } }], filter: null, sorts: [], groupBy: null, ...config } as ViewConfig } as Partial<CrmView>);
  await act(async () => { await t.engine().reloadModel(); });
  act(() => go({ page: "object", slug, view: v.id }, { replace: true }));
  await screen.findByRole("button", { name: "Options for Mine" });
}
/** people, with their email and their company, and the keyboard on the second one's name */
async function people(t: TestCrm) {
  const mail = t.attr("people", "email_addresses"), firm = t.attr("people", "company");
  await show(t, "people", { columns: [{ col: { attr: "$name" } }, { col: { attr: mail.id } }, { col: { attr: firm.id } }], filter: { join: "and", items: [{ col: { attr: firm.id }, op: "not_empty" }, { col: { attr: mail.id }, op: "not_empty" }] as never } });
  await waitFor(() => expect(names().length).toBeGreaterThan(5));
  await waitFor(() => expect(within(cell(1, 2)).getByRole("link")).toBeInTheDocument());
  act(() => cell(1, 0).focus());
  return { mail, firm };
}
/** deals by stage, with the keyboard on the first card of the first stage that has three */
async function deals(t: TestCrm, more: Partial<ViewConfig> = {}) {
  const stage = t.attr("deals", "stage"), firm = t.attr("deals", "associated_company"), stages = stage.config.options!.filter((o) => !o.archived).map((o) => o.id);
  await show(t, "deals", { columns: [{ col: { attr: "$name" } }, { col: { attr: firm.id } }], groupBy: { attr: stage.id }, ...more }, "board");
  const at = await waitFor(() => { const k = stages.find((s) => inColumn(s).length > 2); expect(k).toBeTruthy(); return k!; });
  act(() => inColumn(at)[0].focus());
  return { stage, stages, at };
}
const nameOn = (el: HTMLElement) => el.querySelector(".kct-cardname")!.textContent!;

beforeEach(() => { resetDrafts(); clearUndo(); localStorage.clear(); });
afterEach(() => { go({ page: "home" }, { replace: true }); });

describe("a table, by keyboard", () => {
  it("lets Tab out after Escape, past every link in its cells, and in again on the cell you left", async () => {
    const t = makeTestCrm(); await people(t);
    expect(document.querySelectorAll(".kct-body a").length).toBeGreaterThan(12);
    tab(); expect(cell(1, 1)).toHaveFocus();
    tab(); expect(cell(1, 2)).toHaveFocus();
    key("Escape"); tab();
    expect(document.querySelector(".kct-body")).not.toContainElement(document.activeElement as HTMLElement);
    for (let i = 0; i < 12 && screen.getByRole("grid").contains(document.activeElement); i++) tab();
    expect(screen.getByRole("grid")).not.toContainElement(document.activeElement as HTMLElement);
    act(() => cell(1, 2).focus());
    key("Escape"); tab(true);
    expect(document.querySelector(".kct-body")).not.toContainElement(document.activeElement as HTMLElement);
  });

  it("goes to the bar with Tab once rows are ticked, along it with the arrows, and back with Escape, the ticks as they were", async () => {
    const t = makeTestCrm(); await people(t);
    key(" ", { shiftKey: true });
    const all = within(await screen.findByRole("toolbar", { name: "1 selected" })).getAllByRole("button");
    tab(); expect(all[0]).toHaveFocus();
    key("ArrowRight"); expect(all[1]).toHaveFocus();
    key("ArrowLeft"); key("ArrowLeft"); expect(all[all.length - 1]).toHaveFocus();
    key("Home"); expect(all[0]).toHaveFocus();
    key("Escape");
    expect(cell(1, 0)).toHaveFocus();
    expect(bar()).toBeInTheDocument();
    // Escape on the rows unticks them, and Tab leaves after that too
    key("Escape");
    await waitFor(() => expect(bar()).toBeNull());
    tab(); expect(document.querySelector(".kct-body")).not.toContainElement(document.activeElement as HTMLElement);
  });

  it("goes into the record beside with Space again, on with J, and comes back to the row it got to with Escape", async () => {
    const t = makeTestCrm(); await people(t);
    const [, second, third] = names();
    key(" ");
    await reading(second);
    expect(cell(1, 0)).toHaveFocus();
    key(" ");
    expect(panel()).toHaveFocus();
    key("j");
    await reading(third);
    await waitFor(() => expect(cell(2, 0)).toHaveAttribute("tabindex", "0"));
    // and again from something in the panel, which goes with the record it was about
    tab(); tab(); expect(document.activeElement).toHaveTextContent("Open page");
    key("k"); await reading(second);
    expect(panel()).toHaveFocus();
    key("j"); await reading(third);
    key("Escape");
    await waitFor(() => expect(panel()).toBeNull());
    expect(cell(2, 0)).toHaveFocus();
    // from the table it only closes, and Tab leaves after it
    key(" "); await reading(third);
    key("Escape");
    await waitFor(() => expect(panel()).toBeNull());
    expect(cell(2, 0)).toHaveFocus();
    tab(); expect(document.querySelector(".kct-body")).not.toContainElement(document.activeElement as HTMLElement);
  });

  it("goes round the page, the bar and the record with F6, and leaves the key alone when there's only the page", async () => {
    const t = makeTestCrm(); await people(t);
    expect(key("F6")).toBe(true);
    key(" "); await reading(names()[1]);
    key(" ", { shiftKey: true });
    await screen.findByRole("toolbar", { name: "1 selected" });
    expect(key("F6")).toBe(false); expect(bar()).toContainElement(document.activeElement as HTMLElement);
    key("F6"); expect(panel()).toHaveFocus();
    key("F6"); expect(cell(1, 0)).toHaveFocus();
    key("F6", { shiftKey: true }); expect(panel()).toHaveFocus();
    act(() => screen.getByRole("button", { name: "After" }).focus());
    key("F6"); expect(cell(1, 0)).toHaveFocus();
  });

  it("notices the record's own Close while rows are ticked, and doesn't open it again as you move", async () => {
    const t = makeTestCrm(); await people(t);
    key(" ", { shiftKey: true }); key(" ");
    fireEvent.click(within(await reading(names()[1])).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(panel()).toBeNull());
    expect(document.querySelector(".kct-row[data-peeked]")).toBeNull();
    key("ArrowDown");
    await new Promise((r) => window.setTimeout(r, 250));
    expect(panel()).toBeNull();
  });

  it("offers what a cell links to from the row's menu", async () => {
    const t = makeTestCrm(), { firm } = await people(t);
    const who = t.record(names()[1]), to = t.backend.space.records.get((who.values[firm.id] as Id[])[0])!.name;
    act(() => cell(1, 2).focus()); fireEvent.pointerDown(cell(1, 2), { button: 0 }); fireEvent.click(cell(1, 2));
    key("F10", { shiftKey: true });
    fireEvent.click(await screen.findByRole("menuitem", { name: `Open ${to}` }));
    expect(await reading(to)).toBeInTheDocument();
  });

  it("stays on the record you're reading when somebody deletes it, and says so", async () => {
    const t = makeTestCrm(); await people(t);
    const [, second, third] = names(), gone = t.record(second);
    key(" "); await reading(second);
    await act(async () => { await t.backend.deleteRecords([gone.id]); });
    await waitFor(() => expect(names()).not.toContain(second));
    await waitFor(() => expect(cell(1, 0)).toHaveFocus());                    // the row that took its place
    await settle(t);
    await new Promise((r) => window.setTimeout(r, 250));
    expect(panel()).toHaveTextContent(`“${second}” was deleted`);
    expect(names()[1]).toBe(third);
    // moving on is what changes it
    key("ArrowDown"); await reading(names()[2]);
  });
});

describe("an arrow, when you've only just come to the page", () => {
  it("steps into the table, or on to the first card of the board", async () => {
    const t = makeTestCrm(); await people(t);
    act(() => document.getElementById("main")!.focus());
    expect(key("ArrowDown")).toBe(false);
    expect(document.activeElement).toHaveAttribute("role", "rowheader");
    act(() => (document.activeElement as HTMLElement).blur());
    fireEvent.keyDown(document.body, { key: "ArrowRight" });
    expect(document.activeElement).toHaveAttribute("role", "rowheader");
    // not from a button or a box, nor with a key held, which mean something of their own
    act(() => screen.getByRole("button", { name: "Before" }).focus());
    expect(key("ArrowDown")).toBe(true);
    act(() => document.getElementById("main")!.focus());
    expect(key("ArrowDown", { altKey: true })).toBe(true);
    expect(document.getElementById("main")).toHaveFocus();
  });
  it("does so on a board", async () => {
    const t = makeTestCrm(); await deals(t);
    const first = document.querySelector<HTMLElement>('.kct-card[tabindex="0"]')!;
    act(() => document.getElementById("main")!.focus());
    key("ArrowDown");
    await waitFor(() => expect(first).toHaveFocus());
  });
});

describe("a board, by keyboard", () => {
  it("goes through what's on the card you're on, and no other card's links", async () => {
    const t = makeTestCrm(), { at } = await deals(t), first = inColumn(at)[0];
    const stops = () => [...document.querySelectorAll<HTMLElement>("[data-card] a")].filter((a) => a.tabIndex >= 0);
    await waitFor(() => expect(document.querySelectorAll("[data-card] a").length).toBeGreaterThan(3));
    expect(stops().every((a) => first.contains(a) || a.closest(".kct-cardwrap") === first.closest(".kct-cardwrap"))).toBe(true);
    key("ArrowDown");
    const second = inColumn(at)[1];
    await waitFor(() => expect(second).toHaveFocus());
    expect(stops().every((a) => a.closest(".kct-cardwrap") === second.closest(".kct-cardwrap"))).toBe(true);
  });

  it("gets to the bar and into the record beside as a table does", async () => {
    const t = makeTestCrm(), { at } = await deals(t), [first, second] = inColumn(at).map((c) => ({ id: c.dataset.card!, name: nameOn(c) }));
    key("x"); await screen.findByRole("toolbar", { name: "1 selected" });
    tab(); expect(bar()).toContainElement(document.activeElement as HTMLElement);
    key("Escape"); expect(card(first.id)).toHaveFocus();
    expect(bar()).toBeInTheDocument();
    key(" "); await reading(first.name);
    key(" "); expect(panel()).toHaveFocus();
    key("j"); await reading(second.name);
    key("Escape");
    await waitFor(() => expect(panel()).toBeNull());
    await waitFor(() => expect(card(second.id)).toHaveFocus());
  });

  it("stays on the record you're reading when somebody deletes it, with the keyboard on the next card down", async () => {
    const t = makeTestCrm(), { at } = await deals(t);
    key("ArrowDown");
    const [, second, third] = inColumn(at).map((c) => ({ id: c.dataset.card!, name: nameOn(c) }));
    await waitFor(() => expect(card(second.id)).toHaveFocus());
    key(" "); await reading(second.name);
    await act(async () => { await t.backend.deleteRecords([second.id]); });
    await waitFor(() => expect(card(second.id)).toBeNull());
    await waitFor(() => expect(card(third.id)).toHaveFocus());
    await new Promise((r) => window.setTimeout(r, 250));
    expect(panel()).toHaveTextContent(`“${second.name}” was deleted`);
    key("ArrowUp"); await reading(nameOn(inColumn(at)[0]));
  });

  it("puts a card down in a folded column with the keyboard on the strip that opens it, and goes on from there", async () => {
    const t = makeTestCrm(), stage = t.attr("deals", "stage"), ids = stage.config.options!.filter((o) => !o.archived).map((o) => o.id);
    await deals(t, { collapsedGroups: [ids[1]] });
    act(() => inColumn(ids[0])[0].focus());
    const id = document.activeElement!.getAttribute("data-card")!, strip = () => document.querySelector<HTMLElement>(`[data-colkey="${ids[1]}"] .kct-colshut`);
    const putDown = async () => { act(() => { window.dispatchEvent(new Event("blur")); }); await settle(t); };
    key("ArrowRight", { shiftKey: true });
    await waitFor(() => expect(card(id)).toHaveFocus());                         // it opens for as long as the card is in it
    await putDown();
    expect((await t.backend.recordsById([id]))[0].values[stage.id]).toBe(ids[1]);
    await waitFor(() => expect(strip()).toHaveFocus());
    key("ArrowRight", { shiftKey: true });
    await waitFor(() => expect(card(id)).toHaveFocus());
    expect(card(id).closest("[data-colkey]")).toHaveAttribute("data-colkey", ids[2]);
    key("ArrowLeft", { shiftKey: true });
    await putDown();
    await waitFor(() => expect(strip()).toHaveFocus());
    key("ArrowLeft");
    await waitFor(() => expect(document.activeElement!.closest("[data-colkey]")).toHaveAttribute("data-colkey", ids[0]));
    expect(document.activeElement).toHaveAttribute("data-card");
  });
  it("opens a folded column onto the card that was put down there", async () => {
    const t = makeTestCrm(), stage = t.attr("deals", "stage"), ids = stage.config.options!.filter((o) => !o.archived).map((o) => o.id);
    await deals(t, { collapsedGroups: [ids[1]] });
    act(() => inColumn(ids[0])[0].focus());
    const id = document.activeElement!.getAttribute("data-card")!;
    key("ArrowRight", { shiftKey: true });
    act(() => { window.dispatchEvent(new Event("blur")); }); await settle(t);
    await waitFor(() => expect(document.activeElement).toHaveClass("kct-colshut"));
    fireEvent.click(document.activeElement!);
    await waitFor(() => expect(card(id)).toHaveFocus());
  });
});

it("says how, in the table's own help and under ?", () => {
  const said = KEYS.flatMap((g) => g.rows).map((r) => r.keys);
  for (const k of ["F6", "⇧ F10", "Esc Tab"]) expect(said).toContain(k);
});
