/* KANBO, in the iPhone and Android app: going away, and coming back.

   A phone may close an app that's out of sight, without a word to it. Half-written comments, a draft not saved yet and the like are kept
   for as long as the "tab" lives (sessionStorage), which in a browser is until somebody closes it. So as the app goes out of sight they're
   put aside, and an app that was closed meanwhile starts with them, and where it was. While it's in sight there is no such copy. Signing
   out may end while it's out of sight, so the copy goes with everything else of theirs, and nothing brings it back for the next person.

   On another day, or after more than four hours, Kanbo opens on Today instead, whether the phone had closed it or not. Never in the middle
   of something: words half written, a window that's open, somebody they've just rung, or whatever else says so (`holdPlace`). */
import { useSyncExternalStore } from "react";
import { open } from "./backCloses";
import { callWaits } from "./rang";

const KEY = "kanbo-app-away", ALIVE = "kanbo-app-alive", SINCE = "kanbo-app-since", VISITS = "kanbo-app-visits";
const WORDS = 7 * 86_400_000, LONG = 4 * 3_600_000, VISIT = 30 * 60_000;
interface Away { at: number; path: string; kept: Record<string, string>; /** how far down the page */ down?: number; /** in the middle of something */ busy?: boolean }

/** Not what's made to last a few minutes, in this one place: a sign-in or a link that's half done. */
const passing = (key: string): boolean => key === ALIVE || /token|oauth|slack/i.test(key);
const read = (): Away | null => { try { const a = JSON.parse(localStorage.getItem(KEY) ?? "null") as Away | null; return typeof a?.at === "number" ? a : null; } catch { return null; } };
const forget = (): void => { try { localStorage.removeItem(KEY); } catch { /* blocked */ } };
const here = (): string => window.location.pathname + window.location.search;

/** Another day, or more than four hours. */
export const longAway = (from: number, to = Date.now()): boolean => to - from > LONG || new Date(from).toDateString() !== new Date(to).toDateString();

/* ---------------- in the middle of something ---------------- */

const TYPED = "textarea, [contenteditable]:not([contenteditable='false']), input:not([type]), input[type=text], input[type=email], input[type=tel], input[type=url], input[type=number], input[type=search]";
/** Words somebody hasn't finished with: in the field they're in, or left in a box for more than a line. */
export function halfWritten(): boolean {
  const at = document.activeElement, words = (e: Element): boolean => !!((e as HTMLTextAreaElement).value ?? e.textContent ?? "").trim();
  return (!!at?.matches(TYPED) && words(at)) || [...document.querySelectorAll("textarea:not([readonly])")].some((t) => words(t) && !t.closest("[inert], [hidden], [aria-hidden=true]"));
}
const holding = new Set<() => boolean>();
/** Something that isn't a window, and that somebody who comes back must find where it was: a call about to be logged, a picture on its way in. */
export function holdPlace(busy: () => boolean): () => void { holding.add(busy); return () => { holding.delete(busy); }; }
/** A window is open (a menu isn't one), or something would be lost or interrupted by going elsewhere. */
export function busyHere(): boolean {
  if (open.some((o) => !o.menu) || halfWritten() || callWaits() || [...holding].some((busy) => busy())) return true;
  const leaving = new Event("beforeunload", { cancelable: true });    // (what isn't saved yet says so here, as it does before a page is closed)
  window.dispatchEvent(leaving);
  return leaving.defaultPrevented;
}

/* ---------------- what's known of this visit ---------------- */

const told = new Set<() => void>();
/** When they were last here: only after a long time away, and until the next one. */
let since: number | null = null;
/** When Kanbo last came to the front. */
let front = Date.now();
export const inFrontSince = (): number => front;
const number = (s: Storage, key: string): number => { try { return Number(s.getItem(key)) || 0; } catch { return 0; } };
/** How many times Kanbo has been opened on this phone: a look at something else for a few minutes isn't the end of one. */
export const visits = (): number => number(localStorage, VISITS);
/** Somebody is here (again), after having left at `at`. */
function came(at: number | null): void {
  front = Date.now();
  const n = visits();
  if (!n || (at !== null && front - at > VISIT)) try { localStorage.setItem(VISITS, String(n + 1)); } catch { /* full, or blocked: it stays one */ }
  if (at !== null && longAway(at)) try { sessionStorage.setItem(SINCE, String(at)); } catch { /* as above */ }
  since = number(sessionStorage, SINCE) || null;
  told.forEach((f) => f());
}
const listen = (f: () => void): (() => void) => { told.add(f); return () => { told.delete(f); }; };
export const useVisits = (): number => useSyncExternalStore(listen, visits, () => 0);
/** For the line above the brief (lib/sinceAway.ts). */
export const useLastHere = (): number | null => useSyncExternalStore(listen, () => since, () => null);
/** Signed out: it was somebody else who was here. Also what was put aside, if they left for the Home Screen while signing out. */
export function forgetLastHere(): void { since = null; forget(); try { sessionStorage.removeItem(SINCE); } catch { /* blocked */ } told.forEach((f) => f()); }
/** One thing is over and done with: not even what was put aside brings it back. */
export function dropKept(key: string): void {
  const was = read();
  if (!was?.kept || !(key in was.kept)) return;
  delete was.kept[key];
  try { localStorage.setItem(KEY, JSON.stringify(was)); } catch { forget(); }
}

