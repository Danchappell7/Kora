import { describe, expect, it } from "vitest";
import { addDays, instantOf } from "./days";
import { fillWeek, foldBars, isBar, piecesOf, placeBars, placeDay, placeDays, type Piece } from "./lanes";
import type { Block } from "./types";

const LON = "Europe/London", NY = "America/New_York", DAY = "2027-01-06";
const MIN = 60_000;
export const ev = (id: string, day: string, from: number, len: number, o: Partial<Block> = {}, zone = LON): Block => {
  const start = instantOf(day, from, zone);
  return { kind: "busy", who: "", id, title: id, color: "#3f7fe0", allDay: false, movable: true, start, end: start + len * MIN, ...o, ...(o.kind ? {} : { kind: "offer" }) } as Block;
};
const whole = (id: string, first: string, last = first, o: Partial<Block> = {}) => ev(id, first, 0, 0, { allDay: true, end: instantOf(addDays(last, 1), 0, LON), ...o });
const piece = (id: string, from: number, to: number): Piece => ({ b: ev(id, DAY, from, to - from), from, to, first: true, last: true });
const where = (list: Piece[]) => Object.fromEntries(placeDay(list).map((p) => [p.b.id, [+p.l.toFixed(3), +p.w.toFixed(3), +p.dl.toFixed(2)]]));

describe("pieces of a block", () => {
  it("one on one day, two over midnight, and none for a day it only ends at the beginning of", () => {
    expect(piecesOf(ev("a", DAY, 540, 60), LON)).toMatchObject([{ day: DAY, piece: { from: 540, to: 600, first: true, last: true } }]);
    expect(piecesOf(ev("a", DAY, 1380, 120), LON)).toMatchObject([{ day: DAY, piece: { from: 1380, to: 1440, last: false } }, { day: "2027-01-07", piece: { from: 0, to: 60, first: false } }]);
    expect(piecesOf(ev("a", DAY, 1380, 60), LON)).toMatchObject([{ day: DAY, piece: { from: 1380, to: 1440, first: true, last: true } }]);
  });
  it("shows the clock's minutes on the day the clocks go forward: 00:30 to 02:30 is two hours on the grid, one in truth", () => {
    for (const [zone, day, from, to] of [[LON, "2027-03-28", 30, 150], [NY, "2027-03-14", 90, 210]] as const)
      expect(piecesOf(ev("a", day, from, 60, {}, zone), zone)).toMatchObject([{ day, piece: { from, to } }]);
  });
  it("never ends before it begins on the day they go back", () => {
    const start = instantOf("2027-10-31", 105, LON);   // 01:45, and half an hour later the clock says 01:15
    expect(piecesOf({ ...ev("a", DAY, 0, 0), start, end: start + 30 * MIN }, LON)).toMatchObject([{ piece: { from: 105, to: 135 } }]);
  });
});

