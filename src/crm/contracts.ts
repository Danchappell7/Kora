/* ============================================================
   KANBO CRM — the seams between its parts. Types only. Each block
   names the file that implements it; everyone else imports from that
   file and codes against the shape here. Change a shape only by
   adding optional fields.
   ============================================================ */
import type { ReactNode, RefObject } from "react";
import type {
  AskContext, Attribute, AttrType, ColumnFormat, ColumnRef, CrmEntry, CrmFile, CrmList, CrmObject, CrmRecord, CrmView, FilterGroup, FilterOp, Id, Interaction, IsoDate, Level, MailFile, Member,
  RecordTab, Row, Sort, Source, Value, Values, ViewConfig,
} from "../../supabase/functions/_shared/crm/types";
import type { Boot, CrmBackend, EntryPatch, RecordPatch } from "./data/backend";

/* ---------------- router.ts ---------------- */
export type CrmRoute =
  | { page: "home" } | { page: "notifications" } | { page: "ask"; /** a saved chat */ id?: Id }
  | { page: "tasks"; /** the task to open */ id?: Id } | { page: "notes"; id?: Id } | { page: "emails"; tab?: "all" | "outbox" | "templates"; /** the email (an interaction) to open */ open?: Id } | { page: "calls"; id?: Id }
  | { page: "reports"; id?: Id }
  | { page: "campaigns"; /** missing: the campaigns themselves, or one of them (`id`; "new" chooses what to start from) */ tab?: "contacts" | "audiences" | "settings"; /** a campaign, a contact, an audience or a brand: whole numbers, as text */ id?: Id; /** "design": the email by itself, as a phone shows it (Back returns to the checklist) */ view?: "report" | "design" }
  | { page: "sequences"; id?: Id; tab?: "steps" | "people" | "settings" }
  | { page: "workflows"; id?: Id; tab?: "editor" | "runs" | "settings"; runId?: Id }
  | { page: "object"; slug: string; view?: Id }
  | { page: "record"; slug: string; id: Id; tab?: string }
  | { page: "list"; id: Id; view?: Id }
  | { page: "import"; objectSlug?: string; listId?: Id; /** past imports · notes or tasks instead of records · a draft to carry on with */ tab?: "history" | "notes" | "tasks"; draftId?: Id }
  | { page: "settings"; section: "general" | "objects" | "lists" | "email" | "members" | "templates" | "rules" | "data"; id?: Id; sub?: string };
// export function crmPath(r: CrmRoute): string            "/crm", "/crm/o/people?view=…", "/crm/o/people/<id>/notes", "/crm/l/<id>", "/crm/settings/objects/<id>"
// export function parseCrmPath(pathname: string, search: string): CrmRoute     (unknown → home)
// export function useCrmRoute(): CrmRoute
// export function go(r: CrmRoute, opts?: { replace?: boolean }): void
// export function CrmLink(props: { to: CrmRoute; className?; children; … }): JSX    (a real <a href>, so ⌘-click works)

/* ---------------- data/store.tsx ---------------- */
export type LoadState = "loading" | "ready" | "error";
export type Src = { objectId: Id; listId?: undefined } | { listId: Id; objectId?: undefined };
/** useCrm(): the workspace's model and everything that changes it. Re-renders only when the model changes, not on record edits. */
export interface Crm extends Omit<Boot, "me"> {
  me: Member; backend: CrmBackend;
  isAdmin: boolean;
  object(idOrSlug: Id | string): CrmObject | undefined;
  list(id: Id): CrmList | undefined;
  attr(id: Id): Attribute | undefined;
  /** live attributes, in order. A list source gives the list's own; pass both for a list's table. A relationship to nothing but what's switched off,
   *  or isn't this person's to open, isn't among them (`attributes` has every one there is) */
  attrsOf(src: Src): Attribute[];
  viewsOf(src: Src): CrmView[];
  member(id: Id | null | undefined): Member | undefined;
  level(src: Src): Level;
  /** the record from the cache, if loaded (non-reactive; useRecord is the reactive one) */
  peek(id: Id): CrmRecord | undefined;
  evalCtx(): EvalCtx;
  act: CrmActions;
}
/** Every change goes through here: applied at once, saved behind, put back with a toast if the save fails.
 *  Resolve with what was saved; reject with CrmError after the toast (callers rarely need to catch: use `void`). */
