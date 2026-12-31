/* ============================================================
   KANBO CRM — workflows to start from. Each one is built against the
   workspace's own objects, lists and people when it's chosen, so what it
   can fill in is filled in, and what it can't shows up as something to
   finish. Tokens and blocks as in _shared/crm/workflow.ts.
   ============================================================ */
import type { Attribute, BlockType, Condition, FilterGroup, FilterOp, Id, RelativeRange, TriggerType, WorkflowBlock, WorkflowGraph } from "../../../../supabase/functions/_shared/crm/types";
import { defaultConfig, newBlock } from "../../../../supabase/functions/_shared/crm/workflow";
import type { Crm } from "../../contracts";
import { aiShown } from "../../data/backend";
import { byAi } from "./catalog";
import { SAMPLE_BODY } from "./sample";

export interface WorkflowTemplate {
  id: string; name: string; description: string; group: "Deals" | "People" | "Staying in touch" | "From outside";
  /** for the card: the trigger, then the steps worth showing */
  shows: [TriggerType, ...BlockType[]];
  /** only worth offering when the workspace has these objects */
  needs: ("companies" | "people" | "deals")[];
  build(crm: Crm): WorkflowGraph;
}

/* ---------- looking things up; what isn't there is left out ---------- */
function kit(crm: Crm) {
  const oid = (slug: string): Id | undefined => crm.object(slug)?.id;
  const at = (slug: string, attr: string): Attribute | undefined => { const id = oid(slug); return crm.attributes.find((a) => a.objectId === id && a.slug === attr && !a.archived); };
  const stage = (outcome: "won" | "lost" | "open"): Id[] => (at("deals", "stage")?.config.options ?? []).filter((o) => !o.archived && (o.outcome ?? "open") === outcome).map((o) => o.id);
  const firstStage = stage("open")[0] ?? at("deals", "stage")?.config.options?.find((o) => !o.archived)?.id;
  const values = (slug: string, v: Record<string, unknown>): Record<Id, unknown> => Object.fromEntries(Object.entries(v).flatMap(([k, x]) => { const a = at(slug, k); return a && x !== undefined ? [[a.id, x]] : []; }));
  const when = (slug: string, ...items: [string, FilterOp, unknown?, RelativeRange?][]): FilterGroup | undefined => {
    const list = items.flatMap(([attr, op, value, range]): Condition[] => { const id = attr.startsWith("$") ? attr : at(slug, attr)?.id; return id ? [{ col: { attr: id }, op, ...(value === undefined ? {} : { value }), ...(range ? { range } : {}) }] : []; });
    return list.length ? { join: "and", items: list } : undefined;
  };
  const team = crm.members.filter((m) => m.role !== "guest").map((m) => m.id);
  return { oid, at, stage, firstStage, values, when, team };
}

/** One path of steps, top to bottom; a step may carry branches of its own. */
interface Step { key: string; type: BlockType; title?: string; config: Record<string, unknown>; branches?: Record<string, Step[]>; continueOnError?: boolean }
const s = (key: string, type: BlockType, config: Record<string, unknown>, more: Partial<Step> = {}): Step => ({ key, type, config, ...more });
function graphOf(type: TriggerType, config: Record<string, unknown>, steps: Step[]): WorkflowGraph {
  const blocks: Record<string, WorkflowBlock> = {}, noRecord = type === "schedule" || type === "webhook";
  const clean = (c: Record<string, unknown>) => Object.fromEntries(Object.entries(c).filter(([, v]) => v !== undefined));
  const path = (list: Step[]): string | null => {
    let next: string | null = null;
    for (const x of [...list].reverse()) {
      const b = newBlock(x.type, x.key);
      if (x.title) b.title = x.title;
      if (x.continueOnError) b.continueOnError = true;
      if (noRecord) for (const [k, v] of Object.entries(b.config)) if (typeof v === "string" && v.includes("{{trigger.")) delete b.config[k];   // nothing to point at
      b.config = { ...b.config, ...clean(x.config) };
      for (const [o, sub] of Object.entries(x.branches ?? {})) b.next[o] = path(sub);
      if (next) b.next.next = next;
      blocks[x.key] = b;
      next = x.key;
    }
    return next;
  };
  const first = path(steps);
  return { trigger: { type, config: { ...defaultConfig(type), ...clean(config) } }, first, blocks };
}