describe("a day's width", () => {
  it("is one's own when nothing else is there", () => expect(where([piece("a", 540, 600), piece("b", 600, 660)])).toEqual({ a: [0, 1, 0], b: [0, 1, 0] }));
  it("is shared by what begins together, and each grows to what's free", () => {
    expect(where([piece("a", 540, 660), piece("b", 540, 600), piece("c", 615, 660)])).toMatchObject({ a: [0, 0.5, 0], b: [0.5, 0.5, 0], c: [0.5, 0.5, 0] });
    expect(where([piece("a", 540, 600), piece("b", 540, 600), piece("c", 550, 600)])).toMatchObject({ a: [0, 0.333, 0], b: [0.333, 0.333, 0], c: [0.667, 0.333, 0] });
  });
  it("lets one that begins later lie on top, a step in from the edge", () => {
    expect(where([piece("long", 540, 720), piece("short", 600, 630)])).toEqual({ long: [0, 1, 0], short: [0, 1, 1] });
    expect(where([piece("long", 540, 720), piece("mid", 600, 700), piece("top", 640, 660)])).toMatchObject({ mid: [0, 1, 1], top: [0, 1, 2] });
    const two = where([piece("long", 540, 720), piece("x", 600, 660), piece("y", 600, 660)]);   // (two of them share what's left, and end at the edge)
    expect(two).toMatchObject({ x: [0, 0.5, 1], y: [0.5, 0.5, 0.5] });
  });
  it("uses a gap beside the others before it covers any of them", () => expect(where([piece("a", 540, 720), piece("b", 540, 600), piece("c", 630, 700)])).toMatchObject({ c: [0.5, 0.5, 0] }));
  it("is the same whatever order they come in, also for two at the same time", () => {
    const list = [piece("b", 540, 600), piece("a", 540, 600), piece("d", 570, 660), piece("c", 555, 900), piece("e", 870, 880)];
    expect(where([...list].reverse())).toEqual(where(list)); expect(where(list).a[0]).toBeLessThan(where(list).b[0]);
  });
  it("never lays two that begin at about the same time over each other", () => {
    let seed = 7; const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let round = 0; round < 60; round++) {
      const placed = placeDay(Array.from({ length: 14 }, (_, i) => { const from = rnd(92) * 15; return piece("p" + i, from, Math.min(1440, from + 15 + rnd(12) * 15)); }));
      for (const a of placed) { expect(a.l).toBeGreaterThanOrEqual(0); expect(a.l + a.w).toBeLessThanOrEqual(1.0001); expect(a.w).toBeGreaterThan(0.01);
        for (const b of placed) if (a.b.id < b.b.id && a.from < b.to && b.from < a.to && Math.abs(a.from - b.from) < 30) expect(a.l + a.w <= b.l + 1e-6 || b.l + b.w <= a.l + 1e-6, `${round}: ${a.b.id} ${b.b.id}`).toBe(true); }
    }
  });
  it("knows how far a short one may grow: to the next one in its place", () => {
    const at = Object.fromEntries(placeDay([piece("a", 540, 555), piece("b", 555, 570), piece("c", 900, 905)]).map((p) => [p.b.id, p.room]));
    expect(at).toEqual({ a: 15, b: 345, c: 540 });
  });
  it("knows where one that lies on it begins: its own words end there", () => {
    const at = Object.fromEntries(placeDay([piece("a", 780, 840), piece("b", 810, 870), piece("c", 900, 960)]).map((p) => [p.b.id, p.clear]));
    expect(at).toEqual({ a: 30, b: 90, c: 540 });
  });
  it("where the day is too narrow for that, everything that overlaps there has the same width", () => {
    const five = [piece("a", 645, 885), piece("b", 660, 900), piece("c", 675, 915), piece("d", 720, 780), piece("e", 765, 795), piece("alone", 1000, 1060)], px = (w?: number) => Object.fromEntries(placeDay(five, w).map((p) => [p.b.id, Math.round(p.w * (w ?? 85) - p.dw * 10) - 2]));
    expect(Math.min(...Object.values(px()))).toBeLessThan(12); const even = px(85); expect(Math.min(...Object.values(even))).toBeGreaterThanOrEqual(14); expect(even.alone).toBe(83);
    expect(placeDay(five, 600)).toEqual(placeDay(five));   // (a wide day stays as it is)
    let seed = 7; const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let round = 0; round < 200; round++) for (const w of [85, 110, 170]) for (const p of placeDay(Array.from({ length: 3 + rnd(6) }, (_, i) => { const from = 540 + rnd(24) * 15; return piece("p" + i, from, from + 15 + rnd(12) * 15); }), w)) expect(p.w * w - p.dw * 10, `${round} ${w}`).toBeGreaterThan(w / 9);
  });
  it("…or lays nothing over anything, when it's asked to", () => {
    const list = [piece("a", 540, 720), piece("b", 600, 630), piece("c", 700, 760), piece("d", 800, 830)]; expect(placeDay(list).some((x) => x.dl > 0)).toBe(true);
    expect(Object.fromEntries(placeDay(list, 0, true).map((x) => [x.b.id, [x.l, x.w, x.dl]]))).toEqual({ a: [0, 0.5, 0], b: [0.5, 0.5, 0], c: [0.5, 0.5, 0], d: [0, 1, 0] });
  });
  it("takes a day of 300 in its stride", () => { const t = Date.now(); placeDay(Array.from({ length: 300 }, (_, i) => piece("p" + i, (i * 5) % 1400, (i * 5) % 1400 + 30))); expect(Date.now() - t).toBeLessThan(600); });
});

describe("the days", () => {
  it("leaves bars out, and teammates' busy times behind", () => {
    const at = placeDays([ev("a", DAY, 540, 60), ev("b", DAY, 540, 60, { kind: "busy", who: "Ada" } as Partial<Block>), whole("c", DAY)], [DAY], LON).get(DAY)!;
    expect([at.placed.map((p) => p.b.id), at.behind.map((p) => p.b.id), at.placed[0].w]).toEqual([["a"], ["b"], 1]);
  });
  it("a day long is a bar; 23 hours on a short day, and a night, aren't", () => {
    expect([isBar(ev("a", DAY, 600, 1440)), isBar(ev("a", DAY, 1320, 600)), isBar(ev("a", "2027-03-28", 0, 1380))]).toEqual([true, false, false]);
  });
});

