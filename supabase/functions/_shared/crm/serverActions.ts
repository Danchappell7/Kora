// ============================================================
// KANBO CRM server — every action the app can ask for, the clock's work
// (pump, tick) and the two open doors (webhooks, unsubscribing).
//
// Each action gets the caller, checked: signed in, approved, and on this
// workspace's team. What they may do is decided again in each one. The
// actions about email are in serverMail.ts.
// ============================================================
import { ask } from "./serverAsk.ts";
import { AiError } from "./ai.ts";
import { ProviderError } from "./gmail.ts";
import { NetError } from "./net.ts";
import { CrmFail, forbidden, inParts, invalid, isId, loadModel, many, nameOf, run, unique, type ErrorCode, type Sb } from "./serverDb.ts";
import { draftEmail, enrichOne, enrichRecords, fillAttribute, followUp, forgetPerson, research, summarizeCall, summarizeRecord } from "./serverAi.ts";
import { draftWorkflow } from "./serverDraft.ts";
import { cacheFor, MAIL_ACTIONS, pumpMailboxes, pumpSending, step, type Handler, type Q } from "./serverMail.ts";
import { activeEnrollments, endAndTell, type SequenceCache } from "./serverSequences.ts";
import { isTimeZone } from "./sequence.ts";
import { answerRun, cancelRun, cancelRuns, pumpEvents, pumpRuns, pumpSchedules, receiveHook, retryRun, runByHand, tidyWorkflows, webhookUrl } from "./serverWorkflow.ts";
import { asKanbo, beforeOpening, by, isOpen, NOT_ON, openFrom, QUIET, rationed, readUnsubscribeToken, WORK, type Caller, type Deps } from "./server.ts";
import { NO_YES, withoutYes } from "../aiYes.ts";
import { hit } from "../limits.ts";
import type { CrmRecord, Id } from "./types.ts";

const SEC = 1000;

// ---------- who's asking ----------
/** The caller, or a reason they can't use the CRM here. */
export async function enter(d: Deps, who: { userId: Id; db: Sb }, workspaceId: unknown): Promise<Caller> {
  if (!isId(workspaceId)) throw invalid("Say which workspace.");
  const prof = await run<{ approved: boolean | null; suspended: boolean | null } | null>(d.admin.from("profiles").select("approved,suspended").eq("id", who.userId).maybeSingle());
  if (prof && (prof.suspended || prof.approved === false)) throw forbidden("Your account can't use this yet.");
  const model = await loadModel(d.admin, workspaceId);
  const member = model.members.find((m) => m.id === who.userId);
  if (!member || member.role === "guest") throw forbidden("The CRM is for the team in this workspace, not for guests.");
  if (!(await isOpen(d, workspaceId))) throw forbidden(NOT_ON);
  return { userId: who.userId, member, db: who.db, model };
}

// ---------- the actions ----------
/** The runs this has just made due, once the answer has gone. */
const runOn = (d: Deps, c: Caller) => { const cache = cacheFor(d, c); d.background(pumpRuns(d, c.model.workspaceId, (ws) => cache.model(ws), by(d, 90 * SEC))); };
export const ACTIONS: Record<string, Handler> = {
  ...MAIL_ACTIONS,
  async runWorkflow(d, c, q) { const out = await runByHand(d, c, q.id, q as { recordIds?: unknown; entryIds?: unknown; answers?: unknown }); runOn(d, c); return out; },
  async retryRun(d, c, q) { const out = await retryRun(d, c, q.id); runOn(d, c); return out; },
  async answerRun(d, c, q) { await answerRun(d, c, q); runOn(d, c); return null; },
  cancelRun: (d, c, q) => cancelRun(d, c, q.id).then(() => null), cancelRuns,
  draftWorkflow, research, forgetPerson,
  webhookUrl: (d, c, q) => webhookUrl(d, c, q.workflowId, q.rotate === true),
  summarizeRecord: (d, c, q) => summarizeRecord(d, c, q.recordId, q.refresh === true),
  fillAttribute: (d, c, q) => fillAttribute(d, c, q.attributeId, q.targets, by(d, 100 * SEC)),
  enrich: (d, c, q) => enrichRecords(d, c, q.recordIds, by(d, 90 * SEC)),
  draftEmail, summarizeCall: (d, c, q) => summarizeCall(d, c, q.callId, q.templateId), followUp: (d, c, q) => followUp(d, c, q.callId),
  ask: (d, c, q) => ask(d, c, q.messages, q.context),
  async pump(d, c) {
    const ws = c.model.workspaceId, cache = cacheFor(d, c);
    const out = await pumpWork(d, ws, cache, by(d, 25 * SEC));
    d.background(pumpUpkeep(d, ws, cache, by(d, 60 * SEC)));
    return out;
  },
};
/** Arguments arrive beside the action, or under the name of the method's own argument. */
const spreadArgs = (body: Q): Q => { let q = body; for (const k of ["m", "q", "on"]) if (body[k] && typeof body[k] === "object" && !Array.isArray(body[k])) q = { ...q, ...(body[k] as Q) }; return q; };
/** For Kanbo's own admin, who sets it up: is the every-minute job there, and would it be let in? "ok", "job" (there isn't one)
 *  or "secret" (it's turned away). Not about any one workspace. */
