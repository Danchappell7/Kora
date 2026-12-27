/* Step 2: each column, what's in it, and where it goes. */
import { useMemo, useRef, useState } from "react";
import type { AttrType, Id, Values } from "../../../../supabase/functions/_shared/crm/types";
import { Button, Icon, Segmented } from "../../../components/primitives";
import { useCrm } from "../../data/store";
import { OptionPill } from "../../kit";
import { Check, Note, TYPE_LABEL, count, lower, nf } from "../settings/bits";
import { Currencies, TwoWays, Unsaid } from "./Currencies";
import { allIn } from "./amounts";
import { IDS_ELSEWHERE } from "./guess";
import { canAddOptions, laneOf, MULTI_TYPES, NEW_TYPES, readValue, sameKind, sampleOf, sharesOf, suggestNew, valuesOf, type ColumnPlan, type FileTable, type ImportEnv, type Lane, type Plan, type Target } from "./engine";
import { blockers } from "./blockers";
import { TargetPicker, choicesFor, sharesTarget, targetKey } from "./TargetPicker";
import { ValuesSheet, changedCount } from "./ValuesSheet";

export function ColumnsStep({ env, table, plan, columns, remembered, createLinks, stands, onColumns, onLinks, onBack, onNext }: {
  env: ImportEnv; table: FileTable; plan: Plan; columns: ColumnPlan[]; remembered: boolean; createLinks: Record<Id, boolean>; /** what new records get when the file doesn't say */ stands: Values;
  onColumns(c: ColumnPlan[]): void; onLinks(c: Record<Id, boolean>): void; onBack(): void; onNext(): void;
}) {
  const crm = useCrm();
  const choices = useMemo(() => choicesFor(env), [env]);
  const samples = useMemo(() => table.headers.map((_, i) => sampleOf(table, i, 3)), [table]);
  const canMake = { object: crm.level({ objectId: env.object.id }) === 3, list: !!env.listId && crm.level({ listId: env.listId }) === 3 };
  const list = useRef<HTMLUListElement>(null);
  const [values, setValues] = useState<number | null>(null);
  const taken = new Map<string, string>();
  columns.forEach((c, i) => { if (c.target.kind !== "skip" && c.target.kind !== "new") taken.set(targetKey(c.target), table.headers[i]); });
  const set = (col: number, patch: Partial<ColumnPlan>) => onColumns(columns.map((c, i) => {
    if (i === col) return { ...c, ...(patch.target ? { why: undefined, ...(sameKind(c.target, patch.target) ? {} : { replacements: undefined, bare: undefined, currencies: undefined }) } : {}), ...patch };
    // an attribute takes one column: choosing it here lets it go there
    return patch.target && patch.target.kind !== "skip" && patch.target.kind !== "new" && !sharesTarget(patch.target, env) && targetKey(c.target) === targetKey(patch.target) ? { ...c, target: { kind: "skip" } as Target, replacements: undefined } : c;
  }));
  const loose = columns.map((c, i) => i).filter((i) => columns[i].target.kind === "skip" && !columns[i].why && samples[i].length);
  const used = columns.filter((c) => c.target.kind !== "skip" && c.target.kind !== "new").length;
  const scope = env.listId && canMake.list ? "list" as const : "object" as const;
  return (
    <div className="kcx-step">
      <p className="kcx-body">{remembered ? "This file has the same columns as last time, so your choices are back." : `Kanbo matched ${used} of ${count(columns.length, "column")} from their names and what's in them. Change any that aren't right.`}</p>
      {loose.length > 0 && (canMake.object || canMake.list) && (
        <Note><p>{count(loose.length, "column has", "columns have")} no place yet: {loose.slice(0, 5).map((i) => table.headers[i]).join(", ")}{loose.length > 5 ? ` and ${loose.length - 5} more` : ""}. <button type="button" className="kcx-link" onClick={() => { list.current?.focus({ preventScroll: true }); onColumns(columns.map((c, i) => (loose.includes(i) ? { ...c, target: suggestNew(table, i, scope) } : c))); }}>{loose.length === 1 ? "Make an attribute for it" : "Make an attribute for each"}</button></p></Note>
      )}
      <ul ref={list} tabIndex={-1} className="kcx-plain kcx-columns" aria-label="Columns">
        {table.headers.map((h, i) => (
          <li key={i} className="kcx-col" data-off={columns[i].target.kind === "skip" || undefined}>
            <div className="kcx-col-from"><strong>{h}</strong><span>{samples[i].length ? samples[i].map((s) => s.slice(0, 48)).join("  ·  ") : "Empty"}</span></div>
            <Icon name="arrowRight" size={14} sw={1.5} className="kcx-col-arrow" />
            <div className="kcx-col-to">
              <TargetPicker table={table} col={i} target={columns[i].target} env={env} choices={choices} taken={taken} canMake={canMake} onChange={(target) => set(i, { target })} />
              {columns[i].target.kind === "skip" && columns[i].why && <p className="kcx-hint">{columns[i].why}{columns[i].why === IDS_ELSEWHERE && canMake.object && <> <button type="button" className="kcx-link" onClick={() => { list.current?.focus({ preventScroll: true }); set(i, { target: { kind: "new", scope: "object", title: "Old ID", type: "text", multi: false } }); }}>Keep them</button></>}</p>}
              <Extras table={table} col={i} column={columns[i]} lane={laneOf(plan, i)} env={env} plan={plan} createLinks={createLinks} onLinks={onLinks} stands={stands} set={(p) => set(i, p)} />
              {samples[i].length > 0 && laneOf(plan, i) && !isOutcome(columns[i].target) && !isLinkId(columns[i].target) && <button type="button" className="kcx-link" aria-haspopup="dialog" aria-label={`Values in ${h}`} onClick={() => setValues(i)}>{changedCount(columns[i].replacements) ? `Values, ${changedCount(columns[i].replacements)} changed` : "Values"}</button>}
            </div>
          </li>
        ))}
      </ul>
      {plan.problems.map((p) => <Note key={p} tone="error">{p}</Note>)}
      {values !== null && laneOf(plan, values) && <ValuesSheet table={table} col={values} lane={laneOf(plan, values)!} env={env} onClose={() => setValues(null)} onDone={(replacements) => { set(values, { replacements }); setValues(null); }} />}
      <div className="kcx-step-foot"><Button size="lg" onClick={onBack}>Back</Button><Button variant="primary" size="lg" iconRight="arrowRight" disabled={plan.problems.length > 0} onClick={onNext}>Next: matching</Button></div>
    </div>
  );
}

