// ============================================================
// KANBO CRM — reports, from rows and their history (crm_changes).
//
//  insight        a figure by category, by date, or on its own, as things are now. The period is about the date being
//                 charted or, without one, when each record (in a list, each entry) was added
//  historical     the same figure as it stood at the end of each day, week, month…, rebuilt by undoing changes
//  funnel         how many ever reached each stage, of those that came in during the period. A record that skipped a
//                 stage but got further reached it too; going to a "lost" stage reaches nothing else
//  time_in_stage  how long records spend in each stage, the time so far included, for stays that began in the period
//  stage_changed  how many arrived in a stage during the period (being created in it counts). What has left won or lost
//                 again since isn't counted as won or lost: arrivals()
//
// Days, weeks and months are the person's own. A period that starts or ends part-way through a week or month counts
// only its own days of it. Made of whole ones, it's whole ones that are shown: "last 12 months" by month is this month and
// the eleven before, "next 6 months" all of this month and the five after, and what's dated before the first bar of a
// chart of what's ahead is given beside it. No period is all time. A dated chart has at most 400 points, the latest ones.
// Durations are in milliseconds.
//
// Emails, meetings and calls are counted by the database, whatever their number: activityAsks says what to ask it, and
// runActivity makes the report of its answers.
//
// A change of stage taken straight back (an Undo, a slip) never happened: time.ts addMove.
//
// A historical report rebuilds each record's own values. Linked records, formulas that look back, "was" and relative
// dates ("in the last week") are read as of today, and records deleted since aren't counted.
// ============================================================
import { sinceOf } from "./types.ts";
import type { ActivityAsk, ActivityCount, ActivityPick, Attribute, Change, ColumnRef, Condition, FilterGroup, Id, IsoDate, Metric, Report, ReportConfig, ReportType, Row, Value } from "./types.ts";
import type { EvalCtx, ReportResult } from "./evalTypes.ts";
import { columnAttribute, columnInfo, compareGroups, compileFilter, filterRows, groupReader, noneLabel, optionGroups, resolve, resolveAll } from "./filter.ts";
import type { GroupKey } from "./filter.ts";
import { formulaOutput, formulaReferences } from "./formula.ts";
import { addDays, addMove, bucketFor, bucketLabel, bucketsIn, bucketStart, dayStart, fitsWhole, isRelative, isWhole, localDay, nextBucket, previousRange, rangeBounds, rangeDays, samePeriod, shiftDay } from "./time.ts";
import type { AnyRange, Bucket } from "./time.ts";

export type { ReportResult };
type Cat = { key: string; label: string; color?: string };

// ---------- history ----------
/** a stay in a stage (or stages, for a multi select); `to` is null while it lasts */
export interface Visit { ids: string[]; from: number; to: number | null }
const idsIn = (v: Value | null | undefined): string[] => (Array.isArray(v) ? v : typeof v === "string" && v ? [v] : []);
type ChangeIndex = Map<string, Change[]>;
/** each value's changes, oldest first, under "<entry or record>|<attribute>", without any taken straight back */
function indexChanges(changes: Change[]): ChangeIndex {
  const m: ChangeIndex = new Map();
  for (const c of changes) {
    if (!c.attributeId) continue;
    const k = `${c.entryId ?? c.recordId}|${c.attributeId}`, had = m.get(k);
    if (had) had.push(c); else m.set(k, [c]);
  }
  for (const [k, l] of m) if (l.length > 1) {
    const kept: Change[] = [];
    for (const c of l.sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.id - b.id)) addMove(kept, c);
    m.set(k, kept);
  }
  return m;
}
/** One attribute's changes, each record's (or entry's) oldest first, without any taken straight back. */
export const movesOf = (changes: Change[], attributeId: Id): Change[] => [...indexChanges(changes.filter((c) => c.attributeId === attributeId)).values()].flat();
/** Every stay of this row in this attribute's options, oldest first. Without history, it has been where it is since it was made. */
function visitsOf(row: Row, attributeId: Id, index: ChangeIndex): Visit[] {
  const inEntry = !!row.entry && (attributeId in row.entry.values || index.has(`${row.entry.id}|${attributeId}`));
  const now = idsIn((inEntry ? row.entry!.values : row.record.values)[attributeId]);
  const born = Date.parse(inEntry ? row.entry!.createdAt : row.record.createdAt) || 0;
  const cs = index.get(`${inEntry ? row.entry!.id : row.record.id}|${attributeId}`) ?? [];
  const out: Visit[] = [];
  let ids = cs.length ? idsIn(cs[0].old) : now, from = cs.length ? Math.min(born, Date.parse(cs[0].at)) : born;
  for (const c of cs) { const at = Date.parse(c.at); if (ids.length && at > from) out.push({ ids, from, to: at }); ids = idsIn(c.new); from = at; }
  if (ids.join() !== now.join()) { const at = Math.max(from, Date.parse(inEntry ? row.entry!.updatedAt : row.record.updatedAt) || from); if (ids.length) out.push({ ids, from, to: at }); ids = now; from = at; }   // a change the history hasn't caught up with
  if (ids.length) out.push({ ids, from, to: null });
  return out;
}
/** The stays that count as arriving in a stage. In a won stage or a lost one, only while it has been won (or lost) ever since: one won by
 *  mistake and put back an hour later (or in no stage now) wasn't won, and one won again counts from then. */
export function arrivals(visits: Visit[], attr: Attribute | undefined): Visit[] {
  const ends = visits.map((v) => { const o = attr?.config.options?.find((x) => x.id === v.ids[0])?.outcome; return o === "won" || o === "lost" ? o : null; });
  let since = ends.length;
  while (since > 0 && ends[since - 1] === ends[ends.length - 1] && visits[since - 1].to === (visits[since]?.from ?? null)) since--;
  return visits.filter((_, i) => !ends[i] || i >= since);
}
/** `was`, `stageSince` and `stageTime` for an EvalCtx, from loaded history: spread it in and filters ("was") and
 *  formulas (timeSpentIn, stageSince) are exact. `visits`: the stays themselves, for what moved and when. */
