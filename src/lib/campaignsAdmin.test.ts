/* Campaigns from Kanbo's own side: what's asked of the database and the function, and what an answer that isn't one means. */
import { createClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import canvaSource from "../../supabase/functions/_shared/campaigns/canva.ts?raw";
import sendSource from "../../supabase/functions/_shared/campaigns/send.ts?raw";
import sesSource from "../../supabase/functions/_shared/campaigns/ses.ts?raw";

// what the database and the function answer, through the real client
type Said = { status: number; body: unknown } | "refused" | "never";
const h = vi.hoisted(() => ({ live: true, rpc: { status: 200, body: null } as unknown, ping: { status: 200, body: { ok: true } } as unknown, fn: { status: 200, body: null } as unknown, asked: [] as { what: string; body: unknown }[] }));
const answer = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const url = String(input), what = `${init?.method ?? "GET"} ${url.replace(/^.*\/v1\//, "")}`;
  h.asked.push({ what, body: typeof init?.body === "string" && init.body ? JSON.parse(init.body) as unknown : null });
  const say = (url.includes("/rest/") ? h.rpc : url.includes("action=ping") ? h.ping : h.fn) as Said;
  if (say === "refused") throw new TypeError("Failed to fetch");
  if (say === "never") return new Promise<Response>((_, no) => { init?.signal?.addEventListener("abort", () => no(new DOMException("Aborted", "AbortError"))); });
  return new Response(say.body === undefined ? null : JSON.stringify(say.body), { status: say.status, headers: { "content-type": "application/json" } });
};
vi.mock("./supabase", () => { const c = createClient("https://db.example", "anon", { auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: (u: RequestInfo | URL, i?: RequestInit) => answer(u, i) } }); return { get supabase() { return h.live ? c : null; }, get isSupabaseConfigured() { return h.live; } }; });
import { amount, campaignsState, campaignsStatus, letGoOfDomain, letItGoOn, resetDemoCampaigns, setCampaigns, setDomainFloor, stopFor, tryCampaigns, waitWords } from "./campaignsAdmin";

const GONE = { status: 404, body: { code: "PGRST202", message: "Could not find the function public.mkt_admin_state in the schema cache" } }, no = (message: string, status = 400) => ({ status, body: { code: "P0001", message } });
beforeEach(() => { Object.assign(h, { live: true, rpc: { status: 200, body: null }, ping: { status: 200, body: { ok: true } }, fn: { status: 200, body: null }, asked: [] }); vi.stubGlobal("fetch", answer); resetDemoCampaigns(); });
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); vi.restoreAllMocks(); });

describe("the database", () => {
  it("is asked for exactly what SPEC.md names", async () => {
    const state = { workspaces: [], tickedAt: null, lastEventAt: null, waitUntil: null, waitWhy: null }; h.rpc = { status: 200, body: state }; expect(await campaignsState()).toEqual(state);
    h.rpc = { status: 204, body: undefined }; await setCampaigns("ws-1", { enabled: true, allowance: 50_000, stopsAt: 60_000 }); await letItGoOn(7); await setDomainFloor(3, 5_000); await letGoOfDomain(9);
    expect(h.asked).toEqual([
      { what: "POST rpc/mkt_admin_state", body: {} },
      { what: "POST rpc/mkt_admin_set", body: { p_ws: "ws-1", p_enabled: true, p_allowance: 50_000, p_hard_cap: 60_000 } },
      { what: "POST rpc/mkt_admin_go", body: { p_campaign: 7 } },
      { what: "POST rpc/mkt_admin_domain", body: { p_domain: 3, p_floor: 5_000 } },
      { what: "POST rpc/mkt_admin_domain", body: { p_domain: 9, p_floor: null } },
    ]);
  });
  it("without its update is 'off', which isn't an error", async () => { h.rpc = GONE; expect(await campaignsState()).toBe("off"); });
  it("says in its own words why it refused, without the code, and nothing technical otherwise", async () => {
    h.rpc = no("CRM_INVALID It can’t stop before what the price includes."); await expect(setCampaigns("ws-1", { enabled: true, allowance: 5, stopsAt: 1 })).rejects.toThrow(/^It can’t stop before what the price includes\.$/);
    h.rpc = no("CRM_NOT_FOUND That campaign isn’t here any more."); await expect(letItGoOn(5)).rejects.toThrow(/^That campaign isn’t here any more\.$/);
    h.rpc = no("duplicate key value violates unique constraint \"mkt_accounts_pkey\""); await expect(setCampaigns("ws-1", { enabled: true, allowance: 5, stopsAt: 9 })).rejects.toThrow(/^It wasn’t saved\. Try again\.$/); await expect(letItGoOn(1)).rejects.toThrow(/^It didn’t go on\. Try again\.$/); await expect(campaignsState()).rejects.toThrow(/^That couldn’t be read\. Try again in a moment\.$/);
    h.rpc = "refused"; await expect(setDomainFloor(1, 1)).rejects.toThrow(/^Kanbo couldn’t be reached\./);
  });
  it("never says a change went through when its update isn't there", async () => { h.rpc = GONE; await expect(setCampaigns("ws-1", { enabled: true, allowance: 1, stopsAt: 1 })).rejects.toThrow("Campaigns’ database update isn’t in yet."); await expect(letItGoOn(1)).rejects.toThrow(); });
});