async function clock(d: Deps, userId: Id): Promise<string | null> {
  const p = await run<{ is_admin: boolean | null; suspended: boolean | null } | null>(d.admin.from("profiles").select("is_admin,suspended").eq("id", userId).maybeSingle());
  if (!p?.is_admin || p.suspended) throw forbidden("That's for Kanbo's own admin.");
  return await run<string>(d.admin.rpc("crm_svc_clock", { p_secret: d.env.cronSecret ?? "" }));
}
/** What sends this person's words or records to the AI because they asked for it. (A workflow isn't in it: it runs for whoever published it.) */
const ASKS_AI: ReadonlySet<string> = new Set(["draftWorkflow", "research", "summarizeRecord", "fillAttribute", "draftEmail", "summarizeCall", "followUp", "ask"]);
export async function act(all: Deps, who: { userId: Id; db: Sb }, { timeZone, from, ...body }: Q): Promise<unknown> {
  const name = String(body.action ?? ""), d = rationed(all, 1.5 * WORK);
  if (name === "clock") return await clock(d, who.userId);
  if (!Object.prototype.hasOwnProperty.call(ACTIONS, name)) throw invalid("Kanbo doesn't know that action.");
  const c = await enter(d, who, body.workspaceId);
  // the phone app, for somebody who hasn't said yes to the AI there (looking a company up also works without one)
  const noYes = (ASKS_AI.has(name) || name === "enrich") && await withoutYes(from, who.db, who.userId);
  if (noYes && name !== "enrich") throw new CrmFail("CRM_FORBIDDEN", NO_YES, { why: "ai_consent" });      // (the app then looks at its switch again)
  return await ACTIONS[name](noYes ? { ...d, env: { ...d.env, ai: { ...d.env.ai, key: "" } } } : d, isTimeZone(timeZone) ? { ...c, tz: timeZone } : c, spreadArgs(body));
}

// ---------- what's due ----------
/** Workflows and email that are due, in one workspace or in all of them. */
export async function pumpWork(d: Deps, ws: Id | null, cache: SequenceCache, deadline: Date): Promise<{ started: number; ran: number; sent: number }> {
  // side by side: a backlog of slow steps mustn't stop anyone's email
  const [done, sent] = await Promise.all([pumpFlows(d, ws, cache, deadline), pumpSending(d, ws, cache, deadline)]);
  return { ...done, sent: sent + (done.ran && d.now() < deadline ? await pumpSending(d, ws, cache, deadline) : 0) };
}
async function pumpFlows(d: Deps, ws: Id | null, cache: SequenceCache, deadline: Date): Promise<{ started: number; ran: number }> {
  const models = (id: Id) => cache.model(id);
  // what's happened gets the first part of the time and of the work, so a long import still leaves some to carry the runs out with
  const first = rationed(d, 0.4 * WORK), part = by(first, Math.max(0, deadline.getTime() - d.now().getTime()) * 0.4);
  // (Monday's nine o'clock starts all at once: those get their own share too, and there are 15 minutes to start them in)
  const clock = rationed(d, 0.2 * WORK);
  const started = await step(d, "schedules", () => pumpSchedules(clock, ws, models, by(clock, Math.max(0, deadline.getTime() - d.now().getTime()) * 0.4))) + await step(d, "events", () => pumpEvents(first, ws, models, part));
  return { started, ran: await step(d, "runs", () => pumpRuns(d, ws, models, deadline)) };
}
/** Mailboxes, and new companies' details. */
export async function pumpUpkeep(d: Deps, ws: Id | null, cache: SequenceCache, deadline: Date): Promise<void> {
  await pumpMailboxes(d, ws, cache, deadline);
  await step(d, "new companies", () => dressCompanies(d, ws, cache, deadline));
}
const LOOK_UPS_A_DAY = 200, LOOK_UPS_AT_ONCE = 12;
/** New companies get their logo, description and links from their own website, without AI, wherever the look-ups are on. The database says which are
 *  left and how often each has been tried (three times, a week apart); a workspace has 200 a day. */
