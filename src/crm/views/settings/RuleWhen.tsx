/* When a rule applies. The database checks rules as it saves, so only what it can see there is offered: the name, and what
   someone (or AI) filled in on the record itself. A saved condition on anything else is shown, with why it never comes true. */
import { useRef, useState } from "react";
import { columnInfo, opsFor, OP_LABELS } from "../../../../supabase/functions/_shared/crm/filter";
import type { Condition, FilterGroup, FilterOp } from "../../../../supabase/functions/_shared/crm/types";
import { Icon, IconButton } from "../../../components/primitives";
import { Popover } from "../../../components/primitives/Popover";
import type { Src } from "../../contracts";
import { useCrm } from "../../data/store";
import { AttrIcon, ColumnPickBody, freshCondition } from "../../kit";
import { Choice, ConditionValue, withOp } from "../../kit/filterParts";
import { Note } from "./bits";
import { isGroup, ruleCanRead, whyNever } from "./rulesModel";

export function RuleWhen({ src, value, onChange }: { src: Src; value: FilterGroup | null; onChange(f: FilterGroup | null): void }) {
  const [fresh, setFresh] = useState<string | null>(null);
  return <Group src={src} group={value ?? { join: "and", items: [] }} path="" fresh={fresh} onFresh={setFresh} onChange={(g) => onChange(g && g.items.length ? g : null)} />;
}

interface GroupProps { src: Src; group: FilterGroup; path: string; fresh: string | null; onFresh(p: string | null): void; onChange(g: FilterGroup | null): void }
function Group({ src, group, path, fresh, onFresh, onChange }: GroupProps) {
  const crm = useCrm();
  const ctx = crm.evalCtx();
  const [adding, setAdding] = useState(false);
  const add = useRef<HTMLButtonElement>(null), field = useRef<HTMLInputElement>(null);
  const [turn, setTurn] = useState(0);                 // another comparison chosen: its value is asked for afresh
  const set = (i: number, x: Condition | FilterGroup | null) => {
    const items = x ? group.items.map((y, k) => (k === i ? x : y)) : group.items.filter((_, k) => k !== i);
    onChange(items.length ? { ...group, items } : null);
    if (!x) { onFresh(null); window.setTimeout(() => add.current?.focus(), 0); }
  };
  return (
    <div className="kcx-when" data-nested={path ? "" : undefined}>
      {group.items.map((item, i) => {
        const p = `${path}.${i}`;
        const lead = i === 0 ? null : i === 1
          ? <Choice label="How conditions join" className="kcx-when-join" value={group.join} options={[{ id: "and", label: "and" }, { id: "or", label: "or" }]} onChange={(join) => onChange({ ...group, join })} />
          : <span className="kcx-when-join">{group.join}</span>;
        const never = isGroup(item) ? null : whyNever(item, ctx);
        const info = isGroup(item) ? null : columnInfo(item.col, ctx);
        return (
          <div key={i} className="kcx-when-row" role="group" aria-label={isGroup(item) ? "A group of conditions" : `Condition ${i + 1}`}>
            {lead}
            {isGroup(item) ? <Group src={src} group={item} path={p} fresh={fresh} onFresh={onFresh} onChange={(g) => set(i, g)} /> : (
              <>
                <span className="kcx-when-attr">{info ? <AttrIcon type={info.type} size={14} /> : <Icon name="alert" size={14} />}<span>{(item.col.via ?? []).map((id) => `${crm.attr(id)?.title ?? "…"} › `).join("")}{info?.title ?? "Deleted attribute"}</span></span>
                {info && !never && <Compare cond={item} info={info} onChange={(c) => { setTurn((n) => n + 1); set(i, c); }} />}
                {info && !never && <ConditionValue key={`${turn}:${info.type}`} src={src} cond={item} info={info} fresh={fresh === p} onChange={(c) => set(i, c)} />}
                <IconButton size="sm" icon="x" label={`Remove ${info?.title ?? "this condition"}`} onClick={() => set(i, null)} />
                {never && <div className="kcx-when-never"><Note tone="warn">{never}</Note></div>}
              </>
            )}
          </div>
        );
      })}
      <button ref={add} type="button" className="kcx-disclose" aria-haspopup="dialog" aria-expanded={adding} onClick={() => setAdding(true)}><Icon name="plus" size={14} />{group.items.length ? "Add another condition" : "Add a condition"}</button>
      <Popover open={adding} anchorRef={add} onClose={() => setAdding(false)} role="dialog" label="What to check" initialFocus={field}>
        <ColumnPickBody src={src} flat inputRef={field} filter={ruleCanRead} onDone={() => setAdding(false)} onPick={(col) => {
          const info = columnInfo(col, ctx);
          if (!info) return;
          onFresh(`${path}.${group.items.length}`);
          onChange({ ...group, items: [...group.items, freshCondition(col, info)] });
        }} />
      </Popover>
    </div>
  );
}
function Compare({ cond, info, onChange }: { cond: Condition; info: NonNullable<ReturnType<typeof columnInfo>>; onChange(c: Condition): void }) {
  // what a record used to be isn't known at the moment it's saved
  const ops = opsFor(info.type, info).filter((op) => op !== "was");
  if (ops.length < 2) return null;
  return <Choice<FilterOp> label={`How ${info.title} compares`} value={cond.op} options={ops.map((op) => ({ id: op, label: OP_LABELS[op] ?? op }))} onChange={(op) => onChange(withOp(cond, info, op))} />;
}
