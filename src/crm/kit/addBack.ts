/* ============================================================
   KANBO CRM KIT: somebody who asked to be forgotten, typed in again. Only
   by hand can they come back (a file, the API and a workflow are refused),
   and then their email is kept again: so it's asked before they're added.
   if (!(await mayAddBack(crm, objectId, values))) return;
   The same goes for their address on somebody who's here already (a
   cell typed in, a paste): there it's only what the change adds.
   ============================================================ */
import type { Id, Values } from "../../../supabase/functions/_shared/crm/types";
import type { Crm } from "../contracts";
import { askConfirm } from "./Confirm";

/** The addresses these changes put on a record that weren't on it. None: there's nothing to ask, and nothing to wait for. */
export function newAddresses(crm: Crm, changes: { objectId: Id; was?: Values; values: Values }[]): string[] {
  const on = (v: Values[string] | undefined): string[] => (Array.isArray(v) ? v : typeof v === "string" && v ? [v] : []) as string[];
  return [...new Set(changes.flatMap(({ objectId, was, values }) => crm.attrsOf({ objectId }).filter((a) => a.type === "email").flatMap((a) => {
    const had = on(was?.[a.id]).map((x) => x.toLowerCase());
    return on(values[a.id]).filter((x) => !had.includes(x.toLowerCase()));
  })))];
}
export const mayAddBack = (crm: Crm, objectId: Id, values: Values): Promise<boolean> => mayBringBack(crm, newAddresses(crm, [{ objectId, values }]));

/** Yes, unless one of these addresses was forgotten and they'd rather not. No answer to that (offline, say) is no reason to stop: saving says what's wrong. */
export async function mayBringBack(crm: Crm, typed: string[]): Promise<boolean> {
  if (!typed.length) return true;
  const parts = Array.from({ length: Math.ceil(typed.length / 500) }, (_, i) => typed.slice(i * 500, (i + 1) * 500));
  const gone = (await Promise.all(parts.map((p) => crm.backend.forgottenAmong(p).catch(() => [] as string[])))).flat();
  if (!gone.length) return true;
  const who = gone.length > 1 ? `${gone.slice(0, -1).join(", ")} and ${gone[gone.length - 1]} belong` : `${gone[0]} belongs`;
  return askConfirm({ title: "Add them back?", body: `${who} to someone who asked to be forgotten. Once they're back, Kanbo keeps their emails and meetings again.`, action: "Add them back", cancel: "Don't add them" });
}
