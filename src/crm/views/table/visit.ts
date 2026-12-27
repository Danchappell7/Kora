/* ============================================================
   KANBO CRM tables: where you were, given back with Back. The words in
   Find and the cell or card you were on are kept for that one step of
   the browser's history: Back and Forward find them again, and opening
   the table afresh doesn't. Nothing is written down, so a reload (or
   somebody else signing in) starts clean.
   ============================================================ */
import { useEffect, useRef } from "react";

const KEY = "kanboVisit";
const left = new Map<string, unknown>();
const visit = () => (window.history.state as Record<string, string | undefined> | null)?.[KEY];

/** What was left under this name on this step, when you've come back to it. */
export const leftHere = <T,>(name: string): T | undefined => left.get(`${visit()} ${name}`) as T | undefined;

/** Leaves something here under a name, to be found when you come back. */
export function useLeaveHere(name: string, what: unknown): void {
  // (looked up once, on arrival: what opens over the page on a phone has a step of its own)
  const id = useRef<string>();
  useEffect(() => {
    if (!(id.current ??= visit())) {
      id.current = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
      window.history.replaceState({ ...(window.history.state as object | null), [KEY]: id.current }, "");
    }
    const mine = id.current, at = `${mine} ${name}`;
    left.set(at, what);
    // gone, but still on the same step: something else has taken its place there, so there's nothing to come back to
    return () => { if (visit() === mine) left.delete(at); };
  }, [name, what]);
}

/** Is the keyboard nowhere in particular? (The shell puts it on the page as a whole after a move.) */
export const nowhere = (): boolean => { const at = document.activeElement; return !at || at === document.body || at.id === "main"; };
