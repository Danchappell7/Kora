/* ============================================================
   KANBO CRM — where the phone keeps what was last read (copy.ts says
   what's kept and when it's shown). Whole tables lie in sixteen parts,
   so that one changed company doesn't write all of them again; rows
   read on their own lie together; every other answer lies under its
   question. All of it is under a person and a workspace.
   ============================================================ */
import type { CrmRecord, Id, Values } from "../../../supabase/functions/_shared/crm/types";
import { COPY_DB } from "../../lib/crmLocal";
import { isOlder, sameRow } from "./layer";

/** Raise it when something that's kept changes its shape: what's there is let go, and read afresh. */
const SHAPE = 1;
export const SAVE_MS = 4000;
const DAY = 86_400_000;
/** Older than this, nobody is shown it: they may have left the team since. */
export const KEEP_MS = 30 * DAY;
/** The phone's own storage may not hold anything up. */
const STORAGE_MS = 2000;
export const MOST_ROWS = 50_000;
/** Kanbo's own rows here: the copy of the tasks (data/taskCopy.ts). */
export const KANBO_ROWS = "kanbo";
const MOST_ANSWERS = 2000, MOST_LOOSE = 3000, PARTS = "0123456789abcdef";

/** Keys, and what's under them. */
export interface Shelf {
  read(keys: string[]): Promise<unknown[]>;
  /** all of it, or none */
  write(rows: [key: string, value: unknown][], gone?: string[]): Promise<void>;
  /** everything whose key begins so */
  clear(prefix: string): Promise<void>;
  keys(): Promise<string[]>;
}

/** This phone's own storage, or null where a page has none. */
export function phoneShelf(): Shelf | null {
  if (typeof indexedDB === "undefined") return null;
  let db: Promise<IDBDatabase> | null = null;
  const open = () => (db ??= new Promise<IDBDatabase>((done, fail) => {
    const ask = indexedDB.open(COPY_DB, SHAPE);
    ask.onupgradeneeded = () => { for (const s of [...ask.result.objectStoreNames]) ask.result.deleteObjectStore(s); ask.result.createObjectStore("rows"); };
    ask.onsuccess = () => { const d = ask.result; d.onversionchange = () => { d.close(); db = null; }; d.onclose = () => { db = null; }; done(d); }; // (a sign-out deletes it, and waits for nobody)
    ask.onerror = () => { db = null; fail(ask.error ?? new Error("storage")); };
  }));
  const run = async <T>(mode: IDBTransactionMode, work: (rows: IDBObjectStore) => () => T): Promise<T> => {
    const t = (await open()).transaction("rows", mode);
    return new Promise<T>((done, fail) => { const result = work(t.objectStore("rows")); t.oncomplete = () => done(result()); t.onerror = t.onabort = () => fail(t.error ?? new Error("storage")); });
  };
  return {
    read: (keys) => run("readonly", (rows) => { const asked = keys.map((k) => rows.get(k)); return () => asked.map((a) => a.result as unknown); }),
    write: (put, gone = []) => run("readwrite", (rows) => { for (const k of gone) rows.delete(k); for (const [k, v] of put) rows.put(v, k); return () => undefined; }),
    clear: (prefix) => run("readwrite", (rows) => { rows.delete(IDBKeyRange.bound(prefix, `${prefix}\uffff`)); return () => undefined; }),
    keys: () => run("readonly", (rows) => { const all = rows.getAllKeys(); return () => all.result.map(String); }),
  };
}
let phone: Shelf | null | undefined;
export const thePhone = (): Shelf | null => (phone === undefined ? (phone = phoneShelf()) : phone);

export interface Kept<T = unknown> { /** when Kanbo said it */ at: number; v: T }
/** (keptAt: only on one that was read on its own, not with its whole table) */
export interface Line { id: Id; values: Values; updatedAt: string; keptAt?: number }
interface Table { at: number; rows: Map<Id, Line>; /** the parts that aren't written down yet */ dirty: Set<string>; moved: boolean }
interface Index { /** when each answer came */ answers: Record<string, number>; /** rows seen deleted while their table wasn't open here */ gone: Id[] }

