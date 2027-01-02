/* ============================================================
   KANBO — Calendar: one block as it's drawn: in a day's column, or as
   a bar in the row for whole days. An event wears its calendar's
   colour, a task is white with its project's edge and a tick box.
   It reports nothing itself: the grid listens for all of them
   (useGestures, useBlockKeys), which keeps 300 of them light.
   ============================================================ */
import { memo, type CSSProperties } from "react";
import { clock, minuteAt } from "../../../lib/cal/days";
import { timeSpan, whenSpoken } from "../../../lib/cal/hit";
import { INSET, type Bar, type Placed } from "../../../lib/cal/lanes";
import type { Block } from "../../../lib/cal/types";
import { getMember } from "../../../data/data";
import { EventFaces } from "../../people/EventFaces";
import { PersonFace, StatusGlyph } from "../../primitives";
import { paint } from "./paint";

/** a bar's height with the gap under it; the least a block is drawn with */
export const BAR_H = 22;
export const LEAST_PX = 18;

export const nameOf = (b: Block): string => b.title.trim() || (b.kind === "draft" ? (b.makes === "task" ? "New task" : "New event") : b.kind === "offer" ? "Offered time" : b.kind === "task" ? "Untitled task" : "(No title)");
/** how an event stands with you: asked and not answered, maybe, no */
export const lookOf = (b: Block): "asked" | "maybe" | "no" | undefined => {
  if (b.kind !== "event") return undefined;
  const e = b.event;
  return e.mine === "no" ? "no" : e.mine === "asked" ? "asked" : e.mine === "maybe" || e.tentative ? "maybe" : undefined;
};
const LOOK = { asked: "not answered yet", maybe: "maybe", no: "declined" };
/** whose task, in words; nothing for your own */
export const whoOf = (b: Block): string => (b.kind === "task" && b.who ? getMember(b.who)?.name ?? "" : "");
/** may it be ticked off by whoever looks at it? */
export const mayTick = (b: Block): boolean => b.kind === "task" && !b.fixed;
/** what a screen reader says: the name, when, and what else the eye sees */
export function wordsOf(b: Block, zone: string, twelve: boolean): string {
  const look = lookOf(b), kind = b.kind === "task" ? (b.done ? "task, done" : "task") : b.kind === "event" ? "event" : "";
  return [nameOf(b), kind, whenSpoken(b, zone, twelve), b.kind === "event" ? b.event.calendarName : whoOf(b), look ? LOOK[look] : ""].filter(Boolean).join(", ");
}

interface Shared { zone: string; twelve: boolean; sel: boolean; past: boolean; lifted: boolean; /** the one Tab comes to */ tab: boolean; /** id of the words about the keys */ help?: string; onToggle?(id: string): void; onTakeAway?(id: string): void }

