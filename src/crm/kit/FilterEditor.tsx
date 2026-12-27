/* ============================================================
   KANBO CRM KIT: the whole filter. Conditions joined by And or Or, in groups
   up to three deep. Unfinished ones count for nothing, so the rows behind
   never vanish while you're half way through.
   ============================================================ */
import { useRef, useState, type RefObject } from "react";
import { columnInfo, countConditions, forView, isShelved } from "../../../supabase/functions/_shared/crm/filter";
import type { ColumnRef, Condition, FilterGroup } from "../../../supabase/functions/_shared/crm/types";
import type { Src } from "../contracts";
import { useCrm } from "../data/store";
import { Icon } from "../../components/primitives/Icon";
import { ColumnPicker } from "./ColumnPicker";
import { Menu } from "./Menu";
import { Choice, ColumnChoice, ConditionValue, FilterIn, MAX_DEPTH, OpChoice, freshCondition, isGroup, useAsking, useFilterPlace } from "./filterParts";
import type { FilterEditorProps } from "./types";
import { plural } from "./base";

type Path = number[];
const at = (g: FilterGroup, p: Path): FilterGroup => p.reduce<FilterGroup>((x, i) => x.items[i] as FilterGroup, g);
const put = (g: FilterGroup, p: Path, fn: (x: FilterGroup) => FilterGroup): FilterGroup => (p.length ? { ...g, items: g.items.map((x, i) => (i === p[0] ? put(x as FilterGroup, p.slice(1), fn) : x)) } : fn(g));
/** Groups with nothing in them go; an empty filter is no filter. */
function tidy(g: FilterGroup): FilterGroup | null {
  const clean = (x: FilterGroup, root: boolean): FilterGroup | null => {
    const items = x.items.map((i) => (isGroup(i) ? clean(i, false) : i)).filter((i): i is Condition | FilterGroup => !!i);
    return items.length || root ? { ...x, items } : null;
  };
  const out = clean(g, true);
  return out && out.items.length ? out : null;
}

export function FilterEditor({ src, value, onChange, matches, me, since, view }: FilterEditorProps) {
  const crm = useCrm();
  const [bare, setBare] = useState<Path | null>(null);          // a group just added, still without a condition
  const [fresh, setFresh] = useState<string | null>(null);       // the condition just added: its value takes focus
  const root: FilterGroup = value ?? { join: "and", items: [] };
  const change = (g: FilterGroup) => onChange(tidy(g));
  const box = useRef<HTMLDivElement>(null);
  /** a group that never got a condition has gone, and the button that asked for it is where the cursor was */
  const noGroup = (p: Path) => { setBare(null); window.setTimeout(() => { if (document.activeElement === document.body) box.current?.querySelector<HTMLElement>(`[data-group="${p.slice(0, -1).join(".")}"]`)?.focus({ preventScroll: true }); }, 0); };
  const addTo = (p: Path, col: ColumnRef) => {
    const info = columnInfo(col, crm.evalCtx());
    if (!info) return;
    const c = freshCondition(col, info);
    if (bare && bare.join() === p.join()) {
      const parent = p.slice(0, -1);
      setBare(null);
      setFresh([...parent, at(root, parent).items.length, 0].join("."));
      change(put(root, parent, (g) => ({ ...g, items: [...g.items, { join: g.join === "and" ? "or" : "and", items: [c] }] })));
      return;
    }
    setFresh([...p, at(root, p).items.length].join("."));
    change(put(root, p, (g) => ({ ...g, items: [...g.items, c] })));
  };
  const ctx = view ? forView(crm.evalCtx()) : crm.evalCtx(), done = countConditions(value, ctx), some = !!value && !(view && isShelved(value, ctx));
  return (
    <FilterIn me={me} since={since} view={view}><div ref={box} className="kck-filter" role="group" aria-label="Filter">
      <Group src={src} group={root} path={[]} depth={1} bare={bare} fresh={fresh}
        onItem={(p, x) => { setFresh(null); change(put(root, p.slice(0, -1), (g) => ({ ...g, items: x ? g.items.map((y, i) => (i === p[p.length - 1] ? x : y)) : g.items.filter((_, i) => i !== p[p.length - 1]) }))); if (!x) window.setTimeout(() => { if (document.activeElement === document.body) box.current?.querySelector<HTMLElement>("[data-add]")?.focus({ preventScroll: true }); }, 0); }}
        onJoin={(p, join) => change(put(root, p, (g) => ({ ...g, join })))}
        onAdd={addTo} onBare={setBare} onNone={noGroup}
        onDouble={(p) => change(put(root, p.slice(0, -1), (g) => { const i = p[p.length - 1]; return { ...g, items: [...g.items.slice(0, i + 1), JSON.parse(JSON.stringify(g.items[i])) as Condition | FilterGroup, ...g.items.slice(i + 1)] }; }))}
        onWrap={(p) => change(put(root, p.slice(0, -1), (g) => ({ ...g, items: g.items.map((x, i) => (i === p[p.length - 1] ? { join: g.join === "and" ? "or" : "and", items: [x] } as FilterGroup : x)) })))}
        onUnwrap={(p) => change(put(root, p.slice(0, -1), (g) => ({ ...g, items: g.items.flatMap((x, i) => (i === p[p.length - 1] && isGroup(x) ? x.items : [x])) })))} />
      {(matches !== undefined || some) && (
        <div className="kck-filter-foot">
          <span aria-live="polite">{matches !== undefined && done > 0 ? `Matches ${matches.toLocaleString("en-GB")}` : some && !done ? "Finish a condition to filter" : ""}</span>
          {some && <button type="button" className="kck-link" onClick={() => { setBare(null); onChange(null); }}>Clear all</button>}
        </div>
      )}
    </div></FilterIn>
  );
}

