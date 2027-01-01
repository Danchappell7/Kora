/* "Time to update Kanbo", at the front door (Root), in a pretend phone: what the website's file says, and that nothing else ever stops Kanbo. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import file from "../../public/app-version.json?raw";

const h = vi.hoisted(() => ({ auth: {} as Record<string, unknown> }));
vi.mock("../auth/AuthProvider", () => ({ useAuth: () => h.auth, AuthProvider: ({ children }: { children: React.ReactNode }) => children }));
vi.mock("../lib/backend", () => ({ isSupabaseConfigured: true }));
vi.mock("../lib/supabase", () => ({ isSupabaseConfigured: true, supabase: null }));
vi.mock("../App", () => ({ default: () => <><p>The app</p><input aria-label="Title" /><textarea aria-label="Comment" /></> }));
vi.mock("../auth/LoginScreen", () => ({ PublicSite: () => <p>The sign-in site</p>, UpdatePasswordScreen: () => null, PendingApproval: () => null }));
import Root from "../Root";
import { isBelow, STORE, __resetVersionForTests } from "../lib/appVersion";
import { open as layers } from "../lib/backCloses";
import { __resetNativeForTests } from "../lib/native";
import { offlineQueue } from "../lib/offlineQueue";
import { ToastProvider } from "./Toast";

const w = window as { Capacitor?: unknown }, H = 3_600_000;
let says: () => unknown, asked: { url?: string; at: number }[], opened: string[];
const inApp = (on = "ios", version: unknown = "1.0") => { w.Capacitor = { isNativePlatform: () => true, getPlatform: () => on, nativePromise: async (plugin: string, method: string, o: { url?: string }) => {
  if (plugin === "App" && method === "getInfo") return { version, build: "1" };
  if (plugin === "CapacitorHttp") { asked.push({ url: o.url, at: Date.now() }); return says(); }
  return {};
} }; };
const ok = (data: unknown) => () => ({ status: 200, data });
const online = (on: boolean) => Object.defineProperty(navigator, "onLine", { configurable: true, get: () => on });
const page = () => screen.queryByRole("heading", { level: 1, name: "Time to update Kanbo" });
const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const open = async () => { await act(async () => { render(<ToastProvider><Root /></ToastProvider>); }); await pass(60); };
const back = () => act(async () => { document.dispatchEvent(new Event("visibilitychange")); await vi.advanceTimersByTimeAsync(60); });
const shut = () => { cleanup(); __resetVersionForTests(); };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"], now: new Date("2027-01-04T09:00:00Z") });
  localStorage.clear(); asked = []; opened = []; says = ok({ ios: "1.0", android: "1.0" }); __resetVersionForTests(); inApp();
  h.auth = { configured: true, loading: false, recovery: false, user: { id: "ada", email: "ada@people.example" }, signOut: vi.fn() };
  window.open = ((u: string) => { opened.push(u); return null; }) as typeof window.open; __resetNativeForTests();
});
afterEach(() => { shut(); vi.useRealTimers(); online(true); delete w.Capacitor; STORE.ios = ""; layers.length = 0; offlineQueue.clear(); });

describe("which version is below which", () => {
  it("goes by the numbers, not by the letters, and anything else isn't", () => {
    for (const [a, b] of [["1.0", "1.1"], ["1.9", "1.10"], ["1", "1.0.1"], ["1.9.9", "2"]]) expect([a, b, isBelow(a, b), isBelow(b, a)]).toEqual([a, b, true, false]);
    for (const [a, b] of [["1", "1.0"], ["1.0", "soon"], ["1.0", "2.0-beta"], ["1.0", 99], ["1.0", null], [undefined, "9"], ["1.0", "1.0.0.0.1"]]) expect(isBelow(a, b)).toBe(false);
  });
});

describe("a version that's too old", () => {
  it("is one page: where to get the new one, what's still to be sent, and Sign out", async () => {
    says = ok({ ios: "1.1", android: "1.0" }); offlineQueue.enqueueUpdate("t1", { title: "Order the new sign" }, "ada");
    await open();
    expect(page()).toBeInTheDocument(); expect(screen.queryByText("The app")).toBeNull();
    expect(screen.getByRole("main")).toHaveTextContent("This version is too old to work with your team’s data. Open the App Store, look for Kanbo and press Update. 1 change hasn’t been sent yet. It’s kept on this phone, and sent once Kanbo is updated.");
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Sign out"]);          // (no store page to open yet)
    expect(offlineQueue.size()).toBe(1);
    fireEvent.click(screen.getByRole("button", { name: "Sign out" })); expect(h.auth.signOut).toHaveBeenCalledTimes(1);
    expect(asked.map((a) => a.url)).toEqual(["https://www.kanbo.co.uk/app-version.json"]);
  });
  it("with the store's page known: Update opens it, outside", async () => {
    STORE.ios = "https://apps.example/kanbo"; says = ok(`{"ios":"2"}`); await open();               // (some phones hand over the file's text)
    expect(screen.getByRole("main")).not.toHaveTextContent("look for Kanbo");
    fireEvent.click(screen.getByRole("button", { name: "Update" })); expect(opened).toEqual(["https://apps.example/kanbo"]);
  });
  it("each phone goes by its own number, signed in or not", async () => {
    says = ok({ ios: "1.0", android: "3.0" }); await open(); expect(page()).toBeNull(); shut(); localStorage.clear();
    inApp("android"); h.auth = { ...h.auth, user: null }; await open();
    expect(screen.getByRole("main")).toHaveTextContent("Open Google Play, look for Kanbo"); expect(screen.queryByRole("button")).toBeNull();
  });
  it("raised by mistake: put right as soon as they come back, and at the next opening", async () => {
    says = ok({ ios: "2.0" }); await open(); expect(page()).toBeInTheDocument();
    says = ok({ ios: "1.0" }); await back(); expect(page()).toBeNull(); expect(screen.getByText("The app")).toBeInTheDocument();
  });
  it("waits while somebody is writing, has a window open or something unsaved, and comes when they're done", async () => {
    await open(); await pass(7 * H); says = ok({ ios: "2.0" });
    const title = screen.getByLabelText("Title"); title.focus(); fireEvent.change(title, { target: { value: "Call the pr" } });
    await back(); await pass(10_000); expect(page()).toBeNull(); expect(title).toHaveValue("Call the pr");
    layers.push({ close: () => {} }); title.blur(); await pass(10_000); expect(page()).toBeNull();
    const stay = (e: Event) => e.preventDefault(); window.addEventListener("beforeunload", stay); layers.length = 0; await pass(10_000); expect(page()).toBeNull();
    window.removeEventListener("beforeunload", stay); await pass(3_100); expect(page()).toBeInTheDocument();
  });
  it("words left in a box for more than a line are waited for too, though the finger is somewhere else", async () => {
    await open(); await pass(7 * H); says = ok({ ios: "2.0" });
    const words = screen.getByLabelText("Comment"); fireEvent.change(words, { target: { value: "They open in the spring" } });
    await back(); await pass(10_000); expect(page()).toBeNull(); expect(words).toHaveValue("They open in the spring");
    fireEvent.change(words, { target: { value: "" } }); await pass(3_100); expect(page()).toBeInTheDocument();
  });
  it("as Kanbo opens, a window from the last time isn't waited for; one they've opened since is, however soon", async () => {
    says = ok({ ios: "2.0" }); layers.push({ close: () => {} }); await open(); expect(page()).toBeInTheDocument(); shut(); localStorage.clear();
    let answer = (_: unknown) => {}; says = () => new Promise((r) => { answer = r; });
    await open(); fireEvent.pointerDown(screen.getByText("The app")); answer(ok({ ios: "2.0" })()); await pass(6_000); expect(page()).toBeNull();
    layers.length = 0; await pass(3_100); expect(page()).toBeInTheDocument();
  });
});

describe("Kanbo stays as it is", () => {
  const stays = async () => { await open(); await pass(12_000); expect(screen.getByText("The app")).toBeInTheDocument(); expect(page()).toBeNull(); shut(); localStorage.clear(); };
  it("with no connection, no answer, no file, a broken one, or one that says something else", async () => {
    online(false); await stays(); expect(asked).toEqual([]); online(true);
    for (const a of [() => { throw new Error("offline"); }, () => new Promise(() => {}), () => ({ status: 404, data: { ios: "9" } }), () => ({ status: 503, data: "busy" }), () => ({}),
      ok("<!doctype html>"), ok(""), ok(null), ok([]), ok({}), ok({ android: "9" }), ok({ ios: 9 }), ok({ ios: "latest" }), ok({ ios: { v: "9" } })]) { says = a; await stays(); }
    for (const v of [null, "", "dev"]) { inApp("ios", v); says = ok({ ios: "9" }); await stays(); }
  });
  it("on the website nothing is asked", async () => { delete w.Capacitor; await stays(); expect(asked).toEqual([]); });
  it("the file the website serves is one both phones can read, and doesn't shut version 1.0 out", () => {
    const f = JSON.parse(file) as Record<string, unknown>; expect(Object.keys(f).sort()).toEqual(["android", "ios"]);
    for (const v of Object.values(f)) { expect(v).toMatch(/^\d+(\.\d+)*$/); expect(isBelow("1.0", v)).toBe(false); }
  });
});

describe("how often it asks", () => {
  it("as Kanbo opens, and at most every six hours; without an answer, again when there's a connection", async () => {
    await open(); expect(asked).toHaveLength(1);
    await back(); await pass(5 * H); await back(); expect(asked).toHaveLength(1);
    shut(); await open(); expect(asked).toHaveLength(1);                                            // (opened again within the six hours)
    await pass(H); await back(); expect(asked).toHaveLength(2);
    shut(); localStorage.clear(); says = () => { throw new Error("offline"); }; await open(); expect(asked).toHaveLength(3);
    says = ok({ ios: "1.0" }); await act(async () => { window.dispatchEvent(new Event("online")); await vi.advanceTimersByTimeAsync(60); }); expect(asked).toHaveLength(4);
  });
});
