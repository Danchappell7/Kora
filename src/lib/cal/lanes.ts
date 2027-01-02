/* ============================================================
   KANBO — Calendar: where blocks are drawn (pure).
   A timed block is cut into one piece for each day it's on. Pieces
   that overlap share the day's width; one that begins well after the
   one under it lies on top of it, a little in from its edge, so both
   names can be read. Whole days, and anything a day long or longer,
   are bars across the days in the row above. The order is always the
   same for the same blocks, whatever order they come in.
   ============================================================ */
import { addDays, DAY_MIN, dayAt, daysFrom, minuteAt } from "./days";
import { blockDays } from "./blocks";
import type { Block } from "./types";

const DAY_MS = DAY_MIN * 60_000;
/** in the row for whole days */
export const isBar = (b: Pick<Block, "allDay" | "start" | "end">): boolean => b.allDay || b.end - b.start >= DAY_MS;

/** the part of a block that's on one day: from and to are minutes of that day */
export interface Piece { b: Block; from: number; to: number; first: boolean; last: boolean }
/** a piece with its place: l and w are parts of the day's width (0–1), dl and dw how many steps it is set in */
export interface Placed extends Piece { l: number; w: number; dl: number; dw: number; z: number; room: number; /** minutes until one that lies on it covers it: there its words end */ clear: number }

/** the pieces of a block, by day. Its minutes are the clock's: on the day the clocks change the column is drawn like any other */
export function piecesOf(b: Block, zone: string): { day: string; piece: Piece }[] {
  const { first, last } = blockDays(b, zone), from = minuteAt(b.start, zone), n = daysFrom(first, last);
  const ends = dayAt(b.end, zone) > last ? DAY_MIN : minuteAt(b.end, zone);
  return Array.from({ length: n + 1 }, (_, i) => {
    const f = i ? 0 : from;
    let t = i === n ? ends : DAY_MIN;
    if (t <= f) t = Math.min(DAY_MIN, f + Math.round((b.end - b.start) / 60_000));   // (the clock went back in the middle of it)
    return { day: addDays(first, i), piece: { b, from: f, to: t, first: i === 0, last: i === n } };
  });
}

/** begins this much later: the one under it has shown its name by then */
const LATER = 30;
/** what even the shortest takes up */
const LEAST = 15;
/** a gap beside the others is used when it's at least this wide */
const WIDE = 0.25;
/** a step in, for one that lies on top of another; and the least a place may be wide before they all share the day instead (px) */
export const INSET = 10;
const SLIVER = 24;

const byTime = (a: Piece, b: Piece) => a.from - b.from || b.to - a.to || (a.b.kind === b.b.kind ? 0 : a.b.kind === "event" ? -1 : b.b.kind === "event" ? 1 : 0) || (a.b.id < b.b.id ? -1 : a.b.id > b.b.id ? 1 : 0);

