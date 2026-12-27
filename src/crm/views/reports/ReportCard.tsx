/* ============================================================
   KANBO CRM — one report on a dashboard: its name, its chart, and
   everything you can do with it.
   ============================================================ */
import { memo, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import type { Id, Report } from "../../../../supabase/functions/_shared/crm/types";
import { Button, IconButton } from "../../../components/primitives";
import { Icon } from "../../../components/primitives/Icon";
import { Popover } from "../../../components/primitives/Popover";
import { useToast } from "../../../components/Toast";
import { useCrm } from "../../data/store";
import { Menu } from "../../kit";
import type { MenuItem } from "../../contracts";
import type { CardResult } from "./chartMath";
import type { PickedValue } from "./charts";
import { asShown, askAboutReport, low, measureLabel, periodLabel, shownName, sourceGone, subtitle, targetUnit, type CardConfig, type Person } from "./config";
import { downloadCsv, downloadPng, resultRows } from "./exporting";
import { ReportView } from "./ReportView";
import { nameForAsk } from "../ask/context";
import { useOverlays } from "../../shell/overlays";

export type CardReport = Omit<Report, "config"> & { config: CardConfig };
export interface CardActions {
  edit(id: Id): void; duplicate(id: Id): void; remove(id: Id): void;
  patch(id: Id, p: Partial<Pick<CardReport, "layout" | "config" | "name">>): void;
  move(id: Id, by: -1 | 1): void; sendTo(id: Id, dashboardId: Id): void;
  /** name: what the card is called over the period it's showing */
  pick(id: Id, p: PickedValue, name: string): void;
  dragStart(id: Id, e: PointerEvent<HTMLElement>): void;
}
export interface ReportCardProps {
  report: CardReport; range: CardConfig["range"] | null; person: Person | null; canEdit: boolean; columns: number;
  first: boolean; last: boolean; dragging: boolean; elsewhere: { id: Id; name: string }[]; actions: CardActions;
}
export const CARD_H = { 1: 312, 2: 640 } as const;
/** The grid's rows are half a chart deep, so two numbers stack beside one. (.kcg-grid sets the row's height.) */
export const cardRows = (r: { layout: { h: 1 | 2 }; config: { chart: string } }) => (r.layout.h === 2 ? 4 : r.config.chart === "number" ? 1 : 2);
const HEAD = 88;

/** A number typed the way people type it: "20,000", "£20k", "1.5m". */
export function parseAmount(text: string): number | null {
  const m = /^\s*[^\d.\-]*(-?(?:\d{1,3}(?:,\d{3})+|\d*)(?:\.\d+|(?<=\d)))\s*(k|m|bn)?\s*%?\s*$/i.exec(text);
  if (!m) return null;
  const n = Number(m[1].replace(/,/g, "")) * ({ k: 1e3, m: 1e6, bn: 1e9 }[(m[2] ?? "").toLowerCase()] ?? 1);
  return Number.isFinite(n) ? n : null;
}

export const ReportCard = memo(function ReportCard({ report, range, person, canEdit, columns, first, last, dragging, elsewhere, actions }: ReportCardProps) {
  const crm = useCrm();
  const toast = useToast();
  const overlays = useOverlays();
  const [menu, setMenu] = useState(false), [asTable, setAsTable] = useState(false), [target, setTarget] = useState(false);
  const menuRef = useRef<HTMLButtonElement>(null), targetRef = useRef<HTMLButtonElement>(null), host = useRef<HTMLDivElement>(null);
  const result = useRef<CardResult | null>(null);
  const onResult = useCallback((r: CardResult | null) => { result.current = r; }, []);
  const { id, type, config, layout } = report;
  // over the dashboard's own period, or for one person, it's named for what it shows; `aimed`: would a target set for it hold there?
  const shown = useMemo(() => asShown(crm, { type, config: { ...config, target: config.target ?? 0 } }, range, person), [crm, type, config, range, person]);
  const name = shownName(crm, report, shown), aimed = shown.target != null;
  const w = Math.min(layout.w, columns) as 1 | 2 | 3;
  // someone who can't see what it counts would only point it at something else, for everybody
  const canSet = canEdit && sourceGone(crm, config) !== "unseen";
  const canDraw = config.chart !== "table";
  const table = asTable && canDraw;

  useEffect(() => { nameForAsk(id, report.name); }, [id, report.name]);
  const csv = () => { if (result.current) downloadCsv(resultRows(result.current, measureLabel(crm, type, config)), name); else toast.toast("Wait for the report to load, then try again."); };
  const png = () => {
    if (!result.current || !host.current) { toast.toast("Wait for the report to load, then try again."); return; }
    downloadPng({ host: host.current, title: name, subtitle: subtitle(crm, { type, config: shown }, person), result: result.current, chart: table ? "table" : config.chart, measure: measureLabel(crm, type, config) })
      .catch(() => toast.error("The picture couldn't be made in this browser. The CSV has the same numbers."));
  };
  const items: MenuItem[] = [
    ...(canSet ? [{ id: "edit", label: "Edit report", icon: "pen", onSelect: () => actions.edit(id) }] : []),
    ...(canDraw ? [{ id: "table", label: table ? "Show as a chart" : "Show as a table", icon: table ? "chart" : "grid", onSelect: () => setAsTable((v) => !v) }] : []),
    { id: "ask", label: "Ask about this report", icon: "kanbo", onSelect: () => overlays.openAsk({ context: askAboutReport(id, range, person) }) },
    { id: "csv", label: "Download numbers (CSV)", icon: "list", onSelect: csv },
    { id: "png", label: "Download picture (PNG)", icon: "eye", onSelect: png },
    ...(canEdit ? [
      { id: "target", label: config.target != null ? "Change target" : "Set a target", icon: "target", disabled: !canSet || config.chart === "funnel" || config.chart === "pie" || config.chart === "table", onSelect: () => setTimeout(() => setTarget(true), 0), divider: true },
      { id: "width", label: "Width", icon: "sliders", sub: ([1, 2, 3] as const).map((n) => ({ id: `w${n}`, label: n === 1 ? "One column" : n === 2 ? "Two columns" : "Full width", checked: layout.w === n, onSelect: () => actions.patch(id, { layout: { ...layout, w: n } }) })) },
      { id: "tall", label: "Double height", checked: layout.h === 2, icon: "timeline", onSelect: () => actions.patch(id, { layout: { ...layout, h: layout.h === 2 ? 1 : 2 } }) },
      { id: "back", label: "Move earlier", icon: "arrowLeft", disabled: first, onSelect: () => actions.move(id, -1) },
      { id: "on", label: "Move later", icon: "arrowRight", disabled: last, onSelect: () => actions.move(id, 1) },
      { id: "copy", label: "Duplicate", icon: "copy", divider: true, onSelect: () => actions.duplicate(id) },
      ...(elsewhere.length ? [{ id: "send", label: "Move to another dashboard", icon: "folder", sub: elsewhere.map((d) => ({ id: d.id, label: d.name, onSelect: () => actions.sendTo(id, d.id) })) }] : []),
      { id: "del", label: "Delete report", icon: "trash", danger: true, divider: true, onSelect: () => actions.remove(id) },
    ] : []),
  ];
  const gripKeys = (e: KeyboardEvent) => {
    const by = e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : 0;
    if (!by) return;
    e.preventDefault();
    actions.move(id, by as -1 | 1);
  };

  return (
    <article className="kcg-card" data-report={id} data-dragging={dragging || undefined} aria-labelledby={`kcg-n-${id}`}
      style={{ gridColumn: `span ${w}`, gridRow: `span ${cardRows(report)}` }}>
      <header className="kcg-card-head">
        {canEdit && (
          <button type="button" className="kcg-grip" aria-label={`Move ${name}. Use the arrow keys, or drag.`} title="Drag to move" onPointerDown={(e) => actions.dragStart(id, e)} onKeyDown={gripKeys}>
            <svg width="10" height="16" viewBox="0 0 10 16" aria-hidden="true"><g fill="currentColor">{[2, 8].flatMap((x) => [3, 8, 13].map((y) => <circle key={`${x}${y}`} cx={x} cy={y} r="1.25" />))}</g></svg>
          </button>
        )}
        <div className="kcg-card-title">
          <h3 id={`kcg-n-${id}`}>{canSet ? <button type="button" onClick={() => actions.edit(id)} title="Edit report">{name}</button> : name}</h3>
          <p>{subtitle(crm, { type, config: shown }, person)}</p>
        </div>
        {canSet && aimed && config.wantsTarget && config.target == null && <button ref={targetRef} type="button" className="kcg-target-cta" onClick={() => setTarget(true)}><Icon name="target" size={14} /> Set a target</button>}
        <div className="kcg-card-tools">
          {canDraw && <IconButton size="sm" icon={table ? "chart" : "grid"} label={table ? `Show ${name} as a chart` : `Show ${name} as a table`} pressed={table} onClick={() => setAsTable((v) => !v)} />}
          <IconButton ref={menuRef} size="sm" icon="more" label={`More for ${name}`} aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(true)} />
        </div>
      </header>
      <ReportView report={report} range={range} person={person} height={CARD_H[layout.h] - HEAD} asTable={table} hostRef={host} onResult={onResult} onPick={(p) => actions.pick(id, p, name)} onFix={canSet ? () => actions.edit(id) : undefined} />
      <Menu anchorRef={menuRef} open={menu} onClose={() => setMenu(false)} items={items} align="end" label={`More for ${name}`} />
      {target && <TargetPopover anchorRef={targetRef.current ? targetRef : menuRef} value={config.target ?? null} unit={targetUnit(type, config)} label={`Target for ${name}`}
        instead={aimed ? null : low(periodLabel(config.range))} line={config.chart !== "number"} onClose={() => setTarget(false)} onSave={(t) => { setTarget(false); actions.patch(id, { config: { ...config, target: t, wantsTarget: t == null ? config.wantsTarget : undefined } }); }} />}
    </article>
  );
});

