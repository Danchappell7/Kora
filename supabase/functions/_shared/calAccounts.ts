// ============================================================
// KANBO — a connected calendar account, ready to be used by a function: its
// provider, a fresh access token, and what it was allowed to do. Shared by
// `calendar` (its owner at work) and `book` (somebody picking a time in a
// booking link its owner made).
// What an account may do is read from what its owner really gave
// (calendar_connections.scope), never from what was asked for: Google lets
// people leave a box unticked.
// ============================================================
import { cleanIdentity, idTokenIdentity, isUuid, parseSelected, TimeoutError, withTimeout, type ProviderKey } from "./calendars.ts";

export interface Account {
  connectionId: string;
  userId: string;
  provider: ProviderKey;
  email: string;
  /** a token that is good for the next few minutes */
  token: string;
  /** its main calendar's own id, as far as Kanbo has seen it */
  main?: string;
  /** events may be added and changed with it */
  writes: boolean;
  /** Outlook: ids that stay the same when somebody puts an event in another calendar (Prefer: IdType="ImmutableId"). Whoever keeps an
   *  event's id asks for them, each time; the page, which reads its events anew, doesn't. */
  lasting?: boolean;
  /** The provider refused the token before its time: a new one, once (it's `token` from then on). refused: it has to be connected again;
   *  silent: that couldn't be found out. */
  renew?(): Promise<"ok" | "refused" | "silent">;
}
/** What's asked with: a token, and the way to a new one. */
export type Access = Pick<Account, "token" | "renew">;
/** why an account can't be used: it was disconnected or its permission taken back ("reconnect"), or the provider didn't answer */
export class AccountError extends Error {
  constructor(public reason: "gone" | "reconnect" | "unavailable", message: string) { super(message); this.name = "AccountError"; }
}

const G = "https://www.googleapis.com/auth/", M = "https://graph.microsoft.com/";
/** What each is asked for: Google, to read everything and to add and change events (never to share a calendar or delete one); Microsoft has
 *  one permission for both. User.Read names the account when nothing else does. */
export const SCOPES: Record<ProviderKey, string> = {
  google: `openid email ${G}calendar.readonly ${G}calendar.events`,
  microsoft: `openid email profile offline_access ${M}User.Read ${M}Calendars.ReadWrite`,
};
/** What they were asked for before Kanbo changed anything, and are until it may (_shared/calWrites.ts). */
export const READS: Record<ProviderKey, string> = {
  google: `openid email ${G}calendar.readonly`,
  microsoft: `openid email profile offline_access ${M}User.Read ${M}Calendars.Read`,
};
const given = (scope: unknown) => (typeof scope === "string" ? scope.split(/\s+/).filter(Boolean) : []);
/** Microsoft says its permissions back with or without the address in front, in any case. */
const bare = (s: string) => s.toLowerCase().replace(/^https:\/\/graph\.microsoft\.com\//, "");
export const mayRead = (p: ProviderKey, scope: unknown): boolean => p === "microsoft" || given(scope).some((s) => s === `${G}calendar.readonly` || s === `${G}calendar`);
export const mayWrite = (p: ProviderKey, scope: unknown): boolean => given(scope).some((s) => (p === "google" ? s === `${G}calendar.events` || s === `${G}calendar` : bare(s) === "calendars.readwrite" || bare(s) === "calendars.readwrite.shared"));

const TOKENS: Record<ProviderKey, { url: string; id: string; secret: string }> = {
  google: { url: "https://oauth2.googleapis.com/token", id: "GOOGLE_CLIENT_ID", secret: "GOOGLE_CLIENT_SECRET" },
  microsoft: { url: "https://login.microsoftonline.com/common/oauth2/v2.0/token", id: "MS_CLIENT_ID", secret: "MS_CLIENT_SECRET" },
};
/** one answer about a token */
const CALL_MS = 8_000;
/** What the token endpoint returns (the id_token when `openid` was asked for). */
export type TokenResponse = { access_token: string; refresh_token?: string; expires_in?: number; scope?: string; id_token?: string };
/** Swap a sign-in's code, or a refresh token, for tokens. Throws AccountError, or TimeoutError. */
export async function exchangeToken(p: ProviderKey, params: Record<string, string>): Promise<TokenResponse> {
  const t = TOKENS[p], body = new URLSearchParams({ client_id: Deno.env.get(t.id) || "", client_secret: Deno.env.get(t.secret) || "", ...params });
  const r = await withTimeout((signal) => fetch(t.url, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body, signal }), CALL_MS);
  // (the body can echo the code or refresh token: never put it in the error)
  if (!r.ok) { await r.body?.cancel().catch(() => {}); throw new AccountError(r.status === 400 || r.status === 401 ? "reconnect" : "unavailable", `${p} token exchange failed: ${r.status}`); }
  return await r.json() as TokenResponse;
}

