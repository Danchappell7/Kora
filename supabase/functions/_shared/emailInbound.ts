// ============================================================
// KANBO — email-inbound's handler (EMAIL-PLAN §3.2). Resend's webhook:
// email.received, email.bounced, email.complained.
//
// 1. POST only; raw body ≤ 256 KB (by Content-Length, then while reading); the Svix
//    signature (else 401, nothing read).
//    No secret: 503. 0060 not in: 200 "not installed", no writes.
// 2. email_config: switched off → each of our addresses logged dropped/off.
//    Mail to hello@<domain> switches it on (ready_at) the first time [C16].
//    Not ready yet → logged dropped/not_ready.
// 3. Each of our addresses (at most 3): parse, resolve the token (unknown and
//    revoked ones are dropped without a log row, before any limit counts them;
//    an old task- address leaves its person an Inbox note), then the hourly
//    limits, smallest first: that one address (its token row), then all of
//    its person's task- and re- addresses, or all of its business's conv-
//    addresses; past one, the mail is dropped (an Inbox note for the person,
//    or a log row for a conversation, both capped) and not counted below.
//    Then the global hourly cap (refused → 503 so Resend retries [C12]), then
//    claim (Resend id, address) once.
// 4. The email is fetched once from Resend with the reply team's key.
// 5. decide() (emailIn/decide.ts) and act AS THE PERSON through the API's own
//    handlers (createTaskWith / createCommentWith under RLS), or record a
//    conversation message.
// 6. Files copy in the background, then held-and-accepted files, then
//    housekeeping at most hourly.
// Everything that touches the database goes through db.service (bookkeeping)
// or db.withUser (as the person). Pure apart from the injected deps.
// ============================================================
import { ApiFail, pgFailure } from "./api/core.ts";
import { createCommentWith, createTaskWith } from "./api/handlers.ts";
import type { RouteContext } from "./api/router.ts";
import type { ApiPrincipal, Tx, UserDb } from "./api/types.ts";
import { bareAddress, hidePrivateAddresses, ourAddresses, parseFrom, parseLocal, validMessageId } from "./emailIn/addresses.ts";
import { pickAttachments, MAX_FILE_BYTES, MAX_EMAIL_BYTES, CONVERSATION_DAILY_BYTES, type InAttachment, type SkipReason, type Skipped } from "./emailIn/attachments.ts";
import { capText, cleanSubject, htmlToText, stripQuotedHtml, stripReply } from "./emailIn/clean.ts";
import { decide, type Decision } from "./emailIn/decide.ts";
import { automatedKind, headerMap } from "./emailIn/loops.ts";
import { verifySvix } from "./emailIn/svix.ts";
import { senderTrust, type Trust } from "./emailIn/trust.ts";
import type { ResendApi } from "./resendApi.ts";

