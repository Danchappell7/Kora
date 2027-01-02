/* Root (the front door): the session first, then exactly one of the password
   screen, the sign-in site or the app — and the app's code is only fetched for
   someone who's signed in (a visitor never downloads it). */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen } from "@testing-library/react";

const h = vi.hoisted(() => ({
  auth: { configured: true, loading: false, recovery: false, user: null as null | { id: string; email: string } },
  imported: { app: 0, signIn: 0 },
  crm: 0,
}));
vi.mock("./auth/AuthProvider", () => ({ useAuth: () => h.auth, AuthProvider: ({ children }: { children: React.ReactNode }) => children }));
// stand-ins that count how often their code is fetched
vi.mock("./App", () => { h.imported.app++; return { default: () => <p>The app</p> }; });
vi.mock("./crm/CrmApp", () => { h.crm++; return { default: () => <p>The CRM</p> }; });
vi.mock("./auth/LoginScreen", () => {
  h.imported.signIn++;
  return { PublicSite: () => <p>The sign-in site</p>, UpdatePasswordScreen: () => <p>Choose a new password</p>, PendingApproval: () => null, LoginScreen: () => null };
});

import { Gate } from "./Root";
import { appChunk, isCrmPath, likelySignedIn, switchArea, tidyCrmAddress } from "./entryChunks";

beforeEach(() => { h.auth = { configured: true, loading: false, recovery: false, user: null }; });

describe("Root's gate", () => {
  it("shows the app's loading silhouette while the session is restored, fetching nothing yet", () => {
    h.auth.loading = true;
    render(<Gate />);
    expect(screen.getByRole("status")).toHaveTextContent("Loading your workspace");
    expect(h.imported).toEqual({ app: 0, signIn: 0 });
  });

  it("a visitor gets the sign-in site, and never the app's code", async () => {
    render(<Gate />);
    expect(await screen.findByText("The sign-in site")).toBeInTheDocument();
    expect(h.imported.app).toBe(0);
    expect(appChunk.loaded).toBeNull();
  });

  it("in the phone app, signed out from elsewhere: the phone hears of it, and not while that isn't certain", async () => {
    const told: string[] = []; let key: string | undefined = JSON.stringify({ key: "kanbo_dk_1", user: "u1", api: "", id: "d1", made: 1, on: false, details: true });
    (window as { Capacitor?: unknown }).Capacitor = { isNativePlatform: () => true, getPlatform: () => "ios", nativePromise: async (p: string, m: string, o: { key?: string; open?: boolean }) => { if (o.key === "kanbo-phone" && m === "forget") key = undefined; if (m === "kept") return o.key === "kanbo-phone" && key ? { value: key } : {}; told.push(m === "scan" ? `scan ${o.open}` : `${p}.${m}`); return {}; } };
    try {
      h.auth.loading = true; const { rerender } = render(<Gate />); await act(async () => { await new Promise((r) => setTimeout(r, 20)); }); expect(key).toBeDefined(); expect(told).not.toContain("scan false");
      h.auth = { ...h.auth, loading: false }; rerender(<Gate />); await act(async () => { await new Promise((r) => setTimeout(r, 20)); }); expect(key).toBeUndefined(); expect(told).toContain("Kanbo.leave"); expect(told).toContain("scan false");
    } finally { delete (window as { Capacitor?: unknown }).Capacitor; }
  });

  it("a password link shows its screen (before the session or the app)", async () => {
    h.auth.recovery = true;
    render(<Gate />);
    expect(await screen.findByText("Choose a new password")).toBeInTheDocument();
    expect(h.imported.app).toBe(0);
  });

  it("someone signed in gets the app (its loading silhouette while the code arrives)", async () => {
    h.auth.user = { id: "u1", email: "sana@acme.io" };
    render(<Gate />);
    expect(await screen.findByText("The app")).toBeInTheDocument();
    expect(h.imported.app).toBe(1);
  });

  it("a Slack link opened signed out: the sign-in site, and the link is kept through signing in", async () => {
    const token = "Zm9vYmFyYmF6cXV4cXV1eGZvb2JhcmJhenF1eHF1dXg";
    window.history.replaceState(null, "", `/link/slack?t=${token}`);
    render(<Gate />);
    expect(await screen.findByText("The sign-in site")).toBeInTheDocument();
    expect(JSON.parse(sessionStorage.getItem("kanbo:slack-link") ?? "{}").t).toBe(token);
    sessionStorage.clear();
    window.history.replaceState(null, "", "/");
  });

  it("demo mode (no backend) goes straight to the app", async () => {
    h.auth = { configured: false, loading: false, recovery: false, user: null };
    render(<Gate />);
    expect(await screen.findByText("The app")).toBeInTheDocument();
  });
});

