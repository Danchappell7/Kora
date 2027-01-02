import { describe, expect, it } from "vitest";
import { cleanNotes, hasFormat, hasPictures, notesHtml, notesText, safeHref, type NoteNode } from "./html";

/** the tree as a line to compare: p(words b(bold)) a[https://…](there) */
const show = (ns: NoteNode[]): string => ns.map((n) => (typeof n === "string" ? n : `${n.tag}${n.href ? `[${n.href}]` : ""}(${show(n.kids)})`)).join("");
const clean = (s: string) => show(cleanNotes(s));
const every = (ns: NoteNode[]): Exclude<NoteNode, string>[] => ns.flatMap((n) => (typeof n === "string" ? [] : [n, ...every(n.kids)]));

describe("notes, shown", () => {
  it("keeps what notes are made of", () => {
    expect(clean("<p>Hello <b>all</b></p><ul><li>one</li><li><i>two</i></li></ul>")).toBe("p(Hello b(all))ul(li(one)li(i(two)))");
    expect(clean("a<br>b")).toBe("abr()b"); expect(clean("<h2>Plan</h2><strong>x</strong><em>y</em>")).toBe("p(b(Plan))b(x)i(y)");
    expect(clean('<a href="https://kanbo.example/x">there</a>')).toBe("a[https://kanbo.example/x](there)");
  });
  it("words with no tags in them keep their lines, and their links can be pressed", () => {
    expect(clean("Agenda:\n- one\n- two")).toBe("Agenda:br()- onebr()- two");
    expect(clean("see https://kanbo.example/a?b=1&c=2, please")).toBe("see a[https://kanbo.example/a?b=1&c=2](https://kanbo.example/a?b=1&c=2), please");
    expect(clean("(https://kanbo.example/a_(b))")).toBe("(a[https://kanbo.example/a_(b)](https://kanbo.example/a_(b)))");
    expect(clean("3 < 5 and a > b & c")).toBe("3 < 5 and a > b & c");
    expect(clean("write to ada@people.example")).toBe("write to a[mailto:ada@people.example](ada@people.example)");
  });
  it("a bare address among tags is a link too, but not twice inside one", () => {
    expect(clean("<p>https://kanbo.example/a</p>")).toBe("p(a[https://kanbo.example/a](https://kanbo.example/a))");
    expect(clean('<a href="https://kanbo.example/a">https://kanbo.example/a</a>')).toBe("a[https://kanbo.example/a](https://kanbo.example/a)");
  });
  it("Outlook's page comes down to its words", () => {
    expect(clean('<html><head><meta charset="utf-8"><style>p{color:red}</style></head><body><div class="x" style="position:fixed"><p>Hi</p></div></body></html>')).toBe("p(p(Hi))");
    expect(clean("<table><tr><td>a</td><td>b</td></tr><tr><td>c</td></tr></table>")).toBe("p(a b )p(c )");
  });
  it("nothing to show is nothing", () => { for (const s of ["", "  ", "<p></p>", "<br><br>", "<div>&nbsp;</div>"]) expect(cleanNotes(s)).toEqual([]); });
});

describe("notes somebody else wrote, who means harm", () => {
  const ATTACKS = [
    "<script>alert(1)</script>hi", "<img src=x onerror=alert(1)>hi", "<svg onload=alert(1)><a xlink:href='javascript:alert(1)'>x</a></svg>hi", "<iframe src='javascript:alert(1)'></iframe>hi",
    "<a href='javascript:alert(1)'>x</a>", "<a href=' java\nscript:alert(1)'>x</a>", "<a href='JaVaScRiPt:alert(1)'>x</a>", "<a href='&#106;avascript:alert(1)'>x</a>", "<a href='data:text/html,<script>alert(1)</script>'>x</a>", "<a href='vbscript:x'>x</a>", "<a href='file:///etc/passwd'>x</a>", "<a href='//evil.example'>x</a>", "<a href='/settings'>x</a>", "<a href='blob:https://x/y'>x</a>", "<a href='intent://x#Intent;end'>x</a>",
    "<p onclick='alert(1)' style='position:fixed;inset:0'>x</p>", "<form action='https://evil.example'><input name=password><button>Sign in</button></form>", "<style>*{display:none}</style>x", "<math><mtext><table><mglyph><style><img src=x onerror=alert(1)></style></mglyph></table></mtext></math>",
    "<noscript><p title='</noscript><img src=x onerror=alert(1)>'></noscript>", "<template><script>alert(1)</script></template>", "<object data='x'></object><embed src='x'>", "<base href='https://evil.example/'><a href='x'>x</a>", "<meta http-equiv=refresh content='0;url=https://evil.example'>x", "<link rel=stylesheet href='https://evil.example/x.css'>x", "<textarea><img src=x onerror=alert(1)></textarea>", "<!--[if IE]><script>alert(1)</script><![endif]-->x", "<a href='https://ok.example' target=_self ping='https://evil.example' onmouseover=alert(1)>x</a>", "<video src=x onerror=alert(1)><source src=x></video>", "<div id='root' class='ksheet-layer' data-kpop>x</div>", "<x-y onfocus=alert(1) tabindex=0>x</x-y>",
  ];
  it.each(ATTACKS)("%s", (bad) => {
    const tree = cleanNotes(bad);
    for (const n of every(tree)) { expect(["p", "b", "i", "u", "s", "a", "br", "ul", "ol", "li", "code", "quote"]).toContain(n.tag); expect(Object.keys(n).sort()).toEqual(n.href ? ["href", "kids", "tag"] : ["kids", "tag"]); if (n.href) expect(n.href).toMatch(/^(https?:\/\/|mailto:|tel:)/); }
    expect(show(tree)).not.toMatch(/alert|javascript:|display:none|password/i);
  });
  it("one nested a thousand deep, or a megabyte long, comes back short of both", () => {
    expect(every(cleanNotes("<div>".repeat(1000) + "x")).length).toBeLessThan(200);
    const t0 = performance.now(), n = every(cleanNotes("<p>word <b>b</b></p>".repeat(60_000))); expect(n.length).toBeLessThanOrEqual(4000); expect(performance.now() - t0).toBeLessThan(4000);
  }, 20_000);
});

