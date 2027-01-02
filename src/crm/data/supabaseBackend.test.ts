/* The real backend's edges: what errors say, a CRM that isn't set up, the edge function, and what realtime leaves out.
   (What it asks the database, and what comes back, is checked against the real migration in supabaseBackend.pglite.test.ts.) */
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const aiRefused = vi.hoisted(() => vi.fn());
vi.mock("../../lib/agreements", async (real) => ({ ...await real<object>(), aiRefused }));
import { NoteChanged, WorkflowChanged, type LiveEvent } from "./backend";
import { timeZone } from "./engine";
import { NEEDS_SETUP } from "./remoteFunction";
import { fromRow, isoTime, toError, toRow } from "./remoteRows";
import { createSupabaseBackend } from "./supabaseBackend";

type Reply = { data: unknown; error: unknown; status?: number };
const WS = "22222222-0000-4000-8000-000000000001", ME = "33333333-0000-4000-8000-000000000001", OBJ = "44444444-0000-4000-8000-000000000001", REC = "55555555-0000-4000-8000-000000000001", ATTR = "66666666-0000-4000-8000-000000000001";
const ROW = { id: REC, workspace_id: WS, object_id: OBJ, name: "Acorn", values: { a: 1 }, comms: null, logo_url: null, created_at: "2026-12-01T09:00:00+00:00", created_by: ME, created_source: "person", updated_at: "2026-12-01T09:00:00.12+00:00" };

/** A client that answers from `replies` by table, function or "bucket …", and keeps what it was asked. */
function fake(replies: Record<string, Reply | ((asked: unknown[][]) => Reply | Promise<Reply>)> = {}, session: object | null = { access_token: "token", user: { id: ME } }) {
  const asked: { what: string; ops: unknown[][] }[] = [], handlers: { event: string; table: string; run: (p: unknown) => void }[] = [];
  let status: (s: string) => void = () => {};
  const answer = async (what: string, ops: unknown[][]) => { const r = replies[what]; return (typeof r === "function" ? await r(ops) : r) ?? { data: [], error: null }; };
  const query = (what: string, first: unknown[][] = []) => {
    const ops = first, it = { what, ops };
    asked.push(it);
    const q: Record<string, unknown> = { then: (a: (v: unknown) => unknown, b: (e: unknown) => unknown) => answer(what, ops).then(a, b) };
    for (const op of ["select", "insert", "update", "upsert", "delete", "eq", "gt", "gte", "lt", "in", "is", "or", "contains", "order", "limit", "range", "single", "maybeSingle"]) q[op] = (...a: unknown[]) => { ops.push([op, ...a]); return q; };
    return q;
  };
  const ch = { on: (_: string, f: { event: string; table: string }, run: (p: unknown) => void) => { handlers.push({ ...f, run }); return ch; }, subscribe: (cb: (s: string) => void) => { status = cb; return ch; } };
  const client = { auth: { getSession: async () => ({ data: { session } }) }, from: (t: string) => query(t), rpc: (n: string, a: unknown) => query(n, [["args", a]]), channel: vi.fn(() => ch), removeChannel: vi.fn(async () => "ok"),
    storage: { from: (bucket: string) => ({ upload: async (path: string, _file: Blob, how: object) => query(`bucket ${bucket}`, [["upload", path, how]]), getPublicUrl: (path: string) => ({ data: { publicUrl: `https://db.example/public/${bucket}/${path}` } }) }) } };
  const b = createSupabaseBackend(client as unknown as SupabaseClient);
  return { b, client, asked, live: (table: string, eventType: string, p: object) => handlers.filter((h) => h.table === table && h.event === eventType).forEach((h) => h.run({ eventType, ...p })), status: (s: string) => status(s) };
}
/** enough of a workspace to open */
const HOME = {
  workspace_members: { data: [{ user_id: ME, name: "Una", email: "una@studio.example", role: "owner" }], error: null }, workspaces: { data: [{ owner_id: ME }], error: null },
  crm_settings: { data: [{ workspace_id: WS, record_creation: "selective", create_companies: true, protected_list: [], block_list: [], unsubscribe_text: "", currency: "GBP" }], error: null },
  crm_objects: { data: [{ id: OBJ, workspace_id: WS, slug: "companies", singular: "Company", plural: "Companies", kind: "standard", enabled: true, position: 0, access: { workspace: 2, members: {} } }], error: null },
  crm_attributes: { data: [{ id: ATTR, workspace_id: WS, object_id: OBJ, list_id: null, slug: "size", title: "Size", type: "number", config: {}, position: 0 }], error: null },
};
let fetched: { url: string; init?: RequestInit }[] = [];
let answerFetch: (url: string, init?: RequestInit) => Response | Promise<Response>;
const json = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status });
beforeEach(() => { fetched = []; answerFetch = () => json({}, 404); vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => { fetched.push({ url, init }); return answerFetch(url, init); }); });
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("rows", () => {
  it("times always read the same, so they sort as text", () => {
    expect(["2026-12-01T09:00:00+00:00", "2026-12-01 09:00:00.12+00", "2026-12-01T09:00:00.123456Z"].map(isoTime)).toEqual(["2026-12-01T09:00:00.000000Z", "2026-12-01T09:00:00.120000Z", "2026-12-01T09:00:00.123456Z"]);
    expect(isoTime("not a time")).toBe("not a time");
  });
  it("go to the app's names and back, leaving what's inside a value alone", () => {
    expect(fromRow({ old_value: { some_key: 1 }, when_filter: null, to_addrs: ["a"], workspace_id: WS })).toEqual({ old: { some_key: 1 }, when: null, to: ["a"], workspaceId: WS });
    expect(toRow({ id: "x", workspaceId: "w", createdAt: "t", objectId: OBJ, when: { join: "and", items: [] }, name: undefined, enabled: false }, ["enabled"])).toEqual({ object_id: OBJ, when_filter: { join: "and", items: [] } });
  });
});

describe("what errors say", () => {
  const says = (e: unknown, status?: number) => { const x = toError(e, status); return [x.code, x.message]; };
  it("the database's own refusals come through whole", () => {
    expect(says({ code: "KB068", message: "That’s as much as a new account can add in a day." }, 400)).toEqual(["CRM_LIMIT", "That’s as much as a new account can add in a day."]);
    const e = toError({ code: "P0001", message: "CRM_UNIQUE Domains “acorn.example” is already on Acorn.", details: `{"attributeId":"${ATTR}","recordId":"${REC}"}` });
    expect(e).toMatchObject({ code: "CRM_UNIQUE", message: "Domains “acorn.example” is already on Acorn.", detail: { attributeId: ATTR, recordId: REC } });
  });
  it("a CRM that isn't there yet is NOT_READY, however the API puts it", () => {
    for (const code of ["PGRST202", "PGRST205", "42P01"]) expect(says({ code, message: "x" })[0]).toBe("NOT_READY");
    expect(says({ message: "" }, 404)[0]).toBe("NOT_READY");
  });
  it("everything else is a plain sentence too, never the database's words", () => {
    expect(says({ message: "TypeError: Failed to fetch" })[0]).toBe("OFFLINE");
    expect(says({ code: "42501", message: "new row violates row-level security policy for table \"crm_views\"" })[0]).toBe("CRM_FORBIDDEN");
    expect(says({ code: "PGRST301", message: "JWT expired" })).toEqual(["CRM_FORBIDDEN", "You've been signed out. Reload the page and sign in again."]);
    for (const code of ["42501", "23505", "23503", "23514", "57014", "XX000"]) expect(says({ code, message: "duplicate key value violates unique constraint \"crm_x_pkey\"" })[1]).not.toMatch(/constraint|violates|crm_/);
  });
  it("name the field when only its id came", async () => {
    const t = fake({ ...HOME, crm_save_records: { data: null, error: { code: "P0001", message: "CRM_INVALID “lots” isn’t a number.", details: `{"attributeId":"${ATTR}"}` } } });
    await t.b.boot(WS);
    await expect(t.b.saveRecords(OBJ, [{ id: REC, values: { [ATTR]: "lots" } }])).rejects.toMatchObject({ code: "CRM_INVALID", message: "Size: “lots” isn’t a number.", detail: { attributeId: ATTR } });
  });
});

