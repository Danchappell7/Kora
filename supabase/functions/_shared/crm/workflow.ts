// ============================================================
// KANBO CRM — workflows. Pure: the editor draws from TRIGGERS and BLOCKS,
// the demo and the `crm` function run graphs with the same interpreter.
//
//   TRIGGERS, BLOCKS      what each one is, its settings, outcomes and outputs
//   validateGraph         problems, each on its block ("trigger" for the trigger)
//   tokensAt              the values a step can use, for the token picker
//   resolveTokens         {{trigger.record.name}}, {{steps.<block id>.text}}
//   nextRun               a schedule's next time
//   runGraph              runs a graph against ports
//
// A run remembers only its steps. Picking up after a delay (or a crash)
// walks the graph again using the recorded steps, then carries on, so there
// is no other state to go wrong. A step that changes something outside is
// written down before it starts: if Kanbo stops in the middle, it's reported
// and not done twice.
// ============================================================
import { isComplete, matches } from "./filter.ts";
import { sinceOf } from "./types.ts";
import { checkFormula, evaluateFormula } from "./formula.ts";
import { addBusinessDays, addDays, isTimeZone, parseTime, wallToUtc, weekdayOf, zonedParts } from "./sequence.ts";
import {
  entryRef, isEntryRef, isRecordRef, listTokens, lookup, plainText, recordRef, renderTokens, renderTokensForm, renderTokensJson, renderTokensUrl, splitPath, walk, wholeToken, written,
  type EntryRef, type Found, type RecordRef, type Token, type TokenCtx, type TokenScope,
} from "./tokens.ts";
import type {
  ActivityKind, Attribute, BlockType, CrmList, CrmObject, CrmRecord, FilterGroup, Condition, Id, IsoTime, KindAttr, Row, RunField, TriggerType, Value, Values, WorkflowBlock, WorkflowGraph, WorkflowRun,
} from "./types.ts";
import { compareValues, formatNumber, formatValue, isEmpty, normalizeValue, readWhen } from "./values.ts";

export { entryRef, isEntryRef, isRecordRef, recordRef };
export type { EntryRef, RecordRef, TokenCtx };

/* ============================================================ the catalogue */

/** How the editor draws a setting. Text-like kinds take {{tokens}}. */
export type FieldKind =
  | "text" | "textarea" | "number" | "toggle" | "select"
  | "object" | "list" | "attribute"            // ids from the model; an attribute belongs to `of`
  | "options"                                    // option ids of the attribute named by `of`
  | "filter"                                     // a FilterGroup over `of`
  | "conditions"                                 // Compare[]: values compared with values
  | "values"                                     // Record<attribute id, value or text with tokens> for `of`
  | "record" | "records"                         // a token for one record, or for several
  | "members"                                    // (user id | token)[]
  | "mailbox" | "sequence"
  | "date"                                       // a token or a date typed out
  | "keyvalue"                                   // { key, value }[]
  | "cases"                                      // SwitchCase[]
  | "labels"                                     // { title, description? }[]
  | "formula" | "time" | "timezone" | "weekdays"
  | "choices"                                    // { id, label }[]: an approval's answers, each a way out
  | "questions"                                  // RunField[]: asked when someone presses Run
  | "date_from"                                  // { attributeId, days } | null: a date on the record named by `of`, and days after (−: before)
  | "activity_kind"                              // an ActivityKind's id
  | "project"                                    // one of Kanbo's own projects (backend.taskProjects); empty: the CRM's
  | "webhook_url";                               // shows the address (backend.webhookUrl); nothing is stored

export interface ConfigField {
  key: string; label: string; kind: FieldKind; required: boolean; help: string;
  placeholder?: string; default?: unknown;
  options?: { value: string; label: string }[];
  /** the setting (or token) that says which object or list this one is about: "objectId", "listId", "record", "attributeId" */
  of?: string;
  /** shown only when another setting has one of these values */
  when?: { key: string; is: unknown[] };
}
export type OutputKind = "text" | "number" | "boolean" | "date" | "record" | "records" | "entry" | "entries" | "user" | "json";
export interface OutputField { key: string; label: string; kind: OutputKind }
export interface Outcome { id: string; label: string }
export interface BlockSpec {
  type: BlockType; title: string; description: string; group: BlockGroup; icon: string;
  fields: ConfigField[]; outcomes: Outcome[]; outputs: OutputField[];
  /** it changes something outside the run, so it's never repeated after an interruption */
  effect: boolean;
}
export interface TriggerSpec {
  type: TriggerType; title: string; description: string; group: "Records" | "Lists" | "Activity" | "Other"; icon: string;
  fields: ConfigField[]; outputs: OutputField[];
}
export const BLOCK_GROUPS = ["Conditions", "Timing", "Records", "Lists", "Tasks and notes", "Messages", "AI and enrichment", "Values", "Connect"] as const;
export type BlockGroup = typeof BLOCK_GROUPS[number];

export type CompareOp = "is" | "is_not" | "contains" | "not_contains" | "starts_with" | "gt" | "gte" | "lt" | "lte" | "empty" | "not_empty";
export const COMPARE_LABELS: Record<CompareOp, string> = {
  is: "is", is_not: "is not", contains: "contains", not_contains: "doesn't contain", starts_with: "starts with",
  gt: "is more than", gte: "is at least", lt: "is less than", lte: "is at most", empty: "is empty", not_empty: "isn't empty",
};
export interface Compare { left: string; op: CompareOp; right?: string }
export interface SwitchCase { id: string; label: string; op: CompareOp; value: string }
export interface Schedule { every: "hour" | "day" | "week" | "month"; time?: string; weekdays?: number[] /* 1 Monday … 7 Sunday */; day?: number /* 1-31; past a month's end is its last day */; timezone?: string }

type FieldMore = Partial<Omit<ConfigField, "key" | "label" | "kind">>;
const f = (key: string, label: string, kind: FieldKind, more: FieldMore = {}): ConfigField => ({ key, label, kind, required: false, help: "", ...more });
const need = (key: string, label: string, kind: FieldKind, more: FieldMore = {}): ConfigField => f(key, label, kind, { required: true, ...more });
const o = (key: string, label: string, kind: OutputKind): OutputField => ({ key, label, kind });
const NEXT: Outcome[] = [{ id: "next", label: "Then" }];
/** What follows a step with paths of its own, once the one that was taken has ended. */
const AFTER: Outcome = { id: "next", label: "Afterwards" };
/** Steps that take one of several paths. (A loop repeats its path, and has its own way of carrying on.) */
const FORKS = new Set<BlockType>(["if", "switch", "approval"]);

const OBJECT = need("objectId", "Object", "object");
const LIST = need("listId", "List", "list");
const ONLY_IF = (of: string) => f("filter", "Only when", "filter", { of, help: "Leave empty for every one." });
const RECORD = need("record", "Record", "record", { default: "{{trigger.record}}", help: "The record from the trigger, or from an earlier step." });
const CHECKS: ConfigField[] = [
  need("check", "Check", "select", { default: "record", options: [{ value: "record", label: "A record" }, { value: "value", label: "Values" }] }),
  need("record", "Record", "record", { default: "{{trigger.record}}", when: { key: "check", is: ["record"] } }),
  need("filter", "Conditions", "filter", { of: "record", when: { key: "check", is: ["record"] } }),
  need("conditions", "Conditions", "conditions", { when: { key: "check", is: ["value"] }, help: "Compare values from earlier steps." }),
  f("join", "Match", "select", { default: "and", options: [{ value: "and", label: "All of them" }, { value: "or", label: "Any of them" }], when: { key: "check", is: ["value"] } }),
];
const UNITS = [{ value: "minute", label: "Minutes" }, { value: "hour", label: "Hours" }, { value: "day", label: "Days" }, { value: "week", label: "Weeks" }];

const YES_NO = [{ value: "", label: "Leave as it is" }, { value: "yes", label: "Done" }, { value: "no", label: "Not done" }];
export const TASK_DUE = [{ value: "", label: "Any time" }, { value: "overdue", label: "Overdue" }, { value: "today", label: "Today" }, { value: "week", label: "In the next 7 days" }, { value: "none", label: "No date" }];
const T_RECORD = o("record", "Record", "record"), T_ENTRY = o("entry", "List entry", "entry"), T_ACTOR = o("actor", "Who did it", "json"), T_AT = o("at", "When", "date");

export const TRIGGERS: Record<TriggerType, TriggerSpec> = {
  record_created: { type: "record_created", title: "Record created", description: "When a new record is added, by hand, import or email.", group: "Records", icon: "plus", fields: [OBJECT, ONLY_IF("objectId")], outputs: [T_RECORD, T_ACTOR, T_AT] },
  record_updated: { type: "record_updated", title: "Record updated", description: "When any value on a record changes.", group: "Records", icon: "pen", fields: [OBJECT, ONLY_IF("objectId")], outputs: [T_RECORD, T_ACTOR, T_AT] },
  value_changed: {
    type: "value_changed", title: "Value changed", description: "When one attribute changes, or reaches a value you choose.", group: "Records", icon: "sliders",
    fields: [OBJECT, need("attributeId", "Attribute", "attribute", { of: "objectId" }), f("to", "Changes to", "options", { of: "attributeId", help: "Leave empty for any change." }), ONLY_IF("objectId")],
    outputs: [T_RECORD, o("old", "Value before", "text"), o("new", "Value now", "text"), T_ACTOR, T_AT],
  },
  record_action: { type: "record_action", title: "Run from a record", description: "Someone picks it from a record's menu, or runs it on a selection.", group: "Records", icon: "play", fields: [OBJECT], outputs: [T_RECORD, T_ACTOR, T_AT] },
  entry_added: { type: "entry_added", title: "Added to a list", description: "When a record joins a list.", group: "Lists", icon: "list", fields: [LIST, ONLY_IF("listId")], outputs: [T_ENTRY, T_RECORD, T_ACTOR, T_AT] },
  entry_updated: {
    type: "entry_updated", title: "List entry updated", description: "When a list's own value changes on an entry.", group: "Lists", icon: "pen",
    fields: [LIST, f("attributeId", "Attribute", "attribute", { of: "listId", help: "Leave empty for any of them." }), f("to", "Changes to", "options", { of: "attributeId", help: "Leave empty for any change." }), ONLY_IF("listId")],
    outputs: [T_ENTRY, T_RECORD, o("old", "Value before", "text"), o("new", "Value now", "text"), T_ACTOR, T_AT],
  },
  entry_action: { type: "entry_action", title: "Run from a list", description: "Someone runs it on entries in a list.", group: "Lists", icon: "play", fields: [LIST], outputs: [T_ENTRY, T_RECORD, T_ACTOR, T_AT] },
  note_created: { type: "note_created", title: "Note added", description: "When a note is written on a record.", group: "Activity", icon: "notes", fields: [f("objectId", "On", "object", { help: "Leave empty for any object." })], outputs: [T_RECORD, o("title", "Note title", "text"), o("text", "Note text", "text"), T_ACTOR, T_AT] },
  task_created: { type: "task_created", title: "Task created", description: "When a task is added to a record.", group: "Activity", icon: "tasks", fields: [f("objectId", "On", "object", { help: "Leave empty for any object." })], outputs: [T_RECORD, o("title", "Task title", "text"), o("due", "Due date", "date"), T_ACTOR, T_AT] },
  call_logged: { type: "call_logged", title: "Call logged", description: "When a call is logged on a record.", group: "Activity", icon: "message", fields: [f("objectId", "On", "object", { help: "Leave empty for any object." })], outputs: [T_RECORD, o("title", "Call title", "text"), o("outcome", "Outcome", "text"), o("text", "Call notes", "text"), T_ACTOR, T_AT] },
  activity_logged: {
    type: "activity_logged", title: "Activity logged", description: "When someone logs a meeting or an activity by hand, of any kind or one you choose.", group: "Activity", icon: "pulse",
    fields: [f("kindId", "Kind", "activity_kind", { help: "Leave empty for any kind." }), f("objectId", "On", "object", { help: "Leave empty for any object." })],
    outputs: [T_RECORD, o("title", "Title", "text"), o("text", "Notes", "text"), o("kind", "Kind of activity", "text"), T_ACTOR, T_AT],
  },
  webhook: { type: "webhook", title: "Webhook received", description: "When another app sends data to this workflow's address.", group: "Other", icon: "link", fields: [f("url", "Address", "webhook_url", { help: "Send JSON here with POST. Keep the address private: anyone with it can start this workflow." })], outputs: [o("body", "Data received", "json"), o("query", "Address parameters", "json"), T_AT] },
  manual: { type: "manual", title: "Run by hand", description: "Someone presses Run. Nothing else starts it.", group: "Other", icon: "play", fields: [f("questions", "Ask first", "questions", { help: "Up to 10 questions for whoever presses Run. Steps can use the answers." })], outputs: [T_RECORD, T_ACTOR, T_AT] },
  schedule: {
    type: "schedule", title: "On a schedule", description: "Every hour, day, week or month.", group: "Other", icon: "clock",
    fields: [
      need("every", "Every", "select", { default: "day", options: [{ value: "hour", label: "Hour" }, { value: "day", label: "Day" }, { value: "week", label: "Week" }, { value: "month", label: "Month" }] }),
      f("weekdays", "On", "weekdays", { default: [1, 2, 3, 4, 5], when: { key: "every", is: ["week"] } }),
      f("day", "Day of the month", "number", { default: 1, when: { key: "every", is: ["month"] }, help: "31 means the last day in shorter months." }),
      f("time", "At", "time", { default: "09:00", help: "Every hour runs at this many minutes past." }),
      f("timezone", "Time zone", "timezone", { default: "Europe/London" }),
    ],
    outputs: [T_AT],
  },
};

