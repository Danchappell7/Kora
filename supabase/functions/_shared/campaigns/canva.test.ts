// @vitest-environment node
// deno-lint-ignore-file no-explicit-any
// ============================================================
// KANBO CRM — Campaigns: somebody's own Canva, asked for as the app asks,
// on the real migrations in PGlite, with a pretend Canva that's as strict
// as the real one. After each test: nothing of Canva's may be in anything
// that was answered, or in the log.
// ============================================================
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Pg } from "../../../tests/pglite/harness.ts";
import { client } from "../crm/serverTestkit.ts";
import { canvaHost, canvaLine, challengeOf } from "./canva.ts";
import type { CampaignDeps } from "./deps.ts";
import { act, front } from "./server.ts";
import { CampaignsWorld, campaignsDatabase, hasPglite, studio, type CanvaNext, type Studio } from "./testkit.ts";
import type { CanvaDesign, CanvaJob, CanvaState } from "./types.ts";

const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR, MB = 1024 * 1024;
/** What it's refused with; it must be. */
const refused = async (p: Promise<unknown>): Promise<string> => { let got: unknown; try { got = await p; } catch (e: any) { if (!e.code) throw e; return `${e.code}: ${e.message}`; } throw new Error(`It worked: ${JSON.stringify(got)}`); };
const NOT_CONNECTED = "CRM_INVALID: Connect Canva first.", LATE = "CRM_INVALID: This link has expired. Connect Canva again.", AWAY = "UNAVAILABLE: Canva isn’t answering just now. Try again in a minute.", GONE = "CRM_NOT_FOUND: That file isn’t there any more. Try again.";
const LOST = "UNAVAILABLE: Canva’s file didn’t arrive. Try again in a minute.", BIG = "CRM_LIMIT: That design is over 20 MB. Make it smaller in Canva, then bring it in again.", NO_PAGE = "CRM_INVALID: That page isn’t in the design any more. Choose again.";
const OURS = "UNAVAILABLE: Kanbo’s own way in to Canva isn’t working, and we have to put that right. Bring in a file from Canva meanwhile.";

describe("what Canva is shown, and where a file may come from", () => {
  it("the verifier's shadow is the one in the standard's own example (RFC 7636)", async () => { expect(await challengeOf("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")).toBe("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"); });
  it("an address at Canva, in the open and nowhere else", () => {
    for (const x of ["https://export-download.canva.com/a/b?c=d", "https://www.canva.com/api/design/x/edit", "https://canva.com/", "https://CANVA.com"]) expect([x, canvaHost(x)]).toEqual([x, true]);
    for (const x of ["http://www.canva.com/", "https://canva.com.evil.example/", "https://evilcanva.com/", "https://canva.com@evil.example/", "https://me:pw@canva.com/", "https://canva.com:8443/", "https://evil.example/?https://canva.com", "javascript:alert(1)//canva.com", "//canva.com/x", "", "x", null, undefined, 7, ["https://canva.com/"], `https://canva.com/${"x".repeat(9_000)}`]) expect([x, canvaHost(x)]).toEqual([x, false]);
  });
});

