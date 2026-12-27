/* Ask is given a report's figures by the server (serverReports.ts), and the page works them out for itself (reports/run.ts). Every report the page offers,
   and each of its extras another way round, has to come to the same in both, bar by bar. */
import { render } from "@testing-library/react";
import { beforeAll, describe, expect, it } from "vitest";
import type { Change, Id, Interaction, Row } from "../../../../supabase/functions/_shared/crm/types";
import type { EvalCtx, ReportResult } from "../../../../supabase/functions/_shared/crm/evalTypes";
import { activityAsks, historyIndex } from "../../../../supabase/functions/_shared/crm/report";
import { cardResult, narrowed } from "../../../../supabase/functions/_shared/crm/serverReports";
import type { Crm } from "../../contracts";
import { countActivity } from "../../data/demoWave3";
import { makeTestCrm } from "../../data/testkit";
import type { CardResult } from "../reports/chartMath";
import { ACT, asShown, attrsFor, PERIODS, type CardConfig, type Draft } from "../reports/config";
import { runCard } from "../reports/run";
import { TEMPLATES } from "../reports/templates";

let ctx: EvalCtx, crm: Crm, changes: Change[] = [], interactions: Interaction[] = [];
const rows = new Map<Id, Row[]>();
beforeAll(async () => {
  const t = makeTestCrm(), b = t.backend, byId = new Map<Id, Row["record"]>();
  render(<t.Wrapper><i /></t.Wrapper>);
  crm = t.engine().crm();
  for (const o of crm.objects) { rows.set(o.id, (await b.records(o.id)).map((record) => ({ record, entry: null }))); for (const { record } of rows.get(o.id)!) byId.set(record.id, record); }
  for (const l of crm.lists) rows.set(l.id, (await b.entries(l.id)).flatMap((entry) => { const record = byId.get(entry.recordId); return record ? [{ record, entry }] : []; }));
  for (let before: number | undefined; ;) { const page = await b.changes({ limit: 1000, ...(before ? { before } : {}) }); changes = [...changes, ...page]; if (page.length < 1000) break; before = Math.min(...page.map((c) => c.id)); }
  interactions = (await b.interactions({ limit: 1000 })).filter((i) => Date.parse(i.at) <= Date.now());
  const now = new Date();
  // (the server's context knows the history itself, as this one does)
  ctx = { attrs: new Map(crm.attributes.map((a) => [a.id, a])), objects: new Map(crm.objects.map((o) => [o.id, o])), record: (id) => byId.get(id), me: crm.me.id, now, tz: "Europe/London", currency: "GBP", memberName: (id) => crm.member(id)?.name, ...historyIndex(changes, now) };
});
/** Bar by bar and part by part, both ways: nothing on one side that isn't on the other. */
function same(d: Pick<Draft, "type"> & { config: CardConfig }): { page: CardResult; mine: ReportResult } {
  const source = rows.get(d.config.source.listId ?? d.config.source.objectId!)!;
  const activity = d.config.activity ? activityAsks(d.config, ctx).map((q) => countActivity(interactions, { ...q, zone: ctx.tz }, ctx.now)) : undefined;
  const page = runCard(d, { rows: source, changes, activity }, ctx), mine = cardResult(d.type, d.config, { rows: source, changes, activity }, ctx);
  const up = (v: number | null | undefined) => (v === null || v === undefined ? null : Number((mine.format.percent ? v * 100 : v).toPrecision(10))), flat = (v: number | null | undefined) => (v === null || v === undefined ? null : Number(v.toPrecision(10)));
  const cells = (r: ReportResult | CardResult, as: typeof up) => Object.fromEntries(r.segments.flatMap((s, i) => (r.categories.length ? r.categories : [{ key: "" }]).map((c, k) => [`${s.key}|${c.key}`, as(r.values[i]?.[k])] as const)).filter(([, v]) => v));
  expect(cells(mine, up)).toEqual(cells(page, flat));
  expect([up(mine.total), up(mine.previousTotal)]).toEqual([flat(page.total), flat(page.previousTotal)]);
  if (page.previous) expect(Object.fromEntries(page.categories.map((c, i) => [c.key, up(mine.previous?.[mine.categories.findIndex((x) => x.key === c.key)] ?? (page.kind === "number" ? mine.previous?.[0] : null))]))).toEqual(Object.fromEntries(page.categories.map((c, i) => [c.key, flat(page.previous![i])])));
  expect(mine.format.type).toBe(page.format.type === "percent" ? "number" : page.format.type);
  return { page, mine };
}

