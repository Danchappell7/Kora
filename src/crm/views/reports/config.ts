/* ============================================================
   KANBO CRM — what a report can be asked, in words: the periods, the
   chart types, the measures, and the names they give themselves.
   A card's config is ReportConfig plus four optional extras the page
   works out itself (run.ts); a reader that doesn't know them still
   gets a sensible report.
   ============================================================ */
import type {
  AskContext, Attribute, AttrOption, ColumnRef, FilterGroup, Id, Report, ReportConfig, ReportType,
} from "../../../../supabase/functions/_shared/crm/types";
import { sinceOf } from "../../../../supabase/functions/_shared/crm/types";
import { ACT, canCompare, onlyTheirs, overPeriod } from "../../../../supabase/functions/_shared/crm/report";
import { bucketFor, fitsWhole, isRelative } from "../../../../supabase/functions/_shared/crm/time";
import type { Crm, Src } from "../../contracts";
import type { IconName } from "../../../data/types";

export type Range = NonNullable<ReportConfig["range"]>;
export type Bucket = NonNullable<ReportConfig["bucket"]>;
export type ChartKind = ReportConfig["chart"];

export interface CardConfig extends ReportConfig {
  /** emails, meetings and calls instead of records */
  activity?: boolean;
  /** the share of records that also match this, as a percentage ("Won, of those closed") */
  share?: FilterGroup | null;
  /** the metric's value times a chance per stage: a forecast */
  weights?: { status: Id; pct: Record<string, number> } | null;
  /** how long from being added to reaching one of these stages */
  reach?: { status: Id; options: string[] } | null;
  /** made from a template that means to be measured against something: the card offers "Set a target" */
  wantsTarget?: boolean;
  /** never saved: only this person's emails, meetings and calls (the dashboard's own choice) */
  who?: Id;
}
export type Draft = Pick<Report, "name" | "type" | "layout"> & { id?: Id; config: CardConfig };

/* ---------------- two people changing one report ---------------- */
const plain = (v: unknown): unknown => (Array.isArray(v) ? v.map(plain) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).filter(([, x]) => x != null).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, plain(x)])) : v);
const alike = (a: unknown, b: unknown): boolean => JSON.stringify(plain(a) ?? null) === JSON.stringify(plain(b) ?? null);
type Made = Pick<Draft, "name" | "type" | "config">;
/** What to save when somebody changes a report that may have been changed since they opened it. What they left alone stays as it is now.
 *  Two people's settings for one chart can't be mixed, so when both changed those it says so (`clash`) rather than choosing. */
export function onReport(was: Made, mine: Made, now: Made): Made & { clash: boolean } {
  const set = (a: Made, b: Made) => a.type !== b.type || !alike(a.config, b.config), changed = set(was, mine), theirs = set(was, now);
  return {
    name: mine.name === was.name ? now.name : mine.name,
    type: changed ? mine.type : now.type, config: changed ? mine.config : now.config,
    clash: (changed && theirs && set(mine, now)) || (mine.name !== was.name && now.name !== was.name && mine.name !== now.name),
  };
}
/** One setting changed from a card's own menu, put on the report as it is now. */
export const withChanged = (was: CardConfig, mine: CardConfig, now: CardConfig): CardConfig =>
  ({ ...now, ...Object.fromEntries([...new Set([...Object.keys(was), ...Object.keys(mine)])].filter((k) => !alike(was[k as keyof CardConfig], mine[k as keyof CardConfig])).map((k) => [k, mine[k as keyof CardConfig]])) });

/** Columns the page makes up for a report (never stored on a record). */
export const REACHED = "kcg:reached", CYCLE = "kcg:cycle", WEIGHTED = "kcg:weighted";
export { ACT, bucketFor, canCompare };

/* ---------------- types and charts ---------------- */
export const TYPES: { type: ReportType; label: string; icon: IconName; about: string }[] = [
  { type: "insight", label: "Insight", icon: "chart", about: "Count or add up records as they are now, grouped how you like." },
  { type: "historical", label: "Over time", icon: "trendingUp", about: "How a number stood at the end of each week or month." },
  { type: "funnel", label: "Funnel", icon: "filter", about: "How many records reach each stage, and how many go on." },
  { type: "time_in_stage", label: "Time in stage", icon: "hourglass", about: "How long records spend in each stage." },
  { type: "stage_changed", label: "Stage changes", icon: "board", about: "How many records moved into a stage, and when." },
];
export const typeInfo = (t: ReportType) => TYPES.find((x) => x.type === t) ?? TYPES[0];
export const usesStatus = (t: ReportType) => t === "funnel" || t === "time_in_stage" || t === "stage_changed";

