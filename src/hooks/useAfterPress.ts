/* For something that closes when the focus leaves it, with a list below it. Pressing a row takes the focus first: closed at that moment, the list
   moves up under the finger, and the press meets another row or none. So it closes once the press is over. */
import { useCallback, useEffect, useRef } from "react";

const OVER = ["mouseup", "dragend", "keydown"] as const;

/** Call it with what's to be done: at once, or after the click that's on its way. (Not when that click has taken the page away: what's to be kept
 *  on leaving is the page's own business.) */
export function useAfterPress(): (then: () => void) => void {
  const pressed = useRef(false), here = useRef(true);
  useEffect(() => {
    here.current = true;
    // (the mouse's own events: after a finger they come last, and the focus moves with them)
    const down = () => { pressed.current = true; }, over = () => { pressed.current = false; };
    window.addEventListener("mousedown", down, true);
    for (const e of OVER) window.addEventListener(e, over, true);
    return () => { here.current = false; window.removeEventListener("mousedown", down, true); for (const e of OVER) window.removeEventListener(e, over, true); };
  }, []);
  return useCallback((then) => {
    if (!pressed.current) { then(); return; }
    const once = () => { for (const e of OVER) window.removeEventListener(e, once, true); setTimeout(() => { if (here.current) then(); }, 0); };
    for (const e of OVER) window.addEventListener(e, once, true);
  }, []);
}
