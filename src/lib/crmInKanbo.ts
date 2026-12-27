/* ============================================================
   KANBO — what Kanbo's own pages say about the CRM (0062): which
   projects are its, how many of its notifications are waiting, and
   what a task is about. Fetched after sign-in and only where the CRM
   is on, never in Kanbo's first page; and it reads none of the CRM's
   tables until crmReady() has said they're there (the website can be
   ahead of the database).
   ============================================================ */
import type { WorkspaceMember } from "../data/types";
import { carryCrmLinks, crmThere } from "./crmReady";
import { sampleCrm } from "./crmSample";
import { noteCrmProjects } from "./projectAccess";
import { supabase } from "./supabase";

/** One workspace's CRM as this person has it: the projects its tasks live in (the one now, and any before it), and how many
 *  of their own notifications there are unread (100: that many or more). */
export interface CrmHere { projects: string[]; unread: number }
/** By workspace. One that isn't in it has no CRM in use, or its CRM isn't theirs to open. */
export type CrmsHere = Readonly<Record<string, CrmHere>>;
/** A record a task is about: enough of it for the task's panel. */
export interface AboutRecord { id: string; name: string; logoUrl: string | null; /** its kind, in the CRM's addresses and in words */ slug: string; kind: string }

const MANY = 100;
/** PostgREST gives the one row beside another as itself, or (before version 11) in a list of one. */
const one = <T,>(x: T | T[] | null | undefined): T | null => (Array.isArray(x) ? x[0] : x) ?? null;

let last: { key: string; crms: CrmsHere } | null = null;
/** Every CRM they can open, in one read, made when Kanbo has read its own data. The same object while nothing has changed.
 *  Null: it couldn't be asked just now, so what was known stands. */
export async function crmsHere(members: WorkspaceMember[]): Promise<CrmsHere | null> {
  const crms = supabase ? await readCrms() : sampleCrm()?.here() ?? {};
  if (!crms) return null;
  const guests = new Map<string, ReadonlySet<string>>();
  for (const [ws, c] of Object.entries(crms)) {
    const theirs = new Set(members.filter((m) => m.workspaceId === ws && m.role === "guest" && m.userId).map((m) => m.userId!));
    for (const p of c.projects) guests.set(p, theirs);
  }
  noteCrmProjects(guests);
  const key = JSON.stringify([crms, [...guests].map(([p, who]) => [p, [...who]])]);
  if (last?.key !== key) last = { key, crms };
  return last.crms;
}
async function readCrms(): Promise<CrmsHere | null> {
  if (!supabase || !(await crmThere())) return {};
  const { data, error, status } = await supabase.from("workspaces")
    .select("id,crm_settings!inner(tasks_project_id,past_project_ids),crm_notices(id)")
    .is("crm_notices.read_at", null).limit(MANY, { referencedTable: "crm_notices" });
  if (error) return status === 404 ? {} : null; // switched off since; or a bad moment
  const out: Record<string, CrmHere> = {};
  for (const w of (data ?? []) as unknown as { id: string; crm_settings: Setup | Setup[] | null; crm_notices: { id: string }[] | null }[]) {
    const s = one(w.crm_settings);
    if (s) out[w.id] = { projects: [s.tasks_project_id, ...(s.past_project_ids ?? [])].filter((p): p is string => !!p), unread: w.crm_notices?.length ?? 0 };
  }
  // (the task panel's "About" will be wanted too: here before it's opened, so the row doesn't arrive after the rest)
  if (Object.keys(out).length) void import("../components/crm/TaskAbout").catch(() => { /* asked for again when it's needed */ });
  return out;
}
interface Setup { tasks_project_id: string | null; past_project_ids: string[] | null }

/** What a task is about, in the CRM's own order. Only what this person may open there comes back; the database leaves out
 *  the rest, so nothing here names it. Null: it couldn't be asked. */
export async function taskAbout(taskId: string): Promise<AboutRecord[] | null> {
  if (!supabase) return sampleCrm()?.about(taskId) ?? [];
  if (!/^[0-9a-f-]{36}$/i.test(taskId) || !(await crmThere())) return []; // (one still being saved has nothing yet)
  const { data, error } = await supabase.from("crm_task_links")
    .select("record:crm_records!inner(id,name,logo_url,created_at,object:crm_objects!inner(slug,singular))").eq("task_id", taskId);
  if (error) return null;
  return ((data ?? []) as unknown as { record: Row | Row[] | null }[]).flatMap((l) => one(l.record) ?? [])
    .sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : a.id < b.id ? -1 : 1))
    .flatMap((r) => { const kind = one(r.object); return kind ? [{ id: r.id, name: r.name ?? "", logoUrl: r.logo_url, slug: kind.slug, kind: kind.singular }] : []; });
}
interface Kind { slug: string; singular: string }
interface Row { id: string; name: string | null; logo_url: string | null; created_at: string; object: Kind | Kind[] | null }

const waiting = new Set<(taskId: string) => void>();
/** Told when a task made here has been given what it's about (its panel may already be open). */
export function onAbout(tell: (taskId: string) => void): () => void { waiting.add(tell); return () => { waiting.delete(tell); }; }
/** A repeating task ticked off here makes its next one here: the new one is about the same people, companies and deals. */
export async function carryAbout(workspaceId: string, from: string, created: Promise<string | null>): Promise<void> {
  await carryCrmLinks(workspaceId, from, created);
  const to = await created.catch(() => null);
  if (!to) return;
  if (!supabase) sampleCrm()?.carry(from, to);
  waiting.forEach((tell) => tell(to));
}
