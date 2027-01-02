// What happens at the edges of a gesture: given up, held at a side, the page moving under a still hand, somebody else changing what's held.
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addDays, monthGrid } from "../../../lib/cal/days";
import type { Block } from "../../../lib/cal/types";
import { ListDays } from "../ListDays";
import { MonthGrid } from "../MonthGrid";
import { TimeGrid } from "../TimeGrid";
import { block, box, ev, open, show, sizes, spot, task, WEEK, whole } from "./bench.testkit";

let rects: ReturnType<typeof sizes>;
beforeEach(() => { rects = sizes(); });
afterEach(() => { cleanup(); rects.mockRestore(); vi.useRealTimers(); document.documentElement.removeAttribute("data-kcal-drag"); });
const canvas = () => document.querySelector<HTMLElement>(".kcg-canvas")!, scroller = () => document.querySelector<HTMLElement>(".kcg-scroll")!, air = () => [...document.querySelectorAll<HTMLElement>(".kcg-float .kcb")], said = () => screen.getByRole("status").textContent;
type At = { clientX: number; clientY: number };
const T = { pointerType: "touch" }, off = (a: At, dx: number, dy: number): At => ({ clientX: a.clientX + dx, clientY: a.clientY + dy });
const down = (el: Element, at: At, o: object = {}) => fireEvent.pointerDown(el, { button: 0, pointerId: 1, ...at, ...o }), move = (at: At, o: object = {}) => fireEvent.pointerMove(window, { pointerId: 1, buttons: 1, ...at, ...o }), up = (at: At, o: object = {}) => fireEvent.pointerUp(window, { pointerId: 1, ...at, ...o });
const clock = () => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance", "requestAnimationFrame", "cancelAnimationFrame"] }), pass = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const key = (k: string, o: object = {}) => fireEvent.keyDown(document.activeElement!, { key: k, ...o });

describe("given up in the middle", () => {
  for (const [name, stop] of [["Esc", () => fireEvent.keyDown(window, { key: "Escape" })], ["the window losing the focus", () => fireEvent.blur(window)]] as const) {
    it(`${name} while drawing: letting go of the button afterwards makes nothing, and the next press does`, () => {
      clock(); const p = show(TimeGrid), a = spot(5, 782), z = spot(5, 890);
      down(canvas(), a); move(z); stop(); pass(100); up(z); fireEvent.click(canvas(), z); pass(10); expect(p.onDraw).not.toHaveBeenCalled();
      down(canvas(), a); up(a); fireEvent.click(canvas(), a); expect(p.onDraw).toHaveBeenCalledTimes(1);
    });
  }
  it("in the month too", () => {
    clock(); const p = show(MonthGrid, { days: monthGrid("2027-01-06", 1), prefs: { view: "month" } }), area = document.querySelector(".kmg-weeks")!, a = { clientX: 206, clientY: 420 }, z = { clientX: 406, clientY: 420 };
    down(area, a); move(z); fireEvent.keyDown(window, { key: "Escape" }); pass(100); up(z); fireEvent.click(area, z); expect(p.onDraw).not.toHaveBeenCalled();
  });
});

describe("a press that isn't quite still", () => {
  it("is still a press: as long as you like them, in the half hour it began in, and that's what is shown", () => {
    const p = show(TimeGrid, { prefs: { length: 45 } }), a = spot(5, 800); down(canvas(), a); move(off(a, 4, 2)); expect(air()[0].textContent).toContain("13:00–13:45"); up(off(a, 4, 2)); expect(p.onDraw.mock.calls[0][0]).toEqual({ day: WEEK[5], minute: 780, length: 45 });
  });
  it("a finger's hold as well; drawn out and back again it's a quarter", () => {
    clock(); const p = show(TimeGrid, { prefs: { length: 30 } }), a = spot(4, 1000); down(canvas(), a, T); pass(360); up(off(a, 1, 2), T); expect(p.onDraw.mock.calls[0][0]).toEqual({ day: WEEK[4], minute: 990, length: 30 });
    down(canvas(), a, T); pass(360); move(off(a, 0, 60), T); move(a, T); up(a, T); expect(p.onDraw.mock.calls[1][0]).toEqual({ day: WEEK[4], minute: 990, length: 15 });
  });
});

