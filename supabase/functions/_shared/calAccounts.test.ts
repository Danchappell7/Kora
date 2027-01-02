// @vitest-environment node
/* A connected account, ready for a function: whose it is, a token that hasn't run out, and what its owner allowed. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AccountError, accountFor, mayRead, mayWrite, SCOPES } from "./calAccounts.ts";

const ID = "11111111-1111-4111-8111-111111111111", G = "https://www.googleapis.com/auth/";
let rows: Record<string, unknown>[], asked: { url: string; body: URLSearchParams }[], answer: () => Response, broken = false;
/* just enough of a database: filters, one row, an update */
const admin = { from: () => {
  const filters: [string, unknown][] = []; let patch: Record<string, unknown> | null = null;
  const run = () => { if (broken) return { data: null, error: { message: "down" } }; const hit = rows.filter((r) => filters.every(([k, v]) => r[k] === v)); if (patch) for (const r of hit) Object.assign(r, patch); return { data: hit, error: null }; };
  const q = { select: () => q, update: (p: Record<string, unknown>) => { patch = p; return q; }, eq: (k: string, v: unknown) => { filters.push([k, v]); return q; },
    maybeSingle: async () => { const r = run(); return { ...r, data: (r.data as unknown[] | null)?.[0] ?? null }; }, then: (ok: (v: unknown) => void) => ok(run()) };
  return q;
} };
const row = (over = {}) => ({ id: ID, user_id: "u1", provider: "google", account_email: "ada@people.example", access_token: "old", refresh_token: "r1", expires_at: new Date(Date.now() + 3_600_000).toISOString(), scope: SCOPES.google, ...over });
const why = async (p: Promise<unknown>) => { try { await p; } catch (e) { expect(e).toBeInstanceOf(AccountError); return [(e as AccountError).reason, (e as Error).message]; } return ["fine"]; };

beforeEach(() => {
  rows = [row()]; asked = []; broken = false; answer = () => Response.json({ access_token: "new", expires_in: 3600 });
  vi.stubGlobal("Deno", { env: { get: (k: string) => `${k}-value` } });
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => { asked.push({ url, body: init.body as URLSearchParams }); return answer(); });
});
afterEach(() => vi.unstubAllGlobals());

describe("what was allowed", () => {
  it("is what came back, not what was asked for", () => {
    expect([mayRead("google", SCOPES.google), mayWrite("google", SCOPES.google), mayWrite("microsoft", SCOPES.microsoft)]).toEqual([true, true, true]);
    expect(mayWrite("google", `openid email ${G}calendar.readonly`)).toBe(false);
    expect(mayRead("google", `openid email ${G}calendar.events`)).toBe(false);
    expect([mayRead("google", `${G}calendar`), mayWrite("google", `${G}calendar`)]).toEqual([true, true]);
    for (const s of [null, undefined, "", `${G}calendar.events.readonly`, `${G}calendar.freebusy`, "https://evil.example/auth/calendar.events"]) expect(mayWrite("google", s), String(s)).toBe(false);
  });
  it("Microsoft says it in its own ways", () => {
    for (const s of ["openid Calendars.ReadWrite User.Read", "https://graph.microsoft.com/calendars.readwrite"]) expect(mayWrite("microsoft", s), s).toBe(true);
    for (const s of ["Calendars.Read User.Read", "Calendars.ReadBasic", "Mail.ReadWrite"]) expect(mayWrite("microsoft", s), s).toBe(false);
  });
});

describe("one person's account", () => {
  it("its token as it is while it's good", async () => {
    expect(await accountFor(admin, "u1", ID)).toEqual({ connectionId: ID, userId: "u1", provider: "google", email: "ada@people.example", token: "old", writes: true, renew: expect.any(Function) });
    expect(asked).toEqual([]);
  });
  it("a new one when Google won't have it before its time: once, kept, and it says when there's none to be had", async () => {
    const a = await accountFor(admin, "u1", ID);
    expect(await Promise.all([a.renew!(), a.renew!()])).toEqual(["ok", "ok"]); expect(a.token).toBe("new"); expect(asked).toHaveLength(1); expect(rows[0]).toMatchObject({ access_token: "new" });
    const next = async () => { rows = [row({})]; return (await accountFor(admin, "u1", ID)).renew!(); };
    answer = () => Response.json({ error: "invalid_grant" }, { status: 400 }); expect(await next()).toBe("refused");
    answer = () => new Response("", { status: 503 }); expect(await next()).toBe("silent");
    rows = [row({ refresh_token: null })]; expect(await (await accountFor(admin, "u1", ID)).renew!()).toBe("refused");
  });
  it("a new one when it has run out, which is kept", async () => {
    rows = [row({ expires_at: new Date(Date.now() + 30_000).toISOString(), scope: `openid ${G}calendar.readonly` })];
    expect(await accountFor(admin, "u1", ID)).toMatchObject({ token: "new", writes: false });
    expect(asked[0].url).toBe("https://oauth2.googleapis.com/token");
    expect(Object.fromEntries(asked[0].body)).toEqual({ client_id: "GOOGLE_CLIENT_ID-value", client_secret: "GOOGLE_CLIENT_SECRET-value", grant_type: "refresh_token", refresh_token: "r1" });
    expect(rows[0]).toMatchObject({ access_token: "new", refresh_token: "r1" });
    expect(Date.parse(String(rows[0].expires_at))).toBeGreaterThan(Date.now() + 3_000_000);
  });
  it("is nobody else's", async () => {
    expect((await why(accountFor(admin, "u2", ID)))[0]).toBe("gone");
    expect((await why(accountFor(admin, "u1", "x' or 1=1")))[0]).toBe("gone");
    rows = []; expect((await why(accountFor(admin, "u1", ID)))[0]).toBe("gone");
  });
  it("says what to do when it can't be used", async () => {
    rows = [row({ expires_at: null })]; answer = () => Response.json({ error: "invalid_grant", refresh_token: "r1" }, { status: 400 });
    expect(await why(accountFor(admin, "u1", ID))).toEqual(["reconnect", "Kanbo can't reach ada@people.example any more. Connect it again in Settings › Calendar."]);
    answer = () => new Response("", { status: 503 }); expect((await why(accountFor(admin, "u1", ID)))[0]).toBe("unavailable");
    rows = [row({ access_token: null, refresh_token: null, expires_at: null })]; expect((await why(accountFor(admin, "u1", ID)))[0]).toBe("reconnect");
    broken = true; expect((await why(accountFor(admin, "u1", ID)))[0]).toBe("unavailable");
  });
});