describe("the row for whole days", () => {
  const week = Array.from({ length: 7 }, (_, i) => addDays("2027-01-04", i));
  const rows = (b: Block[], days = week, main?: [number, number]) => Object.fromEntries(placeBars(b, days, LON, main).map((x) => [x.b.id, [x.c0, x.c1, x.row, x.cutL, x.cutR]]));
  it("bars cover their days, cut where they go on, and the next goes on the first line that's free", () => {
    expect(rows([whole("in", "2027-01-05", "2027-01-06"), whole("before", "2027-01-01", "2027-01-04"), whole("after", "2027-01-08", "2027-01-20"), whole("same", "2027-01-06"), whole("gone", "2027-02-01")]))
      .toEqual({ before: [0, 0, 0, true, false], in: [1, 2, 0, false, false], after: [4, 6, 0, false, true], same: [2, 2, 1, false, false] });
  });
  it("go over a weekend that's left out, and aren't there when they're only on it", () => {
    const work = [...week.slice(0, 5), ...week.slice(0, 5).map((d) => addDays(d, 7))];
    expect(rows([whole("a", "2027-01-08", "2027-01-11"), whole("b", "2027-01-09", "2027-01-10"), whole("c", "2027-01-08", "2027-01-09")], work)).toEqual({ a: [4, 5, 0, false, false], c: [4, 4, 1, false, true] });
  });
  it("aren't pushed down by what's only on the days beside", () => {
    const wide = Array.from({ length: 21 }, (_, i) => addDays(week[0], i - 7));
    expect(rows([whole("beside", "2026-12-28", "2027-01-03"), whole("here", "2027-01-04")], wide, [7, 13]).here).toEqual([7, 7, 0, false, false]);
  });
  it("what's being made is on the first line, so it's seen however much there is", () => {
    const b = [...[0, 1, 2, 3].map((i) => whole("a" + i, week[2])), whole("zz", week[2], week[2], { kind: "draft", makes: "event" } as Partial<Block>)]; expect(rows(b).zz[2]).toBe(0);
  });
  it("folds to two lines, and says how many are left out on each day", () => {
    const five = placeBars([0, 1, 2, 3, 4].map((i) => whole("e" + i, week[0], week[i])), week, LON);
    expect(foldBars(five, 7, false)).toEqual({ rows: 5, shown: 2, more: [3, 2, 1, 0, 0, 0, 0] }); expect(foldBars(five, 7, true).shown).toBe(5);
    expect(foldBars(five.filter((x) => x.row < 3), 7, false).shown).toBe(3);   // (a third line is no taller than "1 more")
  });
});

describe("a week of the month", () => {
  const week = Array.from({ length: 7 }, (_, i) => addDays("2027-01-04", i));
  const fill = (b: Block[], lines: number) => { const f = fillWeek(b, week, LON, lines); return { at: Object.fromEntries(f.shown.map((x) => [x.b.id, [x.c0, x.c1, x.row]])), more: f.more }; };
  it("has bars first, then whole days, times and tasks, each on the first line that's free", () => {
    const t = { kind: "task", task: {}, done: false } as unknown as Partial<Block>;
    expect(fill([ev("task", week[1], 480, 30, t), ev("late", week[1], 900, 30), ev("early", week[1], 540, 30), whole("bar", week[0], week[2]), whole("day", week[1]), ev("night", week[3], 1380, 120)], 9).at)
      .toEqual({ bar: [0, 2, 0], day: [1, 1, 1], early: [1, 1, 2], late: [1, 1, 3], task: [1, 1, 4], night: [3, 3, 0] });
  });
  it("keeps the last line for how many more there are, and only where it's needed", () => {
    const four = [0, 1, 2, 3].map((i) => ev("e" + i, week[2], 540 + i * 60, 30));
    expect(fill(four, 4)).toEqual({ at: { e0: [2, 2, 0], e1: [2, 2, 1], e2: [2, 2, 2], e3: [2, 2, 3] }, more: [0, 0, 0, 0, 0, 0, 0] });
    expect(fill(four, 3)).toEqual({ at: { e0: [2, 2, 0], e1: [2, 2, 1] }, more: [0, 0, 2, 0, 0, 0, 0] });
  });
  it("leaves a bar out of all its days or of none", () => {
    const f = fill([whole("a", week[0], week[6]), whole("b", week[0], week[3]), ev("x", week[0], 540, 30)], 2);   // (Monday has three: the second line says so, and "b" can't be on it)
    expect(f).toEqual({ at: { a: [0, 6, 0] }, more: [2, 1, 1, 1, 0, 0, 0] });
  });
});