describe("a finger on something that's chosen", () => {
  const two = () => show(TimeGrid, { blocks: [ev("Short", WEEK[3], 840, 30), ev("Long", WEEK[3], 600, 120)], selected: new Set(["Short", "Long"]) }), end = (id: string) => block(id).querySelector('[data-pull="end"]')!;
  it("moves a short one, wherever it takes hold of it, and scrolls from it", () => {
    clock(); const p = two(), a = spot(3, 868); down(end("Short"), a, T); move(off(a, 0, 60), T); up(off(a, 0, 60), T); expect(p.onResize).not.toHaveBeenCalled();
    down(end("Short"), a, T); pass(360); move(off(a, 0, 48), T); up(off(a, 0, 48), T); expect(p.onResize).not.toHaveBeenCalled(); expect(p.onMove).toHaveBeenCalledWith(["Short", "Long"], { days: 0, minutes: 60 });
  });
  it("makes a longer one longer by its end, once it has held it", () => {
    clock(); const p = two(), a = spot(3, 720); down(end("Long"), a, T); move(off(a, 0, 60), T); up(off(a, 0, 60), T); expect(p.onResize).not.toHaveBeenCalled();
    down(end("Long"), a, T); pass(360); move(off(a, 0, 48), T); up(off(a, 0, 48), T); expect(p.onResize).toHaveBeenCalledWith("Long", { day: WEEK[3], minute: 600, length: 180 });
  });
  it("a second finger doesn't stretch the hours under what's being carried", () => {
    clock(); show(TimeGrid, { blocks: [ev("Long", WEEK[3], 600, 120)] }); const a = spot(3, 640), root = document.querySelector<HTMLElement>(".kcg")!, two = (gap: number) => [{ clientX: 300, clientY: 300 }, { clientX: 300, clientY: 300 + gap }] as unknown as Touch[];
    down(block("Long"), a, T); pass(360); fireEvent.touchStart(root, { touches: two(100) }); fireEvent.touchMove(root, { touches: two(200) }); expect(root.style.getPropertyValue("--hour")).toBe("48px"); up(a, T);
    fireEvent.touchStart(root, { touches: two(100) }); fireEvent.touchMove(root, { touches: two(200) }); expect(root.style.getPropertyValue("--hour")).toBe("96px");
  });
});

describe("a slow pinch", () => {
  it("makes nothing, though the first finger waited", () => { clock(); const p = show(TimeGrid), a = spot(4, 1000); down(canvas(), a, T); pass(400); expect(air()).toHaveLength(1); down(canvas(), off(a, 50, 100), { ...T, pointerId: 2, isPrimary: false }); expect(air()).toHaveLength(0); up(a, T); expect(p.onDraw).not.toHaveBeenCalled(); });
});

describe("held near a side", () => {
  const travel = (o: { from: number; to?: number }, blocks: Block[] = []) => { clock(); const p = show(TimeGrid, { blocks }), a = { clientX: o.from, clientY: 500 }; down(blocks.length ? block(blocks[0].id) : canvas(), a); for (let i = 1; i <= 20; i++) { move(off(a, ((o.to ?? o.from) - o.from) * (i / 20), i * 4)); pass(60); } return p; };
  it("straight down stays on its day, whether it's carried or drawn", () => {
    const p = travel({ from: 56 + 12 }, [ev("Talk", WEEK[0], 600, 60)]); up({ clientX: 68, clientY: 580 }); expect(p.onTravel).not.toHaveBeenCalled(); expect(p.onMove.mock.lastCall![1].days).toBe(0); cleanup(); vi.useRealTimers();
    const q = travel({ from: 756 - 17 }); up({ clientX: 739, clientY: 580 }); expect(q.onTravel).not.toHaveBeenCalled(); expect(q.onDraw.mock.calls[0][0].day).toBe(WEEK[6]);
  });
  it("brought there, the next days come", () => { const p = travel({ from: 600, to: 750 }, [ev("Talk", WEEK[5], 600, 60)]); pass(800); expect(p.onTravel).toHaveBeenCalledWith(1); cleanup(); vi.useRealTimers(); const q = travel({ from: 740, to: 755 }, [ev("Talk", WEEK[6], 600, 60)]); pass(800); expect(q.onTravel).toHaveBeenCalledWith(1); });
});

