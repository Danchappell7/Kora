/* ============================================================
   KANBO — Calendar: the one that's open is the one the keys act on.
   An event is opened by pressing its block, which then has the focus;
   but also from the command menu, a reminder, a link, "What's next",
   or because it was just made. Then the focus goes to its own block,
   or, where it has none on the screen, leaves the block that had it:
   Delete would be for that one.
   ============================================================ */
import { useCallback, useEffect, useRef } from "react";
import { blockAt, OVER, TYPING } from "./keys";
import { showBar } from "./grid/useBlockKeys";

const blockOf = (id: string) => [...document.querySelectorAll<HTMLElement>(".kcal-body [data-block]")].find((x) => (x.dataset.id ?? x.dataset.block) === id && !x.closest("[aria-hidden='true']"))?.querySelector<HTMLElement>(".kcb-open:not([aria-hidden])");
const leave = (at: Element | null) => { if (at instanceof HTMLElement && at !== document.body) at.blur(); };

/** how long its block may take to be there: one that was just made has to come back from its calendar */
const WAIT_MS = 4000;
export function useOpened(selected: ReadonlySet<string>) {
  const next = useRef<{ id: string; middle?: boolean; till: number; /** it's open, and nothing had a block for it yet */ open?: true } | null>(null);
  /** any other block that has the focus lets go of it */
  const letGo = useCallback((id: string) => { const on = blockAt(document.activeElement); if (on && on !== id) leave(document.activeElement); }, []);
  /** this one is being opened from somewhere else. middle: it's brought to the middle of the page too */
  const come = useCallback((id: string, middle?: boolean) => { letGo(id); next.current = { id, middle, till: Date.now() + WAIT_MS }; }, [letGo]);
  useEffect(() => {
    const n = next.current; if (!n) return;
    const at = document.activeElement, on = selected.has(n.id);
    // (they've gone on to something else; or they're typing, or it came up in a sheet, which has the focus)
    if (Date.now() > n.till || (n.open && (!on || (at && at !== document.body))) || (on && (at?.closest(TYPING) || document.querySelector(OVER)))) { next.current = null; return; }
    if (!on) return;
    const el = blockOf(n.id);
    if (!el) { n.open = true; leave(at); return; }
    next.current = null;
    // (what's in the head, which stays, would scroll the hours back to midnight)
    if (el.closest(".kcg-head")) { el.focus({ preventScroll: true }); showBar(el); return; }
    if (n.middle) el.scrollIntoView?.({ block: "center", inline: "nearest" });
    el.focus({ preventScroll: !!n.middle });
  }); // (every time: its days arrive in their own time)
  return { come, letGo };
}