export const MAX_WEBHOOK_BYTES = 256 * 1024;
const MISSING = new Set(["42P01", "42883", "PGRST202", "PGRST205", "42703"]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface FileStore {
  upload(path: string, bytes: Uint8Array, contentType: string): Promise<boolean>;
  remove(paths: string[]): Promise<boolean>;
}
/** db.ts's ApiDb: bookkeeping on `service`, everything for a person through `withUser`. */
export interface EmailDb extends UserDb { service: Tx }
export interface InboundDeps {
  db: EmailDb;
  resend: ResendApi | null;
  webhookSecret: string;
  appUrl: string;
  apiBase: string;
  files: FileStore | null;
  now: () => number;
  waitUntil: (p: Promise<unknown>) => void;
  log: (level: "info" | "warn" | "error", msg: string, extra?: Record<string, unknown>) => void;
  newId: () => string;
  /** addresses Kanbo itself sends from (notices): mail from them is a loop */
  ourSenders?: string[];
}

export class NotInstalled extends Error {}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

type Row = Record<string, unknown>;
type HasDb = { db: EmailDb };
export async function svc<T = Row>(d: HasDb, sql: string, params: unknown[] = []): Promise<T[]> {
  try {
    return await d.db.service.query<T>(sql, params);
  } catch (e) {
    if (MISSING.has(String((e as { code?: unknown })?.code ?? ""))) throw new NotInstalled();
    throw e;
  }
}
const one = async <T = Row>(d: HasDb, sql: string, params: unknown[] = []) => (await svc<T>(d, sql, params))[0];
const arr = (n: number) => `(select coalesce(array_agg(x), '{}') from jsonb_array_elements_text($${n}::jsonb) x)`;

async function rate(d: HasDb, key: string, windowSec: number, max: number): Promise<boolean> {
  const r = await one<{ allowed: boolean }>(d, `select allowed from public.api_rate_hit($1, $2::integer, $3::integer)`, [key, windowSec, max]);
  return r?.allowed !== false;
}
async function finish(d: InboundDeps, resendId: string, address: string, status: string, reason: string | null, user: string | null, task: string | null, from: string | null) {
  await svc(d, `select public.email_finish_inbound($1, $2, $3, $4, $5::uuid, $6::uuid, $7)`, [resendId, address, status, reason, user, task, from]);
}
async function note(d: InboundDeps, user: string | null, reason: string, task: string | null, from: string | null) {
  if (!user) return;
  await svc(d, `select public.email_note_dropped($1::uuid, $2, $3::uuid, $4)`, [user, reason, task, from]);
}
async function record(d: InboundDeps, p: Row): Promise<string> {
  return (await one<{ id: string }>(d, `select public.email_record_message($1::jsonb)::text as id`, [JSON.stringify(p)]))!.id;
}

/** A RouteContext for the API's own handlers, as the person (the Slack app's pattern). */
function ctxFor(d: InboundDeps, userId: string, ws: string | null, path: string, body: Row, params: Record<string, string> = {}): RouteContext {
  const url = new URL(`${d.apiBase.replace(/\/+$/, "")}${path}`);
  const principal: ApiPrincipal = { keyId: "email-inbound", userId, workspaceId: ws, access: "write" };
  return { req: new Request(url, { method: "POST" }), url, method: "POST", params, principal, db: d.db, service: d.db.service,
    requestId: "email", appUrl: d.appUrl, apiBase: d.apiBase, body } as RouteContext;
}

// ------------------------------------------------------------ the entry point
export async function handleInbound(req: Request, d: InboundDeps): Promise<Response> {
  if (req.method !== "POST") return json({ error: "method not allowed" }, 405);
  if (!d.webhookSecret) return json({ error: "not configured" }, 503);
  const raw = await readCapped(req, MAX_WEBHOOK_BYTES);
  if (raw === null) return json({ error: "too large" }, 413);
  const v = await verifySvix(raw, req.headers, d.webhookSecret, d.now());
  if (!v.ok) return json({ error: "unauthorized" }, 401);
  let ev: { type?: unknown; data?: Row };
  try { ev = JSON.parse(raw); } catch { return json({ error: "invalid" }, 400); }
  try {
    const type = String(ev?.type ?? "");
    if (type === "email.bounced" || type === "email.complained") return await bounced(d, type, ev.data ?? {});
    if (type !== "email.received") return json({ ok: true, ignored: type });
    return await received(d, ev.data ?? {});
  } catch (e) {
    if (e instanceof NotInstalled) return json({ ok: true, note: "not installed" });
    d.log("error", "[email-inbound] failed", { error: String((e as Error)?.message ?? e).slice(0, 200) });
    return json({ error: "failed" }, 500);
  }
}

/**
 * The body as text, or null past `max` bytes: a declared Content-Length over the limit is refused
 * before anything is read, and the stream is read with a running count, so an unsigned caller can't
 * make us hold more than `max` (+ one chunk) in memory before the signature is checked.
 */
export async function readCapped(req: Request, max: number): Promise<string | null> {
  const declared = Number(req.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > max) return null;
  if (!req.body) return "";
  const reader = req.body.getReader();
  const parts: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    if (n > max) { await reader.cancel().catch(() => undefined); return null; }
    parts.push(value);
  }
  const all = new Uint8Array(n);
  let at = 0;
  for (const p of parts) { all.set(p, at); at += p.byteLength; }
  return new TextDecoder().decode(all);
}

/**
 * Who a bounce names. Only a list the event itself gives per recipient (bounce.recipients, or
 * SES-style bouncedRecipients): data.to is every To of the email, and one bad address among
 * them must not suppress the others. With no list, 0060 suppresses an email's address only when
 * it had exactly one recipient (and only addresses the email went to, either way).
 */
export function bouncedAddresses(data: Row): string[] {
  const b = (data.bounce ?? {}) as Row;
  return addressList(Array.isArray(b.recipients) ? b.recipients : Array.isArray(b.bouncedRecipients) ? b.bouncedRecipients
    : Array.isArray(data.bounced_recipients) ? data.bounced_recipients : []);
}
/** Who a spam complaint names: the same rule as a bounce (complaint.complainedRecipients and the like). */
export function complainedAddresses(data: Row): string[] {
  const c = (data.complaint ?? {}) as Row;
  return addressList(Array.isArray(c.complainedRecipients) ? c.complainedRecipients : Array.isArray(c.recipients) ? c.recipients
    : Array.isArray(data.complained_recipients) ? data.complained_recipients : []);
}
function addressList(list: unknown[]): string[] {
  const out: string[] = [];
  for (const x of list) {
    const o = x && typeof x === "object" ? x as Row : null;
    const a = bareAddress(o ? (o.emailAddress ?? o.email ?? o.address) : x);
    if (a && !out.includes(a)) out.push(a);
  }
  return out.slice(0, 10);
}

