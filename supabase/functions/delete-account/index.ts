// ============================================================
// KANBO — permanently delete the signed-in user's account (Deno / Supabase)
// Deploy:  supabase functions deploy delete-account --no-verify-jwt
// Secrets: APPLE_SIGNIN_KEY (only for Sign in with Apple; the rest is injected)
//
//   GET  /delete-account?action=about   (open)  -> { ok, names, content }
//        What a deletion does here, so that the pages say what is so: `names`,
//        what stays loses their name; `content`, their comments and files can
//        go too. Both once 0067 is in.
//   POST /delete-account { content? }   (JWT)   -> { ok: true }
//        409 content_unavailable / 500 content_failed: with the tick, when it
//        can't be honoured. The account and everything in it is still there.
//
// Verifies the caller from their JWT itself, then uses the service-role key to
// delete that auth user. Their personal data goes with them (ON DELETE
// CASCADE); their work in team workspaces stays with the team — the
// before-delete triggers hand any workspace they own to the next admin/member
// (0042) and take their name off what stays (0067).
// A user can only ever delete themselves — the id comes from the verified
// token, never the request body.
// Their face photos ("<uid>/avatar-*" in the public avatars bucket) are not
// part of that cascade, so they are removed first (best-effort; workspace
// logos stay with the workspaces). This covers every route to deletion, not
// just the Settings screen's own clean-up.
// Once the account is gone: their sign-in with Apple is ended there (0066),
// Google's permission is given back, and the files nobody can reach any more
// go (0067). That happens after the answer, or has four seconds before it, and
// never changes it: what didn't work, daily-reminders tries again (all but
// Google's, whose tokens went with the account).
// ============================================================
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { appleKeysFromEnv, appleSubs, endAppleSignIns } from "../_shared/appleSignIn.ts";
import { forgetRemovedAvatar, removeAvatarPhotos } from "../_shared/avatars.ts";
import { giveBackGoogle, googleGrants, leavingReady, tidyAfterLeaving } from "../_shared/leaving.ts";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

/** After the answer has gone, where the runtime stays up for it; before it, for four seconds, where it doesn't. */
async function afterwards(work: Promise<unknown>): Promise<void> {
  const quiet = work.catch((e) => console.warn("[delete-account]", (e as Error)?.name ?? "error"));
  const rt = (globalThis as { EdgeRuntime?: { waitUntil?: (p: Promise<unknown>) => void } }).EdgeRuntime;
  if (rt?.waitUntil) rt.waitUntil(quiet); else await Promise.race([quiet, new Promise((r) => setTimeout(r, 4000))]);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });

  try {
    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    if (req.method === "GET" && new URL(req.url).searchParams.get("action") === "about") {
      const ready = await leavingReady(admin);
      return json({ ok: true, names: ready, content: ready }, 200, { "Cache-Control": ready ? "public, max-age=300" : "no-store" });
    }
    // (looking at it never deletes anything)
    if (req.method !== "POST") return json({ error: "unknown action" }, 405);

    const supa = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
      global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
    });
    const { data: ures } = await supa.auth.getUser();
    if (!ures?.user) return json({ error: "unauthorized" }, 401);

    const uid = ures.user.id, subs = appleSubs(ures.user);
    // (a page from before the tick sends nothing)
    const content = (await req.json().catch(() => null) as { content?: unknown } | null)?.content === true;
    const ready = await leavingReady(admin);
    if (content && !ready) return json({ error: "content_unavailable" }, 409);
    if (ready) {
      const { error } = await admin.from("account_leaving").upsert({ user_id: uid, content, asked_at: new Date().toISOString() }, { onConflict: "user_id" });
      if (error && content) return json({ error: "content_unavailable" }, 409);
    }

    const google = await googleGrants(admin, uid);
    const photos = await removeAvatarPhotos(admin, uid);
    const { error } = await admin.auth.admin.deleteUser(uid);
    if (error) {
      // was it the comments and files? The database tries that part by itself, and takes it back
      const why = content ? (await admin.rpc("leaving_content_ok", { p_user: uid })).data : null;
      if (ready) await admin.from("account_leaving").delete().eq("user_id", uid);
      // still here, so don't leave the profile pointing at a photo just removed
      await forgetRemovedAvatar(admin, uid, photos);
      return why === false ? json({ error: "content_failed" }, 500) : json({ error: error.message }, 400);
    }

    await afterwards(Promise.all([
      subs.length ? endAppleSignIns(admin, appleKeysFromEnv((k) => Deno.env.get(k)), subs) : null,
      giveBackGoogle(admin, google),
      ready ? tidyAfterLeaving(admin) : null,
    ]));
    return json({ ok: true });
  } catch (e) {
    return json({ error: String(e) }, 400);
  }
});

function json(body: unknown, status = 200, more: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json", ...more } });
}
