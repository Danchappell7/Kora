/* The demo's pretend Canva: what it has, how it answers, and that what it hands over is what Canva would. (What it shares with the real thing is in campaignsSendingSuite.ts.) */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CanvaDesign } from "../../../supabase/functions/_shared/campaigns/types";
import { DEFAULT_THEME } from "../../../supabase/functions/_shared/campaigns/types";
import { previewEmail } from "../../../supabase/functions/_shared/campaigns/email";
import { entries, pieces } from "../lib/zip";
import { bringInEmail, carryOver, finish, openMail, toFinish } from "../views/campaigns/mailFile";
import { designAt } from "../views/campaigns/useCanva";
import { pictureKind, shown } from "./campaignPicture";
import { createDemoBackend, type DemoBackend } from "./demoBackend";
import { bytesOf, servePictures } from "./demoPictures.testkit";

// (a test has nothing to draw on, so pictures go up as they are)
vi.mock("../views/campaigns/PictureField", async (real) => ({ ...(await real<object>()), preparePicture: async (f: File) => ({ blob: f, name: f.name, w: 600, h: 300 }), preparePieces: async (f: File) => [{ blob: f, name: f.name, w: 600, h: 300 }] }));

const WS = "ws-foundrise", files = async () => { const fs = "node:fs"; return (await import(/* @vite-ignore */ fs)) as { readFileSync: (p: string) => Uint8Array; readdirSync: (p: string) => string[] }; };
let b: DemoBackend, t: number;
beforeEach(async () => { await servePictures(); t = Date.parse("2026-12-30T10:00:00Z"); b = createDemoBackend({ quiet: true, now: () => new Date(t) }); await b.boot(WS); });
afterEach(() => { vi.unstubAllGlobals(); });

const all = async (find = ""): Promise<CanvaDesign[]> => { const out: CanvaDesign[] = []; for (let after: string | null = null, more = true; more;) { const page: Awaited<ReturnType<DemoBackend["mktCanvaDesigns"]>> = await b.mktCanvaDesigns({ find, after }); out.push(...page.rows); after = page.next; more = !!after; } return out; };
const named = async (title: string) => (await all(title))[0]!;
/** Asked until it's ready, as a page does it. */
const made = async (ask: { design: string; pages: number[]; small?: boolean }) => { let j = await b.mktCanvaExport(ask), asked = 0; while (!j.ready) { j = await b.mktCanvaExport({ job: j.job }); asked++; } return { ...j, asked }; };
const email = async (title: string, page = 1): Promise<Record<string, string>> => {
  const zip = await bytesOf(await b.mktCanvaFile((await made({ design: (await named(title)).id, pages: [page] })).job, 0)), out: Record<string, string> = {};
  for (const [name, e] of entries(zip)) { let s = ""; for await (const p of pieces(zip, e)) s += new TextDecoder().decode(p); out[name] = s; }
  return out;
};

