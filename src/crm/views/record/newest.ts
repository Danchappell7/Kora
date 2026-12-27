/* ============================================================
   KANBO CRM: which one a list opens by itself. On a wide screen a list
   beside what's open in it never starts with an empty side: the newest
   one shown is open, without a change of address or of focus.
   ============================================================ */
import { useRef } from "react";
import type { Id } from "../../../../supabase/functions/_shared/crm/types";

/** The newest of what's shown, by `at` (not simply the first: a pinned one can be old). It stays the same one while it's
 *  in the list, whatever a colleague saves in the meantime, so nothing changes under someone reading; one they've just added
 *  themselves (`mine`) takes its place. Null when `on` is false. */
export function useNewest<T extends { id: Id }>(shown: T[] | undefined, at: (x: T) => string, mine: (x: T) => boolean, on: boolean): T | undefined {
  const kept = useRef<Id | null>(null), seen = useRef<ReadonlySet<Id>>(new Set());
  if (!on) { kept.current = null; return undefined; }
  if (!shown) return undefined;
  const top = shown.reduce<T | undefined>((a, b) => (!a || at(b) > at(a) ? b : a), undefined);
  const still = shown.find((x) => x.id === kept.current);
  const one = still && !(top && mine(top) && !seen.current.has(top.id)) ? still : top;
  kept.current = one?.id ?? null;
  seen.current = new Set([...seen.current, ...shown.map((x) => x.id)]);
  return one;
}
