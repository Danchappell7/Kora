/* The CRM is the paid part (0069): which of their teams opens, and how /crm behaves while some have it and some don't. */
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ teams: [] as [id: string, role: string][], plan: null as unknown, ask: null as unknown, lost: false, asked: [] as string[] }));
vi.mock("../auth/AuthProvider", () => { const auth = { user: { id: "nia", email: "nia@people.example" } }; return { useAuth: () => auth }; });
vi.mock("../data/store", () => ({ store: { getProfile: async () => null, getSubscription: async () => null } }));
vi.mock("../lib/monitoring", () => ({ reportError: vi.fn() }));
vi.mock("../lib/supabase", () => {
  const rows = (table: string) => h.teams.map(([id, role], i) => (table === "workspaces" ? { id, name: id, logo_url: null, owner_id: "leo", created_at: `2026-01-0${i + 1}` } : { workspace_id: id, user_id: "nia", role, status: "active" }));
  const from = (table: string) => { const q = { select: () => q, eq: () => q, then: (ok: (r: object) => unknown, no: (e: unknown) => unknown) => (h.lost ? Promise.reject(new TypeError("Failed to fetch")) : Promise.resolve({ data: rows(table), error: null })).then(ok, no) }; return q; };
  return { isSupabaseConfigured: true, supabase: { from, auth: { getSession: async () => ({ data: { session: {} }, error: null }) },
    rpc: async (fn: string) => { h.asked.push(fn); return h.lost ? { data: null, error: { code: "", message: "TypeError: Failed to fetch" } } : fn === "my_crm" ? h.plan : fn === "crm_ask" ? h.ask : { data: null, error: null }; } } };
});
import { __forgetCrmPlan, askCrmPlan, askForCrm } from "../lib/crmPlan";
import { lastWorkspaceKey } from "../lib/taskOps";
import { __forgetAccess, useCrmAccess } from "./access";

const team = (id: string, open: boolean, more: object = {}) => ({ id, open, until: null, asked: null, ...more });
const paid = (...teams: object[]) => ({ data: { paid: true, teams }, error: null });
const at = async () => { const r = renderHook(() => useCrmAccess()); await waitFor(() => expect(r.result.current.state).not.toBe("loading")); return r; };
beforeEach(() => { __forgetAccess(); __forgetCrmPlan(); localStorage.clear(); h.lost = false; h.asked.length = 0; h.teams = [["a", "owner"], ["b", "member"], ["c", "admin"]]; window.history.replaceState({}, "", "/crm"); });
afterEach(() => { cleanup(); delete (window as { Capacitor?: unknown }).Capacitor; });

describe("which team's CRM opens", () => {
  it("before 0069, or with the switch off: as it always was", async () => {
    localStorage.setItem(lastWorkspaceKey("nia"), "b");
    for (const plan of [{ data: null, error: { code: "PGRST202" } }, { data: { paid: false, teams: [team("a", true)] }, error: null }]) {
      __forgetAccess(); h.plan = plan; const { result, unmount } = await at();
      expect(result.current.workspace).toEqual({ id: "b", name: "b", logoUrl: null, role: "member" }); expect(result.current.workspaces.map((w) => w.id)).toEqual(["a", "b", "c"]); expect(result.current.paid).toBe(false); unmount();
    }
  });
  it("the one they used last, if it has it; the open ones come first in the list", async () => {
    localStorage.setItem(lastWorkspaceKey("nia"), "c"); h.plan = paid(team("a", false, { asked: "2027-01-01" }), team("b", true), team("c", true));
    const { result } = await at(); expect(result.current.workspace).not.toHaveProperty("trial");
    expect(result.current.workspace?.id).toBe("c"); expect(result.current.workspaces.map((w) => [w.id, w.closed ?? null])).toEqual([["b", null], ["c", null], ["a", { until: null, asked: "2027-01-01" }]]);
  });
  it("another that has it, when the last one hasn't; with none, the last one and its page", async () => {
    localStorage.setItem(lastWorkspaceKey("nia"), "c"); h.plan = paid(team("a", false), team("b", true), team("c", false));
    const some = await at(); expect(some.result.current.workspace?.id).toBe("b"); expect(some.result.current.workspace?.closed).toBeUndefined(); some.unmount();
    __forgetAccess(); h.plan = paid(team("a", false), team("b", false), team("c", false));
    const none = await at(); expect(none.result.current.state).toBe("ready"); expect(none.result.current.workspace?.id).toBe("c"); expect(none.result.current.workspace?.closed).toBeTruthy();
  });
  it("one that was chosen, or that a link is about, shows its page though another is open", async () => {
    h.plan = paid(team("a", false), team("b", true), team("c", false));
    const { result, unmount } = await at(); expect(result.current.workspace?.id).toBe("b");
    act(() => result.current.choose("c")); expect(result.current.workspace).toMatchObject({ id: "c", closed: { until: null, asked: null } }); unmount();
    __forgetAccess(); window.history.replaceState({}, "", "/crm?ws=a"); expect((await at()).result.current.workspace?.id).toBe("a");
  });
  it("only a guest: the page for guests, whatever the plan is", async () => {
    h.teams = [["a", "guest"]]; h.plan = paid(); expect((await at()).result.current.state).toBe("guest");
  });
});

describe("as it changes", () => {
  it("a trial has its last day with it, and a request shows its day at once", async () => {
    h.plan = paid(team("a", false), team("b", true, { until: "2027-01-14" }), team("c", false)); const { result } = await at(); expect(result.current.workspace).toMatchObject({ id: "b", trial: "2027-01-14" });
    h.ask = { data: { ok: true, asked: "2027-01-02" }, error: null }; await act(async () => { expect(await askForCrm("nia", "a", "")).toBeNull(); });
    expect(result.current.workspaces.find((w) => w.id === "a")?.closed?.asked).toBe("2027-01-02");
  });
  it("is asked again each time /crm opens, and opens by itself once it's on", async () => {
    h.teams = [["a", "owner"]]; h.plan = paid(team("a", false)); const first = await at(); expect(first.result.current.workspace?.closed).toBeTruthy(); first.unmount();
    h.plan = paid(team("a", true)); const again = await at();
    await waitFor(() => expect(again.result.current.workspace?.closed).toBeUndefined()); expect(h.asked.filter((f) => f === "my_crm")).toHaveLength(2);
  });
  it("a trial that ends while they're in it leaves them there, on its page, and not in another team's CRM", async () => {
    localStorage.setItem(lastWorkspaceKey("nia"), "a"); h.plan = paid(team("a", true, { until: "2027-01-01" }), team("b", true)); const { result } = await at(); expect(result.current.workspace?.id).toBe("a"); act(() => result.current.landed!("a"));
    h.plan = paid(team("a", false, { until: "2027-01-01" }), team("b", true)); await act(async () => { await askCrmPlan("nia"); });
    expect(result.current.workspace).toMatchObject({ id: "a", closed: { until: "2027-01-01" } });
  });
  it("in the app without a connection, what was known last counts", async () => {
    (window as { Capacitor?: unknown }).Capacitor = { isNativePlatform: () => true, getPlatform: () => "ios" };
    h.plan = paid(team("a", false), team("b", true), team("c", false)); (await at()).unmount();
    __forgetAccess(); __forgetCrmPlan(); h.lost = true; const { result } = await at(); await act(async () => {});
    expect(result.current.workspace?.id).toBe("b"); expect(result.current.workspaces.map((w) => !w.closed)).toEqual([true, false, false]);
  });
});
