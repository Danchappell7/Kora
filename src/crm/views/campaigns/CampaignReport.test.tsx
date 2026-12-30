/* The report as somebody reads it: over the demo's own campaigns, and over reports made up for what the demo doesn't have. */
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Campaign, CampaignSetup, Report, ReportPerson, Totals } from "../../../../supabase/functions/_shared/campaigns/types";
import { loadAllChunks } from "../../../lib/lazyLoad";
import { CrmError } from "../../data/backend";
import { makeTestCrm, type TestCrm } from "../../data/testkit";
import { user } from "../email/testUser";
import { CampaignReport } from "./CampaignReport";

const { downloaded } = vi.hoisted(() => ({ downloaded: vi.fn() }));
vi.mock("../reports/exporting", async (real) => ({ ...(await real<object>()), downloadCsv: downloaded }));

beforeAll(loadAllChunks, 60_000);
beforeEach(() => { downloaded.mockClear(); window.history.replaceState({}, "", "/crm/campaigns/2"); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });
const HOUR = 3_600_000, ago = (ms: number) => new Date(Date.now() - ms).toISOString(), at = () => window.location.pathname;
const NONE: Totals = { people: 0, queued: 0, sending: 0, sent: 0, skipped: 0, failed: 0, unsure: 0, opened: 0, clicked: 0, unsubscribed: 0, complained: 0, dead: 0, refused: 0, soft: 0, held: 0, opens: 0, clicks: 0 };
const person = (n: number, p: Partial<ReportPerson> = {}): ReportPerson => ({ contactId: n, email: `p${n}@acme.example`, firstName: "P", lastName: String(n), at: "2026-12-13T10:27:00Z", detail: null, ...p });

/** campaign 2 of the demo, changed as given: it answers every report and the list */
async function made(t: Partial<Totals>, c: Partial<Campaign> = {}, r: Partial<Report> = {}, people: ReportPerson[] = [], opts = {}) {
  const crm = makeTestCrm(opts), real = await crm.backend.mktReport(2), setup = await crm.backend.mktSetup();
  const now: { report: Report } = { report: { ...real, ...r, campaign: { ...real.campaign, ...c }, totals: { ...NONE, ...t } } };
  const ask = vi.spyOn(crm.backend, "mktReport").mockImplementation(async () => now.report);
  const list = vi.spyOn(crm.backend, "mktReportPeople").mockImplementation(async (_id, _what, after, limit = 100) => people.filter((p) => p.contactId > (after ?? 0)).slice(0, limit));
  return { crm, setup, now, ask, list };
}
const show = (x: { crm: TestCrm; setup: CampaignSetup }, setup: Partial<CampaignSetup> = {}) => render(<CampaignReport id={2} setup={{ ...x.setup, ...setup }} />, { wrapper: x.crm.Wrapper });
const figure = (name: string) => { const dt = within(screen.getByRole("region", { name: "Results" })).getByText(new RegExp(`^${name}`), { selector: "dt" }); return dt.closest("div")!.textContent; };
const part = (name: string) => screen.getByRole("region", { name });

