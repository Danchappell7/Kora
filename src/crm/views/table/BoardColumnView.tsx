/* One column of a board: its heading, and its cards, of which only the ones on screen are drawn. */
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import type { Row } from "../../../../supabase/functions/_shared/crm/types";
import { Icon } from "../../../components/primitives/Icon";
import { IconButton } from "../../../components/primitives/kit";
import { OptionPill } from "../../kit";
import { BoardCard, type CardApi } from "./BoardCard";
import { CARD, cardHeight, isOverdue, type BoardColumn } from "./boardModel";
import { stack, stackWindow } from "./dragMath";
import type { GridColumn } from "./GridParts";
import { rowId } from "./lines";

export interface CardFacts { lines: GridColumn[]; days: number | null }
/** What a drag asks a column: where its cards are, leaving out the ones in the air. */
export interface ColumnProbe { scroller: HTMLElement; tops: number[]; heights: number[] }

export interface BoardColumnProps {
  col: BoardColumn; x: number; width: number; collapsed: boolean;
  calc: string | null; noun: string; /** more may still come: that's how many are in it so far */ partial?: boolean;
  facts(row: Row): CardFacts;
  selected: ReadonlySet<string>; activeId: string | null; tabId: string | null; peekedId: string | null; landed: ReadonlySet<string>;
  /** being dragged now; `gapAt`: where they'd land here (null: not over this column, or it keeps its own order) */
  moving: ReadonlySet<string> | null; ordered: boolean; gapAt: number | null; gapH: number; over: boolean;
  /** the card being dragged, when it's from this column: it stays in the page until it's let go, or the finger's touch ends with it */ grab: string | null;
  /** cards on their way by keyboard, in this column for now and not saved yet */ carried: readonly string[] | null;
  canAdd: boolean; addLabel: string; adding: boolean; form: ReactNode;
  /** how cards look, how tall each is, and the one being changed */
  labels: boolean; compact: boolean; touch: boolean; editing: { id: string; key: string } | null; comments?: Readonly<Record<string, number>>;
  rev: number; api: CardApi;
  onAdd(): void; onMenu(el: HTMLElement): void; onToggle(): void; /** its name was double-clicked */ onRename?(el: HTMLElement): void; onHeadDown(e: ReactPointerEvent<HTMLElement>): void;
  probe(key: string, p: (() => ColumnProbe | null) | null): void;
}

