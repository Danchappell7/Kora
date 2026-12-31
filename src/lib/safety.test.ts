/* Report and block with a (fake) backend: what's asked of it, what's kept on the device, and what's said when it doesn't work. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  const state = { blocks: { data: [] as { blocked_id: string }[] | null, error: null as { code?: string; message?: string } | null }, write: null as { code?: string; message?: string } | null, rpc: { data: null as unknown, error: null as { code?: string; message?: string } | null } };
  const calls: unknown[][] = [];
  const client = {
    from: (table: string) => ({
      select: () => ({ limit: async () => { calls.push(["read", table]); return state.blocks; } }),
      insert: async (row: unknown) => { calls.push(["insert", table, row]); return { error: state.write }; },
      delete: () => ({ eq: async (c: string, v: string) => { calls.push(["delete", table, c, v]); return { error: state.write }; } }),
    }),
    rpc: async (fn: string, args: unknown) => { calls.push(["rpc", fn, args]); return state.rpc; },
  };
  return { state, calls, client };
});
vi.mock("./supabase", () => ({ supabase: h.client, isSupabaseConfigured: true }));

import { renderHook } from "@testing-library/react";
import { askReport, block, endAsk, keepSafety, loadSafety, reaches, report, resetSafety, safety, setTeamReportDone, teamReports, unblock, useSafetyAsk } from "./safety";

const kept = () => JSON.parse(localStorage.getItem("kanbo-blocked") ?? "null");
const signal = (on: boolean) => vi.spyOn(navigator, "onLine", "get").mockReturnValue(on);
beforeEach(() => {
  localStorage.clear(); resetSafety(); h.calls.length = 0;
  h.state.blocks = { data: [], error: null }; h.state.write = null; h.state.rpc = { data: null, error: null };
});
afterEach(() => vi.restoreAllMocks());

describe("who somebody has blocked", () => {
  it("nothing shows until the database knows of it", async () => {
    expect(safety()).toEqual({ on: false, blocked: new Set() });
    h.state.blocks = { data: null, error: { code: "PGRST205", message: "Could not find the table 'public.user_blocks' in the schema cache" } };
    await loadSafety("ada");
    expect(safety().on).toBe(false);
  });
  it("is read once they're signed in, and kept on the device for the next start", async () => {
    h.state.blocks = { data: [{ blocked_id: "tom" }], error: null };
    await loadSafety("ada");
    expect(safety()).toEqual({ on: true, blocked: new Set(["tom"]) });
    expect(kept()).toEqual({ uid: "ada", on: true, blocked: ["tom"] });

    // the next start, with nobody answering: it holds from the first moment, and stays
    resetSafety();
    h.state.blocks = { data: null, error: { message: "TypeError: Failed to fetch" } };
    const reading = loadSafety("ada");
    expect(safety().blocked.has("tom")).toBe(true);
    await reading;
    expect(safety()).toEqual({ on: true, blocked: new Set(["tom"]) });
  });
  it("is nobody else's: another person on this device starts with their own", async () => {
    h.state.blocks = { data: [{ blocked_id: "tom" }], error: null };
    await loadSafety("ada");
    h.state.blocks = { data: null, error: { message: "Failed to fetch" } };
    await loadSafety("bea");
    expect(safety()).toEqual({ on: false, blocked: new Set() });
    await loadSafety(null);
    expect(safety()).toEqual({ on: false, blocked: new Set() });
  });
  it("an answer for the one who has just signed out isn't used", async () => {
    let answer!: (v: unknown) => void;
    const slow = new Promise((r) => { answer = r; });
    const from = vi.spyOn(h.client, "from").mockReturnValue({ select: () => ({ limit: () => slow }) } as never);
    const reading = loadSafety("ada");
    void loadSafety(null);
    from.mockRestore();
    answer({ data: [{ blocked_id: "tom" }], error: null });
    await reading;
    expect(safety().blocked.size).toBe(0);
  });
  it("something unreadable on the device is nobody", async () => {
    localStorage.setItem("kanbo-blocked", "{nonsense");
    h.state.blocks = { data: null, error: { message: "Failed to fetch" } };
    await loadSafety("ada");
    expect(safety()).toEqual({ on: false, blocked: new Set() });
  });
});

describe("blocking", () => {
  beforeEach(async () => { await loadSafety("ada"); h.calls.length = 0; });
  it("asks for the one person, and holds at once here", async () => {
    await block("tom");
    expect(h.calls).toEqual([["insert", "user_blocks", { blocked_id: "tom" }]]);
    expect(safety().blocked.has("tom")).toBe(true);
    expect(kept().blocked).toEqual(["tom"]);
    await unblock("tom");
    expect(h.calls[1]).toEqual(["delete", "user_blocks", "blocked_id", "tom"]);
    expect(safety().blocked.has("tom")).toBe(false);
  });
  it("blocked already (from another device) is as good", async () => {
    h.state.write = { code: "23505", message: "duplicate key value" };
    await block("tom");
    expect(safety().blocked.has("tom")).toBe(true);
  });
  it("doesn't pretend when it wasn't saved", async () => {
    h.state.write = { code: "XX000", message: "something of the database's own" };
    await expect(block("tom")).rejects.toThrow("That didn't work. Try again in a moment.");
    expect(safety().blocked.has("tom")).toBe(false);
    signal(false);
    await expect(block("tom")).rejects.toThrow("You're offline. Blocking someone needs a connection.");
    await expect(unblock("tom")).rejects.toThrow("You're offline. Unblocking someone needs a connection.");
    expect(h.calls).toHaveLength(1);
  });
});

describe("blocking somebody who has left", () => {
  it("says why it can't be done, instead of asking them to try again for ever", async () => {
    await loadSafety("ada");
    h.state.write = { code: "42501", message: "new row violates row-level security policy" };
    await expect(block("tom")).rejects.toThrow("You don't work with them any more, so there's nothing to block.");
    expect(safety().blocked.has("tom")).toBe(false);
  });
});

describe("asked again", () => {
  const reads = () => h.calls.filter(([what]) => what === "read").length;
  const visible = (v: "visible" | "hidden") => { vi.spyOn(document, "visibilityState", "get").mockReturnValue(v); document.dispatchEvent(new Event("visibilitychange")); };
  it("when the connection is back, and when the page is looked at after a while; not after it's closed", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    h.state.blocks = { data: null, error: { message: "Failed to fetch" } };
    const stop = keepSafety("ada");
    await vi.waitFor(() => expect(reads()).toBe(1));
    expect(safety().on).toBe(false);
    h.state.blocks = { data: [{ blocked_id: "tom" }], error: null };
    window.dispatchEvent(new Event("online"));
    await vi.waitFor(() => expect(safety()).toEqual({ on: true, blocked: new Set(["tom"]) }));
    visible("visible");                                                         // (a moment later: no need)
    expect(reads()).toBe(2);
    now.mockReturnValue(1_000_000 + 6 * 60_000);
    visible("hidden"); expect(reads()).toBe(2);
    visible("visible"); expect(reads()).toBe(3);
    stop();
    window.dispatchEvent(new Event("online"));
    expect(reads()).toBe(3);
  });
  it("another tab's block holds here too, for the same person only", async () => {
    const stop = keepSafety("ada");
    await vi.waitFor(() => expect(safety().on).toBe(true));
    const other = (uid: string) => { const v = JSON.stringify({ uid, on: true, blocked: ["tom"] }); localStorage.setItem("kanbo-blocked", v); window.dispatchEvent(new StorageEvent("storage", { key: "kanbo-blocked", newValue: v })); };
    other("bea"); expect(safety().blocked.size).toBe(0);
    other("ada"); expect(safety().blocked.has("tom")).toBe(true);
    stop();
  });
  it("nobody signed in: nothing is asked", async () => {
    keepSafety(null)();
    expect(reads()).toBe(0);
  });
});

describe("the window that's open", () => {
  it("only the one that asks for it is closed", () => {
    const { result, rerender } = renderHook(() => useSafetyAsk());
    askReport({ type: "comment", id: "c1", workspaceId: "ws" }); rerender();
    const first = result.current!.n;
    askReport({ type: "comment", id: "c2", workspaceId: "ws" }); rerender();
    endAsk(first); rerender();
    expect(result.current).toMatchObject({ target: { id: "c2" } });
    endAsk(result.current!.n); rerender();
    expect(result.current).toBeNull();
  });
});

describe("reporting", () => {
  it("says how many of the workspace's own have it, which is the database's to know", async () => {
    h.state.rpc = { data: { id: "r1", team: 2 }, error: null };
    expect(await report({ type: "task", id: "t1", workspaceId: "ws" }, { reason: "spam", note: "", onlyKanbo: false })).toEqual({ team: 2 });
    h.state.rpc = { data: null, error: null };
    expect(await report({ type: "task", id: "t1", workspaceId: "ws" }, { reason: "spam", note: "", onlyKanbo: false })).toEqual({ team: 0 });
  });
  it("asks whether Kanbo's copy would reach them; no answer isn't a no", async () => {
    h.state.rpc = { data: false, error: null };
    expect(await reaches("tom")).toBe(false);
    expect(h.calls).toEqual([["rpc", "report_reaches", { p_user: "tom" }]]);
    h.state.rpc = { data: true, error: null };
    expect(await reaches("tom")).toBe(true);
    h.state.rpc = { data: null, error: { message: "Failed to fetch" } };
    expect(await reaches("tom")).toBeNull();
    h.state.rpc = { data: null, error: null };
    expect(await reaches("tom")).toBeNull();
  });
  it("sends which thing it is, not its words (the database reads those itself)", async () => {
    await report({ type: "comment", id: "c1", workspaceId: "ws", text: "what it says", userId: "tom", name: "Tom Okoro" }, { reason: "rude", note: "  he always does this ", onlyKanbo: true });
    expect(h.calls).toEqual([["rpc", "report_content", { p_type: "comment", p_id: "c1", p_reason: "rude", p_note: "he always does this", p_only_kanbo: true, p_workspace: "ws", p_text: null }]]);
  });
  it("…except for what the AI wrote, which is nowhere else", async () => {
    await report({ type: "ai_answer", text: "x".repeat(5000) }, { reason: "wrong", note: " ", onlyKanbo: false });
    expect(h.calls).toEqual([["rpc", "report_content", { p_type: "ai_answer", p_id: null, p_reason: "wrong", p_note: null, p_only_kanbo: false, p_workspace: null, p_text: "x".repeat(4000) }]]);
  });
  it.each([
    [{ message: "too many reports today" }, "You've sent a lot of reports today. Try again tomorrow."],
    [{ message: "not found" }, "It isn't there any more, or you can't see it now."],
    [{ message: "TypeError: Load failed" }, "You're offline. A report needs a connection."],
    [{ code: "XX000", message: "something of the database's own" }, "That didn't work. Try again in a moment."],
  ])("says in plain words why it didn't go: %o", async (error, words) => {
    h.state.rpc = { data: null, error };
    await expect(report({ type: "task", id: "t1", workspaceId: "ws" }, { reason: "spam", note: "", onlyKanbo: false })).rejects.toThrow(words);
  });
});

describe("what a workspace's owner and admins see", () => {
  it("is read from the database, and only a place in Kanbo can be opened from it", async () => {
    const row = { id: "r1", created_at: "2026-12-31T04:00:00Z", subject_type: "comment", subject_id: "c1", subject_user: "tom", subject_name: "Tom Okoro", title: "Order the new sign", link: "/?task=t1",
      excerpt: "what it said", reason: "rude", note: null, reporter_name: "Ada Park", done_at: null, done_by: null, still_there: true };
    h.state.rpc = { data: [row, { ...row, id: "r2", link: "https://people.example/", still_there: null, note: "twice now", done_at: "2026-12-31T05:00:00Z", done_by: "Bea Hall" }], error: null };
    const [a, b] = await teamReports("ws");
    expect(h.calls).toEqual([["rpc", "workspace_reports", { p_workspace: "ws" }]]);
    expect(a).toEqual({ id: "r1", createdAt: "2026-12-31T04:00:00Z", type: "comment", subjectId: "c1", userId: "tom", name: "Tom Okoro", title: "Order the new sign", link: "/?task=t1",
      excerpt: "what it said", reason: "rude", note: null, by: "Ada Park", doneAt: null, doneBy: "", stillThere: true, shut: false });
    expect(b).toMatchObject({ link: null, stillThere: null, note: "twice now", doneBy: "Bea Hall" });
  });
  it("can be marked as dealt with, and says so when that failed", async () => {
    await setTeamReportDone("r1", true);
    expect(h.calls).toEqual([["rpc", "workspace_report_done", { p_id: "r1", p_done: true }]]);
    h.state.rpc = { data: null, error: { message: "not authorized" } };
    await expect(setTeamReportDone("r1", false)).rejects.toThrow("That didn't work. Try again in a moment.");
    await expect(teamReports("ws")).rejects.toThrow("That didn't work. Try again in a moment.");
  });
});