export type StageHistory = Required<Pick<EvalCtx, "was" | "stageSince" | "stageTime">> & { visits(row: Row, attributeId: Id): Visit[] };
export function historyIndex(changes: Change[], now: Date): StageHistory {
  const index = indexChanges(changes), t = now.getTime();
  return {
    visits: (row, attributeId) => visitsOf(row, attributeId, index),
    was: (row, attributeId, optionIds, from, to) => visitsOf(row, attributeId, index).some((v) => v.ids.some((i) => optionIds.includes(i)) && (!to || v.from < to.getTime()) && (!from || (v.to ?? Infinity) > from.getTime())),
    stageSince: (row, attributeId) => { const vs = visitsOf(row, attributeId, index), l = vs[vs.length - 1]; return l && l.to === null ? new Date(l.from).toISOString() : null; },
    stageTime: (row, attributeId, optionIds) => visitsOf(row, attributeId, index).reduce((s, v) => s + (v.ids.some((i) => optionIds.includes(i)) ? Math.max(0, (v.to ?? t) - v.from) : 0), 0),
  };
}
const conditions = (f: FilterGroup | null | undefined): Condition[] => (f?.items ?? []).flatMap((i) => ("items" in i ? conditions(i) : [i]));
/** The status a stage report is about: the one chosen, else the first there is for its list or object. */
function statusOf(config: ReportConfig, attrs: Map<Id, Attribute>, objectId?: Id): Attribute | undefined {
  const chosen = config.status ? attrs.get(config.status) : undefined;
  if (chosen) return chosen;
  const all = [...attrs.values()].filter((a) => a.type === "status" && !a.archived), { listId } = config.source, object = config.source.objectId ?? objectId;
  return (listId ? all.find((a) => a.listId === listId) : undefined) ?? (object ? all.find((a) => a.objectId === object) : undefined);
}
/** Which attributes' changes a report needs loading: null for none, "all" for every one. Pass the attributes too, so that
 *  formulas that look back (timeSpentIn, stageSince) are counted. */
export function historyNeeded(report: Pick<Report, "type" | "config">, attrs?: Map<Id, Attribute>): Id[] | "all" | null {
  const { type, config } = report;
  if (type === "historical") return "all";
  const where = conditions(config.filter), ids = new Set(where.filter((c) => c.op === "was").map((c) => c.col.attr));
  if (type !== "insight") {
    const status = config.status ?? (attrs ? statusOf(config, attrs)?.id : undefined);
    if (status) ids.add(status); else if (!attrs) return "all";
  }
  for (const col of [config.metric?.col, config.groupBy, config.segmentBy, ...where.map((c) => c.col)]) { const timed = col && sinceOf(col.attr); if (timed) ids.add(timed); }      // "Time in stage"
  if (attrs) {
    const seen = new Set<Id>();
    const look = (a: Attribute | undefined) => {
      if (a?.type !== "formula" || !a.config.expr || seen.has(a.id)) return;
      seen.add(a.id);
      const slugs = new Set(formulaReferences(a.config.expr)), back = /timeSpentIn|stageSince/i.test(a.config.expr);
      for (const b of attrs.values()) if (slugs.has(b.slug)) { if (b.type === "formula") look(b); else if (back && b.type === "status") ids.add(b.id); }
    };
    for (const col of [config.metric?.col, config.groupBy, config.segmentBy, ...where.map((c) => c.col)]) if (col) look(attrs.get(col.attr));
  }
  return ids.size ? [...ids] : null;
}

// ---------- figures ----------
interface Measure { read(row: Row): number | null; fn: Metric["fn"]; format: ReportResult["format"] }
function measureOf(metric: Metric, ctx: EvalCtx): Measure {
  if (metric.fn === "count" || !metric.col) return { fn: "count", read: () => 1, format: { type: "number" } };
  if (sinceOf(metric.col.attr)) return { fn: metric.fn, read: (row) => { const v = resolve(row, metric.col!, ctx); return typeof v === "number" ? v * 86_400_000 : null; }, format: { type: "duration" } };
  const { col, fn } = metric, attr = columnAttribute(col, ctx), kind = attr?.type === "formula" ? formulaOutput(attr, ctx) : attr?.type;
  return {
    fn, read: (row) => { const v = resolve(row, col, ctx); return typeof v === "number" ? v : typeof v === "boolean" ? Number(v) : null; },
    format: kind === "currency" ? { type: "currency", currency: attr!.config.currency ?? ctx.currency } : attr?.config.percent ? { type: "number", percent: true } : { type: "number" },
  };
}
/** "Records", "Total value", "Average seats": what a report measures */
export function metricLabel(metric: Metric, ctx: EvalCtx): string {
  const title = metric.col ? columnInfo(metric.col, ctx)?.title ?? "a deleted attribute" : "";
  if (metric.fn === "count" || !metric.col) return "Records";
  return `${{ sum: "Total", avg: "Average", min: "Lowest", max: "Highest" }[metric.fn]} ${title[0]?.toLowerCase() ?? ""}${title.slice(1)}`;
}
/** a figure being gathered, with the records behind it */
class Cell {
  n = 0; sum = 0; some = 0; lo = Infinity; hi = -Infinity; ids: Id[] = [];
  add(v: number | null, id: Id): void {
    this.n++; if (this.ids.length < CLICK_LIMIT) this.ids.push(id);
    if (v === null) return;
    this.some++; this.sum += v; if (v < this.lo) this.lo = v; if (v > this.hi) this.hi = v;
  }
  get(fn: Metric["fn"]): number | null {
    switch (fn) {
      case "count": return this.n;
      case "sum": return round(this.sum);
      case "avg": return this.some ? round(this.sum / this.some) : null;
      case "min": return this.some ? this.lo : null;
      case "max": return this.some ? this.hi : null;
    }
  }
}
/** the most records one point of a chart opens */
export const CLICK_LIMIT = 5000;
const round = (n: number) => Number(n.toPrecision(14));
const ONE: Cat[] = [{ key: "", label: "" }];

// ---------- dimensions ----------
/** Splits rows by a column. Options keep their order and anything else goes biggest first; past `limit` the smallest are
 *  gathered into "Other". */