export const CHARTS: Record<ChartKind, { label: string; icon: IconName }> = {
  bar: { label: "Bars", icon: "chart" }, stacked: { label: "Stacked bars", icon: "layers" }, line: { label: "Line", icon: "trendingUp" },
  pie: { label: "Donut", icon: "circle" }, number: { label: "Number", icon: "target" }, table: { label: "Table", icon: "grid" },
  funnel: { label: "Funnel", icon: "filter" }, map: { label: "Places", icon: "flag" },
};

const typeOf = (crm: Crm, col: ColumnRef | null | undefined) => {
  if (!col) return null;
  if (col.attr === "$created_at" || col.attr === "$updated_at" || col.attr === "$entry_created_at" || col.attr === REACHED || col.attr === ACT.at) return "timestamp";
  if (col.attr === "$created_by" || col.attr === "$entry_created_by" || col.attr === ACT.user) return "user";
  if (col.attr === ACT.kind || col.attr === ACT.direction) return "select";
  return crm.attr(col.attr)?.type ?? null;
};
export const isDateCol = (crm: Crm, col: ColumnRef | null | undefined) => {
  const t = typeOf(crm, col);
  if (t === "formula") { const out = crm.attr(col!.attr)?.config.output; return out === "date" || out === "timestamp"; }
  return t === "date" || t === "timestamp" || t === "interaction";
};
export const isPlaceCol = (crm: Crm, col: ColumnRef | null | undefined) => typeOf(crm, col) === "location";

/** The charts that can show this report honestly. */
export function chartsFor(crm: Crm, type: ReportType, c: CardConfig): ChartKind[] {
  if (type === "funnel") return ["funnel", "table"];
  if (type === "time_in_stage") return c.segmentBy ? ["bar", "table"] : ["bar", "number", "table"];
  if (type === "historical") return c.segmentBy ? ["line", "stacked", "table"] : ["line", "bar", "number", "table"];
  const grouped = !!c.groupBy || type === "stage_changed";
  if (!grouped) return ["number", "table"];
  const add = !c.share && !c.reach && (c.metric.fn === "count" || c.metric.fn === "sum");
  const time = type === "stage_changed" ? !c.groupBy : isDateCol(crm, c.groupBy);
  // several stages at once are a split of their own
  if (type === "stage_changed" && !c.segmentBy && (c.stages?.length ?? 0) > 1) return [...(add ? ["stacked" as const] : []), "bar", ...(time ? ["line" as const] : []), "number", "table"];
  if (c.segmentBy) return [...(add ? ["stacked" as const] : []), "bar", ...(time ? ["line" as const] : []), "table"];
  return ["bar", ...(time ? ["line" as const] : []), ...(isPlaceCol(crm, c.groupBy) ? ["map" as const] : []), ...(add && !time ? ["pie" as const] : []), "number", "table"];
}

