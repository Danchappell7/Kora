// @vitest-environment node
import { describe, it, expect } from "vitest";
import {
  parseAddressesStrict, buildMime, checkOutgoing, cleanLine, decodeEntities, decodeWords, extractBodies, fromBase64Url, gmailQuery, isAttachmentId, isGmailId,
  labelChange, parseAddresses, replySubject, summariseThread, toBase64Url, toMessage,
} from "./mailGmail";

const b64u = (s: string) => toBase64Url(s);

describe("gmailQuery", () => {
  it("maps views to Gmail searches", () => {
    // Important is the Primary tab, read by label (category:primary finds nothing in some mailboxes)
    expect(gmailQuery("important", "")).toEqual({ q: "", includeSpamTrash: false, labelIds: ["INBOX", "CATEGORY_PERSONAL"] });
    expect(gmailQuery("important", "deck")).toEqual({ q: "deck", includeSpamTrash: false, labelIds: ["INBOX", "CATEGORY_PERSONAL"] });
    expect(gmailQuery("bin", "")).toEqual({ q: "in:trash", includeSpamTrash: true, labelIds: [] });
    expect(gmailQuery("spam", "x").includeSpamTrash).toBe(true);
    expect(gmailQuery("nonsense", "").q).toBe("in:inbox");
  });
  it("searches all mail from All, and inside any other view", () => {
    expect(gmailQuery("all", "invoice").q).toBe("invoice");
    expect(gmailQuery("sent", "invoice").q).toBe("in:sent invoice");
  });
  it("custom splits use their own search, one line, capped", () => {
    expect(gmailQuery("q:from:(@peers.vc)", "deck").q).toBe("from:(@peers.vc) deck");
    expect(gmailQuery("q:a\r\nb", "").q).toBe("a b");
    expect(gmailQuery("q:" + "x".repeat(900), "").q.length).toBe(500);
  });
});

describe("ids", () => {
  it("accepts Gmail-shaped ids only", () => {
    expect(isGmailId("18c2f0a9b3d4e5f6")).toBe(true);
    expect(isGmailId("../../x")).toBe(false);
    expect(isAttachmentId("ANGjdJ_abc-123XYZ")).toBe(true);
    expect(isAttachmentId("a/b")).toBe(false);
  });
});

describe("addresses and headers", () => {
  it("parses names, quoted commas and bare addresses", () => {
    expect(parseAddresses('Ann Lee <Ann@X.com>, "Smith, Bo" <b@y.co.uk>, c@z.io, not-an-address')).toEqual([
      { name: "Ann Lee", email: "ann@x.com" }, { name: "Smith, Bo", email: "b@y.co.uk" }, { name: "", email: "c@z.io" },
    ]);
  });
  it("refuses a list with anything that isn't an address, so nobody is quietly dropped", () => {
    expect(parseAddressesStrict("ann@x.com, bob")).toBeNull();
    expect(parseAddressesStrict("ann@x.com; Bo <bo@y.com>,")).toEqual([{ name: "", email: "ann@x.com" }, { name: "Bo", email: "bo@y.com" }]);
    expect(parseAddressesStrict("")).toEqual([]);
  });
  it("decodes encoded words (B and Q)", () => {
    expect(decodeWords("=?UTF-8?B?Q2Fmw6k=?=")).toBe("Café");
    expect(decodeWords("=?ISO-8859-1?Q?Caf=E9_ok?=")).toBe("Café ok");
    expect(decodeWords("=?UTF-8?Q?a?= =?UTF-8?Q?b?=")).toBe("ab");
  });
  it("never leaves half an emoji, where a long line is cut or in one that came like that", () => {
    const face = "\u{1F600}", half = face[0];
    expect([cleanLine(`a${face}${face}`, 4), cleanLine(`a${face}${face}`, 5), cleanLine(`a ${half} b${face}`), cleanLine(half)]).toEqual([`a${face}`, `a${face}${face}`, `a  b${face}`, ""]);
    const m = toMessage({ id: "18f0000000000001", payload: { headers: [{ name: "Subject", value: "a" + face.repeat(400) }, { name: "From", value: `"b${face.repeat(300)}" <x@y.co>` }] } });
    expect([m.subject.length, m.from?.name.length]).toEqual([499, 199]);
    for (const said of [m.subject, m.from!.name]) expect(encodeURIComponent(said)).toContain("%F0%9F%98%80");      // (throws on half a character)
  });
  it("unescapes snippets", () => {
    expect(decodeEntities("Tom &amp; Jo &lt;3 &#39;hi&#39; &#x263A;")).toBe("Tom & Jo <3 'hi' ☺");
  });
});

