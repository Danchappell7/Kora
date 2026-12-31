// ============================================================
// KANBO: the server's part of Sign in with Apple (0066 apple_grants).
//
// Signing in itself is between the person, Apple and Supabase: Supabase checks
// Apple's id_token. What's left for us is that Apple wants to be told when an
// account is deleted. For that we need a refresh token, and Apple gives one
// only for the code that comes with a sign-in, within five minutes. So the
// code is exchanged straight away, what Apple gives is kept, and it's handed
// back when the account goes (delete-account; daily-reminders tries again).
//
// Off without the secret APPLE_SIGNIN_KEY, or our team at Apple (appIds.ts).
// Nothing here logs a code, a token or anything about a person.
//
// Pure module (WebCrypto, `fetch` handed in): appleSignIn.test.ts.
// ============================================================
import { APP_IDS, type AppIds } from "./appIds.ts";
import type { Db } from "./limits.ts";
import { appleKey, appleToken, type SigningKey } from "./phonepush.ts";
import { b64urlDecode } from "./webpush.ts";

export interface AppleKeys { teamId: string; key: SigningKey; /** the app's id */ bundle: string; /** the website's */ services: string }
/** One row of apple_grants: who (`sub`) let which of our two ids (`client_id`) sign them in. */
export interface AppleGrant { sub: string; client_id: string; refresh_token: string }

const APPLE = "https://appleid.apple.com";
/** One question to Apple may take this long. */
const ASK_MS = 4000;

/** Null: it isn't set up. `get` is Deno.env.get. */
export function appleKeysFromEnv(get: (name: string) => string | undefined, ids: AppIds = APP_IDS): AppleKeys | null {
  const key = appleKey("APPLE_SIGNIN_KEY", get("APPLE_SIGNIN_KEY"), "Sign in with Apple is off until it is.");
  return key && /^[A-Z0-9]{10}$/.test(ids.team) ? { teamId: ids.team, key, bundle: ids.bundle, services: ids.services } : null;
}

/** What Apple calls our client secret: a token we sign ourselves, good for five minutes. */
export function appleClientSecret(k: AppleKeys, clientId: string, now = Date.now()): Promise<string> {
  const iat = Math.floor(now / 1000);
  return appleToken(k.key, { iss: k.teamId, iat, exp: iat + 300, aud: APPLE, sub: clientId });
}

async function ask(k: AppleKeys, clientId: string, path: string, form: Record<string, string>, f: typeof fetch): Promise<Response> {
  return await f(`${APPLE}${path}`, {
    method: "POST", redirect: "manual", signal: AbortSignal.timeout(ASK_MS), headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: clientId, client_secret: await appleClientSecret(k, clientId), ...form }).toString(),
  });
}
/** Apple's own word for what's wrong ("invalid_grant"), which is about us and never about the person. */
const reason = (o: unknown) => { const e = (o as { error?: unknown } | null)?.error; return typeof e === "string" && /^[a-z_]{1,40}$/.test(e) ? e : ""; };

/** A sign-in's code for who it is and their refresh token. `redirectUri` only for the website's: Apple checks it's the same one. Null when it can't; never throws. */
export async function exchangeAppleCode(k: AppleKeys, clientId: string, code: string, redirectUri: string | null, f: typeof fetch = fetch): Promise<{ sub: string; refreshToken: string } | null> {
  try {
    const res = await ask(k, clientId, "/auth/token", { grant_type: "authorization_code", code, ...(redirectUri ? { redirect_uri: redirectUri } : {}) }, f);
    const o = await res.json().catch(() => null) as { id_token?: unknown; refresh_token?: unknown } | null;
    if (!res.ok || typeof o?.id_token !== "string" || typeof o.refresh_token !== "string" || !o.refresh_token) {
      console.warn(`[apple] a code wasn't exchanged: HTTP ${res.status} ${reason(o)}`);
      return null;
    }
    // straight from Apple over TLS, so its signature needn't be checked (that's Supabase's job for the one that signs in)
    const c = JSON.parse(new TextDecoder().decode(b64urlDecode(o.id_token.split(".")[1] ?? ""))) as { iss?: unknown; aud?: unknown; sub?: unknown };
    return c.iss === APPLE && c.aud === clientId && typeof c.sub === "string" && c.sub ? { sub: c.sub, refreshToken: o.refresh_token } : null;
  } catch (e) { console.warn(`[apple] a code wasn't exchanged: ${(e as Error)?.name ?? "error"}`); return null; }
}

