// ============================================================
// KANBO CRM — Gmail: a small client (the clock and fetch are passed in) and
// what the CRM reads from a message.
//
// The sync asks Gmail for format=metadata only: who, when and the subject.
// A message's text is fetched in one place, `thread`, when someone opens a
// conversation, and it's never stored or logged.
// ============================================================
import { withTimeout, TimeoutError } from "../calendars.ts";
import {
  buildMime, cleanLine, decodeWords, encodeHeaderText, extractBodies, headerMap, isAttachmentId, isEmail, isGmailId, parseAddresses, toBase64Url, toMessage, type Addr, type MailMessage, type Outgoing,
} from "../mailGmail.ts";
import { mailHtmlText } from "./mailHtml.ts";

export type ProviderReason = "reconnect" | "unavailable" | "timeout" | "missing";
/** Google or Microsoft said no. `reconnect`: only the person can fix it, by connecting again. Never holds an address or a token. */
export class ProviderError extends Error {
  /** `status`: what they answered with, when they answered at all */
  constructor(readonly reason: ProviderReason, detail: string, readonly status = 0) { super(detail); this.name = "ProviderError"; }
}

export interface OAuthAccount { id: string; accessToken: string; refreshToken: string | null; expiresAt: string | null }
export interface OAuthApp { tokenUrl: string; clientId: string; clientSecret: string }
export interface AccountPorts {
  fetch: typeof fetch; now(): Date;
  app: OAuthApp;
  /** keep a refreshed token */
  save(id: string, t: { accessToken: string; refreshToken: string | null; expiresAt: string | null }): Promise<void>;
}
const CALL_MS = 20_000;

/** A token that will still work in a minute's time. */
export async function freshToken(acc: OAuthAccount, p: AccountPorts): Promise<string> {
  if (acc.expiresAt && Date.parse(acc.expiresAt) - p.now().getTime() > 60_000) return acc.accessToken;
  if (!acc.refreshToken) throw new ProviderError("reconnect", "no refresh token");
  if (!p.app.clientId || !p.app.clientSecret) throw new ProviderError("unavailable", "no client");
  let r: Response;
  try {
    r = await withTimeout((signal) => p.fetch(p.app.tokenUrl, {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, signal,
      body: new URLSearchParams({ client_id: p.app.clientId, client_secret: p.app.clientSecret, grant_type: "refresh_token", refresh_token: acc.refreshToken! }),
    }), CALL_MS);
  } catch (e) { throw new ProviderError(e instanceof TimeoutError ? "timeout" : "unavailable", "token endpoint unreachable"); }
  // (the body can echo the refresh token: never put it in the error)
  if (!r.ok) { await r.body?.cancel().catch(() => {}); throw new ProviderError(r.status === 400 || r.status === 401 ? "reconnect" : "unavailable", `token ${r.status}`); }
  const t = await r.json() as { access_token: string; refresh_token?: string; expires_in?: number };
  acc.accessToken = t.access_token;
  acc.refreshToken = t.refresh_token ?? acc.refreshToken;
  acc.expiresAt = t.expires_in ? new Date(p.now().getTime() + t.expires_in * 1000).toISOString() : null;
  await p.save(acc.id, { accessToken: acc.accessToken, refreshToken: acc.refreshToken, expiresAt: acc.expiresAt });
  return acc.accessToken;
}

