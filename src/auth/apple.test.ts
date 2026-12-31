import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as apple from "./apple";
import { APPLE_KEEP_MS, APPLE_KEY, appleAddress, appleSettingsReady, friendlyAppleError, isHiddenEmail, loadAppleReady, readAppleReturn, settleApple, tidyName } from "./apple";

const NOW = Date.UTC(2026, 11, 31, 9);
const STATE = `web.${"s".repeat(43)}`, TOKEN = "head.body.sign";
const kept = (over: object = {}) => JSON.stringify({ state: STATE, nonce: "raw-nonce", why: "in", at: NOW - 60_000, ...over });
const hash = (over: Record<string, string | undefined> = {}) =>
  "#" + new URLSearchParams(Object.entries({ apple: "1", state: STATE, id_token: TOKEN, ...over }).filter((x): x is [string, string] => x[1] !== undefined)).toString();
const hex = async (s: string) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, "0")).join("");

beforeEach(() => { sessionStorage.clear(); window.history.replaceState(null, "", "/"); });
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe("leaving for Apple's page", () => {
  it("asks for what Kanbo's function and Supabase need", () => {
    const u = new URL(appleAddress("https://x.supabase.co", STATE, "d1g3st"));
    expect(u.origin + u.pathname).toBe("https://appleid.apple.com/auth/authorize");
    expect(Object.fromEntries(u.searchParams)).toEqual({
      client_id: "uk.co.kanbo.web", redirect_uri: "https://x.supabase.co/functions/v1/apple/callback",
      response_type: "code id_token", response_mode: "form_post", scope: "name email", state: STATE, nonce: "d1g3st",
    });
    expect(u.search).not.toContain("+");
  });

  it("keeps a secret of this tab's own, and shows Apple only the nonce's digest", async () => {
    vi.stubEnv("VITE_SUPABASE_URL", "https://x.supabase.co/");
    const leave = vi.spyOn(apple.appleNav, "leave").mockImplementation(() => {});
    expect(await apple.askApple("connect", "u1")).toEqual({ left: true });
    const k = JSON.parse(sessionStorage.getItem(APPLE_KEY)!) as { state: string; nonce: string; why: string; user: string };
    expect(k).toMatchObject({ why: "connect", user: "u1" });
    expect(k.state).toMatch(/^web\.[A-Za-z0-9_-]{43}$/);
    expect(k.nonce).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const u = new URL(leave.mock.calls[0]![0]);
    expect(u.searchParams.get("state")).toBe(k.state);
    expect(u.searchParams.get("nonce")).toBe(await hex(k.nonce));
    expect(u.href).not.toContain(k.nonce);
  });

  it("stays, and says why, where the browser keeps nothing", async () => {
    const leave = vi.spyOn(apple.appleNav, "leave").mockImplementation(() => {});
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
    expect(await apple.askApple("in")).toEqual({ error: expect.stringContaining("blocking") });
    expect(leave).not.toHaveBeenCalled();
  });
});

