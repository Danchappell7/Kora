// ============================================================
// KANBO — telling people about an approval: who was asked for one, and what they
// said (0047). approvalNotify.ts has who and in what words; here it's read,
// checked and sent.
//
// The website asks for this right after the change (the notify function), and so
// does "Approve" under a phone's notice (the device function), where no page is
// open to ask. Nothing comes from whoever asks but which approval it is.
//
// Moved here from notify/index.ts, as it was.
// ============================================================
import { readAsked } from "./approvalAsked.ts";
import { APPROVAL_EVENT_WINDOW_SEC, approvalEmail, approvalNoticeText, approvalPush, planApprovalNotice, type ApprovalRow, type ReviewerRow } from "./approvalNotify.ts";
import { hit, KEY_PREFIX } from "./limits.ts";
import { taskNoticeGate } from "./notifyAccess.ts";
import { noticeAccess } from "./notifyCrm.ts";
import { DEFAULT_RECIPIENT, deliverNotice, readRecipient, readSnoozedUntil, supabaseQueueStore } from "./notifyQueue.ts";
import { MAX_RECIPIENTS, sendMail, type NoticeEnv } from "./taskNotices.ts";
import { pushToUser, type PushMessage } from "./webpush.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const oneLine = (s: string) => String(s).replace(/[\r\n]+/g, " ").slice(0, 140);

// deno-lint-ignore no-explicit-any
type Supa = any;
interface NoticeTaskRow { id: string; title: string | null; archived_at: string | null; workspace_id: string | null; project_id: string | null }

/** The workspace's active people and their roles (its owner as "owner"). */
export async function teamRoles(supa: Supa, workspaceId: string): Promise<Map<string, string>> {
  const roles = new Map<string, string>();
  const { data: ms } = await supa.from("workspace_members").select("user_id,role")
    .eq("workspace_id", workspaceId).eq("status", "active");
  for (const m of ms ?? []) if (m.user_id) roles.set(String(m.user_id), String(m.role ?? "member"));
  const { data: ws } = await supa.from("workspaces").select("owner_id").eq("id", workspaceId).maybeSingle();
  if (ws?.owner_id) roles.set(String(ws.owner_id), "owner");
  return roles;
}
/** The task's workspace's active people (and its owner): who can see a team task. */
export async function teamMembers(supa: Supa, workspaceId: string): Promise<Set<string>> {
  return new Set((await teamRoles(supa, workspaceId)).keys());
}

/** `actorId` has just asked for this approval, or decided on it: tell whoever it concerns. The caller has made sure that it's really them, and counted it against their limit. */
export async function sendApprovalNotice(supa: Supa, env: NoticeEnv, who: { actorId: string; actorName: string; approvalId: string }): Promise<{ status: number; body: Record<string, unknown> }> {
  const { actorId, actorName, approvalId } = who;
  const say = (body: Record<string, unknown>, status = 200) => ({ status, body });
  // the approval, its reviews and its task — everything comes from here, never from the request
  const { data: a } = (await supa.from("approvals")
    .select("id,task_id,workspace_id,requested_by,status,rule,title,note,created_at,resolved_at")
    .eq("id", approvalId).maybeSingle()) as { data: ApprovalRow | null };
  if (!a) return say({ error: "approval not found" }, 404);
  const { data: t } = (await supa.from("tasks").select("id,title,archived_at,workspace_id,project_id").eq("id", a.task_id)
    .maybeSingle()) as { data: NoticeTaskRow | null };
  if (!t) return say({ error: "approval not found" }, 404);
  if (t.archived_at) return say({ ok: true, sent: 0, note: "archived" });
  // a task that has left the request's workspace took no request with it (0047 cancels it): nobody
  // there is told about it, and nobody in its new home is told about the old workspace's request
  if (t.workspace_id !== a.workspace_id) return say({ ok: true, sent: 0, note: "moved" });
  // approvals are team-only: the caller can see the task if they're an active member (guests too)
  const members = await teamMembers(supa, a.workspace_id);
  if (!members.has(actorId)) return say({ error: "not allowed" }, 403);
  // Project access (0058): the caller must be able to see the task
  const access = noticeAccess(supa);
  const seen = await taskNoticeGate(access, { actorId, task: t, recipients: [], notFound: "approval not found" });
  if (!seen.ok) return say(seen.body, seen.status);
  const { data: revs } = await supa.from("approval_reviewers").select("user_id,decision,comment,decided_at").eq("approval_id", a.id);
  const plan = planApprovalNotice(a, (revs ?? []) as ReviewerRow[], actorId);
  if ("skip" in plan) return say({ ok: true, sent: 0, note: plan.skip });

  const told = await taskNoticeGate(access, {
    actorId, task: t, callerChecked: true, notFound: "approval not found",
    recipients: [...new Set(plan.recipients.map(String))].filter((id) => UUID.test(id) && id !== actorId && members.has(id)).slice(0, MAX_RECIPIENTS),
  });
  if (!told.ok) return say(told.body, told.status);
  const recips = told.recipients;
  const taskTitle = t.title || a.title || "";
  const path = `/?task=${encodeURIComponent(t.id)}`;
  const link = env.appUrl ? `${env.appUrl}${path}` : "";
  const mail = approvalEmail(plan, actorName, taskTitle, link);
  // (what it's about as it stands now: "Approve" under a phone's notice works for exactly that)
  const asked = env.senders && (env.senders.apns || env.senders.fcm) && plan.event === "requested" ? await readAsked(supa, a.id, t) : null;
  const push: PushMessage | null = env.senders ? approvalPush(plan, actorName, taskTitle, t.id, a.id, asked) : null;
  const text = approvalNoticeText(plan, actorName, taskTitle);
  const line = `${oneLine(actorName).slice(0, 60) || "Someone"} ${text.lead.replace(/ (on|for)$/, "")}`.trim();
  const store = supabaseQueueStore(supa);
  const base = { kind: "approval", bundleKey: `task:${t.id}`, taskId: t.id, actorId, actorName, title: oneLine(taskTitle) } as const;
  let sent = 0, pushed = 0;
  for (const id of recips) {
    const person = await readRecipient(supa, id).catch(() => DEFAULT_RECIPIENT);
    if (!person) continue;
    // once per recipient per event, email and push alike (a replayed call tells nobody again)
    const once = await hit(supa, `${KEY_PREFIX}notify:approval:${id}:${plan.eventKey}`, { windowSec: APPROVAL_EVENT_WINDOW_SEC + 60 });
    if (!once.allowed) continue;
    const snoozedUntil = await readSnoozedUntil(supa, id, t.id).catch(() => null);
    const now = new Date();
    if (push && env.senders) {
      const senders = env.senders;
      const r = await deliverNotice({ ...base, userId: id, channel: "push", eventKey: `approval:${plan.eventKey}`, payload: { v: 1, line, url: path, push } }, {
        store, now, prefs: person.prefs, snoozedUntil,
        send: async () => {
          const res = await pushToUser(supa, id, push, senders);
          return res.sent > 0 ? "sent" : res.failed > 0 || res.readFailed ? "failed" : "nothing";
        },
      });
      if (r.result === "sent") pushed++;
    }
    if (!env.resendKey) continue;
    const r = await deliverNotice({ ...base, userId: id, channel: "email", eventKey: `approval:${plan.eventKey}`, payload: { v: 1, line, url: path, email: mail } }, {
      store, now, prefs: person.prefs, snoozedUntil,
      send: () => sendMail(supa, env, id, mail.subject, mail.html, t.id),
    });
    if (r.result === "sent") sent++;
  }
  return say({ ok: true, sent, pushed });
}
