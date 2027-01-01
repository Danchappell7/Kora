/* KANBO, in the iPhone and Android app: a phone may close an app that's out of sight, without a word to it. Half-written comments, a draft
   not saved yet and the like are kept for as long as the "tab" lives (sessionStorage), which in a browser is until somebody closes it.
   So as the app goes out of sight they're put aside, and an app that was closed meanwhile starts with them, and where it was if that's not
   long ago. While it's in sight there is no such copy: signing out clears what it clears, and nothing brings it back. */
import { callWaits } from "./rang";

const KEY = "kanbo-app-away", ALIVE = "kanbo-app-alive", WORDS = 7 * 86_400_000, PLACE = 30 * 60_000;
interface Away { at: number; path: string; kept: Record<string, string> }

/** Not what's made to last a few minutes, in this one place: a sign-in or a link that's half done. */
const passing = (key: string): boolean => key === ALIVE || /token|oauth|slack/i.test(key);

function putAside(): void {
  try {
    const kept: Record<string, string> = {};
    for (let i = 0; i < sessionStorage.length; i++) { const k = sessionStorage.key(i)!; if (!passing(k)) kept[k] = sessionStorage.getItem(k) ?? ""; }
    localStorage.setItem(KEY, JSON.stringify({ at: Date.now(), path: window.location.pathname + window.location.search, kept } satisfies Away));
  } catch { /* full, or blocked: as it was before */ }
}

/** Before anything reads the address or what's kept. */
export function backFromAway(): void {
  try {
    const raw = localStorage.getItem(KEY), reloaded = sessionStorage.getItem(ALIVE) !== null;
    localStorage.removeItem(KEY); sessionStorage.setItem(ALIVE, "1");
    if (!raw || reloaded) return;                                            // the page loaded afresh, in an app that's been open all along
    const { at, path, kept } = JSON.parse(raw) as Away, gone = Date.now() - at;
    if (!(gone >= 0 && gone < WORDS)) return;
    for (const [k, v] of Object.entries(kept)) if (sessionStorage.getItem(k) === null) sessionStorage.setItem(k, v);
    // (somebody they rang from there is asked about there, however long the call was)
    if ((gone < PLACE || callWaits()) && window.location.pathname === "/" && !window.location.search && /^\/(?!\/)/.test(path)) window.history.replaceState(window.history.state, "", path);
  } catch { /* unreadable, or blocked: it starts as new */ }
}

/** On the window, so it hears of it after everything that saves its own words as the page hides. */
export function keepWhileAway(): void {
  window.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") putAside(); else try { localStorage.removeItem(KEY); } catch { /* blocked */ }
  });
}
