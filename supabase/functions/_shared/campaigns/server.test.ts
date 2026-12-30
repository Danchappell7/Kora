// @vitest-environment node
// deno-lint-ignore-file no-explicit-any
// ============================================================
// KANBO CRM — Campaigns: what the app asks the function for, asked as each
// person in a workspace, on the real migrations in PGlite, with a pretend
// Amazon and Kanbo's own public door behind the address for links.
// ============================================================
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Pg } from "../../../tests/pglite/harness.ts";
import { client } from "../crm/serverTestkit.ts";
import type { CampaignDeps } from "./deps.ts";
import { readLinkToken } from "./links.ts";
import { act, daysFor, door, front, hostOf, minutesFor } from "./server.ts";
import { tick } from "./send.ts";
import { CampaignsWorld, campaignsDatabase, hasPglite, studio, type Studio } from "./testkit.ts";
import type { AdminStatus, Campaign, CheckAnswer, TestAnswer } from "./types.ts";

const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR, EVERYONE = { include: [{ everyone: true }], exclude: [] };
const DESIGN = { v: 1, blocks: [{ id: "a", type: "text", html: "<p>Hello {{first_name|there}}, our new classes start in January. Come and try one with a friend, any morning that week.</p>" }, { id: "b", type: "button", label: "Book a class", url: "https://northwind.example/book?a=1&b=2" }] };
/** What it's refused with; it must be. */
const refused = async (p: Promise<unknown>): Promise<string> => { let got: unknown; try { got = await p; } catch (e: any) { if (!e.code) throw e; return `${e.code}: ${e.message}`; } throw new Error(`It worked: ${JSON.stringify(got)}`); };

describe("how long it takes", () => {
  it("in minutes, from the first email to the last", () => {
    // 45 a second: 4,950 in a run of 110 seconds, and the next one starts two minutes after the last
    expect([1, 2475, 2476, 50_000].map((n) => minutesFor(n, 50))).toEqual([1, 1, 2, 21]);
    // 13 a second, a new account's: 1,287 in a run
    expect([500, 50_000].map((n) => minutesFor(n, 13))).toEqual([1, 78]);
    // so fast that a run is over within the minute: 5,000 a minute
    expect([5_000, 5_001, 50_000].map((n) => minutesFor(n, 500))).toEqual([1, 2, 10]);
    expect(minutesFor(0, 50)).toBe(1);
  });
  it("in days, for a domain that may send half as much again each day", () => {
    expect(daysFor(1_000, 1_000, 1_000, Infinity)).toBe(1);
    expect(daysFor(1_001, 1_000, 1_000, Infinity)).toBe(2);
    expect(daysFor(50_000, 1_000, 1_000, Infinity)).toBe(9);                    // 1,000 1,500 2,250 3,375 5,062 7,593 11,389 17,083 … 49,252 by the eighth
    expect(daysFor(50_000, 0, 1_000, Infinity)).toBe(9);
    expect(daysFor(50_000, 20_000, 100_000, 20_000)).toBe(3);                   // Amazon's own limit is the smaller one
    expect(daysFor(1e9, 0, 1, Infinity)).toBeLessThanOrEqual(60);
    expect(daysFor(5, -10, 100, Infinity)).toBe(2);
  });
  it("knows an address for links however it's written, and nothing else", () => {
    expect(["links.kanbo.test", " https://Links.Kanbo.test/ ", "http://links.kanbo.test/e/u"].map(hostOf)).toEqual(Array(3).fill("links.kanbo.test"));
    for (const x of [null, undefined, "", "links", "links.kanbo.test:8080", "links kanbo.test", "a\"b.test", "user@links.kanbo.test"]) expect(hostOf(x)).toBeNull();
  });
});

