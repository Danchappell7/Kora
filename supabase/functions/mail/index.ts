// ============================================================
// KANBO — Mail in Kanbo (database 0061). Your Gmail inside Kanbo.
//
// Kanbo never stores mail: every list, thread and attachment is read from
// Google when you open it, with the account's token. Tokens live in
// mail_accounts (service role only) and never reach the browser; the app only
// ever sees an account's id, provider and address.
//
//   GET  /mail?action=ping                                     (open) -> { ok } (is Mail installed?)
//   GET  /mail?action=connect&provider=google[&hint=<address>] (JWT) -> { url }
//   GET  /mail/callback?code=..&state=..                       (open) -> 302 to app (?mail=finish…)
//   POST /mail { action:"finish", state, code }                (JWT) -> { ok, provider, accountEmail, accountId }
//   GET  /mail?action=accounts                                 (JWT) -> { accounts: [{ id, provider, accountEmail }] }
//   POST /mail { action:"disconnect", account }                (JWT) -> { ok }
//   GET  /mail?action=threads&account=..&view=..&q=..&page=..  (JWT) -> { threads, nextPage, ids } (ids: every email on the page, in Gmail's order,
//                                                                 those Google wouldn't give just now too: they have no thread)
//   GET  /mail?action=threads&account=..&view=..&q=..&ids=a,b  (JWT) -> the same, for just those (50 at most)
//   GET  /mail?action=counts&account=..                        (JWT) -> { counts: { important, news, notifications, all, spam, drafts } } (null: Google wouldn't say)
//   GET  /mail?action=thread&account=..&id=..                  (JWT) -> { id, messages }
//   POST /mail { action:"send", account, to, cc, bcc, subject, text, threadId? } (JWT) -> { ok, id, threadId }
//   POST /mail { action:"modify", account, ids, op }           (JWT) -> { ok, done }
//   GET  /mail?action=attachment&account=..&message=..&id=..   (JWT) -> { data (base64url), size }
//
// The handshake is the calendar's app-finish one: the callback never touches
// the code; it hands it to the app, which finishes as the signed-in person,
// who must be the one who started it. States are single use, 10 minutes.
//
// Deploy:  supabase functions deploy mail --no-verify-jwt
//   (we check the JWT ourselves; Google's redirect carries none)
// Secrets: GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, APP_URL (the calendar's).
// Google Cloud: Gmail API enabled, the gmail.modify scope on the consent
// screen, and <SUPABASE_URL>/functions/v1/mail/callback as a redirect URI.
//
// Disconnecting deletes Kanbo's copy of the tokens; it doesn't revoke the
// Google grant, because Google revokes per app, which would also cut off
// that account's calendar in Kanbo.
// ============================================================
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { closedFor } from "../_shared/door.ts";
import { cleanIdentity, idTokenIdentity, isUuid, mapLimit, sameEmail, TimeoutError, withTimeout } from "../_shared/calendars.ts";
import { homeOf, phoneMark } from "../_shared/phoneApp.ts";
import {
  buildMime, checkOutgoing, cleanLine, gmailQuery, isAttachmentId, isEmail, isGmailId, isPageToken, labelChange,
  MAIL_ACTIONS, parseAddressesStrict, replySubject, summariseThread, toBase64Url, toMessage, type Addr, type MailAction,
} from "../_shared/mailGmail.ts";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;
const APP_URL = (Deno.env.get("APP_URL") || "https://www.kanbo.co.uk").replace(/\/+$/, "");
const REDIRECT_URI = `${SUPABASE_URL}/functions/v1/mail/callback`;
const STATE_TTL_MS = 10 * 60 * 1000;
const STATE_PREFIX = "app.";
const CALL_MS = 10_000;
const AGAIN_MS = 2_000; // before asking once more for what Gmail refused
const PAGE = 25;
const GMAIL = "https://gmail.googleapis.com/gmail/v1/users/me";
const GMAIL_SCOPE = "https://www.googleapis.com/auth/gmail.modify";
const MAX_ATTACHMENT = 25 * 1024 * 1024;
/** The label that keeps an email in each view (one of your own goes by a search, so has none). */
const KEPT_BY: Record<string, string> = {
  important: "INBOX", news: "INBOX", notifications: "INBOX", all: "INBOX", starred: "STARRED", sent: "SENT", drafts: "DRAFT", spam: "SPAM", bin: "TRASH",
};

