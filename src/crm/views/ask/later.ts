/* A delete that waits for its Undo. It's remembered while it waits, so the thing stays gone when someone comes back to the
   page, and if the browser closes first it's finished the next time. */
import type { Id } from "../../../../supabase/functions/_shared/crm/types";

const waiting = new Map<string, Set<Id>>(), done = new Set<string>();      // done: finished here, so a list read a moment earlier doesn't show it
const of = (key: string) => { let s = waiting.get(key); if (!s) waiting.set(key, s = new Set()); return s; };
const at = (key: string) => `kanbo-crm-deleting:${key}`;
const read = (key: string): Id[] => { try { const x: unknown = JSON.parse(localStorage.getItem(at(key)) ?? "[]"); return Array.isArray(x) ? x.filter((i): i is Id => typeof i === "string") : []; } catch { return []; } };
const write = (key: string, ids: Id[]) => { try { if (ids.length) localStorage.setItem(at(key), JSON.stringify(ids)); else localStorage.removeItem(at(key)); } catch { /* blocked: it's back next time, to be deleted again */ } };
if (typeof window !== "undefined") window.addEventListener("pagehide", () => { for (const [key, ids] of waiting) if (ids.size) write(key, [...new Set([...read(key), ...ids])]); });

export const deleteWaits = (key: string, id: Id): void => { of(key).add(id); };
/** Undone, or deleted. */
export const deleteSettled = (key: string, id: Id): void => { of(key).delete(id); const kept = read(key); if (kept.includes(id)) write(key, kept.filter((x) => x !== id)); };
export const isWaiting = (key: string, id: Id): boolean => of(key).has(id) || done.has(id);
/** Finish what the last visit left. Whatever is offline stays for next time; anything else that can't be deleted comes back. */
export async function finishDeletes(key: string, del: (id: Id) => Promise<void>, on: { hide?(id: Id): void; back?(id: Id): void } = {}): Promise<void> {
  const ids = read(key).filter((id) => !of(key).has(id));
  ids.forEach((id) => { of(key).add(id); on.hide?.(id); });
  await Promise.all(ids.map((id) => del(id).then(() => { done.add(id); deleteSettled(key, id); }, (e: { code?: string } | null) => {
    of(key).delete(id);
    if (e?.code === "OFFLINE") return;
    deleteSettled(key, id); if (e?.code !== "CRM_NOT_FOUND") on.back?.(id);
  })));
}
