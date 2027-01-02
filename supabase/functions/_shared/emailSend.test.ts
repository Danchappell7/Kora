// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { handleSend, verifyMail, type SendDeps } from "./emailSend.ts";
import type { ResendApi } from "./resendApi.ts";

const U = "11111111-1111-4111-8111-111111111111";
const T = "22222222-2222-4222-8222-222222222222";
const R = "33333333-3333-4333-8333-333333333333";
const M = "44444444-4444-4444-8444-444444444444";

function world(prep: () => unknown, o: { resend?: Partial<ResendApi>; user?: string | null; pending?: unknown } = {}) {
  const calls: { sql: string; params: unknown[] }[] = [];
  const service = {
    async query(sql: string, params: unknown[] = []) {
      calls.push({ sql, params });
      if (/email_prepare_send/.test(sql)) return [{ r: prep() }];
      if (/email_add_sender/.test(sql)) return [{ r: prep() }];
      if (/email_settings_json/.test(sql)) return [{ s: { address: "task-x@r.k" } }];
      if (/inbound_domain as d/.test(sql)) return [{ d: "reply.kanbo.co.uk" }];
      if (/as on/.test(sql)) return [{ on: true }];
      if (/email_take_pending/.test(sql)) return [{ j: o.pending ?? null }];
      return [];
    },
  };
  const send = vi.fn(async () => ({ ok: true as const, status: 200, data: { id: "rs_1" } }));
  const resend = { getReceived: vi.fn(), listReceivedAttachments: vi.fn(async () => ({ ok: true, status: 200, data: { data: [] } })), send, download: vi.fn(), ...o.resend } as unknown as ResendApi;
  const deps: SendDeps = {
    db: { service, withUser: async () => { throw new Error("no"); } }, resend, files: null,
    userFor: async () => (o.user === undefined ? U : o.user), appUrl: "https://app", supportEmail: null,
    waitUntil: () => undefined, log: () => undefined, newId: () => "n",
  };
  return { deps, calls, send: resend.send as unknown as ReturnType<typeof vi.fn> };
}
const req = (body: unknown) => new Request("https://fn/email-send", { method: "POST", body: JSON.stringify(body), headers: { Authorization: "Bearer jwt" } });
const sendBody = { action: "send", taskId: T, conversationId: null, to: ["bo@x.com"], cc: [], subject: "Hi", body: "Hello", requestId: R };
const prepared = { messageId: M, conversationId: R, replay: false, status: "sending", fromAddress: `conv-${"c".repeat(32)}@reply.kanbo.co.uk`, fromName: "Ann",
  to: ["bo@x.com"], cc: [], subject: "Hi", body: "Hello", inReplyTo: "<a@x.com>", references: ["<a@x.com>"], quote: null, workspaceName: "Acme" };
const pgErr = (message: string, detail?: string) => () => { throw Object.assign(new Error(message), { detail }); };