describe("a report's figures, on the page and for Ask", () => {
  it("agree on every report the page offers", () => {
    const made = TEMPLATES.flatMap((t) => { const d = t.make(crm); return d ? [d] : []; });
    expect(made.length).toBeGreaterThan(9);
    for (const d of made) expect(same(d).mine.total, d.name).not.toBeNull();
  });
  it("agree on each of the page's extras, by another period, person, group and stage", () => {
    const by = (id: string) => TEMPLATES.find((t) => t.id === id)!.make(crm)!.config, deals = crm.object("deals")!.id;
    const stage = crm.attributes.find((a) => a.objectId === deals && a.type === "status")!, owner = crm.attributes.find((a) => a.objectId === deals && a.slug === "owner")!, close = crm.attributes.find((a) => a.objectId === deals && a.slug === "close_date")!;
    const year = { unit: "year" as const, n: 1, dir: "last" as const }, was = { join: "and" as const, items: [{ col: { attr: stage.id }, op: "was" as const, value: [stage.config.options![1].id], range: year }] };
    const tries: [Draft["type"], CardConfig][] = [
      ["insight", { ...by("win-rate"), chart: "bar", groupBy: { attr: owner.id }, range: year, compare: true }],
      ["insight", { ...by("win-rate"), share: was }],
      ["insight", { ...by("cycle"), chart: "bar", groupBy: { attr: "kcg:reached" }, bucket: "month", range: year, compare: true }],
      ["insight", { ...by("cycle"), chart: "bar", groupBy: { attr: owner.id }, metric: { fn: "count" }, filter: was }],
      ["insight", { ...by("cycle"), chart: "bar", groupBy: { attr: close.id }, metric: { fn: "max" } }],
      ["insight", { ...by("forecast"), segmentBy: { attr: owner.id }, range: undefined }],
      ["insight", { ...by("forecast"), groupBy: { attr: `$since:${stage.id}` }, range: undefined, chart: "bar" }],
      ["insight", { ...by("activity"), who: interactions.find((i) => i.userId)!.userId!, segmentBy: { attr: ACT.direction }, compare: true }],
      ["insight", { ...by("activity"), groupBy: { attr: ACT.at }, bucket: "week", segmentBy: null }],
      ["stage_changed", { ...by("won"), stages: stage.config.options!.map((o) => o.id), segmentBy: null }],
      ["historical", { ...by("pipeline"), bucket: "month", range: year, chart: "line" }],
    ];
    for (const [type, config] of tries) same({ type, config });
  });
  it("agree under each of the dashboard's own periods, and for one person", () => {
    const them = crm.members.find((m) => rows.get(crm.object("deals")!.id)!.some((r) => Object.values(r.record.values).includes(m.id)))!, nobody = { source: { objectId: crm.object("companies")!.id }, filter: null, metric: { fn: "count" as const }, chart: "number" as const };
    const odd = [undefined, { from: "2026-01-01" }, { from: "2026-01-01", to: "2026-02-15" }, { unit: "month" as const, n: 1, dir: "previous" as const }];
    for (const { type, config } of [...TEMPLATES.flatMap((t) => t.make(crm) ?? []), { type: "insight" as const, config: nobody }]) {
      for (const range of [...PERIODS.map((p) => p.range), ...odd]) for (const person of [null, { id: them.id, name: them.name }]) {
        const page = asShown(crm, { type, config }, range, person), mine = narrowed(type, config, { range, who: person?.id }, attrsFor(crm, config));
        expect(mine).toEqual(page);
        same({ type, config: page });
      }
    }
  });
  it("agree on a list's own stage", () => {
    const stage = crm.attributes.find((a) => a.listId && a.type === "status" && rows.get(a.listId)?.length)!, last = stage.config.options!.map((o) => o.id).slice(-2), source = { listId: stage.listId! };
    for (const metric of [{ fn: "count" as const }, { fn: "avg" as const }]) same({ type: "insight", config: { source, filter: null, metric, reach: { status: stage.id, options: last }, chart: "number" } });
    same({ type: "funnel", config: { source, filter: null, metric: { fn: "count" }, status: stage.id, chart: "funnel" } });
  });
});
