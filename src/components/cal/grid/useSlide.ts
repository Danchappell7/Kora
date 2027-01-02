/* ============================================================
   KANBO — Calendar: sideways by days, and hours taller or shorter.
   Two fingers on a trackpad (or Shift and the wheel) carry the days
   along and let them settle on a whole one; a swipe does on a phone.
   The days on either side are only there while it moves. Ctrl or ⌘
   with the wheel, or a pinch, changes the height of an hour and keeps
   the time under the pointer where it is. Both move the page by CSS
   alone; React hears when they have settled.
   ============================================================ */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { addDays, daysFrom, isWeekend } from "../../../lib/cal/days";
import { HOUR_MAX, HOUR_MIN } from "../../../lib/cal/prefs";
import { DRAGGING } from "./live";

/** so many days before and after the ones shown, as far as the page has things for (CalendarPage: ten days) */
export function daysAround(days: string[], weekends: boolean): { all: string[]; before: number } {
  const n = Math.min(days.length, 7), side = (from: string, by: 1 | -1) => { const out: string[] = []; for (let d = addDays(from, by); out.length < n; d = addDays(d, by)) if (weekends || days.length === 1 || !isWeekend(d)) out.push(d); return out; };
  const before = side(days[0], -1).reverse();
  return { all: [...before, ...days, ...side(days[days.length - 1], 1)], before: before.length };
}
/** the day so many shown days on, counted in days of the calendar */
export function travelDays(days: string[], by: number, weekends: boolean): number {
  const { all, before } = daysAround(days, weekends), i = Math.min(all.length - 1, Math.max(0, before + by));
  return daysFrom(days[0], all[i]);
}
/** where a swipe lets go: the whole day it comes to rest on. One day at a time where one is shown; otherwise as far as it was thrown */
export function restAt(off: number, speed: number, cols: number): number {
  if (cols === 1) return Math.abs(off) > 0.28 || Math.abs(speed) > 0.9 ? Math.sign(Math.abs(speed) > 0.9 ? speed : off) : 0;
  const n = Math.min(cols, 7);
  return Math.min(n, Math.max(-n, Math.round(off + speed * 0.18)));
}
const still = () => { try { return window.matchMedia("(prefers-reduced-motion: reduce)").matches; } catch { return false; } };

export interface Slide {
  /** the days beside are drawn too */
  wide: boolean;
  /** so many days off its place (a finger or the wheel has it) */
  to(off: number): void;
  /** let go, at so many days a second */
  rest(speed: number): void;
  hour(): number;
  /** hours this tall, with the time at this height of the window kept where it is */
  tall(px: number, y?: number): void;
}

