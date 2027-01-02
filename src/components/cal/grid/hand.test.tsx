// What's in the hand: the hours run only when it's brought to an edge, a slip is a slip, it lands nowhere but on the days, and it stays what it is while the answer comes.
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { monthGrid } from "../../../lib/cal/days";
import type { Block } from "../../../lib/cal/types";
import { MonthGrid } from "../MonthGrid";
import { TimeGrid } from "../TimeGrid";
import { block, box, ev, open, show, sizes, spot, WEEK, whole } from "./bench.testkit";

let rects: ReturnType<typeof sizes>, under: ((x: number, y: number) => Element | null) | null = null;
const doc = document as unknown as { elementFromPoint?: unknown };
beforeEach(() => { rects = sizes(); });
afterEach(() => { cleanup(); rects.mockRestore(); vi.useRealTimers(); document.documentElement.removeAttribute("data-kcal-drag"); under = null; delete doc.elementFromPoint; document.querySelectorAll(".aside").forEach((e) => e.remove()); });
const canvas = () => document.querySelector<HTMLElement>(".kcg-canvas")!, scroller = () => document.querySelector<HTMLElement>(".kcg-scroll")!, air = () => [...document.querySelectorAll<HTMLElement>(".kcg-float .kcb")], words = () => air().map((e) => e.querySelector(".kcb-open")!.getAttribute("aria-label")), said = () => screen.getByRole("status").textContent;
type At = { clientX: number; clientY: number };
const T = { pointerType: "touch" }, off = (a: At, dx: number, dy: number): At => ({ clientX: a.clientX + dx, clientY: a.clientY + dy });
const down = (el: Element, at: At, o: object = {}) => fireEvent.pointerDown(el, { button: 0, pointerId: 1, ...at, ...o }), move = (at: At, o: object = {}) => fireEvent.pointerMove(window, { pointerId: 1, buttons: 1, ...at, ...o }), up = (at: At, o: object = {}) => fireEvent.pointerUp(window, { pointerId: 1, ...at, ...o });
const clock = () => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance", "requestAnimationFrame", "cancelAnimationFrame"] }), pass = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const key = (k: string, o: object = {}) => fireEvent.keyDown(document.activeElement!, { key: k, ...o });
/** the hours are from 100 to 800 here */
const at = (x: number, y: number): At => ({ clientX: x, clientY: y });
/** brought from one place to another in so many steps, a frame or two for each */
const bring = (a: At, z: At, o: object = {}) => { for (let i = 1; i <= 10; i++) { move(at(a.clientX + ((z.clientX - a.clientX) * i) / 10, a.clientY + ((z.clientY - a.clientY) * i) / 10), o); pass(40); } };

describe("the hours at the top and the bottom", () => {
  const hold = (y: number, o: object = {}) => { clock(); const p = show(TimeGrid, { blocks: [ev("Talk", WEEK[3], 600, 60)] }); scroller().scrollTop = 300; down(block("Talk"), at(406, y), o); pass(360); return p; };
  for (const [name, o] of [["a mouse", {}], ["a finger", T]] as const) {
    it(`${name}: what's picked up beside an edge and goes sideways, or away from it, leaves them where they are`, () => {
      for (const y of [114, 786]) { hold(y, o); bring(at(406, y), at(506, y), o); expect(scroller().scrollTop).toBe(300); bring(at(506, y), at(506, y === 114 ? 134 : 766), o); pass(400); expect(scroller().scrollTop).toBe(300); up(at(506, y), o); cleanup(); vi.useRealTimers(); }
    });
    it(`${name}: brought there they run, and go on while it's held still`, () => {
      hold(400, o); bring(at(406, 400), at(406, 120), o); const was = scroller().scrollTop; expect(was).toBeLessThan(300); pass(200); expect(scroller().scrollTop).toBeLessThan(was); up(at(406, 120), o); cleanup(); vi.useRealTimers();
      hold(400, o); bring(at(406, 400), at(406, 780), o); const then = scroller().scrollTop; expect(then).toBeGreaterThan(300); pass(200); expect(scroller().scrollTop).toBeGreaterThan(then); up(at(406, 780), o);
    });
  }
  it("brought away they stand still, until it's brought there again", () => {
    hold(400); bring(at(406, 400), at(406, 780)); bring(at(406, 780), at(406, 740)); pass(50); const was = scroller().scrollTop; bring(at(406, 740), at(406, 760)); pass(200); expect(scroller().scrollTop).toBe(was); bring(at(406, 760), at(406, 775)); pass(100); expect(scroller().scrollTop).toBeGreaterThan(was);
  });
  it("drawn past an edge they run at once; out of the row for whole days and down they don't", () => {
    clock(); show(TimeGrid); scroller().scrollTop = 300; down(canvas(), at(406, 790)); bring(at(406, 790), at(406, 806)); pass(100); expect(scroller().scrollTop).toBeGreaterThan(300); up(at(406, 806)); cleanup(); vi.useRealTimers();
    hold(400); bring(at(406, 400), at(406, 80)); const was = (scroller().scrollTop = 300); bring(at(406, 80), at(406, 130)); pass(200); expect(scroller().scrollTop).toBe(was);
  });
  it("in the month the same: beside the bottom and sideways it stays in its month", () => {
    clock(); const p = show(MonthGrid, { days: monthGrid("2027-01-06", 1), blocks: [ev("Talk", "2027-01-26", 600, 60)], prefs: { view: "month" } }); down(block("Talk"), at(206, 690)); const s = document.querySelector<HTMLElement>(".kmg-weeks")!; bring(at(206, 690), at(506, 692)); pass(1500); expect(s.scrollTop).toBe(0); expect(p.onTravel).not.toHaveBeenCalled();
    bring(at(506, 692), at(506, 640)); bring(at(506, 640), at(506, 694)); pass(100); expect(s.scrollTop).toBeGreaterThan(0);
  });
});

