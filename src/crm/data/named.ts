/* Somebody named in how the CRM is set up (a workflow's steps, what an attribute starts as, a filter). renameIn is the sample data's half of
   handing that over: crm_rename_in() in 0062 does the same to the live one. */
import type { FilterGroup, Id } from "../../../supabase/functions/_shared/crm/types";

/** What keeps a person out, or takes them away, isn't looking for them: with their work handed over it would say it of whoever has it now. */
const OUT = new Set(["is_not", "none_of", "not_contains"]);

/** The same piece of a setup with somebody else in this person's place, never twice in one list. The same object back when they aren't in it. */
export function renameIn<T>(x: T, from: Id, to: Id): T {
  if (x === (from as unknown)) return to as unknown as T;
  if (!x || typeof x !== "object") return x;
  if (Array.isArray(x)) {
    const at = x.findIndex((y) => y === from || y === to), out = x.filter((y, i) => (y !== from && y !== to) || i === at || !x.includes(from)).map((y) => renameIn(y, from, to));
    return out.length === x.length && out.every((y, i) => y === x[i]) ? x : out as unknown as T;
  }
  const { op, mode } = x as { op?: unknown; mode?: unknown };
  if (OUT.has(op as string) || mode === "remove") return x;
  const had = Object.entries(x), out = had.map(([k, v]) => [k, renameIn(v, from, to)] as const);
  return out.every(([, v], i) => v === had[i]![1]) ? x : Object.fromEntries(out) as T;
}
export const namedIn = (x: unknown, who: Id): boolean => renameIn(x, who, "") !== x;

/** The people in a value that may hold somebody's id, a list of them, "$me", or something for a workflow to work out ("{{…}}"). */
export const idsIn = (v: unknown): Id[] => (Array.isArray(v) ? v : [v]).filter((x): x is Id => typeof x === "string" && !!x && !x.startsWith("$") && !x.includes("{{"));
/** Everyone a filter is looking for, by the attributes that hold people. */
export const peopleIn = (f: FilterGroup | null | undefined, holds: (attr: Id) => boolean): Id[] =>
  (f?.items ?? []).flatMap((x) => ("items" in x ? peopleIn(x, holds) : holds(x.col.attr) && !OUT.has(x.op) ? idsIn(x.value) : []));
