import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { makeTestCrm, type TestCrm } from "../data/testkit";
import { resetSafety } from "../../lib/safety";
import { screenOf } from "../../test/screen";
import { useOverlays, type ShellOverlays } from "./overlays";
import { Palette } from "./Palette";
import { Shortcuts } from "./Shortcuts";
import { go } from "../router";
import { offerCalendar, setCalendarTrip } from "../views/email/calendarTrip";
import { Shell } from "./Shell";
import { crmLeftAt } from "../../lib/appBar";

// what other parts open: only that they were asked to matters here
const opened = vi.hoisted(() => ({ log: [] as [string, Record<string, unknown>][] }));
const fake = vi.hoisted(() => (name: string) => (p: Record<string, unknown>) => { opened.log.push([name, p]); return null; });
vi.mock("../views/record/CreateRecord", () => ({ CreateRecord: fake("create") }));
vi.mock("../views/record/NewTask", () => ({ NewTask: fake("task") }));
vi.mock("../views/record/NewNote", () => ({ NewNote: fake("note") }));
vi.mock("../views/record/RecordPeek", () => ({ RecordPeek: fake("peek") }));
vi.mock("../views/record/RecordPage", () => ({ RecordPage: () => <h1>A record</h1> }));
vi.mock("../views/record/TasksPage", () => ({ TasksPage: () => <h1>Tasks page</h1> }));
vi.mock("../views/settings/Objects", () => ({ NewObject: fake("object"), ObjectsSection: () => null }));
vi.mock("../views/record/MeetingSheet", () => ({ MeetingSheet: fake("meeting") }));
vi.mock("../views/record/Research", () => ({ Research: fake("research"), default: () => null }));
vi.mock("../views/ask/AskPanel", () => ({ AskPanel: ({ onClose }: { onClose(): void }) => <aside aria-label="Ask beside"><button onClick={onClose}>Close Ask</button></aside> }));
vi.mock("../views/lists/AddToList", () => ({ AddToList: fake("list") }));
vi.mock("../views/email/Composer", () => ({ Composer: fake("compose"), footerLine: () => "" }));
vi.mock("../views/email/connect", async (real) => ({ ...(await real<object>()), NewMailbox: () => <i data-testid="new-mailbox" /> }));
vi.mock("../views/email/calendar", () => ({ CalendarGuide: fake("calendar") }));
vi.mock("../views/home/HomePage", () => ({ HomePage: () => <><header className="kck-page-head"><h1>Home page</h1></header><input aria-label="A field" /><Grab /></> }));
vi.mock("../views/table/CollectionPage", () => ({ CollectionPage: ({ route }: { route: { slug?: string } }) => <h1>{route.slug} table</h1> }));
vi.mock("../../entryChunks", async (real) => ({ ...(await real<object>()), switchArea: vi.fn() }));
vi.mock("../../lib/lazyLoad", async (real) => ({ ...(await real<object>()), prefetchWhenIdle: () => () => {} }));

let ov: ShellOverlays;
function Grab() { ov = useOverlays(); return null; }
let crm: TestCrm;
const space = { id: "ws-foundrise", name: "Foundrise", logoUrl: null, role: "owner" as const };
const theme = { theme: "light" as const, flip: vi.fn(), choice: "light" as const, choose: vi.fn() };
const auth = vi.hoisted(() => ({ configured: true, signOut: vi.fn() }));
vi.mock("../../auth/AuthProvider", () => ({ useAuth: () => auth }));
const key = (k: string, o: KeyboardEventInit = {}, el: Element | Window = window) => fireEvent.keyDown(el, { key: k, ...o });
const side = () => screen.getByRole("complementary", { name: "Sidebar" });
async function open(path = "/crm", before?: (c: TestCrm) => void, opts: Parameters<typeof makeTestCrm>[0] = {}) {
  window.history.replaceState({}, "", path);
  crm = makeTestCrm(opts);
  before?.(crm);
  const C = crm.Wrapper;
  render(<C><Shell access={{ workspaces: [space, { ...space, id: "ws-2", name: "Second" }], workspace: space, choose: vi.fn() }} theme={theme} /></C>);
  if (path === "/crm") await screen.findByRole("heading", { name: "Home page" });
}

beforeAll(() => { void Palette; void Shortcuts; });
beforeEach(() => { opened.log.length = 0; localStorage.clear(); sessionStorage.clear(); });
afterEach(() => { window.history.replaceState({}, "", "/"); });

describe("confetti for the team", () => {
  const party = () => document.querySelector(".kcs-party");
  const notice = (c: TestCrm, id: string, readAt: string | null = null) => {
    const me = c.backend.space.me.id;
    c.backend.space.notices.set(id, { id, workspaceId: "ws-foundrise", userId: me, kind: "workflow", title: "Northwind is won", body: "", link: "/crm/o/deals/d1?celebrate=1", actor: null, readAt, createdAt: "2031-01-01T10:00:00.000000Z" });
  };
  const nothing = () => new Promise((r) => setTimeout(r, 60));

  it("an address that asks for it plays it once, and the address forgets it", async () => {
    await open("/crm/o/deals/d1?celebrate=1");
    await waitFor(() => expect(party()).not.toBeNull());
    expect(window.location.pathname + window.location.search).toBe("/crm/o/deals/d1");
  });

  it("an unread celebration plays the next time they look, and only then", async () => {
    await open("/crm", (c) => notice(c, "win"));
    await waitFor(() => expect(party()).not.toBeNull());
    cleanup();
    await open("/crm", (c) => notice(c, "win"));
    await nothing();
    expect(party()).toBeNull();
  });

  it("one already read doesn't", async () => {
    await open("/crm", (c) => notice(c, "win", "2031-01-01T11:00:00.000000Z"));
    await nothing();
    expect(party()).toBeNull();
  });
});

