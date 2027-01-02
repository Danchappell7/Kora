/* ============================================================
   KANBO — Calendar: from one month to the next by the wheel, a
   trackpad or a finger. Weeks that don't all fit scroll first; then
   one push is one month, and it waits for the push to die down: a
   trackpad goes on sending for a second after it's been let go.
   ============================================================ */
import { useEffect, useMemo, useRef, type RefObject } from "react";
import type { Slide } from "./useSlide";

const ENOUGH = 60, QUIET_MS = 140, AGAIN_MS = 450;
export function useMonthSlide(root: RefObject<HTMLElement>, area: RefObject<HTMLElement>, onTravel: (days: number) => void): Slide {
  const go = useRef(onTravel); go.current = onTravel;
  useEffect(() => {
    const el = root.current; if (!el) return;
    let sum = 0, last = 0, went = -AGAIN_MS, size = 0, quiet = true;
    const on = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) return;
      const side = Math.abs(e.deltaX) > Math.abs(e.deltaY) || e.shiftKey, d = (side ? e.deltaX || e.deltaY : e.deltaY) * (e.deltaMode === 1 ? 20 : 1), box = area.current;
      if (!d || !(e.target instanceof Element) || !box?.contains(e.target)) return;
      if (!side && box.scrollHeight > box.clientHeight + 1 && (d > 0 ? box.scrollTop + box.clientHeight < box.scrollHeight - 1 : box.scrollTop > 0)) { last = e.timeStamp; went = e.timeStamp; quiet = false; return; }
      e.preventDefault();
      if (e.timeStamp - last > QUIET_MS) { sum = 0; quiet = true; }
      // (pushed harder again before it was quiet: that's another push)
      if (!quiet && e.timeStamp - went > AGAIN_MS && Math.abs(d) > size * 1.6 && Math.abs(d) > 12) { quiet = true; sum = 0; }
      last = e.timeStamp; size = Math.abs(d); if (!quiet) return;
      sum = Math.sign(sum) === Math.sign(d) ? sum + d : d;
      if (Math.abs(sum) >= ENOUGH) { go.current(sum > 0 ? 30 : -30); went = e.timeStamp; quiet = false; sum = 0; }
    };
    el.addEventListener("wheel", on, { passive: false });
    return () => el.removeEventListener("wheel", on);
  }, [area, root]);
  return useMemo<Slide>(() => {
    let off = 0; const put = (v: number, ms: number) => { const el = area.current; if (!el) return; el.style.transition = ms ? `transform ${ms}ms var(--ease, ease-out)` : "none"; el.style.transform = v ? `translateX(${(-v * 26).toFixed(1)}px)` : ""; };
    return { wide: false, to: (o) => { off = Math.max(-2.5, Math.min(2.5, o)); put(off, 0); }, rest: (v) => { const by = Math.abs(off) > 1 || Math.abs(v) > 4 ? Math.sign(off || v) : 0; off = 0; put(0, by ? 0 : 160); if (by) go.current(by * 30); }, hour: () => 48, tall: () => undefined };
  }, [area]);
}
