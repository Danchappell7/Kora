/* ============================================================
   KANBO CRM — how Campaigns has to behave, written once: the calls of
   campaigns.ts that don't need the edge function, held to the same
   promises on the demo and on the SQL of 0063. What only a server does
   (switching it on, a domain Amazon has said yes to, a campaign going
   out and what people do with it) comes through `campaigns`' hands.
   The numbers here were worked out by hand, not by the code they test.
   ============================================================ */
import { beforeEach, describe, expect, it } from "vitest";
import { addDays, localDay } from "../../../supabase/functions/_shared/crm/time";
import type { Id } from "../../../supabase/functions/_shared/crm/types";
import type { AudiencePick, CampaignPatch, Can, ContactRow, ImportCounts, ImportRow, NewSource, Report, ReportWhat, Rule, Rules, Totals } from "../../../supabase/functions/_shared/campaigns/types";
import type { CrmBackend } from "./backend";
import type { Campaigns } from "./campaigns";
import type { SuiteSubject } from "./backendSuite";

export interface CampaignHands {
  /** switches Campaigns on here as Kanbo's admin does: 50,000 a month in the price, and it stops at 60,000 */ on(): Promise<void>;
  /** and off again */ off(): Promise<void>;
  /** a domain Amazon has said yes to; gives its id */ domain(name: string): Promise<number>;
  /** what the function does when somebody presses Send */ schedule(id: number, sendAt: string, expected: number): Promise<void>;
  /** its time comes: whoever gets it is written down, and it's sent to `most` of them (missing: all) */ leaves(id: number, most?: number): Promise<void>;
  /** what one person did with it, as Amazon and the links tell it */ did(id: number, contact: number, what: "opened" | "clicked" | "dead" | "refused" | "no" | "complaint", link?: number): Promise<void>;
  /** a sales email of the CRM's came back from there: the address is dead */ bounced(email: string): Promise<void>;
  /** they say yes to a brand themselves, on the page every email links to */ yes(contact: number, brand: number): Promise<void>;
  /** when they last opened and clicked, and when we first had them */ seen(contact: number, x: { opened?: string; clicked?: string; added?: string }): Promise<void>;
  /** what's been written down about who did what, oldest first */ log(): Promise<{ what: string; by: Id | null }[]>;
}
export type CampaignSubject = Pick<SuiteSubject, "backend" | "workspaceId" | "mate" | "seenBy" | "forget"> & { campaigns: CampaignHands };

const DAY = 86_400_000;
const EVERYONE: AudiencePick = { include: [{ everyone: true }], exclude: [] };
const sorted = <T,>(xs: T[]): T[] => [...xs].sort();
/** That moment, however it's written: a database says it in its own time zone. */
const moment = (iso: string): unknown => ({ asymmetricMatch: (x: unknown) => typeof x === "string" && Date.parse(x) === Date.parse(iso), toString: () => "moment", toAsymmetricMatcher: () => iso });