describe("what came back", () => {
  it("is used when it's the one this tab asked for", () => {
    expect(readAppleReturn(hash({ name: " Ada\n Lovelace " }), kept(), NOW)).toEqual({ why: "in", answer: { token: TOKEN, nonce: "raw-nonce", name: "Ada Lovelace" } });
    expect(readAppleReturn(hash(), kept({ why: "connect", user: "u1" }), NOW)).toEqual({ why: "connect", user: "u1", answer: { token: TOKEN, nonce: "raw-nonce" } });
  });
  it("is nothing, and nothing is said, when nobody here asked for it", () => {
    for (const [h, k] of [
      [hash({ state: `web.${"x".repeat(43)}` }), kept()], [hash({ state: undefined }), kept()], [hash(), null], [hash(), "{"], [hash(), "{}"],
      [hash(), kept({ nonce: "" })], [hash(), kept({ why: "connect" })], [hash({ id_token: undefined, error: "failed" }), null], ["#pricing", kept()],
    ] as const) expect(readAppleReturn(h, k, NOW), `${h} ${k}`).toBeNull();
  });
  it("is too old after ten minutes, and a sign-in that was cancelled or failed says so", () => {
    expect(readAppleReturn(hash(), kept({ at: NOW - APPLE_KEEP_MS }), NOW)?.answer).toHaveProperty("token");
    expect(readAppleReturn(hash(), kept({ at: NOW - 11 * 60_000 }), NOW)?.answer).toEqual({ error: expect.stringContaining("took too long") });
    expect(readAppleReturn(hash({ id_token: undefined, error: "cancelled" }), kept(), NOW)?.answer).toEqual({ closed: true });
    expect(readAppleReturn(hash({ id_token: undefined, error: "failed" }), kept(), NOW)?.answer).toEqual({ error: expect.stringContaining("didn’t complete") });
    expect(readAppleReturn(hash({ id_token: undefined }), kept(), NOW)?.answer).toHaveProperty("error");
  });
  it("a name is plain text, and 80 characters at most", () => {
    expect(tidyName("  ")).toBeUndefined();
    expect(tidyName("A\u0000d\u202ea")).toBe("A d a");
    expect([...tidyName("😀".repeat(100))!]).toHaveLength(80);
  });

  async function load(url: string) { window.history.replaceState({ here: 1 }, "", url); vi.resetModules(); return import("./apple"); }
  it("is out of the address as the page loads, and used once", async () => {
    sessionStorage.setItem(APPLE_KEY, kept({ at: Date.now() }));
    const m = await load(`/today?x=1${hash()}`);
    expect(window.location.pathname + window.location.search + window.location.hash).toBe("/today?x=1");
    expect(window.history.state).toEqual({ here: 1 });
    expect(sessionStorage.getItem(APPLE_KEY)).toBeNull();
    expect(m.appleBack("connect")).toBeNull();
    expect(m.appleBack("in")).not.toBeNull();
    expect(m.takeAppleBack("in")?.answer).toHaveProperty("token", TOKEN);
    expect(m.takeAppleBack("in")).toBeNull();
    // the same address a second time (Back, then Forward): nobody's asking any more
    expect((await load(`/${hash()}`)).appleBack("in")).toBeNull();
    expect(window.location.hash).toBe("");
  });
  it("is out of the address before Supabase's client looks at it (it would take the error for its own)", async () => {
    const saw: string[] = [];
    vi.stubEnv("VITE_SUPABASE_URL", "https://x.supabase.co"); vi.stubEnv("VITE_SUPABASE_ANON_KEY", "anon");
    vi.doMock("@supabase/supabase-js", () => ({ createClient: () => { saw.push(window.location.hash); return {}; } }));
    window.history.replaceState(null, "", `/${hash({ id_token: undefined, error: "cancelled" })}`);
    vi.resetModules(); await import("../lib/supabase");
    vi.doUnmock("@supabase/supabase-js");
    expect(saw).toEqual([""]);
  });
  it("somebody else's link goes from the address too, and does nothing", async () => {
    sessionStorage.setItem(APPLE_KEY, kept({ at: Date.now() }));
    const m = await load(`/${hash({ state: `web.${"x".repeat(43)}` })}`);
    expect(window.location.hash).toBe("");
    expect(m.appleBack("in")).toBeNull();
    expect(sessionStorage.getItem(APPLE_KEY)).toBeNull();
  });
  it("leaves every other address, and what waits for Apple, alone", async () => {
    sessionStorage.setItem(APPLE_KEY, kept({ at: Date.now() }));
    await load("/#access_token=a&type=invite");
    expect(window.location.hash).toBe("#access_token=a&type=invite");
    expect(sessionStorage.getItem(APPLE_KEY)).not.toBeNull();
  });
});

