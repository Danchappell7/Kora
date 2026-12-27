// ============================================================
// KANBO CRM — what the engine (values, filter, formula, time, report,
// strength) needs to know and gives back. Structurally the same as the
// types in src/crm/contracts.ts, which the server can't import: every
// extra field here is optional, so the app's own EvalCtx always fits.
// ============================================================
import type { Attribute, AttrType, CrmObject, CrmRecord, Id, Row } from "./types.ts";

export interface EvalCtx {
  attrs: Map<Id, Attribute>; objects: Map<Id, CrmObject>;
  record(id: Id): CrmRecord | undefined;
  me: Id | null; now: Date; tz: string; currency: string;
  memberName(id: Id): string | undefined;
  listIdsOf?(recordId: Id): Id[];
  nextTask?(recordId: Id): string | null;
  /** what that next open task is, and when it's due, for a cell to show */
  nextTaskOf?(recordId: Id): { title: string; dueDate: string | null } | null;
  was?(row: Row, attributeId: Id, optionIds: string[], from: Date | null, to: Date | null): boolean;
  /** when the current status was set */
  stageSince?(row: Row, attributeId: Id): string | null;

  // ---- optional extras (the engine copes without them) ----
  /** total time a record has spent in these options, in ms: exact timeSpentIn() (historyIndex() in report.ts makes one) */
  stageTime?(row: Row, attributeId: Id, optionIds: string[]): number | null;
  /** a list's name, for describing filters */
  listName?(id: Id): string | undefined;
  /** the team, so typed names and addresses find a teammate */
  members?: Iterable<{ id: Id; name: string; email: string }>;
  /** this record was looked for, and it isn't there for them: not one still on its way, or that no answer came for */
  closed?(id: Id): boolean;
  /** the record a typed name means, for relationship cells in an import or a paste */
  findRecord?(text: string, objectIds: Id[]): Id | null | undefined;
  /** ISO country a phone number without a country code belongs to (default "GB") */
  country?: string;
  /** a view is being drawn, where what's on an archived attribute counts as gone: filter.ts forView() makes one */
  view?: boolean;
}
/** normalizeValue works with as much of the context as the caller has. */
export type NormalizeCtx = Partial<EvalCtx>;
export type Normalized<T> = { ok: true; value: T } | { ok: false; error: string };

export type ColumnType = AttrType | "id" | "tasks" | "lists";
/** `viaTarget`: read through a link, but the value itself could be changed on the linked record: filter.ts targetOf says where.
 *  `timed`: the time in a stage, where some stage has a target to be over. */
export interface ColumnInfo { type: ColumnType; title: string; attr: Attribute | null; readOnly: boolean; multi: boolean; viaTarget?: true; timed?: true }
export interface RowGroup { key: string /* option id, value text, or "" for none */; label: string; color?: string; rows: Row[] }

export interface ReportResult {
  kind: "categories" | "series" | "funnel" | "number" | "table";
  categories: { key: string; label: string; color?: string }[];
  segments: { key: string; label: string; color?: string }[];
  /** [segment][category] */
  values: (number | null)[][];
  previous?: (number | null)[] | null;
  /** the same figure as `total`, for the whole of the period before (a month against a shorter one: every day of it) */
  previousTotal?: number | null;
  total: number | null; incompleteLast?: boolean;
  /** on a chart of what's ahead by a date: what's dated before its first bar ("Dec 2026", or "today"), so it isn't left out unsaid */
  overdue?: { before: string; value: number | null; count: number; recordIds: Id[] };
  conversion?: { ofFirst: number; ofPrevious: number }[];
  recordIds: Id[][][];
  /** duration values are in milliseconds (time.ts formatDuration shows them) */
  format: { type: "number" | "currency" | "duration"; currency?: string; /** the numbers are fractions: 0.2 is 20% */ percent?: boolean };
}