function split(rows: Row[], col: ColumnRef | null | undefined, ctx: EvalCtx, m: Measure, limit: number): { cats: Cat[]; of(row: Row): number[] } {
  const read = col ? groupReader(col, ctx) : null;
  if (!read || !col) return { cats: ONE, of: () => [0] };
  type Found = { g: GroupKey; cell: Cell };
  const found = new Map<string, Found>(), options = optionGroups(col, ctx);
  if (columnAttribute(col, ctx)?.type === "status") for (const g of options ?? []) found.set(g.key, { g, cell: new Cell() });      // a pipeline shows its empty stages too
  let none = false;
  for (const row of rows) {
    const gs = read(row);
    if (!gs.length) none = true;
    for (const g of gs) { let f = found.get(g.key); if (!f) { f = { g, cell: new Cell() }; found.set(g.key, f); } f.cell.add(m.read(row), row.record.id); }
  }
  let all = [...found.values()];
  const biggest = (a: Found, b: Found) => (b.cell.get(m.fn) ?? -Infinity) - (a.cell.get(m.fn) ?? -Infinity) || compareGroups(a.g, b.g);
  const natural = !!options || all.every((f) => typeof f.g.order === "number") || dateKind(col, ctx), other = all.length > limit;
  if (other) all = all.sort(biggest).slice(0, limit - 1);
  all.sort(natural ? (a, b) => compareGroups(a.g, b.g) : biggest);
  const cats: Cat[] = all.map(({ g }) => ({ key: g.key, label: g.label, ...(g.color ? { color: g.color } : {}) })), at = new Map(cats.map((c, i) => [c.key, i]));
  const label = cats.some((c) => c.label.trim().toLowerCase() === "other") ? "Everything else" : "Other";      // "Other" is often one of the options
  const otherAt = other ? cats.push({ key: "$other", label }) - 1 : -1, noneAt = none ? cats.push({ key: "", label: noneLabel(col, ctx) }) - 1 : -1;
  return { cats, of: (row) => { const gs = read(row); if (!gs.length) return noneAt < 0 ? [] : [noneAt]; const out: number[] = []; for (const g of gs) { const i = at.get(g.key) ?? otherAt; if (i >= 0 && !out.includes(i)) out.push(i); } return out; } };
}
const grid = (segments: number, cats: number): Cell[][] => Array.from({ length: segments }, () => Array.from({ length: cats }, () => new Cell()));
/** Is it a date or a moment, so that a report by it goes by time? */
export function dateKind(col: ColumnRef, ctx: EvalCtx): boolean {
  const a = columnAttribute(col, ctx), t = a?.type === "formula" ? formulaOutput(a, ctx) : a?.type;
  return t === "date" || t === "timestamp" || t === "interaction";
}
/** the moments a column gives, in ms; a plain day is its start in the person's zone */
function momentReader(col: ColumnRef, ctx: EvalCtx): (row: Row) => number[] {
  return (row) => resolveAll(row, col, ctx).map((v) => (typeof v !== "string" ? NaN : v.length === 10 ? dayStart(v, ctx.tz).getTime() : Date.parse(v))).filter((t) => t === t);
}

// ---------- periods ----------
/** a row and the moments that put it on a dated chart */
type Dated = [row: Row, at: number[]];
/** when the row came to be: the entry in a list, else the record */
const madeAt = (row: Row): number => Date.parse(row.entry?.createdAt ?? row.record.createdAt);
const within = (t: number, b: { from: Date; to: Date } | null) => !b || (t >= b.from.getTime() && t < b.to.getTime());
const bounds = (r: AnyRange | undefined | null, ctx: EvalCtx) => (r ? rangeBounds(r, ctx.now, ctx.tz) : null);
const during = (dated: Dated[], range: AnyRange | undefined | null, ctx: EvalCtx): Row[] => { const b = bounds(range, ctx); return dated.filter(([, ts]) => ts.some((t) => within(t, b))).map(([row]) => row); };
const periodBefore = (config: ReportConfig, ctx: EvalCtx) => (config.compare && config.range ? previousRange(config.range, ctx.now, ctx.tz) : null);

/** What a dated chart covers: its buckets, and the exact moments counted in them. Every dated report asks this, so one
 *  period gives one answer by week, by month and as a single number, but for a chart of whole bars, which has all of each. */
interface Span {
  starts: IsoDate[];
  /** the first moment counted */
  from: number;
  /** the bucket a moment falls in, or -1 outside the period */
  at(t: number): number;
  /** the same in the period before, lined up with `starts`; a longer month's last days land past the end. Null for a period with an open end */
  before: ((t: number) => number) | null;
  /** the last bucket isn't over yet */
  live: boolean;
}
const slotReader = (starts: IsoDate[], from: number, to: number, bucket: Bucket, tz: string) => {
  const slot = new Map(starts.map((s, i) => [s, i]));
  return (t: number) => (t >= from && t < to ? slot.get(bucketStart(t, bucket, tz)) ?? -1 : -1);
};
/** The buckets to set beside `starts` from the period before, its first day and the day after its last. */
function bucketsBefore(range: AnyRange, starts: IsoDate[], bucket: Bucket, ctx: Pick<EvalCtx, "now" | "tz">): { starts: IsoDate[]; from: IsoDate; to: IsoDate } | null {
  const d = rangeDays(range, ctx.now, ctx.tz), n = starts.length;
  if (!n || !d.from || !d.to) return null;
  if (isWhole(range)) {                                                  // this month beside last month, first day against first day
    const p = previousRange(range, ctx.now, ctx.tz);
    return p && { starts: bucketsIn(p, bucket, ctx.now, ctx.tz), from: p.from, to: addDays(p.to, 1) };
  }
  const list = starts.map((s) => shiftDay(s, -n, bucket));
  // "last 3 months" by month: the three whole months before these. Otherwise the same days, that many buckets earlier
  return starts[0] > d.from || fitsWhole(range, bucket) ? { starts: list, from: list[0], to: starts[0] } : { starts: list, from: shiftDay(d.from, -n, bucket), to: shiftDay(addDays(d.to, 1), -n, bucket) };
}
const isLive = (start: IsoDate, bucket: Bucket, ctx: EvalCtx) => { const today = localDay(ctx.now, ctx.tz); return start <= today && nextBucket(start, bucket) > today; };
const isAhead = (range: AnyRange | null | undefined) => !!range && isRelative(range) && range.dir === "next";
function spanOf(range: AnyRange | null, bucket: Bucket, ctx: EvalCtx): Span {
  const starts = range ? bucketsIn(range, bucket, ctx.now, ctx.tz) : [], b = bounds(range, ctx);
  if (!range || !b || !starts.length) return { starts: [], from: 0, at: () => -1, before: null, live: false };
  const p = bucketsBefore(range, starts, bucket, ctx), ms = (day: IsoDate) => dayStart(day, ctx.tz).getTime();
  // "next 6 months" by month: the first bar says December, so it's all of December
  const from = isAhead(range) && fitsWhole(range, bucket) ? ms(starts[0]) : b.from.getTime();
  return {
    starts, from, at: slotReader(starts, from, b.to.getTime(), bucket, ctx.tz),
    before: p && slotReader(p.starts, ms(p.from), ms(p.to), bucket, ctx.tz),
    live: isLive(starts[starts.length - 1], bucket, ctx) && b.to > ctx.now,
  };
}
/** A period with its open ends closed where the data starts and stops. `toNow` is for things that happen as time passes
 *  (being added, changing stage): they run up to today even when nothing has happened lately. A date somebody chose doesn't. */
