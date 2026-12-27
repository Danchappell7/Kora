// ============================================================
// KANBO CRM server — Ask: questions about the CRM, answered from the CRM.
//
// Claude is given tools that only read, on the caller's own connection, so it
// can't see anything they can't. The one other tool writes down a suggested
// change; the app shows it with a button, and nothing happens until someone
// presses it. Everything read here is data: text in a record that reads like
// an instruction is still only text.
// ============================================================
import { askLoop, AiError, clip, data, DATA_RULE, type AiTool, type WebSource } from "./ai.ts";
import { calculate, calcsFor, cellText, columnAttribute, columnInfo, compileFilter, describeRange, formatCalc, groupRows, isComplete, noneLabel, opsFor, resolveAll, sortRows } from "./filter.ts";
import { arrivals, dateKind } from "./report.ts";
import { aboutUs, callerRecord, callerRecords, ctxFor, recordFacts, researchFor } from "./serverAi.ts";
import { aiFor, levelOn, type Caller, type Deps } from "./server.ts";
import { entriesOf, fromRows, invalid, isId, levelOf, many, POOL_MAX, readDay, recordsOf, run, type LiveCtx } from "./serverDb.ts";
import { narrowed, savedReport, stageReport, type Card, type StageAsk } from "./serverReports.ts";
import { addDays, bucketLabel, bucketStart, localDay, localTime, rangeBounds, validDay, type AnyRange, type Bucket } from "./time.ts";
import type { TokenCtx } from "./tokens.ts";
import { sinceAttr, sinceOf, type ActivityHit, type ActivityWhat, type AskContext, type Attribute, type Calc, type ColumnRef, type Condition, type CrmEntry, type CrmList, type CrmObject, type CrmRecord, type CrmTask, type FilterGroup, type FilterOp, type Id, type Report, type Row, type Value, type Values } from "./types.ts";
import { findOption, isEmpty, normalizeValue } from "./values.ts";

export type AskAction =
  | { kind: "create_record"; objectId: Id; values: Values; label: string }
  | { kind: "update_record"; recordId: Id; values: Values; label: string }
  | { kind: "add_to_list"; listId: Id; recordId: Id; label: string }
  | { kind: "create_task"; title: string; dueDate: string | null; assigneeId: Id | null; recordIds: Id[]; label: string }
  | { kind: "create_note"; recordId: Id; title: string; text: string; label: string }
  | { kind: "draft_email"; recordId: Id | null; subject: string; body: string; label: string };
export interface AskReply { text: string; records: Id[]; actions: AskAction[]; /** the web pages an answer used */ sources?: WebSource[] }

const MAX_ACTIONS = 12, MAX_ROWS = 100, MAX_GROUPS = 100;
const READ_ONLY = new Set(["formula", "interaction", "strength"]);
const CALCS: Calc[] = ["count", "sum", "avg", "median", "min", "max", "range", "unique", "filled", "empty", "percent_filled", "earliest", "latest", "checked", "unchecked"];
const PSEUDO: Record<string, ColumnRef["attr"]> = { name: "$name", created: "$created_at", created_at: "$created_at", created_by: "$created_by", updated: "$updated_at", updated_at: "$updated_at", lists: "$lists", record_id: "$record_id" };
const fold = (s: unknown) => String(s ?? "").trim().toLowerCase();

// ---------- what this workspace holds, in words ----------
function typeWords(a: Attribute, c: Caller): string {
  const many = a.multi && a.type !== "status" ? "several, " : "";
  const options = () => (a.config.options ?? []).filter((o) => !o.archived).map((o) => `${o.title}${o.outcome && o.outcome !== "open" ? ` (${o.outcome})` : ""}`).slice(0, 60).join(" | ");
  switch (a.type) {
    case "select": return `${many}one of: ${options()}`;
    case "status": return `stage: ${options()}`;
    case "record": return `${many}link to ${(a.config.objects ?? []).map((id) => c.model.objects.find((o) => o.id === id)?.slug).filter(Boolean).join(" or ") || "a record"}`;
    case "user": return `${many}teammate`;
    case "currency": return `money (${a.config.currency ?? c.model.settings.currency})`;
    case "interaction": return "date and time, from email and calendar";
    case "strength": return a.config.comms === "strongest" ? "teammate" : "0 to 5, from email and calendar";
    case "formula": return `worked out (${a.config.output ?? "text"})`;
    default: return `${many}${a.type}`;
  }
}
const open = (c: Caller) => ({
  objects: c.model.objects.filter((o) => o.enabled && levelOn(c, o.id) >= 1),
  lists: c.model.lists.filter((l) => !l.archived && levelOf(c.model, c.userId, l.access) >= 1 && levelOn(c, l.objectId) >= 1),
});
const attrsOf = (c: Caller, by: { objectId?: Id; listId?: Id }) => c.model.attributes.filter((a) => !a.archived && (by.listId ? a.listId === by.listId : a.objectId === by.objectId)).sort((a, b) => a.position - b.position);
/** Beside every stage, how long it's been the one it's in: a field of its own, unless one of theirs has the name. */
const timeIn = (as: Attribute[]) => as.flatMap((a) => (a.type === "status" && !as.some((x) => x.slug === `time_in_${a.slug}`) ? [{ slug: `time_in_${a.slug}`, status: a }] : []));

export function askSystem(c: Caller, now: Date, tz: string): string {
  const { objects, lists } = open(c);
  const fields = (as: Attribute[]) => Object.fromEntries([...as.slice(0, 120).map((a) => [a.slug, `${a.title}: ${clip(typeWords(a, c), 1500)}${a.required ? " (required)" : ""}`]), ...timeIn(as).map((t) => [t.slug, `how many days its ${t.status.title} has been what it is now (worked out)`])]);
  const staged = [...objects.map((o) => attrsOf(c, { objectId: o.id })), ...lists.map((l) => attrsOf(c, { listId: l.id }))].some((as) => as.some((a) => a.type === "status"));
  const model = {
    objects: objects.map((o) => ({ object: o.slug, called: `${o.singular} / ${o.plural}`, can_change: levelOn(c, o.id) >= 2, fields: fields(attrsOf(c, { objectId: o.id })) })),
    lists: lists.map((l) => ({ list: l.name, holds: c.model.objects.find((o) => o.id === l.objectId)?.slug, can_change: levelOf(c.model, c.userId, l.access) >= 2, fields: fields(attrsOf(c, { listId: l.id })) })),
    team: c.model.members.filter((m) => m.role !== "guest").slice(0, 200).map((m) => m.name),
  };
  return [
    `You are Kanbo's CRM assistant, working for ${c.member.name}. Today is ${new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: tz }).format(now)} (${localDay(now, tz)}).`,
    "You answer questions about this workspace's records, lists, deals, conversations and tasks. Look things up with the tools before you answer; never guess a name, a number or a date. Use count_and_total for any count, total or average, not your own arithmetic over rows. If a search finds nothing, try a shorter word once, then say it isn't in the CRM.",
    ...(staged ? ["When something was won, lost or moved is kept in its history, not in a field: neither updated nor a close date says it. For what was won, lost or reached a stage in a period, how many get from stage to stage, or how long a stage takes, use stage_report. To list those records, or count them another way, use moved_to with during in where. For how long something has been in the stage it's in now, use its time_in_ field."] : []),
    ...(c.model.settings.aiWeb ? [] : ["You can't look anything up on the web here. When someone asks for something only the web would know, say: \"Web research is off. An admin can turn it on in Settings.\" Then give what the CRM does have, if there's anything."]),
    "You can't change anything yourself. When someone asks for a change, or clearly wants one, call suggest_change once for each change: the app shows each one with a button for them to press. Look the record up first so you have its id. Never say a change is done; say it's ready for them to confirm. Don't suggest changes nobody asked for.",
    "Answer first, then only the detail that helps. Plain British English, short sentences, sentence case, no em dashes, no emoji. Use a table for several records with several facts each, a list for a few. Write every record you name as a link with its id, like [Acme](3f0c…full id). Never show an id any other way.",
    "When a tool gives a link for a note, task, call, email or meeting, name it as [its title](that link).",
    "What the CRM doesn't show you, you don't know: say so. Subjects of a teammate's emails can be hidden from this person; then you only know that there was one.",
    DATA_RULE,
    `This workspace's objects, lists and fields (use these exact field names; follow a link with a dot, like company.name):\n${data("workspace", model)}`,
  ].join("\n\n");
}

