// @vitest-environment node
/* The functions `apple`, `delete-account`, `invite-member` and the morning run of `daily-reminders` end to end, under a stubbed Deno, with an in-memory
   database and a pretend Apple and Resend. That a sign-in never waits for what we keep about it, goes only to our own
   two addresses, and that no code, token, name or address reaches a log; that an account is deleted whatever Apple
   says; and that an invitation goes out as it always did when 0066 isn't there. */
import { generateKeyPairSync } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { APP_IDS } from "./appIds.ts";
import { forgetPhonePush } from "./phonepush.ts";

const pem = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const ENV: Record<string, string | undefined> = {};
const BASE = { SUPABASE_URL: "https://project.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "service", SUPABASE_ANON_KEY: "anon", APP_URL: "https://www.kanbo.example/", APPLE_SIGNIN_KEY: `KEYID67890.${Buffer.from(pem).toString("base64")}`,
  RESEND_API_KEY: "re_x", REMINDER_FROM: "Kanbo <no-reply@kanbo.example>" };
type Row = Record<string, any>;
let DB: Record<string, Row[]>, missing: Set<string>, caller: Row | null, deleteFails = false, account: Row | null, role = "owner", orphans: Row[] = [], door: Record<string, Row> = {};

function table(name: string) {
  let op = "select", payload: Row = {}, opts: Row = {}; const is: Array<(r: Row) => boolean> = [];
  const run = () => {
    if (missing.has(name)) return { data: null, error: { code: "PGRST205", message: `Could not find the table 'public.${name}' in the schema cache` } };
    const rows = (DB[name] ??= []), hits = rows.filter((r) => is.every((f) => f(r)));
    if (op === "upsert") {
      const on = String(opts.onConflict).split(","), had = rows.find((r) => on.every((c) => r[c] === payload[c]));
      if (had && opts.ignoreDuplicates) return { data: [], error: null };
      if (had) Object.assign(had, payload); else rows.push({ ...payload });
      return { data: [payload], error: null };
    }
    if (op === "insert") { rows.push({ ...payload }); return { data: [payload], error: null }; }
    if (op === "update") hits.forEach((r) => Object.assign(r, payload));
    if (op === "delete") { DB[name] = rows.filter((r) => !hits.includes(r)); return { data: null, error: null }; }
    return { data: hits.map((r) => ({ ...r })), error: null };
  };
  const one = async () => { const r = run(); return { data: (r.data as Row[] | null)?.[0] ?? null, error: r.error }; };
  const q: Row = {
    select: () => q, insert: (p: Row) => { op = "insert"; payload = p; return q; }, upsert: (p: Row, o: Row) => { op = "upsert"; payload = p; opts = o; return q; },
    update: (p: Row) => { op = "update"; payload = p; return q; }, delete: () => { op = "delete"; return q; },
    eq: (c: string, v: unknown) => { is.push((r) => r[c] === v); return q; }, ilike: (c: string, v: string) => { is.push((r) => String(r[c]).toLowerCase() === v.toLowerCase()); return q; },
    in: (c: string, v: unknown[]) => { is.push((r) => v.includes(r[c])); return q; }, like: () => q, lt: () => { is.push(() => false); return q; }, is: () => q, limit: () => q, lte: () => q, neq: () => q, not: () => q, order: () => q, range: () => q, maybeSingle: one, single: one,
    then: (ok: (v: unknown) => unknown, no?: (e: unknown) => unknown) => Promise.resolve().then(run).then(ok, no),
  };
  return q;
}
vi.mock("https://esm.sh/@supabase/supabase-js@2", () => ({ createClient: () => ({
  from: table, rpc: async (fn: string) => (/^(storage_cleanup|leaving_)/.test(fn) ? { data: null, error: null } : fn.startsWith("door_") ? door[fn] ?? { data: null, error: { code: "PGRST202" } } : fn !== "apple_orphans" ? { data: role, error: null } : missing.has(fn) ? { data: null, error: { code: "PGRST202", message: "Could not find the function" } } : { data: orphans, error: null }), storage: { from: () => ({ list: async () => ({ data: [], error: null }) }) },
  auth: {
    getUser: async () => ({ data: { user: caller }, error: null }),
    admin: {
      deleteUser: async () => (deleteFails ? { error: { message: "no" } } : { error: null }), getUserById: async () => ({ data: { user: account }, error: null }),
      generateLink: async ({ type }: { type: string }) => ({ data: { properties: { hashed_token: `hash-${type}` } }, error: null }),
    },
  },
}) }));

