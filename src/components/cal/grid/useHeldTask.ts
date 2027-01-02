/* KANBO — Calendar: a task brought in from a list, while it's held over the days. The page may move under a hand that's still (the wheel, or
   the hours running on at an edge), so where it would land is worked out again on every frame, and that's what is shown. */
import { useCallback, useEffect, useRef } from "react";
import type { TaskDropEvent } from "../../../lib/dnd";
import { reachFrom, type Reach } from "../../../lib/cal/hit";

/** show: where it would land now (it's asked sixty times a second: what hasn't changed needn't be drawn). run: the hours, at their edges */
export function useHeldTask(show: (e: TaskDropEvent) => void, run?: (r: Reach, y: number) => void) {
  const latest = useRef({ show, run }); latest.current = { show, run };
  const held = useRef<{ e: TaskDropEvent; raf: number } | null>(null), hand = useRef(reachFrom(0));
  // (it was picked up somewhere else on the page: how far it has been brought counts from there. data-kcal-held: it has been over the days, so a panel that lies over them steps aside)
  useEffect(() => {
    const html = document.documentElement, on = (e: PointerEvent) => { if (!held.current) { hand.current = reachFrom(e.clientY); html.removeAttribute("data-kcal-held"); } };
    window.addEventListener("pointerdown", on, true); return () => { window.removeEventListener("pointerdown", on, true); html.removeAttribute("data-kcal-held"); };
  }, []);
  const turn = useCallback(() => {
    const h = held.current; if (!h) return;
    if (h.e.point) latest.current.run?.(hand.current, h.e.point.y);
    latest.current.show(h.e);
    h.raf = window.requestAnimationFrame(turn);
  }, []);
  const over = useCallback((e: TaskDropEvent) => { document.documentElement.setAttribute("data-kcal-held", ""); latest.current.show(e); if (held.current) held.current.e = e; else held.current = { e, raf: window.requestAnimationFrame(turn) }; }, [turn]);
  const leave = useCallback(() => { if (held.current) window.cancelAnimationFrame(held.current.raf); held.current = null; }, []);
  useEffect(() => leave, [leave]);
  return { over, leave };
}