const wait = (ms: number) => new Promise<void>((r) => { setTimeout(r, ms); });
const partOf = (id: Id) => (PARTS.includes(id[0]!) ? id[0]! : "0");
const LOOSE = "loose";
/** As it came: without the time it was put here. */
const plain = (r: Line): Line => { if (r.keptAt === undefined) return r; const { keptAt: _, ...rest } = r; return rest; };

export type Keeper = ReturnType<typeof keeper>;
/** What's kept under `who`: read once from the phone, changed here, and written down a moment later, a piece at a time. `still`: are they signed in as they were? */
export function keeper(who: string, shelf: Shelf, still: () => boolean) {
  const at = (k: string) => `${who}|${k}`;
  /** what was last heard of each row on its own, in the order it came */
  let turn = 0; const lately = new Map<Id, { at: number; gone: boolean }>();
  const tables = new Map<string, Table>(), fresh = new Map<string, Kept | null>();
  let index: Index | null = null, indexMoved = false, saving: ReturnType<typeof setTimeout> | null = null, work: Promise<unknown> = Promise.resolve();
  /** One thing at a time, and nothing that goes wrong with the storage is anybody's business. */
  const inTurn = <T>(job: () => Promise<T>, otherwise: T): Promise<T> => { const p = work.then(job).catch(() => otherwise); work = p; return p; };
  const later = (job: () => Promise<unknown>): void => { void inTurn(job, undefined); };
  const look = <T>(job: () => Promise<T | null>): Promise<T | null> => Promise.race([inTurn(job, null), wait(STORAGE_MS).then(() => null)]);

  const theIndex = async (): Promise<Index> => (index ??= ((await shelf.read([at("i")]))[0] as Index | undefined) ?? { answers: {}, gone: [] });
  const table = async (key: string): Promise<Table | null> => {
    const had = tables.get(key);
    if (had) return had;
    const [head, ...parts] = await shelf.read([at(`t|${key}`), ...[...PARTS].map((p) => at(`t|${key}|${p}`))]) as [{ at: number } | undefined, ...(Line[] | undefined)[]];
    if (!head || Date.now() - head.at > KEEP_MS) return null;
    const t: Table = { at: head.at, rows: new Map(parts.flatMap((rows) => (rows ?? []).map((r) => [r.id, r] as const))), dirty: new Set(), moved: false };
    tables.set(key, t);
    return t;
  };
  const loose = async (): Promise<Table> => { const t = await table(LOOSE) ?? { at: 0, rows: new Map<Id, Line>(), dirty: new Set<string>(), moved: false }; tables.set(LOOSE, t); return t; };

  const writeTable = async (key: string, hurry: boolean): Promise<void> => {
    const t = tables.get(key);
    if (!t || (!t.dirty.size && !t.moved)) return;
    const parts = new Map([...t.dirty].map((p) => [p, [] as Line[]]));
    t.dirty.clear(); t.moved = false;
    for (const r of t.rows.values()) parts.get(partOf(r.id))?.push(r);
    try {
      for (const [p, rows] of parts) { if (!still()) return; await shelf.write([[at(`t|${key}|${p}`), rows]]); if (!hurry) await wait(20); } // (each holds the page up for a moment)
      if (still()) await shelf.write([[at(`t|${key}`), { at: t.at }]]); // last: its time is only true once all of it is there
    } catch (e) { for (const p of parts.keys()) t.dirty.add(p); t.moved = true; throw e; }
  };
  const writeAnswers = async (): Promise<void> => {
    if (!fresh.size && !indexMoved) return;
    const i = await theIndex(), put: [string, unknown][] = [], gone: string[] = [];
    for (const [k, a] of fresh) if (a) { put.push([at(`a|${k}`), a]); i.answers[k] = a.at; } else { gone.push(at(`a|${k}`)); delete i.answers[k]; }
    fresh.clear(); indexMoved = false;
    Object.entries(i.answers).sort((a, b) => b[1] - a[1]).forEach(([k, t], n) => { if (n >= MOST_ANSWERS || Date.now() - t > KEEP_MS) { delete i.answers[k]; gone.push(at(`a|${k}`)); } });
    if (still()) await shelf.write([...put, [at("i"), i]], gone);
  };
  const writeDown = (hurry: boolean) => { for (const key of tables.keys()) later(() => writeTable(key, hurry)); later(writeAnswers); };
  const soon = () => { saving ??= setTimeout(() => { saving = null; writeDown(false); }, SAVE_MS); };
  // (once it's put away, the phone may close the app at any time)
  if (typeof document !== "undefined") document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden" && saving) { clearTimeout(saving); saving = null; writeDown(true); } });

  return {
    keep(k: string, v: unknown): void { fresh.set(k, { at: Date.now(), v }); soon(); },
    drop(k: string): void { fresh.set(k, null); soon(); },
    answer: <T>(k: string): Promise<Kept<T> | null> => look<Kept<T>>(async () => {
      if (fresh.has(k)) return fresh.get(k) as Kept<T> | null;
      const a = (await shelf.read([at(`a|${k}`)]))[0] as Kept<T> | undefined;
      return a && Date.now() - a.at < KEEP_MS ? a : null;
    }),
    /** Where things are now: what's saved, deleted or heard of after this is newer than an answer asked for here. */
    now: (): number => turn,
    /** A whole table came. Only the parts that are different are written again. `asked`: what now() said when it was asked for */
    keepTable(key: string, rows: Line[], asked = Infinity): void { const since = [...lately].filter(([, x]) => x.at > asked); later(async () => {
      if (rows.length > MOST_ROWS) { tables.delete(key); await shelf.clear(at(`t|${key}`)); return; }
      const had = await table(key), t: Table = { at: Date.now(), rows: new Map(rows.map((r) => [r.id, r])), dirty: new Set(had ? had.dirty : PARTS), moved: true };
      if (had) {
        for (const r of rows) {
          const h = had.rows.get(r.id);
          if (h && isOlder(r.updatedAt, h.updatedAt)) t.rows.set(r.id, h); // (it changed while the rest was on its way)
          else if (!h || !sameRow(h, r)) t.dirty.add(partOf(r.id));
        }
        for (const [id, x] of since) { const h = had.rows.get(id); if (!x.gone && h && !t.rows.has(id)) t.rows.set(id, h); } // (made since)
        for (const id of had.rows.keys()) if (!t.rows.has(id)) t.dirty.add(partOf(id));
      }
      for (const [id, x] of since) if (x.gone && t.rows.delete(id)) t.dirty.add(partOf(id));
      tables.set(key, t);
      const l = await loose(), i = await theIndex();
      for (const id of t.rows.keys()) if (l.rows.delete(id)) l.dirty.add(partOf(id));
      if (i.gone.some((id) => t.rows.has(id))) { i.gone = i.gone.filter((id) => !t.rows.has(id)); indexMoved = true; }
      soon();
    }); },
    /** Some rows: read on their own, saved, or heard of. `home`: the table each is in. */
    keepRows<T extends Line>(rows: T[], home: (r: T) => string): void { for (const r of rows) lately.set(r.id, { at: ++turn, gone: false }); if (rows.length) later(async () => {
      const l = await loose(), i = await theIndex();
      for (const r of rows) {
        const own = tables.get(home(r)), t = own ?? l, had = t.rows.get(r.id);
        if (had && isOlder(r.updatedAt, had.updatedAt)) continue;
        t.rows.delete(r.id); t.rows.set(r.id, own ? r : { ...r, keptAt: Date.now() }); t.dirty.add(partOf(r.id));
        if (!own) { l.at = Date.now(); l.moved = true; }
        if (i.gone.includes(r.id)) { i.gone = i.gone.filter((x) => x !== r.id); indexMoved = true; }
      }
      for (const id of l.rows.keys()) { if (l.rows.size <= MOST_LOOSE) break; l.rows.delete(id); l.dirty.add(partOf(id)); }
      soon();
    }); },
    dropRows(ids: Id[]): void { for (const id of ids) lately.set(id, { at: ++turn, gone: true }); if (ids.length) later(async () => {
      const i = await theIndex(); await loose();
      for (const t of tables.values()) for (const id of ids) if (t.rows.delete(id)) t.dirty.add(partOf(id));
      i.gone = [...new Set([...i.gone, ...ids])].slice(-2000); indexMoved = true;
      soon();
    }); },
    /** A table as it was, with those of it that came on their own since. */
    table: <T extends Line>(key: string, home: (r: T) => string): Promise<Kept<T[]> | null> => look<Kept<T[]>>(async () => {
      const t = await table(key);
      if (!t) return null;
      const rows = new Map(t.rows), gone = new Set((await theIndex()).gone);
      for (const r of (await loose()).rows.values()) { const had = rows.get(r.id); if (home(r as T) === key && !(had && isOlder(r.updatedAt, had.updatedAt))) rows.set(r.id, plain(r)); }
      return { at: t.at, v: [...rows.values()].filter((r) => !gone.has(r.id)) as T[] };
    }),
    /** These, from wherever they are (`from`: the tables to look in); and which of them aren't anywhere here. */
    byIds: (ids: Id[], from: string[]): Promise<Kept<{ rows: CrmRecord[]; not: Id[] }> | null> => look(async () => {
      const rows: CrmRecord[] = [], left = new Set(ids), gone = new Set((await theIndex()).gone);
      let oldest = Date.now();
      const through = (t: Table | null) => { if (t) for (const id of left) { const r = t.rows.get(id); if (r && !gone.has(id)) { rows.push(plain(r) as CrmRecord); left.delete(id); oldest = Math.min(oldest, r.keptAt ?? t.at); } } };
      through(await loose());
      for (const key of from) { if (!left.size) break; through(await table(key)); }
      return rows.length ? { at: oldest, v: { rows, not: [...left] } } : null;
    }),
    /** These can't be opened any more. Notes, emails and rows read on their own may be about them, so those go too. */
    dropTables(keys: string[]): void {
      const all = [...keys, LOOSE];
      fresh.clear();
      later(async () => {
        const { gone } = await theIndex();
        for (const k of all) { tables.delete(k); await shelf.clear(at(`t|${k}`)); }
        await shelf.clear(at("a|"));
        index = { answers: {}, gone }; indexMoved = true; soon();
      });
    },
    forget(): void { later(async () => { tables.clear(); fresh.clear(); index = null; indexMoved = false; await shelf.clear(`${who}|`); }); },
  };
}

/** Workspaces they aren't in any more, other people's, and what nobody has opened for a month: gone from this phone. (Kanbo's own look after themselves.) */
export async function tidyCopies(shelf: Shelf, uid: string, workspaces: Id[]): Promise<void> {
  const mine = new Set(workspaces.map((w) => `${uid}|${w}`)), there = new Set((await shelf.keys()).map((k) => k.split("|").slice(0, 2).join("|")));
  for (const who of there) {
    if (who.startsWith(`${KANBO_ROWS}|`)) continue;
    const [i] = mine.has(who) ? await shelf.read([`${who}|i`]) as [Index | undefined] : [undefined];
    if (!mine.has(who) || (i && Object.values(i.answers).every((t) => Date.now() - t > KEEP_MS))) await shelf.clear(`${who}|`);
  }
}
