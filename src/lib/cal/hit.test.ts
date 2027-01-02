import { describe, expect, it } from "vitest";
import type { Task } from "../../data/types";
import { addDays, dayAt, instantOf, minuteAt } from "./days";
import { byOf, drawSpot, isStill, moveBy, movedBlock, pointAt, pressSpot, pullSpot, reach, reachFrom, spotBlock, spotOf, stepFor, stillHere, timeSpan, whenSpoken, zoneShort } from "./hit";
import type { Block } from "./types";

const LON = "Europe/London", NY = "America/New_York", D = "2027-01-06", MIN = 60_000;
const ev = (day: string, from: number, len: number, zone = LON): Block => { const start = instantOf(day, from, zone); return { kind: "offer", id: "a", title: "A", color: "", allDay: false, movable: true, start, end: start + len * MIN }; };
const whole = (first: string, last = first): Block => ({ ...ev(first, 0, 0), allDay: true, end: instantOf(addDays(last, 1), 0, LON) });
const task = (b: Block, dur = 45): Block => ({ ...b, kind: "task", done: false, task: { id: "a", title: "A", dur } as Task });
const at = (day: string, minute: number | null) => ({ day, minute });

describe("where a point is", () => {
  const box = { left: 100, top: -200, width: 700, height: 1440 };
  it("the column and the minute, and the nearest edge from outside", () => {
    expect(pointAt({ x: 100, y: -200 }, box, 7)).toEqual({ col: 0, minute: 0 }); expect(pointAt({ x: 399, y: 340 }, box, 7)).toEqual({ col: 2, minute: 540 });
    expect(pointAt({ x: 5000, y: 9999 }, box, 7)).toEqual({ col: 6, minute: 1440 }); expect(pointAt({ x: 0, y: -999 }, box, 7)).toEqual({ col: 0, minute: 0 });
    expect(pointAt({ x: 3, y: 3 }, { left: 0, top: 0, width: 0, height: 0 }, 7)).toEqual({ col: 0, minute: 0 });
  });
  it("five minutes only with Alt and tall hours", () => expect([stepFor(false, 120), stepFor(true, 48), stepFor(true, 72)]).toEqual([15, 15, 5]));
});

describe("something new", () => {
  it("a press takes the half hour it's in, the quarter when hours are tall, and is as long as usual", () => {
    expect(pressSpot(at(D, 590), 48, 30)).toEqual({ day: D, minute: 570, length: 30 }); expect(pressSpot(at(D, 590), 96, 30)).toEqual({ day: D, minute: 585, length: 30 });
    expect(pressSpot(at(D, 1440), 48, 30).minute).toBe(1410); expect(pressSpot(at(D, null), 48, 30)).toEqual({ day: D, minute: null, length: 30, days: 1 });
  });
  it("drawing covers the quarters touched, either way, never less than one", () => {
    expect(drawSpot(at(D, 542), at(D, 607), LON, 15, 30)).toEqual({ day: D, minute: 540, length: 75 }); expect(drawSpot(at(D, 607), at(D, 542), LON, 15, 30)).toEqual({ day: D, minute: 540, length: 75 });
    expect(drawSpot(at(D, 541), at(D, 543), LON, 15, 30).length).toBe(15); expect(drawSpot(at(D, 1439), at(D, 1440), LON, 15, 30)).toEqual({ day: D, minute: 1425, length: 15 });
  });
  it("goes over days, and over midnight", () => {
    expect(drawSpot(at(D, 1380), at("2027-01-07", 60), LON, 15, 30)).toEqual({ day: D, minute: 1380, length: 120 });
    expect(drawSpot(at("2027-01-08", null), at(D, null), LON, 15, 30)).toEqual({ day: D, minute: null, length: 30, days: 3 });
  });
  it("is as long as it really takes on the day the clocks change", () => {
    expect(drawSpot(at("2027-03-28", 0), at("2027-03-28", 180), LON, 15, 30).length).toBe(120); expect(drawSpot(at("2027-03-14", 60), at("2027-03-14", 240), NY, 15, 30).length).toBe(120);
    expect(drawSpot(at("2027-10-31", 0), at("2027-10-31", 180), LON, 15, 30).length).toBe(240);
  });
});

