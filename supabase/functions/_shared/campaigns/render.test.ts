// How an email is drawn. What it looks like was looked at, wide, on a phone and in the dark; here are the rules a mail app
// holds it to, which nobody can see until it's too late.
import { describe, expect, it } from "vitest";
import { addressOf, becauseLine, companyLine, contrast, type Draw, drawBlock, drawEmail, FONTS, inkOn, pictureOf, quietOn, spaceOf, textOf, themeOf } from "./render";
import { type Block, type BrandLook, type Cell, type Content, DEFAULT_THEME, type Theme } from "./types";

const LOOK: BrandLook = { name: "Northwind Studio", logoUrl: null, theme: DEFAULT_THEME, company: "Northwind Studio Ltd", companyNo: "01234567", registeredOffice: "1 Example Street, Exampletown", postalAddress: "1 Example Street, Exampletown", privacyUrl: null };
const themed = (t: Partial<Theme>): BrandLook => ({ ...LOOK, theme: { ...DEFAULT_THEME, ...t } });
const draw = (blocks: Block[], look = LOOK, more: Partial<Content> = {}) => drawEmail({ content: { subject: "News", preview: "", design: { v: 1, blocks }, html: null, ...more }, look, h: (f) => `[${f}]`, to: (u) => u, leave: "https://links.example/e/u/x", pixel: "https://links.example/e/o/x.gif" });
const doc = (html: string) => new DOMParser().parseFromString(html, "text/html");
/** What a browser that isn't Outlook makes of it, and what Outlook does. */
const outlook = (html: string) => html.replace(/<!--\[if mso\]>([\s\S]*?)<!\[endif\]-->/g, "$1").replace(/<!--\[if !mso\]><!-->[\s\S]*?<!--<!\[endif\]-->/g, "");
/** What a tag's own style comes to: the last word counts, but nothing plain overrules what's important. */
const styleOf = (e: Element): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const x of (e.getAttribute("style") ?? "").split(";").filter(Boolean)) { const k = x.slice(0, x.indexOf(":")), v = x.slice(x.indexOf(":") + 1); if (v.endsWith("!important") || !out[k]?.endsWith("!important")) out[k] = v; }
  return out;
};

const PIC = "https://northwind.example/p.jpg";
const EVERY: Block[] = [
  { id: "1", type: "logo" }, { id: "2", type: "image", url: PIC, alt: "Three people", w: 1200, h: 800 }, { id: "3", type: "heading", text: "Large", size: "l" }, { id: "4", type: "heading", text: "Medium", size: "m", align: "center" }, { id: "5", type: "heading", text: "Small", size: "s" },
  { id: "6", type: "text", html: '<p>One <b>two</b> <a href="https://a.example">three</a></p><ul><li>a</li><li>b</li></ul><ol><li>c</li></ol><blockquote>said</blockquote>' }, { id: "7", type: "text", html: "<p>Small</p>", size: "s", align: "right" },
  { id: "8", type: "button", label: "Book", url: "https://a.example/book" }, { id: "9", type: "button", label: "Wide", url: "https://a.example/wide", wide: true }, { id: "10", type: "button", label: "Middle", url: "https://a.example/m", align: "center" }, { id: "11", type: "button", label: "Right", url: "https://a.example/r", align: "right" },
  { id: "12", type: "image", url: PIC, alt: "Half", width: 50, w: 800, h: 800, align: "right" }, { id: "13", type: "divider" }, { id: "14", type: "space", height: 24 },
  { id: "15", type: "columns", left: [{ id: "16", type: "image", url: PIC, alt: "Left", w: 600, h: 600 }], right: [{ id: "17", type: "heading", text: "Right", size: "s" }, { id: "18", type: "text", html: "<p>Beside it</p>" }, { id: "19", type: "button", label: "In a column", url: "https://a.example/c" }] },
  { id: "20", type: "columns", split: "left", fill: "#0f766e", left: [{ id: "21", type: "text", html: "<p>Two thirds</p>" }], right: [{ id: "22", type: "divider" }] }, { id: "23", type: "social", links: [{ kind: "instagram", url: "https://instagram.com/northwind" }, { kind: "website", url: "https://northwind.example" }] },
];

