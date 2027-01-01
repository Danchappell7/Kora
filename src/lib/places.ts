/* ============================================================
   KANBO — "Where", in the phone's own window for a new task. Only in
   the phone app.

   That window (Share › Kanbo, the quick-settings tile) is open while
   Kanbo is not, perhaps without a connection, so the phone keeps the
   projects a task can go to beside what waits to be sent. It asks for
   them itself, with its own key (the function `device`, GET /places):
   what this page tells it is when, and which workspace comes first.

   And when a task that waited went in, but not to the project that was
   chosen (it has gone, or is closed to them), that's said here, once.
   The phone's side: PlacesPlugin.swift, Places.java.
   ============================================================ */
import { isNative, onPhone, phone } from "./native";
import { PHONE_KEPT } from "./phoneNotices";

const AGAIN_MS = 60_000, SETTLE_MS = 3000;
/** where App.tsx keeps the workspace they were last in, or "personal" (lastWorkspaceKey, in taskOps.ts: too big for the front door) */
const LAST = "kanbo-last-ws:";

let owner: string | null = null, told = 0, last: string | null = null, soon: ReturnType<typeof setTimeout> | undefined;

/** The phone asks for them afresh. Without a connection it keeps what it has; one that's too old for this does nothing. */
function renew(): void {
  clearTimeout(soon);
  if (!owner || !isNative()) return;
  told = Date.now();
  let first = ""; try { first = localStorage.getItem(LAST + owner) ?? ""; } catch { /* private mode */ }
  void phone("Places", "renew", { user: owner, first }).catch(() => {});
}

/** They went to another workspace, or a project came, went or has another name: soon after, once it's settled. */
export function tellPlaces(workspace: string | null, projects: readonly { id: string; name: string; archivedAt?: string | null }[]): void {
  if (!owner || !isNative()) return;
  const now = JSON.stringify([workspace, projects.map((p) => [p.id, p.name, !!p.archivedAt])]), was = last;
  last = now;
  if (was === null || was === now) return;   // (the first is what there was when Kanbo opened: the phone has just asked)
  clearTimeout(soon); soon = setTimeout(renew, SETTLE_MS);
}

export interface Told { words: string; title: string; task: string }

/** While somebody is signed in: when this phone has its key, and whenever they come back to Kanbo. `say`: what there is to say about a task. Returns the end of it. */
export function keepPlaces(uid: string | null, say: (t: Told) => void): () => void {
  owner = uid; told = 0; last = null;
  if (!uid || !isNative()) return () => { if (owner === uid) owner = null; };
  // (the phone gives each of them once: nobody's who isn't here any more, and not while nobody is looking: the phone may shut Kanbo before they're back)
  const hear = async () => {
    if (document.visibilityState === "hidden") return;
    try {
      const { all } = await phone("Places", "said", { user: uid });
      if (owner !== uid) return;
      for (const t of Array.isArray(all) ? all as Partial<Told>[] : []) if (typeof t?.words === "string" && t.words) say({ words: t.words, title: String(t.title ?? ""), task: String(t.task ?? "") });
    } catch { /* this phone can't */ }
  };
  const go = () => { if (document.visibilityState === "hidden") return; void hear(); if (told && Date.now() - told > AGAIN_MS) renew(); };
  void hear();
  const off = onPhone("Places", "said", () => void hear());
  window.addEventListener(PHONE_KEPT, renew);
  document.addEventListener("visibilitychange", go);
  window.addEventListener("online", go);
  return () => { off(); window.removeEventListener(PHONE_KEPT, renew); document.removeEventListener("visibilitychange", go); window.removeEventListener("online", go); clearTimeout(soon); if (owner === uid) owner = null; };
}
