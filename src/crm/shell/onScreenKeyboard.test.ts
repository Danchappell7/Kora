import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { followKeyboard } from "./onScreenKeyboard";
import { seenBottom } from "../../lib/seen";

const nodeFs = "node:fs";
const { readFileSync } = (await import(/* @vite-ignore */ nodeFs)) as { readFileSync: (p: string, enc: string) => string };
const shell = readFileSync("src/crm/shell/shell.css", "utf8");

/** A phone 812 tall, whose browser says which part can be seen. */
class Seen extends EventTarget { height = 812; offsetTop = 0; scale = 1; }
let view: Seen, stop: () => void, resized: number;
const heard = () => { resized++; };
const page = document.documentElement, said = (v: string) => page.style.getPropertyValue(v);
const frame = () => vi.advanceTimersByTime(20);
const now = (o: Partial<Seen>, event = "resize") => { Object.assign(view, o); view.dispatchEvent(new Event(event)); frame(); };

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("innerHeight", 812); vi.stubGlobal("visualViewport", view = new Seen());
  stop = followKeyboard(); frame();
  resized = 0; window.addEventListener("resize", heard);
});
afterEach(() => { stop(); window.removeEventListener("resize", heard); vi.unstubAllGlobals(); vi.useRealTimers(); document.body.innerHTML = ""; });

describe("a phone's keyboard, which lies over the page", () => {
  it("says which part can be seen while it's up, and nothing once it's gone", () => {
    expect(page.dataset.kcsKeys).toBeUndefined();
    expect(seenBottom()).toBe(812);
    now({ height: 476 });
    expect(page.dataset.kcsKeys).toBe("");
    expect([said("--kcs-seen-top"), said("--kcs-seen-h"), said("--kcs-under")]).toEqual(["0px", "476px", "336px"]);
    expect(seenBottom()).toBe(476);
    expect(resized).toBe(1); // (menus look for their place again)
    now({ height: 812 });
    expect(page.dataset.kcsKeys).toBeUndefined();
    expect([said("--kcs-seen-top"), said("--kcs-seen-h"), said("--kcs-under")]).toEqual(["", "", ""]);
    expect(seenBottom()).toBe(812);
    expect(resized).toBe(2);
  });
  it("follows the page as it's pushed up to show what's typed in, and tells the menus once it's still", () => {
    now({ height: 476 }); resized = 0;
    for (const offsetTop of [40, 90, 140]) now({ offsetTop }, "scroll");
    expect([said("--kcs-seen-top"), said("--kcs-seen-h"), said("--kcs-under")]).toEqual(["140px", "476px", "196px"]);
    expect(seenBottom()).toBe(616);
    expect(resized).toBe(0);
    vi.advanceTimersByTime(200);
    expect(resized).toBe(1);
  });
  it("leaves a zoomed page, a scroll bar and a page without a keyboard alone", () => {
    now({ height: 406, scale: 2 });
    expect(page.dataset.kcsKeys).toBeUndefined();
    now({ height: 797, scale: 1 });
    expect(page.dataset.kcsKeys).toBeUndefined();
    expect(resized).toBe(0);
  });
  it("keeps what's being typed in in sight as its window gets shorter", () => {
    document.body.innerHTML = '<div class="ksheet"><input id="in" /></div><input id="out" />';
    const seen = vi.fn();
    Element.prototype.scrollIntoView = seen;
    document.getElementById("in")!.focus(); now({ height: 476 });
    expect(seen).toHaveBeenCalledWith({ block: "nearest" });
    now({ height: 812 }); seen.mockClear();
    document.getElementById("out")!.focus(); now({ height: 476 }); // (the page itself: the browser looks after that)
    expect(seen).not.toHaveBeenCalled();
  });
  it("leaves nothing behind when the CRM is left with the keyboard up", () => {
    now({ height: 476 }); stop();
    expect(page.dataset.kcsKeys).toBeUndefined();
    expect(page.getAttribute("style") ?? "").not.toContain("--kcs");
    expect(seenBottom()).toBe(812);
  });
  it("has a rule for every window that lies over the page", () => {
    const css = shell.split("while a phone's keyboard is up")[1] ?? "";
    for (const c of [".ksheet-layer", ".kcs-pal-layer", ".kcg-panel", ".kcg-ask-panel[data-loose]", ".kce-win:not([data-min])", ".kcr-peek", ".ktoasts"]) expect(css, c).toContain(c);
  });
});
