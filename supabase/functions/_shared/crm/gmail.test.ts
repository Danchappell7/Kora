// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { crmMime, freshToken, gmailClient, paced, ProviderError, toMeta, type AccountPorts, type GmailClient, type OAuthAccount } from "./gmail.ts";

const NOW = new Date("2026-12-28T09:00:00Z");
const headers = (h: Record<string, string>) => ({ id: "18f0000000000001", threadId: "18f0000000000001", internalDate: "1798448400000", labelIds: ["INBOX"], payload: { headers: Object.entries(h).map(([name, value]) => ({ name, value })) } });
function account(answer: (url: string, init: RequestInit, body: string) => Response, acc: Partial<OAuthAccount> = {}) {
  const saved: unknown[] = [], urls: string[] = [];
  const a: OAuthAccount = { id: "a", accessToken: "old", refreshToken: "refresh-secret", expiresAt: "2027-01-01T00:00:00Z", ...acc };
  const p: AccountPorts = { now: () => NOW, app: { tokenUrl: "https://oauth2.test/token", clientId: "id", clientSecret: "s" }, save: async (_id, t) => { saved.push(t); }, fetch: (async (u: string, i: RequestInit) => { urls.push(String(u)); return answer(String(u), i ?? {}, await new Response(i?.body).text()); }) as typeof fetch };
  return { a, p, saved, urls };
}
const reason = async (p: Promise<unknown>) => { try { await p; } catch (e) { return e instanceof ProviderError ? e.reason : "?"; } return "fine"; };

