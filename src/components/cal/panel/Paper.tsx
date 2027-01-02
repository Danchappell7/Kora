/* ============================================================
   KANBO — Calendar: these days on paper. Not the page that's on the
   screen, which scrolls and has its buttons: the days drawn again
   for one A4 page across, black on white, from the first hour that
   has something to the last. It's there from the moment the browser
   says it will print (⌘P, or "Print" in the menu).
   ============================================================ */
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal, flushSync } from "react-dom";
import { clock, dayFull, isWeekend, minuteAt, monthOf, weekdayShort } from "../../../lib/cal/days";
import { fillWeek, foldBars, isBar, piecesOf, placeBars, placeDay, type Bar, type Piece } from "../../../lib/cal/lanes";
import type { Block } from "../../../lib/cal/types";
import { zoneName } from "../../../lib/cal/words";
import { lookOf } from "../grid/BlockView";
import { byDay, rowTime } from "../grid/DayRows";
import type { GridProps } from "../parts";
import "./paper.css";

/** millimetres: what's left of an A4 page lying down with a centimetre round it (and a little less, or a browser that rounds up begins a second one) */
const WIDE = 277, TALL = 188, HEAD = 9, NAMES = 6, LINE = 3.2, HOURS = 11, BAR = 4, STEP = 2;
/** the most one hour takes: a day with one thing on it isn't a poster */
const HOUR_MOST = 24;
/** lines of a list on one page, in four columns of small print */
const LIST_MOST = 200;

/** on: which time it is (0: it isn't) */
export function usePaper(): { on: number; print(): void } {
  const [on, setOn] = useState(0), times = useRef(0);
  useEffect(() => {
    let t = 0;
    // (drawn before the browser takes its picture of the page)
    const before = () => { window.clearTimeout(t); flushSync(() => setOn(++times.current)); }, after = () => { window.clearTimeout(t); t = window.setTimeout(() => setOn(0), 30_000); };   // (a phone says it's done while it still draws)
    window.addEventListener("beforeprint", before); window.addEventListener("afterprint", after);
    return () => { window.clearTimeout(t); window.removeEventListener("beforeprint", before); window.removeEventListener("afterprint", after); };
  }, []);
  return { on, print: useCallback(() => { flushSync(() => setOn(++times.current)); window.print(); }, []) };
}

const own = (b: Block) => b.kind === "event" || b.kind === "task", said = (b: Block) => b.title.trim() || "No title";
/** unanswered, said no to, done: what colour says on the screen */
const marks = (b: Block) => ({ "data-task": b.kind === "task" || undefined, "data-off": (b.kind === "task" && b.done) || lookOf(b) === "no" || undefined, "data-asked": lookOf(b) === "asked" || lookOf(b) === "maybe" || undefined });
const mm = (n: number) => `${n.toFixed(2)}mm`;

export function Paper({ p: now, month: called }: { p: GridProps; /** what the month is called, which its days don't say */ month: string }) {
  // (as it was when it was asked for: the page thinks it's on another screen while it's being printed)
  const [{ p, month }] = useState({ p: now, month: called });
  const { prefs, zone } = p, blocks = useMemo(() => p.blocks.filter(own), [p.blocks]), on = useMemo(() => byDay(blocks, p.days, zone), [blocks, p.days, zone]), days = prefs.view === "list" ? onePage(p.days, on) : p.days, last = days[days.length - 1];
  useEffect(() => { document.body.setAttribute("data-paper", ""); return () => document.body.removeAttribute("data-paper"); }, []);
  const title = prefs.view === "month" ? month : days.length === 1 ? `${dayFull(days[0])} ${days[0].slice(0, 4)}` : `${dayFull(days[0])}${days[0].slice(0, 4) === last.slice(0, 4) ? "" : ` ${days[0].slice(0, 4)}`} to ${dayFull(last)} ${last.slice(0, 4)}`;
  return createPortal(
    <div className="kcprint" aria-hidden="true">
      <style>{"@page { size: A4 landscape; margin: 10mm; }"}</style>
      <header><h1>{title}</h1>{p.zones?.look && <p>Times as they are in {zoneName(p.zones.look)}</p>}</header>
      {prefs.view === "month" ? <Month {...{ p, blocks }} /> : prefs.view === "list" ? <List {...{ p, days, on }} /> : <Hours {...{ p, blocks }} />}
    </div>, document.body);
}
interface PartProps { p: GridProps; blocks: Block[] }