async function dressCompanies(d: Deps, ws: Id | null, cache: SequenceCache, deadline: Date): Promise<number> {
  const found = await run<{ id: Id; workspace_id: Id }[]>(d.admin.rpc("crm_svc_to_look_up", { p_ws: ws, p_each: LOOK_UPS_AT_ONCE })) ?? [];
  // one from each workspace in turn
  const lines = unique(found.map((x) => x.workspace_id)).map((id) => found.filter((x) => x.workspace_id === id));
  const queue = Array.from({ length: LOOK_UPS_AT_ONCE }, (_, i) => lines.flatMap((l) => l.slice(i, i + 1))).flat();
  const full = new Set<Id>();
  let taken = 0, done = 0;
  const worker = async () => {
    for (let x = queue.shift(); x && d.now() < deadline; x = queue.shift()) {
      if (full.has(x.workspace_id) || taken >= LOOK_UPS_AT_ONCE) continue;
      taken++;
      if (!(await hit(d.admin as never, `crm-look-ups:${x.workspace_id}`, { windowSec: 86_400, max: LOOK_UPS_A_DAY, now: d.now().getTime() })).allowed) { full.add(x.workspace_id); taken--; continue; }
      const [r] = await many<CrmRecord>("crm_records", d.admin.from("crm_records").select("*").eq("id", x.id).limit(1));
      if (!r) continue;
      // (one that a mailbox met while the team's CRM was closed sets off no workflows, and nor does what its website says)
      const m = await cache.model(x.workspace_id), old = /^(email|calendar)$/.test(r.createdSource ?? "") && !beforeOpening(m, r.createdAt) && beforeOpening(m, r.comms?.first?.at);
      const got = await enrichOne(d, m, r, asKanbo(d, x.workspace_id, null, old ? QUIET : 0), null).catch((e) => { d.warn("company website", nameOf(e)); return null; });
      await run(d.admin.rpc("crm_svc_looked_up", { p_record: x.id, p_found: !!got }));
      if (got) done++;
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
  return done;
}
/** The clock's work comes in parts, each asked for on its own (supabase/schedules/crm.sql): one request may only use so much of the server, so each
 *  part does a small share and leaves the rest for the next minute. Without a part (an older schedule), all of them share one request's worth. */
export const TICK_PARTS = ["email", "sync", "workflows", "runs", "upkeep"] as const;
export type TickPart = typeof TICK_PARTS[number];
export async function tick(all: Deps, part: TickPart | null = null): Promise<void> {
  const whole = { ...rationed(all), openOnly: await openFrom(all, "crm_outbox") !== "crm_outbox" };
  await Promise.all(TICK_PARTS.filter((p) => !part || p === part).map(async (p) => {
    const d = part ? whole : rationed(whole, WORK / TICK_PARTS.length), cache = cacheFor(d), deadline = by(d, 50 * SEC);
    if (p === "email") await pumpSending(d, null, cache, deadline);
    if (p === "sync") await pumpMailboxes(d, null, cache, deadline);
    if (p === "workflows") await pumpFlows(d, null, cache, deadline);
    // a share of their own for the runs under way, whatever has happened meanwhile
    if (p === "runs") await step(d, "runs", () => pumpRuns(d, null, (id) => cache.model(id), deadline));
    // (not after the workflows: on a busy server nothing would be left for it)
    if (p === "upkeep") { await step(d, "tidying workflows", () => tidyWorkflows(d, (id) => cache.model(id), deadline)); await step(d, "stored files", () => removeStored(d)); await step(d, "new companies", () => dressCompanies(d, null, cache, deadline)); }
  }));
}
/** Files whose record is gone wait in the database's queue (0047, 0062): take the stored copies away too. */
async function removeStored(d: Deps): Promise<number> {
  if (!d.admin.storage) return 0;
  const queue = () => d.admin.from("storage_cleanup");
  const rows = await run<{ path: string; attempts: number }[]>(queue().select("path,attempts").eq("bucket", "crm-files").eq("reason", "crm").lt("attempts", 20).order("attempts").order("queued_at").limit(100)) ?? [];
  if (!rows.length) return 0;
  // (a name can hold anything, so each is asked about by itself)
  const gone: string[] = [];
  await inParts(rows, 1, async ([r]) => { if (!(await run<unknown[]>(d.admin.from("crm_files").select("id").eq("path", r.path).limit(1)))?.length) gone.push(r.path); });
  const { error } = gone.length ? await d.admin.storage.from("crm-files").remove(gone) : { error: null };
  await inParts(rows, 1, async ([r]) => {
    if (error && gone.includes(r.path)) await run(queue().update({ attempts: r.attempts + 1, last_error: String(error.message ?? "failed").slice(0, 200) }).eq("bucket", "crm-files").eq("path", r.path));
    else await run(queue().delete().eq("bucket", "crm-files").eq("path", r.path));
  });
  if (error) d.warn("stored files", "remove");
  return error ? 0 : gone.length;
}

// ---------- the open doors ----------
export async function hook(all: Deps, secret: string, q: { body: string; type: string; query: Record<string, string> }): Promise<{ status: number; body: Record<string, unknown>; headers?: Record<string, string> }> {
  const d = rationed(all), out = await receiveHook(d, secret, q);
  if (out.workspaceId) { const cache = cacheFor(d); d.background(step(d, "hook run", () => pumpRuns(d, out.workspaceId!, (ws) => cache.model(ws), by(d, 90 * SEC)))); }
  // (a sender that's told how long to wait does, and nothing it had to say is lost)
  return { status: out.status, body: out.status < 300 ? { ok: true } : { error: "HOOK", message: out.message }, ...(out.retryAfter ? { headers: { "Retry-After": String(out.retryAfter) } } : {}) };
}
/** Someone presses Unsubscribe. No account, no questions; doing it twice is fine. */
export async function unsubscribe(d: Deps, token: unknown): Promise<{ email: string }> {
  const who = await readUnsubscribeToken(d, token);
  if (!who) throw invalid("This link doesn't work. It may have been cut short: open it from the email again.");
  const { workspaceId: ws, email } = who;
  const { error } = await d.admin.from("crm_unsubscribes").upsert({ workspace_id: ws, email, reason: "link", at: d.now().toISOString() }, { onConflict: "workspace_id,email" });
  if (error?.code === "23503") return { email };              // that workspace is gone: nothing will be sent from it
  if (error) throw new CrmFail("UNAVAILABLE", "You haven't been unsubscribed yet. Try again in a moment.");
  // the promise is kept from here on: what follows is tidying up, and sending checks the list anyway
  await step(d, "unsubscribe", async () => {
    await run(d.admin.from("crm_outbox").update({ status: "cancelled" }).eq("workspace_id", ws).eq("status", "queued").neq("kind", "single").contains("to_addrs", [email]));
    const open = await activeEnrollments(d, ws, { emails: [email] });
    if (open.length) await endAndTell(d, await loadModel(d.admin, ws), open, "unsubscribed");
  });
  return { email };
}

// ---------- when something's wrong ----------
/** What the app is told: a code, a sentence, and the status to send them with. */
export function problem(e: unknown): { status: number; body: { error: ErrorCode; message: string; detail?: unknown }; surprise: boolean } {
  const say = (status: number, error: ErrorCode, message: string, detail?: unknown, surprise = false) => ({ status, body: { error, message, ...(detail ? { detail } : {}) }, surprise });
  if (e instanceof CrmFail) {
    const status: Partial<Record<ErrorCode, number>> = { UNAUTHORIZED: 401, CRM_FORBIDDEN: 403, CRM_NOT_FOUND: 404, CRM_LIMIT: 429, LIMIT: 429, NOT_READY: 503, UNAVAILABLE: 503, UNKNOWN: 500 };
    return say(status[e.code] ?? 400, e.code, e.message, e.detail, e.code === "UNKNOWN");
  }
  if (e instanceof AiError && e.reason === "closed") return say(403, "CRM_FORBIDDEN", e.message);
  if (e instanceof AiError) return say(e.reason === "daily_limit" ? 429 : e.reason === "no_key" ? 503 : 502, e.reason === "daily_limit" ? "LIMIT" : e.reason === "no_key" ? "NOT_READY" : "UNAVAILABLE", e.message);
  if (e instanceof ProviderError) return e.reason === "reconnect" ? say(409, "RECONNECT", "Kanbo lost its connection to this mailbox. Connect it again in Mail.") : say(503, "UNAVAILABLE", "Google didn't answer. Try again in a moment.");
  if (e instanceof NetError) return say(502, "UNAVAILABLE", e.message);
  return say(500, "UNKNOWN", "Something went wrong. Try again.", undefined, true);
}
