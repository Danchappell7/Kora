// ============================================================
// KANBO CRM — the shared contract (database 0062). Plain types and a few
// constants, no imports: the app (src/crm) and the `crm` edge function both
// read this file, so the two never disagree about a value's shape.
//
// The model: a workspace has OBJECTS (People, Companies, Deals, your own).
// An object has ATTRIBUTES and RECORDS. A LIST collects records of one object
// for a process; each time a record is in a list it's an ENTRY, with the
// list's own attributes. VIEWS are saved ways to look at an object or a list.
// ============================================================

export type Id = string;            // uuid
export type IsoDate = string;       // "2026-12-26"
export type IsoTime = string;       // timestamptz, ISO

// ---------- access ----------
/** 0 none · 1 read · 2 read and write · 3 full (settings, attributes, access) */
export type Level = 0 | 1 | 2 | 3;
/** Workspace-wide level, plus a wider level for named members. The most generous one wins.
 *  Workspace owners and admins always have 3. Guests always have 0 (the CRM is the team's). */
export interface Access { workspace: Level; members: Record<Id, Level> }

// ---------- attributes ----------
export type AttrType =
  | "text" | "number" | "currency" | "checkbox" | "date" | "timestamp" | "rating"
  | "select" | "status"
  | "name"                          // a person's name: { first, last, full }
  | "email" | "phone" | "domain" | "url" | "location"
  | "user"                          // a teammate (actor reference)
  | "record"                        // a link to records (two-way when config.inverse is set)
  | "formula"
  | "interaction" | "strength";     // written by Kanbo from email and calendar; read-only

export interface AttrOption {
  id: string;                       // stable; stored in values
  title: string;
  color: OptionColor;
  archived?: boolean;
  /** status only */
  targetDays?: number | null;       // time-in-stage target
  celebrate?: boolean;              // confetti when a record arrives here
  /** status only: what the stage means, for win rates and forecasts */
  outcome?: "open" | "won" | "lost";
}
export type OptionColor = "grey" | "blue" | "teal" | "green" | "yellow" | "orange" | "red" | "pink" | "violet";
export const OPTION_COLORS: OptionColor[] = ["grey", "blue", "teal", "green", "yellow", "orange", "red", "pink", "violet"];

export interface AttrConfig {
  options?: AttrOption[];                                   // select, status
  /** currency: ISO code ("GBP") and how it shows */
  currency?: string; display?: "symbol" | "narrow" | "code" | "name";
  /** number */
  decimals?: 0 | 1 | 2; percent?: boolean; grouping?: boolean;
  /** date / timestamp */
  relative?: boolean;
  /** record */
  objects?: Id[];                                           // allowed object ids (one, for a relationship)
  inverse?: Id | null;                                      // the attribute on the other object kept in sync
  /** formula */
  expr?: string; output?: "text" | "number" | "currency" | "checkbox" | "date" | "timestamp";
  /** interaction / strength: which part of a record's `comms` this shows */
  comms?: CommsKey;
  /** filled by AI (text, number, checkbox, select): when and how */
  ai?: { kind: "summarize" | "classify" | "research" | "prompt"; prompt: string; inputs: Id[] } | null;
  /** filled by enrichment (a field key from ENRICH_FIELDS) */
  enrich?: string | null;
}

export interface Attribute {
  id: Id;
  workspaceId: Id;
  objectId: Id | null;              // exactly one of objectId / listId
  listId: Id | null;
  slug: string;                     // unique in its object or list; "name", "email_addresses"…
  title: string;
  description: string;
  type: AttrType;
  config: AttrConfig;
  multi: boolean;
  required: boolean;
  unique: boolean;                  // objects only
  system: boolean;                  // seeded: can't be deleted or change type (title of Deals' may change)
  archived: boolean;
  defaultValue: Value | DefaultToken | null;
  position: number;
}
export type DefaultToken = { token: "me" | "today" };

