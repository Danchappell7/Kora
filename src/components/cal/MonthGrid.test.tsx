import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { addDays, addMonths, monthGrid } from "../../lib/cal/days";
import { block, ev, open, show, sizes, task, WEEK, whole } from "./grid/bench.testkit";
import { MonthGrid } from "./MonthGrid";

const JAN = monthGrid("2027-01-06", 1);
let rects: ReturnType<typeof sizes>;
beforeEach(() => { rects = sizes(); });
afterEach(() => { cleanup(); rects.mockRestore(); });
const month = (o: Parameters<typeof show>[1] = {}) => show(MonthGrid, { days: JAN, prefs: { view: "month" }, travel: (d, n) => monthGrid(addMonths(d[10].slice(0, 7) + "-01", n < 0 ? -1 : 1), 1), ...o });
/** week and column, on a screen where a week is 120 high and a day 100 wide */
const at = (week: number, col: number) => ({ clientX: 56 + (col + 0.5) * 100, clientY: 100 + week * 120 + 100 });
const carry = (el: Element, a: object, z: object, o: object = {}) => { fireEvent.pointerDown(el, { button: 0, pointerId: 1, ...a, ...o }); fireEvent.pointerMove(window, { pointerId: 1, buttons: 1, ...z, ...o }); fireEvent.pointerUp(window, { pointerId: 1, ...z, ...o }); };
const weeks = () => document.querySelector(".kmg-weeks")!;

describe("a month", () => {
  it("has whole weeks, and the days of other months are faint", () => { month(); expect(document.querySelectorAll(".kmg-row")).toHaveLength(JAN.length / 7); expect(document.querySelector<HTMLElement>('[data-day="2026-12-31"]')!.dataset.out).toBe("true"); expect(screen.getByRole("button", { name: "Wednesday 6 January, today: open this day" })).toBeTruthy(); });
  it("leaves the weekends out when you do", () => { month({ prefs: { view: "month", weekends: false } }); expect(document.querySelectorAll(".kmg-row:first-child .kmg-cell")).toHaveLength(5); });
  it("says how many more there are, and shows them in a small window", () => {
    const p = month({ blocks: Array.from({ length: 7 }, (_, i) => ev(`Talk ${i}`, WEEK[2], 540 + i * 60, 30)) });
    fireEvent.click(screen.getByRole("button", { name: /^\d more on Wednesday 6 January$/ })); const w = within(screen.getByRole("dialog", { name: "Wednesday 6 January" })); expect(w.getAllByRole("button", { name: /Talk/ })).toHaveLength(7); expect(p.onDraw).not.toHaveBeenCalled();
    fireEvent.click(w.getByRole("button", { name: /Talk 6/ })); expect(p.onSelect).toHaveBeenCalledWith("Talk 6", false); expect(p.onSelect).toHaveBeenCalledTimes(1);
  });
  it("carries something to another day at the same time, over the weeks", () => { const p = month({ blocks: [ev("Talk", WEEK[2], 600, 60)] }); carry(block("Talk"), at(1, 2), at(3, 4)); expect(p.onMove).toHaveBeenCalledWith(["Talk"], { days: 16, minutes: 0 }); });
  it("a day pressed, or several drawn over, is the beginning of something", () => {
    const p = month(); fireEvent.pointerDown(weeks(), { button: 0, pointerId: 1, ...at(2, 1) }); fireEvent.pointerUp(window, { pointerId: 1 }); fireEvent.click(weeks(), at(2, 1)); expect(p.onDraw.mock.calls[0][0]).toMatchObject({ day: "2027-01-12", minute: null });
    carry(weeks(), at(2, 5), at(3, 0)); expect(p.onDraw.mock.calls[1][0]).toMatchObject({ day: "2027-01-16", minute: null, days: 3 });
  });
  it("a push of the wheel is one month, however long it goes on", () => { const p = month(); for (let i = 0; i < 20; i++) fireEvent.wheel(weeks(), { deltaY: 30 }); expect(p.onTravel.mock.calls).toEqual([[30]]); });
  it("the keys: arrows between things, Shift with up and down a week", () => {
    const p = month({ blocks: [ev("A", WEEK[2], 600, 60), ev("B", WEEK[4], 600, 60)] }); act(() => open("A").focus()); fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" }); expect(document.activeElement).toBe(open("B"));
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown", shiftKey: true }); fireEvent.keyUp(document.activeElement!, { key: "Shift" }); expect(p.onMove).toHaveBeenCalledWith(["B"], { days: 7, minutes: 0 }); expect(document.activeElement).toBe(open("B"));
  });
});
describe("a month on a phone", () => {
  it("has dots, and the day you press written out under it", () => {
    const p = month({ narrow: true, blocks: [ev("Talk", WEEK[3], 600, 60), task("Signs", WEEK[3], 700), whole("Trip", WEEK[2], WEEK[3])] });
    expect(screen.getByRole("heading").textContent).toBe("Today, Wednesday 6 January"); const thu = screen.getByRole("button", { name: "Thursday 7 January: 3 things" }); expect(thu.querySelectorAll("i")).toHaveLength(3);
    fireEvent.click(thu); expect(screen.getByRole("heading").textContent).toBe("Thursday 7 January"); fireEvent.click(screen.getByRole("button", { name: /^Talk/ })); expect(p.onSelect).toHaveBeenCalledWith("Talk", false);
    fireEvent.click(screen.getByRole("button", { name: "Add something on Thursday 7 January" })); expect(p.onDraw.mock.calls[0][0]).toMatchObject({ day: WEEK[3] });
  });
  it("a day without anything says so", () => { month({ narrow: true }); expect(screen.getByText("Nothing on this day.")).toBeTruthy(); fireEvent.click(screen.getByRole("button", { name: `Sunday 10 January: nothing on` })); expect(addDays(WEEK[5], 1)).toBe(WEEK[6]); });
});
