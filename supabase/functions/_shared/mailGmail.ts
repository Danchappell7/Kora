// ============================================================
// Mail in Kanbo — pure Gmail helpers (no network, no Deno APIs), so the
// `mail` function and the vitest suite share one copy.
//   views → Gmail search, header/address parsing, MIME body walking,
//   thread summaries for the list, the outgoing MIME message, label changes.
// ============================================================

/** Kanbo's built-in mail views. A custom split is `q:<gmail search>`. */
export const MAIL_VIEWS = ["important", "news", "notifications", "all", "starred", "sent", "drafts", "spam", "bin"] as const;
export type MailView = typeof MAIL_VIEWS[number];

const VIEW_QUERY: Record<MailView, string> = {
  important: "", // by label (VIEW_LABELS): Gmail's category:primary search finds nothing in some mailboxes

  news: "in:inbox category:promotions",
  notifications: "in:inbox (category:updates OR category:forums OR category:social)",
  all: "in:inbox",
  starred: "is:starred",
  sent: "in:sent",
  drafts: "in:drafts",
  spam: "in:spam",
  bin: "in:trash",
};

const MAX_QUERY = 500;
/** One line, no control characters, capped. An emoji that's cut in two goes altogether: a database won't take half of one. */
export const cleanLine = (v: unknown, max = 998): string =>
  (typeof v === "string" ? v : "").replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, max).replace(/\p{Cs}/gu, "");

/** Views read by Gmail's own labels rather than a search (labels must all match).
 *  Important is the Primary tab: Inbox + CATEGORY_PERSONAL, the label its count comes from. */
const VIEW_LABELS: Partial<Record<MailView, string[]>> = {
  important: ["INBOX", "CATEGORY_PERSONAL"],
};

/** The Gmail search (and labels) for a view or a custom split, plus a person's search.
 *  A search from All looks through all mail, like Gmail's own box.
 *  `includeSpamTrash` is needed for Spam and Bin. */
export function gmailQuery(view: string, search: string): { q: string; includeSpamTrash: boolean; labelIds: string[] } {
  const s = cleanLine(search, MAX_QUERY);
  if (view.startsWith("q:")) {
    const custom = cleanLine(view.slice(2), MAX_QUERY);
    return { q: [custom, s].filter(Boolean).join(" ").slice(0, MAX_QUERY), includeSpamTrash: false, labelIds: [] };
  }
  const v = (MAIL_VIEWS as readonly string[]).includes(view) ? view as MailView : "all";
  if (s && v === "all") return { q: s, includeSpamTrash: false, labelIds: [] }; // "Search all mail"
  return {
    q: [VIEW_QUERY[v], s].filter(Boolean).join(" ").slice(0, MAX_QUERY),
    includeSpamTrash: v === "spam" || v === "bin",
    labelIds: VIEW_LABELS[v] ?? [],
  };
}

/** Gmail ids are hex; attachment ids are long base64url. */
export const isGmailId = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{6,40}$/i.test(v);
export const isAttachmentId = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9_-]{8,2048}$/.test(v);
export const isPageToken = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9_-]{1,256}$/.test(v);

