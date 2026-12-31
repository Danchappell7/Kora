/* ============================================================
   KANBO — report and block (database update 0064), for Kanbo and its
   CRM alike. Until 0064 has run none of it shows: no Report, no Block.

   The database keeps the promise a block makes (it drops the notice
   before there is one: Inbox, email and push). What's here only folds
   away what someone you've blocked wrote. The list is kept on the
   device too, so it holds from the first moment and without a signal.

   askReport() and askBlock() open the one window for it
   (components/safety/SafetyWindow, by way of Root).
   ============================================================ */
import { useSyncExternalStore } from "react";
import { supabase } from "./supabase";

export type Reported = "person" | "task" | "comment" | "file" | "project" | "doc" | "update" | "update_comment" | "crm_record" | "crm_note" | "crm_comment" | "crm_file" | "ai_answer" | "other";
export type Reason = "rude" | "sexual" | "threat" | "spam" | "private" | "wrong" | "other";

/** (0064's rb_tell says the same words to whoever hears of it) */
export const REASONS: readonly { id: Reason; label: string }[] = [
  { id: "rude", label: "Rude, hateful or bullying" },
  { id: "sexual", label: "Sexual or violent" },
  { id: "threat", label: "A threat, or someone could get hurt" },
  { id: "spam", label: "Spam or a scam" },
  { id: "private", label: "Shares something private" },
  { id: "wrong", label: "Wrong or misleading" },
  { id: "other", label: "Something else" },
];
export const reasonLabel = (r: string): string => REASONS.find((x) => x.id === r)?.label ?? "Something else";
export const REPORTED: Record<Reported, string> = {
  person: "A person", task: "A task", comment: "A comment", file: "A file", project: "A project", doc: "A document", update: "A project update",
  update_comment: "A comment on an update", crm_record: "A record in the CRM", crm_note: "A note in the CRM", crm_comment: "A comment in the CRM", crm_file: "A file in the CRM",
  ai_answer: "An AI answer", other: "Something",
};
export const reportedLabel = (t: string): string => REPORTED[t as Reported] ?? "Something";

export type ReportTarget = {
  /** (left out, Kanbo's own list of workspaces says it) */
  workspaceName?: string;
  /** whose it is */
  userId?: string | null;
  name?: string;
  /** what it says: shown back to them (the database reads the words itself), and sent for an AI answer */
  text?: string;
} & ({ type: "ai_answer" | "other"; id?: undefined; workspaceId?: string | null }
  /** `workspaceId`: where it is, null in somebody's own space. The database looks for itself who hears of it; this is
   *  for the window, which says so. */
  | { type: Exclude<Reported, "ai_answer" | "other">; id: string; workspaceId: string | null });

export interface TeamReport {
  id: string; createdAt: string; type: Reported; subjectId: string | null; userId: string | null; name: string; title: string; link: string | null;
  excerpt: string; reason: string; note: string | null; by: string; doneAt: string | null; doneBy: string;
  /** the comment, file, task… is still where it was; null when that can't be said */
  stillThere: boolean | null;
  /** it's in a project this admin can't open (0058) */
  shut: boolean;
}

export class SafetyError extends Error {}

/* ---------- what's known ---------- */

export interface Safety { /** 0064 is in */ on: boolean; blocked: ReadonlySet<string> }
const KEY = "kanbo-blocked";        // (auth/localData drops it when somebody else signs in here)
const NOBODY: ReadonlySet<string> = new Set();
let state: Safety = { on: !supabase, blocked: NOBODY };
let owner: string | null = null;
const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
const set = (next: Safety) => {
  state = next;
  if (supabase && owner) try { localStorage.setItem(KEY, JSON.stringify({ uid: owner, on: next.on, blocked: [...next.blocked] })); } catch { /* full or shut off: it's asked again next time */ }
  listeners.forEach((fn) => fn());
};
export const safety = (): Safety => state;
export const useSafety = (): Safety => useSyncExternalStore(subscribe, safety, safety);