describe("a campaign that has gone", () => {
  it("says what happened, out of whom, when, and what they pressed", async () => {
    const crm = makeTestCrm(), r = await crm.backend.mktReport(2), t = r.totals; show({ crm, setup: await crm.backend.mktSetup() });
    await screen.findByRole("region", { name: "Results" });
    expect(figure("Delivered")).toContain(`of ${t.sent.toLocaleString("en-GB")} sent`); expect(figure("Opened")).toMatch(/estimate/); expect(figure("Clicked")).toContain(`${t.clicked.toLocaleString("en-GB")} of`);
    // the chart, and the same numbers as a table
    expect(within(part("The first 48 hours")).getByRole("group", { name: /by the hour\. Line chart/ })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "As a table" }));
    expect(within(part("The first 48 hours")).getAllByRole("row").length).toBeGreaterThan(40);
    // most pressed first
    const people = within(part("Links")).getAllByRole("row").slice(1).map((x) => Number(within(x).getAllByRole("cell")[0]!.textContent!.replace(/,/g, "")));
    expect(people).toEqual([...people].sort((a, b) => b - a)); expect(people[0]).toBe(Math.max(...r.links.map((l) => l.people)));
    expect(part("Left out, and why")).toHaveTextContent(/people have unsubscribed/);
  });
  it("a link that a browser shouldn't follow is only words", async () => {
    show(await made({ people: 1, sent: 1, clicked: 1 }, {}, { links: [{ n: 1, url: "javascript:alert(1)", people: 1, clicks: 1, offAt: null }, { n: 2, url: "https://www.northwind.example/a?utm_source=k", people: 0, clicks: 0, offAt: null }] }));
    const links = within(await screen.findByRole("region", { name: "Links" })).getAllByRole("link");
    expect(links).toHaveLength(1); expect(links[0]).toHaveTextContent("northwind.example/a"); expect(links[0]).toHaveAttribute("href", "https://www.northwind.example/a?utm_source=k"); expect(links[0]).toHaveAttribute("rel", expect.stringContaining("noopener"));
  });
  it("is whole for one person", async () => {
    show(await made({ people: 1, sent: 1, opened: 1, opens: 1 }, { startedAt: ago(3 * HOUR), finishedAt: ago(3 * HOUR) }, { hours: [{ at: ago(3 * HOUR), opened: 1, clicked: 0 }], out: {} }, [person(1)]));
    await screen.findByRole("region", { name: "Results" });
    expect(figure("Opened")).toBe("Openedestimate100%1 of 1"); expect(figure("Clicked")).toBe("Clicked0%0 of 1");
    // one person is no line: it's a list of the hours in which something happened
    expect(screen.queryByRole("group", { name: /chart/ })).toBeNull(); expect(within(part("The first 48 hours")).getAllByRole("row")).toHaveLength(2);
    expect(part("Left out, and why")).toHaveTextContent("Nobody: everybody it was for could get it."); expect(await screen.findByRole("link", { name: "P 1" })).toBeInTheDocument();
  });
  it("doesn't say that nobody has read it when they did so after two days", async () => {
    const old = { startedAt: ago(90 * HOUR), finishedAt: ago(90 * HOUR) }, quiet = Array.from({ length: 48 }, (_, i) => ({ at: ago((90 - i) * HOUR), opened: 0, clicked: 0 }));
    for (const [t, says] of [[{ opened: 1, opens: 1 }, "Nobody did anything in the first 48 hours. What’s counted above came later."], [{ clicked: 1, clicks: 1 }, "Nobody did anything in the first 48 hours. What’s counted above came later."], [{}, "Nobody has opened or clicked yet."]] as const) {
      show(await made({ people: 5, sent: 5, ...t }, old, { hours: quiet })); await screen.findByRole("region", { name: "Results" }); expect(within(part("The first 48 hours")).getByText(says)).toBeInTheDocument(); cleanup();
    }
  });
  it("stopped half way, it says how many never got it, and that stopping it is why", async () => {
    show(await made({ people: 5, sent: 2, skipped: 3 }, { status: "cancelled" }, { out: { cancelled: 3 } })); await screen.findByRole("region", { name: "Results" });
    expect(part("Left out, and why")).toHaveTextContent("3 people were still to come when it was stopped");
  });
  it("that nobody had says only that, and why", async () => {
    show(await made({ people: 3, skipped: 3 }, { status: "sent" }, { out: { unsubscribed: 2, gone: 1 } }, [person(1, { detail: "unsubscribed" })]));
    expect(await screen.findByText("Nobody had this one.")).toBeInTheDocument(); expect(screen.queryByRole("region", { name: "Results" })).toBeNull(); expect(screen.queryByRole("region", { name: "The first 48 hours" })).toBeNull();
    expect(part("Left out, and why")).toHaveTextContent("2 people have unsubscribed"); expect(await screen.findByText("They unsubscribed first")).toBeInTheDocument();
  });
  it("that was stopped before its time has nothing to report, and one that's waiting says when", async () => {
    show(await made({}, { status: "cancelled", startedAt: null })); expect(await screen.findByText("It never went out")).toBeInTheDocument(); cleanup();
    show(await made({}, { status: "scheduled", startedAt: null, sendAt: "2027-01-08T09:00:00Z" })); expect(await screen.findByText(/It goes out on 8 Jan 2027, 09:00/)).toBeInTheDocument();
  });
  it("says that it was only ever for so many", async () => {
    show(await made({ people: 500, sent: 500 }, { most: 500 })); expect(await screen.findByText(/It was set to go to 500 people at most/)).toBeInTheDocument(); cleanup();
    show(await made({ people: 400, sent: 400 }, { most: 500 })); await screen.findByRole("region", { name: "Results" }); expect(screen.queryByText(/at most, so there may be more/)).toBeNull();
  });
});

