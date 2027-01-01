// ============================================================
// KANBO — telling people about a task: who gave it to whom, who said what on it.
//
// The website asks for this right after the save (the notify function), and so
// does what a phone's own buttons, widget and share sheet do (the device
// function), where no page is open to ask. Everything in a notice comes from
// the database, never from whoever asks: the task, its title, who can see it,
// and proof that it just happened.
//
// Moved here from notify/index.ts, where approvals, kudos and updates still are.
// ============================================================
import { noticeRequestBody, replyAddressFor } from "./emailReply.ts";
import { taskNoticeGate } from "./notifyAccess.ts";
import { eventEmail, noticeLine } from "./notifyCompose.ts";
import { noticeAccess } from "./notifyCrm.ts";
import { DEFAULT_RECIPIENT, deliverNotice, readRecipient, readSnoozedUntil, supabaseQueueStore, type Notice, type SendOutcome } from "./notifyQueue.ts";
import { hit, KEY_PREFIX } from "./limits.ts";
import type { PushSenders } from "./phonepush.ts";
import { assignmentEventKey, PUSH_EVENT_WINDOW_SEC, pushOnceKeys, pushToUser, taskEventPush, taskPage, type AssigneeEvent } from "./webpush.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const oneLine = (s: string) => String(s).replace(/[\r\n]+/g, " ").slice(0, 140);
export const MAX_RECIPIENTS = 25;

// deno-lint-ignore no-explicit-any
type Supa = any;

export interface NoticeEnv { resendKey: string | undefined; from: string; appUrl: string; senders: PushSenders | null }

interface TaskRow {
  id: string; title: string | null; user_id: string; workspace_id: string | null; project_id: string | null; assignee_id: string | null;
  followers: string[] | null; collaborators: string[] | null; archived_at: string | null; created_at: string | null;
}
/** roles that may change tasks (0041 can_write); guests are read-only */
const WRITERS = new Set(["owner", "admin", "member"]);

/** Resend, for one person (their address from auth, never from the request). With a task (assigned,
 *  mention, comment, approval) it may carry a Reply-To so the person can answer by email (0060): only
 *  when 0060 is in, switched on, and they can comment; otherwise the request is exactly as before. */
