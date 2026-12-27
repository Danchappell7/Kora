/* ============================================================
   KANBO CRM — a report's numbers. runReport (shared with the server)
   does the counting; this file prepares what it can't ask for itself:
   a share of what matches, a forecast weighted by stage and the time to
   reach a stage. Each is turned into ordinary rows with one made-up
   column, so grouping, segments, periods and comparisons work the same
   for all of them. (Emails, meetings and calls: runActivity, there.)
   ============================================================ */
import type {
  ActivityCount, Attribute, Change, FilterGroup, Id, Report, ReportConfig, ReportType, Row, Value,
} from "../../../../supabase/functions/_shared/crm/types";
import { activityBehind, dateKind, historyIndex, historyNeeded, movesOf, runActivity, runReport } from "../../../../supabase/functions/_shared/crm/report";
import { matches, resolve, resolveAll } from "../../../../supabase/functions/_shared/crm/filter";
import type { EvalCtx, ReportResult } from "../../../../supabase/functions/_shared/crm/evalTypes";
import type { CardResult } from "./chartMath";
import { DAY_MS } from "./format";
import { CYCLE, REACHED, WEIGHTED, usesStatus, type CardConfig } from "./config";

/** activity: how many emails, meetings and calls, the answers to activityAsks */
export interface CardData { rows: Row[]; changes: Change[]; activity?: ActivityCount[][] }

const made = (id: Id, title: string, type: Attribute["type"], config: Attribute["config"] = {}): Attribute => ({
  id, workspaceId: "", objectId: "kcg:made", listId: null, slug: id.replace(/\W/g, "_"), title, description: "", type, config,
  multi: false, required: false, unique: false, system: true, archived: false, defaultValue: null, position: 0,
});

const withAttrs = (ctx: EvalCtx, more: Attribute[]): EvalCtx => ({ ...ctx, attrs: new Map([...ctx.attrs, ...more.map((a) => [a.id, a] as const)]) });
const plus = (row: Row, values: Record<Id, Value>): Row => ({ ...row, record: { ...row.record, values: { ...row.record.values, ...values } } });
const both = (a: FilterGroup | null | undefined, b: FilterGroup | null | undefined): FilterGroup | null => (a && b ? { join: "and", items: [a, b] } : a ?? b ?? null);

/** Does this report need the history of changes, and of which attribute? null: no · "all": every change.
 *  With the attributes, formulas that look back (time spent in a stage) are counted too. */
export function historyFor(type: ReportType, c: CardConfig, attrs?: Map<Id, Attribute>): Id | "all" | null {
  const need = historyNeeded({ type, config: c }, attrs) ?? [];
  if (need === "all") return "all";
  const ids = new Set(need);
  // "was in" inside a share's own conditions counts too
  if (c.share) for (const id of historyNeeded({ type: "insight", config: { ...c, filter: c.share } }, attrs) ?? []) ids.add(id);
  if (usesStatus(type) && c.status) ids.add(c.status);
  if (type === "insight" && c.reach) ids.add(c.reach.status);
  return ids.size > 1 ? "all" : [...ids][0] ?? null;
}

/** Percentages arrive as fractions (0.2); charts and targets here speak in points (20). */
function inPoints(r: ReportResult): ReportResult {
  if (!r.format.percent) return r;
  const up = (v: number | null) => (v == null ? v : Number((v * 100).toPrecision(12)));
  return { ...r, values: r.values.map((s) => s.map(up)), previous: r.previous?.map(up) ?? r.previous, total: up(r.total), ...(r.previousTotal === undefined ? {} : { previousTotal: up(r.previousTotal) }), ...(r.overdue ? { overdue: { ...r.overdue, value: up(r.overdue.value) } } : {}) };
}
const wrap = (raw: ReportResult, additive: boolean): CardResult => {
  const r = inPoints(raw);
  return { ...r, additive, format: r.format.percent ? { type: "percent" } : r.format };
};

