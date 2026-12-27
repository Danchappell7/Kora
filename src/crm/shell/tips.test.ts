import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keepTipsInView } from "./tips";

/** A page 800 wide from x 236, clipped at its edges, with a 28px button on it whose tip is 90 by 24. */
function button(left: number, top: number, attrs: Record<string, string> = {}): HTMLElement {
  const page = document.createElement("div"), el = document.createElement("button");
  page.style.overflow = "auto";
  page.getBoundingClientRect = () => ({ left: 236, right: 1036, top: 0, bottom: 700, width: 800, height: 700 }) as DOMRect;
  el.setAttribute("data-tip", "Mark as read");
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  Object.defineProperty(el, "offsetWidth", { value: 28 });
  el.getBoundingClientRect = () => ({ left, right: left + 28, top, bottom: top + 28, width: 28, height: 28 }) as DOMRect;
  el.append(document.createElement("span"));
  page.append(el); document.body.append(page);
  return el;
}
const over = (el: Element) => { el.dispatchEvent(new Event("pointerover", { bubbles: true })); return el.closest("[data-tip]")!.getAttribute("data-tip-edge"); };

let stop: () => void;
beforeEach(() => {
  const real = window.getComputedStyle.bind(window);
  vi.spyOn(window, "getComputedStyle").mockImplementation((el, pseudo) => (pseudo
    ? { display: "block", width: "74px", height: "16px", paddingLeft: "8px", paddingRight: "8px", paddingTop: "4px", paddingBottom: "4px" } as CSSStyleDeclaration : real(el)));
  stop = keepTipsInView();
});
afterEach(() => { stop(); vi.restoreAllMocks(); document.body.replaceChildren(); });

describe("tooltips", () => {
  it("stay centred where there's room, and hang from the button's side or below it where there isn't", () => {
    expect(over(button(600, 300))).toBeNull();
    expect(over(button(1000, 300))).toBe("right");
    expect(over(button(240, 300))).toBe("left");
    expect(over(button(600, 10))).toBe("below");
    expect(over(button(1000, 10))).toBe("right below");
  });
  it("leave one alone that's already below its button", () => { expect(over(button(600, 10, { "data-tip-pos": "bottom" }))).toBeNull(); });
  it("work from anything inside the button, and are worked out again when it has moved", () => {
    const el = button(1000, 300), page = el.parentElement!;
    expect(over(el.firstElementChild!)).toBe("right");
    page.dispatchEvent(new Event("pointerover", { bubbles: true }));
    el.getBoundingClientRect = () => ({ left: 600, right: 628, top: 300, bottom: 328, width: 28, height: 28 }) as DOMRect;
    expect(over(el)).toBeNull();
  });
});
