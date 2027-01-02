import { afterEach, expect, it, vi } from "vitest";
import mainSrc from "../main.tsx?raw";
import "./arrived";

/** a stylesheet that has just arrived. `counts`: the browser has put it into effect already */
function arrives(counts: boolean) {
  const link = document.createElement("link"); link.rel = "stylesheet";
  const on = document.createElement("style"); on.textContent = "b { color: red }"; document.head.append(on, link);
  Object.defineProperty(link, "sheet", { value: counts ? on.sheet : {} });
  const put = vi.spyOn(document.head, "append"), had = document.head.childNodes.length;
  link.dispatchEvent(new Event("load"));
  return { looked: put.mock.calls.length, left: document.head.childNodes.length - had };
}
afterEach(() => { vi.restoreAllMocks(); document.head.replaceChildren(); });

it("Safari: a page's styles that have arrived without taking effect make it look again, and nothing is left behind", () => {
  expect(arrives(false)).toEqual({ looked: 1, left: 0 });
});
it("where they're in effect, as in every other browser, nothing is done; nor for a picture or a file that isn't there", () => {
  expect(arrives(true)).toEqual({ looked: 0, left: 0 });
  const put = vi.spyOn(document.head, "append"), img = document.body.appendChild(document.createElement("img")), link = document.head.appendChild(document.createElement("link"));
  for (const el of [img, link]) el.dispatchEvent(new Event("load"));
  expect(put).not.toHaveBeenCalled();
});
it("it's there before the first stylesheet that's asked for beside the page", () => {
  const at = mainSrc.indexOf('import "./styles/arrived";'); expect(at).toBeGreaterThan(0); expect(at).toBeLessThan(mainSrc.indexOf('import "./styles/fonts";'));
});