describe("opening", () => {
  it("before the database update is run: NOT_READY", async () => {
    const t = fake({ ...HOME, crm_start: { data: null, error: { code: "PGRST202", message: "Could not find the function" }, status: 404 } });
    await expect(t.b.boot(WS)).rejects.toMatchObject({ code: "NOT_READY" });
  });
  it("signed out, and a guest, are told so", async () => {
    await expect(fake(HOME, null).b.boot(WS)).rejects.toMatchObject({ code: "CRM_FORBIDDEN", message: expect.stringContaining("signed out") });
    const t = fake({ ...HOME, workspaces: { data: [{ owner_id: null }], error: null }, workspace_members: { data: [{ user_id: ME, name: "Gus", email: "g@x.example", role: "guest" }], error: null } });
    await expect(t.b.boot(WS)).rejects.toMatchObject({ code: "CRM_FORBIDDEN" });
  });
  it("somebody who joined with another account than the one invited goes by their account's address (0066)", async () => {
    const t = fake({ ...HOME, workspace_members: { data: [{ user_id: ME, name: "Una", email: "una@studio.example", role: "owner" }, { user_id: "u-ada", name: "", email: "ana@acme.example", role: "member" }, { user_id: "u-bo", name: "Bo", email: "bo@acme.example", role: "member" }], error: null },
      profiles: { data: [{ id: "u-ada", first_name: null, last_name: null, email: "ada@people.example", avatar_url: null }], error: null } });
    const { members } = await t.b.boot(WS);
    expect(members.filter((m) => m.id !== ME).map((m) => [m.name, m.email])).toEqual([["ada", "ada@people.example"], ["Bo", "bo@acme.example"]]);
  });
  it("a sign-in that can't be renewed without a connection isn't a sign-out", async () => {
    const t = fake(HOME);
    t.client.auth.getSession = (async () => ({ data: { session: null }, error: { name: "AuthRetryableFetchError", message: "Failed to fetch" } })) as never;
    await expect(t.b.boot(WS)).rejects.toMatchObject({ code: "OFFLINE" });
  });
  it("tries a read once more when the answer is lost", async () => {
    let n = 0;
    const t = fake({ ...HOME, crm_objects: () => (++n === 1 ? { data: null, error: { message: "TypeError: Failed to fetch" } } : HOME.crm_objects) });
    expect((await t.b.boot(WS)).objects).toHaveLength(1);
    expect(n).toBe(2);
  });
});

describe("Campaigns, in the CRM's own opening", () => {
  const marked = (campaigns: boolean) => ({ ...HOME, crm_settings: { ...HOME.crm_settings, data: [{ ...HOME.crm_settings.data[0], campaigns }] }, mkt_settings: { data: [{ enabled: true }], error: null } }), on = marked(true);
  const asks = (t: ReturnType<typeof fake>) => t.asked.filter((a) => a.what === "mkt_settings").length;
  it("is there where it's switched on, and isn't where it's off or somebody may not see it", async () => {
    const t = fake(on);
    expect((await t.b.boot(WS)).campaigns).toBe(true);
    expect(t.asked.find((a) => a.what === "mkt_settings")!.ops).toEqual([["select", "enabled"], ["eq", "workspace_id", WS]]);
    expect((await fake({ ...on, mkt_settings: { data: [{ enabled: false }], error: null } }).b.boot(WS)).campaigns).toBe(false);
  });
  it("is only asked about where the settings are marked, so nobody without it makes a request more", async () => {
    const off = fake(marked(false)); expect((await off.b.boot(WS)).campaigns).toBe(false); expect(asks(off)).toBe(0);
    const t = fake(marked(true)), boot = await t.b.boot(WS); expect(boot.campaigns).toBe(true); expect(asks(t)).toBe(1);
    expect((await fake({ ...marked(true), mkt_settings: { data: [], error: null } }).b.boot(WS)).campaigns).toBe(false);      // (it's on, and not for them: row-level security gives them no row)
    // the mark is Kanbo's own business: the app's settings are the ones it names
    expect(Object.keys(boot.settings)).not.toEqual(expect.arrayContaining(["campaigns"])); expect(boot.settings).toMatchObject({ currency: "GBP", recordCreation: "selective" });
  });
  it("a database from before 0063 has no mark, so nobody asks what would only fail", async () => {
    const t = fake({ ...HOME, mkt_settings: { data: null, error: { code: "PGRST205", message: "Could not find the table" }, status: 404 } });
    expect((await t.b.boot(WS)).campaigns).toBe(false); expect(asks(t)).toBe(0);
  });
  it("can't stop the CRM opening, whatever goes wrong with it", async () => {
    vi.useFakeTimers();
    const wrong: [string, () => Reply | Promise<Reply>][] = [
      ["a table PostgREST hasn't heard of", () => ({ data: null, error: { code: "PGRST205", message: "Could not find the table" }, status: 404 })],
      ["not allowed", () => ({ data: null, error: { code: "42501", message: "permission denied for table mkt_settings" }, status: 403 })],
      ["the answer lost, twice", () => ({ data: null, error: { message: "TypeError: Failed to fetch" } })],
      ["a request that falls over", () => { throw new Error("boom"); }],
      ["an answer that makes no sense", () => ({ data: null, error: null })],
      ["no answer, ever", () => new Promise<Reply>(() => {})],
    ];
    for (const [what, reply] of wrong) {
      const t = fake({ ...on, mkt_settings: reply });
      let boot: { campaigns?: boolean; objects: unknown[] } | null = null;
      void t.b.boot(WS).then((b) => { boot = b; });
      await vi.advanceTimersByTimeAsync(1600);
      expect(boot, what).toMatchObject({ campaigns: false, objects: [{ id: OBJ }] });
    }
  });
  it("answers late: the CRM is open by then, and looks again", async () => {
    vi.useFakeTimers();
    let answer: (r: Reply) => void = () => {};
    const t = fake({ ...on, mkt_settings: () => new Promise<Reply>((r) => { answer = r; }) }), got: LiveEvent[] = [], off = t.b.subscribe(WS, (e) => got.push(e));
    const open = async () => { const b = t.b.boot(WS); await vi.advanceTimersByTimeAsync(1600); return (await b).campaigns; };
    expect(await open()).toBe(false);
    answer({ data: [{ enabled: true }], error: null });
    await vi.advanceTimersByTimeAsync(1);
    expect(got.filter((e) => e.type === "schema")).toHaveLength(1);
    // slow again: it goes by the last answer, and an answer that says the same isn't told
    expect(await open()).toBe(true);
    answer({ data: [{ enabled: true }], error: null });
    await vi.advanceTimersByTimeAsync(1);
    expect(got.filter((e) => e.type === "schema")).toHaveLength(1);
    off();
  });
  it("stays while a later look at it fails", async () => {
    let ok = true;
    const t = fake({ ...on, mkt_settings: () => (ok ? { data: [{ enabled: true }], error: null } : { data: null, error: { code: "XX000", message: "down" } }) });
    expect((await t.b.boot(WS)).campaigns).toBe(true);
    ok = false;
    expect((await t.b.boot(WS)).campaigns).toBe(true);
  });
});

