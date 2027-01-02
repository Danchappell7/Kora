/* Kanbo as the iPhone and Android app shows it: the CRM in the bar at the bottom, the menu at the top, and Back closing what's open first. */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import App from "./App";
import { AuthProvider } from "./auth/AuthProvider";
import { store } from "./data/store";
import type { ActivityKind } from "./data/types";
import { arrive, __resetNativeForTests } from "./lib/native";
import { backFromAway, forgetLastHere, keepWhileAway } from "./lib/whileAway";
import { resetDemoSnoozes } from "./lib/notifyPrefs";
import { __resetScanOfferForTests } from "./lib/scanOffer";
import { ToastProvider } from "./components/Toast";
import { loadAllChunks } from "./lib/lazyLoad";

beforeAll(loadAllChunks, 60_000);

const beat = (ms = 80) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const back = async () => { window.history.back(); await beat(); };
const address = () => window.location.pathname + window.location.search;
const real = window.matchMedia;
const w = window as { Capacitor?: unknown };

beforeEach(() => {
  window.matchMedia = ((q: string) => ({ ...real(q), matches: q.includes("max-width: 799px") })) as typeof window.matchMedia;
  w.Capacitor = { isNativePlatform: () => true, getPlatform: () => "android" };
  window.history.pushState({}, "", "/today");
});
afterEach(async () => { __resetNativeForTests(); window.matchMedia = real; delete w.Capacitor; localStorage.clear(); sessionStorage.clear(); await beat(); window.history.replaceState(null, "", "/"); });

const boot = async () => { render(<ToastProvider><AuthProvider><App /></AuthProvider></ToastProvider>); await screen.findByRole("navigation", { name: "Primary" }); await beat(); };
const bar = () => within(screen.getByRole("navigation", { name: "Primary" }));

