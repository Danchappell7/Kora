/* A notification clicked on this device while the CRM is the open page: the service worker asks the page to go there
   (public/sw.js), and only loads the address afresh if nobody answers. Kanbo's own pages answer in lib/push.ts. */
import { leaveForKanbo } from "./shell/leave";
import { askToScan, isScanAddress } from "../lib/cards";
import { isNative, onArrive } from "../lib/native";
import { go, isCrmAddress, mayLeave, parseCrmPath } from "./router";

export interface Places { here: string | null; mine: readonly string[]; choose(id: string): void }

/** Go to a notification's address: Kanbo's pages in Kanbo; the CRM's here, in the workspace it's about (?ws=). */
export function openNotice(path: string, places: Places): void {
  const url = new URL(path, window.location.origin);
  if (isScanAddress(url)) { askToScan(); return; }   // (over whatever is open)
  if (!isCrmAddress(url.pathname)) { leaveForKanbo(path); return; }
  const ws = url.searchParams.get("ws");
  if (ws && ws !== places.here && (places.mine.includes(ws) || places.here === null)) {   // (null: nobody knows yet which are theirs)
    if (!mayLeave()) return;   // something unsaved: it has asked them, and they stay
    places.choose(ws);
  }
  go(parseCrmPath(url.pathname, url.search), { hash: url.hash });
}

export function onNotificationClick(open: (path: string) => void): () => void {
  if (isNative()) return onArrive(open);
  const worker = typeof navigator === "undefined" ? undefined : navigator.serviceWorker;
  if (!worker) return () => {};
  const heard = (e: MessageEvent) => {
    const d = e.data as { type?: unknown; url?: unknown } | null;
    if (!d || typeof d !== "object" || d.type !== "kanbo:navigate") return;
    let ok = false;
    if (typeof d.url === "string" && /^\/(?![/\\])/.test(d.url)) { try { open(d.url); ok = true; } catch { ok = false; } }
    try { e.ports?.[0]?.postMessage({ ok }); } catch { /* the worker gave up waiting */ }
  };
  worker.addEventListener("message", heard);
  return () => worker.removeEventListener("message", heard);
}
