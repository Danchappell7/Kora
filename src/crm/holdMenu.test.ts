import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { holdForMenu, isIos } from "./holdMenu";

const IPHONE = { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)", maxTouchPoints: 5 };
const touch = (type: string, on: Element, points: { clientX: number; clientY: number }[]) => {
  const e = new Event(type, { bubbles: true, cancelable: true }) as Event & { touches: unknown };
  Object.defineProperty(e, "touches", { value: points });
  on.dispatchEvent(e);
  return e;
};

describe("holding a finger down on an iPhone", () => {
  let row: HTMLElement, box: HTMLInputElement, off = () => {}, menu: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    vi.useFakeTimers();
    document.body.innerHTML = `<div id="row"><span>Acme</span></div><input id="box">`;
    row = document.getElementById("row")!; box = document.getElementById("box") as HTMLInputElement;
    menu = vi.fn((e: Event) => e.preventDefault()); row.addEventListener("contextmenu", menu as unknown as EventListener);
    off = holdForMenu(document, true);
  });
  afterEach(() => { off(); vi.useRealTimers(); document.body.innerHTML = ""; });
  const at = [{ clientX: 40, clientY: 60 }];

  it("opens what a right click opens, where the finger is, and letting go isn't a tap", () => {
    touch("touchstart", row.firstElementChild!, at); vi.advanceTimersByTime(500);
    expect(menu).toHaveBeenCalledTimes(1);
    expect(menu.mock.calls[0][0]).toMatchObject({ clientX: 40, clientY: 60 });
    expect(touch("touchend", row, []).defaultPrevented).toBe(true);
    expect(touch("touchend", row, []).defaultPrevented).toBe(false);   // the next tap is one again
  });
  it("a tap, a scroll and a pinch open nothing", () => {
    touch("touchstart", row, at); vi.advanceTimersByTime(200); expect(touch("touchend", row, []).defaultPrevented).toBe(false); vi.advanceTimersByTime(500);
    touch("touchstart", row, at); touch("touchmove", row, [{ clientX: 40, clientY: 90 }]); vi.advanceTimersByTime(500);
    touch("touchstart", row, [...at, { clientX: 90, clientY: 90 }]); vi.advanceTimersByTime(500);
    expect(menu).not.toHaveBeenCalled();
  });
  it("a small wobble is still a hold", () => {
    touch("touchstart", row, at); touch("touchmove", row, [{ clientX: 44, clientY: 63 }]); vi.advanceTimersByTime(500);
    expect(menu).toHaveBeenCalledTimes(1);
  });
  it("leaves text boxes, and things without a menu, alone", () => {
    const heard = vi.fn(); document.addEventListener("contextmenu", heard);
    touch("touchstart", box, at); vi.advanceTimersByTime(500); expect(heard).not.toHaveBeenCalled();
    touch("touchstart", document.body, at); vi.advanceTimersByTime(500); expect(touch("touchend", document.body, []).defaultPrevented).toBe(false);
    document.removeEventListener("contextmenu", heard);
  });
  it("only where the browser doesn't say it itself", () => {
    expect(isIos(IPHONE)).toBe(true);
    expect(isIos({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari", maxTouchPoints: 5 })).toBe(true);    // an iPad
    expect(isIos({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari", maxTouchPoints: 0 })).toBe(false);
    expect(isIos({ userAgent: "Mozilla/5.0 (Linux; Android 15; Pixel 9) Chrome", maxTouchPoints: 5 })).toBe(false);
    off(); off = holdForMenu(document, false);
    touch("touchstart", row, at); vi.advanceTimersByTime(500); expect(menu).not.toHaveBeenCalled();
  });
});