describe("the demo’s pretend Canva", () => {
  it("is there to be connected, and is connected at once: there’s nowhere to go", async () => {
    expect(await b.mktCanva()).toEqual({ ready: true, connected: false, name: null });
    expect(await b.mktCanvaStart()).toBeNull();
    expect(await b.mktCanva()).toEqual({ ready: true, connected: true, name: "Daniel Okai" });
  });

  describe("connected", () => {
    beforeEach(async () => { await b.mktCanvaStart(); });

    it("has one of everything a list of designs has to show, and more than fit", async () => {
      const first = await b.mktCanvaDesigns({}), rows = await all();
      expect([first.rows.length, rows.length]).toEqual([50, 57]); expect(new Set(rows.map((d) => d.id)).size).toBe(57);
      expect(new Set(rows.map((d) => d.kind))).toEqual(new Set(["email", "picture", "no"]));
      expect(rows.filter((d) => d.kind === "email").map((d) => d.pages)).toEqual([1, 2, 1]);
      expect(rows.filter((d) => d.kind === "picture" && d.pages! > 1).map((d) => d.pages)).toEqual([3, 4]);
      expect(rows.filter((d) => d.look === null)).toHaveLength(1); expect(rows.filter((d) => d.title.length > 120)).toHaveLength(1);
      expect(rows.map((d) => d.changedAt)).toEqual(rows.map((d) => d.changedAt).sort().reverse()); expect(rows.every((d) => Date.parse(d.changedAt) < t)).toBe(true);
    });
    it("is searched by any of its words, however they’re typed", async () => {
      expect((await all("  MEMBERS’ Eve ")).map((d) => d.title)).toEqual(["Members’ evening"]);
      expect((await all("december timetable")).map((d) => d.title)).toEqual(["Timetable, week of 7 December"]);
      expect(await all("nothing like it")).toEqual([]);
    });
    it("takes a moment to make a file: a little one of a page less than the real ones, and an email has none", async () => {
      const { id } = await named("Open weekend");
      const early = await b.mktCanvaExport({ design: id, pages: [3, 1] }); expect(early).toMatchObject({ ready: false, kind: "picture", files: 0 }); await expect(b.mktCanvaFile(early.job, 0)).rejects.toMatchObject({ code: "CRM_NOT_FOUND" });
      expect(await made({ design: id, pages: [3, 1] })).toMatchObject({ files: 2, asked: 2 });
      expect(await made({ design: id, pages: [1, 2, 3], small: true })).toMatchObject({ files: 3, asked: 1, looks: ["/crm-demo/canva-open-1.png", "/crm-demo/canva-open-2.png", "/crm-demo/canva-open-3.png"] });
      expect(await b.mktCanvaExport({ design: (await named("Welcome")).id, pages: [1, 2], small: true })).toEqual({ job: "", ready: true, kind: null, files: 0, looks: [] });
    });

    it("hands over an email built the way Canva builds one", async () => {
      const f = await email("January news"), html = f["email.html"]!, pictures = Object.keys(f).slice(2), OUTLOOK = /<!--\[if mso\]>(.*?)<!\[endif\]-->/gs, outlook = Array.from(html.matchAll(OUTLOOK), (m) => m[1]).join(""), rest = html.replace(OUTLOOK, "");
      expect(Object.keys(f).slice(0, 2)).toEqual(["email.html", "email.txt"]); expect(pictures).toHaveLength(4); for (const p of pictures) expect(p).toMatch(/^images\/[0-9a-f]{32}\.png$/);
      // every picture it names is in there, each is named in the head too, and nothing's said of what any of them shows
      expect(new Set(html.match(/images\/[\w.-]+/g))).toEqual(new Set(pictures)); for (const p of pictures) expect(html).toContain(`<link rel="preload" as="image" href="${p}">`); expect(html).not.toMatch(/\salt=/);
      // the button that goes nowhere is there twice, once as Outlook draws it. So is the picture behind the words
      expect(rest).toMatch(/<a href="#"[^>]*><span[^>]*>Book your free week</); expect(outlook).toMatch(/<v:roundrect [^>]*href="#"[^>]*>(?:(?!<\/v:roundrect>).)*>Book your free week<\/center>/);
      const behind = /background-image:url\('(images\/\w+\.png)'\)/.exec(rest)![1]; expect(outlook).toContain(`<v:fill type="frame" src="${behind}"`);
      // what it puts in by itself: the design's number, its three tags, an example of an address. And words cut up inside a link
      expect(html).toContain('<meta name="keywords" content="DAFexample01, BAFexample01">'); for (const tag of ["{{ unsubscribe }}", "{{ update_preferences }}", "{{ view_in_browser }}"]) expect(html).toContain(`<a href="${tag}"`);
      expect(html).toContain("123 Anywhere St., Any City, ST 12345"); expect(html).toMatch(/>c<\/span><span[^>]*>hoose what you get</);
      // most words are in a cell that shows every space, so there's never one between two tags. And the rules for phones are in the head
      expect(html).toContain("white-space:pre-wrap"); expect(html.slice(html.indexOf("<body"))).not.toMatch(/>\s+</); expect(html.match(/<style>[^<]*@media/g)).toHaveLength(3);
      expect(f["email.txt"]).toMatch(/A gentler January\nNobody needs a new you/); expect(f["email.txt"]).toMatch(/Unsubscribe or choose what you get$/); expect(f["email.txt"]).not.toMatch(/[<>{}]|max-width/);
      expect((await email("Welcome", 2))["email.html"]).toContain("How was your first week?");
    });
    it("and any other design as a picture of each page", async () => {
      const { id } = await named("Members’ evening"), { job } = await made({ design: id, pages: [2, 4] }), fs = await files();
      for (const [n, page] of [[0, 2], [1, 4]] as const) { const f = await b.mktCanvaFile(job, n); expect((await pictureKind(f)).ext).toBe("png"); expect(await bytesOf(f)).toEqual(new Uint8Array(fs.readFileSync(`public/crm-demo/canva-evening-${page}.png`))); }
    });

    it("one of them has been changed by the time somebody comes back to it, and nothing else ever is", async () => {
      const before = await all(), news = before.find((d) => d.title === "January news")!;
      t += 86_400_000; expect(await all()).toEqual(before);                                                    // (not until it’s been brought in)
      const old = (await email("January news"))["email.html"]!; await email("Welcome");
      expect(await b.mktCanvaDesign(news.id)).toMatchObject(news);                                              // (nor while it’s still being looked at here)
      t += 10_000; const now = await b.mktCanvaDesign(news.id), next = (await email("January news"))["email.html"]!;
      expect(now.changedAt > news.changedAt).toBe(true); expect(now.look).not.toBe(news.look); expect(next).not.toBe(old); expect([old, next].map((html) => / class="side big"[^>]*>(.*?)</.exec(html)![1])).toEqual(["A gentler January", "January, at your own pace"]);
      // (the button that goes nowhere is still in it, and a picture that’s still there has the name it had)
      expect(next).toMatch(/<a href="#"[^>]*><span[^>]*>Book your free week</); const names = [old, next].map((html) => new Set(html.match(/images\/\w+\.png/g))); expect([...names[1]].filter((n) => names[0].has(n))).toHaveLength(3);
      t += 86_400_000; expect((await b.mktCanvaDesign(news.id)).changedAt).toBe(now.changedAt); expect((await all()).filter((d) => d.id !== news.id)).toEqual(before.slice(1));
    });
    it("what it hands over comes in and goes out, checks and all, and what was filled in is still there in the newer version", async () => {
      const comesIn = async () => { const zip = await b.mktCanvaFile((await made({ design: (await named("January news")).id, pages: [1] })).job, 0), o = await openMail([{ file: new File([zip], "design.zip"), path: "design.zip" }]); expect(o).toMatchObject({ kind: "email", lost: [], id: "DAFexample01" }); const r = await bringInEmail(o as Parameters<typeof bringInEmail>[0], b.mktUploadPicture); return (r as { html: string }).html; };
      const saved = await b.mktCopyCampaign(8, "once"), said = async (html: string) => { await b.mktSaveCampaign(saved, { design: null, html }, null); return (await b.mktCheck(saved)).problems.filter((p) => p.part === "design").map((p) => [p.level, p.message]); };
      const html = await comesIn(), left = toFinish(html); expect([left.links.map((l) => l.words), left.pictures.length, left.sample]).toEqual([["Book your free week"], 3, ["123 Anywhere St., Any City, ST 12345"]]);
      expect((await said(html)).filter(([level]) => level === "stop")).toEqual([["stop", expect.stringMatching(/^The link “Book your free week”.* doesn’t go anywhere yet\. Give it an address\.$/)]]);
      const filled = finish(html, { links: new Map([[left.links[0].n, "https://northwind.example/free-week"]]), pictures: new Map(left.pictures.map((p, i) => [p.n, ["Northwind Studio", "Morning sun in the main studio", "Ten classes for the price of eight"][i]])) }); expect((await said(filled)).filter(([level]) => level === "stop")).toEqual([]); expect(toFinish(filled)).toMatchObject({ links: [], pictures: [] });
      // (in Outlook the button is another one, and it has to go there as well)
      const goes = (html: string) => ["a", "v:roundrect"].map((tag) => new RegExp(`<${tag} [^>]*href="https://northwind\\.example/free-week"`).test(html)); expect([goes(html), goes(filled)]).toEqual([[false, false], [true, true]]);
      t += 10_000; const newer = carryOver(filled, await comesIn()); expect(newer).toContain("January, at your own pace"); expect(newer).toContain("Morning sun in the main studio");
      // (it's another version, so where the button goes is asked again, with the old address ready)
      const still = toFinish(newer, true); expect([still.links.map((l) => [l.words, l.again?.to]), still.pictures.length]).toEqual([[["Book your free week", ["https://northwind.example/free-week"]]], 1]); const ready = finish(newer, { links: new Map([[still.links[0].n, still.links[0].again!.to[0]]]) }); expect(goes(ready)).toEqual([true, true]);
      // and it can be looked at: every picture is there, and nothing’s left of where they were in the ZIP, nor of what stands in for them in the demo
      const seen = shown(previewEmail({ content: { subject: "News", preview: "", design: null, html: ready }, look: { name: "Northwind Studio", logoUrl: null, theme: DEFAULT_THEME, company: "", companyNo: "", registeredOffice: "", postalAddress: "", privacyUrl: null }, fields: [] }, null).html);
      expect(seen).not.toMatch(/images\/|pictures\.kanbo\.example/); expect(new Set([...seen.matchAll(/(?:src="|url\(')(data:image\/png;base64,[^"']+)/g)].map((m) => m[1])).size).toBe(4);
      // and it goes out
      await b.mktSaveCampaign(saved, { design: null, html: ready }, null); const c = await b.mktCampaign(saved), { get } = await b.mktCount(c.brandId!, c.audience); await b.mktSchedule({ id: saved, basedOn: c.updatedAt, sendAt: null, stopAt: null, expected: get });
      t += 121_000; await b.tick(); expect((await b.mktReport(saved)).campaign).toMatchObject({ status: "sent", totals: { sent: get } }); expect(get).toBeGreaterThan(100);
    });
    it("one its team hasn’t approved is refused, once it has been asked for", async () => {
      const { id } = await named("Our prices"), { job } = await b.mktCanvaExport({ design: id, pages: [1] });
      await expect(b.mktCanvaExport({ job })).rejects.toMatchObject({ code: "CRM_RULE", message: "Your Canva team has to approve this design first. Ask for that in Canva, then try again." });
    });

    it("leads nobody to the real Canva, and names nobody real", async () => {
      const edit = designAt((await named("January news")).id, true), fs = await files();
      expect(new TextDecoder().decode(fs.readFileSync(`public${edit}`))).toContain("This is where Canva opens");
      const said = JSON.stringify([await all(), await email("January news"), await email("Welcome", 1), await email("Welcome", 2)]);
      expect([...said.matchAll(/(?:@|https?:\/\/)([a-z0-9.-]+\.[a-z]{2,})/gi)].map((m) => m[1]).filter((h) => !/(^|\.)example$|^www\.w3\.org$/.test(h!))).toEqual([]);
    });
    it("its pictures are there, and small", async () => {
      const fs = await files(), size = (n: string) => fs.readFileSync(`public/crm-demo/${n}`).length, own = fs.readdirSync("public/crm-demo").filter((n) => /^(canva-.*|waves)\.png$/.test(n));
      const shown = (await all()).flatMap((d) => (d.look ? [d.look] : [])); expect(own.filter((n) => n !== "waves.png" && !shown.includes(`/crm-demo/${n}`)).sort()).toEqual(["canva-evening-2.png", "canva-evening-3.png", "canva-evening-4.png", "canva-news-2.png", "canva-open-2.png", "canva-open-3.png"]);
      for (const look of shown) expect((await pictureKind(new Blob([fs.readFileSync(`public${look}`) as BlobPart]))).ext).toBe("png");
      expect(Math.max(...own.map(size))).toBeLessThan(40_960); expect(own.reduce((n, x) => n + size(x), 0)).toBeLessThan(256_000);
    });
  });
});
