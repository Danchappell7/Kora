import { createClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// what the database and the function answer, through the real client
const h = vi.hoisted(() => ({ table: 200, ping: 200 as number | "refused", clock: { ok: true, result: "ok" } as object, clockStatus: 200, asked: [] as string[] }));
const answer = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const url = String(input), say = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  h.asked.push(`${init?.method ?? "GET"} ${url.replace(/^.*\/v1\//, "")} ${init?.body ?? ""}`.trim());
  if (url.includes("/rest/")) return h.table === 200 ? say(200, []) : say(h.table, h.table === 404 ? { code: "PGRST205", message: "Could not find the table" } : { message: "no" });
  if (url.includes("action=ping")) { if (h.ping === "refused") throw new TypeError("Failed to fetch"); return say(h.ping, { ok: h.ping === 200 }); }
  return say(h.clockStatus, h.clock);
};
vi.mock("./supabase", () => ({ supabase: createClient("https://db.example", "anon", { auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: (u: RequestInfo | URL, i?: RequestInit) => answer(u, i) } }) }));
import guide from "../../DEPLOYMENT.md?raw";
import { CRM_LEFT, crmLeft } from "./crmSetup";

beforeEach(() => { vi.stubGlobal("fetch", answer); Object.assign(h, { table: 200, ping: 200, clock: { ok: true, result: "ok" }, clockStatus: 200, asked: [] }); });
afterEach(() => { vi.unstubAllGlobals(); });

it("finds the first step that's left, in the order they're done", async () => {
  expect(await crmLeft()).toBeNull();
  expect(h.asked[h.asked.length - 1]).toMatch(/^POST crm \{"action":"clock"\}$/);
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

it("points at steps that are really in DEPLOYMENT.md", () => {
  // GitHub's own addresses for headings: lower case, punctuation gone, spaces to hyphens
  const places = [...guide.matchAll(/^#{2,4} (.+)$/gm)].map((m) => m[1].toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").replace(/\s/g, "-"));
  for (const { step, href } of Object.values(CRM_LEFT)) {
    expect(places).toContain(href.split("#")[1]);
    const [, n, part] = /^Step (\d+)\.?(\w)$/.exec(step)!, text = guide.slice(guide.indexOf(`### Step ${n}:`)).split("\n### ")[0];
    expect(text, step).toMatch(/\d/.test(part) ? new RegExp(`^${part}\\. \\*\\*`, "m") : new RegExp(`^\\*\\*${n}${part}\\. `, "m"));
  }
});
