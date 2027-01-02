import { act, cleanup, createEvent, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addDays } from "../../lib/cal/days";
import { block, box, ev, MON, open, show, sizes, spot, task, WEEK, whole } from "./grid/bench.testkit";
import { nextStop } from "./grid/useBlockKeys";
import { openAt, TimeGrid } from "./TimeGrid";

let rects: ReturnType<typeof sizes>;
beforeEach(() => { rects = sizes(); });
afterEach(() => { cleanup(); rects.mockRestore(); vi.useRealTimers(); document.documentElement.removeAttribute("data-kcal-drag"); });
const grid = () => document.querySelector<HTMLElement>(".kcg")!, canvas = () => document.querySelector<HTMLElement>(".kcg-canvas")!, air = () => [...document.querySelectorAll<HTMLElement>(".kcg-float .kcb")], said = () => screen.getByRole("status").textContent;
type At = { clientX: number; clientY: number };
const down = (el: Element, at: At, o: object = {}) => fireEvent.pointerDown(el, { button: 0, pointerId: 1, ...at, ...o }), move = (at: At, o: object = {}) => fireEvent.pointerMove(window, { pointerId: 1, buttons: 1, ...at, ...o }), up = (at: At, o: object = {}) => fireEvent.pointerUp(window, { pointerId: 1, ...at, ...o });
const carry = (el: Element, a: At, z: At, o: object = {}) => { down(el, a, o); move({ clientX: a.clientX + 6, clientY: a.clientY + 6 }, o); move(z, o); up(z, o); };
const off = (a: At, dx: number, dy: number): At => ({ clientX: a.clientX + dx, clientY: a.clientY + dy });

describe("what it draws", () => {
  it("puts a block in its day at its time, by the height of an hour", () => {
    show(TimeGrid, { blocks: [ev("Board review", WEEK[1], 600, 90)] });
    const el = block("Board review"); expect(el.closest("[role=group]")!.getAttribute("aria-label")).toBe("Tuesday 5 January");
    expect(el.style.top).toBe("calc(var(--hour) * 10)"); expect(el.style.height).toContain("* 1.5"); expect(open("Board review").getAttribute("aria-label")).toBe("Board review, event, 10:00 to 11:30, Tuesday 5 January");
  });
  it("cuts a night in two, and reads it out once", () => {
    show(TimeGrid, { blocks: [ev("Server move", WEEK[3], 1380, 120)] });
    expect([block("Server move", 0).dataset.cutBottom, block("Server move", 1).dataset.cutTop, block("Server move", 1).style.top]).toEqual(["true", "true", "calc(var(--hour) * 0)"]);
    expect(screen.getAllByRole("button", { name: /Server move/ })).toHaveLength(1);
  });
  it("something that ends at midnight stays on its own day", () => { show(TimeGrid, { blocks: [ev("Late", WEEK[3], 1380, 60)] }); expect(document.querySelectorAll('[data-block="Late"]')).toHaveLength(1); });
  for (const [zone, day, name] of [["Europe/London", "2027-03-28", "London"], ["America/New_York", "2027-03-14", "New York"]] as const) it(`on the day the clocks change in ${name} nine o'clock is still drawn at nine`, () => {
    show(TimeGrid, { zone, today: day, days: [addDays(day, -1), day, addDays(day, 1)], blocks: [ev("Before", addDays(day, -1), 540, 60, {}, zone), ev("On it", day, 540, 60, {}, zone), ev("After", addDays(day, 1), 540, 60, {}, zone)] });
    for (const id of ["Before", "On it", "After"]) expect(block(id).style.top, id).toBe("calc(var(--hour) * 9)");
  });
  it("whole days are bars in the row, two lines and then how many more, and it opens", () => {
    const p = show(TimeGrid, { blocks: ["a", "b", "c", "d"].map((id) => whole(id, WEEK[1])) });
    expect(document.querySelectorAll(".kcb-bar")).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "2 more on Tuesday 5 January" })); expect(p.onPrefs).toHaveBeenCalledWith({ allDayOpen: true }); expect(document.querySelectorAll(".kcb-bar")).toHaveLength(4);
    expect(p.onDraw).not.toHaveBeenCalled();
  });
  it("says where its bars go on", () => { show(TimeGrid, { blocks: [whole("Fair", addDays(MON, -2), WEEK[1]), whole("Trip", WEEK[5], addDays(MON, 9))] }); expect([block("Fair").dataset.cutLeft, block("Fair").dataset.cutRight, block("Trip").dataset.cutRight]).toEqual(["true", undefined, "true"]); });
  it("marks how you stand with an event, what's over, and a task that's done", () => {
    show(TimeGrid, { blocks: [ev("Asked", WEEK[3], 600, 60, { event: { mine: "asked" } }), ev("No", WEEK[3], 700, 60, { event: { mine: "no" } }), ev("Over", WEEK[1], 600, 60), task("Ticked", WEEK[1], 900, "done")] });
    expect([block("Asked").dataset.look, block("No").dataset.look, block("Over").dataset.past, block("Asked").dataset.past, block("Ticked").dataset.done]).toEqual(["asked", "no", "true", undefined, "true"]);
  });
  it("a teammate's busy time is never in the way: it can't be pressed, and is read out", () => { show(TimeGrid, { blocks: [ev("x", WEEK[3], 600, 60, { kind: "busy", who: "Ada Lane" })] }); expect(document.querySelector(".kcg-busy")!.textContent).toBe("ALAda Lane is busy, 10:00 to 11:00"); expect(block("x")).toBeUndefined(); });
});

