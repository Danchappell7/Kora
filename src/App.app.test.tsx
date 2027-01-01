/* Kanbo as the iPhone and Android app shows it: the CRM in the bar at the bottom, the menu at the top, and Back closing what's open first. */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import App from "./App";
import { AuthProvider } from "./auth/AuthProvider";
import { arrive, __resetNativeForTests } from "./lib/native";
import { ToastProvider } from "./components/Toast";
import { loadAllChunks } from "./lib/lazyLoad";

beforeAll(loadAllChunks, 60_000);

const beat = (ms = 80) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const back = async () => { window.history.back(); await beat(); };
const address = () => window.location.pathname + window.location.search;
const real = window.matchMedia;
const w = window as { Capacitor?: unknown };

beforeEach(() => {
  window.matchMedia = ((q: string) => ({ ...real(q), matches: q.includes("max-width: 860px") })) as typeof window.matchMedia;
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
});