/* ---------------- periods ---------------- */
export const PERIODS: { id: string; label: string; range: Range | undefined }[] = [
  { id: "all", label: "All time", range: undefined },
  { id: "this-week", label: "This week", range: { unit: "week", n: 1, dir: "this" } },
  { id: "this-month", label: "This month", range: { unit: "month", n: 1, dir: "this" } },
  { id: "this-quarter", label: "This quarter", range: { unit: "quarter", n: 1, dir: "this" } },
  { id: "this-year", label: "This year", range: { unit: "year", n: 1, dir: "this" } },
  { id: "last-week", label: "Last week", range: { unit: "week", n: 1, dir: "previous" } },
  { id: "last-month", label: "Last month", range: { unit: "month", n: 1, dir: "previous" } },
  { id: "last-quarter", label: "Last quarter", range: { unit: "quarter", n: 1, dir: "previous" } },
  { id: "last-year", label: "Last year", range: { unit: "year", n: 1, dir: "previous" } },
  { id: "last-7d", label: "Last 7 days", range: { unit: "day", n: 7, dir: "last" } },
  { id: "last-30d", label: "Last 30 days", range: { unit: "day", n: 30, dir: "last" } },
  { id: "last-12w", label: "Last 12 weeks", range: { unit: "week", n: 12, dir: "last" } },
  { id: "last-3m", label: "Last 3 months", range: { unit: "month", n: 3, dir: "last" } },
  { id: "last-6m", label: "Last 6 months", range: { unit: "month", n: 6, dir: "last" } },
  { id: "last-12m", label: "Last 12 months", range: { unit: "month", n: 12, dir: "last" } },
  { id: "next-3m", label: "Next 3 months", range: { unit: "month", n: 3, dir: "next" } },
  { id: "next-6m", label: "Next 6 months", range: { unit: "month", n: 6, dir: "next" } },
];
export function periodId(r: Range | undefined): string {
  if (!r) return "all";
  if (!isRelative(r)) return "custom";
  return PERIODS.find((p) => p.range && isRelative(p.range) && p.range.unit === r.unit && p.range.dir === r.dir && (r.dir === "this" || p.range.n === r.n))?.id ?? "custom-relative";
}
const day = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
export function periodLabel(r: Range | undefined): string {
  if (!r) return "All time";
  if (isRelative(r)) {
    const known = PERIODS.find((p) => p.id === periodId(r));
    if (known) return known.label;
    if (r.dir === "this") return r.unit === "day" ? "Today" : `This ${r.unit}`;
    if (r.dir === "previous" && r.n === 1) return r.unit === "day" ? "Yesterday" : `Last ${r.unit}`;
    return `${r.dir === "next" ? "Next" : "Last"} ${r.n} ${r.dir === "previous" ? "whole " : ""}${r.unit}${r.n === 1 ? "" : "s"}`;
  }
  if (r.from && r.to) return `${day(r.from)} to ${day(r.to)}`;
  return r.from ? `Since ${day(r.from)}` : r.to ? `Until ${day(r.to)}` : "All time";
}
/** "Last 12 months" by month is twelve whole bars, this month and the eleven before. As one figure it's twelve months to the
 *  day. The two can differ by a few records, so a chart of whole bars says which it is. */
const wholeBars = ({ chart, range, bucket = "month" }: CardConfig) => chart !== "number" && !!range && fitsWhole(range, bucket) && (range.dir === "last" || range.dir === "next");
/** What the period is about, which isn't the same for every kind of report. */
export function periodHint(crm: Crm, type: ReportType, c: CardConfig): string {
  if (!c.range && type !== "historical") return "";
  const noun = nounOf(crm, c)[1], cap = (x: string) => x.charAt(0).toUpperCase() + x.slice(1);
  if (c.activity) return "Emails, meetings and calls that happened in it.";
  switch (type) {
    case "historical": return `How things stood at the end of each ${c.bucket ?? "month"}.`;
    case "funnel": return `${cap(noun)} that came into the first of these stages in it, and how far they've got since.`;
    case "time_in_stage": return "Counts each stay in a stage that began in it.";
    case "stage_changed": return `${cap(noun)} that moved in it. One reopened since isn't counted as won or lost.`;
    default:
      if (c.reach && (!c.groupBy || c.groupBy.attr === REACHED)) return `${cap(noun)} that got there in it.`;
      if (c.groupBy && isDateCol(crm, c.groupBy)) return `By ${columnTitle(crm, c.groupBy).toLowerCase() === "created" ? "when each was added" : `“${columnTitle(crm, c.groupBy)}”`}.`;
      return c.source.listId ? "By when each was added to the list." : `By when each was added. To see what was won in a period, use Stage changes.`;
  }
}
/** "the month before", said after a figure. */
export function beforeLabel(r: Range | undefined): string {
  if (r && isRelative(r)) return r.n === 1 || r.dir === "this" ? `the ${r.unit} before` : `the ${r.n} ${r.unit}s before`;
  return "the period before";
}
export const BUCKETS: Bucket[] = ["day", "week", "month", "quarter", "year"];