describe("while it's still going", () => {
  const beat = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const start = async (c: Partial<Campaign> = {}) => {
    const x = await made({ people: 50_000, sent: 1_000, queued: 49_000 }, { status: "sending", startedAt: ago(5 * 60_000), finishedAt: null, waitUntil: null, ...c });
    vi.useFakeTimers(); show(x); await beat(50);
    return x;
  };
  const look = (state: "visible" | "hidden") => vi.spyOn(document, "visibilityState", "get").mockReturnValue(state);
  it("asks again every few seconds, and shows what came", async () => {
    const x = await start(); expect(figure("Delivered")).toContain("1,000of 1,000 sent"); expect(x.ask).toHaveBeenCalledTimes(1);
    x.now.report = { ...x.now.report, totals: { ...x.now.report.totals, sent: 1_400, queued: 48_600 } };
    await beat(5_100); expect(x.ask).toHaveBeenCalledTimes(2); expect(figure("Delivered")).toContain("1,400of 1,400 sent"); expect(screen.getByText(/48,600 to go/)).toBeInTheDocument();
  });
  it("asks nothing while nobody's looking, and at once when they come back", async () => {
    const x = await start(), eye = look("hidden");
    await beat(60_000); expect(x.ask).toHaveBeenCalledTimes(1);
    eye.mockReturnValue("visible"); act(() => { document.dispatchEvent(new Event("visibilitychange")); }); await beat(10); expect(x.ask).toHaveBeenCalledTimes(2);
  });
  it("never asks twice at once, and gives a slow answer its time", async () => {
    const x = await start(); let answer: (r: Report) => void = () => undefined;
    x.ask.mockImplementation(() => new Promise((ok) => { answer = ok; }));
    await beat(5_100); expect(x.ask).toHaveBeenCalledTimes(2); await beat(20_000); expect(x.ask).toHaveBeenCalledTimes(2);
    // it took 20 seconds: the next one is 80 away
    answer(x.now.report); await beat(60_000); expect(x.ask).toHaveBeenCalledTimes(2); await beat(30_000); expect(x.ask).toHaveBeenCalledTimes(3);
  });
  it("stops asking when it's long over", async () => {
    const x = await start({ status: "sent", startedAt: ago(90 * HOUR), finishedAt: ago(89 * HOUR) }); await beat(10 * 60_000); expect(x.ask).toHaveBeenCalledTimes(1);
  });
  it("keeps what's there when the latest doesn't come, and says that it's older", async () => {
    const x = await start(); x.ask.mockRejectedValueOnce(new CrmError("OFFLINE", "You’re offline."));
    await beat(5_100); expect(figure("Delivered")).toContain("1,000"); expect(screen.getByText(/The latest figures didn’t load/)).toHaveTextContent("The latest figures didn’t load, so these are older. You’re offline."); expect(screen.getByText(/The latest figures/).closest("[role=status]")).not.toBeNull();
    await beat(5_100); expect(screen.queryByText(/didn’t load/)).toBeNull();
  });
});

describe("when it doesn't load", () => {
  it("says so once, and tries again when asked", async () => {
    const x = await made({ people: 1, sent: 1 }); x.ask.mockRejectedValueOnce(new Error("boom")); show(x);
    expect(await screen.findByText("The report didn’t load")).toBeInTheDocument(); expect(screen.getAllByText(/Try again/)).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "Try again" })); expect(await screen.findByRole("region", { name: "Results" })).toBeInTheDocument();
  });
});

