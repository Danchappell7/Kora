// ============================================================
// KANBO CRM server — reports for Ask: the same figures the Reports page
// shows, in words Claude can read.
//
// runReport does the counting. What a card adds to it (a share of what
// matches, a forecast weighted by stage, the time to reach a stage, and
// activity from email and calendar) is prepared here as it is for the page
// (src/crm/views/reports/run.ts); src/crm/views/ask/figures.test.tsx holds
// the two to the same numbers. Rows and history are read on the asker's own
// connection, so a figure only ever counts what they can open.
// ============================================================
import type { EvalCtx, ReportResult } from "./evalTypes.ts";
import { columnInfo, describeFilter, describeRange, matches, resolve } from "./filter.ts";
import { ACT, ACTIVITY_ATTRS, activityAsks, CLICK_LIMIT, historyNeeded, metricLabel, movesOf, onlyTheirs, overPeriod, runActivity, runReport } from "./report.ts";
import { CHANGES_MAX, fromRows, run, type LiveCtx } from "./serverDb.ts";
import { formatDuration, isRelative, previousRange, rangeDays, type AnyRange } from "./time.ts";
import type { ActivityCount, Attribute, AttrOption, Change, ColumnRef, FilterGroup, Id, Metric, Report, ReportConfig, ReportType, Row, Value } from "./types.ts";
import { formatMoney, formatNumber } from "./values.ts";

/** A report's settings as they're saved: the engine's own, and what its card adds (src/crm/views/reports/config.ts). */
export interface Card extends ReportConfig {
  activity?: boolean; share?: FilterGroup | null;
  weights?: { status: Id; pct: Record<string, number> } | null;
  reach?: { status: Id; options: string[] } | null;
  /** never saved: only this person's emails, meetings and calls */
  who?: Id;
}
/** activity: the database's answers to activityAsks */
export interface CardData { rows: Row[]; changes: Change[]; activity?: ActivityCount[][] }

// ---------- what a card adds ----------
const made = (id: Id, title: string, type: Attribute["type"], config: Attribute["config"] = {}): Attribute => ({
  id, workspaceId: "", objectId: "made", listId: null, slug: id.replace(/\W/g, "_"), title, description: "", type, config, multi: false, required: false, unique: false, system: true, archived: false, defaultValue: null, position: 0,
});
/** Columns nobody has: each row is given its own value, so grouping, splitting and periods work as they do for any other. */
const REACHED = "kcg:reached", CYCLE = "kcg:cycle", WEIGHTED = "kcg:weighted", ALL = "kcg:all";

const withAttrs = (ctx: EvalCtx, more: Attribute[]): EvalCtx => Object.assign(Object.create(ctx) as EvalCtx, { attrs: new Map([...ctx.attrs, ...more.map((a) => [a.id, a] as const)]) });
const plus = (row: Row, values: Record<Id, Value>): Row => ({ ...row, record: { ...row.record, values: { ...row.record.values, ...values } } });
const both = (a: FilterGroup | null | undefined, b: FilterGroup | null | undefined): FilterGroup | null => (a && b ? { join: "and", items: [a, b] } : a ?? b ?? null);
const COUNT: Metric = { fn: "count" };

/** a ÷ b, bar by bar, as a fraction */
function ratio(part: ReportResult, whole: ReportResult): ReportResult {
  const share = (a: number | null | undefined, b: number | null | undefined) => (b ? (a ?? 0) / b : null);
  const c = new Map(part.categories.map((x, i) => [x.key, i])), s = new Map(part.segments.map((x, i) => [x.key, i]));
  const cAt = (i: number) => c.get(whole.categories[i].key) ?? -1, sAt = (i: number) => s.get(whole.segments[i].key) ?? -1;
  const { overdue: _, ...rest } = whole;
  return {
    ...rest, format: { type: "number", percent: true }, values: whole.values.map((row, i) => row.map((b, j) => share(part.values[sAt(i)]?.[cAt(j)], b))), total: share(part.total, whole.total),
    previous: whole.previous?.map((b, j) => share(part.previous?.[cAt(j)], b)) ?? null, ...(whole.previousTotal === undefined ? {} : { previousTotal: share(part.previousTotal, whole.previousTotal) }),
  };
}

/** As its dashboard is showing it: over the dashboard's own period, and one person's side of it. `attrs`: its source's, a list's own first.
 *  By the page's rules (report.ts overPeriod and onlyTheirs), and whose a record is as the page has it (config.ts ownerColumn). */
