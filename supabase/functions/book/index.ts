// ============================================================
// KANBO — booking links (Deno / Supabase Edge Function).
//
// The pages at https://www.kanbo.co.uk/book/<code> and /booking/<token>
// (src/components/book) talk to this. Somebody without an account picks a time
// that's free in the calendars of whoever made the link; the event goes in
// that person's own Google or Outlook calendar, which writes the invitation.
// What's asked and answered, and how it's kept safe: handler.ts.
//
// Signed-out callers, so the gateway's JWT check is OFF (config.toml).
// Deploy:  supabase functions deploy book --no-verify-jwt
// Needs:   0070 (booking links), 0045 (calendars), and the calendar function's
//          secrets: GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, MS_CLIENT_ID,
//          MS_CLIENT_SECRET, APP_URL.
// ============================================================
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { LIMITS, SAYS } from "../_shared/booking.ts";
import { accountFor } from "../_shared/calAccounts.ts";
import { findNew, lookUp } from "../_shared/calFind.ts";
import { busyTimes, changeEvent, createEvent, removeEvent } from "../_shared/calWrite.ts";
import { clientIp, hashKey, hit, sweep } from "../_shared/limits.ts";
import { handleBook } from "./handler.ts";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Max-Age": "86400",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "X-Robots-Tag": "noindex" } });

const URL_ = Deno.env.get("SUPABASE_URL")!, SITE = (Deno.env.get("APP_URL") || "https://www.kanbo.co.uk").replace(/\/+$/, "");
const admin = createClient(URL_, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false, autoRefreshToken: false } });

/** The body, or null once it's longer than anything this takes. */
async function readCapped(req: Request): Promise<string | null> {
  if (Number(req.headers.get("content-length") || 0) > LIMITS.body) return null;
  if (!req.body) return "";
  const reader = req.body.getReader(), read = new TextDecoder();
  let out = "", size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return out + read.decode();
    size += value.byteLength;
    if (size > LIMITS.body) { await reader.cancel().catch(() => undefined); return null; }
    out += read.decode(value, { stream: true });
  }
}
/** who's signed in, by their own token (the page of a link sends none) */
async function userOf(req: Request): Promise<string | null> {
  const Authorization = req.headers.get("Authorization") ?? "";
  if (!Authorization) return null;
  const { data } = await createClient(URL_, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization } } }).auth.getUser();
  return data?.user?.id ?? null;
}
// (the biggest multiple of 36 in a byte, so that each character is as likely)
const token = (): string => { let out = ""; while (out.length < 32) for (const b of crypto.getRandomValues(new Uint8Array(40))) if (b < 252 && out.length < 32) out += "abcdefghijklmnopqrstuvwxyz0123456789"[b % 36]; return out; };

/** Somebody's picture, passed on (handler.ts has seen that it's one of Kanbo's own). Nothing but a picture ever is. */
async function picture(url: string): Promise<Response> {
  const r = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(8_000) }).catch(() => null), type = (r?.headers.get("content-type") ?? "").split(";")[0].trim();
  if (!r?.ok || !/^image\/(png|jpeg|webp|gif|avif)$/.test(type)) { await r?.body?.cancel().catch(() => undefined); return json({ reason: "not_found", error: SAYS.not_found }, 404); }
  return new Response(r.body, { headers: { ...CORS, "Content-Type": type, "Cache-Control": "public, max-age=3600", "X-Content-Type-Options": "nosniff", "X-Robots-Tag": "noindex", "Content-Security-Policy": "default-src 'none'", "Cross-Origin-Resource-Policy": "cross-origin" } });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const body = req.method === "POST" ? await readCapped(req) : null;
  if (req.method === "POST" && body === null) return json({ reason: "invalid", error: SAYS.invalid }, 413);
  const r = await handleBook({ method: req.method, query: new URL(req.url).searchParams, body, ip: clientIp(req.headers) }, {
    async rpc(fn, args) { const { data, error } = await admin.rpc(fn, args); if (error) throw Object.assign(new Error("database"), { code: error.code }); return data; },
    hit: (key, opts) => hit(admin, key, opts), hash: hashKey, token, now: () => Date.now(), user: () => userOf(req), site: SITE, home: URL_.replace(/\/+$/, ""),
    // (an event's id is kept with its booking, so it has to be one that lasts)
    account: async (user, connection) => { const a = await accountFor(admin, user, connection); if (a.provider === "microsoft") a.lasting = true; return a; }, lookUp, findNew, busyTimes: (a, who, from, to, tz) => busyTimes(a, who, from, to, { tz } as object), createEvent, changeEvent, removeEvent,
    log: (what, code) => console.warn(what, code ?? ""),
  });
  if (req.method === "POST" && r.status === 200) await sweep(admin);
  return r.picture ? await picture(r.picture) : json(r.body, r.status);
});
