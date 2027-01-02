/* ============================================================
   KANBO — Calendar: from the pointer to a time, and what a drag
   means (pure). A place is a day and a minute of it, or the day's row
   above (minute null). Everything is on the clock of the page's zone;
   how long something takes is real time, also over a change of the
   clocks.
   ============================================================ */
import { durOf } from "../../components/views/planCanvas";
import { blockDays } from "./blocks";
import { addDays, clock, DAY_MIN, dayAt, dayFull, daysFrom, dayShort, instantOf, minuteAt } from "./days";
import { isBar } from "./lanes";
import type { Block, Spot } from "./types";

const MIN = 60_000;
export interface Place { day: string; minute: number | null }
/** so many days and minutes on; or to a minute (out of the row above), or into that row (null). What GridProps.onMove takes */
export interface By { days: number; minutes: number; minute?: number | null }

/** what a move means for this block: a minute is given to what was a whole day, and taken from what wasn't; what's chosen along with it, and is that already, goes by the days alone */
export const byOf = (b: Pick<Block, "allDay">, by: By): By => (by.minute !== undefined && b.allDay === (by.minute === null) ? { days: by.days, minutes: 0 } : by);
/** A minute of a day as an instant. Where the clock shows it twice, it's the second when `was` is in the second. */
export function instantLike(day: string, minute: number, zone: string, was: number): number {
  const at = instantOf(day, minute, zone), late = was - instantOf(dayAt(was, zone), minuteAt(was, zone), zone);
  return late >= MIN && minuteAt(at + late, zone) === minuteAt(at, zone) ? at + late : at;
}
const spotAt = (start: number, length: number, zone: string): Spot => { const day = dayAt(start, zone), minute = minuteAt(start, zone); return { day, minute, length, ...(start - instantOf(day, minute, zone) >= MIN ? { at: start } : {}) }; };

export const snapTo = (m: number, step: number) => Math.round(m / step) * step;
const within = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
/** the column and the minute under a point; a point outside counts as the nearest edge */
export function pointAt(p: { x: number; y: number }, box: { left: number; top: number; width: number; height: number }, cols: number): { col: number; minute: number } {
  return { col: box.width > 0 ? within(Math.floor(((p.x - box.left) / box.width) * cols), 0, cols - 1) : 0, minute: box.height > 0 ? within(((p.y - box.top) / box.height) * DAY_MIN, 0, DAY_MIN) : 0 };
}
/** brought this much nearer an edge, it was meant for it */
export const PUSH = 24;
/** What a hand has done at the top and the bottom: the furthest it has been from each since it was pressed, or since it left the one where the hours ran; and where they run now */
export interface Reach { lo: number; hi: number; on: -1 | 0 | 1 }
export const reachFrom = (y: number): Reach => ({ lo: y, hi: y, on: 0 });
/** Which way the hours run: -1 up, 1 down. Only once the hand has been brought towards that edge, or is past it: what's picked up beside an edge and goes sideways keeps its time. From then on they run while it's held there */
export function reach(r: Reach, y: number, top: number, bottom: number, zone: number): -1 | 0 | 1 {
  const near = y < top + zone ? -1 : y > bottom - zone ? 1 : 0;
  if (r.on && near !== r.on) Object.assign(r, reachFrom(y));
  r.lo = Math.min(r.lo, y); r.hi = Math.max(r.hi, y);
  const by = near < 0 ? r.hi - y : y - r.lo, past = near < 0 ? top - y : y - bottom;
  // (the window may end where the days do: the last pixels count as past it)
  if (near && (by >= PUSH || past > 0 || (past >= -2 && by >= PUSH / 4))) r.on = near;
  return r.on;
}
/** quarters of an hour; five minutes when Alt is held and the hours are tall enough to hit them */
export const stepFor = (alt: boolean, hourPx: number): number => (alt && hourPx >= 72 ? 5 : 15);