/** a ÷ b, value by value, lined up by key. */
function ratio(part: ReportResult, whole: ReportResult): CardResult {
  const share = (a: number | null | undefined, b: number | null | undefined) => (b ? ((a ?? 0) / b) * 100 : null);
  const cAt = new Map(part.categories.map((c, i) => [c.key, i])), sAt = new Map(part.segments.map((s, i) => [s.key, i]));
  const look = <T,>(m: T[][], s: number, c: number): T | undefined => {
    const ps = sAt.get(whole.segments[s]?.key) , pc = cAt.get(whole.categories[c]?.key);
    return ps == null || pc == null ? undefined : m[ps]?.[pc];
  };
  const previous = whole.previous?.map((b, c) => { const pc = cAt.get(whole.categories[c]?.key) ?? (whole.kind === "number" ? 0 : -1); return share(part.previous?.[pc], b); }) ?? null;
  return {
    ...whole, additive: false, format: { type: "percent" }, previous, overdue: undefined,
    values: whole.values.map((row, s) => row.map((b, c) => share(whole.categories.length ? look(part.values, s, c) : part.values[s]?.[c], b))),
    recordIds: whole.recordIds.map((row, s) => row.map((_, c) => (whole.categories.length ? look(part.recordIds, s, c) : part.recordIds[s]?.[c]) ?? [])),
    total: share(part.total, whole.total),
    previousTotal: whole.previousTotal === undefined ? undefined : share(part.previousTotal, whole.previousTotal),
  };
}

/** Short names for a time axis: "21 Dec" for a week, "Dec" for a month inside one year. */
function shortDates(r: CardResult, bucket: ReportConfig["bucket"]): CardResult {
  if (r.kind !== "series") return r;
  return { ...r, categories: r.categories.map((c, i) => {
    if (bucket === "week") return { ...c, short: c.label.replace(/^Week of /, "") };
    if (bucket !== "month" || r.categories.length < 6) return c;
    const m = /^(\w+) (\d{4})$/.exec(c.label);
    return m && i > 0 && m[1] !== "Jan" ? { ...c, short: m[1] } : c;
  }) };
}