export function describeCampaigns(name: string, make: () => Promise<CampaignSubject> | CampaignSubject): void {
  describe(`Campaigns: ${name}`, () => {
    let b: CrmBackend, hands: CampaignHands, at: CampaignSubject, ws: Id, run = 0;
    beforeEach(async () => { run++; at = await make(); b = at.backend; hands = at.campaigns; ws = at.workspaceId; await hands.on(); await b.boot(ws); });

    const refused = async (p: Promise<unknown>): Promise<{ code: string; message: string }> => { try { await p; } catch (e) { return e as { code: string; message: string }; } throw new Error("That should have been refused."); };
    const as = <T,>(read: (c: Campaigns) => Promise<T>): Promise<T> => at.seenBy(at.mate, read);
    const rights = async (can: Can | null) => { await b.mktSavePeople({ writers: can === "write" ? [at.mate] : [], senders: can === "send" ? [at.mate] : [], oneCompany: true }); };
    const brand = async (n = "Northwind Studio") => { const domainId = await hands.domain(`news${run}-${n.toLowerCase().replace(/[^a-z]+/g, "-")}.example`), d = (await b.mktSetup()).domains.find((x) => x.id === domainId)!.domain; return b.mktSaveBrand(null, { name: n, domainId, fromEmail: `hello@${d}` }); };
    const source = (brandId: number | null, x: Partial<NewSource> = {}) => b.mktNewSource({ kind: "file", means: "people", brandId, name: "People.csv", basis: "consent", told: "Ticked the box.", dated: "2026-01-05", rowsTotal: 1000, ...x });
    const bring = async (src: number, rows: ImportRow[], from?: number): Promise<ImportCounts> => { const done = from ?? (await b.mktSetup()).sources.find((s) => s.id === src)!.rowsDone, n = await b.mktImport(src, done, rows); if ("goOnFrom" in n) throw new Error(`Go on from ${n.goOnFrom}`); return n; };
    const everybody = async (ask: Parameters<Campaigns["mktContacts"]>[0] = {}): Promise<ContactRow[]> => { const out: ContactRow[] = []; for (let after: number | null = null; ;) { const p = await b.mktContacts({ ...ask, after }); out.push(...p.rows); if (p.rows.length < (ask.limit ?? 100)) return out; after = p.rows[p.rows.length - 1]!.id; } };
    const who = async (ask: Parameters<Campaigns["mktContacts"]>[0] = {}) => sorted((await everybody(ask)).map((c) => c.email.split("@")[0]!));
    const idOf = async (n: string) => { const c = (await everybody()).find((x) => x.email === `${n}@acme.example`); if (!c) throw new Error(`No ${n}`); return c.id; };
    const row = async (n: string) => (await b.mktContact(await idOf(n))).contact;
    const mail = (...ns: string[]): ImportRow[] => ns.map((n) => ({ email: `${n}@acme.example` }));
    const NO_COUNTS: ImportCounts = { added: 0, updated: 0, agreed: 0, saidNo: 0, forgotten: 0, notAnAddressOrTwice: 0 };

    describe("who may open it", () => {
      it("is in the CRM's opening for whoever it's open to, and says so where it isn't", async () => {
        const boot = (u: Id) => at.seenBy(u, async (c) => (await c.boot(ws)).campaigns);
        expect((await b.boot(ws)).campaigns).toBe(true);
        expect(await boot(at.mate)).toBe(false);
        expect(await refused(as((c) => c.mktSetup()))).toMatchObject({ code: "CRM_FORBIDDEN", message: "Campaigns isn’t switched on here." });
        expect(await refused(as((c) => c.mktCampaigns()))).toMatchObject({ code: "CRM_FORBIDDEN", message: "Campaigns isn’t open to you in this workspace. Ask an owner or admin." });
        for (const can of ["write", "send"] as const) { await rights(can); expect(await boot(at.mate)).toBe(true); expect((await as((c) => c.mktSetup())).can).toBe(can); }
        expect((await b.mktSetup()).can).toBe("admin");
        await hands.off();
        expect((await b.boot(ws)).campaigns).toBe(false);
        expect(await refused(b.mktSetup())).toMatchObject({ code: "CRM_FORBIDDEN", message: "Campaigns isn’t switched on here." });
        expect((await refused(b.mktContacts({}))).code).toBe("CRM_FORBIDDEN");
        await rights("write").catch(() => 0);                                                 // (nobody can let themselves in while it's off)
        expect((await refused(as((c) => c.mktSetup()))).message).toBe("Campaigns isn’t switched on here.");
      });

      it("somebody who writes can't send or take people away with them, and only an admin sets it up", async () => {
        const br = await brand(), src = await source(br); await bring(src, mail("ada", "bo")); const ada = await idOf("ada"), list = await b.mktSaveAudience({ name: "Friends", kind: "list", rules: null }), k = (await b.mktSaveCampaign(null, { name: "News", brandId: br }, null)).id;
        const calls: [string, Can, (c: Campaigns) => Promise<unknown>][] = [
          ["contacts", "write", (c) => c.mktContacts({})], ["contact", "write", (c) => c.mktContact(ada)], ["save contact", "write", (c) => c.mktSaveContact(ada, { firstName: "Ada" })], ["say no", "write", (c) => c.mktSayNo(["bo@acme.example"], br)],
          ["field", "write", (c) => c.mktSaveField({ key: "", label: "Town", type: "text" })], ["delete field", "write", (c) => c.mktDeleteField("town")], ["source", "write", (c) => c.mktNewSource({ kind: "file", means: "people", brandId: br, name: "More.csv", basis: "consent", told: "", dated: null, rowsTotal: 1 })],
          ["import", "write", (c) => c.mktImport(src, 2, mail("cy"))], ["audience", "write", (c) => c.mktSaveAudience({ name: "Two", kind: "list", rules: null })], ["list", "write", (c) => c.mktChangeList(list, { add: [ada] })], ["delete audience", "write", (c) => c.mktDeleteAudience(list)],
          ["count", "write", (c) => c.mktCount(br, EVERYONE)], ["campaigns", "write", (c) => c.mktCampaigns()], ["campaign", "write", (c) => c.mktCampaign(k)], ["save campaign", "write", (c) => c.mktSaveCampaign(null, { name: "Two" }, null)],
          ["copy", "write", (c) => c.mktCopyCampaign(k, "once")], ["report", "write", (c) => c.mktReport(k)], ["report's people", "write", (c) => c.mktReportPeople(k, "sent", null)], ["delete campaign", "write", async (c) => c.mktDeleteCampaign(await c.mktCopyCampaign(k, "once"))],
          ["export", "send", (c) => c.mktExportContacts("all", null)], ["a report's download", "send", (c) => c.mktReportPeople(k, "sent", null, 5000)], ["stop", "send", (c) => c.mktStop(k, "cancel")],
          ["people", "admin", (c) => c.mktSavePeople({ writers: [], senders: [], oneCompany: true })], ["brand", "admin", (c) => c.mktSaveBrand(br, { name: "Mine" })], ["take back", "admin", (c) => c.mktUndoSource(src)], ["forget", "admin", (c) => c.mktForget(ada)],
          ["door", "admin", (c) => c.mktNewDoor({ brandId: br, name: "Shop", basis: "consent", told: "" })], ["close a door", "admin", (c) => c.mktCloseDoor(src)],
        ];
        for (const can of ["write", "send"] as const) {
          await rights(can);
          for (const [what, need, call] of calls) {
            const e = await as(call).then(() => null, (x: { code: string; message: string }) => x), may = need === "write" || need === can;
            // (a draft has nothing to stop: the answer is about the draft, and not about them)
            if (may) expect(e === null || e.code !== "CRM_FORBIDDEN", `${can}: ${what} ${e?.message ?? ""}`).toBe(true);
            else expect([what, e?.code, e?.message]).toEqual([what, "CRM_FORBIDDEN", need === "admin" ? "Only an owner or admin can do that." : "You can write campaigns here, but not send or export. Ask an owner or admin."]);
          }
        }
        await rights(null);
        for (const [what, , call] of calls) expect([what, (await refused(as(call))).code]).toEqual([what, "CRM_FORBIDDEN"]);
      });

      it("the setup of a new workspace has everything in it, and nothing made up", async () => {
        expect(await b.mktSetup()).toEqual({
          can: "admin", oneCompany: true, writers: [], senders: [], brands: [], domains: [], fields: [], audiences: [], sources: [], month: { sent: 0, allowance: 50_000, stopsAt: 60_000, waiting: 0 }, contacts: 0, tickedAt: null, waitUntil: null, waitWhy: null,
        });
        await b.mktSavePeople({ writers: [at.mate], senders: [], oneCompany: false });
        expect(await b.mktSetup()).toMatchObject({ writers: [at.mate], senders: [], oneCompany: false });
      });
    });

    describe("brands and fields", () => {
      it("a brand starts with a plain look, changes only where it's told to, and is sent from its own domain", async () => {
        const domainId = await hands.domain("news.northwind.example"), id = await b.mktSaveBrand(null, { name: "  Northwind \n  Studio " }), get = async () => (await b.mktSetup()).brands.find((x) => x.id === id)!;
        expect(await get()).toMatchObject({ id, name: "Northwind Studio", domainId: null, fromName: "", fromEmail: null, replyTo: null, logoUrl: null, company: "", companyNo: "", registeredOffice: "", postalAddress: "", privacyUrl: null, addUtm: true, openTracking: true, noneSaidNoAt: null, noesIn: false, archivedAt: null });
        expect((await get()).theme).toMatchObject({ accent: expect.stringMatching(/^#[0-9a-f]{6}$/i), font: expect.any(String), corner: expect.any(Number) });
        await b.mktSaveBrand(id, { domainId, fromName: "Northwind", fromEmail: "Hello@News.Northwind.example", company: "Northwind Studios Ltd", openTracking: false });
        await b.mktSaveBrand(id, { replyTo: "team@northwind.example" });
        expect(await get()).toMatchObject({ name: "Northwind Studio", domainId, fromName: "Northwind", fromEmail: "hello@news.northwind.example", replyTo: "team@northwind.example", company: "Northwind Studios Ltd", openTracking: false, addUtm: true });
        for (const fromEmail of ["hello@northwind.example", "hello@evilnews.northwind.example", "hello@news.northwind.example.evil.example", "nobody"]) expect((await refused(b.mktSaveBrand(id, { fromEmail }))).code, fromEmail).toBe("CRM_INVALID");
        expect((await refused(b.mktSaveBrand(null, { name: "  " }))).code).toBe("CRM_REQUIRED");
        expect((await refused(b.mktSaveBrand(id, { name: "x".repeat(101) }))).code).toBe("CRM_INVALID");
        expect((await refused(b.mktSaveBrand(id + 1000, { name: "Gone" }))).code).toBe("CRM_NOT_FOUND");
        expect((await refused(b.mktSaveBrand(id, { domainId: domainId + 1000 }))).code).toBe("CRM_NOT_FOUND");
        expect((await get()).fromEmail).toBe("hello@news.northwind.example");
      });
      it("a brand that can't be right is refused in words that say what to do, and nothing of it is kept", async () => {
        const host = `news${run}.northwind.example`, domainId = await hands.domain(host), id = await b.mktSaveBrand(null, { name: "Northwind", domainId, fromName: "Northwind", fromEmail: `hello@${host}` }), get = async () => (await b.mktSetup()).brands.find((x) => x.id === id)!, was = await get();
        const bad: [Parameters<Campaigns["mktSaveBrand"]>[1], string, string][] = [
          [{ fromEmail: "hello@acme.example" }, "CRM_INVALID", `The address it’s from has to end in @${host}.`], [{ domainId: null }, "CRM_INVALID", "Choose the domain it’s sent from first."], [{ domainId: domainId + 1000 }, "CRM_NOT_FOUND", "That domain isn’t here any more."],
          [{ fromName: "Northwind Studios and Everybody Who Works in Them" }, "CRM_INVALID", "Keep the name it’s from under 45 letters: phones cut the rest off."], [{ replyTo: "nobody" }, "CRM_INVALID", "“nobody” isn’t an email address."], [{ privacyUrl: "our privacy page" }, "CRM_INVALID", "“our privacy page” isn’t a web address."],
          [{ logoUrl: "javascript:alert(1)" }, "CRM_INVALID", "That logo can’t be used. Upload it again."], [{ theme: { ...was.theme, accent: "red" } }, "CRM_INVALID", "One of those colours or fonts can’t be used. Choose it again."], [{ theme: { ...was.theme, font: "Comic Sans; }" as never } }, "CRM_INVALID", "One of those colours or fonts can’t be used. Choose it again."],
        ];
        for (const [patch, code, message] of bad) expect(await refused(b.mktSaveBrand(id, { name: "Changed", ...patch })), message).toMatchObject({ code, message });
        expect(await get()).toEqual(was);
        await b.mktSaveBrand(id, { privacyUrl: "northwind.example/privacy", theme: { ...was.theme, accent: "#aa3300", corner: 0 }, replyTo: " Team@Northwind.example ", companyNo: " 01234567 " });
        expect(await get()).toMatchObject({ privacyUrl: "https://northwind.example/privacy", replyTo: "team@northwind.example", companyNo: "01234567", theme: { ...was.theme, accent: "#aa3300", corner: 0 } });
        await b.mktSaveBrand(id, { privacyUrl: "", replyTo: null, fromEmail: null });
        expect(await get()).toMatchObject({ privacyUrl: null, replyTo: null, fromEmail: null });
      });
      it("whether its people who said no are in: a finished file of them, or an admin's word", async () => {
        const one = await brand("One"), two = await brand("Two"), noes = async () => (await b.mktSetup()).brands.map((x) => x.noesIn);
        expect(await noes()).toEqual([false, false]);
        await b.mktSaveBrand(two, { noneSaidNo: true });
        expect(await noes()).toEqual([false, true]);
        expect((await b.mktSetup()).brands[1]!.noneSaidNoAt).toEqual(expect.any(String));
        await b.mktSaveBrand(two, { noneSaidNo: false });
        expect((await b.mktSetup()).brands[1]).toMatchObject({ noneSaidNoAt: null, noesIn: false });
        const file = await source(one, { means: "said_no", basis: null, rowsTotal: 2 });
        await bring(file, mail("ada"));
        expect(await noes()).toEqual([false, false]);                                         // half a file isn't all of them
        await bring(file, mail("bo"));
        expect(await noes()).toEqual([true, false]);
        await bring(await source(two, { means: "said_no", basis: null, rowsTotal: 1 }), [{ email: "not an address" }]);
        expect(await noes()).toEqual([true, false]);                                          // and one with nobody in it says nothing
        await bring(await source(null, { means: "never", basis: null, rowsTotal: 1 }), mail("cy"));
        expect(await noes()).toEqual([true, false]);                                          // nor does a list of people never to write to: it isn't who has unsubscribed
      });
      it("archived: still named by its old campaigns, and back again", async () => {
        const id = await brand(), get = async () => (await b.mktSetup()).brands.find((x) => x.id === id)!;
        await b.mktSaveBrand(id, { archived: true });
        expect((await get()).archivedAt).toEqual(expect.any(String));
        await b.mktSaveBrand(id, { archived: false });
        expect((await get()).archivedAt).toBeNull();
      });
      it("whoever takes people away, lets somebody in, forgets somebody or stops a campaign is written down", async () => {
        const br = await brand(), src = await source(br, { rowsTotal: 3 }); await bring(src, mail("ada", "bo", "cy")); const all = await everybody(), id = (await b.mktSaveCampaign(null, { name: "News", brandId: br, subject: "Hello", html: "<p>Hi</p>", audience: EVERYONE }, null)).id, lines = async (from: number) => (await hands.log()).slice(from).map((l) => [l.what, l.by === at.mate ? "mate" : l.by ? "me" : null]);
        await b.mktSaveBrand(br, { noneSaidNo: true }); const list = await b.mktSaveAudience({ name: "Regulars", kind: "list", rules: null }), key = await b.mktSaveField({ key: "", label: "City", type: "text" }), had = (await hands.log()).length;
        await rights("send"); await as((c) => c.mktExportContacts("all", null)); await as((c) => c.mktExportContacts("all", all[1]!.id)); await as((c) => c.mktReportPeople(id, "sent", null)); await as((c) => c.mktReportPeople(id, "sent", null, 5000));      // (its next piece isn't another download, nor is a page of them)
        const door = await b.mktNewDoor({ brandId: br, name: "Shop", basis: "consent", told: "" }); await b.mktCloseDoor(door.id); await b.mktUndoSource(src); await b.mktDeleteAudience(list); await b.mktDeleteField(key); await b.mktForget(all[2]!.id);
        await hands.schedule(id, new Date(Date.now() + 2 * DAY).toISOString(), 2); await as((c) => c.mktStop(id, "pause")); await as((c) => c.mktStop(id, "go")); await as((c) => c.mktStop(id, "draft"));
        expect(await lines(had)).toEqual([["changed who may use it", "me"], ["downloaded people", "mate"], ["downloaded a report", "mate"], ["let a system in", "me"], ["shut a system out", "me"], ["took back an import", "me"], ["deleted an audience", "me"], ["deleted a column", "me"], ["forgot somebody", "me"],
          ["scheduled", "me"], ["paused it", "mate"], ["carried on", "mate"], ["took it back to a draft", "mate"]]);
      });
      it("a field's key is made from its label once, and never again", async () => {
        const save = (label: string, key = "", type: "text" | "number" = "text") => b.mktSaveField({ key, label, type });
        expect(await save("Home studio")).toBe("home_studio");
        expect(await save("Café & bar")).toMatch(/^cafe(_bar)?$/);
        const second = await save("Home studio");
        expect(second).toMatch(/^home_studio_?2$/);
        for (const own of ["Email", "First name", "Last name"]) expect(["email", "first_name", "last_name"]).not.toContain(await save(own));
        expect(await save("Studio", "home_studio")).toBe("home_studio");
        expect((await b.mktSetup()).fields.find((f) => f.key === "home_studio")).toEqual({ key: "home_studio", label: "Studio", type: "text" });
        expect((await refused(save("   "))).code).toBe("CRM_REQUIRED");
        for (const bad of ["Home", "a b", "$opened", "1st", "email", "x'); drop table x; --"]) expect(await refused(save("Bad", bad)), bad).toMatchObject({ code: "CRM_INVALID", message: "That column’s name can’t be used." });
        expect(await refused(b.mktSaveField({ key: "", label: "Colour", type: "colour" as never }))).toMatchObject({ code: "CRM_INVALID", message: "Choose what kind of column it is." });
      });
      it("a field goes with what it held, unless an audience or a campaign on its way asks about it", async () => {
        const br = await brand(), city = await b.mktSaveField({ key: "", label: "City", type: "text" }), plan = await b.mktSaveField({ key: "", label: "Plan", type: "text" });
        await bring(await source(br), [{ email: "ada@acme.example", attrs: { city: "Leeds", plan: "Gold" } }]);
        const rules: Rules = { join: "and", items: [{ field: city, op: "is", value: "Leeds" }] }, leeds = await b.mktSaveAudience({ name: "Leeds", kind: "rules", rules });
        expect(await refused(b.mktDeleteField(city))).toMatchObject({ code: "CRM_INVALID", message: "“City” is used by the audience “Leeds”. Change that first." });
        await b.mktDeleteAudience(leeds);
        const k = await b.mktSaveCampaign(null, { name: "To Leeds", brandId: br, audience: { include: [{ everyone: true }], exclude: [{ rules }] } }, null);
        expect((await refused(b.mktDeleteField(city))).message).toBe("“City” is used by the campaign “To Leeds”. Change that first.");
        await b.mktDeleteCampaign(k.id);
        // in the words of one, too: it would go out with a gap in it
        const inWords: [CampaignPatch, "once" | "template"][] = [[{ subject: "News from {{ city | your studio }}" }, "once"], [{ html: "<p>Hello {{city}}</p>" }, "once"], [{ design: { v: 1, blocks: [{ id: "a", type: "text", html: "<p>In {{city|town}}</p>" }] } }, "template"]];
        for (const [words, kind] of inWords) {
          const w = await b.mktSaveCampaign(null, { name: "In words", kind, ...words }, null);
          expect((await refused(b.mktDeleteField(city))).message).toBe(`“City” is used by the ${kind === "template" ? "template" : "campaign"} “In words”. Change that first.`);
          await b.mktDeleteCampaign(w.id);
        }
        const near = await b.mktSaveCampaign(null, { name: "Only near it", subject: "{{city_hall}} city {city}" }, null);
        await b.mktDeleteField(city);
        expect((await row("ada")).attrs).toEqual({ [plan]: "Gold" });
        expect((await b.mktSetup()).fields.map((f) => f.key)).toEqual([plan]);
        await b.mktDeleteField(city); await b.mktDeleteCampaign(near.id);                        // (gone already: nothing to say)
      });
    });

    describe("bringing people in", () => {
      it("counts who's new, who was here, who agreed and what couldn't be used; blanks erase nothing", async () => {
        const br = await brand(), src = await source(br);
        for (const [label, type] of [["City", "text"], ["Visits", "number"]] as const) await b.mktSaveField({ key: "", label, type });
        expect(await bring(src, [{ email: " Ada@Acme.example ", first: "Ada", last: "Marsh", attrs: { city: "Leeds", visits: 3 }, at: "2025-03-01" }, { email: "bo@acme.example" }, { email: "BO@acme.example", first: "Bo" }, { email: "nope" }, { email: "josé@acme.example" }, { email: "x@placeholder.email" }]))
          .toEqual({ ...NO_COUNTS, added: 2, agreed: 2, notAnAddressOrTwice: 4 });
        expect(await row("ada")).toEqual({ id: expect.any(Number), email: "ada@acme.example", firstName: "Ada", lastName: "Marsh", attrs: { city: "Leeds", visits: 3 }, state: "ok", brands: { [br]: "subscribed" }, stopped: false, noTracking: false, lastSentAt: null, lastOpenAt: null, lastClickAt: null, createdAt: expect.any(String) });
        expect((await row("bo")).firstName).toBe("Bo");
        expect(await bring(src, [{ email: "ada@acme.example", first: "", last: "", attrs: { city: "", visits: 4 } }, { email: "cy@acme.example" }])).toEqual({ ...NO_COUNTS, added: 1, updated: 1, agreed: 1 });
        expect(await row("ada")).toMatchObject({ firstName: "Ada", lastName: "Marsh", attrs: { city: "Leeds", visits: 4 } });
        expect((await b.mktSetup()).sources.find((s) => s.id === src)).toMatchObject({ id: src, kind: "file", means: "people", brandId: br, name: "People.csv", basis: "consent", told: "Ticked the box.", dated: "2026-01-05", rowsTotal: 1000, rowsDone: 8, offAt: null, counts: { added: 3, updated: 1, agreed: 3, saidNo: 0, forgotten: 0, notAnAddressOrTwice: 4 } });
        const { consents } = await b.mktContact(await idOf("ada"));
        expect(consents).toEqual([{ brandId: br, status: "subscribed", how: "import", agreedAt: moment("2025-03-01T00:00:00Z"), at: expect.any(String), source: { id: src, name: "People.csv", basis: "consent", told: "Ticked the box." } }]);
        expect((await b.mktContact(await idOf("bo"))).consents[0]!.agreedAt).toMatch(/^2026-01-05T00:00:00/);      // no date of their own: the file's, which is a day and no moment
        expect((await b.mktSetup()).contacts).toBe(3);
      });
      it("the same piece twice does nothing, and a piece too many says where to go on from", async () => {
        const src = await source(await brand());
        expect(await b.mktImport(src, 0, mail("ada", "bo"))).toMatchObject({ added: 2 });
        expect(await b.mktImport(src, 0, mail("ada", "bo"))).toEqual({ goOnFrom: 2 });
        expect(await b.mktImport(src, 4, mail("eve"))).toEqual({ goOnFrom: 2 });
        expect(await who()).toEqual(["ada", "bo"]);
        expect(await b.mktImport(src, 2, mail("cy"))).toMatchObject({ added: 1 });
        expect((await refused(b.mktImport(src, 3, Array.from({ length: 2001 }, (_, i) => ({ email: `p${i}@acme.example` }))))).code).toBe("CRM_LIMIT");
        expect((await refused(b.mktImport(src + 1000, 0, mail("eve")))).code).toBe("CRM_NOT_FOUND");
        expect((await b.mktSetup()).contacts).toBe(3);
      });
      it("a no never becomes a yes: not by a later file, a hand, a door, or another row of the same file", async () => {
        const br = await brand(), other = await brand("Northwind Clay"), noes = await source(br, { means: "said_no", basis: null, name: "Unsubscribed.csv" });
        expect(await bring(noes, mail("ada"))).toEqual({ ...NO_COUNTS, added: 1, saidNo: 1 });
        expect((await row("ada")).brands).toEqual({ [br]: "unsubscribed", [other]: "unsubscribed" });       // one company: every brand
        const yes = await source(br, { name: "Everybody.csv" }), hand = await source(br, { kind: "hand", name: "Added by hand", rowsTotal: null });
        expect(await bring(yes, [...mail("ada", "bo"), { email: "cy@acme.example" }, { email: "cy@acme.example", no: true }, { email: "di@acme.example", no: true }, { email: "di@acme.example" }])).toEqual({ ...NO_COUNTS, added: 3, updated: 1, agreed: 1, saidNo: 2, notAnAddressOrTwice: 2 });
        await b.mktImport(hand, 0, mail("ada", "cy"));
        for (const n of ["ada", "cy", "di"]) expect([n, (await row(n)).brands[br]]).toEqual([n, "unsubscribed"]);
        expect((await row("bo")).brands).toEqual({ [br]: "subscribed" });
        // somebody who agreed, and says no later
        expect(await bring(noes, mail("bo"))).toEqual({ ...NO_COUNTS, updated: 1, saidNo: 1 });
        expect((await row("bo")).brands[br]).toBe("unsubscribed");
        expect(await b.mktCount(br, EVERYONE)).toMatchObject({ get: 0, out: { unsubscribed: 4 } });
      });
      it("whoever has stopped everything stays stopped, however new a file's or a hand's yes is", async () => {
        const br = await brand(); await bring(await source(br), mail("ada", "bo", "di")); await b.addOptOuts(["ada@acme.example", "cy@acme.example"]); await b.mktSayNo(["di@acme.example"], null);
        const file = await source(br, { name: "Everybody.csv", dated: null }), hand = await source(br, { kind: "hand", name: "A card at the till", rowsTotal: null, dated: null }), now = new Date().toISOString();
        await bring(file, mail("ada", "bo", "cy", "di").map((x) => ({ ...x, at: now }))); await b.mktImport(hand, 0, mail("ada", "cy", "di"));
        // (cy agreed to this brand, as far as the file knows; it's the CRM's list that stops it, and nobody can be written to past that)
        for (const n of ["ada", "cy", "di"]) expect([n, (await row(n)).stopped]).toEqual([n, true]);
        expect(await who({ show: "can_get", brandId: br })).toEqual(["bo"]); expect(await who({ show: "said_no", brandId: br })).toEqual(["ada", "cy", "di"]);
        expect(await b.mktCount(br, EVERYONE)).toMatchObject({ get: 1, out: { unsubscribed: 3 } });
      });
      it("one company: a no goes for a brand that comes later, too, until they say yes themselves", async () => {
        const one = await brand("One"); await bring(await source(one), mail("ada", "bo")); await b.mktSayNo(["ada@acme.example"], one);
        const two = await brand("Two");
        expect(await bring(await source(two, { name: "Two.csv" }), mail("ada", "bo"))).toEqual({ ...NO_COUNTS, updated: 2, agreed: 1 });
        expect([(await row("ada")).brands, (await row("bo")).brands]).toEqual([{ [one]: "unsubscribed", [two]: "unsubscribed" }, { [one]: "subscribed", [two]: "subscribed" }]);
        expect(await b.mktCount(two, EVERYONE)).toMatchObject({ get: 1, out: { unsubscribed: 1 } });
      });
      it("two companies: a no is only for the brand it was said to", async () => {
        const one = await brand("One"), two = await brand("Two");
        await b.mktSavePeople({ writers: [], senders: [], oneCompany: false });
        await bring(await source(two), mail("ada"));
        await bring(await source(one, { means: "said_no", basis: null }), mail("ada"));
        expect((await row("ada")).brands).toEqual({ [one]: "unsubscribed", [two]: "subscribed" });
      });
      it("not sure they agreed: they're here, and nobody writes to them; never: nobody ever does; seen: only whoever's here", async () => {
        const br = await brand();
        expect(await bring(await source(br, { basis: null }), mail("ada"))).toEqual({ ...NO_COUNTS, added: 1 });
        expect((await row("ada")).brands).toEqual({});
        await bring(await source(br), mail("bo", "cy"));
        expect(await bring(await source(null, { means: "never", basis: null }), mail("bo", "di"))).toMatchObject({ added: 1, updated: 1, agreed: 0 });
        expect([(await row("bo")).state, (await row("di")).state]).toEqual(["blocked", "blocked"]);
        const seen = await source(null, { means: "seen", basis: null });
        expect(await bring(seen, [{ email: "cy@acme.example", at: "2026-02-03" }, { email: "new@acme.example", at: "2026-02-03" }])).toMatchObject({ added: 0, updated: 1, agreed: 0, saidNo: 0 });
        await bring(seen, [{ email: "cy@acme.example", at: "2025-01-01" }]);
        expect((await row("cy")).lastClickAt).toMatch(/^2026-02-03/);
        expect(await who()).toEqual(["ada", "bo", "cy", "di"]);
        expect(await b.mktCount(br, EVERYONE)).toMatchObject({ get: 1, out: { never_agreed: 1, blocked: 2 } });
      });
      it("whoever is never to be written to isn't at any address they've had, before it or since", async () => {
        const br = await brand(); await bring(await source(br), mail("ada", "bo", "cy")); await bring(await source(br, { name: "Moved.csv" }), [{ email: "ada.new@acme.example", was: "ada@acme.example" }, { email: "bo.new@acme.example", was: "bo@acme.example" }]);
        expect(await who({ show: "can_get", brandId: br })).toEqual(["ada.new", "bo.new", "cy"]);
        await bring(await source(null, { name: "Never.csv", means: "never", basis: null }), mail("ada", "bo.new")); await bring(await source(br, { name: "Later.csv" }), mail("ada", "ada.new", "bo", "bo.new"));
        expect([(await row("ada.new")).state, (await row("bo.new")).state]).toEqual(["blocked", "blocked"]); expect(await who({ show: "can_get", brandId: br })).toEqual(["cy"]);
      });
      it("a new address takes the no with it, and the old one stops", async () => {
        const br = await brand(), src = await source(br);
        await bring(src, mail("old", "older"));
        await b.mktSayNo(["old@acme.example"], br);
        await bring(src, [{ email: "new@acme.example", was: "old@acme.example" }, { email: "newer@acme.example", was: "older@acme.example" }]);
        expect([await row("old"), await row("new"), await row("older"), await row("newer")].map((c) => [c.state, c.brands[br]])).toEqual([["moved", "unsubscribed"], ["ok", "unsubscribed"], ["moved", "subscribed"], ["ok", "subscribed"]]);
        expect(await b.mktCount(br, EVERYONE)).toMatchObject({ get: 1, out: { unsubscribed: 1, moved: 2 } });
      });
      it("and everything else about them: their lists, name and fields. A no said at either address is a no at both", async () => {
        const br = await brand(), src = await source(br), list = await b.mktSaveAudience({ name: "Guests", kind: "list", rules: null });
        for (const [label, type] of [["City", "text"], ["Visits", "number"]] as const) await b.mktSaveField({ key: "", label, type });
        await bring(src, [{ email: "old@acme.example", first: "Ada", last: "Marsh", attrs: { city: "Leeds", visits: 3 } }]);
        const old = await idOf("old"); await b.mktChangeList(list, { add: [old] }); await b.mktSaveContact(old, { noTracking: true }); await hands.seen(old, { opened: "2026-02-03T10:00:00.000Z" });
        const moved: ImportRow[] = [{ email: "new@acme.example", was: "old@acme.example", attrs: { visits: 4 } }];
        expect(await bring(src, [...moved, ...moved])).toEqual({ ...NO_COUNTS, added: 1, agreed: 1, notAnAddressOrTwice: 1 });
        expect(await row("new")).toMatchObject({ state: "ok", firstName: "Ada", lastName: "Marsh", attrs: { city: "Leeds", visits: 4 }, noTracking: true, lastOpenAt: moment("2026-02-03T10:00:00Z"), brands: { [br]: "subscribed" } });
        expect([await who({ audience: list }), await who({ show: "cant_reach" })]).toEqual([["new"], ["old"]]);
        expect((await b.mktContact(await idOf("new"))).log.map((l) => l.what)).toContain("changed address");
        // on two lines of a file, or told every night, it's done once
        await b.mktSaveContact(await idOf("new"), { firstName: "Adele" }); await bring(src, moved);
        expect([(await row("new")).firstName, (await b.mktContact(await idOf("new"))).log.filter((l) => l.what === "changed address")]).toEqual(["Adele", [expect.anything()]]);
        expect(await b.mktChangeList(list, { remove: [await idOf("new")], addEmails: ["old@acme.example"] })).toMatchObject({ unknown: [] });
        // a press of Unsubscribe in an email that went to the old address
        await b.mktSayNo(["old@acme.example"], br);
        expect((await row("new")).brands).toEqual({ [br]: "unsubscribed" });
        // and back to the old one: the no is still theirs
        await bring(src, [{ email: "old@acme.example", was: "new@acme.example" }]);
        expect([await row("old"), await row("new")].map((c) => [c.state, c.brands[br]])).toEqual([["ok", "unsubscribed"], ["moved", "unsubscribed"]]);
      });
      it("keeps a value only as its column's kind, however it was written, and says so where somebody types it", async () => {
        const br = await brand(), src = await source(br); let i = 0;
        for (const [label, type] of [["City", "text"], ["Visits", "number"], ["Joined", "date"], ["Member", "checkbox"]] as const) await b.mktSaveField({ key: "", label, type });
        const kept = async (attrs: Record<string, unknown>) => { const n = `v${++i}`; await bring(src, [{ email: `${n}@acme.example`, attrs: attrs as ImportRow["attrs"] }]); return (await row(n)).attrs; };
        expect(await kept({ city: "  Leeds  ", visits: "1,234.5", joined: "2026-03-31T10:00:00Z", member: "Yes", nothing: "x" })).toEqual({ city: "Leeds", visits: 1234.5, joined: "2026-03-31", member: true });
        expect(await kept({ city: " ", visits: "lots", joined: "2026-02-30", member: "maybe" })).toEqual({});
        expect(await kept({ city: 7, visits: " -0.5 ", joined: "31/03/2026", member: 0 })).toEqual({ city: "7", visits: -0.5, member: false });
        expect(await kept({ city: "x".repeat(600), visits: "0.1234567", joined: "2024-02-29", member: false })).toEqual({ city: "x".repeat(500), visits: 0.123457, joined: "2024-02-29", member: false });
        expect(await kept({ city: null, visits: "1e5", joined: "2026-3-1", member: "" })).toEqual({});
        const one = await idOf("v1"), was = await row("v1");
        for (const [attrs, message] of [[{ visits: "lots" }, "“Visits” takes a number."], [{ joined: "31/03/2026" }, "“Joined” takes a day, like 2026-03-31."], [{ member: "maybe" }, "“Member” takes yes or no."]] as const) expect(await refused(b.mktSaveContact(one, { firstName: "Changed", attrs }))).toMatchObject({ code: "CRM_INVALID", message });
        expect(await row("v1")).toEqual(was);
        await b.mktSaveContact(one, { firstName: "  Ada \t Jane ", attrs: { visits: " 12 ", member: "", joined: null, nowhere: "x" } });
        expect(await row("v1")).toMatchObject({ firstName: "Ada Jane", attrs: { city: "Leeds", visits: 12 } }); expect(Object.keys((await row("v1")).attrs).sort()).toEqual(["city", "visits"]);
      });
      it("a file can put everybody in it on a list", async () => {
        const br = await brand(), list = await b.mktSaveAudience({ name: "Guests", kind: "list", rules: null });
        await bring(await source(br), mail("ada"));
        await bring(await source(br, { audienceId: list }), mail("ada", "bo"));
        expect(await who({ audience: list })).toEqual(["ada", "bo"]);
        expect((await b.mktSetup()).audiences).toMatchObject([{ id: list, name: "Guests", kind: "list", rules: null, people: 2 }]);
      });
      it("taken back: the yeses it gave go, the people and every no stay, and it can't go on", async () => {
        const br = await brand(), good = await source(br, { name: "Good.csv" }), wrong = await source(br, { name: "Wrong.csv" });
        await bring(good, mail("ada")); await bring(wrong, [...mail("ada", "bo", "cy"), { email: "di@acme.example", no: true }]);
        await b.mktSayNo(["cy@acme.example"], br);
        expect(await b.mktUndoSource(wrong)).toBe(1);
        expect([await row("ada"), await row("bo"), await row("cy"), await row("di")].map((c) => c.brands[br] ?? null)).toEqual(["subscribed", null, "unsubscribed", "unsubscribed"]);
        expect((await b.mktSetup()).sources.find((s) => s.id === wrong)!.offAt).toEqual(expect.any(String));
        expect((await refused(b.mktUndoSource(wrong))).code).toBe("CRM_NOT_FOUND");
        expect((await refused(b.mktImport(wrong, 4, mail("eve")))).code).toBe("CRM_NOT_FOUND");
      });
      it("taken back by whoever may only write: their own, while it's half in and holding things up", async () => {
        const br = await brand(), ours = await source(br, { rowsTotal: 2 }); await bring(ours, mail("ada")); await rights("write");
        const theirs = await as((c) => c.mktNewSource({ kind: "file", means: "people", brandId: br, name: "Theirs.csv", basis: "consent", told: "", dated: null, rowsTotal: 2 })), back = (id: number) => as((c) => c.mktUndoSource(id));
        await as((c) => c.mktImport(theirs, 0, mail("bo"))); expect((await refused(back(ours))).message).toBe("Only an owner or admin can do that."); expect(await back(theirs)).toBe(1); expect((await row("bo")).brands).toEqual({});
        const whole = await as((c) => c.mktNewSource({ kind: "file", means: "people", brandId: br, name: "Whole.csv", basis: "consent", told: "", dated: null, rowsTotal: 1 })); await as((c) => c.mktImport(whole, 0, mail("cy"))); expect((await refused(back(whole))).code).toBe("CRM_FORBIDDEN");
      });
      it("another system's door: a secret that's told once, and shut for good", async () => {
        const br = await brand(), d = await b.mktNewDoor({ brandId: br, name: "Booking system", basis: "soft_opt_in", told: "Told at the till." });
        expect(d).toEqual({ id: expect.any(Number), secret: expect.stringMatching(/^\S{24,}$/) });
        const again = await b.mktNewDoor({ brandId: br, name: "Shop", basis: "consent", told: "" });
        expect(again.secret).not.toBe(d.secret);
        const setup = await b.mktSetup(), s = setup.sources.find((x) => x.id === d.id)!;
        expect(s).toMatchObject({ kind: "door", means: "people", brandId: br, name: "Booking system", basis: "soft_opt_in", told: "Told at the till.", rowsTotal: null, offAt: null });
        expect(JSON.stringify(setup)).not.toContain(d.secret);
        expect((await refused(b.mktImport(d.id, 0, mail("ada")))).code).toBe("CRM_NOT_FOUND");       // a door is a door
        await b.mktCloseDoor(d.id);
        expect((await b.mktSetup()).sources.find((x) => x.id === d.id)!.offAt).toEqual(expect.any(String));
        expect((await b.mktSetup()).sources.map((x) => x.id)).toEqual([again.id, d.id]);              // newest first
      });
      it("a hundred newer files don't push an open door, or a file that's half in, off the list", async () => {
        const br = await brand(), { id: door } = await b.mktNewDoor({ brandId: br, name: "Shop", basis: "consent", told: "" }), half = await source(br, { name: "Half.csv", rowsTotal: 2 }), shut = await b.mktNewDoor({ brandId: br, name: "Old shop", basis: "consent", told: "" });
        await b.mktCloseDoor(shut.id); let last = 0; for (let i = 0; i < 100; i++) { last = await source(br, { name: `Daily ${i}.csv`, rowsTotal: 1 }); await bring(last, mail("ada"), 0); }
        const ids = (await b.mktSetup()).sources.map((s) => s.id); expect(ids).toHaveLength(100); expect(ids).toEqual([...ids].sort((x, y) => y - x));
        expect([ids[0], ids.includes(door), ids.includes(half), ids.includes(shut.id)]).toEqual([last, true, true, false]);
      });
      it("a file says which brand it's for, and has a name", async () => {
        const br = await brand(), rules = await b.mktSaveAudience({ name: "Adas", kind: "rules", rules: { join: "and", items: [{ field: "email", op: "contains", value: "ada" }] } }), gone = await brand("Gone"); await b.mktSaveBrand(gone, { archived: true });
        const bad: [() => Promise<unknown>, string, string][] = [
          [() => source(null), "CRM_INVALID", "Choose the brand they’re for."], [() => source(null, { means: "said_no" }), "CRM_INVALID", "Choose the brand they’re for."], [() => source(br + 1000), "CRM_NOT_FOUND", "That brand isn’t here any more."], [() => source(gone), "CRM_NOT_FOUND", "That brand isn’t here any more."],
          [() => source(br, { name: " " }), "CRM_REQUIRED", "Give the file a name."], [() => source(br, { kind: "hand", name: "" }), "CRM_REQUIRED", "Give the list a name."], [() => source(br, { audienceId: 99_999 }), "CRM_NOT_FOUND", "That list isn’t here any more."], [() => source(br, { audienceId: rules }), "CRM_NOT_FOUND", "That list isn’t here any more."],
          [() => source(br, { dated: "2099-01-01" }), "CRM_INVALID", "Choose a day that has been."], [() => source(br, { dated: "2026-02-30" }), "CRM_INVALID", "Choose a day that has been."], [() => source(br, { told: "x".repeat(2001) }), "CRM_INVALID", "Keep what they were told under 2,000 letters."], [() => source(br, { rowsTotal: 0 }), "CRM_INVALID", "There’s nobody in that file."],
          [() => b.mktNewDoor({ brandId: gone, name: "Shop", basis: "consent", told: "" }), "CRM_NOT_FOUND", "That brand isn’t here any more."], [() => b.mktNewDoor({ brandId: br, name: " ", basis: "consent", told: "" }), "CRM_REQUIRED", "Give the system a name."], [() => b.mktNewDoor({ brandId: br, name: "Shop", basis: null as never, told: "" }), "CRM_INVALID", "Say why these people may be written to."],
        ];
        for (const [p, code, message] of bad) expect(await refused(p())).toMatchObject({ code, message });
        expect((await b.mktSetup()).sources).toEqual([]);
        // only a yes has a reason
        const no = await source(br, { means: "said_no", basis: "consent" }); expect((await b.mktSetup()).sources.find((s) => s.id === no)!.basis).toBeNull();
      });
    });

    describe("people", () => {
      it("come newest first, a hundred at a time, each once, with how many there are beside the first", async () => {
        const src = await source(await brand());
        await bring(src, Array.from({ length: 230 }, (_, i) => ({ email: `p${String(i).padStart(3, "0")}@acme.example` })));
        const first = await b.mktContacts({});
        expect([first.rows.length, first.total]).toEqual([100, 230]);
        const second = await b.mktContacts({ after: first.rows[99]!.id });
        expect([second.rows.length, second.total]).toEqual([100, null]);
        const all = await everybody();
        expect(all.map((c) => c.id)).toEqual([...all.map((c) => c.id)].sort((x, y) => y - x));
        expect(new Set(all.map((c) => c.id)).size).toBe(230);
        expect((await b.mktContacts({ limit: 20 })).rows.map((c) => c.id)).toEqual(all.slice(0, 20).map((c) => c.id));
      });
      it("are found by name or address, whatever the capitals and accents, and nothing typed is a pattern", async () => {
        await bring(await source(await brand()), [{ email: "zoe.marsh@acme.example", first: "Zoë", last: "Marsh" }, { email: "bo_b@acme.example", first: "Bo", last: "100%" }, { email: "boxb@acme.example", first: "Cy", last: "O’Brien" }]);
        const find = async (q: string) => sorted((await b.mktContacts({ find: q })).rows.map((c) => c.firstName));
        expect([await find("zoe"), await find("ZOË"), await find(" marsh "), await find("zoe marsh"), await find("acme.example")]).toEqual([["Zoë"], ["Zoë"], ["Zoë"], ["Zoë"], ["Bo", "Cy", "Zoë"]]);
        expect([await find("bo_b"), await find("%"), await find("nobody"), await find("'")]).toEqual([["Bo"], ["Bo"], [], []]);
        expect((await b.mktContacts({ find: "zoe" })).total).toBe(1);
      });
      it("who can get it, said no, never said and can't be reached, for one brand and for any", async () => {
        const one = await brand("One"), two = await brand("Two");
        await b.mktSavePeople({ writers: [], senders: [], oneCompany: false });
        await bring(await source(one), mail("ada", "bo", "cy", "di")); await bring(await source(two), mail("bo", "eve")); await bring(await source(one, { basis: null }), mail("fay"));
        await b.mktSayNo(["bo@acme.example"], one); await b.mktSayNo(["cy@acme.example"], null); await bring(await source(null, { means: "never", basis: null }), mail("di"));
        const show = async (s: "can_get" | "said_no" | "never_said" | "cant_reach", brandId: number | null = null) => { const rows = await who({ show: s, brandId }); expect((await b.mktContacts({ show: s, brandId })).total, s).toBe(rows.length); return rows; };
        expect({ get: await show("can_get", one), no: await show("said_no", one), never: await show("never_said", one), cant: await show("cant_reach", one) }).toEqual({ get: ["ada"], no: ["bo", "cy"], never: ["eve", "fay"], cant: ["di"] });
        expect({ get: await show("can_get"), no: await show("said_no"), never: await show("never_said") }).toEqual({ get: ["ada", "bo", "eve"], no: ["bo", "cy"], never: ["fay"] });
        expect(await who()).toEqual(["ada", "bo", "cy", "di", "eve", "fay"]);
        await hands.bounced("eve@acme.example");
        expect([await show("cant_reach"), await show("can_get"), await row("eve")]).toEqual([["di", "eve"], ["ada", "bo"], expect.objectContaining({ state: "bounced", stopped: false })]);
        // a brand that's been put away is nobody's to get or to refuse, unless it's asked about
        await b.mktSaveBrand(two, { archived: true });
        expect([await show("can_get"), await show("never_said"), await show("can_get", two)]).toEqual([["ada"], ["eve", "fay"], ["bo"]]);
        expect([await refused(b.mktContacts({ show: "everyone" as never })), await refused(b.mktContacts({ audience: 99_999 })), await refused(b.mktContacts({ brandId: 99_999 }))].map((e) => [e.code, e.message])).toEqual([["CRM_INVALID", "That can’t be shown."], ["CRM_NOT_FOUND", "That audience isn’t here any more."], ["CRM_NOT_FOUND", "That brand isn’t here any more."]]);
      });
      it("one of them: names and fields change, an address or a yes can't, and a blank takes a value away", async () => {
        const br = await brand(), src = await source(br); await bring(src, [{ email: "ada@acme.example", first: "Ada", attrs: {} }]);
        for (const [label, type] of [["City", "text"], ["Visits", "number"]] as const) await b.mktSaveField({ key: "", label, type });
        const ada = await idOf("ada");
        await b.mktSaveContact(ada, { firstName: " Ada ", lastName: "Marsh", attrs: { city: "Leeds", visits: 4 }, noTracking: true });
        await b.mktSaveContact(ada, { attrs: { visits: null }, ...({ email: "eve@acme.example", state: "bounced", brands: {}, stopped: true } as object) });
        expect(await row("ada")).toMatchObject({ email: "ada@acme.example", firstName: "Ada", lastName: "Marsh", attrs: { city: "Leeds" }, noTracking: true, state: "ok", stopped: false, brands: { [br]: "subscribed" } });
        expect("visits" in (await row("ada")).attrs).toBe(false);
        for (const call of [b.mktContact(ada + 1000), b.mktSaveContact(ada + 1000, { firstName: "x" }), b.mktForget(ada + 1000)]) expect((await refused(call)).code).toBe("CRM_NOT_FOUND");
      });
      it("a no said here: to one brand or to everything, by whoever we have or don't, and it says who wrote it down", async () => {
        const one = await brand("One"), two = await brand("Two"); await bring(await source(one), mail("ada", "bo"));
        // what isn't an address is left out, and isn't counted: whoever asked can see that one of theirs wasn't written down
        expect(await b.mktSayNo([" nobody ", "“bo@acme.example”", "josé@acme.example", ""], one)).toBe(0); expect((await row("bo")).brands[one]).toBe("subscribed");
        expect(await b.mktSayNo([" ADA@acme.example ", "ada@acme.example", "", "nobody", "new@acme.example"], one)).toBe(2);
        expect([await row("ada"), await row("new")].map((c) => [c.brands[one], c.stopped])).toEqual([["unsubscribed", false], ["unsubscribed", false]]);
        await b.mktSayNo(["bo@acme.example"], null);
        expect(await row("bo")).toMatchObject({ stopped: true, state: "ok" });
        expect(await b.mktCount(two, EVERYONE)).toMatchObject({ get: 0 });
        const me = (await b.boot(ws)).me.id, d = await b.mktContact(await idOf("ada"));
        expect(d.consents.find((c) => c.brandId === one)).toMatchObject({ status: "unsubscribed", how: "hand", agreedAt: expect.stringMatching(/^2026-01-05T00:00:00/) });
        expect(d.log).toEqual(expect.arrayContaining([{ at: expect.any(String), what: "said no", by: me, brandId: one }]));
        await b.mktSayNo(["ada@acme.example"], one);
        expect((await b.mktContact(await idOf("ada"))).log.filter((l) => l.what === "said no" && l.brandId === one)).toHaveLength(1);
        expect((await refused(b.mktSayNo(Array.from({ length: 1001 }, (_, i) => `p${i}@acme.example`), one))).code).toBe("CRM_LIMIT");
        expect((await refused(b.mktSayNo(["ada@acme.example"], one + 1000))).code).toBe("CRM_NOT_FOUND");
      });
      it("forgotten: gone everywhere, and no later file brings them back", async () => {
        const br = await brand(), src = await source(br), list = await b.mktSaveAudience({ name: "All", kind: "list", rules: null });
        await bring(src, mail("ada", "bo")); const ada = await idOf("ada"); await b.mktChangeList(list, { add: [ada] });
        await b.mktForget(ada);
        expect(await who()).toEqual(["bo"]);
        expect((await refused(b.mktContact(ada))).code).toBe("CRM_NOT_FOUND");
        expect((await b.mktSetup()).audiences[0]!.people).toBe(0);
        expect(await bring(src, mail("ada", "cy"))).toEqual({ ...NO_COUNTS, added: 1, agreed: 1, forgotten: 1 });
        expect(await who()).toEqual(["bo", "cy"]);
        // nor at the newer address a file gives them
        expect(await bring(src, [{ email: "ada.new@acme.example", was: "ada@acme.example" }])).toEqual({ ...NO_COUNTS, forgotten: 1 });
        expect(await who()).toEqual(["bo", "cy"]);
      });
      it("forgotten with every address they've had, and not left on a list of people who said no", async () => {
        const br = await brand(), src = await source(br); await bring(src, mail("old", "bo")); await b.mktSayNo(["old@acme.example"], null); await bring(src, [{ email: "new@acme.example", was: "old@acme.example" }]);
        await b.mktForget(await idOf("new"));
        expect(await who()).toEqual(["bo"]);
        expect((await b.optOuts()).map((o) => o.email)).toEqual([]);
        expect(await bring(src, mail("old", "new"))).toEqual({ ...NO_COUNTS, forgotten: 2 });
      });
      it("forgotten after a no: a file that has them at a newer address doesn't get past it, nor the file after that", async () => {
        const br = await brand(); await bring(await source(br), mail("ada", "bo", "cy")); await b.mktSayNo(["ada@acme.example"], br); for (const n of ["ada", "cy"]) await b.mktForget(await idOf(n));
        expect(await bring(await source(br, { name: "Later.csv" }), [{ email: "ada.new@acme.example", was: "ada@acme.example" }, { email: "cy.new@acme.example", was: "cy@acme.example" }])).toEqual({ ...NO_COUNTS, forgotten: 2 });
        expect(await who()).toEqual(["bo"]);
        // (that one doesn't say where they were before: cy never said no, and it's all anybody can know of them)
        await bring(await source(br, { name: "Later still.csv" }), mail("ada.new", "cy.new"));
        expect(await who({ show: "can_get", brandId: br })).toEqual(["bo", "cy.new"]); expect(await b.mktCount(br, EVERYONE)).toMatchObject({ get: 2, out: { unsubscribed: 1 } });
      });
      it("a no that comes for somebody after they've been forgotten counts too, wherever they turn up", async () => {
        const br = await brand(); await bring(await source(br), mail("ada", "bo", "cy")); for (const n of ["ada", "bo"]) await b.mktForget(await idOf(n));
        expect(await bring(await source(br, { name: "Unsubscribed.csv", means: "said_no", basis: null }), mail("ada"))).toEqual({ ...NO_COUNTS, forgotten: 1 });
        expect(await bring(await source(null, { name: "Never.csv", means: "never", basis: null }), mail("bo"))).toEqual({ ...NO_COUNTS, forgotten: 1 });
        await bring(await source(br, { name: "Moved.csv" }), [{ email: "ada.new@acme.example", was: "ada@acme.example" }, { email: "bo.new@acme.example", was: "bo@acme.example" }]);
        await bring(await source(br, { name: "Later.csv" }), mail("ada.new", "bo.new"));
        expect(await who({ show: "can_get", brandId: br })).toEqual(["cy"]); expect(await b.mktCount(br, EVERYONE)).toMatchObject({ get: 1, out: { unsubscribed: 2 } });
      });
      it("whoever the CRM may not write to can't be written to at a newer address either", async () => {
        const br = await brand(); await bring(await source(br), mail("ada", "bo")); await b.addOptOuts(["ada@acme.example"]); await hands.bounced("bo@acme.example");
        await bring(await source(br, { name: "Moved.csv" }), [{ email: "ada.new@acme.example", was: "ada@acme.example" }, { email: "bo.new@acme.example", was: "bo@acme.example" }]);
        // (an address that failed says nothing about the one after it)
        expect([(await row("ada.new")).stopped, (await row("bo.new")).stopped]).toEqual([true, false]); expect(await who({ show: "can_get", brandId: br })).toEqual(["bo.new"]);
        expect((await b.optOuts()).map((o) => o.email)).toEqual(expect.arrayContaining(["ada@acme.example", "ada.new@acme.example"]));
      });
      it("their address changed before anybody here had heard of the old one: a no that comes later in its name is theirs, and a file that still has it brings nobody back", async () => {
        const br = await brand(); await bring(await source(br), [{ email: "ada.new@acme.example", was: "ada@acme.example" }, ...mail("bo")]); expect(await who({ show: "can_get", brandId: br })).toEqual(["ada.new", "bo"]);
        await bring(await source(br, { name: "Older.csv" }), mail("ada", "bo")); expect(await who({ show: "can_get", brandId: br })).toEqual(["ada.new", "bo"]);
        await bring(await source(br, { name: "Unsubscribed.csv", means: "said_no", basis: null }), mail("ada")); expect(await who({ show: "can_get", brandId: br })).toEqual(["bo"]);
      });
      it("two people here turn out to be one, in the same file: a no from either is theirs, and so is being on the CRM's list, whichever address it has", async () => {
        const br = await brand(); await bring(await source(br), mail("a1", "a2", "b1", "yes")); await b.mktSayNo(["a1@acme.example"], br);
        await bring(await source(br, { name: "Moved.csv" }), [{ email: "a@acme.example", was: "a1@acme.example" }, { email: "a@acme.example", was: "a2@acme.example" }]); expect(await who({ show: "can_get", brandId: br })).toEqual(["b1", "yes"]);
        // (nobody had said that b2 may be written to, when the address before it went on that list)
        await bring(await source(br, { name: "No basis.csv", basis: null }), [{ email: "b2@acme.example", was: "b1@acme.example" }]); await b.addOptOuts(["b1@acme.example"]);
        await bring(await source(br, { name: "Later.csv" }), [{ email: "b3@acme.example", was: "b2@acme.example" }, ...mail("b2")]); expect(await who({ show: "can_get", brandId: br })).toEqual(["yes"]);
        expect((await b.optOuts()).map((o) => o.email)).toEqual(expect.arrayContaining(["b1@acme.example", "b3@acme.example"]));
      });
      it("one company: whoever unsubscribed from all of it and came back to one brand isn't on the next brand that's made", async () => {
        const one = await brand("One"); await bring(await source(one), mail("ada", "bo")); await b.mktSayNo(["ada@acme.example"], one); await hands.yes(await idOf("ada"), one);
        const two = await brand("Two"); await b.mktSayNo(["ada@acme.example"], two); await hands.yes(await idOf("ada"), one);
        const three = await brand("Three"); await bring(await source(three, { name: "Three.csv" }), mail("ada", "bo")); expect([await who({ show: "can_get", brandId: one }), await who({ show: "can_get", brandId: three })]).toEqual([["ada", "bo"], ["bo"]]);
      });
      it("a no at an old address gives way to a yes they gave themselves since, at the new one, and to nothing else", async () => {
        const br = await brand(); await bring(await source(br), mail("ada", "ada.new", "bo", "bo.new")); await hands.yes(await idOf("bo.new"), br); await b.mktSayNo(["ada@acme.example", "bo@acme.example"], br); await hands.yes(await idOf("ada.new"), br);
        await bring(await source(br, { name: "Moved.csv" }), [{ email: "ada.new@acme.example", was: "ada@acme.example" }, { email: "bo.new@acme.example", was: "bo@acme.example" }]);
        expect(await Promise.all(["ada", "ada.new", "bo", "bo.new"].map(async (n) => (await row(n)).brands[br]))).toEqual(["unsubscribed", "subscribed", "unsubscribed", "unsubscribed"]);      // (bo's yes came first)
        expect(await who({ show: "can_get", brandId: br })).toEqual(["ada.new"]);
      });
      it("somebody who's in the CRM as well is forgotten there, and goes from here with it", async () => {
        const { objects, attributes } = await b.boot(ws), people = objects.find((o) => o.slug === "people")!, attr = (slug: string) => attributes.find((a) => a.objectId === people.id && a.slug === slug)!.id;
        const br = await brand(); await bring(await source(br), mail("ada", "bo"));
        const { saved: [p] } = await b.saveRecords(people.id, [{ values: { [attr("name")]: { first: "Ada", last: "Marsh", full: "Ada Marsh" }, [attr("email_addresses")]: ["ada@acme.example"] } }]);
        expect(await refused(b.mktForget(await idOf("ada")))).toMatchObject({ code: "CRM_RULE", message: "They’re in the CRM too, as “Ada Marsh”. Forget them there, and they’re forgotten here as well." });
        await (at.forget ? at.forget(p!) : b.forgetPerson(p!.id, p!.name));
        expect(await who()).toEqual(["bo"]);
      });
      it("taken off the CRM's list of people not to email, their no to newsletters stays: only they can change that", async () => {
        const one = await brand("One"), two = await brand("Two"); await bring(await source(one), mail("ada", "bo")); await b.addOptOuts(["ada@acme.example"]);
        expect(await row("ada")).toMatchObject({ stopped: true, brands: { [one]: "subscribed" } });
        await b.removeOptOut("ada@acme.example");
        expect(await row("ada")).toMatchObject({ stopped: false, brands: { [one]: "unsubscribed", [two]: "unsubscribed" } });
        expect(await b.mktCount(one, EVERYONE)).toMatchObject({ get: 1, out: { unsubscribed: 1 } });
      });
      it("whoever goes on that list gets nothing at their newer address either, and a no to everything is to the companies they're with", async () => {
        const one = await brand("One"), two = await brand("Two"); await bring(await source(one), mail("ada", "bo")); await bring(await source(one, { name: "Moved.csv" }), [{ email: "ada.new@acme.example", was: "ada@acme.example" }]);
        expect(await who({ show: "can_get", brandId: one })).toEqual(["ada.new", "bo"]); await b.addOptOuts(["ada@acme.example"]);
        expect(await who({ show: "can_get", brandId: one })).toEqual(["bo"]); expect((await row("ada.new")).brands).toEqual({ [one]: "unsubscribed", [two]: "unsubscribed" });
        await b.mktSavePeople({ writers: [], senders: [], oneCompany: false }); await b.mktSayNo(["bo@acme.example"], null); expect(await row("bo")).toMatchObject({ stopped: true, brands: { [one]: "unsubscribed" } }); expect((await row("bo")).brands).not.toHaveProperty(String(two));
      });
      it("a yes they gave themselves after they were put on it is for that brand alone, once they're off it", async () => {
        const one = await brand("One"), two = await brand("Two"); for (const br of [one, two]) await bring(await source(br, { name: `${br}.csv` }), mail("ada", "bo"));
        const get = async () => [await who({ show: "can_get", brandId: one }), await who({ show: "can_get", brandId: two })];
        await b.addOptOuts(["ada@acme.example"]); await hands.yes(await idOf("ada"), one); expect(await get()).toEqual([["ada", "bo"], ["bo"]]);
        await b.removeOptOut("ada@acme.example"); expect(await get()).toEqual([["ada", "bo"], ["bo"]]); expect((await row("ada")).brands).toEqual({ [one]: "subscribed", [two]: "unsubscribed" });
        // (and one from before it isn't a yes any more)
        await hands.yes(await idOf("bo"), one); await b.addOptOuts(["bo@acme.example"]); await b.removeOptOut("bo@acme.example"); expect(await get()).toEqual([["ada"], []]);
      });
      it("an address that failed works again once it's off that list, and that was never a no", async () => {
        const one = await brand("One"); await bring(await source(one), mail("ada", "bo")); await hands.bounced("ada@acme.example");
        expect([(await row("ada")).state, await b.mktCount(one, EVERYONE)]).toMatchObject(["bounced", { get: 1, out: { bounced: 1 } }]);
        await b.removeOptOut("ada@acme.example");
        expect(await row("ada")).toMatchObject({ state: "ok", stopped: false, brands: { [one]: "subscribed" } }); expect(await b.mktCount(one, EVERYONE)).toMatchObject({ get: 2 });
      });
      it("a download has everybody, or everybody who said no, in pieces that join up, and it's written down", async () => {
        const one = await brand("One"); await bring(await source(one), mail("ada", "bo", "cy")); await b.mktSayNo(["bo@acme.example"], one); await b.mktSayNo(["cy@acme.example"], null);
        const all = await b.mktExportContacts("all", null);
        expect(all.map((c) => c.id)).toEqual([...all.map((c) => c.id)].sort((x, y) => y - x));
        expect(all).toEqual(await everybody());
        expect(await b.mktExportContacts("all", all[0]!.id)).toEqual(all.slice(1));
        expect(sorted((await b.mktExportContacts("said_no", null)).map((c) => c.email))).toEqual(["bo@acme.example", "cy@acme.example"]);
        expect(await b.mktExportContacts("all", all[2]!.id)).toEqual([]);
        expect(await refused(b.mktExportContacts("everything" as never, null))).toMatchObject({ code: "CRM_INVALID", message: "That can’t be downloaded." });
        // everybody once, at the address they have now. A no goes out at the old one as well: wherever the file goes next, somebody may still have them under that
        await bring(await source(one), [{ email: "ada.new@acme.example", was: "ada@acme.example" }, { email: "bo.new@acme.example", was: "bo@acme.example" }]); const out = async (what: "all" | "said_no") => sorted((await b.mktExportContacts(what, null)).map((c) => c.email.split("@")[0]!));
        expect([await out("all"), await out("said_no")]).toEqual([["ada.new", "bo.new", "cy"], ["bo", "bo.new", "cy"]]);
      });
      it("only they can turn a no back into a yes, and theirs counts everywhere until they say no again", async () => {
        const one = await brand("One"), two = await brand("Two"); await bring(await source(one), mail("ada", "bo", "cy")); const [ada, bo, cy] = [await idOf("ada"), await idOf("bo"), await idOf("cy")];
        const now = async (n: string) => { const c = await row(n); return [c.state, c.stopped, c.brands[one] ?? null, c.brands[two] ?? null, (await who({ show: "can_get", brandId: one })).includes(n)]; };
        await b.mktSayNo(["ada@acme.example"], null); expect(await now("ada")).toEqual(["ok", true, "unsubscribed", "unsubscribed", false]);
        await hands.yes(ada, one); expect(await now("ada")).toEqual(["ok", false, "subscribed", "unsubscribed", true]);
        expect((await b.mktContact(ada)).consents.find((c) => c.brandId === one)).toMatchObject({ status: "subscribed", how: "page", agreedAt: expect.any(String), source: null });
        await b.removeOptOut("ada@acme.example").catch(() => 0); expect(await now("ada")).toEqual(["ok", false, "subscribed", "unsubscribed", true]);
        // a yes from before isn't one after the CRM's list has them
        await hands.yes(bo, one); await b.addOptOuts(["bo@acme.example"]); expect(await now("bo")).toEqual(["ok", true, "subscribed", null, false]);
        // an address they've shown us works
        await hands.bounced("cy@acme.example"); expect(await now("cy")).toEqual(["bounced", false, "subscribed", null, false]);
        await hands.yes(cy, one); expect(await now("cy")).toEqual(["ok", false, "subscribed", null, true]);
        // and a later no is a no: the file's, too
        await bring(await source(one, { means: "said_no", basis: null }), mail("ada")); expect(await now("ada")).toEqual(["ok", false, "unsubscribed", "unsubscribed", false]);
      });
    });

    describe("audiences", () => {
      it("a list: people go on and off it, by who they are or by address, and addresses we don't have come back", async () => {
        const br = await brand(); await bring(await source(br), mail("ada", "bo", "cy"));
        const id = await b.mktSaveAudience({ name: "Friends", kind: "list", rules: null }), [ada, bo] = [await idOf("ada"), await idOf("bo")];
        expect(await b.mktChangeList(id, { add: [ada, ada, 999_999] })).toEqual({ added: 1, removed: 0, unknown: [] });
        expect(await b.mktChangeList(id, { add: [ada], addEmails: [" BO@acme.example", "stranger@acme.example"] })).toEqual({ added: 1, removed: 0, unknown: ["stranger@acme.example"] });
        expect(await b.mktChangeList(id, { remove: [bo, 999_999] })).toEqual({ added: 0, removed: 1, unknown: [] });
        expect(await who({ audience: id })).toEqual(["ada"]);
        expect(await b.mktCount(br, { include: [{ audience: id }], exclude: [] })).toMatchObject({ get: 1, out: {} });
        expect((await b.mktContact(ada)).lists).toEqual([{ id, name: "Friends" }]);
        const rules = await b.mktSaveAudience({ name: "Adas", kind: "rules", rules: { join: "and", items: [{ field: "email", op: "contains", value: "ada" }] } });
        expect((await refused(b.mktChangeList(rules, { add: [ada] }))).code).toMatch(/CRM_(NOT_FOUND|INVALID)/);
        expect((await refused(b.mktChangeList(id + 1000, { add: [ada] }))).code).toBe("CRM_NOT_FOUND");
      });
      it("rules: saved whole, changed by name or by rule, and refused while they can't be used", async () => {
        const rules: Rules = { join: "or", items: [{ field: "first_name", op: "is", value: "Ada" }, { field: "$added", op: "within", value: "7" }] }, id = await b.mktSaveAudience({ name: " New people ", kind: "rules", rules }), get = async () => (await b.mktSetup()).audiences.find((a) => a.id === id)!;
        expect(await get()).toEqual({ id, name: "New people", kind: "rules", rules, people: null, createdAt: expect.any(String), updatedAt: expect.any(String) });
        const fewer: Rules = { join: "and", items: [rules.items[0]!] };
        expect(await b.mktSaveAudience({ id, name: "Adas", kind: "rules", rules: fewer })).toBe(id);
        expect(await get()).toMatchObject({ name: "Adas", rules: fewer });
        const bad: [Rules | null, string][] = [
          [{ join: "and", items: [{ field: "first_name", op: "is" }] }, "One of the rules isn’t finished."], [{ join: "and", items: [{ field: "first_name", op: "is", value: "  " }] }, "One of the rules isn’t finished."], [{ join: "and", items: [{ field: "$opened", op: "within", value: "0" }] }, "One of the rules isn’t finished."],
          [{ join: "and", items: [{ field: "town", op: "is", value: "Leeds" }] }, "A rule is about something that isn’t here any more."], [{ join: "and", items: [{ field: "$campaign", op: "got", value: "99999" }] }, "A rule is about something that isn’t here any more."],
        ];
        for (const [r, message] of bad) expect(await refused(b.mktSaveAudience({ name: "Bad", kind: "rules", rules: r }))).toMatchObject({ code: "CRM_INVALID", message });
        for (const [r, message] of [[null, "Add at least one rule."], [{ join: "and", items: [] }, "Add at least one rule."], [{ join: "and", items: Array.from({ length: 21 }, () => rules.items[0]!) }, "Those rules can’t be read."], [{ join: "xor", items: rules.items }, "Those rules can’t be read."]] as [Rules | null, string][]) expect(await refused(b.mktSaveAudience({ name: "Bad", kind: "rules", rules: r }))).toMatchObject({ code: "CRM_INVALID", message });
        expect(await refused(b.mktSaveAudience({ name: "Bad", kind: "group" as never, rules: null }))).toMatchObject({ code: "CRM_INVALID", message: "Choose a list, or rules." });
        // only what a rule is made of is kept
        const more = await b.mktSaveAudience({ name: "More", kind: "rules", rules: { join: "and", items: [{ field: "first_name", op: "empty", value: null, label: "First name" } as unknown as Rule], note: "x" } as Rules });
        expect((await b.mktSetup()).audiences.find((a) => a.id === more)!.rules).toEqual({ join: "and", items: [{ field: "first_name", op: "empty" }] }); await b.mktDeleteAudience(more);
        expect((await refused(b.mktSaveAudience({ name: " ", kind: "list", rules: null }))).code).toBe("CRM_REQUIRED");
        expect((await refused(b.mktSaveAudience({ id: id + 1000, name: "Gone", kind: "list", rules: null }))).code).toBe("CRM_NOT_FOUND");
        expect((await b.mktSetup()).audiences).toHaveLength(1);
      });
      it("one that a campaign still goes by can't be deleted, and says which", async () => {
        const br = await brand(), id = await b.mktSaveAudience({ name: "Friends", kind: "list", rules: null }), k = await b.mktSaveCampaign(null, { name: "Hello", brandId: br, audience: { include: [{ everyone: true }], exclude: [{ audience: id }] } }, null);
        expect(await refused(b.mktDeleteAudience(id))).toMatchObject({ code: "CRM_INVALID", message: "“Friends” is used by the campaign “Hello”. Change that first." });
        await b.mktSaveCampaign(k.id, { audience: EVERYONE }, null);
        await b.mktDeleteAudience(id);
        expect((await b.mktSetup()).audiences).toEqual([]);
      });
    });

    describe("who gets it", () => {
      it("everybody in any of these and in none of those, less whoever can't be written to, each counted once by why", async () => {
        const br = await brand(); await b.mktSaveField({ key: "", label: "City", type: "text" });
        const src = await source(br);
        await bring(src, [["ada", "Leeds"], ["bo", "Leeds"], ["cy", "York"], ["di", "York"], ["eve", "Bath"], ["fay", "Bath"], ["gil", "Leeds"], ["hal", "Leeds"]].map(([n, city]) => ({ email: `${n}@acme.example`, attrs: { city: city! } })));
        await bring(await source(br, { basis: null }), [{ email: "ivy@acme.example", attrs: { city: "Leeds" } }]);
        await b.mktSayNo(["bo@acme.example"], br); await b.mktSayNo(["cy@acme.example"], null); await bring(await source(null, { means: "never", basis: null }), mail("eve"));
        const city = (v: string): Rules => ({ join: "and", items: [{ field: "city", op: "is", value: v }] }), list = await b.mktSaveAudience({ name: "Two", kind: "list", rules: null }), leeds = await b.mktSaveAudience({ name: "Leeds", kind: "rules", rules: city("Leeds") });
        await b.mktChangeList(list, { addEmails: ["fay@acme.example", "gil@acme.example"] });
        const n = async (include: AudiencePick["include"], exclude: AudiencePick["exclude"] = []) => { const { get, out } = await b.mktCount(br, { include, exclude }); return [get, out]; };
        expect(await n([{ everyone: true }])).toEqual([5, { unsubscribed: 2, blocked: 1, never_agreed: 1 }]);
        expect(await n([{ audience: leeds }])).toEqual([3, { unsubscribed: 1, never_agreed: 1 }]);
        expect(await n([{ rules: city("leeds"), name: "Leeds" }, { audience: list }])).toEqual([4, { unsubscribed: 1, never_agreed: 1 }]);      // gil is in both, and counted once
        expect(await n([{ everyone: true }], [{ audience: list }, { rules: city("York") }])).toEqual([2, { unsubscribed: 1, blocked: 1, never_agreed: 1 }]);
        expect(await n([])).toEqual([0, {}]);
        expect(await b.mktCount(br, EVERYONE)).toMatchObject({ leftThisMonth: 60_000, leftToday: expect.any(Number) });
        for (const p of [{ include: [{ audience: list + 1000 }], exclude: [] }, { include: [{ everyone: true }], exclude: [{ audience: list + 1000 }] }] as AudiencePick[]) expect(await refused(b.mktCount(br, p))).toMatchObject({ code: "CRM_NOT_FOUND", message: "One of those audiences isn’t here any more." });
        // on the side that leaves people out, a rule that can't be used mustn't quietly leave nobody out
        expect(await refused(b.mktCount(br, { include: [{ everyone: true }], exclude: [{ rules: { join: "and", items: [{ field: "city", op: "is" }] } }] }))).toMatchObject({ code: "CRM_INVALID", message: "One of the rules isn’t finished." });
        expect(await refused(b.mktCount(br, { include: [{ everyone: true }], exclude: [{ rules: { join: "and", items: [{ field: "town", op: "is", value: "x" }] } }] }))).toMatchObject({ code: "CRM_INVALID", message: "A rule is about something that isn’t here any more." });
        expect(await refused(b.mktCount(br, { include: [{ everyone: true }], exclude: [{ rules: { join: "and", items: [] } }] }))).toMatchObject({ code: "CRM_INVALID", message: "Those rules can’t be read." });
        expect((await refused(b.mktContacts({ rules: { join: "and", items: [] } }))).message).toBe("Those rules can’t be read.");
        expect((await refused(b.mktCount(br + 1000, EVERYONE))).code).toBe("CRM_NOT_FOUND");
      });

      it("whoever has stopped sales email, or whose address is dead there, is left out here too, each by the right word", async () => {
        const br = await brand(); await bring(await source(br), mail("ada", "bo", "cy")); await hands.bounced("bo@acme.example"); await b.addOptOuts(["cy@acme.example"]);
        expect(await b.mktCount(br, EVERYONE)).toMatchObject({ get: 1, out: { bounced: 1, unsubscribed: 1 } });
        expect([(await row("bo")).stopped, (await row("cy")).stopped]).toEqual([false, true]);              // (a dead address isn't a no)
        expect([await who({ show: "can_get" }), await who({ show: "said_no" })]).toEqual([["ada"], ["cy"]]);
      });

      it("every kind of rule means what it says", async () => {
        const br = await brand(); for (const [label, type] of [["City", "text"], ["Visits", "number"], ["Joined", "date"], ["Member", "checkbox"]] as const) await b.mktSaveField({ key: "", label, type });
        const today = localDay(new Date(), "Europe/London"), day = (n: number) => addDays(today, n), src = await source(br);
        await bring(src, [
          { email: "ada@acme.example", first: "Zoë", last: "Marsh", attrs: { city: "Leeds", visits: 10, joined: today, member: true } },
          { email: "bo@acme.example", first: "ZOE", last: "", attrs: { city: "São Paulo", visits: 0, joined: day(-90), member: false } },
          { email: "cy@acme.example", first: "Zo", last: "O’Brien", attrs: { city: "leeds", visits: 9.5, joined: day(-91) } },
          { email: "di@acme.example", first: "Di", last: "100%", attrs: { visits: -3, joined: day(30) } },
          { email: "eve@acme.example", first: "", last: "", attrs: { city: "Leeds Park", joined: day(31), member: true } },
          { email: "fay@acme.example" },
        ]);
        const ago = (days: number, more = 0) => new Date(Date.now() - days * DAY + more).toISOString();
        await hands.seen(await idOf("ada"), { opened: ago(2), clicked: ago(40), added: ago(400) }); await hands.seen(await idOf("bo"), { opened: ago(30, 60_000) }); await hands.seen(await idOf("cy"), { opened: ago(30, -60_000), added: ago(7, -60_000) });
        const rules = async (items: Rule[], join: "and" | "or" = "and") => { const r = { join, items }, got = await who({ rules: r }); expect((await b.mktCount(br, { include: [{ rules: r }], exclude: [] })).get, JSON.stringify(items)).toBe(got.length); return got.join(" "); };
        const all = "ada bo cy di eve fay", table: [string, Rule["op"], string | undefined, string][] = [
          ["first_name", "is", "zoe", "ada bo"], ["first_name", "is_not", "zoe", "cy di eve fay"], ["first_name", "contains", "ZÖ", "ada bo cy"], ["first_name", "not_contains", "zo", "di eve fay"], ["first_name", "empty", undefined, "eve fay"], ["first_name", "not_empty", undefined, "ada bo cy di"],
          ["last_name", "contains", "%", "di"], ["last_name", "contains", "_", ""], ["email", "contains", "@acme.", all], ["email", "is", "ADA@acme.example", "ada"],
          ["city", "is", "Leeds", "ada cy"], ["city", "is", " leeds ", "ada cy"], ["city", "contains", "leeds", "ada cy eve"], ["city", "is", "sao paulo", "bo"], ["city", "is_not", "leeds", "bo di eve fay"], ["city", "empty", undefined, "di fay"], ["city", "not_empty", undefined, "ada bo cy eve"],
          ["visits", "is", "10", "ada"], ["visits", "is", "10.0", "ada"], ["visits", "gte", "9.5", "ada cy"], ["visits", "lte", "0", "bo di"], ["visits", "gte", "-3", "ada bo cy di"], ["visits", "empty", undefined, "eve fay"], ["visits", "not_empty", undefined, "ada bo cy di"],
          ["joined", "within", "90", "ada bo"], ["joined", "not_within", "90", "cy di eve fay"], ["joined", "next", "30", "ada di"], ["joined", "is", today, "ada"], ["joined", "gte", today, "ada di eve"], ["joined", "lte", day(-90), "bo cy"], ["joined", "empty", undefined, "fay"], ["joined", "not_empty", undefined, "ada bo cy di eve"],
          ["member", "is", "true", "ada eve"], ["member", "is", "false", "bo cy di fay"],
          ["$opened", "within", "30", "ada bo"], ["$opened", "not_within", "30", "cy di eve fay"], ["$clicked", "within", "39", ""], ["$clicked", "within", "41", "ada"], ["$clicked", "not_within", "41", "bo cy di eve fay"], ["$added", "within", "7", "bo di eve fay"], ["$added", "not_within", "7", "ada cy"],
        ];
        for (const [field, op, value, want] of table) expect([field, op, value, await rules([value === undefined ? { field, op } : { field, op, value }])]).toEqual([field, op, value, want]);
        const leeds: Rule = { field: "city", op: "contains", value: "leeds" }, member: Rule = { field: "member", op: "is", value: "true" }, few: Rule = { field: "visits", op: "lte", value: "0" };
        expect([await rules([leeds, member]), await rules([leeds, member], "or"), await rules([few, member], "or"), await rules([few, member])]).toEqual(["ada eve", "ada cy eve", "ada bo di eve", ""]);
      });
    });

    describe("campaigns", () => {
      const design = { v: 1 as const, blocks: [{ id: "a", type: "text" as const, html: "<p>Hi {{first_name|there}}</p>" }] };
      it("a draft: what's given is kept, the rest stays, and each save has its own moment", async () => {
        const br = await brand(), one = await b.mktSaveCampaign(null, { name: "News" }, null), c = await b.mktCampaign(one.id), me = (await b.boot(ws)).me.id;
        expect(c).toEqual({
          id: one.id, kind: "once", name: "News", brandId: null, subject: "", preview: "", design: null, html: null, status: "draft", sendAt: null, startedAt: null, finishedAt: null, pausedWhy: null, expected: null, totals: null, createdBy: me, createdAt: expect.any(String), updatedAt: one.updatedAt,
          audience: { include: [], exclude: [] }, most: null, stopAt: null, waitUntil: null, letGo: 0, counts: {}, scheduledBy: null,
        });
        const two = await b.mktSaveCampaign(one.id, { brandId: br, subject: "Hello", preview: "Three things", design, audience: EVERYONE, most: 500 }, one.updatedAt);
        expect(two.id).toBe(one.id); expect(two.updatedAt).not.toBe(one.updatedAt);
        await b.mktSaveCampaign(one.id, { name: "Better news", most: null }, two.updatedAt);
        expect(await b.mktCampaign(one.id)).toMatchObject({ name: "Better news", brandId: br, subject: "Hello", preview: "Three things", design, html: null, audience: EVERYONE, most: null, status: "draft" });
        // what isn't theirs to write stays as it is
        await b.mktSaveCampaign(one.id, { ...({ status: "sent", sendAt: "2026-01-01T00:00:00Z", expected: 9, letGo: 2, createdBy: at.mate, startedAt: "2026-01-01T00:00:00Z" } as object) }, null);
        expect(await b.mktCampaign(one.id)).toMatchObject({ status: "draft", sendAt: null, expected: null, letGo: 0, createdBy: me, startedAt: null });
      });
      it("two people at once: the second is told, and nothing of theirs is written over the first's", async () => {
        const one = await b.mktSaveCampaign(null, { name: "News" }, null), two = await b.mktSaveCampaign(one.id, { subject: "First" }, one.updatedAt);
        expect(await refused(b.mktSaveCampaign(one.id, { subject: "Second" }, one.updatedAt))).toMatchObject({ code: "CRM_CONFLICT", message: "Somebody else has changed this since you opened it." });
        expect(await b.mktCampaign(one.id)).toMatchObject({ subject: "First", updatedAt: two.updatedAt });
        await b.mktSaveCampaign(one.id, { subject: "Second" }, null);                                   // (told, and asked for all the same)
        expect((await b.mktCampaign(one.id)).subject).toBe("Second");
      });
      it("needs a name, a brand that's here, and a number of people that's a number", async () => {
        const one = await b.mktSaveCampaign(null, { name: "News" }, null);
        for (const p of [b.mktSaveCampaign(null, { name: "  " }, null), b.mktSaveCampaign(one.id, { name: "" }, null)]) expect((await refused(p)).code).toBe("CRM_REQUIRED");
        expect((await refused(b.mktSaveCampaign(one.id, { brandId: 99_999 }, null))).code).toBe("CRM_NOT_FOUND");
        for (const most of [0, -1, 1.5]) expect(await refused(b.mktSaveCampaign(one.id, { most }, null)), String(most)).toMatchObject({ code: "CRM_INVALID", message: "“At most” has to be a whole number of people." });
        for (const part of ["subject", "preview"] as const) expect(await refused(b.mktSaveCampaign(one.id, { [part]: "x".repeat(301) }, null))).toMatchObject({ code: "CRM_INVALID", message: `Keep the ${part} under 300 letters.` });
        expect((await refused(b.mktSaveCampaign(null, { name: "Hello", kind: "welcome" as never }, null))).message).toBe("That kind of campaign can’t be made here.");
        // who it's for has to be somebody: a rule that isn't finished is said now, and not on the day
        expect(await refused(b.mktSaveCampaign(one.id, { audience: { include: [{ rules: { join: "and", items: [{ field: "email", op: "is" }] } }], exclude: [] } }, null))).toMatchObject({ code: "CRM_INVALID", message: "One of the rules isn’t finished." });
        expect(await refused(b.mktSaveCampaign(one.id, { audience: { include: [{ audience: 99_999 }], exclude: [] } }, null))).toMatchObject({ code: "CRM_NOT_FOUND", message: "One of those audiences isn’t here any more." });
        expect(await b.mktCampaign(one.id)).toMatchObject({ most: null, subject: "", audience: { include: [], exclude: [] }, updatedAt: one.updatedAt });
        for (const p of [b.mktCampaign(one.id + 1000), b.mktSaveCampaign(one.id + 1000, { name: "x" }, null), b.mktCopyCampaign(one.id + 1000, "once"), b.mktDeleteCampaign(one.id + 1000), b.mktReport(one.id + 1000), b.mktStop(one.id + 1000, "pause")]) expect((await refused(p)).code).toBe("CRM_NOT_FOUND");
      });
      it("is made of blocks, or is HTML that was pasted in: whichever came last", async () => {
        const { id } = await b.mktSaveCampaign(null, { name: "News", design }, null), body = async () => { const c = await b.mktCampaign(id); return [!!c.design, c.html]; };
        await b.mktSaveCampaign(id, { html: "<p>Hi</p>" }, null); expect(await body()).toEqual([false, "<p>Hi</p>"]);
        await b.mktSaveCampaign(id, { subject: "Hello" }, null); expect(await body()).toEqual([false, "<p>Hi</p>"]);
        await b.mktSaveCampaign(id, { design }, null); expect(await body()).toEqual([true, null]);
        await b.mktSaveCampaign(id, { design: null, html: "<p>Bye</p>" }, null); expect(await body()).toEqual([false, "<p>Bye</p>"]);
      });
      it("copies: a draft of its own, or a template that's only listed when it's asked for", async () => {
        const br = await brand(), one = (await b.mktSaveCampaign(null, { name: "News", brandId: br, subject: "Hello", design, audience: EVERYONE, most: 9 }, null)).id, two = await b.mktCopyCampaign(one, "once"), t = await b.mktCopyCampaign(one, "template");
        expect(await b.mktCampaign(two)).toMatchObject({ kind: "once", status: "draft", brandId: br, subject: "Hello", design, audience: EVERYONE, totals: null });
        expect(await b.mktCampaign(t)).toMatchObject({ kind: "template", status: "draft", subject: "Hello", design });
        await hands.leaves(one); const again = await b.mktCopyCampaign(one, "once");
        expect(await b.mktCampaign(again)).toMatchObject({ status: "draft", totals: null, counts: {}, expected: null, sendAt: null, startedAt: null, finishedAt: null, pausedWhy: null, scheduledBy: null, letGo: 0 }); await b.mktDeleteCampaign(again);
        const own = (await b.mktSaveCampaign(null, { name: "From nothing", kind: "template" }, null)).id;
        expect([(await b.mktCampaigns()).map((c) => c.id), (await b.mktCampaigns({ kind: "template" })).map((c) => c.id)]).toEqual([[two, one], [own, t]]);
        const from = await b.mktCopyCampaign(t, "once");
        expect(await b.mktCampaign(from)).toMatchObject({ kind: "once", status: "draft", subject: "Hello", design });
        await b.mktSaveBrand(br, { archived: true }); const late = await b.mktCopyCampaign(t, "once");
        expect((await b.mktCampaign(late)).brandId).toBeNull(); await b.mktDeleteCampaign(late);                          // (a brand that's been put away isn't one to start from)
        for (const id of [t, two]) await b.mktDeleteCampaign(id);
        expect([(await b.mktCampaigns()).map((c) => c.id), (await b.mktCampaigns({ kind: "template" })).map((c) => c.id)]).toEqual([[from, one], [own]]);
      });
      it("come newest first, fifty at a time, and a row says no more than a list needs", async () => {
        const ids: number[] = [], whom = { include: [{ everyone: true as const }], exclude: [] };
        for (let i = 0; i < 53; i++) ids.push((await b.mktSaveCampaign(null, { name: `News ${i}`, audience: whom }, null)).id);
        const first = await b.mktCampaigns(), rest = await b.mktCampaigns({ before: first[49]!.id });
        expect([...first, ...rest].map((c) => c.id)).toEqual([...ids].reverse());
        expect([first.length, rest.length]).toEqual([50, 3]);
        // (who it's for came later: the list shows only the number without it)
        const { audience = whom, ...row } = first[0]!; expect(audience).toEqual(whom); expect(sorted(Object.keys(row))).toEqual(["brandId", "createdAt", "createdBy", "expected", "finishedAt", "id", "kind", "name", "pausedWhy", "sendAt", "startedAt", "status", "subject", "totals", "updatedAt"]);
      });
    });

    describe("on its way", () => {
      const ready = async (n = 4) => {
        const br = await brand(); await b.mktSaveBrand(br, { noneSaidNo: true });
        await bring(await source(br, { rowsTotal: n }), mail(...["ada", "bo", "cy", "di", "eve", "fay", "gil", "hal"].slice(0, n)));
        const { id } = await b.mktSaveCampaign(null, { name: "News", brandId: br, subject: "Hello", html: "<p>Hi</p>", audience: EVERYONE }, null);
        return { br, id, status: async () => (await b.mktCampaign(id)).status, sendAt: new Date(Date.now() + 2 * DAY).toISOString() };
      };
      it("scheduled: it can be taken back, and can't be changed or deleted meanwhile", async () => {
        const { id, sendAt, br } = await ready();
        await hands.schedule(id, sendAt, 4);
        const c = await b.mktCampaign(id);
        expect(c).toMatchObject({ status: "scheduled", expected: 4, totals: null }); expect(Date.parse(c.sendAt!)).toBe(Date.parse(sendAt)); expect(Date.parse(c.stopAt!)).toBeGreaterThan(Date.parse(sendAt));
        expect((await b.mktSetup()).month.waiting).toBe(4);
        expect((await b.mktCount(br, EVERYONE)).leftThisMonth).toBe(60_000 - 4);                 // what's left for another one
        expect(await refused(b.mktSaveBrand(br, { archived: true }))).toMatchObject({ code: "CRM_INVALID", message: "“News” is still to go out from it. Wait until it has, or stop it first." });
        expect(await refused(b.mktSaveBrand(br, { noneSaidNo: false }))).toMatchObject({ code: "CRM_INVALID", message: "“News” is still to go out, and whoever has unsubscribed would get it. Stop it first, or take it back to a draft." });
        expect((await refused(b.mktSaveCampaign(id, { subject: "Changed" }, c.updatedAt))).code).toBe("CRM_INVALID");
        expect((await refused(b.mktDeleteCampaign(id))).code).toBe("CRM_INVALID");
        expect(await b.mktStop(id, "draft")).toBe("draft");
        expect(await b.mktCampaign(id)).toMatchObject({ status: "draft", sendAt: null, stopAt: null, expected: null, subject: "Hello" });
        await b.mktSaveCampaign(id, { subject: "Changed" }, null);
        expect((await b.mktSetup()).month.waiting).toBe(0);
        expect((await refused(b.mktStop(id, "draft"))).message).toBe("It’s a draft already.");
      });
      it("paused, going on, and stopped for good: whoever hasn't had it never does", async () => {
        const { id, status } = await ready();
        await hands.schedule(id, new Date(Date.now() + 200_000).toISOString(), 4);
        await hands.leaves(id, 2);
        expect(await b.mktCampaign(id)).toMatchObject({ status: "sending", startedAt: expect.any(String), counts: { ok: 4 }, totals: { people: 4, sent: 2, queued: 2 } });
        expect(await refused(b.mktStop(id, "draft"))).toMatchObject({ code: "CRM_INVALID", message: "It has started, so it can’t go back to a draft. Pause it, or stop it for good." });
        expect([await b.mktStop(id, "pause"), await status()]).toEqual(["paused", "paused"]);
        expect((await refused(b.mktStop(id, "pause"))).message).toBe("It isn’t being sent.");
        // (two people have it: as a draft it could go to them again)
        expect(await refused(b.mktStop(id, "draft"))).toMatchObject({ code: "CRM_INVALID", message: "It has started, so it can’t go back to a draft. Pause it, or stop it for good." });
        expect((await b.mktCampaign(id)).pausedWhy).toBeNull();
        expect((await b.mktSetup()).month).toMatchObject({ sent: 2, waiting: 2 });
        expect([await b.mktStop(id, "go"), await status()]).toEqual(["sending", "sending"]);
        expect(await b.mktStop(id, "cancel")).toBe("cancelled");
        expect(await b.mktCampaign(id)).toMatchObject({ status: "cancelled", totals: { people: 4, sent: 2, queued: 0, skipped: 2 } });
        for (const [act, message] of [["go", "It isn’t paused."], ["pause", "It isn’t being sent."], ["draft", "It’s over, so it can’t go back to a draft. Make a copy of it."], ["cancel", "There’s nothing left to stop."]] as const) expect(await refused(b.mktStop(id, act))).toMatchObject({ code: "CRM_INVALID", message });
        expect((await b.mktSetup()).month).toMatchObject({ sent: 2, waiting: 0 });
      });
      it("stops by itself when too many come back, and only an admin lets it go on", async () => {
        const br = await brand(); await b.mktSaveBrand(br, { noneSaidNo: true });
        await bring(await source(br, { rowsTotal: 100 }), Array.from({ length: 100 }, (_, i) => ({ email: `p${String(i).padStart(2, "0")}@acme.example` })));
        const { id } = await b.mktSaveCampaign(null, { name: "Old list", brandId: br, subject: "Hello", html: "<p>Hi</p>", audience: EVERYONE }, null);
        await hands.schedule(id, new Date(Date.now() + 200_000).toISOString(), 100);
        await hands.leaves(id, 90);
        const got = await b.mktReportPeople(id, "sent", null);
        expect(got).toHaveLength(90);
        for (const p of got.slice(0, 19)) await hands.did(id, p.contactId, "dead");
        expect(await b.mktCampaign(id)).toMatchObject({ status: "sending", pausedWhy: null });
        await hands.did(id, got[19]!.contactId, "dead");
        expect(await b.mktCampaign(id)).toMatchObject({ status: "paused", pausedWhy: "BOUNCES", letGo: 0, totals: { dead: 20, queued: 10 } });
        await rights("send");
        expect(await refused(as((c) => c.mktStop(id, "go")))).toMatchObject({ code: "CRM_FORBIDDEN" });
        expect((await b.mktCampaign(id)).status).toBe("paused");
        expect(await b.mktStop(id, "go")).toBe("sending");
        expect(await b.mktCampaign(id)).toMatchObject({ status: "sending", pausedWhy: null, letGo: 1 });
        // once is an admin's to allow; the second time it's Kanbo's
        const rest = await b.mktReportPeople(id, "sent", null);
        for (const p of rest.slice(20, 49)) await hands.did(id, p.contactId, "dead");
        expect(await b.mktCampaign(id)).toMatchObject({ status: "sending", totals: { dead: 49 } });
        await hands.did(id, rest[49]!.contactId, "dead");
        expect(await b.mktCampaign(id)).toMatchObject({ status: "paused", pausedWhy: "BOUNCES", letGo: 1 });
        expect(await refused(b.mktStop(id, "go"))).toMatchObject({ code: "CRM_FORBIDDEN", message: "It has stopped for this twice, so only Kanbo can let it go on." });
      });
      it("stops by itself when five call it spam, among those whose mail service says so", async () => {
        // (.zz is no country's, so nobody has these: they only look like a mail service that tells)
        const br = await brand(), at_ = (domain: string) => Array.from({ length: 20 }, (_, i) => ({ email: `p${i}@${domain}` })); await b.mktSaveBrand(br, { noneSaidNo: true }); await bring(await source(br, { rowsTotal: 40 }), [...at_("acme.example"), ...at_("msn.zz")]);
        const { id } = await b.mktSaveCampaign(null, { name: "News", brandId: br, subject: "Hello", html: "<p>Hi</p>", audience: EVERYONE }, null), status = async () => (await b.mktCampaign(id)).status;
        await hands.schedule(id, new Date(Date.now() + 200_000).toISOString(), 40); await hands.leaves(id, 39);
        const sent = await b.mktReportPeople(id, "sent", null), spam = async (domain: string, from: number, to: number) => { for (const p of sent.filter((x) => x.email!.endsWith(domain)).slice(from, to)) await hands.did(id, p.contactId, "complaint"); };
        await spam("@acme.example", 0, 6); await spam("@msn.zz", 0, 4); expect(await status()).toBe("sending");
        await spam("@msn.zz", 4, 5); expect(await b.mktCampaign(id)).toMatchObject({ status: "paused", pausedWhy: "COMPLAINTS", totals: { complained: 11 } });
        // whoever did hears from nobody again
        expect(await b.mktCount(br, EVERYONE)).toMatchObject({ get: 29, out: { complained: 11 } });
        expect(await b.mktStop(id, "go")).toBe("sending"); await spam("@msn.zz", 5, 9); expect(await status()).toBe("sending"); await spam("@msn.zz", 9, 10); expect(await b.mktCampaign(id)).toMatchObject({ status: "paused", pausedWhy: "COMPLAINTS" });
      });
      it("stops by itself when mail servers turn one in a hundred away, and goes on past that once an admin has said so", async () => {
        const br = await brand(); await b.mktSaveBrand(br, { noneSaidNo: true });
        const src = await source(br, { rowsTotal: 1040 }); for (const half of [0, 1]) await bring(src, Array.from({ length: 520 }, (_, i) => ({ email: `p${half * 520 + i}@acme.example` })));
        const { id } = await b.mktSaveCampaign(null, { name: "News", brandId: br, subject: "Hello", html: "<p>Hi</p>", audience: EVERYONE }, null);
        await hands.schedule(id, new Date(Date.now() + 200_000).toISOString(), 1040); await hands.leaves(id, 1000);
        const sent = await b.mktReportPeople(id, "sent", null), refused_ = async (from: number, to: number) => { for (const p of sent.slice(from, to)) await hands.did(id, p.contactId, "refused"); };
        await refused_(0, 19); expect((await b.mktCampaign(id)).status).toBe("sending");
        await refused_(19, 20); expect(await b.mktCampaign(id)).toMatchObject({ status: "paused", pausedWhy: "REFUSED", totals: { refused: 20 } });
        await b.mktStop(id, "go"); await refused_(20, 30); expect((await b.mktCampaign(id)).status).toBe("sending");
      });
      it("an email that comes back says the address is no good, until it's taken off the CRM's list", async () => {
        const { br, id } = await ready(); await hands.schedule(id, new Date(Date.now() + 200_000).toISOString(), 4); await hands.leaves(id);
        await hands.did(id, await idOf("ada"), "dead"); await hands.did(id, await idOf("bo"), "refused");
        // (a server that turned one away may take the next)
        expect([(await row("ada")).state, (await row("bo")).state]).toEqual(["bounced", "ok"]); expect(await b.mktCount(br, EVERYONE)).toMatchObject({ get: 3, out: { bounced: 1 } });
        expect((await b.optOuts()).map((o) => [o.email, o.reason])).toEqual([["ada@acme.example", "bounce"]]);
        await b.removeOptOut("ada@acme.example"); expect(await row("ada")).toMatchObject({ state: "ok", stopped: false, brands: { [br]: "subscribed" } }); expect((await b.mktCount(br, EVERYONE)).get).toBe(4);
      });
      it("never to be written to counts for more than a bounce or a spam report, which can be put right one day, and so it does at a newer address", async () => {
        const { br, id } = await ready(6), state = async (n: string) => (await b.mktContact(await idOf(n))).contact.state, never = async (...ns: string[]) => bring(await source(null, { name: `Never ${ns}.csv`, means: "never", basis: null, rowsTotal: ns.length }), mail(...ns));
        const moved = async (to: string, was: string) => bring(await source(br, { name: `${to}.csv`, rowsTotal: 1 }), [{ email: `${to}@acme.example`, was: `${was}@acme.example` }]);
        await hands.schedule(id, new Date(Date.now() + 200_000).toISOString(), 6); await hands.leaves(id);
        for (const n of ["ada", "cy", "eve"]) await hands.did(id, await idOf(n), "dead"); for (const n of ["bo", "di", "fay"]) await hands.did(id, await idOf(n), "complaint");
        await never("ada", "bo"); expect([await state("ada"), await state("bo")]).toEqual(["blocked", "blocked"]);
        await moved("cy", "ada"); await moved("fay", "bo"); expect([await state("cy"), await state("fay")]).toEqual(["blocked", "blocked"]);
        await moved("eve", "di"); expect(await state("eve")).toBe("complained");
        // (a bounce that's put right is only that)
        for (const n of ["ada", "cy", "eve"]) await b.removeOptOut(`${n}@acme.example`).catch(() => 0);
        expect([await state("ada"), await state("cy"), await state("eve")]).toEqual(["moved", "blocked", "complained"]); expect((await b.mktCount(br, EVERYONE)).get).toBe(0);
      });
      it("whoever says no between its start and their own turn isn't sent it, and it's over when nobody's left", async () => {
        const { br, id } = await ready(5); await hands.schedule(id, new Date(Date.now() + 200_000).toISOString(), 5); await hands.leaves(id, 0);
        expect(await b.mktCampaign(id)).toMatchObject({ status: "sending", totals: { people: 5, queued: 5, sent: 0 } });
        await b.mktSayNo(["ada@acme.example"], br); await b.addOptOuts(["bo@acme.example"]); await b.mktForget(await idOf("cy")); await hands.bounced("di@acme.example"); await bring(await source(null, { means: "never", basis: null, rowsTotal: 1 }), mail("eve"));
        await hands.leaves(id);
        expect(await b.mktCampaign(id)).toMatchObject({ status: "sent", totals: { people: 5, sent: 0, queued: 0, skipped: 5 } });
        // and one that nobody has had yet can still be taken back, whoever has dropped out of it
        const next = await b.mktCopyCampaign(id, "once"); await bring(await source(br, { name: "New.csv", rowsTotal: 2 }), mail("fay", "gil")); await hands.schedule(next, new Date(Date.now() + 200_000).toISOString(), 2); await hands.leaves(next, 0);
        await b.mktSayNo(["fay@acme.example"], br); await b.mktStop(next, "pause"); expect(await b.mktStop(next, "draft")).toBe("draft"); expect(await b.mktCampaign(next)).toMatchObject({ startedAt: null, counts: {}, totals: null });
        expect((await b.mktReport(id)).out).toEqual({ unsubscribed: 2, gone: 1, bounced: 1, blocked: 1 });
        expect((await b.mktReportPeople(id, "skipped", null)).map((p) => [p.email, p.detail])).toEqual([["ada@acme.example", "unsubscribed"], ["bo@acme.example", "unsubscribed"], [null, "gone"], ["di@acme.example", "bounced"], ["eve@acme.example", "blocked"]]);
      });
      it("waits while a list of people who've unsubscribed is half in, and nobody carries on past it", async () => {
        const { br, id, status } = await ready(), left = () => source(br, { name: "Left.csv", means: "said_no", basis: null, rowsTotal: 2 }), sent = async () => (await b.mktReportPeople(id, "sent", null)).map((p) => p.email), words = "“Left.csv” hasn’t finished importing. Go on with it, or take it back, under Contacts first.";
        await hands.schedule(id, new Date(Date.now() + 200_000).toISOString(), 4); const first = await left(); await bring(first, mail("eve")); await hands.leaves(id); expect(await status()).toBe("scheduled");
        await bring(first, mail("ada")); await hands.leaves(id, 1); expect([await status(), await sent()]).toEqual(["sending", ["bo@acme.example"]]);
        const second = await left(); await bring(second, mail("eve")); await hands.leaves(id); expect([await status(), await sent()]).toEqual(["sending", ["bo@acme.example"]]);
        await b.mktStop(id, "pause"); expect(await refused(b.mktStop(id, "go"))).toMatchObject({ code: "CRM_INVALID", message: words });
        await bring(second, mail("cy")); await b.mktStop(id, "go"); await hands.leaves(id); expect([await status(), await sent()]).toEqual(["sent", ["bo@acme.example", "di@acme.example"]]);
      });
      it("part way, a changed address keeps their turn, and whoever has had it isn't sent it again there", async () => {
        const { br, id } = await ready(4); await hands.schedule(id, new Date(Date.now() + 200_000).toISOString(), 4); await hands.leaves(id, 1);
        // (Ada has had it, and turns out to be Cy as well, who was waiting for a turn of her own)
        await bring(await source(br, { name: "Moved.csv" }), [{ email: "cy@acme.example", was: "ada@acme.example" }, { email: "bo.new@acme.example", was: "bo@acme.example" }]); await hands.leaves(id);
        expect(sorted((await b.mktReportPeople(id, "sent", null)).map((p) => p.email!))).toEqual(["ada@acme.example", "bo.new@acme.example", "di@acme.example"]); expect((await b.mktCampaign(id)).totals).toMatchObject({ people: 3, sent: 3 });
        const rules: Rules = { join: "and", items: [{ field: "$campaign", op: "not_got", value: String(id) }] }; expect(await who({ rules })).toEqual(["bo"]); expect(await b.mktCount(br, { include: [{ rules }], exclude: [] })).toMatchObject({ get: 0, out: { moved: 1 } });
      });
      it("goes to whoever its rules said as it was scheduled, whatever becomes of the audience meanwhile", async () => {
        const { id } = await ready(), rules = (n: string): Rules => ({ join: "and", items: [{ field: "email", op: "contains", value: n }] }), a = await b.mktSaveAudience({ name: "Adas", kind: "rules", rules: rules("ada") });
        await b.mktSaveCampaign(id, { audience: { include: [{ audience: a }], exclude: [] } }, null);
        await hands.schedule(id, new Date(Date.now() + 200_000).toISOString(), 1);
        await b.mktSaveAudience({ id: a, name: "Everybody else", kind: "rules", rules: rules("o") });
        await hands.leaves(id);
        expect((await b.mktReportPeople(id, "sent", null)).map((p) => p.email)).toEqual(["ada@acme.example"]);
        expect((await b.mktCampaign(id)).audience).toEqual({ include: [{ audience: a }], exclude: [] });      // (what they chose stays as they chose it)
      });
      it("somebody who asked not to be counted isn't", async () => {
        const { id } = await ready(); const ada = await idOf("ada"); await b.mktSaveContact(ada, { noTracking: true });
        await hands.schedule(id, new Date(Date.now() + 200_000).toISOString(), 4); await hands.leaves(id);
        for (const what of ["opened", "clicked"] as const) { await hands.did(id, ada, what, 1); await hands.did(id, await idOf("bo"), what, 1); }
        expect((await b.mktReport(id)).totals).toMatchObject({ sent: 4, opened: 1, opens: 1, clicked: 1, clicks: 1 });
        expect(await row("ada")).toMatchObject({ lastSentAt: expect.any(String), lastOpenAt: null, lastClickAt: null });
      });
      it("a draft has nothing to stop", async () => { const { id } = await ready(); for (const act of ["go", "pause", "cancel"] as const) expect((await refused(b.mktStop(id, act))).code, act).toBe("CRM_INVALID"); });

      it("sent: the report, who did what, what a person's page says, and rules about it all agree", async () => {
        const { id, br } = await ready(8);
        await b.mktSayNo(["hal@acme.example"], br);
        await hands.schedule(id, new Date(Date.now() + 200_000).toISOString(), 7);
        await hands.leaves(id);
        const [ada, bo, cy, di, eve, fay] = await Promise.all(["ada", "bo", "cy", "di", "eve", "fay"].map(idOf)) as [number, number, number, number, number, number];
        await hands.did(id, ada, "opened"); await hands.did(id, ada, "opened"); await hands.did(id, ada, "clicked", 1); await hands.did(id, ada, "clicked", 1); await hands.did(id, ada, "clicked", 2);
        await hands.did(id, bo, "opened"); await hands.did(id, cy, "opened"); await hands.did(id, cy, "no"); await hands.did(id, di, "dead"); await hands.did(id, eve, "complaint"); await hands.did(id, fay, "clicked", 1);
        const r: Report = await b.mktReport(id);
        const totals: Partial<Totals> = { people: 7, sent: 7, queued: 0, sending: 0, skipped: 0, failed: 0, unsure: 0, clicked: 2, unsubscribed: 1, complained: 1, dead: 1, refused: 0, soft: 0, held: 0, clicks: 4 };
        expect(r.totals).toMatchObject(totals); expect(r.campaign).toMatchObject({ id, name: "News", status: "sent", totals, finishedAt: expect.any(String) });
        expect(r.totals.opened).toBeGreaterThanOrEqual(3); expect(r.totals.opens).toBeGreaterThanOrEqual(4);
        expect(r.links.map((l) => [l.n, l.people, l.clicks, l.offAt])).toEqual([[1, 2, 3, null], [2, 1, 1, null]]); expect(r.links[0]!.url).toMatch(/^https:\/\//);
        expect(r.out).toEqual({ unsubscribed: 1 });
        expect(r.hours.reduce((n, h) => n + h.clicked, 0)).toBe(2); expect(r.hours.reduce((n, h) => n + h.opened, 0)).toBe(r.totals.opened);
        for (const [i, h] of r.hours.entries()) if (i) expect(Date.parse(h.at) - Date.parse(r.hours[i - 1]!.at)).toBe(3_600_000);

        const names = async (what: ReportWhat) => sorted((await b.mktReportPeople(id, what, null)).map((p) => p.email!.split("@")[0]!));
        expect({ sent: (await names("sent")).length, clicked: await names("clicked"), not_clicked: (await names("not_clicked")).filter((n) => n !== "eve"), bounced: await names("bounced"), unsubscribed: await names("unsubscribed"), complained: await names("complained"), failed: await names("failed"), skipped: await names("skipped") })
          .toEqual({ sent: 7, clicked: ["ada", "fay"], not_clicked: ["bo", "gil"], bounced: ["di"], unsubscribed: ["cy"], complained: ["eve"], failed: [], skipped: [] });
        expect(await names("opened")).toEqual(expect.arrayContaining(["ada", "bo", "cy"])); expect(await names("not_opened")).toContain("gil");
        const page = await b.mktReportPeople(id, "sent", null, 3), next = await b.mktReportPeople(id, "sent", page[2]!.contactId, 100);
        expect([...page, ...next].map((p) => p.contactId)).toEqual(sorted([...page, ...next].map((p) => String(p.contactId).padStart(12, "0"))).map(Number)); expect([page.length, next.length]).toEqual([3, 4]);
        expect(page[0]).toEqual({ contactId: expect.any(Number), email: expect.any(String), firstName: "", lastName: "", at: expect.any(String), detail: null });

        // a rule finds the same people the report does (whoever called it spam may be among those who didn't click: she's left out of every count by why)
        const rule = async (op: Rule["op"]) => who({ rules: { join: "and", items: [{ field: "$campaign", op, value: String(id) }] } });
        expect({ got: (await rule("got")).length, not_got: await rule("not_got"), clicked: await rule("clicked"), not_clicked: await rule("not_clicked"), opened: await rule("opened"), not_opened: await rule("not_opened") })
          .toEqual({ got: 7, not_got: ["hal"], clicked: ["ada", "fay"], not_clicked: await names("not_clicked"), opened: await names("opened"), not_opened: await names("not_opened") });
        // and nobody who said no, bounced or complained hears from the brand again
        expect(await b.mktCount(br, EVERYONE)).toMatchObject({ get: 4, out: { unsubscribed: 2, bounced: 1, complained: 1 } });
        expect([await row("di"), await row("eve"), await row("cy")].map((c) => [c.state, c.brands[br]])).toEqual([["bounced", "subscribed"], ["complained", "unsubscribed"], ["ok", "unsubscribed"]]);
        expect((await row("eve")).stopped).toBe(true);                                                     // a spam report stops sales email too
        const d = await b.mktContact(ada);
        expect(d.campaigns).toEqual([{ id, name: "News", status: "sent", at: expect.any(String), openedAt: expect.any(String), clickedAt: expect.any(String), unsubscribedAt: null, bouncedAt: null }]);
        expect(d.contact).toMatchObject({ lastSentAt: expect.any(String), lastOpenAt: expect.any(String), lastClickAt: expect.any(String) });
        expect((await b.mktSetup()).month).toMatchObject({ sent: 7, waiting: 0 });
        expect((await b.mktCampaigns())[0]!.totals).toEqual(r.totals);
        expect((await b.mktCount(br, EVERYONE)).leftThisMonth).toBe(60_000 - 7);
      });
    });
  });
}