describe("where it opens", () => {
  it("an hour before now; else before the first thing; else at eight", () => {
    const now = ev("", WEEK[2], 682, 0).start;
    expect(openAt(WEEK, WEEK[2], now, "Europe/London", [])).toBeCloseTo(10.37, 1); expect(openAt(WEEK, WEEK[2], ev("", WEEK[2], 20, 0).start, "Europe/London", [])).toBe(0);
    const next = WEEK.map((d) => addDays(d, 7)); expect(openAt(next, WEEK[2], now, "Europe/London", [ev("a", next[3], 420, 60), whole("w", next[0])])).toBe(6.5); expect(openAt(next, WEEK[2], now, "Europe/London", [])).toBe(8);
  });
  it("and doesn't move by itself when the days change or something is made", () => {
    const p = show(TimeGrid, { blocks: [ev("Talk", WEEK[3], 600, 60)] }), s = document.querySelector<HTMLElement>(".kcg-scroll")!; expect(s.scrollTop).toBe(9 * 48);
    s.scrollTop = 123; carry(block("Talk"), spot(3, 610), spot(4, 700)); expect(p.onMove).toHaveBeenCalled(); expect(s.scrollTop).toBe(123);
  });
});

describe("drawing something new", () => {
  it("a press takes the half hour it's in, as long as you like them", () => { const p = show(TimeGrid); down(canvas(), spot(5, 790)); up(spot(5, 790)); fireEvent.click(canvas(), spot(5, 790)); expect(p.onDraw).toHaveBeenCalledWith({ day: WEEK[5], minute: 780, length: p.onDraw.mock.calls[0][0].length }, expect.anything()); });
  it("with something chosen a press lets it go and makes nothing", () => { const p = show(TimeGrid, { blocks: [ev("A", WEEK[3], 600, 60)], selected: new Set(["A"]) }); down(canvas(), spot(5, 790)); up(spot(5, 790)); fireEvent.click(canvas(), spot(5, 790)); expect(p.onSelect).toHaveBeenCalledWith(null, undefined); expect(p.onDraw).not.toHaveBeenCalled(); });
  it("drawn up or down, in quarters, and what's drawn is shown with its time", () => {
    const p = show(TimeGrid); down(canvas(), spot(5, 782)); move(spot(5, 800)); move(spot(5, 892)); expect(air()[0].textContent).toContain("13:00–15:00"); expect(document.documentElement.dataset.kcalDrag).toBe("draw"); up(spot(5, 892));
    expect(p.onDraw).toHaveBeenCalledWith({ day: WEEK[5], minute: 780, length: 120 }, expect.anything(), true); expect(air()).toHaveLength(0); expect(document.documentElement.dataset.kcalDrag).toBeUndefined();
    carry(canvas(), spot(5, 892), spot(5, 782)); expect(p.onDraw.mock.calls[1][0]).toMatchObject({ day: WEEK[5], minute: 780, length: 120 });
  });
  it("across the row above it's whole days", () => { const p = show(TimeGrid); carry(document.querySelector(".kcg-bars")!, spot(2, null), spot(4, null)); expect(p.onDraw.mock.calls[0][0]).toMatchObject({ day: WEEK[2], minute: null, days: 3 }); });
  it("not where nothing may be made, and not with the other button", () => { const p = show(TimeGrid, { readOnly: true }); carry(canvas(), spot(5, 782), spot(5, 892)); fireEvent.click(canvas(), spot(5, 790)); cleanup(); const q = show(TimeGrid); carry(canvas(), spot(5, 782), spot(5, 892), { button: 2 }); expect(p.onDraw).not.toHaveBeenCalled(); expect(q.onDraw).not.toHaveBeenCalled(); });
});

