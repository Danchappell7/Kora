/* ============================================================
   KANBO — before a meeting, the website says so. This is the part
   that's there from the start, and it's small: who is signed in, what
   there is to show, and forgetting all of it when they sign out. The
   rules are in lib/soonRules.ts, the clock in lib/soonClock.ts, the card
   in components/SoonCard.tsx: those come a moment later, on their own.
   The phone app has its own way (lib/beforeMeeting.ts): in there none
   of this runs.
   ============================================================ */
import { useSyncExternalStore } from "react";
import { chunk, whenIdle } from "./lazyLoad";
import { isNative } from "./native";
import type { CalendarRead } from "../data/types";
import type { SoonMeeting } from "./soonRules";

/** In this browser's storage, by person: the next day's meetings as last read, and what has been said of them. `kanbo-soon-tabs:` is lib/soonTabs.ts'.
 *  (The first has words in it. It's named so that a page of Kanbo from before all this clears it too when they sign out in it: PER_ACCOUNT_PREFIXES
 *  in auth/localData.ts.) */
export const KEPT = "kanbo-filters:soon:", SAID = "kanbo-soon-said:", TABS = "kanbo-soon-tabs:";
/** What a notice of ours says it is, so that those and no others can be taken away again. */
export const MEETING = "meeting";
/** Something about it has changed in this tab: what they chose in Settings. */
export const SOON_CHANGED = "kanbo:soon";

export type CalendarsGot = CalendarRead | null;
/** `line`: what's next, for the sidebar. `cards`: what this tab shows now, and the time it was worked out for. */
export interface Shown { line: string | null; cards: SoonMeeting[]; now: number }

const NOTHING: Shown = { line: null, cards: [], now: 0 };
let shown = NOTHING, owner: string | null = null, got: { uid: string; got: CalendarsGot } | null = null;
let clock: { read(got: CalendarsGot): void; stop(): void } | null = null, open: ((path: string) => void) | null = null;
const listening = new Set<() => void>();
const listen = (f: () => void) => { listening.add(f); return () => { listening.delete(f); }; };
export function show(s: Shown | null): void {
  const to = s ?? NOTHING;
  if (to.line === shown.line && !to.cards.length && !shown.cards.length) return;
  shown = to; listening.forEach((f) => f());
}
export const useSoonLine = (): string | null => useSyncExternalStore(listen, () => shown.line);
export const useSoon = (): Shown => useSyncExternalStore(listen, () => shown);
export const soonOwner = (): string | null => owner;

/** the clock and the card, together: whoever has a card to show has its code */
export const soonChunk = chunk(() => import("../components/SoonCard"));

/** While somebody is signed in. Returns the end of it. */
export function keepSoon(uid: string | null): () => void {
  owner = uid;
  if (!uid || isNative()) return () => {};
  let over = false, again: ReturnType<typeof setTimeout> | undefined;
  const start = () => { soonChunk().then((m) => {
    if (over) return;
    clock = m.watchSoon(uid);
    if (got?.uid === uid) clock.read(got.got);
    got = null;
  }, () => { if (!over) again = setTimeout(start, 60_000); }); };   // (no connection: in a minute)
  const cancel = whenIdle(start);
  return () => { over = true; cancel(); clearTimeout(again); clock?.stop(); clock = null; show(null); if (owner === uid) owner = null; };
}

/** The calendars have been read for this person anyway (App.tsx): then nobody has to read them again for this. null: they have none. */
export function calendarsRead(uid: string | null, now: CalendarsGot): void {
  if (!uid || isNative()) return;
  if (clock && owner === uid) clock.read(now); else got = { uid, got: now };
}

/** Nothing stays of what anybody's meetings are called, in the page, in the browser or among the computer's notices. (`but`: whoever is here now keeps theirs.) */
export function forgetSoon(but?: string): void {
  if (got?.uid !== but) got = null;
  if (isNative()) return;
  try { for (const k of Object.keys(localStorage)) if ([KEPT, SAID, TABS].some((p) => k.startsWith(p) && k !== p + but)) localStorage.removeItem(k); } catch { /* nothing was kept either */ }
  // (an older browser's notices can't be listed: those go by themselves)
  void Promise.resolve().then(async () => {
    const reg = await navigator.serviceWorker?.getRegistration?.("/");
    for (const n of (await reg?.getNotifications?.()) ?? []) { const d = n.data as { kind?: string; of?: string } | null; if (d?.kind === MEETING && d.of !== but) n.close(); }
  }).catch(() => {});
}

/** Kanbo's pages are open and can go to an address in place. Returns the end of it. */
export function opensSoon(f: (path: string) => void): () => void { open = f; return () => { if (open === f) open = null; }; }
/** null: it's the CRM that's open, or nothing yet */
export const openerOf = (): ((path: string) => void) | null => open;

export function __resetSoonForTests(): void { clock?.stop(); shown = NOTHING; owner = null; got = null; clock = null; open = null; listening.clear(); }
