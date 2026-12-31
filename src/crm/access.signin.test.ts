/* A sign-in that has run out and can't be renewed for want of a connection isn't "no workspace": without one the database just says "none". */
import { expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";

const h = vi.hoisted(() => ({ session: null as object | null }));
vi.mock("../auth/AuthProvider", () => { const auth = { user: { id: "nia", email: "nia@x.co" } }; return { useAuth: () => auth }; });
vi.mock("../data/store", () => ({ store: { getProfile: async () => null, getSubscription: async () => null } }));
vi.mock("../lib/monitoring", () => ({ reportError: vi.fn() }));
vi.mock("../lib/supabase", () => {
  const rows: Record<string, object[]> = { workspaces: [{ id: "ws-1", name: "Acme", logo_url: null, owner_id: "nia", created_at: "2026-01-01" }], workspace_members: [] };
  const from = (table: string) => { const q = { select: () => q, eq: () => q, then: (ok: (r: object) => unknown) => Promise.resolve({ data: h.session ? rows[table] : [], error: null }).then(ok) }; return q; };
  return { isSupabaseConfigured: true, supabase: { from, rpc: async () => ({ error: null }), auth: { getSession: async () => ({ data: { session: h.session }, error: h.session ? null : new Error("Failed to fetch") }) } } };
});
import { useCrmAccess } from "./access";

it("says that it couldn't be loaded, never that they have no workspace, and opens when they try again", async () => {
  window.history.replaceState({}, "", "/crm");
  const { result } = renderHook(() => useCrmAccess());
  await waitFor(() => expect(result.current.state).toBe("failed"));
  h.session = {};
  result.current.retry();
  await waitFor(() => expect(result.current.state).toBe("ready"));
  expect(result.current.workspace?.name).toBe("Acme");
});
