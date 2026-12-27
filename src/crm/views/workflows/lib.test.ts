import { describe, expect, it } from "vitest";
import type { WorkflowBlock, WorkflowGraph, WorkflowRun } from "../../../../supabase/functions/_shared/crm/types";
import { BLOCKS, newBlock, outcomesOf } from "../../../../supabase/functions/_shared/crm/workflow";
import type { Crm } from "../../contracts";
import { createDemoBackend } from "../../data/demoBackend";
import { CrmEngine } from "../../data/engine";
import { blankGraph, cardFor, problemsOf, settle, tokenWords } from "./catalog";
import { dryRun, testTrigger } from "./dryRun";
import { insertBlock } from "./graph";
import { changeTrigger } from "./Inspector";
import { PICK_BLOCKS } from "./catalog";
import { searchOptions } from "./Picker";
import { runMarks } from "./RunSteps";
import { took, workflowStats } from "./stats";
import { TEMPLATES } from "./templates";
import { SAMPLE_BODY } from "./sample";
import { sampleTokens } from "./Webhook";

const WS = "ws-foundrise";
async function setup() {
  const backend = createDemoBackend({ quiet: true });
  const quiet = () => {};
  const engine = new CrmEngine(WS, backend, { error: quiet, success: quiet, action: quiet } as never, backend.bootSync(WS));
  const crm = engine.crm();
  return { backend, crm };
}
const run = (over: Partial<WorkflowRun>): WorkflowRun => ({ id: Math.random().toString(36), workspaceId: WS, workflowId: "w", version: 1, status: "done", trigger: {}, steps: [], resumeAt: null, startedAt: "2026-12-26T10:00:00Z", finishedAt: null, error: null, ...over });
const block = (id: string, type: WorkflowBlock["type"], next: WorkflowBlock["next"] = {}, config: Record<string, unknown> = {}): WorkflowBlock => ({ id, type, next, config });

describe("finding a step", () => {
  const opts = PICK_BLOCKS.map((b) => ({ id: b.type, label: b.title, hint: b.description, group: b.group, keywords: b.keywords }));
  it("finds blocks by the words people use for them", () => {
    for (const [q, type] of [["if", "if"], ["pause", "delay"], ["todo", "create_task"], ["confetti", "celebrate"], ["api", "http_request"], ["assign", "round_robin"]]) expect(searchOptions(opts, q).slice(0, 3).map((o) => o.id)).toContain(type);
    expect(searchOptions(opts, "zzzz")).toEqual([]);
  });
});

describe("the week's figures", () => {
  it("counts seven days, today last, and keeps failures apart", () => {
    const now = new Date("2026-12-26T18:00:00Z");
    const s = workflowStats([run({ startedAt: "2026-12-26T09:00:00Z" }), run({ startedAt: "2026-12-25T09:00:00Z", status: "failed" }), run({ startedAt: "2026-12-10T09:00:00Z" })], now, 200);
    expect(s).toMatchObject({ week: 2, failed: 1, more: false });
    expect(s.days.slice(-2)).toEqual([1, 1]);
    expect(s.last?.startedAt).toBe("2026-12-26T09:00:00Z");
    expect(took("2026-12-26T09:00:00Z", "2026-12-26T11:05:00Z")).toBe("2 h 5 min");
    expect([took("2026-12-26T09:00:00Z", "2026-12-27T09:00:00Z"), took("2026-12-26T09:00:00Z", "2026-12-29T09:00:00Z")]).toEqual(["1 day", "3 days"]);
  });
});

describe("a run on the canvas", () => {
  it("marks each block by how it went and lights the paths it took", () => {
    const g: WorkflowGraph = { trigger: { type: "manual", config: {} }, first: "loop", blocks: { loop: block("loop", "loop", { each: "a", next: "b" }), a: block("a", "notify"), b: block("b", "notify"), c: block("c", "notify") } };
    const at = "2026-12-26T10:00:00Z";
    const { marks, taken } = runMarks(g, run({ status: "failed", steps: [
      { blockId: "loop", at, ok: true, outcome: "each" }, { blockId: "a", at, ok: true, outcome: "next" }, { blockId: "loop", at, ok: true, outcome: "each" }, { blockId: "a", at, ok: false, outcome: "error", error: "No" }, { blockId: "loop", at, ok: true, outcome: "next" }, { blockId: "b", at, ok: true, outcome: "next" },
    ] }));
    expect(marks.get("a")).toMatchObject({ state: "failed", count: 2 });
    expect(marks.get("loop")).toMatchObject({ state: "ok", count: 2 });
    expect(marks.has("c")).toBe(false);
    expect([...taken].sort()).toEqual(["loop|each", "loop|next", "|next"].sort());
  });
  it("lights the way on from the end of a path to what's afterwards, out of any question inside it", () => {
    // outer (yes: inner (yes: p)), afterwards: z
    const g: WorkflowGraph = { trigger: { type: "manual", config: {} }, first: "outer", blocks: { outer: block("outer", "if", { yes: "inner", next: "z" }), inner: block("inner", "if", { yes: "p" }), p: block("p", "notify"), z: block("z", "notify") } };
    const lit = (...steps: [string, string][]) => [...runMarks(g, run({ steps: steps.map(([blockId, outcome]) => ({ blockId, at: "2026-12-26T10:00:00Z", ok: true, outcome })) })).taken].sort();
    expect(lit(["outer", "yes"], ["inner", "yes"], ["p", "next"], ["z", "next"])).toEqual(["inner|next", "inner|yes", "outer|next", "outer|yes", "p|next", "|next"]);
    expect(lit(["outer", "yes"], ["inner", "no"], ["z", "next"])).toEqual(["inner|next", "inner|no", "outer|next", "outer|yes", "|next"]);
    expect(lit(["outer", "no"], ["z", "next"])).toEqual(["outer|next", "outer|no", "|next"]);
    // not there yet: only as far as it got
    expect(lit(["outer", "yes"], ["inner", "yes"], ["p", "waiting"])).toEqual(["inner|yes", "outer|yes", "|next"]);
  });
});

