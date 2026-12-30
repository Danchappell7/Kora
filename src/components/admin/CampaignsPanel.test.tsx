/* /admin › Campaigns, for somebody who isn't technical: it asks nothing until it's opened, says calmly what isn't there yet, and asks before anything that costs or can't be undone. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AdminState, AdminStatus, AdminWorkspace } from "../../../supabase/functions/_shared/campaigns/types";

const f = vi.hoisted(() => ({ campaignsState: vi.fn(), campaignsStatus: vi.fn(), tryCampaigns: vi.fn(), setCampaigns: vi.fn(), letItGoOn: vi.fn(), setDomainFloor: vi.fn(), letGoOfDomain: vi.fn() }));
vi.mock("../../lib/campaignsAdmin", async (real) => ({ ...(await real<object>()), ...f }));
vi.mock("../../lib/supabase", () => ({ isSupabaseConfigured: true, supabase: null }));
import { ToastProvider } from "../Toast";
import { CampaignsPanel } from "./CampaignsPanel";

const MIN = 60_000, ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const space = (x: Partial<AdminWorkspace> = {}): AdminWorkspace => ({ workspaceId: "ws-1", name: "Northwind", enabled: true, allowance: 50_000, stopsAt: 60_000, sentThisMonth: 13_600, contacts: 12_418, domains: [{ id: 1, domain: "news.northwind-studio.example", state: "ready", sentToday: 1_240, limitToday: 20_000, floor: 1_000, left: false }], paused: [], ...x });
const state = (x: Partial<AdminState> = {}): AdminState => ({ workspaces: [space(), space({ workspaceId: "ws-2", name: "Acme", enabled: false, allowance: 0, stopsAt: 0, sentThisMonth: 0, contacts: 0, domains: [] })], tickedAt: ago(30_000), lastEventAt: ago(47 * MIN), waitUntil: null, waitWhy: null, ...x });
const status = (...ok: (boolean | null)[]): AdminStatus => ({ eventsUrl: "https://links.kanbo.example/e/sns/abc", lines: (ok.length ? ok : [true, true]).map((o, i) => ({ ok: o, what: `Thing ${i + 1}`, detail: o ? "" : `Do ${i + 1}.` })) });
const copied = vi.fn(async (_t: string) => undefined);
beforeEach(() => {
  for (const x of Object.values(f)) x.mockReset().mockResolvedValue(undefined);
  f.campaignsState.mockResolvedValue(state()); f.campaignsStatus.mockResolvedValue(status()); f.tryCampaigns.mockResolvedValue(status());
  copied.mockReset().mockResolvedValue(undefined); Object.defineProperty(navigator, "clipboard", { value: { writeText: copied }, configurable: true });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); window.history.replaceState({}, "", "/"); });
const show = () => render(<ToastProvider><CampaignsPanel /></ToastProvider>);
const press = (name: string | RegExp) => { fireEvent.click(screen.getByRole("button", { name })); };
const open = async () => { show(); press("Open"); await screen.findByRole("heading", { name: "Workspaces that have it" }); };
const put = (label: string, value: string) => { fireEvent.change(screen.getByLabelText(label), { target: { value } }); };
const MUCH = "Emails a month the price includes", STOP = "Where the month stops";

describe("before it's opened", () => {
  it("asks nothing of anybody", async () => { show(); expect(screen.getByRole("button", { name: "Open" })).toHaveAttribute("aria-expanded", "false"); await act(async () => { await new Promise((r) => { setTimeout(r, 20); }); }); for (const x of Object.values(f)) expect(x).not.toHaveBeenCalled(); });
  it("opens by itself when a link leads there", async () => { window.history.replaceState({}, "", "/admin#campaigns"); show(); expect(await screen.findByRole("heading", { name: "Workspaces that have it" })).toBeInTheDocument(); });
  it("stops asking when it's closed again", async () => { vi.useFakeTimers(); show(); press("Open"); await act(async () => { await vi.advanceTimersByTimeAsync(10); }); expect(f.campaignsState).toHaveBeenCalledTimes(1); press("Close"); await act(async () => { await vi.advanceTimersByTimeAsync(10 * MIN); }); expect(f.campaignsState).toHaveBeenCalledTimes(1); });
  it("asks again each minute, only while somebody looks, and never while an answer is on its way", async () => {
    vi.useFakeTimers(); const beat = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); }); show(); press("Open"); await beat(10); expect(f.campaignsState).toHaveBeenCalledTimes(1); await beat(MIN); expect(f.campaignsState).toHaveBeenCalledTimes(2);
    const eye = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden"); await beat(5 * MIN); expect(f.campaignsState).toHaveBeenCalledTimes(2); eye.mockReturnValue("visible");
    let done: (s: AdminState) => void = () => undefined; f.campaignsState.mockImplementation(() => new Promise((r) => { done = r; })); await beat(MIN); expect(f.campaignsState).toHaveBeenCalledTimes(3); await beat(5 * MIN); expect(f.campaignsState).toHaveBeenCalledTimes(3); await act(async () => { done(state()); }); await beat(MIN); expect(f.campaignsState).toHaveBeenCalledTimes(4);
  });
});

describe("while it isn't there yet", () => {
  it("says so calmly, and looks again when asked", async () => {
    f.campaignsState.mockResolvedValue("off"); f.campaignsStatus.mockResolvedValue("off"); show(); press("Open"); expect(await screen.findByText("It isn’t set up yet, and nobody can see it.")).toBeInTheDocument(); expect(screen.queryByRole("alert")).toBeNull(); expect(screen.getByRole("link", { name: /Step 25 of DEPLOYMENT\.md/ })).toHaveAttribute("rel", "noopener noreferrer");
    f.campaignsState.mockResolvedValue(state()); press("Check again"); expect(await screen.findByRole("heading", { name: "Workspaces that have it" })).toBeInTheDocument();
  });
  it("with only the database in, says the part that sends is missing, and the rest still works", async () => { f.campaignsStatus.mockResolvedValue("off"); await open(); expect(await screen.findByText(/the part that sends isn’t there yet/)).toBeInTheDocument(); expect(screen.queryByRole("button", { name: "Try everything" })).toBeNull(); expect(screen.getByRole("heading", { name: "Northwind" })).toBeInTheDocument(); });
  it("when it can't be read, says why and can be tried again", async () => { f.campaignsState.mockRejectedValueOnce(new Error("Kanbo couldn’t be reached.")); show(); press("Open"); expect(await screen.findByText("Kanbo couldn’t be reached.")).toBeInTheDocument(); press("Try again"); expect(await screen.findByRole("heading", { name: "Northwind" })).toBeInTheDocument(); });
  it("keeps what it knew when a later look fails", async () => {
    vi.useFakeTimers(); show(); press("Open"); const beat = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); }); await beat(10); f.campaignsState.mockRejectedValueOnce(new Error("Kanbo couldn’t be reached.")); await beat(MIN); expect(screen.getByText(/couldn’t be reached\. What’s above is from before\./)).toBeInTheDocument(); expect(screen.getByRole("heading", { name: "Northwind" })).toBeInTheDocument(); await beat(MIN); expect(screen.queryByText(/is from before/)).toBeNull();
  });
});

describe("is it all set up", () => {
  it("counts what's to do, and says what to do about it, not by colour alone", async () => {
    f.campaignsStatus.mockResolvedValue(status(true, false, null)); await open(); expect(await screen.findByText("One thing to do")).toBeInTheDocument(); expect(screen.getByText("Do 2.")).toBeInTheDocument(); expect(screen.getAllByRole("listitem").slice(0, 3).map((l) => l.textContent)).toEqual(["Thing 1: done", "Thing 2: to doDo 2.", "Thing 3: not known yetDo 3."]);
    cleanup(); f.campaignsStatus.mockResolvedValue(status(true, null)); await open(); expect(await screen.findByText("Not all of it tried yet")).toBeInTheDocument(); cleanup(); f.campaignsStatus.mockResolvedValue(status(true, true)); await open(); expect(await screen.findByText("Everything works")).toBeInTheDocument();
  });
  it("shows whether people can connect their Canva, and never counts it: nothing that's sent needs it", async () => {
    const what = "People can connect their Canva", last = () => screen.getByText(what).closest("li")!;
    for (const [ok, said, counted] of [[false, "to do", "Everything works"], [null, "optional", "Everything works"], [true, "done", "Everything works"]] as const) { f.campaignsStatus.mockResolvedValue({ ...status(true, true), canva: { ok, what, detail: "Why." } }); await open(); expect(await screen.findByText(counted)).toBeInTheDocument(); expect(last().textContent).toBe(`${what}: ${said}Why.`); expect(last().nextElementSibling).toBeNull(); cleanup(); }
    f.campaignsStatus.mockResolvedValue({ ...status(true, false), canva: { ok: false, what, detail: "Why." } }); await open(); expect(await screen.findByText("One thing to do")).toBeInTheDocument(); cleanup();
    f.campaignsStatus.mockResolvedValue(status()); f.tryCampaigns.mockResolvedValue({ ...status(true, true), canva: { ok: false, what, detail: "Why." } }); await open(); await screen.findByText("Everything works"); expect(screen.queryByText(what)).toBeNull(); press("Try everything"); expect(await screen.findByText(/and it all works\.$/)).toBeInTheDocument(); expect(last()).toHaveAttribute("data-ok", "false");
  });
  it("has the events address to copy", async () => { await open(); expect(await screen.findByLabelText("Where Amazon sends its news")).toHaveValue("https://links.kanbo.example/e/sns/abc"); press("Copy"); await waitFor(() => expect(copied).toHaveBeenCalledWith("https://links.kanbo.example/e/sns/abc")); expect(await screen.findByText("The address is copied.")).toBeInTheDocument(); });
  it("tries everything once, says how it went, and reads the rest again", async () => {
    let done: (s: AdminStatus) => void = () => undefined; f.campaignsStatus.mockResolvedValue(status(true, null)); f.tryCampaigns.mockImplementation(() => new Promise((r) => { done = r; })); await open(); await screen.findByText("Not all of it tried yet"); press("Try everything"); press("Try everything"); expect(f.tryCampaigns).toHaveBeenCalledTimes(1); expect(screen.getByText(/It takes up to two minutes/)).toBeInTheDocument(); expect(screen.getByRole("button", { name: "Check again" })).toBeDisabled();
    const n = f.campaignsState.mock.calls.length; await act(async () => { done(status(true, true)); }); expect(await screen.findByText(/^Tried just now, from sending to hearing back, and it all works\.$/)).toBeInTheDocument(); expect(screen.getByText("Everything works")).toBeInTheDocument(); expect(f.campaignsState.mock.calls.length).toBe(n + 1);
  });
  it("doesn't say it all works when some of it couldn't be tried", async () => {
    f.tryCampaigns.mockResolvedValue(status(true, null)); await open(); await screen.findByText("Everything works"); press("Try everything");
    expect(await screen.findByText("Not all of it could be tried just now. What’s above says why.")).toBeInTheDocument(); expect(screen.queryByText(/it all works/)).toBeNull(); cleanup();
    f.tryCampaigns.mockResolvedValue(status(false, null)); await open(); await screen.findByText("Everything works"); press("Try everything"); expect(await screen.findByText(/What’s marked above still needs you/)).toBeInTheDocument();
  });
  it("doesn't say it was tried when it wasn't", async () => { f.tryCampaigns.mockRejectedValue(new Error("No answer came back in three minutes.")); await open(); await screen.findByText("Everything works"); press("Try everything"); expect(await screen.findByText(/No answer came back in three minutes\. What’s above is from before\./)).toBeInTheDocument(); expect(screen.queryByText(/^Tried just now/)).toBeNull(); });
});

describe("the every-minute job", () => {
  it("that runs is said in one line, and one that's stopped says what to do", async () => {
    await open(); expect(screen.getByText(/The job that runs every minute last ran/)).toHaveTextContent(/Amazon last told us about an email 47/); cleanup();
    f.campaignsState.mockResolvedValue(state({ tickedAt: ago(12 * MIN) })); await open(); expect(screen.getByText(/Nothing goes out by itself until it runs again: in Supabase, open Integrations, then Cron/)).toBeInTheDocument(); cleanup();
    f.campaignsState.mockResolvedValue(state({ tickedAt: null, lastEventAt: null })); await open(); expect(screen.getByText(/has never run/)).toBeInTheDocument();
  });
  it("counts among what's to do, however green the rest is: nothing goes out without it", async () => {
    for (const tickedAt of [null, ago(12 * MIN)]) {
      f.campaignsState.mockResolvedValue(state({ tickedAt })); await open(); expect(await screen.findByText("One thing to do")).toBeInTheDocument(); expect(screen.queryByText("Everything works")).toBeNull(); expect(screen.getAllByRole("listitem").slice(0, 3).map((l) => l.textContent)).toEqual(["Thing 1: done", "Thing 2: done", "The job that runs every minute: to doIt isn’t running. What to do is just below."]);
      press("Try everything"); expect(await screen.findByText("Tried just now. What’s marked above still needs you.")).toBeInTheDocument(); expect(screen.queryByText(/it all works/)).toBeNull(); cleanup();
    }
  });
  it("has to be looked at before everything is said to work, and isn't called stopped until then", async () => {
    let here: (s: AdminState) => void = () => undefined; f.campaignsState.mockImplementation(() => new Promise((r) => { here = r; })); show(); press("Open");
    expect(await screen.findByText("Thing 2")).toBeInTheDocument(); expect(screen.queryByText("Everything works")).toBeNull(); expect(screen.queryByText("One thing to do")).toBeNull(); expect(screen.queryByText(/It isn’t running/)).toBeNull();
    await act(async () => { here(state()); }); expect(await screen.findByText("Everything works")).toBeInTheDocument();
  });
  it("isn't called stopped because this computer's clock is wrong", async () => {
    vi.useFakeTimers(); const beat = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); }); f.campaignsState.mockImplementation(async () => state({ tickedAt: ago(20 * MIN) })); show(); press("Open"); await beat(10); expect(screen.getByText(/Nothing goes out by itself until it runs again/)).toBeInTheDocument();
    await beat(MIN); expect(screen.queryByText(/Nothing goes out by itself until it runs again/)).toBeNull(); expect(screen.getByText(/The job that runs every minute last ran just now/)).toBeInTheDocument();
  });
  it("says why nothing goes out just now", async () => { f.campaignsState.mockResolvedValue(state({ waitUntil: new Date(Date.now() + 30 * MIN).toISOString(), waitWhy: "ACCOUNT_SUSPENDED" })); await open(); expect(screen.getByText(/Nothing goes out until \d\d:\d\d\. Amazon has suspended sending from our account/)).toBeInTheDocument(); });
});

describe("a workspace", () => {
  it("shows what it has used, where it stops, and its domains with today's limit", async () => {
    f.campaignsState.mockResolvedValue(state({ workspaces: [space({ sentThisMonth: 58_200, domains: [...space().domains, { id: 2, domain: "b.example", state: "waiting", sentToday: 0, limitToday: 1_000, floor: 1_000, left: false }, { id: 3, domain: "c.example", state: "broken", sentToday: 0, limitToday: 1_000, floor: 1_000, left: false }] })] })); await open();
    expect(screen.getByText(/58,200 of 50,000 sent this month, 8,200 over what’s included\. It stops at 60,000\./)).toBeInTheDocument(); expect(screen.getByText("1,240 of 20,000 sent today")).toBeInTheDocument(); expect(screen.getByText("Waiting for its DNS records")).toBeInTheDocument(); expect(screen.getByText("One of its DNS records has gone or changed")).toBeInTheDocument(); cleanup();
    f.campaignsState.mockResolvedValue(state({ workspaces: [space({ sentThisMonth: 60_000, domains: [] })] })); await open(); expect(screen.getByText("It has stopped at 60,000.")).toBeInTheDocument(); expect(screen.getByText(/No sending domain yet/)).toBeInTheDocument();
  });
  it("is turned on only with both numbers, and a stop that isn't under what's included", async () => {
    await open(); press("Turn it on for Acme"); await screen.findByRole("dialog", { name: "Campaigns for Acme" }); const go = () => press("Turn it on"); go(); expect(await screen.findByRole("alert")).toHaveTextContent("Write how many emails a month the price includes"); put(MUCH, "lots"); go(); expect(await screen.findByRole("alert")).toHaveTextContent("Write how many");
    put(MUCH, "50,000"); expect(screen.getByLabelText(STOP)).toHaveValue("60,000"); put(STOP, ""); go(); expect(await screen.findByRole("alert")).toHaveTextContent("Write where the month stops"); put(STOP, "5,000"); go(); expect(await screen.findByRole("alert")).toHaveTextContent("It can’t stop before what the price includes."); expect(f.setCampaigns).not.toHaveBeenCalled();
    put(STOP, "55000"); go(); await waitFor(() => expect(f.setCampaigns).toHaveBeenCalledWith("ws-2", { enabled: true, allowance: 50_000, stopsAt: 55_000 })); expect(await screen.findByText("Campaigns is on for Acme.")).toBeInTheDocument(); await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
  it("whose stop somebody has chosen keeps it when what's included changes", async () => { await open(); press("Change Northwind"); await screen.findByRole("dialog"); put(MUCH, "20,000"); expect(screen.getByLabelText(STOP)).toHaveValue("60,000"); });
  it("stays open, with why, when it's refused, and saves once", async () => {
    const into = vi.fn(function (this: Element) { return this.textContent; }); Element.prototype.scrollIntoView = into as unknown as Element["scrollIntoView"];
    let no: (e: Error) => void = () => undefined; f.setCampaigns.mockImplementation(() => new Promise((_, r) => { no = r; })); await open(); press("Change Northwind"); await screen.findByRole("dialog"); press("Save"); fireEvent.submit(document.querySelector("form.kcm-s-adm-form")!); expect(f.setCampaigns).toHaveBeenCalledTimes(1); await act(async () => { no(new Error("That workspace isn’t there any more.")); }); expect(await screen.findByText("That workspace isn’t there any more.")).toBeInTheDocument(); expect(into).toHaveReturnedWith("That workspace isn’t there any more."); expect(screen.getByRole("dialog")).toBeInTheDocument(); expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
  });
  it("is turned off only after saying what that does, and keeps its numbers for next time", async () => {
    await open(); press("Change Northwind"); await screen.findByRole("dialog"); press("Turn it off"); expect(await screen.findByText(/nothing goes out, not even what’s on its way or scheduled.*Unsubscribe too/)).toBeInTheDocument(); expect(f.setCampaigns).not.toHaveBeenCalled(); press("Go back"); expect(screen.getByLabelText(MUCH)).toHaveValue("50,000"); press("Turn it off"); await screen.findByText(/You can turn it back on/); press("Turn it off"); await waitFor(() => expect(f.setCampaigns).toHaveBeenCalledWith("ws-1", { enabled: false, allowance: 50_000, stopsAt: 60_000 }));
  });
  it("can be turned off whatever is half typed above, and only that is saved", async () => {
    await open(); press("Change Northwind"); await screen.findByRole("dialog"); put(MUCH, "100,000"); put(STOP, "6"); press("Turn it off"); await screen.findByText(/You can turn it back on/); press("Turn it off"); await waitFor(() => expect(f.setCampaigns).toHaveBeenCalledWith("ws-1", { enabled: false, allowance: 50_000, stopsAt: 60_000 }));
  });
  it("among hundreds can be found by name", async () => {
    f.campaignsState.mockResolvedValue(state({ workspaces: [space(), ...Array.from({ length: 250 }, (_, i) => space({ workspaceId: `o${i}`, name: `Shop ${i}`, enabled: false, domains: [], sentThisMonth: 0 }))] })); await open(); const on = () => screen.queryAllByRole("button", { name: /^Turn it on for/ }).length; expect(on()).toBe(6);
    fireEvent.change(screen.getByRole("searchbox", { name: "Find a workspace" }), { target: { value: "shop 249" } }); expect(on()).toBe(1); fireEvent.change(screen.getByRole("searchbox"), { target: { value: "nobody" } }); expect(screen.getByText("No workspace is called that.")).toBeInTheDocument(); fireEvent.change(screen.getByRole("searchbox"), { target: { value: "" } }); press("Show 244 more"); expect(on()).toBe(200); expect(screen.getByText(/These are the first 200/)).toBeInTheDocument();
  });
  it("that's closed shows only what's left at Amazon", async () => { f.campaignsState.mockResolvedValue(state({ workspaces: [space({ workspaceId: null, name: "", enabled: false, domains: [{ id: 9, domain: "gone.example", state: "ready", sentToday: 0, limitToday: 1, floor: 1, left: true }] })] })); await open(); expect(screen.getByRole("heading", { name: "Closed, and still set up at Amazon" })).toBeInTheDocument(); expect(screen.getByText("gone.example")).toBeInTheDocument(); expect(screen.queryAllByRole("button", { name: /^Turn it on/ })).toHaveLength(0); expect(screen.getByText(/None yet\. Nobody sees Campaigns until you turn it on/)).toBeInTheDocument(); });
});

describe("what may be let through", () => {
  it("a campaign whose figures nobody has looked at yet isn't said to have reached nobody", async () => {
    f.campaignsState.mockResolvedValue(state({ workspaces: [space({ paused: [{ id: 5, name: "We’ve missed you", why: "BOUNCES", people: 2_140, sent: 0, letGo: 0 }] })] })); await open(); const said = screen.getByText("“We’ve missed you” stopped by itself.").closest("p")!; expect(said).toHaveTextContent("It’s for 2,140 people."); expect(said).not.toHaveTextContent("had it by then");
    press("Let it go on"); expect(within(await screen.findByRole("dialog")).getByText(/^It goes to everybody who hasn’t had it yet, and it doesn’t stop by itself/)).toBeInTheDocument();
  });
  it("one that stopped for something else still stops for bounces and spam reports, and it says so", async () => {
    const ask = async (why: string, letGo: 0 | 1 | 2) => { f.campaignsState.mockResolvedValue(state({ workspaces: [space({ paused: [{ id: 5, name: "We’ve missed you", why, people: 2_140, sent: 0, letGo }] })] })); await open(); press("Let it go on"); const says = (await screen.findByRole("dialog")).textContent; cleanup(); return says; };
    for (const why of ["RENDER", "EVENTS_DOWN", "SETUP"]) { const says = await ask(why, 0); expect(says).toContain("It goes to everybody who hasn’t had it yet. It still stops by itself if too many bounce or report it as spam. Only do it when"); expect(says).not.toMatch(/doesn’t stop by itself/); }
    for (const [why, letGo] of [["REFUSED", 1], ["COMPLAINTS", 1], ["RENDER", 2]] as const) expect(await ask(why, letGo)).toMatch(/and it doesn’t stop by itself for bounces or spam reports again/);
  });
  it("a campaign that stopped by itself goes on only after saying what's at stake", async () => {
    f.campaignsState.mockResolvedValue(state({ workspaces: [space({ paused: [{ id: 5, name: "We’ve missed you", why: "BOUNCES", people: 2_140, sent: 640, letGo: 1 }] })] })); await open(); expect(screen.getByText("“We’ve missed you” stopped by itself.").closest("p")).toHaveTextContent(/640 of 2,140 people had it by then\. Somebody there let it go on once already\./);
    press("Let it go on"); const d = within(await screen.findByRole("dialog", { name: "Let “We’ve missed you” go on?" })); expect(d.getByText(/It goes to the other 1,500 people.*Amazon can stop every customer’s email/)).toBeInTheDocument(); fireEvent.click(d.getByRole("button", { name: "Cancel" })); await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull()); expect(f.letItGoOn).not.toHaveBeenCalled();
    press("Let it go on"); const again = within(await screen.findByRole("dialog")); f.letItGoOn.mockRejectedValueOnce(new Error("It has finished already.")); fireEvent.click(again.getByRole("button", { name: "Let it go on" })); expect(await screen.findByText("It has finished already.")).toBeInTheDocument(); fireEvent.click(again.getByRole("button", { name: "Let it go on" })); await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull()); expect(f.letItGoOn).toHaveBeenLastCalledWith(5); expect(await screen.findByText("“We’ve missed you” goes on.")).toBeInTheDocument();
  });
  it("a domain that a closed workspace left behind goes only once it's said to be deleted at Amazon", async () => {
    const left = space({ workspaceId: null, name: "Closed", enabled: false, paused: [], domains: [{ id: 9, domain: "gone.example", state: "ready", sentToday: 0, limitToday: 1, floor: 1, left: true }] });
    f.campaignsState.mockResolvedValue(state({ workspaces: [space(), left] })); await open(); press("Take gone.example off"); fireEvent.click(within(await screen.findByRole("dialog", { name: "Is gone.example deleted at Amazon?" })).getByRole("button", { name: "Not yet" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull()); expect(f.letGoOfDomain).not.toHaveBeenCalled(); press("Take gone.example off"); const d = within(await screen.findByRole("dialog")); f.letGoOfDomain.mockRejectedValueOnce(new Error("A workspace still has that domain."));
    fireEvent.click(d.getByRole("button", { name: "Yes, take it off" })); expect(await d.findByText("A workspace still has that domain.")).toBeInTheDocument(); f.campaignsState.mockResolvedValue(state()); fireEvent.click(d.getByRole("button", { name: "Yes, take it off" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull()); expect(f.letGoOfDomain).toHaveBeenLastCalledWith(9); expect(screen.queryByText("gone.example")).toBeNull(); expect(screen.queryByRole("heading", { name: "Closed, and still set up at Amazon" })).toBeNull();
  });
  it("a domain's daily limit takes a whole number, and can be left as it was; the keyboard goes back to its button", async () => {
    const back = () => waitFor(() => expect(screen.getByRole("button", { name: "Daily limit for news.northwind-studio.example" })).toHaveFocus());
    await open(); press("Daily limit for news.northwind-studio.example"); const box = () => screen.getByLabelText("It may always send, in a day"); expect(box()).toHaveValue("1,000"); fireEvent.change(box(), { target: { value: "lots" } }); press("Save"); expect(await screen.findByRole("alert")).toHaveTextContent("Write a whole number, like 5,000."); fireEvent.keyDown(box(), { key: "Escape" }); expect(screen.queryByLabelText("It may always send, in a day")).toBeNull(); expect(f.setDomainFloor).not.toHaveBeenCalled(); await back();
    press("Daily limit for news.northwind-studio.example"); fireEvent.change(box(), { target: { value: "5,000" } }); press("Save"); await waitFor(() => expect(f.setDomainFloor).toHaveBeenCalledWith(1, 5_000)); await waitFor(() => expect(screen.queryByLabelText("It may always send, in a day")).toBeNull()); await back();
  });
});