/** a plain press: the half hour it's in (the quarter, when the hours are tall) */
export function pressSpot(at: Place, hourPx: number, length: number): Spot {
  if (at.minute == null) return { day: at.day, minute: null, length, days: 1 };
  const step = hourPx >= 72 ? 15 : 30;
  return { day: at.day, minute: Math.min(Math.floor(at.minute / step) * step, DAY_MIN - step), length };
}
/** what's between two places, either way round */
export function drawSpot(a: Place, b: Place, zone: string, step: number, length: number): Spot {
  const [s, e] = a.day < b.day || (a.day === b.day && (a.minute ?? 0) <= (b.minute ?? 0)) ? [a, b] : [b, a];
  if (s.minute == null || e.minute == null) return { day: s.day, minute: null, length, days: daysFrom(s.day, e.day) + 1 };
  const minute = Math.min(Math.floor(s.minute / step) * step, DAY_MIN - step);
  const to = Math.max(daysFrom(s.day, e.day) * DAY_MIN + Math.ceil(e.minute / step) * step, minute + step);
  return { day: s.day, minute, length: realLength(s.day, minute, s.day, to, zone) || step };
}
const realLength = (day: string, minute: number, endDay: string, end: number, zone: string) => Math.round((instantOf(endDay, end, zone) - instantOf(day, minute, zone)) / MIN);

/** A block taken hold of at one place and brought to another. */
export function moveBy(b: Block, grab: Place, to: Place, zone: string, step: number): By {
  const first = dayAt(b.start, zone), days = daysFrom(grab.day, to.day);
  if (isBar(b)) return b.allDay && to.minute != null ? { days: daysFrom(first, to.day), minutes: 0, minute: within(snapTo(to.minute, step), 0, DAY_MIN - step) } : { days, minutes: 0 };
  if (to.minute == null) return { days: daysFrom(first, to.day), minutes: 0, minute: null };
  const start = minuteAt(b.start, zone), by = to.minute - (grab.minute ?? 0);
  // (one at ten past stays at ten past until it's really moved)
  let m = Math.abs(by) < step / 2 ? start : snapTo(start + by, step);
  // held by the day it begins on, it goes on beginning there; held by the day after, it may begin on another
  if (grab.day === first) m = within(m, 0, DAY_MIN - step);
  const over = Math.floor(m / DAY_MIN);
  return { days: days + over, minutes: m - over * DAY_MIN - start };
}
export const isStill = (by: By) => !by.days && !by.minutes && by.minute === undefined;

/** where a block is after that (what the page does with onMove, for drawing it on the way) */
export function movedBlock<T extends Block>(b: T, move: By, zone: string, length: number): T {
  const by = byOf(b, move), day = addDays(dayAt(b.start, zone), by.days);
  if (by.minute === null && b.kind === "offer") return b;   // (a time that's offered has one)
  if (by.minute === null) return { ...b, allDay: true, start: instantOf(day, 0, zone), end: instantOf(addDays(day, 1), 0, zone) };
  if (b.allDay) {
    const last = addDays(blockDays(b, zone).last, by.days);
    if (by.minute === undefined) return { ...b, start: instantOf(day, 0, zone), end: instantOf(addDays(last, 1), 0, zone) };
    const start = instantOf(day, by.minute, zone);
    return { ...b, allDay: false, start, end: start + (b.kind === "task" ? Math.max(5, durOf(b.task)) : length) * MIN };
  }
  const start = instantLike(day, minuteAt(b.start, zone) + by.minutes, zone, b.start);
  return { ...b, start, end: start + (b.end - b.start) };
}
/** Where a block is among the new ones. It gets another id once its calendar has answered (one just made, one of a series that became a series of its own, one in another calendar): then it's the one that came in its place, called the same and at the same time */
export function stillHere(b: Block, now: Block[], before: Block[]): Block | undefined {
  const it = now.find((x) => x.id === b.id); if (it || (b.kind !== "event" && b.kind !== "task")) return it;
  const was = before.find((x) => x.id === b.id) ?? b, had = new Set(before.map((x) => x.id));
  return now.find((x) => !had.has(x.id) && x.kind === was.kind && x.title === was.title && x.start === was.start && x.end === was.end && x.allDay === was.allDay);
}
export function spotBlock<T extends Block>(b: T, s: Spot, zone: string): T {
  if (s.minute == null) return { ...b, allDay: true, start: instantOf(s.day, 0, zone), end: instantOf(addDays(s.day, Math.max(1, s.days ?? 1)), 0, zone) };
  const start = s.at ?? instantOf(s.day, s.minute, zone);
  return { ...b, allDay: false, start, end: start + s.length * MIN };
}
export function spotOf(b: Block, zone: string): Spot {
  const { first, last } = blockDays(b, zone);
  return b.allDay ? { day: first, minute: null, length: 0, days: daysFrom(first, last) + 1 } : spotAt(b.start, Math.round((b.end - b.start) / MIN), zone);
}

