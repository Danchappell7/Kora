// A task brought in from a list and held still: at an edge the hours go on, and what's shown is always where it would land.
import { act, cleanup, fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { TaskDropEvent, useTaskDropTarget } from "../../../lib/dnd";
import { monthGrid } from "../../../lib/cal/days";
import { box, ev, show, sizes, spot, WEEK } from "./bench.testkit";

type Target = Parameters<typeof useTaskDropTarget>[0];
const last: { target?: Target } = {};
vi.mock("../../../lib/dnd", async (real) => ({ ...(await real<object>()), useTaskDropTarget: (o: Target) => { last.target = o; return { bind: { ref: () => undefined } }; } }));
const { TimeGrid } = await import("../TimeGrid"), { MonthGrid } = await import("../MonthGrid"), { ListDays } = await import("../ListDays");

let rects: ReturnType<typeof sizes>;
beforeEach(() => { rects = sizes(); });
afterEach(() => { cleanup(); rects.mockRestore(); vi.useRealTimers(); });
const pick = (y: number) => fireEvent.pointerDown(window, { clientY: y });
const at = (y: number) => ({ point: { x: spot(3, 0).clientX, y }, payload: { taskIds: ["t"], meta: { title: "Shop signs", dur: 30 } } }) as unknown as TaskDropEvent;

it("held there the hours go up, in the row above they stay, and it stops when it's let go", () => {
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] }); const p = show(TimeGrid), s = document.querySelector<HTMLElement>(".kcg-scroll")!, pass = () => act(() => { vi.advanceTimersByTime(200); }), air = () => document.querySelector(".kcg-float .kcb")!.textContent;
  s.scrollTop = 300; pick(400); act(() => last.target!.onOver!(at(112))); expect(air()).toContain("00:15"); box.scroll = 48; pass(); expect(s.scrollTop).toBeLessThan(250); expect(air()).toContain("01:15");
  const was = s.scrollTop; act(() => last.target!.onOver!(at(80))); pass(); expect(s.scrollTop).toBe(was);
  act(() => last.target!.onOver!(at(112))); act(() => last.target!.onDrop(at(112))); expect(p.onDropTasks).toHaveBeenCalledWith(["t"], WEEK[3], 75); const then = s.scrollTop; pass(); expect(s.scrollTop).toBe(then);
});
it("picked up beside an edge it doesn't set them going; brought to the bottom it does", () => {
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] }); show(TimeGrid); const s = document.querySelector<HTMLElement>(".kcg-scroll")!, pass = () => act(() => { vi.advanceTimersByTime(200); }); s.scrollTop = 300;
  for (const y of [112, 790]) { pick(y); act(() => last.target!.onOver!(at(y))); pass(); expect(s.scrollTop).toBe(300); act(() => last.target!.onLeave!()); }
  pick(400); act(() => last.target!.onOver!(at(790))); pass(); expect(s.scrollTop).toBeGreaterThan(300); expect(s.hasAttribute("data-kdnd-self")).toBe(true);   // (lib/dnd leaves it alone)
});
it("the wheel, or other days, under a hand that's still: what's shown is where it lands", () => {
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] }); const p = show(TimeGrid), pass = () => act(() => { vi.advanceTimersByTime(50); }), air = () => document.querySelector(".kcg-float .kcb")?.textContent;
  pick(400); act(() => last.target!.onOver!(at(400))); expect(air()).toContain("06:15"); box.scroll = 192; pass(); expect(air()).toContain("10:15"); act(() => last.target!.onDrop(at(400))); expect(p.onDropTasks).toHaveBeenCalledWith(["t"], WEEK[3], 615); expect(air()).toBeUndefined();
});
it("in the month too: the weeks go by under it, and the day that's lit is the day it lands on", () => {
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] }); const p = show(MonthGrid, { days: monthGrid("2027-01-06", 1), prefs: { view: "month" } }), lit = () => document.querySelector<HTMLElement>(".kmg-cell[data-over]")?.dataset.day, pass = () => act(() => { vi.advanceTimersByTime(50); });
  pick(300); act(() => last.target!.onOver!(at(300))); const was = lit(); expect(was).toBe("2027-01-07"); for (let i = 0; i < 5; i++) fireEvent.wheel(document.querySelector(".kmg-weeks")!, { deltaY: 30 }); expect(p.onTravel).toHaveBeenCalled(); pass(); const now = lit(); expect(now).not.toBe(was); act(() => last.target!.onDrop(at(300))); expect(p.onDropTasks.mock.lastCall).toEqual([["t"], now]); expect(lit()).toBeUndefined();
});
it("and in the list", () => {
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] }); const p = show(ListDays, { blocks: WEEK.map((d) => ev(`on ${d}`, d, 600, 60)), prefs: { view: "list" } }), rows = [...document.querySelectorAll<HTMLElement>(".kcl-day")]; let up = 0;
  rows.forEach((r, i) => { r.getBoundingClientRect = () => ({ bottom: 200 + i * 100 - up }) as DOMRect; }); act(() => last.target!.onOver!(at(150))); expect(last.target!.hint).toContain("4 Jan"); up = 200; act(() => { vi.advanceTimersByTime(50); }); expect(last.target!.hint).toContain("6 Jan");
  act(() => last.target!.onDrop(at(150))); expect(p.onDropTasks.mock.lastCall).toEqual([["t"], WEEK[2]]); expect(last.target!.hint).toBeUndefined();
});
it("once it has been over the days a panel that lies over them steps aside, and not before", () => {
  const html = document.documentElement, aside = () => html.hasAttribute("data-kcal-held"); const p = show(TimeGrid);
  pick(400); expect(aside()).toBe(false); act(() => last.target!.onOver!(at(400))); expect(aside()).toBe(true); act(() => last.target!.onLeave!()); expect(aside()).toBe(true);   // (beside them for a moment: still in the hand)
  act(() => last.target!.onDrop(at(400))); pick(400); expect(aside()).toBe(false); act(() => last.target!.onOver!(at(400))); p.unmount(); expect(aside()).toBe(false);
});
