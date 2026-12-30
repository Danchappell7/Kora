/* ============================================================
   KANBO — Mail in Kanbo (0061): the app's side of the `mail` function.
   Kanbo never stores mail; every call reads the mailbox live. The
   app only ever sees an account's id, provider and address (tokens
   stay server-side). Everything coming back is reshaped here into
   plain strings and numbers before a component sees it.
   Demo mode (no backend): two example mailboxes, kept in memory.
   ============================================================ */
import { fromPhone } from "../native";
import { supabase } from "../supabase";
import { demoMail } from "./demoMail";

export type MailProvider = "google" | "microsoft";
export type MailAddr = { name: string; email: string };
export type MailAccount = { id: string; provider: MailProvider; accountEmail: string };
export type MailThreadRow = {
  id: string; subject: string; snippet: string; date: number; count: number; participants: MailAddr[];
  unread: boolean; starred: boolean; attachment: boolean; inInbox: boolean; draft: boolean;
};
/** One page of a view. `ids`: every email on it, in Gmail's order: one with no row is one Google wouldn't give just now
 *  (left out when it can't be known: a mail function from before this never says). */
export type MailPage = { threads: MailThreadRow[]; nextPage: string | null; ids?: string[] };
export type MailAttachment = { id: string; filename: string; mimeType: string; size: number };
export type MailMessage = {
  id: string; from: MailAddr | null; to: MailAddr[]; cc: MailAddr[]; date: number; subject: string;
  snippet: string; html: string; text: string; attachments: MailAttachment[]; unread: boolean;
};
export type MailOp = "archive" | "inbox" | "read" | "unread" | "star" | "unstar" | "spam" | "notspam" | "trash" | "untrash";
export type MailDraft = { to: string; cc: string; bcc: string; subject: string; text: string; threadId?: string };

export class MailError extends Error {
  constructor(message: string, public status = 0, public reason?: string) { super(message); this.name = "MailError"; }
}

const MAIL_FN = (import.meta.env.VITE_SUPABASE_URL || "") + "/functions/v1/mail";

/** Is the mail function installed? Asked once a session with a plain GET (no sign-in, so no
 *  preflight): before it's deployed the platform's 404 is readable, where a signed-in request
 *  would be blocked as cross-origin and log an error. */
let installed: Promise<boolean> | null = null;
export function mailInstalled(): Promise<boolean> {
  return installed ??= fetch(`${MAIL_FN}?action=ping`).then(
    async (r) => {
      if (r.ok) return true;
      const b = await r.json().catch(() => ({})) as { code?: string };
      if (r.status === 404 && (b.code === "NOT_FOUND" || !b.code)) return false;
      installed = null; // something else went wrong: ask again next time
      return true;
    },
    () => { installed = null; return true; }, // offline: let the real call say so
  );
}
/** tests: forget the answer */
export const resetMailInstalled = () => { installed = null; };

async function call(qs: Record<string, string>, body?: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (!supabase) throw new MailError("Mail needs the live Kanbo.");
  if (!(await mailInstalled())) throw new MailError("Mail isn't switched on in Kanbo yet.", 404, "not_deployed");
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new MailError("Not signed in.");
  const headers: Record<string, string> = { apikey: import.meta.env.VITE_SUPABASE_ANON_KEY || "", Authorization: `Bearer ${token}` };
  let res: Response;
  try {
    res = await fetch(`${MAIL_FN}?${new URLSearchParams(qs)}`, body
      ? { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(body) }
      : { headers });
  } catch {
    throw new MailError("Couldn't reach Kanbo. Check your connection and try again.");
  }
  const out = await res.json().catch(() => ({})) as { error?: string; reason?: string };
  // a Kanbo whose mail function isn't deployed yet answers 404 with no error text
  if (res.status === 404 && !out.error) throw new MailError("Mail isn't switched on in Kanbo yet.", 404, "not_deployed");
  // (a mail function from before 30 Dec goes on to name a page in Settings that isn't there: Mail has its own button)
  if (!res.ok) throw new MailError(out.error?.replace(/ Reconnect it in Settings › Accounts\.$/, "") || `Mail request failed (${res.status})`, res.status, out.reason);
  return out as Record<string, unknown>;
}

