/* ============================================================
   KANBO — Calendar: what's coming, day under day. Only the days that
   have something, and today always. It grows as you come to its end,
   and the week before is one press away at the top.
   ============================================================ */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTaskDropTarget } from "../../lib/dnd";
import { addDays, dayFull, dayShort, daysFrom, monthFull, monthOf } from "../../lib/cal/days";
import { Button } from "../primitives";
import type { GridProps } from "./parts";
import { byDay, DayRows } from "./grid/DayRows";
import { useHeldTask } from "./grid/useHeldTask";
import "./grid/grid.css";

/** the list stops growing here (the arrows at the top go on from it) */
export const LIST_MAX = 400;
const near = (day: string, today: string) => { const n = daysFrom(today, day); return n === 0 ? "Today" : n === 1 ? "Tomorrow" : n === -1 ? "Yesterday" : ""; };

export function ListDays(p: GridProps) {
  const { days, today, zone, blocks, readOnly, onDropTasks, onOpenDay, onTravel, onMore } = p;
  const root = useRef<HTMLDivElement>(null), end = useRef<HTMLDivElement>(null);
  const on = useMemo(() => byDay(blocks, days, zone), [blocks, days, zone]), shown = useMemo(() => days.filter((d) => d === today || on.get(d)!.length > 0), [days, on, today]);

  /* ---- it grows ---- */
  const ask = useRef(onMore); ask.current = onMore;
  const can = !!onMore && days.length < LIST_MAX;
  // (by itself only while it finds something: an empty year isn't walked through)
  const grew = useRef({ days: 0, shown: -1 });
  useEffect(() => {
    if (days.length !== grew.current.days) { const nothing = days.length > grew.current.days && grew.current.days > 0 && shown.length === grew.current.shown; grew.current = { days: days.length, shown: shown.length }; if (nothing) return; }
    if (!can || typeof IntersectionObserver !== "function" || !end.current) return;
    const o = new IntersectionObserver((e) => { if (e.some((x) => x.isIntersecting)) ask.current?.(); }, { root: root.current, rootMargin: "400px 0px" });
    o.observe(end.current); return () => o.disconnect();
  }, [can, days.length, shown.length]);
  // (days that come in above leave what you were reading where it was)
  const was = useRef({ first: days[0], h: 0 });
  useLayoutEffect(() => {
    const el = root.current; if (!el) return;
    if (days[0] < was.current.first && was.current.h && days[days.length - 1] >= was.current.first) el.scrollTop += el.scrollHeight - was.current.h; else if (days[0] !== was.current.first) el.scrollTop = 0;
    was.current = { first: days[0], h: el.scrollHeight };
  }, [days, shown]);

  // (looked at the week before, and there was nothing: that's said, or the button would seem broken)
  const [looked, setLooked] = useState<string | null>(null), gap = looked && days[0] < looked && shown.length > 0 && shown[0] > days[0] ? [days[0], addDays(shown[0], -1)] : null;
  const [hint, setHint] = useState<string | undefined>();
  const dayUnder = (y: number) => { const all = [...(root.current?.querySelectorAll<HTMLElement>(".kcl-day") ?? [])]; return (all.find((x) => y < x.getBoundingClientRect().bottom) ?? all[all.length - 1])?.dataset.day; };
  const held = useHeldTask((e) => { const d = e.point && dayUnder(e.point.y); setHint(d ? dayShort(d) : undefined); }), gone = () => { held.leave(); setHint(undefined); };
  const drop = useTaskDropTarget({
    target: { kind: "week-slot", id: "calendar", label: "Calendar", data: { listed: false } }, disabled: readOnly, hint,
    onOver: held.over, onLeave: gone, onDrop: (e) => { gone(); const d = e.point && dayUnder(e.point.y); if (d) onDropTasks(e.payload.taskIds, d); },
  });
  const bindDrop = drop.bind.ref, rootRef = useCallback((el: HTMLDivElement | null) => { (root as { current: HTMLDivElement | null }).current = el; bindDrop(el); }, [bindDrop]);
  return (
    <div ref={rootRef} className="kcl" data-narrow={p.narrow || undefined} data-kdnd-target={drop.bind["data-kdnd-target"]}>
      <div className="kcl-in">
        <div className="kcl-edge"><Button size="sm" variant="ghost" onClick={() => { setLooked((was) => (was && was > days[0] ? was : days[0])); onTravel(-7); }}>The week before</Button></div>
        <p className="kcl-none kcl-gap" role="status">{gap && (gap[0] === gap[1] ? `Nothing on ${dayShort(gap[0])}.` : `Nothing between ${dayShort(gap[0])} and ${dayShort(gap[1])}.`)}</p>
        <DayRows p={p} days={shown} blocks={on} head={(d, has) => (
          <div className="kcl-head">
            {(d === shown[0] || monthOf(d) !== monthOf(shown[shown.indexOf(d) - 1])) && <p className="kcl-month">{monthFull(d)}</p>}
            <button type="button" className="kcl-date" aria-label={`${dayFull(d)}: open this day`} onClick={(e) => { e.stopPropagation(); onOpenDay(d); }}><b>{+d.slice(8)}</b><span>{near(d, today) || dayFull(d).split(" ")[0]}</span></button>
            {!has && <p className="kcl-none">Nothing planned.</p>}
          </div>
        )} />
        {shown.every((d) => d === today && !on.get(d)!.length) && <p className="kcl-none kcl-empty">Nothing else until {dayShort(days[days.length - 1])}.</p>}
        <div ref={end} className="kcl-edge">{can ? <Button size="sm" variant="ghost" icon="chevronDown" onClick={() => onMore?.()}>More days</Button> : <p className="kcl-none">That's as far as the list goes: {dayShort(days[days.length - 1])}.</p>}</div>
      </div>
    </div>
  );
}