/** instead: the period the target is for, when that isn't what the dashboard is showing now */
function TargetPopover({ anchorRef, value, unit, label, line, instead, onClose, onSave }: { line: boolean; instead: string | null; anchorRef: React.RefObject<HTMLButtonElement>; value: number | null; unit: { hint: string; factor: number }; label: string; onClose(): void; onSave(v: number | null): void }) {
  const [text, setText] = useState(value != null ? (value / unit.factor).toLocaleString("en-GB") : "");
  const field = useRef<HTMLInputElement>(null);
  const amount = parseAmount(text), bad = text.trim() !== "" && amount == null;
  return (
    <Popover open anchorRef={anchorRef} onClose={onClose} role="dialog" label={label} align="end" initialFocus={field} minWidth={240}>
      <form className="kcg-target" onSubmit={(e) => { e.preventDefault(); if (!bad) onSave(text.trim() && amount != null ? amount * unit.factor : null); }}>
        <label htmlFor="kcg-target-in">Target</label>
        <input id="kcg-target-in" ref={field} className="kfield" inputMode="decimal" value={text} onFocus={(e) => e.target.select()} onChange={(e) => setText(e.target.value)} placeholder="20,000" aria-invalid={bad || undefined} aria-describedby="kcg-target-h" />
        <p id="kcg-target-h" data-bad={bad || undefined}>{bad ? "Type a number, like 20,000 or 20k." : `${unit.hint} ${instead ? `It's for everyone, ${instead}: it shows when that's what you're looking at.` : line ? "Drawn as a dashed line across the chart." : "Shows how far along you are."}`.trim()}</p>
        <div>{value != null && <Button type="button" size="sm" variant="ghost" onClick={() => onSave(null)}>Remove</Button>}<Button type="submit" size="sm" variant="primary" disabled={bad || (!text.trim() && value == null)}>Save</Button></div>
      </form>
    </Popover>
  );
}