export async function sendMail(supa: Supa, env: NoticeEnv, userId: string, subject: string, html: string, taskId?: string): Promise<SendOutcome> {
  if (!env.resendKey) return "nothing";
  const { data: u } = await supa.auth.admin.getUserById(userId);
  const email = u?.user?.email;
  if (!email) return "nothing";
  const replyTo = taskId ? await replyAddressFor(supa, userId, taskId) : null;
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${env.resendKey}`, "Content-Type": "application/json" },
    body: noticeRequestBody(env.from, email, subject, html, replyTo),
  });
  if (res.ok) return "sent";
  console.error("resend", res.status, await res.text().catch(() => ""));
  return "failed";
}

/** how many of these calls one person may make: room for reassigning a lot at once, and an end to it */
export const NOTICE_LIMIT = { windowSec: 600, max: 150 };

/** What the notices call them. */
export async function personsName(supa: Supa, userId: string): Promise<string> {
  const { data: p } = await supa.from("profiles").select("first_name,last_name").eq("id", userId).maybeSingle();
  const name = `${p?.first_name ?? ""} ${p?.last_name ?? ""}`.trim();
  if (name) return name;
  const { data: u } = await supa.auth.admin.getUserById(userId).catch(() => ({ data: null }));
  return u?.user?.email || "Someone";
}

export type TaskEvent = "assigned" | "mention" | "comment";
export type TaskNoticeResult = { told: true } | { told: false; status: number; body: Record<string, unknown> };
const no = (status: number, error: string): TaskNoticeResult => ({ told: false, status, body: { error } });
const none = (note: string): TaskNoticeResult => ({ told: false, status: 200, body: { ok: true, sent: 0, note } });

/** `actorId` just did this: tell whoever it concerns. The caller has made sure that it's really them, and counted it against their limit. */
export async function sendTaskNotice(supa: Supa, env: NoticeEnv, a: { actorId: string; actorName: string; ev: TaskEvent; taskId: string; /** the website's word for who it was given to (email only) */ recipientIds?: unknown }): Promise<TaskNoticeResult> {
  const { actorId, actorName, ev, taskId } = a;
  // the task — title/recipients come from here, never from the request
  const { data: t } = (await supa.from("tasks")
    .select("id,title,user_id,workspace_id,project_id,assignee_id,followers,collaborators,archived_at,created_at")
    .eq("id", taskId).maybeSingle()) as { data: TaskRow | null };
  if (!t) return no(404, "task not found");
  if (t.archived_at) return none("archived");

  // who can see this task: its creator (personal) or active workspace members
  const members = new Set<string>();
  let actorRole = "none";
  if (t.workspace_id) {
    const { data: ms } = await supa.from("workspace_members").select("user_id,role")
      .eq("workspace_id", t.workspace_id).eq("status", "active");
    for (const m of ms ?? []) {
      if (!m.user_id) continue;
      members.add(m.user_id);
      if (m.user_id === actorId) actorRole = String(m.role ?? "none");
    }
    const { data: ws } = await supa.from("workspaces").select("owner_id").eq("id", t.workspace_id).maybeSingle();
    if (ws?.owner_id) { members.add(ws.owner_id); if (ws.owner_id === actorId) actorRole = "owner"; }
  } else {
    members.add(t.user_id);
    if (t.user_id === actorId) actorRole = "owner";
  }
  if (!members.has(actorId)) return no(403, "not allowed");
  // only someone who can change tasks can have assigned one (guests can still comment)
  if (ev === "assigned" && !WRITERS.has(actorRole)) return no(403, "not allowed");
  // Project access (0058): they must be able to see this task (and edit it, to have assigned it)
  const access = noticeAccess(supa);
  const seen = await taskNoticeGate(access, { actorId, task: t, recipients: [], needsEdit: ev === "assigned", notFound: "task not found" });
  if (!seen.ok) return { told: false, status: seen.status, body: seen.body };

  // recipients by event, from the database
  let recips: string[] = [];
  // the event this call is about: push needs proof (null → no push); email falls back to a 10-minute key
  let eventKey: string | null = null;
  let pushTo: Set<string> | null = null;
  if (ev === "assigned") {
    // email: the app fires this alongside the save, so the row may not show
    // the new assignee yet — accept the named assignee too (still members-only below)
    const named = Array.isArray(a.recipientIds) ? a.recipientIds.slice(0, 3).map(String) : [];
    recips = [t.assignee_id ?? "", ...named];
    // push: only the assignee the database has, and only if it shows this
    // person just made that assignment
    if (t.assignee_id) {
      const since = new Date(Date.now() - PUSH_EVENT_WINDOW_SEC * 1000).toISOString();
      const { data: evs } = await supa.from("task_events").select("id,actor_id,new_value,created_at")
        .eq("task_id", taskId).eq("field", "assignee").eq("actor_id", actorId).gte("created_at", since)
        .order("created_at", { ascending: false }).limit(5);
      eventKey = assignmentEventKey(t, (evs ?? []) as AssigneeEvent[], actorId);
      pushTo = new Set([String(t.assignee_id)]);
    }
  } else {
    // the actor's most recent comment on this task (the one that triggered this)
    const since = new Date(Date.now() - 10 * 60 * 1000).toISOString();
    const { data: c } = await supa.from("comments").select("id,mentions,created_at")
      .eq("task_id", taskId).eq("user_id", actorId).gte("created_at", since)
      .order("created_at", { ascending: false }).limit(1).maybeSingle();
    const mentioned = ((c?.mentions as string[] | null) ?? []).map(String);
    if (!c) return none("no recent comment");
    if (c.id) eventKey = `c:${c.id}`;
    if (ev === "mention") {
      recips = mentioned;
    } else {
      // creator, assignee, collaborators, followers — minus anyone who already
      // gets the (more specific) mention email for this same comment
      recips = [t.user_id, t.assignee_id ?? "", ...(t.collaborators ?? []), ...(t.followers ?? [])]
        .filter((id) => !mentioned.includes(id));
    }
  }
  recips = [...new Set(recips.map(String))]
    .filter((id) => UUID.test(id) && id !== actorId && members.has(id))
    .slice(0, MAX_RECIPIENTS);
  // ...and only people who can see it are told (a project may be Members only or Private)
  const told = await taskNoticeGate(access, { actorId, task: t, recipients: recips, callerChecked: true, notFound: "task not found" });
  if (!told.ok) return { told: false, status: told.status, body: told.body };
  recips = told.recipients;

  const title = oneLine(t.title || "a task");
  const commentId = eventKey?.startsWith("c:") ? eventKey.slice(2) : null, path = taskPage(taskId, commentId);
  const link = env.appUrl ? `${env.appUrl}${path}` : "";
  const push = env.senders && eventKey ? taskEventPush(ev, actorName, t.title || "", taskId, commentId) : null;
  const mail = env.resendKey ? eventEmail(ev, actorName, t.title || "", link) : null;
  const line = noticeLine(ev, actorName);
  // without the queue (0048 not run): the old guard — once per recipient per event, at most once a minute per task and kind
  const pushOnce = (id: string) => async () => {
    for (const k of pushOnceKeys(id, taskId, ev, eventKey!)) {
      if (!(await hit(supa, `${KEY_PREFIX}${k.key}`, { windowSec: k.windowSec })).allowed) return false;
    }
    return true;
  };
  const store = supabaseQueueStore(supa);
  const base = { kind: ev, bundleKey: `task:${taskId}`, taskId, actorId, actorName, title } as const;
  for (const id of recips) {
    // can't read the profile right now: the defaults, as before (a fresh event is never lost to it)
    const person = await readRecipient(supa, id).catch(() => DEFAULT_RECIPIENT);
    if (!person) continue;   // suspended, not approved, or gone
    const snoozedUntil = await readSnoozedUntil(supa, id, taskId).catch(() => null);
    const now = new Date();
    // push: every device they switched on — when the event is proven and this person may get it
    if (push && env.senders && (!pushTo || pushTo.has(id))) {
      const senders = env.senders;
      const n: Notice = { ...base, userId: id, channel: "push", eventKey: `${ev}:${eventKey}`, payload: { v: 1, line, url: path, push } };
      await deliverNotice(n, {
        store, now, prefs: person.prefs, snoozedUntil,
        send: async ({ recorded }) => {
          const res = await pushToUser(supa, id, push, senders, recorded ? {} : { allow: pushOnce(id) });
          return res.sent > 0 ? "sent" : res.failed > 0 || res.readFailed ? "failed" : "nothing";
        },
      });
    }
    if (!mail) continue; // push-only set-up: no email
    const emailKey = eventKey ?? `a:${taskId}:${id}:${Math.floor(Date.now() / 600_000)}`;
    const n: Notice = { ...base, userId: id, channel: "email", eventKey: `${ev}:${emailKey}`, payload: { v: 1, line, url: path, email: mail } };
    await deliverNotice(n, {
      store, now, prefs: person.prefs, snoozedUntil,
      send: () => sendMail(supa, env, id, mail.subject, mail.html, taskId),
    });
  }
  return { told: true };
}
