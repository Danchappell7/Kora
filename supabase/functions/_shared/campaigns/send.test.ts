// @vitest-environment node
// deno-lint-ignore-file no-explicit-any
// ============================================================
// KANBO CRM — Campaigns: the sending, on the real migrations in PGlite and
// with a pretend Amazon. What's promised at the top of send.ts, and each
// way it could be broken.
// ============================================================
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Pg } from "../../../tests/pglite/harness.ts";
import { client } from "../crm/serverTestkit.ts";
import type { CampaignDeps } from "./deps.ts";
import { freezeEmail } from "./email.ts";
import { readLinkToken } from "./links.ts";
import { accountNow, pump, sendRun, setupNow, tick } from "./send.ts";
import { fromHeader, type Mailer } from "./ses.ts";
import { CampaignsWorld, campaignsDatabase, hasPglite, snsNotice, studio, type Next, type Studio } from "./testkit.ts";
import { DEFAULT_THEME } from "./types.ts";

const MINUTE = 60_000, HOUR = 60 * MINUTE;
describe.runIf(hasPglite)("sending", () => {
  let pg: Pg, w: CampaignsWorld, d: CampaignDeps, s: Studio;
  beforeAll(async () => { pg = await campaignsDatabase(); }, 120_000);
  async function fresh(o: Parameters<typeof studio>[2] = {}) {
    await pg.query("update mkt_campaigns set status = 'cancelled' where status in ('scheduled', 'sending', 'paused')");
    await pg.query("update mkt_worker set token = null, lease_until = null, wait_until = null, wait_why = null, told_at = null, amazon = null, ticked_at = null, last_event_at = null, last_campaign = 0");
    w = new CampaignsWorld(); d = w.campaigns(pg); s = await studio(pg, w, o);
  }
  beforeEach(() => fresh());
  // whatever happened: no address, key or account number in the log, or kept beside anybody's email
  afterEach(async () => {
    const kept = (await pg.query<{ error: string }>("select distinct error from mkt_sends where error is not null union select paused_why from mkt_campaigns where paused_why is not null union select wait_why from mkt_worker where wait_why is not null")).rows.map((r) => r.error);
    for (const words of [...w.warnings, ...kept]) expect(words).not.toMatch(/@|AKID|secret|(?<!ws-)\b\d{12}\b|arn:/i);
  });

  const isTest = (m: { to: string }) => m.to.endsWith("@simulator.amazonses.com");
  const people = () => w.amazon.sent.filter((m) => !isTest(m)), tests = () => w.amazon.sent.filter(isTest);
  /** how many got it, and how many times at most */
  const got = () => { const by = new Map<string, number>(); for (const m of people()) by.set(m.to, (by.get(m.to) ?? 0) + 1); return { people: by.size, most: Math.max(0, ...by.values()) }; };
  const worker = async () => (await s.rows("select * from mkt_worker"))[0];
  /** the clock, for as long as this; what comes back from Amazon is heard as it does */
  async function minutes(n: number, o: { hear?: boolean; most?: number; d?: CampaignDeps } = {}) {
    for (let i = 0; i < n; i++) { await tick(o.d ?? d, { most: o.most }); if (o.hear !== false) await w.hear(pg); w.pass(MINUTE); }
  }
  /** somebody says no: on the page, or with their mail app's one click */
  const no = (campaign: number, contact: number) => s.rows("select mkt_svc_unsubscribe($1, $2, 'one_click', $3::timestamptz)", campaign, contact, new Date(w.time).toISOString());
  const goOn = (c: number) => s.rows("update mkt_campaigns set status = 'sending', paused_why = null where id = $1 and status = 'paused'", c);
  /** The database, on a bad day. "lost": it did it, and the answer never came. "never": it never got there. */
  function badDay(what: (fn: string, n: number) => "lost" | "never" | null): CampaignDeps {
    const counts = new Map<string, number>(), none = { data: null, error: { message: "TypeError: error sending request", code: "" } };
    return { ...d, admin: { from: d.admin.from.bind(d.admin), rpc: async (fn: string, args: any) => {
      const n = (counts.get(fn) ?? 0) + 1; counts.set(fn, n);
      const how = what(fn, n);
      if (how === "never") return none;
      const r = await d.admin.rpc(fn, args);
      return how === "lost" ? none : r;
    } } as any };
  }

  it("sends everybody theirs, once, and says when it's finished", async () => {
    const ids = await s.bring(130), c = await s.campaign();
    await tick(d);
    expect(await s.statuses(c)).toEqual({ sent: 130 });
    expect((await s.row(c)).status).toBe("sent");
    expect(got()).toEqual({ people: 130, most: 1 });
    const m = people().find((x) => x.to === "p7@acme.example")!;
    expect(m).toMatchObject({ from: `"Northwind Studio" <hello@${s.domainName}>`, replyTo: "team@northwind.example", subject: "News for P7", tenant: s.tenant, tags: { campaign: String(c), contact: String(ids[7]) } });
    expect(m.html).toContain("Hi P7"); expect(m.text).toContain("Hi P7"); expect(m.html + m.text + m.subject).not.toContain("{{");
    // a mail app's one click leads to this person, and nobody else
    const one = /^<https:\/\/links\.kanbo\.test\/e\/u\/([^>]+)>$/.exec(m.headers["List-Unsubscribe"])!;
    expect(m.headers["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
    expect(await readLinkToken((await worker()).link_key, one[1])).toEqual({ campaign: c, contact: ids[7] });
    expect(m.html).toContain(`https://links.kanbo.test/e/u/${one[1]}`);
    expect(w.warnings).toEqual([]);
  });

  it("sends one to Amazon's own test address first, and its bounce says that bounces reach us", async () => {
    await s.bring(60); const c = await s.campaign();
    await tick(d);
    expect(w.amazon.sent[0]).toMatchObject({ to: `bounce+${c}@simulator.amazonses.com`, tags: { campaign: String(c), contact: "0" } });
    expect(tests()).toHaveLength(1);
    expect((await s.row(c)).canary_back_at).toBeNull();
    await w.hear(pg);
    expect(await s.row(c)).toMatchObject({ dead: 0 });
    expect((await s.row(c)).canary_back_at).not.toBeNull();
  });

  it("the whole way round: what Amazon says of each, signed, at Kanbo's own door; the way out in the email that came; and the next campaign", async () => {
    const at = (i: number) => `p${i}@acme.example`, kinds = ["dead", "refused", "soft", "held", "complaint", "reject"] as const;
    kinds.forEach((k, i) => w.amazon.bounces.set(at(i), k));
    const ids = await s.bring(60), c = await s.campaign(); await tick(d);
    expect(await w.notices(pg)).toEqual(Array(7).fill(200));                                  // (and the test address's)
    const said = await s.rows("select s.status, s.bounce, s.error, s.bounced_at is not null as bounced, s.complained_at is not null as complained, k.state from mkt_sends s join mkt_contacts k on k.id = s.contact_id where s.campaign_id = $1 order by k.id limit 7", c);
    expect(said.map((r) => [r.status, r.bounce, r.bounced, r.complained, r.state])).toEqual([["sent", "dead", true, false, "bounced"], ["sent", "refused", true, false, "ok"], ["sent", "soft", true, false, "ok"], ["sent", "held", true, false, "bounced"], ["sent", null, false, true, "complained"], ["failed", null, false, false, "ok"], ["sent", null, false, false, "ok"]]);
    expect(JSON.stringify(said)).not.toContain("@"); expect((await s.row(c)).canary_back_at).not.toBeNull();
    // one of them presses "Unsubscribe" in the email that came: their mail app does, with nothing but what's in it
    const mail = people().find((m) => m.to === at(20))!, out = await w.fetch(mail.headers["List-Unsubscribe"].slice(1, -1), { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: mail.headers["List-Unsubscribe-Post"] });
    expect(out.status).toBe(200); await w.settle(); expect((await s.rows("select status from mkt_consents where contact_id = $1", ids[20]))[0].status).toBe("unsubscribed");
    // and next time: nobody whose address is gone, whom Amazon won't write to, or who has said no in either way
    w.amazon.sent = []; w.pass(HOUR); await s.campaign(); await tick(d); await w.notices(pg);
    const gone = new Set([0, 3, 4, 20].map(at)); expect(new Set(people().map((m) => m.to))).toEqual(new Set(Array.from({ length: 60 }, (_, i) => at(i)).filter((e) => !gone.has(e)))); expect(got().most).toBe(1);
    // nobody but Amazon can say any of this
    const [{ events_key }] = await s.rows("select events_key from mkt_worker"), { body } = await snsNotice({ to: at(30), campaign: c, contact: ids[30], kind: "complaint", detail: "" }, w.time), knock = async (key: string, b: string) => (await w.atLinks(`https://links.kanbo.test/e/sns/${key}`, { method: "POST", body: b })).status;
    expect([await knock("0".repeat(64), body), await knock(events_key, body.replace(`[\\"${ids[30]}\\"]`, `[\\"${ids[31]}\\"]`)), await knock(events_key, body)]).toEqual([403, 403, 200]);
    expect((await s.rows("select state from mkt_contacts where id = any($1::bigint[]) order by id", `{${ids[30]},${ids[31]}}`)).map((r) => r.state)).toEqual(["complained", "ok"]);
  });

  it("somebody Amazon holds back isn't blocked for good by that: it's about that address, and a new one of theirs gets the next campaign", async () => {
    // (it bounced once, and that never reached us)
    const [ada] = await s.bring([{ email: "ada@acme.example" }]), state = async (id: number) => (await s.rows("select state from mkt_contacts where id = $1", id))[0].state; w.amazon.bounces.set("ada@acme.example", "dead");
    await s.campaign(); await tick(d); w.amazon.events = []; expect(await state(ada)).toBe("ok");
    w.amazon.sent = []; w.pass(HOUR); await s.campaign(); await tick(d); await w.hear(pg); expect([people(), w.amazon.held, await state(ada)]).toEqual([[], ["ada@acme.example"], "bounced"]);
    const [next] = await s.bring([{ email: "ada.new@acme.example" }]); await s.rows("select mkt_moved($1::uuid, $2, $3)", s.ws, ada, next);
    w.pass(HOUR); await s.campaign(); await tick(d); expect([people().map((m) => m.to), await state(next)]).toEqual([["ada.new@acme.example"], "ok"]);
  });

  describe("somebody who may be written to again", () => {
    const at = ["ada@acme.example", "bo@acme.example", "cy@acme.example"], asked = () => w.amazon.calls.filter((c) => c.includes("/suppression/"));
    const them = async () => (await s.rows("select state, let_back from mkt_contacts where workspace_id = $1::uuid order by id", s.ws)).map((r) => `${r.state}${r.let_back ? ", to be let back" : ""}`);
    /** Ada's and Cy's bounced, and Bo said it's spam. Then an admin takes Ada's off the CRM's list, and Bo asks for them again on their own page. Nobody has said anything about Cy. */
    async function again() {
      const ids = await s.bring(at.map((email) => ({ email }))); at.forEach((a, i) => w.amazon.bounces.set(a, i === 1 ? "complaint" : "dead"));
      const c = await s.campaign(); await tick(d); await w.hear(pg); expect(await them()).toEqual(["bounced", "complained", "bounced"]);
      w.pass(MINUTE); await s.rows("delete from crm_unsubscribes where workspace_id = $1::uuid and email = $2", s.ws, at[0]); await s.rows("select mkt_svc_back($1, $2, null, $3::timestamptz)", c, ids[1], new Date(w.time).toISOString());
      expect(await them()).toEqual(["ok, to be let back", "ok, to be let back", "bounced"]);
      w.amazon.sent = []; w.amazon.calls = []; w.amazon.bounces.clear(); w.pass(HOUR); return ids;
    }
    it("is let back at Amazon first, once, and so they get the next campaign", async () => {
      await again(); await s.campaign(); await tick(d); await w.hear(pg);
      expect([people().map((m) => m.to), w.amazon.held, await them()]).toEqual([at.slice(0, 2), [], ["ok", "ok", "bounced"]]);
      expect(asked()).toEqual(at.slice(0, 2).map((a) => `DELETE /v2/email/suppression/addresses/${encodeURIComponent(a)}`));
      await minutes(6); expect(asked()).toHaveLength(2); expect(w.warnings).toEqual([]);
    });
    it("doesn't lose that while Amazon isn't answering, or won't have it: it's asked again each minute, and nothing else waits for it", async () => {
      await again(); await s.bring([{ email: "di@acme.example" }]);
      w.amazon.nextOther = [{ status: 403, type: "AccessDeniedException", message: "not authorized to let back ada@acme.example" }];
      await s.campaign(); await tick(d); await w.hear(pg);
      expect([people().map((m) => m.to), w.amazon.held, await them()]).toEqual([["di@acme.example"], at.slice(0, 2), ["ok, to be let back", "ok, to be let back", "bounced", "ok"]]);
      w.amazon.nextOther = ["lost", "lost", "lost"]; w.pass(MINUTE); await tick(d); expect((await them())[0]).toBe("ok, to be let back");
      expect(w.warnings).toEqual(["campaigns: Amazon wouldn't let somebody back (AccessDeniedException)", "campaigns: Amazon wouldn't let somebody back (NO_ANSWER)"]);
      w.pass(MINUTE); await tick(d); expect(await them()).toEqual(["ok", "ok", "bounced", "ok"]);
      w.amazon.sent = []; w.pass(HOUR); await s.campaign(); await tick(d); expect(people().map((m) => m.to).sort()).toEqual([...at.slice(0, 2), "di@acme.example"]);
    });
    it("one it won't hear of isn't in the others' way; and whoever says no again, or whose address is gone after all, isn't let back", async () => {
      const ids = await again(); w.amazon.nextOther = [{ status: 400, type: "BadRequestException" }]; await tick(d); expect(await them()).toEqual(["ok", "ok", "bounced"]);
      const back = (id: number) => s.rows("update mkt_contacts set let_back = true where id = $1", id), c = (await s.rows("select max(id) as id from mkt_campaigns where workspace_id = $1::uuid", s.ws))[0].id;
      const says = async (id: number, kind: string) => { await s.rows("update mkt_sends set bounced_at = null, complained_at = null, bounce = null where campaign_id = $1", c); await s.rows("select mkt_svc_event($1, $2, $3, '', $4::timestamptz)", c, id, kind, new Date(w.time).toISOString()); };
      await back(ids[0]); await says(ids[0], "dead"); await back(ids[1]); await says(ids[1], "complaint"); expect(await them()).toEqual(["bounced", "complained", "bounced"]);
    });
  });

  it("keeps under what Amazon allows in a second, and in one call", async () => {
    w.amazon.account.SendQuota.MaxSendRate = 14;
    await s.bring(140); await s.campaign();
    const from = w.time;
    await tick(d);
    expect(Math.max(...w.amazon.bulk.map((b) => b.n))).toBe(14);
    const calls = w.amazon.bulk.filter((b) => b.n > 1);
    calls.slice(1).forEach((b, i) => expect(b.at - calls[i].at).toBeGreaterThanOrEqual(1000));
    expect((w.time - from) / 1000).toBeLessThan(15);
    expect(got()).toEqual({ people: 140, most: 1 });
  });

  it("goes on in the next minute after 5,000, or when its time is up", async () => {
    w.amazon.account.SendQuota.MaxSendRate = 500;
    await s.bring(700); const c = await s.campaign();
    const first = await tick(d, { most: 150 });
    expect(first).toMatchObject({ sent: 150, more: true }); expect((await s.row(c)).status).toBe("sending");
    w.amazon.during = () => { w.pass(20_000); };                          // Amazon is slow today
    await tick(d); w.amazon.during = null;
    expect(got().people).toBeGreaterThan(350); expect(got().people).toBeLessThan(500);
    await minutes(3);
    expect(got()).toEqual({ people: 700, most: 1 }); expect((await s.row(c)).status).toBe("sent");
  });

  // ---------------------------------------------------------- nobody gets it twice
  describe("nobody gets it twice", () => {
    const REFUSED: [string, Next][] = [["too fast", { status: 429, type: "TooManyRequestsException", message: "Maximum sending rate exceeded." }], ["today's limit", { status: 429, type: "LimitExceededException", message: "Daily message quota exceeded." }], ["a key that's gone", { status: 403, type: "InvalidClientTokenId" }], ["something new", { status: 418, type: "TeapotException" }], ["sending paused", { status: 400, type: "SendingPausedException" }], ["no such set-up", { status: 404, type: "NotFoundException" }], ["too big", { status: 413 }], ["a bad request", { status: 400, type: "BadRequestException", message: "One of ada@acme.example isn't right" }]];
    const DARK: [string, Next][] = [["sent, and the answer never came", "vanish"], ["no answer, and not sent", "lost"], ["one answer too few", "short"], ["somebody's error page", "page"], ["Amazon's own fault", { status: 500, type: "InternalFailure" }], ["not there for a moment", { status: 503 }]];
    it.each([1, 2, 3, 4].flatMap((n) => [...REFUSED, ...DARK].map(([name, next]) => [name, n, next] as const)))("%s, at call %i", async (name, n, next) => {
      await s.bring(120); const c = await s.campaign();
      let calls = 0;
      w.amazon.during = () => { if (++calls === n) w.amazon.next.unshift(next); };
      for (let i = 0; i < 12; i++) { await minutes(5); await goOn(c); }
      const is = await s.statuses(c), dark = DARK.some(([x]) => x === name);
      expect(got().most).toBe(1);
      expect(is.failed ?? 0).toBe(0);
      // when we were told it wasn't taken, everybody still gets it; when nobody can tell, those in that one call are left alone
      if (dark && n > 1) { expect(is.unsure).toBeGreaterThan(0); expect(is.unsure).toBeLessThanOrEqual(50); expect(is.sent + is.unsure).toBe(120); expect(got().people).toBe(name.startsWith("no answer") || name.includes("fault") || name.includes("moment") ? is.sent : 120); }
      else { expect(is).toEqual({ sent: 120 }); expect(got().people).toBe(120); }
      expect((await s.row(c)).status).toBe("sent");
    });

    it.each(["mkt_svc_lease", "mkt_svc_claim", "mkt_svc_result"].flatMap((fn) => [1, 2, 3].flatMap((n) => (["lost", "never"] as const).map((how) => [fn, n, how] as const))))("%s, call %i: the answer is %s", async (fn, n, how) => {
      await s.bring(120); const c = await s.campaign(), bad = badDay((f, i) => (f === fn && i === n ? how : null));
      await minutes(12, { d: bad });
      expect(got()).toEqual({ people: 120, most: 1 });
      expect(await s.statuses(c)).toEqual({ sent: 120 });
    });

    it.each(["lost", "never"] as const)("the clock's own first question, answer %s: it asks again, and the minute isn't lost", async (how) => {
      await s.bring(60); await s.campaign();
      await tick(badDay((f, i) => (f === "mkt_svc_tick" && i === 1 ? how : null)));
      expect(got()).toEqual({ people: 60, most: 1 });
    });

    it("the database goes away for good after Amazon took them: nobody can tell, so nobody is tried again", async () => {
      await s.bring(120); const c = await s.campaign();
      await expect(tick(badDay((f, i) => (f === "mkt_svc_result" && i >= 2 ? "never" : null)))).rejects.toMatchObject({ code: "UNKNOWN" });
      expect(await s.statuses(c)).toEqual({ sent: 50, sending: 50, queued: 20 });
      await minutes(15);
      expect(await s.statuses(c)).toEqual({ sent: 70, unsure: 50 });
      expect(got()).toEqual({ people: 120, most: 1 });
    });

    it("two workers at once: one sends, the other goes home", async () => {
      await s.bring(200); const c = await s.campaign();
      const ran = await Promise.all([tick(d), tick(d), pump(d), sendRun(d)]);
      expect(ran.filter((r) => r.sent > 0)).toHaveLength(1);
      expect(got()).toEqual({ people: 200, most: 1 }); expect(await s.statuses(c)).toEqual({ sent: 200 });
    });

    it("a run that outlives its lease, while another takes over", async () => {
      await s.bring(300); const c = await s.campaign();
      let calls = 0, other: Promise<unknown> | null = null;
      w.amazon.during = async () => { if (++calls !== 3) return; w.pass(100_000); w.amazon.during = null; other = sendRun(d); await other; };      // Amazon takes 100 seconds over the third call; the next minute's worker comes and does all the rest
      await tick(d);
      expect(other).not.toBeNull();
      expect(got()).toEqual({ people: 300, most: 1 });
      await minutes(12);
      expect(await s.statuses(c)).toEqual({ sent: 300 });
    });
  });

  // ---------------------------------------------------------- nobody who said no
  describe("nobody who said no gets it", () => {
    it("a no after it was made ready, and a no while the batch before theirs is with Amazon", async () => {
      const ids = await s.bring(120), c = await s.campaign();
      await s.rows("select mkt_svc_prepare($1, $2::timestamptz)", c, new Date(w.time).toISOString());
      await no(c, ids[5]);
      let calls = 0;
      w.amazon.during = async () => { if (++calls === 2) await no(c, ids[60]); };        // (the test email is call 1, the first 50 are call 2)
      await minutes(2);
      expect(await s.statuses(c)).toEqual({ sent: 118, skipped: 2 });
      for (const p of ["p5@", "p60@"]) expect(people().filter((m) => m.to.startsWith(p))).toEqual([]);
    });

    it("a no while Amazon takes its time over the test email: they're looked at again before theirs goes", async () => {
      const ids = await s.bring(20), c = await s.campaign();
      let calls = 0;
      w.amazon.during = async () => { if (++calls === 1) { w.pass(4_000); await no(c, ids[3]); } };
      await minutes(1);
      expect(people().map((m) => m.to)).not.toContain("p3@acme.example");
      expect(await s.statuses(c)).toEqual({ sent: 19, skipped: 1 });
    });

    it("a no while a lost answer from the database is asked for again", async () => {
      const ids = await s.bring(20), c = await s.campaign();
      const slow = badDay((f, n) => (f === "mkt_svc_claim" && n <= 3 ? "lost" : null)), sleep = slow.sleep;
      let slept = 0;
      slow.sleep = async (ms) => { await sleep(ms); if (++slept === 3) await no(c, ids[3]); };
      await minutes(1, { d: slow });
      expect(people().map((m) => m.to)).not.toContain("p3@acme.example");
      expect(await s.statuses(c)).toEqual({ sent: 19, skipped: 1 });
    });

    it("a no while we ask whether the sending is still ours, or read the links for somebody who isn't counted: both can take a while, and both come after we looked", async () => {
      const ids = await s.bring(100), c = await s.campaign(), rpc = d.admin.rpc.bind(d.admin), from = d.admin.from.bind(d.admin), said: Promise<unknown>[] = []; let began = 0;
      await s.rows("update mkt_contacts set no_tracking = true where id = any ($1)", [ids[7], ids[8]]);
      const slow: CampaignDeps = { ...d, admin: {
        from: (t: string) => { if (t === "mkt_links") { w.pass(20_000); said.push(no(c, ids[8])); } return from(t); },
        rpc: async (fn: string, args: any) => {
          if (fn === "mkt_svc_lease") { began ||= w.time; if (w.time - began >= 30_000 && said.length === 1) { w.pass(20_000); said.push(no(c, ids[60])); } }
          const r = await rpc(fn, args); if (fn === "mkt_svc_claim" && people().length >= 48 && said.length === 1) w.pass(Math.max(0, began + 30_000 - w.time)); return r;
        } } as any };
      w.amazon.during = () => { if (people().length >= 48 && said.length === 1) w.pass(Math.max(0, began + 29_000 - w.time)); };
      await minutes(3, { d: slow }); await Promise.all(said);
      expect(said.length).toBe(2); expect(people().map((m) => m.to).filter((t) => t === "p8@acme.example" || t === "p60@acme.example")).toEqual([]);
      expect(await s.statuses(c)).toEqual({ sent: 98, skipped: 2 }); expect(got()).toEqual({ people: 98, most: 1 });
    });

    it("a hard bounce or a complaint in another campaign counts too, and so does being forgotten", async () => {
      const ids = await s.bring(20), c = await s.campaign();
      await s.rows("select mkt_svc_prepare($1, $2::timestamptz)", c, new Date(w.time).toISOString());
      await s.rows("update mkt_contacts set state = 'bounced' where id = $1", ids[1]);
      await s.rows("insert into crm_unsubscribes (workspace_id, email, reason) values ($1::uuid, 'p2@acme.example', 'unsubscribed')", s.ws);
      await s.rows("delete from mkt_contacts where id = $1", ids[3]);
      await minutes(1);
      expect(await s.statuses(c)).toEqual({ sent: 17, skipped: 3 });
      expect(got()).toEqual({ people: 17, most: 1 });
    });
  });

  // ---------------------------------------------------------- the month
  it("stops at the month's cap to the email, whatever was refused on the way, and goes on when it's raised", async () => {
    await fresh({ cap: 73 });
    await s.bring(100); const c = await s.campaign();
    for (const p of [3, 20, 61]) w.amazon.refuses.set(`p${p}@acme.example`, "INVALID_PARAMETER");      // (they never went, so they don't count)
    w.amazon.next = [["SUCCESS"], { status: 429, type: "TooManyRequestsException" }];
    await minutes(5);
    expect(got()).toEqual({ people: 73, most: 1 });
    expect(await s.row(c)).toMatchObject({ status: "paused", paused_why: "MONTHLY_CAP" });
    expect((await s.rows("select sent from mkt_usage where workspace_id = $1::uuid", s.ws))[0].sent).toBe(73);
    await s.rows("update mkt_settings set hard_cap = 1000 where workspace_id = $1::uuid", s.ws); await goOn(c);
    await minutes(3);
    expect(got()).toEqual({ people: 97, most: 1 }); expect(await s.statuses(c)).toEqual({ failed: 3, sent: 97 });
  });

  // ---------------------------------------------------------- it stops by itself
  describe("it stops by itself", () => {
    it("on bounces: with 5 in 100 dead, long before everybody has it", async () => {
      await s.bring(3000); const c = await s.campaign();
      for (let i = 0; i < 3000; i += 20) w.amazon.bounces.set(`p${i}@acme.example`, "dead");
      w.amazon.during = async () => { await w.hear(pg); };                // each bounce comes back within a second or so
      await minutes(5);
      expect(await s.row(c)).toMatchObject({ status: "paused", paused_why: "BOUNCES" });
      expect(got().people).toBeGreaterThanOrEqual(380); expect(got().people).toBeLessThanOrEqual(500);
    });
    it("whoever scheduled it hears of it, and the owners and admins: once each time it stops. And Kanbo's own, when only they can let it go on", async () => {
      const ann = (await s.rows("select email from profiles where id = $1::uuid", s.people.ann))[0].email, sue = ann.replace("ann@", "sue@"), told = () => w.emails.splice(0).map((e) => [e.to, e.subject]);
      await s.bring(1000); const c = await s.campaign({ stopAt: "2099-01-01T00:00:00Z" });     // (mkt_stop goes by the real clock, not this one)
      await s.rows("update mkt_campaigns set scheduled_by = $2::uuid, name = 'Autumn <b>offer</b>' where id = $1", c, s.people.sue);
      for (let i = 0; i < 1000; i += 20) w.amazon.bounces.set(`p${i}@acme.example`, "dead");
      w.amazon.during = async () => { await w.hear(pg); };
      await minutes(1); expect(await s.row(c)).toMatchObject({ status: "paused", paused_why: "BOUNCES" });
      const { sent, dead } = (await s.row(c)).totals, mine = w.emails.find((e) => e.to === sue)!;
      expect(mine.text).toContain(`Too many addresses don’t work. More than 2 in 100 came back. So far that’s ${dead} of ${sent}, `); expect(mine.text).toContain(`${sent} people have it already, and nobody gets it twice. Nobody else gets it until somebody lets it carry on. An owner or admin can do that on its page.`);
      expect(mine.html).toContain("Autumn &lt;b&gt;offer&lt;/b&gt;"); expect(mine.html).toContain(`https://www.kanbo.test/crm/campaigns/${c}"`); expect(JSON.stringify(w.emails)).not.toContain("acme.example");
      expect(told()).toEqual([[ann, "“Autumn <b>offer</b>” has stopped"], [sue, "“Autumn <b>offer</b>” has stopped"]]);
      await minutes(10); expect(told()).toEqual([]);
      // an owner lets it go on, and it stops again: that's for Kanbo now
      const go = await client(pg, s.people.ann).rpc("mkt_stop", { p_ws: s.ws, p_id: c, p_do: "go" }); expect(go.error).toBeNull();
      for (let i = 0; i < 1000; i++) if (i % 5 === 0) w.amazon.bounces.set(`p${i}@acme.example`, "dead");
      await minutes(1); expect(await s.row(c)).toMatchObject({ status: "paused", paused_why: "BOUNCES", let_go: 1 });
      expect(w.emails.at(-1)!.text).toContain("it won’t stop for this again"); expect(w.emails.at(-1)!.text).toContain(`The word for it: BOUNCES, campaign ${c}.`); expect(w.emails[0].text).toContain("Only Kanbo can do that, and has been told.");
      expect(told()).toEqual([[ann, "“Autumn <b>offer</b>” has stopped"], [sue, "“Autumn <b>offer</b>” has stopped"], ["admin@kanbo.test", "A campaign has stopped for the second time"]]);
      await minutes(10); expect(told()).toEqual([]);
    });
    it("nobody is emailed about one that somebody paused, or where Campaigns is off; and an email that can't go stops nothing", async () => {
      await s.bring(20); const c = await s.campaign(); await s.rows("update mkt_campaigns set status = 'paused' where id = $1", c); await tick(d); expect(w.emails).toEqual([]);
      await s.rows("update mkt_campaigns set paused_why = 'LATE' where id = $1", c); await s.rows("update mkt_settings set enabled = false where workspace_id = $1::uuid", s.ws); await tick(d); expect(w.emails).toEqual([]);
      await s.rows("update mkt_settings set enabled = true where workspace_id = $1::uuid", s.ws); w.noKanboEmail = true; const next = await s.campaign(); w.pass(MINUTE); await tick(d);
      expect(await s.statuses(next)).toEqual({ sent: 20 }); expect(w.warnings).toEqual([`campaigns: one stopped, and its people couldn't be told (${c})`]);
      w.noKanboEmail = false; await minutes(3); expect(w.emails).toEqual([]);
    });
    it("on spam reports: 5 of those whose mail service tells us, and more than 1 in 1,000", async () => {
      await s.bring(Array.from({ length: 2000 }, (_, i) => ({ email: `p${i}@outlook.com`, first: `P${i}` }))); const c = await s.campaign();
      for (let i = 0; i < 2000; i += 100) w.amazon.bounces.set(`p${i}@outlook.com`, "complaint");
      w.amazon.during = async () => { await w.hear(pg); };
      await minutes(5);
      expect(await s.row(c)).toMatchObject({ status: "paused", paused_why: "COMPLAINTS" });
      expect(got().people).toBeLessThanOrEqual(550);
    });
    it("after 1,000 people when nothing at all comes back, and says so after half an hour", async () => {
      await s.bring(1500); const c = await s.campaign();
      await minutes(35, { hear: false });
      expect(got()).toEqual({ people: 1000, most: 1 });
      expect(await s.row(c)).toMatchObject({ status: "paused", paused_why: "EVENTS_DOWN" });
      expect(w.emails.map((e) => e.subject)).toEqual(["“News” has stopped", "We can’t see what’s bouncing"]); expect(w.emails[0].text).toContain("1,000 people have it already, and nobody gets it twice. Nobody else gets it until somebody lets it carry on. Only Kanbo can do that, and has been told.");
      // (one test email a minute's run while it waited for one to come back, not one a batch)
      expect(tests().length).toBeLessThanOrEqual(3);
    });
  });

  // ---------------------------------------------------------- whose fault it was
  describe("nobody is marked as failed for what isn't about them", () => {
    const n = 50;
    const about: [string, string, string | null][] = [
      ["ACCOUNT_SUSPENDED", "sending", "ACCOUNT_SUSPENDED"], ["ACCOUNT_SENDING_PAUSED", "sending", "ACCOUNT_SENDING_PAUSED"], ["ACCOUNT_DAILY_QUOTA_EXCEEDED", "sending", "ACCOUNT_DAILY_QUOTA_EXCEEDED"], ["CONFIGURATION_SET_SENDING_PAUSED", "sending", "CONFIGURATION_SET_SENDING_PAUSED"],
      ["CONFIGURATION_SET_NOT_FOUND", "paused", null], ["MAIL_FROM_DOMAIN_NOT_VERIFIED", "paused", null], ["TEMPLATE_NOT_FOUND", "paused", null], ["INVALID_SENDING_POOL_NAME", "paused", null], ["MESSAGE_REJECTED", "paused", null], ["INVALID_PARAMETER", "paused", null], ["FAILED", "paused", null], ["TRANSIENT_FAILURE", "sending", "TRANSIENT_FAILURE"],
      ["SOMETHING_NOBODY_KNOWS", "sending", "NO_ANSWER 1"],
    ];
    it.each(about)("%s for a whole batch", async (status, campaign, waits) => {
      await s.bring(160); const c = await s.campaign();
      w.amazon.next = [["SUCCESS"], Array(n).fill("SUCCESS"), Array(n).fill(status)];
      await tick(d);
      const is = await s.statuses(c);
      expect(is.failed).toBeUndefined();
      expect(is).toEqual(status === "SOMETHING_NOBODY_KNOWS" ? { sent: 50, sending: 50, queued: 60 } : { sent: 50, queued: 110 });
      expect((await s.row(c)).status).toBe(campaign);
      expect((await worker()).wait_why).toBe(waits);
      // and when it's been put right, everybody else gets theirs
      for (let i = 0; i < 8; i++) { await goOn(c); await minutes(6); }
      expect(got().most).toBe(1);
      expect(await s.statuses(c)).toEqual(status === "SOMETHING_NOBODY_KNOWS" ? { sent: 110, unsure: 50 } : { sent: 160 });
    });

    it("half a batch went and then the account was stopped: the other half goes later", async () => {
      await s.bring(50); const c = await s.campaign();
      w.amazon.next = [["SUCCESS"], [...Array(20).fill("SUCCESS"), ...Array(30).fill("ACCOUNT_DAILY_QUOTA_EXCEEDED")]];
      await tick(d);
      expect(await s.statuses(c)).toEqual({ sent: 20, queued: 30 });
      await minutes(40);
      expect(got()).toEqual({ people: 50, most: 1 }); expect(await s.statuses(c)).toEqual({ sent: 50 });
    });

    it("the last few are refused because the email itself is: the test address is refused it too, so it stops and nobody is failed", async () => {
      await s.bring(3); const c = await s.campaign();
      w.amazon.next = [["SUCCESS"], Array(3).fill("MESSAGE_REJECTED"), ["MESSAGE_REJECTED"]];
      await tick(d);
      expect(await s.statuses(c)).toEqual({ queued: 3 });
      expect(await s.row(c)).toMatchObject({ status: "paused", paused_why: "MESSAGE_REJECTED" });
    });

    it("an email that Amazon won't take at all is stopped by the test address, before anybody is tried", async () => {
      await s.bring(50); const c = await s.campaign();
      w.amazon.next = [{ status: 400, type: "MessageRejected", message: "Email contains a link we don't like." }];
      await tick(d);
      expect(got().people).toBe(0); expect(await s.statuses(c)).toEqual({ queued: 50 });
      expect(await s.row(c)).toMatchObject({ status: "paused", paused_why: "MESSAGE_REJECTED" });
    });

    it("one bad address in a call: that person failed, with why, and nobody else", async () => {
      await s.bring(120); const c = await s.campaign();
      w.amazon.refuses.set("p9@acme.example", "INVALID_PARAMETER"); w.amazon.poison.add("p70@acme.example"); w.amazon.poison.add("p71@acme.example");       // (70 and 71 make Amazon refuse the whole call they're in: that's looked at three times, five minutes apart)
      await minutes(1);
      expect(await s.statuses(c)).toEqual({ failed: 1, queued: 2, sent: 117 });
      await minutes(15);
      expect(await s.statuses(c)).toEqual({ failed: 3, sent: 117 });
      expect(got()).toEqual({ people: 117, most: 1 });
      const failed = await s.rows("select k.email, s.error from mkt_sends s join mkt_contacts k on k.id = s.contact_id where s.campaign_id = $1 and s.status = 'failed' order by k.id", c);
      expect(failed.map((f) => f.email)).toEqual(["p9@acme.example", "p70@acme.example", "p71@acme.example"]);
      expect(failed.map((f) => f.error)).toEqual(["INVALID_PARAMETER: Not sent to an address", "BAD_REQUEST: Invalid address <an address>", "BAD_REQUEST: Invalid address <an address>"]);
    });

    it("a passing fault is tried three times, five minutes apart", async () => {
      await s.bring(30); const c = await s.campaign();
      w.amazon.refuses.set("p4@acme.example", "TRANSIENT_FAILURE");
      await minutes(4);
      expect(await s.statuses(c)).toEqual({ queued: 1, sent: 29 });
      await minutes(20);
      expect(await s.statuses(c)).toEqual({ failed: 1, sent: 29 });
      expect(w.amazon.bulk.filter((b) => b.n === 1).length).toBeLessThanOrEqual(6);
      expect((await s.row(c)).status).toBe("sent");
    });

    it("a workspace that Amazon has stopped doesn't stop the others", async () => {
      const t = await studio(pg, w); await s.bring(60); await t.bring(60);
      const mine = await s.campaign(), theirs = await t.campaign();
      w.amazon.tenants.get(s.tenant)!.status = "DISABLED";
      await minutes(3);
      expect(await s.row(mine)).toMatchObject({ status: "paused", paused_why: "TENANT_PAUSED" }); expect(await s.statuses(mine)).toEqual({ queued: 60 });
      expect(await t.statuses(theirs)).toEqual({ sent: 60 });
      expect(w.emails.map((e) => e.subject)).toEqual(["Amazon has stopped one workspace’s campaigns", "“News” has stopped"]); expect(w.emails[1].text).toContain("Nobody has it yet, and nobody gets it until somebody lets it carry on. Only Kanbo can do that."); expect(w.emails[0].text).toContain("let the campaign go on from Kanbo’s admin page, under Campaigns");
    });
  });

  // ---------------------------------------------------------- waiting for Amazon
  it("while Amazon doesn't answer, one batch is at risk and no more, and it's asked less and less often", async () => {
    await s.bring(500); const c = await s.campaign();
    let away = false;
    w.amazon.during = () => { if (away) w.amazon.next = ["lost"]; };
    await tick(d, { most: 100 }); await w.hear(pg); away = true;
    const calls = w.amazon.bulk.length;
    await minutes(60);
    expect(await s.statuses(c)).toEqual({ sent: 100, unsure: 50, queued: 350 });
    expect(w.amazon.bulk.length - calls).toBeLessThanOrEqual(9);
    expect(w.emails).toHaveLength(1); expect(w.emails[0]).toMatchObject({ to: "admin@kanbo.test", subject: "Amazon isn’t answering" });
    away = false;
    await minutes(20);
    expect(await s.statuses(c)).toEqual({ sent: 450, unsure: 50 }); expect(got().most).toBe(1);
    expect((await worker()).wait_why).toBeNull();
  });

  it("while the account is stopped nobody is sent to, Kanbo's admins hear of it once, and it goes on by itself", async () => {
    await s.bring(80); const c = await s.campaign();
    w.amazon.account.EnforcementStatus = "SHUTDOWN";
    await minutes(100);
    expect(w.amazon.bulk).toEqual([]); expect(await s.statuses(c)).toEqual({ queued: 80 });
    expect(w.emails.map((e) => e.subject)).toEqual(["Amazon has stopped Kanbo’s campaigns"]);
    expect(JSON.stringify(w.emails)).not.toMatch(/acme\.example|AKID/); expect(w.emails[0].text).toContain("they go on from where they stopped."); expect(w.emails[0].html).toContain("/admin#campaigns\"");
    w.amazon.account.EnforcementStatus = "HEALTHY";
    await minutes(31);
    expect(got()).toEqual({ people: 80, most: 1 }); expect((await s.row(c)).status).toBe("sent");
  });

  it("sends nothing from Amazon's sandbox, and nothing without a key", async () => {
    await s.bring(5); const c = await s.campaign();
    await tick(w.campaigns(pg, { ses: null }));
    expect(w.amazon.calls).toEqual([]);
    w.amazon.account.ProductionAccessEnabled = false;
    await minutes(3);
    expect(w.amazon.bulk).toEqual([]); expect(await s.statuses(c)).toEqual({ queued: 5 });
    expect(w.emails.map((e) => e.subject)).toEqual(["Amazon hasn’t approved Kanbo yet"]);
  });

  it("slows down when it's told to, and stops for a minute when that isn't enough", async () => {
    await s.bring(200); await s.campaign();
    const fast: Next = { status: 429, type: "TooManyRequestsException", message: "Maximum sending rate exceeded." };
    w.amazon.next = [["SUCCESS"], fast, fast, fast, fast];
    const from = w.time;
    await tick(d);
    expect((await worker()).wait_why).toBe("ACCOUNT_THROTTLED"); expect(w.time - from).toBeGreaterThanOrEqual(14_000);
    await minutes(3);
    expect(got()).toEqual({ people: 200, most: 1 }); expect(w.emails).toEqual([]);
  });

  it("stops a little before the day's limit at Amazon, and goes on as it comes free", async () => {
    w.amazon.account.SendQuota = { Max24HourSend: 1000, MaxSendRate: 50, SentLast24Hours: 940 };
    await s.bring(100); const c = await s.campaign();
    await minutes(1);
    expect(got().people).toBeLessThanOrEqual(60); expect(got().people).toBeGreaterThanOrEqual(58);
    w.amazon.account.SendQuota.SentLast24Hours = 200;
    await minutes(33);
    expect(await s.statuses(c)).toEqual({ sent: 100 }); expect(got().most).toBe(1);
  });

  it("doesn't send to people it looked at too long ago, however slow the database is", async () => {
    await s.bring(100); const c = await s.campaign(), rpc = d.admin.rpc.bind(d.admin);
    const slow: CampaignDeps = { ...d, admin: { from: d.admin.from.bind(d.admin), rpc: async (fn: string, args: any) => { const r = await rpc(fn, args); if (fn === "mkt_svc_claim") w.pass(5_000); return r; } } as any };
    await tick(slow);
    expect(got().people).toBe(0); expect(await s.statuses(c)).toEqual({ queued: 100 });
    expect(w.warnings).toEqual(["campaigns: too slow to send safely (5000 ms)"]);
    await minutes(1);
    expect(got()).toEqual({ people: 100, most: 1 });
  });

  // ---------------------------------------------------------- what's in it
  it("whatever is in somebody's details, their email is whole and nobody else's changes", async () => {
    const odd = [
      { email: "ada@acme.example", first: `"Ada" <b>O'Brien</b>`, attrs: { city: "{{h0}}{{k}}" } }, { email: "bo@acme.example", first: "{{first_name}}", attrs: { city: "</a><script>alert(1)</script>" } },
      { email: "cy@acme.example", first: "Zoë 😀 \\ \" \n Bcc: eve@evil.example", attrs: { city: "$& $1 {{{" } }, { email: "di@acme.example", first: "", attrs: { city: null } }, { email: "ed@acme.example", first: "Ed", attrs: { city: "Leeds" } },
    ];
    const { frozen, links } = freezeEmail({
      content: { subject: "{{first_name|there}}, news from {{city|your town}}", preview: "For {{first_name|you}}", design: { v: 1, blocks: [{ id: "a", type: "text", html: "<p>Hello {{first_name|there}} of {{city|your town}}</p>" }, { id: "b", type: "button", label: "Book, {{first_name|friend}}", url: "https://northwind.example/book?a=1&b=2" }] }, html: null },
      look: { name: "Northwind Studio", logoUrl: null, theme: DEFAULT_THEME, company: "Northwind Studio Ltd", companyNo: "01234567", registeredOffice: "1 Mill Lane, Leeds", postalAddress: "1 Mill Lane, Leeds", privacyUrl: null }, fields: [{ key: "city", label: "City", type: "text" }],
      from: fromHeader("Zoë’s Studio", `hello@${s.domainName}`), replyTo: "team@northwind.example", linkHost: "links.kanbo.test", opens: true, utm: null,
    });
    await s.bring(odd); const c = await s.campaign({ frozen, links });
    await minutes(1);
    expect(w.amazon.unrendered).toEqual([]); expect(await s.statuses(c)).toEqual({ sent: 5 });
    const of = (who: string) => people().find((m) => m.to === who)!;
    for (const m of people()) {
      expect(m.subject).not.toMatch(/[\r\n]/); expect(m.html).not.toMatch(/<script|<b>O/i);
      expect(m.html).toContain("Northwind Studio Ltd"); expect(m.html).toMatch(/\/e\/c\/[a-z0-9]+-[a-z0-9]+-[\w-]{24}\/1"/); expect(m.html).toContain("/e/u/");
      // nobody's token is in anybody else's
      const mine = /\/e\/u\/([\w-]+)/.exec(m.html)![1];
      for (const x of people()) if (x !== m) expect(x.html + x.text).not.toContain(mine);
    }
    expect(of("ed@acme.example").subject).toBe("Ed, news from Leeds"); expect(of("di@acme.example").subject).toBe("there, news from your town");
    expect(of("ada@acme.example").html).toContain("&lt;b&gt;O&#39;Brien");
    // what somebody calls themselves is words, never a field that's filled in
    expect(of("bo@acme.example").text).not.toContain("Hello bo"); expect(of("ada@acme.example").html).not.toContain(`of ${/\/e\/u\/([\w-]+)/.exec(of("ada@acme.example").html)![1]}`);
  });

  it("doesn't count somebody who asked not to be: no picture, and links straight to their pages", async () => {
    await s.bring([{ email: "ada@acme.example", first: "Ada", no_tracking: true }, { email: "bo@acme.example", first: "Bo" }]);
    const c = await s.campaign({ frozen: { html: `<p>Hi {{h0}}</p><a href="https://links.kanbo.test/e/c/{{k}}/1">Book</a><a href="https://links.kanbo.test/e/c/{{k}}/2">Map</a><a href="https://links.kanbo.test/e/u/{{k}}">Unsubscribe</a><img src="https://links.kanbo.test/e/o/{{k}}.gif" width="1">`, text: "Book: https://links.kanbo.test/e/c/{{k}}/1\nhttps://links.kanbo.test/e/u/{{k}}" }, links: ["https://northwind.example/book?a=1&b=2", "https://northwind.example/map"] });
    await minutes(1);
    const [ada, bo] = ["ada@acme.example", "bo@acme.example"].map((x) => people().find((m) => m.to === x)!);
    expect(ada.html).not.toMatch(/\/e\/[co]\//); expect(ada.html).toContain('href="https://northwind.example/book?a=1&amp;b=2"'); expect(ada.text).toContain("Book: https://northwind.example/book?a=1&b=2");
    expect(ada.html).toContain("/e/u/"); expect(ada.headers["List-Unsubscribe"]).toContain("/e/u/");
    expect(bo.html).toMatch(/\/e\/c\/.+\/1/); expect(bo.html).toContain("/e/o/");
    expect(await s.statuses(c)).toEqual({ sent: 2 });
  });

  it("stops, and fails nobody, when an email has something in it that no person's details fill", async () => {
    await s.bring(40); const c = await s.campaign({ frozen: { html: "<p>Hi {{h0}} {{h9}}</p>" } });
    await minutes(1);
    expect(w.amazon.sent).toEqual([]); expect(w.amazon.unrendered).toEqual([]);
    expect(await s.row(c)).toMatchObject({ status: "paused", paused_why: "RENDER" }); expect(await s.statuses(c)).toEqual({ queued: 40 });
    expect(w.emails.map((e) => [e.subject, /let the campaign go on/.test(e.text), /they go on/.test(e.text)])).toEqual([["A campaign’s emails couldn’t be put together", true, false], ["“News” has stopped", false, false]]);
  });

  it("one that's too big for a call goes in smaller ones", async () => {
    await s.bring(50); const c = await s.campaign({ frozen: { slots: Array.from({ length: 60 }, () => "{{note|-}}"), html: `<p>{{h0}}</p>${Array.from({ length: 60 }, (_, i) => `{{h${i}}}`).join(" ")}`, subject: "Hi", text: Array.from({ length: 60 }, (_, i) => `{{t${i}}}`).join(" ") } });
    await s.rows("update mkt_contacts set attrs = jsonb_build_object('note', repeat('long words ', 45)) where workspace_id = $1::uuid", s.ws);
    await minutes(2);
    expect(w.amazon.bulk.filter((b) => b.n > 1).length).toBeGreaterThan(2); expect(Math.max(...w.amazon.bulk.map((b) => b.bytes))).toBeLessThanOrEqual(950_000);
    expect(await s.statuses(c)).toEqual({ sent: 50 }); expect(got()).toEqual({ people: 50, most: 1 });
  });

  // ---------------------------------------------------------- the clock
  it("somebody watching moves it along, but never makes the clock look alive", async () => {
    await s.bring(60); const c = await s.campaign();
    await pump(d);
    expect(got()).toEqual({ people: 60, most: 1 }); expect(await s.statuses(c)).toEqual({ sent: 60 });
    expect((await worker()).ticked_at).toBeNull();
    await tick(d);
    expect((await worker()).ticked_at).not.toBeNull(); expect((await s.row(c)).status).toBe("sent");
  });

  it("one that can't be made ready doesn't hold up the others", async () => {
    await s.bring(10);
    const [a] = await s.rows("insert into mkt_audiences (workspace_id, name, kind) values ($1::uuid, 'Leeds', 'list') returning id", s.ws);
    const gone = await s.campaign({ audience: { include: [{ audience: a.id }], exclude: [] } }), late = await s.campaign({ sendAt: new Date(w.time - 3 * HOUR).toISOString() }), fine = await s.campaign();
    await s.rows("delete from mkt_audiences where id = $1", a.id);
    await minutes(2);
    expect(await s.row(gone)).toMatchObject({ status: "paused", paused_why: "AUDIENCE" }); expect(await s.row(late)).toMatchObject({ status: "paused", paused_why: "LATE" });
    expect(await s.statuses(fine)).toEqual({ sent: 10 }); expect(got()).toEqual({ people: 10, most: 1 });
  });

  describe("its domain", () => {
    const state = async () => (await s.rows("select state from mkt_domains where id = $1", s.domain))[0].state, ago = (hours: number) => s.rows("update mkt_domains set checked_at = $2::timestamptz where id = $1", s.domain, new Date(w.time - hours * HOUR).toISOString());
    beforeEach(() => s.rows("update mkt_domains set checked_at = '2040-01-01' where id <> $1", s.domain));
    it("is looked at before a campaign starts, when that wasn't done this hour; and if it has stopped working, it waits, and goes when it's put right", async () => {
      await s.bring(5); const c = await s.campaign(); w.amazon.unpublish(s.domainName); await ago(2);
      await tick(d); expect([await state(), people()]).toEqual(["broken", []]);
      w.pass(MINUTE); await tick(d); expect([people(), (await s.row(c)).status, await s.statuses(c)]).toEqual([[], "sending", { queued: 5 }]);
      w.amazon.publish(s.domainName); w.pass(64 * MINUTE); await tick(d); expect(await state()).toBe("ready");                       // (10:05 and an hour)
      w.pass(MINUTE); await tick(d); expect(got()).toEqual({ people: 5, most: 1 });
    });
    it("isn't asked about again within the hour, and never holds a campaign up when nobody answers", async () => {
      await s.bring(5); await s.campaign(); w.pass(MINUTE); await tick(d); expect(w.amazon.calls.filter((x) => x.includes("/identities/"))).toEqual([]); expect(people()).toHaveLength(5);
      await fresh(); await s.rows("update mkt_domains set checked_at = '2040-01-01' where id <> $1", s.domain); await s.bring(5); await s.campaign(); await ago(2); w.pass(MINUTE); w.amazon.nextOther = Array(3).fill("lost");
      await tick(d); expect(people()).toHaveLength(5); expect(await state()).toBe("ready");
    });
    it("is looked at once a day, each fifth minute; and that going wrong doesn't touch the sending", async () => {
      await ago(25); w.amazon.unpublish(s.domainName);
      for (let i = 1; i < 5; i++) { w.pass(MINUTE); await tick(d); } expect(await state()).toBe("ready");
      w.pass(MINUTE); await tick(d); expect(await state()).toBe("broken");
      await fresh(); await s.bring(5); const c = await s.campaign(), from = d.admin.from.bind(d.admin);
      const dd = { ...d, admin: { rpc: d.admin.rpc.bind(d.admin), from: (t: string) => { if (t !== "mkt_domains") return from(t); throw new TypeError("connection reset by ada@acme.example"); } } as any };
      expect(await tick(dd)).toMatchObject({ prepared: 1, sent: 5 }); expect((await s.row(c)).status).toBe("sent"); expect(w.warnings.length).toBeGreaterThan(0);
    });
  });

  it("what Amazon says of the account is kept for a minute, and of our set-up for an hour; that something's missing there, for a minute; and nothing of ours beside it is lost", async () => {
    const asked = { account: 0, setup: 0 }, post = { account: async () => { asked.account++; return { ok: true, data: { rate: 50 } }; }, setup: async () => { asked.setup++; return { ok: true, data: { there: true, events: asked.setup > 1 } }; } } as unknown as Mailer;
    const look = async () => { const x = await worker(); await accountNow(d, post, x); await setupNow(d, post, x); return [asked.account, asked.setup]; };
    await pg.query("update mkt_worker set amazon = '{\"told\": \"SANDBOX\"}'");
    expect(await look()).toEqual([1, 1]); expect(await look()).toEqual([1, 1]);
    w.pass(MINUTE + 1); expect(await look()).toEqual([2, 2]); w.pass(MINUTE + 1); expect(await look()).toEqual([3, 2]); w.pass(HOUR); expect(await look()).toEqual([4, 3]);
    expect((await worker()).amazon).toMatchObject({ told: "SANDBOX", account: { rate: 50 }, set: { there: true, events: true } });
    // two at once, each with what they read before the other wrote
    const [one, two] = [await worker(), await worker()]; one.amazon = two.amazon = { told: "SANDBOX" };
    await accountNow(d, post, one); await setupNow(d, post, two); expect((await worker()).amazon).toMatchObject({ account: { rate: 50 }, set: { there: true } });
    // somebody put the server's clock back
    w.pass(-3 * HOUR); expect(await look()).toEqual([6, 5]);
  });

  // ---------------------------------------------------------- everything at once
  /** Everything goes wrong at once, by dice: Amazon, the database, the clock, two workers, people saying no. */
  async function storm(seed: number) {
    let x = seed * 2_654_435_761 >>> 0;
    const dice = () => { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 4_294_967_296; }, one = <T>(list: T[]): T => list[Math.floor(dice() * list.length)];
    const ids = await s.bring(Array.from({ length: 170 }, (_, i) => ({ email: `q${i}@acme.example`, first: `Q${i}`, no_tracking: i % 9 === 0 }))), c = await s.campaign(), older = await s.campaign(), bad = new Set(["q11@acme.example", "q50@acme.example", "q51@acme.example"]), said = new Map<string, number>();
    await s.rows("update mkt_campaigns set status = 'sent' where id = $1", older);       // (they say no with the link in an older email: this one may not have reached them)
    w.amazon.refuses.set("q11@acme.example", "INVALID_PARAMETER"); w.amazon.poison.add("q50@acme.example").add("q51@acme.example");
    const nexts: Next[] = ["vanish", "lost", "short", "page", { status: 500 }, { status: 503 }, { status: 429, type: "TooManyRequestsException" }, { status: 403, type: "AccessDeniedException" }, { status: 400, type: "BadRequestException" }, { status: 404, type: "NotFoundException" }];
    const statuses = ["ACCOUNT_THROTTLED", "ACCOUNT_DAILY_QUOTA_EXCEEDED", "ACCOUNT_SENDING_PAUSED", "MESSAGE_REJECTED", "TRANSIENT_FAILURE", "MAIL_FROM_DOMAIN_NOT_VERIFIED", "NOT_A_STATUS"];
    let calm = false, deep = 0;
    const db = badDay((fn) => (calm || !fn.startsWith("mkt_svc") || dice() > 0.06 ? null : one(["lost", "never"])));
    w.amazon.during = async () => {
      if (dice() < 0.4) { const i = Math.floor(dice() * ids.length); if (!said.has(`q${i}@acme.example`)) { await no(older, ids[i]); said.set(`q${i}@acme.example`, w.time); } }
      if (calm) return;
      if (dice() < 0.15) w.pass(100_000 * dice() * 1.5);
      if (dice() < 0.2 && deep < 2) { deep++; await sendRun(db).catch(() => {}); deep--; }
      if (dice() < 0.3) w.amazon.next.unshift(dice() < 0.5 ? one(nexts) : Array.from({ length: 50 }, () => (dice() < 0.5 ? "SUCCESS" : one(statuses))));
    };
    for (let i = 0; i < 90; i++) {
      calm = i >= 50;
      await Promise.all([tick(db, { most: 60 }).catch(() => {}), pump(db, { most: 60 }).catch(() => {})]);
      await w.hear(pg); w.pass(MINUTE * (1 + Math.floor(dice() * 3)));
      await goOn(c);
    }
    await minutes(10); await goOn(c); await minutes(10);
    // nobody twice; nobody later than the few seconds promised after they'd said no; nobody failed but those whose address is wrong, or who were refused three times
    expect(got().most, `seed ${seed}`).toBeLessThanOrEqual(1);
    for (const m of people()) { const at = said.get(m.to); if (at !== undefined) expect(m.at - at, `seed ${seed}: ${m.to}`).toBeLessThan(3_000 + 1); expect(bad.has(m.to)).toBe(false); }
    const is = await s.statuses(c), failed = await s.rows("select k.email, s.error, s.tries from mkt_sends s join mkt_contacts k on k.id = s.contact_id where s.campaign_id = $1 and s.status = 'failed'", c);
    expect(is.queued ?? 0, `seed ${seed}: ${JSON.stringify(is)} ${(await s.row(c)).paused_why}`).toBe(0); expect(is.sending ?? 0).toBe(0);
    for (const f of failed) expect(bad.has(f.email) || f.tries >= 3, `seed ${seed}: ${f.email} ${f.error}`).toBe(true);
    // everybody we say got it, got it; whoever we aren't sure of, we say so
    const inbox = new Set(people().map((m) => m.to)), sent = (await s.rows("select k.email from mkt_sends s join mkt_contacts k on k.id = s.contact_id where s.campaign_id = $1 and s.status = 'sent'", c)).map((r) => r.email);
    for (const e of sent) expect(inbox.has(e), `seed ${seed}: ${e}`).toBe(true);
    // and the month's count is to the email
    expect((await s.rows("select sent from mkt_usage where workspace_id = $1::uuid", s.ws)).reduce((a, r) => a + r.sent, 0)).toBe((is.sent ?? 0) + (is.unsure ?? 0));
    return { ...is, people: inbox.size, saidNo: said.size };
  }
  it.each(Array.from({ length: Number(process.env.STORMS ?? 6) }, (_, i) => i + 1 + Number(process.env.STORM_FROM ?? 0)))("a storm: everything goes wrong at once (%i)", async (seed) => {
    const out = await storm(seed);
    if (process.env.STORMS) console.log(seed, JSON.stringify(out));
    expect(out.people).toBeGreaterThan(20);
  }, 60_000);
});
