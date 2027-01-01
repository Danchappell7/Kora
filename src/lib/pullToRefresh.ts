/* KANBO, in the iPhone and Android app: pull a page down from its top, and what's on it is read again. (Kanbo hears of every change by itself,
   but when a list looks old this is the first thing people try.)

   The page stays where it is, and a small arrow comes down over it: it turns with the finger, goes purple with a light tap when it has caught,
   and keeps turning until Kanbo has answered. Eight seconds at the most.

   The finger is only ours when nothing else wants it: one finger, straight down, from the top of everything that scrolls under it, at once. A
   hold is for picking a task up or for a menu, sideways is a row's or a table's, and with something open, something being typed or words
   chosen the page is left alone. */
import { useEffect, useRef, type RefObject } from "react";
import { isEditableTarget } from "../hooks/useFocusTrap";
import { open } from "./backCloses";
import { haptic } from "./gestures";
import { isNative } from "./native";

/** how far the finger goes before it catches, and how far the arrow comes down for it */
export const FAR = 110;
const DOWN = 68;
/** Before this it can't be said which way a finger is going; held still for this long, it's picking something up (the CRM's cards: 280). */
const SURE = 5, HELD_MS = 250;
export const MOST_MS = 8000;
/** (gone in a blink, nobody would know that it did anything) */
const LEAST_MS = 600, GONE_MS = 200;

export const UPDATED = "Updated just now";
export const OFFLINE = "You’re offline. New things show up here once you’re back.";
export const NO_ANSWER = "Can’t reach Kanbo just now. Try again in a moment.";

export const NOT_ALL = "Something went wrong, so not all of this is up to date. Try again in a moment.";
export const SLOW = "Kanbo is slow to answer just now. What’s new shows up here when it does.";

/** How reading a page again went. "partly": Kanbo answered, but something of it went wrong there. "late": there's no answer yet, and it's still being waited for. */
export type Read = boolean | "partly" | "late";

const wait = (ms: number): Promise<void> => new Promise((r) => { setTimeout(r, ms); });
const offline = (): boolean => navigator.onLine === false;
const choosing = (): boolean => { const s = window.getSelection?.(); return !!s && !s.isCollapsed; };

/** Nothing else wants a finger that lands here. */
function free(e: TouchEvent, page: HTMLElement): boolean {
  const on = e.target;
  if (e.touches.length !== 1 || !(on instanceof Element) || !on.closest("#main") || open.length || choosing()) return false;
  if (isEditableTarget(on) || isEditableTarget(document.activeElement) || (window.visualViewport?.scale ?? 1) > 1.01) return false;
  for (let el: Element | null = on; el; el = el.parentElement) {
    if (el.scrollTop > 0 || /none|^pan-x$/.test(getComputedStyle(el).touchAction ?? "")) return false;   // (a list that isn't at its top; a handle, or something that's drawn on)
    if (el === page) return true;
  }
  return false;
}

/** The arrow. It lies over the page, so nothing in the page moves. */
function arrow() {
  const el = document.createElement("div");
  el.className = "kpull"; el.setAttribute("aria-hidden", "true");
  el.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-3-6.7M21 4v5h-5"/></svg>';
  document.body.append(el);
  const svg = el.firstElementChild as SVGElement;
  return {
    /** `way`: 1 is where it catches */
    at(way: number, caught: boolean) {
      el.style.translate = `-50% ${Math.round(Math.min(way, 1.25) * DOWN)}px`; el.style.opacity = String(Math.min(1, way * 2));
      svg.style.rotate = `${Math.round(way * 270)}deg`; el.toggleAttribute("data-on", caught);
    },
    turn() { el.style.translate = `-50% ${DOWN}px`; el.style.opacity = "1"; el.dataset.busy = ""; },
    go() { el.dataset.gone = ""; el.style.opacity = "0"; window.setTimeout(() => el.remove(), GONE_MS); },
  };
}

