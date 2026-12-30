/* Campaigns is only for the workspaces it's on in: every way to it is there together, or none of them is. */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeTestCrm, type TestCrm } from "../data/testkit";
import { crmPath } from "../router";
import type { CrmRoute } from "../contracts";
import { goKey, KEYS, keysFor, titleOf } from "./nav";
import { placeKey } from "./pages";
import { Palette } from "./Palette";
import { Shell } from "./Shell";
import { Shortcuts } from "./Shortcuts";

vi.mock("../views/home/HomePage", () => ({ HomePage: () => <h1>Home page</h1> }));
vi.mock("../views/campaigns/CampaignsPage", () => ({ CampaignsPage: ({ route }: { route: CrmRoute }) => <h1>Campaigns page {crmPath(route)}</h1> }));
vi.mock("../../entryChunks", async (real) => ({ ...(await real<object>()), switchArea: vi.fn() }));
vi.mock("../../lib/lazyLoad", async (real) => ({ ...(await real<object>()), prefetchWhenIdle: () => () => {} }));
vi.mock("../../auth/AuthProvider", () => ({ useAuth: () => ({ configured: true, signOut: vi.fn() }) }));

const space = { id: "ws-foundrise", name: "Foundrise", logoUrl: null, role: "owner" as const }, theme = { theme: "light" as const, flip: vi.fn(), choice: "light" as const, choose: vi.fn() };
let crm: TestCrm;
async function open(on: boolean, path = "/crm") {
  window.history.replaceState({}, "", path); crm = makeTestCrm(on ? {} : { campaigns: false }); const C = crm.Wrapper;
  render(<C><Shell access={{ workspaces: [space], workspace: space, choose: vi.fn() }} theme={theme} /></C>); if (path === "/crm") await screen.findByRole("heading", { name: "Home page" });
}
const side = () => within(screen.getByRole("complementary", { name: "Sidebar" })), press = (k: string, o: KeyboardEventInit = {}) => fireEvent.keyDown(window, { key: k, ...o });
beforeEach(() => { void Palette; void Shortcuts; localStorage.clear(); sessionStorage.clear(); });
afterEach(() => { window.history.replaceState({}, "", "/"); });

describe.each([["on", true], ["off", false]] as const)("switched %s", (_, on) => {
  it("the sidebar", async () => {
    await open(on); const all = side().getAllByRole("link").map((x) => x.textContent!.trim());
    expect(all.includes("Campaigns")).toBe(on); if (!on) return;
    expect(all.slice(all.indexOf("Emails"), all.indexOf("Emails") + 3)).toEqual(["Emails", "Campaigns", "Calls"]);
    fireEvent.click(side().getByRole("link", { name: "Campaigns" })); await screen.findByRole("heading", { name: "Campaigns page /crm/campaigns" });
    expect(side().getByRole("link", { name: "Campaigns" }).getAttribute("aria-current")).toBe("page"); expect(document.title).toContain("Campaigns · Kanbo CRM");
  });
  it("g then m", async () => { await open(on); press("g"); press("m"); await waitFor(() => expect(window.location.pathname).toBe(on ? "/crm/campaigns" : "/crm")); });
  it("the plus button's menu", async () => {
    await open(on); fireEvent.click(side().getByRole("button", { name: "Create" })); const menu = within(await screen.findByRole("menu")), item = menu.queryByRole("menuitem", { name: "Campaign" });
    expect(!!item).toBe(on); if (!item) return; fireEvent.click(item); await waitFor(() => expect(window.location.pathname).toBe("/crm/campaigns/new"));
  });
  it("⌘K, by any of its names", async () => {
    await open(on); press("k", { metaKey: true }); const box = await screen.findByRole("combobox"); fireEvent.change(box, { target: { value: "newsletter" } });
    if (!on) { await new Promise((r) => setTimeout(r, 250)); expect(screen.queryByRole("option", { name: /campaign/i })).toBeNull(); return; }
    await waitFor(() => expect(screen.getAllByRole("option", { name: /campaign/i }).length).toBeGreaterThanOrEqual(2)); fireEvent.click(screen.getByRole("option", { name: /New campaign/ })); await waitFor(() => expect(window.location.pathname).toBe("/crm/campaigns/new"));
  });
  it("the sheet of shortcuts", async () => { await open(on); press("?"); const sheet = await screen.findByRole("dialog", { name: "Keyboard shortcuts" }); expect(within(sheet).queryAllByText("Campaigns")).toHaveLength(on ? 1 : 0); expect(within(sheet).getByText("Calls")).toBeTruthy(); });
  it("an address somebody was sent still opens the page, which says what's what", async () => { await open(on, "/crm/campaigns/8/report"); await screen.findByRole("heading", { name: "Campaigns page /crm/campaigns/8/report" }); });
});

it("the keys on the sheet are the keys that work, each once", () => {
  for (const campaigns of [true, false]) {
    const rows = keysFor({ campaigns }).find((g) => g.group === "Go to")!.rows; expect(new Set(rows.map((r) => r.keys)).size).toBe(rows.length); expect(rows.some((r) => r.label === "Campaigns")).toBe(campaigns);
    for (const r of rows) expect(goKey(r.keys.slice(2), { campaigns, objects: ["companies", "people", "deals"].map((slug) => ({ slug, enabled: true })) }), r.keys).toBeTruthy();
  }
  expect(KEYS.find((g) => g.group === "Go to")!.rows.some((r) => r.label === "Campaigns")).toBe(false);
});
it("each page of it has a title of its own", () => {
  const t = (r: Partial<Extract<CrmRoute, { page: "campaigns" }>>) => titleOf({ page: "campaigns", ...r }, { members: [], sequences: [], workflows: [], dashboards: [], object: () => undefined, list: () => undefined } as unknown as Parameters<typeof titleOf>[1]);
  expect([t({}), t({ id: "new" }), t({ id: "8" }), t({ id: "8", view: "report" }), t({ tab: "contacts" }), t({ tab: "audiences", id: "2" }), t({ tab: "settings" })]).toEqual(["Campaigns", "New campaign", "Campaign", "Campaign report", "Contacts · Campaigns", "Audiences · Campaigns", "Settings · Campaigns"]);
});
it("something that opens over its page isn't somewhere else: the page stays where it was read to", () => {
  const k = (r: Partial<Extract<CrmRoute, { page: "campaigns" }>>) => placeKey({ page: "campaigns", ...r });
  expect(k({ id: "new" })).toBe(k({})); expect(k({ tab: "contacts", id: "17" })).toBe(k({ tab: "contacts" })); expect(k({ tab: "settings", id: "2" })).toBe(k({ tab: "settings" }));
  const apart = [k({}), k({ id: "8" }), k({ id: "9" }), k({ id: "8", view: "report" }), k({ id: "8", view: "design" }), k({ tab: "contacts" }), k({ tab: "contacts", id: "import" }), k({ tab: "audiences" }), k({ tab: "audiences", id: "2" }), k({ tab: "settings" })]; expect(new Set(apart).size).toBe(apart.length);
});