describe("addresses", () => {
  it.each([
    ["https://a.example/x?a=1&b=2", "https://a.example/x?a=1&b=2"], ["a.example/x", "https://a.example/x"], ["  www.a.example ", "https://www.a.example"], ["//a.example/x", "https://a.example/x"], ["http://a.example", "http://a.example"], ["https://a.example/&copy=2", "https://a.example/&copy=2"],
    ["hello@a.example", "mailto:hello@a.example"], ["mailto:hello@a.example?subject=Hi", "mailto:hello@a.example?subject=Hi"], ["tel:020 7946 0000", "tel:02079460000"], ['https://a.example/"x"<y>', "https://a.example/%22x%22%3Cy%3E"],
    ["https://a.exam\u200bple/\nx", "https://a.example/x"],
    // a phone number as it's printed: the (0) isn't rung from abroad
    ["tel:+44 (0)20 7946 0000", "tel:+442079460000"], ["+44 (0)20 7946-0000", "tel:+442079460000"], ["020 7946 0000", "tel:02079460000"], ["7", null], ["192.168.0.1", null],
    // one to write to, with what to say; and one to nobody, to send on to a friend
    ["mailto:a@a.example?subject=Re: booking", "mailto:a@a.example?subject=Re%3A%20booking"], ["mailto:?subject=Look&body=https://a.example/x", "mailto:?subject=Look&body=https%3A%2F%2Fa.example%2Fx"], ["mailto: a@a.example; b@a.example", "mailto:a@a.example,b@a.example"], ["mailto:hello", null], ["mailto:hello@a", null], ["mailto:", null],
    // what a slip of the finger leaves at the end of a name: it's nowhere
    ["https://a.example/x,y)", "https://a.example/x,y)"], ["https://a,example.co", null], ["https://a.example)", null], ["https://a.example;/x", null], ["https://a..example", null], ["https://a.e", null], ["https://m\u00fcller.example/x", "https://m\u00fcller.example/x"],
    ["", null], ["#", null], ["javascript:alert(1)", null], ["java\tscript:alert(1)", null], ["data:text/html,x", null], ["vbscript:x", null], ["file:///etc/passwd", null], ["timetable.html", null], ["../x", null], ["/x", null], ["localhost", null], ["https://", null], ["Book now", null],
    ["https://a.example/{{first_name}}", null], ["https://a.example/*|FNAME|*", null], ["tel:x", null], [`https://a.example/${"x".repeat(2000)}`, null], [null, null], [{}, null],
  ])("%j goes to %j", (typed, to) => { expect(addressOf(typed)).toBe(to); });
  it("a picture is on the web, or inside its own address, and never a page", () => {
    expect(pictureOf(PIC)).toBe(PIC); expect(pictureOf("data:image/png;base64,iVBORw0KGgo=")).toBe("data:image/png;base64,iVBORw0KGgo="); expect(pictureOf("data:image/svg+xml,%3Csvg%3E")).toBe("data:image/svg+xml,%3Csvg%3E");
    for (const x of ["", "mailto:a@b.example", "data:text/html,x", 'data:image/png;base64,x" onerror="alert(1)', "javascript:alert(1)", "p.jpg", null]) expect(pictureOf(x)).toBeNull();
  });
});

describe("colours", () => {
  const COLOURS = ["#000000", "#ffffff", "#0f766e", "#facc15", "#ef4444", "#777777", "#8a8a8a", "#1f2937", "#fde68a", "#00ff00", "#ff00ff", "#c0c0c0"];
  it("knows black from white", () => { expect(contrast("#000000", "#ffffff")).toBeCloseTo(21); expect(contrast("#777777", "#777777")).toBe(1); });
  it("words can be read on any colour, in a hurry and in small print", () => {
    // (every grey, for there's a stretch in the middle where neither white nor near black will do)
    const greys = Array.from({ length: 256 }, (_x, n) => `#${n.toString(16).padStart(2, "0").repeat(3)}`);
    for (const bg of [...COLOURS, ...greys]) for (const want of COLOURS) if (contrast(inkOn(bg, want), bg) < 4.5 || contrast(quietOn(bg, want), bg) < 4.5) throw new Error(`${want} on ${bg}`);
    expect(inkOn("#ffffff", "#1f2937")).toBe("#1f2937");
  });
  it("and so they can in the email, whatever a brand's colours are and whatever's behind a block", () => {
    const blocks = (fill: string): Block[] => [{ id: "a", type: "heading", text: "Words", size: "m", fill }, { id: "b", type: "text", html: '<p>Words <a href="https://a.example">link</a></p>', fill }, { id: "c", type: "button", label: "Press", url: "https://a.example", fill }, { id: "d", type: "social", links: [{ kind: "x", url: "https://x.com/a" }], fill }, { id: "e", type: "columns", fill, left: [{ id: "f", type: "text", html: "<p>Words</p>" }], right: [{ id: "g", type: "button", label: "Press", url: "https://a.example" }] }];
    for (const fill of COLOURS) for (const accent of ["#0f766e", "#facc15", "#ffffff", "#000000"]) for (const paper of ["#ffffff", "#111827"]) {
      const d = doc(draw(blocks(fill), themed({ accent, paper, back: accent, ink: "#374151" })).html);
      for (const e of d.querySelectorAll("h2, p, a")) {
        let at: Element | null = e, color = "";
        for (; at && !color; at = at.parentElement) color = styleOf(at).color ?? "";
        let bg = "";
        for (at = e; at && !bg; at = at.parentElement) bg = styleOf(at)["background-color"] ?? "";
        expect(contrast(color, bg), `${e.textContent}: ${color} on ${bg}, fill ${fill}, accent ${accent}`).toBeGreaterThanOrEqual(4.5);
      }
      // a button is told from what's behind it
      for (const b of d.querySelectorAll('td[bgcolor][align="center"]')) if (b.textContent === "Press") expect(contrast(b.getAttribute("bgcolor")!, fill)).toBeGreaterThan(1.3);
    }
  });
  it("a theme with things missing, or nonsense in it, gets ours", () => {
    expect(themeOf({} as BrandLook)).toEqual(DEFAULT_THEME); expect(themeOf(themed({ accent: "red;}", ink: "#abc", corner: -5 }))).toEqual({ ...DEFAULT_THEME, ink: "#aabbcc", corner: 0 });
    for (const font of ["constructor", "Comic'\"", null] as never[]) expect(draw(EVERY, themed({ font, headingFont: font })).html).toContain(FONTS.system.css);
  });
});

