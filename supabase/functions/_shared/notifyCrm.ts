// ============================================================
// KANBO — the CRM's notices by push and email (0062).
//
// 0062's trigger on crm_notices puts one row for push and one for email in
// notify_queue, to go after a short wait. A row says only which notice it is
// (its bundle is "crm:<workspace>"); its words are read when it goes:
//   • read, deleted, answered, or about something they can't open any more
//     (or they've left the team): it isn't sent;
//   • several waiting for one person go as one: "4 things in your CRM";
//   • someone asking to read an email: who asks, never what the email is.
// Settings: "crm_email" / "crm_push", and "crm_off" for each kind. Quiet
// hours and the daily digest (which has them in it) as for everything else.
//
// Also which of Kanbo's tasks are the CRM's: everyone on the team may read
// them, a guest never (0062, section 13), and what these functions send, and
// the calendar feed, is read with the service role, which skips that rule.
//
// Without 0062 every answer is "nothing", and everything is as it was. Pure (no Deno globals, no remote imports).
// ============================================================
import { esc, oneLine, renderEmail } from "./email.ts";
import type { Composed } from "./notifyCompose.ts";
import { AccessLookupFailed, projectAccess, type ProjectAccess, type RpcDb } from "./projectAccess.ts";

export const CRM_BUNDLE = "crm:";
/** Is this queued row a CRM notice? (Its `kind` says "comment": one the queue's own check takes.) */
export const isCrmRow = (r: { bundle_key?: string | null }): boolean => String(r.bundle_key ?? "").startsWith(CRM_BUNDLE);
/** The notice a queued row is about. */
export function crmNoticeId(payload: unknown): string | null {
  const id = (payload as { crm?: { noticeId?: unknown } } | null)?.crm?.noticeId;
  return typeof id === "string" ? id.toLowerCase() : null;
}

/** Is this error saying 0062 isn't in: this function of its own isn't there? (Something it needs that's missing is a failure,
 *  never "nothing to hide".) */
const noCrm = (error: unknown, fn: string): boolean => {
  const e = error as { code?: unknown; message?: unknown } | null, code = String(e?.code ?? "");
  return code === "PGRST202" || (code === "42883" && String(e?.message ?? "").includes(fn));
};

/** What crm_svc_notices_out answers. */
export interface CrmNotice {
  id: string;
  workspaceId: string;
  workspace: string;
  kind: string;
  /** null: it can't be said what it's about, only that there's something */
  title: string | null;
  body: string;
  link: string;
  /** who did it ("" when it was Kanbo) */
  actor: string;
  /** there's a question in it to answer */
  asks: boolean;
  at: string;
}

const str = (v: unknown) => (typeof v === "string" ? v : "");
/** The notices this person may still be told about, oldest first: these, or every unread one since a time. [] without 0062. */
export async function crmNoticesOut(db: RpcDb, userId: string, which: { ids: readonly string[] } | { since: string }): Promise<CrmNotice[]> {
  const { data, error } = await db.rpc("crm_svc_notices_out", { p_user: userId, p_ids: "ids" in which ? which.ids : null, p_since: "since" in which ? which.since : null });
  if (error) {
    if (noCrm(error, "crm_svc_notices_out")) return [];
    throw new Error(`lookup failed (crm notices): ${String((error as { message?: unknown }).message ?? error)}`.slice(0, 300));
  }
  return (Array.isArray(data) ? data : []).map((n) => ({
    id: str(n.id).toLowerCase(), workspaceId: str(n.workspaceId), workspace: str(n.workspace), kind: str(n.kind), title: typeof n.title === "string" ? n.title : null,
    body: str(n.body), link: str(n.link), actor: str(n.actor), asks: n.asks === true, at: str(n.at),
  }));
}

/** It asks something of them, so it's pushed at once even to someone on the daily digest. */
export const crmAsks = (n: Pick<CrmNotice, "kind" | "asks">): boolean => n.asks || n.kind === "mention" || n.kind === "email_request";

/** What a notice says: a line, and what's under it. Someone asking to read an email is named, and nothing else is. */
export function crmWords(n: CrmNotice): { title: string; body: string } {
  if (n.kind === "email_request") return { title: `${oneLine(n.actor, 60) || "Someone"} asked to read one of your emails`, body: "Open it in the CRM and choose what they can see." };
  if (n.title === null) return { title: "There’s something new in your CRM", body: "" };
  return { title: oneLine(n.title, 160) || "There’s something new in your CRM", body: oneLine(n.body, 300) };
}

