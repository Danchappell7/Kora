/* ============================================================
   KANBO — the app-wide undo stack behind ⌘Z.
   Anything undoable (a toast's Undo, an applied Ask, a bulk move)
   registers here for a short window. ⌘Z runs the newest live entry
   once; entries expire after `ttlMs` (10s by default, the same window
   an Undo toast stays up), and the remover a push returns takes an
   entry off early — e.g. when its toast's own Undo button ran it, or
   the change it undoes has been committed.
   Module state, not React state: it has to be reachable from key
   handlers, toasts and stores alike. Nothing here re-renders.
   ============================================================ */

export const UNDO_TTL_MS = 10000;

/** `run` answers false when it found nothing it could take back, and has said why itself */
type Run = () => void | false;
interface Entry { id: number; place: number; label: string; run: Run; expiresAt: number }

let entries: Entry[] = []; // by place: the newest change last
let seq = 0;

const prune = (now = Date.now()) => { entries = entries.filter((e) => e.expiresAt > now); };

/** A change's place in the order, for one whose message (and its Undo) only comes once it's been saved: other changes may have
 *  been made meanwhile, and ⌘Z takes those back first. */
export function undoPlace(): number { return ++seq; }

/** Register an undoable change. Returns a remover (safe to call more than once). */
export function pushUndo(label: string, run: Run, ttlMs: number = UNDO_TTL_MS, place: number = undoPlace()): () => void {
  const id = ++seq;
  let at = entries.length;
  while (at > 0 && entries[at - 1]!.place > place) at--;
  entries.splice(at, 0, { id, place, label, run, expiresAt: Date.now() + Math.max(0, ttlMs) });
  return () => { entries = entries.filter((e) => e.id !== id); };
}

/** Run the newest live entry (once) and return its label for a toast, null when there is nothing to undo, or false when the
 *  entry couldn't take its change back and has said so: then nothing more needs saying. */
export function undoLast(): string | null | false {
  prune();
  const entry = entries.pop();
  if (!entry) return null;
  try { if (entry.run() === false) return false; } catch (err) { console.error(err); }
  return entry.label;
}

/** Whether ⌘Z would do anything right now. */
export function hasUndo(): boolean {
  prune();
  return entries.length > 0;
}

/** Drop every entry (sign-out, workspace switch, tests). */
export function clearUndo(): void {
  entries = [];
}