describe("the sidebar", () => {
  it("links to every page, object and list, and marks where you are", async () => {
    await open();
    const nav = within(side());
    for (const name of ["Tasks", "Notes", "Emails", "Calls", "Reports", "Sequences", "Workflows", "Companies", "People", "Deals", "Ask Kanbo", "Settings"]) expect(nav.getByRole("link", { name }), name).toBeTruthy();
    const all = nav.getAllByRole("link").map((x) => x.textContent!.trim()), order = ["Reports", "Sequences", "Workflows", "Companies"].map((n) => all.indexOf(n));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(order[2]).toBe(order[0] + 2);
    expect(nav.queryByText("Automations")).toBeNull();
    expect(nav.getByRole("link", { name: "Home" }).getAttribute("aria-current")).toBe("page");
    expect(nav.getByRole("link", { name: "People" }).getAttribute("href")).toBe("/crm/o/people");
    fireEvent.click(nav.getByRole("link", { name: "People" }));
    await screen.findByRole("heading", { name: "people table" });
    expect(window.location.pathname).toBe("/crm/o/people");
    expect(nav.getByRole("link", { name: "People" }).getAttribute("aria-current")).toBe("page");
    expect(document.title).toContain("People · Kanbo CRM");
  });

  it("makes a new object where you are, and keeps messages clear of its foot", async () => {
    await open();
    expect(document.body.style.getPropertyValue("--kcs-side-w")).toMatch(/^2\d\dpx$/);
    fireEvent.click(within(side()).getByRole("button", { name: "New object" }));
    await waitFor(() => expect(opened.log.map((x) => x[0])).toContain("object"));
    expect(window.location.pathname).toBe("/crm");
    key("[");
    expect(document.body.style.getPropertyValue("--kcs-side-w")).toBe("56px");
  });

  it("becomes a rail of named icons and remembers it", async () => {
    await open();
    fireEvent.click(within(side()).getByRole("button", { name: "Hide the sidebar" }));
    expect(side().hasAttribute("data-rail")).toBe(true);
    expect(within(side()).getByRole("link", { name: "People" })).toBeTruthy();
    await waitFor(() => expect(localStorage.getItem("kanbo-crm-sidebar")).toContain('"collapsed":true'));
    key("[");
    expect(side().hasAttribute("data-rail")).toBe(false);
  });

  it("leaves for the Kanbo page they came from, in the page", async () => {
    sessionStorage.setItem("kanbo-crm-from", "/p/p-launch");
    await open();
    const back = within(side()).getByRole("link", { name: "Back to Kanbo" });
    expect(back.getAttribute("href")).toBe("/p/p-launch");
    fireEvent.click(back);
    const { switchArea } = await import("../../entryChunks");
    expect(switchArea).toHaveBeenCalledWith("/p/p-launch");
  });

  it("keeps favourites in order: Alt and an arrow moves one, and it's saved", async () => {
    await open();
    const [a, b] = crm.engine().crm().lists.length > 1 ? crm.engine().crm().lists : [];
    const c = crm.engine().crm();
    await act(async () => { for (const f of c.favorites) await c.act.toggleFavorite(f.kind, f.refId); });
    await act(async () => { await c.act.toggleFavorite("list", a.id); await c.act.toggleFavorite("list", b.id); });
    const box = within(side()).getByRole("region", { name: "Favourites" });
    const names = () => within(box).getAllByRole("link").map((x) => x.textContent);
    expect(names()).toEqual([a.name, b.name]);
    fireEvent.keyDown(within(box).getByRole("link", { name: b.name }), { key: "ArrowUp", altKey: true });
    expect(names()).toEqual([b.name, a.name]);
    await waitFor(() => { const f = [...crm.engine().crm().favorites].sort((x, y) => x.position - y.position); expect(f.map((x) => x.refId)).toEqual([b.id, a.id]); });
    expect(names()).toEqual([b.name, a.name]);
  });

  it("shows a favourite note however old it is", async () => {
    await open("/crm", (c) => {
      const { notes } = c.backend.space, [n] = notes.values();
      notes.set("first", { ...n, id: "first", title: "The very first plan", updatedAt: "2020-01-01T09:00:00.000000Z" });
      for (let i = 0; i < 510; i++) notes.set(`f${i}`, { ...n, id: `f${i}`, title: `Filler ${i}` });
    });
    await act(async () => { await crm.engine().crm().act.toggleFavorite("note", "first"); });
    const link = await within(within(side()).getByRole("region", { name: "Favourites" })).findByRole("link", { name: "The very first plan" });
    expect(link.getAttribute("href")).toBe("/crm/notes/first");
  });
});

describe("your account, from the workspace's menu", () => {
  const menu = async () => { await open(); fireEvent.click(within(side()).getByRole("button", { name: /^Foundrise/ })); return screen.findByRole("menu"); };
  const item = (name: RegExp) => screen.getByRole("menuitem", { name });

  it("goes to your account and notification settings in Kanbo, and signs you out", async () => {
    const { switchArea } = await import("../../entryChunks");
    await menu();
    fireEvent.click(item(/^Your account/));
    expect(switchArea).toHaveBeenLastCalledWith("/today?settings=profile");
    fireEvent.click(within(side()).getByRole("button", { name: /^Foundrise/ }));
    fireEvent.click(item(/^Notification settings/));
    expect(switchArea).toHaveBeenLastCalledWith("/today?settings=notifications");
    fireEvent.click(within(side()).getByRole("button", { name: /^Foundrise/ }));
    fireEvent.click(item(/^Sign out/));
    expect(auth.signOut).toHaveBeenCalledTimes(1);
  });

  it("offers no Sign out where nobody signs in", async () => {
    auth.configured = false;
    try { await menu(); expect(screen.queryByRole("menuitem", { name: /^Sign out/ })).toBeNull(); } finally { auth.configured = true; }
  });

  it("sets the theme: light, dark or this device's", async () => {
    await menu();
    fireEvent.click(item(/^Theme/));
    expect(await screen.findByRole("menuitemcheckbox", { name: "Light" })).toHaveAttribute("aria-checked", "true");
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Same as this device" }));
    expect(theme.choose).toHaveBeenCalledWith("system");
  });

  it("Help brings the setup steps back once they've been put away", async () => {
    localStorage.setItem(`kanbo-crm-started:ws-foundrise:${makeTestCrm().backend.space.me.id}`, "1");
    await menu();
    fireEvent.click(item(/^Help/));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Show the setup steps" }));
    expect(Object.entries(localStorage).find(([k]) => k.startsWith("kanbo-crm-started"))?.[1]).toBe("0");
  });
});

