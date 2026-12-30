import { describe, expect, it } from "vitest";
import type { Change, CrmRecord, Interaction, Row } from "../../../../supabase/functions/_shared/crm/types";
import { change, DAY_MS, formatNumber } from "./format";
import { inRosterOrder, arcs, barPath, foldCategories, foldSegments, idsBehind, labelsThatFit, niceTicks, OTHER, paints, textWidth, type CardResult } from "./chartMath";
import { csvCell, fileName, resultRows, toCsv } from "./exporting";
import { moveOver } from "./useArrange";
import { parseAmount } from "./ReportCard";
import type { CardConfig } from "./config";
import { runCard } from "./run";
import type { EvalCtx } from "../../contracts";
import { activityAsks } from "../../../../supabase/functions/_shared/crm/report";
import { countActivity } from "../../data/demoWave3";

const result = (p: Partial<CardResult>): CardResult => ({ kind: "categories", categories: [], segments: [{ key: "", label: "" }], values: [[]], total: 0, recordIds: [[]], format: { type: "number" }, additive: true, ...p });

describe("numbers in words", () => {
  it("writes money, durations and shares, and says when there's nothing", () => {
    expect(formatNumber(1_250_000, { type: "currency", currency: "GBP" })).toBe("£1,250,000");
    expect(formatNumber(1_250_000, { type: "currency", currency: "GBP" }, "short")).toMatch(/^£1\.3m$/i);
    expect(formatNumber(42.4, { type: "percent" })).toMatch(/^42(\.4)?%$/);
    expect(formatNumber(3 * DAY_MS, { type: "duration" })).toMatch(/3 ?d/);
    expect(formatNumber(null, { type: "number" })).toBe("None");
  });
  it("compares with before without dividing by nothing", () => {
    expect(change(150, 100, { type: "number" })).toMatchObject({ dir: "up" });
    expect(change(50, 100, { type: "number" })).toMatchObject({ dir: "down" });
    expect(change(5, 0, { type: "number" })?.text ?? "").not.toMatch(/Infinity|NaN/);
    expect(change(5, null, { type: "number" })).toBeNull();
  });
  it("reads targets the way people type them", () => {
    expect(parseAmount("20,000")).toBe(20000);
    expect(parseAmount("£20k")).toBe(20000);
    expect(parseAmount("1.5m")).toBe(1_500_000);
    expect([parseAmount("20000"), parseAmount("-5"), parseAmount(".5"), parseAmount("£1,250,000.50"), parseAmount("40%"), parseAmount("7")]).toEqual([20000, -5, 0.5, 1250000.5, 40, 7]);
    for (const slip of ["500,0001m", "1,00", "lots", "£", "1.2.3"]) expect(parseAmount(slip)).toBeNull();
    expect(parseAmount("lots")).toBeNull();
    expect(parseAmount("")).toBeNull();
  });
});