/** One end of a block pulled to a place. A task stays on its day: it has one date. */
export function pullSpot(b: Block, edge: "start" | "end", to: Place, zone: string, step: number): Spot {
  const { first, last } = blockDays(b, zone);
  if (b.allDay) {
    const a = edge === "start" ? (to.day < last ? to.day : last) : first, z = edge === "end" ? (to.day > first ? to.day : first) : last;
    return { day: a, minute: null, length: 0, days: daysFrom(a, z) + 1 };
  }
  const one = b.kind === "task";
  if (edge === "end") {
    const day = one ? first : to.day, m = within(snapTo(one && to.day !== first ? (to.day > first ? DAY_MIN : 0) : to.minute ?? DAY_MIN, step), 0, DAY_MIN);
    return spotAt(b.start, Math.max(step, Math.round((instantOf(day, m, zone) - b.start) / MIN)), zone);
  }
  const day = one ? first : to.day, m = within(snapTo(one && to.day !== first ? (to.day > first ? DAY_MIN : 0) : to.minute ?? 0, step), 0, DAY_MIN - step);
  const from = Math.min(instantOf(day, m, zone), b.end - step * MIN);
  return spotAt(from, Math.round((b.end - from) / MIN), zone);
}

/* ---- in words ---- */
/** "10:15–11:00"; with twelve hours "10:15–11 AM", and both halves said when they differ */
export function timeSpan(b: Pick<Block, "start" | "end">, zone: string, twelve: boolean): string {
  const a = clock(minuteAt(b.start, zone), twelve), z = clock(minuteAt(b.end, zone), twelve);
  return twelve && a.slice(-3) === z.slice(-3) ? `${a.slice(0, -3)}–${z}` : `${a}–${z}`;
}
/** for a screen reader: "10:15 to 11:00, Wednesday 6 January" */
export function whenSpoken(b: Block, zone: string, twelve: boolean): string {
  const { first, last } = blockDays(b, zone);
  if (b.allDay) return first === last ? `all day, ${dayFull(first)}` : `${dayFull(first)} to ${dayFull(last)}`;
  const a = clock(minuteAt(b.start, zone), twelve), z = clock(minuteAt(b.end, zone), twelve), end = dayAt(b.end, zone);
  return first === last ? `${a} to ${z}, ${dayFull(first)}` : `${a}, ${dayFull(first)}, to ${z}, ${dayFull(end)}`;
}
export const placeWords = (p: Place, twelve: boolean) => (p.minute == null ? dayShort(p.day) : `${dayShort(p.day)}, ${clock(p.minute, twelve)}`);

/** A zone as people write it: GMT, BST, EST, AEST where there is such a name, else GMT+5:30. */
const LANDS = ["en-GB", "en-US", "en-CA", "en-AU", "en-NZ", "en-IN", "en-ZA"];
const names = new Map<string, string>();
export function zoneShort(zone: string, at: number): string {
  const key = `${zone}|${Math.floor(at / 86_400_000)}`, had = names.get(key);
  if (had) return had;
  let out = "";
  for (const l of LANDS) {
    try {
      const n = new Intl.DateTimeFormat(l, { timeZone: zone, timeZoneName: "short" }).formatToParts(at).find((p) => p.type === "timeZoneName")?.value ?? "";
      if (/^[A-Z]{2,5}$/.test(n)) { out = n; break; }
      out ||= n.replace("UTC", "GMT");
    } catch { /* an unknown zone */ }
  }
  names.set(key, out || zone);
  return out || zone;
}