export function runCard(report: Pick<Report, "type"> & { config: CardConfig }, data: CardData, base: EvalCtx): CardResult {
  const { type, config } = report;
  let c: CardConfig = config, rows = data.rows, ctx = base;
  const history = historyFor(type, config, base.attrs);
  if (history) {
    // exact for the history loaded here; anything else is left to what the page already knows
    const known = historyIndex(data.changes, ctx.now), has = (id: Id) => history === "all" || history === id;
    ctx = {
      ...ctx,
      was: (row, id, ...rest) => (has(id) || !base.was ? known.was(row, id, ...rest) : base.was(row, id, ...rest)),
      stageSince: (row, id) => (has(id) || !base.stageSince ? known.stageSince(row, id) : base.stageSince(row, id)),
      stageTime: (row, id, ids) => (has(id) || !base.stageTime ? known.stageTime(row, id, ids) : base.stageTime(row, id, ids)),
    };
  }
  const run = (more: Partial<CardConfig> = {}) => runReport({ type, config: { ...c, ...more } as ReportConfig }, { rows, changes: data.changes }, ctx);
  let out: CardResult, metric: ReportConfig["metric"] = c.metric;

  if (type === "insight" && c.activity) {
    const counts = data.activity ?? [];
    c = { ...c, metric: { fn: "count" }, filter: null };
    out = { ...wrap(runActivity(config, counts, ctx), true), behind: (ids) => activityBehind(config, counts, ids, base) };
  } else if (type === "insight" && c.share) {
    c = { ...c, metric: { fn: "count" } };
    out = ratio(run({ filter: both(c.filter, c.share) }), run());
  } else if (type === "insight" && c.reach) {
    const { status, options } = c.reach;
    const attr = ctx.attrs.get(status);
    ctx = withAttrs(ctx, [made(REACHED, "When it got there", "timestamp"), made(CYCLE, "Time to get there", "number")]);
    const arrived = arrivals(data.changes, status, options, !!attr?.listId);
    // with no date to group by, the period means "got there in it": the copies' own date becomes that one (filters ran first)
    const byDate = !!c.groupBy && (c.groupBy.attr.startsWith("$") || /^(date|timestamp|interaction)$/.test(ctx.attrs.get(c.groupBy.attr)?.type ?? ""));
    const filter = c.filter, seen = ctx;
    c = { ...c, filter: null };
    rows = rows.flatMap((row) => {
      if (filter && !matches(row, filter, seen)) return [];
      const now = (attr?.listId ? row.entry?.values[status] : row.record.values[status]) as string | undefined;
      if (!now || !options.includes(now)) return [];
      const start = attr?.listId && row.entry ? row.entry.createdAt : row.record.createdAt;
      const at = arrived.get(attr?.listId && row.entry ? row.entry.id : row.record.id) ?? start;
      const copy = plus(row, { [REACHED]: at, [CYCLE]: Math.max(0, Date.parse(at) - Date.parse(start)) });
      return [byDate ? copy : { record: { ...copy.record, createdAt: at }, entry: copy.entry && { ...copy.entry, createdAt: at } }];
    });
    metric = c.metric.fn === "count" ? c.metric : { fn: c.metric.fn, col: { attr: CYCLE } };
    out = wrap(run({ metric }), c.metric.fn === "count" || c.metric.fn === "sum");
    if (metric.fn !== "count") out.format = { type: "duration" };
  } else if (type === "insight" && c.weights && c.metric.fn === "sum" && c.metric.col) {
    const { status, pct } = c.weights, col = c.metric.col;
    const attr = ctx.attrs.get(col.attr), stage = ctx.attrs.get(status);
    ctx = withAttrs(ctx, [made(WEIGHTED, `Weighted ${attr?.title ?? "value"}`, attr?.type === "currency" ? "currency" : "number", attr?.config ?? {})]);
    rows = rows.flatMap((row) => {
      const v = resolve(row, col, ctx), at = (stage?.listId ? row.entry?.values[status] : row.record.values[status]) as string | undefined;
      const chance = at ? pct[at] ?? 0 : 0;
      return typeof v === "number" && chance > 0 ? [plus(row, { [WEIGHTED]: (v * chance) / 100 })] : [];
    });
    metric = { fn: "sum", col: { attr: WEIGHTED } };
    out = wrap(run({ metric }), true);
  } else {
    out = wrap(run(), type !== "time_in_stage" && (c.metric.fn === "count" || c.metric.fn === "sum") && type !== "historical");
    if (type === "historical") out.additive = !!c.segmentBy && (c.metric.fn === "count" || c.metric.fn === "sum");
    if (type === "time_in_stage" && c.status) {
      const options = new Map((ctx.attrs.get(c.status)?.config.options ?? []).map((o) => [o.id, o]));
      const marks = out.categories.map((x) => { const t = options.get(x.key)?.targetDays; return t ? t * DAY_MS : null; });
      if (marks.some((m) => m != null)) out.marks = marks;
    }
  }
  // a record in two parts of a split (two tags, two stages in a month) is still one record in the total
  if (out.additive && out.segments.length > 1 && shared(out.categories.map((_, k) => out.recordIds.map((s) => s[k] ?? [])))) {
    const parts = out.categories.map((_, k) => out.values.reduce((n, s) => n + (s[k] ?? 0), 0));
    let totals: (number | null)[] | null = null;
    if (c.segmentBy) {
      const whole = inPoints(run({ segmentBy: null, metric: metric.fn === "count" ? { fn: "count" } : metric })), at = new Map(whole.categories.map((x, k) => [x.key, k]));
      if (whole.segments.length === 1) totals = out.categories.map((x) => { const k = at.get(x.key); return k == null ? null : whole.values[0]?.[k] ?? null; });
    } else if (metric.fn === "count") totals = out.categories.map((_, k) => new Set(out.recordIds.flatMap((s) => s[k] ?? [])).size);
    if (totals?.some((t, k) => t != null && Math.abs(t - parts[k]) > 1e-6)) { out.totals = totals.map((t, k) => t ?? parts[k]); out.overlap = "parts"; }
  }
  if (!c.activity && !out.total && !out.values.some((r) => r.some((v) => !!v))) out.bare = bareness(type, config, data.rows, ctx);
  if (!out.overlap && out.additive && out.kind === "categories" && !c.activity && shared([out.categories.map((_, k) => out.recordIds.flatMap((s) => s[k] ?? []))])) out.overlap = "groups";
  return shortDates(tidyOptions(out, c), c.bucket);
}
/** What's missing when there's nothing to draw. A deal with only a name is in no bar of a forecast, whatever its filter. */
function bareness(type: ReportType, c: CardConfig, rows: Row[], ctx: EvalCtx): NonNullable<CardResult["bare"]> {
  const matched = c.filter ? rows.filter((r) => matches(r, c.filter!, ctx)) : rows, by = type === "insight" && c.chart !== "number" ? c.groupBy : null;
  // what counts moves from stage to stage has none in the period, whatever else its records are missing
  const needs = type !== "insight" && type !== "historical" ? [] : [by && !by.attr.startsWith("$") && by.attr !== REACHED && dateKind(by, ctx) ? by : null, !c.reach && c.metric.fn !== "count" ? c.metric.col : null];
  return { rows: rows.length, matched: matched.length, lacks: matched.length ? needs.find((col) => col && !matched.some((r) => resolveAll(r, col, ctx).some((v) => v !== null && v !== ""))) ?? null : null };
}
/** Is any id in two lists of the same set? */
const shared = (sets: Id[][][]) => sets.some((lists) => { const seen = new Set<Id>(); return lists.some((ids) => { const mine = new Set(ids); for (const id of mine) if (seen.has(id)) return true; for (const id of mine) seen.add(id); return false; }); });