/** `refresh` reads the page again, and says how that went; null on a page that has nothing to read. `tell` shows a line of words. */
export function usePullToRefresh(page: RefObject<HTMLElement | null>, refresh: (() => Promise<Read>) | null, tell: (words: string) => void): void {
  const now = useRef({ refresh, tell }); now.current = { refresh, tell };
  const on = !!refresh && isNative();
  useEffect(() => {
    const el = page.current;
    if (!on || !el) return;
    let pull: { id: number; x: number; y: number; at: number; drawn: ReturnType<typeof arrow> | null; caught: boolean; felt: boolean; over: AbortController } | null = null;
    let reading: ReturnType<typeof arrow> | null = null;
    const away = new AbortController();
    // (there before it's needed: a screen reader doesn't read a line that arrives together with its words)
    const said = document.createElement("div");
    said.className = "sr-only"; said.setAttribute("role", "status"); document.body.append(said);

    const drop = () => { pull?.drawn?.go(); pull?.over.abort(); pull = null; };
    const start = (e: TouchEvent) => {
      drop();
      if (reading || !free(e, el)) return;
      const t = e.touches[0];
      const on = e.target as Element, over = new AbortController();
      pull = { id: t.identifier, x: t.clientX, y: t.clientY, at: Date.now(), drawn: null, caught: false, felt: false, over };
      // (a row that's taken off the page under the finger still hears of it, and the page doesn't any more)
      for (const type of ["touchmove", "touchend", "touchcancel"]) on.addEventListener(type, () => { if (!el.contains(on)) drop(); }, { passive: true, signal: over.signal });
    };
    const move = (e: TouchEvent) => {
      if (!pull) return;
      const t = Array.from(e.touches).find((x) => x.identifier === pull!.id);
      if (!t || e.touches.length > 1 || open.length) return drop();
      const dx = t.clientX - pull.x, dy = t.clientY - pull.y;
      if (!pull.drawn) {
        if (Math.hypot(dx, dy) < SURE) return;
        // (not ours to hold back: the page is moving already, or somebody else has taken it)
        if (dy < Math.abs(dx) * 1.2 || !e.cancelable || e.defaultPrevented || Date.now() - pull.at > HELD_MS || choosing()) return drop();
        pull.drawn = arrow();
      }
      if (e.cancelable) e.preventDefault();
      pull.caught = dy >= FAR;
      if (pull.caught && !pull.felt) { pull.felt = true; haptic(10); }
      pull.drawn.at(Math.max(0, dy) / FAR, pull.caught);
    };
    const end = (e: TouchEvent) => {
      if (!pull || Array.from(e.touches).some((t) => t.identifier === pull!.id)) return;
      if (e.type === "touchend" && pull.drawn && pull.caught) { const { drawn, over } = pull; over.abort(); pull = null; void read(drawn); } else drop();
    };
    const read = async (drawn: ReturnType<typeof arrow>) => {
      const { refresh: again } = now.current;
      if (!again) { drawn.go(); return; }
      if (offline()) { drawn.go(); now.current.tell(OFFLINE); return; }
      reading = drawn; said.textContent = ""; drawn.turn();
      const least = wait(LEAST_MS), ok = await Promise.race([again().catch(() => false), wait(MOST_MS).then((): Read => "late")]);
      await least;
      if (away.signal.aborted) return;
      reading = null; drawn.go();
      if (ok === true) said.textContent = UPDATED; else now.current.tell(offline() ? OFFLINE : ok === "partly" ? NOT_ALL : ok === "late" ? SLOW : NO_ANSWER);
    };
    el.addEventListener("touchstart", start, { passive: true });
    el.addEventListener("touchmove", move, { passive: false });
    el.addEventListener("touchend", end); el.addEventListener("touchcancel", end);
    return () => {
      away.abort(); drop(); reading?.go(); said.remove();   // (another page: what was being read for the last one is nobody's news here)
      el.removeEventListener("touchstart", start); el.removeEventListener("touchmove", move);
      el.removeEventListener("touchend", end); el.removeEventListener("touchcancel", end);
    };
  }, [on, page]);
}