describe("chart geometry", () => {
  it("covers the values with round steps, always including zero", () => {
    for (const [min, max] of [[0, 7], [0, 93_400], [-40, 12], [0, 0.3], [0, 0]] as const) {
      const t = niceTicks(min, max);
      expect(t[0]).toBeLessThanOrEqual(min);
      expect(t[t.length - 1]).toBeGreaterThanOrEqual(max);
      expect(t).toContain(0);
      expect(t.length).toBeLessThan(10);
      expect(t.every(Number.isFinite)).toBe(true);
    }
    expect(niceTicks(0, 3, 4, true).every(Number.isInteger)).toBe(true);
  });
  it("draws nothing broken for zero or tiny bars, and a whole ring for a lone slice", () => {
    expect(barPath(0, 0, 20, 0, "top")).not.toMatch(/NaN/);
    expect(barPath(0, 0, 20, 2, "top")).not.toMatch(/NaN|-\d+ -\d+ 0/);
    const [ring] = arcs([5], 50, 50, 40, 20);
    expect(ring).not.toMatch(/NaN/);
    expect(ring.length).toBeGreaterThan(20);
    expect(arcs([0, 0], 50, 50, 40, 20).join("")).not.toMatch(/NaN/);
  });
  it("drops labels that would collide but keeps the newest", () => {
    const show = labelsThatFit(Array.from({ length: 24 }, (_, i) => `Week of ${i + 1} Dec`), 20);
    expect(show[show.length - 1]).toBe(true);
    expect(show.filter(Boolean).length).toBeLessThan(12);
  });
  it("shows every month when they fit, though one of them is longer", () => {
    const year = ["Jan 2026", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    expect(labelsThatFit(year, 52).every(Boolean)).toBe(true);
    expect(labelsThatFit(year, 24).every(Boolean)).toBe(false);
  });
  it("keeps names apart at the ends of a line chart too, where one is moved in from the edge", () => {
    let nearest = 99;
    for (const name of ["12 Dec", "12 Dec 2026", "Monday 14 December", "Yes"]) for (let n = 2; n <= 24; n++) for (let width = 240; width <= 1000; width += 20) for (const [left, right] of [[20, 12], [44, 12], [30, 40]]) {
      const names = Array.from({ length: n }, () => name), slot = (width - left - right) / (n - 1), w = textWidth(name), show = labelsThatFit(names, slot, 11, left, right);
      expect(show[n - 1]).toBe(true);
      // where charts.tsx puts them
      const at = names.flatMap((_, i) => { const x = left + i * slot; return show[i] ? [x - w / 2 < 0 ? 0 : x + w / 2 > width ? width - w : x - w / 2] : []; });
      for (let i = 1; i < at.length; i++) nearest = Math.min(nearest, at[i] - at[i - 1] - w);
    }
    expect(nearest).toBeGreaterThanOrEqual(9.99);
  });
  it("has one Other, even when the figures came with their own", () => {
    const n = 12, keys = [...Array.from({ length: n - 1 }, (_, i) => `s${i}`), OTHER];
    const { result: f } = foldSegments(result({ segments: keys.map((key) => ({ key, label: key === OTHER ? "Other" : key })), categories: [{ key: "x", label: "X" }], values: keys.map(() => [5]), recordIds: keys.map((k) => [[k]]), total: 60 }));
    expect(f.segments.filter((s) => s.key === OTHER)).toEqual([{ key: OTHER, label: "Other" }]);
    expect(f.values.reduce((a, v) => a + (v[0] ?? 0), 0)).toBe(60);
    const c = foldCategories(result({ categories: keys.map((key) => ({ key, label: key })), values: [keys.map((k) => (k === OTHER ? 99 : 2))], recordIds: [keys.map((k) => [k])], total: 121 }), 6);
    expect(c.categories.filter((x) => x.key === OTHER)).toHaveLength(1);
    expect(c.values[0].reduce<number>((a, v) => a + (v ?? 0), 0)).toBe(121);
  });
  it("gives each series its own colour, and never repeats one", () => {
    const p = paints(["a", "b", "c", "d", "e"].map((key) => ({ key })));
    expect(new Set(p).size).toBe(5);
    // two stages sharing a colour would look like one
    expect(new Set(paints([{ key: "a", color: "blue" }, { key: "b", color: "blue" }])).size).toBe(2);
  });
  it("a teammate is the same colour on every report, unless two too alike would touch", () => {
    const team = ["u0", "u1", "u2", "u3", "u4"], of = (keys: string[]) => {
      const r = inRosterOrder(result({ segments: keys.map((key) => ({ key, label: key })), categories: [{ key: "x", label: "X" }], values: keys.map((_, i) => [i]), recordIds: keys.map((k) => [[k]]) }), team);
      expect(r.recordIds.map((x) => x[0][0])).toEqual(r.segments.map((x) => x.key));   // figures move with their person
      return Object.fromEntries(r.segments.map((x, i) => [x.key, paints(r.segments)[i]]));
    };
    const all = of(["u2", "", "u0", "u1"]);
    expect(Object.keys(all)).toEqual(["u0", "u1", "u2", ""]);
    expect(of(["u2", "u0"])).toEqual({ u0: all.u0, u2: all.u2 });
    // orange beside yellow isn't readable for everyone: those two take the first colours instead
    expect(Object.values(of(["u3", "u1"]))).toEqual([all.u0, all.u1]);
    const plain = result({ segments: [{ key: "b", label: "B" }, { key: "a", label: "A" }], values: [[1], [2]], recordIds: [[[]], [[]]] });
    expect(inRosterOrder(plain, team)).toBe(plain);
  });
  it("gathers the smallest into Other and loses nothing", () => {
    const n = 12, r = result({
      segments: Array.from({ length: n }, (_, i) => ({ key: `s${i}`, label: `S${i}` })), categories: [{ key: "x", label: "X" }],
      values: Array.from({ length: n }, (_, i) => [i + 1]), recordIds: Array.from({ length: n }, (_, i) => [[`r${i}`]]), total: 78,
    });
    const { result: f } = foldSegments(r);
    expect(f.segments.length).toBeLessThanOrEqual(8);
    expect(f.segments.some((s) => s.key === OTHER)).toBe(true);
    expect(f.values.reduce((a, v) => a + (v[0] ?? 0), 0)).toBe(78);
    expect(idsBehind(f, 0, null)).toHaveLength(12);
    const c = foldCategories(result({ categories: Array.from({ length: 10 }, (_, i) => ({ key: `c${i}`, label: `C${i}` })), values: [Array.from({ length: 10 }, () => 2)], recordIds: [Array.from({ length: 10 }, (_, i) => [`r${i}`])], total: 20 }), 6);
    expect(c.values[0].reduce<number>((a, v) => a + (v ?? 0), 0)).toBe(20);
  });
});

describe("exports", () => {
  it("can't start a formula in a spreadsheet, and keeps real numbers as numbers", () => {
    expect(csvCell("=HYPERLINK(\"http://x\")")).toMatch(/^"?'=/);
    expect(csvCell("+44 20")).toMatch(/^"?'\+/);
    expect(csvCell("@cmd")).toMatch(/^"?'@/);
    expect(csvCell(-12.5)).toBe("-12.5");
    expect(csvCell('Say "hi", then go')).toBe('"Say ""hi"", then go"');
    expect(csvCell(null)).toBe("");
    expect(toCsv([["a", 1], ["b\nc", 2]])).toBe('a,1\r\n"b\nc",2\r\n');
  });
  it("lays out a segmented report with a column each", () => {
    const rows = resultRows(result({ categories: [{ key: "1", label: "Lead" }, { key: "2", label: "Won" }], segments: [{ key: "a", label: "Ann" }, { key: "b", label: "Bo" }], values: [[1, 2], [3, null]], recordIds: [[[], []], [[], []]], total: 6 }), "Deals");
    expect(rows[0]).toEqual(expect.arrayContaining(["Ann", "Bo"]));
    expect(rows[1]).toEqual(expect.arrayContaining(["Lead", 1, 3]));
  });
  it("names files safely", () => { expect(fileName("Won / lost: 2026?", "csv")).toBe("Won lost 2026.csv"); });
});

describe("arranging", () => {
  it("moves one along and keeps the rest in order", () => {
    expect(moveOver(["a", "b", "c", "d"], "a", "c")).toEqual(["b", "c", "a", "d"]);
    expect(moveOver(["a", "b", "c", "d"], "d", "b")).toEqual(["a", "d", "b", "c"]);
    expect(moveOver(["a", "b"], "a", "gone")).toEqual(["a", "b"]);
  });
});

/* ---------------- the sums, through the shared engine ---------------- */
const NOW = new Date("2026-06-20T12:00:00Z");
const attr = (id: string, type: string, config = {}) => ({ id, workspaceId: "w", objectId: "deals", listId: null, slug: id, title: id, description: "", type, config, multi: false, required: false, unique: false, system: false, archived: false, defaultValue: null, position: 0 });
const STAGES = [{ id: "lead", title: "Lead", color: "blue" }, { id: "talk", title: "Talking", color: "amber" }, { id: "won", title: "Won", color: "green", outcome: "won" }, { id: "lost", title: "Lost", color: "red", outcome: "lost" }];
const attrs = new Map([attr("stage", "status", { options: STAGES }), attr("value", "currency", { currency: "GBP" })].map((a) => [a.id, a])) as unknown as EvalCtx["attrs"];
const ctx: EvalCtx = { attrs, objects: new Map(), record: () => undefined, me: "u1", now: NOW, tz: "Europe/London", currency: "GBP", memberName: (id: string) => ({ u1: "Ann", u2: "Bo" } as Record<string, string>)[id] } as unknown as EvalCtx;
const deal = (id: string, stage: string, value: number | null, created = "2026-05-01T09:00:00Z"): Row => ({ entry: null, record: { id, workspaceId: "w", objectId: "deals", name: id, values: { stage, value }, comms: null, logoUrl: null, createdAt: created, createdBy: "u1", createdSource: "app", updatedAt: created } as unknown as CrmRecord });
const moved = (n: number, recordId: string, from: string | null, to: string, at: string): Change => ({ id: n, workspaceId: "w", objectId: "deals", recordId, entryId: null, listId: null, attributeId: "stage", old: from, new: to, at, actor: "u1", source: "app" }) as unknown as Change;
const rows = [deal("a", "won", 1000), deal("b", "lost", 500), deal("c", "won", 3000), deal("d", "lead", 200), deal("e", "talk", 400)];
const changes = [
  moved(1, "a", null, "lead", "2026-05-01T09:00:00Z"), moved(2, "a", "lead", "won", "2026-05-11T09:00:00Z"),
  moved(3, "c", null, "lead", "2026-05-01T09:00:00Z"), moved(4, "c", "lead", "won", "2026-06-10T09:00:00Z"),
];
const base: CardConfig = { source: { objectId: "deals" }, filter: null, metric: { fn: "count" }, chart: "bar" };
const only = (ids: string[]) => ({ join: "and" as const, items: [{ col: { attr: "stage" }, op: "any_of" as const, value: ids }] });
const run = (more: Partial<CardConfig>, interactions: Interaction[] = [], type: "insight" | "stage_changed" = "insight") => {
  const config = { ...base, ...more }, activity = config.activity ? activityAsks(config, ctx).map((q) => countActivity(interactions, { ...q, zone: ctx.tz }, NOW)) : undefined;
  return runCard({ type, config }, { rows, changes, activity }, ctx);
};

describe("what the report counts", () => {
  it("win rate is won out of everything finished, with the won deals behind it", () => {
    const r = run({ filter: only(["won", "lost"]), share: only(["won"]), chart: "number" });
    expect(r.format.type).toBe("percent");
    expect(r.values[0][0]).toBeCloseTo(66.667, 2);
    expect(idsBehind(r, 0, null).sort()).toEqual(["a", "c"]);
  });
  it("a win rate by stage lines up group by group", () => {
    const r = run({ share: only(["won"]), groupBy: { attr: "stage" } });
    const at = r.categories.findIndex((c) => c.key === "won"), lost = r.categories.findIndex((c) => c.key === "lost");
    expect(r.values[0][at]).toBe(100);
    expect(r.values[0][lost]).toBe(0);
  });
  it("the forecast counts each stage at its chance to win", () => {
    const r = run({ filter: only(["lead", "talk"]), metric: { fn: "sum", col: { attr: "value" } }, weights: { status: "stage", pct: { lead: 10, talk: 50 } }, groupBy: { attr: "stage" } });
    expect(r.total).toBeCloseTo(220, 5);
    expect(r.format).toMatchObject({ type: "currency", currency: "GBP" });
  });
  it("the sales cycle is from being added to being won, averaged", () => {
    const r = run({ metric: { fn: "avg" }, reach: { status: "stage", options: ["won"] }, chart: "number" });
    expect(r.format.type).toBe("duration");
    expect(r.values[0][0]! / DAY_MS).toBeCloseTo(25, 1);      // 10 and 40 days
  });
  it("a period on the sales cycle means won in it, not added in it", () => {
    const r = run({ metric: { fn: "avg" }, reach: { status: "stage", options: ["won"] }, chart: "number", range: { from: "2026-06-01", to: "2026-06-30" } });
    expect(r.values[0][0]! / DAY_MS).toBeCloseTo(40, 1);
  });
  it("a won deal knocked into another stage and put straight back was won when it was first won", () => {
    const slip = [moved(5, "a", "won", "talk", "2026-06-19T09:00:00Z"), moved(6, "a", "talk", "won", "2026-06-19T09:00:02Z")];
    const cycle = (more: Change[]) => runCard({ type: "insight", config: { ...base, metric: { fn: "avg" }, reach: { status: "stage", options: ["won"] }, chart: "number" } }, { rows, changes: [...more, ...changes] }, ctx).values[0][0]! / DAY_MS;
    expect(cycle(slip)).toBeCloseTo(25, 1);                    // 10 and 40 days, as without it
    expect(cycle([slip[0], { ...slip[1], at: "2026-06-19T10:00:00Z" }])).toBeCloseTo(44.5, 1);      // out of Won for an hour: won again then
  });
  it("activity counts each email and call once, and opens the people they were with", () => {
    const it = (id: string, kind: string, userId: string, recordIds: string[]) => ({ id, workspaceId: "w", kind, at: "2026-06-15T10:00:00Z", userId, recordIds, title: null, direction: "out" }) as unknown as Interaction;
    const r = run({ activity: true, groupBy: { attr: "act:user" }, segmentBy: { attr: "act:kind" }, range: { unit: "day", n: 30, dir: "last" } }, [it("1", "email", "u1", ["p", "q"]), it("2", "email", "u1", ["p"]), it("3", "call", "u2", ["q"])]);
    expect(r.total).toBe(3);
    const ann = r.categories.findIndex((c) => c.key === "u1");
    expect(r.categories[ann].label).toBe("Ann");
    // what to ask for the records of: Ann's side of it, then her emails, then everything
    const mine = { from: "2026-05-21", to: "2026-06-20", users: ["u1"] };
    expect(r.behind!(idsBehind(r, ann, null))).toEqual({ ...mine, kinds: ["email"] });
    expect(r.behind!(idsBehind(r, ann, r.segments.findIndex((s) => s.key === "email")))).toEqual({ ...mine, kinds: ["email"] });
    expect(r.behind!(r.recordIds.flat(2))).toEqual({ ...mine, users: ["u1", "u2"], kinds: ["email", "call"] });
  });
  it("leaves out stages the filter rules out, and keeps the empty ones it doesn't", () => {
    const open = { ...base, filter: only(["lead", "talk"]), groupBy: { attr: "stage" } };
    const r = runCard({ type: "insight", config: open }, { rows: [rows[3], rows[0]], changes: [] }, ctx);
    expect(r.categories.map((c) => c.key)).toEqual(["lead", "talk"]);
    expect(r.values).toEqual([[1, 0]]);
  });
  it("a percentage attribute reads in points, not fractions", () => {
    const pct = new Map<string, unknown>([...attrs, ["win", { ...attr("win", "number", { percent: true }) }]]) as unknown as EvalCtx["attrs"];
    const r = runCard({ type: "insight", config: { ...base, metric: { fn: "avg", col: { attr: "win" } }, chart: "number" } }, { rows: [0.2, 0.5].map((v, i) => { const d = deal(`p${i}`, "lead", 1); return { ...d, record: { ...d.record, values: { win: v } } }; }), changes: [] }, { ...ctx, attrs: pct });
    expect(formatNumber(r.values[0][0], r.format)).toBe("35%");
  });
  it("won per month counts a win in the month it was won", () => {
    const r = run({ metric: { fn: "sum", col: { attr: "value" } }, status: "stage", stages: ["won"], bucket: "month", range: { from: "2026-05-01", to: "2026-06-30" } }, [], "stage_changed");
    const by = r.categories.map((c, i) => [c.label, r.values.reduce((n, s) => n + (s[i] ?? 0), 0)]);
    expect(by).toEqual([["May 2026", 1000], ["Jun 2026", 3000]]);
  });
});
