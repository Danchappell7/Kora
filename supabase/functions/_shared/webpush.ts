// ============================================================
// KANBO — Web Push for Edge Functions (0043 push_subscriptions).
//
// Sends a notification to a browser's push service the standard way, with
// WebCrypto only (no npm dependency):
//   - VAPID (RFC 8292): an ES256 JWT for the push service's origin, signed
//     with the VAPID_PRIVATE_KEY secret, sent as
//     `Authorization: vapid t=<jwt>, k=<public key>`;
//   - message encryption (RFC 8291, aes128gcm per RFC 8188): an ephemeral
//     ECDH P-256 key, HKDF-SHA-256 and AES-128-GCM, one record.
// The payload the service worker (public/sw.js) reads is JSON:
//   { title, body, url: "/?task=<id>" (same-origin path), tag?: "task-<id>", kind? }
//
// Safety: endpoints are browser-supplied URLs, so only the real push
// services are ever contacted (PUSH_HOSTS, https, port 443, no
// redirects); anything else is skipped and its row deleted. A 404/410
// means the browser dropped the subscription: the row is deleted too.
// Missing or malformed VAPID secrets → vapidFromEnv() returns null and
// callers skip push silently (email is unaffected).
//
// Pure module (no Deno globals, no remote imports): vitest runs it under
// Node's WebCrypto — see webpush.test.ts (RFC 8291's own test vector).
// ============================================================

import { canReach, sendToPhone, type PhoneRow, type PushSenders } from "./phonepush.ts";   // (each uses the other, only from inside functions)

/** The slice of a supabase-js client these helpers use (service role). */
// deno-lint-ignore no-explicit-any
export type Db = { from(table: string): any; rpc?(fn: string, args: Record<string, unknown>): any };

export interface PushSubscriptionKeys {
  endpoint: string;
  /** the browser's ECDH P-256 public key, base64url (65 bytes, uncompressed) */
  p256dh: string;
  /** the browser's 16-byte auth secret, base64url */
  auth: string;
}

export interface VapidKeys {
  /** base64url, 65-byte uncompressed P-256 point (the key the browser subscribed with) */
  publicKey: string;
  /** base64url, the 32-byte private scalar */
  privateKey: string;
  /** mailto: or https: contact for the push services */
  subject: string;
}

export type PushMessageKind = "assigned" | "mention" | "comment" | "due" | "test" | "approval" | "kudos" | "update";

export interface PushMessage {
  title: string;
  body: string;
  /** a same-origin path, e.g. "/?task=<id>" */
  url: string;
  /** collapse key: a newer notification with the same tag replaces the older */
  tag?: string;
  kind?: PushMessageKind;
  // for the iPhone and Android app only (phonepush.ts): a browser isn't sent these
  /** instead of `body`, where that has somebody's own words: Apple and Google can read what goes to a phone */
  phoneBody?: string;
  /** the same for `title` */
  phoneTitle?: string;
  /** what its buttons are about */
  task?: string;
  comment?: string;
  /** which buttons it has: a task that's due; something said to them; a task they were given */
  buttons?: "due" | "talk" | "given";
  // (these two go only to an app that has buttons for them: presses, below)
  /** they're asked to approve this, as it was when this was written (approvalAsked.ts) */
  approval?: { id: string; asked: string };
  /** somebody's comment in the CRM, which can be answered */
  crm?: string;
}

export interface SendResult {
  ok: boolean;
  /** HTTP status from the push service (0: not sent) */
  status: number;
  /** the subscription can never work again: delete its row */
  gone: boolean;
  /** why it wasn't sent at all */
  skipped?: "host" | "keys";
  error?: string;
}

export interface SendOptions {
  /** seconds the push service may hold the message for an offline device */
  ttl?: number;
  urgency?: "very-low" | "low" | "normal" | "high";
  /** injected for tests */
  fetch?: typeof fetch;
  timeoutMs?: number;
  /** clock override for tests (ms since epoch) */
  now?: number;
}