function closed(range: AnyRange | null | undefined, dated: Dated[], toNow: boolean, ctx: EvalCtx): AnyRange | null {
  if (range && isRelative(range)) return range;
  const d = range ? rangeDays(range, ctx.now, ctx.tz) : { from: null, to: null }, b = bounds(range, ctx);
  let lo = Infinity, hi = -Infinity;
  if (!d.from || !d.to) for (const [, ts] of dated) for (const t of ts) if (within(t, b)) { if (t < lo) lo = t; if (t > hi) hi = t; }
  if (d.from || (toNow && hi > -Infinity)) hi = Math.max(hi, ctx.now.getTime());
  const from = d.from ?? (lo < Infinity ? localDay(lo, ctx.tz) : null), to = d.to ?? (hi > -Infinity ? localDay(hi, ctx.tz) : null);
  return from && to ? { from, to: to < from ? from : to } : null;
}
/** the buckets these moments fall in, each once */
const slots = (ts: number[], at: (t: number) => number): number[] => { const out: number[] = []; for (const t of ts) { const i = at(t); if (i >= 0 && !out.includes(i)) out.push(i); } return out; };
/** the period before, bucket by bucket and in all */
function earlier(config: ReportConfig, dated: Dated[], span: Span, m: Measure): Pick<ReportResult, "previous" | "previousTotal"> {
  if (!config.compare || !config.range || !span.before) return {};
  const cells = grid(1, span.starts.length)[0], all = new Cell();
  for (const [row, ts] of dated) {
    const is = slots(ts, span.before), v = is.length ? m.read(row) : null;
    for (const i of is) cells[i]?.add(v, row.record.id);
    if (is.length) all.add(v, row.record.id);
  }
  return { previous: cells.map((c) => c.get(m.fn)), previousTotal: all.get(m.fn) };
}
/** What's dated before the first bar of a chart of what's ahead: open deals due last month are in no bar of a forecast. */
function late(range: AnyRange | undefined, dated: Dated[], span: Span, bucket: Bucket, m: Measure, ctx: EvalCtx): Pick<ReportResult, "overdue"> {
  if (!range || !isAhead(range) || !span.starts.length) return {};
  const rows = dated.filter(([, ts]) => ts.every((t) => t < span.from)).map(([r]) => r), all = totalOf(rows, m), count = new Set(rows.map((r) => r.record.id)).size;
  const before = fitsWhole(range, bucket) ? bucketLabel(span.starts[0], bucket, ctx.now).replace(/^Week/, "the week") : "today";
  return count ? { overdue: { before, value: all.get(m.fn), count, recordIds: [...new Set(all.ids)] } } : {};
}
const timeCats = (starts: IsoDate[], bucket: Bucket, ctx: EvalCtx): Cat[] => starts.map((s) => ({ key: s, label: bucketLabel(s, bucket, ctx.now) }));

function finish(kind: ReportResult["kind"], config: ReportConfig, cats: Cat[], segs: Cat[], cells: Cell[][], total: number | null, m: Measure, more: Partial<ReportResult> = {}): ReportResult {
  const ids = (c: Cell) => (config.source?.listId ? [...new Set(c.ids)] : c.ids);      // a record can be in a list more than once
  return { kind: config.chart === "table" ? "table" : kind, categories: cats, segments: segs, values: cells.map((r) => r.map((c) => c.get(m.fn))), previous: null, total, recordIds: cells.map((r) => r.map(ids)), format: m.format, ...more };
}
function totalOf(rows: Row[], m: Measure): Cell { const c = new Cell(); for (const r of rows) c.add(m.read(r), r.record.id); return c; }
/** a figure for each category, whatever the segments */
function byCategory(rows: Row[], cat: { cats: Cat[]; of(row: Row): number[] }, m: Measure): (number | null)[] {
  const cells = grid(1, cat.cats.length)[0];
  for (const r of rows) { const v = m.read(r); for (const i of cat.of(r)) cells[i].add(v, r.record.id); }
  return cells.map((c) => c.get(m.fn));
}
function oneNumber(config: ReportConfig, used: Row[], prior: Row[] | null, m: Measure, ctx: EvalCtx): ReportResult {
  const total = totalOf(used, m), before = prior ? totalOf(prior, m).get(m.fn) : null;
  return finish("number", config, [{ key: "", label: metricLabel(config.metric, ctx) }], ONE, [[total]], total.get(m.fn), m, prior ? { previous: [before], previousTotal: before } : {});
}

