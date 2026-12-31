// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { composeOutbound, fromHeader, threadHeaders } from "./emailOut.ts";
import { resendApi } from "./resendApi.ts";
import { noticeRequestBody, replyAddressFor, resetReplyLookup, REPLY_NOTE, withReplyNote } from "./emailReply.ts";
import { composeGroup, sendComposed, type QueueRow } from "./notifyQueue.ts";
import { sendEmail } from "./email.ts";

const U = "11111111-1111-4111-8111-111111111111";
const T = "22222222-2222-4222-8222-222222222222";
const ADDR = `re-${"a".repeat(32)}@reply.kanbo.co.uk`;

describe("mail to outsiders [C1f][C10]", () => {
  it("text only, escaped, with the business and the report address; never the task", () => {
    const m = composeOutbound({ fromName: "Ann Smith", workspaceName: "Acme Ltd", body: "Hi <b>Bo</b>\n& thanks", quote: { name: "Bo", date: "2026-11-30T10:00:00Z", text: "Earlier\nline" }, supportEmail: null });
    expect(m.html).toContain("Hi &lt;b&gt;Bo&lt;/b&gt;<br>&amp; thanks");
    expect(m.html).not.toContain("<b>");
    expect(m.text).toContain("> Earlier\n> line");
    expect(m.text).toContain("Ann Smith sent this from Kanbo for Acme Ltd. Reply to this email to answer. Report abuse: hello@kanbo.co.uk");
    expect(composeOutbound({ fromName: "A", workspaceName: "B", body: "x", supportEmail: "bad address" }).text).toContain("hello@kanbo.co.uk");
    expect(composeOutbound({ fromName: "A", workspaceName: "B", body: "x", quote: { name: "Q", date: null, text: "y".repeat(5000) } }).text.length).toBeLessThan(2300);
  });
  it("the From is always \"… via Kanbo\" and can't break the header", () => {
    expect(fromHeader("Ann Smith", "conv-x@reply.kanbo.co.uk")).toBe('"Ann Smith via Kanbo" <conv-x@reply.kanbo.co.uk>');
    expect(fromHeader('Evil"\r\nBcc: x <y>', "c@r.k")).toBe('"Evil Bcc: x y via Kanbo" <c@r.k>');
    expect(fromHeader("", "c@r.k")).toBe('"A Kanbo user via Kanbo" <c@r.k>');
    expect(fromHeader("Ｍｅｇ＠ｅｖｉｌ．ｃｏｍ\u00ad", "c@r.k")).toBe('"Meg evil.com via Kanbo" <c@r.k>');
    expect(fromHeader("https：／／bad.example‹x›", "c@r.k")).toBe('"https bad.example x via Kanbo" <c@r.k>');
  });
  it("thread headers keep only valid Message-IDs, at most 10", () => {
    const ids = Array.from({ length: 12 }, (_, i) => `<id${i}@x.com>`);
    const h = threadHeaders("<last@x.com>", [...ids, "bad", "<a b@x>", "<x@y>\r\nBcc: z"]);
    expect(h["In-Reply-To"]).toBe("<last@x.com>");
    expect(h.References.split(" ")).toEqual(ids.slice(2));
    expect(threadHeaders("nope", [])).toEqual({});
  });
});

describe("Resend calls", () => {
  it("never throw, ask for cid HTML, and send the Idempotency-Key [C7]", async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const ok = resendApi("re_key", async (url, init) => { calls.push({ url, init }); return new Response(JSON.stringify({ id: "rs_1" }), { status: 200 }); });
    expect((await ok.getReceived("e 1")).ok).toBe(true);
    expect(calls[0].url).toBe("https://api.resend.com/emails/receiving/e%201?html_format=cid");
    await ok.send({ to: ["a@b.co"] }, "msg-1");
    expect((calls[1].init!.headers as Record<string, string>)["Idempotency-Key"]).toBe("msg-1");
    expect((calls[1].init!.headers as Record<string, string>).Authorization).toBe("Bearer re_key");
    const boom = resendApi("re_key", async () => { throw new Error("network"); });
    expect(await boom.getReceived("x")).toMatchObject({ ok: false, status: 0 });
    const bad = resendApi("re_key", async () => new Response("nope", { status: 503 }));
    expect(await bad.send({}, "k")).toMatchObject({ ok: false, status: 503 });
    expect(await resendApi("", async () => new Response("{}")).getReceived("x")).toMatchObject({ ok: false });
    const big = resendApi("k", async () => new Response(new Uint8Array(2000), { status: 200 }));
    expect(await big.download("https://files/x", 1000)).toMatchObject({ ok: false, error: "too_big" });
    expect(await big.download("http://files/x", 5000)).toMatchObject({ ok: false, error: "bad url" });
    expect((await big.download("https://files/x", 5000)).ok).toBe(true);
  });
});

