/* Kanbo in the phone app, and another workspace opened in it: the phone's own window for a new task is to offer that one's projects first. */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import App from "./App";
import { AuthProvider } from "./auth/AuthProvider";
import { ToastProvider } from "./components/Toast";
import { loadAllChunks } from "./lib/lazyLoad";
import { __resetNativeForTests } from "./lib/native";
import { PHONE_KEPT } from "./lib/phoneNotices";
import { keepPlaces } from "./lib/places";

beforeAll(loadAllChunks, 60_000);
const real = window.matchMedia, w = window as { Capacitor?: unknown };
let renewed = 0, end = () => {};
beforeEach(() => {
  renewed = 0; window.matchMedia = ((q: string) => ({ ...real(q), matches: q.includes("max-width: 799px") })) as typeof window.matchMedia;
  w.Capacitor = { isNativePlatform: () => true, getPlatform: () => "ios", addListener: () => {}, nativePromise: async (p: string, m: string) => { if (p !== "Places") throw new Error("not here"); if (m === "renew") renewed++; return {}; } };
  window.history.pushState({}, "", "/today");
});
afterEach(() => { end(); __resetNativeForTests(); window.matchMedia = real; delete w.Capacitor; localStorage.clear(); window.history.replaceState(null, "", "/"); });

it("the phone asks afresh after a switch, and not for anything else that's done", async () => {
  end = keepPlaces("ada", () => {}); render(<ToastProvider><AuthProvider><App /></AuthProvider></ToastProvider>);
  await screen.findByRole("navigation", { name: "Primary" }); act(() => { window.dispatchEvent(new Event(PHONE_KEPT)); }); expect(renewed).toBe(1);
  const wait = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
  fireEvent.click(within(screen.getByRole("navigation", { name: "Primary" })).getByRole("button", { name: "My tasks" })); await wait(3400); expect(renewed).toBe(1);
  fireEvent.click(screen.getByRole("button", { name: "Open menu" }));
  fireEvent.click(within(await screen.findByRole("dialog", { name: "Menu" })).getByRole("button", { name: /^Switch workspace/ }));
  const to = within(await screen.findByRole("dialog", { name: "Workspaces" })).getByRole("button", { name: /^Northlight Studio/ });
  fireEvent.click(to); await waitFor(() => expect(renewed).toBe(2), { timeout: 8000 });
}, 40_000);