const Bars = ({ bars, n, top = 0, time }: { bars: Bar[]; n: number; top?: number; time?(b: Block): ReactNode }) => <>{bars.map((x) => (
  <div key={`${x.b.id}-${x.c0}`} className="kcprint-bar" {...marks(x.b)} data-whole={isBar(x.b) || undefined} style={{ left: `calc(${(x.c0 * 100) / n}% + 0.5mm)`, width: `calc(${((x.c1 - x.c0 + 1) * 100) / n}% - 1mm)`, top: mm(top + x.row * BAR), height: mm(BAR - 0.5) }}>{time?.(x.b)}{said(x.b)}</div>))}</>;
const Names = ({ days, left = 0 }: { days: string[]; left?: number }) => <div className="kcprint-names" style={{ paddingLeft: mm(left), height: mm(NAMES) }}>{days.map((d) => <b key={d}>{weekdayShort(d)} {+d.slice(8)}</b>)}</div>;

function Hours({ p: { days, zone, prefs }, blocks }: PartProps) {
  const n = days.length, bars = placeBars(blocks, days, zone), fold = foldBars(bars, n, false, 12), folded = fold.shown < fold.rows, row = fold.rows ? (fold.shown + (folded ? 1 : 0)) * BAR + 1 : 0, tall = TALL - HEAD - NAMES - row - 1;
  const on = new Map<string, Piece[]>(days.map((d) => [d, []])); for (const b of blocks) if (!isBar(b)) for (const x of piecesOf(b, zone)) on.get(x.day)?.push(x.piece);
  const pieces = [...on.values()].flat();
  const from = Math.floor(Math.min(...pieces.map((x) => x.from)) / 60), span = (to: number) => Math.min(HOUR_MOST, tall / Math.max(1, to - from)), end = Math.ceil(Math.max(...pieces.map((x) => x.to)) / 60);
  // (even the shortest has room for its name, and what would be printed over it stands beside it)
  const least = Math.ceil(((LINE + 0.8) / span(end)) * 60), long = (x: Piece): Piece => { const at = Math.min(x.from, 1440 - least); return { ...x, from: at, to: Math.max(x.to, at + least) }; };
  const placed = new Map([...on].map(([d, list]) => [d, placeDay(list.map(long), ((WIDE - HOURS) / n) * 3.78, true)])), till = Math.ceil(Math.max(0, ...[...placed.values()].flatMap((x) => x.map((y) => y.to))) / 60), hour = span(till);
  return (
    <>
      <Names days={days} left={HOURS} />
      {row > 0 && <div className="kcprint-row" style={{ marginLeft: mm(HOURS), height: mm(row) }}><Bars bars={bars.filter((x) => x.row < fold.shown)} n={n} top={0.5} />{folded && fold.more.map((m, c) => m > 0 && <span key={c} className="kcprint-more" style={{ left: `calc(${(c * 100) / n}% + 1mm)`, top: mm(0.5 + fold.shown * BAR) }}>{m} more</span>)}</div>}
      {pieces.length > 0 ? <div className="kcprint-hours" style={{ height: mm(hour * (till - from)) }}>
        {Array.from({ length: till - from }, (_, i) => <div key={i} className="kcprint-hour" style={{ top: mm(i * hour), height: mm(hour) }}><span>{clock((from + i) * 60, prefs.twelve)}</span></div>)}
        <div className="kcprint-days" style={{ left: mm(HOURS) }}>{days.map((d) => <div key={d}>{placed.get(d)!.map((x) => {
          const b = x.b, tall = ((x.to - x.from) / 60) * hour - 0.3, lines = Math.max(1, Math.floor((Math.min(tall, (x.clear / 60) * hour) - 0.5) / LINE)), [a, z] = rowTime(b, d, zone, prefs.twelve), when = z && x.w * (WIDE - HOURS) / n > 24 ? `${a} to ${z}` : a;
          return (
            <div key={b.id} className="kcprint-block" {...marks(b)} style={{ top: mm(((x.from - from * 60) / 60) * hour), height: mm(tall), left: `calc(${x.l * 100}% + ${mm(x.dl * STEP + 0.4)})`, width: `calc(${x.w * 100}% - ${mm(x.dw * STEP + 0.8)})`, zIndex: x.z, ...(lines === 1 && { lineHeight: mm(Math.min(LINE, Math.max(2.6, hour / 2 - 0.45))) }) }}>
              <span data-one={lines < 3 || undefined} style={{ WebkitLineClamp: Math.max(1, lines - 1) } as CSSProperties}>{lines === 1 && a !== "All day" ? <><small>{a}</small> </> : null}{said(b)}</span>{lines > 1 && <small>{when}</small>}
            </div>);
        })}</div>)}</div>
      </div> : !row && <p className="kcprint-none">Nothing on {n === 1 ? "this day" : "these days"}</p>}
    </>
  );
}