type Spec = Omit<BlockSpec, "type" | "effect" | "outcomes" | "outputs"> & { effect?: boolean; outcomes?: Outcome[]; outputs?: OutputField[] };
const B: Record<BlockType, Spec> = {
  filter: { title: "Only continue if", description: "Stops the run here unless the conditions are met. Inside a loop, it skips to the next one.", group: "Conditions", icon: "filter", fields: CHECKS },
  if: { title: "If / else", description: "One path when the conditions are met, another when they aren't. Steps under Afterwards run either way.", group: "Conditions", icon: "branch", fields: CHECKS, outcomes: [{ id: "yes", label: "Yes" }, { id: "no", label: "No" }, AFTER], outputs: [o("result", "Conditions met", "boolean")] },
  switch: { title: "Switch", description: "A path for each value. The first case that fits wins. Steps under Afterwards run whichever it was.", group: "Conditions", icon: "layers", fields: [need("value", "Value to check", "text", { placeholder: "{{trigger.new}}" }), need("cases", "Cases", "cases")], outcomes: [{ id: "default", label: "Anything else" }, AFTER], outputs: [o("label", "Case that fitted", "text")] },
  loop: { title: "Loop", description: "Repeats the steps inside for each item, one after another.", group: "Conditions", icon: "refresh", fields: [need("items", "Items", "records", { help: "Records or entries from an earlier step, or a list from a webhook." }), f("limit", "At most", "number", { default: 100, help: "Up to 250. A run stops after 2,500 steps in all." })], outcomes: [{ id: "each", label: "For each one" }, AFTER], outputs: [o("item", "Current item", "record"), o("index", "Item number", "number"), o("count", "How many", "number")] },
  delay: { title: "Wait", description: "Pauses for a while, then carries on.", group: "Timing", icon: "hourglass", fields: [need("amount", "Wait", "number", { default: 1 }), need("unit", "Unit", "select", { default: "day", options: UNITS }), f("businessDays", "Count working days only", "toggle", { default: false, when: { key: "unit", is: ["day"] } })], outputs: [o("at", "Carried on at", "date")] },
  delay_until: { title: "Wait until", description: "Pauses until a date, like the day before a deal should close.", group: "Timing", icon: "clock", fields: [need("at", "Until", "date", { placeholder: "{{trigger.record.close_date}}" }), f("offsetDays", "Days before (−) or after", "number", { default: 0 }), f("time", "At", "time", { default: "09:00" }), f("timezone", "Time zone", "timezone", { default: "Europe/London" })], outputs: [o("at", "Carried on at", "date")] },

  create_record: { title: "Create record", description: "Adds a new record with the values you set.", group: "Records", icon: "plus", fields: [OBJECT, need("values", "Values", "values", { of: "objectId" })], outputs: [o("record", "New record", "record")], effect: true },
  update_record: { title: "Update record", description: "Changes values on a record.", group: "Records", icon: "pen", fields: [RECORD, need("values", "Values", "values", { of: "record" }), f("mode", "Where several values are allowed", "select", { default: "replace", options: [{ value: "replace", label: "Replace them" }, { value: "add", label: "Add to them" }, { value: "remove", label: "Take away from them" }] })], outputs: [o("record", "Record", "record")] },
  upsert_record: { title: "Create or update record", description: "Updates the record that matches, or creates it.", group: "Records", icon: "refresh", fields: [OBJECT, need("matchId", "Match on", "attribute", { of: "objectId", help: "A unique attribute, like email addresses or domains." }), need("values", "Values", "values", { of: "objectId", help: "Include the attribute you match on." })], outputs: [o("record", "Record", "record"), o("created", "Was it new", "boolean")] },
  find_records: { title: "Find records", description: "Looks up records that fit your conditions.", group: "Records", icon: "search", fields: [OBJECT, f("filter", "Conditions", "filter", { of: "objectId" }), f("limit", "At most", "number", { default: 25, help: "Up to 250." })], outputs: [o("records", "Records", "records"), o("first", "First record", "record"), o("count", "How many", "number"), o("total", "How many fit in all", "number")] },

  add_to_list: { title: "Add to list", description: "Puts a record in a list.", group: "Lists", icon: "list", fields: [LIST, RECORD, f("values", "Values in the list", "values", { of: "listId" }), f("once", "Skip if it's already there", "toggle", { default: true })], outputs: [o("entry", "List entry", "entry"), o("added", "Was it added", "boolean")], effect: true },
  update_entry: { title: "Update list entry", description: "Changes a list's own values for a record.", group: "Lists", icon: "pen", fields: [LIST, need("record", "Record or entry", "record", { default: "{{trigger.entry}}" }), need("values", "Values", "values", { of: "listId" })], outputs: [o("entry", "List entry", "entry")] },
  remove_from_list: { title: "Remove from list", description: "Takes a record out of a list. The record itself stays.", group: "Lists", icon: "archive", fields: [LIST, RECORD], outputs: [o("count", "Entries removed", "number")] },
  find_entries: { title: "Find list entries", description: "Looks up entries in a list that fit your conditions.", group: "Lists", icon: "search", fields: [LIST, f("filter", "Conditions", "filter", { of: "listId" }), f("limit", "At most", "number", { default: 25, help: "Up to 250." })], outputs: [o("entries", "Entries", "entries"), o("first", "First entry", "entry"), o("count", "How many", "number"), o("total", "How many fit in all", "number")] },

  create_task: { title: "Create task", description: "Adds a task for someone, linked to the record. It shows in their My tasks too.", group: "Tasks and notes", icon: "tasks", fields: [need("title", "Task", "text", { placeholder: "Follow up with {{trigger.record.name}}" }), f("record", "On", "record", { default: "{{trigger.record}}" }), f("assignee", "For", "members", { help: "A person, or a value like the record's owner." }), f("dueDays", "Due in (days)", "number", { help: "0 is today. Leave empty for no date." }), f("dueFrom", "Or from a date on the record", "date_from", { of: "record", help: "Like 3 days before the close date. Used instead of the number of days." }), f("projectId", "Project", "project", { help: "Leave empty to keep it with the CRM's tasks. In another project, everyone who can see that project sees it. Either way it shows on the record." })], outputs: [o("task", "Task ID", "text"), o("title", "Task title", "text"), o("due", "Due date", "date")], effect: true },
  update_task: {
    title: "Update task", description: "Changes a task from an earlier step: its title, date, who has it, or whether it's done.", group: "Tasks and notes", icon: "pen",
    fields: [need("taskId", "Task", "text", { placeholder: "{{steps.….task}}" }), f("title", "New title", "text"), f("dueDate", "New due date", "date"), f("assigneeId", "Give it to", "members", { help: "One person." }), f("done", "Done", "select", { default: "", options: YES_NO })],
    outputs: [o("task", "Task ID", "text"), o("title", "Task title", "text"), o("due", "Due date", "date")], effect: true,
  },
  find_tasks: {
    title: "Find tasks", description: "Looks up tasks on records, by person and date.", group: "Tasks and notes", icon: "search",
    fields: [f("recordId", "On", "record", { help: "Leave empty for any record." }), f("assigneeId", "For", "members", { help: "One person. Leave empty for anyone." }), f("due", "Due", "select", { default: "", options: TASK_DUE }), f("done", "Finished ones", "toggle", { default: false }), f("limit", "At most", "number", { default: 25, help: "Up to 100." })],
    outputs: [o("tasks", "Tasks", "json"), o("count", "How many", "number")],
  },
  complete_task: { title: "Complete task", description: "Ticks off a task from an earlier step, or every open task on a record.", group: "Tasks and notes", icon: "check", fields: [need("which", "Which", "select", { default: "task", options: [{ value: "task", label: "One task" }, { value: "record", label: "Every open task on a record" }] }), need("task", "Task", "text", { placeholder: "{{steps.….task}}", when: { key: "which", is: ["task"] } }), need("record", "Record", "record", { default: "{{trigger.record}}", when: { key: "which", is: ["record"] } })], outputs: [o("count", "Tasks completed", "number")] },
  create_note: { title: "Create note", description: "Writes a note on a record.", group: "Tasks and notes", icon: "notes", fields: [RECORD, need("title", "Title", "text"), f("body", "Note", "textarea")], outputs: [o("note", "Note ID", "text")], effect: true },
  log_activity: { title: "Log activity", description: "Records a call or another activity on the timeline.", group: "Tasks and notes", icon: "pulse", fields: [RECORD, need("kind", "Kind", "select", { default: "other", options: [{ value: "call", label: "Call" }, { value: "other", label: "Other activity" }] }), need("title", "Title", "text"), f("body", "Details", "textarea"), f("outcome", "Outcome", "text", { when: { key: "kind", is: ["call"] } })], outputs: [o("activity", "Activity ID", "text")], effect: true },

  notify: { title: "Notify people", description: "Sends a notification in Kanbo.", group: "Messages", icon: "bell", fields: [need("to", "Who", "members"), need("title", "Title", "text"), f("body", "Message", "textarea"), f("record", "Links to", "record", { default: "{{trigger.record}}" })], outputs: [o("count", "People told", "number")], effect: true },
  email_team: {
    title: "Email the team", description: "Sends an email from Kanbo to people on your team. It doesn't use anyone's mailbox.", group: "Messages", icon: "mail",
    fields: [need("userIds", "To", "members", { help: "Up to 20 people on your team." }), need("subject", "Subject", "text"), need("body", "Message", "textarea")], outputs: [o("sent", "Emails sent", "number")], effect: true,
  },
  approval: {
    title: "Ask someone", description: "Asks a question and waits for an answer. Each answer has its own path. Steps under Afterwards run whatever the answer.", group: "Messages", icon: "reply",
    fields: [need("question", "Question", "textarea", { placeholder: "Approve {{trigger.record.name}}?" }), need("choices", "Answers", "choices", { default: [{ id: "yes", label: "Approve" }, { id: "no", label: "Decline" }] }), need("askIds", "Who to ask", "members", { help: "Up to 10 people. The first answer counts." }), need("waitDays", "Wait for up to (days)", "number", { default: 7, help: "Up to 30. After that it takes the No answer path." })],
    outcomes: [{ id: "timeout", label: "No answer" }, AFTER], outputs: [o("answer", "Answer", "text"), o("by", "Who answered", "user"), o("name", "Their name", "text")],
  },
  send_email: { title: "Send email", description: "Puts one email from a connected mailbox in the outbox. Emails from workflows go one at a time, at least 5 minutes apart, so this one may wait a while for its turn.", group: "Messages", icon: "mail", fields: [need("mailboxId", "From", "mailbox"), need("to", "To", "text", { default: "{{trigger.record.email_addresses}}" }), f("cc", "Cc", "text"), need("subject", "Subject", "text"), need("body", "Message", "textarea"), f("record", "On", "record", { default: "{{trigger.record}}" }), f("unsubscribe", "Add an unsubscribe line", "toggle", { default: false })], outputs: [o("email", "Email ID", "text"), o("to", "Addressed to", "text")], effect: true },
  enroll: { title: "Enrol in sequence", description: "Starts a sequence for a person, unless they've unsubscribed or are already in it.", group: "Messages", icon: "send", fields: [need("sequenceId", "Sequence", "sequence"), RECORD, need("mailboxId", "From", "mailbox")], outputs: [o("enrolled", "Was it started", "boolean"), o("reason", "Why not", "text")], effect: true },
  exit_sequence: { title: "Stop sequence", description: "Takes a person out of a sequence, or all of them.", group: "Messages", icon: "x", fields: [RECORD, f("sequenceId", "Sequence", "sequence", { help: "Leave empty for every sequence they're in." })], outputs: [o("count", "Sequences stopped", "number")] },
  slack_message: { title: "Post to Slack", description: "Posts to the channel connected in Kanbo's settings.", group: "Messages", icon: "message", fields: [need("text", "Message", "textarea")], outputs: [], effect: true },
  celebrate: { title: "Celebrate", description: "Confetti for the team the next time they look, with a short message.", group: "Messages", icon: "star", fields: [need("message", "Message", "text", { placeholder: "{{trigger.record.name}} is won!" }), f("to", "Who", "members", { help: "Leave empty for the whole team." }), f("record", "Links to", "record", { default: "{{trigger.record}}" })], outputs: [], effect: true },

  ai_prompt: { title: "Ask AI", description: "Writes or works something out from your instructions.", group: "AI and enrichment", icon: "sparkles", fields: [need("prompt", "Instructions", "textarea", { placeholder: "Write one friendly line about what {{trigger.record.name}} does." }), f("record", "Read this record", "record", { default: "{{trigger.record}}" }), f("output", "Answer as", "select", { default: "text", options: [{ value: "text", label: "Text" }, { value: "number", label: "A number" }, { value: "boolean", label: "Yes or no" }] })], outputs: [o("text", "Answer", "text"), o("value", "Answer as a value", "json")] },
  ai_classify: { title: "Sort with AI", description: "Picks which of your labels fits best.", group: "AI and enrichment", icon: "sparkles", fields: [need("input", "What to sort", "textarea", { placeholder: "{{trigger.text}}" }), need("labels", "Labels", "labels"), f("record", "Read this record too", "record"), f("prompt", "Guidance", "textarea")], outputs: [o("label", "Label", "text"), o("reason", "Why", "text")] },
  ai_summarize: { title: "Summarise with AI", description: "A short summary of a record, or of any text.", group: "AI and enrichment", icon: "sparkles", fields: [need("what", "Summarise", "select", { default: "record", options: [{ value: "record", label: "A record" }, { value: "text", label: "Text" }] }), need("record", "Record", "record", { default: "{{trigger.record}}", when: { key: "what", is: ["record"] } }), need("text", "Text", "textarea", { when: { key: "what", is: ["text"] } })], outputs: [o("text", "Summary", "text")] },
  web_research: {
    title: "Research on the web", description: "Answers a question about a company or person from public web pages, with its sources.", group: "AI and enrichment", icon: "search",
    fields: [need("recordId", "About", "record", { default: "{{trigger.record}}", help: "Only its name and web address are sent, with your question." }), need("question", "Question", "textarea", { placeholder: "Have they raised money in the last year?" })],
    outputs: [o("text", "Answer", "text"), o("sources", "Sources", "json"), o("links", "Source links", "text")],
  },
  enrich: { title: "Enrich record", description: "Fills empty details from the company's own website.", group: "AI and enrichment", icon: "zap", fields: [RECORD], outputs: [o("record", "Record", "record"), o("found", "Found something", "boolean")] },

  formula: { title: "Work out a value", description: "A formula over a record's attributes and earlier values.", group: "Values", icon: "command", fields: [need("expr", "Formula", "formula", { placeholder: "{value} * 0.2" }), f("record", "Record", "record", { default: "{{trigger.record}}" }), need("output", "Gives", "select", { default: "number", options: [{ value: "number", label: "A number" }, { value: "text", label: "Text" }, { value: "date", label: "A date" }, { value: "checkbox", label: "Yes or no" }] })], outputs: [o("value", "Result", "json")] },
  adjust_time: { title: "Move a date", description: "Adds or takes away time from a date.", group: "Values", icon: "calendar", fields: [need("at", "Date", "date", { default: "{{trigger.at}}" }), need("amount", "By", "number", { default: 1, help: "Use a minus to go back." }), need("unit", "Unit", "select", { default: "day", options: [...UNITS, { value: "month", label: "Months" }] }), f("timezone", "Time zone", "timezone", { default: "Europe/London" })], outputs: [o("at", "Date and time", "date"), o("date", "Date", "date")] },
  aggregate: { title: "Add up records", description: "Counts records, or adds up, averages or compares one of their values.", group: "Values", icon: "chart", fields: [need("records", "Records", "records"), need("fn", "Work out", "select", { default: "count", options: [{ value: "count", label: "How many" }, { value: "sum", label: "Total" }, { value: "avg", label: "Average" }, { value: "min", label: "Smallest" }, { value: "max", label: "Largest" }] }), need("attributeId", "Of", "attribute", { of: "records", when: { key: "fn", is: ["sum", "avg", "min", "max"] } })], outputs: [o("value", "Result", "number"), o("text", "Result, as it reads", "text")] },
  random: { title: "Random", description: "A random number, or one record picked from several.", group: "Values", icon: "circle", fields: [need("pick", "Pick", "select", { default: "number", options: [{ value: "number", label: "A number" }, { value: "item", label: "One of several records" }] }), need("min", "From", "number", { default: 1, when: { key: "pick", is: ["number"] } }), need("max", "To", "number", { default: 100, when: { key: "pick", is: ["number"] } }), need("records", "Records", "records", { when: { key: "pick", is: ["item"] } })], outputs: [o("value", "Number", "number"), o("item", "Record", "record")] },
  round_robin: { title: "Take turns", description: "Picks the next person in turn, so new work is shared out evenly.", group: "Values", icon: "users", fields: [need("members", "Between", "members")], outputs: [o("user", "Person", "user"), o("name", "Their name", "text")] },

  http_request: { title: "Call a web address", description: "Sends a request to another service and reads the answer. If the service refuses (it answers with 400 or above), the step fails.", group: "Connect", icon: "link", fields: [need("method", "Method", "select", { default: "GET", options: ["GET", "POST", "PUT", "PATCH", "DELETE"].map((m) => ({ value: m, label: m })) }), need("url", "Address", "text", { placeholder: "https://api.example.com/v1/…", help: "https only, and public addresses only." }), f("headers", "Headers", "keyvalue", { help: "Values are kept hidden once saved, and only sent to this address. One with a value from an earlier step in it isn't hidden." }), f("body", "Body", "textarea", { when: { key: "method", is: ["POST", "PUT", "PATCH", "DELETE"] }, help: "JSON, unless you add a Content-Type header that says otherwise. Put quotes round a value to send it as words. Without them it goes as data: 42000, true, or a list." }), f("retries", "Try again if it fails", "number", { default: 2, help: "Up to 3 more times, for busy or unreachable services." })], outputs: [o("status", "Status", "number"), o("json", "Answer (JSON)", "json"), o("body", "Answer (text)", "text")], effect: true },
  parse_json: { title: "Read JSON", description: "Turns text into data you can pick values from.", group: "Connect", icon: "copy", fields: [need("text", "JSON", "textarea"), f("path", "Only this part", "text", { placeholder: "data.items" })], outputs: [o("value", "Data", "json")] },
};
export const BLOCKS: Record<BlockType, BlockSpec> = Object.fromEntries(
  (Object.keys(B) as BlockType[]).map((type) => [type, { effect: false, outcomes: NEXT, outputs: [], ...B[type], type }]),
) as unknown as Record<BlockType, BlockSpec>;
export const TRIGGER_TYPES = Object.keys(TRIGGERS) as TriggerType[];
export const BLOCK_TYPES = Object.keys(BLOCKS) as BlockType[];