export type Query = Record<string, string | string[] | undefined>;
/** One call to Google or Microsoft as this account. */
export async function providerCall(acc: OAuthAccount, p: AccountPorts, url: string, init: { method?: string; body?: unknown; /** sent as it is */ raw?: { type: string; text: string }; query?: Query; headers?: Record<string, string>; timeoutMs?: number } = {}, renewed = false): Promise<Record<string, unknown>> {
  const token = await freshToken(acc, p);
  const u = new URL(url);
  for (const [k, v] of Object.entries(init.query ?? {})) for (const one of v === undefined ? [] : Array.isArray(v) ? v : [v]) u.searchParams.append(k, one);
  let r: Response;
  try {
    r = await withTimeout((signal) => p.fetch(u.toString(), {
      method: init.method ?? "GET", signal,
      headers: { Authorization: `Bearer ${token}`, ...(init.raw ? { "Content-Type": init.raw.type } : init.body ? { "Content-Type": "application/json" } : {}), ...init.headers },
      // (a Blob, which is read as it goes: when a line dies before the answer, newer versions of Deno ask the same again by themselves, and Google may have sent the email already)
      body: init.raw || init.body ? new Blob([init.raw?.text ?? JSON.stringify(init.body)]) : undefined,
    }), init.timeoutMs ?? CALL_MS);
  } catch (e) { throw new ProviderError(e instanceof TimeoutError ? "timeout" : "unavailable", "unreachable"); }
  if (!r.ok) {
    // a 403 is a missing permission (connect again) or a rate limit (try again shortly)
    const detail = r.status === 403 ? (await r.text().catch(() => "")).slice(0, 2000) : (await r.body?.cancel().catch(() => {}), "");
    // a token can stop working before its time: it's asked again, once, with a new one. Only if that's refused too, or can't be had, has the sign-in gone
    if (r.status === 401 && !renewed) { if (acc.accessToken === token) acc.expiresAt = null; return await providerCall(acc, p, url, init, true); }
    if (r.status === 401) throw new ProviderError("reconnect", "401", 401);
    if (r.status === 403) throw new ProviderError(/rateLimit|quota|userRateLimitExceeded|backendError/i.test(detail) ? "unavailable" : "reconnect", "403", 403);
    if (r.status === 404 || r.status === 410) throw new ProviderError("missing", String(r.status), r.status);
    throw new ProviderError("unavailable", String(r.status), r.status);
  }
  return r.status === 204 ? {} : await r.json() as Record<string, unknown>;
}

// ---------- reading ----------
const BASE = "https://gmail.googleapis.com/gmail/v1/users/me";
/** Set on everything the CRM sends, so a send that was cut off can be looked up instead of repeated. */
export const SENT_HEADER = "X-Kanbo-Id";
const HEADERS = ["From", "To", "Cc", "Reply-To", "Subject", "Message-ID", "List-Unsubscribe", "List-Id", "Precedence", "Auto-Submitted", "X-Autoreply", "X-Autorespond", "X-Failed-Recipients", SENT_HEADER];

export interface MailMeta {
  id: string; threadId: string; at: string;
  /** Message-ID without the angle brackets; the same in every mailbox that has the message */
  messageId: string;
  from: Addr | null; to: Addr[]; cc: Addr[]; replyTo: Addr | null;
  subject: string;
  /** "" or the mailing list it came through */
  listId: string;
  bulk: boolean; autoReply: boolean; bounceOf: string[] | null;
  draft: boolean; junk: boolean; chat: boolean;
  /** Gmail's own label: this mailbox's owner sent it, whatever address it's from */
  sent: boolean;
  sentId: string;
}
type GmailMeta = { id?: string; threadId?: string; labelIds?: string[]; internalDate?: string; payload?: { headers?: { name?: string; value?: string }[] } };