describe("the page moves under a still hand", () => {
  it("what's shown goes along, and that's where it lands", () => {
    clock(); const p = show(TimeGrid, { blocks: [ev("Talk", WEEK[3], 600, 60)] }), a = spot(3, 620), z = spot(3, 680); down(block("Talk"), a); move(z); expect(air()[0].textContent).toContain("11:00–12:00");
    box.scroll = 96; pass(40); expect(air()[0].textContent).toContain("13:00–14:00"); up(z); expect(p.onMove).toHaveBeenCalledWith(["Talk"], { days: 0, minutes: 180 });
  });
  it("whole days that arrive don't push the hours down, also in a browser that doesn't see to it itself", () => {
    const css = (globalThis as { CSS?: unknown }).CSS, tall = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) { return this.classList.contains("kcg-bars") ? parseFloat(document.querySelector<HTMLElement>(".kcg")!.style.getPropertyValue("--row")) : 0; });
    try {
      for (const [itself, more] of [[false, 44], [true, 0]] as const) {
        (globalThis as { CSS?: unknown }).CSS = { supports: () => itself }; const p = show(TimeGrid, { blocks: [whole("A", WEEK[2])] }), was = scroller().scrollTop; expect(was).toBeGreaterThan(0);
        p.put((l) => [...l, whole("B", WEEK[2]), whole("C", WEEK[2])]); expect(scroller().scrollTop - was).toBe(more); cleanup();
      }
    } finally { (globalThis as { CSS?: unknown }).CSS = css; tall.mockRestore(); }
  });
});

describe("somebody else changes what's held", () => {
  const four = 4 * 3600_000, later = (l: Block[]) => l.map((b) => ({ ...b, start: b.start + four, end: b.end + four }));
  it("it goes on from where it is now, and lands where it's shown", () => {
    const p = show(TimeGrid, { blocks: [ev("Talk", WEEK[3], 600, 60)] }), a = spot(3, 620), z = spot(3, 680); down(block("Talk"), a); move(z); p.put(later); expect(air()[0].textContent).toContain("11:00–12:00"); up(z);
    expect(p.onMove).toHaveBeenCalledWith(["Talk"], { days: 0, minutes: -180 }); expect(open("Talk").getAttribute("aria-label")).toContain("11:00 to 12:00");
  });
  it("deleted, nothing is sent and it says so", () => {
    const p = show(TimeGrid, { blocks: [ev("Talk", WEEK[3], 600, 60)] }), a = spot(3, 620), z = spot(3, 680); down(block("Talk"), a); move(z); p.put(() => []); expect(air()).toHaveLength(0); expect(said()).toBe("Talk isn't here any more."); up(z); expect(p.onMove).not.toHaveBeenCalled();
  });
  it("out of sight because the days went on isn't deleted", () => {
    const p = show(TimeGrid, { blocks: [ev("Talk", WEEK[3], 600, 60)], days: WEEK.map((d) => addDays(d, 7)) }); p.unmount(); cleanup();
    const q = show(TimeGrid, { blocks: [ev("Talk", WEEK[6], 600, 60)], travel: (d) => d.map((x) => addDays(x, 7)) }); clock(); const a = spot(6, 620); down(block("Talk"), off(a, -40, 0)); move(off(a, 45, 0)); pass(700); expect(q.onTravel).toHaveBeenCalled(); q.put(() => []); expect(air()).toHaveLength(1);
  });
  it("carried by the keys: the same", () => {
    const p = show(TimeGrid, { blocks: [ev("Talk", WEEK[3], 600, 60)] }); act(() => open("Talk").focus()); key("ArrowDown", { shiftKey: true }); p.put(later); expect(air()[0].textContent).toContain("14:15–15:15"); fireEvent.keyUp(document.activeElement!, { key: "Shift" }); expect(open("Talk").getAttribute("aria-label")).toContain("14:15 to 15:15");
    key("ArrowDown", { shiftKey: true }); p.put(() => []); expect(air()).toHaveLength(0); expect(p.onMove).toHaveBeenCalledTimes(1);
  });
});

