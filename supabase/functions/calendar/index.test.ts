// @vitest-environment node
/* What Google was allowed, when a calendar is connected (the rest of the
   `calendar` function is in _shared/calendar.functions.test.ts). Google's
   screen has a box for the calendar: a sign-in with it left unticked is
   refused, saying what to do, and leaves nothing behind. Outlook has no such
   box, and a token's renewal needn't name what it covers. */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";

const ANA = "aaaaaaaa-0000-4000-8000-000000000001";
const ENV: Record<string, string> = {
  SUPABASE_URL: "https://project.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "service", SUPABASE_ANON_KEY: "anon",
  APP_URL: "https://www.kanbo.co.uk", GOOGLE_CLIENT_ID: "gid", GOOGLE_CLIENT_SECRET: "gsecret", MS_CLIENT_ID: "mid", MS_CLIENT_SECRET: "msecret",
};
const EMAIL = "openid https://www.googleapis.com/auth/userinfo.email";
const READ = "https://www.googleapis.com/auth/calendar.readonly";

/* ---------------- an in-memory database ---------------- */
type Row = Record<string, any>;
let DB: Record<string, Row[]>;
let seq = 0;
vi.mock("../_shared/calWrites.ts", () => ({ CAL_WRITES: true }));
vi.mock("https://esm.sh/@supabase/supabase-js@2", () => ({
  createClient: () => ({
    auth: { getUser: async () => ({ data: { user: { id: ANA } }, error: null }) },
    rpc: async () => ({ data: null, error: { code: "PGRST202" } }),      // (0068 hasn't run)
    from: (name: string) => {
      let op = "select", payload: Row = {};
      const filters: Array<(r: Row) => boolean> = [];
      const run = () => {
        const hits = DB[name].filter((r) => filters.every((f) => f(r)));
        if (op === "insert") { const row = { id: `cccccccc-0000-4000-8000-${String(++seq).padStart(12, "0")}`, selected_calendars: null, ...payload }; DB[name].push(row); return { data: [row], error: null }; }
        if (op === "update") hits.forEach((r) => Object.assign(r, payload));
        if (op === "delete") DB[name] = DB[name].filter((r) => !hits.includes(r));
        return { data: hits.map((r) => ({ ...r })), error: null };
      };
      const one = async () => ({ data: run().data[0] ?? null, error: null });
      const q: Row = {
        select: () => q, order: () => q, maybeSingle: one, single: one,
        insert: (r: Row) => { op = "insert"; payload = r; return q; }, update: (r: Row) => { op = "update"; payload = r; return q; }, delete: () => { op = "delete"; return q; },
        eq: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return q; }, is: (c: string, v: unknown) => { filters.push((r) => (r[c] ?? null) === v); return q; }, lt: (c: string, v: string) => { filters.push((r) => String(r[c]) < v); return q; },
        then: (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve().then(run).then(ok, bad),
      };
      return q;
    },
  }),
}));

/* ---------------- Google and Microsoft ---------------- */
let SCOPE: string | undefined; // what the token endpoint says was allowed
const called: string[] = [];
const b64url = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
async function fakeFetch(input: string | URL): Promise<Response> {
  const u = new URL(String(input));
  called.push(u.host + u.pathname);
  const ok = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
  if (u.pathname.endsWith("/token")) return ok({ access_token: "at-new", refresh_token: "rt-new", expires_in: 3600, scope: SCOPE, id_token: `${b64url({})}.${b64url({ email: "ana@studio.example" })}.sig` });
  if (u.pathname.endsWith("/calendarList")) return ok({ items: [{ id: "ana@studio.example", summary: "Ana", primary: true, accessRole: "owner" }] });
  if (u.pathname.endsWith("/me/calendars")) return ok({ value: [{ id: "AAMk=", name: "Calendar", isDefaultCalendar: true }] });
  if (u.pathname.endsWith("/events")) return ok({ items: [{ id: "e1", summary: "Standup", start: { dateTime: "2026-10-05T08:00:00Z" }, end: { dateTime: "2026-10-05T08:30:00Z" } }] });
  return new Response("{}", { status: 404 });
}