describe("the function", () => {
  const status = { lines: [{ ok: true, what: "Amazon’s key works", detail: "" }], eventsUrl: "https://links.kanbo.example/e/sns/x" };
  it("is looked for first with a plain request, then asked", async () => {
    h.fn = { status: 200, body: { ok: true, result: status } }; expect(await campaignsStatus()).toEqual(status); expect(h.asked).toEqual([{ what: "GET campaigns?action=ping", body: null }, { what: "POST campaigns", body: { action: "status" } }]);
    h.asked = []; expect(await tryCampaigns()).toEqual(status); expect(h.asked.slice(-1)[0]).toEqual({ what: "POST campaigns", body: { action: "try" } });
  });
  it("that isn't there is 'off', and isn't asked", async () => { for (const gone of [{ status: 404, body: {} }, "refused"] as const) { h.ping = gone; h.asked = []; expect(await campaignsStatus()).toBe("off"); expect(h.asked).toHaveLength(1); } });
  it("that only isn't answering isn't taken for missing", async () => {
    h.ping = { status: 503, body: {} }; await expect(campaignsStatus()).rejects.toThrow(/isn’t answering/); h.ping = "refused"; vi.spyOn(navigator, "onLine", "get").mockReturnValue(false); await expect(campaignsStatus()).rejects.toThrow(/couldn’t be reached/);
  });
  it("is given up on, rather than waited for for ever", async () => {
    vi.useFakeTimers(); h.ping = "never"; const a = expect(campaignsStatus()).rejects.toThrow(/isn’t answering/); await vi.advanceTimersByTimeAsync(10_001); await a;
    h.ping = { status: 200, body: {} }; h.fn = "never"; const b = expect(tryCampaigns()).rejects.toThrow(/No answer came back in three minutes/); await vi.advanceTimersByTimeAsync(170_001); await b;
  });
  it("says why it refused", async () => {
    h.fn = { status: 403, body: { error: "CRM_FORBIDDEN", message: "That’s for Kanbo’s own admin." } }; await expect(campaignsStatus()).rejects.toThrow(/^That’s for Kanbo’s own admin\.$/); h.fn = { status: 500, body: "x" }; await expect(tryCampaigns()).rejects.toThrow(/^That didn’t work\. Try again in a moment\.$/); h.fn = "refused"; await expect(tryCampaigns()).rejects.toThrow(/couldn’t be reached/);
  });
});

describe("words and sums", () => {
  it("reads a number as people write it, and nothing else", () => { for (const [t, n] of [["50,000", 50_000], [" 50 000 ", 50_000], ["0", 0], ["1\u00a0000", 1_000]] as const) expect(amount(t)).toBe(n); for (const t of ["", " ", "50k", "-5", "1.5", "£50", "1e5", "1234567890"]) expect(amount(t)).toBeNull(); });
  it("puts the stop a fifth above, in thousands", () => { expect([50_000, 1_000, 12_345, 100_000, 1].map(stopFor)).toEqual([60_000, 2_000, 15_000, 120_000, 1_000]); });
  it("has something to do about every reason nothing goes out", () => {
    // the ones the sending really writes down: whatever ses.ts says is about the account, and send.ts's own
    const all = new Set([...sesSource.matchAll(/\b([A-Z_]+): \["(?:account|later)"/g), ...sesSource.matchAll(/as\("account", "([A-Z_]+)"/g), ...sendSource.matchAll(/code: "(NO_ANSWER|ACCOUNT_[A-Z_]+)"/g)].map((m) => m[1]!)).add("SANDBOX").add("NO_ANSWER 3");
    expect(all.size).toBeGreaterThanOrEqual(8);
    for (const w of all) { expect(waitWords(w), w).not.toMatch(/word for it|[A-Z]+_[A-Z]+/); expect(waitWords(w)).toMatch(/\.$/); }
    expect(waitWords("AccessDenied")).toMatch(/refused our key.*The word for it: AccessDenied\.$/); expect(waitWords(null)).toBe("It goes on by itself.");
  });
});

describe("the demo", () => {
  beforeEach(() => { h.live = false; });
  it("keeps what's changed, and asks nobody", async () => {
    const s = await campaignsState(); if (s === "off") throw new Error("off"); const other = s.workspaces.find((w) => !w.enabled)!; await setCampaigns(other.workspaceId!, { enabled: true, allowance: 10_000, stopsAt: 12_000 }); await letItGoOn(5); await setDomainFloor(2, 5_000); await letGoOfDomain(1); await letGoOfDomain(3);
    const now = await campaignsState(); if (now === "off") throw new Error("off"); expect(now.workspaces.find((w) => w.workspaceId === other.workspaceId)).toMatchObject({ enabled: true, allowance: 10_000, stopsAt: 12_000 }); expect(now.workspaces.flatMap((w) => w.paused)).toEqual([]); expect(now.workspaces.flatMap((w) => w.domains).find((d) => d.id === 2)).toMatchObject({ floor: 5_000, limitToday: 5_000 });
    // (only what a closed workspace left behind can be let go of)
    expect(s.workspaces.flatMap((w) => w.domains.map((d) => d.id))).toEqual([1, 2, 3]); expect(now.workspaces.flatMap((w) => w.domains.map((d) => d.id))).toEqual([1, 2]);
    // what was read before isn't changed underneath whoever holds it
    expect(other.enabled).toBe(false); expect(h.asked).toEqual([]);
  });
  it("says of Canva what the function would, apart from what sending needs", async () => {
    for (const s of [await campaignsStatus(), await tryCampaigns()]) { if (s === "off") throw new Error("off"); expect(s.canva?.ok).toBe(true); for (const words of [s.canva!.what, s.canva!.detail]) expect(canvaSource).toContain(`"${words}"`); expect(s.lines.some((l) => /canva/i.test(l.what + l.detail))).toBe(false); }
  });
});