/** The settings a new trigger or block starts with. */
export function defaultConfig(type: BlockType | TriggerType): Record<string, unknown> {
  const spec = (BLOCKS as Record<string, { fields: ConfigField[] }>)[type] ?? (TRIGGERS as Record<string, { fields: ConfigField[] }>)[type];
  return Object.fromEntries((spec?.fields ?? []).filter((x) => x.default !== undefined).map((x) => [x.key, structuredClone(x.default)]));
}
export const newBlock = (type: BlockType, id: string): WorkflowBlock => ({ id, type, config: defaultConfig(type), next: {} });
/** A block's paths, as it's set up: a switch has one per case; "error" shows once "carry on if this fails" is on. */
export function outcomesOf(b: WorkflowBlock): Outcome[] {
  const spec = BLOCKS[b.type];
  if (!spec) return NEXT;
  const base = b.type === "switch" ? [...casesOf(b).map((c) => ({ id: c.id, label: c.label || c.value || "Case" })), ...spec.outcomes]
    : b.type === "approval" ? [...choicesOf(b).map((c) => ({ id: c.id, label: c.label || "Answer" })), ...spec.outcomes] : spec.outcomes;
  return b.continueOnError ? [...base, { id: "error", label: "If it fails" }] : base;
}
/** what an answer or a case may be called: each is a way out of its step, and these have a meaning of their own */
const RESERVED = new Set(["error", "waiting", "started", "stop", "each", "next"]);
const badWays = (all: { id?: unknown }[], more: string): boolean => new Set(all.map((x) => x.id)).size < all.length || all.some((x) => x.id === more || RESERVED.has(String(x.id)));
const casesOf = (b: WorkflowBlock): SwitchCase[] => (Array.isArray(b.config.cases) ? b.config.cases as SwitchCase[] : []).filter((c) => !!c && typeof c.id === "string");
/** An approval's answers. */
export const choicesOf = (b: WorkflowBlock): { id: string; label: string }[] => (Array.isArray(b.config.choices) ? b.config.choices as { id: string; label: string }[] : []).filter((c) => !!c && typeof c.id === "string" && !!c.id);
/** What whoever presses Run is asked first. */
export const questionsOf = (g: WorkflowGraph): RunField[] => (g.trigger?.type === "manual" && Array.isArray(g.trigger.config.questions) ? g.trigger.config.questions as RunField[] : []).filter((q) => !!q && typeof q.id === "string" && !!q.id);
export const blockTitle = (b: WorkflowBlock): string => b.title?.trim() || BLOCKS[b.type]?.title || "Step";

/* ============================================================ the model, for checking and for tokens */

/** What a graph is checked against. Boot (backend.ts) fits it as it is. */
export interface WorkflowModel {
  objects: CrmObject[]; attributes: Attribute[]; lists: CrmList[];
  sequences?: { id: Id; name: string; published?: unknown }[];
  mailboxes?: { id: Id; address: string }[];
  members?: { id: Id; name: string }[];
  activityKinds?: ActivityKind[];
  /** Kanbo's projects this person can add tasks to */
  projects?: { id: Id; name: string }[];
}
export interface TokenOption { token: string; label: string; group: string; kind: OutputKind }
interface Typed { kind: OutputKind; objectId?: Id; listId?: Id; attr?: Attribute }

/** The blocks run before this one, nearest last, with the way out taken from each. */
export function pathTo(graph: WorkflowGraph, blockId: string): { block: WorkflowBlock; outcome: string }[] | null {
  const seen = new Set<string>();
  const go = (id: string | null, trail: { block: WorkflowBlock; outcome: string }[]): { block: WorkflowBlock; outcome: string }[] | null => {
    if (!id || seen.has(id)) return null;
    if (id === blockId) return trail;
    seen.add(id);
    const b = graph.blocks[id];
    if (!b) return null;
    for (const [outcome, next] of Object.entries(b.next)) { const got = go(next, [...trail, { block: b, outcome }]); if (got) return got; }
    return null;
  };
  return go(graph.first, []);
}

const triggerObject = (g: WorkflowGraph, m: WorkflowModel): Typed => {
  const listId = typeof g.trigger.config.listId === "string" ? g.trigger.config.listId : undefined;
  const list = listId ? m.lists.find((l) => l.id === listId) : undefined;
  const objectId = list?.objectId ?? (typeof g.trigger.config.objectId === "string" ? g.trigger.config.objectId : undefined);
  return { kind: "record", objectId, listId };
};

/** What an output holds: for a record or entry, of which object and list. */
function typeOfOutput(g: WorkflowGraph, blockId: string, key: string, m: WorkflowModel, depth = 0): Typed | null {
  if (depth > 20) return null;
  if (blockId === "trigger") {
    const out = TRIGGERS[g.trigger.type]?.outputs.find((x) => x.key === key);
    if (!out) return null;
    const t = triggerObject(g, m);
    if (out.kind === "record") return { kind: "record", objectId: t.objectId };
    if (out.kind === "entry") return { kind: "entry", objectId: t.objectId, listId: t.listId };
    return { kind: out.kind };
  }
  const b = g.blocks[blockId];
  const out = b && BLOCKS[b.type]?.outputs.find((x) => x.key === key);
  if (!b || !out) return null;
  if (!["record", "records", "entry", "entries"].includes(out.kind)) return { kind: out.kind };
  const c = b.config;
  if (b.type === "loop" || b.type === "random") {
    const from = tokenType(g, String(c[b.type === "loop" ? "items" : "records"] ?? ""), m, depth + 1);
    if (!from) return { kind: "json" };
    return { ...from, kind: from.kind === "entries" ? "entry" : from.kind === "records" ? "record" : "json" };
  }
  if (typeof c.listId === "string") return { kind: out.kind, listId: c.listId, objectId: m.lists.find((l) => l.id === c.listId)?.objectId };
  if (typeof c.objectId === "string") return { kind: out.kind, objectId: c.objectId };
  const rec = tokenType(g, String(c.record ?? ""), m, depth + 1);
  return { kind: out.kind, objectId: rec?.objectId };
}
/** What a whole token gives: used for a filter's object, a step's attributes, and checking. */
export function tokenType(g: WorkflowGraph, text: string, m: WorkflowModel, depth = 0): Typed | null {
  const t = wholeToken(text);
  if (!t) return null;
  const parts = splitPath(t.path);
  const isStep = parts[0] === "steps";
  if (parts[0] === "answers") { const q = questionsOf(g).find((x) => x.id === parts[1]); return q && parts.length === 2 ? { kind: KIND_OF[q.type] ?? "text" } : null; }
  if (parts[0] === "activity") {
    if (g.trigger.type !== "activity_logged" || parts[1] !== "values" || parts.length !== 3) return null;
    if (!m.activityKinds) return { kind: "text" };
    const a = kindAttrs(g, m).find((x) => x.id === parts[2]);
    return a ? { kind: KIND_OF[a.type] ?? "text" } : null;
  }
  if (parts[0] !== "trigger" && !isStep) return null;
  const at = isStep ? typeOfOutput(g, parts[1] ?? "", parts[2] ?? "", m, depth) : typeOfOutput(g, "trigger", parts[1] ?? "", m, depth);
  return at ? typeAlong(at, parts.slice(isStep ? 3 : 2), m) : null;
}
function typeAlong(at: Typed, rest: string[], m: WorkflowModel): Typed | null {
  if (!rest.length) return at;
  const [head, ...more] = rest;
  if (at.kind === "json") return { kind: "json" };
  if (at.kind === "records" || at.kind === "entries") {
    if (head === "count" || head === "length") return more.length ? null : { kind: "number" };
    const one: Typed = { ...at, kind: at.kind === "records" ? "record" : "entry" };
    return typeAlong(one, /^(first|last|\d+)$/.test(head) ? more : rest, m);
  }
  if (at.kind !== "record" && at.kind !== "entry") return null;
  if (at.kind === "entry" && (head === "record" || head === "parent")) return typeAlong({ kind: "record", objectId: at.objectId }, more, m);
  if (!at.objectId) return { kind: "json" };                       // any object: it can't be checked here
  const attr = (at.kind === "entry" ? m.attributes.find((a) => a.listId === at.listId && a.slug === head && !a.archived) : undefined)
    ?? m.attributes.find((a) => a.objectId === at.objectId && a.slug === head && !a.archived);
  if (attr) {
    if (attr.type === "record") {
      const next: Typed = { kind: attr.multi ? "records" : "record", objectId: attr.config.objects?.[0], attr };
      return typeAlong(next, more, m);
    }
    if (more.length && !["name", "location", "user", "interaction"].includes(attr.type)) return null;
    return { kind: kindOf(attr), attr };
  }
  return SHORTCUTS.includes(head) && !more.length ? { kind: head.endsWith("_at") ? "date" : "text" } : null;
}
const KIND_OF: Record<string, OutputKind> = { number: "number", date: "date", checkbox: "boolean", user: "user" };
/** The attributes an activity that starts this may have: its kind's, or every kind's. */
const kindAttrs = (g: WorkflowGraph, m: WorkflowModel): KindAttr[] => (m.activityKinds ?? []).filter((k) => (g.trigger.config.kindId ? k.id === g.trigger.config.kindId : !k.archived)).flatMap((k) => k.attributes ?? []);
const SHORTCUTS = ["first_name", "last_name", "full_name", "name", "email", "phone", "domain", "id", "record_id", "entry_id", "url", "created_at", "updated_at"];
const kindOf = (a: Attribute): OutputKind =>
  a.type === "number" || a.type === "currency" || a.type === "rating" ? "number" : a.type === "checkbox" ? "boolean" : a.type === "date" || a.type === "timestamp" ? "date" : a.type === "user" ? "user" : "text";

