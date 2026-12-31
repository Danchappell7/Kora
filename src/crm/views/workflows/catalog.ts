/* ============================================================
   KANBO CRM — a workflow in words and pictures: what each card on the
   canvas says, which colour family it has, what its tokens are called.
   The blocks themselves (settings, outcomes, checks) are the server's
   catalogue: supabase/functions/_shared/crm/workflow.ts.
   ============================================================ */
import { sinceOf, type ActivityKind, type Attribute, type BlockType, type Condition, type FilterGroup, type Id, type TaskProject, type TriggerType, type Workflow, type WorkflowBlock, type WorkflowGraph } from "../../../../supabase/functions/_shared/crm/types";
import { describeCondition } from "../../../../supabase/functions/_shared/crm/filter";
import { listTokens, splitPath, wholeToken } from "../../../../supabase/functions/_shared/crm/tokens";
import { formatValue } from "../../../../supabase/functions/_shared/crm/values";
import {
  BLOCKS, BLOCK_TYPES, COMPARE_LABELS, TRIGGERS, TRIGGER_TYPES, blockTitle, defaultConfig, describeSchedule, tokensAt, tokenType, validateGraph,
  type Compare, type ConfigField, type Schedule, type SwitchCase, type WorkflowModel, type WorkflowProblem,
} from "../../../../supabase/functions/_shared/crm/workflow";
import type { IconName } from "../../../data/types";
import type { Crm, Src } from "../../contracts";
import { aiOff } from "../../data/backend";
import type { CardInfo, Tone } from "./Canvas";
import { loopsAround, patchBlock, subtree, upstream } from "./graph";
import { questionsOf } from "./questionsOf";
import { NOTHING, taskOptions, valuesAt } from "./values";

const GROUP_TONE: Record<string, Tone> = {
  Conditions: "logic", Timing: "logic", Records: "records", Lists: "lists", "Tasks and notes": "work", Messages: "email", "AI and enrichment": "ai", Values: "data", Connect: "outside",
};
export const toneOf = (type: BlockType): Tone => GROUP_TONE[BLOCKS[type]?.group] ?? "data";
export const iconOf = (type: BlockType | TriggerType): IconName => ((BLOCKS as Record<string, { icon: string }>)[type]?.icon ?? (TRIGGERS as Record<string, { icon: string }>)[type]?.icon ?? "circle") as IconName;

/** Is this setting in play, given the others? */
export function shown(field: ConfigField, fields: ConfigField[], config: Record<string, unknown>): boolean {
  const w = field.when;
  return !w || w.is.includes(config[w.key] ?? fields.find((x) => x.key === w.key)?.default);
}
export const isBlank = (v: unknown): boolean => v === undefined || v === null || (typeof v === "string" && !v.trim()) || (Array.isArray(v) && !v.length) || (typeof v === "object" && !Array.isArray(v) && !Object.keys(v as object).length);
/** A setting that holds several, however it was written: a draft from words may give one on its own, and the server takes either. */
export const many = (v: unknown): unknown[] => (Array.isArray(v) ? v : isBlank(v) ? [] : [v]);

/** The object or list a field's `of` points at. */
export function srcOf(graph: WorkflowGraph, config: Record<string, unknown>, of: string | undefined, crm: WorkflowModel): Src | null {
  if (!of) return null;
  const v = config[of];
  if (typeof v !== "string" || !v) return null;
  if (of === "objectId") return crm.objects.some((o) => o.id === v) ? { objectId: v } : null;
  if (of === "listId") return crm.lists.some((l) => l.id === v) ? { listId: v } : null;
  const t = tokenType(graph, v, crm);
  if (t?.listId && (t.kind === "entry" || t.kind === "entries")) return { listId: t.listId };
  return t?.objectId ? { objectId: t.objectId } : null;
}
export const attrsFor = (crm: Pick<Crm, "attrsOf">, src: Src | null): Attribute[] => (src ? crm.attrsOf(src) : []);
/** Kanbo works these out itself, so a workflow can't set them. */
export const settable = (a: Attribute) => !["formula", "interaction", "strength"].includes(a.type);

/* ---------- tokens in words ---------- */
const TRIGGER_WORDS: Record<string, string> = { record: "the record", entry: "the list entry", actor: "whoever did it", at: "the time it started", old: "the value before", new: "the new value", body: "Data received", query: "Address parameters" };
const pretty = (s: string) => { const t = s.replace(/_/g, " "); return t.charAt(0).toUpperCase() + t.slice(1); };

