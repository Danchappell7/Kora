// @vitest-environment node
// ============================================================
// KANBO CRM — Campaigns: the links in the emails that really arrive, pressed.
// The email is email.ts's, the sending is send.ts's with a pretend Amazon,
// the database is the repo's migrations in PGlite, and the door is ours.
// linkDoor.test.ts has what scanners, forgers and bad days do to it; here
// it's what's true afterwards, and above all who gets the next campaign.
// ============================================================
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Pg } from "../../../tests/pglite/harness.ts";
import { client } from "../crm/serverTestkit.ts";
import { freezeEmail } from "./email.ts";
import { linkToken } from "./links.ts";
import { linkDoor } from "./linkDoor.ts";
import { tick } from "./send.ts";
import { act } from "./server.ts";
import { signedText } from "./sns.ts";
import { CampaignsWorld, campaignsDatabase, hasPglite, studio, type Got, type Studio } from "./testkit.ts";
import { DEFAULT_THEME, type AdminStatus } from "./types.ts";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const BOOK = "https://northwind.example/book?a=1&b=2#now", ADA = "ada@acme.example", BO = "bo@acme.example", CLICK = "List-Unsubscribe=One-Click";
const LOOK = { name: "Northwind Studio", logoUrl: null, theme: DEFAULT_THEME, company: "Northwind Studio Ltd", companyNo: "01234567", registeredOffice: "1 Mill Lane, Leeds", postalAddress: "1 Mill Lane, Leeds", privacyUrl: null };