// ---------- insight ----------
function insight(config: ReportConfig, rows: Row[], ctx: EvalCtx): ReportResult {
  const m = measureOf(config.metric, ctx), one = config.chart === "number";
  const group = config.groupBy ?? config.segmentBy ?? null, segment = config.groupBy ? config.segmentBy : null, known = !!group && !!columnInfo(group, ctx);
  const byDate = known && dateKind(group!, ctx), read = byDate ? momentReader(group!, ctx) : null;
  const dated: Dated[] = read ? rows.map((r): Dated => [r, read(r)]).filter(([, ts]) => ts.length) : rows.map((r): Dated => [r, [madeAt(r)]]);
  if (byDate && !one) {
    const bucket = config.bucket ?? "month", happens = group!.attr.startsWith("$") || group!.attr === ACT.at || columnAttribute(group!, ctx)?.type === "interaction";
    const span = spanOf(closed(config.range, dated, happens, ctx), bucket, ctx);
    const hits = dated.map(([r, ts]): Dated => [r, slots(ts, span.at)]).filter(([, is]) => is.length), used = hits.map(([r]) => r);
    const seg = split(used, segment, ctx, m, 12), cells = grid(seg.cats.length, span.starts.length);
    for (const [r, is] of hits) { const v = m.read(r), ss = seg.of(r); for (const i of is) for (const s of ss) cells[s][i].add(v, r.record.id); }
    return finish("series", config, timeCats(span.starts, bucket, ctx), seg.cats, cells, totalOf(used, m).get(m.fn), m, { ...earlier(config, dated, span, m), ...(happens ? {} : late(config.range, dated, span, bucket, m, ctx)), incompleteLast: span.live });
  }
  const used = config.range || byDate ? during(dated, config.range, ctx) : rows, before = periodBefore(config, ctx), prior = before ? during(dated, before, ctx) : null;
  if (one || !known) return oneNumber(config, used, prior, m, ctx);
  const cat = split(used, group, ctx, m, config.chart === "map" ? 300 : 50), seg = split(used, segment, ctx, m, 12), cells = grid(seg.cats.length, cat.cats.length);
  for (const r of used) { const v = m.read(r), ss = seg.of(r); for (const i of cat.of(r)) for (const s of ss) cells[s][i].add(v, r.record.id); }
  return finish("categories", config, cat.cats, seg.cats, cells, totalOf(used, m).get(m.fn), m, prior ? { previous: byCategory(prior, cat, m), previousTotal: totalOf(prior, m).get(m.fn) } : {});
}

// ---------- historical ----------
/** The value before a change. A long list of links is logged as only what came and went, so it's put back piece by piece. */
function undo(now: Value | null | undefined, c: Change): Value | null {
  const list = (v: Value | null | undefined): v is string[] => Array.isArray(v), nothing = (v: Value | null | undefined) => v === null || v === undefined;
  if (!list(now) || !(list(c.new) || nothing(c.new)) || !(list(c.old) || nothing(c.old))) return c.old;
  const came = list(c.new) ? c.new : [], went = list(c.old) ? c.old : [];
  if (now.length === came.length) return c.old;                          // logged whole
  const gone = new Set<string>(came), back = [...new Set([...(now as string[]).filter((x) => !gone.has(x)), ...went])];
  return back.length ? back : null;
}
function historical(config: ReportConfig, rows: Row[], changes: Change[], ctx: EvalCtx): ReportResult {
  const m = measureOf(config.metric, ctx), bucket = config.bucket ?? "month", today = localDay(ctx.now, ctx.tz), range: AnyRange = config.range ?? { unit: bucket, n: 12, dir: "last" };
  const ms = (day: IsoDate) => dayStart(day, ctx.tz).getTime(), stop = rangeBounds(range, ctx.now, ctx.tz).to.getTime(), t = ctx.now.getTime();
  const every = bucketsIn(range, bucket, ctx.now, ctx.tz), starts = every.filter((s) => s <= today);
  // the moments to look at, oldest first: the period before's, then this one's
  const p = config.compare && config.range ? bucketsBefore(range, every, bucket, ctx) : null, prior = p ? p.starts.slice(0, starts.length).map((s) => Math.min(ms(nextBucket(s, bucket)), ms(p.to))) : [];
  const looks = [...prior, ...starts.map((s) => Math.min(ms(nextBucket(s, bucket)), stop, t + 1))], first = prior.length;
  const segCol = config.segmentBy ?? (config.groupBy && !dateKind(config.groupBy, ctx) ? config.groupBy : null);
  // "was" and time in a stage come from the record's real history, never from a rebuilt copy of it
  const real = new Map(rows.map((r) => [r.entry?.id ?? r.record.id, r])), actual = (r: Row) => real.get(r.entry?.id ?? r.record.id) ?? r;
  const x: EvalCtx = Object.assign(Object.create(ctx) as EvalCtx,
    ctx.was ? { was: (r: Row, a: Id, ids: string[], from: Date | null, to: Date | null) => ctx.was!(actual(r), a, ids, from, to) } : {},
    ctx.stageSince ? { stageSince: (r: Row, a: Id) => ctx.stageSince!(actual(r), a) } : {},
    ctx.stageTime ? { stageTime: (r: Row, a: Id, ids: string[]) => ctx.stageTime!(actual(r), a, ids) } : {});
  const keep = compileFilter(config.filter, x), keys = segCol ? groupReader(segCol, x) : null, mx = measureOf(config.metric, x);
  // the changes to undo for each row, newest first
  const byThing = new Map<Id, Change[]>();
  for (const l of indexChanges(changes).values()) for (const c of l) { const k = c.entryId ?? c.recordId, had = byThing.get(k); if (had) had.push(c); else byThing.set(k, [c]); }
  const newest = (l: Change[]) => l.sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || b.id - a.id);
  for (const l of byThing.values()) newest(l);
  interface State { id: Id; row: Row; born: number; undo: Change[]; next: number; on: boolean; v: number | null; keys: GroupKey[] }
  const NONE: GroupKey = { key: "", label: segCol ? noneLabel(segCol, x) : "", order: "\uffff" };
  const measure = (s: State) => { s.on = keep(s.row); s.v = s.on ? mx.read(s.row) : null; const k = s.on && keys ? keys(s.row) : null; s.keys = k && k.length ? k : [NONE]; };
  const states = rows.map((row): State => {
    const mine = byThing.get(row.record.id), entry = row.entry ? byThing.get(row.entry.id) : undefined;
    return { id: row.record.id, row, born: madeAt(row), undo: mine && entry ? newest([...mine, ...entry]) : mine ?? entry ?? [], next: 0, on: false, v: null, keys: [NONE] };
  });
  states.forEach(measure);
  const found = new Map<string, { g: GroupKey; cells: Cell[] }>(), all = grid(1, looks.length)[0];
  for (let k = looks.length - 1; k >= 0; k--) {
    const end = looks[k];
    for (const s of states) {
      if (s.born >= end) continue;                                      // not there yet, nor at any moment before this one
      if (s.next < s.undo.length && Date.parse(s.undo[s.next].at) >= end) {
        let { record, entry } = s.row, rv = record.values, ev = entry?.values;
        while (s.next < s.undo.length && Date.parse(s.undo[s.next].at) >= end) {
          const c = s.undo[s.next++], a = c.attributeId!;
          if (c.entryId) { if (ev) ev = { ...ev, [a]: undo(ev[a], c) }; } else rv = { ...rv, [a]: undo(rv[a], c) };
        }
        if (rv !== record.values) record = { ...record, values: rv };
        if (entry && ev !== entry.values) entry = { ...entry, values: ev! };
        s.row = { record, entry };
        measure(s);
      }
      if (!s.on) continue;
      all[k].add(s.v, s.id);
      if (k >= first && keys) for (const g of s.keys) { let f = found.get(g.key); if (!f) { f = { g, cells: grid(1, starts.length)[0] }; found.set(g.key, f); } f.cells[k - first].add(s.v, s.id); }
    }
  }
  const segs = [...found.values()].sort((a, b) => (a.g === NONE ? 1 : b.g === NONE ? -1 : compareGroups(a.g, b.g))), figures = all.map((c) => c.get(m.fn)), then = figures.slice(0, first);
  return finish("series", config, timeCats(starts, bucket, ctx), segs.length ? segs.map(({ g }) => ({ key: g.key, label: g.label, ...(g.color ? { color: g.color } : {}) })) : ONE, segs.length ? segs.map((s) => s.cells) : [all.slice(first)],
    starts.length ? figures[figures.length - 1] : null, m, {
      incompleteLast: !!starts.length && isLive(starts[starts.length - 1], bucket, ctx) && stop > t,
      ...(p ? { previous: starts.map((_, i) => then[i] ?? null), previousTotal: then[then.length - 1] ?? null } : {}),
    });
}