describe("every block", () => {
  const { html, text } = draw(EVERY), d = doc(html);
  it("is there, and nothing breaks the page round it", () => {
    for (const w of ["Large", "Medium", "Small", "three", "Book", "Wide", "Middle", "Right", "Beside it", "In a column", "Two thirds", "Instagram", "Website"]) expect(d.body.textContent, w).toContain(w);
    // tables inside tables, each closed: the browser changed nothing to make sense of it
    expect((html.match(/<table/g) ?? []).length).toBe((html.match(/<\/table>/g) ?? []).length); expect((html.match(/<td/g) ?? []).length).toBe((html.match(/<\/td>/g) ?? []).length);
    expect(d.querySelectorAll("table").length).toBe((html.replace(/<!--[\s\S]*?-->/g, "").match(/<table/g) ?? []).length);
  });
  it("keeps Outlook's rules: tables said to be only for looks, a width on every picture, its own line heights", () => {
    const o = doc(outlook(html));
    for (const t of o.querySelectorAll("table")) { expect(t.getAttribute("role")).toBe("presentation"); expect([t.getAttribute("cellpadding"), t.getAttribute("cellspacing"), t.getAttribute("border")]).toEqual(["0", "0", "0"]); }
    for (const i of o.querySelectorAll("img")) { expect(Number(i.getAttribute("width"))).toBeGreaterThan(0); expect(i.hasAttribute("alt")).toBe(true); expect(styleOf(i).display).toBe("block"); }
    for (const e of o.querySelectorAll("[style*='line-height']")) { const s = styleOf(e); if (e.localName !== "a" && s["line-height"] !== "0" && e.localName !== "img" && !s.display?.includes("none")) expect(s["mso-line-height-rule"], e.outerHTML.slice(0, 120)).toBe("exactly"); }
    // it takes padding on a cell and nowhere else, and the space inside a button from the cell it's in
    for (const e of o.querySelectorAll("[style*='padding']")) { const s = styleOf(e); if (e.localName === "a") expect(e.parentElement!.getAttribute("style")).toContain(`mso-padding-alt:${s.padding}`); else expect(["td", "body", "ul", "ol", "blockquote", "h1", "h2", "h3"]).toContain(e.localName); }
    // nothing wider than the email, and columns that add up
    for (const e of o.querySelectorAll("[width]")) if (/^\d+$/.test(e.getAttribute("width")!)) expect(Number(e.getAttribute("width"))).toBeLessThanOrEqual(600);
    const pairs = [...html.matchAll(/<!--\[if mso\]><table [^>]*width="544"><tr><td width="(\d+)"[^>]*><!\[endif\]-->[\s\S]*?<!--\[if mso\]><\/td><td width="(\d+)"/g)].map((m) => [Number(m[1]), Number(m[2])]);
    expect(pairs).toEqual([[272, 272], [355, 189]]);
  });
  it("says its background in the old way as well, for apps that drop styles", () => { for (const e of d.querySelectorAll("table[style*='background-color'], td[style*='background-color']")) expect(e.getAttribute("bgcolor")).toBe(styleOf(e)["background-color"]); });
  it("keeps Gmail's rules: sheets it can read, in the head, well under what it takes; and nothing depends on them", () => {
    const sheets = [...d.querySelectorAll("style")];
    expect(sheets.length).toBeGreaterThan(1); for (const s of sheets) { expect(s.closest("head")).not.toBeNull(); const css = s.textContent!; expect((css.match(/\{/g) ?? []).length).toBe((css.match(/\}/g) ?? []).length); expect(css).not.toMatch(/>=|<=|:is\(|:where\(|oklch|rgba?\([^)]*\/|\{\{|\}\}/); }
    expect(sheets.reduce((n, s) => n + s.textContent!.length, 0)).toBeLessThan(4_000);
    // the words' size, colour and font are on them, sheet or no sheet
    for (const e of d.querySelectorAll("h1, h2, h3, p, li")) expect(styleOf(e)["font-size"]).toMatch(/^\d+px$/);
    expect(new TextEncoder().encode(html).length).toBeLessThan(40_000);         // (every kind of block, and there's room for twice as many)
  });
  it("stays light in the dark, wherever a mail app asks", () => { expect(d.querySelector('meta[name="color-scheme"]')?.getAttribute("content")).toBe("light only"); expect(d.querySelector('meta[name="supported-color-schemes"]')?.getAttribute("content")).toBe("light only"); expect(html).toContain(":root{color-scheme:light only");
    // an app that keeps only what's in the body, and darkens that, would turn dark words on a yellow button white
    for (const e of d.querySelectorAll("[bgcolor]")) expect(e.closest('[style*="color-scheme:light only"]'), e.outerHTML.slice(0, 80)).not.toBeNull();
  });
  it("on a phone its sheet puts columns under one another, gives words room at the sides and makes headings smaller", () => {
    const sheet = /@media only screen and \(max-width:620px\)\{([\s\S]*)\} \}/.exec(html)![1], phone = Object.fromEntries([...`${sheet}}`.matchAll(/\.(k-\w+)\{([^}]*)\}/g)].map((m) => [m[1], m[2].split(";")]));
    // no rule for something that isn't there, and nothing that waits for a rule there isn't; and each beats what's on the tag itself
    const used = new Set([...d.querySelectorAll("[class]")].flatMap((e) => [...e.classList])); expect(Object.keys(phone).sort()).toEqual([...used].filter((x) => x !== "k-h3").sort());
    for (const rules of Object.values(phone)) for (const r of rules) expect(r).toMatch(/!important$/);
    expect(phone["k-col"]).toEqual(["display:block!important", "width:100%!important", "max-width:100%!important"]); expect(phone["k-side"]).toEqual(["padding-left:24px!important", "padding-right:24px!important"]);
    expect(phone["k-in"]).toEqual(["padding-left:0!important", "padding-right:0!important"]); expect(phone["k-h1"]).toEqual(["font-size:28px!important", "line-height:36px!important"]); expect(phone["k-h2"]).toEqual(["font-size:22px!important", "line-height:30px!important"]);
  });
  it("one long address among the words breaks where the screen ends, and doesn't make the whole email wider than a phone", () => {
    const words = (page: Document) => [...page.body.querySelectorAll("h1, h2, h3, div, p, a, b, li")].filter((e) => [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim()) && !/display:none/.test(e.getAttribute("style") ?? ""));
    const breaks = (e: Element | null): boolean => !!e && (/(?:^|;)word-break:break-word/.test(e.getAttribute("style") ?? "") || breaks(e.parentElement));
    expect(words(d).length).toBeGreaterThan(20); for (const e of words(d)) expect(breaks(e), e.outerHTML.slice(0, 80)).toBe(true);
    const foot = [...doc(draw([], LOOK, { design: null, html: "<p>Hi</p>" }).html).querySelectorAll("a, b")]; expect(foot).toHaveLength(3); for (const e of foot) expect(breaks(e)).toBe(true);
  });
  it("words to read are 16 px on a phone, and nothing's smaller than 13", () => {
    expect([...d.querySelectorAll("[style*='font-size']")].map((e) => styleOf(e)).filter((s) => !s.display?.includes("none") && !["0", "1px"].includes(s["font-size"])).map((s) => parseInt(s["font-size"])).every((n) => n >= 13)).toBe(true);
    expect(html).not.toMatch(/@media[^}]*k-side[^}]*font-size/); expect(styleOf(d.querySelector("p")!)["font-size"]).toBe("16px");
  });
  it("has the grey line first and the open picture before anything long, neither to be seen", () => {
    const { html } = draw(EVERY, LOOK, { preview: "Three new classes {{first_name|you}}" }), b = doc(html).body.children;
    expect(b[0].textContent).toBe("Three new classes [{{first_name|you}}]"); expect(styleOf(b[0]).display).toBe("none"); expect(b[1].getAttribute("src")).toBe("https://links.example/e/o/x.gif");
    expect(drawEmail({ content: { subject: "", preview: "", design: { v: 1, blocks: [] }, html: null }, look: LOOK, h: String, to: String, leave: "#", pixel: null }).html).not.toContain('width="1"');
  });
  it("says it all again in plain words", () => {
    expect(text).toContain("Large\n\nMedium\n\nSmall\n\nOne two three (https://a.example)\n\n- a\n- b\n\n1. c\n\nsaid");
    expect(text).toContain("Book: https://a.example/book"); expect(text).toContain("Three people"); expect(text).toMatch(/Unsubscribe, or choose what you get: https:\/\/links\.example\/e\/u\/x\n/); expect(text).not.toMatch(/<|&nbsp;|\n{3}/);
  });
});

