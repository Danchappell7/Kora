/* ============================================================
   KANBO CRM — the second half of the backend's contract: activity,
   notes, files, notices, chats, imports, duplicates and the rest.
   CrmBackend includes all of this: demoWave3.ts and remoteWave3.ts
   are the two versions.
   ============================================================ */
import type {
  ActivityAsk, ActivityCount, ActivityHit, ActivityKind, ActivityPick, ActivityWhat, AskContext, CallTemplate, CrmCall, CrmChat, CrmComment, CrmFile, CrmImport, CrmNote, CrmNotice, CrmPrompt, CrmTask, DuplicatePair, Enrollment, Id, Interaction, IsoDate, IsoTime,
  MailFile, OptOut, OwnedCount, ResearchReply, TaskProject, Value, Workflow, WorkflowGraph, WorkflowRun, WorkflowVersion,
} from "../../../supabase/functions/_shared/crm/types";
import type { UpsertResult } from "./backend";

/** What logActivity takes beyond a call: a meeting that wasn't in a calendar, or one of the workspace's own kinds (kind "other"). */
export interface LogMore { endsAt?: IsoTime | null; place?: string | null; kindId?: Id | null; kindValues?: Record<string, Value>; participantIds?: Id[] }
export type ActivityPatch = Partial<Pick<Interaction, "at" | "endsAt" | "title" | "body" | "outcome" | "place" | "kindValues">> & { /** every teammate who was there, not only who's new */ participantIds?: Id[] };
export interface AskOptions { context?: AskContext | null }
export interface TaskMore { assigneeId?: Id; due?: "overdue" | "today" | "week" | "none"; /** just these (say includeDone for finished ones) */ ids?: Id[] }
export interface CallMore { userId?: Id; since?: IsoTime; before?: IsoTime; q?: string }
/** What can be read whole, kind by kind (finished tasks too). */
export interface Everything { notes: CrmNote; comments: CrmComment; files: CrmFile; tasks: CrmTask; calls: CrmCall; interactions: Interaction; enrollments: Enrollment; optOuts: OptOut }
/** What undoing an import would do. */
export interface WouldUndo {
  removed: number; /** still here, but changed or used since: they stay */ kept: number;
  /** other records linked to those that go, by object (the ones this person can open), and lists' entries: they stay, without the link */ linked: { objectId: Id; count: number }[]; entries: number;
  /** emails and meetings with nobody else here: they go too */ activity: number;
}
/** One row of an import of notes or tasks. `at` and `authorId` keep the date and the person it had before. */
export interface ImportedNote { recordId: Id; title: string; text: string; at?: IsoTime | null; authorId?: Id | null }
export interface ImportedTask { recordIds: Id[]; title: string; dueDate?: IsoDate | null; done?: boolean; assigneeId?: Id | null; at?: IsoTime | null; authorId?: Id | null }

export interface Wave3 {
  // ---- notices ----
  markNoticesUnread(ids: Id[]): Promise<void>;
  /** "read": every one that's been read */
  deleteNotices(ids: Id[] | "read"): Promise<void>;
  /** email_access: "allow" | "decline" · approval: a choice's id. Gives the notice back, answered. */
  answerNotice(n: CrmNotice, answer: string): Promise<CrmNotice>;

  // ---- activity ----
  /** one email, meeting, call or activity, as much of it as this person may see */
  interaction(id: Id): Promise<Interaction>;
  /** only things logged by hand, by whoever logged them or an admin */
  updateActivity(id: Id, patch: ActivityPatch): Promise<Interaction>;
  deleteActivity(id: Id): Promise<void>;
  /** by hand: stays through every later sync, linked or unlinked */
  linkInteraction(id: Id, change: { add?: Id[]; remove?: Id[] }): Promise<Interaction>;
  searchActivity(q: string, opts?: { what?: ActivityWhat[]; recordId?: Id; limit?: number }): Promise<ActivityHit[]>;
  /** How many emails, meetings, calls and other activity there have been, of those on a record this person can open: counted where they are, however many.
   *  Days are `zone`'s, and what's still to come isn't counted. */
  activityCounts(q: ActivityAsk & { zone: string }): Promise<ActivityCount[]>;
  /** the records some of them were with, the latest first (5,000 at most) */
  activityRecords(q: ActivityPick & { zone: string }): Promise<Id[]>;
  /** how many open comments each record has; in a list, each entry (their ids are the keys; none: no key) */
  commentCounts(of: { objectId: Id } | { listId: Id }): Promise<Record<Id, number>>;
  entryComments(entryId: Id): Promise<CrmComment[]>;
  activityKinds(): Promise<ActivityKind[]>;
  saveActivityKind(k: Partial<ActivityKind> & { id?: Id }): Promise<ActivityKind>;
  /** archived when something was logged with it, else gone */
  deleteActivityKind(id: Id): Promise<void>;
  /** Kanbo's projects this person can add a task to, besides the CRM's own: where a workflow's tasks may go instead */
  taskProjects(): Promise<TaskProject[]>;

