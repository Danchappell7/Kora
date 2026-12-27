import { describe, expect, it } from "vitest";
import type { ActivityAsk, ActivityCount, AttrConfig, Attribute, AttrType, Change, CrmRecord, FilterGroup, Report, ReportConfig, Row, Value, Values } from "./types.ts";
import type { EvalCtx, ReportResult } from "./evalTypes.ts";
import { ACT, ACTIVITY_ATTRS, activityAsks, activityBehind, historyIndex, historyNeeded, metricLabel, onlyTheirs, overPeriod, runActivity, runReport } from "./report.ts";
import { bucketStart, localDay, type AnyRange, type Bucket } from "./time.ts";

const A = (slug: string, type: AttrType, config: AttrConfig = {}, more: Partial<Attribute> = {}): Attribute => ({ id: slug, workspaceId: "w", objectId: "deals", listId: null, slug, title: slug[0].toUpperCase() + slug.slice(1), description: "", type, config, multi: false, required: false, unique: false, system: false, archived: false, defaultValue: null, position: 0, ...more });
const attrs = [
  A("stage", "status", { options: [{ id: "lead", title: "Lead", color: "grey", outcome: "open" }, { id: "demo", title: "Demo", color: "teal", outcome: "open" }, { id: "offer", title: "Offer", color: "blue", outcome: "open" }, { id: "won", title: "Won", color: "green", outcome: "won" }, { id: "lost", title: "Lost", color: "red", outcome: "lost" }] }),
  A("value", "currency", { currency: "GBP" }), A("owner", "user"), A("close", "date"), A("place", "location"), A("tags", "select", { options: [{ id: "a", title: "A", color: "blue" }, { id: "b", title: "B", color: "red" }] }, { multi: true }), A("chance", "number", { percent: true }),
  A("step", "status", { options: [{ id: "x", title: "X", color: "grey" }, { id: "y", title: "Y", color: "blue" }] }, { objectId: null, listId: "list" }),
];
const row = (id: string, values: Record<string, Value | null>, createdAt = "2026-10-05T10:00:00Z", more: Partial<CrmRecord> = {}): Row => ({ record: { id, workspaceId: "w", objectId: "deals", name: id, values: values as Values, comms: null, logoUrl: null, createdAt, createdBy: "u1", createdSource: "person", updatedAt: createdAt, ...more }, entry: null });
let n = 0;
const moved = (recordId: string, at: string, old: Value | null, value: Value | null, attributeId = "stage", more: Partial<Change> = {}): Change => ({ id: ++n, workspaceId: "w", objectId: "deals", recordId, entryId: null, listId: null, attributeId, kind: "value", old, new: value, actor: "u1", source: "person", at, ...more });
const rows = [
  row("d1", { stage: "won", value: 1000, owner: "u1", close: "2026-12-10", place: { city: "Leeds", country: "GB" }, tags: ["a", "b"], chance: 0.2 }, "2026-10-05T10:00:00Z"),
  row("d2", { stage: "demo", value: 200, owner: "u2", close: "2026-11-30", place: { city: "Paris", country: "FR" }, tags: ["a"], chance: 0.4 }, "2026-11-10T10:00:00Z"),
  row("d3", { stage: "lost", value: 50, owner: "u1", close: "2026-12-31" }, "2026-11-20T10:00:00Z"), row("d4", { stage: "lead", owner: "u1" }, "2026-12-20T10:00:00Z"), row("d5", { value: 9 }, "2026-12-21T10:00:00Z"),
];
const changes = [
  moved("d1", "2026-11-05T10:00:00Z", "lead", "offer"), moved("d1", "2026-12-02T10:00:00Z", "offer", "won"), moved("d1", "2026-12-01T10:00:00Z", 400, 1000, "value"),
  moved("d2", "2026-11-12T10:00:00Z", "lead", "demo"), moved("d3", "2026-12-20T10:00:00Z", "lead", "lost"),
];
const ctx: EvalCtx = { attrs: new Map(attrs.map((a) => [a.id, a])), objects: new Map(), record: () => undefined, me: "u1", now: new Date("2026-12-26T20:00:00Z"), tz: "Europe/London", currency: "GBP", memberName: (id) => ({ u1: "Ana", u2: "Tom" } as Record<string, string>)[id] };
const run = (type: Report["type"], config: Partial<ReportConfig>, data = { rows, changes }, x = ctx): ReportResult => runReport({ type, config: { source: { objectId: "deals" }, filter: null, metric: { fn: "count" }, chart: "bar", ...config } }, data, x);
const value = { fn: "sum" as const, col: { attr: "value" } };
const labels = (r: ReportResult) => r.categories.map((c) => c.label);
const months3 = { unit: "month" as const, n: 3, dir: "last" as const };

describe("insight", () => {
  it("counts by stage in order, keeping empty stages", () => {
    const r = run("insight", { groupBy: { attr: "stage" } });
    expect(r.kind).toBe("categories");
    expect(labels(r)).toEqual(["Lead", "Demo", "Offer", "Won", "Lost", "No stage"]);
    expect(r.values).toEqual([[1, 1, 0, 1, 1, 1]]);
    expect([r.total, r.segments, r.recordIds[0][3], r.categories[3].color]).toEqual([5, [{ key: "", label: "" }], ["d1"], "green"]);
  });
  it("adds money up, biggest first, and segments it", () => {
    const r = run("insight", { groupBy: { attr: "owner" }, segmentBy: { attr: "stage" }, metric: value });
    expect(labels(r)).toEqual(["Ana", "Tom", "No owner"]);
    expect(r.segments.map((s) => s.label)).toEqual(["Lead", "Demo", "Offer", "Won", "Lost", "No stage"]);
    expect(r.values[3]).toEqual([1000, 0, 0]);
    expect(r.format).toEqual({ type: "currency", currency: "GBP" });
    expect(r.total).toBe(1259);
  });
  it("counts a record once in the total, though it's in two groups", () => {
    const r = run("insight", { groupBy: { attr: "tags" } });
    expect([labels(r), r.values[0], r.total]).toEqual([["A", "B", "No tags"], [2, 1, 3], 5]);
  });
  it("charts dates without gaps, leaving out what has none", () => {
    const r = run("insight", { groupBy: { attr: "$created_at" }, bucket: "month", range: months3, compare: true });
    expect([r.kind, labels(r), r.values[0], r.previous, r.incompleteLast]).toEqual(["series", ["Oct 2026", "Nov 2026", "Dec 2026"], [1, 2, 2], [0, 0, 0], true]);
    const close = run("insight", { groupBy: { attr: "close" }, bucket: "week", metric: value });
    expect(close.categories).toHaveLength(5);
    expect([close.values[0], close.total]).toEqual([[200, 1000, 0, 0, 50], 1250]);
    expect(run("insight", { groupBy: { attr: "close" } }, { rows: [], changes: [] })).toMatchObject({ categories: [], total: 0 });
  });
  it("puts a late night in the right month for the person", () => {
    const late = { rows: [row("z", {}, "2026-06-30T23:30:00Z")], changes: [] };
    expect(labels(run("insight", { groupBy: { attr: "$created_at" } }, late))).toEqual(["Jul 2026", "Aug 2026", "Sep 2026", "Oct 2026", "Nov 2026", "Dec 2026"]);
    expect(labels(run("insight", { groupBy: { attr: "$created_at" } }, late, { ...ctx, tz: "UTC" }))[0]).toBe("Jun 2026");
  });
  it("gives one number, and the one before", () => {
    const r = run("insight", { metric: value, chart: "number", range: { unit: "month", n: 1, dir: "this" }, compare: true });
    expect([r.kind, r.total, r.previous, r.values, r.categories[0].label]).toEqual(["number", 9, [250], [[9]], "Total value"]);
    expect(run("insight", { metric: { fn: "avg", col: { attr: "chance" } } })).toMatchObject({ total: 0.3, format: { type: "number", percent: true } });
    expect(run("insight", { metric: { fn: "max", col: { attr: "value" } } }, { rows: [], changes: [] }).total).toBeNull();
  });
  it("maps countries, filters first, and gathers a long tail", () => {
    expect(run("insight", { groupBy: { attr: "place" }, chart: "map" }).categories.map((c) => c.key).sort()).toEqual(["", "FR", "GB"]);
    const filter: FilterGroup = { join: "and", items: [{ col: { attr: "value" }, op: "gte", value: 200 }] };
    expect(run("insight", { filter }).total).toBe(2);
    const many = Array.from({ length: 80 }, (_, i) => row(`r${i}`, { value: i < 40 ? i : 100 + i }));
    const r = run("insight", { groupBy: { attr: "value" }, segmentBy: { attr: "$name" } }, { rows: many, changes: [] });
    expect([r.categories.length, r.categories[49].label, r.segments.length, r.segments[11].key]).toEqual([50, "Other", 12, "$other"]);
    expect(r.values.flat().reduce<number>((s, v) => s + (v ?? 0), 0)).toBe(80);
  });
  it("filters on what a stage was", () => {
    const filter: FilterGroup = { join: "and", items: [{ col: { attr: "stage" }, op: "was", value: ["offer"], range: { from: "2026-11-01", to: "2026-11-30" } }] };
    expect(run("insight", { filter }).recordIds[0][0]).toEqual(["d1"]);
    expect(historyNeeded({ type: "insight", config: { source: {}, metric: { fn: "count" }, chart: "bar", filter } })).toEqual(["stage"]);
  });
});

