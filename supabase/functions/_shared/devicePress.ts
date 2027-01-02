// ============================================================
// KANBO — two buttons under a phone's notices, and where a reply in the CRM goes
// (device.ts has the door, Notices.swift and Notices.java the buttons).
//
//   POST /approvals/:id/approve   { asked }   "Approve", as in the task's Approval box: the database
//                                 decides who may (decide_approval, 0047; who may comment there, 0058).
//                                 `asked` is the notice's own line about what was asked (approvalAsked.ts):
//                                 if that has changed since, nothing is approved
//   POST /tasks/:id/today         { date, timezone? }   "Add to Today", as in the Inbox: on a task of
//                                 theirs its own plan, for whoever may change it; on somebody else's,
//                                 their own plan alone. Never for a guest. `date` is the day it was
//                                 pressed: one that got through a day late isn't put on another day
//   GET  /crm/comments/:id        whose record a comment is about, and who can be named in an answer.
//                                 The answer itself goes the way every comment goes (crmMore.ts)
//
// Each refusal is a sentence for the person, marked `told` so that device.ts hands it on as it is.
//
// Mounted only behind the phone's key (device.ts), on no other table of routes.
// Exercised on the real migrations by devicePress.db.test.ts.
// ============================================================
import { ASKED_RE, askedNow } from "./approvalAsked.ts";
import { ApiFail, asUser, ok } from "./api/core.ts";
import { inCrm } from "./api/crmHandlers.ts";
import { savedZone } from "./api/handlers.ts";
import type { Route, RouteContext } from "./api/router.ts";
import { isUuid } from "./api/validate.ts";
import { addDays, DEFAULT_TIMEZONE, isTimeZone } from "./notifyTiming.ts";
import { dateInZone } from "./zone.ts";

const no = (status: number, words: string) => new ApiFail(status, status === 404 ? "not_found" : status === 403 ? "forbidden" : "validation_failed", words, { told: true });

export const CHANGED = "It has changed since you were asked, so it wasn't approved. Open Kanbo to look at it again.";
const NOT_ASKED = "You can't approve this any more.";

async function approve(ctx: RouteContext): Promise<Response> {
  const id = ctx.params.id, asked = String(ctx.body?.asked ?? "");
  if (!isUuid(id)) throw no(404, NOT_ASKED);
  // (without the line there's no telling what they were shown)
  if (!ASKED_RE.test(asked)) throw no(422, CHANGED);
  return ok(ctx, await asUser(ctx, async (tx) => {
    const [mine] = await tx.query<{ status: string; decision: string | null; task: string }>(
      `select a.status, r.decision, a.task_id::text as task from public.approvals a join public.approval_reviewers r on r.approval_id = a.id and r.user_id = $2::uuid
        where a.id = $1::uuid`, [id, ctx.principal.userId]);
    if (!mine) throw no(404, NOT_ASKED);
    // pressed again, or approved in Kanbo meanwhile: that's how it is, and it isn't done twice
    if (mine.decision === "approved") return { id, task: mine.task, again: true };
    // (a press that waited for a connection never undoes what they've said since)
    if (mine.decision) throw no(422, "You've already asked for changes on this. Open Kanbo to see it.");
    if (mine.status !== "pending") throw no(422, mine.status === "cancelled" ? "Nobody needs your approval for this any more." : "This has already been decided. Open Kanbo to see it.");
    try { await tx.query(`select public.decide_approval($1::uuid, 'approved', null)`, [id]); }
    catch (e) {
      const why = String((e as { message?: unknown })?.message ?? "");
      if (/approval closed/.test(why)) throw no(422, "This has already been decided. Open Kanbo to see it.");
      if (/approval not found|not authorized/.test(why)) throw no(403, NOT_ASKED);
      throw e;
    }
    // looked at last of all, so that nobody's change slips in between: a no here takes the approval back with it
    if ((await askedNow(tx, id)) !== asked) throw no(422, CHANGED);
    return { id, task: mine.task };
  }));
}

const GUEST = "Guests can't plan their day in this workspace.";
async function addToToday(ctx: RouteContext): Promise<Response> {
  const id = ctx.params.id, date = String(ctx.body?.date ?? ""), me = ctx.principal.userId;
  if (!isUuid(id)) throw no(404, "That task isn't there any more.");
  return ok(ctx, await asUser(ctx, async (tx) => {
    const zone = isTimeZone(ctx.body?.timezone) ? ctx.body?.timezone as string : (await savedZone(tx, me)) ?? DEFAULT_TIMEZONE;
    const today = dateInZone(new Date(), zone);
    // (a phone whose clock is a little ahead has tomorrow already)
    if (date !== today && date !== addDays(today, 1)) throw no(422, "That day is over, so it isn't on Today. Open Kanbo to add it.");
    const [t] = await tx.query<{ title: string; status: string; of: string | null; role: string; archived: boolean }>(
      `select t.title, t.status, t.assignee_id::text as of, t.archived_at is not null as archived,
              case when t.workspace_id is null then 'owner' else public.ws_role(t.workspace_id) end as role
         from public.tasks t where t.id = $1::uuid`, [id]);
    if (!t) throw no(404, "That task isn't there any more.");
    if (t.role === "guest" || t.role === "none") throw no(403, GUEST);
    if (t.archived) throw no(422, "That task is in the archive.");
    if (t.status === "done") throw no(422, "That task is already done.");
    if (t.of === me && !(await tx.query(`update public.tasks set plan_today = true where id = $1::uuid returning 1`, [id])).length) throw no(403, "You can't change that task.");
    // their own plan, as the page writes it: a slot it had on another day isn't one on this day
    await tx.query(
      `insert into public.task_user_state as s (task_id, user_id, plan_today, plan_day) values ($1::uuid, $2::uuid, true, $3::date)
       on conflict (task_id, user_id) do update set plan_today = true, plan_day = excluded.plan_day,
         scheduled = case when s.plan_day = excluded.plan_day then s.scheduled end`, [id, me, date]);
    return { id, title: t.title };
  }));
}

/** What's needed to answer a comment in the CRM: its record, and everybody who can be named there. */
export interface Answerable { recordId: string; people: { id: string; name: string }[] }
async function crmComment(ctx: RouteContext): Promise<Response> {
  const id = ctx.params.id;
  if (!isUuid(id)) throw no(404, "That comment isn't there any more.");
  return ok(ctx, await inCrm(ctx, { table: "crm_comments", id, what: "Comment" }, async (crm): Promise<Answerable> => {
    const [c] = await crm.tx.query<{ record: string }>(`select c.record_id::text as record from public.crm_comments c where c.id = $1::uuid`, [id]);
    if (!c) throw no(404, "That comment isn't there any more.");
    return { recordId: c.record, people: [...(await crm.members()).values()].map((p) => ({ id: p.id, name: p.name ?? "" })) };
  }));
}

export const APPROVE_ROUTE: Route = { method: "POST", path: "/approvals/:id/approve", handler: approve, summary: "Approve, from a phone's notice" };
export const TODAY_ROUTE: Route = { method: "POST", path: "/tasks/:id/today", handler: addToToday, summary: "Add to Today, from a phone's notice" };
export const CRM_COMMENT_ROUTE: Route = { method: "GET", path: "/crm/comments/:id", handler: crmComment, summary: "What a comment in the CRM is about, for an answer to it" };