const R = "{{trigger.record}}", r = (p: string, or?: string) => `{{trigger.record.${p}${or ? `|${or}` : ""}}}`;
const step = (k: string, p: string, or?: string) => `{{steps.${k}.${p}${or ? `|${or}` : ""}}}`;
const TZ = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "Europe/London"; } catch { return "Europe/London"; } };

export const TEMPLATES: WorkflowTemplate[] = [
  {
    id: "won-handover", name: "Hand over a won deal", group: "Deals", needs: ["deals"], shows: ["value_changed", "celebrate", "create_task", "create_task"],
    description: "The moment a deal is won, celebrate with the team and give its owner the first onboarding tasks.",
    build: (crm) => { const k = kit(crm); return graphOf("value_changed", { objectId: k.oid("deals"), attributeId: k.at("deals", "stage")?.id, to: k.stage("won") }, [
      s("party", "celebrate", { message: `${r("name")} is won`, record: R }),
      s("welcome", "create_task", { title: `Send a welcome note for ${r("name")}`, record: R, assignee: ["{{trigger.record.owner}}"], dueDays: 1 }, { title: "Welcome note" }),
      s("kickoff", "create_task", { title: `Book the kick-off call for ${r("name")}`, record: R, assignee: ["{{trigger.record.owner}}"], dueDays: 3 }, { title: "Kick-off call" }),
    ]); },
  },
  {
    id: "round-robin", name: "Share new people fairly", group: "People", needs: ["people"], shows: ["record_created", "filter", "round_robin", "update_record", "notify"],
    description: "Each new person without an owner goes to the next teammate in turn, and that teammate is told.",
    build: (crm) => { const k = kit(crm); return graphOf("record_created", { objectId: k.oid("people") }, [
      s("free", "filter", { check: "record", record: R, filter: k.when("people", ["owner", "empty"]) }, { title: "Only if nobody has them" }),
      s("turn", "round_robin", { members: k.team }),
      s("give", "update_record", { record: R, values: k.values("people", { owner: step("turn", "user") }) }, { title: "Make them the owner" }),
      s("tell", "notify", { to: [step("turn", "user")], title: `${r("name", "Someone new")} is yours`, body: "They were just added, and it's your turn.", record: R }),
    ]); },
  },
  {
    id: "gone-quiet", name: "Notice who's gone quiet", group: "Staying in touch", needs: ["companies"], shows: ["schedule", "find_records", "loop", "create_task"],
    description: "Every Monday, find companies with an owner but no contact for 30 days, and add a task to get back in touch.",
    build: (crm) => { const k = kit(crm); return graphOf("schedule", { every: "week", weekdays: [1], time: "08:30", timezone: TZ() }, [
      s("quiet", "find_records", { objectId: k.oid("companies"), filter: k.when("companies", ["owner", "not_empty"], ["last_interaction", "not_empty"], ["last_interaction", "before", "30 days ago"]), limit: 50 }, { title: "Quiet for 30 days" }),
      s("each", "loop", { items: step("quiet", "records"), limit: 50 }, { branches: { each: [
        s("nudge", "create_task", { title: `Get back in touch with ${step("each", "item.name")}`, record: step("each", "item"), assignee: [step("each", "item.owner")], dueDays: 2 }),
      ] } }),
    ]); },
  },
  {
    id: "form-to-deal", name: "Turn a form into a deal", group: "From outside", needs: ["companies", "people", "deals"], shows: ["webhook", "upsert_record", "upsert_record", "create_record", "notify"],
    description: "Your website form posts here. Kanbo finds or creates the company and the person, opens a deal, and tells the team.",
    build: (crm) => { const k = kit(crm); return graphOf("webhook", { sample: { body: SAMPLE_BODY, query: {}, at: "" } }, [
      s("company", "upsert_record", { objectId: k.oid("companies"), matchId: k.at("companies", "domains")?.id, values: k.values("companies", { name: "{{trigger.body.company}}", domains: "{{trigger.body.website}}" }) }, { title: "Their company" }),
      s("person", "upsert_record", { objectId: k.oid("people"), matchId: k.at("people", "email_addresses")?.id, values: k.values("people", { name: "{{trigger.body.name}}", email_addresses: "{{trigger.body.email}}", company: step("company", "record") }) }, { title: "The person" }),
      s("deal", "create_record", { objectId: k.oid("deals"), values: k.values("deals", { name: "{{trigger.body.company|New enquiry}} enquiry", stage: k.firstStage, owner: crm.me.id, associated_company: step("company", "record"), associated_people: [step("person", "record")] }) }, { title: "Open a deal" }),
      s("tell", "notify", { to: [crm.me.id], title: "New enquiry from {{trigger.body.name|the website}}", body: "{{trigger.body.message}}", record: step("deal", "record") }),
    ]); },
  },
  {
    id: "stuck-deals", name: "Unstick deals past their date", group: "Deals", needs: ["deals"], shows: ["schedule", "find_records", "loop", "notify"],
    description: "Each working morning, remind owners about open deals whose expected close has passed.",
    build: (crm) => { const k = kit(crm); return graphOf("schedule", { every: "week", weekdays: [1, 2, 3, 4, 5], time: "08:45", timezone: TZ() }, [
      s("late", "find_records", { objectId: k.oid("deals"), filter: k.when("deals", ["stage", "any_of", k.stage("open")], ["close_date", "before", "today"]), limit: 50 }, { title: "Open and overdue" }),
      s("each", "loop", { items: step("late", "records"), limit: 50 }, { branches: { each: [
        s("tell", "notify", { to: [step("each", "item.owner")], title: `${step("each", "item.name")} is past its close date`, body: "Move the date, or say how it ended.", record: step("each", "item") }),
      ] } }),
    ]); },
  },
  {
    id: "lost-try-again", name: "Try a lost deal again", group: "Deals", needs: ["deals"], shows: ["value_changed", "delay", "if", "create_task"],
    description: "Wait 90 days after a deal is lost. If it's still lost, its owner gets a task to check in.",
    build: (crm) => { const k = kit(crm); return graphOf("value_changed", { objectId: k.oid("deals"), attributeId: k.at("deals", "stage")?.id, to: k.stage("lost") }, [
      s("wait", "delay", { amount: 90, unit: "day" }),
      s("still", "if", { check: "record", record: R, filter: k.when("deals", ["stage", "any_of", k.stage("lost")]) }, { title: "Still lost?", branches: { yes: [
        s("nudge", "create_task", { title: `Check in about ${r("name")} again`, record: R, assignee: ["{{trigger.record.owner}}"], dueDays: 3 }),
      ] } }),
    ]); },
  },
  {
    id: "big-deal", name: "Tell the team about big deals", group: "Deals", needs: ["deals"], shows: ["record_created", "slack_message"],
    description: "Post to Slack whenever a new deal is worth £10,000 or more.",
    build: (crm) => { const k = kit(crm); return graphOf("record_created", { objectId: k.oid("deals"), filter: k.when("deals", ["value", "gte", 10000]) }, [
      s("post", "slack_message", { text: `New deal: ${r("name")}, worth ${r("value")}. ${r("owner.name", "Nobody yet")} is on it.` }),
    ]); },
  },
  {
    id: "big-deal-yes", name: "Get a yes on big deals", group: "Deals", needs: ["deals"], shows: ["record_created", "approval", "notify", "create_task"],
    description: "A new deal worth £50,000 or more is put to you first. Its owner gets a task if it's a yes and is told if it's a no, and either way your answer is kept as a note.",
    build: (crm) => { const k = kit(crm), owner = ["{{trigger.record.owner}}"]; return graphOf("record_created", { objectId: k.oid("deals"), filter: k.when("deals", ["value", "gte", 50000]) }, [
      s("ask", "approval", { question: `Go after ${r("name")}, worth ${r("value")}?`, choices: [{ id: "yes", label: "Go ahead" }, { id: "no", label: "Not this one" }], askIds: [crm.me.id], waitDays: 3 }, { title: "Is it a yes?", branches: {
        yes: [s("go", "create_task", { title: `Plan the pitch for ${r("name")}`, record: R, assignee: owner, dueDays: 2 }, { title: "Plan the pitch" })],
        no: [s("tell", "notify", { to: owner, title: `${r("name")} isn't one to go after`, body: `${step("ask", "name")} said so.`, record: R }, { title: "Tell the owner" })],
        timeout: [s("nudge", "notify", { to: [crm.me.id], title: `${r("name")} is still waiting for your answer`, record: R }, { title: "Remind me" })],
      } }),
      s("keep", "create_note", { record: R, title: "Do we go after it?", body: step("ask", "answer", "Nobody answered in time.") }, { title: "Keep the answer" }),
    ]); },
  },
  {
    id: "overdue-tasks", name: "Chase overdue tasks", group: "Staying in touch", needs: [], shows: ["schedule", "find_tasks", "loop", "notify"],
    description: "Every working morning, whoever has an overdue task is told which one it is.",
    build: () => graphOf("schedule", { every: "week", weekdays: [1, 2, 3, 4, 5], time: "08:30", timezone: TZ() }, [
      s("late", "find_tasks", { due: "overdue", limit: 50 }, { title: "Overdue tasks" }),
      s("each", "loop", { items: step("late", "tasks"), limit: 50 }, { title: "Each one", branches: { each: [
        s("tell", "notify", { to: [step("each", "item.assignee")], title: `Overdue: ${step("each", "item.title")}`, body: `It was due ${step("each", "item.due|date")}. Finish it, or move the date.` }),
      ] } }),
    ]),
  },
  {
    id: "new-company-brief", name: "Brief me on new companies", group: "People", needs: ["companies"], shows: ["record_created", "enrich", "ai_summarize", "create_note"],
    description: "Look up each new company, fill in what's missing, and leave a short AI summary as a note.",
    build: (crm) => { const k = kit(crm); return graphOf("record_created", { objectId: k.oid("companies"), filter: k.when("companies", ["domains", "not_empty"]) }, [
      s("look", "enrich", { record: R }, { continueOnError: true }),
      s("sum", "ai_summarize", { what: "record", record: R }),
      s("note", "create_note", { record: R, title: `About ${r("name")}`, body: step("sum", "text") }),
    ]); },
  },
  {
    id: "note-mood", name: "Catch unhappy customers in notes", group: "Staying in touch", needs: ["companies"], shows: ["note_created", "ai_classify", "if", "notify", "create_task"],
    description: "AI reads each new note about a company. If the customer sounds unhappy, you and the owner hear at once.",
    build: (crm) => { const k = kit(crm); return graphOf("note_created", { objectId: k.oid("companies") }, [
      s("mood", "ai_classify", { input: "{{trigger.text}}", labels: [{ title: "Unhappy", description: "Complaints, delays, thinking of leaving" }, { title: "Happy", description: "Praise, plans to grow" }, { title: "Neutral", description: "Anything else" }], record: R }, { title: "How do they sound?" }),
      s("bad", "if", { check: "value", conditions: [{ left: step("mood", "label"), op: "is", right: "Unhappy" }], join: "and" }, { title: "Unhappy?", branches: { yes: [
        s("tell", "notify", { to: ["{{trigger.record.owner}}", crm.me.id], title: `${r("name")} sounds unhappy`, body: step("mood", "reason"), record: R }),
        s("call", "create_task", { title: `Call ${r("name")} about their concerns`, record: R, assignee: ["{{trigger.record.owner}}"], dueDays: 1 }),
      ] } }),
    ]); },
  },
  {
    id: "call-follow-up", name: "Follow up after every call", group: "Staying in touch", needs: ["people"], shows: ["call_logged", "ai_prompt", "create_task"],
    description: "When a call is logged, AI picks out the next step and adds it to your tasks for tomorrow.",
    build: (crm) => { const k = kit(crm); return graphOf("call_logged", { objectId: k.oid("people") }, [
      s("next", "ai_prompt", { prompt: "From these call notes, write the single next step as a short task title that starts with a verb. No more than ten words.\n\nOutcome: {{trigger.outcome}}\nNotes: {{trigger.text}}", record: R, output: "text" }, { title: "Pick out the next step" }),
      s("task", "create_task", { title: step("next", "text"), record: R, assignee: ["{{trigger.actor.id}}"], dueDays: 1 }),
    ]); },
  },
  {
    id: "list-to-sequence", name: "Start emails from a list", group: "People", needs: ["people"], shows: ["entry_added", "filter", "enroll"],
    description: "Anyone added to a list starts an email sequence, as long as Kanbo has an address for them.",
    build: (crm) => { const k = kit(crm), people = k.oid("people"), list = crm.lists.find((l) => !l.archived && l.objectId === people); return graphOf("entry_added", { listId: list?.id }, [
      s("has", "filter", { check: "record", record: R, filter: k.when("people", ["email_addresses", "not_empty"]) }, { title: "Has an email address" }),
      s("go", "enroll", { sequenceId: crm.sequences.find((x) => x.published && x.enabled)?.id, record: R, mailboxId: crm.mailboxes.find((m) => m.enabled && m.userId === crm.me.id)?.id }),
    ]); },
  },
  {
    id: "weekly-round-up", name: "Friday pipeline round-up", group: "Deals", needs: ["deals"], shows: ["schedule", "find_records", "aggregate", "notify"],
    description: "Every Friday afternoon, add up the open pipeline and send everyone the total.",
    build: (crm) => { const k = kit(crm); return graphOf("schedule", { every: "week", weekdays: [5], time: "16:00", timezone: TZ() }, [
      s("open", "find_records", { objectId: k.oid("deals"), filter: k.when("deals", ["stage", "any_of", k.stage("open")]), limit: 250 }, { title: "Open deals" }),
      s("sum", "aggregate", { records: step("open", "records"), fn: "sum", attributeId: k.at("deals", "value")?.id }, { title: "Add up their value" }),
      s("tell", "notify", { to: k.team, title: `Open deals: ${step("open", "total")}, worth ${step("sum", "text", "nothing yet")}`, body: "Have a look before the weekend: is anything missing a next step?" }),
    ]); },
  },
  {
    id: "kick-off-button", name: "Kick-off at the press of a button", group: "People", needs: ["companies"], shows: ["record_action", "create_task", "create_task", "log_activity"],
    description: "Adds a Run button to companies. Press it to lay out the first week: brief, agenda and introductions.",
    build: (crm) => { const k = kit(crm), me = ["{{trigger.actor.id}}"]; return graphOf("record_action", { objectId: k.oid("companies") }, [
      s("brief", "create_task", { title: `Write the brief for ${r("name")}`, record: R, assignee: me, dueDays: 1 }, { title: "Brief" }),
      s("agenda", "create_task", { title: `Send ${r("name")} the kick-off agenda`, record: R, assignee: me, dueDays: 2 }, { title: "Agenda" }),
      s("intro", "create_task", { title: `Introduce ${r("name")} to the team`, record: R, assignee: me, dueDays: 5 }, { title: "Introductions" }),
      s("log", "log_activity", { record: R, kind: "other", title: "Kick-off started" }),
    ]); },
  },
];
/** All there are here: where AI isn't shown, without the ones it does a step of. */
export const everyTemplate = (crm: Pick<Crm, "ai" | "aiThere">): WorkflowTemplate[] => (aiShown(crm) ? TEMPLATES : TEMPLATES.filter((t) => !t.shows.some(byAi)));
/** What can be offered here, given the objects switched on. */
export const templatesFor = (crm: Crm): WorkflowTemplate[] => everyTemplate(crm).filter((t) => t.needs.every((slug) => crm.object(slug)?.enabled));
