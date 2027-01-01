/* ============================================================
   KANBO: on a phone, Back (or a swipe back) closes what's open over the
   page, newest first, and only then leaves the page. Everything open has
   a step of its own in the browser's history, at the page's address.
   Closed any other way, its step is taken out again, so no press of Back
   ever does nothing.

   Off until it's turned on: by the CRM on a phone, and by the rest of Kanbo
   in the iPhone and Android app. Anywhere else nothing here touches the
   history. (What's open is kept by lib/backCloses.ts.)
   ============================================================ */
import { onOpenChange, open } from "./backCloses";

const KEY = "kanboOver";
/** What a step says about itself: which page it belongs to, and how many things deep it is (the page's own step is 0). */
interface Step { page: string; deep: number }
const stepOf = (state: unknown): Step | null => {
  const s = (state as Record<string, unknown> | null)?.[KEY] as Step | undefined;
  return s && typeof s.page === "string" && typeof s.deep === "number" ? s : null;
};
const now = () => stepOf(window.history.state);
const address = () => window.location.pathname + window.location.search + window.location.hash;

let on = false, armed = false;
let at: { step: Step | null; href: string } = { step: null, href: "" };      // where we are, as it was last left
let going = 0;                                                               // a step back of our own that the browser hasn't answered yet
let due = 0;
const later: (() => void)[] = [];
let leaving: (() => void) | null = null;                                     // this page is on its way out (leaveFresh): this begins the load, again if need be

const note = () => { at = { step: now(), href: address() }; };
/** Soon, not at once: one thing often closes as the next one opens, and then there's nothing to change. */
function soon(ms = 0) {
  if (!armed) return;
  window.clearTimeout(due);
  due = window.setTimeout(level, ms);
}

onOpenChange(soon);

/** As many steps as there are things open: with fewer Back would leave the page, with more it would do nothing. */
function level() {
  due = 0;
  if (going) return;                                                         // (it comes round again when that's done)
  const want = on ? open.length : 0, step = now();
  let deep = step?.deep ?? 0;
  if (deep > want) { stepBack(deep - want); return; }
  if (deep < want) {
    const page = step?.page ?? `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    if (!deep) window.history.replaceState({ ...(window.history.state as object | null), ...remembers(), [KEY]: { page, deep: 0 } }, "");
    while (deep < want) window.history.pushState({ ...remembers(), [KEY]: { page, deep: ++deep } }, "");
  }
  note();
}

function stepBack(n: number) {
  note();
  going = window.setTimeout(() => {
    // there was nothing to go back to (a browser that lets go of old steps): this one is the page's own from now on
    going = 0;
    const { [KEY]: _, ...rest } = (window.history.state ?? {}) as Record<string, unknown>;
    window.history.replaceState(rest, "");
    settled();
  }, 1000);
  window.history.go(-n);
}
function settled() { note(); for (const fn of later.splice(0)) fn(); soon(); }

function onPop(e: PopStateEvent) {
  const own = going !== 0;
  if (leaving && !own) { leaving(); return; }                                // (a step that came later than we waited for it)
  if (!on && !own) return;
  window.clearTimeout(going); going = 0;
  const from = at, step = now();
  if (from.step && step?.page === from.step.page) {
    // still the same page, so it keeps the address it has now, not the one it had when this step was made
    if (address() !== from.href) window.history.replaceState(window.history.state, "", from.href);
    e.stopImmediatePropagation();                                            // and nobody else has gone anywhere
  }
  if (own || open.length <= (step?.deep ?? 0)) settled(); else shut(step?.deep ?? 0);
}

/** Someone pressed Back: what's open deeper than where they are now closes, just as its own Close would. It may ask first, or
 *  not be ready to go: then it's given its step back. */
function shut(deep: number) {
  note();
  // what's being typed counts as finished first, as it does when a finger lands on Close
  (document.activeElement as HTMLElement | null)?.blur?.();
  window.setTimeout(() => { for (const x of open.slice(deep).reverse()) x.close(); soon(250); }, 0);
}

/** Turned on by the area on the screen, while it's on a phone's. Either way it clears a step that a reload, or a trip to Kanbo and back, left behind. */
export function backCloses(yes: boolean): void {
  if (leaving) return;                                                       // (the app goes off the screen as the page leaves)
  on = yes;
  if (!armed) {
    if (!yes && !now()) return;
    armed = true;
    window.addEventListener("popstate", onPop, true);                        // first, before anything that reads the address
  }
  note(); soon();
}

/** The page is about to load afresh: no more steps from here on. Going back one makes the browser forget the load it had begun, and after
 *  signing out from a menu (which closes as they go) the page stayed, and let nobody sign in. Whatever makes it forget, a page that still
 *  stands begins the load again: after a step back at once, otherwise a little later each time, as a slow connection needs its time. */
export function leaveFresh(go: () => void): void {
  armed = false; window.clearTimeout(due); leaving = go;
  let wait = 5_000;
  const load = () => { if (leaving !== go) return; go(); window.setTimeout(load, wait); wait *= 2; };
  if (!afterStep(load)) load();
}
export function __stayForTests(): void { leaving = null; }

/* ---- for whatever writes the page's address ---- */
/** What a page's step says besides: Kanbo's own pages keep how far down they were. */
let remembers: () => object = () => ({});
export function pageRemembers(what: () => object): void { remembers = what; }
/** Is this step something open over a page? Then a page opened from it takes its place, and Back goes to the page it was over. */
export const overPage = (): boolean => (now()?.deep ?? 0) > 0;
/** Is the browser going back a step of ours, with nobody leaving anything? */
export const ownStep = (): boolean => going !== 0;
/** The browser is on its way back a step of ours: whatever goes somewhere waits for it (true), or it would be undone. */
export function afterStep(fn: () => void): boolean { if (going) later.push(fn); return going !== 0; }
/** The address has just changed. */
export function moved(): void { if (armed) { note(); soon(); } }
