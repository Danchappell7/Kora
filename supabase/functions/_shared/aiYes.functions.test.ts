// @vitest-environment node
/* The function `ai-assist` end to end, under a stubbed Deno, with a pretend database and a pretend Claude: from the phone app it asks nothing of
   the AI without that person's yes (0064), and the website's requests are as they were. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NO_YES, withoutYes } from "./aiYes.ts";

// deno-lint-ignore no-explicit-any
type Any = any;
const ENV: Record<string, string> = { SUPABASE_URL: "https://project.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "service", SUPABASE_ANON_KEY: "anon", ANTHROPIC_API_KEY: "sk-test" };
let rows: { user_id: string; what: string; version: string }[], there: boolean, read: string[], asked: Any[], counted: number;
const database = (key: string) => ({
  auth: { getUser: async () => ({ data: { user: { id: "ada" } } }) },
  rpc: async (what: string) => { if (what !== "door_stop") counted++; return { data: null, error: { code: "PGRST202", message: "x" } }; },
  from: (table: string) => {
    const is: [string, unknown][] = [], q: Any = { select: () => q, eq: (c: string, v: unknown) => { is.push([c, v]); return q; }, maybeSingle: async () => ({ data: table === "profiles" ? { approved: true, suspended: false } : null, error: null }),
      limit: async () => { read.push(`${table} as ${key}`); return there ? { data: rows.filter((r: Any) => is.every(([c, v]) => r[c] === v)), error: null } : { data: null, error: { code: "PGRST205" } }; } };
    return q;
  },
});
vi.mock("https://esm.sh/@supabase/supabase-js@2", () => ({ createClient: (_url: string, key: string) => database(key) }));
let handler: (r: Request) => Promise<Response>;
beforeAll(async () => {
  for (const k of ["log", "warn", "error"] as const) vi.spyOn(console, k).mockImplementation(() => {});
  vi.stubGlobal("Deno", { env: { get: (k: string) => ENV[k] }, serve: (h: typeof handler) => { handler = h; } });
  vi.stubGlobal("fetch", async (_u: string, i: RequestInit) => { asked.push(JSON.parse(String(i.body))); return Response.json({ content: [{ type: "text", text: `{"answer":"Two things are overdue."}` }] }); });
  await import("../ai-assist/index.ts");
});
beforeEach(() => { rows = []; there = true; read = []; asked = []; counted = 0; });
afterAll(() => { vi.unstubAllGlobals(); });
const ask = async (more: object = {}) => { const r = await handler(new Request("https://project.supabase.co/functions/v1/ai-assist", { method: "POST", headers: { Authorization: "Bearer her.token" }, body: JSON.stringify({ mode: "ask", question: "What's late?", tasks: [], today: "2027-01-04", ...more }) })); return { status: r.status, body: await r.json() }; };

describe("ai-assist", () => {
  it("from the phone app: nothing is sent or counted without a yes, and it says how to give one", async () => {
    expect(await ask({ from: "phone" })).toEqual({ status: 403, body: { error: "ai_consent", detail: NO_YES } });
    rows = [{ user_id: "ada", what: "terms", version: "2027-01-15" }, { user_id: "bo", what: "ai", version: "2026-12-31" }];
    expect((await ask({ from: "phone" })).status).toBe(403);
    there = false; expect((await ask({ from: "phone" })).status).toBe(403);                         // (before 0064)
    expect([asked, counted]).toEqual([[], 0]); expect(new Set(read)).toEqual(new Set(["user_agreements as anon"]));   // (read as her, not as the server)
  });
  it("with it, and on the website, it answers", async () => {
    rows = [{ user_id: "ada", what: "ai", version: "2026-12-31" }];
    expect(await ask({ from: "phone" })).toEqual({ status: 200, body: { answer: "Two things are overdue." } });
    rows = []; read = []; expect((await ask()).status).toBe(200); expect(read).toEqual([]);
    expect(asked).toHaveLength(2); expect(JSON.stringify(asked)).not.toContain("phone");
  });
});
describe("withoutYes", () => {
  it("a database that can't be reached is no yes", async () => { expect(await withoutYes("phone", { from: () => { throw new Error("no"); } }, "ada")).toBe(true); });
});
