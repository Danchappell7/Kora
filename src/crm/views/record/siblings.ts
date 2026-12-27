/* ============================================================
   KANBO CRM: "previous" and "next" on a record's page follow the table
   or board you came from. Whoever opens a record from an ordered list
   calls rememberSiblings(ids); the page reads it back.
   ============================================================ */
import type { Id } from "../../../../supabase/functions/_shared/crm/types";

let order: Id[] = [];
export function rememberSiblings(ids: Id[]): void { if (ids.length > 1) order = ids; }
export function siblingsOf(id: Id): { ids: Id[]; index: number } | null {
  const index = order.indexOf(id);
  return index < 0 ? null : { ids: order, index };
}
