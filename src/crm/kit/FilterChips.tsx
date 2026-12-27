/* ============================================================
   KANBO CRM KIT: the filter along the top of a view, one chip a condition.
   Click a chip to change it, × to drop it; a group opens in full.
   ============================================================ */
import { useEffect, useRef, useState, type RefObject } from "react";
import { columnInfo, describeCondition, describeFilter, forView, isComplete, isShelved } from "../../../supabase/functions/_shared/crm/filter";
import type { Condition, FilterGroup, Id } from "../../../supabase/functions/_shared/crm/types";
import { useCrm, useRecordNames } from "../data/store";
import { Icon } from "../../components/primitives/Icon";
import { Pop } from "./base";
import { AttrIcon } from "./atoms";
import { ColumnPicker } from "./ColumnPicker";
import { FilterEditor } from "./FilterEditor";
import { ColumnChoice, ConditionValue, FilterIn, OpChoice, freshCondition, isGroup, useAsking } from "./filterParts";
import type { FilterChipsProps } from "./types";

/** The records a filter names, so its chips can say who they are. */
function named(g: FilterGroup | null): Id[] {
  return (g?.items ?? []).flatMap((x): Id[] => isGroup(x) ? named(x) : ["any_of", "none_of", "all_of"].includes(x.op) && Array.isArray(x.value) ? x.value.filter((v): v is string => typeof v === "string" && v.length > 20) : []);
}
export function FilterChips({ src, value, onChange, matches, counting, addable = true }: FilterChipsProps) {
  const crm = useCrm();
  const [open, setOpen] = useState<number | null>(null);
  const [fresh, setFresh] = useState<number | null>(null);
  const [adding, setAdding] = useState(false);
  const add = useRef<HTMLButtonElement>(null);
  useRecordNames(named(value).slice(0, 60));
  const items = value?.items ?? [], join = value?.join ?? "and";
  const set = (next: (Condition | FilterGroup)[]) => onChange(next.length ? { join, items: next } : null);
  // a value sent as its chip shuts is in the filter a render later: look then, not now
  const latest = useRef({ items, set });
  useEffect(() => { latest.current = { items, set }; });
  const shut = (i: number) => {
    setOpen(null); setFresh(null);
    // opened, never finished: nothing to keep
    if (fresh === i) window.setTimeout(() => { const { items: now, set: put } = latest.current, x = now[i]; if (x && !isGroup(x) && !isComplete(x, crm.evalCtx())) { put(now.filter((_, k) => k !== i)); add.current?.focus({ preventScroll: true }); } }, 0);
  };
  // (one on an archived attribute isn't filtering any more: it's kept, for when that's restored)
  const drawn = items.map((x, i) => ({ x, i })).filter(({ x }) => !isShelved(x, crm.evalCtx()));
  return (
    <FilterIn since view><div className="kck-fchips" role="group" aria-label="Filters">
      {drawn.map(({ x, i }, at) => (
        <span key={i} className="kck-fchip-wrap">
          {at > 0 && <button type="button" className="kck-fjoin" title={join === "and" ? "Every filter must match. Switch to any." : "Any filter can match. Switch to every."} aria-label={`Filters join with ${join}. Change to ${join === "and" ? "or" : "and"}`} onClick={() => onChange({ join: join === "and" ? "or" : "and", items })}>{join}</button>}
          <Chip src={src} item={x} open={open === i} fresh={fresh === i} onOpen={() => setOpen(i)} onShut={() => shut(i)}
            onChange={(n) => set(n ? items.map((y, k) => (k === i ? n : y)) : items.filter((_, k) => k !== i))} onRemove={() => { setOpen(null); setFresh(null); set(items.filter((_, k) => k !== i)); add.current?.focus({ preventScroll: true }); }} />
        </span>
      ))}
      {addable && (
        <>
          <button ref={add} type="button" className="kck-add" aria-haspopup="dialog" aria-expanded={adding} onClick={() => setAdding(true)}><Icon name={drawn.length ? "plus" : "filter"} size={14} sw={1.75} />{drawn.length ? "Add filter" : "Filter"}</button>
          <ColumnPicker src={src} open={adding} anchorRef={add as RefObject<HTMLElement>} onClose={() => setAdding(false)} onPick={(col) => {
            const info = columnInfo(col, crm.evalCtx());
            if (!info) return;
            set([...items, freshCondition(col, info)]); setFresh(items.length); setOpen(items.length);
          }} />
        </>
      )}
      {matches !== undefined && drawn.length > 0 && <span className="kck-fmatches">{counting ? `Loading… ${matches.toLocaleString("en-GB")} so far` : `Matches ${matches.toLocaleString("en-GB")}`}</span>}
    </div></FilterIn>
  );
}

function Chip({ src, item, open, fresh, onOpen, onShut, onChange, onRemove }: { src: FilterChipsProps["src"]; item: Condition | FilterGroup; open: boolean; fresh: boolean; onOpen(): void; onShut(): void; onChange(x: Condition | FilterGroup | null): void; onRemove(): void }) {
  const crm = useCrm();
  const ctx = forView(crm.evalCtx());
  const btn = useRef<HTMLButtonElement>(null);
  const group = isGroup(item);
  const info = group ? null : columnInfo(item.col, ctx);
  const text = group ? describeFilter(item, ctx) || "Empty group" : describeCondition(item, ctx);
  const done = group || isComplete(item, ctx);
  const { asking, turn, change } = useAsking(onChange, fresh);
  return (
    <>
      <span className="kck-fchip" data-open={open || undefined} data-off={!done || undefined}>
        <button ref={btn} type="button" className="kck-fchip-main" title={done ? text : `${text} (not finished, so it isn't filtering yet)`} aria-haspopup="dialog" aria-expanded={open} onClick={onOpen}>
          {group ? <Icon name="layers" size={14} sw={1.75} /> : info ? <AttrIcon type={info.type} size={14} /> : <Icon name="alert" size={14} sw={1.75} />}<span>{text}</span>
        </button>
        <button type="button" className="kck-x" aria-label={`Remove filter: ${text}`} onClick={onRemove}><Icon name="x" size={12} sw={2} /></button>
      </span>
      <Pop open={open} anchorRef={btn as RefObject<HTMLElement>} onClose={onShut} label={`Filter: ${text}`} minWidth={280} width={group ? "min(640px, calc(100vw - 16px))" : undefined}>
        {open && (group
          ? <FilterEditor src={src} value={item} onChange={onChange} />
          : (
            <div className="kck-fpop">
              <div className="kck-fpop-line"><ColumnChoice src={src} cond={item} info={info} onChange={change} />{info && <OpChoice cond={item} info={info} onChange={change} />}</div>
              {info && <div className="kck-fpop-line"><ConditionValue key={`${info.type}:${turn}`} src={src} cond={item} info={info} onChange={onChange} fresh={asking} onDone={onShut} /></div>}
            </div>
          ))}
      </Pop>
    </>
  );
}