/** A report under the dashboard's own period. */
export const effective = (type: ReportType, c: CardConfig, range: Range | null | undefined): CardConfig => overPeriod(type, c, range);
/** The dashboard narrowed to one person. */
export interface Person { id: Id; name: string }
/** Whose a record is: the list's own owner, then the object's, else the first person on it. Null when nobody is. */
export function ownerColumn(crm: Crm, c: CardConfig): ColumnRef | null {
  if (c.activity) return { attr: ACT.user };
  const people = attrsFor(crm, c).filter((a) => a.type === "user" && !a.archived);
  const a = people.find((x) => /(^|_)owner$/.test(x.slug) || /\bowner$/i.test(x.title)) ?? people[0];
  return a ? { attr: a.id } : null;
}
/** A report for one person. One with nobody on its records stays as it is. */
export const forPerson = (type: ReportType, c: CardConfig, person: Person | null | undefined, col: ColumnRef | null): CardConfig => (person ? onlyTheirs(type, c, person.id, col) : c);
/** Both: the report as its card shows it. */
export const asShown = (crm: Crm, r: { type: ReportType; config: CardConfig }, range: Range | null | undefined, person: Person | null | undefined): CardConfig =>
  forPerson(r.type, effective(r.type, r.config, range), person, person ? ownerColumn(crm, r.config) : null);
/** What Ask is told a question is about: the report, over the dashboard's own period and one person's side of it when it's showing those. */
export const askAboutReport = (reportId: Id, range?: Range | null, person?: Person | null): AskContext => ({ page: "reports", reportId, ...(range ? { range } : {}), ...(person ? { who: person.id } : {}) });
/** What a target is typed in: days for time, points for a share, else the number itself. */
export function targetUnit(type: ReportType, c: CardConfig): { hint: string; factor: number } {
  if (type === "time_in_stage" || (c.reach && c.metric.fn !== "count")) return { hint: "In days.", factor: 86_400_000 };
  if (c.share) return { hint: "As a percentage.", factor: 1 };
  return { hint: "", factor: 1 };
}

/* ---------------- the model, as reports see it ---------------- */
export const srcOf = (c: Pick<CardConfig, "source">): Src | null => (c.source.listId ? { listId: c.source.listId } : c.source.objectId ? { objectId: c.source.objectId } : null);
export function objectOf(crm: Crm, c: Pick<CardConfig, "source">) {
  const id = c.source.objectId ?? (c.source.listId ? crm.list(c.source.listId)?.objectId : undefined);
  return id ? crm.object(id) : undefined;
}
/** The object's attributes and, for a list, the list's own. */
export function attrsFor(crm: Crm, c: Pick<CardConfig, "source">): Attribute[] {
  const o = objectOf(crm, c);
  const own = o ? crm.attrsOf({ objectId: o.id }) : [];
  return c.source.listId ? [...crm.attrsOf({ listId: c.source.listId }), ...own] : own;
}
/** What a report counts until someone picks: the engine's own defaults, shown as they are. */
export function usualStages(attr: Attribute | undefined, type: ReportType): string[] {
  const all = liveOptions(attr), of = (keep: (o: AttrOption) => boolean) => { const got = all.filter(keep); return (got.length ? got : all).map((o) => o.id); };
  return type === "funnel" ? of((o) => o.outcome !== "lost") : type === "stage_changed" ? of((o) => o.outcome === "won") : of((o) => o.outcome !== "won" && o.outcome !== "lost");
}
export const statusesOf = (crm: Crm, c: Pick<CardConfig, "source">) => attrsFor(crm, c).filter((a) => a.type === "status");
export const liveOptions = (a: Attribute | undefined): AttrOption[] => (a?.config.options ?? []).filter((o) => !o.archived);

/** Chances for a forecast until someone sets their own: even steps up to the last open stage, won 100, lost 0. */
export function defaultWeights(a: Attribute | undefined): Record<string, number> {
  const options = liveOptions(a);
  const open = options.filter((o) => (o.outcome ?? "open") === "open");
  return Object.fromEntries(options.map((o) => [o.id, o.outcome === "won" ? 100 : o.outcome === "lost" ? 0 : Math.round(((open.indexOf(o) + 1) / (open.length + 1)) * 20) * 5]));
}