/** Saves that are one thing to whoever makes them: the rows of each object, and of each list. */
export interface OneChange { records?: { objectId: Id; rows: RecordPatch[]; source?: Source }[]; entries?: { listId: Id; rows: EntryPatch[] }[] }
export interface CrmActions {
  saveRecords(objectId: Id, rows: RecordPatch[], opts?: { undo?: boolean; source?: Source; quiet?: boolean }): Promise<CrmRecord[]>;
  /** Several saves, one ⌘Z (a paste, a card moved). It's there from the moment the change shows, takes back only what nobody has changed since,
   *  and is gone if the change isn't saved. `saved` never rejects (they've been told): "undone" is taken back before it was in.
   *  For a message with an Undo of its own: toast.action(message, "Undo", undo, { place }). */
  asOne(label: string, change: OneChange, ms?: number): { saved: Promise<"all" | "some" | "none" | "undone">; undo(): void; place: number };
  setValue(row: Row, attributeId: Id, value: Value | null): Promise<void>;   // an object's attribute or, on an entry, the list's
  deleteRecords(ids: Id[]): Promise<void>;
  mergeRecords(keepId: Id, dropId: Id, values: Values): Promise<CrmRecord>;
  saveEntries(listId: Id, rows: EntryPatch[]): Promise<CrmEntry[]>;
  deleteEntries(listId: Id, ids: Id[]): Promise<void>;
  /** model changes: run it, then the model reloads for everyone */
  model<T>(fn: (b: CrmBackend) => Promise<T>): Promise<T>;
  toggleFavorite(kind: "record" | "list" | "view" | "note" | "dashboard" | "workflow" | "sequence", refId: Id): Promise<void>;
}
// export function CrmProvider(props: { workspaceId: Id; backend: CrmBackend; children: ReactNode }): JSX
// export function useCrm(): Crm
// export function useRows(src: Src): { rows: Row[]; state: LoadState; loaded: number; retry(): void }          (records stream in; stable identity while unchanged)
// export function useRecord(id: Id | null): { record: CrmRecord | undefined; state: LoadState }
// export function useRecordNames(ids: Id[]): Map<Id, CrmRecord>       (loads the missing ones in one batch)
// export function useWaiting(ids: Id[]): number                        (how many of them are still on their way)
// export function useSide<T>(key: string, load: (b: CrmBackend) => Promise<T>, watch?: { recordId?: Id; what?: string }): { data: T | undefined; state: LoadState; error: string | null; reload(): void; set(fn: (d: T | undefined) => T | undefined): void }
// export function makeTestCrm(opts?): { Wrapper; backend }             (src/crm/data/testkit.tsx: a demo workspace for component tests)