// ---------- values ----------
export interface NameValue { first: string; last: string; full: string }
export interface LocationValue { line1?: string; city?: string; region?: string; postcode?: string; country?: string /* ISO-3166 alpha-2 */ }
/** What's stored under an attribute's id in `values`. Missing and null both mean empty; never "" or [].
 *  text, url → string · number, currency, rating → number · checkbox → boolean ·
 *  date → "YYYY-MM-DD" · timestamp → ISO · name → NameValue · location → LocationValue ·
 *  select → option id (multi: ids) · status → option id · user → user id (multi: ids) ·
 *  email (lower case), phone (E.164), domain (bare host, lower case) → string (multi: strings) ·
 *  record → ALWAYS an array of record ids, even when not multi. formula, interaction, strength → never stored. */
export type Value = string | number | boolean | NameValue | LocationValue | string[];
export type Values = Record<Id /* attribute id */, Value | null | undefined>;

export type Source = "person" | "import" | "email" | "calendar" | "workflow" | "sequence" | "enrichment" | "ai" | "api" | "merge" | "system" | "form";

export interface CrmObject {
  id: Id; workspaceId: Id;
  slug: string;                     // "people" | "companies" | "deals" | "users" | "workspaces" | custom
  singular: string; plural: string;
  icon: string;                     // an IconName from the app's kit
  color: OptionColor;
  kind: "standard" | "custom";
  enabled: boolean;
  position: number;
  access: Access;
  page: RecordPageConfig | null;    // null: the default layout
  form?: RecordForm | null;         // which fields New record asks for, in order; null: Kanbo's own choice
  nameAttribute?: Id | null;        // custom objects: the text attribute a record is called by; null: Name
  pictureAttribute?: Id | null;     // a url attribute whose picture stands for the record
}

export interface CrmRecord {
  id: Id; workspaceId: Id; objectId: Id;
  name: string;                     // the display name, kept by the database
  values: Values;
  comms: Comms | null;
  logoUrl: string | null;           // person's photo or company's logo, when known
  createdAt: IsoTime; createdBy: Id | null; createdSource: Source;
  updatedAt: IsoTime;
}

export interface CrmList {
  id: Id; workspaceId: Id; objectId: Id;
  name: string; slug: string; icon: string; color: OptionColor;
  position: number; archived: boolean;
  access: Access;
  createdBy: Id | null; createdAt: IsoTime;
  form?: RecordForm | null;         // the list's own fields asked for when adding to it
}
export interface CrmEntry {
  id: Id; workspaceId: Id; listId: Id; recordId: Id;
  values: Values;                   // the list's own attributes only
  position: number;                 // order within a board column
  createdAt: IsoTime; createdBy: Id | null; updatedAt: IsoTime;
}
/** One line of a table or board: a record, and its entry when looking at a list. */
export interface Row { record: CrmRecord; entry: CrmEntry | null }

// ---------- communications ----------
export type CommsKey = "first" | "last" | "next" | "firstEmail" | "lastEmail" | "firstMeeting" | "lastMeeting" | "nextMeeting" | "strength" | "strongest";
export interface CommsPoint { at: IsoTime; userId: Id | null; kind: "email" | "meeting" | "call" | "other" }
/** 0 none · 1 very weak · 2 weak · 3 good · 4 strong · 5 very strong */
export type Strength = 0 | 1 | 2 | 3 | 4 | 5;
export const STRENGTH_LABELS = ["No connection", "Very weak", "Weak", "Good", "Strong", "Very strong"] as const;
export interface Comms {
  first?: CommsPoint; last?: CommsPoint; next?: CommsPoint;
  firstEmail?: CommsPoint; lastEmail?: CommsPoint; firstMeeting?: CommsPoint; lastMeeting?: CommsPoint; nextMeeting?: CommsPoint;
  strength?: Strength; strongest?: Id;      // the teammate with the strongest connection
}
export type ShareLevel = "metadata" | "subject" | "full";
export interface Interaction {
  id: Id; workspaceId: Id;
  kind: "email" | "meeting" | "call" | "other";
  direction: "in" | "out" | null;
  at: IsoTime; endsAt: IsoTime | null;
  title: string | null;             // null when its owner shares metadata only
  body: string | null;              // a logged call's or activity's notes; never an email's text
  outcome: string | null;           // a logged call's outcome
  userId: Id | null;                // whose mailbox or calendar, or who logged it
  share: ShareLevel;
  threadId: string | null; mailboxId: Id | null;
  participants: { email: string; name: string; role?: "from" | "to" | "cc" | "organizer"; /** meetings: their answer */ response?: MeetingAnswer }[];
  recordIds: Id[];
  createdAt: IsoTime;
  protected?: boolean;              // with a protected address: who and when only, for everyone but its owner
  shareWith?: Id[];                 // teammates given this one in full (only its owner gets the list)
  joinUrl?: string | null; place?: string | null;           // meetings: the video link (https) and where it is
  kindId?: Id | null; kindValues?: Record<string, Value>;   // a custom kind of activity (kind "other"), its answers by attribute id
  manualIds?: Id[];                 // the records linked by hand: they stay whatever the sync finds
}

