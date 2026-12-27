/* ============================================================
   KANBO CRM — the calls of wave3.ts on the real thing: crm_* functions
   of 0062, rows under row-level security for what's personal or a
   template, and the `crm` edge function.
   ============================================================ */
import type { SupabaseClient } from "@supabase/supabase-js";
import type {
  ActivityCount, ActivityHit, ActivityKind, CallTemplate, CrmChat, CrmComment, CrmFile, CrmImport, CrmNotice, CrmPrompt, DuplicatePair, Id, Interaction, MailFile, OptOut, OwnedCount, ResearchReply, TaskProject, Workflow, WorkflowRun, WorkflowVersion,
} from "../../../supabase/functions/_shared/crm/types";
import { CrmError, newUuid, type LiveEvent, type UpsertResult } from "./backend";
import { COLS, fromRow, fromRows, toError, type Table } from "./remoteRows";
import type { Wave3 } from "./wave3";

type Reply = { data: unknown; error: unknown; status?: number };
type Side = Extract<LiveEvent, { type: "record_side" }>["what"];
/** the helpers of supabaseBackend.ts, which own the connection and the errors */
export interface RemoteParts {
  db: SupabaseClient;
  here(): Id;
  me(): Id;
  ask<T>(q: PromiseLike<Reply>): Promise<T>;
  read<T>(q: () => PromiseLike<Reply>): Promise<T>;
  rpc<T>(name: string, args: Record<string, unknown>): Promise<T>;
  call<T>(action: string, args?: object): Promise<T>;
  put<T>(t: Table, x: Partial<T> & { id?: Id }, what: string, fresh?: Record<string, unknown>, not?: string[]): Promise<T>;
  drop(t: Table, id: Id, what: string): Promise<void>;
  /** as the page closes, a delete that outlives it; undefined while there's time to ask the ordinary way */
  lasting(path: string): Promise<Reply> | undefined;
  side(recordIds: (Id | null | undefined)[], what: Side): void;
  automation(): void;
}
/** as many ids as an address holds */
const chunk = (ids: Id[], n = 100): Id[][] => { const out: Id[][] = []; for (let i = 0; i < ids.length; i += n) out.push(ids.slice(i, i + n)); return out; };
const MAIL_MAX = 20 * 1024 * 1024;
const named = (t: string | undefined, isNew: boolean, what: string) => { if ((isNew || t !== undefined) && !(t ?? "").trim()) throw new CrmError("CRM_REQUIRED", `Give the ${what} a name.`); };