describe("email-send", () => {
  it("signed in only; POST only; unknown actions and bad JSON are 400", async () => {
    expect((await handleSend(req(sendBody), world(() => prepared, { user: null }).deps)).status).toBe(401);
    expect((await handleSend(new Request("https://fn", { method: "GET" }), world(() => prepared).deps)).status).toBe(405);
    expect((await handleSend(new Request("https://fn", { method: "OPTIONS" }), world(() => prepared).deps)).status).toBe(200);
    expect((await handleSend(req({ action: "nope" }), world(() => prepared).deps)).status).toBe(400);
    expect((await handleSend(new Request("https://fn", { method: "POST", body: "{x" }), world(() => prepared).deps)).status).toBe(400);
  });
  it("sends with the message id as the Idempotency-Key, From \"… via Kanbo\", Reply-To the conversation, thread headers", async () => {
    const w = world(() => prepared);
    const r = await handleSend(req(sendBody), w.deps);
    expect([r.status, await r.json()]).toEqual([200, { ok: true, messageId: M, conversationId: R, status: "sent" }]);
    const [payload, key] = w.send.mock.calls[0] as [Record<string, unknown>, string];
    expect(key).toBe(M);
    expect(payload.from).toBe(`"Ann via Kanbo" <${prepared.fromAddress}>`);
    expect(payload.reply_to).toBe(prepared.fromAddress);
    expect(payload.headers).toEqual({ "In-Reply-To": "<a@x.com>", References: "<a@x.com>" });
    expect(String(payload.text)).toContain("Report abuse: hello@kanbo.co.uk");
    expect(w.calls.some((c) => /email_finish_send/.test(c.sql) && c.params[2] === true && c.params[1] === "rs_1")).toBe(true);
    expect(w.calls[0].params[0]).toBe(U);   // the caller is the JWT's, never the request's
  });
  it("a replay answers sent without calling Resend; a Resend failure is 502 and the row is failed", async () => {
    const rep = world(() => ({ ...prepared, replay: true, status: "sent" }));
    expect((await handleSend(req(sendBody), rep.deps)).status).toBe(200);
    expect(rep.send).not.toHaveBeenCalled();
    const bad = world(() => prepared, { resend: { send: vi.fn(async () => ({ ok: false as const, status: 500, error: "x" })) } });
    const r = await handleSend(req(sendBody), bad.deps);
    expect([r.status, (await r.json()).error]).toEqual([502, "send_failed"]);
    expect(bad.calls.some((c) => /email_finish_send/.test(c.sql) && c.params[2] === false)).toBe(true);
  });
  it("every refusal maps to the contract's answer", async () => {
    const cases: [() => unknown, number, string][] = [
      [pgErr("email: off"), 409, "off"], [pgErr("email: business_off"), 409, "business_off"], [pgErr("email: busy"), 409, "busy"],
      [pgErr("email: not_allowed"), 403, "not_allowed"], [pgErr("email: not_found"), 404, "not_found"],
      [pgErr("email: invalid", JSON.stringify({ to: "x isn't an email address." })), 422, "invalid"],
      [pgErr("email: suppressed", "gone@x.com"), 422, "suppressed"], [pgErr("email: rate_limited", "120"), 429, "rate_limited"],
      [() => { throw Object.assign(new Error("missing"), { code: "42883" }); }, 409, "off"],
    ];
    for (const [fn, status, error] of cases) {
      const r = await handleSend(req(sendBody), world(fn).deps);
      const b = await r.json();
      expect([r.status, b.error], error).toEqual([status, error]);
      if (error === "invalid") expect(b.fields.to).toMatch(/isn't an email/);
      if (error === "rate_limited") expect(b.retryAfter).toBe(120);
      if (error === "suppressed") expect(b.fields.to).toMatch(/gone@x\.com/);
    }
    const shape = await handleSend(req({ ...sendBody, to: "bo@x.com", requestId: "x" }), world(() => prepared).deps);
    expect([shape.status, Object.keys((await shape.json()).fields).sort()]).toEqual([422, ["requestId", "to"]]);
  });
  it("verify_sender: a fixed-copy mail with the link, never the requester's name; then the settings", async () => {
    const w = world(() => ({ id: M, address: "alt@x.com", token: "f".repeat(32) }));
    const r = await handleSend(req({ action: "verify_sender", address: "alt@x.com" }), w.deps);
    expect([r.status, (await r.json()).settings.address]).toEqual([200, "task-x@r.k"]);
    const [payload] = w.send.mock.calls[0] as [Record<string, unknown>];
    expect(payload.from).toBe("Kanbo <verify@reply.kanbo.co.uk>");
    expect(String(payload.text)).toContain(`https://app/?email_confirm=${"f".repeat(32)}`);
    expect(verifyMail("https://app/", "t").text).not.toMatch(/Ann/);
    for (const [fn, status, error] of [[pgErr("email: already"), 409, "already"], [pgErr("email: too_many"), 422, "too_many"],
      [pgErr("email: rate_limited", "86400"), 429, "rate_limited"], [pgErr("email: invalid", JSON.stringify({ address: "x" })), 422, "invalid"]] as const) {
      const x = await handleSend(req({ action: "verify_sender", address: "alt@x.com" }), world(fn).deps);
      expect([x.status, (await x.json()).error]).toEqual([status, error]);
    }
  });
  it("somebody who came by themselves reads the database's own sentence, and nothing is sent (0068)", async () => {
    const closed = () => { throw Object.assign(new Error("Not yet."), { code: "KB068" }); };
    for (const [body, field] of [[sendBody, "to"], [{ action: "verify_sender", address: "alt@x.com" }, "address"]] as const) {
      const w = world(closed), r = await handleSend(req(body), w.deps);
      expect([r.status, (await r.json()).fields]).toEqual([422, { [field]: "Not yet." }]);
      expect(w.send).not.toHaveBeenCalled();
    }
  });
  it("fetch_attachments: 404 unless pending and yours to decide; 202 and copied in the background", async () => {
    expect((await handleSend(req({ action: "fetch_attachments", messageId: M }), world(() => null).deps)).status).toBe(404);
    const w = world(() => null, { pending: { resendId: "e1", taskId: T, uploaderId: U, conversationId: R } });
    let job: Promise<unknown> | null = null;
    w.deps.waitUntil = (p) => { job = p; };
    expect((await handleSend(req({ action: "fetch_attachments", messageId: M }), w.deps)).status).toBe(202);
    await job;
    expect(w.calls.some((c) => /email_take_pending/.test(c.sql) && c.params[0] === U)).toBe(true);
  });
});