describe("historical", () => {
  it("rebuilds each month's end by undoing what changed since", () => {
    const r = run("historical", { segmentBy: { attr: "stage" }, metric: value, bucket: "month", range: months3 });
    const at = (key: string) => r.values[r.segments.findIndex((s) => s.key === key)];
    expect(labels(r)).toEqual(["Oct 2026", "Nov 2026", "Dec 2026"]);
    expect([at("lead"), at("offer"), at("won"), at("demo"), at("lost")]).toEqual([[400, 50, 0], [0, 400, 0], [0, 0, 1000], [0, 200, 200], [0, 0, 50]]);
    expect([r.total, r.incompleteLast]).toEqual([1259, true]);
  });
  it("applies the filter to how things stood then", () => {
    const filter: FilterGroup = { join: "and", items: [{ col: { attr: "stage" }, op: "any_of", value: ["offer"] }] };
    expect(run("historical", { filter, range: months3 }).values).toEqual([[0, 1, 0]]);
    expect(run("historical", { range: months3, compare: true })).toMatchObject({ values: [[1, 3, 5]], previous: [0, 0, 0] });
  });
  it("puts back a long list of links logged as what came and went", () => {
    const x: EvalCtx = { ...ctx, attrs: new Map([...ctx.attrs, ["team", A("team", "record", {}, { multi: true })]]) }, now = Array.from({ length: 150 }, (_, i) => `p${i}`);
    const data = { rows: [row("c", { team: now })], changes: [moved("c", "2026-12-05T10:00:00Z", ["old"], ["p149"], "team")] };
    const filter = (id: string): FilterGroup => ({ join: "and", items: [{ col: { attr: "team" }, op: "any_of", value: [id] }] });
    expect(["p149", "old", "p3"].map((id) => run("historical", { filter: filter(id), range: { unit: "month", n: 2, dir: "last" } }, data, x).values[0])).toEqual([[0, 1], [1, 0], [1, 1]]);
  });
  it("rebuilds list entries from their own changes", () => {
    const inList: Row = { ...rows[0], entry: { id: "e1", workspaceId: "w", listId: "list", recordId: "d1", values: { step: "y" }, position: 0, createdAt: "2026-11-02T10:00:00Z", createdBy: null, updatedAt: "" } };
    const r = run("historical", { source: { listId: "list" }, segmentBy: { attr: "step" }, range: months3 }, { rows: [inList], changes: [...changes, moved("d1", "2026-12-03T10:00:00Z", "x", "y", "step", { entryId: "e1", listId: "list" })] });
    expect([r.segments.map((s) => s.key), r.values]).toEqual([["x", "y"], [[0, 1, 0], [0, 0, 1]]]);
  });
});

describe("funnel", () => {
  it("counts every stage passed, skipped ones too, but lost reaches nothing", () => {
    const r = run("funnel", { status: "stage" });
    expect(labels(r)).toEqual(["Lead", "Demo", "Offer", "Won"]);
    expect(r.values).toEqual([[4, 2, 1, 1]]);                      // d1 skipped demo
    expect(r.conversion).toEqual([{ ofFirst: 1, ofPrevious: 1 }, { ofFirst: 0.5, ofPrevious: 0.5 }, { ofFirst: 0.25, ofPrevious: 0.5 }, { ofFirst: 0.25, ofPrevious: 1 }]);
    expect([r.kind, r.total, r.recordIds[0][1]]).toEqual(["funnel", 4, ["d1", "d2"]]);
  });
  it("remembers a stage after the deal falls back, and measures lost against the stage before it", () => {
    const back = { rows: [row("b", { stage: "lead" })], changes: [moved("b", "2026-10-10T10:00:00Z", "lead", "offer"), moved("b", "2026-10-11T10:00:00Z", "offer", "lead")] };
    expect(run("funnel", { status: "stage" }, back).values).toEqual([[1, 1, 1, 0]]);
    const r = run("funnel", { status: "stage", stages: ["lead", "lost", "won"] });
    expect(r.values).toEqual([[4, 1, 1]]);
    expect(r.conversion![2]).toEqual({ ofFirst: 0.25, ofPrevious: 0.25 });
  });
  it("takes those who came in during the range, by segment, in money", () => {
    const r = run("funnel", { status: "stage", range: { from: "2026-11-01", to: "2026-11-30" }, segmentBy: { attr: "owner" }, metric: value, compare: true });
    expect([r.segments.map((s) => s.label), r.values]).toEqual([["Tom", "Ana"], [[200, 200, 0, 0], [50, 0, 0, 0]]]);
    expect(r.previous).toEqual([1000, 1000, 1000, 1000]);
  });
  it("finds the stage by itself, and copes with none", () => {
    expect(run("funnel", {}).categories).toHaveLength(4);
    expect(run("funnel", {}, { rows, changes }, { ...ctx, attrs: new Map() })).toMatchObject({ kind: "funnel", categories: [], total: null });
  });
});

describe("time in stage", () => {
  const D = 86_400_000;
  it("adds up each stay, the one still going included", () => {
    const r = run("time_in_stage", { status: "stage" });
    expect(labels(r)).toEqual(["Lead", "Demo", "Offer"]);
    // lead: d1 31 days, d2 2, d3 30, d4 6 days 10 hours · demo: d2 44d 10h · offer: d1 27
    expect(r.values[0].map((v) => Number((v! / D).toFixed(2)))).toEqual([Number(((31 + 2 + 30 + 6 + 10 / 24) / 4).toFixed(2)), 44.42, 27]);
    expect(r.format.type).toBe("duration");
    expect(run("time_in_stage", { status: "stage", stat: "max" }).values[0][0]).toBe(31 * D);
    expect(run("time_in_stage", { status: "stage", stat: "min", range: { from: "2026-11-01", to: "2026-11-30" } }).values[0]).toEqual([2 * D, (44 + 10 / 24) * D, 27 * D]);
    expect(run("time_in_stage", { status: "stage", stages: ["won"] }).recordIds).toEqual([[["d1"]]]);
  });
});

