// @vitest-environment node
/* The `calendar` function, asked to change calendars: whose account it is, whether it may, and what comes back; the permission that's asked
   for and the half of it that's given; and a month of events with everything about them. What's sent to Google and Outlook for each kind of
   change is in _shared/calWrite.test.ts. */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, any>;
const ADA = "aaaaaaaa-0000-4000-8000-000000000001", KIT = "bbbbbbbb-0000-4000-8000-000000000002";
const WORK = "11111111-0000-4000-8000-000000000001", HOME = "33333333-0000-4000-8000-000000000003", KITS = "22222222-0000-4000-8000-000000000002";
const ENV: Record<string, string> = { SUPABASE_URL: "https://project.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "service", SUPABASE_ANON_KEY: "anon", GOOGLE_CLIENT_ID: "gid", GOOGLE_CLIENT_SECRET: "gsecret", MS_CLIENT_ID: "mid", MS_CLIENT_SECRET: "msecret" };
const READ = "openid email https://www.googleapis.com/auth/calendar.readonly", BOTH = `${READ} https://www.googleapis.com/auth/calendar.events`;
let DB: Record<string, Row[]>, caller: string | null, closed: string | null;
const kanbo = vi.hoisted(() => ({ CAL_WRITES: true })); vi.mock("../_shared/calWrites.ts", () => kanbo);
vi.mock("https://esm.sh/@supabase/supabase-js@2", () => ({ createClient: () => ({
  auth: { getUser: async () => ({ data: { user: caller ? { id: caller } : null }, error: null }) },
  rpc: async () => ({ data: closed, error: null }),
  from: (name: string) => {
    let op = "select", payload: Row = {}; const filters: ((r: Row) => boolean)[] = [];
    const run = () => {
      const hits = DB[name].filter((r) => filters.every((f) => f(r)));
      if (op === "insert") { const row = { id: crypto.randomUUID(), selected_calendars: null, ...payload }; DB[name].push(row); return { data: [row], error: null }; }
      if (op === "update") hits.forEach((r) => Object.assign(r, payload));
      if (op === "delete") DB[name] = DB[name].filter((r) => !hits.includes(r));
      return { data: hits.map((r) => ({ ...r })), error: null };
    };
    const one = async () => ({ data: run().data[0] ?? null, error: null });
    const q: Row = { select: () => q, order: () => q, maybeSingle: one, single: one, insert: (r: Row) => { op = "insert"; payload = r; return q; }, update: (r: Row) => { op = "update"; payload = r; return q; }, delete: () => { op = "delete"; return q; },
      eq: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return q; }, is: (c: string, v: unknown) => { filters.push((r) => (r[c] ?? null) === v); return q; }, lt: (c: string, v: string) => { filters.push((r) => String(r[c]) < v); return q; },
      then: (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve().then(run).then(ok, bad) };
    return q;
  },
}) }));

let asked: { method: string; url: URL; auth: string; body: any }[], scope: string, pages: number, answer: ((u: URL, method: string) => Response | null) | null;
const EVENT = { id: "ev", etag: '"1"', summary: "Plan", organizer: { self: true }, start: { dateTime: "2027-07-05T08:00:00Z", timeZone: "Europe/London" }, end: { dateTime: "2027-07-05T08:30:00Z" } };
async function outside(input: string | URL, init: RequestInit = {}) {
  const url = new URL(String(input)), method = init.method ?? "GET", raw = init.body === undefined ? undefined : String(init.body);
  asked.push({ method, url, auth: String((init.headers as Row | undefined)?.Authorization ?? ""), body: raw?.startsWith("{") ? JSON.parse(raw) : raw });
  const own = answer?.(url, method); if (own) return own;
  if (url.pathname.endsWith("/token")) return Response.json({ access_token: "at-new", refresh_token: "rt-new", expires_in: 3600, scope, id_token: `x.${btoa(JSON.stringify({ email: "ada@work.example" }))}.y` });
  if (url.pathname.endsWith("/calendarList")) return Response.json({ items: [{ id: "ada@work.example", summary: "Work", primary: true, accessRole: "owner" }, { id: "holidays@g", summary: "Holidays", accessRole: "reader" }, { id: "team@g", summary: "Team", accessRole: "writer" }] });
  if (/\/events$/.test(url.pathname) && method === "GET") { const n = Number(url.searchParams.get("pageToken") ?? 0); return Response.json({ accessRole: url.pathname.includes("holidays") ? "reader" : "owner", items: [{ ...EVENT, id: `ev${n}`, iCalUID: `u${n}` }], ...(n + 1 < pages ? { nextPageToken: String(n + 1) } : {}) }); }
  if (method === "DELETE") return new Response(null, { status: 204 });
  return Response.json({ ...EVENT, ...(raw?.startsWith("{") && method !== "GET" ? JSON.parse(raw) : {}) });
}
let handler: (req: Request) => Promise<Response>;
beforeAll(async () => { (globalThis as unknown as { Deno: unknown }).Deno = { serve: (h: typeof handler) => { handler = h; }, env: { get: (k: string) => ENV[k] } }; await import("./index.ts"); });
const row = (over: Row): Row => ({ id: WORK, user_id: ADA, provider: "google", account_email: "ada@work.example", access_token: "at-work", refresh_token: "rt-work", scope: BOTH, expires_at: new Date(Date.now() + 3_600_000).toISOString(), created_at: "2026-01-01", selected_calendars: [{ id: "ada@work.example", name: "Work", color: "#3f7fe0", primary: true }, { id: "holidays@g", name: "Holidays", color: "#2e9d6a", primary: false }], ...over });
beforeEach(() => {
  caller = ADA; closed = null; asked = []; scope = BOTH; pages = 1; answer = null;
  DB = { oauth_states: [], calendar_connections: [row({}), row({ id: KITS, user_id: KIT, account_email: "kit@work.example", access_token: "at-kit" }), row({ id: HOME, account_email: "ada@home.example", access_token: "at-home", scope: READ, created_at: "2026-01-02" })] };
  vi.stubGlobal("fetch", vi.fn(outside)); for (const l of ["warn", "error"] as const) vi.spyOn(console, l).mockImplementation(() => {});
});
afterEach(() => { vi.unstubAllGlobals(); vi.mocked(console.warn).mockRestore(); vi.mocked(console.error).mockRestore(); });
const post = async (body: Row) => { const r = await handler(new Request("https://fn.test/calendar", { method: "POST", headers: { Authorization: "Bearer jwt", "Content-Type": "application/json" }, body: JSON.stringify(body) })); return { status: r.status, body: await r.json() as Row }; };
const get = async (qs: string) => { const r = await handler(new Request(`https://fn.test/calendar?${qs}`, { headers: { Authorization: "Bearer jwt" } })); return { status: r.status, body: await r.json() as Row }; };
const event = { title: "Plan", when: { start: "2027-07-05T08:00:00Z", end: "2027-07-05T08:30:00Z", tz: "Europe/London" } };
const on = { connection: WORK, calendar: "ada@work.example" }, ref = { ...on, ref: "ev", etag: '"1"' };

describe("until Kanbo changes calendars at all", () => {
  beforeEach(() => { kanbo.CAL_WRITES = false; }); afterEach(() => { kanbo.CAL_WRITES = true; });
  it("nothing can be changed, whatever an account allows, and nothing is said of it", async () => {
    for (const action of ["create", "change", "move", "delete", "answer", "event", "busy"]) expect(await post({ action, ...ref, event, answer: "yes", emails: ["kit@work.example"] }), action).toEqual({ status: 400, body: { error: "unknown action" } });
    expect(asked).toEqual([]);
    const { body } = await get("action=list");
    expect([body.writes, ...body.connections.flatMap((c: Row) => [c.canWrite, ...c.selectedCalendars.map((s: Row) => s.canWrite)])].every((x) => x === undefined)).toBe(true); expect(body.connections).toHaveLength(2);
    // (each account has been asked whose calendars these are, once: what a phone reminds of goes by it. Nothing else, and never again)
    expect(asked.map((a) => [a.method, `${a.url.origin}${a.url.pathname}`])).toEqual([["GET", "https://www.googleapis.com/calendar/v3/users/me/calendarList"], ["GET", "https://www.googleapis.com/calendar/v3/users/me/calendarList"]]);
    asked.length = 0; await get("action=list"); expect(asked).toEqual([]);
    expect((await get(`action=calendars&connection=${WORK}`)).body.calendars.map((c: Row) => [c.id, c.canWrite])).toEqual([["ada@work.example", undefined], ["holidays@g", undefined], ["team@g", undefined]]);
    const month = (await get("action=events&start=2027-07-01T00:00:00Z&end=2027-08-01T00:00:00Z")).body.events; expect(month.length).toBeGreaterThan(0);
    expect(month.every((e: Row) => !e.canEdit && !e.canInvite)).toBe(true);
    expect((await get("action=about")).body).toEqual({ ok: true, writes: false });
  });
  it("and nobody is asked for more than to read", async () => {
    const { body } = await get("action=connect&provider=google&finish=app"); expect(new URL(body.url).searchParams.get("scope")).toBe(READ);
    expect(new URL((await get("action=connect&provider=microsoft&finish=app")).body.url).searchParams.get("scope")).toBe("openid email profile offline_access https://graph.microsoft.com/User.Read https://graph.microsoft.com/Calendars.Read");
    scope = READ; const done = (await get(`action=finish&code=c&state=${encodeURIComponent(new URL(body.url).searchParams.get("state")!)}`)).body;
    expect(done).toMatchObject({ ok: true, accountEmail: "ada@work.example" }); expect(done).not.toHaveProperty("canWrite");
  });
});

describe("changing calendars", () => {
  it("a new event comes back as the page has it", async () => {
    const r = await post({ action: "create", ...on, event, tell: true });
    expect(r).toMatchObject({ status: 200, body: { event: { title: "Plan", connectionId: WORK, calendarId: "ada@work.example", provider: "google", start: "2027-07-05T08:00:00.000Z", allDay: false, etag: '"1"', canEdit: true, tz: "Europe/London" } } });
    expect(r.body.event.id).toContain(r.body.event.ref);
    expect(asked[0]).toMatchObject({ method: "POST", auth: "Bearer at-work" }); expect(asked[0].url.searchParams.get("sendUpdates")).toBe("all");
    expect(JSON.stringify(r.body)).not.toMatch(/at-work|rt-work/);
  });
  it("each of them is understood", async () => {
    expect(await post({ action: "change", ...ref, event: { title: "Later" } })).toMatchObject({ status: 200, body: { event: { title: "Later" }, series: false } });
    expect(await post({ action: "move", ...ref, to: { connection: WORK, calendar: "team@g" } })).toMatchObject({ status: 200, body: { event: { calendarId: "team@g" } } });
    expect(await post({ action: "delete", ...ref, which: "this" })).toEqual({ status: 200, body: { ok: true } });
    expect(await post({ action: "event", ...ref })).toMatchObject({ status: 200, body: { event: { ref: "ev", repeat: null } } });
    answer = (u, m) => (u.pathname.endsWith("/ev") && m === "GET" ? Response.json({ ...EVENT, recurringEventId: "S", attendees: [{ email: "ada@work.example", self: true }] }) : u.pathname.endsWith("/S") ? Response.json({ ...EVENT, id: "S", recurrence: ["RRULE:FREQ=DAILY"] }) : null);
    expect(await post({ action: "answer", ...ref, answer: "yes", note: "Good" })).toMatchObject({ status: 200, body: { ok: true } });
    expect(await post({ action: "event", ...ref })).toMatchObject({ body: { event: { series: "S", repeat: "FREQ=DAILY" } } });
    expect(await post({ action: "change", ...ref, which: "all", event: { title: "All" } })).toMatchObject({ status: 200, body: { series: true } });
    answer = (u) => (u.pathname.endsWith("/freeBusy") ? Response.json({ calendars: { "kit@work.example": { busy: [] }, "sol@x.example": { errors: [{ reason: "notFound" }] } } }) : null);
    expect(await post({ action: "busy", connection: HOME, emails: ["Kit@work.example", "sol@x.example"], from: "2027-07-05T00:00:00Z", to: "2027-07-06T00:00:00Z" })).toEqual({ status: 200, body: { people: [{ email: "kit@work.example", shown: true, busy: [] }, { email: "sol@x.example", shown: false, busy: [] }] } });
  });
  it("only by whoever is signed in, on an account of theirs, with a request that was meant to", async () => {
    for (const action of ["create", "change", "move", "delete", "answer", "event", "busy"]) {
      expect(await post({ action, ...ref, connection: KITS, event, emails: ["a@b.example"], answer: "yes" }), action).toMatchObject({ status: 404, body: { reason: "gone" } });
      expect((await get(`action=${action}&connection=${WORK}&calendar=ada@work.example&ref=ev`)).status, action).toBe(400);
      caller = null; expect((await post({ action, ...ref, event })).status, action).toBe(401); caller = ADA;
    }
    expect(await post({ action: "move", ...ref, to: { connection: KITS, calendar: "x" } })).toMatchObject({ status: 404 });
    expect(asked).toEqual([]);
  });
  it("somebody who isn't let in yet changes nothing (0068)", async () => {
    closed = "Not yet.";
    for (const action of ["create", "change", "move", "delete", "answer"]) expect(await post({ action, ...ref, event })).toEqual({ status: 403, body: { error: "Not yet.", reason: "not_yet" } });
    expect(asked).toEqual([]);
  });
  it("a refusal has words and a reason", async () => {
    expect(await post({ action: "create", ...on, connection: HOME, event })).toMatchObject({ status: 409, body: { reason: "reconnect", error: expect.stringContaining("may only read") } });
    for (const b of [{ action: "create", ...on }, { action: "create", connection: WORK, event }, { action: "change", ...on, event }, { action: "change", ...ref, event, which: "some" }, { action: "answer", ...ref, answer: "asked" }, { action: "delete", ...ref, note: "x".repeat(1001) }, { action: "busy", connection: WORK, emails: [], from: "2027-07-05", to: "2027-07-06" }, { action: "busy", connection: WORK, emails: ["nobody"], from: "2027-07-05", to: "2027-07-06" }, { action: "busy", connection: WORK, emails: ["a@b.example"], from: "2027-01-05", to: "2027-07-06" }, { action: "busy", connection: WORK, emails: Array.from({ length: 21 }, (_, i) => `p${i}@b.example`), from: "2027-07-05", to: "2027-07-06" }]) expect(await post(b), JSON.stringify(b).slice(0, 90)).toMatchObject({ status: 400, body: { reason: "wrong", error: expect.any(String) } });
    expect(asked).toEqual([]);
    expect(await post({ action: "change", ...ref, etag: '"0"', event })).toMatchObject({ status: 409, body: { reason: "changed" } });
    answer = () => Response.json({ error: { code: 503 } }, { status: 503 });
    expect(await post({ action: "change", ...ref, event })).toMatchObject({ status: 502, body: { reason: "unavailable" } });
  });
  it("asked for again under the page's own id, something new is the one that's there; an id that's only dots is nobody's", async () => {
    const key = "0123456789abcdef0123456789abcdef"; await post({ action: "create", ...on, event, key }); expect(asked[0].body.id).toBe(key);
    await post({ action: "create", ...on, event, key: "../x" }); expect(asked[1].body.id).toMatch(/^[a-f0-9]{32}$/);
    asked = [];
    for (const dots of [".", ".."]) for (const b of [{ ref: dots }, { calendar: dots }]) for (const action of ["delete", "change", "event", "answer"]) expect(await post({ action, ...ref, event, answer: "yes", ...b })).toMatchObject({ status: 400, body: { reason: "wrong" } });
    expect(await post({ action: "move", ...ref, to: { connection: WORK, calendar: ".." } })).toMatchObject({ status: 400 }); expect(asked).toEqual([]);
  });
  it("an answer reaches whoever asked unless the page says it shouldn't; a change tells nobody unless it says so", async () => {
    answer = (u, m) => (m === "GET" ? Response.json({ ...EVENT, attendees: [{ email: "ada@work.example", self: true }] }) : null);
    const says = async (b: Row) => { asked = []; await post({ ...ref, event, answer: "no", ...b }); return asked.find((a) => a.method === "PATCH")!.url.searchParams.get("sendUpdates"); };
    expect([await says({ action: "answer" }), await says({ action: "answer", tell: false }), await says({ action: "answer", tell: true }), await says({ action: "change" })]).toEqual(["all", "none", "all", "none"]);
  });
  it("a token refused before its time is renewed once, and it's done after all", async () => {
    answer = (u) => (u.host === "www.googleapis.com" && asked[asked.length - 1].auth !== "Bearer at-new" ? Response.json({ error: { code: 401 } }, { status: 401 }) : null);
    expect((await post({ action: "change", ...ref, event: { title: "x" } })).status).toBe(200); expect(asked.filter((a) => a.url.pathname.endsWith("/token"))).toHaveLength(1); expect(DB.calendar_connections[0].access_token).toBe("at-new");
  });
  it("a token that has run out is renewed first; one that can't be says to connect again", async () => {
    DB.calendar_connections[0].expires_at = "2026-01-01T00:00:00Z";
    expect((await post({ action: "create", ...on, event })).status).toBe(200);
    expect(asked.map((a) => a.auth)).toEqual(["", "Bearer at-new"]); expect(DB.calendar_connections[0]).toMatchObject({ access_token: "at-new", scope: BOTH });
    DB.calendar_connections[0].expires_at = "2026-01-01T00:00:00Z"; answer = (u) => (u.pathname.endsWith("/token") ? Response.json({ error: "invalid_grant" }, { status: 400 }) : null);
    expect(await post({ action: "create", ...on, event })).toMatchObject({ status: 409, body: { reason: "reconnect", error: expect.stringContaining("ada@work.example") } });
  });
});

describe("what an account may do", () => {
  it("is said for it and for each calendar", async () => {
    const { body } = await get("action=list");
    expect(body.writes).toBe(true);
    expect(body.connections.map((c: Row) => [c.accountEmail, c.canWrite, c.selectedCalendars.map((s: Row) => s.canWrite)])).toEqual([["ada@work.example", true, [true, false]], ["ada@home.example", false, [false, false]]]);
    // (the first time each account is asked once whose calendars these are, and that's kept; after that only what may be written to, of the one that writes)
    expect(asked).toHaveLength(3); asked.length = 0; await get("action=list"); expect(asked).toHaveLength(1);
    answer = () => new Response("", { status: 503 });
    expect((await get("action=list")).body.connections[0].selectedCalendars.map((s: Row) => s.canWrite)).toEqual([true, false]);
    answer = null;
    expect((await get(`action=calendars&connection=${WORK}`)).body.calendars.map((c: Row) => [c.id, c.canWrite])).toEqual([["ada@work.example", true], ["holidays@g", false], ["team@g", true]]);
    expect((await get(`action=calendars&connection=${HOME}`)).body.calendars.every((c: Row) => c.canWrite === false)).toBe(true);
  });
  it("more can be allowed for one that's here: its own address filled in, the same row, its calendars kept", async () => {
    DB.calendar_connections = [row({ scope: READ })];
    const was = DB.calendar_connections[0].selected_calendars, { body } = await get(`action=connect&provider=google&finish=app&upgrade=${WORK}&hint=other@x.example`), to = new URL(body.url);
    expect([to.searchParams.get("login_hint"), to.searchParams.get("prompt"), to.searchParams.get("scope")]).toEqual(["ada@work.example", "consent", BOTH]);
    expect((await get(`action=finish&code=c&state=${encodeURIComponent(to.searchParams.get("state")!)}`)).body).toMatchObject({ ok: true, connectionId: WORK, canWrite: true });
    expect(DB.calendar_connections).toHaveLength(1); expect(DB.calendar_connections[0]).toMatchObject({ id: WORK, scope: BOTH, access_token: "at-new", selected_calendars: was });
    for (const [p, id] of [["google", KITS], ["microsoft", WORK], ["google", "x"]]) expect((await get(`action=connect&provider=${p}&upgrade=${id}`)).status).toBe(404);
  });
  it("half a permission is kept as half: it reads, and says so", async () => {
    scope = READ;
    const { body } = await get(`action=connect&provider=google&finish=app&upgrade=${WORK}`);
    expect((await get(`action=finish&code=c&state=${encodeURIComponent(new URL(body.url).searchParams.get("state")!)}`)).body).toMatchObject({ ok: true, canWrite: false });
    expect(await post({ action: "create", ...on, event })).toMatchObject({ status: 409, body: { reason: "reconnect" } });
  });
});

describe("a month of events", () => {
  const month = "action=events&start=2027-07-01T00:00:00Z&end=2027-08-01T00:00:00Z";
  it("with what may be done to each, and only what's shown is asked for", async () => {
    const { body } = await get(month);
    expect(body.warnings).toEqual([]);
    expect(body.events[0]).toMatchObject({ ref: "ev0", etag: '"1"', canEdit: true, tz: "Europe/London", reminders: null });
    expect(asked[0].url.searchParams.get("fields")).toMatch(/^nextPageToken,accessRole,items\(id,etag,/);
  });
  it("a meeting in two accounts is shown from the one that can do most with it", async () => {
    const own = (id: string) => [{ id, name: id, color: "#3f7fe0", primary: true }], shown = async () => (await get(month)).body.events.map((e: Row) => [e.calendarId, e.canEdit, e.mine]);
    const invited = { ...EVENT, iCalUID: "same", organizer: { email: "ada@work.example" }, attendees: [{ email: "ada@home.example", self: true, responseStatus: "needsAction" }] }, made = { ...EVENT, iCalUID: "same" };
    const home = (over: Row = {}) => row({ id: HOME, account_email: "ada@home.example", created_at: "2026-01-01", selected_calendars: own("ada@home.example"), ...over }), work = (id = "ada@work.example", primary = true) => row({ created_at: "2026-02-01", selected_calendars: [{ ...own(id)[0], primary }] });
    answer = (u) => (/events$/.test(u.pathname) ? Response.json({ accessRole: "owner", items: [u.pathname.includes("home") ? invited : made] }) : null);
    DB.calendar_connections = [home({ scope: READ }), work()]; expect(await shown()).toEqual([["ada@work.example", true, undefined]]);
    DB.calendar_connections = [home(), work()]; expect(await shown()).toEqual([["ada@work.example", true, undefined]]);
    // (in a colleague's calendar it's theirs: the invitation is what can be answered)
    DB.calendar_connections = [home(), work("kit@work.example", false)]; expect(await shown()).toEqual([["ada@home.example", false, "asked"]]);
  });
  it("one the calendar or the account only reads can't be changed", async () => {
    DB.calendar_connections = [row({ selected_calendars: [{ id: "holidays@g", name: "H", color: "#2e9d6a", primary: false }] })];
    expect((await get(month)).body.events[0].canEdit).toBe(false);
    DB.calendar_connections = [row({ scope: READ, selected_calendars: null })];
    expect((await get(month)).body.events[0].canEdit).toBe(false);
  });
  it("a busy month is read to its end; past what fits, that there's more is said", async () => {
    DB.calendar_connections = [row({ selected_calendars: null })]; pages = 4;
    expect((await get(month)).body).toMatchObject({ warnings: [], events: { length: 4 } });
    pages = 9;
    const { body } = await get(month);
    expect(body.events).toHaveLength(4); expect(body.warnings).toEqual([{ connectionId: WORK, provider: "google", accountEmail: "ada@work.example", calendarId: "primary", calendarName: "ada@work.example", reason: "unavailable", cut: true }]);
    answer = (u) => (u.searchParams.get("pageToken") === "1" ? new Response("", { status: 500 }) : null);
    expect((await get(month)).body).toMatchObject({ events: { length: 1 }, warnings: [{ cut: true }] });
  });
});
