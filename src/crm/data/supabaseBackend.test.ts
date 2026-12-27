/* The real backend's edges: what errors say, a CRM that isn't set up, the edge function, and what realtime leaves out.
   (What it asks the database, and what comes back, is checked against the real migration in supabaseBackend.pglite.test.ts.) */
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NoteChanged, WorkflowChanged, type LiveEvent } from "./backend";
import { timeZone } from "./engine";
import { NEEDS_SETUP } from "./remoteFunction";
import { fromRow, isoTime, toError, toRow } from "./remoteRows";
import { createSupabaseBackend } from "./supabaseBackend";

type Reply = { data: unknown; error: unknown; status?: number };
const WS = "22222222-0000-4000-8000-000000000001", ME = "33333333-0000-4000-8000-000000000001", OBJ = "44444444-0000-4000-8000-000000000001", REC = "55555555-0000-4000-8000-000000000001", ATTR = "66666666-0000-4000-8000-000000000001";
const ROW = { id: REC, workspace_id: WS, object_id: OBJ, name: "Acorn", values: { a: 1 }, comms: null, logo_url: null, created_at: "2026-12-01T09:00:00+00:00", created_by: ME, created_source: "person", updated_at: "2026-12-01T09:00:00.12+00:00" };

/** A client that answers from `replies` by table or function, and keeps what it was asked. */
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
  const client = { auth: { getSession: async () => ({ data: { session } }) }, from: (t: string) => query(t), rpc: (n: string, a: unknown) => query(n, [["args", a]]), channel: vi.fn(() => ch), removeChannel: vi.fn(async () => "ok") };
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
