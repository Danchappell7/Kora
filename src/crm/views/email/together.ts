/* KANBO CRM — two people changing the same template or sequence: each part of it from whoever changed that part. Plain logic, no React. */
export type Side = "mine" | "theirs";

// (part by part, never as one text: what comes back from the database has its keys in another order)
export const alike = <T extends object>(a: T, b: T, keys: (keyof T)[]): boolean => keys.every((k) => JSON.stringify(a[k] ?? null) === JSON.stringify(b[k] ?? null));

/** Mine and theirs as one, from what we both started with. Where both changed a part, `prefer` has it, and `both` hears of it. */
export function meet<T extends object>(was: T | undefined, mine: T, theirs: T, parts: (keyof T)[][], prefer: Side, both: () => void): T {
  let out = mine;
  for (const keys of parts) {
    if (alike(mine, theirs, keys) || (was && alike(was, theirs, keys))) continue;
    if (!was || !alike(was, mine, keys)) { both(); if (prefer === "mine") continue; }
    out = { ...out, ...Object.fromEntries(keys.map((k) => [k, theirs[k]])) };
  }
  return out;
}