describe("who did what", () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => person(i + 1));
  it("comes a hundred at a time, from where the last one ended", async () => {
    const x = await made({ people: 240, sent: 240, clicked: 240 }, {}, {}, many(240)); show(x);
    const rows = () => within(screen.getByRole("table", { name: /People/ })).getAllByRole("row").length - 1;
    await screen.findByRole("link", { name: "P 1" }); expect(rows()).toBe(100);
    await user.click(screen.getByRole("button", { name: "Show more" })); await waitFor(() => expect(rows()).toBe(200)); expect(x.list).toHaveBeenLastCalledWith(2, "clicked", 100, 100);
    await user.click(screen.getByRole("button", { name: "Show more" })); await waitFor(() => expect(rows()).toBe(240)); expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
  });
  it("never shows one list under the other's name, whichever answer comes last", async () => {
    const x = await made({ people: 5, sent: 5, clicked: 1, unsubscribed: 1 }), wait: Record<string, (p: ReportPerson[]) => void> = {};
    x.list.mockImplementation((_id, what) => new Promise((ok) => { wait[what] = ok; })); show(x);
    await waitFor(() => expect(wait.clicked).toBeDefined()); await user.click(screen.getByRole("button", { name: /^Unsubscribed/ }));
    await act(async () => { wait.unsubscribed!([person(9, { firstName: "Grace", lastName: "Hopper" })]); }); await act(async () => { wait.clicked!([person(3)]); });
    expect(screen.getByRole("link", { name: "Grace Hopper" })).toBeInTheDocument(); expect(screen.queryByRole("link", { name: "P 3" })).toBeNull();
  });
  it("offers the newest when more have come since, rather than moving under somebody's eyes", async () => {
    const x = await made({ people: 9, sent: 9, clicked: 1 }, {}, {}, many(1)); show(x); await screen.findByRole("link", { name: "P 1" });
    x.now.report = { ...x.now.report, totals: { ...x.now.report.totals, clicked: 2 } }; x.list.mockResolvedValue(many(2)); act(() => { x.crm.engine().reloadSide("mkt-report:2"); });
    await user.click(await screen.findByRole("button", { name: "Show the latest" })); expect(await screen.findByRole("link", { name: "P 2" })).toBeInTheDocument(); expect(screen.queryByRole("button", { name: "Show the latest" })).toBeNull();
  });
  it("downloads everybody, however the pages come, but not who's been removed since", async () => {
    const all = many(230); all[4] = person(5, { email: null, firstName: "", lastName: "" });
    const x = await made({ people: 230, sent: 230, clicked: 230 }, { name: "Bring a friend, on us" }, {}, all); show(x); await screen.findByRole("link", { name: "P 1" });
    // a server that hands out no more than seventy at a time, whatever it's asked for
    x.list.mockImplementation(async (_id, _what, after) => all.filter((p) => p.contactId > (after ?? 0)).slice(0, 70));
    await user.click(screen.getByRole("button", { name: "Download this list" }));
    expect(await screen.findByText("229 people downloaded. 1 person has been removed since, so isn’t in it.")).toBeInTheDocument();
    const [rows, name] = downloaded.mock.calls[0] as [string[][], string]; expect(rows).toHaveLength(230); expect(new Set(rows.map((r) => r[0])).size).toBe(230); expect(name).toBe("Bring a friend, on us, who clicked");
  });
  it("makes no file at all when a part of it doesn't come", async () => {
    const x = await made({ people: 230, sent: 230, clicked: 230 }, {}, {}, many(230)); show(x); await screen.findByRole("link", { name: "P 1" });
    x.list.mockImplementation(async (_id, _what, after) => { if (after) throw new CrmError("OFFLINE", "You’re offline."); return many(70); });
    await user.click(screen.getByRole("button", { name: "Download this list" })); expect(await screen.findByText("You’re offline.")).toBeInTheDocument(); expect(downloaded).not.toHaveBeenCalled(); expect(screen.getByRole("button", { name: "Download this list" })).toBeEnabled();
  });
  it("isn't downloaded by somebody who may only write", async () => {
    show(await made({ people: 2, sent: 2, clicked: 2 }, {}, {}, many(2)), { can: "write" }); await screen.findByRole("link", { name: "P 1" });
    expect(screen.queryByRole("button", { name: "Download this list" })).toBeNull(); expect(screen.getByText("Somebody who may send can download these lists.")).toBeInTheDocument();
  });
  it("says in words why it didn't arrive, and beside that what their mail service said, on the page and in the file", async () => {
    const x = await made({ people: 9, sent: 9, clicked: 1, dead: 1, held: 1 }); x.list.mockImplementation(async (_id, what, after) => (after ? [] : what === "bounced" ? [person(1, { detail: "NoEmail 5.1.1 smtp; 550 5.1.1 <(address)>: user unknown" }), person(2, { detail: "OnTenantSuppressionList" })] : [person(3)])); show(x);
    await user.click(await screen.findByRole("button", { name: /^Didn’t arrive/ })); const row = async (name: string) => (await screen.findByRole("link", { name })).closest("tr")!;
    expect(within(await row("P 1")).getByText("550 5.1.1 <(address)>: user unknown").closest("td")!.textContent).toBe("There’s no such address 550 5.1.1 <(address)>: user unknown"); expect(await row("P 2")).toHaveTextContent("An earlier email came back or was reported as spam, so this one wasn’t sent");
    expect(screen.getByRole("table", { name: /People/ })).not.toHaveTextContent(/NoEmail|smtp|Suppression/);
    await user.click(screen.getByRole("button", { name: "Download this list" })); await waitFor(() => expect(downloaded).toHaveBeenCalled()); expect((downloaded.mock.calls[0] as [string[][]])[0].map((r) => r[4])).toEqual(["Why", "There’s no such address (550 5.1.1 <(address)>: user unknown)", "An earlier email came back or was reported as spam, so this one wasn’t sent"]);
  });
  it("tries again where it got stuck", async () => {
    const x = await made({ people: 240, sent: 240, clicked: 240 }, {}, {}, many(240)); show(x); await screen.findByRole("link", { name: "P 1" });
    x.list.mockRejectedValueOnce(new CrmError("OFFLINE", "You’re offline.")); await user.click(screen.getByRole("button", { name: "Show more" }));
    const alert = await screen.findByRole("alert"); expect(alert).toHaveTextContent("You’re offline."); expect(screen.getByRole("link", { name: "P 100" })).toBeInTheDocument();
    fireEvent.click(within(alert).getByRole("button", { name: "Try again" })); expect(await screen.findByRole("link", { name: "P 200" })).toBeInTheDocument();
  });
});

