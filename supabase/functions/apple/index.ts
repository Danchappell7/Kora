// ============================================================
// KANBO: Sign in with Apple, the server's part (Deno / Supabase), 0066.
//
// Apple sends people back from its page with a form, which a website can't
// read, so it comes here and goes on to the app with what it needs to finish
// signing in (Supabase checks Apple's id_token there). The part after the #
// is never sent to a server, so it's in nobody's log. Meanwhile the code that
// came with it is exchanged and kept, so that the sign-in can be ended at
// Apple when the account is deleted (../_shared/appleSignIn.ts).
//
//   GET  /apple?action=ping                  (open)  -> { ok, ready }     ready: the key and our team are there
//   GET  /apple?action=check                 (open)  -> { ok, ready, website, app }   "right" | "wrong" | "no answer": what Apple says of the key
//   POST /apple/callback                     (Apple's form: state, code, id_token, user | error)
//        -> 303 to www.kanbo.co.uk or the app, #apple=1&state=…&id_token=…[&name=…] | &error=cancelled|failed
//   POST /apple { action: "code", code }     (JWT)   -> { ok: true }   the iPhone signs in without the page
//
// Whoever sends the form can write anything in it. So it only ever goes to our
// own two addresses, what's kept about a person comes from Apple and not from
// the form, and the app takes back only the `state` it made itself.
//
// Deploy:  supabase functions deploy apple --no-verify-jwt --use-api
// Secrets: APPLE_SIGNIN_KEY ("<key id>.<the .p8 file as base64>"), APP_URL (shared)
// Needs:   migration 0066, and our team at Apple in _shared/appIds.ts. Without
//          them "ready" is false and the button isn't shown.
// ============================================================
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { APP_IDS } from "../_shared/appIds.ts";
import { appleKeysFromEnv, appleSubs, checkAppleKey, exchangeAppleCode, keepAppleGrant } from "../_shared/appleSignIn.ts";
import { appUrlFrom, oneLine } from "../_shared/email.ts";
import { clientIp, hashKey, hit, KEY_PREFIX } from "../_shared/limits.ts";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...CORS, "Content-Type": "application/json", "Cache-Control": "no-store" } });

