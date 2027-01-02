// ============================================================
// KANBO — notices to the iPhone and Android app (0065 app_devices).
//
// An iPhone's go straight to Apple (APNs), an Android phone's through
// Google's FCM, with WebCrypto only (no package):
//   - Apple: an ES256 token from our .p8 key, used again for 40 minutes
//     (Apple refuses one older than an hour, and one renewed more than
//     once in 20 minutes);
//   - Google: the service account's RS256 signature, exchanged for an
//     access token that's used until just before it runs out.
//
// Both of them can read what we send, so other people's words (a comment,
// the note in kudos) never go: a message with somebody's words in its body
// brings `phoneBody` for here. On a phone whose owner has switched names and
// titles off, a notice only says that there's something.
//
// Off until it's switched on: without its secret (APPLE_PUSH_KEY,
// FCM_SERVICE_ACCOUNT), or our team at Apple (appIds.ts), that kind of phone
// is skipped, and browsers get theirs as before (webpush.ts).
//
// Pure module (no Deno globals, no remote imports): phonepush.test.ts runs
// it under Node's WebCrypto.
// ============================================================
import { APP_IDS, type AppIds } from "./appIds.ts";
import { b64urlDecode, b64urlEncode, oneLine, safePushPath, vapidFromEnv, type PushMessage, type SendOptions, type VapidKeys } from "./webpush.ts";

/** One of Apple's .p8 keys. */
export interface SigningKey { keyId: string; /** PKCS#8, base64 */ der: string }
export interface ApnsKeys { teamId: string; /** the app's bundle id */ topic: string; production: SigningKey | null; /** builds made by Xcode only */ sandbox: SigningKey | null }
export interface FcmKey { projectId: string; clientEmail: string; der: string }
/** Everything notices can go through. A part that isn't set up is null. */
export interface PushSenders { vapid: VapidKeys | null; apns: ApnsKeys | null; fcm: FcmKey | null }

/** One phone, as app_devices_to_push (0065) gives it. */
export interface PhoneRow {
  id: string; platform: "ios" | "android";
  /** where Apple or Google deliver, and which of the ways to say so */ handle: string; handle_kind: "apns" | "fcm" | "fid";
  handle_env: "production" | "sandbox";
  /** false: no names or titles on this phone's lock screen */ details: boolean;
  seen_at: string; /** the number on the icon */ badge: number;
  /** its app knows the newer buttons (webpush.ts) */ press?: boolean;
}
/** dead: this address will never work again. later: busy, or no answer. settings: our keys or ids are wrong. refused: our mistake in the message. off: that kind of phone isn't set up. */
export type PhoneOutcome = "sent" | "dead" | "later" | "settings" | "refused" | "off";
export interface PhoneResult { outcome: PhoneOutcome; status: number; reason?: string; /** Apple: the address has been dead since then (ms) */ since?: number }

const enc = new TextEncoder();
const subtle = () => globalThis.crypto.subtle;
const buf = (u: Uint8Array): ArrayBuffer => u.slice().buffer as ArrayBuffer;
const warned = new Set<string>();
const warnOnce = (tag: string, msg: string) => { if (!warned.has(tag)) { warned.add(tag); console.warn(`[phonepush] ${msg}`); } };
/** (tests) */ export const forgetPhonePush = (): void => { warned.clear(); tokens.clear(); };

/* ---------- the secrets ---------- */

/** The key itself out of a PEM block: base64 without its first and last line. */
const derOf = (pem: string): string => {
  const m = /-----BEGIN PRIVATE KEY-----([\s\S]+?)-----END PRIVATE KEY-----/.exec(pem), der = (m?.[1] ?? "").replace(/\s+/g, "");
  if (der.length < 100 || !/^[A-Za-z0-9+/]+=*$/.test(der)) throw new Error("no private key in it");
  return der;
};
const text = (b64: string) => new TextDecoder().decode(b64urlDecode(b64.replace(/\s+/g, "")));

