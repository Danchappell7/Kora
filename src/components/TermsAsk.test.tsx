/* "Before you go on", at the front door (Root): over a pretend database and a pretend session. The date of the Terms is set here; in the code
   it's null until the owner has said yes to the text, and that's tested too. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

const h = vi.hoisted(() => ({ auth: {} as Record<string, unknown>, terms: "2027-01-15" as string | null, rows: [] as unknown[], error: null as null | { code?: string; message?: string }, rpc: vi.fn(), from: vi.fn() }));
vi.mock("../auth/AuthProvider", () => ({ useAuth: () => h.auth, AuthProvider: ({ children }: { children: React.ReactNode }) => children }));
vi.mock("../lib/supabase", () => ({ isSupabaseConfigured: true, supabase: { rpc: h.rpc, from: h.from } }));
vi.mock("../lib/monitoring", () => ({ reportError: vi.fn() }));
vi.mock("../lib/termsVersion", () => ({ get TERMS_VERSION() { return h.terms; } }));
vi.mock("../App", () => ({ default: () => <p>The app</p> }));
vi.mock("../crm/CrmApp", () => ({ default: () => <p>The CRM</p> }));
vi.mock("../lib/safety", async (actual) => ({ ...(await actual<typeof import("../lib/safety")>()), keepSafety: () => () => {} }));
vi.mock("../lib/deviceZone", () => ({ keepZone: () => () => {} }));
import Root from "../Root";
import { ToastProvider } from "./Toast";
import { __resetAgreementsForTests } from "../lib/agreements";
import { forgetClaim } from "../auth/inviteClaim";

const ui = () => <ToastProvider><Root /></ToastProvider>;
const online = (on: boolean) => Object.defineProperty(navigator, "onLine", { configurable: true, get: () => on });
const sheet = () => screen.queryByRole("dialog", { name: "Before you go on" });
const press = (name: string) => act(async () => { fireEvent.click(screen.getByRole("button", { name })); });
async function show(over: Record<string, unknown> = {}) { h.auth = { configured: true, loading: false, recovery: false, user: { id: "ada", email: "ada@people.example" }, signOut: vi.fn(), ...over }; let r!: ReturnType<typeof render>; await act(async () => { r = render(ui()); }); return r; }

beforeEach(() => {
  localStorage.clear(); sessionStorage.clear(); forgetClaim(); __resetAgreementsForTests(); h.terms = "2027-01-15"; h.rows = []; h.error = null;
  h.from.mockReset().mockImplementation(() => ({ select: () => ({ eq: async () => ({ data: h.error ? null : h.rows, error: h.error }) }) }));
  h.rpc.mockReset().mockImplementation(async () => ({ data: null, error: null }));
});
afterEach(() => { cleanup(); online(true); window.history.replaceState(null, "", "/"); });

describe("the Terms, once", () => {
  it("come before anything else; Agree is kept with the date, and Kanbo opens", async () => {
    await show();
    expect(sheet()).toHaveTextContent("Please read our Terms and Privacy Policy."); expect(screen.queryByText("The app")).toBeNull();
    expect([...sheet()!.querySelectorAll("a")].map((a) => [a.getAttribute("href"), a.target])).toEqual([["/terms", "_blank"], ["/privacy", "_blank"]]);
    expect([...sheet()!.querySelectorAll("button")].map((b) => b.textContent)).toEqual(["Sign out", "Agree"]);
    expect(document.activeElement).toHaveTextContent(/^Please read/);                        // (an Enter meant for something else agrees to nothing)
    fireEvent.keyDown(document.activeElement!, { key: "Escape" }); expect(sheet()).toBeInTheDocument();
    await press("Agree");
    expect(h.rpc.mock.calls).toEqual([["agree_to", { p_what: "terms", p_version: "2027-01-15" }]]);
    expect(await screen.findByText("The app")).toBeInTheDocument(); expect(sheet()).toBeNull();
    cleanup(); await show(); expect(await screen.findByText("The app")).toBeInTheDocument(); expect(h.from).toHaveBeenCalledTimes(1);   // (not asked of anybody again)
  });
  it("before an invitation and before the CRM too", async () => {
    window.history.replaceState(null, "", "/crm"); sessionStorage.setItem("kanbo-claim", JSON.stringify({ t: "c".repeat(43), at: Date.now() }));
    h.rpc.mockImplementation(async (fn: string) => ({ data: fn === "invite_claim_info" ? { status: "open", workspace: "Northwind Studio", email: "ana@people.example", mine: false } : null, error: null }));
    await show(); expect(screen.getAllByRole("dialog")).toEqual([sheet()]);
    await press("Agree"); expect(await screen.findByRole("dialog", { name: "Join Northwind Studio?" })).toBeInTheDocument();
    await press("Not now"); expect(await screen.findByText("The CRM")).toBeInTheDocument();
  });
  it("Sign out is the other way on", async () => {
    await show(); await press("Sign out"); expect(h.auth.signOut).toHaveBeenCalledTimes(1); expect(h.rpc).not.toHaveBeenCalled();
  });
  it("couldn't be saved: said once, and the second time Kanbo opens all the same, to ask again", async () => {
    h.rpc.mockImplementation(async () => ({ data: null, error: { message: "TypeError: Failed to fetch" } }));
    await show(); await press("Agree"); expect(screen.getByRole("alert")).toHaveTextContent("couldn’t be saved");
    await press("Agree"); expect(await screen.findByText("The app")).toBeInTheDocument();
    cleanup(); await show(); expect(sheet()).toBeInTheDocument();
  });
  it("the connection goes while it's open: Kanbo opens", async () => {
    await show(); await act(async () => { window.dispatchEvent(new Event("offline")); }); expect(await screen.findByText("The app")).toBeInTheDocument();
  });
});

describe("nobody is asked", () => {
  const opens = async (over?: Record<string, unknown>) => { await show(over); expect(await screen.findByText("The app")).toBeInTheDocument(); expect(sheet()).toBeNull(); cleanup(); localStorage.clear(); };
  it("without a date, and the server isn't either; the date in the code is null", async () => {
    h.terms = null; await opens(); expect(h.from).not.toHaveBeenCalled();
    const code = await vi.importActual<typeof import("../lib/termsVersion")>("../lib/termsVersion"); expect(code.TERMS_VERSION).toBeNull();
  });
  it("without a connection, without 0064, without an answer, or who agreed on another device", async () => {
    online(false); await opens(); expect(h.from).not.toHaveBeenCalled(); online(true);
    for (const code of ["42P01", "PGRST205", "57014"]) { h.error = { code, message: "x" }; await opens(); }
    h.error = null; h.rows = [{ what: "terms", version: "2027-01-15" }]; await opens();
  });
  it("a server that takes its time: Kanbo opens, and isn't interrupted later", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      let say = (_: unknown) => {}; h.from.mockImplementation(() => ({ select: () => ({ eq: () => new Promise((r) => { say = r; }) }) }));
      await show(); expect(screen.queryByText("The app")).toBeNull();
      await act(async () => { await vi.advanceTimersByTimeAsync(4100); }); expect(screen.getByText("The app")).toBeInTheDocument();
      await act(async () => { say({ data: [], error: null }); await vi.advanceTimersByTimeAsync(50); }); expect(sheet()).toBeNull();
    } finally { vi.useRealTimers(); }
  });
});