describe("carrying", () => {
  const one = () => show(TimeGrid, { blocks: [ev("Talk", WEEK[3], 600, 60), task("Shop signs", WEEK[3], 720), whole("Trip", WEEK[1], WEEK[2])] });
  it("to another day and time, from where it was taken hold of; the old place is faint meanwhile", () => {
    const p = one(), a = spot(3, 640); down(block("Talk"), a); move(off(a, 9, 0)); move(spot(5, 700)); expect(block("Talk").dataset.lifted).toBe("true"); expect(air()[0].textContent).toContain("11:00–12:00"); up(spot(5, 700));
    expect(p.onMove).toHaveBeenCalledWith(["Talk"], { days: 2, minutes: 60 }); expect(block("Talk").closest("[role=group]")!.getAttribute("aria-label")).toBe("Saturday 9 January"); expect(said()).toContain("Talk: 11:00 to 12:00, Saturday 9 January"); expect(p.onSelect).toHaveBeenCalledWith("Talk", undefined);
  });
  it("a few pixels aren't a move: that's a press", () => { const p = one(), a = spot(3, 620); down(block("Talk"), a); move(off(a, 2, 1)); up(off(a, 2, 1)); fireEvent.click(open("Talk")); expect(p.onMove).not.toHaveBeenCalled(); expect(p.onSelect).toHaveBeenCalledWith("Talk", false); });
  it("Esc puts it back, and a pointer that's taken away does too", () => {
    const p = one(), a = spot(3, 620);
    for (const stop of [() => fireEvent.keyDown(window, { key: "Escape" }), () => fireEvent.pointerCancel(window, { pointerId: 1 })]) { down(block("Talk"), a); move(off(a, 9, 0)); move(spot(5, 700)); stop(); up(spot(5, 700)); expect(air()).toHaveLength(0); expect(block("Talk").dataset.lifted).toBeUndefined(); }
    expect(p.onMove).not.toHaveBeenCalled();
  });
  it("into the row it's a whole day, and out of it a time again", () => {
    const p = one(); carry(block("Talk"), spot(3, 620), spot(4, null)); expect(p.onMove).toHaveBeenLastCalledWith(["Talk"], { days: 1, minutes: 0, minute: null }); expect(block("Talk").classList.contains("kcb-bar")).toBe(true);
    carry(block("Talk"), spot(4, null), spot(2, 900)); expect(p.onMove.mock.lastCall![1]).toMatchObject({ days: -2, minute: 900 });
  });
  it("a bar along its row, from the day it's held by", () => { const p = one(); carry(block("Trip"), spot(2, null), spot(4, null)); expect(p.onMove).toHaveBeenCalledWith(["Trip"], { days: 2, minutes: 0 }); });
  it("everything that's chosen goes along", () => { const p = show(TimeGrid, { blocks: [ev("A", WEEK[3], 600, 60), ev("B", WEEK[4], 600, 60), ev("C", WEEK[4], 700, 60), ev("Fixed", WEEK[4], 800, 60, { movable: false })], selected: new Set(["A", "B", "Fixed"]) }); carry(block("A"), spot(3, 620), spot(4, 620)); expect(p.onMove).toHaveBeenCalledWith(["A", "B"], { days: 1, minutes: 0 }); });
  it("with Alt an event is copied; a task only moves", () => { const p = one(); carry(block("Talk"), spot(3, 620), spot(5, 620), { altKey: true }); expect(p.onMove).toHaveBeenLastCalledWith(["Talk"], { days: 2, minutes: 0, copy: true }); carry(block("Shop signs"), spot(3, 725), spot(5, 725), { altKey: true }); expect(p.onMove.mock.lastCall![1].copy).toBeUndefined(); });
  it("what may not be moved stays", () => { const p = show(TimeGrid, { blocks: [ev("Fixed", WEEK[3], 600, 60, { movable: false })] }); carry(block("Fixed"), spot(3, 620), spot(5, 620)); expect(p.onMove).not.toHaveBeenCalled(); expect(p.onDraw).not.toHaveBeenCalled(); });
  it("an end is pulled, and never past the other", () => {
    const p = one(), end = () => block("Talk").querySelector('[data-pull="end"]')!; carry(end(), spot(3, 660), spot(3, 722)); expect(p.onResize).toHaveBeenLastCalledWith("Talk", { day: WEEK[3], minute: 600, length: 120 });
    carry(end(), spot(3, 720), spot(3, 300)); expect(p.onResize.mock.lastCall![1]).toMatchObject({ minute: 600, length: 15 }); expect(p.onMove).not.toHaveBeenCalled();
  });
  it("nine o'clock carried over the change of the clocks is still nine", () => { const d = ["2027-03-27", "2027-03-28", "2027-03-29"]; box.days = 3; show(TimeGrid, { today: d[0], days: d, blocks: [ev("Talk", d[0], 540, 60)] }); carry(block("Talk"), spot(0, 560), spot(2, 560)); expect(block("Talk").style.top).toBe("calc(var(--hour) * 9)"); });
});