const idToken = (c: Row) => `e30.${Buffer.from(JSON.stringify({ iss: "https://appleid.apple.com", sub: "001.ada", ...c })).toString("base64url")}.c2ln`;
let asked: { url: string; form: Row; json: Row }[], appleSays: (path: string, form: Row) => Response | Promise<Response>, later: Promise<unknown>[] | null;
const handlers: Record<string, (r: Request) => Promise<Response>> = {};
const logs: string[] = [], real = { fetch: globalThis.fetch, team: APP_IDS.team };
beforeAll(async () => {
  const log = (...a: unknown[]) => { logs.push(a.map((x) => (x instanceof Error ? `${x.message} ${x.stack}` : typeof x === "string" ? x : JSON.stringify(x))).join(" ")); };
  for (const k of ["log", "warn", "error"] as const) vi.spyOn(console, k).mockImplementation(log);
  Object.assign(ENV, BASE); APP_IDS.team = "ABCDE12345";
  let last: (r: Request) => Promise<Response>;
  vi.stubGlobal("Deno", { env: { get: (k: string) => ENV[k] }, serve: (h: typeof last) => { last = h; } });
  vi.stubGlobal("EdgeRuntime", { waitUntil: (p: Promise<unknown>) => { later?.push(p); } });
  vi.stubGlobal("fetch", async (u: string, i: RequestInit) => {
    const body = String(i.body), at = new URL(u), a = { url: u, form: body.startsWith("{") ? {} : Object.fromEntries(new URLSearchParams(body)), json: body.startsWith("{") ? JSON.parse(body) : {} };
    asked.push(a);
    return at.host === "appleid.apple.com" ? appleSays(at.pathname, a.form) : Response.json({ id: "e1" });
  });
  await import("../apple/index.ts"); handlers.apple = last!;
  await import("../delete-account/index.ts"); handlers.delete = last!;
  await import("../invite-member/index.ts"); handlers.invite = last!;
  await import("../daily-reminders/index.ts"); handlers.daily = last!;
});
afterAll(() => { APP_IDS.team = real.team; vi.unstubAllGlobals(); vi.restoreAllMocks(); });
beforeEach(() => {
  Object.assign(ENV, BASE); forgetPhonePush(); DB = {}; missing = new Set(); caller = null; account = null; deleteFails = false; role = "owner"; asked = []; later = []; logs.length = 0;
  appleSays = (path, form) => (path === "/auth/token" ? Response.json({ id_token: idToken({ aud: form.client_id }), refresh_token: "r.secret" }) : new Response(null));
});
const ADA = { id: "aaaaaaaa-0000-4000-8000-000000000001", email: "ada@people.example", identities: [{ provider: "apple", identity_data: { sub: "001.ada" } }] };