describe("moving", () => {
  it("snaps to the quarter, but one at ten past stays there until it's really moved", () => {
    const b = ev(D, 550, 30);
    expect(moveBy(b, at(D, 560), at(D, 565), LON, 15)).toEqual({ days: 0, minutes: 0 }); expect(isStill(moveBy(b, at(D, 560), at(D, 565), LON, 15))).toBe(true);
    expect(moveBy(b, at(D, 560), at("2027-01-08", 578), LON, 15)).toEqual({ days: 2, minutes: 20 });   // 09:30
  });
  it("stays on the day it's over, however far up or down", () => {
    const b = ev(D, 30, 60);
    expect(moveBy(b, at(D, 80), at(D, 0), LON, 15)).toEqual({ days: 0, minutes: -30 }); expect(moveBy(ev(D, 1380, 30), at(D, 1380), at(D, 1440), LON, 15)).toEqual({ days: 0, minutes: 45 });
  });
  it("held by the morning after, a night shift may begin on another day", () => {
    const b = ev(D, 1320, 240), next = "2027-01-07";   // 22:00 to 02:00
    expect(moveBy(b, at(next, 60), at(next, 180), LON, 15)).toEqual({ days: 1, minutes: -1320 }); expect(moveBy(b, at(next, 60), at(next, 0), LON, 15)).toEqual({ days: 0, minutes: -60 });
  });
  it("into the row above, out of it, and along it", () => {
    expect(moveBy(ev(D, 540, 60), at(D, 550), at("2027-01-07", null), LON, 15)).toEqual({ days: 1, minutes: 0, minute: null });
    const bar = whole(D, "2027-01-08");
    expect(moveBy(bar, at("2027-01-07", null), at("2027-01-08", null), LON, 15)).toEqual({ days: 1, minutes: 0 });
    expect(moveBy(bar, at("2027-01-07", null), at("2027-01-08", 617), LON, 15)).toEqual({ days: 2, minutes: 0, minute: 615 });   // (it lands under the pointer)
    expect(moveBy(ev(D, 540, 2000), at(D, null), at("2027-01-07", 600), LON, 15)).toEqual({ days: 1, minutes: 0 });
  });
  it("keeps the clock's time and the real length over a change of the clocks", () => {
    const b = ev("2027-03-27", 540, 90), m = movedBlock(b, { days: 1, minutes: 0 }, LON, 30);
    expect([dayAt(m.start, LON), minuteAt(m.start, LON), (m.end - m.start) / MIN]).toEqual(["2027-03-28", 540, 90]);
    const all = movedBlock(whole("2027-03-27"), { days: 1, minutes: 0 }, LON, 30); expect([all.start, all.end]).toEqual([instantOf("2027-03-28", 0, LON), instantOf("2027-03-29", 0, LON)]);
  });
  it("a time in the day is only for what was a whole day: something with a time chosen along with it keeps its own", () => {
    const by = { days: 1, minutes: 0, minute: 600 }, timed = spotOf(movedBlock(ev(D, 900, 60), by, LON, 30), LON);
    expect(timed).toEqual({ day: "2027-01-07", minute: 900, length: 60 }); expect(byOf(ev(D, 900, 60), by)).toEqual({ days: 1, minutes: 0 }); expect(byOf(whole(D), by)).toBe(by); expect(byOf(ev(D, 900, 60), { days: 0, minutes: 0, minute: null }).minute).toBeNull();
  });
  it("the hour that comes twice: in the second of the two it stays in the second", () => {
    const night = "2027-10-31", again = { ...ev(night, 90, 60), start: Date.parse("2027-10-31T01:30:00Z"), end: Date.parse("2027-10-31T02:30:00Z") };   // (01:30 on the clock, for the second time)
    expect(new Date(movedBlock(again, { days: 0, minutes: 15 }, LON, 30).start).toISOString()).toBe("2027-10-31T01:45:00.000Z");
    expect(new Date(movedBlock(again, { days: 0, minutes: 90 }, LON, 30).start).toISOString()).toBe("2027-10-31T03:00:00.000Z"); expect(new Date(movedBlock(again, { days: 1, minutes: 0 }, LON, 30).start).toISOString()).toBe("2027-11-01T01:30:00.000Z");
    const pulled = spotBlock(again, pullSpot(again, "end", at(night, 180), LON, 15), LON); expect([new Date(pulled.start).toISOString(), new Date(pulled.end).toISOString()]).toEqual(["2027-10-31T01:30:00.000Z", "2027-10-31T03:00:00.000Z"]);
    expect(spotBlock(again, spotOf(again, LON), LON)).toEqual(again);
  });
  it("out of the row above, an event is as long as usual and a task as long as it takes", () => {
    const by = { days: 0, minutes: 0, minute: 600 };
    expect(spotOf(movedBlock(whole(D), by, LON, 30), LON)).toEqual({ day: D, minute: 600, length: 30 }); expect(spotOf(movedBlock(task(whole(D)), by, LON, 30), LON).length).toBe(45);
    expect(spotOf(movedBlock(task(ev(D, 540, 60)), { days: 0, minutes: 0, minute: null }, LON, 30), LON)).toEqual({ day: D, minute: null, length: 0, days: 1 });
  });
});

