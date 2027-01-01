/* ============================================================
   KANBO — in the phone app, where this device's copy of the tasks
   lies (store.ts says when it's made and when it's shown): on the
   shelf the CRM's copy has too (crm/data/copyShelf.ts), since a page's
   own small storage is full after a few thousand tasks.
   That storage keeps a note in the copy's old place: whose it is, and
   which copy on the shelf it speaks of. So everything that takes the
   copy away by taking that note (signing out, somebody else, a
   workspace just joined) still does, in the same moment: what's on the
   shelf without its note is nobody's, and is never read.
   Tasks lie in sixteen parts, so that one changed task doesn't write
   all of them again; every write is all there or not there at all.
   (Raising the shelf's SHAPE lets this go too: it's read afresh.)
   ============================================================ */
import { sameRow, type LayerRow } from "../crm/data/layer";
import { KANBO_ROWS, thePhone, type Shelf } from "../crm/data/copyShelf";
import type { Task } from "./types";

interface Copy { boot: { tasks: Task[] }; uid: string; savedAt: number }
export interface Note { /** which copy on the shelf */ shelf: string; uid: string; savedAt: number }

const PARTS = [..."0123456789abcdef"];
/** The phone's own storage may not hold anything up for ever. */
const READ_MS = 5000;
const partOf = (id: string) => (PARTS.includes(id[0]!) ? id[0]! : "0");
const same = (a: Task, b: Task) => sameRow(a as unknown as LayerRow, b as unknown as LayerRow);

/** The note in `raw`. A whole copy isn't one (and is too long to read through just to see that). */
export function noteIn(raw: string | null): Note | null {
  if (!raw?.startsWith('{"shelf":')) return null;
  try { const n = JSON.parse(raw) as Note; return n.shelf && n.uid ? n : null; } catch { return null; }
}

/** `place`: where the note lies, in the page's own storage. */
export function taskCopy<C extends Copy>(place: string, shelf: Shelf | null = thePhone()) {
  /** the copy on the shelf, as it was last written or read: only what's different is written again */
  let there: { shelf: string; parts: Map<string, Map<string, Task>> } | null = null;
  const lies = () => { try { return localStorage.getItem(place); } catch { return null; } };
  const at = (n: Pick<Note, "shelf" | "uid">, part: string) => `${KANBO_ROWS}|${n.uid}|${part}`;
  const empty = async () => { there = null; await shelf?.clear(`${KANBO_ROWS}|`); };

  return {
    /** Throws when it can't be kept there: the copy before it stays. `still`: are they signed in as they were? */
    async write(copy: C, still: () => boolean): Promise<void> {
      if (!shelf) throw new Error("no shelf");
      if (!still()) return;
      const was = lies(), had = noteIn(was), known = had?.uid === copy.uid ? had : null;
      const now: Note = { shelf: known?.shelf ?? Math.random().toString(36).slice(2), uid: copy.uid, savedAt: copy.savedAt };
      if (!known) await empty(); // (nothing there has a note any more)
      const before = there?.shelf === now.shelf ? there.parts : null, parts = new Map(PARTS.map((p) => [p, new Map<string, Task>()]));
      for (const t of copy.boot.tasks) parts.get(partOf(t.id))!.set(t.id, t);
      const moved = PARTS.filter((p) => { const a = before?.get(p), b = parts.get(p)!; return !a || a.size !== b.size || [...b].some(([id, t]) => { const h = a.get(id); return !h || !same(h, t); }); });
      there = null; // (until it's known to be in)
      await shelf.write([
        [at(now, "rest"), { shelf: now.shelf, copy: { ...copy, boot: { ...copy.boot, tasks: [] } }, order: copy.boot.tasks.map((t) => t.id).join(" ") }],
        ...moved.map((p): [string, unknown] => [at(now, p), { shelf: now.shelf, tasks: [...parts.get(p)!.values()] }]),
      ]);
      // signed out while it was being written, or the copy before it was taken away: then this is nobody's
      if (!still() || lies() !== was) { await empty(); return; }
      localStorage.setItem(place, JSON.stringify(now)); // (last. In the place of a whole copy from before, if there was one)
      there = { shelf: now.shelf, parts };
    },
    /** The copy `n` speaks of, or null: it isn't there any more, or the phone doesn't give it in time. */
    async read(n: Note): Promise<C | null> {
      if (!shelf) return null;
      const rows = await Promise.race([shelf.read(["rest", ...PARTS].map((p) => at(n, p))), new Promise<null>((r) => { setTimeout(() => r(null), READ_MS); })]).catch(() => null);
      const [rest, ...parts] = (rows ?? []) as [{ shelf: string; copy: C; order: string } | undefined, ...({ shelf: string; tasks: Task[] } | undefined)[]];
      if (!rest || rest.shelf !== n.shelf || parts.some((p) => p?.shelf !== n.shelf)) return null;
      const lie = parts.map((p) => new Map(p!.tasks.map((t) => [t.id, t])));
      there ??= { shelf: n.shelf, parts: new Map(PARTS.map((p, i) => [p, lie[i]!])) };
      const all = new Map(lie.flatMap((m) => [...m]));
      return { ...rest.copy, boot: { ...rest.copy.boot, tasks: rest.order ? rest.order.split(" ").flatMap((id) => all.get(id) ?? []) : [] } };
    },
    /** Signed out: nobody's. */
    forget: () => empty().catch(() => { /* without its note it's never read */ }),
  };
}
