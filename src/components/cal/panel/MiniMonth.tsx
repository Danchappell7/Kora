/* KANBO — Calendar: a small month to find a day in. The days the page shows are marked, and days with something on them have a dot. */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { addDays, addMonths, dayFull, monthFull, monthGrid, monthOf, weekdayShort, weekNumber } from "../../../lib/cal/days";
import { IconButton } from "../../primitives";
import type { PanelProps } from "../parts";

export function MiniMonth({ anchor, days, today, prefs, onGo, busyDays }: Pick<PanelProps, "anchor" | "days" | "today" | "prefs" | "onGo"> & { busyDays: ReadonlySet<string> }) {
  const [month, setMonth] = useState(monthOf(anchor)), box = useRef<HTMLDivElement>(null), [at, setAt] = useState(anchor), typed = useRef(false);
  useEffect(() => { setMonth(monthOf(anchor)); setAt(anchor); }, [anchor]);
  useEffect(() => { if (typed.current) { typed.current = false; box.current?.querySelector<HTMLElement>(`[data-day="${at}"]`)?.focus(); } }, [at, month]);
  const grid = useMemo(() => monthGrid(month + "-01", prefs.startsOn), [month, prefs.startsOn]), on = useMemo(() => new Set(days), [days]), whole = days.length > 9;
  const turn = (by: number) => { const m = addMonths(month + "-01", by); setMonth(monthOf(m)); setAt(m); };
  const keys = (e: KeyboardEvent) => {
    const to = { ArrowLeft: addDays(at, -1), ArrowRight: addDays(at, 1), ArrowUp: addDays(at, -7), ArrowDown: addDays(at, 7), PageUp: addMonths(at, -1), PageDown: addMonths(at, 1) }[e.key];
    if (!to) return;
    e.preventDefault(); e.stopPropagation(); typed.current = true; setAt(to); setMonth(monthOf(to));
  };
  const last = grid.includes(at) ? at : grid[0];
  return (
    <div className="kcp-mini" data-weeks={prefs.weekNumbers || undefined}>
      <div className="kcp-minihead"><h3 aria-live="polite">{monthFull(month + "-01")}</h3><IconButton icon="chevronLeft" size="sm" label="Month before" onClick={() => turn(-1)} /><IconButton icon="chevronRight" size="sm" label="Month after" onClick={() => turn(1)} /></div>
      <div className="kcp-minigrid" role="grid" aria-label={monthFull(month + "-01")} ref={box} onKeyDown={keys}>
        <div role="row">{prefs.weekNumbers && <span />}{grid.slice(0, 7).map((d) => <span key={d} role="columnheader" aria-label={weekdayShort(d)}>{weekdayShort(d)[0]}</span>)}</div>
        {Array.from({ length: grid.length / 7 }, (_, w) => grid.slice(w * 7, w * 7 + 7)).map((week) => (
          <div key={week[0]} role="row">
            {prefs.weekNumbers && <span className="kcp-miniweek" role="rowheader" aria-label={`Week ${weekNumber(week[3])}`}>{weekNumber(week[3])}</span>}
            {week.map((d) => (
              <span key={d} role="gridcell" aria-selected={!whole && on.has(d)} data-on={(!whole && on.has(d)) || undefined} data-first={!on.has(addDays(d, -1)) || d === week[0] || undefined} data-last={!on.has(addDays(d, 1)) || d === week[6] || undefined}>
                <button type="button" data-day={d} tabIndex={d === last ? 0 : -1} data-today={d === today || undefined} data-out={monthOf(d) !== month || undefined} aria-current={d === today ? "date" : undefined} aria-label={dayFull(d) + (busyDays.has(d) ? ", something on" : "")} onClick={() => { setAt(d); onGo(d); }}>
                  {+d.slice(8)}{busyDays.has(d) && <i aria-hidden="true" />}
                </button>
              </span>))}
          </div>))}
      </div>
    </div>
  );
}