const GOOGLE = {
  authUrl: "https://accounts.google.com/o/oauth2/v2/auth",
  tokenUrl: "https://oauth2.googleapis.com/token",
  scope: `openid email ${GMAIL_SCOPE}`,
  clientId: () => Deno.env.get("GOOGLE_CLIENT_ID") || "",
  clientSecret: () => Deno.env.get("GOOGLE_CLIENT_SECRET") || "",
};

const admin = createClient(SUPABASE_URL, SERVICE_KEY);

type Account = { id: string; user_id: string; provider: string; account_email: string; access_token: string; refresh_token: string | null; expires_at: string | null };
type TokenResponse = { access_token: string; refresh_token?: string; expires_in?: number; scope?: string; id_token?: string };

/** Why a mailbox couldn't be read: "reconnect" when Google wants a fresh sign-in. */
class MailError extends Error {
  constructor(public reason: "reconnect" | "unavailable" | "timeout" | "missing", message: string) { super(message); this.name = "MailError"; }
}

async function getUser(req: Request) {
  const authHeader = req.headers.get("Authorization") ?? "";
  if (!authHeader) return null;
  const supa = createClient(SUPABASE_URL, ANON_KEY, { global: { headers: { Authorization: authHeader } } });
  const { data } = await supa.auth.getUser();
  return data?.user ?? null;
}

async function exchangeToken(params: Record<string, string>): Promise<TokenResponse> {
  const body = new URLSearchParams({ client_id: GOOGLE.clientId(), client_secret: GOOGLE.clientSecret(), ...params });
  let r: Response;
  try {
    r = await withTimeout((signal) => fetch(GOOGLE.tokenUrl, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body, signal }), CALL_MS);
  } catch (e) {
    throw new MailError(e instanceof TimeoutError ? "timeout" : "unavailable", "token endpoint unreachable");
  }
  // (the body can echo the code or refresh token: never put it in the error)
  if (!r.ok) { await r.body?.cancel().catch(() => {}); throw new MailError(r.status === 400 || r.status === 401 ? "reconnect" : "unavailable", `token exchange failed: ${r.status}`); }
  return await r.json() as TokenResponse;
}

async function freshToken(acc: Account): Promise<string> {
  const exp = acc.expires_at ? Date.parse(acc.expires_at) : 0;
  if (exp - Date.now() > 60_000) return acc.access_token;
  if (!acc.refresh_token) throw new MailError("reconnect", "no refresh token");
  const tok = await exchangeToken({ grant_type: "refresh_token", refresh_token: acc.refresh_token });
  const expires_at = tok.expires_in ? new Date(Date.now() + tok.expires_in * 1000).toISOString() : null;
  await admin.from("mail_accounts").update({
    access_token: tok.access_token, refresh_token: tok.refresh_token ?? acc.refresh_token, expires_at, updated_at: new Date().toISOString(),
  }).eq("id", acc.id);
  acc.access_token = tok.access_token; acc.expires_at = expires_at;
  return tok.access_token;
}

