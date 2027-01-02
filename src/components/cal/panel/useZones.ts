/* ============================================================
   KANBO — Calendar: which zone the days are in, and which one they
   are looked at in. They're in the computer's, unless somebody keeps
   another; looking through one is for now, and gone after a reload.
   ============================================================ */
import { useCallback, useEffect, useRef, useState, type MutableRefObject } from "react";
import { localZone } from "../../../lib/cal/days";
import type { CalPrefs } from "../../../lib/cal/prefs";
import { sameClock } from "../../../lib/cal/zones";

export interface ZoneWays {
  /** the zone their days are in: tasks have their times by this clock, and so does everything outside this page */
  home: string;
  /** the one they're looked at in for now */
  look: string | null;
  /** null, or home: back to their own */
  to(zone: string | null): void;
  /** the computer's own zone */
  computer: string;
  /** the one it was in last time, if it's another one now and that hasn't been said yet */
  moved: string | null;
  /** keep the days in the zone before; or leave them in the computer's. null: whatever the computer's is */
  keep(zone: string | null): void;
  /** it's been read */
  ok(): void;
  /** the list of zones, to look through one */
  ask(): void;
}

/** `turn` hears of it first: what's on the page by day and minute goes along with its moment */
export function useZones(prefs: CalPrefs, onPrefs: (p: Partial<CalPrefs>) => void, turn: MutableRefObject<(from: string, to: string) => void>, ask: () => void): ZoneWays & { zone: string } {
  const [computer, setComputer] = useState(localZone), [look, setLook] = useState<string | null>(null), [moved, setMoved] = useState<string | null>(null);
  const home = prefs.home ?? computer, zone = look ?? home, latest = useRef({ computer, home, zone, look }); latest.current = { computer, home, zone, look };
  useEffect(() => {
    // (somebody lands somewhere else with the page still open)
    const see = () => { const is = localZone(), was = latest.current; if (is === was.computer) return; if (!was.look && was.home === was.computer) turn.current(was.zone, is); setComputer(is); };
    const t = setInterval(see, 30_000), back = () => { if (document.visibilityState === "visible") see(); };
    document.addEventListener("visibilitychange", back);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", back); };
  }, [turn]);
  const { seenZone, home: kept } = prefs;
  useEffect(() => {
    if (seenZone === computer) return;
    onPrefs({ seenZone: computer, ...(kept === computer && { home: null }) });
    if (seenZone && !kept && !sameClock(seenZone, computer, Date.now())) setMoved(seenZone);
  }, [computer, kept, seenZone, onPrefs]);
  const to = useCallback((z: string | null) => { const was = latest.current, next = z === was.home ? null : z; turn.current(was.zone, next ?? was.home); setLook(next); }, [turn]);
  const keep = useCallback((z: string | null) => { const was = latest.current, next = z ?? was.computer; if (!was.look) turn.current(was.zone, next); else if (was.look === next) setLook(null); onPrefs({ home: next === was.computer ? null : next }); setMoved(null); }, [onPrefs, turn]);
  return { home, zone, look: look === home ? null : look, to, computer, moved, keep, ok: useCallback(() => setMoved(null), []), ask };
}