describe("an address somebody may press", () => {
  it.each([["https://kanbo.example/x", "https://kanbo.example/x"], ["http://kanbo.example", "http://kanbo.example/"], ["mailto:ada@people.example", "mailto:ada@people.example"], ["tel:+44 20 7946 0000", "tel:+44 20 7946 0000"]])("%s", (a, b) => expect(safeHref(a)).toBe(b));
  it.each(["javascript:alert(1)", "data:text/html,x", "https://", "x", "", "//x.example", "\u0000javascript:alert(1)", "https://user:pw@bank.example/"])("not %s", (a) => expect(safeHref(a)).toBeNull());
});

describe("notes, to be changed: as plain words", () => {
  it("reads them out with their lines", () => {
    expect(notesText("<p>Hello <b>all</b></p><ul><li>one</li><li>two</li></ul><div>end</div>")).toBe("Hello all\n- one\n- two\nend");
    expect(notesText("a<br>b<br><br>c")).toBe("a\nb\n\nc"); expect(notesText('<a href="https://kanbo.example/x">the plan</a>')).toBe("the plan (https://kanbo.example/x)");
    expect(notesText("just\nwords")).toBe("just\nwords");
  });
  it("and back, as both providers keep them: nothing in them can become a tag", () => {
    expect(notesHtml("a < b & c\nsecond")).toBe("a &lt; b &amp; c<br>second"); expect(notesHtml("<script>x</script>")).toBe("&lt;script&gt;x&lt;/script&gt;");
    for (const s of ["a < b & c\nsecond", "<b>not bold</b>", "x\n\ny", 'say "hi"']) expect(notesText(notesHtml(s))).toBe(s);
  });
  it("says whether there's anything to lose by it", () => {
    expect(hasFormat("<p>Hello</p><br>there")).toBe(false); expect(hasFormat("words\nonly")).toBe(false); expect(hasFormat("<b>x</b>")).toBe(true); expect(hasFormat("<ul><li>x</li></ul>")).toBe(true); expect(hasFormat('<a href="https://x.example">there</a>')).toBe(true);
  });
});

it("takes an address only as it's written in full, and a script's own words go with it", () => {
  for (const bad of ["https:people.example", "https:/people.example", "https://people.example/a\nb", "https://people.example\u0000"]) expect(safeHref(bad)).toBeNull();
  expect(notesText("<p>Before</p><script>steal()</script><style>p{}</style><p>After</p>")).toBe("Before\nAfter");
});

describe("notes that are too much", () => {
  it("fifty thousand brackets after an address don't hold the page", () => {
    const s = `https://kanbo.example/a${")".repeat(49_000)}`, from = performance.now(); expect(clean(s).startsWith("a[https://kanbo.example/a](https://kanbo.example/a)")).toBe(true); notesText(s); hasFormat(s);
    expect(performance.now() - from).toBeLessThan(1000);
  });
  it("the same notes are read once, however often they're asked for", () => { const s = "<p>read <b>once</b></p>"; expect(cleanNotes(s)).toBe(cleanNotes(s)); });
  it("an address longer than an address can be stays as words", () => expect(clean(`https://kanbo.example/${"a".repeat(2100)}`)).toMatch(/^https/));
  it("says when something in them isn't shown, and so would go: a picture, a table, words too deep", () => {
    for (const s of ['<p>Plan:</p><img src="https://kanbo.example/a.png"><p>end</p>', "<table><tr><td>10:00</td><td>Ada</td></tr></table>", `${"<div>".repeat(45)}a${"</div>".repeat(45)}`]) expect(hasFormat(s)).toBe(true);
    expect(hasPictures('<img src="https://kanbo.example/a.png">words')).toBe(true); expect(hasPictures("<table><tr><td>a</td></tr></table>")).toBe(false);
    expect(hasPictures('words<img src="https://kanbo.example/seen" width="1" height="1">')).toBe(false); expect(hasFormat("<div>plain</div><div>words</div>")).toBe(false);
  });
});