/* ---------------- supabase/functions/_shared/crm/{values,filter,formula,time,report,strength}.ts (pure; shared with the server) ---------------- */
export interface EvalCtx {
  attrs: Map<Id, Attribute>; objects: Map<Id, CrmObject>;
  record(id: Id): CrmRecord | undefined;
  me: Id | null; now: Date; tz: string; currency: string;
  memberName(id: Id): string | undefined;
  listIdsOf?(recordId: Id): Id[];
  nextTask?(recordId: Id): string | null;                      // its day, or its title when it has none (what a filter or a sort reads)
  nextTaskOf?(recordId: Id): { title: string; dueDate: IsoDate | null } | null;   // both, to show
  was?(row: Row, attributeId: Id, optionIds: string[], from: Date | null, to: Date | null): boolean;
  stageSince?(row: Row, attributeId: Id): string | null;      // when the current status was set; null while its history loads (useCrm() redraws when it's in)
  /** total time a record has spent in these options, in ms; null while its history loads */
  stageTime?(row: Row, attributeId: Id, optionIds: string[]): number | null;
}
// values.ts:  isEmpty(v) · normalizeValue(attr, raw: unknown, ctx?): { ok: true; value: Value | null } | { ok: false; error: string }  (raw = typed text, a CSV cell, or a value)
//             formatValue(attr, v, ctx): string · compareValues(attr, a, b, ctx?): number · personName(text): NameValue · slugify(t, taken?) · currencyLabel · flagOf(country) · COUNTRIES
// filter.ts:  resolve(row, col: ColumnRef, ctx): Value | null · columnInfo(col, ctx): ColumnInfo | null · matches(row, filter, ctx): boolean · sortRows(rows, sorts, ctx): Row[]
//             forView(ctx): the same for drawing a saved view, where what's on an archived attribute counts as gone
//             groupRows(rows, col, ctx): RowGroup[] · calculate(rows, col, calc, ctx): Value | null · formatCalc(col, calc, v, ctx): string · calcsFor(type): Calc[] · opsFor(type, col?): FilterOp[] · OP_LABELS · describeCondition(c, ctx): string
// formula.ts: evaluateFormula(attr, row, ctx): Value | null · checkFormula(expr, attrs: Attribute[], ctx): { ok: true; output: AttrConfig["output"] } | { ok: false; error: string; at?: number } · FORMULA_DOCS
//             Attributes are written {slug}; list attributes too. if(cond, a, b), dateAdd(date, n, "days"), dateDiff, timeSpentIn({stage}, "Won"), a ?? b, + - * / ^ & comparisons, and/or/not, text, number and date functions.
// time.ts:    rangeBounds(range, now, tz): { from: Date; to: Date } · localDay(iso, tz) · bucketStart(iso, bucket, tz) · bucketLabel · parseWhen(text, now, tz): { date?: IsoDate; at?: IsoTime } | null · addTime(iso, n, unit, tz) · ago(iso, now, tz)
// report.ts:  runReport(report, data: { rows: Row[]; changes: Change[] }, ctx): ReportResult
export interface ColumnInfo { type: AttrType | "id" | "tasks" | "lists"; title: string; attr: Attribute | null; readOnly: boolean; multi: boolean; /** the time in a stage, where some stage has a target to be over */ timed?: true }
export interface RowGroup { key: string /* option id, value text, or "" for none */; label: string; color?: string; rows: Row[] }
export interface ReportResult {
  kind: "categories" | "series" | "funnel" | "number" | "table";
  categories: { key: string; label: string; color?: string }[];
  segments: { key: string; label: string; color?: string }[];     // one unnamed segment when there's no segmenting
  /** [segment][category] */
  values: (number | null)[][];
  previous?: (number | null)[] | null;                            // compare with the period before
  previousTotal?: number | null;                                  // `total`, for the whole of the period before
  total: number | null; incompleteLast?: boolean;                 // the last period isn't over yet
  /** on a chart of what's ahead by a date: what's dated before its first bar ("Dec 2026", or "today") */
  overdue?: { before: string; value: number | null; count: number; recordIds: Id[] };
  /** funnel: share reaching each stage, and from the one before */
  conversion?: { ofFirst: number; ofPrevious: number }[];
  /** the records behind each value, for click-through: [segment][category] */
  recordIds: Id[][][];
  format: { type: "number" | "currency" | "duration"; currency?: string; /** fractions: 0.2 is 20% */ percent?: boolean };
}

/* ---------------- kit/ (import from "../kit") ---------------- */
export interface ValueViewProps { col: ColumnRef; row: Row; /** how this view shows the column, over the attribute's own number or date style */ format?: ColumnFormat | null; /** in a table cell: one line, chips clip with +n */ compact?: boolean; onOpenRecord?(id: Id): void }
/** The editor for one attribute, in place: text-like ones are inputs, the rest open a picker anchored to `anchorRef`.
 *  onCommit(undefined move) closes; move tells a table where to go next. */