export function narrowed(type: ReportType, c: Card, { range, who }: { range?: AnyRange | null; who?: Id | null }, attrs: Attribute[]): Card {
  const out = overPeriod(type, c, range);
  if (!who) return out;
  const people = attrs.filter((a) => a.type === "user" && !a.archived), owner = c.activity ? ACT.user : (people.find((a) => /(^|_)owner$/.test(a.slug) || /\bowner$/i.test(a.title)) ?? people[0])?.id;
  return onlyTheirs(type, out, who, owner ? { attr: owner } : null);
}
/** A saved report's figures, as its card has them. */
export function cardResult(type: ReportType, card: Card, data: CardData, base: EvalCtx): ReportResult {
  let c = card, rows = data.rows, ctx = base;
  const work = (more: Partial<Card> = {}) => runReport({ type, config: { ...c, ...more } }, { rows, changes: data.changes }, ctx);
  if (type !== "insight") return work();
  if (c.activity) return runActivity(c, data.activity ?? [], ctx);
  if (c.share) return ratio(work({ metric: COUNT, filter: both(c.filter, c.share) }), work({ metric: COUNT }));
  if (c.reach) {
    const { status, options } = c.reach, attr = ctx.attrs.get(status), inList = !!attr?.listId, to = new Set(options);
    // when each last arrived in one of these stages from outside them
    const arrived = new Map<Id, string>();
    for (const m of movesOf(data.changes, status)) {
      if (typeof m.new !== "string" || !to.has(m.new) || (typeof m.old === "string" && to.has(m.old))) continue;
      const id = inList ? m.entryId ?? m.recordId : m.recordId, had = arrived.get(id);
      if (!had || m.at > had) arrived.set(id, m.at);
    }
    ctx = withAttrs(ctx, [made(REACHED, "When it got there", "timestamp"), made(CYCLE, "Time to get there", "number")]);
    const by = c.groupBy?.attr, byDate = !!by && (by.startsWith("$") || ["date", "timestamp", "interaction"].includes(ctx.attrs.get(by)?.type ?? "")), { filter } = c, seen = ctx;
    rows = rows.flatMap((row) => {
      if (filter && !matches(row, filter, seen)) return [];
      const own = inList && row.entry ? row.entry : null, now = (inList ? row.entry?.values : row.record.values)?.[status];
      if (typeof now !== "string" || !to.has(now)) return [];
      const start = own ? own.createdAt : row.record.createdAt, at = arrived.get(own ? own.id : row.record.id) ?? start;
      const copy = plus(row, { [REACHED]: at, [CYCLE]: Math.max(0, Date.parse(at) - Date.parse(start)) });
      // with no date to group by, the period means "got there in it"
      return [byDate ? copy : { record: { ...copy.record, createdAt: at }, entry: copy.entry && { ...copy.entry, createdAt: at } }];
    });
    c = { ...c, filter: null };
    const out = work({ metric: c.metric.fn === "count" ? COUNT : { fn: c.metric.fn, col: { attr: CYCLE } } });
    return c.metric.fn === "count" ? out : { ...out, format: { type: "duration" } };
  }
  if (c.weights && c.metric.fn === "sum" && c.metric.col) {
    const { status, pct } = c.weights, { col } = c.metric, value = ctx.attrs.get(col.attr), stage = ctx.attrs.get(status), seen = ctx;
    ctx = withAttrs(ctx, [made(WEIGHTED, value?.title ?? "Value", value?.type === "currency" ? "currency" : "number", value?.config ?? {})]);
    rows = rows.flatMap((row) => {
      const v = resolve(row, col, seen), at = (stage?.listId ? row.entry?.values : row.record.values)?.[status], chance = pct[String(at ?? "")] ?? 0;
      return typeof v === "number" && chance > 0 ? [plus(row, { [WEIGHTED]: (v * chance) / 100 })] : [];
    });
    return work({ metric: { fn: "sum", col: { attr: WEIGHTED } } });
  }
  return work();
}

// ---------- in words ----------
/** the most lines of figures Claude is given at once */
const LINES = 150;
const PART: ReportResult["format"] = { type: "number", percent: true };
const figure = (v: number | null | undefined, f: ReportResult["format"]): string | number =>
  v === null || v === undefined ? "none" : f.type === "currency" ? formatMoney(v, f.currency ?? "GBP") : f.type === "duration" ? formatDuration(v) : f.percent ? `${Number((v * 100).toFixed(1))}%` : Number.isInteger(v) ? v : formatNumber(v);