describe("Campaigns", () => {
  const CAMPAIGN = { id: 7, kind: "once", name: "News", updatedAt: "2026-12-01T09:00:00.120000Z" };
  /** the `campaigns` function, there or not; `crm` never is */
  const up = (reply: (body: Record<string, unknown>) => Response) => { answerFetch = (url, init) => (url.endsWith("/functions/v1/campaigns?action=ping") ? json({ ok: true }) : url.endsWith("/functions/v1/campaigns") ? reply(JSON.parse(String(init!.body))) : json({}, 404)); };

  it("a database from before it says so in its own words, not the CRM's", async () => {
    const gone = { data: null, error: { code: "PGRST202", message: "Could not find the function public.mkt_setup(p_ws) in the schema cache" }, status: 404 };
    const t = fake({ ...HOME, mkt_setup: gone, mkt_save_audience: gone });
    await t.b.boot(WS);
    for (const p of [t.b.mktSetup(), t.b.mktSaveAudience({ name: "Leeds", kind: "list", rules: null })]) await expect(p).rejects.toMatchObject({ code: "NOT_READY", message: "Campaigns isn’t switched on yet. Kanbo is still finishing its setup." });
  });
  it("a look is asked again when its answer is lost, a change never is", async () => {
    const lost = { data: null, error: { message: "TypeError: Failed to fetch" } };
    const t = fake({ ...HOME, mkt_setup: lost, mkt_import: lost }), times = (what: string) => t.asked.filter((a) => a.what === what).length;
    await t.b.boot(WS);
    await expect(t.b.mktSetup()).rejects.toMatchObject({ code: "OFFLINE" });
    await expect(t.b.mktImport(3, 0, [{ email: "ada@acme.example" }])).rejects.toMatchObject({ code: "OFFLINE" });
    expect([times("mkt_setup"), times("mkt_import")]).toEqual([2, 1]);
  });
  it("somebody else's change is told apart from everything else that can go wrong", async () => {
    const t = fake({ ...HOME, mkt_save_campaign: { data: null, error: { code: "P0001", message: "CRM_CONFLICT Somebody else has changed this since you opened it." } } });
    await t.b.boot(WS);
    await expect(t.b.mktSaveCampaign(7, { name: "News" }, "2026-12-01T09:00:00Z")).rejects.toMatchObject({ code: "CRM_CONFLICT", message: "Somebody else has changed this since you opened it." });
    up(() => json({ error: "CRM_CONFLICT", message: "Somebody changed it while you were looking. Check it again." }, 409));
    await expect(t.b.mktSchedule({ id: 7, basedOn: "x", sendAt: null, stopAt: null, expected: 3 })).rejects.toMatchObject({ code: "CRM_CONFLICT", message: "Somebody changed it while you were looking. Check it again." });
  });
  it("the time a campaign was read goes back untouched, to the last figure", async () => {
    const at = "2026-12-01T09:00:00.123456+00:00", t = fake({ ...HOME, mkt_campaign: { data: { ...CAMPAIGN, updatedAt: at }, error: null }, mkt_save_campaign: { data: { id: 7, updatedAt: at }, error: null } });
    await t.b.boot(WS);
    const c = await t.b.mktCampaign(7);
    expect(c.updatedAt).toBe(at);
    await t.b.mktSaveCampaign(7, { subject: "Hello" }, c.updatedAt);
    expect(t.asked[t.asked.length - 1]).toEqual({ what: "mkt_save_campaign", ops: [["args", { p_ws: WS, p_id: 7, p: { subject: "Hello" }, p_based_on: at }]] });
  });
  it("words still being saved when somebody moves to another workspace go where they belong", async () => {
    const OTHER = "22222222-0000-4000-8000-000000000002", t = fake({ ...HOME, mkt_campaign: { data: CAMPAIGN, error: null }, mkt_campaigns_page: { data: [{ ...CAMPAIGN, id: 8 }], error: null }, mkt_save_campaign: { data: { id: 9, updatedAt: "x" }, error: null } });
    const homes = () => t.asked.filter((a) => a.what === "mkt_save_campaign").map((a) => (a.ops[0]![1] as { p_ws: string }).p_ws);
    await t.b.boot(WS);
    await t.b.mktCampaign(7); await t.b.mktCampaigns(); await t.b.mktSaveCampaign(null, { name: "New" }, null);
    await t.b.boot(OTHER);
    for (const id of [7, 8, 9]) await t.b.mktSaveCampaign(id, { name: "Late" }, null);
    await t.b.mktSaveCampaign(null, { name: "New here" }, null);
    expect(homes()).toEqual([WS, WS, WS, WS, OTHER]);
  });

  it("what reaches Amazon goes through its own function, with its own address and words", async () => {
    const said: Record<string, unknown>[] = [];
    up((body) => { said.push(body); return json({ ok: true, result: body.action === "preferences_link" ? { url: "https://app.example/unsubscribe?m=1" } : { did: body.action } }); });
    const t = fake(HOME);
    expect((await t.b.boot(WS)).functions).toBe(false);                 // the CRM's own isn't there, and that's its own business
    const ask = { id: 7, basedOn: "x", sendAt: null, stopAt: "2026-12-05T09:00:00Z", expected: 120 };
    expect(await t.b.mktCheck(7)).toEqual({ did: "check" });
    await t.b.mktSchedule(ask); await t.b.mktTest(7, ["ada@acme.example"]); await t.b.mktTest(7, ["ada@acme.example"], 12);
    await t.b.mktAddDomain("news.northwind.example"); await t.b.mktCheckDomain(1); expect(await t.b.mktRemoveDomain(1)).toBeUndefined();
    expect(await t.b.mktPreferencesLink(5)).toBe("https://app.example/unsubscribe?m=1");
    await t.b.mktPump();
    const all = { workspaceId: WS, timeZone: timeZone() };
    expect(said).toEqual([
      { action: "check", id: 7, ...all }, { action: "schedule", ...ask, ...all }, { action: "test", id: 7, to: ["ada@acme.example"], as: null, ...all }, { action: "test", id: 7, to: ["ada@acme.example"], as: 12, ...all },
      { action: "domain_add", domain: "news.northwind.example", ...all }, { action: "domain_check", id: 1, ...all }, { action: "domain_remove", id: 1, ...all }, { action: "preferences_link", contactId: 5, ...all }, { action: "pump", ...all },
    ]);
  });
  it("somebody's own Canva goes through it too, and only an address at Canva is ever opened", async () => {
    const said: Record<string, unknown>[] = []; let url: unknown = "https://www.canva.com/api/oauth/authorize?state=x";
    up((body) => { said.push(body); return json({ ok: true, result: body.action === "canva_start" ? { url } : body.action === "canva_leave" ? null : { did: body.action } }); });
    const t = fake(HOME); await t.b.boot(WS);
    expect(await t.b.mktCanva()).toEqual({ did: "canva" }); expect(await t.b.mktCanvaStart()).toBe(url); expect(await t.b.mktCanvaFinish("s", "c")).toEqual({ did: "canva_finish" });
    await t.b.mktCanvaDesigns({}); await t.b.mktCanvaDesigns({ find: "news", after: "RkFG" }); expect(await t.b.mktCanvaDesign("DAFexample01")).toEqual({ did: "canva_design" });
    await t.b.mktCanvaExport({ design: "DAFexample01", pages: [1, 3], small: true }); await t.b.mktCanvaExport({ job: "j" }); expect(await t.b.mktCanvaLeave()).toBeUndefined();
    const all = { workspaceId: WS, timeZone: timeZone() };
    expect(said).toEqual([
      { action: "canva", ...all }, { action: "canva_start", ...all }, { action: "canva_finish", state: "s", code: "c", ...all }, { action: "canva_designs", find: "", after: null, ...all }, { action: "canva_designs", find: "news", after: "RkFG", ...all },
      { action: "canva_design", design: "DAFexample01", ...all }, { action: "canva_export", design: "DAFexample01", pages: [1, 3], small: true, ...all }, { action: "canva_export", job: "j", ...all }, { action: "canva_leave", ...all },
    ]);
    for (url of ["javascript:alert(1)", "https://www.canva.com.evil.example/", "https://evil.example/https://www.canva.com/", "https://notcanva.com/", "https://www.canva.com@evil.example/", "http://www.canva.com/", null, undefined]) {
      await expect(t.b.mktCanvaStart()).rejects.toMatchObject({ code: "UNKNOWN", message: "Canva couldn’t be opened. Try again." });
    }
  });
  it("a file comes through as it is, or why not in words, and half of one is none", async () => {
    const t = fake(HOME); await t.b.boot(WS);
    const zip = new Uint8Array([0x50, 0x4b, 3, 4, 255, 0, 10]), asked: Record<string, unknown>[] = [];
    up((body) => { asked.push(body); return new Response(zip, { headers: { "Content-Type": "application/octet-stream" } }); });
    const got = await t.b.mktCanvaFile("job-1", 2); expect([got.size, got.type, new Uint8Array(await got.arrayBuffer())]).toEqual([7, "application/octet-stream", zip]); expect(asked).toEqual([{ action: "canva_file", job: "job-1", n: 2, workspaceId: WS, timeZone: timeZone() }]);
    up(() => json({ error: "CRM_NOT_FOUND", message: "That file isn’t there any more." }, 404)); await expect(t.b.mktCanvaFile("j", 0)).rejects.toMatchObject({ code: "CRM_NOT_FOUND", message: "That file isn’t there any more." });
    up(() => new Response("<html>", { status: 502 })); await expect(t.b.mktCanvaFile("j", 0)).rejects.toMatchObject({ code: "UNKNOWN", message: "That didn't work. Try again in a moment." });
    up(() => new Response(new ReadableStream({ start(c) { c.enqueue(zip); }, pull(c) { c.error(new TypeError("terminated")); } }))); await expect(t.b.mktCanvaFile("j", 0)).rejects.toMatchObject({ code: "UNKNOWN", message: "Only part of Canva’s file arrived. Try again. If it happens again, make the design smaller in Canva first." });
    const away = fake(HOME); answerFetch = () => json({}, 404); await away.b.boot(WS); await expect(away.b.mktCanvaFile("j", 0)).rejects.toMatchObject({ code: "NOT_READY" });
  });
  it("half an answer isn't a yes: nobody's told that it was sent when we can't know", async () => {
    const t = fake(HOME); await t.b.boot(WS);
    for (const cut of ['{"ok":true,"result":{"send', "", "<html>"]) { up(() => new Response(cut, { status: 200 })); await expect(t.b.mktSchedule({ id: 7, basedOn: "x", sendAt: null, stopAt: null, expected: 120 })).rejects.toMatchObject({ code: "UNKNOWN", message: "Only part of an answer came back, so we can’t say whether that worked. Look before you try again." }); }
  });
  it("while that function isn't there, writing works and sending says why it can't; watching one says nothing", async () => {
    const t = fake({ ...HOME, mkt_campaign: { data: CAMPAIGN, error: null } });
    await t.b.boot(WS);
    expect(await t.b.mktCampaign(7)).toEqual(CAMPAIGN);
    for (const p of [t.b.mktCheck(7), t.b.mktTest(7, ["ada@acme.example"]), t.b.mktAddDomain("news.northwind.example")]) await expect(p).rejects.toMatchObject({ code: "NOT_READY", message: expect.stringContaining("Sending isn’t switched on yet") });
    await expect(t.b.mktPump()).resolves.toBeUndefined();
    up(() => json({ error: "CRM_FORBIDDEN", message: "no" }, 403));
    await expect(t.b.mktPump()).resolves.toBeUndefined();
  });

  describe("pictures", () => {
    const file = (bytes: number[], type: string, size = 100) => new Blob([new Uint8Array([...bytes, ...Array<number>(Math.max(0, size - bytes.length)).fill(0)])], { type });
    const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], JPG = [0xff, 0xd8, 0xff, 0xe0], GIF = [0x47, 0x49, 0x46, 0x38, 0x39, 0x61], BUCKET = "bucket campaign-images";
    it("are kept under the workspace by a name of ours, as what they are and not what they say they are", async () => {
      const t = fake({ ...HOME, [BUCKET]: { data: { path: "x" }, error: null } });
      await t.b.boot(WS);
      for (const [bytes, says, ext, mime] of [[PNG, "image/png", "png", "image/png"], [JPG, "image/jpeg", "jpg", "image/jpeg"], [GIF, "image/gif", "gif", "image/gif"], [PNG, "image/jpeg", "png", "image/png"], [JPG, "", "jpg", "image/jpeg"]] as const) {
        const url = await t.b.mktUploadPicture(file([...bytes], says), "Ada Marsh's passport.png"), [, path, how] = t.asked[t.asked.length - 1]!.ops[0]! as [string, string, object];
        expect(path).toMatch(new RegExp(`^${WS}/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\\.${ext}$`));
        expect(how).toEqual({ contentType: mime, cacheControl: "31536000" });
        expect(url).toBe(`https://db.example/public/campaign-images/${path}`);
      }
    });
    it("the same picture is the same address each time, whatever it's called, and that it's there already is no trouble", async () => {
      let there = false; const t = fake({ ...HOME, [BUCKET]: () => (there ? { data: null, error: { message: "The resource already exists", statusCode: "409" } } : { data: { path: "x" }, error: null }) });
      await t.b.boot(WS); const first = await t.b.mktUploadPicture(file(PNG, "image/png"), "hero.png"); there = true;
      expect(await t.b.mktUploadPicture(file(PNG, ""), "other.png", true)).toBe(first); expect(first).toBe(`https://db.example/public/campaign-images/${WS}/a41fe4cc-4412-07c8-a9e5-0956119f2f26.png`);         // (its SHA-256, the first half)
      expect(await t.b.mktUploadPicture(file(PNG, "image/png", 101), "hero.png")).not.toBe(first);
      // (it goes where they were, though they've opened another workspace since)
      const going = t.b.mktUploadPicture(file(PNG, "image/png"), "hero.png"), gone = t.b.boot(OBJ).catch(() => {}); expect(await going).toBe(first); await gone;
    });
    it("no other kind, whatever it's called, and none over 5 MB; nothing is sent to find out", async () => {
      const t = fake(HOME);
      await t.b.boot(WS);
      const heic = [0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63], webp = [0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50], svg = [...new TextEncoder().encode("<svg onload=x>")];
      for (const [bytes, type] of [[heic, "image/jpeg"], [webp, "image/webp"], [svg, "image/svg+xml"], [svg, "image/png"], [[], "image/png"]] as [number[], string][]) await expect(t.b.mktUploadPicture(file(bytes, type, bytes.length), "a.jpg")).rejects.toMatchObject({ code: "CRM_INVALID", message: expect.stringContaining("PNG, JPEG or GIF") });
      await expect(t.b.mktUploadPicture(file(PNG, "image/png", 5 * 1024 * 1024 + 1), "a.png")).rejects.toMatchObject({ code: "CRM_LIMIT", message: expect.stringContaining("5 MB") });
      await expect(fake({ ...HOME, [BUCKET]: { data: {}, error: null } }).b.boot(WS)).resolves.toBeTruthy();
      expect(t.asked.some((a) => a.what === BUCKET)).toBe(false);
    });
    it("say what went wrong", async () => {
      for (const [message, code] of [["Bucket not found", "NOT_READY"], ["new row violates row-level security policy", "CRM_FORBIDDEN"], ["The object exceeded the maximum allowed size", "CRM_LIMIT"], ["Failed to fetch", "OFFLINE"], ["Internal", "UNKNOWN"]]) {
        const t = fake({ ...HOME, [BUCKET]: { data: null, error: { message } } });
        await t.b.boot(WS);
        await expect(t.b.mktUploadPicture(file(PNG, "image/png"), "a.png"), message).rejects.toMatchObject({ code, message: expect.not.stringMatching(/row-level|bucket|object/i) });
      }
    });
  });
});