describe("Reply-To on notices [C11][C15]", () => {
  afterEach(() => { resetReplyLookup(); vi.useRealTimers(); });
  const db = (fn: () => unknown) => ({ rpc: vi.fn(async () => fn()) });
  it("an address when 0060 gives one; null for anything else", async () => {
    expect(await replyAddressFor(db(() => ({ data: ADDR, error: null })), U, T)).toBe(ADDR);
    expect(await replyAddressFor(db(() => ({ data: null, error: null })), U, T)).toBeNull();
    expect(await replyAddressFor(db(() => ({ data: "evil@x.com", error: null })), U, T)).toBeNull();
    expect(await replyAddressFor(db(() => ({ data: null, error: { code: "57014" } })), U, T)).toBeNull();
    expect(await replyAddressFor(db(() => { throw new Error("x"); }), U, T)).toBeNull();
    expect(await replyAddressFor(db(() => ({ data: ADDR })), U, "not-a-task")).toBeNull();
  });
  it("0060 missing: null, and not asked again in this run", async () => {
    const d = db(() => ({ data: null, error: { code: "PGRST202" } }));
    expect(await replyAddressFor(d, U, T)).toBeNull();
    expect(await replyAddressFor(d, U, T)).toBeNull();
    expect(d.rpc).toHaveBeenCalledTimes(1);
  });
  it("a slow answer (over 1.5 s) is null: the notice isn't held back", async () => {
    const slow = { rpc: () => new Promise((r) => setTimeout(() => r({ data: ADDR }), 5000)) };
    const t0 = Date.now();
    expect(await replyAddressFor(slow, U, T, 50)).toBeNull();
    expect(Date.now() - t0).toBeLessThan(1000);
  });
  it("notify's request body is byte-for-byte main's without an address", () => {
    const main = JSON.stringify({ from: "Kanbo <n@kanbo.co.uk>", to: "a@b.co", subject: "S", html: "<p>x</p>" });
    expect(noticeRequestBody("Kanbo <n@kanbo.co.uk>", "a@b.co", "S", "<p>x</p>", null)).toBe(main);
    const withIt = JSON.parse(noticeRequestBody("Kanbo <n@kanbo.co.uk>", "a@b.co", "S", "<p>x</p>", ADDR));
    expect(withIt.reply_to).toBe(ADDR);
    expect(withIt.headers).toEqual({ "Auto-Submitted": "auto-generated", "X-Auto-Response-Suppress": "All" });
    expect(withIt.html).toContain(REPLY_NOTE);
    expect(withReplyNote({ html: "h", text: "t" }).text).toBe(`t\n\n${REPLY_NOTE}`);
  });
  it("sendEmail without headers sends the same request as before", async () => {
    const bodies: string[] = [];
    const f = (async (_u: string, init: RequestInit) => { bodies.push(String(init.body)); return new Response("{}"); }) as unknown as typeof fetch;
    await sendEmail({ resendKey: "k", from: "F" }, { to: "a@b.co", subject: "S", html: "h", text: "t" }, f);
    expect(bodies[0]).toBe(JSON.stringify({ from: "F", to: "a@b.co", subject: "S", html: "h", text: "t" }));
    await sendEmail({ resendKey: "k", from: "F" }, { to: "a@b.co", subject: "S", html: "h", headers: {} }, f);
    expect(bodies[1]).toBe(JSON.stringify({ from: "F", to: "a@b.co", subject: "S", html: "h" }));
  });
});

describe("held notices: which may carry a Reply-To", () => {
  const row = (over: Partial<QueueRow>): QueueRow => ({
    id: 1, user_id: U, channel: "email", kind: "comment", event_key: "e", bundle_key: `task:${T}`, task_id: T, actor_id: null, actor_name: "Ann",
    title: "Task", payload: { v: 1, line: "Ann commented", url: `/?task=${T}`, email: { subject: "S", html: "<p>h</p>", text: "t" } } as never,
    deliver_after: "2026-12-01T10:00:00Z", created_at: "2026-12-01T10:00:00Z", claimed_at: null, attempts: 0, sent_at: null, ...over,
  });
  it("one task, replyable kinds, nothing made by email", () => {
    expect(composeGroup([row({})], "https://app").taskId).toBe(T);
    expect(composeGroup([row({}), row({ id: 2, kind: "mention" }), row({ id: 3, kind: "approval" })], "https://app").taskId).toBe(T);
    expect(composeGroup([row({}), row({ id: 2, kind: "kudos" as never })], "https://app").taskId).toBeUndefined();
    expect(composeGroup([row({}), row({ id: 2, task_id: "33333333-3333-4333-8333-333333333333" })], "https://app").taskId).toBeUndefined();
    expect(composeGroup([row({ payload: { v: 1, line: "x", url: "/", viaEmail: true, email: { subject: "S", html: "h" } } as never })], "https://app").taskId).toBeUndefined();
    expect(composeGroup([row({ kind: "update" as never, task_id: null })], "https://app").taskId).toBeUndefined();
  });
  it("sendComposed: exactly as before without 0060; with an address, the Reply-To, loop headers and the note", async () => {
    const sent: string[] = [];
    vi.stubGlobal("fetch", async (_u: string, init: RequestInit) => { sent.push(String(init.body)); return new Response("{}"); });
    try {
      const db = (answer: unknown) => ({ from: () => null, rpc: async () => answer, auth: { admin: { getUserById: async () => ({ data: { user: { email: "a@b.co" } } }) } } });
      const msg = { email: { subject: "S", html: "<p>h</p>", text: "t" }, taskId: T };
      resetReplyLookup();
      await sendComposed(db({ data: null, error: { code: "PGRST202" } }), U, "email", msg, { resendKey: "k", from: "F", senders: null });
      expect(sent[0]).toBe(JSON.stringify({ from: "F", to: "a@b.co", subject: "S", html: "<p>h</p>", text: "t" }));
      resetReplyLookup();
      await sendComposed(db({ data: ADDR, error: null }), U, "email", msg, { resendKey: "k", from: "F", senders: null });
      const b = JSON.parse(sent[1]);
      expect([b.reply_to, b.headers["Auto-Submitted"], b.text.endsWith(REPLY_NOTE)]).toEqual([ADDR, "auto-generated", true]);
      await sendComposed(db({ data: ADDR, error: null }), U, "email", { email: msg.email }, { resendKey: "k", from: "F", senders: null });
      expect(sent[2]).toBe(sent[0]);
    } finally {
      vi.unstubAllGlobals();
      resetReplyLookup();
    }
  });
});