interface GroupProps {
  src: Src; group: FilterGroup; path: Path; depth: number; bare: Path | null; fresh: string | null;
  onItem(p: Path, x: Condition | FilterGroup | null): void; onJoin(p: Path, j: "and" | "or"): void; onAdd(p: Path, col: ColumnRef): void; onBare(p: Path | null): void; onNone(p: Path): void;
  onDouble(p: Path): void; onWrap(p: Path): void; onUnwrap(p: Path): void;
}
function Group(g: GroupProps) {
  const { src, group, path, depth, bare, fresh } = g;
  const bareHere = !!bare && bare.length === path.length + 1 && bare.slice(0, -1).join() === path.join();
  const n = group.items.length;
  const crm = useCrm(), { view } = useFilterPlace();
  const lines = group.items.map((item, i) => ({ item, i })).filter((x) => !view || !isShelved(x.item, crm.evalCtx()));
  return (
    <div className="kck-group-box" data-depth={depth}>
      {lines.map(({ item, i }, at) => {
        const p = [...path, i];
        const lead = at === 0 ? <span className="kck-join">Where</span>
          : at === 1 ? <Choice label="How conditions join" className="kck-join" value={group.join} options={[{ id: "and", label: "And" }, { id: "or", label: "Or" }]} onChange={(j) => g.onJoin(path, j)} />
            : <span className="kck-join kck-quiet">{group.join === "and" ? "And" : "Or"}</span>;
        return (
          <div key={i} className="kck-cond-line" role="group" aria-label={isGroup(item) ? `Group of ${plural(item.items.filter((x) => !view || !isShelved(x, crm.evalCtx())).length, "condition")}` : `Condition ${at + 1}`}>
            {lead}
            {isGroup(item)
              ? <div className="kck-subgroup"><Group {...g} group={item} path={p} depth={depth + 1} /><RowMenu onRemove={() => g.onItem(p, null)} onDouble={() => g.onDouble(p)} onUnwrap={() => g.onUnwrap(p)} group /></div>
              : <ConditionRow src={src} cond={item} fresh={fresh === p.join(".")} onChange={(c) => g.onItem(p, c)} menu={<RowMenu onRemove={() => g.onItem(p, null)} onDouble={() => g.onDouble(p)} onWrap={depth < MAX_DEPTH ? () => g.onWrap(p) : undefined} />} />}
          </div>
        );
      })}
      {bareHere && (
        <div className="kck-cond-line">
          <span className="kck-join kck-quiet">{lines.length ? (group.join === "and" ? "And" : "Or") : "Where"}</span>
          <div className="kck-subgroup"><div className="kck-group-box" data-depth={depth + 1}><Adder src={src} label="Add condition" autoOpen onPick={(c) => g.onAdd(bare!, c)} onShut={() => g.onNone(bare!)} /></div></div>
        </div>
      )}
      <div className="kck-adders">
        <Adder src={src} label="Add condition" onPick={(c) => g.onAdd(path, c)} main={!lines.length && depth === 1} />
        {depth < MAX_DEPTH && <button type="button" className="kck-add" data-group={path.join(".")} onClick={() => g.onBare([...path, n])}><Icon name="layers" size={14} sw={1.75} />Add group</button>}
      </div>
    </div>
  );
}
function Adder({ src, label, onPick, onShut, autoOpen, main }: { src: Src; label: string; onPick(c: ColumnRef): void; onShut?(): void; autoOpen?: boolean; main?: boolean }) {
  const btn = useRef<HTMLButtonElement>(null), { since } = useFilterPlace();
  const [open, setOpen] = useState(!!autoOpen);
  const picked = useRef(false);
  return (
    <>
      <button ref={btn} type="button" className="kck-add" data-add={main || !autoOpen ? "" : undefined} aria-haspopup="dialog" aria-expanded={open} onClick={() => { picked.current = false; setOpen(true); }}><Icon name="plus" size={14} sw={1.75} />{label}</button>
      <ColumnPicker src={src} since={since} open={open} anchorRef={btn as RefObject<HTMLElement>} onPick={(c) => { picked.current = true; onPick(c); }} onClose={() => { setOpen(false); if (!picked.current) onShut?.(); }} />
    </>
  );
}
export function ConditionRow({ src, cond, onChange, fresh, menu }: { src: Src; cond: Condition; onChange(c: Condition): void; fresh?: boolean; menu?: JSX.Element }) {
  const crm = useCrm();
  const info = columnInfo(cond.col, crm.evalCtx());
  const { asking, turn, change } = useAsking(onChange, fresh);
  return (
    <div className="kck-cond">
      <div className="kck-cond-in">
        <ColumnChoice src={src} cond={cond} info={info} onChange={change} />
        {info && <OpChoice cond={cond} info={info} onChange={change} />}
        {info && <ConditionValue key={`${info.type}:${turn}`} src={src} cond={cond} info={info} onChange={onChange} fresh={asking} />}
      </div>
      {menu}
    </div>
  );
}
function RowMenu({ onRemove, onDouble, onWrap, onUnwrap, group }: { onRemove(): void; onDouble(): void; onWrap?(): void; onUnwrap?(): void; group?: boolean }) {
  const btn = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const what = group ? "group" : "condition";
  return (
    <span className="kck-row-tools">
      <button ref={btn} type="button" className="kck-tool" aria-label={`More for this ${what}`} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(true)}><Icon name="more" size={14} sw={2.5} /></button>
      <button type="button" className="kck-tool" aria-label={`Remove this ${what}`} onClick={onRemove}><Icon name="x" size={14} sw={1.75} /></button>
      <Menu open={open} anchorRef={btn as RefObject<HTMLElement>} onClose={() => setOpen(false)} align="end" label={`This ${what}`} items={[
        { id: "double", label: "Duplicate", icon: "copy", onSelect: onDouble },
        ...(onWrap ? [{ id: "wrap", label: "Turn into a group", icon: "layers", onSelect: onWrap }] : []),
        ...(onUnwrap ? [{ id: "unwrap", label: "Take out of the group", icon: "list", onSelect: onUnwrap }] : []),
        { id: "remove", label: "Remove", icon: "trash", danger: true, divider: true, onSelect: onRemove },
      ]} />
    </span>
  );
}
