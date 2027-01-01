// ============================================================
// KANBO — what somebody was asked to approve, as one short line.
//
// A phone's notice carries it ("asked"), and "Approve" under that notice sends
// it back. If the task, its files, its sub-tasks or the request itself have
// changed since the notice was written, the line is another one, and nothing is
// approved (devicePress.ts). So nobody approves what they weren't shown.
//
// What counts is what the work is: its words, its days, its project, its own
// fields and its files. How it's getting on (status, priority, who has it, what
// was said about it, somebody's plan) doesn't: that isn't what was asked.
//
// It's written by a function that reads as the server (readAsked) and checked by
// one that reads as the person (askedNow): the same rows as JSON either way.
// Only the line leaves here, never the words, so nothing can be read from it.
//
// Pure module (no Deno globals, no remote imports). devicePress.db.test.ts.
// ============================================================
import { sha256Hex } from "./api/auth.ts";
import type { Tx } from "./api/types.ts";

type Row = Record<string, unknown>;
const OF_TASK = ["title", "description", "project_id", "workspace_id", "start_date", "due_date", "due_time", "effort_hours", "custom", "is_milestone", "recurrence"];
const OF_REQUEST = ["title", "note", "attachment_id", "rule"];
const MOST = 500;

/** The same thing is written the same way, whatever order its names came in. What isn't there and what's empty are alike. */
const plain = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(plain)
    : v && typeof v === "object" ? Object.fromEntries(Object.entries(v as Row).filter(([, x]) => x !== null && x !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, plain(x)]))
    : v ?? "";
/** (a day is a day and a number a number, whichever driver brought it) */
const pick = (r: Row, names: string[]) => names.map((n) => { const v = r[n]; return v === null || v === undefined ? "" : /_date$/.test(n) ? String(v).slice(0, 10) : n === "effort_hours" ? Number(v) : plain(v); });
const byId = (rows: readonly Row[]) => [...rows].sort((a, b) => (String(a.id) < String(b.id) ? -1 : 1));

export const ASKED_RE = /^[0-9a-f]{32}$/;
export async function askedLine(a: Row, t: Row, files: readonly Row[], parts: readonly Row[]): Promise<string> {
  return (await sha256Hex(JSON.stringify([1, String(a.id), pick(a, OF_REQUEST), pick(t, OF_TASK),
    byId(files).map((f) => [String(f.id), String(f.name ?? ""), Number(f.size ?? 0)]), byId(parts).map((p) => [String(p.id), String(p.title ?? "")])]))).slice(0, 32);
}

/** Read as the server, when the notice is written. `task`: as the notice calls it. null: it couldn't be read, or has changed this very moment, and then the notice has no button. */
// deno-lint-ignore no-explicit-any
export async function readAsked(supa: any, approvalId: string, task: { id: string; title: string | null }): Promise<string | null> {
  const taskId = task.id;
  try {
    const [a, t, files] = await Promise.all([
      supa.from("approvals").select("*").eq("id", approvalId).maybeSingle(),
      supa.from("tasks").select("*").eq("id", taskId).maybeSingle(),
      supa.from("attachments").select("id,name,size").eq("task_id", taskId).order("id").limit(MOST),
    ]);
    if (!a.data || !t.data || files.error || t.data.title !== task.title) return null;
    // (a sub-task in another project may be one that its reviewer can't see: only those beside it)
    const beside = supa.from("tasks").select("id,title").eq("parent_id", taskId).eq("project_id", t.data.project_id).is("archived_at", null);
    const parts = await (t.data.workspace_id ? beside.eq("workspace_id", t.data.workspace_id) : beside.is("workspace_id", null)).order("id").limit(MOST);
    return parts.error ? null : await askedLine(a.data, t.data, files.data ?? [], parts.data ?? []);
  } catch { return null; }
}

/** The same, as the person who is pressing. */
export async function askedNow(tx: Tx, approvalId: string): Promise<string | null> {
  const [r] = await tx.query<{ a: Row; t: Row; files: Row[]; parts: Row[] }>(
    `select to_jsonb(a) as a, to_jsonb(t) as t,
            (select coalesce(jsonb_agg(x), '[]'::jsonb) from (select f.id, f.name, f.size from public.attachments f where f.task_id = t.id order by f.id limit ${MOST}) x) as files,
            (select coalesce(jsonb_agg(x), '[]'::jsonb) from (select s.id, s.title from public.tasks s where s.parent_id = t.id and s.project_id = t.project_id
                and s.workspace_id is not distinct from t.workspace_id and s.archived_at is null order by s.id limit ${MOST}) x) as parts
       from public.approvals a join public.tasks t on t.id = a.task_id where a.id = $1::uuid`, [approvalId]);
  return r ? await askedLine(r.a, r.t, r.files, r.parts) : null;
}
