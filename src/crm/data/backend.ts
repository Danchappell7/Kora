/* ============================================================
   KANBO CRM — what every screen may ask of the data (contract).
   Two implementations: supabaseBackend (the real one: RLS reads and the
   crm_* RPCs of 0062, plus the `crm` edge function) and demoBackend
   (in memory, with sample data; tests and demo mode use it).
   Both throw CrmError with a code; screens show error.message as is,
   so messages are plain sentences for people.
   ============================================================ */
import type {
  Access, Attribute, Change, CrmCall, CrmComment, CrmEntry, CrmErrorCode, CrmFile, CrmList, CrmMailbox, CrmNote, CrmNotice, CrmObject,
  CrmRecord, CrmSettings, CrmTask, CrmView, Dashboard, EmailTemplate, Enrollment, Favorite, Id, Interaction, IsoDate, IsoTime, Level, Member, NoteTemplate,
  MailFile, OutboxItem, Report, Rule, Sequence, ShareLevel, Source, TaskRecurrence, Value, Values, Workflow, WorkflowRun,
} from "../../../supabase/functions/_shared/crm/types";
import type { Campaigns } from "./campaigns";
import type { AskOptions, CallMore, Everything, LogMore, TaskMore, Wave3 } from "./wave3";
import { loadAppearance } from "../../lib/appearance";
import { isNative } from "../../lib/native";

export class CrmError extends Error {
  /** CRM_CONFLICT (Campaigns): somebody else changed it since the copy this was made on, and nothing was saved */
  constructor(public code: CrmErrorCode | "CRM_CONFLICT" | "NOT_READY" | "OFFLINE" | "UNKNOWN", message: string, public detail?: { attributeId?: Id; recordId?: Id; row?: number }) {
    super(message); this.name = "CrmError";
  }
}

/** Refused because the team's CRM has closed since it was opened here (0069), and not for anything about this person. */
export class CrmShut extends CrmError {
  constructor(team: string) { super("CRM_FORBIDDEN", `${team} doesn’t have the CRM any more.`); }
}

/** Nothing was saved: the note has changed since the copy these words were written on (saveNote's `basedOn`). `note` is how it is now. */
export class NoteChanged extends CrmError {
  constructor(public note: CrmNote) { super("UNKNOWN", "Someone else changed this note too. Try again."); }
}
/** Nothing was saved: the workflow has changed since the copy this was made on (saveWorkflow's `basedOn`). `workflow` is how it is now. */
export class WorkflowChanged extends CrmError {
  constructor(public workflow: Workflow) { super("UNKNOWN", `Someone else changed ${workflow.name}. Try again.`); }
}
/** `basedOn`: the updatedAt of the copy the words were written on. It's saved only if that's still the one kept, checked as it's written.
 *  `newId`: the id for a new one, so a save whose answer got lost can go again without making two (NoteChanged gives back the one it made). */
export type NoteToSave = Partial<CrmNote> & { id?: Id; basedOn?: IsoTime; newId?: Id };

