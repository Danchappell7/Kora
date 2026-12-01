// @vitest-environment node
import { describe, expect, it } from "vitest";
import { bouncedAddresses, complainedAddresses, handleInbound, limitKeys, MAX_WEBHOOK_BYTES, PER_BUSINESS_HOURLY, PER_PERSON_HOURLY, GLOBAL_HOURLY,
  readCapped, type InboundDeps } from "./emailInbound.ts";
import { svixSignature } from "./emailIn/svix.ts";
import type { ResendApi } from "./resendApi.ts";

const SECRET = "whsec_" + Buffer.from("inbound-test-key-0123456789abcdef").toString("base64");
const NOW = 1_760_000_000_000;
const D = "reply.kanbo.co.uk";
const TOK = "a".repeat(32);
const U = "11111111-1111-4111-8111-111111111111";

type Call = { sql: string; params: unknown[] };
const TID = "22222222-2222-4222-8222-222222222222";
function world(o: { installed?: boolean; enabled?: boolean; ready?: boolean; resolved?: boolean; claim?: string; capOk?: boolean; resend?: Partial<ResendApi>;
  res?: Record<string, unknown>; full?: (key: string) => boolean } = {}) {
  const st = { installed: true, enabled: true, ready: true, resolved: true, claim: "new", capOk: true, ...o };
  const calls: Call[] = [];
  const service = {
    async query(sql: string, params: unknown[] = []) {
      calls.push({ sql, params });
      if (!st.installed) throw Object.assign(new Error("relation does not exist"), { code: "42P01" });
      if (/from public\.email_config/.test(sql)) return [{ domain: D, enabled: st.enabled, ready: st.ready }];
      if (/email_mark_ready/.test(sql)) { st.ready = true; return [{ r: { on: true } }]; }
      if (/email_resolve/.test(sql)) return [{ r: st.resolved ? { kind: "task", tokenId: TID, userId: U, ownerCanAct: true, taskId: null, conversationId: null, workspaceId: null, revoked: false,
        place: { workspaceId: null, projectId: "p-personal" }, placeOk: true, repliesOn: true, addresses: ["ann@example.com"], participants: [], autoParticipants: [], starterId: null, ...o.res } : null }];
      if (/api_rate_hit/.test(sql)) return [{ allowed: params[0] === "kanbo:email:inbound" ? st.capOk : !o.full?.(String(params[0])) }];
      if (/email_claim_inbound/.test(sql)) return [{ c: st.claim }];
      return [];
    },
  };
  const resend: ResendApi = {
    getReceived: async () => ({ ok: true, status: 200, data: { from: "Ann <ann@example.com>", subject: "Out of Office: away", text: "Away", headers: {} } }),
    listReceivedAttachments: async () => ({ ok: true, status: 200, data: { data: [] } }),
    send: async () => ({ ok: true, status: 200, data: { id: "x" } }),
    download: async () => ({ ok: false, status: 0, error: "no" }),
    ...o.resend,
  };
  const deps: InboundDeps = {
    db: { service, withUser: async () => { throw new Error("not in these tests"); } },
    resend, webhookSecret: SECRET, appUrl: "https://app", apiBase: "https://api/v1", files: null,
    now: () => NOW, waitUntil: () => undefined, log: () => undefined, newId: () => "id",
  };
  const finished = () => calls.filter((c) => /email_finish_inbound/.test(c.sql)).map((c) => `${c.params[1]}:${c.params[2]}:${c.params[3]}`);
  return { deps, calls, finished, st };
}

async function signed(body: unknown, opts: { secret?: string; ts?: number } = {}): Promise<Request> {
  const raw = typeof body === "string" ? body : JSON.stringify(body);
  const ts = String(Math.floor((opts.ts ?? NOW) / 1000));
  const sig = await svixSignature(opts.secret ?? SECRET, "msg_1", ts, raw);
  return new Request("https://fn/email-inbound", { method: "POST", body: raw, headers: { "svix-id": "msg_1", "svix-timestamp": ts, "svix-signature": `v1,${sig}` } });
}
function endless2() { return new ReadableStream<Uint8Array>({ pull(c) { c.enqueue(new Uint8Array(64 * 1024)); } }); }
const received = (to: string[], extra: Record<string, unknown> = {}) => ({ type: "email.received", data: { email_id: "e1", from: "Ann <ann@example.com>", to, ...extra } });

