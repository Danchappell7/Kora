// ============================================================
// KANBO CRM server — a workflow from a description. The model is told only
// what the person asking can open, and nothing it answers is trusted: every
// step, setting, ID and token is checked here, and nothing is saved. The app
// puts what comes back in a draft for them to look over.
// ============================================================
import { AiError, workflowDraft, type AiPorts } from "./ai.ts";
import { invalid, isId, levelOf, many, run } from "./serverDb.ts";
import { aboutUs } from "./serverAi.ts";
import { aiFor, levelOn, type Caller, type Deps } from "./server.ts";
import type { ActivityKind, BlockType, Condition, FilterGroup, Id, TriggerType, WorkflowBlock, WorkflowGraph } from "./types.ts";
import { BLOCKS, blockTitle, defaultConfig, outcomesOf, TRIGGERS, validateGraph, wellFormed, type ConfigField, type WorkflowModel, type WorkflowProblem } from "./workflow.ts";

type Obj = Record<string, unknown>;
const obj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const NO = "Kanbo couldn't turn that into a workflow. Try saying when it starts, then what happens.";
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

/** What this person can open, as the checks need it: anything else isn't there, so an ID of it is refused like a made-up one. */
async function modelFor(d: Deps, c: Caller): Promise<WorkflowModel> {
  const objects = c.model.objects.filter((o) => o.enabled && levelOn(c, o.id) >= 1), seen = new Set(objects.map((o) => o.id));
  const lists = c.model.lists.filter((l) => !l.archived && seen.has(l.objectId) && levelOf(c.model, c.userId, l.access) >= 1), inLists = new Set(lists.map((l) => l.id));
  const ws = c.model.workspaceId;
  const [sequences, mailboxes, activityKinds, projects] = await Promise.all([
    many<{ id: Id; name: string; published: unknown }>("crm_sequences", c.db.from("crm_sequences").select("id,name,published").eq("workspace_id", ws).limit(200)),
    run<{ id: Id; address: string }[]>(d.admin.from("crm_mailboxes").select("id,address").eq("workspace_id", ws).eq("user_id", c.userId).eq("enabled", true)),        // a workflow sends from its publisher's own
    many<ActivityKind>("crm_activity_kinds", c.db.from("crm_activity_kinds").select("*").eq("workspace_id", ws)),
    run<{ id: Id; name: string }[]>(c.db.rpc("crm_projects", { p_ws: ws })).catch(() => null),        // (only where a task may go: a draft can do without)
  ]);
  return {
    objects, lists, attributes: c.model.attributes.filter((a) => (a.objectId ? seen.has(a.objectId) : !!a.listId && inLists.has(a.listId))),
    sequences, mailboxes: mailboxes ?? [], members: c.model.members.filter((m) => m.role !== "guest").map((m) => ({ id: m.id, name: m.name })), activityKinds: activityKinds.filter((k) => !k.archived),
    projects: projects?.slice(0, 200).map(({ id, name }) => ({ id, name })),
  };
}
function inWords(m: WorkflowModel): unknown {
  const attrs = (by: (a: WorkflowModel["attributes"][number]) => boolean) => m.attributes.filter((a) => by(a) && !a.archived).sort((a, b) => a.position - b.position).slice(0, 80).map((a) => ({
    id: a.id, slug: a.slug, title: a.title, type: a.type, ...(a.multi ? { several: true } : {}), ...(a.required ? { required: true } : {}),
    ...(a.config.options?.length ? { options: a.config.options.filter((o) => !o.archived).slice(0, 60).map((o) => ({ id: o.id, title: o.title })) } : {}), ...(a.type === "record" ? { links_to: (a.config.objects ?? []).filter((id) => m.objects.some((o) => o.id === id)) } : {}),
  }));
  return {
    objects: m.objects.map((o) => ({ id: o.id, name: o.plural, attributes: attrs((a) => a.objectId === o.id) })),
    lists: m.lists.map((l) => ({ id: l.id, name: l.name, holds: l.objectId, attributes: attrs((a) => a.listId === l.id) })),
    sequences: (m.sequences ?? []).filter((s) => s.published).map(({ id, name }) => ({ id, name })), my_mailboxes: m.mailboxes, teammates: m.members,
    activity_kinds: (m.activityKinds ?? []).map((k) => ({ id: k.id, name: k.name })), kanbo_projects: m.projects,
  };
}
const settings = (fields: ConfigField[]) => Object.fromEntries(fields.map((f) => [f.key, { kind: f.kind, called: f.label, ...(f.required ? { required: true } : {}), ...(f.of ? { of: f.of } : {}), ...(f.when ? { when: f.when } : {}), ...(f.options ? { one_of: f.options.map((o) => o.value) } : {}), ...(f.help ? { help: f.help } : {}) }]));
const GUIDE = {
  triggers: Object.values(TRIGGERS).map((t) => ({ type: t.type, about: t.description, settings: settings(t.fields), gives: t.outputs.map((o) => o.key) })),
  steps: Object.values(BLOCKS).map((b) => ({ type: b.type, about: b.description, settings: settings(b.fields), ways_out: b.outcomes.map((o) => o.id), gives: b.outputs.map((o) => o.key) })),
  shapes: {
    values: "{attribute id: a value, an option's id, or text with tokens}", options: "[option id]", members: "[teammate's id, or a token for one]", keyvalue: "[{key, value}]", labels: "[{title, description}]",
    cases: "[{id, label, op, value}]; each id is a way out, and so are \"default\" (nothing matched) and \"next\" (afterwards, whichever it was)", conditions: "[{left, op, right}]", choices: "[{id, label}]; each id is a way out, and so are \"timeout\" (no answer) and \"next\" (afterwards, whatever the answer)", questions: "[{id, label, type, required, options}]", date_from: "{attributeId, days}", project: "an id from kanbo_projects",
  },
};

