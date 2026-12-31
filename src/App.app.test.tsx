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
});