describe("sending it again", () => {
  it("makes a draft for those who didn't click, and opens it: nothing is sent", async () => {
    const crm = makeTestCrm(), setup = await crm.backend.mktSetup(), send = vi.spyOn(crm.backend, "mktSchedule"), save = vi.spyOn(crm.backend, "mktSaveCampaign"); show({ crm, setup });
    await user.click(await screen.findByRole("button", { name: "To people who didn’t click" })); await waitFor(() => expect(at()).toMatch(/^\/crm\/campaigns\/\d+$/)); await waitFor(() => expect(at()).not.toBe("/crm/campaigns/2"));
    const draft = await crm.backend.mktCampaign(Number(at().split("/").pop())), old = await crm.backend.mktCampaign(2);
    expect(draft).toMatchObject({ status: "draft", subject: old.subject, brandId: old.brandId }); expect(draft.design).toEqual(old.design); expect(send).not.toHaveBeenCalled(); expect(save).toHaveBeenCalledTimes(1);
    // and it's really for them: fewer than got it, and none of those who clicked
    const count = await crm.backend.mktCount(draft.brandId!, draft.audience); expect(count.get).toBeGreaterThan(0); expect(count.get).toBeLessThan((await crm.backend.mktReport(2)).totals.sent);
  });
  it("isn't offered while it's still going out", async () => {
    show(await made({ people: 9, sent: 5, queued: 4 }, { status: "sending", finishedAt: null, startedAt: ago(HOUR) })); expect(await screen.findByText(/Once everybody has had it, you can send it again/)).toBeInTheDocument(); expect(screen.queryByRole("button", { name: /To people who/ })).toBeNull();
  });
  it("says why when the draft can't be made, and can be tried again", async () => {
    const x = await made({ people: 9, sent: 9 }); x.crm.backend.failNext("mktSaveCampaign", new CrmError("OFFLINE", "You’re offline.")); show(x);
    await user.click(await screen.findByRole("button", { name: "To people who didn’t open" })); expect(await screen.findByText("You’re offline.")).toBeInTheDocument(); expect(at()).toBe("/crm/campaigns/2"); expect(screen.getByRole("button", { name: "To people who didn’t open" })).toBeEnabled();
  });
});
