/* ============================================================
   KANBO — Calendar: one to fourteen days side by side, with their
   hours. On top the days' names and the row for whole days, which stay;
   under them the hours, which scroll. It draws the blocks it's given
   and says what was done to them (GridProps): grid/useGestures for the
   pointer, grid/useBlockKeys for the keyboard, grid/useSlide for the
   way sideways and the height of an hour.
   ============================================================ */
import { memo, useCallback, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useTaskDropTarget, type TaskDropEvent } from "../../lib/dnd";
import { clock, dayFull, instantOf, isWeekend, localZone, minuteAt, weekdayShort, weekOfDays } from "../../lib/cal/days";
import { placeWords, snapTo, zoneShort, type Place } from "../../lib/cal/hit";
import { foldBars, isBar, piecesOf, placeBars, placeDays, type Piece, type Placed } from "../../lib/cal/lanes";
import type { Block, DraftBlock } from "../../lib/cal/types";
import { IconButton } from "../primitives";
import type { GridProps } from "./parts";
import { paint } from "./grid/paint";
import { BAR_H, BarView, barStyle, PieceView } from "./grid/BlockView";
import { createLive, useLive, type Live } from "./grid/live";
import { KEYS_HELP, useBlockKeys, type Stop } from "./grid/useBlockKeys";
import { runHours, useGestures } from "./grid/useGestures";
import { useHeldTask } from "./grid/useHeldTask";
import { daysAround, useSlide } from "./grid/useSlide";
import { ZoneHead, zonesBeside, zonesFit } from "./panel/Zones";
import "./grid/grid.css";

const HOURS = Array.from({ length: 24 }, (_, h) => h);
const NONE: Placed[] = [], NOBODY: Piece[] = [];
/** the hour the grid opens at: an hour before now; on other days before the first thing there is; else eight */
export function openAt(days: string[], today: string, now: number, zone: string, blocks: Block[]): number {
  if (days.includes(today)) return Math.max(0, minuteAt(now, zone) / 60 - 1);
  const shown = new Set(days), first = Math.min(...blocks.filter((b) => !isBar(b) && b.kind !== "busy").flatMap((b) => piecesOf(b, zone)).filter((x) => shown.has(x.day) && x.piece.first).map((x) => x.piece.from));
  return Number.isFinite(first) ? Math.max(0, Math.min(8, first / 60 - 0.5)) : 8;
}