// ---------- views ----------
/** Built-in columns that aren't attributes. Use them wherever an attribute id is expected. */
export const PSEUDO = ["$name", "$created_at", "$created_by", "$updated_at", "$record_id", "$next_task", "$lists", "$entry_created_at", "$entry_created_by"] as const;
export type PseudoAttr = typeof PSEUDO[number];
/** A column: an attribute (or pseudo) reached directly, or through record attributes ("Company › Domain"). */
export interface ColumnRef { attr: Id | PseudoAttr; via?: Id[] }
/** Time in stage as a column: "$since:<status attribute id>". Days (a number, one decimal) since the current status was set. */
export const SINCE = "$since:";
export const sinceAttr = (statusAttributeId: Id): string => SINCE + statusAttributeId;
export const sinceOf = (attr: string): Id | null => (attr.startsWith(SINCE) ? attr.slice(SINCE.length) : null);

export type FilterOp =
  | "is" | "is_not" | "contains" | "not_contains" | "starts_with" | "ends_with"
  | "gt" | "gte" | "lt" | "lte" | "between"
  | "before" | "after" | "on" | "within"      // dates; `within` takes a RelativeRange
  | "any_of" | "none_of" | "all_of"
  | "empty" | "not_empty"
  | "was"                                      // status: has ever been one of these (optionally within a range)
  | "in_list" | "not_in_list"                  // $lists
  | "over_target";                             // time in stage: longer than the target of the stage it's in, so there's nothing to compare with
/** last: that long up to today ("the last month" is 27 Nov to 27 Dec) · next: from today on · this: the whole one we're in ·
 *  previous: the n whole ones before it ("last month" is all of November) */
export type RelativeRange = { unit: "day" | "week" | "month" | "quarter" | "year"; n: number; dir: "last" | "next" | "this" | "previous" };
export interface Condition { col: ColumnRef; op: FilterOp; value?: unknown; range?: RelativeRange | { from?: IsoDate; to?: IsoDate } }
/** `value` may hold the token "$me" wherever a user id fits. */
export interface FilterGroup { join: "and" | "or"; items: (Condition | FilterGroup)[] }
export interface Sort { col: ColumnRef; dir: "asc" | "desc" }
export type Calc = "none" | "count" | "empty" | "filled" | "percent_filled" | "unique" | "sum" | "avg" | "median" | "min" | "max" | "range" | "earliest" | "latest" | "checked" | "unchecked";

export interface ViewColumn { col: ColumnRef; width?: number; label?: string; calc?: Calc; hidden?: boolean; /** how this view shows it; what's missing comes from the attribute */ format?: ColumnFormat }
export interface ColumnFormat { decimals?: 0 | 1 | 2; percent?: boolean; grouping?: boolean; display?: "symbol" | "narrow" | "code" | "name"; /** 1.2M */ compact?: boolean; relative?: boolean; date?: "short" | "long" | "iso" }
export interface ViewConfig {
  columns: ViewColumn[];
  filter: FilterGroup | null;
  sorts: Sort[];
  /** table: optional row groups · board: the status (or select) attribute whose options are the columns */
  groupBy: ColumnRef | null;
  hiddenGroups?: string[]; collapsedGroups?: string[]; hideEmptyGroups?: boolean;
  /** board: show time in stage on cards, and a calculation per column */
  timeInStage?: boolean; boardCalc?: { col: ColumnRef; calc: Calc } | null;
  /** board: names beside the details (default off) · empty details too (default off) · the name and one line only (default off) */
  boardLabels?: boolean; boardEmpty?: boolean; boardCompact?: boolean;
}
export interface CrmView {
  id: Id; workspaceId: Id;
  objectId: Id | null; listId: Id | null;     // exactly one
  name: string; kind: "table" | "board";
  config: ViewConfig;
  position: number;
  personal: boolean;                           // only its creator sees it
  createdBy: Id | null;
}