export function remoteWave3({ db, here, me, ask, read, rpc, call, put, drop, lasting, side, automation }: RemoteParts): Wave3 {
  const get = async <T,>(t: Table, order: string, up = true, narrow: (q: ReturnType<typeof base>) => ReturnType<typeof base> = (q) => q): Promise<T[]> => fromRows<T>(await read(() => narrow(base(t)).order(order, { ascending: up }).limit(1000)));
  const base = (t: Table) => db.from(t).select(COLS[t] as string).eq("workspace_id", here());
  const ws = () => ({ p_ws: here() });

  return {
    /* ---------- notices ---------- */
    async markNoticesUnread(ids) { for (const part of chunk(ids)) await ask(db.from("crm_notices").update({ read_at: null }).eq("user_id", me()).in("id", part)); },
    async deleteNotices(ids) {
      const q = () => db.from("crm_notices").delete().eq("workspace_id", here()).eq("user_id", me());
      if (ids === "read") await ask(q().not("read_at", "is", null));
      else await Promise.all(chunk(ids).map((part) => ask(lasting(`crm_notices?workspace_id=eq.${here()}&user_id=eq.${me()}&id=in.(${part.join(",")})&select=id`) ?? q().in("id", part))));
    },
    async answerNotice(n, answer) {
      if (n.action?.kind === "approval") { await call("answerRun", { runId: n.action.runId, blockId: n.action.blockId, choice: answer }); const readAt = n.readAt ?? new Date().toISOString();
        if (!n.readAt) await ask(db.from("crm_notices").update({ read_at: readAt }).eq("user_id", me()).eq("id", n.id)).catch(() => {}); // the answer is in, whether or not this is
        automation(); return { ...n, action: { ...n.action, state: "answered", by: me(), choice: answer }, readAt }; }
      const out = fromRow<CrmNotice>(await rpc<object>("crm_answer_access", { p_notice: n.id, p_allow: answer === "allow" })); side([], "interactions"); return out;
    },
    async forgottenAmong(emails) { return emails.length ? rpc<string[]>("crm_forgotten_among", { ...ws(), p_emails: emails }) : []; },

    /* ---------- activity ---------- */
    async interaction(id) { return fromRow<Interaction>(await read<object>(() => db.rpc("crm_interaction", { ...ws(), p_id: id }))); },
    async updateActivity(id, patch) { const i = fromRow<Interaction>(await rpc<object>("crm_save_activity", { ...ws(), p_id: id, p_patch: patch })); side(i.recordIds, "interactions"); return i; },
    async deleteActivity(id) { await rpc("crm_delete_activity", { ...ws(), p_id: id }); side([], "interactions"); },
    async linkInteraction(id, { add = [], remove = [] }) { const i = fromRow<Interaction>(await rpc<object>("crm_link_interaction", { ...ws(), p_id: id, p_add: add, p_remove: remove })); side([...i.recordIds, ...remove], "interactions"); return i; },
    async searchActivity(q, o = {}) { return fromRows<ActivityHit>(await read(() => db.rpc("crm_search_activity", { ...ws(), p_q: q, p_what: o.what?.length ? o.what : null, p_record: o.recordId ?? null, p_limit: o.limit ?? 20 }))); },
    async activityCounts({ by, from, to, zone, users = null }) { return fromRows<ActivityCount>(await read(() => db.rpc("crm_activity_counts", { ...ws(), p_by: by, p_since: from, p_until: to, p_zone: zone, p_users: users }))); },
    async activityRecords({ from, to, zone, users = null, kinds = null, directions = null }) { return await read<Id[]>(() => db.rpc("crm_activity_records", { ...ws(), p_since: from, p_until: to, p_zone: zone, p_users: users, p_kinds: kinds, p_directions: directions })) ?? []; },
    async commentCounts(of) { return await read<Record<Id, number>>(() => db.rpc("crm_comment_counts", { ...ws(), p_object: "objectId" in of ? of.objectId : null, p_list: "listId" in of ? of.listId : null })) ?? {}; },
    async entryComments(entryId) { return get<CrmComment>("crm_comments", "created_at", true, (q) => q.eq("entry_id", entryId)); },
    activityKinds: () => get<ActivityKind>("crm_activity_kinds", "position"),
    async saveActivityKind(k) { named(k.name, !k.id, "kind of activity"); return fromRow<ActivityKind>(await rpc<object>("crm_save_activity_kind", { ...ws(), p_kind: k })); },
    async deleteActivityKind(id) { await rpc("crm_delete_activity_kind", { ...ws(), p_id: id }); },
    async taskProjects() { return await read<TaskProject[]>(() => db.rpc("crm_projects", ws())) ?? []; },

    /* ---------- files ---------- */
    async renameFile(id, name) { named(name, true, "file"); const f = await put<CrmFile>("crm_files", { id, name: name.trim().slice(0, 300) }, "file"); side([f.recordId], "files"); return f; },
    async addFileLink(recordId, { name, url }) {
      const at = url.trim();
      if (!/^https:\/\/[^\s<>"]+$/i.test(at)) throw new CrmError("CRM_INVALID", "Paste a full web address, starting with https://");
      const f = await put<CrmFile>("crm_files", { recordId, name: (name.trim() || new URL(at).hostname).slice(0, 300), path: "", mime: "text/uri-list", size: 0, url: at }, "file");
      side([recordId], "files");
      return f;
    },

    /* ---------- email ---------- */
    async uploadAttachment(file) {
      if (file.size > MAIL_MAX) throw new CrmError("CRM_LIMIT", `${file.name} is over 20 MB, the most an email can carry.`);
      const id = newUuid(), safe = file.name.normalize("NFKD").replace(/[^A-Za-z0-9._-]+/g, "_").slice(-120) || "file";
      const path = `${here()}/${me()}/${id}-${safe}`, mime = file.type || "application/octet-stream";
      const { error } = await db.storage.from("crm-mail").upload(path, file, { contentType: mime }).catch((e: unknown) => ({ error: e }));
      if (error) throw toError({ message: (error as { message?: string }).message });
      return { id, name: file.name.slice(0, 300), mime, size: file.size, path } satisfies MailFile;
    },
    async attachmentUrl(q) {
      const f = await call<{ name: string; mime: string; data: string }>("attachment", q);
      const bytes = Uint8Array.from(atob(f.data), (c) => c.charCodeAt(0));
      // never as a page of our own: anything that could run is a download
      return URL.createObjectURL(new Blob([bytes], { type: /^(image\/(png|jpe?g|gif|webp)|application\/pdf|text\/plain)$/i.test(f.mime) ? f.mime : "application/octet-stream" }));
    },
    sendAsAddresses: (mailboxId) => call("sendAsAddresses", { mailboxId }),
    async olderEmail(mailboxId, to) { await call("olderEmail", { mailboxId, to }); automation(); },
    async optOuts(q = {}) { return fromRows<OptOut>(await read(() => db.rpc("crm_opt_outs", { ...ws(), p_q: q.q ?? null, p_before: q.before ?? null, p_limit: q.limit ?? 100 }))); },
    async addOptOuts(emails) { return { added: await rpc<number>("crm_add_opt_outs", { ...ws(), p_emails: emails }) }; },
    async removeOptOut(email) { await rpc("crm_remove_opt_out", { ...ws(), p_email: email }); },

    /* ---------- Ask ---------- */
    async chats() { return fromRows<Pick<CrmChat, "id" | "title" | "updatedAt">>(await read(() => db.from("crm_chats").select("id,title,updated_at").eq("workspace_id", here()).order("updated_at", { ascending: false }).limit(100))); },
    async chat(id) { const [c] = await get<CrmChat>("crm_chats", "id", true, (q) => q.eq("id", id)); if (!c) throw new CrmError("CRM_NOT_FOUND", "That chat isn't there any more."); return c; },
    async saveChat(c) {
      const title = c.title?.trim() || c.turns?.find((t) => t.role === "user")?.text.replace(/\s+/g, " ").trim().slice(0, 80);
      return put<CrmChat>("crm_chats", { ...c, ...(title ? { title } : {}), ...(c.turns ? { turns: c.turns.slice(-200) } : {}) }, "chat");
    },
    deleteChat: (id) => drop("crm_chats", id, "chat"),
    prompts: () => get<CrmPrompt>("crm_prompts", "title"),
    async savePrompt(p) { named(p.title, !p.id, "prompt"); return put<CrmPrompt>("crm_prompts", p, "prompt"); },
    deletePrompt: (id) => drop("crm_prompts", id, "prompt"),
    async aiProfile() { const rows = await read<{ text: string }[]>(() => db.from("crm_ai_profiles").select("text").eq("workspace_id", here()).eq("user_id", me())); return rows[0]?.text ?? ""; },
    async saveAiProfile(text) { if (text.length > 2000) throw new CrmError("CRM_LIMIT", "Keep it to 2,000 characters."); await ask(db.from("crm_ai_profiles").upsert({ workspace_id: here(), user_id: me(), text: text.trim() }, { onConflict: "workspace_id,user_id" })); },

    /* ---------- workflows ---------- */
    draftWorkflow: (q) => call("draftWorkflow", q),
    async workflowVersions(id) { return get<WorkflowVersion>("crm_workflow_versions", "version", false, (q) => q.eq("workflow_id", id)); },
    async restoreVersion(id, version) { return fromRow<Workflow>(await rpc<object>("crm_restore_version", { p_id: id, p_version: version })); },
    async retryRun(id) { const r = await call<WorkflowRun>("retryRun", { id }); automation(); return r; },
    async answerRun(runId, blockId, choice) { await call("answerRun", { runId, blockId, choice }); automation(); },

    /* ---------- calls ---------- */
    callTemplates: () => get<CallTemplate>("crm_call_templates", "position"),
    async saveCallTemplate(t) { named(t.name, !t.id, "template"); return put<CallTemplate>("crm_call_templates", t, "template"); },
    deleteCallTemplate: (id) => drop("crm_call_templates", id, "template"),
    followUp: (callId) => call("followUp", { callId }),

    /* ---------- imports ---------- */
    imports: () => get<CrmImport>("crm_imports", "created_at", false),
    async saveImport(i) { return fromRow<CrmImport>(await rpc<object>("crm_save_import", { ...ws(), p_import: i })); },
    async deleteImport(id) { await rpc("crm_delete_import", { ...ws(), p_id: id }); },
    async undoImport(id) {
      const all = { removed: 0, kept: 0 };
      // a call ends after two seconds, and may have found only things that stay: on until there's nothing left to look at, or a call gets no further
      for (let left = Infinity; left > 0;) { const r = await rpc<{ removed: number; kept: number; left: number }>("crm_undo_import", { ...ws(), p_id: id }); all.removed += r.removed; all.kept = r.kept; left = r.removed || r.left < left ? r.left : 0; }
      return all;
    },
    async wouldUndo(id) {
      const r = await read<{ removed: number; kept: number; linked?: { object_id: Id; count: number }[]; entries?: number; activity?: number }>(() => db.rpc("crm_undo_import", { ...ws(), p_id: id, p_look: true }));
      return { removed: r.removed, kept: r.kept, linked: (r.linked ?? []).map((l) => ({ objectId: l.object_id, count: l.count })), entries: r.entries ?? 0, activity: r.activity ?? 0 };
    },
    async importNotes(importId, rows) { return rpc<UpsertResult[]>("crm_import_activity", { ...ws(), p_import: importId, p_kind: "notes", p_rows: rows }); },
    async importTasks(importId, rows) { return rpc<UpsertResult[]>("crm_import_activity", { ...ws(), p_import: importId, p_kind: "tasks", p_rows: rows }); },

    /* ---------- duplicates ---------- */
    async duplicates(q) { return fromRows<DuplicatePair>(await read(() => db.rpc("crm_find_duplicates", { ...ws(), p_object: q.objectId, p_record: q.recordId ?? null, p_limit: q.limit ?? 100 }))); },
    async notDuplicates(a, b) { await rpc("crm_not_duplicates", { ...ws(), p_a: a, p_b: b }); },
    async mergedInto(ids) { return ids.length ? await read<Record<Id, Id>>(() => db.rpc("crm_merged_into", { ...ws(), p_ids: ids })) ?? {} : {}; },

    /* ---------- admins ---------- */
    async ownedBy(userId) { return fromRows<OwnedCount>(await read(() => db.rpc("crm_owned_by", { ...ws(), p_user: userId }))); },
    async handOver(from, to, what) { return rpc<{ moved: number; left: number }>("crm_hand_over", { ...ws(), p_from: from, p_to: to, p_what: what }); },
    async forgetPerson(recordId, typed) { return call("forgetPerson", { recordId, typed }); },

    /* ---------- web research ---------- */
    research: (q) => call<ResearchReply>("research", q),
  };
}