const isOutcome = (t: Target) => t.kind === "attr" && t.part === "outcome";
const isLinkId = (t: Target) => t.kind === "link" && t.by === "$record_id";
function Extras({ table, col, column: c, lane, env, plan, createLinks, onLinks, stands, set }: { table: FileTable; col: number; column: ColumnPlan; lane?: Lane; env: ImportEnv; plan: Plan; createLinks: Record<Id, boolean>; onLinks(c: Record<Id, boolean>): void; stands: Values; set(p: Partial<ColumnPlan>): void }) {
  const crm = useCrm();
  const t = c.target;
  if (t.kind === "skip" || t.kind === "id" || !lane) return null;
  const { attr } = lane;
  const day = attr.type === "date" || attr.type === "timestamp";
  const fresh = [...lane.newOptions.values()];
  const mayAdd = canAddOptions(env, attr), choice = attr.type === "select" || attr.type === "status";
  const other = t.kind === "link" ? env.objectOf(attr.config.objects?.[0] ?? "") : undefined;
  const mayLink = other ? crm.level({ objectId: other.id }) >= 2 : false;
  // what it needs may be in the file too, in a column of its own
  const needs = other ? blockers(env.attrsOf(other.id)).filter((a) => !plan.through.some((l) => l.via.id === attr.id && l.attr.id === a.id)) : [];
  const ratio = attr.type === "number" && attr.config.percent && sharesOf(allIn(table, col)) !== "percent";
  const mine = lane.cols.find((x) => x.col === col)!;
  return (
    <>
      {t.kind === "new" && (
        <div className="kcx-newattr">
          <input className="kfield" data-size="sm" aria-label="Name of the new attribute" value={t.title} maxLength={100} onChange={(e) => set({ target: { ...t, title: e.target.value } })} />
          <select className="kfield" data-size="sm" aria-label={`Type of ${t.title}`} value={t.type} onChange={(e) => { const type = e.target.value as AttrType; set({ target: { ...t, type, multi: t.multi && MULTI_TYPES.has(type), percent: type === "number" && t.percent } }); }}>{NEW_TYPES.map((x) => <option key={x} value={x}>{TYPE_LABEL[x]}</option>)}</select>
          {t.type === "number" && <Check checked={!!t.percent} onChange={(percent) => set({ target: { ...t, percent } })}>Percentage</Check>}
          {MULTI_TYPES.has(t.type) && <Check checked={t.multi} onChange={(multi) => set({ target: { ...t, multi } })}>Several values</Check>}
        </div>
      )}
      {lane === plan.oldLane && <p className="kcx-hint">The IDs they had where this file came from. Kanbo looks at them first, so importing it again finds the ones it made.</p>}
      {lane === plan.placeLane && <p className="kcx-hint">The ID each place in the list had. By it, one {lower(env.object.singular)} can be in the list twice, and importing the file again finds each place.</p>}
      {day && !c.orderSure && (
        <div className="kcx-inline"><span className="kcx-hint">These dates could be read either way.</span><Segmented ariaLabel="How the dates are written" value={c.order === "mdy" ? "mdy" : "dmy"} onChange={(order) => set({ order })} options={[{ value: "dmy", label: "Day first" }, { value: "mdy", label: "Month first" }]} /></div>
      )}
      {ratio && (
        <div className="kcx-inline"><span className="kcx-hint">How the percentages are written.</span><Segmented ariaLabel="How the percentages are written" value={c.share ? "share" : "percent"} onChange={(v) => set({ share: v === "share" })} options={[{ value: "percent", label: "1 is 1%" }, { value: "share", label: "1 is 100%" }]} /></div>
      )}
      <TwoWays column={c} marks={mine.plan.marks} onChange={(decimal) => set({ decimal })} />
      {mine.money && !mine.money.ranges && plan.idCol === null && <Unsaid money={mine.money} chosen={c.bare} onChange={(bare) => set({ bare })} />}
      {mine.money && <Currencies title={attr.title} money={mine.money} chosen={c.currencies} onChange={(currencies) => set({ currencies })} />}
      {attr.type === "user" && <Teammates table={table} col={col} column={c} env={env} stand={[stands[attr.id] ?? []].flat()[0] as Id | undefined} set={set} />}
      {choice && !isOutcome(t) && (fresh.length > 0 || !c.addOptions || !mayAdd) && !lane.isNew && (
        mayAdd ? <><Check checked={c.addOptions} onChange={(addOptions) => set({ addOptions })}>{fresh.length ? `Add ${count(fresh.length, "new option")} it doesn't have yet` : "Add options it doesn't have yet"}</Check>{fresh.length > 0 && <Fresh options={fresh} />}</>
          : <Unlisted table={table} col={col} lane={lane} env={env} />
      )}
      {lane.isNew && fresh.length > 0 && <Fresh options={fresh} />}
      {t.kind === "link" && lane.cols.find((c) => c.by !== "$record_id")?.col === col && other && (
        needs.length ? <p className="kcx-hint">Links to {lower(other.plural)} that are here already. New ones need {needs.map((a) => lower(a.title)).join(" and ")}, so import {lower(other.plural)} from their own file.</p>
          : <Check checked={!!createLinks[attr.id]} disabled={!mayLink} onChange={(v) => onLinks({ ...createLinks, [attr.id]: v })}>Make {lower(other.plural)} that aren't here yet</Check>
      )}
    </>
  );
}
/** Names in the file that aren't on the team: who each one is here. `stand`: who new ones go to when the file names nobody. */
function Teammates({ table, col, column, env, stand, set }: { table: FileTable; col: number; column: ColumnPlan; env: ImportEnv; stand?: Id; set(p: Partial<ColumnPlan>): void }) {
  const attr = useMemo(() => ({ type: "user", multi: false, config: {} }) as unknown as Lane["attr"], []);
  const names = useMemo(() => {
    const seen = new Map<string, string>();
    for (const v of sampleOf(table, col, 50000)) for (const p of v.split(/\s*[;,|]\s*/)) if (p && !seen.has(p.toLowerCase())) seen.set(p.toLowerCase(), p);
    return [...seen.values()].filter((p) => "error" in readValue(attr, p, { order: "dmy", decimal: "." }, env));
  }, [table, col, env, attr]);
  if (!names.length) return null;
  const to = stand === env.me ? "you" : env.members.find((m) => m.id === stand)?.name, one = names.length === 1;
  return (
    <div className="kcx-who">
      <p className="kcx-hint">{one ? "This name isn't" : "These names aren't"} on your team here. Say who {one ? "it is" : "they are"}. {to ? `Until you do, new ${lower(env.object.plural)} of theirs go to ${to}.` : `Until you do, ${one ? "it's" : "they're"} left empty.`}</p>
      {names.slice(0, 12).map((n) => (
        <label key={n}><span>{n}</span>
          <select className="kfield" data-size="sm" value={column.people?.[n.toLowerCase()] ?? ""} onChange={(e) => set({ people: { ...column.people, [n.toLowerCase()]: e.target.value } })}>
            <option value="">{to ? `Nobody: goes to ${to}` : "Leave empty"}</option>{env.members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select></label>
      ))}
      {names.length > 12 && <p className="kcx-hint">and {names.length - 12} more. Choose who they are under Values{to ? `, or new ${lower(env.object.plural)} go to ${to}` : ", or they're left empty"}.</p>}
    </div>
  );
}
/** Someone who can't add options hears how many values that leaves out. */
function Unlisted({ table, col, lane, env }: { table: FileTable; col: number; lane: Lane; env: ImportEnv }) {
  const n = useMemo(() => valuesOf(table, col, lane, env).filter((v) => v.error && !lane.cols.some((c) => c.plan.replacements?.[v.text])).length, [table, col, lane, env]);
  return n ? <p className="kcx-hint">{count(n, "value isn't", "values aren't")} among its options, so {n === 1 ? "it's" : "they're"} left empty. Only people with full access can add options. Under Values you can choose one that's there.</p> : null;
}
function Fresh({ options }: { options: Parameters<typeof OptionPill>[0]["option"][] }) {
  return <span className="kcx-pills">{options.slice(0, 6).map((o) => <OptionPill key={o.id} option={o} />)}{options.length > 6 && <span className="kcx-hint">and {nf(options.length - 6)} more</span>}</span>;
}