/** px: how wide the day is drawn, when that's known. flat: nothing lies on top of anything (on paper, where what's under it can't be brought up) */
export function placeDay(list: Piece[], px = 0, flat = false): Placed[] {
  const all: Placed[] = [...list].sort(byTime).map((p, i) => ({ ...p, l: 0, w: 1, dl: 0, dw: 0, z: i + 1, room: 0, clear: 0 }));
  const end = (p: Piece) => Math.max(p.to, p.from + LEAST), meets = (a: Piece, b: Piece) => a.from < end(b) && b.from < end(a);
  // what begins at about the same time stands side by side: one group
  const groups: Placed[][] = [], groupOf = new Map<Placed, Placed[]>();
  for (const [i, p] of all.entries()) {
    let near: Placed | null = null;
    for (let j = i - 1; j >= 0 && (flat || p.from - all[j].from < LATER); j--) if (meets(all[j], p)) { near = all[j]; break; }
    const g = near ? groupOf.get(near)! : [];
    if (!near) groups.push(g);
    g.push(p); groupOf.set(p, g);
  }
  const done: Placed[] = [];
  for (const g of groups) {
    const under = done.filter((h) => g.some((p) => meets(h, p)));
    let l = 0, w = 1, inset = 0;
    if (under.length) {
      const gap = widestGap(under);
      if (gap.w >= WIDE) { l = gap.l; w = gap.w; }
      else {
        // on top of the one that began last, unless that's too narrow to hold anything
        const host = [...under].reverse().find((h) => h.w >= WIDE && g[0].from - h.from >= LATER) ?? under.reduce((a, b) => (b.w > a.w ? b : a));
        l = host.l; w = host.w; inset = host.dl + 1;
      }
    }
    share(g, l, w, inset); done.push(...g);
  }
  // in a narrow day steps and gaps can leave less than a name's width: there, what overlaps is side by side, each as wide as the others
  if (px > 0) {
    const width = (p: Placed) => p.w * px - p.dw * INSET - 2; let near: Placed[] = [], till = -1;
    const even = () => { const least = Math.min(...near.map(width)); if (least >= SLIVER) return; const was = near.map((p) => ({ l: p.l, w: p.w, dl: p.dl, dw: p.dw })); share(near, 0, 1, 0); if (Math.min(...near.map(width)) <= least) near.forEach((p, i) => Object.assign(p, was[i])); };
    for (const p of all) { if (near.length && p.from >= till) { even(); near = []; till = -1; } near.push(p); till = Math.max(till, end(p)); }
    if (near.length) even();
  }
  /** side by side in a part of the width */
  function share(g: Placed[], l: number, w: number, inset: number) {
    const cols: Placed[][] = [], at = new Map<Placed, number>();
    for (const p of g) {
      let c = cols.findIndex((col) => col.every((q) => !meets(q, p)));
      if (c < 0) { c = cols.length; cols.push([]); }
      cols[c].push(p); at.set(p, c);
    }
    for (const p of g) {
      const c = at.get(p)!; let to = c + 1;
      while (to < cols.length && cols[to].every((q) => !meets(q, p))) to++;
      const n = cols.length;
      p.l = l + (w * c) / n; p.w = (w * (to - c)) / n;
      // (the steps in are shared between the columns, so the last one still ends at the edge)
      p.dl = inset * (1 - c / n); p.dw = (inset * (to - c)) / n;
    }
  }
  // how far a short one may grow before it meets the next one in its place
  for (const p of all) {
    let next = DAY_MIN, on = DAY_MIN;
    for (const q of all) if (q !== p && q.from > p.from && q.l < p.l + p.w - 1e-6 && p.l < q.l + q.w - 1e-6) { on = Math.min(on, q.from); if (q.from >= p.to) next = Math.min(next, q.from); }
    p.room = next - p.from; p.clear = on - p.from;
  }
  return all;
}
function widestGap(taken: Placed[]): { l: number; w: number } {
  let best = { l: 0, w: 0 }, at = 0;
  for (const t of [...taken].sort((a, b) => a.l - b.l)) { if (t.l - at > best.w + 1e-9) best = { l: at, w: t.l - at }; at = Math.max(at, t.l + t.w); }
  return 1 - at > best.w + 1e-9 ? { l: at, w: 1 - at } : best;
}

/** the timed blocks of some days, each day's with their places. Busy times of others aren't in the way: they're drawn behind */
export function placeDays(blocks: Block[], days: string[], zone: string, px = 0): Map<string, { placed: Placed[]; behind: Piece[] }> {
  const on = new Map(days.map((d) => [d, { list: [] as Piece[], behind: [] as Piece[] }]));
  for (const b of blocks) if (!isBar(b)) for (const { day, piece } of piecesOf(b, zone)) { const d = on.get(day); if (d) (b.kind === "busy" ? d.behind : d.list).push(piece); }
  return new Map([...on].map(([d, x]) => [d, { placed: placeDay(x.list, px), behind: x.behind }]));
}