describe("the function", () => {
  const up = (reply: (body: Record<string, unknown>) => Response) => { answerFetch = (url, init) => (url.endsWith("?action=ping") ? json({ ok: true }) : reply(JSON.parse(String(init!.body)))); };

  it("not deployed: email says it isn't switched on, without a signed-in request that would only fail", async () => {
    const t = fake(HOME);
    expect(await t.b.boot(WS)).toMatchObject({ functions: false, ai: false });
    await expect(t.b.sendEmail({ mailboxId: "m", to: ["a@b.example"], subject: "s", body: "b" })).rejects.toMatchObject({ code: "NOT_READY", message: NEEDS_SETUP });
    expect(fetched.every((f) => f.url.endsWith("?action=ping") && !f.init?.headers && !f.init?.method)).toBe(true);
  });

  it("slow to wake: the CRM opens without it, and looks again once it answers", async () => {
    vi.useFakeTimers();
    let wake: (r: Response) => void = () => {};
    answerFetch = () => new Promise((r) => { wake = r; });
    const t = fake(HOME), got: LiveEvent[] = [], off = t.b.subscribe(WS, (e) => got.push(e));
    const opening = t.b.boot(WS);
    await vi.advanceTimersByTimeAsync(1600);
    expect((await opening).functions).toBe(false);
    wake(json({ ok: true }));
    await vi.advanceTimersByTimeAsync(0);
    expect(got).toEqual([{ type: "schema" }]);
    expect((await t.b.boot(WS)).functions).toBe(true);
    off();
  });
  it("never answers: given up on after ten seconds, then asked again", async () => {
    vi.useFakeTimers();
    answerFetch = (_url, init) => new Promise((_, no) => { init?.signal?.addEventListener("abort", () => no(new DOMException("Aborted", "AbortError"))); });
    const t = fake(HOME), got: LiveEvent[] = [], off = t.b.subscribe(WS, (e) => got.push(e)), opening = t.b.boot(WS);
    await vi.advanceTimersByTimeAsync(1600);
    await opening;
    // changing the setup meanwhile isn't held up by it again
    let open = false;
    void t.b.boot(WS).then(() => { open = true; });
    await vi.advanceTimersByTimeAsync(50);
    expect(open).toBe(true);
    await vi.advanceTimersByTimeAsync(10_100);
    answerFetch = () => json({ ok: true });
    expect((await t.b.boot(WS)).functions).toBe(false); // the last answer, at once…
    await vi.advanceTimersByTimeAsync(0);
    expect(got).toContainEqual({ type: "schema" });      // …and a fresh one as soon as it comes
    expect((await t.b.boot(WS)).functions).toBe(true);
    off();
  });

  it("deployed: the action, its arguments and the session go together, and the result comes back", async () => {
    let got: Record<string, unknown> = {};
    up((body) => { got = body; return json({ ok: true, result: { id: "o1", status: "queued" } }); });
    const t = fake(HOME);
    expect((await t.b.boot(WS)).functions).toBe(true);
    expect(await t.b.sendMass({ mailboxId: "m", subject: "s", body: "b" }, [REC])).toEqual({ id: "o1", status: "queued" });
    expect(got).toEqual({ action: "sendMass", workspaceId: WS, mailboxId: "m", subject: "s", body: "b", recordIds: [REC], timeZone: timeZone() });
    const call = fetched[fetched.length - 1]!;
    expect(call.init).toMatchObject({ method: "POST", headers: { Authorization: "Bearer token" } });
    expect(fetched.filter((f) => f.url.endsWith("ping"))).toHaveLength(1); // asked once
  });

  it("says whether AI can be used: taken as yes until it says no, and looked at again once a key could be there", async () => {
    vi.useFakeTimers();
    let ping: () => Response = () => json({ ok: true });          // one from before it could say
    answerFetch = (url) => (url.endsWith("?action=ping") ? ping() : json({ ok: true, result: null }));
    expect(await fake(HOME).b.boot(WS)).toMatchObject({ functions: true, ai: true });
    ping = () => json({ ok: true, ai: false });
    const t = fake(HOME), got: LiveEvent[] = [], off = t.b.subscribe(WS, (e) => got.push(e)), again = async () => { await vi.advanceTimersByTimeAsync(6 * 60_000); got.length = 0; const b = await t.b.boot(WS); await vi.advanceTimersByTimeAsync(10); return b; };
    expect(await t.b.boot(WS)).toMatchObject({ functions: true, ai: false });
    ping = () => json({}, 503);                                   // a look that fails says nothing: email is still there
    expect(await again()).toMatchObject({ functions: true, ai: false });
    ping = () => json({ ok: true, ai: true });
    await again();
    expect(await t.b.boot(WS)).toMatchObject({ functions: true, ai: true });
    const asked = fetched.filter((f) => f.url.endsWith("ping")).length;
    ping = () => json({ ok: true, ai: false });
    expect(await again()).toMatchObject({ functions: true, ai: true });
    expect(fetched.filter((f) => f.url.endsWith("ping"))).toHaveLength(asked);
    off();
  });
  it("tells the screens when AI is switched on", async () => {
    vi.useFakeTimers();
    let ai = false;
    answerFetch = (url) => (url.endsWith("?action=ping") ? json({ ok: true, ai }) : json({ ok: true, result: null }));
    const t = fake(HOME), got: LiveEvent[] = [], off = t.b.subscribe(WS, (e) => { if (e.type === "schema") got.push(e); });
    expect((await t.b.boot(WS)).ai).toBe(false);
    t.status("SUBSCRIBED");
    ai = true;
    await vi.advanceTimersByTimeAsync(8 * 60_000);
    expect(got).toEqual([{ type: "schema" }]);
    expect((await t.b.boot(WS)).ai).toBe(true);
    off();
  });

  it("looks at how things are set up once a minute while it can't hear of a change, and not once it can, nor in a hidden tab", async () => {
    vi.useFakeTimers();
    const t = fake(HOME), got: LiveEvent[] = [], seen = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    await t.b.boot(WS);
    const off = t.b.subscribe(WS, (e) => { if (e.type === "schema") got.push(e); }), looks = async (minutes: number) => { got.length = 0; await vi.advanceTimersByTimeAsync(minutes * 60_000); return got.length; };
    expect(await looks(2)).toBe(2);            // never got through
    t.status("SUBSCRIBED");
    expect(await looks(3)).toBe(0);
    t.status("CHANNEL_ERROR");                 // lost
    expect(await looks(2)).toBe(2);
    seen.mockReturnValue("hidden");
    expect(await looks(2)).toBe(0);
    seen.mockReturnValue("visible"); t.status("SUBSCRIBED");
    expect(await looks(2)).toBe(0);
    off(); t.status("CHANNEL_ERROR");
    expect(await looks(2)).toBe(0);
    seen.mockRestore();
  });

  it("its refusals keep their code, words and field", async () => {
    const t = fake(HOME);
    const refusals: [Response, object][] = [
      [json({ error: "CRM_LIMIT", message: "You've sent 400 today." }, 429), { code: "CRM_LIMIT", message: "You've sent 400 today." }],
      [json({ error: "LIMIT", message: "That's today's AI used up." }, 429), { code: "CRM_LIMIT", message: "That's today's AI used up." }],
      [json({ error: "RECONNECT", message: "Connect Gmail again." }, 400), { code: "UNKNOWN", message: "Connect Gmail again." }],
      [json({ error: "UNAUTHORIZED", message: "You've been signed out." }, 401), { code: "CRM_FORBIDDEN", message: "You've been signed out." }],
      [json({ error: "CRM_INVALID", message: "“x” isn't a number.", detail: { attributeId: ATTR } }, 400), { code: "CRM_INVALID", message: "Size: “x” isn't a number.", detail: { attributeId: ATTR } }],
      [new Response("<html>", { status: 502 }), { code: "UNKNOWN", message: "That didn't work. Try again in a moment." }],
    ];
    up(() => refusals[0]![0]);
    await t.b.boot(WS);
    for (const [res, want] of refusals) { up(() => res); await expect(t.b.ask([{ role: "user", text: "Hi" }])).rejects.toMatchObject(want); }
    answerFetch = () => { throw new TypeError("Failed to fetch"); };
    await expect(t.b.ask([])).rejects.toMatchObject({ code: "OFFLINE" });
  });

  it("the phone app says that it is one, so the server can look for that person's yes to the AI; a browser says nothing of it", async () => {
    const said: unknown[] = [], w = window as { Capacitor?: unknown };
    up((body) => { said.push(body.from); return json({ ok: true, result: "Nobody yet." }); });
    const t = fake(HOME); await t.b.boot(WS);
    await t.b.ask([{ role: "user", text: "Hi" }]);
    w.Capacitor = { isNativePlatform: () => true, getPlatform: () => "android" };
    try { await t.b.ask([{ role: "user", text: "Hi" }]); } finally { delete w.Capacitor; }
    expect(said).toEqual([undefined, "phone"]);
    // refused for want of that yes: the app looks at its switch again. Any other refusal is none of its business
    up(() => json({ error: "CRM_FORBIDDEN", message: "You don't have access to that." }, 403)); await expect(t.b.ask([])).rejects.toMatchObject({ code: "CRM_FORBIDDEN" }); expect(aiRefused).not.toHaveBeenCalled();
    up(() => json({ error: "CRM_FORBIDDEN", message: "Kanbo’s AI needs your yes", detail: { why: "ai_consent" } }, 403)); await expect(t.b.ask([])).rejects.toMatchObject({ message: "Kanbo’s AI needs your yes" }); expect(aiRefused).toHaveBeenCalledTimes(1);
  });

  it("runs what's due on opening, every two minutes, and never while the tab is hidden", async () => {
    vi.useFakeTimers();
    const ran: string[] = [];
    up((body) => { ran.push(String(body.action)); return json({ ok: true, result: {} }); });
    const t = fake(HOME), got: LiveEvent[] = [], seen = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    await t.b.boot(WS);
    const off = t.b.subscribe(WS, (e) => got.push(e));
    await vi.advanceTimersByTimeAsync(3000);
    expect(ran).toEqual(["pump"]);
    expect(got).toEqual([{ type: "automation" }]);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(ran).toHaveLength(2);
    seen.mockReturnValue("hidden");
    await vi.advanceTimersByTimeAsync(240_000);
    expect(ran).toHaveLength(2);
    seen.mockReturnValue("visible");
    off();
    await vi.advanceTimersByTimeAsync(240_000);
    expect(ran).toHaveLength(2);
    seen.mockRestore();
  });

  it("its no is passed on, with nobody waiting for it: the team's CRM may have closed (0069). Nothing else that goes wrong there is", async () => {
    vi.useFakeTimers(); let says = () => json({ error: "CRM_FORBIDDEN", message: "The CRM is for this workspace's own team." }, 403); up(() => says());
    const t = fake(HOME), got: LiveEvent[] = []; await t.b.boot(WS); const off = t.b.subscribe(WS, (e) => got.push(e)); await vi.advanceTimersByTimeAsync(3000);
    expect(got).toEqual([{ type: "doubt", refused: expect.objectContaining({ code: "CRM_FORBIDDEN" }) }]);
    got.length = 0; says = () => json({ error: "UNKNOWN", message: "no" }, 500); await vi.advanceTimersByTimeAsync(120_000); expect(got.filter((e) => e.type === "doubt")).toEqual([]); off();
  });
  it("and so is a delete that found nothing to delete: it may be there, in a CRM that's closed", async () => {
    const t = fake({ ...HOME, crm_notes: { data: [], error: null }, crm_files: { data: [], error: null } }), got: LiveEvent[] = []; await t.b.boot(WS); const off = t.b.subscribe(WS, (e) => got.push(e));
    await t.b.deleteNote(REC); expect(got.filter((e) => e.type === "doubt")).toHaveLength(1); await t.b.deleteFile(REC); expect(got.filter((e) => e.type === "doubt")).toHaveLength(2); off();
    const u = fake({ ...HOME, crm_notes: { data: [{ id: REC }], error: null } }), heard: LiveEvent[] = []; await u.b.boot(WS); const stop = u.b.subscribe(WS, (e) => heard.push(e)); await u.b.deleteNote(REC); expect(heard.some((e) => e.type === "doubt")).toBe(false); stop();
  });

  it("a task a workflow puts in another of Kanbo's projects shows up by itself, as the CRM's own do; others' don't set anything off", async () => {
    vi.useFakeTimers();
    const own = "77777777-0000-4000-8000-000000000001", other = "77777777-0000-4000-8000-000000000002", none = "77777777-0000-4000-8000-000000000003";
    const flow = (id: string, published: object | null) => ({ id, workspace_id: WS, name: id, enabled: true, published, created_at: "2026-01-01T00:00:00Z" });
    const t = fake({ ...HOME, crm_settings: { ...HOME.crm_settings, data: [{ ...HOME.crm_settings.data[0], tasks_project_id: own }] }, crm_projects: { data: [{ id: other, name: "Onboarding", emoji: "🚀" }], error: null },
      crm_workflows: { data: [flow("a", { blocks: { x: { id: "x", type: "create_task", config: { title: "Call", projectId: other } }, y: { id: "y", type: "delay", config: {} } } }), flow("b", null)], error: null } }), got: LiveEvent[] = [];
    await t.b.boot(WS);
    expect(await t.b.taskProjects()).toEqual([{ id: other, name: "Onboarding", emoji: "🚀" }]);
    expect(t.asked.find((x) => x.what === "crm_projects")!.ops).toEqual([["args", { p_ws: WS }]]);
    const off = t.b.subscribe(WS, (e) => { if (e.type === "record_side") got.push(e); });
    await vi.advanceTimersByTimeAsync(10);
    const added = async (project_id: string) => { got.length = 0; t.live("tasks", "INSERT", { new: { id: `t-${project_id}`, project_id } }); await vi.advanceTimersByTimeAsync(1000); return got.length; };
    expect([await added(own), await added(other), await added(none)]).toEqual([1, 1, 0]);
    off();
  });

  it("and soon after a change, when a workflow is on", async () => {
    vi.useFakeTimers();
    const ran: string[] = [];
    up((body) => { ran.push(String(body.action)); return json({ ok: true, result: {} }); });
    const t = fake({ ...HOME, crm_workflows: { data: [{ id: "w", workspace_id: WS, name: "W", enabled: true, published: { blocks: {} }, created_at: "2026-01-01T00:00:00Z" }], error: null }, crm_save_records: { data: { saved: [ROW], related: [] }, error: null } });
    await t.b.boot(WS);
    const off = t.b.subscribe(WS, () => {});
    await vi.advanceTimersByTimeAsync(20_000);
    ran.length = 0;
    await t.b.saveRecords(OBJ, [{ id: REC, values: {} }]);
    await t.b.saveRecords(OBJ, [{ id: REC, values: {} }]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(ran).toEqual(["pump"]); // once for both
    off();
  });
});

describe("a workflow's runs", () => {
  it("are counted and cancelled all together, by the server", async () => {
    const sent: Record<string, unknown>[] = [];
    answerFetch = (_url, init) => { sent.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>); return json({ ok: true, result: { runs: 3 } }); };
    const t = fake(HOME);
    await t.b.boot(WS);
    expect([await t.b.runsGoing("w"), await t.b.cancelRuns("w")]).toEqual([3, 3]);
    expect(sent.filter((x) => x.action === "cancelRuns")).toEqual([expect.objectContaining({ workspaceId: WS, id: "w", count: true }), expect.not.objectContaining({ count: true })]);
  });
  it("are everybody's to see only where every object and list is", async () => {
    let open: string[] = [WS];
    const t = fake({ ...HOME, crm_open_workspaces: () => ({ data: open, error: null }) });
    await t.b.boot(WS);
    expect(await t.b.seesRuns()).toBe(true);
    open = ["22222222-0000-4000-8000-000000000009"];
    expect(await t.b.seesRuns()).toBe(false);
  });
});

