/* ============================================================
   KANBO CRM KIT: when a search finds few records or none, the names a slip
   or two from what was typed, to go under what it found (never above, and
   never the same record twice). Asked for only then, once the search itself
   has answered, so typing a name right is as quick as ever.
   ============================================================ */
import { useEffect, useMemo, useState } from "react";
import type { CrmRecord, Id } from "../../../supabase/functions/_shared/crm/types";
import { nameWords, nearness } from "../data/near";
import { useCrm } from "../data/store";

/** what these are called, wherever they're shown */
export const NEAR_NAMES = "Similar names";
const FEW = 5;

/** `found`: what the search itself found for these words, or null while it's still looking (or couldn't). `waiting`: these are on their way. */
export function useNearNames(query: string, found: CrmRecord[] | null, objectIds?: Id[]): { near: CrmRecord[]; waiting: boolean } {
  const { backend } = useCrm();
  const [got, setGot] = useState<{ q: string; rows: CrmRecord[] }>({ q: "", rows: [] });
  const few = !!found && found.length < FEW && nameWords(query).some((w) => w.length >= 4), limit = FEW + (found?.length ?? 0), key = objectIds?.join(",") ?? "";
  useEffect(() => {
    if (!few) return;
    let live = true;
    // (a database a step behind the website can't answer: what was found is still all there)
    backend.search(query, { near: true, limit, ...(key ? { objectIds: key.split(",") } : {}) }).then((rows) => { if (live) setGot({ q: query, rows }); }, () => { if (live) setGot({ q: query, rows: [] }); });
    return () => { live = false; };
  }, [backend, query, few, limit, key]);
  const near = useMemo(() => {
    if (found && !few) return [];
    const there = new Set(found?.map((r) => r.id));
    // while the next answer is on its way, the last one's names that are still near stay put
    return (got.q === query ? got.rows : got.rows.filter((r) => nearness(r.name, query) !== null)).filter((r) => !there.has(r.id)).slice(0, FEW);
  }, [got, query, found, few]);
  return { near, waiting: few && got.q !== query };
}