const days = (r: AnyRange, ctx: EvalCtx): string => { const d = rangeDays(r, ctx.now, ctx.tz); return d.from && d.to ? describeRange({ from: d.from, to: d.to }).replace(/^(from|on) /, "") : ""; };
/** "this quarter (1 Oct 2026 to 31 Dec 2026)", "from 1 Mar 2026", "all time" */
export const periodWords = (r: AnyRange | null | undefined, ctx: EvalCtx): string => (!r ? "all time" : isRelative(r) ? `${describeRange(r)} (${days(r, ctx)})` : describeRange(r));
/** the stages a report counts until some are chosen, as report.ts and the page choose them */
function usualStages(status: Attribute, type: ReportType): string[] {
  const all = (status.config.options ?? []).filter((o) => !o.archived), of = (keep: (o: AttrOption) => boolean) => { const got = all.filter(keep); return (got.length ? got : all).map((o) => o.id); };
  return type === "funnel" ? of((o) => o.outcome !== "lost") : type === "stage_changed" ? of((o) => o.outcome === "won") : of((o) => o.outcome !== "won" && o.outcome !== "lost");
}
const stageNames = (status: Attribute | undefined, ids: string[]): string => ids.flatMap((id) => status?.config.options?.find((o) => o.id === id)?.title ?? []).join(", ");

type Figures = [name: string, r: ReportResult][];
const dated = (r: ReportResult): boolean => /^\d{4}-\d\d-\d\d$/.test(r.categories[0]?.key ?? "");
/** Line by line: a bar, or a part of one, and each figure for it, with how many records are behind it. A part of a split with nothing in it is left out, and
 *  so is an empty group; a month with nothing in it isn't, nor a stage nothing reached. */
function lines(by: { bar: string | null; part: string }, figures: Figures, more: (bar: number) => Record<string, unknown> = () => ({})): Record<string, unknown> {
  const [[lead, first]] = figures, split = first.segments.length > 1, whole = dated(first) || by.bar === "stage";
  if (!by.bar && !split) return {};
  const bar = (r: ReportResult, i: number) => (r === first ? i : r.categories.findIndex((x) => x.key === first.categories[i].key)), part = (r: ReportResult, s: number) => (r === first ? s : r.segments.findIndex((x) => x.key === first.segments[s].key));
  const all = first.categories.flatMap((c, i) => first.segments.flatMap((g, s) => {
    const n = first.recordIds[s]?.[i]?.length ?? 0;
    if (!n && !first.values[s]?.[i] && (split || !whole)) return [];
    return [{
      ...(by.bar ? { [by.bar]: c.label } : {}), ...(split ? { [by.part]: g.label } : {}),
      ...Object.fromEntries(figures.flatMap(([name, r]) => [[name, figure(r.values[part(r, s)]?.[bar(r, i)], r.format)], ...(r.previous && !split ? [[`${name}_before`, figure(r.previous[bar(r, i)], r.format)]] : [])])),
      ...(lead === "records" || lead === "activities" ? {} : { records: n < CLICK_LIMIT ? n : `${CLICK_LIMIT} or more` }), ...more(i),
    }];
  }));
  const some = all.length <= LINES ? all : dated(first) ? all.slice(-LINES) : all.slice(0, LINES);
  return { rows: some, ...(some.length < all.length ? { rows_in_all: all.length, rows_shown: dated(first) ? "only the latest" : "only the first" } : {}), ...(first.incompleteLast ? { last_row: "Still going on, so not the whole of it yet." } : {}) };
}
const totals = (figures: Figures): Record<string, unknown> => Object.fromEntries(figures.flatMap(([name, r]) => [[name, figure(r.total, r.format)], ...(r.previousTotal === undefined ? [] : [[`${name}_before`, figure(r.previousTotal, r.format)]])]));
const SOME = `Only the latest ${CHANGES_MAX.toLocaleString("en-GB")} changes were looked back over. Say so.`;
const STAT = { avg: "average", min: "shortest", max: "longest" };

