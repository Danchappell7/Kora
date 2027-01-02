/* KANBO — Calendar: where what's chosen is shown: a column beside the days, over them on a smaller screen (never over the day it's about), or
   from below on a phone. */
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import type { CalPrefs } from "../../../lib/cal/prefs";
import { Sheet } from "../../primitives";
import { useClear } from "./clear";
import type { Place } from "./fit";
import { useKeepsFocus } from "./held";

/** the day it's about is among the last ones, or in the middle (the hours are at the left): the panel goes over the first. A list has its
 *  words at the left, so there it never does */
export function fromLeft(day: string | undefined, days: string[], view: CalPrefs["view"] = "days"): boolean {
  const i = day ? days.indexOf(day) : -1;
  return view === "list" || i < 0 ? false : view === "month" ? i % 7 > 3 : days.length > 1 && i >= Math.floor(days.length / 2);
}

/** Closed from the keyboard: the focus goes back to what it was opened from, instead of to the top of the page */
function useBack(box: RefObject<HTMLElement>, about?: string) {
  const [from] = useState(() => document.activeElement);
  useLayoutEffect(() => () => {
    if (!box.current?.contains(document.activeElement)) return;
    queueMicrotask(() => {
      const at = document.activeElement; if (at && at !== document.body) return;
      const back = from && from !== document.body && from.isConnected ? from : [...document.querySelectorAll("[data-block]")].find((x) => about && x.getAttribute("data-block") === about)?.querySelector(".kcb-open");
      if (back instanceof HTMLElement) back.focus({ preventScroll: true });
    });
  }, [box, from, about]);
}
/** Esc in a field leaves the field; the next one closes the panel */
const leaveField = (e: KeyboardEvent<HTMLElement>) => { if (e.key === "Escape" && !e.nativeEvent.isComposing && e.target instanceof HTMLElement && e.currentTarget.contains(e.target) && e.target.matches("input, textarea")) { e.preventDefault(); e.stopPropagation(); e.currentTarget.focus({ preventScroll: true }); } };

export function Frame(p: FrameProps) { return p.place === "sheet" ? <Below {...p} /> : <Side {...p} />; }
// (the focus goes to the sheet, not to its first button: that's Delete)
function Below({ label, onClose, foot, children, initialFocus }: FrameProps) {
  const box = useRef<HTMLDivElement>(null); useKeepsFocus(box); useClear(box);
  return <Sheet open onClose={onClose} side="bottom" label={label} footer={foot} initialFocus={initialFocus ?? box}><div ref={box} tabIndex={-1} className="kcp-sheet kcp-detail">{children}</div></Sheet>;
}
interface FrameProps { place: Place; label: string; onClose(): void; foot?: ReactNode; children: ReactNode; left?: boolean; initialFocus?: RefObject<HTMLElement>; /** the block it's about */ about?: string }
function Side({ place, label, foot, children, left, about }: FrameProps) {
  const box = useRef<HTMLElement>(null); useBack(box, about); useKeepsFocus(box);
  return <aside ref={box} tabIndex={-1} onKeyDown={leaveField} className="kcal-detail kcp-panel" data-over={place === "over" || undefined} data-instead={place === "instead" || undefined} data-left={(place === "over" && left) || undefined} aria-label={label}><div className="kcp-detail">{children}</div>{foot && <div className="kcp-foot">{foot}</div>}</aside>;
}