describe("a new step's defaults", () => {
  it("is about the loop's item inside a loop, and about nothing when there's no record", async () => {
    const { crm } = await setup();
    const companies = crm.object("companies")!.id;
    const g: WorkflowGraph = { trigger: { type: "schedule", config: { every: "day", time: "09:00", timezone: "Europe/London" } }, first: "find", blocks: {
      find: block("find", "find_records", { next: "loop" }, { objectId: companies, limit: 10 }), loop: block("loop", "loop", {}, { items: "{{steps.find.records}}", limit: 10 }),
    } };
    const inside = settle(insertBlock(g, { parent: "loop", outcome: "each" }, newBlock("create_note", "n"), outcomesOf), "n", crm);
    expect(inside.blocks.n.config.record).toBe("{{steps.loop.item}}");
    const alone = settle(insertBlock({ ...g, first: null, blocks: {} }, { parent: null, outcome: "next" }, newBlock("create_note", "n"), outcomesOf), "n", crm);
    expect(alone.blocks.n.config.record).toBeUndefined();
    expect(BLOCKS.create_note.fields.some((f) => f.key === "record")).toBe(true);
  });
  it("a new trigger keeps the object and its conditions", () => {
    const g = { ...blankGraph("record_created", { objectId: "o1", filter: { join: "and", items: [] , x: 1 } }), first: null };
    expect(changeTrigger(g, "record_updated").trigger.config).toMatchObject({ objectId: "o1" });
    expect(changeTrigger(g, "webhook").trigger.config.objectId).toBeUndefined();
  });
});

describe("a webhook's test", () => {
  it("offers what it sent as values", () => {
    const got = sampleTokens({ body: { ...SAMPLE_BODY, address: { city: "Leeds" }, items: [{ sku: "A1", qty: 2 }] }, query: { ref: "ad" }, at: "" });
    expect(got.map((t) => t.token)).toEqual(expect.arrayContaining(["trigger.body.email", "trigger.body.address.city", "trigger.body.items", "trigger.body.items.first.sku", "trigger.query.ref"]));
    expect(got.find((t) => t.token === "trigger.body.items.first.qty")?.kind).toBe("number");
    expect(tokenWords("trigger.body.email", blankGraph("webhook"))).toBe("Email");
  });
});

describe("trying a workflow", () => {
  it("runs every template to its end and changes nothing", async () => {
    const { backend, crm } = await setup();
    const spies = ["saveRecords", "upsertRecords", "saveEntries", "deleteEntries", "sendEmail", "enroll", "saveNote", "logActivity", "runWorkflow"].filter((m) => typeof (backend as unknown as Record<string, unknown>)[m] === "function");
    const before = JSON.stringify(await Promise.all(["companies", "people", "deals"].map((s) => backend.records(crm.object(s)!.id))));
    for (const t of TEMPLATES) {
      const g = t.build(crm);
      if (problemsOf(g, crm).list.length) continue;
      const slug = t.needs.find((s) => crm.object(s)!.id === g.trigger.config.objectId) ?? "companies";
      const record = (await backend.records(crm.object(slug)!.id))[0];
      const { trigger, pretend } = testTrigger(g, crm, { record, body: SAMPLE_BODY });
      const out = await dryRun({ graph: g, crm, workflowId: "w", trigger, pretend });
      expect([t.id, out.run.status, out.run.error]).toEqual([t.id, expect.stringMatching(/done|stopped/), null]);
    }
    expect(JSON.stringify(await Promise.all(["companies", "people", "deals"].map((s) => backend.records(crm.object(s)!.id))))).toBe(before);
    expect(spies.length).toBeGreaterThan(3);
  });
  it("lets later steps use what an earlier one would have made", async () => {
    const { crm } = await setup();
    const t = TEMPLATES.find((x) => x.id === "form-to-deal")!, g = t.build(crm);
    const { trigger } = testTrigger(g, crm, { body: { ...SAMPLE_BODY, email: "nobody@brand-new.example", website: "brand-new.example", company: "Brand New" } });
    const out = await dryRun({ graph: g, crm, workflowId: "w", trigger });
    expect([...out.notes.values()].join(" ")).toMatch(/would create “Brand New”.*Would create the deal “Brand New enquiry”/);
  });
  it("says what a card does in words, with no raw tokens or ids", async () => {
    const { crm } = await setup();
    for (const t of TEMPLATES) { const g = t.build(crm); for (const id of [null, ...Object.keys(g.blocks)]) expect(cardFor(id, g, crm).summary).not.toMatch(/\{\{|[0-9a-f]{8}-[0-9a-f]{4}|undefined|\[object/); }
  });
});
