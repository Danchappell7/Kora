// ============================================================
// KANBO — Campaigns' public door (database 0063): where every link in every
// email leads, for years. The work is in ../_shared/campaigns/linkDoor.ts;
// this file is what it needs from Supabase. Reached at https://<link
// domain>/e/… through vercel.json.
//
//   GET  /e/o/<token>.gif      the picture that counts an open
//   GET  /e/c/<token>/<n>      302 to link number n of that campaign
//   GET  /e/u/<token>          302 to the app's page, which asks first: mail scanners open links
//   POST /e/u/<token>          a mail app's own unsubscribe button: 200 once it's saved, never a redirect
//   POST /e/who, /e/choose     the page's two calls, { m: <token>, … }
//   POST /e/sns/<events_key>   what Amazon tells us: signed, and only about our own topic
//   GET  /e/ping               200, "Kanbo"
//
// Nobody signs in here: a token is what a person has, and it says nothing
// about them. No supabase-js: this loads on every cold start, while a mail
// app waits.
//
// Deploy:  supabase functions deploy campaign-events --no-verify-jwt
//   (with the check on, Amazon gets a 401 and never tries again: no bounce
//   would ever arrive)
// Secrets: none of its own. It uses APP_URL, and SES_REGION and
//   SES_ACCESS_KEY_ID to know which Amazon account is ours. Optional:
//   SES_TOPIC_ARN, the topic's whole name.
// ============================================================
import { linkDoor } from "../_shared/campaigns/linkDoor.ts";
import { accountOf } from "../_shared/campaigns/sns.ts";

const env = (k: string) => (Deno.env.get(k) ?? "").trim();
const REST = `${env("SUPABASE_URL").replace(/\/+$/, "")}/rest/v1/`;
const KEY = env("SUPABASE_SERVICE_ROLE_KEY");

/** A question to the database, as the service role. Throws when there's no good answer in time. */
async function ask(path: string, body?: unknown): Promise<unknown> {
  const res = await fetch(REST + path, {
    method: body ? "POST" : "GET", body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(5000),
    headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) },
  });
  const said = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} ${/"code":\s*"(\w{1,12})"/.exec(said)?.[1] ?? ""}`.trim());      // the code only: the words can hold what was sent
  return said ? JSON.parse(said) : null;
}

Deno.serve(linkDoor({
  appUrl: (env("APP_URL") || "https://www.kanbo.co.uk").replace(/\/+$/, ""),
  keys: async () => {
    const [w] = await ask("mkt_worker?id=eq.1&select=link_key,events_key") as { link_key: string; events_key: string }[];
    return { link: w?.link_key ?? "", events: w?.events_key ?? "" };
  },
  rpc: (fn, args) => ask(`rpc/${fn}`, args),
  // deno-lint-ignore no-explicit-any
  background: (work) => (globalThis as any).EdgeRuntime?.waitUntil?.(work),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  now: () => Date.now(),
  warn: (what, detail) => console.warn(`campaign-events: ${what}${detail ? ` (${detail})` : ""}`),
  sns: { region: env("SES_REGION") || "eu-west-2", topicArn: env("SES_TOPIC_ARN") || undefined, account: accountOf(env("SES_ACCESS_KEY_ID")), fetch: (...a) => fetch(...a) },
}));