/** a bar in the row for whole days: from column c0 to c1, cut where it goes on outside what's shown */
export interface Bar { b: Block; c0: number; c1: number; row: number; cutL: boolean; cutR: boolean }
/** Rows are given first to what touches the days in view (main: from, to): what's only beside them never moves those. What's being made is on the first. */
export function placeBars(blocks: Block[], days: string[], zone: string, main: [number, number] = [0, days.length - 1]): Bar[] {
  const out: Bar[] = [];
  for (const b of blocks) {
    if (!isBar(b) || b.kind === "busy") continue;
    const on = blockDays(b, zone);
    // (weekends may be left out: a bar covers the days that are there)
    let c0 = days.findIndex((d) => d >= on.first), c1 = days.length - 1;
    while (c1 >= 0 && days[c1] > on.last) c1--;
    if (c0 < 0 || c1 < c0) continue;
    if (days[c0] > on.last) c0 = c1 + 1;
    if (c1 < c0) continue;
    out.push({ b, c0, c1, row: 0, cutL: on.first < days[c0], cutR: on.last > days[c1] });
  }
  const seen = (x: Bar) => x.c1 >= main[0] && x.c0 <= main[1], from = (x: Bar) => Math.max(x.c0, main[0]), made = (x: Bar) => (x.b.kind === "draft" ? 0 : 1), task = (x: Bar) => (x.b.kind === "task" ? 1 : 0);
  out.sort((a, b) => Number(seen(b)) - Number(seen(a)) || made(a) - made(b) || task(a) - task(b) || from(a) - from(b) || (b.c1 - b.c0) - (a.c1 - a.c0) || a.b.start - b.b.start || (a.b.id < b.b.id ? -1 : 1));
  const rows: Bar[][] = [];
  for (const x of out) {
    let r = rows.findIndex((row) => row.every((y) => y.c1 < x.c0 || y.c0 > x.c1));
    if (r < 0) { r = rows.length; rows.push([]); }
    rows[r].push(x); x.row = r;
  }
  return out;
}
/** how many lines a folded row shows, and how many things are left out of each column */
export function foldBars(bars: Bar[], cols: number, open: boolean, lines = 2): { rows: number; shown: number; more: number[] } {
  const rows = bars.reduce((n, x) => Math.max(n, x.row + 1), 0), shown = open || rows <= lines + 1 ? rows : lines;   // (one more line is no taller than saying so)
  const more = Array.from({ length: cols }, (_, c) => bars.filter((x) => x.row >= shown && x.c0 <= c && c <= x.c1).length);
  return { rows, shown, more };
}

/** the order on one day of the month: whole days, then times, then tasks; what's being made comes first, so it's seen */
const order = (b: Block) => (b.kind === "draft" ? -1 : b.kind === "task" ? 2 : b.allDay ? 0 : 1);
/**
 * A week of the month in so many lines. What doesn't fit is counted
 * (more), and a day that leaves something out keeps its last line for
 * saying so. A bar is left out of all its days or of none.
 */
export function fillWeek(blocks: Block[], days: string[], zone: string, lines: number): { shown: Bar[]; more: number[] } {
  const cols = days.length, bars: Bar[] = [], own: Block[][] = days.map(() => []);
  for (const b of blocks) {
    if (b.kind === "busy") continue;
    const on = isBar(b) ? blockDays(b, zone) : { first: dayAt(b.start, zone), last: dayAt(b.start, zone) };   // (a night belongs to the day it begins on)
    const c0 = days.findIndex((d) => d >= on.first); let c1 = cols - 1;
    while (c1 >= 0 && days[c1] > on.last) c1--;
    if (c0 < 0 || c1 < c0) continue;
    if (on.first === on.last) own[c0].push(b); else bars.push({ b, c0, c1, row: 0, cutL: on.first < days[c0], cutR: on.last > days[c1] });
  }
  bars.sort((a, b) => a.c0 - b.c0 || b.c1 - b.c0 - (a.c1 - a.c0) || a.b.start - b.b.start || (a.b.id < b.b.id ? -1 : 1));
  own.forEach((l) => l.sort((a, b) => order(a) - order(b) || a.start - b.start || (a.id < b.id ? -1 : 1)));
  const rows: Bar[][] = [];
  for (const x of bars) { let r = rows.findIndex((row) => row.every((y) => y.c1 < x.c0 || y.c0 > x.c1)); if (r < 0) { r = rows.length; rows.push([]); } rows[r].push(x); x.row = r; }
  const on = (c: number) => bars.filter((x) => x.c0 <= c && c <= x.c1);
  const room = days.map((_, c) => (on(c).length + own[c].length > lines || on(c).some((x) => x.row >= lines) ? lines - 1 : lines));
  // (a bar left out for one day's sake makes its other days say so too)
  const out = new Set(bars.filter((x) => { for (let c = x.c0; c <= x.c1; c++) if (x.row >= room[c]) return true; return false; }));
  for (const x of out) for (let c = x.c0; c <= x.c1; c++) room[c] = Math.min(room[c], lines - 1);
  const shown = bars.filter((x) => !out.has(x)), more = days.map((_, c) => {
    const taken = new Set(shown.filter((x) => x.c0 <= c && c <= x.c1).map((x) => x.row)); let left = on(c).filter((x) => out.has(x)).length, row = 0;
    for (const b of own[c]) { while (taken.has(row)) row++; if (row < room[c]) shown.push({ b, c0: c, c1: c, row: row++, cutL: false, cutR: false }); else left++; }
    return left;
  });
  return { shown, more };
}