describe("the order of the lists", () => {
  const box = () => within(within(side()).getByRole("region", { name: "Lists" }));
  const names = () => box().getAllByRole("link").map((x) => x.textContent);
  const many = (n: number) => act(() => crm.engine().crm().act.model(async () => {
    const c = crm;
    const [one] = [...c.backend.space.lists.values()].filter((l) => !l.archived);
    for (const l of [...c.backend.space.lists.values()]) c.backend.space.lists.delete(l.id);
    for (let i = 1; i <= n; i++) c.backend.space.lists.set(`l${i}`, { ...one, id: `l${i}`, name: `List ${String(n + 1 - i).padStart(2, "0")}`, position: i });
  }));

  it("eight, then all of them, and it remembers", async () => {
    await open(); await many(14);
    expect(names()).toHaveLength(8);
    fireEvent.click(box().getByRole("button", { name: "Show all 14" }));
    expect(names()).toHaveLength(14);
    cleanup();
    await open(); await many(14);
    expect(names()).toHaveLength(14);
    fireEvent.click(box().getByRole("button", { name: "Show fewer" }));
    expect(names()).toHaveLength(8);
  });

  it("moving one makes the order theirs, from the row's menu or with Alt and an arrow; a new one goes last", async () => {
    await open(); await many(3);
    expect(names()).toEqual(["List 03", "List 02", "List 01"]);
    fireEvent.click(box().getByRole("button", { name: "Options for List 01" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /^Move up/ }));
    expect(names()).toEqual(["List 03", "List 01", "List 02"]);
    fireEvent.keyDown(box().getByRole("link", { name: "List 02" }), { key: "ArrowUp", altKey: true });
    expect(names()).toEqual(["List 03", "List 02", "List 01"]);
    cleanup();
    await open(); await many(4);
    expect(names()[3]).toBe("List 01");                    // l4: new since, so last
    fireEvent.click(box().getByRole("button", { name: "Order of the lists" }));
    fireEvent.click(await screen.findByRole("menuitemcheckbox", { name: "A to Z" }));
    expect(names()).toEqual(["List 01", "List 02", "List 03", "List 04"]);
  });

  it("the open list shows even past the eighth", async () => {
    await open(); await many(14);
    act(() => { window.history.pushState({}, "", "/crm/l/l12"); window.dispatchEvent(new PopStateEvent("popstate")); });
    expect(names()).toHaveLength(9);
    expect(names()[8]).toBe("List 03");
  });
});

describe("Ask beside the page", () => {
  const panel = () => screen.queryByRole("complementary", { name: "Ask beside" });
  it("opens from the top bar and with ⌘J, one at a time, and goes the same way", async () => {
    await open();
    const button = await within(document.querySelector<HTMLElement>(".kck-page-head")!).findByRole("button", { name: "Ask Kanbo" });
    fireEvent.click(button);
    await waitFor(() => expect(panel()).not.toBeNull());
    expect(button).toHaveAttribute("aria-pressed", "true");
    act(() => ov.openAsk({ question: "Who's quiet?" }));
    expect(screen.getAllByRole("complementary", { name: "Ask beside" })).toHaveLength(1);
    key("j", { metaKey: true });
    await waitFor(() => expect(panel()).toBeNull());
    key("j", { metaKey: true }, screen.getByLabelText("A field"));   // from a field too
    await waitFor(() => expect(panel()).not.toBeNull());
  });
});

describe("a record and Ask beside a page without the width for both", () => {
  const isRail = () => side().classList.contains("rail") || !within(side()).queryByText("Notifications");
  it("folds the sidebar while both are open, lets them open it anyway, and keeps none of it", async () => {
    const real = window.matchMedia;
    window.matchMedia = ((q: string) => ({ ...real(q), matches: q.includes("1500") })) as typeof window.matchMedia;
    try {
      await open();
      act(() => ov.peekRecord("r1"));
      expect(isRail()).toBe(false);
      act(() => ov.openAsk());
      await waitFor(() => expect(isRail()).toBe(true));
      key("[");
      await waitFor(() => expect(isRail()).toBe(false));
      key("[");
      await waitFor(() => expect(isRail()).toBe(true));
      key("j", { metaKey: true });
      await waitFor(() => expect(isRail()).toBe(false));
      expect(localStorage.getItem("kanbo-crm-sidebar") ?? "").not.toContain('"collapsed":true');
    } finally { window.matchMedia = real; }
  });
});

describe("going somewhere with the keyboard", () => {
  const main = () => document.getElementById("main")!;
  const said = () => screen.getAllByRole("status")[0].textContent;
  it("opening something from its list carries on from what opened, not from the top of the page", async () => {
    for (const path of ["/crm/reports", "/crm/sequences", "/crm/workflows", "/crm/settings/lists"]) {
      await open(path);
      const link = await waitFor(() => { const a = main().querySelector<HTMLElement>(`a[href^="${path}/"]`); expect(a).not.toBeNull(); return a!; }, { timeout: 5000 });
      act(() => link.focus());
      fireEvent.click(link);
      expect(window.location.pathname).toMatch(new RegExp(`^${path}/`));
      expect(link.isConnected).toBe(false);
      expect(main()).toHaveFocus();
      cleanup();
    }
  }, 20_000);

  it("the same when it's a dialog that led there: once it's gone, so has where it was opened from", async () => {
    await open("/crm/reports");
    const box = document.body.appendChild(document.createElement("button"));
    box.focus();
    act(() => go({ page: "settings", section: "rules" }));
    expect(box).toHaveFocus();
    box.remove();
    await waitFor(() => expect(main()).toHaveFocus());
  });

  it("each part of settings has its own name, in the tab and out loud, and what was pressed keeps the keyboard", async () => {
    await open("/crm/settings");
    const nav = await screen.findByRole("navigation", { name: "CRM settings" }, { timeout: 5000 });
    expect(document.title).toBe("(2) General · Settings · Kanbo CRM");
    for (const name of ["People and access", "Rules"]) {
      const link = within(nav).getByRole("link", { name });
      act(() => link.focus());
      fireEvent.click(link);
      expect(document.title).toBe(`(2) ${name} · Settings · Kanbo CRM`);
      expect(said()).toBe(`${name} · Settings`);
      expect(screen.getByRole("heading", { level: 1, name })).toBeInTheDocument();
      expect(link).toHaveFocus();
    }
    act(() => go({ page: "settings", section: "objects", id: "companies" }));
    expect(said()).toBe("Companies · Settings");
    act(() => go({ page: "settings", section: "members", id: crm.backend.space.me.id }));
    expect(said()).toBe(`${crm.backend.space.me.name} · Settings`);
  }, 20_000);
});

