/* ============================================================
   KANBO — what the CRM leaves on this computer: half-written emails,
   notes, comments and Ask chats, unsaved views, copied steps. Its own
   module so sign-out can forget them (clearCrmData) without loading
   the CRM's code.
   ============================================================ */
import { useEffect, useLayoutEffect, useRef } from "react";

const PREFIXES = ["kanbo-crm-", "kanbo.crm.", "kanbo:crm-"];
/** When somebody last signed out on this browser. Written after the clearing, so every tab can tell it has happened. */
const SIGNED_OUT = "kanbo-crm-signed-out";
/** In the phone app: what was last read in the CRM (crm/data/copy.ts). */
export const COPY_DB = "kanbo-crm-copy";
/** How the CRM looks on this device, and those that hold only ids or a time, each under its owner's id: the getting-started
 *  list put away, the confetti already seen, and deletes a closed tab still has to send (crm/data/engine.ts, and
 *  crm/views/ask/later.ts: a note deleted just before signing out would be back at the next sign-in). */
const KEPT = [SIGNED_OUT, "kanbo-crm-theme", "kanbo-crm-sidebar", "kanbo-crm-peek-width", "kanbo-crm-started:", "kanbo-crm-party:", "kanbo-crm-deletes:", "kanbo-crm-deleting:"];
const isText = (k: string) => PREFIXES.some((p) => k.startsWith(p)) && !KEPT.some((p) => k.startsWith(p));
const textKeys = (s: Storage): string[] => Array.from({ length: s.length }, (_, i) => s.key(i) ?? "").filter(isText);

/* Whether the CRM is switched on, as this browser last heard (lib/crmReady.ts asks): what's drawn until the answer is in.
   "off": it was on, and isn't any more. Signing out forgets it, so the next person's sign-in starts afresh. */
const HEARD = "kanbo-crm-on";
export const crmHeard = (): "on" | "off" | null => { try { const v = localStorage.getItem(HEARD); return v === "on" || v === "off" ? v : null; } catch { return null; } };
export const noteCrm = (is: "on" | "off"): void => { try { localStorage.setItem(HEARD, is); } catch { /* storage blocked */ } };

/** Forget it all: on sign-out, and when a different account signs in. "tab": only what's kept for this tab. */
export function clearCrmData(where: "tab" | "all" = "all"): void {
  for (const get of where === "tab" ? [() => sessionStorage] : [() => sessionStorage, () => localStorage]) {
    try { const s = get(); for (const k of textKeys(s)) s.removeItem(k); } catch { /* storage blocked */ }
  }
  if (where === "all") {
    try { localStorage.setItem(SIGNED_OUT, `${Date.now()}.${Math.random().toString(36).slice(2)}`); } catch { /* storage blocked */ }
    try { if (typeof indexedDB !== "undefined") indexedDB.deleteDatabase(COPY_DB); } catch { /* storage blocked */ }
  }
}

/** Another answer than before: somebody has signed out since. */
export const signedOutAt = (): string => { try { return localStorage.getItem(SIGNED_OUT) ?? ""; } catch { return ""; } };
const textNow = (): Map<string, string> => { const m = new Map<string, string>(); try { for (const k of textKeys(localStorage)) m.set(k, localStorage.getItem(k) ?? ""); } catch { /* blocked */ } return m; };

/**
 * Editors keep their words when they close. Closing because somebody signed out, here or in another tab, that would put
 * back exactly what the sign-out cleared. So while the CRM is open it notes what's stored just before its editors close,
 * and if there's been a sign-out since it opened, puts the storage back to that. A sign-in that merely ran out doesn't
 * count: the same person finds their words again.
 */
export function useForgetOnSignOut(): void {
  const after = useRef(() => {});
  useLayoutEffect(() => {
    const opened = signedOutAt();
    let before: Map<string, string> | null = null;
    const closing = () => { before = signedOutAt() !== opened ? textNow() : null; };
    const closed = () => { if (before) { putBack(before); before = null; } };
    // the page itself closing: this hears it before the editors do (capture), and once more after the last of them
    const hiding = () => { closing(); window.addEventListener("pagehide", closed, { once: true }); };
    window.addEventListener("pagehide", hiding, { capture: true });
    after.current = closed;
    // (a parent's layout clean-up runs before anything inside it cleans up)
    return () => { window.removeEventListener("pagehide", hiding, { capture: true }); closing(); };
  }, []);
  useEffect(() => { const closed = after.current; return () => { queueMicrotask(closed); }; }, []);
}

function putBack(before: Map<string, string>): void {
  clearCrmData("tab");
  try {
    for (const k of textKeys(localStorage)) {
      const was = before.get(k) ?? null;
      if (was === localStorage.getItem(k)) continue;
      if (was === null) localStorage.removeItem(k); else localStorage.setItem(k, was);
      // whatever holds a copy in this page lets go of it, as it would for another tab's change
      window.dispatchEvent(new StorageEvent("storage", { key: k, newValue: was, storageArea: localStorage }));
    }
  } catch { /* storage blocked */ }
}