describe("a block with nothing in it", () => {
  const EMPTY: Block[] = [{ id: "a", type: "heading", text: " \n ", size: "l" }, { id: "b", type: "text", html: "<p></p>" }, { id: "c", type: "button", label: "", url: "https://a.example" }, { id: "d", type: "image", url: "", alt: "" }, { id: "e", type: "social", links: [{ kind: "instagram", url: "" }] }, { id: "f", type: "columns", left: [], right: [] }];
  it("isn't drawn: no gap where it was, no picture that's missing", () => {
    expect(draw(EMPTY).html).toBe(draw([]).html);
    const one: Block = { id: "z", type: "heading", text: "Words", size: "l" }; expect(draw([...EMPTY, one, ...EMPTY]).html).toBe(draw([one]).html);
  });
  it("and nonsense from anywhere draws nothing rather than breaking the rest", () => {
    const odd = [null, 1, "x", {}, { type: "nope" }, { type: "columns" }, { type: "text", html: null }, { type: "heading", text: {} }, { type: "social", links: "x" }, { type: "image", url: {}, w: "x" }, { type: "button", label: 1 }, { type: "space", height: "x" }, { type: "constructor" }] as never[];
    const { html } = draw([...odd, { id: "z", type: "heading", text: "Words", size: "constructor" as never }]); expect(doc(html).body.textContent).toContain("Words"); expect(html).not.toMatch(/undefined|NaN|\[object/);
    for (const blocks of [null, "x", {}] as never[]) expect(() => drawEmail({ content: { subject: "", preview: "", design: { v: 1, blocks }, html: null }, look: LOOK, h: String, to: String, leave: "#", pixel: null })).not.toThrow();
  });
  it("words in a block can't be more than words", () => {
    const x = '"><script>alert(1)</script><img src=x onerror=alert(1)>', { html } = drawEmail({ h: (f) => `[${f}]`, to: (u) => u, leave: "#", pixel: null, mark: true, content: { subject: x, preview: x, html: null, design: { v: 1, blocks: [{ id: x, type: "heading", text: x, size: "l" }, { id: "b", type: "text", html: `<p>${x}</p>` }, { id: "c", type: "button", label: x, url: `https://a.example/${x}`, color: `red;${x}` }, { id: "d", type: "image", url: PIC, alt: x, link: "javascript:alert(1)" }] } }, look: { ...LOOK, name: x, company: x, postalAddress: x, logoUrl: x, privacyUrl: "javascript:alert(1)", theme: { ...DEFAULT_THEME, accent: x, font: x as never } } });
    const d = doc(html); expect(d.querySelectorAll("script, [onerror]")).toHaveLength(0); expect(d.querySelectorAll("img")).toHaveLength(1); expect(d.querySelector("[data-block]")!.getAttribute("data-block")).toBe(x); expect(d.title).toBe(x); expect(html).not.toMatch(/href="javascript/);
  });
});

describe("space", () => {
  const h: Block = { id: "h", type: "heading", text: "x", size: "l" }, t: Block = { id: "t", type: "text", html: "<p>x</p>" }, pic: Block = { id: "p", type: "image", url: PIC, alt: "" }, red: Block = { ...t, fill: "#ef4444" };
  it("is wide at the edges, close under a heading, and none round a picture that runs to them", () => {
    expect(spaceOf(h, { before: null, after: t })).toEqual({ top: 40, bottom: 6 }); expect(spaceOf(t, { before: h, after: null })).toEqual({ top: 8, bottom: 40 }); expect(spaceOf(pic, { before: null, after: t }).top).toBe(0);
  });
  it("a band of colour has room inside it, and so has what's next to it; two of one colour are one band", () => { expect(spaceOf(red, { before: t, after: t })).toEqual({ top: 32, bottom: 32 }); expect(spaceOf(t, { before: red, after: t })).toEqual({ top: 32, bottom: 8 }); expect(spaceOf(red, { before: red, after: red })).toEqual({ top: 8, bottom: 8 }); });
  it("is what somebody set, wherever it is, and never silly", () => { expect(spaceOf({ ...h, top: 0, bottom: 12 }, { before: null, after: red })).toEqual({ top: 0, bottom: 12 }); expect(spaceOf({ ...h, top: 9999, bottom: -5 })).toEqual({ top: 80, bottom: 0 }); });
  it("the designer's page has the same, once it's told what's beside a block", () => {
    const d: Draw = { look: LOOK, h: String, to: String }, cell = (html: string) => /style="padding:([^;"]+)/.exec(html)?.[1], all = doc(draw([h, t]).html);
    expect([cell(drawBlock(h, d, 600, { before: null, after: t })), cell(drawBlock(t, d, 600, { before: h, after: null }))]).toEqual([...all.querySelectorAll("td.k-side")].map((e) => styleOf(e).padding));
  });
});