describe("stage changed", () => {
  it("counts arrivals over time, won unless told otherwise", () => {
    const r = run("stage_changed", { status: "stage", range: months3 });
    expect([r.kind, labels(r), r.values, r.total, r.incompleteLast]).toEqual(["series", ["Oct 2026", "Nov 2026", "Dec 2026"], [[0, 0, 1]], 1, true]);
    const two = run("stage_changed", { status: "stage", stages: ["lead", "offer"], range: months3, metric: value });
    expect([two.segments.map((s) => s.label), two.values]).toEqual([["Lead", "Offer"], [[1000, 250, 0], [0, 1000, 0]]]);
    expect(run("stage_changed", { status: "stage", stages: ["lead"], range: months3, groupBy: { attr: "owner" } })).toMatchObject({ kind: "categories", values: [[3, 1]] });
    expect(run("stage_changed", { status: "stage", chart: "number", range: { unit: "month", n: 1, dir: "this" }, compare: true })).toMatchObject({ kind: "number", total: 1, previous: [0] });
  });
  it("counts a record once a month, however often it bounces", () => {
    const data = { rows: [row("b", { stage: "won" }, "2026-12-01T00:00:00Z")], changes: [moved("b", "2026-12-02T00:00:00Z", "lead", "won"), moved("b", "2026-12-03T00:00:00Z", "won", "lead"), moved("b", "2026-12-04T00:00:00Z", "lead", "won")] };
    expect(run("stage_changed", { range: months3 }, data).values).toEqual([[0, 0, 1]]);
  });
});

/* a card dropped on Won by mistake and undone, or put right by hand a moment later (engine.ts and serverDb.ts keep to the same rule) */
describe("a move taken straight back", () => {
  const D = 86_400_000, only = (id: string): FilterGroup => ({ join: "and", items: [{ col: { attr: "stage" }, op: "was", value: [id] }] });
  const slip = (backAt: string, more: Change[] = []) => ({ rows: [row("s", { stage: "lead", value: 900 }, "2026-11-20T10:00:00Z")], changes: [...more, moved("s", "2026-12-25T23:59:00Z", "lead", "won"), moved("s", backAt, "won", "lead")] });
  const undone = slip("2026-12-25T23:59:01Z"), midnight = slip("2026-12-26T00:00:30Z"), meant = slip("2026-12-26T00:01:01Z"), days = { unit: "day" as const, n: 1, dir: "last" as const };
  it("counts for nothing in any report", () => {
    for (const data of [undone, midnight]) {
      expect(run("stage_changed", { status: "stage", range: months3, metric: value }, data)).toMatchObject({ values: [[0, 0, 0]], total: 0 });
      expect(run("funnel", { status: "stage" }, data).values).toEqual([[1, 0, 0, 0]]);
      expect(run("time_in_stage", { status: "stage", stages: ["lead", "won"], stat: "max" }, data).values).toEqual([[36 * D + 10 * 3_600_000, null]]);
      expect(run("historical", { segmentBy: { attr: "stage" }, bucket: "day", range: days }, data).segments.map((s) => s.key)).toEqual(["lead"]);
      expect(run("insight", { filter: only("won") }, data).total).toBe(0);
      expect(historyIndex(data.changes, ctx.now).stageSince(data.rows[0], "stage")).toBe("2026-11-20T10:00:00.000Z");
    }
  });
  it("still counts when it stood for longer than two minutes, but not as won: it isn't", () => {
    expect(run("stage_changed", { status: "stage", range: months3, metric: value }, meant)).toMatchObject({ values: [[0, 0, 0]], total: 0 });
    expect(run("stage_changed", { status: "stage", chart: "number", range: months3 }, meant).total).toBe(0);
    expect(run("stage_changed", { status: "stage", stages: ["lead"], range: months3 }, meant)).toMatchObject({ values: [[0, 1, 1]], total: 1 });
    expect(run("funnel", { status: "stage" }, meant).values).toEqual([[1, 1, 1, 1]]);
    expect(run("historical", { segmentBy: { attr: "stage" }, bucket: "day", range: days }, meant)).toMatchObject({ values: [[0, 1], [1, 0]] });
    expect(run("insight", { filter: only("won") }, meant).total).toBe(1);
    expect(historyIndex(meant.changes, ctx.now).stageSince(meant.rows[0], "stage")).toBe("2026-12-26T00:01:01.000Z");
  });
  it("counts one won again from then, one won and paid from when it was won, and one lost only while it is", () => {
    const by = (last: string, ...more: Change[]) => ({ rows: [row("s", { stage: last }, "2026-10-01T10:00:00Z")], changes: more });
    const won = moved("s", "2026-10-10T10:00:00Z", "lead", "won"), back = moved("s", "2026-11-10T10:00:00Z", "won", "demo");
    expect(run("stage_changed", { status: "stage", range: months3 }, by("won", won, back, moved("s", "2026-12-10T10:00:00Z", "demo", "won"))).values).toEqual([[0, 0, 1]]);
    const paid = { ...ctx, attrs: new Map([["stage", { ...attrs[0], config: { options: [...attrs[0].config.options!, { id: "paid", title: "Paid", color: "green" as const, outcome: "won" as const }] } }]]) };
    expect(run("stage_changed", { status: "stage", stages: ["won"], range: months3 }, by("paid", won, moved("s", "2026-12-10T10:00:00Z", "won", "paid")), paid).values).toEqual([[1, 0, 0]]);
    const lost = moved("s", "2026-10-10T10:00:00Z", "lead", "lost"), stages = { status: "stage", stages: ["won", "lost"], range: months3 };
    expect(run("stage_changed", stages, by("lost", lost)).values).toEqual([[0, 0, 0], [1, 0, 0]]);
    expect(run("stage_changed", stages, by("won", lost, moved("s", "2026-12-10T10:00:00Z", "lost", "won"))).values).toEqual([[0, 0, 1], [0, 0, 0]]);
    // its stage was cleared: in no stage isn't won, and won again counts from then
    const cleared = { ...moved("s", "2026-11-10T10:00:00Z", "won", "x"), new: null }, none = { rows: [row("s", {}, "2026-10-01T10:00:00Z")], changes: [won, cleared] };
    expect(run("stage_changed", { status: "stage", range: months3 }, none).total).toBe(0);
    expect(run("stage_changed", { status: "stage", range: months3 }, by("won", won, cleared, { ...moved("s", "2026-12-10T10:00:00Z", "x", "won"), old: null })).values).toEqual([[0, 0, 1]]);
  });
  it("leaves the moves around it as they were", () => {
    const back = slip("2026-12-25T23:59:01Z", [moved("s", "2026-12-02T10:00:00Z", "demo", "lead"), moved("s", "2026-11-25T10:00:00Z", "lead", "demo")]);
    expect(run("stage_changed", { status: "stage", stages: ["lead", "demo", "won"], range: months3 }, back)).toMatchObject({ values: [[0, 1, 1], [0, 1, 0], [0, 0, 0]] });
    // done again, and meant this time
    const again = { rows: [row("s", { stage: "won" }, "2026-11-20T10:00:00Z")], changes: [...undone.changes, moved("s", "2026-12-25T23:59:40Z", "lead", "won")] };
    expect(run("stage_changed", { status: "stage", range: months3 }, again).total).toBe(1);
    expect(historyIndex(again.changes, ctx.now).stageSince(again.rows[0], "stage")).toBe("2026-12-25T23:59:40.000Z");
  });
});

