/* A window with a width, for tests: every media query about it gives the right
   answer, and says so when the tablet is turned round. */
import { act } from "@testing-library/react";

const fits = (q: string, width: number) => {
  const asks = [...q.matchAll(/\((max|min)-width:\s*([\d.]+)px\)/g)];
  // (anything else a query asks, touch or dark or less movement, is a no)
  return asks.length > 0 && q.replace(/\((max|min)-width:[^)]*\)|\band\b|\s/g, "") === "" && asks.every(([, end, px]) => (end === "max" ? width <= +px : width >= +px));
};

export function screenOf(width: number) {
  const real = window.matchMedia, lists = new Set<{ q: string; was: boolean; tell: Set<(e: MediaQueryListEvent) => void> }>();
  let now = width;
  window.matchMedia = ((q: string) => {
    const list = { q, was: fits(q, now), tell: new Set<(e: MediaQueryListEvent) => void>() };
    lists.add(list);
    const on = (fn: (e: MediaQueryListEvent) => void) => { list.tell.add(fn); }, off = (fn: (e: MediaQueryListEvent) => void) => { list.tell.delete(fn); };
    return {
      get matches() { return fits(q, now); }, media: q, onchange: null,
      addEventListener: (_: string, fn: (e: MediaQueryListEvent) => void) => on(fn), removeEventListener: (_: string, fn: (e: MediaQueryListEvent) => void) => off(fn),
      addListener: on, removeListener: off, dispatchEvent: () => false,
    };
  }) as unknown as typeof window.matchMedia;
  return {
    /** the same page, this wide from now on */
    turn(to: number) {
      act(() => {
        now = to;
        for (const l of [...lists]) { const is = fits(l.q, now); if (is !== l.was) { l.was = is; for (const fn of [...l.tell]) fn({ matches: is, media: l.q } as MediaQueryListEvent); } }
      });
    },
    back() { window.matchMedia = real; },
  };
}