const HEADERS = "headers";
const hostOf = (v: unknown): string => { try { return new URL(String(v)).host.toLowerCase(); } catch { return ""; } };
/** A web request's header values are often keys: they stay here. */
const withoutSecrets = (g: WorkflowGraph): WorkflowGraph => ({ ...g, blocks: Object.fromEntries(Object.entries(g.blocks ?? {}).map(([id, b]) => [id, b.type === "http_request" && Array.isArray(b.config?.[HEADERS]) ? { ...b, config: { ...b.config, [HEADERS]: (b.config[HEADERS] as Obj[]).map((h) => ({ key: h?.key, value: "" })) } } : b])) });
/** Back where they were, when the step still calls the same place; on a changed address they're left out, to be typed again. */
const withSecrets = (b: WorkflowBlock, was: WorkflowBlock | undefined): WorkflowBlock => {
  if (b.type !== "http_request" || !Array.isArray(b.config[HEADERS]) || was?.type !== "http_request" || !Array.isArray(was.config?.[HEADERS])) return b;
  const had = was.config[HEADERS] as Obj[], same = !!hostOf(b.config.url) && hostOf(b.config.url) === hostOf(was.config.url);
  return { ...b, config: { ...b.config, [HEADERS]: (b.config[HEADERS] as Obj[]).map((h) => { const old = had.find((x) => x?.key === h?.key); return old && !h.value ? (same ? old : { key: h.key, value: "" }) : h; }) } };
};