describe("history", () => {
  const h = historyIndex(changes, ctx.now), D = 86_400_000;
  it("knows where a deal was, when, and for how long", () => {
    const [d1, d2] = rows, day = (s: string) => new Date(`${s}T00:00:00Z`);
    expect([h.was(d1, "stage", ["lead"], null, null), h.was(d1, "stage", ["demo"], null, null), h.was(d1, "stage", ["lead"], day("2026-11-06"), null), h.was(d1, "stage", ["offer"], day("2026-11-10"), day("2026-11-11"))]).toEqual([true, false, false, true]);
    expect(h.stageSince(d1, "stage")).toBe("2026-12-02T10:00:00.000Z");
    expect(h.stageSince(d2, "stage")).toBe("2026-11-12T10:00:00.000Z");
    expect(h.stageSince(rows[3], "stage")).toBe("2026-12-20T10:00:00.000Z");
    expect(h.stageSince(rows[4], "stage")).toBeNull();
    expect([h.stageTime(d1, "stage", ["lead"]), h.stageTime(d1, "stage", ["lead", "offer"]), h.stageTime(d1, "stage", ["demo"])]).toEqual([31 * D, 58 * D, 0]);
  });
  it("measures and filters by the time in a stage, from the changes it asks for", () => {
    const metric = { fn: "max" as const, col: { attr: "$since:stage" } }, x = { ...ctx, ...h };
    expect(historyNeeded({ type: "insight", config: { filter: null, metric } as unknown as ReportConfig })).toEqual(["stage"]);
    const r = run("insight", { metric, groupBy: { attr: "stage" } }, undefined, x);
    expect(r.format).toEqual({ type: "duration" });
    const demo = r.categories.findIndex((c) => c.key === "demo");
    expect(Math.round((r.values[0][demo] ?? 0) / D)).toBe(44);      // 12 Nov to 26 Dec
    const filter = { join: "and", items: [{ col: { attr: "$since:stage" }, op: "gt", value: 20 }] } as unknown as FilterGroup;
    expect(historyNeeded({ type: "insight", config: { filter, metric: { fn: "count" } } as unknown as ReportConfig })).toEqual(["stage"]);
    expect(run("insight", { filter, chart: "number" }, undefined, x).total).toBe(2);      // d1 since 2 Dec, d2 since 12 Nov
  });
  it("trusts the record when a change hasn't been logged yet", () => {
    const fresh = row("d2", { stage: "won" }, "2026-11-10T10:00:00Z", { updatedAt: "2026-12-26T19:00:00Z" });
    expect(h.stageSince(fresh, "stage")).toBe("2026-12-26T19:00:00.000Z");
    expect(h.was(fresh, "stage", ["demo"], null, null)).toBe(true);
  });
  it("says what to load and what is measured", () => {
    expect(historyNeeded({ type: "historical", config: {} as ReportConfig })).toBe("all");
    expect(historyNeeded({ type: "funnel", config: { status: "stage", filter: null } as unknown as ReportConfig })).toEqual(["stage"]);
    expect(historyNeeded({ type: "insight", config: { filter: null } as unknown as ReportConfig })).toBeNull();
    expect([metricLabel({ fn: "count" }, ctx), metricLabel({ fn: "avg", col: { attr: "value" } }, ctx)]).toEqual(["Records", "Average value"]);
  });
});

