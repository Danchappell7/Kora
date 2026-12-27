/* A report's chart, live, in whatever space it's given: loading, empty (and why), error, or drawn. */
import { useEffect, type RefObject } from "react";
import { describeFilter } from "../../../../supabase/functions/_shared/crm/filter";
import { Button } from "../../../components/primitives";
import type { Crm } from "../../contracts";
import { useCrm } from "../../data/store";
import { Chart, type PickedValue } from "./charts";
import type { CardResult } from "./chartMath";
import { beforeLabel, columnTitle, measureLabel, nounOf, ownerColumn, shownName, type CardConfig, type Draft, type Person } from "./config";
import { formatNumber, plural } from "./format";
import { useCard } from "./useCard";

export interface ReportViewProps {
  report: Pick<Draft, "name" | "type" | "config">;
  /** the dashboard's own period, over the report's */
  range?: CardConfig["range"] | null;
  /** the dashboard's person: only what's theirs */
  person?: Person | null;
  height: number;
  asTable?: boolean;
  big?: boolean;
  hostRef?: RefObject<HTMLDivElement>;
  onResult?(r: CardResult | null): void;
  onPick?(p: PickedValue): void;
  onFix?(): void;
}

/** Nothing to draw, in the words of why. */
function whyEmpty(crm: Crm, own: CardConfig, shown: CardConfig, bare: CardResult["bare"], person: Person | null | undefined): string {
  const [one, many] = nounOf(crm, own), { filter, range } = shown;
  if (bare && !bare.rows) return `No ${many} yet.`;
  if (person && ownerColumn(crm, own)) return `${person.name} has nothing here${range ? " in this period" : ""}.`;
  if (bare?.lacks) return `The ${bare.matched === 1 ? `one ${one} this counts has` : `${plural(bare.matched, one, many)} this counts have`} no “${columnTitle(crm, bare.lacks)}” yet.`;
  if (bare && !bare.matched) {
    const words = filter && filter.items.length <= 2 && !filter.items.some((i) => "items" in i) ? describeFilter(filter, crm.evalCtx()) : "";
    return `No ${many} match ${words && words.length <= 90 ? `“${words}”` : "this report's filters"} yet.`;
  }
  return range ? "Nothing in this period yet." : "Nothing to count yet.";
}

export function ReportView({ report, range, person, height, asTable, big, hostRef, onResult, onPick, onFix }: ReportViewProps) {
  const crm = useCrm();
  const { shown, result, state, error, retry, gone } = useCard(report, range, person);
  useEffect(() => { onResult?.(result); }, [result, onResult]);
  const { type, config } = report;
  const behind = result?.behind, noun = nounOf(crm, config), late = result?.overdue;
  // the records emails, meetings and calls were with are asked for when somebody opens them
  const pick = onPick && behind ? (p: PickedValue) => onPick({ ...p, ids: [], activity: behind(p.ids) }) : onPick;
  // what a forecast's first bar leaves out: open deals that should have closed before it
  const [when, amount] = late ? [`${columnTitle(crm, config.groupBy)} before ${late.before}`, late.value != null && config.metric.fn === "sum" ? formatNumber(late.value, result.format, "short") : null] : ["", null];
  const lateWords = late && `${when}: ${amount ? `${amount}, ` : ""}${plural(late.count, ...noun)}`;
  const missingStage = (type === "funnel" || type === "time_in_stage" || type === "stage_changed") && !config.status;

  let body;
  if (gone) body = !crm.isAdmin ? <Quiet title="You don't have access to what this report counts, or it's been deleted." /> : <Quiet title="What this report counted has been deleted." action={onFix && <Button size="sm" onClick={onFix}>Choose something else</Button>} />;
  else if (missingStage) body = <Quiet title="This needs a status attribute, like a deal's stage." action={onFix && <Button size="sm" onClick={onFix}>Edit report</Button>} />;
  else if (state === "error" && !result) body = <Quiet title={error ?? "This report didn't load."} action={<Button size="sm" onClick={retry}>Try again</Button>} />;
  else if (!result) body = <div className="kcg-loading" role="status" style={{ height: Math.min(height, 220) }}><span className="kcg-sr">Working it out</span>{[58, 82, 40, 70, 52, 90, 64].map((h, i) => <i key={i} style={{ height: `${h}%` }} />)}</div>;
  else body = (
    <>
      <Chart data={result} chart={config.chart} title={shownName(crm, report, shown)} height={height - (late ? 24 : 0)} asTable={asTable} big={big} target={shown.target ?? null}
        measure={measureLabel(crm, type, config)} noun={config.activity ? null : noun} before={beforeLabel(shown.range)}
        goodDir={type === "time_in_stage" || (config.reach && config.metric.fn !== "count") ? "down" : "up"} onPick={pick}
        empty={<p>{whyEmpty(crm, config, shown, result.bare, person)}</p>} />
      {late && (onPick ? <button type="button" className="kcg-foot-note kcg-late" title="See them" onClick={() => onPick({ label: when, value: amount ?? late.count.toLocaleString("en-GB"), ids: late.recordIds })}>{lateWords}</button> : <p className="kcg-foot-note">{lateWords}</p>)}
      {result.note && <p className="kcg-foot-note">{result.note}</p>}
    </>
  );
  return <div ref={hostRef} className="kcg-view" data-stale={(state === "loading" && !!result) || undefined}>{body}</div>;
}
const Quiet = ({ title, action }: { title: string; action?: React.ReactNode }) => <div className="kcg-empty" style={{ minHeight: 140 }}><p>{title}</p>{action}</div>;