/* ---------------- names ---------------- */
const PSEUDO_TITLES: Record<string, string> = {
  $name: "Name", $created_at: "Created", $created_by: "Created by", $updated_at: "Last changed", $entry_created_at: "Added to list", $entry_created_by: "Added by",
  $lists: "Lists", $next_task: "Next task", $record_id: "Record ID",
  [REACHED]: "When it got there", [ACT.user]: "Teammate", [ACT.kind]: "Kind", [ACT.at]: "When", [ACT.direction]: "Direction",
};
export function columnTitle(crm: Crm, col: ColumnRef | null | undefined): string {
  if (!col) return "";
  const timed = sinceOf(col.attr), name = crm.attr(timed ?? col.attr)?.title;
  const own = PSEUDO_TITLES[col.attr] ?? (timed && name ? `Time in ${low(name)}` : name) ?? "A deleted attribute";
  const path = (col.via ?? []).map((id) => crm.attr(id)?.title ?? "?");
  return [...path, own].join(" › ");
}
export const low = (s: string) => (/^[A-Z][a-z]/.test(s) ? s.charAt(0).toLowerCase() + s.slice(1) : s);

/** What it counts can't be found. Only an owner or admin can be sure it's been deleted: for anyone else it may just not be shared with them. */
export const sourceGone = (crm: Crm, c: CardConfig): false | "deleted" | "unseen" =>
  (objectOf(crm, c) && (!c.source.listId || crm.list(c.source.listId)) ? false : crm.isAdmin ? "deleted" : "unseen");
export function sourceLabel(crm: Crm, c: CardConfig): string {
  if (c.activity) return "Emails, meetings and calls";
  if (c.source.listId) return crm.list(c.source.listId)?.name ?? (crm.isAdmin ? "A deleted list" : "Not shared with you");
  return crm.object(c.source.objectId ?? "")?.plural ?? (crm.isAdmin ? "A deleted object" : "Not shared with you");
}
/** What the numbers are: "Deals", "Total value", "Average value". */
export function measureLabel(crm: Crm, type: ReportType, c: CardConfig): string {
  if (type === "time_in_stage") return { avg: "Average time", max: "Longest time", min: "Shortest time" }[c.stat ?? "avg"];
  if (c.reach) return { count: "Reached", sum: "Total time", avg: "Average time", min: "Shortest time", max: "Longest time" }[c.metric.fn];
  if (c.share) return "Share";
  if (c.activity) return "Activities";
  if (c.metric.fn === "count" || !c.metric.col) return sourceLabel(crm, c);
  const t = columnTitle(crm, c.metric.col);
  if (c.weights) return `Weighted ${low(t)}`;
  return `${{ sum: "Total", avg: "Average", min: "Lowest", max: "Highest" }[c.metric.fn]} ${low(t)}`;
}
/** The name a report gives itself until someone types one. */
export function suggestName(crm: Crm, type: ReportType, c: CardConfig): string {
  const status = c.status ? crm.attr(c.status) : undefined;
  const names = (ids: string[] | undefined) => liveOptions(status).filter((o) => ids?.includes(o.id)).map((o) => o.title);
  const what = measureLabel(crm, type, c);
  const split = c.segmentBy ? ` by ${low(columnTitle(crm, c.segmentBy))}` : "";
  if (type === "funnel") return `${sourceLabel(crm, c)} funnel${split}`;
  if (type === "time_in_stage") return `Time in ${low(status?.title ?? "stage")}${split}`;
  if (type === "stage_changed") {
    const to = names(c.stages ?? usualStages(status, type)), money = c.metric.fn !== "count" ? `${what} of ${low(sourceLabel(crm, c))}` : sourceLabel(crm, c);
    return `${money} moved to ${to.length && to.length <= 2 ? to.join(" or ") : `a new ${low(status?.title ?? "stage")}`}${c.groupBy ? ` by ${low(columnTitle(crm, c.groupBy))}` : split}`;
  }
  const by = c.groupBy ? (isDateCol(crm, c.groupBy) ? `by ${c.bucket ?? "month"}` : `by ${low(columnTitle(crm, c.groupBy))}`) : "";
  const and = c.segmentBy ? ` and ${low(columnTitle(crm, c.segmentBy))}` : "";
  if (type === "historical") return `${what} over time${c.segmentBy ? ` by ${low(columnTitle(crm, c.segmentBy))}` : ""}`;
  return `${what}${by ? ` ${by}` : ""}${and}`;
}
const UNIT = "(?:day|week|month|quarter|year)s?", WHEN = `(?:(?:this|last|past|previous|next|current)\\s+(?:(?:\\d+|three|six|twelve)\\s+)?(?:(?:calendar|whole|full)\\s+)?${UNIT}|year[\\s-]to[\\s-]date|ytd|today|yesterday)`;
const NAMED_FIRST = new RegExp(`^${WHEN}(?:['’]s?)?\\s+`, "i"), NAMED = new RegExp(`\\s*(?:[,:·|–-]\\s*|\\()?\\b(?:(?:in|over|for|from|during)\\s+)?(?:the\\s+)?${WHEN}\\)?(?=\\s*$|\\s+(?:by|per|each|and|with)\\b)`, "i");
const EVERY: Record<Bucket, string> = { day: "daily", week: "weekly", month: "monthly", quarter: "quarterly", year: "yearly" };
/** The name to give a report over a period that isn't its own. "Won this year" over a quarter is "Won", and "Value won by month" in weeks is
 *  "Value won by week". What it's called is left alone. */
