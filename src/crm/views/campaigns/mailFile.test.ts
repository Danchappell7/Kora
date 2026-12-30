/* What people really drop: Canva's ZIP, the same one unpacked, a page with its pictures, a ZIP from somebody else's tool, and all that goes wrong with them. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { checkContent } from "../../../../supabase/functions/_shared/campaigns/checks";
import { drawEmail } from "../../../../supabase/functions/_shared/campaigns/render";
import { DEFAULT_THEME } from "../../../../supabase/functions/_shared/campaigns/types";
import { zip } from "../../lib/xlsx";
import { HTML_MOST } from "./DesignerHtml";
import { type Dropped, type From, MAIL_FILES, type Opened, type Up, asItCame, bringInEmail, bringInPictures, canvaTrouble, carryOver, codeOf, dropped, filledIn, finish, fromOf, isMailFile, openMail, sameCode, toFinish, withCode, withFrom, without } from "./mailFile";
import { preparePicture, preparePieces } from "./PictureField";
import { frameDoc } from "./Preview";

vi.mock("./PictureField", async (real) => ({ ...(await real<typeof import("./PictureField")>()), preparePicture: vi.fn(), preparePieces: vi.fn() }));
// (this pretend browser's files can't be read the new way)
Blob.prototype.arrayBuffer ??= function (this: Blob) { return new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result as ArrayBuffer); r.onerror = () => no(r.error); r.readAsArrayBuffer(this); }); };
beforeEach(() => {
  vi.mocked(preparePicture).mockReset().mockImplementation(async (f) => ({ blob: f, name: f.name, w: 600, h: 400 }));
  vi.mocked(preparePieces).mockReset().mockImplementation(async (f) => [{ blob: f, name: f.name, w: 1200, h: 800 }]);
});

type Email = Extract<Opened, { kind: "email" }>;
const MB = 1024 * 1024, IMG = '<p>Hi</p><img src="images/a.png">';
const inside = async (f: Blob) => new TextDecoder().decode(await f.arrayBuffer());
const file = (name: string, data: string | Uint8Array = name, type = "") => new File([data as BlobPart], name, { type });
const zipped = async (files: Record<string, string | Uint8Array>, name = "January news.zip") => file(name, await zip(Object.entries(files).map(([name, data]) => ({ name, data }))), "application/zip");
/** Dropped side by side, or out of a folder: "January news/images/a.png". */
const loose = (files: Record<string, string | Uint8Array>): Dropped[] => Object.entries(files).map(([path, data]) => ({ path, file: file(path.slice(path.lastIndexOf("/") + 1), data) }));
const opens = async (f: File | Dropped[]) => openMail(Array.isArray(f) ? f : [{ file: f, path: f.name }]);
const email = async (f: File | Dropped[]): Promise<Email> => { const o = await opens(f); if (o.kind !== "email") throw new Error(JSON.stringify(o)); return o; };
const trouble = async (f: File | Dropped[]) => { const o = await opens(f); return o.kind === "trouble" ? o.words : `no trouble: ${o.kind}`; };
/** Every picture's own address says what was in it. */
const up: Up = async (blob) => `https://pictures.example/${encodeURIComponent(await inside(blob))}.png`;
const broughtIn = async (f: File | Dropped[]) => { const r = await bringInEmail(await email(f), up); if ("failed" in r) throw new Error(JSON.stringify(r)); return r.html; };

const LOOK = { name: "Northwind Studio", logoUrl: null, theme: DEFAULT_THEME, company: "Northwind Ltd", companyNo: "01234567", registeredOffice: "", postalAddress: "12 Example Street, Leeds", privacyUrl: null };
/** What the checks say of an email made of this code. */
const said = (html: string) => checkContent({ content: { subject: "Come in", preview: "", design: null, html }, look: LOOK, fields: [] });

/** Built like the ones Canva makes: its number in the head, every picture named there once more, no words for any of them, a button drawn for Outlook and one for everybody else, and words broken up. */
const LIKE_CANVA = `<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Transitional//EN" "http://www.w3.org/TR/xhtml1/DTD/xhtml1-transitional.dtd"><html xmlns:v="urn:schemas-microsoft-com:vml"><head><link rel="preload" as="image" href="images/0a1b.jpg"><link rel="preload" as="image" href="images/2c3d.jpg"><meta name="keywords" content="DAFexample01, BAFexample01"><!--[if !mso]><!--><style>@media (max-width:450px){.l0{width:100%!important}}</style><!--<![endif]--></head><body style="margin:0"><table><tbody><tr><td style="width:100%"><img src="images/0a1b.jpg" width="600" height="942" style="display:block;width:600px;height:auto;max-width:100%"></td></tr><tr><td><img src="images/2c3d.jpg" width="247" height="210" style="display:block;width:247px;height:auto;max-width:100%"></td></tr><tr><td align="center"><!--[if mso]><table width="202"><tbody><tr><td><![endif]--><table><tbody><tr><td><!--[if mso]><v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" href="#" style="height:54px;width:202px;" arcsize="32%"><v:stroke dashstyle="Solid"/><w:anchorlock/><v:textbox inset="0px,0px,0px,0px"><center dir="false" style="font-weight:700">Come and see us</center></v:textbox></v:roundrect><![endif]--><!--[if !mso]><!--><table role="presentation"><tbody><tr><td bgcolor="#1f5f54"><a href="#" target="_blank" ses:no-track="" style="display:block"><span style="color:#ffffff">Come and see us</span></a></td></tr></tbody></table><!--<![endif]--></td></tr></tbody></table><!--[if mso]></td></tr></tbody></table><![endif]--></td></tr><tr><td><a href="{{ view_in_browser }}"><span>See it on the web<br></span></a><a href="{{ update_preferences }}"><span>C</span><span>hoose what you get</span></a><span> or</span><a href="{{ unsubscribe }}"><span> leave</span></a><span>.</span><span>123 Anywhere St., Any City, ST 12345</span><span><br>Ring us on <a href="tel:01234567" style="text-decoration:none">01234567</a> <br>© Northwind Studio</span><br></td></tr></tbody></table></body></html>`;

describe("what was dropped", () => {
  const entry = (path: string, of?: unknown[]) => { let left = of?.slice(); return { fullPath: path, isFile: !of, isDirectory: !!of, file: (ok: (f: File) => void) => ok(file(path.slice(path.lastIndexOf("/") + 1))), createReader: () => ({ readEntries: (ok: (e: unknown[]) => void) => setTimeout(() => ok(left!.splice(0, 100))) }) }; };
  const drop = (files: File[], entries: unknown[]) => ({ files, items: entries.map((e) => ({ kind: "file", webkitGetAsEntry: () => e })) }) as unknown as DataTransfer & { files: File[]; items: unknown[] };
  it("opens a folder, and the folders in it, all of them: a browser gives a hundred names at a time", async () => {
    const many = Array.from({ length: 130 }, (_, i) => entry(`/News/images/${i}.png`));
    const got = await dropped(drop([file("News")], [entry("/News", [entry("/News/email.html"), entry("/News/.DS_Store"), entry("/News/images", many)])]));
    expect([got.length, got[0].path, got[1].path, got[130].path, got[130].file.name]).toEqual([131, "News/email.html", "News/images/0.png", "News/images/129.png", "129.png"]);
  });
  it("is read inside the drop: a moment later there's nothing left of it", async () => {
    const dt = drop([file("News"), file("b.png")], [entry("/News", [entry("/News/a.png")]), entry("/b.png")]), got = dropped(dt);
    dt.files.length = 0; dt.items.length = 0;
    expect((await got).map((d) => d.path)).toEqual(["News/a.png", "b.png"]);
    const flat = drop([file("a.png")], [null]), one = dropped(flat); flat.files.length = 0;
    expect((await one).map((d) => [d.path, d.file.name])).toEqual([["a.png", "a.png"]]);
  });
  it("stops at a few more than can be opened, however much is in there", async () => {
    const all = await dropped(drop([file("Everything")], [entry("/Everything", Array.from({ length: 5000 }, (_, i) => entry(`/Everything/${i}.png`)))]));
    expect(all.length).toBeLessThan(310); expect(await trouble(all)).toBe("There are more than 200 files in there. Bring in only the email and its pictures.");
  });
  it("knows what it can open by its name, or by its kind", () => {
    for (const [name, type] of [["a.zip", ""], ["A.ZIP", ""], ["a", "application/x-zip-compressed"], ["email.html", ""], ["a.htm", ""], ["a.png", ""], ["photo", "image/jpeg"]]) expect(isMailFile({ name, type }), name).toBe(true);
    for (const [name, type] of [["a.pdf", "application/pdf"], ["a.mp4", "video/mp4"], ["plan.xlsx", ""], ["a.pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation"], ["zip", ""]]) expect(isMailFile({ name, type }), name).toBe(false);
    for (const x of [".zip", ".html", "image/png", "image/gif"]) expect(MAIL_FILES.split(",")).toContain(x);
  });
});

describe("opening an email", () => {
  const CANVA = { "email.html": `<title>x</title><img src="images/image.png"><img src="images/image-1.png">`, "email.txt": "Hi", "images/image.png": "one", "images/image-1.png": "two" };
  it("Canva's ZIP: the page and the pictures it names, called after the ZIP", async () => {
    const o = await email(await zipped(CANVA, "January news (1).zip"));
    expect([o.name, o.html, o.lost]).toEqual(["January news", CANVA["email.html"], []]);
    expect(await Promise.all(o.pictures.map(async (p) => [p.path, p.file.name, await inside(p.file)]))).toEqual([["images/image.png", "image.png", "one"], ["images/image-1.png", "image-1.png", "two"]]);
  });
  it("one built like Canva's: what the head names once more isn't another picture, and its number is found", async () => {
    const o = await email(await zipped({ "email.html": LIKE_CANVA, "email.txt": "Hi", "images/0a1b.jpg": "a", "images/2c3d.jpg": "b" }, "Winter news.zip"));
    expect([o.name, o.id, o.lost, o.pictures.map((p) => p.path)]).toEqual(["Winter news", "DAFexample01", [], ["images/0a1b.jpg", "images/2c3d.jpg"]]);
    for (const words of ["DANCE-classes, pilates", "yoga, BAFexample01", "DAFexample01"]) expect((await email(loose({ "a.html": `<meta name="keywords" content="${words}"><p>Hi</p>` }))).id, words).toBeUndefined();
  });
  it("the same one unpacked: as a folder, or the page together with its pictures", async () => {
    const folder = await email(loose(Object.fromEntries(Object.entries(CANVA).map(([k, v]) => [`January news/${k}`, v]))));
    expect([folder.name, folder.pictures.map((p) => p.path)]).toEqual(["January news", ["images/image.png", "images/image-1.png"]]);
    const flat = await email(loose({ "image-1.png": "two", "email.html": CANVA["email.html"], "image.png": "one" }));
    expect(flat.pictures.map((p) => p.path)).toEqual(["image.png", "image-1.png"]);
    expect(await broughtIn(loose({ "image-1.png": "two", "email.html": CANVA["email.html"], "image.png": "one" }))).toBe(`<title>x</title><img src="https://pictures.example/one.png"><img src="https://pictures.example/two.png">`);
  });
  it("a ZIP in a folder, one in another ZIP, and one that a Mac made", async () => {
    const z = await zipped(CANVA);
    expect((await email([{ file: file("notes.txt"), path: "Post/notes.txt" }, { file: z, path: "Post/January news.zip" }])).name).toBe("January news");
    expect((await email(await zipped({ "January news.zip": new Uint8Array(await z.arrayBuffer()) }, "all of it.zip"))).pictures).toHaveLength(2);
    const mac = await zipped({ "News/email.html": IMG, "__MACOSX/News/._email.html": "\0\0", "News/.DS_Store": "\0", "News/images/a.png": "one", "__MACOSX/News/images/._a.png": "\0", "News/images/": "" });
    const o = await email(mac); expect([o.name, o.pictures.map((p) => p.path)]).toEqual(["January news", ["images/a.png"]]);
  });
  it("a ZIP from another tool: whatever its page is called, wherever its pictures are", async () => {
    const o = await email(await zipped({ "mail/spring.htm": `<img src="../shared/a.png"><img src="img/b.jpg">`, "mail/img/b.jpg": "b", "shared/a.png": "a", "unused.png": "never opened" }, "2026.zip"));
    expect([o.name, o.pictures.map((p) => p.path)]).toEqual(["mail", ["../shared/a.png", "img/b.jpg"]]);
    expect((await email(loose({ "a.html": "<title>Spring &amp; summer</title><p>Hi</p>" }))).name).toBe("Spring & summer");
    expect((await email(loose({ "spring sale.html": "<p>Hi</p>" }))).name).toBe("spring sale");
    for (const page of ["email.html", "index.html", "images/Index.htm"]) expect((await email(loose({ [page]: "<p>Hi</p>" }))).name, page).toBe("Campaign");
  });
  it("among several pages it takes email.html, then index.html, then the only one at the top. Else it asks", async () => {
    const pages = async (...names: string[]) => { const f = await zipped(Object.fromEntries(names.map((n) => [n, `<p>${n}</p>`]))), o = await opens(f); return o.kind === "email" ? o.html : o.kind === "trouble" ? o.words : o.kind; };
    expect(await pages("a.html", "index.html", "deep/email.html")).toBe("<p>deep/email.html</p>");
    expect(await pages("a.html", "index.html", "help/index.html")).toBe("<p>index.html</p>");
    expect(await pages("help/a.html", "news.html", "help/b.html")).toBe("<p>news.html</p>");
    expect(await pages("a.html", "b.html", "c.html")).toBe("There are 3 emails in there. Unpack it on your computer, then drop one of them together with its pictures.");
    expect(await trouble(loose({ "1/email.html": "<p>1</p>", "2/email.html": "<p>2</p>" }))).toBe("There are 2 emails in there. Bring in one of them together with its pictures.");
  });
  it("says which pictures it names that aren't there, and doesn't call anything else one", async () => {
    const o = await email(await zipped({ "email.html": `<style>@import url(css/a.css); @font-face { src: url("fonts/a.woff2") } v\\:* { behavior: url(#default#VML) }</style><img src="images/a.png"><img src="images/my%20photo.jpg"><img src="./images/my%20photo.jpg"><img src="{{ logo }}/x.png"><img src="*|LOGO|*.png"><img src="https://x.example/b.png"><img src="//x.example/b.png"><img src="data:image/png;base64,AA=="><img src="cid:b.png"><img src=""><table background="white"><img srcset="images/a.png 2x, images/gone.webp 600w">`, "images/a.png": "a" }));
    expect(o.lost).toEqual(["images/my photo.jpg", "images/gone.webp"]);
    // still at Canva, among others that did come along
    expect((await email(await zipped({ "email.html": `${IMG}<img src="https://export-download.canva.com/x/b.png">`, "images/a.png": "a" }))).lost).toEqual(["https://export-download.canva.com/x/b.png"]);
  });
  it("reads the letters of an old page right", async () => {
    expect((await email(await zipped({ "index.html": Uint8Array.from("<p>£5 café</p>", (c) => c.charCodeAt(0)) }))).html).toBe("<p>£5 café</p>");
  });
  it("gives a picture its kind when nothing says it, or it couldn't be opened", async () => {
    const o = await email(await zipped({ "email.html": `<img src="a.avif"><img src="images/b"><img src="c.png">`, "a.avif": "a", "images/b": "b", "c.png": "c" }));
    expect(o.pictures.map((p) => p.file.type)).toEqual(["image/avif", "image/unknown", ""]);
  });
});