describe("a slip over the line between two days", () => {
  const edge = at(56 + 300 - 2, 500);
  it("isn't drawn over both: a press is a press, and drawn straight down it stays on its day", () => {
    const p = show(TimeGrid, { prefs: { length: 30 } }); down(canvas(), edge); move(off(edge, 5, 1)); up(off(edge, 5, 1)); expect(p.onDraw.mock.calls[0][0]).toEqual({ day: WEEK[2], minute: 480, length: 30 });
    down(canvas(), edge); move(off(edge, 5, 96)); up(off(edge, 5, 96)); expect(p.onDraw.mock.calls[1][0]).toEqual({ day: WEEK[2], minute: 495, length: 135 });
    down(canvas(), edge); move(off(edge, 30, 0)); up(off(edge, 30, 0)); expect(p.onDraw.mock.calls[2][0]).toMatchObject({ day: WEEK[2], minute: 495 }); expect(p.onDraw.mock.calls[2][0].length).toBeGreaterThan(1400);
  });
  it("nor in the month, up, down or sideways", () => {
    const p = show(MonthGrid, { days: monthGrid("2027-01-06", 1), prefs: { view: "month" } }), area = document.querySelector(".kmg-weeks")!, a = at(56 + 300 - 2, 218);
    for (const [dx, dy] of [[5, 0], [0, 5], [-1, 6]]) { down(area, a); move(off(a, dx, dy)); up(off(a, dx, dy)); expect(p.onDraw.mock.lastCall![0]).toMatchObject({ day: "2026-12-30", days: 1 }); }
  });
  it("a task drawn along the days has the one it was begun on, an event has them all", () => {
    for (const [makes, days] of [["task", 1], ["event", 3]] as const) {
      const p = show(TimeGrid, { prefs: { makes } }), area = document.querySelector(".kcg-rowscroll")!, a = spot(3, null), z = spot(5, null); down(area, a); move(z); expect(words()[0], makes).toMatch(days === 1 ? /all day, Thursday 7 January$/ : /Thursday 7 January to Saturday 9 January$/); up(z);
      expect(p.onDraw.mock.calls[0][0], makes).toMatchObject({ day: WEEK[3], minute: null, days }); cleanup();
    }
    const p = show(MonthGrid, { days: monthGrid("2027-01-06", 1), prefs: { view: "month", makes: "task" } }), area = document.querySelector(".kmg-weeks")!, a = at(56 + 250, 218); down(area, a); move(off(a, 200, 0)); up(off(a, 200, 0)); expect(p.onDraw.mock.lastCall![0]).toMatchObject({ days: 1 });
  });
  it("carries and pulls nothing to another day, or into the row above", () => {
    const p = show(TimeGrid, { blocks: [ev("Talk", WEEK[2], 480, 60)] }); down(block("Talk"), edge); move(off(edge, 5, 2)); up(off(edge, 5, 2)); expect(p.onMove).not.toHaveBeenCalled();
    down(block("Talk").querySelector('[data-pull="end"]')!, edge); move(off(edge, 5, 48)); up(off(edge, 5, 48)); expect(p.onResize.mock.calls[0][1].length).toBeLessThan(240);
    box.scroll = 380; const a = at(300, 102); down(block("Talk"), a); move(off(a, 0, -6)); up(off(a, 0, -6)); expect(p.onMove).not.toHaveBeenCalled();
  });
});