/** what the workspace's kinds of activity, their fields, and Kanbo's projects are called, by id, once they've been read (values.ts, MoreFields.tsx) */
const kindFields = new Map<string, string>();
export const nameKindField = (id: string, title: string): void => { kindFields.set(id, title); };
export const kindName = (id: string) => kindFields.get(id);
const kindField = (id: string) => kindFields.get(id);

/** "trigger.record.company.name" → "Company › Name"; a bare record → "the record". */
export function tokenWords(path: string, graph: WorkflowGraph): string {
  const p = splitPath(path);
  if (p[0] === "trigger") {
    const rest = p.slice(p[1] === "record" || p[1] === "entry" || p[1] === "body" ? 2 : 1);
    return p.length <= 2 || !rest.length ? TRIGGER_WORDS[p[1]] ?? pretty(p[1] ?? "trigger") : p[1] === "actor" ? TRIGGER_WORDS.actor : rest.map(pretty).join(" › ");
  }
  if (p[0] === "steps") {
    const b = graph.blocks[p[1]];
    if (!b) return "a deleted step";
    if (p[2] === "error") return `${blockTitle(b)} › What went wrong`;
    if (p[2] === "task" && p.length === 3) return `the task from ${blockTitle(b)}`;
    if (p[2] === "tasks" && p[3] === "first") return p[4] === "id" ? "the first task found" : `First task › ${pretty(p[4] ?? "")}`;
    if (b.type === "loop" && p[2] === "item" && p[3] === "id" && p.length === 4) return "the current task";
    const out = BLOCKS[b.type]?.outputs.find((x) => x.key === p[2]);
    const label = b.type === "loop" && p[2] === "item" ? "Current item" : out?.label ?? pretty(p[2] ?? "");
    return p.length > 3 ? `${label} › ${p.slice(3).map(pretty).join(" › ")}` : `${label} (${blockTitle(b)})`;
  }
  if (p[0] === "answers") return questionsOf(graph.trigger.config).find((q) => q.id === p[1])?.label.trim() || "an answer";
  if (p[0] === "activity" && p[1] === "values") return kindField(p[2] ?? "") ?? "a detail of the activity";
  if (p[0] === "run") return `{{${path}}}` === NOTHING ? "nothing" : "This run";
  return p.map(pretty).join(" › ");
}
/** Text with its tokens as words: "Follow up with ‹Name›". */
export function textWords(text: unknown, graph: WorkflowGraph): string {
  if (typeof text !== "string") return text === null || text === undefined ? "" : String(text);
  const whole = wholeToken(text);
  if (whole) return tokenWords(whole.path, graph);
  const seen = listTokens(text);
  let i = 0;
  return text.replace(/\{\{[^{}]*\}\}/g, () => { const t = seen[i++]; return t ? `‹${tokenWords(t.path, graph)}›` : ""; }).replace(/\s+/g, " ").trim();
}

/* ---------- a filter in words ---------- */
export function filterWords(f: unknown, crm: Crm): string {
  const g = f as FilterGroup | null | undefined;
  if (!g?.items?.length) return "";
  const ctx = crm.evalCtx();
  const one = (c: Condition | FilterGroup): string => {
    if ("items" in c) return c.items.length ? `(${c.items.map(one).filter(Boolean).join(c.join === "or" ? " or " : " and ")})` : "";
    try { return describeCondition(c, ctx); } catch { return "a condition"; }
  };
  return g.items.map(one).filter(Boolean).join(g.join === "or" ? " or " : " and ") || `${g.items.length} ${g.items.length === 1 ? "condition" : "conditions"}`;
}
export const compareWords = (c: Compare, g: WorkflowGraph): string => `${textWords(c.left, g) || "a value"} ${COMPARE_LABELS[c.op] ?? "is"}${c.op === "empty" || c.op === "not_empty" ? "" : ` ${textWords(c.right, g) || "…"}`}`;

/** A value being set, in words: an option's name, a teammate, the token's name. */
export function valueWords(attr: Attribute | undefined, v: unknown, graph: WorkflowGraph, crm: Crm): string {
  if (typeof v === "string" && v.includes("{{")) return textWords(v, graph);
  if (Array.isArray(v) && v.some((x) => typeof x === "string" && x.includes("{{"))) return v.map((x) => valueWords(attr, x, graph, crm)).join(", ");
  if (!attr) return typeof v === "object" ? "" : String(v ?? "");
  try { return formatValue(attr, v as never, crm.evalCtx()); } catch { return String(v ?? ""); }
}

