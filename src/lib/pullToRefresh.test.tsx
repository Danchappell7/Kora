/* Pulling a page down in the app: what it does, and everything it keeps its hands off. */
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { useRef, type CSSProperties, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useBackCloses } from "./backCloses";
import { FAR, MOST_MS, NO_ANSWER, NOT_ALL, OFFLINE, SLOW, UPDATED, usePullToRefresh, type Read } from "./pullToRefresh";

const w = window as { Capacitor?: unknown }, online = Object.getOwnPropertyDescriptor(Navigator.prototype, "onLine")!;
const line = (on: boolean) => Object.defineProperty(navigator, "onLine", { configurable: true, get: () => on });
let refresh: ReturnType<typeof vi.fn<() => Promise<Read>>>, tell: ReturnType<typeof vi.fn<(words: string) => void>>, taps: number[];

function Page({ on = true, over = false, children }: { on?: boolean; over?: boolean; children?: ReactNode }) {
  const page = useRef<HTMLDivElement>(null);
  usePullToRefresh(page, on ? refresh : null, tell);
  useBackCloses(over, () => {});
  return <div ref={page} data-testid="page"><aside data-testid="menu">Menu</aside><main id="main"><h1>My tasks</h1>{children ?? <p data-testid="row">Order the new sign</p>}</main></div>;
}
/** One finger (or more) on `el`. True: the page was held back. */
function touch(type: "touchstart" | "touchmove" | "touchend" | "touchcancel", el: Element, ...at: [number, number][]): boolean {
  const e = new Event(type, { bubbles: true, cancelable: true }), touches = at.map(([clientX, clientY], identifier) => ({ identifier, clientX, clientY }));
  Object.assign(e, { touches }); act(() => { el.dispatchEvent(e); }); return e.defaultPrevented;
}
const arrow = () => document.querySelector<HTMLElement>(".kpull:not([data-gone])"), row = () => screen.getByTestId("row"), said = () => document.querySelector("body > [role=status]")?.textContent;
/** Down by `dy` from the same place, and let go. */
function pull(dy = FAR + 20, { el = row(), dx = 0, held = 0 } = {}) {
  touch("touchstart", el, [200, 200]); act(() => { vi.advanceTimersByTime(held); });
  const back = [0.1, 0.5, 1].map((n) => touch("touchmove", el, [200 + dx * n, 200 + dy * n])), drawn = !!arrow();
  touch("touchend", el); return { back, drawn };
}
const later = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeEach(() => {
  vi.useFakeTimers(); line(true); refresh = vi.fn(async () => true); tell = vi.fn(); taps = [];
  w.Capacitor = { isNativePlatform: () => true, getPlatform: () => "ios" };
  Object.defineProperty(navigator, "vibrate", { configurable: true, value: (n: number) => { taps.push(n); return true; } });
  const real = window.matchMedia; vi.spyOn(window, "matchMedia").mockImplementation((q) => ({ ...real(q), matches: /coarse/.test(q) }) as MediaQueryList);
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.mocked(window.matchMedia).mockRestore(); delete w.Capacitor; delete (navigator as { vibrate?: unknown }).vibrate; Object.defineProperty(navigator, "onLine", online); document.querySelectorAll(".kpull").forEach((x) => x.remove()); });

