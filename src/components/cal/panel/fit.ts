/* ============================================================
   KANBO — Calendar: how much room there is, and so where its panels
   go. Three beside each other where the days still have a column to
   be read in. On a smaller screen what's chosen takes the left one's
   place, which is as wide, so no day moves or is covered; with the
   left one shut it lies over the days it isn't about. On a tablet held
   upright the left one lies over them too; on a phone both come up
   from below.
   ============================================================ */
import { useCallback, useState } from "react";
import { useMediaQuery } from "../../../hooks/useMediaQuery";
import { ONE_PANE, PHONE } from "../../../lib/breakpoints";
import type { CalPrefs } from "../../../lib/cal/prefs";
import { useDesk } from "../booking/desk";

export type Place = "beside" | "over" | "sheet" | /** where the left panel was */ "instead";
export interface Fit {
  side: Place; detail: Place;
  sideOn: boolean; detailOn: boolean;
  /** what's chosen has the left panel's place: that one is there again afterwards */
  covered?: boolean;
  onSide(on: boolean): void; onDetail(on: boolean): void;
}
/** the sidebar (232), two panels (232 and 320) and seven days that can be read */
export const THREE = "(min-width: 1472px)";

export function useFit(prefs: Pick<CalPrefs, "side" | "detail">, onPrefs: (p: Partial<CalPrefs>) => void): Fit {
  const phone = useMediaQuery(PHONE), one = useMediaQuery(ONE_PANE), three = useMediaQuery(THREE);
  // (over the days, a panel is open for now: the next visit begins with the calendar)
  const [sideOver, setSideOver] = useState(false), [detailOver, setDetailOver] = useState(false);
  const side: Place = phone ? "sheet" : one ? "over" : "beside", detail: Place = phone ? "sheet" : three && prefs.detail ? "beside" : "over";
  return {
    side, detail, sideOn: side === "beside" ? prefs.side : sideOver, detailOn: detail === "beside" || detailOver,
    onSide: useCallback((on) => (side === "beside" ? onPrefs({ side: on }) : setSideOver(on)), [side, onPrefs]),
    onDetail: useCallback((on) => { if (three) onPrefs({ detail: on }); if (!three || !on) setDetailOver(on); }, [three, onPrefs]),
  };
}

/** the same, with something open (chosen, or being made). close: lets go of it, which is what asking for the left panel means then */
export function useTaking(fit: Fit, open: boolean, close: () => void, me: string): Fit {
  const desk = useDesk(me).open;   // (the form of a booking link has the right column: what's opened lies over that)
  if (!open || desk || fit.detail !== "over" || fit.side !== "beside" || !fit.sideOn) return fit;
  return { ...fit, detail: "instead", sideOn: false, covered: true, onSide: () => close() };
}