function kept(uid: string): Safety {
  try {
    const k = JSON.parse(localStorage.getItem(KEY) || "null") as { uid?: unknown; on?: unknown; blocked?: unknown } | null;
    if (k?.uid === uid && Array.isArray(k.blocked)) return { on: k.on === true, blocked: new Set(k.blocked.map(String)) };
  } catch { /* nothing usable */ }
  return { on: false, blocked: NOBODY };
}

const isMissing = (e: { code?: string; message?: string }): boolean =>
  ["42P01", "42883", "PGRST202", "PGRST205"].includes(e.code ?? "") || /could not find|does not exist|schema cache/i.test(e.message ?? "");

/** Read who this person has blocked (once they're signed in, and as they sign out). */
export async function loadSafety(uid: string | null): Promise<void> {
  if (!supabase) return;
  if (uid !== owner) {
    owner = null; set(uid ? kept(uid) : { on: false, blocked: NOBODY });
    owner = uid;
  }
  if (!uid) return;
  const { data, error } = await supabase.from("user_blocks").select("blocked_id").limit(1000);
  if (owner !== uid) return;
  if (error) { if (isMissing(error)) set({ on: false, blocked: NOBODY }); return; }          // (nobody answered: what was kept stands)
  set({ on: true, blocked: new Set((data ?? []).map((r) => String((r as { blocked_id: unknown }).blocked_id))) });
}

/** Asked again when it may have changed, or was never answered: the connection is back, the page is looked at again after a
 *  while, or another tab has just blocked somebody. */
const AGAIN_MS = 5 * 60_000;
export function keepSafety(uid: string | null): () => void {
  let read = Date.now();
  const again = () => { read = Date.now(); void loadSafety(uid); };
  const seen = () => { if (document.visibilityState === "visible" && Date.now() - read > AGAIN_MS) again(); };
  const other = (e: StorageEvent) => { if (e.key === KEY && e.newValue && uid && owner === uid) { state = kept(uid); listeners.forEach((fn) => fn()); } };
  again();
  if (!supabase || !uid) return () => {};
  window.addEventListener("online", again); document.addEventListener("visibilitychange", seen); window.addEventListener("storage", other);
  return () => { window.removeEventListener("online", again); document.removeEventListener("visibilitychange", seen); window.removeEventListener("storage", other); };
}

const offline = () => typeof navigator !== "undefined" && navigator.onLine === false;
const failure = (e: { code?: string; message?: string }, what: string): SafetyError => {
  const m = e.message ?? "";
  if (offline() || /failed to fetch|networkerror|load failed/i.test(m)) return new SafetyError(`You're offline. ${what} needs a connection.`);
  if (/too many reports/.test(m)) return new SafetyError("You've sent a lot of reports today. Try again tomorrow.");
  if (/not found/.test(m)) return new SafetyError("It isn't there any more, or you can't see it now.");
  return new SafetyError("That didn't work. Try again in a moment.");
};

/* ---------- blocking ---------- */

export async function block(id: string): Promise<void> {
  if (supabase) {
    if (offline()) throw failure({}, "Blocking someone");
    const { error } = await supabase.from("user_blocks").insert({ blocked_id: id });
    if (error?.code === "42501") throw new SafetyError("You don't work with them any more, so there's nothing to block.");
    if (error && error.code !== "23505") throw failure(error, "Blocking someone");           // (23505: blocked already)
  }
  set({ ...state, blocked: new Set([...state.blocked, id]) });
}
export async function unblock(id: string): Promise<void> {
  if (supabase) {
    if (offline()) throw failure({}, "Unblocking someone");
    const { error } = await supabase.from("user_blocks").delete().eq("blocked_id", id);
    if (error) throw failure(error, "Unblocking someone");
  }
  set({ ...state, blocked: new Set([...state.blocked].filter((x) => x !== id)) });
}

/* ---------- reporting ---------- */

let demo: (TeamReport & { ws: string | null; onlyKanbo: boolean })[] = [];

/** Would Kanbo's own copy of a report about this person reach them? (They look after Kanbo, and nobody else does.)
 *  Null: that can't be said just now, so the window doesn't promise it. */
export async function reaches(userId: string): Promise<boolean | null> {
  if (!supabase) return false;
  const { data, error } = await supabase.rpc("report_reaches", { p_user: userId });
  return error || typeof data !== "boolean" ? null : data;
}