describe("pulling an end", () => {
  it("the end, over midnight too, and never before the beginning", () => {
    const b = ev(D, 540, 60);
    expect(pullSpot(b, "end", at(D, 668), LON, 15)).toEqual({ day: D, minute: 540, length: 135 }); expect(pullSpot(b, "end", at("2027-01-07", 60), LON, 15).length).toBe(960);
    expect(pullSpot(b, "end", at(D, 100), LON, 15).length).toBe(15); expect(pullSpot(b, "end", at(D, 1440), LON, 15).length).toBe(900);
  });
  it("the beginning, with the end where it was", () => {
    expect(pullSpot(ev(D, 540, 60), "start", at(D, 497), LON, 15)).toEqual({ day: D, minute: 495, length: 105 }); expect(pullSpot(ev(D, 540, 60), "start", at(D, 900), LON, 15)).toEqual({ day: D, minute: 585, length: 15 });
    expect(pullSpot(ev(D, 30, 60), "start", at("2027-01-05", 1380), LON, 15)).toEqual({ day: "2027-01-05", minute: 1380, length: 150 });
  });
  it("a task stays on its day", () => {
    expect(pullSpot(task(ev(D, 1380, 30)), "end", at("2027-01-07", 90), LON, 15)).toEqual({ day: D, minute: 1380, length: 60 });
    expect(pullSpot(task(ev(D, 60, 30)), "start", at("2027-01-05", 90), LON, 15)).toEqual({ day: D, minute: 0, length: 90 });
  });
  it("a bar by whole days", () => {
    expect(pullSpot(whole(D, "2027-01-07"), "end", at("2027-01-09", null), LON, 15)).toMatchObject({ day: D, minute: null, days: 4 }); expect(pullSpot(whole(D, "2027-01-07"), "start", at("2027-01-09", null), LON, 15)).toMatchObject({ day: "2027-01-07", days: 1 });
    expect(pullSpot(whole(D, "2027-01-07"), "end", at("2027-01-01", 300), LON, 15)).toMatchObject({ day: D, days: 1 });
  });
  it("over the night the clocks change, by real time", () => expect(pullSpot(ev("2027-03-27", 1380, 60), "end", at("2027-03-28", 180), LON, 15).length).toBe(180));
  it("a spot and its block are the same thing", () => { for (const b of [ev(D, 540, 60), whole(D, "2027-01-09")]) { const x = spotBlock(b, spotOf(b, LON), LON); expect([x.start, x.end, x.allDay]).toEqual([b.start, b.end, b.allDay]); } });
});