describe("Back", () => {
  const beat = (ms = 60) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
  const back = async () => { window.history.back(); await beat(); };
  const besides = () => ov.askContext()?.recordId;
  const real = window.matchMedia;
  const wide = (w: number) => { window.matchMedia = ((q: string) => ({ ...real(q), matches: w <= Number(/max-width: (\d+)px/.exec(q)?.[1] ?? 0) })) as typeof window.matchMedia; };
  afterEach(() => { cleanup(); window.matchMedia = real; });
  async function fromTheHomePage() {
    await open("/crm");
    act(() => go({ page: "object", slug: "deals" }));
    await screen.findByRole("heading", { name: "deals table" });
    await beat();
  }

  it("in the app the bar is Kanbo's own five with the CRM lit, and the menu, search and notifications are at the top of the page", async () => {
    wide(375);
    (window as { Capacitor?: unknown }).Capacitor = { isNativePlatform: () => true, getPlatform: () => "ios" };
    try {
      await fromTheHomePage();
      const bar = screen.getByRole("navigation", { name: "Main" });
      expect(within(bar).getAllByRole("button").map((b) => b.getAttribute("aria-label") ?? b.textContent)).toEqual(["Today", "My tasks", "Create", "Inbox", "CRM"]);
      expect(within(bar).getByRole("button", { current: "page" })).toHaveTextContent("CRM");
      fireEvent.click(within(bar).getByRole("button", { name: "My tasks" }));
      const { switchArea } = await import("../../entryChunks");
      expect(switchArea).toHaveBeenCalledWith("/tasks");
      expect(crmLeftAt()).toBe("/crm/o/deals");              // …and its button comes back to where they were
    } finally { delete (window as { Capacitor?: unknown }).Capacitor; sessionStorage.clear(); }
  });

  it("in the app its home, its lists and a record can be pulled down, and then everything on them is read again", async () => {
    wide(375);
    (window as { Capacitor?: unknown }).Capacitor = { isNativePlatform: () => true, getPlatform: () => "ios" };
    const finger = (type: string, y: number) => { const e = Object.assign(new Event(type, { bubbles: true, cancelable: true }), { touches: type === "touchend" ? [] : [{ identifier: 1, clientX: 150, clientY: y }] }); act(() => { screen.getByRole("main").querySelector("h1")!.dispatchEvent(e); }); };
    const pull = (by: number) => { finger("touchstart", 120); finger("touchmove", 120 + by); const there = !!document.querySelector(".kpull:not([data-gone])"); finger("touchend", 0); return there; };
    try {
      await open("/crm"); (document.activeElement as HTMLElement | null)?.blur();
      const boot = vi.spyOn(crm.backend, "boot"); expect(pull(200)).toBe(true); expect(boot).toHaveBeenCalledTimes(1);
      expect(await screen.findByText("Updated just now", undefined, { timeout: 3000 })).toHaveAttribute("role", "status");
      for (const [to, can] of [[{ page: "object", slug: "deals" }, true], [{ page: "list", id: "l1" }, true], [{ page: "record", slug: "deals", id: "d1" }, true], [{ page: "tasks" }, false]] as const) { act(() => go(to)); await beat(); expect([to.page, pull(60)]).toEqual([to.page, can]); }
    } finally { delete (window as { Capacitor?: unknown }).Capacitor; sessionStorage.clear(); }
  });

  it.each([false, true])("in the app the menu, the search and the keys lead to Ask Kanbo only where AI works (%s)", async (ai) => {
    wide(375);
    (window as { Capacitor?: unknown }).Capacitor = { isNativePlatform: () => true, getPlatform: () => "ios" };
    localStorage.setItem("kanbo-ai", "on");
    try {
      await open("/crm", undefined, { ai });
      fireEvent.click(screen.getByRole("button", { name: "Open menu" }));
      const menu = within(await screen.findByRole("dialog", { name: "Menu" }));
      expect(menu.getByRole("link", { name: "Settings" })).toBeInTheDocument(); expect(!!menu.queryByRole("button", { name: "Ask Kanbo" })).toBe(ai);
      fireEvent.click(menu.getByRole("button", { name: "Search" }));
      const box = await screen.findByRole("combobox", { name: "Search records, pages and actions" }), offered = () => screen.queryAllByRole("option").map((o) => o.textContent).join("|");
      for (const words of ["Castleford", "ask"]) { fireEvent.change(box, { target: { value: words } }); await beat(); expect(offered().includes("Ask Kanbo")).toBe(ai); }
      fireEvent.keyDown(box, { key: "Escape" }); await beat();
      key("j", { metaKey: true }); await beat();
      expect(!!screen.queryByRole("complementary", { name: "Ask beside" })).toBe(ai);
    } finally { delete (window as { Capacitor?: unknown }).Capacitor; sessionStorage.clear(); localStorage.clear(); }
  });

  it("on a phone closes the record that covers the page, then the menu, and only then leaves", async () => {
    wide(375);
    await fromTheHomePage();
    act(() => ov.peekRecord("r1"));
    await beat();
    expect(besides()).toBe("r1");
    await back();
    expect(besides()).toBeUndefined();
    expect(window.location.pathname).toBe("/crm/o/deals");
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    await beat();
    expect(screen.getByRole("dialog", { name: "Menu" })).toBeInTheDocument();
    await back();
    expect(screen.queryByRole("dialog", { name: "Menu" })).toBeNull();
    expect(window.location.pathname).toBe("/crm/o/deals");
    await back();
    expect(window.location.pathname).toBe("/crm");
  });

  it("the menu that's open on a phone's layout goes when the tablet is turned and the sidebar is there", async () => {
    const page = screenOf(744);
    await open("/crm");
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    await beat();
    expect(screen.getByRole("dialog", { name: "Menu" })).toBeInTheDocument();
    page.turn(1133); await beat();
    expect(screen.queryByRole("dialog", { name: "Menu" })).toBeNull();
    page.turn(744); await beat();
    expect(screen.queryByRole("dialog", { name: "Menu" })).toBeNull();
  });

  it("on a wide screen, with the record beside the page, goes back a page", async () => {
    wide(1280);
    await fromTheHomePage();
    const steps = window.history.length;
    act(() => ov.peekRecord("r1"));
    await beat();
    expect(besides()).toBe("r1");
    expect(window.history.length).toBe(steps);
    await back();
    expect(window.location.pathname).toBe("/crm");
  });
});

