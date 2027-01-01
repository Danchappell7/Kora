/* ============================================================
   KANBO CRM — making a report: the questions on one side, the real
   report on the other, redrawn as you choose. It names itself until
   you name it, and leaving with changes asks first.
   ============================================================ */
import { useCallback, useDeferredValue, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import type { Attribute, ColumnRef, FilterGroup, ReportType } from "../../../../supabase/functions/_shared/crm/types";
import { Button, IconButton, Segmented, Toggle } from "../../../components/primitives";
import { Icon } from "../../../components/primitives/Icon";
import { useBackCloses } from "../../../lib/backCloses";
import type { ColumnInfo, Src } from "../../contracts";
import { useCrm } from "../../data/store";
import { ColumnPicker, FilterEditor, useConfirm } from "../../kit";
import { guardNavigation, go } from "../../router";
import type { PickedValue } from "./charts";
import {
  ACT, attrsFor, bucketFor, BUCKETS, CHARTS, chartsFor, columnTitle, defaultWeights, isDateCol, liveOptions, periodId, periodLabel, PERIODS, REACHED,
  srcOf, statusesOf, showsBefore, subtitle, suggestName, targetUnit, tidy, TYPES, usesStatus, usualStages, periodHint, type Bucket, type CardConfig, type Draft,
} from "./config";
import { RecordsPanel } from "./RecordsPanel";
import { parseAmount } from "./ReportCard";
import { ReportView } from "./ReportView";
import { PHONE_BELOW } from "../../../lib/breakpoints";

type Show = "count" | "sum" | "avg" | "min" | "max" | "share" | "weighted" | "reach";
const SHOWS: { id: Show; label: string }[] = [
  { id: "count", label: "How many" }, { id: "sum", label: "Total of" }, { id: "avg", label: "Average of" }, { id: "min", label: "Lowest" }, { id: "max", label: "Highest" },
  { id: "share", label: "Share that match…" }, { id: "weighted", label: "Forecast: total × chance to win" }, { id: "reach", label: "Time to reach a stage" },
];
const showOf = (c: CardConfig): Show => (c.share ? "share" : c.reach ? "reach" : c.weights ? "weighted" : c.metric.fn);
const isNumber = (i: ColumnInfo) => i.type === "number" || i.type === "currency" || i.type === "rating" || i.type === "strength" || (i.type === "formula" && ["number", "currency"].includes(i.attr?.config.output ?? ""));
const groupable = (i: ColumnInfo) => i.type !== "id" && i.type !== "tasks";

function Field({ label, hint, children, htmlFor }: { label: string; hint?: ReactNode; children: ReactNode; htmlFor?: string }) {
  return <div className="kcg-f">{htmlFor ? <label htmlFor={htmlFor}>{label}</label> : <span className="kcg-f-label">{label}</span>}{children}{hint && <p className="kcg-hint">{hint}</p>}</div>;
}
function Select({ id, value, onChange, options, label }: { id?: string; value: string; onChange(v: string): void; options: { value: string; label: string; group?: string }[]; label?: string }) {
  const groups = [...new Set(options.map((o) => o.group ?? ""))];
  const draw = (g: string) => options.filter((o) => (o.group ?? "") === g).map((o) => <option key={o.value} value={o.value}>{o.label}</option>);
  return <select id={id} aria-label={label} className="kfield" value={value} onChange={(e) => onChange(e.target.value)}>{groups.map((g) => (g ? <optgroup key={g} label={g}>{draw(g)}</optgroup> : draw(g)))}</select>;
}
/** A button that names the chosen attribute and opens the picker. */
function Column({ src, value, onChange, filter, empty, label, clearable = true, since = false }: { src: Src; value: ColumnRef | null | undefined; onChange(c: ColumnRef | null): void; filter?(i: ColumnInfo): boolean; empty: string; label: string; clearable?: boolean; /** offer "Time in stage": a figure to measure, never a group for every tenth of a day */ since?: boolean }) {
  const crm = useCrm();
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  return (
    <div className="kcg-col">
      <button ref={btn} type="button" className="kfield kcg-colbtn" data-empty={!value || undefined} aria-haspopup="dialog" aria-expanded={open} aria-label={`${label}: ${value ? columnTitle(crm, value) : empty}`} onClick={() => setOpen(true)}>
        <span>{value ? columnTitle(crm, value) : empty}</span><Icon name="chevronDown" size={14} />
      </button>
      {clearable && value && <IconButton icon="x" size="sm" label={`Clear ${label.toLowerCase()}`} onClick={() => { onChange(null); btn.current?.focus(); }} />}
      <ColumnPicker src={src} since={since} anchorRef={btn} open={open} onClose={() => setOpen(false)} filter={filter} onPick={(c) => { setOpen(false); onChange(c); }} />
    </div>
  );
}
function Stages({ attr, value, onChange, legend }: { attr: Attribute; value: string[]; onChange(ids: string[]): void; legend: string }) {
  const options = liveOptions(attr), on = new Set(value);
  return (
    <fieldset className="kcg-stages"><legend>{legend}</legend>
      {options.map((o) => <label key={o.id}><input type="checkbox" checked={on.has(o.id)} onChange={(e) => { const next = new Set(on); if (e.target.checked) next.add(o.id); else next.delete(o.id); if (next.size) onChange(options.filter((x) => next.has(x.id)).map((x) => x.id)); }} /><span>{o.title}</span></label>)}
    </fieldset>
  );
}

export function ReportBuilder({ draft, dashboard, onSave, onClose }: { draft: Draft; dashboard: string; onSave(d: Draft): Promise<void>; onClose(): void }) {
  const crm = useCrm();
  const confirm = useConfirm();
  const uid = useId();
  const [type, setType] = useState<ReportType>(draft.type);
  const [config, setConfig] = useState<CardConfig>(() => tidy(crm, draft.type, draft.config));
  const [name, setName] = useState(draft.name);
  const [named, setNamed] = useState(!!draft.name && draft.name !== suggestName(crm, draft.type, draft.config));
  const [saving, setSaving] = useState(false), [error, setError] = useState<string | null>(null);
  const [asTable, setAsTable] = useState(false);
  const [picked, setPicked] = useState<(PickedValue & { report: string; column?: ColumnRef | null }) | null>(null);
  const start = useRef(JSON.stringify([draft.type, tidy(crm, draft.type, draft.config), draft.name]));
  const shownName = named ? name : suggestName(crm, type, config);
  const dirty = !draft.id || start.current !== JSON.stringify([type, config, named || draft.name === shownName ? shownName : draft.name]);

  const change = useCallback((p: Partial<CardConfig>) => { setPicked(null); setConfig((c) => {
    const next = tidy(crm, type, { ...c, ...p });
    // a new split starts stacked, so each bar still shows its whole; side by side is one click away
    return p.segmentBy && !c.segmentBy && next.segmentBy && next.chart === "bar" && chartsFor(crm, type, next).includes("stacked") ? tidy(crm, type, { ...next, chart: "stacked" }) : next;
  }); }, [crm, type]);
  const pickType = (t: ReportType) => {
    setType(t); setPicked(null);
    setConfig((c) => tidy(crm, t, { ...c, ...(t === "funnel" ? { stages: undefined } : t === "stage_changed" ? { stages: undefined, range: c.range ?? { unit: "month", n: 12, dir: "last" }, bucket: undefined, groupBy: null } : t === "insight" && !c.groupBy ? { groupBy: { attr: "$created_at" } } : {}) }));
  };

  /* leaving with work in hand */
  // a new report nobody has touched yet has nothing to lose
  const untouched = !draft.id && !named && start.current === JSON.stringify([type, config, draft.name]);
  const dirtyRef = useRef(false); dirtyRef.current = dirty && !untouched && !saving;
  const ask = useCallback(() => confirm({ title: "Leave without saving?", body: "This report's changes will be lost.", action: "Leave", danger: true, cancel: "Keep editing" }), [confirm]);
  const leave = useCallback(async () => { if (!dirtyRef.current || await ask()) onClose(); }, [ask, onClose]);
  useBackCloses(true, () => void leave());
  useEffect(() => {
    const off = guardNavigation((to) => {
      if (!dirtyRef.current) return true;
      void ask().then((yes) => { if (yes) { dirtyRef.current = false; off(); if (to) go(to); else onClose(); } });
      return false;
    });
    const unload = (e: BeforeUnloadEvent) => { if (dirtyRef.current) { e.preventDefault(); e.returnValue = ""; } };
    window.addEventListener("beforeunload", unload);
    return () => { off(); window.removeEventListener("beforeunload", unload); };
  }, [ask]);

  // the chart takes the room there is
  const [roomy, setRoomy] = useState(380);
  useEffect(() => { const f = () => setRoomy(window.innerWidth < PHONE_BELOW ? 280 : Math.max(300, Math.min(600, window.innerHeight - 340))); f(); window.addEventListener("resize", f); return () => window.removeEventListener("resize", f); }, []);

  const save = async () => {
    setSaving(true); setError(null);
    try { await onSave({ ...draft, name: shownName.trim() || "Untitled report", type, config }); }
    catch (e) { setError(e instanceof Error && e.message ? e.message : "The report wasn't saved. Try again."); setSaving(false); }
  };

  const src = srcOf(config) ?? { objectId: crm.objects[0].id };
  const statuses = statusesOf(crm, config);
  const status = statuses.find((s) => s.id === config.status);
  const show = showOf(config);
  const showOptions = config.activity ? SHOWS.slice(0, 1) : SHOWS.filter((s) => (s.id === "weighted" || s.id === "reach" ? type === "insight" && statuses.length > 0 : s.id === "share" ? type === "insight" : true));
  const firstNumber = useMemo(() => { const a = attrsFor(crm, config); return a.find((x) => x.type === "currency") ?? a.find((x) => x.type === "number"); }, [crm, config]);
  const pickShow = (s: Show) => {
    const col = config.metric.col ?? (firstNumber ? { attr: firstNumber.id } : undefined);
    const st = statuses[0], won = liveOptions(st).filter((o) => o.outcome === "won").map((o) => o.id);
    const base = { share: null, weights: null, reach: null };
    if (s === "share") change({ ...base, metric: { fn: "count" }, share: { join: "and", items: [] } });
    else if (s === "weighted") change({ ...base, metric: { fn: "sum", col }, weights: { status: st.id, pct: defaultWeights(st) } });
    else if (s === "reach") change({ ...base, metric: { fn: "avg" }, reach: { status: st.id, options: won.length ? won : liveOptions(st).slice(-1).map((o) => o.id) } });
    else change({ ...base, metric: s === "count" ? { fn: "count" } : { fn: s, col } });
  };
  const period = periodId(config.range), dates = config.range && !("unit" in config.range) ? config.range : null;
  const groupIsDate = (type === "insight" && isDateCol(crm, config.groupBy)) || type === "historical" || (type === "stage_changed" && !config.groupBy && config.chart !== "number");
  const charts = chartsFor(crm, type, config);
  const unit = targetUnit(type, config);
  const [targetText, setTargetText] = useState(() => (config.target != null ? (config.target / unit.factor).toLocaleString("en-GB") : ""));
  const targetBad = targetText.trim() !== "" && parseAmount(targetText) == null;
  const canTarget = !["funnel", "pie", "table"].includes(config.chart);

  const preview = useDeferredValue(useMemo(() => ({ name: shownName, type, config }), [shownName, type, config]));
  const sources = [
    ...crm.objects.filter((o) => o.enabled).map((o) => ({ value: `o:${o.id}`, label: o.plural, group: "Records" })),
    ...crm.lists.filter((l) => !l.archived).map((l) => ({ value: `l:${l.id}`, label: l.name, group: "Lists" })),
    ...(type === "insight" ? [{ value: "activity", label: "Emails, meetings and calls", group: "Activity" }] : []),
  ];
  const setSource = (v: string) => {
    if (v === "activity") { const o = crm.object("people") ?? crm.objects[0]; change({ source: { objectId: o.id }, activity: true, groupBy: { attr: ACT.user }, segmentBy: { attr: ACT.kind }, range: config.range ?? { unit: "day", n: 30, dir: "last" }, chart: "stacked", target: null }); return; }
    const source = v.startsWith("l:") ? { listId: v.slice(2) } : { objectId: v.slice(2) };
    const next: CardConfig = { ...config, source, activity: undefined, filter: null, share: null, weights: null, reach: null, metric: { fn: "count" }, status: undefined, stages: undefined, segmentBy: null };
    const st = statusesOf(crm, next)[0];
    change({ ...next, groupBy: st ? { attr: st.id } : { attr: "$created_at" } });
  };
  const ACT_GROUPS = [{ value: ACT.user, label: "Teammate" }, { value: ACT.kind, label: "Kind" }, { value: ACT.at, label: "When" }, { value: ACT.direction, label: "Sent or received" }];

  return (
    <section className="kcg-build" aria-label={draft.id ? "Edit report" : "New report"} onKeyDown={(e) => { if (e.key === "Escape" && !e.defaultPrevented && !picked) { e.preventDefault(); void leave(); } if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void save(); } }}>
      <header className="kcg-build-head">
        <IconButton icon="arrowLeft" label={`Back to ${dashboard}`} onClick={() => void leave()} />
        <input className="kcg-build-name" aria-label="Report name" value={shownName} placeholder="Name this report" onChange={(e) => { setNamed(true); setName(e.target.value); }} onBlur={() => { if (named && !name.trim()) setNamed(false); }} />
        {error && <p role="alert" className="kcg-build-error">{error}</p>}
        <Button variant="ghost" onClick={() => void leave()}>Cancel</Button>
        <Button variant="primary" loading={saving} disabled={!dirty} onClick={() => void save()}>{draft.id ? "Save" : "Add to dashboard"}</Button>
      </header>
      <div className="kcg-build-body">
        <div className="kcg-build-view">
          <div className="kcg-types" role="radiogroup" aria-label="Kind of report">
            {TYPES.map((t, i) => (
              <button key={t.type} type="button" role="radio" aria-checked={t.type === type} tabIndex={t.type === type ? 0 : -1} title={t.about} onClick={() => pickType(t.type)}
                onKeyDown={(e) => { const by = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0; if (!by) return; e.preventDefault(); const j = (i + by + TYPES.length) % TYPES.length; pickType(TYPES[j].type); (e.currentTarget.parentElement?.children[j] as HTMLElement | undefined)?.focus(); }}>
                <Icon name={t.icon} size={16} />{t.label}
              </button>
            ))}
          </div>
          <p className="kcg-hint">{TYPES.find((t) => t.type === type)?.about}</p>
          <div className="kcg-preview">
            <div className="kcg-preview-head"><p>{subtitle(crm, preview)}</p>{config.chart !== "table" && <IconButton size="sm" icon={asTable ? "chart" : "grid"} label={asTable ? "Show as a chart" : "Show as a table"} pressed={asTable} onClick={() => setAsTable((v) => !v)} />}</div>
            <ReportView report={preview} height={roomy} asTable={asTable} onPick={(p) => setPicked({ ...p, report: shownName, column: config.metric.col ?? null })} />
          </div>
          {picked && <RecordsPanel picked={picked} wide={false} onClose={() => setPicked(null)} />}
        </div>

        <form className="kcg-build-side" aria-label="Report settings" onSubmit={(e) => { e.preventDefault(); void save(); }}>
          <Field label="Count from" htmlFor={`${uid}-src`}>
            <Select id={`${uid}-src`} value={config.activity ? "activity" : config.source.listId ? `l:${config.source.listId}` : `o:${config.source.objectId}`} onChange={setSource} options={sources} />
          </Field>

          {usesStatus(type) && (statuses.length === 0
            ? <p className="kcg-hint" role="note">This kind of report follows a status, like a deal's stage. {sources.find((s) => s.value === `o:${config.source.objectId}`)?.label ?? "This list"} has none yet: add a status attribute in Settings, or choose something else to count.</p>
            : <>
              {statuses.length > 1 && <Field label="Status" htmlFor={`${uid}-st`}><Select id={`${uid}-st`} value={config.status ?? ""} onChange={(v) => change({ status: v, stages: undefined })} options={statuses.map((s) => ({ value: s.id, label: s.title }))} /></Field>}
              {status && <Stages attr={status} value={config.stages ?? usualStages(status, type)} onChange={(stages) => change({ stages })} legend={type === "stage_changed" ? "Moved into" : type === "funnel" ? "Steps, in order" : "Stages"} />}
              {type === "time_in_stage" && <Field label="Show"><Segmented ariaLabel="Which time" value={config.stat ?? "avg"} onChange={(stat) => change({ stat })} options={[{ value: "avg", label: "Average" }, { value: "max", label: "Longest" }, { value: "min", label: "Shortest" }]} /></Field>}
            </>)}

          {type !== "time_in_stage" && (
            <Field label="Show" htmlFor={`${uid}-m`}>
              <Select id={`${uid}-m`} value={show} onChange={(v) => pickShow(v as Show)} options={showOptions.map((s) => ({ value: s.id, label: s.label }))} />
              {(show === "sum" || show === "avg" || show === "min" || show === "max" || show === "weighted") && (
                <Column src={src} value={config.metric.col} label="Attribute" empty="Choose a number" clearable={false} since={type !== "historical" && show !== "weighted"} filter={isNumber} onChange={(col) => col && change({ metric: { ...config.metric, col } })} />
              )}
              {show === "reach" && config.reach && <>
                <Stages attr={statuses.find((s) => s.id === config.reach!.status) ?? statuses[0]} value={config.reach.options} onChange={(options) => change({ reach: { ...config.reach!, options } })} legend="From being added until it reached" />
                <Segmented ariaLabel="Which time" value={config.metric.fn === "min" || config.metric.fn === "max" ? config.metric.fn : "avg"} onChange={(fn) => change({ metric: { fn } })} options={[{ value: "avg", label: "Average" }, { value: "max", label: "Longest" }, { value: "min", label: "Shortest" }]} />
              </>}
            </Field>
          )}
          {show === "share" && type === "insight" && <Field label="Share that match" hint="Out of everything this report counts."><FilterEditor src={src} since value={config.share ?? null} onChange={(f: FilterGroup | null) => change({ share: f ?? { join: "and", items: [] } })} /></Field>}
          {config.weights && type === "insight" && (
            <fieldset className="kcg-weights"><legend>Chance to win, by stage</legend>
              {liveOptions(statuses.find((s) => s.id === config.weights!.status)).map((o) => (
                <label key={o.id}><span>{o.title}</span><span className="kcg-pct"><input className="kfield" data-size="sm" type="number" min={0} max={100} step={5} value={config.weights!.pct[o.id] ?? 0} onChange={(e) => change({ weights: { ...config.weights!, pct: { ...config.weights!.pct, [o.id]: Math.max(0, Math.min(100, Math.round(Number(e.target.value) || 0))) } } })} />%</span></label>
              ))}
            </fieldset>
          )}

          {type === "insight" && <Field label="Group by">
            {config.activity
              ? <Select label="Group by" value={config.groupBy?.attr ?? ""} onChange={(v) => change({ groupBy: v ? { attr: v } : null, bucket: undefined })} options={[...ACT_GROUPS, { value: "", label: "One total" }]} />
              : <Column src={src} value={config.groupBy} label="Group by" empty="One total" filter={groupable} onChange={(groupBy) => change({ groupBy, bucket: undefined })} />}
            {config.reach && config.groupBy?.attr !== REACHED && <Button type="button" size="sm" variant="ghost" onClick={() => change({ groupBy: { attr: REACHED }, bucket: undefined })}>Group by when it got there</Button>}
          </Field>}
          {type === "stage_changed" && <Field label="Group by">
            <Column src={src} value={config.groupBy} label="Group by" empty="When it moved" filter={(i) => groupable(i) && !["date", "timestamp", "interaction"].includes(i.type) && i.attr?.id !== config.status} onChange={(groupBy) => change({ groupBy })} />
          </Field>}
          {(type !== "insight" || config.groupBy) && <Field label="Split by">
            {config.activity
              ? <Select label="Split by" value={config.segmentBy?.attr ?? ""} onChange={(v) => change({ segmentBy: v ? { attr: v } : null })} options={[{ value: "", label: "Nothing" }, ...ACT_GROUPS.filter((g) => g.value !== config.groupBy?.attr && g.value !== ACT.at)]} />
              : <Column src={src} value={config.segmentBy} label="Split by" empty="Nothing" filter={(i) => groupable(i) && !["date", "timestamp", "interaction", "text", "url", "name", "currency"].includes(i.type) && !(i.attr && (i.attr.id === config.groupBy?.attr && !config.groupBy.via?.length || (usesStatus(type) && i.attr.id === config.status)))} onChange={(segmentBy) => change({ segmentBy })} />}
          </Field>}

          <Field label="Period" htmlFor={`${uid}-p`} hint={periodHint(crm, type, config) || undefined}>
            <Select id={`${uid}-p`} value={period === "custom-relative" ? "custom-relative" : period} onChange={(v) => {
              if (v === "custom") { const y = new Date().getFullYear(); change({ range: { from: `${y}-01-01`, to: `${y}-12-31` }, bucket: undefined }); }
              else change({ range: PERIODS.find((p) => p.id === v)?.range, bucket: undefined });
            }} options={[...PERIODS.filter((p) => p.range || (type !== "historical")).map((p) => ({ value: p.id, label: p.label })), ...(period === "custom-relative" ? [{ value: "custom-relative", label: periodLabel(config.range) }] : []), { value: "custom", label: "Between two dates" }]} />
            {dates && <div className="kcg-dates">
              <input type="date" className="kfield" aria-label="From" value={dates.from ?? ""} max={dates.to} onChange={(e) => change({ range: { ...dates, from: e.target.value || undefined } })} />
              <span>to</span>
              <input type="date" className="kfield" aria-label="To" value={dates.to ?? ""} min={dates.from} onChange={(e) => change({ range: { ...dates, to: e.target.value || undefined } })} />
            </div>}
          </Field>
          {groupIsDate && <Field label="A bar or point for each"><Segmented ariaLabel="Each bar or point covers" value={config.bucket ?? bucketFor(config.range)} onChange={(bucket: Bucket) => change({ bucket })} options={BUCKETS.map((b) => ({ value: b, label: b.charAt(0).toUpperCase() + b.slice(1) }))} /></Field>}
          {showsBefore(config) && <Toggle checked={!!config.compare} onChange={(compare) => change({ compare })} label="Compare with the period before" />}

          {!config.activity && <Field label="Only count"><FilterEditor src={src} since={type !== "historical"} value={config.filter} onChange={(filter) => change({ filter })} /></Field>}

          <div className="kcg-f"><span className="kcg-f-label" id={`${uid}-ch`}>Show as</span>
            <div className="kcg-charts" role="radiogroup" aria-labelledby={`${uid}-ch`}>
              {charts.map((c, i) => <button key={c} type="button" role="radio" aria-checked={c === config.chart} tabIndex={c === config.chart ? 0 : -1} onClick={() => change({ chart: c })}
                onKeyDown={(e) => { const by = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0; if (!by) return; e.preventDefault(); const j = (i + by + charts.length) % charts.length; change({ chart: charts[j] }); (e.currentTarget.parentElement?.children[j] as HTMLElement | undefined)?.focus(); }}><Icon name={CHARTS[c].icon} size={16} />{CHARTS[c].label}</button>)}
            </div>
          </div>
          {canTarget && <Field label="Target" htmlFor={`${uid}-t`} hint={targetBad ? <span id={`${uid}-tb`} data-bad="true">Type a number, like 20,000 or 20k.</span> : unit.hint || undefined}>
            <input id={`${uid}-t`} className="kfield" inputMode="decimal" placeholder="None" value={targetText} aria-invalid={targetBad || undefined} aria-describedby={targetBad ? `${uid}-tb` : undefined}
              onChange={(e) => { setTargetText(e.target.value); const n = parseAmount(e.target.value); if (!e.target.value.trim()) change({ target: null }); else if (n != null) change({ target: n * unit.factor, wantsTarget: undefined }); }} />
          </Field>}
          {/* Enter in any field saves */}
          <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
        </form>
      </div>
    </section>
  );
}
