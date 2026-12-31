// ============================================================
// KANBO — "Call Ana, 15:00" rings at 15:00 (0065).
//
// A task with a time of day used to be in the morning list and nowhere else.
// The job that runs every minute (daily-reminders, mode "drain") now puts a
// notice in the queue when a task's time comes, in its person's own time zone,
// and sends it in the same run: to their phone, and to every browser they
// switched notifications on in. A task's time rings once, however often the job
// looks (the queue takes one notice per event key), and only if it's still
// open, still at that time and still theirs when it goes (notifyQueue's drain).
//
// Whose clock: the time zone chosen in Settings, else the one their device was
// last in (device_zones), else London. How long before is theirs to say
// (notify_prefs.due_at: 0, 10, 30 or 60 minutes, or false for never); with
// "Tasks due" switched off for notifications there are none.
//
// Before 0065 is in, nothing here does anything.
//
// "In 1 Hour" on a phone's notice is a notice of the same kind: againNotice.
// ============================================================
import { archivedProjectIds, inArchivedProject } from "./notifyAccess.ts";
import { taskPath } from "./notifyCompose.ts";
import { noticeAccess, type NoticeAccess } from "./notifyCrm.ts";
import { DEFAULT_TIMEZONE, dueLeadOf, hhmmToMinutes, isTimeZone, resolveNotifyPrefs, zonedTime } from "./notifyTiming.ts";
import { dueWords, type Notice, type QueueStore, type ServiceDb } from "./notifyQueue.ts";
import type { PushMessage } from "./webpush.ts";

/** A run that comes late (the job was held up) still rings what's this fresh. */
export const LATE_MS = 10 * 60_000;
/** Any change to a task counts as writing it (a colleague's comment on its order too): one made between its time and the job's look mustn't silence it. */
const JUST_WRITTEN_MS = 2 * 60_000;
const PAGE = 1000, MANY = 200, HOUR_MS = 3_600_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const oneLine = (s: unknown, n: number) => String(s ?? "").replace(/[\r\n]+/g, " ").trim().slice(0, n);

export interface TimedTask {
  id: string; title: string | null; due_date: string; due_time: string; assignee_id: string;
  workspace_id: string | null; project_id: string | null; updated_at: string | null;
}

/** Is now the moment? `before` minutes ahead of its time, or at the time itself where it was only written (or moved)
 *  later than that. Null: not now, long past, or written after its own time ("Called Ana, 15:00", at 15:05). */
export function ringing(t: Pick<TimedTask, "due_date" | "due_time" | "updated_at">, zone: string, before: number, now: Date): { due: Date } | null {
  const minutes = hhmmToMinutes(String(t.due_time ?? ""));
  if (!Number.isFinite(minutes) || !/^\d{4}-\d{2}-\d{2}$/.test(String(t.due_date ?? ""))) return null;
  const due = zonedTime(t.due_date, minutes, zone).getTime(), written = Date.parse(String(t.updated_at ?? "")) || 0;
  for (const lead of before > 0 ? [before, 0] : [0]) {
    const at = due - lead * 60_000;
    if (at <= now.getTime() && at > now.getTime() - LATE_MS && written <= at + JUST_WRITTEN_MS) return { due: new Date(due) };
  }
  return null;
}

const push = (id: string, title: string | null, url: string, body: string): PushMessage =>
  ({ title: oneLine(title, 140) || "Untitled task", body, url, tag: `due:${id}`, kind: "due", task: id, buttons: "due" });
const notice = (userId: string, t: { id: string; title: string | null }, eventKey: string, url: string, body: string, when: { at: string; rings: string; zone: string } | { again: true }): Notice => ({
  userId, channel: "push", kind: "due", eventKey, bundleKey: `due_at:${t.id}`, taskId: t.id, actorId: null, actorName: "", title: oneLine(t.title, 140),
  payload: { v: 1, line: "", url, push: push(t.id, t.title, url, body), ...when },
});

/** "In 1 Hour": the same task again, if it's still open then. Pressed twice in a minute, it's asked for once. */
export function againNotice(userId: string, t: { id: string; title: string | null }, url: string, now: Date): { notice: Notice; at: Date } {
  const at = new Date(now.getTime() + HOUR_MS);
  return { at, notice: notice(userId, t, `again:${t.id}:${at.toISOString().slice(0, 16)}`, url, "Still to do", { again: true }) };
}

