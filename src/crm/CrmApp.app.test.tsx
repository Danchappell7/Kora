/* The CRM in the iPhone and Android app: opened again with nobody answering, it shows what was last read, and says so. On the website nothing is kept. */
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CrmBackend } from "./data/backend";
import type { Shelf } from "./data/copyShelf";

const h = vi.hoisted(() => ({ rows: new Map<string, unknown>(), asked: 0, make: null as unknown as () => unknown }));
vi.mock("./access", async (real) => ({ ...(await real<object>()), useCrmAccess: () => ({ state: "ready", uid: "u", email: null, workspaces: [{ id: "ws-foundrise", name: "Foundrise", logoUrl: null, role: "owner" }],
  workspace: { id: "ws-foundrise", name: "Foundrise", logoUrl: null, role: "owner" }, guestOf: [], seats: 1, offline: false, profile: null, subscription: null, choose: () => {}, retry: () => {} }) }));
vi.mock("../lib/backend", async (real) => ({ ...(await real<object>()), isSupabaseConfigured: true }));
vi.mock("../lib/supabase", () => ({ supabase: null, isSupabaseConfigured: false }));
vi.mock("./data/supabaseBackend", () => ({ createSupabaseBackend: () => h.make() }));
vi.mock("./data/copyShelf", async (real) => {
  const shelf: Shelf = {
    read: async (keys) => { h.asked++; return keys.map((k) => structuredClone(h.rows.get(k))); },
    write: async (put, gone = []) => { for (const k of gone) h.rows.delete(k); for (const [k, v] of put) h.rows.set(k, structuredClone(v)); },
    clear: async (p) => { for (const k of [...h.rows.keys()]) if (k.startsWith(p)) h.rows.delete(k); }, keys: async () => [...h.rows.keys()],
  };
  return { ...(await real<object>()), thePhone: () => shelf };
});
vi.mock("../lib/lazyLoad", async (real) => ({ ...(await real<object>()), prefetchWhenIdle: () => () => {} }));

const app = (yes: boolean) => { (window as { Capacitor?: unknown }).Capacitor = yes ? { isNativePlatform: () => true, getPlatform: () => "ios", nativePromise: async () => ({}), addListener: () => ({ remove() {} }) } : undefined; };
let kanbo: ReturnType<typeof import("./data/testkit").makeTestCrm> | null = null;
/** Opened as after the app was closed: nothing left in memory. */
async function open(answers: boolean, at?: string) {
  vi.resetModules();
  const [{ makeTestCrm }, { CrmError }, { ToastProvider }, { default: CrmApp }] = await Promise.all([import("./data/testkit"), import("./data/backend"), import("../components/Toast"), import("./CrmApp")]);
  const { backend, record } = kanbo ??= makeTestCrm();
  window.history.replaceState({}, "", at ?? `/crm/o/companies/${record("Harbour & Vale")!.id}`);
  h.make = () => {
    const no = async () => { throw new CrmError("OFFLINE", "Kanbo couldn't be reached."); };
    return answers ? backend : new Proxy(backend as CrmBackend, { get: (b, k: keyof CrmBackend) => (typeof b[k] === "function" && k !== "subscribe" ? no : b[k]) });
  };
  render(<ToastProvider><CrmApp /></ToastProvider>);
}
beforeEach(() => { h.rows.clear(); h.asked = 0; kanbo = null; localStorage.clear(); });
afterEach(() => { cleanup(); app(false); window.history.replaceState({}, "", "/"); });
const company = () => screen.findByRole("heading", { level: 1, name: "Harbour & Vale" }, { timeout: 8000 });

it("opens with what was last read when nobody answers, and says from when that is", async () => {
  app(true); await open(true); await company();
  expect(screen.queryByText(/This is how it was/)).toBeNull();
  await waitFor(() => expect([...h.rows.keys()].some((k) => k.startsWith("u|ws-foundrise|t|"))).toBe(true), { timeout: 9000 });
  await new Promise((r) => setTimeout(r, 800)); cleanup();
  await open(false); await company();
  expect(await screen.findByText(/^Can't reach Kanbo just now\. This is how it was at \d\d:\d\d\. Changes need a connection\.$/)).toBeInTheDocument();
}, 40_000);
it("opened by “Scan a card” on its icon: the phone's scanner, once the CRM is there, and the address forgets it", async () => {
  app(true); const asked: string[] = []; (window as { Capacitor?: { nativePromise?: unknown } }).Capacitor!.nativePromise = async (...c: string[]) => { asked.push(`${c[0]}.${c[1]}`); return {}; };
  await open(true, "/crm?scan=1"); await waitFor(() => expect(asked).toContain("KanboCards.scan"), { timeout: 8000 });
  expect(window.location.pathname + window.location.search).toBe("/crm");
}, 20_000);
it("opened again after the phone had shut it: as far down the page as they were", async () => {
  app(true); window.history.replaceState({ kScroll: 300 }, "");
  const at = history.replaceState.bind(history); vi.spyOn(history, "replaceState").mockImplementationOnce((_s, t, u) => at({ kScroll: 300 }, t, u));
  await open(true); vi.mocked(history.replaceState).mockRestore(); await company(); await waitFor(() => expect(document.getElementById("main")!.scrollTop).toBe(300));
}, 20_000);
it("keeps nothing on the website", async () => {
  app(false); await open(true); await company(); await new Promise((r) => setTimeout(r, 200));
  expect([h.asked, h.rows.size]).toEqual([0, 0]);
}, 20_000);