/* ---------------- going, and coming back ---------------- */

/** What scrolls: all of Kanbo's page on a phone; in the CRM, and on an iPad, the part below its bars. */
const page = (): HTMLElement | null => { const main = document.getElementById("main"); return main?.scrollTop ? main : main?.parentElement ?? null; };

function putAside(): void {
  try {
    const kept: Record<string, string> = {};
    for (let i = 0; i < sessionStorage.length; i++) { const k = sessionStorage.key(i)!; if (!passing(k)) kept[k] = sessionStorage.getItem(k) ?? ""; }
    localStorage.setItem(KEY, JSON.stringify({ at: Date.now(), path: here(), kept, down: page()?.scrollTop || undefined, busy: busyHere() || undefined } satisfies Away));
  } catch { /* full, or blocked: as it was before */ }
}

/** Before anything reads the address or what's kept. */
export function backFromAway(): void {
  try {
    const was = read(), reloaded = sessionStorage.getItem(ALIVE) !== null, unseen = document.visibilityState === "hidden";
    sessionStorage.setItem(ALIVE, "1");
    // (started by a button on a notice, or loaded afresh behind somebody's back: nobody is back yet, so it stays put aside until they are)
    if (!unseen) { forget(); came(was?.at ?? null); }
    if (!was) return;
    const { at, path, kept, down, busy } = was, gone = Date.now() - at;
    const today = () => longAway(at) && !busy && !callWaits();          // (somebody they rang from there is asked about there, however long the call was)
    const go = (to: string) => window.history.replaceState({ ...(window.history.state as object | null), kScroll: to === "/" ? 0 : down ?? 0 }, "", to);
    if (reloaded) { if (!unseen && today() && here() === path) go("/"); return; }   // the page loaded afresh, in an app that's been open all along
    if (!(gone >= 0 && gone < WORDS)) return;
    for (const [k, v] of Object.entries(kept)) if (sessionStorage.getItem(k) === null) sessionStorage.setItem(k, v);
    since = number(sessionStorage, SINCE) || null;
    if (!today() && here() === "/" && /^\/(?!\/)/.test(path)) go(path);
  } catch { /* unreadable, or blocked: it starts as new */ }
}

/** They asked for something themselves while it was out of sight (a notice, a link): that's where they're going. */
let asked = false;
export function askedFor(): void { asked = true; }

/** On the window, so it hears of it after everything that saves its own words as the page hides. `today`: how to get there. */
export function keepWhileAway(today: () => void): void {
  window.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") { asked = false; putAside(); return; }
    const was = read();
    forget(); came(was?.at ?? null);
    if (was && longAway(was.at) && !was.busy && !asked && !busyHere()) today();
  });
}

/** Opened again where they were: as far down the page, once there's enough of it. Until they touch it, and not for long. */
export function backDown(el: HTMLElement | null): () => void {
  const at = () => (window.history.state as { kScroll?: unknown } | null)?.kScroll, to = at();
  return el && typeof to === "number" && to > 0 ? downTo(el, to, () => at() === to) : () => {};   // (a link may take them somewhere else at once)
}
/** …and the same for a list that scrolls by itself. `over`: it's there, or it won't be. */
export function downTo(el: HTMLElement, to: number, still: () => boolean, over?: () => void): () => void {
  const until = Date.now() + 4000, stop = () => { window.clearInterval(every); window.removeEventListener("pointerdown", end, true); }, end = () => { stop(); over?.(); };
  const every = window.setInterval(() => { if (still()) el.scrollTop = to; if (!still() || el.scrollTop >= to - 1 || Date.now() > until) end(); }, 60);
  window.addEventListener("pointerdown", end, true);
  return stop;
}