/** Every value a step can use, in the order the steps run: for TokenField's list and the record pickers. */
export function tokensAt(graph: WorkflowGraph, blockId: string, model: WorkflowModel): TokenOption[] {
  const out: TokenOption[] = [];
  const add = (root: string, group: string, field: OutputField, type: Typed | null) => {
    const kind = type?.kind ?? field.kind;
    out.push({ token: `${root}.${field.key}`, label: field.label, group, kind });
    if ((kind === "record" || kind === "entry") && type?.objectId) expand(`${root}.${field.key}`, field.label, group, type, 0);
  };
  const expand = (base: string, label: string, group: string, t: Typed, depth: number) => {
    // (a link to nothing but what's switched off, or isn't theirs to open, isn't offered: Crm.attrsOf)
    const leads = (a: Attribute) => a.type !== "record" || !a.config.objects?.length || model.objects.some((o) => o.enabled !== false && a.config.objects!.includes(o.id));
    const attrs = model.attributes.filter((a) => !a.archived && (a.objectId === t.objectId || (t.kind === "entry" && a.listId === t.listId)) && leads(a)).sort((a, b) => a.position - b.position);
    for (const a of attrs) {
      if (a.type === "record" && a.multi && depth > 0) continue;
      out.push({ token: `${base}.${a.slug}`, label: `${label} › ${a.title}`, group, kind: a.type === "record" ? (a.multi ? "records" : "record") : kindOf(a) });
      if (a.type === "name") for (const [s, l] of [["first", "First name"], ["last", "Last name"]]) out.push({ token: `${base}.${a.slug}.${s}`, label: `${label} › ${l}`, group, kind: "text" });
      if (a.type === "record" && !a.multi && depth === 0 && a.config.objects?.length === 1) expand(`${base}.${a.slug}`, `${label} › ${a.title}`, group, { kind: "record", objectId: a.config.objects[0] }, 1);
    }
    out.push({ token: `${base}.url`, label: `${label} › Link`, group, kind: "text" });
  };
  const t = TRIGGERS[graph.trigger.type];
  for (const x of t?.outputs ?? []) {
    if (x.key === "record" && graph.trigger.type === "manual") { out.push({ token: "trigger.record", label: x.label, group: "Trigger", kind: "record" }); continue; }
    if (x.key === "actor") { out.push({ token: "trigger.actor.name", label: x.label, group: "Trigger", kind: "text" }, { token: "trigger.actor.id", label: `${x.label} (person)`, group: "Trigger", kind: "user" }); continue; }
    add("trigger", "Trigger", x, typeOfOutput(graph, "trigger", x.key, model));
  }
  for (const q of questionsOf(graph)) out.push({ token: `answers.${q.id}`, label: q.label || "Question", group: "Answers", kind: KIND_OF[q.type] ?? "text" });
  if (graph.trigger.type === "activity_logged") for (const a of kindAttrs(graph, model)) out.push({ token: `activity.values.${a.id}`, label: a.title, group: "Activity", kind: KIND_OF[a.type] ?? "text" });
  for (const { block, outcome } of pathTo(graph, blockId) ?? []) {
    for (const x of BLOCKS[block.type]?.outputs ?? []) {
      if (block.type === "loop" && x.key !== "count" && outcome !== "each") continue;
      add(`steps.${block.id}`, blockTitle(block), x, typeOfOutput(graph, block.id, x.key, model));
    }
    if (outcome === "error") out.push({ token: `steps.${block.id}.error`, label: "What went wrong", group: blockTitle(block), kind: "text" });
  }
  return out;
}

export interface WorkflowProblem { blockId: string /* "trigger" for the trigger */; field: string | null; message: string }
const MAX_BLOCKS = 150;
/** A step's settings as they'll run: untouched ones at their default, hidden ones left out. */
function inUse(fields: ConfigField[], config: Record<string, unknown> | undefined): Record<string, unknown> {
  const all = Object.fromEntries(fields.map((x) => [x.key, config?.[x.key] ?? x.default]));
  return Object.fromEntries(fields.filter((x) => all[x.key] !== undefined && (!x.when || x.when.is.includes(all[x.when.key]))).map((x) => [x.key, all[x.key]]));
}
const blank = (v: unknown) => v === undefined || v === null || (typeof v === "string" && !v.trim()) || (Array.isArray(v) && !v.length) || (typeof v === "object" && !Array.isArray(v) && !Object.keys(v as object).length);

const plainObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
/** A graph someone else wrote (the app's own always is one), with its parts where they should be: a step without settings or ways out has none. */
export function wellFormed(g: WorkflowGraph): WorkflowGraph {
  const t = plainObj(g?.trigger) ? g.trigger : {} as WorkflowGraph["trigger"];
  return {
    trigger: { ...t, config: plainObj(t.config) ? t.config : {} }, first: typeof g?.first === "string" && g.first ? g.first : null,
    blocks: Object.fromEntries(Object.entries(plainObj(g?.blocks) ? g.blocks : {}).flatMap(([id, b]) => (plainObj(b) ? [[id, { ...b, id, config: plainObj(b.config) ? b.config : {}, next: plainObj(b.next) ? b.next : {} } as WorkflowBlock]] : []))),
  };
}