describe("reading a message's headers", () => {
  it("knows newsletters, automatic replies and bounces from people", () => {
    expect(toMeta(headers({ From: "=?UTF-8?B?Wm/DqQ==?= <zoe@acme.com>", To: "a@b.com, \"Hill, Sam\" <sam@b.com>", Subject: "Hi", "Message-ID": "<AbC@acme.com>" }))).toMatchObject({ from: { name: "Zoé", email: "zoe@acme.com" }, to: [{ email: "a@b.com" }, { name: "Hill, Sam", email: "sam@b.com" }], messageId: "AbC@acme.com", bulk: false, autoReply: false, bounceOf: null });
    expect(toMeta(headers({ From: "n@shop.com", "List-Unsubscribe": "<https://x>" })).bulk).toBe(true);
    expect(toMeta(headers({ From: "z@acme.com", Subject: "Automatic reply: Hi", "Auto-Submitted": "auto-replied" })).autoReply).toBe(true);
    expect(toMeta(headers({ From: "Mail Delivery Subsystem <mailer-daemon@googlemail.com>", Subject: "Delivery Status Notification (Failure)", "X-Failed-Recipients": "gone@acme.com" })).bounceOf).toEqual(["gone@acme.com"]);
    expect(toMeta(headers({ From: "mailer-daemon@googlemail.com", Subject: "Delivery Status Notification (Delay)", "X-Failed-Recipients": "slow@acme.com" })).bounceOf).toBeNull();
  });
  it("asks Gmail for headers only when it syncs", async () => {
    const { a, p, urls } = account(() => Response.json(headers({ From: "z@acme.com" })));
    await gmailClient(a, p).meta("18f0000000000001");
    expect(urls[0]).toContain("format=metadata");
    expect(urls[0]).not.toContain("format=full");
  });
});
describe("an email with formatting and files", () => {
  const mail = { from: { name: "Ann", email: "ann@studio.test" }, to: [{ name: "", email: "jane@acme.com" }], cc: [], bcc: [], subject: "Hello", text: "Hi Jane\n\nPrices" };
  /** a MIME part → its headers and its parts or its bytes */
  const open = (raw: string): { type: string; head: string; parts: ReturnType<typeof open>[]; body: string } => {
    const cut = raw.indexOf("\r\n\r\n"), head = raw.slice(0, cut).replace(/\r\n[ \t]+/g, " "), rest = raw.slice(cut + 4), type = /content-type: ([\w/-]+)/i.exec(head)![1], edge = /boundary="([^"]+)"/.exec(head)?.[1];
    if (!edge) return { type, head, parts: [], body: Buffer.from(rest, "base64").toString() };
    expect(rest.trimEnd().endsWith(`--${edge}--`)).toBe(true);
    return { type, head, body: "", parts: rest.split(`--${edge}`).slice(1, -1).map((p) => open(p.replace(/^\r\n/, "").replace(/\r\n$/, ""))) };
  };
  const files = [{ name: "Prix d'été; \"2027\".pdf", mime: "application/pdf", bytes: new TextEncoder().encode("%PDF".repeat(50)) }];
  it("puts the words, the formatting and the files where mail apps look for them", () => {
    const both = open(crmMime(mail, { sentId: "id-1", html: "<p>Hi <b>Jane</b></p>", files }, NOW));
    expect([both.type, both.parts.map((p) => p.type), both.parts[0].parts.map((p) => p.type)]).toEqual(["multipart/mixed", ["multipart/alternative", "application/pdf"], ["text/plain", "text/html"]]);
    expect(both.head).toContain("X-Kanbo-Id: id-1");
    expect(both.parts[0].parts.map((p) => p.body)).toEqual(["Hi Jane\r\n\r\nPrices", "<!DOCTYPE html><html><body><p>Hi <b>Jane</b></p></body></html>"]);
    expect(both.parts[1].body).toBe("%PDF".repeat(50));
    expect(both.parts[1].head).toContain("filename*=UTF-8''Prix%20d%27%C3%A9t%C3%A9%3B%20%222027%22.pdf");
    expect(open(crmMime(mail, { sentId: "x", html: "<p>x</p>" }, NOW)).type).toBe("multipart/alternative");
    expect(open(crmMime(mail, { sentId: "x", files }, NOW)).parts.map((p) => p.type)).toEqual(["text/plain", "application/pdf"]);
    expect(open(crmMime(mail, { sentId: "x" }, NOW)).type).toBe("text/plain");
  });
  it("lets nothing in a file's name or kind add a header", () => {
    const raw = crmMime(mail, { sentId: "x", files: [{ name: "a\r\nBcc: x@y.z\"", mime: "text/plain\r\nX-Bad: 1", bytes: new Uint8Array([1]) }] }, NOW);
    expect(raw).not.toMatch(/^(Bcc|X-Bad)/m);
    expect(raw).toContain("Content-Type: application/octet-stream");
  });
  it("sends a big one through Google's upload address, whole", async () => {
    const seen: { url: string; type: string; body: string }[] = [];
    const { a, p } = account((url, init, body) => { seen.push({ url, type: String((init.headers as Record<string, string>)["Content-Type"]), body }); return Response.json({ id: "18f0000000000009", threadId: "18f0000000000001" }); });
    const raw = crmMime(mail, { sentId: "x", files: [{ name: "a.bin", mime: "application/zip", bytes: new Uint8Array(3_000_000).fill(7) }] }, NOW);
    expect(await gmailClient(a, p).send(raw, "18f0000000000001")).toEqual({ id: "18f0000000000009", threadId: "18f0000000000001" });
    expect(seen[0].url).toBe("https://gmail.googleapis.com/upload/gmail/v1/users/me/messages/send?uploadType=multipart");
    expect(seen[0].type).toMatch(/^multipart\/related; boundary=/);
    expect(seen[0].body.includes(raw) && seen[0].body.includes('{"threadId":"18f0000000000001"}')).toBe(true);
    await gmailClient(a, p).send("small", null);
    expect([seen[1].url, seen[1].body]).toEqual(["https://gmail.googleapis.com/gmail/v1/users/me/messages/send", '{"raw":"c21hbGw"}']);
  });
  it("goes once, small or big, when the line dies before Google answers", async () => {
    for (const files of [0, 3_000_000]) {
      const gone: string[] = [], { a, p } = account((_u, _i, body) => { gone.push(body); throw new TypeError("connection closed"); }), once = p.fetch;
      // newer versions of Deno: what can be read again is asked again, without a word
      p.fetch = (async (u: string, i: RequestInit) => { try { return await once(u, i); } catch (e) { if (typeof i.body !== "string") throw e; return await once(u, i); } }) as typeof fetch;
      expect(await reason(gmailClient(a, p).send("x".repeat(files) + "Hi", null))).toBe("unavailable");
      expect(gone).toHaveLength(1);
    }
    // Kanbo Mail's own, which can't be started here
    expect(readFileSync("supabase/functions/mail/index.ts", "utf8")).toContain("body: init.body ? new Blob([JSON.stringify(init.body)]) : undefined");
  });
  it("offers only the addresses Google has checked", async () => {
    const { a, p } = account(() => Response.json({ sendAs: [{ sendAsEmail: "Hello@studio.test", displayName: "Studio", verificationStatus: "accepted" }, { sendAsEmail: "new@other.test", verificationStatus: "pending" }, { sendAsEmail: "ann@studio.test", isPrimary: true }] }));
    expect(await gmailClient(a, p).sendAs()).toEqual([{ address: "ann@studio.test", name: "" }, { address: "hello@studio.test", name: "Studio" }]);
  });
});
describe("staying connected", () => {
  it("renews a token that's about to run out, and keeps the new one", async () => {
    const { a, p, saved } = account((u) => u.includes("oauth2") ? Response.json({ access_token: "new", expires_in: 3600 }) : Response.json({}), { expiresAt: "2026-12-28T09:00:30Z" });
    expect(await freshToken(a, p)).toBe("new");
    expect(saved).toEqual([{ accessToken: "new", refreshToken: "refresh-secret", expiresAt: "2026-12-28T10:00:00.000Z" }]);
  });
  it("tells a lost connection from a busy Google, without repeating a secret", async () => {
    const said = (status: number, body = "") => { const { a, p } = account(() => new Response(body, { status })); return reason(gmailClient(a, p).profile()); };
    expect(await Promise.all([said(401), said(403, "insufficientPermissions"), said(403, "userRateLimitExceeded"), said(429), said(500)])).toEqual(["reconnect", "reconnect", "unavailable", "unavailable", "unavailable"]);
    const { a, p } = account(() => new Response('{"refresh_token":"refresh-secret"}', { status: 400 }), { expiresAt: null });
    const e = await freshToken(a, p).then(() => null, (x: Error) => x);
    expect([e?.message, JSON.stringify(e)]).toEqual(["token 400", expect.not.stringContaining("refresh-secret")]);
  });
  it("gets a new token when one stops working before its time, and asks the same thing again: once", async () => {
    const asked: string[] = [];
    const works = (token: string, acc = {}) => account((u, init, body) => {
      if (u.includes("oauth2")) return Response.json({ access_token: "new", expires_in: 3600 });
      const auth = (init.headers as Record<string, string>).Authorization;
      asked.push(`${auth} ${body}`);
      return auth === `Bearer ${token}` ? Response.json({ id: "18f0000000000009", threadId: "18f0000000000001" }) : new Response("", { status: 401 });
    }, acc);
    const { a, p, saved } = works("new");
    expect(await gmailClient(a, p).send("small", null)).toEqual({ id: "18f0000000000009", threadId: "18f0000000000001" });
    expect([asked.splice(0), saved.length]).toEqual([['Bearer old {"raw":"c21hbGw"}', 'Bearer new {"raw":"c21hbGw"}'], 1]);
    Object.assign(a, { accessToken: "old" });                                              // one that was asked at the same time, and answered later
    const late = gmailClient(a, p).send("small", null); a.accessToken = "new";
    expect([await reason(late), asked.splice(0).length, saved.length]).toEqual(["fine", 2, 1]);
    for (const [acc, times] of [[{}, 2], [{ refreshToken: null }, 1]] as const) {           // refused with that one too, or there's no getting one
      const no = works("neither", acc);
      expect([await reason(gmailClient(no.a, no.p).send("small", null)), asked.splice(0).length]).toEqual(["reconnect", times]);
    }
  });
  it("asks what's new a hundred at a time: as much as it reads before it saves how far it has got", async () => {
    const { a, p, urls } = account(() => Response.json({ historyId: "9", history: [{ id: "7", messagesAdded: [{ message: { id: "18f0000000000001" } }] }] }));
    expect(await gmailClient(a, p).history("1", null)).toEqual({ ids: ["18f0000000000001"], next: null, historyId: "9", last: "7" });
    expect(new URL(urls[0]).searchParams.get("maxResults")).toBe("100");
  });
  it("says so when Gmail has forgotten that far back, rather than failing", async () => {
    const { a, p } = account(() => new Response("", { status: 404 }));
    expect(await gmailClient(a, p).history("1", null)).toBeNull();
    expect(await gmailClient(a, p).meta("18f0000000000001")).toBeNull();
    expect(await gmailClient(a, p).thread("../../profile")).toBeNull();
  });
});
describe("reading a lot", () => {
  it("keeps to a steady pace after the first few, waits when told to, and gives up in the end", async () => {
    let now = NOW.getTime(), refuse = 0, calls = 0;
    const slept: number[] = [];
    const fake = { meta: async () => { calls++; if (refuse > 0) { refuse--; throw new ProviderError("unavailable", "429", 429); } return null; } } as unknown as GmailClient;
    const run = (ms: number) => paced(fake, { now: () => new Date(now), sleep: async (n) => { slept.push(n); now += n; } }, new Date(now + ms));
    const c = run(600_000), at: number[] = [];
    for (let i = 0; i < 400; i++) { await c.meta("x"); at.push(now); }
    expect(slept.reduce((a, b) => a + b, 0)).toBe(379 * 250);
    // 20 units each, of the 6,000 a person has a minute: whichever minute it is, there's enough left to open a few emails at 120
    expect(Math.max(...at.map((from) => at.filter((x) => x >= from && x < from + 60_000).length)) * 20).toBeLessThan(6000 - 5 * 120);
    slept.length = 0; refuse = 2; await run(60_000).meta("x");
    expect(slept).toEqual([3000, 10_000]);
    refuse = 100; calls = 0;
    expect([await reason(run(60_000).meta("x")), calls]).toEqual(["unavailable", 4]);
    calls = 0; expect([await reason(run(1000).meta("x")), calls]).toEqual(["unavailable", 1]);      // no time left to wait in
  });
});
describe("writing", () => {
  const mail = { from: { name: "Ann", email: "ann@studio.test" }, to: [{ name: "", email: "jane@acme.com" }], cc: [], bcc: [], subject: "Hi", text: "Hello" };
  it("adds its own id, and one-click unsubscribe when there's a link", () => {
    const head = (raw: string) => raw.split("\r\n\r\n")[0];
    const plain = head(crmMime(mail, { sentId: "id-1" }, NOW)), auto = head(crmMime(mail, { sentId: "id-1\r\nBcc: x@y.z", unsubscribeUrl: "https://k.test/u?t=1" }, NOW));
    expect(plain).toContain("X-Kanbo-Id: id-1");
    expect(plain).not.toContain("List-Unsubscribe");
    expect(auto).toContain("List-Unsubscribe: <https://k.test/u?t=1>\r\nList-Unsubscribe-Post: List-Unsubscribe=One-Click");
    expect(auto).not.toMatch(/^Bcc:/m);
    expect(head(crmMime(mail, { sentId: "x", unsubscribeUrl: "https://k.test/>\r\nX: 1" }, NOW))).not.toContain("List-Unsubscribe");
  });
  it("sends a file whose name was cut in the middle of an emoji", () => {
    const raw = crmMime(mail, { sentId: "x", files: [{ name: `${"a".repeat(149)}\u{1f600}.pdf`, mime: "application/pdf", bytes: new Uint8Array([1]) }] }, NOW);
    expect(raw).toContain(`filename="${"a".repeat(149)}"`);
  });
});