describe("email-inbound: the door", () => {
  it("POST only; no secret → 503; a bad signature → 401 and nothing read; too big → 413; bad JSON → 400", async () => {
    const w = world();
    expect((await handleInbound(new Request("https://fn", { method: "GET" }), w.deps)).status).toBe(405);
    expect((await handleInbound(await signed(received([])), { ...w.deps, webhookSecret: "" })).status).toBe(503);
    expect((await handleInbound(await signed(received([`task-${TOK}@${D}`]), { secret: "whsec_" + Buffer.from("other").toString("base64") }), w.deps)).status).toBe(401);
    expect((await handleInbound(await signed(received([`task-${TOK}@${D}`]), { ts: NOW - 600_000 }), w.deps)).status).toBe(401);
    expect(w.calls).toEqual([]);
    expect((await handleInbound(await signed("x".repeat(300 * 1024)), w.deps)).status).toBe(413);
    expect((await handleInbound(await signed("{not json"), w.deps)).status).toBe(400);
  });
  it("0060 not in: 200 'not installed', nothing written", async () => {
    const w = world({ installed: false });
    const r = await handleInbound(await signed(received([`task-${TOK}@${D}`])), w.deps);
    expect([r.status, (await r.json()).note]).toEqual([200, "not installed"]);
    expect(w.calls.every((c) => !/finish|record|claim/.test(c.sql))).toBe(true);
  });
  it("switched off: each of our addresses logged dropped/off, nothing else [C17]", async () => {
    const w = world({ enabled: false });
    expect((await handleInbound(await signed(received([`task-${TOK}@${D}`, "x@other.com"])), w.deps)).status).toBe(200);
    expect(w.finished()).toEqual([`task-${TOK}@${D}:dropped:off`]);
    expect(w.calls.some((c) => /email_resolve/.test(c.sql))).toBe(false);
  });
  it("hello@ switches it on the first time; other mail before that is dropped/not_ready [C16]", async () => {
    const w = world({ ready: false });
    await handleInbound(await signed(received([`task-${TOK}@${D}`])), w.deps);
    expect(w.finished()).toEqual([`task-${TOK}@${D}:dropped:not_ready`]);
    expect(w.calls.some((c) => /email_mark_ready/.test(c.sql))).toBe(false);
    await handleInbound(await signed(received([`hello@${D}`])), w.deps);
    expect(w.calls.filter((c) => /email_mark_ready/.test(c.sql)).length).toBe(1);
    expect(w.st.ready).toBe(true);
  });
  it("unknown addresses are dropped without a log row; the global cap answers 503 so Resend retries [C12]", async () => {
    const w = world({ resolved: false });
    expect((await handleInbound(await signed(received([`task-${"b".repeat(32)}@${D}`, `nobody@${D}`])), w.deps)).status).toBe(200);
    expect(w.finished()).toEqual([]);
    expect(w.calls.some((c) => /email_claim_inbound/.test(c.sql))).toBe(false);
    const capped = world({ capOk: false });
    expect((await handleInbound(await signed(received([`task-${TOK}@${D}`])), capped.deps)).status).toBe(503);
    expect(capped.calls.some((c) => /email_claim_inbound/.test(c.sql))).toBe(false);
  });
  it("busy → 503; done → nothing more", async () => {
    expect((await handleInbound(await signed(received([`task-${TOK}@${D}`])), world({ claim: "busy" }).deps)).status).toBe(503);
    const done = world({ claim: "done" });
    expect((await handleInbound(await signed(received([`task-${TOK}@${D}`])), done.deps)).status).toBe(200);
    expect(done.finished()).toEqual([]);
  });
  it("Resend down → claims released as failed, 500; gone → dropped; a From that isn't one mailbox → dropped", async () => {
    const down = world({ resend: { getReceived: async () => ({ ok: false, status: 502, error: "x" }) } });
    expect((await handleInbound(await signed(received([`task-${TOK}@${D}`])), down.deps)).status).toBe(500);
    expect(down.finished()).toEqual([`task-${TOK}@${D}:failed:resend 502`]);
    const gone = world({ resend: { getReceived: async () => ({ ok: false, status: 404, error: "x" }) } });
    expect((await handleInbound(await signed(received([`task-${TOK}@${D}`])), gone.deps)).status).toBe(200);
    expect(gone.finished()).toEqual([`task-${TOK}@${D}:dropped:not_found`]);
    const two = world({ resend: { getReceived: async () => ({ ok: true, status: 200, data: { from: "a@x.com, b@y.com", text: "x" } }) } });
    await handleInbound(await signed(received([`task-${TOK}@${D}`], { from: "a@x.com, b@y.com" })), two.deps);
    expect(two.finished()).toEqual([`task-${TOK}@${D}:dropped:bad_from`]);
  });
  it("an auto-reply to a real address is dropped silently, before any API call", async () => {
    const w = world();
    expect((await handleInbound(await signed(received([`task-${TOK}@${D}`])), w.deps)).status).toBe(200);
    expect(w.finished()).toEqual([`task-${TOK}@${D}:dropped:auto_reply`]);
    expect(w.calls.some((c) => /email_note_dropped/.test(c.sql))).toBe(false);
  });
  it("bounces and complaints go to email_mark_bounced; other events are ignored", async () => {
    const w = world();
    await handleInbound(await signed({ type: "email.bounced", data: { email_id: "rs_1", to: ["Bo@x.com"], bounce: { type: "Permanent", message: "no such user" } } }), w.deps);
    const b = w.calls.find((c) => /email_mark_bounced/.test(c.sql))!;
    // no per-recipient list: no addresses (0060 suppresses an email's only recipient itself)
    expect(b.params).toEqual(["rs_1", "bounced", "no such user", true, JSON.stringify([])]);
    await handleInbound(await signed({ type: "email.bounced", data: { email_id: "rs_2", bounce: { type: "Transient" } } }), w.deps);
    expect(w.calls.filter((c) => /email_mark_bounced/.test(c.sql))[1].params[3]).toBe(false);
    await handleInbound(await signed({ type: "email.complained", data: { email_id: "rs_3" } }), w.deps);
    expect(w.calls.filter((c) => /email_mark_bounced/.test(c.sql))[2].params[1]).toBe("complained");
    const r = await handleInbound(await signed({ type: "email.opened", data: {} }), w.deps);
    expect((await r.json()).ignored).toBe("email.opened");
  });
  it("a bounce names only the recipients its event lists, never every To of the email", async () => {
    expect(bouncedAddresses({ to: ["good@x.com", "typo@y.com"], bounce: { type: "Permanent", message: "550 typo@y.com unknown" } })).toEqual([]);
    expect(bouncedAddresses({ to: ["good@x.com", "typo@y.com"], bounce: { recipients: ["Typo <TYPO@y.com>"] } })).toEqual(["typo@y.com"]);
    expect(bouncedAddresses({ bounce: { bouncedRecipients: [{ emailAddress: "a@b.com" }, { emailAddress: "a@b.com" }, { emailAddress: "not an address" }] } })).toEqual(["a@b.com"]);
    const w = world();
    await handleInbound(await signed({ type: "email.bounced", data: { email_id: "rs_9", to: ["good@x.com", "typo@y.com"], bounce: { type: "Permanent" } } }), w.deps);
    expect(w.calls.find((c) => /email_mark_bounced/.test(c.sql))!.params[4]).toBe("[]");
  });
  it("a body over the limit is refused by its Content-Length, or while it's read, before the signature is checked", async () => {
    const big = new Request("https://fn/email-inbound", { method: "POST", body: "x", headers: { "content-length": String(MAX_WEBHOOK_BYTES + 1) } });
    expect(await readCapped(big, MAX_WEBHOOK_BYTES)).toBeNull();
    let pulled = 0;
    const endless = new ReadableStream<Uint8Array>({ pull(c) { pulled++; c.enqueue(new Uint8Array(64 * 1024)); } });
    const streamed = new Request("https://fn/email-inbound", { method: "POST", body: endless, duplex: "half" } as RequestInit);
    expect(await readCapped(streamed, MAX_WEBHOOK_BYTES)).toBeNull();
    expect(pulled).toBeLessThan(10);
    expect(await readCapped(new Request("https://fn", { method: "POST", body: "héllo" }), 10)).toBe("héllo");
    const w = world();
    const res = await handleInbound(new Request("https://fn/email-inbound", { method: "POST", body: endless2(), duplex: "half" } as RequestInit), w.deps);
    expect(res.status).toBe(413);
    expect(w.calls).toEqual([]);
  });
  it("one address past its hourly limit: dropped with a note for its person, and never counted toward the platform's hour [C12]", async () => {
    const w = world({ full: (k) => k.startsWith("kanbo:email:addr:") });
    expect((await handleInbound(await signed(received([`task-${TOK}@${D}`])), w.deps)).status).toBe(200);
    const keys = w.calls.filter((c) => /api_rate_hit/.test(c.sql)).map((c) => c.params[0]);
    expect(keys).toEqual([`kanbo:email:addr:${TID}`]);
    expect(w.calls.some((c) => /email_claim_inbound|email_finish_inbound/.test(c.sql))).toBe(false);
    expect(w.calls.filter((c) => /email_note_dropped/.test(c.sql)).map((c) => c.params)).toEqual([[U, "too_many", null, null]]);
    expect(keys.join()).not.toContain(TOK);
  });
  it("a revoked address is dropped before any limit counts it: its person's new address keeps its own hour", async () => {
    const w = world({ res: { revoked: true }, full: () => true });
    expect((await handleInbound(await signed(received([`task-${TOK}@${D}`])), w.deps)).status).toBe(200);
    const keys = w.calls.filter((c) => /api_rate_hit/.test(c.sql)).map((c) => c.params[0]);
    expect(keys).toEqual(["kanbo:email:unresolved"]);
    expect(w.calls.some((c) => /email_claim_inbound|email_finish_inbound/.test(c.sql))).toBe(false);
    expect(w.calls.filter((c) => /email_note_dropped/.test(c.sql)).map((c) => c.params[1])).toEqual(["old_address"]);
    // keyed by the token's row, so the old and the new address never share a bucket
    expect(limitKeys({ kind: "task", tokenId: "old-row", userId: U } as never)[0]).not.toBe(limitKeys({ kind: "task", tokenId: "new-row", userId: U } as never)[0]);
  });
  it("one person's many addresses share an hour, and so do one business's conversations, both well under the platform's", async () => {
    expect(PER_PERSON_HOURLY * 5).toBeLessThanOrEqual(GLOBAL_HOURLY);
    expect(PER_BUSINESS_HOURLY * 5).toBeLessThanOrEqual(GLOBAL_HOURLY);
    const person = world({ res: { kind: "reply", taskId: "33333333-3333-4333-8333-333333333333" }, full: (k) => k === `kanbo:email:person:${U}` });
    expect((await handleInbound(await signed(received([`re-${TOK}@${D}`])), person.deps)).status).toBe(200);
    expect(person.calls.filter((c) => /api_rate_hit/.test(c.sql)).map((c) => c.params)).toEqual([
      [`kanbo:email:addr:${TID}`, 3600, 50], [`kanbo:email:person:${U}`, 3600, PER_PERSON_HOURLY]]);
    expect(person.calls.some((c) => /email_claim_inbound/.test(c.sql))).toBe(false);
    expect(person.calls.filter((c) => /email_note_dropped/.test(c.sql)).map((c) => c.params[1])).toEqual(["too_many"]);
    const W = "44444444-4444-4444-8444-444444444444", C = "55555555-5555-4555-8555-555555555555";
    const biz = world({ res: { kind: "conv", userId: null, workspaceId: W, conversationId: C, taskId: "33333333-3333-4333-8333-333333333333" },
      full: (k) => k === `kanbo:email:business:${W}` });
    expect((await handleInbound(await signed(received([`conv-${TOK}@${D}`])), biz.deps)).status).toBe(200);
    expect(biz.calls.filter((c) => /api_rate_hit/.test(c.sql)).map((c) => c.params[0])).toEqual([
      `kanbo:email:addr:${TID}`, `kanbo:email:business:${W}`, `kanbo:email:limited:${C}`]);
    expect(biz.finished()).toEqual([`conv-${TOK}@${D}:dropped:too_many`]);
    const ok = world({ res: { kind: "conv", userId: null, workspaceId: W, conversationId: C, taskId: "33333333-3333-4333-8333-333333333333" } });
    await handleInbound(await signed(received([`conv-${TOK}@${D}`])), ok.deps);
    expect(ok.calls.filter((c) => /api_rate_hit/.test(c.sql)).map((c) => c.params[0]).slice(0, 3)).toEqual([
      `kanbo:email:addr:${TID}`, `kanbo:email:business:${W}`, "kanbo:email:inbound"]);
  });
  it("a complaint names only the recipients its event lists, as a bounce does", async () => {
    expect(complainedAddresses({ to: ["a@x.com", "b@y.com"], complaint: { complaintFeedbackType: "abuse" } })).toEqual([]);
    expect(complainedAddresses({ complaint: { complainedRecipients: [{ emailAddress: "B@y.com" }] } })).toEqual(["b@y.com"]);
    expect(complainedAddresses({ complained_recipients: ["c@z.com"] })).toEqual(["c@z.com"]);
    const w = world();
    await handleInbound(await signed({ type: "email.complained", data: { email_id: "rs_c", to: ["a@x.com", "b@y.com"], complaint: { complainedRecipients: [{ emailAddress: "b@y.com" }] } } }), w.deps);
    expect(w.calls.find((c) => /email_mark_bounced/.test(c.sql))!.params.slice(1)).toEqual(["complained", "", true, JSON.stringify(["b@y.com"])]);
  });
});