// ---------- record page ----------
export type RecordTab = "overview" | "activity" | "emails" | "meetings" | "calls" | "notes" | "tasks" | "files" | { relation: Id /* record attribute */; title?: string; /** its table; missing: the linked object's first few */ columns?: ViewColumn[]; sorts?: Sort[] };
export interface RecordPageConfig {
  highlights: ColumnRef[];                     // up to 6
  tabs: { tab: RecordTab; hidden?: boolean }[];
  sections: { id: string; title: string; attrs: (Id | PseudoAttr)[] }[];   // the side panel; the first is "Details"
  hiddenAttrs: Id[];
  actions: ("compose" | "list" | "note" | "task" | "workflow" | "sequence" | "call")[];
  showSummary: boolean;                        // the AI summary on Overview
}

// ---------- history ----------
export interface Change {
  id: number; workspaceId: Id; objectId: Id; recordId: Id;
  entryId: Id | null; listId: Id | null; attributeId: Id | null;
  kind: "created" | "value" | "deleted" | "restored" | "merged" | "entry_added" | "entry_removed";
  old: Value | null; new: Value | null;
  actor: Id | null; source: Source; at: IsoTime;
}

// ---------- notes, comments, tasks, files, calls ----------
export interface CrmNote {
  id: Id; workspaceId: Id; recordId: Id | null; linkedIds: Id[];
  title: string; body: unknown /* docBlocks' document */; text: string /* plain text, for search */;
  pinned: boolean; interactionId: Id | null;
  createdBy: Id | null; createdAt: IsoTime; updatedAt: IsoTime;
}
export interface CrmComment {
  id: Id; workspaceId: Id; recordId: Id; entryId: Id | null; threadId: Id | null /* the first comment's id for a reply */;
  body: string; mentions: Id[]; reactions: Record<string, Id[]>;
  resolvedAt: IsoTime | null; createdBy: Id | null; createdAt: IsoTime; editedAt: IsoTime | null;
}
/** A CRM task IS a Kanbo task (public.tasks), in the workspace's "CRM tasks" project, linked to records here. */
/** As Kanbo's own tasks repeat (src/data/types.ts Recurrence). */
export type TaskRecurrence = "none" | "daily" | "weekdays" | "weekly" | "biweekly" | "monthly";
export interface CrmTask {
  id: Id; title: string; done: boolean; dueDate: IsoDate | null; assigneeId: Id | null;
  createdBy: Id | null; createdAt: IsoTime; completedAt: IsoDate | null; projectId: string; recordIds: Id[];
  /** ticking off one that repeats makes the next (needs a due date to start from) */
  recurrence?: TaskRecurrence;
}
/** One of Kanbo's own projects, for a workflow's tasks to go in. */
export interface TaskProject { id: Id; name: string; emoji: string | null }
export interface CrmFile { id: Id; workspaceId: Id; recordId: Id; name: string; path: string; mime: string; size: number; createdBy: Id | null; createdAt: IsoTime; /** a link rather than a file: https only, path "" and size 0 */ url?: string | null; /** a picture inside this note, left out of the Files tab */ noteId?: Id | null }
export interface CrmCall {
  id: Id; workspaceId: Id; title: string; at: IsoTime; durationMin: number | null;
  recordIds: Id[]; interactionId: Id | null;
  transcript: string; summary: string; actions: string[];
  /** what was typed when it was logged: the words of its activity (`interactionId`), changed there */ notes?: string;
  createdBy: Id | null; createdAt: IsoTime;
}