describe("Kanbo in the app", () => {
  it("Back closes a task before it leaves the page, and leaves the address clean", async () => {
    await boot();
    fireEvent.click(bar().getByRole("button", { name: "My tasks" }));
    await waitFor(() => expect(address()).toBe("/tasks"));
    fireEvent.click((await screen.findAllByRole("button", { name: /Finalise Q3 launch/ }))[0]);
    expect(await screen.findByRole("dialog", { name: /Finalise Q3 launch/ })).toBeInTheDocument();
    await beat();
    expect(address()).toMatch(/^\/tasks\?task=/);
    await back();
    await waitFor(() => expect(screen.queryByRole("dialog", { name: /Finalise Q3 launch/ })).toBeNull());
    expect(address()).toBe("/tasks");
    await back();
    await waitFor(() => expect(address()).toBe("/today"));
  }, 30_000);

  it("the menu opens from the page's top; a page chosen in it takes its step, so Back comes to the page", async () => {
    await boot();
    expect(bar().queryByRole("button", { name: "More" })).toBeNull();
    expect(bar().getByRole("button", { name: /^CRM/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Open menu" }));
    await beat();
    expect(window.history.state?.kanboOver?.deep).toBe(1);
    fireEvent.click(within(screen.getByRole("dialog", { name: "Menu" })).getByRole("button", { name: /^Calendar/ }));
    await waitFor(() => expect(address()).toBe("/calendar"));
    await beat();
    await back();
    await waitFor(() => expect(address()).toBe("/today"));
    expect(screen.queryByRole("dialog", { name: "Menu" })).toBeNull();
    expect(window.history.state?.kanboOver?.deep ?? 0).toBe(0);
  }, 30_000);

  it("a new task from the phone's icon: once Kanbo is there, and over whatever is open", async () => {
    act(() => arrive("https://www.kanbo.co.uk/?new=1"));   // (Kanbo was closed: the address is there before the page)
    await boot();
    const asked = () => screen.queryByRole("dialog", { name: "Quick add a task" });
    await waitFor(() => expect(asked()).toBeInTheDocument());
    await back(); await waitFor(() => expect(asked()).toBeNull());
    fireEvent.click(bar().getByRole("button", { name: "My tasks" }));
    fireEvent.click((await screen.findAllByRole("button", { name: /Finalise Q3 launch/ }))[0]);
    expect(await screen.findByRole("dialog", { name: /Finalise Q3 launch/ })).toBeInTheDocument(); await beat();
    act(() => arrive("https://www.kanbo.co.uk/?new=1"));
    await waitFor(() => expect(asked()).toBeInTheDocument()); await beat();
    await back(); await waitFor(() => expect(asked()).toBeNull());
    expect(screen.getByRole("dialog", { name: /Finalise Q3 launch/ })).toBeInTheDocument(); expect(address()).toMatch(/^\/tasks\?task=/);
    act(() => arrive("https://www.kanbo.co.uk/inbox"));
    await waitFor(() => expect(address()).toMatch(/^\/inbox/)); expect(asked()).toBeNull();
  }, 30_000);

  it("the New task window makes way for a page or a task that's asked for from outside, and keeps what was typed for the next time", async () => {
    await boot();
    const asked = () => screen.queryByRole("dialog", { name: "Quick add a task" }), deep = () => window.history.state?.kanboOver?.deep ?? 0;
    const field = () => within(asked()!).getAllByRole("textbox")[0] as HTMLTextAreaElement;
    act(() => arrive("https://www.kanbo.co.uk/?new=1"));
    await waitFor(() => expect(asked()).toBeInTheDocument()); await beat();
    expect(deep()).toBe(1);
    fireEvent.change(field(), { target: { value: "Order more ch" } });
    act(() => arrive("https://www.kanbo.co.uk/inbox"));
    await waitFor(() => expect(asked()).toBeNull()); await beat();
    expect(await screen.findByRole("heading", { level: 1, name: "Inbox" })).toBeInTheDocument();
    expect(address()).toMatch(/^\/inbox/); expect(deep()).toBe(0);
    await back(); await waitFor(() => expect(address()).toBe("/today")); expect(asked()).toBeNull();   // (it took the window's step: Back is the page that was under it)
    act(() => arrive("https://www.kanbo.co.uk/?new=1"));
    await waitFor(() => expect(asked()).toBeInTheDocument()); await beat();
    expect(field().value).toBe("Order more ch");
    act(() => arrive("https://www.kanbo.co.uk/?task=t-1"));
    await waitFor(() => expect(asked()).toBeNull());
    expect(await screen.findByRole("dialog", { name: /Finalise Q3 launch/ })).toBeInTheDocument(); await beat();
    expect(deep()).toBe(1);
    await back(); await waitFor(() => expect(screen.queryByRole("dialog", { name: /Finalise Q3 launch/ })).toBeNull());
    expect(address()).toBe("/today");
  }, 30_000);

  it("a notice about a comment opens its task there, and again when another one is pressed with the task still open", async () => {
    await boot();
    const marked = () => document.querySelector<HTMLElement>(".ktd-c[data-marked]")?.dataset.comment;
    act(() => arrive("https://www.kanbo.co.uk/?task=t-1&comment=dc-2"));
    await waitFor(() => expect(marked()).toBe("dc-2"), { timeout: 4000 }); await beat(); expect(address()).toBe("/today?task=t-1&comment=dc-2");
    act(() => arrive("https://www.kanbo.co.uk/?task=t-1&comment=dc-4"));
    await waitFor(() => expect(marked()).toBe("dc-4")); await waitFor(() => expect(address()).toBe("/today?task=t-1&comment=dc-4"));
    await back(); await waitFor(() => expect(screen.queryByRole("dialog", { name: /Finalise Q3 launch/ })).toBeNull()); expect(address()).toBe("/today");
  }, 30_000);

  it("…and the third one too: about a comment, then the task itself, then another comment", async () => {
    await boot();
    const marked = () => document.querySelector<HTMLElement>(".ktd-c[data-marked]")?.dataset.comment, press = (q: string) => act(() => arrive(`https://www.kanbo.co.uk/?${q}`));
    press("task=t-1&comment=dc-2"); await waitFor(() => expect(marked()).toBe("dc-2"), { timeout: 4000 });
    press("task=t-1"); await waitFor(() => expect(address()).toBe("/today?task=t-1")); await beat();
    press("task=t-1&comment=dc-4"); await waitFor(() => expect(marked()).toBe("dc-4")); expect(address()).toBe("/today?task=t-1&comment=dc-4");
  }, 30_000);

  it("Today, My tasks, the Inbox and a project's list can be pulled down; a page that isn't a list can't, nor anything with a task open over it", async () => {
    await boot();
    const arrow = () => !!document.querySelector(".kpull:not([data-gone])");
    const pull = () => {
      const on = screen.getByRole("main").querySelector("h1")!, finger = (type: string, y: number) => { const e = Object.assign(new Event(type, { bubbles: true, cancelable: true }), { touches: type === "touchend" ? [] : [{ identifier: 1, clientX: 150, clientY: y }] }); act(() => { on.dispatchEvent(e); }); };
      finger("touchstart", 120); finger("touchmove", 180); const there = arrow(); finger("touchend", 180); return there;
    };
    const go = async (path: string) => { act(() => arrive(`https://www.kanbo.co.uk${path}`)); await beat(); return pull(); };
    expect(pull()).toBe(true);
    for (const [path, can] of [["/tasks", true], ["/inbox", true], ["/p/p-launch/list", true], ["/p/p-launch/board", false], ["/calendar", false], ["/projects", false]] as const) expect([path, await go(path)]).toEqual([path, can]);
    await go("/tasks"); act(() => arrive("https://www.kanbo.co.uk/?task=t-1")); await screen.findByRole("dialog", { name: /Finalise Q3 launch/ }); await beat(); expect(pull()).toBe(false);
  }, 30_000);

  it("“Scan a card” on the icon is the CRM's: it goes over there", async () => {
    await boot(); act(() => arrive("https://www.kanbo.co.uk/crm?scan=1")); await waitFor(() => expect(address()).toBe("/crm?scan=1"));
  }, 30_000);

  it("…and the phone is told that it may offer it, once, when Kanbo has been read", async () => {
    const said: unknown[] = []; __resetScanOfferForTests();
    w.Capacitor = { isNativePlatform: () => true, getPlatform: () => "android", nativePromise: async (p: string, m: string, o: unknown) => { if (p === "Kanbo" && m === "scan") said.push(o); return {}; } };
    await boot(); await beat(300); expect(said).toEqual([{ open: true }]);
  }, 30_000);

  // (it's in Settings that somebody switches notifications on, and sends themselves one to try)
  it("a notice that's pressed is seen: Settings and an open menu make way for it", async () => {
    await boot();
    const settings = () => screen.queryByRole("dialog", { name: /^Settings/ }), task = () => screen.queryByRole("dialog", { name: /Finalise Q3 launch/ });
    const menu = async () => { fireEvent.click(screen.getByRole("button", { name: "Open menu" })); return within(await screen.findByRole("dialog", { name: "Menu" })); };
    const account = async () => { fireEvent.click((await menu()).getByRole("button", { name: /, account$/ })); return within(await screen.findByRole("menu", { name: "Account" })); };
    fireEvent.click((await account()).getByRole("menuitem", { name: /^Settings/ }));
    await waitFor(() => expect(settings()).toBeInTheDocument()); await beat();
    act(() => arrive("https://www.kanbo.co.uk/?task=t-1"));
    await waitFor(() => expect(task()).toBeInTheDocument()); await waitFor(() => expect(settings()).toBeNull()); await beat();
    await back(); await waitFor(() => expect(task()).toBeNull()); expect(settings()).toBeNull(); expect(address()).toBe("/today");
    await account();
    act(() => arrive("https://www.kanbo.co.uk/inbox"));
    await waitFor(() => expect(address()).toMatch(/^\/inbox/)); await beat(200);
    expect(screen.queryByRole("menu", { name: "Account" })).toBeNull(); expect(screen.queryByRole("dialog", { name: "Menu" })).toBeNull();
  }, 30_000);

  it("the phone's notice that the focus time is over, pressed: the focus page, over whatever is open, with the block as done", async () => {
    const focus = () => screen.queryByRole("dialog", { name: "Focus mode" }), settings = () => screen.queryByRole("dialog", { name: /^Settings/ });
    localStorage.setItem("kanbo-focus-session:m-self", JSON.stringify({ v: 1, running: true, startedAt: Date.now() - 26 * 60_000, accMs: 0, targetMin: 25, phase: "work", pomodoro: false, taskId: "t-1" }));
    act(() => arrive("https://www.kanbo.co.uk/?focus=1"));   // (Kanbo was closed)
    await boot(); await waitFor(() => expect(focus()).toBeInTheDocument());
    if (new Date(Date.now() - 26 * 60_000).getDate() === new Date().getDate()) expect(within(focus()!).getByText("Done · 25m banked")).toBeInTheDocument();
    await beat(); await back(); await waitFor(() => expect(focus()).toBeNull()); expect(address()).toBe("/today");
    fireEvent.click(screen.getByRole("button", { name: "Open menu" }));
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Menu" })).getByRole("button", { name: /, account$/ }));
    fireEvent.click(within(await screen.findByRole("menu", { name: "Account" })).getByRole("menuitem", { name: /^Settings/ }));
    await waitFor(() => expect(settings()).toBeInTheDocument()); await beat();
    act(() => arrive("https://www.kanbo.co.uk/?focus=1"));
    await waitFor(() => expect(focus()).toBeInTheDocument()); await waitFor(() => expect(settings()).toBeNull());
  }, 30_000);
  it("…and from the CRM, which Kanbo's page comes after: read from the address, once", async () => {
    window.history.replaceState({}, "", "/?focus=1"); await boot();
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Focus mode" })).toBeInTheDocument());
    await waitFor(() => expect(address()).not.toMatch(/focus/));
  }, 30_000);
});

describe("coming back to it", () => {
  const AWAY = "kanbo-app-away", HOUR = 3_600_000;
  let state: DocumentVisibilityState = "visible", hears = false;
  beforeEach(() => { state = "visible"; Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state }); if (!hears) { keepWhileAway(() => arrive("/today")); hears = true; } });
  afterEach(() => { delete (document as { visibilityState?: unknown }).visibilityState; forgetLastHere(); });
  const see = (s: DocumentVisibilityState) => act(async () => { state = s; document.dispatchEvent(new Event("visibilitychange", { bubbles: true })); await new Promise((r) => setTimeout(r, 80)); });
  /** Gone, and back so much later. (What's put aside says when that was.) */
  const away = async (ms: number) => { await see("hidden"); const was = JSON.parse(localStorage.getItem(AWAY)!) as { at: number }; localStorage.setItem(AWAY, JSON.stringify({ ...was, at: was.at - ms })); await see("visible"); };
  /** (the tests before this one have read the sample's Inbox) */
  const comes = async (...kinds: ActivityKind[]) => { for (const kind of kinds) (await store.logActivity({ taskId: "t-1", taskTitle: "Finalise Q3 launch narrative", kind, detail: "Sana Rao" }, "m-self")).readAt = undefined; };
  const line = () => screen.queryByRole("button", { name: /^(Since|While you were away)/ });

  it("a day later: Today, with what came meanwhile above the brief; it opens the Inbox, and has gone after that", async () => {
    await comes("comment", "assigned", "mention"); await boot(); expect(line()).toBeNull();
    fireEvent.click(bar().getByRole("button", { name: "My tasks" })); await waitFor(() => expect(address()).toBe("/tasks"));
    await away(60_000); expect(address()).toBe("/tasks");
    await away(24 * HOUR); await waitFor(() => expect(address()).toBe("/today"));
    expect(await screen.findByRole("heading", { level: 1, name: /Today/ })).toBeInTheDocument();
    await waitFor(() => expect(line()).not.toBeNull()); const said = line()!; expect(said).toHaveTextContent(/^Since yesterday: 2 comments, 1 new task$/);
    expect(said.compareDocumentPosition(screen.getByRole("button", { name: /Plan my day|Re-plan|Shut down|Plan tomorrow/ })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(said); await waitFor(() => expect(address()).toMatch(/^\/inbox/)); await beat(200);
    fireEvent.click(bar().getByRole("button", { name: "Today" })); await waitFor(() => expect(address()).toBe("/today")); await beat(); expect(line()).toBeNull();
  }, 30_000);

  it("what's snoozed in the Inbox isn't counted above the brief, as the Inbox won't show it", async () => {
    const { tasks } = await store.bootstrap(null), its = tasks.find((t) => t.id === "t-1")!, near = tasks.find((t) => t.id !== its.id && t.workspaceId === its.workspaceId && t.projectId === its.projectId)!;
    const put = async (t: typeof its, kind: ActivityKind) => { const a = await store.logActivity({ taskId: t.id, taskTitle: t.title, kind, detail: "Sana Rao" }, "m-self"); a.readAt = undefined; return a; };
    const came = [await put(its, "comment"), await put(near, "assigned")];
    resetDemoSnoozes([{ taskId: "t-1", until: new Date(Date.now() + 90 * HOUR).toISOString(), createdAt: new Date().toISOString() }]);
    try { await boot(); await away(24 * HOUR); await waitFor(() => expect(line()).toHaveTextContent(/^Since yesterday: 1 new task$/)); } finally { resetDemoSnoozes(); came.forEach((a) => { a.readAt = new Date().toISOString(); }); }
  }, 30_000);

  it("a task that was open is still open, and half a task in the + window is still there", async () => {
    await boot(); fireEvent.click(bar().getByRole("button", { name: "My tasks" }));
    fireEvent.click((await screen.findAllByRole("button", { name: /Finalise Q3 launch/ }))[0]);
    expect(await screen.findByRole("dialog", { name: /Finalise Q3 launch/ })).toBeInTheDocument(); await beat();
    await away(30 * HOUR); expect(screen.getByRole("dialog", { name: /Finalise Q3 launch/ })).toBeInTheDocument(); expect(address()).toMatch(/^\/tasks\?task=/);
    await back(); await waitFor(() => expect(screen.queryByRole("dialog", { name: /Finalise Q3 launch/ })).toBeNull());
    fireEvent.click(bar().getByRole("button", { name: "Add a task" })); const asked = () => screen.queryByRole("dialog", { name: "Quick add a task" }); await waitFor(() => expect(asked()).toBeInTheDocument()); await beat();
    fireEvent.change(within(asked()!).getAllByRole("textbox")[0], { target: { value: "Order more ch" } });
    await away(30 * HOUR); expect(asked()).toBeInTheDocument(); expect(address()).toBe("/tasks");
  }, 30_000);

  it("closed by the phone: the page it was on, or Today when it's another day", async () => {
    const put = (ms: number) => { sessionStorage.clear(); localStorage.setItem(AWAY, JSON.stringify({ at: Date.now() - ms, path: "/calendar", kept: {} })); window.history.replaceState(null, "", "/"); backFromAway(); };
    put(1000); expect(address()).toBe("/calendar"); put(30 * HOUR); expect(address()).toBe("/");
    await comes("comment"); await boot(); await waitFor(() => expect(address()).toBe("/today")); await waitFor(() => expect(line()).toHaveTextContent(/: 1 comment$/));
  }, 30_000);
});

it("the first run ends with the five places, not with a tour", async () => {
  window.history.pushState({}, "", "/today?first-run"); await boot();
  const sheet = await screen.findByRole("dialog", { name: "Welcome to Kanbo" });
  fireEvent.click(within(sheet).getByRole("button", { name: /Get started/ })); fireEvent.click(await within(sheet).findByRole("button", { name: /Just me/ }));
  for (let i = 0; i < 3 && !within(sheet).queryByRole("button", { name: /Take me to Today/ }); i++) { fireEvent.click(within(sheet).getByRole("button", { name: /^Skip/ })); await beat(); }
  expect(within(sheet).getByRole("heading", { name: "Your five places" })).toBeInTheDocument(); expect(within(sheet).queryByRole("button", { name: /Show me around|tour/ })).toBeNull();
  fireEvent.click(within(sheet).getByRole("button", { name: /Take me to Today/ })); await beat(1200); expect(document.querySelector(".ktour-layer")).toBeNull();
}, 30_000);

it("“Get set up” has the widget in its list, and goes once the four are done", async () => {
  await boot(); fireEvent.click(screen.getByRole("button", { name: "Open menu" }));
  fireEvent.click(within(await screen.findByRole("dialog", { name: "Menu" })).getByRole("button", { name: /^Switch workspace/ }));
  fireEvent.click(within(await screen.findByRole("dialog", { name: "Workspaces" })).getByRole("button", { name: /^Harbour Advisory/ })); await beat(300);
  if (screen.queryByRole("dialog", { name: "Menu" })) await back(); await waitFor(() => expect(screen.queryByRole("dialog", { name: "Menu" })).toBeNull());
  const list = () => screen.queryByRole("region", { name: "Get set up" }); await waitFor(() => expect(list()).toBeInTheDocument());
  const open = within(list()!).queryByRole("button", { name: "Set-up steps" }); if (open?.getAttribute("aria-expanded") === "false") { fireEvent.click(open); await beat(); }
  expect(within(list()!).getByText("Put your day on your Home Screen")).toBeInTheDocument(); expect(within(list()!).queryByText("Install the app")).toBeNull();
  for (const box of within(list()!).getAllByRole<HTMLInputElement>("checkbox")) if (!box.checked) { fireEvent.click(box); await beat(); }
  await waitFor(() => expect(list()).toBeNull(), { timeout: 12_000 });
}, 30_000);

it("the tour doesn't start by itself in the app, and its own two offers wait for a real account", async () => {
  window.history.pushState({}, "", "/today?first-run"); await boot(); await beat(1200);
  expect(screen.queryByText(/minute tour/)).toBeNull(); expect(document.querySelector(".ktour-layer")).toBeNull(); expect(document.querySelector(".koffer")).toBeNull();
}, 30_000);