describe("back from Google with a new mailbox", () => {
  it("is looked for from one place, on every page, email's own included", async () => {
    await open();
    const one = await screen.findByTestId("new-mailbox", {}, { timeout: 4000 });
    for (const name of ["Emails", "Sequences"]) {
      fireEvent.click(within(side()).getByRole("link", { name }));
      await waitFor(() => expect(window.location.pathname).toBe(`/crm/${name.toLowerCase()}`));
      await screen.findByRole("heading", { name });
      expect(screen.getAllByTestId("new-mailbox")).toEqual([one]);   // the same one: moving about doesn't start it again
    }
  });
});

describe("what Ask is told", () => {
  it("the page as it described itself, or the object its address is on", async () => {
    await open("/crm");
    act(() => ov.askAbout({ page: "reports", reportId: "rep-1" }));
    expect(ov.askContext()).toMatchObject({ page: "reports", reportId: "rep-1" });
    act(() => ov.peekRecord("r1"));
    expect(ov.askContext()).toMatchObject({ reportId: "rep-1", recordId: "r1" });
    act(() => ov.askAbout(null));
    expect(ov.askContext()).toMatchObject({ page: "home", recordId: "r1" });
  });
});

describe("nothing in the sidebar jumps or hides", () => {
  it("a favourite's place is held until its name arrives", async () => {
    let gate!: ReturnType<TestCrm["backend"]["hold"]>;
    await open("/crm", (c) => { gate = c.backend.hold("recordsById"); });
    const box = within(side()).getByRole("region", { name: "Favourites" }), rows = () => box.querySelectorAll(".kcs-item").length;
    await gate.reached;
    const before = rows();
    expect(within(box).queryByRole("link", { name: "Castleford Homes" })).toBeNull();
    gate.release();
    await within(box).findByRole("link", { name: "Castleford Homes" });
    expect(rows()).toBe(before);
  });

  it("the page that's open is scrolled into sight when it isn't", async () => {
    const seen = vi.fn(), had = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element) { seen(this.textContent); };
    // everything below Reports is under the fold
    const rects = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const low = this.matches("a[href^='/crm/o/']");
      return { top: low ? 900 : 100, bottom: low ? 932 : 132, left: 0, right: 0, width: 0, height: 32 } as DOMRect;
    });
    try {
      await open();
      expect(seen).not.toHaveBeenCalled();
      key("g"); key("p");
      await screen.findByRole("heading", { name: "people table" });
      expect(seen).toHaveBeenCalledWith("People");
    } finally { Element.prototype.scrollIntoView = had; rects.mockRestore(); }
  });
});

describe("the keys", () => {
  it("make things, and never while typing or in a dialog", async () => {
    await open();
    key("n", {}, screen.getByLabelText("A field"));
    key("n", { metaKey: true });
    expect(opened.log).toEqual([]);
    key("n");
    await waitFor(() => expect(opened.log[0]?.[0]).toBe("note"));
    key("t");
    await waitFor(() => expect(opened.log.some(([n]) => n === "task")).toBe(true));
  });

  it("G then a letter goes there", async () => {
    await open();
    key("g"); key("p");
    await screen.findByRole("heading", { name: "people table" });
    key("g"); key("t");
    await screen.findByRole("heading", { name: "Tasks page" });
  });

  it("act on the ticked rows, else the open record", async () => {
    await open();
    const people = crm.object("people");
    const ids = (await crm.backend.records(people.id)).slice(0, 2).map((r) => r.id);
    act(() => ov.setSelection({ src: { objectId: people.id }, recordIds: ids }));
    expect(ov.target()).toMatchObject({ from: "selection", recordIds: ids });
    key("e");
    await waitFor(() => expect(opened.log.find(([n]) => n === "list")?.[1]).toMatchObject({ recordIds: ids, objectId: people.id }));
    act(() => { ov.setSelection(null); ov.peekRecord(ids[0]); });
    expect(ov.target()).toMatchObject({ from: "peek", recordIds: [ids[0]] });
    key("t");
    await waitFor(() => expect(opened.log.filter(([n]) => n === "task").pop()?.[1]).toMatchObject({ recordIds: [ids[0]] }));
    key("Escape");
    await waitFor(() => expect(ov.target()).toBeNull());
  });

  it("? lists them", async () => {
    await open();
    key("?");
    const sheet = await screen.findByRole("dialog", { name: "Keyboard shortcuts" });
    // the pages with keys of their own have theirs (Emails: views/email/EmailsPage.tsx)
    const rows = (group: string) => [...within(sheet).getByRole("region", { name: group }).querySelectorAll("dl > div")].map((d) => `${d.querySelector("dd")!.textContent} ${d.querySelector("dt")!.textContent}`);
    expect(rows("Emails")).toEqual(["JorK The next or previous conversation", "R Reply", "A Reply all", "F Forward"]);
    for (const group of ["On a record", "Notifications", "Tables", "Boards"]) expect(rows(group).length).toBeGreaterThan(1);
  });
});