describe("opening pictures", () => {
  it("Canva's pages come in their own order: 1, 2, 10", async () => {
    const o = await opens(await zipped({ "10.png": "ten", "1.png": "one", "2.png": "two", "__MACOSX/._1.png": "", "thumbs.db": "" }, "Open evening.zip"));
    expect(o).toMatchObject({ kind: "pictures", name: "Open evening" });
    expect(await Promise.all((o as Extract<Opened, { kind: "pictures" }>).files.map(inside))).toEqual(["one", "two", "ten"]);
  });
  it("one or more by themselves, called after the first when that has a name", async () => {
    const one = file("Open evening.png", "x", "image/png");
    expect(await opens(one)).toEqual({ kind: "pictures", name: "Open evening", files: [one] });
    expect(await opens(loose({ "2.png": "", "1.png": "" }))).toMatchObject({ name: "Campaign", files: [{ name: "1.png" }, { name: "2.png" }] });
    expect(await opens(loose({ "Open evening/2.png": "", "Open evening/1.png": "", "Open evening/LICENSE": "" }))).toMatchObject({ name: "Open evening", files: [{ name: "1.png" }, { name: "2.png" }] });
  });
});

describe("what can't be opened, and what to do instead", () => {
  const big = (n: number) => { const f = file("January news.zip", "x", "application/zip"); Object.defineProperty(f, "size", { value: n }); return f; };
  const locked = async () => { const b = new Uint8Array(await (await zipped({ "email.html": IMG })).arrayBuffer()), v = new DataView(b.buffer); for (let i = 0; i + 4 < b.length; i++) if (v.getUint32(i, true) === 0x02014b50) b[i + 8] |= 1; return file("a.zip", b); };
  const iframe = `<div style="position:relative"><iframe loading="lazy" src="https:&#x2F;&#x2F;www.canva.com&#x2F;design&#x2F;DAFexample01&#x2F;view?embed" allowfullscreen></iframe></div><a href="https://www.canva.com/design/DAFexample01/view">News</a> by Ada`;
  it.each<[string, () => Promise<File | Dropped[]> | File | Dropped[], string]>([
    ["nothing", () => [], "There’s nothing in there. Download it again, then bring it in."],
    ["an empty ZIP", () => file("a.zip", Uint8Array.from([0x50, 0x4b, 5, 6, ...Array(18).fill(0)])), "There’s nothing in there. Download it again, then bring it in."],
    ["a ZIP that isn't one", () => file("a.zip", "<html>Sign in to download</html>"), "That ZIP couldn’t be opened. Download it again, then bring it in."],
    ["half a ZIP", async () => file("a.zip", new Uint8Array(await (await zipped({ "email.html": IMG.repeat(99), "images/a.png": "a" })).arrayBuffer()).slice(0, 200)), "That ZIP couldn’t be opened. Download it again, then bring it in."],
    ["one with a password", locked, "That ZIP has a password. Unpack it on your computer, then drop the folder here."],
    ["one that's too big", () => big(25.4 * MB), "That ZIP is over 20 MB. Unpack it on your computer, then drop the folder here."],
    ["one that swells", () => zipped({ "email.html": IMG, "images/a.png": new Uint8Array(61 * MB) }), "There’s more than 60 MB in that ZIP. Unpack it on your computer, then drop the folder here."],
    ["one with only empty folders", () => zipped({ "News/": "", "News/images/": "" }), "There’s nothing in there. Download it again, then bring it in."],
    ["one in one in one in one", async () => { let z = await zipped({ "email.html": "<p>Hi</p>" }); for (let i = 0; i < 3; i++) z = await zipped({ "a.zip": new Uint8Array(await z.arrayBuffer()) }); return z; }, "There’s no email or picture in there. Bring in the ZIP from Canva, a page of HTML with its pictures, or a PNG, JPG or GIF."],
    ["one with too much in it", () => zipped(Object.fromEntries(Array.from({ length: 201 }, (_, i) => [`${i}.png`, ""]))), "There are more than 200 files in there. Bring in only the email and its pictures."],
    ["two ZIPs", async () => [{ file: await zipped({}), path: "a.zip" }, { file: await zipped({}), path: "b.zip" }], "Those are several ZIPs. Bring in one at a time."],
    ["the page alone", () => loose({ "email.html": IMG }), "Its pictures aren’t with it. Bring in the whole ZIP, or drop the folder they’re in together."],
    ["the page alone, with somebody else's picture", () => loose({ "email.html": IMG, "b.png": "b" }), "Its pictures aren’t with it. Bring in the whole ZIP, or drop the folder they’re in together."],
    ["a ZIP without its pictures", () => zipped({ "email.html": IMG }), "Its pictures aren’t in that ZIP. Download it again, and bring in the whole ZIP."],
    ["a PDF from Canva", () => file("January news.pdf", "x", "application/pdf"), "An email can’t show a PDF. Download it from Canva again as PNG, or as HTML and images if it’s an email."],
    ["videos from Canva", () => zipped({ "1.mp4": "x", "2.mp4": "x" }), "An email can’t play a video. Download it from Canva again as a GIF or a PNG."],
    ["a presentation", () => file("Prices.pptx", "PK"), "An email can’t show a presentation. Download it from Canva again as PNG."],
    ["something else altogether", () => loose({ "notes.txt": "x", "b.psd": "x" }), "There’s no email or picture in there. Bring in the ZIP from Canva, a page of HTML with its pictures, or a PNG, JPG or GIF."],
    ["code over the limit", () => loose({ "email.html": "x".repeat(HTML_MOST + 1) }), "That’s 1,000,001 letters of code, and 1,000,000 is the most. Pictures belong on the web, not inside the code."],
    ["Canva's code for websites", () => loose({ "news.html": iframe }), "That’s Canva’s code for websites, and an email can’t show it. In Canva, choose Share, then Download, then HTML and images."],
    ["code whose pictures are still at Canva", () => loose({ "news.html": `<td style="background:url(https://document-export.canva.com/a/b.png?X=1)">Hi</td>` }), "Its pictures are still at Canva, and won’t stay there for long. In Canva, choose Share, then Download, then HTML and images."],
  ])("%s", async (_what, made, words) => {
    expect(await trouble(await made())).toBe(words);
    expect(words).not.toMatch(/undefined|NaN|null|['"!—]|\bplease\b|\busers?\b|recipient/i);
  });
  it("a file that's gone since is said as well", async () => { const f = file("a.zip"); f.arrayBuffer = async () => { throw new DOMException("gone", "NotReadableError"); }; expect(await trouble(f)).toBe("That file couldn’t be read. Bring it in again."); });
  it("tells pasted code the same way, and has nothing to say about a link to Canva, or a picture elsewhere", () => {
    expect(canvaTrouble(iframe)).toMatch(/code for websites/); for (const at of ["https://media.canva.com/a.png", "//export-download.canva.com/a.png", "https://eu.canva-files.example/a.png"]) expect(canvaTrouble(`<img src="${at}">`), at).toMatch(/still at Canva/);
    expect(canvaTrouble(`<a href="https://www.canva.com/design/DAFexample01">See it</a><img src="https://canvas-prints.example/a.png"><img src="https://notcanva.example/a.png"><img src="https://northwind.example/from-canva/a.png"><img src="images/canva.png">`)).toBeNull();
  });
});

describe("which picture an address means", () => {
  const there = { "images/a.png": "A", "old/images/a.png": "OLD", "images/my photo (1).png": "PHOTO", "images/cafe\u0301.png": "CAFE", "images/photo #1.png": "HASH", "images/a&b.png": "AND", "images/50% off.png": "OFF", "Images/B.PNG": "B", "shared/deep/c.png": "C", "icons/one.png": "ICON", "headers/one.png": "HEADER" };
  const seen = async (address: string) => /src="([^"]*)"/.exec(await broughtIn(await zipped({ "email.html": `<img src="${address}"><img src="images/a.png">`, ...there })))![1];
  it.each([
    ["as it stands", "images/a.png", "A"], ["./", "./images/a.png", "A"], ["a leading /", "/images/a.png", "A"], ["backslashes", "images\\a.png", "A"], ["other capitals", "images/b.png", "B"], ["%20", "images/my%20photo%20(1).png", "PHOTO"], ["spaces", " images/my photo (1).png ", "PHOTO"],
    ["an accent", "images/café.png", "CAFE"], ["an accent, written out", "images/caf%C3%A9.png", "CAFE"], ["a # in its name", "images/photo%20%231.png", "HASH"], ["a # in its name, as it is", "images/photo #1.png", "HASH"], ["&amp;", "images/a&amp;b.png", "AND"], ["a % in its name", "images/50%25%20off.png", "OFF"],
    ["something after it", "images/a.png?v=3#top", "A"], ["..", "images/../images/a.png", "A"], [".. past the top", "../images/a.png", "A"], ["where it was on somebody's computer", "file:///C:/Users/ada/News/images/a.png", "A"], ["the same without file:", "C:\\Users\\ada\\News\\images\\a.png", "A"],
    ["a folder that has moved", "deep/c.png", "C"], ["its name alone", "c.png", "C"], ["two of one name, each in its own folder", "headers/one.png", "HEADER"], ["the other one", "icons/one.png", "ICON"],
  ])("%s", async (_what, address, is) => { expect(await seen(address)).toBe(`https://pictures.example/${encodeURIComponent(is)}.png`); });
  it("is never a guess: of two that are as like it as each other it's neither, nor one out of another folder", async () => {
    for (const a of ["one.png", "footers/a.png", "images/one.png"]) expect((await email(await zipped({ "email.html": `<img src="${a}"><img src="images/a.png">`, ...there }))).lost, a).toEqual([a]);
    const o = await email(await zipped({ "email.html": `<img src="one.png"><img src="icons/one.png">`, ...there }));
    expect([o.pictures.map((p) => p.path), o.lost]).toEqual([["icons/one.png"], ["one.png"]]);
    // (when only one of the two went up, that still isn't it)
    expect(await bringInEmail(o, up)).toEqual({ html: `<img src="https://pictures.example/ICON.png">` });
  });
});