describe("on the designer's page, and narrow", () => {
  const canvas = (b: Block, width?: number) => drawBlock(b, { look: LOOK, h: String, to: String, canvas: true }, width, { before: null, after: null });
  it("nothing can be pressed, and nothing's there that only Outlook reads", () => { for (const b of EVERY) { const html = canvas(b); expect(html, b.type).not.toMatch(/href=|<!--/); expect(html).toMatch(/^<table/); } });
  it("a network without an address is still shown there, to be filled in", () => { const b: Block = { id: "s", type: "social", links: [{ kind: "tiktok", url: "" }] }; expect(canvas(b)).toContain("TikTok"); expect(draw([b]).html).not.toContain("TikTok"); });
  it("under 480 px it's drawn as on a phone: one column, smaller headings, words the same size", () => {
    const cols = doc(canvas(EVERY.find((b) => b.id === "15")!, 375)); for (const c of cols.querySelectorAll(".k-col")) expect(styleOf(c).display).toBe("block");
    expect(canvas(EVERY[2], 375)).toContain("font-size:28px"); expect(canvas(EVERY[2], 600)).toContain("font-size:32px"); expect(canvas(EVERY[5], 375)).toContain("font-size:16px");
    expect(Number(/width="(\d+)"/.exec(canvas({ id: "x", type: "image", url: PIC, alt: "", width: 50, w: 1000 }, 375).slice(120))?.[1])).toBeLessThan(200);
  });
  it("a picture takes its share of the room, wide or on a phone, here and in the email, and is never drawn bigger than it is", () => {
    // as a browser works it out, sheet or no sheet
    const img = (html: string) => doc(html).querySelector(`img[src="${PIC}"]`)!, size = (html: string, room: number) => { const s = styleOf(img(html)); expect(img(html).hasAttribute("class")).toBe(false); return Math.min((room * parseFloat(s.width)) / 100, parseFloat(s["max-width"])); };
    for (const w of [undefined, 80, 300, 1200]) for (const width of [undefined, 10, 50, 85]) for (const inColumn of [false, true]) {
      const pic: Cell = { id: "x", type: "image", url: PIC, alt: "", width, w }, b: Block = inColumn ? { id: "c", type: "columns", left: [pic], right: [] } : pic, flush = !inColumn && !width && w !== 80 && w !== 300;
      for (const [room, at] of [[inColumn ? 248 : flush ? 600 : 520, 600], [flush ? 375 : 327, 375]]) {
        const want = Math.min((room * (width ?? 100)) / 100, w ?? room), note = `${w} px, ${width ?? 100}%${inColumn ? " in a column" : ""}, ${at} px wide`;
        expect(size(draw([b]).html, room), note).toBeCloseTo(want); expect(size(canvas(b, at), room), note).toBeCloseTo(want); if (at === 600) expect(Number(img(draw([b]).html).getAttribute("width")), note).toBe(Math.round(want));
      }
    }
  });
  it("the designer's page finds both columns, the left one first, to put its own drop places in: an empty one too", () => {
    const both = EVERY.find((b) => b.id === "15") as Extract<Block, { type: "columns" }>, cells = (b: Block) => [...doc(canvas(b)).querySelectorAll(".k-in")];
    expect(cells(both).map((c) => [!!c.querySelector("img"), c.querySelector("h3")?.textContent])).toEqual([[true, undefined], [false, "Right"]]);
    expect(cells({ ...both, left: [] }).map((c) => c.querySelector("h3")?.textContent)).toEqual([undefined, "Right"]); expect(cells({ ...both, right: [] }).map((c) => !!c.querySelector("img"))).toEqual([true, false]);
  });
  it("one under the other there's room between them, and none for a side with nothing in it", () => {
    const both = EVERY.find((b) => b.id === "15") as Extract<Block, { type: "columns" }>, gap = (b: Block) => doc(draw([b]).html).querySelectorAll(".k-r").length;
    expect([gap(both), gap({ ...both, left: [] }), gap({ ...both, right: [] })]).toEqual([1, 0, 0]);
  });
  it("columns go under one another by themselves when there's no room, sheet or no sheet", () => { const d = doc(draw([EVERY.find((b) => b.id === "15")!]).html), [l, r] = [...d.querySelectorAll(".k-col")].map(styleOf); expect([l.display, l.width, r.display, r.width]).toEqual(["inline-block", "100%", "inline-block", "100%"]); expect(parseInt(l["max-width"]) + parseInt(r["max-width"])).toBe(544);       // (exactly: a pixel more and they never stand side by side, one less and they stop short of the edge above them)
    // and then both begin where the words above them do
    const cell = d.querySelector("td.k-side")!; for (const x of d.querySelectorAll(".k-in")) expect(parseInt(styleOf(cell).padding.split(" ")[1]) + parseInt(styleOf(x).padding.split(" ")[1])).toBe(40); });
});