/** Does Apple take our key for this one of our two ids? Asked with a code that can't be one: Apple looks at the key first
 *  ("invalid_client"), then at the code ("invalid_grant"). A wrong key would only show the day an account is deleted. */
export async function checkAppleKey(k: AppleKeys, clientId: string, f: typeof fetch = fetch): Promise<"right" | "wrong" | "no answer"> {
  try {
    const why = reason(await (await ask(k, clientId, "/auth/token", { grant_type: "authorization_code", code: "only-checking-the-key" }, f)).json());
    return why === "invalid_grant" ? "right" : why === "invalid_client" ? "wrong" : "no answer";
  } catch { return "no answer"; }
}

/** Ends somebody's sign-in at Apple. Never throws. */
export async function revokeApple(k: AppleKeys, grant: Pick<AppleGrant, "client_id" | "refresh_token">, f: typeof fetch = fetch): Promise<boolean> {
  try {
    const res = await ask(k, grant.client_id, "/auth/revoke", { token: grant.refresh_token, token_type_hint: "refresh_token" }, f);
    if (!res.ok) console.warn(`[apple] a sign-in wasn't ended: HTTP ${res.status} ${reason(await res.json().catch(() => null))}`);
    return res.ok;
  } catch (e) { console.warn(`[apple] a sign-in wasn't ended: ${(e as Error)?.name ?? "error"}`); return false; }
}

/** The person's own ids at Apple, off the account as Supabase Auth gives it. */
export function appleSubs(user: { identities?: { provider?: string; identity_data?: Record<string, unknown> | null }[] | null }): string[] {
  return (user.identities ?? []).filter((i) => i.provider === "apple").map((i) => i.identity_data?.sub).filter((s): s is string => typeof s === "string" && !!s);
}

/** Keeps what an exchange gave. False: it couldn't (0066 isn't in). */
export async function keepAppleGrant(db: Db, clientId: string, got: { sub: string; refreshToken: string }): Promise<boolean> {
  const { error } = await db.from("apple_grants").upsert(
    { sub: got.sub, client_id: clientId, refresh_token: got.refreshToken, updated_at: new Date().toISOString(), tried_at: null }, { onConflict: "sub,client_id" });
  if (error) console.warn("[apple] a sign-in wasn't kept:", error.code ?? "");
  return !error;
}

/** Ends these at Apple, and forgets the ones that worked. */
async function endGrants(db: Db, k: AppleKeys, grants: AppleGrant[], f: typeof fetch): Promise<void> {
  await Promise.all(grants.map(async (g) => { if (await revokeApple(k, g, f)) await db.from("apple_grants").delete().eq("sub", g.sub).eq("client_id", g.client_id); }));
}

/** After an account was deleted: whatever its Apple ids still have there. What doesn't work is left for retryAppleOrphans. Never throws. */
export async function endAppleSignIns(db: Db, k: AppleKeys | null, subs: string[], f: typeof fetch = fetch): Promise<void> {
  if (!k || !subs.length) return;
  try {
    const { data } = await db.from("apple_grants").select("sub,client_id,refresh_token").in("sub", subs);
    await endGrants(db, k, (data ?? []) as AppleGrant[], f);
  } catch (e) { console.warn(`[apple] sign-ins weren't ended: ${(e as Error)?.name ?? "error"}`); }
}

/** Once a day: the ones nobody in Kanbo signs in with any more. Without 0066, nothing. Never throws. */
export async function retryAppleOrphans(db: { from: Db["from"]; rpc(fn: string, args?: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }> }, k: AppleKeys | null, f: typeof fetch = fetch): Promise<void> {
  if (!k) return;
  try {
    const { data } = await db.rpc("apple_orphans", { p_limit: 20 });
    if (Array.isArray(data)) await endGrants(db, k, data as AppleGrant[], f);
  } catch { /* tomorrow again */ }
}
