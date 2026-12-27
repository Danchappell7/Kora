/* ============================================================
   KANBO CRM — reports ready to use, built from the workspace's real
   model: each looks for what it needs (a status with a "won" stage, an
   amount, an expected close date) and isn't offered when it's missing.
   ============================================================ */
import type { Attribute, CrmObject, FilterGroup, Id } from "../../../../supabase/functions/_shared/crm/types";
import type { Crm } from "../../contracts";
import type { IconName } from "../../../data/types";
import { ACT, defaultWeights, liveOptions, tidy, type CardConfig, type Draft } from "./config";

export interface Template { id: string; label: string; about: string; icon: IconName; make(crm: Crm): Draft | null }

/** The object with a pipeline: Deals, or the first with a status that can be won. */
interface Pipe { object: CrmObject; status: Attribute; open: string[]; won: string[]; lost: string[]; amount?: Attribute; close?: Attribute; attrs: Attribute[] }
export function pipeline(crm: Crm): Pipe | null {
  const objects = [...crm.objects].filter((o) => o.enabled).sort((a, b) => Number(b.slug === "deals") - Number(a.slug === "deals") || a.position - b.position);
  for (const object of objects) {
    const attrs = crm.attrsOf({ objectId: object.id });
    const status = attrs.find((a) => a.type === "status" && liveOptions(a).some((o) => o.outcome === "won"));
    if (!status) continue;
    const by = (x: "open" | "won" | "lost") => liveOptions(status).filter((o) => (o.outcome ?? "open") === x).map((o) => o.id);
    const dates = attrs.filter((a) => a.type === "date");
    return { object, status, attrs, open: by("open"), won: by("won"), lost: by("lost"), amount: attrs.find((a) => a.type === "currency"), close: dates.find((a) => /clos/i.test(`${a.slug} ${a.title}`)) ?? dates[0] };
  }
  return null;
}
const stageIs = (status: Id, ids: string[]): FilterGroup => ({ join: "and", items: [{ col: { attr: status }, op: "any_of", value: ids }] });
const draft = (crm: Crm, name: string, type: Draft["type"], w: 1 | 2 | 3, c: CardConfig): Draft => ({ name, type, config: tidy(crm, type, c), layout: { w, h: 1, position: 0 } });
const withPipe = (f: (crm: Crm, p: Pipe) => Draft | null) => (crm: Crm) => { const p = pipeline(crm); return p ? f(crm, p) : null; };
const money = (p: Pipe): CardConfig["metric"] => (p.amount ? { fn: "sum", col: { attr: p.amount.id } } : { fn: "count" });