async function bounced(d: InboundDeps, type: string, data: Row): Promise<Response> {
  const id = String(data.email_id ?? data.id ?? "");
  if (!id) return json({ ok: true });
  const b = (data.bounce ?? {}) as Row;
  const kind = String(b.type ?? b.bounceType ?? data.bounce_type ?? "").toLowerCase();
  const permanent = !/transient|soft|temporary/.test(kind);
  const complained = type === "email.complained";
  const addresses = complained ? complainedAddresses(data) : permanent ? bouncedAddresses(data) : [];
  const c = (data.complaint ?? {}) as Row;
  const detail = complained ? c.complaintFeedbackType ?? c.type ?? "" : b.message ?? b.subType ?? kind ?? "";
  await svc(d, `select public.email_mark_bounced($1, $2, $3, $4, ${arr(5)})`,
    [id, complained ? "complained" : "bounced", String(detail).slice(0, 300), permanent, JSON.stringify(addresses)]);
  return json({ ok: true });
}

interface Item { address: string; kind: "task" | "re" | "conv"; res: Resolved; claim: string }
/**
 * Mail in an hour that counts at all, smallest first (the per-person and per-conversation limits on
 * what it makes are lower still): one address; all of one person's task- and re- addresses; all of
 * one business's conversation addresses; the whole of Kanbo (past that Resend retries).
 */
export const PER_ADDRESS_HOURLY = 50;
export const PER_PERSON_HOURLY = 200;
export const PER_BUSINESS_HOURLY = 400;
export const GLOBAL_HOURLY = 2000;
/** Rate-limit keys that never hold an address's secret token: its token row, then its person or business. */
export function limitKeys(r: Resolved): string[] {
  const address = r.tokenId ? `kanbo:email:addr:${r.tokenId}`
    : `kanbo:email:addr:${r.kind === "conv" ? `conv:${r.conversationId}` : `${r.kind}:${r.userId}:${r.taskId ?? ""}`}`;
  if (r.kind === "conv") return r.workspaceId ? [address, `kanbo:email:business:${r.workspaceId}`] : [address];
  return r.userId ? [address, `kanbo:email:person:${r.userId}`] : [address];
}
interface Resolved {
  kind: "task" | "reply" | "conv"; tokenId?: string | null; userId: string | null; ownerCanAct: boolean; taskId: string | null; conversationId: string | null;
  workspaceId: string | null; revoked: boolean; place: { workspaceId: string | null; projectId: string }; placeOk: boolean; repliesOn: boolean;
  addresses: string[]; participants: string[]; autoParticipants: string[]; starterId: string | null;
}