/* ---------- cards ---------- */
const nameOf = (crm: Crm, id: unknown): string | undefined => (typeof id === "string" ? crm.object(id)?.plural ?? crm.list(id)?.name : undefined);
const people = (v: unknown, crm: Crm, g: WorkflowGraph): string => {
  const ids = many(v), team = crm.members.filter((m) => m.role !== "guest");
  if (team.length > 1 && team.every((m) => ids.includes(m.id))) return "Everyone";
  const names = ids.map((m) => (typeof m === "string" ? (m.includes("{{") ? textWords(m, g) : crm.member(m)?.name ?? "Someone who left") : "")).filter(Boolean);
  return names.length > 2 ? `${names[0]} and ${names.length - 1} others` : names.join(" and ");
};
const setting = (values: unknown, crm: Crm, g: WorkflowGraph): string => {
  const all = Object.entries((values ?? {}) as Record<Id, unknown>).filter(([, v]) => !isBlank(v));
  if (!all.length) return "";
  const said = all.slice(0, 2).map(([id, v]) => { const a = crm.attr(id); const w = valueWords(a, v, g, crm); return `${a?.title ?? "An attribute"}${w ? ` → ${w}` : ""}`; });
  return said.join(", ") + (all.length > 2 ? ` and ${all.length - 2} more` : "");
};
const DUE_WORDS: Record<string, string> = { overdue: "that are overdue", today: "due today", week: "due in the next week", none: "with no date" };
const UNIT = (n: unknown, unit: unknown) => `${n} ${Number(n) === 1 ? unit : `${unit}s`}`;