/** A new id, on a page without https too (randomUUID isn't there, getRandomValues is). */
export function newUuid(): Id {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const b = new Uint8Array(16);
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") crypto.getRandomValues(b); else for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
  b[6] = (b[6]! & 0x0f) | 0x40; b[8] = (b[8]! & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export interface Boot {
  workspaceId: Id; me: Member; members: Member[];
  settings: CrmSettings;
  objects: CrmObject[]; attributes: Attribute[]; lists: CrmList[]; views: CrmView[];
  rules: Rule[]; favorites: Favorite[];
  dashboards: Dashboard[]; sequences: Sequence[]; workflows: Workflow[];
  mailboxes: CrmMailbox[];                       // everyone's, without anything secret
  unread: number;                                // notifications
  /** false until the `crm` edge function is deployed: email, AI, sequences and workflow runs say so */
  functions: boolean;
  /** can AI be used: the function is there, and has a key for it (aiOff says why not) */
  ai: boolean;
  /** in the phone app, where `ai` also needs this person's yes: would it work with one? (engine.ts) */
  aiThere?: boolean;
  /** Campaigns is switched on here. Missing: it's off, or that couldn't be read. */
  campaigns?: boolean;
}
/** Why AI can't be used here yet, so a screen can say so before anybody types a question. Null when it can. */
export const aiOff = (crm: Pick<Boot, "functions" | "ai" | "aiThere">): string | null =>
  !crm.functions ? "Email, AI and automations switch on once setup is finished." : crm.ai ? null : isNative() && crm.aiThere !== false && loadAppearance().ai === false ? "Kanbo’s AI is off in this app. You can switch it on in Kanbo: Settings › Appearance." : "AI isn't set up for this workspace yet. Kanbo needs an Anthropic key first.";

/** Is AI shown at all? The website says how to switch it on; the phone app leaves it out where it can't work yet: the stores take no
 *  buttons that lead nowhere. Where it only needs this person's yes it's there, and says how to switch it on (aiOff). */
export const aiShown = (crm: { ai?: boolean; aiThere?: boolean }): boolean => !isNative() || crm.ai !== false || !!crm.aiThere;

/** `create` with an id: a new one, to be made under that id (so sending it twice can't make two).
 *  `from`: what a cell that holds several (several.ts) said when the change to it was made. What was added and taken away then
 *  goes on top of what's there by now, instead of replacing it. The store fills it in; a database without it takes `values` as they are. */
export type RecordPatch = { id?: Id; create?: boolean; values: Values; from?: Values; logoUrl?: string | null };
export type EntryPatch = { id?: Id; create?: boolean; recordId?: Id; values?: Values; from?: Values; position?: number };
export interface UpsertResult { row: number; id: Id | null; outcome: "created" | "updated" | "skipped" | "failed"; error?: string; /** the column at fault, when one was */ attributeId?: Id | null }
/** A run over many records that stopped before the last: how many are left, and why (today's AI allowance is used, it ran out of time, or the AI was busy). */
export interface Unfinished { left?: number; why?: "allowance" | "time" | "busy" }
export type New<T> = Omit<T, "id" | "workspaceId" | "createdAt" | "updatedAt" | "createdBy"> & { id?: Id };

/** Records given from the phone's own copy (copy.ts), and those that were asked for with them and aren't in it. Whether these are still there, only Kanbo knows. */
export const notInCopy = new WeakMap<CrmRecord[], Id[]>();

export type LiveEvent =
  | { type: "records"; objectId: Id; upserted: CrmRecord[]; deleted: Id[] }
  | { type: "entries"; listId: Id; upserted: CrmEntry[]; deleted: Id[] }
  | { type: "schema" }                                   // objects, attributes, lists, views, rules: read boot() again
  | { type: "workflow"; workflow: Workflow }             // one somebody saved, as it is now (its editor saves every second or so: not worth reading boot() again)
  | { type: "record_side"; recordIds: Id[]; what: "notes" | "comments" | "tasks" | "files" | "interactions" | "calls" }
  | { type: "notice"; notice: CrmNotice }
  | { type: "unread"; unread: number }                   // read, put back or removed, here or in another tab: how many are unread now
  | { type: "automation" }
  | { type: "doubt"; refused?: CrmError };               // nobody asked, but Kanbo said no, or found nothing where something was: has the team's CRM closed (closing.ts)?

export interface ThreadMessage { id: string; from: { name: string; email: string }; to: { name: string; email: string }[]; cc: { name: string; email: string }[]; at: string; subject: string; html: string | null; text: string; attachments: { id: string; name: string; mime: string; size: number }[] }
export interface OutgoingEmail { mailboxId: Id; to: string[]; cc?: string[]; bcc?: string[]; subject: string; body: string; threadId?: string | null; recordId?: Id | null; sendAt?: string | null; /** the same with formatting (cleaned again by the server) */ html?: string | null; attachments?: MailFile[]; /** one of the mailbox's send-as addresses */ fromAddress?: string | null; /** which of the mailbox's signatures goes with it ("" for none; missing: its usual one) */ signatureId?: string | null; /** time to take it back in, counted by the server's clock (instead of sendAt; at most a minute) */ holdMs?: number }

export interface CrmBackend extends Wave3, Campaigns {
  readonly kind: "demo" | "supabase";
  /** Loads the workspace's CRM; the first open sets it up (crm_start). Throws NOT_READY while 0062 isn't there, FORBIDDEN for guests. */
  boot(workspaceId: Id): Promise<Boot>;
  subscribe(workspaceId: Id, cb: (e: LiveEvent) => void): () => void;

  // ---- records and entries ----
  /** every record of an object, in pages; `onPage` gets each page as it arrives */
  records(objectId: Id, onPage?: (rows: CrmRecord[]) => void): Promise<CrmRecord[]>;
  recordsById(ids: Id[]): Promise<CrmRecord[]>;
  entries(listId: Id, onPage?: (rows: CrmEntry[]) => void): Promise<CrmEntry[]>;
  entriesOfRecord(recordId: Id): Promise<CrmEntry[]>;
  /** all or nothing; `values` are patches (absent keys stay; null clears). Also returns records changed on the far side of a relationship. */
  saveRecords(objectId: Id, rows: RecordPatch[], source?: Source): Promise<{ saved: CrmRecord[]; related: CrmRecord[] }>;
  /** row by row: match on a unique attribute (or on "$record_id"; null always creates) */
  upsertRecords(objectId: Id, match: Id | "$record_id" | null, mode: "create" | "update" | "both", rows: { values: Values; matchValue?: string }[], source?: Source, /** marks what it makes, for undoing later */ importId?: Id): Promise<UpsertResult[]>;
  deleteRecords(ids: Id[]): Promise<void>;
  mergeRecords(keepId: Id, dropId: Id, values: Values): Promise<CrmRecord>;
  saveEntries(listId: Id, rows: EntryPatch[], source?: Source): Promise<CrmEntry[]>;
  deleteEntries(ids: Id[]): Promise<void>;
  /** the page is closing: send this delete so that it gets there anyway (no answer comes back; deleting again is harmless) */
  deleteOnLeave?(kind: "record" | "entry", listId: Id | null, ids: Id[]): void;
  /** the page is closing with this save unanswered: send it so that it gets there anyway (arriving twice is harmless: a value that's there already isn't a change) */
  saveOnLeave?(kind: "record" | "entry", objectOrListId: Id, rows: RecordPatch[] | EntryPatch[], source?: Source): void;
  /** the server's search over names, emails, domains and phones, best match first. `near`: the names that doesn't find, a slip or two from what was typed, closest first (near.ts) */
  search(q: string, opts?: { objectIds?: Id[]; limit?: number; near?: boolean }): Promise<CrmRecord[]>;

  // ---- the model ----
  saveObject(o: Partial<CrmObject> & { id?: Id }): Promise<CrmObject>;
  deleteObject(id: Id): Promise<void>;
  /** `inverse` creates the two-way partner on the other object along with it */
  saveAttribute(a: Partial<Attribute> & { id?: Id }, inverse?: { objectId: Id; title: string; multi: boolean }): Promise<Attribute[]>;
  deleteAttribute(id: Id): Promise<void>;
  reorderAttributes(ids: Id[]): Promise<void>;
  saveList(l: Partial<CrmList> & { id?: Id }, attributes?: Partial<Attribute>[]): Promise<CrmList>;
  duplicateList(id: Id, name: string): Promise<CrmList>;
  deleteList(id: Id): Promise<void>;
  saveView(v: Partial<CrmView> & { id?: Id }): Promise<CrmView>;
  deleteView(id: Id): Promise<void>;
  saveRule(r: Partial<Rule> & { id?: Id }): Promise<Rule>;
  deleteRule(id: Id): Promise<void>;
  saveSettings(s: Partial<CrmSettings>): Promise<CrmSettings>;

  // ---- around a record ----
  /** every one of a kind that this person may see, however many there are (the readers below stop at the newest few hundred or thousand).
   *  `told` hears how many more have come, page by page, and stops it by throwing */
  everything<K extends keyof Everything>(what: K, told?: (more: number) => void): Promise<Everything[K][]>;
  changes(q: { recordId?: Id; listId?: Id; objectId?: Id; attributeId?: Id; since?: string; before?: number; limit?: number }): Promise<Change[]>;
  interactions(q: { recordIds?: Id[]; kinds?: Interaction["kind"][]; before?: string; limit?: number }): Promise<Interaction[]>;
  logActivity(a: { kind: "call" | "meeting" | "other"; at: string; title: string; body: string; outcome: string | null; recordIds: Id[] } & LogMore): Promise<Interaction>;
  /** The latest changed first. A record's: pinned ones first, and every one of them unless there's a `limit`; else 200, unless it says.
   *  `ids`: just these, however old (one that isn't there, or that this person may not see, is left out). `q`: every word of it in the
   *  title or the text. `interactionId`: about this meeting or call. `before`: only what was last changed before then, to read on from. */
  notes(q: { recordId?: Id; interactionId?: Id; ids?: Id[]; userId?: Id; pinned?: true; q?: string; before?: IsoTime; limit?: number }): Promise<CrmNote[]>;
  saveNote(n: NoteToSave): Promise<CrmNote>;
  deleteNote(id: Id): Promise<void>;
  comments(recordId: Id): Promise<CrmComment[]>;
  saveComment(c: Partial<CrmComment> & { id?: Id }): Promise<CrmComment>;
  deleteComment(id: Id): Promise<void>;
  tasks(q: { recordId?: Id; mine?: boolean; includeDone?: boolean } & TaskMore): Promise<CrmTask[]>;
  saveTask(t: { id?: Id; title?: string; done?: boolean; dueDate?: IsoDate | null; assigneeId?: Id | null; recordIds?: Id[]; recurrence?: TaskRecurrence }): Promise<CrmTask>;
  deleteTask(id: Id): Promise<void>;
  files(recordId: Id): Promise<CrmFile[]>;
  uploadFile(recordId: Id, file: File, /** a picture inside this note */ noteId?: Id): Promise<CrmFile>;
  fileUrl(f: CrmFile): Promise<string>;
  deleteFile(id: Id): Promise<void>;
  /** the latest first; `ids`, a record's own and `limit` as for notes */
  calls(q: { recordId?: Id; ids?: Id[]; limit?: number } & CallMore): Promise<CrmCall[]>;
  saveCall(c: Partial<CrmCall> & { id?: Id }): Promise<CrmCall>;
  deleteCall(id: Id): Promise<void>;

  // ---- personal ----
  saveFavorite(f: Partial<Favorite> & { id?: Id }): Promise<Favorite>;
  deleteFavorite(id: Id): Promise<void>;
  notices(q?: { limit?: number }): Promise<CrmNotice[]>;
  markNoticesRead(ids: Id[] | "all"): Promise<void>;

  // ---- reports ----
  saveDashboard(d: Partial<Dashboard> & { id?: Id }): Promise<Dashboard>;
  deleteDashboard(id: Id): Promise<void>;
  reports(dashboardId: Id): Promise<Report[]>;
  saveReport(r: Partial<Report> & { id?: Id }): Promise<Report>;
  deleteReport(id: Id): Promise<void>;

  // ---- templates ----
  emailTemplates(): Promise<EmailTemplate[]>;
  saveEmailTemplate(t: Partial<EmailTemplate> & { id?: Id }): Promise<EmailTemplate>;
  deleteEmailTemplate(id: Id): Promise<void>;
  noteTemplates(): Promise<NoteTemplate[]>;
  saveNoteTemplate(t: Partial<NoteTemplate> & { id?: Id }): Promise<NoteTemplate>;
  deleteNoteTemplate(id: Id): Promise<void>;

  // ---- email (the `crm` function) ----
  /** this person's mailboxes connected to Kanbo Mail that the CRM could use */
  mailAccounts(): Promise<{ id: Id; address: string; provider: string }[]>;
  saveMailbox(m: { mailAccountId: Id } & Partial<Pick<CrmMailbox, "id" | "share" | "shareWith" | "signature" | "enabled" | "signatures" | "defaultSignature" | "blockList" | "senders">> & { /** also takes out what's already filed from the addresses in blockList */ removeFiled?: boolean }): Promise<CrmMailbox>;
  removeMailbox(id: Id, deleteHistory: boolean): Promise<void>;
  syncMailbox(id: Id): Promise<CrmMailbox>;
  /** a conversation, read live from the mailbox; FORBIDDEN when its owner shares less */
  thread(interactionId: Id): Promise<ThreadMessage[]>;
  shareInteraction(id: Id, share: ShareLevel, /** teammates who get this one in full */ shareWith?: Id[]): Promise<void>;
  requestAccess(interactionId: Id): Promise<void>;
  sendEmail(m: OutgoingEmail): Promise<OutboxItem>;
  /** one email per person, with {{tokens}} filled for each; at most 50 */
  sendMass(m: Omit<OutgoingEmail, "to" | "cc" | "bcc" | "threadId">, recordIds: Id[]): Promise<OutboxItem[]>;
  outbox(q?: { mine?: boolean; recordId?: Id; /** just these */ ids?: Id[]; limit?: number }): Promise<OutboxItem[]>;
  /** one waiting to go, or one that failed (which takes it off the list) */
  cancelEmail(id: Id): Promise<void>;
  retryEmail(id: Id): Promise<void>;

  // ---- sequences ----
  saveSequence(s: Partial<Sequence> & { id?: Id }): Promise<Sequence>;
  publishSequence(id: Id): Promise<Sequence>;
  deleteSequence(id: Id): Promise<void>;
  enrollments(q: { sequenceId?: Id; recordId?: Id }): Promise<Enrollment[]>;
  enroll(sequenceId: Id, recordIds: Id[], mailboxId: Id): Promise<{ enrolled: Enrollment[]; skipped: { recordId: Id; reason: string }[] }>;
  updateEnrollment(id: Id, to: "active" | "paused" | "exited"): Promise<Enrollment>;

  // ---- workflows ----
  /** `basedOn`: the updatedAt of the copy it was made on. It's saved only if that's still the one kept, or else throws WorkflowChanged. */
  saveWorkflow(w: Partial<Workflow> & { id?: Id; basedOn?: IsoTime }): Promise<Workflow>;
  publishWorkflow(id: Id): Promise<Workflow>;
  deleteWorkflow(id: Id): Promise<void>;
  runs(workflowId: Id, limit?: number): Promise<WorkflowRun[]>;
  /** may this person see everyone's runs? A run holds what it read, from any object or list, so it takes seeing all of those. If not, `runs` gives only those of workflows they published */
  seesRuns(): Promise<boolean>;
  runWorkflow(id: Id, on: { recordIds?: Id[]; entryIds?: Id[]; /** what the person answered, by RunField id */ answers?: Record<string, Value> }): Promise<{ started: number }>;
  cancelRun(id: Id): Promise<void>;
  /** how many of a workflow's runs are queued, running or waiting, those the person may not read included */
  runsGoing(workflowId: Id): Promise<number>;
  /** stops every one of them at once, and says how many */
  cancelRuns(workflowId: Id): Promise<number>;
  /** the address a webhook trigger listens on (its secret is part of it) */
  webhookUrl(workflowId: Id, rotate?: boolean): Promise<string>;

  // ---- AI and enrichment ----
  summarizeRecord(recordId: Id, refresh?: boolean): Promise<{ text: string; at: string }>;
  /** fills an AI attribute on these records */
  fillAttribute(attributeId: Id, targets: { recordId: Id; entryId?: Id }[]): Promise<{ done: number; failed: number } & Unfinished>;
  enrich(recordIds: Id[]): Promise<{ done: number; skipped: number } & Unfinished>;
  draftEmail(q: { recordId?: Id; instruction: string; subject?: string; body?: string }): Promise<{ subject: string; body: string }>;
  summarizeCall(callId: Id, templateId?: Id): Promise<CrmCall>;
  ask(messages: { role: "user" | "assistant"; text: string }[], opts?: AskOptions): Promise<AskReply>;
}

/** Ask's answer. It never changes anything itself: `actions` wait for the person's click. */
export interface AskReply { text: string; records: Id[]; actions: AskAction[]; /** pages it read on the web */ sources?: { title: string; url: string }[] }
export type AskAction =
  | { kind: "create_record"; objectId: Id; values: Values; label: string }
  | { kind: "update_record"; recordId: Id; values: Values; label: string }
  | { kind: "add_to_list"; listId: Id; recordId: Id; label: string }
  | { kind: "create_task"; title: string; dueDate: IsoDate | null; assigneeId: Id | null; recordIds: Id[]; label: string }
  | { kind: "create_note"; recordId: Id; title: string; text: string; label: string }
  | { kind: "draft_email"; recordId: Id | null; subject: string; body: string; label: string };

export type { Access, Level, Value };