describe("a finger", () => {
  const T = { pointerType: "touch" };
  beforeEach(() => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }); });
  const hold = () => act(() => { vi.advanceTimersByTime(360); });
  it("holds to pick something up; moved before that the page scrolls", () => {
    const p = show(TimeGrid, { blocks: [ev("Talk", WEEK[3], 600, 60)] }), a = spot(3, 620);
    down(block("Talk"), a, T); move(off(a, 0, 40), T); hold(); move(spot(5, 620), T); up(spot(5, 620), T); expect(p.onMove).not.toHaveBeenCalled();
    down(block("Talk"), a, T); hold(); expect(block("Talk").dataset.lifted).toBe("true"); move(spot(5, 620), T); up(spot(5, 620), T); expect(p.onMove).toHaveBeenCalledWith(["Talk"], { days: 2, minutes: 0 });
  });
  it("holds on nothing to begin something; a tap on nothing makes nothing", () => {
    const p = show(TimeGrid), a = spot(4, 605); down(canvas(), a, T); up(a, T); fireEvent.click(canvas(), a); expect(p.onDraw).not.toHaveBeenCalled();
    down(canvas(), a, T); hold(); move(spot(4, 690), T); up(spot(4, 690), T); expect(p.onDraw.mock.calls[0][0]).toMatchObject({ day: WEEK[4], minute: 600, length: 90 });
  });
  it("a swipe across goes to other days", () => { const p = show(TimeGrid, { narrow: true }), a = spot(5, 600); down(canvas(), a, T); for (const dx of [-20, -120, -260]) move(off(a, dx, 2), T); act(() => { vi.advanceTimersByTime(200); }); up(off(a, -260, 2), T); act(() => { vi.advanceTimersByTime(600); }); return vi.waitFor(() => expect(p.onTravel.mock.calls.length ? p.onTravel.mock.calls[0][0] : 0).toBeGreaterThan(0)); });
  /** a swipe as the phone tells of it, each move with the time it was made; the page hears of them all at once */
  const swiped = async (...path: [dx: number, ms: number][]) => {
    const p = show(TimeGrid, { narrow: true }), a = spot(5, 600), tell = (kind: "pointerDown" | "pointerMove" | "pointerUp", el: Element | Window, [dx, ms]: [number, number]) => {
      const e = createEvent[kind](el as Element, { button: 0, pointerId: 1, ...off(a, dx, 1), ...T }); Object.defineProperty(e, "timeStamp", { value: 5000 + ms }); fireEvent(el as Element, e);
    };
    tell("pointerDown", canvas(), [0, 0]); for (const m of path.slice(0, -1)) tell("pointerMove", window, m); tell("pointerUp", window, path[path.length - 1]);
    await vi.waitFor(() => expect(p.onTravel).toHaveBeenCalled()); cleanup(); return p.onTravel.mock.calls.map(([n]) => n);
  };
  it("drawn slowly, or at rest before it's let go, goes as far as it was drawn, however late the page hears of it", async () => {
    expect(await swiped([-50, 200], [-110, 500], [-110, 900])).toEqual([1]); expect(await swiped([-20, 100], [-120, 700], [-200, 1400], [-205, 1800])).toEqual([2]); expect(await swiped([60, 300], [205, 1300], [205, 1700])).toEqual([-2]);
    expect(await swiped([-40, 300], [-95, 800], [-100, 900], [-108, 904])).toEqual([1]);   // (two moves told of in one breath aren't a throw)
  });
  it("goes on from where the finger left, also when the moves before that were never heard of", async () => { expect(await swiped([-30, 50], [-210, 2400])).toEqual([2]); });
  it("thrown, it goes further than it was drawn", async () => { expect((await swiped([-40, 20], [-90, 50], [-120, 70]))[0]).toBeGreaterThan(2); });
});