describe("a tall picture, in pieces", () => {
  // (Outlook on Windows cuts off what's taller than 1,728 px, so it's stored as several)
  const more = [{ url: "https://northwind.example/2.png", w: 1200, h: 1648 }, { url: "https://northwind.example/3.png", w: 1200, h: 700 }], to = "https://a.example/programme";
  const tall: Extract<Block, { type: "image" }> = { id: "t", type: "image", url: PIC, alt: "The whole programme", link: to, w: 1200, h: 1696, more }, one: Block = { ...tall, more: undefined };
  const canvas = (b: Block, width?: number) => drawBlock(b, { look: LOOK, h: String, to: String, canvas: true }, width, { before: null, after: null });
  const table = (html: string) => doc(html).querySelector(`img[src="${PIC}"]`)!.closest("table")!, cells = (html: string) => [...table(html).rows].map((r) => { expect(r.cells).toHaveLength(1); return r.cells[0]; }), imgs = (html: string) => cells(html).map((c) => c.querySelector("img")!);
  it("is pictures that touch, from the top down: a row for each, with nothing else in it and no height of its own", () => {
    for (const html of [draw([tall]).html, outlook(draw([tall]).html), canvas(tall), canvas(tall, 375), draw([{ ...tall, link: undefined }]).html]) {
      expect(imgs(html).map((x) => x.getAttribute("src"))).toEqual([PIC, ...more.map((m) => m.url)]);
      expect(table(html).textContent).toBe("");
      for (const c of cells(html)) { expect(styleOf(c)).toMatchObject({ padding: "0", "font-size": "0", "line-height": "0" }); expect(c.querySelectorAll("img")).toHaveLength(1); for (const x of c.querySelectorAll("*")) expect(styleOf(x).display).toBe("block"); }
    }
  });
  it("each says its own size, which is all Outlook goes by", () => {
    const sizes = (b: Block) => imgs(draw([b]).html).map((x) => [x.getAttribute("width"), x.getAttribute("height")].join(" x "));
    expect(sizes(tall)).toEqual(["600 x 848", "600 x 824", "600 x 350"]); expect(sizes({ ...tall, width: 50 })).toEqual(["260 x 367", "260 x 357", "260 x 152"]);
  });
  it("they're as wide as one another and on the same side, whatever was chosen: just as the one picture would be", () => {
    for (const w of [300, 1200]) for (const width of [undefined, 40]) for (const align of [undefined, "left", "right"] as const) for (const inColumn of [false, true]) {
      const at = (b: Block): Block => (inColumn ? { id: "c", type: "columns", left: [b as Cell], right: [] } : b), pieces = cells(draw([at({ ...tall, w, width, align })]).html), look = (c: Element) => { const { width: wide, "max-width": most, margin } = styleOf(c.querySelector("img")!); return [wide, most, margin, c.getAttribute("align")].join(); };
      expect(draw([at({ ...one, w, width, align })]).html).toContain(pieces[0].innerHTML); expect(new Set(pieces.map(look)).size, look(pieces[1])).toBe(1); expect(pieces[1].getAttribute("align")).toBe(align === "left" ? null : align ?? "center");
    }
  });
  it("each goes where the block does; what it shows is said by the first, and whoever has it read out isn't told three times", () => {
    const { html } = draw([tall]);
    expect(cells(html).map((c) => ["href", "aria-hidden", "tabindex"].map((k) => c.querySelector("a")!.getAttribute(k)))).toEqual([[to, null, null], [to, "true", "-1"], [to, "true", "-1"]]);
    expect(imgs(html).map((x) => x.getAttribute("alt"))).toEqual(["The whole programme", "", ""]); expect(canvas(tall)).not.toContain("href");
  });
  it("in plain words it's there once, and so is where it goes", () => { for (const x of [tall, { ...tall, link: undefined }, { ...tall, alt: "" }]) expect(draw([EVERY[2], x, EVERY[3]]).text).toBe(draw([EVERY[2], { ...x, more: undefined }, EVERY[3]]).text); expect(draw([tall]).text).toMatch(/^The whole programme: https:\/\/a\.example\/programme\n/); });
  it("what isn't a picture is left out of it, and with no pieces it's drawn as it always was", () => {
    for (const odd of [[], "x", 1, {}, [null, 1, {}, { url: "javascript:alert(1)" }, { url: {} }]]) expect(draw([{ ...tall, more: odd as never }]).html).toBe(draw([one]).html);
    expect(imgs(draw([{ ...tall, more: [{ url: "p.jpg" }, more[1]] as never }]).html)).toHaveLength(2);
    // (one that isn't tall stands right in its block's own cell)
    expect(styleOf(table(draw([one]).html).rows[0].cells[0])).toHaveProperty("word-break");
  });
});

