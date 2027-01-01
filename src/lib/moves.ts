/* What somebody changed in a task's lists (labels, people, the project's own fields), rather than the lists as they were on
   their screen. A change that waits is made on an older list: sent whole, it would take off again what others have added
   since. So what was put on and taken off is kept with it, and done to what the server has by then. */
import type { Task } from "../data/types";

/** put: what was added (for a project's field: its value), by its id. off: what was taken away. The last word on each counts. */
export interface Move { put: Record<string, unknown>; off: string[] }
const LISTS = ["tags", "collaborators", "followers", "custom"] as const;
type ListField = typeof LISTS[number];
export type Moves = Partial<Record<ListField, Move>>;

const without = (v: Record<string, unknown>, gone: (k: string) => boolean) => Object.fromEntries(Object.entries(v).filter(([k]) => !gone(k)));
// (a field with no value isn't there: kept on the device it would lose its name)
const parts = (v: unknown): Record<string, unknown> => {
  if (Array.isArray(v)) return Object.fromEntries(v.map((x) => [String(x), true]));
  const o = v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  return without(o, (k) => o[k] === undefined);
};
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** The lists this patch sets, as they are on `t` now. */
export const listsBefore = (t: Partial<Task> | undefined, patch: Partial<Task>): Partial<Task> | undefined => {
  const its = LISTS.filter((f) => f in patch);
  return t && its.length ? Object.fromEntries(its.map((f) => [f, t[f]])) as Partial<Task> : undefined;
};
/** From the lists as they were to the lists in the patch. (A list nobody knows the earlier state of stays whole.) */
export function movesOf(was: Partial<Task> | undefined, patch: Partial<Task>): Moves | undefined {
  const out: Moves = {};
  for (const f of LISTS) {
    if (!was || !(f in patch) || !(f in was)) continue;
    const a = parts(was[f]), b = parts(patch[f]);
    out[f] = { put: without(b, (k) => k in a && same(a[k], b[k])), off: Object.keys(a).filter((k) => !(k in b)) };
  }
  return Object.keys(out).length ? out : undefined;
}
/** A later patch goes over an earlier one: what the two did to each list together. */
export function mergeMoves(patch: Partial<Task>, moves: Moves | undefined, next: Partial<Task>, nextMoves: Moves | undefined): Moves | undefined {
  const out: Moves = { ...moves };
  for (const f of LISTS) {
    if (!(f in next)) { if (!(f in patch)) delete out[f]; continue; }
    const a = moves?.[f], b = nextMoves?.[f];
    if (!b || (f in patch && !a)) delete out[f];                                   // one of them is a whole list: so are both
    else if (!a || !(f in patch)) out[f] = b;
    else out[f] = { put: { ...without(a.put, (k) => b.off.includes(k)), ...b.put }, off: [...new Set([...a.off.filter((k) => !(k in b.put)), ...b.off])] };
  }
  return Object.keys(out).length ? out : undefined;
}
/** What's left of an earlier change to a list once a later one is made; undefined: nothing. */
export function leftOf(a: Move | undefined, later: Move | undefined): Move | undefined {
  if (!a || !later) return undefined;
  const put = without(a.put, (k) => k in later.put || later.off.includes(k)), off = a.off.filter((k) => !(k in later.put) && !later.off.includes(k));
  return Object.keys(put).length || off.length ? { put, off } : undefined;
}
/** The patch as it is on `t`: its lists are t's own, with what was added and taken off. */
export function onto(t: Partial<Task>, patch: Partial<Task>, moves: Moves | undefined): Partial<Task> {
  if (!moves) return patch;
  const out: Record<string, unknown> = { ...patch };
  for (const f of LISTS) {
    const m = moves[f];
    if (!m || !(f in patch)) continue;
    if (f === "custom") { out[f] = { ...without(parts(t[f]), (k) => m.off.includes(k)), ...m.put }; continue; }
    const kept = (t[f] ?? []).filter((x) => !m.off.includes(x));
    out[f] = [...kept, ...Object.keys(m.put).filter((x) => !kept.includes(x))];
  }
  return out as Partial<Task>;
}