describe("pulled down from its top", () => {
  it("the arrow turns with the finger, catches once with a light tap, and the page is read again, and says so to a screen reader", async () => {
    render(<Page />);
    touch("touchstart", row(), [200, 200]); expect(arrow()).toBeNull();
    expect(touch("touchmove", row(), [200, 240])).toBe(true); expect(arrow()).toHaveAttribute("aria-hidden", "true"); expect(arrow()).not.toHaveAttribute("data-on"); expect(taps).toEqual([]);
    touch("touchmove", row(), [200, 200 + FAR]); expect(arrow()).toHaveAttribute("data-on"); expect(taps).toEqual([10]);
    touch("touchmove", row(), [200, 260]); touch("touchmove", row(), [200, 340]); expect(taps).toEqual([10]); expect(refresh).not.toHaveBeenCalled();
    touch("touchend", row()); expect(refresh).toHaveBeenCalledTimes(1); expect(arrow()).toHaveAttribute("data-busy"); expect(said()).toBe("");
    await later(700); expect(arrow()).toBeNull(); expect(said()).toBe(UPDATED); expect(tell).not.toHaveBeenCalled();
    await later(300); expect(document.querySelector(".kpull")).toBeNull();
  });
  it("let go too early, or taken by the phone: nothing is asked", () => {
    render(<Page />);
    expect(pull(FAR - 10).drawn).toBe(true); expect(arrow()).toBeNull();
    touch("touchstart", row(), [200, 200]); touch("touchmove", row(), [200, 400]); touch("touchcancel", row()); expect(arrow()).toBeNull();
    touch("touchstart", row(), [200, 200]); touch("touchmove", row(), [200, 400]); touch("touchmove", row(), [200, 210]); touch("touchend", row());
    expect(refresh).not.toHaveBeenCalled();
  });
  it("eight seconds at the most, and then it says that Kanbo is slow, not that it can't be reached", async () => {
    refresh.mockReturnValue(new Promise(() => {})); render(<Page />); pull();
    await later(MOST_MS - 100); expect(arrow()).toHaveAttribute("data-busy"); pull(); expect(refresh).toHaveBeenCalledTimes(1);   // (one at a time)
    await later(200); expect(arrow()).toBeNull(); expect(tell.mock.calls).toEqual([[SLOW]]); expect(said()).toBe("");
    refresh.mockRejectedValueOnce(new Error("no")); pull(); await later(700); expect(tell).toHaveBeenLastCalledWith(NO_ANSWER);
  });
  it("says what it knows: no answer, or an answer with something missing; neither is “updated”", async () => {
    render(<Page />);
    for (const [how, words] of [[false, NO_ANSWER], ["partly", NOT_ALL], ["late", SLOW]] as const) { refresh.mockResolvedValueOnce(how); pull(); await later(700); expect(tell).toHaveBeenLastCalledWith(words); expect(said()).toBe(""); await later(300); }
  });
  it("the row under the finger goes (somebody else has done it): the arrow goes with it, and nothing is asked", async () => {
    for (const end of ["touchmove", "touchend", "touchcancel"] as const) {
      const { rerender, unmount } = render(<Page><p key="a" data-testid="row">Order the new sign</p></Page>), el = row();
      touch("touchstart", el, [200, 200]); touch("touchmove", el, [200, 400]); expect(arrow()).not.toBeNull();
      rerender(<Page><p key="b">Nothing left</p></Page>); touch(end, el, ...(end === "touchmove" ? [[200, 410] as [number, number]] : [])); expect(arrow()).toBeNull(); unmount();
    }
    await later(700); expect(refresh).not.toHaveBeenCalled(); expect(tell).not.toHaveBeenCalled();
  });
  it("offline it says so, and doesn't pretend to look", async () => {
    line(false); render(<Page />); pull(); await later(0);
    expect(refresh).not.toHaveBeenCalled(); expect(arrow()).toBeNull(); expect(tell.mock.calls).toEqual([[OFFLINE]]);
    line(true); refresh.mockImplementation(async () => { line(false); return false; }); pull(); await later(700); expect(tell).toHaveBeenLastCalledWith(OFFLINE);
  });
  it("another page meanwhile: the arrow goes, and nothing is said about the last one", async () => {
    let done = (_: boolean) => {}; refresh.mockReturnValue(new Promise((r) => { done = r; }));
    const { rerender } = render(<Page />); pull(); rerender(<Page on={false} />); expect(arrow()).toBeNull();
    done(false); await later(900); expect(tell).not.toHaveBeenCalled(); expect(document.querySelectorAll("body > [role=status]")).toHaveLength(0);
  });
});