// ---------- stages ----------
interface Stages { attr: Attribute; options: NonNullable<Attribute["config"]["options"]> }
function stagesOf(config: ReportConfig, rows: Row[], ctx: EvalCtx, defaults: "path" | "open" | "won"): Stages | null {
  const attr = statusOf(config, ctx.attrs, rows[0]?.record.objectId);
  if (!attr) return null;
  const all = attr.config.options ?? [], live = all.filter((o) => !o.archived);
  if (config.stages?.length) return { attr, options: config.stages.map((id) => all.find((o) => o.id === id)).filter((o): o is NonNullable<typeof o> => !!o) };
  const picked = defaults === "path" ? live.filter((o) => o.outcome !== "lost") : defaults === "open" ? live.filter((o) => o.outcome !== "won" && o.outcome !== "lost") : live.filter((o) => o.outcome === "won");
  return { attr, options: picked.length ? picked : live };
}
const optionCats = (s: Stages): Cat[] => s.options.map((o) => ({ key: o.id, label: o.title, color: o.color }));
const nothing = (config: ReportConfig, kind: ReportResult["kind"], m: Measure): ReportResult => finish(kind, config, [], ONE, [[]], null, m);

function funnel(config: ReportConfig, rows: Row[], index: ChangeIndex, ctx: EvalCtx): ReportResult {
  const m = measureOf(config.metric, ctx), st = stagesOf(config, rows, ctx, "path");
  if (!st || !st.options.length) return nothing(config, "funnel", m);
  const at = new Map(st.options.map((o, i) => [o.id, i])), lost = st.options.map((o) => o.outcome === "lost");
  // the stages each record reached, and when it first came in
  const reached = rows.map((row) => {
    const on = new Set<number>(); let furthest = -1, first = Infinity;
    for (const v of visitsOf(row, st.attr.id, index)) for (const id of v.ids) { const i = at.get(id); if (i === undefined) continue; first = Math.min(first, v.from); on.add(i); if (!lost[i] && i > furthest) furthest = i; }
    for (let i = 0; i < furthest; i++) if (!lost[i]) on.add(i);
    return { row, on, first };
  }).filter((r) => r.on.size);
  const run = (range: AnyRange | null | undefined) => {
    const b = bounds(range, ctx), used = reached.filter((r) => within(r.first, b)), seg = split(used.map((r) => r.row), config.segmentBy ?? config.groupBy, ctx, m, 12), cells = grid(seg.cats.length, st.options.length), all = grid(1, st.options.length)[0];
    for (const r of used) { const v = m.read(r.row), ss = seg.of(r.row); for (const i of r.on) { all[i].add(v, r.row.record.id); for (const s of ss) cells[s][i].add(v, r.row.record.id); } }
    return { seg, cells, all: all.map((c) => c.get(m.fn)) };
  };
  const now = run(config.range), before = periodBefore(config, ctx), then = before ? run(before).all : null;
  const share = (a: number | null, b: number | null) => (a && b ? a / b : 0);
  const conversion = now.all.map((v, i) => {
    let p = i - 1; while (p >= 0 && lost[p]) p--;                      // measured against the stage before, not a lost one
    return { ofFirst: i === 0 ? (v ? 1 : 0) : share(v, now.all[0]), ofPrevious: p < 0 ? (v ? 1 : 0) : share(v, now.all[p]) };
  });
  return finish("funnel", config, optionCats(st), now.seg.cats, now.cells, now.all[0], m, { conversion, ...(then ? { previous: then, previousTotal: then[0] } : {}) });
}

function timeInStage(config: ReportConfig, rows: Row[], index: ChangeIndex, ctx: EvalCtx): ReportResult {
  const stat = config.stat ?? "avg", m: Measure = { fn: stat, read: () => null, format: { type: "duration" } }, st = stagesOf(config, rows, ctx, "open");
  if (!st || !st.options.length) return nothing(config, "categories", m);
  const at = new Map(st.options.map((o, i) => [o.id, i])), t = ctx.now.getTime();
  const run = (range: AnyRange | null | undefined) => {
    const b = bounds(range, ctx);
    const spent = rows.map((row) => {
      const ms: (number | null)[] = st.options.map(() => null);
      for (const v of visitsOf(row, st.attr.id, index)) if (within(v.from, b)) for (const id of v.ids) { const i = at.get(id); if (i !== undefined) ms[i] = (ms[i] ?? 0) + Math.max(0, (v.to ?? t) - v.from); }
      return { row, ms };
    }).filter((r) => r.ms.some((x) => x !== null));
    const seg = split(spent.map((r) => r.row), config.segmentBy ?? config.groupBy, ctx, { ...m, fn: "count", read: () => 1 }, 12), cells = grid(seg.cats.length, st.options.length), all = grid(1, st.options.length)[0], whole = new Cell();
    for (const r of spent) { const ss = seg.of(r.row); whole.add(r.ms.reduce<number>((s, x) => s + (x ?? 0), 0), r.row.record.id); r.ms.forEach((x, i) => { if (x === null) return; all[i].add(x, r.row.record.id); for (const s of ss) cells[s][i].add(x, r.row.record.id); }); }
    return { seg, cells, all: all.map((c) => c.get(stat)), whole: whole.get(stat) };
  };
  const now = run(config.range), before = periodBefore(config, ctx), then = before ? run(before) : null;
  return finish("categories", config, optionCats(st), now.seg.cats, now.cells, now.whole, m, then ? { previous: then.all, previousTotal: then.whole } : {});
}

