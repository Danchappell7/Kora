/* /crm for a team that hasn't got the CRM (0069): one page in the CRM's own frame. Who can ask for it there, what everybody
   else reads, and that the phone app says nothing of paying or asking. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "../../components/Toast";
import type { Access, CrmWorkspace } from "../access";

const h = vi.hoisted(() => ({ access: null as unknown as Record<string, unknown>, left: vi.fn(), calls: [] as unknown[][], asks: null as unknown, plan: null as unknown, owner: { data: [{ name: "Ada Park", user_id: "ada" }], error: null } as unknown }));
vi.mock("../access", async (real) => ({ ...(await real<object>()), useCrmAccess: () => h.access, isKanboAdmin: () => false }));
vi.mock("./leave", () => ({ leaveForKanbo: h.left, openKanboSettings: vi.fn() }));
vi.mock("../../lib/supabase", () => {
  const q = { select: () => q, eq: () => q, order: () => q, limit: () => q, then: (ok: (r: unknown) => unknown) => Promise.resolve(h.owner).then(ok) };
  return { isSupabaseConfigured: true, supabase: { from: () => q, auth: { getSession: async () => ({ data: { session: null } }), onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }) }, rpc: async (...a: unknown[]) => { h.calls.push(a); return a[0] === "crm_ask" ? h.asks : h.plan; } } };
});
vi.mock("../../lib/lazyLoad", async (real) => ({ ...(await real<object>()), prefetchWhenIdle: () => () => {} }));
import CrmApp from "../CrmApp";
import { Closed } from "./Closed";
import { makeTestCrm } from "../data/testkit";
import { __forgetCrmPlan, askCrmPlan } from "../../lib/crmPlan";

const shut = { until: null, asked: null };
const ws = (w: Partial<CrmWorkspace> = {}): CrmWorkspace => ({ id: "w1", name: "Northwind Studio", logoUrl: null, role: "owner", closed: shut, ...w });
const choose = vi.fn();
const page = (w: CrmWorkspace, more: Partial<Access> = {}) => {
  h.access = { state: "ready", uid: "ada", email: null, workspaces: [w], workspace: w, guestOf: [], seats: 1, offline: false, subscription: null, paid: true, retry: vi.fn(), choose, ...more };
  return render(<ToastProvider><CrmApp backend={makeTestCrm().backend} /></ToastProvider>);
};
const says = () => document.body.textContent!;
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
beforeEach(() => {
  __forgetCrmPlan(); localStorage.clear(); h.calls.length = 0; h.left.mockReset(); choose.mockReset(); window.history.replaceState({}, "", "/crm/o/deals");
  h.asks = { data: { ok: true, asked: day(0) }, error: null }; h.plan = { data: { paid: true, teams: [{ id: "w1", open: false, until: null, asked: null }] }, error: null };
});
afterEach(() => { cleanup(); delete (window as { Capacitor?: unknown }).Capacitor; window.history.replaceState({}, "", "/"); });

describe("the CRM, closed, on the website", () => {
  it("an owner or admin reads what it's for, that it's paid and what stays free, and can ask", async () => {
    for (const role of ["owner", "admin"] as const) {
      page(ws({ role })); await act(async () => {});
      expect(screen.getByRole("heading", { level: 1, name: "Northwind Studio doesn’t have the CRM" })).toBeInTheDocument();
      expect(screen.getAllByRole("listitem").length).toBeGreaterThanOrEqual(3);
      for (const w of ["a paid part of Kanbo", "agree the price with you before anything is switched on", "Tasks, projects and your calendar stay free", "everything in it is kept"]) expect(says(), w).toContain(w);
      expect(says()).not.toMatch(/£|\d+ per /); expect(document.title).toBe("CRM · Kanbo"); cleanup();
    }
    page(ws()); await act(async () => {});
    fireEvent.change(screen.getByLabelText(/What do you need it for\?/), { target: { value: "For our suppliers" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Ask for the CRM" })); });
    expect(h.calls).toContainEqual(["crm_ask", { p_ws: "w1", p_words: "For our suppliers" }]);
  });

  it("asked: the day, that they'll hear by email, and no second button the same day; another day they can ask again", async () => {
    vi.useFakeTimers({ now: new Date("2027-01-03T12:00:00Z"), toFake: ["Date"] });
    page(ws({ closed: { until: null, asked: "2027-01-03" } })); await act(async () => {});
    expect(screen.getByRole("heading", { name: "We’ve got your request" }).closest("div")).toHaveTextContent(/3 January.*by email/); expect(screen.queryByRole("button", { name: /^Ask/ })).toBeNull(); cleanup();
    page(ws({ closed: { until: null, asked: "2027-01-01" } })); await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "Ask again" })); expect(screen.getByRole("button", { name: "Ask for the CRM" })).toBeInTheDocument();
    vi.useRealTimers();
  });

  it("refused: the words they wrote stay, and it says what to do", async () => {
    h.asks = { data: null, error: { code: "42501", message: "no" } }; page(ws()); await act(async () => {});
    const field = screen.getByLabelText(/What do you need it for\?/); fireEvent.change(field, { target: { value: "For our suppliers" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Ask for the CRM" })); });
    expect(screen.getByRole("alert")).toHaveTextContent("That didn’t work. Try again in a moment."); expect(field).toHaveValue("For our suppliers"); expect(says()).not.toContain("We’ve got your request");
  });

  it("a member reads who can ask, and has nothing to press for it", async () => {
    page(ws({ role: "member" })); await screen.findByText(/Ada Park can ask for it/);
    expect(says()).toContain("a paid part of Kanbo"); expect(screen.queryByRole("button", { name: /Ask/ })).toBeNull(); cleanup();
    h.owner = { data: null, error: { message: "no" } }; page(ws({ role: "member" })); await screen.findByText(/An owner or admin of your team can ask for it/);
    h.owner = { data: [{ name: "Ada Park", user_id: "ada" }], error: null }; cleanup();
    page(ws({ role: "member", closed: { until: null, asked: "2027-01-01" } })); await screen.findByText(/Your team asked for it on 1 January/);
  });

  it("after a trial says when it ended", async () => {
    vi.useFakeTimers({ now: new Date("2027-01-20T12:00:00Z"), toFake: ["Date"] });
    page(ws({ closed: { until: "2027-01-14", asked: null } })); await act(async () => {}); expect(says()).toContain("Your trial ended on 14 January."); vi.useRealTimers();
  });
  it("…and that what's in it is kept; and they can ask at once, whatever was asked for before it", async () => {
    page(ws({ closed: { until: "2027-01-14", asked: null } })); await act(async () => {});
    expect(screen.getByLabelText(/What do you need it for\?/)).toBeInTheDocument(); expect(screen.getByRole("button", { name: "Ask for the CRM" })).toBeInTheDocument();
    expect(says()).toContain("Everything your team put in the CRM is kept."); expect(says()).not.toMatch(/has had the CRM before|got your request|is open until/);
  });

  it("the team can be switched in its frame, and Kanbo is one press away", async () => {
    const open = ws({ id: "w2", name: "Gantry Works", closed: undefined }); page(ws(), { workspaces: [open, ws()] }); await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: /Northwind Studio: workspaces/ }));
    fireEvent.click(await screen.findByRole("menuitemcheckbox", { name: /Gantry Works/ }));
    expect(choose).toHaveBeenCalledWith("w2"); expect(window.location.pathname).toBe("/crm");
    fireEvent.click(screen.getByRole("link", { name: "Back to Kanbo" })); expect(h.left).toHaveBeenCalled();
  });

  it("looks again whenever they come back to it, since the yes comes by email", async () => {
    page(ws()); await act(async () => {}); await askCrmPlan("ada"); h.calls.length = 0;
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); }); expect(h.calls).toEqual([["my_crm"]]);
  });
});

describe("in the phone app", () => {
  const app = () => { (window as { Capacitor?: unknown }).Capacitor = { isNativePlatform: () => true, getPlatform: () => "ios" }; };
  const QUIET = /paid|pay\b|price|plan\b|trial|free|website|kanbo\.co|£|request|ask for/i;
  it("says only that the team doesn't have it, and whom to ask", async () => {
    app();
    for (const closed of [shut, { until: "2026-12-01", asked: "2026-12-01" }]) for (const role of ["member", "admin"] as const) {
      page(ws({ role, closed }), { uid: "nia" }); await screen.findByText("Ask Ada Park.");
      expect(screen.getByRole("heading", { level: 1, name: "Northwind Studio doesn’t have the CRM" })).toBeInTheDocument();
      expect(says()).not.toMatch(QUIET); expect(screen.queryByRole("textbox")).toBeNull(); expect(document.querySelector('a[href^="http"], a[href^="mailto"]')).toBeNull(); cleanup();
    }
  });
  it("the owner isn't sent to themselves; and somebody without a team isn't sent to make one for it", async () => {
    app(); page(ws()); await act(async () => {}); expect(says()).not.toContain("Ask"); expect(says()).not.toMatch(QUIET);
    fireEvent.click(screen.getByRole("button", { name: "Back to Kanbo" })); expect(h.left).toHaveBeenCalled(); cleanup();
    page(ws(), { state: "none", workspace: null, workspaces: [] }); expect(screen.queryByRole("button", { name: /Create a workspace/ })).toBeNull(); expect(says()).not.toMatch(QUIET); expect(within(document.body).getByRole("button", { name: "Back to Kanbo" })).toBeInTheDocument();
  });
});

describe("with the CRM", () => {
  it("a trial is one quiet line in the sidebar, for owners and admins, on the website only", async () => {
    vi.useFakeTimers({ now: new Date("2027-01-03T12:00:00Z"), toFake: ["Date"] });
    const trial = ws({ closed: undefined, trial: "2027-01-14" }), line = () => screen.queryByText("Trial until 14 January");
    for (const role of ["owner", "admin", "member"] as const) { page({ ...trial, role }); await screen.findByRole("link", { name: "Back to Kanbo" }); expect(!!line(), role).toBe(role !== "member"); cleanup(); }
    (window as { Capacitor?: unknown }).Capacitor = { isNativePlatform: () => true, getPlatform: () => "ios" };
    page(trial); await screen.findByRole("link", { name: "Back to Kanbo" }); expect(line()).toBeNull(); vi.useRealTimers();
  });
  it("nothing of this is there", async () => {
    page(ws({ closed: undefined })); await waitFor(() => expect(document.querySelector(".kcs-side, .kcs-bar")).toBeTruthy()); expect(says()).not.toContain("doesn’t have the CRM");
  });
  it("without a connection nobody is sent to ask for what nobody has checked", async () => {
    (window as { Capacitor?: unknown }).Capacitor = { isNativePlatform: () => true, getPlatform: () => "ios" };
    page(ws({ role: "member" }), { uid: "nia" }); await waitFor(() => expect(says()).toContain("Ask Ada Park.")); cleanup();
    render(<ToastProvider><Closed access={h.access as unknown as Access} workspace={ws({ role: "member" })} offline /></ToastProvider>);
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); }); expect(says()).toContain("You’re offline"); expect(says()).not.toMatch(/Ask /); expect(screen.getByRole("button", { name: "Back to Kanbo" })).toBeInTheDocument();
  });
});
