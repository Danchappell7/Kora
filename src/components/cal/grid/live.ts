/* ============================================================
   KANBO — Calendar: what's in the air. While something is drawn,
   moved or made longer, only what's moving is drawn again: it lives
   here, outside React, and the one layer that shows it listens.
   ============================================================ */
import { useSyncExternalStore } from "react";
import type { Block } from "../../../lib/cal/types";

export interface Moving {
  how: "draw" | "move" | "pull" | "drop" | "keys";
  /** where they'd be if it were let go now */
  blocks: Block[];
  /** the ones left where they were are kept as they are: this makes more of them */
  copy?: boolean;
}
export interface Live { get(): Moving | null; set(m: Moving | null): void; sub(f: () => void): () => void }

export function createLive(): Live {
  let now: Moving | null = null;
  const subs = new Set<() => void>();
  return {
    get: () => now,
    set: (m) => { if (m === now) return; now = m; subs.forEach((f) => f()); },
    sub: (f) => { subs.add(f); return () => { subs.delete(f); }; },
  };
}
export const useLive = (l: Live): Moving | null => useSyncExternalStore(l.sub, l.get, l.get);

/** on <html> while something is in the air: the page's own keys wait (keys.ts), and the cursor is the same everywhere (grid.css) */
export const DRAGGING = "data-kcal-drag";
