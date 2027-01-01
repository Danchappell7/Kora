// ============================================================
// KANBO — the CRM's server side (database 0062): mailbox and calendar sync,
// sending, sequences, workflows, enrichment and AI. The work is in
// ../_shared/crm/server*.ts; this file is the door.
//
//   GET  /crm?action=ping                         (open) -> { ok, ai } (is it installed? is there an AI key? yes or no, and nothing else about it)
//   POST /crm { action, workspaceId, … }          (JWT)  -> { ok, result } | { error, message }
//        mailAccounts, saveMailbox, removeMailbox, syncMailbox, thread, shareInteraction, requestAccess,
//        sendEmail, sendMass, cancelEmail, retryEmail, enroll, updateEnrollment, attachment, sendAsAddresses, olderEmail,
//        runWorkflow, cancelRun, cancelRuns, retryRun, answerRun, draftWorkflow, webhookUrl,
//        summarizeRecord, fillAttribute, enrich, research, draftEmail, summarizeCall, followUp, ask, forgetPerson,
//        (from the phone app, `from: "phone"`, what asks the AI needs that person's yes: ../_shared/aiYes.ts)
//        and pump: runs what's due in this workspace (the open app asks every 2 minutes)
//   POST /crm { action: "clock" }                 (JWT, Kanbo's own admin) -> would the every-minute job below be let in?
//   POST /crm?action=tick&part=<part>             (x-cron-secret, every minute) -> 202, does what's due everywhere: email,
//        sync, workflows, runs or upkeep, each as its own request (supabase/schedules/crm.sql). Without a part, a little of each
//   POST /crm/hook/<secret>                       (open) -> 202, starts the workflow with that address
//   POST /crm?action=unsubscribe { token }        (open) -> { ok, email }; also a mail app's one-click POST with ?t=
//   GET  /crm?action=unsubscribe&t=<token>        (open) -> 302 to the app's own page, which asks first
//
// Kanbo never stores an email's text: only who, when and the subject, for
// messages with someone who has a record. Text is read from Gmail when opened.
//
// Deploy:  supabase functions deploy crm --no-verify-jwt
//   (we check the JWT ourselves; webhooks, mail apps and the clock carry none)
// Secrets: GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, MS_CLIENT_ID, MS_CLIENT_SECRET, APP_URL, CRON_SECRET and
//   ANTHROPIC_API_KEY, all set already for Mail, Calendar and AI. Optional: CRM_AI_MODEL (else AI_MODEL, else
//   claude-sonnet-5-6), RESEND_API_KEY and REMINDER_FROM (set for Kanbo's own emails: a workflow's "Email the team"), AI_DAILY_LIMIT (default 200), CRM_SIGNING_KEY (32+ random characters; without it the
//   service key signs. Changing it changes every webhook address and stops unsubscribe links already sent.)
// ============================================================
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { dohResolver, systemResolver, type Conn, type NetApi } from "../_shared/api/webhookDispatch.ts";
import { safeEqual } from "../_shared/api/webhooks.ts";
import { DEFAULT_CRM_MODEL } from "../_shared/crm/ai.ts";
import { act, hook, problem, tick, TICK_PARTS, unsubscribe } from "../_shared/crm/serverActions.ts";
import { CrmFail, invalid, nameOf, type Sb } from "../_shared/crm/serverDb.ts";
import type { Deps } from "../_shared/crm/server.ts";
import { HOOK_BYTES } from "../_shared/crm/serverWorkflow.ts";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const json = (b: unknown, status = 200, more: Record<string, string> = {}) => new Response(JSON.stringify(b), { status, headers: { ...CORS, "Content-Type": "application/json", "Cache-Control": "no-store", ...more } });

const env = (k: string) => (Deno.env.get(k) ?? "").trim();
const SUPABASE_URL = env("SUPABASE_URL").replace(/\/+$/, "");
const SERVICE_KEY = env("SUPABASE_SERVICE_ROLE_KEY");
const ANON_KEY = env("SUPABASE_ANON_KEY");
const MAX_BODY = 4_000_000;      // a long call's transcript fits; nothing the app sends is bigger

// deno-lint-ignore no-explicit-any
const D = Deno as any;
const net: NetApi | null = typeof D.connect === "function" && typeof D.startTls === "function"
  ? {
    connect: (o) => D.connect({ hostname: o.hostname, port: o.port, transport: "tcp" }) as Promise<Conn>,
    startTls: (c, o) => D.startTls(c, { hostname: o.hostname }) as Promise<Conn>,
  }
  : null;
const warn = (what: string, detail?: string) => console.warn(`crm: ${what}${detail ? ` (${detail})` : ""}`);      // never addresses, names or text