/** …asked for on their phone (device.ts). False: there's no queue to keep it in. */
export async function remindAgain(db: ServiceDb, store: Pick<QueueStore, "enqueue">, userId: string, t: { id: string; title: string | null; workspaceId: string | null }, now: Date): Promise<boolean> {
  const a = againNotice(userId, t, await opensAt(noticeAccess(db), userId, t.id, t.workspaceId), now);
  return (await store.enqueue(a.notice, a.at, { now })).status !== "unavailable";
}

/** Where a task opens (one of the CRM's opens there). */
async function opensAt(access: NoticeAccess, userId: string, id: string, workspaceId: string | null): Promise<string> {
  const inCrm = workspaceId ? await access.crmTasks(userId, [id]).catch(() => new Set<string>()) : new Set<string>();
  return taskPath({ id, ...(workspaceId && inCrm.has(id.toLowerCase()) ? { crm: workspaceId } : {}) });
}

/** Put a notice in the queue for every task whose time has come. Safe to run as often as you like. */
export async function queueDueAt(db: ServiceDb, store: Pick<QueueStore, "enqueue">, now: Date): Promise<{ queued: number; off?: true }> {
  if ((await db.from("device_zones").select("user_id").limit(1)).error) return { queued: 0, off: true };   // before 0065
  // somewhere on earth it's still yesterday, or already tomorrow
  const day = (n: number) => new Date(now.getTime() + n * 24 * HOUR_MS).toISOString().slice(0, 10);
  const tasks: TimedTask[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await db.from("tasks").select("id,title,due_date,due_time,assignee_id,workspace_id,project_id,updated_at")
      .gte("due_date", day(-1)).lte("due_date", day(1)).not("due_time", "is", null).neq("status", "done").is("archived_at", null)
      .not("assignee_id", "is", null).order("id").range(from, from + PAGE - 1);
    if (error) throw new Error(`timed tasks: ${error.message ?? error}`);
    tasks.push(...((data ?? []) as TimedTask[]).filter((t) => UUID.test(String(t.assignee_id))));
    if (!data || data.length < PAGE) break;
  }
  const people = new Map<string, { zone: string; lead: number }>(), ids = [...new Set(tasks.map((t) => t.assignee_id))];
  for (let i = 0; i < ids.length; i += MANY) {
    const some = ids.slice(i, i + MANY);
    const { data: ps, error } = await db.from("profiles").select("id,notify_prefs,suspended,approved").in("id", some);
    if (error) throw new Error(`people: ${error.message ?? error}`);
    const { data: zs, error: e2 } = await db.from("device_zones").select("user_id,zone").in("user_id", some);
    if (e2) throw new Error(`time zones: ${e2.message ?? e2}`);
    const theirs = new Map(((zs ?? []) as { user_id: string; zone: string }[]).map((z) => [z.user_id, z.zone]));
    for (const p of (ps ?? []) as { id: string; notify_prefs: { timezone?: unknown } | null; suspended: boolean | null; approved: boolean | null }[]) {
      const lead = dueLeadOf(p.notify_prefs);
      if (p.suspended || p.approved === false || lead === null || !resolveNotifyPrefs(p.notify_prefs).channel("due", "push")) continue;
      const zone = [p.notify_prefs?.timezone, theirs.get(p.id)].find(isTimeZone) ?? DEFAULT_TIMEZONE;
      people.set(p.id, { zone, lead });
    }
  }
  const now_: { t: TimedTask; due: Date; zone: string }[] = [];
  for (const t of tasks) {
    const p = people.get(t.assignee_id), r = p && ringing(t, p.zone, p.lead, now);
    if (r) now_.push({ t, due: r.due, zone: p!.zone });
  }
  if (!now_.length) return { queued: 0 };
  // as the morning list: nothing from a project that was put away
  const archived = await archivedProjectIds(db, now_.map((x) => x.t)), access = noticeAccess(db);
  let queued = 0;
  for (const { t, due, zone } of now_) {
    if (inArchivedProject(t, t.assignee_id, archived)) continue;
    const url = await opensAt(access, t.assignee_id, t.id, t.workspace_id), at = `${t.due_date}T${t.due_time}`;
    const r = await store.enqueue(notice(t.assignee_id, t, `due_at:${t.id}:${at}`, url, dueWords(at, due.getTime(), now), { at, rings: due.toISOString(), zone }), now, { now });
    if (r.status === "queued") queued++;
  }
  return { queued };
}
