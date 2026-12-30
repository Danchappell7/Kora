// From a design to somebody's inbox: what's looked at is what's sent, whatever is in it and whoever it's for.
import { describe, expect, it } from "vitest";
import { bytesOf, type EmailIn, fillFrozen, freezeEmail, previewEmail, untracked, valuesFor, withUtm } from "./email";
import { clickUrl, linkToken, openUrl, readLinkToken, unsubscribeUrl } from "./links";
import { type Block, type BrandLook, type Content, DEFAULT_THEME, type Person } from "./types";

const LOOK: BrandLook = { name: "Northwind & Co", logoUrl: "https://northwind.example/logo.png", theme: DEFAULT_THEME, company: "Northwind Studio Ltd", companyNo: "01234567", registeredOffice: "1 Example Street, Exampletown", postalAddress: "PO Box 1, Exampletown", privacyUrl: "https://northwind.example/privacy" };
const FIELDS = [{ key: "city", label: "City", type: "text" as const }, { key: "joined", label: "Joined on", type: "date" as const }], AT = { now: new Date("2026-12-29T10:00:00Z"), timeZone: "Europe/London" };
const HOST = "links.northwind.example", TOKEN = "z-1y-abcdefghijklmnopqrstuvwx", UTM = { source: "kanbo", medium: "email", campaign: "New timetable" };
const person = (x: Partial<Person> = {}): Person => ({ email: "ada@acme.example", firstName: "Ada", lastName: "Lovelace", attrs: { city: "Leeds", joined: "2026-10-03" }, ...x });