export interface ValueEditorProps { attr: Attribute; value: Value | null; recordId?: Id; initialText?: string; anchorRef?: RefObject<HTMLElement>; autoFocus?: boolean; onCommit(v: Value | null, move?: "down" | "right" | "left"): void; onCancel(): void }
export interface RecordPickerProps { objectIds: Id[]; multi?: boolean; value: Id[]; onChange(ids: Id[]): void; anchorRef: RefObject<HTMLElement>; open: boolean; onClose(): void; /** offers "Create “…”" */ allowCreate?: boolean; /** left out of the results: a record being merged can't be merged into itself */ exclude?: Id[] }
export interface MemberPickerProps { multi?: boolean; value: Id[]; onChange(ids: Id[]): void; anchorRef: RefObject<HTMLElement>; open: boolean; onClose(): void }
export interface ColumnPickerProps { src: Src; onPick(col: ColumnRef): void; anchorRef: RefObject<HTMLElement>; open: boolean; onClose(): void; filter?(info: ColumnInfo): boolean; /** offers "New attribute", and hands over what was typed to look for it */ onCreate?(typed?: string): void; /** the columns already on screen: ticked */ shown?: ColumnRef[]; /** "Time in stage" for each status */ since?: boolean }
export interface FilterEditorProps { src: Src; value: FilterGroup | null; onChange(f: FilterGroup | null): void; /** who "Current user" stands for here, when it isn't whoever is looking */ me?: string; /** offers "Time in stage" */ since?: boolean; /** how many rows match now */ matches?: number }
export interface SortEditorProps { src: Src; value: Sort[]; onChange(s: Sort[]): void }
export interface CrmPageProps { title: ReactNode; icon?: ReactNode; crumbs?: { label: string; to?: CrmRoute }[]; actions?: ReactNode; toolbar?: ReactNode; children: ReactNode; /** content scrolls inside the page (tables, boards) */ fill?: boolean }
/** Text with {{tokens}}: the "{" key and a button open the list. tokens: [{ token: "company.name", label: "Company › Name" }] */
export interface TokenFieldProps { value: string; /** the plain text; with `rich`, the same words as clean email HTML beside it */ onChange(text: string, html?: string): void; /** bold, italic, links and lists */ rich?: boolean; /** rich: the formatted words to show */ html?: string | null; /** look, don't type */ disabled?: boolean; tokens: { token: string; label: string; group?: string }[]; multiline?: boolean; placeholder?: string; label: string; rows?: number }
// kit exports: ValueView, ValueEditor, ValueField (label + editor for forms and side panels), RecordChip {id,onOpen?,size?}, RecordAvatar {record,size}, MemberChip {id,size?,nameless?},
//   OptionPill {option}, AttrIcon {type,size?}, ObjectIcon {icon,color,size?}, StrengthMeter {value}, RecordPicker, MemberPicker, ColumnPicker, FilterEditor, FilterChips, SortEditor,
//   CrmPage, TokenField, Menu {anchorRef,open,onClose,items: MenuItem[]}, Confirm (useConfirm(): (q: {title, body, action, danger?}) => Promise<boolean>), DatePicker, RelTime {iso}, Skeleton {rows?}, LevelPicker, IconPicker, ColorPicker, tokensFor(crm, objectId)
export interface MenuItem { id: string; label: string; icon?: string; hint?: string; danger?: boolean; disabled?: boolean; checked?: boolean; divider?: boolean; sub?: MenuItem[]; onSelect?(): void }