export function toMeta(m: GmailMeta): MailMeta {
  const h = headerMap(m.payload?.headers);
  const get = (k: string) => h.get(k) ?? "";
  const from = parseAddresses(get("from"))[0] ?? null;
  const subject = cleanLine(decodeWords(get("subject")), 500);
  const auto = get("auto-submitted").trim().toLowerCase();
  const precedence = get("precedence").trim().toLowerCase();
  const labels = new Set(m.labelIds ?? []);
  const daemon = !!from && /^(mailer-daemon|postmaster|mail-daemon)@/i.test(from.email);
  const failed = get("x-failed-recipients").split(",").map((a) => a.trim().toLowerCase()).filter(isEmail);
  // "delayed" notices aren't failures: the mail server is still trying
  const bounced = (daemon || failed.length > 0) && !/\bdelay/i.test(subject) && (failed.length > 0 || /undeliver|fail|return|rejected|not delivered|couldn.t be delivered|could not be delivered/i.test(subject));
  return {
    id: String(m.id ?? ""), threadId: String(m.threadId ?? ""),
    at: new Date(Number(m.internalDate ?? 0) || 0).toISOString(),
    messageId: cleanLine(get("message-id"), 500).replace(/^<|>$/g, "").trim(),
    from, to: parseAddresses(get("to")), cc: parseAddresses(get("cc")), replyTo: parseAddresses(get("reply-to"))[0] ?? null,
    subject, listId: cleanLine(get("list-id"), 300).toLowerCase(),
    bulk: !!get("list-unsubscribe") || /^(bulk|junk|list)$/.test(precedence) || (!!auto && auto !== "no"),
    autoReply: /^auto-(replied|generated|notified)/.test(auto) || !!get("x-autoreply") || !!get("x-autorespond") || precedence === "auto_reply"
      || /^(automatic reply|auto(matic)?[- ]?reply|out of (the )?office|autoreply)\b/i.test(subject),
    bounceOf: bounced ? failed : null,
    draft: labels.has("DRAFT"), junk: labels.has("SPAM") || labels.has("TRASH"), chat: labels.has("CHAT"), sent: labels.has("SENT"),
    sentId: cleanLine(get(SENT_HEADER.toLowerCase()), 80),
  };
}

export interface GmailClient {
  profile(): Promise<{ historyId: string; address: string }>;
  /** message ids matching a search, newest first */
  list(q: string, page: string | null, max?: number): Promise<{ ids: string[]; next: string | null }>;
  /** ids added since; null when Gmail no longer remembers that far back */
  history(since: string, page: string | null): Promise<{ ids: string[]; next: string | null; historyId: string; /** where this page ends: carry on from here another time */ last: string | null } | null>;
  /** null when it's gone */
  meta(id: string): Promise<MailMeta | null>;
  thread(id: string): Promise<{ id: string; messages: (MailMessage & { sentId: string; meta: MailMeta })[] } | null>;
  /** one message's words, to find a date in an automatic reply; null when it's gone. Never kept */
  words(id: string): Promise<string | null>;
  /** a file on a message, as base64url; null when it's gone */
  attachment(messageId: string, attachmentId: string): Promise<{ data: string; size: number } | null>;
  /** the addresses Google lets this mailbox send from (the ones it has checked), its own first */
  sendAs(): Promise<{ address: string; name: string }[]>;
  send(raw: string, threadId: string | null): Promise<{ id: string; threadId: string }>;
}
const str = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
const orNull = async <T>(p: Promise<T>): Promise<T | null> => { try { return await p; } catch (e) { if (e instanceof ProviderError && e.reason === "missing") return null; throw e; } };

const BIG = 3_000_000;