/** Call Gmail as the account, under a timeout. 401/403 mean "sign in again". */
async function gmail(acc: Account, path: string, init: { method?: string; body?: unknown; query?: Record<string, string | string[] | undefined> } = {}): Promise<Record<string, unknown>> {
  const token = await freshToken(acc);
  const url = new URL(GMAIL + path);
  for (const [k, v] of Object.entries(init.query ?? {})) {
    if (v === undefined) continue;
    for (const one of Array.isArray(v) ? v : [v]) url.searchParams.append(k, one);
  }
  let r: Response;
  try {
    r = await withTimeout((signal) => fetch(url, {
      method: init.method ?? "GET", signal,
      headers: { Authorization: `Bearer ${token}`, ...(init.body ? { "Content-Type": "application/json" } : {}) },
      // (a Blob, which is read as it goes: when a line dies before the answer, newer versions of Deno ask the same again by themselves, and Google may have sent the email already)
      body: init.body ? new Blob([JSON.stringify(init.body)]) : undefined,
    }), CALL_MS);
  } catch (e) {
    throw new MailError(e instanceof TimeoutError ? "timeout" : "unavailable", "gmail unreachable");
  }
  if (!r.ok) {
    // a 403 is a missing permission (sign in again) or Gmail's rate limit (try again shortly)
    const detail = r.status === 403 ? (await r.text().catch(() => "")).slice(0, 2000) : (await r.body?.cancel().catch(() => {}), "");
    if (r.status === 401) throw new MailError("reconnect", "gmail 401");
    if (r.status === 403) throw new MailError(/rateLimit|quota|userRateLimitExceeded|backendError/i.test(detail) ? "unavailable" : "reconnect", "gmail 403");
    if (r.status === 429) throw new MailError("unavailable", "gmail 429");
    if (r.status === 404) throw new MailError("missing", "gmail 404");
    throw new MailError("unavailable", `gmail ${r.status}`);
  }
  if (r.status === 204) return {};
  return await r.json();
}

const fail = (e: unknown, who: string) => {
  const reason = e instanceof MailError ? e.reason : e instanceof TimeoutError ? "timeout" : "unavailable";
  if (reason === "reconnect") return json({ error: `Google wants you to sign in to ${who} again.`, reason }, 409);
  if (reason === "missing") return json({ error: "That email isn't there any more.", reason }, 404);
  return json({ error: `Couldn't reach ${who} just now. Try again in a moment.`, reason }, 502);
};

async function ownAccount(userId: string, id: unknown): Promise<Account | null> {
  if (!isUuid(id)) return null;
  const { data } = await admin.from("mail_accounts").select("id, user_id, provider, account_email, access_token, refresh_token, expires_at")
    .eq("id", id).eq("user_id", userId).maybeSingle();
  return (data as Account | null) ?? null;
}

/** Who the person approved: the id_token's email, else Google's userinfo. */
async function whoConnected(tok: TokenResponse): Promise<string> {
  const fromToken = idTokenIdentity(tok.id_token).email;
  if (fromToken) return fromToken;
  try {
    const r = await withTimeout((signal) => fetch("https://www.googleapis.com/oauth2/v2/userinfo", { headers: { Authorization: `Bearer ${tok.access_token}` }, signal }), CALL_MS);
    if (r.ok) return cleanIdentity((await r.json()).email);
    await r.body?.cancel().catch(() => {});
  } catch { /* named below or refused */ }
  return "";
}

