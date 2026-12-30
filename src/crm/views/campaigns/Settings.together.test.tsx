/* From nothing to a report, on everything real: Kanbo's own panel, the settings and the report, over the app's backend, the `campaigns`
   function at its front door and the migrations in a Postgres inside this test, with a pretend Amazon (_shared/campaigns/testkit.ts).
   Runs where PGlite is (see supabase/tests/pglite/README.md) and is skipped where it isn't. */
import "@testing-library/jest-dom/vitest";
import { cleanup, configure, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Id } from "../../../../supabase/functions/_shared/crm/types";
import { CampaignsPanel } from "../../../components/admin/CampaignsPanel";
import { ToastProvider } from "../../../components/Toast";
import { loadAllChunks } from "../../../lib/lazyLoad";
import type { CrmBackend } from "../../data/backend";
import { DESIGN } from "../../data/campaignsSendingSuite";
import { havePglite, localDb, type LocalDb, type Pg } from "../../data/localPostgres";
import { CrmProvider } from "../../data/store";
import { createSupabaseBackend } from "../../data/supabaseBackend";
import { useCrmRoute } from "../../router";
import { OverlaysProvider } from "../../shell/overlays";
import { user } from "../email/testUser";
import { CampaignsPage } from "./CampaignsPage";

// Kanbo's own panel asks through this one
const live = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("../../../lib/supabase", async (real) => ({ ...(await real<object>()), isSupabaseConfigured: true, get supabase() { return live.db; } }));
const { downloaded } = vi.hoisted(() => ({ downloaded: vi.fn() }));
vi.mock("../reports/exporting", async (real) => ({ ...(await real<object>()), downloadCsv: downloaded }));

interface World {
  amazon: { sent: { to: string; html: string; headers: Record<string, string>; tags: Record<string, string> }[]; events: object[]; bounces: Map<string, string>; publish(domain: string): void }; atLinks(url: string, init?: object): Promise<Response>;
  pass(ms: number): void; settle(): Promise<void>; campaigns(pg: Pg, env?: object): { sleep(ms: number): Promise<void> }; notices(pg: Pg): Promise<number[]>;
}
type Server = { front(f: { deps: object; cronSecret: string; person(authorization: string): Promise<unknown> }): (r: Request) => Promise<Response> };
type Sender = { tick(d: object): Promise<unknown> };
const from = <T,>(path: string): Promise<T> => import(/* @vite-ignore */ path) as Promise<T>, load = <T,>(name: string): Promise<T> => from<T>(`/supabase/functions/_shared/campaigns/${name}.ts`);
function Here() { const r = useCrmRoute(); return r.page === "campaigns" ? <CampaignsPage route={r} /> : <h1>Another page</h1>; }