export function useSlide(o: { root: RefObject<HTMLElement>; scroller: RefObject<HTMLElement>; canvas: RefObject<HTMLElement>; days: string[]; weekends: boolean; hourPx: number; onHour(px: number): void; onTravel(days: number): void }): Slide {
  const latest = useRef(o); latest.current = o;
  const [wide, setWide] = useState(false);
  const st = useRef({ off: 0, raf: 0, waiting: 0, hour: o.hourPx, saving: 0 }).current;
  const draw = useCallback(() => latest.current.root.current?.style.setProperty("--off", String(+st.off.toFixed(4))), [st]);
  const stop = useCallback(() => { if (st.raf) { window.cancelAnimationFrame(st.raf); st.raf = 0; } }, [st]);

  /* ---- sideways ---- */
  const travel = useCallback((by: number) => {
    if (!by || st.waiting) return;
    const l = latest.current;
    // (a page that stays where it is gets its days back in their place)
    st.waiting = window.setTimeout(() => { st.waiting = 0; st.off = 0; draw(); setWide(false); }, 400);
    l.onTravel(travelDays(l.days, by, l.weekends));
  }, [draw, st]);
  const to = useCallback((off: number) => {
    stop(); setWide(true);
    const n = Math.min(latest.current.days.length, 7);
    st.off = Math.min(n, Math.max(-n, off)); draw();
  }, [draw, st, stop]);
  const rest = useCallback((speed: number) => {
    stop();
    const end = restAt(st.off, speed, latest.current.days.length);
    const done = () => { st.off = end; draw(); if (end) travel(end); else setWide(false); };
    if (still() || Math.abs(end - st.off) < 0.002) { done(); return; }
    const from = st.off, t0 = performance.now(), ms = 140 + 60 * Math.min(2, Math.abs(end - from));
    const step = (t: number) => { const k = Math.min(1, Math.max(0, (t - t0) / ms)); st.off = from + (end - from) * (1 - (1 - k) ** 3); draw(); if (k < 1) st.raf = window.requestAnimationFrame(step); else { st.raf = 0; done(); } };
    st.raf = window.requestAnimationFrame(step);
  }, [draw, st, stop, travel]);

  // new days: what was carried along stays where it was, and the rest of the way is what's left
  const was = useRef(o.days);
  useLayoutEffect(() => {
    const had = was.current; was.current = o.days;
    if (had === o.days || (had[0] === o.days[0] && had.length === o.days.length)) return;
    if (st.waiting) { window.clearTimeout(st.waiting); st.waiting = 0; }
    const { all, before } = daysAround(had, o.weekends), i = all.indexOf(o.days[0]);
    st.off = st.off && i >= 0 && had.length === o.days.length ? st.off - (i - before) : 0;
    if (Math.abs(st.off) < 0.002) { st.off = 0; stop(); setWide(false); }
    draw();
  }, [o.days, o.weekends, draw, st, stop]);

  /* ---- taller and shorter ---- */
  const tall = useCallback((px: number, y?: number) => {
    const l = latest.current, box = l.scroller.current, canvas = l.canvas.current, next = Math.round(Math.min(HOUR_MAX, Math.max(HOUR_MIN, px)) * 2) / 2;
    if (next === st.hour) return;
    if (box && canvas) {
      const r = canvas.getBoundingClientRect(), b = box.getBoundingClientRect(), zoom = r.height > 0 ? r.height / (24 * st.hour) : 1;
      const at = ((y ?? b.top + b.height / 2) - r.top) / zoom / st.hour;   // (the hour that stays)
      const top = box.scrollTop + Math.min(24, Math.max(0, at)) * (next - st.hour);
      l.root.current?.style.setProperty("--hour", `${next}px`);
      box.scrollTop = top;
    }
    st.hour = next;
  }, [st]);
  const save = useCallback(() => { window.clearTimeout(st.saving); st.saving = window.setTimeout(() => { const px = Math.round(st.hour); if (px !== latest.current.hourPx) latest.current.onHour(px); }, 160); }, [st]);
  // (changed elsewhere, by a key or a menu: the middle stays)
  useLayoutEffect(() => { if (Math.round(st.hour) !== o.hourPx) tall(o.hourPx); }, [o.hourPx, st, tall]);

  /* ---- the wheel, and two fingers ---- */
  useEffect(() => {
    const el = o.root.current; if (!el) return;
    let idle = 0, side = false, speed = 0, last = 0;
    const colPx = () => { const r = latest.current.canvas.current?.getBoundingClientRect(); return r && r.width > 0 ? r.width / latest.current.days.length : 100; };
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        tall(st.hour * Math.exp(-Math.max(-30, Math.min(30, e.deltaMode ? e.deltaY * 20 : e.deltaY)) * 0.01), e.clientY); save();
        return;
      }
      const unit = e.deltaMode === 1 ? 20 : e.deltaMode === 2 ? 400 : 1, dx = (e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX) * unit, dy = e.shiftKey && !e.deltaX ? 0 : e.deltaY * unit;
      // (once it's going sideways a little up and down doesn't turn it)
      if (!(side ? dx : Math.abs(dx) > Math.abs(dy) && Math.abs(dx) > 1)) return;
      e.preventDefault(); side = true;
      const t = e.timeStamp || performance.now(), by = dx / colPx(); speed = last && t > last ? by / Math.max(0.008, (t - last) / 1000) : 0; last = t;
      to(st.off + by);
      const n = Math.min(latest.current.days.length, 7), whole = Math.trunc(st.off);
      if (Math.abs(st.off) >= Math.max(1, n - 1)) travel(whole);
      window.clearTimeout(idle);
      idle = window.setTimeout(() => { side = false; last = 0; rest(Math.sign(speed) * Math.min(1.2, Math.abs(speed))); }, 110);
    };
    let spread = 0, from = 0;
    const apart = (e: TouchEvent) => Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
    // (not while the other finger carries something: the hours stay as they are under it)
    const onTouchStart = (e: TouchEvent) => { if (e.touches.length === 2 && !document.documentElement.hasAttribute(DRAGGING)) { spread = apart(e); from = st.hour; } };
    const onTouchMove = (e: TouchEvent) => {
      if (!spread || e.touches.length !== 2) return;
      if (e.cancelable) e.preventDefault();
      tall(from * (apart(e) / spread), (e.touches[0].clientY + e.touches[1].clientY) / 2);
    };
    const onTouchEnd = (e: TouchEvent) => { if (spread && e.touches.length < 2) { spread = 0; save(); } };
    // (Safari on a Mac says a trackpad's pinch this way)
    const onGesture = (e: Event) => {
      if (navigator.maxTouchPoints > 0) return;
      e.preventDefault(); const g = e as Event & { scale: number; clientY: number };
      if (e.type === "gesturestart") from = st.hour; else if (e.type === "gesturechange") tall(from * g.scale, g.clientY); else save();
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    el.addEventListener("touchstart", onTouchStart, { passive: true }); el.addEventListener("touchmove", onTouchMove, { passive: false });
    el.addEventListener("touchend", onTouchEnd); el.addEventListener("touchcancel", onTouchEnd);
    for (const g of ["gesturestart", "gesturechange", "gestureend"]) el.addEventListener(g, onGesture, { passive: false });
    return () => {
      window.clearTimeout(idle); window.clearTimeout(st.saving); window.clearTimeout(st.waiting); st.waiting = 0; stop();
      el.removeEventListener("wheel", onWheel); el.removeEventListener("touchstart", onTouchStart); el.removeEventListener("touchmove", onTouchMove);
      el.removeEventListener("touchend", onTouchEnd); el.removeEventListener("touchcancel", onTouchEnd);
      for (const g of ["gesturestart", "gesturechange", "gestureend"]) el.removeEventListener(g, onGesture);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return useMemo(() => ({ wide, to, rest, hour: () => st.hour, tall }), [wide, to, rest, st, tall]);
}
