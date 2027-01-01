/* ============================================================
   KANBO — Sign in with Apple, all but the button.
   Apple's page answers with a form, sent to Kanbo's own function
   (supabase/functions/apple), which sends the person back here with the
   answer behind the #: /#apple=1&state=…&id_token=…. So:
   • askApple()      keeps a secret of this tab's own (state, nonce) and
                     leaves for Apple's page. The only part that knows how
                     Apple is asked: the phone app has one of its own.
   • at load         an answer in the address is taken out before anything
                     reads, reports or keeps the address, and compared with
                     what this tab kept: once, and for ten minutes. An answer
                     nobody here asked for is dropped without a word, as
                     anybody can send somebody a link.
   • settleApple()   hands it to Supabase, to sign in or to connect it.
   It's offered only when Supabase has Apple on and "Confirm email" on (why:
   googleSignIn.ts › readiness), and Kanbo's function says it has its keys.
   (No Supabase client in here: lib/supabase.ts loads this first.)
   ============================================================ */
import type { SupabaseClient } from "@supabase/supabase-js";
import { appleSheet, isIPad, platform, signInWindow } from "../lib/native";
import { friendlyAuthError } from "./authLinks";

/** What Apple calls Kanbo's website (its Services ID). Public anyway: it's in the address of Apple's page. */
const CLIENT_ID = "uk.co.kanbo.web";
export const APPLE_KEY = "kanbo-apple";
export const APPLE_KEEP_MS = 10 * 60_000;

export type AppleWhy = "in" | "connect";
interface Kept { state: string; nonce: string; why: AppleWhy; user?: string; at: number }
interface AppleToken { token: string; nonce: string; name?: string; /** the iPhone's: for keepCode() */ code?: string }
/** What came of asking. "left": this page is going, and the answer comes with the next one. */
export type AppleAnswer = AppleToken | { error: string } | { closed: true } | { left: true };
export interface AppleReturn { why: AppleWhy; user?: string; answer: AppleAnswer }

const base = () => ((import.meta.env.VITE_SUPABASE_URL as string | undefined) ?? "").trim().replace(/\/+$/, "");

/* ---------------- leaving for Apple's page ---------------- */