/** Addresses from the app: strings or {name,email}; invalid ones refused. */
function addrList(v: unknown): Addr[] | null {
  if (v === undefined || v === null || v === "") return [];
  const items = Array.isArray(v) ? v : [v];
  const out: Addr[] = [];
  for (const it of items) {
    if (typeof it === "string") {
      const parsed = parseAddressesStrict(it);
      if (!parsed) return null;
      out.push(...parsed);
    } else if (it && typeof it === "object" && isEmail(String((it as Addr).email ?? "").toLowerCase())) {
      out.push({ name: cleanLine((it as Addr).name, 200), email: String((it as Addr).email).toLowerCase() });
    } else return null;
  }
  return out;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const url = new URL(req.url);

  // ---- Google's redirect (no JWT): hand the code to the app ----
  if (url.pathname.endsWith("/callback")) {
    const code = url.searchParams.get("code");
    const state = url.searchParams.get("state");
    const back = (qs: Record<string, string>) => Response.redirect(`${homeOf(state, STATE_PREFIX, APP_URL)}/?${new URLSearchParams(qs)}`, 302);
    try {
      if (!state || !state.startsWith(STATE_PREFIX)) return back({ mail: "error" });
      const { data: st } = await admin.from("oauth_states").select("*").eq("state", state).maybeSingle();
      if (!st || !String(st.provider).startsWith("mail:") || Date.now() - new Date(st.created_at).getTime() > STATE_TTL_MS || !code) {
        if (st) await admin.from("oauth_states").delete().eq("state", state); // cancelled or stale
        return back({ mail: "error" });
      }
      return back({ mail: "finish", mail_state: state, mail_code: code });
    } catch (e) {
      console.error("mail callback error", e instanceof Error ? e.message : "error");
      return back({ mail: "error" });
    }
  }

  const body: Record<string, unknown> = req.method === "POST" ? await req.json().catch(() => ({})) ?? {} : {};
  const param = (k: string) => url.searchParams.get(k) ?? (body[k] === undefined ? null : body[k]);
  const action = String(param("action") ?? "");
  // is Mail installed? (the app asks before anything signed in, so a Kanbo without this function
  // answers a plain, readable 404 instead of a blocked cross-origin request)
  if (action === "ping") return json({ ok: true });
  const user = await getUser(req);
  if (!user) return json({ error: "unauthorized" }, 401);

  try {
    if (action === "connect") {
      const provider = String(param("provider") ?? "google");
      if (provider === "microsoft") return json({ error: "Outlook mail is coming next. Gmail works now." }, 400);
      if (provider !== "google") return json({ error: "unknown provider" }, 400);
      if (!GOOGLE.clientId()) return json({ error: "Gmail isn't set up in Kanbo yet." }, 400);
      // before Google's page: it lets a hundred people in all do this until it has looked at Kanbo (0068)
      const closed = await closedFor(admin, user.id, "mailbox");
      if (closed) return json({ error: closed, reason: "not_yet" }, 403);
      const hint = String(param("hint") ?? "").trim().toLowerCase();
      const state = STATE_PREFIX + phoneMark(param("from")) + crypto.randomUUID();
      await admin.from("oauth_states").delete().lt("created_at", new Date(Date.now() - STATE_TTL_MS).toISOString());
      const ins = await admin.from("oauth_states").insert({ state, user_id: user.id, provider: "mail:google" });
      if (ins.error) throw new Error(ins.error.message);
      const auth = new URL(GOOGLE.authUrl);
      auth.searchParams.set("client_id", GOOGLE.clientId());
      auth.searchParams.set("redirect_uri", REDIRECT_URI);
      auth.searchParams.set("response_type", "code");
      auth.searchParams.set("scope", GOOGLE.scope);
      auth.searchParams.set("state", state);
      auth.searchParams.set("access_type", "offline");
      // a hint (adding this address's mail after its calendar) goes straight to
      // that account; otherwise always ask which account, so a second can be added
      if (isEmail(hint)) { auth.searchParams.set("login_hint", hint); auth.searchParams.set("prompt", "consent"); }
      else auth.searchParams.set("prompt", "select_account consent");
      return json({ url: auth.toString() });
    }

    if (action === "finish") {
      const state = String(param("state") ?? ""), code = String(param("code") ?? "");
      if (!state || !code || code.length > 2048) return json({ error: "missing state or code" }, 400);
      const { data: st } = await admin.from("oauth_states").select("*").eq("state", state).maybeSingle();
      if (!st || !String(st.provider).startsWith("mail:")) return json({ error: "This link has expired. Please connect again." }, 400);
      await admin.from("oauth_states").delete().eq("state", state); // single use, whoever presents it
      if (st.user_id !== user.id) return json({ error: "This was started from a different Kanbo account. Please connect again from your own account." }, 403);
      if (Date.now() - new Date(st.created_at).getTime() > STATE_TTL_MS) return json({ error: "This link has expired. Please connect again." }, 400);

      let tok: TokenResponse;
      try { tok = await exchangeToken({ grant_type: "authorization_code", code, redirect_uri: REDIRECT_URI }); }
      catch { return json({ error: "Couldn't finish connecting that mailbox. Please try again." }, 502); }
      if (!String(tok.scope ?? "").split(/\s+/).includes(GMAIL_SCOPE)) {
        return json({ error: "Kanbo needs permission to read and send your Gmail. Connect again and tick the Gmail box on Google's screen.", reason: "scope" }, 400);
      }
      const email = (await whoConnected(tok)).toLowerCase();
      if (!isEmail(email)) return json({ error: "Couldn't tell which Google account that was, so it wasn't connected. Please try again." }, 502);
      const now = new Date().toISOString();
      const fresh = {
        access_token: tok.access_token, scope: tok.scope ?? GOOGLE.scope, updated_at: now,
        expires_at: tok.expires_in ? new Date(Date.now() + tok.expires_in * 1000).toISOString() : null,
      };
      const { data: rows, error } = await admin.from("mail_accounts").select("id, account_email, refresh_token").eq("user_id", user.id).eq("provider", "google");
      if (error) throw new Error(error.message);
      const mine = (rows ?? []).find((r) => sameEmail(r.account_email, email));
      let id: string;
      if (mine) {
        const up = await admin.from("mail_accounts").update({ ...fresh, refresh_token: tok.refresh_token ?? mine.refresh_token ?? null }).eq("id", mine.id);
        if (up.error) throw new Error(up.error.message);
        id = mine.id;
      } else {
        const ins = await admin.from("mail_accounts").insert({ user_id: user.id, provider: "google", account_email: email, refresh_token: tok.refresh_token ?? null, created_at: now, ...fresh }).select("id").single();
        if (ins.error) throw new Error(ins.error.message);
        id = (ins.data as { id: string }).id;
      }
      return json({ ok: true, provider: "google", accountEmail: email, accountId: id });
    }

    if (action === "accounts") {
      const { data, error } = await admin.from("mail_accounts").select("id, provider, account_email, created_at").eq("user_id", user.id).order("created_at");
      if (error) throw new Error(error.message);
      return json({ accounts: (data ?? []).map((a) => ({ id: a.id, provider: a.provider, accountEmail: a.account_email })) });
    }

    if (action === "disconnect") {
      const acc = await ownAccount(user.id, param("account"));
      if (!acc) return json({ ok: true });
      const { error } = await admin.from("mail_accounts").delete().eq("id", acc.id).eq("user_id", user.id);
      if (error) throw new Error(error.message);
      return json({ ok: true });
    }

    // ---- everything below reads or changes one mailbox ----
    const acc = await ownAccount(user.id, param("account"));
    if (!acc) return json({ error: "That mailbox isn't connected any more." }, 404);
    const who = acc.account_email;

    try {
      if (action === "threads") {
        const view = String(param("view") ?? "all"), search = String(param("q") ?? "").trim(), page = param("page");
        const { q, includeSpamTrash, labelIds } = gmailQuery(view, search);
        // Try again asks for just the ones that didn't come: reading the whole page again could leave out the same ones
        const only = String(param("ids") ?? "").split(",").filter(isGmailId).slice(0, 50);
        const list: Record<string, unknown> = only.length ? {} : await gmail(acc, "/threads", { query: {
          maxResults: String(PAGE), q: q || undefined, includeSpamTrash: includeSpamTrash ? "true" : undefined,
          labelIds: labelIds.length ? labelIds : undefined,
          pageToken: isPageToken(page) ? page : undefined,
        } });
        const ids = only.length ? only : ((list.threads ?? []) as { id?: string }[]).map((t) => t.id).filter(isGmailId);
        // one asked for by itself may have left the view since: archived on a phone, say, or deleted. (A search from All is of
        // all mail, but like any other it leaves out what's in the bin or in spam unless it names them, as those two views do)
        const label = view === "all" && search ? undefined : KEPT_BY[view], binToo = /\b(trash|bin|spam|anywhere)\b/i.test(q);
        const here = ({ labelIds: on = [] }: { labelIds?: string[] }) => (!label || on.includes(label)) && (binToo || !(on.includes("TRASH") || on.includes("SPAM")));
        const read = async (id: string) => {
          const t = await gmail(acc, `/threads/${id}`, { query: { format: "metadata", metadataHeaders: ["From", "Subject", "Content-Type"] } });
          if (only.length && !((t.messages ?? []) as { labelIds?: string[] }[]).some(here)) throw new MailError("missing", "not in the view any more");
          return t;
        };
        const got = await mapLimit(ids, 10, read);
        // Google gives each address so much a minute, then refuses: ask once more, shortly, for any
        // that failed (one that's simply gone since the list was made isn't missing)
        const gone = (r: PromiseSettledResult<unknown>) => r.status === "rejected" && r.reason?.reason === "missing";
        const failed = () => got.flatMap((r, i) => r.status === "rejected" && !gone(r) ? [{ i, why: r.reason }] : []);
        const again = failed();
        if (again.length) {
          await new Promise((go) => setTimeout(go, AGAIN_MS));
          (await mapLimit(again, 10, ({ i }) => read(ids[i]))).forEach((r, k) => { got[again[k].i] = r; });
        }
        const threads = got.flatMap((r) => r.status === "fulfilled" ? [summariseThread(r.value as never, who)] : []);
        const left = failed();
        // none could be read: say why, never "nothing here" (if Google wants a sign-in, say that)
        if (left.length && !threads.length) throw (left.find((f) => f.why?.reason === "reconnect") ?? left[0]).why;
        return json({ threads, nextPage: isPageToken(list.nextPageToken) ? list.nextPageToken : null, ids: ids.filter((_, i) => !gone(got[i])) });
      }

      if (action === "counts") {
        // unread threads per view, from Gmail's own label counts (drafts: how many)
        const LABELS = ["INBOX", "CATEGORY_PERSONAL", "CATEGORY_PROMOTIONS", "CATEGORY_UPDATES", "CATEGORY_FORUMS", "CATEGORY_SOCIAL", "SPAM", "DRAFT"];
        const got = await mapLimit(LABELS, 8, (l) => gmail(acc, `/labels/${l}`));
        const n = (l: string, k = "threadsUnread") => {
          const r = got[LABELS.indexOf(l)];
          return r.status === "fulfilled" ? Math.max(0, Number((r.value as Record<string, unknown>)[k] ?? 0) || 0) : NaN; // (null to the app: not known isn't none)
        };
        if (got.every((r) => r.status === "rejected")) throw (got[0] as PromiseRejectedResult).reason;
        return json({ counts: {
          important: n("CATEGORY_PERSONAL"), news: n("CATEGORY_PROMOTIONS"),
          notifications: n("CATEGORY_UPDATES") + n("CATEGORY_FORUMS") + n("CATEGORY_SOCIAL"),
          all: n("INBOX"), spam: n("SPAM"), drafts: n("DRAFT", "threadsTotal"),
        } });
      }

      if (action === "thread") {
        const id = param("id");
        if (!isGmailId(id)) return json({ error: "bad thread id" }, 400);
        const t = await gmail(acc, `/threads/${id}`, { query: { format: "full" } });
        const messages = ((t.messages ?? []) as never[]).map(toMessage).sort((a, b) => a.date - b.date);
        // a very long thread: the last 30 in full, the older ones as their snippets (Open in Gmail has them all)
        const cut = Math.max(0, messages.length - 30);
        return json({ id, messages: messages.map((m, i) => (i < cut ? { ...m, html: "", text: m.snippet, attachments: [] } : m)) });
      }

      if (action === "modify") {
        const op = String(param("op") ?? "") as MailAction;
        if (!(MAIL_ACTIONS as readonly string[]).includes(op)) return json({ error: "unknown action" }, 400);
        const raw = param("ids");
        const ids = (Array.isArray(raw) ? raw : [raw]).filter(isGmailId).slice(0, 50) as string[];
        if (!ids.length) return json({ error: "no threads" }, 400);
        const change = labelChange(op);
        const done = await mapLimit(ids, 5, (id) =>
          change === "trash" || change === "untrash"
            ? gmail(acc, `/threads/${id}/${change}`, { method: "POST" })
            : gmail(acc, `/threads/${id}/modify`, { method: "POST", body: { addLabelIds: change.add, removeLabelIds: change.remove } }));
        const ok = done.filter((d) => d.status === "fulfilled").length;
        if (!ok) throw (done[0] as PromiseRejectedResult).reason;
        return json({ ok: true, done: ok });
      }

      if (action === "send") {
        const to = addrList(body.to), cc = addrList(body.cc), bcc = addrList(body.bcc);
        if (!to || !cc || !bcc) return json({ error: "One of those addresses doesn't look right." }, 400);
        const text = typeof body.text === "string" ? body.text : "";
        let subject = cleanLine(body.subject, 500);
        const threadId = isGmailId(body.threadId) ? body.threadId : undefined;
        let inReplyTo: string | undefined, references: string | undefined;
        if (threadId) {
          // reply headers come from Google, not from the browser
          const t = await gmail(acc, `/threads/${threadId}`, { query: { format: "metadata", metadataHeaders: ["Message-ID", "References", "Subject"] } });
          const msgs = ((t.messages ?? []) as never[]).map(toMessage).sort((a, b) => a.date - b.date);
          const last = msgs[msgs.length - 1];
          if (last) {
            inReplyTo = last.messageId || undefined;
            references = [last.references, last.messageId].filter(Boolean).join(" ");
            if (!subject) subject = replySubject(msgs[0].subject);
          }
        }
        // the name Gmail sends as (the account's default "send mail as")
        let name = "";
        try {
          const sa = await gmail(acc, "/settings/sendAs");
          const def = ((sa.sendAs ?? []) as { sendAsEmail?: string; displayName?: string; isDefault?: boolean }[])
            .find((s) => s.isDefault) ?? null;
          name = cleanLine(def?.displayName ?? "", 200);
        } catch { /* send without a name */ }
        const msg = { from: { name, email: who }, to, cc, bcc, subject, text, inReplyTo, references };
        const problem = checkOutgoing(msg);
        if (problem) return json({ error: problem }, 400);
        const sent = await gmail(acc, "/messages/send", { method: "POST", body: { raw: toBase64Url(buildMime(msg)), ...(threadId ? { threadId } : {}) } });
        return json({ ok: true, id: sent.id ?? null, threadId: sent.threadId ?? null });
      }

      if (action === "attachment") {
        const message = param("message"), id = param("id");
        if (!isGmailId(message) || !isAttachmentId(id)) return json({ error: "bad attachment" }, 400);
        const a = await gmail(acc, `/messages/${message}/attachments/${id}`);
        const size = Number(a.size ?? 0);
        if (size > MAX_ATTACHMENT) return json({ error: "That attachment is too big to open here. Open it in Gmail." }, 413);
        return json({ data: typeof a.data === "string" ? a.data : "", size });
      }
    } catch (e) {
      console.warn("mail: provider call failed", action, e instanceof Error ? e.message : "error");
      return fail(e, who);
    }

    return json({ error: "unknown action" }, 400);
  } catch (e) {
    console.error("mail error", action, e instanceof Error ? e.message : "error");
    return json({ error: "Something went wrong. Please try again." }, 500);
  }
});
