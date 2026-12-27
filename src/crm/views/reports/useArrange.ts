/* Dragging cards about: they make room as you go, the page scrolls at its edges, Escape puts them back. */
import { useCallback, useEffect, useRef, useState, type PointerEvent } from "react";
import type { Id } from "../../../../supabase/functions/_shared/crm/types";

/** Move `id` to where `over` is, pushing the rest along. */
export function moveOver(order: Id[], id: Id, over: Id): Id[] {
  const from = order.indexOf(id), to = order.indexOf(over);
  if (from < 0 || to < 0 || from === to) return order;
  const next = order.filter((x) => x !== id);
  next.splice(to, 0, id);
  return next;
}

export function useArrange(order: Id[], commit: (order: Id[]) => void) {
  const [live, setLive] = useState<{ id: Id; order: Id[] } | null>(null);
  const ref = useRef(live); ref.current = live;
  const orderRef = useRef(order); orderRef.current = order;
  const commitRef = useRef(commit); commitRef.current = commit;
  const ghost = useRef<HTMLDivElement>(null);
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);

  const start = useCallback((id: Id, e: PointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const grip = e.currentTarget;
    grip.focus({ preventScroll: true });
    let scroller: HTMLElement | null = grip.parentElement;
    while (scroller && !(scroller.scrollHeight > scroller.clientHeight + 1 && /(auto|scroll)/.test(getComputedStyle(scroller).overflowY))) scroller = scroller.parentElement;
    let x = e.clientX, y = e.clientY, last: Id | null = null, raf = 0, moved = false;
    const from = { x, y };
    const look = () => {
      const card = document.elementsFromPoint(x, y).map((n) => n.closest<HTMLElement>("[data-report]")).find(Boolean);
      const over = card?.dataset.report ?? null;
      if (over === last) return;             // still over the one it just changed places with
      last = over;
      if (over && over !== id && ref.current) { const next = { id, order: moveOver(ref.current.order, id, over) }; ref.current = next; setLive(next); }
    };
    const tick = () => {
      if (scroller) {
        const r = scroller.getBoundingClientRect(), edge = 72;
        const by = y < r.top + edge ? -(r.top + edge - y) : y > r.bottom - edge ? y - (r.bottom - edge) : 0;
        if (by) { scroller.scrollTop += Math.max(-18, Math.min(18, by / 4)); look(); }
      }
      raf = requestAnimationFrame(tick);
    };
    const move = (ev: globalThis.PointerEvent) => {
      x = ev.clientX; y = ev.clientY;
      if (!moved) {
        if (Math.hypot(x - from.x, y - from.y) < 5) return;
        moved = true;
        ref.current = { id, order: orderRef.current }; setLive(ref.current);
        raf = requestAnimationFrame(tick);
      }
      if (ghost.current) ghost.current.style.transform = `translate(${x + 12}px, ${y + 8}px)`;
      look();
    };
    const end = (keep: boolean) => {
      stop.current = null;
      cancelAnimationFrame(raf);
      window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); window.removeEventListener("pointercancel", cancel); window.removeEventListener("keydown", key, true);
      const done = ref.current;
      ref.current = null; setLive(null);
      if (keep && done && done.order.some((v, i) => v !== orderRef.current[i])) commitRef.current(done.order);
    };
    const up = () => end(true), cancel = () => end(false);
    const key = (ev: globalThis.KeyboardEvent) => { if (ev.key === "Escape") { ev.preventDefault(); ev.stopPropagation(); end(false); } };
    window.addEventListener("pointermove", move); window.addEventListener("pointerup", up); window.addEventListener("pointercancel", cancel); window.addEventListener("keydown", key, true);
    stop.current = cancel;
  }, []);
  return { order: live?.order ?? order, dragging: live?.id ?? null, ghost, start };
}
