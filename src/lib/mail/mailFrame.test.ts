import { describe, it, expect } from "vitest";
import { dayGroup, emailSrcDoc, foldsQuotes, hasQuotedHtml, hasRemoteContent, listTime, otherPerson, replyTargets, stripActive, textToHtml } from "./mailFrame";
import { toAccount, toMessage, toThreadRow } from "./mailApi";

describe("showing an email", () => {
  it("leads with a CSP that blocks scripts and, until asked, remote images", () => {
    const doc = emailSrcDoc({ html: "<p>Hi</p>", text: "" }, { images: false, dark: false });
    expect(doc.indexOf("Content-Security-Policy")).toBeLessThan(doc.indexOf("<p>Hi</p>"));
    expect(doc).toContain("default-src 'none'");
    expect(doc).toMatch(/img-src data: cid:;/);
    expect(emailSrcDoc({ html: "<p>Hi</p>", text: "" }, { images: true, dark: false })).toMatch(/img-src data: cid: https: http:;/);
    expect(doc).toContain('<meta name="referrer" content="no-referrer">');
  });
  it("plain text in dark mode is light on dark: the frame says it's dark, or the browser paints it white", () => {
    expect(emailSrcDoc({ html: "", text: "Hi" }, { images: false, dark: true })).toMatch(/html\{color-scheme:dark\}body\{[^}]*background:transparent;color:#e8e8ea/);
    for (const doc of [emailSrcDoc({ html: "", text: "Hi" }, { images: false, dark: false }), emailSrcDoc({ html: "<p>Hi</p>", text: "" }, { images: false, dark: true })]) {
      expect(doc).not.toContain("color-scheme");
      expect(doc).toMatch(/background:#ffffff;color:#1c1c1e/);
    }
  });
  it("strips scripts, frames, forms, bases and refreshes", () => {
    const out = stripActive('<script>alert(1)</script><p>ok</p><iframe src="x"></iframe><form action="x"><input></form><base href="https://evil"><meta http-equiv="refresh" content="0;url=https://evil"><SCRIPT src=x>');
    expect(out).toBe("<p>ok</p>");
  });
  it("no link may load a page into the reading pane", () => {
    expect(stripActive(`<a href="https://x.com" target="_self">a</a><a target='_top' href="y">b</a><area target=_parent href="z">`))
      .toBe(`<a href="https://x.com">a</a><a href="y">b</a><area href="z">`);
  });
  it("escapes plain text and links its URLs", () => {
    expect(textToHtml('a <b> & "c" https://x.com/a?b=1.')).toContain('a &lt;b&gt; &amp; &quot;c&quot; <a href="https://x.com/a?b=1">https://x.com/a?b=1</a>.');
  });
  it("knows when an email loads things from the internet", () => {
    expect(hasRemoteContent('<img src="https://t.co/p.gif">')).toBe(true);
    expect(hasRemoteContent('<div style="background:url(//t.co/p.gif)">')).toBe(true);
    expect(hasRemoteContent('<img src="data:image/png;base64,AA">')).toBe(false);
    for (const x of ["<img alt=a\nsrc = ' http://t.co/p.gif'>", "<img src=//t.co/p.gif>", `<table background=" https://t.co/p.gif">`, `<b style="background:url( ' https://t.co/p.gif')">`]) expect(hasRemoteContent(x), x).toBe(true);
    for (const x of ['<img alt="a"> src="https://t.co"', "<img data-src=https://t.co/p.gif>", '<a href="https://t.co">x</a>', "<b background=blue>"]) expect(hasRemoteContent(x), x).toBe(false);
  });
  it("takes out only what's whole, up to its own first end, and leaves half a tag alone", () => {
    expect(stripActive("a<script>b</style>c</SCRIPT\n>d</script>e<form>f<iframe>g</form>h<template>i")).toBe("ad</script>eh<template>i");
    expect(stripActive("<a-b target=x>a</a-b><abbr target=x>b</abbr><meta name=x><metahttp-equiv><formula><a title=x> target=y</a>")).toBe("<a-b>a</a-b><abbr target=x>b</abbr><meta name=x><metahttp-equiv><formula><a title=x> target=y</a>");
    expect(stripActive(`<a  \n target = "a>b" href=x>a</a><a href=x target='_top>b</a><script src=x`)).toBe("<a href=x>a</a><a href=x>b</a><script src=x");
  });
  it("whatever a stranger repeats in one, it's shown in a moment", () => {
    const N = 400_000, on = (s: string) => s.repeat(N / s.length);
    for (const x of [`<a${on(" ")}>x</a>`, on("<a "), on("<a target="), `<a ${on(" target ")}>`, `<a target=${on(" ")}>`, on(`<a title="' `), on("<a>"), on("<script"), on("<script>"), `<script>${on("</script ")}`, on("<form "), on("<meta "), on("<meta http-equiv "), `<meta ${on("http-equiv ")}`,
      on("<img "), `<img ${on(" src")}`, `<img src=${on(" ")}>`, `<b style="url(${on(" ")}">`, on("url( "), `<b background=${on(" ")}>`, on("<blockquote "), `<blockquote ${on("type ")}`, on(`class="`), on("-"), on("--- "), on("https://"), `https://${on(".")}`]) {
      const from = performance.now(); emailSrcDoc({ html: x, text: "" }, { images: false, dark: false }); textToHtml(x); hasRemoteContent(x); hasQuotedHtml(x); foldsQuotes({ html: `<p class="gmail_quote">${x}`, text: "" }, 1); foldsQuotes({ html: "", text: x }, 1);
      expect(performance.now() - from, x.slice(0, 40)).toBeLessThan(5_000);
    }
  }, 60_000);
});

describe("replying", () => {
  const ann = { name: "Ann", email: "ann@y.com" }, bo = { name: "Bo", email: "bo@z.com" }, me = { name: "Me", email: "me@x.com" };
  it("reply goes to the sender; reply all adds everyone else but me", () => {
    expect(replyTargets({ from: ann, to: [me, bo], cc: [] }, "ME@x.com", false)).toEqual({ to: "ann@y.com", cc: "" });
    expect(replyTargets({ from: ann, to: [me, bo], cc: [{ name: "", email: "cy@q.com" }] }, "me@x.com", true)).toEqual({ to: "ann@y.com", cc: "bo@z.com, cy@q.com" });
  });
  it("on my own message, replies go to whom I wrote to", () => {
    expect(replyTargets({ from: me, to: [ann], cc: [] }, "me@x.com", false)).toEqual({ to: "ann@y.com", cc: "" });
  });
  it("knows who a thread is with: whoever wrote last that isn't me, else whom I wrote to", () => {
    expect(otherPerson([{ from: ann, to: [me] }, { from: bo, to: [me] }, { from: me, to: [bo] }], ["ME@x.com"])).toEqual(bo);
    expect(otherPerson([{ from: me, to: [ann, bo] }], ["me@x.com"])).toEqual(ann);
    expect(otherPerson([{ from: me, to: [{ name: "Me too", email: "me@other.com" }] }], ["me@x.com", "me@other.com"])).toBeNull();
  });
  it("an address nobody reads is nobody", () => {
    for (const email of ["no-reply@x.com", "noreply@x.com", "do-not-reply@x.com", "donotreply+1@x.com", "NoReply-uk@x.com", "mailer-daemon@x.com", "bounces+a=b@x.com", "nobody"]) expect(otherPerson([{ from: { name: "Robot", email }, to: [me] }], ["me@x.com"]), email).toBeNull();
    for (const email of ["norman@x.com", "reply@x.com", "donna@x.com", "bouncey@x.com"]) expect(otherPerson([{ from: { name: "Person", email }, to: [me] }], ["me@x.com"])?.email, email).toBe(email);
  });
});

describe("dates", () => {
  const now = new Date(2026, 11, 1, 18, 0).getTime();
  it("groups and labels by day", () => {
    expect(dayGroup(new Date(2026, 11, 1, 9).getTime(), now)).toBe("Today");
    expect(dayGroup(new Date(2026, 10, 30, 9).getTime(), now)).toBe("Yesterday");
    expect(dayGroup(new Date(2026, 10, 27).getTime(), now)).toBe("This week");
    expect(dayGroup(new Date(2026, 9, 1).getTime(), now)).toBe("Earlier");
    expect(listTime(new Date(2026, 11, 1, 16, 37).getTime(), now)).toBe("16:37");
    expect(listTime(new Date(2026, 10, 30, 9).getTime(), now)).toBe("Yesterday");
  });
});

describe("what comes back from the server is reshaped", () => {
  it("drops malformed rows and keeps only strings, numbers and flags", () => {
    expect(toAccount({ id: "a", provider: "google", accountEmail: "x@y.com", access_token: "secret" })).toEqual({ id: "a", provider: "google", accountEmail: "x@y.com" });
    expect(toAccount({ id: "a", provider: "yahoo", accountEmail: "x@y.com" })).toBeNull();
    expect(toThreadRow({ subject: "no id" })).toBeNull();
    expect(toThreadRow({ id: "t1", subject: 5, unread: "yes", participants: [{ email: "a@b.c", name: 1 }, { name: "no address" }] }))
      .toMatchObject({ id: "t1", subject: "", unread: false, participants: [{ email: "a@b.c", name: "" }], count: 1 });
    expect(toMessage({ id: "m1", html: "<p>x</p>", attachments: [{ id: "att1", filename: "" }, { nope: 1 }] }))
      .toMatchObject({ id: "m1", html: "<p>x</p>", attachments: [{ id: "att1", filename: "attachment", mimeType: "", size: 0 }] });
  });
});

describe("is Mail installed?", () => {
  it("asks once with a plain GET; the platform's 404 means not yet, anything else lets the real call answer", async () => {
    const { mailInstalled, resetMailInstalled } = await import("./mailApi");
    const real = globalThis.fetch;
    try {
      const calls: [string, RequestInit | undefined][] = [];
      const reply = (status: number, body: unknown) => (async (u: string, init?: RequestInit) => { calls.push([u, init]); return new Response(JSON.stringify(body), { status }); }) as typeof fetch;
      resetMailInstalled(); globalThis.fetch = reply(404, { code: "NOT_FOUND", message: "Requested function was not found" });
      expect(await mailInstalled()).toBe(false);
      expect(await mailInstalled()).toBe(false);
      expect(calls).toHaveLength(1);
      expect(calls[0][0]).toMatch(/\/functions\/v1\/mail\?action=ping$/);
      expect(calls[0][1]).toBeUndefined(); // no headers: no preflight
      resetMailInstalled(); globalThis.fetch = reply(200, { ok: true });
      expect(await mailInstalled()).toBe(true);
      resetMailInstalled(); globalThis.fetch = (async () => { throw new TypeError("offline"); }) as typeof fetch;
      expect(await mailInstalled()).toBe(true);
    } finally { globalThis.fetch = real; resetMailInstalled(); }
  });
});

describe("quoted history", () => {
  it("folds a reply's quoted part inside a thread, never the first message or a forward", async () => {
    const { foldsQuotes, splitQuotedText, hasQuotedHtml } = await import("./mailFrame");
    const reply = { html: '<div>Sounds good.</div><div class="gmail_quote"><div>On Mon, Ann wrote:</div><blockquote>old</blockquote></div>', text: "" };
    expect(hasQuotedHtml(reply.html)).toBe(true);
    expect(foldsQuotes(reply, 1)).toBe(true);
    expect(foldsQuotes(reply, 0)).toBe(false);
    const fwd = { html: '<div class="gmail_quote">---------- Forwarded message ---------<br>From: Bo</div>', text: "" };
    expect(foldsQuotes(fwd, 2)).toBe(false);
    expect(foldsQuotes({ html: "<p>no quote</p>", text: "" }, 3)).toBe(false);
    expect(splitQuotedText("Yes, Friday.\n\nOn Mon, 1 Dec 2026 at 15:53, Nicola\n<nic@x.co> wrote:\n> old")).toEqual({ fresh: "Yes, Friday.", quoted: true });
    expect(splitQuotedText("Thanks!\n> earlier")).toEqual({ fresh: "Thanks!", quoted: true });
    expect(splitQuotedText("> all quote\n> more").quoted).toBe(false);
    expect(splitQuotedText("Just text").quoted).toBe(false);
  });
  it("hides the quote block in the frame only when asked", async () => {
    const { emailSrcDoc } = await import("./mailFrame");
    const html = '<p>New</p><div class="gmail_quote">old</div>';
    expect(emailSrcDoc({ html, text: "" }, { images: false, dark: false, hideQuotes: true })).toMatch(/\.gmail_quote,[^{]*\{display:none!important\}/);
    expect(emailSrcDoc({ html, text: "" }, { images: false, dark: false })).not.toMatch(/display:none!important/);
    expect(emailSrcDoc({ html: "", text: "Hi\n> old" }, { images: false, dark: false, hideQuotes: true })).not.toContain("old");
  });
});