const ready = await havePglite(), MINUTE = 60_000, API = "https://ref.supabase.test/functions/v1/campaigns";
describe.skipIf(!ready)("the settings, the report and Kanbo's own panel, over the real thing", () => {
  let db: LocalDb, kit: { CampaignsWorld: new (at: string) => World }, server: Server, send: Sender, w: World, d: ReturnType<World["campaigns"]>, door: (r: Request) => Promise<Response>, ws: Id, ann: Id, bob: Id, kim: Id, domain = "", made = 0;
  beforeAll(async () => {
    // (jsdom's can't be read, and the database comes in one)
    const { Blob: B, File: F } = await from<{ Blob: unknown; File: unknown }>("node:buffer"); vi.stubGlobal("Blob", B); vi.stubGlobal("File", F);
    await loadAllChunks(); [db, kit, server, send] = await Promise.all([localDb(), load<typeof kit>("testkit"), load<Server>("server"), load<Sender>("send")]);
    ann = await db.person("Ann"); bob = await db.person("Bob"); kim = await db.person("Kim"); await db.sql(`update public.profiles set is_admin = true where id = '${kim}'`);
  }, 180_000);
  afterAll(async () => { vi.unstubAllGlobals(); await db?.close(); });
  beforeEach(async () => {
    // everything here takes as long as it takes
    configure({ asyncUtilTimeout: 15_000 }); (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
    localStorage.clear(); sessionStorage.clear(); Element.prototype.scrollIntoView = vi.fn();
    // (whatever another test left isn't to take its turn)
    downloaded.mockReset(); await db.sql("update public.mkt_campaigns set status = 'cancelled' where status in ('scheduled', 'sending', 'paused')"); await db.sql("update public.mkt_domains set state = 'waiting'"); await db.sql("update public.mkt_worker set token = null, lease_until = null, wait_until = null, wait_why = null, amazon = null, last_event_at = null, ticked_at = null");
    // (a domain is only ever one workspace's)
    domain = `news${++made}.northwind.example`; ws = await db.workspace(ann, { [bob]: "member" }); expect((await db.client(ann).rpc("crm_start", { p_ws: ws })).error).toBeNull();
    w = new kit.CampaignsWorld(new Date().toISOString()); d = w.campaigns(db.pg);
    // (whoever waits for a bounce hears it come: signed by Amazon, at Kanbo's own door)
    door = server.front({ deps: { ...d, sleep: async (ms: number) => { w.pass(ms); await w.notices(db.pg); } }, cronSecret: "a-clock-secret", person: async (a) => { const id = /^Bearer (\S+)$/.exec(a)?.[1]; return id ? { userId: id, db: db.client(id) } : null; } });
    vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
      const u = new URL(String(url), API); return u.pathname.endsWith("/functions/v1/campaigns") ? door(new Request(String(u), { method: init?.method, headers: init?.headers, body: init?.body })) : new Response("{}", { status: 404 });
    });
  });
  afterEach(() => { cleanup(); live.db = null; vi.restoreAllMocks(); });

  /** Kanbo's own panel, as the person who looks after Kanbo: supabase-js, as far as the panel uses it. */
  const openPanel = async () => {
    live.db = { ...db.client(kim), functions: { invoke: async (name: string, o: { body: object }) => {
      const r = await door(new Request(API.replace(/campaigns$/, name), { method: "POST", headers: { Authorization: `Bearer ${kim}` }, body: JSON.stringify(o.body) }));
      return r.ok ? { data: await r.json(), error: null } : { data: null, error: Object.assign(new Error("Edge Function returned a non-2xx status code"), { context: r }) };
    } } };
    render(<ToastProvider><CampaignsPanel /></ToastProvider>); await press("Open"); await screen.findByText("Amazon’s key works");
  };
  /** The CRM at an address, as somebody. */
  const open = (path: string, who = ann) => {
    window.history.replaceState({}, "", `/crm${path}`); const backend = createSupabaseBackend(db.client(who));
    render(<ToastProvider><CrmProvider workspaceId={ws} backend={backend}><OverlaysProvider idle={false}><Here /></OverlaysProvider></CrmProvider></ToastProvider>);
  };
  const slow = { timeout: 20_000 };   // a whole database, and the page over it: on a busy machine that takes a while
  const press = async (name: string | RegExp) => user.click(await screen.findByRole("button", { name }, slow)), put = async (name: string, value: string) => fireEvent.change(await screen.findByRole("textbox", { name }, slow), { target: { value } }), part = async (name: string) => within(await screen.findByRole("region", { name }, slow));
  const ask = async (name: RegExp) => within(await screen.findByRole("dialog", { name })), row = async (region: string, name: string) => within((await part(region)).getByText(name, { selector: "strong" }).closest("li")!);
  const pass = async (ms: number) => { w.pass(ms); await send.tick(d); await w.settle(); await w.notices(db.pg); };
  /** Somebody puts the domain's records in, minutes after they were asked to. */
  const published = async () => { await w.settle(); w.pass(5 * MINUTE); w.amazon.publish(domain); };
  const called = async () => (await db.sql<{ name: string }>(`select name from public.workspaces where id = '${ws}'`))[0]!.name;
  const file = (name: string, brandId: number, rowsTotal: number) => ({ kind: "file" as const, means: "people" as const, brandId, name, basis: "consent" as const, told: "", dated: null, rowsTotal });
  /** A workspace that can send, set up by its owner without the screens, and a file of so many people in it. */
  const workspace = async (n: number): Promise<{ b: CrmBackend; brand: number }> => {
    await db.sql(`insert into public.mkt_settings (workspace_id, enabled, monthly_allowance, hard_cap) values ('${ws}', true, 50000, 60000)`); const b = createSupabaseBackend(db.client(ann)); await b.boot(ws);
    await send.tick(d);
    const { id } = await b.mktAddDomain(domain); await published(); expect((await b.mktCheckDomain(id)).state).toBe("ready");
    const brand = await b.mktSaveBrand(null, { name: "Northwind Studio", domainId: id, fromEmail: `hello@${domain}`, fromName: "Northwind Studio", company: "Northwind Studio Ltd", companyNo: "01234567", registeredOffice: "1 Mill Lane, Leeds", postalAddress: "1 Mill Lane, Leeds", noneSaidNo: true });
    const all = Array.from({ length: n }, (_, i) => ({ email: `p${i + 1}@acme.example`, first: "Pat", last: `Number ${i + 1}` })), src = await b.mktNewSource(file("Members.csv", brand, n));
    for (let i = 0; i < n; i += 500) await b.mktImport(src, i, all.slice(i, i + 500));
    return { b, brand };
  };
  const gone = async (b: CrmBackend, brand: number, expected: number): Promise<number> => {
    const { id } = await b.mktSaveCampaign(null, { name: "January", brandId: brand, subject: "What’s on in January", preview: "New classes", design: DESIGN, audience: { include: [{ everyone: true }], exclude: [] } }, null);
    await b.mktSchedule({ id, basedOn: (await b.mktCampaign(id)).updatedAt, sendAt: null, stopAt: null, expected }); await pass(MINUTE); await pass(MINUTE); return id;
  };

  it("goes from switching it on to a brand that can send, somebody who may, and a key that sends people in", async () => {
    // Kanbo switches it on
    await openPanel(); expect(screen.getByText("London, pay as you go.")).toBeInTheDocument(); expect(screen.getByLabelText<HTMLInputElement>("Where Amazon sends its news").value).toMatch(/^https:\/\/ref\.supabase\.test\/functions\/v1\/campaign-events\/sns\/[0-9a-f]{20,}$/);
    await user.click(await screen.findByRole("button", { name: `Turn it on for ${await called()}` })); await put("Emails a month the price includes", "50,000"); await press("Turn it on"); await screen.findByRole("heading", { name: await called() });
    expect(await db.sql(`select enabled, monthly_allowance as a, hard_cap as h from public.mkt_settings where workspace_id = '${ws}'`)).toEqual([{ enabled: true, a: 50_000, h: 60_000 }]); cleanup(); live.db = null;

    // the owner sets up a domain, whose records somebody puts in
    open("/campaigns/settings"); expect((await part("Before the first campaign")).getAllByRole("listitem")).toHaveLength(3); await user.click((await screen.findAllByRole("button", { name: "Add a domain" }))[0]!);
    await put("What address do your newsletters come from now?", `Northwind <hello@${domain}>`); await press("Get its records");
    const card = await screen.findByRole("article", { name: domain }); expect(card).toHaveTextContent("Waiting for 5 records"); expect(within(card).getAllByText("Not found yet")).toHaveLength(6);
    await published(); await user.click(within(card).getByRole("button", { name: "Check again" })); expect(await within(card).findByText("Ready")).toBeInTheDocument();

    // …and a brand, whose address begins with what stood before the @
    await user.click((await screen.findAllByRole("button", { name: "Add a brand" }))[0]!); await put("Name", "Northwind Studio"); expect(await screen.findByRole("textbox", { name: "The address" })).toHaveValue("hello"); await put("Your company’s name", "Northwind Studio Ltd"); await put("Postal address", "1 Mill Lane, Leeds");
    await user.click(screen.getByRole("checkbox", { name: /Nobody has ever unsubscribed from it/ })); await press("Add it"); expect(await screen.findByText("Northwind Studio added.")).toBeInTheDocument(); expect(await screen.findByRole("button", { name: /^Northwind Studio/ })).toHaveTextContent("Ready");
    expect(await db.sql(`select from_email, company, none_said_no_at is not null as none from public.mkt_brands where workspace_id = '${ws}'`)).toEqual([{ from_email: `hello@${domain}`, company: "Northwind Studio Ltd", none: true }]); expect(screen.queryByRole("region", { name: "Before the first campaign" })).toBeNull();

    // Bob may send
    await press("Add somebody"); await user.click(await screen.findByRole("option", { name: /bob/i })); fireEvent.change(await screen.findByRole("combobox", { name: /^What bob.* may do$/i }), { target: { value: "send" } });
    await waitFor(async () => expect(await db.sql(`select senders::text as s, writers::text as w from public.mkt_settings where workspace_id = '${ws}'`)).toEqual([{ s: `{${bob}}`, w: "{}" }]));

    // a key, and the other system uses it exactly as the example says
    await press("Connect one"); await put("What is it?", "The website"); await user.click(await screen.findByRole("radio", { name: /^They asked for it/ })); await put("What do they read when they agree?", "Yes, email me news. I can stop at any time."); await press("Make its key");
    const [, key, body] = /Bearer (kmk_[0-9a-f]{40})'[\s\S]*-d '([\s\S]*)'$/.exec((await screen.findByLabelText("An example request")).textContent!)!, bring = (b = body) => door(new Request(`${API}?action=in`, { method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" }, body: b }));
    const said = await bring(); expect([said.status, await said.json()]).toEqual([200, { received: 2, not_addresses: 0 }]);
    expect(await db.sql(`select c.email, k.status, s.told from public.mkt_contacts c join public.mkt_consents k on k.contact_id = c.id join public.mkt_sources s on s.id = k.source_id where c.workspace_id = '${ws}' order by 1`)).toEqual([["ada", "subscribed"], ["grace", "unsubscribed"]].map(([who, status]) => ({ email: `${who}@acme.example`, status, told: "Yes, email me news. I can stop at any time." })));
    await press("Done"); await user.click((await ask(/^Close without copying the key/)).getByRole("button", { name: "Close" })); await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await user.click((await row("Other systems", "The website")).getByRole("button", { name: "Turn it off" })); await user.click((await ask(/^Turn off “The website”/)).getByRole("button", { name: "Turn it off" })); await screen.findByText("“The website” is turned off."); expect((await bring()).status).toBe(401);
  }, 120_000);

  it("a file that shouldn't have come in is taken back: nobody in it gets anything, and whoever unsubscribed still has", async () => {
    const { b, brand } = await workspace(12); await b.mktSayNo(["p3@acme.example"], brand); open("/campaigns/settings");
    expect((await part("This month")).getByText(/12 people in Contacts/)).toBeInTheDocument(); await user.click((await row("Imported files", "Members.csv")).getByRole("button", { name: "Take it back" }));
    const q = await ask(/^Take back “Members\.csv”/); expect(q.getByText(/^It subscribed 12 people to Northwind Studio\. Once it’s taken back they get nothing/)).toBeInTheDocument(); await user.click(q.getByRole("button", { name: "Take it back" }));
    expect(await screen.findByText("Taken back. 11 people can’t get emails from Northwind Studio any more.")).toBeInTheDocument(); expect(await db.sql(`select k.status, count(*)::int as n from public.mkt_consents k join public.mkt_contacts c on c.id = k.contact_id where c.workspace_id = '${ws}' group by 1`)).toEqual([{ status: "unsubscribed", n: 1 }]);
    expect((await row("Imported files", "Members.csv")).getByText("Taken back")).toBeInTheDocument(); expect((await part("This month")).getByText(/12 people in Contacts/)).toBeInTheDocument();
  }, 120_000);

  it("the report of one that went says who got it, who didn't and why, who read it and who unsubscribed", async () => {
    const { b, brand } = await workspace(12); for (const [n, how] of [[1, "dead"], [2, "refused"], [3, "soft"], [4, "complaint"]] as const) w.amazon.bounces.set(`p${n}@acme.example`, how);
    const id = await gone(b, brand, 12), to = (n: number) => w.amazon.sent.find((m) => m.to === `p${n}@acme.example`)!;
    // (the door for links goes by the database's clock, which hasn't moved as Amazon's has)
    await db.sql(`update public.mkt_sends set sent_at = now() - interval '5 minutes' where campaign_id = ${id}`); await db.sql(`update public.mkt_campaigns set started_at = now() - interval '6 minutes', finished_at = now() - interval '5 minutes', totals_at = null where id = ${id}`);
    // the fifth presses the button, the sixth only opens it, the seventh presses the mail app's own Unsubscribe
    const at = (n: number, what: RegExp) => what.exec(to(n).html)![1]!; await w.atLinks(at(5, /href="(https:\/\/links\.kanbo\.test\/e\/c\/[^"]+)"/), { redirect: "manual" }); await w.atLinks(at(6, /src="(https:\/\/links\.kanbo\.test\/e\/o\/[^"]+)"/));
    await w.atLinks(/<(https:[^>]+)>/.exec(to(7).headers["List-Unsubscribe"]!)![1]!, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: "List-Unsubscribe=One-Click" }); await w.settle();

    open(`/campaigns/${id}`); const figures = (await part("Results")).getAllByRole("term").map((x) => x.closest("div")!.textContent);
    expect(figures).toEqual(["Delivered9of 12 sent", "Openedestimate11%1 of 9", "Clicked11%1 of 9", "Unsubscribed11%1 of 9", "Bounced25%3 of 12", "Reported as spam11%1 of 9"]);
    // three came back, each for its own reason, in our words and in their mail service's; the same goes into the file
    await press(/^Didn’t arrive/); const who = await part("Who did what"), why = [["p1", "There’s no such address", "550 5.1.1 user unknown"], ["p2", "Their mail service turned it away because of how it’s sent", "550-5.7.26 This mail has been blocked because the sender is unauthenticated"], ["p3", "Their mailbox is full", "452 4.2.2 mailbox full"]] as const;
    for (const [n, ours, theirs] of why) expect(await who.findByRole("row", { name: new RegExp(`${n}@acme\\.example ${ours} ${theirs}`) })).toBeInTheDocument(); expect(who.getAllByRole("row")).toHaveLength(4);
    await press("Download this list"); await waitFor(() => expect(downloaded).toHaveBeenCalledTimes(1)); expect((downloaded.mock.calls[0]![0] as string[][]).slice(1).map((x) => [x[0], x[4]])).toEqual(why.map(([n, ours, theirs]) => [`${n}@acme.example`, `${ours} (${theirs})`]));
    // the same again for those who didn't press it: not to whoever has unsubscribed since, or called it spam, or can't be reached
    await press(/^To people who didn’t click/); await waitFor(() => expect(window.location.pathname).not.toBe(`/crm/campaigns/${id}`)); const next = Number(window.location.pathname.split("/").pop());
    expect(await b.mktCampaign(next)).toMatchObject({ status: "draft", name: "January, again for people who didn’t click", subject: "What’s on in January" }); expect((await b.mktCheck(next)).count).toMatchObject({ get: 6 });
  }, 120_000);

  it("one that went over its day and then stopped by itself: what the report says, who may do what, and Kanbo lets it go on", async () => {
    const { b, brand } = await workspace(1_100), id = await gone(b, brand, 1_100), results = async (who = ann) => { open(`/campaigns/${id}`, who); await press(/^See (who’s opened|the results)/); return part("Results"); }, how = async () => (await db.sql(`select status, paused_why as why, let_go, taken from public.mkt_campaigns where id = ${id}`))[0];
    await pass(MINUTE); expect((await results()).getByText(/^Today’s limit is used up: 1,000 sent, 100 to go\. It goes on by itself on /)).toBeInTheDocument(); cleanup();
    // hours later thirty of them come back
    for (const m of w.amazon.sent.filter((x) => /^p\d@|^p[12]\d@|^p30@/.test(x.to))) w.amazon.events.push({ to: m.to, campaign: id, contact: Number(m.tags.contact), kind: "dead", detail: "" }); await w.notices(db.pg); expect(await how()).toMatchObject({ status: "paused", why: "BOUNCES" });

    // Kanbo sees it, tries that everything works, and lets it go on
    await openPanel(); expect(screen.getByText("“January” stopped by itself.").closest("p")).toHaveTextContent("Too many addresses don’t work. 1,000 of 1,100 people had it by then.");
    await press("Try everything"); expect(await screen.findByText("Tried just now, from sending to hearing back, and it all works.")).toBeInTheDocument(); expect(screen.getByText(/^The test bounce came back in \d+ seconds\.$/)).toBeInTheDocument();
    await press("Let it go on"); await user.click((await ask(/^Let “January” go on/)).getByRole("button", { name: "Let it go on" })); await screen.findByText("“January” goes on."); expect(await how()).toMatchObject({ status: "sending", let_go: 2, taken: 1_000 }); cleanup(); live.db = null;

    // somebody who may only write sees all of it, and takes nobody's addresses away
    await db.sql(`update public.mkt_settings set writers = array['${bob}'::uuid] where workspace_id = '${ws}'`); const seen = await results(bob); expect(seen.getAllByRole("term").map((x) => x.closest("div")!.textContent).slice(0, 5)).toEqual(["Delivered970of 1,000 sent", "Openedestimate0%0 of 970", "Clicked0%0 of 970", "Unsubscribed0%0 of 970", "Bounced (too many)3%30 of 1,000"]);
    await screen.findByText("p100@acme.example"); expect(screen.queryByRole("button", { name: "Download this list" })).toBeNull(); cleanup();
    open("/campaigns/settings", bob); expect(await screen.findByRole("region", { name: "This month" })).toHaveTextContent("1,000 emails sent, of the 50,000 your price includes. 100 more are waiting to go."); for (const x of ["Add a domain", "Add a brand", "Add somebody", "Connect one", "Take it back", "Check again"]) expect(screen.queryByRole("button", { name: x })).toBeNull(); cleanup();

    // the next day the rest get it
    await pass(24 * 60 * MINUTE); await pass(MINUTE); expect(await how()).toMatchObject({ status: "sent", taken: 1_100 }); open(`/campaigns/${id}`); expect((await part("Results")).getByText(/^Sent from .+ until .+, to 1,100 people\. The subject was “What’s on in January”\.$/)).toBeInTheDocument();
  }, 120_000);
});