/** What a value a trigger waits for is called: an option, a teammate, a linked record, an amount or a day as they're shown. */
export function reaches(a: Attribute | undefined, x: string, crm: Crm): string {
  if (!a) return x;
  if (a.type === "record") return crm.peek(x)?.name || "a chosen record";
  const n = Number(x);
  if (["number", "currency", "rating"].includes(a.type) && x.trim() && Number.isFinite(n)) return formatValue(a, n, crm.evalCtx()) || x;
  if (a.type === "date" || a.type === "timestamp") return formatValue({ ...a, type: "date" }, x, crm.evalCtx()) || x;
  return a.config.options?.find((o) => o.id === x)?.title ?? crm.member(x)?.name ?? x;
}
export function triggerSummary(g: WorkflowGraph, crm: Crm): string {
  if (unseen(null, g, crm)) return UNSEEN;
  const c = g.trigger.config, only = filterWords(c.filter, crm);
  const where = nameOf(crm, c.listId) ?? nameOf(crm, c.objectId);
  const plus = only ? `, only when ${only}` : "";
  switch (g.trigger.type) {
    case "schedule": return describeSchedule(c as unknown as Schedule);
    case "webhook": return "When data is sent to it";
    case "manual": { const n = questionsOf(c).length; return n ? `Asks ${n === 1 ? "a question" : `${n} questions`} first` : "When someone presses Run"; }
    case "value_changed": case "entry_updated": {
      if (!where) return "";
      const a = crm.attr(String(c.attributeId ?? ""));
      const to = many(c.to).map((x) => reaches(a, String(x), crm));
      return a ? `${where}: ${a.title}${to.length ? ` becomes ${to.join(" or ")}` : " changes"}${plus}` : g.trigger.type === "entry_updated" ? `${where}: any change${plus}` : "";
    }
    case "note_created": case "task_created": case "call_logged": case "activity_logged": return `${c.kindId ? `${kindName(String(c.kindId)) ?? "One kind"}, on` : "On"} ${where ? where.toLowerCase() : "any record"}`;
    default: return where ? where + plus : "";
  }
}
export function blockSummary(b: WorkflowBlock, g: WorkflowGraph, crm: Crm): string {
  if (unseen(b.id, g, crm)) return UNSEEN;
  const c = b.config, on = (k = "record") => textWords(c[k], g);
  switch (b.type) {
    case "filter": case "if":
      if (c.check === "value") return (Array.isArray(c.conditions) ? c.conditions as Compare[] : []).filter((x) => x?.left).map((x) => compareWords(x, g)).join(c.join === "or" ? " or " : " and ");
      return filterWords(c.filter, crm);
    case "switch": return isBlank(c.value) ? "" : `${textWords(c.value, g)}: ${(Array.isArray(c.cases) ? c.cases as SwitchCase[] : []).map((x) => x.label || textWords(x.value, g)).filter(Boolean).join(", ") || "no cases yet"}`;
    case "loop": return isBlank(c.items) ? "" : `Each of ${textWords(c.items, g)}`;
    case "delay": return isBlank(c.amount) ? "" : `${UNIT(textWords(c.amount, g), c.unit ?? "day")}${c.businessDays && (c.unit ?? "day") === "day" ? ", working days only" : ""}`;
    case "delay_until": {
      if (isBlank(c.at)) return "";
      const n = Number(c.offsetDays ?? 0);
      return `${n ? `${UNIT(Math.abs(n), "day")} ${n < 0 ? "before" : "after"} ` : ""}${textWords(c.at, g)}${c.time ? ` at ${c.time}` : ""}`;
    }
    case "create_record": case "upsert_record": { const o = crm.object(String(c.objectId ?? "")); return o ? `${o.singular}${setting(c.values, crm, g) ? `: ${setting(c.values, crm, g)}` : ""}` : ""; }
    case "update_record": case "update_entry": return setting(c.values, crm, g);
    case "find_records": case "find_entries": { const n = nameOf(crm, c.listId) ?? nameOf(crm, c.objectId); return n ? `${n}${filterWords(c.filter, crm) ? ` where ${filterWords(c.filter, crm)}` : ""}` : ""; }
    case "add_to_list": case "remove_from_list": return nameOf(crm, c.listId) ?? "";
    case "create_task": { const project = kindName(String(c.projectId ?? "")); return isBlank(c.title) ? "" : `${textWords(c.title, g)}${isBlank(c.assignee) ? "" : `, for ${people(c.assignee, crm, g)}`}${project ? `, in ${project}` : ""}`; }
    case "find_tasks": { const who = people(c.assigneeId === undefined ? [] : [c.assigneeId].flat(), crm, g); return [`${c.done === true ? "Finished" : "Open"} tasks`, who && `for ${who}`, !isBlank(c.recordId) && `on ${textWords(c.recordId, g)}`, typeof c.due === "string" && c.due !== "any" && DUE_WORDS[c.due]].filter(Boolean).join(" "); }
    case "update_task": return isBlank(c.taskId) ? "" : `${textWords(c.taskId, g)}${c.done === "yes" ? ": tick it off" : c.done === "no" ? ": open it again" : ""}`;
    case "email_team": return isBlank(c.userIds) || isBlank(c.subject) ? "" : `${people(c.userIds, crm, g)}: ${textWords(c.subject, g)}`;
    case "approval": return isBlank(c.question) ? "" : `${isBlank(c.askIds) ? "Ask" : `Ask ${people(c.askIds, crm, g)}`}: ${textWords(c.question, g)}`;
    case "web_research": return textWords(c.question, g);
    case "complete_task": return c.which === "record" ? `Every open task on ${on()}` : isBlank(c.task) ? "" : textWords(c.task, g);
    case "create_note": case "log_activity": return textWords(c.title, g);
    case "notify": return isBlank(c.to) || isBlank(c.title) ? "" : `${people(c.to, crm, g)}: ${textWords(c.title, g)}`;
    case "send_email": return isBlank(c.subject) ? "" : `To ${textWords(c.to, g)}: ${textWords(c.subject, g)}`;
    case "enroll": return crm.sequences.find((s) => s.id === c.sequenceId)?.name ?? "";
    case "exit_sequence": return crm.sequences.find((s) => s.id === c.sequenceId)?.name ?? "Every sequence they're in";
    case "slack_message": return textWords(c.text, g);
    case "celebrate": return textWords(c.message, g);
    case "ai_prompt": return textWords(c.prompt, g);
    case "ai_classify": return (Array.isArray(c.labels) ? c.labels as { title: string }[] : []).map((l) => l.title).filter(Boolean).join(", ");
    case "ai_summarize": return c.what === "text" ? textWords(c.text, g) : on();
    case "enrich": return on();
    case "formula": return String(c.expr ?? "");
    case "adjust_time": return isBlank(c.amount) || isBlank(c.at) ? "" : `${textWords(c.at, g)} ${Number(c.amount) < 0 ? "minus" : "plus"} ${UNIT(Math.abs(Number(c.amount)) || textWords(c.amount, g), c.unit ?? "day")}`;
    case "aggregate": { const f = BLOCKS.aggregate.fields.find((x) => x.key === "fn")!.options!.find((x) => x.value === (c.fn ?? "count"))!; return isBlank(c.records) ? "" : `${f.label} of ${c.fn && c.fn !== "count" ? `${crm.attr(String(c.attributeId))?.title ?? "…"} in ` : ""}${textWords(c.records, g)}`; }
    case "random": return c.pick === "item" ? (isBlank(c.records) ? "" : `One of ${textWords(c.records, g)}`) : `A number from ${c.min ?? 1} to ${c.max ?? 100}`;
    case "round_robin": return people(c.members, crm, g);
    case "http_request": return isBlank(c.url) ? "" : `${c.method ?? "GET"} ${textWords(c.url, g)}`;
    case "parse_json": return textWords(c.text, g);
    default: return "";
  }
}
/* ---------- what this person can't see ---------- */
export const UNSEEN = "Uses something you can't see";
type Given = WorkflowModel & Pick<Crm, "isAdmin">;
const has = (xs: { id: Id }[] | undefined, id: unknown): boolean => !xs || xs.some((x) => x.id === id);
const conditions = (f: FilterGroup): Condition[] => (f.items ?? []).flatMap((x) => ("items" in x ? conditions(x) : [x]));
/** Does this step (null: the trigger) name an object, a list or a sequence this person can't see, or something about one? They're not told
 *  it's there, so it looks just like one that was deleted, and the workflow like a broken one. An admin sees everything: what's missing for them has gone. */