describe("⌘K", () => {
  const box = () => screen.findByRole("combobox", { name: "Search records, pages and actions" });
  const options = () => screen.getAllByRole("option").map((o) => o.textContent ?? "");

  it("finds a record by its name and opens it", async () => {
    await open();
    const person = (await crm.backend.records(crm.object("people").id))[0];
    key("k", { metaKey: true });
    fireEvent.change(await box(), { target: { value: person.name.slice(0, 6) } });
    await waitFor(() => expect(options()[0]).toContain(person.name));
    fireEvent.keyDown(await box(), { key: "Enter" });
    await screen.findByRole("heading", { name: "A record" });
    expect(window.location.pathname).toBe(`/crm/o/people/${person.id}`);
    expect(screen.queryByRole("dialog", { name: "Search the CRM" })).toBeNull();
    // …and next time it's the first thing offered
    key("k", { metaKey: true });
    await box();
    const recent = screen.queryByRole("group", { name: "Recent" });
    expect(recent === null || !recent.textContent?.includes(person.name)).toBe(true);   // it's the page's own record: its actions lead instead
    expect(screen.getByRole("group", { name: person.name })).toBeTruthy();
  });

  it("offers what's called that before somebody you opened last whose address has it", async () => {
    await open();
    const a = (o: string, s: string) => crm.attr(o, s).id, { backend } = crm;
    await backend.saveRecords(crm.object("companies").id, [{ values: { [a("companies", "name")]: "Quay & Vane", [a("companies", "domains")]: ["quayandvane.example"] } }]);
    const { saved: [tom] } = await backend.saveRecords(crm.object("people").id, [{ values: { [a("people", "name")]: { first: "Tom", last: "Reed", full: "Tom Reed" }, [a("people", "email_addresses")]: ["tom@quayandvane.example"] } }]);
    localStorage.setItem(`kanbo-crm-recent:${crm.workspaceId}:${backend.space.me.id}`, JSON.stringify([tom.id]));
    key("k", { metaKey: true });
    for (const typed of ["quay", "qua van", "quay and vane"]) {
      fireEvent.change(await box(), { target: { value: typed } });
      await waitFor(() => expect(options().flatMap((o) => /Quay & Vane|Tom Reed/.exec(o)?.[0] ?? []), typed).toEqual(["Quay & Vane", "Tom Reed"]));
      expect(options()[0]).toContain("Quay & Vane");
    }
    fireEvent.change(await box(), { target: { value: "tom@quayandvane.example" } });
    await waitFor(() => expect(options()[0]).toContain("Tom Reed"));
  });

  it("has two records that were merged as one among the recent ones", async () => {
    await open("/crm", (c) => {
      const o = c.object("companies").id, [kept, gone] = [...c.backend.space.records.values()].filter((r) => r.objectId === o);
      localStorage.setItem(`kanbo-crm-recent:${c.workspaceId}:${c.backend.space.me.id}`, JSON.stringify([gone.id, kept.id]));
      void c.backend.mergeRecords(kept.id, gone.id, { [c.attr("companies", "name").id]: "Kept Ltd" });
    });
    key("k", { metaKey: true });
    await waitFor(() => expect(options().filter((o) => o.includes("Kept Ltd"))).toHaveLength(1));
    expect(within(screen.getByRole("group", { name: "Recent" })).getAllByRole("option")).toHaveLength(1);
  });

  it("goes places and does things by name", async () => {
    await open();
    key("/");
    fireEvent.change(await box(), { target: { value: "deals" } });
    await waitFor(() => expect(options()[0]).toMatch(/^Deals/));
    fireEvent.change(await box(), { target: { value: "new note" } });
    await waitFor(() => expect(options().some((o) => o.startsWith("New note"))).toBe(true));
    fireEvent.click(screen.getAllByRole("option").find((o) => o.textContent?.startsWith("New note"))!);
    await waitFor(() => expect(opened.log.some(([n]) => n === "note")).toBe(true));
  });

  it("offers what fits the ticked rows first", async () => {
    await open();
    const people = crm.object("people");
    const ids = (await crm.backend.records(people.id)).slice(0, 3).map((r) => r.id);
    await act(async () => { await crm.engine().crm().backend.recordsById(ids); });
    act(() => ov.setSelection({ src: { objectId: people.id }, recordIds: ids }));
    key("k", { ctrlKey: true });
    const group = await screen.findByRole("group", { name: "3 people ticked" });
    expect(within(group).getByRole("option", { name: /Email them/ })).toBeTruthy();
    expect(within(group).getByRole("option", { name: /Add to a list/ })).toBeTruthy();
    expect(within(group).queryByRole("option", { name: /New note/ })).toBeNull();
  });

  it("does what the open record's own More menu does: looks up its details, researches it, and deletes it with Undo", async () => {
    await open("/crm");
    const [one, two, three] = await crm.backend.records(crm.object("people").id), look = vi.spyOn(crm.backend, "enrich");
    const choose = async (typed: string, label: string) => {
      key("k", { metaKey: true });
      fireEvent.change(await box(), { target: { value: typed } });
      const o = await waitFor(() => { const x = screen.getAllByRole("option").find((y) => y.textContent?.startsWith(label)); expect(x, label).toBeTruthy(); return x!; });
      fireEvent.click(o);
    };
    act(() => go({ page: "record", slug: "people", id: one.id }));
    await waitFor(() => expect(crm.engine().peek(one.id)).toBeTruthy());
    await choose("missing details", "Look up missing details");
    await waitFor(() => expect(look).toHaveBeenCalledWith([one.id]));
    await choose("research", "Research on the web");
    await waitFor(() => expect(opened.log.find(([n]) => n === "research")?.[1]).toMatchObject({ record: { id: one.id }, canWrite: true }));
    await choose("delete", "Delete person");
    await waitFor(() => expect(window.location.pathname).toBe("/crm/o/people"));
    expect(crm.engine().peek(one.id)).toBeUndefined();
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    expect(crm.engine().peek(one.id)?.name).toBe(one.name);

    // beside the table: the next one takes its place, and the last one's going closes it
    await act(async () => { await crm.engine().crm().backend.recordsById([two.id, three.id]); });
    act(() => ov.peekRecord(two.id, [two.id, three.id]));
    await choose("delete", "Delete person");
    await waitFor(() => expect(ov.target()?.recordIds).toEqual([three.id]));
    act(() => ov.peekRecord(three.id));
    await choose("delete", "Delete person");
    await waitFor(() => expect(ov.target()).toBeNull());
    expect(window.location.pathname).toBe("/crm/o/people");
  });

  it("only offers to change what they may change, and leaves ticked rows to their own bar", async () => {
    await open();
    await act(() => crm.engine().crm().act.model(async () => {
      const s = crm.backend.space, o = crm.object("people");
      s.objects.set(o.id, { ...o, access: { workspace: 1, members: {} } });
      s.members = s.members.map((m) => (m.id === s.me.id ? { ...m, role: "member" } : m));
      s.me = { ...s.me, role: "member" };
    }));
    const [one] = await crm.backend.records(crm.object("people").id), [co] = await crm.backend.records(crm.object("companies").id);
    await act(async () => { await crm.engine().crm().backend.recordsById([one.id, co.id]); });
    act(() => ov.peekRecord(one.id));
    key("k", { metaKey: true }); await box();
    const here = () => within(within(screen.getByRole("dialog", { name: "Search the CRM" })).getAllByRole("group")[0]).getAllByRole("option").map((o) => o.textContent);
    expect(here().join()).not.toMatch(/Delete|Look up/);
    expect(here().join()).toMatch(/Research on the web/);
    fireEvent.keyDown(await box(), { key: "Escape" });
    act(() => { ov.closePeek(); ov.setSelection({ src: { objectId: co.objectId }, recordIds: [co.id] }); });
    key("k", { metaKey: true }); await box();
    expect(here().join()).toMatch(/Look up/);
    expect(here().join()).not.toMatch(/Delete/);
  });

  it("a new deal made with a company open is that company's, from here and from the New menu; anything else starts empty", async () => {
    await open();
    const [co] = await crm.backend.records(crm.object("companies").id), field = crm.attr("deals", "associated_company").id, deals = crm.object("deals").id;
    await act(async () => { await crm.engine().crm().backend.recordsById([co.id]); });
    const made = () => opened.log.filter(([n]) => n === "create").map(([, p]) => [p.objectId, p.values]);
    const newDeal = async () => { key("k", { metaKey: true }); fireEvent.change(await box(), { target: { value: "new deal" } }); await waitFor(() => expect(options()[0]).toMatch(/^New deal/)); fireEvent.keyDown(await box(), { key: "Enter" }); };
    await newDeal();
    await waitFor(() => expect(made().pop()).toEqual([deals, undefined]));
    act(() => ov.peekRecord(co.id));
    await newDeal();
    await waitFor(() => expect(made().pop()).toEqual([deals, { [field]: [co.id] }]));
    opened.log.length = 0;
    fireEvent.click(within(side()).getByRole("button", { name: "Create" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /^Deal/ }));
    await waitFor(() => expect(made().pop()).toEqual([deals, { [field]: [co.id] }]));
    fireEvent.click(within(side()).getByRole("button", { name: "Create" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /^Company/ }));
    await waitFor(() => expect(made().pop()).toEqual([co.objectId, undefined]));
    // …and a task or a note is about it, as it is with the keys shown beside them
    fireEvent.click(within(side()).getByRole("button", { name: "Create" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /^Task/ }));
    await waitFor(() => expect(opened.log.find(([n]) => n === "task")?.[1]).toMatchObject({ recordIds: [co.id] }));
    fireEvent.click(within(side()).getByRole("button", { name: "Create" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /^Note/ }));
    await waitFor(() => expect(opened.log.find(([n]) => n === "note")?.[1]).toMatchObject({ recordId: co.id }));
  });

  it("tells deals of one name apart: who each is with, its stage and what it's worth", async () => {
    await open("/crm", (c) => {
      const [a, b] = [...c.backend.space.records.values()].filter((r) => r.objectId === c.object("deals").id), stage = c.attr("deals", "stage"), at = (id: string, title: string, value: number | null) => {
        const r = c.backend.space.records.get(id)!;
        c.backend.space.records.set(id, { ...r, name: "Launch campaign", values: { ...r.values, [c.attr("deals", "name").id]: "Launch campaign", [stage.id]: stage.config.options!.find((o) => o.title === title)!.id, [c.attr("deals", "value").id]: value } });
      };
      at(a.id, stage.config.options![0].title, 12000); at(b.id, stage.config.options![1].title, null);
    });
    const s = crm.backend.space, who = (id: string) => s.records.get((s.records.get(id)!.values[crm.attr("deals", "associated_company").id] as string[])[0])!.name;
    const [a, b] = [...s.records.values()].filter((r) => r.name === "Launch campaign"), [first, second] = crm.attr("deals", "stage").config.options!;
    key("k", { metaKey: true });
    fireEvent.change(await box(), { target: { value: "launch campaign" } });
    await waitFor(() => { expect(options().join("|")).toContain(`${who(a.id)} · ${first.title} · £12,000 · Deal`); expect(options().join("|")).toContain(`${who(b.id)} · ${second.title} · Deal`); });
  });

  it("an Enter that comes before the search has answered waits for it: the record they typed, and Ask only when there's none", async () => {
    await open();
    const co = [...crm.backend.space.records.values()].find((r) => r.objectId === crm.object("companies").id)!, type = async (value: string) => { key("k", { metaKey: true }); const b = await box(); fireEvent.change(b, { target: { value } }); fireEvent.keyDown(b, { key: "Enter" }); };
    await type(co.name);
    await waitFor(() => expect(window.location.pathname).toBe(`/crm/o/companies/${co.id}`));
    // still typing: that Enter was for other words
    await type("zzq");
    fireEvent.change(await box(), { target: { value: "zzqx" } });
    await screen.findByText(/^No record, page or action matches/);
    expect(window.location.pathname).toBe(`/crm/o/companies/${co.id}`);
    fireEvent.keyDown(await box(), { key: "Escape" });
    await type("zzqx whoever");
    await waitFor(() => expect(window.location.pathname).toBe("/crm/ask"));
  });

  it("forgives a slip: similar names come under everything that was found, and only when little was", async () => {
    await open("/crm", (c) => {
      const o = c.object("companies").id, [a, b, d] = [...c.backend.space.records.values()].filter((r) => r.objectId === o), call = (r: typeof a, name: string) => c.backend.space.records.set(r.id, { ...r, name, values: { ...r.values, [c.attr("companies", "name").id]: name } });
      call(a, "Castleford Foods"); call(b, "Castelford & Sons"); call(d, "Kastleford Dental");
      vi.spyOn(c.backend, "search");
    });
    const search = vi.mocked(crm.backend.search), group = (name: string) => screen.queryByRole("group", { name })?.textContent ?? null;
    key("k", { metaKey: true });
    fireEvent.change(await box(), { target: { value: "castelford" } });
    await waitFor(() => expect(group("Similar names")).toContain("Castleford Foods"));
    expect(group("Records")).toContain("Castelford & Sons");
    const at = (name: string) => options().findIndex((o) => o.includes(name));
    expect([at("Castelford & Sons"), at("Castleford Foods") < at("Kastleford Dental"), options().filter((o) => o.includes("Castelford & Sons")).length]).toEqual([0, true, 1]);
    expect(options().pop()).toMatch(/^Ask Kanbo/);
    // nothing by that spelling at all: the closest is what Enter opens, and it's never called a miss
    fireEvent.change(await box(), { target: { value: "castlefrod" } });
    await waitFor(() => expect(options()[0]).toContain("Castleford Foods"));
    expect(screen.queryByText(/^No record, page or action matches/)).toBeNull();
    fireEvent.keyDown(await box(), { key: "Enter" });
    await waitFor(() => expect(window.location.pathname).toBe(`/crm/o/companies/${[...crm.backend.space.records.values()].find((r) => r.name === "Castleford Foods")!.id}`));
    // plenty found: nobody's asked to guess
    search.mockClear();
    search.mockResolvedValue([...crm.backend.space.records.values()].slice(0, 6));
    key("k", { metaKey: true });
    fireEvent.change(await box(), { target: { value: "castle" } });
    await waitFor(() => expect(search).toHaveBeenCalledWith("castle", { limit: 12 }));
    await new Promise((r) => setTimeout(r, 60));
    expect(search.mock.calls.some(([, o]) => o?.near)).toBe(false);
    expect(group("Similar names")).toBeNull();
  });

  it("finds what was written and said, under the records, and opens the very thing", async () => {
    await open("/crm", (c) => {
      const s = c.backend.space, r = [...s.records.values()][0].id, m = [...s.interactions.values()].find((i) => i.kind === "meeting")!;
      vi.spyOn(c.backend, "searchActivity").mockImplementation(async (q) => q !== "zebra" ? [] : [
        { what: "note", id: "n9", title: "Zebra pricing", snippet: "They want the zebra", at: m.at, userId: null, recordIds: [r] },
        { what: "meeting", id: m.id, title: "Zebra review", snippet: "", at: m.at, userId: null, recordIds: [r] },
      ]);
    });
    key("k", { metaKey: true });
    fireEvent.change(await box(), { target: { value: "ze" } });
    await new Promise((r) => setTimeout(r, 260));
    expect(crm.backend.searchActivity).not.toHaveBeenCalled();
    fireEvent.change(await box(), { target: { value: "zebra" } });
    const meetings = await screen.findByRole("group", { name: "Meetings and calls" });
    expect(crm.backend.searchActivity).toHaveBeenCalledWith("zebra", { limit: 8 });
    expect(within(screen.getByRole("group", { name: "Notes" })).getByRole("option").textContent).toContain("Zebra pricing");
    fireEvent.click(within(meetings).getByRole("option"));
    await waitFor(() => expect(opened.log.some(([n]) => n === "meeting")).toBe(true));
    key("k", { metaKey: true });
    fireEvent.change(await box(), { target: { value: "zebra" } });
    fireEvent.click(within(await screen.findByRole("group", { name: "Notes" })).getByRole("option"));
    expect(window.location.pathname).toBe("/crm/notes/n9");
  });

  it("a comment by somebody you've blocked: that it's there, not what it says", async () => {
    await open("/crm", (c) => {
      const s = c.backend.space, r = [...s.records.values()][0].id, at = new Date().toISOString();
      vi.spyOn(c.backend, "searchActivity").mockImplementation(async (q) => q !== "zebra" ? [] : [
        { what: "comment", id: "x1", title: "Zebra again", snippet: "Nobody wants your zebra", at, userId: "tom", recordIds: [r] },
        { what: "comment", id: "x2", title: "The zebra is lovely", snippet: "", at, userId: "bea", recordIds: [r] },
      ]);
    });
    act(() => resetSafety({ blocked: new Set(["tom"]) }));
    try {
      key("k", { metaKey: true });
      fireEvent.change(await box(), { target: { value: "zebra" } });
      const rows = await waitFor(() => { const x = screen.getAllByRole("option").map((o) => o.textContent ?? "").filter((t) => /zebra is lovely|someone you blocked/.test(t)); expect(x).toHaveLength(2); return x; });
      expect(rows.join()).toContain("Comment from someone you blocked");
      expect(document.body.textContent).not.toMatch(/Zebra again|Nobody wants/);
    } finally { act(() => resetSafety()); }
  });

  it("a late answer to an old question is dropped, and records still show when that search fails", async () => {
    let late!: (h: never[]) => void;
    await open("/crm", (c) => {
      vi.spyOn(c.backend, "searchActivity").mockImplementation((q) => q === "old" ? new Promise((ok) => { late = ok; }) : Promise.reject(new Error("no")));
    });
    const person = (await crm.backend.records(crm.object("people").id))[0];
    key("k", { metaKey: true });
    fireEvent.change(await box(), { target: { value: "old" } });
    await waitFor(() => expect(late).toBeTypeOf("function"));
    fireEvent.change(await box(), { target: { value: person.name } });
    await act(async () => { late([{ what: "note", id: "x", title: "An old one", snippet: "", at: person.createdAt, userId: null, recordIds: [] }] as never[]); });
    await waitFor(() => expect(options()[0]).toContain(person.name));
    await new Promise((r) => setTimeout(r, 260));
    expect(options().join()).not.toContain("An old one");
    expect(options()[0]).toContain(person.name);
    expect(await screen.findByText("Notes, emails, meetings and tasks couldn't be searched just now.")).toBeInTheDocument();
  });
});

describe("a mailbox's calendar", () => {
  it("is asked about on whichever page the mailbox joined, and nothing's fetched for it until then", async () => {
    await open();
    expect(opened.log.some(([n]) => n === "calendar")).toBe(false);
    act(() => { offerCalendar("box-1"); });
    await waitFor(() => expect(opened.log.find(([n]) => n === "calendar")?.[1]).toMatchObject({ offer: "box-1" }));
  });
  it("is looked for when they're back from Google", async () => {
    await open();
    setCalendarTrip("box-1"); fireEvent.focus(window);
    await waitFor(() => expect(opened.log.find(([n]) => n === "calendar")?.[1]).toMatchObject({ offer: null }));
  });
});
