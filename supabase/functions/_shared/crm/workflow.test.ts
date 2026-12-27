// The catalogue, the checks before publishing, tokens in settings, schedules, and running a graph.
import { describe, expect, it } from "vitest";
import type { AttrConfig, Attribute, AttrType, BlockType, CrmObject, CrmRecord, Id, TriggerType, WorkflowBlock, WorkflowGraph, WorkflowRun } from "./types.ts";
import type { TokenCtx } from "./tokens.ts";
import {
  answered, asDate, BLOCK_GROUPS, BLOCK_TYPES, BLOCKS, compare, defaultConfig, describeSchedule, goesRound, newBlock, newRun, nextRun, outcomesOf, resolveConfig, resolveTokens, readJson, runGraph, tokensAt, triggerMatches, TRIGGERS, validateGraph, WorkflowError, type RunPorts, type WorkflowModel,
} from "./workflow.ts";

const A = (objectId: string, slug: string, type: AttrType, config: AttrConfig = {}, more: Partial<Attribute> = {}): Attribute => ({
  id: `${objectId}.${slug}`, workspaceId: "w", objectId, listId: null, slug, title: slug[0].toUpperCase() + slug.slice(1), description: "", type, config, multi: false, required: false, unique: false, system: false, archived: false, position: 0, defaultValue: null, ...more,
} as Attribute);
const stages = [{ id: "lead", title: "Lead", color: "grey" as const }, { id: "won", title: "Won", color: "green" as const }];
const attributes = [
  A("deals", "name", "text", {}, { required: true }), A("deals", "value", "currency", { currency: "GBP" }), A("deals", "stage", "status", { options: stages }), A("deals", "close", "date"), A("deals", "owner", "user"), A("deals", "company", "record", { objects: ["companies"] }),
  A("companies", "name", "text"), A("companies", "domains", "domain", {}, { multi: true }), A("companies", "deals", "record", { objects: ["deals"] }, { multi: true }),
];
const objects = [{ id: "deals", slug: "deals" }, { id: "companies", slug: "companies" }] as unknown as CrmObject[];
const model: WorkflowModel = { objects, attributes, lists: [], sequences: [{ id: "s1", name: "Welcome", published: null }], mailboxes: [{ id: "m1", address: "a@b.c" }], members: [] };
const rec = (id: string, objectId: string, name: string, values: Record<string, unknown> = {}): CrmRecord => ({
  id, workspaceId: "w", objectId, name, values: Object.fromEntries(Object.entries({ name, ...values }).map(([k, v]) => [`${objectId}.${k}`, v])), comms: null, logoUrl: null, createdAt: "2026-12-01T10:00:00Z", createdBy: "u1", createdSource: "person", updatedAt: "2026-12-01T10:00:00Z",
} as CrmRecord);
const records = [rec("d1", "deals", "Big", { value: 100, stage: "lead", close: "2026-12-30", company: ["c1"] }), rec("d2", "deals", "Small", { value: 5, stage: "won" }), rec("d3", "deals", "Third", { value: 20, stage: "lead" }), rec("c1", "companies", "Acme", { domains: ["acme.com"], deals: ["d1", "d2"] })];
const ctx: TokenCtx = {
  attrs: new Map(attributes.map((a) => [a.id, a])), objects: new Map(objects.map((o) => [o.id, o])), record: (id) => records.find((r) => r.id === id), me: null, now: new Date("2026-12-28T09:00:00Z"), tz: "Europe/London", currency: "GBP", memberName: () => undefined,
};
const ref = (id: string) => { const r = records.find((x) => x.id === id)!; return { $record: id, objectId: r.objectId, name: r.name }; };
const b = (id: string, type: BlockType, config: Record<string, unknown> = {}, next: Record<string, string | null> = {}, more: Partial<WorkflowBlock> = {}): WorkflowBlock => ({ id, type, config: { ...defaultConfig(type), ...config }, next, ...more });
const graph = (blocks: WorkflowBlock[], trigger: { type: TriggerType; config?: Record<string, unknown> } = { type: "record_created", config: { objectId: "deals" } }): WorkflowGraph =>
  ({ trigger: { type: trigger.type, config: trigger.config ?? {} }, first: blocks[0]?.id ?? null, blocks: Object.fromEntries(blocks.map((x) => [x.id, x])) });
const run = (trigger: Record<string, unknown> = { record: ref("d1") }): WorkflowRun => newRun({ id: "r", workspaceId: "w", workflowId: "wf", version: 1, trigger, now: "2026-12-28T09:00:00Z" });

/** Ports that write down what was done. */
function world(perform: (block: WorkflowBlock, config: Record<string, unknown>, n: number) => Record<string, unknown> | void = () => {}) {
  const w = { time: Date.parse("2026-12-28T09:00:00Z"), did: [] as string[], keys: [] as string[], saved: [] as WorkflowRun[], waits: [] as number[], alive: true };
  const ports: RunPorts = {
    now: () => new Date(w.time), read: async (fn) => fn(ctx), random: () => 0.5, wait: async (ms) => { w.waits.push(ms); },
    async perform(block, config, meta) { w.did.push(`${block.id}:${String(config.title ?? config.text ?? config.url ?? "")}`); w.keys.push(meta.key); return { output: perform(block, config, w.did.length) ?? {} }; },
    async save(r) { w.saved.push(structuredClone(r)); return w.alive; },
  };
  return { w, ports };
}
const note = (id: string, title: string, next: Record<string, string | null> = {}, more: Partial<WorkflowBlock> = {}) => b(id, "create_note", { title }, next, more);

describe("the catalogue", () => {
  it("says everything the editor draws from, for every step and trigger", () => {
    expect(BLOCK_TYPES).toHaveLength(Object.keys(BLOCKS).length);
    for (const spec of [...Object.values(BLOCKS), ...Object.values(TRIGGERS)]) {
      expect(spec.title && spec.description && spec.icon, spec.type).toBeTruthy();
      expect(`${spec.title}${spec.description}${JSON.stringify(spec.fields)}`, spec.type).not.toContain("—");
      const keys = spec.fields.map((x) => x.key);
      expect(new Set(keys).size, spec.type).toBe(keys.length);
      for (const x of spec.fields) {
        expect(x.label, `${spec.type}.${x.key}`).toBeTruthy();
        if (x.kind === "select") expect(x.options?.length, `${spec.type}.${x.key}`).toBeGreaterThan(1);
        if (x.of) expect(keys, `${spec.type}.${x.key} is about ${x.of}`).toContain(x.of);
        if (x.when) expect(keys).toContain(x.when.key);
      }
    }
    for (const x of Object.values(BLOCKS)) { expect(BLOCK_GROUPS).toContain(x.group); expect(x.outcomes.length).toBeGreaterThan(0); }
  });
  it("starts a step with its defaults and offers a way out for a failure when asked", () => {
    const d = newBlock("delay", "d");
    expect(d.config).toMatchObject({ amount: 1, unit: "day" });
    expect(outcomesOf(d).map((o) => o.id)).toEqual(["next"]);
    expect(outcomesOf({ ...d, continueOnError: true }).map((o) => o.id)).toEqual(["next", "error"]);
    expect(outcomesOf(b("s", "switch", { cases: [{ id: "k1", label: "Hot", op: "is", value: "hot" }] })).map((o) => o.label)).toEqual(["Hot", "Anything else", "Afterwards"]);
  });
  it("gives every step with several paths one more, for what follows whichever was taken", () => {
    const ways = (type: BlockType, more: Partial<WorkflowBlock> = {}) => outcomesOf(b("x", type, {}, {}, more)).map((o) => o.id);
    expect([ways("if"), ways("approval"), ways("loop")]).toEqual([["yes", "no", "next"], ["yes", "no", "timeout", "next"], ["each", "next"]]);
    expect(ways("approval", { continueOnError: true })).toEqual(["yes", "no", "timeout", "next", "error"]);
    // any step that can go more than one way has it, whatever is added later
    for (const spec of Object.values(BLOCKS)) if (spec.outcomes.length > 1 || spec.outcomes[0].id !== "next") expect(spec.outcomes.at(-1), spec.type).toEqual({ id: "next", label: "Afterwards" });
  });
});