export function unseen(id: string | null, g: WorkflowGraph, crm: Given): boolean {
  const c = id === null ? g.trigger.config : g.blocks[id]?.config, fields = (id === null ? TRIGGERS[g.trigger.type] : BLOCKS[g.blocks[id]?.type])?.fields;
  if (crm.isAdmin || !c || !fields) return false;
  const missing = (a: unknown) => typeof a === "string" && !!a && !a.startsWith("$") && !has(crm.attributes, a);
  return fields.some((f) => {
    const v = c[f.key];
    if (isBlank(v) || !shown(f, fields, c)) return false;
    if (f.kind === "object") return !has(crm.objects, v);
    if (f.kind === "list") return !has(crm.lists, v);
    if (f.kind === "sequence") return !has(crm.sequences, v);
    // an attribute that isn't on something they can see was deleted
    const src = srcOf(g, c, f.kind === "formula" ? "record" : f.of, crm), home = !!src && (src.listId ? has(crm.lists, src.listId) : has(crm.objects, src.objectId));
    if (f.kind === "formula") return !!src && !home;
    if (f.kind === "filter") return conditions(v as FilterGroup).some(({ col, op, value }) => {
      if (op === "in_list" || op === "not_in_list") return many(value).some((x) => typeof x === "string" && !x.includes("{{") && !has(crm.lists, x));
      const way = col ? [...(col.via ?? []), sinceOf(col.attr) ?? col.attr] : [], at = way.findIndex(missing);
      if (at < 1) return at === 0 && !home;
      const to = crm.attributes.find((a) => a.id === way[at - 1])?.config.objects ?? [];       // reached through a link: is what it links to theirs to see?
      return !to.length || to.some((o) => !has(crm.objects, o));
    });
    return !home && (f.kind === "attribute" ? [v] : f.kind === "values" ? Object.keys(v as object) : f.kind === "date_from" ? [(v as { attributeId?: unknown }).attributeId] : []).some(missing);
  });
}
/** Anywhere in it, as it is now or as it's live, or in a value read through a record they can't open. It may be working as it should, and they
 *  couldn't tell: for them it's to look at, not to put right. */
export function hasUnseen(w: Pick<Workflow, "draft" | "published">, crm: Given): boolean {
  if (crm.isAdmin) return false;
  const lost = (g: WorkflowGraph, path: string): boolean => {
    const p = splitPath(path), type = (n: number) => tokenType(g, `{{${p.slice(0, n).join(".")}}}`, crm);
    if (type(p.length)) return false;
    for (let n = p.length - 1; n > 1; n--) { const t = type(n); if (t) return !!t.objectId && !has(crm.objects, t.objectId); }
    return false;
  };
  return [w.draft, w.published].some((g) => !!g && [null, ...Object.keys(g.blocks)].some((id) => unseen(id, g, crm) || listTokens(JSON.stringify((id === null ? g.trigger : g.blocks[id]).config ?? {})).some((t) => lost(g, t.path))));
}