/** One of Apple's keys out of a secret: "<key id>.<the .p8 as base64>". `off`: what doesn't work without it, for the log. */
export function appleKey(name: string, raw: string | undefined, off = "iPhones get nothing until it is."): SigningKey | null {
  const v = (raw ?? "").trim();
  if (!v) return null;
  try {
    const dot = v.indexOf("."), keyId = v.slice(0, dot).trim();
    if (!/^[A-Z0-9]{10}$/.test(keyId)) throw new Error("it doesn't start with the key's id");
    return { keyId, der: derOf(text(v.slice(dot + 1))) };
  } catch (e) { warnOnce(name, `${name} can't be read: ${(e as Error).message}. It should be the key's id, a dot, and the .p8 file as base64. ${off}`); return null; }
}
function googleKey(raw: string | undefined): FcmKey | null {
  const v = (raw ?? "").trim();
  if (!v) return null;
  try {
    const o = JSON.parse(v.startsWith("{") ? v : text(v)) as Record<string, unknown>;
    const projectId = String(o.project_id ?? ""), clientEmail = String(o.client_email ?? "");
    if (!/^[a-z0-9-]{4,40}$/.test(projectId) || !/^[^\s@]+@[^\s@]+$/.test(clientEmail)) throw new Error("no project or account in it");
    return { projectId, clientEmail, der: derOf(String(o.private_key ?? "")) };
  } catch (e) { warnOnce("FCM", `FCM_SERVICE_ACCOUNT can't be read: ${e instanceof SyntaxError ? "it isn't the JSON file" : (e as Error).message}. Android phones get nothing until it is.`); return null; }
}

/** What's set up, from the function's secrets. Null when nothing is. `get` is Deno.env.get. Never throws, and never logs a secret. */
export function sendersFromEnv(get: (name: string) => string | undefined, ids: Pick<AppIds, "team" | "bundle"> = APP_IDS): PushSenders | null {
  const vapid = vapidFromEnv(get), fcm = googleKey(get("FCM_SERVICE_ACCOUNT"));
  const production = appleKey("APPLE_PUSH_KEY", get("APPLE_PUSH_KEY")), sandbox = appleKey("APPLE_PUSH_KEY_SANDBOX", get("APPLE_PUSH_KEY_SANDBOX"));
  let apns: ApnsKeys | null = null;
  if (production || sandbox) {
    if (/^[A-Z0-9]{10}$/.test(ids.team)) apns = { teamId: ids.team, topic: ids.bundle, production, sandbox };
    else warnOnce("team", "APPLE_PUSH_KEY is set, but our team at Apple isn't in _shared/appIds.ts. iPhones get nothing until it is.");
  }
  return vapid || apns || fcm ? { vapid, apns, fcm } : null;
}

/* ---------- tokens ---------- */

const tokens = new Map<string, { token: string; made: number; until: number }>();
const part = (o: unknown) => b64urlEncode(enc.encode(JSON.stringify(o)));