describe("periods", () => {
  const made = (...days: string[]) => ({ rows: days.map((d, i) => row(`p${i}`, { stage: "won", value: 10, close: d }, `${d}T12:00:00Z`)), changes: [] as Change[] });
  const created = { attr: "$created_at" };
  const days = made("2026-09-20", "2026-10-10", "2026-10-28", "2026-11-05", "2026-11-28", "2026-12-24");
  const part = { from: "2026-11-15", to: "2026-12-10" };
  it("counts only the period's own days, though it starts or ends part-way through a month", () => {
    const data = made("2026-11-05", "2026-11-20", "2026-12-05", "2026-12-20");
    for (const [type, more] of [["insight", { groupBy: created }], ["stage_changed", {}]] as const) {
      const r = run(type, { ...more, bucket: "month", range: part }, data);
      expect([type, labels(r), r.values, r.total]).toEqual([type, ["Nov 2026", "Dec 2026"], [[1, 1]], 2]);
      expect(r.incompleteLast).toBe(false);                       // the period ended on the 10th
    }
  });
  it("means the same by month, by owner and as one number", () => {
    const range = { unit: "day" as const, n: 30, dir: "last" as const };        // from 26 November
    expect(run("stage_changed", { range, chart: "number" }, days).total).toBe(2);
    expect(run("stage_changed", { range, groupBy: { attr: "stage" } }, days).total).toBe(2);
    expect(run("stage_changed", { range, bucket: "month" }, days)).toMatchObject({ total: 2, values: [[1, 1]] });
    expect(run("insight", { range, chart: "number" }, days).total).toBe(2);
    expect(run("insight", { range, groupBy: created, bucket: "month" }, days)).toMatchObject({ total: 2, values: [[1, 1]] });
  });
  it("leaves out dates still to come from a period that ends today", () => {
    const data = made("2026-12-20", "2026-12-31");
    expect(run("insight", { groupBy: { attr: "close" }, bucket: "month", range: months3 }, data)).toMatchObject({ values: [[0, 0, 1]], total: 1 });
    expect(run("insight", { groupBy: { attr: "close" }, bucket: "month", range: { unit: "month", n: 1, dir: "this" } }, data)).toMatchObject({ values: [[2]], total: 2 });
  });
  it("shows what's ahead in whole bars, and says what's dated before the first", () => {
    const data = made("2026-11-28", "2026-12-03", "2026-12-20", "2026-12-31", "2027-02-10", "2027-03-01"), close = { groupBy: { attr: "close" }, metric: value };
    const ahead = (unit: "day" | "week" | "month" | "quarter", n: number, bucket: "day" | "week" | "month" | "quarter", more: Partial<ReportConfig> = {}) => { const r = run("insight", { ...close, bucket, range: { unit, n, dir: "next" }, ...more }, data); return [r.values[0], r.total, r.overdue ?? null]; };
    // all of December, not only what's left of it
    expect(ahead("month", 3, "month")).toEqual([[30, 0, 10], 40, { before: "Dec 2026", value: 10, count: 1, recordIds: ["p0"] }]);
    expect(ahead("quarter", 2, "quarter")).toEqual([[40, 20], 60, null]);
    expect(ahead("week", 2, "week")).toEqual([[0, 10], 10, { before: "the week of 21 Dec", value: 30, count: 3, recordIds: ["p0", "p1", "p2"] }]);
    // a period that isn't made of whole bars starts today, and so does one number
    expect(ahead("day", 90, "month")).toEqual([[10, 0, 10, 10], 30, { before: "today", value: 30, count: 3, recordIds: ["p0", "p1", "p2"] }]);
    expect(ahead("month", 3, "month", { chart: "number" })).toEqual([[30], 30, null]);
    expect(run("insight", { ...close, bucket: "month", range: { unit: "month", n: 3, dir: "next" }, compare: true }, data).previous).toEqual([0, 0, 10]);        // September, October and November
    // being added isn't something that can be late
    expect(run("insight", { groupBy: created, bucket: "month", range: { unit: "month", n: 3, dir: "next" } }, data).overdue).toBeUndefined();
  });
  it("takes last month as the whole of it, beside the month before", () => {
    const data = made("2026-10-01", "2026-10-31", "2026-11-01", "2026-11-30", "2026-12-01"), range = { unit: "month" as const, n: 1, dir: "previous" as const };
    for (const [type, more] of [["insight", { groupBy: created }], ["stage_changed", {}]] as const) {
      const r = run(type, { ...more, bucket: "month", range, compare: true }, data);
      expect([type, labels(r), r.values, r.total, r.previous, r.previousTotal, r.incompleteLast]).toEqual([type, ["Nov 2026"], [[2]], 2, [2], 2, false]);
      expect(run(type, { ...more, chart: "number", range, compare: true }, data)).toMatchObject({ total: 2, previousTotal: 2 });
    }
    expect(run("historical", { bucket: "month", range: { ...range, unit: "quarter" } }, data).categories.map((c) => c.label)).toEqual(["Jul 2026", "Aug 2026", "Sep 2026"]);
  });
  it("compares this month with last month, day against day", () => {
    const data = made("2026-10-31", "2026-11-01", "2026-11-30", "2026-12-01", "2026-12-02");
    for (const [type, more] of [["insight", { groupBy: created }], ["stage_changed", {}]] as const) {
      const r = run(type, { ...more, bucket: "day", range: { unit: "month", n: 1, dir: "this" }, compare: true }, data);
      expect([type, r.categories.length, r.previous![0], r.previous![29], r.previous![30], r.previousTotal]).toEqual([type, 31, 1, 1, 0, 2]);
    }
    // March is longer than February: nothing of the period before is lost from its total
    const feb = { ...ctx, now: new Date("2027-02-20T12:00:00Z") }, r = run("insight", { groupBy: created, bucket: "day", range: { unit: "month", n: 1, dir: "this" }, compare: true }, made("2027-01-01", "2027-01-31"), feb);
    expect([r.categories.length, r.previous!.length, r.previous![0], r.previousTotal]).toEqual([28, 28, 1, 2]);
  });
  it("compares a part-month with the same part, and whole months with whole months", () => {
    const r = run("insight", { groupBy: created, bucket: "month", range: part, compare: true }, made("2026-09-10", "2026-09-20", "2026-10-05", "2026-10-20", "2026-11-20"));
    expect([r.values[0], r.previous, r.previousTotal]).toEqual([[1, 0], [1, 1], 2]);        // 15 Sep to 10 Oct
    const whole = run("insight", { groupBy: created, bucket: "month", range: { from: "2026-11-01", to: "2026-11-30" }, compare: true }, made("2026-10-01", "2026-10-31", "2026-11-30"));
    expect([whole.values[0], whole.previous]).toEqual([[1], [2]]);
    const last = run("insight", { groupBy: created, bucket: "month", range: months3, compare: true }, made("2026-07-01", "2026-09-30", "2026-10-01"));
    expect([last.values[0], last.previous]).toEqual([[1, 0, 0], [1, 0, 1]]);
  });
  it("takes a period open at either end", () => {
    const ends = (r: ReportResult) => [labels(r)[0], labels(r)[r.categories.length - 1], r.total];
    const old = made("2025-02-10", "2025-06-20", "2026-11-05");
    expect(ends(run("insight", { groupBy: created, bucket: "month", range: { to: "2025-06-30" } }, old))).toEqual(["Feb 2025", "Jun 2025", 2]);
    expect(ends(run("insight", { groupBy: created, bucket: "month", range: { from: "2025-06-01" } }, old))).toEqual(["Jun 2025", "Dec 2026", 2]);
    expect(ends(run("insight", { groupBy: { attr: "close" }, bucket: "month", range: { from: "2026-11-01" } }, made("2026-11-05", "2027-03-01")))).toEqual(["Nov 2026", "Mar 2027", 2]);
    expect(ends(run("stage_changed", { bucket: "month", range: { to: "2025-06-30" } }, old))).toEqual(["Feb 2025", "Jun 2025", 2]);
    expect(ends(run("historical", { bucket: "month", range: { to: "2025-06-30" } }, old))).toEqual(["Jul 2024", "Jun 2025", 2]);
  });
  it("takes all time to mean all time", () => {
    const old = made("2024-02-10", "2026-11-05");
    expect(run("stage_changed", { chart: "number" }, old).total).toBe(2);
    expect(run("stage_changed", { groupBy: { attr: "stage" } }, old).total).toBe(2);
    expect(run("stage_changed", { bucket: "year" }, old)).toMatchObject({ total: 2, values: [[1, 0, 1]] });
  });
  it("stops a history at the end of its period", () => {
    const data = { rows: [row("a", { stage: "won" }, "2026-11-01T00:00:00Z"), row("b", { stage: "won" }, "2026-12-20T00:00:00Z")], changes: [] };
    expect(run("historical", { bucket: "month", range: part }, data)).toMatchObject({ values: [[1, 1]], total: 1, incompleteLast: false });
    expect(run("historical", { bucket: "month", range: months3 }, data)).toMatchObject({ values: [[0, 1, 2]], total: 2, incompleteLast: true });
  });
  it("compares a history with the same day last month", () => {
    const r = run("historical", { bucket: "day", range: { unit: "month", n: 1, dir: "this" }, compare: true }, made("2026-10-20", "2026-11-02", "2026-11-28", "2026-12-03"));
    expect([r.categories.length, r.values[0][0], r.values[0][25], r.previous![0], r.previous![1], r.previous![25], r.previousTotal]).toEqual([26, 3, 4, 1, 2, 2, 2]);
  });
  it("gives the total before for a figure that can't be added up", () => {
    const r = run("insight", { groupBy: created, bucket: "month", range: months3, compare: true, metric: { fn: "avg", col: { attr: "value" } } }, { rows: [row("a", { value: 10 }, "2026-07-05T00:00:00Z"), row("b", { value: 20 }, "2026-07-06T00:00:00Z"), row("c", { value: 60 }, "2026-09-06T00:00:00Z")], changes: [] });
    expect([r.previous, r.previousTotal]).toEqual([[15, null, 60], 30]);
    expect(run("insight", { groupBy: { attr: "stage" }, range: months3, compare: true }, days).previousTotal).toBe(1);      // 26 June to 25 September: the one of the 20th
    expect(run("funnel", { status: "stage", range: { from: "2026-11-01", to: "2026-11-30" }, compare: true }).previousTotal).toBe(1);
  });
});