/** What's wrong with a graph, block by block. [] when it can be published. */
export function validateGraph(given: WorkflowGraph, model: WorkflowModel): WorkflowProblem[] {
  const graph = wellFormed(given);
  const out: WorkflowProblem[] = [];
  const say = (blockId: string, message: string, field: string | null = null) => { out.push({ blockId, field, message }); };
  const trigger = TRIGGERS[graph.trigger?.type];
  if (!trigger) { say("trigger", "Choose what starts this workflow."); return out; }
  const start = inUse(trigger.fields, graph.trigger.config);
  checkFields("trigger", trigger.fields, start);
  if (graph.trigger.type === "schedule") {
    const c = start;
    if (c.every === "week" && blank(c.weekdays)) say("trigger", "Choose at least one day.", "weekdays");
    if (c.time !== undefined && parseTime(c.time) === null) say("trigger", "Choose a time, like 09:00.", "time");
  }
  if (graph.trigger.type === "manual") {
    const qs = Array.isArray(start.questions) ? start.questions as Partial<RunField>[] : [];
    if (qs.length > 10) say("trigger", "Ask up to 10 questions.", "questions");
    if (qs.some((q) => !q || !/^[\w-]{1,60}$/.test(String(q.id ?? "")) || blank(q.label))) say("trigger", "Give every question some words.", "questions");
    else if (new Set(qs.map((q) => q.id)).size < qs.length) say("trigger", "Two questions have the same ID. Delete one and add it again.", "questions");
    if (qs.some((q) => q?.type === "select" && !(q.options ?? []).filter((x) => !blank(x?.title)).length)) say("trigger", "Give every choice question something to choose from.", "questions");
  }
  checkFilter("trigger", trigger.fields, start);
  if (!graph.first) say("trigger", "Add a first step.");
  const reached = new Map<string, number>();
  const visit = (id: string | null | undefined, from: string, depth: number) => {
    if (!id) return;
    const b = graph.blocks[id];
    if (!b) { say(from, "A step it leads to is missing. Delete the link or add the step again."); return; }
    reached.set(id, (reached.get(id) ?? 0) + 1);
    if (reached.get(id)! > 1) { if (reached.get(id) === 2) say(id, "Two steps lead here. Each step can follow only one other. For one that runs whichever path was taken, use Afterwards."); return; }
    checkBlock(b, depth);
    for (const [outcome, next] of Object.entries(b.next)) visit(next, b.id, depth + (b.type === "loop" && outcome === "each" ? 1 : 0));
  };
  visit(graph.first, "trigger", 0);
  if (reached.size > MAX_BLOCKS) say("trigger", `A workflow can have up to ${MAX_BLOCKS} steps.`);
  return out;

  function checkBlock(block: WorkflowBlock, depth: number) {
    const spec = BLOCKS[block.type];
    if (!spec) { say(block.id, "Kanbo doesn't know this step. Delete it and add another."); return; }
    const b: WorkflowBlock = { ...block, config: inUse(spec.fields, block.config) };
    // "the trigger's record" is only offered by default: when this trigger has none, it was never chosen
    for (const x of spec.fields) if (typeof x.default === "string" && b.config[x.key] === x.default && wholeToken(x.default) && !tokenType(graph, x.default, model)) delete b.config[x.key];
    checkFields(b.id, spec.fields, b.config);
    checkFilter(b.id, spec.fields, b.config);
    checkKind(b);
    if (b.type === "approval") {
      const cs = Array.isArray(b.config.choices) ? b.config.choices as { id?: unknown; label?: unknown }[] : [];
      if (cs.length && (cs.length < 2 || cs.length > 10)) say(b.id, "Give between 2 and 10 answers.", "choices");
      else if (cs.some((c) => blank(c?.label) || !/^[\w-]{1,60}$/.test(String(c?.id ?? "")))) say(b.id, "Give every answer some words.", "choices");
      else if (badWays(cs, "timeout")) say(b.id, "Two answers have the same ID. Delete one and add it again.", "choices");
      if (String(b.config.question ?? "").length > 500) say(b.id, "Keep the question under 500 characters.", "question");
      if (Array.isArray(b.config.askIds) && b.config.askIds.length > 10) say(b.id, "Ask up to 10 people.", "askIds");
      const n = Number(b.config.waitDays);
      if (!blank(b.config.waitDays) && !wholeToken(b.config.waitDays) && !(n > 0 && n <= 30)) say(b.id, "Wait for between 1 and 30 days.", "waitDays");
    }
    if (b.type === "web_research" && listTokens(String(b.config.question ?? "")).length) say(b.id, "Type the question itself. Values from a record or an earlier step aren't sent to the web.", "question");
    if (b.type === "email_team" && Array.isArray(b.config.userIds) && b.config.userIds.length > 20) say(b.id, "Email up to 20 people.", "userIds");
    if (b.type === "update_task" && ["title", "dueDate", "assigneeId", "done"].every((k) => blank(b.config[k]))) say(b.id, "Choose something to change on the task.", "title");
    if (b.type === "create_task" && !blank(b.config.dueFrom)) {
      const { attributeId, days } = b.config.dueFrom as { attributeId?: unknown; days?: unknown }, a = model.attributes.find((x) => x.id === attributeId && !x.archived);
      if (!a || (a.type !== "date" && a.type !== "timestamp")) say(b.id, "Choose the date to count from.", "dueFrom");
      else if (!blank(days) && !(Math.abs(Number(days)) <= 3650)) say(b.id, "Choose a number of days.", "dueFrom");
    }
    if (b.type === "loop" && depth >= 3) say(b.id, "Loops can go three deep.");
    if (b.type === "switch" && (badWays(casesOf(b), "default") || casesOf(b).some((c) => !/^[\w-]{1,60}$/.test(c.id)))) say(b.id, "Two cases have the same ID. Delete one and add it again.", "cases");
    if (b.type === "switch") casesOf(b).forEach((c, i) => { if (blank(c.value) && c.op !== "empty" && c.op !== "not_empty") say(b.id, `Case ${i + 1} needs a value.`, "cases"); });
    if ((b.type === "if" || b.type === "filter") && b.config.check === "value") {
      for (const c of (Array.isArray(b.config.conditions) ? b.config.conditions as Compare[] : [])) if (blank(c?.left) || (blank(c?.right) && c?.op !== "empty" && c?.op !== "not_empty")) { say(b.id, "Finish every condition.", "conditions"); break; }
    }
    if (b.type === "http_request" && typeof b.config.url === "string" && b.config.url.trim() && !/^\s*(https:\/\/|\{\{)/i.test(b.config.url)) say(b.id, "The address must start with https://.", "url");
    if (b.type === "delay") { const n = Number(b.config.amount); if (!blank(b.config.amount) && !wholeToken(b.config.amount) && !(n > 0 && n <= 1000)) say(b.id, "Wait for between 1 and 1,000.", "amount"); }
    if (b.type === "formula" && typeof b.config.expr === "string" && b.config.expr.trim() && !listTokens(b.config.expr).length) {
      const t = tokenType(graph, String(b.config.record ?? ""), model);
      const attrs = model.attributes.filter((a) => !a.archived && a.objectId === t?.objectId);
      if (t?.objectId) {
        const got = checkFormula(b.config.expr, attrs, checkCtx(model));
        if (!got.ok) say(b.id, got.error, "expr");
      }
    }
    if (b.type === "create_record" || b.type === "upsert_record") {
      const values = (b.config.values ?? {}) as Record<string, unknown>;
      for (const a of model.attributes) if (b.type === "create_record" && a.objectId === b.config.objectId && a.required && !a.archived && blank(values[a.id]) && isEmpty(a.defaultValue as Value | null)) say(b.id, `${a.title} is required.`, "values");
      if (b.type === "upsert_record" && typeof b.config.matchId === "string" && blank(values[b.config.matchId])) say(b.id, "Give a value to the attribute you match on.", "values");
    }
    // tokens must come from the trigger or a step on the way here
    const before = pathTo(graph, b.id) ?? [];
    const steps = new Map(before.map((p) => [p.block.id, p]));
    const seen = new Set<string>();
    for (const t of tokensIn(b.config)) {
      if (seen.has(t.path)) continue;
      seen.add(t.path);
      const parts = splitPath(t.path);
      if (parts[0] === "steps") {
        const p = steps.get(parts[1] ?? "");
        if (!p) {
          const x = graph.blocks[parts[1] ?? ""], fork = x && (pathTo(graph, x.id) ?? []).find((q) => FORKS.has(q.block.type) && q.outcome !== "next" && steps.get(q.block.id)?.outcome === "next");
          say(b.id, fork ? `It uses a value from "${blockTitle(x)}", which only runs on one path of "${blockTitle(fork.block)}".` : "It uses a value from a step that doesn't run before it."); continue;
        }
        if (parts[2] === "error") continue;
        if (p.block.type === "loop" && p.outcome !== "each" && parts[2] !== "count") { say(b.id, `It uses an item from "${blockTitle(p.block)}", which has already finished here.`); continue; }
      } else if (!["trigger", "run", "answers", "activity"].includes(parts[0])) { say(b.id, `Kanbo doesn't know {{${t.path}}}.`); continue; }
      if (parts[0] === "run") continue;
      if (parts[0] === "trigger" && (parts[1] === "actor" || parts[1] === "body" || parts[1] === "query")) continue;
      if (!tokenType(graph, `{{${t.path}}}`, model)) say(b.id, `{{${t.path}}} isn't there any more. Choose the value again.`);
    }
  }
  /** a condition that isn't finished is skipped when it runs, so everything would pass */
  function checkFilter(id: string, fields: ConfigField[], config: Record<string, unknown>) {
    for (const x of fields) {
      if (x.kind !== "filter" || (x.when && !x.when.is.includes(config[x.when.key]))) continue;
      const all = conditionsIn(config[x.key] as FilterGroup | null | undefined);
      if (all.some((c) => sinceOf(c.col?.attr ?? "") !== null)) say(id, "Time in a stage can't be checked in a workflow. Use a list or a report for it.", x.key);
      else if (all.some((c) => !tokensIn([c.value, c.range]).length && !isComplete(c, checkCtx(model)))) say(id, "Finish every condition.", x.key);
    }
  }
  /** a record of the wrong kind for the list or sequence it's given to */
  function checkKind(b: WorkflowBlock) {
    const want = b.type === "enroll" || b.type === "exit_sequence" ? model.objects.find((x) => x.slug === "people" && x.kind === "standard") : typeof b.config.listId === "string" ? model.objects.find((x) => x.id === model.lists.find((l) => l.id === b.config.listId)?.objectId) : undefined;
    if (!want || typeof b.config.record !== "string") return;
    const got = tokenType(graph, b.config.record, model);
    if (got?.objectId && got.objectId !== want.id) say(b.id, b.type === "enroll" || b.type === "exit_sequence" ? "A sequence is for people. Choose a person." : `That list is for ${want.plural.toLowerCase()}. Choose one of those.`, "record");
  }
  function checkFields(id: string, fields: ConfigField[], config: Record<string, unknown>) {
    for (const x of fields) {
      if (x.when && !x.when.is.includes(config[x.when.key])) continue;
      const v = config[x.key];
      if (blank(v)) { if (x.required) say(id, `${x.label} is missing.`, x.key); continue; }
      if (x.kind === "object" && !model.objects.some((y) => y.id === v)) say(id, `${x.label}: that object isn't there any more.`, x.key);
      if (x.kind === "list" && !model.lists.some((y) => y.id === v && !y.archived)) say(id, `${x.label}: that list isn't there any more.`, x.key);
      if (x.kind === "attribute" && !model.attributes.some((y) => y.id === v && !y.archived)) say(id, `${x.label}: that attribute isn't there any more.`, x.key);
      if (x.kind === "sequence" && model.sequences) { const s = model.sequences.find((y) => y.id === v); if (!s) say(id, "That sequence isn't there any more.", x.key); else if (!s.published) say(id, `Publish "${s.name}" first.`, x.key); }
      if (x.kind === "mailbox" && model.mailboxes && !model.mailboxes.some((y) => y.id === v)) say(id, "That mailbox isn't connected any more.", x.key);
      if (x.kind === "timezone" && !isTimeZone(v)) say(id, "Choose a time zone.", x.key);
      if (x.kind === "labels" && (!Array.isArray(v) || v.filter((l) => typeof l?.title === "string" && l.title.trim()).length < 2)) say(id, "Add at least two labels.", x.key);
      if (x.kind === "values") for (const [k, given] of Object.entries(v as Record<string, unknown>)) {
        const a = model.attributes.find((y) => y.id === k && !y.archived);
        if (!a) { say(id, "It sets an attribute that isn't there any more.", x.key); break; }
        if (blank(given)) { say(id, `Fill in ${a.title}, or take it out. To empty it, choose "Clear it instead".`, x.key); break; }
      }
      if (x.kind === "activity_kind" && model.activityKinds && !model.activityKinds.some((y) => y.id === v)) say(id, "That kind of activity isn't there any more.", x.key);
      if (x.kind === "project" && model.projects && !model.projects.some((y) => y.id === v)) say(id, "You can't add tasks to that project, or it isn't there any more. Choose another.", x.key);
    }
  }
}
/** steps whose answer may be another one each time, whatever they're asked about */
const FRESH = new Set<BlockType>(["ai_prompt", "ai_summarize", "web_research", "http_request", "random", "round_robin", "create_record", "create_task", "create_note", "log_activity"]);
/** Whether a step does the very thing that starts its workflow, so that it could go round and round: one more of the same, or a value that's new
 *  each time. (One that's always the same settles by itself: saving it again changes nothing.) With a condition on the trigger, or on the way to
 *  the step, that's been seen to. */
export function goesRound(given: WorkflowGraph, id: string, m: WorkflowModel): boolean {
  const g = wellFormed(given), b = g.blocks[id], spec = b && BLOCKS[b.type], t = g.trigger.config, way = pathTo(g, id);
  if (!spec || !way || conditionsIn(t.filter as FilterGroup | null).length || way.some((p) => p.block.type === "filter" || p.block.type === "approval" || (FORKS.has(p.block.type) && p.outcome !== "next"))) return false;
  const c = inUse(spec.fields, b.config), on = tokenType(g, String(c.record ?? ""), m)?.objectId, same = !t.objectId || on === t.objectId;
  const fresh = (v: unknown, slug: string | undefined, deep = 0): boolean => deep < 20 && tokensIn(v).some((x) => {
    const [root, what, key] = splitPath(x.path), s = root === "steps" ? g.blocks[what ?? ""] : undefined;
    if (s) return FRESH.has(s.type) || (s.type === "formula" && String(s.config.expr ?? "").includes(`{${slug}}`)) || fresh(s.config, slug, deep + 1);
    if (root === "run" || (root === "trigger" && (what === "at" || what === "old"))) return true;
    return root === "trigger" && deep === 0 && !wholeToken(v) && (what === "new" || ((what === "record" || what === "entry") && key === slug));       // its own value and a bit more
  });
  const moves = (only?: unknown, but?: unknown) => Object.entries(plainObj(c.values) ? c.values : {}).some(([k, v]) => k !== but && (!only || k === only) && fresh(v, m.attributes.find((a) => a.id === k)?.slug));
  switch (g.trigger.type) {
    case "record_created": return (b.type === "create_record" || b.type === "upsert_record") && c.objectId === t.objectId;
    case "record_updated": case "value_changed": return (b.type === "update_record" && on === t.objectId && moves(t.attributeId)) || (b.type === "upsert_record" && c.objectId === t.objectId && moves(t.attributeId, c.matchId));
    case "entry_added": return b.type === "add_to_list" && c.listId === t.listId && (c.once === false || g.blocks[splitPath(wholeToken(c.record)?.path ?? "")[1] ?? ""]?.type === "create_record");
    case "entry_updated": return b.type === "update_entry" && c.listId === t.listId && moves(t.attributeId);
    case "note_created": return b.type === "create_note" && same;
    case "task_created": return b.type === "create_task" && same;
    case "call_logged": return b.type === "log_activity" && c.kind === "call" && same;
    case "activity_logged": return b.type === "log_activity" && c.kind !== "call" && !t.kindId && same;
    default: return false;
  }
}
const conditionsIn = (g: FilterGroup | null | undefined): Condition[] => (g?.items ?? []).flatMap((n) => ("items" in n ? conditionsIn(n) : [n]));
function tokensIn(v: unknown, depth = 0): Token[] {
  if (depth > 8 || v === null || v === undefined) return [];
  if (typeof v === "string") return listTokens(v);
  if (Array.isArray(v)) return v.flatMap((x) => tokensIn(x, depth + 1));
  if (typeof v === "object") return Object.values(v).flatMap((x) => tokensIn(x, depth + 1));
  return [];
}
function checkCtx(m: WorkflowModel): TokenCtx {
  return { attrs: new Map(m.attributes.map((a) => [a.id, a])), objects: new Map(m.objects.map((x) => [x.id, x])), record: () => undefined, me: null, now: new Date(), tz: "Europe/London", currency: "GBP", memberName: (id: Id) => m.members?.find((x) => x.id === id)?.name } as TokenCtx;
}

/* ============================================================ values */

/** Fill tokens anywhere inside a value. A string that is one whole token becomes the value itself (a record, a number); mixed text becomes text. */
export function resolveTokens(value: unknown, scope: TokenScope): unknown {
  if (typeof value === "string") {
    const whole = wholeToken(value);
    if (!whole || whole.formats) return value.includes("{{") ? renderTokens(value, scope).text : value;
    const got = lookup(whole.path, scope);
    return got ? got.raw : whole.fallback ?? null;
  }
  if (Array.isArray(value)) return value.map((v) => resolveTokens(v, scope));
  if (value && typeof value === "object" && !isRecordRef(value) && !isEntryRef(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, resolveTokens(v, scope)]));
  return value;
}

const isPerson = (v: unknown): v is { id: string; name: string } => !!v && typeof v === "object" && Object.keys(v).length === 2 && typeof (v as { id?: unknown }).id === "string" && typeof (v as { name?: unknown }).name === "string";
/** References as the ids an attribute stores. */
const idsOf = (v: unknown): unknown => {
  if (isEntryRef(v) || isRecordRef(v)) return v.$record;
  if (isPerson(v)) return v.id;
  if (Array.isArray(v)) return v.map(idsOf);
  return v;
};
/** One attribute's value from what was typed or a token: the raw value first, then the text people see. */
export function valueFor(attr: Attribute, input: unknown, scope: TokenScope): Value | null {
  const whole = wholeToken(input);
  const tries: unknown[] = [];
  if (whole) {
    const got: Found | undefined = lookup(whole.path, scope);
    if (!got) { if (!whole.fallback) return null; tries.push(whole.fallback); }
    else tries.push(...(whole.formats && typeof got.raw === "string" ? [written(got, whole.formats, scope.ctx)] : []), idsOf(got.raw), got.text, plainText(got.raw));
  } else tries.push(typeof input === "string" ? renderTokens(input, attr.type === "text" ? { ...scope, spoken: true } : scope).text : idsOf(resolveTokens(input, scope)));
  let error = "";
  for (const raw of tries) {
    if (raw === "" || raw === null || raw === undefined) continue;
    const wrapped = attr.type === "record" && typeof raw === "string" ? [raw] : raw;
    const got = normalizeValue(attr, wrapped, scope.ctx);
    if (got.ok) return got.value;
    error ||= got.error;
  }
  if (error) throw new WorkflowError(`${attr.title}: ${error}`);
  return null;
}

/** Everything it asks for is missing, with nothing to use instead. A form that leaves a question out mustn't wipe what's there;
 *  a value someone emptied on purpose has no token in it, so it still clears. */
function nothingFound(v: unknown, scope: TokenScope): boolean {
  if (typeof v === "string") { const ts = listTokens(v); return ts.length > 0 && ts.every((t) => t.fallback === null && isEmpty((lookup(t.path, scope)?.raw ?? null) as Value | null)); }
  if (!v || typeof v !== "object" || isRecordRef(v) || isEntryRef(v)) return false;
  const parts = Object.values(v).filter((x) => !blank(x));
  return parts.length > 0 && parts.every((x) => nothingFound(x, scope));
}

const contentType = (headers: unknown): string => plainText((Array.isArray(headers) ? headers as { key?: unknown; value?: unknown }[] : []).find((h) => plainText(h?.key).trim().toLowerCase() === "content-type")?.value).trim();
/** Does a web request send JSON? Yes, unless its Content-Type header says it's something else. */
export function sendsJson(headers: unknown): boolean {
  const type = contentType(headers);
  return !type || /\bjson\b/i.test(type);
}
/** A text setting with its tokens filled. People read most of them, so a date goes in as words; a web request's address and body, and
 *  text that's read as JSON, get values as they are, and stay an address and JSON whatever the values hold. */
function textOf(b: WorkflowBlock, key: string, text: string, scope: TokenScope): string {
  const asItIs = () => renderTokens(text, scope).text;
  if (b.type === "http_request") {
    if (key === "url") return renderTokensUrl(text, scope);
    const headers = resolveTokens(b.config.headers, scope);
    return (sendsJson(headers) ? renderTokensJson(text, scope) : /form-urlencoded/i.test(contentType(headers)) ? renderTokensForm(text, scope) : null) ?? asItIs();
  }
  if (b.type === "parse_json") return (wholeToken(text) ? null : renderTokensJson(text, scope)) ?? asItIs();
  return renderTokens(text, { ...scope, spoken: true }).text;
}

/** A block's settings with every token filled, each kind of setting in the shape `perform` expects:
 *  text → string · number → number | null · record → RecordRef | EntryRef | null · records → refs[] · members → user ids ·
 *  values → Values (canonical, ready to save; one whose tokens find nothing is left out) · date → ISO time, or a day · filter, conditions, cases → tokens filled in place. */
export function resolveConfig(b: WorkflowBlock, scope: TokenScope): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const x of BLOCKS[b.type].fields) {
    const v = b.config[x.key] ?? x.default;
    if (x.when && !x.when.is.includes(b.config[x.when.key] ?? BLOCKS[b.type].fields.find((y) => y.key === x.when!.key)?.default)) continue;
    if (v === undefined || v === null) { out[x.key] = x.kind === "members" || x.kind === "records" ? [] : null; continue; }
    switch (x.kind) {
      case "text": case "textarea": case "time": out[x.key] = typeof v === "string" ? textOf(b, x.key, v, scope) : plainText(v); break;
      case "number": { const n = typeof v === "number" ? v : Number(String(plainText(resolveTokens(v, scope))).replace(/,/g, "").trim() || NaN); out[x.key] = Number.isFinite(n) ? n : null; break; }
      case "record": out[x.key] = oneRef(resolveTokens(v, scope)); break;
      case "records": { const r = resolveTokens(v, scope); out[x.key] = r === null ? [] : Array.isArray(r) ? r : [r]; break; }
      case "members": out[x.key] = [...new Set((Array.isArray(v) ? v : [v]).flatMap((m) => { const r = resolveTokens(m, scope); return Array.isArray(r) ? r : [r]; }).map((r) => (r && typeof r === "object" && "id" in r ? (r as { id: unknown }).id : r)).filter((r): r is string => typeof r === "string" && /^[0-9a-f-]{36}$/i.test(r)))]; break;
      case "values": out[x.key] = Object.fromEntries(Object.entries(v as Record<string, unknown>).flatMap(([id, raw]) => { const attr = scope.ctx.attrs.get(id); return attr && !nothingFound(raw, scope) ? [[id, valueFor(attr, Array.isArray(raw) ? raw.filter((x) => !nothingFound(x, scope)) : raw, scope)]] : []; })) as Values; break;
      case "formula": case "date_from": case "questions": out[x.key] = v; break;
      case "choices": out[x.key] = choicesOf(b).map((c) => ({ id: c.id, label: renderTokens(String(c.label ?? ""), { ...scope, spoken: true }).text.trim().slice(0, 120) || "Answer" })); break;
      case "date": case "filter": case "conditions": case "cases": case "keyvalue": case "labels": case "options": out[x.key] = resolveTokens(v, scope); break;
      // what a workflow may reach is checked when it's published, so these are never worked out while it runs
      case "object": case "list": case "attribute": case "mailbox": case "sequence": case "project":
        if (typeof v !== "string" || v.includes("{{")) throw new WorkflowError(`${x.label} has to be chosen, not worked out from another step.`);
        out[x.key] = v; break;
      default: out[x.key] = typeof v === "string" && v.includes("{{") ? resolveTokens(v, scope) : v;
    }
  }
  return out;
}
function oneRef(v: unknown): RecordRef | EntryRef | null {
  if (Array.isArray(v)) return oneRef(v[0] ?? null);
  if (isRecordRef(v) || isEntryRef(v)) return v;
  return typeof v === "string" && /^[0-9a-f-]{36}$/i.test(v) ? { $record: v } : null;
}