describe("the ends of a short one, and its tick", () => {
  it("half an hour can begin earlier by its top edge", () => { const p = show(TimeGrid, { blocks: [ev("Short", WEEK[3], 600, 30)] }), a = spot(3, 601); down(block("Short").querySelector('[data-pull="start"]')!, a); move(off(a, 0, -25)); up(off(a, 0, -25)); expect(p.onResize).toHaveBeenCalledWith("Short", { day: WEEK[3], minute: 570, length: 60 }); });
  it("Tab stops at the tick of the one it comes to, and at no other", () => {
    show(TimeGrid, { blocks: [task("One", WEEK[3], 600), task("Two", WEEK[3], 700), task("Three", WEEK[4], 700, "done")] }); act(() => open("Two").focus());
    expect([...document.querySelectorAll<HTMLElement>(".kcb-tick button")].filter((x) => x.tabIndex >= 0).map((x) => x.getAttribute("aria-label"))).toEqual(["Done: Two"]);
  });
});

describe("the row for whole days, by the keys", () => {
  const up_ = () => key("ArrowUp", { shiftKey: true }), down_ = () => key("ArrowDown", { shiftKey: true }), rest = () => fireEvent.keyUp(document.activeElement!, { key: "Shift" });
  it("up past midnight it's a whole day, and down again a time", () => {
    const p = show(TimeGrid, { blocks: [ev("Early", WEEK[3], 15, 60)] }); act(() => open("Early").focus()); up_(); expect(said()).toContain("00:00 to 01:00"); up_(); expect(said()).toBe("all day, Thursday 7 January"); up_(); expect(said()).toBe("all day, Thursday 7 January"); down_(); expect(said()).toContain("00:00 to 01:00"); up_(); rest();
    expect(p.onMove).toHaveBeenCalledWith(["Early"], { days: 0, minutes: 0, minute: null }); expect(block("Early").classList.contains("kcb-bar")).toBe(true); expect(document.activeElement).toBe(open("Early"));
  });
  it("a whole day goes down to nine o'clock, and on from there; what's longer than a day says it can't", () => {
    const p = show(TimeGrid, { blocks: [whole("Trip", WEEK[3]), ev("Camp", WEEK[4], 600, 2000)] }); act(() => open("Trip").focus()); down_(); expect(said()).toBe("09:00 to 09:30, Thursday 7 January"); down_(); key("ArrowRight", { shiftKey: true }); rest();
    expect(p.onMove).toHaveBeenCalledWith(["Trip"], { days: 1, minutes: 0, minute: 555 }); expect(open("Trip").getAttribute("aria-label")).toContain("09:15 to 09:45, Friday 8 January");
    act(() => open("Camp").focus()); down_(); expect(said()).toBe("Camp takes longer than a day: only its days can change here."); expect(p.onMove).toHaveBeenCalledTimes(1);
  });
  it("the hours follow what's carried out of the window", () => {
    show(TimeGrid, { blocks: [ev("Talk", WEEK[3], 600, 60)] }); const s = scroller(); s.scrollTop = 0; act(() => open("Talk").focus()); for (let i = 0; i < 24; i++) down_();   // (to 16:00, which ends at 916 in a window of 800)
    expect(s.scrollTop).toBeGreaterThan(100); rest();
  });
  it("it opens when what's put in it would be folded away", () => { const p = show(TimeGrid, { blocks: [...["a", "b", "c", "d"].map((id) => whole(id, WEEK[3])), ev("z", WEEK[3], 0, 60)] }); act(() => open("z").focus()); up_(); rest(); expect(p.onPrefs).toHaveBeenCalledWith({ allDayOpen: true }); expect(document.activeElement).toBe(open("z")); });
});

