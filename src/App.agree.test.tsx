/* The switch for Kanbo's AI in the phone app, and the account it belongs to (lib/agreements): what's changed here is told, and what another
   phone of theirs said shows here. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ told: [] as boolean[], hear: (_: boolean) => {} }));
vi.mock("./lib/agreements", async (real) => ({ ...(await real<typeof import("./lib/agreements")>()), keepAiAnswer: (yes: boolean) => { h.told.push(yes); }, onAiAnswer: (f: (yes: boolean) => void) => { h.hear = f; return () => {}; } }));
import App from "./App";
import { AuthProvider } from "./auth/AuthProvider";
import { ToastProvider } from "./components/Toast";
import { answerAi, loadAppearance } from "./lib/appearance";
import { loadAllChunks } from "./lib/lazyLoad";
import { __resetNativeForTests } from "./lib/native";

beforeAll(loadAllChunks, 60_000);
const w = window as { Capacitor?: unknown };
beforeEach(() => { h.told = []; localStorage.clear(); w.Capacitor = { isNativePlatform: () => true, getPlatform: () => "ios" }; window.history.replaceState(null, "", "/today"); });
afterEach(() => { cleanup(); __resetNativeForTests(); delete w.Capacitor; localStorage.clear(); sessionStorage.clear(); window.history.replaceState(null, "", "/"); });
const open = async () => { render(<ToastProvider><AuthProvider><App /></AuthProvider></ToastProvider>); await screen.findByRole("navigation", { name: "Main" }); };

describe("Kanbo's AI in the app, and the account", () => {
  it("not answered: nothing is told. A yes from another phone shows here, and switching it off is told", async () => {
    await open(); expect(h.told).toEqual([]);
    act(() => { answerAi(true); h.hear(true); });
    await waitFor(() => expect(h.told).toEqual([true]));           // (told again what it told us: lib/agreements knows it has that)
    fireEvent.keyDown(window, { key: ",", metaKey: true });
    const settings = within(await screen.findByRole("dialog", { name: /^Settings/ }));
    const toggle = await settings.findByRole("switch", { name: /^Use Kanbo AI/ }); expect(toggle).toHaveAttribute("aria-checked", "true");
    fireEvent.click(toggle); await waitFor(() => expect(h.told).toEqual([true, false])); expect(loadAppearance().ai).toBe(false);
  }, 30_000);
});
