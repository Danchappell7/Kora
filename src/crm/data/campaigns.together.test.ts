// @vitest-environment node
/* Campaigns, all of it together: the app's own backend, the `campaigns` function at its front door, Kanbo's public door for links, and the
   real migrations in a Postgres inside this test, with a pretend Amazon that's as strict as the real one (_shared/campaigns/testkit.ts).
   Runs where PGlite is (see supabase/tests/pglite/README.md) and is skipped where it isn't. */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Id } from "../../../supabase/functions/_shared/crm/types";
import type { CrmBackend } from "./backend";
import { describeSending, DESIGN, type SendingSubject } from "./campaignsSendingSuite";
import { havePglite, localDb, type LocalDb, type Pg } from "./localPostgres";
import { createSupabaseBackend } from "./supabaseBackend";

interface Got { to: string; from: string; subject: string; html: string; text: string; headers: Record<string, string> }
interface World {
  time: number; warnings: string[]; emails: { to: string[]; subject: string }[]; amazon: { sent: Got[]; bounces: Map<string, string>; next: unknown[]; identities: Map<string, unknown>; publish(domain: string): void };
  pass(ms: number): void; settle(): Promise<void>; campaigns(pg: Pg, env?: object): object; hear(pg: Pg): Promise<number>; atLinks(url: string, init?: object): Promise<Response>;
}
interface Studio { ws: Id; people: Record<"ann" | "bob" | "sue" | "cat", Id>; brand: number; domainName: string }
type Kit = { CampaignsWorld: new (at: string) => World; studio(pg: Pg, w: World): Promise<Studio> };
type Server = { front(f: { deps: object; cronSecret: string; person(authorization: string): Promise<unknown> }): (r: Request) => Promise<Response> };
const load = <T,>(name: string): Promise<T> => import(/* @vite-ignore */ `/supabase/functions/_shared/campaigns/${name}.ts`) as Promise<T>;