export function TimeGrid(p: GridProps) {
  const { days, today, now, zone, prefs, blocks, selected, readOnly, onDropTasks, onPrefs, onOpenDay, onToggleTask, onRemoveOffer } = p;
  const root = useRef<HTMLDivElement>(null), scroller = useRef<HTMLDivElement>(null), canvas = useRef<HTMLDivElement>(null), bars = useRef<HTMLDivElement>(null);
  const els = useRef({ root, scroller, canvas, bars }).current, [live] = useState(createLive), help = useId();
  const [said, setSaid] = useState(""), [lifted, setLifted] = useState<ReadonlySet<string> | null>(null);
  const slide = useSlide({ root, scroller, canvas, days, weekends: prefs.weekends, hourPx: prefs.hourPx, onHour: useCallback((hourPx: number) => onPrefs({ hourPx }), [onPrefs]), onTravel: p.onTravel });

  /* ---- what goes where ---- */
  const n = days.length, around = useMemo(() => daysAround(days, prefs.weekends), [days, prefs.weekends]);
  // (the days beside are only drawn on the way to them)
  const shown = slide.wide ? around.all : days, shift = slide.wide ? around.before : 0;
  // (how wide a day is, to ten pixels: in a narrow one things that overlap stand differently)
  const [colPx, setColPx] = useState(0), [room, setRoom] = useState(0);
  useLayoutEffect(() => {
    const el = canvas.current; if (!el) return;
    const see = () => { setColPx(Math.round(el.clientWidth / n / 10) * 10); setRoom(Math.round((root.current?.clientWidth ?? 0) / 10) * 10); };
    see(); if (typeof ResizeObserver !== "function") return;
    const o = new ResizeObserver(see); o.observe(el); return () => o.disconnect();
  }, [n]);
  const placed = useMemo(() => placeDays(blocks, shown, zone, Math.max(0, colPx - 5)), [blocks, colPx, shown, zone]);
  const allBars = useMemo(() => placeBars(blocks, around.all, zone, [around.before, around.before + n - 1]).map((x) => ({ ...x, c0: x.c0 - around.before, c1: x.c1 - around.before })), [around, blocks, n, zone]);
  const here = useMemo(() => allBars.filter((x) => x.c1 >= 0 && x.c0 < n), [allBars, n]);
  const fold = useMemo(() => foldBars(here.map((x) => ({ ...x, c0: Math.max(0, x.c0), c1: Math.min(n - 1, x.c1) })), n, prefs.allDayOpen), [here, n, prefs.allDayOpen]);
  const drawnBars = useMemo(() => (slide.wide ? allBars : here.map((x) => ({ ...x, c0: Math.max(0, x.c0), c1: Math.min(n - 1, x.c1), cutL: x.cutL || x.c0 < 0, cutR: x.cutR || x.c1 >= n }))).filter((x) => x.row < fold.shown), [allBars, fold.shown, here, n, slide.wide]);
  const folded = fold.shown < fold.rows, rowH = Math.max(1, fold.shown + (folded ? 1 : 0)) * BAR_H + 5;

  /* ---- the order the arrows follow ---- */
  const stops = useMemo(() => {
    const out: Stop[] = [];
    days.forEach((d, col) => {
      for (const x of drawnBars) if (Math.max(0, x.c0) === col && x.c1 >= 0) out.push({ id: x.b.id, col, minute: -1 });
      for (const q of placed.get(d)?.placed ?? NONE) if (q.first) out.push({ id: q.b.id, col, minute: q.from });
    });
    return out;
  }, [days, drawnBars, placed]);
  const keys = useBlockKeys(p, root, stops, live, setSaid, setLifted);
  const g = useGestures(p, els, live, slide, setSaid, setLifted);
  const tab = useMemo(() => {
    const has = (id: string | null | undefined) => !!id && stops.some((s) => s.id === id);
    if (has(keys.at)) return keys.at; const chosen = [...selected].find(has); if (chosen) return chosen;
    const col = days.indexOf(today), m = minuteAt(now, zone);
    return (col < 0 ? undefined : stops.find((s) => s.col > col || (s.col === col && s.minute >= m)))?.id ?? stops[0]?.id ?? null;
  }, [days, keys.at, now, selected, stops, today, zone]);

  /* ---- it opens where the day is, and never moves by itself again ---- */
  useLayoutEffect(() => { if (scroller.current) scroller.current.scrollTop = openAt(days, today, now, zone, blocks) * prefs.hourPx; }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // (by another zone's clock the same moments stay in sight)
  const wasZone = useRef(zone);
  useLayoutEffect(() => {
    const box = scroller.current, was = wasZone.current; wasZone.current = zone; if (!box || was === zone) return;
    box.scrollTop = (minuteAt(instantOf(days[0], (box.scrollTop / prefs.hourPx) * 60, was), zone) / 60) * prefs.hourPx;
  }, [zone]); // eslint-disable-line react-hooks/exhaustive-deps

  // (whole days that arrive make the row taller, and the hours stay where they are. Most browsers see to that; Safari leaves it to the page)
  const tall = useRef<number | null>(null);
  useLayoutEffect(() => {
    const box = scroller.current, h = bars.current?.offsetHeight ?? 0, had = tall.current; tall.current = h;
    if (box && had != null && h !== had && box.scrollTop > 0 && !(typeof CSS !== "undefined" && CSS.supports?.("overflow-anchor", "auto"))) box.scrollTop += h - had;
  }, [rowH]);
  // (what's being made is on the row's first line)
  const row = useRef<HTMLDivElement>(null), making = drawnBars.some((x) => x.b.kind === "draft");
  useLayoutEffect(() => { if (making && row.current) row.current.scrollTop = 0; }, [making]);

  /* ---- tasks brought in from a list ---- */
  const [hint, setHint] = useState<string | undefined>(), shownAt = useRef("");
  const dropAt = (e: TaskDropEvent): Place | null => { if (!e.point) return null; const at = g.placeAt(e.point.x, e.point.y); return { day: at.day, minute: at.minute == null ? null : Math.min(1425, Math.max(0, snapTo(at.minute, 15))) }; };
  const showDrop = (e: TaskDropEvent) => {
    const at = dropAt(e), key = at && `${at.day} ${at.minute}`; if (!key || key === shownAt.current) return;
    shownAt.current = key;
    // (the left panel says what it is and how long it takes)
    const { title, dur } = (e.payload.meta ?? {}) as { title?: string; dur?: number }, ghost: DraftBlock = { kind: "draft", id: "", title: title ?? "", color: "var(--accent)", makes: "task", movable: false, allDay: at.minute == null, start: instantOf(at.day, at.minute ?? 0, zone), end: 0 };
    ghost.end = ghost.start + (at.minute == null ? 1440 : dur ?? 30) * 60_000;
    live.set({ how: "drop", blocks: [ghost] }); setHint(placeWords(at, prefs.twelve));
  };
  // (the hours see to their own edges, as for what's on them already: lib/dnd would begin as soon as it's there)
  const held = useHeldTask(showDrop, (r, y) => { const box = scroller.current; if (box) runHours(r, y, box, bars.current?.getBoundingClientRect().bottom ?? 0, true); });
  const gone = () => { held.leave(); shownAt.current = ""; live.set(null); setHint(undefined); };
  const drop = useTaskDropTarget({
    target: { kind: "week-slot", id: "calendar", label: "Calendar", data: { listed: false } }, disabled: readOnly, hint,
    onOver: held.over, onLeave: gone,
    onDrop: (e) => { const at = dropAt(e); gone(); if (at) onDropTasks(e.payload.taskIds, at.day, at.minute); },
  });
  const bindDrop = drop.bind.ref, rootRef = useCallback((el: HTMLDivElement | null) => { (root as { current: HTMLDivElement | null }).current = el; bindDrop(el); }, [bindDrop]);

  const common = { zone, twelve: prefs.twelve, help, onToggle: readOnly ? undefined : onToggleTask, onTakeAway: onRemoveOffer }, zones = zonesBeside(prefs, zone, p.narrow, p.zones?.home, room && zonesFit(room, n, prefs.twelve, p.narrow)), head = { prefs, onPrefs, zones: p.zones, zone, days, today, narrow: p.narrow };
  const view = (b: Block) => ({ sel: selected.has(b.id), past: b.end <= now && b.kind !== "draft" && b.kind !== "offer", lifted: !!lifted?.has(b.id), tab: b.id === tab });
  const line = days.includes(today) ? minuteAt(now, zone) : null, near = Math.max(14, (11 * 60) / prefs.hourPx);
  return (
    <div ref={rootRef} className="kcg" data-many={n > 7 || undefined} data-narrow={p.narrow || undefined} data-zones={zones.length || undefined} data-twelve={prefs.twelve || undefined} data-tight={(colPx > 0 && colPx < 100) || undefined} data-kdnd-target={drop.bind["data-kdnd-target"]} data-kdnd-over={drop.bind["data-kdnd-over"]}
      style={{ "--hour": `${prefs.hourPx}px`, "--n": n, "--zones": zones.length, "--row": `${rowH}px` } as CSSProperties}
      onPointerDown={g.onPointerDown} onClick={g.onClick} onContextMenu={g.onContextMenu} onKeyDown={keys.onKeyDown} onKeyUp={keys.onKeyUp} onFocus={keys.onFocus}>
      <p id={help} hidden>{KEYS_HELP}</p>
      <div role="status" aria-live="polite" className="sr-only">{said}</div>
      <div ref={scroller} className="kcg-scroll" data-kdnd-self="">
        <div className="kcg-head">
          <div className="kcg-gutter kcg-corner">{prefs.weekNumbers && <span title={`Week ${weekOfDays(days)}`}>W{weekOfDays(days)}</span>}</div>
          <div className="kcg-clip kcg-names">
            <div className="kcg-track">{shown.map((d, i) => <DayName key={d} day={d} left={i - shift} today={d === today} long={n === 1} past={d < today} onOpen={n > 1 && i >= shift && i < shift + n ? onOpenDay : undefined} />)}</div>
          </div>
          <div className="kcg-gutter kcg-zones">
            {zones.map((z) => <ZoneHead key={z} {...head} of={z} />)}
            {fold.rows > 3 || (prefs.allDayOpen && fold.rows > 2)
              ? <IconButton className="kcg-fold" icon={prefs.allDayOpen ? "chevronDown" : "chevronRight"} size="sm" label={prefs.allDayOpen ? "Fold the whole-day row" : "Show everything in the whole-day row"} aria-expanded={prefs.allDayOpen} onClick={() => onPrefs({ allDayOpen: !prefs.allDayOpen })} />
              : zones.length || zone !== localZone() ? <ZoneHead {...head} of={zone} /> : <span />}
          </div>
          <div ref={bars} className="kcg-clip kcg-bars" role="group" aria-label="Whole days">
            {/* (open, and with more than there's room for, it scrolls) */}
            <div ref={row} className="kcg-rowscroll" data-open={!folded || undefined}><div className="kcg-track">
              {shown.map((d, i) => <div key={d} className="kcg-cell" data-weekend={isWeekend(d) || undefined} data-today={d === today || undefined} style={at(i - shift)} />)}
              {drawnBars.map((x) => <BarView key={x.b.id} x={x} cols={n} shift={0} {...common} {...view(x.b)} />)}
              {folded && fold.more.map((m, c) => m > 0 && <button key={c} type="button" className="kcg-more" style={barStyle({ c0: c, c1: c, row: fold.shown }, n, 0)} aria-label={`${m} more on ${dayFull(days[c])}`} onClick={() => onPrefs({ allDayOpen: true })}>{m} more</button>)}
            </div></div>
            <FloatBars live={live} days={shown} shift={shift} n={n} zone={zone} twelve={prefs.twelve} />
          </div>
        </div>
        <div className="kcg-hours">
          {/* (on a phone "12:57 PM" is wider than its own column: the hour beside it makes way too) */}
          {zones.map((z, i) => <HourLabels key={z} day={days.includes(today) ? today : days[0]} zone={zone} of={z} twelve={prefs.twelve} near={near} hide={p.narrow && prefs.twelve && i === zones.length - 1 ? line : null} />)}
          <HourLabels day={days[0]} zone={zone} of={zone} twelve={prefs.twelve} main near={near} hide={line} live={live}>
            {line != null && <span className="kcg-nowtime" style={{ top: `calc(var(--hour) * ${(line / 60).toFixed(4)})` }}>{clock(line, prefs.twelve)}</span>}
          </HourLabels>
          <div ref={canvas} className="kcg-clip kcg-canvas">
            {HOURS.slice(1).map((h) => <i key={h} className="kcg-rule" style={{ top: `calc(var(--hour) * ${h})` }} />)}
            <div className="kcg-track">
              {shown.map((d, i) => (
                <div key={d} className="kcg-day" role="group" aria-label={dayFull(d)} data-weekend={isWeekend(d) || undefined} data-today={d === today || undefined} style={at(i - shift)}>
                  {(placed.get(d)?.behind ?? NOBODY).map((q) => <Busy key={q.b.id} q={q} />)}
                  <div className="kcg-lanes">{(placed.get(d)?.placed ?? NONE).map((q) => <PieceView key={q.b.id} p={q} hourPx={prefs.hourPx} {...common} {...view(q.b)} />)}</div>
                </div>
              ))}
              {line != null && <><i className="kcg-nowfaint" style={{ top: `calc(var(--hour) * ${(line / 60).toFixed(4)})` }} /><i className="kcg-now" data-first={days[0] === today || undefined} style={{ ...at(days.indexOf(today)), top: `calc(var(--hour) * ${(line / 60).toFixed(4)})` }} /></>}
              <Float live={live} days={shown} shift={shift} zone={zone} twelve={prefs.twelve} hourPx={prefs.hourPx} />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
/** a column's place on the track */
const at = (i: number): CSSProperties => ({ left: `calc(${i} * 100% / var(--n))`, width: "calc(100% / var(--n))" });

const DayName = memo(function DayName({ day, left, today, long, past, onOpen }: { day: string; left: number; today: boolean; long: boolean; past: boolean; onOpen?(day: string): void }) {
  const words = <><span>{long ? dayFull(day).split(" ")[0] : weekdayShort(day)}</span><b>{+day.slice(8)}</b></>, props = { className: "kcg-dayname", style: at(left), "data-today": today || undefined, "data-past": past || undefined };
  return onOpen ? <button type="button" {...props} aria-label={`${dayFull(day)}${today ? ", today" : ""}: open this day`} onClick={() => onOpen(day)}>{words}</button>
    : <div {...props} role={left === 0 ? "heading" : undefined} aria-level={left === 0 ? 3 : undefined} aria-label={dayFull(day)}>{words}</div>;
});

const HourLabels = memo(function HourLabels({ day, zone, of, twelve, main, near, hide = null, live, children }: { /** minutes: an hour this close to now makes way for it */ near: number; day: string; zone: string; of: string; twelve: boolean; main?: boolean; hide?: number | null; live?: Live; children?: React.ReactNode }) {
  return (
    <div className="kcg-gutter kcg-labels" data-main={main || undefined} aria-hidden="true">
      {HOURS.slice(1).map((h) => { const m = main ? h * 60 : minuteAt(instantOf(day, h * 60, zone), of); return <span key={h} data-hide={(hide != null && Math.abs(hide - h * 60) < near) || undefined} style={{ top: `calc(var(--hour) * ${h})` }}>{clock(m, twelve)}</span>; })}
      {children}
      {live && <FloatTime live={live} zone={zone} twelve={twelve} />}
    </div>
  );
});

/** two letters for who it is: "Ada Lane" or an address */
export const initials = (who: string): string => { const w = who.split("@")[0].split(/[\s._-]+/).filter(Boolean); return ((w[0]?.[0] ?? "") + (w[1]?.[0] ?? "")).toUpperCase(); };
function Busy({ q }: { q: Piece }) {
  const b = q.b.kind === "busy" ? q.b : null, who = b?.who ?? "", [i, n] = b?.lane ?? [0, 1];
  return <div className="kcg-busy" style={{ ...paint(q.b.color), left: `calc(${(100 * i) / n}% + 1px)`, width: `calc(${100 / n}% - 2px)`, top: `calc(var(--hour) * ${q.from / 60})`, height: `calc(var(--hour) * ${(q.to - q.from) / 60} - 1px)` }}><span aria-hidden="true">{initials(who)}</span><span className="sr-only">{who} is busy, {clock(q.from)} to {clock(q.to)}</span></div>;
}

/* ---- what's in the air ---- */
function Float({ live, days, shift, zone, twelve, hourPx }: { live: Live; days: string[]; shift: number; zone: string; twelve: boolean; hourPx: number }) {
  const m = useLive(live); if (!m) return null;
  // (drawn over several days it's in their columns, even when it will be a bar)
  const list = m.blocks.filter((b) => !b.allDay && (m.how === "draw" || m.how === "pull" || !isBar(b))).flatMap((b) => piecesOf(b, zone).map((x) => ({ ...x, i: days.indexOf(x.day) }))).filter((x) => x.i >= 0);
  return <div className="kcg-float" data-copy={m.copy || undefined} aria-hidden="true">{list.map(({ piece, i }, k) => (
    <div key={`${piece.b.id}-${i}-${k}`} className="kcg-day" style={at(i - shift)}><div className="kcg-lanes"><PieceView p={{ ...piece, l: 0, w: 1, dl: 0, dw: 0, z: 1, room: 1440, clear: 1440 }} hourPx={hourPx} zone={zone} twelve={twelve} sel={false} past={false} lifted={false} tab={false} onTakeAway={undefined} /></div></div>
  ))}</div>;
}
function FloatBars({ live, days, shift, n, zone, twelve }: { live: Live; days: string[]; shift: number; n: number; zone: string; twelve: boolean }) {
  const m = useLive(live); if (!m) return null;
  const list = placeBars(m.how === "draw" || m.how === "pull" ? m.blocks.filter((b) => b.allDay) : m.blocks, days, zone);
  return <div className="kcg-track kcg-float" data-copy={m.copy || undefined} aria-hidden="true">{list.map((x) => <BarView key={x.b.id} x={{ ...x, c0: x.c0 - shift, c1: x.c1 - shift }} cols={n} shift={0} zone={zone} twelve={twelve} sel={false} past={false} lifted={false} tab={false} onToggle={undefined} />)}</div>;
}
/** when it would begin, beside the hours */
function FloatTime({ live, zone, twelve }: { live: Live; zone: string; twelve: boolean }) {
  const m = useLive(live), b = m?.blocks.find((x) => !x.allDay); if (!b || isBar(b)) return null;
  const min = minuteAt(b.start, zone);
  return <span className="kcg-nowtime" data-float="" style={{ top: `calc(var(--hour) * ${min / 60})` }}>{clock(min, twelve)}</span>;
}