export function shownName(crm: Crm, r: { name: string; type: ReportType; config: CardConfig }, shown: CardConfig): string {
  let name = r.name || "Untitled report";
  const own = r.config;
  if (shown.range === own.range) return name;
  if (own.bucket && shown.bucket && shown.bucket !== own.bucket) {
    const like = (was: string, now: string) => (/^[A-Z]/.test(was) ? now.charAt(0).toUpperCase() + now.slice(1) : now);
    name = name.replace(new RegExp(`\\b(by|per|each|every|a) ${own.bucket}\\b`, "i"), (_, w: string) => `${w} ${shown.bucket}`).replace(new RegExp(`\\b${EVERY[own.bucket]}\\b`, "i"), (w) => like(w, EVERY[shown.bucket!]));
  }
  if ((name.match(new RegExp(`\\b${WHEN}\\b`, "gi")) ?? []).length !== 1) return name;            // none to drop, or two set against each other
  const rest = (NAMED_FIRST.test(name) ? name.replace(NAMED_FIRST, "") : name.replace(NAMED, "")).trim();
  return rest ? rest.charAt(0).toUpperCase() + rest.slice(1) : suggestName(crm, r.type, shown);
}
/** The figures a dashboard is known by: its number cards first, then what a chart of amounts adds up to. */
export function headlines<R extends { type: ReportType; config: CardConfig }>(reports: R[], most = 2): R[] {
  const adds = (c: CardConfig) => !c.share && !c.reach && (c.metric.fn === "count" || c.metric.fn === "sum");
  const numbers = reports.filter((r) => r.config.chart === "number"), sums = reports.filter((r) => r.config.chart !== "number" && (r.type === "insight" || r.type === "stage_changed") && adds(r.config));
  const seen = new Set<string>(), chosen = new Set<R>();
  for (const r of [...numbers, ...sums]) {
    // two charts of the same records add up to the same figure
    const c = r.config, key = JSON.stringify([r.type, c.source, c.activity, c.metric, c.filter, c.range, c.share, c.reach, c.weights, c.stages]);
    if (chosen.size < most && !seen.has(key)) { seen.add(key); chosen.add(r); }
  }
  return reports.filter((r) => chosen.has(r));
}
/** What a headline is of. What a chart adds up to isn't what the chart is called: "Companies by category" comes to so many
 *  companies, and "Deals that moved each week" to so many deals that moved. */
export const headlineLabel = (crm: Crm, r: { name: string; type: ReportType; config: CardConfig }): string =>
  (r.config.chart !== "number" && !r.config.filter && (r.type === "stage_changed" || (r.type === "insight" && r.config.metric.fn === "count")) ? suggestName(crm, r.type, { ...r.config, groupBy: null, segmentBy: null }) : r.name || "Untitled report");