describe("opened while nobody could say who's signed in (no signal, and the sign-in had run out)", () => {
  it("hears everyone else's changes from the moment that's known again, over one connection", async () => {
    vi.useFakeTimers();
    const t = fake(HOME, null), session = { access_token: "token", user: { id: ME } };
    let tell: (event: string, now: object | null) => void = () => {};
    Object.assign(t.client.auth, { onAuthStateChange: (cb: typeof tell) => { tell = cb; return { data: { subscription: { unsubscribe() {} } } }; } });
    const off = t.b.subscribe(WS, () => {});
    tell("INITIAL_SESSION", null); await vi.advanceTimersByTimeAsync(10); expect(t.client.channel).not.toHaveBeenCalled();
    tell("TOKEN_REFRESHED", session); expect(t.client.channel).not.toHaveBeenCalled(); // (not from inside the sign-in's own work)
    await vi.advanceTimersByTimeAsync(10); expect(t.client.channel).toHaveBeenCalledTimes(1);
    tell("TOKEN_REFRESHED", session); await vi.advanceTimersByTimeAsync(10); expect(t.client.channel).toHaveBeenCalledTimes(1);
    off();
  });
});

describe("a workflow two people have open", () => {
  const FLOW = "88888888-0000-4000-8000-000000000001", at = (s: number) => `2026-12-01T09:00:0${s}.120000Z`;
  const row = (s: number, more: object = {}) => ({ id: FLOW, workspace_id: WS, name: "Greeter", description: "", draft: { trigger: { type: "manual", config: {} }, first: null, blocks: {} }, published: null, version: 0, enabled: false, created_by: ME, created_at: at(0), updated_at: at(s), ...more });
  const heard = async (rows: () => object[], updated: (ops: unknown[][]) => object[] = () => []) => {
    vi.useFakeTimers();
    const t = fake({ ...HOME, crm_workflows: (ops) => ({ data: ops[0]![0] === "update" ? updated(ops) : rows(), error: null }) }), got: LiveEvent[] = [];
    await t.b.boot(WS);
    const off = t.b.subscribe(WS, (e) => { got.push(e); });
    await vi.advanceTimersByTimeAsync(10);
    t.status("SUBSCRIBED");
    const reads = () => t.asked.filter((a) => a.what === "crm_workflows" && a.ops.some((o) => o[0] === "in")).length;
    const tells = async (s: number, more: object = {}, event = "UPDATE") => { t.live("crm_workflows", event, { new: event === "DELETE" ? {} : { id: FLOW, workspace_id: WS, updated_at: at(s), ...more }, old: { id: FLOW } }); };
    return { ...t, got, off, reads, tells, wait: () => vi.advanceTimersByTimeAsync(1000) };
  };
  it("is saved by one request that asks for the version it was drawn on, and never over a newer one", async () => {
    let now = row(1);
    const t = await heard(() => [now], (ops) => (ops.some((o) => o[1] === "updated_at" && o[2] === now.updated_at) ? [now = row(2, { draft: { first: "mine" } })] : []));
    expect(await t.b.saveWorkflow({ id: FLOW, draft: { first: "mine" } as never, basedOn: at(1) })).toMatchObject({ id: FLOW, updatedAt: at(2) });
    const sent = t.asked.filter((a) => a.what === "crm_workflows" && a.ops[0]![0] === "update");
    expect(sent[0]!.ops.slice(0, 3)).toEqual([["update", { draft: { first: "mine" } }], ["eq", "id", FLOW], ["eq", "updated_at", at(1)]]);
    await expect(t.b.saveWorkflow({ id: FLOW, draft: { first: "late" } as never, basedOn: at(1) })).rejects.toHaveProperty("workflow", expect.objectContaining({ id: FLOW, draft: { first: "mine" }, updatedAt: at(2) }));
    await expect(t.b.saveWorkflow({ id: FLOW, draft: { first: "late" } as never, basedOn: at(1) })).rejects.toBeInstanceOf(WorkflowChanged);
    // one that's only theirs to look at: nothing has changed, and nothing was saved
    now = row(3); const looking = await heard(() => [now]);
    await expect(looking.b.saveWorkflow({ id: FLOW, draft: { first: "mine" } as never, basedOn: at(3) })).rejects.toMatchObject({ code: "CRM_FORBIDDEN" });
    t.off(); looking.off();
  });
  it("shows a teammate's changes as they're saved: only that one is read, however many arrive together", async () => {
    let now = row(1); const t = await heard(() => [now]);
    now = row(4, { draft: { first: "theirs" } });
    for (const s of [2, 3, 4]) void t.tells(s);
    await t.wait();
    expect(t.got).toEqual([{ type: "workflow", workflow: expect.objectContaining({ id: FLOW, draft: { first: "theirs" }, updatedAt: at(4) }) }]);
    expect(t.reads()).toBe(1);
    // turned on, published or gone: the whole model, as that decides what a change sets off
    t.got.length = 0; now = row(5, { enabled: true, version: 1 }); void t.tells(5); await t.wait();
    void t.tells(0, {}, "DELETE");
    expect(t.got).toEqual([{ type: "schema" }, { type: "schema" }]);
    t.off();
  });
  it("isn't read again after a save made here", async () => {
    let now = row(1); const t = await heard(() => [now], () => [now = row(2)]);
    await t.b.saveWorkflow({ id: FLOW, draft: {} as never, basedOn: at(1) });
    void t.tells(2); await t.wait();
    expect([t.reads(), t.got]).toEqual([0, []]);
    t.off();
  });
});