/* ---------------- shell/overlays.tsx: things any screen can open ---------------- */
export interface Overlays {
  openPalette(): void;
  /** the record beside the table or board (?peek= is not used; it's state), with previous/next through `siblings` */
  peekRecord(id: Id, siblings?: Id[], opts?: { /** as in a record's address: "notes", "tasks", "comments", "activity", a relationship's attribute id… */ tab?: string }): void; closePeek(): void;
  createRecord(q?: { objectId?: Id; values?: Values; listId?: Id; entryValues?: Values; onCreated?(r: CrmRecord): void }): void;
  compose(q?: { recordIds?: Id[]; to?: string[]; cc?: string[]; subject?: string; body?: string; threadId?: string | null; mailboxId?: Id; bcc?: string[]; html?: string | null; attachments?: MailFile[]; fromAddress?: string | null; /** pass this email on: its text is quoted and its files offered */ forward?: { interactionId: Id; messageId?: string } }): void;
  newTask(q?: { recordIds?: Id[]; title?: string }): void;
  newNote(q?: { recordId?: Id; /** and about these too */ linkedIds?: Id[]; interactionId?: Id; title?: string }): void;
  logCall(q?: { recordIds?: Id[] }): void;
  /** in the phone app: back from ringing somebody, how did it go? */
  askAboutCall(q: { recordId: Id; name: string; at: number; minutes: number }): void;
  /** in the phone app: a business card, read by the phone, into the form for a new person */
  scanCard(/** the one the phone has kept, from before it shut Kanbo */ left?: boolean): void;
  /** the log form for a call, a meeting, something else or one of the workspace's own kinds; `edit` changes one already logged */
  logActivity(q?: { recordIds?: Id[]; kind?: "call" | "meeting" | "other"; kindId?: Id; edit?: Interaction }): void;
  /** one meeting, call or activity: who's coming, the link, the place, the records it's on */
  openMeeting(interactionId: Id): void;
  /** Ask, beside the page. Without a context it takes the page's own (askAbout). */
  openAsk(q?: { question?: string; context?: AskContext; chatId?: Id }): void;
  /** a page says what it shows, so Ask knows what "this" is; null when it goes */
  askAbout(context: AskContext | null): void;
  openDuplicates(objectId: Id): void;
  addToList(recordIds: Id[], objectId: Id): void;
  runWorkflow(q: { recordIds?: Id[]; entryIds?: Id[]; src: Src }): void;
  enroll(recordIds: Id[]): void;
  mergeRecords(a: Id, b?: Id): void;
  celebrate(): void;
}
// export function useOverlays(): Overlays
/* The overlay components, each lazily loaded by overlays.tsx from its owner:
   views/record/RecordPeek.tsx      RecordPeek      { id, siblings, onClose, onNavigate(id) }
   views/record/CreateRecord.tsx    CreateRecord    { objectId?, values?, listId?, entryValues?, onClose, onCreated? }
   views/record/MergeRecords.tsx    MergeRecords    { a, b?, onClose }
   views/record/NewTask.tsx         NewTask         { recordIds, title?, onClose }
   views/record/NewNote.tsx         NewNote         { recordId?, interactionId?, title?, onClose }
   views/record/LogCall.tsx         LogCall         { recordIds, onClose }
   views/record/LogCall.tsx         LogCall also takes  { kind?, kindId?, edit? } (logActivity)
   views/record/MeetingSheet.tsx    MeetingSheet    { id, onClose }
   views/record/DuplicatesSheet.tsx DuplicatesSheet { objectId, onClose }
   views/ask/AskPanel.tsx           AskPanel        { context?, question?, chatId?, onClose }
   views/record/RecordPeek.tsx      RecordPeek also takes  { tab? }: open there; a new value while open moves to it
   views/lists/AddToList.tsx        AddToList       { recordIds, objectId, onClose }
   views/email/Composer.tsx         Composer        { recordIds?, to?, cc?, subject?, body?, threadId?, mailboxId?, onClose }
   views/sequences/EnrollDialog.tsx EnrollDialog    { recordIds, sequenceId?, onClose }
   views/workflows/RunWorkflow.tsx  RunWorkflow     { recordIds?, entryIds?, src, onClose }
   and the pages (default route props = the CrmRoute they handle, as { route }):
   views/home/HomePage.tsx HomePage · views/home/NotificationsPage.tsx NotificationsPage · views/table/CollectionPage.tsx CollectionPage (objects AND lists)
   views/record/RecordPage.tsx RecordPage · views/record/TasksPage.tsx TasksPage · views/record/NotesPage.tsx NotesPage · views/record/CallsPage.tsx CallsPage
   views/email/EmailsPage.tsx EmailsPage · views/sequences/SequencesPage.tsx SequencesPage · views/workflows/WorkflowsPage.tsx WorkflowsPage
   views/reports/ReportsPage.tsx ReportsPage · views/ask/AskPage.tsx AskPage · views/settings/SettingsPage.tsx SettingsPage · views/import/ImportPage.tsx ImportPage
   views/campaigns/CampaignsPage.tsx CampaignsPage (its tabs are chunks of their own)
   shared pieces: views/settings/AttributeDialog.tsx AttributeDialog { src, attribute?, onClose, onSaved? } · views/lists/CreateList.tsx CreateList { objectId?, onClose }
   views/email/ThreadView.tsx ThreadView { interaction, onReply } · views/email/RecordEmails.tsx RecordEmails { recordId } · views/settings/ExportDialog.tsx ExportDialog { src, view?, rows?, onClose } */
export type { CrmFile, FilterOp, RecordTab, ViewConfig };