  // ---- files ----
  renameFile(id: Id, name: string): Promise<CrmFile>;
  addFileLink(recordId: Id, link: { name: string; url: string }): Promise<CrmFile>;

  // ---- email ----
  /** puts a file where the email waiting to go can find it: 20 MB for all of one email's files */
  uploadAttachment(file: File): Promise<MailFile>;
  /** a file on a received email, as an address the browser can open; only where the whole email is shared with you */
  attachmentUrl(q: { interactionId: Id; messageId: string; attachmentId: string }): Promise<string>;
  /** the addresses Google lets this mailbox send from, read now */
  sendAsAddresses(mailboxId: Id): Promise<{ address: string; name: string }[]>;
  /** fetch email back to this day, a batch at a time (progress shows on the mailbox) */
  olderEmail(mailboxId: Id, to: IsoDate): Promise<void>;
  optOuts(q?: { q?: string; before?: IsoTime; limit?: number }): Promise<OptOut[]>;
  addOptOuts(emails: string[]): Promise<{ added: number }>;
  removeOptOut(email: string): Promise<void>;

  // ---- Ask ----
  chats(): Promise<Pick<CrmChat, "id" | "title" | "updatedAt">[]>;
  chat(id: Id): Promise<CrmChat>;
  saveChat(c: Partial<CrmChat> & { id?: Id }): Promise<CrmChat>;
  deleteChat(id: Id): Promise<void>;
  prompts(): Promise<CrmPrompt[]>;
  savePrompt(p: Partial<CrmPrompt> & { id?: Id }): Promise<CrmPrompt>;
  deletePrompt(id: Id): Promise<void>;
  /** what this person told the AI about themselves (2,000 characters); nobody else sees it */
  aiProfile(): Promise<string>;
  saveAiProfile(text: string): Promise<void>;

  // ---- workflows ----
  /** a workflow from a description. Nothing is saved: the editor puts it in a draft. */
  draftWorkflow(q: { description: string; current?: WorkflowGraph }): Promise<{ name: string; graph: WorkflowGraph; notes: string[] }>;
  workflowVersions(id: Id): Promise<WorkflowVersion[]>;
  /** into the draft; publishing is a separate step */
  restoreVersion(id: Id, version: number): Promise<Workflow>;
  /** carry on from the step that failed, with what the earlier steps gave */
  retryRun(id: Id): Promise<WorkflowRun>;
  answerRun(runId: Id, blockId: string, choice: string): Promise<void>;

  // ---- calls ----
  callTemplates(): Promise<CallTemplate[]>;
  saveCallTemplate(t: Partial<CallTemplate> & { id?: Id }): Promise<CallTemplate>;
  deleteCallTemplate(id: Id): Promise<void>;
  followUp(callId: Id): Promise<{ to: string[]; subject: string; body: string }>;

  // ---- imports ----
  imports(): Promise<CrmImport[]>;
  saveImport(i: Partial<CrmImport> & { id?: Id }): Promise<CrmImport>;
  /** drafts only */
  deleteImport(id: Id): Promise<void>;
  /** deletes the records it made that nobody has changed since; what it updated stays as it is */
  undoImport(id: Id): Promise<{ removed: number; kept: number }>;
  /** what undoing it now would do; it changes nothing */
  wouldUndo(id: Id): Promise<WouldUndo>;
  /** 200 at a time. No notices, no workflows. */
  importNotes(importId: Id, rows: ImportedNote[]): Promise<UpsertResult[]>;
  importTasks(importId: Id, rows: ImportedTask[]): Promise<UpsertResult[]>;

  // ---- duplicates ----
  duplicates(q: { objectId: Id; recordId?: Id; limit?: number }): Promise<DuplicatePair[]>;
  notDuplicates(a: Id, b: Id): Promise<void>;
  /** which of these aren't here any more because they were merged: the old id, and the id of the record that was kept (500 at most; one that
   *  was deleted, never was, or went into one they can't open isn't named) */
  mergedInto(ids: Id[]): Promise<Record<Id, Id>>;

  // ---- admins: leaving, forgetting ----
  ownedBy(userId: Id): Promise<OwnedCount[]>;
  /** a batch at a time: call again while `left` is over 0 */
  handOver(from: Id, to: Id, what: OwnedCount["what"][]): Promise<{ moved: number; left: number }>;
  /** for good: `typed` is the person's name as shown, to confirm */
  /** before adding a person by hand: which of these addresses asked to be forgotten, lower-cased, so the page can ask first (500 at most;
   *  none for someone who can't add people) */
  forgottenAmong(emails: string[]): Promise<string[]>;
  forgetPerson(recordId: Id, typed: string): Promise<{ emails: number; notes: number; files: number }>;

  // ---- web research ----
  research(q: { recordId: Id; question?: string; attributeIds?: Id[] }): Promise<ResearchReply>;
}
