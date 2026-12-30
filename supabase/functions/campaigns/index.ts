// ============================================================
// KANBO — Campaigns (database 0063): marketing email to many people. The
// work is in ../_shared/campaigns/: server.ts (who may ask for what),
// send.ts (the sending), domains.ts, ses.ts, the only file that knows
// Amazon, and canva.ts, the only one that knows Canva. This file is what
// they need from Supabase. The links in the emails, and what Amazon tells
// us, are the `campaign-events` function's.
//
//   GET  /campaigns?action=ping                      (open) -> { ok }: is it installed?
//   POST /campaigns { action, workspaceId, … }       (JWT)  -> { ok, result } | { error, message }
//        check { id }                                  what's wrong with it, how many get it, how long it takes
//        schedule { id, basedOn, sendAt, stopAt, expected }
//        test { id, to, as }                           to ten addresses at most
//        domain_add { domain }, domain_check { id }, domain_remove { id }
//        preferences_link { contactId }                one person's own page
//        pump                                          sends some of what's going out, while somebody watches
//        canva, canva_start, canva_finish { state, code }, canva_leave      somebody's own Canva: is it connected, connect it, disconnect it
//        canva_designs { find, after }, canva_design { design }
//        canva_export { design, pages, small } or { job }                   Canva makes the file, and is asked again until it's there
//        canva_file { job, n }                         that file, passed on as it comes -> the file itself
//        status, try                                   (Kanbo's own admin) is everything there at Amazon?
//   GET  /campaigns/callback?code&state              (nobody signed in: Canva sends people's browsers here) -> back to the app
//   POST /campaigns?action=tick                      (x-cron-secret, every minute) -> 202, and then sends for up to
//        two minutes. The database asks for it (mkt_svc_clock_tick), and only while a workspace has Campaigns on
//   POST /campaigns?action=in { contacts: [ … ] }    (Authorization: Bearer <a door's key>) -> { received, not_addresses }
//        another system brings people: a thousand at a time, two thousand new ones a day
//
// Deploy:  supabase functions deploy campaigns --no-verify-jwt
//   (we check who's signed in ourselves; the clock, other systems and whoever comes back from Canva carry no JWT)
// Secrets: SES_ACCESS_KEY_ID and SES_SECRET_ACCESS_KEY, from supabase/deploy/campaigns_amazon.yaml, and CAMPAIGN_LINK_HOST,
//   the domain the links in emails go to. Optional: SES_REGION (default eu-west-2, London). APP_URL, CRON_SECRET,
//   RESEND_API_KEY, REMINDER_FROM and ADMIN_NOTIFY_EMAIL are set already, for the rest of Kanbo.
//   Until there's a key, everything works but sending, and it says so. Also optional: CANVA_CLIENT_ID and CANVA_CLIENT_SECRET,
//   from Canva's Developer Portal. Without them nobody can connect their Canva, and nobody's told they could. And until Canva has
//   approved Kanbo CANVA_ONLY_FOR: the email addresses of those it's offered to, with commas between.
// ============================================================
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { nameOf, type CampaignDeps } from "../_shared/campaigns/deps.ts";
import { dnsOver } from "../_shared/campaigns/domains.ts";
import { front, hostOf } from "../_shared/campaigns/server.ts";
import type { Sb } from "../_shared/crm/serverDb.ts";

const env = (k: string) => (Deno.env.get(k) ?? "").trim();
const SUPABASE_URL = env("SUPABASE_URL").replace(/\/+$/, "");
/** Nothing of ours in the database takes longer than a minute: a connection that has died mustn't keep a run waiting for good. */
const patient: typeof fetch = (url, init) => fetch(url, { ...init, signal: init?.signal ?? AbortSignal.timeout(70_000) });
const connect = (key: string, authorization?: string) =>
  createClient(SUPABASE_URL, key, { global: { fetch: patient, ...(authorization ? { headers: { Authorization: authorization } } : {}) }, auth: { persistSession: false, autoRefreshToken: false } });

const warn = (what: string, detail?: string) => console.warn(`${what}${detail ? ` (${detail})` : ""}`);      // codes and numbers: never an address, a name or a key
const accessKeyId = env("SES_ACCESS_KEY_ID"), secretAccessKey = env("SES_SECRET_ACCESS_KEY"), canvaId = env("CANVA_CLIENT_ID"), canvaSecret = env("CANVA_CLIENT_SECRET");
const deps: CampaignDeps = {
  admin: connect(env("SUPABASE_SERVICE_ROLE_KEY")) as unknown as Sb, warn, fetch: (...a) => fetch(...a),
  now: () => new Date(),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  background(work) {
    const job = work.catch((e) => warn("campaigns: in the background", nameOf(e)));
    // deno-lint-ignore no-explicit-any
    (globalThis as any).EdgeRuntime?.waitUntil?.(job);
  },
  dns: dnsOver((...a) => fetch(...a)),
  env: {
    appUrl: (env("APP_URL") || "https://www.kanbo.co.uk").replace(/\/+$/, ""),
    ses: accessKeyId && secretAccessKey ? { region: env("SES_REGION") || "eu-west-2", accessKeyId, secretAccessKey } : null,
    linkHost: hostOf(env("CAMPAIGN_LINK_HOST")),
    mail: { key: env("RESEND_API_KEY"), from: env("REMINDER_FROM") || "Kanbo <onboarding@resend.dev>" },
    adminEmails: env("ADMIN_NOTIFY_EMAIL"),
    eventsUrl: `${SUPABASE_URL}/functions/v1/campaign-events`,
    canva: canvaId && canvaSecret ? { id: canvaId, secret: canvaSecret, back: `${SUPABASE_URL}/functions/v1/campaigns/callback`, only: env("CANVA_ONLY_FOR") } : null,
  },
};

Deno.serve(front({
  deps, cronSecret: env("CRON_SECRET"),
  async person(authorization) {
    const db = connect(env("SUPABASE_ANON_KEY"), authorization), user = (await db.auth.getUser()).data?.user;
    return user ? { userId: user.id, db: db as unknown as Sb } : null;
  },
}));
