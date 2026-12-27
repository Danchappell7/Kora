/* ============================================================
   KANBO CRM: how the keyboard gets about between the rows, the bar for
   ticked rows under them and the record open beside them.

   A table is one stop for Tab, and so is a board's card with what's on it.
   · Escape, then Tab, leaves a table (it's a cell along until then).
   · With rows ticked, Tab goes to the bar. Escape there comes back.
   · Space opens the record beside, Space again goes into it, and Escape
     there closes it and comes back.
   · F6 goes round them all, ⇧F6 the other way, from wherever you are.
   The help on the table and the board, and the list under "?", say so.
   ============================================================ */

/** the one cell, heading or card that Tab stops at */
const STOP = '.kct-cell[tabindex="0"],.kct-grid button[tabindex="0"],.kct-card[tabindex="0"]';
const BAR = ".kct-bulk", PANEL = ".kcr-peek";

const to = (el: HTMLElement | null | undefined): boolean => { el?.focus({ preventScroll: true }); return !!el; };
/** Is this on the row you're on, or something on its card? */
export const onRow = (el: Element | null): boolean => !!el?.closest(STOP);
/** the bar's buttons, but not the ones a narrow page leaves out */
export const barButtons = (bar: Element): HTMLElement[] => Array.from(bar.querySelectorAll<HTMLElement>("button:not(:disabled)")).filter((b) => getComputedStyle(b).display !== "none");

/** From somewhere among the rows to the bar for the ticked ones. False when there's no bar. */
export const ontoBar = (from: Element | null): boolean => { const bar = from?.closest(".kct-main")?.querySelector(BAR); return !!bar && to(barButtons(bar)[0]); };
/** From the bar back to the row you were on. */
export const ontoRows = (from: Element | null): boolean => to(from?.closest(".kct-main")?.querySelector<HTMLElement>(STOP));
/** Into the record open beside: the panel itself, so J and K work at once and Tab goes on to what's in it. False when there's none. */
export const intoPanel = (): boolean => to(document.querySelector<HTMLElement>(PANEL));

/** F6. False when there's nowhere else to go, and the key is the browser's. */
export function nextPart(back: boolean): boolean {
  const page = document.getElementById("main"), at = document.activeElement;
  if (!page) return false;
  const parts = [page, page.querySelector<HTMLElement>(BAR), document.querySelector<HTMLElement>(PANEL)].filter((x): x is HTMLElement => !!x);
  if (parts.length < 2) return false;
  const on = parts.reduce((found, x, i) => (x.contains(at) ? i : found), -1);      // (the bar is on the page: the last one that fits is where you are)
  const next = on < 0 ? page : parts[(on + (back ? parts.length - 1 : 1)) % parts.length];
  return to(next === page ? page.querySelector<HTMLElement>(STOP) ?? page : next.matches(BAR) ? barButtons(next)[0] : next);
}
