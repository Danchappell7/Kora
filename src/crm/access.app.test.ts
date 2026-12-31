/* In the phone app what was found out last is kept on the phone: the CRM opens with it at once, and without a signal. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";

const h = vi.hoisted(() => ({ workspaces: [] as { id: string; name: string; ownerId: string }[], lost: false, uid: "nia" }));
vi.mock("../auth/AuthProvider", () => ({ useAuth: () => ({ user: { id: h.uid, email: "nia@x.co" } }) }));
vi.mock("../lib/supabase", () => ({ supabase: null, isSupabaseConfigured: false }));
vi.mock("../lib/monitoring", () => ({ reportError: vi.fn() }));
vi.mock("../data/store", () => ({ store: { getProfile: async () => ({ id: h.uid, name: "Nia", email: "nia@x.co", approved: true, suspended: false }), getSubscription: async () => null, bootstrap: async () => { if (h.lost) throw new Error("Failed to fetch"); return { workspaces: h.workspaces, members: [] }; } } }));
import { clearCrmData } from "../lib/crmLocal";
import { useCrmAccess, __forgetAccess } from "./access";

const mine = (id: string) => ({ id, name: id, ownerId: "nia" });
/** the app, closed and opened again: only what's on the phone is left */
const opened = () => { __forgetAccess(); return renderHook(() => useCrmAccess()); };
beforeEach(() => { (window as { Capacitor?: unknown }).Capacitor = { isNativePlatform: () => true, getPlatform: () => "ios" }; localStorage.clear(); h.workspaces = [mine("ws-1")]; h.lost = false; h.uid = "nia"; window.history.replaceState({}, "", "/crm"); });
afterEach(() => { delete (window as { Capacitor?: unknown }).Capacitor; });
const once = async () => { const first = opened(); await waitFor(() => expect(first.result.current.state).toBe("ready")); first.unmount(); };

describe("the CRM in the app", () => {
  it("opens at once on what the phone kept, and without a signal stays open", async () => {
    await once(); h.lost = true;
    const { result } = opened();
    expect(result.current.state).toBe("ready"); expect(result.current.workspace?.id).toBe("ws-1");
    await act(async () => {}); await act(async () => {});
    expect(result.current.state).toBe("ready");
  });
  it("back with a signal it looks again behind what's open, which stays on the screen", async () => {
    await once(); h.lost = true;
    const { result } = opened(), seen: string[] = []; await act(async () => {});
    h.lost = false; h.workspaces = [mine("ws-1"), mine("ws-2")];
    act(() => { window.dispatchEvent(new Event("online")); }); seen.push(result.current.state);
    await waitFor(() => expect(result.current.workspaces).toHaveLength(2)); seen.push(result.current.state);
    expect(seen).toEqual(["ready", "ready"]);
  });
  it("keeps no more of them than it needs", async () => {
    await once();
    expect(localStorage.getItem("kanbo-crm-access")).not.toMatch(/Nia|nia@x\.co/);
  });
  it("is one person's, and gone once they sign out", async () => {
    await once(); h.lost = true; h.uid = "bo";
    expect(opened().result.current.state).toBe("loading");
    h.uid = "nia"; clearCrmData("all");
    expect(opened().result.current.state).toBe("loading");
  });
  it("on the website nothing of it is written down", async () => {
    delete (window as { Capacitor?: unknown }).Capacitor;
    await once();
    expect(localStorage.getItem("kanbo-crm-access")).toBeNull();
  });
});
