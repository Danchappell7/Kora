/* The door to the CRM: who gets in, which workspace opens, and a page with a way forward for every reason it can't. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ToastProvider } from "../components/Toast";
import type { Access, CrmWorkspace } from "./access";
import { CrmError } from "./data/backend";
import { makeTestCrm } from "./data/testkit";
import { crmHeard } from "../lib/crmLocal";

const h = vi.hoisted(() => ({ access: null as unknown as Record<string, unknown>, left: vi.fn(), retry: vi.fn(), configured: false, admin: false, on: false, make: null as unknown as () => unknown }));
vi.mock("./access", async (real) => ({ ...(await real<object>()), useCrmAccess: () => h.access, isKanboAdmin: () => h.admin }));
vi.mock("../lib/crmReady", () => ({ crmReady: async () => h.on }));
vi.mock("../lib/backend", async (real) => ({ ...(await real<object>()), get isSupabaseConfigured() { return h.configured; } }));
vi.mock("./data/supabaseBackend", () => ({ createSupabaseBackend: () => h.make() }));
vi.mock("./shell/leave", () => ({ leaveForKanbo: h.left }));
vi.mock("./views/home/HomePage", () => ({ HomePage: () => <h1>Home page</h1> }));
vi.mock("../lib/lazyLoad", async (real) => ({ ...(await real<object>()), prefetchWhenIdle: () => () => {} }));
import CrmApp from "./CrmApp";

const ws = (role: CrmWorkspace["role"] = "owner", id = "ws-foundrise"): CrmWorkspace => ({ id, name: "Foundrise", logoUrl: null, role });
const access = (a: Partial<Access>) => { h.access = { state: "ready", uid: "u", email: null, workspaces: [ws()], workspace: ws(), guestOf: [], seats: 1, offline: false, profile: null, subscription: null, retry: h.retry, choose: vi.fn(), ...a }; };
const show = (backend = makeTestCrm().backend) => { render(<ToastProvider><CrmApp backend={backend} /></ToastProvider>); return backend; };

beforeEach(() => { window.history.replaceState({}, "", "/crm"); h.left.mockReset(); h.retry.mockReset(); h.admin = h.on = false; localStorage.clear(); });
afterEach(() => { window.history.replaceState({}, "", "/"); });

describe("CrmApp", () => {
  it("opens on the workspace's CRM", async () => {
    access({});
    show();
    expect(await screen.findByRole("heading", { name: "Home page" })).toBeInTheDocument();
    expect(document.title).toContain("Kanbo CRM");
    expect(crmHeard()).toBe("on");   // (this browser knows it's on, though it never opened Kanbo's own pages)
  });

  it("no workspace yet, or only a guest: says so, with the way back", () => {
    access({ state: "none", workspace: null, workspaces: [] });
    const { unmount } = render(<ToastProvider><CrmApp backend={makeTestCrm().backend} /></ToastProvider>);
    expect(screen.getByRole("heading", { level: 1, name: "Start with a workspace" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Create a workspace in Kanbo" }));
    expect(h.left.mock.calls).toEqual([["/today?workspace=new"]]);   // (Kanbo's own New workspace window)
    unmount();
    access({ state: "guest", workspace: null, workspaces: [], guestOf: ["Acme"] });
    show();
    expect(document.body.textContent).toMatch(/Acme/);
    expect(document.body.textContent).toMatch(/guest/i);
  });

  it("not set up yet: everyone sees that it's nearly ready, and nobody is asked to run SQL", async () => {
    for (const role of ["owner", "member"] as const) {
      access({ workspace: ws(role), workspaces: [ws(role)] });
      const { backend } = makeTestCrm();
      vi.spyOn(backend, "boot").mockRejectedValue(new CrmError("NOT_READY", "no table"));
      const r = render(<ToastProvider><CrmApp backend={backend} /></ToastProvider>);
      await waitFor(() => expect(document.body.textContent, role).toMatch(/nearly ready/i));
      expect(document.body.textContent).not.toMatch(/0062|SQL|Supabase/);
      r.unmount();
    }
  });

  it("not set up yet: Kanbo's own admin is told which step does it, and can look again", async () => {
    access({}); h.admin = true;
    const { backend } = makeTestCrm();
    vi.spyOn(backend, "boot").mockRejectedValueOnce(new CrmError("NOT_READY", "no table"));
    show(backend);
    const step = await screen.findByRole("link", { name: /Open Step 24\.2/ });
    expect(step).toHaveAttribute("href", expect.stringMatching(/DEPLOYMENT\.md#step-24-/));
    expect(document.body.textContent).toMatch(/database update hasn't been run/);
    expect(document.body.textContent).not.toMatch(/nothing you need to do/);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Check again" })); });
    expect(await screen.findByRole("heading", { name: "Home page" })).toBeInTheDocument();
  });

  it("switched off again: somebody who used it hears that, not that it's nearly ready", async () => {
    const closed = async () => {
      access({});
      const { backend } = makeTestCrm();
      vi.spyOn(backend, "boot").mockRejectedValue(new CrmError("NOT_READY", "no table"));
      return render(<ToastProvider><CrmApp backend={backend} /></ToastProvider>);
    };
    for (const heard of ["on", "off"]) {
      localStorage.setItem("kanbo-crm-on", heard);
      const r = await closed();
      expect(await screen.findByRole("heading", { level: 1, name: "The CRM is switched off" })).toBeInTheDocument();
      expect(document.body.textContent).not.toMatch(/nearly ready/);
      r.unmount();
    }
    // (it's there: something else about the setup isn't, and that isn't "off")
    h.on = true;
    await closed();
    expect(await screen.findByRole("heading", { level: 1, name: "Your CRM is nearly ready" })).toBeInTheDocument();
  });

  it("refused though they aren't a guest: says why, and Try again reads their role again", async () => {
    access({});
    const { backend } = makeTestCrm();
    vi.spyOn(backend, "boot").mockRejectedValue(new CrmError("CRM_FORBIDDEN", "You've been signed out. Reload the page and sign in again."));
    show(backend);
    const again = await screen.findByRole("button", { name: "Try again" });
    expect(document.body.textContent).toMatch(/You've been signed out/);
    expect(document.body.textContent).not.toMatch(/guest/i);
    fireEvent.click(again);
    expect(h.retry).toHaveBeenCalled();
  });

  it("gives each workspace a backend of its own, and the same one again on the way back", async () => {
    h.configured = true;
    const opened: string[][] = [];
    h.make = () => { const { backend } = makeTestCrm(), mine: string[] = [], boot = backend.boot; opened.push(mine); backend.boot = (id) => { mine.push(id); return boot(id); }; return backend; };
    try {
      access({});
      const r = render(<ToastProvider><CrmApp /></ToastProvider>);
      await screen.findByRole("heading", { name: "Home page" });
      for (const id of ["ws-2", "ws-foundrise"]) {
        access({ workspace: ws("owner", id) });
        r.rerender(<ToastProvider><CrmApp /></ToastProvider>);
        await screen.findByRole("heading", { name: "Home page" });
      }
      expect(opened.map((ids) => [...new Set(ids)])).toEqual([["ws-foundrise"], ["ws-2"]]);
    } finally { h.configured = false; }
  });

  it("didn't load: Retry opens it", async () => {
    access({});
    const { backend } = makeTestCrm();
    const boot = vi.spyOn(backend, "boot").mockRejectedValueOnce(new CrmError("UNKNOWN", "boom"));
    show(backend);
    const again = await screen.findByRole("button", { name: /Try again|Retry/ });
    await act(async () => { fireEvent.click(again); });
    expect(await screen.findByRole("heading", { name: "Home page" })).toBeInTheDocument();
    expect(boot).toHaveBeenCalledTimes(2);
  });

  it("couldn't check who they are: offline says offline", () => {
    access({ state: "failed", offline: true, workspace: null });
    show();
    expect(document.body.textContent).toMatch(/offline/i);
    fireEvent.click(screen.getByRole("button", { name: /Try again|Retry/ }));
    expect(h.retry).toHaveBeenCalled();
  });
});
