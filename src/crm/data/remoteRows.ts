/* ============================================================
   KANBO CRM — between the database's rows and the app's types.
   Columns are the fields' names in snake_case (0062); the few that
   differ are renamed here. What's inside a jsonb column is already
   in the app's own shape and passes through untouched. Every column
   the app reads is named, so nothing it doesn't expect arrives.
   ============================================================ */
import type { CrmErrorCode, CrmMailbox, Id, IsoTime } from "../../../supabase/functions/_shared/crm/types";
import { CrmError } from "./backend";

export const COLS = {
  crm_settings: "workspace_id,record_creation,create_companies,protected_list,block_list,unsubscribe_text,postal_address,currency,ai_background,ai_web,ai_web_daily,look_ups",
  crm_objects: "id,workspace_id,slug,singular,plural,icon,color,kind,enabled,position,access,page,form,name_attribute,picture_attribute",
  crm_attributes: "id,workspace_id,object_id,list_id,slug,title,description,type,config,multi,required,unique,system,archived,default_value,position",
  crm_records: "id,workspace_id,object_id,name,values,comms,logo_url,created_at,created_by,created_source,updated_at",
  crm_lists: "id,workspace_id,object_id,name,slug,icon,color,position,archived,access,created_by,created_at,form",
  crm_entries: "id,workspace_id,list_id,record_id,values,position,created_at,created_by,updated_at",
  crm_views: "id,workspace_id,object_id,list_id,name,kind,config,position,personal,created_by",
  crm_changes: "id,workspace_id,object_id,record_id,entry_id,list_id,attribute_id,kind,old_value,new_value,actor,source,at",
  crm_rules: "id,workspace_id,object_id,name,enabled,when_filter,attribute_id,must,values",
  crm_notes: "id,workspace_id,record_id,linked_ids,title,body,text,pinned,interaction_id,created_by,created_at,updated_at",
  crm_comments: "id,workspace_id,record_id,entry_id,thread_id,body,mentions,reactions,resolved_at,created_by,created_at,edited_at",
  crm_files: "id,workspace_id,record_id,name,path,mime,size,created_by,created_at,url,note_id",
  crm_calls: "id,workspace_id,title,at,duration_min,record_ids,interaction_id,transcript,summary,notes,actions,created_by,created_at",
  // (a mailbox's signatures, other addresses, error and how far back it goes are its owner's business: see withOwn)
  crm_mailboxes: "id,workspace_id,user_id,mail_account_id,calendar_id,address,share,share_with,enabled,last_sync_at,progress,senders",
  crm_email_templates: "id,workspace_id,name,subject,body,shared,created_by,updated_at,html",
  crm_note_templates: "id,workspace_id,name,title,body,created_by",
  crm_sequences: "id,workspace_id,name,access,steps,settings,published,enabled,created_by,created_at,updated_at",
  crm_enrollments: "id,workspace_id,sequence_id,record_id,email,user_id,mailbox_id,status,step,next_at,version,thread_id,created_at,ended_at,error,away_until",
  crm_outbox: "id,workspace_id,user_id,mailbox_id,kind,to_addrs,cc_addrs,bcc_addrs,subject,body,record_id,enrollment_id,thread_id,status,send_at,sent_at,error,created_at,html,attachments,from_address,signature_id",
  crm_workflows: "id,workspace_id,name,description,draft,published,version,enabled,created_by,created_at,updated_at,access,alert_on_failure",
  crm_workflow_runs: "id,workspace_id,workflow_id,version,status,trigger,steps,resume_at,started_at,finished_at,error,retry_of,waiting_for,note",
  crm_dashboards: "id,workspace_id,name,position,access,created_by",
  crm_reports: "id,workspace_id,dashboard_id,name,type,config,layout",
  crm_favorites: "id,workspace_id,user_id,kind,ref_id,folder,position",
  crm_notices: "id,workspace_id,user_id,kind,title,body,link,actor,read_at,created_at,action",
  // these are read only when a screen asks for them
  crm_chats: "id,workspace_id,title,turns,context,created_at,updated_at",
  crm_prompts: "id,workspace_id,title,text,shared,created_by,updated_at",
  crm_activity_kinds: "id,workspace_id,name,icon,color,attributes,position,archived",
  crm_call_templates: "id,workspace_id,name,prompt,position,created_by,updated_at",
  crm_imports: "id,workspace_id,kind,name,object_id,list_id,status,plan,counts,made,created_by,created_at,finished_at,undone_at",
  crm_workflow_versions: "workflow_id,version,graph,published_by,published_at,note",
} as const;
export type Table = keyof typeof COLS;

const FROM: Record<string, string> = { old_value: "old", new_value: "new", when_filter: "when", to_addrs: "to", cc_addrs: "cc", bcc_addrs: "bcc" };
const TO: Record<string, string> = Object.fromEntries(Object.entries(FROM).map(([a, b]) => [b, a]));
const camel = (k: string) => FROM[k] ?? k.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
const snake = (k: string) => TO[k] ?? k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

/** One way of writing a moment, whether a query or a realtime message brought it, and always the same length, so two of
 *  them sort as text: "2026-12-26T09:30:00.123456Z". */
export function isoTime(v: string): IsoTime {
  const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})(?:\.(\d+))?(?:Z|\+00(?::?00)?)$/.exec(v);
  return m ? `${m[1]}T${m[2]}.${(m[3] ?? "").padEnd(6, "0").slice(0, 6)}Z` : v;
}