async function received(d: InboundDeps, data: Row): Promise<Response> {
  const resendId = String(data.email_id ?? data.id ?? "");
  if (!resendId) return json({ ok: true, ignored: "no id" });
  const cfg = await one<{ domain: string; enabled: boolean; ready: boolean }>(d,
    `select inbound_domain as domain, enabled, ready_at is not null as ready from public.email_config where id`);
  if (!cfg) return json({ ok: true, note: "not installed" });
  const ours = ourAddresses(data as never, cfg.domain);
  if (!ours.length) return json({ ok: true, ignored: "not ours" });
  const fromRaw = typeof data.from === "string" ? data.from : null;
  const fromGuess = parseFrom(fromRaw)?.address ?? null;
  if (!cfg.enabled) {
    for (const a of ours) await finish(d, resendId, a, "dropped", "off", null, null, fromGuess);
    return json({ ok: true, note: "off" });
  }
  const hello = `hello@${cfg.domain}`;
  let ready = cfg.ready;
  if (ours.includes(hello)) {
    if (!ready) ready = ((await one<{ r: { on: boolean } }>(d, `select public.email_mark_ready($1) as r`, [cfg.domain]))?.r?.on) === true;
    await finish(d, resendId, hello, "done", "hello", null, null, fromGuess);
  }
  const rest = ours.filter((a) => a !== hello);
  if (!rest.length) return json({ ok: true, ready });
  if (!ready) {
    for (const a of rest) await finish(d, resendId, a, "dropped", "not_ready", null, null, fromGuess);
    return json({ ok: true, note: "not ready" });
  }

  // 3. resolve, cap, claim
  const items: Item[] = [];
  let later = false;
  for (const a of rest) {
    const p = parseLocal(a.split("@")[0]);
    const res = p && p.kind !== "hello"
      ? (await one<{ r: Resolved | null }>(d, `select public.email_resolve($1) as r`, [p.token]))?.r ?? null : null;
    const want = p && p.kind !== "hello" ? ({ task: "task", re: "reply", conv: "conv" } as const)[p.kind] : null;
    if (!p || p.kind === "hello" || !res || res.kind !== want || res.revoked) {
      await rate(d, "kanbo:email:unresolved", 3600, 5000);   // counted for the log; limits nothing [C12]
      // an old task- address: its person hears of it (at most 3 a day), and it uses up none of their limits
      if (res?.revoked && res.kind === "task" && res.ownerCanAct) await note(d, res.userId, "old_address", null, null);
      continue;
    }
    // one address, then its person or business, first: mail past them is dropped and never counts toward
    // the platform's hour, so one leaked address (or one account's many) can't stop everyone's mail
    if (!(await withinLimits(d, res))) { await overLimit(d, resendId, a, res, fromGuess); continue; }
    if (!(await rate(d, "kanbo:email:inbound", 3600, GLOBAL_HOURLY))) { later = true; continue; }
    const claim = (await one<{ c: string }>(d, `select public.email_claim_inbound($1, $2) as c`, [resendId, a]))!.c;
    if (claim === "busy") { later = true; continue; }
    if (claim === "done") continue;
    items.push({ address: a, kind: p.kind, res, claim });
  }
  if (!items.length) return later ? json({ error: "try again" }, 503) : json({ ok: true });

  // 4. the email itself, once
  if (!d.resend) {
    for (const it of items) await finish(d, resendId, it.address, "failed", "no_key", null, null, fromGuess);
    return json({ error: "not configured" }, 503);
  }
  const got = await d.resend.getReceived(resendId);
  if (!got.ok) {
    const gone = got.status === 404;
    for (const it of items) await finish(d, resendId, it.address, gone ? "dropped" : "failed", gone ? "not_found" : `resend ${got.status}`, null, null, fromGuess);
    return gone ? json({ ok: true, note: "gone" }) : json({ error: "resend unavailable" }, 500);
  }
  const email = (got.data ?? {}) as Row;
  const from = parseFrom(email.from ?? fromRaw);
  if (!from) {
    for (const it of items) await finish(d, resendId, it.address, "dropped", "bad_from", null, null, null);
    return json({ ok: true });
  }
  const mail = readEmail(email, data, from, cfg.domain, d.ourSenders ?? []);

  // 5. each address
  let failed = false;
  const background: (() => Promise<void>)[] = [];
  for (const it of items) {
    try {
      const out = await actOn(d, it, mail, resendId, background);
      await finish(d, resendId, it.address, out.status, out.reason, it.res.userId, out.taskId, from.address);
    } catch (e) {
      if (e instanceof NotInstalled) throw e;
      failed = true;
      d.log("error", "[email-inbound] one address failed", { kind: it.kind, error: String((e as Error)?.message ?? e).slice(0, 200) });
      await finish(d, resendId, it.address, "failed", "error", it.res.userId, null, from.address).catch(() => undefined);
    }
  }
  // 7. in the background: files, accepted held files, housekeeping
  d.waitUntil((async () => {
    for (const job of background) await job().catch((e) => d.log("warn", "[email-inbound] files", { error: String((e as Error)?.message ?? e).slice(0, 200) }));
    await sweep(d).catch((e) => d.log("warn", "[email-inbound] sweep", { error: String((e as Error)?.message ?? e).slice(0, 200) }));
  })());
  if (failed) return json({ error: "failed" }, 500);
  return later ? json({ error: "try again" }, 503) : json({ ok: true });
}

async function withinLimits(d: InboundDeps, r: Resolved): Promise<boolean> {
  const [address, wider] = limitKeys(r);
  if (!(await rate(d, address, 3600, PER_ADDRESS_HOURLY))) return false;
  return !wider || await rate(d, wider, 3600, r.kind === "conv" ? PER_BUSINESS_HOURLY : PER_PERSON_HOURLY);
}
/** Mail past a limit: its person gets an Inbox note (at most 3 a day); a conversation's, a log row (at most 20 an hour). */
async function overLimit(d: InboundDeps, resendId: string, address: string, r: Resolved, from: string | null) {
  if (r.kind !== "conv") {
    if (r.ownerCanAct) await note(d, r.userId, "too_many", r.kind === "reply" ? r.taskId : null, null);
    return;
  }
  if (await rate(d, `kanbo:email:limited:${r.conversationId}`, 3600, 20)) await finish(d, resendId, address, "dropped", "too_many", null, r.taskId, from);
}

