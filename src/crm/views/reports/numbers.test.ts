/* The figures on real-looking data, against counts made here the long way: plain loops over the records and their
   history, sharing nothing with the report engine. */
import { beforeAll, describe, expect, it, vi } from "vitest";
// (late enough in a year for the year and its quarter to have something in them)
vi.hoisted(() => { vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-15T10:00:00Z") }); });
import type { Change, CrmEntry, CrmRecord, FilterGroup, Id, Row } from "../../../../supabase/functions/_shared/crm/types";
import type { EvalCtx } from "../../../../supabase/functions/_shared/crm/evalTypes";
import { activityAsks } from "../../../../supabase/functions/_shared/crm/report";
import { createDemoBackend } from "../../data/demoBackend";
import { countActivity } from "../../data/demoWave3";
import { idsBehind, type CardResult } from "./chartMath";
import { ACT, forPerson, type CardConfig, type Draft } from "./config";
import { runCard } from "./run";

const TZ = "Europe/London", DAY = 86_400_000;
let ctx: EvalCtx, now: Date;
const objects: Record<string, Id> = {}, rows: Record<string, Row[]> = {}, byId = new Map<Id, CrmRecord>();
let changes: Change[] = [], members: Map<Id, string>, listId = "", entries: CrmEntry[] = [];
const a = (object: string, slug: string) => [...ctx.attrs.values()].find((x) => x.objectId === objects[object] && x.slug === slug)!.id;
const val = <T,>(r: CrmRecord | undefined, id: Id) => r?.values[id] as T | undefined;

beforeAll(async () => {
  const b = createDemoBackend({ quiet: true }), boot = b.bootSync("ws-foundrise");
  now = new Date(); members = new Map(boot.members.map((m) => [m.id, m.name]));
  for (const o of boot.objects) {
    objects[o.slug] = o.id;
    rows[o.slug] = (await b.records(o.id)).map((record) => ({ record, entry: null }));
    for (const { record } of rows[o.slug]) byId.set(record.id, record);
  }
  for (let before: number | undefined; ;) { const page = await b.changes({ limit: 1000, ...(before ? { before } : {}) }); changes = [...changes, ...page]; if (page.length < 1000) break; before = Math.min(...page.map((c) => c.id)); }
  const list = boot.lists.find((l) => boot.attributes.some((x) => x.listId === l.id && x.type === "status"))!;
  listId = list.id; entries = await b.entries(list.id);
  ctx = { attrs: new Map(boot.attributes.map((x) => [x.id, x])), objects: new Map(boot.objects.map((o) => [o.id, o])), record: (id) => byId.get(id), me: boot.me.id, now, tz: TZ, currency: "GBP", memberName: (id) => members.get(id) };
});
const run = (type: Draft["type"], object: string, c: Partial<CardConfig>, data = rows[object]): CardResult =>
  runCard({ type, config: { source: { objectId: objects[object] }, filter: null, metric: { fn: "count" }, chart: "bar", ...c } }, { rows: data, changes }, ctx);
const table = (r: CardResult, s = 0) => Object.fromEntries(r.categories.map((c, i) => [c.key, r.values[s]?.[i] ?? 0]));
const some = (m: Record<string, number>) => Object.fromEntries(Object.entries(m).filter(([, v]) => v));
const tally = <T,>(list: T[], keys: (x: T) => string[], add: (x: T) => number = () => 1) => { const m: Record<string, number> = {}; for (const x of list) for (const k of keys(x)) m[k] = (m[k] ?? 0) + add(x); return m; };
const local = (t: string | number | Date) => { const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(t)).map((x) => [x.type, x.value])); return `${p.year}-${p.month}-${p.day}`; };
const deals = () => rows.deals.map((r) => r.record);
const where = (attr: Id, value: string[], via?: Id[]): FilterGroup => ({ join: "and", items: [{ col: { attr, ...(via ? { via } : {}) }, op: "any_of", value }] });
/** a deal's stages, oldest first: [option, from, to] */
const stays = (r: CrmRecord, stage = a("deals", "stage")) => {
  const cs = changes.filter((c) => c.recordId === r.id && c.attributeId === stage && !c.entryId).sort((x, y) => Date.parse(x.at) - Date.parse(y.at) || x.id - y.id);
  const out: [string, number, number][] = [];
  let at = cs.length ? cs[0].old as string | null : val<string>(r, stage) ?? null, from = Date.parse(r.createdAt);
  for (const c of cs) { const t = Date.parse(c.at); if (at && t > from) out.push([at, from, t]); at = c.new as string | null; from = Math.max(from, t); }
  if (at) out.push([at, from, now.getTime()]);
  return out;
};