/** The answer as a graph: only steps and settings that exist, each with its own ID. What can't be read that way is a problem. */
function readGraph(raw: unknown, was: WorkflowGraph | null): { graph: WorkflowGraph | null; problems: string[] } {
  if (!obj(raw) || !obj(raw.trigger) || !obj(raw.blocks)) return { graph: null, problems: ["The graph needs a trigger, first and blocks."] };
  const problems: string[] = [], type = raw.trigger.type as TriggerType, spec = Object.hasOwn(TRIGGERS, String(type)) ? TRIGGERS[type] : null;
  if (!spec) return { graph: null, problems: [`There's no trigger called ${String(type).slice(0, 60)}.`] };
  const only = (fields: ConfigField[], config: unknown, base: Obj, at: string) => {
    const given = obj(config) ? config : {};
    for (const k of Object.keys(given)) if (!fields.some((f) => f.key === k)) problems.push(`${at}: there's no setting called ${k.slice(0, 60)}.`);
    return { ...base, ...Object.fromEntries(Object.entries(given).filter(([k, v]) => v !== undefined && fields.some((f) => f.key === k))) };
  };
  const blocks: Record<string, WorkflowBlock> = {};
  for (const [id, b] of Object.entries(raw.blocks).slice(0, 200)) {
    if (!/^[\w-]{1,60}$/.test(id) || !obj(b) || !Object.hasOwn(BLOCKS, String(b.type))) { problems.push(`Step ${id.slice(0, 60)}: there's no step called ${String(obj(b) ? b.type : "").slice(0, 60)}.`); continue; }
    const kind = b.type as BlockType, block: WorkflowBlock = { id, type: kind, ...(typeof b.title === "string" && b.title.trim() ? { title: b.title.trim().slice(0, 120) } : {}), config: only(BLOCKS[kind].fields, b.config, defaultConfig(kind), `Step ${id}`), next: {}, ...(b.continueOnError === true ? { continueOnError: true } : {}) };
    const ways = new Set([...outcomesOf(block).map((o) => o.id), ...(block.continueOnError ? ["error"] : [])]);
    for (const [way, to] of Object.entries(obj(b.next) ? b.next : {})) {
      if (!ways.has(way)) problems.push(`Step ${id}: there's no way out called ${way.slice(0, 60)}. There are: ${[...ways].join(", ")}.`);
      else block.next[way] = typeof to === "string" && to ? to : null;
    }
    blocks[id] = withSecrets(block, was?.blocks?.[id]);
  }
  return { graph: { trigger: { type, config: only(spec.fields, raw.trigger.config, defaultConfig(type), "The trigger") }, first: typeof raw.first === "string" && raw.first ? raw.first : null, blocks }, problems };
}

/** IDs that name nothing this person can open. */
function madeUp(g: WorkflowGraph, m: WorkflowModel, was: WorkflowGraph | null): string[] {
  const known = new Set<string>([...m.objects, ...m.attributes, ...m.lists, ...m.sequences ?? [], ...m.mailboxes ?? [], ...m.members ?? [], ...m.activityKinds ?? [], ...m.projects ?? []].map((x) => x.id.toLowerCase()));
  for (const a of m.attributes) for (const o of a.config.options ?? []) known.add(o.id.toLowerCase());
  for (const k of m.activityKinds ?? []) for (const a of k.attributes ?? []) { known.add(a.id.toLowerCase()); for (const o of a.options ?? []) known.add(o.id.toLowerCase()); }
  for (const id of JSON.stringify(was ?? {}).match(UUID) ?? []) known.add(id.toLowerCase());          // the person's own workflow already had these
  const out = new Set<string>(), wrong = (what: string) => { out.add(what); };
  for (const id of JSON.stringify(g).match(UUID) ?? []) if (!known.has(id.toLowerCase())) wrong(`${id} isn't in the workspace.`);
  // an option, a teammate and a kind of thing by its words is as wrong as a made-up ID
  const option = (attrId: string, v: unknown) => {
    const a = m.attributes.find((x) => x.id === attrId);
    if (a && (a.type === "select" || a.type === "status")) for (const x of Array.isArray(v) ? v : [v]) if (typeof x === "string" && x && !x.includes("{{") && !(a.config.options ?? []).some((o) => o.id === x && !o.archived)) wrong(`${a.title} has no option with the id "${x.slice(0, 60)}".`);
    if (a?.type === "user") for (const x of Array.isArray(v) ? v : [v]) if (typeof x === "string" && x && !x.includes("{{") && x !== "$me" && !isId(x as unknown)) wrong(`${a.title} takes a teammate's id, not "${x.slice(0, 60)}".`);
  };
  const conditions = (f: unknown): void => { for (const n of (obj(f) && Array.isArray(f.items) ? f.items : []) as (Condition | FilterGroup)[]) { if (!obj(n)) continue; if ("items" in n) conditions(n); else { const attr = String((n as Condition).col?.attr ?? ""); if (!attr.startsWith("$") && !known.has(attr.toLowerCase())) wrong(`"${attr.slice(0, 60)}" isn't an attribute's id.`); option(attr, (n as Condition).value); } } };
  const check = (fields: ConfigField[], config: Obj) => {
    for (const f of fields) {
      const v = config[f.key];
      if (f.kind === "filter") conditions(v);
      if (f.kind === "values" && obj(v)) for (const [id, x] of Object.entries(v)) option(id, x);
      if (f.kind === "options") option(String(config[f.of ?? ""] ?? ""), v);
      if (f.kind === "members") for (const x of Array.isArray(v) ? v : []) if (typeof x !== "string" || (!x.includes("{{") && !known.has(x.toLowerCase()))) wrong(`"${String(x).slice(0, 60)}" isn't a teammate's id.`);
      if (f.options && typeof v === "string" && v && !f.options.some((o) => o.value === v)) wrong(`${f.label} can't be "${v.slice(0, 60)}". It's one of: ${f.options.map((o) => o.value || "(blank)").join(", ")}.`);
    }
  };
  check(TRIGGERS[g.trigger.type].fields, g.trigger.config);
  for (const b of Object.values(g.blocks)) check(BLOCKS[b.type].fields, b.config);
  return [...out];
}