/* ---------- reshaping what comes back ---------- */
const str = (v: unknown, max = 2000) => (typeof v === "string" ? v.slice(0, max) : "");
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const addr = (v: unknown): MailAddr | null => {
  const a = v as Record<string, unknown> | null;
  const email = str(a?.email, 320);
  return email ? { name: str(a?.name, 200), email } : null;
};
const addrs = (v: unknown): MailAddr[] => (Array.isArray(v) ? v.map(addr).filter((a): a is MailAddr => !!a) : []);
export const toAccount = (v: unknown): MailAccount | null => {
  const a = v as Record<string, unknown> | null;
  const id = str(a?.id, 64), email = str(a?.accountEmail, 320);
  const provider = a?.provider === "microsoft" ? "microsoft" : a?.provider === "google" ? "google" : null;
  return id && email && provider ? { id, provider, accountEmail: email } : null;
};
export const toThreadRow = (v: unknown): MailThreadRow | null => {
  const t = v as Record<string, unknown> | null;
  const id = str(t?.id, 64);
  if (!id) return null;
  return {
    id, subject: str(t!.subject, 500), snippet: str(t!.snippet, 300), date: num(t!.date), count: Math.max(1, num(t!.count)),
    participants: addrs(t!.participants), unread: t!.unread === true, starred: t!.starred === true,
    attachment: t!.attachment === true, inInbox: t!.inInbox === true, draft: t!.draft === true,
  };
};
const toAttachment = (v: unknown): MailAttachment | null => {
  const a = v as Record<string, unknown> | null;
  const id = str(a?.id, 2048);
  return id ? { id, filename: str(a!.filename, 255) || "attachment", mimeType: str(a!.mimeType, 100), size: num(a!.size) } : null;
};
export const toMessage = (v: unknown): MailMessage | null => {
  const m = v as Record<string, unknown> | null;
  const id = str(m?.id, 64);
  if (!id) return null;
  return {
    id, from: addr(m!.from), to: addrs(m!.to), cc: addrs(m!.cc), date: num(m!.date), subject: str(m!.subject, 500),
    snippet: str(m!.snippet, 300), html: str(m!.html, 400_000), text: str(m!.text, 400_000),
    attachments: Array.isArray(m!.attachments) ? m!.attachments.map(toAttachment).filter((a): a is MailAttachment => !!a) : [],
    unread: m!.unread === true,
  };
};

/* ---------- the calls ---------- */
/** When the list's next page first came with nothing on it (0: it hasn't). */
let noneSince = 0;

