/* ============================================================
   KANBO CRM: putting a record in a list. One can be in a list more
   than once, but only when that's meant: picking one that's there
   already says so, with the way to put it in again beside it.
   ============================================================ */
import type { useToast } from "../../../components/Toast";
import type { Id, Row } from "../../../../supabase/functions/_shared/crm/types";

/** `rows`: what's in the list; `list`: its name; `put`: puts these in it */
export function putOnce(ids: Id[], rows: Row[], list: string, toast: ReturnType<typeof useToast>, put: (ids: Id[]) => void): void {
  const fresh = ids.filter((id) => {
    const there = rows.find((r) => r.record.id === id);
    if (there) toast.action(`${there.record.name || "It"} is in ${list} already.`, "Add it again", () => put([id]), { key: `kct-there-${id}` });
    return !there;
  });
  if (fresh.length) put(fresh);
}