describe("a note two people are writing in", () => {
  const NOTE = "77777777-0000-4000-8000-000000000001", from = "2026-12-01T09:00:00.120000Z", row = { id: NOTE, workspace_id: WS, record_id: REC, linked_ids: [], title: "Call", body: [{ id: "b1", type: "p", spans: [{ text: "Theirs" }] }], text: "Theirs", pinned: false, created_by: ME, created_at: from, updated_at: "2026-12-01T09:00:05.5+00:00" };
  const save = (t: ReturnType<typeof fake>) => t.b.saveNote({ id: NOTE, text: "Mine", basedOn: from });
  it("is saved by one request, which itself asks for the version the words were written on: nothing is looked at first", async () => {
    const t = fake({ ...HOME, crm_notes: { data: [{ ...row, text: "Mine", body: null }], error: null } });
    await t.b.boot(WS);
    expect(await save(t)).toMatchObject({ id: NOTE, text: "Mine", updatedAt: "2026-12-01T09:00:05.500000Z" });
    const asked = t.asked.filter((a) => a.what === "crm_notes");
    expect(asked).toHaveLength(1);
    expect(asked[0]!.ops.slice(0, 3)).toEqual([["update", { text: "Mine" }], ["eq", "id", NOTE], ["eq", "updated_at", from]]);
  });
  it("and isn't saved over a newer one: what's there now comes back", async () => {
    const t = fake({ ...HOME, crm_notes: (ops) => ({ data: ops[0]![0] === "update" ? [] : [row], error: null }) });
    await t.b.boot(WS);
    await expect(save(t)).rejects.toBeInstanceOf(NoteChanged);
    await expect(save(t)).rejects.toMatchObject({ note: { id: NOTE, text: "Theirs", updatedAt: "2026-12-01T09:00:05.500000Z" } });
  });
  it("one that's only for reading says so", async () => {
    const t = fake({ ...HOME, crm_notes: (ops) => ({ data: ops[0]![0] === "update" ? [] : [{ ...row, updated_at: from }], error: null }) });
    await t.b.boot(WS);
    await expect(save(t)).rejects.toMatchObject({ code: "CRM_FORBIDDEN" });
  });
});