describe("the wheel", () => {
  it("with Ctrl the hours grow round the pointer, and it's kept once it rests", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }); const p = show(TimeGrid), s = document.querySelector<HTMLElement>(".kcg-scroll")!; s.scrollTop = 0;
    fireEvent.wheel(canvas(), { deltaY: -25, ctrlKey: true, clientY: 100 + 10 * 48 }); const px = parseFloat(grid().style.getPropertyValue("--hour")); expect(px).toBeGreaterThan(55); expect(s.scrollTop).toBeCloseTo(10 * (px - 48), 0);
    expect(p.onPrefs).not.toHaveBeenCalled(); act(() => { vi.advanceTimersByTime(200); }); expect(p.onPrefs).toHaveBeenCalledWith({ hourPx: Math.round(px) });
  });
  it("up and down is left to the browser", () => { show(TimeGrid); expect(fireEvent.wheel(canvas(), { deltaY: 40 })).toBe(true); expect(fireEvent.wheel(canvas(), { deltaX: 40 })).toBe(false); });
});

describe("the keyboard", () => {
  const some = () => show(TimeGrid, { blocks: [ev("Early", WEEK[2], 540, 30), ev("Late", WEEK[2], 900, 60), task("Signs", WEEK[3], 910), whole("Trip", WEEK[4])] });
  const key = (k: string, o: object = {}) => fireEvent.keyDown(document.activeElement!, { key: k, ...o });
  it("one stop for Tab, then the arrows by time and by day", () => {
    some(); expect(document.querySelectorAll('.kcb-open[tabindex="0"]')).toHaveLength(1); expect(open("Late").tabIndex).toBe(0);   // (the next from now)
    act(() => open("Late").focus()); key("ArrowUp"); expect(document.activeElement).toBe(open("Early")); key("ArrowDown"); key("ArrowRight"); expect(document.activeElement).toBe(open("Signs")); key("ArrowRight"); expect(document.activeElement).toBe(open("Trip")); key("Home"); expect(document.activeElement).toBe(open("Early"));
  });
  it("nextStop stays put at the ends", () => { const s = [{ id: "a", col: 0, minute: 10 }, { id: "b", col: 2, minute: 500 }, { id: "c", col: 2, minute: 20 }]; expect([nextStop(s, "a", "ArrowLeft"), nextStop(s, "a", "ArrowRight")?.id, nextStop(s, "c", "ArrowDown"), nextStop(s, "gone", "ArrowDown")?.id]).toEqual([null, "c", null, "a"]); });
  it("Space ticks a task, and the menu key opens the menu", () => { const p = some(); act(() => open("Signs").focus()); key(" "); expect(p.onToggleTask).toHaveBeenCalledWith("Signs"); key("F10", { shiftKey: true }); expect(p.onMenu).toHaveBeenCalledWith("Signs", expect.anything()); });
  it("Shift and the arrows carry it: shown and said at once, told once when Shift comes up", () => {
    const p = some(); act(() => open("Late").focus()); key("ArrowDown", { shiftKey: true }); key("ArrowDown", { shiftKey: true }); key("ArrowRight", { shiftKey: true }); expect(air()[0].textContent).toContain("15:30"); expect(said()).toBe("15:30 to 16:30, Thursday 7 January"); expect(p.onMove).not.toHaveBeenCalled();
    fireEvent.keyUp(document.activeElement!, { key: "Shift" }); expect(p.onMove.mock.calls).toEqual([[["Late"], { days: 1, minutes: 30 }]]); expect(document.activeElement).toBe(open("Late"));
  });
  it("Esc puts it back", () => { const p = some(); act(() => open("Late").focus()); key("ArrowDown", { shiftKey: true }); key("Escape"); fireEvent.keyUp(window, { key: "Shift" }); expect(p.onMove).not.toHaveBeenCalled(); expect(air()).toHaveLength(0); });
  it("Alt makes it longer, never shorter than a quarter", () => { const p = some(); act(() => open("Early").focus()); for (let i = 0; i < 5; i++) key("ArrowUp", { altKey: true }); fireEvent.keyUp(document.activeElement!, { key: "Alt" }); expect(p.onResize).toHaveBeenCalledWith("Early", { day: WEEK[2], minute: 540, length: 15 }); });
  it("carried out of the days shown, they come along", () => { const p = show(TimeGrid, { blocks: [ev("Sunday", WEEK[6], 600, 60)] }); act(() => open("Sunday").focus()); key("ArrowRight", { shiftKey: true }); expect(p.onMove).toHaveBeenCalledWith(["Sunday"], { days: 1, minutes: 0 }); expect(p.onTravel).toHaveBeenCalledWith(1); expect(document.activeElement).toBe(open("Sunday")); });
});