/** `team`: how many of the people who run the workspace have it now. */
export async function report(t: ReportTarget, a: { reason: Reason; note: string; onlyKanbo: boolean }): Promise<{ team: number }> {
  if (!supabase) {
    demo = [{ id: `r${demo.length + 1}`, createdAt: new Date().toISOString(), type: t.type, subjectId: t.id ?? null, userId: t.userId ?? null, name: t.name ?? "", title: "", link: null,
      excerpt: t.text ?? "", reason: a.reason, note: a.note.trim() || null, by: "you", doneAt: null, doneBy: "", stillThere: null, shut: false, ws: t.workspaceId ?? null, onlyKanbo: a.onlyKanbo }, ...demo];
    return { team: t.workspaceId && !a.onlyKanbo ? 1 : 0 };
  }
  if (offline()) throw failure({}, "A report");
  const { data, error } = await supabase.rpc("report_content", {
    p_type: t.type, p_id: t.id ?? null, p_reason: a.reason, p_note: a.note.trim().slice(0, 2000) || null, p_only_kanbo: a.onlyKanbo,
    p_workspace: t.workspaceId ?? null, p_text: t.id ? null : t.text?.slice(0, 4000) ?? null,
  });
  if (error) throw failure(error, "A report");
  return { team: Number((data as { team?: unknown } | null)?.team) || 0 };
}

/** What was reported in a workspace: for its owner and admins. */
export async function teamReports(workspaceId: string): Promise<TeamReport[]> {
  if (!supabase) return demo.filter((r) => r.ws === workspaceId && !r.onlyKanbo);
  const { data, error } = await supabase.rpc("workspace_reports", { p_workspace: workspaceId });
  if (error) throw failure(error, "Opening the reports");
  const s = (v: unknown) => (typeof v === "string" ? v : "");
  return ((data ?? []) as Record<string, unknown>[]).map((r) => ({
    id: s(r.id), createdAt: s(r.created_at), type: s(r.subject_type) as Reported, subjectId: s(r.subject_id) || null, userId: s(r.subject_user) || null, name: s(r.subject_name),
    title: s(r.title), link: s(r.link).startsWith("/") ? s(r.link) : null, excerpt: s(r.excerpt), reason: s(r.reason), note: s(r.note) || null, by: s(r.reporter_name),
    doneAt: s(r.done_at) || null, doneBy: s(r.done_by), stillThere: typeof r.still_there === "boolean" ? r.still_there : null, shut: r.shut === true,
  }));
}
export async function setTeamReportDone(id: string, done: boolean): Promise<void> {
  if (!supabase) { demo = demo.map((r) => (r.id === id ? { ...r, doneAt: done ? new Date().toISOString() : null, doneBy: done ? "you" : "" } : r)); return; }
  const { error } = await supabase.rpc("workspace_report_done", { p_id: id, p_done: done });
  if (error) throw failure(error, "That");
}

/* ---------- the window ---------- */

/** `n`: each is a window of its own, empty to begin with */
export type SafetyAsk = { n: number } & ({ kind: "report"; target: ReportTarget } | { kind: "block"; id: string; name: string });
let ask: SafetyAsk | null = null, asked = 0;
const askers = new Set<() => void>();
const say = (next: SafetyAsk | null) => { ask = next; askers.forEach((fn) => fn()); };
export const askReport = (target: ReportTarget): void => say({ n: ++asked, kind: "report", target });
export const askBlock = (id: string, name: string): void => say({ n: ++asked, kind: "block", id, name });
/** Close it. With a number: only that one, not another opened in the meantime. */
export const endAsk = (n?: unknown): void => { if (typeof n !== "number" || ask?.n === n) say(null); };
export const useSafetyAsk = (): SafetyAsk | null => useSyncExternalStore((fn) => { askers.add(fn); return () => { askers.delete(fn); }; }, () => ask, () => ask);

/** For tests: as at the start. */
export function resetSafety(next: Partial<Safety> = {}): void { owner = null; demo = []; ask = null; state = { on: !supabase, blocked: NOBODY, ...next }; listeners.forEach((fn) => fn()); askers.forEach((fn) => fn()); }
