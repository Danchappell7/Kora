// @vitest-environment node
/* What stays closed for somebody who came by themselves (0068): the three questions of door.ts, and `ai-assist` and
   `mail` end to end under a stubbed Deno. That a closed thing is never begun, that not knowing isn't a yes, and that
   without 0068 everything is as it was. (`calendar` and `invite-member` have theirs in their own files.) */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { closedFor, inviteApproves, inviteMailStop, NOT_NOW } from "./door.ts";

// deno-lint-ignore no-explicit-any
type Any = any;
const NOT_YET = "The AI opens once we’ve approved your account.";
let answer: () => Any, askedFor: Any[], outside: string[], kept: Any[];
const rpc = async (fn: string, args: Any) => { askedFor.push([fn, args]); return answer(); };
const none = { data: null, error: { code: "PGRST202", message: "Could not find the function" } };

vi.mock("https://esm.sh/@supabase/supabase-js@2", () => ({ createClient: () => ({
  rpc,
  auth: { getUser: async () => ({ data: { user: { id: "ada" } }, error: null }) },
  from: (table: string) => {
    const q: Any = new Proxy({}, { get: (_, k) => {
      if (k === "then") return (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: null }).then(ok);
      if (k === "maybeSingle") return async () => ({ data: table === "profiles" ? { approved: true, suspended: false } : null, error: null });
      return (p: Any) => { if (k === "insert") kept.push([table, p]); return q; };
    } });
    return q;
  },
}) }));

const handlers: Record<string, (r: Request) => Promise<Response>> = {};
beforeAll(async () => {
  const env: Record<string, string> = { SUPABASE_URL: "https://project.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "service", SUPABASE_ANON_KEY: "anon", ANTHROPIC_API_KEY: "sk-test", GOOGLE_CLIENT_ID: "gid", GOOGLE_CLIENT_SECRET: "gs", APP_URL: "https://www.kanbo.example" };
  let last: (r: Request) => Promise<Response>;
  vi.stubGlobal("Deno", { env: { get: (k: string) => env[k] }, serve: (h: typeof last) => { last = h; } });
  vi.stubGlobal("fetch", async (u: string) => { outside.push(new URL(u).host); return Response.json({ content: [{ type: "text", text: '{"answer":"Hello."}' }], stop_reason: "end_turn" }); });
  for (const k of ["log", "warn", "error"] as const) vi.spyOn(console, k).mockImplementation(() => {});
  await import("../ai-assist/index.ts"); handlers.ai = last!;
  await import("../mail/index.ts"); handlers.mail = last!;
});
afterAll(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
beforeEach(() => { answer = () => none; askedFor = []; outside = []; kept = []; });
const call = async (name: string, body: object) => {
  const r = await handlers[name](new Request(`https://project.supabase.co/functions/v1/${name}`, { method: "POST", headers: { Authorization: "Bearer jwt" }, body: JSON.stringify(body) }));
  return { status: r.status, body: await r.json() };
};

describe("the questions", () => {
  const db = { rpc };
  it("the database's sentence is passed on; without 0068 nobody is held to anything", async () => {
    expect([await closedFor(db, "ada", "ai"), await inviteMailStop(db, "ada", "m"), await inviteApproves(db, "m")]).toEqual([null, null, true]);
    answer = () => ({ data: NOT_YET, error: null });
    expect([await closedFor(db, "ada", "ai"), await inviteMailStop(db, "ada", "m")]).toEqual([NOT_YET, NOT_YET]);
    expect(askedFor.slice(-2)).toEqual([["door_stop", { p_user: "ada", p_what: "ai" }], ["door_invite_mail", { p_user: "ada", p_member: "m" }]]);
    answer = () => ({ data: false, error: null });
    expect(await inviteApproves(db, "m")).toBe(false);
  });

  it("asks twice, and then not knowing is a no", async () => {
    for (const broken of [() => ({ data: null, error: { code: "57014" } }), () => { throw new TypeError("fetch failed"); }]) {
      answer = broken; askedFor = [];
      expect(await closedFor(db, "ada", "apps")).toBe(NOT_NOW);
      expect(askedFor).toHaveLength(2);
      expect([await inviteMailStop(db, "ada", "m"), await inviteApproves(db, "m")]).toEqual([NOT_NOW, false]);
    }
    let n = 0;
    answer = () => (n++ ? { data: null, error: null } : { data: null, error: { code: "57014" } });
    expect(await closedFor(db, "ada", "ai")).toBeNull();
  });
});

describe("the AI", () => {
  const ask = () => call("ai", { mode: "ask", question: "What's on today?", tasks: [] });
  it("is never asked for somebody it's closed to, who gets the sentence", async () => {
    answer = () => ({ data: NOT_YET, error: null });
    expect(await ask()).toEqual({ status: 403, body: { error: "not_allowed", detail: NOT_YET } });
    expect(outside).toEqual([]);
  });
  it("answers everybody else, and everybody before 0068", async () => {
    expect((await ask()).status).toBe(200);
    answer = () => ({ data: null, error: null });
    expect((await ask()).status).toBe(200);
    expect(outside).toEqual(["api.anthropic.com", "api.anthropic.com"]);
  });
});

describe("Gmail", () => {
  it("Google's page isn't even begun for somebody it's closed to", async () => {
    answer = () => ({ data: NOT_YET, error: null });
    expect(await call("mail", { action: "connect" })).toEqual({ status: 403, body: { error: NOT_YET, reason: "not_yet" } });
    expect(kept).toEqual([]);
    answer = () => none;
    const r = await call("mail", { action: "connect" });
    expect(r.status).toBe(200); expect(r.body.url).toContain("accounts.google.com"); expect(kept).toHaveLength(1);
  });
});