describe("Kanbo and its CRM", () => {
  beforeEach(() => { h.auth.user = { id: "u1", email: "sana@acme.io" }; });

  it("the CRM's code is only fetched once someone goes there; links, Back and Forward cross over in the page", async () => {
    window.history.replaceState(null, "", "/tasks?due=today");
    render(<Gate />);
    expect(await screen.findByText("The app")).toBeInTheDocument();
    expect(h.crm).toBe(0);
    act(() => switchArea("/crm"));
    expect(await screen.findByText("The CRM")).toBeInTheDocument();
    expect(screen.queryByText("The app")).toBeNull();
    expect(sessionStorage.getItem("kanbo-crm-from")).toBe("/tasks?due=today");
    act(() => { window.history.replaceState(null, "", "/tasks"); window.dispatchEvent(new PopStateEvent("popstate")); });
    expect(await screen.findByText("The app")).toBeInTheDocument();
    act(() => { window.history.replaceState(null, "", "/crm/o/people"); window.dispatchEvent(new PopStateEvent("popstate")); });
    expect(await screen.findByText("The CRM")).toBeInTheDocument();
    window.history.replaceState(null, "", "/"); sessionStorage.clear();
  });

  it("the CRM is light until someone picks dark there, and Kanbo's own choice is back as they leave", async () => {
    const painted = () => document.documentElement.getAttribute("data-theme");
    localStorage.setItem("kanbo-app-theme", "dark"); localStorage.removeItem("kanbo-crm-theme");
    document.documentElement.setAttribute("data-theme", "dark");
    window.history.replaceState(null, "", "/today");
    render(<Gate />);
    await screen.findByText("The app");
    expect(painted()).toBe("dark");
    act(() => switchArea("/crm"));
    expect(painted()).toBe("light");   // from its loader on, not once its code arrives
    act(() => { window.history.replaceState(null, "", "/today"); window.dispatchEvent(new PopStateEvent("popstate")); });
    expect(painted()).toBe("dark");
    localStorage.setItem("kanbo-crm-theme", "dark"); localStorage.setItem("kanbo-app-theme", "light");
    act(() => switchArea("/crm"));
    expect(painted()).toBe("dark");
    act(() => { window.history.replaceState(null, "", "/today"); window.dispatchEvent(new PopStateEvent("popstate")); });
    expect(painted()).toBe("light");
    localStorage.clear(); sessionStorage.clear(); window.history.replaceState(null, "", "/");
  });

  it("/CRM in capitals is the CRM too, its address put into small letters; every other address is left alone", async () => {
    const tidied = (at: string) => { window.history.replaceState(null, "", at); tidyCrmAddress(); return window.location.pathname + window.location.search + window.location.hash; };
    expect(["/CRM", "/Crm/", "/CRM/O/People?view=Ab1#Cd", "/crm/o/People", "/CRMX", "/Tasks", "/f/AbC", "/projects/CRM"].map(tidied))
      .toEqual(["/crm", "/crm/", "/crm/o/people?view=Ab1#Cd", "/crm/o/People", "/CRMX", "/Tasks", "/f/AbC", "/projects/CRM"]);
    expect(["/crm", "/CRM", "/crm/", "/crmx", "/CRMX", "/", "/x/crm"].map(isCrmPath)).toEqual([true, true, true, false, false, false, false]);
    window.history.replaceState(null, "", "/CRM");
    render(<Gate />);
    expect(await screen.findByText("The CRM")).toBeInTheDocument();
    window.history.replaceState(null, "", "/");
  });

  it("a visitor at /crm signs in first", async () => {
    h.auth.user = null;
    window.history.replaceState(null, "", "/crm");
    render(<Gate />);
    expect(await screen.findByText("The sign-in site")).toBeInTheDocument();
    window.history.replaceState(null, "", "/");
  });

  it("words that are kept beside the page needn't hold it up: whoever keeps them can tell that it stays", () => {
    window.history.replaceState(null, "", "/calendar"); const keeps = (e: Event) => { if (!(e as { within?: true }).within) e.preventDefault(); }, moved = vi.fn(); window.addEventListener("beforeunload", keeps); window.addEventListener("kanbo:area", moved);
    switchArea("/crm"); expect(moved).toHaveBeenCalledTimes(1); expect(window.location.pathname).toBe("/crm");
    window.removeEventListener("beforeunload", keeps); window.removeEventListener("kanbo:area", moved); window.history.replaceState(null, "", "/"); sessionStorage.clear();
  });
  it("something unsaved: an ordinary page load instead, so the browser asks first", () => {
    window.history.replaceState(null, "", "/tasks");
    const hold = (e: Event) => e.preventDefault();
    window.addEventListener("beforeunload", hold);
    const moved = vi.fn();
    window.addEventListener("kanbo:area", moved);
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});   // jsdom can't load a page, and says so
    switchArea("/crm");
    expect(moved).not.toHaveBeenCalled();
    expect(window.location.pathname).toBe("/tasks");
    quiet.mockRestore();
    window.removeEventListener("beforeunload", hold); window.removeEventListener("kanbo:area", moved);
    window.history.replaceState(null, "", "/"); sessionStorage.clear();
  });

  it("something unsaved in the phone app, where no browser asks: Kanbo asks, and a no stays", () => {
    (window as { Capacitor?: unknown }).Capacitor = { isNativePlatform: () => true, getPlatform: () => "ios" };
    window.history.replaceState(null, "", "/crm/reports");
    const hold = (e: Event) => e.preventDefault(), moved = vi.fn();
    const asked = vi.spyOn(window, "confirm").mockReturnValue(false);
    window.addEventListener("kanbo:area", moved);
    try {
      switchArea("/inbox");   // nothing unsaved: not a word
      expect(asked).not.toHaveBeenCalled();
      expect(window.location.pathname).toBe("/inbox");
      window.history.replaceState(null, "", "/crm/reports"); moved.mockClear();
      window.addEventListener("beforeunload", hold);
      switchArea("/inbox");
      expect(asked).toHaveBeenCalledWith(expect.stringContaining("would be lost"));
      expect(moved).not.toHaveBeenCalled();
      expect(window.location.pathname).toBe("/crm/reports");
      asked.mockReturnValue(true);
      switchArea("/inbox");
      expect(moved).toHaveBeenCalledTimes(1);
      expect(window.location.pathname).toBe("/inbox");
    } finally {
      asked.mockRestore();
      delete (window as { Capacitor?: unknown }).Capacitor;
      window.removeEventListener("beforeunload", hold); window.removeEventListener("kanbo:area", moved);
      window.history.replaceState(null, "", "/"); sessionStorage.clear();
    }
  });
});

