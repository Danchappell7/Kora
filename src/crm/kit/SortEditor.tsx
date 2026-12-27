/* KANBO CRM KIT: the order of a view. First line first; drag, or ⌥↑↓, to change which counts most. */
import { useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { columnInfo, isArchived } from "../../../supabase/functions/_shared/crm/filter";
import type { Sort } from "../../../supabase/functions/_shared/crm/types";
import type { ColumnInfo, SortEditorProps } from "../contracts";
import { useCrm } from "../data/store";
import { Icon } from "../../components/primitives/Icon";
import { AttrIcon } from "./atoms";
import { useRowDrag } from "./base";
import { ColumnPicker, colKey } from "./ColumnPicker";
import { Choice } from "./filterParts";

/** What up and down mean for this kind of value. */
export function sortWords(info: ColumnInfo | null): { asc: string; desc: string } {
  const t = info?.type === "formula" ? info.attr?.config.output ?? "text" : info?.type;
  switch (t) {
    case "number": case "currency": case "rating": return { asc: "Lowest first", desc: "Highest first" };
    case "strength": return info?.attr?.config.comms === "strongest" ? { asc: "A to Z", desc: "Z to A" } : { asc: "Weakest first", desc: "Strongest first" };
    case "tasks": return { asc: "Soonest first", desc: "Latest first" };
    case "date": case "timestamp": case "interaction": return { asc: "Oldest first", desc: "Newest first" };
    case "checkbox": return { asc: "Not ticked first", desc: "Ticked first" };
    case "select": case "status": return { asc: "First option first", desc: "Last option first" };
    case "lists": return { asc: "Fewest first", desc: "Most first" };
    default: return { asc: "A to Z", desc: "Z to A" };
  }
}
export function SortEditor({ src, value, onChange }: SortEditorProps) {
  const crm = useCrm();
  const ctx = crm.evalCtx();
  const [pick, setPick] = useState<number | null>(null);        // the line choosing its column; value.length for a new one
  const anchor = useRef<HTMLElement | null>(null), box = useRef<HTMLDivElement>(null);
  const move = (from: number, to: number) => { if (to < 0 || to >= value.length || from === to) return; const next = [...value]; next.splice(to, 0, next.splice(from, 1)[0]); onChange(next); };
  // (a sort by an archived attribute is kept, for when that's restored, but it isn't sorting any more)
  const drawn = value.map((s, i) => ({ s, i })).filter(({ s }) => !isArchived(s.col, ctx)), nth = (at: number) => drawn[at]?.i ?? -1;
  const { dragging, grip } = useRowDrag({ row: ".kck-sort-line", count: drawn.length, onMove: (from, to) => move(nth(from), nth(to)) });
  const keys = (at: number) => (e: KeyboardEvent) => {
    if (!e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
    e.preventDefault(); e.stopPropagation();
    const to = at + (e.key === "ArrowUp" ? -1 : 1);
    move(nth(at), nth(to));
    window.setTimeout(() => box.current?.querySelectorAll<HTMLElement>("[data-sort-col]")[Math.max(0, Math.min(drawn.length - 1, to))]?.focus(), 0);
  };
  const start = (el: HTMLElement, i: number) => { anchor.current = el; setPick(i); };
  return (
    <div ref={box} className="kck-sort" role="group" aria-label="Sort">
      {!drawn.length && <div className="kck-tip kck-sort-none">No sort yet. Rows show in the order they were added.</div>}
      {drawn.map(({ s, i }, at) => {
        const info = columnInfo(s.col, ctx), w = sortWords(info);
        return (
          <div key={i} className="kck-sort-line" data-dragging={dragging === at || undefined} onKeyDown={keys(at)} role="group" aria-label={`${at ? "Then by" : "Sort by"} ${info?.title ?? "a deleted attribute"}`}>
            <span className="kck-tool kck-grip" aria-hidden="true" title="Drag to change the order (⌥↑↓)" {...grip(at)}><svg width="10" height="14" viewBox="0 0 10 14"><path d="M3 3h.01M7 3h.01M3 7h.01M7 7h.01M3 11h.01M7 11h.01" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg></span>
            <button type="button" className="kck-select kck-col" data-sort-col="" aria-haspopup="dialog" aria-expanded={pick === i} aria-label={`Sort by: ${info?.title ?? "deleted attribute"}`} onClick={(e) => start(e.currentTarget, i)}>
              {info ? <AttrIcon type={info.type} size={14} /> : <Icon name="alert" size={14} sw={1.75} />}<span>{info?.title ?? "Deleted attribute"}</span><Icon name="chevronDown" size={12} sw={1.75} />
            </button>
            <Choice label="Order" value={s.dir} options={[{ id: "asc", label: w.asc }, { id: "desc", label: w.desc }]} onChange={(dir) => onChange(value.map((x, k) => (k === i ? { ...x, dir } : x)))} />
            <button type="button" className="kck-tool" aria-label={`Stop sorting by ${info?.title ?? "this"}`} onClick={() => onChange(value.filter((_, k) => k !== i))}><Icon name="x" size={14} sw={1.75} /></button>
          </div>
        );
      })}
      <div className="kck-adders">
        <button type="button" className="kck-add" aria-haspopup="dialog" onClick={(e) => start(e.currentTarget, value.length)}><Icon name="plus" size={14} sw={1.75} />{drawn.length ? "Then by" : "Add sort"}</button>
        {drawn.length > 1 && <button type="button" className="kck-link" onClick={() => onChange([])}>Clear all</button>}
      </div>
      <ColumnPicker src={src} open={pick !== null} anchorRef={anchor as RefObject<HTMLElement>} onClose={() => setPick(null)}
        onPick={(col) => {
          const i = pick ?? value.length, type = columnInfo(col, ctx)?.type;
          // new things are looked for newest and biggest first
          const dir: Sort["dir"] = type === "date" || type === "timestamp" || type === "interaction" || type === "currency" || type === "number" || type === "rating" || type === "strength" ? "desc" : "asc";
          const rest = value.filter((x, k) => k === i || colKey(x.col) !== colKey(col));
          onChange(i < value.length ? rest.map((x) => (x === value[i] ? { ...x, col } : x)) : [...rest, { col, dir }]);
        }} />
    </div>
  );
}