// ------------------------------------------------------------ reading the email
export interface Mail {
  from: { address: string; name: string | null };
  fromDomain: string;
  subject: string;
  text: string;
  reply: string;
  to: string[];
  cc: string[];
  messageId: string | null;
  threadIds: string[];
  auth: Row | null;
  trust: Trust;
  automated: ReturnType<typeof automatedKind>;
  hasAttachments: boolean;
}

function addrList(v: unknown): string[] {
  const list = Array.isArray(v) ? v : typeof v === "string" ? v.split(",") : [];
  return list.map((x) => parseFrom(String(x ?? ""))?.address).filter((x): x is string => !!x).slice(0, 50);
}

export function readEmail(email: Row, meta: Row, from: { address: string; name: string | null }, domain: string, ourSenders: string[]): Mail {
  const headers = headerMap(email.headers ?? meta.headers);
  const subject = hidePrivateAddresses(String(email.subject ?? meta.subject ?? ""), domain);
  const html = typeof email.html === "string" ? email.html : "";
  const plain = typeof email.text === "string" ? email.text : "";
  const text = hidePrivateAddresses(plain.trim() ? plain.replace(/\r\n?/g, "\n").trim() : htmlToText(html), domain);
  const reply = hidePrivateAddresses(plain.trim() ? stripReply(plain) : stripReply(htmlToText(stripQuotedHtml(html))), domain);
  const fromDomain = from.address.split("@")[1] ?? "";
  const auth = (email.authentication ?? meta.authentication ?? null) as Row | null;
  const mid = String(email.message_id ?? meta.message_id ?? headers["message-id"] ?? "").trim();
  const ids = `${String(email.in_reply_to ?? headers["in-reply-to"] ?? "")} ${String(headers["references"] ?? "")}`.match(/<[^<>\s]+>/g) ?? [];
  const atts = (email.attachments ?? meta.attachments) as unknown;
  return {
    from, fromDomain, subject, text, reply,
    to: addrList(email.to ?? meta.to), cc: addrList(email.cc ?? meta.cc),
    messageId: validMessageId(mid) ? mid : null,
    threadIds: [...new Set(ids.filter(validMessageId))].slice(-20),
    auth, trust: senderTrust(auth, fromDomain, email.headers ?? meta.headers),
    automated: automatedKind(headers, from.address, subject, domain, { bodyEmpty: !text.trim(), ourSenders }),
    hasAttachments: Array.isArray(atts) && atts.length > 0,
  };
}

// ------------------------------------------------------------ acting on one address
type Out = { status: "done" | "dropped" | "held"; reason: string | null; taskId: string | null };
const dropped = (reason: string, taskId: string | null = null): Out => ({ status: "dropped", reason, taskId });

async function canSee(d: InboundDeps, u: string, t: string) {
  return (await one<{ s: boolean; c: boolean }>(d, `select public.email_user_can_see_task($1::uuid, $2::uuid) as s, public.email_user_can_comment($1::uuid, $2::uuid) as c`, [u, t]))!;
}