describe("extractBodies", () => {
  it("finds html, text and attachments in a nested message", () => {
    const payload = {
      mimeType: "multipart/mixed",
      parts: [
        { mimeType: "multipart/alternative", parts: [
          { mimeType: "text/plain", headers: [{ name: "Content-Type", value: "text/plain; charset=UTF-8" }], body: { data: b64u("Hello ☺") } },
          { mimeType: "text/html", body: { data: b64u("<p>Hello ☺</p>") } },
        ] },
        { mimeType: "application/pdf", filename: "deck.pdf", body: { attachmentId: "ANGjdJ_abc123", size: 1234 } },
      ],
    };
    const r = extractBodies(payload);
    expect(r.text).toBe("Hello ☺");
    expect(r.html).toBe("<p>Hello ☺</p>");
    expect(r.attachments).toEqual([{ id: "ANGjdJ_abc123", filename: "deck.pdf", mimeType: "application/pdf", size: 1234 }]);
  });
  it("decodes a latin-1 part", () => {
    const data = toBase64UrlBytes(new Uint8Array([0x43, 0x61, 0x66, 0xe9]));
    const r = extractBodies({ mimeType: "text/plain", headers: [{ name: "Content-Type", value: 'text/plain; charset="iso-8859-1"' }], body: { data } });
    expect(r.text).toBe("Café");
  });
});

function toBase64UrlBytes(b: Uint8Array) {
  return btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

describe("summariseThread", () => {
  const msg = (id: string, from: string, date: number, labels: string[], subject = "Deck", ct = "text/plain") => ({
    id, internalDate: String(date), labelIds: labels, snippet: `snip ${id} &amp; more`,
    payload: { headers: [{ name: "From", value: from }, { name: "Subject", value: subject }, { name: "Content-Type", value: ct }] },
  });
  it("summarises newest-last and leaves the account owner out of names", () => {
    const s = summariseThread({ id: "abc123", messages: [
      msg("m2", "Me <me@x.com>", 2000, ["SENT"]),
      msg("m1", "Ann <ann@y.com>", 1000, ["INBOX", "UNREAD"], "Deck v2", "multipart/mixed; boundary=x"),
    ] }, "ME@x.com");
    expect(s).toMatchObject({ id: "abc123", subject: "Deck v2", snippet: "snip m2 & more", date: 2000, count: 2, unread: true, starred: false, attachment: true, inInbox: true });
    expect(s.participants).toEqual([{ name: "Ann", email: "ann@y.com" }]);
  });
  it("keeps me when I'm the only one", () => {
    expect(summariseThread({ id: "abc123", messages: [msg("m1", "me@x.com", 1, ["SENT"])] }, "me@x.com").participants).toEqual([{ name: "", email: "me@x.com" }]);
  });
});

describe("toMessage", () => {
  it("reads headers and bodies", () => {
    const m = toMessage({ id: "m1", internalDate: "5", labelIds: ["UNREAD"], snippet: "hi", payload: {
      mimeType: "text/plain", headers: [{ name: "From", value: "Ann <ann@y.com>" }, { name: "To", value: "me@x.com" }, { name: "Subject", value: "Hi" }, { name: "Message-ID", value: "<a@b>" }],
      body: { data: b64u("Body") },
    } });
    expect(m).toMatchObject({ id: "m1", from: { name: "Ann", email: "ann@y.com" }, to: [{ name: "", email: "me@x.com" }], subject: "Hi", text: "Body", unread: true, messageId: "<a@b>" });
  });
});

describe("outgoing", () => {
  const base = { from: { name: "Dan", email: "dan@x.com" }, to: [{ name: "Ann", email: "ann@y.com" }], cc: [], bcc: [], subject: "Hi", text: "Line 1\nLine 2" };
  it("checks recipients and size", () => {
    expect(checkOutgoing(base)).toBe("");
    expect(checkOutgoing({ ...base, to: [] })).toBe("Add who it's to.");
    expect(checkOutgoing({ ...base, to: Array.from({ length: 51 }, (_, i) => ({ name: "", email: `p${i}@y.com` })) })).toMatch(/50/);
  });
  it("builds a one-line-header UTF-8 message that decodes back", () => {
    const raw = buildMime({ ...base, subject: "Café\r\nBcc: evil@x.com", inReplyTo: "<m1@y.com>", references: "<m0@y.com> junk <m1@y.com>" }, new Date(0));
    const [head, body] = raw.split("\r\n\r\n");
    expect(head).toContain('From: "Dan" <dan@x.com>');
    expect(head).toContain("To: \"Ann\" <ann@y.com>");
    expect(head).not.toMatch(/^Bcc:/m);
    expect(head).toMatch(/^Subject: =\?UTF-8\?B\?/m);
    expect(head).toContain("In-Reply-To: <m1@y.com>");
    expect(head).toContain("References: <m0@y.com> <m1@y.com>");
    const decoded = new TextDecoder().decode(Uint8Array.from(atob(body.replace(/\r\n/g, "")), (c) => c.charCodeAt(0)));
    expect(decoded).toBe("Line 1\r\nLine 2");
    expect(new TextDecoder().decode(fromBase64Url(toBase64Url(raw)))).toBe(raw);
  });
  it("replies once", () => {
    expect(replySubject("Deck")).toBe("Re: Deck");
    expect(replySubject("RE: Deck")).toBe("RE: Deck");
  });
  it("maps actions to label changes", () => {
    expect(labelChange("archive")).toEqual({ add: [], remove: ["INBOX"] });
    expect(labelChange("spam")).toEqual({ add: ["SPAM"], remove: ["INBOX"] });
    expect(labelChange("trash")).toBe("trash");
  });
});