/** A token signed with one of Apple's keys (ES256). */
export async function appleToken(k: SigningKey, claims: Record<string, unknown>): Promise<string> {
  const key = await subtle().importKey("pkcs8", buf(b64urlDecode(k.der)), { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const unsigned = `${part({ alg: "ES256", kid: k.keyId, typ: "JWT" })}.${part(claims)}`;
  return `${unsigned}.${b64urlEncode(new Uint8Array(await subtle().sign({ name: "ECDSA", hash: "SHA-256" }, key, buf(enc.encode(unsigned)))))}`;
}

/** Apple's: used for 40 minutes. `afresh`: Apple has just said that ours is too old. */
export async function apnsToken(k: SigningKey, teamId: string, now = Date.now(), afresh = false): Promise<string> {
  const id = `apns|${teamId}|${k.keyId}`, had = tokens.get(id);
  // (however often it's asked for: Apple refuses a token renewed more than once in 20 minutes)
  if (had && now < (afresh ? had.made + 20 * 60_000 : had.until) && now >= had.made) return had.token;
  const token = await appleToken(k, { iss: teamId, iat: Math.floor(now / 1000) });
  tokens.set(id, { token, made: now, until: now + 40 * 60_000 });
  return token;
}

const GOOGLE = "https://oauth2.googleapis.com/token";
class TokenRefused extends Error { constructor(readonly status: number, message: string) { super(message); } }
/** Google's: used until five minutes before it runs out. */
export async function fcmToken(k: FcmKey, f: typeof fetch = fetch, now = Date.now(), signal?: AbortSignal): Promise<string> {
  const id = `fcm|${k.clientEmail}`, had = tokens.get(id);
  if (had && now < had.until && now >= had.made) return had.token;
  const key = await subtle().importKey("pkcs8", buf(b64urlDecode(k.der)), { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const iat = Math.floor(now / 1000);
  const unsigned = `${part({ alg: "RS256", typ: "JWT" })}.${part({ iss: k.clientEmail, scope: "https://www.googleapis.com/auth/firebase.messaging", aud: GOOGLE, iat, exp: iat + 3600 })}`;
  const assertion = `${unsigned}.${b64urlEncode(new Uint8Array(await subtle().sign("RSASSA-PKCS1-v1_5", key, buf(enc.encode(unsigned)))))}`;
  const res = await f(GOOGLE, { method: "POST", redirect: "manual", signal, headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }).toString() });
  const o = await res.json().catch(() => ({})) as { access_token?: unknown; expires_in?: unknown; error?: unknown };
  if (!res.ok || typeof o.access_token !== "string") throw new TokenRefused(res.status, `Google gave no token: ${oneLine(o.error ?? `HTTP ${res.status}`, 80)}`);
  tokens.set(id, { token: o.access_token, made: now, until: now + (Math.max(60, Number(o.expires_in) || 3600) - 300) * 1000 });
  return o.access_token;
}

/* ---------- what a phone shows ---------- */

/** A task's own notice is one pile on the phone, a CRM's another; anything else goes by its tag. */
const pileOf = (m: PushMessage): string => {
  const at = new URL(safePushPath(m.url), "https://x.invalid"), task = m.task ?? at.searchParams.get("task"), ws = at.searchParams.get("ws");
  return oneLine(task ? `task-${task}` : at.pathname.startsWith("/crm") ? `crm-${ws ?? "all"}` : m.tag ?? "kanbo", 100);
};
/** Android's four switches (the app makes them): what people say to them, their tasks, the day, the CRM. */
const channelOf = (m: PushMessage): "people" | "tasks" | "today" | "crm" =>
  safePushPath(m.url).startsWith("/crm") ? "crm" : m.kind === "due" ? "today" : m.kind === "assigned" || m.kind === "comment" || m.kind === "update" ? "tasks" : "people";

/** The words on this phone: no names or titles where they're switched off, and never somebody's own words. */
export function phoneWords(m: PushMessage, details: boolean): { title: string; body: string } {
  if (!details && m.kind !== "test") return { title: "Kanbo", body: m.kind === "due" ? (m.task ? "A task is due" : "Some of your tasks are due") : channelOf(m) === "crm" ? "Something new in your CRM" : "Something new in your Inbox" };
  return { title: oneLine(m.phoneTitle ?? m.title, 120) || "Kanbo", body: oneLine(m.phoneBody ?? m.body, 240) };
}
/** Apple and Google take 4 KB: the words are cut until it fits (they're never that long; an odd alphabet can be). */
function fitted<T>(words: { title: string; body: string }, make: (w: { title: string; body: string }) => T): string {
  let w = words, out = JSON.stringify(make(w));
  while (enc.encode(out).length > 3900 && w.title.length + w.body.length > 4) {
    w = { title: oneLine(w.title, Math.max(2, Math.floor(w.title.length * 0.8))), body: oneLine(w.body, Math.max(2, Math.floor(w.body.length * 0.8))) };
    out = JSON.stringify(make(w));
  }
  return out;
}
const cutBytes = (s: string, most: number): string => { let t = s; while (enc.encode(t).length > most) t = t.slice(0, -1); return t; };
const count = (n: unknown) => Math.max(0, Math.min(999, Math.floor(Number(n) || 0)));
/**
 * The buttons under it, and what they need. The newer ones only where the app knows them; an older one gets what it always got.
 * "Approve" never where names and titles are switched off: nobody approves what they can't see.
 */
const pressOf = (row: PhoneRow, m: PushMessage): { buttons?: string; needs: Record<string, string> } =>
  row.press && m.approval && row.details ? { buttons: "approve", needs: { approval: m.approval.id, asked: m.approval.asked } }
    : row.press && m.crm ? { buttons: "answer", needs: { crm: m.crm } }
    : { buttons: row.press && m.buttons === "given" ? "today" : m.buttons, needs: {} };
/** `user`: whose notice it is. A phone that somebody else has signed in on since shows nothing. */
const about = (userId: string, m: PushMessage): Record<string, string> => ({
  url: safePushPath(m.url), user: userId, ...(m.kind ? { kind: m.kind } : {}), ...(m.task ? { task: m.task } : {}), ...(m.comment ? { comment: m.comment } : {}),
});

export function apnsRequest(row: PhoneRow, userId: string, m: PushMessage, topic: string, o: SendOptions = {}): { url: string; headers: Record<string, string>; body: string } {
  const now = Math.floor((o.now ?? Date.now()) / 1000), ttl = Math.max(0, Math.floor(o.ttl ?? 86_400)), { buttons, needs } = pressOf(row, m);
  return {
    url: `https://${row.handle_env === "sandbox" ? "api.sandbox" : "api"}.push.apple.com/3/device/${encodeURIComponent(row.handle)}`,
    headers: {
      "apns-topic": topic, "apns-push-type": "alert", "apns-priority": o.urgency === "low" || o.urgency === "very-low" ? "5" : "10", "apns-expiration": String(now + ttl),
      ...(m.tag ? { "apns-collapse-id": cutBytes(m.tag.replace(/[^\x21-\x7e]/g, ""), 64) } : {}),
    },
    body: fitted(phoneWords(m, row.details), (alert) => ({
      aps: { alert, badge: count(row.badge), sound: "default", "thread-id": pileOf(m), ...(buttons ? { category: buttons } : {}), ...(buttons === "due" ? { "interruption-level": "time-sensitive" } : {}) },
      ...about(userId, m), ...needs,
    })),
  };
}
/** Data only, whatever the kind: the app draws it (FirebaseMessagingService), so it can have buttons, stay off a locked screen, and be silent where somebody else has signed in. */
export function fcmRequest(row: PhoneRow, userId: string, m: PushMessage, projectId: string, o: SendOptions = {}): { url: string; body: string } {
  const { buttons, needs } = pressOf(row, m);
  return {
    url: `https://fcm.googleapis.com/v1/projects/${projectId}/messages:send`,
    body: fitted(phoneWords(m, row.details), (w) => ({ message: {
      [row.handle_kind === "fid" ? "fid" : "token"]: row.handle,
      data: { ...w, ...about(userId, m), ...needs, tag: oneLine(m.tag ?? "kanbo", 120), pile: pileOf(m), channel: channelOf(m), count: String(Math.max(1, count(row.badge))), ...(buttons ? { buttons } : {}) },
      android: { priority: o.urgency === "low" || o.urgency === "very-low" ? "NORMAL" : "HIGH", ttl: `${Math.max(0, Math.floor(o.ttl ?? 86_400))}s` },
    } })),
  };
}

/* ---------- what they answer ---------- */

const json = (body: string): Record<string, unknown> => { try { const o = JSON.parse(body); return o && typeof o === "object" ? o : {}; } catch { return {}; } };

export function readApns(status: number, body: string): PhoneResult {
  if (status === 200) return { outcome: "sent", status };
  const o = json(body), reason = oneLine(o.reason ?? `HTTP ${status}`, 60);
  if (status === 410) return { outcome: "dead", status, reason, ...(Number(o.timestamp) > 0 ? { since: Number(o.timestamp) } : {}) };
  if (status === 400 && reason === "BadDeviceToken") return { outcome: "dead", status, reason };
  if (status === 403 || (status === 400 && /^(DeviceTokenNotForTopic|BadTopic|MissingTopic|TopicDisallowed)$/.test(reason))) return { outcome: "settings", status, reason };
  if (status === 429 || status >= 500 || status === 0) return { outcome: "later", status, reason };
  return { outcome: "refused", status, reason };
}
export function readFcm(status: number, body: string): PhoneResult {
  if (status === 200) return { outcome: "sent", status };
  const e = (json(body).error ?? {}) as { status?: unknown; message?: unknown; details?: unknown };
  const code = Array.isArray(e.details) ? (e.details as { errorCode?: unknown }[]).map((d) => d?.errorCode).find((c) => typeof c === "string") as string | undefined : undefined;
  const reason = oneLine(code ?? e.status ?? `HTTP ${status}`, 60), said = String(e.message ?? "");
  if (code === "UNREGISTERED" || status === 404) return { outcome: "dead", status, reason };
  if (status === 400 && /registration token|installation id|\bfid\b/i.test(said)) return { outcome: "dead", status, reason };
  if (status === 401 || status === 403) return { outcome: "settings", status, reason };   // (SENDER_ID_MISMATCH is one of these: the wrong project, not a dead phone)
  if (status === 429 || status >= 500 || status === 0) return { outcome: "later", status, reason };
  return { outcome: "refused", status, reason };
}

/* ---------- sending ---------- */

/** Is what this phone needs set up? */
export const canReach = (row: Pick<PhoneRow, "platform" | "handle_env">, s: PushSenders): boolean =>
  row.platform === "ios" ? !!s.apns && !!(row.handle_env === "sandbox" ? s.apns.sandbox : s.apns.production) : !!s.fcm;

/** One notice to one phone. Never throws; gives up after 10 seconds. */
export async function sendToPhone(row: PhoneRow, userId: string, m: PushMessage, s: PushSenders, o: SendOptions = {}): Promise<PhoneResult> {
  const f = o.fetch ?? fetch, ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), o.timeoutMs ?? 10_000);
  const post = async (url: string, headers: Record<string, string>, body: string, read: typeof readApns) => {
    const res = await f(url, { method: "POST", redirect: "manual", signal: ctl.signal, headers, body });
    return read(res.status, await res.text().catch(() => ""));
  };
  try {
    if (!canReach(row, s)) return { outcome: "off", status: 0 };
    let r: PhoneResult;
    if (row.platform === "ios") {
      const { teamId, topic, sandbox, production } = s.apns!, key = (row.handle_env === "sandbox" ? sandbox : production)!, q = apnsRequest(row, userId, m, topic, o);
      const go = async (afresh: boolean) => post(q.url, { ...q.headers, "Content-Type": "application/json", authorization: `bearer ${await apnsToken(key, teamId, o.now, afresh)}` }, q.body, readApns);
      r = await go(false);
      if (r.reason === "ExpiredProviderToken") r = await go(true);
    } else {
      const q = fcmRequest(row, userId, m, s.fcm!.projectId, o);
      r = await post(q.url, { "Content-Type": "application/json", Authorization: `Bearer ${await fcmToken(s.fcm!, f, o.now, ctl.signal)}` }, q.body, readFcm);
    }
    // (what's said here has no address, name or key in it)
    if (r.outcome === "settings") warnOnce(`settings|${row.platform}|${r.reason}`, `${row.platform === "ios" ? "Apple" : "Google"} refuses our keys: ${r.status} ${r.reason}`);
    if (r.outcome === "refused") console.warn(`[phonepush] ${row.platform === "ios" ? "Apple" : "Google"} refused a notice: ${r.status} ${r.reason}`);
    return r;
  } catch (e) {
    if (e instanceof TokenRefused && e.status >= 400 && e.status < 500 && e.status !== 429) { warnOnce(`token|${row.platform}`, e.message); return { outcome: "settings", status: e.status, reason: "no token" }; }
    return { outcome: "later", status: 0, reason: oneLine((e as Error)?.message ?? e, 80) };
  } finally { clearTimeout(timer); }
}