describe("the details that would mislead", () => {
  const many = (n: number, more: (i: number) => Record<string, Value | null>) => Array.from({ length: n }, (_, i) => row(`x${i}`, more(i)));
  it("keeps the biggest options, not the first ones, when there are too many to show", () => {
    const options = Array.from({ length: 30 }, (_, i) => ({ id: `o${i}`, title: i === 3 ? "Other" : `Option ${i}`, color: "blue" as const }));
    const x: EvalCtx = { ...ctx, attrs: new Map([...ctx.attrs, ["kind", A("kind", "select", { options })]]) };
    const data = { rows: [...many(30, (i) => ({ kind: `o${i}` })), ...many(9, () => ({ kind: "o29" })), ...many(5, () => ({ kind: "o3" }))], changes: [] };
    const r = run("insight", { groupBy: { attr: "$created_at" }, segmentBy: { attr: "kind" } }, data, x), keys = r.segments.map((s) => s.key);
    expect([keys.length, keys.includes("o29"), keys.indexOf("o3") < keys.indexOf("o29"), keys[11]]).toEqual([12, true, true, "$other"]);
    expect(r.segments[11].label).toBe("Everything else");                        // "Other" is already one of their options
    expect(r.values.flat().reduce<number>((s, v) => s + (v ?? 0), 0)).toBe(44);
  });
  it("draws one number as one number, even with a grouping left over", () => {
    expect(run("insight", { chart: "number", groupBy: { attr: "stage" }, metric: value })).toMatchObject({ kind: "number", total: 1259, values: [[1259]] });
  });
  it("puts back links that were only taken away from a long list", () => {
    const x: EvalCtx = { ...ctx, attrs: new Map([...ctx.attrs, ["team", A("team", "record", {}, { multi: true })]]) }, range = { unit: "month" as const, n: 2, dir: "last" as const };
    const at = (id: string, data: { rows: Row[]; changes: Change[] }) => run("historical", { filter: { join: "and", items: [{ col: { attr: "team" }, op: "any_of", value: [id] }] }, range }, data, x).values[0];
    const long = Array.from({ length: 150 }, (_, i) => `p${i}`);
    const cut = { rows: [row("c", { team: long })], changes: [moved("c", "2026-12-05T10:00:00Z", ["gone"], null, "team")] };
    expect(["p3", "gone"].map((id) => at(id, cut))).toEqual([[1, 1], [1, 0]]);
    // a short list is logged whole, so the value before is exactly what it says
    const short = { rows: [row("c", { team: ["a", "b"] })], changes: [moved("c", "2026-12-05T10:00:00Z", ["a"], ["a", "b"], "team"), moved("c", "2026-12-06T10:00:00Z", null, ["a"], "team")] };
    expect(at("b", short)).toEqual([0, 1]);
  });
  it("reads what a stage was from the record's real history, whatever month is being rebuilt", () => {
    // d1 left Lead on 5 November, so it was not in Lead in late December, though October's copy of it is
    const filter: FilterGroup = { join: "and", items: [{ col: { attr: "stage" }, op: "was", value: ["lead"], range: { from: "2026-12-22", to: "2026-12-26" } }] };
    expect(run("historical", { filter, range: months3 }, { rows: [rows[0]], changes }).values).toEqual([[0, 0, 0]]);
  });
  it("opens a record once, though it's in the list twice", () => {
    const twice = ["e1", "e2"].map((id): Row => ({ ...rows[0], entry: { id, workspaceId: "w", listId: "list", recordId: "d1", values: { step: "x" }, position: 0, createdAt: "2026-11-02T10:00:00Z", createdBy: null, updatedAt: "" } }));
    expect(run("insight", { source: { listId: "list" }, groupBy: { attr: "step" } }, { rows: twice, changes: [] })).toMatchObject({ values: [[2, 0]], recordIds: [[["d1"], []]] });
  });
  it("groups by the last time you were in touch", () => {
    const x: EvalCtx = { ...ctx, attrs: new Map([...ctx.attrs, ["last", A("last", "interaction", { comms: "last" })]]) };
    const talked = { ...rows[0], record: { ...rows[0].record, comms: { last: { at: "2026-12-02T10:00:00Z", userId: "u1", kind: "email" as const } } } };
    expect(run("insight", { groupBy: { attr: "last" }, range: months3 }, { rows: [talked, rows[1]], changes: [] }, x)).toMatchObject({ kind: "series", values: [[0, 0, 1]] });
  });
  it("asks for the history a formula needs", () => {
    const attrs = new Map([...ctx.attrs, ["days", A("days", "formula", { expr: 'timeSpentIn({stage}, "Lead")', output: "number" })]]);
    const cfg = (more: Partial<ReportConfig>) => ({ source: { objectId: "deals" }, filter: null, metric: { fn: "count" }, chart: "bar", ...more }) as ReportConfig;
    expect(historyNeeded({ type: "insight", config: cfg({ metric: { fn: "avg", col: { attr: "days" } } }) }, attrs)).toEqual(["stage"]);
    expect(historyNeeded({ type: "insight", config: cfg({ groupBy: { attr: "value" } }) }, attrs)).toBeNull();
    expect(historyNeeded({ type: "funnel", config: cfg({}) }, attrs)).toEqual(["stage"]);
    expect(historyNeeded({ type: "funnel", config: cfg({}) })).toBe("all");       // which stage isn't known, so everything
  });
});

/* Random deals with random histories, in awkward time zones, against a plain count that shares no code with the engine:
   it turns every moment into a calendar day once, then only compares day strings. */