describe("in words", () => {
  it("times and days", () => {
    expect([timeSpan(ev(D, 540, 75), LON, false), timeSpan(ev(D, 540, 75), LON, true), timeSpan(ev(D, 690, 60), LON, true)]).toEqual(["09:00–10:15", "9–10:15 AM", "11:30 AM–12:30 PM"]);
    expect(whenSpoken(ev(D, 540, 75), LON, false)).toBe("09:00 to 10:15, Wednesday 6 January"); expect(whenSpoken(ev(D, 1380, 120), LON, false)).toBe("23:00, Wednesday 6 January, to 01:00, Thursday 7 January");
    expect(whenSpoken(whole(D), LON, false)).toBe("all day, Wednesday 6 January"); expect(whenSpoken(whole(D, "2027-01-08"), LON, false)).toBe("Wednesday 6 January to Friday 8 January");
  });
  it("zones by the name people use, where there is one", () => {
    const jan = instantOf(D, 720, LON), jul = instantOf("2027-07-06", 720, LON);
    expect([zoneShort(LON, jan), zoneShort(LON, jul), zoneShort(NY, jan), zoneShort(NY, jul), zoneShort("Australia/Sydney", jan)]).toEqual(["GMT", "BST", "EST", "EDT", "AEDT"]);
    expect(zoneShort("Asia/Kathmandu", jan)).toMatch(/^(NPT|GMT\+5:45)$/);   // (what it is called differs between browsers)
  });
});

describe("the edges", () => {
  const go = (...ys: number[]) => { const r = reachFrom(ys[0]); return ys.slice(1).map((y) => reach(r, y, 100, 800, 44)); };
  it("the hours run once it's been brought there, or is past it, until it's brought away", () => {
    expect(go(110, 110, 104, 120)).toEqual([0, 0, 0]); expect(go(790, 790, 796)).toEqual([0, 0]); expect(go(400, 300, 150, 140, 140, 150, 130, 120)).toEqual([0, 0, -1, -1, 0, 0, -1]);
    expect(go(400, 740, 760, 760)).toEqual([0, 1, 1]); expect(go(790, 801)).toEqual([1]); expect(go(790, 799)).toEqual([1]); expect(go(797, 799)).toEqual([0]); expect(go(110, 99)).toEqual([-1]);
  });
});
describe("the same thing under another id", () => {
  const e = (id: string, from = 540, title = "A"): Block => ({ ...ev(D, from, 60), kind: "event", id, title } as unknown as Block);
  it("is what came in its place, never what was there before, and never an offered time", () => {
    const was = e("new-1"), twin = e("twin"), now = e("g-7"); expect(stillHere(was, [now, twin], [was, twin])).toBe(now); expect(stillHere(was, [was, now], [was])).toBe(was); expect(stillHere(was, [twin], [was, twin])).toBeUndefined();
    expect(stillHere(was, [e("g-7", 600), e("g-8", 540, "B"), task(ev(D, 540, 60))], [was])).toBeUndefined(); expect(stillHere(e("new-1", 600), [now], [was])).toBe(now); expect(stillHere(ev(D, 540, 60), [{ ...ev(D, 540, 60), id: "z" }], [])).toBeUndefined();
  });
});
it("along with others into the row, whole days go by the days alone; a time that's offered stays one", () => {
  const into = { days: 1, minutes: 0, minute: null }; expect(byOf(whole(D), into)).toEqual({ days: 1, minutes: 0 }); expect(byOf(ev(D, 540, 60), into)).toBe(into); expect(movedBlock(ev(D, 540, 60), into, LON, 30)).toEqual(ev(D, 540, 60));
});