describe("apple", () => {
  const WEB = `web.${"s".repeat(43)}`, APP = `app.${"t".repeat(43)}`, TOKEN = idToken({ aud: "uk.co.kanbo.web", email: "ada@people.example" });
  const post = (form: Record<string, string>, headers: Record<string, string> = {}) => handlers.apple(new Request("https://project.supabase.co/functions/v1/apple/callback", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", "x-real-ip": "203.0.113.9", ...headers }, body: new URLSearchParams(form) }));
  const where = (r: Response) => { const [to, hash] = r.headers.get("location")!.split("#"); return { to, got: Object.fromEntries(new URLSearchParams(hash)) }; };
  const code = (body: unknown) => handlers.apple(new Request("https://project.supabase.co/functions/v1/apple", { method: "POST", body: JSON.stringify(body) }));
  const quiet = () => { for (const x of ["c.secret", "r.secret", "Ada", "ada@", "001.ada", TOKEN]) expect(logs.join("\n")).not.toContain(x); };

  it("says whether it's ready, to anybody", async () => {
    const ping = async () => (await handlers.apple(new Request("https://project.supabase.co/functions/v1/apple?action=ping"))).json();
    expect(await ping()).toEqual({ ok: true, ready: true });
    ENV.APPLE_SIGNIN_KEY = undefined; expect(await ping()).toEqual({ ok: true, ready: false });
    ENV.APPLE_SIGNIN_KEY = BASE.APPLE_SIGNIN_KEY; APP_IDS.team = ""; expect(await ping()).toEqual({ ok: true, ready: false }); APP_IDS.team = "ABCDE12345";
  });

  it("asks Apple whether it takes the key, for whoever sets it up; without one it asks nothing", async () => {
    const check = async () => (await handlers.apple(new Request("https://project.supabase.co/functions/v1/apple?action=check"))).json();
    appleSays = (_p, form) => Response.json({ error: form.client_id === "uk.co.kanbo.web" ? "invalid_grant" : "invalid_client" }, { status: 400 });
    expect(await check()).toEqual({ ok: true, ready: true, website: "right", app: "wrong" });
    expect(asked).toHaveLength(2);
    ENV.APPLE_SIGNIN_KEY = undefined; expect(await check()).toEqual({ ok: true, ready: false });
    expect(asked).toHaveLength(2);
  });

  it("sends people on to the website or the app, with their name the first time, and keeps what Apple gave for the code", async () => {
    const user = JSON.stringify({ name: { firstName: "Ada", lastName: "Li & Co #1" }, email: "ada@people.example" });
    const r = await post({ state: WEB, code: "c.secret1", id_token: TOKEN, user });
    expect(r.status).toBe(303); expect(r.headers.get("cache-control")).toBe("no-store");
    expect(where(r)).toEqual({ to: "https://www.kanbo.example/", got: { apple: "1", state: WEB, id_token: TOKEN, name: "Ada Li & Co #1" } });
    expect(where(await post({ state: APP, code: "c.secret1", id_token: TOKEN }))).toEqual({ to: "uk.co.kanbo.app://open", got: { apple: "1", state: APP, id_token: TOKEN } });
    await Promise.all(later!);
    expect(asked[0].form).toMatchObject({ client_id: "uk.co.kanbo.web", code: "c.secret1", redirect_uri: "https://project.supabase.co/functions/v1/apple/callback" });
    expect(DB.apple_grants).toHaveLength(1);
    expect(DB.apple_grants[0]).toMatchObject({ sub: "001.ada", client_id: "uk.co.kanbo.web", refresh_token: "r.secret" });
    quiet();
  });

  it("doesn't wait for Apple, and goes on when nothing can be kept", async () => {
    let answer!: (r: Response) => void;
    appleSays = () => new Promise((ok) => { answer = ok; });
    expect(where(await post({ state: WEB, code: "c.secret1", id_token: TOKEN })).got.id_token).toBe(TOKEN);     // (Apple hasn't said anything yet)
    await vi.waitFor(() => expect(answer).toBeTruthy()); answer(Response.json({ error: "invalid_grant" }, { status: 400 })); await Promise.all(later!);
    appleSays = (_p, form) => Response.json({ id_token: idToken({ aud: form.client_id }), refresh_token: "r.secret" });
    missing = new Set(["apple_grants", "rate_limits"]);
    expect(where(await post({ state: WEB, code: "c.secret1", id_token: TOKEN })).got.id_token).toBe(TOKEN);
    await Promise.all(later!);
    ENV.APPLE_SIGNIN_KEY = undefined;
    expect(where(await post({ state: WEB, code: "c.secret1", id_token: TOKEN })).got.id_token).toBe(TOKEN);
    quiet();
  });

  it("where nothing runs after the answer, it's kept before it", async () => {
    vi.stubGlobal("EdgeRuntime", undefined);
    await post({ state: WEB, code: "c.secret1", id_token: TOKEN });
    expect(DB.apple_grants).toHaveLength(1);
    vi.stubGlobal("EdgeRuntime", { waitUntil: (p: Promise<unknown>) => { later?.push(p); } });
  });

  it("cancelled is cancelled; anything else that's wrong is “failed”, and never what was sent", async () => {
    expect(where(await post({ state: WEB, error: "user_cancelled_authorize" })).got).toEqual({ apple: "1", state: WEB, error: "cancelled" });
    for (const f of [{ error: "<script>" }, {}, { id_token: "not a token" }, { id_token: `a.${"b".repeat(5000)}.c` }] as Row[]) expect(where(await post({ state: WEB, code: "c.secret1", ...f })).got).toEqual({ apple: "1", state: WEB, error: "failed" });
    expect(asked).toEqual([]);
    const long = where(await post({ state: WEB, id_token: TOKEN, user: JSON.stringify({ name: { firstName: "A".repeat(200), lastName: 7 } }) })).got.name;
    expect(long).toHaveLength(80);
    const cut = await post({ state: WEB, id_token: TOKEN, user: JSON.stringify({ name: { firstName: "A".repeat(78) + "\u{1F600}", lastName: "Li" } }) });
    expect([cut.status, where(cut).got.name]).toEqual([303, "A".repeat(78) + "…"]);     // (half an emoji would have stopped them on the way back)
    expect(where(await post({ state: WEB, id_token: TOKEN, user: "{nonsense" })).got).not.toHaveProperty("name");
  });

  it("a state that isn't ours gets a plain 400 that repeats nothing; so does a page that's asked for, or too much", async () => {
    for (const state of ["", "web.short", `x${WEB}`, `${WEB}x`, `ftp.${"s".repeat(43)}`, `web.${"s".repeat(42)}<`, `${WEB}\n`]) {
      const r = await post({ state, code: "c.secret1", id_token: TOKEN });
      expect([r.status, await r.text(), r.headers.get("location")]).toEqual([400, "Bad request", null]);
    }
    expect((await handlers.apple(new Request(`https://project.supabase.co/functions/v1/apple/callback?state=${WEB}`))).status).toBe(400);
    expect((await post({ state: WEB, id_token: TOKEN, user: "x".repeat(20_000) })).status).toBe(400);
    expect(asked).toEqual([]);
  });

  it("asks Apple for no more than sixty codes in ten minutes from one place; people still get in", async () => {
    for (let i = 0; i < 61; i++) expect(where(await post({ state: WEB, code: `c.secret${i}`, id_token: TOKEN })).got.id_token).toBe(TOKEN);
    await Promise.all(later!);
    expect(asked.filter((a) => a.url.endsWith("/auth/token")).length).toBeLessThanOrEqual(60);
    for (let i = 0; i < 3; i++) { await post({ state: WEB, code: "c.secretX", id_token: TOKEN }); await Promise.all(later!); }
    expect(asked.some((a) => a.form.code === "c.secretX")).toBe(false);
  });

  it("the iPhone's code: signed in only, for the app's id, and kept only when it's their own sign-in", async () => {
    expect((await code({ action: "code", code: "c.secret1" })).status).toBe(401);
    caller = ADA;
    expect(await (await code({ action: "code", code: "c.secret1" })).json()).toEqual({ ok: true });
    expect(asked[0].form).toMatchObject({ client_id: "uk.co.kanbo.app", code: "c.secret1" }); expect(asked[0].form).not.toHaveProperty("redirect_uri");
    expect(DB.apple_grants).toHaveLength(1); expect(DB.apple_grants[0]).toMatchObject({ sub: "001.ada", client_id: "uk.co.kanbo.app" });
    DB.apple_grants = [];
    caller = { ...ADA, identities: [{ provider: "apple", identity_data: { sub: "001.tom" } }, { provider: "google", identity_data: { sub: "001.ada" } }] };
    expect((await code({ action: "code", code: "c.secret1" })).status).toBe(403);
    expect(DB.apple_grants).toEqual([]);
    caller = ADA;
    for (const b of [{ action: "code" }, { action: "code", code: "x y" }, { action: "other" }, null]) expect((await code(b)).status).toBe(400);
    missing.add("apple_grants"); expect((await code({ action: "code", code: "c.secret1" })).status).toBe(503);
    appleSays = () => Response.json({ error: "invalid_grant" }, { status: 400 }); expect((await code({ action: "code", code: "c.secret1" })).status).toBe(502);
    for (let i = 0; i < 20; i++) await code({ action: "code", code: "c.secret1" });
    expect((await code({ action: "code", code: "c.secret1" })).status).toBe(429);
    quiet();
  });
});

describe("delete-account", () => {
  const ask = () => handlers.delete(new Request("https://project.supabase.co/functions/v1/delete-account", { method: "POST" }));
  /** …and what it does once it has answered */
  const go = async () => { const r = await ask(); await Promise.all(later!); return r; };
  const grants = () => [{ sub: "001.ada", client_id: "uk.co.kanbo.web", refresh_token: "r.secret" }, { sub: "001.tom", client_id: "uk.co.kanbo.web", refresh_token: "r.tom" }];
  it("ends their sign-in at Apple once the account is gone, and forgets it", async () => {
    caller = ADA; DB.apple_grants = grants();
    expect(await (await go()).json()).toEqual({ ok: true });
    expect(asked.map((a) => [a.url, a.form.token])).toEqual([["https://appleid.apple.com/auth/revoke", "r.secret"]]);
    expect(DB.apple_grants.map((g) => g.sub)).toEqual(["001.tom"]);
  });
  it("not while the account is still there", async () => {
    caller = ADA; DB.apple_grants = grants(); deleteFails = true;
    expect((await go()).status).toBe(400); expect(asked).toEqual([]); expect(DB.apple_grants).toHaveLength(2);
  });
  it("answers the same whatever Apple says, or when 0066 or the key isn't there, and asks nothing for anybody else", async () => {
    caller = ADA; DB.apple_grants = grants(); appleSays = () => new Response(null, { status: 500 });
    expect(await (await go()).json()).toEqual({ ok: true }); expect(DB.apple_grants).toHaveLength(2);
    missing.add("apple_grants"); expect(await (await go()).json()).toEqual({ ok: true });
    ENV.APPLE_SIGNIN_KEY = undefined; expect(await (await go()).json()).toEqual({ ok: true });
    asked = []; missing.clear(); ENV.APPLE_SIGNIN_KEY = BASE.APPLE_SIGNIN_KEY;
    caller = { ...ADA, identities: [{ provider: "google", identity_data: { sub: "001.ada" } }] }; expect(await (await go()).json()).toEqual({ ok: true }); expect(asked).toEqual([]);
  });
  it("doesn't wait for Apple; where nothing runs after the answer, four seconds at the most", async () => {
    caller = ADA; DB.apple_grants = grants(); appleSays = () => new Promise(() => {});
    expect(await (await ask()).json()).toEqual({ ok: true }); await vi.waitFor(() => expect(asked).toHaveLength(1)); asked = [];
    vi.stubGlobal("EdgeRuntime", undefined); vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      let done = false; const r = ask().then((x) => { done = true; return x; });
      await vi.waitFor(() => expect(asked).toHaveLength(1), { interval: 1 });
      await vi.advanceTimersByTimeAsync(3900); expect(done).toBe(false);
      await vi.advanceTimersByTimeAsync(200); expect(await (await r).json()).toEqual({ ok: true });
    } finally { vi.useRealTimers(); vi.stubGlobal("EdgeRuntime", { waitUntil: (p: Promise<unknown>) => { later?.push(p); } }); }
  });
});

describe("daily-reminders", () => {
  const go = async (mode: string) => (await handlers.daily(new Request("https://project.supabase.co/functions/v1/daily-reminders", { method: "POST", headers: { Authorization: "Bearer service" }, body: JSON.stringify({ mode }) }))).json();
  it("in the morning it ends the Apple sign-ins that were left; without 0066 it answers as it always did", async () => {
    DB.apple_grants = [{ sub: "001.gone", client_id: "uk.co.kanbo.web", refresh_token: "r.gone" }, { sub: "001.ada", client_id: "uk.co.kanbo.web", refresh_token: "r.secret" }]; orphans = [DB.apple_grants[0]];
    expect(await go("due")).toEqual({ sent: 0, note: "nothing due" });
    expect(asked.map((a) => a.form.token)).toEqual(["r.gone"]); expect(DB.apple_grants.map((g) => g.sub)).toEqual(["001.ada"]);
    asked = []; missing = new Set(["apple_grants", "apple_orphans"]); logs.length = 0;
    expect(await go("due")).toEqual({ sent: 0, note: "nothing due" }); expect(asked).toEqual([]); expect(logs.join()).not.toMatch(/apple/i);
  });
});

describe("invite-member", () => {
  const M = "bbbbbbbb-0000-4000-8000-000000000002";
  const go = () => handlers.invite(new Request("https://project.supabase.co/functions/v1/invite-member", { method: "POST", body: JSON.stringify({ memberId: M }) }));
  const mail = () => asked.filter((a) => a.url.includes("resend.com")).at(-1)!.json;
  const hex = async (t: string) => Buffer.from(await crypto.subtle.digest("SHA-256", Buffer.from(t))).toString("hex");
  beforeEach(() => {
    caller = { id: ADA.id, email: "olive@people.example" };
    DB.workspace_members = [{ id: M, workspace_id: "w1", email: "ana@acme.example", name: "Ana", role: "member", status: "invited" }];
    DB.workspaces = [{ id: "w1", name: "Northwind Studio" }]; DB.profiles = [{ id: ADA.id, first_name: "Olive", last_name: "" }];
  });
  const hasAccount = (signedIn: boolean) => { DB.profiles.push({ id: "ana", email: "ana@acme.example", approved: true, suspended: false }); account = { id: "ana", last_sign_in_at: signedIn ? "2026-10-01" : null }; };
  const words = (m: Row) => ({ ...m, html: m.html.replace(/claim=[\w-]+/g, "claim=…"), text: m.text.replace(/claim=[\w-]+/g, "claim=…") });

  it("somebody new, or who never signed in: the set-up link carries the secret, and only its digest is kept", async () => {
    for (const type of ["invite", "recovery"]) {
      if (type === "recovery") hasAccount(false);
      DB.rate_limits = [];
      expect(await (await go()).json()).toEqual({ ok: true, sent: true });
      const t = new RegExp(`https://www\\.kanbo\\.example/\\?token_hash=hash-${type}&type=${type}&claim=([\\w-]{43})(?![\\w-])`).exec(mail().text)![1];
      expect(mail().html).toContain(`&amp;claim=${t}"`); expect(mail().text).not.toContain("another Kanbo account");
      expect(DB.invite_claims).toHaveLength(1); expect(DB.invite_claims[0]).toMatchObject({ member_id: M, token_hash: await hex(t), used_at: null });
      expect(JSON.stringify([DB, logs])).not.toContain(t);
    }
  });

  it("somebody with an account can use another one; sending again makes a new secret in place of the old one", async () => {
    hasAccount(true);
    await go(); const first = mail(), one = /\/\?claim=([\w-]{43})/.exec(first.text)![1];
    expect(first.text).toContain("just sign in as ana@acme.example"); expect(first.text).toContain("Would you rather join with another Kanbo account? Open this link while you're signed in there.");
    Object.assign(DB.invite_claims[0], { used_at: "2026-10-01", used_by: "x" }); DB.rate_limits = [];
    await go(); const two = /\/\?claim=([\w-]{43})/.exec(mail().text)![1];
    expect(two).not.toBe(one); expect(DB.invite_claims).toHaveLength(1); expect(DB.invite_claims[0]).toMatchObject({ token_hash: await hex(two), used_at: null, used_by: null });
    expect(Date.parse(DB.invite_claims[0].expires_at) - Date.now()).toBeGreaterThan(6.9 * 86400_000);
    expect(words(mail())).toEqual(words(first));
  });

  it("without 0066 the email is today's, to the letter: only the secret and its sentence aren't there", async () => {
    for (const signedIn of [null, true]) {
      if (signedIn) hasAccount(true);
      DB.rate_limits = []; missing.clear(); await go(); const now = words(mail());
      DB.rate_limits = []; missing.add("invite_claims");
      expect(await (await go()).json()).toEqual({ ok: true, sent: true });
      const before = mail(), strip = (s: string) => s.replace(/(&amp;|&)claim=…/g, "").replace(/\/\?claim=…/g, "").replace(/ Would you rather join.*?signed in there\./s, "");
      expect(before.text).not.toContain("claim"); expect(before.html).not.toContain("another Kanbo account");
      expect(before).toEqual({ ...now, html: strip(now.html), text: strip(now.text) });
      expect(before.text).toContain(signedIn ? "Open Kanbo: https://www.kanbo.example\n" : "https://www.kanbo.example/?token_hash=hash-invite&type=invite\n");
    }
  });

  it("only for whoever may invite, and only while it's an invitation", async () => {
    role = "member"; expect((await go()).status).toBe(403);
    role = "admin"; DB.workspace_members[0].status = "active"; expect((await go()).status).toBe(409);
    expect(DB.invite_claims).toBeUndefined(); expect(asked).toEqual([]);
  });

  describe("with 0068", () => {
    const yes = { data: null, error: null }, requests = () => (DB.access_requests ?? []).map((r) => r.status);
    beforeEach(() => { door = { door_invite_mail: yes, door_invite_known: { data: true, error: null } }; });
    afterEach(() => { door = {}; });

    it("an invitation the database won't have emailed isn't: its own sentence comes back, and it can be tried again", async () => {
      door.door_invite_mail = { data: "You can send ten of these a day.", error: null };
      for (let i = 0; i < 2; i++) {
        const r = await go();
        expect([r.status, await r.json()]).toEqual([429, { ok: false, sent: false, reason: "inviter_limit", error: "You can send ten of these a day." }]);
      }
      door.door_invite_mail = { data: null, error: { code: "57014" } };
      expect((await go()).status).toBe(429);
      expect([asked, requests(), DB.invite_claims]).toEqual([[], [], undefined]);
      door.door_invite_mail = yes;
      expect((await go()).status).toBe(200);
      expect(asked).toHaveLength(1);
    });

    it("from somebody nobody has approved, it approves nobody", async () => {
      hasAccount(true); DB.profiles[1].approved = false;
      door.door_invite_known = { data: false, error: null };
      expect((await go()).status).toBe(200);
      expect([DB.profiles[1].approved, requests()]).toEqual([false, []]);
      DB.rate_limits = []; door.door_invite_known = { data: true, error: null };
      expect((await go()).status).toBe(200);
      expect([DB.profiles[1].approved, requests()]).toEqual([true, ["approved"]]);
    });

    it("from somebody nobody has approved to somebody who uses Kanbo: the email says to use the button and say yes, and never goes without the way in", async () => {
      hasAccount(true); door.door_invite_known = { data: false, error: null };
      expect(await (await go()).json()).toEqual({ ok: true, sent: true });
      expect(mail().text).toContain("Use the button below, sign in as ana@acme.example, and say yes to joining Northwind Studio. You won’t be in it until you do.");
      expect(mail().text).not.toContain("workspace switcher");
      expect(mail().text).toMatch(/Open Kanbo: https:\/\/www\.kanbo\.example\/\?claim=[\w-]{43}/);
      const sent = asked.length;
      DB.rate_limits = []; missing.add("invite_claims");
      expect((await go()).status).toBe(502);
      expect(asked).toHaveLength(sent);
      // (somebody new doesn't need it)
      DB.rate_limits = []; DB.profiles.pop(); account = null;
      expect(await (await go()).json()).toEqual({ ok: true, sent: true });
    });

    it("whoever waits is told to use the button too, and what may follow; never signed in or brand new, the set-up link says the same", async () => {
      door.door_invite_known = { data: false, error: null };
      const MAY = "Kanbo may then ask you to say yes to joining Northwind Studio, or to wait until we’ve approved your account.";
      expect(await (await go()).json()).toEqual({ ok: true, sent: true });                       // (nobody has that address yet)
      expect(mail().text).toContain(`Accept the invite and choose a password. ${MAY}`); expect(mail().text).not.toContain("go straight into"); expect(mail().text).toContain("Forgot password?");
      for (const signedIn of [false, true]) {
        DB.rate_limits = []; DB.profiles.length = 1; hasAccount(signedIn); DB.profiles[1].approved = false;
        expect(await (await go()).json()).toEqual({ ok: true, sent: true });
        expect(mail().text).toContain(signedIn ? `You already have a Kanbo account. Use the button below and sign in as ana@acme.example. ${MAY}` : `Accept the invite and choose a password. ${MAY}`);
        for (const not of ["workspace switcher", "go straight into", "Forgot password?"]) expect(mail().text).not.toContain(not);
        if (!signedIn) expect(mail().text).toContain("If it has expired, ask Olive to send the invitation again.");
        expect(mail().text).toMatch(/[?&]claim=[\w-]{43}/);
        // without the secret nothing would let them in
        DB.rate_limits = []; missing.add("invite_claims"); expect((await go()).status).toBe(502); missing.clear();
      }
    });

    it("the email of somebody the admin knows is today's, to the letter", async () => {
      hasAccount(true); await go(); const now = words(mail());
      door = {}; DB.rate_limits = []; DB.invite_claims = [];
      await go(); expect(words(mail())).toEqual(now);
    });

    it("says it knows about new people, when /admin asks", async () => {
      const r = await handlers.invite(new Request("https://project.supabase.co/functions/v1/invite-member", { method: "POST", body: JSON.stringify({ ping: "door" }) }));
      expect(await r.json()).toEqual({ ok: true, door: 1 });
    });
  });
});