const attrs = (b: Block, s: Pick<Shared, "sel" | "past" | "lifted">) => ({
  "data-block": b.id, "data-kind": b.kind, "data-look": lookOf(b), "data-sel": s.sel || undefined, "data-past": s.past || undefined, "data-lifted": s.lifted || undefined,
  "data-done": (b.kind === "task" && b.done) || undefined, "data-movable": b.movable || undefined,
});
/** whose task it is, when it isn't yours, and which of your team are in a meeting: where there's room (grid.css) */
export function Faces({ b, size, max = 2, className }: { b: Block; size: number; max?: number; className: string }) {
  if (b.kind === "event") return <EventFaces attendees={b.event.attendees} size={size} max={max} className={className} />;
  return b.kind === "task" && b.who ? <span className={className} title={whoOf(b)} aria-hidden="true"><PersonFace id={b.who} name={whoOf(b) || undefined} size={size} /></span> : null;
}
/** about as wide as it's drawn */
const wide = (time: string) => `${Math.ceil(time.length * 6.3) + 4}px`;
function Inside({ b, zone, twelve, lines, time, place, again, ...given }: Shared & { b: Block; lines: number; time: string | null; place?: string; again?: boolean }) {
  const s = mayTick(b) ? given : { ...given, onToggle: undefined }, [a, z] = (time ?? "").split("–"), from = z ? (a.endsWith("M") ? a : `${a} ${z.slice(-2)}`) : "";
  return (
    <>
      <button type="button" className="kcb-open" tabIndex={s.tab && !again ? 0 : -1} aria-hidden={again || undefined} aria-pressed={s.sel} aria-label={wordsOf(b, zone, twelve)}
        aria-describedby={b.movable ? s.help : undefined} title={`${nameOf(b)}${b.allDay ? "" : `, ${timeSpan(b, zone, twelve)}`}`}>
        <span className="kcb-words">
          {b.kind !== "offer" && <span className="kcb-name" dir="auto" style={lines > 1 ? { WebkitLineClamp: lines } : undefined} data-lines={lines > 1 || undefined}>{nameOf(b)}</span>}
          {/* (too narrow for both, a time loses its end, or goes, rather than half a number) */}
          {/* ("1–3:30 PM" without its end would be "1": that one is "1 PM" then. grid.css) */}
          {time && (time.endsWith("M") ? <span className="kcb-time" data-from={from} style={{ "--need": wide(time), "--least": wide(from) } as CSSProperties}><span>{time}</span></span>
            : <span className="kcb-time">{time.split(/(?=–)/).map((x) => <span key={x}>{x}</span>)}</span>)}
          {place && <span className="kcb-place" dir="auto">{place}</span>}
          {!again && <Faces b={b} size={14} className="kcb-faces" />}
        </span>
      </button>
      {b.kind === "task" && !again && <span className="kcb-tick" data-kdnd-ignore=""><StatusGlyph status={b.task.status} size={14} label={b.title} celebrateKey={b.id} tabIndex={s.tab ? undefined : -1} readOnly={!s.onToggle} onToggle={s.onToggle ? () => s.onToggle!(b.id) : undefined} /></span>}
      {b.kind === "offer" && s.onTakeAway && !again && <button type="button" className="kcb-away" tabIndex={-1} aria-label={`Take away ${whenSpoken(b, zone, twelve)}`} onClick={(e) => { e.stopPropagation(); s.onTakeAway!(b.id); }}>×</button>}
    </>
  );
}

/** how much room a block's words have at this many pixels for an hour */
export function roomFor(p: Pick<Placed, "from" | "to" | "room" | "clear">, hourPx: number, place: boolean): { size: "xs" | "s" | "m"; lines: number; place: boolean; covered?: boolean } {
  const px = Math.max(((p.to - p.from) / 60) * hourPx, Math.min(LEAST_PX, (p.room / 60) * hourPx)) - 1, clear = Math.min(px, (p.clear / 60) * hourPx);
  if (px < 16) return { size: "xs", lines: 1, place: false };
  if (px < 35) return { size: "s", lines: 1, place: false };
  if (clear < 35) return { size: "m", lines: 1, place: false, covered: true };
  const free = clear - 6 - 14, where = place && free >= 44;
  return { size: "m", lines: Math.max(1, Math.floor((free - (where ? 14 : 0)) / 15)), place: where };
}
/** where a piece is, as CSS: it follows --hour, so taller hours need no drawing */
export const pieceStyle = (p: Placed): CSSProperties => ({
  top: `calc(var(--hour) * ${+(p.from / 60).toFixed(4)})`, height: `calc(var(--hour) * ${+((p.to - p.from) / 60).toFixed(4)} - 1px)`,
  minHeight: `min(${LEAST_PX - 1}px, calc(var(--hour) * ${+(p.room / 60).toFixed(4)} - 1px))`,
  left: `calc(${+(p.l * 100).toFixed(3)}% + ${+(p.dl * INSET).toFixed(2)}px)`, width: `calc(${+(p.w * 100).toFixed(3)}% - ${+(p.dw * INSET).toFixed(2)}px - 2px)`, zIndex: p.z,
});