describe("the addresses go in", () => {
  const PICS = { "images/a.png": "a", "images/b (1).png": "b", "images/a,b.png": "c" }, A = "https://pictures.example/a.png", B = "https://pictures.example/b.png", C = "https://pictures.example/c.png";
  it.each([
    ["a picture, however it's written", `<img src="images/a.png" alt=Image><IMG  SRC = 'images/a.png'\n><img src=images/a.png><img alt="a > b" src=images/a.png/>`, `<img src="${A}" alt=Image><IMG  SRC = '${A}'\n><img src="${A}"><img alt="a > b" src="${A}">`],
    ["one for sharper screens", `<img srcset="images/a.png 1x, images/a,b.png 2x,images/gone.png 3x" src="images/a.png"><source srcset='images/a.png'>`, `<img srcset="${A} 1x, ${C} 2x,images/gone.png 3x" src="${A}"><source srcset='${A}'>`],
    ["one behind a cell", `<body background=images/a.png><td background="images/b (1).png">`, `<body background="${A}"><td background="${B}">`],
    ["one in a tag's style", `<td style="font-family:&quot;Open Sans&quot;,'Arial';background:#fff url(&quot;images/b (1).png&quot;) no-repeat;color:red"><td style='background-image: url( images/a.png )'><td style="background:URL('images/b (1).png')">`, `<td style="font-family:&quot;Open Sans&quot;,'Arial';background:#fff url(&quot;${B}&quot;) no-repeat;color:red"><td style='background-image: url(${A})'><td style="background:URL('images/b (1).png')">`.replace("URL('images/b (1).png')", `url('${B}')`)],
    ["one in a style sheet", `<style type="text/css">.a > b { background: url(images/a.png) } .c { background-image: url("images/b (1).png"), url(images/b\\ \\(1\\).png) } .d { behavior: url(#default#VML) }</style >`, `<style type="text/css">.a > b { background: url(${A}) } .c { background-image: url("${B}"), url(${B}) } .d { behavior: url(#default#VML) }</style >`],
    ["what only Outlook reads", `<!--[if gte mso 9]><v:rect><v:fill type="tile" src="images/a.png" color="#fff" /></v:rect><v:image src='images/b (1).png'/><style>p{background:url(images/a.png)}</style><![endif]--><!--[if !mso]><!--><img src="images/a.png"><!--<![endif]-->`, `<!--[if gte mso 9]><v:rect><v:fill type="tile" src="${A}" color="#fff" /></v:rect><v:image src='${B}'/><style>p{background:url(${A})}</style><![endif]--><!--[if !mso]><!--><img src="${A}"><!--<![endif]-->`],
    ["one in a comment that's in another", `<!--[if mso]><p><!--[if gte mso 9]><img src="images/a.png"><![endif]-->`, `<!--[if mso]><p><!--[if gte mso 9]><img src="${A}"><![endif]-->`],
  ])("%s, and everything else stays letter for letter", async (_what, was, now) => { expect(await broughtIn(await zipped({ "email.html": `<!DOCTYPE html>\n${was}\r\n  <p>images/a.png &amp; “more” &nbsp;</P>`, ...PICS }))).toBe(`<!DOCTYPE html>\n${now}\r\n  <p>images/a.png &amp; “more” &nbsp;</P>`); });
  it("not where it isn't a picture: words, a link, a comment, a script, half a tag at the end", async () => {
    const rest = `<a href="images/a.png">images/a.png</a><!-- <img src="images/a.png"> --><script>x="images/a.png"</script><img data-src="images/a.png"><img alt="images/a.png" src="https://x.example/images/a.png"><img src="images/a.png`;
    expect(await broughtIn(await zipped({ "email.html": `<img src="images/a.png">${rest}`, ...PICS }))).toBe(`<img src="${A}">${rest}`);
  });
  it("an address with an & or a quote in it can't break the code", async () => {
    const r = await bringInEmail(await email(await zipped({ "email.html": `<img src="images/a.png"><td style="background:url('images/a.png')">`, ...PICS })), async () => `https://x.example/?a=1&b="2"`);
    expect(r).toEqual({ html: `<img src="https://x.example/?a=1&amp;b=&quot;2&quot;"><td style="background:url('https://x.example/?a=1&amp;b=&quot;2&quot;')">` });
  });
});

