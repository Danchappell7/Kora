// ============================================================
// KANBO — email in Kanbo: Resend's inbound webhook (Deno / Supabase Edge Function).
//
// Mail to <token>@reply.kanbo.co.uk arrives here as Resend's "email.received"
// event (metadata only, signed with Svix); bounces and complaints of mail sent
// from tasks as "email.bounced" / "email.complained". The handler is
// _shared/emailInbound.ts (EMAIL-PLAN §3.2): it checks the signature, fetches
// the email from Resend with the reply team's key, and acts as the person
// through the API's own handlers (RLS applies), or records a conversation
// message. Nothing happens until 0060 is in and switched on (the hello@ test).
//
// Deploy:  supabase functions deploy email-inbound --no-verify-jwt
//          (Resend signs its requests; there is no Supabase JWT)
// Secrets: RESEND_WEBHOOK_SECRET (the "Kanbo replies" webhook's signing secret, whsec_…)
//          RESEND_REPLY_KEY (the "Kanbo replies" team's API key: never the main RESEND_API_KEY)
//          APP_URL, SUPABASE_DB_URL, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (already set)
// See docs/integrations/email.md.
// ============================================================
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { createApiDb, type ApiDb } from "../_shared/api/db.ts";
import { handleInbound, type FileStore, type InboundDeps } from "../_shared/emailInbound.ts";
import { resendApi } from "../_shared/resendApi.ts";

const APP_URL = (Deno.env.get("APP_URL") || "https://www.kanbo.co.uk").replace(/\/+$/, "");
const SUPABASE_URL = (Deno.env.get("SUPABASE_URL") || "https://htnchiljplrnjkwimgla.supabase.co").replace(/\/+$/, "");
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const WEBHOOK_SECRET = Deno.env.get("RESEND_WEBHOOK_SECRET") ?? "";
const REPLY_KEY = Deno.env.get("RESEND_REPLY_KEY") ?? "";
const FROM = Deno.env.get("REMINDER_FROM") ?? "";

declare const EdgeRuntime: { waitUntil?: (p: Promise<unknown>) => void } | undefined;
const waitUntil = (p: Promise<unknown>) => {
  try {
    if (typeof EdgeRuntime !== "undefined" && typeof EdgeRuntime?.waitUntil === "function") { EdgeRuntime.waitUntil(p); return; }
  } catch { /* fall through */ }
  p.catch(() => {});
};

function files(): FileStore | null {
  if (!SERVICE_KEY) return null;
  const supa = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } });
  return {
    async upload(path, bytes, contentType) {
      const { error } = await supa.storage.from("task-files").upload(path, bytes, { contentType, upsert: false });
      return !error;
    },
    async remove(paths) {
      const { error } = await supa.storage.from("task-files").remove(paths);
      return !error;
    },
  };
}

let deps: InboundDeps | null = null;
function wire(db: ApiDb): InboundDeps {
  deps ??= {
    db,
    resend: REPLY_KEY ? resendApi(REPLY_KEY, (u, i) => fetch(u, i)) : null,
    webhookSecret: WEBHOOK_SECRET,
    appUrl: APP_URL,
    apiBase: `${SUPABASE_URL}/functions/v1/api/v1`,
    files: files(),
    now: () => Date.now(),
    waitUntil,
    // never a token, a secret or an email's content: messages and short error words only
    log: (level, msg, extra) => (level === "error" ? console.error : level === "warn" ? console.warn : console.log)(msg, JSON.stringify(extra ?? {})),
    newId: () => crypto.randomUUID(),
    ourSenders: [FROM.match(/<([^<>]+)>/)?.[1] ?? FROM].map((x) => x.trim().toLowerCase()).filter(Boolean),
  };
  return deps;
}

let db: ApiDb | null = null;

Deno.serve(async (req) => {
  if (!WEBHOOK_SECRET) return new Response(JSON.stringify({ error: "not configured" }), { status: 503 });
  try {
    db ??= createApiDb();
  } catch {
    console.error("[email-inbound] database not configured");
    return new Response("Unavailable", { status: 503 });
  }
  return handleInbound(req, wire(db));
});