describe("sample data, counted by hand", () => {
  it("has enough in it to mean something", () => { expect(deals().length).toBeGreaterThan(30); expect(changes.length).toBeGreaterThan(50); expect(entries.length).toBeGreaterThan(5); });
  it("1. deals by stage, and each bar's own records", () => {
    const s = a("deals", "stage"), r = run("insight", "deals", { groupBy: { attr: s } });
    expect(some(table(r))).toEqual(tally(deals(), (d) => [val<string>(d, s) ?? ""]));
    expect(r.total).toBe(deals().length);
    r.categories.forEach((c, i) => expect(idsBehind(r, i, null).sort()).toEqual(deals().filter((d) => (val<string>(d, s) ?? "") === c.key).map((d) => d.id).sort()));
  });
  it("2 and 3. value by owner, whole and split by stage", () => {
    const s = a("deals", "stage"), v = a("deals", "value"), o = a("deals", "owner"), metric = { fn: "sum" as const, col: { attr: v } };
    const worth = (d: CrmRecord) => val<number>(d, v) ?? 0;
    expect(some(table(run("insight", "deals", { groupBy: { attr: o }, metric })))).toEqual(tally(deals(), (d) => [val<string>(d, o) ?? ""], worth));
    const r = run("insight", "deals", { groupBy: { attr: o }, segmentBy: { attr: s }, metric });
    r.segments.forEach((g, i) => expect(some(table(r, i))).toEqual(some(tally(deals().filter((d) => (val<string>(d, s) ?? "") === g.key), (d) => [val<string>(d, o) ?? ""], worth))));
    expect(r.total).toBe(deals().reduce((n, d) => n + worth(d), 0));
  });
  it("4 and 5. the average, lowest and highest leave out deals with no value", () => {
    const v = a("deals", "value"), known = deals().map((d) => val<number>(d, v)).filter((x): x is number => x != null);
    const one = (fn: "avg" | "min" | "max") => run("insight", "deals", { metric: { fn, col: { attr: v } }, chart: "number" }).total;
    expect(one("avg")).toBeCloseTo(known.reduce((n, x) => n + x, 0) / known.length, 6);
    expect([one("min"), one("max")]).toEqual([Math.min(...known), Math.max(...known)]);
  });
  it("6. a company in two categories counts in both, and once in the total", () => {
    const c = a("companies", "categories"), list = rows.companies.map((r) => r.record), r = run("insight", "companies", { groupBy: { attr: c } });
    expect(some(table(r))).toEqual(tally(list, (x) => val<string[]>(x, c) ?? [""]));
    expect(r.total).toBe(list.length);
  });
  it("7. people by their company's category, through the relationship", () => {
    const c = a("companies", "categories"), via = a("people", "company"), list = rows.people.map((r) => r.record);
    const of = (p: CrmRecord) => { const got = [...new Set((val<string[]>(p, via) ?? []).flatMap((id) => val<string[]>(byId.get(id), c) ?? []))]; return got.length ? got : [""]; };
    expect(some(table(run("insight", "people", { groupBy: { attr: c, via: [via] } })))).toEqual(tally(list, of));
  });
  it("8. deals filtered by what their company does", () => {
    const c = a("companies", "categories"), via = a("deals", "associated_company"), ids = deals().filter((d) => (val<string[]>(d, via) ?? []).some((id) => (val<string[]>(byId.get(id), c) ?? []).includes("software"))).map((d) => d.id);
    const r = run("insight", "deals", { filter: where(c, ["software"], [via]), chart: "number" });
    expect(ids.length).toBeGreaterThan(0);
    expect([r.total, [...r.recordIds[0][0]].sort()]).toEqual([ids.length, ids.sort()]);
  });
  it("9. expected close by month, each deal in its own month", () => {
    const d = a("deals", "close_date"), r = run("insight", "deals", { groupBy: { attr: d }, bucket: "month" });
    expect(some(table(r))).toEqual(tally(deals().filter((x) => val(x, d)), (x) => [`${val<string>(x, d)!.slice(0, 7)}-01`]));
  });
  it("10. people added, week by week, in the person's own time", () => {
    const from = local(now.getTime() - 84 * DAY), r = run("insight", "people", { groupBy: { attr: "$created_at" }, bucket: "week", range: { from, to: local(now) } });
    const monday = (day: string) => { const x = new Date(`${day}T12:00:00Z`); x.setUTCDate(x.getUTCDate() - ((x.getUTCDay() + 6) % 7)); return x.toISOString().slice(0, 10); };
    expect(some(table(r))).toEqual(tally(rows.people.map((x) => local(x.record.createdAt)).filter((x) => x >= from && x <= local(now)), (x) => [monday(x)]));
  });
  it("11. the pipeline as it stood at the end of each month", () => {
    const s = a("deals", "stage"), v = a("deals", "value"), r = run("historical", "deals", { filter: where(s, ["lead", "in-progress"]), metric: { fn: "sum", col: { attr: v } }, bucket: "month", range: { unit: "month", n: 6, dir: "last" } });
    const then = (d: CrmRecord, attr: Id, t: number) => { let x = val<unknown>(d, attr); for (const c of changes.filter((c) => c.recordId === d.id && c.attributeId === attr && !c.entryId && Date.parse(c.at) >= t).sort((p, q) => Date.parse(q.at) - Date.parse(p.at) || q.id - p.id)) x = c.old; return x; };
    expect(r.categories).toHaveLength(6);
    r.categories.forEach((c, i) => {
      const next = new Date(`${c.key}T00:00:00Z`); next.setUTCMonth(next.getUTCMonth() + 1);
      // local midnight on the first: an hour earlier in UTC while the clocks are forward
      const end = Math.min(now.getTime() + 1, next.getTime() - (local(next.getTime() - 1800_000) === next.toISOString().slice(0, 10) ? 3600_000 : 0));
      const sum = deals().filter((d) => Date.parse(d.createdAt) < end && ["lead", "in-progress"].includes(then(d, s, end) as string)).reduce((n, d) => n + ((then(d, v, end) as number) ?? 0), 0);
      expect([c.key, r.values[0][i]]).toEqual([c.key, sum]);
    });
  });
  it("12. how many got as far as each stage", () => {
    const order = ["lead", "in-progress", "won"], r = run("funnel", "deals", { status: a("deals", "stage"), stages: order, chart: "funnel" });
    const furthest = deals().map((d) => Math.max(-1, ...stays(d).map(([x]) => order.indexOf(x))));
    expect(r.values[0]).toEqual(order.map((_, i) => furthest.filter((f) => f >= i).length));
    expect(r.conversion![2].ofPrevious).toBeCloseTo(r.values[0][2]! / r.values[0][1]!, 9);
  });
  it("13. the average time in each stage, this one's so far included", () => {
    const r = run("time_in_stage", "deals", { status: a("deals", "stage"), stages: ["lead", "in-progress"] });
    ["lead", "in-progress"].forEach((x, i) => {
      const each = deals().map((d) => stays(d).filter(([o]) => o === x).reduce((n, [, f, t]) => n + t - f, 0)).filter((n) => n > 0);
      expect(r.values[0][i]! / DAY).toBeCloseTo(each.reduce((n, t) => n + t, 0) / each.length / DAY, 3);
    });
  });
  it("14. won per month, by the month it was won in", () => {
    const v = a("deals", "value"), y = String(now.getFullYear()), r = run("stage_changed", "deals", { status: a("deals", "stage"), stages: ["won"], metric: { fn: "sum", col: { attr: v } }, bucket: "month", range: { from: `${y}-01-01`, to: `${y}-12-31` } });
    const wins = deals().flatMap((d) => { const m = new Set(stays(d).filter(([o]) => o === "won").map(([, f]) => local(f)).filter((x) => x.startsWith(y)).map((x) => `${x.slice(0, 7)}-01`)); return [...m].map((k) => ({ d, k })); });
    expect(wins.length).toBeGreaterThan(3);
    expect(some(table(r))).toEqual(tally(wins, (w) => [w.k], (w) => val<number>(w.d, v) ?? 0));
  });
  it("15. win rate by owner", () => {
    const s = a("deals", "stage"), o = a("deals", "owner"), done = deals().filter((d) => ["won", "lost"].includes(val<string>(d, s)!));
    const r = run("insight", "deals", { filter: where(s, ["won", "lost"]), share: where(s, ["won"]), groupBy: { attr: o } });
    for (const [id, n] of Object.entries(tally(done, (d) => [val<string>(d, o) ?? ""]))) expect(table(r)[id]).toBeCloseTo(((tally(done.filter((d) => val(d, s) === "won"), (d) => [val<string>(d, o) ?? ""])[id] ?? 0) / n) * 100, 9);
  });
  it("16. a list's own stages, entry by entry", () => {
    const st = [...ctx.attrs.values()].find((x) => x.listId === listId && x.type === "status")!, data = entries.map((entry) => ({ entry, record: byId.get(entry.recordId)! }));
    const r = runCard({ type: "insight", config: { source: { listId }, filter: null, metric: { fn: "count" }, groupBy: { attr: st.id }, chart: "bar" } }, { rows: data, changes }, ctx);
    expect(some(table(r))).toEqual(tally(entries, (e) => [(e.values[st.id] as string) ?? ""]));
  });
  it("17. this month against the whole of last month", () => {
    const m = local(now).slice(0, 7), p = new Date(`${m}-15T12:00:00Z`); p.setUTCMonth(p.getUTCMonth() - 1);
    const r = run("insight", "companies", { range: { unit: "month", n: 1, dir: "this" }, compare: true, chart: "number" }), at = (x: string) => rows.companies.filter((c) => local(c.record.createdAt).startsWith(x)).length;
    expect([r.total, r.previousTotal]).toEqual([at(m), at(p.toISOString().slice(0, 7))]);
  });
  it("18. companies by country and by size band, with none left out", () => {
    const size = a("companies", "employee_range"), place = a("companies", "primary_location"), list = rows.companies.map((r) => r.record);
    expect(some(table(run("insight", "companies", { groupBy: { attr: size } })))).toEqual(tally(list, (x) => [val<string>(x, size) ?? ""]));
    expect(run("insight", "companies", { groupBy: { attr: place }, chart: "map" }).total).toBe(list.length);
  });
  it("19. won this year by owner, and by owner each month", () => {
    const s = a("deals", "stage"), o = a("deals", "owner"), year = local(now).slice(0, 4);
    const wins = deals().flatMap((d) => stays(d).filter(([k, from], i) => k === "won" && i > 0 && local(from).startsWith(year)).map(([, from]) => ({ d, from })));
    const range = { unit: "year", n: 1, dir: "this" } as const, base = { status: s, stages: ["won"], range };
    expect(some(table(run("stage_changed", "deals", { ...base, groupBy: { attr: o } })))).toEqual(tally(wins, ({ d }) => [val<string>(d, o) ?? ""]));
    const r = run("stage_changed", "deals", { ...base, bucket: "month", segmentBy: { attr: o }, chart: "stacked" });
    r.segments.forEach((g, i) => expect(some(table(r, i))).toEqual(tally(wins.filter(({ d }) => (val<string>(d, o) ?? "") === g.key), ({ from }) => [r.categories.find((c) => local(from).startsWith(c.key.slice(0, 7)))!.key])));
  });
  it("20. a funnel split by owner adds back up to the whole funnel", () => {
    const base = { status: a("deals", "stage"), chart: "funnel" as const }, whole = run("funnel", "deals", base), r = run("funnel", "deals", { ...base, segmentBy: { attr: a("deals", "owner") } });
    expect(r.segments.length).toBeGreaterThan(1);
    expect(r.categories.map((_, c) => r.values.reduce((n, row) => n + (row[c] ?? 0), 0))).toEqual(whole.values[0]);
    expect(r.conversion).toEqual(whole.conversion);
  });
  it("21. a company in two categories is in both parts and once in the total", () => {
    // the sample has one each, so every fourth gets a second
    const tags = a("companies", "categories"), opts = ctx.attrs.get(tags)!.config.options!.map((x) => x.id);
    const data = rows.companies.map((r, i) => (i % 4 ? r : { ...r, record: { ...r.record, values: { ...r.record.values, [tags]: opts.slice(0, 2) } } })), list = data.map((r) => r.record);
    const o = a("companies", "employee_range"), r = run("insight", "companies", { groupBy: { attr: o }, segmentBy: { attr: tags }, chart: "stacked" }, data);
    expect(r.overlap).toBe("parts");
    expect(Object.fromEntries(r.categories.map((c, i) => [c.key, r.totals![i]]).filter(([, n]) => n))).toEqual(tally(list, (x) => [val<string>(x, o) ?? ""]));
    expect(r.total).toBe(list.length);
    expect(run("insight", "companies", { groupBy: { attr: tags } }, data).overlap).toBe("groups");
  });
  it("22. a stage nobody uses still has its bar, and one since deleted keeps its deals", () => {
    const s = a("deals", "stage"), attr = ctx.attrs.get(s)!, was = ctx;
    const gone = { ...attr, config: { ...attr.config, options: [...attr.config.options!.filter((o) => o.id !== "lost"), { id: "paused", title: "Paused", color: "grey" as const }] } };
    ctx = { ...was, attrs: new Map(was.attrs).set(s, gone) };
    try {
      const r = run("insight", "deals", { groupBy: { attr: s } });
      expect(r.categories.some((c) => c.key === "paused")).toBe(true);
      expect(table(r).paused).toBe(0);
      expect(r.values[0].reduce<number>((n, v) => n + (v ?? 0), 0)).toBe(deals().length);
    } finally { ctx = was; }
  });
});