/** The push services Kanbo talks to (browsers only ever hand out these). */
export const PUSH_HOSTS: readonly string[] = [
  "fcm.googleapis.com",               // Chrome, Edge on Android, Opera, Samsung Internet
  "updates.push.services.mozilla.com", // Firefox
  "*.push.apple.com",                 // Safari (macOS 13+, iOS/iPadOS 16.4+ Home Screen apps)
  "*.notify.windows.com",             // Edge on Windows
];

/** Biggest plaintext we send (the services accept ~4 KB of ciphertext). */
export const MAX_PAYLOAD_BYTES = 3072;
const RECORD_SIZE = 4096;
const enc = new TextEncoder();

/* ---------------------------- encoding ---------------------------- */

export function b64urlEncode(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** base64url (or plain base64) → bytes; throws on anything else. */
export function b64urlDecode(s: string): Uint8Array {
  const clean = String(s ?? "").trim().replace(/-/g, "+").replace(/_/g, "/").replace(/=+$/, "");
  if (!/^[A-Za-z0-9+/]*$/.test(clean) || clean.length % 4 === 1) throw new Error("not base64url");
  const bin = atob(clean + "===".slice((clean.length + 3) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const concat = (...parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};
/** a standalone ArrayBuffer copy (what WebCrypto's BufferSource wants, in every TS lib) */
const ab = (u: Uint8Array): ArrayBuffer => u.slice().buffer as ArrayBuffer;
const subtle = () => {
  const s = (globalThis.crypto as Crypto | undefined)?.subtle;
  if (!s) throw new Error("WebCrypto is not available");
  return s;
};

/* ---------------------------- endpoints ---------------------------- */

/** Is this a real push service URL (https, default port, an allowlisted host)? */
export function isAllowedPushEndpoint(endpoint: string): boolean {
  if (typeof endpoint !== "string" || endpoint.length > 1000) return false;
  let u: URL;
  try { u = new URL(endpoint); } catch { return false; }
  if (u.protocol !== "https:" || u.username || u.password || (u.port && u.port !== "443")) return false;
  const h = u.hostname.toLowerCase();
  return PUSH_HOSTS.some((p) => (p.startsWith("*.") ? h.endsWith(p.slice(1)) && h.length > p.length - 1 : h === p));
}

/* ------------------------------ VAPID ------------------------------ */

const warned = new Set<string>();
function warnOnce(tag: string, msg: string) {
  if (warned.has(tag)) return;
  warned.add(tag);
  console.warn(`[webpush] ${msg}`);
}

/**
 * The VAPID keys from the function's environment, or null when push isn't
 * set up (any of them missing or malformed). `get` is Deno.env.get.
 * VAPID_SUBJECT falls back to APP_URL when that's an https address.
 */
export function vapidFromEnv(get: (k: string) => string | undefined): VapidKeys | null {
  const publicKey = (get("VAPID_PUBLIC_KEY") ?? "").trim();
  const privateKey = (get("VAPID_PRIVATE_KEY") ?? "").trim();
  const appUrl = (get("APP_URL") ?? "").trim();
  const subject = (get("VAPID_SUBJECT") ?? "").trim() || (/^https:\/\//.test(appUrl) ? appUrl.replace(/\/+$/, "") : "");
  if (!publicKey && !privateKey) return null; // not set up: stay quiet
  if (!publicKey || !privateKey) { warnOnce("half", "VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY must both be set. Push is off."); return null; }
  let pub: Uint8Array, priv: Uint8Array;
  try {
    pub = b64urlDecode(publicKey);
    if (pub.length !== 65 || pub[0] !== 4) throw new Error("public key");
    priv = b64urlDecode(privateKey);
    if (priv.length !== 32) throw new Error("private key");
  } catch (e) {
    warnOnce("shape", `VAPID ${(e as Error).message === "private key" ? "private" : "public"} key isn't a base64url P-256 key. Push is off.`);
    return null;
  }
  if (!/^(mailto:[^\s@]+@[^\s@]+|https:\/\/\S+)$/.test(subject)) {
    warnOnce("subject", "VAPID_SUBJECT must be mailto:you@example.com or an https:// URL. Push is off.");
    return null;
  }
  // canonical unpadded base64url, whatever was pasted (padded or plain base64
  // too): the JWK import and the `k=` header both need exactly that form
  return { publicKey: b64urlEncode(pub), privateKey: b64urlEncode(priv), subject };
}

/** JWK for a P-256 key from its raw base64url parts. */
function p256Jwk(publicKey: string, privateKey?: string): JsonWebKey {
  const pub = b64urlDecode(publicKey);
  if (pub.length !== 65 || pub[0] !== 4) throw new Error("bad P-256 public key");
  const jwk: JsonWebKey = { kty: "EC", crv: "P-256", x: b64urlEncode(pub.slice(1, 33)), y: b64urlEncode(pub.slice(33, 65)), ext: true };
  if (privateKey !== undefined) jwk.d = privateKey.trim();
  return jwk;
}

const signingKeys = new Map<string, Promise<CryptoKey>>();
function signingKey(v: VapidKeys): Promise<CryptoKey> {
  const k = `${v.publicKey}|${v.privateKey}`;
  let p = signingKeys.get(k);
  if (!p) {
    p = subtle().importKey("jwk", p256Jwk(v.publicKey, v.privateKey), { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
    p.catch(() => signingKeys.delete(k));
    signingKeys.set(k, p);
  }
  return p;
}

/**
 * Do the VAPID keys belong together? (Signs a probe with the private key and
 * verifies it with the public one.) Cached per process. A mismatch would make
 * every push service refuse us, so callers skip push instead.
 */
const pairChecks = new Map<string, Promise<boolean>>();
export function vapidKeysMatch(v: VapidKeys): Promise<boolean> {
  const k = `${v.publicKey}|${v.privateKey}`;
  let p = pairChecks.get(k);
  if (!p) {
    p = (async () => {
      try {
        const probe = enc.encode("kanbo-vapid-probe");
        const sig = await subtle().sign({ name: "ECDSA", hash: "SHA-256" }, await signingKey(v), ab(probe));
        const pub = await subtle().importKey("jwk", p256Jwk(v.publicKey), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
        return await subtle().verify({ name: "ECDSA", hash: "SHA-256" }, pub, sig, ab(probe));
      } catch { return false; }
    })();
    pairChecks.set(k, p);
  }
  return p;
}

/** Longest a VAPID token lives (RFC 8292 allows 24 h; Kanbo uses at most 12 h). */
export const VAPID_MAX_TTL_SEC = 12 * 3600;
const jwtCache = new Map<string, { header: string; exp: number }>();

/**
 * `Authorization` for a push to `endpoint`: `vapid t=<ES256 JWT>, k=<public key>`.
 * The JWT's aud is the endpoint's origin, exp is ttlSec (default 1 h, never
 * more than 12 h) ahead, sub is the VAPID subject. Reused while it has more
 * than 5 minutes left.
 */
export async function vapidAuthHeader(endpoint: string, v: VapidKeys, opts: { now?: number; ttlSec?: number } = {}): Promise<string> {
  const now = Math.floor((opts.now ?? Date.now()) / 1000);
  const aud = new URL(endpoint).origin;
  const cacheKey = `${aud}|${v.publicKey}|${v.subject}`;
  const hit = jwtCache.get(cacheKey);
  if (hit && hit.exp - now > 300 && opts.now === undefined) return hit.header;
  const exp = now + Math.max(60, Math.min(opts.ttlSec ?? 3600, VAPID_MAX_TTL_SEC));
  const part = (o: unknown) => b64urlEncode(enc.encode(JSON.stringify(o)));
  const unsigned = `${part({ typ: "JWT", alg: "ES256" })}.${part({ aud, exp, sub: v.subject })}`;
  const sig = new Uint8Array(await subtle().sign({ name: "ECDSA", hash: "SHA-256" }, await signingKey(v), ab(enc.encode(unsigned))));
  const header = `vapid t=${unsigned}.${b64urlEncode(sig)}, k=${v.publicKey}`;
  if (opts.now === undefined) jwtCache.set(cacheKey, { header, exp });
  return header;
}

/* -------------------------- aes128gcm (RFC 8291) -------------------------- */

async function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, bytes: number): Promise<Uint8Array> {
  const key = await subtle().importKey("raw", ab(ikm), "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await subtle().deriveBits({ name: "HKDF", hash: "SHA-256", salt: ab(salt), info: ab(info) }, key, bytes * 8));
}

/** An ECDH P-256 key pair from raw base64url parts (tests use RFC 8291's). */
export async function importEcdhKeyPair(publicKey: string, privateKey: string): Promise<{ privateKey: CryptoKey; publicKey: Uint8Array }> {
  const priv = await subtle().importKey("jwk", p256Jwk(publicKey, privateKey), { name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
  return { privateKey: priv, publicKey: b64urlDecode(publicKey) };
}

/**
 * Encrypt `plaintext` for one subscription (RFC 8291 + RFC 8188 aes128gcm,
 * one record, no padding). Returns the request body: salt(16) · rs(4) ·
 * idlen(1) · our ephemeral public key(65) · ciphertext. `salt` and
 * `localKey` are for tests; normally both are fresh per message.
 */
export async function encryptPayload(
  plaintext: Uint8Array,
  p256dh: string,
  authSecret: string,
  opts: { salt?: Uint8Array; localKey?: { privateKey: CryptoKey; publicKey: Uint8Array } } = {},
): Promise<Uint8Array> {
  const uaPublic = b64urlDecode(p256dh);
  const auth = b64urlDecode(authSecret);
  if (uaPublic.length !== 65 || uaPublic[0] !== 4) throw new Error("bad p256dh");
  if (auth.length < 16) throw new Error("bad auth secret");
  if (plaintext.length > RECORD_SIZE - 86 - 17) throw new Error("payload too large");

  let local = opts.localKey;
  if (!local) {
    const pair = await subtle().generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]) as CryptoKeyPair;
    local = { privateKey: pair.privateKey, publicKey: new Uint8Array(await subtle().exportKey("raw", pair.publicKey)) };
  }
  const salt = opts.salt ?? globalThis.crypto.getRandomValues(new Uint8Array(16));
  if (salt.length !== 16) throw new Error("salt must be 16 bytes");

  const uaKey = await subtle().importKey("raw", ab(uaPublic), { name: "ECDH", namedCurve: "P-256" }, false, []);
  const ecdhSecret = new Uint8Array(await subtle().deriveBits({ name: "ECDH", public: uaKey } as EcdhKeyDeriveParams, local.privateKey, 256));
  // IKM = HKDF(auth_secret, ecdh_secret, "WebPush: info" 0x00 ua_public as_public, 32)
  const keyInfo = concat(enc.encode("WebPush: info\0"), uaPublic, local.publicKey);
  const ikm = await hkdf(auth, ecdhSecret, keyInfo, 32);
  const cek = await hkdf(salt, ikm, enc.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, enc.encode("Content-Encoding: nonce\0"), 12);

  const aes = await subtle().importKey("raw", ab(cek), "AES-GCM", false, ["encrypt"]);
  // the last (only) record ends with the 0x02 delimiter
  const record = concat(plaintext, new Uint8Array([2]));
  const cipher = new Uint8Array(await subtle().encrypt({ name: "AES-GCM", iv: ab(nonce), tagLength: 128 }, aes, ab(record)));

  const header = new Uint8Array(16 + 4 + 1 + local.publicKey.length);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, RECORD_SIZE);
  header[20] = local.publicKey.length;
  header.set(local.publicKey, 21);
  return concat(header, cipher);
}

/* ---------------------------- messages ---------------------------- */

export const oneLine = (s: unknown, max: number): string => {
  const t = String(s ?? "").replace(/\s+/g, " ").trim();
  return t.length > max ? t.slice(0, max - 1).trimEnd() + "…" : t;
};
/** A same-origin path, or "/" for anything else (no scheme, no //host). */
export function safePushPath(url: string): string {
  const u = String(url ?? "");
  return u.startsWith("/") && !u.startsWith("//") && !u.startsWith("/\\") && !/[\s\0]/.test(u) ? u.slice(0, 500) : "/";
}

/** The JSON bytes for a message, trimmed (body first, then title) to MAX_PAYLOAD_BYTES. */
export function encodePushMessage(m: PushMessage): Uint8Array {
  let title = oneLine(m.title, 120) || "Kanbo";
  let body = oneLine(m.body, 300);
  const pack = () => {
    const o: Record<string, string> = { title, body, url: safePushPath(m.url) };
    if (m.tag) o.tag = oneLine(m.tag, 120);
    if (m.kind) o.kind = m.kind;
    return enc.encode(JSON.stringify(o));
  };
  let out = pack();
  while (out.length > MAX_PAYLOAD_BYTES && body.length > 1) { body = oneLine(body, Math.floor(body.length * 0.8)); out = pack(); }
  while (out.length > MAX_PAYLOAD_BYTES && title.length > 1) { title = oneLine(title, Math.floor(title.length * 0.8)); out = pack(); }
  return out;
}

/** Where a notice about a task opens: at the comment it's about, when it's about one. */
export const taskPage = (taskId: string, commentId?: string | null): string =>
  `/?task=${encodeURIComponent(taskId)}${commentId ? `&comment=${encodeURIComponent(commentId)}` : ""}`;

/** assigned / mention / comment: who did it, on which task, a link to it. */
export function taskEventPush(kind: "assigned" | "mention" | "comment", actorName: string, taskTitle: string, taskId: string, commentId?: string | null): PushMessage {
  const who = oneLine(actorName, 60) || "Someone";
  const title = kind === "assigned" ? `${who} assigned you a task` : kind === "mention" ? `${who} mentioned you` : `${who} commented`;
  return { title, body: oneLine(taskTitle, 200) || "A task", url: taskPage(taskId, commentId), tag: `task-${taskId}`, kind,
    task: taskId, ...(commentId ? { comment: commentId } : {}), buttons: kind === "assigned" ? "given" : "talk" };
}

/** The morning nudge: what's due today and what's overdue (oldest first). */
export function dueDigestPush(tasks: { title: string | null; due_date: string }[], today: string): PushMessage {
  const sorted = [...tasks].sort((a, b) => a.due_date.localeCompare(b.due_date));
  const overdue = sorted.filter((t) => t.due_date < today).length;
  const dueToday = sorted.length - overdue;
  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
  const title = overdue && dueToday ? `${dueToday} due today, ${overdue} overdue`
    : overdue ? `${plural(overdue, "task")} overdue`
    : `${plural(dueToday, "task")} due today`;
  const names = sorted.slice(0, 3).map((t) => oneLine(t.title || "Untitled task", 60));
  const more = sorted.length > 3 ? ` and ${sorted.length - 3} more` : "";
  return { title, body: names.join(" · ") + more, url: "/today", tag: `due-${today}`, kind: "due" };
}

/** Settings › Notifications › Send a test notification. */
export const TEST_PUSH: PushMessage = {
  title: "Notifications are on",
  body: "This is how Kanbo will let you know when something needs you.",
  url: "/today",
  tag: "kanbo-test",
  kind: "test",
};

/* ------------------------------ sending ------------------------------ */

/** POST one encrypted message to one subscription. Never throws. */
export async function sendWebPush(sub: PushSubscriptionKeys, message: PushMessage, vapid: VapidKeys, opts: SendOptions = {}): Promise<SendResult> {
  if (!isAllowedPushEndpoint(sub.endpoint)) return { ok: false, status: 0, gone: true, skipped: "host" };
  let body: Uint8Array;
  try {
    body = await encryptPayload(encodePushMessage(message), sub.p256dh, sub.auth);
  } catch (e) {
    // unusable keys: this subscription can never be delivered to
    return { ok: false, status: 0, gone: true, skipped: "keys", error: String((e as Error)?.message ?? e) };
  }
  const doFetch = opts.fetch ?? fetch;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), opts.timeoutMs ?? 10_000);
  try {
    const res = await doFetch(sub.endpoint, {
      method: "POST",
      redirect: "manual",
      signal: ctl.signal,
      headers: {
        Authorization: await vapidAuthHeader(sub.endpoint, vapid, { now: opts.now }),
        "Content-Encoding": "aes128gcm",
        "Content-Type": "application/octet-stream",
        TTL: String(Math.max(0, Math.floor(opts.ttl ?? 86_400))),
        Urgency: opts.urgency ?? "normal",
      },
      body: ab(body),
    });
    const status = res.status;
    let detail = "";
    try { detail = (await res.text()).slice(0, 200); } catch { /* drained */ }
    const ok = status >= 200 && status < 300;
    if (!ok && status !== 404 && status !== 410) console.warn(`[webpush] ${new URL(sub.endpoint).hostname} answered ${status} ${detail}`);
    return { ok, status, gone: status === 404 || status === 410, ...(ok ? {} : { error: detail || `HTTP ${status}` }) };
  } catch (e) {
    return { ok: false, status: 0, gone: false, error: String((e as Error)?.message ?? e) };
  } finally {
    clearTimeout(timer);
  }
}

export interface PushRunResult {
  /** subscriptions found for the person */
  total: number;
  /** delivered to the push service */
  sent: number;
  /** not delivered this time (kept) */
  failed: number;
  /** deleted: gone (404/410), unusable keys or not a push service */
  pruned: number;
  /** true when `allow` said no (already pushed about this) */
  skipped?: boolean;
  /** the person's devices couldn't be read (a database error, not "no devices"): a caller treats it as a
   *  failed send, so a queued notice is tried again rather than recorded as sent */
  readFailed?: boolean;
}

/* ---------- notify's guard rails for event pushes ---------- */

/** How recent an event must be for notify to push about it (the app calls
 *  notify straight after the save), and how long one event is remembered. */
export const PUSH_EVENT_WINDOW_SEC = 600;

/** A task_events row (0038; written only by the database's own trigger). */
export interface AssigneeEvent { id: string; actor_id: string | null; new_value: string | null; created_at: string }

/**
 * Proof that `actorId` really did just give this task to its current
 * assignee, so an "assigned" push can't be fired at will by naming people:
 * a task_events row from the last 10 minutes (the trigger records who changed
 * the assignee; clients can't write it), or the actor created the task,
 * already assigned, in the last 10 minutes. Returns a key naming that event
 * (notify pushes once per recipient per event), or null: no push.
 */
export function assignmentEventKey(
  task: { id: string; user_id: string | null; assignee_id: string | null; created_at?: string | null },
  events: readonly AssigneeEvent[],
  actorId: string,
  now = Date.now(),
): string | null {
  const assignee = String(task.assignee_id ?? "");
  if (!assignee || assignee === actorId) return null;
  const fresh = (iso: string | null | undefined) => {
    const t = Date.parse(String(iso ?? ""));
    return Number.isFinite(t) && t <= now + 60_000 && now - t <= PUSH_EVENT_WINDOW_SEC * 1000;
  };
  const ev = events
    .filter((e) => e.actor_id === actorId && e.new_value === assignee && fresh(e.created_at))
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0];
  if (ev) return `ev:${ev.id}`;
  if (task.user_id === actorId && fresh(task.created_at)) return `new:${task.id}`;
  return null;
}

/**
 * The rate_limits keys (with windows) an event push must get past for one
 * recipient: once per event (a replayed notify call alerts nobody again),
 * and at most once a minute per task and kind (a burst of real comments is
 * one alert). The caller adds its KEY_PREFIX.
 */
export function pushOnceKeys(recipientId: string, taskId: string, kind: string, eventKey: string): { key: string; windowSec: number }[] {
  return [
    { key: `push:${recipientId}:${eventKey}`, windowSec: PUSH_EVENT_WINDOW_SEC + 60 },
    { key: `push:${recipientId}:${taskId}:${kind}`, windowSec: 60 },
  ];
}

const isMissing = (err: unknown) => {
  const code = String((err as { code?: string })?.code ?? "");
  const msg = String((err as { message?: string })?.message ?? err);
  return code === "42P01" || code === "PGRST205" || /does not exist|schema cache/i.test(msg);
};

type WebRow = { id: string } & PushSubscriptionKeys;
type Read<T> = { rows: T[]; failed?: boolean };

/** The browsers they've switched notifications on in (or just the one with `endpoint`). */
async function browsersOf(db: Db, userId: string, vapid: VapidKeys, endpoint?: string): Promise<Read<WebRow>> {
  if (!(await vapidKeysMatch(vapid))) {
    warnOnce("pair", "VAPID_PRIVATE_KEY doesn't match VAPID_PUBLIC_KEY. Push to browsers is off until they're a pair.");
    return { rows: [] };
  }
  let q = db.from("push_subscriptions").select("id,endpoint,p256dh,auth").eq("user_id", userId);
  if (endpoint) q = q.eq("endpoint", endpoint);
  const { data, error } = await q.order("created_at", { ascending: false }).limit(20);
  if (!error) return { rows: (data ?? []) as WebRow[] };
  if (isMissing(error)) { warnOnce("missing", "push_subscriptions not found — run migration 0043. Push to browsers is off until then."); return { rows: [] }; }
  console.warn("[webpush] couldn't read subscriptions:", String(error?.message ?? error));
  return { rows: [], failed: true };
}
/** Their phones with the app on them, with notifications on (0065; before it there are none). */
async function phonesOf(db: Db, userId: string, device?: string): Promise<Read<PhoneRow>> {
  if (!db.rpc) return { rows: [] };
  const { data, error } = await db.rpc("app_devices_to_push", { p_user: userId });
  if (!error) return { rows: ((data ?? []) as PhoneRow[]).filter((r) => !device || r.id === device) };
  if (isMissing(error) || (error as { code?: string }).code === "PGRST202") return { rows: [] };
  console.warn("[webpush] couldn't read phones:", String(error?.message ?? error));
  return { rows: [], failed: true };
}
/** Which of them have the app that knows "Approve", "Add to Today" and a reply in the CRM: it says so behind its version ("1.1+press",
 *  src/lib/phoneNotices.ts). Asked only for a notice that could have one of those; any other app, and one that can't be asked about, gets what it always got. */
async function presses(db: Db, userId: string, m: PushMessage, rows: PhoneRow[]): Promise<PhoneRow[]> {
  if (!rows.length || !(m.approval || m.crm || m.buttons === "given")) return rows;
  try {
    const { data } = await db.from("app_devices").select("id,app_version").eq("user_id", userId);
    const know = new Set(((data ?? []) as { id: string; app_version: string | null }[]).filter((r) => /\+press(?![\w-])/.test(r.app_version ?? "")).map((r) => r.id));
    return rows.map((r) => (know.has(r.id) ? { ...r, press: true } : r));
  } catch { return rows; }
}
/**
 * Push `message` to every browser and phone `userId` has switched on (or
 * just the one with `endpoint` or `device`), noting the ones that worked and
 * letting go of addresses that never will again. Fails soft: without 0043 or
 * 0065, or a part of `senders`, that kind gets nothing and the rest does.
 * (A phone with both the website's notifications and the app's gets two: we
 * can't tell it from a second phone, which would hear nothing. The app offers
 * to switch the website's off.)
 */
export async function pushToUser(
  db: Db, userId: string, message: PushMessage, senders: PushSenders,
  opts: SendOptions & {
    /** one browser */ endpoint?: string;
    /** one phone (its row) */ device?: string;
    /** asked once the person has at least one device, just before sending;
     *  false sends nothing (notify's per-recipient de-duplication) */
    allow?: () => Promise<boolean>;
  } = {},
): Promise<PushRunResult> {
  const out: PushRunResult = { total: 0, sent: 0, failed: 0, pruned: 0 };
  const vapid = opts.device ? null : senders.vapid, toPhones = !opts.endpoint && !!(senders.apns || senders.fcm);
  const [web, app] = await Promise.all([vapid ? browsersOf(db, userId, vapid, opts.endpoint) : { rows: [] } as Read<WebRow>, toPhones ? phonesOf(db, userId, opts.device) : { rows: [] } as Read<PhoneRow>]);
  const phones = app.rows.filter((r) => canReach(r, senders)), subs = web.rows;
  out.total = subs.length + phones.length;
  const unread = web.failed || app.failed;
  if (!out.total) return unread ? { ...out, readFailed: true } : out;
  if (opts.allow) {
    let go = false;
    try { go = await opts.allow(); } catch { go = false; }
    if (!go) return { ...out, skipped: true };
  }
  const known = await presses(db, userId, message, phones);
  const nowIso = new Date(opts.now ?? Date.now()).toISOString();
  const toPhone = async (p: PhoneRow) => {
    const r = await sendToPhone(p, userId, message, senders, opts);
    // (only a note: it never undoes a notice that has gone)
    const note = async (patch: Record<string, unknown>) => { try { await db.from("app_devices").update(patch).eq("id", p.id).eq("handle", p.handle); } catch { /* next time */ } };
    if (r.outcome === "sent") { out.sent++; await note({ push_ok_at: nowIso }); return; }
    // (Apple says since when: an address the app has given us again after that is a good one)
    if (r.outcome !== "dead" || (r.since && Date.parse(p.seen_at) > r.since)) { out.failed++; return; }
    out.pruned++;
    // the row stays: it holds the phone's key. The app gives its address again when it's next opened
    await note({ handle: null, handle_kind: null });
  };
  await Promise.all([...known.map(toPhone), ...subs.map(async (s) => {
    if (!vapid) return;
    const r = await sendWebPush(s, message, vapid, opts);
    if (r.ok) {
      out.sent++;
      await db.from("push_subscriptions").update({ last_ok_at: nowIso }).eq("id", s.id).then(() => {}, () => {});
    } else if (r.gone) {
      out.pruned++;
      await db.from("push_subscriptions").delete().eq("id", s.id).then(() => {}, () => {});
    } else {
      out.failed++;
    }
  })]);
  // (one kind couldn't be read: only tried again where nothing got through, or a browser would ring twice)
  return unread && !out.sent ? { ...out, readFailed: true } : out;
}

/* ---------- daily-reminders' morning digest ---------- */

/** What happened to one person's morning digest push. */
export type DigestPushOutcome = "sent" | "no-device" | "already" | "not-delivered";

/**
 * The morning digest push for one person, at most once a day. Their devices
 * are read for them alone (pushToUser: at most 20, newest first), so however
 * many rows anyone else has, nobody is crowded out of a shared read.
 * `claim` takes the day's slot and is asked only once the person has a
 * device, so someone without push costs one small read and no write.
 * `unclaim` frees the slot when nothing reached a device (or it threw), so a
 * re-run today may try again.
 */
export async function pushDueDigest(
  db: Db, userId: string, tasks: { title: string | null; due_date: string }[], today: string, senders: PushSenders,
  slot: { claim: () => Promise<boolean>; unclaim: () => Promise<void> },
  opts: SendOptions = {},
): Promise<DigestPushOutcome> {
  let claimed = false;
  try {
    const r = await pushToUser(db, userId, dueDigestPush(tasks, today), senders, {
      ttl: 12 * 3600, ...opts, // a phone that's off still gets it this morning
      allow: async () => (claimed = await slot.claim()),
    });
    if (r.sent > 0) return "sent";
    if (r.total === 0 && !r.readFailed) return "no-device";
    if (r.skipped) return "already";
  } catch (e) {
    console.error("[webpush] digest:", String((e as Error)?.message ?? e));
  }
  if (claimed) await slot.unclaim().catch(() => {});
  return "not-delivered";
}
