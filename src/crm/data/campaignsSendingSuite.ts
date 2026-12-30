/* The promises of the calls that need the server: checking, testing and scheduling a campaign, a domain, somebody's own page, somebody's own Canva. The demo
   keeps them, and so does the real thing put together: the app's backend, the `campaigns` function, the database, a pretend Amazon and a pretend Canva. */
import { beforeEach, describe, expect, it } from "vitest";
import { checkCampaign } from "../../../supabase/functions/_shared/campaigns/checks";
import type { AudiencePick, Campaign, CanvaDesign, CanvaKind, CanvaState, Design, NewSource, Problem } from "../../../supabase/functions/_shared/campaigns/types";
import type { Id } from "../../../supabase/functions/_shared/crm/types";
import { entries } from "../lib/zip";
import type { CrmBackend } from "./backend";
import type { SuiteSubject } from "./backendSuite";
import type { Campaigns } from "./campaigns";
import { bytesOf } from "./demoPictures.testkit";

export interface SendingSubject {
  /** signed in as the owner of a workspace with one brand, whose domain works and to which nobody has said no */ backend: CrmBackend;
  workspaceId: Id; seenBy: SuiteSubject["seenBy"];
  /** a colleague who writes, and one it isn't open to */ writer: Id; nobody: Id;
  now(): number;
  /** time goes by, and whatever's due by then is done */ pass(ms: number): Promise<void>;
  /** somebody puts a domain's records in its DNS */ published(domain: string): void;
  /** nobody has this address any more: what's sent to it comes back */ dies(email: string): void;
  /** they say yes at Canva, where `url` took them, and come back with a state and a code. (The demo sends nobody anywhere.) Its designs: more than 50, with an email of one page, one of two, pictures of three pages, and one that can't come in */ saysYes(url: string): Promise<{ state: string; code: string }>;
}

const MINUTE = 60_000, DAY = 86_400_000, EVERYONE: AudiencePick = { include: [{ everyone: true }], exclude: [] };
export const DESIGN: Design = { v: 1, blocks: [
  { id: "a", type: "text", html: "<p>Hello {{first_name|there}}, our new classes start in January. Come and try one with a friend, any morning that week.</p>" },
  { id: "b", type: "button", label: "Book a class", url: "https://northwind.example/book" },
] };

