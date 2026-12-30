import { createClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// what the database and the function answer, through the real client
const h = vi.hoisted(() => ({
  table: 200, ping: 200 as number | "refused", clock: { ok: true, result: "ok" } as object, clockStatus: 200, asked: [] as string[],
  // Campaigns: what mkt_admin_state() answers (a number: refused with that status), and whether its function is there
  state: 404 as object | number, mktPing: 200 as number | "refused",
}));
const answer = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const url = String(input), say = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  h.asked.push(`${init?.method ?? "GET"} ${url.replace(/^.*\/v1\//, "")} ${init?.body ?? ""}`.trim());
  if (url.includes("/rpc/mkt_admin_state")) return typeof h.state === "number" ? say(h.state, h.state === 404 ? { code: "PGRST202", message: "Could not find the function" } : { code: "42501", message: "CRM_FORBIDDEN That’s for Kanbo’s own admin." }) : say(200, h.state);
  if (url.includes("/campaigns?action=ping")) { if (h.mktPing === "refused") throw new TypeError("Failed to fetch"); return say(h.mktPing, { ok: h.mktPing === 200 }); }
  if (url.includes("/rest/")) return h.table === 200 ? say(200, []) : say(h.table, h.table === 404 ? { code: "PGRST205", message: "Could not find the table" } : { message: "no" });
  if (url.includes("action=ping")) { if (h.ping === "refused") throw new TypeError("Failed to fetch"); return say(h.ping, { ok: h.ping === 200 }); }
  return say(h.clockStatus, h.clock);
};
vi.mock("./supabase", () => ({ supabase: createClient("https://db.example", "anon", { auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: (u: RequestInfo | URL, i?: RequestInit) => answer(u, i) } }) }));
import guide from "../../DEPLOYMENT.md?raw";
import type { CrmLeft } from "./crmSetup";

let CRM_LEFT: typeof import("./crmSetup").CRM_LEFT, crmLeft: () => Promise<CrmLeft | null>;
beforeEach(async () => {
  vi.stubGlobal("fetch", answer); vi.resetModules();                       // (it remembers that Campaigns isn't in yet)
  Object.assign(h, { table: 200, ping: 200, clock: { ok: true, result: "ok" }, clockStatus: 200, asked: [], state: 404, mktPing: 200 });
  ({ CRM_LEFT, crmLeft } = await import("./crmSetup"));
});
afterEach(() => { vi.unstubAllGlobals(); });

it("finds the first step that's left, in the order they're done", async () => {
  expect(await crmLeft()).toBeNull();
  expect(h.asked.some((a) => /^POST crm \{"action":"clock"\}$/.test(a))).toBe(true);
  h.clock = { ok: true, result: "secret" }; expect(await crmLeft()).toBe("secret");
  h.clock = { ok: true, result: "job" }; expect(await crmLeft()).toBe("job");
  for (const gone of [404, "refused"] as const) { h.ping = gone; expect(await crmLeft()).toBe("function"); }
  h.table = 404; expect(await crmLeft()).toBe("database");
});

it("says nothing it isn't sure of", async () => {
  h.table = 500; expect(await crmLeft()).toBeNull();
  h.table = 200; h.clock = { error: "CRM_INVALID", message: "Kanbo doesn't know that action." }; h.clockStatus = 400;
  expect(await crmLeft()).toBeNull();                                      // an older function, or a refusal
  h.ping = "refused";
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  expect(await crmLeft()).toBeNull();
  online.mockRestore();
});

describe("Campaigns", () => {
  const has = (enabled: boolean, ago: number | null) => ({ workspaces: [{ enabled: false }, { enabled }], tickedAt: ago === null ? null : new Date(Date.now() - ago).toISOString() });
  const MIN = 60_000;

  it("is mentioned only when a workspace has it, and only for what really doesn't work", async () => {
    h.state = has(true, 40_000); expect(await crmLeft()).toBeNull();
    h.state = has(true, null); expect(await crmLeft()).toBe("campaigns-job");
    h.state = has(true, 16 * MIN); expect(await crmLeft()).toBe("campaigns-job");
    h.state = has(true, 14 * MIN); expect(await crmLeft()).toBeNull();                 // (this computer's clock may be a few minutes out)
    for (const gone of [404, "refused"] as const) { h.mktPing = gone; expect(await crmLeft()).toBe("campaigns"); }
    // nobody has it: nothing's left, whatever isn't there
    h.state = has(false, null); h.asked = [];
    expect(await crmLeft()).toBeNull();
    expect(h.asked.some((a) => a.includes("campaigns?action=ping"))).toBe(false);
  });

  it("comes after the CRM's own steps", async () => {
    h.state = has(true, null); h.clock = { ok: true, result: "job" };
    expect(await crmLeft()).toBe("job");
    h.ping = 404; expect(await crmLeft()).toBe("function");
  });

  it("says nothing it isn't sure of: not Kanbo's admin, a database that's having trouble, or no connection", async () => {
    for (const no of [403, 500]) { h.state = no; expect(await crmLeft()).toBeNull(); }
    h.state = has(true, 40_000); h.mktPing = "refused";
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    expect(await crmLeft()).toBeNull();
    online.mockRestore();
  });

  it("doesn't ask a database without it again every minute, and does after a while", async () => {
    const asks = () => h.asked.filter((a) => a.includes("mkt_admin_state")).length, clock = vi.spyOn(Date, "now"), t0 = Date.parse("2026-12-29T09:00:00Z");
    clock.mockReturnValue(t0); await crmLeft(); clock.mockReturnValue(t0 + 2 * MIN); await crmLeft();
    expect(asks()).toBe(1);
    clock.mockReturnValue(t0 + 11 * MIN); h.state = { workspaces: [{ enabled: true }], tickedAt: null };
    expect(await crmLeft()).toBe("campaigns-job");
    clock.mockRestore();
  });
});

// GitHub's own addresses for headings: lower case, punctuation gone, spaces to hyphens
const places = [...guide.matchAll(/^#{2,4} (.+)$/gm)].map((m) => m[1].toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").replace(/\s/g, "-")), ours = (l: string) => l.startsWith("campaigns");
it("points at steps that are really in DEPLOYMENT.md", () => {
  for (const { step, href } of Object.entries(CRM_LEFT).filter(([l]) => !ours(l)).map(([, v]) => v)) {
    expect(places).toContain(href.split("#")[1]);
    const [, n, part] = /^Step (\d+)\.?(\w)$/.exec(step)!, text = guide.slice(guide.indexOf(`### Step ${n}:`)).split("\n### ")[0];
    expect(text, step).toMatch(/\d/.test(part) ? new RegExp(`^${part}\\. \\*\\*`, "m") : new RegExp(`^\\*\\*${n}${part}\\. `, "m"));
  }
});
// (skipped until Step 25 is written: the heading has to be "### Step 25: Campaigns (database update 0063)")
it.skipIf(!guide.includes("### Step 25:"))("points at Campaigns' own step", () => {
  for (const [, { href }] of Object.entries(CRM_LEFT).filter(([l]) => ours(l))) expect(places).toContain(href.split("#")[1]);
});
