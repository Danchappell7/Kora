/* A report's data, live: its rows, the history it needs, and the result. */
import { useMemo, useRef } from "react";
import type { ActivityCount, Change, Id } from "../../../../supabase/functions/_shared/crm/types";
import { activityAsks } from "../../../../supabase/functions/_shared/crm/report";
import type { LoadState, Src } from "../../contracts";
import type { CrmBackend } from "../../data/backend";
import { useCrm, useLookups, useRows, useSide } from "../../data/store";
import { inRosterOrder, type CardResult } from "./chartMath";
import { effective, forPerson, ownerColumn, objectOf, srcOf, type CardConfig, type Draft, type Person } from "./config";
import { historyFor, runCard } from "./run";

const PAGE = 1000, MAX_CHANGES = 50_000;
export interface History<T> { items: T[]; capped: boolean }

/** Read once in full, then only what's new since: a dashboard stays cheap while people work. */
const kept = new WeakMap<CrmBackend, Map<string, { items: Change[]; ids: Set<number>; capped: boolean; at: string }>>();
export async function loadChanges(b: CrmBackend, src: { objectId?: Id; listId?: Id }, attributeId: Id | "all"): Promise<History<Change>> {
  const byKey = kept.get(b) ?? new Map();
  kept.set(b, byKey);
  const key = `${src.listId ?? src.objectId}:${attributeId}`;
  const q = { ...(src.listId ? { listId: src.listId } : { objectId: src.objectId }), ...(attributeId === "all" ? {} : { attributeId }), limit: PAGE };
  const had = byKey.get(key);
  const items: Change[] = had ? had.items : [];
  const ids: Set<number> = had ? had.ids : new Set();
  let before: number | undefined, capped = !!had?.capped, latest: string = had?.at ?? "";
  const fresh: Change[] = [];
  for (;;) {
    const page = await b.changes({ ...q, ...(had?.at ? { since: had.at } : {}), ...(before ? { before } : {}) });
    for (const c of page) if (!ids.has(c.id)) { ids.add(c.id); fresh.push(c); if (c.at > latest) latest = c.at; }
    if (page.length < PAGE) break;
    if (ids.size >= MAX_CHANGES) { capped = true; break; }
    before = Math.min(...page.map((c) => c.id));
  }
  const all = fresh.length ? [...items, ...fresh].sort((x, y) => (x.at < y.at ? -1 : x.at > y.at ? 1 : x.id - y.id)) : items;
  byKey.set(key, { items: all, ids, capped, at: latest });
  return { items: all, capped };
}

export interface CardState { /** the report as it's shown: over the dashboard's own period, one person's side of it */ shown: CardConfig; result: CardResult | null; state: LoadState; error: string | null; retry(): void; /** its object, list or stage has been deleted */ gone: boolean }
const NOTHING: History<Change> = { items: [], capped: false }, NONE: ActivityCount[][] = [];

export function useCard(report: Pick<Draft, "type" | "config">, range?: CardConfig["range"] | null, person?: Person | null): CardState {
  const crm = useCrm();
  const own = person ? ownerColumn(crm, report.config)?.attr ?? null : null;
  const config = useMemo<CardConfig>(() => forPerson(report.type, effective(report.type, report.config, range), person, own ? { attr: own } : null), [report.type, report.config, range, person, own]);
  const roster = useMemo(() => crm.members.map((m) => m.id).sort(), [crm.members]);
  const object = objectOf(crm, config);
  const gone = !object || (!!config.source.listId && !crm.list(config.source.listId));
  const src: Src = gone ? { objectId: crm.objects[0]?.id ?? "" } : srcOf(config)!;
  const activity = !!config.activity && report.type === "insight";
  const history = gone ? null : historyFor(report.type, config, crm.evalCtx().attrs);
  const { rows, state, retry } = useRows(src);

  const status = history && history !== "all" ? crm.attr(history) : undefined;
  const chSrc = status ? (status.listId ? { listId: status.listId } : { objectId: status.objectId ?? undefined }) : { objectId: object?.id };   // for a list too: its entries' changes and its records' own are both filed under the object
  const changes = useSide<History<Change>>(
    history ? `report-changes:${chSrc.listId ?? chSrc.objectId}:${history}` : "report-changes:none",
    (b) => (history ? loadChanges(b, chSrc, history) : Promise.resolve(NOTHING)), history ? { what: "changes" } : undefined);
  // emails, meetings and calls: the database counts them, as many as there are, and the report is made of its answers
  const { tz } = crm.evalCtx(), asks = activity ? activityAsks(config, crm.evalCtx()) : [];
  const acts = useSide<ActivityCount[][]>(
    activity ? `report-activity:${tz}:${JSON.stringify(asks)}` : "report-activity:none",
    (b) => (activity ? Promise.all(asks.map((q) => b.activityCounts({ ...q, zone: tz }))) : Promise.resolve(NONE)), activity ? { what: "interactions" } : undefined);

  const waiting = (!!history && !changes.data) || (activity && !acts.data);
  const failed = state === "error" || (!!history && changes.state === "error" && !changes.data) || (activity && acts.state === "error" && !acts.data);
  const last = useRef<CardResult | null>(null), look = useLookups();
  const { result: made, error } = useMemo(() => {
    if (gone || waiting || failed || state === "loading") return { result: null, error: null };
    try {
      const r = runCard({ type: report.type, config }, { rows, changes: changes.data?.items ?? [], activity: acts.data }, look.ctx);
      if (history && changes.data?.capped) r.note = "This uses the latest 50,000 changes.";
      return { result: inRosterOrder(r, roster), error: null };
    } catch (e) {
      console.error("[crm] report", e);
      return { result: null, error: "This report couldn't be worked out. Check its settings." };
    }
  }, [gone, waiting, failed, state, report.type, config, rows, changes.data, acts.data, look, history, roster]);
  // linked records it goes by are still on their way, or didn't come: then it's no figure to show anyone
  const links = made ? look.state() : "ready", result = links === "ready" ? made : null, lost = links === "error";
  if (result) last.current = result;
  return {
    shown: config,
    result: result ?? (failed || lost || error || gone ? null : last.current),
    state: gone ? "ready" : failed || lost || error ? "error" : result ? "ready" : "loading",
    error: error ?? (failed || lost ? changes.error ?? acts.error ?? "The records didn't load." : null),
    retry: () => { if (state === "error") retry(); if (lost) look.retry(); if (history && changes.state === "error") changes.reload(); if (activity && acts.state === "error") acts.reload(); },
    gone,
  };
}
