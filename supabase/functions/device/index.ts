// ============================================================
// KANBO — the phone's own door (Deno / Supabase Edge Function), 0065.
//
// What a widget, a button on a notice, the share sheet and Siri do while Kanbo
// itself is asleep, with a key of that phone's own (kanbo_dk_…). What it can do,
// and that it can do nothing else, is in ../_shared/device.ts (pure, tested on
// the real migrations). This file only wires in the database and the notices:
//
//   • SUPABASE_DB_URL (injected) — db.ts opens one small pool; every read and
//     write for a person runs as that person, as in the REST API.
//   • SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY (injected) — who is told about a
//     comment or an assignment (_shared/taskNotices.ts) or an approval
//     (_shared/approvalSend.ts), and "In 1 Hour".
//   • RESEND_API_KEY, REMINDER_FROM, APP_URL, and the push keys: as for notify.
//
// No CORS: no web page calls this.
//
// Deploy:  supabase functions deploy device --no-verify-jwt --use-api
//          (config.toml has verify_jwt = false: a phone sends its key, not a
//          Supabase JWT.)
// Needs:   migration 0065; before it every call answers 503. No new secrets.
// ============================================================
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { sendApprovalNotice } from "../_shared/approvalSend.ts";
import { createApiDb, type ApiDb } from "../_shared/api/db.ts";
import { handleDeviceRequest } from "../_shared/device.ts";
import { remindAgain } from "../_shared/dueAt.ts";
import { hit, KEY_PREFIX } from "../_shared/limits.ts";
import { supabaseQueueStore } from "../_shared/notifyQueue.ts";
import { sendersFromEnv } from "../_shared/phonepush.ts";
import { NOTICE_LIMIT, type NoticeEnv, personsName, sendTaskNotice, type TaskEvent } from "../_shared/taskNotices.ts";

const APP_URL = (Deno.env.get("APP_URL") || "https://www.kanbo.co.uk").replace(/\/+$/, "");
const SUPABASE_URL = (Deno.env.get("SUPABASE_URL") || "").replace(/\/+$/, "");

let db: ApiDb | null = null;
// deno-lint-ignore no-explicit-any
let supa: any = null;

/** After the answer has gone: the function stays up for it. */
function afterwards(work: Promise<unknown>): void {
  const quiet = work.catch((e) => console.warn("[device] notice:", String((e as Error)?.message ?? e)));
  (globalThis as { EdgeRuntime?: { waitUntil?: (p: Promise<unknown>) => void } }).EdgeRuntime?.waitUntil?.(quiet);
}

async function notices(actorId: string, go: (env: NoticeEnv, actorName: string) => Promise<unknown>): Promise<void> {
  const env = {
    resendKey: Deno.env.get("RESEND_API_KEY"), from: Deno.env.get("REMINDER_FROM") ?? "Kanbo <onboarding@resend.dev>",
    appUrl: APP_URL, senders: sendersFromEnv((k) => Deno.env.get(k)),
  };
  if (!env.resendKey && !env.senders) return;
  if (!(await hit(supa, `${KEY_PREFIX}notify:${actorId}`, NOTICE_LIMIT)).allowed) return;
  await go(env, await personsName(supa, actorId));
}
const tell = (actorId: string, ev: TaskEvent, taskId: string) => notices(actorId, (env, actorName) => sendTaskNotice(supa, env, { actorId, actorName, ev, taskId }));
const decided = (actorId: string, approvalId: string) => notices(actorId, (env, actorName) => sendApprovalNotice(supa, env, { actorId, actorName, approvalId }));

Deno.serve(async (req) => {
  try {
    db ??= createApiDb();
    supa ??= createClient(SUPABASE_URL, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  } catch (e) {
    console.error(`[device] not configured: ${String((e as Error)?.message ?? e)}`);
    return new Response(JSON.stringify({ error: "unavailable", message: "Kanbo can't be reached right now." }),
      { status: 503, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", "Retry-After": "30" } });
  }
  return handleDeviceRequest(req, {
    db,
    service: db.service,
    appUrl: APP_URL,
    apiBase: `${SUPABASE_URL}/functions/v1/api/v1`,
    tell: (userId, ev, taskId) => afterwards(tell(userId, ev, taskId)),
    decided: (userId, approvalId) => afterwards(decided(userId, approvalId)),
    remind: (userId, task, now) => remindAgain(supa, supabaseQueueStore(supa), userId, task, now),
  });
});
