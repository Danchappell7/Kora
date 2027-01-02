import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { addDays } from "../../lib/cal/days";
import { ev, LON, show, task, WEEK, whole } from "./grid/bench.testkit";
import { byDay, rowTime } from "./grid/DayRows";
import { ListDays } from "./ListDays";

afterEach(cleanup);
const DAYS = Array.from({ length: 30 }, (_, i) => addDays(WEEK[2], i));
const dates = () => screen.getAllByRole("button", { name: /open this day$/ }).map((x) => x.textContent);

describe("the list", () => {
  it("has the days with something on them, and today always", () => { show(ListDays, { days: DAYS, blocks: [ev("Talk", WEEK[4], 600, 60)] }); expect(dates()).toEqual(["6Today", "8Friday"]); expect(screen.getByText("Nothing planned.")).toBeTruthy(); });
  it("whole days first, then by time, and something over several days on each of them", () => {
    const on = byDay([ev("late", WEEK[3], 900, 30), ev("early", WEEK[3], 500, 30), task("signs", WEEK[3], 600), whole("trip", WEEK[2], WEEK[3]), ev("busy", WEEK[3], 1, 9, { kind: "busy", who: "Ada" })], DAYS, LON);
    expect([on.get(WEEK[2])!.map((b) => b.id), on.get(WEEK[3])!.map((b) => b.id)]).toEqual([["trip"], ["trip", "early", "signs", "late"]]);
  });
  it("says a night's times where it begins, and when it ends on the day after", () => { const n = ev("n", WEEK[3], 1380, 120); expect([rowTime(n, WEEK[3], LON, false), rowTime(n, WEEK[4], LON, false)]).toEqual([["23:00", "01:00"], ["Until 01:00", ""]]); });
  it("opens, ticks off and has the arrows", () => {
    const p = show(ListDays, { days: DAYS, blocks: [ev("Talk", WEEK[2], 900, 60), task("Signs", WEEK[3], 600)] }); act(() => screen.getByRole("button", { name: /^Talk/ }).focus());
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" }); expect(document.activeElement).toBe(screen.getByRole("button", { name: /^Signs/ })); fireEvent.keyDown(document.activeElement!, { key: " " }); expect(p.onToggleTask).toHaveBeenCalledWith("Signs");
    fireEvent.keyDown(document.activeElement!, { key: "F10", shiftKey: true }); expect(p.onMenu).toHaveBeenCalledWith("Signs", expect.anything()); fireEvent.click(document.activeElement!); expect(p.onSelect).toHaveBeenCalledWith("Signs", false);
  });
  it("the week before with nothing in it says so, each time it's pressed", () => {
    const p = show(ListDays, { days: DAYS, blocks: [ev("Talk", WEEK[2], 900, 60), ev("Old", addDays(WEEK[2], -21), 600, 60)], travel: (d, n) => [...Array.from({ length: -n }, (_, i) => addDays(d[0], i + n)), ...d] }), back = () => fireEvent.click(screen.getByRole("button", { name: "The week before" })), note = () => screen.queryByText(/^Nothing between/)?.textContent;
    expect(note()).toBeUndefined(); back(); expect(note()).toBe("Nothing between Wed 30 Dec and Tue 5 Jan."); back(); expect(note()).toBe("Nothing between Wed 23 Dec and Tue 5 Jan."); back(); expect(note()).toBeUndefined(); expect(screen.getByRole("button", { name: /^Old/ })).toBeTruthy(); expect(p.onTravel).toHaveBeenCalledTimes(3);
  });
  it("has a way on at both ends", () => { const onMore = vi.fn(), p = show(ListDays, { days: DAYS, onMore }); fireEvent.click(screen.getByRole("button", { name: "More days" })); expect(onMore).toHaveBeenCalledTimes(1); fireEvent.click(screen.getByRole("button", { name: "The week before" })); expect(p.onTravel).toHaveBeenCalledWith(-7); });
});