describe("it keeps its hands off", () => {
  const nothing = (r: ReturnType<typeof pull>) => { expect(r).toEqual({ back: [false, false, false], drawn: false }); expect(refresh).not.toHaveBeenCalled(); };
  it("the website", () => { delete w.Capacitor; render(<Page />); nothing(pull()); });
  it("a page with nothing to read", () => { render(<Page on={false} />); nothing(pull()); });
  it("a sideways swipe, a slanted one, and a scroll up", () => { render(<Page />); nothing(pull(10, { dx: 200 })); nothing(pull(150, { dx: -140 })); nothing(pull(-200)); });
  it("a page, or a list in it, that isn't at its top", () => {
    render(<Page><ul data-testid="list"><li data-testid="row">Order the new sign</li></ul></Page>);
    screen.getByTestId("list").scrollTop = 40; nothing(pull()); screen.getByTestId("list").scrollTop = 0;
    screen.getByTestId("page").scrollTop = 1; nothing(pull()); screen.getByTestId("page").scrollTop = 0;
    expect(pull().drawn).toBe(true);
  });
  it("a finger that holds first: it's picking a task up", () => { render(<Page />); nothing(pull(200, { held: 300 })); });
  it("something that's dragged or drawn on", () => {
    const own = (touchAction: string) => <Page key={touchAction}><div style={{ touchAction } as CSSProperties}><p data-testid="row">Grip</p></div></Page>;
    const real = window.getComputedStyle; vi.spyOn(window, "getComputedStyle").mockImplementation((el) => (el as HTMLElement).style?.touchAction ? ({ touchAction: (el as HTMLElement).style.touchAction } as CSSStyleDeclaration) : real(el));
    try {
      for (const t of ["none", "pan-x"]) { const { unmount } = render(own(t)); screen.getByTestId("row").parentElement!.style.touchAction = t; nothing(pull()); unmount(); }
      render(own("pan-y pinch-zoom")); screen.getByTestId("row").parentElement!.style.touchAction = "pan-y pinch-zoom"; expect(pull().drawn).toBe(true);   // (a row that can be swiped sideways)
    } finally { vi.mocked(window.getComputedStyle).mockRestore(); }
  });
  it("somebody else who has taken the finger already, or a page that's moving", () => {
    render(<Page />); const take = (e: Event) => e.preventDefault(); row().addEventListener("touchmove", take);
    pull(); expect(arrow()).toBeNull(); expect(refresh).not.toHaveBeenCalled(); row().removeEventListener("touchmove", take);
    touch("touchstart", row(), [200, 200]); const e = Object.assign(new Event("touchmove", { bubbles: true, cancelable: false }), { touches: [{ identifier: 0, clientX: 200, clientY: 400 }] });
    act(() => { row().dispatchEvent(e); }); touch("touchend", row()); expect(refresh).not.toHaveBeenCalled();
  });
  it("two fingers, from the start or on the way", () => {
    render(<Page />); touch("touchstart", row(), [200, 200], [100, 200]); expect(touch("touchmove", row(), [200, 400], [100, 400])).toBe(false);
    touch("touchstart", row(), [200, 200]); touch("touchmove", row(), [200, 400]); touch("touchmove", row(), [200, 400], [90, 90]); expect(arrow()).toBeNull(); touch("touchend", row());
    touch("touchstart", row(), [200, 200], [100, 200]); expect(touch("touchmove", row(), [200, 400])).toBe(false); touch("touchend", row());   // (one of the two is lifted)
    expect(refresh).not.toHaveBeenCalled();
  });
  it("anything that's open over the page: a sheet, a menu, a dialog; also one that opens under the finger", () => {
    const { rerender } = render(<Page over />); nothing(pull()); rerender(<Page />);
    touch("touchstart", row(), [200, 200]); touch("touchmove", row(), [200, 400]); rerender(<Page over />); touch("touchmove", row(), [200, 410]); expect(arrow()).toBeNull(); touch("touchend", row());
    touch("touchstart", row(), [200, 200]); rerender(<Page />); expect(touch("touchmove", row(), [200, 400])).toBe(false); touch("touchend", row());   // (the press that closes a menu)
    expect(refresh).not.toHaveBeenCalled();
  });
  it("somebody typing, and a field itself", () => {
    render(<Page><input aria-label="Add a task" data-testid="field" /><p data-testid="row">x</p></Page>);
    nothing(pull(200, { el: screen.getByTestId("field") })); act(() => screen.getByTestId("field").focus()); nothing(pull());
    act(() => screen.getByTestId("field").blur()); expect(pull().drawn).toBe(true);
  });
  it("words being chosen", () => {
    render(<Page />); const chosen = vi.spyOn(window, "getSelection").mockReturnValue({ isCollapsed: false } as Selection);
    try {
      nothing(pull());
      touch("touchstart", row(), [200, 200]); chosen.mockReturnValue({ isCollapsed: true } as Selection); expect(touch("touchmove", row(), [200, 400])).toBe(false); touch("touchend", row());
      touch("touchstart", row(), [200, 200]); chosen.mockReturnValue({ isCollapsed: false } as Selection); expect(touch("touchmove", row(), [200, 400])).toBe(false); touch("touchend", row());
      expect(refresh).not.toHaveBeenCalled();
    } finally { chosen.mockRestore(); }
  });
  it("the menu beside the page", () => { render(<Page />); nothing(pull(200, { el: screen.getByTestId("menu") })); });
});