export function describeSending(name: string, make: () => Promise<SendingSubject>): void {
  describe(`Campaigns that go out: ${name}`, () => {
    let at: SendingSubject, b: CrmBackend, br: number;
    beforeEach(async () => { at = await make(); b = at.backend; br = (await b.mktSetup()).brands[0]!.id; });

    const refused = async (p: Promise<unknown>): Promise<[string, string]> => { try { await p; } catch (e) { const x = e as { code: string; message: string }; return [x.code, x.message]; } throw new Error("That should have been refused."); };
    const as = <T,>(who: Id, read: (c: Campaigns) => Promise<T>): Promise<T> => at.seenBy(who, read);
    const file = (x: Partial<NewSource> = {}): NewSource => ({ kind: "file", means: "people", brandId: br, name: "Members.csv", basis: "consent", told: "", dated: null, rowsTotal: 3, ...x });
    const bring = async (...names: string[]) => { await b.mktImport(await b.mktNewSource(file({ rowsTotal: names.length })), 0, names.map((n) => ({ email: `${n}@acme.example`, first: n[0]!.toUpperCase() + n.slice(1) }))); };
    const draft = async (x: Parameters<Campaigns["mktSaveCampaign"]>[1] = {}): Promise<Campaign> => b.mktCampaign((await b.mktSaveCampaign(null, { name: "January", brandId: br, subject: "News for {{first_name|you}}", preview: "What’s on this month", design: DESIGN, audience: EVERYONE, ...x }, null)).id);
    const order = (c: Campaign, expected = 3) => ({ id: c.id, basedOn: c.updatedAt, sendAt: null, stopAt: null, expected });
    const said = (ps: Problem[], part?: Problem["part"]) => ps.filter((p) => !part || p.part === part).map((p) => [p.level, p.message]);
    const date = (ms: number) => new Date(ms).toISOString();

    it("a good one: nothing's wrong with it, and it says who gets it and how long it takes", async () => {
      await bring("ada", "bo", "cy"); await b.mktSayNo(["cy@acme.example"], br);
      expect(await b.mktCheck((await draft()).id)).toMatchObject({ problems: [], count: { get: 2, out: { unsubscribed: 1 } }, minutes: 1, days: 1 });
      expect((await b.mktCheck((await draft({ most: 1 })).id)).count!.get).toBe(1);
      expect((await refused(b.mktCheck(99_999)))[0]).toBe("CRM_NOT_FOUND");
    });
    it("says everything the page's own checks do, what stops it first and in the order of the list", async () => {
      await bring("ada"); const parts = ["from", "to", "subject", "design", "when", "setup"], list = await b.mktSaveAudience({ name: "Nobody yet", kind: "list", rules: null });
      const some = [await draft({ name: "Empty", brandId: null, subject: "", preview: "", design: null, audience: { include: [], exclude: [] } }), await draft({ subject: "HELLO", design: null, html: "<p>Hi {{nobody_knows}}</p><a href=\"\">Here</a><img src=\"cid:1\">" }), await draft({ audience: { include: [{ audience: list }], exclude: [] } })];
      for (const c of some) {
        const { problems, count } = await b.mktCheck(c.id), s = await b.mktSetup(), brand = s.brands.find((x) => x.id === c.brandId) ?? null;
        const own = checkCampaign({ campaign: c, brand, domain: s.domains.find((d) => d.id === brand?.domainId) ?? null, fields: s.fields, count, now: new Date(at.now()) });
        expect(own.some((p) => p.level === "stop")).toBe(true); expect(new Set(problems.map((p) => JSON.stringify(p)))).toEqual(new Set(own.map((p) => JSON.stringify(p))));
        const place = problems.map((p) => (p.level === "stop" ? 0 : 10) + parts.indexOf(p.part)); expect(place).toEqual([...place].sort((x, y) => x - y));
      }
    });
    it("says what only the server can know: a template, one that's gone, a file that's half in, the same subject again", async () => {
      await bring("ada", "bo", "cy"); const c = await draft(), like = await b.mktCampaign(await b.mktCopyCampaign(c.id, "template"));
      expect(said((await b.mktCheck(like.id)).problems, "when")).toEqual([["stop", "This is a template. Make a campaign from it, and send that."]]);
      const { domainId } = (await b.mktSetup()).brands[0]!, other = await b.mktSaveBrand(null, { name: "Northwind Clay", domainId, fromEmail: `clay@${(await b.mktSetup()).domains[0]!.domain}`, noneSaidNo: true }), half = async (x: Partial<NewSource>) => { const id = await b.mktNewSource(file(x)); await b.mktImport(id, 0, [{ email: "di@acme.example" }]); return id; };
      const theirs = await half({ brandId: other, name: "Clay.csv" }); expect(said((await b.mktCheck(c.id)).problems)).toEqual([]);       // (another brand's holds nobody up)
      for (const means of ["said_no", "never"] as const) {                                                                              // (but whoever says no in it does)
        const noes = await half({ brandId: other, name: "Clay, unsubscribed.csv", means, basis: null }), words = "“Clay, unsubscribed.csv” hasn’t finished importing. Go on with it, or take it back, under Contacts first.";
        expect(said((await b.mktCheck(c.id)).problems)).toEqual([["stop", words]]); expect(await refused(b.mktSchedule(order(c)))).toEqual(["CRM_INVALID", words]); await b.mktUndoSource(noes);
      }
      await b.mktUndoSource(theirs);
      const again = await draft(), clay = await draft({ brandId: other }), twin = async (id: number) => said((await b.mktCheck(id)).problems, "subject"); expect(await twin(again.id)).toEqual([]);      // (another draft isn't going anywhere)
      await b.mktSchedule(order(c)); expect(await twin(clay.id)).toEqual([]); const [[level, words]] = await twin(again.id) as [[string, string]];
      expect(level).toBe("warn"); expect(words).toMatch(/^“January”, with the same subject, goes out on (Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day \d{1,2} [A-Z][a-z]+\. If this is the same newsletter, people get it twice\.$/);
      expect(said((await b.mktCheck(c.id)).problems, "when")).toEqual([["stop", "It’s already on its way."]]);
      await b.mktStop(c.id, "cancel"); expect(await twin(again.id)).toEqual([]);
    });
    it("what came of the last one is held against the next: whoever may send needs an admin after one, and after two in a week nobody can", async () => {
      const some = Array.from({ length: 60 }, (_, i) => `p${i + 10}`), out = async (c: Campaign, n: number) => { await b.mktSchedule(order(c, n)); await at.pass(121_000); await at.pass(MINUTE); await at.pass(MINUTE); }, to = async (id: number) => said((await b.mktCheck(id)).problems, "to");
      await bring(...some); for (const n of some.slice(0, 30)) at.dies(`${n}@acme.example`);
      await b.mktSavePeople({ writers: [], senders: [at.writer], oneCompany: true }); await out(await draft(), 60);
      const next = await draft({ subject: "Something else" }), [[level, words]] = await to(next.id) as [[string, string]]; expect(level).toBe("warn"); expect(words).toMatch(/^Too many emails of “January” came back: 3\d of 60\. Find out where those people came from first: when it happens twice in a week, nothing more can go\.$/);
      const theirs = `${words.split(" Find out")[0]} An owner or admin has to send the next one.`; expect(said((await as(at.writer, (x) => x.mktCheck(next.id))).problems, "to")).toEqual([["stop", theirs]]); expect(await refused(as(at.writer, (x) => x.mktSchedule(order(next, 30))))).toEqual(["CRM_INVALID", theirs]);
      for (const n of some.slice(30)) at.dies(`${n}@acme.example`); const t = at.now(); await out(next, 30); await bring("ada"); const third = await draft({ subject: "And another" }), [[stop, why]] = await to(third.id) as [[string, string]];
      expect(stop).toBe("stop"); expect(why).toMatch(/^Too many of the last emails from here came back or were reported as spam, so nothing more can go until \w+day \d+ \w+ at \d\d:\d\d\. If that can’t wait, ask Kanbo to look at it\.$/); expect(await refused(b.mktSchedule(order(third, 1)))).toEqual(["CRM_INVALID", why]);
      await at.pass(t + 8 * DAY - at.now()); expect(await to(third.id)).toEqual([]);
    });
    it("a test: to ten at most, a hundred a day, never to somebody who has unsubscribed, and counted", async () => {
      await bring("ada", "bo", "cy", "di"); await b.addOptOuts(["bo@acme.example"]); await b.mktSayNo(["cy@acme.example"], br); const c = await draft(), sent = async () => (await b.mktSetup()).month.sent, ten = Array.from({ length: 10 }, (_, i) => `t${i}@acme.example`);
      expect(await b.mktTest(c.id, [" ADA@acme.example", "ada@acme.example", "nope", "bo@acme.example", "cy@acme.example"], null)).toEqual({ sent: ["ada@acme.example"], refused: [{ to: "nope", why: "That isn’t an email address." }, { to: "bo@acme.example", why: "They’ve unsubscribed from every email." }, { to: "cy@acme.example", why: "They’ve unsubscribed." }] });
      expect(await sent()).toBe(1); expect(await b.mktTest(c.id, ["nope"], null)).toEqual({ sent: [], refused: [{ to: "nope", why: "That isn’t an email address." }] }); expect(await sent()).toBe(1);
      expect(await refused(b.mktTest(c.id, [" "], null))).toEqual(["CRM_INVALID", "Say who gets the test."]);
      const seen = (await b.mktContacts({})).rows[0]!.id; expect(await refused(b.mktTest(c.id, ["ada@acme.example"], seen + 999))).toEqual(["CRM_NOT_FOUND", "That person isn’t here any more."]);
      expect(await refused(b.mktTest(c.id, [...ten, "more@acme.example"], null))).toEqual(["CRM_LIMIT", "Send a test to up to ten addresses."]);
      for (let i = 0; i < 9; i++) expect((await b.mktTest(c.id, ten, null)).sent).toHaveLength(10);
      expect(await refused(b.mktTest(c.id, ten, null))).toEqual(["CRM_LIMIT", "That’s a hundred test emails today. Try again tomorrow."]); expect(await sent()).toBe(91);
      expect(await refused(b.mktTest((await draft({ brandId: null })).id, ten, null))).toEqual(["CRM_INVALID", "Choose who it’s from first."]);
    });
    it("until its domain works there's no test, and no saying how many days it takes", async () => {
      const d = await b.mktAddDomain("news.clay.example"), other = await b.mktSaveBrand(null, { name: "Northwind Clay", domainId: d.id, fromEmail: "hello@news.clay.example" }), c = await draft({ brandId: other });
      await bring("ada"); expect(await b.mktCheck(c.id)).toMatchObject({ days: null, count: { get: 0 } });
      expect(await refused(b.mktTest(c.id, ["ada@acme.example"], null))).toEqual(["CRM_INVALID", "Its domain isn’t ready yet. Finish that in Settings first."]);
    });
    it("“now” leaves in two minutes, can be taken back until then, and then it goes to everybody once", async () => {
      await bring("ada", "bo", "cy"); const c = await draft(), t = at.now(), { sendAt } = await b.mktSchedule(order(c));
      expect(Math.abs(Date.parse(sendAt) - t - 2 * MINUTE)).toBeLessThan(5_000);
      const now = await b.mktCampaign(c.id); expect(now).toMatchObject({ status: "scheduled", expected: 3, totals: null }); expect(Date.parse(now.sendAt!)).toBe(Date.parse(sendAt)); expect(Date.parse(now.stopAt!) - Date.parse(sendAt)).toBe(DAY);      // what hasn't gone in a day never goes
      expect(await refused(b.mktSchedule(order(now)))).toEqual(["CRM_INVALID", "It’s already on its way."]);
      expect(await b.mktStop(c.id, "draft")).toBe("draft"); await at.pass(5 * MINUTE); expect((await b.mktCampaign(c.id)).status).toBe("draft");
      await b.mktSchedule(order(await b.mktCampaign(c.id))); await at.pass(MINUTE); expect((await b.mktCampaign(c.id)).status).toBe("scheduled");
      await at.pass(2 * MINUTE); await at.pass(MINUTE); expect(await b.mktCampaign(c.id)).toMatchObject({ status: "sent", totals: { people: 3, sent: 3, queued: 0 } });
      expect((await b.mktReportPeople(c.id, "sent", null)).map((p) => p.email)).toEqual(["ada@acme.example", "bo@acme.example", "cy@acme.example"]);
    });
    it("isn't scheduled on an old look at it, for a time that can't be, or for many more people than they were shown", async () => {
      await bring("ada", "bo", "cy"); const c = await draft(), t = at.now(), when = (sendAt: string | null, stopAt: string | null = null) => refused(b.mktSchedule({ ...order(c), sendAt, stopAt }));
      const old = c.updatedAt, next = await b.mktSaveCampaign(c.id, { subject: "Changed" }, null); expect(await refused(b.mktSchedule({ ...order(c), basedOn: old }))).toEqual(["CRM_CONFLICT", "Somebody changed it while you were looking. Check it again."]); c.updatedAt = next.updatedAt;
      for (const bad of [date(t - DAY), date(t + MINUTE), "soon"]) expect(await when(bad)).toEqual(["CRM_INVALID", "Pick a time that’s still to come."]);
      expect(await when(date(t + 400 * DAY))).toEqual(["CRM_INVALID", "Pick a day within a year from now."]);
      for (const bad of [date(t + DAY), date(t + DAY - MINUTE), "never"]) expect(await when(date(t + DAY), bad)).toEqual(["CRM_INVALID", "When it has to stop comes before it starts. Pick a later time for that."]);
      expect(await refused(b.mktSchedule(order(c, 0)))).toEqual(["CRM_INVALID", "Count who gets it first."]);
      await b.mktImport(await b.mktNewSource(file({ rowsTotal: 600 })), 0, Array.from({ length: 600 }, (_, i) => ({ email: `new${i}@acme.example` })));
      expect(await refused(b.mktSchedule(order(c)))).toEqual(["CRM_CONFLICT", "It’s 603 people now, and you were shown 3. Look at who it’s for again."]);
      expect(await b.mktCampaign(c.id)).toMatchObject({ status: "draft", expected: null });
      await b.mktSchedule({ ...order(c, 603), sendAt: date(t + DAY), stopAt: date(t + 3 * DAY) }); expect(await b.mktCampaign(c.id)).toMatchObject({ status: "scheduled", expected: 603 });
    });
    it("isn't scheduled while something stops it, and says the first of them", async () => {
      const c = await draft(), { problems } = await b.mktCheck(c.id), first = problems.find((p) => p.level === "stop")!; expect(first.part).toBe("to");
      expect(await refused(b.mktSchedule(order(c)))).toEqual(["CRM_INVALID", first.message]);
    });
    it("a domain: written however, its records to pass on, looked at until they're there, and never taken from under a brand", async () => {
      const d = await b.mktAddDomain(" https://www.News.Acme.example/shop?x=1 "); expect(d).toMatchObject({ domain: "news.acme.example", state: "waiting" });
      expect(d.records.map((r) => [r.type, r.what, !!r.optional])).toEqual([["CNAME", "signature", false], ["CNAME", "signature", false], ["CNAME", "signature", false], ["MX", "bounces", false], ["TXT", "bounces", false], ["TXT", "policy", true]]);
      for (const r of d.records) { expect(r.name.endsWith("news.acme.example")).toBe(true); expect(r.value).toBeTruthy(); expect(r.state).not.toBe("found"); }
      expect(await refused(b.mktAddDomain("NEWS.acme.example."))).toEqual(["CRM_UNIQUE", "news.acme.example is here already."]);
      for (const bad of ["", "acme", "a b.example", "co.uk", "news_1.acme.example", "1.2.3.4", "xn--", "-a.example"]) expect(await refused(b.mktAddDomain(bad))).toEqual(["CRM_INVALID", "That isn’t a domain. It looks like news.northwind.example."]);
      expect(await refused(b.mktAddDomain("ada@GMail.com"))).toEqual(["CRM_INVALID", "Nobody can send newsletters from gmail.com. Use your own website’s domain."]);
      at.published("news.acme.example"); let now = d; for (let i = 0; i < 2 && now.state !== "ready"; i++) { await at.pass(MINUTE); now = await b.mktCheckDomain(d.id); }
      expect(now).toMatchObject({ id: d.id, state: "ready", checkedAt: expect.any(String) }); expect(now.records.filter((r) => !r.optional).map((r) => r.state)).toEqual(["found", "found", "found", "found", "found"]);
      const other = await b.mktSaveBrand(null, { name: "Northwind Clay", domainId: d.id, fromEmail: "hello@news.acme.example" });
      expect(await refused(b.mktRemoveDomain(d.id))).toEqual(["CRM_INVALID", "Northwind Clay is sent from it. Give it another domain first."]);
      await b.mktSaveBrand(other, { archived: true }); await b.mktRemoveDomain(d.id);
      const s = await b.mktSetup(); expect(s.domains.map((x) => x.domain)).not.toContain("news.acme.example"); expect(s.brands.find((x) => x.id === other)).toMatchObject({ domainId: null, fromEmail: null });
      for (const p of [b.mktCheckDomain(d.id), b.mktRemoveDomain(d.id)]) expect(await refused(p)).toEqual(["CRM_NOT_FOUND", "That domain isn’t here any more."]);
    });
    it("somebody's own page, for whoever has them on the phone", async () => {
      await bring("ada"); const [ada] = (await b.mktContacts({})).rows, url = new URL(await b.mktPreferencesLink(ada!.id));
      expect([url.pathname, [...url.searchParams.keys()]]).toEqual(["/unsubscribe", ["m"]]); expect(url.searchParams.get("m")!.length).toBeGreaterThan(10); expect(url.href).not.toMatch(/ada|acme/);
      expect(await refused(b.mktPreferencesLink(ada!.id + 999))).toEqual(["CRM_NOT_FOUND", "That person isn’t here any more."]);
    });

    const connect = async (x: Campaigns): Promise<CanvaState> => { const url = await x.mktCanvaStart(); if (!url) return x.mktCanva(); const { state, code } = await at.saysYes(url); return x.mktCanvaFinish(state, code); };
    const designs = async (find = ""): Promise<CanvaDesign[]> => { const out: CanvaDesign[] = []; let next: string | null = null; do { const page = await b.mktCanvaDesigns({ find, after: next }); expect(page.rows.length).toBeLessThanOrEqual(50); out.push(...page.rows); next = page.next; } while (next && out.length < 500); return out; };
    const one = async (kind: CanvaKind, pages = 0) => (await designs()).find((d) => d.kind === kind && (d.pages ?? 0) >= pages)!;
    /** as a page does it: asked for, then asked about until it's there */
    const made = async (x: Campaigns, ask: { design: string; pages: number[]; small?: boolean }) => { const first = await x.mktCanvaExport(ask); let j = first; for (let i = 0; !j.ready && i < 30; i++) { await at.pass(1_000); j = await x.mktCanvaExport({ job: j.job }); } expect(j.ready).toBe(true); return { ...j, kind: first.kind }; };
    it("somebody's Canva is theirs alone: nothing can be asked of it before they've connected it, nor by a colleague, nor after they've left it", async () => {
      const asks = (job: string): ((x: Campaigns) => Promise<unknown>)[] => [(x) => x.mktCanvaDesigns({}), (x) => x.mktCanvaDesign("DAFexample01"), (x) => x.mktCanvaExport({ design: "DAFexample01", pages: [1] }), (x) => x.mktCanvaExport({ job }), (x) => x.mktCanvaFile(job, 0)];
      const shut = async (x: Campaigns, job = "job-1") => { expect(await x.mktCanva()).toEqual({ ready: true, connected: false, name: null }); for (const ask of asks(job)) expect(await refused(ask(x))).toEqual(["CRM_INVALID", "Connect Canva first."]); };
      await shut(b); expect(await refused(b.mktCanvaFinish("nope", "nope"))).toEqual(["CRM_INVALID", "This link has expired. Connect Canva again."]); await shut(b);
      const mine = await connect(b); expect(mine).toEqual({ ready: true, connected: true, name: expect.stringMatching(/\S/) }); expect(await b.mktCanva()).toEqual(mine); const { job } = await made(b, { design: (await one("picture", 1)).id, pages: [1] });
      await as(at.writer, (x) => shut(x, job)); await as(at.writer, connect); await b.mktCanvaLeave(); await shut(b, job); await b.mktCanvaLeave();
      expect(await as(at.writer, async (x) => [(await x.mktCanva()).connected, (await x.mktCanvaDesigns({})).rows.length > 0])).toEqual([true, true]);
    });
    it("their designs: the newest first, fifty at a time, found by the words in their names, and each as it is now", async () => {
      await connect(b); const rows = await designs(), one = rows.find((d) => /\w{4} \w{4}/.test(d.title))!; expect(rows.length).toBeGreaterThan(50); expect(new Set(rows.map((d) => d.id)).size).toBe(rows.length);
      expect(rows.map((d) => Date.parse(d.changedAt))).toEqual(rows.map((d) => Date.parse(d.changedAt)).sort((x, y) => y - x));
      for (const d of rows) { expect(Object.keys(d).sort()).toEqual(["changedAt", "id", "kind", "look", "pages", "title"]); expect(d.title).toBeTruthy(); expect(d.look === null || /^(https:\/)?\/\S+$/.test(d.look)).toBe(true); expect(d.pages === null || d.pages > 0).toBe(true); }
      const found = await designs(one.title.toUpperCase()); expect(found.map((d) => d.id)).toContain(one.id); expect(found.length).toBeLessThan(50); expect(await designs("zzz nothing like it")).toEqual([]);
      expect({ ...await b.mktCanvaDesign(one.id), look: null }).toEqual({ ...one, look: null });
      expect(await refused(b.mktCanvaDesign("DAFnotthere"))).toEqual(["CRM_NOT_FOUND", "That design isn’t in Canva any more."]);
    });
    it("an email comes as a ZIP and anything else as a picture of each page, when Canva has made them, and only to whoever asked", async () => {
      await connect(b); const email = await one("email", 1), poster = await one("picture", 3), zipped = await made(b, { design: email.id, pages: [1] }), pages = await made(b, { design: poster.id, pages: [1, 3] });
      expect([zipped.kind, zipped.files, pages.kind, pages.files]).toEqual(["email", 1, "picture", 2]); expect([...entries(await bytesOf(await b.mktCanvaFile(zipped.job, 0))).keys()]).toContain("email.html");
      const two = await Promise.all([0, 1].map(async (n) => bytesOf(await b.mktCanvaFile(pages.job, n)))); for (const p of two) expect([...p.subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]); expect(two[0]).not.toEqual(two[1]);
      expect(await made(b, { design: poster.id, pages: [1, 2, 3], small: true })).toMatchObject({ files: 3, looks: [expect.any(String), expect.any(String), expect.any(String)] });
      const gone = ["CRM_NOT_FOUND", "That file isn’t there any more. Try again."]; await as(at.writer, connect);
      for (const ask of [() => b.mktCanvaFile(pages.job, 2), () => b.mktCanvaFile("nope", 0), () => b.mktCanvaExport({ job: "nope" })]) expect(await refused(ask())).toEqual(gone);
      expect(await refused(as(at.writer, (x) => x.mktCanvaExport({ job: pages.job })))).toEqual(gone); expect(await refused(as(at.writer, (x) => x.mktCanvaFile(pages.job, 0)))).toEqual(gone);
    });
    it("what can't come in is said before anybody waits for it", async () => {
      await connect(b); const [email, poster, doc] = [await one("email", 2), await one("picture", 3), await one("no")], no = (design: string, pages: number[]) => refused(b.mktCanvaExport({ design, pages }));
      expect(await no(doc.id, [1])).toEqual(["CRM_INVALID", "Canva can’t turn this one into an email or a picture."]); for (const pages of [[1, 2], []]) expect(await no(email.id, pages)).toEqual(["CRM_INVALID", "Choose one page. Each page is an email of its own."]);
      for (const [design, pages] of [[email, [99]], [poster, [1, 99]], [poster, [0]], [poster, [1.5]], [poster, []]] as const) expect(await no(design.id, [...pages])).toEqual(["CRM_INVALID", "That page isn’t in the design any more. Choose again."]);
      expect(await no("DAFnotthere", [1])).toEqual(["CRM_NOT_FOUND", "That design isn’t in Canva any more."]);
    });
    it("is each person's own: a writer checks and tests, only a sender sends, only an admin has the domains, and nobody else gets in", async () => {
      await bring("ada", "bo", "cy"); const c = await draft(), id = (await b.mktContacts({})).rows[0]!.id, domain = (await b.mktSetup()).domains[0]!.id;
      expect((await as(at.writer, (x) => x.mktCheck(c.id))).problems).toEqual([]); expect((await as(at.writer, (x) => x.mktTest(c.id, ["ada@acme.example"], null))).sent).toEqual(["ada@acme.example"]); expect(await as(at.writer, (x) => x.mktPreferencesLink(id))).toContain("/unsubscribe?m=");
      expect(await refused(as(at.writer, (x) => x.mktSchedule(order(c))))).toEqual(["CRM_FORBIDDEN", "You can write campaigns here, but not send or export. Ask an owner or admin."]);
      const theirs: ((x: Campaigns) => Promise<unknown>)[] = [(x) => x.mktAddDomain("news.clay.example"), (x) => x.mktCheckDomain(domain), (x) => x.mktRemoveDomain(domain)];
      for (const call of theirs) expect(await refused(as(at.writer, call))).toEqual(["CRM_FORBIDDEN", "Only an owner or admin can do that."]);
      for (const call of [...theirs, (x: Campaigns) => x.mktCheck(c.id), (x: Campaigns) => x.mktTest(c.id, ["ada@acme.example"], null), (x: Campaigns) => x.mktSchedule(order(c)), (x: Campaigns) => x.mktPreferencesLink(id), (x: Campaigns) => x.mktCanva(), (x: Campaigns) => x.mktCanvaStart(), (x: Campaigns) => x.mktCanvaFinish("s", "c"), (x: Campaigns) => x.mktCanvaDesigns({}), (x: Campaigns) => x.mktCanvaDesign("d"),
        (x: Campaigns) => x.mktCanvaExport({ design: "d", pages: [1] }), (x: Campaigns) => x.mktCanvaFile("j", 0)]) expect(await refused(as(at.nobody, call))).toEqual(["CRM_FORBIDDEN", "Campaigns isn’t switched on here."]);
      for (const who of [at.writer, at.nobody]) { await expect(as(who, (x) => x.mktPump())).resolves.toBeUndefined(); await expect(as(who, (x) => x.mktCanvaLeave())).resolves.toBeUndefined(); }      // (watching one never says anything: the every-minute job sends it all the same. And whoever may no longer write can still take their Canva back)
      expect((await b.mktCampaign(c.id)).status).toBe("draft");
    });
  });
}
