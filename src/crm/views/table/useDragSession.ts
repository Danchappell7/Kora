/* One press, followed to its end: pointer moves (at most once a frame), edge scrolling, Escape and lost pointers. */
import { useCallback, useEffect, useRef } from "react";

export interface DragSession {
  /** the pointer moved, or the page scrolled under it */
  move(x: number, y: number): void;
  /** called every frame while the pointer is down, for edge scrolling; return true if it scrolled (move() runs again) */
  tick?(x: number, y: number): boolean;
  end(cancelled: boolean): void;
}

export function useDragSession() {
  const stopRef = useRef<((cancelled: boolean) => void) | null>(null);
  useEffect(() => () => stopRef.current?.(true), []);
  return useCallback((e: { pointerId: number; clientX: number; clientY: number }, s: DragSession) => {
    stopRef.current?.(true);
    const id = e.pointerId;
    let x = e.clientX, y = e.clientY, moved = false, raf = 0, over = false;
    const frame = () => {
      if (over) return;
      const scrolled = s.tick?.(x, y) ?? false;
      if (moved || scrolled) { moved = false; s.move(x, y); }
      raf = requestAnimationFrame(frame);
    };
    const finish = (cancelled: boolean) => {
      if (over) return;
      over = true;
      cancelAnimationFrame(raf);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("blur", onBlur);
      stopRef.current = null;
      if (!cancelled && moved) s.move(x, y);
      s.end(cancelled);
    };
    const onMove = (ev: PointerEvent) => { if (ev.pointerId !== id) return; x = ev.clientX; y = ev.clientY; moved = true; };
    const onUp = (ev: PointerEvent) => { if (ev.pointerId !== id) return; if (ev.clientX !== x || ev.clientY !== y) { x = ev.clientX; y = ev.clientY; moved = true; } finish(false); };
    const onCancel = (ev: PointerEvent) => { if (ev.pointerId === id) finish(true); };
    const onKey = (ev: KeyboardEvent) => { if (ev.key === "Escape") { ev.preventDefault(); ev.stopPropagation(); finish(true); } };
    const onBlur = () => finish(true);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("blur", onBlur);
    stopRef.current = finish;
    raf = requestAnimationFrame(frame);
  }, []);
}