// ---------- stages, asked for by a tool ----------
export interface StageAsk {
  kind: "stage_changed" | "funnel" | "time_in_stage"; status: Attribute; stages: string[]; rows: Row[]; source: ReportConfig["source"];
  range?: AnyRange; compare: boolean; by?: ReportConfig["bucket"]; split?: ColumnRef; metric?: Metric; stat: keyof typeof STAT;
}
/** What moved where and when, how many got how far, and how long each stage takes: runReport over the rows given. */
export async function stageReport(ctx: LiveCtx, q: StageAsk): Promise<Record<string, unknown>> {
  const { items: changes, capped } = await ctx.changesOf({ attributeId: q.status.id }), stages = q.stages.length ? q.stages : usualStages(q.status, q.kind);
  const moved = q.kind === "stage_changed", timed = q.kind === "time_in_stage", byTime = moved && !!q.by, before = q.compare && q.range ? previousRange(q.range, ctx.now, ctx.tz) : null;
  const config: ReportConfig = {
    source: q.source, filter: null, metric: COUNT, status: q.status.id, stages, stat: q.stat, chart: "bar", compare: !!before, ...(q.range ? { range: q.range } : {}), ...(q.by ? { bucket: q.by } : {}),
    // with no dates to go by, arrivals are all one bar (or one for each part of the split), in a piece for each stage
    ...(moved && !byTime ? { groupBy: q.split ?? { attr: ALL } } : { segmentBy: q.split ?? null }),
  };
  const by = !moved ? { bar: "stage", part: "group" } : { bar: byTime ? "when" : q.split ? "group" : null, part: byTime && q.split ? "group" : "stage" };
  return await ctx.read((x) => {
    const seen = withAttrs(x, [made(ALL, "All", "select")]), work = (metric: Metric) => runReport({ type: q.kind, config: { ...config, metric } }, { rows: q.rows, changes }, seen);
    const first = work(COUNT), figures: Figures = timed ? [[STAT[q.stat], first]] : [["records", first], ...(q.metric ? [[q.metric.fn, work(q.metric)] as Figures[number]] : [])];
    return {
      stages: stageNames(q.status, stages), period: periodWords(q.range, x), ...(before && !byTime ? { period_before: days(before, x) } : {}),
      ...(timed ? { [`${STAT[q.stat]}_in_all`]: figure(first.total, first.format) } : totals(figures)),
      ...lines(by, figures, (i) => {
        const target = timed ? q.status.config.options?.find((o) => o.id === first.categories[i].key)?.targetDays : null, on = first.segments.length < 2 ? first.conversion?.[i] : null;
        return { ...(target ? { target: `${target} days` } : {}), ...(on ? { of_first: figure(on.ofFirst, PART), of_stage_before: figure(on.ofPrevious, PART) } : {}) };
      }),
      ...(capped ? { note: SOME } : {}),
    };
  });
}

// ---------- a saved report ----------
/** Emails, meetings and calls are counted by the database, however many there are. */
const activityCounts = (ctx: LiveCtx, c: Card): Promise<ActivityCount[][]> => Promise.all(activityAsks(c, ctx).map(async ({ by, from, to, users = null }) => fromRows<ActivityCount>("crm_interactions",
  await run<Record<string, unknown>[]>(ctx.db.rpc("crm_activity_counts", { p_ws: ctx.model.workspaceId, p_by: by, p_since: from, p_until: to, p_zone: ctx.tz, p_users: users })) ?? [])));
/** Which attributes' history a card looks back over: its report's, and what it adds. */
function lookBack(type: ReportType, c: Card, attrs: Map<Id, Attribute>): Id[] | "all" {
  if (c.activity) return [];
  const need = historyNeeded({ type, config: c }, attrs), share = c.share ? historyNeeded({ type: "insight", config: { ...c, filter: c.share } }, attrs) : null;
  return need === "all" ? "all" : [...new Set([...need ?? [], ...(Array.isArray(share) ? share : []), ...(type === "insight" && c.reach ? [c.reach.status] : [])])];
}
const shows = (type: ReportType, c: Card): string => type === "historical" ? `How it stood at the end of each ${c.bucket ?? "month"}.`
  : type === "funnel" ? "How many ever reached each stage, of those that came in during the period."
  : type === "time_in_stage" ? "How long records spend in each stage, the time so far included, for stays that began in the period."
  : type === "stage_changed" ? "How many arrived in a stage during the period, by when they arrived. What has left a won or lost stage again since isn't counted in it."
  : c.activity ? "What happened in the period." : c.reach && !c.groupBy ? "The records that have got there, by when they did." : "Records as they are now. The period is about the date it's charted by or, without one, about when each was added.";
/** A report somebody has open: what it's set to show, in words, and what it comes to for them. `attrs`: those of what they can open, so nothing is counted
 *  or named by a field they can't see. `source`: what it counts, by name; `objectId`: whose history that is in. */
