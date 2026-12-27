/* ============================================================
   KANBO CRM: cells that hold several things (options, teammates,
   links, addresses). Two people can be in one at the same moment, so
   a change to it is what was added and what was taken away, put on top
   of whatever is there by the time it lands: nobody's choice is lost to
   somebody else's. The store does this for the screen and the sample
   data for itself; the database does the same sums (0062: crm_onto).
   ============================================================ */
import type { Attribute, Value } from "../../../supabase/functions/_shared/crm/types";

export const holdsSeveral = (a: Pick<Attribute, "multi" | "type"> | undefined): boolean => !!a?.multi && a.type !== "status";
const listOf = (v: Value | null | undefined): string[] => (Array.isArray(v) ? v : typeof v === "string" && v ? [v] : []);
const alike = (a: string[], b: string[]): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

/** `now` with what somebody made of `from` (`to`) done to it. Things stay in the order they're in now, new ones last, unless
 *  that somebody changed the order ("Make main"): then it's theirs, with what's come in meanwhile after it. */
export function onto(now: Value | null | undefined, from: Value | null | undefined, to: Value | null): Value | null {
  const n = listOf(now), f = listOf(from), t = listOf(to);
  if (alike(n, f)) return to;
  const inNow = new Set(n), inFrom = new Set(f), inTo = new Set(t);
  const out = alike(t, [...f.filter((x) => inTo.has(x)), ...t.filter((x) => !inFrom.has(x))])
    ? [...n.filter((x) => !inFrom.has(x) || inTo.has(x)), ...t.filter((x) => !inFrom.has(x) && !inNow.has(x))]
    : [...t.filter((x) => !inFrom.has(x) || inNow.has(x)), ...n.filter((x) => !inFrom.has(x) && !inTo.has(x))];
  return out.length ? out : null;
}

/** Two changes to one cell sent as one, when nobody knows whether the first is in already: what the pair began from, to go with `to2`. What either
 *  put in goes in, and what either took out goes out (the later one has the last word), whichever of the two is there by then. */
export function fromBoth(from1: Value | null | undefined, to1: Value | null | undefined, from2: Value | null | undefined, to2: Value | null | undefined): Value | null {
  const f1 = listOf(from1), f2 = listOf(from2), a = new Set(f1), b = new Set(listOf(to1)), c = new Set(f2), d = new Set(listOf(to2));
  const out = [...new Set([...f1, ...f2])].filter((x) => (d.has(x) ? c.has(x) && (a.has(x) || !b.has(x)) : c.has(x) || !b.has(x)));
  return out.length ? out : null;
}
