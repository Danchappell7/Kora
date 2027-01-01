/* Coming back to the CRM opens at once on what was known, except where that was nothing: they may just have made a workspace. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";

const h = vi.hoisted(() => ({ workspaces: [] as { id: string; name: string; ownerId: string }[], wait: null as Promise<void> | null }));
vi.mock("../auth/AuthProvider", () => ({ useAuth: () => ({ user: { id: "nia", email: "nia@x.co" } }) }));
vi.mock("../lib/supabase", () => ({ supabase: null, isSupabaseConfigured: false }));
vi.mock("../data/store", () => ({ store: { getProfile: async () => null, getSubscription: async () => null, bootstrap: async () => { await h.wait; return { workspaces: h.workspaces, members: [] }; } } }));
import { useCrmAccess, __forgetAccess } from "./access";
import { lastWorkspaceKey } from "../lib/taskOps";

const mine = (id: string) => ({ id, name: id, ownerId: "nia" });
beforeEach(() => { __forgetAccess(); h.workspaces = []; h.wait = null; window.history.replaceState({}, "", "/crm"); });
const back = () => renderHook(() => useCrmAccess());

describe("useCrmAccess, back from Kanbo", () => {
  it("doesn't say 'Start with a workspace' again to someone who has just made one", async () => {
    const first = back();
    await waitFor(() => expect(first.result.current.state).toBe("none"));
    first.unmount();
    h.workspaces = [mine("ws-new")];
    window.history.replaceState({}, "", "/crm?ws=ws-new");
    const { result } = back();
    expect(result.current.state).toBe("loading");
    await waitFor(() => expect(result.current.state).toBe("ready"));
    expect(result.current.workspace?.id).toBe("ws-new");
  });
  it("a workspace that's asked for before it's known which are theirs is the one, here and from now on; somebody else's isn't", async () => {
    h.workspaces = [mine("ws-1"), mine("ws-2")]; localStorage.clear(); let go = () => {}; h.wait = new Promise((r) => { go = r; });
    const { result, unmount } = back(); act(() => result.current.choose("ws-2")); expect(result.current.state).toBe("loading"); expect(localStorage.getItem(lastWorkspaceKey("nia"))).toBeNull();
    go(); await waitFor(() => expect(result.current.workspace?.id).toBe("ws-2")); expect(localStorage.getItem(lastWorkspaceKey("nia"))).toBe("ws-2"); unmount();
    __forgetAccess(); h.wait = new Promise((r) => { go = r; }); const other = back(); act(() => other.result.current.choose("ws-9")); go();
    await waitFor(() => expect(other.result.current.state).toBe("ready")); expect(other.result.current.workspace?.id).toBe("ws-2"); expect(localStorage.getItem(lastWorkspaceKey("nia"))).toBe("ws-2");
  });
  it("opens at once on the workspace that was there before, and checks behind it", async () => {
    h.workspaces = [mine("ws-1")];
    const first = back();
    await waitFor(() => expect(first.result.current.state).toBe("ready"));
    first.unmount();
    const { result } = back();
    expect(result.current.state).toBe("ready");
    await act(async () => {});
  });
});
