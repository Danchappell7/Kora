/* KANBO — Calendar: on a phone what's opened comes from below, and so do Kanbo's messages. They lie above that sheet's own buttons, and never
   over the field somebody is typing in: then they're at the top of the screen. (cal.css has the two places) */
import { useLayoutEffect, type RefObject } from "react";
import { inField } from "./held";

const GAP = 8;
/** how much of a field lies under something this tall, from there on */
const under = (f: { top: number; bottom: number }, from: number, tall: number) => Math.max(0, Math.min(f.bottom + GAP, from + tall) - Math.max(f.top - GAP, from));
/** Where the messages go: so far from the bottom of the window, or up at the top. seen: what the keyboard leaves of it */
export function placeFor(o: { tall: number; window: number; /** what a phone keeps at the top for its clock */ notch?: number; seen: { top: number; bottom: number }; foot: number; field: { top: number; bottom: number } | null }): { up: boolean; at: number } {
  const low = Math.min(o.foot, o.seen.bottom) - GAP - o.tall, high = Math.max(o.seen.top, o.notch ?? 0) + GAP;
  const up = !!o.field && under(o.field, high, o.tall) < under(o.field, low, o.tall);
  return up ? { up, at: high } : { up, at: o.window - low - o.tall };
}

export function useClear(box: RefObject<HTMLElement>): void {
  useLayoutEffect(() => {
    const own = box.current?.closest<HTMLElement>(".ksheet"), page = document.documentElement, view = window.visualViewport; if (!own) return;
    let frame = 0;
    const look = () => {
      frame = 0;
      const said = document.querySelector<HTMLElement>(".ktoasts"), sheet = [...document.querySelectorAll<HTMLElement>(".ksheet[aria-modal]")].pop() ?? own; if (!said) return;   // (a question over it has buttons of its own)
      const top = view?.offsetTop ?? 0, { up, at } = placeFor({ tall: said.offsetHeight, window: window.innerHeight, notch: parseFloat(getComputedStyle(page).getPropertyValue("--kcp-notch")) || 0, seen: { top, bottom: top + (view?.height ?? window.innerHeight) }, foot: (sheet.querySelector(".ksheet-foot") ?? sheet).getBoundingClientRect()[sheet.querySelector(".ksheet-foot") ? "top" : "bottom"], field: inField() ? document.activeElement!.getBoundingClientRect() : null });
      page.dataset.kcpSaid = up ? "up" : "low"; page.style.setProperty("--kcp-said", `${Math.round(at)}px`);
    };
    const soon = () => { if (!frame) frame = requestAnimationFrame(look); };
    const sizes = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(soon), foots = new MutationObserver(soon), said = document.querySelector(".ktoasts");
    look(); sizes?.observe(own); if (said) { sizes?.observe(said); foots.observe(said, { childList: true }); } foots.observe(own, { childList: true, subtree: true });
    document.addEventListener("focusin", soon); document.addEventListener("focusout", soon); own.addEventListener("scroll", soon, true); own.addEventListener("animationend", soon); view?.addEventListener("resize", soon); view?.addEventListener("scroll", soon);
    return () => {
      cancelAnimationFrame(frame); sizes?.disconnect(); foots.disconnect(); delete page.dataset.kcpSaid; page.style.removeProperty("--kcp-said");
      document.removeEventListener("focusin", soon); document.removeEventListener("focusout", soon); own.removeEventListener("scroll", soon, true); own.removeEventListener("animationend", soon); view?.removeEventListener("resize", soon); view?.removeEventListener("scroll", soon);
    };
  }, [box]);
}
