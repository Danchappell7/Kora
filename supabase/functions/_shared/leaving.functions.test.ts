// @vitest-environment node
/* The function `delete-account` and what's left for the morning run of `daily-reminders`, end to end under a stubbed
   Deno, with an in-memory database and a pretend Google (0067). That the page is told what's so, that a tick is
   honoured or nothing is deleted, that nothing done afterwards changes the answer, and that no token, address or
   file name reaches a log. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyStorage, finishNames, giveBackGoogle, googleGrants, type LeavingDb } from "./leaving.ts";

const ENV: Record<string, string> = { SUPABASE_URL: "https://project.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "service", SUPABASE_ANON_KEY: "anon", APP_URL: "https://www.kanbo.example/", RESEND_API_KEY: "re_x" };
type Row = Record<string, any>;
let DB: Record<string, Row[]>, missing: Set<string>, caller: Row | null, deleteFails: boolean, contentOk: boolean, storageSays: (paths: string[]) => Promise<{ error: { message: string } | null }>, photos: string[];
let files: { bucket: string; path: string }[], parts: number, given: number, steps: string[], removed: string[][], doneWith: Row[];

function table(name: string) {
  let op = "select", payload: Row = {}, keepFirst = false; const is: Array<(r: Row) => boolean> = [];
  const run = () => {
    if (missing.has(name)) return { data: null, error: { code: "PGRST205", message: "no table" } };
    const rows = (DB[name] ??= []), hits = rows.filter((r) => is.every((f) => f(r)));
    if (op === "upsert") { const had = rows.some((r) => r.user_id === payload.user_id); if (!had || !keepFirst) DB[name] = [...rows.filter((r) => r.user_id !== payload.user_id), payload]; steps.push(`${name} ${payload.content}`); return { data: null, error: null }; }
    if (op === "delete") { DB[name] = rows.filter((r) => !hits.includes(r)); steps.push(`${name} taken back`); return { data: null, error: null }; }
    return { data: hits, error: null };
  };
  const q: Row = {
    select: () => q, upsert: (p: Row, o?: Row) => { op = "upsert"; payload = p; keepFirst = !!o?.ignoreDuplicates; return q; }, delete: () => { op = "delete"; return q; }, eq: (c: string, v: unknown) => { is.push((r) => r[c] === v); return q; },
    ilike: (c: string, v: string) => { is.push((r) => String(r[c]).toLowerCase() === v.replace(/\\(.)/g, "$1").toLowerCase()); return q; },
    in: () => q, lte: () => q, lt: () => q, neq: () => q, is: () => q, not: () => q, order: () => q, range: () => q, limit: () => q, maybeSingle: async () => ({ data: (run().data as Row[] | null)?.[0] ?? null, error: null }),
    then: (ok: (v: unknown) => unknown, no?: (e: unknown) => unknown) => Promise.resolve().then(run).then(ok, no),
  };
  return q;
}
const rpc = async (fn: string, a: Row = {}) => {
  if (missing.has(fn)) return { data: null, error: { code: "PGRST202", message: "no function" } };
  if (fn === "leaving_content_ok") return { data: contentOk, error: null };
  if (fn === "leaving_names_next") return { data: --parts > 0, error: null };
  if (fn === "storage_cleanup_next") return { data: files.splice(0, a.p_limit), error: null };
  if (fn === "leaving_reports") { steps.push("old reports"); return { data: 0, error: null }; }
  if (fn === "book_forget") { steps.push("old bookings"); return { data: 0, error: null }; }
  if (fn === "storage_cleanup_done") { doneWith.push(a); return { data: given, error: null }; }
  return { data: null, error: null };
};
const client = () => ({
  from: table, rpc, storage: { from: (bucket: string) => ({ list: async () => ({ data: photos.map((name) => ({ name })), error: null }), remove: async (paths: string[]) => { if (bucket === "avatars") steps.push("photo"); removed.push([bucket, ...paths]); return await storageSays(paths); } }) },
  auth: { getUser: async () => ({ data: { user: caller }, error: null }), admin: { deleteUser: async (id: string) => {
    steps.push("deleted?"); if (deleteFails) return { error: { message: "Database error deleting user" } };
    for (const t of ["mail_accounts", "calendar_connections", "account_leaving"]) DB[t] = (DB[t] ?? []).filter((r) => r.user_id !== id);
    steps.push("gone"); return { error: null };
  } } },
});
vi.mock("https://esm.sh/@supabase/supabase-js@2", () => ({ createClient: () => client() }));

let asked: { url: string; token: string }[], googleSays: (token: string) => Response | Promise<Response>, later: Promise<unknown>[];
const handlers: Record<string, (r: Request) => Promise<Response>> = {}, logs: string[] = [], spies: { mockRestore(): void }[] = [];
const background = { waitUntil: (p: Promise<unknown>) => { later.push(p); } };
beforeAll(async () => {
  for (const k of ["log", "warn", "error"] as const) spies.push(vi.spyOn(console, k).mockImplementation((...a: unknown[]) => { logs.push(`${k}: ${a.map(String).join(" ")}`); }));
  let last: (r: Request) => Promise<Response>;
  vi.stubGlobal("Deno", { env: { get: (k: string) => ENV[k] }, serve: (h: typeof last) => { last = h; } });
  vi.stubGlobal("EdgeRuntime", background);
  vi.stubGlobal("fetch", async (url: string, i: RequestInit) => { const token = new URLSearchParams(String(i.body)).get("token")!; steps.push("google"); asked.push({ url, token }); return await googleSays(token); });
  await import("../delete-account/index.ts"); handlers.delete = last!;
  await import("../daily-reminders/index.ts"); handlers.daily = last!;
});
afterAll(() => { vi.unstubAllGlobals(); for (const s of spies) s.mockRestore(); });
beforeEach(() => {
  DB = {}; missing = new Set(); caller = ADA; deleteFails = false; contentOk = true; storageSays = async () => ({ error: null }); photos = [];
  files = []; parts = 1; given = 0; steps = []; removed = []; doneWith = []; asked = []; later = []; logs.length = 0; googleSays = () => new Response("{}");
});
const ADA = { id: "aaaaaaaa-0000-4000-8000-000000000001", email: "ada@people.example", identities: [] };
const URL_ = "https://project.supabase.co/functions/v1/delete-account";
const about = async () => { const r = await handlers.delete(new Request(`${URL_}?action=about`)); return { status: r.status, says: await r.json(), keep: r.headers.get("cache-control"), who: r.headers.get("access-control-allow-origin") }; };
const go = async (body?: unknown) => { const r = await handlers.delete(new Request(URL_, { method: "POST", ...(body === undefined ? {} : { body: JSON.stringify(body) }) })); return [r.status, await r.json()]; };
const google = (user_id: string, account_email: string, name: string) => ({ user_id, provider: "google", account_email, access_token: `a.${name}`, refresh_token: `r.${name}` });
const quiet = () => { for (const x of ["r.", "a.", "ada", "people.example", "plan.pdf"]) expect(logs.join("\n")).not.toContain(x); };

describe("what a deletion does here", () => {
  it("is said to anybody, and may be kept once 0067 is in", async () => {
    caller = null;
    expect(await about()).toEqual({ status: 200, says: { ok: true, names: true, content: true }, keep: "public, max-age=300", who: "*" });
    missing.add("account_leaving");
    expect(await about()).toEqual({ status: 200, says: { ok: true, names: false, content: false }, keep: "no-store", who: "*" });
  });
  it("asking never deletes anybody, signed in or not", async () => {
    for (const [method, q] of [["GET", "?action=about"], ["GET", ""], ["PUT", ""], ["OPTIONS", ""], ["HEAD", "?action=about"]]) await handlers.delete(new Request(`${URL_}${q}`, { method }));
    expect(steps).toEqual([]);
    expect((await handlers.delete(new Request(URL_, { method: "OPTIONS" }))).headers.get("access-control-allow-methods")).toContain("GET");
  });
});

describe("deleting", () => {
  it("only for somebody signed in", async () => { caller = null; expect(await go({ content: true })).toEqual([401, { error: "unauthorized" }]); expect(steps).toEqual([]); });

  it("a page that sends nothing: as before, with the names; the tick is written down just before", async () => {
    expect(await go()).toEqual([200, { ok: true }]); expect(steps).toEqual(["account_leaving false", "deleted?", "gone"]);
    for (const b of [{}, { content: false }, null]) { steps = []; expect(await go(b)).toEqual([200, { ok: true }]); expect(steps[0]).toBe("account_leaving false"); }
    steps = []; expect(await go({ content: true })).toEqual([200, { ok: true }]); expect(steps).toEqual(["account_leaving true", "deleted?", "gone"]);
  });

  it("one that says something nobody can read: nothing is deleted, as they may have asked for the comments to go", async () => {
    for (const b of [{ content: "true" }, { content: 1 }, { content: null }]) expect(await go(b)).toEqual([400, { error: "bad_request" }]);
    for (const body of ['{"content":tr', "x"]) expect((await handlers.delete(new Request(URL_, { method: "POST", body }))).status).toBe(400);
    expect((await handlers.delete(new Request(`${URL_}?action=about`, { method: "POST" }))).status).toBe(405);
    expect(steps).toEqual([]);
  });

  it("their photo goes once the account has, and stays when it does", async () => {
    photos = ["avatar-1.jpg", "workspace-logo.png"];
    deleteFails = true; contentOk = false; expect((await go({ content: true }))[1]).toEqual({ error: "content_failed" }); expect(removed).toEqual([]);
    deleteFails = false; steps = []; expect(await go({ content: true })).toEqual([200, { ok: true }]);
    expect(removed[0]).toEqual(["avatars", `${ADA.id}/avatar-1.jpg`]); expect(steps).toEqual(["account_leaving true", "deleted?", "gone", "photo"]);
  });

  it("at once on two devices: the one without the tick neither takes the other's away nor takes it back", async () => {
    DB.account_leaving = [{ user_id: ADA.id, content: true, asked_at: "a moment ago" }]; deleteFails = true;
    await go({ content: false }); expect(DB.account_leaving).toEqual([{ user_id: ADA.id, content: true, asked_at: "a moment ago" }]);
  });

  it("before 0067: with the tick nothing is deleted, without it all is as it was", async () => {
    missing = new Set(["account_leaving", "storage_cleanup_next", "leaving_names_next"]);
    expect(await go({ content: true })).toEqual([409, { error: "content_unavailable" }]); expect(steps).toEqual([]);
    expect(await go({ content: false })).toEqual([200, { ok: true }]); await Promise.all(later); expect(steps).toEqual(["deleted?", "gone"]); expect(removed).toEqual([]); expect(logs).toEqual([]);
  });

  it("when it fails the tick is taken back, and it says so when the comments and files were why", async () => {
    deleteFails = true; contentOk = false; DB.mail_accounts = [google(ADA.id, "ada@people.example", "ada")];
    expect(await go({ content: true })).toEqual([500, { error: "content_failed" }]); expect(steps).toEqual(["account_leaving true", "deleted?", "account_leaving taken back"]); expect(DB.account_leaving).toEqual([]);
    contentOk = true; expect(await go({ content: true })).toEqual([400, { error: "Database error deleting user" }]);
    contentOk = false; expect(await go()).toEqual([400, { error: "Database error deleting user" }]);
    expect([later, asked, removed]).toEqual([[], [], []]);
  });

  it("then Google's permission is given back: one call for each account, and only once theirs is gone", async () => {
    DB.mail_accounts = [google(ADA.id, "Ada@people.example", "mail"), google(ADA.id, "ada.work@northwind.example", "work"), google("tom", "tom@people.example", "tom"), { ...google(ADA.id, "ada@outlook.example", "ms"), provider: "microsoft" }];
    DB.calendar_connections = [google(ADA.id, "ada@people.example", "cal")];
    expect(await go()).toEqual([200, { ok: true }]); await Promise.all(later);
    expect(asked.map((a) => a.token).sort()).toEqual(["r.cal", "r.work"]); expect(new Set(asked.map((a) => a.url))).toEqual(new Set(["https://oauth2.googleapis.com/revoke"]));
    expect(steps.indexOf("google")).toBeGreaterThan(steps.indexOf("gone")); quiet();
  });

  it("not where a teammate's Kanbo uses that same Google account: it would end theirs too", async () => {
    DB.mail_accounts = [google(ADA.id, "hello_1@northwind.example", "shared"), google(ADA.id, "ada@people.example", "own")]; DB.calendar_connections = [google("tom", "Hello_1@northwind.example", "tom")];
    await go(); await Promise.all(later);
    expect(asked.map((a) => a.token)).toEqual(["r.own"]);
  });

  it("answers the same whatever Google and storage say, and doesn't wait for them", async () => {
    DB.mail_accounts = [google(ADA.id, "ada@people.example", "ada")]; files = [{ bucket: "task-files", path: "ada/1/plan.pdf" }];
    googleSays = () => new Promise(() => {}); expect(await go()).toEqual([200, { ok: true }]);
    for (const says of [() => new Response(null, { status: 500 }), () => { throw new TypeError("fetch failed for r.ada"); }]) {
      later = []; googleSays = says; DB.mail_accounts = [google(ADA.id, "ada@people.example", "ada")]; files = [{ bucket: "task-files", path: "ada/1/plan.pdf" }]; storageSays = async () => ({ error: { message: "plan.pdf?" } });
      expect(await go()).toEqual([200, { ok: true }]); await Promise.all(later);
    }
    expect(doneWith.at(-1)).toEqual({ p_bucket: "task-files", p_paths: ["ada/1/plan.pdf"], p_error: "storage said no" }); expect(logs.join()).toContain("Google: HTTP 500"); quiet();
  });

  it("where nothing runs after the answer, four seconds at the most", async () => {
    vi.stubGlobal("EdgeRuntime", undefined); vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      DB.mail_accounts = [google(ADA.id, "ada@people.example", "ada")]; googleSays = () => new Promise(() => {});
      let done = false; const r = go().then((x) => { done = true; return x; });
      await vi.waitFor(() => expect(asked).toHaveLength(1), { interval: 1 });
      await vi.advanceTimersByTimeAsync(3900); expect(done).toBe(false);
      await vi.advanceTimersByTimeAsync(200); expect(await r).toEqual([200, { ok: true }]);
    } finally { vi.useRealTimers(); vi.stubGlobal("EdgeRuntime", background); }
  });
});

describe("the parts", () => {
  const db = () => client() as unknown as LeavingDb, soon = () => Date.now() + 10_000;
  it("Google: a token that isn't good any more, and then the other one; one without an address by itself", async () => {
    DB.mail_accounts = [google(ADA.id, "ada@people.example", "ada"), { ...google(ADA.id, "", "x"), refresh_token: null }, { ...google(ADA.id, "", "y"), access_token: "" }];
    const got = await googleGrants(db(), ADA.id); expect(got).toEqual([{ address: "ada@people.example", tokens: ["r.ada", "a.ada"] }, { address: "", tokens: ["a.x"] }, { address: "", tokens: ["r.y"] }]);
    googleSays = (t) => new Response(null, { status: t === "r.ada" ? 400 : 200 }); DB.mail_accounts = [];
    await giveBackGoogle(db(), got); expect(asked.map((a) => a.token).sort()).toEqual(["a.ada", "a.x", "r.ada", "r.y"]);
  });
  it("files: by the hundred, up to as many as were asked for, and each bucket's own", async () => {
    files = Array.from({ length: 260 }, (_, i) => ({ bucket: i % 2 ? "crm-files" : "task-files", path: `f${i}` }));
    expect(await emptyStorage(db(), soon(), 250)).toEqual({ removed: 250, failed: 0 }); expect(files).toHaveLength(10);
    for (const [bucket, ...paths] of removed) expect(paths.every((p) => Number(p.slice(1)) % 2 === (bucket === "crm-files" ? 1 : 0))).toBe(true);
    expect(doneWith.every((d) => d.p_error === null)).toBe(true);
    files = [{ bucket: "task-files", path: "x" }]; expect(await emptyStorage(db(), Date.now() - 1)).toEqual({ removed: 0, failed: 0 }); expect(files).toHaveLength(1);
  });
  it("files: one that storage won't take is said to be tried again; ten times is an error, out loud", async () => {
    files = [{ bucket: "task-files", path: "ada/plan.pdf" }]; storageSays = async () => { throw new TypeError("no"); }; given = 3;
    expect(await emptyStorage(db(), soon())).toEqual({ removed: 0, failed: 1 }); expect(doneWith[0].p_error).toBe("TypeError");
    expect(logs.find((l) => l.startsWith("error:"))).toContain("3 stored files couldn't be removed in ten tries"); quiet();
  });
  it("files: one that storage won't take doesn't keep the other ninety-nine", async () => {
    files = Array.from({ length: 100 }, (_, i) => ({ bucket: "task-files", path: `f${i}` })); storageSays = async (paths) => ({ error: paths.includes("f7") ? { message: "no" } : null });
    expect(await emptyStorage(db(), soon())).toEqual({ removed: 99, failed: 1 });
    expect(doneWith.map((d) => [d.p_paths.length, d.p_error])).toEqual([[1, "storage said no"], [99, null]]); expect(doneWith[0].p_paths).toEqual(["f7"]);
  });
  it("names: until there's nothing left, or no time", async () => {
    parts = 4; await finishNames(db(), soon()); expect(parts).toBe(0);
    parts = 4; await finishNames(db(), Date.now() - 1); expect(parts).toBe(4);
  });
  it("in the morning, after the reminders; without 0067 they answer as they always did", async () => {
    const morning = async () => (await handlers.daily(new Request("https://project.supabase.co/functions/v1/daily-reminders", { method: "POST", headers: { Authorization: "Bearer service" }, body: "{}" }))).json();
    files = [{ bucket: "task-files", path: "x" }]; parts = 2;
    expect(await morning()).toEqual({ sent: 0, note: "nothing due" }); expect(removed).toEqual([["task-files", "x"]]); expect(parts).toBe(0); expect(steps).toEqual(expect.arrayContaining(["old reports", "old bookings"]));
    storageSays = async () => { throw new Error("x"); }; files = [{ bucket: "task-files", path: "x" }]; expect(await morning()).toEqual({ sent: 0, note: "nothing due" });
    missing = new Set(["storage_cleanup_next", "leaving_names_next", "leaving_reports", "book_forget"]); logs.length = 0; expect(await morning()).toEqual({ sent: 0, note: "nothing due" }); expect(logs.join()).not.toMatch(/leaving|book/);
  });
});