describe("agrees with counting by hand", () => {
  const STAGES = ["lead", "demo", "offer", "won", "lost"], ZONES = ["Europe/London", "America/New_York", "Asia/Kathmandu", "Pacific/Auckland", "UTC"], BUCKETS = ["day", "week", "month", "quarter", "year"] as const;
  const random = (seed: number) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const plus = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
  const first = (day: string, b: (typeof BUCKETS)[number]): string => {
    const m = Number(day.slice(5, 7));
    return b === "day" ? day : b === "week" ? plus(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7)) : b === "month" ? `${day.slice(0, 7)}-01` : b === "quarter" ? `${day.slice(0, 4)}-${String(m - ((m - 1) % 3)).padStart(2, "0")}-01` : `${day.slice(0, 4)}-01-01`;
  };
  interface Deal { id: string; value: number; events: { at: number; day: string; stage: string }[] }        // the first event is being added
  const world = (seed: number) => {
    const r = random(seed), pick = <T,>(l: readonly T[]) => l[Math.floor(r() * l.length)], tz = pick(ZONES);
    const now = new Date(Date.UTC(2026, 11, 1) + r() * 30 * 86_400_000), local = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }), dayOf = (t: number) => local.format(t);
    const deals = Array.from({ length: 25 }, (_, i): Deal => {
      let at = +now - r() * 420 * 86_400_000, stage = pick(STAGES);
      const events = [{ at, day: dayOf(at), stage }];
      for (let k = Math.floor(r() * 5); k > 0; k--) {
        at += r() * (+now - at); const was = stage; stage = pick(STAGES.filter((s) => s !== stage)); events.push({ at, day: dayOf(at), stage });
        // and some put straight back, in up to four minutes
        if (r() < 0.3 && at + 240_000 < +now) { at += r() * 240_000; stage = was; events.push({ at, day: dayOf(at), stage }); }
      }
      return { id: `h${i}`, value: Math.floor(r() * 90) + 1, events };
    });
    const iso = (t: number) => new Date(t).toISOString(), whole = (t: number) => Date.parse(iso(t));
    for (const d of deals) for (const e of d.events) e.at = whole(e.at);
    const data = {
      rows: deals.map((d) => row(d.id, { stage: d.events[d.events.length - 1].stage, value: d.value }, iso(d.events[0].at), { updatedAt: iso(d.events[d.events.length - 1].at) })),
      changes: deals.flatMap((d) => d.events.slice(1).map((e, i) => moved(d.id, iso(e.at), d.events[i].stage, e.stage))).sort(() => r() - 0.5),
    };
    // what the counts below go by: a move put back within two minutes never happened
    for (const d of deals) d.events = d.events.reduce<Deal["events"]>((past, e) => { const n = past.length; if (n > 1 && past[n - 2].stage === e.stage && e.at - past[n - 1].at <= 120_000) past.pop(); else past.push(e); return past; }, []);
    const bucket = pick(BUCKETS), today = dayOf(+now), a = plus(today, -Math.floor(r() * 400)), b = plus(a, Math.floor(r() * 200)), range = { from: a, to: b < today ? b : today };
    return { deals, data, bucket, range, today, x: { ...ctx, tz, now }, inside: (day: string) => day >= range.from && day <= range.to };
  };
  /** the chart's points that aren't zero */
  const shown = (r: ReportResult, seg = 0) => Object.fromEntries(r.categories.map((c, i) => [c.key, r.values[seg]?.[i] ?? 0]).filter(([, v]) => v));
  const tally = (keys: string[]) => { const o: Record<string, number> = {}; for (const k of keys) o[k] = (o[k] ?? 0) + 1; return o; };
  const seeds = Array.from({ length: 150 }, (_, i) => i + 1);

  it("by date, as one number, and against the period before", () => {
    for (const seed of seeds) {
      const w = world(seed), base = { groupBy: { attr: "$created_at" }, bucket: w.bucket, range: w.range }, added = w.deals.map((d) => d.events[0].day), hits = added.filter(w.inside);
      const r = run("insight", { ...base, compare: true }, w.data, w.x);
      expect([seed, shown(r), r.total]).toEqual([seed, tally(hits.map((d) => first(d, w.bucket))), hits.length]);
      expect([seed, run("insight", { ...base, chart: "number" }, w.data, w.x).total]).toEqual([seed, hits.length]);
      if (w.bucket === "day" || w.bucket === "week") {
        const back = r.categories.length * (w.bucket === "day" ? 1 : 7), then = added.filter((d) => d >= plus(w.range.from, -back) && d <= plus(w.range.to, -back));
        expect([seed, Object.fromEntries(r.categories.map((c, i) => [c.key, r.previous![i]]).filter(([, v]) => v)), r.previousTotal]).toEqual([seed, tally(then.map((d) => first(plus(d, back), w.bucket))), then.length]);
      }
    }
  });
  it("arrivals in a stage", () => {
    for (const seed of seeds) {
      const w = world(seed), r = run("stage_changed", { status: "stage", stages: ["demo", "won"], bucket: w.bucket, range: w.range }, w.data, w.x);
      // won counts only while it is: nothing but won after it
      for (const d of w.deals) d.events = d.events.filter((e, i) => e.stage !== "won" || d.events.slice(i).every((x) => x.stage === "won"));
      ["demo", "won"].forEach((stage, i) => {
        const points = w.deals.flatMap((d) => [...new Set(d.events.filter((e) => e.stage === stage && w.inside(e.day)).map((e) => first(e.day, w.bucket)))]);
        expect([seed, stage, shown(r, i)]).toEqual([seed, stage, tally(points)]);
      });
      const any = w.deals.filter((d) => d.events.some((e) => (e.stage === "demo" || e.stage === "won") && w.inside(e.day))).length;
      expect([seed, r.total, run("stage_changed", { status: "stage", stages: ["demo", "won"], chart: "number", range: w.range }, w.data, w.x).total]).toEqual([seed, any, any]);
    }
  });
  it("how things stood at the end of each period", () => {
    for (const seed of seeds) {
      const w = world(seed), r = run("historical", { segmentBy: { attr: "stage" }, metric: value, bucket: w.bucket, range: w.range }, w.data, w.x);
      r.categories.forEach((c, i) => {
        let last = c.key; while (first(plus(last, 1), w.bucket) === c.key) last = plus(last, 1);
        const end = [last, w.range.to, w.today].sort()[0], then: Record<string, number> = {};
        for (const d of w.deals) { const e = d.events.filter((x) => x.day <= end).pop(); if (e) then[e.stage] = (then[e.stage] ?? 0) + d.value; }
        expect([seed, c.key, Object.fromEntries(r.segments.map((s, k) => [s.key, r.values[k][i]]).filter(([, v]) => v))]).toEqual([seed, c.key, then]);
      });
    }
  });
  it("the funnel, and the time in each stage", () => {
    const path = STAGES.slice(0, 4);
    for (const seed of seeds) {
      const w = world(seed), t = +w.x.now;
      const furthest = w.deals.map((d) => Math.max(...d.events.map((e) => path.indexOf(e.stage))));
      expect([seed, run("funnel", { status: "stage" }, w.data, w.x).values[0]]).toEqual([seed, path.map((_, i) => furthest.filter((f) => f >= i).length)]);
      const spent = (d: Deal, stage: string) => d.events.reduce((n, e, i) => n + (e.stage === stage ? (d.events[i + 1]?.at ?? t) - e.at : 0), 0);
      const h = historyIndex(w.data.changes, w.x.now);
      w.deals.forEach((d, i) => expect([seed, d.id, STAGES.map((s) => h.stageTime(w.data.rows[i], "stage", [s]))]).toEqual([seed, d.id, STAGES.map((s) => spent(d, s))]));
      const most = run("time_in_stage", { status: "stage", stages: STAGES, stat: "max" }, w.data, w.x).values[0];
      expect([seed, most]).toEqual([seed, STAGES.map((s) => { const been = w.deals.filter((d) => d.events.some((e) => e.stage === s)); return been.length ? Math.max(...been.map((d) => spent(d, s))) : null; })]);
    }
  });
});

describe("as its dashboard shows it", () => {
  const year = { unit: "year" as const, n: 1, dir: "this" as const }, quarter = { ...year, unit: "quarter" as const }, owner = { attr: "owner" };
  const won: ReportConfig = { source: { objectId: "deals" }, filter: null, metric: value, status: "stage", stages: ["won"], range: year, bucket: "month", chart: "number", target: 500_000, compare: true };
  it("a target for the year isn't one for the quarter, nor for one person", () => {
    expect(overPeriod("stage_changed", won, quarter)).toEqual({ ...won, range: quarter, target: null });
    expect(overPeriod("stage_changed", won, { ...year })).toBe(won);                                                                 // the same period, chosen on the dashboard
    expect(onlyTheirs("stage_changed", won, "u2", owner)).toEqual({ ...won, target: null, filter: { join: "and", items: [{ col: owner, op: "any_of", value: ["u2"] }] } });
    expect(onlyTheirs("stage_changed", won, "u2", null)).toBe(won);                                                                 // nobody's in particular: it stays whole
  });
  it("a target for each bar, a level, a share, an average or a time holds for any period; and a bar for each person has theirs", () => {
    const target = (type: Report["type"], c: Partial<ReportConfig> & { share?: FilterGroup }, r: AnyRange = quarter) => overPeriod(type, { ...won, ...c }, r).target, theirs = (type: Report["type"], c: Partial<ReportConfig> & { share?: FilterGroup }) => onlyTheirs(type, { ...won, ...c }, "u1", owner).target;
    const share: FilterGroup = { join: "and", items: [] }, byOwner = { groupBy: owner, bucket: undefined, chart: "bar" as const };
    expect([target("stage_changed", { chart: "bar" }), target("stage_changed", { chart: "bar" }, { ...quarter, unit: "month" })]).toEqual([500_000, null]);          // months in a quarter; days in a month
    expect([target("historical", { chart: "line" }), target("insight", { share }), target("insight", { metric: { fn: "avg", col: { attr: "value" } } }), target("time_in_stage", {}), target("insight", byOwner)]).toEqual([500_000, 500_000, 500_000, 500_000, null]);
    expect([theirs("historical", { chart: "line" }), theirs("insight", { share }), theirs("time_in_stage", {}), theirs("insight", byOwner), theirs("insight", { ...byOwner, chart: "number" })]).toEqual([null, 500_000, 500_000, 500_000, null]);
  });
  it("what's ahead and what's as it stands now keep their own period, and nothing's compared with a period that can't be", () => {
    const ahead = { ...won, range: { ...year, dir: "next" as const } }, now = { ...won, range: undefined };
    expect([overPeriod("insight", ahead, quarter), overPeriod("insight", now, quarter), overPeriod("insight", won, null)]).toEqual([ahead, now, won]);
    expect(overPeriod("stage_changed", won, { from: "2026-02-01" }).compare).toBe(false);
  });
});