const ready = await havePglite();
describe.skipIf(!ready)("the app, the function and the database", () => {
  let db: LocalDb, kit: Kit, server: Server, send: { tick(d: object): Promise<unknown> }, w: World, s: Studio, d: object;
  /** what happened to the next answer of the function on its way back */ let post: ((r: Response) => Response | Promise<Response>) | null = null;
  beforeAll(async () => { [db, kit, server, send] = await Promise.all([localDb(), load<Kit>("testkit"), load<Server>("server"), load<{ tick(d: object): Promise<unknown> }>("send")]); }, 120_000);
  afterAll(async () => { vi.unstubAllGlobals(); await db?.close(); });

  const signedIn = async (who: Id): Promise<CrmBackend> => { const b = createSupabaseBackend(db.client(who)); await b.boot(s.ws); return b; };
  const pass = async (ms: number) => { w.pass(ms); await send.tick(d); await w.settle(); await w.hear(db.pg); };
  const make = async (): Promise<SendingSubject> => {
    // (whatever another test left on its way isn't to take its turn, and its workspace has closed)
    await db.pg.exec("update public.mkt_campaigns set status = 'cancelled' where status in ('scheduled', 'sending', 'paused'); update public.mkt_domains set state = 'waiting'; update public.mkt_worker set token = null, lease_until = null, wait_until = null, wait_why = null, amazon = null, ticked_at = now()");
    w = new kit.CampaignsWorld(new Date().toISOString()); s = await kit.studio(db.pg, w); d = w.campaigns(db.pg); post = null;
    const door = server.front({ deps: d, cronSecret: "a-clock-secret", person: async (a) => { const id = /^Bearer (\S+)$/.exec(a)?.[1]; return id ? { userId: id, db: db.client(id) } : null; } });
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      const u = new URL(url, "https://ref.supabase.test"); if (!u.pathname.endsWith("/functions/v1/campaigns")) return new Response("{}", { status: 404 });
      const r = await door(new Request(u, init)), change = init?.method === "POST" ? post : null; if (change) post = null; return change ? change(r) : r;
    });
    return {
      backend: await signedIn(s.people.ann), workspaceId: s.ws, writer: s.people.bob, nobody: s.people.cat, seenBy: async (user, read) => read(await signedIn(user)),
      now: () => w.time, pass, published: (domain) => w.amazon.publish(domain), dies: (email) => { w.amazon.bounces.set(email, "dead"); },
    };
  };
  describeSending("Supabase, the function and a pretend Amazon", make);

  const MINUTE = 60_000, EVERYONE = { include: [{ everyone: true as const }], exclude: [] };
  /** A workspace where five people have agreed, and a campaign for them. */
  const start = async () => {
    const { backend: b } = await make(), src = await b.mktNewSource({ kind: "file", means: "people", brandId: s.brand, name: "Members.csv", basis: "consent", told: "", dated: null, rowsTotal: 5 });
    await b.mktImport(src, 0, [{ email: "ada@acme.example", first: "Ada" }, { email: "bo@acme.example", first: "Bo" }, { email: "cy@acme.example" }, { email: "di@acme.example" }, { email: "eve@msn.zz" }]);
    const { id } = await b.mktSaveCampaign(null, { name: "January", brandId: s.brand, subject: "News for {{first_name|you}}", preview: "What’s on this month", design: DESIGN, audience: EVERYONE }, null), c = await b.mktCampaign(id);
    return { b, id, ask: { id, basedOn: c.updatedAt, sendAt: null, stopAt: null, expected: 5 } };
  };
  const inbox = () => w.amazon.sent.filter((m) => !m.to.endsWith("@simulator.amazonses.com")), to = (n: string) => inbox().filter((m) => m.to.startsWith(`${n}@`));
  const who = async (b: CrmBackend, n: string) => (await b.mktContacts({ find: n })).rows[0]!;

  it("an email made in the app arrives, each person's own, and what they do with it is in the app's report", async () => {
    const { b, id, ask } = await start(); w.amazon.bounces.set("di@acme.example", "dead").set("eve@msn.zz", "complaint");
    await b.mktSchedule(ask); await pass(121_000); expect(inbox().map((m) => m.to).sort()).toEqual(["ada@acme.example", "bo@acme.example", "cy@acme.example", "di@acme.example", "eve@msn.zz"]);
    const [ada] = to("ada"), [cy] = to("cy"); expect([ada!.subject, cy!.subject]).toEqual(["News for Ada", "News for you"]); expect(ada!.html).toContain("Hello Ada, our new classes"); expect(cy!.text).toContain("Hello there, our new classes"); expect(ada!.from).toContain(`<hello@${s.domainName}>`);
    // she opens it and presses the button; he presses his mail app's own Unsubscribe. (The link door goes by the database's clock, which hasn't moved as ours has)
    await pass(MINUTE); await db.sql(`update public.mkt_sends set sent_at = now() - interval '5 minutes' where campaign_id = ${id}`); const link = /href="(https:\/\/links\.kanbo\.test\/e\/c\/[^"]+)"/.exec(ada!.html)![1]!, went = await w.atLinks(link, { redirect: "manual" }); expect(new URL(went.headers.get("location")!)).toMatchObject({ host: "northwind.example", pathname: "/book" });
    await w.atLinks(/src="(https:\/\/links\.kanbo\.test\/e\/o\/[^"]+)"/.exec(ada!.html)![1]!); expect((await w.atLinks(/<(https:[^>]+)>/.exec(cy!.headers["List-Unsubscribe"]!)![1]!, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: "List-Unsubscribe=One-Click" })).status).toBe(200);
    await pass(MINUTE); await w.settle();
    const r = await b.mktReport(id); expect(r.campaign.status).toBe("sent"); expect(r.totals).toMatchObject({ people: 5, sent: 5, queued: 0, opened: 1, clicked: 1, unsubscribed: 1, dead: 1, complained: 1 });
    expect(r.links.map((l) => [new URL(l.url).pathname, l.people])).toContainEqual(["/book", 1]);
    const names = async (what: Parameters<CrmBackend["mktReportPeople"]>[1]) => (await b.mktReportPeople(id, what, null)).map((p) => p.email!.split("@")[0]);
    expect([await names("opened"), await names("clicked"), await names("unsubscribed"), await names("bounced"), await names("complained")]).toEqual([["ada"], ["ada"], ["cy"], ["di"], ["eve"]]);
    expect([(await who(b, "ada")).lastClickAt, (await who(b, "di")).state, (await who(b, "eve")).state, (await who(b, "cy")).brands[s.brand]]).toEqual([expect.any(String), "bounced", "complained", "unsubscribed"]);
    // the next one goes to the two who are left
    expect(await b.mktCheck(await b.mktCopyCampaign(id, "once"))).toMatchObject({ count: { get: 2, out: { unsubscribed: 1, bounced: 1, complained: 1 } } });
  });
  it("an answer that's lost on its way back: it did happen, once, and asking again doesn't send it twice", async () => {
    const { b, id, ask } = await start();
    post = () => { throw new TypeError("Failed to fetch"); }; await expect(b.mktSchedule(ask)).rejects.toMatchObject({ code: "OFFLINE" });
    expect(await b.mktCampaign(id)).toMatchObject({ status: "scheduled", expected: 5 }); await expect(b.mktSchedule(ask)).rejects.toMatchObject({ code: "CRM_INVALID", message: "It’s already on its way." });
    await b.mktStop(id, "draft"); const again = { ...ask, basedOn: (await b.mktCampaign(id)).updatedAt };
    post = async (r) => new Response((await r.text()).slice(0, 20), { status: r.status }); await expect(b.mktSchedule(again)).rejects.toMatchObject({ code: "UNKNOWN", message: expect.stringContaining("we can’t say whether that worked") });
    await pass(121_000); await pass(MINUTE); expect(inbox()).toHaveLength(5); expect((await b.mktCampaign(id)).status).toBe("sent");
  });
  it("whoever watches it go helps it along, and a test looks like the real one", async () => {
    const { b, id, ask } = await start(); expect(await b.mktTest(id, ["team@northwind.example"], (await who(b, "bo")).id)).toEqual({ sent: ["team@northwind.example"], refused: [] });
    const [test] = to("team"); expect(test!.subject).toBe("[Test] News for Bo"); expect(test!.html).toContain("Hello Bo, our new classes"); expect(test!.html).toContain("https://northwind.example/book"); expect((await b.mktReport(id)).totals.sent).toBe(0);
    await b.mktSchedule(ask); w.pass(121_000); await send.tick(d); await w.settle(); expect(inbox()).toHaveLength(6);
    await b.mktPump(); await w.settle(); expect(inbox()).toHaveLength(6); expect((await b.mktSetup()).month.sent).toBe(6);
  });
  it("without a key for Amazon everything works but sending, and it says so", async () => {
    const { b, id, ask } = await start(), none = "Kanbo can’t send campaigns yet: its sending service isn’t connected."; const env = (d as { env: { ses: unknown } }).env, had = env.ses; env.ses = null;
    expect((await b.mktCheck(id)).problems).toEqual([{ level: "stop", part: "setup", message: none }]); await expect(b.mktSchedule(ask)).rejects.toMatchObject({ code: "CRM_INVALID", message: none });
    await expect(b.mktTest(id, ["ada@acme.example"], null)).rejects.toMatchObject({ code: "NOT_READY", message: none }); await expect(b.mktAddDomain("news.acme.example")).rejects.toMatchObject({ code: "NOT_READY", message: none });
    env.ses = had; await b.mktSchedule(ask); expect(inbox()).toEqual([]);
  });
  it("another system brings people with the key it was given, until its door is shut", async () => {
    const { b } = await start(), { id, secret } = await b.mktNewDoor({ brandId: s.brand, name: "Booking system", basis: "soft_opt_in", told: "Told at the till." });
    const knock = async (key: string) => { const r = await fetch("https://ref.supabase.test/functions/v1/campaigns?action=in", { method: "POST", headers: { Authorization: `Bearer ${key}` }, body: JSON.stringify({ contacts: [{ email: "fay@acme.example", first: "Fay" }, { email: "cy@acme.example", no: true }, { email: "nope" }] }) }); return [r.status, await r.json()]; };
    expect(await knock(secret)).toEqual([200, { received: 3, not_addresses: 1 }]); expect(await who(b, "fay")).toMatchObject({ firstName: "Fay", brands: { [s.brand]: "subscribed" } }); expect((await who(b, "cy")).brands[s.brand]).toBe("unsubscribed");
    expect((await b.mktSetup()).sources.find((x) => x.id === id)).toMatchObject({ kind: "door", counts: { added: 1, saidNo: 1 } });
    await b.mktCloseDoor(id); expect((await knock(secret))[0]).toBe(401); expect((await knock(`kmk_${"0".repeat(40)}`))[0]).toBe(401);
  });
  it("nothing it does writes an address, a name or a key in the server's log", async () => {
    const { b, id, ask } = await start(); w.amazon.next.push({ status: 500 }, { status: 400, type: "MessageRejected", message: "ada@acme.example" }); await b.mktTest(id, ["ada@acme.example"], null).catch(() => {}); await b.mktSchedule(ask); await pass(121_000);
    expect(w.warnings.join("\n")).not.toMatch(/@|kmk_|AKID|secret/i);
  });
});