/** A database row in the app's shape. */
export function fromRow<T>(row: object): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) out[camel(k)] = typeof v === "string" && (k === "at" || k.endsWith("_at")) ? isoTime(v) : v;
  return out as T;
}
export const fromRows = <T,>(rows: unknown): T[] => (Array.isArray(rows) ? (rows as object[]).map((r) => fromRow<T>(r)) : []);
/** Everyone's mailboxes, with the rest of each that crm_my_mailboxes() has for this person: all of their own, and the signature of one they may send from. */
export function withOwn(boxes: CrmMailbox[], own: unknown): CrmMailbox[] {
  const rest = new Map(fromRows<Partial<CrmMailbox> & { id: Id }>(own).map((m) => [m.id, m]));
  return boxes.map((m) => ({ ...m, signature: "", error: null, ...rest.get(m.id) }));
}

/** Fields nobody sets by hand: the database fills them in. */
const KEPT = new Set(["id", "workspaceId", "createdBy", "createdAt", "updatedAt", "userId"]);
/** What to write for a change to a row: only the fields given, in the table's own names. */
export function toRow(patch: object, not: string[] = []): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(patch)) if (v !== undefined && !KEPT.has(k) && !not.includes(k)) out[snake(k)] = v;
  return out;
}

/* ------------------------------ what went wrong, in words ------------------------------ */
interface PgError { code?: string; message?: string; details?: string | null; hint?: string | null }
const MISSING = new Set(["PGRST202", "PGRST205", "42P01", "42883"]);
/** the codes the database and the functions raise by name (CRM_CONFLICT: 0063) */
type Raised = CrmErrorCode | "CRM_CONFLICT";
const CODES = new Set<string>(["CRM_FORBIDDEN", "CRM_NOT_FOUND", "CRM_UNIQUE", "CRM_REQUIRED", "CRM_RULE", "CRM_INVALID", "CRM_LIMIT", "CRM_READONLY", "CRM_CONFLICT"] satisfies Raised[]);
export const isCrmCode = (c: unknown): c is Raised => typeof c === "string" && CODES.has(c);
export const offline = () => typeof navigator !== "undefined" && navigator.onLine === false;
export const cantReach = () => new CrmError("OFFLINE", offline() ? "You're offline. Check your connection and try again." : "Kanbo couldn't be reached. Check your connection and try again.");
export const NOT_READY_TEXT = "The CRM isn't switched on yet. Kanbo is still finishing its setup.";
const PLAIN: Record<Raised, string> = {
  CRM_FORBIDDEN: "You don't have access to do that. Ask a workspace admin.", CRM_NOT_FOUND: "That isn't there any more. Someone may have deleted it.",
  CRM_UNIQUE: "That value is already used by another record.", CRM_REQUIRED: "Something that has to be filled in is empty.", CRM_RULE: "One of this workspace's rules stops that.",
  CRM_INVALID: "One of the values doesn't fit.", CRM_LIMIT: "That's more than the CRM can hold there.", CRM_READONLY: "Kanbo works that out itself, so it can't be changed by hand.",
  CRM_CONFLICT: "Somebody else has changed this since you opened it.",
};

/** The database's answer as an error a person can read. It names the field itself ("CRM_REQUIRED Name is required."). */
export function toError(e: unknown, status?: number): CrmError {
  if (e instanceof CrmError) return e;
  const x = (e ?? {}) as PgError, message = String(x.message ?? "");
  const m = /^\s*(CRM_[A-Z_]+)\b[:\s]*([\s\S]*)$/.exec(message);
  if (m && isCrmCode(m[1])) {
    let detail: { attributeId?: Id; recordId?: Id; row?: number } | undefined;
    try { const d = JSON.parse(x.details || "null") as unknown; if (d && typeof d === "object" && Object.keys(d).length) detail = d as typeof detail; } catch { /* no detail */ }
    const text = m[2]!.trim();
    // (an attribute's id or slug on its own isn't a sentence)
    return new CrmError(m[1], /\s/.test(text) ? text : PLAIN[m[1]], detail);
  }
  if (x.code === "KB068") return new CrmError("CRM_LIMIT", message);      // (0068: a new account's limit, in the database's own words)
  if (x.code && MISSING.has(x.code)) return new CrmError("NOT_READY", NOT_READY_TEXT);
  if (status === 404 && !x.code) return new CrmError("NOT_READY", NOT_READY_TEXT);
  if (offline() || (!x.code && /fetch|network|load failed|connection/i.test(message))) return cantReach();
  if (x.code === "PGRST301" || x.code === "PGRST303" || status === 401 || /jwt expired/i.test(message)) return new CrmError("CRM_FORBIDDEN", "You've been signed out. Reload the page and sign in again.");
  if (x.code === "42501") return new CrmError("CRM_FORBIDDEN", PLAIN.CRM_FORBIDDEN);
  if (x.code === "PGRST116" || x.code === "23503") return new CrmError("CRM_NOT_FOUND", PLAIN.CRM_NOT_FOUND);
  if (x.code === "23505") return new CrmError("CRM_UNIQUE", "That's already there.");
  if (x.code === "23514" || x.code === "22001" || x.code === "23502") return new CrmError("CRM_INVALID", "Something there is empty, too long, or doesn't fit. Check it and try again.");
  if (x.code === "57014" || status === 504) return new CrmError("UNKNOWN", "That took too long. Try again in a moment.");
  return new CrmError("UNKNOWN", "Something went wrong on Kanbo's side. Try again in a moment.");
}
/** The answer never came: asking again is worth it, and safe where asking twice changes nothing. */
export const isLost = (e: unknown): boolean => e instanceof CrmError && e.code === "OFFLINE" && !offline();
