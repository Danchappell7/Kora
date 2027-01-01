/* ============================================================
   KANBO — is this version of the phone app too old? An app stays on a
   phone for months while Kanbo's server moves on. The website serves
   the lowest version that still works with it, one for each phone
   (public/app-version.json: { "ios": "1.0", "android": "1.0" }). The
   app reads it as it opens and when somebody comes back to it, at most
   every six hours, and below it shows one page (components/UpdateNeeded).

   Anything else leaves Kanbo as it is: no connection, no such file, one
   that can't be read. A phone that's been told it's too old asks again
   each time: what was raised by mistake is put right at once.

   Raising a number shuts every older app out, so the new version has to
   be in that phone's store first, for everybody.
   ============================================================ */
import { useSyncExternalStore } from "react";
import { isSupabaseConfigured } from "./backend";
import { isNative, phone, platform, SITE } from "./native";
import { busyHere } from "./whileAway";

/** Kanbo's page in each store, once there is one. Empty: no button, and the words say where to look. */
export const STORE: { ios: string; android: string } = { ios: "", android: "" };

const FILE = (import.meta.env.VITE_APP_VERSION_AT as string | undefined) || `${SITE}/app-version.json`;
const KEY = "kanbo-version-fine", SIX_HOURS = 6 * 3_600_000, WAIT_MS = 10_000, OPENING_MS = 15_000, LOOK_MS = 3_000;

const parts = (v: unknown): number[] | null => (typeof v === "string" && /^\d{1,5}(\.\d{1,5}){0,3}$/.test(v) ? v.split(".").map(Number) : null);
/** Is `mine` below `lowest`? ("1.9" is below "1.10"; "1" is "1.0".) Anything that isn't a version is a no. */
export function isBelow(mine: unknown, lowest: unknown): boolean {
  const a = parts(mine), b = parts(lowest);
  if (!a || !b) return false;
  for (let i = 0; i < 4; i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) < (b[i] ?? 0);
  return false;
}

let old = false;
const listeners = new Set<() => void>();
const say = (now: boolean): void => { if (now !== old) { old = now; listeners.forEach((f) => f()); } };
export const useTooOld = (): boolean => useSyncExternalStore((f) => { listeners.add(f); return () => { listeners.delete(f); }; }, () => old, () => old);

/** What the file says, through the phone itself: a page may not read another site's. null: nobody answered. */
async function lowest(): Promise<{ v: unknown } | null> {
  const late = new Promise<null>((r) => setTimeout(r, WAIT_MS, null));
  const a = await Promise.race([phone("CapacitorHttp", "request", { url: FILE, method: "GET", headers: { Accept: "application/json" }, connectTimeout: WAIT_MS, readTimeout: WAIT_MS }).catch(() => null), late]);
  if (!a || typeof a.status !== "number" || a.status === 0) return null;
  if (a.status !== 200) return { v: null };
  let d: unknown = a.data;
  if (typeof d === "string") try { d = JSON.parse(d); } catch { d = null; }
  return { v: d && typeof d === "object" ? (d as Record<string, unknown>)[platform()] : null };
}
/** Is a field with something in it under the finger? */
const writing = (): boolean => {
  const at = document.activeElement as (HTMLElement & { value?: unknown }) | null;
  return !!at && (at.isContentEditable ? !!at.textContent?.trim() : /^(INPUT|TEXTAREA)$/.test(at.tagName) && !!String(at.value ?? "").trim());
};

/** Would anything be lost if Kanbo went from the screen now? Whatever holds unsaved work says so here (as entryChunks' switchArea asks). */
const unsaved = (): boolean => { const e = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; };

/** While the app is open. Returns the end of it. */
export function watchVersion(): () => void {
  if (!isNative() || !isSupabaseConfigured) return () => {};
  const since = Date.now();
  let answered = 0, busy = false, held: ReturnType<typeof setInterval> | undefined, ended = false, touched = false;
  const letGo = () => { clearInterval(held); held = undefined; };
  const show = () => {
    // the page takes Kanbo's place and there's no way back, so it waits while somebody is in the middle of something: a window, or words in a box,
    // which may be nowhere else. (As Kanbo opens, and until they touch it, that's what was there the last time, and it's kept)
    const now = () => (!touched && Date.now() - since < OPENING_MS ? !writing() && !unsaved() : !busyHere());
    letGo();
    if (now()) say(true); else held = setInterval(() => { if (now()) { letGo(); say(true); } }, LOOK_MS);
  };
  const look = async () => {
    if (busy || navigator.onLine === false) return;
    if (!old && !held) {
      let fine = 0; try { fine = Number(localStorage.getItem(KEY)) || 0; } catch { /* blocked */ }
      const last = Math.max(answered, fine <= Date.now() ? fine : 0);
      if (Date.now() - last < SIX_HOURS) return;
    }
    busy = true;
    try {
      const [file, app] = await Promise.all([lowest(), phone("App", "getInfo").catch(() => ({} as Record<string, unknown>))]);
      if (!file || ended) return;
      answered = Date.now();
      if (isBelow(app.version, file.v)) { if (!old && !held) show(); return; }
      letGo(); say(false);
      if (parts(file.v)) try { localStorage.setItem(KEY, String(answered)); } catch { /* asked again the next time it opens */ }
    } finally { busy = false; }
  };
  const seen = () => { if (document.visibilityState === "visible") void look(); }, online = () => { void look(); };
  const touch = () => { touched = true; }, TOUCH = ["pointerdown", "keydown", "input"] as const;
  void look();
  TOUCH.forEach((t) => window.addEventListener(t, touch, true));
  document.addEventListener("visibilitychange", seen); window.addEventListener("online", online);
  return () => { ended = true; letGo(); TOUCH.forEach((t) => window.removeEventListener(t, touch, true)); document.removeEventListener("visibilitychange", seen); window.removeEventListener("online", online); };
}

/** For tests: as at the start. */
export function __resetVersionForTests(): void { old = false; listeners.clear(); }