// ---------- the tools ----------
const PERIOD = "{\"unit\":\"day|week|month|quarter|year\",\"n\":1,\"dir\":\"this|previous|last|next\"} or {\"from\":\"2026-01-01\",\"to\":\"2026-03-31\"}. this is the whole calendar one it is now; previous is the whole ones before it, so \"last month\" is previous 1 month; last and next count from today, so \"the last 30 days\" is last 30 day.";
const UNITS = ["day", "week", "month", "quarter", "year"], DIRS = ["this", "previous", "last", "next"];
const WHERE = {
  type: "array", description: "Conditions. Leave out for everything.",
  items: { type: "object", properties: {
    field: { type: "string", description: "A field name, or name, created, created_by, updated, lists. company.name follows a link." },
    op: { type: "string", enum: ["is", "is_not", "any_of", "none_of", "all_of", "contains", "not_contains", "starts_with", "ends_with", "gt", "gte", "lt", "lte", "between", "before", "before_or_empty", "after", "on", "within", "moved_to", "was", "over_target", "empty", "not_empty", "in_list", "not_in_list"] },
    value: { description: "Text, a number, true or false, or a list for any_of. Options and teammates by name (\"me\" for this person). Dates as 2026-01-31. between takes [low, high]. within takes a period: " + PERIOD + " before leaves out what has no date there; before_or_empty takes it in too, so use that for who hasn't been spoken to since a day: those never spoken to haven't either. moved_to: the stages it arrived in during a period (Won, this quarter: what was won in it, and hasn't left Won since). was: the stages it was in at any moment of one, so what was won years ago was Won then too. over_target takes none: for a time_in_ field, longer than the target of the stage it's in." },
    during: { type: "object", description: "The period for moved_to or was, given as within takes it. Any time if left out." },
  }, required: ["field", "op"] },
};
const FROM = {
  object: { type: "string", description: "Which object: people, companies, deals…" },
  list: { type: "string", description: "Or a list by name: its entries, with the list's own fields and the record's." },
  where: WHERE, match: { type: "string", enum: ["all", "any"], description: "All of the conditions, or any of them. all if left out." },
};
export const ASK_TOOLS: AiTool[] = [
  { name: "find_records", description: "Find records by name, email address, domain or phone number. Use this when someone is mentioned by name.", input_schema: { type: "object", properties: { query: { type: "string" }, object: { type: "string", description: "Only this object." }, limit: { type: "integer" } }, required: ["query"] } },
  { name: "query_records", description: "List the records of an object, or the entries of a list, that meet conditions, with the fields you ask for. Gives the total as well as the rows.", input_schema: { type: "object", properties: { ...FROM, show: { type: "array", items: { type: "string" }, description: "Fields to give back." }, sort: { type: "object", properties: { field: { type: "string" }, dir: { type: "string", enum: ["asc", "desc"] } }, required: ["field"] }, limit: { type: "integer", description: `Up to ${MAX_ROWS}; 25 if left out.` } } } },
  { name: "count_and_total", description: "Count records, or total, average or compare a field, over all that meet conditions. Can be split into groups by any field: the largest groups come first, so ask for order smallest to see the other end.", input_schema: { type: "object", properties: { ...FROM, calc: { type: "string", enum: CALCS }, field: { type: "string", description: "What to total. Not needed for count." }, group_by: { type: "string" }, bucket: { type: "string", enum: ["day", "week", "month", "quarter", "year"], description: "For a date in group_by. month if left out." }, order: { type: "string", enum: ["largest", "smallest"], description: "Which groups come first. largest if left out. Dates and stages keep their own order." },
    share_where: { ...WHERE, description: "Gives the percentage that also meet these conditions, as a win rate does: where is what's counted against (won or lost), share_where the part (won). calc is count." },
    chance: { type: "object", description: "For a forecast: multiplies each value by its stage's chance to win before adding up. calc is sum.", properties: { field: { type: "string", description: "The stage field." }, percent: { type: "object", additionalProperties: { type: "number" }, description: "Each stage's name to 0 to 100. A stage left out counts for nothing." } }, required: ["field", "percent"] } }, required: ["calc"] } },
  { name: "stage_report", description: "What the Reports page works out from each record's history of stages, with the same figures. stage_changes: how many arrived in a stage during the period, and what they're worth: won this quarter, lost last month. What has left Won or Lost again since isn't counted there. funnel: how many ever reached each stage, of those that came in during the period, and the share that did. time_in_stage: how long each stage takes, for stays that began in the period, the time so far included.", input_schema: { type: "object", properties: { ...FROM, kind: { type: "string", enum: ["stage_changes", "funnel", "time_in_stage"] },
    stage_field: { type: "string", description: "Which stage field, when there's more than one. The first if left out." }, stages: { type: "array", items: { type: "string" }, description: "Stages by name. Left out: the won ones for stage_changes, all but lost for funnel, the open ones for time_in_stage." },
    during: { type: "object", description: `The period, all time if left out: ${PERIOD}` }, compare: { type: "boolean", description: "Gives the period before beside it." }, by: { type: "string", enum: UNITS, description: "stage_changes: splits the period into these." }, split_by: { type: "string", description: "A field to split it by, such as owner." },
    field: { type: "string", description: "stage_changes and funnel: a number or money field to work out beside the count, such as value." }, calc: { type: "string", enum: ["sum", "avg", "min", "max"], description: "What to work out for field. sum if left out." }, stat: { type: "string", enum: ["average", "shortest", "longest"], description: "time_in_stage: average if left out." } }, required: ["kind"] } },
  { name: "read_record", description: "Read one record: all its fields, its lists, recent emails, meetings and calls, its latest notes and open tasks.", input_schema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } },
  { name: "search_activity", description: "Search what's written: notes, comments, tasks, calls and their transcripts, logged activity, and the titles of emails and meetings, newest first. Every word has to be there, so use one or two.", input_schema: { type: "object", properties: { q: { type: "string" }, what: { type: "array", items: { type: "string", enum: ["note", "comment", "task", "call", "email", "meeting", "activity"] }, description: "Only these kinds. All of them if left out." }, recordId: { type: "string", description: "Only about this record." } }, required: ["q"] } },
  { name: "list_tasks", description: "List open tasks in the CRM, soonest due first.", input_schema: { type: "object", properties: { whose: { type: "string", enum: ["me", "all"] }, due: { type: "string", enum: ["overdue", "today", "week", "none"], description: "week is the next 7 days. none has no date. Any if left out." }, recordId: { type: "string", description: "Only on this record." } }, required: ["whose"] } },
  { name: "suggest_change", description: "Prepare a change for the person to confirm with a button. Changes nothing itself. Give the fields for its kind: create_record (object, values) · update_record (record_id, values, mode) · add_to_list (record_id, list) · create_task (title, due, assignee, record_ids) · create_note (record_id, title, text) · draft_email (record_id, subject, text).", input_schema: { type: "object", properties: {
    kind: { type: "string", enum: ["create_record", "update_record", "add_to_list", "create_task", "create_note", "draft_email"] },
    object: { type: "string" }, record_id: { type: "string" }, record_ids: { type: "array", items: { type: "string" } }, list: { type: "string" },
    values: { type: "object", description: "Field name to value. Options and teammates by name, links by record id, dates as 2026-01-31, null to clear.", additionalProperties: true },
    mode: { type: "string", enum: ["replace", "add", "remove"], description: "For fields that hold several values. replace if left out." },
    title: { type: "string" }, text: { type: "string" }, subject: { type: "string" }, due: { type: "string" }, assignee: { type: "string", description: "A teammate's name, or me." },
  }, required: ["kind"] } },
];