interface PieceProps extends Shared { p: Placed; hourPx: number }
export const PieceView = memo(function PieceView({ p, hourPx, ...s }: PieceProps) {
  const b = p.b, where = b.kind === "event" ? b.event.location?.trim() ?? "" : "", room = roomFor(p, hourPx, !!where);
  const time = b.kind === "offer" || (room.size === "m" && !room.covered) ? timeSpan(b, s.zone, s.twelve) : clock(minuteAt(b.start, s.zone), s.twelve);
  return (
    <div className="kcb" {...attrs(b, s)} data-size={room.size} data-covered={room.covered || undefined} data-cut-top={!p.first || undefined} data-cut-bottom={!p.last || undefined} data-top={p.dl > 0 || undefined} style={{ ...pieceStyle(p), ...paint(b.color) }}>
      <Inside b={b} {...s} lines={room.lines} time={room.size === "xs" && b.kind !== "offer" ? null : time} place={room.place ? where : undefined} again={!p.first} />
      {b.movable && p.first && room.size !== "xs" && <span className="kcb-pull" data-pull="start" aria-hidden="true" />}
      {b.movable && p.last && <span className="kcb-pull" data-pull="end" aria-hidden="true" />}
    </div>
  );
}, (a, z) => sameShared(a, z) && a.hourPx === z.hourPx && sameBlock(a.p.b, z.p.b) && SPOT.every((k) => a.p[k] === z.p[k]));
const SPOT = ["from", "to", "first", "last", "l", "w", "dl", "dw", "z", "room", "clear"] as const;

interface BarProps extends Shared { x: Bar; /** the columns there are, and how far the first of them is left of the first in view */ cols: number; shift: number; /** in a month: a time on one line, without a tint */ line?: boolean }
export const BarView = memo(function BarView({ x, cols, shift, line, ...s }: BarProps) {
  const b = x.b, time = b.allDay || x.cutL ? null : clock(minuteAt(b.start, s.zone), s.twelve);
  return (
    <div className="kcb kcb-bar" {...attrs(b, s)} data-line={line || undefined} data-cut-left={x.cutL || undefined} data-cut-right={x.cutR || undefined} style={{ ...barStyle(x, cols, shift), ...paint(b.color) }}>
      <Inside b={b} {...s} lines={1} time={time} />
      {b.movable && b.allDay && b.kind !== "task" && !(b.kind === "draft" && b.makes === "task") && <>{!x.cutL && <span className="kcb-pull" data-pull="start" aria-hidden="true" />}{!x.cutR && <span className="kcb-pull" data-pull="end" aria-hidden="true" />}</>}
    </div>
  );
}, (a, z) => sameShared(a, z) && a.cols === z.cols && a.line === z.line && a.shift === z.shift && sameBlock(a.x.b, z.x.b) && a.x.c0 === z.x.c0 && a.x.c1 === z.x.c1 && a.x.row === z.x.row && a.x.cutL === z.x.cutL && a.x.cutR === z.x.cutR);
export const barStyle = (x: Pick<Bar, "c0" | "c1" | "row">, cols: number, shift: number): CSSProperties => ({
  top: x.row * BAR_H, left: `calc(${+(((x.c0 - shift) * 100) / cols).toFixed(3)}% + 1px)`, width: `calc(${+(((x.c1 - x.c0 + 1) * 100) / cols).toFixed(3)}% - 4px)`,
});

const sameShared = (a: Shared, z: Shared) => a.sel === z.sel && a.past === z.past && a.lifted === z.lifted && a.tab === z.tab && a.zone === z.zone && a.twelve === z.twelve && a.help === z.help && a.onToggle === z.onToggle && a.onTakeAway === z.onTakeAway;
/** the page makes its blocks afresh with every letter typed in a form: what's in them is what counts */
export function sameBlock(a: Block, z: Block): boolean {
  if (a === z) return true;
  if (a.kind !== z.kind || a.id !== z.id || a.title !== z.title || a.color !== z.color || a.start !== z.start || a.end !== z.end || a.allDay !== z.allDay || a.movable !== z.movable) return false;
  if (a.kind === "event" && z.kind === "event") return a.event === z.event && a.cal === z.cal;
  if (a.kind === "task" && z.kind === "task") return a.task === z.task && a.done === z.done && a.fixed === z.fixed && a.who === z.who;
  return a.kind === "draft" && z.kind === "draft" ? a.makes === z.makes : a.kind === "busy" && z.kind === "busy" ? a.who === z.who : true;
}