describe("in the iPhone and Android app", () => {
  const w = window as { Capacitor?: unknown };
  let asked: [string, Record<string, unknown>][];
  const phone = (on: "ios" | "android", answer: (o: Record<string, unknown>) => unknown) => {
    asked = [];
    w.Capacitor = { isNativePlatform: () => true, getPlatform: () => on, nativePromise: async (_: string, method: string, o: Record<string, unknown>) => { asked.push([method, o]); return answer(o); } };
  };
  /** what our function sends back for the page that was opened */
  const from = (url: unknown, over: Record<string, string> = {}) =>
    "uk.co.kanbo.app://open#" + new URLSearchParams({ apple: "1", state: new URL(String(url)).searchParams.get("state")!, id_token: TOKEN, ...over }).toString();
  beforeEach(() => { localStorage.clear(); vi.stubEnv("VITE_SUPABASE_URL", "https://x.supabase.co"); });
  afterEach(() => { delete w.Capacitor; localStorage.clear(); });

  it("an iPhone shows Apple's own sheet: it gets the nonce's digest, Supabase the nonce itself, and nothing is kept", async () => {
    phone("ios", () => ({ token: TOKEN, user: "001.x", code: "c0de", name: " Ada  Lovelace " }));
    const a = await apple.askApple("in") as { nonce: string };
    expect(a).toEqual({ token: TOKEN, nonce: expect.stringMatching(/^[\w-]{43}$/), code: "c0de", name: "Ada Lovelace" });
    expect(asked).toEqual([["apple", { nonce: await hex(a.nonce) }]]);
    expect([sessionStorage.length, localStorage.length]).toEqual([0, 0]);
  });
  it("closing the sheet says nothing, and an iPhone without an Apple Account says what to look at", async () => {
    phone("ios", () => ({}));
    expect(await apple.askApple("in")).toEqual({ closed: true });
    phone("ios", () => { throw new Error("apple_unknown"); });
    expect(await apple.askApple("in")).toEqual({ error: expect.stringContaining("Apple Account in its Settings") });
    phone("ios", () => { throw new Error("apple_failed"); });
    expect(await apple.askApple("in")).toEqual({ error: "That sign-in with Apple didn’t complete. Please try again." });
  });
  it("Android opens Apple's page in the phone's window, and takes only the answer to its own question", async () => {
    phone("android", (o) => ({ url: from(o.url, { name: "Ada Park" }) }));
    const a = await apple.askApple("in") as { nonce: string }, u = new URL(String(asked[0]![1].url));
    expect(a).toEqual({ token: TOKEN, nonce: expect.any(String), name: "Ada Park" });
    expect(u.searchParams.get("state")).toMatch(/^app\.[\w-]{43}$/);
    expect(u.searchParams.get("nonce")).toBe(await hex(a.nonce));
    expect(localStorage.length).toBe(0);
    phone("android", (o) => ({ url: from(o.url, { state: `app.${"x".repeat(43)}` }) }));
    expect(await apple.askApple("in")).toHaveProperty("error");
    phone("android", (o) => ({ url: from(o.url, { error: "cancelled", id_token: "" }) }));
    expect(await apple.askApple("in")).toEqual({ closed: true });
  });
  it("Android shut Kanbo meanwhile: the app that starts with the answer finishes it, once", async () => {
    let page = "";
    phone("android", (o) => { page = String(o.url); return {}; });
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    const closed = apple.askApple("connect", "u1");
    await vi.waitFor(() => expect(page).not.toBe(""));
    await vi.advanceTimersByTimeAsync(1100); vi.useRealTimers();
    expect(await closed).toEqual({ closed: true });
    window.history.replaceState(null, "", "/?apple=1" + new URL(from(page)).hash);
    vi.resetModules(); sessionStorage.clear();     // (the phone shut the app: what a tab keeps is gone)
    const again = await import("./apple");
    expect(window.location.search + window.location.hash).toBe("");
    expect(again.takeAppleBack("connect")).toEqual({ why: "connect", user: "u1", answer: { token: TOKEN, nonce: expect.any(String) } });
    expect(again.takeAppleBack("connect")).toBeNull();
    expect(localStorage.length).toBe(0);
  });
  it("an iPhone may offer it once Supabase has Apple on: its sheet doesn't need our function. Android asks both", async () => {
    const got: string[] = [];
    const ask = { supabaseUrl: "https://x.supabase.co", anonKey: "k", fetch: (async (u: RequestInfo | URL) => {
      got.push(new URL(String(u)).pathname);
      return new Response(JSON.stringify(String(u).includes("settings") ? { external: { apple: true }, mailer_autoconfirm: false } : { ok: true, ready: false }));
    }) as typeof fetch };
    phone("ios", () => ({})); expect(await loadAppleReady(ask)).toBe(true);
    expect(got).toEqual(["/auth/v1/settings"]);
    phone("android", () => ({})); expect(await loadAppleReady(ask)).toBe(false);
  });
  it("the iPhone's code goes to our function, and nobody notices when it can't", async () => {
    const invoke = vi.fn(async (_: string, __: unknown) => { throw new Error("offline"); }), client = { functions: { invoke } } as unknown as Parameters<typeof apple.keepCode>[0];
    apple.keepCode(client, { token: TOKEN, nonce: "n", code: "c0de" });
    expect(invoke.mock.calls).toEqual([["apple", { body: { action: "code", code: "c0de" } }]]);
    for (const a of [{ token: TOKEN, nonce: "n" }, { closed: true }, { error: "x" }, { left: true }] as const) apple.keepCode(client, a);
    expect(invoke).toHaveBeenCalledTimes(1);
  });
});