describe("emails, meetings and calls", () => {
  type Act = { id: string; at: string; userId: string | null; kind: ActivityCount["kind"]; direction: ActivityCount["direction"]; with: string[] };
  /** what the database answers (crm_activity_counts; run.mjs 0062 holds it to the same) */
  const answer = (acts: Act[], q: ActivityAsk, x: EvalCtx): ActivityCount[] => {
    const out = new Map<string, ActivityCount>(), part = q.by.find((b): b is Bucket => !["user", "kind", "direction"].includes(b));
    for (const a of acts) {
      const day = localDay(a.at, x.tz);
      if (Date.parse(a.at) >= x.now.getTime() || (q.from && day < q.from) || (q.to && day > q.to) || (q.users && !q.users.includes(a.userId ?? ""))) continue;
      const c = { day: part ? bucketStart(a.at, part, x.tz) : null, userId: q.by.includes("user") ? a.userId : null, kind: q.by.includes("kind") ? a.kind : null, direction: q.by.includes("direction") ? a.direction : null }, k = JSON.stringify(c), had = out.get(k);
      if (had) had.n++; else out.set(k, { ...c, n: 1 });
    }
    return [...out.values()];
  };
  const x: EvalCtx = { ...ctx, attrs: new Map([...ctx.attrs, ...ACTIVITY_ATTRS.map((a) => [a.id, a] as const)]) };
  const make = (seed: number, size: number): Act[] => { let s = seed; const r = (k: number) => (s = (s * 16807) % 2147483647) % k; return Array.from({ length: size }, (_, i) => ({ id: `a${i}`, at: new Date(Date.parse("2025-10-01T00:00:00Z") + r(460 * 24 * 60) * 60_000).toISOString(), userId: ["u1", "u2", null][r(3)], kind: (["email", "meeting", "call", "other"] as const)[r(4)], direction: ([null, "in", "out"] as const)[r(3)], with: [`p${r(9)}`] })); };
  const configs: ReportConfig[] = [null, ACT.user, ACT.kind, ACT.direction, ACT.at].flatMap((group) => (group === ACT.at ? [undefined, "day", "week", "quarter", "year"] : [undefined]).flatMap((bucket) => [null, ACT.user, ACT.kind].flatMap((segment) => (["bar", "number"] as const).map((chart) => ({
    source: {}, filter: null, metric: { fn: "count" as const }, chart, ...(bucket ? { bucket: bucket as Bucket } : {}), ...(group ? { groupBy: { attr: group } } : {}), ...(segment ? { segmentBy: { attr: segment } } : {}),
  })))));
  const ranges: (AnyRange | undefined)[] = [undefined, { unit: "day", n: 30, dir: "last" }, { unit: "month", n: 12, dir: "last" }, { unit: "month", n: 1, dir: "this" }, { unit: "quarter", n: 1, dir: "previous" }, { unit: "week", n: 3, dir: "next" }, { from: "2026-02-10", to: "2026-04-17" }, { from: "2026-05-05" }, { to: "2026-01-20" }];

  it("come to the same counted by the database as one by one, whatever's asked", () => {
    const acts = make(7, 250), now = x.now.toISOString(), days = new Map(acts.map((a) => [a, localDay(a.at, ctx.tz)]));
    const rows = acts.filter((a) => a.at < now).map((a): Row => row(a.id, { [ACT.user]: a.userId, [ACT.kind]: a.kind, [ACT.direction]: a.direction, [ACT.at]: a.at }, a.at));
    for (const c of configs) for (const range of ranges) for (const who of [undefined, "u1"]) {
      const config = { ...c, ...(range ? { range, compare: "unit" in range || !!(range.from && range.to) } : {}) }, asks = activityAsks({ ...config, who }, ctx), answers = asks.map((q) => answer(acts, q, ctx));
      const got = runActivity({ ...config, who }, answers, ctx), hand = runReport({ type: "insight", config }, { rows: who ? rows.filter((r) => r.record.values[ACT.user] === who) : rows, changes: [] }, x);
      const flat = (r: ReportResult) => ({ kind: r.kind, categories: r.categories.map((k) => (r.kind === "number" ? "" : k)), segments: r.segments, values: r.values, previous: r.previous, total: r.total, before: r.previousTotal, live: r.incompleteLast });
      expect([config, flat(got)]).toEqual([config, flat(hand)]);
      // and asking for the records of a value asks for exactly the ones it counted
      got.values.forEach((line, s) => line.forEach((v, i) => {
        if (!v) return;
        const q = activityBehind({ ...config, who }, answers, got.recordIds[s][i], ctx), behind = acts.filter((a) => a.at < now && !(q.from && days.get(a)! < q.from) && !(q.to && days.get(a)! > q.to) && (!q.users || q.users.includes(a.userId ?? "")) && (!q.kinds || q.kinds.includes(a.kind)) && (!q.directions || q.directions.includes(a.direction ?? "")));
        expect([config, s, i, behind.length]).toEqual([config, s, i, v]);
      }));
    }
  });
  it("ask for no more than the report shows", () => {
    const base: ReportConfig = { source: {}, filter: null, metric: { fn: "count" }, chart: "bar" };
    expect(activityAsks({ ...base, groupBy: { attr: ACT.user }, segmentBy: { attr: ACT.kind }, range: { unit: "month", n: 1, dir: "this" }, compare: true }, ctx)).toEqual([{ by: ["user", "kind"], from: "2026-12-01", to: "2026-12-31" }, { by: ["user"], from: "2026-11-01", to: "2026-11-30" }]);
    expect(activityAsks({ ...base, groupBy: { attr: ACT.at }, bucket: "month", range: { unit: "month", n: 12, dir: "last" }, who: "u2" }, ctx)).toEqual([{ by: ["month"], from: "2026-01-01", to: "2026-12-26", users: ["u2"] }]);
    expect(activityAsks({ ...base, chart: "number", groupBy: { attr: ACT.at } }, ctx)).toEqual([{ by: [], from: null, to: null }]);
  });
  it("count a hundred thousand as easily as ten", () => {
    const answers = [[{ day: null, userId: "u1", kind: null, direction: null, n: 101_838 }, { day: null, userId: null, kind: null, direction: null, n: 1 }]];
    const r = runActivity({ source: {}, filter: null, metric: { fn: "count" }, chart: "bar", groupBy: { attr: ACT.user } }, answers, ctx);
    expect([labels(r), r.values, r.total]).toEqual([["Ana", "No teammate"], [[101_838, 1]], 101_839]);
  });
});

it("rebuilds a year of 20,000 deals quickly", () => {
  const many: Row[] = [], cs: Change[] = [], ids = ["lead", "demo", "offer", "won", "lost"];
  for (let i = 0; i < 20_000; i++) { const t = Date.parse("2025-12-01T00:00:00Z") + (i % 380) * 86_400_000; many.push(row(`m${i}`, { stage: ids[i % 5], value: i }, new Date(t).toISOString())); cs.push(moved(`m${i}`, new Date(t + 3 * 86_400_000).toISOString(), "lead", "demo"), moved(`m${i}`, new Date(t + 9 * 86_400_000).toISOString(), "demo", ids[i % 5])); }
  const t = performance.now(), r = run("historical", { segmentBy: { attr: "stage" }, metric: value, bucket: "week", range: { unit: "week", n: 52, dir: "last" } }, { rows: many, changes: cs });
  expect(r.categories).toHaveLength(52);
  expect(performance.now() - t).toBeLessThan(2500);
});
