/* KANBO — Calendar panels: the focus stays where somebody is. The page's keys are single letters, and Backspace deletes what's chosen: words
   meant for a box that has gone would be taken for those. */
import { useLayoutEffect, type RefObject } from "react";

const BOX = ".kcal-detail, .kcp-sheet", FIELD = "textarea, input:not([type=checkbox])";
/** somebody is in a field of the panel */
export const inField = (): boolean => { const el = document.activeElement; return !!el?.matches(FIELD) && !!el.closest(BOX); };

/** the field somebody is in, with what's in it (a time or a name half typed is only there) */
export interface Held { label: string; text: string; from: number | null; to: number | null }
export function held(): Held | null {
  const el = document.activeElement; if (!inField() || !(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) return null;
  return { label: el.getAttribute("aria-label") ?? "", text: el.value, from: el.selectionStart, to: el.selectionEnd };
}
/** what's in these is in the form too, letter by letter, and comes with that (a title without the words that set its time) */
const IN_FORM = ["Title", "Place", "Notes"];
/** somebody has gone on in a field since then */
export const wentOn = (then: Held | null, now: Held | null): boolean => !!now && (now.label !== then?.label || now.text !== then.text);
/** the same field in the panel that has come in its place, as it was. Null: it hasn't got one */
export function takeUp(h: Held): HTMLElement | null {
  const box = document.querySelector(BOX), el = [...(box?.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(FIELD) ?? [])].find((x) => x.getAttribute("aria-label") === h.label); if (!el) return null;
  el.focus({ preventScroll: true });
  if (el.value !== h.text && !IN_FORM.includes(h.label)) {
    // (as if it had been typed there: React hears of it)
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el) as object, "value")?.set?.call(el, h.text); el.dispatchEvent(new Event("input", { bubbles: true }));
  }
  try { el.setSelectionRange(h.from, h.to); } catch { /* a phone's own time has no such thing */ }
  return el;
}

/** What had the focus in this panel has gone from it (Save once it's saved, Discard, a call taken off): the panel has it now, not the page */
export function useKeepsFocus(box: RefObject<HTMLElement>): void {
  useLayoutEffect(() => {
    const el = box.current, whole = el?.closest<HTMLElement>(".ksheet") ?? el; if (!el || !whole) return;
    let last: Element | null = whole.contains(document.activeElement) ? document.activeElement : null;
    const on = (e: FocusEvent) => { last = e.target instanceof Element ? e.target : null; };
    const look = new MutationObserver(() => { if (last && !last.isConnected && el.isConnected && (!document.activeElement || document.activeElement === document.body)) { last = null; el.focus({ preventScroll: true }); } });
    whole.addEventListener("focusin", on); look.observe(whole, { childList: true, subtree: true });
    return () => { whole.removeEventListener("focusin", on); look.disconnect(); };
  }, [box]);
}