describe("on to Supabase", () => {
  const auth = (over: object = {}) => ({
    signInWithIdToken: vi.fn(async () => ({ data: { user: { id: "u1", user_metadata: {} }, session: {} }, error: null })),
    linkIdentity: vi.fn(async () => ({ data: {}, error: null })),
    updateUser: vi.fn(async () => ({ data: {}, error: null })),
    getSession: vi.fn(async () => ({ data: { session: { user: { id: "u1" } } }, error: null })),
    ...over,
  });
  const go = (a: ReturnType<typeof auth>, r: Parameters<typeof settleApple>[1]) => settleApple(a as unknown as Parameters<typeof settleApple>[0], r);
  const answer = { token: TOKEN, nonce: "raw-nonce", name: "Ada" };

  it("signs in with the nonce itself, and keeps the name where there's none", async () => {
    const a = auth();
    expect(await go(a, { why: "in", answer })).toEqual({});
    expect(a.signInWithIdToken).toHaveBeenCalledWith({ provider: "apple", token: TOKEN, nonce: "raw-nonce" });
    expect(a.updateUser).toHaveBeenCalledWith({ data: { name: "Ada" } });
    const named = auth({ signInWithIdToken: vi.fn(async () => ({ data: { user: { id: "u1", user_metadata: { name: "Ada L" } } }, error: null })) });
    await go(named, { why: "in", answer });
    expect(named.updateUser).not.toHaveBeenCalled();
  });
  it("they're in even when the name couldn't be kept", async () => {
    expect(await go(auth({ updateUser: vi.fn(async () => { throw new Error("no"); }) }), { why: "in", answer })).toEqual({});
  });
  it("connects it only to the account that asked", async () => {
    const a = auth();
    expect(await go(a, { why: "connect", user: "u1", answer })).toEqual({});
    expect(a.linkIdentity).toHaveBeenCalledWith({ provider: "apple", token: TOKEN, nonce: "raw-nonce" });
    expect(a.updateUser).not.toHaveBeenCalled();
    for (const session of [{ user: { id: "u2" } }, null]) {
      const b = auth({ getSession: vi.fn(async () => ({ data: { session }, error: null })) });
      expect(await go(b, { why: "connect", user: "u1", answer })).toEqual({ closed: true });
      expect(b.linkIdentity).not.toHaveBeenCalled();
      expect(b.signInWithIdToken).not.toHaveBeenCalled();
    }
  });
  it("says what went wrong, and never in Supabase's words", async () => {
    const a = auth({ signInWithIdToken: vi.fn(async () => ({ data: { user: null }, error: { message: "Passed nonce and nonce in id_token should either both exist or not.", status: 400 } })) });
    expect((await go(a, { why: "in", answer })).error).toContain("didn’t complete");
    expect(friendlyAppleError({ code: "identity_already_exists", message: "Identity is already linked to another user" })).toContain("another Kanbo account");
    expect(friendlyAppleError({ code: "manual_linking_disabled" })).toContain("can’t be connected");
    expect(friendlyAppleError({ message: 'Provider (issuer "https://appleid.apple.com") is not enabled' })).toContain("isn’t switched on");
    expect(friendlyAppleError({ name: "AuthRetryableFetchError", message: "" })).toContain("connection");
    expect(friendlyAppleError(new TypeError("Failed to fetch"))).toContain("connection");
    expect(friendlyAppleError({ code: "signup_disabled", message: "" })).toContain("invite-only");
    expect(friendlyAppleError({ code: "user_banned", message: "User is banned" })).toContain("suspended");
    expect(friendlyAppleError({ message: "<b>anything</b>" })).not.toContain("anything");
    expect(await go(auth(), { why: "in", answer: { closed: true } })).toEqual({ closed: true });
  });
});