const asNumber = (s: string) => { const t = s.replace(/^(-?)[A-Z]{0,2}[£$€¥]/i, "$1").replace(/[,£$€¥\s]/g, ""); return t && /^-?\d+(\.\d+)?$/.test(t) ? Number(t) : null; };
const DAY = /^\d{4}-\d{2}-\d{2}$/, MOMENT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}[\d:.]*(Z|[+-]\d{2}(:?\d{2})?)?$/;
const isWhen = (s: string) => (DAY.test(s) || MOMENT.test(s)) && !Number.isNaN(Date.parse(s));
/** Two moments; or two days, when either is only a day. */
const between = (l: string, r: string) => {
  if (DAY.test(l) === DAY.test(r)) return Date.parse(l) - Date.parse(r);
  const day = (s: string) => (DAY.test(s) ? s : zonedParts(new Date(s), "Europe/London").day);
  return Date.parse(day(l)) - Date.parse(day(r));
};
/** "gt", "contains"… over two pieces of text: as numbers when both are, as dates when both are, else as text, ignoring case.
 *  Nothing, or a word beside a number or a date, is neither more nor less than it. */
export function compare(leftRaw: unknown, op: CompareOp, rightRaw: unknown): boolean {
  const left = plainText(leftRaw).trim(), right = plainText(rightRaw).trim();
  if (op === "empty") return !left;
  if (op === "not_empty") return !!left;
  const a = left.toLowerCase(), b = right.toLowerCase();
  if (op === "contains") return !!b && a.includes(b);
  if (op === "not_contains") return !b || !a.includes(b);
  if (op === "starts_with") return !!b && a.startsWith(b);
  const na = asNumber(left), nb = asNumber(right), da = isWhen(left), db = isWhen(right);
  if (op !== "is" && op !== "is_not" && (!left || !right || (na === null) !== (nb === null) || da !== db)) return false;
  const c = na !== null && nb !== null ? na - nb : da && db ? between(left, right) : a < b ? -1 : a > b ? 1 : 0;
  switch (op) { case "is": return c === 0; case "is_not": return c !== 0; case "gt": return c > 0; case "gte": return c >= 0; case "lt": return c < 0; case "lte": return c <= 0; default: return false; }
}
/** One side of a comparison: the value itself when it's a number or a date, the words people see, and what's stored. */
interface Side { value: string; text: string; stored: string; attr?: Attribute; yes?: boolean }
const sideOf = (raw: unknown, text: string, attr?: Attribute): Side => ({ value: typeof raw === "number" || (typeof raw === "string" && isWhen(raw)) ? String(raw) : text, text, stored: plainText(raw), attr, ...(typeof raw === "boolean" ? { yes: raw } : {}) });
/** A yes or no from a step, a tick box or a webhook reads "Yes", but people type "true" beside it as well. */
const yesOf = (x: Side): boolean | undefined => x.yes ?? (/^(yes|true)$/i.test(x.text.trim()) ? true : /^(no|false)$/i.test(x.text.trim()) ? false : undefined);
const MEASURED = new Set<string>(["number", "currency", "rating", "date", "timestamp"]);
/** "£10,000" or "1 Jan 2027", typed beside an amount or a date: read the way that attribute reads it. */
const readAs = (x: Side, other: Attribute | undefined, ctx: TokenCtx): string => {
  if (!other || !MEASURED.has(other.type) || !x.text || asNumber(x.value) !== null || isWhen(x.value)) return x.value;
  // a day typed beside a moment means any time that day
  const got = normalizeValue(other.type === "timestamp" && !/\d[:.]\d\d|\d\s*[ap]m/i.test(x.text) ? { ...other, type: "date" } : other, x.text, ctx);
  return got.ok && got.value !== null ? plainText(got.value) : x.value;
};
function compareSides(l: Side, op: CompareOp, r: Side, ctx: TokenCtx): boolean {
  if (op === "is_not") return !compareSides(l, "is", r, ctx);
  if (op === "not_contains") return !compareSides(l, "contains", r, ctx);
  if (op === "empty" || op === "not_empty") return compare(l.text || l.value, op, "");
  if (op === "is" && (l.yes ?? r.yes) !== undefined && yesOf(l) !== undefined && yesOf(l) === yesOf(r)) return true;
  if (compare(readAs(l, r.attr, ctx), op, readAs(r, l.attr, ctx))) return true;
  if (op === "is") return compare(l.text, op, r.text) || (!!l.stored && (l.stored === r.stored || l.stored === r.text));
  return (op === "contains" || op === "starts_with") && compare(l.text, op, r.text);
}

/* ============================================================ schedules */

/** The first time strictly after `after`. */
export function nextRun(schedule: Schedule, tz: string, after: Date): Date | null {
  const zone = isTimeZone(schedule.timezone) ? schedule.timezone : isTimeZone(tz) ? tz : "Europe/London";
  const minutes = parseTime(schedule.time ?? "09:00") ?? 540;
  if (schedule.every === "hour") {
    const past = minutes % 60;
    const base = Math.floor(after.getTime() / 60_000) * 60_000;
    for (let i = 1; i <= 120; i++) { const t = new Date(base + i * 60_000); if (zonedParts(t, zone).minutes % 60 === past) return t; }
    return null;
  }
  const weekdays = schedule.every === "week" ? (schedule.weekdays ?? []).filter((d) => d >= 1 && d <= 7) : null;
  if (weekdays && !weekdays.length) return null;
  let day = zonedParts(after, zone).day;
  for (let i = 0; i < 400; i++, day = addDays(day, 1)) {
    if (weekdays && !weekdays.includes(weekdayOf(day))) continue;
    if (schedule.every === "month") {
      const [y, m, d] = day.split("-").map(Number);
      const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
      if (d !== Math.min(last, Math.max(1, Math.floor(Number(schedule.day) || 1)))) continue;
    }
    const t = wallToUtc(day, minutes, zone);
    if (t > after) return t;
  }
  return null;
}
/** "Every weekday at 09:00", for the trigger's card. */
export function describeSchedule(s: Schedule): string {
  const at = s.time ?? "09:00";
  if (s.every === "hour") return `Every hour, at ${(parseTime(at) ?? 0) % 60} minutes past`;
  if (s.every === "day") return `Every day at ${at}`;
  if (s.every === "month") return `Every month on day ${s.day ?? 1} at ${at}`;
  const names = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const days = [...(s.weekdays ?? [])].sort((a, b) => a - b);
  const which = days.length === 7 ? "Every day" : days.join() === "1,2,3,4,5" ? "Every weekday" : days.length ? `Every ${days.map((d) => names[d - 1]).join(", ")}` : "Every week";
  return `${which} at ${at}`;
}

/* ============================================================ running */

/** A failure in words for the person who built the workflow. `retry`: worth another go shortly. `why`: the day's AI allowance is spent; or this request has done its share, and the next one does the step.
 *  `output`: what the step got all the same (a service that refused still answered), kept with it and there for the way for failures. */
export class WorkflowError extends Error {
  constructor(message: string, readonly retry = false, readonly why?: "allowance" | "share", readonly output?: Record<string, unknown>) { super(message); this.name = "WorkflowError"; }
}
export interface PerformMeta { runId: Id; /** the same each time this step of this run is tried, different for every other: use it to claim work */ key: string; workflowId: Id }
export interface RunPorts {
  now(): Date;
  /** Run `fn` with everything it looks at loaded: it may be called more than once while records are fetched, so it must only read. */
  read<T>(fn: (ctx: TokenCtx) => T): Promise<T>;
  /** Do a block that reads or changes something outside the run; `config` has its tokens filled (resolveConfig). Throw WorkflowError when it can't. */
  perform(block: WorkflowBlock, config: Record<string, unknown>, meta: PerformMeta): Promise<{ output?: Record<string, unknown> }>;
  /** Keep the run. False when someone cancelled it meanwhile. Plain steps are kept a few at a time; one that changes something outside is always kept before it starts.
   *  `size`: about how much there is to send, as JSON: a long run's whole history goes each time. */
  save(run: WorkflowRun, size: number): Promise<boolean>;
  /** A step failed for a reason that will pass: when to do it again instead, or null to let it fail. `at`: its place in the run. */
  hold?(block: WorkflowBlock, error: WorkflowError, at: number): Promise<Date | null>;
  random?(): number;
  wait?(ms: number): Promise<void>;
}
export const MAX_RUN_STEPS = 2_500;
export const MAX_LOOP_ITEMS = 250;
/** what a run may gather in all, as JSON: every save sends it whole */
export const MAX_RUN_SIZE = 1_000_000;
const RETRY_WAITS = [1_000, 4_000, 10_000];
const ASKS_AI = new Set<BlockType>(["ai_prompt", "ai_classify", "ai_summarize", "web_research", "enrich"]);
const SAVE_EVERY = 20, SAVE_AFTER_MS = 5_000;
type Step = WorkflowRun["steps"][number];