export type Conn = Record<string, unknown> & { id: string; provider: ProviderKey; account_email?: string | null };
/** A connection's access token, renewed (and saved) when it has run out or is about to; `now`: whatever the clock says. */
// deno-lint-ignore no-explicit-any
export async function freshToken(admin: any, conn: Conn, now = false): Promise<string> {
  const expISO = conn.expires_at as string | null;
  const notExpired = expISO && new Date(expISO).getTime() - Date.now() > 60_000;
  if (notExpired && !now) return conn.access_token as string;
  if (!conn.refresh_token) return conn.access_token as string; // best effort
  const tok = await exchangeToken(conn.provider, { grant_type: "refresh_token", refresh_token: conn.refresh_token as string });
  const expires_at = tok.expires_in ? new Date(Date.now() + tok.expires_in * 1000).toISOString() : null;
  await admin.from("calendar_connections").update({
    access_token: tok.access_token,
    refresh_token: tok.refresh_token ?? conn.refresh_token, // Google omits on refresh
    expires_at, updated_at: new Date().toISOString(),
  }).eq("id", conn.id);
  conn.access_token = tok.access_token; conn.expires_at = expires_at;
  await learnAddress(admin, conn, tok);
  return tok.access_token;
}
/** A connection saved without its address (when the old function's profile
 *  call failed) learns it from the id_token a token refresh returns, so the
 *  same account added again is recognised rather than added twice. Best
 *  effort: if that account is already connected again under its address, the
 *  unique index refuses and the row stays as it is. */
// deno-lint-ignore no-explicit-any
async function learnAddress(admin: any, conn: Conn, tok: TokenResponse) {
  if (cleanIdentity(conn.account_email)) return;
  const who = idTokenIdentity(tok.id_token);
  const email = who.email || (conn.provider === "microsoft" ? who.username : "");
  if (!email) return;
  const { error } = await admin.from("calendar_connections").update({ account_email: email }).eq("id", conn.id);
  if (!error) conn.account_email = email;
}

/** A connection's token with the way to a new one: everybody who asks with this shares the one renewal. */
// deno-lint-ignore no-explicit-any
export async function accessTo(admin: any, conn: Conn): Promise<Access> {
  let again: ReturnType<NonNullable<Access["renew"]>> | undefined;
  const a: Access = {
    token: await freshToken(admin, conn),
    renew: () => (again ??= (async () => {
      if (!conn.refresh_token) return "refused";
      try { a.token = await freshToken(admin, conn, true); return "ok"; } catch (e) { return e instanceof AccountError && e.reason === "reconnect" ? "refused" : "silent"; }
    })()),
  };
  return a;
}

const NAMES: Record<ProviderKey, string> = { google: "Google", microsoft: "Outlook" };
/** One person's account. `admin`: a client with the service key. Throws AccountError. */
// deno-lint-ignore no-explicit-any
export async function accountFor(admin: any, userId: string, connectionId: string): Promise<Account> {
  const gone = () => new AccountError("gone", "That calendar account isn't connected any more.");
  if (!isUuid(connectionId) || !userId) throw gone();
  const { data, error } = await admin.from("calendar_connections").select("*").eq("user_id", userId).eq("id", connectionId).maybeSingle();
  if (error) throw new AccountError("unavailable", "Kanbo couldn't read that calendar account just now. Try again in a moment.");
  const conn = data as Conn | null;
  if (!conn || !TOKENS[conn.provider]) throw gone();
  const who = cleanIdentity(conn.account_email) || NAMES[conn.provider];
  let access: Access;
  try { access = await accessTo(admin, conn); }
  catch (e) {
    if (e instanceof AccountError && e.reason === "reconnect") throw new AccountError("reconnect", `Kanbo can't reach ${who} any more. Connect it again in Settings › Calendar.`);
    throw new AccountError("unavailable", e instanceof TimeoutError ? `${NAMES[conn.provider]} didn't answer. Try again in a moment.` : `Couldn't reach ${who} just now. Try again in a moment.`);
  }
  if (!access.token) throw new AccountError("reconnect", `Kanbo can't reach ${who} any more. Connect it again in Settings › Calendar.`);
  // (the same object: a renewal puts its token there)
  return Object.assign(access, { connectionId: conn.id, userId, provider: conn.provider, email: cleanIdentity(conn.account_email), writes: mayWrite(conn.provider, conn.scope), main: parseSelected(conn.selected_calendars)?.find((c) => c.primary)?.id });
}