export function cardFor(id: string | null, g: WorkflowGraph, crm: Crm): CardInfo {
  if (id === null) {
    const spec = TRIGGERS[g.trigger.type], sum = spec ? triggerSummary(g, crm) : "";
    return { icon: iconOf(g.trigger.type), tone: "trigger", kind: "Trigger", title: spec?.title ?? "Choose a trigger", summary: sum || (spec ? "Set this up" : "Choose what starts this"), empty: !sum };
  }
  const b = g.blocks[id], spec = b && BLOCKS[b.type];
  if (!b || !spec) return { icon: "alert", tone: "data", kind: "Step", title: "Unknown step", summary: "Delete it and add another", empty: true };
  const sum = blockSummary(b, g, crm);
  return { icon: iconOf(b.type), tone: toneOf(b.type), kind: spec.title, title: blockTitle(b), summary: sum || "Set this up", empty: !sum };
}
export function loopFoot(id: string, g: WorkflowGraph, crm: Crm): string {
  const b = g.blocks[id], t = b && tokenType(g, String(b.config.items ?? ""), crm);
  const o = t?.objectId ? crm.object(t.objectId) : undefined;
  return o ? `Then the next ${o.singular.toLowerCase()}` : "Then the next one";
}

/** Settings chosen from a list are "chosen"; the rest are filled in. */
const CHOSEN = new Set<ConfigField["kind"]>(["object", "list", "attribute", "options", "record", "records", "members", "mailbox", "sequence", "date", "weekdays", "timezone", "date_from", "activity_kind"]);
const FIRST_STEP = "Add a first step.";
export const wantsFirstStep = (p: WorkflowProblem) => p.blockId === "trigger" && !p.field && p.message === FIRST_STEP;

export const WEB_OFF = "Web research is off. An admin can turn it on in Settings.";
export const SLACK_OFF = "Slack isn't connected. An admin can connect it in Kanbo's settings.";
const BY_AI = new Set<BlockType>(["ai_prompt", "ai_classify", "ai_summarize", "web_research"]);
/** Does AI do this step? */
export const byAi = (type: string): boolean => BY_AI.has(type as BlockType);
type Setup = Partial<Pick<Crm, "settings" | "functions" | "ai">>;
/** Why a step of this kind would stop every time, as things are set up now. Null: it wouldn't. `slack`: is it connected? Null: not known. */
export const stepOff = (type: BlockType, crm: Setup, slack: boolean | null): string | null =>
  BY_AI.has(type) && crm.functions && crm.ai === false ? aiOff({ functions: true, ai: false })
    : type === "web_research" && crm.settings && !crm.settings.aiWeb ? WEB_OFF : type === "slack_message" && slack === false ? SLACK_OFF : null;
/** What the server would refuse, in the words the panel uses. */
export function validate(g: WorkflowGraph, crm: WorkflowModel & Setup, /** once they're read */ kinds: ActivityKind[] | null = null, /** is Slack connected? Null: not known, so nothing's said */ slack: boolean | null = null, /** Kanbo's projects they can add tasks to, once they're read */ projects: TaskProject[] | null = null): WorkflowProblem[] {
  const out: WorkflowProblem[] = [];
  const fieldsOf = (id: string) => (id === "trigger" ? TRIGGERS[g.trigger.type] : BLOCKS[g.blocks[id]?.type])?.fields ?? [];
  const kind = g.trigger.type === "activity_logged" && kinds?.find((k) => k.id === g.trigger.config.kindId);
  if (kind && kind.archived) out.push({ blockId: "trigger", field: "kindId", message: `Nobody can log “${kind.name}” now, so this never starts. Choose another kind.` });
  for (const p of validateGraph(g, kinds || projects ? Object.create(crm, { ...(kinds ? { activityKinds: { value: kinds } } : {}), ...(projects ? { projects: { value: projects } } : {}) }) as WorkflowModel : crm)) {
    const f = p.field ? fieldsOf(p.blockId).find((x) => x.key === p.field) : undefined;
    const message = f && p.message === `${f.label} is missing.` ? `${CHOSEN.has(f.kind) ? "Choose" : f.kind === "filter" || f.kind === "conditions" || f.kind === "values" || f.kind === "cases" || f.kind === "labels" || f.kind === "choices" ? "Add" : "Fill in"} “${f.label}”.`
      : p.message.replace(/\{\{([^{}]*)\}\}/g, (_m, path: string) => `“${tokenWords(path.trim(), g)}”`);
    out.push({ ...p, message });
  }
  // it would stop at this step every time
  for (const b of g.first ? subtree(g, g.first).map((id) => g.blocks[id]) : []) { const message = b && stepOff(b.type, crm, slack); if (message) out.push({ blockId: b.id, field: null, message }); }
  return out;
}
/** Problems by block ("" for the trigger), and in the order the steps run. */
export function problemsOf(g: WorkflowGraph, crm: WorkflowModel & Setup, kinds: ActivityKind[] | null = null, slack: boolean | null = null, projects: TaskProject[] | null = null): { list: WorkflowProblem[]; byBlock: Map<string, string[]> } {
  const order = new Map(["trigger", ...(g.first ? subtree(g, g.first) : [])].map((id, i) => [id, i]));
  const list = validate(g, crm, kinds, slack, projects).sort((a, b) => (order.get(a.blockId) ?? 1e6) - (order.get(b.blockId) ?? 1e6));
  const byBlock = new Map<string, string[]>();
  for (const p of list) { if (wantsFirstStep(p)) continue; const k = p.blockId === "trigger" ? "" : p.blockId; byBlock.set(k, [...(byBlock.get(k) ?? []), p.message]); }   // nothing's wrong with the trigger itself
  return { list, byBlock };
}
/** The first setting a new step can't do without, for the caret to land in. */
export function firstToFill(g: WorkflowGraph, id: string | null, crm: WorkflowModel): string | null {
  return validateGraph(g, crm).find((p) => p.blockId === (id ?? "trigger") && p.field)?.field ?? null;
}

