/* ============================================================
   KANBO — Calendar: a month, in whole weeks. Bars lie over their days;
   under them the day's events and then its tasks, as many as fit, and
   "4 more" for the rest. A thing is carried to another day, an empty
   day pressed or several drawn over; scrolling or swiping goes to the
   next month. On a phone a day is its number with dots, and the day
   you press is written out under the month.
   ============================================================ */
import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useTaskDropTarget } from "../../lib/dnd";
import { blockDays } from "../../lib/cal/blocks";
import { dayFull, dayShort, isWeekend, monthFull, monthOf, weekdayShort, weekOfDays } from "../../lib/cal/days";
import { fillWeek, isBar, type Bar } from "../../lib/cal/lanes";
import type { Block } from "../../lib/cal/types";
import { Button } from "../primitives";
import { Popover } from "../primitives/Popover";
import type { GridProps } from "./parts";
import { BAR_H, BarView, barStyle } from "./grid/BlockView";
import { DayRows, onDay } from "./grid/DayRows";
import { createLive, useLive, type Live } from "./grid/live";
import { paint } from "./grid/paint";
import { KEYS_HELP_MONTH, useBlockKeys, type Stop } from "./grid/useBlockKeys";
import { useGestures, type MonthEls } from "./grid/useGestures";
import { useHeldTask } from "./grid/useHeldTask";
import { useMonthSlide } from "./grid/useMonthSlide";
import "./grid/grid.css";

/** the day's number with the room round it */
const TOP = 30;
/** weeks of the days that are shown, and the month they're of: the days of others are faint */
const weeksOf = (days: string[], weekends: boolean) => Array.from({ length: Math.ceil(days.length / 7) }, (_, w) => days.slice(w * 7, w * 7 + 7).filter((d) => weekends || !isWeekend(d))).filter((w) => w.length);
export const monthShown = (days: string[]) => monthOf(days[Math.min(10, days.length - 1)]);

export function MonthGrid(p: GridProps) { return p.narrow ? <PhoneMonth {...p} /> : <WideMonth {...p} />; }

