// ============================================================
// KANBO — your photo, from Google or LinkedIn (no database update).
//
// Every account needs a photo (the app asks until there is one): upload one,
// or let this function copy the one you already have:
//   • Google: the photo on the Google account you sign in to Kanbo with
//     (Supabase keeps it on your sign-in; nothing extra to approve).
//   • LinkedIn: you sign in to LinkedIn once ("Sign In with LinkedIn using
//     OpenID Connect", scopes openid + profile) and its photo comes across.
// Either way the picture is copied into Kanbo's own public avatars bucket
// (LinkedIn's links expire), under your folder, and set on your profile.
// Kanbo never looks anyone up: only your own sign-ins, with your consent.
//
//   GET  /profile-photo?action=ping                        (open) -> { ok }
//   GET  /profile-photo?action=options                     (JWT)  -> { google, linkedin }
//   POST /profile-photo { action:"google" }                (JWT)  -> { avatarUrl }
//   GET  /profile-photo?action=linkedin                    (JWT)  -> { url }
//   GET  /profile-photo/callback?code=..&state=..          (open) -> 302 to app (?photo=finish…)
//   POST /profile-photo { action:"finish", state, code }   (JWT)  -> { avatarUrl }
//
// Deploy:  supabase functions deploy profile-photo --no-verify-jwt
// Secrets: LINKEDIN_CLIENT_ID, LINKEDIN_CLIENT_SECRET (LinkedIn's button shows
//          only once they're set), APP_URL (shared).
// LinkedIn app: redirect URL <SUPABASE_URL>/functions/v1/profile-photo/callback
// ============================================================
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { TimeoutError, withTimeout } from "../_shared/calendars.ts";
import { homeOf, phoneMark } from "../_shared/phoneApp.ts";
import { imageKind, photoHostAllowed, sizedGooglePhoto } from "../_shared/photoSource.ts";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;
const APP_URL = (Deno.env.get("APP_URL") || "https://www.kanbo.co.uk").replace(/\/+$/, "");
const REDIRECT_URI = `${SUPABASE_URL}/functions/v1/profile-photo/callback`;
const LI_ID = () => Deno.env.get("LINKEDIN_CLIENT_ID") || "";
const LI_SECRET = () => Deno.env.get("LINKEDIN_CLIENT_SECRET") || "";
const STATE_TTL_MS = 10 * 60 * 1000;
const STATE_PREFIX = "app.";
const CALL_MS = 10_000;
const MAX_BYTES = 5 * 1024 * 1024;

const admin = createClient(SUPABASE_URL, SERVICE_KEY);

async function getUser(req: Request) {
  const auth = req.headers.get("Authorization") ?? "";
  if (!auth) return null;
  const supa = createClient(SUPABASE_URL, ANON_KEY, { global: { headers: { Authorization: auth } } });
  const { data } = await supa.auth.getUser();
  return data?.user ?? null;
}

/** The photo on the person's Google sign-in, if they sign in with Google. */
async function googlePhotoUrl(userId: string): Promise<string> {
  const { data } = await admin.auth.admin.getUserById(userId);
  const u = data?.user;
  if (!u) return "";
  const ids = (u.identities ?? []).filter((i) => i.provider === "google");
  for (const i of ids) {
    const d = (i.identity_data ?? {}) as Record<string, unknown>;
    const url = String(d.avatar_url || d.picture || "");
    if (photoHostAllowed(url)) return url;
  }
  // (never user_metadata: anyone can rewrite their own)
  return "";
}