const SUPABASE_URL = (Deno.env.get("SUPABASE_URL") ?? "").replace(/\/+$/, "");
const REDIRECT_URI = `${SUPABASE_URL}/functions/v1/apple/callback`;
const admin = createClient(SUPABASE_URL, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const STATE = /^(web|app)\.[A-Za-z0-9_-]{43}$/;
const CODE = /^[A-Za-z0-9._-]{8,1024}$/;
const ID_TOKEN = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
/** Apple's form is about 2 KB. */
const MOST = 16_384;

/** After the answer has gone, where the runtime stays up for it; before it, where it doesn't. */
async function afterwards(work: Promise<unknown>): Promise<void> {
  const quiet = work.catch((e) => console.warn("[apple]", (e as Error)?.name ?? "error"));
  const rt = (globalThis as { EdgeRuntime?: { waitUntil?: (p: Promise<unknown>) => void } }).EdgeRuntime;
  if (rt?.waitUntil) rt.waitUntil(quiet); else await quiet;
}

/** The website's code: exchanged and kept. The sign-in doesn't wait for this, and goes on whatever happens here. */
async function keep(req: Request, code: string): Promise<void> {
  const keys = appleKeysFromEnv((k) => Deno.env.get(k)), ip = clientIp(req.headers);
  if (!keys || (ip && !(await hit(admin, `${KEY_PREFIX}apple:ip:${await hashKey(ip)}`, { windowSec: 600, max: 60 })).allowed)) return;
  const got = await exchangeAppleCode(keys, keys.services, code, REDIRECT_URI);
  if (got) await keepAppleGrant(admin, keys.services, got);
}

/** The name, which Apple gives only the first time. */
function nameOf(user: string | null): string {
  try {
    const n = (JSON.parse(user ?? "") as { name?: { firstName?: unknown; lastName?: unknown } }).name, word = (v: unknown) => (typeof v === "string" ? v : "");
    // (last: half an emoji, where it was cut. encodeURIComponent would refuse it, and with it the way back)
    // deno-lint-ignore no-control-regex
    return oneLine(`${word(n?.firstName)} ${word(n?.lastName)}`.replace(/[\u0000-\u001f\u007f]/g, " "), 80).replace(/[\ud800-\udfff]/gu, "");
  } catch { return ""; }
}

async function callback(req: Request): Promise<Response> {
  const bad = () => new Response("Bad request", { status: 400, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
  if (req.method !== "POST" || Number(req.headers.get("content-length") ?? 0) > MOST) return bad();
  const text = await req.text().catch(() => "");
  if (text.length > MOST) return bad();
  const form = new URLSearchParams(text), state = form.get("state") ?? "", to = STATE.exec(state)?.[1];
  if (!to) return bad();

  const code = form.get("code") ?? "", idToken = form.get("id_token") ?? "", error = form.get("error"), back: Record<string, string> = { apple: "1", state };
  if (error) back.error = error === "user_cancelled_authorize" ? "cancelled" : "failed";
  else if (!ID_TOKEN.test(idToken) || idToken.length > 4096) back.error = "failed";
  else {
    back.id_token = idToken;
    const name = nameOf(form.get("user"));
    if (name) back.name = name;
    if (CODE.test(code)) await afterwards(keep(req, code));
  }
  const where = to === "app" ? APP_IDS.front : `${appUrlFrom(Deno.env.get("APP_URL"))}/`;
  return new Response(null, { status: 303, headers: {
    Location: `${where}#${Object.entries(back).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("&")}`, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer",
  } });
}

/** For whoever sets it up. Ten times an hour in all, as each is two questions to Apple. */
async function check(): Promise<Response> {
  const keys = appleKeysFromEnv((k) => Deno.env.get(k));
  if (!keys) return json({ ok: true, ready: false });
  if (!(await hit(admin, `${KEY_PREFIX}apple:check`, { windowSec: 3600, max: 10 })).allowed) return json({ error: "Try again in an hour." }, 429);
  const [website, app] = await Promise.all([checkAppleKey(keys, keys.services), checkAppleKey(keys, keys.bundle)]);
  return json({ ok: true, ready: true, website, app });
}

/** The iPhone's code, after it has signed in. Kept only for a sign-in that is the person's own. */
async function fromThePhone(req: Request, code: string): Promise<Response> {
  const asUser = createClient(SUPABASE_URL, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } } });
  const user = (await asUser.auth.getUser()).data?.user;
  if (!user) return json({ error: "unauthorized" }, 401);
  if (!CODE.test(code)) return json({ error: "bad code" }, 400);
  const keys = appleKeysFromEnv((k) => Deno.env.get(k));
  if (!keys) return json({ error: "not ready" }, 503);
  if (!(await hit(admin, `${KEY_PREFIX}apple:user:${user.id}`, { windowSec: 3600, max: 20 })).allowed) return json({ error: "too many" }, 429);
  const got = await exchangeAppleCode(keys, keys.bundle, code, null);
  if (!got) return json({ error: "not exchanged" }, 502);
  if (!appleSubs(user).includes(got.sub)) return json({ error: "not yours" }, 403);
  return await keepAppleGrant(admin, keys.bundle, got) ? json({ ok: true }) : json({ error: "not kept" }, 503);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    const url = new URL(req.url);
    if (url.pathname.endsWith("/callback")) return await callback(req);
    if (req.method === "GET" && url.searchParams.get("action") === "ping") return json({ ok: true, ready: !!appleKeysFromEnv((k) => Deno.env.get(k)) });
    if (req.method === "GET" && url.searchParams.get("action") === "check") return await check();
    if (req.method === "POST") {
      const body = await req.json().catch(() => null) as { action?: unknown; code?: unknown } | null;
      if (body?.action === "code") return await fromThePhone(req, typeof body.code === "string" ? body.code : "");
    }
    return json({ error: "unknown action" }, 400);
  } catch (e) {
    console.error("[apple]", (e as Error)?.name ?? "error");
    return json({ error: "Something went wrong. Please try again." }, 500);
  }
});
