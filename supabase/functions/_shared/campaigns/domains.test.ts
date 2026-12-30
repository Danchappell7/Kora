// @vitest-environment node
import { beforeAll, describe, expect, it } from "vitest";
import type { Pg } from "../../../tests/pglite/harness.ts";
import type { CampaignDeps, DnsType } from "./deps.ts";
import { addDomain, checkDomain, cleanDomain, dnsOver, lookFirst, lookRound, removeDomain } from "./domains.ts";
import { prepare, sendRun } from "./send.ts";
import { campaignsDatabase, CampaignsWorld, hasPglite, studio, type Studio } from "./testkit.ts";
import type { SendingDomain } from "./types.ts";

const HOUR = 3_600_000, DAY = 24 * HOUR, RECORDS = 6;
const states = (x: SendingDomain): string => x.records.map((r) => r.state).join(" ");
const failed = async (p: Promise<unknown>): Promise<{ code: string; message: string }> => { try { await p; } catch (e) { return e as { code: string; message: string }; } throw new Error("it worked"); };

describe("asking the world's DNS", () => {
  const ask = (answers: Record<string, unknown>, name = "a.example", type: DnsType = "CNAME") => {
    const asked: string[] = [];
    const dns = dnsOver((async (url: string) => { const u = new URL(url); asked.push(u.hostname); const a = answers[u.hostname]; if (a === undefined) throw new TypeError("connection reset"); return new Response(typeof a === "string" ? a : JSON.stringify(a)); }) as unknown as typeof fetch);
    return dns(name, type).then((got) => ({ got, asked }));
  };
  const CF = "cloudflare-dns.com", G = "dns.google", none = { Status: 0 }, answer = (type: number, ...data: string[]) => ({ Status: 0, Answer: data.map((x) => ({ name: "a.example.", type, TTL: 300, data: x })) });
  it("takes what the first one says when there's something", async () => {
    expect(await ask({ [CF]: answer(5, "T1.DKIM.example.") })).toEqual({ got: ["t1.dkim.example"], asked: [CF] });
    expect((await ask({ [CF]: answer(15, "10 Feedback-SMTP.example.", "20 other.example.") }, "a.example", "MX")).got).toEqual(["10 feedback-smtp.example", "20 other.example"]);
    expect((await ask({ [CF]: answer(16, "\"v=spf1 include:Some \" \"~all\"", "\"say \\\"hi\\\"\"", "bare words") }, "a.example", "TXT")).got).toEqual(["v=spf1 include:Some ~all", "say \"hi\"", "bare words"]);
    expect((await ask({ [CF]: { Status: 0, Answer: [{ type: 1, data: "10.0.0.1" }] }, [G]: none })).got).toEqual([]);        // (an address isn't a CNAME)
  });
  it("only says there's nothing when both do", async () => {
    expect(await ask({ [CF]: none, [G]: { Status: 3 } })).toEqual({ got: [], asked: [CF, G] });
    expect((await ask({ [CF]: none, [G]: answer(5, "t1.example.") })).got).toEqual(["t1.example"]);
    expect((await ask({ [G]: answer(5, "t1.example.") })).got).toEqual(["t1.example"]);
    for (const [cf, g] of [[none, undefined], [undefined, none], [none, "<html>no</html>"], [{ Status: 2 }, none], [undefined, undefined]]) expect((await ask({ ...(cf ? { [CF]: cf } : {}), ...(g ? { [G]: g } : {}) })).got).toBeNull();
  });
});