const random = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
async function sha256(text: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Apple gets the nonce's digest and puts it in the token; Supabase gets the nonce itself, and compares. */
export function appleAddress(supabaseUrl: string, state: string, nonceHash: string): string {
  const q = new URLSearchParams({
    client_id: CLIENT_ID, redirect_uri: `${supabaseUrl}/functions/v1/apple/callback`,
    response_type: "code id_token", response_mode: "form_post", scope: "name email", state, nonce: nonceHash,
  });
  return `${(import.meta.env.VITE_APPLE_PAGE as string | undefined) || "https://appleid.apple.com/auth/authorize"}?${q.toString().replace(/\+/g, "%20")}`;
}

/** Behind an object so tests can stub it (jsdom can't navigate). */
export const appleNav = { leave(url: string): void { window.location.assign(url); } };

/** Ask Apple who this is. `user`: whose account it's to be connected to. */
export async function askApple(why: AppleWhy, user?: string): Promise<AppleAnswer> {
  if (platform() !== "web") return askOnThePhone(why, user);
  try {
    const kept: Kept = { state: `web.${random()}`, nonce: random(), why, ...(user ? { user } : {}), at: Date.now() };
    const url = appleAddress(base(), kept.state, await sha256(kept.nonce));
    sessionStorage.setItem(APPLE_KEY, JSON.stringify(kept)); // (without it the answer couldn't be used)
    appleNav.leave(url);
    return { left: true };
  } catch { return { error: "Your browser is blocking what Sign in with Apple needs. Allow storage for this site, or sign in another way." }; }
}

/** In the app: the iPhone's own sheet, or on Android Apple's page in the phone's window. The answer comes back to this very call;
 *  only when the phone shut Kanbo meanwhile does it start the app anew (native.ts › arrive), so Android keeps the secret till then. */
async function askOnThePhone(why: AppleWhy, user?: string): Promise<AppleAnswer> {
  try {
    const nonce = random(), digest = await sha256(nonce);
    if (platform() === "ios") {
      const a = await appleSheet(digest), name = tidyName(a?.name ?? null);
      return a ? { token: a.token, nonce, ...(name ? { name } : {}), ...(a.code ? { code: a.code } : {}) } : { closed: true };
    }
    const kept: Kept = { state: `app.${random()}`, nonce, why, ...(user ? { user } : {}), at: Date.now() }, raw = JSON.stringify(kept);
    try { shelf().setItem(APPLE_KEY, raw); } catch { /* full: it works while Kanbo stays open */ }
    const back = await signInWindow(appleAddress(base(), kept.state, digest));
    if (!back) return { closed: true };
    forgetApple();
    return readAppleReturn(back.hash, raw, Date.now())?.answer ?? { error: DIDNT_COMPLETE };
  } catch (e) {
    return { error: /apple_unknown/.test(String((e as Error | null)?.message)) ? `Apple couldn’t sign you in. Check that this ${isIPad() ? "iPad" : "iPhone"} is signed in to your Apple Account in its Settings, then try again.` : DIDNT_COMPLETE };
  }
}
/** The iPhone's code goes to our function once they're in: with it, deleting the account can end the sign-in at Apple too. Nobody waits for it. */
export function keepCode(client: Pick<SupabaseClient, "functions">, answer: AppleAnswer): void {
  if ("code" in answer && answer.code) void client.functions.invoke("apple", { body: { action: "code", code: answer.code } }).catch(() => { /* daily life goes on without it */ });
}

/* ---------------- coming back ---------------- */

function readKept(raw: string | null): Kept | null {
  try {
    const k = JSON.parse(raw ?? "null") as Partial<Kept> | null;
    return k && typeof k.state === "string" && k.state && typeof k.nonce === "string" && k.nonce && typeof k.at === "number"
      && (k.why === "in" || (k.why === "connect" && typeof k.user === "string")) ? k as Kept : null;
  } catch { return null; }
}

/** The name Apple gives, the first time only: plain text, 80 characters. */
export function tidyName(raw: string | null): string | undefined {
  const s = (raw ?? "").replace(/\p{C}/gu, " ").replace(/\s+/g, " ").trim();
  return [...s].slice(0, 80).join("").trim() || undefined;
}

/** What came back, for the tab that asked. null: nobody here asked for this, so nothing is said. */
export function readAppleReturn(hash: string, raw: string | null, now: number): AppleReturn | null {
  const p = new URLSearchParams(hash.replace(/^#/, "")), kept = readKept(raw);
  if (p.get("apple") !== "1" || !kept || p.get("state") !== kept.state) return null;
  const back = { why: kept.why, ...(kept.user ? { user: kept.user } : {}) };
  const token = p.get("id_token"), error = p.get("error"), name = tidyName(p.get("name"));
  if (error === "cancelled") return { ...back, answer: { closed: true } };
  if (now - kept.at > APPLE_KEEP_MS || kept.at > now + 60_000) return { ...back, answer: { error: "That took too long, so Apple’s answer can’t be used any more. Please try again." } };
  if (error || !token) return { ...back, answer: { error: DIDNT_COMPLETE } };
  return { ...back, answer: { token, nonce: kept.nonce, ...(name ? { name } : {}) } };
}

/** This tab's; in the app, which has only one page and may be shut in between, the phone's. */
const shelf = (): Storage => (platform() === "web" ? sessionStorage : localStorage);

function takeReturn(): AppleReturn | null {
  const { hash, pathname, search } = window.location;
  if (!/^#apple=1(&|$)/.test(hash)) return null;
  try { window.history.replaceState(window.history.state, "", pathname + (search === "?apple=1" ? "" : search)); } catch { /* it works once anyway */ }
  let raw: string | null = null;
  try { raw = shelf().getItem(APPLE_KEY); } catch { /* blocked: then nobody asked */ }
  forgetApple();
  return readAppleReturn(hash, raw, Date.now());
}
/** Nothing Apple still sends is for this tab any more. */
export function forgetApple(): void { try { shelf().removeItem(APPLE_KEY); } catch { /* blocked */ } }

let back: AppleReturn | null = typeof window === "undefined" ? null : takeReturn();
/** What Apple sent back to this page, if it's for this. */
export const appleBack = (why: AppleWhy): AppleReturn | null => (back?.why === why ? back : null);
/** The same, for the one who uses it. */
export function takeAppleBack(why: AppleWhy): AppleReturn | null { const b = appleBack(why); if (b) back = null; return b; }

/* ---------------- on to Supabase ---------------- */

type Auth = Pick<SupabaseClient["auth"], "signInWithIdToken" | "linkIdentity" | "updateUser" | "getSession">;

/** Use what Apple answered: sign in with it, or connect it to the account of `user`. */
export async function settleApple(auth: Auth, { why, user, answer }: AppleReturn): Promise<{ error?: string; closed?: boolean }> {
  if ("error" in answer) return { error: answer.error };
  if ("closed" in answer) return { closed: true };
  if ("left" in answer) return {};
  const credentials = { provider: "apple" as const, token: answer.token, nonce: answer.nonce };
  try {
    if (why === "connect") {
      // (somebody else may have signed in here meanwhile: it isn't theirs)
      const { data } = await auth.getSession();
      if (!user || data.session?.user.id !== user) return { closed: true };
      const { error } = await auth.linkIdentity(credentials);
      return error ? { error: friendlyAppleError(error) } : {};
    }
    const { data, error } = await auth.signInWithIdToken(credentials);
    if (error) return { error: friendlyAppleError(error) };
    // Apple says the name once, so it's kept now, before Kanbo greets them. Only where there's none, and they're in without it too.
    if (answer.name && !data.user?.user_metadata?.name) {
      await Promise.race([auth.updateUser({ data: { name: answer.name } }).catch(() => null), new Promise((r) => setTimeout(r, 3000))]);
    }
    return {};
  } catch (e) { return { error: friendlyAppleError(e) }; }
}

let arriving: Promise<{ error?: string; closed?: boolean }> | null = null;
/** Finish a sign-in that has just come back from Apple's page: once, however often it's asked. */
export const arriveWithApple = (auth: Auth) => (arriving ??= settleApple(auth, takeAppleBack("in") ?? { why: "in", answer: { closed: true } }));

/* ---------------- may it be offered? ---------------- */

/** GoTrue's public settings: is Apple on, and "Confirm email" too? */
export function appleSettingsReady(settings: unknown): boolean {
  const s = settings as { external?: { apple?: unknown }; mailer_autoconfirm?: unknown } | null;
  return s?.external?.apple === true && s.mailer_autoconfirm === false;
}

/** Whether Apple may be offered. null: couldn't ask, so not now. Never throws. */
export async function loadAppleReady(deps: { supabaseUrl?: string; anonKey?: string; fetch?: typeof fetch; timeoutMs?: number } = {}): Promise<boolean | null> {
  const url = deps.supabaseUrl ?? base(), key = deps.anonKey ?? (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined);
  if (!url || !key) return false;
  const get = deps.fetch ?? ((u: RequestInfo | URL, i?: RequestInit) => fetch(u, i));
  const stop = new AbortController(), t = setTimeout(() => stop.abort(), deps.timeoutMs ?? 8000);
  try {
    const settings = await get(`${url}/auth/v1/settings`, { headers: { apikey: key }, signal: stop.signal });
    if (!settings.ok) return null;
    if (!appleSettingsReady(await settings.json())) return false; // (so the function is only asked once Apple is on)
    if (platform() === "ios") return true; // (its own sheet doesn't go through our function)
    const ping = await get(`${url}/functions/v1/apple?action=ping`, { signal: stop.signal });
    if (!ping.ok) return ping.status === 404 ? false : null;
    return (await ping.json() as { ready?: unknown } | null)?.ready === true;
  } catch { return null; } finally { clearTimeout(t); }
}

/* ---------------- words ---------------- */

const DIDNT_COMPLETE = "That sign-in with Apple didn’t complete. Please try again.";

/** What Supabase said, in plain words. Never its own text. */
export function friendlyAppleError(e: unknown): string {
  const { code = "", message = "", name = "", status } = (e ?? {}) as { code?: string; message?: string; name?: string; status?: number };
  if (name === "AuthRetryableFetchError" || status === 0 || /failed to fetch|network|load failed/i.test(message)) return friendlyAuthError("network");
  if (code === "identity_already_exists") return "That Apple account already belongs to another Kanbo account.";
  if (code === "manual_linking_disabled") return "Apple can’t be connected to an account yet.";
  if (code === "provider_disabled" || /provider .*(not enabled|disabled)|unsupported provider/i.test(message)) return "Sign in with Apple isn’t switched on yet. Sign in another way for now.";
  if (code === "user_banned") return "This account has been suspended. Contact your workspace admin.";
  if (code === "signup_disabled" || /signups? not allowed/i.test(message)) return friendlyAuthError("signups not allowed");
  return DIDNT_COMPLETE;
}

/** Has this account signed in with Apple? */
export const usesApple = (providers: readonly string[] | null | undefined): boolean => !!providers?.includes("apple");
/** An address Apple made up to hide somebody's own. */
export const isHiddenEmail = (address: string | null | undefined): boolean => /@(privaterelay\.appleid|private\.icloud)\.com$/i.test((address ?? "").trim());