export const BoardColumnView = memo(function BoardColumnView(p: BoardColumnProps) {
  const { col, collapsed, facts, moving, ordered, gapAt, gapH, api } = p;
  const scroller = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ top: 0, h: 800 });
  const rows = useMemo(() => (moving && ordered ? col.rows.filter((r) => !moving.has(rowId(r))) : col.rows), [col.rows, moving, ordered]);
  const cards = useMemo(() => rows.map(facts), [rows, facts]);
  const heights = useMemo(() => cards.map((f) => cardHeight(f.lines.length, f.days != null && !p.compact)), [cards, p.compact]);
  const tops = useMemo(() => stack(heights, CARD.gap), [heights]);
  const latest = useRef({ tops, heights });
  latest.current = { tops, heights };

  const { probe } = p;
  useEffect(() => {
    probe(col.key, () => (scroller.current ? { scroller: scroller.current, ...latest.current } : null));
    return () => probe(col.key, null);
  }, [probe, col.key]);
  const read = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    const top = Math.floor(el.scrollTop / 100) * 100, h = el.clientHeight || 800;
    setView((v) => (v.top === top && v.h === h ? v : { top, h }));
  }, []);
  useLayoutEffect(() => {
    read();
    const el = scroller.current;
    if (!el || typeof ResizeObserver !== "function") return;
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, [read, collapsed]);

  // the card with focus stays drawn, and comes into view when the keyboard moves to it
  const activeAt = p.activeId ? rows.findIndex((r) => rowId(r) === p.activeId) : -1;
  // so does the one that's been grabbed; in a list's own order the others close up over it, and it waits unseen where it was
  const grabAt = p.grab ? rows.findIndex((r) => rowId(r) === p.grab) : -1, unseen = p.grab && grabAt < 0 ? col.rows.findIndex((r) => rowId(r) === p.grab) : -1;
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || activeAt < 0 || !el.contains(document.activeElement) && document.activeElement !== document.body) return;
    const { tops: t, heights: h } = latest.current, a = t[activeAt], b = a + h[activeAt], hgt = el.clientHeight || 800;
    if (a < el.scrollTop) el.scrollTop = Math.max(0, a - 8);
    else if (b + 8 > el.scrollTop + hgt) el.scrollTop = b + 8 - hgt;
    read();
  }, [activeAt, p.activeId, read]);

  const n = col.rows.length, count = `${n.toLocaleString("en-GB")}${p.partial ? "…" : ""}`;
  const name = `${col.title}, ${count} ${p.noun}`;
  const overdue = (f: CardFacts) => isOverdue(f.days, col.option);
  if (collapsed) {
    return (
      <section className="kct-col" data-collapsed="" data-over={p.over || undefined} data-colkey={col.key} aria-label={name} style={{ transform: `translateX(${p.x}px)`, width: p.width }}>
        <button type="button" className="kct-colshut" aria-expanded={false} aria-label={`Open ${name}`} onClick={p.onToggle}>
          <Icon name="chevronRight" size={14} sw={2} /><span className="kct-count">{count}</span><span className="kct-colshuttitle">{col.title}</span>
        </button>
      </section>
    );
  }
  const [from, to] = stackWindow(tops, view.top, view.h);
  const also = [...new Set([activeAt, grabAt])].filter((i) => i >= 0 && (i < from || i >= to)).sort((a, b) => a - b);
  const drawn = [...also.filter((i) => i < from), ...Array.from({ length: to - from }, (_, i) => from + i), ...also.filter((i) => i >= to)];
  const total = tops[rows.length] + (gapAt != null ? gapH + CARD.gap : 0);
  /** the grabbed card, out of sight in the place it left (same place among its neighbours, so nothing is taken out of the page and put back) */
  const waiting = () => {
    const row = col.rows[unseen], f = facts(row);
    return <BoardCard key={rowId(row)} id={rowId(row)} row={row} lines={f.lines} height={cardHeight(f.lines.length, f.days != null && !p.compact)} y={0} days={f.days} late={false} stage={col.title} target={null} ticked={false} tab={false} lifted unseen landed={false} peeked={false} rev={p.rev} api={api} labels={p.labels} compact={p.compact} touch={p.touch} editing={null} comments={0} label={row.record.name || "Unnamed"} />;
  };
  const before = unseen < 0 ? -1 : col.rows.slice(0, unseen).filter((r) => !moving?.has(rowId(r))).length, waitAt = drawn.filter((i) => i < before).length;
  return (
    <section className="kct-col" data-over={p.over || undefined} data-colkey={col.key} aria-label={name} style={{ transform: `translateX(${p.x}px)`, width: p.width }}>
      <header className="kct-colhead" onPointerDown={p.onHeadDown} onDoubleClick={(e) => { if (!(e.target as HTMLElement).closest("button")) p.onRename?.(e.currentTarget); }}>
        <span className="kct-coltitle">{col.option ? <OptionPill option={col.option} dot /> : <span className="kct-nopill">{col.title}</span>}</span>
        <span className="kct-count">{count}</span>
        {p.calc && <span className="kct-colcalc">{p.calc}</span>}
        <span className="kct-colbtns" data-kct-nodrag="">
          {p.canAdd && <IconButton icon="plus" size="sm" label={`Add in ${col.title}`} onClick={p.onAdd} />}
          <IconButton icon="more" size="sm" label={`${col.title} column`} aria-haspopup="menu" onClick={(e) => p.onMenu(e.currentTarget)} />
        </span>
      </header>
      {p.adding && <div className="kct-coladd" data-kct-nodrag="">{p.form}</div>}
      <div ref={scroller} className="kct-colscroll" onScroll={read}>
        <ul className="kct-cards" style={{ height: total }} aria-label={name}>
          {(unseen < 0 ? drawn : [...drawn.slice(0, waitAt), -1, ...drawn.slice(waitAt)]).map((i) => {
            if (i < 0) return waiting();
            const row = rows[i], id = rowId(row), f = cards[i];
            return (
              <BoardCard key={id} id={id} row={row} lines={f.lines} height={heights[i]} y={tops[i] + (gapAt != null && i >= gapAt ? gapH + CARD.gap : 0)} days={f.days} late={overdue(f)} stage={col.title} target={col.option?.targetDays ?? null}
                ticked={p.selected.has(id)} tab={p.tabId === id} lifted={!!moving?.has(id)} carried={!!p.carried?.includes(id)} landed={p.landed.has(id)} peeked={p.peekedId === row.record.id} rev={p.rev} api={api} labels={p.labels} compact={p.compact} touch={p.touch} editing={p.editing?.id === id ? p.editing.key : null} comments={p.comments?.[row.record.id] ?? 0}
                label={`${row.record.name || "Unnamed"}, ${col.title}, ${i + 1} of ${rows.length}`} />
            );
          })}
          {gapAt != null && <li className="kct-gap" aria-hidden="true" style={{ transform: `translateY(${gapAt < rows.length ? tops[gapAt] : tops[rows.length]}px)`, height: gapH }} />}
        </ul>
        {!n && !moving && !p.adding && <p className="kct-colempty">Nothing here yet</p>}
      </div>
      {p.canAdd && !p.adding && <button type="button" className="kct-coladdbtn" onClick={p.onAdd}><Icon name="plus" size={14} sw={2} />{p.addLabel}</button>}
    </section>
  );
});
