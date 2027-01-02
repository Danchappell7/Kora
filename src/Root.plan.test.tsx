/* In the phone app, which teams have the CRM (0069) is asked with the sign-in, before there's a page: its bar knows by the time it's drawn. */
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ auth: { configured: true, loading: true, recovery: false, user: null as null | { id: string } }, asked: [] as string[] }));
vi.mock("./auth/AuthProvider", () => ({ useAuth: () => h.auth, AuthProvider: ({ children }: { children: React.ReactNode }) => children }));
vi.mock("./App", () => ({ default: () => <p>The app</p> }));
vi.mock("./lib/crmPlan", async (real) => ({ ...(await real<object>()), askNow: async (uid: string) => { h.asked.push(uid); return null; } }));
import { ToastProvider } from "./components/Toast";
import Root from "./Root";

const beat = () => act(async () => { await new Promise((r) => setTimeout(r, 50)); });
const page = () => <ToastProvider><Root /></ToastProvider>;

afterEach(() => { cleanup(); delete (window as { Capacitor?: unknown }).Capacitor; });
it("once, for whoever has just signed in, and never on the website", async () => {
  for (const app of [true, false]) {
    if (app) (window as { Capacitor?: unknown }).Capacitor = { isNativePlatform: () => true, getPlatform: () => "ios", nativePromise: async () => ({}) }; else delete (window as { Capacitor?: unknown }).Capacitor;
    h.asked.length = 0; h.auth = { ...h.auth, loading: true, user: null }; const { rerender } = render(page()); expect(h.asked).toEqual([]);
    h.auth = { ...h.auth, loading: false, user: { id: "ada" } }; rerender(page()); await act(async () => {}); await screen.findByText("The app"); rerender(page()); await beat(); expect(h.asked, String(app)).toEqual(app ? ["ada"] : []); cleanup();
  }
});