describe("the end of every email", () => {
  const line = (x: Partial<BrandLook>) => companyLine({ ...LOOK, ...x });
  it.each([
    [{}, "Northwind Studio Ltd, company number 01234567. Registered office and postal address: 1 Example Street, Exampletown."],
    [{ postalAddress: "PO Box 1,\nExampletown," }, "Northwind Studio Ltd, company number 01234567. Registered office: 1 Example Street, Exampletown. Postal address: PO Box 1, Exampletown."],
    [{ registeredOffice: "", companyNo: "" }, "Northwind Studio Ltd. 1 Example Street, Exampletown."], [{ company: "", companyNo: "", registeredOffice: "" }, "Northwind Studio. 1 Example Street, Exampletown."], [{ registeredOffice: "1 example street  Exampletown." }, "Northwind Studio Ltd, company number 01234567. Registered office and postal address: 1 example street  Exampletown."],
  ] as [Partial<BrandLook>, string][])("%o", (x, words) => { expect(line(x)).toBe(words); });
  it("says who, why, how to stop and where they are, in words and in a link, and a privacy page only when there is one", () => {
    const d = doc(draw([]).html), t = d.body.textContent!; expect(t).toContain("You’re getting this because you agreed to hear from Northwind Studio."); expect(t).toContain(companyLine(LOOK));
    expect([...d.querySelectorAll("a")].map((a) => [a.textContent, a.getAttribute("href")])).toEqual([["Unsubscribe", "https://links.example/e/u/x"], ["Choose what you get", "https://links.example/e/u/x"]]);
    expect(draw([], { ...LOOK, privacyUrl: "northwind.example/privacy" }).html).toContain('href="https://northwind.example/privacy"'); expect(becauseLine({ ...LOOK, name: "" })).toBe("You’re getting this because you agreed to hear from Northwind Studio Ltd.");
  });
  const under = (html: string) => draw([], LOOK, { design: null, html }).html;
  it("says the same under HTML that was pasted, in Outlook too, and nothing comes after it", () => {
    const lines = (d: Document) => { for (const e of d.querySelectorAll("br, p, div, td")) e.append("\n"); return d.body.textContent!.split("\n").map((x) => x.trim()).filter(Boolean); }, want = lines(doc(draw([]).html));
    for (const html of ["<p>Hi</p>", '<html><body><p>Hi</p></body></html>', '<div style="display:none"><table><tr><td><a href="https://a.example">Hi']) for (const seen of [under(html), outlook(under(html))]) { const d = doc(seen.replace(/<!--\[if[\s\S]*?<!\[endif\]-->/g, "")); expect(lines(d).slice(-want.length)).toEqual(want); expect(d.body.lastElementChild!.textContent).toContain(companyLine(LOOK)); }
    // (the tables only Outlook has are closed again)
    const all = outlook(under("<p>Hi</p>")); for (const t of ["table", "tr", "td", "div"]) expect(all.split(`<${t} `).length + all.split(`<${t}>`).length - 2, t).toBe(all.split(`</${t}>`).length - 1);
  });
  it("each tag of it says itself, importantly, whatever their style sheet could hide it with", () => {
    const foot = doc(under("<p>Hi</p>")).querySelector("body > .k-foot")!, tags = [foot, ...foot.querySelectorAll("*")].filter((e) => e.localName !== "br"); expect(tags.map((e) => `${e.localName}.${e.className}`)).toEqual(["div.k-foot", "div.k-foot", "b.k-foot", "a.k-foot", "a.k-foot"]);
    for (const e of tags) {
      const firm = e.getAttribute("style")!.split(";").filter((x) => x.endsWith("!important")).map((x) => x.replace("!important", "").split(":")), says = Object.fromEntries(firm);
      // everything goes back to how it was, first, and then come our own
      expect(firm[0]).toEqual(["all", e === foot ? "initial" : "revert"]);
      // (what Gmail keeps of a sheet and would do: it doesn't know "all")
      expect(says).toMatchObject({ display: e.localName === "div" ? "block" : "inline", float: "none", visibility: "visible", opacity: "1", zoom: "1", "mix-blend-mode": "normal", direction: "ltr", "unicode-bidi": "normal", "writing-mode": "horizontal-tb", "letter-spacing": "normal", "word-spacing": "normal", "font-size-adjust": "none" });
      if (e.localName === "div") expect(says).toMatchObject({ height: "auto", "max-height": "none", "min-width": e === foot ? "240px" : "0", overflow: "visible", "text-indent": "0", "white-space": "normal", columns: "auto" });
      if (e !== foot) { expect(says["font-size"]).toBe("13px"); expect(contrast(says.color, styleOf(foot).background.replace("!important", ""))).toBeGreaterThanOrEqual(4.5); expect(says.background).toBe("none"); }
    }
    // (in front of what they lay over it, and neither squeezed by a page they made narrow nor lost in the middle of one they made endless)
    expect(styleOf(foot)).toMatchObject({ position: "relative!important", "z-index": "2147483647!important", "min-width": "240px!important", "max-width": "100vw!important" });
  });
  it.each([
    ["p::after{content:''}", "p:not(.k-foot)::after{content:''}"], ["*:BEFORE, a:hover:after {}", "*:not(.k-foot):BEFORE, a:hover:not(.k-foot):after {}"], ["@media (max-width:600px){div::first-line{color:red} }", "@media (max-width:600px){div:not(.k-foot)::first-line{color:red} }"], ["p:/**/:first-letter{}", "p:not(.k-foot)::first-letter{}"],
    ["p::\\61 fter{}", ".none{}"], ["p:\\:after{}", ".none{}"], [".sm\\:w-1\\/2:hover, .before\\:x, li:first-child{color:red}", ".sm\\:w-1\\/2:hover, .before\\:x, li:first-child{color:red}"], ["/* a::after */ .x{content:'::after'}", "/* a::after */ .x{content:'::after'}"],
  ])("nor lays anything over it with %s", (theirs, sent) => { expect(/<style>([\s\S]*?)<\/style>/.exec(under(`<style>${theirs}</style><p>Hi</p>`))?.[1]).toBe(sent); });
  it("nor cuts it off, moves it or keeps anybody from scrolling to it: what's said of the whole page doesn't count, whichever of its tags it has", () => {
    const pages = ["<p>Hi</p>", "<html><body><p>Hi</p></body></html>", '<html><body bgcolor="#eee" style="height:100%!important;display:flex;font-family:&quot;A&quot;,b"><p>Hi</p></body></html>', "<html><head><style>body{display:none!important}</style></head><p>Hi</p></html>", "<!doctype html><head></head><p>Hi</p>", "<!-- x --><body>Hi", '<html style="clip-path:inset(0 0 200px 0)"><p>Hi'];
    for (const html of pages) for (const e of [doc(under(html)).documentElement, doc(under(html)).body]) {
      expect(styleOf(e), html).toMatchObject(Object.fromEntries(Object.entries({ display: "block", position: "static", height: "auto", "max-height": "none", overflow: "visible", columns: "auto", "writing-mode": "horizontal-tb", contain: "none", transform: "none", zoom: 1, opacity: 1, "clip-path": "none", mask: "none", "-webkit-mask": "none" }).map(([k, v]) => [k, `${v}!important`])));
      expect(e.matches(":not(.k-foot)"), html).toBe(false);      // (so that no "::after" of theirs on the page itself lies over the footer)
    }
    // (the rest of what they say of it stays, only it no longer goes before anything)
    const kept = doc(under('<html><body bgcolor="#eee" class="x" style="margin:0 !important;font-family:&quot;A&quot;,b;color:#111!important"><p>Hi</p></body></html>')).body; expect([kept.getAttribute("bgcolor"), kept.classList.contains("x"), styleOf(kept).margin.trim(), styleOf(kept)["font-family"], styleOf(kept).color]).toEqual(["#eee", true, "0", '"A",b', "#111"]);
  });
  it.each(["display:none!important;/*", "display:none!important;x:(", "display:none!important;x:'", "display:none ! IMPORTANT", "display:none!\\69mportant", "display:none!/**/important", "display:none!!importantimportant"])("nor by saying it on the page's own tag, finished or not: %s", (style) => {
    for (const html of [`<html><body style="${style}"><p>Hi</p></body></html>`, `<html style="${style}"><body><p>Hi</p></body></html>`]) for (const e of [doc(under(html)).documentElement, doc(under(html)).body]) { const said = e.getAttribute("style")!; expect(said.startsWith("display:block!important;")).toBe(true); expect(said.slice(said.lastIndexOf("clip-path:none!important") + 24)).not.toContain("!"); }
  });
  it("leaves no field in the page's own style: nothing would fill it in, and nobody would get the email", () => { for (const tag of ['<body style="background:{{ colour }}">', '<body style="background:&#123;&#123; colour }}" class="{{b}}">', '<html style="x:{{{a}}}"><body>']) expect(under(`<html>${tag}<p>Hi</p></body></html>`)).not.toMatch(/\{\{|\}\}/); });
});

describe("in plain text", () => {
  it.each([
    ["<h1>One</h1><p>Two<br>three</p><p>Four</p>", "One\n\nTwo\nthree\n\nFour"], ["<p>A <b>b</b><i> c </i>d</p>", "A b c d"], ["<ul><li>One<ul><li>In it</li></ul></li><li>Two</li></ul>", "- One\n  - In it\n- Two"], ["<ol><li>One</li><li>Two</li></ol>", "1. One\n2. Two"],
    ['<a href="https://a.example/x">Read it</a>', "Read it: https://a.example/x"], ['<p>Go <a href="https://a.example/x">there</a> now</p>', "Go there (https://a.example/x) now"], ['<a href="https://a.example">a.example</a>', "a.example"], ['<a href="mailto:a@b.example">Ask</a>', "Ask: a@b.example"],
    ['<a href="https://a.example"><img src="x" alt="See it"></a>', "See it: https://a.example"], ['<img src="x" alt=""><p>Hi</p>', "Hi"], ['<div style="display:none">Hidden</div><p>Seen</p>', "Seen"], ["<table><tr><td>A</td><td>B</td></tr><tr><td>C</td></tr></table>", "A B\nC"], ["<style>p{}</style><!-- note --><p>Fish &amp; chips&nbsp;&copy;</p>", "Fish & chips ©"],
    ["&lt;b&gt; {{h0}} {{k}} &#123;&#123;x", "<b> {{h0}} {{k}} { {x"],
  ])("%s", (html, text) => { expect(textOf(html)).toBe(text); });
  it("can be asked for only the words people read", () => { expect(textOf('<p>Go <a href="https://a.example/x">there</a> <img alt="a picture"></p>', true)).toBe("Go there"); });
});
