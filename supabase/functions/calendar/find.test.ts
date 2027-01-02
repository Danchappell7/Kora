// @vitest-environment node
/* An event by its words (action "find"), with the function as it goes live: nothing may be changed, and every calendar that's chosen is looked
   in all the same. */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const ADA = "aaaaaaaa-0000-4000-8000-000000000001", NOW = Date.parse("2027-01-05T12:00:00Z"), DAY = 86_400_000;
const ENV: Record<string, string> = { SUPABASE_URL: "https://project.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "s", SUPABASE_ANON_KEY: "a", GOOGLE_CLIENT_ID: "g", GOOGLE_CLIENT_SECRET: "g", MS_CLIENT_ID: "m", MS_CLIENT_SECRET: "m" };
type Row = Record<string, any>;
let DB: Row[] = [], LIMITS: Row[] = [], signedIn = true;
vi.mock("https://esm.sh/@supabase/supabase-js@2", () => ({
  createClient: () => ({
    auth: { getUser: async () => ({ data: { user: signedIn ? { id: ADA } : null } }) },
    from: (name: string) => {
      let op = "select", payload: Row = {}; const fs: ((r: Row) => boolean)[] = [], all = () => (name === "rate_limits" ? LIMITS : name === "calendar_connections" ? DB : []);
      const run = () => {
        const hits = all().filter((r) => fs.every((f) => f(r)));
        if (op === "update") hits.forEach((r) => Object.assign(r, payload));
        if (op === "insert" || op === "upsert") { if (all().some((r) => r.key === payload.key)) return { data: [], error: null }; all().push({ ...payload }); return { data: [payload], error: null }; }
        return { data: hits.map((r) => ({ ...r })), error: null };
      };
      const q: Row = { maybeSingle: async () => ({ data: run().data[0] ?? null, error: null }), then: (a: (v: unknown) => unknown, b?: (e: unknown) => unknown) => Promise.resolve().then(run).then(a, b) };
      for (const m of ["select", "order", "limit"]) q[m] = () => q;
      for (const m of ["insert", "upsert", "update"]) q[m] = (r: Row) => { op = m; payload = r; return q; };
      q.eq = (c: string, v: unknown) => { fs.push((r) => r[c] === v); return q; }; q.is = (c: string, v: unknown) => { fs.push((r) => (r[c] ?? null) === v); return q; }; q.lt = () => q;
      return q;
    },
  }),
}));

const iso = (d: number) => new Date(NOW + d * DAY).toISOString();
/** Google's: an id, a name, which day, and what it's one of */
const g = (id: string, summary: string, d: number, more: Row = {}) => ({ id, iCalUID: id, summary, start: { dateTime: iso(d) }, end: { dateTime: iso(d + 0.04) }, ...more });
const m = (id: string, subject: string, d: number, more: Row = {}) => ({ id, iCalUId: id, subject, start: { dateTime: iso(d).replace("Z", "0000") }, end: { dateTime: iso(d + 0.04).replace("Z", "0000") }, ...more });
let GOOGLE: Record<string, Row[]> = {}, OUTLOOK: Row[] = [], asked: URL[] = [], broken = "";
const inside = (e: Row, a: string, z: string) => Date.parse(`${e.end.dateTime}`.replace(/0000$/, "Z")) > Date.parse(a) && Date.parse(`${e.start.dateTime}`.replace(/0000$/, "Z")) < Date.parse(z);
async function world(input: URL | string): Promise<Response> {
  const u = new URL(String(input)), ok = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status }); asked.push(u);
  if (broken && u.href.includes(broken)) return ok({}, 500);
  const p = u.searchParams, cal = /calendars\/([^/]+)\/events$/.exec(u.pathname);
  if (cal) {
    const all = (GOOGLE[decodeURIComponent(cal[1])] ?? []).filter((e) => e.summary.toLowerCase().includes(p.get("q")!.toLowerCase()) && inside(e, p.get("timeMin")!, p.get("timeMax")!)), at = Number(p.get("pageToken") ?? 0), n = Number(p.get("maxResults"));
    return ok({ accessRole: "owner", items: all.slice(at, at + n), ...(all.length > at + n ? { nextPageToken: String(at + n) } : {}) });
  }
  if (u.pathname.endsWith("/calendarview")) {
    const all = OUTLOOK.filter((e) => inside(e, p.get("startDateTime")!, p.get("endDateTime")!)), at = Number(p.get("$skip") ?? 0), n = Number(p.get("$top")); const next = new URL(u); next.searchParams.set("$skip", String(at + n));
    return ok({ value: all.slice(at, at + n), ...(all.length > at + n ? { "@odata.nextLink": next.href } : {}) });
  }
  return ok({}, 404);
}
let handler: (r: Request) => Promise<Response>;
beforeAll(async () => { (globalThis as unknown as { Deno: unknown }).Deno = { serve: (h: typeof handler) => { handler = h; }, env: { get: (k: string) => ENV[k] } }; await import("./index.ts"); });
const conn = (id: string, provider: string, mail: string, cals: Row[] | null): Row => ({ id, user_id: ADA, provider, account_email: mail, access_token: "t", refresh_token: "r", scope: "", expires_at: "2030-01-01T00:00:00Z", selected_calendars: cals });
const C1 = "11111111-0000-4000-8000-000000000001", C2 = "22222222-0000-4000-8000-000000000002", cal = (id: string, name: string, primary = false) => ({ id, name, color: "#3f7fe0", primary, own: true });
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(NOW); vi.stubGlobal("fetch", vi.fn(world)); signedIn = true; asked = []; broken = ""; LIMITS = [];
  DB = [conn(C1, "google", "ada@people.example", [cal("ada@people.example", "Ada", true), cal("shop", "Shop")]), conn(C2, "microsoft", "ada@work.example", [cal("primary", "Calendar", true)])];
  GOOGLE = { "ada@people.example": [g("a", "Team lunch", -200), g("b", "Team lunch", 3), g("c", "Framing", 4)], shop: [g("d", "Lunch with Northwind Studio", 300), g("b", "Team lunch", 3)] };
  OUTLOOK = [m("o1", "Quarter plans", 2, { attendees: [{ type: "required", emailAddress: { name: "Lunch Club", address: "club@people.example" } }] }), m("o2", "Long lunch", -390), m("o3", "Stocktake", 9)];
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
const post = (body: Row, path = "") => handler(new Request(`https://fn.test/calendar${path}`, { method: "POST", headers: { Authorization: "Bearer j" }, body: JSON.stringify(body) }));
const find = async (q: string, more: Row = {}) => { const r = await post({ action: "find", q, ...more }); return { status: r.status, ...await r.json() }; };
const names = (r: Row) => r.events.map((e: Row) => e.title);