const BLOCKS: Block[] = [
  { id: "a", type: "logo", link: "https://northwind.example" }, { id: "b", type: "image", url: "https://northwind.example/hero.jpg", alt: "For {{first_name|you}}", w: 1200, h: 600, link: "https://northwind.example/hero?a=1&b=2" },
  { id: "c", type: "heading", text: "Hi {{first_name|there}}, {early} & late", size: "l" },
  { id: "d", type: "text", html: '<p>In {{city|your town}} since {{joined|a while}}. <a href="https://northwind.example/timetable">See it</a> or <a href="mailto:hello@northwind.example">ask</a>.</p><ul><li>One &amp; two, {{last_name}}</li></ul>' },
  { id: "e", type: "button", label: "Book, {{first_name|there}}", url: "https://northwind.example/timetable" }, { id: "f", type: "divider" }, { id: "g", type: "space", height: 20 },
  { id: "h", type: "columns", left: [{ id: "i", type: "heading", text: "Left", size: "s" }], right: [{ id: "j", type: "button", label: "Right", url: "northwind.example/right#there" }] }, { id: "k", type: "social", links: [{ kind: "instagram", url: "https://instagram.com/northwind" }] },
];
const DESIGN: Content = { subject: "{{first_name|Hello}}, the new timetable is here", preview: "Three new classes in {{city|your town}}", design: { v: 1, blocks: BLOCKS }, html: null };
const PASTED: Content = { subject: "Hi {{first_name|there}} {early}", preview: "News", design: null, html: `<!doctype html><html><head><title>x</title><style>@media (max-width:480px){.a{width:100%}}</style></head><body><p title="For {{first_name|you}}">Dear {{first_name|O&#39;Friend}} &amp; co, from {{city|your town}} {one}, {{last_name}}</p><!--[if mso]><v:rect href="https://northwind.example/timetable"><center>{{first_name|there}}</center></v:rect><![endif]--><a href="https://northwind.example/timetable">See it</a> <a href="{{unsubscribe}}">Stop</a> <a href="#x">up</a><a name="x"></a></body></html>` };
const input = (content: Content): EmailIn => ({ content, look: LOOK, fields: FIELDS });
const freeze = (content: Content, o: Partial<Parameters<typeof freezeEmail>[0]> = {}) => freezeEmail({ ...input(content), from: "Northwind Studio", replyTo: null, linkHost: HOST, opens: true, utm: UTM, ...o });
const same = (s: string) => s.replace(/&/g, "&amp;");
/** What was sent, with the counting taken out again: its links as they were, no open picture, and nowhere for "Unsubscribe" to go. */
function uncounted(sent: { subject: string; html: string; text: string }, links: string[], token: string) {
  const straight = (s: string, as: (u: string) => string) => s.replace(new RegExp(`https://${HOST}/e/c/${token}/(\\d+)`, "g"), (_m, n: string) => as(links[Number(n) - 1])).split(unsubscribeUrl(HOST, token)).join("#");
  return { subject: sent.subject, html: straight(sent.html, same).replace(/<img src="[^"]*\/e\/o\/[^>]*>/, ""), text: straight(sent.text, (u) => u).replace(/ \(#\)/g, "") };
}

const HOSTILE = [`"><img src=x onerror=alert(1)>`, `' onmouseover='alert(1)`, "</title><script>alert(1)</script>", "{{k}}", "{{h1}}{{t1}}", "{", "}", "}}{{", "Ada\r\nBcc: eve@evil.example", "\u202egnp.exe", "&lt;b&gt;", "<!--", "-->", "$&$1$`", "\u0000", "null", "👩🏽‍🚀", "x".repeat(3000), "أدا", "<![endif]-->", "\\", "%7B%7Bk%7D%7D", "`${1}`"];
const PEOPLE: [string, Person][] = [["everything", person()], ["nothing", person({ firstName: "", lastName: "", attrs: {} })], ...HOSTILE.map((x): [string, Person] => [x.slice(0, 24), person({ firstName: x, lastName: x, attrs: { city: x, joined: x } })])];

describe.each([["a design", DESIGN], ["pasted HTML", PASTED]])("%s", (_kind, content) => {
  const { frozen, links } = freeze(content, { utm: null }), stored = JSON.parse(JSON.stringify(frozen)) as typeof frozen;
  it.each(PEOPLE)("kept, filled in and sent to somebody with %s is letter for letter what the preview showed", (_who, p) => {
    const sent = fillFrozen(stored, valuesFor(stored, p, TOKEN, AT)), seen = previewEmail(input(content), p, AT);
    expect(uncounted(sent, links, TOKEN)).toEqual({ subject: seen.subject, html: seen.html.replace(/ data-block="[^"]*"/g, ""), text: seen.text });
  });
  it.each(PEOPLE)("a person with %s can't change anything in it but the words", (_who, p) => {
    const shape = (html: string) => [...new DOMParser().parseFromString(html, "text/html").querySelectorAll("*")].map((e) => `${e.localName} ${[...e.attributes].map((a) => (/^(?:alt|title)$/.test(a.name) ? a.name : `${a.name}=${a.value}`)).join(" ")}`);
    const sent = fillFrozen(stored, valuesFor(stored, p, TOKEN, AT)), plain = fillFrozen(stored, valuesFor(stored, person(), TOKEN, AT));
    expect(shape(sent.html)).toEqual(shape(plain.html));
    expect(sent.subject).not.toMatch(/[\r\n\u2028\u0000-\u001f\u202e]/); expect(sent.subject.length).toBeLessThan(600);
    // (nor be filled in again by Amazon, or tell anybody the token)
    for (const s of [sent.subject, sent.html, sent.text]) expect(s).not.toMatch(/\{\{|\}\}/);
    expect(sent.subject + sent.text.replaceAll(`/${TOKEN}`, "")).not.toContain(TOKEN);
  });
  it("leaves nothing in it but our own marks, and every one of them always has a value", () => {
    const marks = [frozen.subject, frozen.html, frozen.text].flatMap((s) => [...s.matchAll(/\{\{([^{}]*)\}\}/g)].map((m) => m[1]));
    expect(marks).toContain("k"); expect(marks).toContain("t0"); expect(marks).toContain("h0");
    for (const [, p] of PEOPLE) { const v = valuesFor(frozen, p, TOKEN, AT); expect(Object.keys(v).sort()).toEqual(["k", ...frozen.slots.flatMap((_s, i) => [`h${i}`, `t${i}`])].sort()); for (const m of marks) expect(v[m], m).toBeTypeOf("string"); }
    for (const s of [frozen.subject, frozen.html, frozen.text]) expect(s.replace(/\{\{(?:[ht]\d+|k)\}\}/g, "~")).not.toMatch(/\{\{|\}\}|\{~|~\}/);
  });
  it("its links are the ones the public door reads", async () => {
    const token = await linkToken("a key", 1295, 70), sent = fillFrozen(frozen, valuesFor(frozen, person(), token, AT));
    expect(await readLinkToken("a key", token)).toEqual({ campaign: 1295, contact: 70 });
    expect(sent.html).toContain(`href="${unsubscribeUrl(HOST, token)}"`); expect(sent.html).toContain(`src="${openUrl(HOST, token)}"`); expect(sent.html).toContain(`href="${clickUrl(HOST, token, 1)}"`); expect(sent.text).toContain(unsubscribeUrl(HOST, token));
    const used = [...sent.html.matchAll(/\/e\/c\/[^"/]+\/(\d+)"/g)].map((m) => Number(m[1]));
    expect([...new Set(used)].sort((a, b) => a - b)).toEqual(links.map((_l, i) => i + 1));
  });
  it("somebody who said not to be counted gets the same email with plain links and no picture", () => {
    const { frozen, links } = freeze(content), plain = untracked(frozen, links);
    expect(plain.html).not.toMatch(/\/e\/[co]\//); expect(plain.text).not.toMatch(/\/e\/[co]\//); expect(plain.opens).toBe(false);
    expect(plain.html).toContain(`href="${unsubscribeUrl(HOST, "{{k}}")}"`); expect(plain.text).toContain(unsubscribeUrl(HOST, "{{k}}"));
    for (const l of links) { expect(plain.html).toContain(`href="${same(l)}"`); expect(plain.text).toContain(l); }
    expect(plain.slots).toEqual(frozen.slots);
  });
  it("says how big it'll be, a little over rather than under", () => {
    const { frozen, bytes } = freeze(content), real = bytesOf(fillFrozen(frozen, valuesFor(frozen, person(), TOKEN, AT)).html);
    expect(bytes).toBeGreaterThan(real); expect(bytes).toBeLessThan(real * 1.1);
  });
});

it("fields are filled in among the words, in a picture's, and in what only Outlook reads", () => {
  const { frozen } = freeze({ ...PASTED, html: '<p title="For {{first_name|you}}">Hi {{first_name|there}}</p><img src="https://a.example/p.png" width="50" alt="{{city|Your town}} from above"><!--[if mso]><p>{{first_name|there}}</p><![endif]-->' }), { html } = fillFrozen(frozen, valuesFor(frozen, person({ firstName: 'A"da' }), TOKEN, AT)), d = new DOMParser().parseFromString(html, "text/html");
  expect(d.querySelector("p")!.title).toBe('For A"da'); expect(d.querySelector("p")!.textContent).toBe('Hi A"da'); expect(d.querySelector<HTMLImageElement>("img[width='50']")!.alt).toBe("Leeds from above"); expect(html).toContain("<!--[if mso]><p>A&quot;da</p><![endif]-->");
});

describe("links", () => {
  it("each address once, numbered from 1; email and phone aren't counted, and a line without https:// gets one", () => {
    const { frozen, links } = freeze({ ...DESIGN, design: { v: 1, blocks: [{ id: "1", type: "text", html: '<p><a href="https://a.example/x">1</a><a href="https://a.example/x">2</a><a href="mailto:a@b.example">3</a></p>' }, { id: "0", type: "button", label: "Ring us", url: "tel:+44 1234 567 890" }, { id: "2", type: "button", label: "Go", url: "a.example/y" }, { id: "3", type: "button", label: "Nowhere", url: "" }] } }, { utm: null });
    expect(links).toEqual(["https://a.example/x", "https://a.example/y", "https://northwind.example/privacy"]);
    expect([...frozen.html.matchAll(/href="([^"]*)"/g)].map((m) => m[1].replace(`https://${HOST}`, ""))).toEqual(["/e/c/{{k}}/1", "/e/c/{{k}}/1", "mailto:a@b.example", "tel:+441234567890", "/e/c/{{k}}/2", "/e/u/{{k}}", "/e/u/{{k}}", "/e/c/{{k}}/3"]);
    for (const l of links) expect(l).toMatch(/^(?:https?:\/\/|mailto:|tel:)/);
  });
  it("without counting opens there's no picture", () => { expect(freeze(DESIGN, { opens: false }).frozen.html).not.toContain("/e/o/"); });
  it.each([
    ["https://a.example/x", "https://a.example/x?utm_source=kanbo&utm_medium=email&utm_campaign=New%20timetable"], ["https://a.example/x?a=1", "https://a.example/x?a=1&utm_source=kanbo&utm_medium=email&utm_campaign=New%20timetable"], ["https://a.example/x?", "https://a.example/x?utm_source=kanbo&utm_medium=email&utm_campaign=New%20timetable"],
    ["https://a.example/x#part", "https://a.example/x?utm_source=kanbo&utm_medium=email&utm_campaign=New%20timetable#part"], ["https://a.example/#/page?x=1", "https://a.example/?utm_source=kanbo&utm_medium=email&utm_campaign=New%20timetable#/page?x=1"],
    ["https://a.example/x?utm_source=mine&UTM_Campaign=theirs", "https://a.example/x?utm_source=mine&UTM_Campaign=theirs&utm_medium=email"], ["mailto:a@b.example", "mailto:a@b.example"], ["tel:123", "tel:123"],
  ])("%s says where the click came from, and never over what it says already", (was, now) => { expect(withUtm(was, UTM)).toBe(now); });
  it("adds nothing when there's nothing to say", () => { expect(withUtm("https://a.example/x", null)).toBe("https://a.example/x"); expect(withUtm("https://a.example/x", { source: "", medium: " ", campaign: "" })).toBe("https://a.example/x"); });
});

describe("what's kept", () => {
  it("can be stored and sent as JSON whatever was typed: no zero characters and no half emoji", () => {
    const { frozen, links } = freeze({ subject: "Hi \ud83d{{city|\udc4bx}}\u0000", preview: "\ud83d", design: null, html: `<p>a&#xD83D;b&#0;c {{city|&#xD83D;y}}</p><a href="https://a.example/&#xD83D;x">z</a>\ud83d` }, { from: "North\ud83dwind" });
    for (const s of [frozen.from, frozen.subject, frozen.html, frozen.text, ...frozen.slots, ...links]) expect(/[\u0000]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(s), s).toBe(false);
  });
  it("a subject and a sender's name are one line", () => { const { frozen } = freeze({ ...DESIGN, subject: "One\r\nBcc: eve@evil.example" }, { from: "North\r\nwind" }); expect(frozen.subject).toBe("One Bcc: eve@evil.example"); expect(frozen.from).toBe("North wind"); });
  it("a mark that isn't ours stays where it is when it's filled in", () => { const { frozen } = freeze(DESIGN); expect(fillFrozen(frozen, { k: TOKEN }).subject).toBe("{{t0}}, the new timetable is here"); });
});

describe("the preview", () => {
  it("with nobody chosen shows the words for when a field is empty, or its name in brackets", () => {
    const p = previewEmail(input({ ...DESIGN, subject: "{{first_name|Hello}} {{joined}} {{nope}}", preview: "" }), null);
    expect(p.subject).toBe("Hello [Joined on] [nope]"); expect(p.html).toContain("In your town since a while."); expect(p.preview).toBe("");
  });
  it("says which block is which, so that pressing one finds it, and nothing in it is counted", () => {
    const { html } = previewEmail(input(DESIGN), person(), AT), doc = new DOMParser().parseFromString(html, "text/html");
    expect([...doc.querySelectorAll("[data-block]")].map((e) => e.getAttribute("data-block"))).toEqual([..."abcdefghijk"]);
    expect(html).not.toContain("/e/"); expect(doc.querySelector('a[href="#"]')?.textContent).toBe("Unsubscribe");
  });
});
