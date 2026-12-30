// @vitest-environment node
/* Campaigns, all of it together: the app's own backend, the `campaigns` function at its front door, Kanbo's public door for links, and the
   real migrations in a Postgres inside this test, with a pretend Amazon and a pretend Canva that are as strict as the real ones (_shared/campaigns/testkit.ts).
   Runs where PGlite is (see supabase/tests/pglite/README.md) and is skipped where it isn't. */
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import type { Id } from "../../../supabase/functions/_shared/crm/types";
import { entries } from "../lib/zip";
import type { CrmBackend } from "./backend";
import { describeSending, DESIGN, type SendingSubject } from "./campaignsSendingSuite";
import { asItCame, bringInEmail, carryOver, finish, openMail, toFinish, withFrom } from "../views/campaigns/mailFile";
import { createDemoBackend } from "./demoBackend";
import { bytesOf, drawPictures, servePictures } from "./demoPictures.testkit";
import { havePglite, localDb, type LocalDb, type Pg } from "./localPostgres";
import { createSupabaseBackend } from "./supabaseBackend";

interface Got { to: string; from: string; subject: string; html: string; text: string; headers: Record<string, string> }
interface World {
  time: number; warnings: string[]; emails: { to: string[]; subject: string }[]; amazon: { sent: Got[]; bounces: Map<string, string>; next: unknown[]; identities: Map<string, unknown>; publish(domain: string): void };
  canva: { yes(url: string, who?: string): string; no(url: string): string; knows(who?: string): boolean; next: [at: string, does: unknown][]; file: (() => Response) | null };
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
    // (whatever another test left on its way isn't to take its turn, its workspace has closed, and nobody there has their Canva here any more)
    await db.pg.exec("delete from public.mkt_canva; update public.mkt_campaigns set status = 'cancelled' where status in ('scheduled', 'sending', 'paused'); update public.mkt_domains set state = 'waiting'; update public.mkt_worker set token = null, lease_until = null, wait_until = null, wait_why = null, amazon = null, ticked_at = now()");
    w = new kit.CampaignsWorld(new Date().toISOString()); s = await kit.studio(db.pg, w); d = w.campaigns(db.pg); post = null;
    const door = server.front({ deps: d, cronSecret: "a-clock-secret", person: async (a) => { const id = /^Bearer (\S+)$/.exec(a)?.[1]; return id ? { userId: id, db: db.client(id) } : null; } });
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      const u = new URL(url, "https://ref.supabase.test"); if (!/\/functions\/v1\/campaigns(\/callback)?$/.test(u.pathname)) return new Response("{}", { status: 404 });
      const r = await door(new Request(u, init)), change = init?.method === "POST" ? post : null; if (change) post = null; return change ? change(r) : r;
    });
    const accounts = ["ada", "bo", "cy"];
    return {
      backend: await signedIn(s.people.ann), workspaceId: s.ws, writer: s.people.bob, nobody: s.people.cat, seenBy: async (user, read) => read(await signedIn(user)),
      now: () => w.time, pass, published: (domain) => w.amazon.publish(domain), dies: (email) => { w.amazon.bounces.set(email, "dead"); },
      saysYes: async (url) => { const { state, code } = await back(w.canva.yes(url, accounts.shift())); return { state: state!, code: code! }; },
    };
  };
  /** Canva sends their browser back to the function, which has nobody signed in, and that sends it on to the app. */
  const back = async (url: string) => { const r = await fetch(url, { redirect: "manual" }), to = new URL(r.headers.get("location")!), q = to.searchParams; expect([r.status, to.origin, to.pathname]).toEqual([302, "https://www.kanbo.test", "/crm/campaigns"]); return { how: q.get("canva"), state: q.get("canva_state"), code: q.get("canva_code"), ws: q.get("ws") }; };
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
  it("somebody's own Canva: there and back, a design found, made and brought over, and disconnected", async () => {
    const { b } = await start(), url = (await b.mktCanvaStart())!; expect(new URL(url).host).toBe("www.canva.com"); const { how, state, code, ws } = await back(w.canva.yes(url)); expect([how, ws]).toEqual(["finish", s.ws]);
    expect(await b.mktCanvaFinish(state!, code!)).toEqual({ ready: true, connected: true, name: "Ada at Northwind" }); expect(w.canva.knows()).toBe(true);
    const { rows: [news] } = await b.mktCanvaDesigns({ find: "january" }); expect(news).toMatchObject({ title: "January news", kind: "email", pages: 1 }); expect(await b.mktCanvaDesign(news!.id)).toMatchObject({ id: news!.id, title: "January news" });
    const { job, files } = await b.mktCanvaExport({ design: news!.id, pages: [1] }); expect(files).toBe(1); expect([...entries(await bytesOf(await b.mktCanvaFile(job, 0))).keys()]).toEqual(["images/morning.png", "email.html", "email.txt"]);
    expect(JSON.stringify((await db.sql("select * from public.mkt_canva")))).not.toMatch(/canva-(access|refresh|code)/); await b.mktCanvaLeave(); expect(w.canva.knows()).toBe(false); expect((await b.mktCanva()).connected).toBe(false);
  });
  it("an email made in Canva arrives: its pictures at our addresses and the tall one in pieces, our own way to unsubscribe, and nothing in it that's Canva's", async () => {
    // (the demo's pretend Canva packs it the way the real one does. The last picture of its second page is a tall one, and here it's so tall that it has to be cut)
    drawPictures(); await servePictures(); onTestFinished(() => { vi.unstubAllGlobals(); }); const file = fetch; vi.stubGlobal("fetch", async (at: string) => { const b = await (await file(at)).arrayBuffer(); if (at.includes("stretch")) new DataView(b).setUint32(20, 3600); return new Response(b); });
    const demo = createDemoBackend({ quiet: true }); await demo.boot("ws-foundrise"); await demo.mktCanvaStart();
    const made = async (x: CrmBackend, design: string) => { let j = await x.mktCanvaExport({ design, pages: [2] }); while (!j.ready) j = await x.mktCanvaExport({ job: j.job }); return x.mktCanvaFile(j.job, 0); }, zip = await bytesOf(await made(demo, "DAFexample05"));
    const { b, id, ask } = await start(), { state, code } = await back(w.canva.yes((await b.mktCanvaStart())!)); await b.mktCanvaFinish(state!, code!); w.canva.file = () => new Response(zip as BodyInit);
    // what the sheet does with it: a file, its pictures, and a note of where it's from
    const design = (await b.mktCanvaDesigns({ find: "welcome" })).rows[0]!, o = await openMail([{ file: new File([await made(b, design.id)], "design.zip"), path: "design.zip" }]); if (o.kind !== "email") throw new Error(o.kind); expect(o.lost).toEqual([]);
    const up = vi.fn((x: Blob, name: string) => b.mktUploadPicture(x, name, true)), brought = await bringInEmail(o, up); if ("failed" in brought) throw new Error(brought.failed[0]!.why);
    const came = (code: string) => asItCame(withFrom(code, { by: "canva", id: design.id, page: 2, at: design.changedAt, title: design.title }));
    // (there was another version of it before, with its button's address: that's kept with it, and where it goes is asked again)
    const last = came(`${brought.html}<p>Last week</p>`); let html = carryOver(finish(last, { links: new Map([[toFinish(last).links[0]!.n, "https://northwind.example/last-week"]]) }), came(brought.html)); expect(toFinish(html, true).links[0]!.again?.to).toEqual(["https://northwind.example/last-week"]); const save = async () => { ask.basedOn = (await b.mktSaveCampaign(id, { design: null, html }, ask.basedOn)).updatedAt; return (await b.mktCheck(id)).problems.filter((p) => p.level === "stop").map((p) => p.message); };
    expect(await save()).toEqual(["The link “Tell us how it went” doesn’t go anywhere yet. Give it an address."]);
    const todo = toFinish(html); html = finish(html, { links: new Map([[todo.links[0]!.n, "https://northwind.example/tell-us"]]), pictures: new Map(todo.pictures.map((p, i) => [p.n, `Picture ${i + 1}`])) }); expect(await save()).toEqual([]);
    await b.mktSchedule(ask); await pass(121_000); const [ada] = to("ada"), [bo] = to("bo"), mail = ada!.html; expect(inbox()).toHaveLength(5);

    // its pictures: the logo, the one at the top, and the tall one in three, as high together as it was. Each is where it went up to, once, and nothing else went up
    const pictures = [...mail.matchAll(/<img [^>]*>/g)].map(([tag]) => Object.fromEntries([...tag.matchAll(/ (src|width|height|alt)="([^"]*)"/g)].map((m) => [m[1], m[2]]))).filter((p) => !p.src!.startsWith("https://links.kanbo.test/"));
    expect(pictures.map((p) => [p.width, p.alt])).toEqual([["176", "Picture 1"], ["600", "Picture 2"], ["400", "Picture 3"], ["400", ""], ["400", ""]]); expect(pictures.slice(2).reduce((n, p) => n + Number(p.height), 0)).toBe(711); expect(new Set(pictures.map((p) => p.src)).size).toBe(5);
    for (const p of pictures) expect(p.src).toMatch(new RegExp(`^https://files\\.example/public/campaign-images/${s.ws}/[0-9a-f-]{36}\\.(?:png|jpg)$`)); expect(up).toHaveBeenCalledTimes(5);
    expect((await db.sql<{ name: string }>("select name from storage.objects where bucket_id = 'campaign-images'")).map((x) => `https://files.example/public/campaign-images/${x.name}`).sort()).toEqual(pictures.map((p) => p.src).sort());
    // the button is the same for everybody and for Outlook, and it goes where they said
    const go = (tag: string) => new RegExp(`<${tag} [^>]*href="(https://links\\.kanbo\\.test/e/c/[^"]+)"`).exec(mail)![1]!; expect(go("v:roundrect")).toBe(go("a")); expect(new URL((await w.atLinks(go("a"), { redirect: "manual" })).headers.get("location")!).href).toMatch(/^https:\/\/northwind\.example\/tell-us/);
    // Canva's way to leave and ours are one address, hers alone, and it's the one her mail app's own button uses; "choose what you get" is the page for that
    const leave = /<(https:[^>]+)>/.exec(ada!.headers["List-Unsubscribe"]!)![1]!, all = [...mail.matchAll(/ href="([^"]*)"/g)].map((m) => m[1]!), hers = all.filter((x) => x.includes("/e/u/"));
    expect(hers.length).toBeGreaterThan(1); expect(new Set(hers)).toEqual(new Set([leave])); expect(bo!.html).not.toContain(leave);
    // and nothing else is left of where it came from
    expect(mail).toMatch(/^<!doctype/i); expect(`${mail}${ada!.text}${JSON.stringify(ada!.headers)}`).not.toMatch(/\{\{|\}\}|canva|kanbo-(?:from|kept)|last-week|[DB]AFexample|[^-]images\/|view.in.browser/i);
    expect((await w.atLinks(leave, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: "List-Unsubscribe=One-Click" })).status).toBe(200); expect((await who(b, "ada")).brands[s.brand]).toBe("unsubscribed");
  });
  it("a sign-in at Canva is finished once, by whoever began it, and in time", async () => {
    const { b } = await start(), bob = await signedIn(s.people.bob), late = { code: "CRM_INVALID", message: "This link has expired. Connect Canva again." }, trip = async () => { const { state, code } = await back(w.canva.yes((await b.mktCanvaStart())!)); return [state!, code!] as const; };
    const one = await trip(); await expect(bob.mktCanvaFinish(...one)).rejects.toMatchObject({ code: "CRM_FORBIDDEN", message: "This was started from a different Kanbo account. Connect again from your own account." }); await expect(b.mktCanvaFinish(...one)).rejects.toMatchObject(late);
    const two = await trip(); w.pass(11 * MINUTE); await expect(b.mktCanvaFinish(...two)).rejects.toMatchObject(late); for (const x of [b, bob]) expect((await x.mktCanva()).connected).toBe(false);
    expect(await back(w.canva.no((await b.mktCanvaStart())!))).toEqual({ how: "error", state: null, code: null, ws: s.ws });
    const three = await trip(); await b.mktCanvaFinish(...three); await expect(b.mktCanvaFinish(...three)).rejects.toMatchObject(late); expect((await b.mktCanva()).connected).toBe(true);
  });
  it("a file of Canva's that's too big, breaks off or isn't there is said in words, and the next one comes", async () => {
    const { b } = await start(), { state, code } = await back(w.canva.yes((await b.mktCanvaStart())!)); await b.mktCanvaFinish(state!, code!); const { job } = await b.mktCanvaExport({ design: (await b.mktCanvaDesigns({ find: "poster" })).rows[0]!.id, pages: [2] });
    const piece = new Uint8Array(1024 * 1024), stream = (pieces: number, end: (c: ReadableStreamDefaultController) => void) => { let n = 0; return new ReadableStream({ pull(c) { if (n++ < pieces) c.enqueue(piece); else end(c); } }); }, half = "Only part of Canva’s file arrived. Try again. If it happens again, make the design smaller in Canva first.";
    for (const [file, words] of [
      [() => new Response(piece, { headers: { "Content-Length": String(21 * 1024 * 1024) } }), "That design is over 20 MB. Make it smaller in Canva, then bring it in again."], [() => new Response("", { status: 403 }), "Canva’s file didn’t arrive. Try again in a minute."],
      [() => new Response(stream(21, (c) => c.close())), half], [() => new Response(stream(2, (c) => c.error(new TypeError("terminated")))), half],
    ] as const) { w.canva.file = file; await expect(b.mktCanvaFile(job, 0)).rejects.toMatchObject({ message: words }); }
    w.canva.file = null; const got = await bytesOf(await b.mktCanvaFile(job, 0)); expect(got[got.length - 1]).toBe(2);      // (the page it's of)
  });
  it("without Canva's keys nobody can connect one, and everything else works", async () => {
    const { b, ask } = await start(); (d as { env: { canva: unknown } }).env.canva = null; expect(await b.mktCanva()).toEqual({ ready: false, connected: false, name: null });
    for (const ask of [() => b.mktCanvaStart(), () => b.mktCanvaFinish("s", "c"), () => b.mktCanvaDesigns({}), () => b.mktCanvaDesign("DAFnews"), () => b.mktCanvaExport({ design: "DAFnews", pages: [1] }), () => b.mktCanvaFile("job-1", 0)]) await expect(ask()).rejects.toMatchObject({ code: "NOT_READY", message: "Canva can’t be connected yet. Bring in a file from Canva instead." });
    await b.mktCanvaLeave(); await b.mktSchedule(ask); await pass(121_000); expect(inbox()).toHaveLength(5);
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
    const { state, code } = await back(w.canva.yes((await b.mktCanvaStart())!)); await b.mktCanvaFinish(state!, code!); w.canva.next.push(["GET /designs", "lost"], ["/oauth/revoke", "lost"]); await expect(b.mktCanvaDesigns({ find: "Ada" })).rejects.toMatchObject({ message: "Canva isn’t answering just now. Try again in a minute." }); await b.mktCanvaLeave();
    expect(w.warnings.join("\n")).toContain("Canva didn't take a connection back"); expect(w.warnings.join("\n")).not.toMatch(/@|kmk_|AKID|secret|canva-|Ada|https?:/i);
  });
});
