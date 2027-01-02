/* Kanbo's own pages while the CRM is the paid part (0069): the website keeps its one link to it, everything else that offers
   the CRM is there only where a team has it, and the phone app shows no way in at all where none does. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ plan: { paid: false, teams: {} } as import("./lib/crmPlan").CrmPlan, said: true, answered: true, offers: [] as boolean[] }));
vi.mock("./lib/crmPlan", async (real) => ({ ...(await real<object>()), useCrmPlan: () => h.plan, useCrmSaid: () => h.said, useCrmAnswered: () => h.answered }));
vi.mock("./lib/scanOffer", () => ({ offerScan: (open: boolean) => { h.offers.push(open); } }));
vi.mock("./lib/billing", async (real) => ({ ...(await real<object>()), BILLING_ENABLED: false, hasAccess: () => true }));      // (as it is live: the old plans are asleep)
import App from "./App";
import { AuthProvider } from "./auth/AuthProvider";
import { ToastProvider } from "./components/Toast";
import { WorkspaceSettingsPanel } from "./components/views/TeamView";
import { openSample } from "./crm/data/demoInKanbo";
import { WORKSPACES } from "./data/data";
import { AREA_EVENT } from "./entryChunks";
import { noteSampleCrm } from "./lib/crmSample";
import { loadAllChunks } from "./lib/lazyLoad";
import { __resetNativeForTests } from "./lib/native";
import { noteCrmProjects } from "./lib/projectAccess";

beforeAll(loadAllChunks, 60_000);
const F = "ws-foundrise", R = "ws-rillbrook", TEAMS = WORKSPACES.flatMap((x) => x.id ?? []), real = window.matchMedia, w = window as { Capacitor?: unknown };
const paid = (...open: string[]) => { h.plan = { paid: true, teams: Object.fromEntries(TEAMS.map((id) => [id, { open: open.includes(id), until: null, asked: null }])) }; };
const beat = (ms = 80) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const boot = async (at: string, nav = "Main") => { window.history.replaceState(null, "", at); render(<ToastProvider><AuthProvider><App /></AuthProvider></ToastProvider>); await screen.findByRole("navigation", { name: nav }); await beat(); };
const crossed = vi.fn();
afterEach(async () => {
  window.removeEventListener(AREA_EVENT, crossed); crossed.mockReset(); cleanup(); __resetNativeForTests(); window.matchMedia = real; delete w.Capacitor;
  noteSampleCrm(null); noteCrmProjects(new Map()); localStorage.clear(); sessionStorage.clear(); h.plan = { paid: false, teams: {} }; h.said = h.answered = true; h.offers.length = 0; await beat(); window.history.replaceState(null, "", "/");
});
const side = () => within(screen.getByRole("complementary", { name: "Sidebar" }));
const palette = async () => { fireEvent.keyDown(document.body, { key: "k", metaKey: true }); const field = await screen.findByRole("combobox", { name: "Search or ask Kanbo" }); fireEvent.change(field, { target: { value: "CRM" } }); await beat(); return screen.queryAllByRole("option").filter((o) => /^CRM/.test(o.textContent ?? "")).length; };

describe("on the website", () => {
  it("no team has it: the link stays, and its key; nothing else offers it", async () => {
    paid(); const crm = openSample({ quiet: true }); crm.bootSync(F); const record = crm.recordByName("Harbour & Vale").id, t = await crm.saveTask({ title: "Prepare the pitch", recordIds: [record] });
    await boot(`/today?task=${t.id}`);
    const panel = await screen.findByRole("dialog", { name: /Prepare the pitch/ }); await beat(200);
    expect(within(panel).queryByText("About")).toBeNull(); expect(side().getByRole("link", { name: "CRM" })).toHaveAttribute("href", "/crm"); cleanup();
    await boot("/mail"); fireEvent.click(await screen.findByText("Kick-off next week")); await screen.findAllByRole("button", { name: /Reply/ }); await beat(200);
    expect(screen.queryByRole("button", { name: "Add to CRM" })).toBeNull(); expect(await palette()).toBe(0); cleanup();
    await boot("/today?settings=notifications"); await screen.findByRole("dialog", { name: /settings/i }); await beat(200); expect(screen.queryByRole("heading", { name: "CRM" })).toBeNull(); cleanup();
    await boot("/tasks"); window.addEventListener(AREA_EVENT, crossed); fireEvent.keyDown(document.body, { key: "g" }); fireEvent.keyDown(document.body, { key: "k" }); expect(crossed).toHaveBeenCalledTimes(1);
  }, 40_000);

  it("another team has it: an email goes to that one's CRM, and the count is that one's", async () => {
    paid(R); const crm = openSample({ quiet: true }); crm.bootSync(F); crm.bootSync(R);
    await boot("/mail"); fireEvent.click(await screen.findByText("Kick-off next week")); window.addEventListener(AREA_EVENT, crossed);
    expect(side().queryByRole("link", { name: /^CRM, \d+/ })).toBeNull();      // (Foundrise's notices wait in a CRM that doesn't open)
    expect(await palette()).toBe(1); fireEvent.keyDown(screen.getByRole("combobox", { name: "Search or ask Kanbo" }), { key: "Escape" });
    fireEvent.click(await screen.findByRole("button", { name: "Add to CRM" })); await waitFor(() => expect(crossed).toHaveBeenCalledTimes(1));
    expect(window.location.pathname + window.location.search).toBe(`/crm/o/people?ws=${R}`);
  }, 30_000);

  it("a task made in a CRM that has closed since says nothing of it, though another team's is open", async () => {
    for (const open of [F, R]) {
      paid(open); const crm = openSample({ quiet: true }); crm.bootSync(F); crm.bootSync(R); crm.bootSync(F); const t = await crm.saveTask({ title: "Prepare the pitch", recordIds: [crm.recordByName("Harbour & Vale").id] });
      await boot(`/today?task=${t.id}`); const panel = await screen.findByRole("dialog", { name: /Prepare the pitch/ }); await beat(300);
      expect(!!within(panel).queryByRole("link", { name: "Harbour & Vale" }), open).toBe(open === F); cleanup();
    }
  }, 30_000);

  it("Settings › Billing says how it stands for this team, and leads to where it's asked for", async () => {
    paid(); await boot("/today?settings=billing"); expect(await screen.findByRole("heading", { name: "Kanbo is free" })).toBeInTheDocument();
    window.addEventListener(AREA_EVENT, crossed);
    fireEvent.click(screen.getByRole("button", { name: "Ask for the CRM" })); await waitFor(() => expect(crossed).toHaveBeenCalled()); expect(window.location.pathname + window.location.search).toBe(`/crm?ws=${F}`);
  }, 20_000);

  it("…with Settings' own question first, when something there isn't saved", async () => {
    for (const asked of [null, "2027-01-02"]) {
      paid(); if (asked) h.plan.teams[F]!.asked = asked;
      await boot("/today?settings=profile"); const box = await screen.findByRole("dialog", { name: /settings/i }); window.addEventListener(AREA_EVENT, crossed);
      fireEvent.change(await within(box).findByLabelText("First name"), { target: { value: "Adaline" } }); fireEvent.click(within(box).getByRole("tab", { name: /Billing/ }));
      const ask = await within(box).findByRole("button", { name: asked ? "See your request" : "Ask for the CRM" }); fireEvent.click(ask); await beat();
      expect(crossed).not.toHaveBeenCalled(); expect(within(box).getByText("Save profile changes before closing?")).toBeInTheDocument();
      fireEvent.click(within(box).getByRole("button", { name: "Keep editing" })); await beat(); expect(crossed).not.toHaveBeenCalled();
      fireEvent.click(ask); await beat(); fireEvent.click(within(box).getByRole("button", { name: "Discard" })); await waitFor(() => expect(crossed).toHaveBeenCalledTimes(1)); expect(window.location.pathname + window.location.search).toBe(`/crm?ws=${F}`);
      window.removeEventListener(AREA_EVENT, crossed); crossed.mockReset(); cleanup(); await beat();
    }
  }, 40_000);

  it("…and so does a notification of the CRM's that's pressed while Settings is open", async () => {
    const worker = new EventTarget(); Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: worker });
    try {
      await boot("/today?settings=profile"); const box = await screen.findByRole("dialog", { name: /settings/i }); window.addEventListener(AREA_EVENT, crossed);
      fireEvent.change(await within(box).findByLabelText("First name"), { target: { value: "Adaline" } });
      await act(async () => { worker.dispatchEvent(new MessageEvent("message", { data: { type: "kanbo:navigate", url: `/crm/notifications?ws=${F}` }, ports: [] })); }); await beat();
      expect(crossed).not.toHaveBeenCalled(); fireEvent.click(within(box).getByRole("button", { name: "Discard" })); await waitFor(() => expect(crossed).toHaveBeenCalledTimes(1)); expect(window.location.pathname).toBe("/crm/notifications");
    } finally { delete (navigator as unknown as Record<string, unknown>).serviceWorker; }
  }, 20_000);

  it("a team the last answer doesn't name isn't called closed there", async () => {
    h.plan = { paid: true, teams: {} }; await boot("/today?settings=billing"); expect(await screen.findByText(/We couldn’t check just now whether/)).toBeInTheDocument(); expect(screen.queryByRole("button", { name: "Ask for the CRM" })).toBeNull(); expect(document.body.textContent).not.toContain("doesn’t have it");
  }, 20_000);
});

it("closing a workspace whose CRM is closed says that what was kept in it goes too", () => {
  const panel = (crm: boolean | "closed") => { const { container, unmount } = render(<WorkspaceSettingsPanel workspace={F} workspaces={[{ id: F, name: "Foundrise" }]} myRole="owner" crm={crm} />), says = container.textContent!; unmount(); return says; };
  expect(panel("closed")).toContain("members, and anything that was kept in its CRM. This cannot be undone."); expect(panel(false)).toContain("members. This cannot be undone."); expect(panel(true)).toContain("and its whole CRM");
});

describe("in the phone app", () => {
  const phone = () => { window.matchMedia = ((q: string) => ({ ...real(q), matches: q.includes("max-width: 799px") })) as typeof window.matchMedia; w.Capacitor = { isNativePlatform: () => true, getPlatform: () => "ios" }; };
  const bar = () => within(screen.getByRole("navigation", { name: "Primary" }));
  it("no team has it: not in the bar, the menu, the search or on an email; More is back in the bar", async () => {
    phone(); paid(); await boot("/today", "Primary");
    expect(bar().queryByRole("button", { name: /CRM/ })).toBeNull(); fireEvent.click(bar().getByRole("button", { name: "More" })); await beat();
    const menu = within(screen.getByRole("dialog", { name: "Menu" })); expect(menu.getByRole("button", { name: /^Calendar/ })).toBeInTheDocument(); expect(menu.queryByRole("link", { name: /CRM/ })).toBeNull(); cleanup(); await beat();
    await boot("/mail", "Primary"); fireEvent.click(await screen.findByText("Kick-off next week")); await beat(300); expect(document.body.textContent).not.toMatch(/Add to CRM/); cleanup(); await beat();
    await boot("/today", "Primary"); window.addEventListener(AREA_EVENT, crossed); fireEvent.keyDown(document.body, { key: "g" }); fireEvent.keyDown(document.body, { key: "k" }); expect(crossed).not.toHaveBeenCalled(); expect(await palette()).toBe(0);
  }, 40_000);
  it("nothing heard yet: no way in is drawn, its place is kept free with the menu at the top, and nothing moves as it comes", async () => {
    phone(); h.said = false; await boot("/today", "Primary"); const names = () => bar().getAllByRole("button").map((b) => b.getAttribute("aria-label")!.split(",")[0]), places = () => screen.getByRole("navigation", { name: "Primary" }).querySelectorAll(".kmnav-slot").length;
    expect(names()).toEqual(["Today", "My tasks", "Add a task", "Inbox"]); expect(places()).toBe(5); expect(screen.getByRole("button", { name: "Open menu" })).toBeInTheDocument();
    h.said = true; fireEvent.click(bar().getByRole("button", { name: /^Inbox/ })); await beat(); expect(names()).toEqual(["Today", "My tasks", "Add a task", "Inbox", "CRM"]); expect(places()).toBe(5); expect(screen.getByRole("button", { name: "Open menu" })).toBeInTheDocument(); cleanup(); await beat();
    h.said = false; await boot("/today", "Primary"); h.said = true; paid(); fireEvent.click(bar().getByRole("button", { name: /^Inbox/ })); await beat(); expect(names()).toEqual(["Today", "My tasks", "Add a task", "Inbox", "More"]); expect(places()).toBe(5); expect(screen.getByRole("button", { name: "Open menu" })).toBeInTheDocument();
  }, 30_000);
  it("Scan a card on the icon: offered when one of their teams' CRM is open, taken away when none is, and nothing is said before that's known", async () => {
    phone(); paid(); await boot("/today", "Primary"); expect(h.offers).toEqual([false]); cleanup(); h.offers.length = 0; await beat();
    paid(R); await boot("/today", "Primary"); expect(h.offers).toEqual([true]); cleanup(); h.offers.length = 0; await beat();
    h.answered = false; await boot("/today", "Primary"); expect(h.offers).toEqual([]);
  }, 30_000);
  it("one of them has it: the bar has it", async () => {
    phone(); paid(R); await boot("/today", "Primary"); expect(bar().getByRole("button", { name: /^CRM/ })).toBeInTheDocument();
  }, 20_000);
});