export const mailApi = {
  get live(): boolean { return !!supabase; },

  async accounts(): Promise<MailAccount[]> {
    if (!supabase) return demoMail.accounts();
    const b = await call({ action: "accounts" });
    return Array.isArray(b.accounts) ? b.accounts.map(toAccount).filter((a): a is MailAccount => !!a) : [];
  },

  /** Google's consent screen. `hint`: go straight to that address (adding its mail after its calendar). */
  async connectUrl(provider: MailProvider, hint?: string): Promise<string> {
    if (!supabase) throw new MailError("The demo shows example mailboxes. Sign in to Kanbo to connect your own.");
    const b = await call({ action: "connect", provider, ...(hint ? { hint } : {}), ...fromPhone() });
    if (typeof b.url !== "string" || !/^https:\/\/accounts\.google\.com\//.test(b.url)) throw new MailError("Couldn't start the connection.");
    return b.url;
  },

  async finish(state: string, code: string): Promise<{ accountEmail: string; accountId: string }> {
    const b = await call({}, { action: "finish", state, code });
    return { accountEmail: str(b.accountEmail, 320), accountId: str(b.accountId, 64) };
  },

  async disconnect(accountId: string): Promise<void> {
    if (!supabase) { demoMail.disconnect(accountId); return; }
    await call({}, { action: "disconnect", account: accountId });
  },

  /** One page of a view, or of a search in it; or, given `only`, just those of its emails. */
  async threads(accountId: string, view: string, q = "", page?: string, only?: string[]): Promise<MailPage> {
    if (!supabase) { const d = await demoMail.threads(accountId, view, q); return { ...d, ids: d.threads.map((t) => t.id) }; }
    const b = await call({ action: "threads", account: accountId, view, ...(q ? { q } : {}), ...(page ? { page } : {}), ...(only ? { ids: only.join() } : {}) });
    const threads = Array.isArray(b.threads) ? b.threads.map(toThreadRow).filter((t): t is MailThreadRow => !!t) : [];
    const nextPage = typeof b.nextPage === "string" && b.nextPage ? b.nextPage : null;
    const ids = Array.isArray(b.ids) ? b.ids.map((id) => str(id, 64)).filter(Boolean) : undefined;
    // an older function's page with nothing on it, though there was more to come: Google refused it, or it has been
    // emptied since. It can't say which, so what's said is true of both, and the same page is the next one to ask for.
    // (Google allows so much a minute: still nothing on the last page after that long, and there's no more to come)
    noneSince = page && !threads.length ? noneSince || Date.now() : 0;
    if (!ids && !threads.length && (nextPage || page && Date.now() - noneSince < 60_000)) throw new MailError(`No ${page ? "more " : ""}emails to show just now. Try again in a minute.`);
    return { threads, nextPage, ids };
  },

  /** Unread threads per built-in view (drafts: how many there are). One Google wouldn't give is left out. */
  async counts(accountId: string): Promise<Record<string, number>> {
    if (!supabase) return demoMail.counts(accountId);
    const b = await call({ action: "counts", account: accountId });
    const c = (b.counts ?? {}) as Record<string, unknown>;
    const out: Record<string, number> = {};
    for (const k of ["important", "news", "notifications", "all", "spam", "drafts"]) if (typeof c[k] === "number") out[k] = Math.max(0, Math.floor(num(c[k])));
    return out;
  },

  async thread(accountId: string, id: string): Promise<MailMessage[]> {
    if (!supabase) return demoMail.thread(accountId, id);
    const b = await call({ action: "thread", account: accountId, id });
    return Array.isArray(b.messages) ? b.messages.map(toMessage).filter((m): m is MailMessage => !!m) : [];
  },

  async modify(accountId: string, ids: string[], op: MailOp): Promise<void> {
    if (!supabase) { demoMail.modify(accountId, ids, op); return; }
    await call({}, { action: "modify", account: accountId, ids, op });
  },

  async send(accountId: string, d: MailDraft): Promise<void> {
    if (!supabase) { demoMail.send(accountId, d); return; }
    await call({}, { action: "send", account: accountId, to: d.to, cc: d.cc, bcc: d.bcc, subject: d.subject, text: d.text, ...(d.threadId ? { threadId: d.threadId } : {}) });
  },

  /** An attachment's bytes, as a Blob to save. */
  async attachment(accountId: string, messageId: string, a: MailAttachment): Promise<Blob> {
    if (!supabase) return new Blob([`Example attachment: ${a.filename}`], { type: "text/plain" });
    const b = await call({ action: "attachment", account: accountId, message: messageId, id: a.id });
    const data = str(b.data, 40_000_000);
    const bin = atob(data.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(data.length / 4) * 4, "="));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: a.mimeType || "application/octet-stream" });
  },
};

/** Gmail's own page for a thread, opened as that account. */
export const gmailLink = (accountEmail: string, threadId: string) =>
  `https://mail.google.com/mail/u/${encodeURIComponent(accountEmail)}/#all/${encodeURIComponent(threadId)}`;