export function gmailClient(acc: OAuthAccount, p: AccountPorts): GmailClient {
  const call = (path: string, init?: Parameters<typeof providerCall>[3]) => providerCall(acc, p, BASE + path, init);
  return {
    async profile() { const r = await call("/profile"); return { historyId: str(r.historyId), address: str(r.emailAddress).toLowerCase() }; },
    async list(q, page, max = 100) {
      const r = await call("/messages", { query: { q, maxResults: String(max), pageToken: page ?? undefined } });
      return { ids: ((r.messages ?? []) as { id?: string }[]).map((m) => m.id).filter(isGmailId), next: str(r.nextPageToken) || null };
    },
    history(since, page) {
      return orNull((async () => {
        // (a hundred at a time: that's half a minute of reading, and how far it has got is saved after each)
        const r = await call("/history", { query: { startHistoryId: since, historyTypes: "messageAdded", maxResults: "100", pageToken: page ?? undefined } });
        const all = (r.history ?? []) as { id?: string | number; messagesAdded?: { message?: { id?: string } }[] }[];
        const ids = all.flatMap((h) => (h.messagesAdded ?? []).map((m) => m.message?.id)).filter(isGmailId);
        return { ids: [...new Set(ids)], next: str(r.nextPageToken) || null, historyId: str(r.historyId) || since, last: str(all[all.length - 1]?.id) || null };
      })());
    },
    async meta(id) { const r = await orNull(call(`/messages/${id}`, { query: { format: "metadata", metadataHeaders: HEADERS } })); return r ? toMeta(r as GmailMeta) : null; },
    async thread(id) {
      if (!isGmailId(id)) return null;
      const r = await orNull(call(`/threads/${id}`, { query: { format: "full" } }));
      if (!r) return null;
      const messages = ((r.messages ?? []) as never[]).filter((m) => !((m as GmailMeta).labelIds ?? []).includes("DRAFT")).map((m) => { const meta = toMeta(m); return { ...toMessage(m), sentId: meta.sentId, meta }; });
      return { id, messages: messages.sort((a, b) => a.date - b.date) };
    },
    async words(id) {
      const r = isGmailId(id) ? await orNull(call(`/messages/${id}`, { query: { format: "full" } })) : null;
      if (!r) return null;
      const b = extractBodies((r as { payload?: unknown }).payload);
      return (b.text || mailHtmlText(b.html.slice(0, 200_000))).slice(0, 20_000);
    },
    async attachment(messageId, attachmentId) {
      if (!isGmailId(messageId) || !isAttachmentId(attachmentId)) return null;
      const r = await orNull(call(`/messages/${messageId}/attachments/${attachmentId}`, { timeoutMs: 60_000 }));
      return r ? { data: str(r.data), size: Number(r.size) || 0 } : null;
    },
    async sendAs() {
      const list = ((await call("/settings/sendAs")).sendAs ?? []) as { sendAsEmail?: unknown; displayName?: unknown; isPrimary?: unknown; verificationStatus?: unknown }[];
      return list.filter((a) => isEmail(a.sendAsEmail) && (a.isPrimary === true || a.verificationStatus === "accepted")).sort((a, b) => Number(b.isPrimary === true) - Number(a.isPrimary === true))
        .slice(0, 100).map((a) => ({ address: str(a.sendAsEmail).toLowerCase(), name: cleanLine(a.displayName, 200) }));
    },
    async send(raw, threadId) {
      if (raw.length > BIG) {                              // with files it's too much for an ordinary call: Google's upload address takes the message as it is
        const edge = "kanbo-upload-part";
        const r = await providerCall(acc, p, BASE.replace("/gmail/v1/", "/upload/gmail/v1/") + "/messages/send", {
          method: "POST", query: { uploadType: "multipart" }, timeoutMs: 100_000,
          raw: { type: `multipart/related; boundary="${edge}"`, text: `--${edge}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(isGmailId(threadId) ? { threadId } : {})}\r\n--${edge}\r\nContent-Type: message/rfc822\r\n\r\n${raw}\r\n--${edge}--\r\n` },
        });
        return { id: str(r.id), threadId: str(r.threadId) };
      }
      const r = await call("/messages/send", { method: "POST", body: { raw: toBase64Url(raw), ...(isGmailId(threadId) ? { threadId } : {}) }, timeoutMs: 45_000 });
      return { id: str(r.id), threadId: str(r.threadId) };
    },
  };
}

// ---------- reading a lot ----------
/** Google allows each person 6,000 units a minute, for all of Kanbo, and a message takes 20 of them: 300 messages. A long read keeps to 240,
 *  which leaves some for Kanbo Mail and for opening an email. Told to slow down, it waits most of a minute before it gives up. */
const BURST = 20, GAP_MS = 250, WAITS = [3_000, 10_000, 30_000];
const slowDown = (e: unknown) => e instanceof ProviderError && e.reason === "unavailable" && (e.status === 429 || e.status === 403);
/** The same client, for a sync: steady once it has read the first few messages, and patient when Google says slow down. */
export function paced(c: GmailClient, p: { now(): Date; sleep(ms: number): Promise<void> }, deadline: Date): GmailClient {
  let read = 0, free = 0;
  const patient = async <T>(work: () => Promise<T>): Promise<T> => {
    for (let n = 0; ; n++) {
      try { return await work(); }
      catch (e) {
        if (!slowDown(e) || n >= WAITS.length || p.now().getTime() + WAITS[n] > deadline.getTime()) throw e;
        await p.sleep(WAITS[n]);
      }
    }
  };
  return {
    ...c,
    list: (q, page, max) => patient(() => c.list(q, page, max)),
    history: (since, page) => patient(() => c.history(since, page)),
    meta: (id) => patient(async () => {
      if (++read > BURST) {
        const now = p.now().getTime(), at = Math.max(now, free);
        free = at + GAP_MS;
        if (at > now) await p.sleep(at - now);
      }
      return await c.meta(id);
    }),
  };
}