describe.runIf(hasPglite)("what the app asks for", () => {
  let pg: Pg, w: CampaignsWorld, d: CampaignDeps, s: Studio;
  beforeAll(async () => { pg = await campaignsDatabase(); }, 120_000);
  /** (mkt_count and mkt_setup go by the database's own clock, so the world starts now) */
  async function fresh(o: Parameters<typeof studio>[2] = {}, env: Partial<CampaignDeps["env"]> = {}) {
    await pg.query("update mkt_campaigns set status = 'cancelled' where status in ('scheduled', 'sending', 'paused')");
    w = new CampaignsWorld(new Date().toISOString()); d = w.campaigns(pg, env);
    await pg.query("update mkt_worker set token = null, lease_until = null, wait_until = null, wait_why = null, told_at = null, amazon = null, ticked_at = now(), last_event_at = null, last_campaign = 0");
    s = await studio(pg, w, o);
    // the other tests' workspaces have closed, and nobody has knocked yet
    await s.rows("update mkt_domains set state = 'waiting' where id <> $1", s.domain); await pg.query("delete from rate_limits");
  }
  beforeEach(() => fresh());
  afterEach(() => { for (const words of w.warnings) expect(words).not.toMatch(/@|AKID|secret|(?<!ws-)\b\d{12}\b|arn:|kmk_|canva-/i); });

  const ask = <T = any>(who: string, action: string, more: object = {}, dd = d) => act(dd, { userId: s.people[who], db: client(pg, s.people[who]) }, { action, workspaceId: s.ws, timeZone: "Europe/London", ...more }) as Promise<T>;
  async function draft(p: object = {}, who = "bob"): Promise<Campaign> {
    const r = await client(pg, s.people[who]).rpc("mkt_save_campaign", { p_ws: s.ws, p_id: null, p: { name: "January", brandId: s.brand, subject: "News for {{first_name|you}}", preview: "What’s on", design: DESIGN, audience: EVERYONE, ...p }, p_based_on: null });
    if (r.error) throw new Error(r.error.message);
    return r.data;
  }
  const edit = async (c: Campaign, p: object): Promise<Campaign> => { const r = await client(pg, s.people.bob).rpc("mkt_save_campaign", { p_ws: s.ws, p_id: c.id, p, p_based_on: null }); if (r.error) throw new Error(r.error.message); return r.data; };
  const order = (c: Campaign, more: object = {}) => ({ id: c.id, basedOn: c.updatedAt, sendAt: null, stopAt: null, expected: 3, ...more });
  const stops = (a: CheckAnswer) => a.problems.filter((p) => p.level === "stop").map((p) => `${p.part}: ${p.message}`), warns = (a: CheckAnswer) => a.problems.filter((p) => p.level === "warn").map((p) => `${p.part}: ${p.message}`);
  const people = () => w.amazon.sent.filter((m) => !m.to.endsWith("@simulator.amazonses.com"));
  const calls = () => w.amazon.calls.length, asked = (path: string) => w.amazon.calls.filter((x) => x.endsWith(path)).length;
  const log = () => s.rows("select what, by::text as by, contact_id, campaign_id, detail from mkt_log where workspace_id = $1::uuid order by id", s.ws);
  /** The database, on a bad day. "lost": it did it, and the answer never came. "never": it never got there. A code: that's what it said. */
  const badDay = (what: (fn: string) => string | null): CampaignDeps => ({ ...d, admin: { from: d.admin.from.bind(d.admin), rpc: async (fn: string, args: any) => {
    const how = what(fn), r = how === null || how === "lost" ? await d.admin.rpc(fn, args) : null;
    return how === null ? r : { data: null, error: how === "lost" || how === "never" ? { message: "TypeError: error sending request for ada@acme.example", code: "" } : { message: "a detail about ada@acme.example", code: how } };
  } } as any });

  // ---------- who may ----------
  describe("who may", () => {
    const WRITE = "check test preferences_link pump", SEND = "schedule", ADMIN = "domain_add domain_check domain_remove", ALL = `${WRITE} ${SEND} ${ADMIN}`.split(" ");
    /** everything somebody could give, for an action that works */
    async function given() {
      const [ada] = await s.bring([{ email: "ada@acme.example" }]), c = await draft();
      return { id: c.id, basedOn: c.updatedAt, expected: 1, sendAt: null, stopAt: null, to: ["ada@acme.example"], as: null, contactId: ada, domain: "extra.northwind.example" };
    }
    it.each([["ann", ALL], ["sue", `${WRITE} ${SEND}`.split(" ")], ["bob", WRITE.split(" ")], ["cat", []], ["gus", []]])("%s", async (who, may) => {
      const q = await given();
      for (const action of ALL) {
        if (may.includes(action)) { if (action.startsWith("domain_")) continue; await ask(who, action, q); continue; }
        const before = [calls(), w.amazon.sent.length, w.emails.length, (await log()).length], said = await refused(ask(who, action, q));
        expect(said).toBe(may.length ? action === "schedule" ? "CRM_FORBIDDEN: You can write campaigns here, but not send or export. Ask an owner or admin." : "CRM_FORBIDDEN: Only an owner or admin can do that." : "CRM_FORBIDDEN: Campaigns isn’t switched on here.");
        expect([calls(), w.amazon.sent.length, w.emails.length, (await log()).length]).toEqual(before);
      }
      const at = (await s.row(q.id)).status;
      expect(at).toBe(may.includes("schedule") ? "scheduled" : "draft");
    });
    it("somebody who's suspended, who has left, or when Campaigns is switched off: nobody", async () => {
      const q = await given();
      const nothing = async (who: string) => { for (const action of ALL) expect(await refused(ask(who, action, q))).toBe("CRM_FORBIDDEN: Campaigns isn’t switched on here."); };
      await s.rows("update profiles set suspended = true where id = $1::uuid", s.people.ann); await nothing("ann");
      await s.rows("delete from workspace_members where user_id = $1::uuid", s.people.sue); await nothing("sue");
      await s.rows("update mkt_settings set enabled = false where workspace_id = $1::uuid", s.ws); await nothing("bob");
      expect([calls(), (await s.row(q.id)).status]).toEqual([0, "draft"]);
    });
    it("nobody from another workspace, whether they name this one or only its numbers", async () => {
      const q = await given(), mine = { ...s }, other = await studio(pg, w);
      for (const action of ALL) {
        const as = (workspaceId: string) => act(d, { userId: other.people.ann, db: client(pg, other.people.ann) }, { ...q, id: action.startsWith("domain") ? mine.domain : q.id, action, workspaceId });
        expect(await refused(as(mine.ws))).toBe("CRM_FORBIDDEN: Campaigns isn’t switched on here.");
        if (action === "pump" || action === "domain_add") continue;
        expect(await refused(as(other.ws))).toMatch(/^CRM_NOT_FOUND: That (campaign|person|domain) isn’t here any more\.$/);
      }
      expect((await mine.row(q.id)).status).toBe("draft"); expect((await mine.rows("select workspace_id::text as ws from mkt_domains where id = $1", mine.domain))[0].ws).toBe(mine.ws);
      expect([w.amazon.sent, w.amazon.calls.filter((x) => !x.startsWith("GET"))]).toEqual([[], []]);
    });
    it("a test can't be seen as somebody from another workspace", async () => {
      const c = await draft(), other = await studio(pg, w), [them] = await other.bring([{ email: "ada@acme.example", first: "Ada" }]);
      expect(await refused(ask("bob", "test", { id: c.id, to: ["bo@acme.example"], as: them }))).toMatch(/^CRM_NOT_FOUND/);
      expect(w.amazon.sent).toEqual([]);
    });
    it("Kanbo's own admin, and nobody else, sees how Amazon is", async () => {
      for (const action of ["status", "try"]) for (const who of ["ann", "bob", "gus"]) expect(await refused(ask(who, action))).toBe("CRM_FORBIDDEN: That’s for Kanbo’s own admin.");
      await s.rows("update profiles set is_admin = true, suspended = true where id = $1::uuid", s.people.cat);
      expect(await refused(ask("cat", "status"))).toMatch(/^CRM_FORBIDDEN/);
      expect(calls()).toBe(0);
      await s.rows("update profiles set suspended = false where id = $1::uuid", s.people.cat);
      expect((await ask<AdminStatus>("cat", "status", { workspaceId: undefined })).lines.length).toBeGreaterThan(3);
      expect(await refused(ask("cat", "check", { id: 1 }))).toMatch(/^CRM_FORBIDDEN/);                         // (which opens no workspace to them)
    });
    it("looks at a domain only so often: everybody's sending waits in the same line to Amazon", async () => {
      const look = () => ask("ann", "domain_check", { id: s.domain }), n = calls(); w.pass(MINUTE); await look(); const one = calls() - n; expect(one).toBeGreaterThan(0);
      for (let i = 1; i < 150; i++) await look();
      expect(calls() - n).toBe(one);                                             // (twice in ten seconds is one look)
      expect(await refused(look())).toBe("CRM_LIMIT: That’s a lot of looks in a few minutes, and a change to the DNS can take an hour to show. Try again in 10 minutes.");
      const other = await studio(pg, w); expect(await act(d, { userId: other.people.ann, db: client(pg, other.people.ann) }, { action: "domain_check", workspaceId: other.ws, id: other.domain })).toMatchObject({ state: "ready" });
      const m = calls(); w.pass(11 * MINUTE); expect(await look()).toMatchObject({ domain: s.domainName }); expect(calls()).toBeGreaterThan(m);
    });
    it("nor sets one up and takes it away again without end", async () => {
      let done = 0, said = "";
      for (; !said && done < 100; done++) { const x = await ask("ann", done % 2 ? "domain_remove" : "domain_add", { domain: "news.acme.example", id: (await s.rows("select id from mkt_domains where domain = 'news.acme.example'"))[0]?.id }).catch((e) => { said = `${e.code}: ${e.message}`; }); void x; await w.settle(); }
      expect(said).toMatch(/^CRM_LIMIT: That’s a lot of changes in a few minutes\. Try again in \d+ minutes?\.$/); expect(done - 1).toBe(20);
    });
    it("gives out thirty links to people's choices a day: whoever has one can say yes for them", async () => {
      const ids = await s.bring(40), link = (id: number) => ask<{ url: string }>("bob", "preferences_link", { contactId: id });
      for (const id of ids.slice(0, 30)) expect((await link(id)).url).toContain("/unsubscribe?m=");
      expect(await refused(link(ids[30]))).toBe("CRM_LIMIT: That’s 30 of these links today, the most there are in a day. The same page opens from the bottom of every email they’ve had.");
      expect((await log()).filter((x) => x.what === "got the link to their choices")).toHaveLength(30);
      w.pass(DAY); expect((await link(ids[31])).url).toContain("/unsubscribe?m=");
    });
    it("and nothing that isn't an action, or doesn't say what it's about", async () => {
      for (const action of ["", "constructor", "__proto__", "toString", "tick", "in", "delete"]) expect(await refused(ask("ann", action))).toBe("CRM_INVALID: Kanbo doesn’t know that action.");
      for (const workspaceId of [undefined, null, 7, "x", `${s.ws}' or 1=1`]) expect(await refused(ask("ann", "check", { id: 1, workspaceId }))).toBe("CRM_INVALID: Say which workspace.");
      for (const id of [undefined, null, 0, -1, 1.5, "1", 2 ** 31, {}]) { expect(await refused(ask("ann", "check", { id }))).toBe("CRM_INVALID: Say which campaign."); expect(await refused(ask("ann", "domain_check", { id }))).toBe("CRM_INVALID: Say which domain."); }
      expect(await refused(ask("ann", "check", { id: 2_000_000_000 }))).toMatch(/^CRM_NOT_FOUND/);
    });
  });

  // ---------- is it ready? ----------
  describe("check", () => {
    it("says nothing when nothing's wrong, how many get it, and how long that takes", async () => {
      await s.bring(3);
      const a = await ask<CheckAnswer>("bob", "check", { id: (await draft()).id });
      expect(a.problems).toEqual([]);
      expect(a).toMatchObject({ count: { get: 3, leftThisMonth: 600_000, leftToday: 100_000 }, minutes: 1, days: 1 });
      expect(w.warnings).toEqual([]); expect(w.amazon.sent).toEqual([]);
      const [k] = await s.rows("select token, ticked_at, wait_until from mkt_worker"); expect([k.token, k.wait_until]).toEqual([null, null]);
    });
    it("asks Amazon once a minute at most, however often they look", async () => {
      const c = await draft();
      for (let i = 0; i < 5; i++) await ask("bob", "check", { id: c.id });
      expect([asked("/account"), asked("/event-destinations")]).toEqual([1, 1]);
      w.pass(2 * MINUTE); await ask("bob", "check", { id: c.id });
      expect([asked("/account"), asked("/event-destinations")]).toEqual([2, 1]);
      w.pass(HOUR); await ask("bob", "check", { id: c.id });
      expect([asked("/account"), asked("/event-destinations")]).toEqual([3, 2]);
    });
    it("counts no more than the campaign is for", async () => {
      await s.bring(3);
      expect((await ask<CheckAnswer>("bob", "check", { id: (await draft({ most: 2 })).id })).count!.get).toBe(2);
    });
    it("says over how many days, when today's limit is smaller, or Amazon's own", async () => {
      await fresh({ floor: 100 }); await s.bring(400);
      const c = await draft(), a = await ask<CheckAnswer>("bob", "check", { id: c.id });
      expect([a.count!.leftToday, a.days, stops(a)]).toEqual([100, 3, []]);          // 100, 150, 225
    });

    const setup = (words: string) => [`setup: ${words}`];
    it.each<[string, () => void | Promise<unknown>, string[], Partial<CampaignDeps["env"]>?]>([
      ["there's no key", () => {}, setup("Kanbo can’t send campaigns yet: its sending service isn’t connected."), { ses: null }],
      ["the key has been turned off", () => { w.amazon.nextOther = Array(9).fill({ status: 403, type: "InvalidClientTokenId", message: "The security token AKIDTEST is invalid" }); }, setup("Kanbo’s sending service isn’t letting us in. Kanbo has to put that right before anything can go.")],
      ["Amazon hasn't approved the account", () => { w.amazon.account.ProductionAccessEnabled = false; }, setup("Kanbo can’t send campaigns yet: its sending service still has to approve us.")],
      ["Amazon has stopped the account", () => { w.amazon.account.SendingEnabled = false; }, setup("Kanbo’s sending service has stopped everything for now. Kanbo has to settle that with them before anything can go.")],
      ["the set-up file was never run", () => { w.amazon.set = null; }, setup("Kanbo can’t send campaigns yet: part of its own set-up for sending is missing. Ask Kanbo to look at it.")],
      ["spam reports wouldn't reach us", () => { w.amazon.set = { events: ["BOUNCE"] }; }, setup("Kanbo can’t send campaigns yet: part of its own set-up for sending is missing. Ask Kanbo to look at it.")],
      ["the clock was never switched on", () => pg.query("update mkt_worker set ticked_at = null"), setup("Sending isn’t switched on yet, so nothing would leave. Ask Kanbo to finish setting it up.")],
      ["there's no address for links", () => {}, setup("Kanbo can’t send campaigns yet: there’s no address for the links in them. Ask Kanbo to add one."), { linkHost: null }],
      ...(["nobody", "website", "elsewhere"] as const).map((how): [string, () => void, string[]] => [`${how} is at the address for links`, () => { w.links = how; }, setup("The address that links in your emails go to isn’t answering, so nobody could open them, or unsubscribe. Try again in a minute. If it goes on, tell Kanbo.")]),
    ])("stops it when %s, and says so once", async (_what, breaks, want, env) => {
      await fresh({}, env); await s.bring(3); const c = await draft();
      await breaks();
      expect(stops(await ask<CheckAnswer>("bob", "check", { id: c.id }))).toEqual(want);
      expect(await refused(ask("sue", "schedule", order(c)))).toBe(`CRM_INVALID: ${want[0].slice(7)}`);
      expect((await s.row(c.id)).status).toBe("draft");
    });
    it("goes by a brand's own address for links when it has one", async () => {
      await s.bring(1); const c = await draft();
      await s.rows("update mkt_domains set link_host = 'https://Links.Northwind.example/' where id = $1", s.domain);
      expect(stops(await ask<CheckAnswer>("bob", "check", { id: c.id }))).toHaveLength(1);
      w.linkHosts.push("links.northwind.example");
      expect((await ask<CheckAnswer>("bob", "check", { id: c.id })).problems).toEqual([]);
      const { sendAt } = await ask("sue", "schedule", order(c, { expected: 1 }));
      expect((await s.row(c.id)).frozen.linkHost).toBe("links.northwind.example"); expect(Date.parse(sendAt)).toBeGreaterThan(w.time);
    });
    it("Amazon not answering isn't a no: it says what isn't known, and nobody waits for that twice", async () => {
      await s.bring(3); const c = await draft(), words = "setup: The sending service isn’t answering just now, so we can’t say how long this takes. It goes as soon as it answers.";
      w.amazon.nextOther = Array(20).fill("lost");
      const a = await ask<CheckAnswer>("bob", "check", { id: c.id });
      expect([stops(a), warns(a), a.minutes, a.days, a.count!.get]).toEqual([[], [words], null, 1, 3]);
      const n = calls(); await ask("bob", "check", { id: c.id }); expect(calls()).toBe(n);
      w.amazon.nextOther = []; w.pass(2 * MINUTE);
      await pg.query("update mkt_worker set wait_why = 'NO_ANSWER 2', wait_until = $1::timestamptz, amazon = null", [new Date(w.time + MINUTE).toISOString()]);
      expect(warns(await ask<CheckAnswer>("bob", "check", { id: c.id }))).toEqual([words]);
      expect(calls()).toBe(n);
      w.pass(2 * MINUTE); expect((await ask<CheckAnswer>("bob", "check", { id: c.id })).problems).toEqual([]);
    });
    it("the clock having stopped is worth a line, not a stop", async () => {
      await s.bring(3); const c = await draft();
      await pg.query("update mkt_worker set ticked_at = now() - interval '7 minutes'");
      const a = await ask<CheckAnswer>("bob", "check", { id: c.id });
      expect([stops(a), warns(a)]).toEqual([[], ["setup: The job that sends every minute has stopped, so this may leave late. Tell Kanbo."]]);
    });
    it("a file that's half in, when it could be about these people", async () => {
      await s.bring(3); const c = await draft(), [f] = await s.rows("insert into mkt_sources (workspace_id, brand_id, kind, means, name, rows_total, rows_done) values ($1::uuid, $2, 'file', 'said_no', 'left.csv', 10, 4) returning id", s.ws, s.brand), words = "setup: “left.csv” hasn’t finished importing. Go on with it, or take it back, under Contacts first.";
      expect(stops(await ask<CheckAnswer>("bob", "check", { id: c.id }))).toEqual([words]);
      expect(await refused(ask("sue", "schedule", order(c)))).toBe(`CRM_INVALID: ${words.slice(7)}`);
      await s.rows("update mkt_sources set rows_done = 10 where id = $1", f.id);
      expect(stops(await ask<CheckAnswer>("bob", "check", { id: c.id }))).toEqual([]);
    });
    it("the same newsletter, a second time in a week", async () => {
      await s.bring(3); const first = await draft({ name: "New year" });
      await ask("sue", "schedule", order(first));
      const c = await draft(), a = await ask<CheckAnswer>("bob", "check", { id: c.id });
      expect(stops(a)).toEqual([]); expect(warns(a)).toHaveLength(1); expect(warns(a)[0]).toMatch(/^subject: “New year”, with the same subject, goes out on [A-Z][a-z]+day \d+ [A-Z][a-z]+\. If this is the same newsletter, people get it twice\.$/);
      await tick(d); w.pass(3 * MINUTE); await tick(d);
      expect(warns(await ask<CheckAnswer>("bob", "check", { id: c.id }))[0]).toContain("went out on");
      expect(warns(await ask<CheckAnswer>("bob", "check", { id: (await draft({ subject: "Something else" })).id }))).toEqual([]);
      w.pass(8 * DAY); await pg.query("update mkt_worker set ticked_at = $1::timestamptz", [new Date(w.time).toISOString()]);
      expect(warns(await ask<CheckAnswer>("bob", "check", { id: c.id })).filter((x) => x.startsWith("subject"))).toEqual([]);
    });
    it("who it's for can't be worked out: it says why, and never goes by an old number", async () => {
      await s.bring(3); const c = await draft();
      await s.rows("update mkt_campaigns set audience = '{\"include\": [{\"audience\": 999999}], \"exclude\": []}' where id = $1", c.id);
      const a = await ask<CheckAnswer>("bob", "check", { id: c.id });
      expect(a.count).toBeNull(); expect(stops(a)).toHaveLength(1); expect(stops(a)[0]).toMatch(/^to: /);
    });
    it("its domain, looked at again at Amazon and in the DNS", async () => {
      await s.bring(3); const c = await draft();
      w.amazon.unpublish(s.domainName); w.pass(2 * HOUR); await pg.query("update mkt_worker set ticked_at = $1::timestamptz", [new Date(w.time).toISOString()]);
      const a = await ask<CheckAnswer>("bob", "check", { id: c.id });
      expect(stops(a)).toHaveLength(1); expect(stops(a)[0]).toMatch(/^from: /); expect(stops(a)[0]).toContain(s.domainName);
      w.amazon.publish(s.domainName); w.pass(2 * MINUTE);
      expect(stops(await ask<CheckAnswer>("bob", "check", { id: c.id }))).toEqual([]);
    });
    describe("after one that went badly", () => {
      const copy = async (who: string, id: number): Promise<Campaign> => { const db = client(pg, s.people[who]), r = await db.rpc("mkt_copy_campaign", { p_ws: s.ws, p_id: id, p_kind: "once" }); if (r.error) throw new Error(r.error.message); return (await db.rpc("mkt_campaign", { p_ws: s.ws, p_id: r.data })).data; };
      const press = async (who: string, id: number, what: string): Promise<string> => { const r = await client(pg, s.people[who]).rpc("mkt_stop", { p_ws: s.ws, p_id: id, p_do: what }); return r.error?.message ?? r.data; };
      /** One that's over, or stopped, and what came of it. */
      async function gone(p: { name: string; ago?: number; status?: string } & Partial<Record<"taken" | "reporting" | "dead" | "refused" | "complaints" | "let_go", number>>): Promise<number> {
        const { name, ago = 1, status = "sent", ...n } = p, id = await s.campaign({ expected: 1 }), at = new Date(w.time - ago * DAY).toISOString();
        await s.rows(`update mkt_campaigns set name = $2, status = $3, paused_why = case when $3 = 'paused' then 'BOUNCES' end, started_at = $4::timestamptz, finished_at = case when $3 <> 'paused' then $4::timestamptz end${Object.keys(n).map((k, i) => `, ${k} = $${i + 5}`).join("")} where id = $1`, id, name, status, at, ...Object.values(n));
        return id;
      }

      it("whoever may send can't go round its stop with a copy: an owner or admin sends the next, and after two it's Kanbo's to say", async () => {
        await s.bring(400); let c = await draft({ name: "January" });
        /** Off it goes, and every address turns out to be dead. */
        const goes = async (who: string) => {
          await ask(who, "schedule", order(c, { expected: 400 })); w.pass(2 * MINUTE + 1_000); await tick(d, { most: 50 });
          for (const m of w.amazon.sent) if (m.tags.campaign === String(c.id) && m.tags.contact !== "0") await pg.query("select mkt_svc_event($1::integer, $2::bigint, 'dead', 'no such user', $3::timestamptz)", [c.id, m.tags.contact, new Date(w.time).toISOString()]);
          expect(await s.row(c.id)).toMatchObject({ status: "paused", paused_why: "BOUNCES", taken: 50, dead: 50 });
        };
        await goes("sue"); expect(await press("sue", c.id, "go")).toContain("Only an owner or admin can carry on after it stopped by itself.");
        // stopped for good or not, and as a copy or as another one
        const first = c, says = "Too many emails of “January” came back: 50 of 50. An owner or admin has to send the next one.";
        for (const how of [async () => await copy("sue", first.id), async () => { await press("sue", first.id, "cancel"); return await draft({ subject: "Something else" }); }]) {
          c = await how(); expect(stops(await ask<CheckAnswer>("sue", "check", { id: c.id }))).toEqual([`to: ${says}`]);
          expect(await refused(ask("sue", "schedule", order(c, { expected: 350 })))).toBe(`CRM_INVALID: ${says}`); expect((await s.row(c.id)).status).toBe("draft");
        }
        // an owner is told what's at stake, and may
        const a = await ask<CheckAnswer>("ann", "check", { id: c.id });
        expect([stops(a), warns(a)]).toEqual([[], ["to: Too many emails of “January” came back: 50 of 50. Find out where those people came from first: when it happens twice in a week, nothing more can go."]]);
        await goes("ann"); await press("ann", c.id, "cancel"); c = await copy("ann", c.id);
        const until = new Date(w.time + 7 * DAY), day = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", weekday: "long", day: "numeric", month: "long" }).format(until).replace(",", "");
        const held = await refused(ask("ann", "schedule", order(c, { expected: 300 })));
        expect(held).toContain(`Too many of the last emails from here came back or were reported as spam, so nothing more can go until ${day} at `); expect(held).toMatch(/ at \d\d:\d\d\. If that can’t wait, ask Kanbo to look at it\.$/);
        // Kanbo has looked at one of them; or a week has gone by
        await s.rows("update mkt_campaigns set let_go = 2 where id = $1", first.id); expect(stops(await ask<CheckAnswer>("ann", "check", { id: c.id }))).toEqual([]);
        await s.rows("update mkt_campaigns set let_go = 0 where id = $1", first.id); expect(stops(await ask<CheckAnswer>("ann", "check", { id: c.id }))).toHaveLength(1);
        w.pass(7 * DAY + MINUTE); await pg.query("update mkt_worker set ticked_at = $1::timestamptz", [new Date(w.time).toISOString()]);
        expect((await ask<CheckAnswer>("sue", "check", { id: c.id })).problems.filter((p) => p.part === "to")).toEqual([]);
      });
      it("holds against the next one exactly what would have stopped it", async () => {
        const [who] = await s.bring(1), c = await draft(), at = new Date(w.time).toISOString();
        // (the last of them is still to come back: it makes the difference, or it doesn't)
        for (const [taken, reporting, dead, refused, complaints, let_go, kind] of [[1_000, 0, 20, 0, 0, 0, "dead"], [1_000, 0, 19, 0, 0, 0, "dead"], [100, 0, 19, 0, 0, 0, "dead"], [100, 0, 18, 0, 0, 0, "dead"], [2_000, 0, 0, 20, 0, 0, "refused"], [2_000, 0, 0, 19, 0, 0, "refused"], [2_000, 0, 9, 19, 0, 0, "refused"],
          [5_000, 4_000, 0, 0, 4, 0, "complaint"], [5_000, 4_000, 0, 0, 3, 0, "complaint"], [9_000, 6_000, 0, 0, 5, 0, "complaint"], [1_000, 0, 50, 0, 0, 1, "dead"], [1_000, 0, 49, 0, 0, 1, "dead"], [1_000, 0, 0, 40, 0, 1, "refused"], [5_000, 3_000, 0, 0, 9, 1, "complaint"], [5_000, 4_000, 0, 0, 11, 1, "complaint"]] as [number, number, number, number, number, number, string][]) {
          const id = await gone({ name: "A", ago: 0, taken, reporting, dead, refused, complaints, let_go }); await s.rows("update mkt_campaigns set status = 'sending', finished_at = null where id = $1", id);
          await s.rows("insert into mkt_sends (campaign_id, contact_id, status, sent_at) values ($1, $2, 'sent', $3::timestamptz)", id, who, at); await s.rows("update mkt_contacts set email = 'ada@outlook.com' where id = $1", who);
          await s.rows("select mkt_svc_event($1::integer, $2::bigint, $3, 'x', $4::timestamptz)", id, who, kind, at);
          const { status, paused_why } = await s.row(id); await s.rows("update mkt_campaigns set status = 'sent', finished_at = $2::timestamptz where id = $1", id, at);
          const said = stops(await ask<CheckAnswer>("sue", "check", { id: c.id })).filter((x) => /has to send the next one|nothing more can go/.test(x));
          expect([[taken, reporting, dead, refused, complaints, let_go, kind], said.length]).toEqual([[taken, reporting, dead, refused, complaints, let_go, kind], status === "paused" ? 1 : 0]);
          if (status === "paused" && !let_go) expect(said[0]).toMatch({ BOUNCES: /came back/, REFUSED: /turned away/, COMPLAINTS: /as spam/ }[paused_why as "BOUNCES"]);
          await s.rows("delete from mkt_campaigns where id = $1", id);
        }
      });
      it.each<[string, Omit<Parameters<typeof gone>[0], "name">[], string[], number]>([
        ["a few came back, as they always do", [{ taken: 5_000, dead: 60, refused: 40, reporting: 3_000, complaints: 3 }, { taken: 50, dead: 19 }], [], 0],
        ["it didn't stop only because all of it was out already", [{ taken: 1_000, dead: 21 }], ["Too many emails of “A” came back: 21 of 1,000."], 0],
        ["mail services turned it away", [{ taken: 1_000, dead: 5, refused: 20 }], ["Mail services turned away too many emails of “A”: 20 of 1,000."], 0],
        ["it was reported as spam", [{ taken: 4_000, reporting: 3_000, complaints: 5 }], ["Too many people reported “A” as spam: 5 so far."], 0],
        ["it was reported as spam, and a few came back as they always do", [{ taken: 5_000, dead: 20, refused: 10, reporting: 3_000, complaints: 6 }], ["Too many people reported “A” as spam: 6 so far."], 0],
        ["an owner let it go on, and it went well enough after that", [{ taken: 5_000, dead: 200, let_go: 1 }], [], 0],
        ["Kanbo let it go on", [{ taken: 1_000, dead: 900, let_go: 2 }], [], 0],
        ["an owner let it go on, and it stopped again", [{ taken: 1_000, dead: 60, let_go: 1, status: "paused" }], [], 1],
        ["two went badly", [{ taken: 1_000, dead: 30, status: "cancelled" }, { taken: 1_000, refused: 30, ago: 6 }], [], 1],
        ["that was more than a week ago", [{ taken: 1_000, dead: 30, ago: 8 }, { taken: 1_000, dead: 900, let_go: 1, ago: 7.1 }], [], 0],
        ["it's still stopped, however long ago it began", [{ taken: 1_000, dead: 30, ago: 20, status: "paused" }], ["Too many emails of “A” came back: 30 of 1,000."], 0],
      ])("when %s", async (_what, before, needsAdmin, held) => {
        await s.bring(3); for (const [i, p] of before.entries()) await gone({ name: "AB"[i], ...p });
        const c = await draft(), sue = await ask<CheckAnswer>("sue", "check", { id: c.id }), ann = await ask<CheckAnswer>("ann", "check", { id: c.id });
        expect(stops(sue).filter((x) => !x.includes("nothing more can go"))).toEqual(needsAdmin.map((x) => `to: ${x} An owner or admin has to send the next one.`));
        expect(warns(ann)).toHaveLength(needsAdmin.length); expect([stops(sue), stops(ann)].map((x) => x.filter((y) => y.includes("nothing more can go")).length)).toEqual([held, held]);
        // and what one workspace does is never another's trouble
        const theirs = await studio(pg, w); await theirs.bring(1); const db = client(pg, theirs.people.sue), mine = (await db.rpc("mkt_save_campaign", { p_ws: theirs.ws, p_id: null, p: { name: "Theirs", brandId: theirs.brand, subject: "Hello", preview: "x", design: DESIGN, audience: EVERYONE }, p_based_on: null })).data;
        expect(((await act(d, { userId: theirs.people.sue, db }, { action: "check", workspaceId: theirs.ws, id: mine.id })) as CheckAnswer).problems.filter((p) => p.part === "to")).toEqual([]);
      });
    });
    it("one that's gone already, and a template", async () => {
      await s.bring(3); const c = await draft(), t = await draft({ kind: "template" });
      await ask("sue", "schedule", order(c));
      expect(stops(await ask<CheckAnswer>("bob", "check", { id: c.id }))).toEqual(["when: It’s already on its way."]);
      expect(stops(await ask<CheckAnswer>("bob", "check", { id: t.id }))).toEqual(["when: This is a template. Make a campaign from it, and send that."]);
      expect(await refused(ask("sue", "schedule", order(t)))).toBe("CRM_INVALID: This is a template. Make a campaign from it, and send that.");
    });
    it("a domain Kanbo has stopped", async () => {
      await fresh({ floor: 0 }); await s.bring(3);
      const a = await ask<CheckAnswer>("bob", "check", { id: (await draft()).id });
      expect(a.days).toBeNull(); expect(stops(a)).toContain(`setup: Nothing can be sent from ${s.domainName} for now. Ask Kanbo to look at it.`);
    });
  });

  // ---------- off it goes ----------
  describe("schedule", () => {
    it("leaves two minutes later, and everybody gets what was drawn", async () => {
      await s.bring([{ email: "ada@acme.example", first: "Ada" }, { email: "bo@acme.example" }]); const c = await draft();
      const { sendAt } = await ask("sue", "schedule", order(c, { expected: 2 }));
      expect(Date.parse(sendAt) - w.time).toBe(2 * MINUTE);
      const row = await s.row(c.id);
      expect(row).toMatchObject({ status: "scheduled", expected: 2, scheduled_by: s.people.sue }); expect(row.stop_at.getTime() - row.send_at.getTime()).toBe(DAY);
      expect(await s.rows("select n, url from mkt_links where campaign_id = $1", c.id)).toEqual([{ n: 1, url: "https://northwind.example/book?a=1&b=2&utm_source=kanbo&utm_medium=email&utm_campaign=January" }]);
      await tick(d); expect(people()).toEqual([]);
      w.pass(2 * MINUTE); await tick(d);
      const [ada, bo] = [...people()].sort((a, b) => a.to.localeCompare(b.to));
      expect([ada.subject, bo.subject, ada.from, ada.replyTo]).toEqual(["News for Ada", "News for you", `"Northwind Studio" <hello@${s.domainName}>`, null]);
      expect(ada.html).toContain("Hello Ada, our new classes"); expect(bo.text).toContain("Hello there, our new classes"); expect(ada.html + ada.text).not.toContain("{{");
      const link = /href="(https:\/\/links\.kanbo\.test\/e\/c\/[^"]+)"/.exec(ada.html)![1], pressed = await w.atLinks(link, { redirect: "manual" });
      expect([pressed.status, pressed.headers.get("Location")]).toEqual([302, "https://northwind.example/book?a=1&b=2&utm_source=kanbo&utm_medium=email&utm_campaign=January"]);
      expect((await log()).filter((x) => x.what === "scheduled")).toMatchObject([{ by: s.people.sue, campaign_id: c.id }]);
      expect(w.emails).toEqual([]);                                             // (two people: nobody needs telling)
    });
    it("counts opens and marks links only for a brand that wants it", async () => {
      await s.rows("update mkt_brands set open_tracking = false, add_utm = false, reply_to = 'team@northwind.example', from_name = 'Mia at Northwind' where id = $1", s.brand);
      await s.bring(1); const c = await draft(); await ask("sue", "schedule", order(c, { expected: 1 })); w.pass(2 * MINUTE); await tick(d);
      const [m] = people(); expect(m.html).not.toContain("/e/o/"); expect(m).toMatchObject({ from: `"Mia at Northwind" <hello@${s.domainName}>`, replyTo: "team@northwind.example" });
      expect(await s.rows("select url from mkt_links where campaign_id = $1", c.id)).toEqual([{ url: "https://northwind.example/book?a=1&b=2" }]);
      await s.rows("update mkt_brands set open_tracking = true where id = $1", s.brand); const two = await draft({ subject: "Another" }); await ask("sue", "schedule", order(two, { expected: 1 })); w.pass(3 * MINUTE); await tick(d);
      expect(people()[1].html).toMatch(/<img src="https:\/\/links\.kanbo\.test\/e\/o\/[^"]+\.gif"/);
    });
    it("two presses are one campaign", async () => {
      await s.bring(3); const c = await draft(), both = await Promise.allSettled([ask("sue", "schedule", order(c)), ask("ann", "schedule", order(c))]);
      expect(both.map((x) => x.status).sort()).toEqual(["fulfilled", "rejected"]);
      expect(await refused(ask("sue", "schedule", order(c)))).toBe("CRM_INVALID: It’s already on its way.");
      w.pass(2 * MINUTE); await tick(d); w.pass(MINUTE); await tick(d);
      expect(people()).toHaveLength(3);
    });
    it("only what they were looking at: not once somebody has changed it", async () => {
      await s.bring(3); const c = await draft(), now = await edit(c, { subject: "Something else" }), changed = "CRM_CONFLICT: Somebody changed it while you were looking. Check it again.";
      for (const basedOn of [c.updatedAt, undefined, null, "yesterday", 7]) expect(await refused(ask("sue", "schedule", order(now, { basedOn })))).toBe(changed);
      // the same to the millisecond, and changed all the same
      await s.rows("update mkt_campaigns set updated_at = date_trunc('milliseconds', updated_at) + interval '7 microseconds' where id = $1", c.id);
      const [{ at }] = await s.rows("select to_char(date_trunc('milliseconds', updated_at) at time zone 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') as at from mkt_campaigns where id = $1", c.id);
      expect(await refused(ask("sue", "schedule", order(c, { basedOn: at })))).toBe(changed);
      expect((await s.row(c.id)).status).toBe("draft");
    });
    it("only to about as many as they were shown", async () => {
      await s.bring(620); const c = await draft();
      expect(await refused(ask("sue", "schedule", order(c, { expected: 99 })))).toBe("CRM_CONFLICT: It’s 620 people now, and you were shown 99. Look at who it’s for again.");
      for (const expected of [undefined, null, 0, -1, 1.5, "100"]) expect(await refused(ask("sue", "schedule", order(c, { expected })))).toBe("CRM_INVALID: Count who gets it first.");
      await ask("sue", "schedule", order(c, { expected: 100 }));
      expect((await s.row(c.id)).expected).toBe(100);
    });
    it("a time that can still be stopped, within a year, and an end that comes after it", async () => {
      await s.bring(3); const c = await draft(), at = (ms: number) => new Date(w.time + ms).toISOString();
      for (const sendAt of [at(-HOUR), at(MINUTE), at(100_000), "soon", 7]) expect(await refused(ask("sue", "schedule", order(c, { sendAt })))).toBe("CRM_INVALID: Pick a time that’s still to come.");
      expect(await refused(ask("sue", "schedule", order(c, { sendAt: at(400 * DAY) })))).toBe("CRM_INVALID: Pick a day within a year from now.");
      for (const stopAt of [at(HOUR), at(3 * HOUR), "soon"]) expect(await refused(ask("sue", "schedule", order(c, { sendAt: at(3 * HOUR), stopAt })))).toMatch(/^CRM_INVALID: When it has to stop comes before it starts/);
      await ask("sue", "schedule", order(c, { sendAt: at(3 * HOUR), stopAt: at(5 * HOUR) }));
      const row = await s.row(c.id); expect([row.send_at.getTime() - w.time, row.stop_at.getTime() - w.time]).toEqual([3 * HOUR, 5 * HOUR]);
    });
    it("has as many days as it needs before it stops", async () => {
      await fresh({ floor: 100 }); await s.bring(400); const c = await draft();
      await ask("sue", "schedule", order(c, { expected: 400 }));
      const row = await s.row(c.id); expect(row.stop_at.getTime() - row.send_at.getTime()).toBe(3 * DAY);
    });
    it("nothing goes while a mail app's own “Unsubscribe” wouldn't get through", async () => {
      await s.bring(3); const c = await draft(); w.links = "wall";
      expect(stops(await ask<CheckAnswer>("bob", "check", { id: c.id }))).toEqual([]);
      expect(await refused(ask("sue", "schedule", order(c)))).toMatch(/^CRM_INVALID: A mail app’s own “Unsubscribe” button wouldn’t work/);
      expect((await s.row(c.id)).status).toBe("draft");
      w.links = "door"; await ask("sue", "schedule", order(c));
      expect(await s.rows("select 1 from mkt_consents where status = 'unsubscribed' and brand_id = $1", s.brand)).toEqual([]);          // (trying it takes nobody off)
    });
    it("tells every owner and admin when it's for more than a thousand people, whoever scheduled it", async () => {
      await s.rows("update workspace_members set role = 'admin' where user_id = $1::uuid", s.people.cat);
      await s.rows("update profiles set first_name = 'Ann <i>A</i>' where id = $1::uuid", s.people.ann); await s.rows("update mkt_brands set name = 'North <u>wind</u>' where id = $1", s.brand);
      await s.bring(1_001); const c = await draft({ name: "Spring <b>sale</b>" }, "ann");
      await ask("ann", "schedule", order(c, { expected: 1_001 })); expect([w.emails, w.jobs.length]).toEqual([[], 1]); await w.settle();         // (they don't wait for it)
      expect(w.emails.map((m) => m.to).flat().sort()).toEqual([`ann@`, `cat@`].map((x) => expect.stringContaining(x)));
      const [m] = w.emails;
      expect(m.subject).toMatch(/^“Spring <b>sale<\/b>” goes to 1,001 people on [A-Z][a-z]+day \d+ [A-Z][a-z]+ at \d\d:\d\d$/);
      expect(m.html).toContain("Spring &lt;b&gt;sale&lt;/b&gt;"); expect(m.html).not.toMatch(/<b>sale|<i>A|<u>wind/); expect(m.html).toContain("Ann &lt;i&gt;A&lt;/i&gt; Test has just scheduled it, for North &lt;u&gt;wind&lt;/u&gt;"); expect(m.html).toContain(`https://www.kanbo.test/crm/campaigns/${c.id}`);
      w.emails = []; const small = await draft({ most: 1_000, subject: "A smaller one" });
      await ask("sue", "schedule", order(small, { expected: 1_000 })); await w.settle();
      expect(w.emails).toEqual([]);
    });
    it("and once a day when it's many small ones that come to that many", async () => {
      await s.bring(400); const goes = async (n: number, who = "sue") => { await ask(who, "schedule", order(await draft({ name: `Part ${n}`, subject: `News ${n}` }), { expected: 400 })); await w.settle(); return w.emails.length; };
      expect([await goes(1), await goes(2), await goes(3), await goes(4)]).toEqual([0, 0, 1, 1]);
      expect(w.emails[0].subject).toMatch(/^“Part 3” goes to 400 people on /); expect(w.emails[0].html).toContain("That makes 1,200 people in a day, in 3 campaigns."); expect(w.emails[0].html).toContain("more than 1,000 people are written to in a day");
      const theirs = await studio(pg, w); await theirs.bring(1); await s.rows("update mkt_log set at = at - interval '25 hours' where workspace_id = $1::uuid", s.ws); expect(await goes(5)).toBe(1);        // (that was yesterday)
    });
    it("is scheduled all the same when nobody could be told", async () => {
      await s.bring(1_001); const c = await draft(); w.noKanboEmail = true;
      await ask("sue", "schedule", order(c, { expected: 1_001 })); await w.settle();
      expect((await s.row(c.id)).status).toBe("scheduled"); expect(w.warnings).toEqual([`campaigns: a workspace's admins couldn't be told (${c.id})`]);
    });
    describe("when the database is having a bad day", () => {
      const bad = "NOT_READY: Something went wrong on Kanbo’s side. Try again in a minute.";
      it("before the order: a code that means nothing was sent", async () => {
        await s.bring(3); const c = await draft();
        await s.rows("update mkt_campaigns set most = 1 where id = $1", c.id); const now = (await client(pg, s.people.bob).rpc("mkt_campaign", { p_ws: s.ws, p_id: c.id })).data;
        await s.rows("update mkt_domains set cap_floor = 0 where id = $1", s.domain);
        expect(await refused(ask("sue", "schedule", order(now), badDay((fn) => (fn === "mkt_cap" ? "never" : null))))).toBe(bad);
        expect((await s.row(c.id)).status).toBe("draft"); expect(w.warnings).toEqual(["campaigns: one couldn't be scheduled (UNKNOWN, no answer)"]);
      });
      it("the order never got there: it's still a draft, and it doesn't claim to know", async () => {
        await s.bring(3); const c = await draft();
        expect(await refused(ask("sue", "schedule", order(c), badDay((fn) => (fn === "mkt_svc_schedule" ? "never" : null))))).toBe("UNKNOWN: Something went wrong on Kanbo’s side. Try again in a moment.");
        expect((await s.row(c.id)).status).toBe("draft");
        await ask("sue", "schedule", order(c));
      });
      it("only the answer was lost: it's scheduled, and it says so", async () => {
        await s.bring(3); const c = await draft(), a = await ask("sue", "schedule", order(c), badDay((fn) => (fn === "mkt_svc_schedule" ? "lost" : null)));
        expect((await s.row(c.id)).send_at.toISOString()).toBe(a.sendAt);
      });
      it("the runtime asked again by itself: what's on its way is this very order, so that's a yes, and the owners hear of it", async () => {
        await s.bring(1_001); const c = await draft(), dd = badDay(() => null), rpc = dd.admin.rpc;
        dd.admin.rpc = (async (fn: string, args: any) => { if (fn === "mkt_svc_schedule") await d.admin.rpc(fn, args); return rpc(fn, args); }) as any;
        const a = await ask("sue", "schedule", order(c, { expected: 1_001 }), dd); await w.settle();
        expect((await s.row(c.id)).send_at.toISOString()).toBe(a.sendAt); expect(w.emails).toHaveLength(1);
        // two people in the same moment: only one of them did it
        const e = await draft({ subject: "Another" }); dd.admin.rpc = (async (fn: string, args: any) => { if (fn === "mkt_svc_schedule") await d.admin.rpc(fn, { ...args, p_by: s.people.ann }); return rpc(fn, args); }) as any;
        expect(await refused(ask("sue", "schedule", order(e, { expected: 1_001 }), dd))).toBe("CRM_INVALID: It’s already on its way.");
      });
      it("somebody else's order isn't taken for ours", async () => {
        await s.bring(3); const c = await draft(), dd = badDay(() => null), rpc = dd.admin.rpc;
        dd.admin.rpc = (async (fn: string, args: any) => { if (fn !== "mkt_svc_schedule") return rpc(fn, args); await d.admin.rpc(fn, { ...args, p_by: s.people.ann }); return { data: null, error: { message: "connection reset", code: "" } }; }) as any;
        expect(await refused(ask("sue", "schedule", order(c), dd))).toMatch(/^UNKNOWN/);
      });
      it("it took too long and was undone: nothing was sent", async () => {
        await s.bring(3); const c = await draft();
        for (const code of ["57014", "40P01", "23505"]) expect(await refused(ask("sue", "schedule", order(c), badDay((fn) => (fn === "mkt_svc_schedule" ? code : null))))).toBe(bad);
      });
    });
    it("what the database itself refuses comes through in its own words", async () => {
      await s.bring(3); const c = await draft();
      const dd = badDay(() => null), rpc = dd.admin.rpc;
      dd.admin.rpc = (async (fn: string, args: any) => { if (fn === "mkt_svc_schedule") await edit(c, { subject: "In the last moment" }); return rpc(fn, args); }) as any;
      expect(await refused(ask("sue", "schedule", order(c), dd))).toBe("CRM_CONFLICT: Somebody changed it while you were looking. Check it again.");
    });
  });

  // ---------- a test ----------
  describe("test", () => {
    const TO = "tester@northwind.example";
    it("looks like the real one, as the person they picked would get it, and changes nothing", async () => {
      const [ada] = await s.bring([{ email: "ada@acme.example", first: "Ada" }]), c = await draft();
      expect(await ask<TestAnswer>("bob", "test", { id: c.id, to: [` ${TO.toUpperCase()} `, TO], as: ada })).toEqual({ sent: [TO], refused: [] });
      expect(w.amazon.sent).toHaveLength(1);
      const [m] = w.amazon.sent;
      expect(m).toMatchObject({ to: TO, subject: "[Test] News for Ada", from: `"Northwind Studio" <hello@${s.domainName}>`, tenant: s.tenant, tags: { campaign: String(c.id), contact: "0" } });
      expect(m.html).toContain("Hello Ada"); expect(m.html).toContain('href="https://northwind.example/book?a=1&amp;b=2"'); expect(m.html + m.text).not.toMatch(/\{\{|\/e\/[co]\//);
      // both ways out can be pressed, and neither takes anybody off
      const one = /^<(.+)>$/.exec(m.headers["List-Unsubscribe"])![1]; expect(m.html).toContain(one);
      const said = await w.atLinks(one, { method: "POST", body: "List-Unsubscribe=One-Click" });
      expect([said.status, await said.text()]).toEqual([200, "This was a test email, so nothing has changed."]);
      expect((await w.atLinks(one, { redirect: "manual" })).status).toBe(302);
      expect(await s.rows("select 1 from mkt_sends where campaign_id = $1", c.id)).toEqual([]); expect((await s.row(c.id)).status).toBe("draft");
      expect((await log()).at(-1)).toMatchObject({ what: "sent a test", by: s.people.bob, campaign_id: c.id, detail: { people: 1 } });
      expect((await s.rows("select sum(sent)::int as n from mkt_usage where workspace_id = $1::uuid", s.ws))[0].n).toBe(1);
      expect((await s.rows("select last_event_at from mkt_worker"))[0].last_event_at).toBeNull();
    });
    it("is about the address itself when nobody was picked, and about nobody when we don't know them", async () => {
      await s.bring([{ email: "ada@acme.example", first: "Ada" }]); const c = await draft();
      await ask("bob", "test", { id: c.id, to: ["ada@acme.example", TO] });
      expect(w.amazon.sent.map((m) => m.subject)).toEqual(["[Test] News for Ada", "[Test] News for you"]);
    });
    it("isn't sent to whoever said no, whose address is dead, or what isn't an address", async () => {
      const [, , cy, di] = await s.bring(["ada", "bo", "cy", "di", "ed", "flo"].map((x) => ({ email: `${x}@acme.example` }))), c = await draft();
      for (const [who, why] of [["ada", "link"], ["bo", "bounce"], ["gone", null]]) await s.rows("insert into crm_unsubscribes (workspace_id, email, reason) values ($1::uuid, $2, $3)", s.ws, `${who}@acme.example`, why);
      await s.rows("update mkt_contacts set state = 'complained' where id = $1", cy); await s.rows("update mkt_contacts set state = 'blocked' where id = $1", di);
      const no = "They’ve unsubscribed from every email.", a = await ask<TestAnswer>("bob", "test", { id: c.id, to: ["ada", "bo", "cy", "di", "gone", "flo"].map((x) => `${x}@acme.example`).concat("Ada Lovelace", "x@y") });
      expect(a.sent).toEqual(["flo@acme.example"]); expect(w.amazon.sent.map((m) => m.to)).toEqual(["flo@acme.example"]);
      expect(a.refused.map((r) => `${r.to} ${r.why}`).sort()).toEqual([`ada@acme.example ${no}`, "Ada Lovelace That isn’t an email address.", "bo@acme.example An earlier email to this address came back, so nothing is sent to it.", `cy@acme.example ${no}`, `di@acme.example ${no}`, `gone@acme.example ${no}`, "x@y That isn’t an email address."].sort());
      const n = calls(); expect((await ask<TestAnswer>("bob", "test", { id: c.id, to: ["ada@acme.example"] })).sent).toEqual([]); expect(calls()).toBe(n);
    });
    it("nor to whoever has unsubscribed from its brand, unless they work here and want to see it", async () => {
      const bob = (await s.rows("select email from profiles where id = $1::uuid", s.people.bob))[0].email, gus = (await s.rows("select email from profiles where id = $1::uuid", s.people.gus))[0].email, all = ["ada@acme.example", bob, gus, "cy@acme.example"], c = await draft();
      const ids = await s.bring(all.map((email) => ({ email }))), [clay] = await s.rows("insert into mkt_brands (workspace_id, domain_id, name, from_email) values ($1::uuid, $2, 'Northwind Clay', $3) returning id", s.ws, s.domain, `clay@${s.domainName}`);
      const presses = (contact: number, brand: number) => s.rows("select mkt_svc_unsubscribe($1, $2, 'brand', now(), $3)", 0, contact, brand), sent = async () => { const a = await ask<TestAnswer>("bob", "test", { id: c.id, to: all }); return [a.sent, a.refused]; }, no = (to: string) => ({ to, why: "They’ve unsubscribed." });
      for (const id of ids.slice(0, 3)) await presses(id, s.brand);
      expect(await sent()).toEqual([[bob, "cy@acme.example"], [no("ada@acme.example"), no(gus)]]);
      // from one of its brands: for one company that's all of them, and for separate companies only that one
      await s.rows("delete from mkt_consents where contact_id = $1", ids[3]); await s.rows("insert into mkt_consents (contact_id, brand_id, status, how) values ($1, $2, 'unsubscribed', 'page')", ids[3], clay.id);
      expect(await sent()).toEqual([[bob], [no("ada@acme.example"), no(gus), no("cy@acme.example")]]);
      await s.rows("update mkt_settings set one_company = false where workspace_id = $1::uuid", s.ws); expect((await sent())[0]).toEqual([bob, "cy@acme.example"]);
    });
    it("up to ten at a time, a hundred a day, and never past the month's limit", async () => {
      await fresh({ cap: 105 }); const c = await draft(), many = (n: number) => Array.from({ length: n }, (_, i) => `t${i}@northwind.example`);
      expect(await refused(ask("bob", "test", { id: c.id, to: many(11) }))).toBe("CRM_LIMIT: Send a test to up to ten addresses.");
      for (const to of [[], undefined, null, [""], [7, {}], "  "]) expect(await refused(ask("bob", "test", { id: c.id, to }))).toBe("CRM_INVALID: Say who gets the test.");
      for (let i = 0; i < 9; i++) await ask("bob", "test", { id: c.id, to: many(10) });
      await ask("bob", "test", { id: c.id, to: many(5) });
      expect(await refused(ask("bob", "test", { id: c.id, to: many(6) }))).toBe("CRM_LIMIT: That’s a hundred test emails today. Try again tomorrow.");
      await ask("bob", "test", { id: c.id, to: many(5) }); expect(w.amazon.sent).toHaveLength(100);
      w.pass(DAY); const month = new Date(w.time).toISOString().slice(0, 7);
      if (month !== new Date().toISOString().slice(0, 7)) return;                // (the last day of a month: tomorrow there's a new hundred and five)
      expect(await refused(ask("bob", "test", { id: c.id, to: many(6) }))).toBe("CRM_LIMIT: This month’s emails are used up, and tests are counted too. Ask Kanbo to raise the limit.");
      expect(w.amazon.sent).toHaveLength(100);
    });
    it("needs a brand with an address, and a domain that's ready", async () => {
      const c = await draft(), none = await draft({ brandId: null });
      expect(await refused(ask("bob", "test", { id: none.id, to: [TO] }))).toBe("CRM_INVALID: Choose who it’s from first.");
      await s.rows("update mkt_domains set state = 'waiting' where id = $1", s.domain);
      expect(await refused(ask("bob", "test", { id: c.id, to: [TO] }))).toBe("CRM_INVALID: Its domain isn’t ready yet. Finish that in Settings first.");
      await s.rows("update mkt_brands set domain_id = null, from_email = null where id = $1", s.brand);
      expect(await refused(ask("bob", "test", { id: c.id, to: [TO] }))).toBe("CRM_INVALID: Choose who it’s from first.");
      expect(calls()).toBe(0);
    });
    it("goes while there's no address for links yet: they go to the app's own", async () => {
      await fresh({}, { linkHost: null }); const c = await draft();
      await ask("bob", "test", { id: c.id, to: [TO] });
      expect(w.amazon.sent[0].headers["List-Unsubscribe"]).toMatch(/^<https:\/\/www\.kanbo\.test\/e\/u\//);
    });
    it("a name with quotes, HTML and a field in it stays a name", async () => {
      const name = `Ada "O'Neil" <b>{{email}}</b> {{h0}} {{k}} $& \\`, [ada] = await s.bring([{ email: "ada@acme.example", first: name }]), c = await draft();
      await ask("bob", "test", { id: c.id, to: [TO, "bo@acme.example"], as: ada });
      expect(w.amazon.unrendered).toEqual([]);
      for (const m of w.amazon.sent) { expect(m.subject).not.toContain("ada@acme.example"); expect(m.html).not.toContain("<b>"); expect(m.html).toContain("&lt;b&gt;"); expect(m.text).toContain("O'Neil"); }
    });
    it.each<[string, () => void, string | TestAnswer]>([
      ["there's no key", () => { d = w.campaigns(pg, { ses: null }); }, "NOT_READY: Kanbo can’t send campaigns yet: its sending service isn’t connected."],
      ["the account isn't approved", () => { w.amazon.account.ProductionAccessEnabled = false; }, "NOT_READY: Kanbo can’t send campaigns yet: its sending service still has to approve us."],
      ["the domain has stopped working", () => { w.amazon.next = [Array(2).fill("MAIL_FROM_DOMAIN_NOT_VERIFIED")]; }, "CRM_INVALID: DOMAIN has stopped working. Settings shows which of its DNS records has gone or changed."],
      ["Kanbo's set-up is missing", () => { w.amazon.next = [Array(2).fill("CONFIGURATION_SET_NOT_FOUND")]; }, "CRM_INVALID: Part of Kanbo’s own set-up for sending is missing. Ask Kanbo to look at it."],
      ["the account is used up", () => { w.amazon.next = [Array(2).fill("ACCOUNT_DAILY_QUOTA_EXCEEDED")]; }, "CRM_INVALID: The sending service isn’t taking anything just now. Try again in a few minutes."],
      ["Amazon won't have what's in it", () => { w.amazon.next = [Array(2).fill("MESSAGE_REJECTED")]; }, { sent: [], refused: [TO, "bo@acme.example"].map((to) => ({ to, why: "The sending service won’t send it as it is. Look at its links and pictures." })) }],
      ["one of them can't be sent to", () => { w.amazon.refuses.set("bo@acme.example", "INVALID_PARAMETER"); }, { sent: [TO], refused: [{ to: "bo@acme.example", why: "The sending service can’t send to this address." }] }],
      ["one didn't go through", () => { w.amazon.next = [["SUCCESS", "TRANSIENT_FAILURE"]]; }, { sent: [TO], refused: [{ to: "bo@acme.example", why: "That didn’t go through. Try again in a minute." }] }],
      ["half of the answer is missing", () => { w.amazon.next = ["short"]; }, "UNAVAILABLE: The sending service didn’t answer, so we can’t tell whether it went. Look in the inbox before you try again."],
      ["there's no answer", () => { w.amazon.next = ["vanish"]; }, "UNAVAILABLE: The sending service didn’t answer, so we can’t tell whether it went. Look in the inbox before you try again."],
    ])("%s", async (_what, breaks, want) => {
      const c = await draft(); breaks();
      const p = ask<TestAnswer>("bob", "test", { id: c.id, to: [TO, "bo@acme.example"] });
      if (typeof want === "string") expect(await refused(p)).toBe(want.replace("DOMAIN has", `${s.domainName} has`)); else expect(await p).toEqual(want);
    });
  });

  // ---------- one person's own page ----------
  it("the link to somebody's choices is theirs, and it's written down who took it", async () => {
    const [ada] = await s.bring([{ email: "ada@acme.example" }]), { url } = await ask("bob", "preferences_link", { contactId: ada });
    const [{ link_key }] = await s.rows("select link_key from mkt_worker");
    expect(url).toMatch(/^https:\/\/www\.kanbo\.test\/unsubscribe\?m=/);
    expect(await readLinkToken(link_key, url.split("m=")[1])).toEqual({ campaign: 0, contact: ada });
    expect((await log()).at(-1)).toMatchObject({ what: "got the link to their choices", by: s.people.bob, contact_id: ada });
    for (const contactId of [undefined, null, 0, "1", -3]) expect(await refused(ask("bob", "preferences_link", { contactId }))).toBe("CRM_INVALID: Say who it’s for.");
    expect(await refused(ask("bob", "preferences_link", { contactId: 9_000_000_000 }))).toBe("CRM_NOT_FOUND: That person isn’t here any more.");
  });

  // ---------- domains and going on with it ----------
  it("an admin adds a brand's domain, looks at it, and takes it out again", async () => {
    const made = await ask("ann", "domain_add", { domain: " Extra.Northwind.example " }); await w.settle();
    expect(made).toMatchObject({ domain: "extra.northwind.example", state: "waiting" }); w.amazon.publish("extra.northwind.example"); w.pass(MINUTE);
    expect(await ask("ann", "domain_check", { id: made.id })).toMatchObject({ id: made.id, state: "ready" });
    await ask("ann", "domain_remove", { id: made.id });
    expect(w.amazon.identities.has("extra.northwind.example")).toBe(false);
    expect((await log()).map((x) => [x.what, x.detail.domain])).toEqual([["added a domain", "extra.northwind.example"], ["removed a domain", "extra.northwind.example"]]);
  });
  it("whoever is watching one go out sends some of it, and gets their answer at once", async () => {
    await s.bring(120); const c = await s.campaign(); await tick(d, { most: 50 }); expect(people()).toHaveLength(50);
    const [{ ticked_at: ticked }] = await s.rows("select ticked_at from mkt_worker"); w.pass(20_000);
    expect(await ask("bob", "pump")).toBeNull();
    expect(w.jobs).toHaveLength(1); await w.settle();
    expect(people()).toHaveLength(120); expect(await s.statuses(c)).toEqual({ sent: 120 });
    // (it's the clock that calls it finished, and only the clock says that it has been)
    expect((await s.rows("select ticked_at from mkt_worker"))[0].ticked_at).toEqual(ticked); w.pass(MINUTE); await tick(d); expect((await s.row(c)).status).toBe("sent");
  });

  it("somebody else setting up a domain in the same moment holds no campaign up, and doesn't alarm Kanbo", async () => {
    await s.bring(3); const c = await s.campaign(); w.amazon.nextOther = Array(3).fill({ status: 429, type: "TooManyRequestsException", message: "Rate exceeded" });
    await tick(d);
    expect([people().length, (await s.row(c)).status, (await s.rows("select wait_until, wait_why, told_at from mkt_worker"))[0], w.emails]).toEqual([3, "sent", { wait_until: null, wait_why: null, told_at: null }, []]);
  });

  // ---------- Kanbo's own admin ----------
  describe("how Amazon is, for Kanbo's own admin", () => {
    beforeEach(() => s.rows("update profiles set is_admin = true where id = $1::uuid", s.people.gus));
    const look = async (action = "status") => { const a = await ask<AdminStatus>("gus", action, { workspaceId: undefined }); return { ...a, by: Object.fromEntries(a.lines.map((l) => [l.what, l])) }; };
    const KEY = "Amazon’s key works", MAY = "Amazon lets us write to everybody", PARTS = "What Kanbo needs at Amazon is there", LINKS = "The address for links answers", HEARD = "Amazon tells us what bounces";
    it("everything there", async () => {
      const a = await look(), [{ events_key }] = await s.rows("select events_key from mkt_worker");
      expect(a.lines).toEqual([
        { ok: true, what: KEY, detail: "London, pay as you go." }, { ok: true, what: MAY, detail: "100,000 a day, 50 a second. 0 sent in the last 24 hours." },
        { ok: true, what: PARTS, detail: "“kanbo-campaigns”, with bounces, spam reports and refusals switched on." }, { ok: true, what: LINKS, detail: "links.kanbo.test" }, { ok: null, what: HEARD, detail: "Not tried yet. Press “Try everything”." },
      ]);
      expect(a.eventsUrl).toBe(`https://ref.supabase.test/functions/v1/campaign-events/sns/${events_key}`); expect(w.amazon.sent).toEqual([]);
    });
    it.each<[string, () => void | Promise<unknown>, Record<string, [boolean | null, RegExp]>, Partial<CampaignDeps["env"]>?]>([
      ["no key", () => {}, { [KEY]: [false, /There’s no key yet.*SES_ACCESS_KEY_ID and SES_SECRET_ACCESS_KEY/], [MAY]: [null, /until the key works/], [PARTS]: [null, /until the key works/] }, { ses: null }],
      ["a key that's been deleted", () => { w.amazon.nextOther = [{ status: 403, type: "UnrecognizedClientException", message: "AKIDTEST" }]; }, { [KEY]: [false, /turned it away \(UnrecognizedClientException\)/], [MAY]: [null, /until/], [PARTS]: [null, /until/] }],
      ["no answer", () => { w.amazon.nextOther = Array(3).fill("lost"); }, { [KEY]: [null, /didn’t answer/], [MAY]: [null, /until/], [PARTS]: [null, /didn’t answer/] }],
      ["the sandbox", () => { w.amazon.account.ProductionAccessEnabled = false; }, { [KEY]: [true, /London/], [MAY]: [false, /sandbox.*“Get set up”/] }],
      ["an account that's been stopped", () => { w.amazon.account.EnforcementStatus = "SHUTDOWN"; }, { [MAY]: [false, /has stopped our account/] }],
      ["one that's paused", () => { w.amazon.account.SendingEnabled = false; }, { [MAY]: [false, /paused/] }],
      ["one that's being looked at", () => { w.amazon.account.EnforcementStatus = "PROBATION"; }, { [MAY]: [false, /still sends, but Amazon is looking into our account.*100,000 a day/] }],
      ["the dearer plan", () => { w.amazon.account.PricingAttributes.CurrentPlan = "ESSENTIALS"; }, { [KEY]: [true, /half as much again.*“Pricing plan”/] }],
      ["no configuration set", () => { w.amazon.set = null; }, { [PARTS]: [false, /isn’t there\. Run the set-up file, campaigns_amazon\.yaml, in London/] }],
      ["one that keeps quiet about spam reports", () => { w.amazon.set = { events: ["BOUNCE", "REJECT", "RENDERING_FAILURE"] }; }, { [PARTS]: [false, /doesn’t pass on every/] }],
      ["no address for links", () => {}, { [LINKS]: [false, /CAMPAIGN_LINK_HOST/] }, { linkHost: null }],
      ["nobody at it", () => { w.links = "nobody"; }, { [LINKS]: [false, /^links\.kanbo\.test doesn’t\./] }],
      ["a wall in front of it", () => { w.links = "wall"; }, { [LINKS]: [false, /“Unsubscribe” button doesn’t get through.*Attack Mode and Bot Protection/] }],
      ["bounces that came yesterday", () => pg.query("update mkt_worker set last_event_at = now() - interval '1 day'"), { [HEARD]: [true, /^The last we heard was on [A-Z][a-z]+day \d+ [A-Z][a-z]+ at \d\d:\d\d\.$/] }],
      ["and none for a month", () => pg.query("update mkt_worker set last_event_at = now() - interval '40 days'"), { [HEARD]: [null, /Press “Try everything”/] }],
    ])("%s", async (_what, breaks, want, env) => {
      if (env) { await fresh({}, env); await s.rows("update profiles set is_admin = true where id = $1::uuid", s.people.gus); }
      await breaks();
      const a = await look();
      for (const [what, [ok, detail]] of Object.entries(want)) { expect([what, a.by[what].ok]).toEqual([what, ok]); expect(a.by[what].detail).toMatch(detail); }
      expect(new Set(a.lines.map((l) => l.what)).size).toBe(a.lines.length); expect(a.lines.map((l) => l.detail).join(" ")).not.toMatch(/AKID|secret-for-tests|link_key/);
    });
    /** Amazon's notices take a while */
    const hears = (after: number) => { const began = w.time; d = { ...d, sleep: async (ms) => { w.pass(ms); if (w.time - began >= after) await w.hear(pg); } }; };
    it("Canva's keys are looked at too, and stand apart: whatever comes of that, nothing that's sent waits for it", async () => {
      const a = await look(); expect(a.canva).toMatchObject({ ok: true, what: "People can connect their Canva" }); expect(a.lines.some((l) => /canva/i.test(l.what))).toBe(false); expect(w.canva.calls).toEqual(["POST /oauth/introspect"]);
      await s.rows("update mkt_worker set wait_until = $1::timestamptz, wait_why = 'ACCOUNT_SENDING_PAUSED'", new Date(w.time + HOUR).toISOString()); hears(0); w.canva.next = [["introspect", { status: 401, code: "invalid_client" }]];
      const b = await look("try"); expect(b.canva).toMatchObject({ ok: false }); expect(b.lines.at(-1)).toMatchObject({ ok: true, what: "Sending goes on" }); expect(JSON.stringify([a, b])).not.toMatch(/canva-secret|OC-test/);
      w.pass(MINUTE); w.canva.next = [["introspect", "lost"]]; const c = await look(); expect([c.canva?.ok, c.lines.map((l) => l.ok)]).toEqual([null, [true, true, true, true, true]]); await fresh({}, { canva: null }); await s.rows("update profiles set is_admin = true where id = $1::uuid", s.people.gus); expect([(await look()).canva?.ok, w.canva.calls]).toEqual([null, []]);
    });
    it("tries everything: one to an address that always bounces, and its bounce", async () => {
      hears(5_000); const a = await look("try");
      expect(a.by[HEARD]).toMatchObject({ ok: true }); expect(a.by[HEARD].detail).toMatch(/^The test bounce came back in \d seconds\.$/);
      expect(w.amazon.sent.map((m) => [m.to, m.tags])).toEqual([["bounce+0@simulator.amazonses.com", { campaign: "0", contact: "0" }]]);
      expect((await look()).by[HEARD].ok).toBe(true);
    });
    it("says what to look at when the bounce doesn't come, within the time there is", async () => {
      const began = w.time, a = await look("try");
      expect(a.by[HEARD].ok).toBe(false); expect(a.by[HEARD].detail).toMatch(/hasn’t come back in \d+ seconds.*Confirmed.*--no-verify-jwt/);
      expect(w.time - began).toBeLessThan(130_000);
    });
    it("isn't taken in by a bounce from last week", async () => {
      hears(0); expect((await look("try")).by[HEARD].ok).toBe(true); w.pass(7 * DAY); d = { ...d, sleep: async (ms) => { w.pass(ms); } }; w.amazon.events = [];
      expect((await look("try")).by[HEARD]).toMatchObject({ ok: false, detail: expect.stringContaining("hasn’t come back") });
    });
    it("needs a brand's domain to send from, and what's above it to work", async () => {
      await pg.query("update mkt_domains set state = 'waiting'");
      expect((await look("try")).by[HEARD]).toMatchObject({ ok: null, detail: expect.stringContaining("needs one brand’s domain that’s ready") });
      w.pass(5_000); w.amazon.set = null; expect((await look("try")).by[HEARD]).toMatchObject({ ok: null, detail: "Not tried: something above has to be put right first." });
      expect(w.amazon.sent).toEqual([]);
    });
    it("lets sending go on when what it waited for is over, and only then", async () => {
      const wait = () => pg.query("update mkt_worker set wait_until = $1::timestamptz, wait_why = 'ACCOUNT_SENDING_PAUSED'", [new Date(w.time + HOUR).toISOString()]), waits = async () => (await s.rows("select wait_until from mkt_worker"))[0].wait_until !== null;
      await wait(); await look("try"); expect(await waits()).toBe(true);           // its bounce didn't come back
      w.pass(MINUTE); hears(0); const a = await look("try");
      expect(a.lines.at(-1)).toEqual({ ok: true, what: "Sending goes on", detail: "It was waiting, and everything works again." }); expect(await waits()).toBe(false);
      await wait(); w.pass(5_000); await look(); expect(await waits()).toBe(true);           // only looking changes nothing
    });
  });

  // ---------- another system brings people ----------
  describe("the door for other systems", () => {
    let key: string, source: number;
    beforeEach(async () => { const r = await client(pg, s.people.ann).rpc("mkt_new_door", { p_ws: s.ws, p_brand: s.brand, p_name: "Bookings", p_basis: "consent", p_told: "Tick to hear from us" }); if (r.error) throw new Error(r.error.message); key = r.data.secret; source = r.data.id; });
    let reads = 0;
    const post = (contacts: unknown, bearer = `Bearer ${key}`, dd = d) => door(dd, bearer, () => { reads++; return Promise.resolve(typeof contacts === "string" || contacts === null ? contacts : JSON.stringify({ contacts })); });
    const them = () => s.rows("select c.email, c.first_name as first, k.status from mkt_contacts c left join mkt_consents k on k.contact_id = c.id where c.workspace_id = $1::uuid order by c.email", s.ws);
    it("brings people, says how many, and nothing else about anybody", async () => {
      await s.bring([{ email: "zoe@acme.example", first: "Zoe" }]); const zoe = (await s.rows("select contact_id from mkt_consents where brand_id = $1", s.brand))[0].contact_id;
      await s.rows("select mkt_svc_unsubscribe(0, $1, 'all')", zoe);
      const rows = [{ email: "Ada@Acme.example", first: "Ada", at: "2026-01-02" }, { email: "nobody" }, { email: "bo@acme.example", no: true }, { email: "zoe@acme.example", first: "Zoe" }];
      for (let i = 0; i < 2; i++) expect(await post(rows)).toEqual({ status: 200, body: { received: 4, not_addresses: 1 } });
      expect(await them()).toEqual([{ email: "ada@acme.example", first: "Ada", status: "subscribed" }, { email: "bo@acme.example", first: "", status: "unsubscribed" }, { email: "zoe@acme.example", first: "Zoe", status: "unsubscribed" }]);
      expect(await post([])).toEqual({ status: 200, body: { received: 0, not_addresses: 0 } });
    });
    it("doesn't open, or read what it's given, without a key that works", async () => {
      reads = 0;
      const no = { status: 401, body: { error: "UNAUTHORIZED", message: expect.stringContaining("That key isn’t one of Kanbo’s") } };
      for (const k of [null, "", key, "Bearer", "Bearer ", `Basic ${key}`, `Bearer ${key}0`, `Bearer ${key.slice(0, -1)}`, `Bearer kmk_${"0".repeat(40)}`, "Bearer eyJhbGciOiJIUzI1NiJ9.e30.x", `Bearer ${key} ${key}`]) expect(await post([{ email: "ada@acme.example" }], k as string)).toEqual(no);
      await client(pg, s.people.ann).rpc("mkt_door_off", { p_ws: s.ws, p_source: source });
      expect(await post([{ email: "ada@acme.example" }])).toEqual(no);
      expect([reads, await them()]).toEqual([0, []]); expect(await s.rows("select 1 from rate_limits where key like '%mkt-door%'")).toEqual([]);          // (keys that aren't ours fill no table)
    });
    it("takes a thousand at a time, and a megabyte", async () => {
      expect((await post(Array.from({ length: 1_001 }, (_, i) => ({ email: `n${i}@acme.example` })))).status).toBe(413);
      expect((await post(null)).status).toBe(413);
      expect((await post(Array.from({ length: 1_000 }, (_, i) => ({ email: `n${i}@acme.example` })))).body).toEqual({ received: 1_000, not_addresses: 0 });
    });
    it("says what it wants when it can't read what comes", async () => {
      for (const raw of ["", "{", "null", "[]", "7", "\"x\"", "{}", "{\"contacts\": {}}"]) expect(await post(raw)).toMatchObject({ status: 400, body: { error: "INVALID" } });
      expect(await post([null, 7, "x", [], { email: null }, { email: { a: 1 } }])).toEqual({ status: 200, body: { received: 6, not_addresses: 6 } });
    });
    it("lets a system knock sixty times a minute", async () => {
      for (let i = 0; i < 60; i++) expect((await post([])).status).toBe(200);
      const no = await post([]); expect(no.status).toBe(429); expect(Number(no.headers!["Retry-After"])).toBeGreaterThan(0); expect(Number(no.headers!["Retry-After"])).toBeLessThanOrEqual(60);
      w.pass(MINUTE + 1_000); expect((await post([])).status).toBe(200);
    });
    it("takes two thousand new people a day, and the same again tomorrow", async () => {
      const part = (n: number) => Array.from({ length: 1_000 }, (_, i) => ({ email: `n${n * 1_000 + i}@acme.example` }));
      for (const n of [0, 1]) expect((await post(part(n))).status).toBe(200);
      const no = await post(part(2)); expect(no).toMatchObject({ status: 429, body: { error: "LIMIT" } });
      const wait = Number(no.headers!["Retry-After"]), before = (await them()).length; expect(before).toBe(2_000); expect(wait).toBeLessThanOrEqual(86_460);
      expect(new Date(w.time + wait * 1_000).toISOString().slice(0, 10)).toBe(new Date(w.time + DAY).toISOString().slice(0, 10));
      w.pass(wait * 1_000); expect((await post(part(2))).status).toBe(200); expect(await them()).toHaveLength(3_000);
    });
    it("one row that can't be read stops nobody else's", async () => {
      const deep = (n: number) => `${"[".repeat(n)}1${"]".repeat(n)}`, good = '{"email": "good@acme.example", "first": "Bo \ud83d\ude00"}';
      for (const bad of ['{"email": "x@acme.example", "first": "Ada\\u0000"}', '{"email": "x@acme.example", "last": "\\ud800Lovelace\\udfff"}', '{"email": "x@acme.example", "attrs": {"ci\\u0000ty": "Leeds\\u0000"}}', `{"email": "x@acme.example", "attrs": {"city": ${deep(5_000)}}}`, '{"email": "x@acme.example", "first": {"a": 1}, "at": [], "was": {}, "attrs": 7}']) {
        expect([bad.slice(0, 60), await post(`{"contacts": [${bad}, ${good}]}`)]).toEqual([bad.slice(0, 60), { status: 200, body: { received: 2, not_addresses: 0 } }]);
        expect((await them()).map((x) => x.email)).toEqual(["good@acme.example", "x@acme.example"]);
        await s.rows("delete from mkt_contacts where workspace_id = $1::uuid", s.ws);
      }
      expect(await post('{"contacts": [{"email": "a\\u0000da@acme.example", "first": "Ada"}]}')).toMatchObject({ status: 200 }); expect((await them()).map((x) => x.email)).toEqual(["ada@acme.example"]);
    });
    it("a no is a no however their system writes it, and a word we don't know is never passed over: it may be one", async () => {
      const yes = [false, 0, "", "false", "No", " n ", "0", "off", null, [], {}], no = [true, 1, "true", "TRUE", "yes", "Y", "1", "on", "unsubscribed", ["x"], 2];
      expect((await post([...yes.map((v, i) => ({ email: `yes${i}@acme.example`, no: v })), ...no.map((v, i) => ({ email: `no${i}@acme.example`, no: v }))])).status).toBe(200);
      const got = Object.fromEntries((await them()).map((x) => [x.email, x.status])); yes.forEach((v, i) => expect([v, got[`yes${i}@acme.example`]]).toEqual([v, "subscribed"])); no.forEach((v, i) => expect([v, got[`no${i}@acme.example`]]).toEqual([v, "unsubscribed"]));
      for (const word of ["unsubscribed", "No", "opt_out", "first_name", "__proto__"]) expect([word, await post(`{"contacts": [{"email": "bo@acme.example"}, {"email": "ada@acme.example", ${JSON.stringify(word)}: true}]}`)]).toEqual([word, { status: 400, body: { error: "INVALID", message: `Kanbo doesn’t know “${word}”, so nobody was taken. Each person can have email, first, last, at, no, was and attrs.` } }]);
      expect((await them()).some((x) => /^(ada|bo)@/.test(x.email))).toBe(false);
    });
    it("says why nobody new comes in while it's switched off, or its brand is archived; a no still does", async () => {
      const rows = [{ email: "new@acme.example" }, { email: "left@acme.example", no: true }], left = [{ email: "left@acme.example", first: "", status: "unsubscribed" }];
      await s.rows("update mkt_settings set enabled = false where workspace_id = $1::uuid", s.ws);
      expect(await post(rows)).toEqual({ status: 403, body: { error: "OFF", message: "Campaigns is switched off in this workspace, so nobody new was taken. Whoever has unsubscribed was." } }); expect(await them()).toEqual(left);
      expect((await post(rows.slice(1))).status).toBe(200);                          // (nothing of it was left out)
      await s.rows("update mkt_settings set enabled = true where workspace_id = $1::uuid", s.ws); await s.rows("update mkt_brands set archived_at = now() where id = $1", s.brand);
      expect(await post(rows)).toEqual({ status: 403, body: { error: "OFF", message: "The brand this key is for has been archived, so nobody new was taken. Whoever has unsubscribed was." } }); expect(await them()).toEqual(left);
      await s.rows("update mkt_brands set archived_at = null where id = $1", s.brand); expect((await post(rows)).status).toBe(200);
    });
    it("and when there's no more room, as the database says it", async () => {
      expect(await post([{ email: "ada@acme.example" }], undefined, { ...d, admin: { from: d.admin.from.bind(d.admin), rpc: () => Promise.resolve({ data: null, error: { code: "P0001", message: "CRM_LIMIT There’s room for 500,000 people here." } }) } as any })).toEqual({ status: 429, body: { error: "LIMIT", message: "There’s room for 500,000 people here." }, headers: { "Retry-After": "86400" } });
    });
    it("is a system's, and never a web page's", async () => {
      const at = front({ deps: d, cronSecret: "", person: async () => null }), knock = (init: RequestInit) => at(new Request("https://ref.supabase.test/functions/v1/campaigns?action=in", init)), headers = { Authorization: `Bearer ${key}` };
      const all = [await knock({ method: "OPTIONS" }), await knock({}), await knock({ method: "POST", body: "{}" }), await knock({ method: "POST", headers, body: JSON.stringify({ contacts: [{ email: "ada@acme.example" }] }) })];
      expect(all.map((r) => r.status)).toEqual([405, 405, 401, 200]); expect(all.flatMap((r) => [...r.headers.keys()]).filter((k) => k.startsWith("access-control"))).toEqual([]);
      expect(await all[3].json()).toEqual({ received: 1, not_addresses: 0 });
      // a megabyte and a bit, that doesn't say how much it is
      const piece = new TextEncoder().encode("x".repeat(100_000)); let sent = 0;
      const endless = new ReadableStream({ pull(c) { sent++; c.enqueue(piece); } });
      expect((await knock({ method: "POST", headers, body: endless, duplex: "half" } as RequestInit)).status).toBe(413); expect(sent).toBeLessThan(20);
    });
    it("says when to come back while the database is away, and keeps what it said to itself", async () => {
      const a = await post([{ email: "ada@acme.example" }], undefined, badDay((fn) => (fn === "mkt_svc_door" ? "never" : null)));
      expect(a).toMatchObject({ status: 503, headers: { "Retry-After": "60" } }); expect(JSON.stringify(a)).not.toContain("ada@"); expect(w.warnings).toEqual(["campaigns: a system couldn't bring people (UNKNOWN, no answer)"]);
    });
  });

  // ---------- who's let in ----------
  describe("the function's own door", () => {
    const at = (cronSecret = "a-clock-secret", dd = d) => front({ deps: dd, cronSecret, person: async (a) => { const id = s.people[/^Bearer (\w+)$/.exec(a)?.[1] ?? ""]; return id ? { userId: id, db: client(pg, id) } : null; } });
    const req = (query: string, init: RequestInit = {}) => new Request(`https://ref.supabase.test/functions/v1/campaigns${query}`, init), post = (body: unknown, Authorization = "Bearer bob") => req("", { method: "POST", headers: { Authorization }, body: typeof body === "string" ? body : JSON.stringify(body) });
    it("says it's there, to anybody, in any browser", async () => {
      const r = await at()(req("?action=ping")); expect([r.status, r.headers.get("access-control-allow-origin"), r.headers.get("content-type"), await r.json()]).toEqual([200, "*", "application/json", { ok: true }]);
      const o = await at()(req("", { method: "OPTIONS" })); expect(o.status).toBe(200); expect(o.headers.get("access-control-allow-headers")).toMatch(/authorization.*apikey.*content-type/);
    });
    it("answers whoever's signed in, and nobody else", async () => {
      await s.bring(2); const c = await draft(), ok = await at()(post({ action: "check", workspaceId: s.ws, id: c.id, timeZone: "Europe/London" }));
      expect(ok.status).toBe(200); expect(await ok.json()).toMatchObject({ ok: true, result: { problems: [], count: { get: 2 } } });
      const pump = await at()(post({ action: "pump", workspaceId: s.ws })); expect(await pump.json()).toEqual({ ok: true, result: null });
      const no = await at()(post({ action: "schedule", workspaceId: s.ws, ...order(c) })); expect([no.status, await no.json()]).toEqual([403, { error: "CRM_FORBIDDEN", message: "You can write campaigns here, but not send or export. Ask an owner or admin." }]);
      for (const who of ["", "Bearer nobody", "Basic bob"]) { const r = await at()(post({ action: "check", workspaceId: s.ws, id: c.id }, who)); expect([r.status, (await r.json()).message]).toEqual([401, "You’ve been signed out. Reload the page and sign in again."]); }
      expect((await at()(req("?action=check", { headers: { Authorization: "Bearer bob" } }))).status).toBe(404);
    });
    it("can't be made to fall over by what it's sent", async () => {
      for (const body of ["", "{", "null", "[]", "7", "\"x\"", JSON.stringify({ action: "check", pad: "x".repeat(100_000) })]) { const r = await at()(post(body)); expect([r.status, await r.json()]).toEqual([400, { error: "CRM_INVALID", message: "That request couldn’t be read." }]); }
      for (const body of [{}, { action: ["check"] }, { action: { a: 1 }, workspaceId: s.ws }, { action: "check", workspaceId: [s.ws] }, { action: "check", workspaceId: s.ws, id: { $gt: 0 } }, { action: "schedule", workspaceId: s.ws, id: "1; drop table mkt_campaigns" }]) expect((await at()(post(body, "Bearer ann"))).status).toBe(400);
      expect(w.warnings).toEqual([]);
    });
    it("the clock gets its answer at once, and the sending goes on after it", async () => {
      await s.bring(3); const c = await s.campaign(), tock = (headers: Record<string, string>, method = "POST") => req("?action=tick", { method, headers });
      for (const [secret, r] of [["a-clock-secret", tock({})], ["a-clock-secret", tock({ "x-cron-secret": "a-clock-secreT" })], ["a-clock-secret", tock({ "x-cron-secret": "a-clock-secret" }, "GET")], ["a-clock-secret", tock({ Authorization: "Bearer ann" })], ["", tock({ "x-cron-secret": "" })], ["", tock({})]] as const) expect((await at(secret)(r)).status).toBe(401);
      expect([w.jobs.length, people().length]).toEqual([0, 0]);
      const r = await at()(tock({ "x-cron-secret": "a-clock-secret" })); expect([r.status, await r.json()]).toEqual([202, { ok: true }]);
      expect(w.jobs).toHaveLength(1); await w.settle(); expect(people()).toHaveLength(3); expect(await s.statuses(c)).toEqual({ sent: 3 });
    });
    it("something nobody meant: a plain sentence for them, and for the log only what kind of thing and where", async () => {
      const r = await at(undefined, { ...d, admin: { from: () => { throw new TypeError("ada@acme.example isn't a function, key AKIDTEST"); }, rpc: d.admin.rpc, storage: d.admin.storage } as any })(post({ action: "preferences_link", workspaceId: s.ws, contactId: 1 }));
      expect([r.status, await r.json()]).toEqual([500, { error: "UNKNOWN", message: "Something went wrong on Kanbo’s side. Try again in a moment." }]);
      expect(w.warnings).toHaveLength(1); expect(w.warnings[0]).toMatch(/^campaigns: failed \(TypeError at [\w.$<>]+\)$/);
    });
  });
});