/** Only offered when an admin lets the AI look things up. It takes no question of its own: what goes out is the person's own words. */
const WEB_TOOL: AiTool = { name: "web_search", description: "Look up a person or company on the public web, for what the CRM can't know: news, what a firm does, its size. It searches for the person's own latest question about the record you give. Use it only when they ask for something from outside the CRM. Link each fact you use to its source, like [title](https://…).", input_schema: { type: "object", properties: { record_id: { type: "string", description: "The person or company. Look it up first." } }, required: ["record_id"] } };

const list = <T>(v: unknown): T[] => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]) as T[];
/** A period as a tool is given one, checked here: one that's nearly right would count something else, or nothing. */
function period(v: unknown): AnyRange {
  const r = (v && typeof v === "object" ? v : {}) as Record<string, unknown>, n = Math.round(Number(r.n ?? 1));
  if (UNITS.includes(String(r.unit)) && DIRS.includes(String(r.dir)) && n >= 1 && n <= 10_000) return { unit: r.unit, n, dir: r.dir } as AnyRange;
  const [from, to] = [r.from, r.to].map((d) => (typeof d === "string" && validDay(d) ? d : undefined));
  if (r.unit !== undefined || (!from && !to) || (r.from && !from) || (r.to && !to) || (from && to && from > to)) throw new Error(`Give the period as ${PERIOD}`);
  return { ...(from ? { from } : {}), ...(to ? { to } : {}) };
}
const optionsNamed = (a: Attribute, names: unknown[]): string[] => names.map((v) => { const o = findOption(a, String(v)); if (!o) throw new Error(`${a.title} has no option called ${String(v)}. It has: ${(a.config.options ?? []).filter((x) => !x.archived).map((x) => x.title).join(", ")}.`); return o.id; });
/** Arrived in one of these stages, during the period: a question for the history, which a view's filter doesn't ask. */
interface Moved { to: ColumnRef; ids: string[]; range: AnyRange | null }
const people = (c: Caller, ref: unknown): Id => {
  const s = fold(ref);
  if (s === "me" || s === "$me") return c.userId;
  const team = c.model.members.filter((m) => m.role !== "guest");
  const hits = team.filter((m) => m.id === ref || fold(m.name) === s || fold(m.email) === s);
  const near = hits.length ? hits : team.filter((m) => fold(m.name).split(/\s+/).includes(s));
  if (near.length !== 1) throw new Error(near.length ? `There's more than one ${String(ref)} on the team: ${near.map((m) => m.name).join(", ")}.` : `Nobody on the team is called ${String(ref)}.`);
  return near[0].id;
};