// ---------- email ----------
export interface CrmMailbox {
  id: Id; workspaceId: Id; userId: Id; mailAccountId: Id | null; calendarId: string | null; address: string;
  share: ShareLevel; shareWith: Id[] /* extra people with full access */;
  signature: string; enabled: boolean;
  lastSyncAt: IsoTime | null; error: string | null; progress: number /* first sync, 0-100 */;
  /** named signatures; `signature` stays the plain text of the default one */
  signatures?: MailSignature[]; defaultSignature?: string | null;
  sendAs?: { address: string; name: string }[];         // other addresses this mailbox may send from (Google checked them)
  blockList?: string[];                                  // this mailbox's own keep-out list; only its owner gets it (others see [])
  senders?: Id[];                                        // teammates its owner lets send sequences from it
  olderTo?: IsoDate | null;                              // how far back email has been brought in; null: as far as the first sync went
  unreadSince?: IsoTime | null;                          // the team's CRM was opened again then, and this hasn't been read since (0069)
}
export interface MailSignature { id: string; name: string; html: string }
export interface CrmSettings {
  workspaceId: Id;
  recordCreation: "none" | "selective" | "all"; createCompanies: boolean;
  protectedList: string[]; blockList: string[];         // addresses or domains
  unsubscribeText: string; postalAddress: string;
  currency: string;                                      // the default for new currency attributes
  aiBackground?: string;                                 // what the AI should know about this business (4,000 characters)
  aiWeb?: boolean; aiWebDaily?: number;                  // web research: off until an admin turns it on; how many a day (default 50, at most 500)
  lookUps?: boolean;                                     // look companies up without a mailbox (default on)
  reopenedAt?: IsoTime | null;                           // when the team's CRM was last opened again (0069); never closed: not there
}
export interface EmailTemplate { id: Id; workspaceId: Id; name: string; subject: string; body: string /* text with {{tokens}} */; /** the same with formatting; null: plain text only */ html?: string | null; shared: boolean; createdBy: Id | null; updatedAt: IsoTime }
export interface NoteTemplate { id: Id; workspaceId: Id; name: string; title: string; body: unknown; createdBy: Id | null }
export interface OutboxItem {
  id: Id; workspaceId: Id; userId: Id; mailboxId: Id; kind: "single" | "mass" | "sequence";
  to: string[]; cc: string[]; bcc: string[]; subject: string; body: string;
  recordId: Id | null; enrollmentId: Id | null; threadId: string | null;
  status: "queued" | "sending" | "sent" | "failed" | "cancelled";
  sendAt: IsoTime; sentAt: IsoTime | null; error: string | null; createdAt: IsoTime;
  html?: string | null; attachments?: MailFile[]; fromAddress?: string | null;
  /** which of the mailbox's signatures goes with it; "" for none, null for its usual one */
  signatureId?: string | null;
}
/** A file waiting to go with an email, in the private bucket crm-mail at `path`. */
export interface MailFile { id: string; name: string; mime: string; size: number; path: string }

// ---------- sequences ----------
export interface SequenceStep { id: string; delayDays: number; subject: string; body: string; reply: boolean /* same thread */; html?: string | null }
export interface SequenceSettings { from: string /* "09:00" */; to: string /* "17:00" */; timezone: string; businessDays: boolean; exitOnMeeting: boolean; /** wait while someone's out-of-office says they're away (default yes) */ pauseWhenAway?: boolean }
export interface Sequence {
  id: Id; workspaceId: Id; name: string; access: Access;
  steps: SequenceStep[]; settings: SequenceSettings;     // the draft
  published: { steps: SequenceStep[]; settings: SequenceSettings; version: number } | null;
  enabled: boolean; createdBy: Id | null; createdAt: IsoTime; updatedAt: IsoTime;
}
export interface Enrollment {
  id: Id; workspaceId: Id; sequenceId: Id; recordId: Id; email: string;
  userId: Id; mailboxId: Id | null;                       // none: the mailbox was taken out of the CRM
  status: "active" | "paused" | "finished" | "replied" | "meeting" | "unsubscribed" | "bounced" | "exited" | "failed";
  step: number; nextAt: IsoTime | null; version: number; threadId: string | null;
  createdAt: IsoTime; endedAt: IsoTime | null; error: string | null;
  awayUntil?: IsoDate | null;       // still active, waiting for them to be back
}