/** One quiet line under a report's name: "Deals · Last 12 months". */
export function subtitle(crm: Crm, r: { type: ReportType; config: CardConfig }, person?: Person | null): string {
  const { type, config: c } = r, byTime = type === "stage_changed" ? !c.groupBy : type === "insight" && isDateCol(crm, c.groupBy);
  const label = periodLabel(c.range);
  return [sourceLabel(crm, c), byTime && wholeBars(c) ? label.replace(/^(Last|Next) (\d+) /, "$1 $2 calendar ").replace(/^(Last|Next) 1 calendar (\w+)s?$/, "This $2") : label, ...(person && ownerColumn(crm, c) ? [person.name] : [])].join(" · ");
}
export function nounOf(crm: Crm, c: CardConfig): [string, string] {
  const o = objectOf(crm, c);
  return o && !c.activity ? [low(o.singular), low(o.plural)] : ["record", "records"];
}

export const sameColumn = (a: ColumnRef | null | undefined, b: ColumnRef | null | undefined) => !!a && !!b && a.attr === b.attr && (a.via ?? []).join() === (b.via ?? []).join();
/** The period before is one figure per bar, so beside a split it needs bars that add up to one. */
export const showsBefore = (c: CardConfig) => canCompare(c.range) && (!c.segmentBy || c.chart === "stacked" || c.chart === "table" || c.chart === "funnel");

/* ---------------- keeping a config sound ---------------- */
/** After any change: drop what no longer applies, choose a chart that can show it. */
export function tidy(crm: Crm, type: ReportType, c: CardConfig): CardConfig {
  const next: CardConfig = { ...c };
  if (usesStatus(type)) {
    const statuses = statusesOf(crm, next);
    if (!next.status || !statuses.some((s) => s.id === next.status)) { next.status = statuses[0]?.id; next.stages = undefined; }
    next.activity = undefined; next.share = null; next.weights = null; next.reach = null;
    if (type === "time_in_stage") { next.stat ??= "avg"; next.groupBy = null; next.metric = { fn: "count" }; }
    if (type === "funnel") { next.groupBy = null; next.target = null; }
    if (type === "stage_changed") {
      // by time unless someone asks otherwise; where a record is now isn't where it moved to
      if (next.groupBy && ((next.groupBy.attr === next.status && !next.groupBy.via?.length) || isDateCol(crm, next.groupBy))) next.groupBy = null;
      if (!next.groupBy) next.bucket ??= bucketFor(next.range); else next.bucket = undefined;
    } else next.bucket = undefined;
    if (next.segmentBy && next.segmentBy.attr === next.status && !next.segmentBy.via?.length) next.segmentBy = null;
  }
  if (type === "historical") {
    next.activity = undefined; next.share = null; next.weights = null; next.reach = null; next.groupBy = null;
    next.range ??= { unit: "month", n: 12, dir: "last" };
    next.bucket ??= bucketFor(next.range);
  }
  if (type === "insight") {
    if (next.activity) { next.metric = { fn: "count" }; next.share = null; next.weights = null; next.reach = null; next.filter = null; }
    if (!next.groupBy) next.segmentBy = null;
    if (next.groupBy && isDateCol(crm, next.groupBy)) next.bucket ??= bucketFor(next.range); else next.bucket = undefined;
  }
  // how long it's been in its stage is only known for now, and isn't a sum of money
  if (next.metric.col && sinceOf(next.metric.col.attr) && (type === "historical" || next.weights)) next.metric = { fn: "count" };
  if (next.metric.fn !== "count" && !next.metric.col && !next.reach) next.metric = { fn: "count" };
  if (next.segmentBy && next.groupBy && sameColumn(next.segmentBy, next.groupBy)) next.segmentBy = null;
  if (!canCompare(next.range)) next.compare = false;
  const charts = chartsFor(crm, type, next);
  if (!charts.includes(next.chart)) next.chart = charts[0];
  return next;
}

export function blankReport(crm: Crm): Draft {
  const o = crm.object("deals") ?? crm.objects.find((x) => x.enabled) ?? crm.objects[0];
  const status = o ? crm.attrsOf({ objectId: o.id }).find((a) => a.type === "status") : undefined;
  const config = tidy(crm, "insight", {
    source: { objectId: o?.id }, filter: null, metric: { fn: "count" }, groupBy: status ? { attr: status.id } : { attr: "$created_at" }, chart: "bar",
  });
  return { name: "", type: "insight", config, layout: { w: 1, h: 1, position: 0 } };
}