describe.runIf(hasPglite)("the links in the emails that arrive", () => {
  let pg: Pg, w: CampaignsWorld, s: Studio, db: ReturnType<typeof client>, door: (req: Request) => Promise<Response>, log: string[], ada: number, bo: number, certificate: string, key: CryptoKeyPair;
  const behind: Promise<unknown>[] = [];

  beforeAll(async () => {
    pg = await campaignsDatabase();
    // the least that has the shape of a certificate, for Amazon's side: number, algorithm, issuer, dates, subject, key
    key = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]) as CryptoKeyPair;
    const der = (tag: number, ...parts: Iterable<number>[]) => { const all = parts.flatMap((p) => [...p]); return [tag, 0x82, all.length >> 8, all.length & 255, ...all]; };
    certificate = btoa(String.fromCharCode(...der(0x30, der(0x30, der(2, [1]), der(0x30), der(0x30), der(0x30), der(0x30), new Uint8Array(await crypto.subtle.exportKey("spki", key.publicKey))))));
  }, 120_000);

  /** A workspace whose emails went an hour ago: when something's pressed is the database's own clock. Ada and Bo said yes. */
  async function fresh(o: Parameters<typeof studio>[2] = {}) {
    await pg.query("update mkt_campaigns set status = 'cancelled' where status in ('scheduled', 'sending', 'paused')");
    await pg.query("update mkt_worker set token = null, lease_until = null, wait_until = null, wait_why = null, told_at = null, amazon = null, ticked_at = null, last_event_at = null, last_campaign = 0");
    w = new CampaignsWorld(new Date(Date.now() - 3_600_000).toISOString()); s = await studio(pg, w, o);
    db = client(pg, null); log = []; behind.length = 0;
    door = linkDoor({
      appUrl: "https://www.kanbo.test", now: () => Date.now(), sleep: async () => {}, background: (x) => { behind.push(x); }, warn: (...x) => { log.push(x.join(" ")); },
      keys: async () => { const { data } = await db.from("mkt_worker").select("link_key, events_key").eq("id", 1).maybeSingle() as Any; return { link: data.link_key, events: data.events_key }; },
      // as index.ts and PostgREST do it: an argument that isn't there is an error, not a silence
      rpc: async (fn, args) => { const { data, error } = await db.rpc(fn, args) as Any; if (error) throw new Error(`${fn}: ${error.code} ${error.message}`); return data; },
      sns: { region: "eu-west-2", account: "111122223333", fetch: (async () => new Response(certificate)) as typeof fetch },
    });
    [ada, bo] = await s.bring([{ email: ADA, first: "Ada", last: "Lovelace" }, { email: BO, first: "Bo" }]);
  }
  beforeEach(() => fresh());

  /** Another brand of the same workspace, that both have said yes to. */
  async function brand(name: string): Promise<number> {
    const [b] = await s.rows("insert into mkt_brands (workspace_id, domain_id, name, from_name, from_email, company, company_no, registered_office, postal_address, none_said_no_at) select workspace_id, domain_id, $2, $2, from_email, company, company_no, registered_office, postal_address, none_said_no_at from mkt_brands where id = $1 returning id", s.brand, name);
    await s.rows("insert into mkt_consents (contact_id, brand_id, status, how, agreed_at) select contact_id, $2, 'subscribed', 'import', now() from mkt_consents where brand_id = $1", s.brand, b.id);
    return b.id;
  }
  /** One more campaign, to everybody who may still get it. What arrived, by address. */
  async function send(from = s.brand): Promise<Map<string, Got>> {
    const { frozen, links } = freezeEmail({
      content: { subject: "News", preview: "", design: { v: 1, blocks: [{ id: "a", type: "text", html: "<p>Hello {{first_name|there}}</p>" }, { id: "b", type: "button", label: "Book", url: BOOK }] }, html: null },
      look: LOOK, fields: [], from: `"Northwind Studio" <hello@${s.domainName}>`, replyTo: null, linkHost: "links.kanbo.test", opens: true, utm: null,
    });
    const id = await s.campaign({ frozen, links }), before = w.amazon.sent.length;
    if (from !== s.brand) await s.rows("update mkt_campaigns set brand_id = $2 where id = $1", id, from);
    await tick(w.campaigns(pg)); w.pass(60_000);
    return new Map(w.amazon.sent.slice(before).filter((m) => !m.to.endsWith("@simulator.amazonses.com")).map((m) => [m.to, m]));
  }
  const press = async (url: string, init: RequestInit = {}) => { const res = await door(new Request(url, init)); await Promise.all(behind.splice(0)); return res; };
  /** What a mail app's own button does with an email. */
  const oneClick = (m: Got) => press(/^<([^>]+)>/.exec(m.headers["List-Unsubscribe"])![1], { method: "POST", body: CLICK, headers: { "Content-Type": "application/x-www-form-urlencoded" } });
  const tokenOf = (m: Got) => /\/e\/u\/([\w-]+)/.exec(m.html)![1];
  /** What the page gets for its two calls. */
  const page = async (token: string, choice?: { do: "brand" | "all" | "back"; brand?: number }): Promise<Any> => (await press(`https://links.kanbo.test/e/${choice ? "choose" : "who"}`, { method: "POST", body: JSON.stringify({ m: token, ...choice }) })).json();
  const said = async (contact: number) => (await s.rows("select brand_id, status, how from mkt_consents where contact_id = $1 order by brand_id", contact));
  const on = (r: Any) => r.who.brands.filter((b: Any) => b.on).map((b: Any) => b.name);
  const token = async (campaign: number, contact: number) => linkToken((await s.rows("select link_key from mkt_worker"))[0].link_key, campaign, contact);

  it("each works as it stands in the email, and opening them changes nothing anybody gets", async () => {
    const m = (await send()).get(ADA)!, [c] = await s.rows("select max(id) as id from mkt_campaigns");
    const [picture, link, leave] = [/<img[^>]+src="([^"]+\/e\/o\/[^"]+)"/, /href="([^"]+\/e\/c\/[^"]+)"/, /href="([^"]+\/e\/u\/[^"]+)"/].map((r) => r.exec(m.html)![1]);
    const send_ = async () => (await s.rows("select opens, clicks, unsubscribed_at from mkt_sends where campaign_id = $1 and contact_id = $2", c.id, ada))[0];
    for (const method of ["HEAD", "GET"]) {
      expect((await press(picture, { method })).headers.get("content-type")).toBe("image/gif");
      expect((await press(link, { method })).headers.get("location")).toBe(BOOK);
      const res = await press(leave, { method });
      expect([res.status, res.headers.get("location")]).toEqual([302, `https://www.kanbo.test/unsubscribe?m=${tokenOf(m)}`]);
      expect(await send_()).toEqual({ opens: method === "GET" ? 1 : 0, clicks: method === "GET" ? 1 : 0, unsubscribed_at: null });
    }
    expect((await page(tokenOf(m))).ok).toBe(true);
    expect((await said(ada)).map((k) => k.status)).toEqual(["subscribed"]);
    // the same links in the words-only half
    for (const url of m.text.match(/https:\/\/links\.kanbo\.test\S+/g)!) expect((await press(url)).status, url).toBe(302);
    expect([...(await send()).keys()].sort()).toEqual([ADA, BO]);
    expect(log).toEqual([]);
  });

  it("a mail app's one click: they never get another, from any brand of the same company", async () => {
    const kids = await brand("Northwind Kids"), first = await send();
    const res = await oneClick(first.get(ADA)!);
    expect([res.status, res.headers.get("location"), await res.text()]).toEqual([200, null, "Done. You won’t get these emails any more."]);
    expect((await said(ada)).map((k) => [k.brand_id, k.status, k.how])).toEqual([[s.brand, "unsubscribed", "one_click"], [kids, "unsubscribed", "one_click"]]);
    expect([...(await send()).keys()]).toEqual([BO]); expect([...(await send(kids)).keys()]).toEqual([BO]);
    // again, as some mail apps do, and long afterwards from the first email
    const [{ n }] = await s.rows("select count(*)::int as n from mkt_log where contact_id = $1", ada);
    expect((await oneClick(first.get(ADA)!)).status).toBe(200);
    expect((await s.rows("select count(*)::int as n from mkt_log where contact_id = $1", ada))[0].n).toBe(n);
    expect([...(await send()).keys()]).toEqual([BO]);
    expect(await s.rows("select count(*)::int as n from mkt_sends where contact_id = $1 and unsubscribed_at is not null", ada)).toEqual([{ n: 1 }]);
  });

  it("and only that brand, when a workspace's brands are separate companies", async () => {
    await fresh({ oneCompany: false });
    const other = await brand("Acme Clay"), m = (await send()).get(ADA)!;
    await oneClick(m);
    expect([...(await send()).keys()]).toEqual([BO]); expect([...(await send(other)).keys()].sort()).toEqual([ADA, BO]);
    // nobody learns from the page, or by trying numbers, that there's a third
    const [third] = await s.rows("insert into mkt_brands (workspace_id, name) values ($1::uuid, 'Acme Press') returning id", s.ws);
    for (const choice of ["brand", "back"] as const) expect(await page(tokenOf(m), { do: choice, brand: third.id })).toEqual({ error: "BAD_CHOICE" });
    expect(JSON.stringify([await page(tokenOf(m)), await page(await token(0, ada))])).not.toContain("Acme Press");
    // the page's button is the same no
    const two = (await send(other)).get(BO)!;
    await page(tokenOf(two), { do: "brand" });
    expect([...(await send(other)).keys()]).toEqual([ADA]); expect([...(await send()).keys()]).toEqual([BO]);
  });

  it("the page is told who it's for, and not one thing more", async () => {
    await s.rows("update mkt_brands set logo_url = 'https://northwind.example/logo.png' where id = $1", s.brand);
    const kids = await brand("Northwind Kids"), [{ name }] = await s.rows("select name from workspaces where id = $1::uuid", s.ws), m = (await send()).get(ADA)!, r = await page(tokenOf(m));
    expect(r).toEqual({ ok: true, who: {
      test: false, email: expect.any(String), company: name, brand: { id: s.brand, name: "Northwind Studio", logoUrl: "https://northwind.example/logo.png" },
      brands: [{ id: s.brand, name: "Northwind Studio", on: true }, { id: kids, name: "Northwind Kids", on: true }], oneCompany: true, stopped: false,
    } });
    // enough to know it's theirs, and never the address itself, however short it is
    expect(r.who.email).toMatch(/^a•+@acme\.example$/); expect(JSON.stringify(r)).not.toMatch(/ada|lovelace/i);
    for (const email of ["a@acme.example", "ab@acme.example", "abc+news@acme.example"]) {
      const [id] = await s.bring([{ email }]), { who } = await page(await token(Number((await s.rows("select max(id) as id from mkt_campaigns"))[0].id), id));
      expect(who.email, email).toMatch(/^.?•+@acme\.example$/); expect(who.email).not.toContain(email.split("@")[0].slice(1) || "a@");
    }
  });

  it("the page's one button is the same no, and each brand can be switched back on by itself", async () => {
    const kids = await brand("Northwind Kids"), clay = await brand("Northwind Clay"), t = tokenOf((await send()).get(ADA)!);
    expect(on(await page(t, { do: "brand" }))).toEqual([]);
    for (const from of [s.brand, kids, clay]) expect([...(await send(from)).keys()]).toEqual([BO]);
    expect(on(await page(t, { do: "back", brand: kids }))).toEqual(["Northwind Kids"]);
    expect([...(await send(kids)).keys()].sort()).toEqual([ADA, BO]); expect([...(await send()).keys()]).toEqual([BO]);
    // only one of several: the others stay as they were
    const b = tokenOf((await send()).get(BO)!);
    expect(on(await page(b, { do: "brand", brand: clay }))).toEqual(["Northwind Studio", "Northwind Kids"]);
    expect([...(await send(clay)).keys()]).toEqual([]); expect([...(await send()).keys()]).toEqual([BO]);
    // "these emails", when they come back without saying which
    expect(on(await page(t, { do: "back" }))).toEqual(["Northwind Studio", "Northwind Kids"]);
    expect((await said(ada)).find((k) => k.brand_id === s.brand)).toMatchObject({ status: "subscribed", how: "page" });
    expect(log).toEqual([]);
  });

  it("everything: every brand, separate companies too, and the team's own automatic emails", async () => {
    await fresh({ oneCompany: false });
    const other = await brand("Acme Clay"), t = tokenOf((await send()).get(ADA)!), r = await page(t, { do: "all" });
    expect([on(r), r.who.stopped]).toEqual([[], true]);
    expect([...(await send()).keys()]).toEqual([BO]); expect([...(await send(other)).keys()]).toEqual([BO]);
    expect(await s.rows("select email, reason from crm_unsubscribes where workspace_id = $1::uuid", s.ws)).toEqual([{ email: ADA, reason: "link" }]);
    // back to one: that one, and what the page says is what happens
    const back = await page(t, { do: "back", brand: s.brand });
    expect(on(back)).toEqual(["Northwind Studio"]);
    expect([...(await send()).keys()].sort()).toEqual([ADA, BO]); expect([...(await send(other)).keys()]).toEqual([BO]);
    expect(back.who.stopped).toBe((await s.rows("select 1 from crm_unsubscribes where workspace_id = $1::uuid and email = $2", s.ws, ADA)).length > 0);
  });

  it("somebody's own link, that didn't come in an email: the same choices", async () => {
    const kids = await brand("Northwind Kids"), t = await token(0, ada), r = await page(t);
    expect(r.who).toMatchObject({ test: false, brand: null, brands: [{ id: s.brand, on: true }, { id: kids, on: true }] });
    expect(on(await page(t, { do: "brand", brand: kids }))).toEqual(["Northwind Studio"]);
    expect([...(await send(kids)).keys()]).toEqual([BO]); expect([...(await send()).keys()].sort()).toEqual([ADA, BO]);
    expect(on(await page(t, { do: "back", brand: kids }))).toEqual(["Northwind Studio", "Northwind Kids"]);
    // we answer "you won't get these any more", so it has to be so
    expect((await press(`https://links.kanbo.test/e/u/${t}`, { method: "POST", body: CLICK })).status).toBe(200);
    expect([...(await send(kids)).keys()]).toEqual([BO]); expect([...(await send()).keys()]).toEqual([BO]);
    await page(await token(0, bo), { do: "all" });
    expect([...(await send()).keys()]).toEqual([]);
  });

  it("a test email's links work, and change nothing and count nobody", async () => {
    await send();
    const [{ id }] = await s.rows("select max(id) as id from mkt_campaigns"), t = await token(id, 0), all = () => s.rows("select (select coalesce(sum(opens + clicks), 0)::int from mkt_sends) as n, (select count(*)::int from mkt_clicks) as clicks, (select count(*)::int from mkt_consents where status = 'unsubscribed') as noes, (select count(*)::int from crm_unsubscribes) as off"), before = await all();
    expect((await press(`https://links.kanbo.test/e/c/${t}/1`)).headers.get("location")).toBe(BOOK);
    expect((await press(`https://links.kanbo.test/e/o/${t}.gif`)).status).toBe(200);
    expect((await press(`https://links.kanbo.test/e/u/${t}`, { method: "POST", body: CLICK })).status).toBe(200);
    expect((await page(t)).who).toMatchObject({ test: true, brand: { id: s.brand, name: "Northwind Studio" } });
    for (const choice of [{ do: "brand" }, { do: "all" }, { do: "back" }] as const) expect((await page(t, choice)).who).toMatchObject({ test: true });
    expect(await all()).toEqual(before);
  });

  it("somebody who's been forgotten, or whose company has left: the answer is kind, and nothing's written", async () => {
    const m = (await send()).get(ADA)!, b = (await send()).get(BO)!;
    // as the app does it, by the address they have now: the email that went to the one before knows them no better
    const [now] = await s.bring([{ email: "ada@new.example", first: "Ada" }]);
    await s.rows("select mkt_moved($1::uuid, $2, $3)", s.ws, ada, now);
    const later = (await send()).get("ada@new.example")!;
    expect((await client(pg, s.people.ann).rpc("mkt_forget", { p_ws: s.ws, p_contact: now }) as Any).error).toBeNull();
    for (const x of [m, later]) {
      const t = tokenOf(x);
      expect(await page(t)).toEqual({ ok: true, who: null });
      expect((await oneClick(x)).status).toBe(200);
      expect(await page(t, { do: "all" })).toEqual({ ok: true, who: null }); expect(await page(t, { do: "back", brand: s.brand })).toEqual({ ok: true, who: null });
      expect((await press(/href="([^"]+\/e\/c\/[^"]+)"/.exec(x.html)![1])).headers.get("location")).toBe(BOOK);
      expect((await press(/<img[^>]+src="([^"]+\/e\/o\/[^"]+)"/.exec(x.html)![1])).status).toBe(200);
    }
    expect([await said(ada), await said(now)]).toEqual([[], []]);
    expect(await s.rows("select 1 from crm_unsubscribes where workspace_id = $1::uuid", s.ws)).toEqual([]);
    expect(await s.rows("select 1 from mkt_contacts where id in ($1, $2) union all select 1 from mkt_log where contact_id in ($1, $2) union all select 1 from mkt_clicks where contact_id in ($1, $2)", ada, now)).toEqual([]);
    await s.rows("delete from workspaces where id = $1::uuid", s.ws);
    expect(await page(tokenOf(b))).toEqual({ ok: true, who: null });
    expect((await oneClick(b)).status).toBe(200);
    const link = await press(/href="([^"]+\/e\/c\/[^"]+)"/.exec(b.html)![1]);
    expect([302, 410]).toContain(link.status);
    expect(log).toEqual([]);
  });

  it("an email from years ago still unsubscribes, when who got it has been deleted since", async () => {
    const m = (await send()).get(ADA)!;
    await s.rows("delete from mkt_sends where contact_id = $1", ada); await s.rows("delete from mkt_clicks where contact_id = $1", ada);
    expect((await oneClick(m)).status).toBe(200);
    expect([...(await send()).keys()]).toEqual([BO]);
    expect((await press(/<img[^>]+src="([^"]+\/e\/o\/[^"]+)"/.exec(m.html)![1])).status).toBe(200);
    expect((await press(/href="([^"]+\/e\/c\/[^"]+)"/.exec(m.html)![1])).headers.get("location")).toBe(BOOK);
    expect(log).toEqual([]);
  });

  it("and one whose campaign, or whose brand, has gone since", async () => {
    const kids = await brand("Northwind Kids"), t = await token(2_000_000_000, ada);
    expect((await page(t)).who).toMatchObject({ brand: null, brands: [{ id: s.brand, on: true }, { id: kids, on: true }] });
    expect((await press(`https://links.kanbo.test/e/u/${t}`, { method: "POST", body: CLICK })).status).toBe(200);
    expect([...(await send()).keys()]).toEqual([BO]); expect([...(await send(kids)).keys()]).toEqual([BO]);
    // a brand that's been put away can't be chosen, but it can be told no: it may come back
    const m = tokenOf((await send()).get(BO)!);
    await s.rows("update mkt_brands set archived_at = now() where id = $1", s.brand);
    expect((await page(m)).who).toMatchObject({ brand: { id: s.brand, name: "Northwind Studio" }, brands: [{ id: kids, on: true }] });
    expect(on(await page(m, { do: "brand" }))).toEqual([]);
    expect((await said(bo)).map((k) => k.status)).toEqual(["unsubscribed", "unsubscribed"]);
    expect(log).toEqual([]);
  });

  it("somebody whose address has changed: a no from an email to the old one is a no at the new one, and so is a yes", async () => {
    const old = (await send()).get(ADA)!, [now] = await s.bring([{ email: "ada@new.example", first: "Ada" }]);
    await s.rows("select mkt_moved($1::uuid, $2, $3)", s.ws, ada, now);
    expect([...(await send()).keys()].sort()).toEqual(["ada@new.example", BO]);
    await oneClick(old);
    expect([...(await send()).keys()]).toEqual([BO]);
    expect(on(await page(tokenOf(old)))).toEqual([]);
    expect((await page(tokenOf(old))).who.email).toBe("a•••@acme.example");      // whoever reads that mailbox now isn't told of the new one
    expect(on(await page(tokenOf(old), { do: "back" }))).toEqual(["Northwind Studio"]);
    expect([...(await send()).keys()].sort()).toEqual(["ada@new.example", BO]);
    // everything is everything: the team's own automatic emails stop at the address they use now, too
    await page(tokenOf(old), { do: "all" });
    expect((await s.rows("select email from crm_unsubscribes where workspace_id = $1::uuid order by email", s.ws)).map((r) => r.email)).toEqual([ADA, "ada@new.example"]);
  });

  it("the same no from a mail app and the page, several times over, is written down once for each brand", async () => {
    const kids = await brand("Northwind Kids"), m = (await send()).get(ADA)!, t = tokenOf(m);
    const all = await Promise.all([oneClick(m), oneClick(m), page(t, { do: "brand" }), page(t, { do: "all" }), press(`https://links.kanbo.test/e/u/${t}`)]);
    expect((all.slice(0, 2) as Response[]).map((r) => r.status)).toEqual([200, 200]);
    expect((await said(ada)).map((k) => [k.brand_id, k.status])).toEqual([[s.brand, "unsubscribed"], [kids, "unsubscribed"]]);
    expect(await s.rows("select count(*)::int as n from mkt_log where contact_id = $1 and what = 'said no'", ada)).toEqual([{ n: 2 }]);
    expect(log).toEqual([]);
  });

  it("a link Kanbo has stopped leads nowhere from the next press on", async () => {
    const url = /href="([^"]+\/e\/c\/[^"]+)"/.exec((await send()).get(ADA)!.html)![1];
    expect((await press(url)).status).toBe(302);
    await s.rows("update mkt_links set off_at = now() where campaign_id = (select max(id) from mkt_campaigns)");
    // whoever presses first may still get there: the answer we remember goes out before the database's
    await press(url);
    expect((await press(url)).status).toBe(410);
  });

  // ---------------------------------------------------------- Amazon's side
  const notice = async (event: Any) => {
    const m: Record<string, string> = { Type: "Notification", MessageId: "m-1", TopicArn: "arn:aws:sns:eu-west-2:111122223333:kanbo-campaigns-events", Timestamp: new Date().toISOString(), SignatureVersion: "2", SigningCertURL: `https://sns.eu-west-2.amazonaws.com/SimpleNotificationService-${"a".repeat(32)}.pem`, Message: JSON.stringify(event) };
    m.Signature = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key.privateKey, new TextEncoder().encode(signedText(m))))));
    return press(`https://ref.supabase.test/functions/v1/campaign-events/sns/${(await s.rows("select events_key from mkt_worker"))[0].events_key}`, { method: "POST", body: JSON.stringify(m), headers: { "Content-Type": "text/plain" } });
  };
  it("a dead address isn't written to again, a spam report is a no to every brand, and both stay so", async () => {
    const kids = await brand("Northwind Kids"), got = await send(), mail = (to: string) => ({ destination: [to], tags: Object.fromEntries(Object.entries(got.get(to)!.tags).map(([k, v]) => [k, [v]])) });
    const spam = { eventType: "Complaint", mail: mail(ADA), complaint: { complaintSubType: null, complaintFeedbackType: "abuse", complainedRecipients: [{ emailAddress: ADA }] } };
    const gone = { eventType: "Bounce", mail: mail(BO), bounce: { bounceType: "Permanent", bounceSubType: "NoEmail", bouncedRecipients: [{ emailAddress: BO, status: "5.1.1", diagnosticCode: `smtp; 550 5.1.1 <${BO}>: user unknown` }] } };
    // Amazon says that it may bring the same thing twice: it's counted once, or a few doubles would stop a campaign that's going well
    for (const e of [spam, gone, gone, spam]) expect((await notice(e)).status).toBe(200);
    expect(await s.rows("select dead, refused from mkt_campaigns where workspace_id = $1::uuid", s.ws)).toEqual([{ dead: 1, refused: 0 }]);
    expect(await s.rows("select what, count(*)::int as n from mkt_log where contact_id = $1 group by what order by what", ada)).toEqual([{ what: "complained", n: 1 }, { what: "said no", n: 2 }]);
    expect(await s.rows("select id, state from mkt_contacts where workspace_id = $1::uuid order by id", s.ws)).toEqual([{ id: ada, state: "complained" }, { id: bo, state: "bounced" }]);
    expect((await said(ada)).map((k) => k.status)).toEqual(["unsubscribed", "unsubscribed"]);
    expect((await s.rows("select error from mkt_sends where contact_id = $1", bo))[0].error).not.toContain("@");
    expect([...(await send()).keys()]).toEqual([]); expect([...(await send(kids)).keys()]).toEqual([]);
    // what the page says is so: somebody who reported us sees everything off
    expect(on(await page(tokenOf(got.get(ADA)!)))).toEqual([]);
    expect(log).toEqual([]);
  });

  it("a full mailbox is only written down, once for each email: it's still written to", async () => {
    const m = (await send()).get(BO)!, full = { eventType: "Bounce", mail: { destination: [BO], tags: Object.fromEntries(Object.entries(m.tags).map(([k, v]) => [k, [v]])) }, bounce: { bounceType: "Transient", bounceSubType: "MailboxFull", bouncedRecipients: [{ emailAddress: BO, status: "4.2.2" }] } };
    for (let i = 0; i < 8; i++) expect((await notice(full)).status).toBe(200);
    expect(await s.rows("select state, soft_bounces from mkt_contacts where id = $1", bo)).toEqual([{ state: "ok", soft_bounces: 1 }]);
    expect((await send()).has(BO)).toBe(true);
    expect(on(await page(tokenOf(m)))).toEqual(["Northwind Studio"]);
  });

  it("somebody who reported us, or whose address had died, can still say yes again themselves, and then it's true", async () => {
    const got = await send();
    await s.rows("update mkt_consents set status = 'unsubscribed', how = 'complaint' where contact_id = $1", ada); await s.rows("update mkt_contacts set state = 'complained' where id = $1", ada);
    expect(on(await page(tokenOf(got.get(ADA)!), { do: "back" }))).toEqual(["Northwind Studio"]);
    expect((await send()).has(ADA)).toBe(true);
    // but not past Amazon's own list. The page is told it's still off, so it can say so
    await s.rows("update mkt_contacts set state = 'blocked' where id = $1", bo);
    expect(on(await page(tokenOf(got.get(BO)!), { do: "back" }))).toEqual([]);
    expect((await send()).has(BO)).toBe(false);
  });

  // ---------------------------------------------------------- with the app's own server
  /** What the app's function is given, with this door at the address its links lead to. */
  const server = (asked: string[] = []) => {
    const d = w.campaigns(pg), net = d.fetch;
    d.fetch = (async (url: string, init: RequestInit = {}) => { if (!url.startsWith("https://links.kanbo.test/")) return net(url, init); asked.push(`${init.method ?? "GET"} ${new URL(url).pathname.split("/")[2]}`); return press(url, init); }) as typeof fetch;
    return d;
  };
  it("written, tested and scheduled as the app does it: every link in both emails leads where it should", async () => {
    const asked: string[] = [], d = server(asked), sue = { userId: s.people.sue, db: client(pg, s.people.sue) as Any }, app = (action: string, q: object) => act(d, sue, { action, workspaceId: s.ws, ...q }) as Promise<Any>;
    await tick(d);                                                                  // the job that runs every minute
    const { data: draft, error } = await sue.db.rpc("mkt_save_campaign", { p_ws: s.ws, p_id: null, p: { name: "Spring", brandId: s.brand, subject: "News", audience: { include: [{ everyone: true }], exclude: [] },
      design: { v: 1, blocks: [{ id: "a", type: "text", html: "<p>Hello {{first_name|there}}</p>" }, { id: "b", type: "button", label: "Book", url: BOOK }] } }, p_based_on: null });
    expect(error).toBeNull();
    // a test: it says that's what it is, its button goes straight there, and nothing anybody does with it counts
    expect((await app("test", { id: draft.id, to: ["bob@northwind.example"] })).sent).toEqual(["bob@northwind.example"]);
    const trial = w.amazon.sent.at(-1)!, all = () => s.rows("select (select count(*)::int from mkt_consents where status = 'unsubscribed') as noes, (select count(*)::int from mkt_clicks) as clicks, (select count(*)::int from crm_unsubscribes) as off"), before = await all();
    expect(trial.html).toContain(`href="${BOOK.replace(/&/g, "&amp;")}"`);
    expect((await oneClick(trial)).status).toBe(200);
    expect((await page(tokenOf(trial), { do: "all" })).who).toMatchObject({ test: true, email: null, brand: { id: s.brand } });
    expect(await all()).toEqual(before);
    // the real one
    const check = await app("check", { id: draft.id });
    expect(check.problems.filter((p: Any) => p.level === "stop")).toEqual([]);
    await app("schedule", { id: draft.id, basedOn: draft.updatedAt, sendAt: null, stopAt: null, expected: check.count.get });
    expect(asked).toContain("GET ping"); expect(asked).toContain("POST u");         // it doesn't let one go whose links lead nowhere
    w.pass(3 * 60_000); await tick(d);
    const got = new Map(w.amazon.sent.map((m) => [m.to, m])), m = got.get(ADA)!;
    expect((await press(/href="([^"]+\/e\/c\/[^"]+)"/.exec(m.html)![1])).headers.get("location")).toBe(BOOK.replace("#", "&utm_source=kanbo&utm_medium=email&utm_campaign=Spring#"));
    expect((await page(tokenOf(m))).who).toMatchObject({ test: false, brand: { id: s.brand }, brands: [{ on: true }] });
    await oneClick(m);
    expect((await app("check", { id: (await sue.db.rpc("mkt_save_campaign", { p_ws: s.ws, p_id: null, p: { name: "Summer", brandId: s.brand, subject: "More", audience: { include: [{ everyone: true }], exclude: [] } }, p_based_on: null })).data.id })).count).toMatchObject({ get: 1, out: { unsubscribed: 1 } });
    // the link a team hands to somebody on the phone
    const { url } = await app("preferences_link", { contactId: bo });
    expect(url).toMatch(/^https:\/\/www\.kanbo\.test\/unsubscribe\?m=0-/);
    expect((await page(new URL(url).searchParams.get("m")!)).who).toMatchObject({ brand: null, brands: [{ id: s.brand, on: true }] });
    expect(log).toEqual([]);
  });

  it("Kanbo's own check of its set-up goes there and back through this door", async () => {
    await s.rows("update profiles set is_admin = true where id = $1::uuid", s.people.ann);
    const asked: string[] = [], d = server(asked), wait = d.sleep;
    // Amazon's test address sends every email back, a moment later
    d.sleep = async (ms) => { await wait(ms); for (const e of w.amazon.events.splice(0)) expect((await notice({ eventType: "Bounce", mail: { destination: [w.amazon.sent.at(-1)!.to], tags: { campaign: [String(e.campaign)], contact: [String(e.contact)] } }, bounce: { bounceType: "Permanent", bounceSubType: "General", bouncedRecipients: [{ emailAddress: "bounce@simulator.amazonses.com" }] } })).status).toBe(200); };
    const { lines, eventsUrl } = await act(d, { userId: s.people.ann, db: client(pg, s.people.ann) as Any }, { action: "try" }) as AdminStatus;
    expect(lines.filter((l) => !l.ok)).toEqual([]);
    expect(asked).toEqual(["GET ping", "POST u"]);
    // the address it shows, for Amazon, is this door's
    expect((await press(eventsUrl, { method: "POST", body: "{}" })).status).toBe(403); expect(log.join()).toContain("refused a message"); expect(log.join()).not.toContain("wrong key");
  });
});