describe("may it be offered?", () => {
  const on = { external: { apple: true, google: true }, mailer_autoconfirm: false };
  const asked = (settings: unknown, ping: unknown = { ok: true, ready: true }, pingStatus = 200) => vi.fn(async (u: RequestInfo | URL) =>
    (String(u).includes("/settings") ? new Response(JSON.stringify(settings), { status: settings ? 200 : 503 }) : new Response(JSON.stringify(ping), { status: pingStatus })));
  const ready = (f: ReturnType<typeof asked>, timeoutMs?: number) => loadAppleReady({ supabaseUrl: "https://x.supabase.co", anonKey: "anon", fetch: f as typeof fetch, timeoutMs });

  it("with Apple on, Confirm email on, and our function ready", async () => {
    const f = asked(on);
    expect(await ready(f)).toBe(true);
    expect(f.mock.calls.map((c) => String(c[0]))).toEqual(["https://x.supabase.co/auth/v1/settings", "https://x.supabase.co/functions/v1/apple?action=ping"]);
  });
  it("not otherwise; and while Apple is off our function isn't asked at all", async () => {
    for (const s of [{ external: { apple: false }, mailer_autoconfirm: false }, { external: {}, mailer_autoconfirm: false }, { ...on, mailer_autoconfirm: true }, { external: { apple: true } }, {}]) {
      const f = asked(s);
      expect(appleSettingsReady(s)).toBe(false);
      expect(await ready(f)).toBe(false);
      expect(f).toHaveBeenCalledTimes(1);
    }
    expect(await ready(asked(on, { ok: true, ready: false }))).toBe(false);
    expect(await ready(asked(on, {}, 404))).toBe(false);
    expect(await loadAppleReady({ supabaseUrl: "", anonKey: "anon" })).toBe(false);
  });
  it("can't say when nobody answers, or too slowly", async () => {
    expect(await ready(asked(null))).toBeNull();
    expect(await ready(asked(on, {}, 500))).toBeNull();
    expect(await loadAppleReady({ supabaseUrl: "https://x.supabase.co", anonKey: "a", fetch: (async () => { throw new TypeError("Failed to fetch"); }) as typeof fetch })).toBeNull();
    const slow = ((_u: RequestInfo | URL, i?: RequestInit) => new Promise((_r, no) => { i!.signal!.addEventListener("abort", () => no(new Error("aborted"))); })) as typeof fetch;
    expect(await loadAppleReady({ supabaseUrl: "https://x.supabase.co", anonKey: "a", fetch: slow, timeoutMs: 10 })).toBeNull();
  });
});

it("knows an address Apple made up", () => {
  for (const a of ["k2x9@privaterelay.appleid.com", "Some.Words@Private.iCloud.com "]) expect(isHiddenEmail(a)).toBe(true);
  for (const a of ["ada@icloud.com", "ada@privaterelay.appleid.com.evil.example", "privaterelay.appleid.com", "", null, undefined]) expect(isHiddenEmail(a)).toBe(false);
});