/** Fetch a picture from Google or LinkedIn and keep a copy as this person's photo. */
async function keepPhoto(userId: string, url: string, from: "google" | "linkedin"): Promise<string> {
  if (!photoHostAllowed(url)) throw new Error("not an allowed photo host");
  // follow at most three redirects ourselves, checking every hop before asking it
  let src = from === "google" ? sizedGooglePhoto(url) : url;
  let r: Response | null = null;
  for (let hop = 0; hop < 4; hop++) {
    if (!photoHostAllowed(src)) throw new Error("photo host not allowed");
    try { r = await withTimeout((signal) => fetch(src, { signal, redirect: "manual" }), CALL_MS); }
    catch (e) { throw new Error(e instanceof TimeoutError ? "photo fetch timed out" : "photo unreachable"); }
    if (r.status < 300 || r.status >= 400) break;
    const next = r.headers.get("location");
    await r.body?.cancel().catch(() => {});
    if (!next || hop === 3) throw new Error("photo redirects");
    src = new URL(next, src).toString();
  }
  if (!r || !r.ok || !r.body) { await r?.body?.cancel().catch(() => {}); throw new Error(`photo fetch ${r?.status}`); }
  if (Number(r.headers.get("content-length") || 0) > MAX_BYTES) { await r.body.cancel().catch(() => {}); throw new Error("photo too big"); }
  // read at most MAX_BYTES, whatever the server says
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = r.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > MAX_BYTES) { await reader.cancel().catch(() => {}); throw new Error("photo too big"); }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) { bytes.set(c, at); at += c.length; }
  if (bytes.length < 100) throw new Error("photo size");
  const kind = imageKind(bytes);
  if (!kind) throw new Error("not an image");
  const path = `${userId}/avatar-${from}-${Date.now()}.${kind.ext}`;
  const up = await admin.storage.from("avatars").upload(path, bytes, { contentType: kind.type, upsert: true });
  if (up.error) throw new Error(up.error.message);
  const publicUrl = admin.storage.from("avatars").getPublicUrl(path).data.publicUrl;
  const { error } = await admin.from("profiles").update({ avatar_url: publicUrl }).eq("id", userId);
  if (error) throw new Error(error.message);
  return publicUrl;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const url = new URL(req.url);

  // ---- LinkedIn's redirect (no JWT): hand the code to the app, which finishes as the signed-in person ----
  if (url.pathname.endsWith("/callback")) {
    const code = url.searchParams.get("code"), state = url.searchParams.get("state");
    const back = (qs: Record<string, string>) => Response.redirect(`${homeOf(state, STATE_PREFIX, APP_URL)}/?${new URLSearchParams(qs)}`, 302);
    try {
      if (!state || !state.startsWith(STATE_PREFIX)) return back({ photo: "error" });
      const { data: st } = await admin.from("oauth_states").select("*").eq("state", state).maybeSingle();
      if (!st || st.provider !== "photo:linkedin" || !code || Date.now() - new Date(st.created_at).getTime() > STATE_TTL_MS) {
        if (st) await admin.from("oauth_states").delete().eq("state", state);
        return back({ photo: "error" });
      }
      return back({ photo: "finish", photo_state: state, photo_code: code });
    } catch { return back({ photo: "error" }); }
  }

  const body: Record<string, unknown> = req.method === "POST" ? await req.json().catch(() => ({})) ?? {} : {};
  const action = String(url.searchParams.get("action") ?? body.action ?? "");
  // is this function installed? (asked with a plain GET, no sign-in, so a Kanbo without it gets a readable 404)
  if (action === "ping") return json({ ok: true });
  const user = await getUser(req);
  if (!user) return json({ error: "unauthorized" }, 401);

  try {
    if (action === "options") {
      return json({ google: !!(await googlePhotoUrl(user.id)), linkedin: !!(LI_ID() && LI_SECRET()) });
    }

    if (action === "google") {
      const src = await googlePhotoUrl(user.id);
      if (!src) return json({ error: "Your Google sign-in doesn't have a photo. Upload one instead." }, 404);
      try { return json({ avatarUrl: await keepPhoto(user.id, src, "google") }); }
      catch (e) { console.warn("profile-photo: google copy failed", e instanceof Error ? e.message : "error"); return json({ error: "Couldn't bring your Google photo across. Upload one instead." }, 502); }
    }

    if (action === "linkedin") {
      if (!LI_ID() || !LI_SECRET()) return json({ error: "LinkedIn isn't set up in Kanbo yet." }, 400);
      const state = STATE_PREFIX + phoneMark(url.searchParams.get("from") ?? body.from) + crypto.randomUUID();
      await admin.from("oauth_states").delete().lt("created_at", new Date(Date.now() - STATE_TTL_MS).toISOString());
      const ins = await admin.from("oauth_states").insert({ state, user_id: user.id, provider: "photo:linkedin" });
      if (ins.error) throw new Error(ins.error.message);
      const auth = new URL("https://www.linkedin.com/oauth/v2/authorization");
      auth.searchParams.set("response_type", "code");
      auth.searchParams.set("client_id", LI_ID());
      auth.searchParams.set("redirect_uri", REDIRECT_URI);
      auth.searchParams.set("state", state);
      auth.searchParams.set("scope", "openid profile");
      return json({ url: auth.toString() });
    }

    if (action === "finish") {
      const state = String(body.state ?? ""), code = String(body.code ?? "");
      if (!state || !code || code.length > 2048) return json({ error: "missing state or code" }, 400);
      const { data: st } = await admin.from("oauth_states").select("*").eq("state", state).maybeSingle();
      if (!st || st.provider !== "photo:linkedin") return json({ error: "This link has expired. Please try again." }, 400);
      await admin.from("oauth_states").delete().eq("state", state); // single use
      if (st.user_id !== user.id) return json({ error: "This was started from a different Kanbo account." }, 403);
      if (Date.now() - new Date(st.created_at).getTime() > STATE_TTL_MS) return json({ error: "This link has expired. Please try again." }, 400);
      // code → token → the member's own profile (OpenID Connect userinfo)
      let picture = "";
      try {
        const tok = await withTimeout((signal) => fetch("https://www.linkedin.com/oauth/v2/accessToken", {
          method: "POST", signal, headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: REDIRECT_URI, client_id: LI_ID(), client_secret: LI_SECRET() }),
        }), CALL_MS);
        if (!tok.ok) { await tok.body?.cancel().catch(() => {}); throw new Error(`token ${tok.status}`); }
        const access = String((await tok.json()).access_token ?? "");
        const info = await withTimeout((signal) => fetch("https://api.linkedin.com/v2/userinfo", { signal, headers: { Authorization: `Bearer ${access}` } }), CALL_MS);
        if (!info.ok) { await info.body?.cancel().catch(() => {}); throw new Error(`userinfo ${info.status}`); }
        picture = String((await info.json()).picture ?? "");
      } catch (e) {
        console.warn("profile-photo: linkedin failed", e instanceof Error ? e.message : "error");
        return json({ error: "Couldn't reach LinkedIn just now. Try again, or upload a photo." }, 502);
      }
      if (!picture) return json({ error: "Your LinkedIn profile doesn't have a photo. Upload one instead." }, 404);
      try { return json({ avatarUrl: await keepPhoto(user.id, picture, "linkedin") }); }
      catch (e) { console.warn("profile-photo: linkedin copy failed", e instanceof Error ? e.message : "error"); return json({ error: "Couldn't bring your LinkedIn photo across. Upload one instead." }, 502); }
    }

    return json({ error: "unknown action" }, 400);
  } catch (e) {
    console.error("profile-photo error", action, e instanceof Error ? e.message : "error");
    return json({ error: "Something went wrong. Please try again." }, 500);
  }
});