const ALL = "/crm/notifications";
/** Where it opens, always inside the CRM: a mention or reply at the record's comments, as in the CRM itself. `ws` says whose CRM it is. */
export function crmPathOf(n: Pick<CrmNotice, "kind" | "link" | "workspaceId">): string {
  let path = /^\/crm(?:[/?#][^\s\\]*)?$/.test(n.link) && !n.link.includes("//") ? n.link : ALL;
  if ((n.kind === "mention" || n.kind === "reply") && /^\/crm\/o\/[^/?#]+\/[^/?#]+$/.test(path)) path += "/comments";
  return withWorkspace(path, n.workspaceId);
}
const withWorkspace = (path: string, ws: string): string => {
  if (!ws) return path;
  const [rest, hash] = path.split("#");
  return `${rest}${rest.includes("?") ? "&" : "?"}ws=${encodeURIComponent(ws)}${hash ? `#${hash}` : ""}`;
};

const FOOT = "Change CRM notifications in Kanbo › Settings › Notifications.";
/** One push and one email for one person's notices from one CRM (oldest first). One reads as itself; several as "4 things in your CRM". */
export function composeCrm(notices: readonly CrmNotice[], appUrl: string): Composed {
  const n = notices[0];
  if (!n) return {};
  if (notices.length === 1) {
    const { title, body } = crmWords(n), url = crmPathOf(n);
    const mail = renderEmail({
      heading: title,
      paragraphs: body ? [`<span style="display:block;padding:8px 12px;border-left:3px solid #e4e4e7">${esc(body)}</span>`] : [],
      cta: appUrl ? { label: "Open the CRM", href: `${appUrl}${url}` } : undefined, footnotes: [FOOT],
    });
    // (what's under it is often somebody's comment, or a customer's words: a phone gets the title only; and a workflow's
    // title can have a customer's words in it too)
    // (and the comment it's about, for the app's "Reply". The link of a mention or a reply ends in it: crm_trg_comment_told)
    const said = n.title !== null && (n.kind === "mention" || n.kind === "reply") ? /#([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i.exec(n.link)?.[1].toLowerCase() : undefined;
    return { push: { title: oneLine(title, 120), body: oneLine(body, 160), phoneBody: "Open the CRM to see it.", ...(n.kind === "workflow" ? { phoneTitle: "Something new in your CRM" } : {}), url, tag: `crm-${n.id}`, ...(said ? { crm: said } : {}) }, email: { subject: oneLine(title, 180), html: mail.html, text: mail.text } };
  }
  const heading = `${notices.length} things in your CRM`, url = withWorkspace(ALL, n.workspaceId);
  const mail = renderEmail({
    heading, paragraphs: [crmList(notices.slice(0, 20), appUrl), ...(notices.length > 20 ? [`…and ${notices.length - 20} more.`] : [])],
    cta: appUrl ? { label: "Open the CRM", href: `${appUrl}${url}` } : undefined, footnotes: [FOOT],
  });
  // what asks something of them is said first
  const first = [...notices].sort((a, b) => Number(crmAsks(b)) - Number(crmAsks(a)));
  return {
    push: { title: heading, body: oneLine(first.slice(0, 3).map((x) => crmWords(x).title).join(" · "), 160), phoneBody: "Open the CRM to see them.", url, tag: `crm-${n.workspaceId}` },
    email: { subject: heading, html: mail.html, text: mail.text },
  };
}

/** The list in a bundle and in the daily digest: each opens where it's about. The CRM's name is on each when there's more than one. */
export function crmList(notices: readonly CrmNotice[], appUrl: string): string {
  const several = new Set(notices.map((n) => n.workspaceId)).size > 1;
  const rows = notices.map((n) => {
    const { title, body } = crmWords(n);
    const head = appUrl ? `<a href="${esc(`${appUrl}${crmPathOf(n)}`)}" style="color:#18181b;font-weight:600;text-decoration:none">${esc(title)}</a>` : `<strong>${esc(title)}</strong>`;
    const under = [several ? oneLine(n.workspace, 60) : "", n.kind === "email_request" ? "" : body].filter(Boolean).join(": ");
    return `<li style="margin:0 0 10px">${head}${under ? `<br><span style="color:#52525b">${esc(under)}</span>` : ""}</li>`;
  });
  return `<ul style="margin:0;padding:0 0 0 18px">${rows.join("")}</ul>`;
}

/** Without the "Maya gave you a task" notices of tasks that Kanbo's own part of the digest has just told them of (`said`: those tasks' titles, one for each). */
export function crmNotSaid(notices: readonly CrmNotice[], said: readonly string[]): CrmNotice[] {
  const left = [...said];
  return notices.filter((n) => {
    const i = n.kind === "assigned" && /^\/crm\/tasks([/?#]|$)/.test(n.link) ? left.indexOf(n.body) : -1;
    if (i >= 0) left.splice(i, 1);
    return i < 0;
  });
}

/* ---------- Kanbo's tasks that are the CRM's ---------- */

/** One of the CRM's tasks, for one person. `kept`: they mustn't hear of it (a guest, or not on the team any more). */
interface CrmTask { user: string; task: string; kept: boolean }
/** An answer has a row for each person and task, and PostgREST cuts one off at 1,000 rows. */
const ROWS = 500;
/** Of these tasks, the CRM's own, for each of these people (lower-case ids). null: 0062 isn't in. Throws AccessLookupFailed. */
async function crmTasksFor(db: RpcDb, users: readonly string[], tasks: readonly string[]): Promise<CrmTask[] | null> {
  const out: CrmTask[] = [], who = [...new Set(users)], ids = [...new Set(tasks)];
  if (!who.length) return out;
  const each = Math.max(1, Math.floor(ROWS / who.length));
  for (let i = 0; i < ids.length; i += each) {
    let r: { data: unknown; error: unknown } | null;
    try { r = await db.rpc("crm_svc_tasks_for", { p_users: who, p_tasks: ids.slice(i, i + each) }); } catch (e) { throw new AccessLookupFailed("crm_svc_tasks_for", e); }
    if (r?.error) {
      if (noCrm(r.error, "crm_svc_tasks_for")) return null;
      throw new AccessLookupFailed("crm_svc_tasks_for", r.error);
    }
    if (!Array.isArray(r?.data)) throw new AccessLookupFailed("crm_svc_tasks_for", "no answer");
    for (const x of r.data as Record<string, unknown>[]) out.push({ user: str(x.user_id).toLowerCase(), task: str(x.task_id).toLowerCase(), kept: x.hidden !== false });
  }
  return out;
}
/** Of these tasks, the CRM's that this person mustn't be shown (lower-case ids). For the calendar feed. Throws AccessLookupFailed. */
export async function crmTasksKeptFrom(db: RpcDb, userId: string, tasks: readonly string[]): Promise<Set<string>> {
  return new Set(((await crmTasksFor(db, [userId], tasks)) ?? []).filter((x) => x.kept).map((x) => x.task));
}

/** Of these tasks, those of a team whose CRM is closed. Before 0069 every team has it; any other trouble throws. */
async function shutTasks(db: RpcDb, tasks: readonly string[]): Promise<Set<string>> {
  const { data, error } = await db.rpc("paid_crm_shut", { p_tasks: tasks });
  if (error && noCrm(error, "paid_crm_shut")) return new Set();
  if (error || !Array.isArray(data)) throw new AccessLookupFailed("paid_crm_shut", error ?? "no answer");
  return new Set(data.map((id) => str(id).toLowerCase()));
}

/** project access as Kanbo's emails and pushes ask it, plus the CRM's own rule on its tasks. */
export interface NoticeAccess extends ProjectAccess {
  /** of these tasks they can see, the CRM's own: they open in the CRM. Not while their team's CRM is closed (0069): then they open in Kanbo */
  crmTasks(userId: string, ids: readonly string[]): Promise<Set<string>>;
}

/**
 * projectAccess, and then: a task of the CRM's isn't one a guest can see. Any
 * other task, and every task without 0062, is answered exactly as before. A
 * lookup that fails throws AccessLookupFailed, so what waits is tried again and
 * is never sent unchecked.
 */
export function noticeAccess(db: RpcDb): NoticeAccess {
  const base = projectAccess(db);
  let missing = false;
  const rows = async (users: readonly string[], tasks: readonly string[]): Promise<CrmTask[]> => {
    if (missing) return [];
    const got = await crmTasksFor(db, users, tasks);
    if (!got) missing = true;
    return got ?? [];
  };
  return {
    get before0058() { return base.before0058; },
    visibleTaskIds: async (userId, ids) => {
      const seen = await base.visibleTaskIds(userId, ids);
      const no = new Set((await rows([userId], seen)).filter((x) => x.kept).map((x) => x.task));
      return no.size ? seen.filter((id) => !no.has(id.toLowerCase())) : seen;
    },
    canSeeTask: async (userId, taskId) => (await base.canSeeTask(userId, taskId)) && !(await rows([userId], [taskId])).some((x) => x.kept),
    usersWhoCanSeeTask: async (taskId, userIds) => {
      const seen = await base.usersWhoCanSeeTask(taskId, userIds);
      const no = new Set((await rows(seen, [taskId])).filter((x) => x.kept).map((x) => x.user));
      return no.size ? seen.filter((id) => !no.has(id.toLowerCase())) : seen;
    },
    canSeeProject: base.canSeeProject,
    usersWhoCanSeeProject: base.usersWhoCanSeeProject,
    closedProjects: base.closedProjects,
    projectIsOpen: base.projectIsOpen,
    projectRank: base.projectRank,
    // (only for where a link goes, so not knowing means Kanbo's own page)
    crmTasks: async (userId, ids) => {
      try {
        const own = (await rows([userId], ids)).filter((x) => !x.kept).map((x) => x.task);
        const shut = own.length ? await shutTasks(db, own) : new Set<string>();
        return new Set(own.filter((id) => !shut.has(id)));
      } catch { return new Set<string>(); }
    },
  };
}