// ---------- workflows ----------
export type TriggerType =
  | "record_created" | "record_updated" | "value_changed" | "record_action"
  | "entry_added" | "entry_updated" | "entry_action"
  | "note_created" | "task_created" | "call_logged" | "activity_logged"
  | "webhook" | "manual" | "schedule";
export type BlockType =
  | "filter" | "if" | "switch" | "loop" | "delay" | "delay_until"
  | "create_record" | "update_record" | "upsert_record" | "find_records"
  | "add_to_list" | "update_entry" | "remove_from_list" | "find_entries"
  | "create_task" | "update_task" | "complete_task" | "find_tasks" | "create_note" | "log_activity"
  | "notify" | "email_team" | "approval" | "send_email" | "enroll" | "exit_sequence"
  | "ai_prompt" | "ai_classify" | "ai_summarize" | "web_research" | "enrich"
  | "formula" | "adjust_time" | "aggregate" | "random" | "round_robin"
  | "http_request" | "parse_json" | "slack_message" | "celebrate";
/** A tree, not a free graph: each block has named outcomes ("next"; an if's "yes"/"no"; a switch's case ids and
 *  "default"; a loop's "each" then "next"; "error" when continueOnError). A missing outcome ends that path. */
export interface WorkflowBlock {
  id: string; type: BlockType; title?: string;
  config: Record<string, unknown>;             // per type: see workflow.ts's BLOCKS
  next: Record<string, string | null>;         // outcome -> block id ("next" on an If, a Switch or a question: what comes afterwards, whichever way it went)
  continueOnError?: boolean;
}
export interface WorkflowGraph {
  trigger: { type: TriggerType; config: Record<string, unknown> };
  first: string | null;
  blocks: Record<string, WorkflowBlock>;
}
export interface Workflow {
  id: Id; workspaceId: Id; name: string; description: string;
  draft: WorkflowGraph; published: WorkflowGraph | null; version: number; enabled: boolean;
  createdBy: Id | null; createdAt: IsoTime; updatedAt: IsoTime;
  access?: Access;                  // missing: everyone may edit (workspace 2)
  alertOnFailure?: boolean;         // email whoever published it when a run fails (default yes)
}
export interface WorkflowRun {
  id: Id; workspaceId: Id; workflowId: Id; version: number;
  status: "queued" | "running" | "waiting" | "done" | "stopped" | "failed" | "cancelled";
  trigger: Record<string, unknown>;
  steps: { blockId: string; at: IsoTime; ok: boolean; outcome: string; output?: unknown; error?: string }[];
  resumeAt: IsoTime | null; startedAt: IsoTime; finishedAt: IsoTime | null; error: string | null;
  retryOf?: Id | null;              // the failed run this one carries on from
  waitingFor?: RunQuestion | null;  // paused on an approval step
  note?: string | null;             // what to know about it: it was the fifth in a row, and would have started another
}

// ---------- reports ----------
export type ReportType = "insight" | "historical" | "funnel" | "time_in_stage" | "stage_changed";
export interface Metric { fn: "count" | "sum" | "avg" | "min" | "max"; col?: ColumnRef }
export interface ReportConfig {
  source: { objectId?: Id; listId?: Id };
  filter: FilterGroup | null;
  metric: Metric;
  groupBy?: ColumnRef | null; segmentBy?: ColumnRef | null;
  bucket?: "day" | "week" | "month" | "quarter" | "year";
  range?: RelativeRange | { from?: IsoDate; to?: IsoDate };
  chart: "bar" | "stacked" | "line" | "pie" | "number" | "table" | "funnel" | "map";
  target?: number | null; compare?: boolean;
  /** funnel, time_in_stage, stage_changed */
  status?: Id; stages?: string[]; stat?: "avg" | "max" | "min";
}
export interface Report { id: Id; workspaceId: Id; dashboardId: Id; name: string; type: ReportType; config: ReportConfig; layout: { w: 1 | 2 | 3; h: 1 | 2; position: number } }
export interface Dashboard { id: Id; workspaceId: Id; name: string; position: number; access: Access; createdBy: Id | null }