async function actOn(d: InboundDeps, it: Item, m: Mail, resendId: string, background: (() => Promise<void>)[]): Promise<Out> {
  const r = it.res;
  const uid = r.userId;
  const isYours = !!uid && r.addresses.map((a) => a.toLowerCase()).includes(m.from.address);
  let threadTaskId: string | null = null, threadCanComment = false, see = { s: false, c: false };
  let kanboUser: { id: string; canSee: boolean } | null = null;
  if (it.kind === "task" && uid && r.ownerCanAct && m.threadIds.length) {
    threadTaskId = (await one<{ t: string | null }>(d, `select public.email_find_thread_task($1::uuid, ${arr(2)})::text as t`, [uid, JSON.stringify(m.threadIds)]))?.t ?? null;
    if (threadTaskId) threadCanComment = (await canSee(d, uid, threadTaskId)).c;
  }
  if (it.kind === "re" && uid && r.taskId && r.ownerCanAct) see = await canSee(d, uid, r.taskId);
  if (it.kind === "conv" && r.taskId) {
    const k = (await one<{ k: string | null }>(d, `select public.email_kanbo_user($1)::text as k`, [m.from.address]))?.k ?? null;
    if (k) kanboUser = { id: k, canSee: (await canSee(d, k, r.taskId)).s };
  }
  if (it.kind === "re" && isYours && r.ownerCanAct && !r.repliesOn) return dropped("replies_off", r.taskId);
  const dec: Decision = decide({
    kind: it.kind, fromOk: true, isYours, ownerCanAct: r.ownerCanAct, revoked: r.revoked, trust: m.trust, automated: m.automated,
    canSee: see.s, canComment: see.c, threadTaskId, threadCanComment,
    isParticipant: [...r.participants, ...r.autoParticipants].map((x) => x.toLowerCase()).includes(m.from.address), kanboUser,
  });
  const base = { resendId, messageId: m.messageId, fromAddress: m.from.address, fromName: m.from.name, to: m.to, cc: m.cc, subject: m.subject.slice(0, 300),
    verified: m.trust === "confirmed", auth: m.auth };
  switch (dec.action) {
    case "drop": {
      if (dec.note) await note(d, uid, dec.reason, it.kind === "re" ? r.taskId : null, dec.reason === "not_your_address" && m.trust === "confirmed" ? m.from.address : null);
      return dropped(dec.reason, it.kind === "re" ? r.taskId : null);
    }
    case "task":
    case "task_personal":
      return await makeTask(d, it, m, dec.action === "task_personal", base, background);
    case "comment":
    case "comment_thread":
    case "hold_reply": {
      const task = dec.action === "comment_thread" ? threadTaskId! : r.taskId!;
      if (!(await rate(d, `kanbo:email:comment:hour:${uid}`, 3600, 60)) || !(await rate(d, `kanbo:email:replies:${uid}:${task}`, 86400, 10))) {
        await note(d, uid, "too_many", task, null);
        return dropped("too_many", task);
      }
      const body = capText(m.reply, 10_000);
      if (!body.trim()) { await note(d, uid, "empty", task, null); return dropped("empty", task); }
      if ((await one<{ d: boolean }>(d, `select public.email_reply_duplicate($1::uuid, $2::uuid, $3) as d`, [uid, task, body]))?.d) return dropped("duplicate", task);
      if (dec.action === "hold_reply") {
        await record(d, { ...base, kind: "reply", status: "held", heldReason: "unconfirmed", taskId: task, senderUserId: uid, bodyText: body,
          heldUntil: new Date(d.now() + 14 * 86400_000).toISOString() });
        return { status: "held", reason: "unconfirmed", taskId: task };
      }
      const ws = (await one<{ w: string | null }>(d, `select workspace_id::text as w from public.tasks where id = $1::uuid`, [task]))?.w ?? null;
      let commentId: string;
      try {
        const res = await createCommentWith(ctxFor(d, uid!, ws, `/tasks/${task}/comments`, { body }, { id: task }));
        commentId = String(((await res.json()) as Row).id ?? "");
      } catch (e) {
        const f = e instanceof ApiFail ? e : pgFailure(e);
        if (!f) throw e;
        await note(d, uid, "cant_comment", task, null);
        return dropped("cant_comment", task);
      }
      const msg = await record(d, { ...base, kind: "reply", status: "shown", taskId: task, senderUserId: uid, commentId });
      if (m.hasAttachments) background.push(() => copyFiles(d, { resendId, messageId: msg, taskId: task, uploader: uid!, ws, asPerson: true, trust: m.trust }));
      return { status: "done", reason: dec.action, taskId: task };
    }
    default: {
      // conv-: show / show_unconfirmed / hold
      const conv = r.conversationId!, task = r.taskId!;
      if (!(await rate(d, `kanbo:email:conv:in:${conv}`, 86400, 100))) return dropped("conversation_full", task);
      if (dec.action === "hold" && !(await rate(d, `kanbo:email:conv:held:${conv}`, 86400, 20))) return dropped("too_many_held", task);
      const shown = dec.action !== "hold";
      const msg = await record(d, { ...base, kind: "inbound", status: shown ? "shown" : "held", heldReason: shown ? null : dec.reason,
        taskId: task, conversationId: conv, senderUserId: shown && kanboUser?.canSee ? kanboUser.id : null,   // held: not theirs until confirmed
        bodyText: capText(m.reply || m.text, 50_000), bodyTruncated: (m.reply || m.text).length > 50_000,
        attachmentsPending: m.hasAttachments && (!shown || m.trust === "confirmed"),
        heldUntil: shown ? null : new Date(d.now() + 14 * 86400_000).toISOString() });
      if (shown && m.hasAttachments) {
        background.push(async () => {
          if (m.trust !== "confirmed") { await skipAll(d, resendId, msg, "unconfirmed"); return; }
          const p = await pendingFor(d, msg, r.starterId);
          if (p) await copyFiles(d, { resendId, messageId: msg, taskId: task, uploader: p.uploaderId, ws: r.workspaceId, asPerson: false, trust: "confirmed", conversationId: conv });
        });
      }
      return { status: shown ? "done" : "held", reason: dec.action === "hold" ? dec.reason : dec.action, taskId: task };
    }
  }
}