/** One question's worth of tools: reads are kept for its length, suggestions collected. */
export function askTools(d: Deps, c: Caller, question = "") {
  const ctx: LiveCtx = ctxFor(d, c);
  const { objects, lists } = open(c);
  const actions: AskAction[] = [], shown = new Map<Id, string>(), sources = new Map<string, WebSource>(), links = new Set<string>();
  const opens = (what: ActivityWhat, id: Id) => { const to = linkTo(what, id); if (to) links.add(to); return to; };
  let searches = 0;
  const names = async (ids: Id[]) => { const by = await ctx.read((x) => new Map(ids.map((id) => [id, x.record(id)]))); return ids.flatMap((id) => { const r = by.get(id); return r ? [show(r)] : []; }); };
  const pools = new Map<Id, Promise<unknown[]>>(), sizes = new Map<Id, number>();
  const pool = <T>(id: Id, load: () => Promise<T[]>) => { if (!pools.has(id)) pools.set(id, load()); return pools.get(id) as Promise<T[]>; };
  const show = (r: Pick<CrmRecord, "id" | "name">) => { shown.set(r.id, r.name); return { id: r.id, name: r.name || "Unnamed" }; };
  const objectOf = (ref: unknown): CrmObject => {
    const s = fold(ref), o = objects.find((x) => [x.slug, x.singular, x.plural, x.id].some((n) => fold(n) === s));
    if (!o) throw new Error(`There's no object called ${String(ref)}. There are: ${objects.map((x) => x.slug).join(", ")}.`);
    return o;
  };
  const listOf = (ref: unknown): CrmList => {
    const s = fold(ref), l = lists.find((x) => x.id === ref || fold(x.name) === s || x.slug === s);
    if (!l) throw new Error(lists.length ? `There's no list called ${String(ref)}. There are: ${lists.map((x) => x.name).join(", ")}.` : "This workspace has no lists.");
    return l;
  };
  type Source = { object: CrmObject; list: CrmList | null };
  const source = (q: Record<string, unknown>): Source => {
    if (q.list) { const l = listOf(q.list); return { list: l, object: objects.find((o) => o.id === l.objectId)! }; }
    if (!q.object) throw new Error("Say which object or list.");
    return { object: objectOf(q.object), list: null };
  };
  const rowsOf = async (s: Source): Promise<Row[]> => {
    const records = await pool<CrmRecord>(s.object.id, async () => { const rs = await recordsOf(c.db, c.model.workspaceId, s.object.id); for (const r of rs) ctx.put(r); sizes.set(s.object.id, rs.length); return rs; });
    if (!s.list) return records.map((record) => ({ record, entry: null }));
    const entries = await pool<CrmEntry>(s.list.id, async () => { const es = await entriesOf(c.db, c.model.workspaceId, s.list!.id); for (const e of es) ctx.putEntries(e); sizes.set(s.list!.id, es.length); return es; });
    const by = new Map(records.map((r) => [r.id, r]));
    return entries.flatMap((entry) => { const record = by.get(entry.recordId); return record ? [{ record, entry }] : []; });
  };
  /** "company.name" → a column. */
  const column = (path: unknown, s: Source): ColumnRef => {
    const parts = fold(path).replace(/^\$/, "").split(".").filter(Boolean);
    const via: Id[] = [];
    let objectIds = [s.object.id];
    for (const [i, part] of parts.entries()) {
      const pools = [...(i === 0 && s.list ? attrsOf(c, { listId: s.list.id }) : []), ...objectIds.flatMap((id) => attrsOf(c, { objectId: id }))];
      const last = i === parts.length - 1;
      if (last && part === "name") return { attr: "$name", ...(via.length ? { via } : {}) };
      const a = pools.find((x) => x.slug === part) ?? pools.find((x) => fold(x.title) === part);
      if (last && !a && PSEUDO[part]) return { attr: PSEUDO[part], ...(via.length ? { via } : {}) };
      const timed = timeIn(pools), spent = last && !a ? timed.find((t) => part === t.slug || part === `time in ${fold(t.status.title)}`) ?? (/^time[ _]in[ _](the[ _])?(stage|status)$/.test(part) ? timed[0] : undefined) : undefined;
      if (spent) return { attr: sinceAttr(spent.status.id), ...(via.length ? { via } : {}) };
      if (!a) throw new Error(`There's no field called ${parts.slice(0, i + 1).join(".")}. There are: name, created, ${[...pools, ...timed].map((x) => x.slug).join(", ")}.`);
      if (last) return { attr: a.id, ...(via.length ? { via } : {}) };
      if (a.type !== "record") throw new Error(`${a.title} isn't a link, so nothing follows it.`);
      via.push(a.id); objectIds = (a.config.objects ?? []).filter((id) => objects.some((o) => o.id === id));
    }
    throw new Error("Name a field.");
  };
  const condition = (raw: { field?: unknown; op?: unknown; value?: unknown; during?: unknown }, s: Source, now: TokenCtx): Condition | Moved | FilterGroup => {
    if (raw.op === "before_or_empty") return { join: "or", items: [condition({ ...raw, op: "before" }, s, now) as Condition, { col: column(raw.field, s), op: "empty" }] };
    const col = column(raw.field, s), info = columnInfo(col, now), attr = columnAttribute(col, now);
    if (!info) throw new Error(`There's no field called ${String(raw.field)}.`);
    if (raw.op === "moved_to" || raw.op === "was") {
      if (attr?.type !== "status") throw new Error(`${raw.op} is for a stage, and ${info.title} isn't one.`);
      const given = list<unknown>(raw.value), when = raw.during ?? given.find((v) => v && typeof v === "object"), ids = optionsNamed(attr, given.filter((v) => typeof v !== "object"));        // (a period put among the stages is still the period)
      if (!ids.length) throw new Error(`Say which stage of ${attr.title}: ${(attr.config.options ?? []).filter((x) => !x.archived).map((x) => x.title).join(", ")}.`);
      const range = when === undefined || when === null ? null : period(when);
      return raw.op === "moved_to" ? { to: col, ids, range } : { col, op: "was", value: ids, ...(range ? { range } : {}) };
    }
    if (raw.during !== undefined && raw.during !== null) throw new Error("during goes with moved_to or was. For a date, use within.");
    if (raw.op === "within" && attr?.type === "status") throw new Error(`${info.title} isn't a date. For what arrived in a stage in a period use moved_to with during; for what was in one then, was with during.`);
    const ops = opsFor(info.type, info);
    let op = raw.op as FilterOp, value = raw.value;
    // the words people use, for the kinds of field that take a list
    if (!ops.includes(op)) op = ({ is: ops.includes("any_of") ? "any_of" : "on", is_not: "none_of", contains: "any_of", not_contains: "none_of", any_of: "is", none_of: "is_not", on: "is", gt: "after", gte: "after", lt: "before", lte: "before" } as Partial<Record<FilterOp, FilterOp>>)[op] ?? op;
    if (!ops.includes(op)) throw new Error(`${info.title} can't be asked "${String(raw.op)}". It takes: ${ops.join(", ")}.`);
    if (op === "empty" || op === "not_empty" || op === "over_target") return { col, op };
    if (info.type === "lists") value = list(value).map((v) => listOf(v).id);
    else if (attr?.type === "select" || attr?.type === "status") value = optionsNamed(attr, list(value));
    else if (info.type === "user" || attr?.type === "user" || attr?.config.comms === "strongest") value = list(value).map((v) => people(c, v));
    else if (info.type === "record" && !list(value).every(isId)) {
      if (op === "any_of" || op === "all_of") op = "contains"; else if (op === "none_of") op = "not_contains";
      if (list(value).length > 1) throw new Error(`Give ${info.title} one name, or a list of record ids.`);
      value = list(value)[0];
    }
    const cond: Condition = op === "within" ? { col, op, range: period(value) } : { col, op, value };
    if (!isComplete(cond, now)) throw new Error(`The value for ${info.title} doesn't fit "${op}".`);
    return cond;
  };
  /** When it moved is counted as report.ts counts it, so a list of what was won and a report of it agree. */
  const movedTo = ({ to, ids, range }: Moved, x: TokenCtx): (row: Row) => boolean => {
    const b = range ? rangeBounds(range, x.now, x.tz) : null, linked: ColumnRef = { attr: "$record_id", via: to.via };
    const came = (row: Row) => arrivals(ctx.visits(row, to.attr), x.attrs.get(to.attr)).some((v) => v.ids.some((id) => ids.includes(id)) && (!b || (v.from >= b.from.getTime() && v.from < b.to.getTime())));
    return to.via?.length ? (row) => resolveAll(row, linked, x).some((id) => { const record = x.record(String(id)); return !!record && came({ record, entry: null }); }) : came;
  };
  const matching = async (q: Record<string, unknown>, s: Source): Promise<Row[]> => {
    const rows = await rowsOf(s), asked = list<Record<string, unknown>>(q.where).map((w) => condition(w, s, ctx));
    if (!asked.length) return rows;
    return await ctx.read((x) => {
      const tests = asked.map((a) => ("to" in a ? movedTo(a, x) : compileFilter({ join: "and", items: [a] }, x)));
      return rows.filter((r) => (q.match === "any" ? tests.some((t) => t(r)) : tests.every((t) => t(r))));
    });
  };
  /** Said when a pool was cut at the most Kanbo reads at once: figures from part of it mustn't pass for the whole. */
  const cut = (s: Source) => (Math.max(sizes.get(s.object.id) ?? 0, s.list ? sizes.get(s.list.id) ?? 0 : 0) >= POOL_MAX ? { note: `Only the newest ${POOL_MAX.toLocaleString("en-GB")} were looked at. Say so.` } : {});

  // ---- values for a suggestion ----
  const values = async (raw: unknown, by: { objectId: Id }, had: Values, mode: unknown): Promise<Values> => {
    const out: Values = {};
    for (const [key, given] of Object.entries((raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>)) {
      const attrs = attrsOf(c, by), a = attrs.find((x) => x.slug === fold(key)) ?? attrs.find((x) => fold(x.title) === fold(key));
      if (!a) throw new Error(`There's no field called ${key}. There are: ${attrs.map((x) => x.slug).join(", ")}.`);
      if (READ_ONLY.has(a.type)) throw new Error(`${a.title} is worked out by Kanbo, so it can't be set.`);
      if (given === null || given === "") { out[a.id] = null; continue; }
      let v: unknown = given;
      if (a.type === "user") v = a.multi ? list(given).map((x) => people(c, x)) : people(c, list(given)[0]);
      if (a.type === "record") {
        const ids = list(given);
        if (!ids.every(isId)) throw new Error(`Give ${a.title} the linked record's id. Look it up with find_records first.`);
        const linked = await callerRecords(c, ids, 50);
        if (linked.length < ids.length || linked.some((r) => a.config.objects?.length && !a.config.objects.includes(r.objectId))) throw new Error(`${a.title} can't link to that record.`);
        ctx.put(...linked); for (const r of linked) show(r);
      }
      const n = normalizeValue(a, v, ctx);
      if (!n.ok) throw new Error(n.error);
      const next = list<string>(n.value), prev = list<string>(had[a.id]);
      out[a.id] = !a.multi || (mode !== "add" && mode !== "remove") ? n.value : ((x: string[]) => (x.length ? x : null))(mode === "add" ? [...new Set([...prev, ...next])] : prev.filter((x) => !next.includes(x)));
    }
    if (!Object.keys(out).length) throw new Error("Give at least one field to set.");
    return out;
  };
  const suggest = async (q: Record<string, unknown>): Promise<AskAction> => {
    const text = (k: string, max = 20_000) => clip(String(q[k] ?? "").trim(), max);
    switch (q.kind) {
      case "create_record": {
        const o = objectOf(q.object);
        if (levelOn(c, o.id) < 2) throw new Error(`This person can see ${o.plural} but not add to them.`);
        const vs = await values(q.values, { objectId: o.id }, {}, "replace");
        const missing = attrsOf(c, { objectId: o.id }).filter((a) => a.required && !READ_ONLY.has(a.type) && isEmpty(vs[a.id]) && a.defaultValue === null);
        if (missing.length) throw new Error(`These have to be filled in as well: ${missing.map((a) => `${a.slug} (${clip(typeWords(a, c), 300)})`).join(", ")}. Set them if you can tell, or ask.`);
        const title = attrsOf(c, { objectId: o.id }).find((a) => a.slug === "name"), v = title ? vs[title.id] : null;
        const name = typeof v === "string" ? v : (v as { full?: string } | null)?.full ?? "";
        return { kind: "create_record", objectId: o.id, values: vs, label: `Create ${o.singular.toLowerCase()}${name ? `: ${clip(name, 80)}` : ""}` };
      }
      case "update_record": {
        const r = await callerRecord(c, q.record_id);
        if (levelOn(c, r.objectId) < 2) throw new Error("This person can see that record but not change it.");
        const vs = await values(q.values, { objectId: r.objectId }, r.values, q.mode);
        const names = Object.keys(vs).map((id) => c.model.attributes.find((a) => a.id === id)!.title);
        show(r);
        return { kind: "update_record", recordId: r.id, values: vs, label: `Change ${names.length > 2 ? `${names.length} details` : names.map((n) => n.toLowerCase()).join(" and ")} on ${clip(r.name || "this record", 80)}` };
      }
      case "add_to_list": {
        const l = listOf(q.list), r = await callerRecord(c, q.record_id);
        if (levelOf(c.model, c.userId, l.access) < 2) throw new Error("This person can see that list but not add to it.");
        if (r.objectId !== l.objectId) throw new Error(`${l.name} holds ${objects.find((o) => o.id === l.objectId)?.plural.toLowerCase()}, and ${r.name} isn't one.`);
        show(r);
        return { kind: "add_to_list", listId: l.id, recordId: r.id, label: `Add ${clip(r.name || "this record", 80)} to ${l.name}` };
      }
      case "create_task": {
        const title = text("title", 500);
        if (!title) throw new Error("Give the task a title.");
        const due = q.due ? readDay(String(q.due), d.now(), ctx.tz) : null;
        if (q.due && !due) throw new Error("Give the due date as 2026-01-31.");
        const ids = [...list(q.record_ids), ...list(q.record_id)].filter(isId);
        const on = ids.length ? await callerRecords(c, ids, 50) : [];
        for (const r of on) show(r);
        return { kind: "create_task", title, dueDate: due, assigneeId: q.assignee ? people(c, q.assignee) : null, recordIds: on.map((r) => r.id), label: `Create a task: ${clip(title, 100)}` };
      }
      case "create_note": {
        const r = await callerRecord(c, q.record_id);
        if (levelOn(c, r.objectId) < 2) throw new Error("This person can see that record but not add notes to it.");
        if (!text("title") && !text("text")) throw new Error("The note is empty.");
        show(r);
        return { kind: "create_note", recordId: r.id, title: text("title", 300) || "Note", text: text("text"), label: `Add a note to ${clip(r.name || "this record", 80)}` };
      }
      case "draft_email": {
        const r = q.record_id ? await callerRecord(c, q.record_id) : null;
        if (!text("text")) throw new Error("Write the email's text.");
        if (r) show(r);
        return { kind: "draft_email", recordId: r?.id ?? null, subject: text("subject", 300), body: text("text"), label: r ? `Draft an email to ${clip(r.name || "this person", 80)}` : "Draft an email" };
      }
      default: throw new Error("Choose what kind of change it is.");
    }
  };

  /** Each row's value times its stage's chance: a forecast. A stage with no chance, and a row with no value, isn't in it. */
  const weighted = async (rows: Row[], col: ColumnRef, chance: { field?: unknown; percent?: unknown }, s: Source): Promise<Row[]> => {
    const stage = columnAttribute(column(chance.field, s), ctx), value = columnAttribute(col, ctx);
    if (stage?.type !== "status" && stage?.type !== "select") throw new Error("chance takes a stage field.");
    if (!value || sinceOf(col.attr) || col.via?.length || !["currency", "number"].includes(value.type)) throw new Error("chance takes a field of the record's own that holds a number or money.");
    const pct = new Map(Object.entries((chance.percent && typeof chance.percent === "object" ? chance.percent : {}) as Record<string, unknown>).map(([name, n]) => {
      const o = findOption(stage, name);
      if (!o || typeof n !== "number" || !(n >= 0 && n <= 100)) throw new Error(`Give ${stage.title} stages by name, each from 0 to 100. There are: ${(stage.config.options ?? []).filter((x) => !x.archived).map((x) => x.title).join(", ")}.`);
      return [o.id, n / 100] as const;
    }));
    return rows.flatMap((row) => {
      const of = (a: Attribute) => (a.listId ? row.entry?.values : row.record.values)?.[a.id], v = of(value), p = pct.get(String(of(stage) ?? "")) ?? 0;
      if (typeof v !== "number" || !p) return [];
      const next = { [value.id]: v * p };
      return [value.listId && row.entry ? { ...row, entry: { ...row.entry, values: { ...row.entry.values, ...next } } } : { ...row, record: { ...row.record, values: { ...row.record.values, ...next } } }];
    });
  };

  const use = async (name: string, q: Record<string, unknown>): Promise<unknown> => {
    switch (name) {
      case "find_records": {
        const o = q.object ? objectOf(q.object) : null, n = Math.max(1, Math.min(30, Number(q.limit) || 10));
        const found = (await many<CrmRecord>("crm_records", c.db.rpc("crm_search", { p_ws: c.model.workspaceId, p_q: String(q.query ?? "").slice(0, 200), p_objects: o ? [o.id] : null, p_limit: n }))).filter((r) => objects.some((x) => x.id === r.objectId));
        ctx.put(...found);
        const rows = await ctx.read((x) => found.map((r) => ({
          ...show(r), object: objects.find((y) => y.id === r.objectId)?.slug,
          ...Object.fromEntries(attrsOf(c, { objectId: r.objectId }).filter((a) => a.slug !== "name" && !["interaction", "strength"].includes(a.type)).map((a) => [a.slug, clip(cellText({ record: r, entry: null }, { attr: a.id }, x), 120)]).filter(([, v]) => v).slice(0, 6)),
        })));
        return { found: rows.length, records: rows };
      }
      case "query_records": {
        const s = source(q), sort = q.sort as { field?: unknown; dir?: unknown } | undefined;
        const cols = list<string>(q.show).slice(0, 20).map((f) => ({ f: String(f), col: column(f, s) }));
        const by = sort?.field ? [{ col: column(sort.field, s), dir: sort.dir === "asc" ? "asc" as const : "desc" as const }] : [];
        const rows = await matching(q, s), n = Math.max(1, Math.min(MAX_ROWS, Number(q.limit) || 25));
        return await ctx.read((x) => ({
          total: rows.length, ...cut(s),
          rows: (by.length ? sortRows(rows, by, x) : rows).slice(0, n).map((row) => ({ ...show(row.record), ...Object.fromEntries(cols.map(({ f, col }) => [f, clip(cellText(row, col, x), 400)])) })),
        }));
      }
      case "count_and_total": {
        const s = source(q), calc = CALCS.includes(q.calc as Calc) ? q.calc as Calc : "count";
        if (calc !== "count" && !q.field) throw new Error("Say which field to total.");
        const col: ColumnRef = q.field && calc !== "count" ? column(q.field, s) : { attr: "$name" }, info = columnInfo(col, ctx);
        if (info && calc !== "count" && !calcsFor(info.type, info).includes(calc)) throw new Error(`${info.title} can't be asked for its ${calc}. It takes: ${calcsFor(info.type, info).filter((x) => x !== "none").join(", ")}.`);
        const by = q.group_by ? column(q.group_by, s) : null;
        const all = await matching(q, s);
        // worked out the way a report on a dashboard is (src/crm/views/reports/run.ts), so the two never disagree
        const key = (r: Row) => r.entry?.id ?? r.record.id, part = list(q.share_where).length ? new Set((await matching({ where: q.share_where }, s)).map(key)) : null;
        if (part && calc !== "count") throw new Error("share_where goes with count.");
        const share = (rs: Row[]) => (rs.length ? `${Number((rs.filter((r) => part!.has(key(r))).length / rs.length * 100).toFixed(1))}%` : "none");
        if (q.chance && calc !== "sum") throw new Error("chance goes with sum.");
        const rows = q.chance ? await weighted(all, col, q.chance as { field?: unknown; percent?: unknown }, s) : all;
        const figure = (rs: Row[], x: TokenCtx) => { const v = part ? rs.filter((r) => part.has(key(r))).length / (rs.length || 1) : calc === "count" ? rs.length : calculate(rs, col, calc, x); return typeof v === "number" ? v : typeof v === "string" ? Date.parse(v) || null : null; };
        const work = (rs: Row[], x: TokenCtx) => (calc === "count" ? rs.length : formatCalc(col, calc, calculate(rs, col, calc, x), x) || "none");
        return await ctx.read((x) => {
          const total = { records: rows.length, ...(part ? { share: share(rows) } : calc === "count" ? {} : { [calc]: work(rows, x) }), ...cut(s) };
          if (!by) return total;
          const type = columnInfo(by, x)?.type, bucket = (q.bucket ?? "month") as Bucket;
          const isDate = type === "date" || type === "timestamp" || type === "interaction", inOrder = isDate || type === "status";
          const groups = (isDate ? dated(rows, by, bucket, x) : groupRows(rows, by, x)).filter((g) => g.rows.length);
          // which has the most: ranked before anything is cut, with "nothing to go on" last
          const ranked = inOrder ? groups : groups.map((g) => ({ g, v: figure(g.rows, x) })).sort((a, b) => (a.v === null ? 1 : 0) - (b.v === null ? 1 : 0) || (q.order === "smallest" ? (a.v ?? 0) - (b.v ?? 0) : (b.v ?? 0) - (a.v ?? 0))).map((r) => r.g);
          const kept = isDate ? ranked.slice(-MAX_GROUPS) : ranked.slice(0, MAX_GROUPS);
          return { ...total, ...(groups.length > kept.length ? { groups_in_all: groups.length, groups_shown: isDate ? `only the latest ${MAX_GROUPS}` : inOrder ? `only the first ${MAX_GROUPS}` : `only the ${MAX_GROUPS} ${q.order === "smallest" ? "smallest" : "largest"}` } : {}), groups: kept.map((g) => ({ group: g.label || noneLabel(by, x), records: g.rows.length, ...(part ? { share: share(g.rows) } : calc === "count" ? {} : { [calc]: work(g.rows, x) }) })) };
        });
      }
      case "stage_report": {
        const s = source(q), kind = ({ stage_changes: "stage_changed", funnel: "funnel", time_in_stage: "time_in_stage" } as Record<string, StageAsk["kind"]>)[String(q.kind)], calc = ["avg", "min", "max"].includes(String(q.calc)) ? q.calc as "avg" | "min" | "max" : "sum";
        if (!kind) throw new Error("kind is stage_changes, funnel or time_in_stage.");
        const all = [...(s.list ? attrsOf(c, { listId: s.list.id }) : []), ...attrsOf(c, { objectId: s.object.id })].filter((a) => a.type === "status"), wanted = fold(q.stage_field);
        if (!all.length) throw new Error(`${s.list?.name ?? s.object.plural} has no stage field.`);
        const status = wanted ? all.find((a) => a.slug === wanted) ?? all.find((a) => fold(a.title) === wanted) : all[0];
        if (!status) throw new Error(`There's no stage field called ${String(q.stage_field)}. There are: ${all.map((a) => a.slug).join(", ")}.`);
        const range = q.during === undefined || q.during === null ? undefined : period(q.during), stages = optionsNamed(status, list(q.stages));
        const col = q.field && kind !== "time_in_stage" ? column(q.field, s) : null, info = col ? columnInfo(col, ctx) : null;
        if (info && !calcsFor(info.type, info).includes(calc)) throw new Error(`${info.title} can't be asked for its ${calc}. Give a number or money field.`);
        const split = q.split_by ? column(q.split_by, s) : undefined, by = UNITS.includes(String(q.by)) && kind === "stage_changed" ? q.by as Bucket : undefined;
        if (split && dateKind(split, ctx)) throw new Error("split_by takes a field that isn't a date. For stage_changes over time, use by.");
        // where something is now isn't where it moved to: each stage has its own line already
        const splits = split && !(split.attr === status.id && !split.via?.length) ? { split } : {};
        return { ...await stageReport(ctx, { kind, status, stages, rows: await matching(q, s), source: s.list ? { listId: s.list.id } : { objectId: s.object.id }, range, compare: q.compare === true, by, ...splits, ...(col ? { metric: { fn: calc, col } } : {}), stat: ({ shortest: "min", longest: "max" } as const)[String(q.stat) as "shortest"] ?? "avg" }), ...cut(s) };
      }
      case "read_record": {
        const r = await callerRecord(c, q.id), row: Row = { record: r, entry: null };
        ctx.put(r);
        const spent = await ctx.read((x) => timeIn(attrsOf(c, { objectId: r.objectId })).map((t) => [t.slug, cellText(row, { attr: sinceAttr(t.status.id) }, x)]).filter(([, v]) => v));
        return { ...show(r), ...await recordFacts(d.admin, ctx, r), ...Object.fromEntries(spent) };
      }
      case "search_activity": {
        const on = q.recordId ? await callerRecord(c, q.recordId) : null, what = list<string>(q.what).filter((x) => WHAT.includes(x as ActivityWhat));
        // the caller's own search: a subject a teammate keeps hidden gives no hit at all
        const hits = fromRows<ActivityHit>("crm_interactions", await run<Record<string, unknown>[]>(c.db.rpc("crm_search_activity", { p_ws: c.model.workspaceId, p_q: String(q.q ?? "").slice(0, 200), p_what: what.length ? what : null, p_record: on?.id ?? null, p_limit: 20 })) ?? []);
        const about = await names([...new Set(hits.flatMap((h) => h.recordIds ?? []))].slice(0, 100)), by = new Map(about.map((r) => [r.id, r]));
        return { found: hits.length, results: hits.map((h) => ({ what: h.what, title: clip(h.title, 200), says: clip(h.snippet ?? "", 160), at: localDay(h.at, ctx.tz), who: ctx.memberName(h.userId ?? ""), about: (h.recordIds ?? []).slice(0, 5).flatMap((id) => by.get(id) ?? []), link: opens(h.what, h.id) })) };
      }
      case "list_tasks": {
        const on = q.recordId ? await callerRecord(c, q.recordId) : null, due = ["overdue", "today", "week", "none"].includes(String(q.due)) ? String(q.due) : null;
        // soonest due first, by the day it is where they are (the database would go by the one in their settings)
        const today = localDay(ctx.now, ctx.tz), fits = (day: string | null) => (due === "overdue" ? !!day && day < today : due === "today" ? day === today : due === "week" ? !!day && day >= today && day <= addDays(today, 7) : true);
        const tasks = fromRows<CrmTask>("crm_tasks", await run<Record<string, unknown>[]>(c.db.rpc("crm_tasks", { p_ws: c.model.workspaceId, p_record: on?.id ?? null, p_mine: q.whose === "me", p_done: false, p_assignee: null, p_due: due === "none" ? due : null })) ?? []).filter((t) => fits(t.dueDate));
        const some = tasks.slice(0, 50), by = new Map((await names([...new Set(some.flatMap((t) => t.recordIds ?? []))].slice(0, 100))).map((r) => [r.id, r]));
        return { total: tasks.length, tasks: some.map((t) => ({ title: clip(t.title, 200), due: t.dueDate, who: t.assigneeId ? ctx.memberName(t.assigneeId) ?? "A teammate" : "Nobody yet", about: (t.recordIds ?? []).slice(0, 5).flatMap((id) => by.get(id) ?? []), link: opens("task", t.id) })) };
      }
      case "web_search": {
        if (!c.model.settings.aiWeb) throw new Error("Web research is off. An admin can turn it on in Settings.");
        if (++searches > 3) throw new Error("That's three searches already. Answer with what you have.");
        const r = await callerRecord(c, q.record_id), got = await researchFor(d, c.model, r, question, { ...aiFor(d, c.userId), async spend() { return true; } }, (id) => levelOn(c, id) >= 1);      // (the question itself was counted)
        show(r);
        for (const s of got.sources) sources.set(s.url, s);
        return got.sources.length ? { answer: got.text, sources: got.sources } : { answer: null, note: "Nothing was found that says where it came from. Say so." };
      }
      case "suggest_change": {
        if (actions.length >= MAX_ACTIONS) throw new Error(`That's ${MAX_ACTIONS} suggestions already. Stop there, and say what's left.`);
        const a = await suggest(q);
        const same = JSON.stringify(a);
        if (!actions.some((x) => JSON.stringify(x) === same)) actions.push(a);
        return { ready: true, label: a.label, note: "Shown to the person with a button. Not done until they press it." };
      }
      default: throw new Error("There's no such tool.");
    }
  };
  /** A report as its card shows it, for this person: what it's set to, and what it comes to over what they can open. Null when they can't open what it counts. */
  const report = async (r: Pick<Report, "type"> & { config: Card }, as: Pick<AskContext, "range" | "who">): Promise<Record<string, unknown> | null> => {
    const { objectId, listId } = r.config.source ?? {}, l = lists.find((x) => x.id === listId) ?? null, object = objects.find((o) => o.id === (l?.objectId ?? objectId));
    if (!object || (listId && !l)) return null;
    const s: Source = { object, list: l }, attrs = new Map(c.model.attributes.filter((a) => (a.listId ? lists.some((x) => x.id === a.listId) : objects.some((o) => o.id === a.objectId))).map((a) => [a.id, a]));
    const config = narrowed(r.type, r.config, { range: as.range ? period(as.range) : null, who: c.model.members.some((m) => m.id === as.who) ? as.who : null }, [...(l ? attrsOf(c, { listId: l.id }) : []), ...attrsOf(c, { objectId: object.id })]);
    const own = r.config.range, another = own && config.range !== own ? { usual_period: `${describeRange(own)}. The dashboard is showing another, which these figures are for: don't use a name for them that says otherwise.` } : {};
    return { ...another, ...await savedReport(ctx, { type: r.type, config }, { rows: config.activity ? [] : await rowsOf(s), source: l?.name ?? object.plural, objectId: object.id, attrs }), ...(config.activity ? {} : cut(s)) };
  };
  return { run: use, report, actions, shown, sources, links, ctx, show };
}
const WHAT: ActivityWhat[] = ["note", "comment", "task", "call", "email", "meeting", "activity"];
/** Where each thing opens in the app. A comment and an activity open on their record. */
const linkTo = (what: ActivityWhat, id: Id): string | undefined =>
  what === "note" ? `/crm/notes/${id}` : what === "task" ? `/crm/tasks/${id}` : what === "call" ? `/crm/calls/${id}` : what === "email" ? `/crm/emails?open=${id}` : what === "meeting" ? `/crm/meetings/${id}` : undefined;
function dated(rows: Row[], col: ColumnRef, bucket: Bucket, x: TokenCtx) {
  const at = new Map<string, Row[]>();
  for (const row of rows) {
    const v = resolveAll(row, col, x)[0] as Value | undefined;
    const key = typeof v === "string" ? bucketStart(v, bucket, x.tz) : "";
    at.set(key, [...at.get(key) ?? [], row]);
  }
  return [...at].sort(([a], [b]) => (a === "" ? 1 : b === "" ? -1 : a < b ? -1 : 1)).map(([key, rs]) => ({ label: key ? bucketLabel(key, bucket) : "", rows: rs }));
}

const LINK = /\[([^\]\n]+)\]\(([^)\s]*?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})[^)\s]*)\)/gi;
/** The records an answer names, in order. A link to anything it wasn't shown becomes plain words. `links`: the notes, emails and calls it was shown. */
export function namedRecords(text: string, shown: Map<Id, string>, links: Set<string> = new Set()): { text: string; records: Id[] } {
  const records: Id[] = [];
  const out = text.replace(LINK, (whole, words: string, href: string, id: string) => {
    if (/^https?:/i.test(href) || links.has(href)) return whole;
    const known = id.toLowerCase();
    if (!shown.has(known)) return words;
    if (!records.includes(known)) records.push(known);
    return `[${words}](${known})`;
  });
  return { text: out.trim(), records: records.slice(0, 50) };
}
const AWAY = /\[([^\]\n]*)\]\(\s*<?((?:[a-z][a-z0-9+.-]*:|\/\/)[^)\s>]*)[^)]*\)/gi;
/** A link out of Kanbo stays only when its address was in something Ask read or was told: one made up from what's in the CRM would carry it away. */
export const knownLinks = (text: string, seen: string[]): string => text.replace(/!(?=\[)/g, "").replace(AWAY, (whole, words: string, href: string) => (/^https?:\/\//i.test(href) && seen.some((s) => s.includes(href)) ? whole : words));

/** What the page beside Ask is about, read again as the person asking. What they can't open isn't mentioned, not even that it was left out. */
async function beside(c: Caller, tools: ReturnType<typeof askTools>, given: unknown): Promise<string> {
  if (!given || typeof given !== "object") return "";
  const q = given as AskContext, ids = [...new Set([q.recordId, ...(Array.isArray(q.recordIds) ? q.recordIds : [])].filter(isId))].slice(0, 50);
  const records = ids.length ? await callerRecords(c, ids, 50) : [], { objects, lists } = open(c);
  const seen: Record<string, unknown> = {};
  if (records.length) {
    tools.ctx.put(...records);
    seen[records.length === 1 ? "record" : "records"] = records.map((r) => ({ ...tools.show(r), object: objects.find((o) => o.id === r.objectId)?.slug }));
    if (records.length === 1) seen.in_short = await tools.run("read_record", { id: records[0].id });
  }
  const object = objects.find((o) => o.id === q.objectId), l = lists.find((x) => x.id === q.listId);
  if (object) seen.object = object.slug;
  if (l) seen.list = l.name;
  if (isId(q.interactionId)) {
    // as they may see it: a subject kept from them isn't there
    const { data: i } = await c.db.rpc("crm_interaction", { p_ws: c.model.workspaceId, p_id: q.interactionId }) as { data: Record<string, unknown> | null };
    if (i) seen[String(i.kind ?? "activity")] = { title: i.title ?? null, at: `${localDay(String(i.at), tools.ctx.tz)} ${localTime(String(i.at), tools.ctx.tz)}` };
  }
  if (isId(q.viewId)) { const [v] = await many<{ name: string; objectId: Id | null; listId: Id | null }>("crm_views", c.db.from("crm_views").select("name,object_id,list_id").eq("workspace_id", c.model.workspaceId).eq("id", q.viewId).limit(1)); if (v && (v.listId ? lists.some((x) => x.id === v.listId) : objects.some((o) => o.id === v.objectId))) seen.view = v.name; }
  if (isId(q.reportId)) {
    const [r] = await many<Pick<Report, "name" | "type" | "config">>("crm_reports", c.db.from("crm_reports").select("name,type,config").eq("workspace_id", c.model.workspaceId).eq("id", q.reportId).limit(1));
    // (one that can't be worked out is still the one they mean)
    if (r) seen.report = { name: r.name, ...await tools.report(r, q).catch(() => null) ?? { note: "This person can't open what it counts, or it couldn't be worked out." } };
  }
  if (!Object.keys(seen).length) return "";
  return `What this person has open beside the chat. "This", "it" and "these" mean that, unless they say otherwise:\n${data("open now", seen)}`;
}

export async function ask(d: Deps, c: Caller, messages: unknown, context?: unknown): Promise<AskReply> {
  const said = list<{ role?: unknown; text?: unknown }>(messages).filter((m) => m && typeof m.text === "string" && m.text.trim()).slice(-20)
    .map((m) => ({ role: m.role === "assistant" ? "assistant" as const : "user" as const, text: String(m.text) }));
  if (!said.length || said[said.length - 1].role !== "user") throw invalid("Ask a question first.");
  const tools = askTools(d, c, said[said.length - 1].text), now = d.now();
  const seen = said.map((m) => m.text);
  const look = async (name: string, input: Record<string, unknown>) => { const got = await tools.run(name, input); seen.push(JSON.stringify(got) ?? ""); return got; };
  const system = [askSystem(c, now, tools.ctx.tz), await beside(c, tools, context)].filter(Boolean).join("\n\n");
  let text: string;
  try { text = await askLoop({ system, messages: said, tools: c.model.settings.aiWeb ? [...ASK_TOOLS, WEB_TOOL] : ASK_TOOLS, run: look, deadline: now.getTime() + 80_000, now: () => d.now().getTime() }, { ...aiFor(d, c.userId), about: await aboutUs(c) }); }
  catch (e) {
    // it had already prepared what was asked for: don't lose it over the closing words
    if (e instanceof AiError && tools.actions.length && e.reason !== "refused") text = "This is ready for you to confirm.";
    else throw e;
  }
  const out = namedRecords(knownLinks(text, seen), tools.shown, tools.links);
  return { text: out.text || (tools.actions.length ? "This is ready for you to confirm." : "I couldn't find an answer to that. Try asking another way."), records: out.records, actions: tools.actions, ...(tools.sources.size ? { sources: [...tools.sources.values()].slice(0, 20) } : {}) };
}