// ---------- rules ----------
/** "When <filter> matches, <attribute> must be …": checked by the database when a person, import, workflow or the API saves. */
export interface Rule { id: Id; workspaceId: Id; objectId: Id; name: string; enabled: boolean; when: FilterGroup | null; attributeId: Id; must: "filled" | "empty" | "one_of"; values: string[] }

// ---------- personal ----------
export interface Favorite { id: Id; workspaceId: Id; userId: Id; kind: "record" | "list" | "view" | "note" | "dashboard" | "workflow" | "sequence"; refId: Id; folder: string | null; position: number }
export interface CrmNotice { id: Id; workspaceId: Id; userId: Id; kind: "mention" | "reply" | "assigned" | "shared" | "workflow" | "sequence" | "import" | "email_request"; title: string; body: string; link: string /* /crm/… */; actor: Id | null; readAt: IsoTime | null; createdAt: IsoTime; action?: NoticeAction | null }
/** What a notice can be answered with, there and then. Once it has been, `state` changes, on everyone's who was asked, and `by`
 *  chose `choice` ("allow" or "decline", or one of the choices' ids). Neither is there when it closed with no answer: nobody gave
 *  one in time ("expired"), or the run was stopped first ("cancelled"). */
export type NoticeAction = { by?: Id; choice?: string } & (
  | { kind: "email_access"; interactionId: Id; userId: Id; state: "open" | "allowed" | "declined" }
  | { kind: "approval"; runId: Id; blockId: string; question: string; choices: { id: string; label: string }[]; state: "open" | "answered" | "expired" | "cancelled" });

export interface Member { id: Id; name: string; email: string; avatarUrl: string | null; role: "owner" | "admin" | "member" | "guest" }

// ---------- enrichment ----------
export const ENRICH_FIELDS = ["name", "description", "categories", "primary_location", "linkedin", "twitter", "facebook", "instagram", "employee_range", "foundation_date", "job_title", "logo"] as const;
export type EnrichField = typeof ENRICH_FIELDS[number];

// ---------- errors ----------
/** The database's errors carry one of these as their message's first word: "CRM_UNIQUE email_addresses …". */
export type CrmErrorCode = "CRM_FORBIDDEN" | "CRM_NOT_FOUND" | "CRM_UNIQUE" | "CRM_REQUIRED" | "CRM_RULE" | "CRM_INVALID" | "CRM_LIMIT" | "CRM_READONLY";

// ============================================================
// Activity, files, notices, chats, imports and workflows' history.
// ============================================================
export type MeetingAnswer = "accepted" | "declined" | "tentative" | "none";
/** Fields a form asks for, in order. Ones it doesn't name follow in their usual order; a required one is always shown. */
export interface RecordForm { attrs: { id: Id; hidden?: boolean }[] }

// ---------- search across activity ----------
export type ActivityWhat = "note" | "comment" | "task" | "email" | "meeting" | "call" | "activity";
export interface ActivityHit { what: ActivityWhat; id: Id; title: string; snippet: string; at: IsoTime; userId: Id | null; recordIds: Id[] }
/** Some of the emails, meetings, calls and other activity there have been: between two days (both counted; null: no end), whose ("" is nobody's), of these kinds
 *  and directions ("" is neither). Left out: all of them. */
export interface ActivityPick { from: IsoDate | null; to: IsoDate | null; users?: string[]; kinds?: string[]; directions?: string[] }
/** How many, for a report: by the first day of their day, week, month…, by whose they are, their kind and their direction. */
export interface ActivityAsk extends Omit<ActivityPick, "kinds" | "directions"> { by: (RelativeRange["unit"] | "user" | "kind" | "direction")[] }
/** So many of them. What they weren't counted by is null. */
export interface ActivityCount { day: IsoDate | null; userId: Id | null; kind: Interaction["kind"] | null; direction: Interaction["direction"]; n: number }