async function makeTask(d: InboundDeps, it: Item, m: Mail, personalOnly: boolean, base: Row, background: (() => Promise<void>)[]): Promise<Out> {
  const r = it.res;
  const uid = r.userId!;
  if (!(await rate(d, `kanbo:email:task:10m:${uid}`, 600, 15)) || !(await rate(d, `kanbo:email:task:day:${uid}`, 86400, 50))) {
    await note(d, uid, "too_many", null, null);
    return dropped("too_many");
  }
  const title = cleanSubject(m.subject, m.text, m.from.name ?? m.from.address);
  const description = capText(m.text, 20_000);
  let ws: string | null = null, project: string | null = null;
  if (!personalOnly) {
    if (r.placeOk && r.place.workspaceId) { ws = r.place.workspaceId; project = r.place.projectId; }
    else if (!r.placeOk) {
      await note(d, uid, "place_unavailable", null, null);
      await svc(d, `update public.email_prefs set dest_workspace_id = null, dest_project_id = 'p-personal', updated_at = now() where user_id = $1::uuid`, [uid]);
    }
  }
  let taskId: string | null = null;
  if (it.claim === "retry") {
    // a retry after a crash between the write and the log: the task the same person made a moment ago
    taskId = (await one<{ id: string }>(d, `select id::text as id from public.tasks where user_id = $1::uuid and title = $2 and created_at > now() - interval '10 minutes' order by created_at desc limit 1`, [uid, title]))?.id ?? null;
  }
  const create = async (w: string | null, p: string | null) => {
    const b: Row = { title, projectId: w ? p : null, assigneeId: "me" };
    if (description.trim()) b.description = description;
    const res = await createTaskWith(ctxFor(d, uid, w, "/tasks", b));
    return String(((await res.json()) as Row).id ?? "");
  };
  if (!taskId) {
    try {
      taskId = await create(ws, project);
    } catch (e) {
      const f = e instanceof ApiFail ? e : pgFailure(e);
      if (!f || !ws) throw e;
      // the place stopped taking this person's tasks since it was checked: Personal instead
      await note(d, uid, "place_unavailable", null, null);
      ws = null;
      taskId = await create(null, null);
    }
  }
  if (!taskId || !UUID.test(taskId)) throw new Error("no task made");
  const msg = await record(d, { ...base, kind: "original", status: "shown", taskId, senderUserId: uid, bodyText: capText(m.text, 50_000),
    bodyTruncated: m.text.length > 50_000, attachmentsPending: m.hasAttachments });
  if (m.hasAttachments) {
    background.push(() => personalOnly || m.trust !== "confirmed"
      ? skipAll(d, (base.resendId as string), msg, "unconfirmed")
      : copyFiles(d, { resendId: base.resendId as string, messageId: msg, taskId: taskId!, uploader: uid, ws, asPerson: true, trust: m.trust }));
  }
  return { status: "done", reason: personalOnly ? "task_personal" : "task", taskId };
}

// ------------------------------------------------------------ files
export async function pendingFor(d: HasDb, messageId: string, starter: string | null): Promise<{ uploaderId: string; resendId: string; taskId: string } | null> {
  const creator = (await one<{ u: string }>(d, `select t.user_id::text as u from public.task_emails e join public.tasks t on t.id = e.task_id where e.id = $1::uuid`, [messageId]))?.u ?? null;
  for (const who of [starter, creator]) {
    if (!who) continue;
    const p = (await one<{ j: { uploaderId: string; resendId: string; taskId: string } | null }>(d, `select public.email_take_pending($1::uuid, $2::uuid) as j`, [who, messageId]))?.j;
    if (p) return p;
  }
  return null;
}

async function skipAll(d: InboundDeps, resendId: string, messageId: string, reason: SkipReason) {
  const list = d.resend ? await d.resend.listReceivedAttachments(resendId) : null;
  const items = list?.ok ? attachmentList(list.data) : [];
  const skipped: Skipped[] = items.map((a) => ({ name: String(a.filename ?? "file").slice(0, 200), size: Number(a.size) || 0, reason }));
  await svc(d, `select public.email_set_attachments($1::uuid, '{}'::uuid[], '{}'::text[], $2::jsonb)`, [messageId, JSON.stringify(skipped)]);
}

function attachmentList(data: unknown): InAttachment[] {
  const v = data as { data?: unknown } | unknown[];
  const list = Array.isArray(v) ? v : Array.isArray((v as { data?: unknown })?.data) ? (v as { data: unknown[] }).data : [];
  return list as InAttachment[];
}