describe("narrowed to one person", () => {
  it("counts and adds up only theirs, on top of the report's own filter, and everyone's parts make the whole", () => {
    const owner = a("deals", "owner"), stage = a("deals", "stage"), value = a("deals", "value");
    const base: CardConfig = { source: { objectId: objects.deals }, filter: null, metric: { fn: "sum", col: { attr: value } }, chart: "number" };
    const totals = [...members.keys()].map((id) => run("insight", "deals", forPerson("insight", base, { id, name: "" }, { attr: owner })).total ?? 0);
    [...members.keys()].forEach((id, i) => expect(totals[i]).toBe(deals().filter((r) => val<string>(r, owner) === id).reduce((n, r) => n + (val<number>(r, value) ?? 0), 0)));
    const unowned = deals().filter((r) => !val(r, owner)).reduce((n, r) => n + (val<number>(r, value) ?? 0), 0);
    expect(totals.reduce((n, x) => n + x, 0) + unowned).toBe(run("insight", "deals", base).total);
    const some = val<string>(deals()[0], stage)!, me = val<string>(deals()[0], owner)!;
    const both = run("insight", "deals", forPerson("insight", { ...base, metric: { fn: "count" }, filter: where(stage, [some]) }, { id: me, name: "" }, { attr: owner }));
    expect(both.total).toBe(deals().filter((r) => val(r, stage) === some && val(r, owner) === me).length);
  });
  it("takes only their emails and meetings, and leaves a report with nobody on it alone", () => {
    const [x, y] = [...members.keys()], at = now.toISOString();
    const act = (id: string, userId: string) => ({ id, workspaceId: "w", kind: "email", userId, at, title: "", recordIds: [], direction: "out" }) as never;
    const c: CardConfig = { source: { objectId: objects.deals }, filter: null, metric: { fn: "count" }, chart: "number", activity: true };
    const count = (k: CardConfig) => runCard({ type: "insight", config: k }, { rows: [], changes: [], activity: activityAsks(k, ctx).map((q) => countActivity([act("1", x), act("2", y), act("3", x)], { ...q, zone: TZ }, new Date(now.getTime() + 1))) }, ctx).total;
    expect([count(c), count(forPerson("insight", c, { id: x, name: "" }, { attr: ACT.user })), count(forPerson("insight", c, { id: y, name: "" }, { attr: ACT.user }))]).toEqual([3, 2, 1]);
    expect(forPerson("insight", c, { id: x, name: "" }, null)).toBe(c);
  });
});