// ---------- writing ----------
/** Without halves of characters: an emoji cut in two can't be sent, nor stored. */
export const wellFormed = (s: string): string => s.replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, "");
/** A file on an email that's going out. */
export interface OutFile { name: string; mime: string; bytes: Uint8Array }
/** Bytes as base64 in lines of 76, a line at a time so a big file doesn't need several copies of itself. */
function base64Lines(bytes: Uint8Array): string {
  const out: string[] = [];
  for (let i = 0; i < bytes.length; i += 57) out.push(btoa(String.fromCharCode(...bytes.subarray(i, i + 57))));
  return out.join("\r\n");
}
/** A file's name in a header: plain for old mail apps, and in full for the rest (RFC 2231). */
function fileName(raw: string, param: string): string {
  const name = wellFormed(cleanLine(raw, 150)).replace(/[\\/]/g, "_") || "file";
  const plain = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `${param}="${plain}"${plain === name ? "" : `;\r\n ${param}*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`}`;
}
/** buildMime plus the CRM's own headers: its id, and one-click unsubscribe (RFC 8058) on automatic email. `html` goes beside the
 *  plain text, for the reader's mail app to choose from; `files` after both. */
export function crmMime(o: Outgoing, extra: { sentId: string; unsubscribeUrl?: string | null; html?: string | null; files?: OutFile[] }, now: Date): string {
  const raw = buildMime(o, now), id = extra.sentId.replace(/[^\w-]/g, "");
  const lines = [`${SENT_HEADER}: ${id}`];
  const url = extra.unsubscribeUrl;
  if (url && /^https:\/\/[^\s<>"]+$/.test(url)) lines.push(`List-Unsubscribe: <${url}>`, "List-Unsubscribe-Post: List-Unsubscribe=One-Click");
  const at = raw.indexOf("\r\nMIME-Version:");
  const head = raw.slice(0, at) + "\r\n" + lines.join("\r\n"), text = raw.slice(raw.indexOf("\r\nContent-Type:", at) + 2);
  const { html, files } = extra;
  if (!html && !files?.length) return head + raw.slice(at);
  // (base64 has no dashes in it, so nothing inside can be taken for one of these)
  const part = (kind: string, edge: string, parts: string[]) => `Content-Type: multipart/${kind}; boundary="${edge}"\r\n\r\n${parts.map((x) => `--${edge}\r\n${x.replace(/(\r\n)*$/, "")}\r\n`).join("")}--${edge}--\r\n`;
  const words = html ? part("alternative", `kanbo-${id}-text`, [text, `Content-Type: text/html; charset="UTF-8"\r\nContent-Transfer-Encoding: base64\r\n\r\n${base64Lines(new TextEncoder().encode(`<!DOCTYPE html><html><body>${html}</body></html>`))}`]) : text;
  const whole = files?.length ? part("mixed", `kanbo-${id}-all`, [words, ...files.map((f) => {
    const mime = /^[\w.+-]{1,60}\/[\w.+-]{1,80}$/.test(f.mime) ? f.mime : "application/octet-stream";
    return `Content-Type: ${mime};\r\n ${fileName(f.name, "name").replace(/;\r\n name\*=.*$/s, "")}\r\nContent-Disposition: attachment;\r\n ${fileName(f.name, "filename")}\r\nContent-Transfer-Encoding: base64\r\n\r\n${base64Lines(f.bytes)}`;
  })]) : words;
  return `${head}\r\nMIME-Version: 1.0\r\n${whole}`;
}
export { encodeHeaderText };