// ---------- Ask ----------
/** What Ask was opened beside. Ids only: the server reads them again as the person asking. `range` and `who`: a report's dashboard, when it's
 *  showing its own period in place of the report's, or one person's side of it. */
export interface AskContext { page: string; recordId?: Id; objectId?: Id; listId?: Id; viewId?: Id; recordIds?: Id[]; interactionId?: Id; reportId?: Id; range?: ReportConfig["range"]; who?: Id }
export interface ChatTurn { role: "user" | "assistant"; text: string; at: IsoTime; records?: Id[]; actions?: unknown[]; /** the actions already carried out, by their place */ done?: number[] }
/** Private to whoever asked. */
export interface CrmChat { id: Id; workspaceId: Id; title: string; turns: ChatTurn[]; context: AskContext | null; createdAt: IsoTime; updatedAt: IsoTime }
export interface CrmPrompt { id: Id; workspaceId: Id; title: string; text: string; shared: boolean; createdBy: Id | null; updatedAt: IsoTime }

// ---------- imports ----------
export type ImportKind = "records" | "notes" | "tasks";
export interface CrmImport {
  id: Id; workspaceId: Id; kind: ImportKind; name: string; objectId: Id | null; listId: Id | null;
  status: "draft" | "running" | "done" | "undone";
  plan: unknown;                    // the import screen's own (columns, matches, options); never the file's rows
  counts: { rows: number; created: number; updated: number; skipped: number; failed: number };      // as the page told it: behind when a tab was closed
  /** how many it has added, counted by the database as they went in: by object, or "notes" or "tasks" */ made?: Record<string, number>;
  createdBy: Id | null; createdAt: IsoTime; finishedAt: IsoTime | null; undoneAt: IsoTime | null;
}

// ---------- duplicates ----------
export interface DuplicatePair { a: Id; b: Id; why: "email" | "domain" | "phone" | "name"; value: string }

// ---------- custom activity ----------
export type KindAttrType = "text" | "number" | "date" | "checkbox" | "select" | "url";
export interface KindAttr { id: string; title: string; type: KindAttrType; options?: { id: string; title: string }[]; required?: boolean }
export interface ActivityKind { id: Id; workspaceId: Id; name: string; icon: string; color: OptionColor; attributes: KindAttr[]; position: number; archived: boolean }

// ---------- calls ----------
export interface CallTemplate { id: Id; workspaceId: Id; name: string; prompt: string; position: number; createdBy: Id | null; updatedAt: IsoTime }

// ---------- opt-outs ----------
export interface OptOut { email: string; at: IsoTime; reason: "link" | "reply" | "bounce" | "hand"; by: Id | null }

// ---------- workflows ----------
export interface WorkflowVersion { workflowId: Id; version: number; graph: WorkflowGraph; publishedBy: Id | null; publishedAt: IsoTime; note: string }
/** A question for the person running a workflow by hand (trigger config `questions`), read in steps as {{answers.<id>}}. */
export interface RunField { id: string; label: string; type: "text" | "number" | "date" | "checkbox" | "select" | "user"; options?: { id: string; title: string }[]; required?: boolean }
export interface RunQuestion { blockId: string; question: string; choices: { id: string; label: string }[]; askedIds: Id[]; until: IsoTime | null }

// ---------- leaving, forgetting ----------
export interface OwnedCount {
  what: "records" | "entries" | "tasks" | "workflows" | "sequences" | "enrollments" | "lists" | "dashboards" | "names"; count: number;
  /** "names": each place */ places?: NamedPlace[];
}
/** Where a person is named in how the CRM is set up, rather than on a record: a workflow's steps, what an attribute starts as, a rule, and what
 *  a view or a report shows. `of`: what it belongs to, the object or the list, or the dashboard. (Not somebody else's own view.) */
export interface NamedPlace { kind: "workflow" | "default" | "rule" | "view" | "report"; id: Id; name: string; of?: Id | null }

// ---------- web research ----------
export interface ResearchReply { text: string; sources: { title: string; url: string }[]; /** suggested values, never saved by themselves */ values: Values; left: number }
