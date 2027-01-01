/* ============================================================
   KANBO CRM — one kind of row (records, or entries) as the store
   holds it: `base` is the newest version the server has told us
   about; on top of it lie the changes people have made here that
   aren't saved yet. What the screen shows is always base + those
   changes, worked out again whenever either moves. So:
   - a realtime change to a row never overwrites a cell whose own
     save is still in flight (the change lies on top of it),
   - a failed save is undone by lifting its change off, whatever
     else happened to the row meanwhile,
   - an older version of a row arriving late is ignored.
   ============================================================ */
import type { Id, IsoTime, Values } from "../../../supabase/functions/_shared/crm/types";

export interface LayerRow { id: Id; values: Values; updatedAt: IsoTime }
interface Patch<T> { op: number; fn: (row: T) => T }

/** Is `a` an older version than `b`? Microseconds count: Postgres sends them, Date drops them. */
export function isOlder(a: IsoTime, b: IsoTime): boolean {
  if (a === b) return false;
  const ta = Date.parse(a), tb = Date.parse(b);
  if (ta !== tb) return ta < tb;
  return micros(a) < micros(b);
}
const micros = (iso: string) => Number(((/\.(\d+)/.exec(iso)?.[1] ?? "") + "000000").slice(0, 6));

/** The same content, so the row on screen can keep its identity. Rows are small and compared one at a time. */
export function sameRow<T extends LayerRow>(a: T, b: T): boolean {
  if (a === b) return true;
  if (a.updatedAt !== b.updatedAt) return false;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]) as Set<keyof T>;
  for (const k of keys) {
    const x = a[k], y = b[k];
    if (x === y) continue;
    if (typeof x !== "object" || typeof y !== "object" || JSON.stringify(x) !== JSON.stringify(y)) return false;
  }
  return true;
}

export class Layer<T extends LayerRow> {
  private base = new Map<Id, T>();
  private shown = new Map<Id, T>();
  private patches = new Map<Id, Patch<T>[]>();
  private hidden = new Map<Id, Set<number>>();
  /** deleted for good: a page or an update already on its way mustn't bring it back */
  private gone = new Map<Id, number>();

  constructor(
    /** what's shown for an id changed (either side undefined: it came or went) */
    private onShown: (id: Id, before: T | undefined, after: T | undefined) => void,
    /** a newer version arrived from the server */
    private onBase: (before: T | undefined, after: T) => void = () => {},
    /** what says which came first, a delete or a reading */
    private tick: () => number = () => 0,
  ) {}

  get(id: Id): T | undefined { return this.shown.get(id); }
  server(id: Id): T | undefined { return this.base.get(id); }
  isGone(id: Id): boolean { return this.gone.has(id); }
  baseIds(): IterableIterator<Id> { return this.base.keys(); }

  /** A version from the server (a page, a save's answer, realtime). `force` brings back an id seen deleted. */
  put(row: T, force = false): void {
    if (this.gone.has(row.id)) { if (!force) return; this.gone.delete(row.id); }
    const cur = this.base.get(row.id);
    if (cur && isOlder(row.updatedAt, cur.updatedAt)) return;
    if (cur && sameRow(cur, row)) return;
    this.base.set(row.id, row);
    this.onBase(cur, row);
    this.refresh(row.id);
  }

  /** It's gone from the server. */
  drop(id: Id, forGood = true): void {
    if (forGood) this.gone.set(id, this.tick());
    this.base.delete(id); this.hidden.delete(id);
    this.refresh(id);
  }

  /** Forget tombstones: after time away, what the server lists is the truth again. Those put up before `until`: what went later may still be in an
   *  answer that was asked for before it went. */
  forgive(until = Infinity): void { for (const [id, at] of this.gone) if (at < until) this.gone.delete(id); }

  patch(id: Id, op: number, fn: (row: T) => T): void {
    const list = this.patches.get(id);
    if (list) list.push({ op, fn }); else this.patches.set(id, [{ op, fn }]);
    this.refresh(id);
  }
  unpatch(ids: Iterable<Id>, op: number): void {
    for (const id of ids) {
      const list = this.patches.get(id)?.filter((p) => p.op !== op);
      if (list?.length) this.patches.set(id, list); else this.patches.delete(id);
      this.refresh(id);
    }
  }
  /** A row made here has its real id now: changes made to it meanwhile (and an undo-able delete) move across. */
  move(from: Id, to: Id): void {
    const p = this.patches.get(from), h = this.hidden.get(from);
    this.patches.delete(from); this.hidden.delete(from);
    if (p) this.patches.set(to, [...(this.patches.get(to) ?? []), ...p]);
    if (h) this.hidden.set(to, new Set([...(this.hidden.get(to) ?? []), ...h]));
    if (p || h) this.refresh(to);
  }
  /** Is a change of ours to this row still being saved? */
  pending(id: Id): boolean { return this.patches.has(id) || this.hidden.has(id); }

  hide(id: Id, op: number): void {
    const s = this.hidden.get(id) ?? new Set<number>();
    s.add(op); this.hidden.set(id, s);
    this.refresh(id);
  }
  unhide(id: Id, op: number): void {
    const s = this.hidden.get(id);
    if (!s) return;
    s.delete(op);
    if (!s.size) this.hidden.delete(id);
    this.refresh(id);
  }

  private refresh(id: Id): void {
    const before = this.shown.get(id);
    let after = this.hidden.has(id) ? undefined : this.base.get(id);
    if (after) for (const p of this.patches.get(id) ?? []) after = p.fn(after);
    if (before === after || (before && after && sameRow(before, after))) return;
    if (after) this.shown.set(id, after); else this.shown.delete(id);
    this.onShown(id, before, after);
  }
}