const admin = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } }) as unknown as Sb;
const deps: Deps = {
  admin, warn, fetch: (...a) => fetch(...a),
  now: () => new Date(),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  background(work) {
    const job = work.catch((e) => warn("background", nameOf(e)));
    // deno-lint-ignore no-explicit-any
    (globalThis as any).EdgeRuntime?.waitUntil?.(job);
  },
  net: {
    resolve: systemResolver(typeof D.resolveDns === "function" ? (host, type) => D.resolveDns(host, type) : null, dohResolver((...a) => fetch(...a))),
    net, fetch: (...a) => fetch(...a), blockedHosts: [new URL(SUPABASE_URL || "https://localhost").hostname],
  },
  env: {
    appUrl: (env("APP_URL") || "https://www.kanbo.co.uk").replace(/\/+$/, ""),
    functionUrl: `${SUPABASE_URL}/functions/v1/crm`,
    google: { clientId: env("GOOGLE_CLIENT_ID"), clientSecret: env("GOOGLE_CLIENT_SECRET") },
    microsoft: { clientId: env("MS_CLIENT_ID"), clientSecret: env("MS_CLIENT_SECRET") },
    mail: { key: env("RESEND_API_KEY"), from: env("REMINDER_FROM") || "Kanbo <onboarding@resend.dev>" },
    ai: { key: env("ANTHROPIC_API_KEY"), model: env("CRM_AI_MODEL") || env("AI_MODEL") || DEFAULT_CRM_MODEL, dailyLimit: Math.max(1, Number(env("AI_DAILY_LIMIT")) || 200) },
    signingKey: env("CRM_SIGNING_KEY") || SERVICE_KEY,
    cronSecret: env("CRON_SECRET"),
  },
};

/** The body as text, or a refusal when it's too big (whatever its header says). */
async function text(req: Request, max: number): Promise<string> {
  const big = () => new CrmFail("CRM_LIMIT", "That's too much data at once.");
  if (Number(req.headers.get("content-length") ?? 0) > max) throw big();
  const reader = req.body?.getReader();
  if (!reader) return "";
  const parts: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    if (n > max) { await reader.cancel().catch(() => {}); throw big(); }
    parts.push(value);
  }
  const all = new Uint8Array(n);
  let at = 0;
  for (const p of parts) { all.set(p, at); at += p.byteLength; }
  return new TextDecoder().decode(all);
}
function object(raw: string): Record<string, unknown> {
  let v: unknown = null;
  try { v = JSON.parse(raw || "{}"); } catch { /* below */ }
  if (!v || typeof v !== "object" || Array.isArray(v)) throw invalid("That request couldn't be read.");
  return v as Record<string, unknown>;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const url = new URL(req.url), action = url.searchParams.get("action");
  try {
    const secret = /\/hook\/([^/]+)\/?$/.exec(url.pathname)?.[1];
    if (secret) {
      if (req.method !== "POST") return json({ error: "METHOD", message: "Send the data with POST." }, 405);
      const body = await text(req, HOOK_BYTES).catch((e) => { if (e instanceof CrmFail) return null; throw e; });
      if (body === null) return json({ error: "TOO_BIG", message: `Send at most ${HOOK_BYTES / 1000} KB.` }, 413);      // (a 429 would only make them try again)
      const out = await hook(deps, secret, { body, type: req.headers.get("content-type") ?? "", query: Object.fromEntries(url.searchParams) });
      return json(out.body, out.status, out.headers);
    }
    if (action === "ping") return json({ ok: true, ai: !!deps.env.ai.key });
    if (action === "unsubscribe") {
      const t = url.searchParams.get("t") ?? "";
      if (req.method === "GET") return Response.redirect(`${deps.env.appUrl}/unsubscribe?t=${encodeURIComponent(t)}`, 302);
      const raw = await text(req, 10_000);
      let token: unknown = t;
      if (!t) token = object(raw).token;                       // (a one-click POST has a form in its body and the token in its address)
      return json({ ok: true, ...await unsubscribe(deps, token) });
    }
    if (action === "tick") {
      const want = env("CRON_SECRET");
      if (req.method !== "POST" || !want || !safeEqual(req.headers.get("x-cron-secret") ?? "", want)) return json({ error: "UNAUTHORIZED", message: "Not allowed." }, 401);
      const part = url.searchParams.get("part");
      deps.background(tick(deps, TICK_PARTS.find((p) => p === part) ?? null));
      return json({ ok: true }, 202);
    }
    if (req.method !== "POST") return json({ error: "METHOD", message: "Not found." }, 404);

    const authorization = req.headers.get("Authorization") ?? "";
    // deno-lint-ignore no-explicit-any
    const mine = createClient(SUPABASE_URL, ANON_KEY, { global: { headers: { Authorization: authorization } }, auth: { persistSession: false } }) as any;
    const user = authorization ? (await mine.auth.getUser()).data?.user : null;
    if (!user) return json({ error: "UNAUTHORIZED", message: "You've been signed out. Reload the page and sign in again." }, 401);
    return json({ ok: true, result: await act(deps, { userId: user.id, db: mine as Sb }, object(await text(req, MAX_BODY))) ?? null });
  } catch (e) {
    const p = problem(e);
    if (p.surprise) warn("failed", e instanceof CrmFail ? nameOf(e) : e instanceof Error ? `${e.name} at ${e.stack?.split("\n")[1]?.trim().slice(0, 160) ?? "?"}` : undefined);
    return json(p.body, p.status);
  }
});