export interface CopyJob { resendId: string; messageId: string; taskId: string; uploader: string; ws: string | null; asPerson: boolean; trust: Trust; conversationId?: string | null }

/** Copies an email's files onto its task (as the person for their own mail; with the service role for an outsider's). */
export type FileDeps = Pick<InboundDeps, "db" | "resend" | "files" | "newId">;
export async function copyFiles(d: FileDeps, j: CopyJob): Promise<void> {
  if (!d.resend || !d.files) return;
  const list = await d.resend.listReceivedAttachments(j.resendId);
  if (!list.ok) { await svc(d, `select public.email_set_attachments($1::uuid, '{}'::uuid[], '{}'::text[], '[]'::jsonb)`, [j.messageId]); return; }
  let budget = MAX_EMAIL_BYTES;
  if (j.conversationId) {
    const used = (await one<{ n: number }>(d, `select coalesce(sum(a.size), 0)::bigint as n from public.task_emails e join public.attachments a on a.id = any (e.attachment_ids)
                                               where e.conversation_id = $1::uuid and e.created_at > now() - interval '1 day'`, [j.conversationId]))?.n ?? 0;
    budget = Math.max(0, CONVERSATION_DAILY_BYTES - Number(used));
  }
  const pick = pickAttachments(attachmentList(list.data), { trust: j.trust, budgetLeft: budget });
  const ids: string[] = [], paths: string[] = [];
  const skipped = [...pick.skipped];
  for (const k of pick.keep) {
    const got = k.url ? await d.resend.download(k.url, MAX_FILE_BYTES) : { ok: false as const, status: 0, error: "no url" };
    if (!got.ok) { skipped.push({ name: k.name, size: k.size, reason: got.error === "too_big" ? "too_big" : "failed" }); continue; }
    const path = `${j.uploader}/${j.taskId}/${d.newId()}_${k.safeName}`;
    if (!(await d.files.upload(path, got.data, k.contentType))) { skipped.push({ name: k.name, size: k.size, reason: "failed" }); continue; }
    const insert = (tx: Tx) => tx.query<{ id: string }>(
      `insert into public.attachments (task_id, user_id, name, size, mime, path) values ($1::uuid, $2::uuid, $3, $4::bigint, $5, $6) returning id::text as id`,
      [j.taskId, j.uploader, k.name.slice(0, 200), got.data.length, k.contentType, path]);
    try {
      const rows = j.asPerson ? await d.db.withUser({ userId: j.uploader, workspaceId: j.ws }, insert) : await insert(d.db.service);
      if (!rows[0]?.id) throw new Error("no row");
      ids.push(rows[0].id);
      paths.push(path);
    } catch {
      await d.files.remove([path]).catch(() => false);
      skipped.push({ name: k.name, size: k.size, reason: "failed" });
    }
  }
  await svc(d, `select public.email_set_attachments($1::uuid, ${arr(2)}::uuid[], ${arr(3)}, $4::jsonb)`,
    [j.messageId, JSON.stringify(ids), JSON.stringify(paths), JSON.stringify(skipped)]);
}

/** Accepted held mail whose app call never came; then housekeeping at most hourly. */
export async function sweep(d: InboundDeps): Promise<void> {
  const rows = await svc<{ id: string; resend_id: string; task_id: string; c: string | null; s: string | null; w: string | null }>(d,
    `select e.id::text as id, e.resend_id, e.task_id::text as task_id, e.conversation_id::text as c, c.created_by::text as s, c.workspace_id::text as w
       from public.task_emails e left join public.email_conversations c on c.id = e.conversation_id
      where e.kind = 'inbound' and e.status = 'shown' and e.attachments_pending and e.resend_id is not null and e.created_at < now() - interval '10 minutes'
      order by e.created_at limit 5`);
  for (const r of rows) {
    const p = await pendingFor(d, r.id, r.s);
    if (p) await copyFiles(d, { resendId: r.resend_id, messageId: r.id, taskId: r.task_id, uploader: p.uploaderId, ws: r.w, asPerson: false, trust: "confirmed", conversationId: r.c });
    else await svc(d, `update public.task_emails set attachments_pending = false where id = $1::uuid`, [r.id]);
  }
  if (!(await rate(d, "kanbo:email:housekeeping", 3600, 1))) return;
  const out = (await one<{ r: { cleanup?: string[] } }>(d, `select public.email_housekeeping() as r`))?.r;
  const cleanup = (out?.cleanup ?? []).filter((p) => typeof p === "string" && p.length < 500);
  if (cleanup.length && d.files && (await d.files.remove(cleanup))) {
    await svc(d, `select public.email_cleanup_done(${arr(1)})`, [JSON.stringify(cleanup)]);
  }
}