const GETS_READY = new Set<BlockType>(["filter", "if", "switch", "loop", "delay", "delay_until", "find_records", "formula", "aggregate", "adjust_time"]);
/** A name from what it does, for one nobody has named: "Deal stage becomes Won: create task". */
export function suggestName(g: WorkflowGraph, crm: Crm): string {
  const c = g.trigger.config, o = crm.object(String(c.objectId ?? "")), l = crm.list(String(c.listId ?? "")), one = o?.singular ?? "Record", a = crm.attr(String(c.attributeId ?? ""));
  const to = many(c.to).map((x) => reaches(a, String(x), crm));
  const start = ((): string => {
    switch (g.trigger.type) {
      case "record_created": return `New ${one.toLowerCase()}`;
      case "record_updated": return `${one} updated`;
      case "value_changed": return a ? `${one} ${a.title.toLowerCase()} ${to.length ? `becomes ${to.join(" or ")}` : "changes"}` : `${one} changes`;
      case "entry_added": return `Added to ${l?.name ?? "a list"}`;
      case "entry_updated": return `${l?.name ?? "List"} updated`;
      case "schedule": return describeSchedule(c as unknown as Schedule);
      default: return TRIGGERS[g.trigger.type]?.title ?? "Workflow";
    }
  })();
  // what it does, past the steps that only choose, wait or look things up
  const all = (g.first ? subtree(g, g.first) : []).map((id) => g.blocks[id]).filter(Boolean), does = all.filter((x) => !GETS_READY.has(x.type));
  const b = does[0] ?? all[0] ?? null, t = b ? blockTitle(b) : "";
  // these are picked from a menu on the record, where how they start goes without saying
  if (b && ["record_action", "entry_action", "manual"].includes(g.trigger.type)) {
    const then = does[1] ? blockTitle(does[1]) : "";
    return `${t}${then ? `, then ${then.charAt(0).toLowerCase()}${then.slice(1)}` : ""}`.slice(0, 120);
  }
  return `${start}${t ? `: ${b!.title?.trim() ? t : t.charAt(0).toLowerCase() + t.slice(1)}` : ""}`.slice(0, 120);
}
export const UNNAMED = "New workflow";

/* ---------- starting points ---------- */
export const blankGraph = (type: TriggerType = "record_created", config: Record<string, unknown> = {}): WorkflowGraph => ({ trigger: { type, config: { ...defaultConfig(type), ...config } }, first: null, blocks: {} });