describe("likelySignedIn (which code main.tsx asks for first)", () => {
  const storage = (keys: string[]) => ({ length: keys.length, key: (i: number) => keys[i] ?? null });
  it("is the app for a stored session, an OAuth return, or demo mode", () => {
    expect(likelySignedIn({ configured: true, storage: storage(["kanbo-app-theme", "sb-htnchiljplrnjkwimgla-auth-token"]) })).toBe(true);
    expect(likelySignedIn({ configured: true, storage: storage([]), href: "https://www.kanbo.co.uk/?code=abc" })).toBe(true);
    expect(likelySignedIn({ configured: true, storage: storage([]), href: "https://www.kanbo.co.uk/#access_token=x&type=bearer" })).toBe(true);
    expect(likelySignedIn({ configured: false, storage: null })).toBe(true);
  });
  it("in the phone app, whose session is in the phone's safe, goes by what signing out takes away", () => {
    const w = window as { Capacitor?: unknown };
    w.Capacitor = { isNativePlatform: () => true };
    try {
      expect(likelySignedIn({ configured: true, storage: storage(["kanbo-local-owner", "kanbo-offline-snapshot"]) })).toBe(true);
      expect(likelySignedIn({ configured: true, storage: storage(["kanbo-crm-access"]) })).toBe(true);
      expect(likelySignedIn({ configured: true, storage: storage(["kanbo-local-owner", "kanbo-offline-queue:u1"]) })).toBe(false); // (signed out)
    } finally { delete w.Capacitor; }
    expect(likelySignedIn({ configured: true, storage: storage(["kanbo-offline-snapshot"]) })).toBe(false);
  });
  it("is the sign-in site for anyone else (a code-verifier alone isn't a session)", () => {
    expect(likelySignedIn({ configured: true, storage: storage(["sb-x-auth-token-code-verifier"]), href: "https://www.kanbo.co.uk/" })).toBe(false);
    expect(likelySignedIn({ configured: true, storage: null, href: "https://www.kanbo.co.uk/today" })).toBe(false);
    const blocked = { get length(): number { throw new Error("blocked"); }, key: () => null };
    expect(likelySignedIn({ configured: true, storage: blocked })).toBe(false);
  });
});