describe("what somebody types", () => {
  it.each([["news.northwind.example"], [" News.Northwind.Example "], ["https://www.news.northwind.example/about?x=1"], ["hello@news.northwind.example"], ["news.northwind.example."], ["http://news.northwind.example:8080"]])("%s", (t) => expect(cleanDomain(t)).toBe("news.northwind.example"));
  it.each([[""], [null], [{}], ["northwind"], ["north wind.example"], ["-a.example"], ["a..example"], ["127.0.0.1"], ["co.uk"], ["org.uk"], ["com.au"], [`${"a".repeat(64)}.example`], [`${"abcdefghi.".repeat(20)}example`], ["a.example'--"], ["näws.example"]])("not %s", (t) => expect(() => cleanDomain(t)).toThrow(/isn’t a domain/));
  it("nor somewhere anybody can have an address", () => { for (const t of ["gmail.com", "someone@Outlook.com", "btinternet.com", "eu-west-2.amazonses.com"]) expect(() => cleanDomain(t)).toThrow(/Nobody can send newsletters from/); });
});

describe.skipIf(!hasPglite)("a brand's domain", () => {
  let pg: Pg;
  beforeAll(async () => { pg = await campaignsDatabase(); }, 120_000);
  let names = 0;
  /** A world, a workspace whose own domain is ready, and a name nobody has used. */
  async function start(at?: string) {
    const w = new CampaignsWorld(at), s = await studio(pg, w), d = w.campaigns(pg), name = `mail${++names}.acme.example`;
    const row = async (id: number) => (await s.rows("select * from mkt_domains where id = $1", id))[0];
    const tenant = async () => (await s.rows("select tenant from mkt_settings where workspace_id = $1::uuid", s.ws))[0].tenant as string;
    /** set up at Amazon the whole way, and nowhere twice */
    const whole = async (domain: string) => { const i = w.amazon.identities.get(domain)!, t = w.amazon.tenants.get(await tenant())!; return [i.mailFrom, i.forwarding, [...t.resources].filter((r) => r.endsWith(`identity/${domain}`) || r.endsWith("/kanbo-campaigns")).length]; };
    return { w, a: w.amazon, s, d, name, row, tenant, whole, ann: s.people.ann, add: (x = name, dd = d) => addDomain(dd, s.ws, s.people.ann, x), check: (id: number, dd = d) => checkDomain(dd, s.ws, id) };
  }
  type Started = Awaited<ReturnType<typeof start>>;
  /** the round is everybody's: the other tests' domains aren't due */
  const only = (...ids: number[]) => pg.query("update mkt_domains set checked_at = '2040-01-01' where id <> all($1::int[])", [`{${ids.join()}}`]);
  async function ready(t: Started): Promise<number> { const { id } = await t.add(); await t.w.settle(); t.a.publish(t.name); expect((await t.check(id)).state).toBe("ready"); return id; }

  it("from its name to its first email", async () => {
    const t = await start(), made = await t.add(` https://${t.name.toUpperCase()}/`);
    expect([made.domain, made.state, !!made.checkedAt]).toEqual([t.name, "waiting", true]);
    expect(made.records.map((r) => [r.type, r.name, r.what, r.state, !!r.optional])).toEqual([
      ...[1, 2, 3].map((i) => ["CNAME", `t${i}${t.name.replaceAll(".", "")}._domainkey.${t.name}`, "signature", "missing", false]),
      ["MX", `bounce.${t.name}`, "bounces", "missing", false], ["TXT", `bounce.${t.name}`, "bounces", "missing", false], ["TXT", `_dmarc.${t.name}`, "policy", "missing", true]]);
    await t.w.settle();                                                               // the rest is done after the answer
    expect(await t.whole(t.name)).toEqual([`bounce.${t.name}`, false, 2]);
    expect((await t.check(made.id)).state).toBe("waiting");
    t.a.publish(t.name); t.a.dns.set(`TXT _dmarc.${t.name}`, ["v=DMARC1;p=none"]);
    const now = await t.check(made.id);
    expect([now.state, states(now)]).toEqual(["ready", Array(RECORDS).fill("found").join(" ")]);
    expect((await t.s.rows("select what, detail, by from mkt_log where workspace_id = $1::uuid", t.s.ws))).toEqual([{ what: "added a domain", detail: { domain: t.name }, by: t.ann }]);
    // a brand of this workspace is sent from it
    await t.s.rows("update mkt_brands set domain_id = $1, from_email = $2 where id = $3", made.id, `hello@${t.name}`, t.s.brand);
    await t.s.bring(3); await prepare(t.d, [await t.s.campaign({ frozen: { from: `hello@${t.name}` } })]); await sendRun(t.d);
    expect(t.a.sent.filter((m) => m.to.endsWith("@acme.example")).map((m) => m.from)).toEqual(Array(3).fill(`hello@${t.name}`));
    expect(t.w.warnings).toEqual([]);
  });

  it("isn't ready while bounces have nowhere to go, though Amazon would take its email", async () => {
    const t = await start(), { id } = await t.add(); await t.w.settle(); t.a.publish(t.name); const mx = `MX bounce.${t.name}`, kept = t.a.dns.get(mx)!; t.a.dns.delete(mx);
    expect(await t.check(id)).toMatchObject({ state: "waiting", records: [{ state: "found" }, { state: "found" }, { state: "found" }, { type: "MX", state: "missing" }, { state: "found" }, {}] });
    t.a.dns.set(mx, kept); expect((await t.check(id)).state).toBe("ready");
  });
  it("belongs to its workspace at Amazon before the first email, whatever went missing on the way", async () => {
    const t = await start(), { id } = await t.add(); await t.w.settle(); expect((await t.whole(t.name))[2]).toBe(2);
    t.a.tenants.get(await t.tenant())!.resources.clear(); t.a.publish(t.name);
    expect((await t.check(id)).state).toBe("ready"); expect((await t.whole(t.name))[2]).toBe(2);
  });
  it("nobody else's: at Amazon and not by us, another workspace's, or a part of theirs", async () => {
    const t = await start(), other = await start();
    t.a.ready("old.acme.example", "ws-ffffffffffff");
    expect(await failed(t.add("old.acme.example"))).toMatchObject({ code: "CRM_INVALID", message: expect.stringMatching(/already set up with Kanbo somewhere else/) });
    expect((await t.s.rows("select 1 from mkt_domains where domain = 'old.acme.example'")).length).toBe(0);
    const theirs = other.s.domainName, calls = t.a.calls.length;                      // news<n>.northwind.example
    for (const x of [theirs, `eu.${theirs}`, "northwind.example"]) expect(await failed(t.add(x))).toMatchObject({ code: "CRM_INVALID", message: expect.stringMatching(/somewhere else/) });
    expect(t.a.calls.length).toBe(calls);
    // one that only ends the same way is somebody else's altogether; and their own may hold as many parts as they like
    await t.add(`x${theirs}`); await t.w.settle(); await t.add(`eu.${t.s.domainName}`); await t.w.settle();
    expect(await failed(t.add(`eu.${t.s.domainName}`))).toMatchObject({ code: "CRM_UNIQUE", message: `eu.${t.s.domainName} is here already.` });
    for (const f of [checkDomain(t.d, t.s.ws, other.s.domain), removeDomain(t.d, t.s.ws, t.ann, other.s.domain), checkDomain(t.d, t.s.ws, 99_999)]) expect(await failed(f)).toMatchObject({ code: "CRM_NOT_FOUND" });
    expect((await other.row(other.s.domain)).state).toBe("ready");
  });
  it("a closed workspace's: not while it's still there, and then anybody's", async () => {
    const t = await start(), was = await start(), theirs = was.s.domainName;
    const close = async (x: typeof was) => { await x.s.rows("delete from mkt_brands where id = $1", x.s.brand); await x.s.rows("update mkt_domains set workspace_id = null where id = $1", x.s.domain); };
    await close(was); t.a.ready(theirs, "ws-ffffffffffff");
    expect(await failed(t.add(theirs))).toMatchObject({ code: "CRM_INVALID" });
    await only(was.s.domain); t.w.pass(25 * HOUR); await lookRound(t.d);
    expect((await was.row(was.s.domain))?.domain).toBe(theirs);
    t.a.tenants.get("ws-ffffffffffff")!.resources.clear(); t.a.identities.delete(theirs);       // the owner has deleted it there
    expect((await t.add(theirs)).state).toBe("waiting"); await t.w.settle();
    // and if nobody asks for it, it goes by itself
    const old = await start(); await close(old);
    await only(old.s.domain); t.w.pass(25 * HOUR); await lookRound(t.d);
    expect(await old.row(old.s.domain)).toBeUndefined();
  });
  it("records that were already there prove nothing: somebody who has left Kanbo doesn't hand their domain to whoever types its name next", async () => {
    const t = await start(), other = await studio(pg, t.w), add = () => addDomain(t.d, other.ws, other.people.ann, t.name), here = () => t.s.rows("select workspace_id::text as ws, state from mkt_domains where domain = $1", t.name);
    t.a.sameRecords = true; await removeDomain(t.d, t.s.ws, t.ann, await ready(t)); await t.w.settle();       // (and nobody ever tidies up their DNS)
    expect(await failed(add())).toMatchObject({ code: "CRM_INVALID", message: `${t.name} has Kanbo’s records in its DNS already, from somebody else’s time with us. If it’s yours, take out the three that point to dkim.eu-west-2.amazonses.com, wait an hour, then add it again.` });
    await t.w.settle(); expect([await here(), t.a.identities.has(t.name)]).toEqual([[], false]);
    // nor when we can't tell, or it stopped half way and they press "Check again"
    t.a.noDns = true; expect(await failed(add())).toMatchObject({ code: "UNAVAILABLE", message: `We couldn’t look up the DNS of ${t.name} just now. Try again in a minute.` }); t.a.noDns = false; expect(await here()).toEqual([]);
    const [half] = await t.s.rows("insert into mkt_domains (workspace_id, domain, made_at) values ($1::uuid, $2, now()) returning id", other.ws, t.name);
    expect(await failed(checkDomain(t.d, other.ws, half.id))).toMatchObject({ code: "CRM_INVALID" }); expect(await here()).toEqual([]);
    // those who had it may have it back as it is
    expect((await t.check((await t.add()).id)).state).toBe("ready"); await t.w.settle();
    await removeDomain(t.d, t.s.ws, t.ann, (await t.s.rows("select id from mkt_domains where domain = $1", t.name))[0].id); await t.w.settle();
    // whoever can take them out can put them in: it's theirs
    t.a.unpublish(t.name); const mine = await add(); await t.w.settle(); expect(mine.state).toBe("waiting");
    t.a.publish(t.name); expect((await checkDomain(t.d, other.ws, mine.id)).state).toBe("ready");
  });
  it("“Check again” just after adding, while another of our functions is still setting it up: it's answered, and nothing is left undone", async () => {
    for (let i = 0; i < 6; i++) {
      const t = await start(), other = t.w.campaigns(pg), made = await t.add(); for (let k = 0; k < i * 3; k++) await new Promise((r) => setTimeout(r));
      expect(await checkDomain(other, t.s.ws, made.id)).toMatchObject({ id: made.id, state: "waiting" }); await t.w.settle();
      expect(t.w.warnings).toEqual([]); t.a.publish(t.name); t.w.pass(60_000); expect((await t.check(made.id)).state).toBe("ready");
    }
  });
  it("two people add it in the same moment: it's there once, and it's theirs", async () => {
    for (let i = 0; i < 12; i++) {
      const t = await start(), slow = (n: number): CampaignDeps => ({ ...t.d, fetch: (async (...x: Parameters<typeof fetch>) => { for (let k = 0; k < n; k++) await new Promise((r) => setTimeout(r)); return await t.d.fetch(...x); }) as typeof fetch });
      const got = await Promise.allSettled([t.add(t.name, slow(i % 4)), (async () => { for (let k = 0; k < i; k++) await new Promise((r) => setTimeout(r)); return await t.add(t.name, slow(0)); })()]);
      await t.w.settle();
      for (const g of got) if (g.status === "rejected") expect(g.reason).toMatchObject({ code: "CRM_UNIQUE" });
      const rows = await t.s.rows("select id, made_at from mkt_domains where domain = $1", t.name);
      expect([rows.length, !!rows[0].made_at, t.a.identities.has(t.name)]).toEqual([1, true, true]);
    }
  });

  /** Everything stops at the nth thing it asks for, before that's done or after: what a function that's ended half way looks like. */
  function stopping(d: CampaignDeps, n: number, after: boolean): CampaignDeps {
    let left = n;
    const go = async <T>(f: () => PromiseLike<T>): Promise<T> => { left--; if (left < 0 || (left === 0 && !after)) { left = 0; throw new Error("stopped"); } const r = await f(); if (left === 0) throw new Error("stopped"); return r; };
    // deno-lint-ignore no-explicit-any
    const watch = (q: any): any => new Proxy(q, { get(t, k) { const v = Reflect.get(t, k, t); if (typeof v !== "function") return v; if (k === "then") return (ok: any, no: any) => go(() => t).then(ok, no); return (...a: unknown[]) => { const out = v.apply(t, a); return out && typeof out === "object" ? watch(out) : out; }; } });
    return { ...d, admin: { from: (x: string) => watch(d.admin.from(x)), rpc: (x: string, a: never) => watch(d.admin.rpc(x, a)) } as CampaignDeps["admin"], fetch: ((...a: Parameters<typeof fetch>) => go(() => d.fetch(...a))) as typeof fetch };
  }
  it("wherever adding stops, it can be gone on with", async () => {
    for (const after of [false, true]) for (let n = 1, whole = false; !whole; n++) {
      const t = await start();
      const id = await t.add(t.name, stopping(t.d, n, after)).then(() => true, () => false).then(async (ok) => {
        await t.w.settle();
        whole = ok && JSON.stringify(await t.whole(t.name).catch(() => null)) === JSON.stringify([`bounce.${t.name}`, false, 2]);
        const again = await t.add().catch((e) => { expect(e.code).toBe("CRM_UNIQUE"); return null; });          // they try again: it's gone on with, or it's in their list
        return again?.id ?? (await t.s.rows("select id from mkt_domains where domain = $1", t.name))[0].id;
      });
      await t.w.settle(); t.w.pass(2000); await t.check(id); t.a.publish(t.name); t.w.pass(2000);
      const now = await t.check(id);
      expect([n, after, now.state, now.records.length, ...await t.whole(t.name)]).toEqual([n, after, "ready", RECORDS, `bounce.${t.name}`, false, 2]);
      expect(n).toBeLessThan(40);
    }
  });
  it("wherever removing stops, it can be removed, and added again", async () => {
    for (const after of [false, true]) for (let n = 1, whole = false; !whole; n++) {
      const t = await start(), id = await ready(t), calls = t.a.calls.length;
      whole = await removeDomain(stopping(t.d, n, after), t.s.ws, t.ann, id).then(() => true, () => false); await t.w.settle();
      expect(t.a.calls.length).toBeGreaterThan(calls - 1);
      await removeDomain(t.d, t.s.ws, t.ann, id).catch((e) => { expect(e.code).toBe("CRM_NOT_FOUND"); }); await t.w.settle();
      expect([n, after, t.a.identities.has(t.name), await t.row(id)]).toEqual([n, after, false, undefined]);
      expect((await t.add()).state).toBe("waiting"); await t.w.settle();
      expect(n).toBeLessThan(40);
    }
  });
  it("removed while a page is looking at it: gone here, and gone there", async () => {
    for (let i = 0; i < 24; i++) {
      const t = await start(), id = await ready(t), wait = (n: number): CampaignDeps => ({ ...t.d, fetch: (async (...x: Parameters<typeof fetch>) => { for (let k = 0; k < n; k++) await new Promise((r) => setTimeout(r)); const r = await t.d.fetch(...x); for (let k = 0; k < n; k++) await new Promise((r) => setTimeout(r)); return r; }) as typeof fetch });
      const looking = (async () => { for (let k = 0; k < i % 6; k++) await new Promise((r) => setTimeout(r)); return await checkDomain(wait(i % 5), t.s.ws, id); })();
      const [, out] = await Promise.allSettled([looking, removeDomain(wait((i >> 2) % 3), t.s.ws, t.ann, id)]);
      await t.w.settle();
      if (out.status === "rejected") { t.w.pass(5000); await removeDomain(t.d, t.s.ws, t.ann, id); await t.w.settle(); }      // (they press it again)
      expect([i, await t.row(id), t.a.identities.has(t.name)]).toEqual([i, undefined, false]);
    }
  });
  it("isn't removed from under a brand or a campaign", async () => {
    const t = await start(), gone = () => removeDomain(t.d, t.s.ws, t.ann, t.s.domain);
    expect(await failed(gone())).toMatchObject({ code: "CRM_INVALID", message: "Northwind Studio is sent from it. Give it another domain first." });
    await t.s.rows("update mkt_brands set archived_at = now() where id = $1", t.s.brand); await t.s.bring(1); const c = await t.s.campaign();
    expect(await failed(gone())).toMatchObject({ message: "“News” is still to go out from it. Stop it first." });
    await t.s.rows("update mkt_campaigns set status = 'cancelled' where id = $1", c);
    expect((await gone()).domain).toBe(t.s.domainName); await t.w.settle();
    expect([t.a.identities.has(t.s.domainName), (await t.s.rows("select domain_id, from_email from mkt_brands where id = $1", t.s.brand))[0]]).toEqual([false, { domain_id: null, from_email: null }]);
  });

  it("says what's there instead", async () => {
    const t = await start(), { id, records } = await t.add(); await t.w.settle();
    const [one, two, three, mx, spf, own] = records, at = (r: typeof one) => `${r.type} ${r.name}`;
    t.a.dns.set(at(one), [one.value]);
    t.a.dns.set(at(two), ["shops.other.example"]);                                    // (a wildcard of theirs, say)
    t.a.dns.set(`${at(three)}.${t.name}`, [three.value]);                             // their DNS put the domain on the end of the name by itself
    t.a.dns.set(`${at(mx)}.acme.example`, [`10 ${mx.value}`]);
    t.a.dns.set(at(spf), ["google-site-verification=x", "v=spf1 include:other.example ~all"]);
    t.a.dns.set(at(own), ["v=DMARC1; p=quarantine; rua=mailto:team@acme.example"]);
    const got = await t.check(id);
    expect(got.records.map((r) => [r.state, r.found])).toEqual([["found", undefined], ["wrong", "shops.other.example"], ["wrong", `${three.name}.${t.name}`], ["wrong", `${mx.name}.acme.example`], ["wrong", "v=spf1 include:other.example ~all"], ["wrong", "v=DMARC1; p=quarantine; rua=mailto:team@acme.example"]]);
    // a second one of either spoils the first
    t.a.dns.set(at(mx), [`10 ${mx.value}`, "20 mail.acme.example"]); t.a.dns.set(at(spf), ["v=spf1 include:amazonses.com ~all", "v=spf1 -all"]);
    // the policy of the domain it's part of counts, so theirs is never written over
    t.a.dns.delete(at(own)); t.a.dns.set("TXT _dmarc.acme.example", ["v=DMARC1; p=reject"]);
    expect((await t.check(id)).records.slice(3).map((r) => [r.state, r.found])).toEqual([["wrong", `10 ${mx.value}, 20 mail.acme.example`], ["wrong", "v=spf1 include:amazonses.com ~all, v=spf1 -all"], ["wrong", "v=DMARC1; p=reject"]]);
    t.a.noDns = true;
    expect(states(await t.check(id))).toBe(Array(RECORDS).fill("unknown").join(" "));
  });
  it("found on the fourth day, when Amazon has stopped looking", async () => {
    for (const stubborn of [false, true]) {
      const t = await start(), { id } = await t.add(); await t.w.settle(); t.a.stubborn = stubborn;
      t.w.pass(80 * HOUR);
      const now = await t.check(id);
      expect([now.state, now.records[0].name.startsWith("t1")]).toEqual(["waiting", true]);
      t.a.publish(t.name); t.w.pass(5000);
      expect((await t.check(id)).state).toBe("ready");
      expect(await t.whole(t.name)).toEqual([`bounce.${t.name}`, false, 2]);
    }
  });

  describe("once it's ready", () => {
    it("its records go: nothing is sent, its admins hear of it once, and it goes on when they're back", async () => {
      const t = await start(); await t.s.bring(3); await only(t.s.domain); expect((await t.check(t.s.domain)).state).toBe("ready");
      t.a.unpublish(t.s.domainName); t.a.looking = false;                             // Amazon hasn't noticed, and says all is well
      t.w.pass(20 * HOUR); await lookRound(t.d);
      expect((await t.row(t.s.domain)).state).toBe("ready");                          // (it's looked at once a day)
      t.w.pass(5 * HOUR); await lookRound(t.d);
      expect((await t.row(t.s.domain)).state).toBe("broken");
      expect(t.w.emails.map((e) => [e.to, e.subject])).toEqual([[expect.stringMatching(/^ann@/), `Nothing is sent from ${t.s.domainName} for now`]]);
      expect(t.w.emails[0].html).toContain("https://www.kanbo.test/crm/campaigns/settings");
      await prepare(t.d, [await t.s.campaign()]); await sendRun(t.d);
      expect(t.a.sent).toEqual([]);
      t.w.pass(2 * HOUR); await lookRound(t.d);
      expect([(await t.row(t.s.domain)).state, t.w.emails.length]).toEqual(["broken", 1]);
      t.a.publish(t.s.domainName); t.a.looking = true; t.w.pass(2 * HOUR); await lookRound(t.d);
      expect((await t.row(t.s.domain)).state).toBe("ready");
      await sendRun(t.d);
      expect(t.a.sent.filter((m) => m.to.endsWith("@acme.example")).length).toBe(3);
      // it's happened again: they hear of it again
      t.a.unpublish(t.s.domainName); t.w.pass(25 * HOUR); await lookRound(t.d);
      expect(t.w.emails.length).toBe(2);
    });
    it("a doubt isn't enough: no DNS, no Amazon, one record of three, or the way back for bounces", async () => {
      const t = await start(); await only(t.s.domain);
      const at = (n: number) => `CNAME t${n}${t.s.domainName.replaceAll(".", "")}._domainkey.${t.s.domainName}`, now = async () => { t.w.pass(25 * HOUR); await lookRound(t.d); return (await t.row(t.s.domain)).state; };
      t.a.noDns = true; expect(await now()).toBe("ready"); t.a.noDns = false;
      t.a.nextOther.push("lost", "lost", "lost"); expect(await now()).toBe("ready");
      t.a.looking = false; const kept = t.a.dns.get(at(1))!; t.a.dns.delete(at(1)); expect(await now()).toBe("ready");
      t.a.dns.set(at(1), kept); t.a.looking = true; t.a.dns.delete(`MX bounce.${t.s.domainName}`); expect(await now()).toBe("ready");
      expect((await t.row(t.s.domain)).records[3].state).toBe("missing");             // (and the page says so)
      expect(t.w.emails).toEqual([]);
      t.a.identities.delete(t.s.domainName);                                          // somebody deleted it at Amazon: it's made again, and it isn't ready any more
      expect(await now()).toBe("broken");
      t.a.publish(t.s.domainName); expect((await t.check(t.s.domain)).state).toBe("ready");
    });
    it("is looked at again before a campaign starts, and never holds one up", async () => {
      const t = await start(); await t.s.bring(1); const c = await t.s.campaign(), calls = () => t.a.calls.length;
      let n = calls(); await lookFirst(t.d, c); expect(calls()).toBe(n);                // it was looked at within the hour
      t.w.pass(2 * HOUR); t.a.nextOther.push("lost", "lost", "lost"); n = calls(); await lookFirst(t.d, c); expect([calls() - n, (await t.row(t.s.domain)).state]).toEqual([3, "ready"]);
      t.a.unpublish(t.s.domainName); await lookFirst(t.d, c); expect((await t.row(t.s.domain)).state).toBe("broken");
      await lookFirst(t.d, 99_999);
    });
  });
  it("the round: new ones each hour for three days, then daily, and never after a month", async () => {
    const t = await start(), { id } = await t.add(); await t.w.settle(); await only(id); await t.s.rows("update mkt_domains set created_at = $2 where id = $1", id, new Date(t.w.time).toISOString());
    const looked = async (ms: number) => { t.w.pass(ms); const before = (await t.row(id)).checked_at; await lookRound(t.d); return String((await t.row(id)).checked_at) !== String(before); };
    expect([await looked(HOUR / 2), await looked(HOUR), await looked(HOUR / 2)]).toEqual([false, true, false]);
    await looked(3 * DAY);
    expect([await looked(2 * HOUR), await looked(DAY), await looked(DAY / 2), await looked(20 * DAY), await looked(10 * DAY)]).toEqual([false, true, false, true, false]);
    // one that's always refused is in nobody's way; and when Amazon is away it stops asking
    const more = await Promise.all([1, 2, 3, 4, 5].map((i) => t.s.rows("insert into mkt_domains (workspace_id, domain, state, made_at, checked_at, created_at) values ($1::uuid, $2, 'broken', now(), $3, now()) returning id", t.s.ws, `b${i}.${t.name}`, new Date(t.w.time - 2 * DAY + i).toISOString())));
    t.a.nextOther.push({ status: 403, type: "AccessDeniedException" });
    t.w.warnings.length = 0; expect(await lookRound(t.d, 60_000)).toBeGreaterThanOrEqual(4);
    expect(t.w.warnings).toEqual(["campaigns: a domain (AccessDeniedException)", `campaigns: a domain wasn't looked at (${more[0][0].id}, UNAVAILABLE)`]);
    t.w.pass(2 * DAY); t.a.nextOther.push(...Array(40).fill("lost")); const n = t.a.calls.length;
    expect([await lookRound(t.d, 600_000), t.a.calls.length - n]).toEqual([0, 9]);
    t.a.nextOther.length = 0;
  });
  it("when Amazon refuses or is away, it says so, and nobody's details are in the log", async () => {
    const t = await start();
    t.a.nextOther.push("lost", "lost", "lost");
    expect(await failed(t.add())).toMatchObject({ code: "UNAVAILABLE", message: "The sending service isn’t answering. Try again in a minute." });
    t.a.nextOther.push({ status: 403, type: "AccessDeniedException", message: "User: arn:aws:iam::111122223333:user/kanbo-campaigns is not authorized" });
    expect(await failed(t.add())).toMatchObject({ code: "UNAVAILABLE", message: "The sending service refused that. Ask Kanbo to look at it." });
    t.a.nextOther.push(null, { status: 400, type: "LimitExceededException", message: "Too many" });
    expect(await failed(t.add())).toMatchObject({ code: "UNAVAILABLE" });
    expect((await t.s.rows("select 1 from mkt_domains where domain = $1", t.name)).length).toBe(0);                    // so it can simply be tried again
    expect(await failed(addDomain({ ...t.d, env: { ...t.d.env, ses: null } }, t.s.ws, t.ann, t.name))).toMatchObject({ code: "NOT_READY" });
    expect((await t.add()).state).toBe("waiting"); await t.w.settle();
    expect(t.w.warnings.join()).not.toMatch(/acme|northwind|@|arn|1111/);
    for (let i = 0; i < 18; i++) await t.s.rows("insert into mkt_domains (workspace_id, domain) values ($1::uuid, $2)", t.s.ws, `n${i}.${t.name}`);
    expect(await failed(t.add(`more.${t.name}`))).toMatchObject({ code: "CRM_LIMIT" });
  });
});