const BLOCK_WORDS: Partial<Record<BlockType, string>> = {
  find_tasks: "search lookup todo overdue", update_task: "change task reassign due tick", email_team: "mail tell teammates colleagues internal", approval: "ask approve decision yes no human sign off question", web_research: "ai search internet look up google find out",
  filter: "stop only continue condition", if: "branch condition split yes no", switch: "branch cases paths route", loop: "repeat each every iterate", delay: "pause sleep days", delay_until: "pause date before",
  create_record: "add new person company deal", update_record: "set change edit value stage owner", upsert_record: "find or create match", find_records: "search lookup query", create_task: "todo reminder follow up", notify: "alert notification tell",
  send_email: "mail message", enroll: "sequence outreach", ai_prompt: "gpt claude write generate", ai_classify: "categorise label sort", round_robin: "assign rotate share owner", http_request: "api webhook post fetch zapier", celebrate: "confetti won", formula: "calculate math", aggregate: "sum count average total",
};
export interface PickBlock { type: BlockType; title: string; description: string; group: string; keywords: string }
/** what does something first, then what decides and waits */
const GROUPS = ["Records", "Tasks and notes", "Messages", "Lists", "Conditions", "Timing", "AI and enrichment", "Values", "Connect"];
const rank = (g: string) => { const i = GROUPS.indexOf(g); return i < 0 ? GROUPS.length : i; };
export const PICK_BLOCKS: PickBlock[] = [...BLOCK_TYPES].sort((a, b) => rank(BLOCKS[a].group) - rank(BLOCKS[b].group)).map((type) => ({ type, title: BLOCKS[type].title, description: BLOCKS[type].description, group: BLOCKS[type].group, keywords: BLOCK_WORDS[type] ?? "" }));
export const PICK_TRIGGERS = TRIGGER_TYPES.map((type) => ({ type, title: TRIGGERS[type].title, description: TRIGGERS[type].description, group: TRIGGERS[type].group }));

/** A workflow someone can start by hand on these: published, on, and made for this object or list. */
export function runnableOn(g: WorkflowGraph | null, src: Src, objectId: Id | undefined): boolean {
  if (!g) return false;
  const c = g.trigger.config;
  if (g.trigger.type === "manual") return true;
  if (g.trigger.type === "record_action") return !!objectId && c.objectId === objectId;
  return g.trigger.type === "entry_action" && !!src.listId && c.listId === src.listId;
}

/** A step just added starts on the record it's most likely about: the item of the loop it's in, else the trigger's,
 *  else the latest one an earlier step gave. A default that can't work where it landed is cleared. */
export function settle(g: WorkflowGraph, id: string, crm: WorkflowModel): WorkflowGraph {
  const b = g.blocks[id];
  if (!b) return g;
  const root = "{{trigger.record}}";
  const have = new Set(tokensAt(g, id, crm).filter((t) => t.kind === "record" || t.kind === "entry").map((t) => t.token));
  const loop = loopsAround(g, id).pop();
  const near = [...(loop ? [`steps.${loop.id}.item`] : []), "trigger.record", ...upstream(g, id).reverse().flatMap((x) => (BLOCKS[x.type]?.outputs ?? []).filter((o) => o.kind === "record" || o.kind === "entry").map((o) => `steps.${x.id}.${o.key}`))].find((t) => have.has(t));
  const config = { ...b.config };
  let changed = false;
  for (const [k, v] of Object.entries(config)) {
    if (typeof v !== "string" || !v.includes("{{trigger.") || (near === "trigger.record" && tokenType(g, v, crm))) continue;
    // "links to" and the like can stay empty: the first of several found is nobody's choice
    if (near?.endsWith(".first") && !BLOCKS[b.type].fields.find((f) => f.key === k)?.required) { delete config[k]; changed = true; continue; }
    const next = near ? v.replace("{{trigger.record", `{{${near}`).replace("{{trigger.entry}}", `{{${near}}}`) : "";
    const ok = next && tokenType(g, next, crm);
    if (ok) config[k] = next; else if (v === root || !tokenType(g, v, crm)) delete config[k]; else continue;
    changed = true;
  }
  // sorting starts with the record it's most likely about, by name and as a whole
  if (b.type === "ai_classify" && near && tokenType(g, `{{${near}.name}}`, crm) && isBlank(config.input) && isBlank(config.record)) { config.record = `{{${near}}}`; config.input = `{{${near}.name}}`; changed = true; }
  // the task to change or tick off: the nearest one
  const key = b.type === "update_task" ? "taskId" : b.type === "complete_task" && config.which !== "record" ? "task" : null, task = key && isBlank(config[key]) ? taskOptions(valuesAt(g, id, crm))[0] : undefined;
  if (key && task) { config[key] = task.id; changed = true; }
  return changed ? patchBlock(g, id, { config }) : g;
}