describe("the times offered in a booking link", () => {
  const offer = (id: string, day: string, from: number, len: number) => ev(id, day, from, len, { kind: "offer", title: "", color: "var(--accent)" });
  it("are on their days, each goes with its ×, and taking one away chooses and draws nothing", () => {
    const p = show(TimeGrid, { blocks: [offer("offer-0", WEEK[3], 600, 60), offer("offer-1", WEEK[4], 840, 30)] });
    expect([block("offer-0"), block("offer-1")].map((b) => [b.closest("[role=group]")!.getAttribute("aria-label"), b.style.top])).toEqual([["Thursday 7 January", "calc(var(--hour) * 10)"], ["Friday 8 January", "calc(var(--hour) * 14)"]]);
    const x = screen.getByRole("button", { name: "Take away 14:00 to 14:30, Friday 8 January" }); down(x, spot(4, 841)); up(spot(4, 841)); fireEvent.click(x); expect(p.onRemoveOffer).toHaveBeenCalledWith("offer-1"); expect(block("offer-1")).toBeUndefined(); expect(block("offer-0")).toBeTruthy();
    expect(p.onSelect).not.toHaveBeenCalled(); expect(p.onDraw).not.toHaveBeenCalled();
  });
});
describe("teammates' busy times", () => {
  it("two at the same time stand beside each other, each in the colour that person has", () => {
    const busy = (who: string, color: string, at: number) => ev(`busy-${who}`, WEEK[3], 600, 60, { kind: "busy", who, color, lane: [at, 2] }); show(TimeGrid, { blocks: [busy("Ada Lane", "#0e7490", 0), busy("Theo Park", "#b45309", 1)] });
    const [a, t] = [...document.querySelectorAll<HTMLElement>(".kcg-busy")], hue = (e: HTMLElement) => e.style.getPropertyValue("--kcb"); expect([a.textContent, t.textContent].map((x) => x!.slice(0, 2))).toEqual(["AL", "TP"]); expect(hue(a)).not.toBe(hue(t)); expect(hue(a)).toBeTruthy();
    expect([a.style.left, t.style.left, a.style.width]).toEqual(["calc(0% + 1px)", "calc(50% + 1px)", "calc(50% - 2px)"]);
  });
});

describe("what's said and how wide it is", () => {
  const SUN = Array.from({ length: 7 }, (_, i) => addDays("2027-01-03", i));
  it("a row that begins on a Sunday has the number of the week it's nearly all in", () => {
    show(TimeGrid, { days: SUN, prefs: { weekNumbers: true } }); expect(screen.getByTitle("Week 1").textContent).toBe("W1"); cleanup();
    show(MonthGrid, { days: monthGrid("2027-01-06", 0), prefs: { view: "month", weekNumbers: true, weekStart: 0 } as object }); expect([...document.querySelectorAll("[title^='Week ']")].map((e) => e.textContent)).toEqual(["53", "1", "2", "3", "4", "5"].slice(0, document.querySelectorAll(".kmg-row").length));
  });
  it("in a narrow day things that overlap share it evenly, rather than leave a strip", () => {
    const wide = vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(7 * 60), three = [["A", 600, 240], ["B", 615, 240], ["C", 630, 240], ["D", 720, 60]].map(([n, f, l]) => ev(n as string, WEEK[3], f as number, l as number));
    try { show(TimeGrid, { blocks: three }); const w = three.map((b) => block(b.id).style.width); expect(new Set(w).size).toBe(1); expect(document.querySelector(".kcg")!.hasAttribute("data-tight")).toBe(true); } finally { wide.mockRestore(); }
  });
  it("what's being made in the row is seen, however far that was scrolled", () => {
    const p = show(TimeGrid, { blocks: Array.from({ length: 12 }, (_, i) => whole(`W${i}`, WEEK[3])), prefs: { allDayOpen: true } }), row = document.querySelector<HTMLElement>(".kcg-rowscroll")!; row.scrollTop = 120;
    p.put((l) => [...l, whole("new", WEEK[3], WEEK[3], { kind: "draft", makes: "task" })]); expect(row.scrollTop).toBe(0);
  });
  it("on the phone's day, Tab stops at the tick of the chosen row alone", () => {
    show(ListDays, { blocks: [task("One", WEEK[3], 600), task("Two", WEEK[3], 700)], days: WEEK }); expect([...document.querySelectorAll<HTMLElement>(".kglyph")].filter((e) => e.tabIndex === 0)).toHaveLength(1);
  });
});