export type Addr = { name: string; email: string };
const EMAIL_RE = /^[^\s@<>()",;:\\[\]]+@[^\s@<>()",;:\\[\]]+\.[^\s@<>()",;:\\[\]]+$/;
export const isEmail = (v: unknown): v is string => typeof v === "string" && v.length <= 254 && EMAIL_RE.test(v);

/** RFC 2047 encoded words in a header ("=?UTF-8?B?…?=") → text. */
export function decodeWords(v: string): string {
  return v.replace(/=\?([^?]+)\?([BbQq])\?([^?]*)\?=(\s+(?==\?))?/g, (_m, charset: string, enc: string, data: string) => {
    try {
      let bytes: Uint8Array;
      if (enc.toUpperCase() === "B") {
        bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
      } else {
        const s = data.replace(/_/g, " ");
        const out: number[] = [];
        for (let i = 0; i < s.length; i++) {
          if (s[i] === "=" && /^[0-9A-Fa-f]{2}$/.test(s.slice(i + 1, i + 3))) { out.push(parseInt(s.slice(i + 1, i + 3), 16)); i += 2; }
          else out.push(s.charCodeAt(i) & 0xff);
        }
        bytes = new Uint8Array(out);
      }
      return decodeBytes(bytes, charset);
    } catch { return data; }
  });
}

/** Bytes in a named charset → text (UTF-8 when the charset is unknown). */
export function decodeBytes(bytes: Uint8Array, charset = "utf-8"): string {
  try { return new TextDecoder(charset.trim().toLowerCase() || "utf-8").decode(bytes); }
  catch { return new TextDecoder("utf-8").decode(bytes); }
}

/** "Ann <a@x.com>, \"Smith, Bo\" <b@y.com>, c@z.com" → addresses (invalid ones dropped). */
export function parseAddresses(header: unknown): Addr[] {
  return parseList(header).flatMap((a) => (a ? [a] : [])).slice(0, 100);
}

/** What someone typed into To/Cc/Bcc → addresses, or null if any of them isn't one
 *  (never send to some of the people and quietly drop the rest). */
export function parseAddressesStrict(header: unknown): Addr[] | null {
  const list = parseList(header);
  return list.some((a) => a === null) ? null : list as Addr[];
}

/** Each non-empty entry of an address list: the address, or null when it isn't one. */
function parseList(header: unknown): (Addr | null)[] {
  const raw = decodeWords(typeof header === "string" ? header : "");
  const parts: string[] = [];
  let cur = "", quoted = false, angle = 0;
  for (const ch of raw) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted && ch === "<") angle++;
    else if (!quoted && ch === ">") angle = Math.max(0, angle - 1);
    if (ch === "," && !quoted && angle === 0) { parts.push(cur); cur = ""; } else cur += ch;
  }
  parts.push(cur);
  const out: (Addr | null)[] = [];
  for (const p of parts.flatMap((x) => x.split(/;(?=(?:[^"]*"[^"]*")*[^"]*$)/))) {
    if (!p.trim()) continue;
    const m = /^\s*(.*?)\s*<\s*([^<>\s]+)\s*>\s*$/.exec(p);
    const email = (m ? m[2] : p.trim()).toLowerCase();
    if (!isEmail(email)) { out.push(null); continue; }
    const name = m ? m[1].replace(/^"(.*)"$/, "$1").replace(/\\"/g, '"').trim() : "";
    out.push({ name: cleanLine(name, 200), email });
  }
  return out.slice(0, 200);
}

type Header = { name?: string; value?: string };
export function headerMap(headers: unknown): Map<string, string> {
  const m = new Map<string, string>();
  for (const h of Array.isArray(headers) ? headers as Header[] : []) {
    const k = String(h?.name ?? "").toLowerCase();
    if (k && !m.has(k)) m.set(k, String(h?.value ?? ""));
  }
  return m;
}

/** base64url (Gmail's body.data) → bytes. */
export function fromBase64Url(data: string): Uint8Array {
  const b64 = data.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(data.length / 4) * 4, "=");
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

/** text → base64url (for the raw message Gmail sends). */
export function toBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export type Attachment = { id: string; filename: string; mimeType: string; size: number };
type Part = {
  mimeType?: string; filename?: string; headers?: Header[];
  body?: { data?: string; size?: number; attachmentId?: string };
  parts?: Part[];
};

const MAX_BODY = 400_000; // characters shown per message

/** Walk a message's MIME tree: its HTML and plain text, and its attachments. */
export function extractBodies(payload: unknown): { html: string; text: string; attachments: Attachment[] } {
  let html = "", text = "";
  const attachments: Attachment[] = [];
  const walk = (p: Part | undefined, depth: number) => {
    if (!p || depth > 20) return;
    const type = String(p.mimeType ?? "").toLowerCase();
    const h = headerMap(p.headers);
    const disp = (h.get("content-disposition") ?? "").toLowerCase();
    const filename = cleanLine(decodeWords(p.filename ?? ""), 255);
    if (p.body?.attachmentId && (filename || disp.startsWith("attachment"))) {
      if (attachments.length < 50) attachments.push({ id: p.body.attachmentId, filename: filename || "attachment", mimeType: type.slice(0, 100), size: Number(p.body.size ?? 0) || 0 });
      return;
    }
    if (type.startsWith("multipart/")) { for (const c of p.parts ?? []) walk(c, depth + 1); return; }
    if (!p.body?.data || disp.startsWith("attachment")) return;
    const charset = /charset="?([^";\s]+)"?/i.exec(h.get("content-type") ?? "")?.[1] ?? "utf-8";
    let content = "";
    try { content = decodeBytes(fromBase64Url(p.body.data), charset); } catch { return; }
    if (type === "text/html" && !html) html = content.slice(0, MAX_BODY);
    else if (type === "text/plain" && !text) text = content.slice(0, MAX_BODY);
  };
  walk(payload as Part, 0);
  return { html, text, attachments };
}

/** A message in the reading pane. */
export type MailMessage = {
  id: string; from: Addr | null; to: Addr[]; cc: Addr[]; date: number; subject: string;
  snippet: string; html: string; text: string; attachments: Attachment[]; unread: boolean;
  messageId: string; references: string;
};

type GmailMessage = { id?: string; threadId?: string; labelIds?: string[]; snippet?: string; internalDate?: string; payload?: Part };

export function toMessage(m: GmailMessage): MailMessage {
  const h = headerMap(m.payload?.headers);
  const bodies = extractBodies(m.payload);
  return {
    id: String(m.id ?? ""),
    from: parseAddresses(h.get("from"))[0] ?? null,
    to: parseAddresses(h.get("to")),
    cc: parseAddresses(h.get("cc")),
    date: Number(m.internalDate ?? 0) || 0,
    subject: cleanLine(decodeWords(h.get("subject") ?? ""), 500),
    snippet: decodeEntities(cleanLine(m.snippet ?? "", 300)),
    ...bodies,
    unread: (m.labelIds ?? []).includes("UNREAD"),
    messageId: cleanLine(h.get("message-id") ?? "", 500),
    references: cleanLine(h.get("references") ?? "", 4000),
  };
}

/** Gmail snippets come HTML-escaped. */
export function decodeEntities(s: string): string {
  return s.replace(/&(#\d+|#x[0-9a-f]+|amp|lt|gt|quot|#39|apos|nbsp);/gi, (m, e: string) => {
    const k = e.toLowerCase();
    if (k === "amp") return "&"; if (k === "lt") return "<"; if (k === "gt") return ">";
    if (k === "quot") return '"'; if (k === "#39" || k === "apos") return "'"; if (k === "nbsp") return " ";
    const n = k.startsWith("#x") ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10);
    return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
  });
}

/** One row of the thread list. */
export type ThreadSummary = {
  id: string; subject: string; snippet: string; date: number; count: number;
  participants: Addr[]; unread: boolean; starred: boolean; attachment: boolean; inInbox: boolean; draft: boolean;
};

/** A thread read with format=metadata → its row in the list. `me` is the
 *  account's own address: "me" is left out of the names unless it's alone. */
export function summariseThread(t: { id?: string; messages?: GmailMessage[] }, me: string): ThreadSummary {
  const msgs = (t.messages ?? []).slice().sort((a, b) => Number(a.internalDate ?? 0) - Number(b.internalDate ?? 0));
  const first = msgs[0], last = msgs[msgs.length - 1];
  const labels = new Set(msgs.flatMap((m) => m.labelIds ?? []));
  const people: Addr[] = [];
  const seen = new Set<string>();
  for (const m of msgs) {
    const h = headerMap(m.payload?.headers);
    for (const a of parseAddresses(h.get("from"))) if (!seen.has(a.email)) { seen.add(a.email); people.push(a); }
  }
  const others = people.filter((p) => p.email !== me.toLowerCase());
  const fh = headerMap(first?.payload?.headers);
  return {
    id: String(t.id ?? ""),
    subject: cleanLine(decodeWords(fh.get("subject") ?? ""), 500),
    snippet: decodeEntities(cleanLine(last?.snippet ?? "", 300)),
    date: Number(last?.internalDate ?? 0) || 0,
    count: msgs.length,
    participants: (others.length ? others : people).slice(0, 5),
    unread: labels.has("UNREAD"),
    starred: labels.has("STARRED"),
    attachment: msgs.some((m) => /multipart\/mixed/i.test(headerMap(m.payload?.headers).get("content-type") ?? "")),
    inInbox: labels.has("INBOX"),
    draft: labels.has("DRAFT"),
  };
}

/** Header value safe to send: one line, no CR/LF, capped. */
const headerSafe = (v: string, max = 900) => v.replace(/[\r\n\u0000]+/g, " ").trim().slice(0, max);
/** Non-ASCII header text as an RFC 2047 encoded word. */
export function encodeHeaderText(v: string): string {
  const s = headerSafe(v);
  if (!/[^\x20-\x7e]/.test(s)) return s;
  const bytes = new TextEncoder().encode(s);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return `=?UTF-8?B?${btoa(bin)}?=`;
}
const formatAddr = (a: Addr) => {
  const name = headerSafe(a.name, 200).replace(/["\\]/g, "");
  if (!name) return a.email;
  return /[^\x20-\x7e]/.test(name) ? `${encodeHeaderText(name)} <${a.email}>` : `"${name}" <${a.email}>`;
};

export type Outgoing = {
  from: Addr; to: Addr[]; cc: Addr[]; bcc: Addr[]; subject: string; text: string;
  inReplyTo?: string; references?: string;
};

/** Check a message before sending: who it goes to, its size. "" when fine. */
export function checkOutgoing(o: Outgoing): string {
  const all = [...o.to, ...o.cc, ...o.bcc];
  if (!o.to.length && !o.cc.length && !o.bcc.length) return "Add who it's to.";
  if (all.length > 50) return "That's more than 50 people. Send it in smaller batches.";
  if (!all.every((a) => isEmail(a.email))) return "One of those addresses doesn't look right.";
  if (o.text.length > 200_000) return "That message is too long.";
  return "";
}

/** The raw RFC 5322 message Gmail sends: plain text, UTF-8, base64 body.
 *  Every header value is one line (no header injection). */
export function buildMime(o: Outgoing, now = new Date()): string {
  const lines = [
    `From: ${formatAddr(o.from)}`,
    o.to.length ? `To: ${o.to.map(formatAddr).join(", ")}` : "",
    o.cc.length ? `Cc: ${o.cc.map(formatAddr).join(", ")}` : "",
    o.bcc.length ? `Bcc: ${o.bcc.map(formatAddr).join(", ")}` : "",
    `Subject: ${encodeHeaderText(o.subject)}`,
    `Date: ${now.toUTCString().replace("GMT", "+0000")}`,
    o.inReplyTo && /^<[^<>\s]+>$/.test(headerSafe(o.inReplyTo)) ? `In-Reply-To: ${headerSafe(o.inReplyTo)}` : "",
    o.references ? `References: ${headerSafe(o.references, 3000).split(/\s+/).filter((r) => /^<[^<>\s]+>$/.test(r)).slice(-20).join(" ")}` : "",
    "MIME-Version: 1.0",
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
  ].filter((l) => l && !/^References: $/.test(l));
  const bytes = new TextEncoder().encode(o.text.replace(/\r?\n/g, "\r\n"));
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  const body = (btoa(bin).match(/.{1,76}/g) ?? []).join("\r\n");
  return lines.join("\r\n") + "\r\n\r\n" + body + "\r\n";
}

/** "Re: " once, never "Re: Re: ". */
export const replySubject = (s: string) => (/^\s*re\s*:/i.test(s) ? s : `Re: ${s}`).slice(0, 500);

/** What the buttons do to a thread, as Gmail label changes (trash/untrash
 *  use their own endpoints). */
export const MAIL_ACTIONS = ["archive", "inbox", "read", "unread", "star", "unstar", "spam", "notspam", "trash", "untrash"] as const;
export type MailAction = typeof MAIL_ACTIONS[number];
export function labelChange(a: MailAction): { add: string[]; remove: string[] } | "trash" | "untrash" {
  switch (a) {
    case "archive": return { add: [], remove: ["INBOX"] };
    case "inbox": return { add: ["INBOX"], remove: [] };
    case "read": return { add: [], remove: ["UNREAD"] };
    case "unread": return { add: ["UNREAD"], remove: [] };
    case "star": return { add: ["STARRED"], remove: [] };
    case "unstar": return { add: [], remove: ["STARRED"] };
    case "spam": return { add: ["SPAM"], remove: ["INBOX"] };
    case "notspam": return { add: ["INBOX"], remove: ["SPAM"] };
    case "trash": return "trash";
    case "untrash": return "untrash";
  }
}