function WideMonth(p: GridProps) {
  const { days, today, now, zone, prefs, blocks, selected, readOnly, onDropTasks, onToggleTask, onOpenDay, onTravel } = p;
  const root = useRef<HTMLDivElement>(null), area = useRef<HTMLDivElement>(null), help = useId();
  const weeks = useMemo(() => weeksOf(days, prefs.weekends), [days, prefs.weekends]), month = monthShown(days), cols = weeks[0]?.length ?? 7;
  const [live] = useState(createLive), [said, setSaid] = useState(""), [lifted, setLifted] = useState<ReadonlySet<string> | null>(null), [lines, setLines] = useState(4);

  /* ---- as many as fit ---- */
  useLayoutEffect(() => {
    const el = area.current; if (!el) return;
    const see = () => { const h = el.clientHeight / weeks.length; if (h > 0) setLines(Math.max(2, Math.floor((Math.max(h, 92) - TOP - 2) / BAR_H))); };
    see(); if (typeof ResizeObserver !== "function") return;
    const o = new ResizeObserver(see); o.observe(el); return () => o.disconnect();
  }, [weeks.length]);
  const filled = useMemo(() => weeks.map((w) => fillWeek(blocks, w, zone, lines)), [blocks, lines, weeks, zone]);

  /* ---- which day is under a point ---- */
  const el = useRef<MonthEls | null>(null), at = useRef(weeks); at.current = weeks;
  el.current ??= {
    dayAt(x, y) {
      const rows = [...(area.current?.querySelectorAll<HTMLElement>("[data-week]") ?? [])], rects = rows.map((r) => r.getBoundingClientRect());
      let w = rects.findIndex((r) => y < r.bottom); if (w < 0) w = rects.length - 1;
      const r = rects[w], row = at.current[w] ?? at.current[0], box = r.width ? (x - r.left) / (r.width / row.length) : 0;
      return row[Math.min(row.length - 1, Math.max(0, Math.floor(box)))];
    },
    rectOf: (day) => area.current?.querySelector(`[data-day="${day}"]`)?.getBoundingClientRect(),
  };
  const els = useRef({ root, scroller: area, canvas: area, bars: area }).current, slide = useMonthSlide(root, area, onTravel);
  const g = useGestures(p, els, live, slide, setSaid, setLifted, el.current);
  const stops = useMemo<Stop[]>(() => filled.flatMap((f, w) => [...f.shown].sort((a, b) => a.c0 - b.c0 || a.row - b.row).map((x) => ({ id: x.b.id, col: w * 7 + x.c0, minute: x.row }))).filter((s, i, all) => all.findIndex((z) => z.id === s.id) === i), [filled]);
  const keys = useBlockKeys(p, root, stops, live, setSaid, setLifted, "month");
  const tab = [keys.at, ...selected].find((id) => id && stops.some((s) => s.id === id)) ?? stops.find((s) => weeks[Math.floor(s.col / 7)][s.col % 7] >= today)?.id ?? stops[0]?.id;

  const [hint, setHint] = useState<string | undefined>(), [over, setOver] = useState<string | null>(null);
  const held = useHeldTask((e) => { if (!e.point) return; const d = el.current!.dayAt(e.point.x, e.point.y); setOver(d); setHint(dayShort(d)); }), gone = () => { held.leave(); setOver(null); setHint(undefined); };
  const drop = useTaskDropTarget({
    target: { kind: "week-slot", id: "calendar", label: "Calendar", data: { listed: false } }, disabled: readOnly, hint,
    onOver: held.over, onLeave: gone,
    onDrop: (e) => { gone(); if (e.point) onDropTasks(e.payload.taskIds, el.current!.dayAt(e.point.x, e.point.y)); },
  });
  const bindDrop = drop.bind.ref, rootRef = useCallback((x: HTMLDivElement | null) => { (root as { current: HTMLDivElement | null }).current = x; bindDrop(x); }, [bindDrop]);

  const [more, setMore] = useState<string | null>(null), from = useRef<HTMLElement | null>(null);
  useEffect(() => setMore(null), [days]);
  const view = (x: Bar) => ({ sel: selected.has(x.b.id), past: x.b.end <= now && x.b.kind !== "draft", lifted: !!lifted?.has(x.b.id), line: x.b.kind === "task" || (!isBar(x.b) && x.b.kind !== "draft") });
  return (
    <div ref={rootRef} className="kmg" data-weeks={weeks.length} data-numbers={prefs.weekNumbers || undefined} data-kdnd-target={drop.bind["data-kdnd-target"]} style={{ "--n": cols } as CSSProperties}
      onPointerDown={g.onPointerDown} onClick={g.onClick} onContextMenu={g.onContextMenu} onKeyDown={keys.onKeyDown} onKeyUp={keys.onKeyUp} onFocus={keys.onFocus}>
      <p id={help} hidden>{KEYS_HELP_MONTH}</p>
      <div role="status" aria-live="polite" className="sr-only">{said}</div>
      <div className="kmg-names" aria-hidden="true">{weeks[0].map((d) => <span key={d} data-weekend={isWeekend(d) || undefined}>{weekdayShort(d)}</span>)}</div>
      <div ref={area} className="kmg-weeks">
        {weeks.map((w, i) => (
          <div key={w[0]} className="kmg-row">
            {prefs.weekNumbers && <span className="kmg-weekno" title={`Week ${weekOfDays(w)}`}>{weekOfDays(w)}</span>}
            <div className="kmg-week" data-week={w[0]}>
              {w.map((d, c) => <Cell key={d} day={d} c={c} cols={cols} today={d === today} out={monthOf(d) !== month} over={d === over} onOpen={onOpenDay} />)}
              <div className="kmg-lines">
                {filled[i].shown.map((x) => <BarView key={x.b.id} x={x} cols={cols} shift={0} zone={zone} twelve={prefs.twelve} help={help} onToggle={readOnly ? undefined : onToggleTask} tab={x.b.id === tab && !(x.cutL && i > 0)} {...view(x)} />)}
                {filled[i].more.map((m, c) => m > 0 && <button key={w[c]} type="button" className="kcg-more" style={barStyle({ c0: c, c1: c, row: lines - 1 }, cols, 0)} aria-haspopup="dialog" aria-expanded={more === w[c]} aria-label={`${m} more on ${dayFull(w[c])}`}
                  onClick={(e) => { from.current = e.currentTarget; setMore(w[c]); }}>{m} more</button>)}
                <FloatWeek live={live} week={w} zone={zone} twelve={prefs.twelve} />
              </div>
            </div>
          </div>
        ))}
      </div>
      <Popover open={!!more} anchorRef={from} onClose={() => setMore(null)} role="dialog" label={more ? dayFull(more) : undefined} minWidth={280} className="kmg-pop">
        {more && <div {...STAY}>
          <div className="kmg-pophead"><b>{dayFull(more)}</b><Button size="sm" variant="ghost" onClick={() => onOpenDay(more)}>Open this day</Button></div>
          <DayRows p={{ ...p, onSelect: (id, how) => { setMore(null); p.onSelect(id, how); } }} days={[more]} bare />
        </div>}
      </Popover>
    </div>
  );
}
/** what's done inside isn't also done to the month behind it (React hands it on, wherever it's drawn) */
const stop = (e: { stopPropagation(): void }) => e.stopPropagation();
const STAY = { onPointerDown: stop, onClick: stop, onContextMenu: stop, onKeyDown: stop, onKeyUp: stop, onFocus: stop };