export async function savedReport(ctx: LiveCtx, r: Pick<Report, "type"> & { config: Card }, of: { rows: Row[]; source: string; objectId: Id; attrs: Map<Id, Attribute> }): Promise<Record<string, unknown>> {
  const { type } = r, c: Card = { ...r.config, filter: r.config.filter ?? null, metric: r.config.metric ?? COUNT }, staged = type === "funnel" || type === "time_in_stage" || type === "stage_changed";
  if (staged) c.status ??= [...of.attrs.values()].find((a) => a.type === "status" && !a.archived && (c.source.listId ? a.listId === c.source.listId : a.objectId === of.objectId))?.id;
  const back = lookBack(type, c, of.attrs), looked = back === "all" ? [await ctx.changesOf({ objectId: of.objectId })] : await Promise.all(back.map((attributeId) => ctx.changesOf({ attributeId })));
  const changes = looked.flatMap((l) => l.items), activity = c.activity ? await activityCounts(ctx, c) : undefined;
  return await ctx.read((live) => {
    const x = withAttrs(Object.assign(Object.create(live) as EvalCtx, { attrs: of.attrs }), c.activity ? ACTIVITY_ATTRS : c.reach ? [made(REACHED, "When it got there", "timestamp")] : []);
    const out = cardResult(type, c, { rows: of.rows, changes, activity }, x);
    const names = (status: Id | undefined, ids: string[]) => stageNames(x.attrs.get(status ?? ""), ids), title = (col: ColumnRef | null | undefined) => (col ? columnInfo(col, x)?.title : undefined);
    const status = staged ? x.attrs.get(c.status ?? "") : undefined, stages = c.stages?.length ? c.stages : status ? usualStages(status, type) : [], byTime = dated(out);
    const measure = c.activity ? undefined : type === "time_in_stage" ? `${STAT[c.stat ?? "avg"]} time` : c.share && type === "insight" ? `the share of them where ${describeFilter(c.share, x)}`
      : c.reach && type === "insight" ? (c.metric.fn === "count" ? `how many got to ${names(c.reach.status, c.reach.options)}` : `${{ sum: "total", avg: "average", min: "shortest", max: "longest" }[c.metric.fn]} time from being added to reaching ${names(c.reach.status, c.reach.options)}`)
      : `${metricLabel(c.metric, x)}${c.weights && type === "insight" ? `, each times its stage's chance to win (${Object.entries(c.weights.pct).filter(([, n]) => n > 0).map(([id, n]) => `${names(c.weights!.status, [id])} ${n}%`).join(", ")})` : ""}`;
    const name = c.activity ? "activities" : c.share ? "share" : type === "time_in_stage" ? STAT[c.stat ?? "avg"] : c.metric.fn === "count" ? "records" : c.reach ? STAT[c.metric.fn as "avg"] ?? "total" : c.metric.fn;
    const by = { bar: out.kind === "number" ? null : type === "funnel" || type === "time_in_stage" ? "stage" : byTime ? "when" : "group", part: type === "stage_changed" && !c.segmentBy ? "stage" : "part" };
    const target = (i: number) => status?.config.options?.find((o) => o.id === out.categories[i].key)?.targetDays;
    return {
      shows: shows(type, c), counts: c.activity ? "Emails, meetings and calls" : of.source, ...(measure ? { measure } : {}), ...(c.activity ? (c.who ? { only_where: `Teammate is ${x.memberName(c.who) ?? "a former member"}` } : {}) : c.filter?.items.length ? { only_where: describeFilter(c.filter, x) } : {}),
      ...(stages.length ? { stages: names(status?.id, stages) } : {}), ...(by.bar === "group" ? { by: title(c.groupBy) } : byTime && type !== "historical" ? { by: `${type === "stage_changed" ? "When they arrived" : title(c.groupBy)}, by ${c.bucket ?? "month"}` } : {}), ...(title(c.segmentBy) ? { split_by: title(c.segmentBy) } : {}),
      period: byTime && c.range ? describeRange(c.range) : periodWords(c.range, x), ...(typeof c.target === "number" ? { target: figure(c.share ? c.target / 100 : c.target, out.format) } : {}),
      ...totals([[name, out]]), ...(out.overdue ? { overdue: { dated_before: out.overdue.before, records: out.overdue.count, ...(c.metric.fn === "count" ? {} : { [name]: figure(out.overdue.value, out.format) }), note: "Not in the total or the rows." } } : {}),
      ...lines(by, [[name, out]], (i) => ({ ...(type === "time_in_stage" && target(i) ? { target: `${target(i)} days` } : {}), ...(out.conversion && out.segments.length < 2 ? { of_first: figure(out.conversion[i].ofFirst, PART) } : {}) })),
      ...(looked.some((l) => l.capped) ? { note: SOME } : {}),
    };
  });
}