describe("let go over something that isn't the days", () => {
  const aside = (html = "") => { const e = document.createElement("div"); e.className = "aside"; e.innerHTML = html; document.body.append(e); return e; };
  /** the days end at 600 here: from there on it's the panel */
  const panel = (html?: string) => { const e = aside(html); under = (x, y) => (x < 0 || y > 900 ? null : x > 600 ? e.querySelector("button") ?? e : scroller()); doc.elementFromPoint = (x: number, y: number) => under!(x, y); return e; };
  it("nothing lands, it's shown where it began, and the days stay", () => {
    clock(); panel(); const p = show(TimeGrid, { blocks: [ev("Talk", WEEK[2], 600, 60)] }), a = spot(2, 620), z = at(745, 600); down(block("Talk"), a); bring(a, z); expect(words()).toEqual(["Talk, event, 10:00 to 11:00, Wednesday 6 January"]); pass(1500); expect(p.onTravel).not.toHaveBeenCalled(); up(z);
    expect(p.onMove).not.toHaveBeenCalled(); expect(p.onSelect).not.toHaveBeenCalled(); expect(said()).toBe("Talk stays where it was."); expect(air()).toHaveLength(0);
    down(block("Talk"), a); bring(a, z); bring(z, spot(3, 620)); up(spot(3, 620)); expect(p.onMove).toHaveBeenCalledWith(["Talk"], { days: 1, minutes: 0 });
  });
  it("nothing is drawn or pulled there either, but straight past the bottom it ends at the edge", () => {
    panel(); const p = show(TimeGrid, { blocks: [ev("Talk", WEEK[2], 600, 60)] }), a = spot(2, 800), z = at(700, 600); down(canvas(), a); move(z); expect(air()).toHaveLength(0); up(z); expect(p.onDraw).not.toHaveBeenCalled();
    const end = block("Talk").querySelector('[data-pull="end"]')!; down(end, spot(2, 660)); move(z); up(z); expect(p.onResize).not.toHaveBeenCalled();
    const bar = aside(); under = (_x, y) => (y > 800 ? bar : scroller()); down(end, spot(2, 660)); move(at(306, 830)); up(at(306, 830)); expect(p.onResize).toHaveBeenCalledTimes(1); const was = p.onMove.mock.calls.length; down(block("Talk"), spot(2, 620)); move(at(306, 830)); up(at(306, 830)); expect(p.onMove).toHaveBeenCalledTimes(was);
  });
  it("outside the window it's the nearest day, as ever", () => { panel(); const p = show(TimeGrid, { blocks: [ev("Talk", WEEK[2], 600, 60)] }), a = spot(2, 620), z = at(-40, a.clientY); down(block("Talk"), a); move(z); up(z); expect(p.onMove).toHaveBeenCalledWith(["Talk"], { days: -2, minutes: 0 }); });
  it("on a day of the small month it goes to that day, at its own time, and the day is lit while it's over it", () => {
    const e = panel('<div class="kcp-minigrid"><button data-day="2027-01-22">22</button></div>'), day = e.querySelector("button")!, p = show(TimeGrid, { blocks: [ev("Talk", WEEK[2], 600, 60)] }), a = spot(2, 620), z = at(700, 150); down(block("Talk"), a); move(z); expect(day.hasAttribute("data-over")).toBe(true); move(a); expect(day.hasAttribute("data-over")).toBe(false);
    move(z); up(z); expect(day.hasAttribute("data-over")).toBe(false); expect(p.onMove).toHaveBeenCalledWith(["Talk"], { days: 16, minutes: 0 }); expect(said()).toBe("Talk: 10:00 to 11:00, Friday 22 January");
    down(canvas(), spot(3, 800)); move(z); up(z); expect(p.onDraw).not.toHaveBeenCalled();
  });
  it("in the month too", () => {
    panel(); const p = show(MonthGrid, { days: monthGrid("2027-01-06", 1), blocks: [ev("Talk", "2027-01-06", 600, 60)], prefs: { view: "month" } }), a = at(306, 260); down(block("Talk"), a); move(at(700, 400)); up(at(700, 400)); expect(p.onMove).not.toHaveBeenCalled();
  });
});