describe("a run's emails", () => {
  it("are asked for by id, a hundred at a time, and only in this workspace", async () => {
    const t = fake({ ...HOME, crm_outbox: (ops: unknown[][]) => ({ data: (ops.find((o) => o[0] === "in")![2] as string[]).slice(0, 1).map((id) => ({ id, status: "queued", send_at: "2026-12-27T09:00:00+00:00" })), error: null }) });
    await t.b.boot(WS);
    const ids = Array.from({ length: 150 }, (_, i) => `id-${i}`);
    expect((await t.b.outbox({ ids })).map((o) => [o.id, o.status])).toEqual([["id-0", "queued"], ["id-100", "queued"]]);
    const asked = t.asked.filter((a) => a.what === "crm_outbox").map((a) => a.ops);
    expect(asked.map((ops) => (ops.find((o) => o[0] === "in")![2] as string[]).length)).toEqual([100, 50]);
    expect(asked.every((ops) => ops.some((o) => o[0] === "eq" && o[1] === "workspace_id" && o[2] === WS))).toBe(true);
    expect(await t.b.outbox({ ids: [] })).toEqual([]);
  });
});

describe("realtime", () => {
  const open = async (replies = {}) => { const t = fake({ ...HOME, ...replies }), got: LiveEvent[] = [], back = vi.fn(); await t.b.boot(WS); const off = (t.b.subscribe as (w: string, cb: (e: LiveEvent) => void, o: object) => () => void)(WS, (e) => got.push(e), { onReconnect: back }); await vi.waitFor(() => expect(t.client.channel).toHaveBeenCalled()); return { ...t, got, back, off }; };
  const later = () => new Promise((r) => setTimeout(r, 80));

  it("a burst is one event", async () => {
    const t = await open();
    for (let i = 0; i < 20; i++) t.live("crm_records", "UPDATE", { new: { ...ROW, id: REC.slice(0, -2) + String(10 + i) }, old: {} });
    await later();
    expect(t.got).toHaveLength(1);
    expect(t.got[0]).toMatchObject({ type: "records", objectId: OBJ, deleted: [] });
    expect((t.got[0] as { upserted: unknown[] }).upserted).toHaveLength(20);
    t.off();
  });

  it("a message without its big columns is read again rather than taken as empty", async () => {
    const t = await open({ crm_records: (ops: unknown[][]) => ({ data: ops.some((o) => o[0] === "in") ? [ROW] : [], error: null }) });
    const { values: _v, ...bare } = ROW;
    t.live("crm_records", "UPDATE", { new: bare, old: {} });
    await later();
    expect(t.got).toMatchObject([{ type: "records", upserted: [{ id: REC, values: { a: 1 } }] }]);
    t.off();
  });

  it("someone else's deletions, in a workspace that isn't open, say nothing here", async () => {
    const t = await open();
    t.live("crm_records", "DELETE", { old: { id: "never-seen" }, new: {} });
    t.live("crm_attributes", "DELETE", { old: { id: "never-seen" }, new: {} });
    t.live("crm_comments", "DELETE", { old: { id: "never-seen" }, new: {} });
    await later();
    expect(t.got).toEqual([]);
    t.live("crm_attributes", "DELETE", { old: { id: ATTR }, new: {} });
    expect(t.got).toEqual([{ type: "schema" }]);
    t.off();
  });

  it("coming back after a drop asks for a fresh look; the first connection doesn't", async () => {
    const t = await open();
    t.status("SUBSCRIBED");
    expect(t.back).not.toHaveBeenCalled();
    t.status("CHANNEL_ERROR"); t.status("SUBSCRIBED");
    expect(t.back).toHaveBeenCalledTimes(1);
    t.off();
    t.status("CHANNEL_ERROR"); t.status("SUBSCRIBED");
    expect(t.back).toHaveBeenCalledTimes(1);
  });
});