type Handler = (req: Request) => Promise<Response>;
let handler: Handler;
beforeAll(async () => {
  (globalThis as unknown as { Deno: unknown }).Deno = { serve: (h: Handler) => { handler = h; }, env: { get: (k: string) => ENV[k] } };
  await import("./index.ts");
});
beforeEach(() => {
  DB = { calendar_connections: [], oauth_states: [] }; SCOPE = `${EMAIL} ${READ}`; called.length = 0;
  vi.stubGlobal("fetch", vi.fn(fakeFetch));
});
afterEach(() => { vi.unstubAllGlobals(); });

const get = (path: string) => handler(new Request(`https://fn.test/calendar${path}`, { headers: { Authorization: "Bearer jwt" } }));
/** connect and finish, as the app does it */
async function connect(provider: "google" | "microsoft" = "google") {
  const { url } = await (await get(`?action=connect&provider=${provider}&finish=app`)).json();
  const r = await get(`?action=finish&code=c1&state=${encodeURIComponent(new URL(url).searchParams.get("state")!)}`);
  return { status: r.status, body: await r.json() };
}
const mine = (): Row => ({ id: "11111111-0000-4000-8000-000000000001", user_id: ANA, provider: "google", account_email: "ana@studio.example", access_token: "at-old", refresh_token: "rt-old", scope: `${EMAIL} ${READ}`, expires_at: "2026-01-01T00:00:00Z", selected_calendars: null });

describe("what Google was allowed", () => {
  it("a sign-in without the calendar is refused, saying what to do, and nothing is saved", async () => {
    // (only an exact permission counts: one that starts the same reads nothing of a calendar)
    for (const scope of [EMAIL, "", `${EMAIL} https://www.googleapis.com/auth/calendar.app.created`, `${EMAIL} https://www.googleapis.com/auth/gmail.modify`]) {
      SCOPE = scope; called.length = 0;
      expect(await connect(), scope).toEqual({ status: 400, body: { error: "Kanbo needs permission to see your calendars. Connect again and tick the calendar boxes on Google's screen.", reason: "scope" } });
      expect(DB, scope).toEqual({ calendar_connections: [], oauth_states: [] });
      expect(called, scope).toEqual(["oauth2.googleapis.com/token"]);
    }
  });

  it("an account that's already connected stays exactly as it was", async () => {
    DB.calendar_connections = [mine()]; SCOPE = EMAIL;
    expect((await connect()).status).toBe(400);
    expect(DB.calendar_connections).toEqual([mine()]);
  });

  it("reading calendars is enough, and so is full access to them", async () => {
    for (const scope of [`${EMAIL} ${READ}`, `https://www.googleapis.com/auth/calendar ${EMAIL}`, `${READ}\n${EMAIL}`]) {
      DB.calendar_connections = []; SCOPE = scope;
      expect(await connect(), scope).toMatchObject({ status: 200, body: { ok: true, accountEmail: "ana@studio.example" } });
      expect(DB.calendar_connections, scope).toMatchObject([{ account_email: "ana@studio.example", scope }]);
    }
  });

  it("one that names no permissions was given all we asked for", async () => {
    SCOPE = undefined;
    expect((await connect()).status).toBe(200);
    expect(DB.calendar_connections).toMatchObject([{ scope: `openid email ${READ} https://www.googleapis.com/auth/calendar.events` }]);
  });

  it("Outlook, which has no such box, connects as before", async () => {
    SCOPE = "openid email profile";
    expect((await connect("microsoft")).status).toBe(200);
    expect(DB.calendar_connections).toMatchObject([{ provider: "microsoft" }]);
  });

  it("a renewal that doesn't name them carries on reading", async () => {
    DB.calendar_connections = [mine()]; SCOPE = undefined;
    const r = await (await get("?action=events&start=2026-10-05T00:00:00Z&end=2026-10-06T00:00:00Z")).json();
    expect(r.warnings).toEqual([]);
    expect(r.events.map((e: { title: string }) => e.title)).toEqual(["Standup"]);
    expect(DB.calendar_connections).toMatchObject([{ access_token: "at-new", scope: `${EMAIL} ${READ}` }]);
  });

  it("an app from before action=finish is sent back with an error, and nothing is saved", async () => {
    SCOPE = EMAIL;
    DB.oauth_states = [{ state: "s1", user_id: ANA, provider: "google", created_at: new Date().toISOString() }];
    const r = await get("/callback?code=c1&state=s1");
    expect(r.headers.get("location")).toBe("https://www.kanbo.co.uk/?calendar=error");
    expect(DB).toEqual({ calendar_connections: [], oauth_states: [] });
  });
});