/** A status shows its empty stages, which is right for a pipeline and noise when the filter rules them out ("Won £0" in open deals)
 *  or when nothing in the split has them. */
function tidyOptions(r: CardResult, c: CardConfig): CardResult {
  const used = (s: number, k: number) => (r.recordIds[s]?.[k]?.length ?? 0) > 0 || !!r.values[s]?.[k];
  const allowed = c.groupBy && !c.groupBy.via?.length && c.filter?.join === "and"
    ? c.filter.items.flatMap((i) => ("items" in i || i.op !== "any_of" || i.col.attr !== c.groupBy!.attr || i.col.via?.length || !Array.isArray(i.value) ? [] : [new Set(i.value.map(String))])) : [];
  const cats = r.kind === "categories" && allowed.length ? r.categories.map((x, k) => (allowed.every((a) => a.has(x.key)) || r.segments.some((_, s) => used(s, k)) ? k : -1)).filter((k) => k >= 0) : r.categories.map((_, k) => k);
  const segs = r.segments.length > 1 ? r.segments.map((_, s) => (r.categories.some((_, k) => used(s, k)) ? s : -1)).filter((s) => s >= 0) : r.segments.map((_, s) => s);
  if (cats.length === r.categories.length && (segs.length === r.segments.length || !segs.length)) return r;
  const S = segs.length ? segs : [0], pick = <T,>(m: T[][]) => S.map((s) => cats.map((k) => m[s]?.[k]));
  return { ...r, categories: cats.map((k) => r.categories[k]), segments: S.map((s) => r.segments[s]), values: pick(r.values), recordIds: pick(r.recordIds), previous: r.previous ? cats.map((k) => r.previous![k]) : r.previous, ...(r.totals ? { totals: cats.map((k) => r.totals![k]) } : {}), ...(r.marks ? { marks: cats.map((k) => r.marks![k]) } : {}) };
}

/** When each record (or entry) last arrived in one of these stages. */
function arrivals(changes: Change[], status: Id, options: string[], inList: boolean): Map<Id, string> {
  const at = new Map<Id, string>();
  const set = new Set(options);
  for (const c of movesOf(changes, status)) {
    if (typeof c.new !== "string" || !set.has(c.new) || (typeof c.old === "string" && set.has(c.old))) continue;
    const id = inList ? c.entryId ?? c.recordId : c.recordId, had = at.get(id);
    if (!had || c.at > had) at.set(id, c.at);
  }
  return at;
}