export const TEMPLATES: Template[] = [
  { id: "pipeline", label: "Pipeline by stage", about: "What's open now, stage by stage.", icon: "chart",
    make: withPipe((crm, p) => draft(crm, "Pipeline by stage", "insight", 2, { source: { objectId: p.object.id }, filter: stageIs(p.status.id, p.open), metric: money(p), groupBy: { attr: p.status.id }, chart: "bar" })) },
  { id: "win-rate", label: "Win rate", about: "Won, out of everything won or lost.", icon: "target",
    make: withPipe((crm, p) => p.lost.length ? draft(crm, "Win rate", "insight", 1, { source: { objectId: p.object.id }, filter: stageIs(p.status.id, [...p.won, ...p.lost]), share: stageIs(p.status.id, p.won), metric: { fn: "count" }, chart: "number" }) : null) },
  { id: "won", label: "Won per month", about: "What you've won each month, against a target you set.", icon: "trendingUp",
    make: withPipe((crm, p) => draft(crm, "Won per month", "stage_changed", 2, { source: { objectId: p.object.id }, filter: null, metric: money(p), status: p.status.id, stages: p.won, bucket: "month", range: { unit: "month", n: 12, dir: "last" }, chart: "bar", wantsTarget: true })) },
  { id: "cycle", label: "Sales cycle length", about: "How long a win takes, from the day it was added.", icon: "hourglass",
    make: withPipe((crm, p) => draft(crm, "Sales cycle length", "insight", 1, { source: { objectId: p.object.id }, filter: null, reach: { status: p.status.id, options: p.won }, metric: { fn: "avg" }, range: { unit: "month", n: 6, dir: "last" }, compare: true, chart: "number" })) },
  { id: "forecast", label: "Forecast", about: "Open value by expected close, weighted by how likely each stage is to win.", icon: "sun",
    make: withPipe((crm, p) => p.amount ? draft(crm, "Forecast, weighted by stage", "insight", 2, {
      source: { objectId: p.object.id }, filter: stageIs(p.status.id, p.open), metric: { fn: "sum", col: { attr: p.amount.id } }, weights: { status: p.status.id, pct: defaultWeights(p.status) },
      ...(p.close ? { groupBy: { attr: p.close.id }, bucket: "month" as const, range: { unit: "month" as const, n: 6, dir: "next" as const } } : { groupBy: { attr: p.status.id } }), chart: "bar",
    }) : null) },
  { id: "funnel", label: "Stage funnel", about: "How many reach each stage, and where they stop.", icon: "filter",
    make: withPipe((crm, p) => draft(crm, `${p.object.singular} funnel`, "funnel", 1, { source: { objectId: p.object.id }, filter: null, metric: { fn: "count" }, status: p.status.id, stages: [...p.open, ...p.won], chart: "funnel" })) },
  { id: "time-in-stage", label: "Time in each stage", about: "Where things slow down, next to each stage's target.", icon: "clock",
    make: withPipe((crm, p) => draft(crm, "Time in each stage", "time_in_stage", 1, { source: { objectId: p.object.id }, filter: null, metric: { fn: "count" }, status: p.status.id, stages: p.open, stat: "avg", chart: "bar" })) },
  { id: "companies", label: "New companies", about: "Companies added each week.", icon: "briefcase",
    make: (crm) => { const o = crm.object("companies"); return o?.enabled ? draft(crm, `New ${o.plural.toLowerCase()}`, "insight", 1, { source: { objectId: o.id }, filter: null, metric: { fn: "count" }, groupBy: { attr: "$created_at" }, bucket: "week", range: { unit: "week", n: 12, dir: "last" }, chart: "line" }) : null; } },
  { id: "activity", label: "Activity by teammate", about: "Emails, meetings and calls, person by person.", icon: "users",
    make: (crm) => { const o = crm.object("people") ?? crm.object("companies"); return o ? draft(crm, "Activity by teammate", "insight", 2, { source: { objectId: o.id }, activity: true, filter: null, metric: { fn: "count" }, groupBy: { attr: ACT.user }, segmentBy: { attr: ACT.kind }, range: { unit: "day", n: 30, dir: "last" }, chart: "stacked" }) : null; } },
  { id: "lost", label: "Lost reasons", about: "Why the ones that got away did.", icon: "alert",
    make: withPipe((crm, p) => {
      const why = p.attrs.find((a) => (a.type === "select" || a.type === "text") && /(lost|loss|lose|closed).*(reason|why)|(reason|why).*(lost|loss|lose|closed)|^reason$/i.test(`${a.slug} ${a.title}`.replace(/_/g, " ")));
      return why && p.lost.length ? draft(crm, "Lost reasons", "insight", 1, { source: { objectId: p.object.id }, filter: stageIs(p.status.id, p.lost), metric: { fn: "count" }, groupBy: { attr: why.id }, chart: "bar" }) : null;
    }) },
  { id: "owners", label: "Open by owner", about: "Who's carrying what.", icon: "user",
    make: withPipe((crm, p) => { const owner = p.attrs.find((a) => a.type === "user"); return owner ? draft(crm, `${p.object.plural} by owner`, "insight", 1, { source: { objectId: p.object.id }, filter: stageIs(p.status.id, p.open), metric: money(p), groupBy: { attr: owner.id }, chart: "bar" }) : null; }) },
  { id: "places", label: "Where companies are", about: "Your companies by country.", icon: "flag",
    make: (crm) => {
      const o = crm.object("companies"); const at = o && crm.attrsOf({ objectId: o.id }).find((a) => a.type === "location");
      return o?.enabled && at ? draft(crm, "Where companies are", "insight", 1, { source: { objectId: o.id }, filter: null, metric: { fn: "count" }, groupBy: { attr: at.id }, chart: "map" }) : null;
    } },
];

/** One click's worth: the reports a sales team looks at first, in the order they fill the page. */
export function starterReports(crm: Crm): Draft[] {
  return ["pipeline", "win-rate", "won", "cycle", "forecast", "companies", "activity", "lost"]
    .map((id) => TEMPLATES.find((t) => t.id === id)!.make(crm)).filter((d): d is Draft => !!d)
    .map((d, i) => ({ ...d, layout: { ...d.layout, position: i } }));
}
