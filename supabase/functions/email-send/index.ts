// ============================================================
// KANBO — email in Kanbo: send from a task (Deno / Supabase Edge Function).
//
// The signed-in app calls { action: "send" | "verify_sender" | "fetch_attachments" }.
// The handler is _shared/emailSend.ts (EMAIL-PLAN §3.4); every rule and cap
// is in 0060's functions. Mail goes out with the "Kanbo replies" team's key
// only (RESEND_REPLY_KEY), never the main one.
//
// Deploy:  supabase functions deploy email-send        (Verify JWT: ON)
// Secrets: RESEND_REPLY_KEY; APP_URL, SUPABASE_DB_URL, SUPABASE_URL,
//          SUPABASE_SERVICE_ROLE_KEY (already set); SUPPORT_EMAIL (optional,
//          default hello@kanbo.co.uk: the report-abuse address in every email)
// See docs/integrations/email.md.
// ============================================================
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { createApiDb, type ApiDb } from "../_shared/api/db.ts";
import { handleSend, type SendDeps } from "../_shared/emailSend.ts";
import type { FileStore } from "../_shared/emailInbound.ts";
import { resendApi } from "../_shared/resendApi.ts";

const APP_URL = (Deno.env.get("APP_URL") || "https://www.kanbo.co.uk").replace(/\/+$/, "");
const SUPABASE_URL = (Deno.env.get("SUPABASE_URL") || "https://htnchiljplrnjkwimgla.supabase.co").replace(/\/+$/, "");
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const REPLY_KEY = Deno.env.get("RESEND_REPLY_KEY") ?? "";

declare const EdgeRuntime: { waitUntil?: (p: Promise<unknown>) => void } | undefined;
const waitUntil = (p: Promise<unknown>) => {
  try {
    if (typeof EdgeRuntime !== "undefined" && typeof EdgeRuntime?.waitUntil === "function") { EdgeRuntime.waitUntil(p); return; }
  } catch { /* fall through */ }
  p.catch(() => {});
};

const supa = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } });
const files: FileStore = {
  async upload(path, bytes, contentType) { return !(await supa.storage.from("task-files").upload(path, bytes, { contentType, upsert: false })).error; },
  async remove(paths) { return !(await supa.storage.from("task-files").remove(paths)).error; },
};

let deps: SendDeps | null = null;
function wire(db: ApiDb): SendDeps {
  deps ??= {
    db,
    resend: REPLY_KEY ? resendApi(REPLY_KEY, (u, i) => fetch(u, i)) : null,
    files,
    async userFor(req) {
      const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
      if (!token) return null;
      const { data } = await supa.auth.getUser(token);
      return data?.user?.id ?? null;
    },
    appUrl: APP_URL,
    supportEmail: Deno.env.get("SUPPORT_EMAIL") ?? null,
    waitUntil,
    log: (level, msg, extra) => (level === "error" ? console.error : level === "warn" ? console.warn : console.log)(msg, JSON.stringify(extra ?? {})),
    newId: () => crypto.randomUUID(),
  };
  return deps;
}

let db: ApiDb | null = null;

Deno.serve(async (req) => {
  try {
    db ??= createApiDb();
  } catch {
    console.error("[email-send] database not configured");
    return new Response("Unavailable", { status: 503 });
  }
  return handleSend(req, wire(db));
});
