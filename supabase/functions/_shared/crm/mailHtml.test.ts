// An email's HTML comes from a browser, a paste or a template: whatever is in it, only what an email may carry comes out.
import { describe, expect, it } from "vitest";
import { cleanHref, cleanMailHtml, escapeHtml, mailHtmlText, splitQuote, splitQuoteHtml, textToMailHtml } from "./mailHtml.ts";
import { composeHtml } from "./serverSend.ts";

describe("cleaning an email's HTML", () => {
  it("keeps the formatting people use, as it is", () => {
    for (const s of ["<p>Hi <b>Jane</b>, <i>see</i> <u>this</u></p>", '<p><a href="https://acme.com/?a=1&amp;b=2">Prices</a></p><ul><li>One</li><li>Two</li></ul>', "<ol><li>A<ul><li>B</li></ul></li></ol>", "<p>One<br>two</p><blockquote><p>Before</p></blockquote>", "<p>Hi {{first_name|there}}</p>", "<p>5 &lt; 6 &amp; 7</p>"]) {
      expect(cleanMailHtml(s)).toBe(s);
      expect(cleanMailHtml(cleanMailHtml(s))).toBe(s);
    }
  });
  it("lets nothing through that could run, load, style or pretend", () => {
    const bad = [
      '<script>alert(1)</script><p>x</p>', '<p onclick="alert(1)">x</p>', '<img src=x onerror=alert(1)><p>x</p>', '<p style="position:fixed">x</p>', '<a href="javascript:alert(1)">x</a>', '<a href="JaVa\tScRipt:alert(1)">x</a>',
      '<a href="&#106;avascript:alert(1)">x</a>', '<a href=" data:text/html,<script>alert(1)</script>">x</a>', '<svg><a href="https://x.com"><script>1</script></a></svg><p>x</p>', '<iframe src="https://x.com"></iframe><p>x</p>', '<style>p{background:url(https://x.com)}</style><p>x</p>',
      '<p class="a" id="b" data-x="c">x</p>', '<scr<script>ipt>alert(1)</script><p>x</p>', '<!--><script>alert(1)</script>--><p>x</p>', '<p title="</p><script>alert(1)</script>">x</p>', '<a href="https://ok.com" onmouseover="alert(1)">x</a>', "<a href='https://ok.com/\"onclick=\"alert(1)'>x</a>",
      '<math><mtext><img src=x onerror=alert(1)></mtext></math><p>x</p>', '<form action="https://x.com"><input name=a><button>x</button></form>', "<a href=\"vbscript:x\">x</a>", "<base href=\"https://evil.com\"><p>x</p>", "<p>x\u202egnp.exe</p>",
    ];
    for (const s of bad) {
      const out = cleanMailHtml(s);
      expect(out, s).toMatch(/x/);
      expect(out.replace(/<\/?(p|br|b|strong|i|em|u|ul|ol|li|blockquote)>|<a href="(https?:\/\/|mailto:)[^"<>]*">|<\/a>/g, ""), s).not.toMatch(/[<>]/);
      expect(out, s).not.toMatch(/javascript:|vbscript:|data:|\u202e/i);
    }
  });
  it("closes what's left open and puts things where they belong", () => {
    expect(cleanMailHtml("<p>One<p>Two <b>bold")).toBe("<p>One</p><p>Two <b>bold</b></p>");
    expect(cleanMailHtml("<ul> <li>a<li>b</ul>")).toBe("<ul><li>a</li><li>b</li></ul>");
    expect(cleanMailHtml("<li>alone</li>")).toBe("<ul><li>alone</li></ul>");
    expect(cleanMailHtml("</p></ul>x</b>")).toBe("x");
    expect(cleanMailHtml('<div>One</div><div>Two</div><h1>Three</h1>')).toBe("<p>One</p><p>Two</p><p>Three</p>");
    expect(cleanMailHtml('<b style="font-weight:normal"><p>Docs</p></b>')).toBe("<p>Docs</p>");
    expect(cleanMailHtml('<a href="https://a.com">a <a href="https://b.com">b</a></a>')).toBe('<a href="https://a.com">a </a><a href="https://b.com">b</a>');
  });
  it("keeps a pasted table's cells apart", () => {
    const table = "<table><tr><th>Item</th><th>Price</th></tr><tr><td>Chair</td><td><b>£40</b></td><td>each</td></tr></table>";
    expect(cleanMailHtml(table)).toBe("<p>Item Price</p><p>Chair <b>£40</b> each</p>");
    expect(mailHtmlText(table)).toBe("Item Price\n\nChair £40 each");
    expect(cleanMailHtml("<table><tr><td><p>One</p></td><td><p>Two</p></td></tr></table>")).toBe("<p>One</p><p>Two</p>");
  });
  it("is nothing when there are no words", () => { for (const s of ["", null, "<p></p>", "<p><br></p>", "<p>&nbsp;</p>", "<img src=x>"]) expect(cleanMailHtml(s)).toBe(""); });
  it("takes no longer than the text is long, however it's made", () => {
    const n = 200_000, began = Date.now();
    for (const s of ["<".repeat(n), "<p>".repeat(n / 4), "<!--".repeat(n / 4), "<script>".repeat(n / 8), "<a href=\"".repeat(n / 9), "&".repeat(n), "<p><br></p>".repeat(n / 11), `<p>${"\u00a0".repeat(n)}`, "<ul><li>".repeat(n / 8), "<b></b>".repeat(n / 7), `<p>${"<br>".repeat(n / 4)}x`]) { cleanMailHtml(s); mailHtmlText(s); }
    expect(Date.now() - began).toBeLessThan(8000);
  });
  it("knows a link that may be kept", () => {
    expect([cleanHref("https://acme.com/a b"), cleanHref("mailto:jane@acme.com"), cleanHref("acme.com/prices"), cleanHref("{{company.domain}}"), cleanHref("https://{{company.domain}}/x")]).toEqual(["https://acme.com/a%20b", "mailto:jane@acme.com", "https://acme.com/prices", "{{company.domain}}", "https://{{company.domain}}/x"]);
    for (const x of ["", "javascript:1", "//evil.com", "/crm", "ftp://x.com", "https://", "data:text/html,x", "file:///etc", "java\nscript:1"]) expect(cleanHref(x), x).toBeNull();
  });
});
describe("the plain text beside it", () => {
  it("reads the same without the formatting", () => {
    expect(mailHtmlText('<p>Hi <b>Jane</b>,</p><p>Our <a href="https://acme.com/prices">prices</a> and <a href="https://acme.com">acme.com</a>:</p><ul><li>One</li><li><p>Two</p></li></ul><ol><li>A</li><li>B</li></ol><p>Ann<br>Studio &amp; Co</p>'))
      .toBe("Hi Jane,\n\nOur prices (https://acme.com/prices) and acme.com:\n\n- One\n- Two\n\n1. A\n2. B\n\nAnn\nStudio & Co");
  });
  it("opens as paragraphs, with nothing in it read as HTML", () => {
    expect(textToMailHtml("Hi <b>\nyou\n\n\nBye & thanks")).toBe("<p>Hi &lt;b&gt;<br>you</p><p>Bye &amp; thanks</p>");
    expect(mailHtmlText(textToMailHtml("Hi <b>\nyou\n\nBye"))).toBe("Hi <b>\nyou\n\nBye");
    expect(escapeHtml(`"'<>&`)).toBe("&quot;&#39;&lt;&gt;&amp;");
  });
});

describe("the email being answered", () => {
  it("goes under the signature, folded away for whoever gets it, but not when it's passed on", () => {
    const sign = { signature: { text: "Ann", html: "<p><b>Ann</b></p>" }, unsubscribe: null }, was = "<blockquote><p>Hi</p></blockquote>";
    expect(composeHtml("", `<p>Yes</p><p>On 3 Dec 2026, Bob wrote:</p>${was}`, sign)).toBe(`<p>Yes</p><p><b>Ann</b></p><div class="gmail_quote"><p>On 3 Dec 2026, Bob wrote:</p>${was}</div>`);
    expect(composeHtml("", `<p>Fyi</p><p>On 3 Dec 2026, Bob wrote:<br>Subject: Plan<br>To: Ann</p>${was}`, sign)).toBe(`<p>Fyi</p><p><b>Ann</b></p><p>On 3 Dec 2026, Bob wrote:<br>Subject: Plan<br>To: Ann</p>${was}`);
  });
  it("is told apart from the writer's own words", () => {
    expect(splitQuote("Yes\n\nOn 3 Dec 2026, Ann wrote:\n> Hi\n>\n> On 1 Dec 2026, Bob wrote:\n> > Hey")).toEqual({ own: "Yes\n", quoted: "On 3 Dec 2026, Ann wrote:\n> Hi\n>\n> On 1 Dec 2026, Bob wrote:\n> > Hey" });
    expect(splitQuote("Fyi\n\nOn 3 Dec 2026, Ann wrote:\nSubject: Plan\nTo: Bob\nCc: Cat\n> Hi").quoted).toMatch(/^On 3 Dec/);
    // somebody's own words, however they look
    for (const x of ["On Monday Ann wrote:\nno", "> only a quote", "On 3 Dec, Ann wrote:", "On 3 Dec, Ann wrote:\n> Hi\nand then I said", ""]) expect(splitQuote(x)).toEqual({ own: x, quoted: "" });
  });
  it("is told apart in HTML too, whatever is nested in it", () => {
    const quoted = "<p>On 3 Dec 2026, A &amp; B wrote:<br>Subject: Plan</p><blockquote><p>Hi</p><p>On 1 Dec, Bob wrote:</p><blockquote><p>Hey</p></blockquote></blockquote>";
    expect(splitQuoteHtml(`<p>Yes</p>${quoted}`)).toEqual({ own: "<p>Yes</p>", quoted });
    for (const x of ["<p>Yes</p>", "<p>As I said:</p><blockquote><p>no</p></blockquote>", `${quoted}<p>after</p>`, "<blockquote><p>x</p></blockquote>", ""]) expect(splitQuoteHtml(x)).toEqual({ own: x, quoted: "" });
  });
  it("takes no time on one made to be slow", () => {
    const began = Date.now();
    splitQuote("On ".repeat(60_000)); splitQuote(`On ${"x\n".repeat(60_000)}`); splitQuoteHtml("<blockquote>".repeat(20_000) + "</blockquote>"); splitQuoteHtml(`<p>${"On a wrote:".repeat(20_000)}</p><blockquote>x</blockquote>`);
    expect(Date.now() - began).toBeLessThan(1000);
  });
});