describe("checking before publishing", () => {
  const problems = (g: WorkflowGraph) => validateGraph(g, model).map((p) => `${p.blockId}: ${p.message}`);
  it("holds the newer steps to what they can do", () => {
    const says = (type: BlockType, config: Record<string, unknown>) => problems(graph([b("a", type, config)])).join(" | ");
    expect(says("web_research", { recordId: "{{trigger.record}}", question: "Is it true that {{trigger.record.name}}?" })).toContain("Type the question itself");
    expect(says("web_research", { recordId: "{{trigger.record}}", question: "Are they hiring?" })).toBe("");
    expect(says("update_task", { taskId: "x" })).toContain("Choose something to change on the task.");
    expect(says("create_task", { title: "x", dueFrom: { attributeId: "deals.stage", days: 1 } })).toContain("Choose the date to count from.");
    expect(says("create_task", { title: "x", dueFrom: { attributeId: "deals.close", days: -3 } })).toBe("");
    expect(says("approval", { question: "Go?", askIds: ["u1"], choices: [{ id: "yes", label: "Yes" }, { id: "no", label: "No" }], waitDays: 90 })).toContain("Wait for between 1 and 30 days.");
    expect(says("email_team", { userIds: Array.from({ length: 21 }, (_, i) => `u${i}`), subject: "x", body: "x" })).toContain("Email up to 20 people.");
    expect(says("create_note", { record: "{{trigger.record}}", title: "{{nowhere.at_all}}" })).toContain("Kanbo doesn't know");
  });
  it("won't have two cases, or two answers, that share a way out", () => {
    const g = (ids: string[]) => graph([b("s", "switch", { value: "x", cases: ids.map((id) => ({ id, label: id, op: "is", value: "x" })) })]);
    expect(validateGraph(g(["one", "two"]), model)).toEqual([]);
    for (const ids of [["one", "one"], ["default"], ["error"], ["stop"], ["started"], ["waiting"], ["next"], ["a b"], [""]]) expect([ids, validateGraph(g(ids), model).map((p) => p.field)]).toEqual([ids, ["cases"]]);
    const q = (id: string) => graph([b("q", "approval", { askIds: ["{{trigger.actor.id}}"], question: "Go?", choices: [{ id, label: "Yes" }, { id: "no", label: "No" }] })]);
    expect(validateGraph(q("yes"), model)).toEqual([]);
    for (const id of ["stop", "started", "timeout", "next", "no"]) expect([id, validateGraph(q(id), model).map((p) => p.field)]).toEqual([id, ["choices"]]);
  });

  it("wants labels with names, as nothing can be sorted without them", () => {
    const said = (labels: unknown) => validateGraph(graph([b("c", "ai_classify", { input: "x", labels })]), model).map((p) => p.message);
    expect(said(["Hot", "Cold"])).toContain("Add at least two labels.");
    expect(said([{ title: "Hot" }, { title: " " }])).toContain("Add at least two labels.");
    expect(said([{ title: "Hot" }, { title: "Cold" }])).toEqual([]);
  });

  it("passes a graph that's ready", () => {
    expect(problems(graph([b("a", "if", { filter: { join: "and", items: [{ col: { attr: "deals.stage" }, op: "is", value: ["won"] }] } }, { yes: "n", no: null }), note("n", "{{trigger.record.company.name}} won {{trigger.record.value}}")]))).toEqual([]);
  });
  it("names what's missing and where", () => {
    expect(problems(graph([]))).toEqual(["trigger: Add a first step."]);
    expect(problems(graph([note("n", "")]))).toEqual(["n: Title is missing."]);
    expect(problems(graph([note("n", "Hi")], { type: "record_created", config: { objectId: "gone" } }))[0]).toMatch(/isn't there any more/);
    expect(problems(graph([b("c", "create_record", { objectId: "deals", values: { "deals.value": 5 } })]))).toEqual(["c: Name is required."]);
    expect(problems(graph([b("h", "http_request", { url: "http://example.com" })]))).toEqual(["h: The address must start with https://."]);
    expect(problems(graph([b("e", "enroll", { sequenceId: "s1", mailboxId: "m1" })]))).toEqual(['e: Publish "Welcome" first.']);
    expect(problems(graph([b("d", "delay")], { type: "schedule", config: { every: "week", weekdays: [] } }))).toEqual(["trigger: Choose at least one day."]);
  });
  it("only lets a step use what has run before it", () => {
    const find = b("f", "find_records", { objectId: "deals" }, { next: "l" });
    const loop = (inside: string, after: string) => graph([find, b("l", "loop", { items: "{{steps.f.records}}" }, { each: "i", next: "o" }), note("i", inside), note("o", after)]);
    expect(problems(loop("{{steps.l.item.name}}", "{{steps.l.count}} deals"))).toEqual([]);
    expect(problems(loop("{{steps.o.note}}", "ok"))[0]).toMatch(/^i: It uses a value from a step that doesn't run before it/);
    expect(problems(loop("ok", "{{steps.l.item.name}}"))[0]).toMatch(/already finished/);
    expect(problems(loop("{{trigger.record.colour}}", "ok"))[0]).toMatch(/isn't there any more/);
    expect(tokensAt(loop("x", "y"), "i", model).map((t) => t.token)).toEqual(expect.arrayContaining(["trigger.record.company.domains", "steps.f.count", "steps.l.item.stage"]));
    expect(tokensAt(loop("x", "y"), "o", model).map((t) => t.token)).not.toContain("steps.l.item.stage");
  });
  it("lets a step under Afterwards use what the question found, and says why it can't use one path's steps", () => {
    const g = (after: string) => graph([b("q", "approval", { askIds: ["{{trigger.actor.id}}"], question: "Go?" }, { yes: "f", no: null, next: "z" }, { title: "Go for it?" }), b("f", "find_records", { objectId: "deals" }), note("z", after)]);
    expect(problems(g("{{steps.q.answer}} from {{steps.q.name}}"))).toEqual([]);
    expect(problems(g("{{steps.f.count}}"))).toEqual(['z: It uses a value from "Find records", which only runs on one path of "Go for it?".']);
    expect(tokensAt(g("x"), "z", model).map((t) => t.token)).toEqual(expect.arrayContaining(["steps.q.answer", "steps.q.name"]));
    expect(tokensAt(g("x"), "z", model).map((t) => t.token)).not.toContain("steps.f.count");
  });
  it("counts a setting nobody touched as its default, and ignores one that isn't showing", () => {
    const bare = (id: string, type: BlockType, config: Record<string, unknown>): WorkflowBlock => ({ id, type, config, next: {} });
    const webhook = { type: "webhook" as const };
    expect(problems(graph([bare("d", "delay", {})]))).toEqual([]);
    expect(problems(graph([b("i", "if", { check: "value", conditions: [{ left: "{{trigger.body.plan}}", op: "is", right: "gold" }] })], webhook))).toEqual([]);
    expect(problems(graph([bare("n", "create_note", { title: "Hi" })], webhook))).toEqual(["n: Record is missing."]);
    expect(problems(graph([b("t", "create_task", { title: "Look in" })], webhook))).toEqual([]);                  // its record is optional
  });
  it("won't have two ways into one step", () => {
    expect(problems(graph([b("a", "if", { check: "value", conditions: [{ left: "1", op: "is", right: "1" }] }, { yes: "n", no: "n" }), note("n", "x")]))).toEqual(["n: Two steps lead here. Each step can follow only one other. For one that runs whichever path was taken, use Afterwards."]);
  });
});

describe("a step that sets its own workflow off", () => {
  type On = Parameters<typeof graph>[1];
  const list = { ...model, lists: [{ id: "l", objectId: "deals" }] as unknown as WorkflowModel["lists"], attributes: [...attributes, { ...A("deals", "note", "text"), id: "l.note", objectId: null, listId: "l" } as unknown as Attribute] };
  const round = (on: On, ...steps: WorkflowBlock[]) => goesRound(graph(steps, on), steps[steps.length - 1].id, list);
  const next = { next: "x" }, deals = { objectId: "deals" }, made = b("a", "create_record", { objectId: "companies", values: { "companies.name": "x" } }, next);
  const updated: On = { type: "record_updated", config: deals }, closes: On = { type: "value_changed", config: { ...deals, attributeId: "deals.close" } };
  const set = (values: Record<string, unknown>, more: Record<string, unknown> = {}) => b("x", "update_record", { values, ...more });

  it("is told apart from one that doesn't: one more of the same, or a value that's new each time", () => {
    expect(round({ type: "record_created", config: deals }, b("x", "create_record", { objectId: "deals", values: { "deals.name": "Copy" } }))).toBe(true);
    expect(round({ type: "record_created", config: deals }, b("x", "create_record", { objectId: "companies", values: { "companies.name": "Copy" } }))).toBe(false);
    expect(round(updated, set({ "deals.close": "{{trigger.at}}" }))).toBe(true);
    expect(round(updated, b("a", "ai_prompt", { prompt: "?" }, next), set({ "deals.name": "{{steps.a.text}}" }))).toBe(true);
    expect(round(updated, made, set({ "deals.company": "{{steps.a.record}}" }))).toBe(true);
    expect(round(closes, set({ "deals.close": "{{trigger.old}}" }))).toBe(true);                       // putting back what it was: back and forth
    expect(round(closes, set({ "deals.name": "{{trigger.at}}" }))).toBe(false);                        // another attribute doesn't start it
    expect(round(updated, made, b("x", "update_record", { record: "{{steps.a.record}}", values: { "companies.name": "{{trigger.at}}" } }))).toBe(false);
    expect(round(updated, b("x", "upsert_record", { objectId: "deals", matchId: "deals.name", values: { "deals.name": "{{trigger.at}}", "deals.value": "1" } }))).toBe(false);
    for (const [type, step] of [["note_created", b("x", "create_note", { title: "t" })], ["task_created", b("x", "create_task", { title: "t" })], ["call_logged", b("x", "log_activity", { kind: "call", title: "t" })], ["activity_logged", b("x", "log_activity", { title: "t" })]] as [TriggerType, WorkflowBlock][]) {
      expect(round({ type }, step), type).toBe(true);
      expect(round({ type, config: deals }, step), type).toBe(true);
      expect(round({ type, config: { objectId: "companies" } }, made, { ...step, config: { ...step.config, record: "{{steps.a.record}}" } }), type).toBe(true);
      expect(round({ type, config: deals }, made, { ...step, config: { ...step.config, record: "{{steps.a.record}}" } }), type).toBe(false);
    }
    expect(round({ type: "call_logged" }, b("x", "log_activity", { title: "t" }))).toBe(false);
    expect(round({ type: "entry_added", config: { listId: "l" } }, b("x", "add_to_list", { listId: "l" }))).toBe(false);          // it's there already
    expect(round({ type: "entry_added", config: { listId: "l" } }, b("x", "add_to_list", { listId: "l", once: false }))).toBe(true);
    expect(round({ type: "entry_added", config: { listId: "l" } }, b("a", "create_record", { objectId: "deals", values: {} }, next), b("x", "add_to_list", { listId: "l", record: "{{steps.a.record}}" }))).toBe(true);
    expect(round({ type: "entry_updated", config: { listId: "l" } }, b("x", "update_entry", { listId: "l", values: { "l.note": "{{trigger.at}}" } }))).toBe(true);
    for (const type of ["manual", "schedule", "webhook"] as TriggerType[]) expect(round({ type }, set({ "deals.close": "{{trigger.at}}" })), type).toBe(false);
  });
  it("isn't one whose value settles, or that has a condition in the way", () => {
    expect(round(updated, set({ "deals.name": "Checked" }))).toBe(false);
    expect(round(updated, set({ "deals.name": "{{trigger.record.company.name}}" }))).toBe(false);
    expect(round(updated, b("a", "find_records", { objectId: "companies" }, next), set({ "deals.value": "{{steps.a.count}}" }))).toBe(false);
    expect(round(closes, set({ "deals.close": "{{trigger.new}}" }))).toBe(false);
    expect(round(updated, set({ "deals.name": "{{trigger.record.name}}!" }))).toBe(true);              // it grows
    const formula = (expr: string) => b("a", "formula", { expr }, next);
    expect([round(updated, formula("{value} * 1.2"), set({ "deals.value": "{{steps.a.value}}" })), round(updated, formula("{stage}"), set({ "deals.value": "{{steps.a.value}}" }))]).toEqual([true, false]);
    const close = set({ "deals.close": "{{trigger.at}}" }), only = { conjunction: "and", items: [{ col: { attr: "deals.stage" }, op: "is", value: ["won"] }] };
    expect(round({ type: "record_updated", config: { ...deals, filter: only } }, close)).toBe(false);
    expect(round(updated, b("a", "filter", { filter: only }, next), close)).toBe(false);
    expect([round(updated, b("a", "if", { filter: only }, { yes: "x" }), close), round(updated, b("a", "if", { filter: only }, next), close)]).toEqual([false, true]);      // under Afterwards it runs either way
    expect(round(updated, b("a", "approval", { question: "?", askIds: ["u1"] }, next), close)).toBe(false);
    expect(goesRound({ trigger: updated } as unknown as WorkflowGraph, "x", list)).toBe(false);
  });
});

describe("values", () => {
  const scope = { ctx, vars: { trigger: { record: ref("d1"), body: { n: 3, items: [{ a: 1 }, { a: 2 }] } } } };
  it("keeps a whole token's own value and writes the rest as text", () => {
    expect(resolveTokens("{{trigger.record}}", scope)).toMatchObject({ $record: "d1" });
    expect(resolveTokens("{{trigger.body.n}}", scope)).toBe(3);
    expect(resolveTokens({ a: ["{{trigger.body.items.1.a}} of {{trigger.body.items.count}}"] }, scope)).toEqual({ a: ["2 of 2"] });
    expect(resolveTokens("{{trigger.body.gone|none}}", scope)).toBe("none");
    expect(resolveTokens("{{trigger.body.constructor}}", scope)).toBeNull();
  });
  it("writes a value the way it's asked to, and a format it doesn't know is what to say instead, as it was", () => {
    const s = (x: string) => resolveTokens(`${x}.`, scope);
    expect(s("{{trigger.record.close|date:long}}")).toBe("Wednesday 30 December 2026.");
    expect(s("{{trigger.record.close|date}}")).toBe("30 Dec 2026.");
    expect(s("{{trigger.record.value|number:2}}")).toBe("100.00.");
    expect(s("{{trigger.record.value|currency:USD}}")).toMatch(/^(US)?\$100\.$/);
    expect(s("{{trigger.record.name|upper}}")).toBe("BIG.");
    expect(s("{{trigger.body.gone|there}}")).toBe("there.");
    expect(s('{{trigger.body.gone|upper|default:"nobody"}}')).toMatch(/^nobody\.$/i);
    expect(s("{{run.nothing}}")).toBe(".");
  });
  it("puts a value in the form its attribute stores, by name or by id, and refuses what can't fit", () => {
    const cfg = (values: Record<string, unknown>) => resolveConfig(b("c", "update_record", { values }), scope).values;
    expect(cfg({ "deals.stage": "Won", "deals.value": "{{trigger.body.n}}", "deals.company": "{{trigger.record.company}}", "deals.name": "{{trigger.record.name}} again" })).toEqual({ "deals.stage": "won", "deals.value": 3, "deals.company": ["c1"], "deals.name": "Big again" });
    expect(() => cfg({ "deals.value": "lots" })).toThrow(/^Value: /);
  });
  it("leaves out a value whose tokens find nothing, and clears one that's empty on purpose", () => {
    const cfg = (values: Record<string, unknown>) => resolveConfig(b("c", "update_record", { values }), scope).values;
    expect(cfg({ "deals.value": "{{trigger.body.gone}}", "deals.name": "{{trigger.body.gone}} {{trigger.body.none}}", "deals.company": ["{{trigger.body.gone}}"], "deals.stage": "{{trigger.body.gone|Won}}" })).toEqual({ "deals.stage": "won" });
    expect(cfg({ "deals.value": "", "deals.close": "{{trigger.body.gone|}}", "deals.name": "{{trigger.body.gone}} {{trigger.body.n}}" })).toEqual({ "deals.value": null, "deals.close": null, "deals.name": " 3".trim() });
  });
  it("sends a JSON body as valid JSON whatever the values are: words escaped inside quotes, a value on its own as data", () => {
    const deal = rec("q", "deals", 'The "Big" one\nof two', { value: 42000.456, stage: "won", close: "2026-12-30", company: ["c1"] });
    const s = { ctx: { ...ctx, record: (id: string) => (id === "q" ? deal : ctx.record(id)) } as TokenCtx, vars: { trigger: { record: { $record: "q", objectId: "deals" }, at: "2026-12-28T09:00:00.000Z", body: { n: 1250, ok: false, gone: null, items: [{ a: "x\"y" }], who: { id: "7", name: "Ann" }, say: '{"a":1}', slash: "C:\\new" }, new: "£42,000", newValue: 42000, attributeId: "deals.value" }, steps: { f: { records: [ref("d1"), ref("d2")] } } } };
    const body = (text: string, headers?: unknown) => String(resolveConfig(b("h", "http_request", { method: "POST", url: "https://x.com", body: text, headers }), s).body);
    expect(body('{"name":"{{trigger.record.name}}","value":{{trigger.record.value | number:0}},"v":{{trigger.record.value}}}')).toBe('{"name":"The \\"Big\\" one\\nof two","value":42000,"v":42000.456}');
    const on = (token: string) => JSON.parse(body(`{"v": ${token}, "t": "x ${token} y"}`)) as { v: unknown; t: string };
    // on its own: a number, true or false, null, a list or an object as it is, and words in quotes
    expect(Object.fromEntries(["body.n", "body.ok", "body.gone", "body.none", "body.none|0", "body.none|nobody", "body.items", "body.slash", "record.value|number:2", "record.value|currency:GBP", "record.stage", "record.close", "record.close|date", "record.company", "record", "at"].map((k) => [k, on(`{{trigger.${k}}}`).v]))).toEqual({
      "body.n": 1250, "body.ok": false, "body.gone": null, "body.none": null, "body.none|0": 0, "body.none|nobody": "nobody", "body.items": [{ a: 'x"y' }], "body.slash": "C:\\new", "record.value|number:2": 42000.46, "record.value|currency:GBP": "£42,000.46",
      "record.stage": "Won", "record.close": "2026-12-30", "record.close|date": "30 Dec 2026", "record.company": "Acme", record: 'The "Big" one\nof two', at: "2026-12-28T09:00:00.000Z",
    });
    // inside quotes: what it always was, and still one piece of text
    expect([on("{{trigger.record.value}}").t, on("{{trigger.body.items}}").t, on("{{trigger.body.none}}").t, on("{{trigger.at}}").t]).toEqual(["x £42,000.46 y", 'x {"a":"x\\"y"} y', "x  y", "x 2026-12-28T09:00:00.000Z y"]);
    expect(JSON.parse(body('{"say":"\\"{{trigger.record.name}}\\" {n}","who":{{trigger.body.who}},"all":{{steps.f.records}}}'))).toEqual({ say: '"The "Big" one\nof two" {n}', who: { id: "7", name: "Ann" }, all: ["Big", "Small"] });
    // "Value now" is words in a message, and the value itself on its own
    expect(body('{"now":{{trigger.new}},"round":{{trigger.new|number:0}},"say":"{{trigger.new}}"}')).toBe('{"now":42000,"round":42000,"say":"£42,000"}');
    // a body that's one value: JSON from an earlier step goes as it is
    expect([body("{{trigger.body.say}}"), body("{{trigger.body.items}}"), body("{{trigger.record.name}}")]).toEqual(['{"a":1}', '[{"a":"x\\"y"}]', '"The \\"Big\\" one\\nof two"']);
    // so does the text "Read JSON" is given
    const json = (text: string) => JSON.parse(String(resolveConfig(b("p", "parse_json", { text }), s).text));
    expect([json('{"n":"{{trigger.record.name}}","v":{{trigger.record.value}}}'), json("{{trigger.body.say}}"), json("{{trigger.body.n}}")]).toEqual([{ n: 'The "Big" one\nof two', v: 42000.456 }, { a: 1 }, 1250]);
    // anything that isn't JSON, or says it's something else, is filled in as it always was
    expect(body("name={{trigger.record.name}}&n={{trigger.body.n}}")).toBe('name=The "Big" one\nof two&n=1250');
    expect(body('{"v":{{trigger.record.value}}}', [{ key: "content-type", value: "text/plain" }])).toBe('{"v":£42,000.46}');
    expect(body('{"v":{{trigger.record.value}}}', [{ key: "Content-Type", value: "application/vnd.api+json; charset=utf-8" }])).toBe('{"v":42000.456}');
  });
  it("sends a web form's answers whole, and amounts and dates as data, there and in an address", () => {
    const deal = rec("q", "deals", "Oak & Ash = £5", { value: 42000.5, stage: "won", close: "2026-12-30", company: ["c1"] });
    const s = { ctx: { ...ctx, record: (id: string) => (id === "q" ? deal : ctx.record(id)) } as TokenCtx, vars: { trigger: { record: { $record: "q", objectId: "deals" }, body: { made: "a=1&b=2", ok: true } } } };
    const set = (config: Record<string, unknown>) => resolveConfig(b("h", "http_request", { method: "POST", url: "https://x.com", headers: [{ key: "Content-Type", value: "application/x-www-form-urlencoded" }], ...config }), s);
    expect(set({ body: "name={{trigger.record.name}}&v={{trigger.record.value}}&m={{trigger.record.value|currency:GBP}}&none={{trigger.body.none|0.50}}" }).body).toBe("name=Oak%20%26%20Ash%20%3D%20%C2%A35&v=42000.5&m=%C2%A342%2C000.50&none=0.50");
    expect(set({ body: "s={{trigger.record.stage}}&d={{trigger.record.close}}&c={{trigger.record.company}}&ok={{trigger.body.ok}}&said={{trigger.record.close|date}}" }).body).toBe("s=Won&d=2026-12-30&c=Acme&ok=true&said=30%20Dec%202026");
    expect([set({ body: "{{trigger.body.made}}" }).body, set({ url: "https://x.com/{{trigger.record.value}}?v={{trigger.record.value}}" }).url]).toEqual(["a=1&b=2", "https://x.com/42000.5?v=42000.5"]);
  });
  it("puts a value into an address's question as one answer, whatever's in it", () => {
    const url = (text: string, name: string) => String(resolveConfig(b("h", "http_request", { url: text }), { ctx, vars: { trigger: { body: { name, page: "/v1/next?page=2&n=5" } } } }).url);
    expect(url("https://x.com/find?q={{trigger.body.name}}&n=1", "Harbour & Vale #1")).toBe("https://x.com/find?q=Harbour%20%26%20Vale%20%231&n=1");
    expect([url("https://x.com{{trigger.body.page}}", ""), url("{{trigger.body.name}}", "https://y.com/?a=1&b=2"), url("https://x.com/{{trigger.body.name}}/notes", "a/b")]).toEqual(["https://x.com/v1/next?page=2&n=5", "https://y.com/?a=1&b=2", "https://x.com/a/b/notes"]);
  });
  it("writes out a date from a step, the trigger or an answer where people read it, and nowhere else", () => {
    const s = { ctx, vars: { trigger: { record: ref("d1"), at: "2026-12-28T15:05:00.000Z", due: "2027-03-07", body: { when: "2027-06-01T08:00:00+00:00", ref: "2027-03-07-A", no: "2027-02-31" } }, steps: { m: { at: "2027-07-01T08:00:00.000Z", date: "2027-07-01" }, f: { tasks: [{ due: "2027-03-08" }] } }, answers: { q: "2027-01-05" }, activity: { values: { k: "2027-01-06" } } } };
    const set = (type: BlockType, config: Record<string, unknown>) => resolveConfig(b("x", type, config), s);
    expect(set("notify", { title: "Due {{trigger.due}}, said {{trigger.at}}, closes {{trigger.record.close}}", body: "{{steps.m.at}} / {{steps.m.date}} / {{steps.f.tasks.first.due}} / {{answers.q}} / {{activity.values.k}} / {{trigger.body.when}} / {{trigger.record.created_at}}" }))
      .toMatchObject({ title: "Due 7 Mar 2027, said 28 Dec 2026, 15:05, closes 30 Dec 2026", body: "1 Jul 2027, 09:00 / 1 Jul 2027 / 8 Mar 2027 / 5 Jan 2027 / 6 Jan 2027 / 1 Jun 2027, 09:00 / 1 Dec 2026, 10:00" });
    // the way it's asked for still wins, and what only looks like a date stays
    expect(set("create_task", { title: "{{trigger.at|date}}, {{trigger.at|date:long}}, {{trigger.due|upper}}, {{trigger.body.ref}}, {{trigger.body.no}}" }).title).toBe("28 Dec 2026, Monday 28 December 2026, 7 MAR 2027, 2027-03-07-A, 2027-02-31");
    expect(set("update_record", { values: { "deals.name": "Spoke on {{trigger.due}}", "deals.close": "{{trigger.due}}" } }).values).toEqual({ "deals.name": "Spoke on 7 Mar 2027", "deals.close": "2027-03-07" });
    // another service, JSON and a step that works with dates get them as they are
    expect([set("http_request", { method: "POST", url: "https://x.com/{{trigger.due}}", body: '{"d":"{{trigger.due}}"}' }), set("parse_json", { text: '["{{trigger.due}}"]' }).text, set("delay_until", { at: "{{trigger.due}}" }).at]).toEqual([expect.objectContaining({ url: "https://x.com/2027-03-07", body: '{"d":"2027-03-07"}' }), '["2027-03-07"]', "2027-03-07"]);
  });
  it("never works out which object, list, mailbox or sequence a step uses", () => {
    for (const [type, key] of [["find_records", "objectId"], ["add_to_list", "listId"], ["send_email", "mailboxId"], ["enroll", "sequenceId"], ["aggregate", "attributeId"], ["create_task", "projectId"]] as [BlockType, string][])
      for (const v of ["{{trigger.body.o}}", "de{{trigger.body.x|al}}s"]) expect(() => resolveConfig(b("c", type, { [key]: v, ...(type === "aggregate" ? { fn: "sum" } : {}) }), scope), `${type}.${key}`).toThrow(/has to be chosen/);
  });
  it("puts a task in the project that's chosen, and says before publishing when it can't", () => {
    const g = (projectId?: string) => graph([b("t", "create_task", { title: "Call", projectId })]), said = (projectId: string | undefined, more: Partial<WorkflowModel>) => validateGraph(g(projectId), { ...model, ...more }).map((p) => [p.field, p.message]);
    expect(resolveConfig(b("t", "create_task", { title: "Call", projectId: "p1" }), scope).projectId).toBe("p1");
    const gone = [["projectId", "You can't add tasks to that project, or it isn't there any more. Choose another."]], projects = [{ id: "p1", name: "Onboarding" }];
    expect([said(undefined, { projects }), said("p1", { projects }), said("p2", { projects }), said("p2", { projects: [] }), said("p2", {})]).toEqual([[], [], gone, gone, []]);      // (not known yet: nothing's said)
  });
  it("lets nobody outside write a link to a record", () => {
    expect(readJson('{"$record":"d1","a":[{"$entry":"e","$record":"d1","name":"x"}]}')).toEqual({ a: [{ name: "x" }] });
  });
  it("takes true for Yes and false for No, beside a value that's one or the other", async () => {
    const went = async (ok: unknown, op: string, right: string) => {
      const { ports } = world(), g = graph([b("i", "if", { check: "value", conditions: [{ left: "{{trigger.body.ok}}", op, right }] }, { yes: null, no: null })]);
      return (await runGraph({ ...run(), trigger: { ...run().trigger, body: { ok } } }, g, ports)).steps[0].outcome;
    };
    expect(await Promise.all([went(true, "is", "true"), went(true, "is", "Yes"), went(false, "is", "FALSE"), went(true, "is", "false"), went(true, "is_not", "true"), went(false, "is", "maybe"), went("maybe", "is", "true")])).toEqual(["yes", "yes", "yes", "no", "no", "no", "no"]);
  });
  it("compares numbers as numbers, dates as dates and the rest as words", () => {
    expect(compare("£1,200", "gt", "900")).toBe(true);
    expect(compare("10", "lt", "9")).toBe(false);
    expect(compare("2026-12-01", "lt", "2026-12-15T00:00:00Z")).toBe(true);
    expect([compare("2027-01-01", "lt", "2026-12-31"), compare("kr", "gt", "5"), compare("", "lt", "2026-12-31"), compare("¥1,200", "gte", "1200")]).toEqual([false, false, false, true]);
    expect([compare("Acme Ltd", "contains", "ACME"), compare("", "empty", ""), compare("x", "not_contains", "")]).toEqual([true, true, true]);
  });
});

describe("schedules", () => {
  const next = (s: Parameters<typeof nextRun>[0], after: string) => nextRun({ timezone: "Europe/London", ...s }, "UTC", new Date(after))?.toISOString();
  it("keeps to the clock on the wall when the clocks change", () => {
    expect(next({ every: "day", time: "09:00" }, "2027-03-27T10:00:00Z")).toBe("2027-03-28T08:00:00.000Z");
    expect(next({ every: "day", time: "09:00" }, "2027-10-30T09:00:00Z")).toBe("2027-10-31T09:00:00.000Z");
  });
  it("is always later, never the same moment", () => { expect(next({ every: "day", time: "09:00" }, "2026-12-28T09:00:00Z")).toBe("2026-12-29T09:00:00.000Z"); });
  it("does weekdays, hours and short months", () => {
    expect(next({ every: "week", weekdays: [1], time: "08:30" }, "2026-12-28T09:00:00Z")).toBe("2027-01-04T08:30:00.000Z");
    expect(next({ every: "hour", time: "00:15" }, "2026-12-28T09:15:00Z")).toBe("2026-12-28T10:15:00.000Z");
    expect(next({ every: "month", day: 31, time: "09:00" }, "2027-02-01T00:00:00Z")).toBe("2027-02-28T09:00:00.000Z");
    expect(next({ every: "week", weekdays: [] }, "2026-12-28T09:00:00Z")).toBeUndefined();
  });
  it("reads aloud", () => { expect(describeSchedule({ every: "week", weekdays: [5, 1, 2, 3, 4], time: "09:00" })).toBe("Every weekday at 09:00"); });
});

describe("comparing what a record holds with what was typed", () => {
  const check = async (left: string, op: string, right: string) => {
    const { w, ports } = world();
    await runGraph(run(), graph([b("i", "if", { check: "value", conditions: [{ left, op, right }] }, { yes: "y", no: "n" }), note("y", "yes"), note("n", "no")]), ports);
    return w.did[0] === "y:yes";
  };
  it("reads dates and amounts as dates and amounts, however they're written", async () => {
    const close = "{{trigger.record.close}}", value = "{{trigger.record.value}}";       // 30 Dec 2026, 100
    expect(await Promise.all([check(close, "lt", "2 Jan 2027"), check(close, "gt", "2027-01-02"), check(close, "gte", "30 Dec 2026"), check(close, "is", "2026-12-30"), check(close, "is", "30 Dec 2026")])).toEqual([true, false, true, true, true]);
    expect(await Promise.all([check(value, "gt", "£99"), check(value, "lt", "1,000"), check(value, "is", "100"), check(value, "is_not", "100"), check("{{trigger.record.stage}}", "is", "Lead")])).toEqual([true, true, true, false, true]);
  });
  it("'changes to' matches a linked record, an amount or a date as it was typed", async () => {
    const hit = (attributeId: string, newValue: unknown, to: string) => triggerMatches(graph([], { type: "value_changed", config: { objectId: "deals", attributeId, to: [to] } }), { newValue }, async (fn) => fn(ctx));
    expect(await Promise.all([hit("deals.company", ["c1"], "Acme"), hit("deals.company", ["c1"], "Other"), hit("deals.value", 10000, "10,000"), hit("deals.value", 10000, "£10000"), hit("deals.value", 10000, "9"), hit("deals.close", "2027-01-01", "1 Jan 2027"), hit("deals.stage", "won", "won"), hit("deals.stage", "won", "Won"), hit("deals.stage", null, "won")]))
      .toEqual([true, false, true, true, false, true, true, true, false]);
  });
});

describe("running", () => {
  it("takes the right branch and passes values along", async () => {
    const { w, ports } = world((x) => (x.id === "f" ? { records: [ref("d1"), ref("d2")], first: ref("d1"), count: 2 } : undefined));
    const g = graph([b("f", "find_records", { objectId: "deals" }, { next: "sum" }), b("sum", "aggregate", { records: "{{steps.f.records}}", fn: "sum", attributeId: "deals.value" }, { next: "i" }),
      b("i", "if", { check: "value", conditions: [{ left: "{{steps.sum.value}}", op: "gt", right: "100" }] }, { yes: "sw", no: "n" }), note("n", "small"),
      b("sw", "switch", { value: "{{trigger.record.stage}}", cases: [{ id: "k", label: "Lead", op: "is", value: "lead" }] }, { k: "y", default: "n2" }), note("y", "{{steps.sum.value}} for {{trigger.record.company.name}}"), note("n2", "no")]);
    const r = await runGraph(run(), g, ports);
    expect(r).toMatchObject({ status: "done", error: null });
    expect(w.did).toEqual(["f:", "y:105 for Acme"]);
  });
  it("loops over what it found, and 'only continue if' skips one item rather than ending the run", async () => {
    const { w, ports } = world();
    const g = graph([b("l", "loop", { items: "{{trigger.items}}" }, { each: "f", next: "z" }), b("f", "filter", { record: "{{steps.l.item}}", filter: { join: "and", items: [{ col: { attr: "deals.stage" }, op: "is", value: ["lead"] }] } }, { next: "n" }), note("n", "{{steps.l.index}} of {{steps.l.count}}: {{steps.l.item.name}}"), note("z", "All {{steps.l.count}}")]);
    const r = await runGraph(run({ items: [ref("d1"), ref("d2"), ref("d3")] }), g, ports);
    expect(r.status).toBe("done");
    expect(w.did).toEqual(["n:1 of 3: Big", "n:3 of 3: Third", "z:All 3"]);
    expect(new Set(w.keys).size).toBe(3);
  });
  it("waits, then carries on from there without repeating anything", async () => {
    const { w, ports } = world();
    const g = graph([b("l", "loop", { items: "{{trigger.items}}" }, { each: "n", next: null }), note("n", "{{steps.l.item.name}}", { next: "d" }), b("d", "delay", { amount: 2, unit: "day" }, { next: "m" }), note("m", "after {{steps.l.item.name}}")]);
    let r = await runGraph(run({ items: [ref("d1"), ref("d2")] }), g, ports);
    expect(r).toMatchObject({ status: "waiting", resumeAt: "2026-12-30T09:00:00.000Z" });
    r = await runGraph(r, g, ports);                                         // woken early: still waiting
    expect(r.status).toBe("waiting");
    expect(w.did).toEqual(["n:Big"]);
    w.time += 2 * 86_400_000; r = await runGraph(r, g, ports);
    w.time += 2 * 86_400_000; r = await runGraph(r, g, ports);
    expect(r.status).toBe("done");
    expect(w.did).toEqual(["n:Big", "m:after Big", "n:Small", "m:after Small"]);
  });
  it("stops at 'only continue if' outside a loop", async () => {
    const { w, ports } = world();
    const r = await runGraph(run(), graph([b("f", "filter", { check: "value", conditions: [{ left: "{{trigger.record.value}}", op: "gt", right: "500" }] }, { next: "n" }), note("n", "x")]), ports);
    expect([r.status, r.error, w.did]).toEqual(["stopped", null, []]);
  });
  it("fails in words, or follows 'if it fails' when there is one", async () => {
    const boom = (x: WorkflowBlock) => { if (x.id === "a") throw new WorkflowError("Slack isn't connected."); };
    const one = world(boom);
    expect(await runGraph(run(), graph([note("a", "x", { next: "n" }), note("n", "y")]), one.ports)).toMatchObject({ status: "failed", error: "Slack isn't connected." });
    expect(one.w.did).toEqual(["a:x"]);
    const two = world(boom);
    const r = await runGraph(run(), graph([note("a", "x", { next: "n", error: "e" }, { continueOnError: true }), note("n", "y"), note("e", "Because: {{steps.a.error}}")]), two.ports);
    expect([r.status, two.w.did]).toEqual(["done", ["a:x", "e:Because: Slack isn't connected."]]);
    const three = world(() => { throw new Error("secret database detail"); });
    expect((await runGraph(run(), graph([note("a", "x")]), three.ports)).error).toBe("Something went wrong in this step.");
  });
  it("tries a web request again only when that could help", async () => {
    const flaky = world((_x, _c, n) => { if (n < 3) throw new WorkflowError("Busy.", true); return { status: 200 }; });
    expect((await runGraph(run(), graph([b("h", "http_request", { url: "https://x.com" })]), flaky.ports)).status).toBe("done");
    expect(flaky.w.waits).toEqual([1000, 4000]);
    expect(new Set(flaky.w.keys).size).toBe(1);
    const no = world(() => { throw new WorkflowError("Not allowed."); });
    await runGraph(run(), graph([b("h", "http_request", { url: "https://x.com" })]), no.ports);
    expect(no.w.did).toHaveLength(1);
  });
  it("never repeats a step it was cut off in the middle of", async () => {
    const cut = world(() => { throw new TypeError("gone"); });
    const g = graph([note("a", "x", { next: "n" }), note("n", "y")]);
    await runGraph(run(), g, cut.ports);
    const half = cut.w.saved.find((r) => r.steps[0]?.outcome === "started")!;      // what's stored when the lights go out
    expect(half).toBeTruthy();
    const { w, ports } = world();
    const r = await runGraph(half, g, ports);
    expect(r).toMatchObject({ status: "failed", error: expect.stringContaining("interrupted") });
    expect(w.did).toEqual([]);
  });
  it("follows an answer or a case whatever its ID is, and only 'only continue if' can stop a run", async () => {
    for (const id of ["stop", "started", "each", "constructor", "next"]) {
      const { w, ports } = world((x) => (x.type === "approval" ? { askedIds: ["u1"] } : {}));
      const g = graph([b("q", "approval", { askIds: ["11111111-1111-4111-8111-111111111111"], question: "Go?", choices: [{ id, label: "One" }, { id: "b", label: "Two" }] }, { [id]: "n", b: null }), note("n", "went on")]);
      const waiting = await runGraph(run(), g, ports);
      expect(waiting.status).toBe("waiting");
      const said = answered(waiting, "q", id, { id: "u1", name: "Ann" }, ports.now());
      if ("why" in said) throw new Error(said.why);
      expect([id, (await runGraph(said, g, ports)).status, w.did.at(-1)]).toEqual([id, "done", "n:went on"]);
      const two = world(), h = graph([b("s", "switch", { value: "hot", cases: [{ id, label: "", op: "is", value: "hot" }] }, { [id]: "n", default: null }), note("n", "went on")]);
      expect([id, (await runGraph(run(), h, two.ports)).status, two.w.did]).toEqual([id, "done", ["n:went on"]]);
    }
    // a way out nobody drew ends there, whatever it's called
    const { w, ports } = world(), g = graph([b("s", "switch", { value: "hot", cases: [{ id: "constructor", label: "", op: "is", value: "hot" }] }, { default: "n" }), note("n", "no")]);
    expect([(await runGraph(run(), g, ports)).status, w.did]).toEqual(["done", []]);
  });

  describe("what's under Afterwards", () => {
    const won = { check: "value", conditions: [{ left: "{{trigger.stage}}", op: "is", right: "won" }] };
    const did = async (g: WorkflowGraph, trigger: Record<string, unknown> = {}, perform?: Parameters<typeof world>[0]) => { const { w, ports } = world(perform); const r = await runGraph(run(trigger), g, ports); return { r, w, ports, did: w.did.map((x) => x.split(":")[0]) }; };

    it("runs once, whichever path was taken, and when that path is empty", async () => {
      const g = graph([b("i", "if", won, { yes: "y", no: "n", next: "z" }), note("y", "", { next: "y2" }), note("y2", ""), note("n", ""), note("z", "Met: {{steps.i.result}}", { next: "z2" }), note("z2", "")]);
      const yes = await did(g, { stage: "won" });
      expect([yes.r.status, yes.did, yes.w.did[2]]).toEqual(["done", ["y", "y2", "z", "z2"], "z:Met: Yes"]);
      expect((await did(g, { stage: "lost" })).did).toEqual(["n", "z", "z2"]);
      // the step's own outcome is still the path it took, and the steps are written down one after another
      expect(yes.r.steps.map((s) => [s.blockId, s.outcome])).toEqual([["i", "yes"], ["y", "next"], ["y2", "next"], ["z", "next"], ["z2", "next"]]);
      expect(new Set(yes.w.keys).size).toBe(4);
      const bare = graph([b("i", "if", won, { yes: "y", next: "z" }), note("y", ""), note("z", "")]);
      expect((await did(bare, { stage: "lost" })).did).toEqual(["z"]);
    });
    it("isn't there in a workflow published before it was: each path ends as it did", async () => {
      const g = graph([b("i", "if", won, { yes: "y", no: "n" }), note("y", ""), note("n", "")]);
      expect([await did(g, { stage: "won" }), await did(g, { stage: "lost" })].map((x) => [x.r.status, x.did])).toEqual([["done", ["y"]], ["done", ["n"]]]);
    });
    it("follows a switch whatever fitted, with other questions inside its paths", async () => {
      const cases = [{ id: "a", label: "A", op: "is", value: "a" }, { id: "b", label: "B", op: "is", value: "b" }];
      const g = graph([b("s", "switch", { value: "{{trigger.v}}", cases }, { a: "i", b: "bee", next: "z" }), b("i", "if", won, { yes: "y", no: null, next: "iz" }), note("y", ""), note("iz", ""), note("bee", ""), note("z", "{{steps.s.label}}")]);
      expect((await did(g, { v: "a", stage: "won" })).did).toEqual(["y", "iz", "z"]);
      expect((await did(g, { v: "a", stage: "lost" })).did).toEqual(["iz", "z"]);
      expect((await did(g, { v: "b" })).did).toEqual(["bee", "z"]);
      expect((await did(g, { v: "other" })).w.did).toEqual(["z:Anything else"]);
    });
    it("comes after an answer, after no answer, and after a question that couldn't be asked", async () => {
      const g = graph([b("q", "approval", { askIds: ["11111111-1111-4111-8111-111111111111"], question: "Go?", waitDays: 2 }, { yes: "y", timeout: "t", error: "e", next: "z" }, { continueOnError: true }), note("y", ""), note("t", ""), note("e", ""), note("z", "Said {{steps.q.answer}}")]);
      const asked = (x: WorkflowBlock) => (x.type === "approval" ? { askedIds: ["u1"] } : {});
      const yes = await did(g, {}, asked), said = answered(yes.r, "q", "yes", { id: "u1", name: "Ann" }, yes.ports.now());
      expect(yes.r.status).toBe("waiting");
      if ("why" in said) throw new Error(said.why);
      expect([(await runGraph(said, g, yes.ports)).status, yes.w.did.slice(1)]).toEqual(["done", ["y:", "z:Said Approve"]]);
      const none = await did(g, {}, asked);
      none.w.time += 2 * 86_400_000;
      expect([(await runGraph(none.r, g, none.ports)).status, none.w.did.slice(1)]).toEqual(["done", ["t:", "z:Said "]]);
      const broke = (x: WorkflowBlock) => { if (x.type === "approval") throw new WorkflowError("Nobody to ask."); };
      expect((await did(g, {}, broke)).did).toEqual(["q", "e", "z"]);
      // with nothing under "If it fails", it carries straight on to what's afterwards
      expect((await did({ ...g, blocks: { ...g.blocks, q: { ...g.blocks.q, next: { yes: "y", next: "z" } } } }, {}, broke)).did).toEqual(["q", "z"]);
    });
    it("waits inside a path and carries on from there to what's afterwards, repeating nothing", async () => {
      const g = graph([b("i", "if", won, { yes: "y", next: "z" }), note("y", "", { next: "d" }), b("d", "delay", { amount: 1, unit: "day" }, { next: "y2" }), note("y2", ""), note("z", "", { next: "d2" }), b("d2", "delay", { amount: 1, unit: "day" }, { next: "end" }), note("end", "")]);
      const { r, w, ports } = await did(g, { stage: "won" });
      expect([r.status, w.did]).toEqual(["waiting", ["y:"]]);
      w.time += 86_400_000; const second = await runGraph(r, g, ports);
      expect([second.status, w.did]).toEqual(["waiting", ["y:", "y2:", "z:"]]);
      w.time += 86_400_000; const last = await runGraph(second, g, ports);
      expect([last.status, w.did]).toEqual(["done", ["y:", "y2:", "z:", "end:"]]);
      expect(new Set(w.keys).size).toBe(4);
    });
    it("is never reached when the run stops or fails on the way", async () => {
      const only = b("f", "filter", { check: "value", conditions: [{ left: "{{trigger.go}}", op: "is", right: "yes" }] }, { next: "y" });
      const g = graph([b("i", "if", won, { yes: "f", next: "z" }), only, note("y", ""), note("z", "")]);
      expect([await did(g, { stage: "won", go: "no" }), await did(g, { stage: "won", go: "yes" }), await did(g, { stage: "lost" })].map((x) => [x.r.status, x.did])).toEqual([["stopped", []], ["done", ["y", "z"]], ["done", ["z"]]]);
      const broke = await did(g, { stage: "won", go: "yes" }, (x) => { if (x.id === "y") throw new WorkflowError("No."); });
      expect([broke.r.status, broke.did]).toEqual(["failed", ["y"]]);
    });
    it("happens for each item inside a loop, and 'only continue if' still skips to the next one", async () => {
      const g = graph([b("l", "loop", { items: "{{trigger.items}}" }, { each: "i", next: "end" }), b("i", "if", { record: "{{steps.l.item}}", filter: { join: "and", items: [{ col: { attr: "deals.stage" }, op: "is", value: ["lead"] }] } }, { yes: "f", no: "n", next: "z" }),
        b("f", "filter", { record: "{{steps.l.item}}", filter: { join: "and", items: [{ col: { attr: "deals.value" }, op: "gt", value: 50 }] } }, { next: "y" }), note("y", "{{steps.l.item.name}}"), note("n", "{{steps.l.item.name}}"), note("z", "{{steps.l.item.name}}"), note("end", "")]);
      const { r, w } = await did(g, { items: [ref("d1"), ref("d2"), ref("d3")] });
      expect([r.status, w.did]).toEqual(["done", ["y:Big", "z:Big", "n:Small", "z:Small", "end:"]]);
    });
  });

  it("stops after 2,500 steps, when it's cancelled, and when it runs out of time", async () => {
    const many = world();
    const loop = (inner: string | null) => ({ each: inner, next: null });
    const g = graph([b("o", "loop", { items: "{{trigger.items}}", limit: 250 }, loop("i")), b("i", "loop", { items: "{{trigger.items}}", limit: 250 }, loop("n")), note("n", "x")]);
    const r = await runGraph(run({ items: Array.from({ length: 60 }, (_, i) => i + 1) }), g, many.ports);
    expect(r).toMatchObject({ status: "failed", error: "This run stopped after 2,500 steps." });
    expect(r.steps.length).toBeLessThanOrEqual(2501);
    const off = world(); off.w.alive = false;
    expect((await runGraph(run(), graph([note("a", "x", { next: "n" }), note("n", "y")]), off.ports)).status).toBe("cancelled");
    expect(off.w.did.length).toBeLessThanOrEqual(1);
    const late = world();
    const p = await runGraph(run(), graph([note("a", "x")]), late.ports, { deadline: new Date(late.w.time) });
    expect([p.status, late.w.did]).toEqual(["waiting", []]);
    expect((await runGraph(p, graph([note("a", "x")]), late.ports)).status).toBe("done");
  });
  it("keeps plain steps a few at a time, and one that changes something before it starts", async () => {
    const { w, ports } = world();
    const items = Array.from({ length: 50 }, (_, i) => i + 1);
    await runGraph(run({ items }), graph([b("l", "loop", { items: "{{trigger.items}}" }, { each: "f", next: "n" }), b("f", "find_records", { objectId: "deals" }), note("n", "x")]), ports);
    expect(w.saved.length).toBeLessThan(8);
    expect(w.saved.some((r) => r.steps[r.steps.length - 1].outcome === "started")).toBe(true);
  });
  it("writes down what a step did before a slow one starts", async () => {
    const { w, ports } = world();
    await runGraph(run(), graph([note("n", "x", { next: "h" }), b("h", "http_request", { url: "https://x.com" })]), ports);
    const { w: again, ports: later } = world();
    const cut = [...w.saved].reverse().find((r) => r.steps.length === 1 || r.steps[1]?.outcome === "started")!;   // the lights go out during the request
    expect(cut.steps[0].outcome).toBe("next");
    await runGraph(cut, graph([note("n", "x", { next: "h" }), b("h", "http_request", { url: "https://x.com" })]), later);
    expect(again.did.some((x) => x.startsWith("n:"))).toBe(false);
  });
  it("doesn't keep the whole of a long answer, or of a loop's turns that are over, and still carries on after a wait", async () => {
    const long = "x".repeat(30_000);
    const { w, ports } = world((x) => (x.id === "h" ? { status: 200, body: long, json: { id: 7, rest: long } } : undefined));
    const g = graph([b("l", "loop", { items: "{{trigger.items}}" }, { each: "h", next: "z" }), b("h", "http_request", { url: "https://x.com" }, { next: "d" }), b("d", "delay", { amount: 1, unit: "day" }, { next: "n" }), note("n", "{{steps.l.item}}:{{steps.h.json.id}}"), note("z", "done")]);
    let r = await runGraph(run({ items: [1, 2, 3] }), g, ports);
    for (let i = 0; i < 3; i++) { w.time += 86_400_000; r = await runGraph(structuredClone(r), g, ports); }
    expect(r.status).toBe("done");
    expect(w.did.filter((x) => !x.startsWith("h"))).toEqual(["n:1:7", "n:2:7", "n:3:7", "z:done"]);
    expect(JSON.stringify(r.steps).length).toBeLessThan(5_000);
  });
  it("stops, saying why, when it has gathered too much", async () => {
    const { ports } = world(() => ({ text: "x".repeat(600_000) }));
    const r = await runGraph(run(), graph([b("a", "ai_prompt", { prompt: "x" }, { next: "c" }), b("c", "ai_prompt", { prompt: "x" })]), ports);
    expect([r.status, r.error]).toEqual(["failed", expect.stringContaining("more than Kanbo can keep")]);
  });
  it("does a step later when the reason will pass, without a trace of the first try", async () => {
    let spent = true;
    const { w, ports } = world(() => { if (spent) throw new WorkflowError("Used up.", false, "allowance"); return { text: "hi" }; });
    const until = new Date(w.time + 1000), p: RunPorts = { ...ports, hold: async (_b, e) => (e.why ? until : null) };
    const g = graph([b("a", "ai_prompt", { prompt: "x" })]);
    const r = await runGraph(run(), g, p);
    expect(r).toMatchObject({ status: "waiting", resumeAt: until.toISOString(), steps: [], error: null });
    spent = false; w.time += 2000;
    expect((await runGraph(r, g, p)).status).toBe("done");
  });
  it("waits until a date in the record, in its time zone", async () => {
    const { ports } = world();
    expect((await runGraph(run(), graph([b("u", "delay_until", { at: "{{trigger.record.close}}", offsetDays: -1, time: "08:00", timezone: "America/New_York" })]), ports)).resumeAt).toBe("2026-12-29T13:00:00.000Z");
    expect((await runGraph(run({ record: ref("d2") }), graph([b("u", "delay_until", { at: "{{trigger.record.close}}" })]), ports)).error).toBe("There's no date to wait for.");
  });
  it("reads a date the way it's written here: the day first", () => {
    const at = new Date("2026-12-28T09:00:00Z"), day = (x: string) => asDate(x, "Europe/London", at).toISOString();
    expect(day("03/04/2027")).toBe("2027-04-02T23:00:00.000Z");
    expect(day("3 April 2027")).toBe("2027-04-02T23:00:00.000Z");
    expect(day("2027-04-03")).toBe("2027-04-02T23:00:00.000Z");
    expect(day("2027-04-03T10:00:00Z")).toBe("2027-04-03T10:00:00.000Z");
    expect(day("2027-04-03T10:00:00+02:00")).toBe("2027-04-03T08:00:00.000Z");
    expect(day("tomorrow")).toBe("2026-12-29T00:00:00.000Z");
    expect(() => day("whenever")).toThrow("isn't a date");
  });

  it("works out values with a formula, and moves dates by months that are shorter", async () => {
    const { ports } = world();
    const g = graph([b("f", "formula", { expr: "{value} * 2 + {{trigger.n}}" }, { next: "d" }), b("d", "adjust_time", { at: "2027-01-31", amount: 1, unit: "month" })]);
    const r = await runGraph(run({ record: ref("d1"), n: -1 }), g, ports);
    expect(r.steps.map((s) => s.output)).toEqual([{ value: 199 }, { at: "2027-02-28T00:00:00.000Z", date: "2027-02-28" }]);
  });
});

describe("whether an event starts it", () => {
  const read: RunPorts["read"] = async (fn) => fn(ctx);
  const trigger = (config: Record<string, unknown>): WorkflowGraph => graph([], { type: "value_changed", config: { objectId: "deals", attributeId: "deals.stage", ...config } });
  it("goes by the new value and the conditions", async () => {
    const e = (id: Id, newValue: string) => ({ record: ref(id), newValue });
    expect(await triggerMatches(trigger({ to: ["won"] }), e("d2", "won"), read)).toBe(true);
    expect(await triggerMatches(trigger({ to: ["won"] }), e("d2", "lead"), read)).toBe(false);
    const filter = { join: "and", items: [{ col: { attr: "deals.value" }, op: "gt", value: 50 }] };
    expect(await triggerMatches(trigger({ filter }), e("d2", "won"), read)).toBe(false);
    expect(await triggerMatches(trigger({ filter }), e("d1", "won"), read)).toBe(true);
    expect(await triggerMatches(trigger({ filter }), { newValue: "won" }, read)).toBe(false);
  });
});