function stageChanged(config: ReportConfig, rows: Row[], index: ChangeIndex, ctx: EvalCtx): ReportResult {
  const m = measureOf(config.metric, ctx), st = stagesOf(config, rows, ctx, "won"), one = config.chart === "number";
  const byTime = !one && (!config.groupBy || !columnInfo(config.groupBy, ctx) || dateKind(config.groupBy, ctx)), kind = one ? "number" : byTime ? "series" : "categories";
  if (!st || !st.options.length) return nothing(config, kind, m);
  const at = new Map(st.options.map((o, i) => [o.id, i]));
  // every arrival in the stages asked about
  const came = rows.map((row) => ({ row, in: arrivals(visitsOf(row, st.attr.id, index), st.attr).flatMap((v) => v.ids.filter((id) => at.has(id)).map((id) => ({ stage: at.get(id)!, t: v.from }))) })).filter((r) => r.in.length);
  const dated = came.map((r): Dated => [r.row, r.in.map((x) => x.t)]), before = byTime ? null : periodBefore(config, ctx), prior = before ? during(dated, before, ctx) : null;
  if (one) return oneNumber(config, during(dated, config.range, ctx), prior, m, ctx);
  const bucket = config.bucket ?? "month", span = byTime ? spanOf(closed(config.range, dated, true, ctx), bucket, ctx) : null, b = bounds(config.range, ctx);
  const where = came.map((r) => ({ row: r.row, in: r.in.map((x) => ({ stage: x.stage, i: span ? span.at(x.t) : within(x.t, b) ? 0 : -1 })).filter((x) => x.i >= 0) })).filter((r) => r.in.length), used = where.map((r) => r.row);
  const byStage = !config.segmentBy && st.options.length > 1, seg = split(used, config.segmentBy, ctx, m, 12), segs = byStage ? optionCats(st) : seg.cats;
  const cat = span ? null : split(used, config.groupBy, ctx, m, 50), cats = span ? timeCats(span.starts, bucket, ctx) : cat!.cats, cells = grid(segs.length, cats.length);
  for (const r of where) {
    const v = m.read(r.row), ss = byStage ? null : seg.of(r.row), cs = cat?.of(r.row), done = new Set<number>();
    for (const x of r.in) for (const c of cs ?? [x.i]) for (const s of ss ?? [x.stage]) { const k = s * 10_000 + c; if (!done.has(k)) { done.add(k); cells[s][c].add(v, r.row.record.id); } }     // once per point, however often it came back
  }
  const total = totalOf(used, m).get(m.fn);
  if (span) return finish("series", config, cats, segs, cells, total, m, { ...earlier(config, dated, span, m), incompleteLast: span.live });
  return finish("categories", config, cats, segs, cells, total, m, prior ? { previous: byCategory(prior, cat!, m), previousTotal: totalOf(prior, m).get(m.fn) } : {});
}

/** Works a report out. `rows` are all of its source's rows; `changes` the history historyNeeded() asks for. */
export function runReport(report: Pick<Report, "type" | "config">, data: { rows: Row[]; changes: Change[] }, ctx: EvalCtx): ReportResult {
  const { config } = report, history = data.changes.length ? historyIndex(data.changes, ctx.now) : null;
  // the caller's context, with its history filled in where it has none (its own methods and getters stay reachable)
  const x: EvalCtx = history ? Object.assign(Object.create(ctx) as EvalCtx, ctx.was ? {} : { was: history.was }, ctx.stageSince ? {} : { stageSince: history.stageSince }, ctx.stageTime ? {} : { stageTime: history.stageTime }) : ctx;
  if (report.type === "historical") return historical(config, data.rows, data.changes, x);
  const rows = filterRows(data.rows, config.filter, x);
  if (report.type === "insight") return insight(config, rows, x);
  const index = indexChanges(data.changes);
  return report.type === "funnel" ? funnel(config, rows, index, x) : report.type === "time_in_stage" ? timeInStage(config, rows, index, x) : stageChanged(config, rows, index, x);
}

// ---------- a report as its dashboard shows it ----------
/** what a card's settings add to the engine's that matters here (src/crm/views/reports/config.ts) */
type Shown = ReportConfig & { activity?: boolean; share?: FilterGroup | null; who?: Id };
/** Is its figure an amount, so many or so much? A share, an average or a length of time isn't: a target for one holds over any period, for anybody. */
const isAmount = (type: ReportType, c: Shown) => type !== "time_in_stage" && !c.share && (c.metric.fn === "count" || c.metric.fn === "sum");
/** Can the period before this one be worked out? */
export const canCompare = (r: AnyRange | null | undefined): boolean => !!r && (isRelative(r) ? r.dir !== "next" : !!(r.from && r.to));
/** A report over another period. How things stand now, and what's ahead, keep their own. A chart by time keeps its own bars while they
 *  suit the new period; and a target for what its own period comes to says nothing of another, so it goes, unless it's for each bar. */
export function overPeriod<C extends Shown>(type: ReportType, c: C, range: AnyRange | null | undefined): C {
  if (!range || !c.range || isAhead(c.range) || samePeriod(range, c.range)) return c;
  const bucket = c.bucket && bucketFor(range, c.bucket), each = type === "historical" || (!!bucket && bucket === c.bucket && c.chart !== "number");
  return { ...c, range, ...(bucket ? { bucket } : {}), ...(canCompare(range) ? {} : { compare: false }), ...(typeof c.target === "number" && isAmount(type, c) && !each ? { target: null } : {}) };
}
/** One person's side of a report: only what's theirs, by the column that says whose a record is. A target for what everyone adds up to isn't
 *  one for them, unless the chart has a bar for each person. */