function Month({ p: { days, zone, prefs }, blocks }: PartProps) {
  const weeks = Array.from({ length: Math.ceil(days.length / 7) }, (_, i) => days.slice(i * 7, i * 7 + 7).filter((d) => prefs.weekends || !isWeekend(d))), n = weeks[0].length, tall = (TALL - HEAD - NAMES) / weeks.length, lines = Math.max(1, Math.floor((tall - 5) / BAR)), main = monthOf(days[10]);
  return (
    <>
      <div className="kcprint-names" style={{ height: mm(NAMES) }}>{weeks[0].map((d) => <b key={d}>{weekdayShort(d)}</b>)}</div>
      {weeks.map((w) => { const { shown, more } = fillWeek(blocks, w, zone, lines); return (
        <div key={w[0]} className="kcprint-week" style={{ height: mm(tall) }}>
          {w.map((d, c) => <div key={d} data-beside={monthOf(d) !== main || undefined}><b>{+d.slice(8)}</b>{more[c] > 0 && <span className="kcprint-more" style={{ top: mm(4.5 + (lines - 1) * BAR) }}>{more[c]} more</span>}</div>)}
          <Bars bars={shown} n={n} top={4.5} time={(b) => !isBar(b) && <small>{clock(minuteAt(b.start, zone), prefs.twelve)} </small>} />
        </div>); })}
    </>
  );
}
/** how many lines a day takes in the list: its name, its things, and the ones whose words go on */
const linesOf = (list: Block[]) => (list.length ? list.reduce((n, b) => n + Math.ceil((said(b).length + 14) / 44), 2.3) : 0);
/** a list goes on for as long as somebody reads on: on paper it ends with the last day that fits */
function onePage(days: string[], on: Map<string, Block[]>): string[] { let left = LIST_MOST; const end = days.findIndex((d) => (left -= linesOf(on.get(d)!)) < 0); return end < 0 ? days : days.slice(0, Math.max(1, end)); }
function List({ days, p: { zone, prefs }, on }: { days: string[]; p: GridProps; on: Map<string, Block[]> }) {
  const some = days.filter((d) => on.get(d)!.length), lines = some.reduce((n, d) => n + linesOf(on.get(d)!), 0);
  // (as many columns as it takes, as far as it can still be read)
  const cols = lines <= 80 ? 2 : lines <= 122 ? 3 : 4, small = lines > 162;
  return some.length ? (
    <div className="kcprint-list" data-small={small || undefined} style={{ columnCount: cols }}>{some.map((d) => (
      <section key={d}><h2>{dayFull(d)}</h2>{on.get(d)!.map((b) => <p key={b.id} {...marks(b)}><small>{rowTime(b, d, zone, prefs.twelve).filter(Boolean).join(" to ")}</small><span>{said(b)}</span></p>)}</section>))}</div>
  ) : <p className="kcprint-none">Nothing on these days</p>;
}