describe("another id while it's in the hand", () => {
  const answered = (l: Block[]) => l.map((b) => (b.id === "new-1" ? ({ ...b, id: "g-7" } as Block) : b)), fresh = () => show(TimeGrid, { blocks: [ev("new-1", WEEK[3], 600, 60, { title: "Talk" }), ev("other", WEEK[3], 600, 60, { title: "Talk" })] });
  it("it's the same thing: it stays in the hand, and lands", () => {
    const p = fresh(), a = spot(3, 620), z = spot(3, 680); down(block("new-1"), a); move(z); p.put(answered); expect(words()).toEqual(["Talk, event, 11:00 to 12:00, Thursday 7 January"]); expect(block("g-7").hasAttribute("data-lifted")).toBe(true); up(z); expect(p.onMove).toHaveBeenCalledWith(["g-7"], { days: 0, minutes: 60 }); expect(said()).toContain("Talk: 11:00 to 12:00");
  });
  it("and under the keys, which stay with it", () => {
    const p = fresh(); act(() => open("new-1").focus()); key("ArrowDown", { shiftKey: true }); p.put(answered); expect(document.activeElement).toBe(open("g-7")); key("ArrowDown", { shiftKey: true }); fireEvent.keyUp(document.activeElement!, { key: "Shift" }); expect(p.onMove.mock.calls).toEqual([[["g-7"], { days: 0, minutes: 30 }]]);
  });
  it("what's really gone isn't taken for another one with the same name that was there before", () => {
    const p = fresh(), a = spot(3, 620), z = spot(3, 680); down(block("new-1"), a); move(z); p.put((l) => l.filter((b) => b.id !== "new-1")); expect(air()).toHaveLength(0); expect(said()).toBe("Talk isn't here any more."); up(z); expect(p.onMove).not.toHaveBeenCalled();
  });
});

describe("the times offered in a booking link", () => {
  const offer = () => ev("offer-0", WEEK[3], 600, 60, { kind: "offer", title: "" });
  it("have no row for whole days: brought there, or up past midnight by the keys, they stay among the hours", () => {
    const p = show(TimeGrid, { blocks: [offer()] }), a = spot(3, 620), z = spot(4, null); down(block("offer-0"), a); move(z); expect(words()[0]).not.toContain("all day"); const shown = words()[0]; up(z); expect(p.onMove.mock.calls[0][1].minute).toBeUndefined(); expect(open("offer-0").getAttribute("aria-label")).toBe(shown);
    cleanup(); const q = show(TimeGrid, { blocks: [ev("offer-0", WEEK[3], 15, 60, { kind: "offer", title: "" })] }); act(() => open("offer-0").focus()); for (let i = 0; i < 3; i++) key("ArrowUp", { shiftKey: true }); expect(said()).toBe("00:00 to 01:00, Thursday 7 January"); fireEvent.keyUp(document.activeElement!, { key: "Shift" }); expect(q.onMove).toHaveBeenCalledWith(["offer-0"], { days: 0, minutes: -15 });
  });
});

describe("several together", () => {
  it("a stay of three days, chosen with something that goes into the row for whole days, is shown with all three", () => {
    const p = show(TimeGrid, { blocks: [ev("Talk", WEEK[1], 600, 60), whole("Trip", WEEK[1], WEEK[3])], selected: new Set(["Talk", "Trip"]) }), z = spot(2, null); down(block("Talk"), spot(1, 620)); move(z); expect(words()).toContain("Trip, event, Wednesday 6 January to Friday 8 January"); up(z); expect(p.onMove).toHaveBeenCalledWith(["Talk", "Trip"], { days: 1, minutes: 0, minute: null });
  });
});

describe("what's being made", () => {
  const title = () => { const t = document.createElement("textarea"); t.className = "aside kcp-title"; t.value = "Call Theo"; document.body.append(t); t.focus(); t.setSelectionRange(5, 5); return t; }, draft = () => ev("draft", WEEK[3], 600, 60, { kind: "draft", makes: "event", title: "Call Theo" });
  const drag = (el: Element, o: object = {}) => { const a = spot(3, 620); down(el, a, o); if (o === T) pass(360); act(() => open("draft").focus()); move(off(a, 0, 48), o); up(off(a, 0, 48), o); };
  it("moved, pulled or only pressed, the keys go to its title again, with the cursor where it was", () => {
    const t = title(), p = show(TimeGrid, { blocks: [draft()] }); drag(block("draft")); expect(p.onMove).toHaveBeenCalled(); expect(document.activeElement).toBe(t); expect(t.selectionStart).toBe(5);
    drag(block("draft").querySelector('[data-pull="end"]')!); expect(p.onResize).toHaveBeenCalled(); expect(document.activeElement).toBe(t);
    window.dispatchEvent(new Event("pointerdown")); act(() => open("draft").focus()); fireEvent.click(open("draft")); expect(document.activeElement).toBe(t);
    act(() => open("draft").focus()); down(canvas(), spot(4, 700)); move(spot(4, 800)); up(spot(4, 800)); expect(p.onDraw).toHaveBeenCalled(); expect(document.activeElement).toBe(t);
  });
  it("not on a phone, or by a finger, where the keyboard would come up", () => {
    const t = title(); show(TimeGrid, { blocks: [draft()], narrow: true }); drag(block("draft")); expect(document.activeElement).not.toBe(t); cleanup(); clock(); show(TimeGrid, { blocks: [draft()] }); drag(block("draft"), T); expect(document.activeElement).not.toBe(t);
  });
});