const sizeOf = (v: unknown): number => (v === undefined ? 0 : JSON.stringify(v)?.length ?? 0);
/** A step whose turn in a loop is over: nothing reads its output again, so only what a person needs to see is kept. (A loop inside keeps its number of items: it's walked past by it.) */
function brief(s: Step): Step {
  if (!s.output || sizeOf(s.output) <= 400) return s;
  const short = (k: string, v: unknown): unknown =>
    typeof v === "string" ? v.slice(0, 200) : v === null || typeof v !== "object" || isRecordRef(v) || isEntryRef(v) ? v : k === "items" && Array.isArray(v) ? v.map(() => null) : null;
  return { ...s, output: Object.fromEntries(Object.entries(s.output).map(([k, v]) => [k, short(k, v)])) };
}
/** A long answer from a web address: only the parts a later step names are kept. */
function keepNamed(graph: WorkflowGraph, b: WorkflowBlock, output: Record<string, unknown>): Record<string, unknown> {
  if (b.type !== "http_request" || sizeOf(output) <= 20_000) return output;
  const named = tokensIn(Object.values(graph.blocks).map((x) => x.config), -2).map((t) => splitPath(t.path)).filter((p) => p[0] === "steps" && p[1] === b.id);
  const out = { ...output };
  if (!named.some((p) => p[2] === "body") && typeof out.body === "string") out.body = out.body.slice(0, 2_000);
  const parts = named.filter((p) => p[2] === "json").map((p) => p[3]), json = out.json;
  if (sizeOf(json) <= 20_000 || (parts.length && (Array.isArray(json) || parts.includes(undefined as unknown as string)))) return out;
  out.json = json && typeof json === "object" && !Array.isArray(json) && parts.length ? Object.fromEntries(Object.entries(json).filter(([k]) => parts.includes(k))) : null;
  return out;
}
/** JSON from outside. "$record" and "$entry" are how Kanbo writes a link to a record, so nobody outside may: they're dropped. */
export const readJson = (text: string): unknown => JSON.parse(text, (k, v) => (k === "$record" || k === "$entry" ? undefined : v));

class Pause { constructor(readonly until: Date) {} }
class Stop { constructor(readonly status: "stopped" | "failed" | "cancelled", readonly error: string | null) {} }

/** Run (or carry on) a graph until it ends, waits or fails. Returns the run as saved. Never throws for a step's failure. */
export async function runGraph(input: WorkflowRun, given: WorkflowGraph, ports: RunPorts, opts: { deadline?: Date; maxSteps?: number } = {}): Promise<WorkflowRun> {
  const graph = wellFormed(given);
  const maxSteps = Math.min(MAX_RUN_STEPS, opts.maxSteps ?? MAX_RUN_STEPS);
  const run: WorkflowRun = { ...input, steps: [...input.steps], status: "running", resumeAt: null, error: null, waitingFor: null };
  const replay = input.steps;
  let at = 0;                                            // the next recorded step to walk past
  const outputs: Record<string, unknown> = {};
  const vars = { trigger: run.trigger, steps: outputs, run: { id: run.id, started_at: run.startedAt }, answers: run.trigger.answers ?? {}, activity: run.trigger.activity ?? {} };
  const iso = () => ports.now().toISOString();
  const scopeOf = (ctx: TokenCtx): TokenScope => ({ ctx, vars });

  let unsaved = 0, happened = false, savedAt = ports.now().getTime();       // happened: something outside has changed and that isn't written down yet
  const save = async () => { unsaved = 0; happened = false; savedAt = ports.now().getTime(); if (!(await ports.save(run, size))) throw new Stop("cancelled", null); };
  let size = run.steps.reduce((n, s) => n + sizeOf(s), 0);
  const put = (i: number, s: Step) => { size += sizeOf(s) - sizeOf(run.steps[i]); run.steps[i] = s; };
  const cut = (n: number) => { for (const s of run.steps.splice(n)) size -= sizeOf(s); };
  const roomFor = (i: number) => { if (size > MAX_RUN_SIZE) { put(i, brief(run.steps[i])); throw new Stop("failed", "This run gathered more than Kanbo can keep (1 MB). Find fewer records at once, or fetch less from each address."); } };
  const push = (s: Step) => { if (run.steps.length >= maxSteps) throw new Stop("failed", `This run stopped after ${maxSteps.toLocaleString("en-GB")} steps.`); put(run.steps.length, s); at = run.steps.length; roomFor(at - 1); };
  const remember = (b: WorkflowBlock, s: Step) => { outputs[b.id] = s.ok ? s.output ?? {} : { ...(s.output as Record<string, unknown> | undefined), error: s.error ?? "It didn't work." }; };
  /** the recorded step for this block, when walking past what's already done */
  const recorded = (b: WorkflowBlock): Step | null => {
    if (at >= replay.length || at >= run.steps.length) return null;
    const s = run.steps[at];
    if (s.blockId !== b.id) throw new Stop("failed", "The workflow changed while this run was waiting, so it stopped.");
    return s;
  };
  const failed = (b: WorkflowBlock, s: Step): string => {
    remember(b, s);
    if (!b.continueOnError) throw new Stop("failed", s.error ?? "A step didn't work.");
    return "error";
  };

  const config = (b: WorkflowBlock) => ports.read((ctx) => resolveConfig(b, scopeOf(ctx)));

  const holds = async (b: WorkflowBlock): Promise<boolean> => {
    if ((b.config.check ?? "record") === "value") {
      return await ports.read((ctx) => {
        const list = (Array.isArray(b.config.conditions) ? b.config.conditions as Compare[] : []);
        const each = (c: Compare) => compareSides(side(c.left, ctx), c.op, side(c.right, ctx), ctx);
        return !list.length || (b.config.join === "or" ? list.some(each) : list.every(each));
      });
    }
    const c = await config(b);
    const ref = c.record as RecordRef | EntryRef | null;
    if (!ref) throw new WorkflowError("There's no record to check.");
    return await ports.read((ctx) => { const row = rowOf(ref, ctx); return !!row && matches(row, c.filter as FilterGroup | null, ctx); });
  };
  const side = (t: string | undefined, ctx: TokenCtx): Side => {
    const w = wholeToken(t), got = w ? lookup(w.path, scopeOf(ctx)) : undefined;
    if (got && w?.formats) return sideOf(written(got, w.formats, ctx), written(got, w.formats, ctx));
    if (got) {
      // "Value now" and "Value before" are words, for messages: what's compared is the value itself
      const was = w && /^\s*trigger\s*\.\s*(new|old)\s*$/.exec(w.path)?.[1], id = run.trigger.attributeId ?? graph.trigger.config.attributeId;
      const attr = was && typeof id === "string" ? ctx.attrs.get(id) : undefined, stored = attr && run.trigger[was === "new" ? "newValue" : "oldValue"];
      return stored !== undefined && stored !== null ? sideOf(stored, got.text, attr) : sideOf(got.raw, got.text, got.attr);
    }
    const text = w ? w.fallback ?? "" : renderTokens(t ?? "", scopeOf(ctx)).text;
    return sideOf(text, text);
  };

  /** blocks the interpreter does itself: nothing outside the run is touched */
  const inside = async (b: WorkflowBlock): Promise<{ outcome: string; output?: Record<string, unknown> } | null> => {
    switch (b.type) {
      case "filter": return { outcome: (await holds(b)) ? "next" : "stop" };
      case "if": { const yes = await holds(b); return { outcome: yes ? "yes" : "no", output: { result: yes } }; }
      case "switch": {
        const hit = await ports.read((ctx) => {
          const value = side(String(b.config.value ?? ""), ctx);
          for (const x of casesOf(b)) { const want = side(x.value, ctx); if (compareSides(value, x.op ?? "is", want, ctx)) return { id: x.id, label: x.label || want.text }; }
          return null;
        });
        return { outcome: hit?.id ?? "default", output: { label: hit ? hit.label : "Anything else" } };
      }
      case "formula": {
        const c = await config(b);
        const value = await ports.read((ctx) => {
          const ref = c.record as RecordRef | EntryRef | null;
          const row = (ref && rowOf(ref, ctx)) ?? emptyRow();
          const expr = String(b.config.expr ?? "").replace(/\{\{[^{}]*\}\}/g, (t) => literal(wholeToken(t) && lookup(wholeToken(t)!.path, scopeOf(ctx))?.raw));
          const attr = { id: "$formula", objectId: row.record.objectId, listId: null, slug: "$formula", title: "Formula", type: "formula", config: { expr, output: c.output ?? "number" }, multi: false } as unknown as Attribute;
          return evaluateFormula(attr, row, ctx);
        });
        return { outcome: "next", output: { value } };
      }
      case "adjust_time": {
        const c = await config(b);
        const zone = isTimeZone(c.timezone) ? c.timezone : "Europe/London";
        const moved = shift(asDate(c.at, zone, ports.now()), Number(c.amount ?? 0), String(c.unit ?? "day"), zone);
        return { outcome: "next", output: { at: moved.toISOString(), date: zonedParts(moved, zone).day } };
      }
      case "aggregate": {
        const c = await config(b);
        const refs = c.records as unknown[];
        if (c.fn === "count") return { outcome: "next", output: { value: refs.length, text: formatNumber(refs.length) } };
        const nums = await ports.read((ctx) => {
          const attr = ctx.attrs.get(String(c.attributeId));
          return refs.flatMap((r) => { const v = attr && walk(r, [attr.slug], ctx)?.raw; return typeof v === "number" ? [v] : []; });
        });
        const value = !nums.length ? (c.fn === "sum" ? 0 : null) : c.fn === "sum" ? sum(nums) : c.fn === "avg" ? sum(nums) / nums.length : c.fn === "min" ? Math.min(...nums) : Math.max(...nums);
        // as it reads: money as money
        const text = await ports.read((ctx) => { const attr = ctx.attrs.get(String(c.attributeId)); return value === null ? "" : attr && attr.type !== "rating" ? formatValue(attr, value, ctx) : formatNumber(value); });
        return { outcome: "next", output: { value, text } };
      }
      case "random": {
        const c = await config(b);
        const r = (ports.random ?? Math.random)();
        if (c.pick === "item") {
          const items = c.records as unknown[];
          if (!items.length) throw new WorkflowError("There's nothing to pick from.");
          return { outcome: "next", output: { value: null, item: items[Math.min(items.length - 1, Math.floor(r * items.length))] } };
        }
        const lo = Math.ceil(Math.min(Number(c.min ?? 1), Number(c.max ?? 100))), hi = Math.floor(Math.max(Number(c.min ?? 1), Number(c.max ?? 100)));
        return { outcome: "next", output: { value: lo + Math.min(hi - lo, Math.floor(r * (hi - lo + 1))), item: null } };
      }
      case "parse_json": {
        const c = await config(b);
        let data: unknown;
        try { data = readJson(String(c.text ?? "")); } catch { throw new WorkflowError("That text isn't JSON."); }
        if (c.path) data = await ports.read((ctx) => walk(data, splitPath(String(c.path)), ctx)?.raw ?? null);
        return { outcome: "next", output: { value: data } };
      }
      default: return null;
    }
  };

  const doBlock = async (b: WorkflowBlock): Promise<string> => {
    const old = recorded(b);
    if (old) {
      if (old.outcome === "started" && BLOCKS[b.type].effect) {
        // Kanbo stopped while this was happening: whether it went through isn't known, so it isn't done again
        const s: Step = { ...old, ok: false, outcome: "error", error: "Kanbo was interrupted during this step, so it wasn't repeated. Check whether it went through." };
        put(at, s); cut(at + 1); at++;
        await save();
        return failed(b, s);
      }
      if (old.outcome !== "waiting") { at++; if (!old.ok) return failed(b, old); remember(b, old); return old.outcome; }
      const until = new Date(String((old.output as { at?: string } | undefined)?.at ?? 0));
      if (until > ports.now()) { run.waitingFor = input.waitingFor ?? null; throw new Pause(until); }
      const s: Step = b.type === "approval" ? { ...old, outcome: "timeout", output: { answer: "", by: null, name: "" } } : { ...old, outcome: "next" };
      put(at, s); at++;
      remember(b, s);
      return s.outcome;
    }
    if (opts.deadline && ports.now() >= opts.deadline) throw new Pause(ports.now());

    try {
      if (b.type === "delay" || b.type === "delay_until") {
        const until = await waitUntil(b);
        const waits = until > ports.now();
        const s: Step = { blockId: b.id, at: iso(), ok: true, outcome: waits ? "waiting" : "next", output: { at: until.toISOString() } };
        push(s);
        if (waits) throw new Pause(until);
        remember(b, s);
        return "next";
      }
      const own = await inside(b);
      if (own) {
        const s: Step = { blockId: b.id, at: iso(), ok: true, outcome: own.outcome, output: own.output };
        push(s); remember(b, s);
        return own.outcome;
      }
      const resolved = await config(b);
      const claimed = BLOCKS[b.type].effect;
      const index = run.steps.length;
      if (b.type === "approval") {
        const days = Math.max(1 / 24, Math.min(30, Number(resolved.waitDays ?? 7) || 7)), until = new Date(ports.now().getTime() + days * 86_400_000);
        const choices = resolved.choices as { id: string; label: string }[], question = String(resolved.question ?? "").trim().slice(0, 500);
        if (!question) throw new WorkflowError("The question is empty.");
        if (choices.length < 2) throw new WorkflowError("There are no answers to choose from.");
        // asking twice (after a cut-off) reaches each person once: `perform` goes by the key
        if (happened) await save();
        const got = await ports.perform(b, resolved, { runId: run.id, workflowId: run.workflowId, key: `${run.id}:${index}` });
        run.waitingFor = { blockId: b.id, question, choices, askedIds: (got.output?.askedIds as Id[] | undefined) ?? resolved.askIds as Id[], until: until.toISOString() };
        push({ blockId: b.id, at: iso(), ok: true, outcome: "waiting", output: { at: until.toISOString() } });
        throw new Pause(until);
      }
      if (claimed) push({ blockId: b.id, at: iso(), ok: true, outcome: "started" });
      if (claimed || happened) await save();
      const meta: PerformMeta = { runId: run.id, workflowId: run.workflowId, key: `${run.id}:${index}` };
      let got: { output?: Record<string, unknown> } | null = null;
      try {
        const tries = b.type === "http_request" ? 1 + Math.max(0, Math.min(3, Math.floor(Number(resolved.retries ?? 2)))) : ASKS_AI.has(b.type) ? 3 : 1;
        for (let i = 0; !got; i++) {
          try { got = await ports.perform(b, resolved, meta); }
          catch (e) {
            if (!(e instanceof WorkflowError) || !e.retry || i + 1 >= tries || (ASKS_AI.has(b.type) && opts.deadline && ports.now() >= opts.deadline)) throw e;
            await (ports.wait ?? ((ms: number) => new Promise((r) => setTimeout(r, ms))))(RETRY_WAITS[Math.min(i, RETRY_WAITS.length - 1)]);
          }
        }
      } catch (e) {
        if (claimed) { cut(index); at = index; }
        throw e;
      }
      const s: Step = { blockId: b.id, at: iso(), ok: true, outcome: "next", output: keepNamed(graph, b, got.output ?? {}) };
      if (claimed) { put(index, s); happened = true; roomFor(index); } else push(s);
      remember(b, s);
      // what comes next writes this down as it starts, or the end does; a long quiet stretch is kept as it goes
      if (!claimed && (++unsaved >= SAVE_EVERY || ports.now().getTime() - savedAt >= SAVE_AFTER_MS)) await save();
      return "next";
    } catch (e) {
      if (e instanceof Pause || e instanceof Stop) throw e;
      const later = e instanceof WorkflowError && (!b.continueOnError || e.why === "share") ? await ports.hold?.(b, e, run.steps.length) : null;
      if (later) throw new Pause(later);
      const s: Step = { blockId: b.id, at: iso(), ok: false, outcome: "error", error: e instanceof WorkflowError ? e.message : "Something went wrong in this step.", ...(e instanceof WorkflowError && e.output ? { output: keepNamed(graph, b, e.output) } : {}) };
      push(s);
      await save();
      return failed(b, s);
    }
  };
  const waitUntil = async (b: WorkflowBlock): Promise<Date> => {
    const c = await config(b);
    if (b.type === "delay") {
      const n = Number(c.amount);
      if (!(n > 0)) throw new WorkflowError("There's no time to wait for.");
      if (c.unit === "day" && c.businessDays === true) { const p = zonedParts(ports.now(), "Europe/London"); return wallToUtc(addBusinessDays(p.day, Math.ceil(n)), p.minutes, "Europe/London"); }
      return shift(ports.now(), n, String(c.unit ?? "day"), "UTC");
    }
    const zone = isTimeZone(c.timezone) ? c.timezone : "Europe/London";
    if (isEmpty(c.at as Value | null)) throw new WorkflowError("There's no date to wait for.");
    const base = asDate(c.at, zone, ports.now());
    const day = addDays(zonedParts(base, zone).day, Math.round(Number(c.offsetDays ?? 0)) || 0);
    return wallToUtc(day, parseTime(c.time) ?? 540, zone);
  };

  const runPath = async (first: string | null | undefined): Promise<void> => {
    for (let id: string | null = first ?? null; id;) {
      const b: WorkflowBlock | undefined = graph.blocks[id];
      if (!b || !BLOCKS[b.type]) throw new Stop("failed", "A step in this workflow is missing.");
      let outcome: string;
      if (b.type === "loop") outcome = await runLoop(b);
      else outcome = await doBlock(b);
      if (outcome === "stop" && b.type === "filter") throw new Stop("stopped", null);
      const way = (outcome === "error" ? b.next.error ?? b.next.next : Object.prototype.hasOwnProperty.call(b.next, outcome) ? b.next[outcome] : null) ?? null;
      // one of several paths is walked to its end, then comes what's under Afterwards
      const after = FORKS.has(b.type) ? b.next.next ?? null : null;
      if (after && way !== after) { await runPath(way); id = after; } else id = way;
    }
  };
  const runLoop = async (b: WorkflowBlock): Promise<string> => {
    // the items are fixed when the loop starts: they sit on its first step
    const firstStep = recorded(b);
    let items: unknown[];
    if (firstStep) items = ((firstStep.output as { items?: unknown[] } | undefined)?.items ?? []);
    else {
      const c = await config(b);
      const limit = Math.max(1, Math.min(MAX_LOOP_ITEMS, Math.floor(Number(c.limit ?? 100)) || 100));
      items = (c.items as unknown[]).slice(0, limit);
    }
    for (let i = 0; i < items.length; i++) {
      const from = at, old = recorded(b);
      const s: Step = old ?? { blockId: b.id, at: iso(), ok: true, outcome: "each", output: { item: items[i], index: i + 1, count: items.length, ...(i === 0 ? { items } : {}) } };
      if (old) at++; else push(s);
      remember(b, s);
      try { await runPath(b.next.each); }
      catch (e) { if (!(e instanceof Stop) || e.status !== "stopped") throw e; }   // "only continue if" skips to the next one
      for (let n = i === 0 ? from + 1 : from; n < at; n++) put(n, brief(run.steps[n]));       // (the first holds the items)
    }
    const end = recorded(b);
    const s: Step = end ?? { blockId: b.id, at: iso(), ok: true, outcome: "next", output: { count: items.length } };
    if (end) at++; else push(s);
    remember(b, s);
    return "next";
  };

  try {
    await runPath(graph.first);
    Object.assign(run, { status: "done", finishedAt: iso() });
  } catch (e) {
    if (e instanceof Pause) Object.assign(run, { status: "waiting", resumeAt: e.until.toISOString() });
    else if (e instanceof Stop) Object.assign(run, { status: e.status, error: e.error, finishedAt: iso() });
    else if (e instanceof WorkflowError) Object.assign(run, { status: "failed", error: e.message, finishedAt: iso() });
    else { if (happened) await ports.save(run, size); throw e; }
  }
  if (run.status !== "cancelled" && !(await ports.save(run, size))) Object.assign(run, { status: "cancelled", finishedAt: iso(), resumeAt: null });
  return run;
}