const LEFT_TO_THEM = new Set(["mailboxId", "sequenceId", "url"]);
export async function draftWorkflow(d: Deps, c: Caller, q: { description?: unknown; current?: unknown }): Promise<{ name: string; graph: WorkflowGraph; notes: string[] }> {
  const description = String(q.description ?? "").trim();
  if (!description) throw invalid("Say what the workflow should do.");
  if (description.length > 2000) throw invalid("Keep it under 2,000 characters.");
  const current = obj(q.current) && obj(q.current.trigger) && obj(q.current.blocks) ? wellFormed(q.current as unknown as WorkflowGraph) : null;
  if (JSON.stringify(current ?? {}).length > 200_000) throw invalid("This workflow is too long to change with words.");
  const model = await modelFor(d, c), ai: AiPorts = { ...aiFor(d, c.userId), about: await aboutUs(c) };
  if (!ai.key) throw new AiError("no_key");
  if (!(await ai.spend())) throw new AiError("daily_limit");
  // what was already wrong in the workflow they're changing isn't this change's to put right
  const same = (p: WorkflowProblem) => `${p.blockId}|${p.field}|${p.message}`;
  const before = new Set(current ? validateGraph(current, model).map(same) : []);
  const ask = { description, guide: GUIDE, workspace: inWords(model), current: current ? withoutSecrets(current) : null };
  let wrong: { answer: string; problems: string[] } | undefined;
  for (let go = 0; go < 2; go++) {
    const { raw, answer } = await workflowDraft({ ...ask, wrong }, ai);
    const { graph, problems } = answer ? readGraph(answer.graph, current) : { graph: null, problems: ["That wasn't one JSON object with a graph in it."] };
    if (graph) {
      problems.push(...madeUp(graph, model, current));
      const found = validateGraph(graph, model).filter((p) => !before.has(same(p)));
      const config = (p: WorkflowProblem) => (p.blockId === "trigger" ? graph.trigger.config : graph.blocks[p.blockId]?.config);
      // a mailbox, a web address: theirs to choose, and the editor shows where. On the second go, so is any other setting it left empty.
      const blank = (p: WorkflowProblem) => !!p.field && / is missing\.$/.test(p.message) && !config(p)?.[p.field] && (go > 0 || LEFT_TO_THEM.has(p.field));
      problems.push(...found.filter((p) => !blank(p)).map((p) => `${p.blockId === "trigger" ? "The trigger" : `Step ${p.blockId}`}${p.field ? `, ${p.field}` : ""}: ${p.message}`));
      if (!problems.length) {
        const todo = found.filter(blank).map((p) => `${p.blockId === "trigger" ? "Trigger" : blockTitle(graph.blocks[p.blockId])}: ${p.message}`);
        const said = (Array.isArray(answer?.notes) ? answer!.notes : []).filter((n): n is string => typeof n === "string" && !!n.trim()).map((n) => n.replace(/\s*—\s*/g, ", ").trim().slice(0, 300));
        const name = String(answer?.name ?? "").replace(/\s*—\s*/g, ", ").replace(/\s+/g, " ").trim().slice(0, 120) || "New workflow";
        return { name, graph, notes: [...said.slice(0, 10), ...todo.slice(0, 10)] };
      }
    }
    wrong = { answer: raw, problems };
  }
  throw invalid(NO);
}