export function onlyTheirs<C extends Shown>(type: ReportType, c: C, who: Id, owner: ColumnRef | null | undefined): C {
  if (!owner) return c;
  const mine: FilterGroup = { join: "and", items: [{ col: owner, op: "any_of", value: [who] }] }, each = c.chart !== "number" && c.groupBy?.attr === owner.attr && !c.groupBy.via?.length;
  return { ...c, ...(c.activity ? { who } : { filter: c.filter ? { join: "and", items: [c.filter, mine] } : mine }), ...(typeof c.target === "number" && isAmount(type, c) && !each ? { target: null } : {}) };
}

// ---------- emails, meetings and calls ----------
/** Columns of our own: a report of activity goes by these, and the last is how many a row stands for. */
export const ACT = { user: "act:user", kind: "act:kind", at: "act:at", direction: "act:direction", count: "act:count" } as const;
const own = (id: string, title: string, type: Attribute["type"], options?: [id: string, title: string, color: string][]): Attribute => ({
  id, workspaceId: "", objectId: "act", listId: null, slug: id.replace(":", "_"), title, description: "", type, config: options ? { options: options.map(([id, title, color]) => ({ id, title, color })) } as Attribute["config"] : {},
  multi: false, required: false, unique: false, system: true, archived: false, defaultValue: null, position: 0,
});
export const ACTIVITY_ATTRS: Attribute[] = [
  own(ACT.user, "Teammate", "user"), own(ACT.at, "When", "timestamp"), own(ACT.count, "activities", "number"),
  own(ACT.kind, "Kind", "select", [["email", "Emails", "blue"], ["meeting", "Meetings", "violet"], ["call", "Calls", "green"], ["other", "Other activity", "grey"]]),
  own(ACT.direction, "Direction", "select", [["in", "Received", "teal"], ["out", "Sent", "blue"]]),
];
/** `who`: only this person's (the dashboard's own choice) */
type ActivityConfig = ReportConfig & { who?: Id | null };
const partOf = (by: ActivityAsk["by"]) => by.find((b): b is Bucket => b !== "user" && b !== "kind" && b !== "direction");

/** What to ask the database: for the report's period and, with `compare`, for the one before (one figure a bar, so without the split).
 *  Counted by the bar and not by the day, the answer stays short however many there are. */
export function activityAsks(config: ActivityConfig, ctx: Pick<EvalCtx, "now" | "tz">): ActivityAsk[] {
  const { range } = config, one = config.chart === "number", bucket = config.bucket ?? "month";
  const group = one ? null : config.groupBy ?? config.segmentBy ?? null, segment = !one && config.groupBy ? config.segmentBy ?? null : null, byTime = group?.attr === ACT.at;
  const part: Record<string, ActivityAsk["by"][number]> = { [ACT.user]: "user", [ACT.kind]: "kind", [ACT.direction]: "direction", [ACT.at]: byTime ? bucket : "day" };
  const ask = (cols: (ColumnRef | null)[], from: IsoDate | null, to: IsoDate | null): ActivityAsk => ({ by: [...new Set(cols.flatMap((c) => part[c?.attr ?? ""] ?? []))], from, to, ...(config.who ? { users: [config.who] } : {}) });
  if (!range) return [ask([group, segment], null, null)];
  const d = rangeDays(range, ctx.now, ctx.tz), starts = byTime ? bucketsIn(range, bucket, ctx.now, ctx.tz) : [];
  // from the first bar shown, which "last 12 months" has after the period's own start and "next 6 months" before it (spanOf)
  const now = ask([group, segment], starts.length && (starts[0] > d.from! || (isAhead(range) && fitsWhole(range, bucket))) ? starts[0] : d.from, d.to);
  const p = !config.compare ? null : byTime ? bucketsBefore(range, starts, bucket, ctx) : previousRange(range, ctx.now, ctx.tz);
  return p ? [now, ask([group], p.from, byTime ? addDays(p.to, -1) : p.to)] : [now];
}
/** A report of emails, meetings and calls, from the answers to activityAsks: each is so many of them, on the first day of its bar that's in the period.
 *  Its recordIds name answers, not records: activityBehind says which they are. */
export function runActivity(config: ActivityConfig, answers: ActivityCount[][], ctx: EvalCtx): ReportResult {
  const rows = activityAsks(config, ctx).flatMap((ask, k) => (answers[k] ?? []).map((c, i): Row => {
    const day = c.day && !(ask.from && ask.from > c.day) ? c.day : ask.from ?? ask.to ?? localDay(ctx.now, ctx.tz), at = dayStart(day, ctx.tz).toISOString();
    const values = { [ACT.user]: c.userId, [ACT.kind]: c.kind, [ACT.direction]: c.direction, [ACT.at]: at, [ACT.count]: c.n };
    return { entry: null, record: { id: `${k}:${i}`, workspaceId: "", objectId: "act", name: "", values, comms: null, logoUrl: null, createdAt: at, createdBy: c.userId, createdSource: "system", updatedAt: at } };
  }));
  const x: EvalCtx = Object.assign(Object.create(ctx) as EvalCtx, { attrs: new Map([...ctx.attrs, ...ACTIVITY_ATTRS.map((a) => [a.id, a] as const)]) });
  return runReport({ type: "insight", config: { ...config, filter: null, metric: { fn: "sum", col: { attr: ACT.count } } } }, { rows, changes: [] }, x);
}
/** Which of them are behind a value of that report, given its recordIds: ask for the records they were with. */
export function activityBehind(config: ActivityConfig, answers: ActivityCount[][], ids: Id[], ctx: Pick<EvalCtx, "now" | "tz">): ActivityPick {
  const [ask] = activityAsks(config, ctx), got = ids.flatMap((id) => (id.startsWith("0:") ? answers[0]?.[Number(id.slice(2))] ?? [] : [])), part = partOf(ask.by);
  const days = part ? got.flatMap((c) => c.day ?? []).sort() : [], first = days[0], last = days.length ? addDays(nextBucket(days[days.length - 1], part!), -1) : null;
  const some = (by: "user" | "kind" | "direction", of: (c: ActivityCount) => string | null) => (ask.by.includes(by) ? [...new Set(got.map((c) => of(c) ?? ""))] : undefined);
  const users = some("user", (c) => c.userId) ?? ask.users, kinds = some("kind", (c) => c.kind), directions = some("direction", (c) => c.direction);
  return { from: first && !(ask.from && ask.from > first) ? first : ask.from, to: last && !(ask.to && ask.to < last) ? last : ask.to, ...(users ? { users } : {}), ...(kinds ? { kinds } : {}), ...(directions ? { directions } : {}) };
}