/** The row a reference points at, once loaded. */
export function rowOf(ref: RecordRef | EntryRef, ctx: TokenCtx): Row | null {
  const record = ctx.record(ref.$record);
  if (!record) return null;
  return { record, entry: isEntryRef(ref) ? ctx.entry?.(ref.$entry) ?? null : null };
}
const emptyRow = (): Row => ({ record: { id: "", workspaceId: "", objectId: "", name: "", values: {}, comms: null, logoUrl: null, createdAt: "", createdBy: null, createdSource: "system", updatedAt: "" } as CrmRecord, entry: null });
const sum = (ns: number[]) => ns.reduce((a, b) => a + b, 0);
const literal = (v: unknown): string => typeof v === "number" && Number.isFinite(v) ? (v < 0 ? `(${v})` : String(v)) : typeof v === "boolean" ? String(v) : `"${plainText(v).replace(/["\\]/g, " ").slice(0, 2000)}"`;

/** An ISO time, or a day (midnight there), from a value or text: "3 April", "03/04/2027" and "tomorrow" as the rest of the CRM reads them, the day first. */
export function asDate(v: unknown, tz: string, now = new Date()): Date {
  const s = plainText(v).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return wallToUtc(s, 0, tz);
  const said = readWhen(s, now, tz);
  if (said) return said.at ? new Date(said.at) : wallToUtc(said.date!, 0, tz);
  const t = /\d\s*[/.]\s*\d+\s*[/.]/.test(s) ? NaN : Date.parse(s);          // (JavaScript would take the month first)
  if (!s || Number.isNaN(t)) throw new WorkflowError(s ? `"${s.slice(0, 60)}" isn't a date.` : "There's no date here.");
  return new Date(t);
}
function shift(at: Date, n: number, unit: string, tz: string): Date {
  if (!Number.isFinite(n)) throw new WorkflowError("That isn't a number.");
  if (unit === "minute") return new Date(at.getTime() + n * 60_000);
  if (unit === "hour") return new Date(at.getTime() + n * 3_600_000);
  const p = zonedParts(at, tz);
  if (unit === "month") {
    const [y, m, d] = p.day.split("-").map(Number);
    const first = new Date(Date.UTC(y, m - 1 + Math.round(n), 1));
    const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
    first.setUTCDate(Math.min(d, last));
    return new Date(wallToUtc(first.toISOString().slice(0, 10), p.minutes, tz).getTime() + p.seconds * 1000);
  }
  if (!Number.isInteger(n)) return new Date(at.getTime() + n * (unit === "week" ? 7 : 1) * 86_400_000);
  return new Date(wallToUtc(addDays(p.day, n * (unit === "week" ? 7 : 1)), p.minutes, tz).getTime() + p.seconds * 1000);
}

/** Does a trigger's own setting let this event through? (The database matches the object, list and attribute; the filter is checked here.) */
export async function triggerMatches(graph: WorkflowGraph, trigger: Record<string, unknown>, read: RunPorts["read"]): Promise<boolean> {
  const c = graph.trigger.config;
  const to = Array.isArray(c.to) ? c.to.map(String).filter(Boolean) : typeof c.to === "string" && c.to ? [c.to] : [];
  if (to.length) {
    const now = trigger.newValue !== undefined ? trigger.newValue : trigger.new;
    const hit = await read((ctx) => {
      const attr = ctx.attrs.get(String(c.attributeId ?? ""));
      return (Array.isArray(now) ? now : [now]).filter((v) => !isEmpty(v as Value | null)).some((v) => {
        const said = !attr ? plainText(v) : attr.type === "record" ? ctx.record(String(v))?.name ?? "" : formatValue(attr, (attr.multi ? [v] : v) as Value, ctx);
        return to.some((t) => compareSides(sideOf(v, said, attr), "is", sideOf(t, t), ctx));
      });
    });
    if (!hit) return false;
  }
  if (graph.trigger.type === "activity_logged" && c.kindId && (trigger.activity as { kindId?: unknown } | undefined)?.kindId !== c.kindId) return false;
  const filter = c.filter as FilterGroup | null | undefined;
  if (!filter || !filter.items?.length) return true;
  const ref = oneRef(trigger.entry ?? trigger.record ?? null);
  if (!ref) return false;
  return await read((ctx) => { const row = rowOf(ref, ctx); return !!row && matches(row, filter, ctx); });
}

/** What a run says when it was the fifth in a row, and would have started another workflow. `next`: that one's name, in quotes, or null for itself. */
export const fifthNote = (next: string | null): string => `This would have started ${next ?? "itself"}${next ? "" : " again"}, but it was the fifth run in a row. Kanbo stops there, so ${next ? "workflows can't set each other off" : "a workflow can't go round"} for ever.`;
/** Someone's answer to the question a run is waiting on: the run as it goes on from here, or why it can't. */
export function answered(run: WorkflowRun, blockId: string, choice: string, who: { id: Id; name: string }, now: Date): WorkflowRun | { why: string } {
  const q = run.waitingFor, at = run.steps.length - 1, last = run.steps[at];
  if (run.status !== "waiting" || !q || q.blockId !== blockId || last?.blockId !== blockId || last.outcome !== "waiting") return { why: "This has already been answered, or it isn't waiting any more." };
  if (!q.askedIds.includes(who.id)) return { why: "Only the people who were asked can answer this." };
  const c = q.choices.find((x) => x.id === choice);
  if (!c) return { why: "Choose one of the answers." };
  return { ...run, waitingFor: null, resumeAt: now.toISOString(), steps: [...run.steps.slice(0, at), { ...last, at: now.toISOString(), outcome: c.id, output: { answer: c.label, by: who.id, name: who.name } }] };
}
/** What someone answered before pressing Run, checked: { id: value }, or what's wrong. */
export function checkAnswers(questions: RunField[], given: unknown, members: { id: Id; name: string }[]): { ok: true; answers: Record<string, unknown> } | { ok: false; error: string } {
  const from = given && typeof given === "object" && !Array.isArray(given) ? given as Record<string, unknown> : {}, answers: Record<string, unknown> = {};
  for (const q of questions.slice(0, 10)) {
    const v = Object.prototype.hasOwnProperty.call(from, q.id) ? from[q.id] : undefined;
    if (q.type === "checkbox") { answers[q.id] = v === true; continue; }
    if (isEmpty(v as Value | null) || (typeof v === "string" && !v.trim())) { if (q.required) return { ok: false, error: `Answer "${q.label}" first.` }; continue; }
    const bad = (say: string) => ({ ok: false as const, error: `${q.label}: ${say}` });
    if (q.type === "number") { const n = typeof v === "number" ? v : asNumber(String(v)); if (n === null || !Number.isFinite(n)) return bad("that isn't a number."); answers[q.id] = n; }
    else if (q.type === "date") { if (typeof v !== "string" || !DAY.test(v) || Number.isNaN(Date.parse(v)) || new Date(v).toISOString().slice(0, 10) !== v) return bad("that isn't a date."); answers[q.id] = v; }
    else if (q.type === "select") { const o = (q.options ?? []).find((x) => x.id === v); if (!o) return bad("choose one of the options."); answers[q.id] = o.title; }
    else if (q.type === "user") { const m = members.find((x) => x.id === v); if (!m) return bad("choose someone on your team."); answers[q.id] = { id: m.id, name: m.name }; }
    else { if (typeof v !== "string" || v.length > 5_000) return bad("keep it under 5,000 characters."); answers[q.id] = v.trim(); }
  }
  return { ok: true, answers };
}

/** A new run, ready for runGraph. */
export function newRun(q: { id: Id; workspaceId: Id; workflowId: Id; version: number; trigger: Record<string, unknown>; now: IsoTime }): WorkflowRun {
  return { id: q.id, workspaceId: q.workspaceId, workflowId: q.workflowId, version: q.version, status: "queued", trigger: q.trigger, steps: [], resumeAt: null, startedAt: q.now, finishedAt: null, error: null };
}
export { compareValues };