describe("bringing it in", () => {
  const many = (n: number) => zipped({ "email.html": Array.from({ length: n }, (_, i) => `<img src="images/${i}.png">`).join(""), ...Object.fromEntries(Array.from({ length: n }, (_, i) => [`images/${i}.png`, `${i}`])) });
  /** Goes up when it's told to. */
  const slowly = () => { const go: (() => void)[] = []; let most = 0, now = 0; const up = vi.fn((_b: Blob, name: string) => new Promise<string>((ok) => { most = Math.max(most, ++now); go.push(() => { now--; ok(`https://pictures.example/${name}`); }); })); return { up, go, most: () => most }; };
  const rest = () => new Promise((ok) => setTimeout(ok, 5));

  it("sends the same picture once, however often it's named, and as one that stands in code", async () => {
    const o = await email(await zipped({ "email.html": `<img src="images/a.png"><img src="./images/A.png">`.repeat(5), "images/a.png": "a" })), send = vi.fn(up);
    const r = await bringInEmail(o, send);
    expect(send.mock.calls.map(([, name, forCode]) => [name, forCode])).toEqual([["a.png", true]]);
    expect(vi.mocked(preparePicture).mock.calls.map((c) => c.slice(1))).toEqual([[undefined, true]]);
    expect("html" in r && r.html).toBe(`<img src="https://pictures.example/a.png">`.repeat(10));
  });
  it("four at a time, saying how far it is", async () => {
    const s = slowly(), on = vi.fn(), r = bringInEmail(await email(await many(6)), s.up, { on });
    await rest(); expect(s.up).toHaveBeenCalledTimes(4);
    while (s.go.length) { s.go.shift()!(); await rest(); }
    expect([await r, s.most()]).toEqual([{ html: expect.stringContaining("https://pictures.example/5.png") }, 4]);
    expect(on.mock.calls.map(([g]) => g)).toEqual([0, 1, 2, 3, 4, 5, 6].map((done) => ({ done, of: 6 })));
    // (with all its pictures on the web there's nothing to say)
    const web = `<img src="https://x.example/a.png">`, quiet = vi.fn(); expect(await bringInEmail(await email(loose({ "a.html": web })), up, { on: quiet })).toEqual({ html: web }); expect(quiet).not.toHaveBeenCalled();
  });
  it("gives nothing half done: says what didn't arrive and why, and trying again only sends that", async () => {
    const o = await email(await many(5)), kept = new Map<string, string>(), bad = vi.fn<Up>(async (b, name) => { if (name === "3.png") throw new TypeError("Failed to fetch"); if (name === "1.png") throw new Error("That picture is over 5 MB. Make it smaller."); return up(b, name); });
    expect(await bringInEmail(o, bad, { kept })).toEqual({ failed: [{ path: "images/1.png", why: "That picture is over 5 MB. Make it smaller." }, { path: "images/3.png", why: "It didn’t arrive. Check you’re online and try again." }] });
    const again = vi.fn(up), on = vi.fn(), r = await bringInEmail(o, again, { kept, on });
    expect(again.mock.calls.map(([, name]) => name).sort()).toEqual(["1.png", "3.png"]); expect(on.mock.calls.map(([g]) => g.done)).toEqual([3, 4, 5]);
    expect("html" in r && r.html.match(/pictures\.example/g)).toHaveLength(5);
  });
  it("says it when a picture can't be used at all, and does without it when it's told to", async () => {
    vi.mocked(preparePicture).mockImplementation(async (f) => { if (f.name === "1.png") throw new Error("Mail apps don’t show SVG pictures. Save it as a PNG and add that."); return { blob: f, name: f.name, w: 1, h: 1 }; });
    const o = await email(await zipped({ "email.html": `<img src="images/0.png"><img src="images/1.png"><img src="old/images/1.png">`, "images/0.png": "0", "images/1.png": "1", "old/images/1.png": "2" }));
    const r = await bringInEmail({ ...o, pictures: o.pictures.slice(0, 2) }, up);
    expect(r).toEqual({ failed: [{ path: "images/1.png", why: "Mail apps don’t show SVG pictures. Save it as a PNG and add that.", refused: true }] });
    vi.mocked(preparePicture).mockImplementation(async (f) => ({ blob: f, name: f.name, w: 1, h: 1 }));
    expect(await bringInEmail(without(o, ["images/1.png"]), up)).toEqual({ html: `<img src="https://pictures.example/0.png"><img src="https://pictures.example/2.png">` });
  });
  it("does without one wherever it's named, however it's written there, and nothing of it is in the way of sending", async () => {
    const WORDS = "Come in, all of you, on Friday from ten in the morning until late: tea, cake and a look round the new hall", o = await email(await zipped({ "email.html": `<style>.a{background:url(images/gone.png)}</style><p>${WORDS}</p><a href="#"><img src="./Images/drawing.svg" width="20"></a><img src="images/a.png" srcset="images/a.png 1x, images/gone.png 2x" alt="Our hall"><td background="images/gone.png" style="background-image:url('images/gone.png')"><!--[if mso]><v:fill src="images/gone.png"/><img src="images/gone.png"><![endif]--></td>`, "images/a.png": "a", "images/drawing.svg": "<svg/>" }));
    expect([o.pictures.map((p) => p.path), o.lost]).toEqual([["images/drawing.svg", "images/a.png"], ["images/gone.png"]]);
    const r = await bringInEmail(without(o, ["images/drawing.svg"]), up), html = "html" in r ? r.html : "";
    expect(html).toBe(`<style>.a{background:url()}</style><p>${WORDS}</p><a href="#"></a><img src="https://pictures.example/a.png" srcset="https://pictures.example/a.png 1x, images/gone.png 2x" alt="Our hall"><td background="" style="background-image:url('')"><!--[if mso]><v:fill src=""/><![endif]--></td>`);
    expect(said(html.replace(/ srcset="[^"]*"/, ""))).toEqual([]); expect(toFinish(html).links).toEqual([]);
  });
  it("stopped, it's over at once, and nothing more goes up", async () => {
    const s = slowly(), stop = new AbortController(), on = vi.fn(), r = bringInEmail(await email(await many(9)), s.up, { signal: stop.signal, on });
    await rest(); stop.abort();
    await expect(r).rejects.toMatchObject({ name: "AbortError" });
    s.go.forEach((go) => go()); await rest();
    expect(s.up).toHaveBeenCalledTimes(4); expect(on.mock.calls).toEqual([[{ done: 0, of: 9 }]]);
    await expect(bringInEmail(await email(await many(1)), s.up, { signal: stop.signal })).rejects.toMatchObject({ name: "AbortError" }); expect(s.up).toHaveBeenCalledTimes(4);
    // (stopped while it's still being made smaller)
    const again = new AbortController(); vi.mocked(preparePicture).mockImplementation(async (f) => { again.abort(); return { blob: f, name: f.name, w: 1, h: 1 }; });
    await expect(bringInEmail(await email(await many(1)), s.up, { signal: again.signal })).rejects.toMatchObject({ name: "AbortError" }); await rest(); expect(s.up).toHaveBeenCalledTimes(4);
  });
  it("pictures by themselves: in their order, a tall one in its pieces, and again only what's missing", async () => {
    vi.mocked(preparePieces).mockImplementation(async (f) => (f.name === "tall.png" ? [1700, 900].map((h, i) => ({ blob: file(`${i}`, `tall${i}`), name: `tall-${i + 1}.png`, w: 1200, h })) : [{ blob: f, name: f.name, w: 1200, h: 800 }]));
    const files = [file("tall.png"), file("b.png"), file("c.png")], kept = new Map(); let down = true;
    const send = vi.fn<Up>(async (b, name, forCode) => { if (down && name === "b.png") throw new TypeError("Load failed"); expect(forCode).toBeFalsy(); return up(b, name); });
    expect(await bringInPictures(files, send, { kept })).toEqual({ failed: [{ path: "b.png", why: "It didn’t arrive. Check you’re online and try again." }] });
    down = false; send.mockClear();
    expect(await bringInPictures(files, send, { kept })).toEqual({ pictures: [{ url: "https://pictures.example/tall0.png", w: 1200, h: 1700, more: [{ url: "https://pictures.example/tall1.png", w: 1200, h: 900 }] }, { url: "https://pictures.example/b.png.png", w: 1200, h: 800 }, { url: "https://pictures.example/c.png.png", w: 1200, h: 800 }] });
    expect(send).toHaveBeenCalledTimes(1); expect(vi.mocked(preparePieces).mock.calls.every((c) => c[2] === true)).toBe(true);
  });
});

describe("their own way to unsubscribe", () => {
  const drawn = (to: string, words: string) => `<!--[if mso]><v:roundrect href="${to}"><center>${words}</center></v:roundrect><![endif]--><a href="${to}"><span>${words}</span></a>`, TEXT = "<p>Come in, all of you, on Friday from ten in the morning until late: tea, cake and a look round the new hall</p>";
  const comesIn = (x: string) => broughtIn(loose({ "email.html": TEXT + x })), OURS = "{{unsubscribe}}";
  it("that goes nowhere is ours once it's in, for Outlook too: it isn't asked for, and nothing stops it", async () => {
    for (const words of ["Unsubscribe", "Click here to unsubscribe", "Opt out", "Opt-out of these emails"]) for (const to of ["", "#", "#gone", "http://", "unsubscribe.html", "javascript:void(0)", "https://www.reallygreatsite.com"]) {
      const html = await comesIn(drawn(to, words)); expect(html, `${words} ${to}`).toBe(TEXT + drawn(OURS, words)); expect([toFinish(html).links, filledIn(html).links, said(html)], `${words} ${to}`).toEqual([[], [], []]);
    }
    expect(await comesIn(`<a href="#"><img src="https://x.example/a.png" alt="Unsubscribe"></a>`)).toContain(`<a href="${OURS}">`);
  });
  it("is everybody's own when it's sent, and our own line is under it all the same", async () => {
    const { html, text } = drawEmail({ content: { subject: "Come in", preview: "", design: null, html: await comesIn(drawn("#", "Unsubscribe")) }, look: LOOK, h: (f) => f, to: (url) => url, leave: "https://links.example/e/u/{{k}}", pixel: null });
    expect([...html.matchAll(/<(v:roundrect|a)\b[^>]*href="https:\/\/links\.example\/e\/u\/\{\{k\}\}"/g)].map((m) => m[1])).toEqual(["v:roundrect", "a", "a", "a"]);
    expect(html).not.toContain(OURS); expect(html).toContain("You’re getting this because"); expect(text).toContain("Unsubscribe, or choose what you get: https://links.example/e/u/{{k}}");
  });
  it("one with an address of its own stays as it is, and still stops it: no other address would put that right", async () => {
    for (const to of ["https://northwind.example/leave", "https://click.northwind.example/?qs=0123456789abcdef", "{{leave_url}}"]) {
      const x = drawn(to, "Unsubscribe"), html = await comesIn(x); expect(html, to).toBe(TEXT + x); expect(toFinish(html).links, to).toEqual([]);
      expect(said(html).filter((p) => p.level === "stop").map((p) => p.message), to).toEqual([expect.stringContaining("isn’t our way to unsubscribe")]);
    }
  });
  it("nothing else becomes one: another button, one kind of email, or a place to jump to", async () => {
    for (const x of [drawn("#", "Book now"), drawn("", "Opt out of Mother’s Day emails"), `<p id="leave">Unsubscribe</p><a href="#leave">How to unsubscribe</a>`]) expect(await comesIn(x), x).toBe(TEXT + x);
  });
});

describe("a picture that's taller than Outlook shows", () => {
  /** Everything there is `h` tall at 1,200 wide, and drawn again as wide as it's asked for. */
  const tall = (h: number, type = "image/jpeg") => {
    const made = (f: File, name: string, w: number, h: number) => ({ blob: new File([f], name, { type }), name, w, h });
    vi.mocked(preparePicture).mockImplementation(async (f, wide = 1200) => made(f, f.name, wide, Math.round((h * wide) / 1200)));
    vi.mocked(preparePieces).mockImplementation(async (f) => Array.from({ length: Math.ceil(h / 1700) }, (_, i) => ({ ...made(f, f.name, 1200, Math.min(1700, h - i * 1700)), blob: new Blob([`a${i + 1}`]) })));
  };
  const html = async (page: string) => broughtIn(await zipped({ "email.html": page, "images/a.png": "a" })), wides = () => vi.mocked(preparePicture).mock.calls.map((c) => c[1]);
  const A = "https://pictures.example/a.png", [A1, A2, A3] = [1, 2, 3].map((i) => `https://pictures.example/a${i}.png`);

  it("is made smaller while it stays sharp where it's shown, and its tag is the one it was", async () => {
    tall(1884); const img = (at: string) => `<td><img src="${at}" width="600" height="942" style="display:block;width:600px;height:auto"></td>`;
    expect(await html(img("images/a.png"))).toBe(img(A)); expect(wides()).toEqual([undefined, 1082]); expect(preparePieces).not.toHaveBeenCalled();
    // (one that's shown small can be made smaller than that)
    tall(3000); expect(await html(`<img src="images/a.png" width="250">`)).toBe(`<img src="${A}" width="250">`); expect(wides().slice(2)).toEqual([undefined, 680]);
  });
  it("else it's cut, and the pieces stand right under each other, each as tall as it is, and said once what they show", async () => {
    tall(4250);
    expect(await html(`<p>Hi</p>\n<a href="https://northwind.example"><img src="images/a.png" width="600" height="2125" alt="Our week" style="display:block;width:600px;height:2125px;line-height:20px"/></a> <p>images/a.png</p>`))
      .toBe(`<p>Hi</p>\n<a href="https://northwind.example">${[[A1, 850, "Our week"], [A2, 850, ""], [A3, 425, ""]].map(([at, h, alt]) => `<img src="${at}" width="600" height="${h}" alt="${alt}" style="display:block;width:600px;height:${h}px;line-height:20px"/>`).join("")}</a> <p>images/a.png</p>`);
    // nothing said of it, and nothing that keeps two pictures from standing beside each other
    const bare = await html(`<img src="images/a.png">`); expect(bare).toBe(`<img style="display:block;" src="${A1}">${[A2, A3].map((at) => `<img alt="" style="display:block;" src="${at}">`).join("")}`);
    expect(toFinish(bare).pictures).toEqual([{ n: 0, src: A1 }]);
    // (where it's shown in two sizes, the wider one says how sharp it has to be. Outlook's own copy is cut as well)
    tall(3000); expect((await html(`<img src="images/a.png" width="250"><!--[if mso]><img src="images/a.png" width="600"><![endif]-->`)).match(/<img /g)).toHaveLength(4);
  });
  it("stays whole where only one address can stand: behind a cell, for sharper screens, and one that moves", async () => {
    tall(4250);
    expect(await html(`<td background="images/a.png">`)).toBe(`<td background="${A}">`); expect(wides()).toEqual([undefined]);
    for (const page of [`<img src="images/a.png"><td background="images/a.png">`, `<img src="images/a.png" srcset="images/a.png 2x">`, `<img src="images/a.png" srcset="https://x.example/b.png 2x">`]) { vi.mocked(preparePicture).mockClear(); expect(await html(page)).toBe(page.split("images/a.png").join(A)); expect(wides()).toEqual([undefined, 480]); }
    tall(4250, "image/gif"); expect(await html(`<img src="images/a.png">`)).toBe(`<img src="${A}">`); expect(preparePieces).not.toHaveBeenCalled();
  });
  it("and trying again doesn't send what's up already", async () => {
    tall(4250); const o = await email(await zipped({ "email.html": `<img src="images/a.png"><img src="images/b.png">`, "images/a.png": "a", "images/b.png": "b" })), kept = new Map<string, string>();
    expect(await bringInEmail(o, async (b, name) => { if (name === "b.png") throw new TypeError("Load failed"); return up(b, name); }, { kept })).toMatchObject({ failed: [{ path: "images/b.png" }] });
    const again = vi.fn(up), r = await bringInEmail(o, again, { kept });
    expect(again.mock.calls.map((c) => c[1])).toEqual(["b.png", "b.png", "b.png"]); expect("html" in r && r.html.match(/<img /g)).toHaveLength(6);
  });
});

describe("a picture that's right as it is", () => {
  const HERE = { w: 600, h: 400 }, two = (n: number) => [n >> 8, n & 255], four = (n: number) => [...two(n >>> 16), ...two(n & 65535)], letters = (s: string) => [...s].map((c) => c.charCodeAt(0));
  const part = (kind: number, ...data: number[]) => [0xff, kind, ...two(data.length + 2), ...data], chunk = (kind: string, ...data: number[]) => [...four(data.length), ...letters(kind), ...data, 0, 0, 0, 0];
  const jpeg = (more: number[] = [], { w, h } = HERE, colours = 3) => new Uint8Array([0xff, 0xd8, ...part(0xe0, ...letters("JFIF")), ...more, ...part(0xdb, 1, 2), ...part(0xc0, 8, ...two(h), ...two(w), colours), ...part(0xc4, 1), ...part(0xda, 1), 1, 2, 3]);
  const png = (more: number[] = [], { w, h } = HERE) => new Uint8Array([0x89, ...letters("PNG\r\n\x1a\n"), ...chunk("IHDR", ...four(w), ...four(h), 8, 2), ...chunk("IDAT", 1, 2, 3), ...more, ...chunk("IEND")]);
  /** What went up of it: the file itself, or what was drawn. */
  const went = async (data: Uint8Array, html = IMG) => {
    vi.mocked(preparePicture).mockImplementation(async () => ({ blob: new Blob(["drawn"], { type: "image/jpeg" }), name: "a.jpg", ...HERE }));
    const o = await email(loose({ "email.html": html, "images/a.png": data })), up = vi.fn<Up>(async () => "https://pictures.example/a.jpg"); await bringInEmail(o, up);
    return up.mock.calls[0][0] === o.pictures[0].file ? "the file" : await inside(up.mock.calls[0][0]);
  };
  it("stays the very file it was: drawn again it would lose a little", async () => {
    for (const x of [jpeg(), png(), png(chunk("pHYs", 1))]) expect(await went(x)).toBe("the file");
    expect(await went(jpeg(), `<td background="images/a.png">x</td>`)).toBe("the file");
  });
  it.each<[string, Uint8Array]>([
    ["says where it was taken, or which way up it goes", jpeg(part(0xe1, ...letters("Exif")))], ["says something else", jpeg(part(0xfe, ...letters("Ada")))], ["has colours of its own", jpeg(part(0xe2, ...letters("ICC_PROFILE")))], ["is made for print", jpeg([], HERE, 4)],
    ["says who made it, as a PNG", png(chunk("iTXt", ...letters("XML:com.adobe.xmp")))], ["says where it was taken, as a PNG", png(chunk("eXIf", 1))], ["has something in it that nobody knows here", png(chunk("caBX", 1))],
    ["is wider than an email needs", jpeg([], { w: 2400, h: 1600 })], ["is wider than an email needs, as a PNG", png([], { w: 2400, h: 1600 })], ["is heavy", new Uint8Array([...jpeg(), ...new Uint8Array(600 * 1024)])], ["breaks off", jpeg().slice(0, 30)], ["isn't what its name says", new Uint8Array(letters("RIFF....WEBP"))],
  ])("is drawn again when it %s", async (_what, x) => { expect(await went(x)).toBe("drawn"); });
});

describe("where it came from", () => {
  const HTML = "<!DOCTYPE html>\n<p>Hi</p>", canva: From = { by: "canva", id: "DAFexample01", page: 1, at: "2026-12-29T10:00:00Z", title: "January news" };
  it("stands at the very top, can be read back, and goes without a trace", () => {
    expect(withFrom(HTML, canva)).toBe(`<!-- kanbo-from canva DAFexample01 1 2026-12-29T10:00:00Z January%20news -->\n${HTML}`);
    for (const from of [canva, { by: "file", title: "Spring – “half price” --><script>x</script> 100% 🎉" }, { by: "file", title: "" }, { by: "file", title: "January news", id: "DAFexample01" }, { by: "file", title: "", id: "DAF-_ample" }] as From[]) { const html = withFrom(HTML, from); expect(fromOf(html)).toEqual(from); expect(html.indexOf("-->")).toBe(html.indexOf(" -->") + 1); expect(withFrom(html, null)).toBe(HTML); expect(withFrom(withFrom(html, canva), from)).toBe(html); }
    expect(withFrom(HTML, null)).toBe(HTML); expect(fromOf(HTML)).toBeNull(); expect(fromOf(`<p>x</p>${withFrom("", canva)}`)).toBeNull();
  });
  it("only takes a number that can be one", () => {
    expect(withFrom(HTML, { by: "file", title: "News", id: "DAFexample01" })).toBe(`<!-- kanbo-from file DAFexample01 News -->\n${HTML}`);
    for (const id of ["DAF", "D".repeat(41), "DAF/../01", "--><script>"]) expect(withFrom(HTML, { by: "file", title: "News", id })).toBe(`<!-- kanbo-from file News -->\n${HTML}`);
  });
  it("takes any title there is, half an emoji and all", () => { expect(fromOf(withFrom(HTML, { by: "file", title: `${"a".repeat(199)}🎉` }))).toEqual({ by: "file", title: "a".repeat(199) }); });
});

describe("what's left to fill in", () => {
  it("in one built like Canva's: the button once, the pictures without words, and Canva's own address", () => {
    expect(toFinish(LIKE_CANVA)).toEqual({ links: [{ n: 1, words: "Come and see us" }], pictures: [{ n: 0, src: "images/0a1b.jpg" }, { n: 1, src: "images/2c3d.jpg" }], sample: ["123 Anywhere St., Any City, ST 12345"] });
  });
  it("a word that's broken up is still one word", () => {
    expect(toFinish(`<a href=""><span>B</span><b>ook</b><br>a <i>cla</i>ss</a><p>hello@really<span>greatsite</span>.com</p>`)).toMatchObject({ links: [{ words: "Book a class" }], sample: ["hello@reallygreatsite.com"] });
  });
  it("links and buttons that go nowhere, each by its words", () => {
    const html = `<a href="">Book  <b>now</b></a><a href="#">Prices</a><a href=' '><span>Read<br>more</span></a><a>See &amp; hear</a><a href="#gone">Down</a><a href="http://">Shop</a><a href="javascript:void(0)">Menu</a><a href="timetable.html">Timetable</a><a href="https://www.reallygreatsite.com">Visit</a><a href="mailto:hello@reallygreatsite.com">Write</a><a href="https://example.com/book">Try</a><a href="http://localhost:3000">Look</a>`;
    expect(toFinish(html).links.map((l) => l.words)).toEqual(["Book now", "Prices", "Read more", "See & hear", "Down", "Shop", "Menu", "Timetable", "Visit", "Write", "Try", "Look"]);
  });
  it("a link's words are its own: not the next one's, nor what only Outlook has in it, or after it", () => {
    const html = `<a href="#"><!--[if mso]><i>&emsp;Outlook’s</i><a href="https://northwind.example">Book</a><img src="https://x.example/o.png" alt="Old"><![endif]-->Book now<a href="#">Prices</a><a href="#"><!--[if mso]><img src="https://x.example/o.png" alt="Old"><![endif]--><img src="https://x.example/a.png" alt="Our hall"></a><!--[if mso]><v:rect href="#" alt="Shop"/><![endif]--><p>Hello</p>`;
    expect(toFinish(html).links).toEqual([{ n: 0, words: "Book now" }, { n: 2, words: "Prices" }, { n: 3, words: "Our hall", src: "https://x.example/a.png" }, { n: 4, words: "Shop" }]);
  });
  it("says nothing of what's fine: a place to jump to, an address of any kind, a field, a picture that's only there to look nice, one that holds a space open", () => {
    expect(toFinish(`<a name="top"></a><a id="b">Chapter</a><a></a><a href="#top">Up</a><a href="https://northwind.example">Home</a><a href="mailto:ada@acme.example">Write</a><a href="tel:+442079460000">Ring</a><a href="{{ unsubscribe }}">Leave</a><a href="*|ARCHIVE|*">See it in your browser</a>
      <img src="https://x.example/a.png" alt=""><img alt src="https://x.example/a2.png"><img src="https://x.example/b.png" alt="Ada on her mat"><img src="https://x.example/c.png" width="1" height="1"><img src="https://x.example/d.png" height=8><img src="https://x.example/e.png" style="display:block;height:4px"><img src="https://x.example/spacer.gif"><img src="https://x.example/f.png" style="display:none">
      <!--[if mso]><img src="https://x.example/g.png"><v:rect style="width:600px"></v:rect><![endif]--><!-- <a href="">Old</a> --><p>Ring us on 020 7946 0000</p>`)).toEqual({ links: [], pictures: [], sample: [] });
  });
  it("pictures nobody has said anything of, each of them once", () => {
    const html = `<img src="https://x.example/a.png"><img src="https://x.example/a.png" alt="Image"><img src="https://x.example/b.png" alt="image 2"><img src="https://x.example/c.png" alt="IMG_1234.JPG"><img src="https://x.example/blanket.jpg" alt=" Photo "><img src="https://x.example/d.png" alt="Image of the hall">`;
    expect(toFinish(html).pictures).toEqual([{ n: 0, src: "https://x.example/a.png" }, { n: 2, src: "https://x.example/b.png" }, { n: 3, src: "https://x.example/c.png" }, { n: 4, src: "https://x.example/blanket.jpg" }]);
  });
  it("a picture to press shows itself, and of two with the same words it says where they are", () => {
    expect(toFinish(`<p>January</p><a href=""><img src="https://x.example/a.png" alt="Image"></a><h2>Morning flow</h2><p>45 minutes</p><!--[if mso]><p>Outlook’s</p><![endif]--><a href="">Book now</a><h2>Evening stretch, for everybody who has been sitting down for the whole of the day</h2><a href="">Book now</a><a href=""><img src="https://x.example/b.png" alt="Our hall"></a>`).links)
      .toEqual([{ n: 0, words: "", src: "https://x.example/a.png" }, { n: 1, words: "Book now", near: "Morning flow 45 minutes", pic: "https://x.example/a.png" }, { n: 2, words: "Book now", near: "…everybody who has been sitting down for the whole of the day" }, { n: 3, words: "Our hall", src: "https://x.example/b.png" }]);
  });
  it("and which picture stands just before each: in a card that's nothing but one, there's nothing else to go by", () => {
    const P = "https://x.example", card = (pic: string) => `<img src="${pic}"><img src="${P}/line.png" height="1"><a href="">Book now</a>`;
    expect(toFinish(`<p>In January</p>${card(`${P}/yoga.png`)}<a href="https://northwind.example">${card(`${P}/pilates.png`)}<a href="">Prices</a>`).links).toEqual([{ n: 0, words: "Book now", near: "In January", pic: `${P}/yoga.png` }, { n: 2, words: "Book now", pic: `${P}/pilates.png` }, { n: 3, words: "Prices" }]);
    // one that only Outlook has isn't there for everybody, and one before the link before it is that one's
    expect(toFinish(`<img src="${P}/a.png"><a href="">Book</a><!--[if mso]><img src="${P}/o.png"><![endif]--><a href="">Book</a>`).links).toEqual([{ n: 0, words: "Book", pic: `${P}/a.png` }, { n: 1, words: "Book" }]);
  });
  it("also on a coloured ground, which Outlook has a shape of its own for", () => {
    const band = (head: string) => `<!--[if mso]><v:rect fill="true"><v:fill src="https://x.example/waves.png"/><v:textbox><![endif]--><h2>${head}</h2><a href="">Book now</a><!--[if mso]></v:textbox></v:rect><![endif]-->`;
    expect(toFinish(band("Morning flow") + band("Evening stretch")).links).toEqual([{ n: 1, words: "Book now", near: "Morning flow" }, { n: 3, words: "Book now", near: "Evening stretch" }]);
  });
  it("asks for exactly what the checks stop it for and say a box is there for: neither can be in the way without the other", () => {
    const own = "https://northwind.example", asked = (to: string) => { const html = `<p>Come in</p><a href="${to}">Book a class</a>`; return [to, toFinish(html).links.length, said(html).filter((p) => p.level === "stop" && p.box).length, said(html).filter((p) => p.level === "stop" && !p.box).length]; };
    // nowhere yet, not an address, on somebody's computer, an example; a field in it; another platform's counter; out of an email that somebody got
    for (const to of ["", "#", "#gone", "timetable", "http://localhost:3000", "https://example.com/book", "{{book_url}}", `${own}/?for={{first_name}}`, "*|LINK|*", "https://click.northwind.example/?qs=0123456789abcdef", `https://go.kanbo.example/e/c/12-34-${"a".repeat(24)}`]) expect(asked(to)).toEqual([to, 1, 1, 0]);
    // fine, or worth a look; and Canva's own, which aren't there any more once it's sent
    for (const to of [own, "http://northwind.example", "https://bit.ly/abc", "{{ unsubscribe }}", "{{ update_preferences }}", "{{ view_in_browser }}", "*|UNSUB|*", "{{unsubscribe}}"]) expect(asked(to)).toEqual([to, 0, 0, 0]);
    // a way to leave that isn't ours has to go: an address doesn't put that right
    expect(asked(`${own}/unsubscribe`)).toEqual([`${own}/unsubscribe`, 0, 0, 1]);
    // a picture's words, and Canva's details; and in a link with nothing in it there's nothing to press
    expect(said(`<p>Come in, all of you, on Friday from ten in the morning until late: tea, cake and a look round the new hall</p><img src="${own}/a.png"><p>123 Anywhere St.</p>`).map((p) => [p.level, p.box])).toEqual([["warn", true], ["warn", true]]);
    for (const x of ['<a href=""></a>', '<a href="#"> &nbsp;<b></b></a>', "<a></a>"]) expect([toFinish(`<p>Hi</p>${x}`).links, said(`<p>Hi</p>${x}`)], x).toEqual([[], []]);
    expect([toFinish('<map><area href="#"></map>').links.length, said('<p>Hi</p><map><area href="#"></map>').length]).toEqual([1, 1]);
  });
  it("Canva's sample details, as they stand there, and not in the code around them", () => {
    expect(toFinish(`<style>.reallygreatsite{}</style><p>123 Anywhere St.,<br>Any City,&nbsp;ST 12345</p><p>hello@reallygreatsite.com</p><p>+123-456-7890</p><p><b>www.reallygreatsite.com</b> · www.reallygreatsite.com</p>`).sample).toEqual(["123 Anywhere St., Any City, ST 12345", "hello@reallygreatsite.com", "+123-456-7890", "www.reallygreatsite.com"]);
    expect(toFinish(`<p class="reallygreatsite">12 Anywhere Street, 0123-456-78901</p>`).sample).toEqual([]);
  });
});

describe("what's been filled in", () => {
  const N = "https://northwind.example", P = "https://x.example";
  it("every link and picture that has something, in their order, and each picture once", () => {
    const html = `<img src="${P}/a.png" alt="Ada on her mat"><a href="${N}/a?x=1&amp;y=2">Book <b>now</b></a><h2>Evening</h2><img src="${P}/b.png" alt=""><a href=" ${N}/b ">Book now</a><a href="">Prices</a><a href="mailto:ada@acme.example"><img src="${P}/c.png" alt="Write to us"></a><img src="${P}/a.png" alt="Ada on her mat"><img src="${P}/d.png"><img src="${P}/e.png" alt="Image"><a href="tel:+442079460000">Ring</a>`;
    expect(filledIn(html)).toEqual({
      links: [{ n: 0, words: "Book now", pic: `${P}/a.png`, to: `${N}/a?x=1&y=2` }, { n: 1, words: "Book now", near: "Evening", pic: `${P}/b.png`, to: `${N}/b` }, { n: 3, words: "Write to us", src: `${P}/c.png`, to: "mailto:ada@acme.example" }, { n: 4, words: "Ring", to: "tel:+442079460000" }],
      pictures: [{ n: 0, src: `${P}/a.png`, alt: "Ada on her mat" }, { n: 1, src: `${P}/b.png`, alt: "" }, { n: 2, src: `${P}/c.png`, alt: "Write to us" }],
    });
  });
  it("not what only Outlook has, what nobody can press or see, our own fields, or a place to jump to", () => {
    expect(filledIn(`<!--[if mso]><v:rect href="${N}">Book</v:rect><img src="${P}/o.png" alt="Old"><![endif]--><a href="${N}"></a><a name="top" href="#top">Up</a><a href="{{unsubscribe}}">Leave</a><a href="{{ view_in_browser }}">See it</a><a href="*|UNSUB|*">Leave</a><a href="%7B%7Bunsubscribe%7D%7D">Leave</a><img src="${P}/line.png" height="1" alt="A line"><p>Hi</p>`)).toEqual({ links: [], pictures: [] });
  });
  it("is put right by its number, for Outlook too, and is there again afterwards", () => {
    const both = (to: string) => `<!--[if mso]><v:rect href="${to}"><center>Book now</center></v:rect><![endif]--><a href="${to}">Book now</a>`, html = (a: string, b: string, alt: string) => `${both(a)}<img src="${P}/a.png" alt="${alt}"><!--[if mso]><img src="${P}/a.png" alt="${alt}"><![endif]-->${both(b)}`;
    const was = html(`${N}/wrnog`, `${N}/2`, ""), { links, pictures } = filledIn(was); expect([links.map((l) => l.to), pictures.map((p) => p.alt)]).toEqual([[`${N}/wrnog`, `${N}/2`], [""]]);
    const now = finish(was, { links: new Map([[links[0].n, "northwind.example/right"]]), pictures: new Map([[pictures[0].n, "The hall"]]) });
    expect(now).toBe(html(`${N}/right`, `${N}/2`, "The hall")); expect(filledIn(now)).toMatchObject({ links: [{ n: links[0].n, to: `${N}/right` }, { to: `${N}/2` }], pictures: [{ n: 0, alt: "The hall" }] });
    // an address taken out again is asked for, and isn't filled in any more
    const none = finish(was, { links: new Map([[links[0].n, ""]]) }); expect(none).toBe(html("", `${N}/2`, "")); expect([filledIn(none).links.length, toFinish(none).links.map((l) => l.n)]).toEqual([1, [links[0].n]]);
  });
});

describe("filling it in", () => {
  const all = (xs: { n: number }[], v: (i: number) => string) => new Map(xs.map((x, i) => [x.n, v(i)]));
  it("puts each answer in its place, and touches nothing else", () => {
    const html = `<!DOCTYPE html>\n<a class=x href='' target=_blank>Book</a><a>Prices</a><A HREF=#>Shop</A><a href="https://northwind.example/?a=1&amp;b=2">Home</a> <img src="https://x.example/a.png" alt='Image'/><IMG src="https://x.example/b.png">`, todo = toFinish(html);
    const done = finish(html, { links: all(todo.links, (i) => ["northwind.example/book", "https://northwind.example/prices?a=1&b=2", "ada@acme.example"][i]), pictures: all(todo.pictures, (i) => [`Ada's "tree" & <more>`, ""][i]) });
    expect(done).toBe(`<!DOCTYPE html>\n<a class=x href="https://northwind.example/book" target=_blank>Book</a><a href="https://northwind.example/prices?a=1&amp;b=2">Prices</a><A HREF="mailto:ada@acme.example">Shop</A><a href="https://northwind.example/?a=1&amp;b=2">Home</a> <img src="https://x.example/a.png" alt="Ada&#39;s &quot;tree&quot; &amp; &lt;more&gt;"/><IMG alt="" src="https://x.example/b.png">`);
    expect(toFinish(done)).toEqual({ links: [], pictures: [], sample: [] });
    expect(finish(html, {})).toBe(html);
  });
  it("one at a time, in any order, and again when it was wrong: a number stays the same place", () => {
    const html = `<a href="">One</a><a href="">Two</a><img src="https://x.example/a.png"><img src="https://x.example/b.png">`;
    expect(finish(html, { links: new Map([[0, " {{unsubscribe}} "], [1, "nowhere yet"]]) })).toBe(html.replace('""', '"{{unsubscribe}}"').replace('""', '"nowhere yet"'));
    const now = finish(finish(finish(html, { links: new Map([[1, "https://northwind.example/2"]]) }), { links: new Map([[0, "https://northwind.example/1"]]), pictures: new Map([[1, "The hall"]]) }), { links: new Map([[1, "https://northwind.example/two"]]) });
    expect(now).toBe(`<a href="https://northwind.example/1">One</a><a href="https://northwind.example/two">Two</a><img src="https://x.example/a.png"><img alt="The hall" src="https://x.example/b.png">`);
    expect(toFinish(now)).toMatchObject({ links: [], pictures: [{ n: 0 }] });
  });
  it("the same picture has the same words everywhere, but words it has already stay", () => {
    const html = `<img src="https://x.example/a.png"><!--[if mso]><img src="https://x.example/a.png"><![endif]--><img src="https://x.example/a.png" alt="Follow us"><img src="https://x.example/a.png" alt="Image">`, said = (s: string) => new Map([[0, s]]);
    const one = finish(html, { pictures: said("Ada") }), two = finish(one, { pictures: said("Ada on her mat") });
    expect([...two.matchAll(/alt="([^"]*)"/g)].map((m) => m[1])).toEqual(["Ada on her mat", "Ada on her mat", "Follow us", "Ada on her mat"]);
  });
  describe("a button that Outlook has a drawing of", () => {
    const drawn = (to: string, words: string) => `<!--[if mso]><v:roundrect href="${to}" style="height:40px"><w:anchorlock/><center>${words}</center></v:roundrect><![endif]-->`, seen = (to: string, words: string) => `<!--[if !mso]><!--><a href="${to}"><span>${words}</span></a><!--<![endif]-->`;
    it("is asked for once, and gets the same address, also when that's changed later", () => {
      const html = drawn("", "Book now") + seen("", "Book now"), todo = toFinish(html);
      expect(todo.links).toEqual([{ n: 1, words: "Book now" }]);
      const one = finish(html, { links: new Map([[1, "https://northwind.example/1"]]) });
      expect(one).toBe(drawn("https://northwind.example/1", "Book now") + seen("https://northwind.example/1", "Book now"));
      expect(finish(one, { links: new Map([[1, "https://northwind.example/2"]]) })).toBe(drawn("https://northwind.example/2", "Book now") + seen("https://northwind.example/2", "Book now"));
    });
    it.each([["each before its own", drawn("", "Book") + seen("", "Book") + drawn("", "Book") + seen("", "Book")], ["each after its own", seen("", "Book") + drawn("", "Book") + seen("", "Book") + drawn("", "Book")], ["all of them first", drawn("", "Book") + drawn("", "Book") + seen("", "Book") + seen("", "Book")]])("two with the same words aren't mixed up: %s", (_how, html) => {
      const { links } = toFinish(html); expect(links).toHaveLength(2);
      const to = (now: string, tag: RegExp) => [...now.matchAll(tag)].map((m) => m[1]), now = finish(html, { links: all(links, (i) => `https://northwind.example/${i + 1}`) });
      expect([to(now, /<v:roundrect href="([^"]*)"/g), to(now, /<a href="([^"]*)"/g)]).toEqual([["https://northwind.example/1", "https://northwind.example/2"], ["https://northwind.example/1", "https://northwind.example/2"]]);
    });
    it("built like Canva's: both get it, and nothing else is touched", () => {
      expect(finish(LIKE_CANVA, { links: new Map([[1, "https://northwind.example/visit"]]) })).toBe(LIKE_CANVA.split('href="#"').join('href="https://northwind.example/visit"'));
    });
    it("also with other words in it, or with as many again elsewhere, when it stands right before it", () => {
      const N = "https://northwind.example", cell = (x: string) => `<table><tr><td>${x}</td></tr></table>`;
      for (const html of [drawn("", "Book") + `<!--[if !mso]><!-->${cell(`<a href=""><img src="${N}/book.png" alt="Book your place"></a>`)}<!--<![endif]-->`, `${cell(drawn("", "Book") + cell(seen("", "Book")))}<a href="${N}/2">Book</a>`]) {
        const { links } = toFinish(html); expect(links).toHaveLength(1);
        expect(finish(html, { links: new Map([[links[0].n, N]]) })).toBe(html.split('href=""').join(`href="${N}"`));
      }
      // not one in another cell, or with something in between
      for (const between of ["</td><td>", " or ", `<img src="${N}/a.png" alt="">`]) expect(toFinish(cell(drawn("", "Book") + between + seen("", "Prices"))).links.map((l) => l.words), between).toEqual(["Book", "Prices"]);
      // (nor a shape that never had a place for an address)
      const box = `<!--[if mso]><v:rect fill="true"><v:textbox><![endif]--><a href="">Prices</a><!--[if mso]></v:textbox></v:rect><![endif]-->`; expect(finish(box, { links: new Map([[1, N]]) })).toBe(box.replace('href=""', `href="${N}"`));
      // (nor one that stands behind Outlook's own button)
      const band = (to: string) => `<!--[if mso]><v:rect fill="true"><v:textbox><![endif]-->${drawn(to, "Prices")}${seen(to, "Prices")}<!--[if mso]></v:textbox></v:rect><![endif]-->`; expect(finish(band(""), { links: new Map([[2, N]]) })).toBe(band(N));
    });
    it("however often Outlook has it, and whatever stands there instead of an address", () => {
      const html = `<!--[if mso]><v:rect href=""><v:textbox><a href="#">Book</a></v:textbox></v:rect><![endif]--><a>Book</a>`, N = "https://northwind.example";
      expect(toFinish(html).links).toEqual([{ n: 2, words: "Book" }]);
      expect(finish(html, { links: new Map([[2, N]]) })).toBe(`<!--[if mso]><v:rect href="${N}"><v:textbox><a href="${N}">Book</a></v:textbox></v:rect><![endif]--><a href="${N}">Book</a>`);
    });
    it("keeps an address that's its own", () => { const html = drawn("https://northwind.example/outlook", "Book"); expect(finish(html + seen("", "Book"), { links: new Map([[1, "https://northwind.example"]]) })).toBe(html + seen("https://northwind.example", "Book")); });
    it("is asked for by itself when nobody can tell whose it is, or only it goes nowhere", () => {
      expect(toFinish(`<!--[if mso]><v:rect href="#"/><![endif]--><p>Hello</p><a href="#">Book</a>`).links).toHaveLength(2);
      expect(toFinish(drawn("", "Book") + drawn("", "Book") + seen("", "Book") + seen("", "Book") + seen("", "Book")).links).toHaveLength(5);
      const half = drawn("#", "Book") + seen("https://northwind.example", "Book"); expect(toFinish(half).links).toEqual([{ n: 0, words: "Book" }]);
      expect(finish(half, { links: new Map([[0, "https://northwind.example"]]) })).toBe(drawn("https://northwind.example", "Book") + seen("https://northwind.example", "Book"));
    });
    it("gets an address even when it had no place for one", () => {
      const html = `<!--[if mso]><v:rect style="width:9px"><center>Book</center></v:rect><![endif]--><a>Book</a>`;
      expect(finish(html, { links: new Map([[1, "https://northwind.example"]]) })).toBe(`<!--[if mso]><v:rect href="https://northwind.example" style="width:9px"><center>Book</center></v:rect><![endif]--><a href="https://northwind.example">Book</a>`);
    });
  });
});

describe("a newer version comes in", () => {
  const P = "https://pictures.example", N = "https://northwind.example";
  const both = (to: string) => `<!--[if mso]><v:roundrect href="${to}"><center>Book now</center></v:roundrect><![endif]--><a href="${to}"><b>Bo</b>ok now</a>`, link = (page: string, words: string) => `<a href="${page && `${N}/${page}`}">${words}</a>`;
  /** An email, one row after the other, and " | " between two beside each other: "#yoga" is a picture ("#yoga[ada]": it leads to /ada), "[ada]" the button "Book now" that leads there ("[ada Details]": with words of its own), anything else a line ("With [ada Ada]": there's a link in it). */
  const email = (all: string) => `<table>${all.split(" / ").map((row) => `<tr>${row.split(" | ").map((x) => {
    const pic = /^#([\w-]+)(?:\[(\w*)\])?$/.exec(x), button = /^\[(\w*)(?: (.+))?\]$/.exec(x), img = pic && `<img src="${P}/${pic[1]}.png" alt="x">`;
    return `<td>${pic ? (pic[2] === undefined ? img : link(pic[2], img!)) : button ? (button[2] ? link(button[1], button[2]) : both(button[1] && `${N}/${button[1]}`)) : `<p>${x.replace(/\[(\w*) ([^\]]+)\]/g, (_, page, words) => link(page, words))}</p>`}</td>`;
  }).join("")}</tr>`).join("")}</table>`;
  const empty = (html: string) => html.replace(/"https:\/\/northwind\.example\/[^"]*"/g, '""'), pages = (html: string) => [...html.matchAll(/<a href="([^"]*)"/g)].map((m) => m[1].replace(`${N}/`, "")), short = (to: string) => to.replace(`${N}/`, "");
  const note = (html: string) => /^(?:<!-- kanbo-from [^\n]* -->\n)?(<!-- kanbo-kept [\w+/=]+ -->\n)/.exec(html)?.[1] ?? "", kept = (html: string) => JSON.parse(atob(note(html).split(" ")[2])) as { as: string; before: { things: string; went: [number, string][] }[] };
  /** As the file comes in, the next one after it, and with its addresses filled in. */
  const file = (all: string) => asItCame(empty(email(all))), next = (was: string, all: string) => carryOver(was, file(all)), put = (html: string, all: string) => note(html) + email(all), filled = (all: string) => put(file(all), all);
  /** What becomes of each link when `now` comes in after `was`. `now` says where each should lead, and nothing else may ever be filled in or said to be the same. A page: it's still there. "?" and a page: it's asked again, and looks the same as the one that led there. "?": it's asked again. */
  const after = (was: string, now: string) => {
    const html = next(filled(was), now), right = pages(email(now)), left = toFinish(html, true).links; let n = 0;
    return pages(html).map((x, i) => { const same = x ? "" : short(left[n++].again?.same ?? ""); if (x || same) expect(x || same, `link ${i + 1} of ${now}`).toBe(right[i]); return x || `?${same}`; }).join(" ");
  };
  const YOGA = "#yoga / Yoga / [yoga]", PILATES = "#pilates / Pilates / [pilates]", BARRE = "#barre / Barre / [barre]", BOXING = "#boxing / Boxing / [boxing]", WEEK = `January / ${YOGA} / ${PILATES} / ${BARRE} / Bye`;

  it("the same file once more changes nothing: all that was filled in and put right here stays", () => {
    const code = `<style>p{color:red}</style><p>Come in</p>${both("")}<a href="${N}/from-canva">Prices</a><img src="${P}/a.png"><img src="${P}/b.png" alt="Follow us">`, from = (at: string): From => ({ by: "canva", id: "DAFexample01", page: 1, at, title: "News" }), came = (at: string) => asItCame(withFrom(code, from(at)));
    const mine = finish(came("2026-12-29T10:00:00Z"), { links: new Map([[1, `${N}/book`], [2, `${N}/prices`]]), pictures: new Map([[0, "Ada on her mat"], [1, "Follow Ada"]]) }), again = carryOver(mine, came("2026-12-30T10:00:00Z"));
    expect(again).toBe(mine.replace("2026-12-29", "2026-12-30")); expect(pages(again)).toEqual(["book", "prices"]); expect(toFinish(again, true)).toEqual({ links: [], pictures: [], sample: [] }); expect(sameCode(again, mine)).toBe(true);
    // but what was changed in the code here isn't in that file: it's another one, and that's what they said they want
    const other = carryOver(withCode(mine, codeOf(mine).replace("Come in", "Come over")), came("2026-12-30T10:00:00Z")); expect(sameCode(other, mine)).toBe(false); expect(other).toContain("Come in"); expect(pages(other)).toEqual(["", "from-canva"]); expect(toFinish(other, true).links[0].again).toEqual({ to: [`${N}/book`], one: true });
  });
  it("when anything in it is another, where every button goes is asked again: nobody can tell what else that's about", () => {
    const was = `<p>Come in</p>${both(`${N}/book`)}<a href="${N}/more">More</a><a href="">Prices</a>`, mine = asItCame(was);
    for (const now of [`<p>Come on in</p>${both("")}<a href="">More</a>`, `<h1>Come in</h1>${both("")}<a href="">More</a>`, `<p>Come in</p>${both("")}<a href="">More</a><img src="${P}/a.png" alt="x">`, `<p>Come in</p>${both("")}<a>More</a><a href="">Prices</a>`, `<style>p{background:url(${P}/x.png)}</style><p>Come in</p>${both("")}<a href="">More</a>`]) expect(codeOf(carryOver(mine, asItCame(now)))).toBe(now);
    // also an address that was taken off in the design, or that it has now. And what it has itself is never written over, whatever it is
    for (const now of [was.replace(`"${N}/more"`, '"#"'), was.replace(`href="">Prices`, `href="${N}/prices">Prices`), was.replace(`"${N}/more"`, '"northwind.example/more b"'), was.replace(`${N}/more`, `${N}/less`)]) expect(codeOf(carryOver(mine, asItCame(now)))).toBe(now);
  });
  it("pictures keep their words, wherever they stand now: the same picture shows the same", () => {
    const was = `<p>Come in</p><a href="${N}/book">Book now</a><img src="${P}/a.png" alt="Ada on her mat"><img src="${P}/b.png" alt=""><a href="${N}/hall"><img src="${P}/c.png" alt="Our hall"></a><img src="images/image.png" alt="Another one altogether">`;
    const now = `<h1>New!</h1><a href=""><img src="${P}/c.png" alt="Image"></a><p>Come in</p><a href="#">Book now</a><img src="${P}/a.png"><img src="${P}/b.png" alt="Image"><img src="${P}/d.png" alt="Image"><img src="images/image.png">`, html = carryOver(was, now);
    expect(codeOf(html)).toBe(`<h1>New!</h1><a href=""><img src="${P}/c.png" alt="Our hall"></a><p>Come in</p><a href="#">Book now</a><img alt="Ada on her mat" src="${P}/a.png"><img src="${P}/b.png" alt=""><img src="${P}/d.png" alt="Image"><img src="images/image.png">`);
    // never over what the newer one says itself, and one that was called two things is asked again
    const own = `<img src="${P}/a.png" alt="Ada in January"><img src="${P}/b.png" alt="">`; expect(codeOf(carryOver(`<img src="${P}/a.png" alt="Ada"><img src="${P}/b.png" alt="The hall">`, own))).toBe(own);
    const one = `<img src="${P}/a.png">`; expect(codeOf(carryOver(`<img src="${P}/a.png" alt="Ada"><img src="${P}/a.png" alt="Follow us">`, one))).toBe(one); expect(codeOf(carryOver(`<img src="${P}/a.png" alt="Ada"><img src="${P}/a.png" alt="Image">`, one))).toBe(`<img alt="Ada" src="${P}/a.png">`);
  });
  it.each([
    ["nothing: it's still there", WEEK, "yoga pilates barre"],
    ["what stands at the very end", WEEK.replace("Bye", "See you"), "?yoga ?pilates ?"],
    ["the last card", `January / ${YOGA} / ${PILATES} / ${BOXING} / Bye`, "?yoga ? ?"],
    ["the one in the middle", `January / ${YOGA} / ${BOXING} / ${BARRE} / Bye`, "? ? ?barre"],
    ["the first one", `January / ${BOXING} / ${PILATES} / ${BARRE} / Bye`, "? ?pilates ?barre"],
    ["what stands over all of them", WEEK.replace("January", "February"), "? ?pilates ?barre"],
    ["one more on top", `January / ${BOXING} / ${YOGA} / ${PILATES} / ${BARRE} / Bye`, "? ? ?pilates ?barre"],
    ["one more at the end", `January / ${YOGA} / ${PILATES} / ${BARRE} / ${BOXING} / Bye`, "?yoga ?pilates ? ?"],
    ["the last one gone", `January / ${YOGA} / ${PILATES} / Bye`, "?yoga ?"],
    ["two that changed places", `January / ${PILATES} / ${YOGA} / ${BARRE} / Bye`, "? ? ?barre"],
    ["only a picture", WEEK.replace("#pilates", "#mats"), "? ? ?barre"],
    ["only a word", WEEK.replace("Pilates", "Pilates 2"), "? ? ?barre"],
  ])("a card looks the same when all of it is as it was, and so is what's beside it: %s", (_what, now, then) => expect(after(WEEK, now)).toBe(then));
  it.each([
    ["a card with two buttons is one card", "Yoga / [a More] / 45 minutes / All levels / [b] / Spin / [c More] / 45 minutes / All levels / [d]", "Boxing / [x More] / 45 minutes / All levels / [y] / Spin / [c More] / 45 minutes / All levels / [d]", "? ? ?c ?d"],
    ["its photo may stand under its buttons", "Class of the week / [about Details] / 45 minutes / All levels / [yoga] / #yoga / Bye", "Class of the week / [x Details] / 45 minutes / All levels / [y] / #boxing / Bye", "? ?"],
    ["its title may be a link", "#yoga / [a Yoga] / 45 minutes / [b] / #spin / [c Spin] / 45 minutes / [d]", "#mats / [x Boxing] / 45 minutes / [y] / #spin / [c Spin] / 45 minutes / [d]", "? ? ? ?d"],
    ["also over the same photo everywhere", "#studio / [a Mug] / £12 / [b] / #studio / [c Cup] / £12 / [d]", "#studio / [x Plate] / £12 / [y] / #studio / [c Cup] / £12 / [d]", "? ? ? ?"],
    ["the photo itself may be pressed", "#mug[a] / [b] / #cup[c] / [d] / Bye", "#plate[x] / [y] / #cup[c] / [d] / Bye", "? ? ? ?d"],
    ["one has a line more than the others", "Yoga / With Ada / 45 minutes / [a] / Pilates / 45 minutes / [b] / Barre / 45 minutes / [c] / Bye", "Boxing / With Ada / 45 minutes / [x] / Pilates / 45 minutes / [b] / Barre / 45 minutes / [c] / Bye", "? ?b ?c"],
    ["buttons that are pictures", "Yoga / 45 minutes / #book[a] / Pilates / 45 minutes / #book[b] / Bye", "Boxing / 45 minutes / #book[x] / Pilates / 45 minutes / #book[b] / Bye", "? ?b"],
    ["a link in a line that's on every card", "Yoga / 45 minutes / Want to know more? [a Read on]. / Pilates / 45 minutes / Want to know more? [b Read on]. / Bye", "Boxing / 45 minutes / Want to know more? [x Read on]. / Pilates / 45 minutes / Want to know more? [b Read on]. / Bye", "? ?b"],
    ["“or” is on every card", "#yoga / [a] / or / [b] / #spin / [c] / or / [d] / Bye", "#mats / [x] / or / [y] / #spin / [c] / or / [d] / Bye", "? ? ?c ?d"],
    ["a line over each and nothing else", "January / Monday / [a] / Tuesday / [b] / Friday / [c]", "February / Monday / [a] / Tuesday / [b] / Friday / [c]", "? ? ?"],
    ["a class that moved to another day stands in another column", "Monday | Tuesday | Friday / #yoga |  |  / Yoga |  |  / [monday] |  |  / Bye", "Monday | Tuesday | Friday /  | #yoga |  /  | Yoga |  /  | [tuesday] |  / Bye", "?"],
    ["names in the row under their photos", "#a[yoga] | #b[spin] / Yoga | Spin / 45 minutes | 45 minutes / Bye", "#a[boxing] | #b[spin] / Boxing | Spin / 45 minutes | 45 minutes / Bye", "? ?"],
    ["several that look alike and led to several pages: nobody knows", "Hi / 45 minutes / With Ada / [a] / 45 minutes / With Ada / [b] / 45 minutes / With Ada / [c] / Bye", "Hi / 45 minutes / With Ada / [c] / 45 minutes / With Ada / [b] / 45 minutes / With Ada / [a] / Bye, all", "?c ? ?"],
  ])("what's said to look the same leads where it led: %s", (_what, was, now, then) => { if (_what.startsWith("several")) expect(() => after(was, now)).toThrow(); else expect(after(was, now)).toBe(then); });
  it("what the design says by itself counts as well: an address of its own, a picture in its styles, a sign, and what a picture is called", () => {
    const same = (was: string, now: string) => toFinish(carryOver(asItCame(was), asItCame(now)), true).links.map((l) => short(l.again?.same ?? "?")), card = (x: string, to = "", more = "") => `<img src="${P}/studio.png" alt="x">${more}<h2>Class of the week</h2><p>${x}</p>${both(to && `${N}/${to}`)}<p>Bye</p><p>Ada</p>`, end = "<p>See you</p>";
    expect(same(card("Now", "yoga"), card("Now") + end)).toEqual(["?"]); expect(same(card("Now", "yoga") + both(`${N}/z`) + end, card("Now") + both("") + "<p>Hey</p>")).toEqual(["yoga", "?"]);
    // the photo's own address, in the design
    const own = (x: string) => `<a href="${N}/class/${x}">Photo</a>`, two = (x: string, to = "") => card("Now", to, own(x)) + both(to && `${N}/z`); expect(same(two("yoga", "yoga") + end, two("yoga") + "<p>Hey</p>")).toEqual(["yoga", "?"]); expect(same(two("yoga", "yoga") + end, two("boxing") + end)).toEqual(["?", "z"]);
    // half an address in it can't be compared, and what's in its styles isn't known by where it stands
    expect(same(two("yoga", "yoga") + end, `${two("yoga").replace('href=""><b>', 'href="northwind.example/a b"><b>')}<p>Hey</p>`)[0]).toBe("?"); const hero = (x: string) => `<style>.h{background:url('${P}/${x}.png')}</style>`; expect(same(hero("yoga") + two("yoga", "yoga") + end, hero("boxing") + two("yoga") + end)).toEqual(["?", "?"]);
    for (const [a, b] of [["★", "☆"], ["£12", "€12"], ["🧘", "🥊"], ["7 pm →", "7 pm ←"], ["Learn C", "Learn C#"], ["Grade A", "Grade A*"], ["🏴\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}", "🏴\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}"]]) { expect(same(two("x", "x").replace("Now", a) + end, two("x").replace("Now", b) + end)[0], a).toBe("?"); expect(same(two("x", "x").replace("Now", a) + end, two("x").replace("Now", a) + "<p>Hey</p>")[0], a).toBe("x"); }
    // dots, dashes and what can't be seen don't
    expect(same(two("x", "x").replace("Now", "Yoga — with Ada.") + end, two("x").replace("Now", "Yo&#173;ga&#8203; with Ada") + "<p>Hey</p>")[0]).toBe("x");
    // a picture is one to look at even when it's called "…-transparent.png". One that isn't on the web may be another one by now, whatever it's called
    const shoe = (x: string, to = "") => `<img src="${P}/${x}-transparent.png" width="280" alt="x"><p>New in</p>${both(to && `${N}/${to}`)}`; expect(same(shoe("red", "red") + shoe("z", "z"), shoe("blue") + shoe("z"))).toEqual(["?", "z"]);
    const near = (n: number, to = "") => `<img src="images/image${n}.png" alt="x"><p>New</p><p>In</p>${both(to && `${N}/${to}`)}`; expect(same(near(1, "a") + near(2, "b") + end, near(1) + near(2) + "<p>Hey</p>")).toEqual(["?", "?"]);
  });
  describe("never another one's page, however it's built, whatever has changed", () => {
    const LAYOUTS: Record<string, (x: string) => string> = {
      "a picture and a button": (x) => `#${x} / [${x}]`, "a picture and words": (x) => `#${x} / ${x} / 45 minutes / [${x}]`, "words": (x) => `${x} / 45 minutes / All levels / [${x}]`, "a title that's a link": (x) => `[${x} ${x}] / 45 minutes / [${x}]`,
      "a picture that's a link": (x) => `#${x}[${x}] / ${x} / [${x}]`, "one photo for all of them": (x) => `#studio[${x}] / ${x} / With Ada / [${x}]`, "its picture under the button": (x) => `New in / [${x}] / #${x}`, "its words under the button": (x) => `#studio / [${x}] / ${x} / 45 minutes`,
      "two buttons with words between them": (x) => `${x} / [${x}More Details] / 45 minutes / All levels / [${x}]`, "two of the same": (x) => `#${x} / ${x} / [${x}] / or / [${x}Online]`, "a link in the words": (x) => `${x} / With [${x}Who Ada], 45 minutes / [${x}]`,
      "beside its picture": (x) => `#${x} | ${x} / 45 minutes / [${x}]`, "in two columns": (x) => `${x} | 45 minutes / [${x}] | #${x}`,
    };
    const NAMES = ["yoga", "pilates", "barre", "boxing", "spin", "dance"], all = (card: (x: string) => string, names: string[], over = "January") => `${over} / ${names.map(card).join(" / ")} / Bye`;
    it.each(Object.entries(LAYOUTS))("%s", (_how, card) => {
      const [a, b, c, d] = NAMES, was = all(card, [a, b, c]); expect(after(was, was)).toBe(pages(email(was)).join(" "));
      for (const now of [[d, a, b, c], [b, c], [b, a, c], [a, d, c], [a, b, d], [a, b, c, d], [d, b, c], [a, c], [c, b, a], [a], [d]]) { const got = after(was, all(card, now)).split(" "), n = got.length / now.length; expect(got.every((x) => x.startsWith("?")), now.join()).toBe(true); now.forEach((x, i) => { if (x === d) expect(got.slice(i * n, (i + 1) * n).join(""), now.join()).toMatch(/^\?+$/); }); }
      expect(after(was, all(card, [a, b, c], "February"))).toMatch(/^(?:\?\w* ?)+$/);
    });
    it("in rows of pictures over rows of buttons, and under headings", () => {
      const row = (...x: string[]) => `${x.map((y) => `#${y}`).join(" | ")} / ${x.map((y) => `[${y}]`).join(" | ")}`, was = `January / ${row("yoga", "pilates")} / ${row("barre", "spin")} / Bye`; expect(after(was, was)).toBe("yoga pilates barre spin");
      for (const now of [[row("pilates", "yoga"), row("barre", "spin")], [row("yoga", "boxing"), row("barre", "spin")], [row("barre", "spin"), row("yoga", "pilates")], [row("yoga", "pilates"), row("spin", "barre")]]) after(was, `January / ${now.join(" / ")} / Bye`);
    });
    it("in any order, with anything added, taken out or put in another's place", () => {
      let seed = 7, said = 0; const any = (n: number) => { seed = (seed * 48271) % 2147483647; return seed % n; }, one = <T,>(x: T[]) => x[any(x.length)];
      for (let round = 0; round < 400; round++) {
        const card = one(Object.values(LAYOUTS)), was = Array.from({ length: 1 + any(5) }, () => ({ x: one(NAMES), day: one(["Monday", "Tuesday"]) })), now = was.map((c) => ({ ...c })), names = (c: typeof was) => c.map(({ x, day }) => `${x}${day}`);
        for (let n = 1 + any(3); n--; ) { const i = any(now.length), what = any(5); if (what === 0) now.splice(i, 0, { x: one(NAMES), day: "Friday" }); else if (what === 1 && now.length > 1) now.splice(i, 1); else if (what === 2) now[i].x = one(NAMES); else if (what === 3) now[i].day = one(["Monday", "Friday"]); else now.push(now.splice(i, 1)[0]); }
        const got = after(all(card, names(was)), all(card, names(now))).split(" "); if (names(was).join() !== names(now).join()) expect(got.filter((x) => !x.startsWith("?"))).toEqual([]); said += got.filter((x) => x.length > 1 && x.startsWith("?")).length;
      }
      expect(said).toBeGreaterThan(150);
    });
  });
  it("where they went before is offered for those that are asked again: the likeliest first, and never for other words", () => {
    const again = (now: string, ...was: string[]) => toFinish(next(was.reduceRight((html, all) => put(html ? next(html, all) : file(all), all), ""), now), true).links.map((l) => l.again && { ...l.again, to: l.again.to.map(short), ...(l.again.same && { same: short(l.again.same) }) });
    expect(again("January / #boxing / [x] / #yoga / [yoga] / #pilates / [pilates] / [x What it costs]", "January / #yoga / [yoga] / #pilates / [pilates] / [prices Prices]")).toEqual([{ to: ["yoga", "pilates"] }, { to: ["yoga", "pilates"] }, { to: ["pilates", "yoga"] }, undefined]);
    // they all went to one page
    expect(again("Hi / #yoga / [a] / #boxing / [a]", "Hi / #yoga / [a] / #pilates / [a]")).toEqual([{ to: ["a"], one: true }, { to: ["a"], one: true }]);
    // nothing around them is as it was: the last one goes by the last one, and else where the most went comes first
    expect(again("A / [x] / B / [x] / C / [x] / D / [x]", "1 / [a] / 2 / [b] / 3 / [c] / 4 / [foot]").map((x) => x!.to[0])).toEqual(["a", "b", "c", "foot"]); expect(again("A / [x]", "1 / [a] / 2 / [b] / 3 / [b] / 4 / [c] / 5 / [d]")).toEqual([{ to: ["d", "b", "a"] }]);
    // three at most, the last version's before older ones, each once. And one that was there two versions ago looks the same as that
    expect(again("#new / [x]", "#yoga / Yoga / [ Book now]", "#yoga / [b]", "#yoga / [a] / #x / [b]")).toEqual([{ to: ["b", "a"], one: true }]); expect(again("#new / [x]", "#4 / [d]", "#3 / [c]", "#2 / [b]", "#1 / [a]")).toEqual([{ to: ["d", "c", "b"], one: true }]);
    expect(again("Hi / #yoga / Yoga / [a]", "Hi / #boxing / Boxing / [b]", "Hi / #yoga / Yoga / [a]")).toEqual([{ to: ["a", "b"], same: "a", one: true }]);
    const raw = (now: string, was: string) => toFinish(carryOver(asItCame(was), asItCame(now)), true).links.map((l) => l.again), card = (to = "") => `<img src="${P}/x.png" alt="x">${both(to)}`;
    // the same page written two ways is one page. What Outlook alone has, our own fields and what went nowhere aren't offered
    expect(raw(`<p>New</p>${both("")}`, card(`${N}/a`) + card(`${N.replace("https", "http")}/a/`))).toEqual([{ to: [`${N}/a`], one: true }]);
    expect(raw(`<a href="#">Unsubscribe me</a>${both("")}`, `<a href="{{view_in_browser}}">Book now</a><a href="#">Book now</a><!--[if mso]><v:rect href="${N}/o">Book now</v:rect><![endif]-->`)).toEqual([undefined, undefined]);
    // only where it's asked for, and only when there was one before
    const html = next(filled(WEEK), "Hi / [x]"); expect(toFinish(html).links[0]).not.toHaveProperty("again"); expect(toFinish(html, true).links[0]).toHaveProperty("again"); expect(toFinish(file(WEEK), true).links[0]).not.toHaveProperty("again"); expect(toFinish(both(""), true).links[0]).not.toHaveProperty("again");
  });
  it("that goes along with the email itself: there after a reload, on another computer and in a copy of it. Three versions, the last one first", () => {
    const from: From = { by: "file", title: "News" }, at = (n: number, to = "") => `<p>${n}</p><a href="${to && `${N}/${to}`}">Go</a>`, came = (n: number) => asItCame(withFrom(at(n), from)), offered = (html: string) => toFinish(html, true).links[0].again?.to.map(short);
    let html = came(1); expect(fromOf(html)).toEqual(from); expect(codeOf(html)).toBe(withFrom(at(1), from)); expect(html).toBe(`${withFrom("", from)}${note(html)}${at(1)}`); expect(kept(html).before).toEqual([]);
    for (const n of [2, 3, 4, 5]) html = carryOver(finish(html, { links: new Map([[0, `${N}/${n - 1}`]]) }), came(n)); expect(offered(html)).toEqual(["4", "3", "2"]); expect(kept(html).before).toHaveLength(3); expect(kept(html).before[0].went).toEqual([[1, `${N}/4`]]);
    // one where nothing went anywhere isn't remembered: there's nothing to offer from it
    expect(offered(carryOver(html, came(6)))).toEqual(["4", "3", "2"]);
    // changed in the code, it's kept. What's something else by now, or says nothing of where it came from, has nothing of it
    const other = withCode(html, codeOf(html).replace("<p>5</p>", "<p>Five</p>")); expect(other).toBe(html.replace("<p>5</p>", "<p>Five</p>")); expect(withCode(html, "<p>Mine</p>")).toBe("<p>Mine</p>"); expect(withCode(at(1), at(2))).toBe(at(2)); expect(withCode(html, html)).toBe(html); expect(withFrom(html, null)).toBe(at(5)); expect(withFrom(at(1), null)).toBe(at(1));
  });
  it("what's kept is never more than a small part of it, and in code that anybody can change nothing goes wrong with it", () => {
    // sixty thousand letters at most: the versions longest ago go first. One of thousands of things isn't remembered
    const long = (n: number, to = "") => Array.from({ length: 320 }, (_, i) => `<p>${n}, ${i}</p><a href="${to && `${N}/${to}/${"x".repeat(40)}/${i}`}">Go ${i}</a>`).join(""); let html = asItCame(long(1));
    for (const n of [2, 3, 4]) { html = carryOver(note(html) + long(n - 1, String(n - 1)), asItCame(long(n))); expect(note(html).length).toBeLessThan(60_000); expect(toFinish(html, true).links[5].again!.to[0]).toMatch(new RegExp(`/${n - 1}/x+/5$`)); } expect(kept(html).before.length).toBeLessThan(3);
    const huge = (to = "") => Array.from({ length: 800 }, (_, i) => `<p>${i}</p><a href="${to}">Go</a>`).join(""); expect(kept(carryOver(asItCame(huge(N)), asItCame("<p>Hi</p>"))).before).toEqual([]);
    // no room for it at all: the email is what counts
    const full = "x".repeat(HTML_MOST - 10); expect(asItCame(full)).toBe(full); expect(carryOver(asItCame(`<a href="${N}">Go</a>`), `<a href="">Go</a>${"x".repeat(HTML_MOST - 17)}`)).toBe(`<a href="">Go</a>${"x".repeat(HTML_MOST - 17)}`);
    const now = `<p>2</p><a href="">Go</a>`, odd = (x: unknown) => `<!-- kanbo-kept ${typeof x === "string" ? x : btoa(JSON.stringify(x))} -->\n`, good = { things: "aaaaaaabbbbbbb", sheet: "", went: [[1, N]] };
    for (const x of ["AAAA", "e30=", null, 1, [], {}, { as: 1, before: [] }, { as: "x", before: "y" }, { as: "x", before: [null, 1, {}, { things: 1 }, { ...good, went: [[0]] }, { ...good, went: [["0", N]] }, { ...good, went: [[0, "javascript:alert(1)"]] }, { ...good, went: [[0, "x"]] }, { ...good, sheet: 1 }] }, { as: "x", before: [{ ...good, went: [[99, N], [-1, N]] }] }]) { const html = odd(x) + now; expect(toFinish(html, true).links, String(JSON.stringify(x))).toEqual([{ n: 0, words: "Go" }]); expect(codeOf(carryOver(html, now))).toBe(now); expect(codeOf(html)).toBe(now); }
  });
  it("what Outlook has of a button comes along with it", () => {
    const html = next(filled("Hi / [a] / Bye"), "Hello / [a] / Bye"), [l] = toFinish(html, true).links; expect(toFinish(html).links).toHaveLength(1); expect(codeOf(finish(html, { links: new Map([[l.n, l.again!.to[0]]]) }))).toBe(email("Hello / [a] / Bye"));
    // its words may be a little different there: then it goes by where it stands
    const drawn = (to: string, says: string) => `<!--[if mso]><v:rect href="${to}">${says}</v:rect><![endif]--><a href="${to}">Book now</a>`, two = drawn("", "Book now ›") + drawn("", "Book now"), all = toFinish(two).links; expect(all).toHaveLength(2); expect(finish(two, { links: new Map([[all[0].n, `${N}/a`], [all[1].n, `${N}/b`]]) })).toBe(drawn(`${N}/a`, "Book now ›") + drawn(`${N}/b`, "Book now"));
  });
});

describe("whatever is in it", () => {
  it("a lot of anything takes no more than a moment", async () => {
    for (const s of ["<a>x", "<a href=''>x</a>", "<!--[if mso]><a href=''>x</a><![endif]-->", "<!--[if mso]>", "<!--[if mso]><v:rect>x<![endif]-->", "<img src=a.png>", `<a href="#${"x"}">y</a>`, "url(", `<b style="a:url(&quot;`, "<style>url('", "<td style='x:url(\"a'>", "&#39;", "<title", "123 Anywhere St, ", "<p>reallygreatsite", "a", "a.", "123 ", "<a ", "<a target=", " target", "<a title=\"' ", " href", "<script", "<form ", "<meta http-equiv ", "<style>@media (", "<style>:not(,", "<style>a{b:rgb(/"]) {
      const html = `<img src="images/a.png"><b title="${s.replace(/"/g, "")}">reallygreatsite ${s.repeat(Math.floor(300_000 / s.length))}`, from = performance.now();
      const now = finish(html, { links: new Map([[0, "https://northwind.example"]]) }); toFinish(carryOver(asItCame(now), asItCame(html)), true);
      await broughtIn(await zipped({ "email.html": html, "images/a.png": "a" })); filledIn(now); said(html); frameDoc(html);
      expect(performance.now() - from, s).toBeLessThan(10_000);
    }
    const one = `<img ${"a".repeat(900_000)}><p>${" ".repeat(50_000)}</p>`, many = `<a${" b=c".repeat(200_000)}>x</a>`, from = performance.now(); toFinish(one); toFinish(many); await opens(loose({ "a.html": one })); expect(performance.now() - from).toBeLessThan(5_000);
  }, 120_000);
  it("nor does one thing that goes on and on, when it's shown or looked through", async () => {
    const N = 300_000, on = (s: string) => s.repeat(N / s.length), sheet = (s: string) => `<style>${s}</style><p>Hi</p>`;
    for (const html of [`<a${on(" ")}>x</a>`, `<a target=${on(" ")}>x</a>`, `<a href=${on(" ")}#>x</a>`, `<a ${on(" target ")}>x</a>`, `<a ${on(" href")}>x</a>`, `<a href="${on("x ")}`, `<script></script${on(" ")}`, sheet(on("@media (")), sheet(`@media (${on("(a)")}`), sheet(`a{b:rgb(${on("/")}}`), sheet(`a:not(${on(",")}{}`)]) {
      const from = performance.now(); frameDoc((await broughtIn(loose({ "email.html": `<p>Hi</p>${html}` })))); frameDoc(html); said(html); expect(performance.now() - from, html.slice(0, 40)).toBeLessThan(10_000);
    }
  }, 120_000);
  it("nor do thousands of buttons, each with its own words and picture, when it's brought in again", () => {
    const all = (to: string) => Array.from({ length: 12_000 }, (_, i) => `<img src="https://p.example/${i}.png"><a href="${to}">w${i}</a>`).join(""), now = asItCame(all("")), was = now.slice(0, -all("").length) + all("https://n.example"), from = performance.now();
    expect(carryOver(was, now)).toBe(was); expect(performance.now() - from).toBeLessThan(5_000);
    // (and every picture is a new one: a hundred buttons, two hundred of each, or none with anything in between)
    for (const one of [(i: number, w: string, to: string) => `<img src="https://p.example/${w}${i}.png"><a href="${to}">w${i % 100}</a>`, (i: number, w: string, to: string) => `${i ? "" : `<p>${w}</p>`}<a href="${to}">w${i % 125}</a>`]) {
      for (const many of [700, 20_000]) { const mail = (w: string, to: string) => Array.from({ length: many }, (_, i) => one(i, w, to)).join(""), start = performance.now(), next = carryOver(asItCame(mail("a", "https://n.example")), asItCame(mail("b", ""))); expect(next).toContain('href=""'); expect(toFinish(next, true).links).toHaveLength(many); expect(performance.now() - start).toBeLessThan(10_000); }
    }
  }, 60_000);
  it("a list in a list, thousands deep, isn't let go out, and nobody is told that there's nothing left", () => {
    for (const n of [20_000, 100_000]) expect(said(`<p>Come in, all of you</p>${"<ol><li>".repeat(n)}x`).filter((p) => p.level === "stop"), String(n)).not.toEqual([]);
  }, 60_000);
});
