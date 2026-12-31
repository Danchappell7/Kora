/* store.deleteAccount: what's sent with and without the tick, and what's said when it couldn't be honoured. */
import { afterEach, describe, expect, it, vi } from "vitest";

async function load() {
  vi.resetModules();
  vi.doMock("../lib/supabase", () => ({ isSupabaseConfigured: true, supabase: {
    auth: { getSession: async () => ({ data: { session: { access_token: "jwt", user: { id: "user-a" } } }, error: null }), onAuthStateChange() { return { data: { subscription: { unsubscribe() {} } } }; } },
  } }));
  vi.doMock("../lib/monitoring", () => ({ reportError: vi.fn(), initMonitoring() {}, setUserContext() {}, monitoringEnabled: false }));
  return { store: (await import("./store")).store, ContentKept: (await import("../lib/leaving")).ContentKept };
}
const answers = (body: unknown, status = 200) => { const f = vi.fn(async (_u: string, _i?: RequestInit) => new Response(JSON.stringify(body), { status })); vi.stubGlobal("fetch", f); return f; };
afterEach(() => { vi.doUnmock("../lib/supabase"); vi.doUnmock("../lib/monitoring"); vi.unstubAllGlobals(); });

describe("store.deleteAccount", () => {
  it("without the tick it's the request it always was", async () => {
    const { store } = await load(), f = answers({ ok: true });
    await store.deleteAccount(); await store.deleteAccount({ content: false });
    for (const [url, init] of f.mock.calls) {
      expect(url).toMatch(/\/functions\/v1\/delete-account$/);
      expect(init).toMatchObject({ method: "POST", headers: { Authorization: "Bearer jwt" } }); expect(init).not.toHaveProperty("body");
    }
  });

  it("with it, it says so", async () => {
    const { store } = await load(), f = answers({ ok: true });
    await store.deleteAccount({ content: true });
    expect(f.mock.calls[0][1]).toMatchObject({ method: "POST", body: '{"content":true}', headers: { "Content-Type": "application/json", Authorization: "Bearer jwt" } });
  });

  it("a tick that couldn't be honoured is told apart from any other failure", async () => {
    const { store, ContentKept } = await load();
    for (const [error, status] of [["content_unavailable", 409], ["content_failed", 500]] as const) { answers({ error }, status); await expect(store.deleteAccount({ content: true })).rejects.toBeInstanceOf(ContentKept); }
    answers({ error: "Database error deleting user" }, 400);
    const other = await store.deleteAccount({ content: true }).then(() => null, (e: Error) => e);
    expect(other).not.toBeInstanceOf(ContentKept); expect(other!.message).toBe("Database error deleting user");
  });
});