describe("everyone in a sequence", () => {
  it("however many there are, newest first: 1,000 is only what one request gives", async () => {
    const row = (i: number) => ({ id: `66666666-0000-4000-8000-${String(i).padStart(12, "0")}`, workspace_id: WS, sequence_id: OBJ, record_id: REC, status: "active", created_at: new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString() });
    const rows = Array.from({ length: 2300 }, (_, i) => row(i)), some = (ops: unknown[][]) => { const at = ops.find((o) => o[0] === "range") as [string, number, number] | undefined, desc = ops.some((o) => o[0] === "order" && (o[2] as { ascending?: boolean } | undefined)?.ascending === false), list = desc ? [...rows].reverse() : rows; return at ? list.slice(at[1], Math.min(at[2] + 1, at[1] + 1000)) : list.slice(0, 1000); };
    const t = fake({ ...HOME, crm_enrollments: (ops) => ({ data: some(ops), error: null }) });
    await t.b.boot(WS);
    const got = await t.b.enrollments({ sequenceId: OBJ });
    expect(got).toHaveLength(2300);
    expect([got[0].id, got[2299].id]).toEqual([rows[2299].id, rows[0].id]);
    expect(t.asked.filter((a) => a.what === "crm_enrollments").every((a) => a.ops.some((o) => o[0] === "eq" && o[1] === "sequence_id" && o[2] === OBJ))).toBe(true);
  });
});

describe("a delete as the page closes", () => {
  it("goes as a request the browser finishes by itself, with the person's sign-in", async () => {
    const t = fake(HOME);
    await t.b.boot(WS);
    fetched = [];
    t.b.deleteOnLeave!("record", null, [REC]);
    t.b.deleteOnLeave!("entry", OBJ, [REC]);
    expect(fetched.map((f) => [f.url.replace(/^.*\/rest/, "/rest"), JSON.parse(String(f.init!.body))])).toEqual([
      ["/rest/v1/rpc/crm_delete_records", { p_ws: WS, p_ids: [REC] }], ["/rest/v1/rpc/crm_delete_entries", { p_list: OBJ, p_ids: [REC] }]]);
    expect(fetched[0]!.init).toMatchObject({ method: "POST", keepalive: true, headers: { Authorization: "Bearer token" } });
  });
  it("so does anything else deleted then: what was waiting behind an Undo is sent before the page has gone, not after asking who's signed in", async () => {
    const t = fake(HOME);
    await t.b.boot(WS);
    fetched = []; t.asked.length = 0;
    answerFetch = () => json([{ id: REC }]);
    window.dispatchEvent(new Event("pagehide"));
    const waits = [t.b.deleteFile(REC), t.b.deleteNote(REC), t.b.deleteComment(REC), t.b.deleteActivity(REC), t.b.deleteTask(REC), t.b.deleteNotices(Array.from({ length: 150 }, (_, i) => `n${i}`))];
    // (said before any of them is waited for: there's no later)
    expect(fetched.map((f) => `${f.init!.method} ${f.url.replace(/^.*\/rest\/v1\//, "").replace(/n\d+(,n\d+)*/, "…")}`)).toEqual([
      `DELETE crm_files?id=eq.${REC}&select=id`, `DELETE crm_notes?id=eq.${REC}&select=id`, `DELETE crm_comments?id=eq.${REC}&select=id`, "POST rpc/crm_delete_activity", "POST rpc/crm_delete_task",
      ...Array(2).fill(`DELETE crm_notices?workspace_id=eq.${WS}&user_id=eq.${ME}&id=in.(…)&select=id`)]);
    expect(fetched.every((f) => f.init!.keepalive && (f.init!.headers as Record<string, string>).Authorization === "Bearer token")).toBe(true);
    await Promise.all(waits);
    expect(t.asked.filter((q) => q.ops.some(([op]) => op === "delete"))).toEqual([]);
    // brought back by the Back button, it asks the ordinary way again, and a refusal is still a refusal
    window.dispatchEvent(new Event("pageshow"));
    fetched = [];
    await t.b.deleteNote(REC);
    expect([fetched.length, t.asked[t.asked.length - 1]!.what]).toEqual([0, "crm_notes"]);
    window.dispatchEvent(new Event("pagehide"));
    answerFetch = () => json({ code: "P0001", message: "CRM_FORBIDDEN Only whoever logged this, or an admin, can change it.", details: "{}" }, 400);
    await expect(t.b.deleteActivity(REC)).rejects.toMatchObject({ code: "CRM_FORBIDDEN", message: "Only whoever logged this, or an admin, can change it." });
    window.dispatchEvent(new Event("pageshow"));
  });
  it("so does a change that was still being saved", async () => {
    const t = fake(HOME);
    await t.b.boot(WS);
    fetched = [];
    t.b.saveOnLeave!("record", OBJ, [{ id: REC, values: { [ATTR]: "won" } }]);
    t.b.saveOnLeave!("entry", OBJ, [{ id: REC, position: 5 }], "import");
    expect(fetched.map((f) => [f.url.replace(/^.*\/rest/, "/rest"), JSON.parse(String(f.init!.body))])).toEqual([
      ["/rest/v1/rpc/crm_save_records", { p_ws: WS, p_object: OBJ, p_rows: [{ id: REC, values: { [ATTR]: "won" } }], p_source: "person" }],
      ["/rest/v1/rpc/crm_save_entries", { p_list: OBJ, p_rows: [{ id: REC, position: 5 }], p_source: "import" }]]);
    expect(fetched[1]!.init).toMatchObject({ method: "POST", keepalive: true, headers: { Authorization: "Bearer token" } });
  });
});

describe("importing", () => {
  it("goes 200 rows at a time, and the row numbers carry on", async () => {
    const t = fake({ ...HOME, crm_upsert_records: (ops) => ({ data: ((ops[0]![1] as { p_rows: unknown[] }).p_rows).map((_, row) => ({ row, id: REC, outcome: "created" })), error: null }) });
    await t.b.boot(WS);
    const out = await t.b.upsertRecords(OBJ, null, "create", Array.from({ length: 450 }, () => ({ values: {} })));
    expect(t.asked.filter((a) => a.what === "crm_upsert_records").map((a) => (a.ops[0]![1] as { p_rows: unknown[] }).p_rows.length)).toEqual([200, 200, 50]);
    expect(out.map((r) => r.row)).toEqual(Array.from({ length: 450 }, (_, i) => i));
  });
});