describe.runIf(hasPglite)("somebody's own Canva", () => {
  let pg: Pg, w: CampaignsWorld, d: CampaignDeps, s: Studio, said: string[];
  beforeAll(async () => { pg = await campaignsDatabase(); }, 120_000);
  async function fresh(env: Partial<CampaignDeps["env"]> = {}) {
    said = []; w = new CampaignsWorld(new Date().toISOString()); d = w.campaigns(pg, env); s = await studio(pg, w);
    await pg.query("delete from rate_limits"); await pg.query("delete from mkt_canva");
  }
  beforeEach(() => fresh());
  afterEach(() => { expect([...said, ...w.warnings].filter((x) => /canva-(access|refresh|secret|code)/.test(x))).toEqual([]); expect(w.warnings.filter((x) => /https?:|canva-address|@/.test(x))).toEqual([]); });

  /** (whatever it says is kept, to be looked through) */
  const ask = async <T = any>(who: string, action: string, more: object = {}, dd = d, ws = s.ws): Promise<T> => {
    try { const r = await act(dd, { userId: s.people[who], db: client(pg, s.people[who]) }, { action, workspaceId: ws, timeZone: "Europe/London", ...more }); said.push(JSON.stringify(r) ?? ""); return r as T; } catch (e: any) { said.push(String(e.message)); throw e; }
  };
  const door = (req: Request, dd = d) => front({ deps: dd, cronSecret: "", person: async (a) => { const id = s.people[a.replace("Bearer ", "")]; return id ? { userId: id, db: client(pg, id) } : null; } })(req);
  /** As a browser goes: where Canva sent it, and on to the app. */
  const back = async (address: string, dd = d): Promise<{ to: URL; state: string; code: string; status: number; headers: Headers }> => { const r = await door(new Request(address), dd), to = new URL(r.headers.get("location")!), q = to.searchParams; return { to, state: q.get("canva_state") ?? "", code: q.get("canva_code") ?? "", status: r.status, headers: r.headers }; };
  /** `as`: their account at Canva */
  const trip = async (who = "bob", as = who, ws = s.ws) => { const { url } = await ask<{ url: string }>(who, "canva_start", {}, d, ws), { state, code } = await back(w.canva.yes(url, as)); return { state, code }; };
  const connect = async (who = "bob", as = who, ws = s.ws): Promise<CanvaState> => ask(who, "canva_finish", await trip(who, as, ws), d, ws);
  const row = async (who = "bob") => (await s.rows("select * from mkt_canva where workspace_id = $1::uuid and user_id = $2::uuid", s.ws, s.people[who]))[0];
  const state = async (who = "bob") => (await ask<CanvaState>(who, "canva")).connected, designs = (who = "bob", dd = d) => ask<{ rows: CanvaDesign[]; next: string | null }>(who, "canva_designs", { find: "", after: null }, dd);
  const renewals = () => w.canva.calls.filter((x) => x === "POST /oauth/token refresh_token").length, log = async () => (await s.rows("select what from mkt_log where workspace_id = $1::uuid order by id", s.ws)).map((r) => r.what);
  const trouble = (at: string, ...does: CanvaNext[]) => { w.canva.next.push(...does.map((x): [string, CanvaNext] => [at, x])); };

  it("is for whoever may write here, and for nobody else: Canva isn't even asked", async () => {
    await connect(); await connect("sue"); await connect("ann"); const before = w.canva.calls.length, all = { canva: {}, canva_start: {}, canva_finish: { state: "x".repeat(43), code: "x" }, canva_designs: {}, canva_design: { design: "DAFnews" }, canva_export: { design: "DAFnews", pages: [1] }, canva_file: { job: "x", n: 0 } };
    const shut = async (who: string, ws = s.ws) => { for (const [action, more] of Object.entries(all)) expect([who, action, await refused(ask(who, action, more, d, ws))]).toEqual([who, action, "CRM_FORBIDDEN: Campaigns isn’t switched on here."]); };
    await shut("cat"); await shut("gus"); const other = await studio(pg, w); await shut("ann", other.ws); await s.rows("update profiles set suspended = true where id = $1::uuid", s.people.ann); await shut("ann"); await s.rows("delete from workspace_members where user_id = $1::uuid", s.people.sue); await shut("sue");
    for (const workspaceId of [undefined, null, "x", [s.ws]]) for (const action of Object.keys(all)) expect(await refused(ask("bob", action, { workspaceId }))).toBe("CRM_INVALID: Say which workspace."); expect(w.canva.calls).toHaveLength(before); expect(await state()).toBe(true);
  });

  it("before Canva has approved Kanbo it's offered to those who are named: for everybody else it isn't set up, and Canva isn't asked", async () => {
    const [bob, sue] = (await s.rows("select id, email from profiles where id = any ($1::uuid[]) order by id = $2::uuid desc", `{${s.people.bob},${s.people.sue}}`, s.people.bob)).map((x) => x.email as string), some = w.campaigns(pg, { canva: { ...w.canva.env, only: ` someone@acme.example, ${bob.toUpperCase()} ;x` } });
    await connect("sue"); const before = w.canva.calls.length; expect(await ask("sue", "canva", {}, some)).toEqual({ ready: false, connected: false, name: null });
    for (const [action, more] of [["canva_start", {}], ["canva_designs", {}], ["canva_file", { job: "x", n: 0 }]] as const) expect(await refused(ask("sue", action, more, some))).toBe("NOT_READY: Canva can’t be connected yet. Bring in a file from Canva instead."); expect(w.canva.calls).toHaveLength(before);
    expect(await ask("bob", "canva", {}, some)).toMatchObject({ ready: true }); expect((await ask("bob", "canva_start", {}, some)).url).toContain("https://www.canva.com/");
    // somebody who had connected can still take it away; without a name in it, it's for everybody; and an account without an address isn't one that's named
    expect(w.canva.knows("sue")).toBe(true); expect(await ask("sue", "canva_leave", {}, some)).toBeNull(); expect(w.canva.knows("sue")).toBe(false); for (const only of [undefined, "", " , "]) expect(await ask("sue", "canva", {}, w.campaigns(pg, { canva: { ...w.canva.env, only } }))).toMatchObject({ ready: true });
    expect((await canvaLine(some)).detail).toBe("Canva knows our keys. It’s only offered to the people named in CANVA_ONLY_FOR. Once Canva has approved Kanbo, delete that secret.");
    try { await s.rows("update profiles set email = '' where id = $1::uuid", s.people.sue); expect(await ask("sue", "canva", {}, w.campaigns(pg, { canva: { ...w.canva.env, only: "nobody@acme.example" } }))).toMatchObject({ ready: false }); } finally { await s.rows("update profiles set email = $2 where id = $1::uuid", s.people.sue, sue); }
  });

  // ---------- connecting ----------
  describe("connecting", () => {
    it("there and back: Kanbo may look and nothing more, and knows whose it is", async () => {
      expect(await ask("bob", "canva")).toEqual({ ready: true, connected: false, name: null });
      const { url } = await ask<{ url: string }>("bob", "canva_start"), q = new URL(url).searchParams;
      expect(url).toMatch(/^https:\/\/www\.canva\.com\/api\/oauth\/authorize\?/); expect([q.get("scope"), q.get("redirect_uri"), q.get("code_challenge_method")]).toEqual(["design:meta:read design:content:read profile:read", "https://ref.supabase.test/functions/v1/campaigns/callback", "S256"]);
      const { state, code } = await back(w.canva.yes(url, "bob")), theirs = { ready: true, connected: true, name: "Bob at Northwind" };
      expect(await ask("bob", "canva_finish", { state, code })).toEqual(theirs); expect(await ask("bob", "canva")).toEqual(theirs); expect(await ask("sue", "canva")).toMatchObject({ connected: false });
      expect((await designs()).rows).toHaveLength(50); expect(await log()).toEqual(["connected Canva"]);
    });
    it("the way back changes nothing, however often it's opened, and hands on what it brought under names of our own", async () => {
      const { url } = await ask<{ url: string }>("bob", "canva_start"), at = w.canva.yes(url), before = await row(), first = await back(at);
      expect([first.status, first.headers.get("cache-control"), first.headers.get("referrer-policy")]).toEqual([302, "no-store", "no-referrer"]);
      expect(`${first.to.origin}${first.to.pathname}`).toBe("https://www.kanbo.test/crm/campaigns"); expect(Object.fromEntries(first.to.searchParams)).toEqual({ canva: "finish", canva_state: before.state, canva_code: "canva-code-1", ws: s.ws });
      expect((await back(at)).to.href).toBe(first.to.href); expect(await row()).toEqual(before); expect(await ask("bob", "canva_finish", { state: first.state, code: first.code })).toMatchObject({ connected: true });
    });
    it("what didn't go well there is only an “error”: cancelled, too late, made up, or nothing at all", async () => {
      const { url } = await ask<{ url: string }>("bob", "canva_start"), at = "https://ref.supabase.test/functions/v1/campaigns/callback", where = async (address: string, dd = d) => (await back(address, dd)).to.search;
      expect(await where(w.canva.no(url))).toBe(`?canva=error&ws=${s.ws}`);
      for (const x of ["", "?code=abc", "?state=abc&code=abc", `?state=${"x".repeat(43)}&code=abc`, "?error=access_denied&error_description=no", `?state=${"x".repeat(43)}&code=${"y".repeat(9_000)}`]) expect(await where(at + x)).toBe("?canva=error");
      expect(await where(`${at}?state=${new URL(url).searchParams.get("state")}&code=${"y".repeat(5_001)}`)).toBe(`?canva=error&ws=${s.ws}`);
      const yes = w.canva.yes(url), bad = { ...d, admin: { ...d.admin, from: () => { throw new TypeError("canva-secret at https://ref.supabase.test"); } } as any };
      expect(await where(yes, bad)).toBe("?canva=error"); expect(w.warnings).toEqual(["campaigns: back from Canva (TypeError)"]);
      w.pass(10 * MINUTE); expect(await where(yes)).toBe(`?canva=error&ws=${s.ws}`);
      for (const [method, status] of [["POST", 401], ["OPTIONS", 200], ["PUT", 404]] as const) expect((await door(new Request(at, { method }))).status).toBe(status);
    });
    it("works once, for whoever began it, where they began it, and for ten minutes", async () => {
      const first = await trip(); await ask("bob", "canva_finish", first); expect(await refused(ask("bob", "canva_finish", first))).toBe(LATE); expect(await state()).toBe(true);
      // somebody who found the address, and is signed in as themselves: it's no use to anybody after that
      const found = await trip("sue"); expect(await refused(ask("bob", "canva_finish", found))).toBe("CRM_FORBIDDEN: This was started from a different Kanbo account. Connect again from your own account."); expect(await refused(ask("sue", "canva_finish", found))).toBe(LATE); expect(await state("sue")).toBe(false);
      const other = await studio(pg, w); await s.rows("insert into workspace_members (workspace_id, user_id, email, name, role, status) values ($1::uuid, $2::uuid, 'sue@northwind.example', 'Sue', 'member', 'active')", other.ws, s.people.sue); await s.rows("update mkt_settings set writers = writers || $2::uuid where workspace_id = $1::uuid", other.ws, s.people.sue);
      expect(await refused(ask("sue", "canva_finish", await trip("sue"), d, other.ws))).toBe(LATE); expect(await ask("sue", "canva", {}, d, other.ws)).toMatchObject({ connected: false });
      // (Canva's own ten minutes only begin when they say yes there)
      const { url } = await ask<{ url: string }>("sue", "canva_start"); w.pass(9 * MINUTE); const slow = await back(w.canva.yes(url, "sue")), before = w.canva.calls.length; w.pass(MINUTE); expect(await refused(ask("sue", "canva_finish", { state: slow.state, code: slow.code }))).toBe(LATE); expect(w.canva.calls).toHaveLength(before);
      expect([await state("sue"), w.canva.knows("sue")]).toEqual([false, false]);
    });
    it("two answers at one moment: one of them connects", async () => {
      const t = await trip(), all = await Promise.allSettled([1, 2, 3].map(() => ask("bob", "canva_finish", t))); expect(all.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected", "rejected"]); expect((await designs()).rows).toHaveLength(50);
    });
    it("“Open Canva again” is the same place for five minutes, so the page that's open there still works", async () => {
      const { url } = await ask("bob", "canva_start"); w.pass(4 * MINUTE); expect((await ask("bob", "canva_start")).url).toBe(url);
      const { state: st, code } = await back(w.canva.yes(url)); w.pass(2 * MINUTE); const next = await ask("bob", "canva_start"); expect(next.url).not.toBe(url); expect(await refused(ask("bob", "canva_finish", { state: st, code }))).toBe(LATE);
      expect(await ask("bob", "canva_finish", await back(w.canva.yes(next.url)).then(({ state, code }) => ({ state, code })))).toMatchObject({ connected: true });
    });
    it("nothing that isn't what Canva sent gets as far as Canva", async () => {
      const { state: st, code } = await trip(), before = w.canva.calls.length;
      for (const q of [{}, { state: st }, { code }, { state: 7, code: 7 }, { state: [st], code }, { state: st, code: { a: 1 } }, { state: st, code: "" }, { state: st, code: "x".repeat(5_001) }, { state: `${st}x`, code }, { state: "x".repeat(43), code }]) expect(await refused(ask("bob", "canva_finish", q))).toBe(LATE);
      expect(w.canva.calls).toHaveLength(before); expect(await ask("bob", "canva_finish", { state: st, code })).toMatchObject({ connected: true });
    });
    it.each<[string, CanvaNext, string]>([
      ["a code that was used before", { status: 400, code: "invalid_grant" }, LATE], ["an account that may not", { status: 401, code: "unauthorized_user" }, "CRM_FORBIDDEN: Canva doesn’t let this account connect. Ask whoever looks after your team’s Canva, or bring in a file from Canva instead."],
      ["a wrong secret", { status: 401, code: "invalid_client" }, OURS], ["too much at once", { status: 429, code: "too_many_requests" }, "CRM_LIMIT: That’s a lot at once for Canva. Try again in a minute."],
      ["something we don't know", { status: 400, code: "a_new_one", message: "canva-secret" }, "UNKNOWN: Canva wouldn’t do that. Try again, or download the design in Canva and bring in the file."], ["no answer", "lost", AWAY], ["half of one", "vanish", AWAY], ["somebody's error page", "page", AWAY],
    ])("Canva says no: %s", async (_what, does, words) => {
      const t = await trip(); trouble("/oauth/token", does); expect(await refused(ask("bob", "canva_finish", t))).toBe(words); expect([await state(), (await row()).refresh_token]).toEqual([false, null]);
      expect(w.warnings).toEqual(words === OURS ? ["campaigns: Canva doesn't know Kanbo's keys (invalid_client)"] : []); expect(await connect()).toMatchObject({ connected: true });
    });
    it("who they are isn't worth waiting for: connected all the same, without a name", async () => { const t = await trip(); trouble("/users/me", "lost", { status: 429, code: "too_many_requests" }); expect(await ask("bob", "canva_finish", t)).toEqual({ ready: true, connected: true, name: null }); expect((await designs()).rows).toHaveLength(50); });
  });

  // ---------- what's kept ----------
  it("what it lets us in with can't be read in the table, and opens for nobody else, for nothing else, and with no other secret", async () => {
    await ask("sue", "canva_start"); await connect(); const kept = await row(); expect(JSON.stringify([kept, await row("sue")])).not.toMatch(/canva-(access|refresh)/); expect(kept.verifier).toBeNull();
    const again = await ask("sue", "canva_start"); expect(JSON.stringify(await row("sue"))).not.toContain(again.url.slice(-20));
    // copied to somebody else, one put in the other's place, one letter changed
    await s.rows("update mkt_canva t set access_token = f.access_token, refresh_token = f.refresh_token, expires_at = f.expires_at from mkt_canva f where t.user_id = $1::uuid and f.user_id = $2::uuid", s.people.sue, s.people.bob); expect(await state("sue")).toBe(false); expect(await refused(designs("sue"))).toBe(NOT_CONNECTED);
    const put = (to: string) => s.rows("update mkt_canva set refresh_token = $2 where user_id = $1::uuid", s.people.bob, to); await put(kept.access_token); expect(await state()).toBe(false); await put(`${kept.refresh_token.slice(0, -4)}AAAA`); expect(await state()).toBe(false); await put(kept.refresh_token); expect(await state()).toBe(true);
    const other = w.campaigns(pg, { canva: { ...w.canva.env, secret: "a new one" } }); expect(await ask("bob", "canva", {}, other)).toEqual({ ready: true, connected: false, name: null }); expect(await refused(designs("bob", other))).toBe(NOT_CONNECTED);
  });

  // ---------- let in, hour after hour ----------
  describe("let in, hour after hour", () => {
    beforeEach(async () => { await connect(); });
    /** Waits that let the others have their turn, while no time goes by. */
    const together = () => ({ ...d, sleep: () => new Promise<void>((ok) => { setTimeout(ok, 5); }) });
    it("renewed when it's nearly over, each time with the token the last one brought", async () => {
      await designs(); expect(renewals()).toBe(0); const pairs = new Set([(await row()).pair]);
      for (let i = 1; i <= 3; i++) { w.pass(4 * HOUR - 9 * MINUTE); expect((await designs()).rows).toHaveLength(50); await designs(); expect(renewals()).toBe(i); pairs.add((await row()).pair); }
      expect(pairs.size).toBe(4); w.pass(30 * DAY); expect((await designs()).rows).toHaveLength(50);
    });
    it("ten at once renew it once", async () => {
      w.pass(5 * HOUR); w.canva.during = (call) => (call.includes("refresh") ? new Promise((ok) => { setTimeout(ok, 40); }) : undefined);
      const all = await Promise.all(Array.from({ length: 10 }, () => designs("bob", together()))); expect(all.map((x) => x.rows.length)).toEqual(Array(10).fill(50)); expect(renewals()).toBe(1);
    });
    it("nobody waits for that while the old one still works", async () => {
      w.pass(4 * HOUR - 5 * MINUTE); const waits: number[] = [], quick = { ...d, sleep: async (ms: number) => { waits.push(ms); w.pass(ms); } }; let other = 0;
      w.canva.during = async (call) => { if (call.includes("refresh")) other = (await designs("bob", quick)).rows.length; };
      expect((await designs()).rows).toHaveLength(50); expect([other, waits, renewals()]).toEqual([50, [], 1]);
    });
    it("one that died while it was renewing: the next one waits its turn out, and renews", async () => {
      w.pass(5 * HOUR); await s.rows("update mkt_canva set lease_until = $1::timestamptz where user_id = $2::uuid", new Date(w.time + 25_000).toISOString(), s.people.bob); const began = w.time;
      expect((await designs()).rows).toHaveLength(50); expect(renewals()).toBe(1); expect(w.time - began).toBeGreaterThanOrEqual(25_000); expect(w.time - began).toBeLessThan(30_000);
      // … but not for good, when somebody new has it every time
      w.pass(5 * HOUR); const taken = { ...d, sleep: async (ms: number) => { w.pass(ms); await s.rows("update mkt_canva set lease_until = $1::timestamptz where user_id = $2::uuid", new Date(w.time + 25_000).toISOString(), s.people.bob); } };
      await s.rows("update mkt_canva set lease_until = $1::timestamptz where user_id = $2::uuid", new Date(w.time + 25_000).toISOString(), s.people.bob); expect(await refused(designs("bob", taken))).toBe("UNAVAILABLE: Canva is busy. Try again in a minute."); expect(await state()).toBe(true);
    });
    it("an answer that never came ends nothing: only Canva does that", async () => {
      // it never got there: the old one still does for a few minutes, and the next try renews it
      w.pass(4 * HOUR - 5 * MINUTE); trouble("/oauth/token", "lost"); expect((await designs()).rows).toHaveLength(50); expect((await row()).lease_until).toBeNull(); expect((await designs()).rows).toHaveLength(50); expect(renewals()).toBe(2);
      // it got there, and what it brought is lost: that works for as long as the old one does, and then Canva says it's over
      w.pass(4 * HOUR - 5 * MINUTE); trouble("/oauth/token", "vanish"); expect((await designs()).rows).toHaveLength(50); expect(await state()).toBe(true);
      expect(await refused(designs())).toBe(NOT_CONNECTED); expect(await state()).toBe(false); expect(await connect()).toMatchObject({ connected: true });
    });
    it.each<[string, CanvaNext, string]>([["no answer", "lost", AWAY], ["an error page", "page", AWAY], ["busy", { status: 429, code: "too_many_requests" }, "CRM_LIMIT: That’s a lot at once for Canva. Try again in a minute."], ["our keys are wrong", { status: 401, code: "invalid_access_token" }, OURS]])("%s, and nothing to go on with: they hear it, stay connected, and it's put right by the next try", async (_what, does, words) => {
      w.pass(5 * HOUR); trouble("/oauth/token", does); expect(await refused(designs())).toBe(words); expect(await state()).toBe(true); expect((await designs()).rows).toHaveLength(50); w.warnings.splice(0);
    });
    it("somebody else used the token first, and is still putting the new one away: it's looked for before anybody's told to connect again", async () => {
      w.pass(5 * HOUR); let put = () => {}; const away = new Promise<void>((ok) => { put = ok; }); let second: Promise<unknown> | null = null;
      // the first one hears from Canva, and then hangs until its turn is long over. The second takes over, is told that token has been used, and waits a little
      const first = { ...d, fetch: (async (at: any, init: any) => { const r = await w.fetch(at, init); if (String(at).endsWith("/oauth/token") && !second) { w.pass(26_000); second = designs("bob", { ...d, sleep: async (ms) => { put(); await new Promise((ok) => setTimeout(ok, 20)); w.pass(ms); } }); await away; } return r; }) as typeof fetch };
      expect((await designs("bob", first)).rows).toHaveLength(50); expect(((await second) as any).rows).toHaveLength(50); expect([renewals(), await state()]).toEqual([2, true]);
    });
    it("… or has put it away already", async () => {
      w.pass(5 * HOUR); let n = 0; w.canva.during = async (call) => { if (call.includes("refresh") && !n++) { w.pass(26_000); expect((await designs()).rows).toHaveLength(50); } };
      expect((await designs()).rows).toHaveLength(50); expect([renewals(), await state()]).toEqual([2, true]);
    });
    it("taken back in Canva's own settings: they're told once Canva has said so, and nothing goes round in circles", async () => {
      w.canva.forget("bob"); const before = w.canva.calls.length; expect(await refused(designs())).toBe(NOT_CONNECTED); expect(w.canva.calls.slice(before)).toEqual(["GET /designs", "POST /oauth/token refresh_token"]);
      expect([await state(), (await row()).access_token, (await row()).refresh_token]).toEqual([false, null, null]); expect(await refused(designs())).toBe(NOT_CONNECTED); expect(w.canva.calls).toHaveLength(before + 2);
    });
    it("one that's turned away before its time is renewed, and asked with once more", async () => {
      const no: CanvaNext = { status: 401, code: "invalid_access_token" }; trouble("GET /designs", no); expect((await designs()).rows).toHaveLength(50); expect(renewals()).toBe(1);
      trouble("GET /designs", no, no); expect(await refused(designs())).toBe(NOT_CONNECTED); expect(renewals()).toBe(2);
    });
    it("they leave, or connect again, while it's being renewed: what comes back is no longer ours to keep", async () => {
      w.pass(5 * HOUR); w.canva.during = async (call) => { if (call.includes("refresh")) { w.canva.during = null; await s.rows("delete from mkt_canva where user_id = $1::uuid", s.people.bob); } };
      expect(await refused(designs())).toBe(NOT_CONNECTED); expect([w.canva.knows("bob"), await row()]).toEqual([false, undefined]);
      await connect(); w.pass(5 * HOUR); w.canva.during = async (call) => { if (call.includes("refresh")) { w.canva.during = null; await connect("bob", "bea"); } }; expect((await designs()).rows).toHaveLength(50); expect((await ask("bob", "canva")).name).toBe("Bea at Northwind");
      // the same account: giving the renewed one back would end the new connection too
      w.pass(5 * HOUR); w.canva.during = async (call) => { if (call.includes("refresh")) { w.canva.during = null; await connect("bob", "bea"); } }; expect((await designs()).rows).toHaveLength(50); expect([w.canva.knows("bea"), await state()]).toEqual([true, true]);
    });
    it("the new one is put away although the database is slow to say so", async () => {
      w.pass(5 * HOUR); const from = d.admin.from.bind(d.admin); let lost = 0;
      // it kept it, and only its answer got lost: asked again, it finds nothing to change
      const bad = { ...d, admin: { ...d.admin, from: (t: string) => { const q: any = from(t); if (t !== "mkt_canva") return q; const update = q.update.bind(q); q.update = (p: any) => { const u = update(p); if (p.refresh_token && !lost++) { const then = u.then.bind(u); u.then = (ok: any, no: any) => then(() => ({ data: null, error: { message: "TypeError: error sending request", code: "" } })).then(ok, no); } return u; }; return q; } } as any };
      expect((await designs("bob", bad)).rows).toHaveLength(50); expect([lost, renewals(), await state()]).toEqual([2, 1, true]); expect((await designs()).rows).toHaveLength(50);
    });
  });

  // ---------- leaving ----------
  describe("leaving", () => {
    /** another workspace that Bob writes in as well */
    const second = async (): Promise<Studio> => {
      const other = await studio(pg, w); await s.rows("insert into workspace_members (workspace_id, user_id, email, name, role, status) values ($1::uuid, $2::uuid, 'bob@acme.example', 'Bob', 'member', 'active')", other.ws, s.people.bob);
      await s.rows("update mkt_settings set writers = writers || $2::uuid where workspace_id = $1::uuid", other.ws, s.people.bob); return other;
    };
    it("Canva forgets us, and we forget Canva", async () => {
      await connect(); expect(w.canva.knows("bob")).toBe(true); expect(await ask("bob", "canva_leave")).toBeNull(); expect([w.canva.knows("bob"), await row(), await state()]).toEqual([false, undefined, false]);
      expect(await refused(designs())).toBe(NOT_CONNECTED); expect(await ask("bob", "canva_leave")).toBeNull(); expect(await log()).toEqual(["connected Canva", "disconnected Canva"]);
      await ask("bob", "canva_start"); await ask("bob", "canva_leave"); expect(await row()).toBeUndefined(); expect(await log()).toHaveLength(2);       // (never finished: nothing to say)
    });
    it.each<[string, () => Promise<unknown>]>([["who may no longer write", () => s.rows("update mkt_settings set writers = '{}' where workspace_id = $1::uuid", s.ws)], ["who has left the workspace", () => s.rows("delete from workspace_members where user_id = $1::uuid", s.people.bob)], ["when Campaigns is switched off", () => s.rows("update mkt_settings set enabled = false where workspace_id = $1::uuid", s.ws)]])("works for somebody %s", async (_who, change) => {
      await connect(); await change(); for (const action of ["canva", "canva_start", "canva_designs"]) expect(await refused(ask("bob", action))).toBe("CRM_FORBIDDEN: Campaigns isn’t switched on here."); await ask("bob", "canva_leave"); expect([w.canva.knows("bob"), await row()]).toEqual([false, undefined]);
    });
    it("nobody leaves for somebody else, and nonsense is no workspace", async () => { await connect(); await ask("ann", "canva_leave"); expect(await state()).toBe(true); for (const workspaceId of [undefined, "", "x", 7, null]) expect(await refused(ask("bob", "canva_leave", { workspaceId }))).toBe("CRM_INVALID: Say which workspace."); expect(await state()).toBe(true); });
    it.each<[string, CanvaNext]>([["doesn't answer", "lost"], ["is broken", "page"], ["has never heard of it", { status: 400, code: "bad_request_params" }]])("when Canva %s: it's gone from here all the same", async (_what, does) => { await connect(); trouble("/oauth/revoke", does); expect(await ask("bob", "canva_leave")).toBeNull(); expect([await row(), await state()]).toEqual([undefined, false]); expect(w.warnings).toHaveLength(1); });
    it("another account over the first: the first one is given back, and the same one again isn't", async () => {
      await connect(); await connect(); expect([w.canva.knows("bob"), (await designs()).rows.length]).toEqual([true, 50]); expect(await connect("bob", "bea")).toMatchObject({ name: "Bea at Northwind" }); expect([w.canva.knows("bob"), w.canva.knows("bea")]).toEqual([false, true]); expect((await designs()).rows).toHaveLength(50);
    });
    it("connected again while Canva is being told: that one goes back too", async () => {
      await connect(); w.canva.during = async (call) => { if (call.includes("revoke")) { w.canva.during = null; await connect("bob", "bea"); } }; await ask("bob", "canva_leave"); expect([w.canva.knows("bob"), w.canva.knows("bea"), await row()]).toEqual([false, false, undefined]);
    });
    it("an account two people share isn't cut off by one of them leaving, only by the last", async () => {
      await connect("bob", "studio"); await connect("sue", "studio"); await ask("bob", "canva_leave"); expect(await state()).toBe(false); expect((await designs("sue")).rows).toHaveLength(50); await ask("sue", "canva_leave"); expect(w.canva.knows("studio")).toBe(false);
    });
    it.each([["here", true], ["there", false]])("nor is what they have elsewhere, when Canva didn't say whose it is %s", async (_where, here) => {
      const other = await second();
      const unsaid = { status: 429, code: "too_many_requests" }, there = () => ask<{ rows: CanvaDesign[] }>("bob", "canva_designs", { find: "", after: null }, d, other.ws);
      if (!here) trouble("GET /users/me", unsaid); await connect("bob", "bob", other.ws); if (here) trouble("GET /users/me", unsaid); await connect(); expect((await row()).canva_user).toBe(here ? null : "u-bob");
      await ask("bob", "canva_leave"); expect([await state(), w.canva.knows("bob")]).toEqual([false, true]); expect((await there()).rows).toHaveLength(50);
      // the last one takes it along
      await ask("bob", "canva_leave", {}, d, other.ws); expect(w.canva.knows("bob")).toBe(false);
    });
    it("a colleague's connection is no reason to stay, as long as nobody knows it to be the same account", async () => {
      trouble("GET /users/me", { status: 429, code: "too_many_requests" }); await connect("sue"); await connect(); await ask("bob", "canva_leave"); expect(w.canva.knows("bob")).toBe(false);
      trouble("GET /users/me", { status: 429, code: "too_many_requests" }); await connect(); await ask("bob", "canva_leave"); expect([w.canva.knows("bob"), w.canva.knows("sue")]).toEqual([false, true]); expect((await designs("sue")).rows).toHaveLength(50);
    });
    it("another account of their own, known to be another, isn't either", async () => {
      const other = await second();
      await connect("bob", "bea", other.ws); await connect(); await ask("bob", "canva_leave"); expect([w.canva.knows("bob"), w.canva.knows("bea")]).toEqual([false, true]);
    });
  });

  // ---------- their designs ----------
  describe("their designs", () => {
    beforeEach(async () => { await connect(); });
    it("the newest first, fifty at a time, and by the words in a name", async () => {
      const one = await designs(), two = await ask("bob", "canva_designs", { find: "", after: one.next }); expect([one.rows.length, two.rows.length, two.next]).toEqual([50, 10, null]);
      expect(one.rows.slice(0, 4).map((x) => [x.id, x.title, x.kind, x.pages])).toEqual([["DAFnews", "January news", "email", 1], ["DAFposter", "Open weekend poster", "picture", 3], ["DAFtwo", "Welcome, in two emails", "email", 2], ["DAFdoc", "What to say on the phone", "no", 1]]);
      expect(Object.keys(one.rows[0]).sort()).toEqual(["changedAt", "id", "kind", "look", "pages", "title"]); expect(one.rows[0].look).toMatch(/^https:\/\/document-export\.canva\.com\//); expect(Math.abs(Date.parse(one.rows[1].changedAt) - (w.time - DAY))).toBeLessThan(2_000);
      expect((await ask("bob", "canva_designs", { find: "  WEEK\n5  ", after: null })).rows.map((x: CanvaDesign) => x.title)).toEqual(["Timetable, week 5", "Timetable, week 50", "Timetable, week 51", "Timetable, week 52", "Timetable, week 53", "Timetable, week 54", "Timetable, week 55"]);
      expect(await ask("bob", "canva_designs", { find: 7, after: {} })).toMatchObject({ rows: expect.any(Array) }); expect((await ask("bob", "canva_designs", { find: "x".repeat(400) })).rows).toEqual([]); expect(await refused(ask("bob", "canva_designs", { find: "week", after: one.next }))).toBe("CRM_INVALID: That list is too old to go on with. Look again from the top.");
    });
    it("nothing Canva says about one is taken as it comes", async () => {
      const odd = (more: object) => { const real = d.fetch; return { ...d, fetch: (async (at: any, init: any) => { const r = await real(at, init); return String(at).includes("/designs?") ? new Response(JSON.stringify({ items: [{ id: "DAFodd", title: "Odd", design_types: ["custom"], updated_at: 1_700_000_000, ...more }, null, "x", { id: "../users/me" }] })) : r; }) as typeof fetch }; };
      const see = async (more: object) => (await designs("bob", odd(more))).rows, shown = { id: "DAFodd", title: "Odd", kind: "picture", pages: null, look: null, changedAt: "2023-11-14T22:13:20.000Z" };
      expect(await see({})).toEqual([shown]); for (const url of ["https://evil.example/x.png", "http://www.canva.com/x.png", "javascript:alert(1)", 7]) expect(await see({ thumbnail: { url } })).toEqual([shown]);
      expect(await see({ title: ` ${"long ".repeat(100)}` })).toEqual([{ ...shown, title: expect.stringMatching(/^long .{190,}…$/) }]); for (const title of [undefined, "", " \n ", 7, "\u200b"]) expect(await see({ title })).toEqual([{ ...shown, title: "Untitled design" }]);
      for (const page_count of [0, -1, 1.5, "3", null]) expect(await see({ page_count })).toEqual([shown]); for (const design_types of [undefined, "email", [], ["unknown"], ["presentation", "doc"]]) expect(await see({ design_types })).toEqual([shown]); for (const design_types of [["doc"], ["sheet"], ["sheet", "doc"]]) expect((await see({ design_types }))[0].kind).toBe("no"); expect((await see({ design_types: ["custom", "email"] }))[0].kind).toBe("email");
    });
    it("one of them as it is now", async () => { expect(await ask("bob", "canva_design", { design: "DAFposter" })).toMatchObject({ id: "DAFposter", title: "Open weekend poster", pages: 3 }); });
    /** Canva, saying what it never says. `asked`: whom, and what's to become of a redirect. */
    const odd = (says: () => Response, asked: string[] = []): CampaignDeps => ({ ...d, fetch: (async (at: any, init: any) => { asked.push(`${new URL(String(at)).hostname} ${init.redirect}`); return says(); }) as typeof fetch });
    it("an answer that sends us elsewhere isn't followed, with the token in our hand; and one without end isn't read to it", async () => {
      const asked: string[] = []; expect(await refused(designs("bob", odd(() => new Response(null, { status: 302, headers: { Location: "https://evil.example/" } }), asked)))).toMatch(/^UNKNOWN: Canva wouldn’t do that\./); expect(asked).toEqual(["api.canva.com manual"]);
      expect(await refused(designs("bob", odd(() => new Response(JSON.stringify({ items: [], more: "x".repeat(2_000_000) })))))).toBe(AWAY);
    });
    it("no name of a design leads anywhere else at Canva", async () => { const before = w.canva.calls.length; for (const design of ["../users/me", "a/b", "a?b", "a b", "", "x".repeat(51), 7, null, undefined, ["DAFnews"]]) for (const action of ["canva_design", "canva_export"]) expect(await refused(ask("bob", action, { design, pages: [1] }))).toBe("CRM_INVALID: Say which design."); expect(w.canva.calls).toHaveLength(before); });
    it.each<[string, CanvaNext, string]>([
      ["it's gone", { status: 404, code: "design_not_found" }, "CRM_NOT_FOUND: That design isn’t in Canva any more."], ["it's gone, by another name", { status: 404, code: "not_found" }, "CRM_NOT_FOUND: That design isn’t in Canva any more."],
      ["it isn't theirs", { status: 403, code: "permission_denied" }, "CRM_FORBIDDEN: Canva doesn’t let you have this design. Ask whoever made it to download it, then bring in the file."], ["we were let in for less", { status: 403, code: "missing_scope" }, NOT_CONNECTED],
      ["too fast", { status: 429, code: "too_many_requests", message: "Too many requests" }, "CRM_LIMIT: That’s a lot at once for Canva. Try again in a minute."], ["it's down", { status: 500, code: "internal_error" }, AWAY], ["no answer", "lost", AWAY], ["an error page", "page", AWAY],
      ["a name that every object has", { status: 400, code: "constructor" }, "UNKNOWN: Canva wouldn’t do that. Try again, or download the design in Canva and bring in the file."],
    ])("why not, and what to do: %s", async (_what, does, words) => { trouble("GET /designs/", does); expect(await refused(ask("bob", "canva_design", { design: "DAFnews" }))).toBe(words); });
  });

  // ---------- as a file ----------
  describe("as a file", () => {
    beforeEach(async () => { await connect(); });
    const make = (design: string, pages: unknown = [1], more: object = {}, dd = d) => ask<CanvaJob>("bob", "canva_export", { design, pages, ...more }, dd);
    const file = (job: string, n: unknown = 0, who = "bob", dd = d) => ask<Response>(who, "canva_file", { job, n }, dd), bytes = async (job: string, n = 0) => new Uint8Array(await (await file(job, n)).arrayBuffer()), wide = (b: Uint8Array) => b[18] * 256 + b[19];
    it("an email comes as its ZIP, one page of it", async () => {
      const j = await make("DAFtwo", [2]); expect(j).toEqual({ job: expect.any(String), ready: true, kind: "email", files: 1 }); expect(w.canva.formats).toEqual([{ type: "html_bundle", pages: [2] }]);
      const r = await file(j.job); expect([r.headers.get("content-type"), r.headers.get("cache-control"), r.headers.get("x-content-type-options")]).toEqual(["application/octet-stream", "no-store", "nosniff"]); expect([...new Uint8Array(await r.arrayBuffer()).subarray(0, 4)]).toEqual([0x50, 0x4b, 3, 4]);
    });
    it("anything else as a picture of each page, 1,200 across, in the order of the pages", async () => {
      const j = await make("DAFposter", [3, 1, 3]); expect(j).toEqual({ job: expect.any(String), ready: true, kind: "picture", files: 2 }); expect(w.canva.formats).toEqual([{ type: "png", export_quality: "regular", width: 1200, pages: [1, 3] }]);
      const two = [await bytes(j.job, 0), await bytes(j.job, 1)]; expect(two.map((b) => [...b.subarray(1, 4), wide(b), b.at(-1)])).toEqual([[80, 78, 71, 1200, 1], [80, 78, 71, 1200, 3]]);
    });
    it.each<["refused" | "failed" | "smaller", number]>([["refused", 1], ["failed", 2], ["smaller", 1]])("a free account doesn't enlarge it (%s): then as large as it was made", async (how, asked) => { w.canva.free = how; w.canva.designs[1].wide = 800; const j = await make("DAFposter"); expect(j).toMatchObject({ ready: true, files: 1 }); expect(w.canva.formats).toHaveLength(asked); expect(wide(await bytes(j.job))).toBe(800); });
    it("small ones to choose a page by: Canva's own addresses, for the page to show and not to keep", async () => {
      const j = await make("DAFposter", [1, 2, 3], { small: true }); expect(j).toMatchObject({ ready: true, files: 3, looks: [1, 2, 3].map((n) => expect.stringMatching(new RegExp(`^https://export-download\\.canva\\.com/job-\\d+/${n}\\?`))) }); expect(w.canva.formats).toEqual([{ type: "jpg", export_quality: "regular", quality: 60, width: 320, pages: [1, 2, 3] }]);
      // an email has none, and one that fails is no reason to stop: there are the numbers
      const none = { job: "", ready: true, kind: null, files: 0, looks: [] }; expect(await make("DAFtwo", [1, 2], { small: true })).toEqual(none); w.canva.fails.set("DAFposter", "internal_failure"); expect(await make("DAFposter", [1], { small: true })).toEqual(none); expect(w.canva.formats).toHaveLength(2);
    });
    it("which pages can't be, before anybody waits for it", async () => {
      const no = (design: string, pages: unknown) => refused(make(design, pages)), ONE = "CRM_INVALID: Choose one page. Each page is an email of its own.";
      expect(await no("DAFdoc", [1])).toBe("CRM_INVALID: Canva can’t turn this one into an email or a picture."); for (const pages of [[], [1, 2], null, "1"]) expect(await no("DAFtwo", pages)).toBe(ONE); expect(await no("DAFtwo", [3])).toBe(NO_PAGE);
      for (const pages of [[], [0], [-1], [1.5], ["1"], [1, 4], [501], null, { 0: 1 }]) expect(await no("DAFposter", pages)).toBe(NO_PAGE); expect(await no("DAFnotthere", [1])).toBe("CRM_NOT_FOUND: That design isn’t in Canva any more.");
      w.canva.designs[1].pages = 40; expect(await no("DAFposter", Array.from({ length: 31 }, (_, i) => i + 1))).toBe("CRM_INVALID: That’s more than 30 pages. Choose up to 30 at a time."); expect((await make("DAFposter", Array.from({ length: 30 }, (_, i) => i + 11))).files).toBe(30);
      w.canva.designs[1].only = [1, 2]; expect(await no("DAFposter", [2, 3])).toBe(NO_PAGE); expect((await make("DAFposter", [2])).files).toBe(1);
    });
    it("a slow one: it's waited for a little, then the app asks how it's going, and it's made once", async () => {
      w.canva.slow = 30_000; const began = w.time, j = await make("DAFnews"); expect(j).toEqual({ job: expect.any(String), ready: false, kind: "email", files: 0 }); expect(w.time - began).toBeLessThanOrEqual(8_000);
      let now = j, asked = 0; while (!now.ready && asked++ < 10) now = await ask("bob", "canva_export", { job: j.job }); expect(now).toEqual({ job: j.job, ready: true, kind: "email", files: 1 }); expect(asked).toBeLessThan(5); expect(w.canva.formats).toHaveLength(1); expect((await bytes(j.job)).length).toBeGreaterThan(100);
    });
    it("ready, and not one file for each page: that's no answer", async () => {
      const real = d.fetch, bad = (urls: unknown): CampaignDeps => ({ ...d, fetch: (async (at: any, init: any) => { const r = await real(at, init); if (!String(at).includes("/exports/")) return r; const { job } = await r.json(); return new Response(JSON.stringify({ job: job.status === "success" ? { ...job, urls } : job })); }) as typeof fetch });
      for (const urls of [[], ["https://export-download.canva.com/1"], "https://export-download.canva.com/1", undefined]) expect(await refused(make("DAFposter", [1, 2], {}, bad(urls)))).toBe(AWAY);
    });
    it("one that fails while the app is asking is made the other way too", async () => { w.canva.slow = 9_000; w.canva.free = "failed"; w.canva.designs[1].wide = 800; const j = await make("DAFposter", [2]); expect(j.ready).toBe(false); let now = await ask("bob", "canva_export", { job: j.job }); expect(now.job).not.toBe(j.job); while (!now.ready) now = await ask("bob", "canva_export", { job: now.job }); expect(wide(await bytes(now.job))).toBe(800); });
    it.each([["license_required", "CRM_RULE: Something in this design has to be paid for. Buy it in Canva, or swap it for something else, then try again.", 2], ["approval_required", "CRM_RULE: Your Canva team has to approve this design first. Ask for that in Canva, then try again.", 1], ["internal_failure", "UNAVAILABLE: Canva couldn’t make this one. Try again in a few minutes, or download the design in Canva and bring in the file.", 2], ["something_new", "UNKNOWN: Canva wouldn’t do that. Try again, or download the design in Canva and bring in the file.", 1]])("Canva can't make it: %s", async (why, words, asked) => { w.canva.fails.set("DAFposter", why).set("DAFnews", why); expect(await refused(make("DAFposter"))).toBe(words); expect(w.canva.formats).toHaveLength(asked); expect(await refused(make("DAFnews"))).toBe(words); expect(w.canva.formats).toHaveLength(asked + 1); });
    it.each<[string, CanvaNext, string]>([["a picture in it is broken", { status: 403, code: "permission_denied", message: "One or more of the resources in the design did not upload properly" }, "CRM_RULE: A picture or video in this design is broken, or isn’t there any more. Put it in again in Canva, or take it out, then try again."], ["as many as there are in a day", { status: 429, code: "too_many_requests", message: "Too many daily export requests for user" }, "CRM_LIMIT: That’s as much as Canva makes in a day. Try again tomorrow, or download the design in Canva and bring in the file."], ["no answer", "vanish", AWAY]])("Canva won't begin, and isn't asked again: %s", async (_what, does, words) => {
      trouble("POST /exports", does); expect(await refused(make("DAFposter"))).toBe(words); expect(w.canva.calls.filter((x) => x === "POST /exports")).toHaveLength(1);
    });
    it("a file is for whoever had it made, and for a day", async () => {
      const j = await make("DAFposter", [1, 2]); await connect("sue"); for (const n of [2, -1, 1.5, "0", null, 30, "constructor"]) expect(await refused(file(j.job, n))).toBe(GONE);
      expect(await refused(file(j.job, 0, "sue"))).toBe(GONE); expect(await refused(ask("sue", "canva_export", { job: j.job }))).toBe(GONE); expect(await refused(file(j.job, 0, "ann"))).toBe(NOT_CONNECTED);
      for (const job of ["", "nope", 7, null, ["x"], j.job.replace("wide", "constructor"), `${j.job}/../../users/me`, j.job.replace("job-", "../")]) for (const action of ["canva_export", "canva_file"]) expect(await refused(ask("bob", action, { job, n: 0 }))).toBe(GONE); expect(await refused(ask("ann", "canva_export", { job: "nope" }))).toBe(NOT_CONNECTED);
      w.pass(25 * HOUR); expect(await refused(file(j.job))).toBe(GONE);
    });
    it("a file that's somewhere else: followed within Canva, and never out of it", async () => {
      const j = await make("DAFposter"), to = (...next: (string | null)[]) => { let i = 0; w.canva.file = () => { const at = next[i++]; return at === undefined ? new Response("the file") : new Response(null, { status: 302, headers: at === null ? {} : { Location: at } }); }; w.canva.fetched = []; };
      to("https://media.canva.com/x"); expect(await refused(file(j.job))).toBe(LOST);       // (there's nothing there in this world)
      to("https://export-download.canva.com/a", "/b", "c"); expect(await (await file(j.job)).text()).toBe("the file"); expect(w.canva.fetched.slice(1)).toEqual(["https://export-download.canva.com/a", "https://export-download.canva.com/b", "https://export-download.canva.com/c"]);
      const before = w.requests.length, warned = w.warnings.length; for (const at of ["https://evil.example/x", "http://export-download.canva.com/x", "https://canva.com.evil.example/", "file:///etc/passwd", "https://169.254.169.254/latest", null]) { to(at); expect(await refused(file(j.job))).toBe(LOST); expect(w.canva.fetched).toHaveLength(1); }
      expect(w.requests).toHaveLength(before); expect(w.warnings.slice(warned)).toEqual(["evil.example", "export-download.canva.com", "canva.com.evil.example", "", "169.254.169.254", "nowhere"].map((x) => `campaigns: a file of Canva's is somewhere else${x && ` (${x})`}`));
      to(...Array(9).fill("https://export-download.canva.com/round")); expect(await refused(file(j.job))).toBe(LOST); expect(w.canva.fetched.length).toBeLessThan(6);
    });
    it("a file that's too big, whether it says so or not", async () => {
      const j = await make("DAFposter"), piece = new Uint8Array(MB), much = (n: number) => new ReadableStream<Uint8Array>({ pull(c) { if (n-- > 0) c.enqueue(piece); else c.close(); } });
      w.canva.file = () => new Response("x", { headers: { "content-length": String(21 * MB) } }); expect(await refused(file(j.job))).toBe(BIG);
      let left = 0; w.canva.file = () => new Response(new ReadableStream<Uint8Array>({ pull(c) { left++; c.enqueue(piece); } })); await expect(file(j.job).then((r) => r.arrayBuffer())).rejects.toThrow(/over 20 MB/); expect(left).toBeLessThan(26);
      w.canva.file = () => new Response(much(20)); expect((await (await file(j.job)).arrayBuffer()).byteLength).toBe(20 * MB);
    });
    it("a file that doesn't come", async () => { const j = await make("DAFposter"); for (const no of [() => new Response("no", { status: 403 }), () => new Response(null, { status: 204 }), () => { throw new TypeError("reset by https://export-download.canva.com/canva-address-job"); }]) { w.canva.file = no; expect(await refused(file(j.job))).toBe(LOST); } });
    it("goes on to a browser as it is", async () => {
      const j = await make("DAFposter"), post = (body: object) => door(new Request("https://ref.supabase.test/functions/v1/campaigns", { method: "POST", headers: { Authorization: "Bearer bob" }, body: JSON.stringify({ workspaceId: s.ws, ...body }) })), r = await post({ action: "canva_file", job: j.job, n: 0 });
      expect([r.status, r.headers.get("access-control-allow-origin"), r.headers.get("content-type")]).toEqual([200, "*", "application/octet-stream"]); expect(wide(new Uint8Array(await r.arrayBuffer()))).toBe(1200);
      const no = await post({ action: "canva_file", job: "nope", n: 0 }); expect([no.status, await no.json()]).toEqual([404, { error: "CRM_NOT_FOUND", message: "That file isn’t there any more. Try again." }]);
    });
  });

  // ---------- so often ----------
  it("so many, for one person, for a workspace, and for everybody together", async () => {
    await connect(); await connect("sue"); const make = (who = "bob") => ask(who, "canva_export", { design: "DAFnews", pages: [1] }), count = (what: string, n: number) => s.rows("update rate_limits set count = $1 where key = $2 returning key", n, `kanbo:mkt-canva-${what}`); await make(); const { bob } = s.people;
    expect((await s.rows("select key from rate_limits where key like 'kanbo:mkt-canva%' order by key")).map((r) => r.key)).toEqual([`canva-make:${bob}`, `canva-make:${s.ws}`, "canva-make:all", `canva-start:${bob}`, `canva-start:${s.people.sue}`, `canva:${bob}`].map((x) => `kanbo:mkt-${x}`).sort());
    const full = async (what: string, most: number, words: string, who = "bob") => { await count(what, most - 1); await make(who); const made = w.canva.formats.length; expect(await refused(make(who))).toBe(`CRM_LIMIT: ${words}`); expect(w.canva.formats).toHaveLength(made); await count(what, 1); };
    await full(`make:${bob}`, 40, "That’s a lot of designs in a few minutes. Try again in 10 minutes."); await full(`make:${s.ws}`, 300, "That’s 300 from Canva today, the most there are for a workspace. Try again tomorrow, or download the design in Canva and bring in the file.", "sue"); await full("make:all", 4_500, "Kanbo has had as much from Canva as it can in a day. Try again tomorrow, or download the design in Canva and bring in the file.", "sue");
    await s.rows("update rate_limits set count = 120 where key = $1", `kanbo:mkt-canva:${bob}`); const before = w.canva.calls.length; expect(await refused(designs())).toBe("CRM_LIMIT: That’s a lot at once. Wait a minute, then go on."); expect(w.canva.calls).toHaveLength(before); w.pass(MINUTE); expect((await designs()).rows).toHaveLength(50);
    await count(`start:${bob}`, 20); expect(await refused(ask("bob", "canva_start"))).toMatch(/^CRM_LIMIT: That’s a lot of tries in a few minutes\. Try again in \d+ minutes\.$/);
    const { job } = await make(), file = () => ask<Response>("bob", "canva_file", { job, n: 0 }); await (await file()).arrayBuffer(); await count(`file:${bob}`, 100); const asked = w.canva.calls.length; expect(await refused(file())).toBe("CRM_LIMIT: That’s a lot of files in a few minutes. Try again in 10 minutes."); expect(w.canva.calls).toHaveLength(asked);
  });

  // ---------- without Canva's keys ----------
  it("until Canva knows Kanbo: nothing is asked of it, and the app is told there's nothing to connect", async () => {
    await connect(); const before = w.canva.calls.length, none = w.campaigns(pg, { canva: null }); expect(await ask("bob", "canva", {}, none)).toEqual({ ready: false, connected: false, name: null });
    for (const [action, more] of [["canva_start", {}], ["canva_finish", { state: "x".repeat(43), code: "x" }], ["canva_designs", {}], ["canva_design", { design: "DAFnews" }], ["canva_export", { design: "DAFnews", pages: [1] }], ["canva_file", { job: "x", n: 0 }]] as const) expect(await refused(ask("bob", action, more, none))).toBe("NOT_READY: Canva can’t be connected yet. Bring in a file from Canva instead.");
    expect((await door(new Request("https://ref.supabase.test/functions/v1/campaigns/callback?code=a&state=b"), none)).status).toBe(404); expect(await canvaLine(none)).toMatchObject({ ok: null, detail: expect.stringMatching(/^Not set up, and that’s fine/) }); expect(w.canva.calls).toHaveLength(before);
    expect(await ask("bob", "canva_leave", {}, none)).toBeNull(); expect(await row()).toBeUndefined();
  });
  it.each<[string, CanvaNext | null, boolean | null, RegExp]>([["they work", null, true, /^Canva knows our keys\./], ["they work, and only the token is no good", { status: 401, code: "invalid_access_token", message: "Token couldn't be introspected" }, true, /^Canva knows our keys\./], ["they don't", { status: 401, code: "invalid_access_token", message: "Client secret is invalid for OC-test" }, false, /^Canva doesn’t know our keys\..*CANVA_CLIENT_SECRET.*CANVA_CLIENT_ID/], ["one is empty", { status: 400, code: "invalid_field" }, false, /doesn’t know our keys/], ["no answer", "lost", null, /^Canva didn’t answer\./], ["busy", { status: 429, code: "too_many_requests" }, null, /didn’t answer/]])("whether Kanbo's keys work is asked without anybody's account: %s", async (_what, does, ok, detail) => {
    if (does) trouble("/oauth/introspect", does); const line = await canvaLine(d); said.push(JSON.stringify(line)); expect(line).toEqual({ ok, what: "People can connect their Canva", detail: expect.stringMatching(detail) }); expect(w.canva.calls).toEqual(["POST /oauth/introspect"]);
  });
});