const Cell = memo(function Cell({ day, c, cols, today, out, over, onOpen }: { day: string; c: number; cols: number; today: boolean; out: boolean; over: boolean; onOpen(d: string): void }) {
  const first = day.endsWith("-01");
  return (
    <div className="kmg-cell" data-day={day} data-weekend={isWeekend(day) || undefined} data-today={today || undefined} data-out={out || undefined} data-over={over || undefined} style={{ left: `calc(${c} * 100% / ${cols})`, width: `calc(100% / ${cols})` }}>
      <button type="button" className="kmg-num" aria-label={`${dayFull(day)}${today ? ", today" : ""}: open this day`} onClick={() => onOpen(day)}><b>{+day.slice(8)}</b>{first && <span>{monthFull(day).slice(0, 3)}</span>}</button>
    </div>
  );
});
function FloatWeek({ live, week, zone, twelve }: { live: Live; week: string[]; zone: string; twelve: boolean }) {
  const m = useLive(live); if (!m) return null;
  const { shown } = fillWeek(m.blocks, week, zone, 99);
  return <div className="kcg-float" aria-hidden="true">{shown.map((x) => <BarView key={x.b.id} x={x} cols={week.length} shift={0} zone={zone} twelve={twelve} sel={false} past={false} lifted={false} tab={false} />)}</div>;
}

/* ---- a phone: dots, and the day's list ---- */
function PhoneMonth(p: GridProps) {
  const { days, today, zone, prefs, blocks, onTravel, readOnly } = p, root = useRef<HTMLDivElement>(null), area = useRef<HTMLDivElement>(null);
  const weeks = useMemo(() => weeksOf(days, prefs.weekends), [days, prefs.weekends]), month = monthShown(days), cols = weeks[0]?.length ?? 7;
  const [picked, setPicked] = useState(p.at ?? today), [at, setAt] = useState(p.at); if (p.at && p.at !== at) { setAt(p.at); setPicked(p.at); }   // (they went somewhere else)
  const day = monthOf(picked) === month || (days.includes(picked) && picked !== today) ? picked : monthOf(today) === month ? today : `${month}-01`;
  const dots = useMemo(() => {
    const at = new Map<string, Block[]>();
    for (const b of blocks) { if (b.kind === "busy" || b.kind === "offer") continue; const on = blockDays(b, zone); for (const d of days) if (d >= on.first && d <= on.last) { const l = at.get(d); if (l) l.push(b); else at.set(d, [b]); } }
    return at;
  }, [blocks, days, zone]);
  const slide = useMonthSlide(root, area, onTravel), swipe = useSwipe(slide);
  return (
    <div ref={root} className="kmg" data-narrow="" style={{ "--n": cols } as CSSProperties}>
      <div className="kmg-names" aria-hidden="true">{weeks[0].map((d) => <span key={d}>{weekdayShort(d)}</span>)}</div>
      <div ref={area} className="kmg-dots" {...swipe}>
        {weeks.map((w) => <div key={w[0]} className="kmg-dotweek">{w.map((d) => {
          const on = dots.get(d) ?? [];
          return (
            <button key={d} type="button" className="kmg-dotday" aria-pressed={d === day} data-today={d === today || undefined} data-out={monthOf(d) !== month || undefined} aria-label={`${dayFull(d)}${d === today ? ", today" : ""}: ${on.length ? `${on.length} ${on.length === 1 ? "thing" : "things"}` : "nothing on"}`} onClick={() => { setPicked(d); if (monthOf(d) === month) p.onAt?.(d); }}>
              <b>{+d.slice(8)}</b>
              <span aria-hidden="true">{on.slice(0, 3).map((b) => <i key={b.id} style={paint(b.color) as CSSProperties} data-task={b.kind === "task" || undefined} data-done={(b.kind === "task" && b.done) || undefined} />)}</span>
            </button>
          );
        })}</div>)}
      </div>
      <div className="kmg-day">
        <div className="kmg-dayhead"><h3>{day === today ? "Today, " : ""}{dayFull(day)}</h3><span>
          <Button size="sm" variant="ghost" onClick={() => p.onOpenDay(day)}>Hours</Button>
          {!readOnly && <Button size="sm" variant="ghost" icon="plus" aria-label={`Add something on ${dayFull(day)}`} onClick={() => p.onDraw({ day, minute: 9 * 60, length: prefs.length })}>Add</Button>}
        </span></div>
        {onDay(blocks, day, zone).length ? <DayRows p={p} days={[day]} bare /> : <p className="kcl-none">Nothing on this day.</p>}
      </div>
    </div>
  );
}
/** a finger over the month goes to the one before or after */
function useSwipe(slide: { to(o: number): void; rest(v: number): void }) {
  const at = useRef<{ x: number; y: number; on: boolean } | null>(null);
  return {
    onTouchStart: (e: React.TouchEvent) => { at.current = e.touches.length === 1 ? { x: e.touches[0].clientX, y: e.touches[0].clientY, on: false } : null; },
    onTouchMove: (e: React.TouchEvent) => { const s = at.current; if (!s) return; const dx = e.touches[0].clientX - s.x, dy = e.touches[0].clientY - s.y; if (!s.on && Math.abs(dx) > 10) { if (Math.abs(dx) > Math.abs(dy) * 1.3) s.on = true; else at.current = null; } if (s.on) slide.to(-dx / 50); },
    onTouchEnd: () => { if (at.current?.on) slide.rest(0); at.current = null; }, onTouchCancel: () => { if (at.current?.on) { slide.to(0); slide.rest(0); } at.current = null; },
  };
}
