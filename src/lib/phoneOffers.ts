/* ============================================================
   KANBO — what the phone app offers by itself, on Today: notices,
   once there's something to ring for, and later the widget. Each of
   them once: whatever somebody answers is the last of it (Settings
   keeps both), and never the two on one visit.

   What's been offered is kept on this phone, for each person who signs
   in here; an answer is also in their own record (profiles.onboarding,
   `phone`), so a second phone doesn't offer the widget again. Notices
   are every phone's own, so each one may ask about those.
   The cards are components/phone/PhoneOffers.tsx.
   ============================================================ */
import { useEffect, useState } from "react";
import { isNative, phone } from "./native";
import { visits } from "./whileAway";
import type { Task } from "../data/types";

export type OfferId = "notices" | "widget";
/** `visit`: on which it was shown (0: never, it was settled some other way) */
interface Offered { visit: number; answer?: "yes" | "no" }
export interface Offers { /** the first visit of this person's on this phone */ from: number; notices?: Offered; widget?: Offered }

/** Nothing in the first moments of a visit. */
export const SETTLE_MS = 10_000;
/** On the screen this long, it has been offered: one that somebody only saw a corner of comes back another time. */
export const SEEN_MS = 8_000;

const key = (me: string) => `kanbo-offers:${me}`;
/** What a phone without any room left couldn't write down: it holds at least until Kanbo is shut. */
const unwritten = new Map<string, Offers>();
const save = (me: string, o: Offers): void => { try { localStorage.setItem(key(me), JSON.stringify(o)); unwritten.delete(me); } catch { unwritten.set(me, o); } };
export function offersOf(me: string): Offers {
  const had = unwritten.get(me);
  if (had) return had;
  try { const o = JSON.parse(localStorage.getItem(key(me)) ?? "null") as Offers | null; if (typeof o?.from === "number") return o; } catch { /* unreadable: it starts again */ }
  const first: Offers = { from: visits() };
  save(me, first);
  return first;
}
export const offered = (me: string, id: OfferId, how: Offered): void => save(me, { ...offersOf(me), [id]: how });
/** Signing out switches this phone's notices off. Somebody who had wanted them is asked again when they're back; a no stays a no. */
export function offersAfterSignOut(me: string): void {
  const o = offersOf(me);
  if (o.notices?.answer === "yes") save(me, { ...o, notices: undefined });
}

/** May this one be on the page now? Not answered, not from a visit before, and not the second on this one. */
export function mayOffer(id: OfferId, o: Offers, visit: number): boolean {
  const mine = o[id], other = o[id === "notices" ? "widget" : "notices"];
  return mine ? mine.visit === visit && !mine.answer : other?.visit !== visit;
}

/** Something to ring for: a task with a time, or one somebody gave them. */
export const ringsFor = (tasks: Task[], me: string): boolean =>
  tasks.some((t) => t.assigneeId === me && t.status !== "done" && !t.archivedAt && (!!t.dueTime || (!!t.createdBy && t.createdBy !== me)));
/** A day worth having on the Home Screen: the second visit, or three tasks of their own. */
export const dayIsTheirs = (tasks: Task[], me: string, o: Offers, visit: number): boolean =>
  visit > o.from || tasks.filter((t) => t.assigneeId === me && (!t.createdBy || t.createdBy === me)).length >= 3;

/* ---------------- the Home Screen ---------------- */

/** `add`: the phone can put the widget there itself (Android). `there`: it is there. */
export interface HomeScreen { add: boolean; there: boolean }
/** null until the phone has answered, and on the website. Asked again whenever they come back to Kanbo: it may have been put there since. */
export function useHomeScreen(): HomeScreen | null {
  const [home, setHome] = useState<HomeScreen | null>(null);
  useEffect(() => {
    if (!isNative()) return;
    let on = true;
    const look = () => { if (document.visibilityState !== "hidden") phone("Kanbo", "offers").catch(() => ({} as Record<string, unknown>)).then((c) => { if (on) setHome((was) => { const now = { add: c.widget === true, there: c.there === true }; return was?.add === now.add && was.there === now.there ? was : now; }); }); };
    look();
    document.addEventListener("visibilitychange", look);
    return () => { on = false; document.removeEventListener("visibilitychange", look); };
  }, []);
  return home;
}
/** The phone asks them where to put it. False: it can't, so they're told how. */
export const putOnHomeScreen = async (home: HomeScreen | null): Promise<boolean> => !!home?.add && (await phone("Kanbo", "widget").catch(() => null))?.asked === true;
