import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// (late enough in a year for the year and its quarter to have something in them)
vi.hoisted(() => { vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-15T10:00:00Z") }); });
import { CrmError } from "../../data/backend";
import { makeTestCrm, type TestCrm } from "../../data/testkit";
import { useCrm } from "../../data/store";
import { crmPath, go, useCrmRoute } from "../../router";
import type { CrmRoute } from "../../contracts";
import type { CardResult } from "./chartMath";
import { Chart } from "./charts";
import { ACT, asShown, headlineLabel, headlines, onReport, PERIODS, shownName, withChanged, subtitle, suggestName, tidy, type CardConfig, type Draft } from "./config";
import { starterReports, TEMPLATES } from "./templates";
import { useCard } from "./useCard";

const overlays = { peekRecord: vi.fn(), addToList: vi.fn(), createRecord: vi.fn(), askAbout: vi.fn(), openAsk: vi.fn() };
vi.mock("../../shell/overlays", () => ({ useOverlays: () => overlays }));
import { ReportsPage } from "./ReportsPage";

let t: TestCrm;
function App() { const r = useCrmRoute(); return r.page === "reports" ? <ReportsPage route={r} /> : <p>Somewhere else</p>; }
const at = (r: CrmRoute) => { window.history.replaceState({}, "", crmPath(r)); };
async function dashboard(n = 3) {
  t = makeTestCrm();
  let made!: ReturnType<typeof starterReports>;
  const Peek = () => { made = starterReports(useCrm()); return null; };
  render(<Peek />, { wrapper: t.Wrapper }); cleanup();
  const d = await t.backend.saveDashboard({ name: "Sales", access: { workspace: 2, members: {} } });
  for (const [i, r] of made.slice(0, n).entries()) await t.backend.saveReport({ dashboardId: d.id, name: r.name, type: r.type, config: r.config, layout: { ...r.layout, position: i } });
  const boot = await t.backend.boot(t.workspaceId);
  expect(boot.dashboards.some((x) => x.id === d.id)).toBe(true);
  return { d, names: made.slice(0, n).map((r) => r.name) };
}
/** makeTestCrm hands the store the model as it first was: let it hear about the new dashboard */
const show = async (id?: string) => {
  at({ page: "reports", ...(id ? { id } : {}) });
  render(<App />, { wrapper: t.Wrapper });
  await act(async () => { await t.engine().crm().act.model(async () => null); });
};
const order = () => [...document.querySelectorAll<HTMLElement>("[data-report] h3")].map((n) => n.textContent);

beforeEach(() => { sessionStorage.clear(); localStorage.clear(); for (const f of Object.values(overlays)) f.mockReset(); });
afterEach(cleanup);

describe("a card that goes by linked records", () => {
  it("has no figure until they're all here, and then the right one", async () => {
    t = makeTestCrm();
    const via = [t.attr("people", "company").id], people = t.object("people").id, right = (await t.backend.records(people)).filter((p) => (p.values[via[0]!] as string[] | null)?.length).length;
    const config = { source: { objectId: people }, metric: { fn: "count" }, chart: "number", filter: { join: "and", items: [{ col: { attr: t.attr("companies", "name").id, via }, op: "not_empty" }] } } as unknown as CardConfig;
    const gate = t.backend.hold("recordsById"), seen: (number | null | undefined)[] = [];
    const Card = () => { const c = useCard({ type: "insight", config }); seen.push(c.result?.total); return <p>{c.state}: {String(c.result?.total ?? "none")}</p>; };
    let asked = false; void gate.reached.then(() => { asked = true; });
    render(<Card />, { wrapper: t.Wrapper });
    await waitFor(() => expect(asked).toBe(true));
    expect(screen.getByText("loading: none")).toBeInTheDocument();
    await act(async () => { gate.release(); });
    expect(await screen.findByText(`ready: ${right}`)).toBeInTheDocument();
    expect(new Set(seen.filter((n) => n != null))).toEqual(new Set([right]));
  });
});

describe("a report by a link somebody can't open", () => {
  it("has one group for all of them, and no name for it while they're still on their way", async () => {
    t = makeTestCrm();
    const people = t.object("people").id, company = t.attr("people", "company").id, read = t.backend.recordsById.bind(t.backend);
    const companies = new Set((await t.backend.records(t.object("companies").id)).map((r) => r.id));
    vi.spyOn(t.backend, "recordsById").mockImplementation(async (ids) => (await read(ids)).filter((r) => !companies.has(r.id)));
    const seen: string[][] = [], config = { source: { objectId: people }, metric: { fn: "count" }, chart: "bar", filter: null, groupBy: { attr: company } } as unknown as CardConfig;
    const Card = () => { const c = useCard({ type: "insight", config }), l = c.result?.categories.map((x) => x.label); if (l) seen.push(l); return <p>{l?.join(" | ") ?? "waiting"}</p>; };
    render(<Card />, { wrapper: t.Wrapper });
    expect(await screen.findByText(/Not shared with you/)).toBeInTheDocument();
    for (const l of seen) { expect(l.filter((x) => x === "Not shared with you")).toHaveLength(1); expect(l).not.toContain("Unnamed"); }
  });
});

describe("dashboards", () => {
  it("makes a first dashboard from the real model in one click, and opens it", async () => {
    t = makeTestCrm({ data: "empty" });
    at({ page: "reports" });
    render(<App />, { wrapper: t.Wrapper });
    fireEvent.click(await screen.findByRole("button", { name: "Make my first dashboard" }));
    expect(await screen.findByRole("button", { name: "Sales overview" })).toBeInTheDocument();
    await waitFor(() => expect(order().length).toBeGreaterThan(4));
    expect(window.location.pathname).toMatch(/\/reports\/.+/);
    const boot = await t.backend.boot(t.workspaceId);
    expect(await t.backend.reports(boot.dashboards[0].id)).toHaveLength(order().length);
  });
  it("moves a report with the keyboard and keeps the order", async () => {
    const { d, names } = await dashboard();
    await show(d.id);
    await waitFor(() => expect(order()).toEqual(names));
    fireEvent.keyDown(screen.getByRole("button", { name: new RegExp(`^Move ${names[0]}`) }), { key: "ArrowRight" });
    expect(order()).toEqual([names[1], names[0], names[2]]);
    await t.flush();
    const saved = (await t.backend.reports(d.id)).sort((a, b) => a.layout.position - b.layout.position).map((r) => r.name);
    expect(saved).toEqual([names[1], names[0], names[2]]);
  });
  it("puts a change back when it can't be saved", async () => {
    const { d, names } = await dashboard(1);
    await show(d.id);
    await screen.findByText(names[0]);
    t.backend.failNext("saveReport", new CrmError("OFFLINE", "You're offline."));
    fireEvent.click(screen.getByRole("button", { name: `More for ${names[0]}` }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /Duplicate/ }));
    expect(await screen.findByText("You're offline.")).toBeInTheDocument();
    expect(order()).toEqual(names);
  });
  it("a move that can't be saved says so once and goes back", async () => {
    const { d, names } = await dashboard();
    await show(d.id);
    await waitFor(() => expect(order()).toEqual(names));
    vi.spyOn(t.backend, "saveReport").mockRejectedValue(new CrmError("OFFLINE", "You're offline."));
    fireEvent.keyDown(screen.getByRole("button", { name: new RegExp(`^Move ${names[0]}`) }), { key: "ArrowRight" });
    expect(await screen.findAllByText("You're offline.")).toHaveLength(1);
    await waitFor(() => expect(order()).toEqual(names));
    expect(screen.getAllByText("You're offline.")).toHaveLength(1);
  });
  it("narrows every report to one person, says whose, and puts it back", async () => {
    const { d } = await dashboard();
    await show(d.id);
    const whose = await screen.findByLabelText("Whose, for every report");
    const them = t.engine().crm().members.find((m) => m.id !== t.engine().crm().me.id)!;
    fireEvent.change(whose, { target: { value: them.id } });
    await waitFor(() => expect(document.querySelectorAll(".kcg-card-title p")[0]).toHaveTextContent(them.name));
    fireEvent.click(screen.getByRole("button", { name: "Reset" }));
    expect(whose).toHaveValue("");
    expect(document.querySelectorAll(".kcg-card-title p")[0]).not.toHaveTextContent(them.name);
  });
  it("over another period or for one person, drops the target and the period's name, and keeps its own bars", async () => {
    const { d } = await dashboard(0), deals = t.object("deals").id, stage = t.attr("deals", "stage"), won = stage.config.options!.filter((o) => o.outcome === "won").map((o) => o.id);
    const base: CardConfig = { source: { objectId: deals }, filter: null, metric: { fn: "sum", col: { attr: t.attr("deals", "value").id } }, status: stage.id, stages: won, range: { unit: "year", n: 1, dir: "this" }, chart: "number" };
    const cards: [string, CardConfig][] = [["Won this year", { ...base, target: 500_000 }], ["Value won by month", { ...base, bucket: "month", chart: "table", wantsTarget: true }]];
    for (const [i, [name, config]] of cards.entries()) await t.backend.saveReport({ dashboardId: d.id, name, type: "stage_changed", config, layout: { w: 1, h: 1, position: i } });
    await show(d.id);
    expect(await screen.findByText(/% of £500k$/)).toBeInTheDocument();
    const cta = screen.getByRole("button", { name: "Set a target" }), period = screen.getByLabelText("Period for every report"), whose = screen.getByLabelText("Whose, for every report");
    // a guest can't open the CRM, so nothing's theirs
    expect(within(whose).getAllByRole("option").map((o) => o.textContent)).toEqual(expect.arrayContaining(["Everyone"]));
    for (const g of t.engine().crm().members.filter((m) => m.role === "guest")) expect(within(whose).queryByRole("option", { name: g.name })).toBeNull();
    fireEvent.change(period, { target: { value: "this-quarter" } });
    await waitFor(() => expect(order()).toEqual(["Won", "Value won by month"]));
    expect(document.querySelector(".kcg-card-title p")).toHaveTextContent("Deals · This quarter");
    await waitFor(() => expect(document.querySelectorAll(".kcg-table tbody tr")).toHaveLength(3));
    expect(screen.queryByText(/% of £500k$/)).toBeNull();
    // a target for each month still can be set; over this month the bars are days
    expect(cta).toBeInTheDocument();
    fireEvent.change(period, { target: { value: "last-month" } });
    await waitFor(() => expect(order()).toEqual(["Won", "Value won by day"]));
    expect(document.querySelector(".kcg-card-title p")).toHaveTextContent("Deals · Last month");
    expect(screen.queryByRole("button", { name: "Set a target" })).toBeNull();
    // its own period, chosen: the target's there again, until it's one person's
    fireEvent.change(period, { target: { value: "this-year" } });
    expect(await screen.findByText(/% of £500k$/)).toBeInTheDocument();
    expect(order()).toEqual(["Won this year", "Value won by month"]);
    fireEvent.change(whose, { target: { value: t.engine().crm().me.id } });
    await waitFor(() => expect(screen.queryByText(/% of £500k$/)).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "More for Won this year" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Change target" }));
    expect(await screen.findByText("It's for everyone, this year: it shows when that's what you're looking at.")).toBeInTheDocument();
  });
  it("a forecast says what should have closed before its first month, and opens it", async () => {
    const { d } = await dashboard(0), deals = t.object("deals").id, stage = t.attr("deals", "stage"), close = t.attr("deals", "close_date").id, value = t.attr("deals", "value").id;
    const open = stage.config.options!.filter((o) => (o.outcome ?? "open") === "open").map((o) => o.id), first = `${new Date().toLocaleDateString("en-CA", { timeZone: "Europe/London" }).slice(0, 7)}-01`;
    const { saved: [a, b] } = await t.backend.saveRecords(deals, [{ values: { [t.attr("deals", "name").id]: "Late one", [stage.id]: open[0], [value]: 40_000, [close]: "2020-05-05" } }, { values: { [t.attr("deals", "name").id]: "This month's", [stage.id]: open[0], [value]: 1_000, [close]: first } }]);
    const late = (await t.backend.records(deals)).filter((r) => open.includes(r.values[stage.id] as string) && r.values[close] && (r.values[close] as string) < first), sum = late.reduce((n, r) => n + ((r.values[value] as number) ?? 0), 0);
    expect(late.map((r) => r.id)).toContain(a.id); expect(late.map((r) => r.id)).not.toContain(b.id);
    await t.backend.saveReport({ dashboardId: d.id, name: "Forecast", type: "insight", config: { source: { objectId: deals }, filter: { join: "and", items: [{ col: { attr: stage.id }, op: "any_of", value: open }] }, metric: { fn: "sum", col: { attr: value } }, groupBy: { attr: close }, bucket: "month", range: { unit: "month", n: 6, dir: "next" }, chart: "bar" }, layout: { w: 1, h: 1, position: 0 } });
    await show(d.id);
    const line = await screen.findByRole("button", { name: new RegExp(`^Expected close before \\w+ \\d{4}: £[\\d.,]+[km]?, ${late.length} deals?$`) });
    fireEvent.click(line);
    const panel = await screen.findByRole("complementary");
    expect(await within(panel).findByText("Late one")).toBeInTheDocument();
    expect(within(panel).queryByText("This month's")).toBeNull();
    expect(panel.querySelectorAll("li")).toHaveLength(late.length);
    expect(sum).toBeGreaterThanOrEqual(40_000);
  });
  it("says why a report is empty: nothing there yet, no date or amount to go by, or nothing its filter lets in", async () => {
    t = makeTestCrm({ data: "empty" });
    at({ page: "reports" });
    render(<App />, { wrapper: t.Wrapper });
    fireEvent.click(await screen.findByRole("button", { name: "Make my first dashboard" }));
    const says = (name: string) => screen.getByRole("heading", { level: 3, name }).closest("article")!.querySelector(".kcg-empty")?.textContent;
    await waitFor(() => expect(says("Forecast, weighted by stage")).toBe("No deals yet."), { timeout: 3000 });
    const deals = t.object("deals").id, name = t.attr("deals", "name").id, stage = t.attr("deals", "stage"), open = stage.config.options!.find((o) => (o.outcome ?? "open") === "open")!.id;
    await act(async () => { await t.engine().crm().act.saveRecords(deals, [{ values: { [name]: "Just a name", [stage.id]: open } }]); await t.flush(); });
    await waitFor(() => expect(says("Forecast, weighted by stage")).toBe("The one deal this counts has no “Expected close” yet."));
    expect(says("Pipeline by stage")).toBe("The one deal this counts has no “Value” yet.");
    expect(says("Win rate")).toBe("No deals match “Stage is Won or Lost” yet.");
    expect(says("Won per month")).toBe("Nothing in this period yet.");
    const [only] = await t.backend.records(deals);
    await act(async () => { await t.engine().crm().act.setValue({ record: only, entry: null }, t.attr("deals", "close_date").id, "2001-01-01"); await t.flush(); });
    await waitFor(() => expect(says("Forecast, weighted by stage")).toBe("The one deal this counts has no “Value” yet."));
  });
  it("keeps the period and the person when you come back to it", async () => {
    const { d } = await dashboard();
    await show(d.id);
    fireEvent.change(await screen.findByLabelText("Whose, for every report"), { target: { value: t.engine().crm().me.id } });
    cleanup();
    await show(d.id);
    expect(await screen.findByLabelText("Whose, for every report")).toHaveValue(t.engine().crm().me.id);
    fireEvent.click(screen.getByRole("button", { name: "Reset" }));
    expect(screen.getByLabelText("Whose, for every report")).toHaveValue("");
  });
  it("each dashboard's card has its headline figures, the same as on the dashboard, over the names", async () => {
    const { names, d } = await dashboard(4);
    await show();
    const card = await waitFor(() => { const a = document.querySelector<HTMLElement>(`a.kcg-tile-link[href$="${d.id}"]`); expect(a).toBeTruthy(); return a!; });
    await waitFor(() => expect(card.querySelectorAll(".kcg-tile-fig b")).toHaveLength(2));
    await waitFor(() => expect(card.querySelector(".kcg-tile-fig b")!.textContent).toMatch(/\d/));
    expect(within(card).getAllByText(names[1]).length).toBeGreaterThan(0);
    const figure = [...card.querySelectorAll(".kcg-tile-fig")].find((f) => f.textContent!.includes("Win rate"))!.querySelector("b")!.textContent!;
    cleanup();
    await show(d.id);
    await waitFor(() => expect([...document.querySelectorAll(".kcg-number-value")].map((x) => x.textContent!.trim())).toContain(figure));
  });
  it("a report can be asked about", async () => {
    const { d, names } = await dashboard(1);
    await show(d.id);
    fireEvent.click(await screen.findByRole("button", { name: `More for ${names[0]}` }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Ask about this report" }));
    const reportId = (await t.backend.reports(d.id))[0].id, me = t.engine().crm().me.id;
    expect(overlays.openAsk).toHaveBeenCalledWith({ context: { page: "reports", reportId } });
    // over the dashboard's own period, for one person: the question is about the figures as they're shown
    fireEvent.change(screen.getByLabelText("Period for every report"), { target: { value: "this-quarter" } });
    fireEvent.change(screen.getByLabelText("Whose, for every report"), { target: { value: me } });
    fireEvent.click(screen.getByRole("button", { name: `More for ${names[0]}` }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Ask about this report" }));
    expect(overlays.openAsk).toHaveBeenLastCalledWith({ context: { page: "reports", reportId, range: { unit: "quarter", n: 1, dir: "this" }, who: me } });
  });
  it("deleting a report waits for Undo", async () => {
    const { d, names } = await dashboard(2);
    await show(d.id);
    await screen.findByText(names[1]);
    const del = vi.spyOn(t.backend, "deleteReport");
    fireEvent.click(screen.getByRole("button", { name: `More for ${names[0]}` }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /Delete/ }));
    expect(order()).toEqual([names[1]]);
    expect(del).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /Undo/ }));
    expect(order()).toEqual(names);
    expect(del).not.toHaveBeenCalled();
  });
  it("one deleted just before the page closed is finished next time, and the rest still load", async () => {
    const { d, names } = await dashboard(3);
    const rs = (await t.backend.reports(d.id)).sort((a, b) => a.layout.position - b.layout.position), boot = await t.backend.boot(t.workspaceId);
    localStorage.setItem(`kanbo-crm-deleting:reports:${t.workspaceId}:${boot.me.id}`, JSON.stringify([rs[0].id]));
    await show(d.id);
    await waitFor(() => expect(order()).toEqual(names.slice(1)));
    expect(await t.backend.reports(d.id)).toHaveLength(2);
  });
  it("a list's history includes changes to the records on it, not only to its entries", async () => {
    t = makeTestCrm();
    const list = (await t.backend.boot(t.workspaceId)).lists[0]!;
    const d = await t.backend.saveDashboard({ name: "Lists", access: { workspace: 2, members: {} } });
    await t.backend.saveReport({ dashboardId: d.id, name: "Size of the list", type: "historical", config: { source: { listId: list.id }, filter: null, metric: { fn: "count" }, bucket: "month", range: { unit: "month", n: 6, dir: "last" }, chart: "line" }, layout: { w: 1, h: 1, position: 0 } });
    const changes = vi.spyOn(t.backend, "changes");
    await show(d.id);
    await waitFor(() => expect(changes).toHaveBeenCalled());
    expect(changes.mock.calls.every(([q]) => q.objectId === list.objectId && !q.listId)).toBe(true);
  });
  it("a copy lands beside its original, and stays there", async () => {
    const { d, names } = await dashboard();
    await show(d.id);
    await waitFor(() => expect(order()).toEqual(names));
    fireEvent.click(screen.getByRole("button", { name: `More for ${names[0]}` }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /Duplicate/ }));
    await waitFor(() => expect(order()).toEqual([names[0], `${names[0]} copy`, names[1], names[2]]));
    await waitFor(async () => expect((await t.backend.reports(d.id)).sort((a, b) => a.layout.position - b.layout.position).map((r) => r.name)).toEqual([names[0], `${names[0]} copy`, names[1], names[2]]));
  });
  it("a report on something they can't see says so, and can't be pointed elsewhere", async () => {
    t = makeTestCrm({ role: "member" });
    const d = await t.backend.saveDashboard({ name: "Shared", access: { workspace: 2, members: {} } });
    await t.backend.saveReport({ dashboardId: d.id, name: "Hidden one", type: "insight", config: { source: { objectId: "not-theirs" }, filter: null, metric: { fn: "count" }, chart: "number" }, layout: { w: 1, h: 1, position: 0 } });
    await show(d.id);
    expect(await screen.findByText(/You don't have access to what this report counts/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Choose something else" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Hidden one" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "More for Hidden one" }));
    expect(await screen.findByRole("menuitem", { name: /Delete/ })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: /Edit report/ })).not.toBeInTheDocument();
  });
  it("two people changing one report: what each left alone stays, and the same thing changed twice is said, not lost", async () => {
    const { d, names } = await dashboard(1);
    const read = async () => (await t.backend.reports(d.id))[0]!, open = async (name: string) => { fireEvent.click(await screen.findByRole("button", { name: `More for ${name}` })); fireEvent.click(await screen.findByRole("menuitem", { name: /Edit report/ })); return screen.findByLabelText("Report name"); };
    const first = await read(), range = { unit: "month", n: 3, dir: "last" } as const;
    await show(d.id);
    // a teammate changes its dates while this one gives it a name
    fireEvent.change(await open(names[0]!), { target: { value: "Board number" } });
    await t.backend.saveReport({ id: first.id, dashboardId: d.id, config: { ...first.config, range } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(async () => expect(await read()).toMatchObject({ name: "Board number", config: { range } }));
    // both give it a name: nothing is saved until this one says so
    fireEvent.change(await open("Board number"), { target: { value: "Mine" } });
    await t.backend.saveReport({ id: first.id, dashboardId: d.id, name: "Theirs" });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Somebody else changed this report while you had it open.");
    expect((await read()).name).toBe("Theirs");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(async () => expect((await read()).name).toBe("Mine"));
  });
  it("a setting changed from a card's menu goes on the report as it is now", () => {
    const was = { chart: "number", target: null, range: { unit: "month", n: 1 } } as unknown as CardConfig, theirs = { ...was, range: { unit: "month", n: 6 } } as unknown as CardConfig;
    expect(withChanged(was, { ...was, target: 40 }, theirs)).toEqual({ ...theirs, target: 40 });
    const made = (config: CardConfig, name = "A") => ({ name, type: "insight" as const, config });
    expect(onReport(made(was), made({ ...was, target: 1 }), made(theirs))).toMatchObject({ clash: true });
    expect(onReport(made(was), made(theirs), made(theirs))).toMatchObject({ clash: false, config: theirs });
  });
  it("a teammate's change to a report shows when the window is come back to", async () => {
    const { d, names } = await dashboard(2);
    await show(d.id);
    await waitFor(() => expect(order()).toEqual(names));
    const [r] = (await t.backend.reports(d.id)).sort((a, b) => a.layout.position - b.layout.position);
    await t.backend.saveReport({ id: r.id, dashboardId: d.id, name: "Renamed by Sam" });
    expect(order()).toEqual(names);
    act(() => { window.dispatchEvent(new Event("focus")); });
    await waitFor(() => expect(order()).toEqual(["Renamed by Sam", names[1]]));
  });
  it("someone who can only look gets no way to change it", async () => {
    const { d, names } = await dashboard(1);
    await t.backend.saveDashboard({ id: d.id, access: { workspace: 1, members: {} } });
    const boot = await t.backend.boot(t.workspaceId);
    t.backend.space.me.role = "member";
    expect(boot.dashboards.length).toBeGreaterThan(0);
    const other = makeTestCrm({ role: "member" });
    const od = await other.backend.saveDashboard({ name: "Theirs", access: { workspace: 1, members: {} } });
    Object.assign(other.backend.space.dashboards.get(od.id)!, { createdBy: "someone-else", access: { workspace: 1, members: { "someone-else": 3 } } });
    const r = (await t.backend.reports(d.id))[0];
    await other.backend.saveReport({ dashboardId: od.id, name: r.name, type: r.type, config: r.config, layout: r.layout }).catch(() => {});
    t = other;
    await show(od.id);
    expect(screen.queryByRole("button", { name: "Add report" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: new RegExp(`^Move ${names[0]}`) })).not.toBeInTheDocument();
  });
});

describe("making a report", () => {
  it("names itself, saves with the choices made, and lands on the dashboard", async () => {
    const { d } = await dashboard(1);
    await show(d.id);
    fireEvent.click(await screen.findByRole("button", { name: "Add report" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Make your own" }));
    const name = await screen.findByRole("textbox", { name: "Report name" });
    const first = (name as HTMLInputElement).value;
    expect(first).not.toBe("");
    fireEvent.click(screen.getByRole("radio", { name: "Funnel" }));
    expect((name as HTMLInputElement).value).not.toBe(first);
    fireEvent.change(name, { target: { value: "Where deals stop" } });
    fireEvent.click(screen.getByRole("button", { name: "Add to dashboard" }));
    await waitFor(() => expect(order()).toContain("Where deals stop"));
    const saved = (await t.backend.reports(d.id)).find((r) => r.name === "Where deals stop")!;
    expect(saved.type).toBe("funnel");
    expect(saved.config.status).toBeTruthy();
    expect(saved.layout.position).toBe(1);
  });
  it("keeps what was made when the save fails", async () => {
    const { d } = await dashboard(1);
    await show(d.id);
    fireEvent.click(await screen.findByRole("button", { name: "Add report" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Make your own" }));
    fireEvent.change(await screen.findByRole("textbox", { name: "Report name" }), { target: { value: "Mine" } });
    t.backend.failNext("saveReport", new CrmError("OFFLINE", "You're offline."));
    fireEvent.click(screen.getByRole("button", { name: "Add to dashboard" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("You're offline.");
    expect(screen.getByRole("textbox", { name: "Report name" })).toHaveValue("Mine");
  });
  it.each([["Over time", "historical"], ["Funnel", "funnel"]])("compares %s with the period before", async (label, type) => {
    const { d } = await dashboard(1);
    await show(d.id);
    fireEvent.click(await screen.findByRole("button", { name: "Add report" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Make your own" }));
    fireEvent.click(await screen.findByRole("radio", { name: label }));
    if (type === "funnel") fireEvent.change(screen.getByRole("combobox", { name: "Period" }), { target: { value: [...(screen.getByRole("combobox", { name: "Period" }) as HTMLSelectElement).options].find((o) => o.text === "Last 6 months")!.value } });
    fireEvent.click(await screen.findByRole("switch", { name: "Compare with the period before" }));
    fireEvent.click(screen.getByRole("button", { name: "Show as a table" }));
    expect(await screen.findByRole("columnheader", { name: "Before" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Add to dashboard" }));
    await waitFor(async () => { const saved = (await t.backend.reports(d.id)).find((r) => r.type === type); expect(saved?.config.compare).toBe(true); });
  });
  it("asks before leaving with changes", async () => {
    const { d } = await dashboard(1);
    await show(d.id);
    fireEvent.click(await screen.findByRole("button", { name: "Add report" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Make your own" }));
    fireEvent.change(await screen.findByRole("textbox", { name: "Report name" }), { target: { value: "Mine" } });
    act(() => go({ page: "home" }));
    expect(screen.queryByText("Somewhere else")).not.toBeInTheDocument();
    fireEvent.click(await screen.findByRole("button", { name: "Leave" }));
    expect(await screen.findByText("Somewhere else")).toBeInTheDocument();
  });
});

describe("reading a dashboard", () => {
  it("leaves an untouched new report without asking", async () => {
    const { d } = await dashboard(1);
    await show(d.id);
    fireEvent.click(await screen.findByRole("button", { name: "Add report" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Make your own" }));
    await screen.findByRole("textbox", { name: "Report name" });
    act(() => go({ page: "home" }));
    expect(await screen.findByText("Somewhere else")).toBeInTheDocument();
  });
  it("shows the records behind a value, biggest first, and opens one", async () => {
    const { d } = await dashboard(1);
    await show(d.id);
    const chart = await waitFor(() => { const el = document.querySelector<SVGElement>(".kcg-hit"); if (!el) throw new Error("no chart yet"); return el; });
    fireEvent.click(chart);
    const panel = await screen.findByRole("complementary");
    const rows = await waitFor(() => { const all = [...panel.querySelectorAll<HTMLElement>("li button")]; expect(all.length).toBeGreaterThan(1); return all; });
    const worth = rows.map((r) => Number(/£([\d,]+)/.exec(r.textContent ?? "")?.[1].replace(/,/g, "") ?? NaN)).filter((n) => !Number.isNaN(n));
    expect(worth.length).toBeGreaterThan(1);
    expect(worth).toEqual([...worth].sort((a, b) => b - a));
    fireEvent.click(rows[0]);
    expect(overlays.peekRecord).toHaveBeenCalledTimes(1);
    expect(overlays.peekRecord.mock.calls[0][1]).toHaveLength(rows.length);
  });
  it("counts every call, not only the newest few hundred, and finds who they were with when asked", async () => {
    const { d } = await dashboard(0), day = 86_400_000, config: CardConfig = { source: { objectId: t.object("people").id }, filter: null, metric: { fn: "count" }, activity: true, groupBy: { attr: ACT.kind }, range: { unit: "day", n: 30, dir: "last" }, chart: "table" };
    await t.backend.saveReport({ dashboardId: d.id, name: "Activity", type: "insight", config, layout: { w: 1, h: 1, position: 0 } });
    const [a, b] = await t.backend.records(t.object("companies").id);
    for (let i = 0; i < 1300; i++) await t.backend.logActivity({ kind: "call", at: new Date(Date.now() - (i + 1) * 60_000).toISOString(), title: "Rang", body: "", outcome: null, recordIds: [i % 2 ? a.id : b.id] });
    const calls = (await t.backend.everything("interactions")).filter((i) => i.kind === "call" && Date.parse(i.at) > Date.now() - 29 * day && Date.parse(i.at) < Date.now()).length;
    expect(calls).toBeGreaterThanOrEqual(1300);
    const asked = vi.spyOn(t.backend, "activityRecords");
    await show(d.id);
    fireEvent.click(await screen.findByRole("button", { name: new RegExp(`^${calls.toLocaleString("en-GB")}`) }));
    expect(asked).toHaveBeenCalledTimes(1);
    const panel = await screen.findByRole("complementary");
    expect(await within(panel).findByText(a.name)).toBeInTheDocument();
    expect(within(panel).getByText(b.name)).toBeInTheDocument();
    expect(panel).toHaveTextContent(`${calls.toLocaleString("en-GB")} · with `);
  });
  it("presents one report at a time, by arrow, and Escape ends it", async () => {
    const { d, names } = await dashboard();
    await show(d.id);
    fireEvent.click(await screen.findByRole("button", { name: "Present" }));
    const slide = await screen.findByRole("dialog", { name: "Presenting Sales" });
    expect(within(slide).getByRole("heading", { level: 2 })).toHaveTextContent(names[0]);
    fireEvent.keyDown(slide, { key: "ArrowRight" });
    expect(within(slide).getByRole("heading", { level: 2 })).toHaveTextContent(names[1]);
    fireEvent.keyDown(slide, { key: "ArrowLeft" });
    expect(within(slide).getByRole("heading", { level: 2 })).toHaveTextContent(names[0]);
    fireEvent.keyDown(document.activeElement ?? slide, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Presenting Sales" })).not.toBeInTheDocument());
  });
});

describe("the model behind reports", () => {
  const withCrm = (f: (crm: ReturnType<typeof useCrm>) => void) => { t = makeTestCrm(); const X = () => { f(useCrm()); return null; }; render(<X />, { wrapper: t.Wrapper }); };
  it("says what it counts: names, periods and the choices that go with each kind", () => withCrm((crm) => {
    const deals = crm.objects.find((o) => o.slug === "deals")!, attr = (s: string) => crm.attrsOf({ objectId: deals.id }).find((x) => x.slug === s)!.id;
    const base: CardConfig = { source: { objectId: deals.id }, filter: null, metric: { fn: "count" }, chart: "bar", range: { unit: "month", n: 12, dir: "last" } };
    const moved = tidy(crm, "stage_changed", base);
    expect(suggestName(crm, "stage_changed", moved)).toBe("Deals moved to Won");
    expect(subtitle(crm, { type: "stage_changed", config: moved })).toBe("Deals · Last 12 calendar months");
    expect(subtitle(crm, { type: "stage_changed", config: { ...moved, chart: "number" } })).toBe("Deals · Last 12 months");
    const byOwner = tidy(crm, "stage_changed", { ...base, groupBy: { attr: attr("owner") } });
    expect(byOwner.groupBy).toEqual({ attr: attr("owner") });
    expect(suggestName(crm, "stage_changed", byOwner)).toBe("Deals moved to Won by owner");
    expect(tidy(crm, "stage_changed", { ...base, groupBy: { attr: attr("stage") } }).groupBy).toBeNull();
    expect(tidy(crm, "funnel", { ...base, segmentBy: { attr: attr("owner") }, chart: "funnel" }).segmentBy).toEqual({ attr: attr("owner") });
    expect(tidy(crm, "insight", { ...base, groupBy: { attr: attr("owner") }, segmentBy: { attr: attr("owner") } }).segmentBy).toBeNull();
  }));
  it("takes number cards for a dashboard's headlines first, and never the same figure twice", () => withCrm((crm) => {
    const deals = crm.object("deals")!.id, base: CardConfig = { source: { objectId: deals }, filter: null, metric: { fn: "count" }, chart: "bar" };
    const r = (name: string, more: Partial<CardConfig>, type: "insight" | "funnel" = "insight") => ({ name, type, config: { ...base, ...more } });
    const list = [r("By owner", { groupBy: { attr: "a" } }), r("By stage", { groupBy: { attr: "b" }, chart: "pie" }), r("Funnel", { chart: "funnel" }, "funnel"), r("Average", { metric: { fn: "avg", col: { attr: "v" } } }), r("Total", { chart: "number", metric: { fn: "sum", col: { attr: "v" } } })];
    expect(headlines(list).map((x) => x.name)).toEqual(["By owner", "Total"]);
    expect(headlines(list.slice(2, 4))).toEqual([]);
    expect(headlineLabel(crm, list[0])).toBe(crm.object("deals")!.plural);
  }));
  it("offers whole periods gone by, and names a report for the period it's showing", () => withCrm((crm) => {
    expect(PERIODS.filter((p) => p.range && "dir" in p.range && p.range.dir === "previous").map((p) => p.label)).toEqual(["Last week", "Last month", "Last quarter", "Last year"]);
    const deals = crm.object("deals")!.id, own: CardConfig = { source: { objectId: deals }, filter: null, metric: { fn: "count" }, range: { unit: "year", n: 1, dir: "this" }, bucket: "month", chart: "bar", groupBy: { attr: "$created_at" } };
    const over = (name: string, id: string) => { const r: Pick<Draft, "name" | "type" | "config"> = { name, type: "insight", config: own }; return shownName(crm, r, asShown(crm, r, PERIODS.find((p) => p.id === id)!.range, null)); };
    expect(["Won this year", "Won in the last 12 months", "Won (this year)", "Won this year by owner", "This year's wins", "Won", "Last year vs this year"].map((n) => over(n, "this-quarter"))).toEqual(["Won", "Won", "Won", "Won by owner", "Wins", "Won", "Last year vs this year"]);
    expect(["Value won by month", "Monthly wins, this year", "Won per month"].map((n) => over(n, "last-month"))).toEqual(["Value won by day", "Daily wins", "Won per day"]);
    expect(["Value won by month", "Won this year"].map((n) => over(n, "this-year"))).toEqual(["Value won by month", "Won this year"]);
    expect(over("This year", "this-month")).toBe("Deals by day");
  }));
  it("time in a stage is only measured as it is now", () => withCrm((crm) => {
    const c: CardConfig = { source: { objectId: crm.object("deals")!.id }, filter: null, metric: { fn: "avg", col: { attr: "$since:x" } }, chart: "number" };
    expect(tidy(crm, "insight", c).metric).toEqual(c.metric);
    const stage = crm.attrsOf({ objectId: crm.object("deals")!.id }).find((a) => a.type === "status")!;
    expect(suggestName(crm, "insight", { ...c, metric: { fn: "avg", col: { attr: `$since:${stage.id}` } } })).toBe(`Average time in ${stage.title.toLowerCase()}`);
    expect(tidy(crm, "historical", c).metric).toEqual({ fn: "count" });
  }));
  it("every template it offers is complete for this workspace", () => withCrm((crm) => {
    const made = TEMPLATES.map((x) => x.make(crm)).filter((x) => !!x);
    expect(made.length).toBeGreaterThan(7);
    for (const d of made) {
      expect(d!.name).toBeTruthy();
      expect(tidy(crm, d!.type, d!.config)).toEqual(d!.config);
      expect(suggestName(crm, d!.type, d!.config)).not.toMatch(/undefined|null/);
    }
  }));
  it("a report pointing at things since deleted is put right, not broken", () => withCrm((crm) => {
    const lost: CardConfig = { source: { objectId: crm.object("deals")!.id }, filter: null, metric: { fn: "sum", col: { attr: "gone" } }, groupBy: { attr: "gone" }, status: "gone", stages: ["x"], chart: "funnel" };
    for (const type of ["insight", "historical", "funnel", "time_in_stage", "stage_changed"] as const) {
      const c = tidy(crm, type, lost);
      expect(() => suggestName(crm, type, c)).not.toThrow();
      if (type === "funnel") expect(crm.attr(c.status!)?.type).toBe("status");
    }
  }));
});

describe("charts", () => {
  const data: CardResult = {
    kind: "categories", categories: [{ key: "a", label: "Lead" }, { key: "b", label: "Won" }], segments: [{ key: "x", label: "Ann" }, { key: "y", label: "Bo" }],
    values: [[1, 2], [3, 4]], recordIds: [[["r1"], ["r2"]], [["r3"], ["r4"]]], total: 10, format: { type: "number" }, additive: true,
  };
  it("can be read and used from the keyboard, with one Tab stop", () => {
    const pick = vi.fn();
    const { container } = render(<Chart data={data} chart="stacked" title="Deals by stage" onPick={pick} />);
    const stops = [...container.querySelectorAll<HTMLElement | SVGElement>("svg [tabindex='0'], svg[tabindex='0']")];
    expect(stops).toHaveLength(1);
    act(() => { (stops[0] as HTMLElement).focus(); });
    fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
    fireEvent.keyDown(document.activeElement!, { key: "Enter" });
    expect(pick).toHaveBeenCalledTimes(1);
    expect(pick.mock.calls[0][0].ids.length).toBeGreaterThan(0);
  });
  it("keeps the scale in view when there are more bars than fit, and only then", () => {
    const n = 30, many: CardResult = { ...data, categories: Array.from({ length: n }, (_, i) => ({ key: `k${i}`, label: `Row ${i}` })), values: data.segments.map(() => Array.from({ length: n }, (_, i) => i + 1)), recordIds: data.segments.map(() => Array.from({ length: n }, () => [])) };
    const big = render(<Chart data={many} chart="bar" title="Deals by owner" />), axis = big.container.querySelector(".kcg-plot[data-scroll] > .kcg-axis")!;
    const said = [...axis.querySelectorAll("text")].map((x) => x.textContent);
    expect(said.length).toBeGreaterThan(1);
    expect(said[0]).toBe("0");
    big.unmount();
    expect(render(<Chart data={data} chart="bar" title="Deals by owner" />).container.querySelector(".kcg-axis")).toBeNull();
  });
  it("hides a series from the legend, and always keeps one", () => {
    render(<Chart data={data} chart="stacked" title="Deals by stage" />);
    const legend = screen.getAllByRole("button").filter((b) => b.hasAttribute("aria-pressed"));
    expect(legend).toHaveLength(2);
    fireEvent.click(legend[0]);
    expect(legend[0]).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(legend[1]);
    expect(legend.some((b) => b.getAttribute("aria-pressed") === "true")).toBe(true);
  });
  it("has the same numbers as a table", () => {
    render(<Chart data={data} chart="bar" title="Deals by stage" asTable />);
    const row = screen.getByRole("row", { name: /Lead/ });
    expect(within(row).getAllByRole("cell").map((c) => c.textContent)).toEqual(expect.arrayContaining(["1", "3"]));
  });
  it("draws every kind of chart from an empty or odd result without breaking", () => {
    const odd: CardResult[] = [
      { ...data, categories: [], values: [[], []], recordIds: [[], []], total: null },
      { ...data, values: [[null, null], [null, null]], total: null },
      { ...data, values: [[-5, 2], [3, -1]] },
      { ...data, kind: "number", categories: [], segments: [{ key: "", label: "" }], values: [[null]], recordIds: [[[]]], total: null },
    ];
    for (const d of odd) for (const chart of ["bar", "stacked", "line", "pie", "number", "funnel", "table", "map"] as const) {
      const { container, unmount } = render(<Chart data={d} chart={chart} title="x" />);
      expect(container.innerHTML).not.toMatch(/NaN|Infinity|undefined/);
      unmount();
    }
  });
});