describe("an event by its words", () => {
  it("in every chosen calendar of every account, a year back and ahead, in order of time; the words in the body only", async () => {
    const r = await find("  lunch ");
    expect(r.status).toBe(200); expect(names(r)).toEqual(["Long lunch", "Team lunch", "Quarter plans", "Team lunch", "Lunch with Northwind Studio"]); expect(r).toMatchObject({ warnings: [], more: false });
    expect((await post({}, "?action=find&q=lunch")).status).toBe(400);
    const got = await handler(new Request("https://fn.test/calendar?action=find&q=lunch", { headers: { Authorization: "Bearer j" } })); expect([got.status, await got.json()]).toEqual([400, { error: "unknown action" }]);
  });
  it("in the shape a month comes in: one meeting in two calendars once, and which others it's in", async () => {
    const r = await find("team"); const e = r.events.find((x: Row) => x.ref === "b");
    expect(e).toMatchObject({ connectionId: C1, calendarId: "ada@people.example", calendarName: "Ada", color: "#3f7fe0", also: [`${C1}|shop`], canEdit: false, attendees: [], allDay: false });
    for (const k of ["uid", "answer", "own", "meeting"]) expect(e).not.toHaveProperty(k);
  });
  it("Google looks for the words itself; Outlook's calendar is read, all its pages, and never asked a thing it might refuse", async () => {
    OUTLOOK = [...Array.from({ length: 700 }, (_, i) => m(`x${i}`, "Busy", 1 + i / 100)), m("o4", "Lunch at last", 200)];
    expect(names(await find("lunch at"))).toEqual(["Lunch at last"]);
    for (const u of asked) { expect(u.searchParams.get("q")).toBe(u.host.includes("google") ? "lunch at" : null); expect([...u.searchParams.keys()].filter((k) => k === "$filter" || k === "$search")).toEqual([]); }
    expect(asked.filter((u) => u.searchParams.has("$skip"))).toHaveLength(1);
  });
  it("of something that repeats, the last one and the next two", async () => {
    OUTLOOK = Array.from({ length: 50 }, (_, i) => m(`s${i}`, "Lunch club", i * 7 - 170, { seriesMasterId: "S" })); GOOGLE = {};
    expect((await find("club")).events.map((e: Row) => Math.round((Date.parse(e.start) - NOW) / DAY))).toEqual([-2, 5, 12]);
  });
  it("with more than a thousand in the past year, Google's nearest ones are there, before and after now", async () => {
    OUTLOOK = []; GOOGLE = { "ada@people.example": Array.from({ length: 8 * 400 }, (_, i) => g(`n${i}`, "Northwind Studio", -395 + i / 8)).concat(Array.from({ length: 30 }, (_, i) => g(`f${i}`, "Northwind Studio", 5 + i))) };
    const r = await find("northwind"), d = r.events.map((e: Row) => (Date.parse(e.start) - NOW) / DAY); expect(r.more).toBe(true); expect(d.filter((x: number) => x < 0 && x > -1).length).toBeGreaterThan(5); expect(d.some((x: number) => x > 0)).toBe(true);
    const from = asked.filter((u) => u.pathname.includes("ada")).map((u) => [u.searchParams.get("timeMin")!, u.searchParams.get("pageToken")]).filter(([, p]) => !p).map(([m]) => m); expect(from[0] > from[2]).toBe(true);
  });
  it("sixty at most, twenty-five of one calendar, and that there are more", async () => {
    const many = (c: string) => Array.from({ length: 40 }, (_, i) => g(`${c}${i}`, `Lunch ${i}`, i + 1)); GOOGLE = { "ada@people.example": many("a"), shop: many("b") }; OUTLOOK = [];
    expect(await find("lunch")).toMatchObject({ more: true }); expect((await find("lunch")).events).toHaveLength(50);
    DB.push(conn("33333333-0000-4000-8000-000000000003", "google", "ada@home.example", [cal("h", "Home", true)])); GOOGLE.h = many("h"); expect((await find("lunch")).events).toHaveLength(60);
  });
  it("what one calendar can't say, the others do, and it's said which", async () => {
    broken = "/calendars/shop/"; const r = await find("lunch");
    expect(names(r)).toContain("Team lunch"); expect(r.warnings).toEqual([{ connectionId: C1, provider: "google", accountEmail: "ada@people.example", calendarId: "shop", calendarName: "Shop", reason: "unavailable" }]);
  });
  it("only for whoever is signed in, with words to look for, and sixty times a minute", async () => {
    signedIn = false; expect((await find("lunch")).status).toBe(401); signedIn = true;
    expect(await find("l")).toMatchObject({ status: 400, reason: "words" }); expect(asked).toEqual([]);
    LIMITS = [{ key: `kanbo:cal-find:${ADA}`, last_at: new Date(NOW).toISOString(), count: 60 }]; expect(await find("lunch")).toMatchObject({ status: 429, reason: "busy" }); expect(asked).toEqual([]);
  });
});
